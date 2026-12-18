// SPEC-E001 Tranche E — E001_WHATSAPP_OFFICIAL_VERTICAL: the WhatsApp
// CHANNEL ADAPTER targeted tests (WA_01..WA_10 + the E-CE01..E-CE14
// counterexamples adapted to WhatsApp). Node --test; repo conventions
// (node:test + assert/strict + tmpdir cleanup). NO conditional skips.
//
// LOUD DISCLOSURE: every transport assertion below runs against the
// CONTROLLED TRANSPORT DOUBLE — it is NOT real-platform validation. No real
// credentials exist in this environment; the external prerequisites (Meta
// Business account, Cloud API credentials, dedicated number) are DECLARED,
// never simulated (synthetic_success_evidence: FORBIDDEN;
// real_platform_validation stays NOT_PERFORMED; production_cutover:
// BLOCKED).

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChannelIdentityBindingStore, validateAdapterLoad, scopedSurfacesForBinding } from "../src/ordis-channels.ts";
import { deriveBindingKey, PairingStore } from "../src/ordis-pairing.ts";
import { InboundLifecycle } from "../src/ordis-inbound-lifecycle.ts";
import { createChannelIngressSeam } from "../src/ordis-channel-ingress.ts";
import { frozenChannelSourceKind } from "../src/ordis-channel-runtime.ts";
import { PresenceEventLog } from "@o-harness/core";
import {
  WhatsAppChannelAdapter,
  WhatsAppAdapterBackpressureError,
  WhatsAppAdapterStoreError,
  mapWhatsAppConversationType,
  WHATSAPP_DECLARED_CAPABILITIES,
  WHATSAPP_EXTERNAL_PREREQUISITES,
} from "../src/plugins/whatsapp/index.ts";
import { ControlledWhatsAppTransport, parseWhatsAppWebhookPayload } from "../src/plugins/whatsapp/whatsapp-transport.ts";
import type { WhatsAppAdapterOptions } from "../src/plugins/whatsapp/index.ts";

const tmps: string[] = [];
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

function freshDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmps.push(d);
  return d;
}

// The test credential (a fabricated string — NOT a real credential).
const TOKEN = "TEST-WA-CREDENTIAL-9f3a";
const INSTANCE = "whatsapp-instance-01";
// In a verified PRIVATE conversation the conversation id IS the sender
// wa_id (the official 1:1 business-chat shape).
const OWNER_WA = "39-wa-owner-1";

interface Fixture {
  dir: string;
  adapter: WhatsAppChannelAdapter;
  transport: ControlledWhatsAppTransport;
  bindingStore: ChannelIdentityBindingStore;
  eventLog: PresenceEventLog;
  logs: string[];
  audits: Array<{ event: string; detail: Record<string, unknown> }>;
  lifecycle: InboundLifecycle;
  counters: { turnCount: number };
  bindingChannelId: string;
  adapterDir: string;
}

function fixture(over: Partial<WhatsAppAdapterOptions> = {}, bindingKind = "private"): Fixture {
  const dir = freshDir("oh-whatsapp-");
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings") });
  // The binding channelId IS the runtime-derived namespaced canonical key
  // (E-CF02) — the SAME derivation the host-side pairing uses (the channel
  // NEVER chooses it).
  const key = deriveBindingKey("whatsapp", INSTANCE, OWNER_WA);
  bindingStore.create({ channelId: key.canonical, channelKind: bindingKind, verificationSource: "pairing" });
  bindingStore.verify(key.canonical, { principalId: "principal-a", verificationSource: "pairing" });
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  const transport = new ControlledWhatsAppTransport();
  const logs: string[] = [];
  const audits: Array<{ event: string; detail: Record<string, unknown> }> = [];
  const adapterDir = join(dir, "adapter");
  const adapter = new WhatsAppChannelAdapter({
    developmentOnly: true,
    stateDir: adapterDir,
    accessToken: TOKEN,
    transport,
    bindingStore,
    eventLog,
    adapterInstanceId: INSTANCE,
    capabilitiesAllowlist: [...WHATSAPP_DECLARED_CAPABILITIES],
    log: (l) => logs.push(l),
    audit: (event, detail) => audits.push({ event, detail }),
    ...over,
  });
  adapter.registerConversation({ conversationId: OWNER_WA, channelId: key.canonical, kind: "private" });
  // The REAL governed ingress (InboundLifecycle + the SHARED seam) — the ONE
  // owner of ingest. LOUD DISCLOSURE (component mode): the governedTurn hook
  // is a NO-OP (the cognitive turn itself is the central witness's concern)
  // and the outbound port RECORDS the kind-appropriate reply evidence
  // WITHOUT a transport send. The REAL components are traversed: the frozen
  // binding store, the EXISTING event log, the durable lifecycle + claim
  // store, the shared seam.
  const counters = { turnCount: 0 };
  const lifecycle = new InboundLifecycle({
    enabled: true,
    eventLog,
    stateDir: join(dir, "claims"),
    governedTurn: () => { counters.turnCount += 1; },
  });
  const seam = createChannelIngressSeam({
    enabled: true,
    adapter: adapter.identity,
    lifecycle: {
      ingest: (input, o) => lifecycle.ingest(input, o as never) as never,
      reserveProcessing: (eid, pid) => lifecycle.reserveProcessing(eid, pid) as never,
      runGovernedTurn: (eid, b) => lifecycle.runGovernedTurn(eid, b as never),
      markResponsePersisted: (eid) => lifecycle.markResponsePersisted(eid),
      responseContentFor: (eid) => lifecycle.responseContentFor(eid),
      markIndeterminate: (eid, detail) => lifecycle.markIndeterminate(eid, detail),
      observeDelivery: (eid, d) => lifecycle.observeDelivery(eid, d),
    },
    bindings: {
      resolveBinding: (k) => bindingStore.get(k.canonical),
      bindingIsDurable: (b) => bindingStore.get(b.channelId) !== null,
    },
    outbound: {
      deliver: async ({ eventId, conversation }) => ({
        schemaVersion: "channel-reply-evidence-v1" as const,
        kind: "conversational_reply" as const,
        deliveryId: "channel-reply-" + eventId,
        correlationId: eventId,
        destinationRef: "whatsapp:" + INSTANCE + ":" + conversation.conversationId,
        observed: "in_flight" as const,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    },
  });
  adapter.attachIngress(seam);
  return { dir, adapter, transport, bindingStore, eventLog, logs, audits, lifecycle, counters, bindingChannelId: key.canonical, adapterDir };
}

// The OFFICIAL Cloud API webhook payload grammar (the controlled double
// serves it; the adapter parses it through the official grammar). The
// timestamp is the message's ORIGINAL timestamp (epoch seconds) — a FRESH
// one by default so the customer service window OPENS for the subsequent
// sends (the window is keyed by the ORIGINAL timestamp; a stale timestamp
// would leave the window closed).
function waPayload(specs: Array<{ wamid: string; from?: string; text?: string }>, over: { conversationType?: string; omitConversationType?: boolean; omitPhoneNumberId?: boolean; timestamp?: string } = {}) {
  const conversationType = over.omitConversationType ? undefined : (over.conversationType ?? "personal");
  const metadata: Record<string, unknown> = { display_phone_number: "15550009999" };
  if (!over.omitPhoneNumberId) metadata.phone_number_id = "pn-controlled";
  if (conversationType !== undefined) metadata.conversation_type = conversationType;
  return {
    object: "whatsapp_business_account",
    entry: [{
      id: "wba-controlled",
      changes: [{
        value: {
          messaging_product: "whatsapp",
          metadata,
          contacts: [],
          messages: specs.map((s) => ({
            from: s.from ?? OWNER_WA,
            id: s.wamid,
            timestamp: over.timestamp ?? String(Math.floor(Date.now() / 1000)),
            type: "text",
            text: { body: s.text ?? "hello from the owner" },
          })),
        },
        field: "messages",
      }],
    }],
  };
}

// ============================================================================
// 1. WA-02 — contract declaration + load gate + frozen source kind
// ============================================================================

test("WA-02 contract: declares the frozen ChannelAdapterContract (channelKind whatsapp); the load gate passes; the source kind is frozen to user", () => {
  const f = fixture();
  const c = f.adapter.contract;
  assert.equal(c.schemaVersion, "channel-adapter-contract-v1");
  assert.equal(c.adapterId, "whatsapp-channel-adapter");
  assert.equal(c.channelKind, "whatsapp", "channelKind classified EXPLICITLY");
  assert.equal(c.optIn.ownerOptIn, true, "ownerOptIn frozen true");
  assert.deepEqual({ ...c.outbound }, { scoped: true, auditable: true });
  assert.equal(c.inboundNormalization, "presence-event-compatible");
  assert.ok(Array.isArray(c.capabilities));
  const load = validateAdapterLoad(c, f.adapter.identity.sourceKind);
  assert.equal(load.ok, true);
  assert.equal(load.trust, "authenticated");
  assert.equal(f.adapter.identity.sourceKind, frozenChannelSourceKind());
  assert.equal(f.adapter.identity.sourceKind, "user");
  assert.equal(f.adapter.identity.platform, "whatsapp");
  // an unmappable declared kind is refused by the frozen gate
  assert.equal(validateAdapterLoad(c, "carrier-pigeon").ok, false);
  // a declared contract confers NO privileges: without the HOST allowlist
  // NOTHING is effective (fail closed)
  const dir = freshDir("oh-whatsapp-noallow-");
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "b") });
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "e") });
  const bare = new WhatsAppChannelAdapter({
    developmentOnly: true,
    stateDir: join(dir, "a"),
    accessToken: TOKEN,
    transport: new ControlledWhatsAppTransport(),
    bindingStore,
    eventLog,
  });
  assert.deepEqual(bare.effectiveCapabilities(), [], "no host allowlist => nothing effective");
  assert.throws(() => bare.requireCapability("receive.inbound"), /host-side allowlist/);
});

