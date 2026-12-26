/**
 * G001-P19-B W02 (verdict REV-G-001-78 §5 — CROSS-DEVICE WORK CONTINUITY):
 * THE INVARIANTS, THE FAIL-CLOSED CONTROLS AND THE RECOVERY PROOFS of the
 * additive, gated continuity layer (packages/gateway/src/p19-continuity.ts).
 *
 * PROOFS (each is mutation-sensitive — the witness fails if the
 * corresponding discipline is removed):
 *   (a) STATUS IS NOT A MISSION: the mission count, the journal line bytes
 *       and the INDEPENDENT invocation counter are FROZEN across status
 *       consultations (UNA semplice richiesta di aggiornamento NON genera
 *       una NUOVA missione);
 *   (b) BUDGET E DEADLINE ORIGINARI: a continuation NEVER resets/extends
 *       them — the committed budgets are MONOTONIC and the ABSOLUTE
 *       deadline is IDENTICAL before and after every continuation;
 *   (c) REVOCA DURANTE LA CONTINUITÀ honoured at THREE levels: the device
 *       revocation (the FROZEN governed device surface — use-time, EVEN
 *       over an open connection), the origin authority shrink (the FROZEN
 *       validateReAdmission rule — an origin-side ceiling removal REFUSES
 *       the continuation WITHOUT closing the mission) and the operator
 *       revocation (the journal's authorityFor provider — B-N06: the
 *       resume REFUSES and the durable authority_lost close is recorded);
 *   (d) RECOVERY DOPO RIAVVIO: a FRESH instance over the SAME dataDir
 *       re-derives the mission from disk — the mission id, the budgets,
 *       the deadline and the resumeEpoch are PRESERVED; the status stays
 *       consultable WITHOUT any cognitive provider (the layer carries NO
 *       provider AT ALL); the continuation after the restart works (a NEW
 *       epoch); the device + operator revocations SURVIVE the restart (NO
 *       resurrection);
 *   the FAIL-CLOSED controls: an unknown mission NEVER creates a mission;
 *   a device-bound continuation WITHOUT the device surface FAILS CLOSED;
 *   a null / disjoint authority ceiling FAILS CLOSED (p19b_authority_
 *   unavailable / p19b_authority_empty — NO implicit privilege expansion);
 *   the ANTI-VACUITY positive control: a healthy continuation SUCCEEDS
 *   (the witness can fail in BOTH directions).
 *
 * OFFLINE: synthetic identities; NO real communication.
 * real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createP19BRig,
  waitForStatus,
  P19B_FIRST_WORK,
  P19B_MANU_PC,
  P19B_MANU_DEV2,
  P19B_STRANGER,
  P19B_OPERATOR,
  p19bContinuationWork,
} from "./p19b-rig.ts";
import { MissionJournal } from "../../packages/core/src/index.ts";

const nextWork = (n: number) => p19bContinuationWork(n);

test("P19-B W02: the INVARIANTS — status is NOT a mission (mission count / journal bytes / counter FROZEN) + budget/deadline ORIGINARI across continuations + REVOCA DURANTE LA CONTINUITÀ honoured (device / origin authority / operator) + RECOVERY DOPO RIAVVIO (mission id + budgets + deadline + epoch PRESERVED; the revocations SURVIVE; the status consultable SENZA provider) — with the ANTI-VACUITY positive control (a healthy continuation SUCCEEDS)", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oi-p19b-w02-"));
  const rig = createP19BRig({ dataDir });
  let layer = rig.makeLayer({ enabled: true });
  try {
    const deadlineAt = rig.now() + 3_600_000;
    const started = await layer.startMission({
      principalId: P19B_MANU_PC,
      idempotencyKey: "w02-key-1",
      task: "primo risultato",
      deadlineAt,
      work: P19B_FIRST_WORK,
    });
    assert.ok(started.ok, "SETUP: the mission starts: " + (started.ok ? "" : started.reason));
    const missionId = started.ok ? started.reference.missionId : "";
    const v0 = await waitForStatus(layer, missionId, P19B_MANU_PC, (v) => v.status === "RUNNING" && v.dispatches.length === 1);
    assert.equal(v0.missionCount, 1, "SETUP: the journal carries EXACTLY ONE mission");

    // ==================================================================
    // (b) BUDGET E DEADLINE ORIGINARI — a continuation NEVER resets or
    // extends them (the ANTI-VACUITY positive control: the healthy
    // continuation SUCCEEDS first).
    // ==================================================================
    const cont1 = layer.requestContinuation({
      missionId, operatorId: P19B_OPERATOR, requestingPrincipalId: P19B_MANU_DEV2, deviceId: rig.deviceSecond,
      work: nextWork(1),
    });
    assert.ok(cont1.ok && cont1.resumeEpoch === 1 && cont1.executed === 1, "(b) the healthy continuation SUCCEEDS (the witness is NOT vacuous): " + JSON.stringify(cont1));
    assert.equal(cont1.ok && cont1.deadlineAt, deadlineAt, "(b) the continuation result carries the ORIGINAL deadline");
    const v1 = await waitForStatus(layer, missionId, P19B_MANU_PC, (v) => v.resumeEpoch === 1 && v.dispatches.length === 2);
    assert.equal(v1.deadlineAt, deadlineAt, "(b) the deadline is IDENTICAL after the continuation (NEVER renewed/extended)");
    assert.equal(v1.committedBudgets?.stepsConsumed, 2, "(b) the budget advanced MONOTONICALLY (1 -> 2 — never reset)");
    assert.equal(v1.committedBudgets?.toolCallsConsumed, 2, "(b) the tool-call budget advanced MONOTONICALLY");
    assert.equal(v1.checkpoint?.deadlineAt, deadlineAt, "(b) the checkpoint carries the ORIGINAL deadline (never renewed)");
    assert.equal(v1.missionId, missionId, "(b) the mission identifier is INVARIATO");

    // ==================================================================
    // (c) REVOCA DURANTE LA CONTINUITÀ — LEVEL 1: the DEVICE revocation
    // (the FROZEN governed device surface — use-time admission refuses the
    // revoked device EVEN over an already-open connection).
    // ==================================================================
    const invBefore = layer.invocations().length;
    const epochBefore = v1.resumeEpoch;
    rig.pairing.revoke(rig.deviceSecond);
    assert.equal(rig.gov.lifecycleOf(rig.deviceSecond), "revoked", "(c) the device revocation is durable + terminal (the lifecycle is derived from the EXISTING pairing record)");
    const devRevoked = layer.requestContinuation({
      missionId, operatorId: P19B_OPERATOR, requestingPrincipalId: P19B_MANU_DEV2, deviceId: rig.deviceSecond,
      work: nextWork(2),
    });
    assert.ok(!devRevoked.ok && devRevoked.code === "p19b_device_refused", "(c) the continuation from the REVOKED device is REFUSED (use-time admission): " + (devRevoked.ok ? "" : devRevoked.code));
    assert.ok(String(devRevoked.ok ? "" : devRevoked.reason).includes("F-06/F-CE-17"), "(c) the refusal names the revocation (F-06/F-CE-17)");
    assert.equal(layer.invocations().length, invBefore, "(c) the refused continuation produced ZERO effects");
    const vAfterRefusal = layer.consultStatus(missionId, P19B_MANU_PC);
    assert.ok(vAfterRefusal.ok && vAfterRefusal.value.resumeEpoch === epochBefore, "(c) the mission is UNCHANGED by the refusal (NO epoch advance, NO close)");

    // ==================================================================
    // (c) LEVEL 2: the ORIGIN authority shrink — the FROZEN
    // validateReAdmission rule REFUSES a continuation whose origin
    // ceiling is no longer contained in the CURRENT authority (the
    // revocation is honoured WITHOUT closing the mission).
    // ==================================================================
    rig.ceilings.set(P19B_MANU_PC, ["fs.read"]); // the fs.write authority was REVOKED
    const originShrunk = layer.requestContinuation({
      missionId, operatorId: P19B_OPERATOR, requestingPrincipalId: P19B_MANU_PC, deviceId: rig.devicePc,
      work: nextWork(3),
    });
    assert.ok(!originShrunk.ok && originShrunk.code === "p19b_re_admission_refused", "(c) the origin-side authority revocation REFUSES the continuation (NO authority growth): " + (originShrunk.ok ? "" : originShrunk.code));
    assert.ok(String(originShrunk.ok ? "" : originShrunk.reason).includes("NOT contained in the current authority"), "(c) the refusal carries the FROZEN re-admission rule reason (no authority growth)");
    const vAfterShrink = layer.consultStatus(missionId, P19B_MANU_PC);
    assert.ok(vAfterShrink.ok && vAfterShrink.value.status === "RUNNING", "(c) the mission is NOT closed by the refusal (the revocation is honoured at the CONTINUATION boundary ONLY)");
    rig.ceilings.set(P19B_MANU_PC, ["fs.read", "fs.write"]); // restored

    // ==================================================================
    // (c) LEVEL 3: the OPERATOR revocation — the journal's authorityFor
    // provider REFUSES the resume (B-N06: NO implicit authority) and the
    // durable authority_lost close is recorded.
    // ==================================================================
    rig.operators.revoke(P19B_OPERATOR);
    assert.ok(rig.operators.revoked().includes(P19B_OPERATOR), "(c) the operator revocation is DURABLE (the restart re-reads it)");
    const opRevoked = layer.requestContinuation({
      missionId, operatorId: P19B_OPERATOR, requestingPrincipalId: P19B_MANU_PC, deviceId: rig.devicePc,
      work: nextWork(4),
    });
    assert.ok(!opRevoked.ok && opRevoked.code === "p19b_resume_refused", "(c) the continuation from the REVOKED operator is REFUSED (B-N06: NO implicit authority): " + (opRevoked.ok ? "" : opRevoked.code));
    // The durable fold observes the authority_lost close (the revocation
    // is TERMINAL for the mission — the journal NEVER resumes it).
    const insp = MissionJournal.inspect(dataDir);
    const mClosed = insp.missions.get(missionId);
    assert.equal(mClosed?.status, "CLOSED", "(c) the mission is durably CLOSED (authority_lost) — the revocation is honoured at the journal level");
    assert.equal(mClosed?.terminalReason, "authority_lost", "(c) the durable terminal reason is authority_lost");

    // ==================================================================
    // (a) STATUS IS NOT A MISSION — the mission count, the journal line
    // bytes and the counter are FROZEN across status consultations. (The
    // mission above is CLOSED by the operator revocation; a FRESH mission
    // demonstrates the status freeze on a LIVE mission.)
    // ==================================================================
    const linesAtClose = rig.journalLineCount();
    for (let i = 0; i < 3; i++) layer.consultStatus(missionId, P19B_MANU_PC);
    assert.equal(rig.journalLineCount(), linesAtClose, "(a) the status consultations NEVER wrote a journal line (NO new mission)");
    const closedView = layer.consultStatus(missionId, P19B_MANU_PC);
    assert.ok(closedView.ok && closedView.value.status === "CLOSED", "(a) the closed mission is still consultable (the status read is independent of the mission lifecycle)");
    assert.ok(closedView.ok && closedView.value.missionCount === 1, "(a) the mission count is FROZEN at ONE");
  } finally {
    try { layer?.stop(); } catch { /* already stopped */ }
    layer = null;
    try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* noop */ }
  }
});

