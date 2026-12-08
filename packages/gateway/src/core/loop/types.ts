// OI - core/loop: types. RFC-0001 loop contract: PLAN -> ACT -> OBSERVE -> DECIDE.
// A-002 rev-02: P0-03 uncertain effects (EffectState/ActionSemantics),
// P0-04 deadline + cancellation, P1 observation->planner propagation.

import type { Decision, Budget, ContextView } from "../context/types.ts";

export type LoopState = "PLAN" | "ACT" | "OBSERVE" | "DECIDE";

export type DecisionAction = "continue" | "replan" | "ask" | "halt";

// The plan is produced once in PLAN and reused in ACT. It is opaque to the loop;
// the loop only carries it. P1: the plan receives the last observation explicitly.
export interface Plan {
  tool: string;
  args: unknown;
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
  // P0-04: abort signal for cancellation. The loop checks this before each step.
  signal?: AbortSignal;
}

export interface LoopStepResult {
  state: LoopState;
  action: DecisionAction;
  observation?: unknown;
  error?: { message: string; cause?: string };
  finished?: boolean;
  // A-002: which guard (if any) terminated or intervened this step.
  guard?: "max_steps" | "stagnation" | "cause_budget" | "uncertain_effect" | "deadline" | "cancelled";
}

// P0-03: effect state tracking for uncertain external effects.
export type EffectState = "applied" | "not_applied" | "unknown";

export type ActionSemantics = "read_only" | "idempotent" | "non_idempotent";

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
export interface ObserveVerdict {
  action: "retry" | "replan" | "escalate";
  cause?: string; // stable key for the per-cause budget (e.g. "network", "tool_timeout")
  note?: string;
  // P0-03: if the error occurred after a non-idempotent or unknown-semantics action,
  // observe() can report that the effect state is uncertain. The loop then blocks retry.
  effectState?: EffectState;
}

export interface LoopHooks {
  plan(ctx: LoopContext, lastObservation?: unknown): Promise<Plan | null>;
  act(step: Plan): Promise<unknown>;
  observe(error?: unknown): ObserveVerdict;
  decide(input: { observation?: unknown; error?: { message: string; cause?: string }; step: number }): DecisionAction;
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
