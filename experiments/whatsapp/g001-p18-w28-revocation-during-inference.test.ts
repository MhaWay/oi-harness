/**
 * G001-P18-R09 (REV-G-001-70, P18-BC08, P0) — W28: THE REVOCATION
 * DURANTE L'INFERENZA.
 *
 * THE GAP THIS CLOSES: after runGovernedTurn the reply was forwarded
 * DIRECTLY to opts.deliver. Between the initial acquisition and the
 * completion of the generation several changes may occur: the revocation
 * of the interlocutor, the disassociation of the account, the
 * substitution of the connection, the revocation of the recipient, the
 * expiration of the authorization. An already-generated reply may contain
 * information the interlocutor is NO LONGER authorized to receive.
 *
 * THE FIX (P18-R09): the AUTHORITATIVE PRE-DELIVERY REVIEW — immediately
 * before the delivery, coordinated with the ACTUAL send boundary, the
 * seam re-verifies AT LEAST: (1) binding validity, (2) current authority
 * for the reply (the LIVE P17 re-resolution), (3) allowed recipient (the
 * originating conversation), (4) connection validity, (5) generation
 * relevance, (6) the delivery-ledger state (the E001 outbound ledger —
 * REUSED, never forked). Each check has its OWN explicit refusal code.
 *
 * THE CASES (each with a deterministic barrier holding the reply):
 *   A. REVOCATION: Luca has a valid authorization; the controlled model
 *      receives the context (the privileged marker IS in the captured
 *      request — the information WAS legitimately processed); the barrier
 *      suspends the reply; Manu revokes via the P17 CAS; the provider
 *      completes the generation; the reply is NOT delivered (AUTHORITY-
 *      STALE); the transport logs ZERO affected sends.
 *   B. DISASSOCIATION: the same flow with the account disassociated
 *      mid-inference (CONNECTION-INVALID; zero sends).
 *   C. CONNECTION SUBSTITUTION: the same flow with the connection
 *      REPLACED mid-inference (a fresh pairing on the same stateDir —
 *      the generation advances); the stale reply is refused
 *      (GENERATION-STALE; zero sends on the new connection).
 *   D. POSITIVE CONTROL: the SAME flow WITHOUT any mutation — the reply
 *      IS delivered (the review is real, not blanket).
 *   E. LEDGER SETTLED: the delivery identity is ALREADY settled on the
 *      E001 ledger — a settled delivery is NEVER delivered again
 *      (LEDGER-SETTLED; zero sends).
 *
 * THE DISCLOSURE DISCIPLINE: the revocation CANNOT erase information
 * already legitimately processed (the captured provider request keeps the
 * marker — asserted per case), but it MUST prevent new unauthorized
 * disclosures (zero delivery records; zero transport sends).
 *
 * THE GATE DISCIPLINE: preDeliveryReview + connectionGeneration +
 * ledgerStateFor are ADDITIVE + GATED — ABSENT => the production
 * baseline is byte-identical. Node --experimental-strip-types: NO enums,
 * NO namespaces, NO constructor parameter properties. OFFLINE: loopback
 * only; synthetic identities; the controlled provider + the controlled
 * transport double are the ONLY doubles. real_platform_validation:
 * NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { ChatRuntime } from "../../packages/gateway/src/chat.ts";
import { derivePrincipal, memoryScopeKey } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelBinding, ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { createDeterministicAccountingAdapter } from "../../packages/gateway/src/core/token-accounting.ts";
import { SessionsStore, MemoryStore, GrantsStore } from "../../packages/core/src/index.ts";
import { SettingsStore } from "../../packages/gateway/src/models.ts";
import { P17AdminPolicyStore } from "../../packages/gateway/src/p17-admin-store.ts";
import { p17GovernedChannelSeam, p17LiveDocumentReader } from "../../packages/gateway/src/p17-runtime-seam.ts";
import { OutboundCorrelationLedger } from "../../packages/gateway/src/ordis-outbound.ts";
import { createP18Transport, P18_TRANSPORT_STATES } from "./p18-transport.ts";

// ===========================================================================
// The synthetic host-verified identities (OFFLINE — no real credentials).
// ===========================================================================

const OWNER_ACCOUNT = "393331234567@s.whatsapp.net";
const OWNER_SENDER = OWNER_ACCOUNT;
const LUCA_CONV = "priv-w28-luca";
const LUCA_SENDER = "555@lid";
const BIND_LUCA: ChannelBinding = { channel: "whatsapp", account: OWNER_ACCOUNT, conversation: LUCA_CONV, sender: LUCA_SENDER, isGroup: false };
const LUCA_PRINCIPAL = derivePrincipal(BIND_LUCA);
const LUCA_SESSION = "luca-w28-conversation";
const OP = "write_file";
const PRIV_MARKER = "W28-PRIVILEGED-CONTEXT-" + Date.now().toString(36);
const ANSWER = "W28-GENERATED-ANSWER";
const OWNER_POLICY: ChannelPolicy = { actionWhitelist: [OP] };
const LUCA_POLICY: ChannelPolicy = { actionWhitelist: [OP, "memory.read"], privilegedActions: ["memory.read"], readableMemory: ["shared"] };

// ===========================================================================
// The barrier provider: the reply is HELD until release() (the
// deterministic suspension) and the request content is CAPTURED (the
// legitimately-processed context evidence).
// ===========================================================================

function startBarrierProvider(): Promise<{ url: string; close: () => void; requests: Array<{ content: string }>; release: () => void }> {
  const requests: Array<{ content: string }> = [];
  const pending: Array<() => void> = [];
  const srv = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += String(chunk); });
    req.on("end", () => {
      let body: { stream?: boolean; messages?: Array<{ role?: string | null; content?: unknown }> } | undefined;
      try { body = JSON.parse(raw); } catch { res.writeHead(400); res.end("{}"); return; }
      const messages = Array.isArray(body.messages) ? body.messages : [];
      requests.push({ content: messages.map((m) => String((m && typeof m.content === "string") ? m.content : "")).join("\n") });
      const respond = () => {
        if (body && body.stream === true) {
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.write("data: " + JSON.stringify({ choices: [{ delta: { content: ANSWER } }] }) + "\n\n");
          res.write("data: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }) + "\n\n");
          res.write("data: [DONE]\n\n");
          res.end();
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: ANSWER }, finish_reason: "stop" }] }));
      };
      pending.push(respond);
    });
  });
  return new Promise((resolve) => {
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address() as AddressInfo;
      resolve({
        url: "http://127.0.0.1:" + addr.port,
        close: () => srv.close(),
        requests,
        release: () => { const h = pending.splice(0, pending.length); for (const fn of h) fn(); },
      });
    });
  });
}

// ===========================================================================
// The rig (one per case — fresh directories, fresh stores, fresh Gateway).
// ===========================================================================

async function waitFor(cond: () => boolean | Promise<boolean>, tries = 300): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("waitFor: condition not met within the budget");
}

interface CaseRig {
  gwDir: string;
  transportDir: string;
  store: P17AdminPolicyStore;
  transport: ReturnType<typeof createP18Transport>;
  activeTransport: () => ReturnType<typeof createP18Transport>;
  setActiveTransport: (t: ReturnType<typeof createP18Transport>) => void;
  provider: Awaited<ReturnType<typeof startBarrierProvider>>;
  producedTexts: string[];
  deliveryCalls: Array<{ sendId: string; missionId: string; body: string; recipient: string; conversation: string }>;
  settled: Set<string>;
  gw: Gateway;
  port: number;
  cleanup: () => void;
}

async function buildRig(opts: { preSettleSendId?: string }): Promise<CaseRig> {
  const gwDir = mkdtempSync(join(tmpdir(), "oi-p18w28-gw-"));
  const transportDir = mkdtempSync(join(tmpdir(), "oi-p18w28-trans-"));

  const provider = await startBarrierProvider();
  const store = new P17AdminPolicyStore({ dataDir: gwDir });
  assert.equal(store.applyIfVersion(0, [{ id: "w28-luca", principalId: LUCA_PRINCIPAL, profile: "operator", policy: LUCA_POLICY }], "admin").applied, true, "the P17 concession for Luca lands");

  const sessions = new SessionsStore(gwDir);
  sessions.create("Luca — P18-R09 W28 conversation", LUCA_SESSION);
  const memory = new MemoryStore(gwDir);
  // The privileged context (the information Luca IS legitimately allowed to
  // acquire BEFORE the mutation — the shared scope of his binding).
  memory.add({ subject: memoryScopeKey(BIND_LUCA, "shared"), text: PRIV_MARKER, tags: ["w28"], layer: "knowledge" });
  const grants = new GrantsStore(gwDir);
  grants.grant("local", OP);
  const settings = new SettingsStore(gwDir);
  settings.save({
    providers: [{ id: "p18w28-provider", name: "P18-R09 controlled", baseUrl: provider.url, models: [{ id: "qwen-test", extra: { contextWindow: 131072 } }], extra: {} }],
    default: { providerId: "p18w28-provider", modelId: "qwen-test", effort: "none" },
  });

  const readDocument = p17LiveDocumentReader(gwDir);
  const seam = p17GovernedChannelSeam({ readDocument, binding: BIND_LUCA, memoryNamespace: "shared", memoryReadAction: "memory.read" });
  const rt = new ChatRuntime({
    settings, sessions, memory, grants,
    callDevice: async () => ({}),
    contextMode: "oi",
    accountingAdapter: createDeterministicAccountingAdapter("calibrated"),
    host: () => ({ platform: "linux", arch: "x64", hostname: "p18w28-witness" }),
    broadcast: () => {},
    experimentalP14: { channel: seam },
  } as never) as ChatRuntime;

  // ---- the E001 OUTBOUND LEDGER (REUSED — never a second ledger) ----
  const ledger = new OutboundCorrelationLedger({ stateDir: join(gwDir, "w28-outbound") });
  // Case E: the delivery identity is PRE-SETTLED on the E001 ledger (the
  // settled delivery is NEVER delivered again).
  if (opts.preSettleSendId) {
    ledger.reserve({ kind: "conversational_reply", inboundEventId: opts.preSettleSendId, authorizedDestination: LUCA_CONV, content: "pre-settled" });
    const rec = ledger.recordForInboundEvent(opts.preSettleSendId);
    assert.ok(rec, "the pre-settled record EXISTS");
    ledger.dispatch(rec.deliveryId, { kind: "controlled-transport", ref: "w28-pre-acceptance" });
  }

  let active: ReturnType<typeof createP18Transport> | null = null;
  const mkTransport = (stateDir: string) => createP18Transport({
    account: OWNER_ACCOUNT, stateDir, requireRecipientBinding: true,
    authorizedInterlocutors: [LUCA_SENDER],
    outboundLedger: {
      reserve(sendId, record, destination) { ledger.reserve({ kind: "conversational_reply", inboundEventId: sendId, authorizedDestination: destination, content: record.body }); },
      dispatch(sendId, record) { const rec = ledger.recordForInboundEvent(sendId) ?? ledger.get(sendId); if (!rec) throw new Error("dispatch: no delivery for " + sendId); ledger.dispatch(rec.deliveryId, { kind: "controlled-transport", ref: "w28-acceptance-" + rec.deliveryId }); },
      acknowledge(sendId) { const rec = ledger.recordForInboundEvent(sendId) ?? ledger.get(sendId); if (!rec) throw new Error("acknowledge: no delivery"); ledger.acknowledge(rec.deliveryId); },
      markUncertain(sendId, reason) { const rec = ledger.recordForInboundEvent(sendId) ?? ledger.get(sendId); if (!rec) throw new Error("markUncertain: no delivery"); ledger.markUncertain(rec.deliveryId, reason); },
      state(sendId) { const rec = ledger.recordForInboundEvent(sendId) ?? ledger.get(sendId); return rec ? { deliveryId: rec.deliveryId, state: rec.state, hasTransportEvidence: Boolean(rec.transportEvidence) } : null; },
      load() { ledger.load(); },
      list() { return ledger.list().map((r) => ({ deliveryId: r.deliveryId, state: r.state, hasTransportEvidence: Boolean(r.transportEvidence) })); },
    },
    outboundDestination: LUCA_CONV,
  });
  active = mkTransport(transportDir);

  const producedTexts: string[] = [];
  const deliveryCalls: Array<{ sendId: string; missionId: string; body: string; recipient: string; conversation: string }> = [];
  const settled = new Set<string>();
  if (opts.preSettleSendId) settled.add(opts.preSettleSendId);

  const gw = new Gateway({
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "p18w28-token",
    whatsappIngress: {
      enabled: true, account: OWNER_ACCOUNT, ownerSender: OWNER_SENDER, ownerPolicy: OWNER_POLICY,
      policyDataDir: gwDir, recipientBoundDelivery: true, preDeliveryReview: true,
      trustedConnection: () => active !== null && active.state() === P18_TRANSPORT_STATES.CONNECTED,
      connectionGeneration: () => (active !== null ? active.connectionGeneration() : -1),
      ledgerStateFor: (sendId: string) => {
        if (settled.has(sendId)) return { state: "sent" };
        const rec = ledger.recordForInboundEvent(sendId) ?? ledger.get(sendId);
        return rec ? { state: rec.state } : null;
      },
      runGovernedTurn: async (input: { principalId: string; message: string }) => {
        const out = await rt.chat(LUCA_SESSION, input.message, { principalId: input.principalId, governedContext: true } as never);
        const text = String((out as { text?: string }).text ?? "");
        producedTexts.push(text);
        return { text };
      },
      deliver: (rec) => {
        deliveryCalls.push({ sendId: rec.sendId, missionId: rec.missionId, body: rec.body, recipient: String(rec.recipient ?? ""), conversation: String(rec.conversation ?? "") });
        return active!.send({ sendId: rec.sendId, missionId: rec.missionId, body: rec.body, recipient: rec.recipient, account: rec.account, conversation: rec.conversation });
      },
    },
    whatsappTransport: { enabled: true, transport: active as never },
  } as never, gwDir);
  await gw.start();

  return {
    gwDir, transportDir, store, provider, producedTexts, deliveryCalls, settled, gw,
    port: gw.boundPort,
    transport: active,
    activeTransport: () => active!,
    setActiveTransport: (t) => { active = t; },
    cleanup: () => { /* the caller stops the gateway + tears the transports down */ },
  };
}

