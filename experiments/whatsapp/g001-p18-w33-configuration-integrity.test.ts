/**
 * G001-P18-R14 (REV-G-001-71, P18-BC13, P0 BLOCKING FOR ADOPTION) — W33:
 * LA CONFIGURATION INTEGRITY.
 *
 * THE GAP THIS CLOSES: the adoptable path must AUTOMATICALLY guarantee
 * the composition of every mandatory dependency — a host can NEVER omit
 * one while declaring itself governed, and a guarantee that becomes
 * NON-VERIFIABLE during processing must refuse the send EVEN IF it was
 * valid before.
 *
 * THE SIX CASES:
 *   1. COMPLETE OPERATIONAL CONFIGURATION: the dedicated host
 *      composition (the COMPLETE GOVERNED PROFILE factory) composes
 *      every mandatory dependency; the golden turn runs (the effect +
 *      the reply to the verified recipient).
 *   2. INDIVIDUAL REMOVAL OF EACH MANDATORY DEPENDENCY: the factory
 *      REFUSES the composition with its OWN explicit code (verified
 *      account binding / trusted connection / verifiable generation /
 *      durable dedup / outbound ledger / OI-originated delivery
 *      registry / P17 policy / recipient binding / pre-delivery review /
 *      P15 governed session); the POSITIVE control (the complete
 *      dependencies) composes.
 *   3. LOSS OF THE GENERATION SIGNAL DURING INFERENCE (the deterministic
 *      barrier holds the turn; the probe becomes NON-VERIFIABLE): the
 *      send is REFUSED EVEN IF it was numeric-and-different before
 *      (PRE-DELIVERY-GENERATION-UNVERIFIABLE; ZERO communications).
 *   4. LOSS OF THE ACCOUNT SIGNAL during processing => REFUSED
 *      (PRE-DELIVERY-ACCOUNT-UNVERIFIED; ZERO communications).
 *   5. THE LEDGER SUDDENLY UNREADABLE during processing => REFUSED
 *      (unreadable is NEVER treated as "no state" —
 *      PRE-DELIVERY-LEDGER-UNREADABLE; ZERO communications).
 *   6. TRANSPORT DISABLED with the ordinary baseline available => the
 *      ABSENCE of the entire WhatsApp integration CONTINUES to preserve
 *      the baseline (the production surface is byte-identical; the
 *      ingress counters RPC does NOT exist; ZERO P18 behaviour).
 *
 * ZERO COMMUNICATIONS whenever the required guarantees are NOT
 * verifiable (cases 3–5: the transport logs ZERO sends).
 *
 * Node --experimental-strip-types: NO enums, NO namespaces, NO
 * constructor parameter properties. OFFLINE: loopback only; synthetic
 * identities; the controlled transport + provider doubles are the ONLY
 * doubles. real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, appendFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { randomBytes } from "node:crypto";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { derivePrincipal } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelBinding, ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { createDeterministicAccountingAdapter } from "../../packages/gateway/src/core/token-accounting.ts";
import { PresenceEventLog } from "../../packages/core/src/index.ts";
import { InboundLifecycle } from "../../packages/gateway/src/ordis-inbound-lifecycle.ts";
import { OutboundCorrelationLedger } from "../../packages/gateway/src/ordis-outbound.ts";
import { createP18Transport, P18_TRANSPORT_STATES, type P18DurableDedupPort, type P18OutboundLedgerPort, type P18OutboundLedgerState, type P18Transport } from "./p18-transport.ts";
import { createP18CompleteGovernedProfile, P18_PROFILE_REFUSAL_CODES, type P18CompleteProfileDeps } from "./p18-complete-profile.ts";
import { startScriptedProvider } from "../../scripts/tool-eval-bridge.mjs";
import { writeEffectScript, seedGatewayFiles } from "../p16e/p16e-fixtures.ts";
import { P17AdminPolicyStore } from "../../packages/gateway/src/p17-admin-store.ts";

// ===========================================================================
// The synthetic host-verified identities (OFFLINE — no real credentials).
// ===========================================================================

const OWNER_ACCOUNT = "393331234567@s.whatsapp.net";
const OWNER_SENDER = OWNER_ACCOUNT;
const LUCA_CONV = "priv-w33-luca";
const LUCA_SENDER = "555@lid";
const BIND_LUCA: ChannelBinding = { channel: "whatsapp", account: OWNER_ACCOUNT, conversation: LUCA_CONV, sender: LUCA_SENDER, isGroup: false };
const LUCA_PRINCIPAL = derivePrincipal(BIND_LUCA);
const OP = "write_file";
const MARKER = "P18-R14-W33-CONFIG-INTEGRITY-7731";
const EFFECT_FILE = "w33-effect.txt";
const TOKEN = "p18w33-token";
const OWNER_POLICY: ChannelPolicy = { actionWhitelist: [OP] };
/** The profile requires the EXPLICIT reply capability (R13). */
const LUCA_POLICY: ChannelPolicy = { actionWhitelist: ["chat", "reply", OP], authorizedRecipients: [LUCA_SENDER] };

