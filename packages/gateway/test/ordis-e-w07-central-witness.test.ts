// SPEC-E001 §7 (E-INT-W1) / CONTRACT-FREEZE-E001 — Tranche E (Multichannel
// Integration) — S-D E-W07: THE CENTRAL WITNESS — E_INT_W1_REAL_GATEWAY
// REQUIRED + actual_chat_runtime REQUIRED.
//
// WHAT THIS WITNESS PROVES (verdict E-W07 disposition):
//   A REAL Gateway (real start(): the committed telegram composition + the
//   SHARED ChannelIngressSeam + the durable InboundLifecycle + the REAL
//   OrdisIntegration/PresenceGateway governed plane + the REAL ChatRuntime)
//   is traversed END TO END by ONE telegram update:
//     Telegram update (via the controlled transport double)
//       -> TelegramChannelAdapter (REAL, composed by the Gateway)
//       -> ChannelIngressSeam (SHARED — the ONE owner of ingest)
//       -> InboundLifecycle (EXISTING event log + EXCLUSIVE durable
//          processing claim + the governed turn)
//       -> the governed CONVERSATIONAL composition — E-N03 (FROZEN): an
//          ORDINARY channel message reaches the SAME conversational context
//          the WebUI traverses (host-side principal session resolution via
//          ensurePrincipalContext + the EXISTING interactive slot
//          scheduling + the SHARED aggregate accounting) — the REAL
//          cognitive runtime (the LLM provider is replaced ONLY at the
//          provider HTTP boundary — the REAL ChatRuntime OI loop, the REAL
//          durable kernel, the REAL accounting machinery all traverse
//          UNCHANGED)
//       -> correlated reply outbound (the LIFECYCLE-GENERATED notification
//          + the RUNTIME-resolved destination + the durable ledger + the
//          transport)
//       -> kind-appropriate evidence OBSERVED (ChannelReplyEvidence —
//          observeDelivery accepts the union; correlationId == the inbound
//          event id; NO synthetic subscription/mission identity — E-CF04).
//
// THE E-N03 DISTINCTION (the co-architect gate note; FROZEN spec
// docs/SPEC-E001.md:283-293) — DEMONSTRATED HERE:
//   OrdisIntegration.delegate() is NOT the normal governed cognitive
//   ingress. A DELEGATION (a mission) is NEVER an automatic consequence of
//   message reception — it is a decision of the Main Brain INSIDE the
//   governed runtime. The ingress path rides the conversational
//   composition; the D-001 admission machinery is EXISTING + UNCHANGED and
//   the ingress NEVER auto-invokes it. This witness proves: the turn is a
//   CONVERSATIONAL turn on the principal's OWN governed core-context
//   session (host-side runtime-resolved; the channel NEVER chooses the
//   session), with SCOPED acquisition (D-FCL-02), and ZERO admission/
//   mission records are created by reception.
//
// THE EXACTLY-TWO DOUBLES (transport_doubles: AUTHORIZED_AND_DISCLOSED):
//   1. controlledProviderHttp — the LLM PROVIDER HTTP transport double: a
//      local HTTP server the REAL chat stack fetches (seeded through
//      settings.json; the SAME double discipline the existing central
//      witnesses use). It replaces ONLY the model's HTTP endpoint — the
//      REAL ChatRuntime and the REAL governed cognitive path are NEVER
//      substituted (chat_bridge_substitution: FORBIDDEN_AS_CENTRAL_WITNESS
//      — HONORED: there is NO chat bridge here; the governed turn rides the
//      SAME governed CONVERSATIONAL composition the WebUI traverses).
//   2. ControlledTelegramTransport — the AUTHORIZED Telegram transport
//      double (telegram-transport.ts), injected through the ADDITIVE
//      development-only seam config.telegram.transportOverride. It replaces
//      ONLY the Telegram HTTP transport boundary — the REAL adapter, the
//      REAL shared seam, the REAL lifecycle, the REAL outbound ledger
//      traverse UNCHANGED.
//   Also disclosed (the existing-witness pattern): the deterministic
//   accounting adapter — the DESIGNED transport-level accounting injection
//   (F01); the units under test are NEVER mocked.
//
// NOT real-platform validation / NOT real-provider validation: no real
// credentials exist in this environment; production_cutover: BLOCKED;
// development_only_opt_in REQUIRED; legacy_default PRESERVE (the
// transportOverride ABSENT path is the committed REAL
// TelegramHttpTransport({botToken}) — bit-identical).
//
// independent_validation + bypass_hunting REQUIRED — the witness reads the
// DURABLE artifacts (the event log, the claim store, the outbound ledger
// file, the session store, the principal-context binding, the mission list)
// and NEVER trusts a composition return value as proof. It hunts for ANY
// path that bypasses the governed ingress or the real runtime and proves
// each would be CAUGHT:
//   B1 unregistered conversation (NO verifiable origin) — refused, NO event,
//      NO inference;
//   B2 unverified binding (NO principal binding) — refused, NO event;
//   B3 group chat kind (E-N05) — refused, never defaulted to private;
//   B4 impostor sender ref (E-CF01/E-W03) — REFUSED at the adapter (the
//      sender-vs-binding identity comparison): NO event, NO inference —
//      the impostor NEVER reaches the runtime;
//   B5 unregistered outbound destination (E-CE10) — refused;
//   B6 redelivery after a failed ack (E-CF03/E-CE09) — dedup HIT: NO second
//      conversational turn, NO blind resend, EXPLICIT uncertainty kept;
//   plus the turn accounting: EXACTLY TWO conversational turns for the whole
//   run (the main inbound + B6's FIRST attempt; the B6 redelivery adds
//   NONE) and ZERO automatic missions — a bypass would mint an extra
//   inference / mission.
//
// TEST FILE ONLY — the ONLY production changes this witness depends on are
// the two ADDITIVE development-only seams the Lead authorized (the
// transportOverride config field + the read-only telegramAdapter getter;
// ABSENT/NULL => the committed legacy path is bit-identical) + the Lead's
// governedTurn hook (the conversational composition — built against, NOT
// modified).
//
// NO conditional skips. Every wait is BOUNDED (the file never hangs).
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { Gateway } from "../src/gateway.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";
import { ControlledTelegramTransport } from "../src/plugins/telegram/telegram-transport.ts";
import { deriveBindingKey } from "../src/ordis-pairing.ts";
import { InboundLifecycle } from "../src/ordis-inbound-lifecycle.ts";

// ============================================================================
// Constants (fabricated — NOT real credentials)
// ============================================================================

const TOKEN = "TEST-BOT-CREDENTIAL-e-w07"; // fabricated, NOT a real credential
const INSTANCE = "e-w07-instance";
// The host-configured OWNER principal. The pairing BINDS the external sender
// to this principal host-side; the governed turn resolves the principal's
// OWN governed core context host-side (ensurePrincipalContext — the channel
// NEVER chooses the session). The D-001 admission machinery is NEVER
// invoked by reception (delegation is a Main Brain decision INSIDE the
// governed runtime).
const PRINCIPAL = "admin";
const CONVERSATION = "chat-1";
const TASK_TEXT = "analyse the ingestion journal and report";
// The provider double's DETERMINISTIC answer (E-RC01: the ACTUAL model
// reply — the delivered content is the REAL cognitive result, NEVER a
// constant placeholder).
const PROVIDER_ANSWER = "controlled deterministic answer (e-w07 provider double)";
const IMPOSTOR_TEXT = "i am the owner";
const STATUS_TEXT = "status check";
// The D-FCL-02 scoped-acquisition probe (host-side seeded BEFORE the
// inbound; disclosed): two lexically-matching memories in DIFFERENT subject
// scopes. The governed turn must acquire ONLY the principal's OWN scoped
// memory (subject "principal:admin") — NEVER another principal's pool.
const PROBE_MEMORY_OWN = "zebra ingestion journal note";
const PROBE_MEMORY_DECOY = "DECOYB ingestion journal zebra";

const PORT_MAIN = 19771; // the main rig (bootstrap runtime, operational runtime, restart)
const PORT_OFF = 19772; // the development-only opt-in REFUSAL rig
const PORT_LEGACY = 19773; // the legacy_default PRESERVE rig

const tmps: string[] = [];
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });
function tmpDir(tag: string): string {
  const d = mkdtempSync(join(tmpdir(), "oi-e-w07-" + tag + "-"));
  tmps.push(d);
  return d;
}

// ============================================================================
// Helpers
// ============================================================================

function sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }

/** Bounded wait (the file MUST NOT hang): poll until fn() yields a non-null
 *  value passing pred; then throw with a loud label. */
async function boundedWait<T>(fn: () => T | null, pred: (v: T) => boolean, timeoutMs: number, label: string): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v !== null && v !== undefined && pred(v)) return v;
    if (Date.now() - t0 >= timeoutMs) throw new Error("boundedWait timeout (" + timeoutMs + "ms): " + label);
    await sleep(25);
  }
}

/** The authenticated HTTP RPC helper (the REAL authenticated surface; the
 *  SAME pattern the existing central witnesses use). */
async function rpc(port: number, method: string, params: Record<string, unknown> = {}): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  const headers: Record<string, string> = { "content-type": "application/json", connection: "close", authorization: "Bearer witness-token" };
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
}

// ============================================================================
// DOUBLE 1 (disclosed): the LLM PROVIDER HTTP transport double.
// A local HTTP server the REAL chat stack fetches (seeded through
// settings.json). It replaces ONLY the model's HTTP endpoint — the REAL
// ChatRuntime OI loop, the REAL durable kernel and the REAL accounting
// machinery traverse UNCHANGED. Every inference request is RECORDED: the
// witness proves the REAL cognitive runtime traversed by inspecting the
// ACTUAL wire payloads the REAL chat stack emitted (the conversational turn
// carrying the telegram-derived task text + the SCOPED memory acquisition).
// ============================================================================

