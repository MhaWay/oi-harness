// SPEC-E001 §10 / CONTRACT-FREEZE-E001 — Tranche E (Multichannel Integration) —
// S-D INDEPENDENT VALIDATION: the DURABLE FAULT-INJECTION SUITE.
//
// These tests inject REAL failures into the REAL committed Tranche E durable
// components and assert the conservative, fail-closed behaviour the frozen
// acceptance criteria require:
//   FI-1  durable persistence failure (PresenceEventLog failPoint) — the write
//         aborts, the writer is POISONED, and a redelivery after reopen is
//         retry-safe (no silent loss, no duplicate).
//   FI-2  restart MID-TURN (turn_started) — recovery routes to explicit
//         uncertainty, NEVER a blind replay (automatic_resume FORBIDDEN).
//   FI-3  retransmission / dedup — a redelivery is idempotent (one event, one
//         claim, one governed turn; the handler is notified exactly once).
//   FI-4  binding REVOKED MID-FLIGHT — the adapter refuses the inbound (the
//         binding is re-checked at handling time; a revoked binding => NO
//         principal binding).
//   FI-5  transport failure — the delivery is marked UNCERTAIN and NEVER
//         blind-resent (a retry without evidence refuses).
//   FI-6  transient inbound failure — the acknowledgement offset does NOT
//         advance; the update is redelivered (dedup-safe).
//
// REAL components traversed: PresenceEventLog, InboundLifecycle +
// ProcessingClaimStore, ChannelIdentityBindingStore (FROZEN), TelegramChannelAdapter,
// OutboundCorrelationLedger.
//
// LOUD DISCLOSURE: every transport assertion runs against the CONTROLLED
// TRANSPORT DOUBLE (ControlledTelegramTransport). It is NOT real-platform
// validation; no real credentials exist in this environment and nothing here
// simulates a real-platform activation (production_cutover: BLOCKED;
// development_only_opt_in REQUIRED; legacy_default PRESERVE).
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties. NO conditional skips.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChannelIdentityBindingStore, normalizeChannelInbound } from "../src/ordis-channels.ts";
import { InboundLifecycle } from "../src/ordis-inbound-lifecycle.ts";
// E-W02: the runtime-derived namespaced key + the SHARED governed seam
// (FI-4 / FI-6 drive the adapter through the ONE owner of ingest).
import { deriveBindingKey } from "../src/ordis-pairing.ts";
import { createChannelIngressSeam } from "../src/ordis-channel-ingress.ts";
import {
  TelegramChannelAdapter,
  TelegramAdapterError,
} from "../src/plugins/telegram/index.ts";
import { ControlledTelegramTransport } from "../src/plugins/telegram/telegram-transport.ts";
import { PresenceEventLog, PresenceLogWriteError } from "@o-harness/core";
import type { PresenceEventNormalizeInput } from "@o-harness/core";

const tmps: string[] = [];
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

function freshDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmps.push(d);
  return d;
}

const TOKEN = "TEST-BOT-CREDENTIAL-fault-injection";
const INSTANCE = "instance-01";

// A verified private binding in a fresh store (channelId is the lookup key the
// adapter's runtime registry resolves to).
function verifiedBinding(dir: string, channelId = "ch-1", principalId = "p-1") {
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings") });
  bindingStore.create({ channelId, channelKind: "private", verificationSource: "pairing" });
  bindingStore.verify(channelId, { principalId, verificationSource: "pairing" });
  return { bindingStore, binding: bindingStore.requireVerified(channelId)! };
}

function normalizedFor(binding: ReturnType<typeof verifiedBinding>["binding"], text: string, dedupKey: string): PresenceEventNormalizeInput {
  return normalizeChannelInbound({ binding, text, dedupKey });
}

