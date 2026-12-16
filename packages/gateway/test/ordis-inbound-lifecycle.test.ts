// SPEC-E001 / CONTRACT-FREEZE-E001 — Tranche E — S-B targeted tests: the
// DURABLE INBOUND LIFECYCLE (E-N04 / E-CF03) — processing claims, dedup,
// persistence and recovery. Node --test; repo conventions (node:test +
// assert/strict + tmpdir cleanup). NO conditional skips.
//
// Coverage:
//   - development_only_opt_in REQUIRED + legacy_default PRESERVE
//   - claim exclusivity + durability (E-CE07 / E-CF03)
//   - retransmission does NOT duplicate a mission (E-CE07)
//   - ack ONLY after durable persistence (E-CF03; canAcknowledgeInbound)
//   - the lifecycle state sequence bound to the EXISTING primitives (E-N04)
//   - the claim is durable BEFORE the cognitive turn (E-CF03 / E-CE08)
//   - every post-restart state maps to the correct frozen action
//     (E-CE08 / E-CE09; cross-checked against postRestartAction)
//   - NO blind replay / NO automatic resume (E-CE09)
//   - delivery correlation + evidence discipline (E-CF04 / E-N05)
//   - stop() TERMINAL, ownership conserved (E-CE12)

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChannelIdentityBindingStore, normalizeChannelInbound } from "../src/ordis-channels.ts";
import { PresenceEventLog, PresenceWakeLedger } from "@o-harness/core";
import type { ChannelIdentityBinding, NotificationDelivery } from "@o-harness/core";
import {
  InboundLifecycle,
  ProcessingClaimStore,
  validateProcessingClaim,
} from "../src/ordis-inbound-lifecycle.ts";
import type { InboundLifecycleOptions } from "../src/ordis-inbound-lifecycle.ts";
import { canAcknowledgeInbound, postRestartAction } from "../src/ordis-channel-runtime.ts";
import type { ProcessingClaim } from "../src/ordis-channel-runtime.ts";

const tmps: string[] = [];
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

function freshDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmps.push(d);
  return d;
}

function verifiedBinding(dir: string, channelId = "ch-1", principalId = "principal-a"): ChannelIdentityBinding {
  const store = new ChannelIdentityBindingStore({ stateDir: dir });
  store.create({ channelId, channelKind: "private", verificationSource: "pairing" });
  store.verify(channelId, { principalId, verificationSource: "pairing" });
  return store.requireVerified(channelId)!;
}

function inbound(binding: ChannelIdentityBinding, text: string, dedupKey: string) {
  return normalizeChannelInbound({ binding, text, dedupKey });
}

function claimsFile(dir: string): string {
  return join(dir, "claims", "ordis-inbound-claims.json");
}

function makeLifecycle(dir: string, over: Partial<InboundLifecycleOptions> = {}): InboundLifecycle {
  const log = over.eventLog ?? new PresenceEventLog({ stateDir: join(dir, "log") });
  return new InboundLifecycle({
    enabled: true,
    eventLog: log,
    stateDir: join(dir, "claims"),
    ...over,
    eventLog: log,
  });
}

function delivery(over: Partial<NotificationDelivery> = {}): NotificationDelivery {
  return {
    schemaVersion: "notification-delivery-v1",
    deliveryId: "dlv-1",
    subscriptionId: "sub-1",
    sourceEventId: "evt-1",
    destinationRef: "dest-1",
    missionId: "mission-1",
    state: "event_received",
    createdAt: 1,
    updatedAt: 1,
    ...over,
  };
}

/** Drive the EXISTING wake ledger through the authorized ACT chain so the
 *  mission is ADMITTED (launch_reserved) — the mission-admitted derivation
 *  consults the ledger BY VALUE (NO second admission store). */
function admitMission(ledger: PresenceWakeLedger, eventId: string, coalescenceKey: string, missionId: string) {
  const rec = ledger.reserve({ eventId, coalescenceKey, watchId: "watch-1" });
  ledger.commitProposal(rec.wakeId, {
    schemaVersion: "evaluation-result-v1",
    wakeId: rec.wakeId,
    kind: "ACT_PROPOSAL",
    reason: "reply to the authenticated inbound",
    proposedMission: { task: "reply" },
    evaluatedAt: 100,
  });
  ledger.commitDecision(rec.wakeId, {
    schemaVersion: "authorized-decision-v1",
    wakeId: rec.wakeId,
    kind: "ACT",
    authorized: true,
    gateReason: "gate passed",
    checksPassed: { authority: true, budget: true, objectiveReplay: true, ceiling: true },
    launchBinding: {
      schemaVersion: "mission-launch-reservation-v1",
      wakeId: rec.wakeId,
      missionId,
      revalidationMarker: "reval-1",
      reservedAt: 101,
    },
    decidedAt: 102,
  });
  return ledger.reserveLaunch(rec.wakeId, {
    schemaVersion: "mission-launch-reservation-v1",
    wakeId: rec.wakeId,
    missionId,
    revalidationMarker: "reval-1",
    reservedAt: 103,
  });
}