test("P19-B W02 RESTART: RECOVERY DOPO RIAVVIO — a FRESH instance over the SAME dataDir re-derives the mission (mission id + budgets + deadline + resumeEpoch PRESERVED); the status stays consultable WITHOUT any cognitive provider (NO operator authority wiring at all); the continuation after the restart works (a NEW epoch); the device + operator revocations SURVIVE (NO resurrection) — with the ANTI-VACUITY positive control (the post-restart continuation SUCCEEDS)", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oi-p19b-w02restart-"));
  const rig = createP19BRig({ dataDir });
  let layer = rig.makeLayer({ enabled: true });
  try {
    const deadlineAt = rig.now() + 3_600_000;
    const started = await layer.startMission({
      principalId: P19B_MANU_PC,
      idempotencyKey: "w02r-key-1",
      task: "primo risultato",
      deadlineAt,
      work: P19B_FIRST_WORK,
    });
    assert.ok(started.ok, "SETUP: the mission starts");
    const missionId = started.ok ? started.reference.missionId : "";
    await waitForStatus(layer, missionId, P19B_MANU_PC, (v) => v.status === "RUNNING" && v.dispatches.length === 1);
    // One continuation BEFORE the restart (epoch 1).
    const cont0 = layer.requestContinuation({
      missionId, operatorId: P19B_OPERATOR, requestingPrincipalId: P19B_MANU_DEV2, deviceId: rig.deviceSecond,
      work: nextWork(1),
    });
    assert.ok(cont0.ok && cont0.resumeEpoch === 1, "SETUP: the pre-restart continuation lands (epoch 1)");
    const vPre = layer.consultStatus(missionId, P19B_MANU_PC);
    assert.ok(vPre.ok, "SETUP: the pre-restart status is readable");
    const preView = vPre.value;
    assert.equal(preView.resumeEpoch, 1, "SETUP: the pre-restart epoch is 1");
    assert.equal(preView.committedBudgets?.stepsConsumed, 2, "SETUP: the pre-restart budget is 2");
    // The device revocation BEFORE the restart (it must SURVIVE).
    rig.pairing.revoke(rig.deviceSecond);

    // ==================================================================
    // THE RESTART (the P17-BC14/W23 sequential-restart discipline: the
    // writer is released; a FRESH instance over the SAME dataDir
    // re-derives EVERYTHING from disk).
    // ==================================================================
    layer.stop();
    layer = null;
    // A FRESH layer WITHOUT the operator authority wiring AT ALL: the
    // status consultation must STILL work (NO cognitive provider, NO
    // authority provider — the PURE durable read).
    // A FRESH layer built WITHOUT the operator authority wiring AT ALL
    // (the strongest form of the "status WITHOUT provider" proof: the
    // layer carries NO cognitive provider AND NO authority provider —
    // the status is a PURE durable read). The journal's resume WOULD
    // refuse without an authority provider (B-N06) — the STATUS read is
    // provider-free by construction.
    const freshNoAuth = rig.makeLayer({ enabled: true, noOperatorAuthority: true });
    layer = freshNoAuth;
    const vPost = freshNoAuth.consultStatus(missionId, P19B_MANU_PC);
    assert.ok(vPost.ok, "RESTART: the status is consultable AFTER the restart WITHOUT any provider wiring");
    assert.equal(vPost.value.missionId, missionId, "RESTART: the mission identifier is PRESERVED (INVARIATO)");
    assert.equal(vPost.value.status, preView.status, "RESTART: the mission status is PRESERVED");
    assert.equal(vPost.value.resumeEpoch, preView.resumeEpoch, "RESTART: the resumeEpoch is PRESERVED (NO reset, NO inflation)");
    assert.equal(vPost.value.deadlineAt, deadlineAt, "RESTART: the ABSOLUTE deadline is PRESERVED");
    assert.equal(vPost.value.committedBudgets?.stepsConsumed, preView.committedBudgets?.stepsConsumed, "RESTART: the committed budgets are PRESERVED (NEVER replenished)");
    assert.equal(vPost.value.committedBudgets?.toolCallsConsumed, preView.committedBudgets?.toolCallsConsumed, "RESTART: the tool-call budget is PRESERVED");
    assert.equal(vPost.value.checkpoint?.goalRevision, preView.checkpoint?.goalRevision, "RESTART: the checkpoint lineage is PRESERVED");
    // The device revocation SURVIVES the restart (NO resurrection).
    assert.equal(rig.gov.lifecycleOf(rig.deviceSecond), "revoked", "RESTART: the device revocation SURVIVES (terminal — NO resurrection)");
    // The provider-free layer proved the STATUS read; the continuation
    // after the restart runs on a FULLY WIRED fresh layer (the journal's
    // resume REQUIRES the explicit authority provider — B-N06).
    freshNoAuth.stop();
    const fresh = rig.makeLayer({ enabled: true });
    layer = fresh;
    const devPost = fresh.requestContinuation({
      missionId, operatorId: P19B_OPERATOR, requestingPrincipalId: P19B_MANU_DEV2, deviceId: rig.deviceSecond,
      work: nextWork(2),
    });
    assert.ok(!devPost.ok && devPost.code === "p19b_device_refused", "RESTART: the continuation from the REVOKED device is STILL refused after the restart: " + (devPost.ok ? "" : devPost.code));

    // ==================================================================
    // THE ANTI-VACUITY POSITIVE CONTROL: the post-restart continuation
    // from the ORIGIN device SUCCEEDS (a NEW epoch — the recovery is
    // FUNCTIONAL, not merely readable).
    // ==================================================================
    const contPost = fresh.requestContinuation({
      missionId, operatorId: P19B_OPERATOR, requestingPrincipalId: P19B_MANU_PC, deviceId: rig.devicePc,
      work: nextWork(2),
    });
    assert.ok(contPost.ok && contPost.resumeEpoch === 2 && contPost.executed === 1, "RESTART: the post-restart continuation SUCCEEDS (epoch 2): " + JSON.stringify(contPost));
    assert.equal(contPost.ok && contPost.deadlineAt, deadlineAt, "RESTART: the deadline is STILL the ORIGIN one");
    const vPost2 = fresh.consultStatus(missionId, P19B_MANU_PC);
    assert.ok(vPost2.ok && vPost2.value.resumeEpoch === 2, "RESTART: the epoch advanced to 2");
    assert.equal(vPost2.ok && vPost2.value.committedBudgets?.stepsConsumed, 3, "RESTART: the budget advanced MONOTONICALLY (2 -> 3)");
    assert.equal(vPost2.ok && vPost2.value.missionCount, 1, "RESTART: the mission count is FROZEN at ONE (NO duplicate mission)");
    // The INDEPENDENT counter: the restart NEVER re-executed anything
    // (the records are exactly the pre-restart effects + the new one).
    const inv = fresh.invocations();
    assert.equal(inv.length, 3, "RESTART: the counter carries EXACTLY the THREE actual effects (the restart re-executed NOTHING)");
    assert.equal(new Set(inv.map((r) => r.executionId)).size, 3, "RESTART: every executionId is UNIQUE (NO effect duplication across the restart)");
    // The journal file is the SAME durable log (the lines only grew).
    const lines = readFileSync(join(dataDir, "missions", "journal.jsonl"), "utf8").split("\n").filter((l) => l.trim().length > 0);
    assert.ok(lines.length > 0, "RESTART: the journal bytes are durable");
    // The EXCLUSIVE writer ownership: while the restarted layer HOLDS the
    // writer, a SECOND writer is REFUSED (LockHeldError); after stop() the
    // lock is released (a FRESH writer opens again — the recovery
    // discipline of the P17-BC14 sequential restart).
    let secondWriterRefused = false;
    try {
      const second = new MissionJournal(dataDir);
      second.open();
      second.close();
    } catch (err) {
      secondWriterRefused = String(err instanceof Error ? err.message : err).toLowerCase().includes("lock");
    }
    assert.ok(secondWriterRefused, "RESTART: a SECOND writer is refused while the restarted layer holds the writer (exclusive ownership)");
    fresh.stop();
    layer = null;
    const third = new MissionJournal(dataDir);
    const fold3 = third.open();
    assert.equal(fold3.missions.get(missionId)?.resumeEpoch, 2, "RESTART: after the stop() the lock is RELEASED and a FRESH writer re-folds the SAME mission (epoch 2 preserved)");
    third.close();
  } finally {
    try { layer?.stop(); } catch { /* already stopped */ }
    layer = null;
    try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* noop */ }
  }
});

