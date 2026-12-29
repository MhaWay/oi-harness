// OI - core/loop: types. RFC-0001 loop contract: PLAN -> ACT -> OBSERVE -> DECIDE.
// A-002 rev-03: P0-03 uncertain effects (effectState defaults to "unknown"; semantics from
// a trusted source, never the planner LLM). P0-04 bounded operations via runBounded.
// P1: observation->planner propagation, explicit ID collision, L1>L2 priority.

import type { Decision, Budget, ContextView } from "../context/types.ts";

export type LoopState = "PLAN" | "ACT" | "OBSERVE" | "DECIDE";

export type DecisionAction = "continue" | "replan" | "ask" | "halt";

// REV-A-005 FINAL-A01: an explicit cognitive transition carries its reason.
// "ask" must request the information/authorization it needs; "halt" must
// conclude with an explicit reason. Bare DecisionAction strings remain valid
// (backward compatible) and receive a kernel-derived default reason.
export type DecisionDirective =
  | { action: "ask"; question: string }
  | { action: "halt"; reason: string };

export type DecideReturn = DecisionAction | DecisionDirective;

// P0-03: action semantics for uncertain-effect handling.
// Origin of semantics (trusted): capability registry | trusted tool adapter.
// NOT trusted: planner LLM | arbitrary tool parameter.
export type ActionSemantics = "read_only" | "idempotent" | "non_idempotent";

// The plan is produced once in PLAN and reused in ACT. It is opaque to the loop;
// the loop only carries it. P1: the plan receives the last observation explicitly.
export interface Plan {
  tool: string;
  args: unknown;
  // P0-03: action semantics. In production this MUST be filled by a trusted capability
  // registry or trusted tool adapter, NEVER by the planner LLM. Absent => conservatively
  // treated as "unknown", which blocks retry on an uncertain effect.
  semantics?: ActionSemantics;
}

export interface LoopContext {
  sessionId: string;
  missionId?: string;
  decision: Decision;
  budget: Budget;
  // The compiled context for this run. Provided by the caller (the loop never compiles).
  context?: ContextView;
  // P0-04: absolute deadline for the entire loop run (ISO-8601).
  // If the deadline passes, the loop halts with guard "deadline".
  deadline?: string;
  // P0-04: abort signal for cancellation. The loop checks this before each step and
  // propagates a derived signal to plan/act so in-progress operations can be bounded.
  signal?: AbortSignal;
}

export interface LoopStepResult {
  state: LoopState;
  action: DecisionAction;
  observation?: unknown;
  error?: { message: string; cause?: string };
  finished?: boolean;
  // A-002: which guard (if any) terminated or intervened this step.
  guard?: "max_steps" | "stagnation" | "cause_budget" | "uncertain_effect" | "deadline" | "cancelled" | "operation_timeout";
  // REV-A-005 FINAL-A01: explicit terminal reason for DECIDE-driven transitions
  // (halt with its reason; ask with the question it puts to the user/authority).
  reason?: string;
  question?: string;
}

// P0-03: effect state tracking for uncertain external effects.
export type EffectState = "applied" | "not_applied" | "unknown";

// P0-03: the act hook declares the semantics of the action it is about to perform.
// The loop uses this to decide whether a retry is safe after an uncertain effect.
export interface ActDeclaration {
  semantics: ActionSemantics;
  // If the act hook can report whether the effect was applied, it does so here.
  // "unknown" means the hook could not determine the effect state.
  effectState?: EffectState;
}

// Failure classification returned by observe(). The loop does NOT decide the treatment
// from the error category alone; observe() returns an explicit action plus an optional
// cause key that the recovery policy uses to charge a per-cause budget.
// P0-03: observe() also processes positive/unexpected outcomes, not just errors.
export interface ObserveVerdict {
  action: "retry" | "replan" | "escalate";
  cause?: string; // stable key for the per-cause budget (e.g. "network", "tool_timeout")
  note?: string;
  // P0-03: if the error occurred after a non-idempotent or unknown-semantics action,
  // observe() can report that the effect state is uncertain. The loop then blocks retry.
  // If omitted, the loop conservatively defaults to "unknown".
  effectState?: EffectState;
}

