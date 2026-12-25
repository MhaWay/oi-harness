/**
 * G001-P18-R11 (REV-G-001-70, P18-BC10, P1 MIRATO) — W30: THE OWNER
 * IDENTITY + THE CONNECTION GENERATION.
 *
 * THE GAP THIS CLOSES: the binding was constructed even with accounts
 * that turned out to be "true by construction" (the binding account was
 * the host-configured string — NEVER verified against the authenticated
 * transport). The generation check applied ONLY when ev.generation was
 * numeric, and the generation persistence was best-effort.
 *
 * THE FIXES (P18-R11):
 *   1. the AUTHORITATIVE account origin is made EXPLICIT (the
 *      verifiedAccount probe — the authenticated transport / the
 *      associated session; a mismatch or a null result is refused);
 *   2. the verifiable generation is MANDATORY in the adoptable governed
 *      profile (the transport generationEnforcement + the seam
 *      mandatoryGeneration);
 *   3. generation missing or unreadable => prudent refusal;
 *   4. generation persistence failed => the new connection is NOT
 *      operationally published until the state is safe;
 *   5. the previous experimental compatibility stands ONLY in the
 *      declared legacy path (the gates ABSENT).
 *
 * THE CASES (each at the ACTUAL enforcement boundary):
 *   1. account associata + generazione corrente => AMMESSO;
 *   2. generazione precedente => RIFIUTATO;
 *   3. generazione assente => RIFIUTATO (transport + seam);
 *   4. connessione sostituita => vecchi eventi rifiutati (transport +
 *      seam);
 *   5. stato generazione corrotto => NESSUNA elevazione;
 *   6. persistenza fallita => connessione NON operativa;
 *   7. eco di una risposta OI => nessuna nuova missione;
 *   8. evento storico ambiguo => nessuna esecuzione automatica.
 *
 * THE GATE DISCIPLINE: verifiedAccount / mandatoryGeneration (seam +
 * gateway) e generationEnforcement (transport) sono ADDITIVE + GATED —
 * ABSENT => il percorso legacy dichiarato sta byte-identico. Node
 * --experimental-strip-types: NO enums, NO namespaces, NO constructor
 * parameter properties. OFFLINE: loopback only; synthetic identities.
 * real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, chmodSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
import { startScriptedProvider } from "../../scripts/tool-eval-bridge.mjs";

// ===========================================================================
// The synthetic host-verified identities (OFFLINE — no real credentials).
// ===========================================================================

const OWNER_ACCOUNT = "393331234567@s.whatsapp.net";
const OWNER_SENDER = OWNER_ACCOUNT;
const WRONG_ACCOUNT = "39999000000@s.whatsapp.net";
const LUCA_CONV = "priv-w30-luca";
const LUCA_SENDER = "555@lid";
const BIND_LUCA: ChannelBinding = { channel: "whatsapp", account: OWNER_ACCOUNT, conversation: LUCA_CONV, sender: LUCA_SENDER, isGroup: false };
const LUCA_PRINCIPAL = derivePrincipal(BIND_LUCA);
const LUCA_SESSION = "luca-w30-conversation";
const OP = "write_file";
const ANSWER = "W30-ANSWER";
const OWNER_POLICY: ChannelPolicy = { actionWhitelist: [OP] };
const LUCA_POLICY: ChannelPolicy = { actionWhitelist: [OP] };

async function waitFor(cond: () => boolean | Promise<boolean>, tries = 300): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("waitFor: condition not met within the budget");
}

interface Counters { acquisitions: number; admittedTurns: number; deliveries: number; refusals: number }
async function countersOf(port: number, token: string): Promise<Counters> {
  const res = await fetch("http://127.0.0.1:" + port + "/rpc", {
    method: "POST",
    headers: { "content-type": "application/json", connection: "close", authorization: "Bearer " + token },
    body: JSON.stringify({ method: "whatsapp.ingress.counters", params: {} }),
  });
  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: Counters };
  if (!body || body.ok !== true || !body.result) throw new Error("counters RPC failed");
  return body.result;
}

// ===========================================================================
// The rig factory (one governed interlocutor; the gate configuration is
// the parameter — the composition itself is GENERIC).
// ===========================================================================

async function buildRig(opts: {
  gwDir: string;
  transportDir: string;
  token: string;
  providerUrl: string;
  transportOpts: { generationEnforcement?: boolean };
  gateOpts: {
    mandatoryGeneration?: boolean;
    connectionGeneration?: () => number;
    verifiedAccount?: () => string | null;
    oiDeliveries?: () => readonly Array<{ sendId: string; missionId: string; chat: string; body: string }>;
    trustedConnection?: () => boolean;
  };
}): Promise<{ transport: ReturnType<typeof createP18Transport>; gw: Gateway; port: number; deliveryRecords: () => readonly P18DeliveryRecord[] }> {
  const { gwDir, transportDir, token } = opts;
  const store = new P17AdminPolicyStore({ dataDir: gwDir });
  assert.equal(store.applyIfVersion(0, [{ id: "w30-luca", principalId: LUCA_PRINCIPAL, profile: "operator", policy: LUCA_POLICY }], "admin").applied, true);
  const sessions = new SessionsStore(gwDir);
  sessions.create("Luca — P18-R11 W30 conversation", LUCA_SESSION);
  const memory = new MemoryStore(gwDir);
  const grants = new GrantsStore(gwDir);
  grants.grant("local", OP);
  const settings = new SettingsStore(gwDir);
  settings.save({
    providers: [{ id: "p18w30-provider-" + token, name: "P18-R11 controlled", baseUrl: opts.providerUrl, models: [{ id: "qwen-test", extra: { contextWindow: 131072 } }], extra: {} }],
    default: { providerId: "p18w30-provider-" + token, modelId: "qwen-test", effort: "none" },
  });
  const readDocument = p17LiveDocumentReader(gwDir);
  const seam = p17GovernedChannelSeam({ readDocument, binding: BIND_LUCA });
  const rt = new ChatRuntime({
    settings, sessions, memory, grants,
    callDevice: async () => ({}),
    contextMode: "oi",
    accountingAdapter: createDeterministicAccountingAdapter("calibrated"),
    host: () => ({ platform: "linux", arch: "x64", hostname: "p18w30-witness" }),
    broadcast: () => {},
    experimentalP14: { channel: seam },
  } as never) as ChatRuntime;
  const transport = createP18Transport({
    account: OWNER_ACCOUNT, stateDir: transportDir, requireRecipientBinding: true,
    authorizedInterlocutors: [LUCA_SENDER],
    ...(opts.transportOpts.generationEnforcement !== undefined ? { generationEnforcement: opts.transportOpts.generationEnforcement } : {}),
  });
  const gw = new Gateway({
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token,
    whatsappIngress: {
      enabled: true, account: OWNER_ACCOUNT, ownerSender: OWNER_SENDER, ownerPolicy: OWNER_POLICY,
      policyDataDir: gwDir, recipientBoundDelivery: true,
      runGovernedTurn: async (input: { principalId: string; message: string }) => {
        const out = await rt.chat(LUCA_SESSION, input.message, { principalId: input.principalId, governedContext: true } as never);
        return { text: String((out as { text?: string }).text ?? "") };
      },
      deliver: (rec) => transport.send({ sendId: rec.sendId, missionId: rec.missionId, body: rec.body, recipient: rec.recipient, account: rec.account, conversation: rec.conversation }),
      ...(opts.gateOpts.mandatoryGeneration !== undefined ? { mandatoryGeneration: opts.gateOpts.mandatoryGeneration } : {}),
      ...(opts.gateOpts.connectionGeneration !== undefined ? { connectionGeneration: opts.gateOpts.connectionGeneration } : {}),
      ...(opts.gateOpts.verifiedAccount !== undefined ? { verifiedAccount: opts.gateOpts.verifiedAccount } : {}),
      ...(opts.gateOpts.oiDeliveries !== undefined ? { oiDeliveries: opts.gateOpts.oiDeliveries } : {}),
      ...(opts.gateOpts.trustedConnection !== undefined ? { trustedConnection: opts.gateOpts.trustedConnection } : {}),
    },
    whatsappTransport: { enabled: true, transport: transport as never },
  } as never, gwDir);
  await gw.start();
  return { transport, gw, port: gw.boundPort, deliveryRecords: () => transport.deliveryRecords() };
}

// ===========================================================================
// W30 — THE OWNER IDENTITY + THE CONNECTION GENERATION.
// ===========================================================================

test("P18-R11-W30: l'identità proprietario e la generazione della connessione — account associato + generazione corrente => AMMESSO; generazione precedente => RIFIUTATO; generazione assente => RIFIUTATO (transport + seam); connessione sostituita => vecchi eventi rifiutati; stato generazione corrotto => NESSUNA elevazione; persistenza fallita => connessione NON operativa; eco di una risposta OI => nessuna nuova missione; evento storico ambiguo => nessuna esecuzione automatica", async () => {
  const provider = await startScriptedProvider({ scenarioScript: { sequence: [], finalAnswer: ANSWER }, captureMessageContents: true });
  const cleanupDirs: string[] = [];
  const cleanups: Array<() => Promise<void>> = [];
  try {
    // ======================================================================
    // RIG A — the FULL governed profile (transport generationEnforcement +
    // seam mandatoryGeneration + verifiedAccount + provenance registry).
    // ======================================================================
    {
      const gwDir = mkdtempSync(join(tmpdir(), "oi-p18w30a-gw-"));
      const transportDir = mkdtempSync(join(tmpdir(), "oi-p18w30a-trans-"));
      cleanupDirs.push(gwDir, transportDir);
      let fakeAccount = OWNER_ACCOUNT;
      const rig = await buildRig({
        gwDir, transportDir, token: "p18w30a-token", providerUrl: provider.url,
        transportOpts: { generationEnforcement: true },
        gateOpts: {
          mandatoryGeneration: true,
          connectionGeneration: () => rig0transport.connectionGeneration(),
          verifiedAccount: () => fakeAccount,
          trustedConnection: () => rig0transport.state() === P18_TRANSPORT_STATES.CONNECTED,
          oiDeliveries: () => rig0transport.deliveryRecords().map((d) => ({ sendId: d.sendId, missionId: d.missionId, chat: d.conversation, body: d.body })),
        },
      });
      // rig0transport is a forward reference resolved below (the same
      // transport instance the rig composes).
      var rig0transport = rig.transport;
      cleanups.push(async () => { try { await rig.gw.stop(); } catch { /* stopped */ } rig.transport.teardown(); });
      await rig.gw.start().catch(() => {}); // already started by buildRig
      const port = rig.port;

      // ---- CASE 1: account associato + generazione corrente => AMMESSO.
      assert.equal((rig.transport.beginPairing(), await rig.transport.completePairing()).ok, true);
      assert.equal(rig.transport.state(), P18_TRANSPORT_STATES.CONNECTED);
      const gen1 = rig.transport.connectionGeneration();
      assert.equal(gen1, 1, "the first pairing opens generation 1");
      const evt1 = { eventId: "w30a-evt-1", sender: LUCA_SENDER, chat: LUCA_CONV, text: "W30-A-TURN-1", isGroup: false, conversationKind: "private", generation: gen1 };
      assert.equal(rig.transport.receive(evt1).ok, true);
      await waitFor(async () => (await countersOf(port, "p18w30a-token")).admittedTurns >= 1);
      let c = await countersOf(port, "p18w30a-token");
      assert.equal(c.admittedTurns, 1, "CASE 1: the current-generation event is ADMITTED");
      assert.equal(c.deliveries, 1, "CASE 1: the reply is delivered");
      assert.equal(rig.deliveryRecords().length, 1, "CASE 1: the delivery record EXISTS (the destinatario effettivo)");

      // ---- CASE 2: generazione precedente => RIFIUTATO.
      const evt2 = { eventId: "w30a-evt-2", sender: LUCA_SENDER, chat: LUCA_CONV, text: "W30-A-TURN-2", isGroup: false, conversationKind: "private", generation: 0 };
      const r2 = rig.transport.receive(evt2);
      assert.equal(r2.ok, false, "CASE 2: the PREVIOUS-generation event is REFUSED");
      assert.equal(r2.code, "P18-TRANSPORT-STALE-GENERATION");
      c = await countersOf(port, "p18w30a-token");
      assert.equal(c.acquisitions, 1, "CASE 2: the stale event NEVER reaches the ingress (acquisitions frozen)");

      // ---- CASE 3: generazione assente => RIFIUTATO (transport level).
      const evt3 = { eventId: "w30a-evt-3", sender: LUCA_SENDER, chat: LUCA_CONV, text: "W30-A-TURN-3", isGroup: false, conversationKind: "private" };
      const r3 = rig.transport.receive(evt3);
      assert.equal(r3.ok, false, "CASE 3: the generation-agnostic event is REFUSED (the gated profile makes it MANDATORY)");
      assert.equal(r3.code, "P18-TRANSPORT-GENERATION-REQUIRED");

      // ---- CASE 5 (account origin): a WRONG authenticated account NEVER
      // derives authority (the binding account is NOT "true by
      // construction").
      fakeAccount = WRONG_ACCOUNT;
      const evt4 = { eventId: "w30a-evt-4", sender: LUCA_SENDER, chat: LUCA_CONV, text: "W30-A-TURN-4", isGroup: false, conversationKind: "private", generation: gen1 };
      assert.equal(rig.transport.receive(evt4).ok, true, "the transport receives the event (the seam decides)");
      await waitFor(async () => (await countersOf(port, "p18w30a-token")).refusals >= 1);
      c = await countersOf(port, "p18w30a-token");
      assert.equal(c.refusals, 1, "CASE 5: the WRONG-account event is REFUSED at the seam (ACCOUNT_ORIGIN_UNVERIFIED)");
      assert.equal(c.admittedTurns, 1, "CASE 5: NO turn was admitted for the wrong account");
      // The positive control: the CORRECT account is admitted (the check
      // is account-specific, not blanket).
      fakeAccount = OWNER_ACCOUNT;
      const evt5 = { eventId: "w30a-evt-5", sender: LUCA_SENDER, chat: LUCA_CONV, text: "W30-A-TURN-5", isGroup: false, conversationKind: "private", generation: gen1 };
      assert.equal(rig.transport.receive(evt5).ok, true);
      await waitFor(async () => (await countersOf(port, "p18w30a-token")).admittedTurns >= 2);
      c = await countersOf(port, "p18w30a-token");
      assert.equal(c.admittedTurns, 2, "CASE 5: the CORRECT account IS admitted (the boundary is real)");
      assert.equal(rig.deliveryRecords().length, 2, "CASE 5: the second reply is delivered");

      // ---- CASE 7: eco di una risposta OI => NESSUNA nuova missione.
      // The registry carries the ACTUAL OI-originated deliveries (the
      // transport delivery log). The re-injection of the delivered content
      // is a TRANSPORT ECHO => refused BEFORE cognitive acquisition.
      const delivered = rig.deliveryRecords()[0];
      const cBeforeEcho = await countersOf(port, "p18w30a-token");
      const reqsBeforeEcho = (provider as unknown as { requests: unknown[] }).requests.length;
      const evtEcho = { eventId: "w30a-evt-echo", sender: LUCA_SENDER, chat: LUCA_CONV, text: delivered.body, isGroup: false, conversationKind: "private", generation: gen1 };
      assert.equal(rig.transport.receive(evtEcho).ok, true, "the echo event is received by the transport (the ingress decides)");
      await waitFor(async () => (await countersOf(port, "p18w30a-token")).refusals >= cBeforeEcho.refusals + 1);
      c = await countersOf(port, "p18w30a-token");
      assert.equal(c.refusals, cBeforeEcho.refusals + 1, "CASE 7: the OI-reply echo is REFUSED (provenance)");
      assert.equal(c.admittedTurns, cBeforeEcho.admittedTurns, "CASE 7: NO new mission (admittedTurns frozen)");
      assert.equal((provider as unknown as { requests: unknown[] }).requests.length, reqsBeforeEcho, "CASE 7: NO request reached the provider (no new mission)");

      // ---- CASE 8: evento storico ambiguo => NESSUNA esecuzione
      // automatica (fromMe non correlato => AMBIGUOUS; history-sync =>
      // HISTORY_SYNC).
      const cBeforeAmb = await countersOf(port, "p18w30a-token");
      const evtAmb = { eventId: "w30a-evt-amb", sender: OWNER_SENDER, chat: LUCA_CONV, text: "storicone", isGroup: false, conversationKind: "private", generation: gen1, fromMe: true };
      assert.equal(rig.transport.receive(evtAmb).ok, true);
      await waitFor(async () => (await countersOf(port, "p18w30a-token")).refusals >= cBeforeAmb.refusals + 1);
      c = await countersOf(port, "p18w30a-token");
      assert.equal(c.refusals, cBeforeAmb.refusals + 1, "CASE 8: the ambiguous fromMe event is REFUSED (fromMe ALONE is NEVER sufficient)");
      assert.equal(c.admittedTurns, cBeforeAmb.admittedTurns, "CASE 8: NO automatic execution (admittedTurns frozen)");
      const cBeforeHist = await countersOf(port, "p18w30a-token");
      const evtHist = { eventId: "w30a-evt-hist", sender: LUCA_SENDER, chat: LUCA_CONV, text: "syncato", isGroup: false, conversationKind: "private", generation: gen1, historySync: true };
      assert.equal(rig.transport.receive(evtHist).ok, true);
      await waitFor(async () => (await countersOf(port, "p18w30a-token")).refusals >= cBeforeHist.refusals + 1);
      c = await countersOf(port, "p18w30a-token");
      assert.equal(c.refusals, cBeforeHist.refusals + 1, "CASE 8: the history-synced event is REFUSED");
      assert.equal(c.admittedTurns, cBeforeHist.admittedTurns, "CASE 8: NO automatic execution for the historical event");

      // ---- CASE 4: connessione sostituita => vecchi eventi rifiutati.
      const oldGen = rig.transport.connectionGeneration();
      const dis = rig.transport.disassociate();
      assert.equal(dis.ok, true, "the disassociation lands");
      const fresh = createP18Transport({ account: OWNER_ACCOUNT, stateDir: transportDir, requireRecipientBinding: true, generationEnforcement: true, authorizedInterlocutors: [LUCA_SENDER] });
      assert.equal((fresh.beginPairing(), await fresh.completePairing()).ok, true);
      assert.ok(fresh.connectionGeneration() > oldGen, "the fresh pairing opens a NEW generation");
      // The OLD-generation event on the NEW connection is REFUSED.
      const evtOld = { eventId: "w30a-evt-old", sender: LUCA_SENDER, chat: LUCA_CONV, text: "evento vecchio", isGroup: false, conversationKind: "private", generation: oldGen };
      const rOld = fresh.receive(evtOld);
      assert.equal(rOld.ok, false, "CASE 4: the OLD-generation event is REFUSED on the NEW connection");
      assert.equal(rOld.code, "P18-TRANSPORT-STALE-GENERATION");
      const cAfterReplace = await countersOf(port, "p18w30a-token");
      assert.equal(cAfterReplace.acquisitions, c.acquisitions, "CASE 4: the old event NEVER reaches the ingress");
      fresh.teardown();
    }

    // ======================================================================
    // RIG B — the SEAM-level generation enforcement (the transport WITHOUT
    // generationEnforcement — the declared legacy transport path; the seam
    // gate is the adoptable-profile enforcement).
    // ======================================================================
    {
      const gwDir = mkdtempSync(join(tmpdir(), "oi-p18w30b-gw-"));
      const transportDir = mkdtempSync(join(tmpdir(), "oi-p18w30b-trans-"));
      cleanupDirs.push(gwDir, transportDir);
      let currentGen = 1;
      const rig = await buildRig({
        gwDir, transportDir, token: "p18w30b-token", providerUrl: provider.url,
        transportOpts: {},
        gateOpts: { mandatoryGeneration: true, connectionGeneration: () => currentGen },
      });
      cleanups.push(async () => { try { await rig.gw.stop(); } catch { /* stopped */ } rig.transport.teardown(); });
      assert.equal((rig.transport.beginPairing(), await rig.transport.completePairing()).ok, true);
      const port = rig.port;

      // B1: the event with the CURRENT (probe-matched) generation is
      // admitted.
      const rb1 = rig.transport.receive({ eventId: "w30b-evt-1", sender: LUCA_SENDER, chat: LUCA_CONV, text: "W30-B-TURN-1", isGroup: false, conversationKind: "private", generation: 1 });
      assert.equal(rb1.ok, true);
      await waitFor(async () => (await countersOf(port, "p18w30b-token")).admittedTurns >= 1);
      assert.equal((await countersOf(port, "p18w30b-token")).admittedTurns, 1, "RIG B1: the probe-matched generation is ADMITTED");

      // B2: the generation-ABSENT event is REFUSED at the SEAM
      // (GENERATION_REQUIRED — prudent refusal).
      const cBeforeB2 = await countersOf(port, "p18w30b-token");
      const rb2 = rig.transport.receive({ eventId: "w30b-evt-2", sender: LUCA_SENDER, chat: LUCA_CONV, text: "W30-B-TURN-2", isGroup: false, conversationKind: "private" });
      assert.equal(rb2.ok, true, "the legacy transport path passes the event through (the seam decides)");
      await waitFor(async () => (await countersOf(port, "p18w30b-token")).refusals >= cBeforeB2.refusals + 1);
      const cB2 = await countersOf(port, "p18w30b-token");
      assert.equal(cB2.refusals, cBeforeB2.refusals + 1, "RIG B2: the generation-ABSENT event is REFUSED at the seam (prudent)");
      assert.equal(cB2.admittedTurns, cBeforeB2.admittedTurns, "RIG B2: NO turn was admitted");

      // B3: the connection was REPLACED (the probe now reports generation
      // 2) — the generation-1 event is REFUSED at the seam
      // (GENERATION_STALE).
      currentGen = 2;
      const cBeforeB3 = await countersOf(port, "p18w30b-token");
      const rb3 = rig.transport.receive({ eventId: "w30b-evt-3", sender: LUCA_SENDER, chat: LUCA_CONV, text: "W30-B-TURN-3", isGroup: false, conversationKind: "private", generation: 1 });
      assert.equal(rb3.ok, true, "the legacy transport path passes the event through (the seam decides)");
      await waitFor(async () => (await countersOf(port, "p18w30b-token")).refusals >= cBeforeB3.refusals + 1);
      const cB3 = await countersOf(port, "p18w30b-token");
      assert.equal(cB3.refusals, cBeforeB3.refusals + 1, "RIG B3: the STALE-generation event is REFUSED at the seam");
      assert.equal(cB3.admittedTurns, cBeforeB3.admittedTurns, "RIG B3: NO turn was admitted (the replaced connection NEVER delivers)");
    }

    // ======================================================================
    // RIG C — the CORRUPT generation state => NESSUNA elevazione.
    // ======================================================================
    {
      const transportDir = mkdtempSync(join(tmpdir(), "oi-p18w30c-trans-"));
      cleanupDirs.push(transportDir);
      // The corrupt generation state (present but unreadable).
      writeFileSync(join(transportDir, "p18-generation.json"), "corruzione{{{", { mode: 0o600 });
      const strict = createP18Transport({ account: OWNER_ACCOUNT, stateDir: transportDir, generationEnforcement: true });
      cleanups.push(async () => { strict.teardown(); });
      assert.equal(strict.beginPairing().ok, true, "RIG C: the pairing can be ARMED");
      const cp = await strict.completePairing();
      assert.equal(cp.ok, false, "RIG C: the corrupt generation state REFUSES the pairing completion (NO elevation)");
      assert.equal(cp.code, "P18-TRANSPORT-GENERATION-STATE-CORRUPT");
      assert.notEqual(strict.state(), P18_TRANSPORT_STATES.CONNECTED, "RIG C: the connection is NOT operational (no elevation)");
      // The declared legacy path (the gate ABSENT) stands byte-identically.
      const legacy = createP18Transport({ account: OWNER_ACCOUNT, stateDir: transportDir });
      cleanups.push(async () => { legacy.teardown(); });
      assert.equal(legacy.beginPairing().ok, true);
      assert.equal((await legacy.completePairing()).ok, true, "RIG C: the legacy path (the gate ABSENT) is UNAFFECTED (the compatibility stands ONLY there)");
    }

    // ======================================================================
    // RIG D — the generation persistence FAILED => the new connection is
    // NOT operationally published.
    // ======================================================================
    {
      const transportDir = mkdtempSync(join(tmpdir(), "oi-p18w30d-trans-"));
      cleanupDirs.push(transportDir);
      // A VALID but READ-ONLY generation file (the write fails — the
      // persistence failure).
      const genFile = join(transportDir, "p18-generation.json");
      writeFileSync(genFile, JSON.stringify({ generation: 0 }), { mode: 0o600 });
      chmodSync(genFile, 0o400);
      const t = createP18Transport({ account: OWNER_ACCOUNT, stateDir: transportDir, generationEnforcement: true });
      cleanups.push(async () => { t.teardown(); try { chmodSync(genFile, 0o600); } catch { /* gone */ } });
      assert.equal(t.beginPairing().ok, true, "RIG D: the pairing can be ARMED");
      const cp = await t.completePairing();
      assert.equal(cp.ok, false, "RIG D: the FAILED generation persistence REFUSES the pairing completion");
      assert.equal(cp.code, "P18-TRANSPORT-GENERATION-PERSIST-FAILED");
      assert.notEqual(t.state(), P18_TRANSPORT_STATES.CONNECTED, "RIG D: the connection is NOT operationally published");
      assert.equal(t.connectionGeneration(), 0, "RIG D: the generation is ROLLED BACK (the state is safe)");
      // The transport is NOT operational: an event is refused (the state
      // gate).
      const r = t.receive({ eventId: "w30d-evt-1", sender: LUCA_SENDER, chat: LUCA_CONV, text: "x", isGroup: false, conversationKind: "private", generation: 1 });
      assert.equal(r.ok, false, "RIG D: the non-operational connection NEVER receives events");
    }
  } finally {
    for (const fn of cleanups) { try { await fn(); } catch { /* best-effort */ } }
    provider.close();
    for (const d of cleanupDirs) { try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } }
  }
});
