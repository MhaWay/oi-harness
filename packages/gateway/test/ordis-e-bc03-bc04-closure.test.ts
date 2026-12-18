// SPEC-E001 Tranche E — E-BC03 / E-BC04 CLOSURE TESTS (the
// execution-boundary pair): the INESCAPABLE durable dispatch + the
// CURRENT authority and recovery.
//
// WHAT THIS FILE PROVES (targeted counterexamples for the required
// refusals):
//   1. E-BC03 — the adapter gate is INESCAPABLE at the transport
//      boundary: a concurrent SECOND dispatch of the SAME delivery
//      refuses (the in-flight claim is enforced at the boundary);
//      adapter.send() RIDES the gate (the audited dispatch_gated event
//      carries the consumed delivery identity; ONE transport send).
//   1b. E-BC03-R — the EXACT claim consumption at the transport
//      boundary: the transport carries EXCLUSIVELY the
//      ledger-AUTHORIZED destination + content (a caller-supplied
//      mismatch => ZERO HTTP); the exclusivity spans the post-HTTP
//      receipt-persistence window (a SECOND dispatch AFTER the HTTP
//      acceptance but BEFORE the durable receipt refuses); the OUTBOUND
//      ADMISSION gate refuses a NEW dispatch AFTER stop() closed the
//      admission (already-admitted operations COMPLETE through drain).
//   2. E-BC04 — dispatchReservedResponse verifies the AUTHORITATIVE
//      ledger claim BEFORE the HTTP: a forged record (deliveryId NOT in
//      the ledger), a stale record (the claim already settled) and a
//      record NOT correlated to the ORIGINAL event all REFUSE with ZERO
//      transport send.
//   3. E-BC03 — the terminal MISSION notification REQUIRES the shared
//      ledger's EXCLUSIVE dispatch claim: unwired ledger => REFUSE
//      (fail closed); TWO OVERLAPPING invocations => EXACTLY ONE passes
//      (the second refuses on the LIVE claim), EXACTLY ONE gated call,
//      the claim is RESOLVED by the ledger dispatch (never dangles).
//   4. E-BC04/E-CE03 — a channel binding revoked WHILE the governed
//      turn waits (the serialization / interactive-slot waits) REFUSES
//      BEFORE cognitive acquisition: the provider NEVER sees the
//      waiting message; the durable claim stays turn_started (explicit
//      uncertainty; NO blind replay); the in-flight turn is unaffected.
//   5. E-BC04 — the drain NEVER overwrites the ORIGINAL turn's result:
//      chat.send returns the ORIGINAL answer; the queued delivery is
//      drained SEPARATELY (both reach the provider).
//   6. E001_DURABLE_SETTLEMENT_CLOSURE — the THREE FINAL
//      counterexamples: CE-FINAL-01 the cancellation outbound kind is
//      CONSERVATIVELY REFUSED (ZERO HTTP; the mission_notification kind
//      through the authorized subscription stays AUTHORIZED);
//      CE-FINAL-02 the quiescence NEVER reports quiescent while a
//      settlement is PENDING; CE-FINAL-03 a FAILED settlement write is
//      NEVER a settlement (rollback; the ownership is CONSERVED).
//
// LOUD DISCLOSURE: the provider HTTP double + the ControlledTelegramTransport
// are transport-level doubles ONLY (NOT real-platform validation; no real
// credentials exist in this environment; production_cutover: BLOCKED;
// development_only_opt_in REQUIRED). The component rigs (sections 1-3)
// use the REAL stores + REAL ledger + REAL lifecycle; the ONLY doubles are
// NAMED below. Every wait is BOUNDED (the file never hangs). NO conditional
// skips. Node --experimental-strip-types discipline: NO enums, NO
// namespaces, NO constructor parameter properties. TEST FILE ONLY.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { Gateway } from "../src/gateway.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";
import { ControlledTelegramTransport } from "../src/plugins/telegram/telegram-transport.ts";
import { TelegramChannelAdapter } from "../src/plugins/telegram/index.ts";
import type { TelegramAdapterOptions } from "../src/plugins/telegram/index.ts";
import { ChannelIdentityBindingStore, normalizeChannelInbound } from "../src/ordis-channels.ts";
import { PresenceEventLog, SessionsStore, GrantsStore } from "@o-harness/core";
import { PairingStore, deriveBindingKey } from "../src/ordis-pairing.ts";
import { InboundLifecycle } from "../src/ordis-inbound-lifecycle.ts";
import { OutboundCorrelationLedger } from "../src/ordis-outbound.ts";
import { PresenceGateway } from "../src/presence-gateway.ts";
import { OrdisIntegration, buildMissionAuthoritativeSources } from "../src/ordis-integration.ts";

// ============================================================================
// Constants (fabricated — NOT real credentials)
// ============================================================================

const TOKEN = "TEST-BOT-CREDENTIAL-e-bc03"; // fabricated, NOT a real credential
const INSTANCE = "e-bc03-instance";
const PRINCIPAL = "admin";
const CONVERSATION = "chat-1";
const DEST = "telegram:" + INSTANCE + ":" + CONVERSATION;
const PORT_CE03 = 19801; // the E-CE03 revocation-while-waiting rig
const PORT_DRAIN = 19802; // the drain-preservation rig

const tmps: string[] = [];
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });
function tmpDir(tag: string): string {
  const d = mkdtempSync(join(tmpdir(), "oi-e-bc03-" + tag + "-"));
  tmps.push(d);
  return d;
}
function sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }

/** Bounded wait (the file MUST NOT hang): poll until fn() yields a non-null
 *  value passing pred; then throw with a loud label. */
async function boundedWait<T>(fn: () => T | null, pred: (v: T) => boolean, timeoutMs: number, label: string): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v !== null && v !== undefined && pred(v)) return v;
    if (Date.now() - t0 >= timeoutMs) throw new Error("boundedWait timeout (" + timeoutMs + "ms): " + label);
    await sleep(25);
  }
}

/** The authenticated HTTP RPC helper (the REAL authenticated surface; the
 *  SAME pattern the existing central witnesses use). */
async function rpc(port: number, method: string, params: Record<string, unknown> = {}): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  const headers: Record<string, string> = { "content-type": "application/json", connection: "close", authorization: "Bearer bc04-token" };
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch("http://127.0.0.1:" + port + "/rpc", { method: "POST", headers, body: JSON.stringify({ method, params }) });
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: unknown; error?: string };
      return { ok: Boolean(body && body.ok), result: body ? body.result : undefined, error: body ? body.error : undefined };
    } catch (err) {
      lastErr = err;
      const code = (err as { cause?: { code?: string } })?.cause?.code ?? (err as { code?: string })?.code ?? "";
      if (code !== "ECONNRESET" && code !== "ECONNREFUSED" && code !== "EPIPE") throw err;
      await sleep(100);
    }
  }
  throw lastErr;
}

// ============================================================================
// Section 1 — E-BC03: the adapter gate is EXCLUSIVE at the transport
// boundary (component rig: REAL adapter + REAL binding store + REAL
// ledger; the ONLY double is the NAMED hanging transport).
// ============================================================================

