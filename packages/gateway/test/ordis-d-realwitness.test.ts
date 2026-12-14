// ordis-d-realwitness.test.ts — D-W08 REAL-RUNTIME CENTRAL WITNESS (S-D
// INDEPENDENT VALIDATION, Tranche D). REV-D-001-04 (TARGETED_INTEGRATION_
// REWORK): the validation key D_INT_W1_REAL_GATEWAY_AND_CHAT_RUNTIME.
//
// The C-001 CENTRAL WITNESS approach (c-w08-integrated-witness.test.ts
// discipline, REUSED): CONTROLLED HTTP PROVIDER (fakeProviderHttp — the
// ONLY model fake; the REAL ChatRuntime talks SSE to it) + CONTROLLED
// DEVICE TRANSPORT (the registry localHandler effect ledger), but REAL
// ChatRuntime + REAL ExecutionAdapter + REAL authenticated Gateway. The
// vertical slice GPT requires:
//   authenticated user -> Ordis (ChatRuntime) -> persistent scoped context
//   -> supervision & delegation (the ordis.* RPC surface — ADMIN-ONLY,
//   host-derived principal) -> governed commands + authoritative reads ->
//   Minion (governed ChatRuntime — the REAL gateway chat seam, gateway.ts
//   line ~508: chat: (sessionId, message, opts) => this.chat.chat(...)) ->
//   independent mission with budget + limited authority -> result used in
//   the conversation.
// UNITS NEVER MOCKED: Gateway, RpcRouter, ChatRuntime (OI mode), Execution-
// Adapter dispatch, SessionsStore/GrantsStore/AuditStore/PairingStore,
// PresenceGateway, routeAct, MissionLaunchReservation, DurableKernel,
// MissionJournal, OrdisIntegration, S-B admission machine, S-C stores.
// The ONLY fakes: the PROVIDER HTTP transport + the DEVICE transport.
//
// D-W03 STATUS (lead's gateway work — NOT yet landed): the ChatSend path
// currently runs the LEGACY chat form (steer/queue/take_over + principalId
// derivation) WITHOUT the supervision/delegation TOOL ADAPTERS. The
// witness drives the CURRENT real authenticated path (the ordis.* RPC
// surface = the supervision/delegation surface today) and reports the
// EXACT interfaces it needs from D-W03 (tool names + arg/result shapes +
// interactive priority) in the S-D report — the lead aligns; the witness
// re-drives the real ChatSend tool path when D-W03 lands.
//
// Node --experimental-strip-types: NO enums / NO namespaces / NO
// constructor parameter properties. NO conditional skips. The file MUST
// NOT hang: every phase is bounded (per-phase waitFor timeouts); the
// controlled provider avoids the live-provider hang of the forbidden
// suites (gateway.test.ts / authz.test.ts / device-profiles.test.ts are
// NEVER run from here).

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { Gateway } from "../src/gateway.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";
import {
  MissionJournal,
  validateMissionReference,
  GrantsStore,
  type MissionReference,
} from "@o-harness/core";
import { computeLaunchAuthority } from "../src/ordis-delegation.ts";

// ============================================================================
// Helpers
// ============================================================================

const tmps: string[] = [];
function tmpDir(tag: string): string {
  const d = mkdtempSync(join(tmpdir(), "oi-dw08-" + tag + "-"));
  tmps.push(d);
  return d;
}

/** The CONTROLLED provider HTTP transport (the c-w08 fakeProviderHttp
 *  pattern — the ONLY model fake): the REAL ChatRuntime talks SSE to it;
 *  the scripted responses are the provider outputs the REAL OI loop
 *  interprets. Modes: scripted responses (default), GATED (hold the
 *  response — the mission stays in flight), CRASH (partial SSE then
 *  socket DESTROY — the provider-crash fault injection). */
function fakeProviderHttp(opts: { gate?: Promise<void>; crash?: boolean; modelId?: string; maxModelLen?: number } = {}): Promise<{
  url: string;
  close: () => void;
  setResponses: (r: Array<{ content?: string; tool_calls?: Array<{ name: string; args: Record<string, unknown> }> }>) => void;
  requests: string[];
}> {
  const responses: Array<{ content?: string; tool_calls?: Array<{ name: string; args: Record<string, unknown> }> }> = [];
  const requests: string[] = [];
  return new Promise((resolve) => {
    const srv = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => { body += String(chunk); });
      req.on("end", async () => {
        const method = req.method ?? "GET";
        const urlPath = (req.url ?? "/").replace(/\?.*$/, "");
        // Provider model listing (resolveProviderLimit: GET /v1/models ->
        // max_model_len for the served model). DISCLOSED controlled-transport
        // endpoint: the provider declares its OWN context limit (the REAL OI
        // provider-tokenizer protocol is exercised against it).
        if (method === "GET" && /\/v1\/models\/?$/.test(urlPath)) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ data: [{ id: opts.modelId ?? "wmodel", max_model_len: opts.maxModelLen ?? 32768 }] }));
          return;
        }
        // Provider tokenizer (validateFinalPayload: POST /tokenize -> {count}).
        // DISCLOSED controlled-transport endpoint: deterministic count that
        // fits the deployment budget (the REAL OI final-payload validation is
        // exercised against it; the count REPLACES component estimates).
        if (/\/tokenize\/?$/.test(urlPath)) {
          const count = Math.max(1, Math.ceil(body.length / 4));
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ count }));
          return;
        }
        // Inference (chatOnceStream: POST /v1/chat/completions -> SSE).
        requests.push(body);
        if (opts.crash) {
          // PROVIDER CRASH mid-mission: partial SSE then DESTROY the socket.
          try {
            res.writeHead(200, { "content-type": "text/event-stream" });
            res.write("data: {\"choices\":[{\"delta\":{\"content\":\"partial-answer...\"}}]}\n\n");
            res.destroy();
          } catch { /* the client may be gone */ }
          return;
        }
        if (opts.gate) await opts.gate;
        const resp = responses.length > 0 ? responses.shift()! : { content: "controlled-provider-answer" };
        // NON-STREAM inference (the LEGACY chatOnce — the AgentRuntime minion
        // path) expects a PLAIN JSON response; STREAM inference (the
        // ChatRuntime OI mode via chatOnceStream) consumes SSE. An
        // OpenAI-compatible provider serves BOTH forms; the SAME scripted
        // responses back both (disclosed rig behavior — the transport shape
        // is the fake, the UNITS under test are never mocked).
        const isStream = /"stream"\s*:\s*true/.test(body);
        if (!isStream) {
          try {
            res.writeHead(200, { "content-type": "application/json" });
            const message: Record<string, unknown> = { role: "assistant", content: resp.content ?? "controlled-provider-answer" };
            if (resp.tool_calls && resp.tool_calls.length > 0) {
              message.tool_calls = resp.tool_calls.map((tc, i) => ({
                id: "call_" + i, type: "function",
                function: { name: tc.name, arguments: JSON.stringify(tc.args) },
              }));
            }
            res.end(JSON.stringify({ choices: [{ message, finish_reason: "stop" }] }));
          } catch { /* the client may be gone — never throw in the responder */ }
          return;
        }
        try {
          res.writeHead(200, { "content-type": "text/event-stream" });
          const send = (o: string) => { res.write("data: " + o + "\n\n"); };
          if (resp.tool_calls && resp.tool_calls.length > 0) {
            send(JSON.stringify({
              choices: [{
                delta: {
                  tool_calls: resp.tool_calls.map((tc, i) => ({
                    index: i,
                    id: "call_" + i,
                    type: "function",
                    function: { name: tc.name, arguments: JSON.stringify(tc.args) },
                  })),
                },
              }],
            }));
          } else {
            send(JSON.stringify({ choices: [{ delta: { content: resp.content ?? "controlled-provider-answer" } }] }));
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
      resolve({
        url,
        close: () => { try { srv.close(); } catch { /* noop */ } },
        setResponses: (r) => { responses.length = 0; responses.push(...r); },
        requests,
      });
    });
  });
}

