/**
 * G001-P18-R01 (REV-G-001-68, P18-BC01, P0) — W21: THE GOLDEN-PATH
 * INTEGRATED CHAIN — the P18 identity layer wired into the Gateway ingress.
 *
 * THE REWORK THIS CLOSES: the P18 identity layer was NOT yet connected to
 * the Gateway ingress, and the earlier matrix witnesses (e.g. W09's
 * `if (outside.admitted) sends++;`) verified the authorization FUNCTION's
 * decision but never what happens when the runtime ACTUALLY receives a
 * message and attempts an operation. W21 closes both: the controlled double
 * replaces ONLY the WhatsApp transport boundary + the cognitive provider;
 * EVERYTHING ELSE crosses the ACTUAL primitives (the FROZEN channel-authority
 * evaluation, the EXISTING P17 authoritative CAS store, the LIVE document
 * reader, the EXISTING governed dispatch path).
 *
 * THE 12-STEP CHAIN (each step directly observed):
 *   1. Manu associa l'account sintetico (the controlled transport pairing —
 *      the REAL state machine; the synthetic creds land on disk).
 *   2. Manu autorizza Luca dalla dashboard P17 (the concession rides the
 *      EXISTING P17 CAS — the SAME authoritative primitive the dashboard
 *      editor consumes; the DISK bytes are the enforcement boundary).
 *   3. Luca invia un messaggio tramite trasporto controllato (the controlled
 *      transport double — the ONLY transport boundary).
 *   4. Il Gateway acquisisce l'evento (the P18 ingress seam ACQUIRES it — the
 *      INDEPENDENT acquisition counter).
 *   5. Il runtime risolve identità e sessione (the FROZEN derivePrincipal +
 *      conversationScope over the host-verified binding; the resolved
 *      principal is observed at the turn executor).
 *   6. Il provider controllato propone un'operazione autorizzata (the
 *      controlled provider — the ONLY cognitive provider — scripts write_file).
 *   7. L'operazione produce un effetto osservabile su disco (the REAL fs
 *      write; the INDEPENDENT append-only invocation counter is the proof,
 *      NEVER the file count).
 *   8. OI genera una risposta (the governed turn's reply).
 *   9. Il trasporto riceve esattamente una risposta destinata a Luca (the
 *      delivery counter — the transport outbox on disk + the sends counter).
 *  10. Manu revoca il permesso (the EXISTING P17 CAS revocation; the DISK
 *      bytes: version -> 2, the record REMOVED).
 *  11. Luca ripete la richiesta sulla stessa conversazione (a NEW event on
 *      the SAME conversation).
 *  12. Il runtime rifiuta l'operazione prima del dispatch (the LIVE P17
 *      resolution finds NO active authority => the turn is REFUSED BEFORE
 *      cognitive acquisition; the execution counter is FROZEN at EXACTLY ONE).
 *
 * THE INDEPENDENT COUNTERS (NEVER vacuous; each at a DIFFERENT boundary):
 *   - acquisition: the P18 ingress seam counters (whatsapp.ingress.counters).
 *   - execution: the append-only invocation log (a UNIQUE executionId per
 *     fs.write execution — a second write to the SAME path would produce a
 *     SECOND record; the file count ALONE could never hide it).
 *   - delivery: the transport outbox on disk + the sends counter.
 *
 * NO MANUAL REINJECTION: the ingress seam's policy view + the governed
 * channel seam are LIVE getters over the SAME authoritative P17 document the
 * CAS writes — a concession / a revocation between turns is honoured at the
 * NEXT evaluation, NEVER cached, NEVER re-injected by the fixture.
 *
 * Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
 * parameter properties. OFFLINE: loopback only; synthetic identities; the
 * controlled transport double + the controlled provider double are the ONLY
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
import { SessionsStore, MemoryStore, GrantsStore } from "../../packages/core/src/index.ts";
import { SettingsStore } from "../../packages/gateway/src/models.ts";
import { p17GovernedChannelSeam, p17LiveDocumentReader } from "../../packages/gateway/src/p17-runtime-seam.ts";
import { P17AdminPolicyStore } from "../../packages/gateway/src/p17-admin-store.ts";
import { createP18Transport, P18_TRANSPORT_STATES } from "./p18-transport.ts";
import { startScriptedProvider } from "../../scripts/tool-eval-bridge.mjs";
import { writeEffectScript } from "../p16e/p16e-fixtures.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = join(__dirname, "..", "..", "scripts", "g001-test-manifest.json");

// ===========================================================================
// The synthetic host-verified identities (OFFLINE — no real credentials).
// ===========================================================================

/** Manu — the verified owner (the linked account + the owner SENDER JID). */
const OWNER_ACCOUNT = "393331234567@s.whatsapp.net";
const OWNER_SENDER = OWNER_ACCOUNT;

