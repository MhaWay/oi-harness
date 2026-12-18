// SPEC-E001 Tranche E — E001_WHATSAPP_OFFICIAL_VERTICAL: WA-09 CLOSURE —
// the PLATFORM MESSAGING RESTRICTIONS (the official Meta platform rules,
// verified against the official platform documentation):
//
//   1. NON-template messages (service category) may be sent ONLY inside
//      the 24-hour CUSTOMER SERVICE WINDOW that a USER message OPENS and
//      RESETS — free-form proactive contact is FORBIDDEN outside it.
//   2. TEMPLATE messages (marketing/utility/authentication) may be sent at
//      ANY time — the official proactive mechanism.
//   3. The platform's guarantee is NOT equivalent to the Telegram transport
//      guarantee (Telegram allows free-form proactive sends anytime;
//      WhatsApp FORBIDS them outside the window — the two transports are
//      NEVER assumed equivalent).
//
// The adapter enforces the discipline conservatively (conservative_refusal
// precedent): a proactive NON-template send REFUSES with ZERO HTTP (and NO
// ledger record); a free-form reply outside the window REFUSES; the template
// shape is validated. The window store is DURABLE (a restart keeps an open
// window within 24h); a persistence failure DECLINES loudly (declared
// in-memory degradation).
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
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChannelIdentityBindingStore } from "../src/ordis-channels.ts";
import { deriveBindingKey } from "../src/ordis-pairing.ts";
import { InboundLifecycle } from "../src/ordis-inbound-lifecycle.ts";
import { createChannelIngressSeam } from "../src/ordis-channel-ingress.ts";
import { PresenceEventLog } from "@o-harness/core";
import {
  WhatsAppChannelAdapter,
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
  audits: Array<{ event: string; detail: Record<string, unknown> }>;
  lifecycle: InboundLifecycle;
  counters: { turnCount: number };
  bindingChannelId: string;
  adapterDir: string;
}

function fixture(over: Partial<WhatsAppAdapterOptions> = {}): Fixture {
  const dir = freshDir("oh-whatsapp-wa09-");
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings") });
  // The binding channelId IS the runtime-derived namespaced canonical key
  // (E-CF02) — the SAME derivation the host-side pairing uses.
  const key = deriveBindingKey("whatsapp", INSTANCE, OWNER_WA);
  bindingStore.create({ channelId: key.canonical, channelKind: "private", verificationSource: "pairing" });
  bindingStore.verify(key.canonical, { principalId: "principal-a", verificationSource: "pairing" });
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  const transport = new ControlledWhatsAppTransport();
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
    audit: (event, detail) => audits.push({ event, detail }),
    ...over,
  });
  adapter.registerConversation({ conversationId: OWNER_WA, channelId: key.canonical, kind: "private" });
  // The REAL governed ingress (InboundLifecycle + the SHARED seam) — the ONE
  // owner of ingest. LOUD DISCLOSURE (component mode): the governedTurn
  // hook is a NO-OP and the outbound port RECORDS the reply evidence WITHOUT
  // a transport send.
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
  return { dir, adapter, transport, bindingStore, eventLog, audits, lifecycle, counters, bindingChannelId: key.canonical, adapterDir };
}

// The OFFICIAL Cloud API webhook payload grammar (the controlled double
// serves it; the adapter parses it through the ACTUAL official grammar —
// NO conversation-type field: the classification rides messages[].from +
// messages[].type + metadata.phone_number_id). The timestamp is the
// message's ORIGINAL timestamp (epoch seconds): a FRESH one by default (the
// customer service window OPENS for the subsequent sends); the window
// tests pass the timestamp matching their fixed clock.
function waPayload(specs: Array<{ wamid: string; from?: string; text?: string }>, timestamp: string = String(Math.floor(Date.now() / 1000))) {
  return {
    object: "whatsapp_business_account",
    entry: [{
      id: "wba-controlled",
      changes: [{
        value: {
          messaging_product: "whatsapp",
          metadata: { display_phone_number: "15550009999", phone_number_id: "pn-controlled" },
          contacts: [],
          messages: specs.map((s) => ({
            from: s.from ?? OWNER_WA,
            id: s.wamid,
            timestamp,
            type: "text",
            text: { body: s.text ?? "hello from the owner" },
          })),
        },
        field: "messages",
      }],
    }],
  };
}

// A VALID official template shape (the proactive mechanism).
const VALID_TEMPLATE = {
  name: "mission_outcome_notice",
  language: { code: "en_US" },
  components: [{ type: "body", parameters: [{ type: "text", text: "the mission produced an authoritative outcome" }] }],
};

// ============================================================================
// WA-09 (1) — a PROACTIVE NON-template send REFUSES (ZERO HTTP; audited)
// ============================================================================

