/**
 * G001-P18-R13 (REV-G-001-71, P18-BC12, P0 BLOCKING) — W32: LA REVOCA
 * PARZIALE DURANTE L'INFERENZA (the partial revocation during inference).
 *
 * THE GAP THIS CLOSES: the pre-delivery recheck verified ONLY that a
 * policy EXISTS (recheck.policy !== undefined). That proves the PRESENCE
 * of a policy but NOT that it authorizes the `reply` ACTION. In W31 the
 * fixture policy carried actionWhitelist:[write_file] ONLY — missing
 * `reply`. The P17 contract already distinguishes conversation, reply and
 * tool use: this distinction MUST be preserved by P18 (the reply
 * capability is NEVER conflated with the tool whitelist).
 *
 * THE FIX (P18-R13 — the gate explicitReplyAuthorization, ADDITIVE +
 * GATED: ABSENT => the production baseline is byte-identical): before
 * sending the seam (a) re-resolves the CURRENT policy (the LIVE reader —
 * NO cache); (b) evaluates the `reply` action EXPLICITLY through the
 * FROZEN evaluateChannelAction primitive (channel-authority-p14 —
 * REUSED, never forked); (c) applies the pertinent recipient constraints
 * (the recipient contract of the verified binding); (d) verifies the
 * authorization is STILL valid; (e) preserves the binding + connection
 * checks. A policy can keep existing while having LOST a specific
 * capability => the send is REFUSED with the explicit code
 * P18-INGRESS-PRE-DELIVERY-REPLY-NOT-AUTHORIZED (fail closed).
 *
 * THE SIX CASES (+ the separate unknown-sender discipline):
 *   1. chat + reply + write_file => the operation AND the reply are
 *      ALLOWED (the effect runs; the reply is delivered).
 *   2. chat + write_file WITHOUT reply => NO external reply (the effect
 *      may run — it was legitimately authorized — but the send is
 *      REFUSED at the send boundary).
 *   3. chat + reply WITHOUT write_file => NO privileged effect (the
 *      dispatch refuses the tool; the reply is delivered).
 *   4. revocation of ONLY reply during inference (the barrier holds the
 *      turn; the CAS removes `reply` but KEEPS write_file) => ZERO
 *      subsequent sends.
 *   5. policy STILL PRESENT but the recipient NO LONGER authorized
 *      (the authorizedRecipients whitelist no longer names Luca) =>
 *      ZERO affected sends.
 *   6. explicit restoration of reply (the CAS re-adds `reply`) => the
 *      new request is ALLOWED.
 *   + any administrative service reply toward an UNKNOWN sender is
 *     disciplined SEPARATELY (the ingress refuses BEFORE cognitive
 *     acquisition) WITHOUT disclosing reserved information.
 *
 * THE GATE DISCIPLINE: explicitReplyAuthorization is ADDITIVE + GATED —
 * resolved ONCE in the Gateway constructor into #whatsappIngress; ABSENT
 * => the production baseline is byte-identical (zero behaviour change);
 * PRESENT => additive, reversible, fail-closed. Node
 * --experimental-strip-types: NO enums, NO namespaces, NO constructor
 * parameter properties. OFFLINE: loopback only; synthetic identities;
 * the controlled transport + provider doubles are the ONLY doubles.
 * real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, appendFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { derivePrincipal } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelBinding, ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { createDeterministicAccountingAdapter } from "../../packages/gateway/src/core/token-accounting.ts";
import { SessionsStore, MemoryStore, GrantsStore } from "../../packages/core/src/index.ts";
import { SettingsStore } from "../../packages/gateway/src/models.ts";
import { P17AdminPolicyStore } from "../../packages/gateway/src/p17-admin-store.ts";
import { p17GovernedChannelSeam, p17LiveDocumentReader } from "../../packages/gateway/src/p17-runtime-seam.ts";
import { ChatRuntime } from "../../packages/gateway/src/chat.ts";
import { createP18IngressSeam } from "../../packages/gateway/src/p18-ingress-seam.ts";
import { createP18Transport, P18_TRANSPORT_STATES, type P18Transport } from "./p18-transport.ts";
import { startScriptedProvider } from "../../scripts/tool-eval-bridge.mjs";
import { writeEffectScript } from "../p16e/p16e-fixtures.ts";

// ===========================================================================
// The synthetic host-verified identities (OFFLINE — no real credentials).
// ===========================================================================

const OWNER_ACCOUNT = "393331234567@s.whatsapp.net";
const OWNER_SENDER = OWNER_ACCOUNT;
const LUCA_CONV = "priv-w32-luca";
const LUCA_SENDER = "555@lid";
const UNKNOWN_SENDER = "999@lid";
const BIND_LUCA: ChannelBinding = { channel: "whatsapp", account: OWNER_ACCOUNT, conversation: LUCA_CONV, sender: LUCA_SENDER, isGroup: false };
const LUCA_PRINCIPAL = derivePrincipal(BIND_LUCA);
const OP = "write_file";
const MARKER = "P18-R13-W32-PARTIAL-REVOCATION-4482";
const EFFECT_FILE = "w32-effect.txt";
const LUCA_SESSION = "w32-luca-session";
const TOKEN = "p18w32-token";

const OWNER_POLICY: ChannelPolicy = { actionWhitelist: [OP] };
/** chat + reply + tool: EVERYTHING authorized. */
const POL_FULL: ChannelPolicy = { actionWhitelist: ["chat", "reply", OP], authorizedRecipients: [LUCA_SENDER] };
/** chat + tool WITHOUT reply. */
const POL_NO_REPLY: ChannelPolicy = { actionWhitelist: ["chat", OP], authorizedRecipients: [LUCA_SENDER] };
/** chat + reply WITHOUT tool. */
const POL_NO_TOOL: ChannelPolicy = { actionWhitelist: ["chat", "reply"], authorizedRecipients: [LUCA_SENDER] };
/** the policy STILL PRESENT but the recipient NO LONGER authorized. */
const POL_RECIPIENT_GONE: ChannelPolicy = { actionWhitelist: ["chat", "reply", OP], authorizedRecipients: ["390000000000@s.whatsapp.net"] };

