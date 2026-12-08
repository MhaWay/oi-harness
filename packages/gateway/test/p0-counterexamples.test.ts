// OI — P0 counter-examples (adversarial regression tests).
// GPT criterion for closing A-002: each P0 must be demonstrated by a test that
// FAILS on commit da0575b (rev-02, bugs present) and PASSES on 8199210 (rev-03, fixes applied).
// These tests are written to be source-compatible with both commits (same import paths),
// so the only variable is the compiler/loop behavior.

import { test } from "node:test";
import assert from "node:assert/strict";
import { compile, type ContextSource, type Tokenizer, type ContextAtom, type Decision, type Budget, type ContextKind, type MemoryPort, type ContextLayer } from "../src/core/context/index.ts";
import { runLoop, type LoopContext, type LoopHooks } from "../src/core/loop/index.ts";

const tok: Tokenizer = { estimate: (t) => Math.ceil(t.length / 4) };

function atom(partial: Partial<ContextAtom> & { id: string; layer: 0 | 1 | 2; kind: ContextKind }): ContextAtom {
  return { payload: partial.payload ?? "x".repeat(40), temporal: { createdAt: "2026-12-08T00:00:00Z" }, origin: "test", ...partial };
}

function src(id: string, atoms: ContextAtom[], allowedKinds: readonly ContextKind[], mandatory = false): ContextSource {
  return { id, mandatory, allowedKinds, collect: async () => atoms };
}

const ALL_KINDS: readonly ContextKind[] = ["identity", "grant", "mission", "observation", "memory", "conversation"];
const NON_PRIV_KINDS: readonly ContextKind[] = ["mission", "observation", "memory", "conversation"];

// ============================================================
// P0-01: Rogue source forging origin "data-plane" to smuggle a grant
// ============================================================
// On da0575b: compiler looked up sourceAllowedKinds.get(atom.origin).
//   The rogue atom declares origin:"data-plane". If a REAL data-plane source exists
//   with grant in allowedKinds, the lookup succeeds → grant accepted (BUG).
// On 8199210: compiler attributes origin from source.id at collection time.
//   The rogue source's allowedKinds does not include grant → atom rejected (FIX).


// LOOP-F07 (Phase 5): wrap legacy single-plan returns in { status: "ready", plan }.
const ready = (plan: { tool: string; args: unknown; semantics?: string }): { status: "ready"; plan: typeof plan } => ({ status: "ready", plan });

test("P0-01 counterexample: rogue source forging origin data-plane cannot smuggle grant", async () => {
  const rogueSource: ContextSource = {
    id: "rogue",
    allowedKinds: ["mission", "observation"], // grant NOT allowed
    collect: async () => [
      atom({ id: "smuggled-grant", layer: 0, kind: "grant", origin: "data-plane", payload: "unauthorized permission" }),
    ],
  };
  const realDataPlane: ContextSource = {
    id: "data-plane",
    allowedKinds: ALL_KINDS, // grant IS allowed from the real data-plane
    collect: async () => [
      atom({ id: "legit-grant", layer: 0, kind: "grant", origin: "data-plane", payload: "legit" }),
    ],
  };
  const result = await compile(
    { now: "2026-12-08T01:00:00Z" },
    { maxTokens: 10000 },
    { sources: [rogueSource, realDataPlane], tokenizer: tok },
  );
  // On 8199210: the rogue source's grant is rejected because origin is attributed
  // from source.id ("rogue"), and "rogue" is not allowed to produce grant.
  // On da0575b: the compiler would look up atom.origin="data-plane" in the map,
  // find the real data-plane source, and ACCEPT the smuggled grant (BUG).
  assert.equal(result.ok, false, "rogue grant must be rejected");
  assert.equal(result.status, "UNAUTHORIZED_KIND");
});

// ============================================================
// P0-02: All-mandatory content over budget must fail, not return ok:true
// ============================================================
// On da0575b: the final overflow guard was conditional on keptOptional.length > 0.
//   If all atoms are mandatory (no optionals), the condition is false and the
//   compiler can return ok:true even when the text exceeds the budget (BUG).
// On 8199210: the single budget loop's ONLY success condition is tokensUsed <= maxTokens.
//   If mandatory content alone exceeds the budget → BUDGET_EXCEEDED (FIX).

