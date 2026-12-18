// SPEC-E001 Tranche E — S-C targeted tests: the TELEGRAM CHANNEL ADAPTER
// PLUGIN (E-N01/E-N03/E-N05/E-N06 + E-CF01/E-CF04). Node --test; repo
// conventions (node:test + assert/strict + tmpdir cleanup). NO conditional
// skips.
//
// LOUD DISCLOSURE: every transport assertion below runs against the
// CONTROLLED TRANSPORT DOUBLE — it is NOT real-platform validation. No real
// credentials exist in this environment; nothing here simulates a real-
// platform activation (production_cutover: BLOCKED).

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { ChannelIdentityBindingStore } from "../src/ordis-channels.ts";
import { validateAdapterLoad } from "../src/ordis-channels.ts";
// E-W02: the runtime-derived namespaced key + the REAL governed ingress
// (InboundLifecycle + the SHARED seam — the ONE owner of ingest).
import { deriveBindingKey } from "../src/ordis-pairing.ts";
import { InboundLifecycle } from "../src/ordis-inbound-lifecycle.ts";
import { createChannelIngressSeam } from "../src/ordis-channel-ingress.ts";
import { frozenChannelSourceKind } from "../src/ordis-channel-runtime.ts";
import { PresenceEventLog } from "@o-harness/core";
import type { GatewayApi } from "@o-harness/core";
import {
  TelegramChannelAdapter,
  TelegramAdapterBackpressureError,
  TelegramAdapterIsolationError,
  TelegramAdapterRefusalError,
  mapTelegramChatType,
  createTelegramPlugin,
} from "../src/plugins/telegram/index.ts";
import { ControlledTelegramTransport } from "../src/plugins/telegram/telegram-transport.ts";
import type { TelegramAdapterOptions, TelegramAdapterHealth } from "../src/plugins/telegram/index.ts";
import type { TelegramInboundMessage } from "../src/plugins/telegram/telegram-transport.ts";
import { OutboundCorrelationLedger, type OutboundObservationPort } from "../src/ordis-outbound.ts";
import telegramEntry from "../src/plugins/telegram/index.ts";

const tmps: string[] = [];
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

function freshDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmps.push(d);
  return d;
}

// The test credential (a fabricated string — NOT a real credential).
const TOKEN = "TEST-BOT-CREDENTIAL-7c2e";

function msg(updateId: number, over: Partial<TelegramInboundMessage> = {}): TelegramInboundMessage {
  return {
    updateId,
    messageId: 1000 + updateId,
    text: "hello from the owner",
    chat: { id: "chat-1", type: "private" },
    externalSenderRef: "ext-sender-999",
    ...over,
  };
}

interface Fixture {
  dir: string;
  adapter: TelegramChannelAdapter;
  transport: ControlledTelegramTransport;
  bindingStore: ChannelIdentityBindingStore;
  eventLog: PresenceEventLog;
  logs: string[];
  audits: Array<{ event: string; detail: Record<string, unknown> }>;
  /** E-W02: the REAL governed ingress (the ONE owner of ingest). */
  lifecycle: InboundLifecycle;
  /** E-W02: the recorded kind-appropriate reply evidence (NO transport
   *  send — the outbound layer is tested separately below). */
  replies: Array<{ eventId: string; deliveryId: string }>;
  /** E-W02: the runtime-derived namespaced canonical binding channelId. */
  bindingChannelId: string;
}

function fixture(over: Partial<TelegramAdapterOptions> = {}, bindingKind = "private"): Fixture {
  const dir = freshDir("oh-telegram-");
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings") });
  // E-W02: the binding channelId IS the runtime-derived namespaced
  // canonical key (E-CF02) — the SAME derivation the host-side pairing
  // uses (the channel NEVER chooses it).
  const key = deriveBindingKey("telegram", "telegram-instance-01", "ext-sender-999");
  bindingStore.create({ channelId: key.canonical, channelKind: bindingKind, verificationSource: "pairing" });
  bindingStore.verify(key.canonical, { principalId: "principal-a", verificationSource: "pairing" });
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  const transport = new ControlledTelegramTransport();
  const logs: string[] = [];
  const audits: Array<{ event: string; detail: Record<string, unknown> }> = [];
  const adapter = new TelegramChannelAdapter({
    developmentOnly: true,
    stateDir: join(dir, "adapter"),
    botToken: TOKEN,
    transport,
    bindingStore,
    eventLog,
    adapterInstanceId: "telegram-instance-01",
    capabilitiesAllowlist: ["receive.inbound", "send.outbound", "health.observe", "recovery.report"],
    log: (l) => logs.push(l),
    audit: (event, detail) => audits.push({ event, detail }),
    ...over,
  });
  adapter.registerConversation({ conversationId: "chat-1", channelId: key.canonical, kind: "private" });
  // E-W02: the REAL governed ingress (InboundLifecycle + the SHARED
  // seam) — the ONE owner of ingest. LOUD DISCLOSURE (component mode):
  // the governedTurn hook is a NO-OP (the cognitive turn itself is the
  // central witness's concern — E-INT-W1/E-W07) and the outbound port
  // RECORDS the kind-appropriate reply evidence WITHOUT a transport
  // send (the outbound layer is tested separately below). The REAL
  // components are traversed: the frozen binding store, the EXISTING
  // event log, the durable lifecycle + claim store, the shared seam.
  const lifecycle = new InboundLifecycle({
    enabled: true,
    eventLog,
    stateDir: join(dir, "claims"),
    governedTurn: () => { /* no-op in component mode (disclosed) */ },
  });
  const replies: Array<{ eventId: string; deliveryId: string }> = [];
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
      deliver: async ({ eventId }) => {
        const deliveryId = "channel-reply-" + eventId;
        replies.push({ eventId, deliveryId });
        return {
          schemaVersion: "channel-reply-evidence-v1" as const,
          kind: "conversational_reply" as const,
          deliveryId,
          correlationId: eventId,
          destinationRef: "telegram:telegram-instance-01:chat-1",
          observed: "in_flight" as const,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
      },
    },
  });
  adapter.attachIngress(seam);
  return { dir, adapter, transport, bindingStore, eventLog, logs, audits, lifecycle, replies, bindingChannelId: key.canonical };
}

