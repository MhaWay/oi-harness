// OI — A-004 Step 04: Authoritative OI Context
// GPT pipeline: Resolve Deployment -> Acquire Snapshot -> Compile Context ->
//   Serialize Provider Request -> Validate Complete Budget ->
//   VALID: provider invocation / INVALID: fail-closed, no fallback.
//
// ACTIVE-01..10 acceptance criteria implemented here:
//   ACTIVE-01 provider receives actually-compiled ContextView
//   ACTIVE-02 compile failure -> zero inference + zero dispatch
//   ACTIVE-03 missing config -> fail-closed
//   ACTIVE-04 Foundation + current message preserved
//   ACTIVE-05 roles + provenance preserved (NOT concatenated into one prompt)
//   ACTIVE-06 budget verified on complete request
//   ACTIVE-07 output reserve linked to generation limit
//   ACTIVE-08 model selected correctly per-request
//   ACTIVE-09 no automatic fallback to legacy
//   ACTIVE-10 legacy + shadow without regressions
//
// GPT: "Manteniamo il Cognitive Loop completo per lo step 05.
//  Prima dimostriamo che OI controlla correttamente cio' che il modello riceve,
//  poi gli affidiamo il controllo dell'esecuzione."

import type {
  ContextView,
  ContextAtom,
  CompileResult,
  Tokenizer,
  Decision,
  Budget,
  ContextSource,
} from "./context/types.ts";
import { compile } from "./context/compiler.ts";
import type { ShadowSnapshot } from "./shadow.ts";
import { snapshotMemoryPort } from "./shadow.ts";
import { identitySource, grantsSource } from "./authority.ts";
import type { DeploymentProfile, ResolvedBudgetOptions, ResolveDeploymentOptions, RuntimeConfigResolutionInput } from "./deployment.ts";
import { resolveDeployment, resolveRuntimeConfig, isDeploymentActiveReady } from "./deployment.ts";
import { createModelAccountingAdapter } from "./token-accounting.ts";
import type { GrantsStore } from "@o-harness/core";

// ============================================================================
// Types
// ============================================================================

/**
 * The role-preserving message structure for the OI authoritative path.
 * GPT ACTIVE-05: do NOT concatenate Foundation/conversation/memory into one
 * system prompt — it alters the instruction hierarchy and raises
 * prompt-injection risk. Each layer gets its own message with provenance.
 */
export interface OiMessage {
  role: "system" | "user" | "assistant";
  content: string;
  /** Provenance: which layer/kind produced this message. */
  provenance: {
    layer: 0 | 1 | 2;
    kind: string;
    sourceId: string;
  };
}

/**
 * The authoritative context request: everything needed to validate that
 * the payload sent to the provider is correct.
 */
export interface AuthoritativeRequest {
  /** The deployment profile (resolved per-request). */
  deployment: DeploymentProfile;
  /** The compiled context view. */
  view: ContextView;
  /** The role-preserving messages to send to the provider. */
  messages: OiMessage[];
  /** Tool definitions. */
  tools: Array<{ type: string; function: { name: string; description?: string; parameters?: unknown } }>;
  /** Resolved budget options (output reserve, context window). */
  budget: ResolvedBudgetOptions;
  /** The model id actually used for this request. */
  modelId: string;
  /**
   * F01 (ACTIVE-F01): the accounting adapter that governed counting for this
   * request. Exposed so ChatRuntime's revalidation path uses the SAME instance
   * (single source of accounting) instead of a separate heuristic tokenizer.
   */
  accountingAdapter: import("./token-accounting.ts").AccountingAdapter;
}

/**
 * Validation result for the complete provider request.
 * ACTIVE-06: budget verified on complete request.
 */