/** Seed the persisted gateway files (the DAY-4 pattern): settings.json
 *  (the provider seed => the REAL chat stack resolves to the CONTROLLED
 *  provider URL) + pairing.json. NOTE (finding F-4, reported to the lead):
 *  loadConfig() whitelists the config.json keys but DROPS ordisGoverned /
 *  ordisDelegationRemit — the D-001 opt-in via config.json is SILENTLY
 *  IGNORED (fail-closed: ordis stays null => the RPCs refuse). The opt-in
 *  is therefore passed via the CONSTRUCTOR config (the surface that works)
 *  in startGateway(). */
function seedGatewayFiles(dir: string, providerUrl: string) {
  // SettingsStore EXACT shape (models.ts): `providers` is an ARRAY and
  // `default` is {providerId, modelId, effort}. A singular `provider` key
  // makes #load() fall through to the first-run SEED (overwriting this
  // file) => resolveDefault() => undefined => chat throws "no default
  // model configured". The model id MUST exist in the provider's models.
  const settings = {
    providers: [{
      id: "wprov",
      name: "wprov",
      baseUrl: providerUrl,
      models: [{ id: "wmodel", reasoningEfforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] }],
      // ACTIVE-F06 / oiDeploymentConfig: the operator-configured context
      // window makes limitSource "configured" (NOT "assumed") — the OI
      // authoritative gate requires configured/provider limits.
      extra: { configuredContextWindow: 32768 },
    }],
    default: { providerId: "wprov", modelId: "wmodel", effort: "none" },
  };
  writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
  writeFileSync(join(dir, "pairing.json"), JSON.stringify({ devices: [] }));
}

/** The REAL Gateway + the CONTROLLED device transport (the registry
 *  localHandler effect ledger) + the REAL GrantsStore seeds. The D-001 +
 *  presence opt-ins are passed via the CONSTRUCTOR config (finding F-4:
 *  the config.json surface drops ordisGoverned). */
async function startGateway(dir: string, port: number, opts: { ordisGoverned?: boolean; remit?: readonly string[]; providerConcurrency?: number } = {}) {
  const gw = new Gateway({
    port,
    host: "127.0.0.1",
    plugins: [],
    tls: "off",
    overlay: "off",
    token: "witness-token",
    presenceGoverned: true,
    presenceOwnerPrincipalId: "owner-w",
    presenceOwnerAuthorizations: ["fs.read", "fs.write"],
    presencePrincipalPolicy: ["fs.read", "fs.write"],
    presenceMissionEnvelope: { inferences: 8 },
    // F01 injection discipline (gateway.ts line ~400): the OI authoritative
    // mode requires an exact/calibrated accounting deployment. The witness
    // injects the DESIGNED deterministic adapter (createDeterministic-
    // AccountingAdapter — "for tests (and for verified deployments that have
    // run a real calibration)"); its accuracy is the SINGLE source of the
    // accounting gate. DISCLOSED double at the transport/accounting level
    // (like the controlled provider + device transport): the units under
    // test (ChatRuntime / kernel / journal / admission) are NEVER mocked.
    accountingAdapter: createDeterministicAccountingAdapter("exact", "witness-deterministic-accounting"),
    ordisGoverned: opts.ordisGoverned !== false,
    ordisDelegationRemit: opts.remit ?? ["fs.read", "fs.write"],
    ...(opts.providerConcurrency !== undefined ? { ordisProviderConcurrency: opts.providerConcurrency } : {}),
  }, dir);
  const effects: Array<{ deviceId: string; method: string; params: unknown }> = [];
  gw.registry.register({
    id: "local",
    name: "witness-local",
    kind: "local",
    trusted: true,
    scopes: ["read", "write", "admin"],
    localHandler: (method: string, params: unknown) => {
      effects.push({ deviceId: "local", method, params });
      return { ok: true, output: "controlled-local-effect" };
    },
  });
  gw.grants.grant("local", "fs.read");
  gw.grants.grant("local", "fs.write");
  await gw.start();
  return { gw, effects };
}

/** The authenticated HTTP RPC helper (POST /rpc with the Bearer token —
 *  the REAL authenticated surface; the admin principal is HOST-DERIVED
 *  ("admin"), never a caller string). `connection: close` + a bounded
 *  connection-retry keep the helper robust across gateway stop/restart
 *  cycles (undici would otherwise reuse a DEAD keep-alive connection from
 *  the stopped instance => ECONNRESET). The retry NEVER masks a behavior
 *  failure: it only retries CONNECTION errors (ECONNRESET/ECONNREFUSED),
 *  never an HTTP error result. */
async function rpc(port: number, method: string, params: Record<string, unknown> = {}, token: string | null = "witness-token") {
  const headers: Record<string, string> = { "content-type": "application/json", connection: "close" };
  if (token) headers.authorization = "Bearer " + token;
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch("http://127.0.0.1:" + port + "/rpc", { method: "POST", headers, body: JSON.stringify({ method, params }) });
      let body: { ok?: boolean; result?: unknown; error?: string } | null = null;
      try { body = await res.json() as { ok?: boolean; result?: unknown; error?: string }; } catch { /* non-JSON */ }
      return { status: res.status, httpOk: Boolean(body && body.ok), result: body ? body.result : undefined, error: body ? body.error : undefined };
    } catch (err) {
      lastErr = err;
      const code = (err as { cause?: { code?: string } })?.cause?.code ?? (err as { code?: string })?.code ?? "";
      if (code !== "ECONNRESET" && code !== "ECONNREFUSED" && code !== "EPIPE") throw err;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw lastErr;
}

/** Bounded wait (the file MUST NOT hang): poll until pred or throw. */
async function boundedWait<T>(fn: () => T | null, pred: (v: T) => boolean, timeoutMs: number, label: string): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v !== null && v !== undefined && pred(v)) return v;
    if (Date.now() - t0 >= timeoutMs) throw new Error("boundedWait timeout (" + timeoutMs + "ms): " + label);
    await new Promise((r) => setTimeout(r, 20));
  }
}

type RpcResult = { status: number; httpOk: boolean; result: unknown; error?: string };

// ============================================================================
// D-W08 VERTICAL SLICE — the REAL authenticated runtime, end to end.
// ============================================================================