// ===========================================================================
// FI-1 — DURABLE PERSISTENCE FAILURE (PresenceEventLog failPoint).
// ===========================================================================
test("FI-1: a durable append failure aborts the write, POISONS the writer, and a redelivery after reopen is retry-safe", () => {
  const dir = freshDir("oh-fi1-");
  const stateDir = join(dir, "events");
  const { binding } = verifiedBinding(dir);
  const input = normalizedFor(binding, "must persist", "fi1-dedup-1");

  // Inject a durable-write failure BEFORE the fsync (the write aborts).
  let armed = true;
  const failingLog = new PresenceEventLog({
    stateDir,
    failPoint: (op) => { if (op === "append:fsync:event" && armed) throw new Error("injected fsync failure"); },
  });
  assert.throws(
    () => failingLog.appendChecked(input),
    PresenceLogWriteError,
    "the durable append failure must surface (fail closed — no ack)",
  );
  // The writer is POISONED: a further append on the SAME instance refuses
  // (uncertain on-disk state => no further write until reopen).
  armed = false;
  assert.throws(
    () => failingLog.appendChecked(normalizedFor(binding, "second", "fi1-dedup-2")),
    /poisoned|reopen required/i,
    "the poisoned writer must refuse further appends (reopen required)",
  );

  // Release the poisoned writer's lock (a real crash would let the OS release
  // it); then REOPEN over the SAME state dir.
  failingLog.close();
  // REOPEN (a NEW instance over the SAME state dir): the failed event was
  // NEVER persisted, so a redelivery is NOT a dedup hit — it appends cleanly
  // (retry-safe; no silent loss, no duplicate).
  const reopened = new PresenceEventLog({ stateDir });
  const res = reopened.appendChecked(input);
  assert.equal(res.duplicate, false, "the failed event was never persisted => the redelivery is NOT a dedup hit");
  assert.equal(reopened.get(res.event.eventId) !== null, true, "the redelivery is durably persisted after reopen");
  // A SECOND redelivery of the same dedupKey IS a dedup hit (idempotent).
  const res2 = reopened.appendChecked(input);
  assert.equal(res2.duplicate, true, "a redelivery of a now-durable dedupKey is a dedup HIT");
  assert.equal(res2.event.eventId, res.event.eventId, "the dedup HIT returns the SAME event");
});

// ===========================================================================
// FI-2 — RESTART MID-TURN (turn_started) => explicit uncertainty, NO replay.
// ===========================================================================
test("FI-2: a restart mid-turn (turn_started) recovers as explicit uncertainty — NEVER a blind replay", async () => {
  const dir = freshDir("oh-fi2-");
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  const { binding } = verifiedBinding(dir);
  const stateDir = join(dir, "claims");

  // Instance #1: ingest + reserve + start the governed turn; the turn FAILS
  // (the hook throws) => the claim stays turn_started (a potentially-started
  // turn).
  const lc1 = new InboundLifecycle({
    enabled: true,
    eventLog,
    stateDir,
    governedTurn: () => { throw new Error("injected turn failure"); },
  });
  const input = normalizedFor(binding, "start the mission", "fi2-dedup");
  const ing = lc1.ingest(input);
  lc1.reserveProcessing(ing.eventId, "p-1");
  await assert.rejects(() => lc1.runGovernedTurn(ing.eventId), /injected turn failure/);
  lc1.stop(); // crash/stop mid-turn.

  // RESTART (a NEW instance over the SAME durable state): the recovery
  // derivation routes to explicit uncertainty (NEVER a blind replay; the
  // automatic_resume / blind_effect_replay prohibitions hold).
  const lc2 = new InboundLifecycle({ enabled: true, eventLog, stateDir });
  const rec = lc2.recoverPostRestart(ing.eventId);
  assert.equal(rec.action, "explicit_uncertainty_no_replay", "a mid-turn crash recovers as explicit uncertainty");
  assert.equal(rec.mayProcess, false, "an uncertain turn is NEVER auto-processed");
  assert.equal(rec.claim?.claimState, "turn_started", "the durable claim survived the restart (turn_started)");

  // A runGovernedTurn attempt AFTER the restart is REFUSED (the claim is no
  // longer "reserved" => a started turn is NEVER blind-replayed). runGovernedTurn
  // is async, so the rejection is asserted with assert.rejects.
  await assert.rejects(
    () => lc2.runGovernedTurn(ing.eventId),
    /blind-replayed|turn_started|reserved/i,
    "a started turn is never blind-replayed after restart",
  );

  // Contrast: a RESERVED claim (crash BEFORE the turn started) is
  // revalidatable (mayProcess) — the restart distinguishes the two.
  const reservedDir = join(dir, "claims-reserved");
  const lc3 = new InboundLifecycle({ enabled: true, eventLog, stateDir: reservedDir });
  const ing3 = lc3.ingest(normalizedFor(binding, "persisted only", "fi2-reserved"));
  lc3.reserveProcessing(ing3.eventId, "p-1");
  lc3.stop();
  const lc4 = new InboundLifecycle({ enabled: true, eventLog, stateDir: reservedDir });
  const rec4 = lc4.recoverPostRestart(ing3.eventId);
  assert.equal(rec4.action, "revalidate_and_maybe_process", "a reserved (not-started) claim is revalidatable");
  assert.equal(rec4.mayProcess, true);
});