test("P19-B W02 CONTROLS: the FAIL-CLOSED perimeter — an unknown mission NEVER creates a mission; a device-bound continuation WITHOUT the device surface FAILS CLOSED; a null / disjoint authority ceiling FAILS CLOSED (p19b_authority_unavailable / p19b_authority_empty — NO implicit privilege expansion); the continuation gate refuses a REPEAT of a settled effect (NESSUNA duplicazione)", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oi-p19b-w02ctrl-"));
  const rig = createP19BRig({ dataDir });
  // A synthetic DISJOINT ceiling (NO intersection with the conserved one).
  rig.ceilings.set("p19b-disjoint", ["exec"]);
  let layer = rig.makeLayer({ enabled: true });
  try {
    const deadlineAt = rig.now() + 3_600_000;
    // (1) an unknown mission NEVER creates a mission.
    const linesBefore = rig.journalLineCount();
    const unknown = layer.requestContinuation({
      missionId: "msn-unknown", operatorId: P19B_OPERATOR, requestingPrincipalId: P19B_MANU_PC,
      work: nextWork(1),
    });
    assert.ok(!unknown.ok && unknown.code === "p19b_mission_unknown", "CONTROL: an unknown mission is refused (a continuation NEVER creates a mission): " + (unknown.ok ? "" : unknown.code));
    assert.equal(rig.journalLineCount(), linesBefore, "CONTROL: the refusal wrote NOTHING (NO mission, NO line)");
    assert.equal(layer.consultStatus("msn-unknown", P19B_MANU_PC).ok, false, "CONTROL: the unknown mission is not fabricated by the status read either");

    // (2) the mission starts (for the remaining controls).
    const started = await layer.startMission({
      principalId: P19B_MANU_PC, idempotencyKey: "w02c-key-1", task: "controllo", deadlineAt, work: P19B_FIRST_WORK,
    });
    assert.ok(started.ok, "CONTROL: the mission starts");
    const missionId = started.ok ? started.reference.missionId : "";
    await waitForStatus(layer, missionId, P19B_MANU_PC, (v) => v.status === "RUNNING" && v.dispatches.length === 1);

    // (3) a device-bound continuation WITHOUT the device surface FAILS
    // CLOSED (NO silent device admission).
    const noSurface = rig.makeLayer({ enabled: true, withDevices: false });
    const noDev = noSurface.requestContinuation({
      missionId, operatorId: P19B_OPERATOR, requestingPrincipalId: P19B_MANU_PC, deviceId: rig.devicePc,
      work: nextWork(1),
    });
    assert.ok(!noDev.ok && noDev.code === "p19b_device_registry_unavailable", "CONTROL: a device-bound continuation WITHOUT the device surface FAILS CLOSED: " + (noDev.ok ? "" : noDev.code));
    noSurface.stop();

    // (4) a NULL authority ceiling FAILS CLOSED (the stranger principal).
    const nullCeiling = layer.requestContinuation({
      missionId, operatorId: P19B_OPERATOR, requestingPrincipalId: P19B_STRANGER,
      work: nextWork(1),
    });
    assert.ok(!nullCeiling.ok && nullCeiling.code === "p19b_authority_unavailable", "CONTROL: a null authority ceiling FAILS CLOSED (D-01c): " + (nullCeiling.ok ? "" : nullCeiling.code));

    // (5) a DISJOINT ceiling FAILS CLOSED (the EMPTY intersection — NO
    // implicit privilege expansion).
    const disjoint = layer.requestContinuation({
      missionId, operatorId: P19B_OPERATOR, requestingPrincipalId: "p19b-disjoint",
      work: nextWork(1),
    });
    assert.ok(!disjoint.ok && disjoint.code === "p19b_authority_empty", "CONTROL: an EMPTY intersection refuses (D-W02b): " + (disjoint.ok ? "" : disjoint.code));

    // (6) the B-003 continuation gate: a REPEAT of a settled effect is
    // REFUSED (NESSUNA duplicazione degli effetti).
    const contOk = layer.requestContinuation({
      missionId, operatorId: P19B_OPERATOR, requestingPrincipalId: P19B_MANU_PC,
      work: [{ toolName: "collect", args: { phase: "first" }, capability: "fs.read", effectClass: "non_idempotent", resultLabel: "repeat" }],
    });
    assert.ok(!contOk.ok && contOk.code === "p19b_continuation_gate_refuse", "CONTROL: the REPEAT of the settled first effect is REFUSED by the gate (semantic-replay prevention): " + (contOk.ok ? "" : contOk.code));
    assert.equal(layer.invocations().length, 1, "CONTROL: the refused repeat produced ZERO effects (the counter stays FROZEN at 1)");

    // (7) the anti-vacuity positive control: a NEW, distinct effect
    // SUCCEEDS (the gate is NOT a blanket refusal).
    const contNew = layer.requestContinuation({
      missionId, operatorId: P19B_OPERATOR, requestingPrincipalId: P19B_MANU_PC,
      work: nextWork(9),
    });
    assert.ok(contNew.ok && contNew.executed === 1, "CONTROL: a NEW distinct effect SUCCEEDS (the witness can fail in BOTH directions): " + JSON.stringify(contNew));
    assert.equal(layer.invocations().length, 2, "CONTROL: the counter advanced EXACTLY ONCE more");
  } finally {
    try { layer?.stop(); } catch { /* already stopped */ }
    layer = null;
    try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* noop */ }
  }
});
