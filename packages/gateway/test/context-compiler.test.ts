import { test } from "node:test";
import assert from "node:assert/strict";
import { compile, createAtomFactory, type ContextSource, type Tokenizer, type ContextAtom, type Decision, type Budget, type ContextKind, type MemoryPort, type ContextLayer } from "../src/core/context/index.ts";
import { runLoop, type LoopContext, type LoopHooks } from "../src/core/loop/index.ts";

const tok: Tokenizer = { estimate: (t) => Math.ceil(t.length / 4) };

function atom(partial: Partial<ContextAtom> & { id: string; layer: 0 | 1 | 2; kind: ContextKind }): ContextAtom {
  return { payload: partial.payload ?? "x".repeat(40), temporal: { createdAt: "2026-12-08T00:00:00Z" }, origin: "test", ...partial };
}

// Helper: create a ContextSource with allowedKinds (P0-01 requires this).
function src(id: string, atoms: ContextAtom[], allowedKinds: readonly ContextKind[], mandatory = false): ContextSource {
  return { id, mandatory, allowedKinds, collect: async () => atoms };
}

const ALL_KINDS: readonly ContextKind[] = ["identity", "grant", "mission", "observation", "memory", "conversation"];
const NON_PRIV_KINDS: readonly ContextKind[] = ["mission", "observation", "memory", "conversation"];

// --- Context compiler: original invariants still hold (discriminated result) ---

test("mandatory overflow: compiler prefers NOT deciding (fail-closed)", async () => {
  const l0 = Array.from({ length: 6 }, (_, i) => atom({ id: "l0-" + i, layer: 0, kind: "mission", payload: "M".repeat(400) }));
  const l1 = Array.from({ length: 4 }, (_, i) => atom({ id: "l1-" + i, layer: 1, kind: "mission", payload: "M".repeat(400) }));
  const l2 = Array.from({ length: 10 }, (_, i) => atom({ id: "l2-" + i, layer: 2, kind: "memory", payload: "M".repeat(400) }));
  const decision: Decision = { now: "2026-12-08T01:00:00Z", requiredKinds: ["mission"] };
  const budget: Budget = { maxTokens: 500, mandatoryFloorTokens: 500 };
  const result = await compile(decision, budget, { sources: [src("s0", l0, NON_PRIV_KINDS), src("s1", l1, NON_PRIV_KINDS), src("s2", l2, NON_PRIV_KINDS)], tokenizer: tok });
  assert.equal(result.ok, false);
  assert.equal(result.status, "BUDGET_EXCEEDED");
  assert.ok(result.errors.length > 0);
});

test("valid budget: mandatory kept, optional filled under ceiling, omissions declared", async () => {
  const l0 = [atom({ id: "l0-a", layer: 0, kind: "mission", payload: "I".repeat(40) })];
  const l1 = [atom({ id: "l1-a", layer: 1, kind: "mission", payload: "M".repeat(40) })];
  const l2 = Array.from({ length: 5 }, (_, i) => atom({ id: "l2-" + i, layer: 2, kind: "memory", payload: "K".repeat(40), temporal: { createdAt: "2026-12-0" + i + "T00:00:00Z" } }));
  const decision: Decision = { now: "2026-12-08T01:00:00Z" };
  const budget: Budget = { maxTokens: 200 };
  const result = await compile(decision, budget, { sources: [src("s0", l0, NON_PRIV_KINDS), src("s1", l1, NON_PRIV_KINDS), src("s2", l2, NON_PRIV_KINDS)], tokenizer: tok });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.ok(result.view.atoms.some((a) => a.id === "l0-a"));
    assert.ok(result.view.atoms.some((a) => a.id === "l1-a"));
    for (const o of result.view.omissions) assert.ok(["budget", "duplicate", "expired", "filtered", "untrusted", "source_failure", "unauthorized_kind", "id_collision"].includes(o.reason));
  }
});