function observation(observed: boolean, ref = "read-receipt-1"): OutboundObservationPort {
  return {
    observe: () => observed
      ? { observed: true, evidence: { kind: "read-receipt", ref, correlatedTo: "deliveryId" as const } }
      : { observed: false, reason: "no read receipt observed" },
  };
}

// ============================================================================
// 1. Contract declaration + load gate + frozen source kind (E-CF01)
// ============================================================================

test("contract: declares the frozen ChannelAdapterContract; the load gate passes; the source kind is frozen to user", () => {
  const f = fixture();
  const c = f.adapter.contract;
  assert.equal(c.schemaVersion, "channel-adapter-contract-v1");
  assert.equal(c.adapterId, "telegram-channel-adapter");
  assert.equal(c.channelKind, "telegram");
  assert.equal(c.optIn.ownerOptIn, true, "ownerOptIn frozen true");
  assert.deepEqual({ ...c.outbound }, { scoped: true, auditable: true });
  assert.equal(c.inboundNormalization, "presence-event-compatible");
  assert.ok(Array.isArray(c.capabilities));
  // the adapter-load gate (necessary gate) passes through the frozen helpers
  const load = validateAdapterLoad(c, f.adapter.identity.sourceKind);
  assert.equal(load.ok, true);
  assert.equal(load.trust, "authenticated");
  // E-CF01: the identity's source kind is the FROZEN "user" — the adapter
  // can NEVER choose a higher trust class through its own declaration.
  assert.equal(f.adapter.identity.sourceKind, frozenChannelSourceKind());
  assert.equal(f.adapter.identity.sourceKind, "user");
  assert.equal(f.adapter.identity.platform, "telegram");
  // an unmappable declared kind is refused by the frozen gate
  assert.equal(validateAdapterLoad(c, "carrier-pigeon").ok, false);
  // a declared contract confers NO privileges: without the HOST allowlist
  // NOTHING is effective (fail closed)
  const dir = freshDir("oh-telegram-noallow-");
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "b") });
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "e") });
  const bare = new TelegramChannelAdapter({
    developmentOnly: true,
    stateDir: join(dir, "a"),
    botToken: TOKEN,
    transport: new ControlledTelegramTransport(),
    bindingStore,
    eventLog,
  });
  assert.deepEqual(bare.effectiveCapabilities(), [], "no host allowlist => nothing effective");
  assert.throws(() => bare.requireCapability("receive.inbound"), /host-side allowlist/);
});

// ============================================================================
// 2. Opt-in + credential protection
// ============================================================================

test("development_only_opt_in REQUIRED: construction refuses without developmentOnly:true", () => {
  const dir = freshDir("oh-telegram-optin-");
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "b") });
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "e") });
  assert.throws(
    () => new TelegramChannelAdapter({
      developmentOnly: false,
      stateDir: join(dir, "a"),
      botToken: TOKEN,
      transport: new ControlledTelegramTransport(),
      bindingStore,
      eventLog,
    }),
    /development_only_opt_in is REQUIRED/,
  );
  // absent credentials refuse
  assert.throws(
    () => new TelegramChannelAdapter({
      developmentOnly: true,
      stateDir: join(dir, "a2"),
      botToken: "",
      transport: new ControlledTelegramTransport(),
      bindingStore,
      eventLog,
    }),
    /bot credential is required/,
  );
});

test("credentials: protected — redacted from logs/audit/errors and ABSENT from the cognitive context", async () => {
  const f = fixture();
  f.transport.enqueue(msg(301));
  f.adapter.start();
  await f.adapter.pollOnce();
  await f.adapter.send({ kind: "conversational_reply", conversationId: "chat-1", text: "reply", inboundEventId: "evt-x" });
  // a transport failure carrying the credential in its message is redacted
  f.transport.failNextSend("upstream echoed " + TOKEN);
  f.transport.enqueue(); // no-op
  try {
    await f.adapter.send({ kind: "conversational_reply", conversationId: "chat-1", text: "reply2", inboundEventId: "evt-y" });
    assert.fail("the send should have failed");
  } catch { /* expected explicit failure */ }
  // 1. NO log line contains the credential
  for (const line of f.logs) assert.ok(!line.includes(TOKEN), "log line leaks the credential: " + line);
  // 2. NO audit entry contains the credential
  for (const a of f.audits) {
    assert.ok(!JSON.stringify(a).includes(TOKEN), "audit entry leaks the credential: " + JSON.stringify(a));
  }
  // 3. The last error is redacted
  const h = f.adapter.health();
  assert.ok(h.lastError === null || !h.lastError!.includes(TOKEN), "health.lastError leaks the credential");
  // 4. The cognitive context: the persisted event payload carries only the
  //    untrusted channel content — never the credential.
  const events = f.eventLog.list({ kind: "channel.message" });
  assert.ok(events.length >= 1);
  for (const ev of events) {
    assert.ok(!JSON.stringify(ev).includes(TOKEN), "the event payload leaks the credential");
    assert.equal((ev.payload as Record<string, unknown>).untrusted, true);
  }
  // 5. The redaction helper works
  assert.equal(f.adapter.redact("prefix " + TOKEN + " suffix"), "prefix [redacted:telegram-credential] suffix");
});

// ============================================================================
// 3. Inbound: verifiable origin + normalization to the frozen source kind
// ============================================================================

