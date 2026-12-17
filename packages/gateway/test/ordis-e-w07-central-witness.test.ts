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
//       -> OrdisIntegration.delegate -> governed admission -> the REAL
//          cognitive runtime (the LLM provider is replaced ONLY at the
//          provider HTTP boundary — the REAL ChatRuntime OI loop, the REAL
//          durable kernel, the REAL accounting machinery all traverse
//          UNCHANGED)
//       -> correlated reply outbound (runtime registry + verified binding +
//          per-kind correlation + durable ledger + transport)
//       -> kind-appropriate evidence OBSERVED (ChannelReplyEvidence —
//          observeDelivery accepts the union; correlationId == the inbound
//          event id; NO synthetic subscription/mission identity — E-CF04).
//
// THE EXACTLY-TWO DOUBLES (transport_doubles: AUTHORIZED_AND_DISCLOSED):
//   1. controlledProviderHttp — the LLM PROVIDER HTTP transport double: a
//      local HTTP server the REAL chat stack fetches (seeded through
//      settings.json; the SAME double discipline the existing central
//      witnesses use). It replaces ONLY the model's HTTP endpoint — the
//      REAL ChatRuntime and the REAL governed cognitive path are NEVER
//      substituted (chat_bridge_substitution: FORBIDDEN_AS_CENTRAL_WITNESS
//      — HONORED: there is NO chat bridge here; the composition's governed
//      turn rides OrdisIntegration.delegate into the REAL runtime).
//   2. ControlledTelegramTransport — the AUTHORIZED Telegram transport
//      double (telegram-transport.ts), injected through the ADDITIVE
//      development-only seam config.telegram.transportOverride. It replaces
//      ONLY the Telegram HTTP transport boundary — the REAL adapter, the
//      REAL shared seam, the REAL lifecycle, the REAL outbound ledger
//      traverse UNCHANGED.
//
// NOT real-platform validation / NOT real-provider validation: no real
// credentials exist in this environment; production_cutover: BLOCKED;
// development_only_opt_in REQUIRED; legacy_default PRESERVE (the
// transportOverride ABSENT path is the committed REAL
// TelegramHttpTransport({botToken}) — bit-identical).
//
// independent_validation + bypass_hunting REQUIRED — the witness reads the
// DURABLE artifacts (the event log, the claim store, the outbound ledger
// file, the admission records) and NEVER trusts a composition return value
// as proof. It hunts for ANY path that bypasses the governed ingress or
// the real runtime and proves each would be CAUGHT:
//   B1 unregistered conversation (NO verifiable origin) — refused, NO event,
//      NO inference;
//   B2 unverified binding (NO principal binding) — refused, NO event;
//   B3 group chat kind (E-N05) — refused, never defaulted to private;
//   B4 impostor sender ref (E-CF01/E-W03) — REFUSED at the adapter (the
//      sender-vs-binding identity comparison): NO event, NO inference —
//      the impostor NEVER reaches the runtime;
//   B5 unregistered outbound destination (E-CE10) — refused;
//   B6 redelivery after a failed ack (E-CF03/E-CE09) — dedup HIT: NO second
//      mission, NO second turn, NO blind resend, EXPLICIT uncertainty kept;
//   plus the turn accounting: EXACTLY two distinct governed missions for the
//   traversed updates (the impostor is REFUSED — NO mission) — a dedup
//   failure or a runtime bypass would mint a third / duplicate identity.
//
// TEST FILE ONLY — the ONLY production changes this witness depends on are
// the two ADDITIVE development-only seams the Lead authorized (the
// transportOverride config field + the read-only telegramAdapter getter;
// ABSENT/NULL => the committed legacy path is bit-identical).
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
import { PairingStore, deriveBindingKey } from "../src/ordis-pairing.ts";
import { InboundLifecycle } from "../src/ordis-inbound-lifecycle.ts";

// ============================================================================
// Constants (fabricated — NOT real credentials)
// ============================================================================

const TOKEN = "TEST-BOT-CREDENTIAL-e-w07"; // fabricated, NOT a real credential
const INSTANCE = "e-w07-instance";
// The host-configured OWNER principal. The pairing BINDS the external sender
// to this principal host-side; the governed delegate resolves the owner
// authorizations through the EXISTING admission machinery.
const PRINCIPAL = "admin";
const CONVERSATION = "chat-1";
const TASK_TEXT = "analyse the ingestion journal and report";
const IMPOSTOR_TEXT = "i am the owner";
const STATUS_TEXT = "status check";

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
// ACTUAL wire payloads the REAL chat stack emitted (the governed launch
// marker + the telegram-derived task text).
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
        // => the loop terminates with the final answer).
        const stream = /"stream"\s*:\s*true/.test(body);
        requests.push({ body, stream });
        const content = "controlled deterministic answer (e-w07 provider double)";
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

