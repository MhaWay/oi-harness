// SPEC-D001 Tranche D — S-C targeted tests (REWORK REV-D-001-04):
// MissionSubscription + NotificationDelivery (CF-D04) + D-W06
// (journal-derived triggers / transport-observed acknowledgements /
// host-derived authority) + D-CE-10 / D-INT-4. Node --test; repo
// conventions. NO conditional skips; NO synthetic success evidence.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MissionSubscriptionStore,
  NotificationDeliveryStore,
  isTerminalJournalState,
  journalTriggersForState,
  type MissionJournalObserver,
  type TransportObservation,
  type TransportObservationPort,
} from "../src/ordis-collaboration.ts";

const tmps: string[] = [];
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

function freshDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmps.push(d);
  return d;
}

function journalObserver(states: Record<string, string>): MissionJournalObserver {
  return { missionState: (missionId: string) => states[missionId] ?? null };
}

function authorityVerifier(verify: boolean) {
  return { verifyCurrentAuthority: () => verify };
}

function transportObserver(obs: TransportObservation): TransportObservationPort {
  return { observe: () => obs };
}

// ============================================================================
// MissionSubscription — durable, scoped, revocable (CF-D04 terminal)
// ============================================================================

test("CF-D04/D-W06.3: subscription survives a restart; the deliveryGate requires the HOST-DERIVED current authority", () => {
  const dir = freshDir("oh-ordis-csub-");
  const s1 = new MissionSubscriptionStore({ stateDir: dir, authorityVerifier: authorityVerifier(true) });
  const sub = s1.subscribe({ subscriptionId: "sub-1", principalId: "principal-a", scope: { missionId: "mission-1" }, triggerStates: ["outcome_recorded", "completed"] });
  assert.equal(sub.state, "active");
  assert.equal(sub.authorityCheckRequired, true, "authorityCheckRequired frozen true (D-05c)");
  assert.equal(s1.deliveryGate("sub-1", { triggerState: "outcome_recorded" }).ok, true);
  // RESTART: a NEW store instance over the SAME directory.
  const s2 = new MissionSubscriptionStore({ stateDir: dir, authorityVerifier: authorityVerifier(true) });
  assert.equal(s2.get("sub-1")?.state, "active");
  // D-W06.3: the verifier FAILS => delivery refused (the caller cannot assert it).
  const s3 = new MissionSubscriptionStore({ stateDir: dir, authorityVerifier: authorityVerifier(false) });
  const noAuth = s3.deliveryGate("sub-1", { triggerState: "outcome_recorded" });
  assert.equal(noAuth.ok, false);
  assert.match(noAuth.reason ?? "", /CURRENT-authority re-verification FAILED/);
  // D-W06.3: NO verifier port => fail closed (a caller flag authorizes NOTHING).
  const s4 = new MissionSubscriptionStore({ stateDir: dir });
  const noPort = s4.deliveryGate("sub-1", { triggerState: "outcome_recorded" });
  assert.equal(noPort.ok, false);
  assert.match(noPort.reason ?? "", /host-derived CURRENT-authority verifier is REQUIRED/);
  // a trigger outside the subscription vocabulary refuses
  const wrongTrigger = s2.deliveryGate("sub-1", { triggerState: "decision_committed" });
  assert.equal(wrongTrigger.ok, false);
});

test("CF-D04: triggerStates reuse the wake/objective vocabulary; unknown triggers refuse", () => {
  const dir = freshDir("oh-ordis-csubvocab-");
  const s = new MissionSubscriptionStore({ stateDir: dir });
  assert.throws(
    () => s.subscribe({ principalId: "p", scope: { missionId: "m" }, triggerStates: ["something-else"] }),
    /outside the wake\/objective vocabulary/,
  );
  assert.throws(
    () => s.subscribe({ principalId: "p", scope: { missionId: "m" }, triggerStates: [] }),
    /non-empty/,
  );
});