test("WA-09 proactive NON-template: a PROACTIVE outbound kind (mission_notification) WITHOUT the official TEMPLATE shape REFUSES — ZERO HTTP, NO ledger record, AUDITED", async () => {
  const f = fixture();
  await assert.rejects(
    () => f.adapter.send({
      kind: "mission_notification",
      conversationId: OWNER_WA,
      subscriptionId: "sub-wa-1",
      missionId: "mission-wa-1",
      authoritativeEventId: "evt-wa-1",
      text: "free-form proactive contact",
    }),
    /PROACTIVE contact/,
    "the proactive non-template send refuses (the platform messaging restriction)",
  );
  assert.equal(f.transport.sends().length, 0, "ZERO HTTP for the proactive non-template send");
  assert.equal(f.adapter.outboundLedger.list().length, 0, "NO ledger record for the refused proactive send");
  assert.ok(f.audits.some((a) => a.event === "whatsapp.outbound.refused"), "the refusal is AUDITED");
});

// ============================================================================
// WA-09 (2) — a proactive send WITH a valid template is dispatched (positive
//           control: the TEMPLATE shape rides to the transport)
// ============================================================================

test("WA-09 proactive WITH valid template: reserved + dispatched — the TEMPLATE shape (name/language/components) rides to the transport (the official Cloud API template grammar)", async () => {
  const f = fixture();
  const rec = await f.adapter.send({
    kind: "mission_notification",
    conversationId: OWNER_WA,
    subscriptionId: "sub-wa-2",
    missionId: "mission-wa-2",
    authoritativeEventId: "evt-wa-2",
    text: "the mission produced an authoritative outcome",
    template: VALID_TEMPLATE,
  });
  assert.ok(rec.deliveryId, "the proactive template send is RESERVED (the ledger record)");
  assert.equal(rec.state, "sent", "the proactive template send is DISPATCHED (a platform-API acceptance is NOT a user read)");
  const sends = f.transport.sends();
  assert.equal(sends.length, 1, "exactly ONE transport send");
  assert.equal(sends[0].destination, OWNER_WA, "the RUNTIME-verified destination");
  assert.ok(sends[0].template, "the TEMPLATE shape rides to the transport (the official proactive mechanism)");
  assert.equal(sends[0].template?.name, "mission_outcome_notice");
  assert.equal(sends[0].template?.language?.code, "en_US");
  assert.equal(sends[0].template?.components?.[0]?.type, "body");
  assert.equal(sends[0].template?.components?.[0]?.parameters?.[0]?.text, "the mission produced an authoritative outcome");
});

// ============================================================================
// WA-09 (3) — a conversational reply free-form INSIDE the window is allowed
// ============================================================================

test("WA-09 conversational reply free-form INSIDE the window: the reply is dispatched (the window opened by the USER message; the free-form shape)", async () => {
  const f = fixture();
  f.adapter.start();
  // An ACTUAL USER message OPENS (resets) the 24-hour window.
  const r = await f.adapter.handleWebhook(waPayload([{ wamid: "wamid-win-3" }]));
  assert.equal(r.acknowledged, true, "the webhook is acked after the durable persistence");
  const rec = await f.adapter.send({ kind: "conversational_reply", conversationId: OWNER_WA, text: "the reply inside the window", inboundEventId: "evt-win-3" });
  assert.ok(rec.deliveryId, "the in-window reply is dispatched");
  assert.equal(rec.state, "sent");
  const sends = f.transport.sends();
  assert.equal(sends.length, 1);
  assert.equal(sends[0].destination, OWNER_WA);
  assert.equal(sends[0].text, "the reply inside the window");
  assert.equal(sends[0].template, undefined, "the free-form REPLY shape (no template) inside the window");
});

// ============================================================================
// WA-09 (4) — a non-template send OUTSIDE the window REFUSES; a conversation
//           NEVER contacted by a USER message has the window CLOSED
//           (fail-closed default)
// ============================================================================

