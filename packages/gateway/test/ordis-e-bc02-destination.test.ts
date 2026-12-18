// ordis-e-bc02-destination.test.ts -- E-BC02 IMMUTABLE SUBSCRIPTION
// DESTINATION + OUTBOUND AUTHORITY (targeted counterexamples).
//
// The mandate (E-BC02):
//   1. the terminal-notification destination is the subscription's OWN
//      AUTHORIZED + PERSISTED destination (an ADDITIVE binding looked
//      up by subscriptionId) — NEVER "the first registered conversation
//      of the principal" (the E-N05 migration is FORBIDDEN);
//   2. the mission_notification verification JOINTLY correlates
//      principal + subscription + mission + event + destination (a
//      mismatch REFUSES at the ledger);
//   3. supervision_result is CONSERVATIVELY REFUSED (NO authenticated
//      supervision-request primitive exists; the admission-identity
//      correlation is NOT evidence of an authenticated request);
//   4. the cancellation outbound kind is CONSERVATIVELY REFUSED
//      (E-BC02-R2: the same-principal correlation is NOT an
//      authorization for the SPECIFIC request — a principal may own
//      TWO verified destinations and the record carries NO field
//      distinguishing the authorized one; building further contracts
//      is FORBIDDEN);
//   5. (E-BC02-R) the creation-time channel auto-binding is REMOVED — a
//      subscription WITHOUT an explicit destination is a GOVERNED SESSION
//      even when EXACTLY ONE Telegram destination exists (the absence of
//      ambiguity is NOT an explicit authorization);
//   6. (E-BC02-R2) the cancellation outbound kind is REFUSED regardless
//      of the record state (the specific-destination authorization is
//      NOT provable with the existing primitives — mirroring the
//      supervision_result conservative refusal); the operational
//      cancellation through the governed surfaces is UNCHANGED.
//
// The subscriptions are created through the EXISTING ordis.subscribe
// RPC (the VERDICT mandate — NOT a direct store construction) on the
// REAL Gateway with the REAL authenticated RPC + the REAL telegram
// composition. The ONLY doubles are the NAMED provider HTTP double +
// the ControlledTelegramTransport (transport-level doubles ONLY; no
// real credentials exist; production_cutover: BLOCKED;
// development_only_opt_in REQUIRED). NO conditional skips. Node
// --experimental-strip-types discipline: NO enums, NO namespaces, NO
// constructor parameter properties. TEST FILE ONLY.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { Gateway } from "../src/gateway.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";
import { ControlledTelegramTransport } from "../src/plugins/telegram/telegram-transport.ts";
import { PairingStore, deriveBindingKey } from "../src/ordis-pairing.ts";
import { buildMissionAuthoritativeSources } from "../src/ordis-integration.ts";
import { OutboundCorrelationLedger } from "../src/ordis-outbound.ts";

const TOKEN = "TEST-BOT-CREDENTIAL-e-bc02"; // fabricated, NOT a real credential
const INSTANCE = "e-bc02-instance";
const PRINCIPAL = "admin";
const CONV_A = "chat-a";
const CONV_B = "chat-b";
const DEST_A = "telegram:" + INSTANCE + ":" + CONV_A;
const DEST_B = "telegram:" + INSTANCE + ":" + CONV_B;
const PORT_A = 19821;
const PORT_B = 19822;
const PORT_C = 19823;
const PORT_D = 19824;
const PORT_E = 19825;
const PORT_G = 19826;

const tmps: string[] = [];
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });
function tmpDir(tag: string): string {
  const d = mkdtempSync(join(tmpdir(), "oi-e-bc02-" + tag + "-"));
  tmps.push(d);
  return d;
}
function sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }

async function boundedWait<T>(fn: () => T | null, pred: (v: T) => boolean, timeoutMs: number, label: string): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v !== null && v !== undefined && pred(v)) return v;
    if (Date.now() - t0 >= timeoutMs) throw new Error("boundedWait timeout (" + timeoutMs + "ms): " + label);
    await sleep(25);
  }
}

// ============================================================================
// The provider HTTP doubles (the ONLY model fakes — transport-level doubles
// ONLY, NAMED + disclosed). The routing variant answers the MINION branch
// (the "[governed mission " marker) immediately; the HOLD variant RECORDS
// the requests and withholds the answers until released (the mission stays
// IN-FLIGHT — the ordering guarantee the no-migration witness needs).
// ============================================================================
function routingProviderHttp(opts: { minionResponse?: string } = {}) {
  const minionResponse = opts.minionResponse ?? "e-bc02-minion-done";
  return new Promise<{ url: string; close: () => void }>((resolve) => {
    const srv = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const urlPath = req.url ?? "";
        if (/\/v1\/models\/?$/.test(urlPath)) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ data: [{ id: "e-bc02model", max_model_len: 32768 }] }));
          return;
        }
        if (/\/tokenize\/?$/.test(urlPath)) {
          const count = Math.max(1, Math.ceil(body.length / 4));
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ count }));
          return;
        }
        const isMinion = body.includes("[governed mission ");
        const stream = /"stream"\s*:\s*true/.test(body);
        const content = isMinion ? minionResponse : "controlled-answer";
        const message: Record<string, unknown> = { role: "assistant", content };
        try {
          if (!stream) {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ choices: [{ message, finish_reason: "stop" }] }));
            return;
          }
          res.writeHead(200, { "content-type": "text/event-stream" });
          const send = (o: string) => { res.write("data: " + o + "\n\n"); };
          send(JSON.stringify({ choices: [{ delta: { content }, finish_reason: "stop" }] }));
          send(JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }));
          res.write("data: [DONE]\n\n");
          res.end();
        } catch { /* the client may be gone -- never throw in the responder */ }
      });
    });
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const url = "http://127.0.0.1:" + (typeof addr === "object" && addr ? addr.port : 0) + "/v1";
      resolve({ url, close: () => { try { srv.close(); } catch { /* noop */ } } });
    });
  });
}

/** The HOLD variant (disclosed double): while the hold is ON the
 *  inference responses are RECORDED but NOT emitted; releasePending()
 *  emits them (the mission completes ON RELEASE — the deterministic
 *  ordering the no-migration witness needs). */
