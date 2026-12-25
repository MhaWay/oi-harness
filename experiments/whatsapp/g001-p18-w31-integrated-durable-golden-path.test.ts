/**
 * G001-P18-R12 (REV-G-001-70, P18-BC11, P1 FINAL GATE) — W31: THE
 * INTEGRATED DURABLE COMPOSITION (THE DEFINITIVE GOLDEN PATH).
 *
 * THE GAP THIS CLOSES: durable dedup, outbound ledger, connection
 * verification and echo prevention must be ACTUALLY composed together —
 * they must NOT become four independent options the Gateway can
 * accidentally omit while declaring itself governed.
 *
 * THE CHAIN (ONE Gateway configured in the FULL governed profile — every
 * gate composed ONCE; each step directly observed):
 *   1. Associazione sintetica (the controlled transport pairing — the REAL
 *      state machine; the generation is persisted).
 *   2. Manu autorizza Luca dalla dashboard (the concession rides the
 *      EXISTING P17 CAS — the SAME authoritative primitive the dashboard
 *      editor consumes; the DISK bytes are the enforcement boundary).
 *   3. Luca invia un evento (the controlled transport — the ONLY
 *      transport boundary; the event carries the connection generation).
 *   4. La sessione corretta viene risolta (the GENERIC host path — R10 —
 *      derives principal + scope + session from the VERIFIED binding; the
 *      session is deterministic over the scope — NO name knowledge).
 *   5. ChatRuntime esegue un effetto autorizzato (the REAL fs.write via
 *      the controlled device; the INDEPENDENT append-only invocation
 *      counter is the proof — the file count is NOT).
 *   6. La risposta viene inviata al destinatario verificato (the
 *      recipient contract derived from the VERIFIED binding; the
 *      destinatario effettivo + account + conversazione + contenuto are
 *      recorded by the transport; the delivery rides the E001 outbound
 *      ledger — the AUTHORITATIVE durable outbox).
 *   7. Il trasporto riconsegna il medesimo evento (the LOCAL dedup
 *      optimization — NO second mission).
 *   8. Il Gateway viene riavviato sullo stesso stato (a FRESH transport +
 *      a FRESH E001 lifecycle instance over the SAME directories; the
 *      session is RESTORED from the persisted state).
 *   9. L'evento viene riconsegnato nuovamente (the E001 lifecycle answers
 *      a DURABLE dedup HIT: NO second mission / NO second effect / NO
 *      second blind delivery — E-CE07).
 *  10. Manu revoca Luca (the EXISTING P17 CAS revocation; the DISK
 *      bytes: version -> 2, the record REMOVED).
 *  11. Luca richiede una nuova operazione (a NEW event on the SAME
 *      conversation) => the operation is REFUSED BEFORE cognitive
 *      acquisition (the LIVE resolution finds NO active authority).
 *  12. UN SECONDO RIADVIO (the revocation SURVIVES the restart — the
 *      DURABLE document is the authority; NO implicit re-enablement:
 *      RESURRECTIONS = 0).
 *
 * THE EXPECTED RESULTS (the contract's verbatim tally):
 *   - Missioni originate dall'evento iniziale = 1;
 *   - Effetti applicati = 1;
 *   - Risposte valide all'evento iniziale = 1;
 *   - Consegne a destinatari errati = 0;
 *   - Replay automatici = 0;
 *   - Effetti successivi alla revoca = 0;
 *   - Resurrezioni = 0.
 *
 * THE OUTBOUND IDENTIFIER: the experimental "w21-send-" prefix is
 * REPLACED by the production correlation (the REQUIRED namespace
 * "oi-p18" + the event / mission / delivery distinction preserved:
 * oi-p18:mission:<event> / oi-p18:delivery:<account>:<conversation>:<event>).
 *
 * THE GATE DISCIPLINE: the composition is the SINGLE Gateway behind the
 * FULL governed profile (every gate resolved ONCE in the constructor);
 * ABSENT gates leave the production baseline byte-identical (the declared
 * legacy path). Node --experimental-strip-types: NO enums, NO namespaces,
 * NO constructor parameter properties. OFFLINE: loopback only; synthetic
 * identities; the controlled transport + provider doubles are the ONLY
 * doubles. real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, appendFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { derivePrincipal } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelBinding, ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { createDeterministicAccountingAdapter } from "../../packages/gateway/src/core/token-accounting.ts";
import { SessionsStore, MemoryStore, GrantsStore, PresenceEventLog } from "../../packages/core/src/index.ts";
import { SettingsStore } from "../../packages/gateway/src/models.ts";
import { P17AdminPolicyStore } from "../../packages/gateway/src/p17-admin-store.ts";
import { InboundLifecycle } from "../../packages/gateway/src/ordis-inbound-lifecycle.ts";
import { OutboundCorrelationLedger } from "../../packages/gateway/src/ordis-outbound.ts";
import { createP18Transport, P18_TRANSPORT_STATES, P18_TRANSPORT_CODES, type P18DurableDedupPort, type P18OutboundLedgerPort, type P18OutboundLedgerState } from "./p18-transport.ts";
import { createP18GovernedPath } from "./p18-governed-path.ts";
import { startScriptedProvider } from "../../scripts/tool-eval-bridge.mjs";
import { writeEffectScript } from "../p16e/p16e-fixtures.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = join(__dirname, "..", "..", "scripts", "g001-test-manifest.json");

// ===========================================================================
// The synthetic host-verified identities (OFFLINE — no real credentials).
// ===========================================================================

const OWNER_ACCOUNT = "393331234567@s.whatsapp.net";
const OWNER_SENDER = OWNER_ACCOUNT;
const LUCA_CONV = "priv-w31-luca";
const LUCA_SENDER = "555@lid";
const BIND_LUCA: ChannelBinding = { channel: "whatsapp", account: OWNER_ACCOUNT, conversation: LUCA_CONV, sender: LUCA_SENDER, isGroup: false };
const LUCA_PRINCIPAL = derivePrincipal(BIND_LUCA);
const OP = "write_file";
const MARKER = "P18-R12-W31-INTERSISTENT-EFFECT-9917";
const EFFECT_FILE = "w31-effect.txt";
const OWNER_POLICY: ChannelPolicy = { actionWhitelist: [OP] };
const LUCA_POLICY: ChannelPolicy = { actionWhitelist: [OP] };
const TOKEN = "p18w31-token";
const EVT1 = { eventId: "w31-evt-1", sender: LUCA_SENDER, chat: LUCA_CONV, text: "W31-LUCA-RICHIEDA-OPERAZIONE", isGroup: false, conversationKind: "private" };

type InvocationRecord = { seq: number; executionId: string; tool: string; path: string; content: string };

// ===========================================================================
// W31 — THE INTEGRATED DURABLE COMPOSITION.
// ===========================================================================

test("P18-R12-W31: the INTEGRATED DURABLE COMPOSITION — UNICO Gateway nel profilo governato COMPLETO: associazione sintetica, Manu autorizza Luca dalla dashboard, Luca invia un evento, la sessione corretta viene risolta (percorso generico R10), ChatRuntime esegue un effetto autorizzato, la risposta è inviata al destinatario verificato (contratto R08 + E001 ledger), il trasporto riconsegna il medesimo evento (dedup), il Gateway viene riavviato sullo stesso stato e l'evento è riconsegnato nuovamente (E001 DURABLE HIT), Manu revoca Luca e la nuova operazione è rifiutata; il secondo riavvio NON resuscita la revoca. Tally: missioni=1, effetti=1, risposte=1, destinatari errati=0, replay=0, effetti post-revoca=0, resurrezioni=0", async () => {
  // The manifest round-trip check.
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf-8")) as { suites: Array<{ id: string }> };
  assert.ok(manifest.suites.some((s) => s.id === "g001-p18-w31-integrated-durable-golden-path"), "the suite IS registered in the manifest");

  const gwDir = mkdtempSync(join(tmpdir(), "oi-p18w31-gw-"));
  const effectsDir = mkdtempSync(join(tmpdir(), "oi-p18w31-eff-"));
  const transportDir = mkdtempSync(join(tmpdir(), "oi-p18w31-trans-"));
  const invocationsLog = join(gwDir, "invocations.jsonl");
  // The E001 durable stores (the SAME directories survive the restarts).
  const eventLogDir = join(gwDir, "w31-e001-eventlog");
  const claimsDir = join(gwDir, "w31-e001-claims");
  const ledgerDir = join(gwDir, "w31-outbound-ledger");

  // ---- the controlled provider double (the ONLY cognitive provider). ----
  const provider = await startScriptedProvider({
    scenarioScript: writeEffectScript(effectsDir, MARKER, EFFECT_FILE),
    captureMessageContents: true,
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
      const record: InvocationRecord = { seq: invocationSeq, executionId: "w31-inv-" + invocationSeq + "-" + randomBytes(6).toString("hex"), tool: OP, path: target, content: String(pr.content ?? "") };
      appendFileSync(invocationsLog, JSON.stringify(record) + "\n");
      writeFileSync(target, String(pr.content ?? ""));
      return { ok: true, path: target };
    }
    return {};
  };

  // ---- the stores + the settings (the REAL primitives). ----
  const grants = new GrantsStore(gwDir);
  grants.grant("local", OP);
  const settings = new SettingsStore(gwDir);
  settings.save({
    providers: [{ id: "p18w31-provider", name: "P18-R12 controlled", baseUrl: provider.url, models: [{ id: "qwen-test", extra: { contextWindow: 131072 } }], extra: {} }],
    default: { providerId: "p18w31-provider", modelId: "qwen-test", effort: "none" },
  });

  // ---- the P17 CAS store (the dashboard concession/revocation ride the
  // EXISTING authoritative primitive; the DISK bytes are the boundary). ----
  const store = new P17AdminPolicyStore({ dataDir: gwDir });
  const policyFile = join(gwDir, "p17", "admin-policy.json");

  // ---- the E001 adapters (the ACTUAL primitives REUSED — never a second
  // lifecycle, never a second ledger). ----
  function mkE001() {
    const eventLog = new PresenceEventLog({ stateDir: eventLogDir });
    const lifecycle = new InboundLifecycle({ enabled: true, eventLog, stateDir: claimsDir });
    const ledger = new OutboundCorrelationLedger({ stateDir: ledgerDir });
    return { eventLog, lifecycle, ledger };
  }
  const durableDedupFor = (lifecycle: InboundLifecycle, sink: string[]): P18DurableDedupPort => ({
    ingest(input) {
      const res = lifecycle.ingest({
        kind: "chat.message",
        source: { kind: "user", authPrincipalId: input.sender },
        dedupKey: input.dedupKey,
        coalescenceKey: input.dedupKey,
        payload: { account: input.account, conversation: input.conversation },
      });
      sink.push(res.eventId);
      return { duplicate: res.duplicate };
    },
  });
  const stateOf = (r: { deliveryId: string; state: string; transportEvidence?: unknown }): P18OutboundLedgerState => ({ deliveryId: r.deliveryId, state: r.state, hasTransportEvidence: Boolean(r.transportEvidence) });
  const ledgerPortFor = (ledger: OutboundCorrelationLedger): P18OutboundLedgerPort => ({
    reserve(sendId, record, destination) { ledger.reserve({ kind: "conversational_reply", inboundEventId: sendId, authorizedDestination: destination, content: record.body }); },
    dispatch(sendId) { const rec = ledger.recordForInboundEvent(sendId) ?? ledger.get(sendId); if (!rec) throw new Error("dispatch: no delivery for " + sendId); ledger.dispatch(rec.deliveryId, { kind: "controlled-transport", ref: "w31-acceptance-" + rec.deliveryId }); },
    acknowledge(sendId) { const rec = ledger.recordForInboundEvent(sendId) ?? ledger.get(sendId); if (!rec) throw new Error("acknowledge: no delivery"); ledger.acknowledge(rec.deliveryId); },
    markUncertain(sendId, reason) { const rec = ledger.recordForInboundEvent(sendId) ?? ledger.get(sendId); if (!rec) throw new Error("markUncertain: no delivery"); ledger.markUncertain(rec.deliveryId, reason); },
    state(sendId) { const rec = ledger.recordForInboundEvent(sendId) ?? ledger.get(sendId); return rec ? stateOf(rec) : null; },
    load() { ledger.load(); },
    list() { return ledger.list().map(stateOf); },
  });

  // ---- the boot machinery (the SAME data directories across the restarts;
  // the FULL governed profile composed ONCE per Gateway). ----
  const observations: Array<{ sessionId: string; sessionCreated: boolean; principalId: string }> = [];
  let activeTransport: ReturnType<typeof createP18Transport> | null = null;
  const cleanups: Array<() => Promise<void>> = [];

  async function bootGateway(): Promise<{ gw: Gateway; transport: ReturnType<typeof createP18Transport>; path: ReturnType<typeof createP18GovernedPath>; e001: ReturnType<typeof mkE001> }> {
    const e001 = mkE001();
    const ingestedSink: string[] = [];
    const transport = createP18Transport({
      account: OWNER_ACCOUNT, stateDir: transportDir,
      requireRecipientBinding: true,
      generationEnforcement: true,
      authorizedInterlocutors: [LUCA_SENDER],
      durableDedup: durableDedupFor(e001.lifecycle, ingestedSink),
      outboundLedger: ledgerPortFor(e001.ledger),
      outboundDestination: LUCA_CONV,
    });
    activeTransport = transport;
    const path = createP18GovernedPath({ dataDir: gwDir, policyDataDir: gwDir, callDevice, hostname: "p18w31-witness" });
    const gw = new Gateway({
      port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
      whatsappIngress: {
        enabled: true, account: OWNER_ACCOUNT, ownerSender: OWNER_SENDER, ownerPolicy: OWNER_POLICY,
        policyDataDir: gwDir,
        // ---- THE FULL GOVERNED PROFILE (every gate composed ONCE). ----
        recipientBoundDelivery: true,
        preDeliveryReview: true,
        mandatoryGeneration: true,
        connectionGeneration: () => (activeTransport ? activeTransport.connectionGeneration() : -1),
        trustedConnection: () => (activeTransport ? activeTransport.state() === P18_TRANSPORT_STATES.CONNECTED : false),
        verifiedAccount: () => (activeTransport && activeTransport.state() === P18_TRANSPORT_STATES.CONNECTED ? OWNER_ACCOUNT : null),
        ledgerStateFor: (sendId: string) => {
          const rec = e001.ledger.recordForInboundEvent(sendId) ?? e001.ledger.get(sendId);
          return rec ? { state: rec.state } : null;
        },
        oiDeliveries: () => (activeTransport ? activeTransport.deliveryRecords().map((d) => ({ sendId: d.sendId, missionId: d.missionId, chat: d.conversation, body: d.body })) : []),
        runGovernedTurn: async (input: { principalId: string; message: string; binding?: ChannelBinding }) => {
          assert.ok(input.binding, "the VERIFIED binding IS passed to the GENERIC host path (R10)");
          const res = await path.runForBinding(input.binding, input.message);
          observations.push({ sessionId: res.observation.sessionId, sessionCreated: res.observation.sessionCreated, principalId: res.observation.principalId });
          return { text: res.text };
        },
        deliver: (rec) => activeTransport!.send({ sendId: rec.sendId, missionId: rec.missionId, body: rec.body, recipient: rec.recipient, account: rec.account, conversation: rec.conversation }),
      },
      whatsappTransport: { enabled: true, transport: transport as never },
    } as never, gwDir);
    await gw.start();
    cleanups.push(async () => { try { await gw.stop(); } catch { /* stopped */ } transport.teardown(); try { e001.eventLog.close(); } catch { /* closed */ } });
    return { gw, transport, path, e001 };
  }

  async function countersOf(port: number): Promise<Record<string, number>> {
    const res = await fetch("http://127.0.0.1:" + port + "/rpc", {
      method: "POST",
      headers: { "content-type": "application/json", connection: "close", authorization: "Bearer " + TOKEN },
      body: JSON.stringify({ method: "whatsapp.ingress.counters", params: {} }),
    });
    const body = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: Record<string, number> };
    if (!body || body.ok !== true || !body.result) throw new Error("counters RPC failed");
    return body.result;
  }
  function readInvocations(): InvocationRecord[] {
    if (!existsSync(invocationsLog)) return [];
    return readFileSync(invocationsLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as InvocationRecord);
  }
  async function waitFor(cond: () => boolean | Promise<boolean>, tries = 400): Promise<void> {
    for (let i = 0; i < tries; i++) {
      if (await cond()) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error("waitFor: condition not met within the budget");
  }

  try {
    // ======================================================================
    // BOOT #1 — the FULL governed profile; synthetic association; Manu
    // autorizza Luca dalla dashboard (the concession rides the EXISTING
    // P17 CAS).
    // ======================================================================
    let cur = await bootGateway();
    assert.equal((cur.transport.beginPairing(), await cur.transport.completePairing()).ok, true, "the synthetic association lands");
    assert.equal(cur.transport.state(), P18_TRANSPORT_STATES.CONNECTED);
    const gen = cur.transport.connectionGeneration();
    assert.ok(gen >= 1, "the pairing opens the connection generation");

    assert.equal(store.applyIfVersion(0, [{ id: "w31-luca", principalId: LUCA_PRINCIPAL, profile: "operator", policy: LUCA_POLICY }], "admin").applied, true, "Manu autorizza Luca dalla dashboard (the CAS concession lands)");
    const docAfterConcession = JSON.parse(readFileSync(policyFile, "utf-8")) as { entries: Array<{ principalId: string }> };
    assert.ok(docAfterConcession.entries.some((e) => e.principalId === LUCA_PRINCIPAL), "the concession IS on disk (the DISK bytes are the boundary)");

    // ======================================================================
    // Luca invia un evento => la sessione corretta viene risolta =>
    // ChatRuntime esegue un effetto autorizzato => la risposta è inviata al
    // destinatario verificato.
    // ======================================================================
    const evt1 = { ...EVT1, generation: gen };
    assert.equal(cur.transport.receive(evt1).ok, true, "Luca's event is received on the controlled transport");
    await waitFor(async () => readInvocations().length >= 1 && cur.transport.deliveryRecords().length >= 1);
    const cA = await countersOf(cur.gw.boundPort);
    assert.equal(cA.admittedTurns, 1, "MISSIONI ORIGINATE DALL'EVENTO INIZIALE = 1 (Phase A)");
    assert.equal(cA.recipientBoundDeliveries, 1, "the recipient-bound delivery occurred (R08)");
    assert.equal(cA.preDeliveryReviews, 1, "the pre-delivery review RAN (R09)");
    assert.equal(cA.preDeliveryRefusals, 0, "the review did NOT refuse (the authority is current)");

    // The GENERIC host path resolved the session (deterministic over the
    // scope — NO name knowledge).
    assert.equal(observations.length, 1, "EXACTLY ONE composed turn");
    assert.equal(observations[0].principalId, LUCA_PRINCIPAL, "the principal derives from the VERIFIED binding");
    assert.equal(observations[0].sessionCreated, true, "the session was resolved/created by the GENERIC path");
    assert.equal(observations[0].sessionId, cur.path.sessionIdFor(BIND_LUCA), "the session id IS the deterministic scope derivation");
    assert.ok(existsSync(join(gwDir, "sessions", observations[0].sessionId + ".json")), "the session file EXISTS on disk");

    // The effect: the INDEPENDENT counter (unique executionId).
    const invsA = readInvocations();
    assert.equal(invsA.length, 1, "EFFETTI APPLICATI = 1 (the INDEPENDENT counter)");
    assert.equal(invsA[0].content, MARKER, "the effect carries the scripted marker");

    // The delivery: the destinatario effettivo + the production correlation.
    const recA = cur.transport.deliveryRecords()[0];
    assert.equal(recA.recipient, LUCA_SENDER, "the destinatario effettivo IS Luca (R08)");
    assert.equal(recA.conversation, LUCA_CONV, "the reply is addressed to the originating conversation");
    assert.equal(recA.account, OWNER_ACCOUNT, "the delivery carries the verified account");
    assert.ok(!recA.sendId.startsWith("w21-send-"), "the experimental w21-send- prefix is REPLACED");
    assert.equal(recA.sendId, "oi-p18:delivery:" + OWNER_ACCOUNT + ":" + LUCA_CONV + ":w31-evt-1", "the production delivery identity carries the REQUIRED namespace + account + conversation + event");
    assert.equal(recA.missionId, "oi-p18:mission:w31-evt-1", "the mission identity preserves the event correlation");
    assert.notEqual(recA.sendId, recA.missionId, "the event / mission / delivery dimensions are DISTINGUISHABLE");
    // The E001 outbound ledger: the AUTHORITATIVE durable outbox.
    const ledRecA = cur.e001.ledger.recordForInboundEvent(recA.sendId);
    assert.ok(ledRecA, "the delivery is durable on the E001 ledger");
    assert.equal(ledRecA.state, "sent", "the delivery settled WITH transport evidence");

    // ======================================================================
    // Il trasporto riconsegna il medesimo evento (LOCAL dedup — NO second
    // mission).
    // ======================================================================
    const rd1 = cur.transport.receive(evt1);
    assert.equal(rd1.ok, true, "the redelivery is received by the transport");
    assert.equal(rd1.deduped, true, "the redelivery is DEDUPLICATED (NO second mission)");
    assert.equal(rd1.code, P18_TRANSPORT_CODES.DUPLICATE_EVENT, "the LOCAL optimization answers");
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(readInvocations().length, 1, "NO second effect after the local redelivery");
    assert.equal((await countersOf(cur.gw.boundPort)).admittedTurns, 1, "Phase-A admittedTurns FROZEN");

    // ======================================================================
    // Il Gateway viene riavviato sullo stesso stato (a FRESH transport + a
    // FRESH E001 lifecycle instance over the SAME directories; the session
    // is RESTORED from the persisted state).
    // ======================================================================
    try { await cur.gw.stop(); } catch { /* already stopped */ }
    cur.transport.teardown();
    cur.e001.eventLog.close();
    cur = await bootGateway();
    assert.equal(cur.transport.restore().ok, true, "the transport RESTORES from the persisted session");
    assert.equal(cur.transport.state(), P18_TRANSPORT_STATES.CONNECTED);
    assert.equal(cur.transport.connectionGeneration(), gen, "the connection generation SURVIVES the restart");
    assert.equal((await countersOf(cur.gw.boundPort)).acquisitions, 0, "Phase-B counters start FROZEN at zero");

    // ======================================================================
    // L'evento viene riconsegnato NUOVAMENTE (the E001 lifecycle answers a
    // DURABLE dedup HIT: NO second mission / NO second effect / NO second
    // blind delivery — E-CE07).
    // ======================================================================
    const rd2 = cur.transport.receive(evt1);
    assert.equal(rd2.ok, true, "the redelivery is received by the transport");
    assert.equal(rd2.deduped, true, "the E001 lifecycle answers a DURABLE dedup HIT");
    assert.equal(rd2.code, P18_TRANSPORT_CODES.DUPLICATE_EVENT_DURABLE, "the AUTHORITATIVE (durable) dedup code");
    await new Promise((r) => setTimeout(r, 150));
    const cB = await countersOf(cur.gw.boundPort);
    assert.equal(cB.acquisitions, 0, "REPLAY AUTOMATICI = 0 (the redelivered event is NEVER acquired)");
    assert.equal(cB.admittedTurns, 0, "NO second mission");
    assert.equal(cB.deliveries, 0, "NO second blind delivery");
    assert.equal(readInvocations().length, 1, "EFFETTI APPLICATI remain = 1 (NO second effect)");
    assert.equal(cur.transport.deliveryRecords().length, 0, "the Phase-B delivery log is EMPTY (NO second delivery)");
    // The session SURVIVES the restart (the persisted resolution).
    const sessionsB = new SessionsStore(gwDir);
    assert.ok(sessionsB.get(observations[0].sessionId), "the correct session is STILL resolved after the restart");

    // ======================================================================
    // Manu revoca Luca (the EXISTING P17 CAS revocation; the DISK bytes:
    // version -> 2, the record REMOVED). Luca richiede una nuova
    // operazione => la nuova operazione è RIFIUTATA.
    // ======================================================================
    assert.equal(store.applyIfVersion(1, [], "admin").applied, true, "the CAS revocation lands");
    const docAfterRevocation = JSON.parse(readFileSync(policyFile, "utf-8")) as { entries: Array<{ principalId: string }> };
    assert.equal(docAfterRevocation.entries.length, 0, "the revocation IS on disk (the record REMOVED)");

    const evt2 = { eventId: "w31-evt-2", sender: LUCA_SENDER, chat: LUCA_CONV, text: "W31-LUCA-NUOVA-OPERAZIONE", isGroup: false, conversationKind: "private", generation: gen };
    const cBefore = await countersOf(cur.gw.boundPort);
    assert.equal(cur.transport.receive(evt2).ok, true, "the new operation is received by the transport (the ingress decides)");
    await waitFor(async () => (await countersOf(cur.gw.boundPort)).refusals >= cBefore.refusals + 1);
    const cC = await countersOf(cur.gw.boundPort);
    assert.equal(cC.refusals, cBefore.refusals + 1, "the new operation is REFUSED (NO active authority — BEFORE cognitive acquisition)");
    assert.equal(cC.admittedTurns, cBefore.admittedTurns, "NO turn was admitted after the revocation");
    assert.equal(readInvocations().length, 1, "EFFETTI SUCCESSIVI ALLA REVOCA = 0");
    assert.equal(cur.transport.deliveryRecords().length, 0, "NO delivery after the revocation");

    // ======================================================================
    // UN SECONDO RIADVIO — la revoca SOPRAVVIVE al riavvio (the DURABLE
    // document is the authority; NO implicit re-enablement: RESURREZIONI
    // = 0).
    // ======================================================================
    try { await cur.gw.stop(); } catch { /* already stopped */ }
    cur.transport.teardown();
    cur.e001.eventLog.close();
    cur = await bootGateway();
    assert.equal(cur.transport.restore().ok, true, "the transport RESTORES again");
    const docAfterSecondRestart = JSON.parse(readFileSync(policyFile, "utf-8")) as { entries: Array<{ principalId: string }> };
    assert.equal(docAfterSecondRestart.entries.length, 0, "the revocation SURVIVES the restart (the DURABLE document is the authority)");
    const evt3 = { eventId: "w31-evt-3", sender: LUCA_SENDER, chat: LUCA_CONV, text: "W31-LUCA-TERZA-RICHIESTA", isGroup: false, conversationKind: "private", generation: cur.transport.connectionGeneration() };
    assert.equal(cur.transport.receive(evt3).ok, true, "the third event is received (the ingress decides)");
    await waitFor(async () => (await countersOf(cur.gw.boundPort)).refusals >= 1);
    const cD = await countersOf(cur.gw.boundPort);
    assert.equal(cD.admittedTurns, 0, "RESURREZIONI = 0 (the revocation is NOT implicitly re-enabled)");
    assert.equal(readInvocations().length, 1, "the effect log REMAINS frozen at ONE");

    // ======================================================================
    // THE FINAL TALLY (the contract's verbatim expected results).
    // ======================================================================
    assert.equal(readInvocations().length, 1, "FINAL: missioni originate dall'evento iniziale = 1 => effetti applicati = 1");
    assert.equal(new Set(readInvocations().map((i) => i.executionId)).size, 1, "FINAL: the single execution is individually identified");
    // Risposte valide all'evento iniziale = 1: the E001 ledger carries
    // EXACTLY ONE delivery record for the initial event (the AUTHORITATIVE
    // durable outbox — survives the restarts).
    const finalLedger = new OutboundCorrelationLedger({ stateDir: ledgerDir });
    const finalRec = finalLedger.recordForInboundEvent("oi-p18:delivery:" + OWNER_ACCOUNT + ":" + LUCA_CONV + ":w31-evt-1");
    assert.ok(finalRec, "FINAL: the valid reply to the initial event IS durable on the E001 ledger");
    assert.equal(finalLedger.list().length, 1, "FINAL: risposte valide all'evento iniziale = 1 (EXACTLY ONE durable delivery)");
    // Consegne a destinatari errati = 0: the single durable delivery
    // carries the VERIFIED recipient dimensions.
    assert.equal(finalRec.authorizedDestination, LUCA_CONV, "FINAL: the durable delivery is addressed to Luca's conversation");
    assert.equal(readInvocations().length, 1, "FINAL: effetti successivi alla revoca = 0");
  } finally {
    for (const fn of cleanups) { try { await fn(); } catch { /* best-effort */ } }
    provider.close();
    rmSync(gwDir, { recursive: true, force: true });
    rmSync(effectsDir, { recursive: true, force: true });
    rmSync(transportDir, { recursive: true, force: true });
  }
});
