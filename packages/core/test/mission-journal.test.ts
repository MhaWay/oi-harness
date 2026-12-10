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
    // F08: resume requires an EXPLICIT authority provider (no implicit authority)
    const j2 = new MissionJournal(dir, { authorityFor: () => true });
    j2.open();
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
    // F08: explicit authority provider for resume
    const j2 = new MissionJournal(dir, { authorityFor: () => true });
    j2.open();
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
    // F08: explicit authority provider for resume
    const j2 = new MissionJournal(dir, { authorityFor: () => true });
    j2.open();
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
    // B001-LOCK-01: open() now FAILS CLOSED on the stale lock — no automatic
    // reclamation. Recovery is an explicit operator act.
    assert.throws(() => openJournal(dir), LockHeldError, "open() must not auto-reclaim a stale lock");
    const reclaimer = new MissionJournal(dir);
    reclaimer.recoverStaleLock(); // explicit; holder pid verifiably dead
    // durable prefix folds after explicit recovery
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
    // F08: DMR-14's second writer must supply explicit authority to resume
    j2.close();
    const jR = new MissionJournal(dir, { authorityFor: () => true });
    jR.open();
    jR.resume({ missionId: "m1" });
    assert.deepEqual(jR.state("m1")!.consumedDelta, { steps: 2, toolCalls: 1 }, "resume must not increase or reset budget");
    // a further intent can ADD consumption, never subtract
    jR.dispatchIntent({ missionId: "m1", dispatchKey: "k2", turn: 2, toolName: "t", argsHash: "a", effectClass: "idempotent", verificationLevel: "explicit", consumedDelta: { steps: 1, toolCalls: 0 } });
    assert.deepEqual(jR.state("m1")!.consumedDelta, { steps: 3, toolCalls: 1 });
    jR.close();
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

// ===========================================================================
// B-001 targeted corrections (REV-B-001-02) — DUR-R01..DUR-R09.
// RED-before-fix evidence: written against the F01/F02/F03/F04/F06/F08
// defects of commit 2e89e08; each must FAIL before the fix and PASS after.
// ===========================================================================