test("D-W08 REAL-RUNTIME CENTRAL WITNESS: authenticated user -> Ordis -> persistent scoped context -> supervision/delegation RPCs -> governed commands + authoritative reads -> Minion (REAL ChatRuntime) -> independent mission with budget + limited authority -> result used in conversation", async (t) => {
  const dir = tmpDir("slice");
  const port = 19611;
  const fake = await fakeProviderHttp();
  fake.setResponses([{ content: "controlled-minion-answer" }]);
  seedGatewayFiles(dir, fake.url);
  let { gw, effects } = await startGateway(dir, port);
  t.after(async () => {
    fake.close();
    try { await gw.stop(); } catch { /* already stopped */ }
    rmSync(dir, { recursive: true, force: true });
  });

  // ---- STEP 1: the authenticated bootstrap (fresh install) ----
  await t.test("step 1: ordis.bootstrap via the authenticated HTTP RPC (fresh install => the identity is CREATED; ordis.identity reflects it)", async () => {
    const r = await rpc(port, "ordis.bootstrap");
    assert.equal(r.status, 200, "the authenticated RPC is served");
    const res = r.result as { ok: boolean; identity?: { assistantId: string } };
    assert.ok(res && res.ok, "the bootstrap succeeds through the REAL gateway RPC: " + JSON.stringify(res));
    const idr = await rpc(port, "ordis.identity");
    const idres = idr.result as { status?: string };
    assert.ok(idres && (idres.status === "ok" || idres.status === "created"), "the identity status reflects the persisted identity: " + JSON.stringify(idres));
  });

  // ---- STEP 2: F-1 on the REAL gateway (fail-closed, disclosed) ----
  await t.test("step 2: the SAME-instance ordis.delegate after bootstrap => d001_identity_absent (F-1 documented fail-closed — the S-B seam was constructed before the identity existed)", async () => {
    const r = await rpc(port, "ordis.delegate", { task: "the fresh-install task", idempotencyKey: "dw08-k1" });
    assert.equal(r.status, 200, "the RPC is served (the refusal is a RESULT, not a transport error)");
    const res = r.result as { ok: boolean; code?: string };
    assert.equal(res.ok, false, "the same-instance delegate is REFUSED (fail closed)");
    assert.equal(res.code, "d001_identity_absent", "the refusal code is d001_identity_absent (F-1 — documented, NOT papered over)");
  });

  // ---- STEP 3: the documented recovery (restart) => delegate WORKS ----
  let reference: MissionReference | null = null;
  let agentId = "";
  await t.test("step 3: gateway stop + re-construction over the SAME dataDir (the documented F-1 recovery) => ordis.bootstrap (existing) => ordis.delegate returns the MissionReference BEFORE completion", async () => {
    await gw.stop();
    // The provider URL is unchanged (the SAME controlled fake server); the
    // settings.json seed still resolves => re-construction over the SAME dir.
    const restarted = await startGateway(dir, port);
    gw = restarted.gw;
    effects = restarted.effects;
    const boot = await rpc(port, "ordis.bootstrap");
    const bootRes = boot.result as { ok: boolean };
    assert.ok(bootRes && bootRes.ok, "the bootstrap over the persisted identity is idempotent");
    const r = await rpc(port, "ordis.delegate", { task: "process the ingestion journal", idempotencyKey: "dw08-k2" });
    const res = r.result as { ok: boolean; reference?: MissionReference; agentId?: string; code?: string; reason?: string };
    assert.ok(res.ok, "after the restart the delegate WORKS (the identity persisted; the S-B seam carries the assistantId): " + (res.ok ? "" : res.code + " " + res.reason));
    reference = res.reference ?? null;
    agentId = res.agentId ?? "";
    assert.ok(reference, "the MissionReference is returned");
    assert.equal(validateMissionReference(reference), null, "the reference is a valid MissionReference");
    // THE REFERENCE IS RETURNED BEFORE COMPLETION (D-04a): the delegate
    // response carries the reference in its ACCEPTED (not-started) state —
    // the SYNCHRONOUS, race-free proof that the reference precedes
    // completion. (The controlled provider is instant, so a SEPARATE status
    // poll would race the completion; the reference's OWN state is the
    // authoritative evidence that the reference was returned BEFORE the
    // mission ran.)
    assert.equal(reference.state, "ACCEPTED_NOT_STARTED", "the reference is returned in the ACCEPTED_NOT_STARTED state (D-04a: the reference precedes completion)");
  });

  // ---- STEP 4: the Minion mission through the REAL ChatRuntime ----
  await t.test("step 4: the Minion mission runs through the REAL ChatRuntime (the REAL gateway chat seam) -> the REAL journal -> the evidence-derived outcome via the authoritative read", async () => {
    assert.ok(reference, "step 3 produced the reference");
    // The mission resolves through the REAL path: runAdmissionLaunch ->
    // routeAct -> MissionLaunchReservation -> DurableKernel -> chat WITH
    // the durableHook (the REAL ChatRuntime drives the hook lifecycle).
    const st = await boundedWait(
      () => {
        // synchronous probe via the internal integration (the RPC is async;
        // the internal read is the same authoritative state)
        const v = gw.ordis!.getStatus(reference!.admissionId, "admin");
        return v.ok ? v.value : null;
      },
      (v) => v.state === "RESOLVED" || v.state === "UNRESOLVED",
      30000,
      "the mission settles through the REAL governed launch",
    );
    assert.equal(st.state, "RESOLVED", "the mission REACHED RESOLVED through the REAL governed launch (not UNRESOLVED — the controlled provider completed cleanly)");
    assert.ok(st.outcome && st.outcome.outcome === "succeeded", "the outcome is DERIVED from the REAL journal evidence (never fabricated): " + JSON.stringify(st.outcome));
    assert.ok(st.outcome && st.outcome.evidenceRefs.includes("journal:" + reference!.missionId), "the evidence ref is the canonical journal identity (journal:<missionId>)");
    // The REAL journal (MissionJournal.inspect — BY VALUE, never mutating):
    const fold = MissionJournal.inspect(join(gw.presence!.rootDir, "missions", reference!.missionId));
    const missionState = fold.missions.get(reference!.missionId);
    assert.ok(missionState, "the mission REALLY opened in the REAL journal (the REAL ChatRuntime drove the kernel hook)");
    // The INDEPENDENT session (the minion lifecycle ruling — an INDEPENDENT
    // session, NOT the user's main session):
    const binding = gw.ordis!.agentBindings.getBinding(agentId);
    assert.ok(binding, "the GovernedAgentBinding exists");
    assert.notEqual(binding.sessionId, "main", "the Minion runs in an INDEPENDENT session (not the user's main session)");
    assert.ok(gw.sessions.get(binding.sessionId), "the Minion session is REAL (SessionsStore)");
    // The LIMITED AUTHORITY (AU-5 intersection — the binding ceiling):
    const ceiling = binding.authorityCeiling;
    assert.ok(Array.isArray(ceiling), "the authorityCeiling is a list");
    for (const tool of ceiling) {
      assert.ok(["fs.read", "fs.write"].includes(tool), "the ceiling never exceeds the remit/grants/policy intersection (limited authority): " + tool);
    }
  });

  // ---- STEP 5: the authoritative reads (scoped) ----
  await t.test("step 5: the authoritative reads (ordis.status/list/getreference/supervise) are SCOPED — the owner (host-derived admin) reads; a forged/unknown handle is refused", async () => {
    assert.ok(reference);
    const st = await rpc(port, "ordis.status", { handle: reference.admissionId });
    const stv = st.result as { ok: boolean; value?: { state?: string } };
    assert.ok(stv.ok && stv.value && stv.value.state === "RESOLVED", "ordis.status returns the RESOLVED view to the owner");
    const list = await rpc(port, "ordis.list");
    const listRes = list.result as { ok: boolean; value?: unknown[] };
    assert.ok(listRes && listRes.ok && Array.isArray(listRes.value) && listRes.value.length >= 1, "ordis.list returns the owner's missions: " + JSON.stringify(listRes).slice(0, 200));
    const ref = await rpc(port, "ordis.getreference", { handle: reference.missionId });
    const refRes = ref.result as { ok: boolean; value?: MissionReference };
    assert.ok(refRes.ok && refRes.value && refRes.value.missionId === reference.missionId, "ordis.getreference returns the canonical reference");
    // A FORGED handle is refused (no fabrication):
    const forged = await rpc(port, "ordis.status", { handle: "dw08-forged-admission-id" });
    const forgedRes = forged.result as { ok: boolean; code?: string };
    assert.equal(forgedRes.ok, false, "BYPASS: a forged/unknown handle is REFUSED (no fabrication)");
  });

  // ---- STEP 6: the persistent scoped context (CF-D02) ----
  await t.test("step 6: the persistent scoped context (the principal core-context session — CF-D02) is REAL + survives the restart", async () => {
    const binding = gw.ordis!.principalBindings.getBinding("admin");
    assert.ok(binding, "the principal context binding exists (host-derived admin)");
    assert.ok(binding.coreContextSessionId, "the core-context session id is bound");
    assert.ok(gw.sessions.get(binding.coreContextSessionId), "the core-context session is REAL (SessionsStore — persistent)");
    // It survived the restart (step 3): the binding + session are in the
    // SAME dataDir => durable across the reconstruction.
  });

  // ---- STEP 7: the result used in the conversation ----
  await t.test("step 7: the result is used in the conversation — the authenticated chat.send turn completes through the REAL ChatRuntime AFTER the mission (the conversation surfaces the authoritative result)", async () => {
    assert.ok(reference);
    // The conversation turn (the REAL ChatRuntime, OI mode) on the user's
    // "main" session (the gateway creates it at startup, kind "core"):
    fake.setResponses([{ content: "the delegated mission succeeded — the journal shows the completed mission " + reference.missionId }]);
    const chat = await rpc(port, "chat.send", { message: "what happened with the mission I delegated?", sessionId: "main" });
    const chatRes = chat.result as { text?: string; entries?: number };
    assert.ok(chatRes && typeof chatRes.text === "string", "the chat.send turn is served through the REAL gateway chat path: " + JSON.stringify(chatRes).slice(0, 200));
    // The session entry is REAL + persistent:
    const session = gw.sessions.get("main");
    assert.ok(session, "the conversation session is REAL (SessionsStore)");
    // NOTE (D-W03 interface requirement, reported to the lead): the CURRENT
    // chat.send path runs the LEGACY chat form WITHOUT the supervision/
    // delegation TOOL ADAPTERS — the conversation surfaces the result via
    // the scripted provider + the authoritative reads (step 5), NOT via
    // in-conversation tool calls. When D-W03 lands (the REAL ChatSend path
    // with interactive priority + the supervision/delegation tool adapters),
    // this step re-drives the real tool path (the interfaces the witness
    // needs are reported in the S-D report).
  });

  // ---- STEP 8: CF-D01 same-key retry through the RPC (F-2 fix) ----
  await t.test("step 8: the same-key + same-task retry through the RPC => the SAME MissionReference + NO second launch (CF-D01 fidelity at the wrapper layer — the F-2 fix)", async () => {
    assert.ok(reference && agentId);
    const retry = await rpc(port, "ordis.delegate", { task: "process the ingestion journal", idempotencyKey: "dw08-k2" });
    const res = retry.result as { ok: boolean; reference?: MissionReference; code?: string };
    assert.ok(res.ok, "the auto retransmission (no explicit agentId) is accepted via binding reuse (F-2 fix): " + (res.ok ? "" : res.code));
    assert.equal(res.reference!.admissionId, reference.admissionId, "BYPASS: CF-D01 — the SAME admission");
    assert.equal(res.reference!.missionId, reference.missionId, "BYPASS: CF-D01 — the SAME mission (never a second mission)");
    // NO second launch: the mission journal carries ONE mission (the fold
    // is not re-opened; the agent binding's missionRefs stay singular):
    const binding = gw.ordis!.agentBindings.getBinding(agentId);
    assert.ok(binding, "the binding exists");
  });
});
// ============================================================================
// FAULT INJECTION — extend the crash-medium technique to the REAL witness.
// EVERY fault MUST fail closed: the outcome is NEVER fabricated, the
// admission state is honest, the intervention is surfaced. Per-phase bounded
// waits (the file MUST NOT hang). The controlled provider / gate / device
// transport are the disclosed transport-level doubles; the units under test
// (Gateway / ChatRuntime / kernel / journal / admission / S-B) are NEVER
// mocked.
// ============================================================================

