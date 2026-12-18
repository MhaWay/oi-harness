// ordis-e-rc04-mission-channel.test.ts -- E-RC04 MISSION NOTIFICATION +
// OUTBOUND AUTHORITY (work item E-RC04).
//
// The mandate (E-RC04):
//   1. the ledger authoritativeSources for the supervision /
//      mission_notification / cancellation kinds are WIRED over the REAL
//      host sources (the subscription store, the authoritative journal
//      fold probe, the durable delegation admission + cancellation
//      records) — those kinds are OPERATIONAL (a bogus
//      subscription/event/request/outcome REFUSES at reserve), not merely
//      refused-for-lack-of-verification;
//   2. the MISSION lifecycle (durable mission -> journal outcome +
//      subscription -> mission notification) delivers its TERMINAL
//      notification to a TELEGRAM destination by REUSING the D-001
//      subscription lifecycle (evaluateTrigger -> deliveryGate ->
//      receiveEvent -> reserve -> pre-send gate -> gated transport ->
//      durable receipt -> transport-observed acknowledgement -> terminal
//      delivered) over the SHARED authorized outbound transport (the
//      E-RC05 dispatchThroughGate — the SAME gate the conversational
//      replies ride). The CONVERSATIONAL lifecycle (inbound event ->
//      ChatRuntime result -> conversational reply) is a DISTINCT
//      lifecycle; the lifecycle-generated conversational reply is NOT
//      equivalent to the terminal mission notification. NO second
//      delivery identity (the SAME NotificationDeliveryStore + the SAME
//      receipt/acknowledge provenance — D-W06/CF-D04);
//   3. the CURRENT authority is verified at EXECUTION time (after any
//      wait, BEFORE the delivery): the host-derived verifier + the
//      CURRENT verified binding (the E-RC05 gate's requireVerified);
//      principal equality ALONE does NOT authorize every destination of
//      that principal (the destination is the subscription's
//      HOST-RESOLVED authorized destination);
//   4. the two lifecycles are DISTINCT but share the authorized outbound
//      transport (Destination · Dispatch claim · Receipt · Recovery).
//
// PROVES (REAL units; the ONLY doubles are NAMED + disclosed):
//   A  component level (REAL Stores + REAL OrdisIntegration):
//      the per-kind verifiers derive from the REAL sources (the
//      subscription store; the journal fold probe; the delegation
//      records); a bogus subscription/event/request/cancellation REFUSES;
//   B  REAL Gateway (real start(): the committed telegram composition +
//      the REAL authenticated RPC + a REAL delegation through the REAL
//      journal): a bogus subscription/event REFUSES at the ledger; the
//      operational Telegram-destination subscription receives the
//      TERMINAL mission notification THROUGH THE GATE; the delivery
//      record + the receipt + the acknowledgement ride the SAME D-001
//      provenance; a delivered subscription NEVER re-notifies; a
//      transport failure => EXPLICIT uncertainty (NEVER a blind resend).
//
// LOUD DISCLOSURE: the provider HTTP double + the ControlledTelegramTransport
// are transport-level doubles ONLY (NOT real-platform validation; no real
// credentials exist in this environment; production_cutover: BLOCKED;
// development_only_opt_in REQUIRED). Every wait is BOUNDED (the file never
// hangs). NO conditional skips. Node --experimental-strip-types discipline:
// NO enums, NO namespaces, NO constructor parameter properties.
// TEST FILE ONLY.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { Gateway } from "../src/gateway.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";
import { ControlledTelegramTransport } from "../src/plugins/telegram/telegram-transport.ts";
import { PairingStore, deriveBindingKey } from "../src/ordis-pairing.ts";
import { SessionsStore, GrantsStore } from "@o-harness/core";
import { PresenceGateway } from "../src/presence-gateway.ts";
import { OrdisIntegration, buildMissionAuthoritativeSources } from "../src/ordis-integration.ts";

// ============================================================================
// Constants (fabricated — NOT real credentials)
// ============================================================================

const TOKEN = "TEST-BOT-CREDENTIAL-e-rc04"; // fabricated, NOT a real credential
const INSTANCE = "e-rc04-instance";
const PRINCIPAL = "admin";
const CONVERSATION = "chat-1";
const DEST = "telegram:" + INSTANCE + ":" + CONVERSATION;
const PORT = 19784;