test("D-W06.1: the TERMINAL-EVENT derivation connects to the REAL journal (caller assertion forbidden)", () => {
  const dir = freshDir("oh-ordis-ctrigger-");
  // The REAL journal observes: mission-1 CLOSED (terminal), mission-2 OPEN.
  const obs = journalObserver({ "mission-1": "CLOSED", "mission-2": "OPEN" });
  const s = new MissionSubscriptionStore({ stateDir: dir, journalObserver: obs });
  s.subscribe({ subscriptionId: "sub-1", principalId: "principal-a", scope: { missionId: "mission-1" }, triggerStates: ["outcome_recorded"] });
  s.subscribe({ subscriptionId: "sub-open", principalId: "principal-a", scope: { missionId: "mission-2" }, triggerStates: ["outcome_recorded"] });
  s.subscribe({ subscriptionId: "sub-cancel", principalId: "principal-a", scope: { missionId: "mission-3" }, triggerStates: ["cancelled"] });
  // a NON-terminal observed state does NOT trigger
  const openEval = s.evaluateTrigger("sub-open", { missionId: "mission-2" });
  assert.equal(openEval.triggered, false);
  assert.equal(openEval.observedState, "OPEN");
  assert.match(openEval.reason ?? "", /NOT terminal/);
  // a TERMINAL observed state triggers the subscribed vocabulary
  const closedEval = s.evaluateTrigger("sub-1", { missionId: "mission-1" });
  assert.equal(closedEval.triggered, true);
  assert.equal(closedEval.observedState, "CLOSED");
  // an unobserved mission does NOT trigger (UNKNOWN_NOT_ABSENT fails closed)
  const absent = s.evaluateTrigger("sub-cancel", { missionId: "mission-3" });
  assert.equal(absent.triggered, false);
  assert.equal(absent.observedState, null);
  assert.match(absent.reason ?? "", /NOT observed in the journal/);
  // a missionId OUTSIDE the subscription scope refuses
  const scopeMismatch = s.evaluateTrigger("sub-1", { missionId: "mission-2" });
  assert.equal(scopeMismatch.triggered, false);
  assert.match(scopeMismatch.reason ?? "", /does not match the subscription scope/);
  // NO observer port => fail closed (caller-asserted triggers authorize NOTHING)
  const s2 = new MissionSubscriptionStore({ stateDir: dir });
  s2.subscribe({ subscriptionId: "sub-x", principalId: "principal-a", scope: { missionId: "mission-1" }, triggerStates: ["outcome_recorded"] });
  const noObserver = s2.evaluateTrigger("sub-x", { missionId: "mission-1" });
  assert.equal(noObserver.triggered, false);
  assert.match(noObserver.reason ?? "", /REAL journal observer is REQUIRED/);
  // a revoked subscription never triggers
  const s3 = new MissionSubscriptionStore({ stateDir: dir, journalObserver: obs });
  s3.subscribe({ subscriptionId: "sub-r", principalId: "principal-a", scope: { missionId: "mission-1" }, triggerStates: ["outcome_recorded"] });
  s3.revoke("sub-r", { revokedBy: "principal-a" });
  const revokedEval = s3.evaluateTrigger("sub-r", { missionId: "mission-1" });
  assert.equal(revokedEval.triggered, false);
  assert.match(revokedEval.reason ?? "", /only an ACTIVE subscription/);
});

test("D-W06.1: the frozen journal-state derivation (terminal vocabulary + trigger mapping)", () => {
  assert.equal(isTerminalJournalState("CLOSED"), true);
  assert.equal(isTerminalJournalState("OPEN"), false);
  assert.equal(isTerminalJournalState("RUNNING"), false);
  assert.deepEqual(journalTriggersForState("CLOSED"), ["outcome_recorded", "completed"]);
  assert.deepEqual(journalTriggersForState("CANCELLED"), ["outcome_recorded", "completed", "cancelled"]);
  assert.deepEqual(journalTriggersForState("OPEN"), []);
});

test("CF-D04: revoked -> anything refuses (TERMINAL); the durable revocation record survives restarts", () => {
  const dir = freshDir("oh-ordis-crevoke-");
  const s1 = new MissionSubscriptionStore({ stateDir: dir });
  s1.subscribe({ subscriptionId: "sub-1", principalId: "principal-a", scope: { missionId: "mission-1" }, triggerStates: ["outcome_recorded"] });
  const revoked = s1.revoke("sub-1", { revokedBy: "principal-a" });
  assert.equal(revoked.state, "revoked");
  assert.ok(revoked.revocation);
  assert.ok(Number.isFinite(revoked.revocation.revokedAt), "durable revokedAt");
  assert.equal(revoked.revocation.revokedBy, "principal-a");
  const gate = s1.deliveryGate("sub-1", { triggerState: "outcome_recorded" });
  assert.equal(gate.ok, false);
  assert.match(gate.reason ?? "", /NEVER deliver/);
  assert.throws(() => s1.markDelivered("sub-1"), /NOT allowed/);
  const again = s1.revoke("sub-1", { revokedBy: "principal-a" });
  assert.equal(again.state, "revoked");
  assert.throws(() => s1.revoke("sub-1", { revokedBy: "someone-else" }), /TERMINAL/);
  const s2 = new MissionSubscriptionStore({ stateDir: dir });
  assert.equal(s2.get("sub-1")?.state, "revoked");
  assert.equal(s2.get("sub-1")?.revocation?.revokedBy, "principal-a");
  assert.equal(s2.deliveryGate("sub-1", { triggerState: "outcome_recorded" }).ok, false);
});

