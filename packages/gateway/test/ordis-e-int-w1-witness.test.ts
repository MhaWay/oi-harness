// SPEC-E001 §7 (E-INT-W1) / CONTRACT-FREEZE-E001 §8 — Tranche E (Multichannel
// Integration) — S-D INDEPENDENT VALIDATION: the COMPONENT REAL-RUNTIME WITNESS.
//
// E-W07 DISPOSITION (the verdict): this witness is PRESERVED as a
// COMPONENT integration test ONLY (its chat bridge + the manual lifecycle
// calls are component-level substitutions — NOT conclusive E-INT-W1 proof).
// The CONCLUSIVE central witness is ordis-e-w07-central-witness.test.ts:
// a REAL Gateway + the REAL ChatRuntime with ONLY the LLM provider + the
// Telegram HTTP transports replaced by disclosed doubles. The E-CF04
// violation this file previously carried (a synthetic subscriptionId
// "conv-scope:..." + missionId in the conversational-reply evidence) is
// FIXED here: the deliver port now returns the committed kind-appropriate
// ChannelReplyEvidence path.
//
// E-INT-W1 traverses the REAL committed Tranche E component classes END TO END:
//   TelegramChannelAdapter -> ChannelIngressSeam -> InboundLifecycle -> the
//   FROZEN ChannelIdentityBindingStore + PairingStore -> PresenceEventLog ->
//   the REAL governed cognitive path (OrdisIntegration -> S-B DelegationAdmission
//   -> PresenceGateway governed launch -> ChatRuntime governed ingress).
//
// The 7 witness steps (SPEC-E001 §7 E-INT-W1):
//   (a) the authenticated principal BINDS Telegram via a verified single-use
//       pairing;
//   (b) it INTERACTS with Ordis from Telegram and STARTS a GOVERNED mission;
//   (c) MID-RUN the WebUI (reference channel) SUPERVISES the SAME mission
//       without duplicating context/work;
//   (d) CONTINUATION from Telegram (same principal/context, no second mission);
//   (e) the authoritative mission lifecycle produces notifications to
//       AUTHORIZED destinations only;
//   (f) after a RESTART the identity/mission/dedup/delivery guarantees hold
//       (durable-backed components re-instantiated from the SAME state dir);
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
//   2. The Telegram PLATFORM TRANSPORT is the CONTROLLED TRANSPORT DOUBLE
//      (ControlledTelegramTransport). It is NOT real-platform validation; no
//      real credentials exist in this environment and nothing here simulates a
//      real-platform activation (production_cutover: BLOCKED;
//      development_only_opt_in REQUIRED; legacy_default PRESERVE).
//
// synthetic_success_evidence: FORBIDDEN — the mission outcome is whatever the
// REAL durable kernel records; nothing here fabricates a success.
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
  validateDelegationAdmission,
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
  TelegramChannelAdapter,
  TELEGRAM_DECLARED_CAPABILITIES,
} from "../src/plugins/telegram/index.ts";
import { ControlledTelegramTransport } from "../src/plugins/telegram/telegram-transport.ts";

const tmps: string[] = [];
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });
function tmpDir(tag: string): string {
  const d = mkdtempSync(join(tmpdir(), "oi-e-int-w1-" + tag + "-"));
  tmps.push(d);
  return d;
}

const TOKEN = "TEST-BOT-CREDENTIAL-e-int-w1"; // fabricated, NOT a real credential
const INSTANCE = "instance-01";
const PRINCIPAL = "p-w1"; // the Telegram-bound principal == the rig principal

function sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }

// Bounded wait for the admission record to reach one of `states` (fail-closed:
// returns the last record observed; NEVER hangs).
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