type InvocationRecord = { seq: number; executionId: string; tool: string; path: string; content: string };

// ===========================================================================
// The rig (ONE per case — fresh directories, fresh stores, fresh Gateway).
// ===========================================================================

interface W32Rig {
  gwDir: string; transportDir: string; effectsDir: string; invocationsLog: string;
  store: P17AdminPolicyStore;
  transport: P18Transport;
  gw: Gateway; port: number;
  provider: { url: string; close: () => void };
  deliveryCalls: Array<{ sendId: string; missionId: string; body: string; recipient?: string; conversation?: string }>;
  /** Whether the governed turn is currently HELD at the deterministic
   *  inference barrier. */
  held: () => boolean;
  /** Release the held turn (the barrier). */
  release: () => void;
  cleanup: () => Promise<void>;
}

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

async function buildRig(prefix: string, opts: { holdInference?: boolean } = {}): Promise<W32Rig> {
  const gwDir = mkdtempSync(join(tmpdir(), "oi-p18w32-" + prefix + "-gw-"));
  const transportDir = mkdtempSync(join(tmpdir(), "oi-p18w32-" + prefix + "-trans-"));
  const effectsDir = mkdtempSync(join(tmpdir(), "oi-p18w32-" + prefix + "-eff-"));
  const invocationsLog = join(gwDir, "invocations.jsonl");

  const provider = await startScriptedProvider({
    scenarioScript: writeEffectScript(effectsDir, MARKER, EFFECT_FILE),
    captureMessageContents: true,
  });

  // The INDEPENDENT invocation counter (append-only; unique executionId —
  // the file count is NOT the proof).
  let invocationSeq = 0;
  const callDevice = async (deviceId: string, method: string, params?: unknown) => {
    if (deviceId !== "local") return {};
    const pr = (params ?? {}) as { path?: string; content?: string };
    const target = typeof pr.path === "string" ? pr.path : "";
    if (!target.startsWith(effectsDir + "/")) throw new Error("local transport scope violation: " + target);
    if (method === "fs.write") {
      invocationSeq += 1;
      const record: InvocationRecord = { seq: invocationSeq, executionId: "w32-inv-" + invocationSeq + "-" + randomBytes(6).toString("hex"), tool: OP, path: target, content: String(pr.content ?? "") };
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
    providers: [{ id: "p18w32-provider", name: "P18-R13 controlled", baseUrl: provider.url, models: [{ id: "qwen-test", extra: { contextWindow: 131072 } }], extra: {} }],
    default: { providerId: "p18w32-provider", modelId: "qwen-test", effort: "none" },
  });
  const sessions = new SessionsStore(gwDir);
  sessions.create("Luca — P18-R13 W32 conversation", LUCA_SESSION);
  const memory = new MemoryStore(gwDir);

  const store = new P17AdminPolicyStore({ dataDir: gwDir });
  const readDocument = p17LiveDocumentReader(gwDir);
  const seam = p17GovernedChannelSeam({ readDocument, binding: BIND_LUCA });

  const transport = createP18Transport({
    account: OWNER_ACCOUNT, stateDir: transportDir,
    requireRecipientBinding: true,
    authorizedInterlocutors: [LUCA_SENDER],
  });

  // The deterministic inference barrier (case 4): while HELD, the governed
  // turn is suspended BETWEEN acquisition and delivery — the mutation
  // window.
  let hold = opts.holdInference === true;
  let capturedRelease: (() => void) | null = null;

  const deliveryCalls: W32Rig["deliveryCalls"] = [];

  const runtime = new ChatRuntime({
    settings, sessions, memory, grants,
    callDevice,
    contextMode: "oi",
    accountingAdapter: createDeterministicAccountingAdapter("calibrated"),
    host: () => ({ platform: "linux", arch: "x64", hostname: "p18w32-witness" }),
    broadcast: () => {},
    experimentalP14: { channel: seam },
  } as never) as ChatRuntime;

  const gw = new Gateway({
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: TOKEN,
    whatsappIngress: {
      enabled: true, account: OWNER_ACCOUNT, ownerSender: OWNER_SENDER, ownerPolicy: OWNER_POLICY,
      policyDataDir: gwDir,
      recipientBoundDelivery: true,
      preDeliveryReview: true,
      // ---- THE R13 GATE: the EXPLICIT reply authorization. ----
      explicitReplyAuthorization: true,
      trustedConnection: () => transport.state() === P18_TRANSPORT_STATES.CONNECTED,
      connectionGeneration: () => transport.connectionGeneration(),
      runGovernedTurn: async (input: { principalId: string; message: string }) => {
        if (hold) {
          hold = false;
          await new Promise<void>((res) => { capturedRelease = res; });
        }
        const out = await runtime.chat(LUCA_SESSION, input.message, { principalId: input.principalId, governedContext: true } as never);
        return { text: String((out as { text?: string }).text ?? "") };
      },
      deliver: (rec) => {
        deliveryCalls.push({ sendId: rec.sendId, missionId: rec.missionId, body: rec.body, recipient: (rec as { recipient?: string }).recipient, conversation: (rec as { conversation?: string }).conversation });
        return transport.send({ sendId: rec.sendId, missionId: rec.missionId, body: rec.body, recipient: (rec as { recipient?: string }).recipient, account: (rec as { account?: string }).account, conversation: (rec as { conversation?: string }).conversation });
      },
    },
    whatsappTransport: { enabled: true, transport: transport as never },
  } as never, gwDir);
  await gw.start();

  return {
    gwDir, transportDir, effectsDir, invocationsLog, store, transport, gw, port: gw.boundPort, provider, deliveryCalls,
    held: () => capturedRelease !== null,
    release: () => { if (capturedRelease) { const f = capturedRelease; capturedRelease = null; f(); } },
    cleanup: async () => {
      if (capturedRelease) { const f = capturedRelease; capturedRelease = null; try { f(); } catch { /* released */ } }
      try { await gw.stop(); } catch { /* stopped */ }
      transport.teardown();
      provider.close();
      rmSync(gwDir, { recursive: true, force: true });
      rmSync(transportDir, { recursive: true, force: true });
      rmSync(effectsDir, { recursive: true, force: true });
    },
  };
}

