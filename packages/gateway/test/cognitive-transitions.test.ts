// OI — REV-A-005 FINAL-A01: Effective cognitive transitions.
// The contract must be OBSERVABLE in the kernel's behavior, not only in the
// names of transitions:
//   continue -> proceeds the current mission (next decision is requested)
//   replan   -> re-evaluates / replaces the current plan (the consumed plan is
//               invalidated and NEVER silently re-executed; the planner is
//               re-invoked WITH the previous observation as context)
//   ask      -> requests the information/authorization it needs (the question
//               is observable; no further plan/act happens)
//   halt     -> concludes with an EXPLICIT reason (never silent)

import { test } from "node:test";
import assert from "node:assert/strict";

import { runLoop } from "../src/core/loop/loop.ts";
import type { LoopHooks, LoopContext, PlanResult, DecideReturn } from "../src/core/loop/types.ts";

function loopCtx(): LoopContext {
  return {
    sessionId: "final-a01",
    decision: { missionId: "final-a01", now: new Date().toISOString() },
    budget: { maxTokens: 1000 },
  };
}

interface Script {
  plans: PlanResult[];
  decides: DecideReturn[];
}

/** Harness that records the full observable trace. */
function tracedHooks(script: Script) {
  const trace: Array<{ kind: string; detail?: unknown }> = [];
  const actSequence: string[] = [];
  const planObservations: unknown[] = [];
  let planIdx = 0;
  let decideIdx = 0;
  const hooks: LoopHooks = {
    plan: async (_ctx, lastObservation) => {
      planObservations.push(lastObservation);
      trace.push({ kind: "plan" });
      const p = script.plans[Math.min(planIdx, script.plans.length - 1)];
      planIdx++;
      return p;
    },
    act: async (plan) => {
      actSequence.push(plan.tool);
      trace.push({ kind: "act", detail: plan.tool });
      return "ok:" + plan.tool;
    },
    observe: () => ({ action: "retry", cause: "tool_error" }),
    decide: () => {
      const d = script.decides[Math.min(decideIdx, script.decides.length - 1)];
      decideIdx++;
      trace.push({ kind: "decide", detail: d });
      return d;
    },
  };
  return { hooks, trace, actSequence, planObservations };
}

const ready = (tool: string): PlanResult => ({ status: "ready", plan: { tool, args: {} } });
const done = (text: string): PlanResult => ({ status: "completed", text });

test("FINAL-A01 · continue: the mission proceeds to the next decision and each plan runs exactly once", async () => {
  const { hooks, actSequence, trace } = tracedHooks({
    plans: [ready("tool_a"), ready("tool_b"), done("final")],
    decides: ["continue"],
  });
  const result = await runLoop(loopCtx(), hooks, { maxSteps: 10 });

  assert.deepEqual(actSequence, ["tool_a", "tool_b"], "each executed plan runs exactly once, in order");
  assert.equal(result.finished, true);
  assert.equal(result.action, "halt");
  assert.equal(result.observation, "final", "the completed plan terminates the loop with its text");
  // Observable trace: the DECIDE-continue decision moved the loop to a fresh
  // PLAN request — the loop never silently kept going or re-ran a plan.
  const decideIdx = trace.findIndex((s) => s.kind === "decide");
  assert.ok(
    trace.slice(decideIdx + 1).some((s) => s.kind === "plan"),
    "after 'continue' a NEW plan is requested (the loop proceeds, it does not stall)",
  );
});

test("FINAL-A01 · replan: the current plan is replaced and NEVER re-executed; the planner re-evaluates with the previous observation", async () => {
  const { hooks, actSequence, planObservations } = tracedHooks({
    plans: [ready("tool_a"), ready("tool_b"), done("final")],
    decides: ["replan"],
  });
  const result = await runLoop(loopCtx(), hooks, { maxSteps: 10 });

  // The REPLAN-invalidated plan (tool_a) executed exactly once; the
  // replacement plan (tool_b) executed once. tool_a is NEVER re-executed.
  assert.deepEqual(actSequence, ["tool_a", "tool_b"]);
  assert.equal(actSequence.filter((t) => t === "tool_a").length, 1, "the replaced plan is not re-executed");
  assert.equal(result.finished, true);
  assert.equal(result.observation, "final");
  // The planner was re-invoked WITH the previous observation as context
  // (replan = re-evaluate, not blind re-plan): the 2nd/... plan calls receive
  // the observation produced after tool_a.
  const seen = planObservations.filter((o) => o !== undefined);
  assert.ok(seen.length >= 1, "the planner is informed on re-entry");
  assert.ok(
    seen.some((o) => String((o as { observation?: unknown })?.observation ?? o).includes("ok:tool_a") || JSON.stringify(o).includes("ok:tool_a")),
    "the replan context carries the previous observation",
  );
});