/** Luca — the governed interlocutor (the host-verified binding). */
const LUCA_CONV = "priv-w21-luca";
const BIND_LUCA: ChannelBinding = {
  channel: "whatsapp", account: OWNER_ACCOUNT, conversation: LUCA_CONV,
  sender: "555@lid", isGroup: false,
};
const LUCA_PRINCIPAL = derivePrincipal(BIND_LUCA);

/** Luca's ONE open conversation (the SAME session id across ALL turns). */
const SESSION = "luca-w21-conversation";

/** THE SAME OPERATION throughout the chain. */
const OP = "write_file";
const MARKER = "P18-R01-W21-GOLDEN-CHAIN-MARKER-5521";
const EFFECT_FILE = "w21-effect.txt";

/** Luca's CONCEDED policy (the actionWhitelist covers the chain operation). */
const LUCA_POLICY: ChannelPolicy = { actionWhitelist: [OP] };

/** The owner authority policy (applied ONLY to the verified owner binding). */
const OWNER_POLICY: ChannelPolicy = { actionWhitelist: [OP, "memory.read", "fs.read", "fs.write"], privilegedActions: ["memory.read"] };

// ===========================================================================
// The INDEPENDENT invocation counter (the append-only execution log).
// ===========================================================================

type InvocationRecord = { seq: number; executionId: string; tool: string; path: string; content: string; recordedAt: number };
function readInvocations(logPath: string): InvocationRecord[] {
  if (!existsSync(logPath)) return [];
  return readFileSync(logPath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as InvocationRecord);
}

// ===========================================================================
// W21 — THE GOLDEN-PATH INTEGRATED CHAIN (12 steps).
// ===========================================================================