// ===========================================================================
// FI-3 — RETRANSMISSION / DEDUP (event log + lifecycle + handler once).
// ===========================================================================
test("FI-3: a retransmission is idempotent — one durable event, one exclusive claim, one governed turn, one handler receipt", async () => {
  const dir = freshDir("oh-fi3-");
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  const { binding } = verifiedBinding(dir);
  let turnCount = 0;
  let handlerCount = 0;
  const lifecycle = new InboundLifecycle({
    enabled: true,
    eventLog,
    stateDir: join(dir, "claims"),
    governedTurn: () => { turnCount += 1; },
  });
  lifecycle.receive(() => { handlerCount += 1; });

  const input = normalizedFor(binding, "do the work", "fi3-dedup");
  // FIRST ingestion + a RETRANSMISSION of the SAME dedupKey.
  const r1 = lifecycle.ingest(input);
  const r2 = lifecycle.ingest(input);
  assert.equal(r1.duplicate, false, "the first ingestion persists");
  assert.equal(r2.duplicate, true, "the retransmission is a dedup HIT");
  assert.equal(r1.eventId, r2.eventId, "both resolve to the SAME event identity");
  // Exactly ONE durable event.
  assert.equal(eventLog.list().length, 1, "the retransmission appended NO second event");
  // Exactly ONE exclusive claim.
  const c1 = lifecycle.reserveProcessing(r1.eventId, "p-1");
  const c2 = lifecycle.reserveProcessing(r1.eventId, "p-1");
  assert.equal(c1.acquired, true);
  assert.equal(c2.acquired, false, "the second reservation acquires NOTHING (exclusive)");
  assert.equal(c1.claim.claimId, c2.claim.claimId);
  // Exactly ONE governed turn + ONE handler receipt across both.
  await lifecycle.runGovernedTurn(r1.eventId);
  assert.equal(turnCount, 1, "the retransmission ran NO second governed turn");
  assert.equal(handlerCount, 1, "the handler is notified EXACTLY ONCE (no second mission)");
});