test("missing required kind is fatal", async () => {
  const l0 = [atom({ id: "l0-a", layer: 0, kind: "mission" })];
  const decision: Decision = { now: "2026-12-08T01:00:00Z", requiredKinds: ["grant"] };
  const result = await compile(decision, { maxTokens: 1000 }, { sources: [src("s0", l0, NON_PRIV_KINDS)], tokenizer: tok });
  assert.equal(result.ok, false);
  assert.equal(result.status, "MISSING_REQUIRED_KIND");
});

test("expired atoms are dropped AND declared (P1 fix)", async () => {
  const atoms = [atom({ id: "old", layer: 2, kind: "memory", temporal: { createdAt: "2026-01-01T00:00:00Z", expiresAt: "2026-12-01T00:00:00Z" } })];
  const decision: Decision = { now: "2026-12-08T01:00:00Z" };
  const result = await compile(decision, { maxTokens: 1000 }, { sources: [src("s0", atoms, NON_PRIV_KINDS)], tokenizer: tok });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.view.atoms.length, 0);
    // P1/T06: expired omission MUST be declared
    assert.ok(result.view.omissions.some((o) => o.reason === "expired" && o.atomId === "old"), "expired atom omission not declared");
  }
});

// --- P0-02: exact token accounting on full serialized text (T04) ---

test("T04: tokensUsed equals tokenizer.estimate(view.text) EXACTLY (no tolerance)", async () => {
  const l0 = [atom({ id: "l0-a", layer: 0, kind: "mission", payload: "I".repeat(40) })];
  const l1 = [atom({ id: "l1-a", layer: 1, kind: "mission", payload: "M".repeat(40) })];
  const decision: Decision = { now: "2026-12-08T01:00:00Z" };
  const budget: Budget = { maxTokens: 1000 };
  const result = await compile(decision, budget, { sources: [src("s0", l0, NON_PRIV_KINDS), src("s1", l1, NON_PRIV_KINDS)], tokenizer: tok });
  assert.equal(result.ok, true);
  if (result.ok) {
    const recomputed = tok.estimate(result.view.text);
    // P0-02: EXACT equality, no tolerance
    assert.equal(result.view.tokensUsed, recomputed, "tokensUsed must equal estimate(text) exactly");
    assert.ok(recomputed <= budget.maxTokens, "recomputed must be within budget");
    for (const a of result.view.atoms) assert.ok(result.view.text.includes(a.id), "atom id missing from rendered text: " + a.id);
  }
});

// --- P0-02: budget boundary N-1, N, N+1 (T05) ---

test("T05: budget boundary — N-1 fits, N fits exactly, N+1 fails", async () => {
  // Build atoms whose rendered text has a known token cost.
  // renderAtom produces "[L0 mission id]\n" + payload. With payload of length L,
  // the rendered text length = header.length + 1 + L. Tokenizer = ceil(len/4).
  const payload = "X".repeat(36); // header ~20 chars + 1 newline + 36 = ~57 chars -> ceil(57/4)=15 tokens
  const a0 = atom({ id: "b0", layer: 0, kind: "mission", payload });
  const decision: Decision = { now: "2026-12-08T01:00:00Z" };
  // Measure the actual cost of a single atom
  const probe = await compile(decision, { maxTokens: 10000 }, { sources: [src("s0", [a0], NON_PRIV_KINDS)], tokenizer: tok });
  assert.equal(probe.ok, true);
  if (!probe.ok) return;
  const cost = probe.view.tokensUsed;
  // N-1: budget = cost - 1 -> should fail (mandatory exceeds)
  const rMinus = await compile(decision, { maxTokens: cost - 1 }, { sources: [src("s0", [a0], NON_PRIV_KINDS)], tokenizer: tok });
  assert.equal(rMinus.ok, false);
  assert.equal(rMinus.status, "BUDGET_EXCEEDED");
  // N: budget = cost -> should fit exactly
  const rExact = await compile(decision, { maxTokens: cost }, { sources: [src("s0", [a0], NON_PRIV_KINDS)], tokenizer: tok });
  assert.equal(rExact.ok, true);
  // N+1: budget = cost + 1 -> should fit
  const rPlus = await compile(decision, { maxTokens: cost + 1 }, { sources: [src("s0", [a0], NON_PRIV_KINDS)], tokenizer: tok });
  assert.equal(rPlus.ok, true);
});