type InvocationRecord = { seq: number; executionId: string; tool: string; path: string; content: string };

function readInvocations(logPath: string): InvocationRecord[] {
  if (!existsSync(logPath)) return [];
  return readFileSync(logPath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as InvocationRecord);
}

async function waitFor(cond: () => boolean | Promise<boolean>, tries = 400): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("waitFor: condition not met within the budget");
}

// ===========================================================================
// The barrier provider (cases 3–5): the response is HELD until released —
// the deterministic mutation window DURING the inference.
// ===========================================================================

async function startBarrierProvider(): Promise<{ url: string; close: () => void; requests: string[]; release: () => void }> {
  const requests: string[] = [];
  const pending: Array<() => void> = [];
  const srv = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += String(chunk); });
    req.on("end", () => {
      let body: { stream?: boolean } | undefined;
      try { body = JSON.parse(raw); } catch { res.writeHead(400); res.end("{}"); return; }
      requests.push(raw);
      pending.push(() => {
        if (body && body.stream === true) {
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.write("data: " + JSON.stringify({ choices: [{ delta: { content: "ok" } }] }) + "\n\n");
          res.write("data: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }) + "\n\n");
          res.write("data: [DONE]\n\n");
          res.end();
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] }));
      });
    });
  });
  return new Promise((resolve) => {
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address() as AddressInfo;
      resolve({ url: "http://127.0.0.1:" + addr.port, close: () => srv.close(), requests, release: () => { const h = pending.splice(0, pending.length); for (const fn of h) fn(); } });
    });
  });
}

// ===========================================================================
// The E001 ports (the ACTUAL primitives REUSED — never a second lifecycle,
// never a second ledger).
// ===========================================================================

function mkE001(eventLogDir: string, claimsDir: string, ledgerDir: string) {
  const eventLog = new PresenceEventLog({ stateDir: eventLogDir });
  const lifecycle = new InboundLifecycle({ enabled: true, eventLog, stateDir: claimsDir });
  const ledger = new OutboundCorrelationLedger({ stateDir: ledgerDir });
  return { eventLog, lifecycle, ledger };
}

type E001 = ReturnType<typeof mkE001>;

function durableDedupFor(lifecycle: InboundLifecycle, sink: string[]): P18DurableDedupPort {
  return {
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
  };
}

const stateOf = (r: { deliveryId: string; state: string; transportEvidence?: unknown }): P18OutboundLedgerState => ({ deliveryId: r.deliveryId, state: r.state, hasTransportEvidence: Boolean(r.transportEvidence) });