export interface RequestValidation {
  valid: boolean;
  /** Total input tokens (system + context + conversation + tools). */
  inputTokens: number;
  /** Output reserve tokens. */
  outputReserve: number;
  /** Context window limit. */
  contextWindow: number;
  /** Whether input + outputReserve <= contextWindow. */
  fits: boolean;
  /** Overflow amount (0 if fits). */
  overflow: number;
  /** Human-readable recommendation. */
  recommendation: string;
  /**
   * F03 (ACTIVE-F03): the EXPLICIT prudential margin added to the budget check
   * (per message + per tool overhead) when the accounting adapter is not exact.
   * This is NOT obtained by counting provenance or other non-wire metadata.
   */
  prudentialMargin: number;
}

/**
 * The result of building an authoritative context.
 * ACTIVE-02: compile failure -> zero inference + zero dispatch.
 */
export interface AuthoritativeResult {
  /** Whether the context was built and validated successfully. */
  ok: boolean;
  /** The authoritative request (if ok). */
  request?: AuthoritativeRequest;
  /** The validation result (if ok). */
  validation?: RequestValidation;
  /** Error messages (if !ok). */
  errors: string[];
  /** Diagnostics for observability. */
  diagnostics: string[];
  /** Whether the compile actually completed (vs. skipped). */
  compileCompleted: boolean;
}

/**
 * F03 (ACTIVE-F03): the mutable runtime state for the OI authoritative path.
 * Carried through the entire conversation (initial compile + every tool-loop
 * turn) so that the validated payload and the sent payload are always in sync.
 *
 * - `request`: the authoritative request (messages, tools, budget, deployment)
 * - `liveMessages`: the working message array (mutated during the tool loop
 *   with tool results, steering, reminders, etc.)
 * - `deployment`: the resolved deployment profile (single instance)
 * - `budget`: the resolved budget options
 * - `tokenizer`: the tokenizer used for validation
 */
export interface OiRequestState {
  request: AuthoritativeRequest;
  liveMessages: Array<{ role: string; content: string; provenance?: OiMessage["provenance"] }>;
  deployment: DeploymentProfile;
  budget: ResolvedBudgetOptions;
  tokenizer: Tokenizer;
}

// ============================================================================
// Message serialization (role-preserving, ACTIVE-05)
// ============================================================================

/**
 * Serialize a ContextView into role-preserving messages.
 *
 * GPT ACTIVE-05: Foundation (L0), Execution (L1), Knowledge (L2), and
 * conversation are kept as SEPARATE messages with provenance, NOT
 * concatenated into a single system prompt.
 *
 * Layer mapping:
 *   L0 Foundation (identity, grants) -> system message (highest priority)
 *   L1 Execution (mission, observation) -> system message (execution context)
 *   L2 Knowledge (memory, conversation) -> separate messages per atom
 *
 * The current user message is ALWAYS preserved (ACTIVE-04).
 *
 * F04 (ACTIVE-F04) — trust boundaries are INDEPENDENT of layers:
 *   - The assistant identity instructions (CHAT_SYSTEM) are passed in as
 *     `systemPrompt` and become the FIRST system message. Foundation atoms
 *     never replace them.
 *   - Only trusted kinds (mission, observation) may be promoted to system
 *     messages. Conversation-derived content (summaries, memory, chat turns)
 *     is NEVER a system instruction, regardless of which layer it sits on.
 *   - parseRole() whitelists only "user"/"assistant"; anything else falls
 *     back to "user" (a TypeScript cast is not runtime validation).
 */