export interface LoopHooks {
  // P0-04: the optional signal lets long-running hooks observe cancellation.
  // LOOP-F07 (Phase 5): plan returns a PlanResult so a REJECTED batch is
  // distinguishable from a COMPLETED answer and from a READY plan. runLoop
  // interprets null as definitive termination, so "rejected, re-plan" can NOT
  // be represented as null.
  plan(ctx: LoopContext, lastObservation?: unknown, signal?: AbortSignal): Promise<PlanResult>;
  // EXEC-F02b (Phase 5C): the kernel passes the per-action derived execution
  // context (principal/authority/deadline unchanged, signal = this operation's
  // derived signal) so the act hook dispatches under the CURRENT operation's
  // cancellation and deadline.
  act(step: Plan, signal?: AbortSignal, ctx?: import("../execution-context.ts").ExecutionContext): Promise<unknown>;
  observe(error?: unknown): ObserveVerdict;
  // REV-A-005 FINAL-A01: decide may return a bare action (backward compatible)
  // OR an explicit directive carrying the reason (halt) / question (ask).
  decide(input: { observation?: unknown; error?: { message: string; cause?: string }; step: number }): DecideReturn;
}

// Recovery policy: per-cause in-memory budgets. Each cause may be retried up to its
// own limit; exceeding it escalates.
export interface RecoveryPolicy {
  defaultRetries?: number;
  byCause?: Record<string, number>;
}

export const DEFAULT_RECOVERY_POLICY: RecoveryPolicy = {
  defaultRetries: 2,
  byCause: {},
};

// Phase 4 (LOOP-F01): structured action outcome. The execution adapter returns
// this instead of the loop inferring failure from string-matching "tool error:".
// The OI loop consumes it to recognize WHEN an action must NOT be re-executed
// (uncertain effect on a non-idempotent action). "do NOT rely on string
// matching 'tool error:' ... {error:"..."} must be classified."
export type ActionOutcome =
  | { status: "success"; content: string }
  | { status: "failure"; cause: string; effectState: EffectState; content: string };

// Error thrown by the OI act() hook when an action failed with an effect state
// that must block re-execution. Carries the structured outcome so observe() can
// classify it without string-matching.
export class ActionOutcomeError extends Error {
  readonly outcome: ActionOutcome;
  constructor(outcome: ActionOutcome) {
    super("action failed: " + (outcome.status === "failure" ? outcome.cause : "unknown"));
    this.outcome = outcome;
  }
}

// Phase 5 (per-invocation ExecutionContext): the CONTROL KERNEL denies an
// elementary dispatch BEFORE the effect is performed (AUTH-08: authority
// unavailable / not granted -> NO new privileged action). This is a HARD
// denial, never a retryable failure: effectState is always not_applied (the
// effect was never started). observe() classifies it as cause "authorization".
export class AuthorizationDeniedError extends Error {
  readonly cause: string = "authorization";
  readonly effectState: EffectState = "not_applied";
  readonly deviceId: string;
  readonly operation: string;
  constructor(deviceId: string, operation: string, reason: string) {
    super("authorization denied: " + reason + " (device=" + deviceId + ", op=" + operation + ")");
    this.name = "AuthorizationDeniedError";
    this.deviceId = deviceId;
    this.operation = operation;
  }
}

// TR-07 (Phase 5): a structured transport failure that survives until the
// Recovery Policy. #transportError() must NOT flatten the structured outcome
// into a plain textual Error: the type and the effectState must survive.
export class TransportError extends Error {
  readonly status: "not_dispatched" | "failed";
  readonly effectState: EffectState;
  readonly cause: string;
  readonly deviceId: string;
  readonly operation: string;
  /** ALPHA-GOV-P1R-01 (P1-R01, ADDITIVE): optional host-carried DETAIL of a
   *  structured transport refusal (the human-readable reason). ABSENT =>
   *  the baseline shape is unchanged. */
  readonly detail?: string;
  constructor(deviceId: string, operation: string, status: "not_dispatched" | "failed", effectState: EffectState, cause: string, detail?: string) {
    super("device " + deviceId + " operation " + operation + " " + status + (status === "failed" ? " (effect=" + effectState + ")" : "") + ": " + cause);
    this.deviceId = deviceId;
    this.operation = operation;
    this.status = status;
    this.effectState = effectState;
    this.cause = cause;
    this.detail = detail;
  }
}

// LOOP-F07 (Phase 5): the planner must DISTINGUISH a rejected batch from a
// completed answer. runLoop() interprets a null plan as definitive termination,
// so "rejected, re-plan" can NOT be represented as null. This discriminated
// result makes the three outcomes explicit.
export type PlanResult =
  | { status: "ready"; plan: Plan }
  | { status: "rejected"; reason: string }
  | { status: "completed"; text: string };