// ============================================================================
// 1. development_only_opt_in REQUIRED + legacy_default PRESERVE
// ============================================================================

test("opt-in: enabled !== true => EVERY mutator refuses; NO durable record is written; reads stay available", async () => {
  const dir = freshDir("oh-e-sb-optin-");
  const log = new PresenceEventLog({ stateDir: join(dir, "log") });
  const lc = new InboundLifecycle({ enabled: false, eventLog: log, stateDir: join(dir, "claims") });
  assert.equal(lc.enabled, false);
  const binding = verifiedBinding(dir);
  const input = inbound(binding, "opt-in probe", "dk-optin");
  assert.throws(() => lc.ingest(input), /development_only_opt_in REQUIRED/);
  assert.throws(() => lc.reserveProcessing("evt-x", "principal-a"), /development_only_opt_in REQUIRED/);
  await assert.rejects(() => lc.runGovernedTurn("evt-x"), /development_only_opt_in REQUIRED/);
  assert.throws(() => lc.markResponsePersisted("evt-x"), /development_only_opt_in REQUIRED/);
  assert.throws(() => lc.markIndeterminate("evt-x"), /development_only_opt_in REQUIRED/);
  assert.throws(() => lc.observeDelivery("evt-x", delivery()), /development_only_opt_in REQUIRED/);
  // legacy_default PRESERVE: the opt-in OFF writes NOTHING durable
  assert.equal(existsSync(claimsFile(dir)), false);
  // read-only derivation stays available (observability, NO behaviour change)
  assert.equal(lc.lifecycleState("evt-unknown"), "authenticated");
  // with the opt-in ON the same lifecycle works
  const lc2 = new InboundLifecycle({ enabled: true, eventLog: log, stateDir: join(dir, "claims") });
  const res = lc2.ingest(input);
  assert.equal(res.state, "persisted_deduplicated");
  assert.equal(res.acknowledged, true);
});

// ============================================================================
// 2. Claim exclusivity + durability (E-CE07 / E-CF03)
// ============================================================================

test("claim: EXCLUSIVE per event identity (a second reservation NEVER creates a second claim) + DURABLE across restarts", () => {
  const dir = freshDir("oh-e-sb-claim-");
  const lc = makeLifecycle(dir);
  const binding = verifiedBinding(dir);
  const r1 = lc.ingest(inbound(binding, "first", "dk-claim-1"));
  const acquired1 = lc.reserveProcessing(r1.eventId, "principal-a");
  assert.equal(acquired1.acquired, true);
  assert.equal(acquired1.claim.claimState, "reserved");
  assert.equal(acquired1.state, "processing_reserved");
  // EXCLUSIVE: the SAME event identity returns the SAME claim, creates NOTHING
  const acquired2 = lc.reserveProcessing(r1.eventId, "principal-a");
  assert.equal(acquired2.acquired, false);
  assert.equal(acquired2.claim.claimId, acquired1.claim.claimId);
  assert.equal(acquired2.claim.claimedAt, acquired1.claim.claimedAt);
  // a DIFFERENT event gets its OWN claim
  const r2 = lc.ingest(inbound(binding, "second", "dk-claim-2"));
  const acquired3 = lc.reserveProcessing(r2.eventId, "principal-a");
  assert.equal(acquired3.acquired, true);
  assert.notEqual(acquired3.claim.claimId, acquired1.claim.claimId);
  // DURABLE: the store file holds exactly ONE claim per event identity
  const file = JSON.parse(readFileSync(claimsFile(dir), "utf8"));
  assert.equal(file.claims.filter((c: { eventId: string }) => c.eventId === r1.eventId).length, 1);
  assert.equal(file.claims.filter((c: { eventId: string }) => c.eventId === r2.eventId).length, 1);
  // RESTART durability: a FRESH claim-store instance reads the durable claims
  const freshStore = new ProcessingClaimStore({ stateDir: join(dir, "claims") });
  const reloaded = freshStore.claimFor(r1.eventId);
  assert.ok(reloaded, "the claim survives a restart (atomicWrite durability)");
  assert.equal(reloaded?.claimId, acquired1.claim.claimId);
  assert.equal(freshStore.claimFor("evt-never-seen"), null);
});