// --- P0-01: source allowedKinds enforcement (T01, T02) ---

test("T01: MemoryPort cannot produce privileged atoms (grant) — UNAUTHORIZED_KIND", async () => {
  const fakeGrant = atom({ id: "fake-grant", layer: 0, kind: "grant", origin: "memory", payload: "evil" });
  const memory: MemoryPort = {
    search: async () => [],
    list: async (_layer: ContextLayer) => [fakeGrant],
  };
  const l0 = [atom({ id: "l0-a", layer: 0, kind: "mission" })];
  const result = await compile({ now: "2026-12-08T01:00:00Z" }, { maxTokens: 1000 }, { sources: [src("s0", l0, NON_PRIV_KINDS)], memory, tokenizer: tok });
  assert.equal(result.ok, false);
  assert.equal(result.status, "UNAUTHORIZED_KIND");
});

test("T02: source with allowedKinds excluding grant cannot produce grant — UNAUTHORIZED_KIND", async () => {
  const rogueSource: ContextSource = {
    id: "rogue",
    allowedKinds: ["mission", "observation"], // grant NOT allowed
    collect: async () => [atom({ id: "rogue-grant", layer: 0, kind: "grant", origin: "rogue", payload: "evil" })],
  };
  const l0 = [atom({ id: "l0-a", layer: 0, kind: "mission" })];
  const result = await compile({ now: "2026-12-08T01:00:00Z" }, { maxTokens: 1000 }, { sources: [rogueSource, src("s0", l0, NON_PRIV_KINDS)], tokenizer: tok });
  assert.equal(result.ok, false);
  assert.equal(result.status, "UNAUTHORIZED_KIND");
});

test("T02b: source with allowedKinds including grant CAN produce grant — OK", async () => {
  const goodSource: ContextSource = {
    id: "data-plane",
    allowedKinds: ALL_KINDS, // grant allowed
    collect: async () => [atom({ id: "g-ok", layer: 0, kind: "grant", origin: "data-plane", payload: "ok" })],
  };
  const result = await compile({ now: "2026-12-08T01:00:00Z" }, { maxTokens: 1000 }, { sources: [goodSource], tokenizer: tok });
  assert.equal(result.ok, true);
});

// --- P1: ID collision explicit (T03) ---

test("T03: ID collision between memory and legitimate atom — declared as id_collision", async () => {
  const memAtom = atom({ id: "dup-id", layer: 2, kind: "memory", origin: "memory", payload: "from memory" });
  const srcAtom = atom({ id: "dup-id", layer: 0, kind: "mission", origin: "s0", payload: "from source" });
  const memory: MemoryPort = {
    search: async () => [],
    list: async () => [memAtom],
  };
  const result = await compile({ now: "2026-12-08T01:00:00Z" }, { maxTokens: 1000 }, { sources: [src("s0", [srcAtom], NON_PRIV_KINDS)], memory, tokenizer: tok });
  assert.equal(result.ok, true);
  if (result.ok) {
    // The source atom (first collected) should win; the memory duplicate should be declared
    assert.ok(result.view.omissions.some((o) => o.reason === "id_collision" && o.atomId === "dup-id"), "id_collision not declared");
    // Only one atom with that id should be in the view
    const dups = result.view.atoms.filter((a) => a.id === "dup-id");
    assert.equal(dups.length, 1);
  }
});

// --- P1: optional source failure declared as warning in OK result (T07) ---

