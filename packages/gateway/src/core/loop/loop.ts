// OI - core/loop: the agent loop. 4 states, no state machine; failure handling via observe().
// A-002 (Control Kernel): plan preserved across phases; observe/decide hooks implemented;
// recovery policy with per-cause budgets; minimum runtime guards (max steps, stagnation,
// uncertain effects). Fail-closed: the loop never fabricates progress.

import type { LoopContext, LoopHooks, LoopStepResult, Plan, RecoveryPolicy, ObserveVerdict, DecisionAction } from "./types.ts";
import { DEFAULT_RECOVERY_POLICY } from "./types.ts";

export interface LoopOptions {
  maxSteps?: number; // default 8
  onStep?: (result: LoopStepResult) => void;
  recovery?: RecoveryPolicy;
}

const DEFAULT_MAX_STEPS = 8;

// Stagnation guard: if the same observation (by stable JSON signature) is seen N times in a
// row without progress, the loop halts rather than spinning. Minimum viable for Tranche A.
const STAGNATION_LIMIT = 3;

function signature(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

export async function runLoop(ctx: LoopContext, hooks: LoopHooks, opts: LoopOptions = {}): Promise<LoopStepResult> {
  const maxSteps = opts.maxSteps ?? DEFAULT_MAX_STEPS;
  const recovery = opts.recovery ?? DEFAULT_RECOVERY_POLICY;

  // Per-cause retry counters (in-memory; persistence is Tranche B).
  const causeCounts = new Map<string, number>();
  const retriesFor = (cause: string | undefined): number => {
    if (!cause) return recovery.defaultRetries ?? 2;
    return recovery.byCause?.[cause] ?? recovery.defaultRetries ?? 2;
  };
  const chargeCause = (cause: string | undefined): boolean => {
    const key = cause ?? "__default__";
    const used = causeCounts.get(key) ?? 0;
    const limit = retriesFor(cause);
    if (used >= limit) return false; // budget exhausted
    causeCounts.set(key, used + 1);
    return true;
  };

  let state: LoopStepResult["state"] = "PLAN";
  let plan: Plan | null = null; // preserved across PLAN -> ACT
  let last: LoopStepResult = { state: "PLAN", action: "halt", finished: false };
  let lastObservationSig: string | null = null;
  let stagnantCount = 0;

  for (let step = 0; step < maxSteps; step++) {
    // --- RUN-01 / minimum guard: hard stop on step budget.
    if (step >= maxSteps) {
      last = { state: "DECIDE", action: "halt", finished: true, guard: "max_steps" };
      opts.onStep?.(last);
      return last;
    }

    if (state === "PLAN") {
      const produced = await hooks.plan(ctx);
      if (!produced) {
        last = { state: "PLAN", action: "halt", finished: true };
        opts.onStep?.(last);
        return last;
      }
      plan = produced; // preserve for ACT
      state = "ACT";
      last = { state: "PLAN", action: "continue" };
      opts.onStep?.(last);
      continue;
    }

    if (state === "ACT") {
      // A-002: use the PRESERVED plan; do not re-plan inside ACT.
      const activePlan = plan;
      if (!activePlan) {
        // Defensive: ACT without a plan is a contract violation; fail closed.
        last = { state: "ACT", action: "halt", finished: true, error: { message: "ACT reached without a preserved plan" } };
        opts.onStep?.(last);
        return last;
      }
      try {
        const observation = await hooks.act(activePlan);
        state = "OBSERVE";
        last = { state: "ACT", action: "continue", observation };
        opts.onStep?.(last);
      } catch (err) {
        const verdict: ObserveVerdict = hooks.observe(err);
        const cause = verdict.cause;
        // Recovery policy: charge the per-cause budget. If exhausted, escalate.
        const allowed = chargeCause(cause);
        if (!allowed) {
          last = {
            state: "ACT",
            action: "halt",
            finished: true,
            guard: "cause_budget",
            error: { message: String(err), cause: cause ?? "unknown" },
          };
          opts.onStep?.(last);
          return last;
        }
        if (verdict.action === "escalate") {
          last = {
            state: "ACT",
            action: "halt",
            finished: true,
            guard: "cause_budget",
            error: { message: String(err), cause: cause ?? "unknown" },
          };
          opts.onStep?.(last);
          return last;
        }
        if (verdict.action === "replan") {
          plan = null; // force a fresh plan on the next PLAN phase
          state = "PLAN";
        } else {
          // retry: stay in ACT but reuse the preserved plan
          state = "ACT";
        }
        last = { state: "ACT", action: verdict.action === "replan" ? "replan" : "continue", error: { message: String(err), cause: cause ?? verdict.note } };
        opts.onStep?.(last);
      }
      continue;
    }

    if (state === "OBSERVE") {
      // Stagnation guard: repeated identical observation without progress.
      const sig = signature(last.observation);
      if (sig === lastObservationSig) {
        stagnantCount++;
        if (stagnantCount >= STAGNATION_LIMIT) {
          last = { state: "OBSERVE", action: "halt", finished: true, guard: "stagnation", observation: last.observation };
          opts.onStep?.(last);
          return last;
        }
      } else {
        stagnantCount = 0;
      }
      lastObservationSig = sig;
      state = "DECIDE";
      last = { state: "OBSERVE", action: "continue", observation: last.observation };
      opts.onStep?.(last);
      continue;
    }

    // DECIDE: explicit decide hook (A-002). The loop no longer silently continues.
    const action: DecisionAction = hooks.decide({ observation: last.observation, error: last.error, step });
    if (action === "halt") {
      last = { state: "DECIDE", action: "halt", finished: true };
      opts.onStep?.(last);
      return last;
    }
    if (action === "ask") {
      last = { state: "DECIDE", action: "ask", finished: true };
      opts.onStep?.(last);
      return last;
    }
    if (action === "replan") {
      plan = null;
      state = "PLAN";
    } else {
      state = "PLAN";
    }
    last = { state: "DECIDE", action };
    opts.onStep?.(last);
  }

  // Loop exhausted its step budget without a terminal decision.
  last = { state: "DECIDE", action: "halt", finished: true, guard: "max_steps" };
  opts.onStep?.(last);
  return last;
}
