// OI - core/loop: the agent loop. 4 states, no state machine; failure handling via observe().

import type { LoopContext, LoopHooks, LoopStepResult } from "./types.ts";

export interface LoopOptions {
  maxSteps?: number; // default 8
  onStep?: (result: LoopStepResult) => void;
}

const DEFAULT_MAX_STEPS = 8;

export async function runLoop(ctx: LoopContext, hooks: LoopHooks, opts: LoopOptions = {}): Promise<LoopStepResult> {
  const maxSteps = opts.maxSteps ?? DEFAULT_MAX_STEPS;
  let state: LoopStepResult["state"] = "PLAN";
  let last: LoopStepResult = { state: "PLAN", action: "halt", finished: false };

  for (let step = 0; step < maxSteps; step++) {
    if (state === "PLAN") {
      const plan = await hooks.plan(ctx);
      if (!plan) {
        last = { state: "PLAN", action: "halt", finished: true };
        opts.onStep?.(last);
        return last;
      }
      state = "ACT";
      last = { state: "PLAN", action: "continue" };
      opts.onStep?.(last);
      continue;
    }

    if (state === "ACT") {
      const plan = await hooks.plan(ctx); // same plan hook drives ACT in this minimal contract
      try {
        const observation = plan ? await hooks.act(plan) : undefined;
        state = "OBSERVE";
        last = { state: "ACT", action: "continue", observation };
        opts.onStep?.(last);
      } catch (err) {
        const verdict = hooks.observe(err);
        state = verdict.action === "replan" ? "PLAN" : verdict.action === "retry" ? "ACT" : "OBSERVE";
        last = { state: "ACT", action: "replan", error: { message: String(err), cause: verdict.note } };
        opts.onStep?.(last);
        if (verdict.action === "escalate") {
          last.finished = true;
          opts.onStep?.(last);
          return last;
        }
      }
      continue;
    }

    if (state === "OBSERVE") {
      state = "DECIDE";
      last = { state: "OBSERVE", action: "continue" };
      opts.onStep?.(last);
      continue;
    }

    // DECIDE: minimal contract - continue by default; replan/ask/halt come from hooks.
    state = "PLAN";
    last = { state: "DECIDE", action: "continue" };
    opts.onStep?.(last);
  }

  last.finished = true;
  opts.onStep?.(last);
  return last;
}
