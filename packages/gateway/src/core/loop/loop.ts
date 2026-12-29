// OI - core/loop: the agent loop. 4 states, no state machine; failure handling via observe().
// A-002 rev-03: P0-03 uncertain effects (effectState defaults to "unknown"); P0-04 bounded
// operations via runBounded (T_eff = min(T_operation, T_remaining)); signal propagation;
// P1: observation->planner propagation, exact stagnation count, layer-first priority.

import type { LoopContext, LoopHooks, LoopStepResult, Plan, PlanResult, RecoveryPolicy, ObserveVerdict, DecisionAction, DecideReturn, EffectState, ActionSemantics } from "./types.ts";
import { DEFAULT_RECOVERY_POLICY, TransportError } from "./types.ts";

export interface LoopOptions {
  // EXEC-F02b (Phase 5C): the per-invocation execution context. When present the
  // loop DERIVES a per-action context (this operation's signal) for each act()
  // call, keeping principal/authority/absolute deadline unchanged.
  executionContext?: import("../execution-context.ts").ExecutionContext;
  maxSteps?: number; // default 8
  onStep?: (result: LoopStepResult) => void;
  recovery?: RecoveryPolicy;
  // P0-04: absolute deadline for the entire loop run (ISO-8601).
  deadline?: string;
  // P0-04: abort signal for cancellation.
  signal?: AbortSignal;
  // P0-04: per-operation timeout in milliseconds (default: no timeout).
  operationTimeoutMs?: number;
  // ALPHA-GOV-P1R-01 (P1-R03, SEAM, reversible): when EXACTLY true, the
  // replan observation of a VERIFIED no-effect refusal (effectState
  // "not_applied") additionally carries the structured refusal context
  // (the trusted effectState + the verdict note), so the planner can
  // distinguish "re-plan with an authorized tool for the SAME legitimate
  // objective" from an uncertain-effect failure (replay FORBIDDEN). The
  // retry matrix (LOOP-F01), the per-cause budgets, the AUTH-06 gate and
  // the cancellation/deadline guards are UNCHANGED. ABSENT/not-true =>
  // the baseline observation is byte-identical.
  verifiedRefusalObservations?: boolean;
}

const DEFAULT_MAX_STEPS = 8;

// Stagnation guard: if the same observation (by stable JSON signature) is seen N times
// AFTER the first observation, the loop halts. P1 fix: exact count.
// STAGNATION_LIMIT = 3 means: 1 first observation + 3 identical repetitions = halt on the 4th.
const STAGNATION_LIMIT = 3;