function adapterRig(transport?: TelegramAdapterOptions["transport"], ledger?: OutboundCorrelationLedger) {
  const dir = tmpDir("adapter-");
  const bindingStore = new ChannelIdentityBindingStore({ stateDir: join(dir, "bindings") });
  const channelId = deriveBindingKey("telegram", INSTANCE, "ext-sender-1").canonical;
  bindingStore.create({ channelId, channelKind: "private", verificationSource: "pairing" });
  bindingStore.verify(channelId, { principalId: "principal-a", verificationSource: "pairing" });
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  const audits: Array<{ event: string; detail: Record<string, unknown> }> = [];
  const controlled = transport ? undefined : new ControlledTelegramTransport({ transportId: "e-bc03-controlled" });
  const adapter = new TelegramChannelAdapter({
    developmentOnly: true,
    stateDir: join(dir, "adapter"),
    botToken: TOKEN,
    transport: transport ?? controlled,
    bindingStore,
    eventLog,
    adapterInstanceId: INSTANCE,
    capabilitiesAllowlist: ["receive.inbound", "send.outbound", "health.observe"],
    audit: (event, detail) => audits.push({ event, detail: (detail ?? {}) as Record<string, unknown> }),
    // E001_DURABLE_SETTLEMENT_CLOSURE: the CE-FINAL rig may inject the
    // ledger wired over the AUTHORITATIVE sources (the cancellation-kind
    // refusal rides the SAME ledger primitive).
    ...(ledger ? { outboundLedger: ledger } : {}),
  });
  adapter.registerConversation({ conversationId: CONVERSATION, channelId, kind: "private" });
  return { dir, adapter, bindingStore, eventLog, audits, controlled };
}

test("E-BC03: the gate is EXCLUSIVE at the transport boundary — a concurrent SECOND dispatch of the SAME delivery refuses; the in-flight dispatch is tracked (quiescence)", async () => {
  // DISCLOSED test double: the hanging transport (sendMessage NEVER
  // resolves until released) — the transport boundary ONLY.
  const sends: Array<{ destination: string; text: string }> = [];
  let releaseSend: (() => void) | null = null;
  const hanging = {
    platform: "telegram" as const,
    getUpdates: async () => [] as { updateId: number }[],
    sendMessage: (input: { destination: string; text: string }) => {
      sends.push({ destination: input.destination, text: input.text });
      return new Promise<{ accepted: boolean; transportRef: string; acceptedAt: number }>((resolve) => {
        releaseSend = () => resolve({ accepted: true, transportRef: "stub-ref", acceptedAt: Date.now() });
      });
    },
  };
  const r = adapterRig(hanging as unknown as TelegramAdapterOptions["transport"]);
  const claim = r.adapter.outboundLedger.reserve({ kind: "conversational_reply", authorizedDestination: DEST, content: "one", inboundEventId: "evt-conc-1" });
  // The FIRST dispatch is in-flight (the transport send hangs).
  const p1 = r.adapter.dispatchThroughGate({ conversationId: CONVERSATION, text: "one", deliveryId: claim.deliveryId });
  await sleep(30);
  // The CONCURRENT SECOND dispatch of the SAME delivery REFUSES (the
  // boundary exclusivity — NO second transport send).
  await assert.rejects(
    () => r.adapter.dispatchThroughGate({ conversationId: CONVERSATION, text: "one", deliveryId: claim.deliveryId }),
    /IN-FLIGHT|exclusive/i,
  );
  assert.equal(sends.length, 1, "the concurrent second dispatch performed NO transport send");
  // The in-flight dispatch is tracked (quiescence FAILS CLOSED while it
  // runs) and resolves in finally.
  const q1 = await r.adapter.quiesce(40);
  assert.equal(q1.quiescent, false, "an in-flight gated dispatch blocks quiescence");
  assert.ok(q1.outboundInFlight >= 1, "the outbound dispatch is counted");
  releaseSend!();
  const acc = await p1;
  assert.equal(acc.accepted, true, "the first dispatch completes after the release");
  // E-BC03-R2: the HTTP completion is NOT the durable settlement — while
  // the receipt is STILL PENDING the quiescence is NOT achieved (the
  // pending-settlement marker is tracked); the ownership ends ONLY at
  // the durable settlement.
  const qPending = await r.adapter.quiesce(40);
  assert.equal(qPending.quiescent, false, "a delivery awaiting its durable settlement blocks quiescence (E-BC03-R2)");
  assert.equal(qPending.pendingSettlement, 1, "the pending-settlement marker is tracked");
  const settled = r.adapter.outboundLedger.dispatch(claim.deliveryId, { kind: "test-acceptance", ref: String(acc.transportRef), acceptedAt: acc.acceptedAt ?? Date.now() });
  assert.equal(settled.state, "sent", "the receipt persists durably (the ledger record leaves delivery_reserved)");
  const q2 = await r.adapter.quiesce(500);
  assert.equal(q2.quiescent, true, "after the dispatch settles durably, quiescence holds");
  assert.equal(q2.outboundInFlight, 0, "the counter is resolved in finally");
  assert.equal(q2.pendingSettlement, 0, "the pending-settlement marker is reconciled at the durable settlement");
});

test("E-BC03: adapter.send() RIDES the gate — the delivery identity is consumed at the boundary (the audited dispatch_gated carries it; EXACTLY ONE transport send)", async () => {
  const r = adapterRig();
  assert.ok(r.controlled, "the controlled transport double is present");
  const rec = await r.adapter.send({ kind: "conversational_reply", conversationId: CONVERSATION, text: "reply", inboundEventId: "evt-send-1" });
  assert.equal(rec.state, "sent", "the ledger record reaches the platform-acceptance state");
  assert.equal(r.controlled.sends().length, 1, "EXACTLY ONE transport send");
  assert.equal(r.controlled.sends()[0].destination, CONVERSATION, "the send rides the runtime-resolved destination");
  assert.ok(
    r.audits.some((a) => a.event === "telegram.outbound.dispatch_gated" && a.detail.deliveryId === rec.deliveryId),
    "the gate audit carries the CONSUMED delivery identity (the boundary is the gate — send() NEVER calls the transport directly)",
  );
  assert.ok(r.audits.some((a) => a.event === "telegram.outbound.sent"), "the ledger dispatch evidence stays 'sent' (E-CF04: NOT a user read)");
});

// ============================================================================
// Section 1b — E-BC03-R: the EXACT claim consumption at the transport
// boundary — the FOUR targeted counterexamples:
//   CE-1/CE-2: the transport sends EXCLUSIVELY the ledger-AUTHORIZED
//      destination + content — a caller-supplied mismatch REFUSES with
//      ZERO HTTP (the claim is the authority).
//   CE-3: a SECOND dispatch AFTER the HTTP acceptance but BEFORE the
//      durable receipt REFUSES — the exclusivity spans the post-HTTP
//      receipt-persistence window (the marker is held until the DURABLE
//      settlement, NOT the HTTP completion).
//   CE-4: a NEW dispatch request AFTER the outbound admission is CLOSED
//      (stop initiated) REFUSES; the operations ALREADY admitted
//      COMPLETE through the drain (the existing drain logic is
//      preserved).
// ============================================================================