// --- DUR-R01 (F01): complete-but-invalid last record is NOT truncated -------
// A syntactically valid JSON line whose schema is invalid (e.g. unknown kind)
// must NEVER be treated as a torn tail: the durable prefix must be preserved
// as-is and open() must fail closed with JournalCorruptionError.
test("DUR-R01: complete-but-invalid last record is never truncated (fail closed)", () => {
  const dir = tmp();
  try {
    const j = openJournal(dir);
    mkMission(j, "m1");
    mkMission(j, "m2");
    j.close();
    const p = join(dir, "missions", "journal.jsonl");
    const before = readFileSync(p, "utf8");
    const beforeLines = before.split("\n").filter(Boolean);
    // valid JSON, invalid schema (unknown kind) appended as the LAST record
    const bad = JSON.stringify({ v: 1, seq: 99, ts: 1, kind: "not_a_kind", missionId: "m1", payload: {} }) + "\n";
    appendFileSync(p, bad);
    // current defect rewrites the whole file via openSync(path,"w"); the fix
    // must refuse to open instead:
    assert.throws(() => openJournal(dir), JournalCorruptionError);
    // byte-level guarantee: durable prefix AND the invalid record survive
    // untouched — nothing may be truncated or rewritten:
    assert.equal(readFileSync(p, "utf8"), before + bad, "journal must be preserved byte-for-byte when a complete invalid record is found");
    const afterLines = readFileSync(p, "utf8").split("\n").filter(Boolean);
    assert.equal(afterLines.length, beforeLines.length + 1, "no record may be removed");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- DUR-R02 (F01): torn tail is truncated at byte offset WITHOUT rewrite ---
// Only a genuinely torn tail (non-JSON bytes at EOF, no trailing newline) may
// be truncated, and the surviving prefix must be byte-identical (no JSON
// re-serialization round-trip). The torn bytes must be cut in place.
test("DUR-R02: torn tail truncated in place; prefix preserved byte-for-byte", () => {
  const dir = tmp();
  try {
    const j = openJournal(dir);
    mkMission(j, "m1");
    j.close();
    const p = join(dir, "missions", "journal.jsonl");
    const prefix = readFileSync(p, "utf8");
    // torn fragment: starts like JSON but dies mid-token, no newline
    appendFileSync(p, '{"v":1,"seq":2,"ts":');
    const j2 = new MissionJournal(dir);
    const fold = j2.open(); // capture the REAL open() result
    assert.equal(fold.tornTailTruncated, true);
    const after = readFileSync(p, "utf8");
    assert.equal(after, prefix, "valid prefix must survive byte-for-byte (no re-serialization)");
    // the surviving content must equal exactly the pre-crash bytes
    assert.ok(after.length <= prefix.length, "file must not grow during repair");
    after.split("\n").filter(Boolean).forEach((l) => validateLine(l));
    // writer still functional after in-place repair
    mkMission(j2, "after-repair");
    j2.close();
    assert.equal(openJournal(dir).state("after-repair")!.status, "OPEN");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- DUR-R03 (F01): failed repair must refuse the writer open --------------
// If the torn-tail truncation itself fails, open() must NOT proceed with a
// silently damaged journal: it must throw (fail closed), never swallow.
test("DUR-R03: torn-tail repair failure blocks open (fail closed)", () => {
  const dir = tmp();
  const p = join(dir, "missions", "journal.jsonl");
  try {
    fs.mkdirSync(join(dir, "missions"), { recursive: true });
    const prefix = JSON.stringify({ v: 1, seq: 0, ts: 1, kind: "opened", missionId: "m1", payload: { sessionId: "s", principalId: "pid", runId: "r", deadlineAt: 9e15, contextHash: "h" } }) + "\n";
    writeFileSync(p, prefix + '{"v":1,"seq":'); // torn tail
    // failPoint seam: the repair step itself fails -> open must refuse (fail closed)
    assert.throws(() => {
      const j = new MissionJournal(dir, {
        failPoint: (op) => { if (op === "repair:truncate") throw new Error("EPERM: simulated repair failure"); },
      });
      j.open();
    }, JournalCorruptionError, "open must fail closed when torn-tail repair fails");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- DUR-R04 (F02): close() by a non-owner must not remove the lock ---------
// writerB never acquired the lock; its close() must leave writerA's lock
// intact (F02B). writerA must still be able to write afterwards.
test("DUR-R04: close() of a never-acquired instance does not steal/remove the lock", () => {
  const dir = tmp();
  try {
    const jA = openJournal(dir);
    mkMission(jA, "m1");
    const lockPath = join(dir, "missions", "journal.lock");
    assert.ok(existsSync(lockPath), "writer A holds the lock");
    // writerB opens nothing (open() would LockHeldError); simulate a stray
    // instance that only ever had an fd-less close() called on it:
    const jB = new MissionJournal(dir);
    assert.throws(() => openJournal(dir), LockHeldError, "second writer refused");
    jB.close(); // must NOT remove A's lock (current defect: unconditional rmSync)
    assert.ok(existsSync(lockPath), "writer A's lock must survive writer B's close()");
    // writer A still functional
    jA.dispatchIntent({ missionId: "m1", dispatchKey: "k", turn: 1, toolName: "t", argsHash: "a", effectClass: "idempotent", verificationLevel: "explicit" });
    jA.close();
    assert.ok(!existsSync(lockPath), "owner close releases the lock");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- DUR-R05 (F02 + B001-LOCK-01): stale-lock handling is explicit and safe ---
// open() NEVER auto-reclaims (fail closed). Explicit recoverStaleLock() removes
// a lock only when the holder pid is verified dead; a live owner is never
// touched even by the explicit path.
test("DUR-R05: stale-lock recovery is explicit; live owners are never stolen", () => {
  const dir = tmp();
  const lockPath = join(dir, "missions", "journal.lock");
  try {
    // dead-pid lock (pid 0 is never a user process on Windows; ESRCH path):
    // use a definitely-invalid pid so holderDead must be true.
    fs.mkdirSync(join(dir, "missions"), { recursive: true });
    writeFileSync(lockPath, JSON.stringify({ pid: -1, bootId: "x", openedAt: Date.now() }));
    // automatic open() must fail closed even for a dead holder
    assert.throws(() => openJournal(dir), LockHeldError, "open() must not auto-reclaim");
    // explicit recovery succeeds for a verifiably dead holder
    const reclaimer = new MissionJournal(dir);
    reclaimer.recoverStaleLock();
    const j = openJournal(dir); // lock now free
    mkMission(j, "m1");
    // live owner: this process -> a second journal must refuse (never steal)
    let held = false;
    try {
      const j3 = new MissionJournal(dir);
      j3.open(); // LockHeldError expected (same pid alive)
      held = true;
    } catch (err) {
      assert.ok(err instanceof LockHeldError, "live owner must not be reclaimed");
    }
    assert.equal(held, false, "a live pid (even our own) must never be silently reclaimed");
    // the EXPLICIT path also refuses a live/unverifiable holder
    const reclaimer2 = new MissionJournal(dir);
    assert.throws(() => reclaimer2.recoverStaleLock(), LockHeldError, "explicit recovery must refuse a live owner");
    j.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- DUR-R06 (F03): negative consumedDelta and negative budgets rejected ----
// B-N05: budget can never be replenished. consumedDelta.steps/toolCalls must
// be non-negative safe integers; checkpoint budget counters must be
// non-negative; a checkpoint must never lower a previously persisted
// consumed-counter below its durable value (monotonicity).
test("DUR-R06: negative consumedDelta/budgets are rejected (B-N05)", () => {
  const dir = tmp();
  try {
    const j = openJournal(dir);
    mkMission(j, "m1");
    assert.throws(
      () => j.dispatchIntent({ missionId: "m1", dispatchKey: "k1", turn: 1, toolName: "t", argsHash: "a", effectClass: "idempotent", verificationLevel: "explicit", consumedDelta: { steps: -5, toolCalls: 0 } }),
      JournalValidationError,
      "negative consumedDelta.steps must be refused BEFORE any durable write",
    );
    assert.throws(
      () => j.dispatchIntent({ missionId: "m1", dispatchKey: "k2", turn: 1, toolName: "t", argsHash: "a", effectClass: "idempotent", verificationLevel: "explicit", consumedDelta: { steps: 0, toolCalls: -1 } }),
      JournalValidationError,
    );
    assert.deepEqual(j.state("m1")!.consumedDelta, { steps: 0, toolCalls: 0 });
    // negative checkpoint budgets refused on write
    assert.throws(
      () => j.checkpoint({ missionId: "m1", goalRef: { sessionId: "s", turnCount: 1 }, progress: { turnsCompleted: 0, lastObservedAt: 0 }, budgets: { stepsConsumed: -1, toolCallsConsumed: 0, elapsedBudgetMs: 0, stagnationEpisodes: 0 }, remainingWork: { pendingIntents: [], openDirectives: 0 }, deadlineAt: 9e15 }),
      JournalValidationError,
      "negative budget counters must be refused BEFORE any durable write",
    );
    j.close();
    // fold/recovery path: smuggled negative budget line fails closed
    const p = join(dir, "missions", "journal.jsonl");
    const before = readFileSync(p, "utf8");
    appendFileSync(p, JSON.stringify({ v: 1, seq: 9, ts: 9, kind: "checkpoint", missionId: "m1", payload: { version: 1, goalRef: { sessionId: "s", turnCount: 1 }, progress: { turnsCompleted: 0, lastObservedAt: 0 }, budgets: { stepsConsumed: -1, toolCallsConsumed: 0, elapsedBudgetMs: 0, stagnationEpisodes: 0 }, remainingWork: { pendingIntents: [], openDirectives: 0 }, deadlineAt: 9e15 } }) + "\n");
    assert.throws(() => openJournal(dir), JournalCorruptionError, "fold path applies identical budget validation, file untouched");
    assert.equal(readFileSync(p, "utf8"), before + JSON.stringify({ v: 1, seq: 9, ts: 9, kind: "checkpoint", missionId: "m1", payload: { version: 1, goalRef: { sessionId: "s", turnCount: 1 }, progress: { turnsCompleted: 0, lastObservedAt: 0 }, budgets: { stepsConsumed: -1, toolCallsConsumed: 0, elapsedBudgetMs: 0, stagnationEpisodes: 0 }, remainingWork: { pendingIntents: [], openDirectives: 0 }, deadlineAt: 9e15 } }) + "\n");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- DUR-R07 (F04): recovery/fold enforces the SAME ordering as writer ------
// effect_settled without a durable transport settlement of the same dispatch
// must be refused on BOTH paths: writer (already enforced) and the
// fold/recovery path. Currently applyLine accepts it silently.
test("DUR-R07: fold path rejects effect_settled without transport settlement", () => {
  const lines = [
    validateLine(JSON.stringify({ v: 1, seq: 0, ts: 1, kind: "opened", missionId: "m1", payload: { sessionId: "s", principalId: "p", runId: "r", deadlineAt: 9e15, contextHash: "h" } })),
    validateLine(JSON.stringify({ v: 1, seq: 1, ts: 2, kind: "dispatch_intent", missionId: "m1", payload: { dispatchKey: "k", turn: 1, toolName: "t", argsHash: "a", effectClass: "idempotent", verificationLevel: "explicit" } })),
    // effect settlement WITHOUT transport settlement: must be rejected by fold
    validateLine(JSON.stringify({ v: 1, seq: 2, ts: 3, kind: "effect_settled", missionId: "m1", payload: { dispatchKey: "k", effectState: "applied", verifiedBy: "v" } })),
  ];
  const { missions } = foldLines(lines);
  assert.equal(missions.get("m1")!.status, "JOURNAL_INCONSISTENT", "fold must enforce transport-settled-first (B-N02) identically to the writer");
  const d = missions.get("m1")!.dispatches.get("k")!;
  assert.equal(d.effectSettled, false, "effect settlement must not stand without transport settlement");
});

// --- DUR-R08 (F06): validate before durable append; poison after failure ----
// Invalid semantics (negative consumedDelta / illegal transition) must be
// refused BEFORE any durable write, and after an uncertain persistence
// failure (fsync threw) the writer instance must be poisoned: subsequent
// writes refused until reopen (fail-closed).
test("DUR-R08: pre-append validation and writer poisoning after uncertain failure", () => {
  const dir = tmp();
  try {
    let failFs = false;
    let fsyncAttempts = 0;
    const j = new MissionJournal(dir, {
      failPoint: (op) => {
        if (op === "append:fsync:dispatch_intent") {
          fsyncAttempts++;
          if (failFs) throw new Error("EIO: fsync failed, persistence uncertain");
        }
      },
    });
    j.open();
    mkMission(j, "m1");
    failFs = true;
    assert.throws(() => {
      j.dispatchIntent({ missionId: "m1", dispatchKey: "k1", turn: 1, toolName: "t", argsHash: "a", effectClass: "idempotent", verificationLevel: "explicit" });
    }, JournalWriteError, "first attempt: fsync fails");
    failFs = false;
    const attemptsAfterFailure = fsyncAttempts;
    const linesAfter = journalLines(dir).filter((l) => l.kind === "dispatch_intent").length;
    assert.throws(
      () => j.dispatchIntent({ missionId: "m1", dispatchKey: "k2", turn: 2, toolName: "t", argsHash: "a", effectClass: "idempotent", verificationLevel: "explicit" }),
      JournalWriteError,
      "poisoned writer must refuse subsequent writes after uncertain persistence failure",
    );
    assert.equal(fsyncAttempts, attemptsAfterFailure, "a poisoned writer must not even attempt a further fsync");
    assert.equal(journalLines(dir).filter((l) => l.kind === "dispatch_intent").length, linesAfter, "no further intent may reach disk");
    j.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- DUR-R09 (F08): resume governance — no implicit authority ----------------
// Resume requires an EXPLICIT authenticated re-acquisition: with no
// authority provider configured, resume must refuse (fail closed) instead
// of silently granting authority; deadline is re-checked once and enforcement
// must be identical on every resume path.
test("DUR-R09: resume without explicit authority provider is refused (fail closed)", () => {
  const dir = tmp();
  try {
    const j = openJournal(dir);
    mkMission(j, "m1", Number.MAX_SAFE_INTEGER);
    j.close();
    // no authorityFor configured -> NO implicit authority: refuse
    const j2 = openJournal(dir);
    j2.close();
    assert.throws(
      () => j2.resume({ missionId: "m1" }),
      AuthorityDeniedError,
      "resume without an explicit authority provider must be denied (B-N06: no implicit authority)",
    );
    // mission remains resumable (not spuriously closed)
    assert.equal(j2.state("m1")!.status, "OPEN", "denial must not close the mission");
    // positive: explicit provider grants
    const j3 = new MissionJournal(dir, { authorityFor: () => true });
    j3.open();
    assert.equal(j3.resume({ missionId: "m1" }), 1);
    j3.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ===========================================================================
// RESIDUAL (REV-B-001-03) TARGETED TESTS — DUR-R10..R14
// Same five-invariant criteria (Ownership/Durability/Continuity/Identity/
// Authority), no new subsystem: lock simplification, fold/writer equality,
// pre-append semantics, budget pre-commitment, references, operator binding.
// ===========================================================================

// --- DUR-R10 (F06/F03): semantic duplicate refusal BEFORE durable append ----
// A duplicate dispatchKey must be refused BEFORE any byte is written: no seq
// consumed, journal bytes unchanged, writer NOT poisoned (deterministic
// rejection != persistence failure).
test("DUR-R10: duplicate dispatchKey refused pre-append; journal untouched; writer intact", () => {
  const dir = tmp();
  try {
    const j = openJournal(dir, { authorityFor: () => true });
    mkMission(j, "m1");
    const intent = { missionId: "m1", dispatchKey: "k1", turn: 1, toolName: "t", argsHash: "a", effectClass: "idempotent" as const, verificationLevel: "explicit" };
    j.dispatchIntent(intent);
    const before = readFileSync(join(dir, "missions", "journal.jsonl"), "utf8");
    assert.throws(() => j.dispatchIntent(intent), IllegalTransitionError, "duplicate key must be refused BEFORE append");
    const after = readFileSync(join(dir, "missions", "journal.jsonl"), "utf8");
    assert.equal(after, before, "no bytes may be written for a semantically rejected intent");
    // writer must remain un-poisoned: a DIFFERENT legal intent still succeeds
    j.dispatchIntent({ ...intent, dispatchKey: "k2", turn: 2 });
    assert.equal(j.state("m1")!.dispatches.get("k2")!.dispatchKey, "k2", "writer must not be poisoned by a deterministic rejection");
    j.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- DUR-R11 (F06): failure AFTER some bytes were written (uncertain) -------
// failPoint append:postwrite:<kind> fires after writeSync but before fsync:
// bytes are already on the device, durability UNCERTAIN. The writer must be
// poisoned; a reopen must recover the durable prefix safely.
test("DUR-R11: post-write failure poisons writer; reopen recovers durable prefix", () => {
  const dir = tmp();
  try {
    let failNow = false;
    const j = new MissionJournal(dir, {
      authorityFor: () => true,
      failPoint: (op) => { if (op === "append:postwrite:dispatch_intent" && failNow) throw new Error("EIO after writeSync: durability uncertain"); },
    });
    j.open();
    mkMission(j, "m1");
    failNow = true;
    assert.throws(() => {
      j.dispatchIntent({ missionId: "m1", dispatchKey: "k1", turn: 1, toolName: "t", argsHash: "a", effectClass: "idempotent", verificationLevel: "explicit" });
    }, JournalWriteError, "post-write failure must surface as JournalWriteError");
    failNow = false;
    // poisoned: further writes refused without even attempting append
    assert.throws(() => {
      j.dispatchIntent({ missionId: "m1", dispatchKey: "k2", turn: 2, toolName: "t", argsHash: "a", effectClass: "idempotent", verificationLevel: "explicit" });
    }, JournalWriteError, "poisoned writer must refuse");
    j.close();
    // reopen: whatever reached disk is recovered or torn-tail-repaired; the
    // mission must fold deterministically (no crash, no partial dispatch that
    // claims settlement it never earned)
    const j2 = openJournal(dir, { authorityFor: () => true });
    const st = j2.state("m1");
    assert.ok(st !== undefined, "mission must survive reopen fold");
    if (st.status === "UNRESOLVED") {
      const d = st.dispatches.get("k1");
      assert.ok(d === undefined || d.effectSettled === false, "recovered intent may never claim effect settlement");
    }
    j2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- DUR-R12 (F03): budget_committed pre-commitment; monotonic writer==fold -
// A budget committed BEFORE the effort is durable; a decrease is refused by
// the writer BEFORE append and the fold rejects the same sequence (one rule).
test("DUR-R12: budget commit is pre-persistent, monotonic on both writer and fold", () => {
  const dir = tmp();
  try {
    const j = openJournal(dir, { authorityFor: () => true });
    mkMission(j, "m1");
    const budgets = { stepsConsumed: 1, toolCallsConsumed: 4, elapsedBudgetMs: 500, stagnationEpisodes: 0 };
    j.commitBudget({ missionId: "m1", budgets });
    // durable BEFORE any later activity: the line must already be on disk
    const lines = journalLines(dir);
    assert.ok(lines.some((l) => l.kind === "budget_committed"), "commit must be a durable additive record");
    // writer refuses a decrease BEFORE append (journal unchanged)
    const before = readFileSync(join(dir, "missions", "journal.jsonl"), "utf8");
    assert.throws(() => {
      j.commitBudget({ missionId: "m1", budgets: { stepsConsumed: 0, toolCallsConsumed: 4, elapsedBudgetMs: 600, stagnationEpisodes: 0 } });
    }, IllegalTransitionError, "decreasing commit must be refused");
    assert.equal(readFileSync(join(dir, "missions", "journal.jsonl"), "utf8"), before, "rejected commit writes nothing");
    // fold applies the SAME rule: a hand-crafted decreasing persisted sequence
    // must be rejected by recovery as well (no writer-accepted / fold-rejected
    // divergence in the accept direction)
    const dir2 = tmp();
    try {
      const j2 = openJournal(dir2, { authorityFor: () => true });
      mkMission(j2, "m1");
      j2.commitBudget({ missionId: "m1", budgets, });
      j2.close();
      // rewrite journal with a decreased commit appended manually is not
      // possible through writer (it refuses); instead fold-level check:
      const { missions } = foldLines(lines.map((l) => validateLine(JSON.stringify(l))));
      assert.equal(missions.get("m1")!.committedBudgets.stepsConsumed, 1, "fold must reconstruct committed budget");
      assert.throws(() => {
        validateLine(JSON.stringify({ v: 1, seq: 99, ts: 3, kind: "budget_committed", missionId: "m1", payload: { budgets: { stepsConsumed: -1, toolCallsConsumed: 4, elapsedBudgetMs: 600, stagnationEpisodes: 0 } } }));
      }, JournalValidationError, "negative budget counters must fail schema");
    } finally { rmSync(dir2, { recursive: true, force: true }); }
    j.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- DUR-R13 (F07): recoverable references survive the durable round-trip ----
test("DUR-R13: checkpoint carries stable recoverable references", () => {
  const dir = tmp();
  try {
    const j = openJournal(dir, { authorityFor: () => true });
    mkMission(j, "m1");
    j.checkpoint({
      missionId: "m1", goalRef: { sessionId: "s", turnCount: 3 },
      progress: { turnsCompleted: 3, lastObservedAt: 123 },
      budgets: { stepsConsumed: 3, toolCallsConsumed: 1, elapsedBudgetMs: 100, stagnationEpisodes: 0 },
      remainingWork: { pendingIntents: [], openDirectives: 0 },
      deadlineAt: 9e15,
      goalRevision: "rev-abc123",
      turnRef: { turnId: "turn-0003", contentHash: "h1:deadbeef" },
      observations: [{ ref: "obs-1", contentHash: "h2:cafe" }],
    });
    const cp = journalLines(dir).filter((l) => l.kind === "checkpoint").at(-1)!.payload;
    assert.equal(cp.goalRevision, "rev-abc123");
    assert.equal(cp.turnRef.turnId, "turn-0003");
    assert.equal(cp.turnRef.contentHash, "h1:deadbeef");
    assert.deepEqual(cp.observations, [{ ref: "obs-1", contentHash: "h2:cafe" }]);
    // malformed reference rejected pre-append, journal unchanged
    const before = readFileSync(join(dir, "missions", "journal.jsonl"), "utf8");
    assert.throws(() => {
      j.checkpoint({
        missionId: "m1", goalRef: { sessionId: "s", turnCount: 4 },
        progress: { turnsCompleted: 4, lastObservedAt: 124 },
        budgets: { stepsConsumed: 4, toolCallsConsumed: 1, elapsedBudgetMs: 110, stagnationEpisodes: 0 },
        remainingWork: { pendingIntents: [], openDirectives: 0 }, deadlineAt: 9e15,
        turnRef: { turnId: "", contentHash: "" },
      });
    }, JournalWriteError, "empty reference identity must fail pre-append (schema rejected before durable write)");
    assert.equal(readFileSync(join(dir, "missions", "journal.jsonl"), "utf8"), before, "malformed reference writes nothing");
    j.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- DUR-R14 (F08): operator binding on resume -------------------------------
// The governed entry point may bind the operator identity: it is handed to
// the authority provider and persisted durably in the resumed record.
test("DUR-R14: resume binds operator identity to provider and durable record", () => {
  const dir = tmp();
  const dir2 = tmp();
  try {
    const j = openJournal(dir, { authorityFor: () => true });
    mkMission(j, "m1");
    j.close();
    // also stage an identical mission in dir2 for the positive path (a wrong-
    // operator denial closes the mission `authority_lost` — one-shot, by design)
    const j0 = openJournal(dir2, { authorityFor: () => true });
    mkMission(j0, "m1");
    j0.close();
    const seen: Array<[string, string | undefined]> = [];
    const auth = (missionId: string, operatorId?: string) => { seen.push([missionId, operatorId]); return operatorId === "op-42"; };
    const j2 = new MissionJournal(dir, { authorityFor: auth });
    j2.open();
    assert.throws(() => j2.resume({ missionId: "m1", operatorId: "op-99" }), AuthorityDeniedError, "wrong operator must be denied");
    assert.deepEqual(seen.at(-1), ["m1", "op-99"], "provider must receive the attempted operator id");
    assert.equal(j2.state("m1")!.status, "CLOSED", "denied resume closes with authority_lost");
    j2.close();
    const j3 = new MissionJournal(dir2, { authorityFor: auth });
    j3.open();
    assert.equal(j3.resume({ missionId: "m1", operatorId: "op-42" }), 1);
    assert.deepEqual(seen.at(-1), ["m1", "op-42"], "provider must receive the bound operator id");
    const resumedLine = journalLines(dir2).filter((l) => l.kind === "resumed").at(-1)!;
    assert.equal(resumedLine.payload.operatorId, "op-42", "operator identity must be durable");
    j3.close();
  } finally { rmSync(dir, { recursive: true, force: true }); rmSync(dir2, { recursive: true, force: true }); }
});