const tmps: string[] = [];
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });
function tmpDir(tag: string): string {
  const d = mkdtempSync(join(tmpdir(), "oi-e-rc04-" + tag + "-"));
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
// The provider HTTP double (the ONLY model fake — the SAME pattern the
// D-FCL-04 notification witness uses). A request carrying the
// "[governed mission " marker (the EXACT task-message prefix the REAL
// launch seam emits) is the MINION branch; every other request is a
// main-session turn. Transport-level double ONLY.
// ============================================================================
function routingProviderHttp(opts: { minionResponse?: string } = {}) {
  const minionResponse = opts.minionResponse ?? "e-rc04-minion-done";
  return new Promise<{ url: string; close: () => void }>((resolve) => {
    const srv = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const urlPath = req.url ?? "";
        if (/\/v1\/models\/?$/.test(urlPath)) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ data: [{ id: "e-rc04model", max_model_len: 32768 }] }));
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

// ============================================================================
// Section A — the component rig (REAL Stores + REAL OrdisIntegration; the
// ONLY doubles are the journal fold probe + the delegation records for the
// kinds whose REAL source needs a governed launch — NAMED + disclosed).
// ============================================================================

function componentRig(dir: string) {
  const grants = new GrantsStore(join(dir, "grants"));
  grants.grant("local", "fs.read");
  grants.grant("local", "fs.write");
  const sessions = new SessionsStore(join(dir, "sessions"));
  const chatBridge = async (sessionId: string, message: string): Promise<string> => {
    throw new Error("E-RC04 component rig: the chat bridge must NEVER be reached (" + sessionId + ": " + message + ")");
  };
  const presence = new PresenceGateway({
    dataDir: dir,
    grants,
    chat: chatBridge,
    principalId: "p-e-rc04",
    ownerAuthorizations: ["fs.read", "fs.write"],
    principalPolicy: ["fs.read", "fs.write"],
    developmentOnly: true,
  });
  const audit = { note: () => { /* observational */ } };
  const integrationOpts = {
    enabled: true,
    dataDir: dir,
    sessions,
    audit,
    grants,
    presence,
    ownerPrincipalId: "p-e-rc04",
    ownerAuthorizations: ["fs.read", "fs.write"],
    principalPolicy: ["fs.read", "fs.write"],
    delegationRemit: ["fs.read", "fs.write"],
  };
  const stageA = new OrdisIntegration(integrationOpts);
  const boot = stageA.bootstrapIdentity();
  const stageB = new OrdisIntegration(integrationOpts);
  const ctx = stageB.ensurePrincipalContext("p-e-rc04");
  return { integration: stageB, boot, ctx, presence };
}

test("E-RC04/A1: verifyMissionSubscription derives from the REAL subscription store (active + scope match; a bogus/revoked/mismatched subscription REFUSES)", () => {
  const dir = tmpDir("a1");
  const rig = componentRig(dir);
  assert.equal(rig.boot.ok, true, "the host-driven bootstrap created the identity");
  assert.equal(rig.ctx.ok, true, "the principal context is bound");
  const integration = rig.integration;
  const sub = integration.subscribeToMission({
    principalId: "p-e-rc04",
    scope: { missionId: "e-rc04-mission-1" },
    triggerStates: ["outcome_recorded"],
  });
  assert.equal(sub.state, "active", "the subscription is created ACTIVE");
  const sources = buildMissionAuthoritativeSources({
    subscriptions: integration.subscriptions,
    presence: rig.presence,
    delegation: integration.delegation,
    agentBindings: integration.agentBindings,
  });
  assert.equal(typeof sources.verifyMissionSubscription, "function", "the verifier is WIRED (operational, not merely refused)");
  assert.equal(sources.verifyMissionSubscription!(sub.subscriptionId, "e-rc04-mission-1"), true, "the CURRENT active subscription with a matching scope verifies");
  assert.equal(sources.verifyMissionSubscription!(sub.subscriptionId, "e-rc04-other-mission"), false, "a scope mismatch REFUSES");
  assert.equal(sources.verifyMissionSubscription!("sub-bogus-e-rc04", "e-rc04-mission-1"), false, "a BOGUS subscription REFUSES");
  assert.equal(sources.verifyMissionSubscription!(sub.subscriptionId, ""), false, "an empty missionId REFUSES");
  // A REVOKED subscription is TERMINAL: it NEVER anchors a notification.
  integration.revokeSubscription(sub.subscriptionId, { revokedBy: "host-actor" });
  assert.equal(sources.verifyMissionSubscription!(sub.subscriptionId, "e-rc04-mission-1"), false, "a REVOKED subscription REFUSES");
});

test("E-RC04/A2: verifyAuthoritativeEvent derives from the REAL journal fold probe (UNKNOWN_NOT_ABSENT; a bogus/non-terminal/mismatched event REFUSES)", () => {
  const dir = tmpDir("a2");
  const rig = componentRig(dir);
  const integration = rig.integration;
  // The REAL presence plane: an unknown mission is NOT authoritatively present.
  const realSources = buildMissionAuthoritativeSources({
    subscriptions: integration.subscriptions,
    presence: rig.presence,
    delegation: integration.delegation,
    agentBindings: integration.agentBindings,
  });
  assert.equal(realSources.verifyAuthoritativeEvent!("journal-outcome:e-rc04-never-mission:CLOSED"), false, "a mission NEVER observed in the journal REFUSES (UNKNOWN_NOT_ABSENT)");
  assert.equal(realSources.verifyAuthoritativeEvent!("not-a-journal-event"), false, "a malformed event id REFUSES");
  assert.equal(realSources.verifyAuthoritativeEvent!(""), false, "an empty event id REFUSES");
  // DISCLOSED component-level probe double: the REAL journal TRUE case is
  // proven at the REAL Gateway (Section B) over the REAL fold. The double
  // carries the SAME tri-state semantics (known/absent) + the frozen
  // terminal vocabulary.
  const folds: Record<string, string> = { "e-rc04-m1": "CLOSED", "e-rc04-m2": "RUNNING" };
  const probePresence = {
    missionFoldProbe: (missionId: string) => {
      const status = folds[missionId];
      return status === undefined ? { kind: "absent" } : { kind: "known", status };
    },
    objectives: { getObjective: (_id: string) => null },
  };
  const sources = buildMissionAuthoritativeSources({
    subscriptions: integration.subscriptions,
    presence: probePresence as unknown as typeof rig.presence,
    delegation: integration.delegation,
    agentBindings: integration.agentBindings,
  });
  assert.equal(sources.verifyAuthoritativeEvent!("journal-outcome:e-rc04-m1:CLOSED"), true, "the REAL terminal fold observation (CLOSED) verifies");
  assert.equal(sources.verifyAuthoritativeEvent!("journal-outcome:e-rc04-m2:CLOSED"), false, "a claimed state DIFFERING from the fold REFUSES");
  assert.equal(sources.verifyAuthoritativeEvent!("journal-outcome:e-rc04-m2:RUNNING"), false, "a NON-terminal fold state REFUSES (the terminal notification correlates to a TERMINAL outcome)");
  assert.equal(sources.verifyAuthoritativeEvent!("journal-outcome:e-rc04-absent:CLOSED"), false, "an UNKNOWN mission REFUSES");
});

test("E-RC04/A3: verifySupervisionRequest + verifyAuthorizedCancellation are CONSERVATIVE REFUSALS (E-BC02/E-BC02-R2) — a bogus request/cancellation REFUSES; even a CONFIRMED cancellation record does NOT authorize the outbound kind", () => {
  const dir = tmpDir("a3");
  const rig = componentRig(dir);
  const integration = rig.integration;
  const realSources = buildMissionAuthoritativeSources({
    subscriptions: integration.subscriptions,
    presence: rig.presence,
    delegation: integration.delegation,
    agentBindings: integration.agentBindings,
  });
  // The REAL delegation store carries NO admission for an unknown mission:
  assert.equal(realSources.verifySupervisionRequest!("adm-x", { kind: "mission", id: "e-rc04-unknown-mission" }), false, "a mission subject WITHOUT a durable admission record REFUSES");
  assert.equal(realSources.verifyAuthorizedCancellation!("e-rc04-unknown-admission", "cancelled"), false, "an admission WITHOUT a durable cancellation record REFUSES");
  // DISCLOSED record doubles (the REAL record shapes; the REAL accessor is
  // exercised over the REAL OrdisIntegration above). E-BC02: the
  // supervision_result kind is CONSERVATIVELY REFUSED — the
  // admission/subject identity correlation is NOT evidence of an
  // AUTHENTICATED supervision request (NO authenticated
  // supervision-request primitive exists; conservative_refusal
  // AUTHORIZED): EVERY correlation attempt refuses. E-BC02-R2: the
  // cancellation outbound kind is CONSERVATIVELY REFUSED the SAME way —
  // the same-principal correlation is NOT an authorization for the
  // SPECIFIC request (a principal may own TWO verified destinations;
  // the record carries NO field distinguishing the authorized one);
  // the OPERATIONAL cancellation keeps the D-05a evidence derivation
  // UNCHANGED (the governed surfaces are UNAFFECTED).
  const supSources = buildMissionAuthoritativeSources({
    subscriptions: integration.subscriptions,
    presence: rig.presence,
    delegation: {
      admissionForMission: (missionId: string) => (missionId === "e-rc04-mission-9" ? { admissionId: "adm-e-rc04-1", missionId: "e-rc04-mission-9" } : undefined),
      cancellationRecord: () => undefined,
    },
    agentBindings: integration.agentBindings,
  });
  assert.equal(supSources.verifySupervisionRequest!("adm-e-rc04-1", { kind: "mission", id: "e-rc04-mission-9" }), false, "E-BC02: the admission-identity correlation REFUSES (it is NOT an authenticated supervision request)");
  assert.equal(supSources.verifySupervisionRequest!("e-rc04-mission-9", { kind: "mission", id: "e-rc04-mission-9" }), false, "E-BC02: the mission-identity correlation REFUSES (fail closed)");
  assert.equal(supSources.verifySupervisionRequest!("adm-bogus", { kind: "mission", id: "e-rc04-mission-9" }), false, "a BOGUS request id REFUSES");
  assert.equal(supSources.verifySupervisionRequest!("adm-e-rc04-1", { kind: "mission", id: "e-rc04-unknown" }), false, "an unknown subject REFUSES");
  assert.equal(supSources.verifySupervisionRequest!("", { kind: "mission", id: "e-rc04-mission-9" }), false, "an empty request id REFUSES");
  assert.equal(supSources.verifySupervisionRequest!("adm-e-rc04-1", { kind: "unknown-kind", id: "x" } as unknown as { kind: "mission"; id: string }), false, "an unwired subject kind REFUSES (fail closed)");
  // Cancellation (E-BC02-R2): the KIND is conservatively refused — EVERY
  // outcome REFUSES (the record correlation is NEVER consulted for
  // authorization; the operational surfaces keep the D-05a evidence
  // derivation UNCHANGED).
  const cancelSources = buildMissionAuthoritativeSources({
    subscriptions: integration.subscriptions,
    presence: rig.presence,
    delegation: {
      admissionForMission: () => undefined,
      cancellationRecord: (admissionId: string) => {
        if (admissionId !== "adm-e-rc04-c") return undefined;
        return {
          admissionId: "adm-e-rc04-c",
          missionId: "e-rc04-mission-c",
          principalId: "p-e-rc04",
          requestedAt: 1,
          requestedBy: "p-e-rc04",
          confirmedAt: 2,
          confirmedBy: "p-e-rc04",
          evidenceRefs: ["journal:e-rc04-mission-c"],
          outcome: "succeeded",
        };
      },
    },
    agentBindings: integration.agentBindings,
  });
  assert.equal(cancelSources.verifyAuthorizedCancellation!("adm-e-rc04-c", "succeeded"), false, "E-BC02-R2: even the CONFIRMED record with the MATCHING evidence-derived outcome REFUSES (the KIND is conservatively refused — the specific-destination authorization is NOT provable)");
  assert.equal(cancelSources.verifyAuthorizedCancellation!("adm-e-rc04-c", "failed"), false, "a DIFFERENT effective outcome REFUSES TOO (the KIND refusal is UNCONDITIONAL)");
  assert.equal(cancelSources.verifyAuthorizedCancellation!("adm-e-rc04-c", "cancelled"), false, "a success is NEVER fabricated over an evidence-derived outcome (and the KIND refusal is UNCONDITIONAL)");
  const unconfirmed = buildMissionAuthoritativeSources({
    subscriptions: integration.subscriptions,
    presence: rig.presence,
    delegation: {
      admissionForMission: () => undefined,
      cancellationRecord: (admissionId: string) => (admissionId === "adm-e-rc04-u"
        ? { admissionId: "adm-e-rc04-u", missionId: "e-rc04-mission-u", principalId: "p-e-rc04", requestedAt: 1, requestedBy: "p-e-rc04" }
        : undefined),
    },
    agentBindings: integration.agentBindings,
  });
  assert.equal(unconfirmed.verifyAuthorizedCancellation!("adm-e-rc04-u", "cancelled"), false, "a requested-but-UNCONFIRMED cancellation REFUSES (D-05a: the terminal state is derived from EVIDENCE, NEVER from the request)");
});

// ============================================================================
// Section B — the REAL Gateway rig (the committed telegram composition +
// the REAL authenticated RPC + a REAL delegation through the REAL journal).
// ============================================================================

function seedGatewayFiles(dir: string, providerUrl: string) {
  const settings = {
    providers: [{
      id: "e-rc04prov",
      name: "e-rc04prov",
      baseUrl: providerUrl,
      models: [{ id: "e-rc04model", reasoningEfforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] }],
      extra: { configuredContextWindow: 32768 },
    }],
    default: { providerId: "e-rc04prov", modelId: "e-rc04model", effort: "none" },
  };
  writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
  writeFileSync(join(dir, "pairing.json"), JSON.stringify({ devices: [] }));
}

