// D-W06-R (PRE_SEND_GATE_AND_CORRELATED_RECEIPT, P0) — FOCUSED WITNESS.
//
// sendNotification() previously (a) enqueued BEFORE verifying the delivery
// state machine allowed the send, (b) SWALLOWED the markSent() exception
// into a false success, and (c) indexed the transport receipts per
// DESTINATION — so two deliveries to the SAME session lacked independent
// evidence (a receipt for one delivery could corroborate ANOTHER).
// D-W06-R: the PRE-SEND GATE verifies, BEFORE the enqueue, in order:
//   (a) a valid RESERVATION; (b) the CURRENT subscription is active
//   (host-derived CURRENT-authority re-verification — the SAME verification
//   the subscription delivery gate performs; a caller-supplied boolean
//   authorizes NOTHING); (c) the destination is AUTHORIZED; (d) the
//   delivery STATE allows the transition (the EXISTING #deliveries state
//   machine); (e) DEDUP (this deliveryId was not already sent). ANY
//   failure REFUSES (fail closed; audited; the enqueue NEVER happens).
//   markSent() exceptions are REFLECTED (never swallowed into a false
//   success; the delivery goes to recovery/intervention instead). The
//   receipt is correlated to the SINGLE delivery (keyed by deliveryId —
//   NOT the destination). Enqueue attests LOCAL ACCEPTANCE only — NEVER
//   user reading.
//
// PROVES (REAL stores + REAL runtime; the transport is the ONLY double —
// the SAME deliverToSession seam the gateway wires):
//   1  two deliveries to the SAME destination yield two INDEPENDENT
//      receipts; a delivery transitioned WITHOUT a transport enqueue can
//      NEVER be acknowledged (the receipt correlates to its OWN delivery);
//   2  a terminal / not-validly-reserved / uncertain delivery is REFUSED
//      BEFORE the enqueue; a markSent() exception is REFLECTED (a
//      fault-injected state refusal is never a false success);
//   3  an inactive (revoked/delivered) subscription, a broken correlation,
//      an unverifiable principal, an unauthorized destination and an
//      unwired surface all refuse (fail closed; audited; no enqueue);
//   4  the enqueue attests LOCAL acceptance (the receipt is "enqueue:...";
//      the state is "sent", NEVER "acknowledged" — user reading is NEVER
//      inferred; the acknowledgement is a SEPARATE transport-observed step).
//
// D-FCL-04 adaptation (disclosed): gate (c) is STRENGTHENED -- the
// destination must BELONG to the subscription principal (the host-derived
// governed core context session; existence alone authorizes NOTHING), so
// the SUCCESS-path rig destinations below are the principal's OWN governed
// core context sessions. The gate ORDER, the refusal classes, the receipt
// correlation, the fault injections and the audit counts are UNCHANGED.
//
// TEST FILE ONLY — no production file is touched. Node
// --experimental-strip-types discipline: NO enums, NO namespaces, NO
// constructor parameter properties. NO conditional skips.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionsStore, GrantsStore } from "@o-harness/core";
import { PresenceGateway } from "../src/presence-gateway.ts";
import { OrdisIntegration } from "../src/ordis-integration.ts";

const tmps: string[] = [];
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });
function tmpDir(tag: string): string {
  const d = mkdtempSync(join(tmpdir(), "oi-d06r-" + tag + "-"));
  tmps.push(d);
  return d;
}

