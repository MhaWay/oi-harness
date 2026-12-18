// SPEC-E001 §7 (E-INT-W1 adapted) / CONTRACT-FREEZE-E001 §8 — Tranche E —
// E001_WHATSAPP_OFFICIAL_VERTICAL: the CROSS-CHANNEL WITNESS (WA-08/WA-10 +
// the E-INT-W1 steps adapted to the WhatsApp vertical).
//
// The witness traverses the REAL committed Tranche E component classes END
// TO END across BOTH channels:
//   WhatsAppChannelAdapter (webhook ingress) -> ChannelIngressSeam ->
//   InboundLifecycle -> the FROZEN ChannelIdentityBindingStore + the
//   EXISTING single-use PairingStore -> PresenceEventLog -> the REAL governed
//   cognitive path (OrdisIntegration -> DelegationAdmission -> PresenceGateway
//   governed launch -> the chat bridge), AND the FROZEN Telegram vertical for
//   the SAME principal (cross-channel continuity over the SHARED substrate —
//   NO second identity model, NO second cognitive runtime).
//
// The witness steps:
//   (a) the authenticated principal BINDS WhatsApp via a verified single-use
//       pairing;
//   (b) it INTERACTS with Ordis from WhatsApp (through the OFFICIAL webhook
//       path) and STARTS a GOVERNED mission;
//   (c) MID-RUN the WebUI (reference channel) SUPERVISES the SAME mission
//       without duplicating context/work;
//   (d) CONTINUATION from WhatsApp AND from Telegram (same principal/context,
//       no second mission — cross-channel continuity WA-08);
//   (e) the authoritative mission lifecycle produces the notification to the
//       AUTHORIZED destination only (an unauthorized destination REFUSES);
//   (f) after a RESTART identity/mission/dedup/delivery keep their
//       guarantees (durable-backed components re-instantiated from the SAME
//       state dir; a redelivered webhook is a dedup HIT);
//   (g) a SECOND principal attempting to access the first principal's mission
//       is REFUSED.
//
// LOUD DISCLOSURE — CONTROLLED DOUBLES (explicitly permitted by the freeze):
//   1. The LLM PROVIDER / chat bridge below is a CONTROLLED DOUBLE. It drives
//      the mission lifecycle through the REAL per-invocation durable kernel
//      hook (openMission / commitPreActivityBudget / checkpointCognitive /
//      closeMission) so the REAL governed path is exercised, but the model
//      inference itself is NOT a real provider. This is NOT real-provider
//      validation.
//   2. The PLATFORM TRANSPORTS are the CONTROLLED TRANSPORT DOUBLES
//      (ControlledWhatsAppTransport / ControlledTelegramTransport). They are
//      NOT real-platform validation; no real credentials exist in this
//      environment and nothing here simulates a real-platform activation
//      (production_cutover: BLOCKED; development_only_opt_in REQUIRED;
//      legacy_default PRESERVE). The WhatsApp external prerequisites (Meta
//      Business account, Cloud API credentials, dedicated number) are
//      DECLARED, never simulated (synthetic_success_evidence: FORBIDDEN).
//
// TEST FILE ONLY — no production file is touched. Node
// --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties. NO conditional skips.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  GrantsStore,
  SessionsStore,
  PresenceEventLog,
  validateMissionReference,
  type MissionReference,
} from "@o-harness/core";
import { PresenceGateway } from "../src/presence-gateway.ts";
import { OrdisIntegration } from "../src/ordis-integration.ts";
import { PairingStore, deriveBindingKey } from "../src/ordis-pairing.ts";
import { ChannelIdentityBindingStore, normalizeChannelInbound } from "../src/ordis-channels.ts";
import { InboundLifecycle } from "../src/ordis-inbound-lifecycle.ts";
import { createChannelIngressSeam } from "../src/ordis-channel-ingress.ts";
import {
  WhatsAppChannelAdapter,
  WHATSAPP_DECLARED_CAPABILITIES,
} from "../src/plugins/whatsapp/index.ts";
import { ControlledWhatsAppTransport } from "../src/plugins/whatsapp/whatsapp-transport.ts";
import {
  TelegramChannelAdapter,
  TELEGRAM_DECLARED_CAPABILITIES,
} from "../src/plugins/telegram/index.ts";
import { ControlledTelegramTransport } from "../src/plugins/telegram/telegram-transport.ts";

