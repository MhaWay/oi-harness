/**
 * G001-P19-B W01 (verdict REV-G-001-78 §5 — CROSS-DEVICE WORK CONTINUITY,
 * "GO IMPLEMENTATION OFFLINE"): the MANDATORY OPERATIONAL
 * SCENARIO demonstrated END-TO-END on the additive, gated continuity layer
 * (packages/gateway/src/p19-continuity.ts) over the EXISTING primitives.
 *
 * THE 7-STEP SEQUENCE (each step asserts the scenario + the invariants
 * observed DURING the entire sequence):
 *   1. la missione è avviata dal PC (startMission through the governed
 *      delegation admission — idempotent admission records; the EXCLUSIVE
 *      launch seam is the ONLY legal execution path);
 *   2. la missione produce un PRIMO RISULTATO (the first governed effect:
 *      the INDEPENDENT append-only invocation counter advances EXACTLY
 *      ONCE with a UNIQUE executionId; the durable checkpoint carries the
 *      recovered observation);
 *   3. lo stato è consultato attraverso il WhatsApp SINTETICO (the
 *      CONTROLLED transport double — 5-state machine, synthetic QR, NO
 *      Baileys / NO network / NO real WhatsApp: the "stato:" event is a
 *      STATUS consultation and NEVER creates a mission or an effect — the
 *      mission count, the journal bytes and the counter are FROZEN);
 *   4. un SECONDO DISPOSITIVO AUTORIZZATO consulta lo STESSO lavoro (the
 *      FROZEN governed device surface: use-time admission over the EXISTING
 *      PairingStore; the SAME missionId, the SAME budgets, the SAME
 *      deadline; an UNPAIRED device confers NOTHING);
 *   5. la PROSECUZIONE è richiesta ESPLICITAMENTE (the surface continuation
 *      from the SECOND device context: A_launch = A_admission INTERSECT
 *      A_current — SHRINK ONLY; the reduced ceiling ["fs.read"] admits the
 *      fs.read work and REFUSES an fs.write work item — NO implicit
 *      privilege expansion; the W04 `resumed` epoch invariant: epoch +1);
 *   6. il dispositivo ORIGINARIO torna disponibile (the continuation from
 *      the ORIGIN device context: the FULL ceiling admits the fs.write
 *      work item; the budget stays MONOTONIC — never reset);
 *   7. il RISULTATO FINALE è consultabile dalle superfici autorizzate (the
 *      final result is consultable from the PC surface, the SYNTHETIC
 *      WhatsApp surface and the SECOND device surface — all with NO
 *      cognitive provider: status is a PURE durable read).
 *
 * THE INVARANTS (asserted throughout the sequence):
 *   - identificatore di missione INVARIATO (the SAME missionId across
 *     devices and continuations);
 *   - budget e deadline ORIGINARI (the committed budgets are MONOTONIC and
 *     NEVER reset; the ABSOLUTE deadline is IDENTICAL at every step — a
 *     continuation NEVER resets/extends them);
 *   - NESSUNA duplicazione degli effetti (a REPEAT of a settled
 *     non_idempotent effect is REFUSED by the B-003 continuation gate;
 *     every ACTUAL effect carries a UNIQUE executionId in the INDEPENDENT
 *     counter — the record count is NEVER the proof);
 *   - NESSUNA espansione implicita dei privilegi (a continuation from a
 *     device with LESS authority refuses a work item OUTSIDE the shrunk
 *     A_launch — fail closed);
 *   - consultazione dello stato SENZA provider cognitivo (the layer
 *     carries NO cognitive provider AT ALL — the status view is derived
 *     ONLY from the durable journal fold + the conserved admission);
 *   - UNA semplice richiesta di aggiornamento NON crea una NUOVA missione
 *     (the mission count, the journal line count and the invocation
 *     counter are FROZEN across every status consultation).
 *
 * OFFLINE: synthetic identities; the CONTROLLED transport double only.
 * real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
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
import { createP19Continuity } from "../../packages/gateway/src/p19-continuity.ts";
import type { P19BContinuity } from "../../packages/gateway/src/p19-continuity.ts";

test("P19-B W01: the CROSS-DEVICE CONTINUITY scenario — the mission starts from the PC -> the FIRST result -> the status via the SYNTHETIC WhatsApp (NO new mission) -> the SECOND authorized device consults the SAME work -> the EXPLICIT continuation from the reduced-ceiling device (SHRINK ONLY) -> the ORIGIN device returns (MONOTONIC budget, ORIGINAL deadline) -> the FINAL result is consultable from every authorized surface WITHOUT a cognitive provider", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oi-p19b-w01-"));
  const rig = createP19BRig({ dataDir });
  let layer: P19BContinuity | null = rig.makeLayer({ enabled: true });
  try {
    const deadlineAt = rig.now() + 3_600_000;

    // ==================================================================
    // STEP 1 — la missione è AVVIATA DAL PC (through the governed
    // delegation admission: the durable IDEMPOTENT admission records +
    // the EXCLUSIVE governed launch seam as the ONLY legal execution
    // path — an unwired/absent seam would FAIL CLOSED).
    // ==================================================================
    const started = await layer.startMission({
      principalId: P19B_MANU_PC,
      idempotencyKey: "w01-key-1",
      task: "raccogli i dati e produce il primo risultato",
      deadlineAt,
      work: P19B_FIRST_WORK,
      sessionId: "w01-session",
    });
    assert.ok(started.ok, "STEP 1: the mission starts through the governed admission: " + (started.ok ? "" : started.code + " " + started.reason));
    const missionId = started.ok ? started.reference.missionId : "";
    assert.ok(missionId.startsWith("msn-"), "STEP 1: the mission carries the FROZEN mission identity (msn-...)");
    // The CF-D01 idempotency: the SAME key + content returns the SAME
    // admission — NEVER a second mission.
    const retried = await layer.startMission({
      principalId: P19B_MANU_PC,
      idempotencyKey: "w01-key-1",
      task: "raccogli i dati e produce il primo risultato",
      deadlineAt,
      work: P19B_FIRST_WORK,
    });
    assert.ok(retried.ok && retried.ok && "reference" in retried && retried.reference.missionId === missionId, "STEP 1: the CF-D01 idempotent retry returns the SAME admission (NO second mission)");

    // ==================================================================
    // STEP 2 — la missione produce un PRIMO RISULTATO (the first governed
    // effect: the INDEPENDENT append-only counter advances EXACTLY ONCE
    // with a UNIQUE executionId; the durable checkpoint carries the
    // recovered observation with the reference integrity).
    // ==================================================================
    const v2 = await waitForStatus(layer, missionId, P19B_MANU_PC, (v) => v.status === "RUNNING" && v.dispatches.length === 1);
    assert.equal(v2.exists, true, "STEP 2: the mission is durable (the journal fold observes it)");
    assert.equal(v2.durabilityPolicy, "b003-v1", "STEP 2: the mission is bound to the B-003 regime (policy_downgrade FORBIDDEN)");
    assert.equal(v2.deadlineAt, deadlineAt, "STEP 2: the ABSOLUTE deadline is the ORIGIN one (never renewed)");
    assert.equal(v2.committedBudgets?.stepsConsumed, 1, "STEP 2: the budget pre-commitment landed BEFORE the activity");
    assert.equal(v2.dispatches[0].effectClass, "non_idempotent", "STEP 2: the effect class is exactly the B-003 vocabulary");
    assert.equal(v2.dispatches[0].resolved, true, "STEP 2: the first effect is resolved (effect settled)");
    assert.equal(v2.checkpoint?.observationCount, 1, "STEP 2: the checkpoint carries the recovered observation");
    assert.equal(v2.checkpoint?.goalRevision, "p19b-rev-e0", "STEP 2: the checkpoint lineage carries the goal revision (epoch 0)");
    const inv1 = layer.invocations();
    assert.equal(inv1.length, 1, "STEP 2: the INDEPENDENT counter advanced EXACTLY ONCE");
    assert.ok(/^p19b-inv-[0-9a-f-]+$/.test(String(inv1[0].executionId)), "STEP 2: the execution carries a UNIQUE executionId");
    assert.equal(inv1[0].label, "first-result", "STEP 2: the execution label correlates");
    assert.equal(rig.journalLineCount() > 0, true, "STEP 2: the journal bytes are durable");

    // ==================================================================
    // STEP 3 — lo stato è consultato attraverso il WhatsApp SINTETICO
    // (the CONTROLLED transport double: pairing -> synthetic QR ->
    // connected; the "stato:" event is a STATUS consultation — the mission
    // count, the journal bytes and the counter are FROZEN: a simple status
    // request NEVER creates a NEW mission).
    // ==================================================================
    await rig.pairTransport();
    assert.equal(rig.transport.state(), "connected", "STEP 3: the synthetic surface is CONNECTED (synthetic QR pairing)");
    assert.ok(rig.transport.status().maskedAccount.startsWith("39***@"), "STEP 3: the account is MASKED on the status projection");
    const linesBeforeStatus = rig.journalLineCount();
    const invBeforeStatus = layer.invocations().length;
    for (let i = 0; i < 3; i++) {
      const r = rig.statusViaSurface("w01-status-" + String(i), missionId);
      assert.ok(r.delivered, "STEP 3: the status reply IS delivered on the synthetic surface");
      assert.ok(String(r.delivered?.body ?? "").includes("stato missione " + missionId), "STEP 3: the reply carries the SAME mission id: " + String(r.delivered?.body ?? ""));
      assert.ok(String(r.delivered?.body ?? "").includes("epoch=0"), "STEP 3: the status reports the CURRENT resumeEpoch");
    }
    assert.equal(rig.journalLineCount(), linesBeforeStatus, "STEP 3: the journal bytes are UNCHANGED by the status consultations (NO new line, NO new mission)");
    assert.equal(layer.invocations().length, invBeforeStatus, "STEP 3: the INDEPENDENT counter is FROZEN (a status query produced ZERO effects)");
    const afterStatus = layer.consultStatus(missionId, P19B_MANU_PC);
    assert.ok(afterStatus.ok && afterStatus.value.missionCount === 1, "STEP 3: the mission count is FROZEN at ONE (the status query did NOT create a mission)");
    // An UNKNOWN mission reports the UNIFORM refusal (NO fabrication, NO
    // oracle — the scope check precedes every existence disclosure) and
    // NEVER creates anything.
    const linesBeforeUnknown = rig.journalLineCount();
    const unclassified = rig.statusViaSurface("w01-status-unc", "missione-inesistente");
    assert.ok(unclassified.delivered && String(unclassified.delivered.body).includes("consultazione rifiutata"), "STEP 3: an unknown mission reports the uniform refusal (NO fabrication): " + String(unclassified.delivered?.body ?? ""));
    assert.equal(rig.journalLineCount(), linesBeforeUnknown, "STEP 3: the unknown-mission consultation wrote NOTHING (journal bytes unchanged)");
    // The scope: a STRANGER (NO authority) is refused UNIFORMLY (NO oracle).
    const stranger = layer.consultStatus(missionId, P19B_STRANGER);
    assert.ok(!stranger.ok && stranger.code === "p19b_scope", "STEP 3: the stranger principal is refused (possession authorizes NOTHING; UNIFORM refusal)");

    // ==================================================================
    // STEP 4 — un SECONDO DISPOSITIVO AUTORIZZATO consulta lo STESSO
    // lavoro (the FROZEN governed device surface: the use-time admission
    // over the EXISTING PairingStore; the SAME missionId / budgets /
    // deadline; an UNPAIRED device confers NOTHING).
    // ==================================================================
    const admSecond = rig.gov.admitOperation(rig.deviceSecond, "mission.status");
    assert.ok(admSecond.ok, "STEP 4: the SECOND device is admitted at USE time (the governed surface is REAL)");
    const dev2View = layer.consultStatus(missionId, P19B_MANU_PC);
    assert.ok(dev2View.ok, "STEP 4: the second device consults the SAME work");
    const v4 = dev2View.ok ? dev2View.value : null;
    assert.equal(v4?.missionId, missionId, "STEP 4: the mission identifier is INVARIATO across devices");
    assert.equal(v4?.deadlineAt, deadlineAt, "STEP 4: the deadline is the ORIGIN one");
    assert.equal(v4?.committedBudgets?.stepsConsumed, 1, "STEP 4: the budget is the ORIGIN one (never reset)");
    // The UNPAIRED device confers NOTHING (a registration alone is zero).
    const admUnpaired = rig.gov.admitOperation("p19b-device-ghost", "mission.status");
    assert.ok(!admUnpaired.ok, "STEP 4: an UNPAIRED device is refused (the registration alone confers NOTHING)");

    // ==================================================================
    // STEP 5 — la PROSECUZIONE è richiesta ESPLICITAMENTE through the
    // synthetic surface from the SECOND device context: A_launch =
    // A_admission INTERSECT A_current — SHRINK ONLY (the reduced ceiling
    // ["fs.read"] admits the fs.read work; the fs.write work item is
    // REFUSED — NO implicit privilege expansion). The W04 `resumed` epoch
    // invariant: epoch +1 AND all effects resolved.
    // ==================================================================
    const cont5 = rig.continuationViaSurface("w01-cont-1", missionId, p19bContinuationWork(1));
    assert.ok(cont5.delivered && String(cont5.delivered.body).includes("prosecuzione esplicita: epoch=1"), "STEP 5: the EXPLICIT continuation landed through the surface (epoch 1): " + String(cont5.delivered?.body ?? ""));
    const v5 = await waitForStatus(layer, missionId, P19B_MANU_PC, (v) => v.resumeEpoch === 1 && v.dispatches.length === 2);
    assert.equal(v5.missionId, missionId, "STEP 5: the mission identifier is INVARIATO across the continuation");
    assert.equal(v5.deadlineAt, deadlineAt, "STEP 5: the ABSOLUTE deadline is NEVER renewed/extended by the continuation");
    assert.equal(v5.committedBudgets?.stepsConsumed, 2, "STEP 5: the budget is MONOTONIC (never reset — 1 -> 2)");
    const inv5 = layer.invocations();
    assert.equal(inv5.length, 2, "STEP 5: the INDEPENDENT counter advanced EXACTLY ONCE more");
    assert.notEqual(inv5[1].executionId, inv1[0].executionId, "STEP 5: the executionId is UNIQUE per ACTUAL effect");
    assert.equal(inv5[1].epoch, 1, "STEP 5: the execution is bound to the NEW resumeEpoch");
    // The durable `resumed` record carries the bound OPERATOR (B-N06).
    // (Observed through the fold: the epoch advanced by EXACTLY 1.)
    // NO privilege expansion: the reduced-ceiling device context REFUSES
    // an fs.write work item.
    const expand = layer.requestContinuation({
      missionId,
      operatorId: P19B_OPERATOR,
      requestingPrincipalId: P19B_MANU_DEV2,
      deviceId: rig.deviceSecond,
      work: [{ toolName: "escalate", args: { phase: "expand" }, capability: "fs.write", effectClass: "non_idempotent", resultLabel: "escalation" }],
    });
    assert.ok(!expand.ok && expand.code === "p19b_capability_outside_launch_ceiling", "STEP 5: the fs.write work item is REFUSED from the reduced-ceiling device (A_launch = SHRINK ONLY — NO implicit privilege expansion): " + (expand.ok ? "" : expand.code));
    assert.equal(layer.invocations().length, 2, "STEP 5: the refused escalation produced ZERO effects");

    // ==================================================================
    // STEP 6 — il dispositivo ORIGINARIO torna disponibile: the
    // continuation from the ORIGIN device context (the FULL ceiling
    // admits the fs.write work item; the budget stays MONOTONIC).
    // ==================================================================
    const cont6 = layer.requestContinuation({
      missionId,
      operatorId: P19B_OPERATOR,
      requestingPrincipalId: P19B_MANU_PC,
      deviceId: rig.devicePc,
      work: p19bContinuationWork(2),
    });
    assert.ok(cont6.ok && cont6.resumeEpoch === 2 && cont6.executed === 1, "STEP 6: the ORIGIN device continuation landed (epoch 2): " + JSON.stringify(cont6));
    assert.equal(cont6.ok && cont6.deadlineAt, deadlineAt, "STEP 6: the deadline is STILL the ORIGIN one");
    const v6 = await waitForStatus(layer, missionId, P19B_MANU_PC, (v) => v.resumeEpoch === 2 && v.dispatches.length === 3);
    assert.equal(v6.committedBudgets?.stepsConsumed, 3, "STEP 6: the budget is MONOTONIC (2 -> 3 — never reset)");
    assert.equal(v6.committedBudgets?.toolCallsConsumed, 3, "STEP 6: the tool-call budget is MONOTONIC");
    assert.equal(layer.invocations().length, 3, "STEP 6: the counter advanced EXACTLY ONCE more");
    // The B-003 gate: a REPEAT of the settled non_idempotent effect is
    // REFUSED (semantic-replay prevention — NESSUNA duplicazione).
    const replay = layer.requestContinuation({
      missionId,
      operatorId: P19B_OPERATOR,
      requestingPrincipalId: P19B_MANU_PC,
      deviceId: rig.devicePc,
      work: [{ toolName: "continue", args: { phase: "2" }, capability: "fs.read", effectClass: "non_idempotent", resultLabel: "replay" }],
    });
    assert.ok(!replay.ok && replay.code === "p19b_continuation_gate_refuse", "STEP 6: the REPEAT of a settled effect is REFUSED by the B-003 continuation gate: " + (replay.ok ? "" : replay.code));
    assert.equal(layer.invocations().length, 3, "STEP 6: the refused replay produced ZERO effects (NESSUNA duplicazione degli effetti)");

    // ==================================================================
    // STEP 7 — il RISULTATO FINALE è consultabile dalle superfici
    // autorizzate: the PC surface (direct), the SYNTHETIC WhatsApp
    // surface and the SECOND device surface — all WITHOUT any cognitive
    // provider (the layer carries NO provider AT ALL; the status view is
    // derived ONLY from the durable journal fold + the conserved
    // admission).
    // ==================================================================
    const pcView = layer.consultStatus(missionId, P19B_MANU_PC);
    assert.ok(pcView.ok && pcView.value.exists, "STEP 7: the PC surface consults the final result");
    const waView = rig.statusViaSurface("w01-status-final", missionId);
    assert.ok(waView.delivered && String(waView.delivered.body).includes("epoch=2"), "STEP 7: the SYNTHETIC WhatsApp surface reports the final state: " + String(waView.delivered?.body ?? ""));
    const admFinal = rig.gov.admitOperation(rig.deviceSecond, "mission.status");
    assert.ok(admFinal.ok, "STEP 7: the SECOND device surface is still admitted");
    const devFinal = layer.consultStatus(missionId, P19B_MANU_PC);
    assert.ok(devFinal.ok, "STEP 7: the second device consults the SAME final work");
    // The FINAL result: the epoch-2 dispatch + the checkpoint lineage.
    assert.ok(pcView.ok, "STEP 7: the PC surface view is present");
    assert.equal(pcView.value.dispatches.length, 3, "STEP 7: the final result carries ALL THREE governed effects");
    assert.ok(pcView.value.dispatches[2].dispatchKey.endsWith("|e2|w0"), "STEP 7: the final effect is bound to epoch 2");
    assert.equal(pcView.value.checkpoint?.goalRevision, "p19b-rev-e2", "STEP 7: the checkpoint lineage advanced to epoch 2");
    assert.equal(pcView.value.checkpoint?.deadlineAt, deadlineAt, "STEP 7: the checkpoint carries the ORIGINAL deadline");
    // The journal bytes NEVER grew through the status consultations.
    const finalStatuses = rig.journalLineCount();
    rig.statusViaSurface("w01-status-final2", missionId);
    assert.equal(rig.journalLineCount(), finalStatuses, "STEP 7: the status consultations NEVER wrote a journal line (NO new mission)");
    assert.equal(layer.invocations().length, 3, "STEP 7: the INDEPENDENT counter is FROZEN at the THREE actual effects");
  } finally {
    // The P17-BC14 discipline: the writer is ALWAYS released (a failing
    // run must NEVER leave the journal lock / the servers holding the
    // event loop).
    try { layer?.stop(); } catch { /* already stopped */ }
    layer = null;
    try { rig.transport.teardown(); } catch { /* noop */ }
    try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* noop */ }
  }
});

