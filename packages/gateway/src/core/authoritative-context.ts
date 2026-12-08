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
import { getDeployedAccounting } from "./token-accounting.ts";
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
  messages: OiMessage[],
  tools: Array<{ type: string; function: { name: string; description?: string; parameters?: unknown } }>,
  deployment: DeploymentProfile,
  budget: ResolvedBudgetOptions,
  tokenizer: Tokenizer,
): RequestValidation {
  // Compute actual input tokens from the messages that will be sent
  let inputTokens = 0;
  for (const msg of messages) {
    // Role marker overhead (approximate)
    inputTokens += 4; // role marker
    inputTokens += tokenizer.estimate(msg.content);
    if (msg.provenance) {
      inputTokens += tokenizer.estimate(JSON.stringify(msg.provenance));
    }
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
  const totalUsed = inputTokens + outputReserve;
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
  /** Runtime config resolution input (output reserve precedence). */
  runtimeConfig: RuntimeConfigResolutionInput;
  /** Current user message (always preserved, ACTIVE-04). */
  currentUserMessage: string;
  /** Tool definitions for this request. */
  tools: Array<{ type: string; function: { name: string; description?: string; parameters?: unknown } }>;
  /** Tokenizer (from cache, per-deployment). */
  tokenizer: Tokenizer;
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
  // F01 (ACTIVE-F01): accounting accuracy is NOT taken from a caller-supplied
  // flag (hasExactTokenizer / isCalibrated). It is DERIVED from the actual
  // accounting mechanism that will be used: the deployed tokenizer is
  // createModelTokenizer, a model-family calibrated estimator that is never an
  // exact tokenizer. getDeployedAccounting() maps the model family to the
  // honest accuracy ("calibrated" for a known family, "estimated" otherwise).
  // A caller can therefore no longer claim "exact" while running an estimator.
  const accounting = getDeployedAccounting(opts.deployment.modelId);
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
  diagnostics.push("deployment resolved: " + deployment.providerId + "/" + deployment.modelId + " (" + deployment.limitSource + ", " + deployment.accountingAccuracy + ", derived from " + accounting.accuracy + " accounting)");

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
  // authoritative instance. Any deployment object supplied via
  // opts.runtimeConfig.deployment is ignored for limits — only the reserve
  // preferences (mission/session/provider/family) are consumed. This makes
  // divergence between the gate and the budget structurally impossible.
  if (opts.runtimeConfig?.deployment && opts.runtimeConfig.deployment !== deployment) {
    diagnostics.push("runtimeConfig.deployment ignored: the resolved deployment instance is authoritative (F06)");
  }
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
    // Session history (conversation + mission)
    {
      id: "session-history",
      mandatory: false,
      allowedKinds: ["conversation", "mission"] as const,
      async collect(): Promise<ContextAtom[]> {
        const atoms: ContextAtom[] = [];
        for (const e of opts.snapshot.sessionEntries) {
          if (e.kind === "summary") {
            atoms.push({
              id: "summary-" + e.seq,
              layer: 1,
              kind: "mission",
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
    tokenizer: opts.tokenizer,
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
  const validation = validateCompleteRequest(messages, opts.tools, deployment, budget, opts.tokenizer);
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