test("E-BC03-R CE-1/CE-2: the transport carries EXCLUSIVELY the ledger-AUTHORIZED destination + content — a caller-supplied mismatch REFUSES with ZERO HTTP", async () => {
  const sends: Array<{ destination: string; text: string }> = [];
  // DISCLOSED test double: the recording transport (immediate acceptance).
  const recording = {
    platform: "telegram" as const,
    getUpdates: async () => [] as { updateId: number }[],
    sendMessage: (input: { destination: string; text: string }) => {
      sends.push({ destination: input.destination, text: input.text });
      return Promise.resolve({ accepted: true, transportRef: "rec-ref", acceptedAt: Date.now() });
    },
  };
  const r = adapterRig(recording as unknown as TelegramAdapterOptions["transport"]);
  // Register a SECOND legal conversation on the SAME verified channel —
  // so the checks below DISCRIMINATE the CLAIM mismatch from the
  // registry refusal (chat-2 IS a legal destination; the CLAIM does not
  // authorize it).
  const channelId = deriveBindingKey("telegram", INSTANCE, "ext-sender-1").canonical;
  r.adapter.registerConversation({ conversationId: "chat-2", channelId, kind: "private" });
  // CE-1: a VALID claim authorizes DEST (chat-1); a DIFFERENT
  //       (registered) destination REFUSES BEFORE the transport.
  const claim1 = r.adapter.outboundLedger.reserve({ kind: "conversational_reply", authorizedDestination: DEST, content: "one", inboundEventId: "evt-bc03r-ce1" });
  await assert.rejects(
    () => r.adapter.dispatchThroughGate({ conversationId: "chat-2", text: "one", deliveryId: claim1.deliveryId }),
    /ledger-AUTHORIZED destination/i,
  );
  assert.equal(sends.length, 0, "CE-1: the mismatched destination performed ZERO transport send");
  // CE-2: the SAME claim authorizes the content "one"; DIFFERENT
  //       content REFUSES BEFORE the transport.
  await assert.rejects(
    () => r.adapter.dispatchThroughGate({ conversationId: CONVERSATION, text: "TAMPERED-CONTENT", deliveryId: claim1.deliveryId }),
    /ledger-AUTHORIZED content/i,
  );
  assert.equal(sends.length, 0, "CE-2: the mismatched content performed ZERO transport send");
  // The MATCHING claim still rides the gate (the refusal is the
  // MISMATCH, NOT the gate itself) — and the transport carries the
  // ledger-authorized values.
  const acc = await r.adapter.dispatchThroughGate({ conversationId: CONVERSATION, text: "one", deliveryId: claim1.deliveryId });
  assert.equal(acc.accepted, true, "the ledger-authorized dispatch passes the gate");
  assert.equal(sends.length, 1, "EXACTLY ONE transport send (the matching claim)");
  assert.equal(sends[0].destination, CONVERSATION, "the transport carries the ledger-AUTHORIZED destination");
  assert.equal(sends[0].text, "one", "the transport carries the ledger-AUTHORIZED content");
});

test("E-BC03-R CE-3: a SECOND dispatch AFTER the HTTP acceptance but BEFORE the durable receipt REFUSES — the exclusivity spans the post-HTTP receipt-persistence window", async () => {
  const sends: Array<{ destination: string; text: string }> = [];
  // DISCLOSED test double: the recording transport (immediate acceptance).
  const instant = {
    platform: "telegram" as const,
    getUpdates: async () => [] as { updateId: number }[],
    sendMessage: (input: { destination: string; text: string }) => {
      sends.push({ destination: input.destination, text: input.text });
      return Promise.resolve({ accepted: true, transportRef: "ce3-ref", acceptedAt: Date.now() });
    },
  };
  const r = adapterRig(instant as unknown as TelegramAdapterOptions["transport"]);
  const claim = r.adapter.outboundLedger.reserve({ kind: "conversational_reply", authorizedDestination: DEST, content: "three", inboundEventId: "evt-bc03r-ce3" });
  // The FIRST dispatch: the HTTP is ACCEPTED — the receipt is NOT yet
  // persisted (the ledger record is STILL delivery_reserved).
  const acc1 = await r.adapter.dispatchThroughGate({ conversationId: CONVERSATION, text: "three", deliveryId: claim.deliveryId });
  assert.equal(acc1.accepted, true, "the first dispatch is accepted");
  assert.equal(sends.length, 1, "EXACTLY ONE transport send so far");
  // THE SECOND DISPATCH of the SAME reservation — AFTER the HTTP
  // acceptance, BEFORE the durable receipt: REFUSED (the exclusivity
  // marker is held until the DURABLE settlement — the HTTP completion
  // is NOT it; the reservation is consumed EXACTLY ONCE across the
  // ENTIRE operational window).
  await assert.rejects(
    () => r.adapter.dispatchThroughGate({ conversationId: CONVERSATION, text: "three", deliveryId: claim.deliveryId }),
    /IN-FLIGHT|exclusive/i,
  );
  assert.equal(sends.length, 1, "CE-3: the post-HTTP window performed NO second transport send");
  // The DURABLE receipt: the ledger record LEAVES delivery_reserved.
  r.adapter.outboundLedger.dispatch(claim.deliveryId, { kind: "test-acceptance", ref: "ce3-ref", acceptedAt: Date.now() });
  // AFTER the durable settlement a re-dispatch is STILL refused (the
  // claim is resolved — NO blind resend) and performs ZERO HTTP.
  await assert.rejects(
    () => r.adapter.dispatchThroughGate({ conversationId: CONVERSATION, text: "three", deliveryId: claim.deliveryId }),
    /ACTIVE exclusive dispatch claim/i,
  );
  assert.equal(sends.length, 1, "the settled delivery performed NO further transport send");
});

test("E-BC03-R CE-4: a NEW dispatch request AFTER the outbound admission is CLOSED REFUSES — the operations ALREADY admitted COMPLETE during the drain", async () => {
  const sends: Array<{ destination: string; text: string }> = [];
  // DISCLOSED test double: the hanging transport (sendMessage NEVER
  // resolves until released) — the transport boundary ONLY.
  let releaseSend: (() => void) | null = null;
  const hanging = {
    platform: "telegram" as const,
    getUpdates: async () => [] as { updateId: number }[],
    sendMessage: (input: { destination: string; text: string }) => {
      sends.push({ destination: input.destination, text: input.text });
      return new Promise<{ accepted: boolean; transportRef: string; acceptedAt: number }>((resolve) => {
        releaseSend = () => resolve({ accepted: true, transportRef: "ce4-ref", acceptedAt: Date.now() });
      });
    },
  };
  const r = adapterRig(hanging as unknown as TelegramAdapterOptions["transport"]);
  const claim = r.adapter.outboundLedger.reserve({ kind: "conversational_reply", authorizedDestination: DEST, content: "four", inboundEventId: "evt-bc03r-ce4" });
  // The ADMITTED operation: in-flight (the HTTP pending) BEFORE the stop.
  const admitted = r.adapter.dispatchThroughGate({ conversationId: CONVERSATION, text: "four", deliveryId: claim.deliveryId });
  await sleep(30);
  assert.equal(sends.length, 1, "the admitted dispatch reached the transport");
  // The adapter STOPS — the EXISTING lifecycle primitive CLOSES the
  // outbound admission.
  r.adapter.stop();
  // A NEW dispatch request AFTER the admission CLOSED REFUSES (fail
  // closed — a DIFFERENT, freshly claimed delivery: the refusal is the
  // ADMISSION, NOT the claim state).
  const claim2 = r.adapter.outboundLedger.reserve({ kind: "conversational_reply", authorizedDestination: DEST, content: "four-b", inboundEventId: "evt-bc03r-ce4-b" });
  await assert.rejects(
    () => r.adapter.dispatchThroughGate({ conversationId: CONVERSATION, text: "four-b", deliveryId: claim2.deliveryId }),
    /OUTBOUND ADMISSION is CLOSED/i,
  );
  assert.equal(sends.length, 1, "CE-4: the refused post-stop dispatch performed NO transport send");
  // The ALREADY-ADMITTED operation COMPLETES during the drain (the stop
  // NEVER aborts it): the HTTP resolves, the gate returns the
  // acceptance, and its receipt persists durably.
  releaseSend!();
  const acc = await admitted;
  assert.equal(acc.accepted, true, "the admitted operation completed through the drain");
  const settled = r.adapter.outboundLedger.dispatch(claim.deliveryId, { kind: "test-acceptance", ref: String(acc.transportRef), acceptedAt: acc.acceptedAt ?? Date.now() });
  assert.equal(settled.state, "sent", "the admitted operation's receipt persisted durably");
  // The drain completes: quiescence holds (the EXISTING drain logic).
  const q = await r.adapter.quiesce(500);
  assert.equal(q.quiescent, true, "the drain completes after the admitted operation settled");
});

