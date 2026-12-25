/**
 * G001-P18-R03 (REV-G-001-68, P18-BC03, P0 BLOCKING) — W23: THE DURABLE
 * DEDUP INTEGRATED CHAIN — the E001 durable inbound lifecycle REUSED as
 * the AUTHORITATIVE dedup source.
 *
 * THE REWORK THIS CLOSES: the dedup Set guaranteed deduplication DURING
 * the process life; after a restart it LOST its content. R03 REUSES the
 * E001 durable inbound lifecycle (InboundLifecycle over the
 * PresenceEventLog dedup identity — REUSED, NEVER a second one): the Set
 * REMAINS the LOCAL optimization; the AUTHORITATIVE source is the
 * persistent event log. The event key considers the TRANSPORT namespace +
 * the ACCOUNT + the STABLE MESSAGE identifier + the CONVERSATION
 * dimensions.
 *
 * THE CHAIN (each step directly observed):
 *   1. Ricezione messaggio (the controlled transport delivers the event;
 *      the E001 lifecycle PERSISTS it — the dedup gate is the event log);
 *   2. Elaborazione e primo effetto (the gateway ingress ACQUIRES the
 *      event; the governed turn runs; the REAL effect lands — the
 *      INDEPENDENT append-only invocation counter is the proof);
 *   3. Riavvio sullo stesso data directory (a FRESH transport + a FRESH
 *      E001 lifecycle instance over the SAME directories — the persistent
 *      event log + the claim store survive; the in-memory Set is EMPTY);
 *   4. Riconsegna dello STESSO evento (the redelivery rides the E001
 *      lifecycle: the event-log dedup gate answers a DURABLE HIT);
 *   5. Nessuna seconda missione / nessun secondo effetto / nessuna
 *      seconda consegna cieca (the Phase-B counters are FROZEN at ZERO;
 *      the invocation log stays at EXACTLY ONE; the outbox on disk stays
 *      at EXACTLY ONE record; the E001 claim store RETURNS the existing
 *      claim — E-CE07: a later reservation creates NOTHING).
 *
 * NO IMPROPER COLLISIONS: two DISTINCT events carrying the SAME local
 * identifier but belonging to DIFFERENT accounts are DISTINCT occurrences
 * (the key includes the account namespace): BOTH are admitted, the event
 * log holds both with DISTINCT derived identities (the fail-closed
 * identity-collision check NEVER fires), and the local Set NEVER collides
 * them either.
 *
 * THE INDEPENDENT COUNTERS (directly observed; NEVER vacuous):
 *   - acquisition: the Phase-B ingress counters (FROZEN at ZERO — the
 *     redelivered event is NEVER acquired);
 *   - execution: the append-only invocation log (a UNIQUE executionId per
 *     fs.write execution — FROZEN at exactly ONE);
 *   - delivery: the transport sends counter + the outbox on disk (FROZEN
 *     at exactly ONE record);
 *   - the E001 lifecycle itself: the durable dedup decision (the
 *     duplicate flag) + the claim reservation (acquired=false).
 *
 * FAIL-CLOSED: a FAILED / invalid durable dedup decision refuses the
 * receive (DURABLE_DEDUP_FAILED — no mission on dedup uncertainty; never
 * a silent pass). ABSENT durableDedup => the in-memory Set stands alone
 * (the experimental baseline — W11 stands).
 *
 * Node --experimental-strip-types: NO enums, NO namespaces, NO
 * constructor parameter properties. OFFLINE: loopback only; synthetic
 * identities; the controlled transport + provider doubles are the ONLY
 * doubles. real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, appendFileSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { ChatRuntime } from "../../packages/gateway/src/chat.ts";
import { derivePrincipal } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelBinding, ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { createDeterministicAccountingAdapter } from "../../packages/gateway/src/core/token-accounting.ts";
import { SessionsStore, MemoryStore, GrantsStore, PresenceEventLog } from "../../packages/core/src/index.ts";
import { InboundLifecycle } from "../../packages/gateway/src/ordis-inbound-lifecycle.ts";
import { SettingsStore } from "../../packages/gateway/src/models.ts";
import { P17AdminPolicyStore } from "../../packages/gateway/src/p17-admin-store.ts";
import { p17GovernedChannelSeam, p17LiveDocumentReader } from "../../packages/gateway/src/p17-runtime-seam.ts";
import { createP18Transport, P18_TRANSPORT_STATES, P18_TRANSPORT_CODES, type P18DurableDedupInput, type P18DurableDedupPort } from "./p18-transport.ts";
import { startScriptedProvider } from "../../scripts/tool-eval-bridge.mjs";
import { writeEffectScript } from "../p16e/p16e-fixtures.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));

// ===========================================================================
// The synthetic host-verified identities (OFFLINE — no real credentials).
// ===========================================================================

/** Manu — the verified owner (the linked account + the owner SENDER JID). */
const OWNER_ACCOUNT = "393331234567@s.whatsapp.net";
const OWNER_SENDER = OWNER_ACCOUNT;