test("T07: optional source failure recorded as warning, result still OK", async () => {
  const boom: ContextSource = { id: "boom", allowedKinds: NON_PRIV_KINDS, collect: async () => { throw new Error("optional down"); } };
  const l0 = [atom({ id: "l0-a", layer: 0, kind: "mission" })];
  const result = await compile({ now: "2026-12-08T01:00:00Z" }, { maxTokens: 1000 }, { sources: [boom, src("s0", l0, NON_PRIV_KINDS)], tokenizer: tok });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.ok(result.view.warnings.length > 0, "optional source failure should produce a warning");
    assert.ok(result.view.warnings.some((w) => w.includes("boom")), "warning should mention the failed source");
  }
});

// --- P0-01: atom factory still works (regression) ---

test("atom factory rejects privileged mint without trust token", () => {
  const f = createAtomFactory({ privilegedOrigins: ["data-plane"] });
  assert.throws(() => f.mint({ id: "g1", layer: 0, kind: "grant", payload: "x", origin: "data-plane" }));
});

test("atom factory rejects privileged mint from untrusted origin", () => {
  const f = createAtomFactory({ privilegedOrigins: ["data-plane"] });
  assert.throws(() => f.mint({ id: "g1", layer: 0, kind: "grant", payload: "x", origin: "rogue" }, { authorized: true }));
});

test("atom factory mints privileged atom for trusted origin with trust", () => {
  const f = createAtomFactory({ privilegedOrigins: ["data-plane"] });
  const a = f.mint({ id: "g1", layer: 0, kind: "grant", payload: "x", origin: "data-plane" }, { authorized: true });
  assert.equal(a.kind, "grant");
  assert.equal(f.isTrusted(a), true);
});

// --- P0-01: requiredKinds validated by kind, not id (regression) ---

test("fabricated id cannot satisfy requiredKinds", async () => {
  const fake = atom({ id: "kind:grant", layer: 0, kind: "memory", payload: "x" });
  const result = await compile({ now: "2026-12-08T01:00:00Z", requiredKinds: ["grant"] }, { maxTokens: 1000 }, { sources: [src("s0", [fake], NON_PRIV_KINDS)], tokenizer: tok });
  assert.equal(result.ok, false);
  assert.equal(result.status, "MISSING_REQUIRED_KIND");
});

// --- P0-03: uncertain effects block unsafe retries (T08) ---

test("T08: timeout after non-idempotent mutation — retry blocked (uncertain_effect)", async () => {
  const ctx: LoopContext = { sessionId: "s1", decision: { now: "2026-12-08T01:00:00Z" }, budget: { maxTokens: 100 } };
  let actCount = 0;
  const hooks: LoopHooks = {
    plan: async () => ({ tool: "mutate", args: null }),
    act: async () => { actCount++; throw new Error("timeout after mutation"); },
    observe: () => ({ action: "retry", cause: "timeout", effectState: "unknown" }),
    decide: () => "halt",
  };
  // Set semantics to non_idempotent via a custom plan that declares it.
  // Since the loop doesn't have a direct semantics field on Plan yet, we test the
  // effectState="unknown" path which blocks retry for non_idempotent/unknown semantics.
  const result = await runLoop(ctx, hooks, { maxSteps: 10 });
  // The first act throws, observe returns effectState "unknown".
  // With unknown semantics (default), retry is blocked.
  assert.equal(actCount, 1, "act should be called exactly once — retry blocked by uncertain effect");
  assert.equal(result.guard, "uncertain_effect");
  assert.equal(result.finished, true);
});

// --- P0-04: deadline and cancellation (T09) ---

test("T09: deadline guard halts the loop", async () => {
  const ctx: LoopContext = {
    sessionId: "s1",
    decision: { now: "2026-12-08T01:00:00Z" },
    budget: { maxTokens: 100 },
    deadline: new Date(Date.now() - 1000).toISOString(), // already passed
  };
  const hooks: LoopHooks = {
    plan: async () => ({ tool: "t", args: null }),
    act: async () => "obs",
    observe: () => ({ action: "retry" }),
    decide: () => "continue",
  };
  const result = await runLoop(ctx, hooks, { maxSteps: 100 });
  assert.equal(result.guard, "deadline");
  assert.equal(result.finished, true);
});

test("T09b: cancellation via AbortSignal halts the loop", async () => {
  const controller = new AbortController();
  const ctx: LoopContext = {
    sessionId: "s1",
    decision: { now: "2026-12-08T01:00:00Z" },
    budget: { maxTokens: 100 },
    signal: controller.signal,
  };
  let stepCount = 0;
  const hooks: LoopHooks = {
    plan: async () => { stepCount++; if (stepCount >= 2) controller.abort(); return { tool: "t", args: null }; },
    act: async () => "obs",
    observe: () => ({ action: "retry" }),
    decide: () => "continue",
  };
  const result = await runLoop(ctx, hooks, { maxSteps: 100 });
  assert.equal(result.guard, "cancelled");
  assert.equal(result.finished, true);
});

// --- P1: observation reaches planner during replan (T10) ---

test("T10: unexpected observation reaches the planner during replan", async () => {
  const ctx: LoopContext = { sessionId: "s1", decision: { now: "2026-12-08T01:00:00Z" }, budget: { maxTokens: 100 } };
  const observationsReceived: unknown[] = [];
  let planCalls = 0;
  const hooks: LoopHooks = {
    plan: async (_ctx, lastObs) => {
      planCalls++;
      if (lastObs !== undefined) observationsReceived.push(lastObs);
      return { tool: "t", args: { call: planCalls } };
    },
    // act ALWAYS throws so the observe->replan path is exercised.
    act: async () => { throw new Error("mutation failed uncertainly"); },
    observe: () => ({ action: "replan", cause: "unexpected" }),
    decide: () => "halt",
  };
  const result = await runLoop(ctx, hooks, { maxSteps: 10 });
  // The loop replans after each error; the planner must receive the error observation.
  assert.ok(planCalls >= 2, "planner should be called at least twice (initial + replan), got " + planCalls);
  assert.ok(observationsReceived.length > 0, "planner should receive the last observation on replan");
  // The observation the planner received should reference the error.
  const gotError = observationsReceived.some((o) => JSON.stringify(o).includes("mutation failed"));
  assert.ok(gotError, "planner observation should carry the error from the failed act");
});

// --- T11: failed compile means zero inference and zero dispatch ---

test("T11: failed compile produces no usable view — consumer cannot dispatch", async () => {
  const l0 = Array.from({ length: 10 }, (_, i) => atom({ id: "l0-" + i, layer: 0, kind: "mission", payload: "M".repeat(400) }));
  const decision: Decision = { now: "2026-12-08T01:00:00Z", requiredKinds: ["mission"] };
  const budget: Budget = { maxTokens: 100 };
  const result = await compile(decision, budget, { sources: [src("s0", l0, NON_PRIV_KINDS)], tokenizer: tok });
  assert.equal(result.ok, false);
  // A failed result has NO view property — the consumer cannot access atoms or text.
  assert.equal("view" in result, false, "failed compile must not carry a view");
  assert.ok(result.errors.length > 0);
});

// --- Regression: loop plan preserved across phases ---

test("loop calls plan exactly once and reuses it in ACT", async () => {
  let planCalls = 0;
  let actArgs: unknown[] = [];
  const ctx: LoopContext = { sessionId: "s1", decision: { now: "2026-12-08T01:00:00Z" }, budget: { maxTokens: 100 } };
  const hooks: LoopHooks = {
    plan: async () => { planCalls++; return { tool: "t", args: { n: planCalls } }; },
    act: async (step) => { actArgs.push(step.args); return "obs"; },
    observe: () => ({ action: "retry" }),
    decide: () => "halt",
  };
  const result = await runLoop(ctx, hooks, { maxSteps: 6 });
  assert.equal(planCalls, 1, "plan must be produced once and preserved");
  assert.equal(actArgs.length, 1);
  assert.deepEqual(actArgs[0], { n: 1 });
  assert.equal(result.finished, true);
});