async function startGateway(dir: string, transport: ControlledTelegramTransport) {
  const gw = new Gateway({
    port: PORT,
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
    // accounting injection; the units under test are NEVER mocked).
    accountingAdapter: createDeterministicAccountingAdapter("exact", "e-rc04-deterministic-accounting"),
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
    name: "e-rc04-local",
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

async function rpc(method: string, params: Record<string, unknown> = {}) {
  const headers: Record<string, string> = { "content-type": "application/json", connection: "close", authorization: "Bearer witness-token" };
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch("http://127.0.0.1:" + PORT + "/rpc", { method: "POST", headers, body: JSON.stringify({ method, params }) });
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

test("E-RC04/B: the mission terminal notification reaches a TELEGRAM destination through the D-001 lifecycle + the SHARED gate; the ledger kinds are OPERATIONAL over the REAL sources; a bogus subscription/event REFUSES; a transport failure => EXPLICIT uncertainty (NEVER a blind resend)", async (t) => {
  const dir = tmpDir("b-main");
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
  const transportBoot = new ControlledTelegramTransport({ transportId: "e-rc04-controlled-boot" });
  gwBoot = await startGateway(dir, transportBoot);
  const bootRes = await rpc("ordis.bootstrap");
  assert.equal(bootRes.ok, true, "the REAL authenticated bootstrap RPC succeeds");
  assert.equal((bootRes.result as { ok?: boolean } | undefined)?.ok, true, "the bootstrap created the assistant identity");
  await gwBoot.stop();
  gwBoot = null;

  // ---- the operational runtime (reconstructed over the SAME dataDir). ----
  const transport = new ControlledTelegramTransport({ transportId: "e-rc04-controlled-main" });
  gw = await startGateway(dir, transport);
  const ordis = gw.ordis;
  assert.ok(ordis, "the REAL OrdisIntegration is constructed (the D-001 opt-in)");
  const adapter = gw.telegramAdapter;
  assert.ok(adapter, "the telegram channel IS composed (developmentOnly opt-in + the governed plane)");

  // ---- (a) the authenticated principal BINDS telegram through the REAL
  //      single-use pairing (the binding materializes in the Gateway's OWN
  //      binding store) + the HOST-SIDE conversation registration (the
  //      runtime destination registry — E-CE10). ----
  const bindingStore = ordis.channelBindings;
  const pairing = new PairingStore({ stateDir: join(dir, "pairings"), bindingStore });
  const key = deriveBindingKey("telegram", INSTANCE, "ext-" + PRINCIPAL);
  const p = pairing.issue({ key, boundPrincipalId: PRINCIPAL, channelKind: "private", ttlMs: 60_000 });
  const binding = pairing.redeem(p.pairingId, { redeemedBy: "host-actor" });
  assert.equal(binding.state, "verified", "the pairing materialises a VERIFIED binding in the Gateway's OWN store");
  assert.equal(binding.principalId, PRINCIPAL, "the binding is bound to the authenticated principal");
  adapter.registerConversation({ conversationId: CONVERSATION, channelId: binding.channelId, kind: "private" });
  assert.equal(adapter.listRegisteredConversations().length, 1, "the conversation registry carries the registered conversation (the READ-ONLY accessor)");

  // ---- (b) the REAL delegation through the REAL authenticated RPC ->
  //      the REAL journal reaches the TERMINAL state. ----
  const delegateRes = await rpc("ordis.delegate", { task: "e-rc04 authoritative outcome notification", idempotencyKey: "e-rc04-b-key-1" });
  assert.equal(delegateRes.ok, true, "the delegation RPC is accepted");
  const resObj = delegateRes.result as { ok?: boolean; reference?: { missionId?: string; admissionId?: string }; code?: string } | undefined;
  assert.equal(resObj?.ok, true, "the delegation is accepted by the admission machine: " + JSON.stringify(delegateRes.result));
  const missionId = resObj?.reference?.missionId ?? "";
  const admissionId = resObj?.reference?.admissionId ?? "";
  assert.ok(missionId && admissionId, "the runtime returns the mission + admission identities (runtime-derived)");
  await boundedWait(
    () => {
      const v = ordis.getStatus(admissionId, PRINCIPAL) as { ok: boolean; value?: Record<string, unknown> };
      if (!v.ok || !v.value) return null;
      return { state: String(v.value.state ?? "") };
    },
    (v) => v.state === "RESOLVED" || v.state === "UNRESOLVED",
    30000,
    "the E-RC04/B delegation resolves",
  );
  const st = ordis.getStatus(admissionId, PRINCIPAL) as { ok: boolean; value?: Record<string, unknown> };
  assert.ok(st.ok && st.value && st.value.state === "RESOLVED", "the delegation RESOLVES (the journal reaches the terminal state)");

  // ---- (c) the subscription for the REAL mission (host surface). ----
  const sub = ordis.subscribeToMission({ principalId: PRINCIPAL, scope: { missionId }, triggerStates: ["outcome_recorded"], destination: DEST });
  assert.equal(sub.state, "active", "the subscription is created ACTIVE");

  // ---- (d) THE LEDGER KINDS ARE OPERATIONAL over the REAL sources:
  //      the mission_notification correlates to the CURRENT subscription +
  //      the REAL authoritative journal event; a BOGUS subscription/event
  //      REFUSES; the supervision_result correlates to the REAL admission. ----
  const ledger = adapter.outboundLedger;
  const journalEvent = "journal-outcome:" + missionId + ":CLOSED";
  const missionRec = ledger.reserve({
    kind: "mission_notification",
    authorizedDestination: DEST,
    content: "e-rc04 terminal mission notification",
    subscriptionId: sub.subscriptionId,
    missionId,
    authoritativeEventId: journalEvent,
  });
  assert.equal(missionRec.kind, "mission_notification", "the mission_notification reserve SUCCEEDS over the REAL sources (operational — the triple verifies)");
  assert.equal(missionRec.state, "delivery_reserved", "the record carries the exclusive dispatch claim");
  // BYPASS: a BOGUS subscription REFUSES (the source verification is
  // fail-closed — the correlation must derive from the REAL sources).
  assert.throws(() => ledger.reserve({
    kind: "mission_notification",
    authorizedDestination: DEST,
    content: "e-rc04 bogus subscription",
    subscriptionId: "sub-bogus-e-rc04",
    missionId,
    authoritativeEventId: journalEvent,
  }), /NOT current|REFUSED|refus/i, "a BOGUS subscription REFUSES at reserve");
  // BYPASS: a claimed event state DIFFERING from the REAL fold REFUSES.
  assert.throws(() => ledger.reserve({
    kind: "mission_notification",
    authorizedDestination: DEST,
    content: "e-rc04 bogus event state",
    subscriptionId: sub.subscriptionId,
    missionId,
    authoritativeEventId: "journal-outcome:" + missionId + ":RUNNING",
  }), /NOT in the authoritative journal|REFUSED|refus/i, "a claimed NON-terminal event state REFUSES at reserve");
  assert.throws(() => ledger.reserve({
    kind: "mission_notification",
    authorizedDestination: DEST,
    content: "e-rc04 malformed event",
    subscriptionId: sub.subscriptionId,
    missionId,
    authoritativeEventId: "model-memory-event",
  }), /NOT in the authoritative journal|REFUSED|refus/i, "a malformed event id REFUSES at reserve");
  // THE SUPERVISION RESULT (E-BC02): the kind is CONSERVATIVELY REFUSED
  // at the REAL ledger — the admission-identity correlation is NOT
  // evidence of an AUTHENTICATED supervision request (NO authenticated
  // supervision-request primitive exists; conservative_refusal
  // AUTHORIZED): EVERY request id refuses, the REAL admission identity
  // included.
  assert.throws(() => ledger.reserve({
    kind: "supervision_result",
    authorizedDestination: DEST,
    content: "e-rc04 supervision result",
    authenticatedRequestId: admissionId,
    subject: { kind: "mission", id: missionId },
  }), /could NOT be verified|REFUSED|refus/i, "E-BC02: the supervision_result reserve REFUSES even for the REAL admission identity (conservative refusal)");
  assert.throws(() => ledger.reserve({
    kind: "supervision_result",
    authorizedDestination: DEST,
    content: "e-rc04 bogus supervision",
    authenticatedRequestId: "adm-bogus-e-rc04",
    subject: { kind: "mission", id: missionId },
  }), /could NOT be verified|REFUSED|refus/i, "a BOGUS authenticated request REFUSES at reserve");
  // THE CANCELLATION: the REAL cancellation accessor carries NO record for
  // an unknown admission => the kind REFUSES (fail closed end to end).
  assert.equal(ordis.delegation.cancellationRecord("adm-bogus-e-rc04"), undefined, "the REAL cancellation accessor carries no bogus record");
  assert.throws(() => ledger.reserve({
    kind: "cancellation",
    authorizedDestination: DEST,
    content: "e-rc04 bogus cancellation",
    authorizedRequestId: "adm-bogus-e-rc04",
    effectiveOutcome: "cancelled",
  }), /could NOT be verified|REFUSED|refus/i, "a cancellation WITHOUT a durable confirmed record REFUSES at reserve");

  // ---- (e) THE MISSION TERMINAL NOTIFICATION over the SHARED gate to
  //      the TELEGRAM destination (the D-001 lifecycle REUSED; NO second
  //      delivery identity). ----
  const notif = await ordis.notifyMissionOutcomeViaChannel(sub.subscriptionId, missionId);
  assert.equal(notif.ok, true, "the mission lifecycle composes the channel notification: " + (notif.ok ? "" : (notif as { reason?: string }).reason));
  const v = notif.ok ? notif.value : undefined;
  assert.ok(v, "the composition returns the delivery evidence");
  assert.equal(v?.observedState, "CLOSED", "the observed journal state is the REAL fold state (CLOSED)");
  assert.match(v?.receipt ?? "", /^channel-gate:telegram:/, "the receipt attests the GATED delivery (the SHARED authorized outbound transport)");
  const rec = ordis.deliveries.get(v?.deliveryId ?? "");
  assert.ok(rec, "the delivery record is DURABLE (the SAME NotificationDeliveryStore identity — NO second identity minted)");
  assert.equal(rec?.destinationRef, DEST, "the destination IS the subscription principal's HOST-RESOLVED authorized channel destination");
  assert.equal(rec?.sourceEventId, "journal-outcome:" + missionId + ":CLOSED", "the sourceEventId is DERIVED from the authoritative observation (NOT caller-constructed)");
  assert.equal(rec?.state, "acknowledged", "the frozen lifecycle ran to completion (the transport-observed acknowledgement)");
  assert.equal(rec?.transportEvidence?.kind, "mission-channel-gate", "the acknowledgement evidence names the ACTUAL transport surface (the shared gate)");
  assert.equal(rec?.transportEvidence?.ref, rec?.sourceEventId, "the evidence is correlated to the sourceEventId (CF-D04)");
  // The delivery reached the transport THROUGH THE GATE (the E-RC05
  // dispatchThroughGate — the SAME gate the conversational replies ride).
  const gatedSends = transport.sends().filter((s) => s.text.includes("[ordis notification]"));
  assert.equal(gatedSends.length, 1, "the gated transport was reached EXACTLY ONCE for the mission notification");
  assert.equal(gatedSends[0].destination, CONVERSATION, "the gated delivery targets the RUNTIME-resolved conversation");
  assert.equal(gatedSends[0].accepted, true, "the transport accepted the delivery");
  // The subscription reached its TERMINAL delivered state (a delivered
  // subscription NEVER re-notifies — CF-D04/D-INT-4).
  assert.equal(ordis.subscriptions.get(sub.subscriptionId)?.state, "delivered", "the subscription is TERMINAL delivered");
  const notif2 = await ordis.notifyMissionOutcomeViaChannel(sub.subscriptionId, missionId);
  assert.equal(notif2.ok, false, "BYPASS: a delivered subscription NEVER re-notifies");
  // BYPASS: a mission NEVER observed in the journal is NEVER notified
  // (the trigger is journal-derived ONLY).
  const neverSub = ordis.subscribeToMission({ principalId: PRINCIPAL, scope: { missionId: "e-rc04-never-mission" }, triggerStates: ["outcome_recorded"] });
  const notifNever = await ordis.notifyMissionOutcomeViaChannel(neverSub.subscriptionId, "e-rc04-never-mission");
  assert.equal(notifNever.ok, false, "BYPASS: a mission NEVER observed in the journal is NEVER notified");

  // ---- (f) the CURRENT authority at EXECUTION time: a gated delivery
  //      that was NOT accepted goes to EXPLICIT uncertainty (NEVER a
  //      blind resend); a transport THROW likewise. The destination is
  //      the subscription's HOST-RESOLVED authorized destination (the
  //      gate re-verifies the CURRENT verified binding at execution). ----
  const subU = ordis.subscribeToMission({ principalId: PRINCIPAL, scope: { missionId }, triggerStates: ["outcome_recorded"], destination: DEST });
  transport.rejectNextSend("e-rc04 controlled outage");
  const sendsBefore = transport.sends().length;
  const notifU = await ordis.notifyMissionOutcomeViaChannel(subU.subscriptionId, missionId);
  assert.equal(notifU.ok, false, "the gated delivery that was NOT accepted REFUSES");
  assert.match(String(notifU.ok ? "" : notifU.reason), /uncertainty|NOT accept/i);
  const recU = ordis.deliveries.listAll().find((d) => d.subscriptionId === subU.subscriptionId);
  assert.ok(recU, "the rejected delivery carries the SAME durable identity (NO second identity minted)");
  assert.equal(recU.state, "delivery_uncertain", "the non-accepted delivery goes to EXPLICIT uncertainty (NEVER a blind resend)");
  // The re-composition REFUSES (the uncertain state is ABSORBING; the
  // transport is NOT reached again — no blind resend).
  const sendsAfterReject = transport.sends().length;
  assert.equal(sendsAfterReject - sendsBefore, 1, "the gated transport was attempted EXACTLY ONCE");
  const notifU2 = await ordis.notifyMissionOutcomeViaChannel(subU.subscriptionId, missionId);
  assert.equal(notifU2.ok, false, "BYPASS: the uncertain delivery is NEVER blind-resent");
  assert.match(String(notifU2.ok ? "" : notifU2.reason), /does NOT allow|uncertain|recovery/i);
  assert.equal(transport.sends().length, sendsAfterReject, "the transport is NOT reached again (NEVER a blind resend)");
  // A transport THROW likewise => EXPLICIT uncertainty.
  const subF = ordis.subscribeToMission({ principalId: PRINCIPAL, scope: { missionId }, triggerStates: ["outcome_recorded"], destination: DEST });
  transport.failNextSend("e-rc04 controlled outage");
  const notifF = await ordis.notifyMissionOutcomeViaChannel(subF.subscriptionId, missionId);
  assert.equal(notifF.ok, false, "the gated delivery that THREW REFUSES");
  assert.match(String(notifF.ok ? "" : notifF.reason), /uncertainty|failed/i);
  const recF = ordis.deliveries.listAll().find((d) => d.subscriptionId === subF.subscriptionId);
  assert.ok(recF && recF.state === "delivery_uncertain", "the threw delivery goes to EXPLICIT uncertainty (NEVER a blind resend)");
});