async function countersOf(port: number): Promise<Record<string, number | Record<string, number>>> {
  const res = await fetch("http://127.0.0.1:" + port + "/rpc", {
    method: "POST",
    headers: { "content-type": "application/json", connection: "close", authorization: "Bearer p18w28-token" },
    body: JSON.stringify({ method: "whatsapp.ingress.counters", params: {} }),
  });
  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: Record<string, number | Record<string, number>> };
  if (!body || body.ok !== true || !body.result) throw new Error("counters RPC failed: " + JSON.stringify(body));
  return body.result;
}

// ===========================================================================
// The shared flow: pair -> Luca's event (generation-stamped) -> the barrier
// holds the reply -> (the caller's mutation hook) -> release -> the review
// runs at the send boundary.
// ===========================================================================

async function runFlow(rig: CaseRig, opts: { eventId: string; mutate?: () => void | Promise<void> }): Promise<void> {
  const { transport } = rig;
  assert.equal((transport.beginPairing(), await transport.completePairing()).ok, true);
  assert.equal(transport.state(), P18_TRANSPORT_STATES.CONNECTED);
  const generation = transport.connectionGeneration();
  const evt = { eventId: opts.eventId, sender: LUCA_SENDER, chat: LUCA_CONV, text: "W28-LUCA-REQ", isGroup: false, conversationKind: "private", generation };
  const r = transport.receive(evt);
  assert.equal(r.ok, true, "the controlled transport receives Luca's event");
  // The deterministic barrier: the provider received the context; the
  // reply is HELD.
  await waitFor(() => rig.provider.requests.length >= 1);
  // The information WAS legitimately processed: the privileged context IS
  // in the content ACTUALLY sent to the provider (the captured request —
  // the INDEPENDENT evidence; NEVER textual reply as proof).
  assert.ok(rig.provider.requests[0].content.includes(PRIV_MARKER), "the privileged context WAS legitimately processed (the captured provider request carries it)");
  if (opts.mutate) await opts.mutate();
  rig.provider.release();
}

