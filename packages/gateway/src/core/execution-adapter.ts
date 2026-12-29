// OI — A-005 Step 05: Execution Adapter (shared tool handlers)
// step_05_sequence: "Extract execution adapter (shared tool handlers, no duplication)".
// This module is the SINGLE implementation of tool dispatch. Both the legacy/shadow
// path and the OI Cognitive Loop path call executeTool() — no duplicated tool logic.
//
// Design constraints honoured:
//   - duplicated_tool_implementation: FORBIDDEN -> one handler, two callers.
//   - nested_legacy_loop: FORBIDDEN -> the OI path uses runLoop; this adapter is
//     the act() target, it does not run its own loop.
//   - Behavior preservation: the legacy dispatch chain (chat.ts) is reproduced
//     EXACTLY here so characterization + chat regression tests stay green.
//   - Capability semantics (AUTH-07) come from the trusted device/offered-tool
//     registry (semanticsFor), NOT from the planner.

import type { SessionsStore, MemoryStore } from "@o-harness/core";
import { stableHash } from "@o-harness/core";
import type { ObsidianRuntime } from "../obsidian.ts";
import type { VoiceConfig } from "../voice.ts";
import type { ActionSemantics, ActionOutcome } from "./loop/types.ts";
import { AuthorizationDeniedError, TransportError } from "./loop/types.ts";
import { basename } from "node:path";
import type { ExecutionContext } from "./execution-context.ts";
// C-W03-R (REV-C-001-06 residual): the FROZEN PO-11 dispatch-boundary check
// (gateway presence-routing) — REUSED as-is, never modified, no new deps.
import { po11DispatchBoundaryCheck } from "../presence-routing.ts";
import { decideGovernedMemoryVisibility, type GovernedMemoryVisibilityDecision } from "./memory-visibility.ts";
import type { Po11DispatchBoundaryInput } from "../presence-routing.ts";

/** B002-R04: recognise an APPLICATION-ERROR shape inside a RESOLVED
 *  transport value: a structured {error:...} object, or a trusted adapter
 *  failure outcome. The transport layer returned, but the effect is NOT
 *  positively acknowledged — the kernel must not classify it as ok. */
export function appFailureOf(value: unknown): string | null {
  if (value !== null && typeof value === "object") {
    const v = value as Record<string, unknown>;
    if (v.outcome !== undefined && v.outcome !== null && typeof v.outcome === "object" && (v.outcome as any).status === "failure") {
      return String((v.outcome as any).cause ?? "failure");
    }
    if (typeof v.error === "string" && v.error.length > 0) return v.error;
  }
  return null;
}

/** P0-2 (Phase 5): control errors are NOT flattened into a tool error. An
 *  authorization denial, a cancellation or a deadline must propagate so the loop
 *  classifies them (escalate, never replan a denied/cancelled effect). */
function isControlError(err: unknown): boolean {
  return (
    err instanceof AuthorizationDeniedError ||
    // EXEC-F02 (Phase 5C): a structured transport failure must survive to the
    // Recovery Policy with its cause + effectState intact. Flattening it into a
    // "tool error: ..." string loses the effect state and would let a
    // non-idempotent mutation be retried.
    err instanceof TransportError ||
    (err as any)?.name === "AbortError" ||
    (err as any)?.name === "BudgetError"
  );
}

// ============================================================================
// Types
// ============================================================================

/** A tool call produced by the planner (model tool_calls). */
export interface ToolCall {
  id: string;
  name: string;
  args: unknown;
}

/** Outcome of a single tool dispatch. */
export interface ToolResult {
  /** Serialized content (string) fed back to the model as a tool message. */
  content: string;
  /** Whether the handler failed (error surfaced as content, not as a throw). */
  isError: boolean;
  /** Trusted action semantics for this tool (AUTH-07). Used by the loop's
   *  uncertain-effect guard. Never derived from the planner. */
  semantics: ActionSemantics;
  /** LOOP-F01: structured outcome (success | failure with cause + effectState).
   *  Present on every result; the OI loop consumes this instead of
   *  string-matching the serialized content. */
  outcome?: ActionOutcome;
}

/** ALPHA-GOV-P1R-01 (P1-R01, SEAM): a PROVABLE pre-execution refusal — the
 *  authoritative dispatch point KNOWS the effect NEVER started (refused
 *  BEFORE any side effect: perimeter / authority / prerequisite). The
 *  adapter's seam gate (authoritativeRefusalClassification) converts it at
 *  the dispatch catch site into a structured not_applied outcome via the
 *  FORCED-OUTCOME path — the effect state is NEVER inferred from error text.
 *  Seam ABSENT => the error is flattened EXACTLY like a plain Error
 *  (String(err) === "Error: " + detail — byte-identical baseline). */
export class PreExecutionRefusalError extends Error {
  readonly code: string;
  constructor(code: string, detail: string) {
    super(detail);
    this.code = code;
  }
}

// ============================================================================
// P15-A (REV-G-001-53): GOVERNED MEMORY TOOL AUTHORITY — host-verified
// subject-resolution seam (opt-in; TEST-ONLY wiring — the production gateway
// wires NO experimentalP14/P15 seam). Seam pattern: ABSENT => the memory
// handlers are BYTE-IDENTICAL to the frozen baseline; PRESENT => additive,
// reversible, fail-closed. The effective subject is determined EXCLUSIVELY
// by host-verified authority — NEVER by model-supplied args.
// ============================================================================

/** The three memory tool operations whose SUBJECT is host-resolved. */
export type MemoryToolOp = "search" | "add" | "update";

/**
 * The outcome of host subject resolution for ONE memory operation.
 *  - `subject`: the ONLY subject the operation may use (the model-supplied
 *    args.subject is IGNORED whenever a resolution is applicable). An EMPTY
 *    subject is NEVER a scope: it resolves to ZERO acquisition (search) /
 *    structured refusal (add/update) — fail-closed.
 *  - `denial`: an explicit structured refusal (authority revoked / gate
 *    absent / namespace not admitted). The `reason` is DIAGNOSTIC detail:
 *    it is carried in the host audit ONLY, NEVER in the tool-result content
 *    (the no-oracle rule).
 */
export interface MemorySubjectResolution {
  readonly subject?: string;
  readonly denial?: { readonly code: string; readonly reason?: string };
}

/**
 * The PER-INVOCATION governance info carried into subject resolution. The
 * governed flag rides the invocation's OWN wiring (the execute()/
 * executeOutcome() trailing argument) — never a shared mutable field
 * (concurrent invocations of ONE runtime stay isolated). ABSENT => not
 * governed => the resolver is "not applicable" => the baseline stands.
 */
export interface MemoryInvocationInfo {
  readonly governedContext?: boolean;
  /** P16-B (REV-G-001-55, ADDITIVE): the HOST-DERIVED delegated memory
   *  subject carried by a SECURE governed delegation launch (the
   *  conversation-scoped subject derived host-side from the conversation
   *  perimeter — NEVER model-supplied, NEVER the whole store). ABSENT =>
   *  the P15-A channel-seam resolution stands VERBATIM (byte-identical
   *  baseline). PRESENT on a governed invocation => the subject is
   *  IMPOSED (see the chat.ts resolver composition). */
  readonly governedMemorySubject?: string;
  /** ALPHA-GOV-ISO-01 / ISO-BC01 (ADDITIVE, reversible): the SESSION id of
   *  the conversation this memory invocation belongs to, resolved by the
   *  RUNTIME (NEVER model-supplied). When PRESENT the legacy memory baseline
   *  becomes SESSION-SCOPED via the additive `visibility` dimension: a
   *  conversation-private fact is stored AND recalled under a session
   *  visibility scope so one conversation's private context can NEVER
   *  surface in another. ABSENT => the pre-fix baseline stands VERBATIM
   *  (byte-identical for non-chat callers). */
  readonly sessionId?: string;
  /** ALPHA-GOV-ISO-01 / ISO-BC13 (ADDITIVE, reversible): the governed memory
   *  VISIBILITY seam gate + the RUNTIME-resolved principal. The runtime
   *  (chat.ts) carries them ONLY when the memorySessionScoping seam is
   *  enabled (exactly true). Together with sessionId they feed the ONE
   *  COMMON visibility decision (core/memory-visibility.ts — shared with
   *  chat.ts BC09 and shadow.ts BC11; no divergent copies) on the
   *  subject-resolved memory paths. ABSENT / not exactly true => the
   *  subject-resolved baseline stands VERBATIM. */
  readonly memoryVisibilityScoping?: boolean;
  /** The RUNTIME-resolved principal id (never model-supplied). */
  readonly principalId?: string;
}

/** ISO-BC13: the ONE COMMON governed memory visibility decision for the
 *  subject-resolved memory paths (search/add/update). The seam gate and the
 *  principal/session inputs come from the PER-INVOCATION runtime wiring
 *  (NEVER model-supplied). Seam ABSENT => undefined => the baseline stands
 *  VERBATIM. */
function governedMemoryVisibilityDecision(memoryInvocation?: MemoryInvocationInfo): GovernedMemoryVisibilityDecision | undefined {
  return decideGovernedMemoryVisibility({
    scopingEnabled: memoryInvocation?.memoryVisibilityScoping === true,
    principalId: memoryInvocation?.principalId,
    sessionId: memoryInvocation?.sessionId,
  });
}

/** A device-offered tool reference (resolved from the offered-tool registry). */
export interface DeviceToolRef {
  deviceId: string;
  tool: string;
  /** Optional explicit device method (e.g. "exec", "fs.read", "fs.write"). */
  method?: string;
  /** JSON schema offered by the device/host; used for fail-closed argument validation. */
  parameters?: Record<string, unknown>;
}

/** Process registry entry for the `process` tool. */
interface ProcEntry {
  child: import("node:child_process").ChildProcess;
  log: string;
}