// ============================================================================
// The rig — the ords-d-witness wiredRig pattern REUSED (REAL GrantsStore +
// REAL SessionsStore + REAL PresenceGateway + REAL OrdisIntegration). NO
// governed launch is driven here: the chat bridge refuses loudly if it is
// EVER reached. The deliverToSession double is the SAME transport-level
// seam the gateway wires (chat.queue) — the ONLY double, NAMED + disclosed.
// ============================================================================
function d06rRig(dir: string, opts: { deliverToSession?: (sessionId: string, text: string) => void } = {}) {
  const grants = new GrantsStore(join(dir, "grants"));
  grants.grant("local", "fs.read");
  grants.grant("local", "fs.write");
  const sessions = new SessionsStore(join(dir, "sessions"));
  const chatBridge = async (sessionId: string, message: string): Promise<string> => {
    throw new Error("D-W06-R witness: the chat bridge must NEVER be reached (" + sessionId + ": " + message + ")");
  };
  const presence = new PresenceGateway({
    dataDir: dir,
    grants,
    chat: chatBridge,
    principalId: "p-d06r",
    ownerAuthorizations: ["fs.read", "fs.write"],
    principalPolicy: ["fs.read", "fs.write"],
    developmentOnly: true,
  });
  const auditNotes: Array<{ event: string; meta?: Record<string, unknown> }> = [];
  const audit = { note: (event: string, meta?: Record<string, unknown>) => { auditNotes.push({ event, meta }); } };
  const integrationOpts = {
    enabled: true,
    dataDir: dir,
    sessions,
    audit,
    grants,
    presence,
    ownerPrincipalId: "p-d06r",
    ownerAuthorizations: ["fs.read", "fs.write"],
    principalPolicy: ["fs.read", "fs.write"],
    delegationRemit: ["fs.read", "fs.write"],
    ...(opts.deliverToSession ? { deliverToSession: opts.deliverToSession } : {}),
  };
  // TWO-STAGE host flow: stage A bootstraps the identity (the anchor the
  // principal-context binding is checked against); stage B drives.
  const stageA = new OrdisIntegration(integrationOpts);
  const boot = stageA.bootstrapIdentity();
  const stageB = new OrdisIntegration(integrationOpts);
  const ctx = stageB.ensurePrincipalContext("p-d06r");
  return { integration: stageB, sessions, presence, auditNotes, boot, ctx };
}

function subscribe(integration: OrdisIntegration, tag: string) {
  const sub = integration.subscribeToMission({
    principalId: "p-d06r",
    scope: { objectiveId: "obj-d06r-" + tag },
    triggerStates: ["outcome_recorded"],
  });
  // subscribeToMission returns the record directly (the store validates
  // the scope + the trigger vocabulary; an unknown trigger refuses):
  assert.equal(sub.state, "active", "the subscription is created ACTIVE");
  return sub;
}