test("claim store: corrupt / duplicated records FAIL CLOSED (never silently restart empty)", () => {
  const dir = freshDir("oh-e-sb-corrupt-");
  mkdirSync(join(dir, "claims"), { recursive: true });
  // unreadable file => corruption (fail closed)
  writeFileSync(claimsFile(dir), "{ not json", "utf8");
  const s1 = new ProcessingClaimStore({ stateDir: join(dir, "claims") });
  assert.throws(() => s1.claimFor("x"), /fail closed/);
  // a duplicated claim record for ONE event identity is corruption (exclusive)
  const dir2 = freshDir("oh-e-sb-dup-");
  mkdirSync(join(dir2, "claims"), { recursive: true });
  const dup: ProcessingClaim = {
    schemaVersion: "processing-claim-v1",
    eventId: "evt-dup",
    claimId: "claim:evt-dup",
    claimState: "reserved",
    claimedAt: 1,
    principalId: "principal-a",
  };
  writeFileSync(
    join(dir2, "claims", "ordis-inbound-claims.json"),
    JSON.stringify({ version: 1, savedAt: 1, claims: [dup, { ...dup }], deliveries: [] }),
    "utf8",
  );
  const s2 = new ProcessingClaimStore({ stateDir: join(dir2, "claims") });
  assert.throws(() => s2.claimFor("evt-dup"), /DUPLICATE claim/);
  // a malformed claim record fails closed too
  const dir3 = freshDir("oh-e-sb-shape-");
  mkdirSync(join(dir3, "claims"), { recursive: true });
  writeFileSync(
    join(dir3, "claims", "ordis-inbound-claims.json"),
    JSON.stringify({ version: 1, savedAt: 1, claims: [{ schemaVersion: "wrong" }], deliveries: [] }),
    "utf8",
  );
  const s3 = new ProcessingClaimStore({ stateDir: join(dir3, "claims") });
  assert.throws(() => s3.claimFor("x"), /record invalid/);
});

// ============================================================================
// 3. Retransmission does NOT duplicate a mission (E-CE07)
// ============================================================================

test("retransmission: dedup hit => NO second event, NO second handler notification, NO second wake (E-CE07)", () => {
  const dir = freshDir("oh-e-sb-retrans-");
  const wakeLedger = new PresenceWakeLedger({ stateDir: join(dir, "wake") });
  const lc = makeLifecycle(dir, { wakeLedger });
  const receipts: Array<{ eventId: string; dedupKey: string; state: string }> = [];
  const reg = lc.receive((receipt) => receipts.push(receipt));
  assert.equal(reg.registered, true);
  const binding = verifiedBinding(dir);
  const input = inbound(binding, "hello", "dk-retrans");
  const acks: Array<{ duplicate: boolean }> = [];
  const r1 = lc.ingest(input, { onAcknowledge: (a) => acks.push(a) });
  const r2 = lc.ingest(input, { onAcknowledge: (a) => acks.push(a) }); // RETRANSMISSION
  assert.equal(r1.duplicate, false);
  assert.equal(r2.duplicate, true);
  assert.equal(r2.eventId, r1.eventId, "a retransmission maps to the SAME event identity");
  // the handler is notified EXACTLY ONCE per event identity
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].eventId, r1.eventId);
  assert.equal(receipts[0].state, "persisted_deduplicated");
  // NOTHING was appended for the retransmission
  assert.equal(acks.length, 2, "the ack receipt gate fires for both deliveries (marked duplicate)");
  assert.equal(acks[1].duplicate, true);
  // the wake reservation is IDEMPOTENT on (eventId, watchId): the
  // retransmission NEVER reserves a second wake => NO second mission
  const w1 = wakeLedger.reserve({ eventId: r1.eventId, coalescenceKey: "channel:ch-1", watchId: "watch-1" });
  const w2 = wakeLedger.reserve({ eventId: r1.eventId, coalescenceKey: "channel:ch-1", watchId: "watch-1" });
  assert.equal(w1.wakeId, w2.wakeId);
  assert.equal(wakeLedger.list().length, 1);
  // the claim stays exclusive across the retransmission
  const c1 = lc.reserveProcessing(r1.eventId, "principal-a");
  const c2 = lc.reserveProcessing(r2.eventId, "principal-a");
  assert.equal(c1.acquired, true);
  assert.equal(c2.acquired, false);
  assert.equal(c2.claim.claimId, c1.claim.claimId);
});

// ============================================================================
// 4. Ack ONLY after durable persistence (E-CF03)
// ============================================================================

test("ack: the acknowledgement fires ONLY after durable persistence; a persistence failure acknowledges NOTHING", () => {
  const dir = freshDir("oh-e-sb-ack-");
  const log = new PresenceEventLog({ stateDir: join(dir, "log") });
  const lc = new InboundLifecycle({ enabled: true, eventLog: log, stateDir: join(dir, "claims") });
  const binding = verifiedBinding(dir);
  let persistedAtAck: boolean | null = null;
  const res = lc.ingest(inbound(binding, "ack test", "dk-ack"), {
    onAcknowledge: (receipt) => {
      // the gate is re-checked against the DURABLE log at ack time
      persistedAtAck = log.get(receipt.eventId) !== null;
      assert.equal(receipt.schemaVersion, "inbound-ack-receipt-v1");
    },
  });
  assert.equal(persistedAtAck, true, "ack AFTER durable persistence (E-CF03)");
  assert.equal(res.acknowledged, true);
  // the frozen gate itself refuses an early ack
  assert.equal(canAcknowledgeInbound(false), false);
  assert.equal(canAcknowledgeInbound(true), true);
  // a persistence failure acknowledges NOTHING (fail closed)
  const log2 = new PresenceEventLog({
    stateDir: join(dir, "log2"),
    failPoint: (op) => { if (op === "append:fsync:event") throw new Error("simulated fsync failure"); },
  });
  const lc2 = new InboundLifecycle({ enabled: true, eventLog: log2, stateDir: join(dir, "claims2") });
  let ackCalled = false;
  assert.throws(
    () => lc2.ingest(inbound(binding, "fail", "dk-fail"), { onAcknowledge: () => { ackCalled = true; } }),
    /durable append failed/,
  );
  assert.equal(ackCalled, false, "NO ack without durability");
});