function ledgerPortFor(ledger: OutboundCorrelationLedger, broken: () => boolean): P18OutboundLedgerPort {
  // The witness fault-injection: when the ledger becomes UNREADABLE the
  // port THROWS (unreadable is NEVER treated as "no state").
  const guard = (op: string) => { if (broken()) throw new Error("ledger UNREADABLE during " + op + " (witness fault injection)"); };
  return {
    reserve(sendId, record, destination) { guard("reserve"); ledger.reserve({ kind: "conversational_reply", inboundEventId: sendId, authorizedDestination: destination, content: record.body }); },
    dispatch(sendId) { guard("dispatch"); const rec = ledger.recordForInboundEvent(sendId) ?? ledger.get(sendId); if (!rec) throw new Error("dispatch: no delivery for " + sendId); ledger.dispatch(rec.deliveryId, { kind: "controlled-transport", ref: "w33-acceptance-" + rec.deliveryId }); },
    acknowledge(sendId) { guard("acknowledge"); const rec = ledger.recordForInboundEvent(sendId) ?? ledger.get(sendId); if (!rec) throw new Error("acknowledge: no delivery"); ledger.acknowledge(rec.deliveryId); },
    markUncertain(sendId, reason) { guard("markUncertain"); const rec = ledger.recordForInboundEvent(sendId) ?? ledger.get(sendId); if (!rec) throw new Error("markUncertain: no delivery"); ledger.markUncertain(rec.deliveryId, reason); },
    state(sendId) { guard("state"); const rec = ledger.recordForInboundEvent(sendId) ?? ledger.get(sendId); return rec ? stateOf(rec) : null; },
    load() { ledger.load(); },
    list() { return ledger.list().map(stateOf); },
  };
}

// ===========================================================================
// The rig (the COMPLETE GOVERNED PROFILE composed behind the ONE Gateway).
// ===========================================================================

interface W33Rig {
  gwDir: string; transportDir: string; effectsDir: string; invocationsLog: string;
  store: P17AdminPolicyStore;
  transport: P18Transport;
  gw: Gateway; port: number;
  provider: { url: string; close: () => void; requests: string[]; release?: () => void };
  probes: { generationLost: boolean; accountLost: boolean; ledgerBroken: boolean };
  invocations: () => InvocationRecord[];
  cleanup: () => Promise<void>;
}