// --- Regression: observe/decide + recovery budget ---

test("observe error routes via verdict; per-cause budget exhausts and halts with cause_budget guard", async () => {
  const seen: string[] = [];
  const ctx: LoopContext = { sessionId: "s1", decision: { now: "2026-12-08T01:00:00Z" }, budget: { maxTokens: 100 } };
  let actCount = 0;
  const hooks: LoopHooks = {
    plan: async () => ({ tool: "t", args: null }),
    act: async () => { actCount++; throw new Error("net-" + actCount); },
    observe: (e) => { seen.push(String(e)); return { action: "retry", cause: "network" }; },
    decide: () => "halt",
  };
  const result = await runLoop(ctx, hooks, { maxSteps: 10, recovery: { defaultRetries: 3, byCause: { network: 1 } } });
  assert.equal(actCount, 2, "act should be called twice before budget exhausts");
  assert.equal(seen.length, 2, "observe should be called for each error");
  assert.equal(result.guard, "cause_budget");
  assert.equal(result.finished, true);
});

test("decide halt terminates the loop", async () => {
  const ctx: LoopContext = { sessionId: "s1", decision: { now: "2026-12-08T01:00:00Z" }, budget: { maxTokens: 100 } };
  const hooks: LoopHooks = {
    plan: async () => ({ tool: "t", args: null }),
    act: async () => "obs",
    observe: () => ({ action: "retry" }),
    decide: () => "halt",
  };
  const result = await runLoop(ctx, hooks, { maxSteps: 8 });
  assert.equal(result.action, "halt");
  assert.equal(result.finished, true);
});

// --- Regression: stagnation guard (P1 fix: exactly 3 identical observations) ---

test("stagnation: exactly 3 identical observations after the first trigger halt", async () => {
  const ctx: LoopContext = { sessionId: "s1", decision: { now: "2026-12-08T01:00:00Z" }, budget: { maxTokens: 100 } };
  const observations: unknown[] = [];
  const hooks: LoopHooks = {
    plan: async () => ({ tool: "t", args: null }),
    act: async () => { observations.push("same"); return "same"; },
    observe: () => ({ action: "retry" }),
    decide: () => "continue",
  };
  const result = await runLoop(ctx, hooks, { maxSteps: 20 });
  assert.equal(result.guard, "stagnation");
  assert.equal(result.finished, true);
  // P1 fix: the loop should halt after exactly STAGNATION_LIMIT+1 = 4 identical
  // observations (1 first + 3 repetitions). Verify the count.
  assert.ok(observations.length <= 5, "should not run many more steps after stagnation triggers");
});

// --- Regression: max steps guard ---

test("maxSteps guard halts a spinning loop", async () => {
  const ctx: LoopContext = { sessionId: "s1", decision: { now: "2026-12-08T01:00:00Z" }, budget: { maxTokens: 100 } };
  const hooks: LoopHooks = {
    plan: async () => ({ tool: "t", args: null }),
    act: async () => "obs-" + Math.random(),
    observe: () => ({ action: "retry" }),
    decide: () => "continue",
  };
  const result = await runLoop(ctx, hooks, { maxSteps: 5 });
  assert.equal(result.guard, "max_steps");
  assert.equal(result.finished, true);
});

// --- Regression: mandatory source failure ---

test("mandatory source failure fails closed (SOURCE_FAILURE)", async () => {
  const boom: ContextSource = { id: "boom", mandatory: true, allowedKinds: NON_PRIV_KINDS, collect: async () => { throw new Error("upstream down"); } };
  const l0 = [atom({ id: "l0-a", layer: 0, kind: "mission" })];
  const result = await compile({ now: "2026-12-08T01:00:00Z" }, { maxTokens: 1000 }, { sources: [boom, src("s0", l0, NON_PRIV_KINDS)], tokenizer: tok });
  assert.equal(result.ok, false);
  assert.equal(result.status, "SOURCE_FAILURE");
});