// ============================================================================
// 5. Unverified / revoked binding refuses BEFORE persistence (fail closed)
// ============================================================================

test("ingest: the frozen normalizer refuses an unverified/revoked binding; the normalized shape is untrusted + governed", () => {
  const dir = freshDir("oh-e-sb-unverified-");
  const store = new ChannelIdentityBindingStore({ stateDir: dir });
  store.create({ channelId: "ch-u", channelKind: "private", verificationSource: "pairing" });
  // unverified => NO principal binding => refuse governed ingestion
  assert.throws(
    () => normalizeChannelInbound({ binding: store.get("ch-u")!, text: "x", dedupKey: "dk-u" }),
    /NO principal binding/,
  );
  store.verify("ch-u", { principalId: "principal-a", verificationSource: "pairing" });
  store.revoke("ch-u", { revokedBy: "host-operator" });
  // revoked => terminal refusal
  assert.throws(
    () => normalizeChannelInbound({ binding: store.get("ch-u")!, text: "x", dedupKey: "dk-u2" }),
    /refuse governed ingestion/,
  );
  // the frozen normalized shape: payload.untrusted true + governed true
  const binding = verifiedBinding(dir);
  const normalized = normalizeChannelInbound({ binding, text: "t", dedupKey: "dk-n" });
  assert.equal((normalized.payload as { untrusted: boolean }).untrusted, true);
  assert.equal(normalized.governed, true);
  assert.equal(normalized.source.kind, "user");
});

// ============================================================================
// 6. The lifecycle state sequence (E-N04) — bound to the EXISTING primitives
// ============================================================================

test("states: authenticated -> persisted_deduplicated -> processing_reserved -> governed_turn -> response_persisted -> delivery_observed|delivery_indeterminate", async () => {
  const dir = freshDir("oh-e-sb-states-");
  const turnStarts: string[] = [];
  const lc = makeLifecycle(dir, {
    governedTurn: async (ctx) => { turnStarts.push(ctx.eventId); },
  });
  const binding = verifiedBinding(dir);
  // entry milestone: authenticated inbound, NOT yet durably persisted
  assert.equal(lc.lifecycleState("evt-never-seen"), "authenticated");
  // persisted (event log)
  const r1 = lc.ingest(inbound(binding, "state sequence", "dk-states"));
  assert.equal(lc.lifecycleState(r1.eventId), "persisted_deduplicated");
  // reserved processing (exclusive durable claim)
  lc.reserveProcessing(r1.eventId, "principal-a");
  assert.equal(lc.lifecycleState(r1.eventId), "processing_reserved");
  // governed cognitive turn (the claim turn_started is durable BEFORE the turn)
  await lc.runGovernedTurn(r1.eventId);
  assert.equal(lc.lifecycleState(r1.eventId), "governed_turn");
  assert.deepEqual(turnStarts, [r1.eventId]);
  // correlated + persisted response
  lc.markResponsePersisted(r1.eventId);
  assert.equal(lc.lifecycleState(r1.eventId), "response_persisted");
  // a platform API acceptance ("sent") is NOT a delivery observation (E-CF04)
  lc.observeDelivery(r1.eventId, delivery({ sourceEventId: r1.eventId, state: "sent", sentAt: 5 }));
  assert.equal(lc.lifecycleState(r1.eventId), "response_persisted", "sent stays in_flight");
  // transport-correlated acknowledgement => delivery_observed
  lc.observeDelivery(r1.eventId, delivery({
    sourceEventId: r1.eventId,
    state: "acknowledged",
    transportEvidence: { kind: "webhook", ref: "tx-1", correlatedTo: "sourceEventId" },
    ackAt: 6,
  }));
  assert.equal(lc.lifecycleState(r1.eventId), "delivery_observed");
  // a SECOND event ends indeterminate (E-CE09)
  const r2 = lc.ingest(inbound(binding, "state sequence 2", "dk-states2"));
  lc.reserveProcessing(r2.eventId, "principal-a");
  await lc.runGovernedTurn(r2.eventId);
  lc.observeDelivery(r2.eventId, delivery({ sourceEventId: r2.eventId, state: "delivery_uncertain" }));
  assert.equal(lc.lifecycleState(r2.eventId), "delivery_indeterminate");
});