test("inbound: a VERIFIED PRIVATE conversation normalizes to the frozen source kind user (trust authenticated; principal from the verified binding; content untrusted)", async () => {
  const f = fixture();
  f.transport.enqueue(msg(101, { text: "owner says hi" }));
  f.adapter.start();
  const res = await f.adapter.pollOnce();
  assert.equal(res.fetched, 1);
  assert.equal(res.processed, 1);
  assert.equal(res.duplicates, 0);
  assert.equal(res.refused, 0);
  const events = f.eventLog.list({ kind: "channel.message" });
  assert.equal(events.length, 1);
  const ev = events[0];
  // the frozen source kind "user" => trust "authenticated" through the
  // frozen helper (no new trust semantics)
  assert.equal(ev.origin.kind, "user");
  assert.equal(ev.origin.trust, "authenticated");
  // the principal comes from the VERIFIED host-side binding — NEVER from
  // channel metadata (E-CF01: the external sender ref is untrusted)
  assert.equal(ev.origin.principalId, "principal-a");
  assert.notEqual(ev.origin.principalId, "ext-sender-999");
  // the content is UNTRUSTED DATA (D-07/§2.7)
  assert.equal((ev.payload as Record<string, unknown>).untrusted, true);
  assert.equal((ev.payload as Record<string, unknown>).text, "owner says hi");
  assert.equal(ev.governed, true);
  // the ack offset advanced ONLY after the durable persistence (E-CF03)
  assert.equal(f.adapter.offset, 102);
});

test("inbound: an UNVERIFIED or REVOKED binding refuses (verifiable origin; fail closed)", async () => {
  const f = fixture();
  // a second conversation bound to an UNVERIFIED channel
  f.bindingStore.create({ channelId: "ch-unverified", channelKind: "private", verificationSource: "pairing" });
  f.adapter.registerConversation({ conversationId: "chat-unverified", channelId: "ch-unverified", kind: "private" });
  // and one bound to a channel that gets REVOKED after registration
  f.bindingStore.create({ channelId: "ch-revoked", channelKind: "private", verificationSource: "host" });
  f.bindingStore.verify("ch-revoked", { principalId: "principal-b", verificationSource: "host" });
  f.adapter.registerConversation({ conversationId: "chat-revoked", channelId: "ch-revoked", kind: "private" });
  f.bindingStore.revoke("ch-revoked", { revokedBy: "host-operator" });

  f.transport.enqueue(
    msg(201, { chat: { id: "chat-unverified", type: "private" } }),
    msg(202, { chat: { id: "chat-revoked", type: "private" } }),
  );
  f.adapter.start();
  const res = await f.adapter.pollOnce();
  assert.equal(res.processed, 0);
  assert.equal(res.refused, 2, "both unverified origins refuse");
  assert.equal(f.eventLog.list({ kind: "channel.message" }).length, 0, "NO event is persisted without a verified principal");
  // the refusals are audited explicitly (never implicit)
  const refusals = f.audits.filter((a) => a.event === "telegram.inbound.refused");
  assert.equal(refusals.length, 2);
  for (const r of refusals) assert.match(String(r.detail.reason), /NOT verified|NO principal binding/);
});

test("inbound: an UNREGISTERED conversation has NO verifiable origin (refuses)", async () => {
  const f = fixture();
  f.transport.enqueue(msg(210, { chat: { id: "chat-stranger", type: "private" } }));
  f.adapter.start();
  const res = await f.adapter.pollOnce();
  assert.equal(res.processed, 0);
  assert.equal(res.refused, 1);
  assert.equal(f.eventLog.list({ kind: "channel.message" }).length, 0);
});

// ============================================================================
// 4. Isolation: private ONLY; group/public/unknown REFUSED (E-N05)
// ============================================================================

test("mapTelegramChatType: the raw platform chat type maps onto the frozen ConversationKind; unknown NEVER defaults to private", () => {
  assert.equal(mapTelegramChatType("private"), "private");
  assert.equal(mapTelegramChatType("group"), "group");
  assert.equal(mapTelegramChatType("supergroup"), "group");
  assert.equal(mapTelegramChatType("channel"), "public");
  assert.equal(mapTelegramChatType("broadcast"), "public");
  assert.equal(mapTelegramChatType("something-else"), "unknown");
  assert.equal(mapTelegramChatType(""), "unknown");
});

test("isolation: group / supergroup / channel / broadcast / unknown conversation kinds are ALL REFUSED (E-N05)", async () => {
  const f = fixture();
  f.transport.enqueue(
    msg(301, { chat: { id: "chat-1", type: "group" } }),
    msg(302, { chat: { id: "chat-1", type: "supergroup" } }),
    msg(303, { chat: { id: "chat-1", type: "channel" } }),
    msg(304, { chat: { id: "chat-1", type: "broadcast" } }),
    msg(305, { chat: { id: "chat-1", type: "forum-unknown-type" } }),
  );
  f.adapter.start();
  const res = await f.adapter.pollOnce();
  assert.equal(res.processed, 0, "NO non-private conversation is processed");
  assert.equal(res.refused, 5);
  assert.equal(f.eventLog.list({ kind: "channel.message" }).length, 0, "NO event is persisted");
  // every refusal is explicit + audited
  const refusals = f.audits.filter((a) => a.event === "telegram.inbound.refused");
  assert.equal(refusals.length, 5);
  for (const r of refusals) {
    assert.match(String(r.detail.reason), /VERIFIED PRIVATE conversations ONLY/);
    assert.match(String(r.detail.reason), /NEVER defaulted to private/);
  }
});

test("isolation: registration refuses non-private kinds; a group/public binding channelKind refuses", async () => {
  const f = fixture();
  // registration of a group conversation refuses
  assert.throws(
    () => f.adapter.registerConversation({ conversationId: "chat-g", channelId: "ch-1", kind: "group" }),
    TelegramAdapterIsolationError,
  );
  assert.throws(
    () => f.adapter.registerConversation({ conversationId: "chat-u", channelId: "ch-1", kind: "unknown" }),
    TelegramAdapterIsolationError,
  );
  // a binding whose channelKind is a group/public kind refuses inbound
  const dir = freshDir("oh-telegram-groupbind-");
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "b") });
  bindingStore.create({ channelId: "ch-group", channelKind: "group", verificationSource: "pairing" });
  bindingStore.verify("ch-group", { principalId: "principal-a", verificationSource: "pairing" });
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "e") });
  const transport = new ControlledTelegramTransport();
  const adapter = new TelegramChannelAdapter({
    developmentOnly: true,
    stateDir: join(dir, "a"),
    botToken: TOKEN,
    transport,
    bindingStore,
    eventLog,
    capabilitiesAllowlist: ["receive.inbound"],
  });
  adapter.registerConversation({ conversationId: "chat-groupbound", channelId: "ch-group", kind: "private" });
  transport.enqueue(msg(401, { chat: { id: "chat-groupbound", type: "private" } }));
  adapter.start();
  const res = await adapter.pollOnce();
  assert.equal(res.processed, 0);
  assert.equal(res.refused, 1);
  assert.equal(eventLog.list({ kind: "channel.message" }).length, 0);
});

