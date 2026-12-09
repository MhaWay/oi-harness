// B-001 Durable Storage Foundation — offline acceptance tests DMR-01..17.
// No gateway/network/provider involved: pure filesystem + fold semantics.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, appendFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import {
  MissionJournal, foldLines, validateLine,
  JournalCorruptionError, JournalWriteError, LockHeldError,
  IllegalTransitionError, AuthorityDeniedError, CheckpointTooNewError,
  JournalValidationError,
} from "../src/mission-journal.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MODULE_PATH = pathToFileURL(join(__dirname, "..", "src", "mission-journal.ts")).href;

function tmp(): string { return mkdtempSync(join(tmpdir(), "oi-b001-")); }

function openJournal(dir: string, opts?: ConstructorParameters<typeof MissionJournal>[1]): MissionJournal {
  const j = new MissionJournal(dir, opts);
  j.open();
  return j;
}

function mkMission(j: MissionJournal, id: string, deadlineAt = Number.MAX_SAFE_INTEGER) {
  j.openMission({ missionId: id, sessionId: "s-" + id, principalId: "p-" + id, runId: "r-" + id, deadlineAt, contextHash: "h-" + id });
}

function fullDispatch(j: MissionJournal, id: string, key: string) {
  mkMission(j, id);
  j.dispatchIntent({ missionId: id, dispatchKey: key, turn: 1, toolName: "shell", argsHash: "a", effectClass: "non_idempotent", verificationLevel: "explicit" });
  j.dispatchSettled({ missionId: id, dispatchKey: key, transportOutcome: "ok", verificationLevel: "explicit" });
  j.effectSettled({ missionId: id, dispatchKey: key, effectState: "applied", verifiedBy: "post-state" });
}

function journalLines(dir: string): any[] {
  const p = join(dir, "missions", "journal.jsonl");
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}
import * as fs from "node:fs";

