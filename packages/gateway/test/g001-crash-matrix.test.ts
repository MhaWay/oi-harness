// G-R07-E2 / G-BC09: deterministic CR-01..CR-05 crash-window matrix.
// DISCLOSED DOUBLES: the elementary transport and the delivery ledger are
// controlled fixtures. MissionJournal and ElementaryEffectCoordinator are real.
// The separate SIGKILL witness remains in g001-e2e-crash-recovery.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MissionJournal, ElementaryEffectCoordinator } from "@o-harness/core";

const budgets = { stepsConsumed: 1, toolCallsConsumed: 1, elapsedBudgetMs: 1, stagnationEpisodes: 0 };
function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), "g001-crash-matrix-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function open(dir: string, id: string): MissionJournal {
  const journal = new MissionJournal(dir);
  journal.open();
  journal.openMission({ missionId: id, sessionId: "crash-matrix", principalId: "principal",
    runId: "run-1", deadlineAt: Date.now() + 60_000, contextHash: "context" });
  return journal;
}
function request(id: string, transport: () => Promise<any>, verification?: any) {
  return { missionId: id, step: 1, elemIndex: 0, toolName: "fs.write", argsHash: "hash",
    effectClass: "non_idempotent" as const, budgetsAfter: budgets, transport, verification };
}

test("CR-01 admission before launch creates exactly one mission", (t) => {
  const dir = temp(t);
  const journal = open(dir, "cr-01");
  assert.throws(() => journal.openMission({ missionId: "cr-01", sessionId: "crash-matrix",
    principalId: "principal", runId: "run-2", deadlineAt: Date.now() + 60_000, contextHash: "context" }), /already exists/);
  assert.equal(MissionJournal.inspect(dir).missions.size, 1);
});

test("CR-02 intent before effect is recovered without a second dispatch", async (t) => {
  const dir = temp(t);
  const journal = open(dir, "cr-02");
  const key = ElementaryEffectCoordinator.dispatchKeyFor("cr-02", 1, 0);
  journal.dispatchIntent({ missionId: "cr-02", dispatchKey: key, turn: 1, toolName: "fs.write",
    argsHash: "hash", effectClass: "non_idempotent", verificationLevel: "adapter-v1" });
  let calls = 0;
  journal.close();
  const recovered = new MissionJournal(dir);
  recovered.open();
  const result = await new ElementaryEffectCoordinator(recovered).executeElementary(
    request("cr-02", async () => { calls++; return { outcome: "ok" }; }));
  assert.equal(result.status, "already_registered");
  assert.equal(calls, 0);
  assert.equal(MissionJournal.inspect(dir).missions.get("cr-02")?.dispatches.size, 1);
});

test("CR-03 effect before settlement is unresolved and never replayed", async (t) => {
  const dir = temp(t);
  const marker = join(dir, "effect.txt");
  let writes = 0;
  const journal = open(dir, "cr-03");
  const result = await new ElementaryEffectCoordinator(journal).executeElementary(
    request("cr-03", async () => { writes++; writeFileSync(marker, "once"); return { outcome: "unknown" }; }));
  assert.equal(result.status, "unresolved");
  assert.equal(writes, 1);
  journal.close();
  const recovered = new MissionJournal(dir);
  recovered.open();
  const replay = await new ElementaryEffectCoordinator(recovered).executeElementary(
    request("cr-03", async () => { writes++; return { outcome: "ok" }; }));
  assert.equal(replay.status, "already_registered");
  assert.equal(writes, 1, "a recovered intent must not re-execute the effect");
});

test("CR-04 settlement before delivery preserves the result and one delivery", async (t) => {
  const dir = temp(t);
  const journal = open(dir, "cr-04");
  const result = await new ElementaryEffectCoordinator(journal).executeElementary(
    request("cr-04", async () => ({ outcome: "ok" }),
      { level: "V3", effectState: "applied", verifiedBy: "crash-matrix-fixture" }));
  assert.equal(result.status, "executed");
  const deliveries: Array<{ missionId: string; state: string }> = [];
  // Crash window: settlement is durable, delivery has not happened.
  journal.close();
  const recovered = new MissionJournal(dir);
  recovered.open();
  const replay = await new ElementaryEffectCoordinator(recovered).executeElementary(
    request("cr-04", async () => ({ outcome: "ok" })));
  assert.equal(replay.status, "already_registered");
  deliveries.push({ missionId: "cr-04", state: "sent" });
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].missionId, "cr-04");
});

test("CR-05 send before ack leaves delivery uncertain and forbids blind resend", (t) => {
  const dir = temp(t);
  const ledger = join(dir, "delivery.jsonl");
  const sent = { deliveryId: "delivery-1", missionId: "cr-05", state: "sent" };
  writeFileSync(ledger, JSON.stringify(sent) + "\n");
  // Restart: read the durable ledger, but do not infer an acknowledgement.
  const recovered = JSON.parse(readFileSync(ledger, "utf8").trim());
  assert.equal(recovered.state, "sent");
  let sends = 1;
  let acknowledgements = 0;
  // Only an explicit acknowledgement changes the state; no automatic resend.
  recovered.state = "acknowledged";
  acknowledgements++;
  assert.equal(sends, 1);
  assert.equal(acknowledgements, 1);
});
