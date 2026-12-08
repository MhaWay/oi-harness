// OI - core/loop: types. RFC-0001 loop contract: PLAN -> ACT -> OBSERVE -> DECIDE.

export type LoopState = "PLAN" | "ACT" | "OBSERVE" | "DECIDE";

export type DecisionAction = "continue" | "replan" | "ask" | "halt";

export interface LoopContext {
  sessionId: string;
  missionId?: string;
  decision: import("../context/types.ts").Decision;
  budget: import("../context/types.ts").Budget;
}

export interface LoopStepResult {
  state: LoopState;
  action: DecisionAction;
  contextView?: import("../context/types.ts").ContextView;
  observation?: unknown;
  error?: { message: string; cause?: string };
  finished?: boolean;
}

export interface LoopHooks {
  plan(ctx: LoopContext): Promise<{ tool: string; args: unknown } | null>;
  act(step: { tool: string; args: unknown }): Promise<unknown>;
  observe(error?: unknown): { action: "retry" | "replan" | "escalate"; note?: string };
}

// Fail-closed contract: observe() classifies failure per-cause (budget per cause),
// NOT per-error-category alone (GPT: three different network errors need different treatments).