/** The distinct governed mission ids carried by the RECORDED provider wire
 *  payloads (the marker the REAL launch seam emits into the session). */
function missionMarkers(requests: Array<{ body: string }>): string[] {
  const ids: string[] = [];
  for (const r of requests) {
    const m = /\[governed mission ([^\]]+)\]/.exec(r.body);
    if (m && !ids.includes(m[1])) ids.push(m[1]);
  }
  return ids;
}

// ============================================================================
// THE CENTRAL WITNESS
// ============================================================================

test("E-W07 CENTRAL WITNESS: a telegram update traverses the REAL Gateway -> shared seam -> durable lifecycle -> REAL ChatRuntime -> correlated reply -> kind-appropriate evidence; bypass hunting + restart durability", async (t) => {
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
  //      single-use pairing, materialized in the Gateway's OWN binding store
  //      (cross-channel continuity E-02 — NO divergent store). ----
  const bindingStore = ordis.channelBindings;
  const pairing = new PairingStore({ stateDir: join(dir, "pairings"), bindingStore });
  const key = deriveBindingKey("telegram", INSTANCE, "ext-" + PRINCIPAL);
  const p = pairing.issue({ key, boundPrincipalId: PRINCIPAL, channelKind: "private", ttlMs: 60_000 });
  const binding = pairing.redeem(p.pairingId, { redeemedBy: "host-actor" });
  assert.equal(binding.state, "verified", "the pairing materialises a VERIFIED binding in the Gateway's OWN store");
  assert.equal(binding.principalId, PRINCIPAL, "the binding is bound to the authenticated principal");
  assert.equal(binding.channelId, key.canonical, "the binding channelId is the namespaced canonical key");
  assert.throws(() => pairing.redeem(p.pairingId, { redeemedBy: "host-actor" }), /consumed|already|redeem/i, "the pairing is SINGLE-USE");

  // ---- the HOST-SIDE conversation registration act (the runtime
  //      destination registry — the read-only adapter surface). ----
  const adapter = gw.telegramAdapter;
  assert.ok(adapter, "the telegram channel IS composed (developmentOnly opt-in + the governed plane)");
  adapter.registerConversation({ conversationId: CONVERSATION, channelId: binding.channelId, kind: "private" });

  // ---- the turn-accounting baseline: NO governed launch marker in ANY
  //      provider wire payload BEFORE any inbound (a runtime bypass would
  //      betray itself here — an unsolicited launch). ----
  assert.equal(missionMarkers(provider.requests).length, 0, "NO governed launch occurred before any inbound (the baseline)");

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

  // ---- (2) the REAL cognitive runtime traversed: the ACTUAL wire payload
  //      the REAL chat stack emitted carries the governed launch marker +
  //      the telegram-derived task text (NO chat bridge; the REAL OI loop
  //      issued the REAL provider inference). ----
  const launch1 = await boundedWait(
    () => provider.requests.find((r) => r.body.includes("[governed mission ") && r.body.includes(TASK_TEXT)) ?? null,
    () => true, 30_000,
    "the REAL ChatRuntime issued the governed launch inference carrying the telegram-derived task",
  );
  assert.ok(launch1.stream, "the REAL OI loop issued the launch as a STREAMING inference (the REAL provider path)");
  const mm1 = /\[governed mission ([^\]]+)\]/.exec(launch1.body);
  assert.ok(mm1, "the REAL launch seam emitted the governed mission marker into the ACTUAL wire payload");
  const missionId1 = mm1[1];

  // ---- (3) the EXCLUSIVE durable processing claim + the derived state. ----
  const probe = new InboundLifecycle({ enabled: true, eventLog: gw.presence.eventLog, stateDir: join(dir, "channel-claims") });
  const claim1 = probe.claims.claimFor(eventId1);
  assert.ok(claim1, "the EXCLUSIVE durable processing claim exists for the event");
  assert.equal(claim1.claimState, "response_persisted", "the claim ladder reached the response milestone (monotonic — durable before ack)");
  assert.equal(probe.lifecycleState(eventId1), "response_persisted", "the lifecycle state is DERIVED from the durable facts");

  // ---- (4) the correlated reply outbound: the transport recorded EXACTLY
  //      ONE send (the runtime registry + verified binding + per-kind
  //      correlation + ledger + transport). ----
  const sends1 = transport.sends();
  assert.equal(sends1.length, 1, "EXACTLY ONE transport send (the correlated reply)");
  assert.equal(sends1[0].destination, CONVERSATION, "the destination is the RUNTIME-registered conversation");
  assert.equal(sends1[0].text, "acknowledged", "the reply content traversed the REAL adapter outbound");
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

  // ---- (7) the governed admission: the REAL S-B admission machine reached
  //      the journal-derived terminal state (NO fabricated success) and the
  //      owner sees the SAME mission through the REAL scoped surface. ----
  const adm1 = await boundedWait(
    () => ordis.admissionRecordFor(missionId1),
    (a) => a.state === "RESOLVED", 30_000,
    "the governed admission reaches RESOLVED (the journal-derived outcome)",
  );
  assert.equal(adm1.principalId, PRINCIPAL, "the admission is bound to the VERIFIED binding's principal (the RUNTIME authority — never channel metadata)");
  assert.ok(Array.isArray(adm1.authorityCeiling), "the admission carries the derived authority ceiling");
  const st1 = ordis.getStatus(missionId1, PRINCIPAL);
  assert.equal(st1.ok, true, "the owner (the reference channel) sees the SAME mission through the REAL scoped surface");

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
  //      redelivery is a dedup HIT — NO second mission, NO second turn, NO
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
  const dedupKey7011 = "telegram:" + INSTANCE + ":7011";
  const event7011List = gw.presence.eventLog.list().filter((ev) => ev.dedupKey === dedupKey7011);
  assert.equal(event7011List.length, 1, "B6: the event exists EXACTLY ONCE (the persistence happened before the failed delivery)");
  const eventId6 = event7011List[0].eventId;
  const sendsBeforeRepoll = transport.sends().length;
  // The redelivery (the update is RETAINED by the transport until the
  // offset advances past it — the official server-side discipline).
  const pollB6r = await adapter.pollOnce();
  assert.equal(pollB6r.duplicates, 1, "B6: the redelivery is a dedup HIT (NO second mission, NO second turn)");
  assert.equal(pollB6r.processed, 1);
  assert.equal(transport.sends().length, sendsBeforeRepoll, "B6: NO blind resend (the redelivery never reaches the outbound)");
  const probe6 = new InboundLifecycle({ enabled: true, eventLog: gw.presence.eventLog, stateDir: join(dir, "channel-claims") });
  assert.equal(probe6.claims.deliveryFor(eventId6), null, "B6: NO delivery observation for the redelivered event (the uncertainty is KEPT, never smoothed)");
  // The durable ledger record for 7011 stays delivery_uncertain (the
  // failed send's explicit uncertainty — a resend would have dispatched it).
  const ledgerRawB6 = JSON.parse(readFileSync(ledgerFile, "utf-8")) as { records: Array<Record<string, unknown>> };
  const recB6 = ledgerRawB6.records.find((r) => r.correlationId === eventId6);
  assert.ok(recB6, "B6: the 7011 reply reservation is DURABLE in the ledger file");
  assert.equal(recB6.state, "delivery_uncertain", "B6: the failed send leaves EXPLICIT uncertainty (NO blind resend — E-CE09)");

  // ---- the turn accounting: EXACTLY TWO distinct governed missions for the
  //      traversed updates (7001 main / 7011 B6 — the impostor 7009 is
  //      REFUSED: NO mission). A dedup failure or a runtime bypass would
  //      mint a third / duplicate identity — THIS IS THE DETECTOR. ----
  const markers = await boundedWait(
    () => {
      const ids = missionMarkers(provider.requests);
      return ids.length >= 2 ? ids : null;
    },
    () => true, 30_000,
    "the two governed launches (7001 / 7011)",
  );
  assert.equal(markers.length, 2, "EXACTLY two distinct governed missions — NO third / duplicate identity (the bypass detector)");
  const launchB6 = provider.requests.find((r) => r.body.includes("[governed mission ") && r.body.includes(STATUS_TEXT));
  assert.ok(launchB6, "B6: the 7011 governed launch carried the task text through the REAL runtime");
  const mmB6 = /\[governed mission ([^\]]+)\]/.exec(launchB6.body);
  assert.ok(mmB6, "B6: the 7011 launch marker is present");
  assert.ok(markers.includes(mmB6[1]), "B6: the 7011 mission is one of the two distinct missions");
  assert.equal(gw.presence.eventLog.list().filter((ev) => ev.dedupKey === dedupKey7011).length, 1, "the 7011 event is still EXACTLY ONE after the redelivery");

  // ==========================================================================
  // RESTART DURABILITY: the REAL Gateway stop (the E-W06 drain hook: stop
  // polling -> drain -> verify quiescence -> release ownership) + the
  // reconstruction over the SAME dataDir.
  // ==========================================================================

  // let both governed missions settle BEFORE the stop.
  await boundedWait(
    () => {
      const states = [missionId1, mmB6[1]].map((id) => ordis.admissionRecordFor(id)?.state ?? "?");
      return states.every((s) => s === "RESOLVED") ? states : null;
    },
    () => true, 30_000,
    "both governed missions reach RESOLVED before the stop",
  );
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
  // (v) the mission identity SURVIVES (the durable admission).
  const admR = gw2.ordis.admissionRecordFor(missionId1);
  assert.ok(admR && admR.state === "RESOLVED", "the mission admission SURVIVES the restart (durable)");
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