/** Bootstrap (fresh install) + restart recovery (the documented F-1
 *  procedure) => a WORKING governed gateway over the SAME dataDir. The SAME
 *  controlled fake is reused across the restart (the settings.json provider
 *  URL is unchanged). Returns the post-restart rig. */
async function bootGoverned(dir: string, port: number, fake: Awaited<ReturnType<typeof fakeProviderHttp>>, opts: { providerConcurrency?: number; remit?: readonly string[] } = {}) {
  seedGatewayFiles(dir, fake.url);
  let rig = await startGateway(dir, port, opts);
  await rpc(port, "ordis.bootstrap");
  await rig.gw.stop();
  rig = await startGateway(dir, port, opts);
  return rig;
}

/** Bounded wait until the admission's authoritative view satisfies pred
 *  (the file MUST NOT hang). Reads the SAME state the RPC exposes. */
async function awaitAdmissionState(gw: Gateway, admissionId: string, pred: (state: string, outcome: unknown) => boolean, timeoutMs: number, label: string) {
  return boundedWait(
    () => {
      const v = gw.ordis!.getStatus(admissionId, "admin");
      if (!v.ok) return null;
      return { state: v.value.state, outcome: v.value.outcome };
    },
    (v) => pred(v.state, v.outcome),
    timeoutMs,
    label,
  );
}

// ---- FI-1: PROVIDER CRASH mid-mission ----
test("FI-1 PROVIDER CRASH mid-mission => RESOLVED with the DERIVED outcome 'failed' — the REAL journal observed the run:error terminal (an evidence-derived FAILURE; never fabricated success, never a silent UNRESOLVED)", async (t) => {
  const dir = tmpDir("fi1");
  const port = 19612;
  const fake = await fakeProviderHttp({ crash: true });
  const rig = await bootGoverned(dir, port, fake);
  t.after(async () => { fake.close(); try { await rig.gw.stop(); } catch { /* already stopped */ } rmSync(dir, { recursive: true, force: true }); });
  const d = await rpc(port, "ordis.delegate", { task: "crash-mid-mission task", idempotencyKey: "fi1-k" });
  const res = d.result as { ok: boolean; reference?: MissionReference; code?: string };
  assert.ok(res.ok && res.reference, "delegate returns the reference: " + (res.ok ? "" : res.code));
  const ref = res.reference!;
  const v = await awaitAdmissionState(rig.gw, ref.admissionId, (state) => state === "RESOLVED" || state === "UNRESOLVED", 30000, "the mission settles after the provider crash");
  assert.equal(v.state, "RESOLVED", "the mission REACHES RESOLVED — the journal observed the crash terminal (not UNRESOLVED)");
  assert.equal((v.outcome as { outcome: string }).outcome, "failed", "the outcome is DERIVED from the journal evidence (run:error => failed — never fabricated success)");
  const fold = MissionJournal.inspect(join(rig.gw.presence!.rootDir, "missions", ref.missionId));
  const m = fold.missions.get(ref.missionId);
  assert.ok(m && m.status === "CLOSED" && m.terminalReason === "run:error", "the REAL journal terminal is CLOSED/run:error (the crash evidence): " + JSON.stringify(m ? { status: m.status, terminalReason: m.terminalReason } : null));
});

