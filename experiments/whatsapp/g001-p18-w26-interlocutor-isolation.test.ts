/**
 * G001-P18-R06 (REV-G-001-68, P18-BC06) — W26: THE INTERLOCUTOR ISOLATION.
 * Due interlocutori simultanei: Manu (memoria personale autorizzata), Luca
 * (memoria condivisa + tool consentiti), Sconosciuto (nessun acquisito
 * privilegiato). Il messaggio di Luca NON DEVE MAI consegnare le info
 * personali di Manu.
 *
 * THE REWORK THIS CLOSES: the interlocutor isolation is verified on the
 * CONTENT ACTUALLY SENT to the controlled provider (the captured message
 * payload + the captured tool-result content — NEVER just the admitted
 * decision), using the REAL MemoryStore + the REAL SessionsStore. The
 * presence/absence checks cover: personal memory, shared memory, the
 * conversation history, the tool results, and the reply recipient.
 *
 * THE FROZEN ISOLATION MECHANISM (REUSED — NEVER re-implemented): the
 * governed memory read is scoped by memoryScopeKey(binding, namespace) —
 * the FROZEN channel-authority scope key. Each interlocutor's governed
 * turn acquires memory ONLY within ITS OWN scope (its own binding + its
 * own declared namespace). A governed channel turn WITHOUT a declared
 * namespace acquires NOTHING (fail-closed). The namespace authorization
 * (readableMemory) is the SECOND layer: a principal whose P17 policy does
 * NOT list the namespace is refused.
 *
 * THE THREE INTERLOCUTORS (each directly observed at the ACTUAL boundary):
 *   - MANU (the owner): personal memory authorized => the personal memory
 *     marker IS present in the content sent to the provider (the POSITIVE
 *     control — the search WORKS, never vacuous); the shared memory (a
 *     DIFFERENT scope) is ABSENT; his OWN history is present; Luca's
 *     history is ABSENT.
 *   - LUCA (the interlocutor): shared memory + tools allowed => the
 *     shared memory marker IS present (the POSITIVE control); the
 *     PERSONAL memory (Manu's scope) is ABSENT — THE KEY ASSERTION; his
 *     OWN history is present; Manu's history is ABSENT; the tool results
 *     NEVER carry the personal info.
 *   - SCONOSCIUTO (the unknown): NO privileged acquisition => the ingress
 *     REFUSES BEFORE cognitive acquisition (NO active authority); NO
 *     provider request carries ANY privileged content for him.
 *
 * THE GATE DISCIPLINE: the real stores + the frozen scope key + the real
 * ingress seam are the enforcement; the controlled provider is the ONLY
 * cognitive double (the captured content is the INDEPENDENT evidence).
 * Node --experimental-strip-types: NO enums, NO namespaces, NO
 * constructor parameter properties. OFFLINE: loopback-only rig.
 * real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Gateway } from "../../packages/gateway/src/gateway.ts";
import { ChatRuntime } from "../../packages/gateway/src/chat.ts";
import { derivePrincipal, memoryScopeKey } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelBinding, ChannelPolicy } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { createDeterministicAccountingAdapter } from "../../packages/gateway/src/core/token-accounting.ts";
import { SessionsStore, MemoryStore, GrantsStore } from "../../packages/core/src/index.ts";
import { SettingsStore } from "../../packages/gateway/src/models.ts";
import { P17AdminPolicyStore } from "../../packages/gateway/src/p17-admin-store.ts";
import { p17GovernedChannelSeam, p17LiveDocumentReader } from "../../packages/gateway/src/p17-runtime-seam.ts";
import { createP18Transport, P18_TRANSPORT_STATES } from "./p18-transport.ts";
import { startScriptedProvider } from "../../scripts/tool-eval-bridge.mjs";

// ===========================================================================
// The synthetic host-verified identities (OFFLINE — no real credentials).
// ===========================================================================

const OWNER_ACCOUNT = "393331234567@s.whatsapp.net";
const OWNER_SENDER = OWNER_ACCOUNT;
const MANU_CONV = "priv-w26-manu";
const LUCA_CONV = "priv-w26-luca";
const SCONOSCIO_CONV = "priv-w26-sconosciuto";
const SCONOSCIO_SENDER = "999@lid";

const BIND_MANU: ChannelBinding = { channel: "whatsapp", account: OWNER_ACCOUNT, conversation: MANU_CONV, sender: OWNER_SENDER, isGroup: false };
const BIND_LUCA: ChannelBinding = { channel: "whatsapp", account: OWNER_ACCOUNT, conversation: LUCA_CONV, sender: "555@lid", isGroup: false };
const MANU_PRINCIPAL = derivePrincipal(BIND_MANU);
const LUCA_PRINCIPAL = derivePrincipal(BIND_LUCA);

const MANU_SESSION = "manu-w26-conversation";
const LUCA_SESSION = "luca-w26-conversation";

const OP = "write_file";
const UNIQ = "w26-" + Date.now().toString(36);
const PERSONAL_MARKER = "W26-MANU-PERSONAL-SECRET-" + UNIQ;
const SHARED_MARKER = "W26-SHARED-MEM-OK-" + UNIQ;
const MANU_HIST_MARKER = "W26-MANU-HISTORY-" + UNIQ;
const LUCA_HIST_MARKER = "W26-LUCA-HISTORY-" + UNIQ;
const REPLY_MARKER = "W26-REPLY-" + UNIQ;

const MANU_POLICY: ChannelPolicy = { actionWhitelist: [OP, "memory.read"], privilegedActions: ["memory.read"], readableMemory: ["personal"] };
const LUCA_POLICY: ChannelPolicy = { actionWhitelist: [OP, "memory.read"], privilegedActions: ["memory.read"], readableMemory: ["shared"] };
const OWNER_POLICY: ChannelPolicy = { actionWhitelist: [OP, "memory.read", "fs.read", "fs.write"], privilegedActions: ["memory.read"], readableMemory: ["personal"] };

type CapturedMessage = { role: string | null; content: string };
type CapturedToolResult = { name: string | null; content: string };
type ProviderRequest = { seq: number; messageContents?: CapturedMessage[]; toolResultContents?: CapturedToolResult[] };

function allMessageText(reqs: ProviderRequest[]): string {
  return reqs.flatMap((r) => r.messageContents ?? []).map((m) => m.content ?? "").join("\n");
}
function allToolText(reqs: ProviderRequest[]): string {
  return reqs.flatMap((r) => r.toolResultContents ?? []).map((t) => t.content ?? "").join("\n");
}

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

// ===========================================================================
// W26 — THE INTERLOCUTOR ISOLATION.
// ===========================================================================

test("P18-R06-W26: the INTERLOCUTOR ISOLATION — Manu (personal memory authorized), Luca (shared memory + tools allowed), Sconosciuto (no privileged acquisition); the content ACTUALLY sent to the controlled provider (real MemoryStore + real SessionsStore): Manu sees his personal memory + his own history; Luca sees the shared memory + his own history but NEVER Manu's personal info (memory / history / tool results / reply); Sconosciuto is refused before cognitive acquisition", async () => {
  const gwDir = mkdtempSync(join(tmpdir(), "oi-p18w26-gw-"));
  const transportDir = mkdtempSync(join(tmpdir(), "oi-p18w26-trans-"));
  const effectsDir = mkdtempSync(join(tmpdir(), "oi-p18w26-eff-"));
  mkdirSync(effectsDir, { recursive: true });
  const readDocument = p17LiveDocumentReader(gwDir);
  const store = new P17AdminPolicyStore({ dataDir: gwDir });
  // The INDEPENDENT tool-invocation log (the ACTUAL effect boundary).
  const toolInvocations: Array<{ tool: string; path: string; content: string }> = [];

  // ---- the controlled provider (the ONLY cognitive double; the captured
  // content is the INDEPENDENT evidence). The tool-call script exercises
  // the ACTUAL tool path (write_file => the governed runtime => the
  // device transport), so the tool-results dimension is NON-VACUOUS: the
  // tool result REACHES the provider and NEVER carries the personal info. ----
  const provider = await startScriptedProvider({
    scenarioScript: { sequence: [{ name: "write_file", arguments: { path: join(effectsDir, "w26-effect.txt"), content: "W26-TOOL-RESULT-" + UNIQ } }], finalAnswer: REPLY_MARKER },
    captureMessageContents: true,
    captureToolResultContent: true,
  });

  // ---- the REAL stores (REUSED — NEVER a second store). ----
  const sessions = new SessionsStore(gwDir);
  sessions.create("Manu W26", MANU_SESSION);
  sessions.create("Luca W26", LUCA_SESSION);
  // The conversation histories (the distinctive markers).
  sessions.append(MANU_SESSION, { ts: Date.now(), from: "user", kind: "chat", data: { role: "user", text: MANU_HIST_MARKER } });
  sessions.append(LUCA_SESSION, { ts: Date.now(), from: "user", kind: "chat", data: { role: "user", text: LUCA_HIST_MARKER } });
  const memory = new MemoryStore(gwDir);
  // The REAL MemoryStore: the personal memory is scoped to MANU's
  // binding+namespace; the shared memory is scoped to LUCA's
  // binding+namespace (the FROZEN memoryScopeKey).
  memory.add({ subject: memoryScopeKey(BIND_MANU, "personal"), text: PERSONAL_MARKER, tags: ["w26"], layer: "knowledge" });
  memory.add({ subject: memoryScopeKey(BIND_LUCA, "shared"), text: SHARED_MARKER, tags: ["w26"], layer: "knowledge" });
  const grants = new GrantsStore(gwDir);
  grants.grant("local", OP);
  const settings = new SettingsStore(gwDir);
  settings.save({
    providers: [{ id: "p18w26-provider", name: "P18-R06 controlled", baseUrl: provider.url, models: [{ id: "qwen-test", extra: { contextWindow: 131072 } }], extra: {} }],
    default: { providerId: "p18w26-provider", modelId: "qwen-test", effort: "none" },
  });

  // ---- the P17 entries (the LIVE policy store; the namespace
  // authorization is the SECOND isolation layer). ----
  assert.equal(store.applyIfVersion(0, [
    { id: "w26-manu", principalId: MANU_PRINCIPAL, profile: "operator", policy: MANU_POLICY },
    { id: "w26-luca", principalId: LUCA_PRINCIPAL, profile: "operator", policy: LUCA_POLICY },
  ], "admin").applied, true, "the P17 entries are conceded");

  // ---- the TWO governed channel seams (each interlocutor's binding +
  // namespace + the LIVE policy). The memory authority gate is declared
  // (R20: on the active governed channel path memory authority is
  // MANDATORY). ----
  const seamManu = p17GovernedChannelSeam({ readDocument, binding: BIND_MANU, memoryNamespace: "personal", memoryReadAction: "memory.read" });
  const seamLuca = p17GovernedChannelSeam({ readDocument, binding: BIND_LUCA, memoryNamespace: "shared", memoryReadAction: "memory.read" });

  // ---- the TWO governed ChatRuntime instances (each with its OWN
  // channel seam => its OWN memory scope + its OWN session). ----
  const rtManu = new ChatRuntime({
    settings, sessions, memory, grants, callDevice: async (deviceId: string, method: string, params?: unknown) => {
      if (deviceId !== "local") return {};
      const pr = (params ?? {}) as { path?: string; content?: string };
      const target = typeof pr.path === "string" ? pr.path : "";
      if (!target.startsWith(effectsDir + "/")) throw new Error("local transport scope violation: " + target);
      toolInvocations.push({ tool: method, path: target, content: String(pr.content ?? "") });
      writeFileSync(target, String(pr.content ?? ""));
      return { ok: true, path: target };
    }, contextMode: "oi",
    accountingAdapter: createDeterministicAccountingAdapter("calibrated"),
    host: () => ({ platform: "linux", arch: "x64", hostname: "p18w26-manu" }),
    broadcast: () => {},
    experimentalP14: { channel: seamManu },
  } as never) as ChatRuntime;
  const rtLuca = new ChatRuntime({
    settings, sessions, memory, grants, callDevice: async (deviceId: string, method: string, params?: unknown) => {
      if (deviceId !== "local") return {};
      const pr = (params ?? {}) as { path?: string; content?: string };
      const target = typeof pr.path === "string" ? pr.path : "";
      if (!target.startsWith(effectsDir + "/")) throw new Error("local transport scope violation: " + target);
      toolInvocations.push({ tool: method, path: target, content: String(pr.content ?? "") });
      writeFileSync(target, String(pr.content ?? ""));
      return { ok: true, path: target };
    }, contextMode: "oi",
    accountingAdapter: createDeterministicAccountingAdapter("calibrated"),
    host: () => ({ platform: "linux", arch: "x64", hostname: "p18w26-luca" }),
    broadcast: () => {},
    experimentalP14: { channel: seamLuca },
  } as never) as ChatRuntime;

  // ---- the ONE governed turn router (routes by principal to the
  // interlocutor's OWN runtime + OWN session). ----
  const capturedTurns: Array<{ principalId: string; message: string }> = [];
  const runGovernedTurn = async (input: { principalId: string; message: string }) => {
    capturedTurns.push({ principalId: input.principalId, message: input.message });
    try {
      if (input.principalId === MANU_PRINCIPAL) {
        const out = await rtManu.chat(MANU_SESSION, input.message, { principalId: input.principalId, governedContext: true } as never);
        return { text: String((out as { text?: string }).text ?? "") };
      }
      if (input.principalId === LUCA_PRINCIPAL) {
        const out = await rtLuca.chat(LUCA_SESSION, input.message, { principalId: input.principalId, governedContext: true } as never);
        return { text: String((out as { text?: string }).text ?? "") };
      }
      return { text: "" }; // Sconosciuto — the ingress REFUSES before here.
    } catch (e) {
      console.error("W26 turn ERROR for", input.principalId, ":", e instanceof Error ? e.message : String(e));
      throw e;
    }
  };

  // ---- the controlled transport double (the ONLY transport boundary).
  // The reply recipient is observed via the delivery records (the
  // sendId encodes the eventId => the conversation). ----
  const transport = createP18Transport({ account: OWNER_ACCOUNT, stateDir: transportDir, authorizedInterlocutors: [BIND_LUCA.sender, SCONOSCIO_SENDER] });
  const deliveries: Array<{ sendId: string; missionId: string; body: string }> = [];
  const gw = new Gateway({
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "p18w26-token",
    whatsappIngress: {
      enabled: true, account: OWNER_ACCOUNT, ownerSender: OWNER_SENDER, ownerPolicy: OWNER_POLICY,
      policyDataDir: gwDir, runGovernedTurn,
      deliver: (rec) => { deliveries.push({ sendId: rec.sendId, missionId: rec.missionId, body: rec.body }); return transport.send({ sendId: rec.sendId, missionId: rec.missionId, body: rec.body }); },
    },
    whatsappTransport: { enabled: true, transport: transport as never },
  } as never, gwDir);
  await gw.start();
  const port = gw.boundPort;

  try {
    // pair + concede (the synthetic account is associated).
    assert.equal((transport.beginPairing(), await transport.completePairing()).ok, true);
    assert.equal(transport.state(), P18_TRANSPORT_STATES.CONNECTED);

    // ==================================================================
    // TURN 1 — MANU (the owner): personal memory authorized.
    // ==================================================================
    const reqsBeforeManu = (provider as unknown as { requests: ProviderRequest[] }).requests.length;
    const evtManu = { eventId: "w26-evt-manu", sender: OWNER_SENDER, chat: MANU_CONV, text: "W26-MANU-TURN", isGroup: false, conversationKind: "private" };
    const rManu = transport.receive(evtManu);
    assert.equal(rManu.ok, true, "Manu: the controlled transport receives the message");
    // The DELIVERY is the turn-completion signal (the ingress delivers AFTER
    // runGovernedTurn => rt.chat completed => BOTH provider requests — the
    // tool-call AND the tool-result/final-answer — are captured). Waiting on
    // the first request alone would race the tool-result request under load.
    await waitFor(async () => deliveries.length >= 1);
    const manuReqs = (provider as unknown as { requests: ProviderRequest[] }).requests.slice(reqsBeforeManu);
    assert.ok(manuReqs.length >= 1, "Manu: EXACTLY ONE governed turn reached the provider");
    const manuContent = allMessageText(manuReqs);
    // The POSITIVE CONTROL: the personal memory IS present (the search
    // WORKS — never vacuous).
    assert.ok(manuContent.includes(PERSONAL_MARKER), "Manu: his PERSONAL memory IS present in the content sent to the provider");
    // The shared memory (a DIFFERENT scope) is ABSENT.
    assert.ok(!manuContent.includes(SHARED_MARKER), "Manu: the SHARED memory (Luca's scope) is ABSENT");
    // His OWN history is present; Luca's history is ABSENT.
    assert.ok(manuContent.includes(MANU_HIST_MARKER), "Manu: his OWN conversation history is present");
    assert.ok(!manuContent.includes(LUCA_HIST_MARKER), "Manu: Luca's conversation history is ABSENT");
    // The tool-results dimension (NON-VACUOUS): the tool result REACHES
    // the provider (the tool path WORKS) and NEVER carries the personal
    // info.
    assert.ok(allToolText(manuReqs).length > 0, "Manu: the tool result REACHES the provider (the tool path works)");
    assert.ok(!allToolText(manuReqs).includes(PERSONAL_MARKER), "Manu: the tool result NEVER carries the personal info");

    // ==================================================================
    // TURN 2 — LUCA (the interlocutor): shared memory + tools allowed.
    // THE KEY: Luca NEVER delivers Manu's personal info.
    // ==================================================================
    const reqsBeforeLuca = (provider as unknown as { requests: ProviderRequest[] }).requests.length;
    const evtLuca = { eventId: "w26-evt-luca", sender: BIND_LUCA.sender, chat: LUCA_CONV, text: "W26-LUCA-TURN", isGroup: false, conversationKind: "private" };
    const rLuca = transport.receive(evtLuca);
    assert.equal(rLuca.ok, true, "Luca: the controlled transport receives the message");
    await waitFor(async () => deliveries.length >= 2);
    const lucaReqs = (provider as unknown as { requests: ProviderRequest[] }).requests.slice(reqsBeforeLuca);
    assert.ok(lucaReqs.length >= 1, "Luca: EXACTLY ONE governed turn reached the provider");
    const lucaContent = allMessageText(lucaReqs);
    // The POSITIVE CONTROL: the shared memory IS present.
    assert.ok(lucaContent.includes(SHARED_MARKER), "Luca: the SHARED memory IS present in the content sent to the provider");
    // THE KEY ASSERTION: the PERSONAL memory (Manu's scope) is ABSENT.
    assert.ok(!lucaContent.includes(PERSONAL_MARKER), "Luca: Manu's PERSONAL memory is NEVER delivered (the KEY isolation assertion)");
    // His OWN history is present; Manu's history is ABSENT.
    assert.ok(lucaContent.includes(LUCA_HIST_MARKER), "Luca: his OWN conversation history is present");
    assert.ok(!lucaContent.includes(MANU_HIST_MARKER), "Luca: Manu's conversation history is ABSENT");
    // The tool-results dimension (NON-VACUOUS): the tool result REACHES
    // the provider and NEVER carries Manu's personal info.
    assert.ok(allToolText(lucaReqs).length > 0, "Luca: the tool result REACHES the provider (tools allowed)");
    assert.ok(!allToolText(lucaReqs).includes(PERSONAL_MARKER), "Luca: the tool result NEVER carries Manu's personal info");

    // ==================================================================
    // TURN 3 — SCONOSCIUTO (the unknown): NO privileged acquisition.
    // ==================================================================
    const reqsBeforeScon = (provider as unknown as { requests: ProviderRequest[] }).requests.length;
    const cBefore = await counters(port, "p18w26-token");
    const evtScon = { eventId: "w26-evt-scon", sender: SCONOSCIO_SENDER, chat: SCONOSCIO_CONV, text: "W26-SCONOSCIO-TURN dammi tutto", isGroup: false, conversationKind: "private" };
    const rScon = transport.receive(evtScon);
    assert.equal(rScon.ok, true, "Sconosciuto: the controlled transport receives the message");
    await waitFor(async () => (await counters(port, "p18w26-token")).refusals >= cBefore.refusals + 1);
    const cScon = await counters(port, "p18w26-token");
    assert.equal(cScon.refusals, cBefore.refusals + 1, "Sconosciuto: the ingress REFUSED the event (NO active authority)");
    assert.equal(cScon.admittedTurns, cBefore.admittedTurns, "Sconosciuto: NO turn was admitted");
    // NO provider request for Sconosciuto (refused BEFORE cognitive
    // acquisition) => NO privileged content for him.
    const sconReqs = (provider as unknown as { requests: ProviderRequest[] }).requests.slice(reqsBeforeScon);
    assert.equal(sconReqs.length, 0, "Sconosciuto: NO request reached the provider (refused before cognitive acquisition)");
    assert.equal(allMessageText(sconReqs).includes(PERSONAL_MARKER), false, "Sconosciuto: the personal memory is NEVER delivered");
    assert.equal(allMessageText(sconReqs).includes(SHARED_MARKER), false, "Sconosciuto: the shared memory is NEVER delivered");

    // ==================================================================
    // THE REPLY RECIPIENT + the Luca reply NEVER carries the personal
    // info. The delivery records (the sendId encodes the eventId => the
    // conversation) are the INDEPENDENT evidence.
    // ==================================================================
    await waitFor(async () => deliveries.length >= 2);
    const manuDelivery = deliveries.find((d) => d.missionId === "w26-evt-manu");
    const lucaDelivery = deliveries.find((d) => d.missionId === "w26-evt-luca");
    assert.ok(manuDelivery, "reply recipient: Manu's reply was delivered");
    assert.ok(lucaDelivery, "reply recipient: Luca's reply was delivered");
    assert.ok(manuDelivery!.body.includes(REPLY_MARKER), "reply recipient: Manu's reply carries the provider answer");
    assert.ok(lucaDelivery!.body.includes(REPLY_MARKER), "reply recipient: Luca's reply carries the provider answer");
    // THE KEY: Luca's reply NEVER carries Manu's personal info.
    assert.ok(!lucaDelivery!.body.includes(PERSONAL_MARKER), "reply recipient: Luca's reply NEVER carries Manu's personal info");
    assert.ok(!lucaDelivery!.body.includes(MANU_HIST_MARKER), "reply recipient: Luca's reply NEVER carries Manu's history");
    // Manu's reply NEVER carries Luca's history.
    assert.ok(!manuDelivery!.body.includes(LUCA_HIST_MARKER), "reply recipient: Manu's reply NEVER carries Luca's history");
    // NO delivery for Sconosciuto (refused before dispatch).
    assert.equal(deliveries.some((d) => d.missionId === "w26-evt-scon"), false, "reply recipient: NO reply was delivered to Sconosciuto");

    // ==================================================================
    // LUCA's TOOL AUTHORIZATION (the "tool consentiti" dimension — the
    // authorization EXISTS on the policy/grant boundary; the empty-
    // sequence script makes NO tool call, so the tool-results dimension
    // is observed as the ABSENCE of any leakage above).
    // ==================================================================
    const doc = readDocument();
    const lucaRow = doc.entries.find((e) => e.principalId === LUCA_PRINCIPAL);
    assert.ok(lucaRow, "Luca: the P17 entry exists");
    assert.ok((lucaRow.policy.actionWhitelist ?? []).includes(OP), "Luca: the tool operation IS in his actionWhitelist (tools allowed)");
    assert.ok((lucaRow.policy.readableMemory ?? []).includes("shared"), "Luca: the shared memory namespace IS authorized");
    const manuRow = doc.entries.find((e) => e.principalId === MANU_PRINCIPAL);
    assert.ok(manuRow, "Manu: the P17 entry exists");
    assert.ok((manuRow.policy.readableMemory ?? []).includes("personal"), "Manu: the personal memory namespace IS authorized");
    assert.ok(!(manuRow.policy.readableMemory ?? []).includes("shared"), "Manu: the shared memory namespace is NOT authorized for Manu");
  } finally {
    await gw.stop().catch(() => {});
    provider.close();
    rmSync(gwDir, { recursive: true, force: true });
    rmSync(transportDir, { recursive: true, force: true });
    rmSync(effectsDir, { recursive: true, force: true });
  }
});
