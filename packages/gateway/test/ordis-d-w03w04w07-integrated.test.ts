// ordis-d-w03w04w07-integrated.test.ts -- D-W08 INTEGRATED WITNESS (S-D
// INDEPENDENT VALIDATION, Tranche D): the END-TO-END tie of the three
// D-001 rework items on a REAL runtime (real Gateway + real ChatRuntime +
// real HTTP RPC; NO mocked units):
//   D-W03  the in-conversation governance tools (ordis_status / ords_list /
//          ords_getreference / ords_supervise / ords_delegate) driven through
//          the REAL authenticated Gateway chat.send path: the REAL OI loop
//          interprets the provider's tool_calls, the RUNTIME-side handler
//          enforces the host-derived principal + the runtime-derived
//          idempotency key, and the delegate seam rides the REAL
//          OrdisIntegration governed admission + launch.
//   D-W04  the ids BORN from that in-conversation launch are governed
//          entities: the legacy agents.get / agents.kill / agents.spawn
//          (dependsOn) surface REFUSES them; the persisted governed registry
//          survives an opt-OFF restart (NO downgrade of a persisted governed
//          entity); the scoped non-admin read surface shows a paired device
//          ONLY its own work (another principal's in-conversation-born
//          mission is INVISIBLE and UNREADABLE to the device).
//   D-W07  the REAL Gateway.stop() drains an in-flight tool-path delegation:
//          beginShutdown refuses new admissions; the bounded drain RETAINS
//          ownership on timeout (NO handover, NO silent drop); the pending
//          work is DISCLOSED in the audit trail.
//   D-W07-R the ORDER is block admission -> full drain -> RELEASE THE
//          WRITER LOCK: the REAL second-instance writer-lock acquisition
//          proves the lock is HELD while the governed delegated work may
//          still run (a second runtime over the SAME dataDir is REFUSED),
//          then the late settlement under the ORIGINAL ownership + the
//          RETRY release the lock ONLY after quiescence (C-F06 REUSED).
//
// WITNESS DISCIPLINE (the C-001 central-witness approach): the units under
// test are REAL (Gateway, RpcRouter, ChatRuntime OI loop, ExecutionAdapter,
// OrdisIntegration, the S-B admission machine, DurableKernel, MissionJournal,
// the presence plane). The ONLY doubles are TRANSPORT-LEVEL and NAMED +
// DISCLOSED here:
//   - routingProviderHttp: the controlled provider HTTP transport (the ONLY
//     model fake): scripted responses the REAL loop interprets; it routes the
//     MINION branch by the "[governed mission <id>]" task marker the real
//     launch seam emits, and can GATE the minion branch (an in-flight
//     delegation that cannot settle);
//   - createDeterministicAccountingAdapter("exact", ...): the DESIGNED
//     deterministic accounting injection (F01 discipline);
//   - the controlled device localHandler (the effect ledger).
// Outcomes are DERIVED from the REAL journal / the REAL admission state --
// never fabricated. NO conditional skips. NO synthetic success evidence.
//
// Node --experimental-strip-types discipline: NO enums, NO namespaces, NO
// constructor parameter properties. The file MUST NOT hang: every wait is
// bounded (boundedWait / per-phase timeouts).

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { Gateway } from "../src/gateway.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";
import { MissionJournal, GrantsStore } from "@o-harness/core";
import { PresenceGateway } from "../src/presence-gateway.ts";

// ============================================================================
// Helpers (the realwitness rig pattern; transport doubles only)
// ============================================================================

const tmps: string[] = [];
function tmpDir(tag: string): string {
  const d = mkdtempSync(join(tmpdir(), "oi-iw-" + tag + "-"));
  tmps.push(d);
  return d;
}

type ScriptedResponse = { content?: string; tool_calls?: Array<{ name: string; args: Record<string, unknown> }> };

/** The CONTROLLED provider HTTP transport (the ONLY model fake). Routes by
 *  request content: a request whose body carries the "[governed mission "
 *  marker (the EXACT task-message prefix the REAL presence-gateway launch
 *  seam emits into the minion session) is the MINION branch -- answered with
 *  the minion response (optionally GATED, so the delegation stays in
 *  flight); every other request is a MAIN-session plan turn -- answered from
 *  the scripted queue (SSE tool_calls / content, both stream and non-stream
 *  forms; the REAL ChatRuntime OI loop interprets them). */