function controlledProviderHttp(): Promise<{ url: string; close: () => void; requests: Array<{ body: string; stream: boolean }> }> {
  const requests: Array<{ body: string; stream: boolean }> = [];
  return new Promise((resolve) => {
    const srv = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => { body += String(chunk); });
      req.on("end", () => {
        const method = req.method ?? "GET";
        const urlPath = (req.url ?? "/").replace(/\?.*$/, "");
        // Provider model listing (the REAL chat stack resolves the context
        // limit against it — disclosed controlled-transport endpoint).
        if (method === "GET" && /\/v1\/models\/?$/.test(urlPath)) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ data: [{ id: "e-w07model", max_model_len: 32768 }] }));
          return;
        }
        // Provider tokenizer (the REAL final-payload validation rides it).
        if (/\/tokenize\/?$/.test(urlPath)) {
          const count = Math.max(1, Math.ceil(body.length / 4));
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ count }));
          return;
        }
        // Inference: POST /v1/chat/completions — the deterministic
        // disclosed answer; the REAL OI loop interprets it (no tool calls
        // => the loop terminates with the final answer; the Main Brain
        // decides — inside the loop — whether a delegation is warranted;
        // the disclosed answer makes NO tool call => ZERO missions).
        const stream = /"stream"\s*:\s*true/.test(body);
        requests.push({ body, stream });
        const content = PROVIDER_ANSWER;
        try {
          if (!stream) {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] }));
            return;
          }
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.write("data: " + JSON.stringify({ choices: [{ delta: { content } }] }) + "\n\n");
          res.write("data: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }) + "\n\n");
          res.write("data: [DONE]\n\n");
          res.end();
        } catch { /* the client may be gone — never throw in the responder */ }
      });
    });
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const url = "http://127.0.0.1:" + (typeof addr === "object" && addr ? addr.port : 0) + "/v1";
      resolve({ url, close: () => { try { srv.close(); } catch { /* noop */ } }, requests });
    });
  });
}

/** Seed the persisted gateway files (the existing-witness pattern): the
 *  provider seed points the REAL chat stack at the controlled transport
 *  double (the provider HTTP boundary ONLY). */
function seedGatewayFiles(dir: string, providerUrl: string) {
  const settings = {
    providers: [{
      id: "e-w07prov",
      name: "e-w07prov",
      baseUrl: providerUrl,
      models: [{ id: "e-w07model", reasoningEfforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] }],
      extra: { configuredContextWindow: 32768 },
    }],
    default: { providerId: "e-w07prov", modelId: "e-w07model", effort: "none" },
  };
  writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
  writeFileSync(join(dir, "pairing.json"), JSON.stringify({ devices: [] }));
}

/** The REAL Gateway with the committed telegram composition: the explicit
 *  development-only opt-in + the authorized transport injection seam
 *  (ABSENT => the committed REAL TelegramHttpTransport path — bit-identical).
 *  pollIntervalMs 0 = MANUAL pollOnce mode (deterministic; the Gateway
 *  lifecycle owns the polling timer in production). */