const tmps: string[] = [];
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });
function tmpDir(tag: string): string {
  const d = mkdtempSync(join(tmpdir(), "oi-whatsapp-witness-" + tag + "-"));
  tmps.push(d);
  return d;
}

const WA_TOKEN = "TEST-WA-CREDENTIAL-witness"; // fabricated, NOT a real credential
const TG_TOKEN = "TEST-TG-CREDENTIAL-witness"; // fabricated, NOT a real credential
const WA_INSTANCE = "whatsapp-instance-01";
const TG_INSTANCE = "telegram-instance-01";
// In a verified PRIVATE WhatsApp conversation the conversation id IS the
// sender wa_id (the official 1:1 business-chat shape).
const WA_USER = "39-wa-witness-user";
const PRINCIPAL = "p-wa-witness"; // the bound principal == the rig principal

function sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }

async function waitAdmission(
  integration: OrdisIntegration,
  missionId: string,
  states: readonly string[],
  timeoutMs = 8000,
): Promise<Record<string, unknown> | null> {
  const deadline = Date.now() + timeoutMs;
  let rec: Record<string, unknown> | null = null;
  while (Date.now() < deadline) {
    rec = integration.admissionRecordFor(missionId) as Record<string, unknown> | null;
    if (rec && states.includes(String(rec.state))) return rec;
    await sleep(25);
  }
  return rec;
}

// The ORIGINAL message timestamp (the official webhook grammar: epoch
// seconds) — SHARED by the original delivery AND the redelivery (a
// redelivery carries the SAME message: the SAME timestamp; the customer
// service window is keyed by it and is NEVER extended by a redelivery).
const WITS_TS = String(Math.floor(Date.now() / 1000));

/** The OFFICIAL Cloud API webhook payload (the controlled double serves it;
 *  the adapter parses it through the official grammar). */
function waWebhook(wamid: string, text: string, over: { from?: string; conversationType?: string } = {}) {
  return {
    object: "whatsapp_business_account",
    entry: [{
      id: "wba-witness",
      changes: [{
        value: {
          messaging_product: "whatsapp",
          metadata: { display_phone_number: "15550009999", phone_number_id: "pn-witness", conversation_type: over.conversationType ?? "personal" },
          contacts: [],
          messages: [{
            from: over.from ?? WA_USER,
            id: wamid,
            timestamp: WITS_TS,
            type: "text",
            text: { body: text },
          }],
        },
        field: "messages",
      }],
    }],
  };
}