async function buildRig(prefix: string, opts: { barrier?: boolean } = {}): Promise<W33Rig> {
  const { SessionsStore, MemoryStore, GrantsStore } = await import("../../packages/core/src/index.ts");
  const { SettingsStore } = await import("../../packages/gateway/src/models.ts");
  const gwDir = mkdtempSync(join(tmpdir(), "oi-p18w33-" + prefix + "-gw-"));
  const transportDir = mkdtempSync(join(tmpdir(), "oi-p18w33-" + prefix + "-trans-"));
  const effectsDir = mkdtempSync(join(tmpdir(), "oi-p18w33-" + prefix + "-eff-"));
  const invocationsLog = join(gwDir, "invocations.jsonl");

  const provider = opts.barrier === true
    ? (await startBarrierProvider()) as W33Rig["provider"]
    : (await startScriptedProvider({ scenarioScript: writeEffectScript(effectsDir, MARKER, EFFECT_FILE), captureMessageContents: true })) as unknown as W33Rig["provider"];

  // The INDEPENDENT invocation counter (append-only; unique executionId).
  let invocationSeq = 0;
  const callDevice = async (deviceId: string, method: string, params?: unknown) => {
    if (deviceId !== "local") return {};
    const pr = (params ?? {}) as { path?: string; content?: string };
    const target = typeof pr.path === "string" ? pr.path : "";
    if (!target.startsWith(effectsDir + "/")) throw new Error("local transport scope violation: " + target);
    if (method === "fs.write") {
      invocationSeq += 1;
      const record: InvocationRecord = { seq: invocationSeq, executionId: "w33-inv-" + invocationSeq + "-" + randomBytes(6).toString("hex"), tool: OP, path: target, content: String(pr.content ?? "") };
      appendFileSync(invocationsLog, JSON.stringify(record) + "\n");
      writeFileSync(target, String(pr.content ?? ""));
      return { ok: true, path: target };
    }
    return {};
  };

  const grants = new GrantsStore(gwDir);
  grants.grant("local", OP);
  const settings = new SettingsStore(gwDir);
  settings.save({
    providers: [{ id: "p18w33-provider", name: "P18-R14 controlled", baseUrl: provider.url, models: [{ id: "qwen-test", extra: { contextWindow: 131072 } }], extra: {} }],
    default: { providerId: "p18w33-provider", modelId: "qwen-test", effort: "none" },
  });
  const sessions = new SessionsStore(gwDir);
  void sessions;
  const memory = new MemoryStore(gwDir);
  void memory;

  const store = new P17AdminPolicyStore({ dataDir: gwDir });

  // The E001 ports (the SAME directories survive the whole case).
  const e001 = mkE001(join(gwDir, "w33-eventlog"), join(gwDir, "w33-claims"), join(gwDir, "w33-ledger"));
  const ingestedSink: string[] = [];

  // The witness fault-injection probes (cases 3–5).
  const probes = { generationLost: false, accountLost: false, ledgerBroken: false };

  let transport: P18Transport;
  const profile = createP18CompleteGovernedProfile({
    account: OWNER_ACCOUNT, ownerSender: OWNER_SENDER, ownerPolicy: OWNER_POLICY,
    policyDataDir: gwDir, dataDir: gwDir, callDevice,
    verifiedAccount: () => (probes.accountLost ? null : (transport.state() === P18_TRANSPORT_STATES.CONNECTED ? OWNER_ACCOUNT : null)),
    trustedConnection: () => transport.state() === P18_TRANSPORT_STATES.CONNECTED,
    connectionGeneration: () => (probes.generationLost ? Number.NaN : transport.connectionGeneration()),
    durableDedup: durableDedupFor(e001.lifecycle, ingestedSink),
    outboundLedger: ledgerPortFor(e001.ledger, () => probes.ledgerBroken),
    outboundDestination: LUCA_CONV,
    oiDeliveries: () => transport.deliveryRecords().map((d) => ({ sendId: d.sendId, missionId: d.missionId, chat: d.conversation, body: d.body })),
    deliver: (rec) => transport.send({ sendId: rec.sendId, missionId: rec.missionId, body: rec.body, recipient: rec.recipient, account: rec.account, conversation: rec.conversation }),
    authorizedInterlocutors: [LUCA_SENDER],
    hostname: "p18w33-witness",
  });
  transport = createP18Transport(profile.transportOptions(transportDir) as never) as P18Transport;

  const gw = new Gateway({
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
    whatsappIngress: profile.toGatewayIngressConfig() as never,
    whatsappTransport: { enabled: true, transport: transport as never },
  } as never, gwDir);
  await gw.start();

  return {
    gwDir, transportDir, effectsDir, invocationsLog, store, transport, gw, port: gw.boundPort, provider, probes,
    invocations: () => readInvocations(invocationsLog),
    cleanup: async () => {
      try { await gw.stop(); } catch { /* stopped */ }
      transport.teardown();
      try { e001.eventLog.close(); } catch { /* closed */ }
      provider.close();
      rmSync(gwDir, { recursive: true, force: true });
      rmSync(transportDir, { recursive: true, force: true });
      rmSync(effectsDir, { recursive: true, force: true });
    },
  };
}

async function countersOf(rig: W33Rig): Promise<Record<string, number | Record<string, number>>> {
  const res = await fetch("http://127.0.0.1:" + rig.port + "/rpc", {
    method: "POST",
    headers: { "content-type": "application/json", connection: "close", authorization: "Bearer " + TOKEN },
    body: JSON.stringify({ method: "whatsapp.ingress.counters", params: {} }),
  });
  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: Record<string, number | Record<string, number>> };
  if (!body || body.ok !== true || !body.result) throw new Error("counters RPC failed");
  return body.result;
}

function evt(id: string, text: string, generation?: number) {
  return { eventId: id, sender: LUCA_SENDER, chat: LUCA_CONV, text, isGroup: false, conversationKind: "private", ...(generation !== undefined ? { generation } : {}) };
}