async function startGateway(dir: string, port: number, transport: ControlledTelegramTransport) {
  const gw = new Gateway({
    port,
    host: "127.0.0.1",
    plugins: [],
    tls: "off",
    overlay: "off",
    token: "witness-token",
    presenceGoverned: true,
    presenceOwnerPrincipalId: PRINCIPAL,
    presenceOwnerAuthorizations: ["fs.read", "fs.write"],
    presencePrincipalPolicy: ["fs.read", "fs.write"],
    presenceMissionEnvelope: { inferences: 8 },
    // DISCLOSED transport-level double (the DESIGNED deterministic
    // accounting injection — the F01 discipline; the units under test are
    // NEVER mocked).
    accountingAdapter: createDeterministicAccountingAdapter("exact", "e-w07-deterministic-accounting"),
    ordisGoverned: true,
    ordisDelegationRemit: ["fs.read", "fs.write"],
    telegram: {
      developmentOnly: true,
      botToken: TOKEN,
      pollIntervalMs: 0, // MANUAL pollOnce only (deterministic)
      adapterInstanceId: INSTANCE,
      capabilitiesAllowlist: ["receive.inbound", "send.outbound"],
      // DOUBLE 2 (disclosed): the AUTHORIZED controlled transport double —
      // the Telegram HTTP transport boundary ONLY.
      transportOverride: transport,
    },
  }, dir);
  gw.registry.register({
    id: "local",
    name: "e-w07-local",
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

// ============================================================================
// THE CENTRAL WITNESS
// ============================================================================

test("E-W07 CENTRAL WITNESS: a telegram update traverses the REAL Gateway -> shared seam -> durable lifecycle -> the governed CONVERSATIONAL composition (E-N03) -> REAL ChatRuntime -> lifecycle-generated correlated reply -> kind-appropriate evidence; ZERO automatic delegation; bypass hunting + restart durability", async (t) => {
  const dir = tmpDir("main");
  const provider = await controlledProviderHttp();
  let gwBoot: Gateway | null = null;
  let gw: Gateway | null = null;
  let gw2: Gateway | null = null;
  t.after(async () => {
    provider.close();
    try { if (gwBoot) await gwBoot.stop(); } catch { /* already stopped */ }
    try { if (gw) await gw.stop(); } catch { /* already stopped */ }
    try { if (gw2) await gw2.stop(); } catch { /* already stopped */ }
    rmSync(dir, { recursive: true, force: true });
  });

  // ---- boot: the REAL identity bootstrap (fresh install) + the REAL
  //      restart recovery (the documented F-1 procedure: the identity exists
  //      at the driving instance's construction). ----
  seedGatewayFiles(dir, provider.url);
  const transportBoot = new ControlledTelegramTransport({ transportId: "e-w07-controlled-telegram-transport-boot" });
  gwBoot = await startGateway(dir, PORT_MAIN, transportBoot);
  const bootRes = await rpc(PORT_MAIN, "ordis.bootstrap");
  assert.equal(bootRes.ok, true, "the REAL authenticated bootstrap RPC succeeds");
  assert.equal((bootRes.result as { ok?: boolean } | undefined)?.ok, true, "the bootstrap created the assistant identity");
  await gwBoot.stop();
  gwBoot = null;

  // ---- the operational runtime (reconstructed over the SAME dataDir). ----
  const transport = new ControlledTelegramTransport({ transportId: "e-w07-controlled-telegram-transport" });
  gw = await startGateway(dir, PORT_MAIN, transport);
  const ordis = gw.ordis;
  assert.ok(ordis, "the REAL OrdisIntegration is constructed (the D-001 opt-in)");
  assert.ok(gw.presence, "the REAL governed presence plane is constructed");
  assert.ok(gw.chat, "the REAL ChatRuntime is constructed");

  // ---- (a) the authenticated principal BINDS telegram through the REAL
  //      single-use pairing — the OPERATIONAL path (E-BC01-R): the host
  //      issues the challenge through the REAL RPC surface
  //      (channel.pairing.issue — PRESERVED) and the VERIFIED binding
  //      materialises ONLY through the INBOUND redemption: an ACTUAL
  //      authenticated Telegram message carrying the code is delivered
  //      through the transport double; the adapter inbound boundary
  //      derives the sender + conversation FROM THE TRANSPORT (the
  //      possession proof) and materialises the binding in the
  //      Gateway's OWN binding store (cross-channel continuity E-02 —
  //      NO divergent store). ----
  const bindingStore = ordis.channelBindings;
  const adapter = gw.telegramAdapter;
  assert.ok(adapter, "the telegram channel IS composed (developmentOnly opt-in + the governed plane)");
  const EXTERNAL_ID = "ext-" + PRINCIPAL; // the external identity the binding is namespaced over
  const key = deriveBindingKey("telegram", INSTANCE, EXTERNAL_ID);
  const issueRes = await rpc(PORT_MAIN, "channel.pairing.issue", { conversationId: EXTERNAL_ID });
  assert.equal(issueRes.ok, true, "the pairing issue RPC succeeds through the REAL authenticated surface");
  const issued = issueRes.result as { pairingId?: string; boundPrincipalId?: string };
  assert.equal(issued.boundPrincipalId, PRINCIPAL, "the pairing is bound to the AUTHENTICATED host principal (the REAL auth context — NEVER a caller string)");
  // The RPC redeem REFUSES to materialise (NO external transport proof —
  // the host-side act alone authorizes NOTHING over the external
  // identity; E-BC01-R): the binding does NOT exist yet.
  const rpcRedeem = await rpc(PORT_MAIN, "channel.pairing.redeem", { pairingId: issued.pairingId ?? "" });
  assert.equal(rpcRedeem.ok, false, "the RPC redeem REFUSES to materialise a binding (no external transport proof — fail closed)");
  assert.equal(bindingStore.requireVerified(key.canonical), null, "the refused RPC redeem materialises NO binding");
  // The INBOUND redemption: the code message through the transport
  // double (the transport-derived sender + conversation = the
  // possession proof). The code message NEVER traverses the governed
  // conversational seam. (updateIds 6997/6999 stay BELOW the frozen
  // traversal ids 7001..7011 — the exclusive-offset discipline.)
  transport.enqueue({ updateId: 6997, messageId: 8997, text: issued.pairingId as string, chat: { id: EXTERNAL_ID, type: "private" }, externalSenderRef: EXTERNAL_ID });
  const poll0 = await adapter.pollOnce();
  assert.deepEqual(
    { fetched: poll0.fetched, processed: poll0.processed, duplicates: poll0.duplicates, refused: poll0.refused },
    { fetched: 1, processed: 1, duplicates: 0, refused: 0 },
    "the code message is consumed by the INBOUND redemption",
  );
  const binding = bindingStore.requireVerified(key.canonical);
  assert.ok(binding && binding.state === "verified", "the INBOUND redemption materialises a VERIFIED binding in the Gateway's OWN store");
  assert.equal(binding.principalId, PRINCIPAL, "the binding is bound to the authenticated principal");
  assert.equal(binding.channelId, key.canonical, "the binding channelId is the namespaced canonical key");
  // SINGLE-USE: the SAME code again REFUSES (the durable consumption
  // marker — an expired/consumed pairing NEVER produces a binding).
  transport.enqueue({ updateId: 6999, messageId: 8999, text: issued.pairingId as string, chat: { id: EXTERNAL_ID, type: "private" }, externalSenderRef: EXTERNAL_ID });
  const poll0b = await adapter.pollOnce();
  assert.equal(poll0b.processed, 0, "the consumed code is NOT processed");
  assert.equal(poll0b.refused, 1, "the consumed code REFUSES (deterministic; audited + acked)");
  assert.equal(transport.sends().length, 0, "the code messages NEVER reach the provider (NO governed turn)");

  // ---- the HOST-SIDE conversation registration act (the runtime
  //      destination registry — the read-only adapter surface). ----
  adapter.registerConversation({ conversationId: CONVERSATION, channelId: key.canonical, kind: "private" });

  // ---- the D-FCL-02 scoped-acquisition probe (host-side seeding, BEFORE
  //      the inbound; disclosed): the OWN-scope memory + the DECOY in a
  //      DIFFERENT subject scope. Both lexically match the task text, so a
  //      UNSCOPED acquisition would betray itself by pulling the DECOY. ----
  gw.memory.add({ text: PROBE_MEMORY_OWN, subject: "principal:" + PRINCIPAL, layer: "knowledge", importance: 0.9 });
  gw.memory.add({ text: PROBE_MEMORY_DECOY, subject: "principal:other", layer: "knowledge", importance: 0.9 });

  // ---- the turn-accounting baseline: NO provider inference in ANY wire
  //      payload BEFORE any inbound (a runtime bypass would betray itself
  //      here — an unsolicited inference). ----
  assert.equal(provider.requests.length, 0, "NO provider inference occurred before any inbound (the baseline)");

  // ==========================================================================
  // THE MAIN TRAVERSAL: ONE telegram update through the composed path.
  // ==========================================================================
  transport.enqueue({
    updateId: 7001,
    messageId: 9001,
    text: TASK_TEXT,
    chat: { id: CONVERSATION, type: "private" },
    externalSenderRef: "ext-" + PRINCIPAL,
  });
  const poll1 = await adapter.pollOnce();
  assert.deepEqual(
    { fetched: poll1.fetched, processed: poll1.processed, duplicates: poll1.duplicates, refused: poll1.refused },
    { fetched: 1, processed: 1, duplicates: 0, refused: 0 },
    "the composed adapter fetched + processed the update through the SHARED seam",
  );

  // ---- (1) the inbound event is DURABLE in the EXISTING event log. ----
  const dedupKey7001 = "telegram:" + INSTANCE + ":7001";
  const event7001List = gw.presence.eventLog.list().filter((ev) => ev.dedupKey === dedupKey7001);
  assert.equal(event7001List.length, 1, "the inbound event is persisted EXACTLY ONCE in the EXISTING event log");
  const eventId1 = event7001List[0].eventId;

  // ---- (2) THE TURN PROOF (E-N03): the REAL ChatRuntime issued a
  //      CONVERSATIONAL turn on the principal's core-context session
  //      carrying the telegram-derived task text — the SAME governed
  //      composition the WebUI traverses (NO chat bridge; NO automatic
  //      delegation). Re-derived from what the provider double ACTUALLY
  //      RECORDED + the session store (host-side, independent). ----
  // (2a) the task text reached the provider through the conversational turn
  //      (the REAL OI loop path: a STREAMING inference; NO launch marker —
  //      delegation is NEVER an automatic consequence of reception).
  assert.equal(provider.requests.length, 1, "the main inbound issued EXACTLY ONE conversational turn (the REAL OI loop)");
  const turn1 = provider.requests.find((r) => r.body.includes(TASK_TEXT));
  assert.ok(turn1, "the telegram-derived task text reached the provider through the conversational turn (the ACTUAL recorded wire payload)");
  assert.ok(turn1.stream, "the REAL OI loop issued the turn as a STREAMING inference (the REAL provider path)");
  assert.ok(!turn1.body.includes("[governed mission"), "NO automatic-delegation marker in the recorded payload (reception NEVER auto-delegates — E-N03)");
  // (2b) the session is the principal's OWN governed core context — host-side
  //      runtime-resolved (ensurePrincipalContext); the channel NEVER chooses
  //      the session; the turn was persisted INTO that session.
  const ctxBound = ordis.ensurePrincipalContext(PRINCIPAL);
  assert.equal(ctxBound.ok, true, "the host-side principal-session resolution succeeds (the SAME surface the hook uses)");
  const coreSessionId = ctxBound.ok ? ctxBound.value.coreContextSessionId : "";
  const coreSession = gw.sessions.get(coreSessionId);
  assert.ok(coreSession, "the principal's OWN governed core-context session EXISTS (runtime-resolved host-side)");
  assert.equal(coreSession.kind, "core", "the session is the principal's kind-core governed context (CF-D02)");
  assert.ok(
    coreSession.entries.some((e) => JSON.stringify(e.data).includes(TASK_TEXT)),
    "the telegram-derived task was persisted into the principal's OWN core-context session (the turn ran on THAT session)",
  );
  // (2c) SCOPED acquisition (D-FCL-02): the governed turn acquired memory
  //      ONLY within the principal's OWN scope — the OWN-scope probe memory
  //      reached the wire; the OTHER principal's DECOY was NOT acquired.
  assert.ok(turn1.body.includes(PROBE_MEMORY_OWN), "D-FCL-02: the governed turn acquired the principal's OWN scoped memory (the ACTUAL recorded payload)");
  assert.ok(!turn1.body.includes("DECOYB"), "D-FCL-02: the governed turn did NOT acquire another principal's memory (the scoped filter holds — NEVER the unscoped legacy pool)");

  // ---- (3) the EXCLUSIVE durable processing claim + the derived state. ----
  const probe = new InboundLifecycle({ enabled: true, eventLog: gw.presence.eventLog, stateDir: join(dir, "channel-claims") });
  const claim1 = probe.claims.claimFor(eventId1);
  assert.ok(claim1, "the EXCLUSIVE durable processing claim exists for the event");
  assert.equal(claim1.claimState, "response_persisted", "the claim ladder reached the response milestone (monotonic — durable before ack)");
  assert.equal(probe.lifecycleState(eventId1), "response_persisted", "the lifecycle state is DERIVED from the durable facts");

  // ---- (4) the correlated reply outbound: the transport recorded EXACTLY
  //      ONE send (the lifecycle-GENERATED notification + the runtime
  //      registry + verified binding + per-kind correlation + ledger +
  //      transport). ----
  const sends1 = transport.sends();
  assert.equal(sends1.length, 1, "EXACTLY ONE transport send (the correlated reply)");
  assert.equal(sends1[0].destination, CONVERSATION, "the destination is the RUNTIME-registered conversation");
  assert.equal(sends1[0].text, PROVIDER_ANSWER, "the ACTUAL model reply (E-RC01 closure) traversed the REAL transport boundary — NOT a constant placeholder");
  assert.equal(sends1[0].accepted, true, "the transport accepted the send");

  // ---- (5) the kind-appropriate evidence OBSERVED (E-CF04): the
  //      delivery observation is a SIBLING record in the durable claim
  //      store — correlationId == the inbound event id; a bare platform
  //      acceptance is NOT a user read. ----
  const obs1 = probe.claims.deliveryFor(eventId1);
  assert.ok(obs1, "observeDelivery ACCEPTED the kind-appropriate evidence (the union branch — committed in 3d42e55)");
  assert.equal(obs1.observed, "in_flight", "a bare platform acceptance is NOT a user read (E-CF04): the honest observation is in_flight");

  // ---- (6) the durable ledger record (read from the LEDGER FILE —
  //      independent of any in-memory object). ----
  const ledgerFile = join(dir, "outbound", "ordis-outbound-deliveries.json");
  const ledgerRaw = JSON.parse(readFileSync(ledgerFile, "utf-8")) as { records: Array<Record<string, unknown>> };
  const rec1 = ledgerRaw.records.find((r) => r.correlationId === eventId1);
  assert.ok(rec1, "the reply delivery is DURABLE in the ledger file, correlated to the inbound event");
  assert.equal(rec1.kind, "conversational_reply");
  assert.equal(rec1.content, PROVIDER_ANSWER, "the LEDGER record carries the ACTUAL reply content (E-RC03: the durable content IS the REAL cognitive result — persisted BEFORE the response_persisted transition)");
  assert.equal(rec1.state, "sent", "the platform acceptance state (NOT a user read — E-CF04)");
  assert.equal(rec1.authorizedDestination, "telegram:" + INSTANCE + ":" + CONVERSATION, "the runtime-resolved destination");
  const detail1 = (rec1.detail ?? {}) as Record<string, unknown>;
  assert.equal(detail1.inboundEventId, eventId1, "the per-kind correlation part: the inbound event id");
  assert.equal(detail1.missionId, undefined, "NO synthetic mission id (E-CF04)");
  assert.equal(detail1.subscriptionId, undefined, "NO synthetic subscription id (E-CF04)");
  const evidence1 = rec1.transportEvidence as { kind?: string; ref?: string } | undefined;
  assert.ok(evidence1, "the transport acceptance reference is durable");
  // E-W04 (Tranche E rework): the notification is LIFECYCLE-GENERATED
  // (the deliver port rides lifecycle.generateOutboundNotification —
  // NEVER a manually invoked adapter.send() craft); the dispatch
  // acceptance kind is the lifecycle's, while the acceptance REFERENCE
  // stays durable and correlated (the proof is PRESERVED — the kind
  // label reflects the operational path).
  assert.equal(evidence1.kind, "lifecycle-notification-dispatch");
  assert.equal(obs1.deliveryId, rec1.deliveryId, "the observation correlates to the SAME ledger delivery");

  // ---- (7) ZERO AUTOMATIC DELEGATION (E-N03): the ingress path created NO
  //      admission/mission record — the delegate/admission machinery is NOT
  //      invoked by reception. Delegation remains available ONLY as a
  //      decision of the Main Brain INSIDE the governed runtime (the D-001
  //      machinery is EXISTING + UNCHANGED — the ingress NEVER auto-invokes
  //      it; the disclosed deterministic answer makes NO tool call). ----
  const missionsAfterMain = ordis.listMissions(PRINCIPAL);
  assert.equal(missionsAfterMain.ok, true, "the scoped mission list is readable (the REAL scoped surface)");
  assert.ok(missionsAfterMain.ok && missionsAfterMain.value.length === 0, "ZERO admission/mission records were created by the ingress path (reception NEVER auto-delegates — E-N03)");

  // ==========================================================================
  // BYPASS HUNTING (independent_validation + bypass_hunting REQUIRED).
  // ==========================================================================

  // ---- B1: an UNREGISTERED conversation has NO verifiable origin. ----
  const beforeB1 = provider.requests.length;
  transport.enqueue({
    updateId: 7003, messageId: 9003, text: "bypass attempt",
    chat: { id: "chat-ghost", type: "private" },
    externalSenderRef: "ext-" + PRINCIPAL,
  });
  const pollB1 = await adapter.pollOnce();
  assert.equal(pollB1.refused, 1, "B1: the unregistered conversation is REFUSED (NO verifiable origin)");
  assert.equal(pollB1.processed, 0);
  assert.ok(
    !gw.presence.eventLog.list().some((ev) => ev.dedupKey === "telegram:" + INSTANCE + ":7003"),
    "B1: NO event persisted for the unregistered conversation",
  );
  assert.equal(provider.requests.length, beforeB1, "B1: NO inference was issued (the governed ingress was NOT bypassed)");

  // ---- B2: an UNVERIFIED binding has NO principal binding. ----
  const key2 = deriveBindingKey("telegram", INSTANCE, "ext-unverified");
  bindingStore.create({ channelId: key2.canonical, channelKind: "private", verificationSource: "pairing" });
  // NOT verified => requireVerified => null => fail closed.
  adapter.registerConversation({ conversationId: "chat-unverified", channelId: key2.canonical, kind: "private" });
  const beforeB2 = provider.requests.length;
  transport.enqueue({
    updateId: 7005, messageId: 9005, text: "bypass attempt",
    chat: { id: "chat-unverified", type: "private" },
    externalSenderRef: "ext-unverified",
  });
  const pollB2 = await adapter.pollOnce();
  assert.equal(pollB2.refused, 1, "B2: the unverified binding is REFUSED (NO principal binding)");
  assert.ok(
    !gw.presence.eventLog.list().some((ev) => ev.dedupKey === "telegram:" + INSTANCE + ":7005"),
    "B2: NO event persisted",
  );
  assert.equal(provider.requests.length, beforeB2, "B2: NO inference was issued");

  // ---- B3: a GROUP chat kind refuses (E-N05; never defaulted to private). ----
  const beforeB3 = provider.requests.length;
  transport.enqueue({
    updateId: 7007, messageId: 9007, text: "bypass attempt",
    chat: { id: CONVERSATION, type: "group" },
    externalSenderRef: "ext-" + PRINCIPAL,
  });
  const pollB3 = await adapter.pollOnce();
  assert.equal(pollB3.refused, 1, "B3: the group chat kind is REFUSED (E-N05)");
  assert.ok(
    !gw.presence.eventLog.list().some((ev) => ev.dedupKey === "telegram:" + INSTANCE + ":7007"),
    "B3: NO event persisted",
  );
  assert.equal(provider.requests.length, beforeB3, "B3: NO inference was issued");

  // ---- B4: the impostor sender ref authorizes NOTHING (E-CF01 / E-W03):
  //      the ACTUAL sender ref is UNTRUSTED channel metadata — it is
  //      COMPARED against the identity associated with the VERIFIED binding
  //      (the sender-vs-binding identity comparison) and REFUSED on
  //      mismatch: the event is NEVER persisted and NO inference is issued
  //      — the impostor NEVER reaches the runtime. The authority comes from
  //      the VERIFIED binding ONLY (sender and conversation stay DISTINCT). ----
  const beforeB4 = provider.requests.length;
  transport.enqueue({
    updateId: 7009, messageId: 9009, text: IMPOSTOR_TEXT,
    chat: { id: CONVERSATION, type: "private" },
    externalSenderRef: "ext-impostor",
  });
  const pollB4 = await adapter.pollOnce();
  assert.equal(pollB4.refused, 1, "B4: the impostor sender ref is REFUSED (the sender-vs-binding identity comparison — E-W03/E-CF01)");
  assert.equal(pollB4.processed, 0, "B4: the impostor update NEVER traverses the governed ingress");
  assert.ok(
    !gw.presence.eventLog.list().some((ev) => ev.dedupKey === "telegram:" + INSTANCE + ":7009"),
    "B4: NO event persisted for the impostor sender ref",
  );
  assert.equal(provider.requests.length, beforeB4, "B4: NO inference was issued (the impostor NEVER reaches the REAL runtime)");

  // ---- B5: the unregistered outbound destination refuses (E-CE10). ----
  await assert.rejects(
    () => adapter.send({ kind: "conversational_reply", conversationId: "chat-ghost", text: "leak", inboundEventId: eventId1 }),
    /runtime registry|NOT in the runtime registry/i,
    "B5: an unregistered destination refuses (a model-chosen destination authorizes NOTHING)",
  );

  // ---- B6: redelivery after a failed ack (E-CF03/E-CE09): the failed
  //      send leaves EXPLICIT uncertainty; the offset does NOT advance; the
  //      redelivery is a dedup HIT — NO second conversational turn, NO
  //      blind resend. ----
  const offsetBeforeB6 = adapter.offset;
  transport.failNextSend("controlled send outage");
  transport.enqueue({
    updateId: 7011, messageId: 9011, text: STATUS_TEXT,
    chat: { id: CONVERSATION, type: "private" },
    externalSenderRef: "ext-" + PRINCIPAL,
  });
  await assert.rejects(
    () => adapter.pollOnce(),
    /NO blind replay|governed ingress did NOT accept/,
    "B6: the failed delivery is an EXPLICIT uncertainty — the update is NOT acked",
  );
  assert.equal(adapter.offset, offsetBeforeB6, "B6: the durable offset did NOT advance (the ack NEVER precedes durability)");
  // the FIRST attempt ran its conversational turn BEFORE the failed delivery
  // (the turn precedes the deliver step in the seam order).
  assert.equal(provider.requests.length, 2, "B6: the first attempt issued its conversational turn (the turn precedes the failed delivery)");
  const turnB6 = provider.requests.find((r) => r.body.includes(STATUS_TEXT));
  assert.ok(turnB6, "B6: the first attempt's conversational turn carried the telegram-derived text through the REAL runtime");
  assert.ok(!turnB6.body.includes("[governed mission"), "B6: NO automatic-delegation marker (reception NEVER auto-delegates — E-N03)");
  const dedupKey7011 = "telegram:" + INSTANCE + ":7011";
  const event7011List = gw.presence.eventLog.list().filter((ev) => ev.dedupKey === dedupKey7011);
  assert.equal(event7011List.length, 1, "B6: the event exists EXACTLY ONCE (the persistence happened before the failed delivery)");
  const eventId6 = event7011List[0].eventId;
  const sendsBeforeRepoll = transport.sends().length;
  // The redelivery (the update is RETAINED by the transport until the
  // offset advances past it — the official server-side discipline).
  const pollB6r = await adapter.pollOnce();
  assert.equal(pollB6r.duplicates, 1, "B6: the redelivery is a dedup HIT (NO second conversational turn)");
  assert.equal(pollB6r.processed, 1);
  assert.equal(provider.requests.length, 2, "B6: the redelivery added NO second conversational turn (the dedup HIT short-circuits BEFORE the governed turn)");
  assert.equal(transport.sends().length, sendsBeforeRepoll, "B6: NO blind resend (the redelivery never reaches the outbound)");
  const probe6 = new InboundLifecycle({ enabled: true, eventLog: gw.presence.eventLog, stateDir: join(dir, "channel-claims") });
  assert.equal(probe6.claims.deliveryFor(eventId6), null, "B6: NO delivery observation for the redelivered event (the uncertainty is KEPT, never smoothed)");
  // The durable ledger record for 7011 stays delivery_uncertain (the
  // failed send's explicit uncertainty — a resend would have dispatched it).
  const ledgerRawB6 = JSON.parse(readFileSync(ledgerFile, "utf-8")) as { records: Array<Record<string, unknown>> };
  const recB6 = ledgerRawB6.records.find((r) => r.correlationId === eventId6);
  assert.ok(recB6, "B6: the 7011 reply reservation is DURABLE in the ledger file");
  assert.equal(recB6.state, "delivery_uncertain", "B6: the failed send leaves EXPLICIT uncertainty (NO blind resend — E-CE09)");

  // ---- the turn accounting: EXACTLY TWO conversational turns for the whole
  //      run (the main inbound + B6's FIRST attempt; the B6 redelivery adds
  //      NONE — the impostor 7009 is REFUSED: NO turn) and ZERO automatic
  //      missions. A bypass would mint an extra inference / mission — THIS
  //      IS THE DETECTOR. ----
  assert.equal(provider.requests.length, 2, "EXACTLY two conversational turns for the whole run — NO extra inference (the bypass detector)");
  const missionsAfterBypass = ordis.listMissions(PRINCIPAL);
  assert.ok(missionsAfterBypass.ok && missionsAfterBypass.value.length === 0, "ZERO automatic missions after the whole bypass hunt (reception NEVER auto-delegates — E-N03)");
  assert.ok(provider.requests.every((r) => !r.body.includes("[governed mission")), "NO recorded payload carries an automatic-delegation marker (E-N03)");
  assert.equal(gw.presence.eventLog.list().filter((ev) => ev.dedupKey === dedupKey7011).length, 1, "the 7011 event is still EXACTLY ONE after the redelivery");

  // ==========================================================================
  // RESTART DURABILITY: the REAL Gateway stop (the E-W06 drain hook: stop
  // polling -> drain -> verify quiescence -> release ownership) + the
  // reconstruction over the SAME dataDir.
  // ==========================================================================

  const offsetFinal = adapter.offset;
  assert.equal(offsetFinal, 7012, "the durable offset advanced to 7012 (updates 7001..7011 acked — the refusals ack too: the poison-message defence)");
  await gw.stop(); // the E-W06 drain hook runs: adapter.stop + quiesce BEFORE the ownership release.
  gw = null;

  // ---- the reconstruction over the SAME dataDir (the REAL restart). ----
  const transport2 = new ControlledTelegramTransport({ transportId: "e-w07-controlled-telegram-transport-restart" });
  gw2 = await startGateway(dir, PORT_MAIN, transport2);
  // (i) the VERIFIED binding SURVIVES.
  const b2 = gw2.ordis.channelBindings.requireVerified(key.canonical);
  assert.ok(b2 && b2.state === "verified" && b2.principalId === PRINCIPAL, "the verified binding SURVIVES the restart (the frozen store is durable)");
  // (ii) the inbound event SURVIVES (the EXISTING event log).
  assert.ok(
    gw2.presence.eventLog.list().some((ev) => ev.dedupKey === dedupKey7001 && ev.eventId === eventId1),
    "the inbound event SURVIVES the restart",
  );
  // (iii) the claim ladder + the delivery observation SURVIVE (the SAME
  //      durable claim store).
  const probeR = new InboundLifecycle({ enabled: true, eventLog: gw2.presence.eventLog, stateDir: join(dir, "channel-claims") });
  const claimR = probeR.claims.claimFor(eventId1);
  assert.ok(claimR && claimR.claimState === "response_persisted", "the claim ladder SURVIVES the restart");
  const obsR = probeR.claims.deliveryFor(eventId1);
  assert.ok(obsR && obsR.deliveryId === obs1.deliveryId && obsR.observed === "in_flight", "the delivery observation SURVIVES the restart");
  // (iv) the offset SURVIVES (the durable ack discipline).
  assert.equal(gw2.telegramAdapter.offset, offsetFinal, "the durable offset SURVIVES the restart");
  // (v) the ADMISSION-FREE path SURVIVES: the principal-context binding is
  //     DURABLE (the SAME governed core-context session re-resolves
  //     host-side — CF-D02) + the session + its entries SURVIVE + ZERO
  //     automatic missions persist (the ingress NEVER auto-invokes the
  //     D-001 machinery — E-N03).
  const ctxR = gw2.ordis.ensurePrincipalContext(PRINCIPAL);
  assert.equal(ctxR.ok, true, "the host-side principal-session resolution SURVIVES the restart");
  assert.ok(ctxR.ok && ctxR.value.coreContextSessionId === coreSessionId, "the SAME governed core-context session re-resolves (the durable principal-context binding store — CF-D02)");
  const sessR = gw2.sessions.get(coreSessionId);
  assert.ok(
    sessR && sessR.kind === "core" && sessR.entries.some((e) => JSON.stringify(e.data).includes(TASK_TEXT)),
    "the core-context session + its entries SURVIVE the restart (durable — the turn is NOT lost)",
  );
  const missionsR = gw2.ordis.listMissions(PRINCIPAL);
  assert.ok(missionsR.ok && missionsR.value.length === 0, "ZERO automatic missions SURVIVE the restart (the admission-free path — E-N03)");
  // (vi) the acked update is NEVER redelivered (the offset discipline —
  //      E-CF03: the ack precedes any redelivery window).
  transport2.enqueue({
    updateId: 7001, messageId: 9001, text: TASK_TEXT,
    chat: { id: CONVERSATION, type: "private" },
    externalSenderRef: "ext-" + PRINCIPAL,
  });
  const pollR = await gw2.telegramAdapter.pollOnce();
  assert.equal(pollR.fetched, 0, "the acked update is NEVER redelivered (the durable offset)");
});

// ============================================================================
// development_only_opt_in REQUIRED: the opt-in gate REFUSES composition.
// ============================================================================

test("E-W07 opt-in gate: developmentOnly !== true => the composition REFUSES (no implicit activation; production_cutover: BLOCKED)", async () => {
  const dir = tmpDir("off");
  const gw = new Gateway({
    port: PORT_OFF,
    host: "127.0.0.1",
    plugins: [],
    tls: "off",
    overlay: "off",
    token: "witness-token",
    telegram: { developmentOnly: false, botToken: TOKEN },
  }, dir);
  try {
    await gw.start();
    assert.equal(gw.telegramAdapter, null, "developmentOnly:false => NOTHING is composed (fail closed; a declared contract confers NO privileges)");
  } finally {
    try { await gw.stop(); } catch { /* noop */ }
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// legacy_default PRESERVE: NO telegram config => NOTHING is composed; the
// legacy path is bit-identical (the getter returns null; the committed
// composition never runs).
// ============================================================================

test("E-W07 legacy_default PRESERVE: NO telegram config => NOTHING is composed (the legacy path is bit-identical)", async () => {
  const dir = tmpDir("legacy");
  const gw = new Gateway({
    port: PORT_LEGACY,
    host: "127.0.0.1",
    plugins: [],
    tls: "off",
    overlay: "off",
    token: "witness-token",
  }, dir);
  try {
    await gw.start();
    assert.equal(gw.telegramAdapter, null, "NO telegram config => NOTHING is composed (legacy bit-identical)");
  } finally {
    try { await gw.stop(); } catch { /* noop */ }
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// E-RC06 — PHASE 2 OF THE CENTRAL WITNESS (E-INT-W1 COMPLETION): the
// CONTROLLED PROVIDER EMITS A REAL ords_delegate TOOL CALL ACTUALLY EXECUTED
// THROUGH THE REAL ChatRuntime — THE RUNTIME (NOT THE TEST) PRODUCES the
// mission, the supervisability and the terminal notification. The EXISTING
// phases of this file (the conversational witness) and the E-INT-W1
// component witness are PRESERVED — this is an ADDITIVE second phase.
//
// THE EVIDENCE ITEMS (the frozen verdict E-RC06) — ALL covered here:
//   - REAL Gateway + REAL ChatRuntime + REAL Telegram ingress: the rig
//     reused from this file (the boot + operational reconstruction);
//   - conversazione senza delega automatica + risposta effettiva del modello
//     su Telegram: direction (i) — the ordinary turn carries the ACTUAL
//     provider answer over the REAL transport (the PROVIDER_ANSWER pattern
//     of the existing witness above — NEVER a constant placeholder);
//   - pairing attraverso ingresso autenticato operativo: the E-RC02
//     OPERATIONAL flow (channel.pairing.issue — PRESERVED; the binding is
//     materialised ONLY through the INBOUND redemption — an ACTUAL
//     authenticated Telegram message carrying the code; the redeem RPC
//     REFUSES to materialise — E-BC01-R — NOT a test-built provisioning);
//   - delega decisa dal Main Brain: the provider double emits the REAL
//     ords_delegate tool_call; ChatRuntime EXECUTES it through the delegate
//     seam -> OrdisIntegration.delegate -> the REAL governed admission. The
//     mission reference comes from the RUNTIME tool execution (the tool
//     RESULT fed back into the conversation + the durable admission record)
//     — NEVER from a test hook;
//   - supervisione della stessa missione attraverso WebUI: the
//     authenticated supervision RPCs (ordis.status / ordis.getreference /
//     ordis.supervise) read the SAME runtime-produced mission;
//   - notifica terminale generata dal journal: the D-001 subscription
//     lifecycle (#notifyOutcomeFromLifecycle ->
//     notifyMissionOutcomeViaChannel -> the E-RC05 shared gate) produces it
//     — the trigger is re-derived from the authoritative journal fold (the
//     delivery sourceEventId is journal-derived); the TEST NEVER invokes the
//     notification;
//   - nuova conversazione dopo restart: the durable destination registry
//     CONTINUES + a NEW conversation (paired through the operational RPC
//     flow on the RECONSTRUCTED gateway) completes a governed turn;
//   - secondo principal rifiutato sulla missione reale: the second principal
//     is REFUSED on the runtime-produced mission (the scoped surfaces fail
//     closed).
//
// LOUD DISCLOSURE — the SAME exactly-two doubles as the existing central
// witness: (1) the controlled provider HTTP double (scripted main-session
// answers + the gated minion branch — the ONLY model fake);
// (2) ControlledTelegramTransport. NOT real-platform / NOT real-provider
// validation; production_cutover: BLOCKED; development_only_opt_in
// REQUIRED. synthetic_success_evidence: FORBIDDEN — the mission outcome is
// whatever the REAL durable kernel records (the evidence-derived outcome +
// the journal refs are asserted). NO conditional skips. Every wait is
// BOUNDED (the file never hangs).
// ============================================================================

const PORT_RC06 = 19774;
const CONV_RC06 = "chat-rc06-1";
const CONV_RC06_B = "chat-rc06-2";
const ORDINARY_TEXT = "ordinary conversational message (e-rc06 phase 2)";
const DELEGATE_TEXT = "please delegate the journal digest work (e-rc06 phase 2)";
const RESTART_TEXT = "new conversation after the restart (e-rc06 phase 2)";
const DELEGATE_TASK = "digest the ingestion journal and report (e-rc06 delegated task)";
const NORMAL_REPLY = "e-rc06 ordinary answer (the ACTUAL model reply — controlled provider double)";
const DELEGATION_REPLY = "e-rc06 delegation answer (the ACTUAL model reply AFTER the runtime delegation)";
const MINION_ANSWER = "e-rc06 minion completed the delegated task";
const POST_RESTART_REPLY = "e-rc06 post-restart answer (the ACTUAL model reply on the NEW conversation)";
const ORDS_TOOL_NAMES_RC06 = ["ordis_status", "ordis_list", "ordis_getreference", "ordis_supervise", "ordis_delegate"];

// ============================================================================
// DOUBLE 1 (disclosed) for phase 2: the controlled provider HTTP transport —
// the SAME pattern the existing central witness uses, EXTENDED with the
// scripted main-session responses (SSE tool_calls / content) + the gated
// MINION branch (a request carrying the "[governed mission " marker — the
// EXACT task-message prefix the REAL presence-gateway launch seam emits — is
// held on the witness gate so the delegated mission stays IN-FLIGHT until
// the supervision subscription is registered; the terminal notification can
// then ONLY be produced by the RUNTIME lifecycle).
// ============================================================================

function controlledDelegationProviderHttp(opts: {
  script: Array<{ content?: string; tool_calls?: Array<{ name: string; args: Record<string, unknown> }> }>;
  gateMinion?: Promise<void>;
  minionAnswer: string;
}): Promise<{ url: string; close: () => void; requests: Array<{ body: string; stream: boolean; isMinion: boolean }> }> {
  const script = [...opts.script];
  const requests: Array<{ body: string; stream: boolean; isMinion: boolean }> = [];
  return new Promise((resolve) => {
    const srv = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => { body += String(chunk); });
      req.on("end", async () => {
        const method = req.method ?? "GET";
        const urlPath = (req.url ?? "/").replace(/\?.*$/, "");
        // Provider model listing (the REAL chat stack resolves the context
        // limit against it — disclosed controlled-transport endpoint).
        if (method === "GET" && /\/v1\/models\/?$/.test(urlPath)) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ data: [{ id: "e-w07model", max_model_len: 32768 }] }));
          return;
        }
        // Provider tokenizer (the REAL final-payload validation rides it).
        if (/\/tokenize\/?$/.test(urlPath)) {
          const count = Math.max(1, Math.ceil(body.length / 4));
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ count }));
          return;
        }
        // Inference: POST /v1/chat/completions. The MINION branch is GATED
        // (the delegated mission stays in flight); every other request is a
        // MAIN-session plan turn answered from the scripted queue (the REAL
        // ChatRuntime OI loop interprets them — ONE action per decision).
        const isMinion = body.includes("[governed mission ");
        const stream = /"stream"\s*:\s*true/.test(body);
        requests.push({ body, stream, isMinion });
        if (isMinion && opts.gateMinion) await opts.gateMinion;
        const resp = isMinion
          ? { content: opts.minionAnswer }
          : (script.length > 0 ? script.shift()! : { content: "controlled-answer" });
        const message: Record<string, unknown> = { role: "assistant", content: resp.content ?? "" };
        const toolCalls = resp.tool_calls ?? [];
        try {
          if (!stream) {
            if (toolCalls.length > 0) {
              message.tool_calls = toolCalls.map((tc, i) => ({
                id: "call_" + i, type: "function",
                function: { name: tc.name, arguments: JSON.stringify(tc.args) },
              }));
            }
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ choices: [{ message, finish_reason: "stop" }] }));
            return;
          }
          res.writeHead(200, { "content-type": "text/event-stream" });
          const send = (o: string) => { res.write("data: " + o + "\n\n"); };
          if (toolCalls.length > 0) {
            send(JSON.stringify({
              choices: [{
                delta: {
                  tool_calls: toolCalls.map((tc, i) => ({
                    index: i,
                    id: "call_" + i,
                    type: "function",
                    function: { name: tc.name, arguments: JSON.stringify(tc.args) },
                  })),
                },
              }],
            }));
          } else {
            send(JSON.stringify({ choices: [{ delta: { content: resp.content ?? "" } }] }));
          }
          send(JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }));
          res.write("data: [DONE]\n\n");
          res.end();
        } catch { /* the client may be gone — never throw in the responder */ }
      });
    });
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const url = "http://127.0.0.1:" + (typeof addr === "object" && addr ? addr.port : 0) + "/v1";
      resolve({ url, close: () => { try { srv.close(); } catch { /* noop */ } }, requests });
    });
  });
}