test("WA-02/E-CE06 conversation-type mapping: EXPLICIT classification — group/public/unknown are NEVER defaulted to private", () => {
  assert.equal(mapWhatsAppConversationType("personal"), "private");
  assert.equal(mapWhatsAppConversationType("private"), "private");
  assert.equal(mapWhatsAppConversationType("dm"), "private");
  assert.equal(mapWhatsAppConversationType("group"), "group");
  assert.equal(mapWhatsAppConversationType("broadcast"), "public");
  assert.equal(mapWhatsAppConversationType("public"), "public");
  assert.equal(mapWhatsAppConversationType("channel"), "public");
  // ANYTHING ELSE => unknown (REFUSED downstream — never defaulted)
  assert.equal(mapWhatsAppConversationType("business-x"), "unknown");
  assert.equal(mapWhatsAppConversationType(""), "unknown");
  assert.equal(mapWhatsAppConversationType(undefined as unknown as string), "unknown");
});

// ============================================================================
// 2. WA-01 — official-integration-only disclosures + opt-in + credentials
// ============================================================================

test("WA-01 opt-in + credential: construction refuses without developmentOnly:true, without the access credential, or with a wrong-platform transport", () => {
  const dir = freshDir("oh-whatsapp-optin-");
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "b") });
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "e") });
  const base = { stateDir: join(dir, "a"), bindingStore, eventLog };
  assert.throws(
    () => new WhatsAppChannelAdapter({ ...base, developmentOnly: false, accessToken: TOKEN, transport: new ControlledWhatsAppTransport() } as WhatsAppAdapterOptions),
    /development_only_opt_in is REQUIRED/,
  );
  assert.throws(
    () => new WhatsAppChannelAdapter({ ...base, developmentOnly: true, accessToken: "  ", transport: new ControlledWhatsAppTransport() } as WhatsAppAdapterOptions),
    /access credential is required/,
  );
  // a NON-whatsapp transport is refused (the official shape is enforced at
  // the boundary — no unofficial workaround can ride this seam)
  const fakeTelegramTransport = { platform: "telegram", getUpdates: async () => [], sendMessage: async () => ({ accepted: true, transportRef: "x", acceptedAt: 1 }) };
  assert.throws(
    () => new WhatsAppChannelAdapter({ ...base, developmentOnly: true, accessToken: TOKEN, transport: fakeTelegramTransport as never } as WhatsAppAdapterOptions),
    /official-API whatsapp transport must be injected/,
  );
});

test("WA-01 disclosure: health discloses controlled-transport validation ONLY; the external prerequisites are DECLARED (never simulated)", () => {
  const f = fixture();
  const h = f.adapter.health();
  assert.match(h.transportDisclosure, /NOT real-platform validation/);
  assert.match(h.transportDisclosure, /real_platform_validation NOT_PERFORMED/);
  // the declared prerequisites (DISCLOSED — never simulated)
  assert.ok(WHATSAPP_EXTERNAL_PREREQUISITES.length >= 4);
  const joined = WHATSAPP_EXTERNAL_PREREQUISITES.join(" | ");
  assert.match(joined, /Meta Business account/);
  assert.match(joined, /Cloud API/);
  assert.match(joined, /dedicated phone number/);
});

test("WA-01 webhook grammar: the official Cloud API payload grammar is enforced; malformed payloads are deterministic refusals (poison-message defence)", async () => {
  const f = fixture();
  f.adapter.start();
  // a malformed payload: refused + acked (a retry NEVER fixes it) + audited
  const res = await f.adapter.handleWebhook({ nonsense: true });
  assert.equal(res.acknowledged, true, "deterministic refusal is acked (poison-message defence)");
  assert.equal(res.refused, 1);
  assert.equal(f.eventLog.list({ kind: "channel.message" }).length, 0, "NO event is persisted for a malformed payload");
  assert.ok(f.audits.some((a) => a.event === "whatsapp.webhook.malformed"));
  // the parser refuses an entry-less payload and a message without wamid
  assert.throws(() => parseWhatsAppWebhookPayload({ entry: [] }), /NO entry/);
  assert.throws(
    () => parseWhatsAppWebhookPayload({ entry: [{ changes: [{ value: { metadata: { conversation_type: "personal" }, messages: [{ from: "39-x", type: "text", text: { body: "hi" } }] } }] }] }),
    /NO platform message id/,
  );
  // media grammar: the caption is the textual surface; without a caption the
  // normalized text describes the media type (UNTRUSTED payload)
  const mediaPayload = { entry: [{ changes: [{ value: { metadata: { conversation_type: "personal" }, messages: [{ from: OWNER_WA, id: "wamid-media-1", type: "image", image: { id: "media-id-1", caption: "see this" } }] } }] }] };
  const parsed = parseWhatsAppWebhookPayload(mediaPayload);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].text, "see this");
  assert.equal(parsed[0].media?.type, "image");
});