// ----------------------------------------------------------------------------
// 1 — receipts are correlated to the SINGLE delivery (independent evidence)
// ----------------------------------------------------------------------------
test("D-W06-R/1: two deliveries to the SAME destination carry INDEPENDENT receipts; a delivery transitioned WITHOUT a transport enqueue can NEVER be acknowledged (the receipt correlates to its OWN delivery)", () => {
  const dir = tmpDir("1");
  const enqueues: Array<{ sessionId: string; text: string }> = [];
  const rig = d06rRig(dir, { deliverToSession: (sessionId, text) => { enqueues.push({ sessionId, text }); } });
  assert.equal(rig.boot.ok, true, "the host-driven bootstrap created the identity");
  assert.equal(rig.ctx.ok, true, "the principal context is bound (the CURRENT-authority re-verification has an ACTIVE binding)");
  const integration = rig.integration;
  const sub = subscribe(integration, "1");
  // D-FCL-04 adaptation (disclosed): the destination is the principal's
  // OWN governed core context session -- the existence of a session alone
  // does NOT prove belonging to the subscription principal anymore.
  assert.ok(rig.ctx.ok, "the principal context is bound (the destination attribution has an ACTIVE binding)");
  const destSessionId = rig.ctx.ok ? rig.ctx.value.coreContextSessionId : "";
  const dest = "session:" + destSessionId;

  // d1 + d2: the SAME subscription, the SAME destination, DIFFERENT source
  // events (the CF-D04 dedup is per (subscription, sourceEvent)):
  const d1 = integration.receiveNotificationEvent({ subscriptionId: sub.subscriptionId, sourceEventId: "ev-d06r-1", destinationRef: dest, missionId: "m-d06r" });
  const d2 = integration.receiveNotificationEvent({ subscriptionId: sub.subscriptionId, sourceEventId: "ev-d06r-2", destinationRef: dest, missionId: "m-d06r" });
  integration.reserveDelivery(d1.deliveryId);
  integration.reserveDelivery(d2.deliveryId);

  // d1 sends through the REAL transport seam (the receipt attests the
  // enqueue — LOCAL acceptance only):
  const s1 = integration.sendNotification(d1.deliveryId);
  assert.equal(s1.ok, true, "the reserved delivery to an authorized destination sends: " + (s1.ok ? "" : s1.reason));
  const r1 = s1.ok ? s1.value.receipt : "";
  assert.match(r1, /^enqueue:/, "the receipt attests the ENQUEUE (local acceptance) — NOT user reading");

  // d2 is transitioned to "sent" WITHOUT the transport enqueue (the
  // forged-sent path — the state machine ALLOWS the transition, but the
  // transport NEVER enqueued it):
  integration.markDeliverySent(d2.deliveryId);

  // D-W06-R: d2's acknowledgement FAILS — the receipt is correlated to
  // the SINGLE delivery; d1's receipt (the SAME destination) NEVER
  // authorizes d2:
  assert.throws(
    () => integration.acknowledgeDelivery(d2.deliveryId, { kind: "webui-api-transport", ref: d2.sourceEventId, correlatedTo: "sourceEventId" }),
    /did NOT confirm|no transport receipt/,
    "BYPASS: a forged 'sent' WITHOUT a transport receipt can NEVER be acknowledged — the receipt correlates to the SINGLE delivery (D-W06-R)",
  );

  // d1 acknowledges through ITS OWN receipt:
  const a1 = integration.acknowledgeNotification(d1.deliveryId);
  assert.equal(a1.ok, true, "d1 acknowledges through its OWN transport receipt: " + (a1.ok ? "" : a1.reason));
  assert.equal(integration.deliveries.get(d1.deliveryId)?.state, "acknowledged");

  // A SECOND properly-sent delivery to the SAME destination carries an
  // INDEPENDENT receipt (the map is keyed by the deliveryId, NOT the
  // destination — the first receipt is NOT overwritten):
  const d3 = integration.receiveNotificationEvent({ subscriptionId: sub.subscriptionId, sourceEventId: "ev-d06r-3", destinationRef: dest, missionId: "m-d06r" });
  integration.reserveDelivery(d3.deliveryId);
  const s3 = integration.sendNotification(d3.deliveryId);
  assert.equal(s3.ok, true, "the second delivery sends: " + (s3.ok ? "" : s3.reason));
  const r3 = s3.ok ? s3.value.receipt : "";
  assert.notEqual(r3, r1, "two deliveries to the SAME destination carry INDEPENDENT receipts");
  const a3 = integration.acknowledgeNotification(d3.deliveryId);
  assert.equal(a3.ok, true, "the second delivery acknowledges through ITS OWN receipt: " + (a3.ok ? "" : a3.reason));
  assert.equal(integration.deliveries.get(d3.deliveryId)?.state, "acknowledged");

  // exactly TWO enqueues (d1 + d3) — d2's forged transition enqueued
  // NOTHING, and both receipts survived independently:
  assert.equal(enqueues.length, 2, "exactly the TWO real sends enqueued");
  assert.ok(enqueues.every((e) => e.sessionId === destSessionId), "both enqueues hit the authorized destination session");
});