// --- DMR-01: clean resume with zero effects --------------------------------
test("DMR-01: resume after crash with zero effects is clean", () => {
  const dir = tmp();
  try {
    const j = openJournal(dir);
    mkMission(j, "m1");
    j.close(); // crash before any dispatch
    const j2 = openJournal(dir);
    const epoch = j2.resume({ missionId: "m1" });
    assert.equal(epoch, 1);
    assert.equal(j2.state("m1")!.status, "OPEN");
    assert.equal(j2.state("m1")!.resumeEpoch, 1);
    j2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- DMR-02: intent without settlement -> UNRESOLVED, never re-executed -------
test("DMR-02: unresolved intent is UNRESOLVED, resume refused, quarantine required", () => {
  const dir = tmp();
  try {
    const j = openJournal(dir);
    mkMission(j, "m1");
    j.dispatchIntent({ missionId: "m1", dispatchKey: "k1", turn: 1, toolName: "shell", argsHash: "a", effectClass: "unknown", verificationLevel: "explicit" });
    j.close(); // crash after intent, before settlement
    const j2 = openJournal(dir);
    assert.equal(j2.state("m1")!.status, "UNRESOLVED");
    assert.throws(() => j2.resume({ missionId: "m1" }), IllegalTransitionError);
    j2.quarantine({ missionId: "m1", reason: "effect_unknown", dispatchKey: "k1" });
    assert.equal(j2.state("m1")!.status, "QUARANTINED");
    assert.throws(() => j2.resume({ missionId: "m1" }), IllegalTransitionError);
    // effect settlement without transport settlement is refused (B-N02 ordering)
    const dir2 = tmp();
    try {
      const j3 = openJournal(dir2);
      mkMission(j3, "m2");
      j3.dispatchIntent({ missionId: "m2", dispatchKey: "k", turn: 1, toolName: "t", argsHash: "a", effectClass: "idempotent", verificationLevel: "explicit" });
      assert.throws(() => j3.effectSettled({ missionId: "m2", dispatchKey: "k", effectState: "applied", verifiedBy: "v" }), IllegalTransitionError);
      j3.close();
    } finally { rmSync(dir2, { recursive: true, force: true }); }
    j2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- DMR-03: no intent -> clean ----------------------------------------------
test("DMR-03: mission with checkpoint but no dispatch resumes cleanly", () => {
  const dir = tmp();
  try {
    const j = openJournal(dir);
    mkMission(j, "m1");
    j.checkpoint({
      missionId: "m1",
      goalRef: { sessionId: "s-m1", turnCount: 2 },
      progress: { turnsCompleted: 2, lastObservedAt: 12345 },
      budgets: { stepsConsumed: 0, toolCallsConsumed: 0, elapsedBudgetMs: 0, stagnationEpisodes: 0 },
      remainingWork: { pendingIntents: [], openDirectives: 0 },
      deadlineAt: Number.MAX_SAFE_INTEGER,
    });
    j.close();
    const j2 = openJournal(dir);
    assert.equal(j2.resume({ missionId: "m1" }), 1);
    j2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- DMR-04: deadline elapsed -> closed deadline_elapsed, resume refused ------
test("DMR-04: resume after deadline refuses and closes deadline_elapsed", () => {
  const dir = tmp();
  try {
    const j = new MissionJournal(dir, { now: () => 1_000 });
    j.open();
    mkMission(j, "m1", 2_000);
    j.close();
    const j2 = new MissionJournal(dir, { now: () => 5_000 });
    j2.open();
    assert.throws(() => j2.resume({ missionId: "m1" }), IllegalTransitionError);
    assert.equal(j2.state("m1")!.status, "CLOSED");
    assert.equal(j2.state("m1")!.terminalReason, "deadline_elapsed");
    j2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- DMR-05: mid-file corruption -> fail closed -------------------------------
test("DMR-05: mid-file corruption fails closed on open", () => {
  const dir = tmp();
  try {
    const j = openJournal(dir);
    mkMission(j, "m1");
    mkMission(j, "m2");
    j.close();
    const p = join(dir, "missions", "journal.jsonl");
    const lines = readFileSync(p, "utf8").split("\n").filter(Boolean);
    lines[0] = lines[0].slice(0, -3) + "###"; // corrupt the FIRST (middle) line
    writeFileSync(p, lines.join("\n") + "\n");
    assert.throws(() => openJournal(dir), JournalCorruptionError);
    // inspection also fails closed without throwing
    const insp = MissionJournal.inspect(dir);
    assert.ok(insp.inconsistent.includes("<inspection-stopped-at-corrupt-record>"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- DMR-06: torn tail is truncated, valid prefix folds -----------------------
test("DMR-06: torn tail truncated; intact prefix folds", () => {
  const dir = tmp();
  try {
    const j = openJournal(dir);
    mkMission(j, "m1");
    j.dispatchIntent({ missionId: "m1", dispatchKey: "k1", turn: 1, toolName: "t", argsHash: "a", effectClass: "idempotent", verificationLevel: "explicit" });
    j.close();
    const p = join(dir, "missions", "journal.jsonl");
    appendFileSync(p, '{"v":1,"seq":2,"ts":'); // torn partial write
    const j2 = new MissionJournal(dir);
    const res = j2.open(); // capture the REAL fold/torn-tail result from open()
    assert.equal(res.tornTailTruncated, true);
    assert.equal(j2.state("m1")!.status, "UNRESOLVED");
    const kept = fs.readFileSync(p, "utf8");
    assert.equal(kept.trimEnd().split("\n").filter(Boolean).length, 2, "only the 2 intact lines survive");
    // every surviving line must be schema-valid: the torn fragment is gone
    kept.split("\n").filter(Boolean).forEach((l) => validateLine(l));
    j2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- DMR-07: authority revoked -> authority_lost ------------------------------
test("DMR-07: revoked authority closes mission authority_lost on resume and dispatch", () => {
  const dir = tmp();
  try {
    const j = new MissionJournal(dir, { authorityFor: () => false });
    j.open();
    mkMission(j, "m1");
    assert.throws(() => j.dispatchIntent({ missionId: "m1", dispatchKey: "k", turn: 1, toolName: "t", argsHash: "a", effectClass: "idempotent", verificationLevel: "explicit" }), AuthorityDeniedError);
    assert.equal(j.state("m1")!.status, "CLOSED");
    assert.equal(j.state("m1")!.terminalReason, "authority_lost");
    j.close();
    // resume path: fresh mission, authority revoked at resume time
    const j2 = new MissionJournal(dir, { authorityFor: () => false });
    j2.open();
    // m1 already closed; open a new mission via a fresh state dir instead
    j2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
  // resume-denied variant
  const dir2 = tmp();
  try {
    let allowed = true;
    const j = new MissionJournal(dir2, { authorityFor: () => allowed });
    j.open();
    mkMission(j, "m1");
    j.close();
    allowed = false;
    const j2 = new MissionJournal(dir2, { authorityFor: () => allowed });
    j2.open();
    assert.throws(() => j2.resume({ missionId: "m1" }), AuthorityDeniedError);
    assert.equal(j2.state("m1")!.terminalReason, "authority_lost");
    j2.close();
  } finally { rmSync(dir2, { recursive: true, force: true }); }
});

// --- DMR-08: resume never duplicates a settled effect --------------------------
test("DMR-08: settled effect is never duplicated across resume", () => {
  const dir = tmp();
  try {
    const j = openJournal(dir);
    fullDispatch(j, "m1", "k1");
    j.close();
    const j2 = openJournal(dir);
    assert.equal(j2.resume({ missionId: "m1" }), 1); // effects settled -> resumable
    // duplicate intent key refused
    assert.throws(() => j2.dispatchIntent({ missionId: "m1", dispatchKey: "k1", turn: 2, toolName: "t", argsHash: "a", effectClass: "idempotent", verificationLevel: "explicit" }), IllegalTransitionError);
    // duplicate effect settlement refused
    assert.throws(() => j2.effectSettled({ missionId: "m1", dispatchKey: "k1", effectState: "applied", verifiedBy: "v" }), IllegalTransitionError);
    assert.equal(j2.state("m1")!.dispatches.size, 1);
    j2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- DMR-09: concurrent missions fold independently -----------------------------
test("DMR-09: one inconsistent mission does not corrupt the fold of others", () => {
  const lines = [
    validateLine(JSON.stringify({ v: 1, seq: 0, ts: 1, kind: "opened", missionId: "A", payload: { sessionId: "s", principalId: "p", runId: "r", deadlineAt: 9e15, contextHash: "h" } })),
    validateLine(JSON.stringify({ v: 1, seq: 1, ts: 2, kind: "opened", missionId: "B", payload: { sessionId: "s", principalId: "p", runId: "r", deadlineAt: 9e15, contextHash: "h" } })),
    validateLine(JSON.stringify({ v: 1, seq: 2, ts: 3, kind: "closed", missionId: "A", payload: { terminalReason: "done" } })),
    validateLine(JSON.stringify({ v: 1, seq: 3, ts: 4, kind: "closed", missionId: "A", payload: { terminalReason: "again" } })), // illegal double close
    validateLine(JSON.stringify({ v: 1, seq: 4, ts: 5, kind: "dispatch_intent", missionId: "B", payload: { dispatchKey: "k", turn: 1, toolName: "t", argsHash: "a", effectClass: "idempotent", verificationLevel: "explicit" } })),
  ];
  const { missions, inconsistent } = foldLines(lines);
  assert.equal(missions.get("A")!.status, "JOURNAL_INCONSISTENT");
  assert.deepEqual(inconsistent, ["A"]);
  // B has a durable intent WITHOUT effect settlement: the RC-2 recovery view
  // classifies it UNRESOLVED (never re-executed automatically).
  assert.equal(missions.get("B")!.status, "UNRESOLVED");
  assert.equal(missions.get("B")!.dispatches.size, 1);
});

// --- DMR-10: boot never auto-resumes --------------------------------------------
test("DMR-10: open/fold is pure; resumed records require byOperator=true", () => {
  const dir = tmp();
  try {
    const j = openJournal(dir);
    mkMission(j, "m1");
    j.dispatchIntent({ missionId: "m1", dispatchKey: "k", turn: 1, toolName: "t", argsHash: "a", effectClass: "idempotent", verificationLevel: "explicit" });
    j.close();
    const before = readFileSync(join(dir, "missions", "journal.jsonl"), "utf8");
    const j2 = openJournal(dir); // boot: fold only, NO resumed record
    assert.equal(readFileSync(join(dir, "missions", "journal.jsonl"), "utf8"), before);
    assert.equal(j2.state("m1")!.resumeEpoch, 0);
    j2.close();
    // a hand-written resumed line WITHOUT operator attestation is invalid
    assert.throws(
      () => validateLine(JSON.stringify({ v: 1, seq: 9, ts: 9, kind: "resumed", missionId: "m1", payload: { resumeEpoch: 1 } })),
      JournalValidationError,
    );
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- DMR-11: durable write failure on intent prevents dispatch -------------------
test("DMR-11: fsync failure on dispatch_intent surfaces JournalWriteError and nothing executes", () => {
  const dir = tmp();
  try {
    let executed = false;
    const j = new MissionJournal(dir, {
      failPoint: (op) => { if (op === "append:fsync:dispatch_intent") throw new Error("EIO: simulated fsync failure"); },
    });
    j.open();
    mkMission(j, "m1");
    assert.throws(() => {
      j.dispatchIntent({ missionId: "m1", dispatchKey: "k", turn: 1, toolName: "t", argsHash: "a", effectClass: "non_idempotent", verificationLevel: "explicit" });
      executed = true; // caller MUST NOT reach here
    }, JournalWriteError);
    assert.equal(executed, false, "dispatcher aborted after persistence failure");
    // no intent line ever hit the disk
    const lines = journalLines(dir);
    assert.equal(lines.filter((l) => l.kind === "dispatch_intent").length, 0);
    j.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- DMR-12: real process crash after applied effect -> stale-lock recovery ------
test("DMR-12: hard-killed process journal is recovered by the next writer", () => {
  const dir = tmp();
  try {
    const script = join(dir, "crash-child.ts");
    writeFileSync(script, [
      `import { MissionJournal } from ${JSON.stringify(MODULE_PATH)};`,
      `const j = new MissionJournal(${JSON.stringify(dir)});`,
      `j.open();`,
      `j.openMission({ missionId: "m1", sessionId: "s", principalId: "p", runId: "r", deadlineAt: 9e15, contextHash: "h" });`,
      `j.dispatchIntent({ missionId: "m1", dispatchKey: "k1", turn: 1, toolName: "t", argsHash: "a", effectClass: "non_idempotent", verificationLevel: "explicit" });`,
      `j.dispatchSettled({ missionId: "m1", dispatchKey: "k1", transportOutcome: "error", verificationLevel: "explicit" });`,
      `process.kill(process.pid, "SIGKILL");`,
    ].join("\n"));
    const child = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", script], { timeout: 30_000 });
    assert.notEqual(child.status, 0, "child must be SIGKILLed");
    // stale lock from the dead pid must be recovered; fold shows the durable intent
    const j2 = openJournal(dir);
    assert.equal(j2.state("m1")!.status, "UNRESOLVED");
    const d = j2.state("m1")!.dispatches.get("k1")!;
    assert.equal(d.transportSettled, true);
    assert.equal(d.transportOutcome, "error");
    assert.equal(d.effectSettled, false, "transport error never implies effect settlement (B-N02)");
    j2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- DMR-13: meaningful checkpoint resume ----------------------------------------
test("DMR-13: checkpoint content (goalRef, progress) survives restart", () => {
  const dir = tmp();
  try {
    const j = openJournal(dir);
    mkMission(j, "m1");
    j.checkpoint({
      missionId: "m1",
      goalRef: { sessionId: "sess-42", turnCount: 7 },
      progress: { turnsCompleted: 3, lastObservedAt: 999 },
      budgets: { stepsConsumed: 1, toolCallsConsumed: 2, elapsedBudgetMs: 0, stagnationEpisodes: 0 },
      remainingWork: { pendingIntents: [], openDirectives: 1 },
      deadlineAt: Number.MAX_SAFE_INTEGER,
    });
    j.close();
    const j2 = openJournal(dir);
    const cp = j2.state("m1")!.lastCheckpoint!;
    assert.equal(cp.goalRef.sessionId, "sess-42");
    assert.equal(cp.goalRef.turnCount, 7);
    assert.equal(cp.progress.turnsCompleted, 3);
    j2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- DMR-14: budget preservation across restart (B-N05, P0) ----------------------
test("DMR-14: consumed budget persists with the intent and is never reset by resume", () => {
  const dir = tmp();
  try {
    const j = openJournal(dir);
    mkMission(j, "m1");
    j.dispatchIntent({ missionId: "m1", dispatchKey: "k1", turn: 1, toolName: "t", argsHash: "a", effectClass: "idempotent", verificationLevel: "explicit", consumedDelta: { steps: 2, toolCalls: 1 } });
    j.dispatchSettled({ missionId: "m1", dispatchKey: "k1", transportOutcome: "ok", verificationLevel: "explicit" });
    j.effectSettled({ missionId: "m1", dispatchKey: "k1", effectState: "applied", verifiedBy: "v" });
    j.close(); // crash AFTER consuming budget
    const j2 = openJournal(dir);
    const s = j2.state("m1")!;
    assert.deepEqual(s.consumedDelta, { steps: 2, toolCalls: 1 });
    j2.resume({ missionId: "m1" });
    assert.deepEqual(j2.state("m1")!.consumedDelta, { steps: 2, toolCalls: 1 }, "resume must not increase or reset budget");
    // a further intent can ADD consumption, never subtract
    j2.dispatchIntent({ missionId: "m1", dispatchKey: "k2", turn: 2, toolName: "t", argsHash: "a", effectClass: "idempotent", verificationLevel: "explicit", consumedDelta: { steps: 1, toolCalls: 0 } });
    assert.deepEqual(j2.state("m1")!.consumedDelta, { steps: 3, toolCalls: 1 });
    j2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- DMR-15: concurrent writers -> exactly one owner; inspection is read-only -----
test("DMR-15: second concurrent writer gets LockHeldError; inspect never mutates", () => {
  const dir = tmp();
  try {
    const j1 = openJournal(dir);
    mkMission(j1, "m1");
    j1.dispatchIntent({ missionId: "m1", dispatchKey: "k", turn: 1, toolName: "t", argsHash: "a", effectClass: "idempotent", verificationLevel: "explicit" });
    assert.throws(() => openJournal(dir), LockHeldError);
    const journalPath = join(dir, "missions", "journal.jsonl");
    const before = readFileSync(journalPath, "utf8");
    const insp = MissionJournal.inspect(dir); // read-only secondary process
    assert.equal(insp.missions.get("m1")!.status, "UNRESOLVED");
    assert.equal(readFileSync(journalPath, "utf8"), before, "inspect must not touch the journal");
    assert.ok(!existsSync(join(dir, "missions", "journal.lock.tmp")));
    j1.close();
    // after owner close, a new writer can take ownership
    const j3 = openJournal(dir);
    assert.equal(j3.state("m1")!.status, "UNRESOLVED");
    j3.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- DMR-16: unauthorized resume is denied ---------------------------------------
test("DMR-16: resume without authority re-acquisition is denied and closed", () => {
  const dir = tmp();
  try {
    const j = openJournal(dir);
    mkMission(j, "m1", Number.MAX_SAFE_INTEGER);
    j.close();
    const j2 = new MissionJournal(dir, { authorityFor: (mid) => mid !== "m1" }); // cross-principal: denied
    j2.open();
    assert.throws(() => j2.resume({ missionId: "m1" }), AuthorityDeniedError);
    assert.equal(j2.state("m1")!.status, "CLOSED");
    assert.equal(j2.state("m1")!.terminalReason, "authority_lost");
    j2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- DMR-17: invalid checkpoint fails closed --------------------------------------
test("DMR-17: unsupported checkpoint version fails closed on write and on fold", () => {
  const dir = tmp();
  try {
    const j = openJournal(dir);
    mkMission(j, "m1");
    assert.throws(
      () => j.checkpoint({
        missionId: "m1", version: 2,
        goalRef: { sessionId: "s", turnCount: 1 }, progress: { turnsCompleted: 0, lastObservedAt: 0 },
        budgets: { stepsConsumed: 0, toolCallsConsumed: 0, elapsedBudgetMs: 0, stagnationEpisodes: 0 },
        remainingWork: { pendingIntents: [], openDirectives: 0 }, deadlineAt: 9e15,
      }),
      CheckpointTooNewError,
    );
    j.close();
    // smuggle a v2 checkpoint line into the file: fold must fail closed
    appendFileSync(join(dir, "missions", "journal.jsonl"),
      JSON.stringify({ v: 1, seq: 1, ts: 1, kind: "checkpoint", missionId: "m1", payload: { version: 2, goalRef: { sessionId: "s", turnCount: 1 }, progress: { turnsCompleted: 0, lastObservedAt: 0 }, budgets: { stepsConsumed: 0, toolCallsConsumed: 0, elapsedBudgetMs: 0, stagnationEpisodes: 0 }, remainingWork: { pendingIntents: [], openDirectives: 0 }, deadlineAt: 9e15 } }) + "\n");
    assert.throws(() => openJournal(dir), JournalCorruptionError);
    const insp = MissionJournal.inspect(dir);
    assert.ok(insp.inconsistent.length > 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});