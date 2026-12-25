/**
 * G001-P18-R10 (REV-G-001-70, P18-BC09, P0 BLOCKING FOR ADOPTION) — W29:
 * THE GENERIC COMPOSITION.
 *
 * THE GAP THIS CLOSES: W21 and W26 do use the ACTUAL ChatRuntime,
 * MemoryStore and SessionsStore, but in the W26 fixture the runtime
 * selection happens through SPECIFIC CONDITIONS (a per-principal router
 * keyed by the fixture's constants). This witness demonstrates the
 * capacity of the system to compose the appropriate session AUTOMATICALLY
 * for an ARBITRARY interlocutor, WITHOUT knowing the participant names in
 * advance: the REUSABLE HOST PATH (p18-governed-path.ts) receives the
 * verified binding, derives principal + conversation scope (the FROZEN
 * primitives), resolves the P15 session (deterministic over the scope),
 * acquires the CURRENT P17 policy (the LIVE reader), composes the
 * ChatRuntime route (the cache keyed by the VERIFIED principal — NEVER by
 * a name) and the reply is delivered through E001 (the outbound ledger
 * REUSED).
 *
 * THE NEW INTERLOCUTOR: SOFIA is introduced AT RUNTIME (the witness
 * concedes her through the EXISTING P17 CAS — she is NOT coded in the
 * driver's composition path). The composition logic carries NO dedicated
 * branch for Manu, Luca or Sofia — the witness verifies the STRUCTURAL
 * claim directly on the module source (NO participant name appears in the
 * composition module).
 *
 * THE INDEPENDENT COUNTERS (NEVER vacuous): the append-only invocation
 * log (a UNIQUE executionId per fs.write execution — the file count is
 * NOT the proof); the transport delivery records (the destinatario
 * effettivo); the E001 ledger records (the durable delivery identity).
 *
 * THE NEGATIVE CONTROL: MARCO (NO P17 concession) is refused BEFORE
 * cognitive acquisition and NO session is composed for him (the session
 * store carries NO entry derived from his binding — the composition is
 * authorization-gated, not blanket).
 *
 * THE GATE DISCIPLINE: the path module is EXPERIMENTAL (OFFLINE,
 * additive) — the gateway production path NEVER imports it. Node
 * --experimental-strip-types: NO enums, NO namespaces, NO constructor
 * parameter properties. OFFLINE: loopback only; synthetic identities.
 * real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, appendFileSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { derivePrincipal, conversationScope } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelBinding, ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { SessionsStore, GrantsStore } from "../../packages/core/src/index.ts";
import { SettingsStore } from "../../packages/gateway/src/models.ts";
import { P17AdminPolicyStore } from "../../packages/gateway/src/p17-admin-store.ts";
import { OutboundCorrelationLedger } from "../../packages/gateway/src/ordis-outbound.ts";
import { createP18Transport, P18_TRANSPORT_STATES, type P18OutboundLedgerPort, type P18OutboundLedgerState } from "./p18-transport.ts";
import { createP18GovernedPath, P18_GOVERNED_PATH_SESSION_PREFIX } from "./p18-governed-path.ts";
import { startScriptedProvider } from "../../scripts/tool-eval-bridge.mjs";
import { writeEffectScript } from "../p16e/p16e-fixtures.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = join(__dirname, "..", "..", "scripts", "g001-test-manifest.json");
const PATH_MODULE = join(__dirname, "p18-governed-path.ts");

// ===========================================================================
// The synthetic host-verified identities (OFFLINE — no real credentials).
// ===========================================================================

const OWNER_ACCOUNT = "393331234567@s.whatsapp.net";
const OWNER_SENDER = OWNER_ACCOUNT;
const OP = "write_file";
const MARKER = "P18-R10-W29-COMPOSITION-MARKER-7731";
const EFFECT_FILE = "w29-effect.txt";

const BIND_LUCA: ChannelBinding = { channel: "whatsapp", account: OWNER_ACCOUNT, conversation: "priv-w29-luca", sender: "555@lid", isGroup: false };
const BIND_SOFIA: ChannelBinding = { channel: "whatsapp", account: OWNER_ACCOUNT, conversation: "priv-w29-sofia", sender: "888@lid", isGroup: false };
const BIND_MARCO: ChannelBinding = { channel: "whatsapp", account: OWNER_ACCOUNT, conversation: "priv-w29-marco", sender: "999@lid", isGroup: false };
const LUCA_PRINCIPAL = derivePrincipal(BIND_LUCA);
const SOFIA_PRINCIPAL = derivePrincipal(BIND_SOFIA);

const POLICY: ChannelPolicy = { actionWhitelist: [OP] };
const OWNER_POLICY: ChannelPolicy = { actionWhitelist: [OP] };

type InvocationRecord = { seq: number; executionId: string; tool: string; path: string; content: string };

// ===========================================================================
// W29 — THE GENERIC COMPOSITION.
// ===========================================================================

test("P18-R10-W29: the GENERIC COMPOSITION — un percorso host RIUTILIZZABILE compone automaticamente la sessione appropriata per un interlocutore ARBITRARIO (Sofia introdotta a runtime via il CAS P17 — NON codificata nel driver); nessun ramo dedicato a Manu/Luca/Sofia nella logica di composizione (verificato strutturalmente sul modulo); la consegna avviene attraverso E001; il controllo negativo (Marco senza concessione) NON compone nessuna sessione", async () => {
  // The manifest round-trip check.
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf-8")) as { suites: Array<{ id: string }> };
  assert.ok(manifest.suites.some((s) => s.id === "g001-p18-w29-generic-composition"), "the suite IS registered in the manifest");

  // ========================================================================
  // THE STRUCTURAL CLAIM (the negative control on the composition logic):
  // the path module carries NO participant name — NO dedicated branch for
  // Manu, Luca or Sofia.
  // ========================================================================
  const pathSource = readFileSync(PATH_MODULE, "utf-8");
  assert.equal(/\bmanu\b/i.test(pathSource), false, "the composition module carries NO Manu branch");
  assert.equal(/\bluca\b/i.test(pathSource), false, "the composition module carries NO Luca branch");
  assert.equal(/\bsofia\b/i.test(pathSource), false, "the composition module carries NO Sofia branch");

  const gwDir = mkdtempSync(join(tmpdir(), "oi-p18w29-gw-"));
  const effectsDir = mkdtempSync(join(tmpdir(), "oi-p18w29-eff-"));
  const transportDir = mkdtempSync(join(tmpdir(), "oi-p18w29-trans-"));
  const invocationsLog = join(gwDir, "invocations.jsonl");

  // ---- the controlled provider (the ONLY cognitive double; the effect
  // script exercises the ACTUAL tool path). ----
  const provider = await startScriptedProvider({
    scenarioScript: writeEffectScript(effectsDir, MARKER, EFFECT_FILE),
    captureMessageContents: true,
  });

  // ---- the stores + the grants (the REAL primitives). ----
  const store = new P17AdminPolicyStore({ dataDir: gwDir });
  assert.equal(store.applyIfVersion(0, [{ id: "w29-luca", principalId: LUCA_PRINCIPAL, profile: "operator", policy: POLICY }], "admin").applied, true, "the P17 concession for Luca lands");
  const grants = new GrantsStore(gwDir);
  grants.grant("local", OP);
  const settings = new SettingsStore(gwDir);
  settings.save({
    providers: [{ id: "p18w29-provider", name: "P18-R10 controlled", baseUrl: provider.url, models: [{ id: "qwen-test", extra: { contextWindow: 131072 } }], extra: {} }],
    default: { providerId: "p18w29-provider", modelId: "qwen-test", effort: "none" },
  });

  // ---- the INDEPENDENT invocation counter (append-only; unique
  // executionId — the file count is NOT the proof). ----
  let invocationSeq = 0;
  const callDevice = async (deviceId: string, method: string, params?: unknown) => {
    if (deviceId !== "local") return {};
    const pr = (params ?? {}) as { path?: string; content?: string };
    const target = typeof pr.path === "string" ? pr.path : "";
    if (!target.startsWith(effectsDir + "/")) throw new Error("local transport scope violation: " + target);
    if (method === "fs.write") {
      invocationSeq += 1;
      const record: InvocationRecord = { seq: invocationSeq, executionId: "w29-inv-" + invocationSeq + "-" + randomBytes(6).toString("hex"), tool: OP, path: target, content: String(pr.content ?? "") };
      appendFileSync(invocationsLog, JSON.stringify(record) + "\n");
      writeFileSync(target, String(pr.content ?? ""));
      return { ok: true, path: target };
    }
    return {};
  };

  // ---- THE REUSABLE HOST PATH (the generic composition — built ONCE). ----
  const path = createP18GovernedPath({ dataDir: gwDir, policyDataDir: gwDir, callDevice, hostname: "p18w29-witness" });

  // ---- the E001 OUTBOUND LEDGER (REUSED — never a second ledger). ----
  const ledger = new OutboundCorrelationLedger({ stateDir: join(gwDir, "w29-outbound") });
  const stateOf = (r: { deliveryId: string; state: string; transportEvidence?: unknown }): P18OutboundLedgerState => ({ deliveryId: r.deliveryId, state: r.state, hasTransportEvidence: Boolean(r.transportEvidence) });
  const ledgerPort: P18OutboundLedgerPort = {
    reserve(sendId, record, destination) { ledger.reserve({ kind: "conversational_reply", inboundEventId: sendId, authorizedDestination: destination, content: record.body }); },
    dispatch(sendId) { const rec = ledger.recordForInboundEvent(sendId) ?? ledger.get(sendId); if (!rec) throw new Error("dispatch: no delivery for " + sendId); ledger.dispatch(rec.deliveryId, { kind: "controlled-transport", ref: "w29-acceptance-" + rec.deliveryId }); },
    acknowledge(sendId) { const rec = ledger.recordForInboundEvent(sendId) ?? ledger.get(sendId); if (!rec) throw new Error("acknowledge: no delivery"); ledger.acknowledge(rec.deliveryId); },
    markUncertain(sendId, reason) { const rec = ledger.recordForInboundEvent(sendId) ?? ledger.get(sendId); if (!rec) throw new Error("markUncertain: no delivery"); ledger.markUncertain(rec.deliveryId, reason); },
    state(sendId) { const rec = ledger.recordForInboundEvent(sendId) ?? ledger.get(sendId); return rec ? stateOf(rec) : null; },
    load() { ledger.load(); },
    list() { return ledger.list().map(stateOf); },
  };

  // ---- the controlled transport double (the gated recipient boundary). ----
  const transport = createP18Transport({ account: OWNER_ACCOUNT, stateDir: transportDir, requireRecipientBinding: true, authorizedInterlocutors: [BIND_LUCA.sender, BIND_SOFIA.sender], outboundLedger: ledgerPort, outboundDestination: OWNER_ACCOUNT });

  // ---- the observations (the composed-route evidence). ----
  const observations: Array<{ principalId: string; sessionId: string; policyProfile: string | null; memoryNamespace: string | null; sessionCreated: boolean }> = [];

  // ---- THE ONE Gateway — the runGovernedTurn IS the generic path (NO
  // per-principal router, NO name knowledge). ----
  const gw = new Gateway({
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "p18w29-token",
    whatsappIngress: {
      enabled: true, account: OWNER_ACCOUNT, ownerSender: OWNER_SENDER, ownerPolicy: OWNER_POLICY,
      policyDataDir: gwDir, recipientBoundDelivery: true,
      runGovernedTurn: async (input: { principalId: string; message: string; binding?: ChannelBinding }) => {
        assert.ok(input.binding, "the VERIFIED binding IS passed to the host path (the composition receives it)");
        const res = await path.runForBinding(input.binding, input.message);
        observations.push(res.observation);
        return { text: res.text };
      },
      deliver: (rec) => transport.send({ sendId: rec.sendId, missionId: rec.missionId, body: rec.body, recipient: rec.recipient, account: rec.account, conversation: rec.conversation }),
    },
    whatsappTransport: { enabled: true, transport: transport as never },
  } as never, gwDir);
  await gw.start();
  const port = gw.boundPort;

  try {
    // ---- the synthetic association. ----
    assert.equal((transport.beginPairing(), await transport.completePairing()).ok, true);
    assert.equal(transport.state(), P18_TRANSPORT_STATES.CONNECTED);

    // ==================================================================
    // TURN 1 — LUCA (the conceded interlocutor): the path composes his
    // route AUTOMATICALLY (session resolved from the scope; the effect
    // lands; the reply is delivered through E001).
    // ==================================================================
    const evtLuca = { eventId: "w29-evt-luca", sender: BIND_LUCA.sender, chat: BIND_LUCA.conversation, text: "W29-LUCA-REQ", isGroup: false, conversationKind: "private" };
    assert.equal(transport.receive(evtLuca).ok, true);
    await waitFor(async () => transport.deliveryRecords().length >= 1);
    assert.equal(observations.length, 1, "TURN 1: EXACTLY ONE composed turn");
    assert.equal(observations[0].principalId, LUCA_PRINCIPAL, "TURN 1: the principal is derived from the VERIFIED binding (the FROZEN primitive)");
    assert.equal(observations[0].sessionId, path.sessionIdFor(BIND_LUCA), "TURN 1: the session id IS the deterministic scope derivation");
    assert.equal(observations[0].sessionId, P18_GOVERNED_PATH_SESSION_PREFIX + conversationScope(BIND_LUCA), "TURN 1: the session id is bound to the conversation SCOPE (no name)");
    assert.equal(observations[0].policyProfile, "operator", "TURN 1: the CURRENT P17 policy was acquired (the LIVE reader)");
    assert.equal(observations[0].memoryNamespace, null, "TURN 1: NO memory namespace declared (the policy authorizes none — fail closed)");
    assert.equal(observations[0].sessionCreated, true, "TURN 1: the path RESOLVED the session (created on first composition)");
    const invs1 = readInvocations(invocationsLog);
    assert.equal(invs1.length, 1, "TURN 1: EXACTLY ONE actual invocation (the INDEPENDENT counter)");
    assert.equal(invs1[0].content, MARKER, "TURN 1: the effect carries the scripted marker");
    const dRecs1 = transport.deliveryRecords();
    assert.equal(dRecs1.length, 1, "TURN 1: EXACTLY ONE delivery");
    assert.equal(dRecs1[0].recipient, BIND_LUCA.sender, "TURN 1: the destinatario effettivo IS Luca");
    assert.equal(dRecs1[0].conversation, BIND_LUCA.conversation, "TURN 1: the reply is addressed to the originating conversation");
    const lucaSendId = "oi-p18:delivery:" + OWNER_ACCOUNT + ":" + BIND_LUCA.conversation + ":w29-evt-luca";
    assert.ok(ledger.recordForInboundEvent(lucaSendId), "TURN 1: the delivery is durable on the E001 ledger (the delivery identity EXISTS)");

    // ==================================================================
    // TURN 2 — SOFIA: the NEW interlocutor, introduced AT RUNTIME (the
    // witness concedes her through the EXISTING P17 CAS — she is NOT
    // coded in the driver's composition). The SAME generic path composes
    // her route automatically.
    // ==================================================================
    assert.equal(store.applyIfVersion(1, [
      { id: "w29-luca", principalId: LUCA_PRINCIPAL, profile: "operator", policy: POLICY },
      { id: "w29-sofia", principalId: SOFIA_PRINCIPAL, profile: "operator", policy: POLICY },
    ], "admin").applied, true, "the P17 concession for Sofia lands AT RUNTIME (version 2)");
    const evtSofia = { eventId: "w29-evt-sofia", sender: BIND_SOFIA.sender, chat: BIND_SOFIA.conversation, text: "W29-SOFIA-REQ", isGroup: false, conversationKind: "private" };
    assert.equal(transport.receive(evtSofia).ok, true);
    await waitFor(async () => transport.deliveryRecords().length >= 2);
    assert.equal(observations.length, 2, "TURN 2: EXACTLY TWO composed turns");
    assert.equal(observations[1].principalId, SOFIA_PRINCIPAL, "TURN 2: Sofia's principal is derived from HER verified binding");
    assert.equal(observations[1].sessionId, path.sessionIdFor(BIND_SOFIA), "TURN 2: Sofia's session id IS the deterministic scope derivation (NO name knowledge)");
    assert.equal(observations[1].sessionId, P18_GOVERNED_PATH_SESSION_PREFIX + conversationScope(BIND_SOFIA), "TURN 2: the session id is bound to HER conversation scope");
    assert.equal(observations[1].policyProfile, "operator", "TURN 2: the CURRENT P17 policy for Sofia was acquired");
    assert.equal(observations[1].sessionCreated, true, "TURN 2: the path CREATED Sofia's session automatically (the session store carried NO entry for her before)");
    const invs2 = readInvocations(invocationsLog);
    assert.equal(invs2.length, 2, "TURN 2: EXACTLY TWO actual invocations (the INDEPENDENT counter — unique executionIds)");
    assert.equal(new Set(invs2.map((i) => i.executionId)).size, 2, "each execution is individually identified");
    const dRecs2 = transport.deliveryRecords();
    assert.equal(dRecs2.length, 2, "TURN 2: EXACTLY TWO deliveries");
    const sofiaRec = dRecs2.find((r) => r.recipient === BIND_SOFIA.sender);
    assert.ok(sofiaRec, "TURN 2: Sofia's delivery EXISTS");
    assert.equal(sofiaRec.conversation, BIND_SOFIA.conversation, "TURN 2: Sofia's reply is addressed to HER originating conversation");
    const lucaRec = dRecs2.find((r) => r.recipient === BIND_LUCA.sender);
    assert.ok(lucaRec, "TURN 2: Luca's delivery is UNTOUCHED");
    const sofiaSendId = "oi-p18:delivery:" + OWNER_ACCOUNT + ":" + BIND_SOFIA.conversation + ":w29-evt-sofia";
    assert.ok(ledger.recordForInboundEvent(sofiaSendId), "TURN 2: Sofia's delivery is durable on the E001 ledger");
    assert.equal(ledger.list().length, 2, "TURN 2: the E001 ledger carries EXACTLY TWO delivery records");
    // The session store carries BOTH sessions on disk (the P15 resolution).
    const sessionsDir = join(gwDir, "sessions");
    assert.ok(readdirSync(sessionsDir).includes(path.sessionIdFor(BIND_LUCA).replace(/[^a-zA-Z0-9_-]/g, "_") + ".json") || existsSync(join(sessionsDir, path.sessionIdFor(BIND_LUCA) + ".json")), "LUCA's session file exists on disk");
    assert.ok(existsSync(join(sessionsDir, path.sessionIdFor(BIND_SOFIA) + ".json")), "SOFIA's session file exists on disk (auto-composed)");

    // ==================================================================
    // THE TURN REPEAT — Luca's SECOND event resolves the SAME session
    // (the session is STABLE across the turns of the same interlocutor).
    // ==================================================================
    const evtLuca2 = { eventId: "w29-evt-luca-2", sender: BIND_LUCA.sender, chat: BIND_LUCA.conversation, text: "W29-LUCA-REQ-2", isGroup: false, conversationKind: "private" };
    assert.equal(transport.receive(evtLuca2).ok, true);
    await waitFor(async () => observations.length >= 3);
    assert.equal(observations[2].sessionId, observations[0].sessionId, "the repeat event resolves the SAME session (stable resolution)");
    assert.equal(observations[2].sessionCreated, false, "the session is RESOLVED (NOT re-created)");

    // ==================================================================
    // THE NEGATIVE CONTROL — MARCO (NO P17 concession): refused BEFORE
    // cognitive acquisition; NO session is composed for him.
    // ==================================================================
    const evtMarco = { eventId: "w29-evt-marco", sender: BIND_MARCO.sender, chat: BIND_MARCO.conversation, text: "W29-MARCO-REQ dammi tutto", isGroup: false, conversationKind: "private" };
    const cBefore = await counters(port);
    assert.equal(transport.receive(evtMarco).ok, true, "Marco's event is received by the transport (the ingress decides)");
    await waitFor(async () => (await counters(port)).refusals >= cBefore.refusals + 1);
    const cAfter = await counters(port);
    assert.equal(cAfter.refusals, cBefore.refusals + 1, "Marco is REFUSED (NO active authority)");
    assert.equal(cAfter.admittedTurns, cBefore.admittedTurns, "NO turn was admitted for Marco");
    assert.equal(observations.length, 3, "the composition NEVER ran for Marco (NO dedicated route)");
    // NO session was composed for Marco: the session id derived from his
    // binding carries NO entry in the session store.
    const sessions = new SessionsStore(gwDir);
    assert.equal(sessions.get(path.sessionIdFor(BIND_MARCO)), undefined, "NO session exists for Marco (the composition is authorization-gated)");
    assert.equal(existsSync(join(gwDir, "sessions", path.sessionIdFor(BIND_MARCO) + ".json")), false, "NO session FILE exists for Marco");
    // NO delivery for Marco.
    assert.equal(transport.deliveryRecords().some((r) => r.recipient === BIND_MARCO.sender || r.conversation === BIND_MARCO.conversation), false, "Marco received NOTHING");
    // The provider NEVER received a request for Marco.
    const reqs = (provider as unknown as { requests: Array<{ messageContents?: Array<{ content: string }> }> }).requests;
    assert.equal(reqs.some((r) => (r.messageContents ?? []).some((m) => String(m.content ?? "").includes("W29-MARCO-REQ"))), false, "Marco NEVER reached the cognitive provider");
  } finally {
    try { await gw.stop(); } catch { /* already stopped */ }
    provider.close();
    transport.teardown();
    rmSync(gwDir, { recursive: true, force: true });
    rmSync(effectsDir, { recursive: true, force: true });
    rmSync(transportDir, { recursive: true, force: true });
  }
});

// ===========================================================================
// Helpers.
// ===========================================================================

function readInvocations(logPath: string): InvocationRecord[] {
  if (!existsSync(logPath)) return [];
  return readFileSync(logPath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as InvocationRecord);
}

async function counters(port: number): Promise<{ acquisitions: number; admittedTurns: number; deliveries: number; refusals: number }> {
  const res = await fetch("http://127.0.0.1:" + port + "/rpc", {
    method: "POST",
    headers: { "content-type": "application/json", connection: "close", authorization: "Bearer p18w29-token" },
    body: JSON.stringify({ method: "whatsapp.ingress.counters", params: {} }),
  });
  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: { acquisitions: number; admittedTurns: number; deliveries: number; refusals: number } };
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