// ----------------------------------------------------------------------------
// 2 — the pre-send gate: terminal / not-validly-reserved / uncertain refuse
//      BEFORE the enqueue; markSent() exceptions are REFLECTED
// ----------------------------------------------------------------------------
test("D-W06-R/2: a terminal / not-validly-reserved / uncertain delivery is REFUSED BEFORE the enqueue; a markSent() exception is REFLECTED (never swallowed into a false success)", () => {
  const dir = tmpDir("2");
  const enqueues: Array<{ sessionId: string; text: string }> = [];
  // FAULT INJECTION (disclosed): when the notification text carries a
  // delivery id in the `injected` set, the transport double forces the
  // state machine to delivery_uncertain DURING the enqueue — markSent will
  // then REFUSE the transition. The injection drives the PUBLIC surface
  // only (markDeliveryUncertain is a passthrough).
  const injected = new Set<string>();
  let integ: OrdisIntegration | null = null;
  const deliverToSession = (sessionId: string, text: string): void => {
    enqueues.push({ sessionId, text });
    const m = /\(delivery ([^)]+)\)/.exec(text);
    if (m && integ && injected.has(m[1])) {
      integ.markDeliveryUncertain(m[1]);
    }
  };
  const rig = d06rRig(dir, { deliverToSession });
  integ = rig.integration;
  const integration = rig.integration;
  const sub = subscribe(integration, "2");
  // D-FCL-04 adaptation (disclosed): the principal's OWN governed core
  // context session (the destination attribution).
  assert.ok(rig.ctx.ok, "the principal context is bound");
  const dest = "session:" + (rig.ctx.ok ? rig.ctx.value.coreContextSessionId : "");

  // (a) NO valid reservation (event_received): refused BEFORE the enqueue:
  const d1 = integration.receiveNotificationEvent({ subscriptionId: sub.subscriptionId, sourceEventId: "ev-d06r-10", destinationRef: dest, missionId: "m-d06r" });
  const r1 = integration.sendNotification(d1.deliveryId);
  assert.equal(r1.ok, false, "an UNreserved delivery is refused (the reservation precedes any send)");
  assert.match((r1.ok ? "" : r1.reason), /NO valid reservation/);
  assert.equal(enqueues.length, 0, "the enqueue NEVER happened");
  assert.ok(rig.auditNotes.some((a) => a.event === "ordis.notify.refused"), "the refusal is audited");

  // (b) reserved -> sent; a RE-send of the SAME delivery is refused
  // (the state machine: sent>send NOT allowed — dedup):
  integration.reserveDelivery(d1.deliveryId);
  const s1 = integration.sendNotification(d1.deliveryId);
  assert.equal(s1.ok, true, "the reserved delivery sends: " + (s1.ok ? "" : s1.reason));
  assert.equal(enqueues.length, 1, "exactly ONE enqueue");
  const s2 = integration.sendNotification(d1.deliveryId);
  assert.equal(s2.ok, false, "a RE-send of an already-sent delivery is REFUSED (duplicate outbound)");
  assert.equal(enqueues.length, 1, "NO second enqueue (the gate refuses BEFORE the enqueue)");

  // (c) delivery_uncertain: refused (NEVER a blind resend):
  const d3 = integration.receiveNotificationEvent({ subscriptionId: sub.subscriptionId, sourceEventId: "ev-d06r-11", destinationRef: dest, missionId: "m-d06r" });
  integration.reserveDelivery(d3.deliveryId);
  integration.markDeliveryUncertain(d3.deliveryId);
  const s3 = integration.sendNotification(d3.deliveryId);
  assert.equal(s3.ok, false, "an UNCERTAIN delivery is refused (recovery/intervention, never a blind resend)");
  assert.equal(enqueues.length, 1, "NO enqueue for the uncertain delivery");

  // (d) markSent() exception REFLECTED (fault injection during the
  // enqueue): the state refusal is NEVER swallowed into a false success:
  const d4 = integration.receiveNotificationEvent({ subscriptionId: sub.subscriptionId, sourceEventId: "ev-d06r-12", destinationRef: dest, missionId: "m-d06r" });
  integration.reserveDelivery(d4.deliveryId);
  injected.add(d4.deliveryId);
  const s4 = integration.sendNotification(d4.deliveryId);
  assert.equal(s4.ok, false, "the refused sent transition is REFLECTED — never a false success (D-W06-R)");
  assert.match((s4.ok ? "" : s4.reason), /state machine REFUSED/);
  assert.equal(integration.deliveries.get(d4.deliveryId)?.state, "delivery_uncertain", "the delivery ends in recovery/intervention — NOT 'sent'");
  assert.equal(integration.deliveryRequiresIntervention(d4.deliveryId), true);
  assert.ok(rig.auditNotes.some((a) => a.event === "ordis.notify.state_refused"), "the state refusal is audited");
  // NO receipt for the faulted delivery (its acknowledgement fails closed):
  const a4 = integration.acknowledgeNotification(d4.deliveryId);
  assert.equal(a4.ok, false, "the faulted delivery has NO transport receipt — the acknowledgement fails closed");
  assert.equal(enqueues.length, 2, "the transport enqueue happened once (the transport accepted) — but the state refusal is REFLECTED, not smoothed");
});

