// B-002 ISOLATED ADAPTER — deterministic fixture tests.
// NO gateway/loop/network: journal + scripted fixtures only. Proves the four
// boundaries of contract rev.2 (§2e), the resume-stable elementary key
// (F04), budget pre-commitment (F03), corrected verification semantics
// (F05) and fail-closed refusal without durable-closure claims (F06).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MissionJournal } from "../src/mission-journal.ts";
import { ElementaryEffectCoordinator } from "../src/effect-coordinator.ts";

function tmp(): string { return mkdtempSync(join(tmpdir(), "oi-b002-")); }

function readLines(dir: string): any[] {
  const p = join(dir, "missions", "journal.jsonl");
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

const B0: { stepsConsumed: number; toolCallsConsumed: number; elapsedBudgetMs: number; stagnationEpisodes: number } =
  { stepsConsumed: 0, toolCallsConsumed: 0, elapsedBudgetMs: 0, stagnationEpisodes: 0 };

function open(dir: string, opts?: ConstructorParameters<typeof MissionJournal>[1]): { j: MissionJournal; c: ElementaryEffectCoordinator } {
  const j = new MissionJournal(dir, { authorityFor: () => true, ...opts });
  j.open();
  j.openMission({ missionId: "m1", sessionId: "s1", principalId: "p1", runId: "r1", deadlineAt: 9e15, contextHash: "h1" });
  return { j, c: new ElementaryEffectCoordinator(j) };
}

// --- F01/E-1: elementary intent + pre-commit precede the transport ----------
test("E-1: budget commit and intent are durable BEFORE the elementary transport runs", async () => {
  const dir = tmp();
  try {
    const { j, c } = open(dir);
    let transportRan = false;
    const res = await c.executeElementary({
      missionId: "m1", step: 1, elemIndex: 0, toolName: "exec", argsHash: "a",
      effectClass: "non_idempotent", budgetsAfter: { ...B0, stepsConsumed: 1, toolCallsConsumed: 1 },
      transport: async () => { transportRan = true; return { outcome: "ok" }; },
      verification: { level: "V3", effectState: "applied", verifiedBy: "post-state-probe" },
    });
    assert.equal(res.status, "executed");
    assert.equal((res as any).effectState, "applied");
    assert.ok(transportRan);
    const kinds = readLines(dir).map((l) => l.kind);
    const ib = kinds.indexOf("budget_committed");
    const ii = kinds.indexOf("dispatch_intent");
    assert.ok(ib >= 0 && ii > ib, "commit must be durable before the intent");
    assert.equal(kinds.indexOf("dispatch_settled") > ii, true, "transport settlement comes after intent");
    assert.ok(kinds.indexOf("effect_settled") > kinds.indexOf("dispatch_settled"), "effect settlement strictly after transport settlement");
    j.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- F05/E-2: transport success + class is NOT verification -------------------
test("E-2: unverified success stays unresolved; quarantine blocks resume", async () => {
  const dir = tmp();
  try {
    const { j, c } = open(dir);
    const res = await c.executeElementary({
      missionId: "m1", step: 1, elemIndex: 0, toolName: "memory_add", argsHash: "a",
      effectClass: "non_idempotent", budgetsAfter: { ...B0, stepsConsumed: 1, toolCallsConsumed: 1 },
      transport: async () => ({ outcome: "ok" }), // NO verification evidence
    });
    assert.equal(res.status, "unresolved", "idempotency+transport-ok must NOT establish effect");
    const d = (res as any).dispatchKey as string;
    // resume is refused while unresolved (RC-2), then quarantine resolves it
    assert.throws(() => j.resume({ missionId: "m1" }), /unresolved/i);
    c.quarantineUnresolved({ missionId: "m1", dispatchKey: d });
    assert.equal(j.state("m1")!.status, "QUARANTINED");
    j.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- F04/E-3: same logical operation keeps the same key across resumptions ----
test("E-3: dispatchKey is resume-stable; re-registration is not renamed nor replayed", async () => {
  const dir = tmp();
  try {
    const key1 = ElementaryEffectCoordinator.dispatchKeyFor("m1", 2, 1);
    assert.equal(key1, "mm1:s2:o1", "stable elementary key, no resumeEpoch component");
    const { j, c } = open(dir);
    const req = {
      missionId: "m1", step: 2, elemIndex: 1, toolName: "t", argsHash: "a",
      effectClass: "idempotent" as const, budgetsAfter: { ...B0, stepsConsumed: 1, toolCallsConsumed: 1 },
      transport: async () => ({ outcome: "ok" as const }),
      verification: { level: "V2" as const, effectState: "applied" as const, verifiedBy: "registry" },
    };
    const r1 = await c.executeElementary(req);
    assert.equal(r1.status, "executed");
    // second call for the SAME logical operation: already registered, key stable
    const r2 = await c.executeElementary(req);
    assert.equal(r2.status, "already_registered");
    assert.equal((r2 as any).dispatchKey, key1);
    // a NEW logical operation gets a NEW key
    const r3 = await c.executeElementary({ ...req, elemIndex: 2 });
    assert.equal(r3.status, "executed");
    assert.notEqual((r3 as any).dispatchKey, key1);
    j.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- F03/E-4: pre-commitment survives restart; budgets never return -----------
test("E-4: committed budget is durable before consumption and never replenished by restart", async () => {
  const dir = tmp();
  try {
    const { j, c } = open(dir);
    const budgetsAfter = { ...B0, stepsConsumed: 3, toolCallsConsumed: 5, elapsedBudgetMs: 900, stagnationEpisodes: 1 };
    const res = await c.executeElementary({
      missionId: "m1", step: 1, elemIndex: 0, toolName: "t", argsHash: "a",
      effectClass: "non_idempotent", budgetsAfter,
      transport: async () => ({ outcome: "ok" }),
      verification: { level: "V3", effectState: "applied", verifiedBy: "probe" },
    });
    assert.equal(res.status, "executed");
    j.close(); // "restart": reopen WITHOUT openMission (fold restores the mission)
    const j2 = new MissionJournal(dir, { authorityFor: () => true });
    j2.open();
    const st = j2.state("m1")!;
    assert.deepEqual(st.committedBudgets, budgetsAfter, "restart must restore committed budgets");
    // a decreased budget can never be accepted after restart
    assert.throws(() => j2.commitBudget({ missionId: "m1", budgets: { ...B0, stepsConsumed: 1, toolCallsConsumed: 1, elapsedBudgetMs: 100, stagnationEpisodes: 0 } }), /decrease|monotonic/i);
    j2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- F06/E-5: journal write failure refuses BEFORE effect; no closure claim ----
test("E-5: persistence failure refuses the operation with zero transport effects", async () => {
  const dir = tmp();
  try {
    const j = new MissionJournal(dir, {
      authorityFor: () => true,
      failPoint: (op) => { if (op === "append:fsync:budget_committed") throw new Error("EIO"); },
    });
    j.open();
    j.openMission({ missionId: "m1", sessionId: "s1", principalId: "p1", runId: "r1", deadlineAt: 9e15, contextHash: "h1" });
    const c = new ElementaryEffectCoordinator(j);
    let transportCalls = 0;
    const res = await c.executeElementary({
      missionId: "m1", step: 1, elemIndex: 0, toolName: "t", argsHash: "a",
      effectClass: "non_idempotent", budgetsAfter: { ...B0, stepsConsumed: 1, toolCallsConsumed: 1 },
      transport: async () => { transportCalls++; return { outcome: "ok" }; },
    });
    assert.equal(res.status, "refused", "journal failure refuses BEFORE the effect");
    assert.equal(transportCalls, 0, "the elementary transport must never run");
    j.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- E-6: cognitive checkpoint boundary comes after observation processing -----
test("E-6: cognitive checkpoint carries references and is monotonic", () => {
  const dir = tmp();
  try {
    const { j, c } = open(dir);
    c.cognitiveCheckpoint({
      missionId: "m1",
      goalRef: { sessionId: "s1", turnCount: 2 },
      progress: { turnsCompleted: 2, lastObservedAt: 42 },
      budgets: { ...B0, stepsConsumed: 2, toolCallsConsumed: 2, elapsedBudgetMs: 400, stagnationEpisodes: 0 },
      remainingWork: { pendingIntents: [], openDirectives: 0 },
      deadlineAt: 9e15,
      goalRevision: "rev-x",
      observations: [{ ref: "obs-9", contentHash: "h:abc" }],
    });
    const cp = readLines(dir).filter((l) => l.kind === "checkpoint").at(-1)!.payload;
    assert.equal(cp.goalRevision, "rev-x");
    assert.deepEqual(cp.observations, [{ ref: "obs-9", contentHash: "h:abc" }]);
    // a decreasing budget checkpoint is refused (same writer rule as the fold)
    assert.throws(() => c.cognitiveCheckpoint({
      missionId: "m1",
      goalRef: { sessionId: "s1", turnCount: 2 },
      progress: { turnsCompleted: 2, lastObservedAt: 43 },
      budgets: { ...B0, stepsConsumed: 0, toolCallsConsumed: 0, elapsedBudgetMs: 0, stagnationEpisodes: 0 },
      remainingWork: { pendingIntents: [], openDirectives: 0 },
      deadlineAt: 9e15,
    }), /decrease|monotonic/i);
    j.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- E-7: inspection uses the lock-free static path -----------------------------
test("E-7: MissionJournal.inspect() works without the writer lock", () => {
  const dir = tmp();
  try {
    const { j } = open(dir);
    j.close(); // release the lock
    const result = MissionJournal.inspect(dir); // must not throw LockHeldError
    assert.ok(result.missions instanceof Map);
    assert.ok(result.missions.get("m1") !== undefined, "inspection folds the durable prefix");
    assert.ok(existsSync(dir));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