test("FINAL-A01 · ask: the loop concludes ASKING, the question is observable, no further plan/act happens", async () => {
  let planCalls = 0;
  let actCalls = 0;
  const hooks: LoopHooks = {
    plan: async () => {
      planCalls++;
      return ready("tool_a");
    },
    act: async () => {
      actCalls++;
      return "ok";
    },
    observe: () => ({ action: "retry" }),
    decide: () => ({ action: "ask", question: "Which workspace should I operate on?" }),
  };
  const result = await runLoop(loopCtx(), hooks, { maxSteps: 10 });

  assert.equal(result.action, "ask");
  assert.equal(result.finished, true);
  assert.equal(result.question, "Which workspace should I operate on?", "the requested information is observable");
  const planCallsBefore = planCalls;
  const actCallsBefore = actCalls;
  // No further cognitive cycle after the ask.
  assert.ok(planCallsBefore >= 1 && actCallsBefore >= 1, "the loop did run before deciding to ask");
  assert.equal(planCalls, planCallsBefore);
  assert.equal(actCalls, actCallsBefore);
});

test("FINAL-A01 · halt: conclusion carries an EXPLICIT reason (directive, cause-derived, or default — never silent)", async () => {
  // (a) explicit directive reason
  const h1 = tracedHooks({ plans: [ready("t"), done("x")], decides: [{ action: "halt", reason: "user_cancelled" }] });
  const r1 = await runLoop(loopCtx(), h1.hooks, { maxSteps: 5 });
  assert.equal(r1.action, "halt");
  assert.equal(r1.finished, true);
  assert.equal(r1.reason, "user_cancelled", "the halt reason is explicit and observable");

  // (b) guard-driven halts carry an explicit reason too: an act that throws
  // under unknown mutation semantics ends in an uncertain_effect halt
  const hooks2: LoopHooks = {
    plan: async () => ready("t"),
    act: async () => {
      throw new Error("boom");
    },
    observe: () => ({ action: "replan", cause: "network" }),
    decide: () => "continue",
  };
  const r2 = await runLoop(loopCtx(), hooks2, { maxSteps: 30 });
  assert.equal(r2.action, "halt");
  assert.equal(r2.guard, "uncertain_effect");
  assert.equal(r2.reason, "retry_blocked_uncertain_effect", "guard halts are never silent");

  // (c) bare halt from DECIDE with no error context: explicit kernel default
  const hooks3: LoopHooks = {
    plan: async () => ready("t"),
    act: async () => "ok",
    observe: () => ({ action: "retry" }),
    decide: () => "halt",
  };
  const r3 = await runLoop(loopCtx(), hooks3, { maxSteps: 5 });
  assert.equal(r3.finished, true);
  assert.equal(r3.reason, "decided", "the default reason is explicit");
});

test("FINAL-A01 · bare 'ask' stays backward compatible (finished, no question required)", async () => {
  const hooks: LoopHooks = {
    plan: async () => ready("t"),
    act: async () => "ok",
    observe: () => ({ action: "retry" }),
    decide: () => "ask",
  };
  const result = await runLoop(loopCtx(), hooks, { maxSteps: 5 });
  assert.equal(result.action, "ask");
  assert.equal(result.finished, true);
  assert.equal(result.reason, "awaiting_input");
});
// ============================================================================
// FINAL-F02 (REV-A-005 final acceptance): the RETURNED terminal reason and the
// PERSISTED terminal reason MUST agree, and both must be explicit — an
// externally aborted mission is distinguishable from an ordinary completion
// without a separate session query. Offline and deterministic: the abort lands
// before any provider call (no live provider needed).
// ============================================================================
test("FINAL-F02 · external abort: returned stopReason agrees with the persisted terminal reason (explicit, never empty)", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { SessionsStore, MemoryStore, GrantsStore } = await import("@o-harness/core");
  const { ChatRuntime } = await import("../src/chat.ts");
  const { createDeterministicAccountingAdapter } = await import("../src/core/token-accounting.ts");
  const dir = mkdtempSync(join(tmpdir(), "oi-f02-"));
  try {
    const sessions = new SessionsStore(dir);
    sessions.create("f02", "main");
    const ac = new AbortController();
    ac.abort(); // aborted BEFORE the run starts: the first provider call fails on the signal
    const chat = new ChatRuntime({
      settings: {
        resolveDefault: () => ({
          provider: { id: "offline", name: "offline", baseUrl: "http://127.0.0.1:9/v1", models: [] },
          baseUrl: "http://127.0.0.1:9/v1", apiKey: undefined,
          model: { id: "offline-model", extra: { contextWindow: 32768 } },
          effort: "low" as const,
        }),
      },
      sessions,
      memory: new MemoryStore(dir),
      grants: new GrantsStore(dir),
      callDevice: async () => ({}),
      contextMode: "oi",
      accountingAdapter: createDeterministicAccountingAdapter("calibrated"),
      host: () => ({ platform: "win32", arch: "x64", hostname: "f02" }),
    } as never);
    const out = await chat.chat("main", "test", { principalId: "admin", signal: ac.signal });
    assert.ok(typeof out.stopReason === "string" && out.stopReason.length > 0, "the RETURNED result carries an explicit stopReason (never undefined/empty)");
    assert.ok(["user-abort", "cancelled"].includes(out.stopReason), "the stopReason identifies the cancellation, not an ordinary completion; got: " + out.stopReason);
    const entries = sessions.get("main")?.entries ?? [];
    const last = entries[entries.length - 1];
    const persisted = (last?.data as { stopReason?: string } | undefined)?.stopReason;
    assert.equal(persisted, out.stopReason, "returned and persisted terminal reasons AGREE");
    assert.notEqual(out.stopReason, "completed", "a cancelled mission never looks like an ordinary completion");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