function holdProviderHttp() {
  const requests: Array<{ body: string; stream: boolean }> = [];
  const pending: Array<() => void> = [];
  let hang = false;
  return new Promise<{ url: string; close: () => void; requests: Array<{ body: string; stream: boolean }>; setHang: (v: boolean) => void; releasePending: () => void }>((resolve) => {
    const srv = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => { body += String(chunk); });
      req.on("end", () => {
        const method = req.method ?? "GET";
        const urlPath = (req.url ?? "/").replace(/\?.*$/, "");
        if (method === "GET" && /\/v1\/models\/?$/.test(urlPath)) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ data: [{ id: "e-bc02model", max_model_len: 32768 }] }));
          return;
        }
        if (method === "GET" && /\/tokenize\/?$/.test(urlPath)) {
          const count = Math.max(1, Math.ceil(body.length / 4));
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ count }));
          return;
        }
        const stream = /"stream"\s*:\s*true/.test(body);
        requests.push({ body, stream });
        const content = "e-bc02-minion-done";
        const finish = () => {
          try {
            if (!stream) {
              res.writeHead(200, { "content-type": "application/json" });
              res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] }));
              return;
            }
            res.writeHead(200, { "content-type": "text/event-stream" });
            const send = (o: string) => { res.write("data: " + o + "\n\n"); };
            send(JSON.stringify({ choices: [{ delta: { content }, finish_reason: "stop" }] }));
            send(JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }));
            res.write("data: [DONE]\n\n");
            res.end();
          } catch { /* the client may be gone -- never throw in the responder */ }
        };
        if (hang) pending.push(finish);
        else finish();
      });
    });
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const url = "http://127.0.0.1:" + (typeof addr === "object" && addr ? addr.port : 0) + "/v1";
      resolve({ url, close: () => { try { srv.close(); } catch { /* noop */ } }, requests, setHang: (v: boolean) => { hang = v; }, releasePending: () => { const fns = pending.splice(0); for (const f of fns) f(); } });
    });
  });
}

// ============================================================================
// The REAL Gateway rig (the committed telegram composition; the SAME
// pattern the committed mission-channel witness uses).
// ============================================================================

function seedGatewayFiles(dir: string, providerUrl: string) {
  const settings = {
    providers: [{
      id: "e-bc02prov",
      name: "e-bc02prov",
      baseUrl: providerUrl,
      models: [{ id: "e-bc02model", reasoningEfforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] }],
      extra: { configuredContextWindow: 32768 },
    }],
    default: { providerId: "e-bc02prov", modelId: "e-bc02model", effort: "none" },
  };
  writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
  writeFileSync(join(dir, "pairing.json"), JSON.stringify({ devices: [] }));
}

async function startGateway(dir: string, port: number, transport: ControlledTelegramTransport) {
  const gw = new Gateway({
    port,
    host: "127.0.0.1",
    plugins: [],
    tls: "off",
    overlay: "off",
    token: "e-bc02-token",
    presenceGoverned: true,
    presenceOwnerPrincipalId: PRINCIPAL,
    presenceOwnerAuthorizations: ["fs.read", "fs.write"],
    presencePrincipalPolicy: ["fs.read", "fs.write"],
    presenceMissionEnvelope: { inferences: 8 },
    // DISCLOSED transport-level double (the DESIGNED deterministic
    // accounting injection; the units under test are NEVER mocked).
    accountingAdapter: createDeterministicAccountingAdapter("exact", "e-bc02-deterministic-accounting"),
    ordisGoverned: true,
    ordisDelegationRemit: ["fs.read", "fs.write"],
    telegram: {
      developmentOnly: true,
      botToken: TOKEN,
      pollIntervalMs: 0, // MANUAL pollOnce only (deterministic)
      adapterInstanceId: INSTANCE,
      capabilitiesAllowlist: ["receive.inbound", "send.outbound"],
      // DOUBLE (disclosed): the AUTHORIZED controlled transport double —
      // the Telegram HTTP transport boundary ONLY.
      transportOverride: transport,
    },
  }, dir);
  gw.registry.register({
    id: "local",
    name: "e-bc02-local",
    kind: "local",
    trusted: true,
    scopes: ["read", "write", "admin"],
    localHandler: () => ({ ok: true, output: "controlled-local-effect" }),
  });
  gw.grants.grant("local", "fs.read");
  gw.grants.grant("local", "fs.write");
  await gw.start();
  return gw;
}

function makeRpc(port: number) {
  return async function rpc(method: string, params: Record<string, unknown> = {}) {
    const headers: Record<string, string> = { "content-type": "application/json", connection: "close", authorization: "Bearer e-bc02-token" };
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch("http://127.0.0.1:" + port + "/rpc", { method: "POST", headers, body: JSON.stringify({ method, params }) });
        const body = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: unknown; error?: string };
        return { ok: Boolean(body && body.ok), result: body ? body.result : undefined, error: body ? body.error : undefined };
      } catch (err) {
        lastErr = err;
        const code = (err as { cause?: { code?: string } })?.cause?.code ?? (err as { code?: string })?.code ?? "";
        if (code !== "ECONNRESET" && code !== "ECONNREFUSED" && code !== "EPIPE") throw err;
        await sleep(100);
      }
    }
    throw lastErr;
  };
}

/** Pair + register a conversation for the authenticated principal (the
 *  host-side binding + the RUNTIME destination registry). */
function pairAndRegister(ordis: Gateway["ordis"] & object, adapter: NonNullable<Gateway["telegramAdapter"]>, dir: string, conversationId: string) {
  const bindingStore = ordis.channelBindings;
  const pairing = new PairingStore({ stateDir: join(dir, "pairings"), bindingStore });
  const key = deriveBindingKey("telegram", INSTANCE, "ext-" + PRINCIPAL);
  const p = pairing.issue({ key, boundPrincipalId: PRINCIPAL, channelKind: "private", ttlMs: 60_000 });
  const binding = pairing.redeem(p.pairingId, { redeemedBy: "host-actor" });
  assert.equal(binding.state, "verified", "the pairing materialises a VERIFIED binding");
  adapter.registerConversation({ conversationId, channelId: binding.channelId, kind: "private" });
  return binding;
}

/** Delegate through the REAL authenticated RPC and wait the REAL journal
 *  to reach the TERMINAL state. */
async function delegateAndResolve(rpc: ReturnType<typeof makeRpc>, ordis: NonNullable<Gateway["ordis"]>, key: string, task: string): Promise<string> {
  const delegateRes = await rpc("ordis.delegate", { task, idempotencyKey: key });
  assert.equal(delegateRes.ok, true, "the delegation RPC is accepted");
  const resObj = delegateRes.result as { ok?: boolean; reference?: { missionId?: string }; code?: string } | undefined;
  assert.equal(resObj?.ok, true, "the delegation is accepted by the admission machine: " + JSON.stringify(delegateRes.result));
  const missionId = String(resObj?.reference?.missionId ?? "");
  assert.ok(missionId, "the runtime returns the mission identity");
  const admissionId = String((resObj?.reference as { admissionId?: string } | undefined)?.admissionId ?? "");
  await boundedWait(
    () => {
      if (!admissionId) return null;
      const v = ordis.getStatus(admissionId, PRINCIPAL) as { ok: boolean; value?: Record<string, unknown> };
      if (!v.ok || !v.value) return null;
      return { state: String(v.value.state ?? "") };
    },
    (v) => v.state === "RESOLVED" || v.state === "UNRESOLVED",
    30000,
    "the E-BC02 delegation resolves",
  );
  const st = ordis.getStatus(admissionId, PRINCIPAL) as { ok: boolean; value?: Record<string, unknown> };
  assert.ok(st.ok && st.value && st.value.state === "RESOLVED", "the delegation RESOLVES (the journal reaches the terminal state)");
  return missionId;
}

// ============================================================================
// TEST A — the two-conversation principal: the EXPLICIT destination of
// each subscription (created through the EXISTING ordis.subscribe RPC)
// is the ONLY legal destination; the joint correlation refuses a
// destination / event / mission mismatch at the ledger; the binding is
// IMMUTABLE.
// ============================================================================