export function serializeViewToMessages(
  view: ContextView,
  currentUserMessage: string,
  systemPrompt?: string,
): OiMessage[] {
  const messages: OiMessage[] = [];

  // F04: assistant identity instructions come first, as the first system message.
  if (systemPrompt) {
    messages.push({
      role: "system",
      content: systemPrompt,
      provenance: { layer: 0, kind: "identity", sourceId: "chat-system" },
    });
  }

  // Group atoms by layer
  const l0Atoms = view.atoms.filter((a) => a.layer === 0);
  const l1Atoms = view.atoms.filter((a) => a.layer === 1);
  const l2Atoms = view.atoms.filter((a) => a.layer === 2);

  // L0 Foundation: identity + grants as a single system message
  if (l0Atoms.length > 0) {
    const content = l0Atoms
      .map((a) => "[" + a.kind + ":" + a.id + "] " + stringifyPayload(a.payload))
      .join("\n");
    messages.push({
      role: "system",
      content: "FOUNDATION (identity and grants — authoritative, do not modify):\n" + content,
      provenance: { layer: 0, kind: "foundation", sourceId: "foundation" },
    });
  }

  // F04: L1 atoms are promoted to a system message ONLY when their kind is
  // trusted (mission/observation). Conversation-derived L1 content (e.g.
  // summaries, which the session-history source now classifies as "memory")
  // is downgraded to a user-role message. Layer alone never grants authority.
  const trustedL1Kinds = new Set(["mission", "observation"]);
  const trustedL1 = l1Atoms.filter((a) => trustedL1Kinds.has(a.kind));
  const untrustedL1 = l1Atoms.filter((a) => !trustedL1Kinds.has(a.kind));

  if (trustedL1.length > 0) {
    const content = trustedL1
      .map((a) => "[" + a.kind + ":" + a.id + "] " + stringifyPayload(a.payload))
      .join("\n");
    messages.push({
      role: "system",
      content: "EXECUTION CONTEXT (mission and environment):\n" + content,
      provenance: { layer: 1, kind: "execution", sourceId: "execution" },
    });
  }

  // L2 Knowledge + untrusted L1: memory + conversation as separate messages
  // (provenance preserved, never system instructions)
  for (const atom of [...untrustedL1, ...l2Atoms]) {
    messages.push({
      role: atom.kind === "conversation" ? parseRole(atom) : "user",
      content: stringifyPayload(atom.payload),
      provenance: { layer: atom.layer, kind: atom.kind, sourceId: atom.origin },
    });
  }

  // ACTIVE-04: current user message ALWAYS preserved (last message)
  messages.push({
    role: "user",
    content: currentUserMessage,
    provenance: { layer: 2, kind: "conversation", sourceId: "current-message" },
  });

  return messages;
}

function stringifyPayload(payload: unknown): string {
  if (typeof payload === "string") return payload;
  try {
    return JSON.stringify(payload);
  } catch {
    return String(payload);
  }
}

/**
 * F03 (ACTIVE-F03): convert authoritative messages to the wire format.
 * Provenance is used for accounting/validation but is NOT sent to the
 * provider (it is metadata, not part of the model's context).
 */
export function toWireMessages(messages: OiMessage[]): Array<{ role: string; content: string }> {
  return messages.map((m) => ({ role: m.role, content: m.content }));
}

/**
 * F04 (ACTIVE-F04): runtime role whitelist. A TypeScript cast is NOT runtime
 * validation — only "user" and "assistant" are accepted; anything else (a
 * malicious payload claiming role:"system", a missing field, malformed JSON)
 * falls back to "user". Conversation content never becomes a system
 * instruction.
 */
function parseRole(atom: ContextAtom): "user" | "assistant" {
  try {
    const parsed = JSON.parse(String(atom.payload));
    if (parsed && typeof parsed.role === "string" && (parsed.role === "user" || parsed.role === "assistant")) {
      return parsed.role;
    }
  } catch { /* not JSON */ }
  return "user";
}

// ============================================================================
// Complete request validation (ACTIVE-06)
// ============================================================================

/**
 * Validate the complete provider request against the deployment budget.
 *
 * GPT pipeline: "Validate Complete Budget (input+output reserve <= deployment limit)"
 * "Final check on payload ACTUALLY sent to provider, not just compiler internal
 *  representation."
 *
 * This function computes the ACTUAL token count of the messages that will be
 * sent to the provider, adds the output reserve, and checks against the
 * deployment context window.
 */