test("CF-D04: active -> delivered is terminal (no duplicate notification — D-INT-4)", () => {
  const dir = freshDir("oh-ordis-cdelivered-");
  const s = new MissionSubscriptionStore({ stateDir: dir });
  s.subscribe({ subscriptionId: "sub-1", principalId: "principal-a", scope: { objectiveId: "obj-1" }, triggerStates: ["completed"] });
  s.markDelivered("sub-1");
  const gate = s.deliveryGate("sub-1", { triggerState: "completed" });
  assert.equal(gate.ok, false);
  assert.match(gate.reason ?? "", /TERMINAL/);
  assert.throws(() => s.revoke("sub-1", { revokedBy: "principal-a" }), /NOT allowed/);
});

// ============================================================================
// NotificationDelivery — CF-D04 correlation + D-W06 provenance
// ============================================================================

test("CF-D04/D-INT-4: the delivery correlation is stable across retries AND restarts (dedup, no duplicate outbound)", () => {
  const dir = freshDir("oh-ordis-cdel-");
  const ds1 = new NotificationDeliveryStore({ stateDir: dir });
  const input = { subscriptionId: "sub-1", sourceEventId: "ev-1", destinationRef: "dest-a", missionId: "mission-1" };
  const d1 = ds1.receiveEvent(input);
  assert.equal(d1.state, "event_received");
  const retry = ds1.receiveEvent(input);
  assert.equal(retry.deliveryId, d1.deliveryId);
  assert.equal(retry.state, "event_received");
  const ds2 = new NotificationDeliveryStore({ stateDir: dir });
  const afterRestart = ds2.receiveEvent(input);
  assert.equal(afterRestart.deliveryId, d1.deliveryId, "deliveryId stable across restarts");
  assert.equal(ds2.listForSubscription("sub-1").length, 1, "no duplicate delivery record");
  assert.equal(afterRestart.destinationRef, "dest-a");
  assert.equal(afterRestart.sourceEventId, "ev-1");
});

test("D-W06.2/D-CE-10: acknowledged REQUIRES AUTHORITATIVE PROVENANCE (a fabricated evidence string REFUSES)", () => {
  const dir = freshDir("oh-ordis-cstates-");
  const ds0 = new NotificationDeliveryStore({ stateDir: dir });
  const d0 = ds0.receiveEvent({ subscriptionId: "sub-1", sourceEventId: "ev-10", destinationRef: "dest-a", missionId: "mission-1" });
  ds0.reserve(d0.deliveryId);
  ds0.markSent(d0.deliveryId);
  // (a) NO transport observer port => fail closed (internal coherence is NOT provenance)
  assert.throws(
    () => ds0.acknowledge(d0.deliveryId, { kind: "transport-receipt", ref: "ev-10", correlatedTo: "sourceEventId" }),
    /authoritative transport observation port/,
  );
  // (b) the ACTUAL transport did NOT confirm => refuse (never a caller assertion)
  const ds1 = new NotificationDeliveryStore({ stateDir: dir, transportObserver: transportObserver({ observed: false, reason: "no transport receipt observed" }) });
  assert.throws(
    () => ds1.acknowledge(d0.deliveryId, { kind: "transport-receipt", ref: "ev-10", correlatedTo: "sourceEventId" }),
    /did NOT confirm/,
  );
  // (c) the transport observed, but the claimed evidence does NOT MATCH
  // the observed evidence => refuse (internal coherence is NOT provenance)
  const ds2 = new NotificationDeliveryStore({ stateDir: dir, transportObserver: transportObserver({ observed: true, evidence: { kind: "transport-receipt", ref: "ev-10", correlatedTo: "sourceEventId" } }) });
  assert.throws(
    () => ds2.acknowledge(d0.deliveryId, { kind: "FABRICATED-kind", ref: "ev-10", correlatedTo: "sourceEventId" }),
    /does NOT MATCH the observed transport evidence/,
  );
  // (d) a bare uncorrelated string refuses BEFORE provenance (CF-D04 correlation)
  const ds3 = new NotificationDeliveryStore({ stateDir: dir, transportObserver: transportObserver({ observed: true, evidence: { kind: "transport-receipt", ref: "ev-10", correlatedTo: "sourceEventId" } }) });
  assert.throws(
    () => ds3.acknowledge(d0.deliveryId, { kind: "receipt", ref: "some-random-string", correlatedTo: "sourceEventId" }),
    /NOT correlated to sourceEventId/,
  );
  // (e) the OBSERVED + CORRELATED + MATCHING evidence acknowledges
  const ds4 = new NotificationDeliveryStore({ stateDir: dir, transportObserver: transportObserver({ observed: true, evidence: { kind: "transport-receipt", ref: "ev-10", correlatedTo: "sourceEventId" } }) });
  const acked = ds4.acknowledge(d0.deliveryId, { kind: "transport-receipt", ref: "ev-10", correlatedTo: "sourceEventId" });
  assert.equal(acked.state, "acknowledged");
  assert.ok(Number.isFinite(acked.ackAt), "durable ackAt");
  assert.equal(acked.transportEvidence?.ref, "ev-10");
  // idempotent on the SAME evidence; a CONFLICTING evidence fails closed
  assert.equal(ds4.acknowledge(d0.deliveryId, { kind: "transport-receipt", ref: "ev-10", correlatedTo: "sourceEventId" }).state, "acknowledged");
  assert.throws(
    () => ds4.acknowledge(d0.deliveryId, { kind: "other", ref: d0.deliveryId, correlatedTo: "deliveryId" }),
    /DIFFERENT evidence/,
  );
  // (f) the transport observer throws => fail closed (never smoothed);
  // a FRESH delivery (case (e) acknowledged the shared record)
  const ds5 = new NotificationDeliveryStore({ stateDir: dir, transportObserver: { observe: () => { throw new Error("transport unreachable"); } } });
  const d6 = ds5.receiveEvent({ subscriptionId: "sub-1", sourceEventId: "ev-11", destinationRef: "dest-a", missionId: "mission-1" });
  ds5.reserve(d6.deliveryId);
  ds5.markSent(d6.deliveryId);
  assert.throws(
    () => ds5.acknowledge(d6.deliveryId, { kind: "transport-receipt", ref: "ev-11", correlatedTo: "sourceEventId" }),
    /transport observation failed/,
  );
});