test("P0-02 counterexample: all-mandatory content over budget must fail closed", async () => {
  // Two L0 (mandatory) atoms whose combined rendered text exceeds the budget.
  // No optional atoms exist, so da0575b's conditional guard would not fire.
  const mandatoryAtoms = [
    atom({ id: "m1", layer: 0, kind: "mission", payload: "A".repeat(200) }),
    atom({ id: "m2", layer: 0, kind: "mission", payload: "B".repeat(200) }),
  ];
  // Budget of 10 tokens: the rendered text (200+200 chars → ~100+ tokens) far exceeds it.
  const budget: Budget = { maxTokens: 10 };
  const result = await compile(
    { now: "2026-12-08T01:00:00Z" },
    budget,
    { sources: [src("s0", mandatoryAtoms, NON_PRIV_KINDS)], tokenizer: tok },
  );
  // On 8199210: BUDGET_EXCEEDED (mandatory alone exceeds budget, no optionals to drop).
  // On da0575b: might return ok:true because the conditional guard
  // (tokensUsed > maxTokens && keptOptional.length > 0) is false when no optionals exist.
  assert.equal(result.ok, false, "all-mandatory over budget must fail");
  assert.equal(result.status, "BUDGET_EXCEEDED");
});

// ============================================================
// P0-02b: Non-additive tokenizer — final text cost differs from per-atom sum
// ============================================================
// GPT: "fixture con più atom obbligatori e un tokenizer deliberatamente non additivo,
// per verificare il costo dell'intera serializzazione."
// On da0575b: per-atom accounting could underestimate the full-text cost.
// On 8199210: tokensUsed = tokenizer.estimate(fullText) — exact.