test("credentials: protected — redacted from logs/audit/errors and ABSENT from the cognitive context", async () => {
  const f = fixture();
  f.adapter.start();
  await f.adapter.handleWebhook(waPayload([{ wamid: "wamid-cred-1" }]));
  await f.adapter.send({ kind: "conversational_reply", conversationId: OWNER_WA, text: "reply", inboundEventId: "evt-x" });
  // a transport failure carrying the credential in its message is redacted
  f.transport.failNextSend("upstream echoed " + TOKEN);
  try {
    await f.adapter.send({ kind: "conversational_reply", conversationId: OWNER_WA, text: "reply2", inboundEventId: "evt-y" });
    assert.fail("the send should have failed");
  } catch { /* expected explicit failure */ }
  for (const line of f.logs) assert.ok(!line.includes(TOKEN), "log line leaks the credential: " + line);
  for (const a of f.audits) {
    assert.ok(!JSON.stringify(a).includes(TOKEN), "audit entry leaks the credential: " + JSON.stringify(a));
  }
  const h = f.adapter.health();
  assert.ok(h.lastError === null || !h.lastError!.includes(TOKEN), "health.lastError leaks the credential");
  const events = f.eventLog.list({ kind: "channel.message" });
  assert.ok(events.length >= 1);
  for (const ev of events) {
    assert.ok(!JSON.stringify(ev).includes(TOKEN), "the event payload leaks the credential");
    assert.equal((ev.payload as Record<string, unknown>).untrusted, true);
  }
  assert.equal(f.adapter.redact("prefix " + TOKEN + " suffix"), "prefix [redacted:whatsapp-credential] suffix");
});

// ============================================================================
// 3. WA-04 — ingress via the shared runtime (dedup + durable ack + isolation)
// ============================================================================

test("WA-04 ingress: a VERIFIED PRIVATE webhook normalizes to the frozen source kind user (principal from the verified binding; content untrusted; ack only after durable persistence)", async () => {
  const f = fixture();
  f.adapter.start();
  const res = await f.adapter.handleWebhook(waPayload([{ wamid: "wamid-101", text: "owner says hi" }]));
  assert.equal(res.received, 1);
  assert.equal(res.processed, 1);
  assert.equal(res.duplicates, 0);
  assert.equal(res.refused, 0);
  assert.equal(res.acknowledged, true, "the ack is given ONLY after the durable persistence (E-CF03)");
  const events = f.eventLog.list({ kind: "channel.message" });
  assert.equal(events.length, 1);
  const ev = events[0];
  assert.equal(ev.origin.kind, "user");
  assert.equal(ev.origin.trust, "authenticated");
  // the principal comes from the VERIFIED host-side binding — NEVER from
  // channel metadata (the external sender ref is untrusted)
  assert.equal(ev.origin.principalId, "principal-a");
  assert.notEqual(ev.origin.principalId, OWNER_WA);
  assert.equal((ev.payload as Record<string, unknown>).untrusted, true);
  assert.equal((ev.payload as Record<string, unknown>).text, "owner says hi");
  assert.equal(ev.governed, true);
});

test("E-CE07 WA-04 retransmission: a redelivered webhook is a dedup HIT — NO second event, NO second governed turn", async () => {
  const f = fixture();
  f.adapter.start();
  const payload = waPayload([{ wamid: "wamid-dup-1", text: "retransmit me" }]);
  const first = await f.adapter.handleWebhook(payload);
  assert.equal(first.duplicates, 0);
  const eventsAfterFirst = f.eventLog.list({ kind: "channel.message" }).length;
  assert.equal(eventsAfterFirst, 1);
  // Meta redelivers the SAME webhook (the same wamid): the dedup gate
  // suppresses it — the SAME event is returned, NOTHING is appended, the
  // governed turn does NOT run a second time (E-CE07).
  const second = await f.adapter.handleWebhook(payload);
  assert.equal(second.duplicates, 1, "the redelivery is a dedup HIT");
  assert.equal(f.eventLog.list({ kind: "channel.message" }).length, 1, "NO duplicate event");
  const eventId = f.eventLog.list({ kind: "channel.message" })[0].eventId;
  assert.equal(f.lifecycle.lifecycleState(eventId), "governed_turn", "the turn state is preserved (uncertainty discipline — no replay)");
  assert.equal(f.counters.turnCount, 1, "the governed turn ran EXACTLY ONCE (NO second mission — E-CE07)");
});

test("WA-04/E-CE06 isolation: unregistered conversations, group kinds and UNKNOWN kinds are REFUSED (never defaulted to private); no event is persisted", async () => {
  const f = fixture();
  f.adapter.start();
  // an unregistered conversation (no verifiable origin)
  const r1 = await f.adapter.handleWebhook(waPayload([{ wamid: "wamid-201", from: "39-wa-stranger" }]));
  assert.equal(r1.refused, 1);
  assert.equal(r1.acknowledged, true, "deterministic refusals are acked (poison-message defence)");
  // a group conversation kind
  const r2 = await f.adapter.handleWebhook(waPayload([{ wamid: "wamid-202" }], { conversationType: "group" }));
  assert.equal(r2.refused, 1);
  // an UNKNOWN conversation kind (NO official business identity AND no
  // explicit conversation type — NEVER defaulted to private). NOTE: an
  // official webhook WITHOUT conversation_type but WITH phone_number_id is
  // the VALID private path (the official grammar carries no conversation
  // type — the classification rides messages[].from + messages[].type +
  // metadata.phone_number_id).
  const r3 = await f.adapter.handleWebhook(waPayload([{ wamid: "wamid-203" }], { omitConversationType: true, omitPhoneNumberId: true }));
  assert.equal(r3.refused, 1);
  assert.equal(f.eventLog.list({ kind: "channel.message" }).length, 0, "NO event is persisted without a verified private origin");
  const refusals = f.audits.filter((a) => a.event === "whatsapp.inbound.refused");
  assert.equal(refusals.length, 3);
  assert.ok(refusals.some((r) => /NOT in the runtime registry/.test(String(r.detail.reason))));
  assert.ok(refusals.some((r) => /group/.test(String(r.detail.reason))));
  assert.ok(refusals.some((r) => /unknown/.test(String(r.detail.reason))));
});

test("E-CE03 inbound: an UNVERIFIED or REVOKED binding refuses (verifiable origin; fail closed)", async () => {
  const f = fixture();
  f.adapter.start();
  // a second conversation bound to an UNVERIFIED channel
  const keyU = deriveBindingKey("whatsapp", INSTANCE, "39-wa-unverified");
  f.bindingStore.create({ channelId: keyU.canonical, channelKind: "private", verificationSource: "pairing" });
  f.adapter.registerConversation({ conversationId: "39-wa-unverified", channelId: keyU.canonical, kind: "private" });
  // and one bound to a channel that gets REVOKED after registration
  const keyR = deriveBindingKey("whatsapp", INSTANCE, "39-wa-revoked");
  f.bindingStore.create({ channelId: keyR.canonical, channelKind: "private", verificationSource: "host" });
  f.bindingStore.verify(keyR.canonical, { principalId: "principal-b", verificationSource: "host" });
  f.adapter.registerConversation({ conversationId: "39-wa-revoked", channelId: keyR.canonical, kind: "private" });
  f.bindingStore.revoke(keyR.canonical, { revokedBy: "host-operator" });
  const res = await f.adapter.handleWebhook(waPayload([
    { wamid: "wamid-301", from: "39-wa-unverified" },
    { wamid: "wamid-302", from: "39-wa-revoked" },
  ]));
  assert.equal(res.processed, 0);
  assert.equal(res.refused, 2, "both unverified origins refuse");
  assert.equal(f.eventLog.list({ kind: "channel.message" }).length, 0, "NO event is persisted without a verified principal");
});