// ============================================================================
// 7. The claim is durable BEFORE the cognitive turn; restart recovery
//    distinguishes "potentially started" from "certainly not started"
// ============================================================================

test("turn: the claim turn_started is DURABLE before the turn; restart => explicit_uncertainty_no_replay; NO blind replay (E-CF03/E-CE08/E-CE09)", async () => {
  const dir = freshDir("oh-e-sb-turn-");
  const log = new PresenceEventLog({ stateDir: join(dir, "log") });
  let seenInHook: ProcessingClaim | null = null;
  const lc = new InboundLifecycle({
    enabled: true,
    eventLog: log,
    stateDir: join(dir, "claims"),
    governedTurn: async (ctx) => {
      // INSIDE the turn, a FRESH reader of the durable store sees the
      // turn_started claim (durability BEFORE the cognitive turn).
      const fresh = new ProcessingClaimStore({ stateDir: join(dir, "claims") });
      seenInHook = fresh.claimFor(ctx.eventId);
    },
  });
  const binding = verifiedBinding(dir);
  const r1 = lc.ingest(inbound(binding, "turn durability", "dk-turn"));
  lc.reserveProcessing(r1.eventId, "principal-a");
  await lc.runGovernedTurn(r1.eventId);
  assert.equal(seenInHook?.claimState, "turn_started", "the claim was durable before the turn started");
  // RESTART: a NEW instance reads the durable claim and derives the frozen
  // action — processing was POTENTIALLY started => explicit uncertainty
  const lc2 = new InboundLifecycle({ enabled: true, eventLog: log, stateDir: join(dir, "claims") });
  const rec = lc2.recoverPostRestart(r1.eventId);
  assert.equal(rec.claim?.claimState, "turn_started");
  assert.equal(rec.action, "explicit_uncertainty_no_replay");
  assert.equal(rec.mayProcess, false, "automatic_resume FORBIDDEN");
  // NO blind replay: the started turn is NEVER re-run
  await assert.rejects(() => lc2.runGovernedTurn(r1.eventId), /NEVER blind-replayed/);
});

// ============================================================================
// 8. Post-restart action matrix (E-CE08/E-CE09) — cross-checked against the
//    FROZEN postRestartAction helper
// ============================================================================

test("recovery: persisted + processing CERTAINLY not started => revalidate_and_maybe_process (the ONLY mayProcess action)", () => {
  const dir = freshDir("oh-e-sb-rec-none-");
  const lc = makeLifecycle(dir);
  const binding = verifiedBinding(dir);
  const r1 = lc.ingest(inbound(binding, "recovery none", "dk-rec-none"));
  // no claim, no admission => revalidate and maybe process
  const rec = lc.recoverPostRestart(r1.eventId);
  assert.equal(rec.action, "revalidate_and_maybe_process");
  assert.equal(rec.mayProcess, true);
  assert.equal(rec.claim, null);
  // claim reserved => processing CERTAINLY not started => same action
  lc.reserveProcessing(r1.eventId, "principal-a");
  const rec2 = lc.recoverPostRestart(r1.eventId);
  assert.equal(rec2.claim?.claimState, "reserved");
  assert.equal(rec2.action, "revalidate_and_maybe_process");
  assert.equal(rec2.mayProcess, true);
  // cross-check against the FROZEN helper (one rule, never reimplemented)
  assert.equal(rec2.action, postRestartAction(rec2.claim, false, false, false));
});

test("recovery: processing POTENTIALLY started => explicit uncertainty (or recover_original_delivery WITH send evidence) — NEVER a blind replay", () => {
  const dir = freshDir("oh-e-sb-rec-started-");
  const log = new PresenceEventLog({ stateDir: join(dir, "log") });
  const lc = new InboundLifecycle({
    enabled: true,
    eventLog: log,
    stateDir: join(dir, "claims"),
    governedTurn: async () => { /* the turn ran, then the "crash" */ },
  });
  const binding = verifiedBinding(dir);
  const r1 = lc.ingest(inbound(binding, "recovery started", "dk-rec-started"));
  lc.reserveProcessing(r1.eventId, "principal-a");
  return lc.runGovernedTurn(r1.eventId).then(() => {
    // NO send evidence => explicit uncertainty, NO blind replay
    const rec = lc.recoverPostRestart(r1.eventId);
    assert.equal(rec.action, "explicit_uncertainty_no_replay");
    assert.equal(rec.mayProcess, false);
    assert.equal(rec.evidence.sendEvidencePresent, false);
    // WITH send evidence (observer seam) => recover the ORIGINAL delivery
    const lc2 = new InboundLifecycle({
      enabled: true,
      eventLog: log,
      stateDir: join(dir, "claims"),
      recoveryObserver: { sendEvidencePresent: () => true },
    });
    const rec2 = lc2.recoverPostRestart(r1.eventId);
    assert.equal(rec2.action, "recover_original_delivery");
    assert.equal(rec2.evidence.sendEvidencePresent, true);
    // cross-check against the FROZEN helper
    assert.equal(rec2.action, postRestartAction(rec2.claim, false, false, true));
  });
});

test("recovery: mission already admitted => reuse_existing_mission_reference (wake ledger BY VALUE; NO second admission)", async () => {
  const dir = freshDir("oh-e-sb-rec-admitted-");
  const wakeLedger = new PresenceWakeLedger({ stateDir: join(dir, "wake") });
  const lc = makeLifecycle(dir, {
    wakeLedger,
    governedTurn: async () => { /* turn ran; the mission was admitted */ },
  });
  const binding = verifiedBinding(dir);
  const r1 = lc.ingest(inbound(binding, "recovery admitted", "dk-rec-admitted"));
  lc.reserveProcessing(r1.eventId, "principal-a");
  await lc.runGovernedTurn(r1.eventId);
  // the wake ledger carries the admitted mission (launch_reserved) for the
  // SAME event identity — derived BY VALUE, NO second admission store
  admitMission(wakeLedger, r1.eventId, "channel:ch-1", "mission-1");
  const rec = lc.recoverPostRestart(r1.eventId);
  assert.equal(rec.evidence.missionAdmitted, true);
  assert.equal(rec.action, "reuse_existing_mission_reference");
  assert.equal(rec.mayProcess, false);
  // cross-check against the FROZEN helper
  assert.equal(rec.action, postRestartAction(rec.claim, true, false, false));
});

test("recovery: response already persisted => recover_original_delivery; indeterminate claim => explicit uncertainty", async () => {
  const dir = freshDir("oh-e-sb-rec-response-");
  const lc = makeLifecycle(dir, {
    governedTurn: async () => { /* turn ran */ },
  });
  const binding = verifiedBinding(dir);
  const r1 = lc.ingest(inbound(binding, "recovery response", "dk-rec-response"));
  lc.reserveProcessing(r1.eventId, "principal-a");
  await lc.runGovernedTurn(r1.eventId);
  lc.markResponsePersisted(r1.eventId);
  // response persisted => recover the original delivery (NO resend)
  const rec = lc.recoverPostRestart(r1.eventId);
  assert.equal(rec.action, "recover_original_delivery");
  assert.equal(rec.evidence.responsePersisted, true);
  // an indeterminate claim (crash during the turn) => explicit uncertainty
  const r2 = lc.ingest(inbound(binding, "recovery indeterminate", "dk-rec-indet"));
  lc.reserveProcessing(r2.eventId, "principal-a");
  await lc.runGovernedTurn(r2.eventId);
  lc.markIndeterminate(r2.eventId, "simulated crash during the turn");
  const rec2 = lc.recoverPostRestart(r2.eventId);
  assert.equal(rec2.claim?.claimState, "indeterminate");
  assert.equal(rec2.action, "explicit_uncertainty_no_replay");
  assert.equal(rec2.mayProcess, false);
  // cross-check against the FROZEN helper
  assert.equal(rec2.action, postRestartAction(rec2.claim, false, false, false));
});

// ============================================================================
// 9. Recovery NEVER processes / resends (E-CE09; automatic_resume FORBIDDEN)
// ============================================================================

test("recovery is READ-ONLY: no handler re-notification, no log change, no claim mutation, no second turn", async () => {
  const dir = freshDir("oh-e-sb-readonly-");
  const log = new PresenceEventLog({ stateDir: join(dir, "log") });
  let handlerCalls = 0;
  let turnStarts = 0;
  const lc = new InboundLifecycle({
    enabled: true,
    eventLog: log,
    stateDir: join(dir, "claims"),
    governedTurn: async () => { turnStarts++; },
  });
  lc.receive(() => { handlerCalls++; });
  const binding = verifiedBinding(dir);
  const input = inbound(binding, "readonly recovery", "dk-readonly");
  const r1 = lc.ingest(input);
  lc.reserveProcessing(r1.eventId, "principal-a");
  await lc.runGovernedTurn(r1.eventId);
  assert.equal(handlerCalls, 1);
  assert.equal(turnStarts, 1);
  // simulate the restart
  const lc2 = new InboundLifecycle({
    enabled: true,
    eventLog: log,
    stateDir: join(dir, "claims"),
    governedTurn: async () => { turnStarts++; },
  });
  lc2.receive(() => { handlerCalls++; });
  const claimBytesBefore = readFileSync(claimsFile(dir), "utf8");
  const logLenBefore = log.list().length;
  // the recovery sweep is READ-ONLY
  const sweep = lc2.sweepPostRestart();
  assert.equal(sweep.length, 1);
  assert.equal(sweep[0].action, "explicit_uncertainty_no_replay");
  assert.equal(handlerCalls, 1, "recovery NEVER re-notifies the handler");
  assert.equal(turnStarts, 1, "recovery NEVER re-runs the turn (automatic_resume FORBIDDEN)");
  assert.equal(log.list().length, logLenBefore, "recovery NEVER mutates the event log");
  assert.equal(readFileSync(claimsFile(dir), "utf8"), claimBytesBefore, "recovery NEVER mutates the claims");
  // a retransmission is a dedup HIT and NEVER starts a second turn
  const r2 = lc2.ingest(input);
  assert.equal(r2.duplicate, true);
  await assert.rejects(() => lc2.runGovernedTurn(r2.eventId), /NEVER blind-replayed/);
  assert.equal(turnStarts, 1, "NO blind replay (E-CE09)");
});