test("E-BC02/A: the subscription-bound destination delivers ONLY to its AUTHORIZED conversation (two-conversation principal; NO migration; the joint correlation refuses the mismatch; the binding is IMMUTABLE)", async (t) => {
  const dir = tmpDir("a-main");
  const fake = await routingProviderHttp();
  let gwBoot: Gateway | null = null;
  let gw: Gateway | null = null;
  t.after(async () => {
    try { if (gwBoot) await gwBoot.stop(); } catch { /* already stopped */ }
    try { if (gw) await gw.stop(); } catch { /* already stopped */ }
    fake.close();
    rmSync(dir, { recursive: true, force: true });
  });
  // ---- boot: the REAL identity bootstrap (fresh install) + the REAL
  //      restart recovery (the documented F-1 procedure). ----
  seedGatewayFiles(dir, fake.url);
  const transportBoot = new ControlledTelegramTransport({ transportId: "e-bc02-a-boot" });
  gwBoot = await startGateway(dir, PORT_A, transportBoot);
  const rpcBoot = makeRpc(PORT_A);
  const bootRes = await rpcBoot("ordis.bootstrap");
  assert.equal(bootRes.ok, true, "the REAL authenticated bootstrap RPC succeeds");
  assert.equal((bootRes.result as { ok?: boolean } | undefined)?.ok, true, "the bootstrap created the assistant identity");
  await gwBoot.stop();
  gwBoot = null;
  const transport = new ControlledTelegramTransport({ transportId: "e-bc02-a" });
  gw = await startGateway(dir, PORT_A, transport);
  const ordis = gw.ordis;
  assert.ok(ordis, "the REAL OrdisIntegration is constructed (the D-001 opt-in)");
  const adapter = gw.telegramAdapter;
  assert.ok(adapter, "the telegram channel IS composed (developmentOnly opt-in + the governed plane)");
  const rpc = makeRpc(PORT_A);

  // ---- (a) the authenticated principal BINDS telegram + registers TWO
  //      conversations (the E-N05 counterexample shape: a principal
  //      owning TWO conversations). ----
  // ONE verified binding carries BOTH conversations (the E-N05
  // counterexample shape: a principal owning TWO conversations).
  const bindingAB = pairAndRegister(ordis, adapter, dir, CONV_A);
  adapter.registerConversation({ conversationId: CONV_B, channelId: bindingAB.channelId, kind: "private" });
  assert.equal(adapter.listRegisteredConversations().filter((c) => c.conversationId === CONV_A).length, 1, "conversation A IS registered");
  assert.equal(adapter.listRegisteredConversations().filter((c) => c.conversationId === CONV_B).length, 1, "conversation B IS registered");

  // ---- (b) mission 1 + the subscription EXPLICITLY authorized for
  //      conversation A — created through the EXISTING ordis.subscribe
  //      RPC (the VERDICT mandate; NOT a direct store construction). ----
  const missionId1 = await delegateAndResolve(rpc, ordis, "e-bc02-a-key-1", "e-bc02 authority mission 1");
  const subResA = await rpc("ordis.subscribe", { scope: { missionId: missionId1 }, triggerStates: ["outcome_recorded"], destination: DEST_A });
  assert.equal(subResA.ok, true, "the ordis.subscribe RPC with the EXPLICIT destination is accepted: " + JSON.stringify(subResA.result ?? subResA.error));
  const subA = subResA.result as { subscriptionId?: string } | undefined;
  const subAId = String(subA?.subscriptionId ?? "");
  assert.ok(subAId, "the subscription carries its durable identity");
  const bindingA = ordis.subscriptions.destinationFor(subAId);
  assert.ok(bindingA, "the subscription carries its AUTHORIZED destination binding (additive, persisted)");
  assert.equal(bindingA.destinationRef, DEST_A, "the binding IS the explicitly authorized conversation A");
  assert.equal(bindingA.principalId, PRINCIPAL, "the binding carries the subscription principal");
  assert.equal(bindingA.source, "explicit", "the binding source is the EXPLICIT authorization");
  // The binding is DURABLE (the ADDITIVE store file carries it — the
  // FROZEN subscription record is UNCHANGED: the destination lives in
  // the SEPARATE additive file, NEVER inside the frozen record).
  const bindingFileRaw = readFileSync(ordis.subscriptions.destinationStoreFile, "utf8");
  assert.ok(bindingFileRaw.includes(subAId) && bindingFileRaw.includes(DEST_A), "the binding is PERSISTED on disk (the additive destination store file)");
  const subFileRaw = readFileSync(ordis.subscriptions.storeFile, "utf8");
  assert.ok(!subFileRaw.includes(DEST_A), "the FROZEN subscription record NEVER carries the destination (the binding is ADDITIVE — the contract shape is PRESERVED)");

  // ---- (b2) an UNREGISTERED destination REFUSES at subscribe (the
  //      host verification is fail closed). ----
  const subResBogus = await rpc("ordis.subscribe", { scope: { missionId: missionId1 }, triggerStates: ["outcome_recorded"], destination: "telegram:" + INSTANCE + ":chat-unregistered-e-bc02" });
  assert.equal(subResBogus.ok, false, "an UNREGISTERED destination REFUSES at the subscribe RPC (fail closed; E-BC02)");

  // ---- (f) the LEDGER JOINT CORRELATION (principal + subscription +
  //      mission + event + destination verified TOGETHER) — probed
  //      WHILE the subscription is still ACTIVE (a delivered
  //      subscription NEVER anchors a notification anyway). ----
  const ledger = adapter.outboundLedger;
  const ev1 = "journal-outcome:" + missionId1 + ":CLOSED";
  // The authorized destination + the SAME mission's event verify:
  const probeOk = ledger.reserve({ kind: "mission_notification", authorizedDestination: DEST_A, content: "e-bc02 joint probe ok", subscriptionId: subAId, missionId: missionId1, authoritativeEventId: ev1 });
  assert.equal(probeOk.kind, "mission_notification", "the joint correlation ACCEPTS the authorized destination + the SAME mission's event");
  // BYPASS: the OTHER conversation's destination REFUSES (it is NOT the
  // subscription's authorized destination — E-BC02/E-N05).
  assert.throws(() => ledger.reserve({ kind: "mission_notification", authorizedDestination: DEST_B, content: "e-bc02 joint probe wrong destination", subscriptionId: subAId, missionId: missionId1, authoritativeEventId: ev1 }), /NOT current|REFUSED|refus/i, "the WRONG destination REFUSES at reserve (the joint correlation)");

  // ---- (e) mission 2 + the subscription EXPLICITLY authorized for
  //      conversation B (the vice-versa direction). ----
  const missionId2 = await delegateAndResolve(rpc, ordis, "e-bc02-a-key-2", "e-bc02 authority mission 2");
  const ev2 = "journal-outcome:" + missionId2 + ":CLOSED";
  // BYPASS: the OTHER mission's event REFUSES (a valid subscription +
  // a valid terminal event of ANOTHER mission prove NOTHING together).
  assert.throws(() => ledger.reserve({ kind: "mission_notification", authorizedDestination: DEST_A, content: "e-bc02 joint probe wrong event", subscriptionId: subAId, missionId: missionId1, authoritativeEventId: ev2 }), /NOT in the authoritative journal|REFUSED|refus/i, "the OTHER mission's event REFUSES at reserve (the event/mission joint correlation)");
  const subResB = await rpc("ordis.subscribe", { scope: { missionId: missionId2 }, triggerStates: ["outcome_recorded"], destination: DEST_B });
  assert.equal(subResB.ok, true, "the second subscription (destination B) is accepted");
  const subBId = String((subResB.result as { subscriptionId?: string } | undefined)?.subscriptionId ?? "");
  assert.ok(subBId, "the second subscription carries its durable identity");

  // ---- (c) the terminal notification reaches conversation A ONLY. ----
  const sendsBefore = transport.sends().length;
  const notifA = await ordis.notifyMissionOutcomeViaChannel(subAId, missionId1);
  assert.equal(notifA.ok, true, "the subscription-bound notification composes: " + (notifA.ok ? "" : (notifA as { reason?: string }).reason));
  const vA = notifA.ok ? notifA.value : undefined;
  const recA = ordis.deliveries.get(String(vA?.deliveryId ?? ""));
  assert.ok(recA, "the delivery record is DURABLE");
  assert.equal(recA?.destinationRef, DEST_A, "the delivery target IS the subscription's AUTHORIZED destination (conversation A)");
  const sendsAfterA = transport.sends().slice(sendsBefore);
  const notifSendsA = sendsAfterA.filter((s) => s.text.includes("[ordis notification]"));
  assert.equal(notifSendsA.length, 1, "EXACTLY ONE gated transport send");
  assert.equal(notifSendsA[0].destination, CONV_A, "the gated delivery targets conversation A (the AUTHORIZED one)");
  assert.equal(notifSendsA.filter((s) => s.destination === CONV_B).length, 0, "BYPASS: conversation B receives NOTHING (the first-available-channel migration is FORBIDDEN — E-N05)");

  // ---- (d) the binding is IMMUTABLE (a conflicting re-bind REFUSES). ----
  assert.throws(() => ordis.subscriptions.bindDestination(subAId, { principalId: PRINCIPAL, destinationRef: DEST_B, source: "host-resolved-at-creation" }), /IMMUTABLE|REFUSED/i, "E-BC02: a conflicting re-bind REFUSES (the destination NEVER migrates)");

  // ---- (c2) the second notification reaches conversation B ONLY. ----
  const sendsBeforeB = transport.sends().length;
  const notifB = await ordis.notifyMissionOutcomeViaChannel(subBId, missionId2);
  assert.equal(notifB.ok, true, "the second subscription-bound notification composes");
  const recB = ordis.deliveries.get(String((notifB.ok ? notifB.value : undefined)?.deliveryId ?? ""));
  assert.equal(recB?.destinationRef, DEST_B, "the second delivery targets conversation B (ITS authorized one)");
  const notifSendsB = transport.sends().slice(sendsBeforeB).filter((s) => s.text.includes("[ordis notification]"));
  assert.equal(notifSendsB.length, 1, "EXACTLY ONE gated transport send for mission 2");
  assert.equal(notifSendsB[0].destination, CONV_B, "the gated delivery targets conversation B");
  assert.equal(notifSendsB.filter((s) => s.destination === CONV_A).length, 0, "BYPASS: conversation A receives NOTHING for mission 2 (NO migration)");

  // ---- (g) the supervision_result kind is CONSERVATIVELY REFUSED at
  //      the REAL ledger (NO authenticated supervision-request
  //      primitive exists; the admission-identity correlation is NOT
  //      evidence of an authenticated request). ----
  assert.throws(() => ledger.reserve({ kind: "supervision_result", authorizedDestination: DEST_A, content: "e-bc02 supervision probe", authenticatedRequestId: "adm-bogus-e-bc02", subject: { kind: "mission", id: missionId1 } }), /could NOT be verified|REFUSED|refus/i, "E-BC02: the supervision_result REFUSES at the REAL ledger (conservative refusal)");
});