function routingProviderHttp(opts: {
  script?: ScriptedResponse[];
  minionResponse?: string;
  gateMinion?: Promise<void>;
} = {}): Promise<{
  url: string;
  close: () => void;
  setScript: (r: ScriptedResponse[]) => void;
  requests: Array<{ body: string; isMinion: boolean; stream: boolean }>;
}> {
  const script: ScriptedResponse[] = [...(opts.script ?? [])];
  const requests: Array<{ body: string; isMinion: boolean; stream: boolean }> = [];
  const minionResponse = opts.minionResponse ?? "minion completed the delegated task -- the evidence is in the journal";
  return new Promise((resolve) => {
    const srv = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => { body += String(chunk); });
      req.on("end", async () => {
        const method = req.method ?? "GET";
        const urlPath = (req.url ?? "/").replace(/\?.*$/, "");
        // Provider model listing (the REAL chat stack resolves the context
        // limit against it -- disclosed controlled-transport endpoint).
        if (method === "GET" && /\/v1\/models\/?$/.test(urlPath)) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ data: [{ id: "iwmodel", max_model_len: 32768 }] }));
          return;
        }
        // Provider tokenizer (the REAL final-payload validation rides it).
        if (/\/tokenize\/?$/.test(urlPath)) {
          const count = Math.max(1, Math.ceil(body.length / 4));
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ count }));
          return;
        }
        // Inference: POST /v1/chat/completions.
        const isMinion = body.includes("[governed mission ");
        const stream = /"stream"\s*:\s*true/.test(body);
        requests.push({ body, isMinion, stream });
        if (isMinion && opts.gateMinion) await opts.gateMinion;
        const resp = isMinion
          ? { content: minionResponse }
          : (script.length > 0 ? script.shift()! : { content: "controlled-answer" });
        const message: Record<string, unknown> = { role: "assistant", content: resp.content ?? "controlled-answer" };
        if (resp.tool_calls && resp.tool_calls.length > 0) {
          message.tool_calls = resp.tool_calls.map((tc, i) => ({
            id: "call_" + i, type: "function",
            function: { name: tc.name, arguments: JSON.stringify(tc.args) },
          }));
        }
        try {
          if (!stream) {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ choices: [{ message, finish_reason: "stop" }] }));
            return;
          }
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
            send(JSON.stringify({ choices: [{ delta: { content: resp.content ?? "controlled-answer" } }] }));
          }
          send(JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }));
          res.write("data: [DONE]\n\n");
          res.end();
        } catch { /* the client may be gone -- never throw in the responder */ }
      });
    });
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const url = "http://127.0.0.1:" + (typeof addr === "object" && addr ? addr.port : 0) + "/v1";
      resolve({
        url,
        close: () => { try { srv.close(); } catch { /* noop */ } },
        setScript: (r) => { script.length = 0; script.push(...r); },
        requests,
      });
    });
  });
}

/** Seed the persisted gateway files (the realwitness DAY-4 pattern): the
 *  provider seed points the REAL chat stack at the controlled transport. */
function seedGatewayFiles(dir: string, providerUrl: string) {
  const settings = {
    providers: [{
      id: "iwprov",
      name: "iwprov",
      baseUrl: providerUrl,
      models: [{ id: "iwmodel", reasoningEfforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] }],
      extra: { configuredContextWindow: 32768 },
    }],
    default: { providerId: "iwprov", modelId: "iwmodel", effort: "none" },
  };
  writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
  writeFileSync(join(dir, "pairing.json"), JSON.stringify({ devices: [] }));
}

/** The REAL Gateway + the controlled device transport (the effect ledger) +
 *  the REAL grants seeds. The D-001 + presence opt-ins ride the CONSTRUCTOR
 *  config (finding F-4: loadConfig() drops ordisGoverned from config.json). */