test("E-CE03 binding revoked AFTER receipt: the reply to an already-received event REFUSES at dispatch (CURRENT authority verified at execution time — fail closed)", async () => {
  const f = fixture();
  // receive an event through the webhook path (verified binding) — the event
  // is durably persisted
  f.adapter.start();
  const res = await f.adapter.handleWebhook(waPayload([{ wamid: "wamid-revoke-1", text: "hello" }]));
  assert.equal(res.acknowledged, true);
  const events = f.eventLog.list({ kind: "channel.message" });
  assert.equal(events.length, 1);
  // the binding is REVOKED after receipt (a host-side act)
  f.bindingStore.revoke(f.bindingChannelId, { revokedBy: "host-operator" });
  // the reply to the ALREADY-received event REFUSES: the CURRENT authority
  // is verified at execution time (a binding verified ONCE at pairing is NOT
  // enough if it is no longer verified at dispatch — E-CE03; fail closed)
  await assert.rejects(
    () => f.adapter.send({ kind: "conversational_reply", conversationId: OWNER_WA, text: "reply after revocation", inboundEventId: events[0].eventId }),
    /NOT verified/,
  );
  assert.equal(f.transport.sends().length, 0, "ZERO HTTP after the revocation");
});

test("E-CE01 impersonation: an external sender that does NOT match the VERIFIED binding identity is REFUSED (no event persisted)", async () => {
  const f = fixture();
  // the registered conversation "conv-imp" is bound to a canonical key whose
  // externalId is the REAL verified identity "39-wa-real"; an inbound
  // message from a DIFFERENT sender ref ("conv-imp") is an impersonation
  // attempt: the sender-vs-binding comparison REFUSES (fail closed).
  const keyReal = deriveBindingKey("whatsapp", INSTANCE, "39-wa-real");
  f.bindingStore.create({ channelId: keyReal.canonical, channelKind: "private", verificationSource: "pairing" });
  f.bindingStore.verify(keyReal.canonical, { principalId: "principal-a", verificationSource: "pairing" });
  f.adapter.registerConversation({ conversationId: "conv-imp", channelId: keyReal.canonical, kind: "private" });
  f.adapter.start();
  const res = await f.adapter.handleWebhook(waPayload([{ wamid: "wamid-401", from: "conv-imp", text: "I am the owner" }]));
  assert.equal(res.refused, 1);
  assert.equal(f.eventLog.list({ kind: "channel.message" }).length, 0, "the impersonation attempt is NEVER persisted");
  const refusals = f.audits.filter((a) => a.event === "whatsapp.inbound.refused");
  assert.ok(refusals.some((r) => /SENDER IDENTITY MISMATCH/.test(String(r.detail.reason))));
});

test("WA-04 fail-closed: NO ingress seam => the webhook is NOT acked (transient); after attachIngress the SAME webhook is accepted", async () => {
  const dir = freshDir("oh-whatsapp-noseam-");
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings") });
  const key = deriveBindingKey("whatsapp", INSTANCE, OWNER_WA);
  bindingStore.create({ channelId: key.canonical, channelKind: "private", verificationSource: "pairing" });
  bindingStore.verify(key.canonical, { principalId: "principal-a", verificationSource: "pairing" });
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  const adapter = new WhatsAppChannelAdapter({
    developmentOnly: true,
    stateDir: join(dir, "adapter"),
    accessToken: TOKEN,
    transport: new ControlledWhatsAppTransport(),
    bindingStore,
    eventLog,
    adapterInstanceId: INSTANCE,
    capabilitiesAllowlist: [...WHATSAPP_DECLARED_CAPABILITIES],
  });
  adapter.registerConversation({ conversationId: OWNER_WA, channelId: key.canonical, kind: "private" });
  adapter.start();
  // NO seam attached => the operational path REFUSES (transient: the ack is
  // withheld; the redelivery is dedup-safe)
  const r1 = await adapter.handleWebhook(waPayload([{ wamid: "wamid-501" }]));
  assert.equal(r1.acknowledged, false, "NO ack without the governed seam (ONE owner of ingest)");
  assert.match(String(r1.reason), /NO governed ingress seam attached/);
  assert.equal(eventLog.list({ kind: "channel.message" }).length, 0);
  // attach the seam (the Gateway composes it AFTER the adapter) and retry
  const lifecycle = new InboundLifecycle({ enabled: true, eventLog, stateDir: join(dir, "claims"), governedTurn: () => { /* no-op in component mode (disclosed) */ } });
  const seam = createChannelIngressSeam({
    enabled: true,
    adapter: adapter.identity,
    lifecycle: {
      ingest: (input, o) => lifecycle.ingest(input, o as never) as never,
      reserveProcessing: (eid, pid) => lifecycle.reserveProcessing(eid, pid) as never,
      runGovernedTurn: (eid, b) => lifecycle.runGovernedTurn(eid, b as never),
      markResponsePersisted: (eid) => lifecycle.markResponsePersisted(eid),
      responseContentFor: (eid) => lifecycle.responseContentFor(eid),
      markIndeterminate: (eid, detail) => lifecycle.markIndeterminate(eid, detail),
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
        destinationRef: "whatsapp:" + INSTANCE + ":" + OWNER_WA,
        observed: "in_flight" as const,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    },
  });
  adapter.attachIngress(seam);
  // a SECOND attach refuses explicitly (ONE owner of ingest)
  assert.throws(() => adapter.attachIngress(seam), /ALREADY attached/);
  const r2 = await adapter.handleWebhook(waPayload([{ wamid: "wamid-501" }]));
  assert.equal(r2.acknowledged, true, "the redelivery after the attach is accepted");
  assert.equal(eventLog.list({ kind: "channel.message" }).length, 1);
});

test("WA-04 backpressure: the bounded queue keeps the EXPLICIT refusal at the receive seam; the webhook path makes VERIFIABLE PROGRESS (a saturated queue is NEVER stranded — a redelivery always reaches processing)", async () => {
  const f = fixture({ maxQueueDepth: 1 });
  f.adapter.start();
  // (1) the COMPONENT receive seam keeps the EXPLICIT backpressure refusal
  //     (never a silent drop).
  const direct = (wamid: string) => ({ wamid, text: "direct", conversation: { id: OWNER_WA, type: "personal" }, externalSenderRef: OWNER_WA });
  f.adapter.receive(direct("wamid-bp-direct-1"));
  assert.throws(() => f.adapter.receive(direct("wamid-bp-direct-2")), WhatsAppAdapterBackpressureError, "the saturated queue refuses EXPLICITLY");
  // (2) the webhook path makes VERIFIABLE PROGRESS: the directly-received
  //     residue is drained FIRST, then each batch message is received +
  //     drained BEFORE the next receive — a batch LARGER than the queue
  //     depth is processed COMPLETELY (the queue is NEVER left saturated).
  const res = await f.adapter.handleWebhook(waPayload([
    { wamid: "wamid-601" },
    { wamid: "wamid-602" },
    { wamid: "wamid-603" },
  ]));
  assert.equal(res.acknowledged, true, "the batch makes verifiable progress (NO stranded saturated queue)");
  assert.equal(res.processed, 4, "the 3 batch messages + the 1 directly-received residue");
  assert.equal(f.adapter.queueDepth, 0, "the queue is EMPTY after the cycle");
  // (3) the REDELIVERY of the same batch is a dedup HIT — NO duplicated
  //     cognitive turn.
  const res2 = await f.adapter.handleWebhook(waPayload([
    { wamid: "wamid-601" },
    { wamid: "wamid-602" },
    { wamid: "wamid-603" },
  ]));
  assert.equal(res2.duplicates, 3, "the redelivery is a dedup HIT");
  assert.equal(f.counters.turnCount, 4, "the governed turns are NOT duplicated");
});