test("D-CE-10: delivery_uncertain => recovery/intervention, NEVER a blind resend", () => {
  const dir = freshDir("oh-ordis-cuncertain-");
  const ds = new NotificationDeliveryStore({ stateDir: dir });
  const d = ds.receiveEvent({ subscriptionId: "sub-1", sourceEventId: "ev-20", destinationRef: "dest-a", missionId: "mission-1" });
  ds.reserve(d.deliveryId);
  ds.markSent(d.deliveryId);
  const uncertain = ds.markUncertain(d.deliveryId);
  assert.equal(uncertain.state, "delivery_uncertain");
  assert.equal(ds.requiresIntervention(d.deliveryId), true);
  const resend = ds.canResend(d.deliveryId);
  assert.equal(resend.ok, false);
  assert.match(resend.reason ?? "", /blind resend/);
  assert.equal(ds.markUncertain(d.deliveryId).state, "delivery_uncertain");
});

test("CF-D04: re-send discipline — only delivery_reserved may (re-)send with the SAME identity (TS-8 pattern)", () => {
  const dir = freshDir("oh-ordis-cresend-");
  const ds = new NotificationDeliveryStore({ stateDir: dir });
  const d1 = ds.receiveEvent({ subscriptionId: "sub-1", sourceEventId: "ev-30", destinationRef: "dest-a", missionId: "mission-1" });
  const early = ds.canResend(d1.deliveryId);
  assert.equal(early.ok, false);
  assert.match(early.reason ?? "", /reserve the delivery identity/);
  ds.reserve(d1.deliveryId);
  assert.equal(ds.canResend(d1.deliveryId).ok, true);
  ds.markSent(d1.deliveryId);
  const dup = ds.canResend(d1.deliveryId);
  assert.equal(dup.ok, false);
  assert.match(dup.reason ?? "", /duplicate outbound/);
  assert.throws(() => ds.reserve(d1.deliveryId), /NOT allowed/);
});

test("D-CE-10: restart distinguishes the states (no smoothing; uncertainty stays uncertain)", () => {
  const dir = freshDir("oh-ordis-crestart-states-");
  const ds1 = new NotificationDeliveryStore({ stateDir: dir });
  const d = ds1.receiveEvent({ subscriptionId: "sub-1", sourceEventId: "ev-40", destinationRef: "dest-a", missionId: "mission-1" });
  ds1.reserve(d.deliveryId);
  ds1.markUncertain(d.deliveryId);
  const ds2 = new NotificationDeliveryStore({ stateDir: dir });
  const reloaded = ds2.get(d.deliveryId);
  assert.equal(reloaded?.state, "delivery_uncertain", "the uncertain state is NOT smoothed across the restart");
  assert.equal(ds2.requiresIntervention(d.deliveryId), true);
  assert.equal(ds2.canResend(d.deliveryId).ok, false);
});