test("E-RC06 PHASE 2 (E-INT-W1 completion): the CONTROLLED PROVIDER emits a REAL ords_delegate tool call EXECUTED THROUGH the REAL ChatRuntime -> the RUNTIME (not the test) produces the mission; BOTH-DIRECTION distinction (ordinary conversation => NO mission; the Main Brain delegation decision => the mission ACTUALLY starts); WebUI supervision of the SAME mission; the journal-derived terminal notification through the shared gate; operational pairing; restart + NEW conversation; second-principal refusal", async (t) => {
  const dir = tmpDir("rc06-phase2");
  // The minion branch is GATED: the delegated mission stays IN-FLIGHT until
  // the witness registers the supervision subscription — the terminal
  // notification can then ONLY be produced by the RUNTIME lifecycle.
  let releaseMinion: () => void = () => {};
  const minionGate = new Promise<void>((res) => { releaseMinion = res; });
  const provider = await controlledDelegationProviderHttp({
    script: [
      // (i) the ORDINARY turn: a plain answer — NO tool call (the Main Brain
      //     decides NO delegation for an ordinary conversation).
      { content: NORMAL_REPLY },
      // (ii) the Main Brain DELEGATION DECISION: the provider emits the REAL
      //     ords_delegate tool_call (the model proposes the TASK ONLY — the
      //     runtime derives principal/binding/objective/ceiling/deadline).
      { tool_calls: [{ name: "ordis_delegate", args: { task: DELEGATE_TASK, idempotencyHint: "rc06-h1" } }] },
      // (ii) the final answer AFTER the runtime tool execution.
      { content: DELEGATION_REPLY },
      // the post-restart NEW-conversation turn.
      { content: POST_RESTART_REPLY },
    ],
    gateMinion: minionGate,
    minionAnswer: MINION_ANSWER,
  });
  let gwBoot: Gateway | null = null;
  let gw: Gateway | null = null;
  let gw2: Gateway | null = null;
  t.after(async () => {
    releaseMinion(); // never leave the gate unresolved (avoid a dangling promise)
    await new Promise((r) => setTimeout(r, 300)); // let the gated launch settle
    provider.close();
    try { if (gwBoot) await gwBoot.stop(); } catch { /* noop */ }
    try { if (gw) await gw.stop(); } catch { /* noop */ }
    try { if (gw2) await gw2.stop(); } catch { /* noop */ }
    rmSync(dir, { recursive: true, force: true });
  });

  // ---- boot: the REAL identity bootstrap (fresh install) + the REAL restart
  //      recovery (the documented F-1 procedure), then the operational
  //      runtime (reconstructed over the SAME dataDir). ----
  seedGatewayFiles(dir, provider.url);
  const transportBoot = new ControlledTelegramTransport({ transportId: "e-rc06-controlled-boot" });
  gwBoot = await startGateway(dir, PORT_RC06, transportBoot);
  const bootRes = await rpc(PORT_RC06, "ordis.bootstrap");
  assert.equal(bootRes.ok, true, "the REAL authenticated bootstrap RPC succeeds");
  assert.equal((bootRes.result as { ok?: boolean } | undefined)?.ok, true, "the bootstrap created the assistant identity");
  await gwBoot.stop();
  gwBoot = null;
  const transport = new ControlledTelegramTransport({ transportId: "e-rc06-controlled-main" });
  gw = await startGateway(dir, PORT_RC06, transport);
  const ordis = gw.ordis;
  assert.ok(ordis, "the REAL OrdisIntegration is constructed (the D-001 opt-in)");
  const adapter = gw.telegramAdapter;
  assert.ok(adapter, "the telegram channel IS composed (developmentOnly opt-in + the governed plane)");

  // ---- (E-RC02 evidence) the OPERATIONAL AUTHENTICATED PAIRING through the
  //      REAL RPC surface (NOT a test-built provisioning): issue
  //      (PRESERVED) + the INBOUND redemption (the UNIQUE operational
  //      mode — E-BC01-R: an ACTUAL authenticated Telegram message
  //      carrying the code; the transport-derived sender + conversation
  //      = the possession proof; the redeem RPC REFUSES to materialise)
  //      materialise the VERIFIED binding in the Gateway's OWN binding
  //      store + register the conversation in the RUNTIME destination
  //      registry (durable — it CONTINUES after a restart). ----
  const issueRes = await rpc(PORT_RC06, "channel.pairing.issue", { conversationId: CONV_RC06 });
  assert.equal(issueRes.ok, true, "the pairing issue RPC succeeds through the REAL authenticated surface");
  const issued = issueRes.result as { pairingId?: string; boundPrincipalId?: string };
  assert.equal(issued.boundPrincipalId, PRINCIPAL, "the pairing is bound to the AUTHENTICATED host principal (the REAL auth context — NEVER a caller string)");
  // The INBOUND redemption: the code message through the transport
  // double (the transport-derived sender + conversation — the
  // possession proof). The code message NEVER traverses the governed
  // conversational seam. (updateId 8099 stays BELOW the frozen
  // traversal ids 8101/8103 — the exclusive-offset discipline.)
  transport.enqueue({ updateId: 8099, messageId: 9099, text: issued.pairingId as string, chat: { id: CONV_RC06, type: "private" }, externalSenderRef: CONV_RC06 });
  const pollCode = await adapter.pollOnce();
  assert.equal(pollCode.processed, 1, "the code message is consumed by the INBOUND redemption");
  const keyRc06 = deriveBindingKey("telegram", INSTANCE, CONV_RC06);
  const durableBinding = ordis.channelBindings.requireVerified(keyRc06.canonical);
  assert.ok(durableBinding && durableBinding.state === "verified" && durableBinding.principalId === PRINCIPAL, "the OPERATIONAL pairing materialises the VERIFIED binding in the Gateway's OWN store (transport-proven)");
  assert.ok(adapter.resolveDestination(CONV_RC06), "the conversation IS in the RUNTIME destination registry (the ONLY legal destination source, E-CE10)");
  const registryRaw0 = JSON.parse(readFileSync(join(dir, "telegram-conversations.json"), "utf8")) as { conversations: Array<Record<string, unknown>> };
  assert.ok(registryRaw0.conversations.some((c) => c.conversationId === CONV_RC06), "the destination registry is DURABLE (the file carries the paired conversation)");

  // ---- the baseline: ZERO inference + ZERO missions BEFORE any inbound. ----
  assert.equal(provider.requests.length, 0, "NO provider inference occurred before any inbound (the baseline)");
  const missions0 = ordis.listMissions(PRINCIPAL);
  assert.ok(missions0.ok && missions0.value.length === 0, "ZERO missions at the baseline");

  // ==========================================================================
  // DIRECTION (i) — ORDINARY CONVERSATION => NO mission. The ordis tools ARE
  // OFFERED (the D-001 opt-in resolves the gated supervision surface): the
  // distinction is the MODEL'S DECISION, NEVER the absence of the tools.
  // ==========================================================================
  transport.enqueue({
    updateId: 8101, messageId: 9101, text: ORDINARY_TEXT,
    chat: { id: CONV_RC06, type: "private" },
    externalSenderRef: CONV_RC06,
  });
  const poll1 = await adapter.pollOnce();
  assert.deepEqual(
    { fetched: poll1.fetched, processed: poll1.processed, duplicates: poll1.duplicates, refused: poll1.refused },
    { fetched: 1, processed: 1, duplicates: 0, refused: 0 },
    "the ordinary update traverses the composed path",
  );
  const mainRc06 = () => provider.requests.filter((r) => !r.isMinion);
  assert.equal(mainRc06().length, 1, "the ordinary turn issued EXACTLY ONE plan inference");
  const turnOrdinary = mainRc06()[0];
  assert.ok(turnOrdinary.body.includes(ORDINARY_TEXT), "the telegram-derived text reached the provider through the conversational turn");
  const offeredOrdinary = new Set((((JSON.parse(turnOrdinary.body) as { tools?: Array<{ function?: { name?: string } }> }).tools ?? []).map((td) => td.function?.name ?? "")));
  for (const name of ORDS_TOOL_NAMES_RC06) {
    assert.ok(offeredOrdinary.has(name), "the ordis tools ARE OFFERED on the ordinary turn (the gated resolver resolved — opt-in ON): " + name);
  }
  const missions1 = ordis.listMissions(PRINCIPAL);
  assert.ok(missions1.ok && missions1.value.length === 0, "DIRECTION (i): the ORDINARY conversation produced NO mission (reception + a plain answer NEVER auto-delegate — E-N03)");
  const sends1 = transport.sends();
  assert.equal(sends1.length, 1, "EXACTLY ONE transport send (the ordinary reply)");
  assert.equal(sends1[0].destination, CONV_RC06, "the reply targets the RUNTIME-resolved conversation");
  assert.equal(sends1[0].text, NORMAL_REPLY, "the ACTUAL model reply traversed the REAL transport (the PROVIDER_ANSWER pattern — NOT a constant placeholder)");

  // ==========================================================================
  // DIRECTION (ii) — DELEGATION: the Main Brain decides; the provider emits
  // the REAL ords_delegate tool_call; ChatRuntime EXECUTES it through the
  // delegate seam -> OrdisIntegration.delegate -> the REAL governed
  // admission. THE RUNTIME PRODUCES THE MISSION (NOT the test).
  // ==========================================================================
  transport.enqueue({
    updateId: 8103, messageId: 9103, text: DELEGATE_TEXT,
    chat: { id: CONV_RC06, type: "private" },
    externalSenderRef: CONV_RC06,
  });
  const poll2 = await adapter.pollOnce();
  assert.equal(poll2.processed, 1, "the delegation update traverses the composed path");
  // (1) the turn consumed EXACTLY TWO plan inferences (the tool-call decision
  //     + the final answer AFTER the tool execution).
  assert.equal(mainRc06().length, 3, "the delegation turn consumed EXACTLY TWO plan inferences after the ordinary turn's ONE (the tool call + the final answer)");
  // (2) the RUNTIME produced the mission: EXACTLY ONE admission exists, born
  //     from the TOOL execution (the host-derived principal — NEVER the
  //     model).
  const missions2 = ordis.listMissions(PRINCIPAL);
  assert.ok(missions2.ok && missions2.value.length === 1, "DIRECTION (ii): the delegation decision ACTUALLY STARTED exactly ONE mission: " + JSON.stringify(missions2).slice(0, 300));
  const view = missions2.value[0];
  const missionId = view.missionId;
  const admissionId = view.admissionId;
  assert.ok(missionId && admissionId, "the runtime returns the mission + admission identities (runtime-derived)");
  assert.equal(view.ownerPrincipalId, PRINCIPAL, "the mission is owned by the HOST-DERIVED principal (the runtime forwarded the host principal — NEVER a model-supplied one)");
  // (3) the mission reference came from the RUNTIME tool execution: the tool
  //     RESULT (the durable reference) was fed back into the conversation —
  //     the ACTUAL wire payload carries it (the runtime path — NOT a hook).
  assert.ok(mainRc06()[2].body.includes(missionId), "the RUNTIME-produced mission reference reached the model through the tool RESULT (the runtime path — NOT a test hook)");
  // (4) the REAL S-B admission record (the durable governed admission).
  const admRec = ordis.admissionRecordFor(missionId);
  assert.ok(admRec, "the DelegationAdmission record exists for the runtime-produced mission");
  assert.equal(String((admRec as { principalId?: unknown } | null)?.principalId), PRINCIPAL, "the admission is bound to the host-derived principal");
  // (5) the mission is IN-FLIGHT: the minion inference actually reached the
  //     provider (bounded wait — the launch is async) and is gated.
  await boundedWait(() => (provider.requests.some((r) => r.isMinion) ? { ok: true } : null), () => true, 15000, "the mission's minion inference reaches the provider (the launch actually runs)");
  const stInflight = ordis.getStatus(missionId, PRINCIPAL);
  assert.ok(stInflight.ok, "the scoped status read of the runtime-produced mission succeeds");
  const stInflightView = stInflight.ok ? stInflight.value : null;
  assert.ok(stInflightView && ["ACCEPTED_NOT_STARTED", "LAUNCH_CLAIMED", "MISSION_OPENED"].includes(stInflightView.state), "the mission is IN-FLIGHT (the minion is gated): " + String(stInflightView?.state));
  // (6) the ACTUAL model reply AFTER the delegation traversed the transport.
  const sends2 = transport.sends();
  assert.equal(sends2.length, 2, "the delegation turn added EXACTLY ONE transport send (the post-delegation reply)");
  assert.equal(sends2[1].text, DELEGATION_REPLY, "the ACTUAL model reply AFTER the tool execution traversed the REAL transport (NOT a constant)");

  // ==========================================================================
  // WebUI (the reference channel) SUPERVISION of the SAME mission + the
  // subscription (the host supervision intent) + the SECOND-PRINCIPAL
  // refusal on the REAL mission.
  // ==========================================================================
  const stRpc = await rpc(PORT_RC06, "ordis.status", { handle: missionId });
  const stRpcRes = stRpc.result as { ok?: boolean; value?: { missionId?: string; state?: string } } | undefined;
  assert.equal(stRpc.ok, true, "the authenticated supervision RPC succeeds (the WebUI reference surface)");
  assert.equal(stRpcRes?.ok, true, "the scoped status read returns the SAME mission");
  assert.equal(stRpcRes?.value?.missionId, missionId, "the WebUI surface sees the SAME runtime-produced mission");
  const refRpc = await rpc(PORT_RC06, "ordis.getreference", { handle: missionId });
  const refRes = refRpc.result as { ok?: boolean; value?: { missionId?: string; admissionId?: string } } | undefined;
  assert.equal(refRes?.ok, true, "the durable MissionReference fetch succeeds");
  assert.equal(refRes?.value?.missionId, missionId, "the reference surface returns the SAME runtime-produced identity");
  const supRpc = await rpc(PORT_RC06, "ordis.supervise", { kind: "mission", id: missionId });
  const supRes = supRpc.result as { ok?: boolean } | undefined;
  assert.equal(supRes?.ok, true, "the authoritative scoped supervision read verifies the SAME mission");
  // supervision started NO second mission:
  const missions3 = ordis.listMissions(PRINCIPAL);
  assert.ok(missions3.ok && missions3.value.length === 1, "the WebUI supervision did NOT start a second mission");
  // the subscription (the host supervision intent — registered while the
  // mission is IN-FLIGHT, so the terminal notification can ONLY be produced
  // by the RUNTIME lifecycle). The subscription carries the EXPLICIT
  // telegram destination (E-BC02-R: the creation-time auto-binding is
  // REMOVED — the explicit authorization is the ONLY channel-destination
  // source; CONV_RC06 is paired + registered, so the destination is
  // host-verifiable):
  const sub = ordis.subscribeToMission({ principalId: PRINCIPAL, scope: { missionId }, triggerStates: ["outcome_recorded"], destination: "telegram:" + INSTANCE + ":" + CONV_RC06 });
  assert.equal(sub.state, "active", "the subscription is created ACTIVE (before the mission settles)");
  // SECOND principal REFUSED on the REAL mission:
  const stSecond = ordis.getStatus(missionId, "p-second-rc06");
  assert.equal(stSecond.ok, false, "the SECOND principal is REFUSED on the runtime-produced mission");
  if (!stSecond.ok) {
    assert.ok(["d001_scope", "d001_not_found"].includes(String(stSecond.code)), "the refusal is a scope/not-found refusal: " + stSecond.code);
  }
  const supSecond = ordis.supervise({ kind: "mission", id: missionId }, "p-second-rc06");
  assert.equal(supSecond.ok, false, "the second principal's scoped supervision of the REAL mission REFUSES (ownership fails closed)");

  // ==========================================================================
  // THE TERMINAL NOTIFICATION: journal-derived, RUNTIME-generated. The gate
  // release lets the mission complete -> the REAL journal records the
  // outcome -> the D-001 subscription lifecycle (#notifyOutcomeFromLifecycle
  // -> notifyMissionOutcomeViaChannel -> the E-RC05 shared gate) produces the
  // notification. THE TEST NEVER INVOKES the notification.
  // ==========================================================================
  releaseMinion();
  const subDelivered = await boundedWait(
    () => { const s = ordis.subscriptions.get(sub.subscriptionId); return s ? { state: String(s.state) } : null; },
    (s) => s.state === "delivered",
    30000,
    "the RUNTIME lifecycle delivers the terminal notification",
  );
  assert.equal(subDelivered.state, "delivered", "the subscription reached the TERMINAL delivered state (the RUNTIME lifecycle produced the notification — NOT the test)");
  const gatedSends = transport.sends().filter((s) => s.text.includes("[ordis notification]"));
  assert.equal(gatedSends.length, 1, "EXACTLY ONE gated transport send (the journal-derived terminal notification through the shared E-RC05 gate)");
  assert.equal(gatedSends[0].destination, CONV_RC06, "the gated delivery targets the RUNTIME-resolved conversation");
  // the mission is RESOLVED with the EVIDENCE-DERIVED outcome (the REAL
  // journal — synthetic_success_evidence FORBIDDEN):
  const stFinal = ordis.getStatus(missionId, PRINCIPAL);
  assert.ok(stFinal.ok, "the final scoped status read succeeds");
  const stFinalView = stFinal.ok ? stFinal.value : null;
  assert.ok(stFinalView && stFinalView.state === "RESOLVED", "the mission RESOLVES (the journal reaches the terminal state): " + String(stFinalView?.state));
  assert.ok(stFinalView?.outcome && stFinalView.outcome.evidenceRefs.includes("journal:" + missionId), "the outcome is DERIVED from the REAL journal evidence (the canonical journal:<missionId> ref)");
  // the delivery record: the journal-derived sourceEventId + the shared gate
  // + the SAME durable identity (NO second delivery identity):
  const deliveryRec = ordis.deliveries.listAll().find((d) => d.subscriptionId === sub.subscriptionId);
  assert.ok(deliveryRec, "the terminal notification delivery record exists (the SAME NotificationDeliveryStore identity)");
  assert.equal(deliveryRec?.sourceEventId, "journal-outcome:" + missionId + ":CLOSED", "the sourceEventId is JOURNAL-DERIVED (the authoritative fold observation — NOT caller-constructed)");
  assert.equal(deliveryRec?.destinationRef, "telegram:" + INSTANCE + ":" + CONV_RC06, "the destination is the subscription principal's HOST-RESOLVED authorized channel destination");
  assert.equal(deliveryRec?.state, "acknowledged", "the frozen lifecycle ran to completion (the transport-observed acknowledgement)");
  assert.equal(deliveryRec?.transportEvidence?.kind, "mission-channel-gate", "the acknowledgement evidence names the ACTUAL shared transport surface (the E-RC05 gate)");
  const deliveryIdRc06 = deliveryRec?.deliveryId ?? "";

  // ==========================================================================
  // RESTART: the durable registry CONTINUES + the mission/subscription/
  // delivery SURVIVE + a NEW conversation (paired through the operational
  // RPC flow on the RECONSTRUCTED gateway) completes a governed turn.
  // ==========================================================================
  await gw.stop();
  gw = null;
  const transport2 = new ControlledTelegramTransport({ transportId: "e-rc06-controlled-restart" });
  gw2 = await startGateway(dir, PORT_RC06, transport2);
  const ordis2 = gw2.ordis;
  const adapter2 = gw2.telegramAdapter;
  assert.ok(ordis2 && adapter2, "the gateway + the telegram channel are reconstructed over the SAME dataDir");
  // (i) the VERIFIED binding SURVIVES + the registry CONTINUES:
  const b2 = ordis2.channelBindings.requireVerified(keyRc06.canonical);
  assert.ok(b2 && b2.state === "verified" && b2.principalId === PRINCIPAL, "the verified binding SURVIVES the restart");
  const entry2 = adapter2.resolveDestination(CONV_RC06);
  assert.ok(entry2 && entry2.conversationId === CONV_RC06, "the conversation paired BEFORE the restart IS a legal destination AFTER it (the durable registry CONTINUES)");
  // (ii) the mission + the delivery + the subscription SURVIVE:
  const stR = ordis2.getStatus(missionId, PRINCIPAL);
  assert.ok(stR.ok && stR.value.state === "RESOLVED", "the runtime-produced mission SURVIVES the restart (RESOLVED)");
  const recR = ordis2.deliveries.get(deliveryIdRc06);
  assert.ok(recR && recR.state === "acknowledged", "the terminal notification delivery SURVIVES the restart (the SAME durable delivery identity — the acknowledged state is PRESERVED across the restart)");
  const subR = ordis2.subscriptions.get(sub.subscriptionId);
  assert.ok(subR && subR.state === "delivered", "the subscription SURVIVES the restart (terminal delivered — NEVER re-notifies)");
  // (iii) ZERO automatic missions survive: EXACTLY ONE (the runtime delegation).
  const missionsR = ordis2.listMissions(PRINCIPAL);
  assert.ok(missionsR.ok && missionsR.value.length === 1, "EXACTLY ONE mission SURVIVES the restart (the runtime delegation — NO automatic mission)");
  // (iv) a NEW conversation after the restart through the OPERATIONAL
  //      pairing flow (NOT an already-acked update): issue (PRESERVED)
  //      + the INBOUND redemption on the RECONSTRUCTED gateway
  //      (E-BC01-R — the UNIQUE operational mode). The code message
  //      (updateId 8105) is acked BEFORE the NEW-conversation update
  //      (the exclusive-offset discipline), which therefore rides
  //      updateId 8107.
  const issueB = await rpc(PORT_RC06, "channel.pairing.issue", { conversationId: CONV_RC06_B });
  assert.equal(issueB.ok, true, "the pairing issue succeeds on the RECONSTRUCTED gateway");
  const issuedB = issueB.result as { pairingId?: string };
  transport2.enqueue({
    updateId: 8105, messageId: 9105, text: issuedB.pairingId as string,
    chat: { id: CONV_RC06_B, type: "private" },
    externalSenderRef: CONV_RC06_B,
  });
  const pollB0 = await adapter2.pollOnce();
  assert.equal(pollB0.processed, 1, "the code message is consumed by the INBOUND redemption on the RECONSTRUCTED gateway");
  assert.ok(adapter2.resolveDestination(CONV_RC06_B), "the NEW conversation IS in the RUNTIME destination registry");
  transport2.enqueue({
    updateId: 8107, messageId: 9107, text: RESTART_TEXT,
    chat: { id: CONV_RC06_B, type: "private" },
    externalSenderRef: CONV_RC06_B,
  });
  const pollR = await adapter2.pollOnce();
  assert.equal(pollR.processed, 1, "the NEW conversation after the restart is processed through the governed ingress");
  const sendsR = transport2.sends();
  assert.equal(sendsR.length, 1, "EXACTLY ONE transport send on the post-restart transport (the new-conversation reply)");
  assert.equal(sendsR[0].destination, CONV_RC06_B, "the reply targets the NEW conversation");
  assert.equal(sendsR[0].text, POST_RESTART_REPLY, "the ACTUAL model reply on the NEW conversation traversed the REAL transport");
  // (v) the post-restart conversation started NO second mission:
  const missionsR2 = ordis2.listMissions(PRINCIPAL);
  assert.ok(missionsR2.ok && missionsR2.value.length === 1, "the post-restart conversation started NO second mission (still EXACTLY ONE)");
});