export function validateCompleteRequest(
  messages: Array<{ role: string; content: string; provenance?: OiMessage["provenance"]; tool_calls?: unknown[]; tool_call_id?: string }>,
  tools: Array<{ type: string; function: { name: string; description?: string; parameters?: unknown } }>,
  deployment: DeploymentProfile,
  budget: ResolvedBudgetOptions,
  tokenizer: Tokenizer,
): RequestValidation {
  // F03 (ACTIVE-F03): compute the ACTUAL input tokens of the wire payload.
  // The wire payload may contain tool_calls and tool_call_id fields that are
  // NOT part of OiMessage but ARE part of the actual bytes sent to the
  // provider. These MUST be counted, otherwise validation and the real
  // payload diverge (the bug GPT flagged: "validated payload != actual
  // provider payload").
  let inputTokens = 0;
  for (const msg of messages) {
    // Role marker overhead (approximate)
    inputTokens += 4; // role marker
    // Content is always present.
    inputTokens += tokenizer.estimate(msg.content);
    // F03: count tool_calls (assistant messages carrying tool calls).
    if (Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
      // Each tool call: function name + arguments JSON + structure overhead.
      for (const tc of msg.tool_calls) {
        const fn = (tc as any)?.function;
        inputTokens += 8; // tool_call structure overhead
        if (fn?.name) inputTokens += tokenizer.estimate(String(fn.name));
        if (fn?.arguments) inputTokens += tokenizer.estimate(String(fn.arguments));
        if ((tc as any)?.id) inputTokens += tokenizer.estimate(String((tc as any).id));
      }
    }
    // F03: count tool_call_id (tool result messages).
    if (msg.tool_call_id) {
      inputTokens += 4; // tool_call_id field overhead
      inputTokens += tokenizer.estimate(String(msg.tool_call_id));
    }
    // F03 (ACTIVE-F03): provenance is NOT counted here. The validator is called
    // with the ACTUAL WIRE payload (what the provider receives); provenance is
    // an internal-only representation that never reaches the wire, so counting
    // it would be counting metadata the provider never sees. Any prudential
    // margin is accounted for EXPLICITLY (see PRUDENTIAL_MARGIN below), not by
    // counting non-wire bytes.
  }

  // Tool schema tokens
  for (const tool of tools) {
    inputTokens += 10; // tool structure overhead
    inputTokens += tokenizer.estimate(tool.function.name);
    if (tool.function.description) {
      inputTokens += tokenizer.estimate(tool.function.description);
    }
    if (tool.function.parameters) {
      inputTokens += tokenizer.estimate(JSON.stringify(tool.function.parameters));
    }
  }

  const outputReserve = budget.outputReserve;
  const contextWindow = deployment.contextWindow;
  // F03 (ACTIVE-F03): the accounting adapter estimates tokens; it has NOT been
  // verified against the provider's actual chat template. The prudential margin
  // is EXPLICIT (a fixed overhead per message + per tool) and is NOT obtained by
  // counting metadata (e.g. provenance) that the provider never receives. The
  // margin is declared exact ONLY when the adapter's accuracy is "exact".
  const adapterAccuracy = deployment.accountingAccuracy;
  const perMessageMargin = adapterAccuracy === "exact" ? 0 : 8;
  const messageCount = messages.length;
  const toolCount = tools.length;
  const prudentialMargin = (messageCount + toolCount) * perMessageMargin;
  const totalUsed = inputTokens + outputReserve + prudentialMargin;
  const overflow = Math.max(0, totalUsed - contextWindow);
  const fits = overflow === 0;

  let recommendation = "";
  if (!fits) {
    recommendation = "Request exceeds deployment context window. Reduce context or use larger deployment.";
  } else if (totalUsed > contextWindow * 0.9) {
    recommendation = "Request near capacity. Consider pruning optional context.";
  } else {
    recommendation = "Request fits within deployment budget.";
  }

  return {
    valid: fits,
    inputTokens,
    outputReserve,
    contextWindow,
    fits,
    overflow,
    recommendation,
    prudentialMargin,
  };
}

// ============================================================================
// Build authoritative context (the main entry point)
// ============================================================================