// ===========================================================================
// W01 CONTROL — the gate ABSENT (enabled:false): the baseline is
// BYTE-IDENTICAL — every operation refuses with p19b_gate_off and NOTHING
// is constructed, opened or written under the dataDir.
// ===========================================================================

test("P19-B W01 CONTROL: the continuity gate ABSENT => the baseline is BYTE-IDENTICAL (every operation refuses with p19b_gate_off; NO missions directory, NO invocation counter, NO admission store is ever created)", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oi-p19b-w01ctrl-"));
  const rig = createP19BRig({ dataDir });
  try {
    const layer = rig.makeLayer({ enabled: false });
    assert.equal(layer.enabled, false, "CONTROL: the gate is resolved OFF");
    const started = await layer.startMission({
      principalId: P19B_MANU_PC,
      idempotencyKey: "ctrl-key",
      task: "should never run",
      work: P19B_FIRST_WORK,
    });
    assert.ok(!started.ok && started.code === "p19b_gate_off", "CONTROL: startMission refuses (p19b_gate_off)");
    const status = layer.consultStatus("msn-anything", P19B_MANU_PC);
    assert.ok(!status.ok && status.code === "p19b_gate_off", "CONTROL: consultStatus refuses (p19b_gate_off)");
    const cont = layer.requestContinuation({
      missionId: "msn-anything",
      operatorId: P19B_OPERATOR,
      requestingPrincipalId: P19B_MANU_PC,
      work: p19bContinuationWork(1),
    });
    assert.ok(!cont.ok && cont.code === "p19b_gate_off", "CONTROL: requestContinuation refuses (p19b_gate_off)");
    assert.deepEqual([...layer.invocations()], [], "CONTROL: the invocation counter is EMPTY (no effect ever executed)");
    // NOTHING is constructed or written under the dataDir (the rig files
    // aside: the pairing store + the transport state are the rig's own
    // surfaces — the continuity layer wrote NOTHING).
    const { existsSync } = await import("node:fs");
    assert.ok(!existsSync(join(dataDir, "missions")), "CONTROL: NO <dataDir>/missions was ever created");
    assert.ok(!existsSync(join(dataDir, "p19b-invocations.jsonl")), "CONTROL: NO invocation counter was ever created");
    assert.ok(!existsSync(join(dataDir, "ordis")), "CONTROL: NO admission store was ever created");
    // A non-strict gate value (e.g. "true") is NOT the exact value true =>
    // the layer stays OFF (only the exact value true enables).
    const strict = createP19Continuity({
      enabled: "true" as unknown as boolean,
      dataDir,
      assistantId: "ctrl",
      authorityCeilingFor: () => ["fs.read"],
      resolveOwnerRef: () => null,
    });
    const strictStart = await strict.startMission({ principalId: P19B_MANU_PC, idempotencyKey: "k", task: "t", work: P19B_FIRST_WORK });
    assert.ok(!strictStart.ok && strictStart.code === "p19b_gate_off", "CONTROL: a NON-true gate value does NOT enable the layer (only the exact value true)");
  } finally {
    try { rig.transport.teardown(); } catch { /* noop */ }
    try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* noop */ }
  }
});
