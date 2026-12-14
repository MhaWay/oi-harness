// SPEC-D001 Tranche D — S-C targeted tests: MissionSubscription +
// NotificationDelivery (CF-D04) + D-CE-10 / D-INT-4. Node --test; repo
// conventions (node:test + assert/strict + tmpdir cleanup). NO conditional
// skips; NO synthetic success evidence (D-INT-7).

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MissionSubscriptionStore,
  NotificationDeliveryStore,
} from "../src/ordis-collaboration.ts";

const tmps: string[] = [];
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

function freshDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmps.push(d);
  return d;
}

// ============================================================================
// MissionSubscription — durable, scoped, revocable (CF-D04 terminal)
// ============================================================================

test("CF-D04: subscription survives a restart; deliveryGate requires the CURRENT authority", () => {
  const dir = freshDir("oh-ordis-csub-");
  const s1 = new MissionSubscriptionStore({ stateDir: dir });
  const sub = s1.subscribe({ subscriptionId: "sub-1", principalId: "principal-a", scope: { missionId: "mission-1" }, triggerStates: ["outcome_recorded", "completed"] });
  assert.equal(sub.state, "active");
  assert.equal(sub.authorityCheckRequired, true, "authorityCheckRequired frozen true (D-05c)");
  const gate = s1.deliveryGate("sub-1", { triggerState: "outcome_recorded", currentAuthorityVerified: true });
  assert.equal(gate.ok, true);
  // RESTART: a NEW store instance over the SAME directory.
  const s2 = new MissionSubscriptionStore({ stateDir: dir });
  assert.equal(s2.get("sub-1")?.state, "active");
  // D-05c: WITHOUT a verified CURRENT authority the delivery refuses.
  const noAuth = s2.deliveryGate("sub-1", { triggerState: "outcome_recorded", currentAuthorityVerified: false });
  assert.equal(noAuth.ok, false);
  assert.match(noAuth.reason ?? "", /CURRENT-authority/);
  // a trigger outside the subscription vocabulary refuses
  const wrongTrigger = s2.deliveryGate("sub-1", { triggerState: "decision_committed", currentAuthorityVerified: true });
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

test("CF-D04: revoked -> anything refuses (TERMINAL); the durable revocation record survives restarts", () => {
  const dir = freshDir("oh-ordis-crevoke-");
  const s1 = new MissionSubscriptionStore({ stateDir: dir });
  s1.subscribe({ subscriptionId: "sub-1", principalId: "principal-a", scope: { missionId: "mission-1" }, triggerStates: ["outcome_recorded"] });
  const revoked = s1.revoke("sub-1", { revokedBy: "principal-a" });
  assert.equal(revoked.state, "revoked");
  assert.ok(revoked.revocation);
  assert.ok(Number.isFinite(revoked.revocation.revokedAt), "durable revokedAt");
  assert.equal(revoked.revocation.revokedBy, "principal-a");
  // a revoked subscription NEVER delivers
  const gate = s1.deliveryGate("sub-1", { triggerState: "outcome_recorded", currentAuthorityVerified: true });
  assert.equal(gate.ok, false);
  assert.match(gate.reason ?? "", /NEVER deliver/);
  // revoked -> delivered refuses (terminal)
  assert.throws(() => s1.markDelivered("sub-1"), /NOT allowed/);
  // identical re-revoke is idempotent; a conflicting re-revoke fails closed
  const again = s1.revoke("sub-1", { revokedBy: "principal-a" });
  assert.equal(again.state, "revoked");
  assert.throws(() => s1.revoke("sub-1", { revokedBy: "someone-else" }), /TERMINAL/);
  // RESTART: the revocation record is durable.
  const s2 = new MissionSubscriptionStore({ stateDir: dir });
  assert.equal(s2.get("sub-1")?.state, "revoked");
  assert.equal(s2.get("sub-1")?.revocation?.revokedBy, "principal-a");
  assert.equal(s2.deliveryGate("sub-1", { triggerState: "outcome_recorded", currentAuthorityVerified: true }).ok, false);
});

test("CF-D04: active -> delivered is terminal (no duplicate notification — D-INT-4)", () => {
  const dir = freshDir("oh-ordis-cdelivered-");
  const s = new MissionSubscriptionStore({ stateDir: dir });
  s.subscribe({ subscriptionId: "sub-1", principalId: "principal-a", scope: { objectiveId: "obj-1" }, triggerStates: ["completed"] });
  s.markDelivered("sub-1");
  const gate = s.deliveryGate("sub-1", { triggerState: "completed", currentAuthorityVerified: true });
  assert.equal(gate.ok, false);
  assert.match(gate.reason ?? "", /TERMINAL/);
  // delivered -> revoked refuses (terminal)
  assert.throws(() => s.revoke("sub-1", { revokedBy: "principal-a" }), /NOT allowed/);
});

// ============================================================================
// NotificationDelivery — CF-D04 correlation + D-CE-10 states
// ============================================================================

test("CF-D04/D-INT-4: the delivery correlation is stable across retries AND restarts (dedup, no duplicate outbound)", () => {
  const dir = freshDir("oh-ordis-cdel-");
  const ds1 = new NotificationDeliveryStore({ stateDir: dir });
  const input = { subscriptionId: "sub-1", sourceEventId: "ev-1", destinationRef: "dest-a", missionId: "mission-1" };
  const d1 = ds1.receiveEvent(input);
  assert.equal(d1.state, "event_received");
  // RETRY: the same (subscriptionId, sourceEventId) returns the SAME identity.
  const retry = ds1.receiveEvent(input);
  assert.equal(retry.deliveryId, d1.deliveryId);
  assert.equal(retry.state, "event_received");
  // RESTART: a NEW store instance over the SAME directory.
  const ds2 = new NotificationDeliveryStore({ stateDir: dir });
  const afterRestart = ds2.receiveEvent(input);
  assert.equal(afterRestart.deliveryId, d1.deliveryId, "deliveryId stable across restarts");
  assert.equal(ds2.listForSubscription("sub-1").length, 1, "no duplicate delivery record");
  assert.equal(afterRestart.destinationRef, "dest-a");
  assert.equal(afterRestart.sourceEventId, "ev-1");
});

test("D-CE-10: the five delivery states are distinguished; acknowledged REQUIRES transport-correlated evidence", () => {
  const dir = freshDir("oh-ordis-cstates-");
  const ds = new NotificationDeliveryStore({ stateDir: dir });
  const d = ds.receiveEvent({ subscriptionId: "sub-1", sourceEventId: "ev-10", destinationRef: "dest-a", missionId: "mission-1" });
  assert.equal(d.state, "event_received");
  // event_received -> delivery_reserved
  const reserved = ds.reserve(d.deliveryId);
  assert.equal(reserved.state, "delivery_reserved");
  assert.ok(Number.isFinite(reserved.reservedAt));
  // delivery_reserved -> sent
  const sent = ds.markSent(d.deliveryId);
  assert.equal(sent.state, "sent");
  assert.ok(Number.isFinite(sent.sentAt));
  // sent -> acknowledged REQUIRES correlated evidence
  assert.throws(
    () => ds.acknowledge(d.deliveryId, undefined as never),
    /requires transport evidence/,
  );
  // a bare string alone is NOT sufficient (uncorrelated ref refuses)
  assert.throws(
    () => ds.acknowledge(d.deliveryId, { kind: "receipt", ref: "some-random-string", correlatedTo: "sourceEventId" }),
    /NOT correlated to sourceEventId/,
  );
  assert.throws(
    () => ds.acknowledge(d.deliveryId, { kind: "receipt", ref: "another-random-string", correlatedTo: "deliveryId" }),
    /NOT correlated to deliveryId/,
  );
  // the CORRELATED evidence acknowledges (correlated to sourceEventId)
  const acked = ds.acknowledge(d.deliveryId, { kind: "transport-receipt", ref: "ev-10", correlatedTo: "sourceEventId" });
  assert.equal(acked.state, "acknowledged");
  assert.ok(Number.isFinite(acked.ackAt), "durable ackAt");
  assert.equal(acked.transportEvidence?.ref, "ev-10");
  // idempotent on the SAME evidence; a CONFLICTING evidence fails closed
  assert.equal(ds.acknowledge(d.deliveryId, { kind: "transport-receipt", ref: "ev-10", correlatedTo: "sourceEventId" }).state, "acknowledged");
  assert.throws(
    () => ds.acknowledge(d.deliveryId, { kind: "other", ref: d.deliveryId, correlatedTo: "deliveryId" }),
    /DIFFERENT evidence/,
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
  // idempotent on an already-uncertain delivery
  assert.equal(ds.markUncertain(d.deliveryId).state, "delivery_uncertain");
});

test("CF-D04: re-send discipline — only delivery_reserved may (re-)send with the SAME identity (TS-8 pattern)", () => {
  const dir = freshDir("oh-ordis-cresend-");
  const ds = new NotificationDeliveryStore({ stateDir: dir });
  // event_received must reserve first
  const d1 = ds.receiveEvent({ subscriptionId: "sub-1", sourceEventId: "ev-30", destinationRef: "dest-a", missionId: "mission-1" });
  const early = ds.canResend(d1.deliveryId);
  assert.equal(early.ok, false);
  assert.match(early.reason ?? "", /reserve the delivery identity/);
  // delivery_reserved: the idempotent re-send path (SAME identity)
  ds.reserve(d1.deliveryId);
  assert.equal(ds.canResend(d1.deliveryId).ok, true);
  // sent/acknowledged: duplicate outbound without dedup evidence refuses (R-8)
  ds.markSent(d1.deliveryId);
  const dup = ds.canResend(d1.deliveryId);
  assert.equal(dup.ok, false);
  assert.match(dup.reason ?? "", /duplicate outbound/);
  // backward transitions refuse (fail closed)
  assert.throws(() => ds.reserve(d1.deliveryId), /NOT allowed/);
});

test("D-CE-10: restart distinguishes the states (no smoothing; uncertainty stays uncertain)", () => {
  const dir = freshDir("oh-ordis-crestart-states-");
  const ds1 = new NotificationDeliveryStore({ stateDir: dir });
  const d = ds1.receiveEvent({ subscriptionId: "sub-1", sourceEventId: "ev-40", destinationRef: "dest-a", missionId: "mission-1" });
  ds1.reserve(d.deliveryId);
  ds1.markUncertain(d.deliveryId);
  // RESTART
  const ds2 = new NotificationDeliveryStore({ stateDir: dir });
  const reloaded = ds2.get(d.deliveryId);
  assert.equal(reloaded?.state, "delivery_uncertain", "the uncertain state is NOT smoothed across the restart");
  assert.equal(ds2.requiresIntervention(d.deliveryId), true);
  assert.equal(ds2.canResend(d.deliveryId).ok, false);
});