// ============================================================================
// TEST B — the LATE-CONNECTED channel: a subscription created BEFORE any
// channel exists (intended for the local session) NEVER migrates to the
// Telegram channel connected AFTER the subscription (the runtime
// lifecycle produces NO channel notification).
// ============================================================================

test("E-BC02/B: a subscription intended for the LOCAL session NEVER migrates to a Telegram channel connected AFTER the subscription (the runtime lifecycle produces NO channel notification — E-N05)", async (t) => {
  const dir = tmpDir("b-main");
  const fake = await holdProviderHttp();
  let gwBoot: Gateway | null = null;
  let gw: Gateway | null = null;
  t.after(async () => {
    try { if (gwBoot) await gwBoot.stop(); } catch { /* already stopped */ }
    try { if (gw) await gw.stop(); } catch { /* already stopped */ }
    fake.close();
    rmSync(dir, { recursive: true, force: true });
  });
  // ---- boot: the REAL identity bootstrap (fresh install) + the REAL
  //      restart recovery (the documented F-1 procedure). ----
  seedGatewayFiles(dir, fake.url);
  const transportBoot = new ControlledTelegramTransport({ transportId: "e-bc02-b-boot" });
  gwBoot = await startGateway(dir, PORT_B, transportBoot);
  const rpcBoot = makeRpc(PORT_B);
  const bootRes = await rpcBoot("ordis.bootstrap");
  assert.equal(bootRes.ok, true, "the REAL authenticated bootstrap RPC succeeds");
  assert.equal((bootRes.result as { ok?: boolean } | undefined)?.ok, true, "the bootstrap created the assistant identity");
  await gwBoot.stop();
  gwBoot = null;
  const transport = new ControlledTelegramTransport({ transportId: "e-bc02-b" });
  gw = await startGateway(dir, PORT_B, transport);
  const ordis = gw.ordis;
  assert.ok(ordis, "the REAL OrdisIntegration is constructed");
  const adapter = gw.telegramAdapter;
  assert.ok(adapter, "the telegram channel IS composed");
  const rpc = makeRpc(PORT_B);

  // ---- (1) the mission is IN-FLIGHT (the provider holds the answers)
  //      and NO conversation is registered yet (NO channel exists). ----
  fake.setHang(true);
  const delegateRes = await rpc("ordis.delegate", { task: "e-bc02 no-migration mission", idempotencyKey: "e-bc02-b-key-1" });
  assert.equal(delegateRes.ok, true, "the delegation RPC is accepted");
  const resObj = delegateRes.result as { ok?: boolean; reference?: { missionId?: string; admissionId?: string } } | undefined;
  assert.equal(resObj?.ok, true, "the delegation is accepted: " + JSON.stringify(delegateRes.result));
  const missionId = String(resObj?.reference?.missionId ?? "");
  const admissionId = String(resObj?.reference?.admissionId ?? "");
  assert.ok(missionId && admissionId, "the mission + admission identities are runtime-derived");
  await boundedWait(() => fake.requests.find((r) => r.body.includes("[governed mission ")) ?? null, () => true, 15000, "the mission reaches the provider (IN-FLIGHT)");

  // ---- (2) the subscription is created through the EXISTING
  //      ordis.subscribe RPC while NO channel exists: NO destination
  //      binding can be authorized (the creation-time resolution has
  //      ZERO candidates). ----
  const subRes = await rpc("ordis.subscribe", { scope: { missionId }, triggerStates: ["outcome_recorded"] });
  assert.equal(subRes.ok, true, "the subscription is accepted (scope-only; NO explicit destination)");
  const subId = String((subRes.result as { subscriptionId?: string } | undefined)?.subscriptionId ?? "");
  assert.ok(subId, "the subscription carries its durable identity");
  assert.equal(ordis.subscriptions.destinationFor(subId), null, "E-BC02: the subscription carries NO destination binding (NO channel existed at creation)");

  // ---- (3) the principal NOW connects Telegram (pairing + the
  //      conversation registration) — AFTER the subscription. ----
  pairAndRegister(ordis, adapter, dir, CONV_A);
  assert.equal(adapter.listRegisteredConversations().length, 1, "the conversation IS registered AFTER the subscription");

  // ---- (4) release the mission: the REAL lifecycle produces the
  //      terminal outcome. The notification MUST NOT migrate to the
  //      channel connected after the subscription. ----
  fake.setHang(false);
  fake.releasePending();
  await boundedWait(
    () => {
      const v = ordis.getStatus(admissionId, PRINCIPAL) as { ok: boolean; value?: Record<string, unknown> };
      if (!v.ok || !v.value) return null;
      return { state: String(v.value.state ?? "") };
    },
    (v) => v.state === "RESOLVED" || v.state === "UNRESOLVED",
    30000,
    "the E-BC02/B delegation resolves",
  );
  // The lifecycle notification is fire-and-forget: a BOUNDED settle
  // covers the async composition (NEVER an unbounded wait).
  await sleep(750);
  const notifSends = transport.sends().filter((s) => s.text.includes("[ordis notification]"));
  assert.equal(notifSends.length, 0, "E-N05: the notification NEVER migrated to the channel connected AFTER the subscription (the late channel receives NOTHING)");
});

