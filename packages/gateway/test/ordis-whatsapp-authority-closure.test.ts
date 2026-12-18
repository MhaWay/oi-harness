// SPEC-E001 Tranche E — E001_WHATSAPP_AUTHORITY_CLOSURE: the AUTHORITY
// COUNTEREXAMPLES (WA-CE-F01..F08). Each counterexample is DISCRIMINATING:
// it FAILS against the pre-closure behaviour and PASSES against the
// closure:
//   F01  an official webhook WITHOUT conversation_type => the valid private
//        path is ACCEPTED (the official grammar carries NO conversation
//        type; the classification rides messages[].from + messages[].type +
//        metadata.phone_number_id);
//   F02  a signed webhook for ANOTHER phone_number_id => REFUSED WITHOUT
//        mutations (the webhook business identity is compared with the
//        credential-VERIFIED phone-number identity);
//   F03  a pairing of ANOTHER platform/instance with the SAME external ID
//        => REFUSED AND NOT consumed (the ENTIRE namespaced key is compared
//        BEFORE the consumption);
//   F04  template/parameters/media ALTERED AFTER the reservation => ZERO
//        transport calls (the ledger claim BINDS the authorized payload
//        surfaces);
//   F05  redelivery after a RESTART + window EXPIRY => the window NEVER
//        reopens (the window is keyed by the message's ORIGINAL timestamp,
//        monotonic + durable; absent/invalid/future timestamps confer NO
//        implicit window);
//   F07  saturation + subsequent redelivery => VERIFIABLE PROGRESS, NO
//        duplicated cognitive turn (the webhook path receives + drains
//        incrementally; a saturated queue is NEVER stranded);
//   F08  signature absent / wrong / valid with a FRAGMENTED UTF-8 body =>
//        the correct behaviour each (the HMAC runs over the ORIGINAL raw
//        body bytes) + the GET verification handshake (hub.verify_token /
//        hub.challenge — echoed ONLY on match, fail closed otherwise).
//
// LOUD DISCLOSURE: every transport assertion below runs against the
// CONTROLLED TRANSPORT DOUBLE — it is NOT real-platform validation. No real
// credentials exist in this environment; the external prerequisites (Meta
// Business account, Cloud API credentials, dedicated number) are DECLARED,
// never simulated (synthetic_success_evidence: FORBIDDEN;
// real_platform_validation stays NOT_PERFORMED; production_cutover:
// BLOCKED).
//
// Node --test; repo conventions (node:test + assert/strict + tmpdir
// cleanup). NO conditional skips. Node --experimental-strip-types: NO
// enums, NO namespaces, NO constructor parameter properties.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import net from "node:net";
import http from "node:http";
import crypto from "node:crypto";
import { ChannelIdentityBindingStore } from "../src/ordis-channels.ts";
import { deriveBindingKey, PairingStore } from "../src/ordis-pairing.ts";
import { InboundLifecycle } from "../src/ordis-inbound-lifecycle.ts";
import { createChannelIngressSeam } from "../src/ordis-channel-ingress.ts";
import { PresenceEventLog } from "@o-harness/core";
import { Gateway } from "../src/gateway.ts";
import {
  WhatsAppChannelAdapter,
  WhatsAppAdapterBackpressureError,
  WHATSAPP_DECLARED_CAPABILITIES,
  WHATSAPP_CUSTOMER_SERVICE_WINDOW_MS,
} from "../src/plugins/whatsapp/index.ts";
import { ControlledWhatsAppTransport } from "../src/plugins/whatsapp/whatsapp-transport.ts";
import type { WhatsAppAdapterOptions } from "../src/plugins/whatsapp/index.ts";

const tmps: string[] = [];
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

function freshDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmps.push(d);
  return d;
}

// The test credential (a fabricated string — NOT a real credential).
const TOKEN = "TEST-WA-CREDENTIAL-ce";
const INSTANCE = "whatsapp-instance-01";
// In a verified PRIVATE conversation the conversation id IS the sender
// wa_id (the official 1:1 business-chat shape).
const OWNER_WA = "39-wa-owner-ce";
// The controlled transport double's credential-probe identity (the phone
// number profile it returns).
const CONTROLLED_PN = "controlled-phone-number-id";