// ============================================================================
// 5. Dedup + ack discipline (EI-12 / E-CF03)
// ============================================================================

test("dedup: a retransmitted update appends NOTHING (same event identity; the log dedups)", async () => {
  const f = fixture();
  f.transport.enqueue(msg(501));
  f.adapter.start();
  const first = await f.adapter.pollOnce();
  assert.equal(first.processed, 1);
  assert.equal(first.duplicates, 0);
  // the SAME update is re-delivered (the adapter's receive path) — the
  // event log dedups on the stable dedupKey
  f.adapter.receive(msg(501));
  const second = await f.adapter.pollOnce();
  assert.equal(second.fetched, 0);
  assert.equal(second.processed, 1);
  assert.equal(second.duplicates, 1, "the redelivery is a dedup hit");
  assert.equal(f.eventLog.list({ kind: "channel.message" }).length, 1, "NO second event");
});

test("ack discipline: the offset is durable; a transport outage leaves it untouched (redelivery is dedup-safe)", async () => {
  const f = fixture();
  // 1. a getUpdates outage: NO ack, explicit error
  f.transport.failNextGetUpdates("network outage");
  f.adapter.start();
  await assert.rejects(() => f.adapter.pollOnce(), /network outage/);
  assert.equal(f.adapter.offset, 0, "the offset did NOT advance");
  const h1: TelegramAdapterHealth = f.adapter.health();
  assert.equal(h1.lastError !== null, true, "the error is explicit");
  assert.ok(!h1.lastError!.includes(TOKEN));
  assert.equal(h1.consecutiveTransportFailures, 1);
  // 2. recovery: the poll succeeds; the offset advances after persistence
  f.transport.enqueue(msg(601));
  const res = await f.adapter.pollOnce();
  assert.equal(res.processed, 1);
  assert.equal(f.adapter.offset, 602);
  // the offsets the transport saw: the outage poll used offset 0, the
  // successful poll ALSO used offset 0 (nothing was acked in between)
  assert.deepEqual(f.transport.offsetsSeen(), [0, 0]);
  // 3. the offset is DURABLE: a restart resumes from it
  const stateFile = join(f.dir, "adapter", "telegram-adapter-state.json");
  assert.ok(existsSync(stateFile), "the ack offset is persisted");
  const state = JSON.parse(readFileSync(stateFile, "utf8"));
  assert.equal(state.offset, 602);
  // a NEW adapter instance over the SAME state dir + transport: the already-
  // acked update is NOT redelivered (the offset is exclusive)
  const f2Adapter = new TelegramChannelAdapter({
    developmentOnly: true,
    stateDir: join(f.dir, "adapter"),
    botToken: TOKEN,
    transport: f.transport,
    bindingStore: f.bindingStore,
    eventLog: f.eventLog,
    adapterInstanceId: "telegram-instance-01",
    capabilitiesAllowlist: ["receive.inbound"],
  });
  f2Adapter.registerConversation({ conversationId: "chat-1", channelId: f.bindingChannelId, kind: "private" });
  f2Adapter.start();
  const res2 = await f2Adapter.pollOnce();
  assert.equal(res2.fetched, 0, "the acked update is not redelivered");
  assert.equal(f2Adapter.offset, 602, "the durable offset survived the restart");
});

// ============================================================================
// 6. Bounded-queue backpressure
// ============================================================================

test("backpressure: a saturated bounded queue refuses EXPLICITLY (never a silent drop)", () => {
  const f = fixture({ maxQueueDepth: 2 });
  f.adapter.receive(msg(701));
  f.adapter.receive(msg(702));
  assert.equal(f.adapter.queueDepth, 2);
  assert.throws(() => f.adapter.receive(msg(703)), TelegramAdapterBackpressureError);
  assert.equal(f.adapter.queueDepth, 2, "the saturated item was NOT dropped silently");
  // an invalid update refuses too
  assert.throws(() => f.adapter.receive({ ...msg(704), updateId: 0 }), TelegramAdapterRefusalError);
});

// ============================================================================
// 7. Capabilities as a HOST-SIDE allowlist
// ============================================================================

test("capabilities: the effective set is declared ∩ host-allowed (fail closed)", async () => {
  const dir = freshDir("oh-telegram-allow-");
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "b") });
  bindingStore.create({ channelId: "ch-1", channelKind: "private", verificationSource: "pairing" });
  bindingStore.verify("ch-1", { principalId: "principal-a", verificationSource: "pairing" });
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "e") });
  const transport = new ControlledTelegramTransport();
  const adapter = new TelegramChannelAdapter({
    developmentOnly: true,
    stateDir: join(dir, "a"),
    botToken: TOKEN,
    transport,
    bindingStore,
    eventLog,
    capabilitiesAllowlist: ["send.outbound"], // the host allows ONLY send
  });
  adapter.registerConversation({ conversationId: "chat-1", channelId: "ch-1", kind: "private" });
  assert.deepEqual(adapter.effectiveCapabilities(), ["send.outbound"]);
  // receive refuses (not allowed)
  await assert.rejects(() => adapter.pollOnce(), /host-side allowlist/);
  // health refuses (not allowed)
  assert.throws(() => adapter.health(), /host-side allowlist/);
  // send works (allowed) — the adapter cannot expand its own capabilities
  const rec = await adapter.send({ kind: "conversational_reply", conversationId: "chat-1", text: "hi", inboundEventId: "evt-1" });
  assert.equal(rec.state, "sent");
});

// ============================================================================
// 8. Outbound: correlation + runtime-determined destination (E-CF04)
// ============================================================================