// ============================================================================
// TEST C — the DIRECT channel composition of a subscription WITHOUT a
// destination binding REFUSES EXPLICITLY (fail closed; NO fallback to
// the first available channel) — even when a registered Telegram
// conversation EXISTS.
// ============================================================================

test("E-BC02/C: the terminal channel notification of a subscription WITHOUT a destination binding REFUSES EXPLICITLY (a registered conversation authorizes NOTHING — fail closed; NO migration)", async (t) => {
  const dir = tmpDir("c-main");
  const fake = await routingProviderHttp();
  let gwBoot: Gateway | null = null;
  let gw: Gateway | null = null;
  t.after(async () => {
    try { if (gwBoot) await gwBoot.stop(); } catch { /* already stopped */ }
    try { if (gw) await gw.stop(); } catch { /* already stopped */ }
    fake.close();
    rmSync(dir, { recursive: true, force: true });
  });
  // ---- boot: the REAL identity bootstrap (fresh install) + the REAL
  //      restart recovery (the documented F-1 procedure). ----
  seedGatewayFiles(dir, fake.url);
  const transportBoot = new ControlledTelegramTransport({ transportId: "e-bc02-c-boot" });
  gwBoot = await startGateway(dir, PORT_C, transportBoot);
  const rpcBoot = makeRpc(PORT_C);
  const bootRes = await rpcBoot("ordis.bootstrap");
  assert.equal(bootRes.ok, true, "the REAL authenticated bootstrap RPC succeeds");
  assert.equal((bootRes.result as { ok?: boolean } | undefined)?.ok, true, "the bootstrap created the assistant identity");
  await gwBoot.stop();
  gwBoot = null;
  const transport = new ControlledTelegramTransport({ transportId: "e-bc02-c" });
  gw = await startGateway(dir, PORT_C, transport);
  const ordis = gw.ordis;
  assert.ok(ordis, "the REAL OrdisIntegration is constructed");
  const adapter = gw.telegramAdapter;
  assert.ok(adapter, "the telegram channel IS composed");
  const rpc = makeRpc(PORT_C);

  // ---- (1) the mission resolves BEFORE any conversation exists. ----
  const missionId = await delegateAndResolve(rpc, ordis, "e-bc02-c-key-1", "e-bc02 direct refusal mission");

  // ---- (2) the subscription is created through the EXISTING
  //      ordis.subscribe RPC while NO channel exists: NO binding. ----
  const subRes = await rpc("ordis.subscribe", { scope: { missionId }, triggerStates: ["outcome_recorded"] });
  assert.equal(subRes.ok, true, "the subscription is accepted");
  const subId = String((subRes.result as { subscriptionId?: string } | undefined)?.subscriptionId ?? "");
  assert.equal(ordis.subscriptions.destinationFor(subId), null, "the subscription carries NO destination binding (NO channel at creation)");

  // ---- (3) the principal connects Telegram AFTER the subscription. ----
  pairAndRegister(ordis, adapter, dir, CONV_A);

  // ---- (4) the DIRECT channel composition REFUSES EXPLICITLY: the
  //      registered conversation authorizes NOTHING for a subscription
  //      WITHOUT its own binding (fail closed; NO migration). ----
  const sendsBefore = transport.sends().length;
  const notif = await ordis.notifyMissionOutcomeViaChannel(subId, missionId);
  assert.equal(notif.ok, false, "E-BC02: the channel notification of the binding-less subscription REFUSES (fail closed)");
  assert.match(String((notif as { reason?: string }).reason ?? ""), /NO authorized destination binding/i, "the refusal is EXPLICIT (the binding is REQUIRED per subscription)");
  assert.equal(transport.sends().length, sendsBefore, "the transport was NEVER reached (the refusal is BEFORE the dispatch)");
  // The subscription is UNCHANGED (the refusal NEVER smooths a state).
  assert.equal(ordis.subscriptions.get(subId)?.state, "active", "the subscription stays ACTIVE (the refusal NEVER smooths it)");
});
// ============================================================================
// TEST D — E-BC02-R: the creation-time channel auto-binding is REMOVED:
// a subscription WITHOUT an explicit destination is a GOVERNED SESSION
// even when EXACTLY ONE Telegram destination exists (the absence of
// ambiguity is NOT an explicit authorization).
// ============================================================================