/** Everything the adapter needs from the host runtime. */
export interface ExecutionAdapterOptions {
  /** BC03 (REV-G-001-97 §2): OPTIONAL audit seam — every dispatch authorization
   *  decision (allowed/denied) is reported here for independent reconciliation.
   *  ABSENT => baseline unchanged (seam pattern). */
  dispatchAudit?: (ev: { tool?: string; device: string; op: string; decision: "allowed" | "denied"; reason?: string }) => void;
  /** ALPHA-GOV-P1R-01 (P1-R01, SEAM, reversible): authoritative effect
   *  classification of PROVABLE pre-execution refusals. ABSENT / not
   *  exactly true => classifyOutcome's baseline stands VERBATIM
   *  (byte-identical). EXACTLY true => a structured pre-execution refusal
   *  (PreExecutionRefusalError, or a TransportError not_dispatched /
   *  not_applied from the transport boundary) is converted at the dispatch
   *  catch site into a structured not_applied outcome via the
   *  FORCED-OUTCOME path — NEVER inferred from error text. Timeout after
   *  possible application / insufficient evidence KEEP effectState
   *  "unknown" (the conservative posture is UNCHANGED). */
  authoritativeRefusalClassification?: boolean;
  // P0-2 (Phase 5E): the optional 5th arg is the ACTUAL authorized capability
  // (the offered tool name for a device tool). The transport authorizes the
  // capability, NOT the generic "tool.invoke" protocol method.
  callDevice: (deviceId: string, method: string, params?: unknown, ctx?: import("./execution-context.ts").ExecutionContext, capability?: string) => Promise<unknown>;
  // EXEC-F02c (Phase 5C): the execution context rides through the ToolBroker
  // path so a device-offered tool keeps principal/cancellation/deadline/
  // live-authority recheck even when an intermediate approval is required.
  callTool?: (deviceId: string, tool: string, args: unknown, requester: string, ctx?: import("./execution-context.ts").ExecutionContext) => Promise<unknown>;
  memory: MemoryStore;
  /** P15-A (REV-G-001-53): HOST-VERIFIED memory subject resolution (opt-in,
   *  TEST-ONLY seam). ABSENT => the three memory handlers are BYTE-IDENTICAL
   *  to the frozen baseline (the model-supplied args.subject stands).
   *  PRESENT => the effective subject is determined EXCLUSIVELY by the
   *  resolver — NEVER by model args:
   *  - search: scoped to the resolved subject ONLY; unresolvable/denied =>
   *    ZERO results (NEVER the entire store — an absent subject would
   *    search the whole store, so the zero-result path NEVER queries it).
   *  - add: the subject is IMPOSED by the host (a foreign subject is never
   *    written).
   *  - update: the ORIGINAL scope is verified (ownership via get(id))
   *    BEFORE supersede; an ABSENT target and a target OUTSIDE the admitted
   *    scope yield the IDENTICAL refusal (NO ORACLE — the caller cannot
   *    distinguish "nonexistent" from "someone else's"); the diagnostic
   *    detail goes ONLY to memoryToolAudit, NEVER into the tool content.
   *  A resolver returning undefined is "not applicable" (non-governed
   *  invocation / seam absent) => the baseline stands VERBATIM. */
  memorySubjectFor?: (op: MemoryToolOp, args: Record<string, unknown>, invocation: MemoryInvocationInfo) => MemorySubjectResolution | undefined;
  /** P15-A: optional HOST AUDIT callback — diagnostic detail ONLY (which
   *  refusal case fired, which target case). It NEVER influences the
   *  tool-result content (the no-oracle rule). ABSENT => zero audit. A
   *  throwing auditor is isolated: the operation outcome NEVER depends on
   *  the audit. */
  memoryToolAudit?: (event: { op: MemoryToolOp; code: string; detail: string }) => void;
  sessions: SessionsStore;
  /** D-W04-R (SESSION_AND_CONTEXT_ISOLATION): the conservative governed-
   *  session recognition hook for the in-chat session tools (dot_list /
   *  dot_send / dot_status / dot_kill). Returns the refusal reason for a
   *  governed (or unrecognizable — fail-closed) session id, null when the
   *  id is NOT governed. ABSENT => ZERO behaviour change. */
  governedSessionRefusal?: (sessionId: string) => string | null;
  broadcast?: (topic: string, data: unknown) => void;
  /** Resolve a file path to a shareable descriptor or null. */
  shareFile: (path: string, title?: string) => { file: { path: string; name: string; kind: string; mime: string; size: number; url: string; title?: string } } | null;
  /** Web fetch (private addresses blocked). */
  webFetch: (url: string) => Promise<unknown>;
  /** Background process lifecycle. */
  runProcess: (args: any) => Promise<unknown>;
  projects?: () => Array<{ id: string; name: string; notes: string; sessions: string[] }>;
  projectSetNotes?: (id: string, notes: string) => { id: string; name: string; notes: string } | null;
  connections?: () => Array<{ id: string; kind: string; name: string; status: string; details: string; config: Record<string, string>; updatedAt: number; createdBy: string }>;
  connectionUpsert?: (p: { kind?: string; name?: string; status?: string; details?: string; config?: Record<string, string>; id?: string }) => { id: string; kind: string; name: string; status: string; details: string; updatedAt: number } | null;
  connectionRemove?: (id: string) => boolean;
  voiceTts?: (text: string, voice?: string) => Promise<Uint8Array>;
  voiceAsr?: (audioB64: string, language?: string) => Promise<string>;
  voiceCfg?: () => VoiceConfig;
  skills?: { list(): { name: string; description: string }[]; read(name: string): string | null; write(name: string, content: string): { ok: boolean; name: string }; remove(name: string): boolean };
  obsidian?: ObsidianRuntime;
  steer?: (sessionId: string, message: string) => boolean;
  queue?: (sessionId: string, message: string) => boolean;
  interrupt?: (sessionId: string) => void;
  notify?: (title: string, body: string, deviceId?: string) => Promise<boolean>;
  /** Re-entrant chat (used by dot_send take_over). Provided by the runtime. */
  chat: (sessionId: string, message: string, opts?: any) => Promise<{ text: string; entries: number; toolSteps?: any[] }>;
  /** Map of device-tool full name -> device reference (offered + per-device exec/fs). */
  deviceToolNames: Map<string, DeviceToolRef>;
  /** B-002 ACTIVE WIRING (opt-in, development-only): durable elementary-effect
   *  boundary. ABSENT (default) => ZERO behaviour change; a hook wired here is
   *  called per elementary dispatch inside #guardedCall: budget pre-commit +
   *  write-ahead intent BEFORE the transport, transport settlement THE MOMENT
   *  the transport returns. The hook never decides WHETHER to dispatch (that
   *  remains the kernel's authority); it only refuses on journal failure
   *  (fail-closed) and records obligations/settlements durably. */
  durableHook?: import("./durable-kernel.ts").DurableBoundaryHook;
  /** C-W03-R (REV-C-001-06 residual): PO-11 dispatch-boundary wiring
   *  (opt-in, SAME pattern as durableHook — ABSENT => ZERO behaviour
   *  change). When a resolver is wired, EVERY elementary dispatch crossing
   *  #durableTransport invokes the FROZEN po11DispatchBoundaryCheck
   *  BEFORE the durable boundary (BEFORE hook.commitElementary); a refusal
   *  FAILS CLOSED — the transport is NEVER invoked and NOTHING is
   *  journaled. The resolver supplies the AUTHORITATIVE mission inputs
   *  (the derived PresenceAuthorityBinding with principalId + ceiling, the
   *  objective binding, the objective runtime port and any authoritative
   *  novelty evidence). The resolver receives the PER-INVOCATION hook and
   *  reads the mission context from it (po11BoundaryContext): a governed
   *  launch ALWAYS carries the context (wired at kernel construction) =>
   *  the check ALWAYS runs there (fail closed: no binding => refusal,
   *  AU-6). Returning undefined SKIPS the presence boundary for
   *  NON-GOVERNED constructions (legacy chat / rig kernels — no
   *  presence-authority context exists; the kernel's OWN B-002/B-003
   *  discipline governs, UNCHANGED). The adapter derives the
   *  ACTUAL operation (capability + normalized target) and the effect
   *  class ITSELF: ONLY fs.read is a proven READ; everything else —
   *  including an unknown classification — is a MUTATION. The PO-11 class
   *  is NEVER derived from effectClass:"idempotent" (idempotent does NOT
   *  mean non-mutating). */
  po11Boundary?: (info: { deviceId: string; method: string; capability?: string; hook?: import("./durable-kernel.ts").DurableBoundaryHook }) => Omit<Po11DispatchBoundaryInput, "operation" | "effectClass"> | undefined;
}

// ============================================================================
// B002-W01 (REV-B-002-03): local-mutation tools whose effects are NOT
// covered by the durable elementary boundary. In DMR mode (durableHook
// wired) they are explicitly refused; absent the hook they are untouched.
// ============================================================================

export const DMR_NON_DURABLE_MUTATIONS: ReadonlySet<string> = new Set([
  "memory_add",
  "memory_update",
  "project_note",
  "connection_set",
  "connection_remove",
  "obsidian_write",
  "dot_send",
  "dot_kill",
  "notify_user",
  "process",
  "tts_speak",
]);

// ============================================================================
// Capability semantics (AUTH-07: trusted source, never the planner)
// ============================================================================

/**
 * Trusted action semantics for a tool, derived from the device/offered-tool
 * registry — NOT from the planner's output. The planner decides WHAT to do;
 * it cannot change WHETHER an action is safe to retry.
 *
 * - Local exec / write_file / edit_file / process / connection_set /
 *   connection_remove / memory_add / memory_update / obsidian_write /
 *   project_note / dot_send / notify_user / dot_kill / share_file -> mutations
 *   (non_idempotent or idempotent).
 * - read_file / memory_search / web_fetch / skill_list / skill_load /
 *   obsidian_list / obsidian_read / obsidian_search / connection_list /
 *   project_list / dot_list / dot_status / asr_transcribe -> read_only.
 *
 * Device-offered tools (deviceId:tool) are treated as non_idempotent by
 * default: a remote tool may have side effects we cannot prove are idempotent.
 */
const READ_ONLY_TOOLS = new Set<string>([
  "read_file", "memory_search", "web_fetch", "skill_list", "skill_load",
  "obsidian_list", "obsidian_read", "obsidian_search", "connection_list",
  "project_list", "dot_list", "dot_status", "asr_transcribe",
]);

// LOOP-F02 (Phase 4): conservative-in-doubt classification. The previous set
// claimed write_file/edit_file/connection_set/memory_update/obsidian_write/
// project_note were idempotent. these are NOT idempotent — memory_update
// creates a new memory, project_note appends, obsidian_write depends on the
// append flag, edit_file can fail, connection_set depends on the operation.
// When in doubt, treat as non_idempotent: the retry matrix then blocks re-execution
// after an uncertain effect instead of silently duplicating the mutation.
const IDEMPOTENT_TOOLS = new Set<string>([]);