function signature(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function parseDeadline(deadline: string | undefined): number | null {
  if (!deadline) return null;
  const ms = Date.parse(deadline);
  if (!Number.isFinite(ms)) return null;
  return ms;
}

function isDeadlinePassed(deadline: string | undefined): boolean {
  const ms = parseDeadline(deadline);
  // F04: An invalid deadline must error explicitly, not silently disable the control.
  // If deadline is provided but unparseable, treat it as already passed (fail closed).
  if (deadline && ms === null) return true;
  if (ms === null) return false; // no deadline provided
  return Date.now() >= ms;
}

function isCancelled(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

// P0-04: run an async operation within the available time budget.
// T_eff = min(T_operation, T_remaining). Distinguishes wait interruption from effect cancellation.
// For remote mutations, a timeout may leave the effect in "unknown" state.
async function runBounded<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  opts: { deadlineMs: number | null; operationTimeoutMs?: number; parentSignal?: AbortSignal },
): Promise<T> {
  const { deadlineMs, operationTimeoutMs, parentSignal } = opts;

  // Compute T_remaining.
  let remainingMs: number | null = null;
  if (deadlineMs !== null) {
    remainingMs = deadlineMs - Date.now();
    if (remainingMs <= 0) {
      throw new BoundedOperationError("deadline");
    }
  }

  // Compute T_eff = min(T_operation, T_remaining).
  let effectiveMs: number | null = null;
  if (operationTimeoutMs !== undefined && operationTimeoutMs > 0) {
    effectiveMs = operationTimeoutMs;
  }
  if (remainingMs !== null) {
    effectiveMs = effectiveMs === null ? remainingMs : Math.min(effectiveMs, remainingMs);
  }

  // Create a timeout controller that unifies deadline/timeout and parent cancellation.
  const timeoutController = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  let parentListener: (() => void) | undefined;

  // Propagate parent abort to the timeout controller.
  if (parentSignal) {
    if (parentSignal.aborted) {
      throw new BoundedOperationError("cancelled");
    }
    parentListener = () => timeoutController.abort();
    parentSignal.addEventListener("abort", parentListener, { once: true });
  }

  // Schedule the effective timeout (deadline/operation) if any.
  if (effectiveMs !== null) {
    timer = setTimeout(() => {
      timedOut = true;
      timeoutController.abort();
    }, effectiveMs);
  }

  // If there is no timeout AND no parent signal, just run.
  if (effectiveMs === null && !parentSignal) {
    return fn(new AbortController().signal);
  }

  // F01: Register the abort listener BEFORE invoking fn() so that if fn()
  // synchronously aborts the parent signal, the listener is already in place.
  // Also check for an already-aborted state before invoking fn().
  let result: T;
  try {
    // Check if already aborted before invoking fn.
    if (timeoutController.signal.aborted) {
      throw new BoundedOperationError(timedOut ? "operation_timeout" : "cancelled");
    }

    // Create the abort promise and register the listener FIRST.
    const abortPromise = new Promise<never>((_, reject) => {
      timeoutController.signal.addEventListener("abort", () => {
        reject(new BoundedOperationError(timedOut ? "operation_timeout" : "cancelled"));
      }, { once: true });
    });

    // Now invoke fn() — the listener is already registered.
    const operationPromise = fn(timeoutController.signal);

    // Race the operation against the abort signal.
    result = await Promise.race([operationPromise, abortPromise]);
    return result;
  } finally {
    // P0-04: always clean up the timer and listener.
    if (timer !== undefined) clearTimeout(timer);
    if (parentSignal && parentListener) {
      parentSignal.removeEventListener("abort", parentListener);
    }
  }
}

class BoundedOperationError extends Error {
  readonly kind: "deadline" | "cancelled" | "operation_timeout";
  constructor(kind: "deadline" | "cancelled" | "operation_timeout") {
    super("bounded operation: " + kind);
    this.kind = kind;
  }
}

export async function runLoop(ctx: LoopContext, hooks: LoopHooks, opts: LoopOptions = {}): Promise<LoopStepResult> {
  const maxSteps = opts.maxSteps ?? DEFAULT_MAX_STEPS;
  const recovery = opts.recovery ?? DEFAULT_RECOVERY_POLICY;
  const deadline = opts.deadline ?? ctx.deadline;
  const signal = opts.signal ?? ctx.signal;
  const opTimeout = opts.operationTimeoutMs;
  // ALPHA-GOV-P1R-01 (P1-R03): the seam gate, resolved ONCE here. Only the
  // EXACT value true enables the enriched verified-refusal replan
  // observation; ABSENT => the baseline stands byte-identical.
  const verifiedRefusalObs = opts.verifiedRefusalObservations === true;

  // AUTH-F04: resolve action semantics from the TRUSTED runtime source.
  // When a per-invocation ExecutionContext is wired (production: chat.ts),
  // its capability registry (semanticsFor -> semanticsForTool) is the SOLE
  // source; a plan that claims different semantics is IGNORED. With no
  // trusted source, the conservative fallback is "unknown" — but a plan
  // carrying registry-sourced semantics (AUTH-07 in chat.ts) is accepted,
  // since that IS the trusted registry value. Unknown capabilities are
  // already mapped to non_idempotent by the trusted registry, so an
  // unknown capability gets NO replay after an uncertain effect.
  const trustedSemantics = (p: Plan): ActionSemantics => {
    const fromCtx = opts.executionContext?.semanticsFor(p.tool);
    if (fromCtx) return fromCtx;
    return p.semantics ?? "unknown";
  };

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

  let state: LoopStepResult["state"] = "PLAN";
  let plan: Plan | null = null;
  let last: LoopStepResult = { state: "PLAN", action: "halt", finished: false };
  let lastObservationSig: string | null = null;
  let stagnantCount = 0;
  let lastObservation: unknown = undefined;

  const deadlineMs = parseDeadline(deadline);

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
      // P0-04: bound the plan call with the available time budget.
      // LOOP-F07 (Phase 5): plan returns a PlanResult. "ready" -> ACT;
      // "completed" -> definitive termination (final answer); "rejected" ->
      // re-enter PLAN with the rejection reason as the observation (a NEW
      // decision within the limited budget, WITHOUT executing any action).
      let produced: PlanResult;
      try {
        produced = await runBounded(
          (s) => hooks.plan(ctx, lastObservation, s),
          { deadlineMs, operationTimeoutMs: opTimeout, parentSignal: signal },
        );
      } catch (err) {
        if (err instanceof BoundedOperationError) {
          const guard = err.kind === "cancelled" ? "cancelled" : err.kind === "deadline" ? "deadline" : "operation_timeout";
          last = { state: "PLAN", action: "halt", finished: true, guard, reason: guard };
          opts.onStep?.(last);
          return last;
        }
        throw err;
      }
      if (produced.status === "completed") {
        // The planner produced a final answer (text). Definitive termination.
        last = { state: "PLAN", action: "halt", finished: true, reason: "plan_completed", observation: produced.text };
        opts.onStep?.(last);
        return last;
      }
      if (produced.status === "rejected") {
        // LOOP-F07: a rejected batch is NOT termination. Re-enter PLAN with the
        // rejection reason as the observation so the planner is informed. The
        // budget is enforced by the caller (chat.ts) via the rejection count.
        lastObservation = { rejected: true, reason: produced.reason };
        lastObservationSig = null;
        plan = null;
        state = "PLAN";
        last = { state: "PLAN", action: "replan", error: { message: produced.reason, cause: "multi_tool_rejected" } };
        opts.onStep?.(last);
        continue;
      }
      // produced.status === "ready"
      plan = produced.plan;
      lastPlan = produced.plan;
      state = "ACT";
      last = { state: "PLAN", action: "continue" };
      opts.onStep?.(last);
      continue;
    }

    if (state === "ACT") {
      const activePlan = plan;
      if (!activePlan) {
        last = { state: "ACT", action: "halt", finished: true, reason: "no_retained_plan", error: { message: "ACT reached without a preserved plan" } };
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
          reason: "retry_blocked_uncertain_effect",
          error: { message: "retry blocked: previous action had uncertain effect state" },
        };
        opts.onStep?.(last);
        return last;
      }

      try {
        // P0-04: wrap the act call with bounded execution.
        // AUTH-F04: action semantics come from the TRUSTED runtime source (the
        // Execution Context capability registry), NEVER from what the plan
        // (planner) claims. A planner that stamps "read_only" on a mutation
        // cannot buy itself retry rights. With no trusted source wired, the
        // conservative "unknown" applies (retry blocked), never the
        // plan-supplied value.
        const semantics: ActionSemantics = trustedSemantics(activePlan);
        let observation: unknown;
        try {
          // EXEC-F02b (Phase 5C): derive a per-action execution context so the
          // act hook dispatches under THIS operation's derived signal while
          // keeping principal/authority/absolute deadline unchanged.
          const actCtx = opts.executionContext?.derive(signal);
          observation = await runBounded(
            (s) => hooks.act(activePlan, s, actCtx),
            { deadlineMs, operationTimeoutMs: opTimeout, parentSignal: signal },
          );
        } catch (err) {
          if (err instanceof BoundedOperationError) {
            // For remote mutations, a timeout may leave the effect in "unknown" state.
            // We do NOT know whether the effect was applied, so we block retry.
            uncertainEffectBlocked = true;
            last = {
              state: "ACT",
              action: "halt",
              finished: true,
              guard: err.kind === "cancelled" ? "cancelled" : err.kind === "deadline" ? "deadline" : "operation_timeout",
              reason: err.kind === "cancelled" ? "cancelled" : err.kind === "deadline" ? "deadline" : "operation_timeout_with_uncertain_effect",
              error: { message: String(err) },
            };
            opts.onStep?.(last);
            return last;
          }
          throw err;
        }

        state = "OBSERVE";
        last = { state: "ACT", action: "continue", observation };
        opts.onStep?.(last);
      } catch (err) {
        // P1: observe() processes positive/unexpected outcomes, not just errors.
        // In the loop, errors from act() are passed to observe() for classification.
        const verdict: ObserveVerdict = hooks.observe(err);
        const cause = verdict.cause;

        // F05: Conservative retry matrix. Block retry when:
        //   - effectState is "applied" OR "unknown" AND semantics is "non_idempotent" or "unknown"
        //   - effectState is "unknown" AND semantics is "non_idempotent" or "unknown"
        // Read-only and idempotent actions can always be retried regardless of effectState.
        // P0-03 fix: effectState defaults to "unknown" when omitted by observe().
        const effectState: EffectState = verdict.effectState ?? "unknown";
        // AUTH-F04: the retry-block decision uses the TRUSTED semantics, never
        // plan-supplied (planner-claimed) semantics. Unknown capability from a
        // trusted registry (which maps it to non_idempotent) or a missing
        // registry both end in the conservative blocked posture.
        const semantics: ActionSemantics = trustedSemantics(activePlan);

        // TR-07 (Phase 5): a TransportError carries the structured outcome
        // (status + effectState) from the transport layer. The loop must use
        // that effectState, NOT a generic "unknown", so the recovery policy
        // classifies the effect correctly (a not_dispatched transport error has
        // effectState "not_applied" and MUST NOT be blocked as uncertain).
        let structuredEffectState: EffectState | undefined;
        let structuredCause: string | undefined;
        if (err instanceof TransportError) {
          structuredEffectState = err.effectState;
          structuredCause = err.cause;
        }
        const effectiveEffectState: EffectState = structuredEffectState ?? effectState;
        const effectiveCause: string = structuredCause ?? (cause ?? "unknown");

        // Conservative matrix: block retry for non_idempotent/unknown when effect
        // is applied or unknown. A not_dispatched transport error (effectState
        // "not_applied") is NOT blocked — it never reached the device.
        const shouldBlockRetry =
          (semantics === "non_idempotent" || semantics === "unknown") &&
          (effectiveEffectState === "applied" || effectiveEffectState === "unknown");

        if (shouldBlockRetry) {
          uncertainEffectBlocked = true;
          last = {
            state: "ACT",
            action: "halt",
            finished: true,
            guard: "uncertain_effect",
            reason: "retry_blocked_uncertain_effect",
            error: { message: String(err), cause: effectiveCause },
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
            reason: "recovery_budget_exhausted",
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
            reason: "observe_verdict_escalate",
            error: { message: String(err), cause: cause ?? "unknown" },
          };
          opts.onStep?.(last);
          return last;
        }
        if (verdict.action === "replan") {
          // P1: save the error as the last observation so the planner receives it.
          // ALPHA-GOV-P1R-01 (P1-R03, SEAM): for a VERIFIED no-effect refusal
          // (effectState "not_applied") the observation additionally carries
          // the structured refusal context, so the planner can re-plan with
          // an AUTHORIZED tool for the SAME legitimate objective. The retry
          // matrix (LOOP-F01), the per-cause budgets, the AUTH-06 gate and
          // the cancellation/deadline guards are UNCHANGED: an uncertain-
          // effect mutation is NEVER re-planned into a repeat, a denied
          // operation still escalates, and NO automatic resume exists.
          // Seam ABSENT => the baseline observation is byte-identical.
          lastObservation = verifiedRefusalObs && effectiveEffectState === "not_applied"
            ? {
                error: String(err),
                cause: cause ?? verdict.note,
                effectState: "not_applied" as EffectState,
                verifiedNoEffect: true,
                ...(verdict.note !== undefined ? { note: verdict.note } : {}),
              }
            : { error: String(err), cause: cause ?? verdict.note };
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
      // Stagnation guard: P1 fix — exact count.
      // If the same observation is seen STAGNATION_LIMIT times after the first, halt.
      // So: 1st observation (count 0), then 1st repetition (count 1), 2nd (count 2),
      // 3rd repetition (count 3) => halt. Total = 4 identical observations.
      const sig = signature(last.observation);
      if (sig === lastObservationSig) {
        stagnantCount++;
        if (stagnantCount >= STAGNATION_LIMIT) {
          last = { state: "OBSERVE", action: "halt", finished: true, guard: "stagnation", reason: "stagnation_detected", observation: last.observation };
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
    // REV-A-005 FINAL-A01: transitions are OBSERVABLE — decide may return a
    // directive carrying an explicit reason (halt) or the question required
    // (ask). Bare actions remain supported with kernel-derived defaults.
    const raw: DecideReturn = hooks.decide({ observation: last.observation, error: last.error, step });
    const directive = typeof raw === "string" ? undefined : raw;
    const action: DecisionAction = typeof raw === "string" ? raw : raw.action;
    if (action === "halt") {
      // Explicit terminal reason: directive reason, else the terminating cause,
      // else an explicit kernel default — never a silent halt.
      const reason =
        directive && "reason" in directive
          ? directive.reason
          : last.error
            ? String(last.error.cause ?? last.error.message)
            : "decided";
      last = { state: "DECIDE", action: "halt", finished: true, reason };
      opts.onStep?.(last);
      return last;
    }
    if (action === "ask") {
      const question = directive && "question" in directive ? directive.question : undefined;
      last = { state: "DECIDE", action: "ask", finished: true, reason: "awaiting_input", question };
      opts.onStep?.(last);
      return last;
    }
    if (action === "replan") {
      // REPLAN: the current plan is invalidated (never silently re-executed)
      // and the planner re-evaluates WITH the previous observation as context.
      plan = null;
      lastObservation = last.observation ?? last.error;
      state = "PLAN";
    } else {
      // CONTINUE: the loop proceeds to the next decision; the retained plan is
      // carried, but the kernel never re-executes a consumed plan without a
      // fresh plan result.
      state = "PLAN";
    }
    last = { state: "DECIDE", action };
    opts.onStep?.(last);
  }

  last = { state: "DECIDE", action: "halt", finished: true, guard: "max_steps", reason: "max_steps_exhausted" };
  opts.onStep?.(last);
  return last;
}