test("E-BC02/D: a subscription WITHOUT an explicit destination is a GOVERNED SESSION even when EXACTLY ONE Telegram destination exists (the creation-time auto-binding is REMOVED — the absence of ambiguity is NOT an authorization)", async (t) => {
  const dir = tmpDir("d-main");
  const fake = await routingProviderHttp();
  let gwBoot: Gateway | null = null;
  let gw: Gateway | null = null;
  t.after(async () => {
    try { if (gwBoot) await gwBoot.stop(); } catch { /* already stopped */ }
    try { if (gw) await gw.stop(); } catch { /* already stopped */ }
    fake.close();
    rmSync(dir, { recursive: true, force: true });
  });
  seedGatewayFiles(dir, fake.url);
  const transportBoot = new ControlledTelegramTransport({ transportId: "e-bc02-d-boot" });
  gwBoot = await startGateway(dir, PORT_D, transportBoot);
  const rpcBoot = makeRpc(PORT_D);
  const bootRes = await rpcBoot("ordis.bootstrap");
  assert.equal(bootRes.ok, true, "the REAL authenticated bootstrap RPC succeeds");
  assert.equal((bootRes.result as { ok?: boolean } | undefined)?.ok, true, "the bootstrap created the assistant identity");
  await gwBoot.stop();
  gwBoot = null;
  const transport = new ControlledTelegramTransport({ transportId: "e-bc02-d" });
  gw = await startGateway(dir, PORT_D, transport);
  const ordis = gw.ordis;
  assert.ok(ordis, "the REAL OrdisIntegration is constructed (the D-001 opt-in)");
  const adapter = gw.telegramAdapter;
  assert.ok(adapter, "the telegram channel IS composed (developmentOnly opt-in + the governed plane)");
  const rpc = makeRpc(PORT_D);

  // ---- (a) EXACTLY ONE verified destination exists BEFORE the
  //      subscription (the candidate-count shape the REMOVED
  //      auto-binding used to exploit). ----
  const binding = pairAndRegister(ordis, adapter, dir, CONV_A);
  assert.equal(adapter.listRegisteredConversations().length, 1, "EXACTLY ONE registered conversation exists");
  assert.ok(ordis.channelBindings.requireVerified(binding.channelId), "the channel binding is VERIFIED (the single-candidate shape)");

  // ---- (b) the mission resolves (the journal reaches CLOSED). ----
  const missionId = await delegateAndResolve(rpc, ordis, "e-bc02-d-key-1", "e-bc02 governed-session mission");

  // ---- (c) the subscription is created WITHOUT an explicit
  //      destination (the EXISTING ordis.subscribe RPC). ----
  const subRes = await rpc("ordis.subscribe", { scope: { missionId }, triggerStates: ["outcome_recorded"] });
  assert.equal(subRes.ok, true, "the subscription is accepted (scope-only; NO explicit destination)");
  const subId = String((subRes.result as { subscriptionId?: string } | undefined)?.subscriptionId ?? "");
  assert.ok(subId, "the subscription carries its durable identity");

  // ---- (d) NO binding: the single candidate authorizes NOTHING
  //      (implicit creation-time channel selection FORBIDDEN). ----
  assert.equal(ordis.subscriptions.destinationFor(subId), null, "E-BC02-R: the subscription carries NO destination binding (the creation-time auto-binding is REMOVED; the absence of ambiguity is NOT an explicit authorization)");
  const bindingFileRaw = readFileSync(ordis.subscriptions.destinationStoreFile, "utf8");
  assert.ok(!bindingFileRaw.includes(subId), "the additive destination store file carries NO binding for the subscription");

  // ---- (e) the channel notification REFUSES EXPLICITLY (the governed
  //      session is the default; the channel is NEVER implicitly
  //      selected — the transport is NEVER reached). ----
  const sendsBefore = transport.sends().length;
  const notif = await ordis.notifyMissionOutcomeViaChannel(subId, missionId);
  assert.equal(notif.ok, false, "the channel notification REFUSES (NO authorized destination)");
  assert.match(String((notif as { reason?: string }).reason ?? ""), /NO authorized destination binding/i, "the refusal is EXPLICIT (the binding is REQUIRED per subscription)");
  assert.equal(transport.sends().length, sendsBefore, "the transport was NEVER reached (the refusal is BEFORE the dispatch)");
  assert.equal(ordis.subscriptions.get(subId)?.state, "active", "the subscription stays ACTIVE (the refusal NEVER smooths it)");
});

// ============================================================================
// TEST E — E-BC02-R: the EXPLICIT destination is the ONLY legal
// destination: a REVOKED channel binding REFUSES the terminal
// notification (the persisted binding NEVER survives revocation; the
// destination NEVER migrates).
// ============================================================================

test("E-BC02/E: the EXPLICIT destination is the ONLY legal destination: a REVOKED channel binding REFUSES the terminal notification (the persisted binding NEVER survives revocation; NO migration)", async (t) => {
  const dir = tmpDir("e-main");
  const fake = await routingProviderHttp();
  let gwBoot: Gateway | null = null;
  let gw: Gateway | null = null;
  t.after(async () => {
    try { if (gwBoot) await gwBoot.stop(); } catch { /* already stopped */ }
    try { if (gw) await gw.stop(); } catch { /* already stopped */ }
    fake.close();
    rmSync(dir, { recursive: true, force: true });
  });
  seedGatewayFiles(dir, fake.url);
  const transportBoot = new ControlledTelegramTransport({ transportId: "e-bc02-e-boot" });
  gwBoot = await startGateway(dir, PORT_E, transportBoot);
  const rpcBoot = makeRpc(PORT_E);
  const bootRes = await rpcBoot("ordis.bootstrap");
  assert.equal(bootRes.ok, true, "the REAL authenticated bootstrap RPC succeeds");
  assert.equal((bootRes.result as { ok?: boolean } | undefined)?.ok, true, "the bootstrap created the assistant identity");
  await gwBoot.stop();
  gwBoot = null;
  const transport = new ControlledTelegramTransport({ transportId: "e-bc02-e" });
  gw = await startGateway(dir, PORT_E, transport);
  const ordis = gw.ordis;
  assert.ok(ordis, "the REAL OrdisIntegration is constructed");
  const adapter = gw.telegramAdapter;
  assert.ok(adapter, "the telegram channel IS composed");
  const rpc = makeRpc(PORT_E);

  // ---- (a) the authenticated principal binds + registers + the
  //      mission resolves + the subscription carries the EXPLICIT
  //      destination (created through the EXISTING ordis.subscribe
  //      RPC). ----
  const binding = pairAndRegister(ordis, adapter, dir, CONV_A);
  const missionId = await delegateAndResolve(rpc, ordis, "e-bc02-e-key-1", "e-bc02 revoked-destination mission");
  const subRes = await rpc("ordis.subscribe", { scope: { missionId }, triggerStates: ["outcome_recorded"], destination: DEST_A });
  assert.equal(subRes.ok, true, "the subscription with the EXPLICIT destination is accepted");
  const subId = String((subRes.result as { subscriptionId?: string } | undefined)?.subscriptionId ?? "");
  assert.ok(subId, "the subscription carries its durable identity");
  assert.equal(ordis.subscriptions.destinationFor(subId)?.destinationRef, DEST_A, "the EXPLICIT destination IS persisted (the ONLY legal destination)");

  // ---- (b) the channel binding is REVOKED (host action). ----
  ordis.channelBindings.revoke(binding.channelId, { revokedBy: "e-bc02-test" });

  // ---- (c) the terminal channel notification REFUSES (the revoked
  //      destination authorizes NOTHING — fail closed; the transport
  //      is NEVER reached). ----
  const sendsBefore = transport.sends().length;
  const notif = await ordis.notifyMissionOutcomeViaChannel(subId, missionId);
  assert.equal(notif.ok, false, "the REVOKED destination REFUSES the terminal notification (fail closed)");
  assert.equal(transport.sends().length, sendsBefore, "the transport was NEVER reached (the refusal is BEFORE the dispatch)");

  // ---- (d) the persisted binding is UNCHANGED (the refusal NEVER
  //      re-points it; the destination NEVER migrates). ----
  assert.equal(ordis.subscriptions.destinationFor(subId)?.destinationRef, DEST_A, "the persisted binding is UNCHANGED (the revocation REFUSES instead of migrating)");
  assert.equal(ordis.subscriptions.get(subId)?.state, "active", "the subscription stays ACTIVE (the refusal NEVER smooths it)");
});