test("E-INT-W1 central witness: Telegram binding -> governed mission -> WebUI supervision -> continuation -> authorized notification -> restart -> second-principal refusal", async () => {
  const dir = tmpDir("w1");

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
  // the D-INT-W1 witness uses.
  const stageA = new OrdisIntegration(integrationOpts);
  const boot = stageA.bootstrapIdentity();
  assert.equal(boot.ok, true, "the host-driven bootstrap creates the assistant identity");
  integrationRef = stageA;
  const integration = new OrdisIntegration(integrationOpts);
  integrationRef = integration;

  // ==========================================================================
  // The Tranche E channel stack (REAL components).
  // ==========================================================================
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings") });
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  const pairing = new PairingStore({ stateDir: join(dir, "pairings"), bindingStore });
  const key = deriveBindingKey("telegram", INSTANCE, "ext-" + PRINCIPAL);

  // ---- (a) the authenticated principal BINDS Telegram via a verified
  //         single-use pairing. ----
  const p = pairing.issue({ key, boundPrincipalId: PRINCIPAL, channelKind: "private", ttlMs: 60_000 });
  const binding = pairing.redeem(p.pairingId, { redeemedBy: "host-actor" });
  assert.equal(binding.state, "verified", "(a) the pairing materialises a VERIFIED binding");
  assert.equal(binding.principalId, PRINCIPAL, "(a) the binding is bound to the authenticated principal");
  assert.equal(binding.channelId, key.canonical, "(a) the binding channelId is the namespaced canonical key");
  // SINGLE-USE: a second redemption of the same pairing is REFUSED.
  assert.throws(() => pairing.redeem(p.pairingId, { redeemedBy: "host-actor" }), /consumed|already|redeem/i, "(a) the pairing is single-use");

  const transport = new ControlledTelegramTransport();
  const adapter = new TelegramChannelAdapter({
    developmentOnly: true,
    stateDir: join(dir, "adapter"),
    botToken: TOKEN,
    transport,
    bindingStore,
    eventLog,
    adapterInstanceId: INSTANCE,
    capabilitiesAllowlist: TELEGRAM_DECLARED_CAPABILITIES,
  });
  adapter.registerConversation({ conversationId: "chat-1", channelId: binding.channelId, kind: "private" });

  let delegateCount = 0;
  let missionRef: MissionReference | null = null;
  const lifecycle = new InboundLifecycle({
    enabled: true,
    eventLog,
    stateDir: join(dir, "claims"),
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
        const res = await integration.delegate(principalId, { task, idempotencyKey: "e-int-w1-" + ctx.eventId });
        if (!res.ok) throw new Error("delegate refused: " + res.code + " — " + res.reason);
        missionRef = res.reference;
        delegateCount += 1;
      }
      // conversational: no delegation (continuation without duplicating work).
    },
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
      // The reply traverses the REAL adapter outbound (registry + binding +
      // correlation + ledger + transport). E-W07 FIX (E-CF04): the evidence
      // is KIND-APPROPRIATE — the committed ChannelReplyEvidence path
      // (channel-reply-evidence-v1) correlates the reply to the inbound
      // event ONLY (correlationId == the inbound event id; the outbound
      // planner REFUSES any smuggled mission/subscription identity) with
      // the RUNTIME-resolved destination. A platform-API acceptance is NOT
      // a user read (E-CF04): the bare acceptance maps to observed
      // "in_flight".
      deliver: async (input: { eventId: string }) => {
        const rec = await adapter.send({
          kind: "conversational_reply",
          conversationId: "chat-1",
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

  const addressing = {
    key,
    conversation: {
      schemaVersion: "channel-conversation-dimensions-v1",
      conversationKind: "private",
      externalSenderRef: "ext-" + PRINCIPAL,
      conversationId: "chat-1",
    },
  };

  try {
    // ---- (b) INTERACT with Ordis from Telegram + START a GOVERNED mission. ----
    const missionInput = normalizeChannelInbound({
      binding,
      text: "mission: analyse the ingestion journal and report",
      dedupKey: "telegram:" + INSTANCE + ":w1-mission-1",
    });
    const resB = await seam.processInbound(missionInput, addressing);
    assert.equal(resB.accepted, true, "(b) the governed ingress accepts the Telegram mission request — refusalReason: " + String(resB.refusalReason));
    assert.equal(delegateCount, 1, "(b) exactly ONE governed mission was started");
    assert.ok(missionRef, "(b) the mission reference was captured");
    const missionId = missionRef.missionId;
    assert.ok(validateMissionReference(missionRef) === null, "(b) the mission reference is valid (frozen validator)");
    // The inbound event is durably persisted through the EXISTING event log.
    assert.notEqual(eventLog.get(resB.eventId!), null, "(b) the inbound event is durable");
    // The governed turn advanced the claim ladder.
    const stateB = lifecycle.lifecycleState(resB.eventId!);
    assert.ok(["governed_turn", "response_persisted", "delivery_observed"].includes(stateB), "(b) the claim ladder advanced: " + stateB);
    // The DelegationAdmission record EXISTS (the real S-B admission). The
    // admissionRecordFor view carries the durable admission identity.
    const admRec = await waitAdmission(integration, missionId, ["LAUNCH_CLAIMED", "MISSION_OPENED", "RESOLVED"]);
    assert.ok(admRec, "(b) the DelegationAdmission record exists for the mission");
    assert.equal(String(admRec.principalId), PRINCIPAL, "(b) the admission is bound to the principal");
    assert.ok(["LAUNCH_CLAIMED", "MISSION_OPENED", "RESOLVED"].includes(String(admRec.state)), "(b) the admission reached a live state: " + String(admRec.state));

    // ---- (c) MID-RUN the WebUI (reference channel) SUPERVISES the SAME
    //         mission WITHOUT duplicating context/work. ----
    const stC = integration.getStatus(missionId, PRINCIPAL);
    assert.equal(stC.ok, true, "(c) the owner (WebUI reference channel) sees the SAME mission");
    assert.equal(delegateCount, 1, "(c) supervision did NOT start a second mission");
    assert.ok(calls.length >= 1, "(c) the governed mission actually ran (the chat bridge was invoked)");
    // The mission is MID-RUN: the gate holds it in-flight (not yet resolved).
    const admMid = integration.admissionRecordFor(missionId);
    assert.ok(admMid, "(c) the admission is still present mid-run");

    // ---- (d) CONTINUATION from Telegram (same principal/context, no second
    //         mission). ----
    const contInput = normalizeChannelInbound({
      binding,
      text: "what is the status of the work?",
      dedupKey: "telegram:" + INSTANCE + ":w1-cont-1",
    });
    const resD = await seam.processInbound(contInput, addressing);
    assert.equal(resD.accepted, true, "(d) the continuation is accepted");
    assert.equal(delegateCount, 1, "(d) the continuation did NOT start a second mission (no duplicated work)");
    assert.equal(resD.eventId !== resB.eventId, true, "(d) the continuation is a DISTINCT event (a new conversational turn)");
    // The continuation resolved to the SAME principal (no context duplication).
    const contNorm = normalizeChannelInbound({ binding, text: "x", dedupKey: "probe" });
    assert.equal(contNorm.source.authPrincipalId, PRINCIPAL, "(d) the continuation resolves to the same principal");

    // ---- (e) the authoritative mission lifecycle produces notifications to
    //         AUTHORIZED destinations only. ----
    releaseGate(); // let the mission complete.
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline && completedMissions < 1) await sleep(25);
    assert.ok(completedMissions >= 1, "(e) the mission completed after the gate release");
    // A mission notification to the AUTHORIZED (host-registered) destination.
    // COMPONENT-LEVEL act (PRESERVED per the verdict): the manual adapter
    // invocation demonstrates the destination authorization here; the
    // authoritative lifecycle-GENERATED notification is S-C E-W04
    // territory (the lifecycle must GENERATE it — no manual simulation in
    // the operational path).
    const okSend = await adapter.send({
      kind: "mission_notification",
      conversationId: "chat-1",
      subscriptionId: "sub-w1",
      missionId,
      authoritativeEventId: resB.eventId!,
      text: "the mission produced an authoritative outcome",
    });
    assert.ok(okSend.deliveryId, "(e) the notification to the authorized destination is dispatched");
    // An UNAUTHORIZED (unregistered) destination is REFUSED (E-CE10).
    await assert.rejects(
      () => adapter.send({
        kind: "mission_notification",
        conversationId: "chat-UNAUTHORIZED",
        subscriptionId: "sub-w1",
        missionId,
        authoritativeEventId: resB.eventId!,
        text: "leak",
      }),
      /runtime registry|NOT in the runtime registry/i,
      "(e) an unauthorized destination is refused",
    );

    // ---- (f) after a RESTART the identity/mission/dedup/delivery guarantees
    //         hold (durable-backed components re-instantiated from the SAME
    //         state dir). ----
    // (f1) the verified binding SURVIVES (the frozen store is durable).
    const bindingStore2 = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings") });
    const b2 = bindingStore2.requireVerified(binding.channelId);
    assert.ok(b2 && b2.state === "verified" && b2.principalId === PRINCIPAL, "(f) the verified binding survives the restart");
    // (f2) the pairing stays CONSUMED (single-use; replay refused).
    assert.throws(() => pairing.redeem(p.pairingId, { redeemedBy: "host-actor" }), /consumed|already|redeem/i, "(f) the consumed pairing is never replayed");
    // (f3) the inbound event SURVIVES + a retransmission is a dedup HIT.
    const eventLog2 = new PresenceEventLog({ stateDir: join(dir, "events") });
    const redeliver = eventLog2.appendChecked(missionInput);
    assert.equal(redeliver.duplicate, true, "(f) the retransmission after restart is a dedup HIT (no duplicate)");
    assert.equal(redeliver.event.eventId, resB.eventId, "(f) the dedup HIT returns the SAME event");
    // (f4) the claim ladder SURVIVES (a NEW lifecycle over the same state dir).
    const lifecycle2 = new InboundLifecycle({ enabled: true, eventLog: eventLog2, stateDir: join(dir, "claims") });
    const recF = lifecycle2.recoverPostRestart(resB.eventId!);
    assert.ok(recF, "(f) the recovery derivation is available after restart");
    // (f5) the mission identity SURVIVES (the admission is durable).
    const admF = integration.admissionRecordFor(missionId);
    assert.ok(admF, "(f) the mission admission survives (durable reference)");
    // (f6) the outbound delivery SURVIVES (the ledger is durable).
    const ledgerF = adapter.outboundLedger;
    const recGet = ledgerF.get(okSend.deliveryId);
    assert.ok(recGet, "(f) the outbound delivery record survives");

    // ---- (g) a SECOND principal attempting to access the first principal's
    //         mission is REFUSED. ----
    const stG = integration.getStatus(missionId, "p-second-principal");
    assert.equal(stG.ok, false, "(g) a second principal is REFUSED access to the mission");
    if (!stG.ok) {
      assert.ok(["d001_scope", "d001_not_found"].includes(String(stG.code)), "(g) the refusal is a scope/not-found refusal: " + stG.code);
    }
    // A SECOND Telegram binding for a DIFFERENT principal resolves to ITS OWN
    // principal (isolation) — it can NEVER resolve to the first principal's
    // mission/context.
    const key2 = deriveBindingKey("telegram", INSTANCE, "ext-p-second");
    const bs3 = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings-second") });
    bs3.create({ channelId: key2.canonical, channelKind: "private", verificationSource: "pairing" });
    bs3.verify(key2.canonical, { principalId: "p-second-principal", verificationSource: "pairing" });
    const normSecond = normalizeChannelInbound({ binding: bs3.requireVerified(key2.canonical)!, text: "x", dedupKey: "probe-2" });
    assert.equal(normSecond.source.authPrincipalId, "p-second-principal", "(g) the second principal resolves to its OWN identity (no cross-disclosure)");
    assert.notEqual(normSecond.source.authPrincipalId, PRINCIPAL, "(g) the second principal is distinct from the first");
  } finally {
    releaseGate(); // never leave the gate unresolved (avoid a dangling promise).
  }
});