export interface BuildAuthoritativeOptions {
  /** The frozen snapshot (from buildShadowSnapshot). */
  snapshot: ShadowSnapshot;
  /** Deployment resolution options. */
  deployment: ResolveDeploymentOptions;
  /**
   * Runtime config: output reserve precedence preferences only (mission/session/
   * provider/family). F06: the deployment is resolved INTERNALLY and is the
   * single authoritative instance — a caller-supplied deployment here is ignored
   * for limits (divergence structurally impossible). Optional: callers may pass
   * only the reserve preferences.
   */
  runtimeConfig?: Omit<RuntimeConfigResolutionInput, "deployment">;
  /** Current user message (always preserved, ACTIVE-04). */
  currentUserMessage: string;
  /** Tool definitions for this request. */
  tools: Array<{ type: string; function: { name: string; description?: string; parameters?: unknown } }>;
  /**
   * F01 (ACTIVE-F01): the accounting adapter is the SINGLE source of accounting.
   * It determines the honest accuracy (gating) AND counts tokens (compile,
   * validation, revalidation). AccountingAdapter is structurally compatible with
   * Tokenizer (both expose estimate(text)), so the SAME instance governs every
   * counting path. If omitted, the default deployed model-family estimator is
   * used (honest accuracy "estimated"). Tests inject a deterministic adapter to
   * exercise the gate and the counting discriminately.
   */
  accountingAdapter?: import("./token-accounting.ts").AccountingAdapter;
  /**
   * F04 (ACTIVE-F04): the assistant identity instructions (CHAT_SYSTEM).
   * These are ALWAYS present as the first system message; Foundation atoms
   * never replace them. Required for the authoritative path.
   */
  systemPrompt?: string;
  /** Context budget for the compile (maxTokens for the view). */
  contextBudget?: Budget;
  /** Decision for the compile. */
  decision?: Decision;
}

/**
 * Build the authoritative context for a request.
 *
 * GPT pipeline:
 *   1. Resolve Deployment
 *   2. Acquire Snapshot (already done — snapshot is frozen)
 *   3. Compile Context
 *   4. Serialize Provider Request (role-preserving)
 *   5. Validate Complete Budget
 *   6. Return VALID request or INVALID (fail-closed)
 *
 * ACTIVE-03: missing config -> fail-closed.
 * ACTIVE-09: no automatic fallback to legacy.
 */