// ============================================================================
// Section 1c — E001_DURABLE_SETTLEMENT_CLOSURE: the THREE FINAL
// counterexamples (CE-FINAL-01/02/03) — the cancellation outbound kind
// is CONSERVATIVELY REFUSED (ZERO HTTP); the quiescence NEVER reports
// quiescent while a settlement is PENDING; a FAILED settlement write is
// NEVER a settlement (rollback; the ownership is CONSERVED).
// ============================================================================

test("CE-FINAL-01: the cancellation outbound kind is CONSERVATIVELY REFUSED — ZERO HTTP (the specific-destination authorization is NOT provable; the mission_notification kind through the authorized subscription stays AUTHORIZED)", async () => {
  const sends: Array<{ destination: string; text: string }> = [];
  // DISCLOSED test double: the recording transport (immediate acceptance).
  const recording = {
    platform: "telegram" as const,
    getUpdates: async () => [] as { updateId: number }[],
    sendMessage: (input: { destination: string; text: string }) => {
      sends.push({ destination: input.destination, text: input.text });
      return Promise.resolve({ accepted: true, transportRef: "cef1-ref", acceptedAt: Date.now() });
    },
  };
  // The CONFIRMED cancellation record double (the REAL record shape):
  // even a CONFIRMED record does NOT authorize the outbound kind (the
  // verifier NEVER consults the record for authorization).
  const CONFIRMED_RECORD = {
    admissionId: "adm-ce-final-1",
    missionId: "e-bc03-mission-cef1",
    principalId: PRINCIPAL,
    requestedAt: 1,
    requestedBy: PRINCIPAL,
    confirmedAt: 2,
    confirmedBy: PRINCIPAL,
    evidenceRefs: ["journal:e-bc03-mission-cef1"],
  };
  const missionSources = buildMissionAuthoritativeSources({
    subscriptions: {
      get: () => ({ state: "active", scope: { missionId: "e-bc03-mission-cef1" }, principalId: PRINCIPAL }),
      destinationFor: () => ({ destinationRef: DEST, principalId: PRINCIPAL }),
    },
    presence: { missionFoldProbe: () => ({ kind: "known", status: "CLOSED" }) },
    delegation: {
      admissionForMission: () => undefined,
      cancellationRecord: () => ({ ...CONFIRMED_RECORD }),
    },
    agentBindings: { getBinding: () => undefined },
  } as never);
  // The DIRECT verifier: EVERY input REFUSES (the KIND refusal —
  // E-BC02-R2; mirroring the supervision_result conservative refusal).
  assert.equal(missionSources.verifyAuthorizedCancellation!("adm-ce-final-1", "cancelled"), false, "WITHOUT a destination the KIND refuses (E-BC02-R2)");
  assert.equal(missionSources.verifyAuthorizedCancellation!("adm-ce-final-1", "cancelled", DEST, PRINCIPAL), false, "the SAME-principal + destination correlation does NOT authorize the SPECIFIC request (a principal may own TWO verified destinations — E-BC02-R2)");
  // The REAL ledger over the mission sources: the cancellation REFUSES.
  const dir = tmpDir("ce-final-1-");
  const ledger = new OutboundCorrelationLedger({ stateDir: join(dir, "outbound"), authoritativeSources: { eventLog: { get: () => null }, principalForDestination: () => PRINCIPAL, ...missionSources } });
  assert.throws(
    () => ledger.reserve({ kind: "cancellation", authorizedDestination: DEST, content: "ce-final-1 cancellation", authorizedRequestId: "adm-ce-final-1", effectiveOutcome: "cancelled" }),
    /could NOT be verified|REFUSED|refus/i,
    "the cancellation REFUSES even WITH a CONFIRMED record + the correlated destination (the KIND refusal — E-BC02-R2)",
  );
  // PRESERVED control: the mission_notification kind over the SAME
  // sources stays AUTHORIZED (the terminal notification through the
  // authorized subscription is UNAFFECTED).
  const notif = ledger.reserve({ kind: "mission_notification", authorizedDestination: DEST, content: "ce-final-1 notification", subscriptionId: "sub-cef1", missionId: "e-bc03-mission-cef1", authoritativeEventId: "journal-outcome:e-bc03-mission-cef1:CLOSED" });
  assert.equal(notif.kind, "mission_notification", "the mission_notification kind stays AUTHORIZED (the refusal is SPECIFIC to the cancellation kind)");
  assert.equal(notif.state, "delivery_reserved", "the authorized notification carries the exclusive dispatch claim");
  // ZERO HTTP through the adapter: the cancellation send REFUSES at the
  // reserve (the transport is NEVER reached).
  const r = adapterRig(recording as unknown as TelegramAdapterOptions["transport"], ledger);
  await assert.rejects(
    () => r.adapter.send({ kind: "cancellation", conversationId: CONVERSATION, text: "ce-final-1 cancellation", authorizedRequestId: "adm-ce-final-1", effectiveOutcome: "cancelled" }),
    /could NOT be verified|REFUSED|refus/i,
    "the adapter send REFUSES the cancellation kind at the reserve (fail closed)",
  );
  assert.equal(sends.length, 0, "CE-FINAL-01: the cancellation outbound performed ZERO transport send");
});

test("CE-FINAL-02: HTTP completed + settlement STILL PENDING + quiescence requested => NOT QUIESCENT (the pending-settlement marker is tracked — the existing CE-4 persists the receipt BEFORE quiesce() and does NOT discriminate this case)", async () => {
  const sends: Array<{ destination: string; text: string }> = [];
  // DISCLOSED test double: the recording transport (immediate acceptance).
  const instant = {
    platform: "telegram" as const,
    getUpdates: async () => [] as { updateId: number }[],
    sendMessage: (input: { destination: string; text: string }) => {
      sends.push({ destination: input.destination, text: input.text });
      return Promise.resolve({ accepted: true, transportRef: "cef2-ref", acceptedAt: Date.now() });
    },
  };
  const r = adapterRig(instant as unknown as TelegramAdapterOptions["transport"]);
  const claim = r.adapter.outboundLedger.reserve({ kind: "conversational_reply", authorizedDestination: DEST, content: "ce-final-2", inboundEventId: "evt-ce-final-2" });
  // The HTTP is ACCEPTED — the receipt is NOT yet persisted (the ledger
  // record is STILL delivery_reserved: the settlement is PENDING).
  const acc = await r.adapter.dispatchThroughGate({ conversationId: CONVERSATION, text: "ce-final-2", deliveryId: claim.deliveryId });
  assert.equal(acc.accepted, true, "the HTTP is ACCEPTED");
  assert.equal(sends.length, 1, "EXACTLY ONE transport send");
  assert.equal(r.adapter.outboundLedger.get(claim.deliveryId)?.state, "delivery_reserved", "the settlement is STILL PENDING (the record NEVER left delivery_reserved)");
  // THE DISCRIMINATION: quiescence requested WHILE the receipt is
  // pending => NOT QUIESCENT (the wait condition considers the
  // pending-settlement marker; the outbound counter alone is NOT
  // sufficient — the counter resolves at the HTTP completion, the
  // ownership ends ONLY at the durable settlement).
  const q = await r.adapter.quiesce(60);
  assert.equal(q.quiescent, false, "CE-FINAL-02: NOT QUIESCENT while the settlement is pending");
  assert.equal(q.pendingSettlement, 1, "the pending-settlement marker IS tracked");
  assert.equal(q.outboundInFlight, 0, "the HTTP counter is resolved (the pending marker is the REMAINING ownership)");
  // The DURABLE settlement RELEASES the ownership: the quiescence holds.
  const settled = r.adapter.outboundLedger.dispatch(claim.deliveryId, { kind: "test-acceptance", ref: String(acc.transportRef), acceptedAt: acc.acceptedAt ?? Date.now() });
  assert.equal(settled.state, "sent", "the receipt persists durably");
  const q2 = await r.adapter.quiesce(200);
  assert.equal(q2.quiescent, true, "after the durable settlement the quiescence holds");
  assert.equal(q2.pendingSettlement, 0, "the marker is reconciled at the durable settlement");
});

