// OI - core/loop: types. RFC-0001 loop contract: PLAN -> ACT -> OBSERVE -> DECIDE.
// A-002: plan preserved across phases; observe/decide hooks; recovery policy with
// per-cause budgets and minimum runtime guards (stagnation, max steps, uncertain effects).

import type { Decision, Budget, ContextView } from "../context/types.ts";

export type LoopState = "PLAN" | "ACT" | "OBSERVE" | "DECIDE";

export type DecisionAction = "continue" | "replan" | "ask" | "halt";

// The plan is produced once in PLAN and reused in ACT (REV-A-001-01: "Preserve plan
// across cognitive phases"). It is opaque to the loop; the loop only carries it.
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
}

export interface LoopStepResult {
  state: LoopState;
  action: DecisionAction;
  observation?: unknown;
  error?: { message: string; cause?: string };
  finished?: boolean;
  // A-002: which guard (if any) terminated or intervened this step.
  guard?: "max_steps" | "stagnation" | "cause_budget" | "uncertain_effect";
}

// Failure classification returned by observe(). The loop does NOT decide the treatment
// from the error category alone (GPT: three different network errors need different
// treatments); observe() returns an explicit action plus an optional cause key that the
// recovery policy uses to charge a per-cause budget.
export interface ObserveVerdict {
  action: "retry" | "replan" | "escalate";
  cause?: string; // stable key for the per-cause budget (e.g. "network", "tool_timeout")
  note?: string;
}

export interface LoopHooks {
  plan(ctx: LoopContext): Promise<Plan | null>;
  act(step: Plan): Promise<unknown>;
  observe(error?: unknown): ObserveVerdict;
  // A-002: decide() is the explicit DECIDE transition. It receives the latest observation
  // and returns the action. Without it the loop would silently "continue" forever.
  decide(input: { observation?: unknown; error?: { message: string; cause?: string }; step: number }): DecisionAction;
}

// Recovery policy: per-cause in-memory budgets (REV-A-001-01: "Add recovery policy and
// in-memory budgets"). Each cause may be retried up to its own limit; exceeding it
// escalates. This is the minimum viable policy for Tranche A; persistence lands in B.
export interface RecoveryPolicy {
  // Default retry budget for any cause not listed.
  defaultRetries?: number;
  // Per-cause retry budgets. cause -> max retries.
  byCause?: Record<string, number>;
}

export const DEFAULT_RECOVERY_POLICY: RecoveryPolicy = {
  defaultRetries: 2,
  byCause: {},
};