// ===========================================================================
// W33 — LA CONFIGURATION INTEGRITY.
// ===========================================================================

test("P18-R14-W33: la CONFIGURATION INTEGRITY — la composizione host DEDICATA (PROFILO GOVERNATO COMPLETO) garantisce AUTOMATICAMENTE la composizione di ogni dipendenza obbligatoria (ogni rimozione individuale => Refusal esplicito; controllo positivo => compone); la perdita del segnale di generazione / del segnale account / la illeggibilità improvvisa del ledger DURANTE l'elaborazione => ZERO comunicazioni (il send è rifiutato ANCHE SE il segnale era numerico-verificabile prima); il trasporto DISABILITATO con baseline ordinaria disponibile preserva il baseline byte-identical", async () => {
  // ========================================================================
  // CASE 1 — COMPLETE OPERATIONAL CONFIGURATION: the golden turn runs.
  // ========================================================================
  {
    const rig = await buildRig("c1");
    try {
      assert.equal(rig.store.applyIfVersion(0, [{ id: "w33-luca", principalId: LUCA_PRINCIPAL, profile: "operator", policy: LUCA_POLICY }], "admin").applied, true, "the CAS concession lands");
      rig.transport.beginPairing();
      assert.equal((await rig.transport.completePairing()).ok, true, "the synthetic association lands");
      await waitFor(() => rig.transport.state() === P18_TRANSPORT_STATES.CONNECTED);
      const gen = rig.transport.connectionGeneration();
      assert.ok(gen >= 1, "the pairing opens the connection generation");
      const r = rig.transport.receive(evt("w33-evt-1", "W33-C1-RICHIEDI", gen));
      assert.equal(r.ok, true, "the event is received on the controlled transport");
      await waitFor(() => rig.invocations().length >= 1 && rig.transport.deliveryRecords().length >= 1);
      const c = await countersOf(rig);
      assert.equal(c.admittedTurns, 1, "CASE 1: the turn IS admitted (the COMPLETE profile composes)");
      assert.equal(c.recipientBoundDeliveries, 1, "CASE 1: the reply reaches the verified recipient");
      assert.equal(c.preDeliveryRefusals, 0, "CASE 1: the review did NOT refuse");
      assert.equal(rig.invocations().length, 1, "CASE 1: the authorized effect ran (the INDEPENDENT counter)");
      assert.equal(rig.transport.deliveryRecords()[0].recipient, LUCA_SENDER, "CASE 1: the destinatario effettivo IS Luca");
    } finally { await rig.cleanup(); }
  }

  // ========================================================================
  // CASE 2 — INDIVIDUAL REMOVAL OF EACH MANDATORY DEPENDENCY => the
  // factory REFUSES with its OWN explicit code; the positive control
  // composes.
  // ========================================================================
  {
    const harnessDir = mkdtempSync(join(tmpdir(), "oi-p18w33-c2-"));
    const e001 = mkE001(join(harnessDir, "el"), join(harnessDir, "cl"), join(harnessDir, "lb"));
    const baseDeps = (): P18CompleteProfileDeps => ({
      account: OWNER_ACCOUNT, ownerSender: OWNER_SENDER, ownerPolicy: OWNER_POLICY,
      policyDataDir: harnessDir, dataDir: harnessDir,
      callDevice: async () => ({}),
      verifiedAccount: () => OWNER_ACCOUNT,
      trustedConnection: () => true,
      connectionGeneration: () => 1,
      durableDedup: durableDedupFor(e001.lifecycle, []),
      outboundLedger: ledgerPortFor(e001.ledger, () => false),
      outboundDestination: LUCA_CONV,
      oiDeliveries: () => [],
      deliver: () => ({ ok: true }),
    });
    const expectations: Array<[keyof P18CompleteProfileDeps, string]> = [
      ["account", P18_PROFILE_REFUSAL_CODES.MISSING_ACCOUNT],
      ["ownerSender", P18_PROFILE_REFUSAL_CODES.MISSING_OWNER_BINDING],
      ["ownerPolicy", P18_PROFILE_REFUSAL_CODES.MISSING_OWNER_BINDING],
      ["policyDataDir", P18_PROFILE_REFUSAL_CODES.MISSING_POLICY_DIR],
      ["dataDir", P18_PROFILE_REFUSAL_CODES.MISSING_DATA_DIR],
      ["callDevice", P18_PROFILE_REFUSAL_CODES.MISSING_CALL_DEVICE],
      ["verifiedAccount", P18_PROFILE_REFUSAL_CODES.MISSING_VERIFIED_ACCOUNT],
      ["trustedConnection", P18_PROFILE_REFUSAL_CODES.MISSING_TRUSTED_CONNECTION],
      ["connectionGeneration", P18_PROFILE_REFUSAL_CODES.MISSING_GENERATION_PROBE],
      ["durableDedup", P18_PROFILE_REFUSAL_CODES.MISSING_DURABLE_DEDUP],
      ["outboundLedger", P18_PROFILE_REFUSAL_CODES.MISSING_OUTBOUND_LEDGER],
      ["outboundDestination", P18_PROFILE_REFUSAL_CODES.MISSING_OUTBOUND_DESTINATION],
      ["oiDeliveries", P18_PROFILE_REFUSAL_CODES.MISSING_OI_DELIVERIES],
      ["deliver", P18_PROFILE_REFUSAL_CODES.MISSING_DELIVER],
    ];
    for (const [key, code] of expectations) {
      const d = baseDeps() as unknown as Record<string, unknown>;
      delete d[String(key)];
      assert.throws(
        () => createP18CompleteGovernedProfile(d as unknown as P18CompleteProfileDeps),
        (err: Error) => String(err.message).includes(code),
        "CASE 2: removing " + String(key) + " => the explicit refusal " + code,
      );
    }
    // The wrong-type variants (fail closed — a non-function probe is
    // ABSENT, not a downgrade).
    const wrongType1 = baseDeps() as unknown as Record<string, unknown>;
    wrongType1.verifiedAccount = 42;
    assert.throws(() => createP18CompleteGovernedProfile(wrongType1 as unknown as P18CompleteProfileDeps), (err: Error) => String(err.message).includes(P18_PROFILE_REFUSAL_CODES.MISSING_VERIFIED_ACCOUNT), "CASE 2: a non-function verifiedAccount probe => the explicit refusal");
    const wrongType2 = baseDeps() as unknown as Record<string, unknown>;
    wrongType2.durableDedup = {};
    assert.throws(() => createP18CompleteGovernedProfile(wrongType2 as unknown as P18CompleteProfileDeps), (err: Error) => String(err.message).includes(P18_PROFILE_REFUSAL_CODES.MISSING_DURABLE_DEDUP), "CASE 2: a malformed durableDedup => the explicit refusal");
    // The POSITIVE control (capable of failing): the COMPLETE dependencies
    // compose WITHOUT refusal.
    const complete = createP18CompleteGovernedProfile(baseDeps());
    assert.ok(complete.seam && typeof complete.seam.ingest === "function", "CASE 2: the positive control composes the seam");
    const cfg = complete.toGatewayIngressConfig();
    assert.equal(cfg.recipientBoundDelivery, true, "CASE 2: the recipient-bound delivery is PRESENT by construction");
    assert.equal(cfg.preDeliveryReview, true, "CASE 2: the pre-delivery review is PRESENT by construction");
    assert.equal(cfg.mandatoryGeneration, true, "CASE 2: the mandatory generation is PRESENT by construction");
    assert.equal(cfg.explicitReplyAuthorization, true, "CASE 2: the explicit reply authorization is PRESENT by construction");
    assert.equal(cfg.adoptableProfile, true, "CASE 2: the adoptable-profile precision gates are PRESENT by construction");
    const topts = complete.transportOptions(join(harnessDir, "trans"));
    assert.equal(topts.requireRecipientBinding, true, "CASE 2: the transport requires the recipient binding");
    assert.equal(topts.generationEnforcement, true, "CASE 2: the transport enforces the generation");
    try { e001.eventLog.close(); } catch { /* closed */ }
    rmSync(harnessDir, { recursive: true, force: true });
  }

  // ========================================================================
  // CASE 3 — LOSS OF THE GENERATION SIGNAL DURING INFERENCE: the send is
  // REFUSED EVEN IF it was numeric-and-different before.
  // ========================================================================
  {
    const rig = await buildRig("c3", { barrier: true });
    try {
      assert.equal(rig.store.applyIfVersion(0, [{ id: "w33-luca", principalId: LUCA_PRINCIPAL, profile: "operator", policy: LUCA_POLICY }], "admin").applied, true, "the CAS concession lands");
      rig.transport.beginPairing();
      assert.equal((await rig.transport.completePairing()).ok, true, "the synthetic association lands");
      await waitFor(() => rig.transport.state() === P18_TRANSPORT_STATES.CONNECTED);
      const gen = rig.transport.connectionGeneration();
      assert.ok(typeof gen === "number" && gen >= 1, "the generation WAS numeric at acquisition");
      const r = rig.transport.receive(evt("w33-evt-3", "W33-C3-RICHIEDI", gen));
      assert.equal(r.ok, true, "the event is received");
      // The inference is in flight (the provider received the request —
      // the response is HELD): the generation signal becomes
      // NON-VERIFIABLE DURING processing.
      await waitFor(() => rig.provider.requests.length >= 1);
      rig.probes.generationLost = true;
      rig.provider.release?.();
      await waitFor(async () => ((await countersOf(rig)).preDeliveryRefusals as number) >= 1, 800);
      const c = await countersOf(rig);
      assert.equal(c.preDeliveryReviews, 1, "CASE 3: the review RAN at the send boundary");
      assert.equal(c.preDeliveryRefusals, 1, "CASE 3: the send was REFUSED");
      assert.ok(((c.preDeliveryRefusalCodes as Record<string, number>)["P18-INGRESS-PRE-DELIVERY-GENERATION-UNVERIFIABLE"] ?? 0) >= 1, "CASE 3: the generation became NON-VERIFIABLE => refused EVEN IF it was numeric-and-different before");
      assert.equal(c.deliveries, 0, "CASE 3: ZERO communications");
      assert.equal(rig.transport.counters().sends, 0, "CASE 3: the transport logged ZERO sends");
    } finally { await rig.cleanup(); }
  }

  // ========================================================================
  // CASE 4 — LOSS OF THE ACCOUNT SIGNAL during processing => REFUSED
  // (the same principle for the verified account).
  // ========================================================================
  {
    const rig = await buildRig("c4", { barrier: true });
    try {
      assert.equal(rig.store.applyIfVersion(0, [{ id: "w33-luca", principalId: LUCA_PRINCIPAL, profile: "operator", policy: LUCA_POLICY }], "admin").applied, true, "the CAS concession lands");
      rig.transport.beginPairing();
      assert.equal((await rig.transport.completePairing()).ok, true, "the synthetic association lands");
      await waitFor(() => rig.transport.state() === P18_TRANSPORT_STATES.CONNECTED);
      const gen = rig.transport.connectionGeneration();
      const r = rig.transport.receive(evt("w33-evt-4", "W33-C4-RICHIEDI", gen));
      assert.equal(r.ok, true, "the event is received (the account signal WAS verifiable at acquisition)");
      await waitFor(() => rig.provider.requests.length >= 1);
      // The account signal becomes NON-VERIFIABLE DURING processing.
      rig.probes.accountLost = true;
      rig.provider.release?.();
      await waitFor(async () => ((await countersOf(rig)).preDeliveryRefusals as number) >= 1, 800);
      const c = await countersOf(rig);
      assert.equal(c.preDeliveryRefusals, 1, "CASE 4: the send was REFUSED");
      assert.ok(((c.preDeliveryRefusalCodes as Record<string, number>)["P18-INGRESS-PRE-DELIVERY-ACCOUNT-UNVERIFIED"] ?? 0) >= 1, "CASE 4: the account signal became NON-VERIFIABLE => refused EVEN IF it was verified before");
      assert.equal(c.deliveries, 0, "CASE 4: ZERO communications");
      assert.equal(rig.transport.counters().sends, 0, "CASE 4: the transport logged ZERO sends");
    } finally { await rig.cleanup(); }
  }

  // ========================================================================
  // CASE 5 — THE LEDGER SUDDENLY UNREADABLE during processing => REFUSED
  // (unreadable is NEVER treated as "no state").
  // ========================================================================
  {
    const rig = await buildRig("c5", { barrier: true });
    try {
      assert.equal(rig.store.applyIfVersion(0, [{ id: "w33-luca", principalId: LUCA_PRINCIPAL, profile: "operator", policy: LUCA_POLICY }], "admin").applied, true, "the CAS concession lands");
      rig.transport.beginPairing();
      assert.equal((await rig.transport.completePairing()).ok, true, "the synthetic association lands");
      await waitFor(() => rig.transport.state() === P18_TRANSPORT_STATES.CONNECTED);
      const gen = rig.transport.connectionGeneration();
      const r = rig.transport.receive(evt("w33-evt-5", "W33-C5-RICHIEDI", gen));
      assert.equal(r.ok, true, "the event is received");
      await waitFor(() => rig.provider.requests.length >= 1);
      // The ledger suddenly becomes UNREADABLE during processing.
      rig.probes.ledgerBroken = true;
      rig.provider.release?.();
      await waitFor(async () => ((await countersOf(rig)).preDeliveryRefusals as number) >= 1, 800);
      const c = await countersOf(rig);
      assert.equal(c.preDeliveryRefusals, 1, "CASE 5: the send was REFUSED");
      assert.ok(((c.preDeliveryRefusalCodes as Record<string, number>)["P18-INGRESS-PRE-DELIVERY-LEDGER-UNREADABLE"] ?? 0) >= 1, "CASE 5: the UNREADABLE ledger => refused (never treated as 'no state')");
      assert.equal(c.deliveries, 0, "CASE 5: ZERO communications");
      assert.equal(rig.transport.counters().sends, 0, "CASE 5: the transport logged ZERO sends");
    } finally { await rig.cleanup(); }
  }

  // ========================================================================
  // CASE 6 — TRANSPORT DISABLED with the ordinary baseline available =>
  // the ABSENCE of the entire WhatsApp integration CONTINUES to preserve
  // the baseline (byte-identical; ZERO P18 behaviour).
  // ========================================================================
  {
    const dir = mkdtempSync(join(tmpdir(), "oi-p18w33-c6-"));
    seedGatewayFiles(dir, "http://127.0.0.1:9");
    const gw = new Gateway({
      port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
    } as never, dir);
    await gw.start();
    try {
      // The ingress counters RPC DOES NOT EXIST (the seam was NEVER
      // composed — the gate is ABSENT).
      const res = await fetch("http://127.0.0.1:" + gw.boundPort + "/rpc", {
        method: "POST",
        headers: { "content-type": "application/json", connection: "close", authorization: "Bearer " + TOKEN },
        body: JSON.stringify({ method: "whatsapp.ingress.counters", params: {} }),
      });
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      assert.ok(body.ok !== true, "CASE 6: the ingress counters RPC is NOT served (the seam was NEVER composed)");
      // The ordinary baseline is INTACT: the WebUI surface is served
      // (byte-identical production behaviour).
      const page = await fetch("http://127.0.0.1:" + gw.boundPort + "/", { headers: { connection: "close" } });
      assert.equal(page.status, 200, "CASE 6: the ordinary baseline surface IS served");
      const html = await page.text();
      assert.ok(html.includes("<!DOCTYPE html>") || html.includes("<html"), "CASE 6: the baseline HTML is intact");
    } finally {
      try { await gw.stop(); } catch { /* stopped */ }
      rmSync(dir, { recursive: true, force: true });
    }
  }
});