test("CE-FINAL-03: settlement persistence FAILURE => NO false settlement, NO re-dispatch, ownership CONSERVED (the failed write is NOT a settlement — the in-memory state is ROLLED BACK; the claim is KEPT)", async () => {
  const sends: Array<{ destination: string; text: string }> = [];
  // DISCLOSED test double: the recording transport (immediate acceptance).
  const instant = {
    platform: "telegram" as const,
    getUpdates: async () => [] as { updateId: number }[],
    sendMessage: (input: { destination: string; text: string }) => {
      sends.push({ destination: input.destination, text: input.text });
      return Promise.resolve({ accepted: true, transportRef: "cef3-ref", acceptedAt: Date.now() });
    },
  };
  const r = adapterRig(instant as unknown as TelegramAdapterOptions["transport"]);
  const claim = r.adapter.outboundLedger.reserve({ kind: "conversational_reply", authorizedDestination: DEST, content: "ce-final-3", inboundEventId: "evt-ce-final-3" });
  const acc = await r.adapter.dispatchThroughGate({ conversationId: CONVERSATION, text: "ce-final-3", deliveryId: claim.deliveryId });
  assert.equal(acc.accepted, true, "the HTTP is ACCEPTED");
  assert.equal(sends.length, 1, "EXACTLY ONE transport send");
  // THE PERSISTENCE FAILURE: the ledger's state directory is REMOVED —
  // the settlement write CANNOT land (the write FAILS).
  rmSync(join(r.dir, "adapter", "outbound"), { recursive: true, force: true });
  // The settlement write FAILS — the failure PROPAGATES (it is NEVER
  // smoothed into a settlement).
  assert.throws(
    () => r.adapter.outboundLedger.dispatch(claim.deliveryId, { kind: "test-acceptance", ref: String(acc.transportRef), acceptedAt: acc.acceptedAt ?? Date.now() }),
    /settlement write FAILED|NOT durably settled|ROLLED BACK/i,
    "the failed persistence PROPAGATES (it is NEVER treated as settled)",
  );
  // NO false settlement: the record is ROLLED BACK (delivery_reserved +
  // the LIVE claim + NO transport evidence).
  const rec = r.adapter.outboundLedger.get(claim.deliveryId);
  assert.ok(rec, "the delivery record is STILL reachable (the rollback NEVER drops it)");
  assert.equal(rec.state, "delivery_reserved", "CE-FINAL-03: NO false settlement (the record NEVER leaves delivery_reserved on an unwritten state)");
  assert.ok(rec.dispatchClaim, "the exclusive dispatch claim is KEPT (premature_ownership_release FORBIDDEN)");
  assert.equal(rec.transportEvidence, undefined, "the transport evidence is NOT settled on an unwritten state");
  // NO re-dispatch: the gate REFUSES (the marker + the claim) and the
  // re-reserve REFUSES (the LIVE claim) — ZERO further HTTP.
  await assert.rejects(
    () => r.adapter.dispatchThroughGate({ conversationId: CONVERSATION, text: "ce-final-3", deliveryId: claim.deliveryId }),
    /IN-FLIGHT|exclusive/i,
    "the gate REFUSES a re-dispatch of the rolled-back delivery",
  );
  assert.throws(
    () => r.adapter.outboundLedger.reserve({ kind: "conversational_reply", authorizedDestination: DEST, content: "ce-final-3", inboundEventId: "evt-ce-final-3" }),
    /LIVE exclusive dispatch claim|REFUSED|refus/i,
    "the re-reserve REFUSES (the claim is STILL LIVE — NO blind resend)",
  );
  assert.equal(sends.length, 1, "CE-FINAL-03: the failed settlement performed NO re-dispatch");
  // Ownership CONSERVED: the quiescence is NOT achieved (the marker is
  // held until a DURABLE settlement or the explicit uncertainty — the
  // timeout keeps the ownership, fail closed).
  const q = await r.adapter.quiesce(60);
  assert.equal(q.quiescent, false, "CE-FINAL-03: the ownership is CONSERVED (quiescence NOT achieved on an unverifiable settlement)");
  assert.equal(q.pendingSettlement, 1, "the pending-settlement marker is HELD");
});

// ============================================================================
// Section 2 — E-BC04: dispatchReservedResponse verifies the AUTHORITATIVE
// ledger claim BEFORE the HTTP (component rig: REAL lifecycle + REAL
// ledger + REAL event log; the ONLY double is the NAMED transport stub).
// ============================================================================

function lifecycleRig() {
  const dir = tmpDir("dsr-");
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "events") });
  const ledger = new OutboundCorrelationLedger({ stateDir: join(dir, "outbound") });
  const calls: Array<{ destination: string; text: string; deliveryId: string }> = [];
  // DISCLOSED test double: the recording transport stub.
  const notificationTransport = {
    sendMessage: async (input: { destination: string; text: string; deliveryId: string }) => {
      calls.push({ destination: input.destination, text: input.text, deliveryId: input.deliveryId });
      return { accepted: true, transportRef: "stub-ref", acceptedAt: Date.now() };
    },
  };
  const lifecycle = new InboundLifecycle({
    enabled: true,
    eventLog,
    stateDir: join(dir, "claims"),
    outboundLedger: ledger,
    destinationPrincipalFor: (d: string) => (d === DEST ? "principal-a" : null),
    notificationTransport,
  });
  const persistEvent = (dedupKey: string) => eventLog.append(normalizeChannelInbound({
    binding: { channelId: "c-bc04", channelKind: "private", state: "verified", principalId: "principal-a" } as never,
    text: "hi",
    dedupKey,
  }));
  return { dir, eventLog, ledger, calls, lifecycle, persistEvent };
}

test("E-BC04: dispatchReservedResponse verifies the AUTHORITATIVE ledger claim BEFORE the HTTP — forged / stale / unrelated records REFUSE with ZERO transport send", async () => {
  const rig = lifecycleRig();
  const ev = rig.persistEvent("dsr-1");
  const eid = ev.eventId;
  rig.lifecycle.reserveProcessing(eid, "principal-a");
  const record = rig.lifecycle.reserveResponseContent(eid, { authorizedDestination: DEST, content: "reply-A" });
  assert.equal(record.state, "delivery_reserved", "the reserve carries the ACTIVE exclusive dispatch claim");
  // (a) the REAL record passes the verification and rides the transport
  //     WITH the durable delivery identity.
  const gen = await rig.lifecycle.dispatchReservedResponse(eid, record);
  assert.equal(gen.record.state, "sent", "the real record dispatches to the platform-acceptance state");
  assert.equal(rig.calls.length, 1, "EXACTLY ONE transport call");
  assert.equal(rig.calls[0].deliveryId, record.deliveryId, "the transport call carries the durable delivery identity (E-BC03)");
  assert.equal(rig.calls[0].text, "reply-A", "the ACTUAL response content traverses the transport");
  // (b) a FORGED record (deliveryId NOT in the ledger) REFUSES BEFORE
  //     the HTTP (fail closed; the caller-provided record authorizes
  //     NOTHING).
  await assert.rejects(
    () => rig.lifecycle.dispatchReservedResponse(eid, { ...record, state: "delivery_reserved", deliveryId: "delivery-forged" }),
    /NOT in the outbound ledger/i,
  );
  assert.equal(rig.calls.length, 1, "the forged record performed NO transport send");
  // (c) a STALE record (the ledger claim is ALREADY SETTLED) REFUSES
  //     BEFORE the HTTP (NO blind resend).
  await assert.rejects(
    () => rig.lifecycle.dispatchReservedResponse(eid, { ...record, state: "delivery_reserved" }),
    /AUTHORITATIVE claim is NOT active/i,
  );
  assert.equal(rig.calls.length, 1, "the stale record performed NO transport send");
  // (d) a record NOT correlated to the ORIGINAL event REFUSES BEFORE
  //     the HTTP (the correlation identity is the PERSISTED inbound
  //     event).
  const ev2 = rig.persistEvent("dsr-2");
  const eid2 = ev2.eventId;
  rig.lifecycle.reserveProcessing(eid2, "principal-a");
  const record2 = rig.lifecycle.reserveResponseContent(eid2, { authorizedDestination: DEST, content: "reply-B" });
  await assert.rejects(
    () => rig.lifecycle.dispatchReservedResponse(eid, record2),
    /NOT correlated to the ORIGINAL event/i,
  );
  assert.equal(rig.calls.length, 1, "the unrelated record performed NO transport send");
});