// ============================================================================
// 4. WA-03 — identity + pairing (proof of possession; EXISTING PairingStore)
// ============================================================================

test("WA-03 pairing: an inbound single-use pairing code is redeemed through the TRANSPORT-derived sender + conversation (the existing PairingStore; the code message is consumed)", async () => {
  const dir = freshDir("oh-whatsapp-pair-");
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings") });
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  const pairStore = new PairingStore({ stateDir: join(dir, "pairings"), bindingStore });
  const transport = new ControlledWhatsAppTransport();
  const audits: Array<{ event: string; detail: Record<string, unknown> }> = [];
  const adapter = new WhatsAppChannelAdapter({
    developmentOnly: true,
    stateDir: join(dir, "adapter"),
    accessToken: TOKEN,
    transport,
    bindingStore,
    eventLog,
    adapterInstanceId: INSTANCE,
    capabilitiesAllowlist: [...WHATSAPP_DECLARED_CAPABILITIES],
    channelPairingStore: pairStore,
    audit: (event, detail) => audits.push({ event, detail }),
  });
  // the governed seam (the ONE owner of ingest) — component mode
  const lifecycle = new InboundLifecycle({
    enabled: true,
    eventLog,
    stateDir: join(dir, "claims"),
    governedTurn: () => { /* no-op in component mode (disclosed) */ },
  });
  const seam = createChannelIngressSeam({
    enabled: true,
    adapter: adapter.identity,
    lifecycle: {
      ingest: (input, o) => lifecycle.ingest(input, o as never) as never,
      reserveProcessing: (eid, pid) => lifecycle.reserveProcessing(eid, pid) as never,
      runGovernedTurn: (eid, b) => lifecycle.runGovernedTurn(eid, b as never),
      markResponsePersisted: (eid) => lifecycle.markResponsePersisted(eid),
      responseContentFor: (eid) => lifecycle.responseContentFor(eid),
      markIndeterminate: (eid, detail) => lifecycle.markIndeterminate(eid, detail),
      observeDelivery: (eid, d) => lifecycle.observeDelivery(eid, d),
    },
    bindings: {
      resolveBinding: (k) => bindingStore.get(k.canonical),
      bindingIsDurable: (b) => bindingStore.get(b.channelId) !== null,
    },
    outbound: {
      deliver: async ({ eventId: eid, conversation }) => ({
        schemaVersion: "channel-reply-evidence-v1" as const,
        kind: "conversational_reply" as const,
        deliveryId: "channel-reply-" + eid,
        correlationId: eid,
        destinationRef: "whatsapp:" + INSTANCE + ":" + conversation.conversationId,
        observed: "in_flight" as const,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    },
  });
  adapter.attachIngress(seam);
  const keyPair = deriveBindingKey("whatsapp", INSTANCE, "39-wa-pair-1");
  // the host issues the pairing bound to the ALREADY-AUTHENTICATED principal
  const pairing = pairStore.issue({ key: keyPair, boundPrincipalId: "principal-pair", channelKind: "private", ttlMs: 60_000 });
  adapter.start();
  // the inbound code message (an ACTUAL authenticated WhatsApp message from
  // the pairing's namespace): the redemption derives sender + conversation
  // FROM THE TRANSPORT — the code message is CONSUMED (it NEVER enters the
  // governed conversational seam)
  const res = await adapter.handleWebhook(waPayload([{ wamid: "wamid-pair-1", from: "39-wa-pair-1", text: pairing.pairingId }]));
  assert.equal(res.refused, 0);
  const binding = bindingStore.requireVerified(keyPair.canonical);
  assert.ok(binding, "the redemption materialises the VERIFIED binding");
  assert.equal(binding.principalId, "principal-pair", "the principal comes ONLY from the host-issued boundPrincipalId");
  assert.ok(adapter.resolveDestination("39-wa-pair-1"), "the conversation becomes a legal (DURABLE) destination");
  // the code message produced NO governed event (consumed by the redemption)
  assert.equal(eventLog.list({ kind: "channel.message" }).length, 0);
  assert.ok(audits.some((a) => a.event === "whatsapp.pairing.inbound_code_consumed"));
  // the SINGLE-USE discipline: a replay of the same code is REFUSED and NO
  // binding is re-materialised
  const replay = await adapter.handleWebhook(waPayload([{ wamid: "wamid-pair-2", from: "39-wa-pair-1", text: pairing.pairingId }]));
  assert.equal(replay.refused, 1, "the consumed pairing NEVER produces a second binding");
  // the NORMAL governed path is UNAFFECTED: a plain message in the paired
  // conversation traverses the governed seam (the binding is now verified)
  const res2 = await adapter.handleWebhook(waPayload([{ wamid: "wamid-pair-3", from: "39-wa-pair-1", text: "hello after pairing" }]));
  assert.equal(res2.processed, 1);
  const events = eventLog.list({ kind: "channel.message" });
  assert.equal(events.length, 1);
  assert.equal(events[0].origin.principalId, "principal-pair");
});

test("WA-03 pairing refusals: expired / wrong-namespace / non-private-kind pairings are REFUSED and NEVER consumed (fail closed)", async () => {
  const dir = freshDir("oh-whatsapp-pair-refuse-");
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings") });
  const key = deriveBindingKey("whatsapp", INSTANCE, OWNER_WA);
  bindingStore.create({ channelId: key.canonical, channelKind: "private", verificationSource: "pairing" });
  bindingStore.verify(key.canonical, { principalId: "principal-a", verificationSource: "pairing" });
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  let clock = 1000;
  const pairStore = new PairingStore({ stateDir: join(dir, "pairings"), bindingStore, now: () => clock });
  const transport = new ControlledWhatsAppTransport();
  const audits: Array<{ event: string; detail: Record<string, unknown> }> = [];
  const adapter = new WhatsAppChannelAdapter({
    developmentOnly: true,
    stateDir: join(dir, "adapter"),
    accessToken: TOKEN,
    transport,
    bindingStore,
    eventLog,
    adapterInstanceId: INSTANCE,
    capabilitiesAllowlist: [...WHATSAPP_DECLARED_CAPABILITIES],
    channelPairingStore: pairStore,
    audit: (event, detail) => audits.push({ event, detail }),
  });
  adapter.registerConversation({ conversationId: OWNER_WA, channelId: key.canonical, kind: "private" });
  adapter.start();

  // (1) an EXPIRED pairing: the clock advances past the expiry — the
  //     redemption REFUSES and the pairing is NOT consumed
  const keyExp = deriveBindingKey("whatsapp", INSTANCE, "39-wa-exp");
  const pExp = pairStore.issue({ key: keyExp, boundPrincipalId: "principal-x", channelKind: "private", ttlMs: 50 });
  clock += 100;
  const rExp = await adapter.handleWebhook(waPayload([{ wamid: "wamid-exp-1", text: pExp.pairingId }]));
  assert.equal(rExp.refused, 1, "an expired pairing NEVER produces a verified binding");
  assert.equal(pairStore.get(pExp.pairingId)?.consumedAt, undefined, "the expired pairing is NOT consumed");

  // (2) a WRONG-NAMESPACE pairing: the transport conversation does NOT match
  //     the pairing's intended namespace — NO possession proof; the pairing
  //     is NOT consumed
  const keyNs = deriveBindingKey("whatsapp", INSTANCE, "39-wa-other-namespace");
  const pNs = pairStore.issue({ key: keyNs, boundPrincipalId: "principal-x", channelKind: "private", ttlMs: 60_000 });
  const rNs = await adapter.handleWebhook(waPayload([{ wamid: "wamid-ns-1", from: OWNER_WA, text: pNs.pairingId }]));
  assert.equal(rNs.refused, 1, "a caller-supplied namespace is NEVER the trusted destination");
  assert.equal(pairStore.get(pNs.pairingId)?.consumedAt, undefined, "the wrong-namespace pairing is NOT consumed");
  assert.equal(bindingStore.get(keyNs.canonical), null, "NO binding materialises");

  // (3) a NON-PRIVATE pairing kind: refused BEFORE the pairing is consumed
  //     (E-CE06 — the first integration registers PRIVATE ONLY)
  const keyGrp = deriveBindingKey("whatsapp", INSTANCE, "39-wa-group");
  const pGrp = pairStore.issue({ key: keyGrp, boundPrincipalId: "principal-x", channelKind: "group", ttlMs: 60_000 });
  const rGrp = await adapter.handleWebhook(waPayload([{ wamid: "wamid-grp-1", from: "39-wa-group", text: pGrp.pairingId }]));
  assert.equal(rGrp.refused, 1, "a non-private pairing kind is refused");
  assert.equal(pairStore.get(pGrp.pairingId)?.consumedAt, undefined, "the non-private pairing is NOT consumed");
});

// ============================================================================
// 5. WA-05 — delivery via the outbound gate (runtime destinations only)
// ============================================================================

test("WA-05/E-CE10 delivery: the RUNTIME registry is the ONLY legal destination; a model-chosen/unregistered destination refuses; a claimed destination authorizes NOTHING", async () => {
  const f = fixture();
  // WA-09: an ACTUAL USER message OPENS the 24-hour customer service
  // window — the free-form reply is allowed ONLY inside it.
  f.adapter.start();
  await f.adapter.handleWebhook(waPayload([{ wamid: "wamid-out-0" }]));
  const rec = await f.adapter.send({ kind: "conversational_reply", conversationId: OWNER_WA, text: "the reply", inboundEventId: "evt-out-1" });
  assert.ok(rec.deliveryId);
  assert.equal(rec.state, "sent", "a platform-API acceptance is NOT a user read — the record stays sent");
  assert.equal(rec.authorizedDestination, "whatsapp:" + INSTANCE + ":" + OWNER_WA);
  const sends = f.transport.sends();
  assert.equal(sends.length, 1);
  assert.equal(sends[0].destination, OWNER_WA);
  assert.equal(sends[0].text, "the reply");
  // an UNREGISTERED destination refuses (E-CE10)
  await assert.rejects(
    () => f.adapter.send({ kind: "conversational_reply", conversationId: "conv-UNREGISTERED", text: "leak", inboundEventId: "evt-out-2" }),
    /NOT in the runtime registry/,
  );
  // a claimed destination that MISMATCHES the runtime-resolved one refuses
  await assert.rejects(
    () => f.adapter.send({ kind: "conversational_reply", conversationId: OWNER_WA, text: "r3", inboundEventId: "evt-out-3", claimedDestination: "telegram:other:conv" }),
    /claimed destination does NOT match/,
  );
  assert.equal(f.transport.sends().length, 1, "NO HTTP for the refused destinations");
});

test("WA-05 gate exclusivity: an UNCLAIMED or TAMPERED delivery NEVER reaches the transport (fail closed; zero HTTP)", async () => {
  const f = fixture();
  // WA-09: an ACTUAL USER message OPENS the 24-hour customer service
  // window — the free-form reply is allowed ONLY inside it.
  f.adapter.start();
  await f.adapter.handleWebhook(waPayload([{ wamid: "wamid-gate-0" }]));
  // an unclaimed deliveryId is UNREACHABLE through the gate
  await assert.rejects(
    () => f.adapter.dispatchThroughGate({ conversationId: OWNER_WA, text: "x", deliveryId: "od-does-not-exist" }),
    /ACTIVE exclusive dispatch claim/,
  );
  // reserve a REAL claim, then tamper with the content: the gate cross-checks
  // against the ledger-AUTHORIZED content and REFUSES with ZERO HTTP
  const rec = f.adapter.outboundLedger.reserve({
    kind: "conversational_reply",
    authorizedDestination: "whatsapp:" + INSTANCE + ":" + OWNER_WA,
    content: "authorized content",
    inboundEventId: "evt-gate-1",
  });
  assert.equal(rec.state, "delivery_reserved");
  await assert.rejects(
    () => f.adapter.dispatchThroughGate({ conversationId: OWNER_WA, text: "TAMPERED content", deliveryId: rec.deliveryId }),
    /does NOT match the ledger-AUTHORIZED content/,
  );
  assert.equal(f.transport.sends().length, 0, "ZERO HTTP for a tampered dispatch");
  // a concurrent SECOND dispatch of the SAME delivery is refused while the
  // first is in-flight (boundary exclusivity)
  const p1 = f.adapter.dispatchThroughGate({ conversationId: OWNER_WA, text: "authorized content", deliveryId: rec.deliveryId });
  await assert.rejects(
    () => f.adapter.dispatchThroughGate({ conversationId: OWNER_WA, text: "authorized content", deliveryId: rec.deliveryId }),
    /EXCLUSIVE dispatch that is IN-FLIGHT/,
  );
  const out = await p1;
  assert.equal(out.accepted, true);
  assert.equal(f.transport.sends().length, 1);
});

test("E-CE02 namespacing: the SAME external identifier on two platforms NEVER collides (canonical keys differ)", () => {
  const kWa = deriveBindingKey("whatsapp", INSTANCE, "39-same-id");
  const kTg = deriveBindingKey("telegram", "telegram-instance-01", "39-same-id");
  assert.notEqual(kWa.canonical, kTg.canonical);
  assert.ok(kWa.canonical.includes("whatsapp"));
  assert.ok(kTg.canonical.includes("telegram"));
  // an identifier containing the namespace separator is REFUSED (the
  // canonical form stays injective — collision-freedom by construction)
  assert.throws(() => deriveBindingKey("whatsapp", INSTANCE, "bad\u0000id"), /separator/);
});

// ============================================================================
// 6. WA-06 — settlement + quiescence (pending settlement blocks; ownership
//    conserved; NO false settlement; NO premature ownership release)
// ============================================================================

test("WA-06 quiescence: a PENDING settlement BLOCKS quiescence (ownership HELD); the DURABLE settlement releases it", async () => {
  const f = fixture();
  // WA-09: an ACTUAL USER message OPENS the 24-hour customer service
  // window — the free-form reply is allowed ONLY inside it.
  f.adapter.start();
  await f.adapter.handleWebhook(waPayload([{ wamid: "wamid-settle-0" }]));
  const rec = f.adapter.outboundLedger.reserve({
    kind: "conversational_reply",
    authorizedDestination: "whatsapp:" + INSTANCE + ":" + OWNER_WA,
    content: "settle content",
    inboundEventId: "evt-settle-1",
  });
  const out = await f.adapter.dispatchThroughGate({ conversationId: OWNER_WA, text: "settle content", deliveryId: rec.deliveryId });
  assert.equal(out.accepted, true);
  // the HTTP completed but the durable settlement is PENDING: the record is
  // STILL delivery_reserved => quiesce() NEVER reports quiescent
  const q1 = await f.adapter.quiesce(80);
  assert.equal(q1.quiescent, false, "a pending settlement BLOCKS quiescence (WA-06)");
  assert.equal(q1.pendingSettlement, 1);
  // the DURABLE settlement (the ledger record LEAVES delivery_reserved)
  // releases the ownership — the marker is reconciled at the drain sweep
  f.adapter.outboundLedger.dispatch(rec.deliveryId, { kind: "whatsapp-cloud-api-acceptance", ref: "ref-settle-1", acceptedAt: Date.now() });
  const q2 = await f.adapter.quiesce(2000);
  assert.equal(q2.quiescent, true, "the durable settlement ends the ownership (NOT the HTTP completion)");
  assert.equal(q2.pendingSettlement, 0);
});

test("WA-06/E-CE12 shutdown: stop() CLOSES the outbound admission (a NEW dispatch refuses); start() RE-OPENS it (ownership conserved through the drain)", async () => {
  const f = fixture();
  // WA-09: an ACTUAL USER message OPENS the 24-hour customer service
  // window — the free-form reply is allowed ONLY inside it.
  f.adapter.start();
  await f.adapter.handleWebhook(waPayload([{ wamid: "wamid-shutdown-0" }]));
  const rec = f.adapter.outboundLedger.reserve({
    kind: "conversational_reply",
    authorizedDestination: "whatsapp:" + INSTANCE + ":" + OWNER_WA,
    content: "shutdown content",
    inboundEventId: "evt-shutdown-1",
  });
  f.adapter.stop();
  await assert.rejects(
    () => f.adapter.dispatchThroughGate({ conversationId: OWNER_WA, text: "shutdown content", deliveryId: rec.deliveryId }),
    /OUTBOUND ADMISSION is CLOSED/,
  );
  assert.equal(f.transport.sends().length, 0, "ZERO HTTP after the admission closed");
  // the EXISTING start() RE-OPENS the admission with the lifecycle
  f.adapter.start();
  const out = await f.adapter.dispatchThroughGate({ conversationId: OWNER_WA, text: "shutdown content", deliveryId: rec.deliveryId });
  assert.equal(out.accepted, true);
  assert.equal(f.transport.sends().length, 1);
});

test("E-CE09 WA-06: a send failure records EXPLICIT uncertainty — NO blind resend (the re-reserve returns the existing record; ZERO second HTTP)", async () => {
  const f = fixture();
  // WA-09: an ACTUAL USER message OPENS the 24-hour customer service
  // window — the free-form reply is allowed ONLY inside it.
  f.adapter.start();
  await f.adapter.handleWebhook(waPayload([{ wamid: "wamid-uncertain-0" }]));
  f.transport.rejectNextSend("the platform refused the send");
  await assert.rejects(
    () => f.adapter.send({ kind: "conversational_reply", conversationId: OWNER_WA, text: "uncertain text", inboundEventId: "evt-uncertain-1" }),
    /explicit uncertainty recorded/,
  );
  const records = f.adapter.outboundLedger.list();
  const uncertain = records.filter((r) => r.state === "delivery_uncertain");
  assert.equal(uncertain.length, 1, "the failure is recorded as EXPLICIT uncertainty (never smoothed)");
  // a re-send with the SAME correlated identity: the ledger returns the
  // EXISTING record (NO second transport call — automatic_resume FORBIDDEN;
  // blind_effect_replay FORBIDDEN)
  const again = await f.adapter.send({ kind: "conversational_reply", conversationId: OWNER_WA, text: "uncertain text", inboundEventId: "evt-uncertain-1" });
  assert.equal(again.state, "delivery_uncertain");
  assert.equal(f.transport.sends().length, 1, "ZERO blind resend");
  // the crash-after-send-before-receipt shape: an interrupted dispatch claim
  // is recovered as EXPLICIT uncertainty at ledger load (E-W05 discipline —
  // the SAME ledger primitive)
  const dir2 = freshDir("oh-whatsapp-crash-");
  const ledger2 = new (await import("../src/ordis-outbound.ts")).OutboundCorrelationLedger({ stateDir: join(dir2, "l") });
  const rec2 = ledger2.reserve({ kind: "conversational_reply", authorizedDestination: "whatsapp:" + INSTANCE + ":" + OWNER_WA, content: "crash content", inboundEventId: "evt-crash-1" });
  // a SECOND ledger over the SAME state dir simulates the restart: the
  // delivery_reserved record WITH an interrupted claim becomes EXPLICITLY
  // delivery_uncertain (NEVER blind-resent)
  const ledger3 = new (await import("../src/ordis-outbound.ts")).OutboundCorrelationLedger({ stateDir: join(dir2, "l") });
  const rec3 = ledger3.get(rec2.deliveryId);
  assert.ok(rec3, "the record survives the restart");
  assert.equal(rec3.state, "delivery_uncertain", "an interrupted dispatch is EXPLICIT uncertainty (E-CE09)");
});

test("WA-06 rollback: a registry persistence failure ROLLS BACK the registration (fail closed — NO non-durable destination)", () => {
  const f = fixture();
  // simulate the persistence failure: the state dir is gone (the atomicWrite
  // target cannot be written)
  rmSync(f.adapterDir, { recursive: true, force: true });
  const keyOther = deriveBindingKey("whatsapp", INSTANCE, "39-wa-rollback");
  f.bindingStore.create({ channelId: keyOther.canonical, channelKind: "private", verificationSource: "pairing" });
  f.bindingStore.verify(keyOther.canonical, { principalId: "principal-a", verificationSource: "pairing" });
  assert.throws(
    () => f.adapter.registerConversation({ conversationId: "39-wa-rollback", channelId: keyOther.canonical, kind: "private" }),
    WhatsAppAdapterStoreError,
  );
  assert.equal(f.adapter.resolveDestination("39-wa-rollback"), null, "the failed registration is rolled back");
});

// ============================================================================
// 7. WA-07 — private context isolation + two principals + opt-in/credential
// ============================================================================

test("WA-07 scoping: a VERIFIED PRIVATE binding gets [conversation, missions]; a group binding gets the conversation surface ONLY; unverified => NONE", () => {
  const dir = freshDir("oh-whatsapp-scope-");
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings") });
  const kPriv = deriveBindingKey("whatsapp", INSTANCE, "39-scope-priv");
  bindingStore.create({ channelId: kPriv.canonical, channelKind: "private", verificationSource: "pairing" });
  bindingStore.verify(kPriv.canonical, { principalId: "principal-a", verificationSource: "pairing" });
  assert.deepEqual([...scopedSurfacesForBinding(bindingStore.requireVerified(kPriv.canonical)!)], ["conversation", "missions"]);
  const kGroup = deriveBindingKey("whatsapp", INSTANCE, "39-scope-group");
  bindingStore.create({ channelId: kGroup.canonical, channelKind: "group", verificationSource: "pairing" });
  bindingStore.verify(kGroup.canonical, { principalId: "principal-a", verificationSource: "pairing" });
  assert.deepEqual([...scopedSurfacesForBinding(bindingStore.requireVerified(kGroup.canonical)!)], ["conversation"], "a group binding gets the conversation surface ONLY (private context NEVER leaked)");
  const kUnver = deriveBindingKey("whatsapp", INSTANCE, "39-scope-unver");
  bindingStore.create({ channelId: kUnver.canonical, channelKind: "private", verificationSource: "pairing" });
  assert.deepEqual([...scopedSurfacesForBinding(bindingStore.get(kUnver.canonical)!)], [], "unverified => NO surfaces");
  // the adapter ALSO refuses a group-kind registration at the boundary
  const f = fixture();
  assert.throws(() => f.adapter.registerConversation({ conversationId: "conv-group", channelId: f.bindingChannelId, kind: "group" }), /VERIFIED PRIVATE conversations ONLY/);
});

test("E-CE05 two principals: two principals on the SAME adapter resolve to THEIR OWN principals (no mutual disclosure)", async () => {
  const f = fixture();
  const keyB = deriveBindingKey("whatsapp", INSTANCE, "39-wa-owner-2");
  f.bindingStore.create({ channelId: keyB.canonical, channelKind: "private", verificationSource: "pairing" });
  f.bindingStore.verify(keyB.canonical, { principalId: "principal-b", verificationSource: "pairing" });
  f.adapter.registerConversation({ conversationId: "39-wa-owner-2", channelId: keyB.canonical, kind: "private" });
  f.adapter.start();
  const res = await f.adapter.handleWebhook(waPayload([
    { wamid: "wamid-701", from: OWNER_WA, text: "message from principal A" },
    { wamid: "wamid-702", from: "39-wa-owner-2", text: "message from principal B" },
  ]));
  assert.equal(res.processed, 2);
  const events = f.eventLog.list({ kind: "channel.message" });
  assert.equal(events.length, 2);
  const byChannel = new Map(events.map((e) => [String((e.payload as Record<string, unknown>).channelId), e]));
  assert.equal(byChannel.get(f.bindingChannelId)?.origin.principalId, "principal-a");
  assert.equal(byChannel.get(keyB.canonical)?.origin.principalId, "principal-b", "each principal resolves to ITS OWN identity (no cross-disclosure)");
});

test("E-CE13 opt-in disabled after persistence: NO downgrade — the seam with enabled:false REFUSES EVERY mutation", async () => {
  const f = fixture();
  const lifecycle = new InboundLifecycle({ enabled: true, eventLog: f.eventLog, stateDir: join(f.dir, "claims-disabled") });
  const seamDisabled = createChannelIngressSeam({
    enabled: false, // development_only_opt_in OFF => legacy_default PRESERVE
    adapter: f.adapter.identity,
    lifecycle: {
      ingest: (input, o) => lifecycle.ingest(input, o as never) as never,
      reserveProcessing: (eid, pid) => lifecycle.reserveProcessing(eid, pid) as never,
      runGovernedTurn: (eid, b) => lifecycle.runGovernedTurn(eid, b as never),
      markResponsePersisted: (eid) => lifecycle.markResponsePersisted(eid),
      responseContentFor: (eid) => lifecycle.responseContentFor(eid),
      markIndeterminate: (eid, detail) => lifecycle.markIndeterminate(eid, detail),
      observeDelivery: (eid, d) => lifecycle.observeDelivery(eid, d),
    },
    bindings: {
      resolveBinding: (k) => f.bindingStore.get(k.canonical),
      bindingIsDurable: (b) => f.bindingStore.get(b.channelId) !== null,
    },
    outbound: { deliver: async () => { throw new Error("unreachable"); } },
  });
  const norm = (await import("../src/ordis-channels.ts")).normalizeChannelInbound({
    binding: f.bindingStore.requireVerified(f.bindingChannelId)!,
    text: "opt-in disabled probe",
    dedupKey: "whatsapp:" + INSTANCE + ":wamid-disabled-1",
  });
  const res = await seamDisabled.processInbound(norm, {
    key: deriveBindingKey("whatsapp", INSTANCE, OWNER_WA),
    conversation: {
      schemaVersion: "channel-conversation-dimensions-v1",
      conversationKind: "private",
      externalSenderRef: OWNER_WA,
      conversationId: OWNER_WA,
    },
  });
  assert.equal(res.accepted, false, "the opt-in OFF refuses (NO downgrade)");
  assert.match(String(res.refusalReason), /development_only_opt_in REQUIRED/);
});

test("E-CE14 credential: an absent/invalid credential => NO false activation (verification gate; fail closed)", async () => {
  // (1) the identity probe fails => verifyCredential REFUSES and start()
  //     refuses (the adapter NEVER becomes operational without verification)
  const f = fixture({ credentialVerificationRequired: true });
  f.transport.failNextProfile("the permanent token is invalid");
  await assert.rejects(() => f.adapter.verifyCredential(), /identity probe returned NO usable|failure/);
  assert.equal(f.adapter.credentialVerified, false);
  assert.throws(() => f.adapter.start(), /NOT verified/);
  // a transport WITHOUT the probe REFUSES the verification (fail closed)
  const dir2 = freshDir("oh-whatsapp-noprobe-");
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir2, "b") });
  const eventLog = new PresenceEventLog({ stateDir: join(dir2, "e") });
  const probeLess = { platform: "whatsapp" as const, sendMessage: async () => ({ accepted: true, transportRef: "x", acceptedAt: 1 }) };
  const adapter2 = new WhatsAppChannelAdapter({
    developmentOnly: true,
    stateDir: join(dir2, "a"),
    accessToken: TOKEN,
    transport: probeLess as never,
    bindingStore,
    eventLog,
  });
  await assert.rejects(() => adapter2.verifyCredential(), /NO identity probe/);
  // (2) the VERIFIED profile records the NON-SECRET identity for the audit
  const profile = await f.adapter.verifyCredential();
  assert.equal(profile.phoneNumberId, "controlled-phone-number-id");
  assert.equal(f.adapter.credentialVerified, true);
  f.adapter.start(); // the gate now passes
  assert.equal(f.adapter.running, true);
});