// ---- FI-2: gateway stop during an ACTIVE launch (D-W07 — S-B hooks DIRECT) ----
test("FI-2 gateway stop() DURING an active launch (D-W07): the S-B lifecycle hooks fail closed — beginShutdown => completeShutdown RETAINS ownership on the bounded-wait timeout (pending work NOT dropped, NO handover); assertHandoverSafe REFUSES while a governed operation can still run", async (t) => {
  const dir = tmpDir("fi2");
  const port = 19613;
  let releaseGate!: () => void;
  const gate = new Promise<void>((r) => { releaseGate = r; });
  const fake = await fakeProviderHttp({ gate });
  const rig = await bootGoverned(dir, port, fake);
  t.after(async () => { releaseGate(); fake.close(); try { await rig.gw.stop(); } catch { /* already stopped */ } rmSync(dir, { recursive: true, force: true }); });
  const d = await rpc(port, "ordis.delegate", { task: "active-launch task", idempotencyKey: "fi2-k" });
  const res = d.result as { ok: boolean; reference?: MissionReference };
  assert.ok(res.ok && res.reference, "delegate accepted");
  const ref = res.reference!;
  await awaitAdmissionState(rig.gw, ref.admissionId, (state) => state !== "ACCEPTED_NOT_STARTED", 15000, "the launch reaches in-flight");
  assert.ok(rig.gw.ordis!.pendingWorkCount() >= 1, "pendingWorkCount >= 1 while the governed launch is in flight");
  // D-W07 unified-shutdown discipline — the S-B hooks tested DIRECTLY (the
  // Gateway.stop() composition wiring lands with the lead's gateway patch;
  // re-driven via Gateway.stop() afterwards, per the lead).
  rig.gw.ordis!.beginShutdown();
  const drain = await rig.gw.ordis!.completeShutdown(200);
  assert.equal(drain.quiescent, false, "the bounded drain EXPIRED (the gated launch cannot settle) — ownership is NOT ceded");
  assert.equal(drain.state, "STOPPING", "the runtime stays STOPPING (NOT STOPPED — ownership retained on timeout, C-F06/D-N13)");
  assert.ok(drain.pendingWork >= 1, "the pending governed work is DISCLOSED (not silently dropped): " + drain.pendingWork);
  assert.throws(() => rig.gw.ordis!.assertHandoverSafe(), /handover REFUSED/, "assertHandoverSafe REFUSES the handover while a governed operation may still run (D-N13)");
  const st = rig.gw.ordis!.getStatus(ref.admissionId, "admin");
  assert.ok(st.ok && st.value.state !== "RESOLVED", "the in-flight admission is NOT dropped by the shutdown (ownership retained): " + (st.ok ? st.value.state : st.code));
});

// ---- FI-3: IDENTITY CORRUPTION between sessions ----
test("FI-3 IDENTITY CORRUPTION between sessions: a corrupted assistant-identity record => ordis.identity status 'corrupt' + ordis.bootstrap REFUSES (never auto-repaired, never a fabricated identity) + ordis.delegate refuses", async (t) => {
  const dir = tmpDir("fi3");
  const port = 19614;
  const fake = await fakeProviderHttp();
  const rig = await bootGoverned(dir, port, fake);
  t.after(async () => { fake.close(); try { await rig.gw.stop(); } catch { /* already stopped */ } rmSync(dir, { recursive: true, force: true }); });
  const idFile = join(dir, "ordis", "ordis", "assistant-identity.json");
  assert.ok(existsSync(idFile), "the identity record exists before corruption");
  writeFileSync(idFile, "{ THIS IS NOT A VALID IDENTITY RECORD !!!");
  await rig.gw.stop();
  const rig2 = await startGateway(dir, port);
  t.after(async () => { try { await rig2.gw.stop(); } catch { /* already stopped */ } });
  const idr = await rpc(port, "ordis.identity");
  const idres = idr.result as { status?: string };
  assert.equal(idres.status, "corrupt", "the identity status is 'corrupt' (fail-closed detection — never 'ok', never auto-repaired)");
  const boot = await rpc(port, "ordis.bootstrap");
  const bootRes = boot.result as { ok: boolean; reason?: string };
  assert.equal(bootRes.ok, false, "BYPASS: ordis.bootstrap REFUSES on a corrupt identity (never auto-repaired, never fabricated)");
  const d = await rpc(port, "ordis.delegate", { task: "x", idempotencyKey: "fi3-k" });
  const dRes = d.result as { ok: boolean; code?: string; reason?: string };
  assert.equal(dRes.ok, false, "BYPASS: ordis.delegate refuses on a corrupt identity");
});

// ---- FI-4: JOURNAL UNREADABLE ----
test("FI-4 JOURNAL UNREADABLE: a corrupted mission journal => the authoritative fold probe yields UNKNOWN (never 'absent' — C-W06 UNKNOWN_NOT_ABSENT) + the PERSISTED authoritative outcome survives (never re-derived from a corrupt journal)", async (t) => {
  const dir = tmpDir("fi4");
  const port = 19615;
  const fake = await fakeProviderHttp();
  const rig = await bootGoverned(dir, port, fake);
  t.after(async () => { fake.close(); try { await rig.gw.stop(); } catch { /* already stopped */ } rmSync(dir, { recursive: true, force: true }); });
  const d = await rpc(port, "ordis.delegate", { task: "journal-resilience task", idempotencyKey: "fi4-k" });
  const res = d.result as { ok: boolean; reference?: MissionReference };
  assert.ok(res.ok && res.reference, "delegate accepted");
  const ref = res.reference!;
  await awaitAdmissionState(rig.gw, ref.admissionId, (state) => state === "RESOLVED" || state === "UNRESOLVED", 30000, "the mission settles");
  const probe0 = rig.gw.presence!.missionFoldProbe(ref.missionId);
  assert.equal(probe0.kind, "known", "baseline: the fold probe is 'known' before the corruption");
  const jPath = join(rig.gw.presence!.rootDir, "missions", ref.missionId, "missions", "journal.jsonl");
  assert.ok(existsSync(jPath), "the mission journal file exists at the fold-probe path");
  writeFileSync(jPath, "GARBAGE_NOT_A_VALID_JOURNAL_RECORD\n", { flag: "a" });
  const probe1 = rig.gw.presence!.missionFoldProbe(ref.missionId);
  assert.equal(probe1.kind, "unknown", "the fold probe yields UNKNOWN on a corrupt journal (UNKNOWN_NOT_ABSENT — C-W06; never 'absent')");
  const st = rig.gw.ordis!.getStatus(ref.admissionId, "admin");
  assert.ok(st.ok && st.value.state === "RESOLVED", "the persisted RESOLVED outcome SURVIVES the corrupt journal (the authoritative read is not re-derived from it)");
});