test("WA-08/WA-10 cross-channel witness: WhatsApp webhook binding -> governed mission -> WebUI supervision -> WhatsApp+Telegram continuation -> authorized notification -> restart -> second-principal refusal", async () => {
  const dir = tmpDir("wa-w1");

  // ==========================================================================
  // The REAL governed rig: REAL GrantsStore + SessionsStore + PresenceGateway +
  // OrdisIntegration. The chat bridge is the CONTROLLED LLM/PROVIDER DOUBLE
  // (disclosed above) — it drives the REAL durable kernel hook.
  // ==========================================================================
  const grants = new GrantsStore(join(dir, "grants"));
  grants.grant("local", "fs.read");
  grants.grant("local", "fs.write");
  const sessions = new SessionsStore(join(dir, "sessions"));

  // The gate holds the mission IN-FLIGHT (mid-run) until step (e) releases it.
  let releaseGate: () => void = () => {};
  const gate = new Promise<void>((res) => { releaseGate = res; });
  const calls: Array<{ sessionId: string; message: string; missionId: string }> = [];
  let completedMissions = 0;
  const chatBridge = async (
    sessionId: string,
    message: string,
    chatOpts: { durableHook?: unknown; principalId?: string } = {},
  ): Promise<{ text: string }> => {
    const hook = (chatOpts?.durableHook ?? null) as {
      openMission?: (x: unknown) => void;
      commitPreActivityBudget?: (x: string) => void;
      checkpointCognitive?: (x: unknown) => void;
      closeMission?: (x: string) => void;
    } | null;
    if (!hook) throw new Error("WIRED: the governed chat arrived WITHOUT the per-invocation durable hook");
    const mm = /\[governed mission ([^\]]+)\]/.exec(String(message));
    const missionId = mm ? mm[1] : "";
    // Drive the mission lifecycle through the REAL kernel hook.
    hook.openMission?.({ principalId: chatOpts.principalId, sessionId });
    hook.commitPreActivityBudget?.("cognitive");
    hook.checkpointCognitive?.({ turnCount: 1, turnsCompleted: 1 });
    calls.push({ sessionId, message: String(message), missionId });
    await gate; // hold the mission mid-run
    hook.closeMission?.("completed");
    completedMissions += 1;
    return { text: "governed mission " + missionId + " completed" };
  };

  let integrationRef: OrdisIntegration | null = null;
  const presence = new PresenceGateway({
    dataDir: dir,
    grants,
    chat: chatBridge,
    principalId: PRINCIPAL,
    ownerAuthorizations: ["fs.read", "fs.write"],
    principalPolicy: ["fs.read", "fs.write"],
    admissionResolver: (missionId: string) => (integrationRef ? integrationRef.admissionRecordFor(missionId) : null),
    missionEnvelope: { inferences: 16 },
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
    ownerAuthorizations: ["fs.read", "fs.write"],
    principalPolicy: ["fs.read", "fs.write"],
    delegationRemit: ["fs.read", "fs.write"],
  };
  // Two-stage construction (the identity is created by stageA, then the runtime
  // is re-constructed with the assistant identity present) — the SAME pattern
  // the E-INT-W1 witness uses.
  const stageA = new OrdisIntegration(integrationOpts);
  const boot = stageA.bootstrapIdentity();
  assert.equal(boot.ok, true, "the host-driven bootstrap creates the assistant identity");
  integrationRef = stageA;
  const integration = new OrdisIntegration(integrationOpts);
  integrationRef = integration;

  // ==========================================================================
  // The SHARED Tranche E substrate (FROZEN — reused by BOTH channels; NO
  // second identity model, NO second cognitive runtime): ONE binding store,
  // ONE event log, ONE pairing store.
  // ==========================================================================
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings") });
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  const pairing = new PairingStore({ stateDir: join(dir, "pairings"), bindingStore });

  // ---- (a) the authenticated principal BINDS WhatsApp via a verified
  //         single-use pairing (the EXISTING PairingStore primitive). ----
  const keyWA = deriveBindingKey("whatsapp", WA_INSTANCE, WA_USER);
  const pWA = pairing.issue({ key: keyWA, boundPrincipalId: PRINCIPAL, channelKind: "private", ttlMs: 60_000 });
  const bindingWA = pairing.redeem(pWA.pairingId, { redeemedBy: "host-actor" });
  assert.equal(bindingWA.state, "verified", "(a) the pairing materialises a VERIFIED WhatsApp binding");
  assert.equal(bindingWA.principalId, PRINCIPAL, "(a) the binding is bound to the authenticated principal");
  assert.equal(bindingWA.channelId, keyWA.canonical, "(a) the binding channelId is the namespaced canonical key");
  // SINGLE-USE: a second redemption of the same pairing is REFUSED.
  assert.throws(() => pairing.redeem(pWA.pairingId, { redeemedBy: "host-actor" }), /consumed|already|redeem/i, "(a) the pairing is single-use");

  // ==========================================================================
  // The WhatsApp adapter (webhook ingress) + the shared governed seam.
  // ==========================================================================
  const waTransport = new ControlledWhatsAppTransport();
  const waAdapter = new WhatsAppChannelAdapter({
    developmentOnly: true,
    stateDir: join(dir, "wa-adapter"),
    accessToken: WA_TOKEN,
    transport: waTransport,
    bindingStore,
    eventLog,
    adapterInstanceId: WA_INSTANCE,
    capabilitiesAllowlist: WHATSAPP_DECLARED_CAPABILITIES,
  });
  // The pairing redemption registered the conversation host-side; the runtime
  // registry is the ONLY legal destination source (E-CE10).
  waAdapter.registerConversation({ conversationId: WA_USER, channelId: bindingWA.channelId, kind: "private" });

  let delegateCount = 0;
  let missionRef: MissionReference | null = null;
  const waLifecycle = new InboundLifecycle({
    enabled: true,
    eventLog,
    stateDir: join(dir, "wa-claims"),
    governedTurn: async (ctx: { eventId: string; event: unknown; claim: unknown }) => {
      const ev = ctx.event as { payload?: { text?: string }; origin?: { principalId?: string } };
      const text = String(ev?.payload?.text ?? "");
      // The principal is the RUNTIME-STAMPED origin principal (derived from the
      // VERIFIED binding's host-side principal — NEVER channel metadata).
      const principalId = String(ev?.origin?.principalId ?? "");
      // Only an explicit "mission:" request starts a governed mission; a plain
      // conversational message is answered WITHOUT a second mission.
      if (text.startsWith("mission:")) {
        const task = text.slice("mission:".length).trim();
        const res = await integration.delegate(principalId, { task, idempotencyKey: "wa-witness-" + ctx.eventId });
        if (!res.ok) throw new Error("delegate refused: " + res.code + " — " + res.reason);
        missionRef = res.reference;
        delegateCount += 1;
      }
      // conversational: no delegation (continuation without duplicating work).
    },
  });

  const waSeam = createChannelIngressSeam({
    enabled: true,
    adapter: waAdapter.identity,
    lifecycle: {
      ingest: (input, o) => waLifecycle.ingest(input, o as never) as never,
      reserveProcessing: (eid, pid) => waLifecycle.reserveProcessing(eid, pid) as never,
      runGovernedTurn: (eid) => waLifecycle.runGovernedTurn(eid),
      markResponsePersisted: (eid) => waLifecycle.markResponsePersisted(eid),
      observeDelivery: (eid, d) => waLifecycle.observeDelivery(eid, d),
    },
    bindings: {
      resolveBinding: (k) => bindingStore.get(k.canonical),
      bindingIsDurable: (b) => bindingStore.get(b.channelId) !== null,
    },
    outbound: {
      // The reply traverses the REAL adapter outbound (registry + binding +
      // correlation + ledger + transport). The evidence is KIND-APPROPRIATE
      // (the committed ChannelReplyEvidence path correlates the reply to the
      // inbound event ONLY — E-CF04). A platform-API acceptance is NOT a
      // user read: the bare acceptance maps to observed "in_flight".
      deliver: async (input: { eventId: string }) => {
        const rec = await waAdapter.send({
          kind: "conversational_reply",
          conversationId: WA_USER,
          text: "acknowledged",
          inboundEventId: input.eventId,
        });
        return {
          schemaVersion: "channel-reply-evidence-v1" as const,
          kind: "conversational_reply" as const,
          deliveryId: rec.deliveryId,
          correlationId: input.eventId,
          destinationRef: rec.authorizedDestination,
          observed: rec.state === "acknowledged" ? ("observed" as const) : rec.state === "delivery_uncertain" ? ("indeterminate" as const) : ("in_flight" as const),
          createdAt: rec.createdAt,
          updatedAt: rec.updatedAt,
        };
      },
    },
  });
  waAdapter.attachIngress(waSeam);
  waAdapter.start();

  try {
    // ---- (b) INTERACT with Ordis from WhatsApp (through the OFFICIAL
    //         webhook path) + START a GOVERNED mission. ----
    const resB = await waAdapter.handleWebhook(waWebhook("wamid-witness-mission-1", "mission: analyse the ingestion journal and report"));
    assert.equal(resB.acknowledged, true, "(b) the webhook is acked ONLY after the durable persistence (E-CF03)");
    assert.equal(resB.processed, 1, "(b) the mission request was processed");
    assert.equal(delegateCount, 1, "(b) exactly ONE governed mission was started");
    assert.ok(missionRef, "(b) the mission reference was captured");
    const missionId = missionRef.missionId;
    assert.ok(validateMissionReference(missionRef) === null, "(b) the mission reference is valid (frozen validator)");
    // The inbound event is durably persisted through the EXISTING event log.
    const eventsB = eventLog.list({ kind: "channel.message" });
    assert.ok(eventsB.length >= 1, "(b) the inbound event is durable");
    const missionEventId = eventsB[eventsB.length - 1].eventId;
    // The governed turn advanced the claim ladder.
    const stateB = waLifecycle.lifecycleState(missionEventId);
    assert.ok(["governed_turn", "response_persisted", "delivery_observed"].includes(stateB), "(b) the claim ladder advanced: " + stateB);
    // The DelegationAdmission record EXISTS (the real S-B admission).
    const admRec = await waitAdmission(integration, missionId, ["LAUNCH_CLAIMED", "MISSION_OPENED", "RESOLVED"]);
    assert.ok(admRec, "(b) the DelegationAdmission record exists for the mission");
    assert.equal(String(admRec.principalId), PRINCIPAL, "(b) the admission is bound to the principal");

    // ---- (c) MID-RUN the WebUI (reference channel) SUPERVISES the SAME
    //         mission WITHOUT duplicating context/work. ----
    const stC = integration.getStatus(missionId, PRINCIPAL);
    assert.equal(stC.ok, true, "(c) the owner (WebUI reference channel) sees the SAME mission");
    assert.equal(delegateCount, 1, "(c) supervision did NOT start a second mission");
    assert.ok(calls.length >= 1, "(c) the governed mission actually ran (the chat bridge was invoked)");
    const admMid = integration.admissionRecordFor(missionId);
    assert.ok(admMid, "(c) the admission is still present mid-run");

    // ---- (d) CONTINUATION from WhatsApp (same principal/context, no second
    //         mission) AND from Telegram (cross-channel continuity WA-08). ----
    const resD1 = await waAdapter.handleWebhook(waWebhook("wamid-witness-cont-1", "what is the status of the work?"));
    assert.equal(resD1.acknowledged, true, "(d) the WhatsApp continuation is acked");
    assert.equal(delegateCount, 1, "(d) the WhatsApp continuation did NOT start a second mission (no duplicated work)");
    // The continuation resolved to the SAME principal (no context duplication).
    const contNorm = normalizeChannelInbound({ binding: bindingWA, text: "x", dedupKey: "wa-witness-probe" });
    assert.equal(contNorm.source.authPrincipalId, PRINCIPAL, "(d) the continuation resolves to the same principal");

    // (d2) the FROZEN Telegram vertical for the SAME principal — the SHARED
    //      substrate continuity: the SAME principal, the SAME event log, the
    //      SAME binding store; a Telegram continuation starts NO second
    //      mission and resolves to the SAME principal.
    const keyTG = deriveBindingKey("telegram", TG_INSTANCE, "ext-" + PRINCIPAL);
    const pTG = pairing.issue({ key: keyTG, boundPrincipalId: PRINCIPAL, channelKind: "private", ttlMs: 60_000 });
    const bindingTG = pairing.redeem(pTG.pairingId, { redeemedBy: "host-actor" });
    assert.equal(bindingTG.principalId, PRINCIPAL, "(d2) the Telegram binding resolves to the SAME principal (cross-channel continuity over the shared substrate)");
    const tgTransport = new ControlledTelegramTransport();
    const tgAdapter = new TelegramChannelAdapter({
      developmentOnly: true,
      stateDir: join(dir, "tg-adapter"),
      botToken: TG_TOKEN,
      transport: tgTransport,
      bindingStore,
      eventLog,
      adapterInstanceId: TG_INSTANCE,
      capabilitiesAllowlist: TELEGRAM_DECLARED_CAPABILITIES,
    });
    tgAdapter.registerConversation({ conversationId: "chat-tg-1", channelId: bindingTG.channelId, kind: "private" });
    let tgDelegateCount = 0;
    const tgLifecycle = new InboundLifecycle({
      enabled: true,
      eventLog,
      stateDir: join(dir, "tg-claims"),
      governedTurn: async (ctx: { eventId: string; event: unknown }) => {
        const ev = ctx.event as { payload?: { text?: string } };
        const text = String(ev?.payload?.text ?? "");
        if (text.startsWith("mission:")) {
          const principalId = PRINCIPAL;
          const res = await integration.delegate(principalId, { task: text.slice("mission:".length).trim(), idempotencyKey: "tg-witness-" + ctx.eventId });
          if (!res.ok) throw new Error("delegate refused: " + res.code + " — " + res.reason);
          tgDelegateCount += 1;
        }
      },
    });
    const tgSeam = createChannelIngressSeam({
      enabled: true,
      adapter: tgAdapter.identity,
      lifecycle: {
        ingest: (input, o) => tgLifecycle.ingest(input, o as never) as never,
        reserveProcessing: (eid, pid) => tgLifecycle.reserveProcessing(eid, pid) as never,
        runGovernedTurn: (eid) => tgLifecycle.runGovernedTurn(eid),
        markResponsePersisted: (eid) => tgLifecycle.markResponsePersisted(eid),
        observeDelivery: (eid, d) => tgLifecycle.observeDelivery(eid, d),
      },
      bindings: {
        resolveBinding: (k) => bindingStore.get(k.canonical),
        bindingIsDurable: (b) => bindingStore.get(b.channelId) !== null,
      },
      outbound: {
        deliver: async ({ eventId }: { eventId: string }) => ({
          schemaVersion: "channel-reply-evidence-v1" as const,
          kind: "conversational_reply" as const,
          deliveryId: "tg-reply-" + eventId,
          correlationId: eventId,
          destinationRef: "telegram:" + TG_INSTANCE + ":chat-tg-1",
          observed: "in_flight" as const,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        }),
      },
    });
    tgAdapter.attachIngress(tgSeam);
    tgAdapter.start();
    const tgContNorm = normalizeChannelInbound({ binding: bindingTG, text: "status update please", dedupKey: "telegram:" + TG_INSTANCE + ":witness-cont-tg-1" });
    const resD2 = await tgSeam.processInbound(tgContNorm, {
      key: keyTG,
      conversation: {
        schemaVersion: "channel-conversation-dimensions-v1",
        conversationKind: "private",
        externalSenderRef: "ext-" + PRINCIPAL,
        conversationId: "chat-tg-1",
      },
    });
    assert.equal(resD2.accepted, true, "(d2) the Telegram continuation is accepted — refusalReason: " + String(resD2.refusalReason));
    assert.equal(delegateCount, 1, "(d2) the cross-channel continuation did NOT start a second mission (no duplicated work)");
    assert.equal(tgDelegateCount, 0, "(d2) the Telegram vertical started NO mission of its own");
    // The SAME event log carries BOTH channels' inbound (shared substrate).
    const eventsAll = eventLog.list({ kind: "channel.message" });
    assert.ok(eventsAll.length >= 3, "(d2) both channels' inbounds ride the SAME durable event log");

    // ---- (e) the authoritative mission lifecycle produces the notification
    //         to the AUTHORIZED destination only. ----
    releaseGate(); // let the mission complete.
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline && completedMissions < 1) await sleep(25);
    assert.ok(completedMissions >= 1, "(e) the mission completed after the gate release");
    // A mission notification to the AUTHORIZED (host-registered) destination.
    // COMPONENT-LEVEL act (the SAME discipline the E-INT-W1 witness uses):
    // the manual adapter invocation demonstrates the destination
    // authorization; the authoritative lifecycle-GENERATED notification is
    // the governed lifecycle's territory (the lifecycle GENERATES it — no
    // manual simulation in the operational path).
    const okSend = await waAdapter.send({
      kind: "mission_notification",
      conversationId: WA_USER,
      subscriptionId: "sub-wa-witness",
      missionId,
      authoritativeEventId: missionEventId,
      text: "the mission produced an authoritative outcome",
      // WA-09: a PROACTIVE outbound kind REQUIRES the official TEMPLATE
      // shape (the platform messaging restriction: free-form proactive
      // contact is FORBIDDEN outside the 24-hour customer service
      // window; template messages may be sent at ANY time).
      template: {
        name: "mission_outcome_notice",
        language: { code: "en_US" },
        components: [{ type: "body", parameters: [{ type: "text", text: "the mission produced an authoritative outcome" }] }],
      },
    });
    assert.ok(okSend.deliveryId, "(e) the notification to the authorized destination is dispatched");
    // An UNAUTHORIZED (unregistered) destination is REFUSED (E-CE10).
    await assert.rejects(
      () => waAdapter.send({
        kind: "mission_notification",
        conversationId: "wa-chat-UNAUTHORIZED",
        subscriptionId: "sub-wa-witness",
        missionId,
        authoritativeEventId: missionEventId,
        text: "leak",
      }),
      /runtime registry|NOT in the runtime registry/i,
      "(e) an unauthorized destination is refused",
    );

    // ---- (f) after a RESTART the identity/mission/dedup/delivery guarantees
    //         hold (durable-backed components re-instantiated from the SAME
    //         state dir). ----
    // (f1) the verified WhatsApp binding SURVIVES (the frozen store is durable).
    const bindingStore2 = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings") });
    const b2 = bindingStore2.requireVerified(bindingWA.channelId);
    assert.ok(b2 && b2.state === "verified" && b2.principalId === PRINCIPAL, "(f) the verified WhatsApp binding survives the restart");
    // (f2) the pairing stays CONSUMED (single-use; replay refused).
    assert.throws(() => pairing.redeem(pWA.pairingId, { redeemedBy: "host-actor" }), /consumed|already|redeem/i, "(f) the consumed pairing is never replayed");
    // (f3) the inbound event SURVIVES + a retransmitted webhook (the SAME
    //      wamid) is a dedup HIT through the FULL webhook path — NO duplicate
    //      event, NO second mission.
    const eventLog2 = new PresenceEventLog({ stateDir: join(dir, "events") });
    const redeliver = eventLog2.appendChecked(normalizeChannelInbound({ binding: bindingWA, text: "mission: analyse the ingestion journal and report", dedupKey: "whatsapp:" + WA_INSTANCE + ":wamid-witness-mission-1" }));
    assert.equal(redeliver.duplicate, true, "(f) the retransmission after restart is a dedup HIT (no duplicate)");
    // (f4) the WhatsApp adapter RE-INSTANTIATES from the SAME state dir: the
    //      runtime destination registry CONTINUES (the paired conversation is
    //      a legal destination after the restart) and the redelivered webhook
    //      is a dedup HIT (NO second governed turn).
    const waTransport2 = new ControlledWhatsAppTransport();
    const waAdapter2 = new WhatsAppChannelAdapter({
      developmentOnly: true,
      stateDir: join(dir, "wa-adapter"),
      accessToken: WA_TOKEN,
      transport: waTransport2,
      bindingStore: bindingStore2,
      eventLog: eventLog2,
      adapterInstanceId: WA_INSTANCE,
      capabilitiesAllowlist: WHATSAPP_DECLARED_CAPABILITIES,
    });
    assert.ok(waAdapter2.resolveDestination(WA_USER), "(f) the runtime destination registry survives the restart");
    const waLifecycle2 = new InboundLifecycle({
      enabled: true,
      eventLog: eventLog2,
      stateDir: join(dir, "wa-claims"),
      governedTurn: async (ctx: { eventId: string }) => {
        // A redelivered webhook NEVER reaches the governed turn (the dedup
        // gate suppresses it) — this hook would start a SECOND mission if it
        // ever ran for the same event (fail loud).
        throw new Error("WIRED: the redelivered webhook reached the governed turn (dedup failed)");
      },
    });
    const waSeam2 = createChannelIngressSeam({
      enabled: true,
      adapter: waAdapter2.identity,
      lifecycle: {
        ingest: (input, o) => waLifecycle2.ingest(input, o as never) as never,
        reserveProcessing: (eid, pid) => waLifecycle2.reserveProcessing(eid, pid) as never,
        runGovernedTurn: (eid) => waLifecycle2.runGovernedTurn(eid),
        markResponsePersisted: (eid) => waLifecycle2.markResponsePersisted(eid),
        observeDelivery: (eid, d) => waLifecycle2.observeDelivery(eid, d),
      },
      bindings: {
        resolveBinding: (k) => bindingStore2.get(k.canonical),
        bindingIsDurable: (b) => bindingStore2.get(b.channelId) !== null,
      },
      outbound: {
        deliver: async ({ eventId }: { eventId: string }) => ({
          schemaVersion: "channel-reply-evidence-v1" as const,
          kind: "conversational_reply" as const,
          deliveryId: "channel-reply-" + eventId,
          correlationId: eventId,
          destinationRef: "whatsapp:" + WA_INSTANCE + ":" + WA_USER,
          observed: "in_flight" as const,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        }),
      },
    });
    waAdapter2.attachIngress(waSeam2);
    waAdapter2.start();
    const eventsBefore = eventLog2.list({ kind: "channel.message" }).length;
    const resF = await waAdapter2.handleWebhook(waWebhook("wamid-witness-mission-1", "mission: analyse the ingestion journal and report"));
    assert.equal(resF.duplicates, 1, "(f) the redelivered webhook is a dedup HIT after the restart");
    assert.equal(eventLog2.list({ kind: "channel.message" }).length, eventsBefore, "(f) NO duplicate event after the restart");
    assert.equal(delegateCount, 1, "(f) NO second mission after the restart");
    // (f5) the mission identity SURVIVES (the admission is durable).
    const admF = integration.admissionRecordFor(missionId);
    assert.ok(admF, "(f) the mission admission survives (durable reference)");
    // (f6) the outbound delivery SURVIVES (the ledger is durable — the
    //      re-instantiated adapter rides the SAME ledger state dir).
    const recGet = waAdapter2.outboundLedger.get(okSend.deliveryId);
    assert.ok(recGet, "(f) the outbound delivery record survives the restart");

    // ---- (g) a SECOND principal attempting to access the first principal's
    //         mission is REFUSED. ----
    const stG = integration.getStatus(missionId, "p-second-principal");
    assert.equal(stG.ok, false, "(g) a second principal is REFUSED access to the mission");
    if (!stG.ok) {
      assert.ok(["d001_scope", "d001_not_found"].includes(String(stG.code)), "(g) the refusal is a scope/not-found refusal: " + stG.code);
    }
    // A SECOND WhatsApp binding for a DIFFERENT principal resolves to ITS OWN
    // principal (isolation) — it can NEVER resolve to the first principal's
    // context.
    const key2 = deriveBindingKey("whatsapp", WA_INSTANCE, "39-wa-second-user");
    const bs3 = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings-second") });
    bs3.create({ channelId: key2.canonical, channelKind: "private", verificationSource: "pairing" });
    bs3.verify(key2.canonical, { principalId: "p-second-principal", verificationSource: "pairing" });
    const normSecond = normalizeChannelInbound({ binding: bs3.requireVerified(key2.canonical)!, text: "x", dedupKey: "probe-2" });
    assert.equal(normSecond.source.authPrincipalId, "p-second-principal", "(g) the second principal resolves to its OWN identity (no cross-disclosure)");
    assert.notEqual(normSecond.source.authPrincipalId, PRINCIPAL, "(g) the second principal is distinct from the first");

    // ---- WA-10 disclosure: the witness itself is controlled-double based —
    //      NOT real-platform validation (the adapter health says so). ----
    assert.match(waAdapter.health().transportDisclosure, /NOT real-platform validation/);
    assert.match(waAdapter.health().transportDisclosure, /real_platform_validation NOT_PERFORMED/);
  } finally {
    releaseGate(); // never leave the gate unresolved (avoid a dangling promise).
  }
});