interface Fixture {
  dir: string;
  adapter: WhatsAppChannelAdapter;
  transport: ControlledWhatsAppTransport;
  bindingStore: ChannelIdentityBindingStore;
  eventLog: PresenceEventLog;
  pairStore: PairingStore;
  audits: Array<{ event: string; detail: Record<string, unknown> }>;
  counters: { turnCount: number };
  adapterDir: string;
}

function fixture(over: Partial<WhatsAppAdapterOptions> = {}): Fixture {
  const dir = freshDir("oh-wa-ce-");
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings") });
  const key = deriveBindingKey("whatsapp", INSTANCE, OWNER_WA);
  bindingStore.create({ channelId: key.canonical, channelKind: "private", verificationSource: "pairing" });
  bindingStore.verify(key.canonical, { principalId: "principal-ce", verificationSource: "pairing" });
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  const transport = new ControlledWhatsAppTransport();
  const audits: Array<{ event: string; detail: Record<string, unknown> }> = [];
  const counters = { turnCount: 0 };
  const adapterDir = join(dir, "adapter");
  // The EXISTING single-use PairingStore primitive over the SAME binding
  // store (the tests issue pairing codes through it; the adapter wires it).
  const pairStore = new PairingStore({ stateDir: join(dir, "pairings"), bindingStore });
  const adapter = new WhatsAppChannelAdapter({
    developmentOnly: true,
    stateDir: adapterDir,
    accessToken: TOKEN,
    transport,
    bindingStore,
    eventLog,
    adapterInstanceId: INSTANCE,
    capabilitiesAllowlist: [...WHATSAPP_DECLARED_CAPABILITIES],
    audit: (event, detail) => audits.push({ event, detail: detail as Record<string, unknown> }),
    channelPairingStore: pairStore,
    ...over,
  });
  // The verified private conversation is registered (the runtime registry —
  // the ONLY authorized destination source, E-CE10).
  adapter.registerConversation({ conversationId: OWNER_WA, channelId: key.canonical, kind: "private" });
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
  return { dir, adapter, transport, bindingStore, eventLog, audits, counters, adapterDir, pairStore };
}

/** The OFFICIAL Cloud API webhook grammar payload: NO conversation-type
 *  field (the official messages surface carries none) — the business
 *  identity is metadata.phone_number_id, the sender messages[].from, the
 *  message kind messages[].type. */