// ============================================================================
// Section 3 — E-BC03: the terminal MISSION notification REQUIRES the
// shared ledger's EXCLUSIVE dispatch claim (component rig cloned from the
// E-RC04 pattern: REAL stores + REAL OrdisIntegration + REAL ledger; the
// ONLY doubles are the NAMED journal fold probe + the channel surface +
// the chat bridge that must NEVER be reached).
// ============================================================================

function missionRig(dir: string, ledgerFor: (() => unknown) | undefined) {
  const grants = new GrantsStore(join(dir, "grants"));
  grants.grant("local", "fs.read");
  grants.grant("local", "fs.write");
  const sessions = new SessionsStore(join(dir, "sessions"));
  // DISCLOSED test double: the chat bridge must NEVER be reached.
  const chatBridge = async (sessionId: string, message: string): Promise<string> => {
    throw new Error("E-BC03 mission rig: the chat bridge must NEVER be reached (" + sessionId + ": " + message + ")");
  };
  const realPresence = new PresenceGateway({
    dataDir: dir,
    grants,
    chat: chatBridge,
    principalId: "p-e-bc04",
    ownerAuthorizations: ["fs.read", "fs.write"],
    principalPolicy: ["fs.read", "fs.write"],
    developmentOnly: true,
  });
  // DISCLOSED test double: the journal fold probe (the SAME tri-state
  // semantics the E-RC04 component rig discloses) — the REAL journal
  // TRUE case is the central witness's concern.
  const folds: Record<string, string> = { "e-bc04-m1": "CLOSED" };
  const presence = {
    eventLog: realPresence.eventLog,
    objectives: realPresence.objectives,
    bounds: realPresence.bounds,
    missionFoldProbe: (missionId: string) => folds[missionId] !== undefined ? { kind: "known", status: folds[missionId] } : { kind: "absent" },
    missionEvidenceProbe: (missionId: string) => realPresence.missionEvidenceProbe(missionId),
  } as unknown as PresenceGateway;
  const gateCalls: Array<{ destinationRef: string; text: string; deliveryId: string }> = [];
  // DISCLOSED test double: the channel surface (the gate boundary double —
  // it RECORDS the consumed delivery identity).
  const surface = {
    resolveDestination: () => DEST,
    deliverThroughGate: async (input: { destinationRef: string; text: string; deliveryId: string }) => {
      gateCalls.push({ destinationRef: input.destinationRef, text: input.text, deliveryId: input.deliveryId });
      return { accepted: true, transportRef: "gate-ref", acceptedAt: Date.now() };
    },
  };
  const integration = new OrdisIntegration({
    enabled: true,
    dataDir: dir,
    sessions,
    audit: { note: () => { /* observational */ } },
    grants,
    presence,
    ownerPrincipalId: "p-e-bc04",
    ownerAuthorizations: ["fs.read", "fs.write"],
    principalPolicy: ["fs.read", "fs.write"],
    delegationRemit: ["fs.read", "fs.write"],
    missionChannelSurface: surface,
    ...(ledgerFor ? { channelDispatchLedgerFor: ledgerFor } : {}),
  });
  const boot = integration.bootstrapIdentity();
  const ctx = integration.ensurePrincipalContext("p-e-bc04");
  return { integration, gateCalls, boot, ctx };
}

test("E-BC03: the terminal channel notification REFUSES without the wired dispatch ledger (fail closed — the idempotent reservation alone is NOT an exclusive async claim)", async () => {
  const dir = tmpDir("mission-noleadger-");
  const rig = missionRig(dir, undefined);
  assert.equal(rig.boot.ok, true, "the host-driven bootstrap created the identity");
  assert.equal(rig.ctx.ok, true, "the principal context is bound");
  const sub = rig.integration.subscribeToMission({
    principalId: "p-e-bc04",
    scope: { objectiveId: "e-bc04-obj" },
    triggerStates: ["outcome_recorded"],
  });
  assert.equal(sub.state, "active", "the subscription is created ACTIVE");
  const res = await rig.integration.notifyMissionOutcomeViaChannel(sub.subscriptionId, "e-bc04-m1");
  assert.equal(res.ok, false, "the notification REFUSES without the wired ledger");
  assert.match(String((res as { reason?: string }).reason ?? ""), /ledger is NOT wired/i, "the refusal is EXPLICIT (E-BC03)");
  assert.equal(rig.gateCalls.length, 0, "the refused notification performed NO gated call");
});

test("E-BC03: TWO OVERLAPPING invocations of the terminal channel notification => EXACTLY ONE passes (the second REFUSES on the LIVE claim); EXACTLY ONE gated call; the claim is RESOLVED (never dangles)", async () => {
  const dir = tmpDir("mission-overlap-");
  const ledger = new OutboundCorrelationLedger({ stateDir: join(dir, "outbound") });
  const rig = missionRig(dir, () => ledger);
  assert.equal(rig.boot.ok, true, "the host-driven bootstrap created the identity");
  assert.equal(rig.ctx.ok, true, "the principal context is bound");
  const sub = rig.integration.subscribeToMission({
    principalId: "p-e-bc04",
    scope: { objectiveId: "e-bc04-obj" },
    triggerStates: ["outcome_recorded"],
  });
  assert.equal(sub.state, "active", "the subscription is created ACTIVE");
  // The TWO invocations OVERLAP: the first runs synchronously through the
  // exclusive claim reservation BEFORE its first await (the gate call),
  // so the second ALWAYS meets the LIVE claim.
  const results = await Promise.all([
    rig.integration.notifyMissionOutcomeViaChannel(sub.subscriptionId, "e-bc04-m1"),
    rig.integration.notifyMissionOutcomeViaChannel(sub.subscriptionId, "e-bc04-m1"),
  ]);
  const okCount = results.filter((r) => r.ok).length;
  assert.equal(okCount, 1, "EXACTLY ONE of the two OVERLAPPING invocations passes");
  const refused = results.find((r) => !r.ok) as { reason?: string } | undefined;
  assert.ok(refused, "the second invocation refuses");
  assert.match(String(refused.reason ?? ""), /claim|concurrent|REFUSED/i, "the refusal names the EXCLUSIVE claim (E-BC03)");
  assert.equal(rig.gateCalls.length, 1, "EXACTLY ONE gated transport call (the overlap NEVER reaches the transport twice)");
  assert.equal(rig.gateCalls[0].destinationRef, DEST, "the gated call rides the host-resolved destination");
  assert.ok(rig.gateCalls[0].deliveryId.length > 0, "the gated call carries the durable delivery identity");
  // The ledger claim is RESOLVED by the dispatch (the SAME primitive —
  // the claim NEVER dangles) and the delivery reaches the terminal
  // acknowledged state with the D-001 provenance.
  const recs = ledger.list();
  const missionRec = recs.find((r) => r.kind === "mission_notification");
  assert.ok(missionRec, "the mission notification is DURABLE in the shared ledger");
  assert.equal(missionRec.state, "sent", "the exclusive claim is RESOLVED at the ledger dispatch");
  const winner = results.find((r) => r.ok) as { ok: true; value: { deliveryId: string; receipt: string; observedState: string } };
  assert.ok(typeof winner.value.receipt === "string" && winner.value.receipt.length > 0, "the D-001 receipt is durable");
});