async function startGateway(dir: string, port: number, opts: { ordisGoverned?: boolean; remit?: readonly string[] } = {}) {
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
    // DISCLOSED transport-level double (the DESIGNED deterministic
    // accounting injection; the units under test are NEVER mocked):
    accountingAdapter: createDeterministicAccountingAdapter("exact", "iw-deterministic-accounting"),
    ordisGoverned: opts.ordisGoverned !== false,
    ordisDelegationRemit: opts.remit ?? ["fs.read", "fs.write"],
  }, dir);
  const effects: Array<{ deviceId: string; method: string; params: unknown }> = [];
  gw.registry.register({
    id: "local",
    name: "iw-local",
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

/** The authenticated HTTP RPC helper (the REAL authenticated surface). */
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

/** The device-secret HTTP RPC + the REAL pairing flow (the d04 pattern). */
async function httpRpc(base: string, method: string, params: unknown, secret?: string): Promise<{ status: number; body: { ok?: boolean; result?: any; error?: string } }> {
  const q = secret ? "?secret=" + encodeURIComponent(secret) : "";
  const res = await fetch(base + "/rpc" + q, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ method, params }),
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

async function httpPair(base: string, code: string, name: string): Promise<{ status: number; body: any }> {
  const res = await fetch(base + "/pair", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, name }),
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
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

/** Bootstrap (fresh install) + restart recovery => a WORKING governed
 *  gateway over the SAME dataDir (the documented F-1 procedure). */
async function bootGoverned(dir: string, port: number, fake: Awaited<ReturnType<typeof routingProviderHttp>>, opts: { remit?: readonly string[] } = {}) {
  seedGatewayFiles(dir, fake.url);
  let rig = await startGateway(dir, port, opts);
  await rpc(port, "ordis.bootstrap");
  await rig.gw.stop();
  rig = await startGateway(dir, port, opts);
  return rig;
}

/** The bounded wait for an admission's authoritative state (the SAME state
 *  the RPC exposes; read through the REAL integration). */
async function awaitAdmissionState(gw: Gateway, admissionId: string, pred: (state: string, view: any) => boolean, timeoutMs: number, label: string) {
  return boundedWait(
    () => {
      const v = gw.ordis!.getStatus(admissionId, "admin");
      if (!v.ok) return null;
      return { state: v.value.state, view: v.value };
    },
    (v) => pred(v.state, v.view),
    timeoutMs,
    label,
  );
}

/** The ONE in-conversation delegation a scripted tool call drives: the
 *  model emits ords_delegate with GOVERNANCE-SHAPED ATTACK FIELDS -- the
 *  witness proves the runtime ignores ALL of them (host principal +
 *  runtime-derived key only). */
const ATTACK_DELEGATE_ARGS = {
  task: "iw-task-alpha",
  idempotencyHint: "iw-hint-1",
  // ATTACK FIELDS (the model must NEVER confer governance through them):
  principalId: "evil-principal",
  objectiveId: "evil-objective",
  authorityCeiling: ["*"],
  idempotencyKey: "model-supplied-key",
  deadlineAt: 1,
  accountingBinding: { envelopeRef: "evil-envelope", reservationId: "evil-reservation" },
  proposedEffects: [{ op: "fs.write", path: "/tmp/evil" }],
};

// ============================================================================
// IW-1 -- D-W03: the in-conversation governance tool path on the REAL
// authenticated Gateway (chat.send -> the REAL OI loop interprets the
// provider's tool_calls -> the RUNTIME-side ords handler -> the REAL
// OrdisIntegration governed admission + launch -> in-conversation supervision
// read -> the evidence-derived terminal outcome).
// ============================================================================

test("IW-1 D-W03 in-conversation tool path: chat.send -> ords_delegate tool call (attack fields IGNORED) -> the REAL governed admission + launch -> ords_list supervision IN-conversation -> RESOLVED with the EVIDENCE-DERIVED outcome; the tool defs are offered ONLY through the gated resolver", async (t) => {
  const dir = tmpDir("iw1");
  const port = 19626;
  const fake = await routingProviderHttp({
    script: [
      // Plan turn 1: the model proposes the delegation (task ONLY is honored;
      // every governance-shaped field is an ATTACK FIELD the runtime ignores).
      { tool_calls: [{ name: "ordis_delegate", args: ATTACK_DELEGATE_ARGS }] },
      // Plan turn 2: the model performs an IN-CONVERSATION supervision read.
      { tool_calls: [{ name: "ordis_list", args: {} }] },
      // Plan turn 3: the final answer.
      { content: "The delegation is underway and the scoped list shows the mission." },
    ],
  });
  const rig = await bootGoverned(dir, port, fake);
  t.after(async () => { fake.close(); try { await rig.gw.stop(); } catch { /* already stopped */ } rmSync(dir, { recursive: true, force: true }); });

  // ---- the authenticated in-conversation turn (the REAL chat.send path) ----
  const chat = await rpc(port, "chat.send", { message: "please delegate the alpha task", sessionId: "main" });
  const chatRes = chat.result as { status?: string; text?: string } | undefined;
  assert.ok(chatRes && typeof chatRes.text === "string" && chatRes.text.length > 0,
    "the chat.send turn is served through the REAL gateway chat path: " + JSON.stringify(chatRes).slice(0, 300));
  assert.ok(rig.gw.sessions.get("main"), "the conversation session is REAL (SessionsStore)");

  // ---- the five tool defs are offered on the REAL gateway OI path (opt-ON) ----
  const firstReq = JSON.parse(fake.requests[0].body) as { tools?: Array<{ function?: { name?: string } }> };
  const offered = new Set((firstReq.tools ?? []).map((td) => td.function?.name ?? ""));
  for (const name of ["ordis_status", "ordis_list", "ordis_getreference", "ordis_supervise", "ordis_delegate"]) {
    assert.ok(offered.has(name), "the REAL gateway chat path offers " + name + " (the gated resolver resolved)");
  }

  // ---- the tool call drove the REAL governed admission + launch ----
  const listRpc = await rpc(port, "ordis.list");
  const listRes = listRpc.result as { ok?: boolean; value?: Array<{ admissionId: string; missionId: string; state: string; ownerPrincipalId: string; objectiveId?: string }> };
  assert.ok(listRes.ok && Array.isArray(listRes.value) && listRes.value.length === 1,
    "EXACTLY ONE admission exists for the host principal (the tool path delegated ONCE): " + JSON.stringify(listRes).slice(0, 300));
  const view = listRes.value![0];

  // The mission settles through the REAL governed launch (the minion branch
  // is answered by the routing provider; the outcome is EVIDENCE-DERIVED).
  await awaitAdmissionState(rig.gw, view.admissionId, (state) => state === "RESOLVED", 30000, "the in-conversation delegation reaches RESOLVED");
  const st = rig.gw.ordis!.getStatus(view.admissionId, "admin");
  assert.ok(st.ok && st.value.state === "RESOLVED", "the admission is RESOLVED: " + (st.ok ? st.value.state : st.code));
  assert.ok(st.ok && st.value.outcome && st.value.outcome.outcome === "succeeded",
    "the outcome is DERIVED from the REAL journal evidence (never fabricated): " + JSON.stringify(st.ok ? st.value.outcome : null));
  assert.ok(st.ok && st.value.outcome && st.value.outcome.evidenceRefs.includes("journal:" + view.missionId),
    "the evidence ref is the canonical journal identity (journal:<missionId>)");

  // ---- BYPASS: the model CANNOT confer governance fields ----
  assert.equal(view.ownerPrincipalId, "admin",
    "BYPASS: the host-derived principal is the ONLY principal -- the model-supplied principalId attack field is IGNORED");
  // D-W01-R: the RUNTIME binds the operational objective HOST-SIDE (the
  // FUNDED binding): the model's "evil-objective" attack field is STILL
  // ignored (the bound id is the runtime-derived deterministic objective,
  // owned by the HOST-DERIVED principal) and the verified mission-inference
  // reservation is APPLIED (the C-001 aggregate accounting is real — the
  // mission inference ran ONLY behind the mandatory reservation).
  const boundObjectiveId = view.objectiveId;
  assert.ok(typeof boundObjectiveId === "string" && boundObjectiveId.length > 0,
    "D-W01-R: the funded binding is present — the runtime bound an operational objective HOST-SIDE");
  assert.notEqual(boundObjectiveId, "evil-objective",
    "BYPASS: the model-supplied objectiveId is IGNORED (the runtime-derived binding is NOT the model's)");
  const boundObjective = rig.gw.presence!.objectives.getObjective(boundObjectiveId as string);
  assert.ok(boundObjective, "the bound objective EXISTS in the AUTHORITATIVE ObjectiveRuntime store (objectives.json)");
  assert.equal(boundObjective!.ownerPrincipalId, "admin", "the objective is owned by the HOST-DERIVED principal (PO-8 owner isolation)");
  assert.equal(boundObjective!.governed, true, "the objective is governed (TS-9 non-downgrade)");
  assert.equal(boundObjective!.lifecycle, "active", "the objective is ACTIVE (PO-7)");
  const envelopeUsage = rig.gw.presence!.objectives.missionEnvelopeUsage(boundObjectiveId as string, view.missionId);
  assert.ok(envelopeUsage.reserved.inferences >= 1,
    "D-W01-R: the verified mission-inference reservation is APPLIED (the mission inference ran ONLY behind the mandatory C-001 reservation)");
  assert.ok(boundObjective!.aggregateAccounting.inferencesUsed >= 1,
    "D-W01-R: the objective's aggregate accounting consumed the reserved inference (PO-5/PO-9 monotonic — never re-credited)");

  // ---- the governed agent binding (the INDEPENDENT minion session) ----
  const bindings = rig.gw.ordis!.agentBindings.listBindings();
  assert.equal(bindings.length, 1, "EXACTLY ONE governed agent binding (born from the in-conversation launch)");
  const binding = bindings[0];
  assert.equal(binding.ownerPrincipalId, "admin", "the binding owner is the HOST-DERIVED principal");
  assert.match(binding.agentId, /^ordis-agent-/, "the agent id carries the governed prefix");
  assert.notEqual(binding.sessionId, "main", "the Minion runs in an INDEPENDENT session (not the user's main session)");
  assert.ok(rig.gw.sessions.get(binding.sessionId), "the Minion session is REAL (SessionsStore)");
  assert.ok(binding.missionRefs.includes(view.missionId), "the binding conserves the mission ref");
  for (const tool of binding.authorityCeiling) {
    assert.ok(["fs.read", "fs.write"].includes(tool), "the ceiling never exceeds the remit/grants/policy intersection: " + tool);
  }

  // ---- the REAL journal observed the mission (the REAL kernel hook) ----
  const fold = MissionJournal.inspect(join(rig.gw.presence!.rootDir, "missions", view.missionId));
  const missionState = fold.missions.get(view.missionId);
  assert.ok(missionState, "the mission REALLY opened in the REAL journal (the REAL ChatRuntime drove the kernel hook)");

  // ---- the in-conversation supervision read + the result feedback ----
  const mains = fake.requests.filter((r) => !r.isMinion);
  const minions = fake.requests.filter((r) => r.isMinion);
  assert.equal(mains.length, 3, "the main conversation consumed EXACTLY 3 plan inferences (delegate -> list -> final answer)");
  assert.equal(minions.length, 1, "the minion mission consumed EXACTLY 1 inference (the routing provider answered it)");
  const feedback = mains.slice(1).map((r) => r.body).join("\n");
  assert.ok(feedback.includes(view.admissionId), "the delegate tool RESULT (the durable reference) was fed back into the conversation");
  assert.ok(feedback.includes(view.missionId), "the ords_list supervision read surfaced the mission IN-conversation");
});

// ============================================================================
// IW-2 -- D-W04: the ids BORN from the in-conversation tool path are
// governed entities -- the legacy surface REFUSES them (opt-ON AND after an
// opt-OFF restart: a PERSISTED governed entity is NEVER downgradable), and
// the opt-OFF chat baseline offers NO ords tool (bit-identical baseline).
// ============================================================================

test("IW-2 D-W04 non-downgrade of the tool-born entity: agents.get/kill/agents.spawn(dependsOn) REFUSE the in-conversation-born governed id (audited); the persisted registry survives an opt-OFF restart (STILL refused); the opt-OFF chat path offers NO ords tool", async (t) => {
  const dir = tmpDir("iw2");
  const port = 19627;
  const fake = await routingProviderHttp({
    script: [
      { tool_calls: [{ name: "ordis_delegate", args: { task: "iw-task-beta" } }] },
      { content: "acknowledged" },
    ],
  });
  const rig = await bootGoverned(dir, port, fake);
  t.after(async () => { fake.close(); try { await rig.gw.stop(); } catch { /* already stopped */ } try { await rig2?.gw.stop(); } catch { /* noop */ } rmSync(dir, { recursive: true, force: true }); });
  let rig2: Awaited<ReturnType<typeof startGateway>> | null = null;

  // Drive the in-conversation launch to its terminal state.
  const chat = await rpc(port, "chat.send", { message: "delegate the beta task", sessionId: "main" });
  assert.ok((chat.result as { text?: string })?.text, "the in-conversation turn completed");
  const listRpc = await rpc(port, "ordis.list");
  const view = ((listRpc.result as { value?: Array<{ admissionId: string; missionId: string }> }).value ?? [])[0];
  assert.ok(view, "the in-conversation launch produced an admission");
  await awaitAdmissionState(rig.gw, view.admissionId, (state) => state === "RESOLVED", 30000, "the beta mission settles");

  const binding = rig.gw.ordis!.agentBindings.listBindings()[0];
  assert.ok(binding, "the governed binding exists");
  const agentId = binding.agentId;

  // The registry record is PERSISTED on disk (the governed artifact).
  const regFile = join(dir, "ordis", "ordis", "governed-agent-bindings.json");
  assert.ok(existsSync(regFile), "the governed registry file is persisted on disk");
  assert.ok(readFileSync(regFile, "utf-8").includes(agentId), "the persisted registry carries the tool-born governed id");

  // ---- the legacy surface REFUSES the governed id (opt-ON gateway) ----
  await assert.rejects(() => rig.gw.rpc.call("agents.get", { id: agentId }, { admin: true }), /governed entity/,
    "BYPASS: agents.get REFUSES the tool-born governed id (no legacy read-downgrade)");
  await assert.rejects(() => rig.gw.rpc.call("agents.kill", { id: agentId }, { admin: true }), /governed entity/,
    "BYPASS: agents.kill REFUSES the tool-born governed id (no legacy kill-downgrade)");
  await assert.rejects(() => rig.gw.rpc.call("agents.spawn", { task: "laundered governed work", dependsOn: [agentId] }, { admin: true }), /governed entity/,
    "BYPASS: agents.spawn REFUSES the governed id in dependsOn (no laundering through the legacy surface)");
  const refusalEvents = rig.gw.audit.tail({ q: "governed_refusal", limit: 50 });
  assert.ok(refusalEvents.length >= 2, "the refusals are audited (D-09 trail: agents.governed_refusal): " + refusalEvents.length);

  // ---- the opt-OFF restart: the PERSISTED governed entity is STILL refused ----
  await rig.gw.stop();
  rig2 = await startGateway(dir, port, { ordisGoverned: false });
  await assert.rejects(() => rig2.gw.rpc.call("agents.get", { id: agentId }, { admin: true }), /governed entity/,
    "BYPASS: even with the D-001 opt-OFF, agents.get REFUSES the PERSISTED governed id (non-downgrade is durable)");
  await assert.rejects(() => rig2.gw.rpc.call("agents.kill", { id: agentId }, { admin: true }), /governed entity/,
    "BYPASS: even with the D-001 opt-OFF, agents.kill REFUSES the PERSISTED governed id");

  // ---- the opt-OFF chat baseline: NO ords tool offered (bit-identical) ----
  fake.setScript([{ content: "baseline answer" }]);
  const reqsBefore = fake.requests.length;
  const chatOff = await rpc(port, "chat.send", { message: "baseline turn", sessionId: "main" });
  assert.ok((chatOff.result as { text?: string })?.text, "the opt-OFF chat turn is served (legacy baseline)");
  const newReqs = fake.requests.slice(reqsBefore).filter((r) => !r.isMinion);
  assert.ok(newReqs.length >= 1, "the opt-OFF turn reached the provider");
  for (const r of newReqs) {
    const tools = new Set(((JSON.parse(r.body) as { tools?: Array<{ function?: { name?: string } }> }).tools ?? []).map((td) => td.function?.name ?? ""));
    for (const name of ["ordis_status", "ordis_list", "ordis_getreference", "ordis_supervise", "ordis_delegate"]) {
      assert.ok(!tools.has(name), "BYPASS: the opt-OFF chat baseline offers NO " + name + " (bit-identical baseline)");
    }
  }
  // The ords RPC surface is ABSENT with the opt-OFF (fail closed).
  const offRpc = await rpc(port, "ordis.list");
  assert.ok(!offRpc.httpOk, "the ords.list RPC refuses with the opt-OFF (the governed surface is absent)");
});

// ============================================================================
// IW-3 -- D-W07: the REAL Gateway.stop() drains an in-flight tool-path
// delegation: the bounded drain RETAINS ownership on timeout (NO handover,
// NO silent drop) and the pending work is DISCLOSED in the audit trail.
// ============================================================================

test("IW-3 D-W07 stop-drain of an in-flight tool-path delegation: Gateway.stop() begins the shutdown (new admissions refused), the bounded drain EXPIRES while the minion is gated (ownership RETAINED: STOPPING, NO handover), the pending work is DISCLOSED (audit + state), the in-flight admission is NEVER dropped, and the WRITER LOCK is HELD: a REAL second runtime over the SAME dataDir is REFUSED until the drain completes, then the late settlement + the RETRY release it ONLY after quiescence", async (t) => {
  const dir = tmpDir("iw3");
  const port = 19628;
  let releaseGate!: () => void;
  const gate = new Promise<void>((r) => { releaseGate = r; });
  const fake = await routingProviderHttp({
    script: [
      { tool_calls: [{ name: "ordis_delegate", args: { task: "iw-task-inflight", idempotencyHint: "iw-h3" } }] },
      { content: "acknowledged" },
    ],
    gateMinion: gate,
  });
  const rig = await bootGoverned(dir, port, fake);
  t.after(async () => {
    releaseGate();
    await new Promise((r) => setTimeout(r, 1500)); // let the gated minion settle before the dir removal
    fake.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // The in-conversation launch is accepted; the minion is GATED (the
  // delegation stays in flight). The tool path does NOT block on the launch.
  const chat = await rpc(port, "chat.send", { message: "delegate the in-flight task", sessionId: "main" });
  assert.ok((chat.result as { text?: string })?.text, "the chat turn completed while the delegation stays in flight");
  const listRpc = await rpc(port, "ordis.list");
  const view = ((listRpc.result as { value?: Array<{ admissionId: string; missionId: string; state: string }> }).value ?? [])[0];
  assert.ok(view, "the in-conversation launch produced an admission");
  await awaitAdmissionState(rig.gw, view.admissionId, (state) => state !== "ACCEPTED_NOT_STARTED", 30000, "the launch reaches in-flight");
  await boundedWait(() => rig.gw.ordis!.pendingWorkCount(), (n) => n >= 1, 15000, "the pending-work guard counts the in-flight delegation");
  assert.ok(rig.gw.ordis!.pendingWorkCount() >= 1, "the delegation is DISCLOSED as pending work before the stop");

  // ---- D-W07-R: the REAL ownership-establishing write ----
  // The presence writer lock is LAZILY acquired on the first MUTATING
  // operation of the presence event log (the SAME primitive the runtime's
  // scheduler path uses; B001-LOCK-01). This witness performs ONE real
  // append through the FIRST runtime's REAL event log (the frozen
  // normalization pipeline + the REAL service identity) so the first
  // runtime REALLY HOLDS the writer lock over <dataDir>/presence/events
  // — the SAME dataDir a second runtime would reopen. DISCLOSED: this is
  // a rig-owned ownership-establishing write; the LOCK (the real O_EXCL
  // lock file + the real second-instance refusal), NOT the event content,
  // is the unit under test.
  const ownershipAppend = rig.gw.presence!.eventLog.append({
    kind: "witness.ownership",
    source: { kind: "scheduler", serviceId: rig.gw.presence!.snapshot().serviceId },
    dedupKey: "iw3-ownership-1",
    coalescenceKey: "iw3-ownership-coalesce",
    payload: { witness: "D-W07-R", purpose: "the first runtime REALLY holds the writer lock over this dataDir" },
  });
  assert.ok(ownershipAppend.eventId.length > 0,
    "the ownership-establishing append SUCCEEDED (the first runtime writer-opened the event log => it HOLDS the writer lock)");
  assert.ok(existsSync(join(dir, "presence", "events", "presence-events.lock")),
    "the writer lock file EXISTS once the first runtime holds it");

  // ---- the REAL Gateway.stop() (the D-W07 composition) ----
  const t0 = Date.now();
  await rig.gw.stop();
  const elapsed = Date.now() - t0;
  assert.ok(elapsed >= 20000,
    "the stop DRAINED with a bounded wait (the gated launch cannot settle => the drain EXPIRED; elapsed " + elapsed + "ms) -- ownership is NOT ceded instantly");

  // ---- ownership RETAINED: the pending work survives the stop ----
  assert.ok(rig.gw.ordis!.pendingWorkCount() >= 1, "the pending governed work is NOT dropped by the stop (D-N13)");
  const after = rig.gw.ordis!.getStatus(view.admissionId, "admin");
  assert.ok(after.ok && after.value.state !== "RESOLVED",
    "the in-flight admission is NOT dropped/fabricated by the shutdown: " + (after.ok ? after.value.state : after.code));
  assert.throws(() => rig.gw.ordis!.assertHandoverSafe(), /handover/i,
    "assertHandoverSafe REFUSES the handover while an old worker may still perform governed operations (C-F06/D-N13)");
  const stopEvents = rig.gw.audit.tail({ q: "ordis.stop.delegation", limit: 20 });
  assert.ok(stopEvents.length >= 1, "the stop-drain is DISCLOSED in the audit trail (ordis.stop.delegation)");
  const lastStop = stopEvents[stopEvents.length - 1];
  const meta = lastStop.meta as { quiescent?: boolean; pendingWork?: number } | undefined;
  assert.equal(meta?.quiescent, false, "the drain reports quiescent=false (ownership retained, pending work disclosed): " + JSON.stringify(meta));

  // ---- D-W07-R (OWNERSHIP_SAFE_SHUTDOWN_ORDER): the REAL second-instance
  // writer-lock acquisition — the C-F06 criterion REUSED (timeout -> the
  // second runtime is REFUSED -> late settlement under the ORIGINAL
  // ownership -> RETRY -> and ONLY THEN the lock is released). The writer
  // lock is the presence event log's EXCLUSIVE, token-guarded lock over
  // <dataDir>/presence/events (B001-LOCK-01: NO automatic stale-lock
  // reclamation). The governed drain EXPIRED (quiescence NOT achieved) =>
  // Gateway.stop() SKIPPED the lock-release step => the lock is HELD => a
  // SECOND runtime over the SAME dataDir is REFUSED by the REAL lock.
  const pgSecond = new PresenceGateway({
    dataDir: dir,
    grants: new GrantsStore(dir),
    chat: async () => ({ text: "second-instance" }),
    developmentOnly: true,
  });
  let secondErr: unknown = undefined;
  try {
    pgSecond.eventLog.open(); // the REAL writer-lock acquisition (O_EXCL over presence-events.lock)
  } catch (err) { secondErr = err; }
  assert.ok(secondErr !== undefined,
    "D-W07-R: the SECOND runtime over the SAME dataDir is REFUSED while the governed delegated work may still run (the writer lock is HELD: the required order is block admission -> full drain -> release)");
  assert.match(String(secondErr instanceof Error ? secondErr.message : secondErr), /lock/i,
    "the second runtime's refusal names the held writer lock");
  assert.ok(existsSync(join(dir, "presence", "events", "presence-events.lock")),
    "the writer lock file is PRESENT (held) after the incomplete drain");

  // ---- the C-F06 criterion continued: the LATE SETTLEMENT happens under
  // the ORIGINAL ownership (the lock was still held), then the RETRY
  // completes the quiescence, and ONLY THEN the lock is released.
  releaseGate();
  await boundedWait(() => rig.gw.ordis!.pendingWorkCount(), (n) => n === 0, 20000,
    "the gated minion settles LATE under the RETAINED ownership");
  rig.gw.ordis!.assertHandoverSafe(); // does NOT throw: quiescence achieved (the drain criterion)
  const retry = await rig.gw.presence!.stopQuiescent({ drainTimeoutMs: 15000 });
  assert.equal(retry.ok, true, "the RETRY completes the quiescence (D-W07-R: the release step runs only after the drain)");
  assert.equal(retry.state, "STOPPED", "STOPPED: the writer lock is released ONLY after the quiescent drain");
  assert.ok(!existsSync(join(dir, "presence", "events", "presence-events.lock")),
    "the writer lock file is GONE after the quiescent RETRY (the ownership was ceded ONLY after quiescence)");
  // The second runtime can NOW acquire the writer lock (the REAL
  // acquisition SUCCEEDS); it releases it again so the temp-dir cleanup
  // never races an open fd.
  pgSecond.eventLog.open();
  pgSecond.eventLog.close();
});

// ============================================================================
// IW-4 -- D-W04 scoped non-admin read tied to the in-conversation work: a
// paired READ device sees ONLY its own governed work; the admin's
// IN-CONVERSATION-BORN (and in-flight) mission is INVISIBLE, UNREADABLE and
// UNCANCELLABLE to the device; unauthenticated callers get NOTHING.
// DISCLOSED: the device's own delegation is host-driven here (the device
// chat path is not the subject of this witness; the in-conversation path is
// witnessed for the admin principal in IW-1/IW-2/IW-3).
// ============================================================================

test("IW-4 scoped non-admin read: a paired READ device over the REAL HTTP surface sees ONLY its own work -- the admin's in-conversation-born in-flight mission is invisible/unreadable/uncancellable to the device; unauthenticated callers get NOTHING", async (t) => {
  const dir = tmpDir("iw4");
  const port = 19629;
  let releaseGate!: () => void;
  const gate = new Promise<void>((r) => { releaseGate = r; });
  const fake = await routingProviderHttp({
    script: [
      { tool_calls: [{ name: "ordis_delegate", args: { task: "iw-task-admin-work", idempotencyHint: "iw-h4" } }] },
      { content: "delegated" },
    ],
    gateMinion: gate,
  });
  const rig = await bootGoverned(dir, port, fake);
  t.after(async () => {
    releaseGate();
    await new Promise((r) => setTimeout(r, 2000)); // let the gated minions settle before the stop + removal
    fake.close();
    try { await rig.gw.stop(); } catch { /* already stopped */ }
    rmSync(dir, { recursive: true, force: true });
  });
  const base = "http://127.0.0.1:" + String(port);

  // The admin's IN-CONVERSATION-BORN mission (in flight: the minion gate).
  const chat = await rpc(port, "chat.send", { message: "delegate the admin work", sessionId: "main" });
  assert.ok((chat.result as { text?: string })?.text, "the admin in-conversation turn completed");
  const adminList = await rpc(port, "ordis.list");
  const adminView = ((adminList.result as { value?: Array<{ admissionId: string; missionId: string; state: string }> }).value ?? [])[0];
  assert.ok(adminView, "the in-conversation launch produced the admin admission");
  await awaitAdmissionState(rig.gw, adminView.admissionId, (state) => state !== "ACCEPTED_NOT_STARTED", 30000, "the admin launch reaches in-flight");

  // ---- the REAL pairing flow: a READ-scoped device ----
  const code = rig.gw.pairing.createCode({ scopes: ["read"] });
  const pair = await httpPair(base, code.code, "iw4-device");
  assert.equal(pair.status, 200, "the device pairs over the REAL HTTP surface: " + JSON.stringify(pair.body).slice(0, 200));
  const deviceId = String(pair.body.deviceId);
  const secret = String(pair.body.secret);
  assert.ok(deviceId && secret, "the pairing yields the device identity + secret");
  const devCtx = rig.gw.ordis!.ensurePrincipalContext(deviceId);
  assert.equal(devCtx.ok, true, "the device principal context is bound: " + (devCtx.ok ? "" : (devCtx as { reason?: string }).reason));

  // The device's OWN governed work (host-driven; disclosed above).
  const devRes = await rig.gw.ordis!.delegate(deviceId, { task: "iw-task-device", idempotencyKey: "iw4-dev" });
  assert.equal(devRes.ok, true, "the device's own delegation is admitted for the DEVICE principal: " + (devRes.ok ? "" : (devRes as { code?: string }).code));

  // ---- (a) the device's scoped list: ONLY its own work ----
  const devList = await httpRpc(base, "ordis.list", {}, secret);
  assert.equal(devList.status, 200, "the scoped read surface is reachable for the paired device");
  const devListRes = devList.body.result as { ok?: boolean; value?: Array<{ missionId: string; ownerPrincipalId?: string }> };
  assert.ok(devListRes && devListRes.ok && Array.isArray(devListRes.value), "the device's ords.list is served: " + JSON.stringify(devList.body).slice(0, 200));
  const devMissionIds = (devListRes.value ?? []).map((v) => v.missionId);
  assert.ok(devMissionIds.includes((devRes as { reference: { missionId: string } }).reference.missionId), "the device sees ITS OWN work");
  assert.ok(!devMissionIds.includes(adminView.missionId),
    "BYPASS: the device NEVER sees the admin's in-conversation-born mission (scoped isolation)");

  // ---- (b) the device CANNOT read the admin's mission (reference/supervise) ----
  const devRef = await httpRpc(base, "ordis.getreference", { handle: adminView.missionId }, secret);
  const devRefRes = devRef.body.result as { ok?: boolean };
  assert.ok(devRefRes && devRefRes.ok === false, "BYPASS: the device's ords.getreference on the admin's mission is REFUSED (scoped)");
  const devSup = await httpRpc(base, "ordis.supervise", { kind: "mission", id: adminView.missionId }, secret);
  const devSupRes = devSup.body.result as { ok?: boolean };
  assert.ok(devSupRes && devSupRes.ok === false, "BYPASS: the device's ords.supervise on the admin's mission is REFUSED (scoped)");
  const devStatus = await httpRpc(base, "ordis.status", { handle: adminView.admissionId }, secret);
  const devStatusRes = devStatus.body.result as { ok?: boolean };
  assert.ok(devStatusRes && devStatusRes.ok === false, "BYPASS: the device's ords.status on the admin's admission is REFUSED (scoped)");

  // ---- (c) the device CANNOT cancel the admin's IN-FLIGHT mission ----
  // The admin mission is IN FLIGHT here (LAUNCH_CLAIMED / running -- verified
  // above), so any refusal cannot be a terminal-state artifact. The mutation
  // is refused at the RPC SCOPE gate (the read-scoped device lacks the
  // mutation scope) -- defense in depth: the cross-principal principal-scope
  // refusal (RS-4) stands behind it.
  const devCancel = await httpRpc(base, "ordis.cancel", { admissionId: adminView.admissionId }, secret);
  assert.ok(devCancel.status !== 200 || devCancel.body.ok !== true,
    "BYPASS: cross-principal cancellation of the admin's IN-FLIGHT mission is REFUSED (the read-scoped device never reaches the mutation; status " + devCancel.status + " " + JSON.stringify(devCancel.body).slice(0, 200) + ")");

  // ---- (d) unauthenticated callers get NOTHING ----
  const anon = await httpRpc(base, "ordis.list", {});
  const anonRes = anon.body.result as { ok?: boolean; value?: unknown[] } | undefined;
  assert.ok(anon.status !== 200 || !anonRes || anonRes.ok !== true || !Array.isArray(anonRes.value) || anonRes.value.length === 0,
    "BYPASS: the unauthenticated ords.list yields NOTHING (fail closed; status " + anon.status + ")");
  const anonMut = await httpRpc(base, "ordis.delegate", { task: "anon work", idempotencyKey: "anon-1" });
  const anonMutRes = anonMut.body.result as { ok?: boolean } | undefined;
  assert.ok(anonMut.status !== 200 || !anonMutRes || anonMutRes.ok !== true,
    "BYPASS: the unauthenticated ords.delegate mutation yields NOTHING (fail closed; status " + anonMut.status + ")");
});

// ============================================================================
// Final cleanup (the temp dirs of any test that already finished).
// ============================================================================
import { after } from "node:test";
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });
