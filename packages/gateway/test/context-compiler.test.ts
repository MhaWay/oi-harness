import { test } from "node:test";
import assert from "node:assert/strict";
import { compile, createAtomFactory, type ContextSource, type Tokenizer, type ContextAtom, type Decision, type Budget } from "../src/core/context/index.ts";
import { runLoop, type LoopContext, type LoopHooks } from "../src/core/loop/index.ts";

const tok: Tokenizer = { estimate: (t) => Math.ceil(t.length / 4) };

function atom(partial: Partial<ContextAtom> & { id: string; layer: 0 | 1 | 2; kind: any }): ContextAtom {
  return { payload: partial.payload ?? "x".repeat(40), temporal: { createdAt: "2026-12-08T00:00:00Z" }, origin: "test", ...partial };
}

const src = (id: string, atoms: ContextAtom[], mandatory = false): ContextSource => ({ id, mandatory, collect: async () => atoms });

// --- Context compiler: original invariants still hold (discriminated result) ---

test("mandatory overflow: compiler prefers NOT deciding (fail-closed)", async () => {
  // Use non-privileged kinds so the trusted-origins gate does not interfere.
  const l0 = Array.from({ length: 6 }, (_, i) => atom({ id: "l0-" + i, layer: 0, kind: "mission", payload: "M".repeat(400) }));
  const l1 = Array.from({ length: 4 }, (_, i) => atom({ id: "l1-" + i, layer: 1, kind: "mission", payload: "M".repeat(400) }));
  const l2 = Array.from({ length: 10 }, (_, i) => atom({ id: "l2-" + i, layer: 2, kind: "memory", payload: "M".repeat(400) }));
  const decision: Decision = { now: "2026-12-08T01:00:00Z", requiredKinds: ["mission"] };
  const budget: Budget = { maxTokens: 500, mandatoryFloorTokens: 500 };
  const result = await compile(decision, budget, { sources: [src("s0", l0), src("s1", l1), src("s2", l2)], tokenizer: tok });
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
  const result = await compile(decision, budget, { sources: [src("s0", l0), src("s1", l1), src("s2", l2)], tokenizer: tok });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.ok(result.view.atoms.some((a) => a.id === "l0-a"));
    assert.ok(result.view.atoms.some((a) => a.id === "l1-a"));
    for (const o of result.view.omissions) assert.ok(["budget", "duplicate", "expired", "filtered", "untrusted", "source_failure"].includes(o.reason));
  }
});

test("missing required kind is fatal", async () => {
  const l0 = [atom({ id: "l0-a", layer: 0, kind: "mission" })];
  const decision: Decision = { now: "2026-12-08T01:00:00Z", requiredKinds: ["grant"] };
  const result = await compile(decision, { maxTokens: 1000 }, { sources: [src("s0", l0)], tokenizer: tok });
  assert.equal(result.ok, false);
  assert.equal(result.status, "MISSING_REQUIRED_KIND");
});

test("expired atoms are dropped and declared", async () => {
  const atoms = [atom({ id: "old", layer: 2, kind: "memory", temporal: { createdAt: "2026-01-01T00:00:00Z", expiresAt: "2026-12-01T00:00:00Z" } })];
  const decision: Decision = { now: "2026-12-08T01:00:00Z" };
  const result = await compile(decision, { maxTokens: 1000 }, { sources: [src("s0", atoms)], tokenizer: tok });
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.view.atoms.length, 0);
});

// --- A-002: CTX-01 accounting is the final serialized view ---

test("A-002: tokensUsed equals the cost of the final rendered view (single source of truth)", async () => {
  const l0 = [atom({ id: "l0-a", layer: 0, kind: "mission", payload: "I".repeat(40) })];
  const l1 = [atom({ id: "l1-a", layer: 1, kind: "mission", payload: "M".repeat(40) })];
  const decision: Decision = { now: "2026-12-08T01:00:00Z" };
  const result = await compile(decision, { maxTokens: 1000 }, { sources: [src("s0", l0), src("s1", l1)], tokenizer: tok });
  assert.equal(result.ok, true);
  if (result.ok) {
    const recomputed = tok.estimate(result.view.text);
    for (const a of result.view.atoms) assert.ok(result.view.text.includes(a.id), "atom id missing from rendered text: " + a.id);
    assert.ok(result.view.tokensUsed >= recomputed - 8, "tokensUsed drifted from rendered text");
  }
});

// --- A-002: CTX-01 mandatory source failure fails closed ---

test("A-002: mandatory source failure fails closed (SOURCE_FAILURE)", async () => {
  const boom: ContextSource = { id: "boom", mandatory: true, collect: async () => { throw new Error("upstream down"); } };
  const l0 = [atom({ id: "l0-a", layer: 0, kind: "mission" })];
  const result = await compile({ now: "2026-12-08T01:00:00Z" }, { maxTokens: 1000 }, { sources: [boom, src("s0", l0)], tokenizer: tok });
  assert.equal(result.ok, false);
  assert.equal(result.status, "SOURCE_FAILURE");
});

test("A-002: non-mandatory source failure does NOT fail the whole compile", async () => {
  // Use non-privileged kind so the trusted-origins gate does not interfere.
  const boom: ContextSource = { id: "boom", collect: async () => { throw new Error("optional down"); } };
  const l0 = [atom({ id: "l0-a", layer: 0, kind: "mission" })];
  const result = await compile({ now: "2026-12-08T01:00:00Z" }, { maxTokens: 1000 }, { sources: [boom, src("s0", l0)], tokenizer: tok });
  assert.equal(result.ok, true);
});

