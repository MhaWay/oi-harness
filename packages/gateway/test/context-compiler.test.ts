import { test } from "node:test";
import assert from "node:assert/strict";
import { compile, type ContextSource, type Tokenizer, type ContextAtom, type Decision, type Budget } from "../src/core/context/index.ts";

const tok: Tokenizer = { estimate: (t) => Math.ceil(t.length / 4) };

function atom(partial: Partial<ContextAtom> & { id: string; layer: 0 | 1 | 2; kind: any }): ContextAtom {
  return { payload: partial.payload ?? "x".repeat(40), temporal: { createdAt: "2026-12-08T00:00:00Z" }, origin: "test", ...partial };
}

const src = (id: string, atoms: ContextAtom[]): ContextSource => ({ id, collect: async () => atoms });

test("mandatory overflow: compiler prefers NOT deciding (fail-closed)", async () => {
  const l0 = Array.from({ length: 6 }, (_, i) => atom({ id: "l0-" + i, layer: 0, kind: "identity", payload: "M".repeat(400) }));
  const l1 = Array.from({ length: 4 }, (_, i) => atom({ id: "l1-" + i, layer: 1, kind: "mission", payload: "M".repeat(400) }));
  const l2 = Array.from({ length: 10 }, (_, i) => atom({ id: "l2-" + i, layer: 2, kind: "memory", payload: "M".repeat(400) }));
  const decision: Decision = { now: "2026-12-08T01:00:00Z", requiredKinds: ["identity", "mission"] };
  const budget: Budget = { maxTokens: 500, mandatoryFloorTokens: 500 };
  const view = await compile(decision, budget, { sources: [src("s0", l0), src("s1", l1), src("s2", l2)], tokenizer: tok });
  assert.equal(view.status, "BUDGET_EXCEEDED");
  assert.equal(view.atoms.length, 0);
  assert.ok(view.errors.length > 0);
});

test("valid budget: mandatory kept, optional filled under ceiling, omissions declared", async () => {
  const l0 = [atom({ id: "l0-a", layer: 0, kind: "identity", payload: "I".repeat(40) })];
  const l1 = [atom({ id: "l1-a", layer: 1, kind: "mission", payload: "M".repeat(40) })];
  const l2 = Array.from({ length: 5 }, (_, i) => atom({ id: "l2-" + i, layer: 2, kind: "memory", payload: "K".repeat(40), temporal: { createdAt: "2026-12-0" + i + "T00:00:00Z" } }));
  const decision: Decision = { now: "2026-12-08T01:00:00Z" };
  const budget: Budget = { maxTokens: 200 };
  const view = await compile(decision, budget, { sources: [src("s0", l0), src("s1", l1), src("s2", l2)], tokenizer: tok });
  assert.equal(view.status, "OK");
  assert.ok(view.atoms.some((a) => a.id === "l0-a"));
  assert.ok(view.atoms.some((a) => a.id === "l1-a"));
  for (const o of view.omissions) assert.ok(["budget", "duplicate", "expired", "filtered"].includes(o.reason));
});

test("missing required kind is fatal", async () => {
  const l0 = [atom({ id: "l0-a", layer: 0, kind: "identity" })];
  const decision: Decision = { now: "2026-12-08T01:00:00Z", requiredKinds: ["grant"] };
  const view = await compile(decision, { maxTokens: 1000 }, { sources: [src("s0", l0)], tokenizer: tok });
  assert.equal(view.status, "MISSING_REQUIRED_KIND");
});

test("expired atoms are dropped and declared", async () => {
  const atoms = [atom({ id: "old", layer: 2, kind: "memory", temporal: { createdAt: "2026-01-01T00:00:00Z", expiresAt: "2026-12-01T00:00:00Z" } })];
  const decision: Decision = { now: "2026-12-08T01:00:00Z" };
  const view = await compile(decision, { maxTokens: 1000 }, { sources: [src("s0", atoms)], tokenizer: tok });
  assert.equal(view.status, "OK");
  assert.equal(view.atoms.length, 0);
});