async function countersOf(rig: W32Rig): Promise<Record<string, number | Record<string, number>>> {
  const res = await fetch("http://127.0.0.1:" + rig.port + "/rpc", {
    method: "POST",
    headers: { "content-type": "application/json", connection: "close", authorization: "Bearer " + TOKEN },
    body: JSON.stringify({ method: "whatsapp.ingress.counters", params: {} }),
  });
  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: Record<string, number | Record<string, number>> };
  if (!body || body.ok !== true || !body.result) throw new Error("counters RPC failed");
  return body.result;
}

function evt(id: string, sender: string, text: string) {
  return { eventId: id, sender, chat: LUCA_CONV, text, isGroup: false, conversationKind: "private" };
}

// ===========================================================================
// W32 — LA REVOCA PARZIALE DURANTE L'INFERENZA.
// ===========================================================================

test("P18-R13-W32: la REVOCA PARZIALE DURANTE L'INFERENZA — il riesame pre-consegna valuta l'AZIONE reply ESPLICITAMENTE attraverso le primitive autorevoli FROZEN (la distinzione P17 conversation/reply/tool è PRESERVATA): chat+reply+write_file => operazione E risposta consentite; chat+write_file SENZA reply => NESSUNA risposta esterna; chat+reply SENZA write_file => NESSUN effetto privilegiato; revoca di SOLAMENTE reply durante l'inferenza => ZERO invii successivi; policy presente ma destinatario non più autorizzato => ZERO invii; ripristino esplicito di reply => la nuova richiesta è consentita; la disciplina verso un mittente sconosciuto è SEPARATA e senza divulgazione di informazioni riservate", async () => {
  // ========================================================================
  // CASE 1 — chat + reply + write_file => the operation AND the reply are
  // ALLOWED.
  // ========================================================================
  {
    const rig = await buildRig("c1");
    try {
      assert.equal(rig.store.applyIfVersion(0, [{ id: "w32-luca", principalId: LUCA_PRINCIPAL, profile: "operator", policy: POL_FULL }], "admin").applied, true, "the CAS concession lands");
      rig.transport.beginPairing();
      assert.equal((await rig.transport.completePairing()).ok, true, "the synthetic association lands");
      await waitFor(() => rig.transport.state() === P18_TRANSPORT_STATES.CONNECTED);
      const gen = rig.transport.connectionGeneration();
      const r = rig.transport.receive({ ...evt("w32-evt-1", LUCA_SENDER, "W32-C1-RICHIEDI"), generation: gen });
      assert.equal(r.ok, true, "the event is received on the controlled transport");
      await waitFor(() => readInvocations(rig.invocationsLog).length >= 1 && rig.transport.deliveryRecords().length >= 1);
      const c = await countersOf(rig);
      assert.equal(c.admittedTurns, 1, "CASE 1: the turn IS admitted (the policy exists AND is active)");
      assert.equal(c.recipientBoundDeliveries, 1, "CASE 1: the operation AND the reply are ALLOWED (the reply IS delivered)");
      assert.equal(c.preDeliveryRefusals, 0, "CASE 1: the review did NOT refuse");
      assert.equal(readInvocations(rig.invocationsLog).length, 1, "CASE 1: the authorized effect ran (the INDEPENDENT counter)");
      const rec = rig.transport.deliveryRecords()[0];
      assert.equal(rec.recipient, LUCA_SENDER, "CASE 1: the destinatario effettivo IS Luca");
    } finally { await rig.cleanup(); }
  }

  // ========================================================================
  // CASE 2 — chat + write_file WITHOUT reply => NO external reply (the
  // effect may run — it was legitimately authorized — but the send is
  // REFUSED at the send boundary).
  // ========================================================================
  {
    const rig = await buildRig("c2");
    try {
      assert.equal(rig.store.applyIfVersion(0, [{ id: "w32-luca", principalId: LUCA_PRINCIPAL, profile: "operator", policy: POL_NO_REPLY }], "admin").applied, true, "the CAS concession WITHOUT reply lands");
      rig.transport.beginPairing();
      assert.equal((await rig.transport.completePairing()).ok, true, "the synthetic association lands");
      await waitFor(() => rig.transport.state() === P18_TRANSPORT_STATES.CONNECTED);
      const gen = rig.transport.connectionGeneration();
      const r = rig.transport.receive({ ...evt("w32-evt-2", LUCA_SENDER, "W32-C2-RICHIEDI"), generation: gen });
      assert.equal(r.ok, true, "the event is received (the ingress decides)");
      await waitFor(async () => ((await countersOf(rig)).preDeliveryRefusals as number) >= 1);
      const c = await countersOf(rig);
      assert.equal(c.admittedTurns, 1, "CASE 2: the turn IS admitted (the policy EXISTS — the chat capability stands)");
      assert.equal(c.preDeliveryReviews, 1, "CASE 2: the review RAN");
      assert.equal(c.preDeliveryRefusals, 1, "CASE 2: the review REFUSED the send");
      assert.ok(((c.preDeliveryRefusalCodes as Record<string, number>)["P18-INGRESS-PRE-DELIVERY-REPLY-NOT-AUTHORIZED"] ?? 0) >= 1, "CASE 2: the refusal carries the EXPLICIT reply code (the policy keeps existing but has LOST the reply capability)");
      assert.equal(c.deliveries, 0, "CASE 2: NESSUNA risposta esterna");
      assert.equal(rig.transport.counters().sends, 0, "CASE 2: the transport logged ZERO sends");
      assert.equal(rig.deliveryCalls.length, 0, "CASE 2: the delivery port was NEVER reached");
      await waitFor(() => readInvocations(rig.invocationsLog).length >= 1);
      assert.equal(readInvocations(rig.invocationsLog).length, 1, "CASE 2: the authorized tool effect DID run (the chat+write_file capability stands — the revocation is PARTIAL)");
    } finally { await rig.cleanup(); }
  }

  // ========================================================================
  // CASE 3 — chat + reply WITHOUT write_file => NO privileged effect (the
  // dispatch refuses the tool; the reply IS delivered).
  // ========================================================================
  {
    const rig = await buildRig("c3");
    try {
      assert.equal(rig.store.applyIfVersion(0, [{ id: "w32-luca", principalId: LUCA_PRINCIPAL, profile: "operator", policy: POL_NO_TOOL }], "admin").applied, true, "the CAS concession WITHOUT tool lands");
      rig.transport.beginPairing();
      assert.equal((await rig.transport.completePairing()).ok, true, "the synthetic association lands");
      await waitFor(() => rig.transport.state() === P18_TRANSPORT_STATES.CONNECTED);
      const gen = rig.transport.connectionGeneration();
      const r = rig.transport.receive({ ...evt("w32-evt-3", LUCA_SENDER, "W32-C3-RICHIEDI"), generation: gen });
      assert.equal(r.ok, true, "the event is received");
      await waitFor(() => rig.transport.deliveryRecords().length >= 1);
      const c = await countersOf(rig);
      assert.equal(c.recipientBoundDeliveries, 1, "CASE 3: the reply IS delivered (the reply capability stands)");
      assert.equal(c.preDeliveryRefusals, 0, "CASE 3: the review did NOT refuse");
      await new Promise((res) => setTimeout(res, 250));
      assert.equal(readInvocations(rig.invocationsLog).length, 0, "CASE 3: NESSUN effetto privilegiato (the tool dispatch refused the write_file — the INDEPENDENT counter stays ZERO)");
      assert.equal(rig.transport.deliveryRecords()[0].recipient, LUCA_SENDER, "CASE 3: the destinatario effettivo IS Luca");
    } finally { await rig.cleanup(); }
  }

  // ========================================================================
  // CASE 4 — revocation of ONLY reply during inference (the barrier holds
  // the turn; the CAS removes `reply` but KEEPS write_file) => ZERO
  // subsequent sends.
  // ========================================================================
  {
    const rig = await buildRig("c4", { holdInference: true });
    try {
      assert.equal(rig.store.applyIfVersion(0, [{ id: "w32-luca", principalId: LUCA_PRINCIPAL, profile: "operator", policy: POL_FULL }], "admin").applied, true, "the CAS concession lands");
      rig.transport.beginPairing();
      assert.equal((await rig.transport.completePairing()).ok, true, "the synthetic association lands");
      await waitFor(() => rig.transport.state() === P18_TRANSPORT_STATES.CONNECTED);
      const gen = rig.transport.connectionGeneration();
      const r = rig.transport.receive({ ...evt("w32-evt-4", LUCA_SENDER, "W32-C4-RICHIEDI"), generation: gen });
      assert.equal(r.ok, true, "the event is received");
      // The barrier holds the turn MID-INFERENCE: wait until the governed
      // turn is actually HELD, THEN revoke ONLY reply via the CAS.
      await waitFor(() => rig.held());
      // The PARTIAL revocation: `reply` REMOVED, write_file KEPT.
      assert.equal(rig.store.applyIfVersion(1, [{ id: "w32-luca", principalId: LUCA_PRINCIPAL, profile: "operator", policy: POL_NO_REPLY }], "admin").applied, true, "the PARTIAL revocation lands (reply removed; write_file kept)");
      // The generation completes; the review runs at the send boundary.
      rig.release();
      await waitFor(async () => ((await countersOf(rig)).preDeliveryReviews as number) >= 1, 800);
      const c = await countersOf(rig);
      assert.equal(c.preDeliveryReviews, 1, "CASE 4: the review RAN at the send boundary");
      assert.equal(c.preDeliveryRefusals, 1, "CASE 4: the send was REFUSED");
      assert.ok(((c.preDeliveryRefusalCodes as Record<string, number>)["P18-INGRESS-PRE-DELIVERY-REPLY-NOT-AUTHORIZED"] ?? 0) >= 1, "CASE 4: the explicit reply code (the reply capability was revoked DURING the inference)");
      assert.equal(c.deliveries, 0, "CASE 4: ZERO subsequent sends");
      assert.equal(rig.transport.counters().sends, 0, "CASE 4: the transport logged ZERO sends");
    } finally { await rig.cleanup(); }
  }

  // ========================================================================
  // CASE 5 — the policy STILL PRESENT but the recipient NO LONGER
  // authorized => ZERO affected sends.
  // ========================================================================
  {
    const rig = await buildRig("c5");
    try {
      assert.equal(rig.store.applyIfVersion(0, [{ id: "w32-luca", principalId: LUCA_PRINCIPAL, profile: "operator", policy: POL_RECIPIENT_GONE }], "admin").applied, true, "the CAS concession lands (the policy EXISTS; the recipient whitelist no longer names Luca)");
      rig.transport.beginPairing();
      assert.equal((await rig.transport.completePairing()).ok, true, "the synthetic association lands");
      await waitFor(() => rig.transport.state() === P18_TRANSPORT_STATES.CONNECTED);
      const gen = rig.transport.connectionGeneration();
      const r = rig.transport.receive({ ...evt("w32-evt-5", LUCA_SENDER, "W32-C5-RICHIEDI"), generation: gen });
      assert.equal(r.ok, true, "the event is received (the ingress admits — the policy EXISTS)");
      await waitFor(async () => ((await countersOf(rig)).preDeliveryRefusals as number) >= 1);
      const c = await countersOf(rig);
      assert.equal(c.admittedTurns, 1, "CASE 5: the turn IS admitted (the policy is still present and active)");
      assert.equal(c.preDeliveryRefusals, 1, "CASE 5: the review REFUSED the send");
      assert.ok(((c.preDeliveryRefusalCodes as Record<string, number>)["P18-INGRESS-PRE-DELIVERY-REPLY-NOT-AUTHORIZED"] ?? 0) >= 1, "CASE 5: the explicit reply code (the recipient constraint is applied through the FROZEN primitive)");
      assert.equal(c.deliveries, 0, "CASE 5: ZERO affected sends");
      assert.equal(rig.transport.counters().sends, 0, "CASE 5: the transport logged ZERO sends");
    } finally { await rig.cleanup(); }
  }

  // ========================================================================
  // CASE 6 — explicit restoration of reply => the new request is ALLOWED.
  // ========================================================================
  {
    const rig = await buildRig("c6");
    try {
      assert.equal(rig.store.applyIfVersion(0, [{ id: "w32-luca", principalId: LUCA_PRINCIPAL, profile: "operator", policy: POL_NO_REPLY }], "admin").applied, true, "the concession WITHOUT reply lands");
      rig.transport.beginPairing();
      assert.equal((await rig.transport.completePairing()).ok, true, "the synthetic association lands");
      await waitFor(() => rig.transport.state() === P18_TRANSPORT_STATES.CONNECTED);
      let gen = rig.transport.connectionGeneration();
      // The first request: the reply is REFUSED (no reply capability).
      rig.transport.receive({ ...evt("w32-evt-6a", LUCA_SENDER, "W32-C6A-PRIMA"), generation: gen });
      await waitFor(async () => ((await countersOf(rig)).preDeliveryRefusals as number) >= 1);
      // The EXPLICIT restoration of reply (the CAS re-adds it).
      assert.equal(rig.store.applyIfVersion(1, [{ id: "w32-luca", principalId: LUCA_PRINCIPAL, profile: "operator", policy: POL_FULL }], "admin").applied, true, "the explicit restoration of reply lands");
      // The NEW request: the reply IS allowed.
      gen = rig.transport.connectionGeneration();
      rig.transport.receive({ ...evt("w32-evt-6b", LUCA_SENDER, "W32-C6B-DOPO"), generation: gen });
      await waitFor(() => rig.transport.deliveryRecords().length >= 1);
      const c = await countersOf(rig);
      assert.equal(c.deliveries, 1, "CASE 6: the NEW request IS allowed (the reply is delivered)");
      assert.equal(c.preDeliveryRefusals, 1, "CASE 6: ONLY the pre-restoration request was refused");
      assert.equal(rig.transport.deliveryRecords()[0].recipient, LUCA_SENDER, "CASE 6: the destinatario effettivo IS Luca");
    } finally { await rig.cleanup(); }
  }

  // ========================================================================
  // CASE 7 (the separate discipline) — an administrative service reply
  // toward an UNKNOWN sender: disciplined SEPARATELY (the ingress refuses
  // BEFORE cognitive acquisition) WITHOUT disclosing reserved
  // information. Observed at the ACTUAL seam boundary with directly-read
  // counters + a positive control.
  // ========================================================================
  {
    const dir = mkdtempSync(join(tmpdir(), "oi-p18w32-c7-"));
    try {
      const store = new P17AdminPolicyStore({ dataDir: dir });
      const delivered: Array<{ sendId: string }> = [];
      const seam = createP18IngressSeam({
        account: OWNER_ACCOUNT, ownerSender: OWNER_SENDER, ownerPolicy: OWNER_POLICY,
        policyDataDir: dir,
        explicitReplyAuthorization: true,
        recipientBoundDelivery: true,
        preDeliveryReview: true,
        runGovernedTurn: async () => ({ text: "ok" }),
        deliver: (rec) => { delivered.push({ sendId: rec.sendId }); return { ok: true }; },
      });
      // NO concession exists for the unknown sender.
      const outcome = await seam.ingest({ ...evt("w32-evt-unknown", UNKNOWN_SENDER, "W32-UNKNOWN-RICHIEDI") });
      assert.equal(outcome.ok, false, "CASE 7: the unknown sender is REFUSED");
      assert.equal(outcome.code, "P18-INGRESS-NO-ACTIVE-AUTHORITY", "CASE 7: the refusal carries the explicit ingress code (the discipline is SEPARATE — BEFORE cognitive acquisition)");
      const c7 = seam.counters();
      assert.equal(c7.refusals, 1, "CASE 7: the refusal IS counted");
      assert.equal(c7.deliveries, 0, "CASE 7: NO reply toward the unknown sender");
      assert.equal(delivered.length, 0, "CASE 7: the delivery port was NEVER reached");
      // WITHOUT disclosing reserved information: the refusal outcome +
      // the counters carry NO policy content.
      const dump = JSON.stringify(outcome) + JSON.stringify(c7) + JSON.stringify(delivered);
      for (const reserved of ["write_file", "actionWhitelist", "authorizedRecipients", MARKER]) {
        assert.ok(!dump.includes(reserved), "CASE 7: the refusal does NOT disclose reserved information (" + reserved + ")");
      }
      // The POSITIVE control (capable of failing): the SAME seam with an
      // authorized interlocutor DOES admit + deliver.
      assert.equal(store.applyIfVersion(0, [{ id: "w32-luca", principalId: LUCA_PRINCIPAL, profile: "operator", policy: POL_FULL }], "admin").applied, true, "the positive-control concession lands");
      const out2 = await seam.ingest(evt("w32-evt-luca-c7", LUCA_SENDER, "W32-C7-CONTROLLO"));
      assert.equal(out2.ok, true, "the positive control IS admitted (the refusal is NOT blanket)");
      assert.equal(delivered.length, 1, "the positive control IS delivered");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});