// ============================================================================
// 10. Delivery correlation + evidence discipline (E-CF04 / E-N05)
// ============================================================================

test("observeDelivery: correlation preserved; acknowledged requires transport-correlated evidence; backward states fail closed", () => {
  const dir = freshDir("oh-e-sb-delivery-");
  const lc = makeLifecycle(dir, {
    governedTurn: async () => { /* turn ran */ },
  });
  const binding = verifiedBinding(dir);
  const r1 = lc.ingest(inbound(binding, "delivery discipline", "dk-delivery"));
  lc.reserveProcessing(r1.eventId, "principal-a");
  // a delivery correlated to ANOTHER event is refused (NO second identity)
  assert.throws(
    () => lc.observeDelivery(r1.eventId, delivery({ sourceEventId: "evt-other" })),
    /correlated to sourceEventId/,
  );
  // acknowledged WITHOUT transport-correlated evidence is refused (CF-D04)
  assert.throws(
    () => lc.observeDelivery(r1.eventId, delivery({ sourceEventId: r1.eventId, state: "acknowledged" })),
    /acknowledged requires/,
  );
  // a valid acknowledged delivery => delivery_observed (durable)
  lc.observeDelivery(r1.eventId, delivery({
    sourceEventId: r1.eventId,
    state: "acknowledged",
    transportEvidence: { kind: "webhook", ref: "tx-9", correlatedTo: "sourceEventId" },
    ackAt: 7,
  }));
  assert.equal(lc.lifecycleState(r1.eventId), "delivery_observed");
  // the observation is DURABLE: a fresh store instance reads it back
  const fresh = new ProcessingClaimStore({ stateDir: join(dir, "claims") });
  assert.equal(fresh.deliveryFor(r1.eventId)?.observed, "observed");
});

// ============================================================================
// 11. markIndeterminate discipline (E-CE08: persisted-unprocessed stays
//     distinguishable; an uncertain claim is terminal for the ladder)
// ============================================================================

test("markIndeterminate: ONLY from turn_started; a reserved claim is NEVER marked; an indeterminate claim is never advanced", async () => {
  const dir = freshDir("oh-e-sb-indet-");
  const lc = makeLifecycle(dir, {
    governedTurn: async () => { /* turn ran */ },
  });
  const binding = verifiedBinding(dir);
  const r1 = lc.ingest(inbound(binding, "indeterminate discipline", "dk-indet"));
  lc.reserveProcessing(r1.eventId, "principal-a");
  // a RESERVED claim (processing CERTAINLY not started) is NEVER marked
  // indeterminate — E-CE08 keeps the two cases distinguishable
  assert.throws(() => lc.markIndeterminate(r1.eventId), /only a turn_started claim/);
  assert.equal(lc.lifecycleState(r1.eventId), "processing_reserved");
  await lc.runGovernedTurn(r1.eventId);
  lc.markIndeterminate(r1.eventId, "simulated interruption");
  assert.equal(lc.lifecycleState(r1.eventId), "governed_turn", "the uncertainty is a RECOVERY concern, not a separate state");
  // the ladder is terminal for an indeterminate claim (NO blind replay)
  assert.throws(() => lc.markIndeterminate(r1.eventId), /only a turn_started claim/);
  assert.throws(() => lc.markResponsePersisted(r1.eventId), /NOT allowed/);
});

// ============================================================================
// 12. The governed seam is REQUIRED (NO second cognitive runtime; a pure
//     refusal leaves NO turn_started marker behind)
// ============================================================================

test("governed turn: no wired seam => refusal WITHOUT a durable turn_started marker (NO second cognitive runtime)", async () => {
  const dir = freshDir("oh-e-sb-noseam-");
  const lc = makeLifecycle(dir); // NO governedTurn hook
  const binding = verifiedBinding(dir);
  const r1 = lc.ingest(inbound(binding, "no seam", "dk-noseam"));
  lc.reserveProcessing(r1.eventId, "principal-a");
  await assert.rejects(() => lc.runGovernedTurn(r1.eventId), /NO second cognitive runtime/);
  // the refusal is pure: the claim STAYS reserved (certainly not started)
  assert.equal(lc.lifecycleState(r1.eventId), "processing_reserved");
  const fresh = new ProcessingClaimStore({ stateDir: join(dir, "claims") });
  assert.equal(fresh.claimFor(r1.eventId)?.claimState, "reserved");
});

// ============================================================================
// 13. stop() TERMINAL; ownership conserved (E-CE12)
// ============================================================================