// ============================================================================
// Section 4 — E-BC04/E-CE03 + the drain preservation (REAL Gateway rigs
// cloned from the central-witness pattern: the REAL composition + the REAL
// ChatRuntime; the ONLY doubles are the NAMED provider HTTP double + the
// controlled Telegram transport).
// ============================================================================

/** Seed the persisted gateway files (the existing-witness pattern): the
 *  provider seed points the REAL chat stack at the controlled transport
 *  double (the provider HTTP boundary ONLY). */
function seedGatewayFiles(dir: string, providerUrl: string) {
  const settings = {
    providers: [{
      id: "e-bc04prov",
      name: "e-bc04prov",
      baseUrl: providerUrl,
      models: [{ id: "e-bc04model", reasoningEfforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] }],
      extra: { configuredContextWindow: 32768 },
    }],
    default: { providerId: "e-bc04prov", modelId: "e-bc04model", effort: "none" },
  };
  writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
  writeFileSync(join(dir, "pairing.json"), JSON.stringify({ devices: [] }));
}

/** DOUBLE (disclosed): the provider HTTP transport double with a HOLD
 *  gate — while the hold is ON, the inference responses are RECORDED but
 *  NOT emitted until released; the response content is DERIVED from the
 *  request body ("QUEUED-MSG" => "QUEUED-ANSWER", else "ORIG-ANSWER"). */
function controlledProviderHttp(): Promise<{ url: string; close: () => void; requests: Array<{ body: string; stream: boolean }>; setHang: (v: boolean) => void; releasePending: () => void }> {
  const requests: Array<{ body: string; stream: boolean }> = [];
  const pending: Array<() => void> = [];
  let hang = false;
  return new Promise((resolve) => {
    const srv = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => { body += String(chunk); });
      req.on("end", () => {
        const method = req.method ?? "GET";
        const urlPath = (req.url ?? "/").replace(/\?.*$/, "");
        if (method === "GET" && /\/v1\/models\/?$/.test(urlPath)) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ data: [{ id: "e-bc04model", max_model_len: 32768 }] }));
          return;
        }
        if (/\/tokenize\/?$/.test(urlPath)) {
          const count = Math.max(1, Math.ceil(body.length / 4));
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ count }));
          return;
        }
        const stream = /"stream"\s*:\s*true/.test(body);
        requests.push({ body, stream });
        const content = body.includes("QUEUED-MSG") ? "QUEUED-ANSWER" : "ORIG-ANSWER";
        const finish = () => {
          try {
            if (!stream) {
              res.writeHead(200, { "content-type": "application/json" });
              res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] }));
              return;
            }
            res.writeHead(200, { "content-type": "text/event-stream" });
            res.write("data: " + JSON.stringify({ choices: [{ delta: { content } }] }) + "\n\n");
            res.write("data: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }) + "\n\n");
            res.write("data: [DONE]\n\n");
            res.end();
          } catch { /* the client may be gone — never throw in the responder */ }
        };
        if (hang) pending.push(finish);
        else finish();
      });
    });
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const url = "http://127.0.0.1:" + (typeof addr === "object" && addr ? addr.port : 0) + "/v1";
      resolve({ url, close: () => { try { srv.close(); } catch { /* noop */ } }, requests, setHang: (v) => { hang = v; }, releasePending: () => { const fns = pending.splice(0); for (const f of fns) f(); } });
    });
  });
}

/** The REAL Gateway with the committed telegram composition (the SAME
 *  pattern the central witness uses; pollIntervalMs 0 = MANUAL pollOnce). */
async function startGateway(dir: string, port: number, transport: ControlledTelegramTransport) {
  const gw = new Gateway({
    port,
    host: "127.0.0.1",
    plugins: [],
    tls: "off",
    overlay: "off",
    token: "bc04-token",
    presenceGoverned: true,
    presenceOwnerPrincipalId: PRINCIPAL,
    presenceOwnerAuthorizations: ["fs.read", "fs.write"],
    presencePrincipalPolicy: ["fs.read", "fs.write"],
    presenceMissionEnvelope: { inferences: 8 },
    accountingAdapter: createDeterministicAccountingAdapter("exact", "e-bc04-deterministic-accounting"),
    ordisGoverned: true,
    ordisDelegationRemit: ["fs.read", "fs.write"],
    telegram: {
      developmentOnly: true,
      botToken: TOKEN,
      pollIntervalMs: 0, // MANUAL pollOnce only (deterministic)
      adapterInstanceId: INSTANCE,
      capabilitiesAllowlist: ["receive.inbound", "send.outbound"],
      transportOverride: transport,
    },
  }, dir);
  gw.registry.register({
    id: "local",
    name: "e-bc04-local",
    kind: "local",
    trusted: true,
    scopes: ["read", "write", "admin"],
    localHandler: () => ({ ok: true, output: "controlled-local-effect" }),
  });
  gw.grants.grant("local", "fs.read");
  gw.grants.grant("local", "fs.write");
  await gw.start();
  return gw;
}