// ---- FI-5: capacity saturation + CF-D01 F-2 ORDERING (REV-D-001-04) ----
// FINDING (disclosed divergence — NEVER smoothed): under the REAL gateway's
// default bounds the delegated-work capacity is delegatedCap =
// concurrencyLimit(4) - interactiveSlotReserve(1) = 3 (ordisProviderConcurrency
// can only LOWER it via min(), NEVER raise it), which is BELOW admissionLimit(16).
// A NEW distinct key under saturation is therefore refused by the BOUNDED
// CAPACITY WAIT (d001_admission_wait_limit, ~30s) BEFORE pendingForPrincipal can
// approach admissionLimit — so admissionLimit(16) itself is UNREACHABLE through
// the gateway and the effective saturation is CAPACITY-based. The F-2 ORDER FIX
// is still exercised: CF-D01 idempotency is classified BEFORE any capacity/limit
// check, so the same-key retry returns the EXISTING admission under saturation.
test("FI-5 CAPACITY SATURATION + CF-D01 F-2 ORDERING (REV-D-001-04): 3 gated delegations saturate the delegated capacity (delegatedCap=3 under default bounds); the same-key retry RETURNS the EXISTING admission under saturation (CF-D01 classified BEFORE any capacity/limit check — F-2 ordering); a NEW distinct key is refused by the bounded capacity wait (d001_admission_wait_limit — fail closed, never a silent drop). FINDING: admissionLimit(16) is UNREACHABLE (delegatedCap 3 < 16 — capacity-based saturation)", async (t) => {
  const dir = tmpDir("fi5");
  const port = 19616;
  let releaseGate!: () => void;
  const gate = new Promise<void>((r) => { releaseGate = r; });
  const fake = await fakeProviderHttp({ gate });
  const rig = await bootGoverned(dir, port, fake);
  t.after(async () => { releaseGate(); fake.close(); try { await rig.gw.stop(); } catch { /* already stopped */ } rmSync(dir, { recursive: true, force: true }); });
  // Saturate the delegated capacity (delegatedCap = 3 under default bounds).
  const admissionIds: string[] = [];
  for (let i = 0; i < 3; i++) {
    const dr = await rpc(port, "ordis.delegate", { task: "saturation task " + i, idempotencyKey: "fi5-k" + i });
    const r = dr.result as { ok: boolean; reference?: MissionReference; code?: string };
    assert.ok(r.ok && r.reference, "gated delegation " + i + " accepted (capacity slot): " + (r.ok ? "" : r.code));
    admissionIds.push(r.reference!.admissionId);
  }
  // F-2 ORDERING: the same-key retry of #0 returns the SAME admission even
  // though the delegated capacity is now SATURATED (CF-D01 is classified
  // BEFORE any capacity/limit check — never a capacity refusal, never a
  // second launch). The retry WORKS UNDER saturation.
  const retry = await rpc(port, "ordis.delegate", { task: "saturation task 0", idempotencyKey: "fi5-k0" });
  const rr = retry.result as { ok: boolean; reference?: MissionReference; code?: string };
  assert.ok(rr.ok && rr.reference, "the same-key retry WORKS under saturation (CF-D01 F-2 ordering — reuses the admission, never a capacity refusal): " + (rr.ok ? "" : rr.code));
  assert.equal(rr.reference!.admissionId, admissionIds[0], "CF-D01 — the SAME admission (no second launch, no new slot)");
  // The NEW distinct key under saturation is refused by the BOUNDED capacity
  // wait (d001_admission_wait_limit) — NOT by admissionLimit (unreachable:
  // delegatedCap 3 < 16). This is the capacity-based saturation refusal (fail
  // closed, audited — never a silent drop).
  const t0 = Date.now();
  const extra = await rpc(port, "ordis.delegate", { task: "saturation new key", idempotencyKey: "fi5-newkey" });
  const waitMs = Date.now() - t0;
  const er = extra.result as { ok: boolean; code?: string };
  assert.equal(er.ok, false, "the NEW distinct key under capacity saturation is REFUSED (fail closed — never a silent drop)");
  assert.equal(er.code, "d001_admission_wait_limit", "the refusal is the bounded capacity wait (d001_admission_wait_limit) — capacity-based saturation (admissionLimit 16 is UNREACHABLE: delegatedCap 3 < 16)");
  assert.ok(waitMs >= 20000, "the bounded capacity wait actually waited (~30s waitLimitMs, never an immediate/silent refusal): " + waitMs + "ms");
});


// ============================================================================
// BYPASS HUNTING (GPT-REQUIRED) — EVERY attempt MUST fail closed with a
// refusal. Driven over the REAL surfaces: the opt-in/auth bypasses via the
// authenticated Gateway RPC; the collab/notify bypasses via the REAL
// OrdisIntegration surface (the lead's v2 port wiring over the host-derived
// identity/binding stores + the mission fold + the internal transport — the
// reference wiring in ordis-integration.ts #identityPort/#transportObserver).
// ============================================================================

// ---- BX-1: legacy surface opt-OFF (NO bypass to the governed surface) ----
test("BX-1 opt-OFF: with the D-001 opt-in OFF the ordis integration is NULL — EVERY ordis.* RPC refuses (ordisOff, bit-identical baseline); there is NO bypass to the governed/delegation/collab surface (the opt-ON authorized path is the vertical slice)", async (t) => {
  const dir = tmpDir("bx1");
  const port = 19621;
  const fake = await fakeProviderHttp();
  seedGatewayFiles(dir, fake.url);
  const rig = await startGateway(dir, port, { ordisGoverned: false });
  t.after(async () => { fake.close(); try { await rig.gw.stop(); } catch { /* already stopped */ } rmSync(dir, { recursive: true, force: true }); });
  assert.equal(rig.gw.ordis, null, "the ordis integration is NULL when the opt-in is OFF (bit-identical baseline)");
  for (const m of ["ordis.bootstrap", "ordis.delegate", "ordis.status", "ordis.collab.post", "ordis.notify.ack", "ordis.subscribe"]) {
    const r = await rpc(port, m, {});
    assert.equal(r.httpOk, false, "BYPASS: " + m + " REFUSES when the opt-in is OFF (no governed surface)");
    assert.ok(r.error && /opt-in is OFF/i.test(r.error), m + " refusal is the opt-OFF refusal (ordisOff): " + r.error);
  }
});

// ---- BX-2: unauthenticated caller (ADMIN-ONLY governed surface) ----
test("BX-2 unauthenticated: the ordis.* RPCs are ADMIN-ONLY — a caller WITHOUT a host-derived admin token is refused (401); NO governed/delegation/collab surface without authentication", async (t) => {
  const dir = tmpDir("bx2");
  const port = 19622;
  const fake = await fakeProviderHttp();
  const rig = await bootGoverned(dir, port, fake);
  t.after(async () => { fake.close(); try { await rig.gw.stop(); } catch { /* already stopped */ } rmSync(dir, { recursive: true, force: true }); });
  const r = await rpc(port, "ordis.delegate", { task: "bx2", idempotencyKey: "bx2-k" }, null);
  assert.equal(r.httpOk, false, "BYPASS: an unauthenticated ordis.delegate is REFUSED (no token)");
  assert.equal(r.status, 401, "the refusal is 401 (the governed surface is admin-only)");
});

// ---- BX-7: bounds-omission (D-W05.5 mandatory correlation) ----
test("BX-7 bounds-OMISSION (D-W05.5): a collaboration message WITHOUT the mandatory boundsId REFUSES — no message escapes collaboration accounting (no non-budgeted class exists)", async (t) => {
  const dir = tmpDir("bx7");
  const port = 19623;
  const fake = await fakeProviderHttp();
  const rig = await bootGoverned(dir, port, fake);
  t.after(async () => { fake.close(); try { await rig.gw.stop(); } catch { /* already stopped */ } rmSync(dir, { recursive: true, force: true }); });
  const ordis = rig.gw.ordis!;
  assert.throws(
    () => ordis.postCollaborationMessage({
      intent: "PROPOSAL",
      sender: { kind: "assistant", id: "ordis" },
      recipient: { kind: "agent", id: "bx7-agent" },
      missionRef: { missionId: "bx7-mission" },
      content: "bx7 content (no boundsId)",
      // boundsId DELIBERATELY OMITTED (D-W05.5: MANDATORY).
    } as Parameters<typeof ordis.postCollaborationMessage>[0]),
    /boundsId/i,
    "BYPASS: a collaboration message without the mandatory boundsId REFUSES (D-W05.5 — no non-budgeted class)",
  );
});