test("stop(): TERMINAL — every mutator refuses afterwards; the claims stay durable for the NEW instance (E-CE12)", async () => {
  const dir = freshDir("oh-e-sb-stop-");
  const log = new PresenceEventLog({ stateDir: join(dir, "log") });
  const lc = new InboundLifecycle({
    enabled: true,
    eventLog: log,
    stateDir: join(dir, "claims"),
    governedTurn: async () => { /* turn ran */ },
  });
  const binding = verifiedBinding(dir);
  const r1 = lc.ingest(inbound(binding, "stop test", "dk-stop"));
  lc.reserveProcessing(r1.eventId, "principal-a");
  await lc.runGovernedTurn(r1.eventId);
  lc.stop();
  assert.equal(lc.stopped, true);
  lc.stop(); // idempotent
  const input = inbound(binding, "after stop", "dk-stop2");
  assert.throws(() => lc.ingest(input), /TERMINAL/);
  assert.throws(() => lc.reserveProcessing(r1.eventId, "principal-a"), /TERMINAL/);
  await assert.rejects(() => lc.runGovernedTurn(r1.eventId), /TERMINAL/);
  assert.throws(() => lc.markResponsePersisted(r1.eventId), /TERMINAL/);
  assert.throws(() => lc.observeDelivery(r1.eventId, delivery({ sourceEventId: r1.eventId })), /TERMINAL/);
  // ownership conserved: a NEW instance owns the store and reads the claims
  const lc2 = new InboundLifecycle({ enabled: true, eventLog: log, stateDir: join(dir, "claims") });
  const claim = lc2.claims.claimFor(r1.eventId);
  assert.ok(claim);
  assert.equal(claim.claimState, "turn_started");
});

// ============================================================================
// 14. The recovery sweep + the claim list (read surfaces, deterministic)
// ============================================================================

test("sweepPostRestart: every durable event in seq order maps to the correct frozen action", async () => {
  const dir = freshDir("oh-e-sb-sweep-");
  const lc = makeLifecycle(dir, {
    governedTurn: async () => { /* turn ran */ },
  });
  const binding = verifiedBinding(dir);
  // event A: ingested, never claimed => revalidate_and_maybe_process
  const a = lc.ingest(inbound(binding, "sweep a", "dk-sweep-a"));
  // event B: claimed + turn started => explicit_uncertainty_no_replay
  const b = lc.ingest(inbound(binding, "sweep b", "dk-sweep-b"));
  lc.reserveProcessing(b.eventId, "principal-a");
  await lc.runGovernedTurn(b.eventId);
  // event C: response persisted => recover_original_delivery
  const c = lc.ingest(inbound(binding, "sweep c", "dk-sweep-c"));
  lc.reserveProcessing(c.eventId, "principal-a");
  await lc.runGovernedTurn(c.eventId);
  lc.markResponsePersisted(c.eventId);
  const sweep = lc.sweepPostRestart();
  assert.equal(sweep.length, 3);
  const byEvent = new Map(sweep.map((s) => [s.eventId, s]));
  assert.equal(byEvent.get(a.eventId)?.action, "revalidate_and_maybe_process");
  assert.equal(byEvent.get(b.eventId)?.action, "explicit_uncertainty_no_replay");
  assert.equal(byEvent.get(c.eventId)?.action, "recover_original_delivery");
  // the claim list is deterministic (claimedAt then eventId)
  const claims = lc.claims.list();
  assert.equal(claims.length, 2);
  assert.ok(claims[0].claimedAt <= claims[1].claimedAt);
});

// ============================================================================
// 15. validateProcessingClaim — the frozen record shape is validated, never
//     extended (structural checks only)
// ============================================================================

test("validateProcessingClaim: the FROZEN ProcessingClaim shape is enforced (schemaVersion / eventId / claimId / claimState / claimedAt / principalId)", () => {
  const valid: ProcessingClaim = {
    schemaVersion: "processing-claim-v1",
    eventId: "evt-1",
    claimId: "claim:evt-1",
    claimState: "reserved",
    claimedAt: 1,
    principalId: "principal-a",
  };
  assert.equal(validateProcessingClaim(valid), null);
  assert.notEqual(validateProcessingClaim({ ...valid, schemaVersion: "other" }), null);
  assert.notEqual(validateProcessingClaim({ ...valid, eventId: "" }), null);
  assert.notEqual(validateProcessingClaim({ ...valid, claimId: "" }), null);
  assert.notEqual(validateProcessingClaim({ ...valid, claimState: "started" }), null);
  assert.notEqual(validateProcessingClaim({ ...valid, claimedAt: Number.NaN }), null);
  assert.notEqual(validateProcessingClaim({ ...valid, principalId: "" }), null);
  assert.notEqual(validateProcessingClaim(null), null);
  // the frozen claimState vocabulary is exhaustive
  for (const s of ["reserved", "turn_started", "response_persisted", "indeterminate"] as const) {
    assert.equal(validateProcessingClaim({ ...valid, claimState: s }), null, s);
  }
});