test("E-BC04/E-CE03: a channel binding revoked WHILE the governed turn waits REFUSES BEFORE cognitive acquisition — the provider NEVER sees the waiting message; the claim stays turn_started; the in-flight turn is unaffected", async (t) => {
  const dir = tmpDir("ce03-");
  const provider = await controlledProviderHttp();
  let gwBoot: Gateway | null = null;
  let gw: Gateway | null = null;
  t.after(async () => {
    provider.close();
    try { if (gwBoot) await gwBoot.stop(); } catch { /* already stopped */ }
    try { if (gw) await gw.stop(); } catch { /* already stopped */ }
    rmSync(dir, { recursive: true, force: true });
  });

  // ---- boot (the REAL identity bootstrap) + the operational runtime. ----
  seedGatewayFiles(dir, provider.url);
  const transportBoot = new ControlledTelegramTransport({ transportId: "e-bc04-boot" });
  gwBoot = await startGateway(dir, PORT_CE03, transportBoot);
  const bootRes = await rpc(PORT_CE03, "ordis.bootstrap");
  assert.equal(bootRes.ok, true, "the REAL authenticated bootstrap RPC succeeds");
  await gwBoot.stop();
  gwBoot = null;
  const transport = new ControlledTelegramTransport({ transportId: "e-bc04-main" });
  gw = await startGateway(dir, PORT_CE03, transport);
  const ordis = gw.ordis;
  assert.ok(ordis, "the REAL OrdisIntegration is constructed");

  // ---- the pairing + the conversation registration (the w07 pattern). ----
  const pairing = new PairingStore({ stateDir: join(dir, "pairings"), bindingStore: ordis.channelBindings });
  const key = deriveBindingKey("telegram", INSTANCE, "ext-" + PRINCIPAL);
  const p = pairing.issue({ key, boundPrincipalId: PRINCIPAL, channelKind: "private", ttlMs: 60_000 });
  const binding = pairing.redeem(p.pairingId, { redeemedBy: "host-actor" });
  const adapter = gw.telegramAdapter;
  assert.ok(adapter, "the telegram channel IS composed");
  adapter.registerConversation({ conversationId: CONVERSATION, channelId: binding.channelId, kind: "private" });

  // ---- (1) the in-flight governed turn (the chat.send RPC) HANGS at
  //         the provider (it holds the session chain + the slot). ----
  provider.setHang(true);
  const sendP = rpc(PORT_CE03, "chat.send", { message: "ORIG-HANG", governed: true });
  await boundedWait(() => provider.requests.find((r) => r.body.includes("ORIG-HANG")) ?? null, () => true, 15_000, "the in-flight turn reaches the provider");

  // ---- (2) the channel message arrives WHILE the turn hangs: it is
  //         RECEIVED (the binding is still verified at receipt) and then
  //         WAITS (the serialization / interactive-slot waits). ----
  transport.enqueue({ updateId: 8001, messageId: 9001, text: "REVOKED-MSG-2", chat: { id: CONVERSATION, type: "private" }, externalSenderRef: "ext-" + PRINCIPAL });
  const pollP = adapter.pollOnce();
  // The outcome handler is attached IMMEDIATELY: the waiting turn's
  // failure is EXPECTED (the transient family — NO ack, E-CE09) and the
  // rejection must NEVER sit unhandled while the in-flight turn is
  // awaited.
  const pollOutcome = pollP.then(
    (res) => ({ rejected: false as const, res }),
    (err) => ({ rejected: true as const, message: String((err as Error)?.message ?? err) }),
  );
  const dedupKey = "telegram:" + INSTANCE + ":8001";
  const ev2 = await boundedWait(() => gw!.presence.eventLog.list().find((e) => e.dedupKey === dedupKey) ?? null, () => true, 10_000, "the waiting message is RECEIVED (persisted) while the binding is still verified");

  // ---- (3) the binding is REVOKED while the turn waits. ----
  ordis.channelBindings.revoke(binding.channelId, { revokedBy: "e-bc04-test" });

  // ---- (4) release the in-flight turn; the waiting turn must REFUSE
  //         at the re-validation IMMEDIATELY BEFORE cognitive
  //         acquisition (fail closed). ----
  provider.setHang(false);
  provider.releasePending();
  const sendRes = await sendP;
  assert.equal(sendRes.ok, true, "the in-flight governed turn completes normally (it carried NO channel authority — bit-identical baseline)");
  assert.equal((sendRes.result as { text?: string } | undefined)?.text, "ORIG-ANSWER", "the in-flight turn's answer is the model's REAL reply");
  // The refusal PROPAGATES as an EXPLICIT transient failure (the event
  // is PERSISTED => NO ack — the claim stays explicit-uncertain; a
  // redelivery is a dedup HIT => NO second turn, E-CE09). The reason
  // names the re-validation refusal at cognitive acquisition.
  const po = await pollOutcome;
  assert.equal(po.rejected, true, "the waiting turn's failure PROPAGATES explicitly (NO silent drop)");
  assert.match(po.rejected ? po.message : "", /NOT current at cognitive acquisition/, "the refusal names the binding re-validation at cognitive acquisition (E-CE03 closed)");
  assert.ok(!provider.requests.some((r) => r.body.includes("REVOKED-MSG-2")), "the provider NEVER saw the revoked-binding message (the refusal is BEFORE cognitive acquisition)");

  // ---- (5) the durable claim stays turn_started: the refusal is
  //         EXPLICIT uncertainty — NO blind replay (E-CE09). ----
  const probe = new InboundLifecycle({ enabled: true, eventLog: gw.presence.eventLog, stateDir: join(dir, "channel-claims") });
  const claim2 = probe.claims.claimFor(ev2.eventId);
  assert.ok(claim2, "the EXCLUSIVE durable processing claim exists for the received event");
  assert.equal(claim2.claimState, "turn_started", "the claim stays turn_started — NO cognitive acquisition happened under the stale reference");
});

test("E-BC04: the drain NEVER overwrites the ORIGINAL turn's result — chat.send returns the ORIGINAL answer; the queued delivery is drained SEPARATELY (both reach the provider)", async (t) => {
  const dir = tmpDir("drain-");
  const provider = await controlledProviderHttp();
  let gwBoot: Gateway | null = null;
  let gw: Gateway | null = null;
  t.after(async () => {
    provider.close();
    try { if (gwBoot) await gwBoot.stop(); } catch { /* already stopped */ }
    try { if (gw) await gw.stop(); } catch { /* already stopped */ }
    rmSync(dir, { recursive: true, force: true });
  });
  seedGatewayFiles(dir, provider.url);
  const transportBoot = new ControlledTelegramTransport({ transportId: "e-bc04-boot-drain" });
  gwBoot = await startGateway(dir, PORT_DRAIN, transportBoot);
  const bootRes = await rpc(PORT_DRAIN, "ordis.bootstrap");
  assert.equal(bootRes.ok, true, "the REAL authenticated bootstrap RPC succeeds");
  await gwBoot.stop();
  gwBoot = null;
  const transport = new ControlledTelegramTransport({ transportId: "e-bc04-main-drain" });
  gw = await startGateway(dir, PORT_DRAIN, transport);
  const ordis = gw.ordis;
  assert.ok(ordis, "the REAL OrdisIntegration is constructed");

  // ---- (1) the governed turn HANGS at the provider. ----
  provider.setHang(true);
  const sendP = rpc(PORT_DRAIN, "chat.send", { message: "ORIG-HANG", governed: true });
  await boundedWait(() => provider.requests.find((r) => r.body.includes("ORIG-HANG")) ?? null, () => true, 15_000, "the governed turn reaches the provider");

  // ---- (2) the queued deliveries ride the SAME session WHILE the turn
  //         hangs (the session is busy => the queue branch). TWO queued
  //         deliveries: the run-end transition consumes ONE (the EXISTING
  //         endRun behaviour — UNCHANGED baseline) and the turn's drain
  //         loop delivers the REST through the SAME governed slot. ----
  const queueRes = await rpc(PORT_DRAIN, "chat.send", { message: "QUEUED-MSG", governed: true, mode: "queue" });
  assert.equal(queueRes.ok, true, "the first queue delivery is accepted");
  assert.equal((queueRes.result as { queued?: boolean } | undefined)?.queued, true, "the message is QUEUED while the session is busy");
  const queueRes2 = await rpc(PORT_DRAIN, "chat.send", { message: "QUEUED-MSG", governed: true, mode: "queue" });
  assert.equal(queueRes2.ok, true, "the second queue delivery is accepted");
  assert.equal((queueRes2.result as { queued?: boolean } | undefined)?.queued, true, "the second message is QUEUED while the session is busy");

  // ---- (3) release: the ORIGINAL result completes; the drain loop runs
  //         the queued delivery through the SAME governed turn. ----
  provider.setHang(false);
  provider.releasePending();
  const sendRes = await sendP;
  assert.equal(sendRes.ok, true, "the governed turn completes");
  assert.equal((sendRes.result as { text?: string } | undefined)?.text, "ORIG-ANSWER", "the RPC returns the ORIGINAL turn's result — the drain NEVER overwrites it");
  await boundedWait(() => provider.requests.find((r) => r.body.includes("QUEUED-MSG")) ?? null, () => true, 15_000, "the queued delivery is DRAINED through the SAME governed turn (it reaches the provider)");
  const ctx = ordis.ensurePrincipalContext(PRINCIPAL);
  assert.equal(ctx.ok, true, "the principal context resolves");
  const coreSessionId = ctx.ok ? ctx.value.coreContextSessionId : "";
  const coreSession = gw.sessions.get(coreSessionId);
  assert.ok(coreSession, "the principal's OWN governed core-context session EXISTS");
  assert.ok(coreSession.entries.some((e) => JSON.stringify(e.data).includes("QUEUED-MSG")), "the drained delivery is persisted into the session (the drain REALLY ran)");
});