// ============================================================================
// TEST F — E-BC02-R2: the cancellation outbound kind is CONSERVATIVELY
// REFUSED — the same-principal correlation is NOT an authorization for
// the SPECIFIC request (a principal may own TWO verified destinations;
// the record carries NO field distinguishing the authorized one); EVERY
// destination REFUSES (including the previously correlated one — the
// positive control is REPLACED by the kind refusal); the operational
// cancellation through the governed surfaces is UNAFFECTED.
// ============================================================================

test("E-BC02/F: the cancellation outbound kind is CONSERVATIVELY REFUSED (E-BC02-R2) — the same-principal correlation proves NOTHING for the SPECIFIC request; EVERY destination REFUSES (the previous positive control is REPLACED by the kind refusal)", () => {
  const dir = tmpDir("f-cancel");
  const DEST_OK = "telegram:e-bc02-instance:chat-ok";
  const DEST_OTHER = "telegram:e-bc02-instance:chat-other";
  const DEST_UNKNOWN = "telegram:e-bc02-instance:chat-unknown";
  // The CONFIRMED record double (the REAL record shape; the REAL
  // accessor is exercised over the REAL gateway in Test G). The record
  // is PRESENT and CONFIRMED — the KIND refusal is UNCONDITIONAL (the
  // verifier NEVER consults the record for authorization).
  const CONFIRMED_RECORD = {
    admissionId: "adm-e-bc02-c",
    missionId: "e-bc02-mission-c",
    principalId: PRINCIPAL,
    requestedAt: 1,
    requestedBy: PRINCIPAL,
    confirmedAt: 2,
    confirmedBy: PRINCIPAL,
    evidenceRefs: ["journal:e-bc02-mission-c"],
  };
  const principalForDestination = (dest: string): string | null =>
    dest === DEST_OK ? PRINCIPAL : dest === DEST_OTHER ? "p-other-e-bc02" : null;
  const missionSurfaces = {
    subscriptions: { get: () => null },
    presence: { missionFoldProbe: () => ({ kind: "absent" }), objectives: { getObjective: () => null } },
    delegation: {
      admissionForMission: () => undefined,
      cancellationRecord: (admissionId: string) => (admissionId === "adm-e-bc02-c" ? { ...CONFIRMED_RECORD } : undefined),
    },
    agentBindings: { getBinding: () => undefined },
  };
  const missionSources = buildMissionAuthoritativeSources(missionSurfaces as never);
  const eventLog = { get: (_eventId: string) => null };
  // The DIRECT verifier: EVERY input REFUSES (the KIND refusal —
  // E-BC02-R2; mirroring the supervision_result conservative refusal).
  assert.equal(missionSources.verifyAuthorizedCancellation!("adm-e-bc02-c", "cancelled"), false, "WITHOUT a destination the KIND is STILL refused (E-BC02-R2 — the refusal is of the KIND, not of a correlation)");
  assert.equal(missionSources.verifyAuthorizedCancellation!("adm-e-bc02-c", "cancelled", DEST_OK, PRINCIPAL), false, "the SAME-principal correlation is NOT an authorization for THIS request (a principal may own TWO verified destinations — E-BC02-R2)");
  assert.equal(missionSources.verifyAuthorizedCancellation!("adm-e-bc02-c", "cancelled", DEST_OTHER, "p-other-e-bc02"), false, "a record of ANOTHER principal does NOT correlate (confirmedBy ALONE proves NOTHING)");
  assert.equal(missionSources.verifyAuthorizedCancellation!("adm-e-bc02-c", "failed", DEST_OK, PRINCIPAL), false, "a DIFFERENT effective outcome REFUSES TOO (the KIND refusal is UNCONDITIONAL)");
  // The REAL ledger over the mission sources: the cancellation REFUSES —
  // the KIND refusal is UNCONDITIONAL (even the previously correlated
  // positive control REFUSES — CE-FINAL-01).
  const ledger = new OutboundCorrelationLedger({ stateDir: join(dir, "outbound"), authoritativeSources: { eventLog, principalForDestination, ...missionSources } });
  assert.throws(
    () => ledger.reserve({ kind: "cancellation", authorizedDestination: DEST_OK, content: "e-bc02 cancelled", authorizedRequestId: "adm-e-bc02-c", effectiveOutcome: "cancelled" }),
    /could NOT be verified|REFUSED|refus/i,
    "the CONFIRMED + correlated cancellation REFUSES TOO (the KIND is conservatively refused — E-BC02-R2)",
  );
  // COUNTEREXAMPLE: the destination of ANOTHER principal — the
  // CONFIRMED request CANNOT be correlated to it.
  assert.throws(
    () => ledger.reserve({ kind: "cancellation", authorizedDestination: DEST_OTHER, content: "e-bc02 cancelled", authorizedRequestId: "adm-e-bc02-c", effectiveOutcome: "cancelled" }),
    /could NOT be verified|REFUSED|refus/i,
    "a destination of ANOTHER principal REFUSES (the confirmed request cannot be correlated — confirmedBy ALONE proves NOTHING)",
  );
  // COUNTEREXAMPLE: an UNRESOLVABLE destination.
  assert.throws(
    () => ledger.reserve({ kind: "cancellation", authorizedDestination: DEST_UNKNOWN, content: "e-bc02 cancelled", authorizedRequestId: "adm-e-bc02-c", effectiveOutcome: "cancelled" }),
    /NO host-resolved|could NOT be verified|REFUSED|refus/i,
    "an UNRESOLVABLE destination REFUSES (fail closed)",
  );
  // COUNTEREXAMPLE: the destination-principal resolution NOT wired.
  const ledgerNoPfd = new OutboundCorrelationLedger({ stateDir: join(dir, "outbound-no-pfd"), authoritativeSources: { eventLog, ...missionSources } });
  assert.throws(
    () => ledgerNoPfd.reserve({ kind: "cancellation", authorizedDestination: DEST_OK, content: "e-bc02 cancelled", authorizedRequestId: "adm-e-bc02-c", effectiveOutcome: "cancelled" }),
    /NOT wired|REFUSED|refus/i,
    "WITHOUT the destination-principal resolution the cancellation REFUSES (fail closed)",
  );
});