// ----------------------------------------------------------------------------
// 3 — inactive subscription / broken correlation / unresolvable principal /
//      unauthorized destination / unwired surface: all refuse, audited,
//      and NEVER enqueue
// ----------------------------------------------------------------------------
test("D-W06-R/3: an inactive (revoked/delivered) subscription, a broken correlation, an unverifiable principal, an unauthorized destination and an unwired surface all REFUSE (fail closed; audited; no enqueue)", () => {
  const dir = tmpDir("3");
  const enqueues: Array<{ sessionId: string; text: string }> = [];
  const rig = d06rRig(dir, { deliverToSession: (sessionId, text) => { enqueues.push({ sessionId, text }); } });
  const integration = rig.integration;
  const dest = "session:" + rig.sessions.create("d06r dest3", undefined).id;
  const refusals: string[] = [];
  const expectRefusal = (label: string, res: { ok: boolean; reason?: string }, pattern: RegExp): void => {
    assert.equal(res.ok, false, label + " — refused");
    const reason = res.ok ? "" : String(res.reason ?? "");
    assert.match(reason, pattern, label + " — the refusal reason is specific");
    refusals.push(label);
  };

  // (a) a REVOKED subscription (TERMINAL — CF-D04):
  const sub2 = subscribe(integration, "3a");
  const dv2 = integration.receiveNotificationEvent({ subscriptionId: sub2.subscriptionId, sourceEventId: "ev-d06r-20", destinationRef: dest, missionId: "m-d06r" });
  integration.reserveDelivery(dv2.deliveryId);
  const revoked = integration.revokeSubscription(sub2.subscriptionId, { revokedBy: "p-d06r" });
  assert.equal(revoked.state, "revoked", "the subscription is revoked (TERMINAL)");
  expectRefusal("revoked subscription", integration.sendNotification(dv2.deliveryId), /TERMINAL/);

  // (b) a DELIVERED subscription (TERMINAL — no duplicate notification):
  const sub3 = subscribe(integration, "3b");
  integration.subscriptions.markDelivered(sub3.subscriptionId);
  const dv3 = integration.receiveNotificationEvent({ subscriptionId: sub3.subscriptionId, sourceEventId: "ev-d06r-21", destinationRef: dest, missionId: "m-d06r" });
  integration.reserveDelivery(dv3.deliveryId);
  expectRefusal("delivered subscription", integration.sendNotification(dv3.deliveryId), /TERMINAL/);

  // (c) a BROKEN correlation (the delivery's subscription does NOT exist):
  const dvg = integration.receiveNotificationEvent({ subscriptionId: "sub-ghost-d06r", sourceEventId: "ev-d06r-22", destinationRef: dest, missionId: "m-d06r" });
  integration.reserveDelivery(dvg.deliveryId);
  expectRefusal("broken subscription correlation", integration.sendNotification(dvg.deliveryId), /does NOT exist/);

  // (d) an UNRESOLVABLE principal (the CURRENT-authority re-verification
  // fails closed — a caller-supplied boolean authorizes NOTHING):
  const subG = integration.subscribeToMission({ principalId: "p-d06r-ghost", scope: { objectiveId: "obj-d06r-ghost" }, triggerStates: ["outcome_recorded"] });
  assert.equal(subG.state, "active", "the ghost subscription is created (subscribe itself does NOT resolve the principal)");
  const dvh = integration.receiveNotificationEvent({ subscriptionId: subG.subscriptionId, sourceEventId: "ev-d06r-23", destinationRef: dest, missionId: "m-d06r" });
  integration.reserveDelivery(dvh.deliveryId);
  expectRefusal("unresolvable principal", integration.sendNotification(dvh.deliveryId), /CURRENT-authority/);

  // (e) unauthorized destinations (an ACTIVE subscription — the gate
  // reaches the destination check only for an ACTIVE subscription):
  const sub4 = subscribe(integration, "3e");
  const dvB1 = integration.receiveNotificationEvent({ subscriptionId: sub4.subscriptionId, sourceEventId: "ev-d06r-24", destinationRef: "channel:telegram-d06r", missionId: "m-d06r" });
  integration.reserveDelivery(dvB1.deliveryId);
  expectRefusal("non-session destination", integration.sendNotification(dvB1.deliveryId), /not a session surface/);
  const dvB2 = integration.receiveNotificationEvent({ subscriptionId: sub4.subscriptionId, sourceEventId: "ev-d06r-25", destinationRef: "session:", missionId: "m-d06r" });
  integration.reserveDelivery(dvB2.deliveryId);
  expectRefusal("empty destination session", integration.sendNotification(dvB2.deliveryId), /empty destination/);
  const dvB3 = integration.receiveNotificationEvent({ subscriptionId: sub4.subscriptionId, sourceEventId: "ev-d06r-26", destinationRef: "session:no-such-session-d06r", missionId: "m-d06r" });
  integration.reserveDelivery(dvB3.deliveryId);
  expectRefusal("nonexistent destination session", integration.sendNotification(dvB3.deliveryId), /does not exist/);

  // NO enqueue for ANY refusal:
  assert.equal(enqueues.length, 0, "the gate refuses BEFORE the enqueue — NOTHING was enqueued");
  // every refusal audited (SEVEN in this rig: revoked + delivered +
  // broken correlation + unresolvable principal + 3 destinations):
  const refusedNotes = rig.auditNotes.filter((a) => a.event === "ordis.notify.refused");
  assert.equal(refusedNotes.length, 7, "every refusal is audited (ordis.notify.refused)");

  // (f) the delivery surface UNWIRED (fail closed):
  const dirF = tmpDir("3f");
  const rigF = d06rRig(dirF); // NO deliverToSession
  const integrationF = rigF.integration;
  const subF = subscribe(integrationF, "3f");
  // D-FCL-04 adaptation (disclosed): the principal's OWN governed core
  // context session -- the refusal under test is the UNWIRED surface
  // (destination attribution passes; the transport is absent).
  assert.ok(rigF.ctx.ok, "the principal context is bound");
  const destF = "session:" + (rigF.ctx.ok ? rigF.ctx.value.coreContextSessionId : "");
  const dvF = integrationF.receiveNotificationEvent({ subscriptionId: subF.subscriptionId, sourceEventId: "ev-d06r-27", destinationRef: destF, missionId: "m-d06r" });
  integrationF.reserveDelivery(dvF.deliveryId);
  expectRefusal("unwired delivery surface", integrationF.sendNotification(dvF.deliveryId), /not wired/);
});