test("WA-09 non-template OUTSIDE the window: a reply AFTER 24h from the last USER message REFUSES (ZERO HTTP; audited); an NEVER-contacted conversation has the window CLOSED (fail-closed default)", async () => {
  const clock = { t: 1_700_000_000_000 };
  const f = fixture({ now: () => clock.t });
  f.adapter.start();
  const r = await f.adapter.handleWebhook(waPayload([{ wamid: "wamid-win-4" }], "1700000000"));
  assert.equal(r.acknowledged, true);
  // INSIDE the window: the free-form reply is allowed.
  const rec = await f.adapter.send({ kind: "conversational_reply", conversationId: OWNER_WA, text: "inside the window", inboundEventId: "evt-win-4a" });
  assert.ok(rec.deliveryId, "the in-window reply is dispatched");
  // BEYOND 24h from the last USER message: the window CLOSED => the
  // non-template reply REFUSES (the platform messaging restriction).
  clock.t += WHATSAPP_CUSTOMER_SERVICE_WINDOW_MS + 1;
  await assert.rejects(
    () => f.adapter.send({ kind: "conversational_reply", conversationId: OWNER_WA, text: "outside the window", inboundEventId: "evt-win-4b" }),
    /CUSTOMER SERVICE WINDOW is CLOSED/,
    "the out-of-window non-template send refuses",
  );
  assert.equal(f.transport.sends().length, 1, "ZERO HTTP for the out-of-window reply");
  assert.ok(f.audits.some((a) => a.event === "whatsapp.outbound.refused"), "the refusal is AUDITED");
  // The fail-closed default: a conversation NEVER contacted by a USER
  // message has NO window => the free-form contact REFUSES.
  const f2 = fixture();
  await assert.rejects(
    () => f2.adapter.send({ kind: "conversational_reply", conversationId: OWNER_WA, text: "cold contact", inboundEventId: "evt-win-4c" }),
    /CUSTOMER SERVICE WINDOW is CLOSED/,
    "a NEVER-contacted conversation has the window CLOSED (fail-closed default)",
  );
  assert.equal(f2.transport.sends().length, 0, "ZERO HTTP for the cold contact");
});

// ============================================================================
// WA-09 (5) — the TEMPLATE shape validation (name / language.code /
//           components({type, parameters}))
// ============================================================================

test("WA-09 template shape validation: name / language.code / components({type, parameters}) are REQUIRED (a malformed template refuses — ZERO HTTP; NO ledger record)", async () => {
  const f = fixture();
  const base = {
    kind: "mission_notification" as const,
    conversationId: OWNER_WA,
    subscriptionId: "sub-wa-5",
    missionId: "mission-wa-5",
    authoritativeEventId: "evt-wa-5",
    text: "x",
  };
  const malformed: unknown[] = [
    { language: { code: "en_US" } },                                            // missing name
    { name: "t", language: {} },                                                 // missing language.code
    { name: "t" },                                                               // language absent
    { name: "t", language: { code: "en_US" }, components: [{ parameters: [] }] }, // component missing type
    { name: "t", language: { code: "en_US" }, components: "not-an-array" },     // components not an array
    { name: "t", language: { code: "en_US" }, components: [{ type: "body", parameters: [{ text: "x" }] }] }, // parameter missing type
    { name: "", language: { code: "en_US" } },                                   // empty name
  ];
  for (const [i, tpl] of malformed.entries()) {
    await assert.rejects(
      () => f.adapter.send({ ...base, template: tpl as never }),
      /TEMPLATE|template/,
      "malformed template #" + i + " refuses",
    );
  }
  assert.equal(f.transport.sends().length, 0, "ZERO HTTP for every malformed template");
  assert.equal(f.adapter.outboundLedger.list().length, 0, "NO ledger record for the malformed-template sends");
});

// ============================================================================
// WA-09 (6) — the window store is DURABLE: a restart KEEPS an open window
//           (within 24h); beyond 24h it refuses (time-based, not
//           process-based)
// ============================================================================

test("WA-09 window durability: the customer service window SURVIVES a restart (durable store) — the reply is allowed within 24h after the restart; beyond 24h it refuses", async () => {
  const clock = { t: 1_700_000_000_000 };
  const f = fixture({ now: () => clock.t });
  f.adapter.start();
    const r = await f.adapter.handleWebhook(waPayload([{ wamid: "wamid-win-6" }], "1700000000"));
  assert.equal(r.acknowledged, true);
  // A RESTART: a NEW adapter over the SAME state dir (the durable window
  // store + the runtime registry REBUILT at construction).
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
  // WITHIN 24h after the restart: the window SURVIVES => the free-form
  // reply is allowed (the platform restriction is time-based).
  const rec = await adapter2.send({ kind: "conversational_reply", conversationId: OWNER_WA, text: "after the restart", inboundEventId: "evt-win-6a" });
  assert.ok(rec.deliveryId, "the window SURVIVES the restart (durable store) — the reply is allowed within 24h");
  assert.equal(transport2.sends().length, 1);
  // BEYOND 24h: the window CLOSED => the non-template reply REFUSES.
  clock.t += WHATSAPP_CUSTOMER_SERVICE_WINDOW_MS + 1;
  await assert.rejects(
    () => adapter2.send({ kind: "conversational_reply", conversationId: OWNER_WA, text: "late reply", inboundEventId: "evt-win-6b" }),
    /CUSTOMER SERVICE WINDOW is CLOSED/,
  );
  assert.equal(transport2.sends().length, 1, "ZERO HTTP after the window expired");
});