test("outbound: a conversational reply correlates to the inbound event; the destination is runtime-determined; NO synthetic ids", async () => {
  const f = fixture();
  // produce a real inbound event to correlate with
  f.transport.enqueue(msg(801, { text: "first message" }));
  f.adapter.start();
  await f.adapter.pollOnce();
  const events = f.eventLog.list({ kind: "channel.message" });
  assert.equal(events.length, 1);
  const inboundEventId = events[0].eventId;

  const rec = await f.adapter.send({
    kind: "conversational_reply",
    conversationId: "chat-1",
    text: "the reply",
    inboundEventId,
  });
  // the correlation IS the inbound event id — no synthetic mission/
  // subscription identity anywhere
  assert.equal(rec.correlationId, inboundEventId);
  assert.equal(rec.kind, "conversational_reply");
  assert.equal(rec.state, "sent", "a platform-API acceptance is NOT a user read");
  assert.equal(rec.detail.inboundEventId, inboundEventId);
  assert.equal(rec.detail.missionId, undefined, "NO synthetic mission id");
  assert.equal(rec.detail.subscriptionId, undefined, "NO synthetic subscription id");
  assert.ok(rec.transportEvidence, "the transport evidence is preserved");
  assert.equal(rec.transportEvidence!.kind, "telegram-bot-api-acceptance");
  // the content + its durable reference are preserved
  assert.equal(rec.content, "the reply");
  assert.ok(rec.contentRef.startsWith("content:sha256:"));
  // the destination is the runtime-resolved one
  assert.equal(rec.authorizedDestination, "telegram:telegram-instance-01:chat-1");
  assert.equal(f.transport.sends().length, 1);
  assert.equal(f.transport.sends()[0].destination, "chat-1");

  // an UNREGISTERED destination refuses (the destination is runtime-
  // determined — a model-chosen destination authorizes NOTHING, E-CE10)
  await assert.rejects(
    () => f.adapter.send({ kind: "conversational_reply", conversationId: "chat-model-chosen", text: "x", inboundEventId }),
    /RUNTIME-determined/,
  );
  // a claimed destination that does NOT match the runtime resolution refuses
  await assert.rejects(
    () => f.adapter.send({ kind: "conversational_reply", conversationId: "chat-1", text: "x", inboundEventId, claimedDestination: "somewhere-else" }),
    /a claim authorizes NOTHING/,
  );
  // a matching claim is accepted (the claim still authorizes nothing)
  const rec2 = await f.adapter.send({
    kind: "conversational_reply",
    conversationId: "chat-1",
    text: "the reply (claimed)",
    inboundEventId,
    claimedDestination: "telegram:telegram-instance-01:chat-1",
  });
  assert.equal(rec2.state, "sent");
  // a reply WITHOUT the inbound event id refuses
  await assert.rejects(
    () => f.adapter.send({ kind: "conversational_reply", conversationId: "chat-1", text: "x" }),
    /inboundEventId/,
  );
});

test("outbound: the other correlation kinds flow through the adapter (supervision / mission / cancellation)", async () => {
  const f = fixture();
  f.adapter.start();
  const sup = await f.adapter.send({
    kind: "supervision_result",
    conversationId: "chat-1",
    text: "supervision result",
    authenticatedRequestId: "req-1",
    subject: { kind: "mission", id: "m-1" },
  });
  assert.equal(sup.correlationId, "req-1");
  assert.deepEqual(sup.detail.subject, { kind: "mission", id: "m-1" });

  const mission = await f.adapter.send({
    kind: "mission_notification",
    conversationId: "chat-1",
    text: "mission finished",
    subscriptionId: "sub-1",
    missionId: "m-1",
    authoritativeEventId: "evt-auth-1",
  });
  assert.equal(mission.correlationId, "sub:sub-1|mission:m-1|event:evt-auth-1");

  const cancel = await f.adapter.send({
    kind: "cancellation",
    conversationId: "chat-1",
    text: "cancelled",
    authorizedRequestId: "req-2",
    effectiveOutcome: "cancelled_before_dispatch",
  });
  assert.equal(cancel.correlationId, "req-2");
  assert.equal(cancel.detail.effectiveOutcome, "cancelled_before_dispatch");

  // a supervision result WITHOUT the scoped subject refuses
  await assert.rejects(
    () => f.adapter.send({ kind: "supervision_result", conversationId: "chat-1", text: "x", authenticatedRequestId: "req-3" }),
    /scoped subject/,
  );
});

test("outbound: a transport refusal records EXPLICIT uncertainty — NO blind resend", async () => {
  const f = fixture();
  f.adapter.start();
  f.transport.rejectNextSend("400: bad request");
  await assert.rejects(
    () => f.adapter.send({ kind: "conversational_reply", conversationId: "chat-1", text: "x", inboundEventId: "evt-1" }),
    /explicit uncertainty recorded/,
  );
  // exactly ONE send attempt (no blind resend; automatic_resume FORBIDDEN)
  assert.equal(f.transport.sends().length, 1);
  assert.equal(f.transport.sends()[0].accepted, false);
  // the record is explicitly uncertain
  const rec = f.adapter.outboundLedger.list().find((r) => r.correlationId === "evt-1");
  assert.ok(rec);
  assert.equal(rec!.state, "delivery_uncertain");
});