// ----------------------------------------------------------------------------
// 4 — the enqueue attests LOCAL ACCEPTANCE, NOT user reading
// ----------------------------------------------------------------------------
test("D-W06-R/4: enqueue attests LOCAL acceptance — the receipt is 'enqueue:...', the state is 'sent' (NEVER 'acknowledged'), and the acknowledgement is a SEPARATE transport-observed step", () => {
  const dir = tmpDir("4");
  const enqueues: Array<{ sessionId: string; text: string }> = [];
  const rig = d06rRig(dir, { deliverToSession: (sessionId, text) => { enqueues.push({ sessionId, text }); } });
  const integration = rig.integration;
  const sub = subscribe(integration, "4");
  // D-FCL-04 adaptation (disclosed): the principal's OWN governed core
  // context session (the destination attribution).
  assert.ok(rig.ctx.ok, "the principal context is bound");
  const dest = "session:" + (rig.ctx.ok ? rig.ctx.value.coreContextSessionId : "");
  const d1 = integration.receiveNotificationEvent({ subscriptionId: sub.subscriptionId, sourceEventId: "ev-d06r-30", destinationRef: dest, missionId: "m-d06r" });

  // BEFORE any send: NO transport receipt -> the acknowledgement fails
  // closed (the caller's claimed evidence authorizes NOTHING):
  const a0 = integration.acknowledgeNotification(d1.deliveryId);
  assert.equal(a0.ok, false, "no transport receipt — the acknowledgement fails closed");

  integration.reserveDelivery(d1.deliveryId);
  const s1 = integration.sendNotification(d1.deliveryId);
  assert.equal(s1.ok, true, "the send succeeds: " + (s1.ok ? "" : s1.reason));
  const receipt = s1.ok ? s1.value.receipt : "";
  assert.match(receipt, /^enqueue:/, "the receipt attests the ENQUEUE — LOCAL acceptance only");
  assert.equal(integration.deliveries.get(d1.deliveryId)?.state, "sent", "the state is 'sent' — NOT 'acknowledged' (user reading is NEVER inferred)");
  assert.equal(enqueues.length, 1, "the enqueue happened exactly once");
  assert.ok(rig.auditNotes.some((a) => a.event === "ordis.notify.sent"), "the send is audited");

  // the acknowledgement is a SEPARATE step, derived from the transport
  // receipt (the runtime's transport observer independently confirms it):
  const a1 = integration.acknowledgeNotification(d1.deliveryId);
  assert.equal(a1.ok, true, "the acknowledgement succeeds through the transport receipt: " + (a1.ok ? "" : a1.reason));
  assert.equal(integration.deliveries.get(d1.deliveryId)?.state, "acknowledged");
});