/** A DIFFERENT account (the collision-check dimension). */
const OTHER_ACCOUNT = "491112223333@s.whatsapp.net";

/** Luca — the governed interlocutor (the host-verified binding). */
const LUCA_CONV = "priv-w23-luca";
const BIND_LUCA: ChannelBinding = {
  channel: "whatsapp", account: OWNER_ACCOUNT, conversation: LUCA_CONV,
  sender: "555@lid", isGroup: false,
};
const LUCA_PRINCIPAL = derivePrincipal(BIND_LUCA);

/** Luca's ONE open conversation (the SAME session id across ALL turns). */
const SESSION = "luca-w23-conversation";

/** THE SAME OPERATION throughout the chain. */
const OP = "write_file";
const MARKER = "P18-R03-W23-DURABLE-DEDUP-MARKER-7731";
const EFFECT_FILE = "w23-effect.txt";

/** Luca's CONCEDED policy (the actionWhitelist covers the chain operation). */
const LUCA_POLICY: ChannelPolicy = { actionWhitelist: [OP] };

/** The owner authority policy (applied ONLY to the verified owner binding). */
const OWNER_POLICY: ChannelPolicy = { actionWhitelist: [OP, "memory.read", "fs.read", "fs.write"], privilegedActions: ["memory.read"] };

/** THE SAME EVENT throughout the chain (the stable message identifier). */
const EVT_ID = "w23-evt-1";
const EVT1 = { eventId: EVT_ID, sender: BIND_LUCA.sender, chat: LUCA_CONV, text: "P18-R03-W23-TURN-A", isGroup: false, conversationKind: "private" };

// ===========================================================================
// The INDEPENDENT invocation counter (the append-only execution log).
// ===========================================================================

type InvocationRecord = { seq: number; executionId: string; tool: string; path: string; content: string; recordedAt: number };
function readInvocations(logPath: string): InvocationRecord[] {
  if (!existsSync(logPath)) return [];
  return readFileSync(logPath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as InvocationRecord);
}

// ===========================================================================
// The E001 durable dedup adapter (the ACTUAL InboundLifecycle REUSED —
// NEVER a second lifecycle, NEVER a second message broker).
// ===========================================================================