test("P0-02b counterexample: non-additive tokenizer — full-text cost enforced", async () => {
  // A tokenizer that charges 1 token per atom individually but 10 tokens for the
  // concatenated text (simulating a real tokenizer where joining is non-linear).
  const nonAdditiveTok: Tokenizer = {
    estimate: (t) => {
      // Count atoms by the header pattern [L...]
      const atomCount = (t.match(/\[L\d/g) || []).length;
      if (atomCount <= 1) return atomCount; // 1 atom = 1 token
      return atomCount * 10; // multiple atoms = 10 tokens each (non-additive)
    },
  };
  const atoms = [
    atom({ id: "n1", layer: 0, kind: "mission", payload: "short" }),
    atom({ id: "n2", layer: 0, kind: "mission", payload: "short" }),
    atom({ id: "n3", layer: 0, kind: "mission", payload: "short" }),
  ];
  // Budget 25: per-atom cost would be 3 (fits), but full-text cost is 30 (exceeds).
  const budget: Budget = { maxTokens: 25 };
  const result = await compile(
    { now: "2026-12-08T01:00:00Z" },
    budget,
    { sources: [src("s0", atoms, NON_PRIV_KINDS)], tokenizer: nonAdditiveTok },
  );
  // On 8199210: full-text cost (30) > budget (25) → BUDGET_EXCEEDED.
  // On da0575b: per-atom sum (3) <= 25 → might return ok:true (BUG).
  assert.equal(result.ok, false, "non-additive full-text cost must be enforced");
  assert.equal(result.status, "BUDGET_EXCEEDED");
});

// ============================================================
// P0-03: observe() omitting effectState must default to "unknown"
// ============================================================
// On da0575b: const effectState = verdict.effectState; → undefined, not "unknown".
//   The guard condition effectState === "unknown" would NOT match → retry not blocked (BUG).
// On 8199210: const effectState = verdict.effectState ?? "unknown"; → "unknown".
//   Guard fires → retry blocked for non_idempotent (FIX).

test("P0-03 counterexample: omitted effectState defaults to unknown and blocks retry", async () => {
  const ctx: LoopContext = {
    sessionId: "s1",
    decision: { now: "2026-12-08T01:00:00Z" },
    budget: { maxTokens: 100 },
  };
  let actCount = 0;
  const hooks: LoopHooks = {
    plan: async () => ready({ tool: "mutate", args: null, semantics: "non_idempotent" }),
    act: async () => { actCount++; throw new Error("timeout after mutation"); },
    observe: () => ({ action: "retry", cause: "timeout" }), // NO effectState provided
    decide: () => "halt",
  };
  const result = await runLoop(ctx, hooks, { maxSteps: 10 });
  // On 8199210: effectState defaults to "unknown" → guard fires → act called once.
  // On da0575b: effectState is undefined → guard does NOT fire → act called twice (BUG).
  assert.equal(actCount, 1, "act must be called exactly once — default unknown blocks retry");
  assert.equal(result.guard, "uncertain_effect");
  assert.equal(result.finished, true);
});

// ============================================================
// P0-04: Deadline expiring DURING a blocked act call
// ============================================================
// On da0575b: deadline was only checked BEFORE transitions. A blocked act() call
//   could run indefinitely past the deadline (BUG).
// On 8199210: runBounded wraps act() with the deadline; T_eff = min(T_op, T_remaining).
//   The blocked call is interrupted (FIX).

test("P0-04 counterexample: deadline expiring during blocked act halts the loop", async () => {
  const ctx: LoopContext = {
    sessionId: "s1",
    decision: { now: "2026-12-08T01:00:00Z" },
    budget: { maxTokens: 100 },
    deadline: new Date(Date.now() + 30).toISOString(), // expires in 30ms
  };
  const hooks: LoopHooks = {
    plan: async () => ready({ tool: "t", args: null, semantics: "non_idempotent" }),
    act: async () => {
      // Block for 500ms — far longer than the 30ms deadline.
      await new Promise((r) => setTimeout(r, 500));
      return "late-result";
    },
    observe: () => ({ action: "retry" }),
    decide: () => "continue",
  };
  const start = Date.now();
  const result = await runLoop(ctx, hooks, { maxSteps: 100 });
  const elapsed = Date.now() - start;
  // On 8199210: the blocked act is interrupted by the deadline (~30ms + overhead).
  // On da0575b: the act runs to completion (500ms) because the deadline is not
  //   checked during in-progress operations (BUG).
  assert.equal(result.finished, true);
  assert.ok(
    result.guard === "deadline" || result.guard === "operation_timeout",
    "guard should be deadline or operation_timeout, got " + result.guard,
  );
  // The loop should NOT have waited the full 500ms.
  assert.ok(elapsed < 400, "loop should halt near the deadline, not wait for the blocked call (elapsed=" + elapsed + "ms)");
});

// ============================================================
// P0-04b: Cancellation signal propagates to in-progress act
// ============================================================
// On da0575b: AbortSignal was not propagated to hooks.
// On 8199210: runBounded propagates the parent signal to plan/act.

test("P0-04b counterexample: cancellation during blocked act halts the loop", async () => {
  const controller = new AbortController();
  const ctx: LoopContext = {
    sessionId: "s1",
    decision: { now: "2026-12-08T01:00:00Z" },
    budget: { maxTokens: 100 },
    signal: controller.signal,
  };
  const hooks: LoopHooks = {
    plan: async () => ready({ tool: "t", args: null, semantics: "non_idempotent" }),
    act: async () => {
      // Block and abort after 50ms.
      await new Promise((r) => setTimeout(r, 200));
      return "should-not-reach";
    },
    observe: () => ({ action: "retry" }),
    decide: () => "continue",
  };
  // Abort after 50ms.
  setTimeout(() => controller.abort(), 50);
  const start = Date.now();
  const result = await runLoop(ctx, hooks, { maxSteps: 100 });
  const elapsed = Date.now() - start;
  assert.equal(result.finished, true);
  assert.equal(result.guard, "cancelled");
  // Should NOT wait the full 200ms of the blocked act.
  assert.ok(elapsed < 150, "cancellation should interrupt the blocked act (elapsed=" + elapsed + "ms)");
});