test("outbound: acknowledged ONLY through the observation port with correlated evidence (platform acceptance is NOT a user read)", async () => {
  // WITHOUT the observation port: the delivery stays "sent"
  const f = fixture();
  f.adapter.start();
  const rec = await f.adapter.send({ kind: "conversational_reply", conversationId: "chat-1", text: "x", inboundEventId: "evt-obs-1" });
  assert.equal(rec.state, "sent");
  assert.throws(() => f.adapter.acknowledgeDelivery(rec.deliveryId), /observation port is REQUIRED/);

  // WITH a port that observed correlated evidence: acknowledged
  const dir = freshDir("oh-telegram-ack-");
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "b") });
  bindingStore.create({ channelId: "ch-1", channelKind: "private", verificationSource: "pairing" });
  bindingStore.verify("ch-1", { principalId: "principal-a", verificationSource: "pairing" });
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "e") });
  const transport = new ControlledTelegramTransport();
  const adapter = new TelegramChannelAdapter({
    developmentOnly: true,
    stateDir: join(dir, "a"),
    botToken: TOKEN,
    transport,
    bindingStore,
    eventLog,
    capabilitiesAllowlist: ["send.outbound"],
    observationPort: observation(true),
  });
  adapter.registerConversation({ conversationId: "chat-1", channelId: "ch-1", kind: "private" });
  const rec2 = await adapter.send({ kind: "conversational_reply", conversationId: "chat-1", text: "x", inboundEventId: "evt-obs-2" });
  assert.equal(rec2.state, "sent", "the acceptance alone is NOT an acknowledgement");
  const acked = adapter.acknowledgeDelivery(rec2.deliveryId);
  assert.equal(acked.state, "acknowledged");
  assert.equal(acked.ackEvidence?.correlatedTo, "deliveryId");

  // a port that did NOT observe refuses (stays "sent")
  const dir2 = freshDir("oh-telegram-ack2-");
  const bindingStore2 = new ChannelIdentityBindingStore({ stateDir: join(dir2, "b") });
  bindingStore2.create({ channelId: "ch-1", channelKind: "private", verificationSource: "pairing" });
  bindingStore2.verify("ch-1", { principalId: "principal-a", verificationSource: "pairing" });
  const adapter2 = new TelegramChannelAdapter({
    developmentOnly: true,
    stateDir: join(dir2, "a"),
    botToken: TOKEN,
    transport: new ControlledTelegramTransport(),
    bindingStore: bindingStore2,
    eventLog: new PresenceEventLog({ stateDir: join(dir2, "e") }),
    capabilitiesAllowlist: ["send.outbound"],
    observationPort: observation(false),
  });
  adapter2.registerConversation({ conversationId: "chat-1", channelId: "ch-1", kind: "private" });
  const rec3 = await adapter2.send({ kind: "conversational_reply", conversationId: "chat-1", text: "x", inboundEventId: "evt-obs-3" });
  assert.throws(() => adapter2.acknowledgeDelivery(rec3.deliveryId), /did NOT observe/);
  assert.equal(adapter2.outboundLedger.get(rec3.deliveryId)?.state, "sent");
});

test("outbound: a delivery retry correlates to the original delivery identity + evidence (requires the E-RC05 authoritative outcome verifier)", async () => {
  const dir = freshDir("oh-telegram-retry-");
  // E-RC05: the retry requires an AUTHORITATIVE verifier of the previous
  // outcome, WIRED and CONFIRMING (absent => the retry REFUSES).
  const ledger = new OutboundCorrelationLedger({ stateDir: join(dir, "outbound"), retryOutcomeVerifier: () => true });
  const f = fixture({ outboundLedger: ledger });
  f.adapter.start();
  f.transport.rejectNextSend("transient failure");
  await assert.rejects(
    () => f.adapter.send({ kind: "conversational_reply", conversationId: "chat-1", text: "attempt 1", inboundEventId: "evt-retry-1" }),
    /explicit uncertainty/,
  );
  const original = f.adapter.outboundLedger.list().find((r) => r.correlationId === "evt-retry-1")!;
  assert.equal(original.state, "delivery_uncertain");
  // the retry: evidence required; the original identity preserved
  const retry = await f.adapter.send({
    kind: "delivery_retry",
    conversationId: "chat-1",
    text: "attempt 1 (retry)",
    originalDeliveryId: original.deliveryId,
    retryEvidence: "ev:journal:seq-7",
  });
  assert.equal(retry.kind, "delivery_retry");
  assert.equal(retry.correlationId, original.deliveryId, "the retry correlates to the ORIGINAL delivery identity");
  assert.equal(retry.detail.originalDeliveryId, original.deliveryId);
  // a retry WITHOUT evidence refuses
  await assert.rejects(
    () => f.adapter.send({ kind: "delivery_retry", conversationId: "chat-1", text: "x", originalDeliveryId: original.deliveryId }),
    /retryEvidence/,
  );
  // E-RC05: WITHOUT the authoritative verifier the same retry REFUSES
  // (unverifiable_retry REFUSE — the structured grammar alone NEVER
  // authorizes a blind resend).
  const f2 = fixture();
  f2.adapter.start();
  f2.transport.rejectNextSend("transient failure");
  await assert.rejects(
    () => f2.adapter.send({ kind: "conversational_reply", conversationId: "chat-1", text: "attempt 1", inboundEventId: "evt-retry-2" }),
    /explicit uncertainty/,
  );
  const original2 = f2.adapter.outboundLedger.list().find((r) => r.correlationId === "evt-retry-2")!;
  assert.equal(original2.state, "delivery_uncertain");
  await assert.rejects(
    () => f2.adapter.send({
      kind: "delivery_retry",
      conversationId: "chat-1",
      text: "attempt 1 (retry)",
      originalDeliveryId: original2.deliveryId,
      retryEvidence: "ev:journal:seq-7",
    }),
    /authoritative verifier|REFUSED/,
    "the retry REFUSES without an authoritative outcome verifier (E-RC05)",
  );
});

// ============================================================================
// 9. Processing claims + recovery (E-CF03; NO blind resend)
// ============================================================================

