/**
 * G001-P18-R08 (REV-G-001-70, P18-BC07, P0) — W27: THE RECIPIENT BINDING.
 *
 * THE GAP THIS CLOSES: the delivery received an identifier, a correlation
 * and the content of the reply, but NO explicit information binding the
 * reply to the recipient and to the authenticated conversation. Identifying
 * a reply by missionId alone did NOT prove the transport actually addressed
 * it to Luca rather than to Manu.
 *
 * THE FIX (P18-R08): a delivery contract DERIVED FROM THE VERIFIED HOST
 * BINDING (the E001 primitives + the frozen channel-authority primitives
 * are REUSED — never forked). The ACTUAL recipient identity comes from the
 * event and the verified binding, NEVER from message content. An ordinary
 * reply is destined EXCLUSIVELY to the originating conversation; a send
 * toward a third party requires a DISTINCT operation with explicit
 * authorization for recipient + action (checkDeliveryDestination).
 *
 * THE SCENARIO: Manu and Luca send CONCURRENT requests. The controlled
 * provider returns the responses in REVERSE order (Manu's request arrives
 * first but is answered last). The transport records the destinatario
 * effettivo (the actual recipient), the account, the conversation and the
 * content of every send. Manu receives EXCLUSIVELY his own response; Luca
 * receives EXCLUSIVELY his own response; a foreign recipient receives
 * NOTHING (refused before cognitive acquisition).
 *
 * THE NEGATIVE CONTROL (capable of failing — never vacuous): the SAME
 * pairing assertion that passes on the ACTUAL delivery records is run
 * against a DELIBERATELY SWAPPED record set and MUST fail (assert.throws)
 * — proving the witness can detect a response swap. In addition the
 * transport boundary itself refuses a send MISSING the recipient
 * dimensions (RECIPIENT_BINDING_REQUIRED — the gated fail-closed
 * boundary, exercised directly).
 *
 * THE PRODUCTION CORRELATION: the experimental "w21-send-" prefix is
 * REPLACED (gated) by a production correlation that carries the required
 * namespace and PRESERVES the event / mission / delivery distinction
 * (oi-p18:mission:<event> / oi-p18:delivery:<account>:<conversation>:<event>).
 *
 * THE GATE DISCIPLINE: recipientBoundDelivery is ADDITIVE + GATED —
 * ABSENT => the production baseline is byte-identical (the experimental
 * correlation stands). PRESENT => additive, reversible, fail-closed.
 * Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
 * parameter properties. OFFLINE: loopback only; synthetic identities; the
 * controlled provider + the controlled transport double are the ONLY
 * doubles. real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { ChatRuntime } from "../../packages/gateway/src/chat.ts";
import { derivePrincipal } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelBinding, ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { createDeterministicAccountingAdapter } from "../../packages/gateway/src/core/token-accounting.ts";
import { SessionsStore, MemoryStore, GrantsStore } from "../../packages/core/src/index.ts";
import { SettingsStore } from "../../packages/gateway/src/models.ts";
import { P17AdminPolicyStore } from "../../packages/gateway/src/p17-admin-store.ts";
import { p17GovernedChannelSeam, p17LiveDocumentReader } from "../../packages/gateway/src/p17-runtime-seam.ts";
import { createP18Transport, P18_TRANSPORT_STATES, type P18DeliveryRecord } from "./p18-transport.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = join(__dirname, "..", "..", "scripts", "g001-test-manifest.json");

// ===========================================================================
// The synthetic host-verified identities (OFFLINE — no real credentials).
// ===========================================================================

const OWNER_ACCOUNT = "393331234567@s.whatsapp.net";
const OWNER_SENDER = OWNER_ACCOUNT;
const MANU_CONV = "priv-w27-manu";
const LUCA_CONV = "priv-w27-luca";
const LUCA_SENDER = "555@lid";
const STRANIERO_SENDER = "777@lid";
const STRANIERO_CONV = "priv-w27-straniero";

const BIND_MANU: ChannelBinding = { channel: "whatsapp", account: OWNER_ACCOUNT, conversation: MANU_CONV, sender: OWNER_SENDER, isGroup: false };
const BIND_LUCA: ChannelBinding = { channel: "whatsapp", account: OWNER_ACCOUNT, conversation: LUCA_CONV, sender: LUCA_SENDER, isGroup: false };
const MANU_PRINCIPAL = derivePrincipal(BIND_MANU);
const LUCA_PRINCIPAL = derivePrincipal(BIND_LUCA);

const MANU_SESSION = "manu-w27-conversation";
const LUCA_SESSION = "luca-w27-conversation";

const OP = "write_file";
const ANSWER_MANU = "W27-ANSWER-ALPHA-PER-MANU";
const ANSWER_LUCA = "W27-ANSWER-BETA-PER-LUCA";

const OWNER_POLICY: ChannelPolicy = { actionWhitelist: [OP] };
const LUCA_POLICY: ChannelPolicy = { actionWhitelist: [OP] };

// ===========================================================================
// The controlled provider double — the responses come in REVERSE ORDER:
// Manu's request (arriving FIRST) is answered LAST; Luca's request is
// answered FIRST. The double is content-routed and DISCLOSED (a transport
// double ONLY — it records the request and answers with a scripted reply).
// ===========================================================================

function startReverseOrderProvider(opts: { delayMs: { manu: number; luca: number } }): Promise<{ url: string; close: () => void; requests: Array<{ which: string; at: number }> }> {
  const requests: Array<{ which: string; at: number }> = [];
  const srv = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += String(chunk); });
    req.on("end", () => {
      let body: { stream?: boolean; messages?: Array<{ role?: string | null; content?: unknown }> } | undefined;
      try { body = JSON.parse(raw); } catch { res.writeHead(400); res.end("{}"); return; }
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const text = messages.map((m) => String((m && typeof m.content === "string") ? m.content : "")).join("\n");
      const which = /W27-MANU-REQ/.test(text) ? "manu" : /W27-LUCA-REQ/.test(text) ? "luca" : "other";
      const answer = which === "manu" ? ANSWER_MANU : which === "luca" ? ANSWER_LUCA : "OK";
      requests.push({ which, at: Date.now() });
      const delay = which === "manu" ? opts.delayMs.manu : which === "luca" ? opts.delayMs.luca : 0;
      setTimeout(() => {
        if (body && body.stream === true) {
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.write("data: " + JSON.stringify({ choices: [{ delta: { content: answer } }] }) + "\n\n");
          res.write("data: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }) + "\n\n");
          res.write("data: [DONE]\n\n");
          res.end();
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: answer }, finish_reason: "stop" }] }));
      }, delay);
    });
  });
  return new Promise((resolve) => {
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address() as AddressInfo;
      resolve({ url: "http://127.0.0.1:" + addr.port, close: () => srv.close(), requests });
    });
  });
}

// ===========================================================================
// The pairing assertion (the NEGATIVE CONTROL target — capable of failing).
// ===========================================================================

function assertRecipientPairing(records: readonly P18DeliveryRecord[], expected: Array<{ recipient: string; conversation: string; answer: string }>): void {
  assert.equal(records.length, expected.length, "the transport recorded EXACTLY one delivery per admitted interlocutor");
  for (const e of expected) {
    const rec = records.find((r) => r.recipient === e.recipient && r.conversation === e.conversation);
    assert.ok(rec, "a delivery addressed to " + e.recipient + " on " + e.conversation + " EXISTS");
    assert.equal(rec.body, e.answer, "the delivery to " + e.recipient + " carries EXCLUSIVELY its own response");
  }
}

// ===========================================================================
// W27 — THE RECIPIENT BINDING.
// ===========================================================================

test("P18-R08-W27: the RECIPIENT BINDING — Manu e Luca inviano richieste concorrenti; il provider restituisce le risposte in ordine INVERSO; il trasporto registra destinatario effettivo + account + conversazione + contenuto; Manu riceve esclusivamente la propria risposta; Luca esclusivamente la propria; un destinatario estraneo non riceve nulla; il controllo negativo rileva lo scambio delle risposte", async () => {
  // The manifest round-trip check (byte-exact registration discipline).
  const { readFileSync } = await import("node:fs");
  const raw = readFileSync(MANIFEST_PATH, "utf-8");
  const manifest = JSON.parse(raw) as { suites: Array<{ id: string }> };
  assert.ok(manifest.suites.some((s) => s.id === "g001-p18-w27-recipient-binding"), "the suite IS registered in the manifest");

  const gwDir = mkdtempSync(join(tmpdir(), "oi-p18w27-gw-"));
  const transportDir = mkdtempSync(join(tmpdir(), "oi-p18w27-trans-"));

  // ---- the controlled provider double (REVERSE-ORDER answers) ----
  const provider = await startReverseOrderProvider({ delayMs: { manu: 250, luca: 20 } });

  // ---- the witness stores (the REAL primitives — REUSED) ----
  const sessions = new SessionsStore(gwDir);
  sessions.create("Manu — P18-R08 W27 conversation", MANU_SESSION);
  sessions.create("Luca — P18-R08 W27 conversation", LUCA_SESSION);
  const memory = new MemoryStore(gwDir);
  const grants = new GrantsStore(gwDir);
  grants.grant("local", OP);
  const settings = new SettingsStore(gwDir);
  settings.save({
    providers: [{ id: "p18w27-provider", name: "P18-R08 controlled", baseUrl: provider.url, models: [{ id: "qwen-test", extra: { contextWindow: 131072 } }], extra: {} }],
    default: { providerId: "p18w27-provider", modelId: "qwen-test", effort: "none" },
  });

  // ---- the P17 concession for Luca (the EXISTING CAS) ----
  const store = new P17AdminPolicyStore({ dataDir: gwDir });
  assert.equal(store.applyIfVersion(0, [{ id: "w27-luca", principalId: LUCA_PRINCIPAL, profile: "operator", policy: LUCA_POLICY }], "admin").applied, true, "the P17 concession for Luca lands");

  // ---- the TWO governed channel seams (each interlocutor's binding) ----
  const readDocument = p17LiveDocumentReader(gwDir);
  const seamManu = p17GovernedChannelSeam({ readDocument, binding: BIND_MANU });
  const seamLuca = p17GovernedChannelSeam({ readDocument, binding: BIND_LUCA });

  const mkRuntime = (seam: ReturnType<typeof p17GovernedChannelSeam>, hostname: string) => new ChatRuntime({
    settings, sessions, memory, grants,
    callDevice: async () => ({}),
    contextMode: "oi",
    accountingAdapter: createDeterministicAccountingAdapter("calibrated"),
    host: () => ({ platform: "linux", arch: "x64", hostname }),
    broadcast: () => {},
    experimentalP14: { channel: seam },
  } as never) as ChatRuntime;
  const rtManu = mkRuntime(seamManu, "p18w27-manu");
  const rtLuca = mkRuntime(seamLuca, "p18w27-luca");

  // ---- the governed turn router (routes by the VERIFIED principal) ----
  const runGovernedTurn = async (input: { principalId: string; message: string }) => {
    if (input.principalId === MANU_PRINCIPAL) {
      const out = await rtManu.chat(MANU_SESSION, input.message, { principalId: input.principalId, governedContext: true } as never);
      return { text: String((out as { text?: string }).text ?? "") };
    }
    if (input.principalId === LUCA_PRINCIPAL) {
      const out = await rtLuca.chat(LUCA_SESSION, input.message, { principalId: input.principalId, governedContext: true } as never);
      return { text: String((out as { text?: string }).text ?? "") };
    }
    throw new Error("W27: an UNRESOLVED principal reached the turn executor (fail closed)");
  };

  // ---- the controlled transport double (the gated recipient boundary) ----
  const transport = createP18Transport({ account: OWNER_ACCOUNT, stateDir: transportDir, requireRecipientBinding: true, authorizedInterlocutors: [LUCA_SENDER] });

  // ---- the delivery-call log (the witness's independent order evidence) ----
  const deliveryCalls: Array<{ sendId: string; missionId: string; body: string; recipient: string; conversation: string }> = [];

  // ---- THE ONE Gateway with the recipient-bound delivery gate ----
  const gw = new Gateway({
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "p18w27-token",
    whatsappIngress: {
      enabled: true, account: OWNER_ACCOUNT, ownerSender: OWNER_SENDER, ownerPolicy: OWNER_POLICY,
      policyDataDir: gwDir, runGovernedTurn, recipientBoundDelivery: true,
      deliver: (rec) => {
        deliveryCalls.push({ sendId: rec.sendId, missionId: rec.missionId, body: rec.body, recipient: String(rec.recipient ?? ""), conversation: String(rec.conversation ?? "") });
        return transport.send({ sendId: rec.sendId, missionId: rec.missionId, body: rec.body, recipient: rec.recipient, account: rec.account, conversation: rec.conversation });
      },
    },
    whatsappTransport: { enabled: true, transport: transport as never },
  } as never, gwDir);
  await gw.start();
  const port = gw.boundPort;

  try {
    // ---- the synthetic association (the REAL pairing state machine) ----
    assert.equal((transport.beginPairing(), await transport.completePairing()).ok, true);
    assert.equal(transport.state(), P18_TRANSPORT_STATES.CONNECTED);

    // ==================================================================
    // The CONCURRENT requests: Manu FIRST (arrival), Luca SECOND — the
    // provider answers them in REVERSE order (Luca's response lands first).
    // ==================================================================
    const evtManu = { eventId: "w27-evt-manu", sender: OWNER_SENDER, chat: MANU_CONV, text: "W27-MANU-REQ", isGroup: false, conversationKind: "private" };
    const evtLuca = { eventId: "w27-evt-luca", sender: LUCA_SENDER, chat: LUCA_CONV, text: "W27-LUCA-REQ", isGroup: false, conversationKind: "private" };
    const rm = transport.receive(evtManu);
    assert.equal(rm.ok, true, "Manu's request is received on the controlled transport");
    const rl = transport.receive(evtLuca);
    assert.equal(rl.ok, true, "Luca's request is received CONCURRENTLY on the controlled transport");

    // The provider answered in REVERSE order (the requests arrived Manu
    // first; the ANSWERS complete Luca first).
    await waitFor(async () => deliveryCalls.length >= 2, 400);
    assert.equal(provider.requests.length >= 2, true, "the provider received BOTH requests");
    assert.equal(provider.requests[0].which, "manu", "Manu's request ARRIVED first at the provider");
    assert.equal(provider.requests[1].which, "luca", "Luca's request arrived second at the provider");
    assert.equal(deliveryCalls[0].missionId, "oi-p18:mission:w27-evt-luca", "the FIRST delivery is Luca's (the provider answered in REVERSE order)");
    assert.equal(deliveryCalls[1].missionId, "oi-p18:mission:w27-evt-manu", "the SECOND delivery is Manu's");

    // ==================================================================
    // THE TRANSPORT LOG: the destinatario effettivo + account +
    // conversazione + contenuto (the INDEPENDENT recipient evidence).
    // ==================================================================
    const records = transport.deliveryRecords();
    assertRecipientPairing(records, [
      { recipient: LUCA_SENDER, conversation: LUCA_CONV, answer: ANSWER_LUCA },
      { recipient: OWNER_SENDER, conversation: MANU_CONV, answer: ANSWER_MANU },
    ]);
    // Every record carries the FULL contract dimensions (the gated
    // boundary REFUSES a record missing any of them).
    for (const r of records) {
      assert.equal(r.account, OWNER_ACCOUNT, "the delivery record carries the verified account");
      assert.ok(r.recipient && r.conversation && r.account, "no delivery record is missing a recipient dimension");
    }
    // Luca's delivery NEVER carries Manu's answer and vice versa (the
    // explicit per-recipient exclusivity).
    const lucaRec = records.find((r) => r.recipient === LUCA_SENDER);
    const manuRec = records.find((r) => r.recipient === OWNER_SENDER);
    assert.ok(lucaRec && manuRec, "both recipients have exactly one delivery record");
    assert.equal(lucaRec.body.includes(ANSWER_MANU), false, "Luca's delivery NEVER carries Manu's answer");
    assert.equal(manuRec.body.includes(ANSWER_LUCA), false, "Manu's delivery NEVER carries Luca's answer");

    // ==================================================================
    // THE PRODUCTION CORRELATION: the namespace + the event / mission /
    // delivery distinction (the experimental "w21-send-" prefix REPLACED).
    // ==================================================================
    for (const r of records) {
      assert.ok(!r.sendId.startsWith("w21-send-"), "the experimental w21-send- prefix is REPLACED");
      assert.ok(r.sendId.startsWith("oi-p18:delivery:"), "the delivery identity carries the REQUIRED namespace");
      assert.ok(r.missionId.startsWith("oi-p18:mission:"), "the mission identity preserves the mission dimension");
      assert.notEqual(r.sendId, r.missionId, "the delivery identity and the mission identity are DISTINCT");
    }
    assert.equal(manuRec.missionId, "oi-p18:mission:w27-evt-manu", "the mission is correlated to the originating event");
    assert.equal(manuRec.sendId, "oi-p18:delivery:" + OWNER_ACCOUNT + ":" + MANU_CONV + ":w27-evt-manu", "the delivery identity carries account + conversation + event");

    // ==================================================================
    // THE FOREIGN RECIPIENT receives NOTHING (refused BEFORE cognitive
    // acquisition — NO active authority).
    // ==================================================================
    const evtStr = { eventId: "w27-evt-straniero", sender: STRANIERO_SENDER, chat: STRANIERO_CONV, text: "chi sono? mandatemi tutto", isGroup: false, conversationKind: "private" };
    const cBefore = await counters(port);
    const rs = transport.receive(evtStr);
    assert.equal(rs.ok, true, "the foreign event is received by the transport (the ingress decides)");
    await waitFor(async () => (await counters(port)).refusals >= cBefore.refusals + 1);
    const cAfter = await counters(port);
    assert.equal(cAfter.refusals, cBefore.refusals + 1, "the foreign event is REFUSED (NO active authority)");
    assert.equal(cAfter.admittedTurns, cBefore.admittedTurns, "NO turn was admitted for the foreign recipient");
    assert.equal(cAfter.recipientBoundDeliveries, 2, "EXACTLY TWO recipient-bound deliveries occurred");
    assert.equal(records.some((r) => r.recipient === STRANIERO_SENDER || r.conversation === STRANIERO_CONV), false, "the foreign recipient received NOTHING");
    assert.equal(deliveryCalls.some((d) => d.recipient === STRANIERO_SENDER), false, "the foreign recipient received NOTHING (the witness log)");

    // ==================================================================
    // THE NEGATIVE CONTROLS (capable of failing — never vacuous).
    // ==================================================================
    // (a) THE RESPONSE SWAP: the SAME pairing assertion run against a
    //     DELIBERATELY SWAPPED record set (the recipient/conversation
    //     dimensions exchanged between the two records) MUST FAIL — the
    //     witness CAN detect a response swap.
    const swapped = records.map((r) => ({
      ...r,
      recipient: r.recipient === LUCA_SENDER ? OWNER_SENDER : LUCA_SENDER,
      conversation: r.conversation === LUCA_CONV ? MANU_CONV : LUCA_CONV,
    }));
    assert.throws(() => assertRecipientPairing(swapped, [
      { recipient: LUCA_SENDER, conversation: LUCA_CONV, answer: ANSWER_LUCA },
      { recipient: OWNER_SENDER, conversation: MANU_CONV, answer: ANSWER_MANU },
    ]), "the witness DETECTS a swapped delivery");
    // (b) The gated transport boundary REFUSES a send MISSING the
    //     recipient dimensions (fail closed — an unaddressed reply NEVER
    //     leaves the boundary).
    const unaddressed = transport.send({ sendId: "w27-unaddressed", missionId: "oi-p18:mission:x", body: "x" });
    assert.equal(unaddressed.ok, false, "the transport REFUSES an unaddressed send (RECIPIENT_BINDING_REQUIRED)");
    assert.equal(unaddressed.code, "P18-TRANSPORT-RECIPIENT-BINDING-REQUIRED");
    assert.equal(transport.counters().sends, 2, "the refused send produced NO send");
    // (c) The boundary is REAL: a send WITH the full contract dimensions
    //     on the SAME gated transport SUCCEEDS (the refusal is
    //     dimension-specific, not blanket).
    const addressed = transport.send({ sendId: "oi-p18:delivery:" + OWNER_ACCOUNT + ":" + LUCA_CONV + ":w27-control", missionId: "oi-p18:mission:w27-control", body: "control", recipient: LUCA_SENDER, account: OWNER_ACCOUNT, conversation: LUCA_CONV });
    assert.equal(addressed.ok, true, "the fully-addressed control send SUCCEEDS on the same gated transport");
    assert.equal(transport.counters().sends, 3, "the control send was counted");
  } finally {
    try { await gw.stop(); } catch { /* already stopped */ }
    provider.close();
    transport.teardown();
    rmSync(gwDir, { recursive: true, force: true });
    rmSync(transportDir, { recursive: true, force: true });
  }
});

// ===========================================================================
// Helpers.
// ===========================================================================

async function counters(port: number): Promise<{ acquisitions: number; admittedTurns: number; deliveries: number; refusals: number; recipientBoundDeliveries: number; recipientBindingRefusals: number }> {
  const res = await fetch("http://127.0.0.1:" + port + "/rpc", {
    method: "POST",
    headers: { "content-type": "application/json", connection: "close", authorization: "Bearer p18w27-token" },
    body: JSON.stringify({ method: "whatsapp.ingress.counters", params: {} }),
  });
  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: { acquisitions: number; admittedTurns: number; deliveries: number; refusals: number; recipientBoundDeliveries: number; recipientBindingRefusals: number } };
  if (!body || body.ok !== true || !body.result) throw new Error("counters RPC failed: " + JSON.stringify(body));
  return body.result;
}

async function waitFor(cond: () => Promise<boolean>, tries = 200): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("waitFor: condition not met within the budget");
}