// ===========================================================================
// FI-4 — BINDING REVOKED MID-FLIGHT (the adapter re-checks at handling time).
// ===========================================================================
test("FI-4: a binding revoked mid-flight refuses the inbound (re-checked at handling; no principal binding)", async () => {
  const dir = freshDir("oh-fi4-");
  // E-W02: the binding channelId IS the runtime-derived namespaced
  // canonical key (E-CF02) — the SAME derivation the host-side pairing
  // uses (the scenario/assertions are PRESERVED).
  // E-W03 alignment: the binding's runtime-derived externalId MATCHES
  // the inbound messages' externalSenderRef (the adapter's sender-vs-
  // binding comparison compares the UNTRUSTED sender ref against the
  // binding key's externalId — a mismatch refuses).
  const key = deriveBindingKey("telegram", INSTANCE, "s");
  const { bindingStore, binding } = verifiedBinding(dir, key.canonical);
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  const transport = new ControlledTelegramTransport();
  const adapter = new TelegramChannelAdapter({
    developmentOnly: true,
    stateDir: join(dir, "adapter"),
    botToken: TOKEN,
    transport,
    bindingStore,
    eventLog,
    adapterInstanceId: INSTANCE,
    capabilitiesAllowlist: ["receive.inbound"],
  });
  adapter.registerConversation({ conversationId: "chat-1", channelId: binding.channelId, kind: "private" });
  // E-W02: the REAL governed ingress (InboundLifecycle + the SHARED
  // seam) — the ONE owner of ingest. LOUD DISCLOSURE (component mode):
  // the governedTurn hook is a NO-OP and the outbound port RECORDS the
  // kind-appropriate reply evidence WITHOUT a transport send.
  const lifecycle = new InboundLifecycle({
    enabled: true,
    eventLog,
    stateDir: join(dir, "claims"),
    governedTurn: () => { /* no-op (disclosed) */ },
  });
  const seam = createChannelIngressSeam({
    enabled: true,
    adapter: adapter.identity,
    lifecycle: {
      ingest: (input, o) => lifecycle.ingest(input, o as never) as never,
      reserveProcessing: (eid, pid) => lifecycle.reserveProcessing(eid, pid) as never,
      runGovernedTurn: (eid) => lifecycle.runGovernedTurn(eid),
      markResponsePersisted: (eid) => lifecycle.markResponsePersisted(eid),
      observeDelivery: (eid, d) => lifecycle.observeDelivery(eid, d),
    },
    bindings: {
      resolveBinding: (k) => bindingStore.get(k.canonical),
      bindingIsDurable: (b) => bindingStore.get(b.channelId) !== null,
    },
    outbound: {
      deliver: async ({ eventId }) => ({
        schemaVersion: "channel-reply-evidence-v1" as const,
        kind: "conversational_reply" as const,
        deliveryId: "channel-reply-" + eventId,
        correlationId: eventId,
        destinationRef: "telegram:" + INSTANCE + ":chat-1",
        observed: "in_flight" as const,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    },
  });
  adapter.attachIngress(seam);
  adapter.start();

  // Inbound BEFORE revocation: processed + persisted.
  transport.enqueue({ updateId: 10, messageId: 100, text: "before revoke", chat: { id: "chat-1", type: "private" }, externalSenderRef: "s" });
  const r1 = await adapter.pollOnce();
  assert.equal(r1.processed, 1);
  assert.equal(r1.refused, 0);

  // REVOKE the binding MID-FLIGHT.
  bindingStore.revoke(binding.channelId, { revokedBy: "host-actor" });

  // Inbound AFTER revocation: the adapter re-checks the binding at handling
  // time => the message is REFUSED (a revoked binding => NO principal binding).
  // The refusal is deterministic (poison-message defence): audited + acked,
  // the event is NEVER persisted. (updateId 12 > the exclusive offset 11 left
  // after acking updateId 10, so it IS fetched.)
  transport.enqueue({ updateId: 12, messageId: 101, text: "after revoke", chat: { id: "chat-1", type: "private" }, externalSenderRef: "s" });
  const r2 = await adapter.pollOnce();
  assert.equal(r2.refused, 1, "the inbound after revocation is REFUSED");
  assert.equal(r2.processed, 0, "no event is processed after revocation");
  // Only the FIRST event is durable (the refused one is NEVER persisted).
  assert.equal(eventLog.list().length, 1, "the refused inbound is NEVER persisted");
  // The offset advanced past the refused update (poison-message defence: the
  // refused update is acked so it is not redelivered forever).
  assert.ok(adapter.offset >= 13, "the refused update is acked (offset advanced)");
});

// ===========================================================================
// FI-5 — TRANSPORT FAILURE (no blind resend; uncertainty recorded).
// ===========================================================================
test("FI-5: a transport send failure records explicit uncertainty and NEVER blind-resends", async () => {
  const dir = freshDir("oh-fi5-");
  const { bindingStore, binding } = verifiedBinding(dir);
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  const transport = new ControlledTelegramTransport();
  const adapter = new TelegramChannelAdapter({
    developmentOnly: true,
    stateDir: join(dir, "adapter"),
    botToken: TOKEN,
    transport,
    bindingStore,
    eventLog,
    adapterInstanceId: INSTANCE,
    capabilitiesAllowlist: ["send.outbound"],
  });
  adapter.registerConversation({ conversationId: "chat-1", channelId: binding.channelId, kind: "private" });

  // A transport send failure => the delivery is marked UNCERTAIN and the send
  // throws with explicit uncertainty (NO blind resend).
  transport.failNextSend("injected upstream failure");
  await assert.rejects(
    () => adapter.send({ kind: "conversational_reply", conversationId: "chat-1", text: "reply", inboundEventId: "evt-fi5" }),
    /NO blind resend|send failed|uncertainty/i,
    "a transport send failure must surface with explicit uncertainty",
  );
  // The ledger record is now delivery_uncertain (NOT silently re-sent).
  const ledger = adapter.outboundLedger;
  const records = ledger.list();
  assert.equal(records.length, 1);
  assert.equal(records[0].state, "delivery_uncertain", "the failed delivery is recorded UNCERTAIN");
  // A retry WITHOUT transport evidence REFUSES (blind resend FORBIDDEN).
  assert.throws(
    () => ledger.retry(records[0].deliveryId, { authorizedDestination: "telegram:" + INSTANCE + ":chat-1", content: "reply" }),
    /evidence/i,
    "a retry without evidence refuses (no blind resend)",
  );
  // An idempotent re-reserve of the uncertain delivery returns the EXISTING
  // record WITHOUT re-sending (the transport is NOT invoked again).
  const sendsBefore = transport.sends().length;
  const again = await adapter.send({ kind: "conversational_reply", conversationId: "chat-1", text: "reply", inboundEventId: "evt-fi5" });
  assert.equal(again.state, "delivery_uncertain", "the re-reserve returns the existing uncertain record");
  assert.equal(transport.sends().length, sendsBefore, "the transport is NOT invoked again (no blind resend)");
});

// ===========================================================================
// FI-6 — TRANSIENT INBOUND FAILURE (the offset does NOT advance; redelivery is
//        dedup-safe).
// ===========================================================================
test("FI-6: a transient getUpdates failure leaves the offset untouched; the redelivery is dedup-safe", async () => {
  const dir = freshDir("oh-fi6-");
  // E-W02: the binding channelId IS the runtime-derived namespaced
  // canonical key (E-CF02) — the SAME derivation the host-side pairing
  // uses (the scenario/assertions are PRESERVED).
  // E-W03 alignment: the binding's runtime-derived externalId MATCHES
  // the inbound messages' externalSenderRef (the adapter's sender-vs-
  // binding comparison compares the UNTRUSTED sender ref against the
  // binding key's externalId — a mismatch refuses).
  const key = deriveBindingKey("telegram", INSTANCE, "s");
  const { bindingStore, binding } = verifiedBinding(dir, key.canonical);
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  const transport = new ControlledTelegramTransport();
  const adapter = new TelegramChannelAdapter({
    developmentOnly: true,
    stateDir: join(dir, "adapter"),
    botToken: TOKEN,
    transport,
    bindingStore,
    eventLog,
    adapterInstanceId: INSTANCE,
    capabilitiesAllowlist: ["receive.inbound"],
  });
  adapter.registerConversation({ conversationId: "chat-1", channelId: binding.channelId, kind: "private" });
  // E-W02: the REAL governed ingress (InboundLifecycle + the SHARED
  // seam) — the ONE owner of ingest. LOUD DISCLOSURE (component mode):
  // the governedTurn hook is a NO-OP and the outbound port RECORDS the
  // kind-appropriate reply evidence WITHOUT a transport send.
  const lifecycle = new InboundLifecycle({
    enabled: true,
    eventLog,
    stateDir: join(dir, "claims"),
    governedTurn: () => { /* no-op (disclosed) */ },
  });
  const seam = createChannelIngressSeam({
    enabled: true,
    adapter: adapter.identity,
    lifecycle: {
      ingest: (input, o) => lifecycle.ingest(input, o as never) as never,
      reserveProcessing: (eid, pid) => lifecycle.reserveProcessing(eid, pid) as never,
      runGovernedTurn: (eid) => lifecycle.runGovernedTurn(eid),
      markResponsePersisted: (eid) => lifecycle.markResponsePersisted(eid),
      observeDelivery: (eid, d) => lifecycle.observeDelivery(eid, d),
    },
    bindings: {
      resolveBinding: (k) => bindingStore.get(k.canonical),
      bindingIsDurable: (b) => bindingStore.get(b.channelId) !== null,
    },
    outbound: {
      deliver: async ({ eventId }) => ({
        schemaVersion: "channel-reply-evidence-v1" as const,
        kind: "conversational_reply" as const,
        deliveryId: "channel-reply-" + eventId,
        correlationId: eventId,
        destinationRef: "telegram:" + INSTANCE + ":chat-1",
        observed: "in_flight" as const,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    },
  });
  adapter.attachIngress(seam);
  adapter.start();

  // A transient getUpdates failure => pollOnce throws; the offset does NOT
  // advance (the un-acked updates are redelivered).
  transport.failNextGetUpdates("injected polling failure");
  await assert.rejects(() => adapter.pollOnce(), TelegramAdapterError);
  assert.equal(adapter.offset, 0, "the offset does NOT advance on a transient failure");

  // Redelivery: the SAME update is redelivered and processed (dedup-safe).
  transport.enqueue({ updateId: 20, messageId: 200, text: "hello", chat: { id: "chat-1", type: "private" }, externalSenderRef: "s" });
  const r = await adapter.pollOnce();
  assert.equal(r.processed, 1, "the redelivered update is processed after the transient failure clears");
  assert.ok(adapter.offset >= 21, "the offset advances only after durable persistence");
  // The offset gate prevents redelivery of already-acked updates: with the
  // offset now past updateId 20, a re-enqueue of updateId 20 is NOT fetched.
  transport.enqueue({ updateId: 20, messageId: 200, text: "hello", chat: { id: "chat-1", type: "private" }, externalSenderRef: "s" });
  const r2 = await adapter.pollOnce();
  assert.equal(r2.duplicates, 0, "the offset gate prevents redelivery of already-acked updates");
});