test("claims + recovery: explicit uncertainty via the frozen postRestartAction; NO blind resend across a restart", async () => {
  const f = fixture();
  f.transport.enqueue(msg(901));
  f.adapter.start();
  await f.adapter.pollOnce();
  const eventId = f.eventLog.list({ kind: "channel.message" })[0].eventId;

  // the EXCLUSIVE durable claim correlated to the event identity
  const claim = f.adapter.reserveProcessingClaim({ eventId, principalId: "principal-a" });
  assert.equal(claim.claimState, "reserved");
  // a second claim for the same live event refuses (exclusive)
  assert.throws(
    () => f.adapter.reserveProcessingClaim({ eventId, principalId: "principal-a" }),
    /EXCLUSIVE/,
  );

  // a reserved claim: processing CERTAINLY not started => revalidate
  let entries = f.adapter.recover();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].action, "revalidate_and_maybe_process");

  // the turn started; NO send evidence => explicit uncertainty (NO replay)
  f.adapter.advanceProcessingClaim(claim.claimId, "turn_started");
  entries = f.adapter.recover();
  assert.equal(entries[0].action, "explicit_uncertainty_no_replay");

  // a transport send with evidence correlated to the event => recover the
  // original delivery (still NO blind resend — the action is derived)
  const sendsBefore = f.transport.sends().length;
  await f.adapter.send({ kind: "conversational_reply", conversationId: "chat-1", text: "the response", inboundEventId: eventId });
  assert.ok(f.transport.sends().length > sendsBefore);
  entries = f.adapter.recover();
  assert.equal(entries[0].action, "recover_original_delivery");

  // RESTART: a new adapter over the SAME state dir; the claims survive and
  // recovery NEVER resends anything (automatic_resume FORBIDDEN)
  const sendsAtRestart = f.transport.sends().length;
  const restarted = new TelegramChannelAdapter({
    developmentOnly: true,
    stateDir: join(f.dir, "adapter"),
    botToken: TOKEN,
    transport: f.transport,
    bindingStore: f.bindingStore,
    eventLog: f.eventLog,
    adapterInstanceId: "telegram-instance-01",
    capabilitiesAllowlist: ["recovery.report", "receive.inbound"],
  });
  const afterRestart = restarted.recover();
  assert.equal(afterRestart.length, 1);
  assert.equal(afterRestart[0].eventId, eventId);
  assert.equal(f.transport.sends().length, sendsAtRestart, "recovery performed NO resend");

  // the claim lifecycle refuses an invalid transition
  const claim2 = restarted.reserveProcessingClaim({ eventId: "evt-other", principalId: "principal-a" });
  assert.throws(() => restarted.advanceProcessingClaim(claim2.claimId, "response_persisted"), /NOT allowed/);
  restarted.advanceProcessingClaim(claim2.claimId, "turn_started");
  restarted.advanceProcessingClaim(claim2.claimId, "indeterminate");
});

// ============================================================================
// 10. Health + lifecycle (Gateway integration)
// ============================================================================

test("health: observable with explicit errors; the disclosure is loud", async () => {
  const f = fixture();
  let h = f.adapter.health();
  assert.equal(h.running, false);
  assert.equal(h.offset, 0);
  assert.match(h.transportDisclosure, /NOT real-platform validation/);
  f.adapter.start();
  h = f.adapter.health();
  assert.equal(h.running, true);
  // an explicit transport error surfaces with an explicit count
  f.transport.failNextGetUpdates("outage");
  await assert.rejects(() => f.adapter.pollOnce());
  h = f.adapter.health();
  assert.ok(h.lastError !== null);
  assert.equal(h.consecutiveTransportFailures, 1);
  assert.ok(!h.lastError!.includes(TOKEN));
  f.adapter.stop();
  assert.equal(f.adapter.running, false);
});

test("plugin shape: createTelegramPlugin integrates start/stop with the Gateway lifecycle; the default entry NEVER activates implicitly", async () => {
  const f = fixture();
  const rpcs = new Map<string, (...args: any[]) => unknown>();
  const api = {
    bus: new EventEmitter(),
    registerRpc: (method: string, handler: (...args: any[]) => unknown) => { rpcs.set(method, handler); },
    registerDevice: (() => ({})) as any,
    unregisterDevice: (() => {}) as any,
    emitEvent: (() => {}) as any,
    callDevice: (async () => ({})) as any,
  } as unknown as GatewayApi;
  const { plugin, adapter } = createTelegramPlugin({
    developmentOnly: true,
    stateDir: join(f.dir, "adapter-plugin"),
    botToken: TOKEN,
    transport: f.transport,
    bindingStore: f.bindingStore,
    eventLog: f.eventLog,
    capabilitiesAllowlist: ["health.observe"],
  });
  assert.equal(plugin.name, "telegram-channel-adapter");
  plugin.setup(api);
  assert.equal(adapter.running, true, "setup starts the adapter (lifecycle integration)");
  assert.ok(rpcs.has("telegram.health"), "the health surface is exposed over the EXISTING rpc router");
  const health = rpcs.get("telegram.health")!();
  assert.equal((health as TelegramAdapterHealth).adapterId, "telegram-channel-adapter");
  plugin.teardown?.();
  assert.equal(adapter.running, false, "teardown stops the adapter");

  // the default plugin entry refuses implicit activation
  assert.throws(() => telegramEntry.setup(api), /explicit construction/);
});

// ===========================================================================
// E-RC05 — the ONE gated dispatch (inescapable dispatch + quiescence)
// ===========================================================================