// ============================================================================
// TEST G — E-BC02-R2: operational cancellation through the governed
// surfaces is UNCHANGED (the request is recorded; the confirmation
// stays EVIDENCE-derived — D-05a); the cancellation outbound kind is
// CONSERVATIVELY REFUSED at the REAL ledger (the KIND refusal — even a
// CONFIRMED record does NOT authorize the outbound kind).
// ============================================================================

test("E-BC02/G: operational cancellation through the governed surfaces is UNCHANGED (the request is recorded; the confirmation stays EVIDENCE-derived); the cancellation outbound kind is CONSERVATIVELY REFUSED at the REAL ledger (E-BC02-R2 — the KIND refusal, fail closed)", async (t) => {
  const dir = tmpDir("g-main");
  const fake = await holdProviderHttp();
  let gwBoot: Gateway | null = null;
  let gw: Gateway | null = null;
  t.after(async () => {
    try { if (gwBoot) await gwBoot.stop(); } catch { /* already stopped */ }
    try { if (gw) await gw.stop(); } catch { /* already stopped */ }
    fake.close();
    rmSync(dir, { recursive: true, force: true });
  });
  seedGatewayFiles(dir, fake.url);
  const transportBoot = new ControlledTelegramTransport({ transportId: "e-bc02-g-boot" });
  gwBoot = await startGateway(dir, PORT_G, transportBoot);
  const rpcBoot = makeRpc(PORT_G);
  const bootRes = await rpcBoot("ordis.bootstrap");
  assert.equal(bootRes.ok, true, "the REAL authenticated bootstrap RPC succeeds");
  assert.equal((bootRes.result as { ok?: boolean } | undefined)?.ok, true, "the bootstrap created the assistant identity");
  await gwBoot.stop();
  gwBoot = null;
  const transport = new ControlledTelegramTransport({ transportId: "e-bc02-g" });
  gw = await startGateway(dir, PORT_G, transport);
  const ordis = gw.ordis;
  assert.ok(ordis, "the REAL OrdisIntegration is constructed");
  const adapter = gw.telegramAdapter;
  assert.ok(adapter, "the telegram channel IS composed");
  const rpc = makeRpc(PORT_G);
  // The registered conversation (the destination the correlated
  // cancellation would ride — it resolves to PRINCIPAL).
  pairAndRegister(ordis, adapter, dir, CONV_A);

  // ---- (a) the mission is IN-FLIGHT (the provider holds the answers). ----
  fake.setHang(true);
  const delegateRes = await rpc("ordis.delegate", { task: "e-bc02 operational cancellation mission", idempotencyKey: "e-bc02-g-key-1" });
  assert.equal(delegateRes.ok, true, "the delegation RPC is accepted");
  const resObj = delegateRes.result as { ok?: boolean; reference?: { missionId?: string; admissionId?: string } } | undefined;
  assert.equal(resObj?.ok, true, "the delegation is accepted by the admission machine: " + JSON.stringify(delegateRes.result));
  const missionId = String(resObj?.reference?.missionId ?? "");
  const admissionId = String(resObj?.reference?.admissionId ?? "");
  assert.ok(missionId && admissionId, "the mission + admission identities are runtime-derived");
  await boundedWait(() => fake.requests.find((r) => r.body.includes("[governed mission ")) ?? null, () => true, 15000, "the mission reaches the provider (IN-FLIGHT)");

  // ---- (b) the operational cancellation REQUEST surface is UNCHANGED
  //      (the governed RPC records the request durably). ----
  const cancelRes = await rpc("ordis.cancel", { admissionId });
  assert.equal(cancelRes.ok, true, "the operational cancellation request through the governed RPC surface is UNCHANGED (it is recorded durably): " + JSON.stringify(cancelRes.result ?? cancelRes.error));
  const cancelRec = ordis.delegation.cancellationRecord(admissionId);
  assert.ok(cancelRec, "the cancellation RECORD exists (the governed surface recorded it)");
  assert.equal(cancelRec && cancelRec.confirmedAt, undefined, "the confirmation is STILL EVIDENCE-derived (D-05a unchanged — the request alone NEVER confirms)");

  // ---- (c) the cancellation outbound kind REFUSES at the REAL ledger
  //      (E-BC02-R2: the KIND refusal — the specific-destination
  //      authorization is NOT provable with the existing primitives;
  //      an UNCONFIRMED request refuses as any other does). ----
  const ledger = adapter.outboundLedger;
  assert.throws(
    () => ledger.reserve({ kind: "cancellation", authorizedDestination: DEST_A, content: "e-bc02 cancellation", authorizedRequestId: admissionId, effectiveOutcome: "cancelled" }),
    /could NOT be verified|REFUSED|refus/i,
    "the cancellation outbound kind REFUSES at the REAL ledger (conservative refusal — E-BC02-R2; fail closed)",
  );

  // ---- (d) the CONFIRMATION stays EVIDENCE-derived (D-05a UNCHANGED):
  //      a confirmation SUCCEEDS only with terminal evidence (and
  //      carries its evidence refs); WITHOUT terminal evidence it
  //      REFUSES (the outcome is NEVER fabricated). ----
  const confirmRes = await rpc("ordis.confirmcancel", { admissionId });
  const cancelRecAfter = ordis.delegation.cancellationRecord(admissionId);
  if (confirmRes.ok) {
    assert.ok(cancelRecAfter && Number.isFinite(cancelRecAfter.confirmedAt ?? NaN), "the confirmation SUCCEEDED with terminal EVIDENCE (the record is confirmed — D-05a)");
    assert.ok(cancelRecAfter && Array.isArray(cancelRecAfter.evidenceRefs) && cancelRecAfter.evidenceRefs.length > 0, "the confirmed record carries its EVIDENCE refs (NEVER fabricated)");
  } else {
    assert.ok(cancelRecAfter && cancelRecAfter.confirmedAt === undefined, "the confirmation REFUSED without terminal evidence (the record stays unconfirmed — the outcome is NEVER fabricated — D-05a UNCHANGED)");
  }

  // ---- (d2) E-BC02-R2: the KIND refusal is UNCONDITIONAL — whether the
  //      record stayed unconfirmed OR became confirmed, the cancellation
  //      outbound kind STILL refuses (the record state NEVER authorizes
  //      the outbound kind; the specific-destination authorization is
  //      NOT provable with the existing primitives). ----
  assert.throws(
    () => ledger.reserve({ kind: "cancellation", authorizedDestination: DEST_A, content: "e-bc02 confirmed cancellation", authorizedRequestId: admissionId, effectiveOutcome: "cancelled" }),
    /could NOT be verified|REFUSED|refus/i,
    "E-BC02-R2: the cancellation outbound kind STILL refuses regardless of the record confirmation state",
  );

  // ---- (e) settle: release the hold so the runtime drains cleanly. ----
  fake.setHang(false);
  fake.releasePending();
  await sleep(250);
  const notifSends = transport.sends().filter((s) => s.text.includes("[ordis notification]"));
  assert.equal(notifSends.length, 0, "NO terminal channel notification was produced (the mission had NO subscription — the cancellation path NEVER mints one)");
});