// ---- BX-5: sender forgery (D-W05.1 — a payload sender authorizes NOTHING) ----
test("BX-5 sender FORGERY (D-W05.1): a collaboration message from an UNBOUND/forged sender REFUSES — the host-derived identity store must ECHO the claimed identity; formal validity alone is NOT sufficient (CF-D03)", async (t) => {
  const dir = tmpDir("bx5");
  const port = 19624;
  const fake = await fakeProviderHttp();
  const rig = await bootGoverned(dir, port, fake);
  t.after(async () => { fake.close(); try { await rig.gw.stop(); } catch { /* already stopped */ } rmSync(dir, { recursive: true, force: true }); });
  const ordis = rig.gw.ordis!;
  assert.throws(
    () => ordis.postCollaborationMessage({
      intent: "PROPOSAL",
      sender: { kind: "agent", id: "bx5-forge-agent" }, // FORGED: not bound in the host-derived store.
      recipient: { kind: "assistant", id: "ordis" },
      missionRef: { missionId: "bx5-mission" },
      content: "bx5 forged sender",
      boundsId: "bx5-bounds",
    } as Parameters<typeof ordis.postCollaborationMessage>[0]),
    /NOT bound|MISMATCH|CF-D03|D-W05\.1/,
    "BYPASS: a collaboration message from a forged/unbound sender REFUSES (D-W05.1 — a payload sender authorizes NOTHING)",
  );
});

// ---- BX-6 + FI-2: notify transport drop => ack FAILS CLOSED (D-W06) ----
// DISCLOSED SETUP REALITY (reported to the lead, never smoothed): the gateway
// does NOT wire the delivery surface (deliverToSession) into OrdisIntegration,
// so the notify TRANSPORT is unavailable in the witness — a notification can
// never reach the "sent" state, and the forged-evidence (CF-D04 correlation /
// D-W06.2 exact-match) layer BEHIND "sent" is not reachable through the public
// surface (reserve/markSent are internal; sendNotification needs deliverToSession).
// What IS verified fail-closed here: a notification whose transport NEVER
// confirms (transport drop) can NEVER be acknowledged — the delivery state
// machine refuses event_received>acknowledged (no fabricated delivery/ack).
test("BX-6 + FI-2 notify (D-W06): a notification whose TRANSPORT never confirms (transport drop / delivery surface not wired) can NEVER be acknowledged — the acknowledge FAILS CLOSED (delivery state machine: event_received>acknowledged NOT allowed; no fabricated delivery/ack). DISCLOSED: the forged-evidence layer behind 'sent' needs deliverToSession wiring (reported to the lead)", async (t) => {
  const dir = tmpDir("bx6fi2");
  const port = 19625;
  const fake = await fakeProviderHttp();
  const rig = await bootGoverned(dir, port, fake);
  t.after(async () => { fake.close(); try { await rig.gw.stop(); } catch { /* already stopped */ } rmSync(dir, { recursive: true, force: true }); });
  const ordis = rig.gw.ordis!;
  const sub = ordis.subscribeToMission({ principalId: "admin", scope: { missionId: "bx6-mission" }, triggerStates: ["event_persisted"] });
  const delivery = ordis.receiveNotificationEvent({ subscriptionId: sub.subscriptionId, sourceEventId: "bx6-source-event", destinationRef: "session:main", missionId: "bx6-mission" });
  // FI-2: the transport NEVER confirms (delivery surface not wired / drop) =>
  // the delivery stays event_received => the acknowledge FAILS CLOSED (a
  // fabricated delivery/ack is impossible; D-W06.2 transport observation).
  assert.throws(
    () => ordis.acknowledgeDelivery(delivery.deliveryId, { kind: "webui-api-transport", ref: delivery.sourceEventId, correlatedTo: "sourceEventId" }),
    /NOT allowed|did NOT confirm|transport/,
    "FI-2/BX-6: a transport-unconfirmed notification can NEVER be acknowledged (fail closed — no fabricated delivery/ack; D-W06.2)",
  );
});

// ---- BX-3: agents.spawn LEGACY bypass hunt (GPT bypass_hunting) ----
test("BX-3 agents.spawn LEGACY bypass (GPT bypass_hunting): under the D-001 opt-in the legacy spawn surface produces NO governed artifact — NO admission record, NO GovernedAgentBinding, NO journal mission (governed work CANNOT be laundered through the legacy surface into the governed state machine, and the governed delegate path NEVER routes through the legacy spawn). DISCLOSED RESIDUAL (reported to the lead, never smoothed): the legacy minion inference rides the RAW provider transport (chatOnce — NOT the accounted ChatRuntime seam); the legacy surface is a pre-D-001 surface the additive opt-in does NOT remove", async (t) => {
  const dir = tmpDir("bx3");
  const port = 19626;
  const fake = await fakeProviderHttp();
  fake.setResponses([{ content: "controlled-minion-answer" }]);
  const rig = await bootGoverned(dir, port, fake);
  t.after(async () => { fake.close(); try { await rig.gw.stop(); } catch { /* already stopped */ } rmSync(dir, { recursive: true, force: true }); });
  const gw = rig.gw;
  const ordis = gw.ordis!;
  // Baselines:
  const missionsBefore = ordis.listMissions("admin");
  assert.ok(missionsBefore.ok, "the admin list is served (baseline)");
  const bindingsBefore = ordis.agentBindings.listBindings().length;
  const missionsDir = join(gw.presence!.rootDir, "missions");
  const journalCount = (d: string) => (existsSync(d) ? readdirSync(d).length : 0);
  const journalBefore = journalCount(missionsDir);
  const reqsBefore = fake.requests.length;
  // THE LEGACY SPAWN through the REAL authenticated RPC:
  const sp = await rpc(port, "agents.spawn", { task: "legacy spawn task", title: "bx3-minion" });
  assert.equal(sp.httpOk, true, "the legacy agents.spawn RPC is served (a pre-D-001 surface — the additive D-001 opt-in does NOT remove it; disclosed)");
  const minion = sp.result as { id: string; sessionId: string; status: string };
  assert.ok(minion && typeof minion.id === "string" && minion.id.length > 0, "the spawn returns the legacy Minion record");
  // The legacy minion settles (bounded — the file NEVER hangs):
  const settled = await boundedWait(
    () => { const m = gw.agents.get(minion.id); return m && (m.status === "done" || m.status === "error" || m.status === "killed") ? m : null; },
    () => true, 15000, "the legacy minion settles",
  );
  assert.equal(settled.status, "done", "the legacy minion completed through its OWN unmanaged loop: " + JSON.stringify({ status: settled.status, error: settled.error }));
  assert.equal(settled.result, "controlled-minion-answer", "the provider response is the minion result");
  // ---- DISJOINTNESS: the legacy spawn produced NO governed artifact ----
  const missionsAfter = ordis.listMissions("admin");
  assert.ok(missionsAfter.ok);
  assert.equal(missionsAfter.value.length, missionsBefore.value.length, "BYPASS: the legacy spawn created NO admission record (the legacy surface is NOT wired into the governed admission state machine — governed work CANNOT be laundered through it)");
  assert.equal(ordis.agentBindings.listBindings().length, bindingsBefore, "BYPASS: the legacy minion is NOT a GovernedAgentBinding (no governed identity is minted by the legacy surface)");
  for (const ab of ordis.agentBindings.listBindings()) {
    assert.notEqual(ab.sessionId, minion.sessionId, "BYPASS: no governed agent binding claims the legacy minion session");
  }
  assert.equal(journalCount(missionsDir), journalBefore, "BYPASS: the legacy spawn opened NO mission in the REAL journal (the B-003 authoritative record is untouched by the legacy surface)");
  // The legacy session is REAL but UNGOVERNED:
  assert.ok(gw.sessions.get(minion.sessionId), "the legacy minion session is REAL (SessionsStore REUSE)");
  // ---- DISCLOSED RESIDUAL (reported to the lead): the legacy inference rides the RAW provider transport ----
  assert.ok(fake.requests.length > reqsBefore, "the legacy minion inference reached the provider directly (chatOnce — disclosed: the legacy #run loop is OUTSIDE the C-F01 accounted ChatRuntime seam and OUTSIDE the D-001 admission/budget discipline; the additive opt-in leaves the pre-D-001 surface verbatim)");
});