export function semanticsForTool(name: string, deviceToolNames: Map<string, DeviceToolRef>): ActionSemantics {
  if (deviceToolNames.has(name)) return "non_idempotent"; // remote device tool: conservative
  if (READ_ONLY_TOOLS.has(name)) return "read_only";
  if (IDEMPOTENT_TOOLS.has(name)) return "idempotent";
  // exec, process, memory_add, memory_update, write_file, edit_file,
  // connection_set, obsidian_write, project_note, share_file, dot_send,
  // notify_user, dot_kill, connection_remove, dot_create, unknown ->
  // non_idempotent (mutations). LOOP-F02: conservative-in-doubt.
  return "non_idempotent";
}

/**
 * LOOP-F01 (Phase 4): structured classification of a raw handler result into an
 * ActionOutcome — NO string-matching of "tool error:". The legacy dispatch chain
 * surfaces handler errors in two shapes:
 *   1. the string "tool error: ..." (thrown-handler catch)
 *   2. an object { error: "..." } (business failure, e.g. "no such skill",
 *      "unknown project id", "skills not wired")
 * Both must be classified as failures, and the {error} object form is now
 * recognised (previously isError stayed false for it — a real bug).
 */
export function classifyOutcome(content: unknown): ActionOutcome {
  // Shape 1: thrown-handler error surfaced as a string.
  if (typeof content === "string" && content.startsWith("tool error:")) {
    return { status: "failure", cause: "tool_error", effectState: "unknown", content };
  }
  // Shape 1b: unknown tool name (the dispatch chain fell through).
  if (typeof content === "string" && content.startsWith("unknown tool:")) {
    return { status: "failure", cause: "unknown_tool", effectState: "not_applied", content };
  }
  // Shape 2: business failure returned as an { error } object.
  if (content && typeof content === "object" && !Array.isArray(content)) {
    const rec = content as Record<string, unknown>;
    if (typeof rec["error"] === "string" && (rec["error"] as string).length > 0) {
      return {
        status: "failure",
        cause: "tool_business_error",
        effectState: "unknown",
        content: JSON.stringify(content),
      };
    }
  }
  return { status: "success", content: typeof content === "string" ? content : JSON.stringify(content) };
}

/** W03 (REV-B-003-04): the NORMALIZED target an elementary operation acts
 *  on, derived from the params the transport ACTUALLY receives (fs.read /
 *  fs.write => path; exec => command). Absent => undefined (the field stays
 *  optional). Used ONLY as dispatch-boundary context for the extended
 *  verifyRef request — never as planner-supplied data. */
function normalizedTargetOf(method: string, params: unknown): string | undefined {
  const p = (params ?? {}) as Record<string, unknown>;
  if (method === "fs.read" || method === "fs.write") return typeof p.path === "string" && p.path.length > 0 ? p.path : undefined;
  if (method === "exec") return typeof p.command === "string" && p.command.length > 0 ? p.command : undefined;
  return undefined;
}

// ============================================================================
// The execution adapter
// ============================================================================

function invalidToolArguments(name: string, reason: string): ToolResult {
  const content = JSON.stringify({ error: "invalid_tool_arguments", tool: name, reason });
  return { content, isError: true, semantics: "non_idempotent",
    outcome: { status: "failure", cause: "invalid_tool_arguments", effectState: "not_applied", content } };
}

function schemaError(schema: any, value: unknown, path = "arguments"): string | null {
  if (!schema || typeof schema !== "object") return null;
  const type = schema.type;
  if (type === "object") {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return `${path} must be an object`;
    const objectValue = value as Record<string, unknown>;
    const properties = schema.properties && typeof schema.properties === "object" ? schema.properties : {};
    for (const key of Array.isArray(schema.required) ? schema.required : []) {
      if (!(key in objectValue)) return `${path}.${key} is required`;
    }
    if (schema.additionalProperties === false) {
      const unknown = Object.keys(objectValue).filter((key) => !(key in properties));
      if (unknown.length) return `${path} contains unknown field(s): ${unknown.join(", ")}`;
    }
    for (const [key, child] of Object.entries(properties)) {
      if (key in objectValue) {
        const error = schemaError(child, objectValue[key], `${path}.${key}`);
        if (error) return error;
      }
    }
    return null;
  }
  if (type === "string" && typeof value !== "string") return `${path} must be a string`;
  if (type === "number" && (typeof value !== "number" || !Number.isFinite(value))) return `${path} must be a number`;
  if (type === "integer" && (typeof value !== "number" || !Number.isInteger(value))) return `${path} must be an integer`;
  if (type === "boolean" && typeof value !== "boolean") return `${path} must be a boolean`;
  if (type === "array" && !Array.isArray(value)) return `${path} must be an array`;
  return null;
}

const LOCAL_TOOL_NAMES = new Set([
  "exec", "read_file", "write_file", "edit_file", "memory_search", "memory_add",
  "memory_update", "skill_list", "skill_load", "web_fetch", "project_list",
  "project_note", "connection_list", "connection_set", "connection_remove",
  "tts_speak", "asr_transcribe", "obsidian_list", "obsidian_read",
  "obsidian_write", "obsidian_search", "share_file", "dot_list", "dot_send",
  "dot_status", "dot_kill", "notify_user", "process",
]);

function validateToolArguments(name: string, args: unknown, deviceTool?: DeviceToolRef): string | null {
  if (args === null || typeof args !== "object" || Array.isArray(args)) return "arguments must be a plain object";
  if (deviceTool?.parameters) {
    const error = schemaError(deviceTool.parameters, args);
    if (error) return error;
  }
  const a = args as Record<string, any>;
  const requiredString = (key: string, aliases: string[] = []) => {
    const value = aliases.reduce((found, alias) => found ?? a[alias], a[key]);
    return typeof value === "string" && value.trim().length > 0 ? null : `${key} must be a non-empty string`;
  };
  const optionalString = (key: string) => a[key] === undefined || typeof a[key] === "string" ? null : `${key} must be a string`;
  switch (name) {
    case "exec": return requiredString("command") ?? optionalString("cwd");
    case "read_file": return requiredString("path");
    case "write_file": return requiredString("path") ?? requiredString("content");
    case "edit_file": {
      const oldValue = a.oldString ?? a.old;
      const newValue = a.newString ?? a.new;
      if (typeof oldValue !== "string" || !oldValue) return "oldString/old must be a non-empty string";
      if (typeof newValue !== "string") return "newString/new must be a string";
      return requiredString("path");
    }
    case "process": {
      if (typeof a.op !== "string" || !a.op) return "process.op must be a non-empty string";
      if (a.op === "start") return requiredString("command");
      if (a.op === "status" || a.op === "kill") {
        if ((typeof a.pid !== "number" && typeof a.pid !== "string") || !Number.isFinite(Number(a.pid))) return "process.pid must be numeric";
      }
      return null;
    }
    case "memory_search": return optionalString("query") ?? optionalString("subject");
    case "memory_add": case "memory_update": return requiredString("text") ?? optionalString("subject");
    case "skill_load": return requiredString("name");
    case "web_fetch": return requiredString("url");
    case "project_note": return requiredString("id") ?? requiredString("text");
    case "connection_set": return requiredString("kind") ?? requiredString("name");
    case "connection_remove": return requiredString("id");
    case "tts_speak": return requiredString("text") ?? optionalString("voice");
    case "asr_transcribe": return requiredString("audio_b64") ?? optionalString("language");
    case "obsidian_read": return requiredString("name");
    case "obsidian_write": return requiredString("name") ?? requiredString("content");
    case "obsidian_search": return requiredString("query");
    case "share_file": return requiredString("path") ?? optionalString("title");
    case "dot_send": return requiredString("sessionId") ?? requiredString("message") ?? optionalString("mode");
    case "dot_status": case "dot_kill": return requiredString("sessionId");
    case "notify_user": return requiredString("title") ?? requiredString("body") ?? optionalString("device");
    default:
      // Device tools without a schema remain object-validated; unknown local
      // names are refused instead of being silently dispatched.
      return deviceTool || LOCAL_TOOL_NAMES.has(name) ? null : `unknown tool: ${name}`;
  }
}

/** P04 (Profile B): validate a model tool-call against a caller-supplied
 *  catalog schema using the SAME production validation path (device-ref
 *  schema + required/field checks). Returns null when valid, else the
 *  refusal reason. Execution authority is NOT here: the caller decides. */
export function validateCatalogToolArguments(
  name: string,
  args: unknown,
  parameters?: Record<string, unknown>,
): string | null {
  return validateToolArguments(name, args, parameters ? ({ deviceId: "catalog", tool: name, parameters } as DeviceToolRef) : undefined);
}

export class ExecutionAdapter {
  readonly #opts: ExecutionAdapterOptions;
  #procs = new Map<number, ProcEntry>();
  // LOOP-F03: the device-tool registry is refreshed at every dispatch by the
  // owning runtime (ChatRuntime.#getAdapter), so devices connected later, tools
  // removed, or capability changes are always reflected. The adapter instance
  // itself is kept (process lifecycle state #procs must survive the refresh).
  #deviceToolNames: Map<string, DeviceToolRef>;
  /** B-002: per-adapter elementary dispatch sequence (stable elemIndex for
   *  the durable dispatchKey; monotonically increasing, never reset). */
  #elemSeq = 0;
  /** ALPHA-GOV-P1R-01 (P1-R01): the seam gate, resolved ONCE in the
   *  constructor. Only the EXACT value true enables the gate. */
  readonly #authorRefusalClass: boolean;

  constructor(opts: ExecutionAdapterOptions) {
    this.#opts = opts;
    this.#deviceToolNames = opts.deviceToolNames;
    this.#authorRefusalClass = opts.authoritativeRefusalClassification === true;
  }

  /** LOOP-F03: swap in the live device-tool registry without recreating the
   *  adapter (process lifecycle state is preserved). */
  refreshRegistry(deviceToolNames: Map<string, DeviceToolRef>): void {
    this.#deviceToolNames = deviceToolNames;
  }

  /** ALPHA-GOV-P1R-01 (P1-R01): the seam-gated conversion of a PROVABLE
   *  pre-execution refusal into a structured not_applied outcome. The
   *  AUTHORITATIVE signal is the ERROR TYPE + its structured fields (the
   *  throw/catch site KNOWS the effect never started) — NEVER the error
   *  TEXT. Seam ABSENT => null => the caller flattens the baseline
   *  VERBATIM. Every other error yields null (control errors keep
   *  propagating; uncertain effects keep "unknown"). */
  #structuredPreExecRefusal(err: unknown, tool: string): { content: string; outcome: ActionOutcome } | null {
    if (!this.#authorRefusalClass) return null;
    if (err instanceof PreExecutionRefusalError) {
      const content = JSON.stringify({ error: err.code, tool, reason: err.message });
      return { content, outcome: { status: "failure", cause: err.code, effectState: "not_applied", content } };
    }
    if (err instanceof TransportError && err.status === "not_dispatched" && err.effectState === "not_applied") {
      const content = JSON.stringify({ error: err.cause, tool, reason: err.detail ?? err.message });
      return { content, outcome: { status: "failure", cause: err.cause, effectState: "not_applied", content } };
    }
    return null;
  }

  /** PER-INVOCATION guarded dispatch (P0-1/P0-2): every elementary dispatch
   *  crosses the SAME control boundary. When an ExecutionContext is present the
   *  adapter checks cancellation, the remaining deadline and the LIVE authority
   *  on the ACTUAL target (deviceId + method), then threads the ctx to the
   *  transport. edit_file's second guarded call is the BINDING re-check of
   *  fs.write performed immediately after fs.read (the write is authorized at
   *  the moment it is about to execute, not only at the tool-name preflight).
   *  When ctx is ABSENT (legacy/admin path) the gateway's OWN trusted authority
   *  governs the dispatch (explicit path, Q2).
   *
   *  P0-2 (Phase 5E): a DEVICE-OFFERED tool is dispatched over the generic
   *  "tool.invoke" protocol method, but the authorization binds the ACTUAL
   *  capability (the offered tool name), passed as `capability`. The transport
   *  authorizes the capability, so a generic "tool.invoke" grant can never
   *  authorize an arbitrary device tool. */
  async #guardedCall(ctx: import("./execution-context.ts").ExecutionContext | undefined, deviceId: string, method: string, params: unknown, capability?: string, hookOverride?: import("./durable-kernel.ts").DurableBoundaryHook, claimedWorkUnitId?: string): Promise<unknown> {
    if (ctx) {
      if (ctx.isCancelled()) {
        const err = new Error("cancelled before dispatch of " + method + " (interrupted wait)");
        (err as any).name = "AbortError";
        throw err;
      }
      if (ctx.isDeadlinePassed()) {
        const err = new Error("run deadline passed before dispatch of " + method);
        (err as any).name = "BudgetError";
        throw err;
      }
      const decision = ctx.authorize({ deviceId, operation: method, capability });
      this.#opts.dispatchAudit?.({ device: deviceId, op: method, decision: decision.authorized ? "allowed" : "denied", reason: decision.reason });
      if (!decision.authorized) {
        throw new AuthorizationDeniedError(deviceId, method, decision.reason ?? "not granted");
      }
      // Phase 5H: bind the invocation identity to the dispatch context so the
      // ToolBroker (and the transport) can tie an invocation-bound authorization
      // to THIS elementary op. The invocationId is derived from the method +
      // capability so a single approval maps to one invocation.
      const invocationId = ctx.invocationId ?? (method + ":" + (capability ?? ""));
      const dispatchCtx = ctx.withInvocationId(invocationId);
      // B002-F03-R (REV-B-002-07): the LIVE operational authority is
      // re-checked INSIDE the durable boundary (after the write-ahead
      // intent, before the transport) through the EXISTING ExecutionContext
      // authorize() — no new IAM surface.
      const operationalRecheck = () => ctx.authorize({ deviceId, operation: method, capability });
      // W03: the operationId the transport ACTUALLY uses (the invocation
      // identity carried in the derived dispatch context) is passed INTO the
      // durable boundary — it ties the verifier's attested operation to the
      // transported request.
      return await this.#durableTransport(deviceId, method, params, (p) => this.#opts.callDevice(deviceId, method, p, dispatchCtx, capability), capability, hookOverride, operationalRecheck, invocationId, claimedWorkUnitId);
    }
    return await this.#durableTransport(deviceId, method, params, (p) => this.#opts.callDevice(deviceId, method, p, ctx, capability), capability, hookOverride, undefined, undefined, claimedWorkUnitId);
  }

  /**
   * B-002 ACTIVE WIRING (opt-in): wrap ONE elementary transport call with the
   * durable boundary. ABSENT durableHook => this is a pass-through (zero
   * behaviour change). Wired: budget pre-commit + write-ahead intent BEFORE
   * the transport (a journal failure refuses the dispatch — fail-closed,
   * zero device effects); transport settlement THE MOMENT the transport
   * returns (B002-INT-01: structured outcome + cause persisted).
   * The hook NEVER decides whether to execute and provides NO verification
   * evidence (F05): effects stay unsettled => the mission is UNRESOLVED and
   * its result is BINDING for the kernel (B002-INT-04).
   */
  async #durableTransport(
    deviceId: string,
    method: string,
    params: unknown,
    transport: (params: unknown) => Promise<unknown>,
    capability?: string,
    hookOverride?: import("./durable-kernel.ts").DurableBoundaryHook,
    operationalRecheck?: () => { authorized: boolean; reason?: string },
    operationId?: string,
    claimedWorkUnitId?: string,
  ): Promise<unknown> {
    // B002-F01-R (REV-B-002-07): PER-INVOCATION hook — the caller may hand
    // the invocation's OWN durable hook (two CONCURRENT invocations of ONE
    // runtime stay isolated); absent => the adapter-level hook stands.
    const hook = hookOverride ?? this.#opts.durableHook;
    if (!hook) return await transport(params);
    // C-W03-R (REV-C-001-06 residual): the FROZEN PO-11 dispatch-boundary
    // check runs BEFORE the durable boundary — BEFORE hook.commitElementary
    // — for EVERY governed elementary dispatch. Conservative matrix:
    //   - authorized READ => PERMITTED within the binding ceiling (AU-5);
    //   - FIRST authorized-work mutation => PERMITTED only within the AU-5
    //     ceiling (+ B-003 at the mission level when no objective binds);
    //   - any SUBSEQUENT mutation whose novelty is INDETERMINABLE (no
    //     authoritative novelty evidence, or evidence colliding with the
    //     verified-effects registry) => REFUSED (fail closed);
    //   - UNKNOWN classification => treated as a MUTATION (fail closed).
    // The PO-11 effect class is NEVER derived from the journal's
    // effectClass:"idempotent" — idempotent does NOT mean non-mutating.
    const po11Resolver = this.#opts.po11Boundary;
    if (po11Resolver) {
      const po11Target = normalizedTargetOf(method, params);
      // C-W03-R: the resolver reads the AUTHORITATIVE mission context
      // from the PER-INVOCATION hook (po11BoundaryContext) — EXPLICITLY,
      // never global mutable state.
      const missionInputs = po11Resolver({ deviceId, method, capability, hook });
      // missionInputs === undefined => the invocation's kernel carries NO
      // presence-authority context (NON-GOVERNED construction: legacy
      // chat / rig kernels) => the presence PO-11 boundary does not apply
      // and the kernel's OWN B-002/B-003 discipline governs (UNCHANGED).
      // A GOVERNED launch ALWAYS carries the context (the gateway wires
      // it at kernel construction from the derived binding) => the check
      // ALWAYS runs there.
      if (missionInputs !== undefined) {
        const decision = po11DispatchBoundaryCheck({
          ...(missionInputs ?? {}),
          operation: { capability: capability ?? method, ...(po11Target !== undefined ? { target: po11Target } : {}) },
          // ONLY fs.read is a proven READ; everything else — including an
          // unknown classification — is a MUTATION (never "idempotent").
          effectClass: method === "fs.read" ? "read" : "mutation",
        });
        if (!decision.ok) {
          // Structured refusal BEFORE the durable boundary: the transport is
          // NEVER invoked and NOTHING is journaled (no write-ahead intent for
          // a dispatch that may never legally happen). The control error
          // propagates unflattened (isControlError) so the loop classifies it.
          throw new TransportError(deviceId, capability ?? method, "not_dispatched", "not_applied", decision.reason);
        }
      }
    }
    const elemIndex = ++this.#elemSeq;
    // Conservative effect class on THIS path: fs.read is a pure read;
    // everything else is unknown-class (the journal treats unknown like
    // non_idempotent). Never derived from the planner.
    const effectClass: "idempotent" | "unknown" = method === "fs.read" ? "idempotent" : "unknown";
    // W03 (REV-B-003-04): the ACTUAL dispatch context is passed INTO the
    // durable boundary AT THE BOUNDARY THAT KNOWS THE ACTUAL OPERATION,
    // BEFORE the write-ahead intent: deviceId, capability/method, the
    // normalized target from params, the operationId the transport ACTUALLY
    // uses (where supported) and the normalized params hash. Without a valid
    // verifyRef the dispatch stays UNVERIFIABLE — the toolName-only fallback
    // is for verifier LOOKUP ONLY, never sufficient proof.
    const normalizedTarget = normalizedTargetOf(method, params);
    const commit = hook.commitElementary({
      step: elemIndex, elemIndex, toolName: capability ?? method, args: params, effectClass,
      deviceId,
      capability: capability ?? method,
      ...(normalizedTarget !== undefined ? { target: normalizedTarget } : {}),
      ...(operationId !== undefined ? { operationId } : {}),
      normalizedParamsHash: stableHash(params),
      ...(claimedWorkUnitId !== undefined ? { claimedWorkUnitId } : {}),
    });
    if (!commit.ok) {
      // Structured refusal: the transport is NEVER called. A structured
      // not_dispatched control error propagates (isControlError keeps it
      // unflattened for the Recovery Policy).
      throw new TransportError(deviceId, capability ?? method, "not_dispatched", "not_applied", commit.reason);
    }
    // B002-F03 (REV-B-002-06): authority RE-CHECK inside the durable
    // boundary — AFTER the write-ahead intent is persisted and BEFORE the
    // transport is invoked. A revocation in this window refuses the dispatch
    // with a STRUCTURED, DURABLY RECORDED refusal (zero transport
    // invocations; the provable not_applied is settled — never simulated as
    // applied, never concealed as uncertain). A hook WITHOUT the recheck
    // seam fails CLOSED (no half-durable boundary).
    const recheck = typeof hook.recheckAuthority === "function"
      ? hook.recheckAuthority({ dispatchKey: commit.dispatchKey, toolName: capability ?? method })
      : { ok: false as const, reason: "recheck_unavailable:hook_partial" };
    if (!recheck.ok) {
      // Best effort: persist the structured refusal through the hook. A
      // journal failure here must NOT mask the refusal — the transport is
      // NEVER invoked either way.
      try {
        hook.refuseElementary?.({ dispatchKey: commit.dispatchKey, reason: recheck.reason });
      } catch { /* the journal is the failing component; the refusal propagates */ }
      throw new TransportError(deviceId, capability ?? method, "not_dispatched", "not_applied", recheck.reason);
    }
    // B002-F03-R (REV-B-002-07): LIVE AUTHORITY RE-CHECK of the OPERATIONAL
    // authority INSIDE the durable boundary — AFTER the write-ahead intent is
    // persisted and BEFORE the transport is invoked. The re-check consults
    // the EXISTING ExecutionContext authority (no new IAM surface). A denial
    // in this window refuses the dispatch with a STRUCTURED, DURABLY
    // RECORDED refusal: zero transport invocations, the provable not_applied
    // settled (never simulated as applied, never concealed as uncertain).
    if (operationalRecheck) {
      const live = operationalRecheck();
      if (!live.authorized) {
        const opReason = "operational_authority_revoked:" + (live.reason ?? "not granted");
        try {
          hook.refuseElementary?.({ dispatchKey: commit.dispatchKey, reason: opReason });
        } catch { /* the journal is the failing component; the refusal propagates */ }
        throw new TransportError(deviceId, capability ?? method, "not_dispatched", "not_applied", opReason);
      }
    }
    try {
      const result = await transport(params);
      // B002-R04: a RESOLVED transport promise is a TRANSPORT receipt only.
      // Any application-error shape in the resolved value (a structured
      // {error:...} failure or an adapter-level failure outcome) is NOT a
      // positive outcome — the dispatch settles as "error" so the recovery
      // fold never classifies it as transport-acknowledged.
      const appFailure = appFailureOf(result);
      if (appFailure) {
        hook.settleTransport({ dispatchKey: commit.dispatchKey, outcome: "error", detail: { cause: "application_error:" + appFailure.slice(0, 200) } });
        return result;
      }
      hook.settleTransport({ dispatchKey: commit.dispatchKey, outcome: "ok" });
      return result;
    } catch (err) {
      // Transport returned/raised: settlement IS persisted (structured cause).
      // B002-R04: the REAL structured effect state travels with the settlement:
      // a TransportError carrying effectState reports it ("unknown" => the
      // effect may have been applied; "not_applied" => provably not). A
      // non-TransportError raises BEFORE/AT the transport with no evidence:
      // effectMayBeApplied stays undefined (never fabricated).
      let cause = "unknown";
      let effectMayBeApplied: boolean | undefined;
      if (err instanceof TransportError) {
        cause = err.cause;
        // B002-R04: translate the trusted structured effect state into the
        // settlement detail. effectState is "applied" => the effect IS
        // claimed applied; "not_applied" => the trusted transport PROVES the
        // effect was not applied; "unknown" => possibly applied. Only a
        // trusted not_applied claim yields effectMayBeApplied=false; an
        // untrusted/unknown state yields undefined (never fabricated).
        if (err.effectState === "applied") effectMayBeApplied = true;
        if (err.effectState === "not_applied") effectMayBeApplied = false;
        if (err.effectState === "unknown" || !err.effectState) effectMayBeApplied = undefined;
      } else if ((err as any)?.name) cause = String((err as any).name);
      hook.settleTransport({ dispatchKey: commit.dispatchKey, outcome: "error", detail: { cause, effectMayBeApplied } });
      throw err;
    }
  }

  /**
   * B002-W01 (REV-B-002-03): the DMR refusal gate. When a durable boundary
   * hook IS wired, any tool whose effect is NOT covered by the boundary is
   * refused EXPLICITLY — no silent non-durable execution exists in DMR mode.
   * Covered: device tools dispatched over an explicit method, exec,
   * read_file, write_file, edit_file (composite of durable dispatches).
   * NOT covered: local mutation tools below and device tools offered
   * WITHOUT a method (the callTool path bypasses #guardedCall). Read-only
   * tools (memory_search, skill_*, web_fetch, *_list/read/search,
   * dot_list, dot_status, asr_transcribe, ...) are NOT mutations: they stay
   * out of the durable boundary and remain allowed unchanged.
   */
  #durableModeRefusal(name: string): ToolResult | null {
    if (!DMR_NON_DURABLE_MUTATIONS.has(name)) return null;
    const content = JSON.stringify({
      error: "durable_mode_refusal",
      tool: name,
      reason: "effect not covered by the durable elementary boundary (B002-W01: no silent non-durable execution in DMR mode)",
      policy: "B002-W01",
    });
    return {
      content,
      isError: true,
      semantics: "non_idempotent",
      outcome: { status: "failure", cause: "durable_mode_refusal", effectState: "not_applied", content },
    };
  }

  /**
   * Execute a single tool call and return its serialized result.
   * Never throws for handler-internal errors (they are surfaced as content,
   * matching the legacy chain). Throws only for programming errors.
   */
  async execute(name: string, args: any, tcId: string, ctx?: import("./execution-context.ts").ExecutionContext, hookOverride?: import("./durable-kernel.ts").DurableBoundaryHook, claimedWorkUnitId?: string, memoryInvocation?: MemoryInvocationInfo): Promise<ToolResult> {
    const opts = this.#opts;
    // B002-W01: explicit refusal FIRST — before any handler runs. Absent
    // durableHook (default) => untouched legacy behaviour.
    // B002-F01-R1 (REV-B-002-08): the gate keys on the EFFECTIVE hook — a
    // per-invocation hookOverride must NOT let a mutating operation bypass
    // the durable boundary simply by changing the way the hook is provided.
    const effectiveHook = hookOverride ?? opts.durableHook;
    if (effectiveHook) {
      const refusal = this.#durableModeRefusal(name);
      if (refusal) return refusal;
      const devRef0 = this.#deviceToolNames.get(name);
      if (devRef0 && !devRef0.method) {
        const content = JSON.stringify({
          error: "durable_mode_refusal",
          tool: name,
          reason: "device tool offered without an explicit method (callTool path); not covered by the durable elementary boundary (B002-W01)",
          policy: "B002-W01",
        });
        return { content, isError: true, semantics: "non_idempotent", outcome: { status: "failure", cause: "durable_mode_refusal", effectState: "not_applied", content } };
      }
    }
    const argumentError = validateToolArguments(name, args, this.#deviceToolNames.get(name));
    if (argumentError) return invalidToolArguments(name, argumentError);
    let content: unknown;
    // P15-A: a host-authority refusal carries a PROVABLE not_applied outcome
    // (ZERO store invocation — the effect never started); it must NOT be
    // flattened by classifyOutcome into the conservative "unknown" effect
    // state. ABSENT (the frozen baseline paths) => classifyOutcome stands.
    let forcedOutcome: ActionOutcome | undefined;
    try {
      const devRef = this.#deviceToolNames.get(name);
      if (devRef) {
        try {
          // P0-2 (Phase 5E): the ACTUAL capability is the offered tool name.
          // For a device tool dispatched over a method (exec/fs.read/fs.write)
          // the capability is that method; for a bare device tool the capability
          // is the tool name carried through the ToolBroker (callTool).
          content = devRef.method
            ? await this.#guardedCall(ctx, devRef.deviceId, devRef.method, args, devRef.method, hookOverride, claimedWorkUnitId)
            : await opts.callTool!(devRef.deviceId, devRef.tool, args, "chat", ctx);
        } catch (err) { const conv = this.#structuredPreExecRefusal(err, name); if (conv) { content = conv.content; forcedOutcome = conv.outcome; } else if (isControlError(err)) throw err; else content = "tool error: " + String(err); }
      } else if (name === "exec") {
        try { content = await this.#guardedCall(ctx, "local", "exec", { command: args.command, cwd: args.cwd }, undefined, hookOverride); } catch (err) { const conv = this.#structuredPreExecRefusal(err, "exec"); if (conv) { content = conv.content; forcedOutcome = conv.outcome; } else if (isControlError(err)) throw err; else content = "tool error: " + String(err); }
      } else if (name === "read_file") {
        try { content = await this.#guardedCall(ctx, "local", "fs.read", { path: args.path }, undefined, hookOverride); } catch (err) { const conv = this.#structuredPreExecRefusal(err, "read_file"); if (conv) { content = conv.content; forcedOutcome = conv.outcome; } else if (isControlError(err)) throw err; else content = "tool error: " + String(err); }
      } else if (name === "write_file") {
        try { content = await this.#guardedCall(ctx, "local", "fs.write", { path: args.path, content: args.content }, undefined, hookOverride); content = { ok: true, path: String(args.path), ...(opts.shareFile(String(args.path)) ?? {}) }; } catch (err) { const conv = this.#structuredPreExecRefusal(err, "write_file"); if (conv) { content = conv.content; forcedOutcome = conv.outcome; } else if (isControlError(err)) throw err; else content = "tool error: " + String(err); }
      } else if (name === "memory_search") {
        try {
          // P15-A (REV-G-001-53): host-verified subject resolution. The
          // resolver ABSENT or "not applicable" (undefined) => the BASELINE
          // call stands VERBATIM. A denial / an unresolvable subject =>
          // ZERO results — the store is NEVER searched unscoped (an absent
          // subject would expose the ENTIRE store; fail-closed).
          const res = opts.memorySubjectFor?.("search", args, { governedContext: memoryInvocation?.governedContext === true, governedMemorySubject: memoryInvocation?.governedMemorySubject });
          if (res === undefined) {
            // ALPHA-GOV-ISO-01 / ISO-BC03: with a runtime-resolved sessionId
            // the search is confined to the caller's AUTHORIZED visibility
            // (this session's private scope). ABSENT sessionId => pre-fix
            // unscoped baseline VERBATIM.
            const sid = typeof memoryInvocation?.sessionId === "string" ? memoryInvocation.sessionId.trim() : "";
            content = opts.memory.search(sid.length > 0
              ? { query: args.query, subject: args.subject, limit: args.limit ?? 5, visibility: { allow: [{ kind: "session", id: sid }] } }
              : { query: args.query, subject: args.subject, limit: args.limit ?? 5 });
          } else if (res.denial || typeof res.subject !== "string" || res.subject.length === 0) {
            content = [];
            this.#memoryAudit("search", res?.denial?.code ?? "memory_subject_unresolvable", res?.denial?.reason ?? "no host-resolved subject: ZERO results (the store was NEVER searched unscoped)");
          } else {
            // Search ONLY within the authorized scope: the resolved subject
            // OVERRIDES the model-supplied args.subject.
            // ISO-BC13: the SAME COMMON visibility decision (reused;
            // seam-gated) also confines this search -- seam ON => only this
            // session's private scope + the principal's personal scope are
            // admitted; seam ABSENT => the baseline stands VERBATIM.
            const vis = governedMemoryVisibilityDecision(memoryInvocation);
            content = opts.memory.search({ query: args.query, subject: res.subject, limit: args.limit ?? 5, ...(vis ? { visibility: { allow: vis.allow } } : {}) });
            this.#memoryAudit("search", "admitted", "scoped search under the host-resolved subject");
          }
        } catch (err) { content = "tool error: " + String(err); }
      } else if (name === "memory_add") {
        try {
          // P15-A: the subject is IMPOSED by the host. Resolver ABSENT /
          // not applicable => the BASELINE call stands VERBATIM. A denial /
          // an unresolvable subject => structured refusal, ZERO mutation.
          const res = opts.memorySubjectFor?.("add", args, { governedContext: memoryInvocation?.governedContext === true, governedMemorySubject: memoryInvocation?.governedMemorySubject });
          if (res === undefined) {
            // ALPHA-GOV-ISO-01 / ISO-BC01: the VISIBILITY scope is resolved by
            // the RUNTIME from the session (NEVER from a model-supplied
            // subject — that is a PROPOSAL, not consent). A conversation-
            // private fact lands under a session visibility scope by DEFAULT.
            // ABSENT sessionId => pre-fix baseline VERBATIM.
            const sid = typeof memoryInvocation?.sessionId === "string" ? memoryInvocation.sessionId.trim() : "";
            content = opts.memory.add({
              text: String(args.text),
              subject: args.subject ?? "user",
              ...(sid.length > 0 ? { visibility: { kind: "session" as const, id: sid } } : {}),
            });
          } else if (res.denial || typeof res.subject !== "string" || res.subject.length === 0) {
            content = this.#memoryRefusal("memory_add", res?.denial?.code ?? "memory_subject_unresolvable");
            forcedOutcome = this.#memoryRefusalOutcome(content);
            this.#memoryAudit("add", res?.denial?.code ?? "memory_subject_unresolvable", res?.denial?.reason ?? "no host-resolved subject: structured refusal (ZERO mutation)");
          } else {
            // A model-supplied args.subject is NEVER written: the record
            // lands ONLY in the host-resolved scope.
            // ISO-BC13: the record carries the COMMON write scope -- a
            // concrete runtime session => conversation-private. ISO-BC13-R2:
            // with the seam ACTIVE and NO runtime-resolved session there is NO
            // verifiable destination => the write is REFUSED BEFORE persistence
            // (ZERO mutation: an indeterminate record is NEVER written under an
            // active seam). Seam ABSENT => the baseline stands VERBATIM.
            const vis = governedMemoryVisibilityDecision(memoryInvocation);
            if (vis !== undefined && vis.writeScope === undefined) {
              content = this.#memoryRefusal("memory_add", "memory_destination_unverifiable");
              forcedOutcome = this.#memoryRefusalOutcome(content);
              this.#memoryAudit("add", "memory_destination_unverifiable", "isolation active with no runtime-resolved session: no verifiable destination (ZERO mutation)");
            } else {
              content = opts.memory.add({ text: String(args.text), subject: res.subject, ...(vis?.writeScope ? { visibility: vis.writeScope } : {}) });
              this.#memoryAudit("add", "admitted", "record written under the host-imposed subject");
            }
          }
        } catch (err) { content = "tool error: " + String(err); }
      } else if (name === "edit_file") {
        try {
          // P0-2 (Phase 5): the composite edit_file resolves to TWO elementary
          // dispatches (fs.read THEN fs.write). Each guarded call re-checks the
          // LIVE authority on the ACTUAL target immediately before dispatch. The
          // SECOND guarded call is the BINDING re-check of fs.write performed
          // immediately after fs.read completed: a grant revoked in between is
          // honoured (AUTH-R02) — the write is NOT executed.
          const r0: any = await this.#guardedCall(ctx, String(args.deviceId ?? "local"), "fs.read", { path: args.path }, undefined, hookOverride);
          const cur = String(r0?.content ?? "");
          const hits = cur.split(String(args.old)).length - 1;
          if (hits === 0) throw new PreExecutionRefusalError("edit_precondition_unmet", "edit_file: old string not found in " + String(args.path));
          if (hits > 1 && args.all !== true) throw new PreExecutionRefusalError("edit_precondition_unmet", "edit_file: old appears " + hits + " times; pass all=true to replace all");
          await this.#guardedCall(ctx, String(args.deviceId ?? "local"), "fs.write", { path: args.path, content: cur.split(String(args.old)).join(String(args.new)) }, undefined, hookOverride);
          content = { ok: true, replaced: hits, path: String(args.path) };
        } catch (err) { const conv = this.#structuredPreExecRefusal(err, "edit_file"); if (conv) { content = conv.content; forcedOutcome = conv.outcome; } else if (isControlError(err)) throw err; else content = "tool error: " + String(err); }
      } else if (name === "process") {
        try { content = await this.#runProcess(args); } catch (err) { content = "tool error: " + String(err); }
      } else if (name === "memory_update") {
        try {
          // P15-A: host-verified subject + ORIGINAL-SCOPE verification before
          // supersede. Resolver ABSENT / not applicable => the BASELINE call
          // stands VERBATIM.
          const res = opts.memorySubjectFor?.("update", args, { governedContext: memoryInvocation?.governedContext === true, governedMemorySubject: memoryInvocation?.governedMemorySubject });
          if (res === undefined) {
            // ALPHA-GOV-ISO-01 / ISO-BC06: when the runtime resolved a session
            // (the seam is ENABLED — production), the update is authorized ONLY
            // against a record that belongs to the CALLER'S OWN session scope.
            // The model-supplied subject stays a PROPOSAL; the visibility scope
            // is a RUNTIME decision and is PRESERVED across the supersession.
            // ABSENT sessionId => the pre-fix BASELINE stands VERBATIM (test
            // rigs / isolated historic compositions).
            const sid = typeof memoryInvocation?.sessionId === "string" ? memoryInvocation.sessionId.trim() : "";
            const rawUpdId = args.id;
            const targetId = rawUpdId !== undefined && rawUpdId !== null && String(rawUpdId).length > 0 ? String(rawUpdId) : undefined;
            if (sid.length > 0 && targetId !== undefined) {
              // Verify the ORIGINAL record BEFORE any mutation: zero partial
              // effect on refusal. An absent target and a target OUTSIDE the
              // caller's session yield the IDENTICAL refusal — NO ORACLE (the
              // diagnostic detail goes ONLY to the host audit).
              const target = opts.memory.get(targetId);
              const v = target?.visibility;
              const inScope = v !== undefined && v.kind === "session" && v.id === sid;
              if (target === undefined || !inScope) {
                content = this.#memoryRefusal("memory_update", "memory_target_not_modifiable");
                forcedOutcome = this.#memoryRefusalOutcome(content);
                this.#memoryAudit("update", "memory_target_not_modifiable", target === undefined ? "target identifier absent" : "target visibility outside the caller's session scope");
              } else {
                // PRESERVE the original (session) visibility across the update.
                content = opts.memory.add({ text: String(args.text), subject: args.subject ?? "user", visibility: { kind: "session" as const, id: sid } }, { supersedeIds: [targetId] });
                this.#memoryAudit("update", "admitted", "target verified inside the caller's session scope; superseded preserving visibility");
              }
            } else if (sid.length > 0) {
              // No supersede target: the update degrades to a SCOPED ADD under
              // the caller's session visibility (nothing superseded).
              content = opts.memory.add({ text: String(args.text), subject: args.subject ?? "user", visibility: { kind: "session" as const, id: sid } });
              this.#memoryAudit("update", "admitted", "no target id: scoped add under the caller's session visibility (nothing superseded)");
            } else {
              // Seam ABSENT (no runtime-resolved session): BASELINE VERBATIM.
              content = opts.memory.add({ text: String(args.text), subject: args.subject ?? "user" }, { supersedeIds: args.id ? [String(args.id)] : [] });
            }
          } else if (res.denial || typeof res.subject !== "string" || res.subject.length === 0) {
            // Authority denied / subject unresolvable => REFUSAL BEFORE the
            // operation (ZERO mutation; the target is never touched).
            content = this.#memoryRefusal("memory_update", res?.denial?.code ?? "memory_subject_unresolvable");
            forcedOutcome = this.#memoryRefusalOutcome(content);
            this.#memoryAudit("update", res?.denial?.code ?? "memory_subject_unresolvable", res?.denial?.reason ?? "no host-resolved subject: structured refusal (ZERO mutation)");
          } else {
            const effective = res.subject;
            // ISO-BC13: the SAME COMMON visibility decision (reused;
            // seam-gated) governs the replacement records' visibility.
            const vis = governedMemoryVisibilityDecision(memoryInvocation);
            const rawId = args.id;
            const id = rawId !== undefined && rawId !== null && String(rawId).length > 0 ? String(rawId) : undefined;
            if (id === undefined) {
              // No target id: the governed update degrades to a SCOPED ADD
              // (the destination subject is still host-imposed; nothing is
              // superseded). ISO-BC13-R2: with the seam ACTIVE and NO verifiable
              // destination the scoped add is REFUSED BEFORE persistence
              // (ZERO mutation). Seam ABSENT => baseline VERBATIM.
              if (vis !== undefined && vis.writeScope === undefined) {
                content = this.#memoryRefusal("memory_update", "memory_destination_unverifiable");
                forcedOutcome = this.#memoryRefusalOutcome(content);
                this.#memoryAudit("update", "memory_destination_unverifiable", "isolation active with no runtime-resolved session: no verifiable destination (ZERO mutation)");
              } else {
                content = opts.memory.add({ text: String(args.text), subject: effective, ...(vis?.writeScope ? { visibility: vis.writeScope } : {}) });
                this.#memoryAudit("update", "admitted", "no target id: scoped add under the host-imposed subject (nothing superseded)");
              }
            } else {
              // P15-A ownership: verify the ORIGINAL scope via get(id) BEFORE
              // supersede (the destination is the host-imposed subject). An
              // ABSENT target and a target OUTSIDE the admitted scope yield
              // the IDENTICAL refusal — NO ORACLE (identical code + identical
              // tool content); the diagnostic detail (which case) goes ONLY
              // to the host audit. Supersede between incompatible scopes is
              // therefore FORBIDDEN.
              const target = opts.memory.get(id);
              if (target === undefined || target.subject !== effective) {
                content = this.#memoryRefusal("memory_update", "memory_target_not_modifiable");
                forcedOutcome = this.#memoryRefusalOutcome(content);
                this.#memoryAudit("update", "memory_target_not_modifiable", target === undefined ? "target identifier absent" : "target subject outside the admitted scope");
              } else {
                // ISO-BC13-R1: the ORIGINAL record's visibility (the DESTINATION
                // visibility) is verified BEFORE any substitution -- the SAME
                // guarantee the legacy path has. Two conversations of the SAME
                // principal can share the SAME subject while holding DISTINCT
                // private memories: the semantic subject check ALONE would let a
                // governed substitution overwrite ANOTHER session's private
                // record. With the seam ACTIVE the modification is authorized
                // ONLY against a record whose visibility is EXACTLY the
                // caller's OWN runtime session scope (the COMMON write scope
                // from the ONE COMMON decision -- no forked visibility logic);
                // the substitute PRESERVES the target's ORIGINAL visibility (a
                // transfer is NOT authorized here). Seam ABSENT (vis undefined)
                // => the subject-only baseline stands VERBATIM.
                const v = target.visibility;
                const dest = vis?.writeScope;
                const destVerified = vis === undefined || (v !== undefined && dest !== undefined && v.kind === dest.kind && v.id === dest.id);
                if (!destVerified) {
                  // Identical refusal code + IDENTICAL tool content as the
                  // absent-target / foreign-subject refusals -- NO ORACLE (the
                  // diagnostic detail goes ONLY to the host audit). ZERO
                  // mutation: the target is never touched.
                  content = this.#memoryRefusal("memory_update", "memory_target_not_modifiable");
                  forcedOutcome = this.#memoryRefusalOutcome(content);
                  this.#memoryAudit("update", "memory_target_not_modifiable", v === undefined ? "target carries no verifiable visibility: no authorized destination for modification" : "target visibility outside the caller's authorized destination scope");
                } else {
                  // PRESERVE the ORIGINAL visibility across the supersession
                  // (under the active seam it IS the caller's session scope;
                  // with the seam ABSENT the baseline stamps NOTHING).
                  const stamped = vis === undefined ? undefined : v;
                  content = opts.memory.add({ text: String(args.text), subject: effective, ...(stamped !== undefined ? { visibility: stamped } : {}) }, { supersedeIds: [id] });
                  this.#memoryAudit("update", "admitted", "target verified inside the admitted scope and destination; superseded PRESERVING the original visibility");
                }
              }
            }
          }
        } catch (err) { content = "tool error: " + String(err); }
      } else if (name === "skill_list") {
        try { content = opts.skills ? { skills: opts.skills.list() } : { error: "skills not wired" }; } catch (err) { content = "tool error: " + String(err); }
      } else if (name === "skill_load") {
        try { const txt = opts.skills?.read(String(args.name)); content = txt ? txt.slice(0, 20000) : { error: "no such skill" }; } catch (err) { content = "tool error: " + String(err); }
      } else if (name === "web_fetch") {
        try { content = await opts.webFetch(String(args.url)); } catch (err) { content = "tool error: " + String(err); }
      } else if (name === "project_list") {
        try { content = { projects: (opts.projects?.() ?? []).map((p) => ({ id: p.id, name: p.name, notes: p.notes, sessions: p.sessions })) }; } catch (err) { content = "tool error: " + String(err); }
      } else if (name === "project_note") {
        try {
          const id = String(args.id);
          const cur = (opts.projects?.() ?? []).find((p) => p.id === id);
          if (!cur) { content = { error: "unknown project id " + id }; }
          else {
            const notes = cur.notes ? cur.notes + " | " + String(args.text) : String(args.text);
            content = opts.projectSetNotes?.(id, notes.slice(0, 2000)) ?? { error: "project_note unavailable" };
          }
        } catch (err) { content = "tool error: " + String(err); }
      } else if (name === "connection_list") {
        try { content = { connections: (opts.connections?.() ?? []).map((c) => ({ ...c, config: Object.fromEntries(Object.entries(c.config ?? {}).map(([k, v]) => [k, /(token|secret|key|password|apikey|api_key|credential)/i.test(k) ? String(v).slice(0, 4) + "...." : String(v)])) })) }; } catch (err) { content = "tool error: " + String(err); }
      } else if (name === "connection_set") {
        try { const c = opts.connectionUpsert?.({ kind: String(args.kind), name: String(args.name), status: args.status ? String(args.status) : undefined, details: args.details ? String(args.details) : undefined, config: args.config && typeof args.config === "object" ? args.config : undefined, id: args.id ? String(args.id) : undefined }); content = c ? { ok: true, connection: c } : "tool error: connection_upsert not wired"; } catch (err) { content = "tool error: " + String(err); }
      } else if (name === "tts_speak") {
        try {
          if (!opts.voiceTts) { content = { error: "voiceTts not wired" }; }
          else {
            const wav = await opts.voiceTts(String(args.text), args.voice ? String(args.voice) : undefined);
            const dir = opts.voiceCfg ? opts.voiceCfg().tts.url : "http://127.0.0.1:8090";
            const fname = "tts-" + Date.now() + ".wav";
            const { join } = await import("node:path");
            const { tmpdir } = await import("node:os");
            const { writeFileSync } = await import("node:fs");
            const path = join(tmpdir(), fname);
            writeFileSync(path, Buffer.from(wav));
            content = { ok: true, path, size: wav.length, url: "/file?path=" + encodeURIComponent(path), name: fname, kind: "audio", mime: "audio/wav" };
          }
        } catch (err) { content = "tool error: " + String(err); }
      } else if (name === "asr_transcribe") {
        try {
          if (!opts.voiceAsr) { content = { error: "voiceAsr not wired" }; }
          else { const text = await opts.voiceAsr(String(args.audio_b64), args.language ? String(args.language) : undefined); content = { ok: true, text }; }
        } catch (err) { content = "tool error: " + String(err); }
      } else if (name === "obsidian_list") {
        try {
          if (!opts.obsidian) { content = { error: "obsidian not wired" }; }
          else { const notes = opts.obsidian.list(args.prefix ? String(args.prefix) : undefined, Number(args.limit ?? 50)); content = { notes: notes.map(n => ({ name: n.name, size: n.size, mtime: n.mtime })) }; }
        } catch (err) { content = "tool error: " + String(err); }
      } else if (name === "obsidian_read") {
        try {
          if (!opts.obsidian) { content = { error: "obsidian not wired" }; }
          else { const text = opts.obsidian.read(String(args.name)); content = text !== null ? { ok: true, text } : { error: "note not found" }; }
        } catch (err) { content = "tool error: " + String(err); }
      } else if (name === "obsidian_write") {
        try {
          if (!opts.obsidian) { content = { error: "obsidian not wired" }; }
          else { const r = opts.obsidian.write(String(args.name), String(args.content), Boolean(args.append)); content = { ok: r.ok, path: r.path }; }
        } catch (err) { content = "tool error: " + String(err); }
      } else if (name === "obsidian_search") {
        try {
          if (!opts.obsidian) { content = { error: "obsidian not wired" }; }
          else { const hits = opts.obsidian.search(String(args.query), Number(args.limit ?? 10)); content = { hits }; }
        } catch (err) { content = "tool error: " + String(err); }
      } else if (name === "connection_remove") {
        try { content = { ok: opts.connectionRemove?.(String(args.id)) ?? false }; } catch (err) { content = "tool error: " + String(err); }
      } else if (name === "share_file") {
        try { const f = opts.shareFile(String(args.path), args.title ? String(args.title) : undefined); if (!f) throw new Error("file not found: " + String(args.path)); content = f; } catch (err) { content = "tool error: " + String(err); }
      } else if (name === "dot_list") {
        // D-W04-R: a governed session is NEVER listed as a plain dot (the
        // hook also fails CLOSED on a corrupt recognition — the list stays
        // empty rather than leaking an unrecognizable session).
        try { const gsr = opts.governedSessionRefusal; const ds = opts.sessions.list({}).filter(function (x) { return x.kind === 'dot' && !(gsr && gsr(x.id)); }); content = ds.map(function (x) { return { id: x.id, title: x.title, lastActiveAt: x.lastActiveAt, archived: x.archived }; }); } catch (err) { content = 'tool error: ' + String(err); }
      } else if (name === "dot_send") {
        try {
          const target = String(args.sessionId);
          const msg = String(args.message);
          const mode = String(args.mode ?? "steer");
          // D-W04-R: a governed target session is NEVER steered/queued/
          // taken over through the legacy in-chat surface (refuse; the
          // scoped governed delivery path never routes through here).
          const govRefusal = opts.governedSessionRefusal ? opts.governedSessionRefusal(target) : null;
          if (govRefusal) {
            content = { error: govRefusal };
          } else if (mode === "take_over") {
            opts.interrupt?.(target);
            const r2 = await opts.chat(target, msg, {});
            content = { ok: true, mode, reply: String(r2.text ?? "").slice(0, 800) };
          } else if (mode === "queue") {
            content = { ok: opts.queue?.(target, msg) ?? false, mode };
          } else {
            content = { ok: opts.steer?.(target, msg) ?? false, mode };
          }
        } catch (err) { content = "tool error: " + String(err); }
      } else if (name === "notify_user") {
        try { content = { ok: (await opts.notify?.(String(args.title), String(args.body), args.device ? String(args.device) : undefined)) ?? false }; }
        catch (err) { content = "tool error: " + String(err); }
      } else if (name === "dot_status") {
        try {
          // D-W04-R: the cognitive context (entries) of a governed session
          // is NEVER read through the legacy in-chat surface (refuse; the
          // hook fails CLOSED on a corrupt recognition).
          const govRefusal = opts.governedSessionRefusal ? opts.governedSessionRefusal(String(args.sessionId)) : null;
          if (govRefusal) { content = { error: govRefusal }; }
          else {
            const ds = opts.sessions.get(String(args.sessionId));
            if (!ds) { content = { error: 'unknown session' }; }
            else {
              const lim = Number(args.limit ?? 6);
              const ents = ds.entries.slice(-lim).map(function (e) {
                var t = undefined;
                if (e.kind === 'chat' && e.data && typeof e.data === 'object') t = String((e.data as Record<string, unknown>).text ?? '');
                return { seq: e.seq, from: e.from, kind: e.kind, text: t };
              });
              content = { id: ds.id, title: ds.title, kind: ds.kind, archived: !!ds.archived, entries: ents };
            }
          }
        } catch (err) { content = 'tool error: ' + String(err); }
      } else if (name === "dot_kill") {
        // D-W04-R: a governed session is NEVER archived through the legacy
        // in-chat surface (refuse; fail closed on a corrupt recognition).
        try { const govRefusal = opts.governedSessionRefusal ? opts.governedSessionRefusal(String(args.sessionId)) : null; content = govRefusal ? { error: govRefusal } : { ok: opts.sessions.archive(String(args.sessionId), true) }; } catch (err) { content = "tool error: " + String(err); }
      } else {
        content = "unknown tool: " + name;
      }
    } catch (err) {
      // P0-2: control errors (authorization denial / cancellation / deadline)
      // are NOT flattened into a tool error — they propagate so the loop can
      // classify them (escalate, never replan a denied or cancelled effect).
      if (isControlError(err)) throw err;
      // Defensive: the chain above catches handler errors, but a synchronous
      // throw outside a try (e.g. bad args shape) is surfaced too.
      content = "tool error: " + String(err);
    }
    // LOOP-F01: structured classification — no string-matching downstream.
    // P15-A: a host-authority refusal keeps its PROVABLE not_applied
    // outcome (forcedOutcome); every other path is UNCHANGED.
    const outcome = forcedOutcome ?? classifyOutcome(content);
    const serialized = typeof content === "string" ? content : JSON.stringify(content);
    return {
      content: serialized,
      isError: outcome.status === "failure",
      semantics: semanticsForTool(name, this.#deviceToolNames),
      outcome,
    };
  }

  /**
   * LOOP-F01 (Phase 4): structured outcome variant. Returns the full
   * ActionOutcome so the Cognitive Loop can recognise WHEN an action must not
   * be re-executed, without inspecting the serialized content string.
   */
  async executeOutcome(name: string, args: any, tcId: string, ctx?: import("./execution-context.ts").ExecutionContext, hookOverride?: import("./durable-kernel.ts").DurableBoundaryHook, claimedWorkUnitId?: string, memoryInvocation?: MemoryInvocationInfo): Promise<{ outcome: ActionOutcome; semantics: ActionSemantics }> {
    // P0-1 (Phase 5): the execution context is PASSED EXPLICITLY (per-invocation,
    // never a shared global field). A cancelled run must NOT launch a new effect
    // (even inside a composite op). The distinction "interrupted wait" vs
    // "cancelled effect" is preserved: not_applied here means the effect never
    // started; a mutation already in flight is handled by the transport layer
    // (TRANSPORT-01) and keeps UNKNOWN effect state until its outcome is known.
    if (ctx?.isCancelled()) {
      return {
        outcome: { status: "failure", cause: "cancelled_before_dispatch", effectState: "not_applied", content: "cancelled: effect not started (interrupted wait)" },
        semantics: "non_idempotent",
      };
    }
    const res = await this.execute(name, args, tcId, ctx, hookOverride, claimedWorkUnitId, memoryInvocation);
    // BC03 (REV-G-001-97 §2): ENTRY-LEVEL audit of EVERY tool invocation and
    // its settled outcome (observational seam; ABSENT => baseline unchanged).
    this.#opts.dispatchAudit?.({
      tool: name,
      device: "local",
      op: name,
      decision: res.outcome && res.outcome.status === "failure" ? "denied" : "allowed",
      reason: res.outcome ? res.outcome.cause : undefined,
    });
    return { outcome: res.outcome!, semantics: res.semantics };
  }

  // ---- P15-A: governed memory tool authority helpers ----

  /** P15-A: the structured refusal content. The reason is a CONSTANT string
   *  per (tool, code): the refusal content carries NO diagnostic detail —
   *  the no-oracle rule keeps "nonexistent" and "not yours" byte-identical
   *  (the detail lives ONLY in the host audit). */
  #memoryRefusal(tool: string, code: string): Record<string, unknown> {
    return {
      error: code,
      tool,
      reason: "host-verified memory authority refused this operation (fail-closed; P15-A)",
      policy: "P15-A",
    };
  }

  /** P15-A: the PROVABLE not_applied outcome of a refusal (ZERO store
   *  invocation — the effect never started; the recovery fold must never
   *  read a refusal as a possibly-applied mutation). */
  #memoryRefusalOutcome(refusal: Record<string, unknown>): ActionOutcome {
    // The outcome content is the EXACT serialized refusal (byte-identical
    // across the identical refusal cases — the no-oracle rule).
    return { status: "failure", cause: "memory_authority_refusal", effectState: "not_applied", content: JSON.stringify(refusal) };
  }

  /** P15-A: the host audit (diagnostic detail ONLY — it NEVER influences
   *  the tool-result content). ABSENT => zero audit; a throwing auditor is
   *  isolated (the operation outcome NEVER depends on the audit). */
  #memoryAudit(op: MemoryToolOp, code: string, detail: string): void {
    const audit = this.#opts.memoryToolAudit;
    if (!audit) return;
    try { audit({ op, code, detail }); } catch { /* the audit never influences the operation */ }
  }

  // ---- process lifecycle (moved from chat.ts #runProcess) ----
  async #runProcess(args: any): Promise<unknown> {
    const op = String(args?.op ?? "");
    if (op === "start") {
      if (typeof args.command !== "string") throw new Error("process.start: command required");
      const { openSync } = await import("node:fs");
      const { spawn } = await import("node:child_process");
      const { tmpdir } = await import("node:os");
      const log = tmpdir() + "/oh-proc.log";
      const fd = openSync(log, "a");
      const child = spawn("/bin/sh", ["-c", String(args.command)], { cwd: args.cwd ? String(args.cwd) : undefined, detached: true, stdio: ["ignore", fd, fd] });
      const pid = child.pid ?? -1;
      child.on("error", () => { /* surfaced via status */ });
      this.#procs.set(pid, { child, log: String(log) });
      return { pid, log: String(log), started: true };
    }
    if (op === "status") {
      const p = this.#procs.get(Number(args.pid));
      if (!p) return { running: false, unknown: true, reason: "unknown pid (list known, or start)" };
      const { readFile } = await import("node:fs/promises");
      let tail = "";
      try { tail = (await readFile(p.log, "utf-8")).slice(-2000); } catch { tail = "(no output yet)"; }
      return { running: p.child.exitCode === null, code: p.child.exitCode ?? undefined, tail };
    }
    if (op === "kill") {
      const p = this.#procs.get(Number(args.pid));
      if (!p) return { ok: false, reason: "unknown pid" };
      try { p.child.kill("SIGTERM"); } catch { /* already dead */ }
      return { ok: true };
    }
    if (op === "list") {
      return [...this.#procs.entries()].map(([pid, p]) => ({ pid, running: p.child.exitCode === null }));
    }
    throw new Error("process: unknown op " + op);
  }
}

// ============================================================================
// Shared helpers (moved from chat.ts, used by the adapter + runtime)
// ============================================================================

/** Resolve a file path to a shareable descriptor (kind/mime/size/url) or null. */
export function resolveShareFile(path: string, title?: string): { file: { path: string; name: string; kind: string; mime: string; size: number; url: string; title?: string } } | null {
  try {
    const { statSync } = require("node:fs");
    const st = statSync(path);
    if (!st.isFile()) return null;
    const name = basename(path);
    const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
    const AUDIO = new Set(["wav", "mp3", "m4a", "ogg", "flac", "aac", "opus"]);
    const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg"]);
    const TEXT = new Set(["txt", "md", "json", "csv", "log", "js", "ts", "py", "yaml", "yml", "html", "css", "xml"]);
    const kind = AUDIO.has(ext) ? "audio" : IMAGE.has(ext) ? "image" : TEXT.has(ext) ? "text" : "file";
    const mime = kind === "audio" ? (ext === "wav" ? "audio/wav" : "audio/mpeg") : kind === "image" ? (ext === "png" ? "image/png" : "image/jpeg") : "application/octet-stream";
    return { file: { path, name, kind, mime, size: st.size, url: "/file?path=" + encodeURIComponent(path), ...(title ? { title } : {}) } };
  } catch { return null; }
}

/** Fetch a public URL (web_fetch tool). Blocks private/loopback addresses. */
export async function webFetch(url: string): Promise<unknown> {
  const u = new URL(url);
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("web_fetch: only http(s) allowed");
  const h = u.hostname.toLowerCase();
  const blocked = h === "localhost" || h.startsWith("127.") || h.startsWith("10.") || h.startsWith("192.168.") || h.startsWith("0.") || h === "[::1]" || h === "::1" || h.endsWith(".local") || h.endsWith(".internal");
  if (blocked) throw new Error("web_fetch: private addresses are blocked");
  const res = await fetch(u, { signal: AbortSignal.timeout(30000), redirect: "follow", headers: { "user-agent": "O-Harness/1.0 (web_fetch)" } });
  const ct = res.headers.get("content-type") ?? "";
  const buf = Buffer.from(await res.arrayBuffer());
  const isText = ct.includes("text") || ct.includes("json") || ct.includes("xml") || ct.includes("javascript") || ct.includes("html");
  return { status: res.status, contentType: ct, size: buf.length, body: isText ? buf.toString("utf8").slice(0, 20000) : "(binary, " + buf.length + " bytes)" };
}