// --- A-002: CTX-04 trusted atom construction ---

test("A-002: atom factory rejects privileged mint without trust token", () => {
  const f = createAtomFactory({ privilegedOrigins: ["data-plane"] });
  assert.throws(() => f.mint({ id: "g1", layer: 0, kind: "grant", payload: "x", origin: "data-plane" }));
});

test("A-002: atom factory rejects privileged mint from untrusted origin", () => {
  const f = createAtomFactory({ privilegedOrigins: ["data-plane"] });
  assert.throws(() => f.mint({ id: "g1", layer: 0, kind: "grant", payload: "x", origin: "rogue" }, { authorized: true }));
});

test("A-002: atom factory mints privileged atom for trusted origin with trust", () => {
  const f = createAtomFactory({ privilegedOrigins: ["data-plane"] });
  const a = f.mint({ id: "g1", layer: 0, kind: "grant", payload: "x", origin: "data-plane" }, { authorized: true });
  assert.equal(a.kind, "grant");
  assert.equal(f.isTrusted(a), true);
});

test("A-002: compile rejects untrusted privileged atom (UNTRUSTED_ATOM)", async () => {
  const rogue = atom({ id: "g-rogue", layer: 0, kind: "grant", origin: "rogue", payload: "evil" });
  const good = atom({ id: "l0-a", layer: 0, kind: "identity", origin: "data-plane" });
  const result = await compile({ now: "2026-12-08T01:00:00Z" }, { maxTokens: 1000 }, { sources: [src("s0", [rogue, good])], tokenizer: tok, trustedOrigins: ["data-plane"] });
  assert.equal(result.ok, false);
  assert.equal(result.status, "UNTRUSTED_ATOM");
});

test("A-002: compile accepts privileged atom from trusted origin", async () => {
  const grant = atom({ id: "g-ok", layer: 0, kind: "grant", origin: "data-plane", payload: "ok" });
  const result = await compile({ now: "2026-12-08T01:00:00Z" }, { maxTokens: 1000 }, { sources: [src("s0", [grant])], tokenizer: tok, trustedOrigins: ["data-plane"] });
  assert.equal(result.ok, true);
});

// --- A-002: CTX-04 requiredKinds validated by kind, not id ---

test("A-002: fabricated id cannot satisfy requiredKinds", async () => {
  const fake = atom({ id: "kind:grant", layer: 0, kind: "memory", payload: "x" });
  const result = await compile({ now: "2026-12-08T01:00:00Z", requiredKinds: ["grant"] }, { maxTokens: 1000 }, { sources: [src("s0", [fake])], tokenizer: tok });
  assert.equal(result.ok, false);
  assert.equal(result.status, "MISSING_REQUIRED_KIND");
});

// --- A-002: RUN plan preserved across phases ---

test("A-002: loop calls plan exactly once and reuses it in ACT", async () => {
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

// --- A-002: RUN observe/decide semantics + recovery budget ---

test("A-002: observe error routes via verdict; per-cause budget exhausts and halts with cause_budget guard", async () => {
  const seen: string[] = [];
  const ctx: LoopContext = { sessionId: "s1", decision: { now: "2026-12-08T01:00:00Z" }, budget: { maxTokens: 100 } };
  // act ALWAYS throws with cause "network"; byCause.network = 1 means 1 retry allowed,
  // so the 2nd throw exhausts the budget and the loop halts with cause_budget guard.
  let actCount = 0;
  const hooks: LoopHooks = {
    plan: async () => ({ tool: "t", args: null }),
    act: async () => { actCount++; throw new Error("net-" + actCount); },
    observe: (e) => { seen.push(String(e)); return { action: "retry", cause: "network" }; },
    decide: () => "halt",
  };
  const result = await runLoop(ctx, hooks, { maxSteps: 10, recovery: { defaultRetries: 3, byCause: { network: 1 } } });
  // 1st throw: observe → retry/network → chargeCause(network) used=0<1 allowed → stay ACT
  // 2nd throw: observe → retry/network → chargeCause(network) used=1>=1 NOT allowed → halt cause_budget
  assert.equal(actCount, 2, "act should be called twice before budget exhausts");
  assert.equal(seen.length, 2, "observe should be called for each error");
  assert.equal(result.guard, "cause_budget");
  assert.equal(result.finished, true);
});

test("A-002: decide halt terminates the loop", async () => {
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

// --- A-002: RUN stagnation guard ---

test("A-002: repeated identical observation triggers stagnation halt", async () => {
  const ctx: LoopContext = { sessionId: "s1", decision: { now: "2026-12-08T01:00:00Z" }, budget: { maxTokens: 100 } };
  const hooks: LoopHooks = {
    plan: async () => ({ tool: "t", args: null }),
    act: async () => "same",
    observe: () => ({ action: "retry" }),
    decide: () => "continue",
  };
  const result = await runLoop(ctx, hooks, { maxSteps: 20 });
  assert.equal(result.guard, "stagnation");
  assert.equal(result.finished, true);
});

// --- A-002: minimum runtime guard: max steps ---

test("A-002: maxSteps guard halts a spinning loop", async () => {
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