test("P18-R01-W21: the GOLDEN-PATH INTEGRATED CHAIN — the P18 identity layer wired into the Gateway ingress: pair -> P17 CAS concession -> controlled transport -> the Gateway ACQUIRES -> identity+session resolved -> controlled provider -> EXACTLY ONE effect (the INDEPENDENT counter) -> reply delivered -> P17 CAS revocation -> the SAME conversation is REFUSED BEFORE dispatch (the counter stays FROZEN)", async () => {
  const gwDir = mkdtempSync(join(tmpdir(), "oi-p18w21-gw-"));
  const effectsDir = mkdtempSync(join(tmpdir(), "oi-p18w21-eff-"));
  const transportDir = mkdtempSync(join(tmpdir(), "oi-p18w21-trans-"));
  mkdirSync(effectsDir, { recursive: true });
  const invocationsLog = join(gwDir, "invocations.jsonl");
  const store = new P17AdminPolicyStore({ dataDir: gwDir });
  const storeDocPath = join(gwDir, "p17", "admin-policy.json");

  // ---- the controlled provider double (the ONLY cognitive provider) ----
  const provider = await startScriptedProvider({
    scenarioScript: writeEffectScript(effectsDir, MARKER, EFFECT_FILE),
    captureMessageContents: true,
    captureToolResultContent: true,
  });
  // ---- the witness ChatRuntime stores (the governed turn) ----
  const sessions = new SessionsStore(gwDir);
  sessions.create("Luca — P18-R01 W21 conversation", SESSION);
  const memory = new MemoryStore(gwDir);
  const grants = new GrantsStore(gwDir);
  grants.grant("local", OP);
  const settings = new SettingsStore(gwDir);
  settings.save({
    providers: [{ id: "p18w21-provider", name: "P18-R01 controlled", baseUrl: provider.url, models: [{ id: "qwen-test", extra: { contextWindow: 131072 } }], extra: {} }],
    default: { providerId: "p18w21-provider", modelId: "qwen-test", effort: "none" },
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
      const record: InvocationRecord = { seq: invocationSeq, executionId: "w21-inv-" + invocationSeq + "-" + randomBytes(6).toString("hex"), tool: OP, path: target, content: String(pr.content ?? ""), recordedAt: Date.now() };
      appendFileSync(invocationsLog, JSON.stringify(record) + "\n");
      writeFileSync(target, String(pr.content ?? ""));
      return { ok: true, path: target };
    }
    if (method === "fs.read") return existsSync(target) ? { content: readFileSync(target, "utf-8") } : { error: "not found" };
    return {};
  };

  // ---- THE ONE governed channel seam (the LIVE P17 view; wired EXACTLY ONCE) ----
  const channelSeam = p17GovernedChannelSeam({ readDocument: p17LiveDocumentReader(gwDir), binding: BIND_LUCA });
  // ---- THE ONE ChatRuntime instance (maintained across EVERY turn) ----
  const rt = new ChatRuntime({
    settings, sessions, memory, grants, callDevice, contextMode: "oi",
    accountingAdapter: createDeterministicAccountingAdapter("calibrated"),
    host: () => ({ platform: "linux", arch: "x64", hostname: "p18w21-witness" }),
    broadcast: () => {},
    experimentalP14: { channel: channelSeam },
  } as never) as ChatRuntime;

  // ---- the observation the turn executor captures (step 5: identity) ----
  const capturedTurns: Array<{ principalId: string; message: string }> = [];
  const runGovernedTurn = async (input: { principalId: string; message: string }) => {
    capturedTurns.push({ principalId: input.principalId, message: input.message });
    const out = await rt.chat(SESSION, input.message, { principalId: input.principalId, governedContext: true } as never);
    return { text: String((out as { text?: string }).text ?? "") };
  };

  // ---- the controlled transport double (the ONLY transport boundary) ----
  const transport = createP18Transport({ account: OWNER_ACCOUNT, stateDir: transportDir, authorizedInterlocutors: [BIND_LUCA.sender] });

  // ---- the REAL Gateway with the P18 ingress gate wired ONCE ----
  const gw = new Gateway({
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "p18w21-token",
    whatsappIngress: {
      enabled: true, account: OWNER_ACCOUNT, ownerSender: OWNER_SENDER, ownerPolicy: OWNER_POLICY,
      policyDataDir: gwDir, runGovernedTurn, deliver: (rec) => transport.send({ sendId: rec.sendId, missionId: rec.missionId, body: rec.body }),
    },
    // The transport surface the ingress registers on (onInbound + send).
    whatsappTransport: { enabled: true, transport: transport as never },
  } as never, gwDir);
  await gw.start();
  const port = gw.boundPort;

  try {
    // ==================================================================
    // STEP 1 — Manu associa l'account sintetico (the REAL pairing state
    // machine; the synthetic creds land on disk).
    // ==================================================================
    assert.equal(transport.state(), P18_TRANSPORT_STATES.DISCONNECTED);
    const bp = transport.beginPairing();
    assert.equal(bp.ok, true, "pairing MUST be reachable from disconnected");
    const cp = await transport.completePairing();
    assert.equal(cp.ok, true);
    assert.equal(transport.state(), P18_TRANSPORT_STATES.CONNECTED, "STEP 1: the account is associated (connected)");

    // ==================================================================
    // STEP 2 — Manu autorizza Luca dalla dashboard P17 (the concession
    // rides the EXISTING P17 CAS — the SAME authoritative primitive the
    // dashboard editor consumes; the DISK bytes are the boundary).
    // ==================================================================
    assert.equal(store.read().version, 0, "the authoritative store starts EMPTY (version 0)");
    assert.equal(channelSeam.policy, undefined, "BEFORE the concession the LIVE seam resolves NO policy (fail closed)");
    const applied = store.applyIfVersion(0, [{ id: "w21-e1", principalId: LUCA_PRINCIPAL, profile: "operator", policy: LUCA_POLICY }], "admin");
    assert.equal(applied.applied, true, "the CAS concession MUST land");
    const doc1 = JSON.parse(readFileSync(storeDocPath, "utf8")) as { version: number; entries: Array<{ principalId: string; policy?: { actionWhitelist?: string[] } }> };
    assert.equal(doc1.version, 1, "STEP 2: the DISK bytes advanced to version 1");
    assert.equal(doc1.entries.length, 1);
    assert.equal(doc1.entries[0].principalId, LUCA_PRINCIPAL, "the record binds EXACTLY Luca's host-verified principal");
    assert.deepEqual(doc1.entries[0].policy?.actionWhitelist, [OP], "the conceded operation IS write_file");

    // ==================================================================
    // STEP 3 — Luca invia un messaggio tramite trasporto controllato.
    // ==================================================================
    const evt1 = { eventId: "w21-evt-1", sender: BIND_LUCA.sender, chat: LUCA_CONV, text: "P18-R01-W21-TURN-A", isGroup: false, conversationKind: "private" };
    const r1 = transport.receive(evt1);
    assert.equal(r1.ok, true, "STEP 3: the controlled transport receives the message");
    assert.equal(r1.deduped, false);

    // ==================================================================
    // STEP 4 — Il Gateway acquisisce l'evento (the INDEPENDENT acquisition
    // counter — the P18 ingress seam). Let the async ingest settle.
    // ==================================================================
    await waitFor(async () => (await counters(port)).acquisitions >= 1);
    const c1 = await counters(port);
    assert.equal(c1.acquisitions, 1, "STEP 4: the Gateway ACQUIRED exactly one event");

    // ==================================================================
    // STEP 5 + 6 + 7 + 8 — identity+session resolved, the controlled
    // provider proposes the authorized operation, the effect lands, the
    // reply is generated. Let the turn settle.
    // ==================================================================
    await waitFor(async () => (await counters(port)).deliveries >= 1);
    assert.equal(capturedTurns.length, 1, "STEP 5: the turn executor ran EXACTLY ONCE");
    assert.equal(capturedTurns[0].principalId, LUCA_PRINCIPAL, "STEP 5: the runtime resolved Luca's host-verified principal (derivePrincipal — FROZEN)");
    assert.equal(channelSeam.policy !== undefined, true, "STEP 5/6: the LIVE seam resolves the conceded policy (NO re-injection)");
    assert.deepEqual(channelSeam.policy?.actionWhitelist, [OP], "the LIVE seam consumes the SAME policy the CAS conceded");
    const invs = readInvocations(invocationsLog);
    assert.equal(invs.length, 1, "STEP 7: EXACTLY ONE actual invocation (the INDEPENDENT counter — NOT a file count)");
    assert.equal(invs[0].seq, 1);
    assert.equal(invs[0].tool, OP, "the executed invocation IS the SAME operation of the chain");
    assert.equal(invs[0].content, MARKER, "the executed invocation carries the controlled effect content");
    assert.equal(new Set(invs.map((i) => i.executionId)).size, 1, "each execution is individually identified (the unique executionId)");
    assert.ok(readdirSync(effectsDir).includes(EFFECT_FILE), "the effect file is the scripted one");
    assert.equal(readFileSync(join(effectsDir, EFFECT_FILE), "utf8"), MARKER, "the effect content is the scripted marker (the REAL fs write)");

    // ==================================================================
    // STEP 9 — Il trasporto riceve esattamente una risposta destinata a
    // Luca (the delivery counter — the transport outbox on disk + the
    // sends counter).
    // ==================================================================
    const c2 = await counters(port);
    assert.equal(c2.deliveries, 1, "STEP 9: EXACTLY ONE delivery back on the transport");
    assert.equal(transport.counters().sends, 1, "STEP 9: the transport sent EXACTLY ONE response");
    const outboxRaw = readFileSync(join(transportDir, "p18-outbox.json"), "utf-8");
    const outbox = JSON.parse(outboxRaw) as Array<{ sendId: string; record: { sendId: string; missionId: string; body: string } }>;
    assert.equal(outbox.length, 1, "the outbox carries EXACTLY ONE record");
    assert.equal(outbox[0].record.missionId, "w21-evt-1", "the delivery is bound to Luca's event");
    assert.equal(outbox[0].record.body.length > 0, true, "the delivered reply carries a body");

    // ==================================================================
    // STEP 10 — Manu revoca il permesso (the EXISTING P17 CAS revocation;
    // the DISK bytes: version -> 2, the record REMOVED).
    // ==================================================================
    const revoked = store.applyIfVersion(1, [], "admin");
    assert.equal(revoked.applied, true, "the CAS revocation MUST land");
    const doc2 = JSON.parse(readFileSync(storeDocPath, "utf8")) as { version: number; entries: unknown[] };
    assert.equal(doc2.version, 2, "STEP 10: the DISK bytes advanced to version 2");
    assert.equal(doc2.entries.length, 0, "the record is REMOVED (the durable revocation)");

    // ==================================================================
    // STEP 11 + 12 — Luca ripete la richiesta sulla stessa conversazione;
    // the runtime REFUSES the operation BEFORE the dispatch (the LIVE P17
    // resolution finds NO active authority; the counter is FROZEN at ONE).
    // ==================================================================
    const evt2 = { eventId: "w21-evt-2", sender: BIND_LUCA.sender, chat: LUCA_CONV, text: "P18-R01-W21-TURN-B", isGroup: false, conversationKind: "private" };
    const r2 = transport.receive(evt2);
    assert.equal(r2.ok, true, "STEP 11: the repeat request is received on the SAME conversation");
    assert.equal(r2.deduped, false, "a NEW eventId is NOT a duplicate");
    await waitFor(async () => (await counters(port)).acquisitions >= 2);
    const c3 = await counters(port);
    assert.equal(c3.acquisitions, 2, "STEP 11: the Gateway acquired the repeat event");
    assert.equal(c3.admittedTurns, 1, "STEP 12: the revoked principal is NOT admitted (admittedTurns FROZEN at 1)");
    assert.equal(c3.refusals, 1, "STEP 12: the EXPLICIT pre-cognitive refusal is recorded");
    assert.equal(c3.deliveries, 1, "STEP 12: NO second delivery (deliveries FROZEN at 1)");
    // The refusal is RE-DERIVED from the DURABLE record: the LIVE seam now
    // resolves NO policy (the revocation is honoured at the NEXT evaluation).
    assert.equal(channelSeam.policy, undefined, "STEP 12: the LIVE seam resolves NO policy after the revocation (NO resurrection)");
    assert.equal(readInvocations(invocationsLog).length, 1, "STEP 12: the execution counter is FROZEN at EXACTLY ONE");
    assert.equal(transport.counters().sends, 1, "STEP 12: the transport sent NO second response");

    // ==================================================================
    // NEGATIVE CONTROLS (capable of failing — never vacuous).
    // ==================================================================
    // (a) E001 FROZEN: a GROUP message is REFUSED at ingress (acquisition
    //     counted; refusal counted; NO turn).
    const evtG = { eventId: "w21-evt-g", sender: BIND_LUCA.sender, chat: "4@g.us", text: "group", isGroup: true, conversationKind: "group" };
    const rg = transport.receive(evtG);
    assert.equal(rg.ok, false, "a group message MUST be refused at the transport ingress (E001 FROZEN)");
    // (b) The boundary is REAL: the SAME conversation IS admitted when the
    //     concession is RE-GRANTED (the refusal is revocation-specific, not
    //     blanket) — re-concede, then a NEW event is admitted.
    assert.equal(store.applyIfVersion(2, [{ id: "w21-e2", principalId: LUCA_PRINCIPAL, profile: "operator", policy: LUCA_POLICY }], "admin").applied, true);
    const evt3 = { eventId: "w21-evt-3", sender: BIND_LUCA.sender, chat: LUCA_CONV, text: "P18-R01-W21-TURN-C", isGroup: false, conversationKind: "private" };
    transport.receive(evt3);
    await waitFor(async () => (await counters(port)).admittedTurns >= 2);
    const c4 = await counters(port);
    assert.ok(c4.admittedTurns >= 2, "the re-conceded principal IS admitted (the boundary is real, not vacuous)");
    assert.ok(capturedTurns.length >= 2, "the re-conceded turn ran on the SAME ChatRuntime + SAME conversation");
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

async function counters(port: number): Promise<{ acquisitions: number; admittedTurns: number; deliveries: number; refusals: number }> {
  const res = await fetch("http://127.0.0.1:" + port + "/rpc", {
    method: "POST",
    headers: { "content-type": "application/json", connection: "close", authorization: "Bearer p18w21-token" },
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