export async function buildAuthoritativeContext(
  opts: BuildAuthoritativeOptions,
): Promise<AuthoritativeResult> {
  const diagnostics: string[] = [];
  const errors: string[] = [];

  // 1. Resolve Deployment.
  // F01 (ACTIVE-F01): accounting accuracy is bound to the ACTUAL accounting
  // adapter, NOT a model-family heuristic and NOT a caller-supplied flag.
  // A KNOWN model family is NOT calibration: the deployed estimator has never
  // been compared against real provider token counts, so its honest accuracy
  // is "estimated". Tests (and verified deployments) inject a deterministic
  // adapter via opts.accountingAdapter that declares its accuracy, so the OI
  // gate can be exercised deterministically. The adapter is the single source
  // of truth for accuracy.
  // F01: the accounting adapter is the SINGLE source of accounting. It governs
  // both the accuracy gate AND the token counting (compile + validation).
  const accountingAdapter = opts.accountingAdapter ?? createModelAccountingAdapter(opts.deployment.modelId);
  // The adapter is structurally compatible with Tokenizer (estimate(text)); we
  // use the SAME instance everywhere so the counted value and the declared
  // accuracy can never diverge.
  const counter: Tokenizer = { estimate: (text: string) => accountingAdapter.estimate(text) };
  const accounting = {
    accuracy: accountingAdapter.accuracy,
    hasExactTokenizer: accountingAdapter.accuracy === "exact",
    isCalibrated: accountingAdapter.accuracy === "calibrated",
  };
  const deployment = resolveDeployment({
    providerId: opts.deployment.providerId,
    modelId: opts.deployment.modelId,
    providerContextWindow: opts.deployment.providerContextWindow,
    providerMaxOutputTokens: opts.deployment.providerMaxOutputTokens,
    configuredContextWindow: opts.deployment.configuredContextWindow,
    configuredMaxOutputTokens: opts.deployment.configuredMaxOutputTokens,
    hasExactTokenizer: accounting.hasExactTokenizer,
    isCalibrated: accounting.isCalibrated,
  });
  diagnostics.push("deployment resolved: " + deployment.providerId + "/" + deployment.modelId + " (" + deployment.limitSource + ", " + deployment.accountingAccuracy + ", adapter=" + accountingAdapter.id + "/" + accountingAdapter.accuracy + ")");

  // ACTIVE-03: in authoritative mode, require verified or configured limit
  if (!isDeploymentActiveReady(deployment)) {
    return {
      ok: false,
      errors: ["deployment not active-ready: limitSource=" + deployment.limitSource + ", accountingAccuracy=" + deployment.accountingAccuracy + ". Authoritative mode requires configured or provider limit with exact or calibrated accounting."],
      diagnostics,
      compileCompleted: false,
    };
  }

  // 2. Resolve runtime config (output reserve precedence).
  // F06 (ACTIVE-F06): the deployment resolved in step 1 is the SINGLE
  // authoritative instance. opts.runtimeConfig carries ONLY the reserve
  // preferences (mission/session/provider/family) — it has no deployment field,
  // so divergence between the gate and the budget is structurally impossible.
  const budget = resolveRuntimeConfig({
    deployment,
    missionOutputReserve: opts.runtimeConfig?.missionOutputReserve,
    sessionOutputReserve: opts.runtimeConfig?.sessionOutputReserve,
    providerOutputReserve: opts.runtimeConfig?.providerOutputReserve,
    familyOutputReserve: opts.runtimeConfig?.familyOutputReserve,
  });
  diagnostics.push("budget resolved: outputReserve=" + budget.outputReserve + ", contextWindow=" + budget.contextWindow);

  // 3. Compile Context
  // F05 (ACTIVE-F05 / AUTH-04): the MANDATORY thing is the SOURCE of
  // authority (identitySource/grantsSource are mandatory sources — if the
  // authority is unavailable their collect() throws and compile fails
  // closed with SOURCE_FAILURE), NOT the EXISTENCE of privileges. An
  // available store with zero grants is a VALID condition (empty
  // permissions), so "grant" must NOT be a requiredKinds entry — only
  // "identity" (which the trusted identity source always produces when
  // authority is available).
  const decision: Decision = opts.decision ?? {
    missionId: "authoritative",
    now: new Date().toISOString(),
    intent: "authoritative-compile",
    requiredKinds: ["identity"], // AUTH-04: source mandatory, existence of grants not required
  };

  const sources: ContextSource[] = [
    identitySource(opts.snapshot.authority),
    grantsSource(opts.snapshot.authority),
    // Session history (conversation + memory)
    // F04 fix: conversation summaries are NOT "mission" (trusted L1 -> system).
    // They are conversation-derived content and must NOT become system instructions.
    // Summaries are classified as "memory" (L2, untrusted) so they stay user-role.
    {
      id: "session-history",
      mandatory: false,
      allowedKinds: ["conversation", "memory"] as const,
      async collect(): Promise<ContextAtom[]> {
        const atoms: ContextAtom[] = [];
        for (const e of opts.snapshot.sessionEntries) {
          if (e.kind === "summary") {
            // F04: summary is conversation-derived, NOT a trusted mission.
            // Classify as "memory" (L2) so it cannot be promoted to system.
            atoms.push({
              id: "summary-" + e.seq,
              layer: 2,
              kind: "memory",
              payload: String((e.data as any)?.text ?? ""),
              temporal: { createdAt: new Date(e.ts).toISOString() },
              origin: "session-history",
            });
          } else if (e.kind === "chat") {
            const d = e.data as any;
            atoms.push({
              id: "chat-" + e.seq,
              layer: 2,
              kind: "conversation",
              payload: JSON.stringify({ role: d?.role, text: String(d?.text ?? "").slice(0, 4000) }),
              temporal: { createdAt: new Date(e.ts).toISOString() },
              origin: "session-history",
            });
          }
        }
        return atoms;
      },
    },
    // Device environment
    {
      id: "device-environment",
      mandatory: false,
      allowedKinds: ["observation"] as const,
      async collect(): Promise<ContextAtom[]> {
        const atoms: ContextAtom[] = [];
        atoms.push({
          id: "env-host",
          layer: 1,
          kind: "observation",
          payload: JSON.stringify(opts.snapshot.host),
          temporal: { createdAt: opts.snapshot.acquiredAt },
          origin: "device-environment",
        });
        for (const d of opts.snapshot.devices.filter((x) => x.status !== "offline")) {
          atoms.push({
            id: "env-device-" + d.id,
            layer: 1,
            kind: "observation",
            payload: JSON.stringify({ id: d.id, name: d.name, kind: d.kind, capabilities: d.capabilities ?? [] }),
            temporal: { createdAt: opts.snapshot.acquiredAt },
            origin: "device-environment",
          });
        }
        return atoms;
      },
    },
  ];

  // F05 (ACTIVE-F05): wire the snapshot's recovered memories into the
  // compiler. The snapshot already collected them (memoryHits); the memory
  // port exposes them as L2 "memory" atoms. The compiler's privileged-kind
  // ban guarantees memory can never produce identity/grant authority.
  const compileResult: CompileResult = await compile(decision, opts.contextBudget ?? { maxTokens: 4000 }, {
    sources,
    memory: snapshotMemoryPort(opts.snapshot),
    tokenizer: counter, // F01: the adapter governs counting
  });

  if (!compileResult.ok) {
    // ACTIVE-02: compile failure -> zero inference + zero dispatch
    return {
      ok: false,
      errors: compileResult.errors,
      diagnostics: diagnostics.concat(["compile failed: " + compileResult.status]),
      compileCompleted: true,
    };
  }

  const view = compileResult.view;
  diagnostics.push("compiled: " + view.atoms.length + " atoms, " + view.tokensUsed + " tokens, snapshot=" + view.snapshotId);
  if (view.degraded) diagnostics.push("DEGRADED: " + view.warnings.join("; "));
  if (view.omissions.length) {
    diagnostics.push("omissions: " + view.omissions.map((o) => o.atomId + "(" + o.reason + ")").join(", "));
  }

  // 4. Serialize Provider Request (role-preserving).
  // F04: systemPrompt (CHAT_SYSTEM) is the first system message when present.
  const messages = serializeViewToMessages(view, opts.currentUserMessage, opts.systemPrompt);
  diagnostics.push("serialized: " + messages.length + " messages (role-preserving)");

  // 5. Validate Complete Budget (ACTIVE-06)
  const validation = validateCompleteRequest(messages, opts.tools, deployment, budget, counter); // F01: adapter governs counting
  diagnostics.push("validated: input=" + validation.inputTokens + "tok, reserve=" + validation.outputReserve + "tok, window=" + validation.contextWindow + "tok, fits=" + validation.fits);

  if (!validation.valid) {
    // ACTIVE-06: budget violation -> fail-closed
    return {
      ok: false,
      errors: ["request exceeds deployment budget: " + validation.recommendation],
      diagnostics,
      compileCompleted: true,
    };
  }

  // 6. Return VALID request
  const request: AuthoritativeRequest = {
    deployment,
    view,
    messages,
    tools: opts.tools,
    budget,
    modelId: opts.deployment.modelId,
    // F01: expose the adapter that governed counting so the revalidation path
    // uses the SAME instance (single source of accounting).
    accountingAdapter,
  };

  return {
    ok: true,
    request,
    validation,
    diagnostics,
    errors: [],
    compileCompleted: true,
  };
}

// Re-export types from deployment.ts for convenience
export type { DeploymentProfile, ResolvedBudgetOptions } from "./deployment.ts";
export type { ResolveDeploymentOptions, RuntimeConfigResolutionInput } from "./deployment.ts";
export { resolveDeployment, resolveRuntimeConfig, isDeploymentActiveReady } from "./deployment.ts";