// ============================================================================
// 8. E-CE08 — conservative recovery (crash between persistence and the
//    cognitive turn: explicit uncertainty; NO blind replay)
// ============================================================================

test("E-CE08 recovery: a restart derives the FROZEN post-restart action from the durable claims (explicit uncertainty; NO blind replay)", () => {
  const f = fixture();
  // claim 1: a potentially-started turn (crash mid-turn)
  const c1 = f.adapter.reserveProcessingClaim({ eventId: "evt-recover-1", principalId: "principal-a" });
  f.adapter.advanceProcessingClaim(c1.claimId, "turn_started");
  // claim 2: a reserved claim (processing CERTAINLY not started)
  f.adapter.reserveProcessingClaim({ eventId: "evt-recover-2", principalId: "principal-a" });
  // RESTART: a NEW adapter over the SAME state dir (the claims are durable)
  const bindingStore2 = new ChannelIdentityBindingStore({ stateDir: join(f.dir, "bindings") });
  const eventLog2 = new PresenceEventLog({ stateDir: join(f.dir, "events") });
  const adapter2 = new WhatsAppChannelAdapter({
    developmentOnly: true,
    stateDir: f.adapterDir,
    accessToken: TOKEN,
    transport: new ControlledWhatsAppTransport(),
    bindingStore: bindingStore2,
    eventLog: eventLog2,
    adapterInstanceId: INSTANCE,
    capabilitiesAllowlist: [...WHATSAPP_DECLARED_CAPABILITIES],
  });
  const entries = adapter2.recover();
  const byEvent = new Map(entries.map((e) => [e.eventId, e]));
  assert.equal(byEvent.get("evt-recover-1")?.action, "explicit_uncertainty_no_replay", "a potentially-started turn yields EXPLICIT uncertainty (NO blind replay)");
  assert.equal(byEvent.get("evt-recover-2")?.action, "revalidate_and_maybe_process", "a reserved claim (certainly not started) revalidates");
  // a mission already admitted reuses the EXISTING mission reference
  const adapter3 = new WhatsAppChannelAdapter({
    developmentOnly: true,
    stateDir: f.adapterDir,
    accessToken: TOKEN,
    transport: new ControlledWhatsAppTransport(),
    bindingStore: bindingStore2,
    eventLog: eventLog2,
    adapterInstanceId: INSTANCE,
    capabilitiesAllowlist: [...WHATSAPP_DECLARED_CAPABILITIES],
    missionAdmittedFor: (eid) => eid === "evt-recover-1",
  });
  const entries3 = adapter3.recover();
  assert.equal(entries3.find((e) => e.eventId === "evt-recover-1")?.action, "reuse_existing_mission_reference");
});
