// OI — F01-F05 regression tests (A-002 final).
// These tests verify the bounded fixes from REV-A-002-03.

import { test } from "node:test";
import assert from "node:assert/strict";
import { compile, type ContextSource, type Tokenizer, type ContextAtom, type Decision, type Budget, type ContextKind } from "../src/core/context/index.ts";
import { runLoop, type LoopContext, type LoopHooks } from "../src/core/loop/index.ts";

const tok: Tokenizer = { estimate: (t) => Math.ceil(t.length / 4) };

function atom(partial: Partial<ContextAtom> & { id: string; layer: 0 | 1 | 2; kind: ContextKind }): ContextAtom {
  return { payload: partial.payload ?? "x".repeat(40), temporal: { createdAt: "2026-12-08T00:00:00Z" }, origin: "test", ...partial };
}

function src(id: string, atoms: ContextAtom[], allowedKinds: readonly ContextKind[], mandatory = false): ContextSource {
  return { id, mandatory, allowedKinds, collect: async () => atoms };
}

const NON_PRIV_KINDS: readonly ContextKind[] = ["mission", "observation", "memory", "conversation"];

// F01: abort listener registered before hook invocation

// LOOP-F07 (Phase 5): wrap legacy single-plan returns in { status: "ready", plan }.
const ready = (plan: { tool: string; args: unknown; semantics?: string }): { status: "ready"; plan: typeof plan } => ({ status: "ready", plan });

test("F01: synchronous abort during hook invocation is caught", async () => {
  const controller = new AbortController();
  const ctx: LoopContext = {
    sessionId: "s1",
    decision: { now: "2026-12-08T01:00:00Z" },
    budget: { maxTokens: 100 },
    signal: controller.signal,
  };
  const hooks: LoopHooks = {
    plan: async () => {
      // Synchronously abort the parent signal before returning
      controller.abort();
      return ready({ tool: "t", args: null, semantics: "idempotent" });
    },
    act: async () => "obs",
    observe: () => ({ action: "retry" }),
    decide: () => "continue",
  };
  const result = await runLoop(ctx, hooks, { maxSteps: 10 });
  // The abort should be caught even though it happened synchronously during plan()
  assert.equal(result.finished, true);
  assert.ok(result.guard === "cancelled" || result.guard === "deadline", "guard was " + result.guard);
});

// F02: critical collision protection is unconditional (dedupe: false cannot disable it)
test("F02: critical ID collision rejected even with dedupe: false", async () => {
  const a = atom({ id: "critical-dup", layer: 0, kind: "mission", payload: "first" });
  const b = atom({ id: "critical-dup", layer: 1, kind: "mission", payload: "second" });
  const result = await compile(
    { now: "2026-12-08T01:00:00Z" },
    { maxTokens: 1000 },
    { sources: [src("s0", [a], NON_PRIV_KINDS), src("s1", [b], NON_PRIV_KINDS)], tokenizer: tok, dedupe: false },
  );
  // Critical collision must be rejected regardless of dedupe setting
  assert.equal(result.ok, false);
  assert.equal(result.status, "ID_COLLISION");
});

// F03: budget omissions mark context as degraded
test("F03: budget omissions cause degraded: true", async () => {
  // Create many optional atoms that will be dropped to fit the budget
  const mandatory = atom({ id: "req", layer: 0, kind: "mission", payload: "x".repeat(20) });
  const optional = Array.from({ length: 10 }, (_, i) =>
    atom({ id: "opt-" + i, layer: 2, kind: "memory", payload: "y".repeat(40) }),
  );
  // Budget tight enough to force some omissions
  const budget: Budget = { maxTokens: 50 };
  const result = await compile(
    { now: "2026-12-08T01:00:00Z" },
    budget,
    { sources: [src("s0", [mandatory, ...optional], NON_PRIV_KINDS)], tokenizer: tok },
  );
  assert.equal(result.ok, true);
  if (result.ok) {
    const hasBudgetOmissions = result.view.omissions.some(o => o.reason === "budget");
    if (hasBudgetOmissions) {
      assert.equal(result.view.degraded, true, "budget omissions must mark context degraded");
    }
  }
});

// F04: invalid decision.now errors explicitly
test("F04: invalid decision.now fails closed", async () => {
  const atoms = [atom({ id: "a1", layer: 0, kind: "mission" })];
  const result = await compile(
    { now: "not-a-valid-date" },
    { maxTokens: 1000 },
    { sources: [src("s0", atoms, NON_PRIV_KINDS)], tokenizer: tok },
  );
  assert.equal(result.ok, false);
  assert.equal(result.status, "INVALID_BUDGET");
  assert.ok(result.errors.some(e => e.includes("decision.now")));
});

// F04 continued: invalid deadline in loop errors explicitly (treated as passed)
test("F04: invalid deadline treated as already passed", async () => {
  const ctx: LoopContext = {
    sessionId: "s1",
    decision: { now: "2026-12-08T01:00:00Z" },
    budget: { maxTokens: 100 },
    deadline: "not-a-valid-deadline",
  };
  const hooks: LoopHooks = {
    plan: async () => ready({ tool: "t", args: null }),
    act: async () => "obs",
    observe: () => ({ action: "retry" }),
    decide: () => "continue",
  };
  const result = await runLoop(ctx, hooks, { maxSteps: 10 });
  // Invalid deadline is treated as already passed (fail closed)
  assert.equal(result.guard, "deadline");
  assert.equal(result.finished, true);
});

// F05: conservative retry matrix — applied effect blocks retry for non_idempotent
test("F05: applied effect blocks retry for non_idempotent", async () => {
  const ctx: LoopContext = {
    sessionId: "s1",
    decision: { now: "2026-12-08T01:00:00Z" },
    budget: { maxTokens: 100 },
  };
  let actCount = 0;
  const hooks: LoopHooks = {
    plan: async () => ready({ tool: "mutate", args: null, semantics: "non_idempotent" }),
    act: async () => { actCount++; throw new Error("boom"); },
    observe: () => ({ action: "retry", cause: "error", effectState: "applied" }),
    decide: () => "halt",
  };
  const result = await runLoop(ctx, hooks, { maxSteps: 10 });
  // Applied effect must block retry for non_idempotent
  assert.equal(actCount, 1, "act must be called once — applied effect blocks retry");
  assert.equal(result.guard, "uncertain_effect");
});

// F05 continued: read_only always retries regardless of effectState
test("F05: read_only retries even with applied effect", async () => {
  const ctx: LoopContext = {
    sessionId: "s1",
    decision: { now: "2026-12-08T01:00:00Z" },
    budget: { maxTokens: 100 },
  };
  let actCount = 0;
  const hooks: LoopHooks = {
    plan: async () => ready({ tool: "read", args: null, semantics: "read_only" }),
    act: async () => { actCount++; if (actCount < 2) throw new Error("transient"); return "ok"; },
    observe: () => ({ action: "retry", cause: "network", effectState: "applied" }),
    decide: () => "halt",
  };
  const result = await runLoop(ctx, hooks, { maxSteps: 10, recovery: { defaultRetries: 3 } });
  // read_only always retries regardless of effectState
  assert.equal(actCount, 2, "read_only should retry even with applied effect");
  assert.equal(result.finished, true);
});