test("E-RC05/E-BC03: dispatchThroughGate CONSUMES the durable delivery identity — the ledger's EXCLUSIVE dispatch claim is VERIFIED before the transport send (no second reserve here; the lifecycle owns the record)", async () => {
  const f = fixture();
  const dest = "telegram:telegram-instance-01:chat-1";
  // (a) the gated dispatch accepts through the gate when the ledger
  //     carries the ACTIVE exclusive dispatch claim for the delivery.
  const rec = f.adapter.outboundLedger.reserve({ kind: "conversational_reply", authorizedDestination: dest, content: "gated reply", inboundEventId: "evt-gate-a" });
  const acc = await f.adapter.dispatchThroughGate({ conversationId: "chat-1", text: "gated reply", deliveryId: rec.deliveryId });
  assert.equal(acc.accepted, true, "the gate-accepted dispatch reports accepted");
  assert.ok(acc.transportRef, "the transport acceptance reference is normalized");
  assert.ok(
    f.audits.some((a) => a.event === "telegram.outbound.dispatch_gated" && (a.detail as { deliveryId?: unknown }).deliveryId === rec.deliveryId),
    "the gated dispatch is audited explicitly WITH the consumed delivery identity (NOT 'sent' — the lifecycle owns the dispatch evidence)",
  );
  // (a2) an UNKNOWN deliveryId is UNREACHABLE through the gate
  //      (E-BC03: the gate cannot be reached with an unclaimed delivery).
  await assert.rejects(
    () => f.adapter.dispatchThroughGate({ conversationId: "chat-1", text: "x", deliveryId: "delivery-never-reserved" }),
    /ACTIVE exclusive dispatch claim|unclaimed/i,
  );
  // (a3) a MISSING deliveryId refuses (the durable identity is REQUIRED).
  await assert.rejects(
    () => f.adapter.dispatchThroughGate({ conversationId: "chat-1", text: "x" } as { conversationId: string; text: string }),
    /deliveryId/i,
  );
  // (a4) an ALREADY-SETTLED delivery refuses (the claim is resolved at
  //      the ledger dispatch — NO second transport send through the
  //      gate).
  f.adapter.outboundLedger.dispatch(rec.deliveryId, { kind: "test-acceptance", ref: "ref-1", acceptedAt: Date.now() });
  await assert.rejects(
    () => f.adapter.dispatchThroughGate({ conversationId: "chat-1", text: "x", deliveryId: rec.deliveryId }),
    /ACTIVE exclusive dispatch claim/i,
  );
  // (b) an UNREGISTERED destination refuses (E-CE10: runtime-determined).
  await assert.rejects(
    () => f.adapter.dispatchThroughGate({ conversationId: "chat-UNREGISTERED", text: "x", deliveryId: "delivery-x" }),
    /runtime registry|RUNTIME-determined/i,
  );
  // (c) an UNVERIFIED binding refuses at execution time (CURRENT authority).
  const unverifiedKey = deriveBindingKey("telegram", "telegram-instance-01", "ext-unverified-sender");
  f.bindingStore.create({ channelId: unverifiedKey.canonical, channelKind: "private", verificationSource: "pairing" });
  f.adapter.registerConversation({ conversationId: "chat-unverified", channelId: unverifiedKey.canonical, kind: "private" });
  await assert.rejects(
    () => f.adapter.dispatchThroughGate({ conversationId: "chat-unverified", text: "x", deliveryId: "delivery-x" }),
    /NOT verified/i,
  );
  // (d) WITHOUT the send.outbound capability the gated dispatch refuses
  //     (fail closed — a declared contract confers NO privileges).
  const f2 = fixture({ capabilitiesAllowlist: ["receive.inbound"] });
  await assert.rejects(
    () => f2.adapter.dispatchThroughGate({ conversationId: "chat-1", text: "x", deliveryId: "delivery-x" }),
    /allowlist|capability/i,
  );
});

test("E-RC05: quiesce() awaits deliveries started INDEPENDENTLY of polling (the drain covers the outbound dispatches — fail closed)", async () => {
  const dir = freshDir("oh-e-rc05-quiesce-");
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings") });
  const channelId = deriveBindingKey("telegram", "telegram-instance-01", "ext-sender-999").canonical;
  bindingStore.create({ channelId, channelKind: "private", verificationSource: "pairing" });
  bindingStore.verify(channelId, { principalId: "principal-a", verificationSource: "pairing" });
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  // INLINE HANGING SEND STUB (disclosed test double — NOT real-platform
  // validation): sendMessage NEVER resolves until released.
  let release: (() => void) | null = null;
  const hangingSend = {
    platform: "telegram" as const,
    getUpdates: async () => [] as { updateId: number }[],
    sendMessage: () => new Promise<{ accepted: boolean; transportRef: string; acceptedAt: number }>((resolve) => {
      release = () => resolve({ accepted: true, transportRef: "stub-ref", acceptedAt: Date.now() });
    }),
  };
  const adapter = new TelegramChannelAdapter({
    developmentOnly: true,
    stateDir: join(dir, "adapter"),
    botToken: TOKEN,
    transport: hangingSend,
    bindingStore,
    eventLog,
    adapterInstanceId: "telegram-instance-01",
    capabilitiesAllowlist: ["send.outbound"],
  });
  adapter.registerConversation({ conversationId: "chat-1", channelId, kind: "private" });
  // E-BC03: the gate consumes the durable delivery identity — the
  // ledger's EXCLUSIVE dispatch claim is reserved BEFORE the dispatch.
  const claim = adapter.outboundLedger.reserve({ kind: "conversational_reply", authorizedDestination: "telegram:telegram-instance-01:chat-1", content: "x", inboundEventId: "evt-rc05-quiesce" });
  // The dispatch is in-flight (the transport send hangs).
  const pending = adapter.dispatchThroughGate({ conversationId: "chat-1", text: "x", deliveryId: claim.deliveryId });
  await new Promise((r) => setTimeout(r, 30));
  // NO poll is in-flight — yet quiescence FAILS CLOSED: the outbound
  // dispatch is tracked (E-RC05: the drain covers deliveries started
  // independently of polling).
  const q1 = await adapter.quiesce(40);
  assert.equal(q1.quiescent, false, "an in-flight gated dispatch blocks quiescence");
  assert.ok(q1.outboundInFlight >= 1, "the outbound dispatch is counted");
  release!();
  const acc = await pending;
  assert.equal(acc.accepted, true, "the dispatch completes after the release");
  // E-BC03-R2: the HTTP completion is NOT the durable settlement — while
  // the receipt is STILL PENDING the quiescence is NOT achieved (the
  // pending-settlement marker is tracked).
  const qPending = await adapter.quiesce(40);
  assert.equal(qPending.quiescent, false, "a delivery awaiting its durable settlement blocks quiescence (E-BC03-R2)");
  assert.equal(qPending.pendingSettlement, 1, "the pending-settlement marker is tracked");
  const settled = adapter.outboundLedger.dispatch(claim.deliveryId, { kind: "test-acceptance", ref: String(acc.transportRef), acceptedAt: acc.acceptedAt ?? Date.now() });
  assert.equal(settled.state, "sent", "the receipt persists durably");
  const q2 = await adapter.quiesce(500);
  assert.equal(q2.quiescent, true, "after the dispatch settles durably, quiescence holds");
  assert.equal(q2.outboundInFlight, 0, "the counter is resolved in finally");
});