function durableDedupFor(lifecycle: InboundLifecycle, sink: string[]): P18DurableDedupPort {
  return {
    ingest(input: P18DurableDedupInput): { duplicate: boolean } {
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

// ===========================================================================
// W23 — THE DURABLE DEDUP INTEGRATED CHAIN.
// ===========================================================================

test("P18-R03-W23: the DURABLE DEDUP INTEGRATED CHAIN — receive -> first effect -> RESTART on the same data dir -> redelivery of the SAME event -> the E001 lifecycle answers a DURABLE dedup HIT: NO second mission / NO second effect / NO second blind delivery; two DISTINCT events with the SAME local identifier under DIFFERENT accounts NEVER collide improperly", async () => {
  const gwDir = mkdtempSync(join(tmpdir(), "oi-p18w23-gw-"));
  const effectsDir = mkdtempSync(join(tmpdir(), "oi-p18w23-eff-"));
  const transportDir = mkdtempSync(join(tmpdir(), "oi-p18w23-trans-"));
  const transportDirOther = mkdtempSync(join(tmpdir(), "oi-p18w23-transother-"));
  mkdirSync(effectsDir, { recursive: true });
  const invocationsLog = join(gwDir, "invocations.jsonl");
  // The E001 durable stores (the SAME data directory survives the restart).
  const eventLogDir = join(gwDir, "p18-e001-eventlog");
  const claimsDir = join(gwDir, "p18-e001-claims");
  const store = new P17AdminPolicyStore({ dataDir: gwDir });

  // ---- the controlled provider double (the ONLY cognitive provider) ----
  const provider = await startScriptedProvider({
    scenarioScript: writeEffectScript(effectsDir, MARKER, EFFECT_FILE),
    captureMessageContents: true,
    captureToolResultContent: true,
  });
  // ---- the witness ChatRuntime stores (the governed turn) ----
  const sessions = new SessionsStore(gwDir);
  sessions.create("Luca — P18-R03 W23 conversation", SESSION);
  const memory = new MemoryStore(gwDir);
  const grants = new GrantsStore(gwDir);
  grants.grant("local", OP);
  const settings = new SettingsStore(gwDir);
  settings.save({
    providers: [{ id: "p18w23-provider", name: "P18-R03 controlled", baseUrl: provider.url, models: [{ id: "qwen-test", extra: { contextWindow: 131072 } }], extra: {} }],
    default: { providerId: "p18w23-provider", modelId: "qwen-test", effort: "none" },
  });

  // ---- the INDEPENDENT invocation counter (append-only; unique executionId) ----
  let invocationSeq = 0;
  const callDevice = async (deviceId: string, method: string, params?: unknown) => {
    if (deviceId !== "local") return {};
    const pr = (params ?? {}) as { path?: string; content?: string };
    const target = typeof pr.path === "string" ? pr.path : "";
    if (!target.startsWith(effectsDir + "/")) throw new Error("local transport scope violation: " + target);
    if (method === "fs.write") {
      invocationSeq += 1;
      const record: InvocationRecord = { seq: invocationSeq, executionId: "w23-inv-" + invocationSeq + "-" + randomBytes(6).toString("hex"), tool: OP, path: target, content: String(pr.content ?? ""), recordedAt: Date.now() };
      appendFileSync(invocationsLog, JSON.stringify(record) + "\n");
      writeFileSync(target, String(pr.content ?? ""));
      return { ok: true, path: target };
    }
    if (method === "fs.read") return existsSync(target) ? { content: readFileSync(target, "utf-8") } : { error: "not found" };
    return {};
  };

  // ---- THE ONE governed channel seam (the LIVE P17 view; wired EXACTLY
  // ONCE — the SAME discipline as the W21 golden chain) ----
  const channelSeam = p17GovernedChannelSeam({ readDocument: p17LiveDocumentReader(gwDir), binding: BIND_LUCA });
  // ---- THE ONE governed ChatRuntime instance (Phase A) ----
  const rt = new ChatRuntime({
    settings, sessions, memory, grants, callDevice, contextMode: "oi",
    accountingAdapter: createDeterministicAccountingAdapter("calibrated"),
    host: () => ({ platform: "linux", arch: "x64", hostname: "p18w23-witness" }),
    broadcast: () => {},
    experimentalP14: { channel: channelSeam },
  } as never) as ChatRuntime;

  const capturedTurns: Array<{ principalId: string; message: string }> = [];
  const runGovernedTurnA = async (input: { principalId: string; message: string }) => {
    capturedTurns.push({ principalId: input.principalId, message: input.message });
    const out = await rt.chat(SESSION, input.message, { principalId: input.principalId, governedContext: true } as never);
    return { text: String((out as { text?: string }).text ?? "") };
  };

  // ---- PHASE A: the E001 lifecycle instance #1 + the transport #1 ----
  const eventLogA = new PresenceEventLog({ stateDir: eventLogDir });
  const lifecycleA = new InboundLifecycle({ enabled: true, eventLog: eventLogA, stateDir: claimsDir });
  const ingestedA: string[] = [];
  const transportA = createP18Transport({ account: OWNER_ACCOUNT, stateDir: transportDir, authorizedInterlocutors: [BIND_LUCA.sender], durableDedup: durableDedupFor(lifecycleA, ingestedA) });

  const gwA = new Gateway({
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "p18w23-token",
    whatsappIngress: {
      enabled: true, account: OWNER_ACCOUNT, ownerSender: OWNER_SENDER, ownerPolicy: OWNER_POLICY,
      policyDataDir: gwDir, runGovernedTurn: runGovernedTurnA,
      deliver: (rec) => transportA.send({ sendId: rec.sendId, missionId: rec.missionId, body: rec.body }),
    },
    whatsappTransport: { enabled: true, transport: transportA as never },
  } as never, gwDir);
  await gwA.start();
  const portA = gwA.boundPort;

  try {
    // ==================================================================
    // STEP 1 — pair + concede + RECEIVE (the E001 lifecycle PERSISTS the
    // event — the dedup gate is the event log).
    // ==================================================================
    assert.equal((await (transportA.beginPairing(), transportA.completePairing())).ok, true);
    assert.equal(transportA.state(), P18_TRANSPORT_STATES.CONNECTED);
    assert.equal(store.applyIfVersion(0, [{ id: "w23-e1", principalId: LUCA_PRINCIPAL, profile: "operator", policy: LUCA_POLICY }], "admin").applied, true);
    const r1 = transportA.receive(EVT1);
    assert.equal(r1.ok, true, "STEP 1: the controlled transport receives the message");
    assert.equal(r1.deduped, false);
    // The E001 lifecycle PERSISTED the event (the authoritative source).
    assert.equal(ingestedA.length, 1, "STEP 1: the E001 lifecycle ingested EXACTLY ONE occurrence");
    const occA = ingestedA[0];

    // The in-process DUPLICATE rides the LOCAL optimization (the Set):
    // the durable source is NOT re-consulted (no second write).
    const r1dup = transportA.receive(EVT1);
    assert.equal(r1dup.ok, true);
    assert.equal(r1dup.deduped, true, "the in-process duplicate is deduplicated by the LOCAL optimization");
    assert.equal(r1dup.code, P18_TRANSPORT_CODES.DUPLICATE_EVENT);
    assert.equal(transportA.counters().dedupHits, 1);
    assert.equal(ingestedA.length, 1, "the LOCAL optimization NEVER re-consults the durable source");

    // ==================================================================
    // STEP 2 — ELABORAZIONE + PRIMO EFFETTO (the gateway ingress ACQUIRES
    // the event; the governed turn runs; the REAL effect lands — the
    // INDEPENDENT invocation counter is the proof).
    // ==================================================================
    await waitFor(async () => (await counters(portA, "p18w23-token")).deliveries >= 1);
    const cA = await counters(portA, "p18w23-token");
    assert.equal(cA.acquisitions, 1, "STEP 2: the Gateway ACQUIRED exactly one event");
    assert.equal(cA.admittedTurns, 1);
    assert.equal(cA.deliveries, 1, "STEP 2: EXACTLY ONE delivery");
    assert.equal(capturedTurns.length, 1);
    assert.equal(capturedTurns[0].principalId, LUCA_PRINCIPAL);
    const invsA = readInvocations(invocationsLog);
    assert.equal(invsA.length, 1, "STEP 2: EXACTLY ONE actual invocation (the INDEPENDENT counter)");
    assert.equal(invsA[0].content, MARKER);
    assert.ok(readdirSync(effectsDir).includes(EFFECT_FILE));
    assert.equal(readFileSync(join(effectsDir, EFFECT_FILE), "utf8"), MARKER);
    assert.equal(transportA.counters().sends, 1, "STEP 2: EXACTLY ONE send on the transport");
    // The mission admission (the E001 EXCLUSIVE claim — durable BEFORE the
    // turn would run; observed here as the mission-admitted derivation).
    const claimA = lifecycleA.reserveProcessing(occA, LUCA_PRINCIPAL);
    assert.equal(claimA.acquired, true, "STEP 2: the EXCLUSIVE claim is acquired ONCE");

    // ==================================================================
    // STEP 3 — RESTART on the SAME data directory: a FRESH transport + a
    // FRESH E001 lifecycle instance over the SAME directories (the
    // persistent event log + the claim store survive; the Set is EMPTY).
    // ==================================================================
    eventLogA.close(); // cede ownership (the Phase-B instance owns the store)
    try { await gwA.stop(); } catch { /* already stopped */ }
    transportA.teardown();

    const eventLogB = new PresenceEventLog({ stateDir: eventLogDir });
    const lifecycleB = new InboundLifecycle({ enabled: true, eventLog: eventLogB, stateDir: claimsDir });
    const ingestedB: string[] = [];
    const transportB = createP18Transport({ account: OWNER_ACCOUNT, stateDir: transportDir, authorizedInterlocutors: [BIND_LUCA.sender], durableDedup: durableDedupFor(lifecycleB, ingestedB) });
    let phaseBTurns = 0;
    const gwB = new Gateway({
      port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "p18w23-token",
      whatsappIngress: {
        enabled: true, account: OWNER_ACCOUNT, ownerSender: OWNER_SENDER, ownerPolicy: OWNER_POLICY,
        policyDataDir: gwDir,
        runGovernedTurn: async (input) => { phaseBTurns += 1; return { text: "phase-b-never-runs" }; },
        deliver: (rec) => transportB.send({ sendId: rec.sendId, missionId: rec.missionId, body: rec.body }),
      },
      whatsappTransport: { enabled: true, transport: transportB as never },
    } as never, gwDir);
    await gwB.start();
    const portB = gwB.boundPort;
    // The restart: the session is RESTORED from the persisted state (the
    // SAME data directory); the in-memory Set is EMPTY.
    assert.equal(transportB.restore().ok, true, "STEP 3: the transport restores from the persisted session");
    assert.equal(transportB.state(), P18_TRANSPORT_STATES.CONNECTED);
    assert.equal(transportB.counters().dedupHits, 0, "STEP 3: the LOCAL Set is EMPTY after the restart");

    try {
      // ==============================================================
      // STEP 4 — RICONSEGNADELLO STESSO EVENTO (the redelivery rides the
      // E001 lifecycle: the event-log dedup gate answers a DURABLE HIT).
      // ==============================================================
      const red = transportB.receive(EVT1);
      assert.equal(red.ok, true, "STEP 4: the redelivery is received");
      assert.equal(red.deduped, true, "STEP 4: the E001 lifecycle answers a DURABLE dedup HIT");
      assert.equal(red.code, P18_TRANSPORT_CODES.DUPLICATE_EVENT_DURABLE, "the AUTHORITATIVE (durable) dedup code");
      assert.equal(ingestedB.length, 1);
      assert.equal(ingestedB[0], occA, "STEP 4: the SAME occurrence identity (the derived eventId)");

      // =============================================================
      // STEP 5 — NESSUNA SECONDA MISSIONE / NESSUN SECONDO EFFETTO /
      // NESSUNA SECONDA CONSEGNA CIECA (the Phase-B counters FROZEN at
      // ZERO; the effect log FROZEN at ONE; the outbox FROZEN at ONE).
      // =============================================================
      await new Promise((r) => setTimeout(r, 150)); // settle window
      const cB = await counters(portB, "p18w23-token");
      assert.equal(cB.acquisitions, 0, "STEP 5: the redelivered event is NEVER acquired (NO second mission)");
      assert.equal(cB.admittedTurns, 0, "STEP 5: NO admitted turn");
      assert.equal(cB.deliveries, 0, "STEP 5: NO delivery (NO second blind delivery)");
      assert.equal(phaseBTurns, 0, "STEP 5: the Phase-B governed turn NEVER ran");
      assert.equal(readInvocations(invocationsLog).length, 1, "STEP 5: the effect counter is FROZEN at EXACTLY ONE");
      assert.equal(new Set(readInvocations(invocationsLog).map((i) => i.executionId)).size, 1);
      assert.equal(transportB.counters().sends, 0, "STEP 5: the transport sent NOTHING after the restart");
      assert.equal(transportB.counters().missions, 0, "STEP 5: NO mission after the restart");
      const outboxRaw = readFileSync(join(transportDir, "p18-outbox.json"), "utf-8");
      const outbox = JSON.parse(outboxRaw) as Array<{ record: { missionId: string } }>;
      assert.equal(outbox.length, 1, "STEP 5: the outbox on disk carries EXACTLY ONE record (the Phase-A delivery)");
      assert.equal(outbox[0].record.missionId, EVT_ID);
      // The E001 claim level: a SECOND reservation RETURNS the existing
      // claim and creates NOTHING (E-CE07).
      const claimB = lifecycleB.reserveProcessing(occA, LUCA_PRINCIPAL);
      assert.equal(claimB.acquired, false, "STEP 5: E-CE07 — the existing claim is RETURNED (NO second mission claim)");

      // ==============================================================
      // NO IMPROPER COLLISIONS: two DISTINCT events with the SAME local
      // identifier belonging to DIFFERENT accounts (the key includes the
      // account namespace): BOTH admitted; the event log holds both with
      // DISTINCT derived identities (the fail-closed identity-collision
      // check NEVER fires).
      // ==============================================================
      const transportOther = createP18Transport({ account: OTHER_ACCOUNT, stateDir: transportDirOther, authorizedInterlocutors: [], durableDedup: durableDedupFor(lifecycleB, ingestedB) });
      assert.equal((await (transportOther.beginPairing(), transportOther.completePairing())).ok, true);
      const cross = transportOther.receive({ eventId: EVT_ID, sender: BIND_LUCA.sender, chat: LUCA_CONV, text: "P18-R03-W23-CROSS-ACCOUNT", isGroup: false, conversationKind: "private" });
      assert.equal(cross.ok, true, "the SAME local identifier under a DIFFERENT account is a DISTINCT event");
      assert.equal(cross.deduped, false, "NO improper collision (the account namespace is part of the key)");
      assert.equal(transportOther.counters().missions, 1);
      const events = eventLogB.list({});
      const keyA = "p18-whatsapp:" + OWNER_ACCOUNT + ":" + LUCA_CONV + ":" + EVT_ID;
      const keyB = "p18-whatsapp:" + OTHER_ACCOUNT + ":" + LUCA_CONV + ":" + EVT_ID;
      const occAList = events.filter((e) => e.dedupKey === keyA);
      const occBList = events.filter((e) => e.dedupKey === keyB);
      assert.equal(occAList.length, 1, "the event log holds EXACTLY ONE occurrence for account A");
      assert.equal(occBList.length, 1, "the event log holds EXACTLY ONE occurrence for account B");
      assert.notEqual(occAList[0].eventId, occBList[0].eventId, "the two occurrences carry DISTINCT derived identities (NO identity collision)");
    } finally {
      try { await gwB.stop(); } catch { /* already stopped */ }
      transportB.teardown();
      eventLogB.close();
    }
  } finally {
    provider.close();
    rmSync(gwDir, { recursive: true, force: true });
    rmSync(effectsDir, { recursive: true, force: true });
    rmSync(transportDir, { recursive: true, force: true });
    rmSync(transportDirOther, { recursive: true, force: true });
  }
});

// ===========================================================================
// Helpers.
// ===========================================================================

async function counters(port: number, token: string): Promise<{ acquisitions: number; admittedTurns: number; deliveries: number; refusals: number }> {
  const res = await fetch("http://127.0.0.1:" + port + "/rpc", {
    method: "POST",
    headers: { "content-type": "application/json", connection: "close", authorization: "Bearer " + token },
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
