// OI - core/loop: the agent loop. 4 states, no state machine; failure handling via observe().
// A-002 rev-02: P0-03 uncertain effects block unsafe retries; P0-04 deadline + cancellation;
// P1 observation->planner propagation, explicit ID collision, L1>L2 priority, stagnation off-by-one fix.

import type { LoopContext, LoopHooks, LoopStepResult, Plan, RecoveryPolicy, ObserveVerdict, DecisionAction, EffectState, ActionSemantics } from "./types.ts";
import { DEFAULT_RECOVERY_POLICY } from "./types.ts";

export interface LoopOptions {
  maxSteps?: number; // default 8
  onStep?: (result: LoopStepResult) => void;
  recovery?: RecoveryPolicy;
  // P0-04: absolute deadline for the entire loop run (ISO-8601).
  deadline?: string;
  // P0-04: abort signal for cancellation.
  signal?: AbortSignal;
  // P0-04: per-operation timeout in milliseconds (default: no timeout).
  operationTimeoutMs?: number;
}

const DEFAULT_MAX_STEPS = 8;

// Stagnation guard: if the same observation (by stable JSON signature) is seen N times
// AFTER the first observation, the loop halts. P1 fix: off-by-one corrected.
// Previously: 3 repetitions after the first = 4 identical observations. Now: exactly 3.
const STAGNATION_LIMIT = 3;

function signature(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function isDeadlinePassed(deadline: string | undefined): boolean {
  if (!deadline) return false;
  const ms = Date.parse(deadline);
  if (!Number.isFinite(ms)) return false;
  return Date.now() >= ms;
}

function isCancelled(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

export async function runLoop(ctx: LoopContext, hooks: LoopHooks, opts: LoopOptions = {}): Promise<LoopStepResult> {
  const maxSteps = opts.maxSteps ?? DEFAULT_MAX_STEPS;
  const recovery = opts.recovery ?? DEFAULT_RECOVERY_POLICY;
  const deadline = opts.deadline ?? ctx.deadline;
  const signal = opts.signal ?? ctx.signal;
  const opTimeout = opts.operationTimeoutMs;

  // Validate limits (P0-04).
  if (!Number.isInteger(maxSteps) || maxSteps < 0) {
    return { state: "DECIDE", action: "halt", finished: true, guard: "max_steps", error: { message: "maxSteps must be a non-negative integer" } };
  }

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
    if (used >= limit) return false;
    causeCounts.set(key, used + 1);
    return true;
  };

  // P0-03: track uncertain effects. If a non-idempotent or unknown-semantics action
  // fails with an uncertain effect state, the loop blocks retry.
  let uncertainEffectBlocked = false;
  let lastPlan: Plan | null = null;
  let lastSemantics: ActionSemantics | undefined;

  let state: LoopStepResult["state"] = "PLAN";
  let plan: Plan | null = null;
  let last: LoopStepResult = { state: "PLAN", action: "halt", finished: false };
  let lastObservationSig: string | null = null;
  let stagnantCount = 0;
  let lastObservation: unknown = undefined;

  for (let step = 0; step < maxSteps; step++) {
    // P0-04: check deadline and cancellation before each step.
    if (isDeadlinePassed(deadline)) {
      last = { state: "DECIDE", action: "halt", finished: true, guard: "deadline" };
      opts.onStep?.(last);
      return last;
    }
    if (isCancelled(signal)) {
      last = { state: "DECIDE", action: "halt", finished: true, guard: "cancelled" };
      opts.onStep?.(last);
      return last;
    }

    // RUN-01 / minimum guard: hard stop on step budget.
    if (step >= maxSteps) {
      last = { state: "DECIDE", action: "halt", finished: true, guard: "max_steps" };
      opts.onStep?.(last);
      return last;
    }

    if (state === "PLAN") {
      // P1: pass the last observation explicitly to the planner.
      const produced = await hooks.plan(ctx, lastObservation);
      if (!produced) {
        last = { state: "PLAN", action: "halt", finished: true };
        opts.onStep?.(last);
        return last;
      }
      plan = produced;
      lastPlan = produced;
      state = "ACT";
      last = { state: "PLAN", action: "continue" };
      opts.onStep?.(last);
      continue;
    }

    if (state === "ACT") {
      const activePlan = plan;
      if (!activePlan) {
        last = { state: "ACT", action: "halt", finished: true, error: { message: "ACT reached without a preserved plan" } };
        opts.onStep?.(last);
        return last;
      }

      // P0-03: if we have an uncertain effect block from a previous action,
      // do not retry. The loop halts with uncertain_effect guard.
      if (uncertainEffectBlocked) {
        last = {
          state: "ACT",
          action: "halt",
          finished: true,
          guard: "uncertain_effect",
          error: { message: "retry blocked: previous action had uncertain effect state" },
        };
        opts.onStep?.(last);
        return last;
      }

      try {
        // P0-04: wrap the act call with optional timeout.
        let observation: unknown;
        if (opTimeout !== undefined && opTimeout > 0) {
          observation = await Promise.race([
            hooks.act(activePlan),
            new Promise((_, reject) => setTimeout(() => reject(new Error("operation timeout")), opTimeout)),
          ]);
        } else {
          observation = await hooks.act(activePlan);
        }
        state = "OBSERVE";
        last = { state: "ACT", action: "continue", observation };
        opts.onStep?.(last);
      } catch (err) {
        const verdict: ObserveVerdict = hooks.observe(err);
        const cause = verdict.cause;

        // P0-03: check if the effect state is uncertain and the action was non-idempotent
        // or unknown semantics. If so, block retry.
        const effectState = verdict.effectState;
        const semantics = lastSemantics ?? "unknown";
        if (effectState === "unknown" && (semantics === "non_idempotent" || semantics === "unknown")) {
          uncertainEffectBlocked = true;
          last = {
            state: "ACT",
            action: "halt",
            finished: true,
            guard: "uncertain_effect",
            error: { message: String(err), cause: cause ?? "unknown" },
          };
          opts.onStep?.(last);
          return last;
        }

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
          // P1: save the error as the last observation so the planner receives it.
          lastObservation = { error: String(err), cause: cause ?? verdict.note };
          lastObservationSig = null; // reset stagnation counter on replan
          stagnantCount = 0;
          plan = null;
          state = "PLAN";
        } else {
          state = "ACT";
        }
        last = { state: "ACT", action: verdict.action === "replan" ? "replan" : "continue", error: { message: String(err), cause: cause ?? verdict.note } };
        opts.onStep?.(last);
      }
      continue;
    }

    if (state === "OBSERVE") {
      // Stagnation guard: P1 fix — count repetitions AFTER the first observation.
      // If the same observation is seen STAGNATION_LIMIT times after the first, halt.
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
      lastObservation = last.observation;
      state = "DECIDE";
      last = { state: "OBSERVE", action: "continue", observation: last.observation };
      opts.onStep?.(last);
      continue;
    }

    // DECIDE: explicit decide hook. The loop no longer silently continues.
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

  last = { state: "DECIDE", action: "halt", finished: true, guard: "max_steps" };
  opts.onStep?.(last);
  return last;
}