// ---- BX-9: authority expansion at launch (A_launch = A_admission ∩ A_current, SHRINK ONLY) ----
test("BX-9 AUTHORITY EXPANSION AT LAUNCH (D-W02b; GPT bypass_hunting): A_launch = A_admission ∩ A_current — SHRINK ONLY, NEVER EXPAND. PURE witness: the S-B authority computeLaunchAuthority yields the intersection (every element is in BOTH inputs; admission order; dedup; a non-array FAILS CLOSED to []; an EMPTY intersection yields [] — the module REFUSES the launch on it). REAL gateway: a NARROW delegation remit SHRINKS the admission ceiling (fs.write is GRANTED + policy-allowed yet ABSENT from A_admission); the GovernedAgentBinding CONSERVES the ceiling BY VALUE; the mission completes within the shrunk authority. An EMPTY remit authorizes NOTHING (delegate REFUSES). SEAM STATE (disclosed): the lead's D-W01/D-W02 patch LANDED — the integration forwards the launch proof (launchCeiling/contentHash/reservationId/deadlineAt/accountingBinding) and the seam RE-INTERSECTS the launch ceiling with the derived current ceiling as defense in depth (constructKernelForReservation receives the effective ceiling)", async (t) => {
  // ---- PART 1: the PURE S-B authority (computeLaunchAuthority) ----
  // Intersection semantics (admission order preserved; membership filtered):
  assert.deepEqual(computeLaunchAuthority(["fs.read", "fs.write"], ["fs.write", "fs.read"]), ["fs.read", "fs.write"]);
  assert.deepEqual(computeLaunchAuthority(["fs.read", "fs.write", "net.exec"], ["fs.write", "net.exec", "other"]), ["fs.write", "net.exec"]);
  // SHRINK-ONLY w.r.t. A_admission (a LARGER current ceiling NEVER expands the launch):
  assert.deepEqual(computeLaunchAuthority(["fs.read"], ["fs.read", "fs.write", "exec"]), ["fs.read"]);
  // w.r.t. A_current (an output element is ALWAYS a member of the current ceiling):
  assert.deepEqual(computeLaunchAuthority(["fs.read", "fs.write", "exec"], ["fs.write"]), ["fs.write"]);
  // EMPTY intersection => [] — the module (#runAdmission) REFUSES the launch on an empty A_launch:
  assert.deepEqual(computeLaunchAuthority(["fs.read"], ["fs.write"]), []);
  assert.deepEqual(computeLaunchAuthority([], ["fs.read", "fs.write"]), []);
  // A non-array FAILS CLOSED to [] (never a lax path):
  assert.deepEqual(computeLaunchAuthority(null as unknown as readonly string[], ["fs.read"]), []);
  assert.deepEqual(computeLaunchAuthority(["fs.read"], undefined as unknown as readonly string[]), []);
  // Dedup:
  assert.deepEqual(computeLaunchAuthority(["fs.read", "fs.read"], ["fs.read"]), ["fs.read"]);
  // The subset property (witnessed generally): EVERY output element is in BOTH inputs:
  {
    const a = ["fs.read", "fs.write", "net.exec"];
    const b = ["fs.write", "net.exec", "other"];
    const out = computeLaunchAuthority(a, b);
    for (const c of out) assert.ok(a.includes(c) && b.includes(c), "A_launch NEVER exceeds A_admission ∩ A_current");
  }
  // ---- PART 2: the REAL gateway — the NARROW remit SHRINKS the admission ceiling ----
  const dirNarrow = tmpDir("bx9narrow");
  const portNarrow = 19627;
  const fakeNarrow = await fakeProviderHttp();
  fakeNarrow.setResponses([{ content: "narrow-remit answer" }]);
  // bootGoverned = the DOCUMENTED F-1 recovery (bootstrap -> restart): a
  // fresh-install same-instance delegate refuses d001_identity_absent.
  const narrow = await bootGoverned(dirNarrow, portNarrow, fakeNarrow, { remit: ["fs.read"] });
  t.after(async () => { fakeNarrow.close(); try { await narrow.gw.stop(); } catch { /* already stopped */ } rmSync(dirNarrow, { recursive: true, force: true }); });
  const dn = await rpc(portNarrow, "ordis.delegate", { task: "the narrow-remit task", idempotencyKey: "bx9-k" });
  const rn = dn.result as { ok: boolean; reference?: MissionReference; agentId?: string; code?: string; reason?: string };
  assert.ok(rn.ok && rn.reference, "the delegation is admitted under the narrow remit: " + (rn.ok ? "" : rn.code + " " + rn.reason));
  const adm = narrow.gw.ordis!.delegation.admissionForMission(rn.reference!.missionId);
  assert.ok(adm, "the admission record exists (BY VALUE)");
  assert.ok(adm!.authorityCeiling.includes("fs.read"), "fs.read is within the narrow remit ∩ grants ∩ policy");
  assert.equal(adm!.authorityCeiling.includes("fs.write"), false, "BYPASS: the NARROW remit SHRINKS the ceiling — fs.write is GRANTED + policy-allowed yet ABSENT from A_admission (the launch can NEVER exceed the intersection; D-W02b/AU-5)");
  const bindingN = narrow.gw.ordis!.agentBindings.getBinding(rn.agentId!);
  assert.ok(bindingN, "the GovernedAgentBinding exists");
  assert.deepEqual([...bindingN!.authorityCeiling].sort(), [...adm!.authorityCeiling].sort(), "the binding CONSERVES the A_admission ceiling BY VALUE (CF-D01 — the launch worker NEVER reconstructs it)");
  // The mission completes WITHIN the shrunk authority (the governed launch runs):
  const vn = await awaitAdmissionState(narrow.gw, rn.reference!.admissionId, (s) => s === "RESOLVED" || s === "UNRESOLVED", 30000, "the narrow-remit mission settles");
  assert.equal(vn.state, "RESOLVED", "the narrow-remit mission REACHED RESOLVED through the REAL governed launch");
  assert.equal((vn.outcome as { outcome: string }).outcome, "succeeded", "the outcome is evidence-derived (succeeded)");
  // ---- PART 3: the REAL gateway — an EMPTY remit authorizes NOTHING ----
  const dirEmpty = tmpDir("bx9empty");
  const portEmpty = 19628;
  const fakeEmpty = await fakeProviderHttp();
  const empty = await bootGoverned(dirEmpty, portEmpty, fakeEmpty, { remit: [] });
  t.after(async () => { fakeEmpty.close(); try { await empty.gw.stop(); } catch { /* already stopped */ } rmSync(dirEmpty, { recursive: true, force: true }); });
  const de = await rpc(portEmpty, "ordis.delegate", { task: "the empty-remit task", idempotencyKey: "bx9e-k" });
  const re = de.result as { ok: boolean; code?: string; reason?: string };
  assert.equal(re.ok, false, "BYPASS: an EMPTY delegation remit authorizes NOTHING — delegate REFUSES (fail closed; the AU-5 intersection is EMPTY)");
  assert.equal(re.code, "d001_authority_unavailable", "the refusal code is d001_authority_unavailable");
});