function officialPayload(
  specs: Array<{ wamid: string; from?: string; text?: string; timestamp?: string }>,
  opts: { phoneNumberId?: string; omitPhoneNumberId?: boolean } = {},
) {
  const metadata: Record<string, unknown> = { display_phone_number: "15550009999" };
  if (!opts.omitPhoneNumberId) metadata.phone_number_id = opts.phoneNumberId ?? "pn-ce";
  return {
    object: "whatsapp_business_account",
    entry: [{
      id: "wba-ce",
      changes: [{
        value: {
          messaging_product: "whatsapp",
          metadata,
          contacts: [],
          messages: specs.map((s) => ({
            from: s.from ?? OWNER_WA,
            id: s.wamid,
            timestamp: s.timestamp ?? String(Math.floor(Date.now() / 1000)),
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
// WA-CE-F01 — the official grammar WITHOUT conversation_type
// ============================================================================

test("WA-CE-F01: an OFFICIAL webhook WITHOUT conversation_type is the VALID private path (accepted per the supported official grammar)", async () => {
  const f = fixture();
  f.adapter.start();
  const payload = officialPayload([{ wamid: "wamid-ce-f01-1", text: "official grammar — no conversation type" }]);
  // sanity: the fixture carries NO conversation_type (the official grammar).
  const meta = (payload as any).entry[0].changes[0].value.metadata as Record<string, unknown>;
  assert.equal(meta.conversation_type, undefined, "the official webhook carries NO conversation type");
  const res = await f.adapter.handleWebhook(payload);
  assert.equal(res.refused, 0, "a valid private-path webhook WITHOUT conversation_type is ACCEPTED (never classified unknown)");
  assert.equal(res.processed, 1);
  assert.equal(res.acknowledged, true);
  assert.equal(f.eventLog.list({ kind: "channel.message" }).length, 1, "the event is durably persisted");
  // The NEGATIVE half: an official-grammar webhook MISSING the business
  // identity (no phone_number_id AND no conversation_type) => UNKNOWN =>
  // REFUSED (never defaulted to private).
  const f2 = fixture();
  f2.adapter.start();
  const res2 = await f2.adapter.handleWebhook(officialPayload([{ wamid: "wamid-ce-f01-2" }], { omitPhoneNumberId: true }));
  assert.equal(res2.refused, 1, "an UNKNOWN kind is NEVER defaulted to private");
  assert.equal(f2.eventLog.list({ kind: "channel.message" }).length, 0, "the unknown-kind event is NEVER persisted");
});

// ============================================================================
// WA-CE-F02 — the webhook business identity vs the credential probe
// ============================================================================

test("WA-CE-F02: a signed webhook for ANOTHER phone_number_id is REFUSED WITHOUT mutations", async () => {
  const f = fixture({ credentialVerificationRequired: true });
  const profile = await f.adapter.verifyCredential();
  assert.equal(profile.phoneNumberId, CONTROLLED_PN, "the identity probe returns the controlled business identity");
  f.adapter.start();
  // A webhook carrying ANOTHER business identity:
  const res = await f.adapter.handleWebhook(officialPayload([{ wamid: "wamid-ce-f02-1" }], { phoneNumberId: "pn-ANOTHER-BUSINESS" }));
  assert.equal(res.refused, 1, "the foreign-business webhook is REFUSED");
  assert.equal(res.acknowledged, true, "deterministic refusal — audited + acked (poison-message defence)");
  assert.equal(f.eventLog.list({ kind: "channel.message" }).length, 0, "NO mutation — NO event persisted");
  assert.ok(f.audits.some((a) => a.event === "whatsapp.inbound.refused"), "the refusal is AUDITED");
  // NO temporal authority: the window is NOT noted => the free-form send
  // refuses (the foreign webhook confers NO outbound authority).
  await assert.rejects(
    () => f.adapter.send({ kind: "conversational_reply", conversationId: OWNER_WA, text: "x", inboundEventId: "evt-ce-f02" }),
    /CUSTOMER SERVICE WINDOW is CLOSED/,
    "the foreign-business webhook confers NO window authority",
  );
  // The POSITIVE control: the webhook WITH the verified identity is accepted.
  const resOk = await f.adapter.handleWebhook(officialPayload([{ wamid: "wamid-ce-f02-2" }], { phoneNumberId: CONTROLLED_PN }));
  assert.equal(resOk.processed, 1, "the webhook WITH the verified business identity is ACCEPTED");
  assert.equal(f.eventLog.list({ kind: "channel.message" }).length, 1);
});

// ============================================================================
// WA-CE-F03 — the ENTIRE namespaced pairing key
// ============================================================================

test("WA-CE-F03: a pairing of ANOTHER platform / ANOTHER instance with the SAME external ID is REFUSED and NOT consumed", async () => {
  const f = fixture();
  f.adapter.start();
  // (1) a TELEGRAM-platform pairing whose externalId EQUALS the transport
  //     conversation: possessing the external identity on Telegram is NOT
  //     proof of the same identity on WhatsApp (E-CE02).
  const keyTg = deriveBindingKey("telegram", "telegram-instance-01", OWNER_WA);
  const pTg = f.pairStore.issue({ key: keyTg, boundPrincipalId: "principal-ce", channelKind: "private", ttlMs: 60_000 });
  const rTg = await f.adapter.handleWebhook(officialPayload([{ wamid: "wamid-ce-f03-tg", text: pTg.pairingId }]));
  assert.equal(rTg.refused, 1, "the Telegram-platform pairing is REFUSED");
  assert.equal(f.pairStore.get(pTg.pairingId)?.consumedAt, undefined, "the Telegram pairing is NOT consumed");
  assert.equal(f.bindingStore.get(keyTg.canonical), null, "NO Telegram binding materialises");
  // (2) a WHATSAPP pairing of ANOTHER adapter instance with the SAME
  //     external ID.
  const keyOther = deriveBindingKey("whatsapp", "whatsapp-instance-99", OWNER_WA);
  const pOther = f.pairStore.issue({ key: keyOther, boundPrincipalId: "principal-ce", channelKind: "private", ttlMs: 60_000 });
  const rOther = await f.adapter.handleWebhook(officialPayload([{ wamid: "wamid-ce-f03-in", text: pOther.pairingId }]));
  assert.equal(rOther.refused, 1, "the other-instance pairing is REFUSED");
  assert.equal(f.pairStore.get(pOther.pairingId)?.consumedAt, undefined, "the other-instance pairing is NOT consumed");
  assert.equal(f.bindingStore.get(keyOther.canonical), null, "NO binding materialises");
  // (3) the POSITIVE control: the pairing of THIS adapter instance with the
  //     transport-confirmed external id IS redeemed (the existing PairingStore
  //     primitive — the code message is CONSUMED, the binding materialises,
  //     the conversation becomes a legal destination).
  const PAIR_WA = "39-wa-pair-ce";
  const keyOk = deriveBindingKey("whatsapp", INSTANCE, PAIR_WA);
  const pOk = f.pairStore.issue({ key: keyOk, boundPrincipalId: "principal-ce", channelKind: "private", ttlMs: 60_000 });
  const rOk = await f.adapter.handleWebhook(officialPayload([{ wamid: "wamid-ce-f03-ok", from: PAIR_WA, text: pOk.pairingId }]));
  assert.equal(rOk.refused, 0, "the matching-namespaced pairing IS redeemed (the code message is consumed)");
  assert.notEqual(f.pairStore.get(pOk.pairingId)?.consumedAt, undefined, "the matching pairing IS consumed");
  assert.notEqual(f.bindingStore.get(keyOk.canonical), null, "the redemption materialises the VERIFIED binding");
  assert.notEqual(f.adapter.resolveDestination(PAIR_WA), null, "the conversation becomes a legal destination");
});

// ============================================================================
// WA-CE-F04 — the outbound payload authority (template / parameters / media)
// ============================================================================

test("WA-CE-F04: template / parameters / media ALTERED AFTER the reservation => ZERO transport calls", async () => {
  const f = fixture();
  f.adapter.start();
  // open the window (the media positive control traverses conversational_reply)
  await f.adapter.handleWebhook(officialPayload([{ wamid: "wamid-ce-f04-win" }]));
  const T1 = {
    name: "mission_outcome_notice",
    language: { code: "en_US" },
    components: [{ type: "body", parameters: [{ type: "text", text: "authorized parameter" }] }],
  };
  const T1_ALT_PARAMS = {
    name: T1.name,
    language: T1.language,
    components: [{ type: "body", parameters: [{ type: "text", text: "ALTERED parameter" }] }],
  };
  const reserve = (missionId: string, over: Record<string, unknown> = {}) => f.adapter.outboundLedger.reserve({
    kind: "mission_notification",
    authorizedDestination: "whatsapp:" + INSTANCE + ":" + OWNER_WA,
    content: "the mission produced an authoritative outcome",
    subscriptionId: "sub-ce",
    missionId,
    authoritativeEventId: "evt-ce-" + missionId,
    ...over,
  });
  // (1) the POSITIVE control: the UNALTERED authorized template rides.
  const rec1 = reserve("mission-ce-1", { authorizedTemplate: T1 });
  const out1 = await f.adapter.dispatchThroughGate({
    conversationId: OWNER_WA,
    text: "the mission produced an authoritative outcome",
    deliveryId: rec1.deliveryId,
    template: T1,
  });
  assert.equal(out1.accepted, true, "the UNALTERED authorized template is dispatched");
  assert.equal(f.transport.sends().length, 1);
  // (2) the template NAME altered after the reservation => ZERO HTTP.
  const rec2 = reserve("mission-ce-2", { authorizedTemplate: T1 });
  await assert.rejects(
    () => f.adapter.dispatchThroughGate({
      conversationId: OWNER_WA,
      text: "the mission produced an authoritative outcome",
      deliveryId: rec2.deliveryId,
      template: { ...T1, name: "EVIL_TEMPLATE" },
    }),
    /does NOT match the ledger-AUTHORIZED template/,
  );
  // (3) the template PARAMETERS altered => ZERO HTTP.
  const rec3 = reserve("mission-ce-3", { authorizedTemplate: T1 });
  await assert.rejects(
    () => f.adapter.dispatchThroughGate({
      conversationId: OWNER_WA,
      text: "the mission produced an authoritative outcome",
      deliveryId: rec3.deliveryId,
      template: T1_ALT_PARAMS,
    }),
    /does NOT match the ledger-AUTHORIZED template/,
  );
  // (4) a claim that authorizes NO template + a presented template =>
  //     CONSERVATIVE refusal (a syntactically valid template is NOT an
  //     authorized template).
  const rec4 = reserve("mission-ce-4");
  await assert.rejects(
    () => f.adapter.dispatchThroughGate({
      conversationId: OWNER_WA,
      text: "the mission produced an authoritative outcome",
      deliveryId: rec4.deliveryId,
      template: T1,
    }),
    /authorizes NO TEMPLATE surface/,
  );
  assert.equal(f.transport.sends().length, 1, "ZERO additional transport calls for (2)/(3)/(4)");
  // (5) media: the claim authorizes the media surface at reserve; an
  //     altered / unauthorized mediaRef => ZERO HTTP.
  const recM = f.adapter.outboundLedger.reserve({
    kind: "conversational_reply",
    authorizedDestination: "whatsapp:" + INSTANCE + ":" + OWNER_WA,
    content: "the caption",
    inboundEventId: "evt-ce-f04-media",
    authorizedMediaRef: "media-ok",
  });
  await assert.rejects(
    () => f.adapter.dispatchThroughGate({ conversationId: OWNER_WA, text: "the caption", deliveryId: recM.deliveryId, mediaRef: "media-EVIL" }),
    /NOT authorized by the ledger claim/,
  );
  const recM2 = f.adapter.outboundLedger.reserve({
    kind: "conversational_reply",
    authorizedDestination: "whatsapp:" + INSTANCE + ":" + OWNER_WA,
    content: "the caption 2",
    inboundEventId: "evt-ce-f04-media-2",
  });
  await assert.rejects(
    () => f.adapter.dispatchThroughGate({ conversationId: OWNER_WA, text: "the caption 2", deliveryId: recM2.deliveryId, mediaRef: "media-any" }),
    /NOT authorized by the ledger claim/,
  );
  assert.equal(f.transport.sends().length, 1, "ZERO HTTP for the media counterexamples");
  // (6) the POSITIVE media control: the AUTHORIZED mediaRef rides.
  const outM = await f.adapter.dispatchThroughGate({ conversationId: OWNER_WA, text: "the caption", deliveryId: recM.deliveryId, mediaRef: "media-ok" });
  assert.equal(outM.accepted, true);
  assert.equal(f.transport.sends().length, 2, "the AUTHORIZED media surface is dispatched");
});

// ============================================================================
// WA-CE-F05 — the authentic customer service window
// ============================================================================

test("WA-CE-F05: redelivery after a RESTART + window EXPIRY NEVER reopens the customer service window", async () => {
  const clock = { t: 1_700_000_000_000 };
  const f = fixture({ now: () => clock.t });
  f.adapter.start();
  // The USER message OPENS the window at the ORIGINAL timestamp.
  const r = await f.adapter.handleWebhook(officialPayload([{ wamid: "wamid-ce-f05-1", timestamp: "1700000000" }]));
  assert.equal(r.acknowledged, true);
  // The window EXPIRES (>24h pass).
  clock.t += WHATSAPP_CUSTOMER_SERVICE_WINDOW_MS + 1;
  // A RESTART: a NEW adapter over the SAME state dir.
  const transport2 = new ControlledWhatsAppTransport();
  const adapter2 = new WhatsAppChannelAdapter({
    developmentOnly: true,
    stateDir: f.adapterDir,
    accessToken: TOKEN,
    transport: transport2,
    bindingStore: f.bindingStore,
    eventLog: f.eventLog,
    adapterInstanceId: INSTANCE,
    capabilitiesAllowlist: [...WHATSAPP_DECLARED_CAPABILITIES],
    now: () => clock.t,
  });
  adapter2.start();
  // Meta REDELIVERS the SAME message (the SAME wamid + the SAME original
  // timestamp): the dedup blocks the cognitive turn BUT the window must
  // NEVER reopen (the temporal authority is NOT extended by a redelivery /
  // restart / out-of-order delivery).
  await adapter2.handleWebhook(officialPayload([{ wamid: "wamid-ce-f05-1", timestamp: "1700000000" }]));
  // The DURABLE window timestamp is STILL the ORIGINAL one.
  const windowsFile = join(f.adapterDir, "whatsapp-customer-service-windows.json");
  const windows = JSON.parse(readFileSync(windowsFile, "utf8")) as { windows: Record<string, number> };
  assert.equal(windows.windows[OWNER_WA], 1_700_000_000_000, "the durable window timestamp is the ORIGINAL one (NEVER extended by the redelivery)");
  // The non-template send REFUSES (ZERO HTTP).
  await assert.rejects(
    () => adapter2.send({ kind: "conversational_reply", conversationId: OWNER_WA, text: "late", inboundEventId: "evt-ce-f05-1" }),
    /CUSTOMER SERVICE WINDOW is CLOSED/,
    "the redelivery after restart + expiry NEVER reopens the window",
  );
  assert.equal(transport2.sends().length, 0, "ZERO HTTP");
  // A FUTURE timestamp confers NO implicit window (fail closed).
  const f3 = fixture();
  f3.adapter.start();
  const futureTsSec = String(Math.floor((Date.now() + 120_000) / 1000));
  const rFut = await f3.adapter.handleWebhook(officialPayload([{ wamid: "wamid-ce-f05-fut", timestamp: futureTsSec }]));
  assert.equal(rFut.processed, 1, "the message itself is still processed (the fail-closed rule applies to the WINDOW, not the message)");
  await assert.rejects(
    () => f3.adapter.send({ kind: "conversational_reply", conversationId: OWNER_WA, text: "x", inboundEventId: "evt-ce-f05-fut" }),
    /CUSTOMER SERVICE WINDOW is CLOSED/,
    "a FUTURE timestamp confers NO implicit window",
  );
  // An ABSENT timestamp confers NO implicit window (fail closed).
  const f4 = fixture();
  f4.adapter.start();
  const rAbs = await f4.adapter.handleWebhook(officialPayload([{ wamid: "wamid-ce-f05-abs", timestamp: "" }]));
  assert.equal(rAbs.processed, 1, "the message itself is still processed");
  await assert.rejects(
    () => f4.adapter.send({ kind: "conversational_reply", conversationId: OWNER_WA, text: "x", inboundEventId: "evt-ce-f05-abs" }),
    /CUSTOMER SERVICE WINDOW is CLOSED/,
    "an ABSENT timestamp confers NO implicit window",
  );
});

// ============================================================================
// WA-CE-F07 — backpressure recovery with verifiable progress
// ============================================================================

test("WA-CE-F07: saturation followed by redelivery makes VERIFIABLE PROGRESS (NO duplicated cognitive turn)", async () => {
  const f = fixture({ maxQueueDepth: 2 });
  f.adapter.start();
  // Saturate the bounded queue through the DIRECT receive seam (the
  // component primitive keeps the EXPLICIT refusal).
  const direct = (wamid: string) => ({ wamid, text: "direct", conversation: { id: OWNER_WA, type: "personal" }, externalSenderRef: OWNER_WA });
  f.adapter.receive(direct("wamid-ce-f07-r1"));
  f.adapter.receive(direct("wamid-ce-f07-r2"));
  assert.throws(() => f.adapter.receive(direct("wamid-ce-f07-r3")), WhatsAppAdapterBackpressureError, "the saturated queue refuses EXPLICITLY");
  // The webhook batch arrives while the queue is saturated: the cycle
  // DRAINS the residue FIRST (verifiable progress) and then receives +
  // drains each batch message — the batch is processed COMPLETELY.
  const batch = () => officialPayload([
    { wamid: "wamid-ce-f07-a" },
    { wamid: "wamid-ce-f07-b" },
    { wamid: "wamid-ce-f07-c" },
  ]);
  const res = await f.adapter.handleWebhook(batch());
  assert.equal(res.acknowledged, true, "the batch makes verifiable progress (the queue is NEVER stranded saturated)");
  assert.equal(res.processed, 5, "2 residue + 3 batch messages");
  assert.equal(f.adapter.queueDepth, 0, "NO stranded saturated queue");
  assert.equal(f.counters.turnCount, 5);
  // The REDELIVERY of the same batch: dedup HITs — NO duplicated turn.
  const res2 = await f.adapter.handleWebhook(batch());
  assert.equal(res2.duplicates, 3, "the redelivery is a dedup HIT");
  assert.equal(f.counters.turnCount, 5, "NO duplicated cognitive turn");
});

// ============================================================================
// WA-CE-F08 — the webhook signature over the ORIGINAL raw bytes + the GET
// verification handshake (the REAL gateway route over a raw socket).
// ============================================================================

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const s = http.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      const p = typeof addr === "object" && addr !== null ? addr.port : 0;
      s.close(() => resolve(p));
    });
  });
}

/** A raw HTTP request over a socket with CONTROLLED fragmentation (the
 *  body chunks are written with deliberate gaps so a multi-byte UTF-8
 *  sequence straddles two chunks). */
function rawRequest(method: string, port: number, path: string, chunks: Buffer[], headers: Record<string, string>): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const total = chunks.reduce((n, c) => n + c.length, 0);
    const headerLines = Object.entries(headers).map(([k, v]) => k + ": " + v + "\r\n").join("");
    const sock = net.connect(port, "127.0.0.1", () => {
      sock.write(method + " " + path + " HTTP/1.1\r\nhost: 127.0.0.1:" + port + "\r\n" + (method === "POST" ? "content-type: application/json\r\ncontent-length: " + total + "\r\n" : "") + headerLines + "connection: close\r\n\r\n");
      let i = 0;
      const writeNext = () => {
        if (i >= chunks.length) return;
        const c = chunks[i++];
        sock.write(c);
        setTimeout(writeNext, 25);
      };
      writeNext();
    });
    let data = "";
    let settled = false;
    sock.setEncoding("utf8");
    sock.on("data", (d) => { data += d; });
    sock.on("end", () => {
      if (settled) return;
      settled = true;
      const m = /^HTTP\/1\.[01] (\d{3})/.exec(data);
      const idx = data.indexOf("\r\n\r\n");
      resolve({ status: m ? Number(m[1]) : 0, body: idx >= 0 ? data.slice(idx + 4) : "" });
    });
    sock.on("error", (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      sock.destroy();
      reject(new Error("raw request timeout"));
    }, 20_000);
    timer.unref?.();
  });
}

test("WA-CE-F08: signature absent / wrong / valid with a FRAGMENTED UTF-8 body + the GET verification handshake", async () => {
  const dir = freshDir("oh-wa-ce-f08-");
  const port = await freePort();
  const APP_SECRET = "test-app-secret-ce-f08";
  const VERIFY_TOKEN = "verify-token-ce-f08";
  const gw = new Gateway({
    port,
    host: "127.0.0.1",
    plugins: [],
    tls: "off",
    overlay: "off",
    presenceGoverned: true,
    ordisGoverned: true,
    whatsapp: {
      developmentOnly: true,
      accessToken: TOKEN,
      transport: new ControlledWhatsAppTransport(),
      appSecret: APP_SECRET,
      webhookVerifyToken: VERIFY_TOKEN,
      adapterInstanceId: INSTANCE,
      capabilitiesAllowlist: [...WHATSAPP_DECLARED_CAPABILITIES],
    },
  }, dir);
  await gw.start();
  try {
    // The official webhook body carrying a MULTI-BYTE UTF-8 character.
    const bodyObj = {
      object: "whatsapp_business_account",
      entry: [{
        id: "wba-ce-f08",
        changes: [{
          value: {
            messaging_product: "whatsapp",
            metadata: { display_phone_number: "1555", phone_number_id: CONTROLLED_PN },
            contacts: [],
            messages: [{ from: "39-x", id: "wamid-ce-f08-1", timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: "ciao éàù ñ" } }],
          },
          field: "messages",
        }],
      }],
    };
    const body = Buffer.from(JSON.stringify(bodyObj), "utf8");
    // Split the body so the multi-byte sequence STRADDLES the chunk
    // boundary (chunk1 ends with the LEAD byte of "é").
    const eAccuteIdx = body.indexOf(Buffer.from("é", "utf8"));
    assert.ok(eAccuteIdx > 0, "the body carries a multi-byte UTF-8 character");
    const chunk1 = body.subarray(0, eAccuteIdx + 1);
    const chunk2 = body.subarray(eAccuteIdx + 1);
    const sig = "sha256=" + crypto.createHmac("sha256", APP_SECRET).update(body).digest("hex");
    const path = "/channels/whatsapp/webhook";
    // (1) ABSENT signature => 403 (fail closed).
    const r1 = await rawRequest("POST", port, path, [body], {});
    assert.equal(r1.status, 403, "an UNSIGNED webhook is NEVER accepted");
    // (2) WRONG signature => 403.
    const r2 = await rawRequest("POST", port, path, [body], { "x-hub-signature-256": "sha256=deadbeef" });
    assert.equal(r2.status, 403, "a MISMATCHED signature is NEVER accepted");
    // (3) VALID signature, single chunk => 200 (control).
    const r3 = await rawRequest("POST", port, path, [body], { "x-hub-signature-256": sig });
    assert.equal(r3.status, 200, "the valid single-chunk webhook is accepted");
    // (4) VALID signature, FRAGMENTED body (the multi-byte character split
    //     across two chunks) => 200: the HMAC runs over the ORIGINAL raw
    //     bytes — the split UTF-8 sequence is NEVER corrupted.
    const r4 = await rawRequest("POST", port, path, [chunk1, chunk2], { "x-hub-signature-256": sig });
    assert.equal(r4.status, 200, "the fragmented UTF-8 body with a VALID signature is accepted");
    // (5) The GET verification handshake: matching token => echo the
    //     challenge; mismatched / absent token => 403 (fail closed).
    const g1 = await rawRequest("GET", port, path + "?hub.mode=subscribe&hub.verify_token=" + VERIFY_TOKEN + "&hub.challenge=CHALLENGE-CE", [], {});
    assert.equal(g1.status, 200);
    assert.equal(g1.body, "CHALLENGE-CE", "hub.challenge is echoed ONLY on a matching verify token");
    const g2 = await rawRequest("GET", port, path + "?hub.mode=subscribe&hub.verify_token=WRONG-TOKEN&hub.challenge=CHALLENGE-CE", [], {});
    assert.equal(g2.status, 403, "a MISMATCHED verify token NEVER echoes (fail closed)");
    const g3 = await rawRequest("GET", port, path + "?hub.mode=subscribe&hub.verify_token=" + VERIFY_TOKEN, [], {});
    assert.equal(g3.status, 403, "an absent challenge NEVER echoes (fail closed)");
  } finally {
    await gw.stop();
  }
});