// ===========================================================================
// W28 — THE REVOCATION DURANTE L'INFERENZA.
// ===========================================================================

test("P18-R09-W28: the AUTHORITATIVE PRE-DELIVERY REVIEW — revoca / disassociazione / sostituzione della connessione DURANTE l'inferenza impediscono la nuova divulgazione non autorizzata (zero invii); il controllo positivo consegna; il delivery ledger già settled NON viene riconsegnato", async () => {
  const predictedSendId = "oi-p18:delivery:" + OWNER_ACCOUNT + ":" + LUCA_CONV + ":w28-evt-E";

  // ========================================================================
  // CASE A — THE REVOCATION during the inference.
  // ========================================================================
  {
    const rig = await buildRig({});
    try {
      await runFlow(rig, {
        eventId: "w28-evt-A",
        mutate: () => {
          // Manu revokes Luca via the P17 CAS (the SAME authoritative
          // primitive the dashboard editor consumes).
          const revoked = rig.store.applyIfVersion(1, [], "admin");
          assert.equal(revoked.applied, true, "the CAS revocation lands");
        },
      });
      await waitFor(async () => ((await countersOf(rig.port)).preDeliveryRefusals as number) >= 1);
      const c = await countersOf(rig.port);
      assert.equal(c.preDeliveryReviews, 1, "CASE A: the pre-delivery review RAN");
      assert.ok(((c.preDeliveryRefusalCodes as Record<string, number>)["P18-INGRESS-PRE-DELIVERY-AUTHORITY-STALE"] ?? 0) >= 1, "CASE A: the review refused with AUTHORITY-STALE (the revocation is honoured at the send boundary)");
      assert.equal(rig.deliveryCalls.length, 0, "CASE A: the reply NEVER reached the delivery port");
      assert.equal(rig.transport.counters().sends, 0, "CASE A: the transport logged ZERO affected sends");
      assert.equal(rig.transport.deliveryRecords().length, 0, "CASE A: ZERO delivery records (no new unauthorized disclosure)");
      assert.equal(rig.producedTexts.length, 1, "CASE A: the provider COMPLETED the generation (the reply was produced)");
      assert.equal(rig.producedTexts[0], ANSWER, "CASE A: the produced reply IS the generated answer (it simply was NOT delivered)");
      // The revocation CANNOT erase the legitimately-processed information
      // (the captured request keeps the marker — asserted in runFlow).
    } finally {
      try { await rig.gw.stop(); } catch { /* already stopped */ }
      rig.provider.close();
      rig.transport.teardown();
      rmSync(rig.gwDir, { recursive: true, force: true });
      rmSync(rig.transportDir, { recursive: true, force: true });
    }
  }

  // ========================================================================
  // CASE B — THE DISASSOCIATION during the inference.
  // ========================================================================
  {
    const rig = await buildRig({});
    try {
      await runFlow(rig, {
        eventId: "w28-evt-B",
        mutate: () => {
          const d = rig.transport.disassociate();
          assert.equal(d.ok, true, "the disassociation lands (the keys are deleted; permanent)");
        },
      });
      await waitFor(async () => ((await countersOf(rig.port)).preDeliveryRefusals as number) >= 1);
      const c = await countersOf(rig.port);
      assert.ok(((c.preDeliveryRefusalCodes as Record<string, number>)["P18-INGRESS-PRE-DELIVERY-CONNECTION-INVALID"] ?? 0) >= 1, "CASE B: the review refused with CONNECTION-INVALID (a dead connection NEVER delivers)");
      assert.equal(rig.transport.counters().sends, 0, "CASE B: the transport logged ZERO affected sends");
      assert.equal(rig.transport.deliveryRecords().length, 0, "CASE B: ZERO delivery records");
      assert.equal(rig.producedTexts.length, 1, "CASE B: the provider completed the generation");
    } finally {
      try { await rig.gw.stop(); } catch { /* already stopped */ }
      rig.provider.close();
      rig.transport.teardown();
      rmSync(rig.gwDir, { recursive: true, force: true });
      rmSync(rig.transportDir, { recursive: true, force: true });
    }
  }

  // ========================================================================
  // CASE C — THE CONNECTION SUBSTITUTION during the inference (the
  // generation advances: the stale reply NEVER delivers on the new
  // connection).
  // ========================================================================
  {
    const rig = await buildRig({});
    try {
      await runFlow(rig, {
        eventId: "w28-evt-C",
        mutate: async () => {
          const old = rig.transport;
          old.disassociate();
          // The REPLACEMENT: a fresh transport on the SAME state dir (the
          // generation file survives — the generations are the property of
          // the account's connection HISTORY).
          const fresh = createP18Transport({ account: OWNER_ACCOUNT, stateDir: rig.transportDir, requireRecipientBinding: true, authorizedInterlocutors: [LUCA_SENDER], outboundDestination: LUCA_CONV });
          assert.equal((fresh.beginPairing(), await fresh.completePairing()).ok, true);
          assert.ok(fresh.connectionGeneration() > old.connectionGeneration(), "the fresh pairing OPENED a NEW connection generation");
          rig.setActiveTransport(fresh);
        },
      });
      await waitFor(async () => ((await countersOf(rig.port)).preDeliveryRefusals as number) >= 1);
      const c = await countersOf(rig.port);
      assert.ok(((c.preDeliveryRefusalCodes as Record<string, number>)["P18-INGRESS-PRE-DELIVERY-GENERATION-STALE"] ?? 0) >= 1, "CASE C: the review refused with GENERATION-STALE (the connection was replaced)");
      assert.equal(rig.activeTransport().counters().sends, 0, "CASE C: the NEW connection logged ZERO sends");
      assert.equal(rig.activeTransport().deliveryRecords().length, 0, "CASE C: ZERO delivery records on the new connection");
      assert.equal(rig.producedTexts.length, 1, "CASE C: the provider completed the generation");
    } finally {
      try { await rig.gw.stop(); } catch { /* already stopped */ }
      rig.provider.close();
      rig.transport.teardown();
      rig.activeTransport().teardown();
      rmSync(rig.gwDir, { recursive: true, force: true });
      rmSync(rig.transportDir, { recursive: true, force: true });
    }
  }

  // ========================================================================
  // CASE D — THE POSITIVE CONTROL: the SAME flow WITHOUT any mutation —
  // the review PASSES and the reply IS delivered (the boundary is real,
  // not blanket).
  // ========================================================================
  {
    const rig = await buildRig({});
    try {
      await runFlow(rig, { eventId: "w28-evt-D" });
      await waitFor(async () => ((await countersOf(rig.port)).deliveries as number) >= 1);
      const c = await countersOf(rig.port);
      assert.equal(c.preDeliveryReviews, 1, "CASE D: the pre-delivery review RAN");
      assert.equal(c.preDeliveryRefusals, 0, "CASE D: the review did NOT refuse (the authority is current)");
      assert.equal(rig.deliveryCalls.length, 1, "CASE D: EXACTLY ONE delivery call");
      assert.equal(rig.transport.counters().sends, 1, "CASE D: EXACTLY ONE send");
      const recs = rig.transport.deliveryRecords();
      assert.equal(recs.length, 1, "CASE D: EXACTLY ONE delivery record");
      assert.equal(recs[0].recipient, LUCA_SENDER, "CASE D: the reply reached Luca (the destinatario effettivo)");
      assert.equal(recs[0].conversation, LUCA_CONV, "CASE D: the reply is addressed to the originating conversation");
      assert.equal(recs[0].body, ANSWER, "CASE D: the delivered body IS the generated answer");
    } finally {
      try { await rig.gw.stop(); } catch { /* already stopped */ }
      rig.provider.close();
      rig.transport.teardown();
      rmSync(rig.gwDir, { recursive: true, force: true });
      rmSync(rig.transportDir, { recursive: true, force: true });
    }
  }

  // ========================================================================
  // CASE E — THE LEDGER SETTLED: the delivery identity is ALREADY settled
  // on the E001 ledger — a settled delivery is NEVER delivered again.
  // ========================================================================
  {
    const rig = await buildRig({ preSettleSendId: predictedSendId });
    try {
      await runFlow(rig, { eventId: "w28-evt-E" });
      await waitFor(async () => ((await countersOf(rig.port)).preDeliveryRefusals as number) >= 1);
      const c = await countersOf(rig.port);
      assert.ok(((c.preDeliveryRefusalCodes as Record<string, number>)["P18-INGRESS-PRE-DELIVERY-LEDGER-SETTLED"] ?? 0) >= 1, "CASE E: the review refused with LEDGER-SETTLED (a settled delivery is NEVER delivered again)");
      assert.equal(rig.transport.counters().sends, 0, "CASE E: ZERO sends");
      assert.equal(rig.transport.deliveryRecords().length, 0, "CASE E: ZERO delivery records");
    } finally {
      try { await rig.gw.stop(); } catch { /* already stopped */ }
      rig.provider.close();
      rig.transport.teardown();
      rmSync(rig.gwDir, { recursive: true, force: true });
      rmSync(rig.transportDir, { recursive: true, force: true });
    }
  }
});
