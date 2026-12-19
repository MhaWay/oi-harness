// F-001 Tranche F — FASE 4: governed ingress for device-driven work (F-04)
// + host-mediated device-to-device interaction (F-05) + no implicit scope
// expansion across surfaces (F-N04) + isolation (F-CE-12 / D-N12).
//
// WITNESS DISCLOSURE: REAL primitives ONLY — the REAL Gateway (opt-ins
// deviceGoverned + presenceGoverned + ordisGoverned ON), REAL PairingStore,
// REAL GrantsStore, REAL device registry, REAL ToolBroker, REAL
// OrdisIntegration, REAL WebSockets (the real /api surface), REAL HTTP RPC,
// REAL durable stores. The ONLY double is the DETERMINISTIC model-provider
// HTTP transport (the SAME controlled-transport double the Tranche D/E
// witnesses use — DISCLOSED, transport_doubles: DISCLOSED; never presented
// as real-platform validation). Development-phase witness
// (real_platform_validation: NOT_PERFORMED).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { WebSocket } from "ws";
import { Gateway } from "../src/gateway.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";

const tmps: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "oh-f001-p4-")); tmps.push(d); return d; };

let active: Array<{ gw: Gateway; fake: { close: () => void } }> = [];
after(async () => {
  for (const r of active) { await r.gw.stop().catch(() => {}); r.fake.close(); }
  active = [];
  for (const d of tmps) rmSync(d, { recursive: true, force: true });
});

// ============================================================================
// The CONTROLLED provider HTTP transport (the ONLY model double; the SAME
// double the Tranche D/E witnesses use). `hold` GATES the main-session
// responses: a held request is answered ONLY when `release()` is called —
// the deterministic serialization-window construction of the F-04
// execution-time re-validation witness.
// ============================================================================
function providerHttp(opts: { content?: string; minionResponse?: string } = {}) {
  const content = opts.content ?? "controlled-answer";
  const minionResponse = opts.minionResponse ?? "phase4-minion-done";
  const requests: Array<{ body: string; isMinion: boolean }> = [];
  let hold = false;
  const held: Array<() => void> = [];
  const srv = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const urlPath = req.url ?? "";
      if (/\/v1\/models\/?$/.test(urlPath)) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "p4model", max_model_len: 32768 }] }));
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
      const respond = (respContent: string) => {
        try {
          const message: Record<string, unknown> = { role: "assistant", content: respContent };
          if (!stream) {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ choices: [{ message, finish_reason: "stop" }] }));
            return;
          }
          res.writeHead(200, { "content-type": "text/event-stream" });
          const send = (o: string) => { res.write("data: " + o + "\n\n"); };
          send(JSON.stringify({ choices: [{ delta: { content: respContent } }] }));
          send(JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }));
          res.write("data: [DONE]\n\n");
          res.end();
        } catch { /* the client may be gone -- never throw in the responder */ }
      };
      if (isMinion) { respond(minionResponse); return; }
      requests.push({ body, isMinion });
      if (hold) held.push(() => respond(content));
      else respond(content);
    });
  });
  return new Promise<{ url: string; close: () => void; requests: typeof requests; setHold: (v: boolean) => void; release: () => void; mainCount: () => number }>((resolvePromise) => {
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const url = "http://127.0.0.1:" + (typeof addr === "object" && addr ? addr.port : 0) + "/v1";
      resolvePromise({
        url,
        close: () => { try { srv.close(); } catch { /* noop */ } },
        requests,
        setHold: (v) => { hold = v; },
        release: () => { const list = held.splice(0); for (const fn of list) fn(); },
        mainCount: () => requests.filter((r) => !r.isMinion).length,
      });
    });
  });
}

/** Seed the persisted gateway files (the existing-witness DAY pattern). */
function seedGatewayFiles(dir: string, providerUrl: string) {
  const settings = {
    providers: [{
      id: "p4prov",
      name: "p4prov",
      baseUrl: providerUrl,
      models: [{ id: "p4model", reasoningEfforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] }],
      extra: { configuredContextWindow: 32768 },
    }],
    default: { providerId: "p4prov", modelId: "p4model", effort: "none" },
  };
  writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
  writeFileSync(join(dir, "pairing.json"), JSON.stringify({ devices: [] }));
}

let portSeq = 19979;
/** The REAL governed rig: deviceGoverned + presenceGoverned + ordisGoverned
 *  ON (the composition the F-04 ingress requires), bootstrapped + restarted
 *  (the documented F-1 procedure — a WORKING governed gateway over the SAME
 *  dataDir). */
async function upGoverned() {
  const dir = tmp();
  const fake = await providerHttp();
  const port = ++portSeq;
  seedGatewayFiles(dir, fake.url);
  const mk = () => new Gateway({
    port,
    host: "127.0.0.1",
    plugins: [],
    tls: "off",
    overlay: "off",
    token: "phase4-token",
    presenceGoverned: true,
    presenceOwnerPrincipalId: "admin",
    presenceOwnerAuthorizations: ["fs.read", "fs.write"],
    presencePrincipalPolicy: ["fs.read", "fs.write"],
    presenceMissionEnvelope: { inferences: 8 },
    // DISCLOSED transport-level double (the DESIGNED deterministic
    // accounting injection; the units under test are NEVER mocked):
    accountingAdapter: createDeterministicAccountingAdapter("exact", "phase4-deterministic-accounting"),
    ordisGoverned: true,
    ordisDelegationRemit: ["fs.read", "fs.write"],
    deviceGoverned: true,
  }, dir);
  let gw = mk();
  await gw.start();
  await rpc(port, "ordis.bootstrap", {}, "phase4-token");
  await gw.stop();
  gw = mk();
  await gw.start();
  active.push({ gw, fake });
  return { gw, fake, port, dir };
}

/** RPC as admin (HTTP token surface — the REAL authenticated surface). */
async function rpc(port: number, method: string, params: Record<string, unknown> = {}, token = "phase4-token") {
  const headers: Record<string, string> = { "content-type": "application/json", connection: "close" };
  if (token) headers.authorization = "Bearer " + token;
  const res = await fetch("http://127.0.0.1:" + port + "/rpc", { method: "POST", headers, body: JSON.stringify({ method, params }) });
  const body = await res.json().catch(() => ({})) as { ok?: boolean; result?: unknown; error?: unknown };
  return { status: res.status, httpOk: Boolean(body && body.ok), result: body?.result, error: body?.error };
}

/** RPC as admin over a fresh WS (the f001 rig pattern). */
function callWs(port: number, token: string) {
  return (method: string, params: unknown): Promise<any> => new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?token=" + token);
    const id = "f001p4-" + Math.random().toString(36).slice(2);
    const timer = setTimeout(() => { s.close(); rejectPromise(new Error("rpc timeout " + method)); }, 30_000);
    s.on("open", () => s.send(JSON.stringify({ type: "rpc:req", id, method, params })));
    s.on("message", (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as { type?: string; id?: string; result?: unknown; error?: unknown };
      if (m.type !== "rpc:res" || m.id !== id) return;
      clearTimeout(timer); s.close();
      if (m.error !== undefined) rejectPromise(new Error(String(m.error)));
      else resolvePromise(m.result);
    });
    s.on("error", (e: Error) => { clearTimeout(timer); rejectPromise(e); });
  });
}

/** Open an /api WebSocket authenticated through a device secret. */
function deviceSocket(port: number, secret: string): Promise<WebSocket> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?secret=" + encodeURIComponent(secret));
    const timer = setTimeout(() => { try { s.close(); } catch { /* noop */ } rejectPromise(new Error("device socket open timeout")); }, 8000);
    s.on("open", () => { clearTimeout(timer); resolvePromise(s); });
    s.on("error", (e: Error) => { clearTimeout(timer); rejectPromise(e); });
  });
}

/** Open an /api WebSocket that ANSWERS every incoming device-bound RPC with
 *  `handler` (the REAL target of a device-to-device dispatch). */
function deviceResponder(port: number, secret: string, handler: (method: string, params: unknown) => unknown): Promise<WebSocket> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?secret=" + encodeURIComponent(secret));
    const timer = setTimeout(() => { try { s.close(); } catch { /* noop */ } rejectPromise(new Error("responder open timeout")); }, 8000);
    s.on("open", () => { clearTimeout(timer); resolvePromise(s); });
    s.on("message", (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as { type?: string; id?: string; method?: string; params?: unknown };
      if (m.type !== "rpc:req" || typeof m.id !== "string") return;
      let result: unknown; let error: string | undefined;
      try { result = handler(m.method ?? "", m.params); } catch (e) { error = String(e instanceof Error ? e.message : e); }
      s.send(JSON.stringify(error !== undefined ? { type: "rpc:res", id: m.id, error } : { type: "rpc:res", id: m.id, result }));
    });
    s.on("error", (e: Error) => { clearTimeout(timer); rejectPromise(e); });
  });
}

/** Send one RPC over an OPEN socket; resolve with the result, reject with
 *  the error the gateway sent. */
function rpcOver(ws: WebSocket, method: string, params: unknown, timeoutMs = 30_000): Promise<any> {
  return new Promise((resolvePromise, rejectPromise) => {
    const id = "f001p4-" + Math.random().toString(36).slice(2);
    const timer = setTimeout(() => { try { ws.close(); } catch { /* noop */ } rejectPromise(new Error("rpc timeout " + method)); }, timeoutMs);
    const onMessage = (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as { type?: string; id?: string; result?: unknown; error?: unknown };
      if (m.type !== "rpc:res" || m.id !== id) return;
      clearTimeout(timer);
      ws.off("message", onMessage);
      if (m.error !== undefined) rejectPromise(new Error(String(m.error)));
      else resolvePromise(m.result);
    };
    ws.on("message", onMessage);
    ws.send(JSON.stringify({ type: "rpc:req", id, method, params }));
  });
}

/** Pair through the REAL flow: pairing.create (admin) + /pair redeem. */
async function pair(port: number, scopes: string[], name = "f001-device"): Promise<{ deviceId: string; secret: string }> {
  const code = await callWs(port, "phase4-token")("pairing.create", { kind: "remote", scopes });
  const res = await fetch("http://127.0.0.1:" + port + "/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: code.code, name }) });
  const j = await res.json() as { ok: boolean; deviceId?: string; secret?: string; error?: string };
  assert.ok(j.ok, "pair redeem: " + JSON.stringify(j));
  return { deviceId: j.deviceId!, secret: j.secret! };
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

/** The audit trail search (the REAL AuditStore tail). */
function auditText(gw: Gateway, q: string): string {
  try {
    return JSON.stringify(gw.audit.tail({ q, limit: 300 }));
  } catch { return ""; }
}

/** Register a plain REMOTE target device in the REAL registry (the A->B
 *  target without a local handler). */
function registerRemoteDevice(gw: Gateway, id: string): void {
  gw.registry.register({ id, name: id, kind: "remote", status: "connected", capabilities: ["tools"], connectedAt: Date.now(), lastSeen: Date.now() });
}

// ============================================================================
// F-04 — the device->Ordis request traverses the UNIFIED governed ingress.
// ============================================================================

test("F-04 (witness): a device->Ordis request traverses the UNIFIED governed ingress — the principal resolves from the pairing and the turn rides the principal's OWN core context (the caller-supplied sessionId authorizes NOTHING)", async () => {
  const { gw, fake, port } = await upGoverned();
  assert.ok(gw.ordis, "the D-001 assembly is present");
  assert.ok(gw.governedDevices, "the governed device surface is composed (deviceGoverned ON)");
  const a = await pair(port, ["read", "write"]);
  const ws = await deviceSocket(port, a.secret);
  fake.requests.length = 0;
  const res = await rpcOver(ws, "chat.send", { governed: true, sessionId: "main", message: "phase4-ingress-witness alpha" });
  assert.ok(res && typeof res.text === "string" && res.text.length > 0, "the governed turn returns the model answer: " + JSON.stringify(res));
  assert.ok(fake.mainCount() >= 1, "the turn traversed the REAL governed cognitive path (the provider transport received the request)");
  // the conversational context is the principal's OWN governed core context
  // (runtime-resolved through the EXISTING principal-context binding); the
  // caller-supplied sessionId "main" is NEVER used for a governed turn.
  const bound = gw.ordis!.ensurePrincipalContext(a.deviceId);
  assert.ok(bound.ok, "the device principal binds: " + JSON.stringify(bound));
  const ccs = bound.ok ? bound.value.coreContextSessionId : "";
  const entCcs = JSON.stringify(gw.sessions.get(ccs)?.entries ?? []);
  assert.ok(entCcs.includes("phase4-ingress-witness alpha"), "the conversation history lands in the device principal's OWN core context");
  const entMain = JSON.stringify(gw.sessions.get("main")?.entries ?? []);
  assert.ok(!entMain.includes("phase4-ingress-witness alpha"), "the caller-supplied sessionId 'main' is NEVER used for a governed turn");
  ws.close();
});

test("F-04 (refusal): a REVOKED device with an OPEN connection gets NO governed turn (use-time re-derivation; F-CE-17 / F-S04)", async () => {
  const { gw, port } = await upGoverned();
  const a = await pair(port, ["read", "write"]);
  const ws = await deviceSocket(port, a.secret);
  // the FIRST governed turn is admitted (the pairing is current).
  const ok1 = await rpcOver(ws, "chat.send", { governed: true, sessionId: "main", message: "phase4-pre-revocation" });
  assert.ok(ok1 && typeof ok1.text === "string", "the pre-revocation governed turn runs");
  // the host revokes the device TERMINALLY.
  const rev = await callWs(port, "phase4-token")("pairing.revoke", { id: a.deviceId });
  assert.ok(rev, "the revocation is accepted");
  // the SAME OPEN connection now gets NO governed operation (fail closed).
  await assert.rejects(rpcOver(ws, "chat.send", { governed: true, sessionId: "main", message: "phase4-post-revocation" }), (e: Error) => /REVOKED/i.test(e.message), "a revoked device is refused at use time even over the open connection");
  ws.close();
});

test("F-04 (execution-time re-validation): a pairing revoked AFTER admission but BEFORE cognitive acquisition REFUSES the queued turn — ZERO provider requests under the stale authority", async () => {
  const { gw, fake, port } = await upGoverned();
  const a = await pair(port, ["read", "write"]);
  const ws = await deviceSocket(port, a.secret);
  // GATE the provider: the first main-session response is held until the
  // test releases it -- the deterministic serialization-window construction.
  fake.setHold(true);
  // turn ONE: admitted + reached the provider (the session chain is held).
  const p1 = rpcOver(ws, "chat.send", { governed: true, sessionId: "main", message: "phase4-race-one" });
  await boundedWait(() => (fake.mainCount() >= 1 ? true : null), (v) => v === true, 15_000, "turn one reaches the provider");
  // turn TWO: admitted (the pairing is STILL current) and queued behind
  // turn ONE on the per-session serialization chain.
  const p2 = rpcOver(ws, "chat.send", { governed: true, sessionId: "main", message: "phase4-race-two" });
  await boundedWait(() => (gw.governedDevices!.inFlightCount(a.deviceId) === 2 ? true : null), (v) => v === true, 15_000, "both turns admitted (the bounded window shows 2)");
  // the host revokes the device WHILE turn TWO waits on the chain.
  await callWs(port, "phase4-token")("pairing.revoke", { id: a.deviceId });
  await boundedWait(() => { const rec = gw.pairing.get(a.deviceId); return rec && rec.revokedAt ? rec : null; }, (rec) => !!rec.revokedAt, 15_000, "the revocation is durable");
  // release turn ONE; turn TWO now crosses its execution-time re-validation.
  fake.release();
  const r1 = await p1;
  assert.ok(r1 && typeof r1.text === "string", "turn ONE completes (it was legitimately admitted before the revocation)");
  // turn TWO REFUSES at cognitive acquisition (the device pairing is NOT
  // current; F-04/F-CE-09; fail closed) -- and it acquired NOTHING.
  await assert.rejects(p2, (e: Error) => /cognitive acquisition/i.test(e.message) && /REVOKED/i.test(e.message), "the queued turn is refused at cognitive acquisition");
  assert.equal(fake.mainCount(), 1, "ZERO provider requests under the stale authority (no cognitive acquisition)");
  ws.close();
});

// ============================================================================
// F-05 — the device->device call through the HOST is scoped at BOTH ends
// and AUDITED (the call, never only the refusals).
// ============================================================================

test("F-05 (witness): the A->B call is AUDITED at BOTH ends (caller + target + capability) and the success path carries the audit; a revoked grant refuses BEFORE execution", async () => {
  const { gw, port } = await upGoverned();
  const a = await pair(port, ["read", "write"], "f001-src");
  const b = await pair(port, ["read", "write"], "f001-tgt");
  const bws = await deviceResponder(port, b.secret, (method, params) => ({ echoed: method, params }));
  // B offers the tool through the REAL ToolBroker + the REAL grant.
  gw.tools.offer(b.deviceId, [{ name: "t1" }]);
  gw.grants.grant(b.deviceId, "t1");
  const aws = await deviceSocket(port, a.secret);
  const result = await rpcOver(aws, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: { n: 1 } });
  assert.ok(result && result.echoed === "tool.invoke", "the governed A->B dispatch reaches the target: " + JSON.stringify(result));
  // the SUCCESSFUL call is audited with BOTH ends (the authenticated caller
  // identity + the target + the capability the typed resolution established).
  const auditSuccess = auditText(gw, "device.governed_call");
  assert.ok(auditSuccess.length > 2, "the audit trail is present");
  assert.ok(auditSuccess.includes(a.deviceId) && auditSuccess.includes(b.deviceId), "the audit carries BOTH ends (caller + target): " + auditSuccess.slice(0, 400));
  assert.ok(auditSuccess.includes("invoked"), "the audit records the delivered outcome");
  // the host revokes the grant -> the NEXT call refuses BEFORE execution.
  assert.equal(gw.grants.revoke(b.deviceId, "t1"), true);
  await assert.rejects(rpcOver(aws, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: { n: 2 } }), (e: Error) => /grant/i.test(e.message), "the revoked grant refuses the call");
  assert.ok(auditText(gw, "device.governed_ab_refused").includes(b.deviceId), "the refusal is audited too");
  aws.close(); bws.close();
});

test("F-05 (refusal): a revoked or unregistered target is NEVER substituted (EI-8(c)) — the call REFUSES citing the target", async () => {
  const { gw, port } = await upGoverned();
  const a = await pair(port, ["read", "write"], "f001-src2");
  const b = await pair(port, ["read", "write"], "f001-tgt2");
  const bws = await deviceResponder(port, b.secret, (method) => ({ echoed: method }));
  gw.tools.offer(b.deviceId, [{ name: "t1" }]);
  gw.grants.grant(b.deviceId, "t1");
  const aws = await deviceSocket(port, a.secret);
  const ok = await rpcOver(aws, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: {} });
  assert.ok(ok && ok.echoed === "tool.invoke", "the control call reaches the target");
  // the target is REVOKED -> the call refuses (element 6; never substituted).
  await callWs(port, "phase4-token")("pairing.revoke", { id: b.deviceId });
  await assert.rejects(rpcOver(aws, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: {} }), (e: Error) => /REVOKED/i.test(e.message), "a revoked target is refused (element 6)");
  // the target is UNREGISTERED -> the call refuses (an absent target is
  // NEVER substituted by another device or by a local fallback).
  gw.registry.remove(b.deviceId);
  await assert.rejects(rpcOver(aws, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: {} }), (e: Error) => /NOT registered/i.test(e.message) && e.message.includes(b.deviceId), "an unregistered target is refused, citing the target");
  aws.close(); bws.close();
});

// ============================================================================
// F-N04 — no implicit scope expansion across surfaces.
// ============================================================================

test("F-N04: a grant NEVER elevates a device above its paired-scope ceiling; an authorization over one device's tool NEVER transfers to another device's tool", async () => {
  const { gw, port } = await upGoverned();
  const a = await pair(port, ["read", "write"], "f001-n04-a");
  const b = await pair(port, ["read", "write"], "f001-n04-b");
  const c = await pair(port, ["read"], "f001-n04-c"); // READ-ONLY ceiling
  const bws = await deviceResponder(port, b.secret, (method) => ({ echoed: method }));
  gw.tools.offer(b.deviceId, [{ name: "t1" }]);
  gw.grants.grant(b.deviceId, "t1");
  registerRemoteDevice(gw, c.deviceId);
  const aws = await deviceSocket(port, a.secret);
  const cws = await deviceSocket(port, c.secret);
  // (1) the grant NEVER elevates: C is READ-ONLY; device.tools.call maps to
  // "write" -> the typed ceiling refuses EVEN THOUGH the grant on the
  // target is present (a grants entry is a permission WITHIN the ceiling).
  await assert.rejects(rpcOver(cws, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: {} }), (e: Error) => /scope/i.test(e.message), "a read-only device is refused by the typed ceiling even with a grant on the target");
  // (2) the authorized control: A (write) with the grant on the target => admitted.
  const okA = await rpcOver(aws, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: {} });
  assert.ok(okA && okA.echoed === "tool.invoke", "the authorized source with the grant is admitted: " + JSON.stringify(okA));
  // (3) NO cross-device transfer: A's authorization over B's tool NEVER
  // transfers to C's tool (the grant is tied to the TARGET device; C has
  // NO grant -> refusal; no implicit expansion).
  await assert.rejects(rpcOver(aws, "device.tools.call", { deviceId: c.deviceId, tool: "t1", args: {} }), (e: Error) => /grant/i.test(e.message), "an authorization over one device's tool NEVER transfers to another device's tool");
  aws.close(); cws.close(); bws.close();
});

test("F-N04 (structural): the device seams carry NO cognitive-runtime reference and NO channel-binding vocabulary — a device surface resolves ONLY the pairing/registry/grants vocabularies", () => {
  const surfaceSrc = readFileSync(new URL("../src/ordis-device-surface.ts", import.meta.url), "utf-8");
  const ambientSrc = readFileSync(new URL("../src/ordis-ambient-presence.ts", import.meta.url), "utf-8");
  for (const [name, src] of [["ordis-device-surface.ts", surfaceSrc], ["ordis-ambient-presence.ts", ambientSrc]] as const) {
    assert.ok(!/ChatRuntime/.test(src), name + ": NO ChatRuntime reference (a device NEVER invokes the cognitive runtime directly)");
    assert.ok(!/from "\.\/chat/.test(src), name + ": NO import of the chat runtime module");
    assert.ok(!/channelBindings|ordis-channels|ordis-pairing/.test(src), name + ": NO channel-binding vocabulary (no cross-surface scope transfer; F-N04)");
    assert.ok(!/SessionsStore|createIdentity/.test(src), name + ": NO second identity/session store (the SAME principal/core anchor; central_authority)");
  }
  // the typed resolution resolves ONLY the FOUR DISTINCT vocabularies from
  // the EXISTING records (pairing / registry / grants) — the surface holds
  // NO identity state of its own.
  assert.ok(/resolveAuthority/.test(surfaceSrc) && /resolveDeviceToDevice/.test(surfaceSrc), "the typed A->B resolution lives on the device surface (F-S02 phase 2)");
});

// ============================================================================
// F-CE-12 / D-N12 — isolation BEFORE data acquisition.
// ============================================================================

test("F-CE-12 (isolation): a second device attempting the first device's conversational context is RESOLVED through its OWN anchor; the other principal's governed history is REFUSED", async () => {
  const { gw, port } = await upGoverned();
  const a = await pair(port, ["read", "write"], "f001-iso-a");
  const b = await pair(port, ["read", "write"], "f001-iso-b");
  const bindA = gw.ordis!.ensurePrincipalContext(a.deviceId);
  const bindB = gw.ordis!.ensurePrincipalContext(b.deviceId);
  assert.ok(bindA.ok && bindB.ok, "both principals bind through the SAME ONE Ordis integration");
  const ccsA = bindA.ok ? bindA.value.coreContextSessionId : "";
  const ccsB = bindB.ok ? bindB.value.coreContextSessionId : "";
  assert.ok(ccsA && ccsB && ccsA !== ccsB, "the two devices resolve to SEPARATE core contexts (no shared principal)");
  const entABefore = JSON.stringify(gw.sessions.get(ccsA)?.entries ?? []);
  // B attempts the governed turn naming A's context id: the runtime
  // RESOLVES B's OWN context (the caller-supplied sessionId authorizes
  // NOTHING) -- A's context is UNTOUCHED.
  const bws = await deviceSocket(port, b.secret);
  const rB = await rpcOver(bws, "chat.send", { governed: true, sessionId: ccsA, message: "phase4-cross-attempt iso" });
  assert.ok(rB && typeof rB.text === "string", "B's governed turn runs through B's OWN anchor");
  const entB = JSON.stringify(gw.sessions.get(ccsB)?.entries ?? []);
  assert.ok(entB.includes("phase4-cross-attempt iso"), "the cross-attempt turn ran in B's OWN context (the binding wins)");
  assert.equal(JSON.stringify(gw.sessions.get(ccsA)?.entries ?? []), entABefore, "A's context is UNTOUCHED by B's cross-attempt");
  // the governed history of another principal is REFUSED (D-W04-R
  // preserved; the legacy surface NEVER acquires a governed context).
  await assert.rejects(rpcOver(bws, "chat.history", { sessionId: ccsA }), (e: Error) => /governed session/i.test(e.message), "another principal's governed history is REFUSED");
  bws.close();
});

test("F-CE-12 (isolation): a governed device resolves ONLY its OWN grant set — a foreign device id is REFUSED (isolation BEFORE data acquisition)", async () => {
  const { gw, port } = await upGoverned();
  const a = await pair(port, ["read", "write"], "f001-iso-gr-a");
  const b = await pair(port, ["read", "write"], "f001-iso-gr-b");
  gw.grants.grant(a.deviceId, "toolA");
  gw.grants.grant(b.deviceId, "toolB");
  const bws = await deviceSocket(port, b.secret);
  // the UNscoped list returns ONLY the caller's OWN grants (never the fleet).
  const own = await rpcOver(bws, "grants.list", {});
  const ownText = JSON.stringify(own);
  assert.ok(ownText.includes("toolB"), "the device sees its OWN grant");
  assert.ok(!ownText.includes("toolA"), "the device NEVER sees another device's grant");
  // an EXPLICIT foreign device id is REFUSED (audited; fail closed).
  await assert.rejects(rpcOver(bws, "grants.list", { deviceId: a.deviceId }), (e: Error) => /F-CE-12/i.test(e.message), "a foreign device id is REFUSED (isolation BEFORE data acquisition)");
  assert.ok(auditText(gw, "grants.isolation_refused").includes(a.deviceId), "the isolation refusal is audited");
  // the HOST is NOT degraded: the admin surface keeps the full baseline.
  const admin = await rpc(port, "grants.list", {});
  assert.ok(admin.httpOk, "the admin grants.list keeps working");
  const adminText = JSON.stringify(admin.result);
  assert.ok(adminText.includes("toolA") && adminText.includes("toolB"), "the admin surface is NOT degraded (central_authority)");
  bws.close();
});

test("F-CE-12 (isolation): missions are principal-scoped — another principal's mission is NEVER visible from a device surface (the SAME Ordis identity serves all surfaces)", async () => {
  const { gw, port } = await upGoverned();
  const a = await pair(port, ["read", "write"], "f001-iso-m-a");
  const b = await pair(port, ["read", "write"], "f001-iso-m-b");
  // seed the persisted grants the AU-5 ceiling intersects (the SAME
  // seeding the Tranche D witness rig uses: currentGrants is one of the
  // FOUR intersection inputs -- an EMPTY grant set => EMPTY ceiling =>
  // the delegation REFUSES fail closed).
  gw.registry.register({ id: "local", name: "p4-local", kind: "local", status: "connected", capabilities: ["fs.read", "fs.write"], localHandler: async () => ({ ok: true }), connectedAt: Date.now(), lastSeen: Date.now() });
  gw.grants.grant("local", "fs.read");
  gw.grants.grant("local", "fs.write");
  // the admin (the host principal) delegates a mission through the REAL
  // governed delegation flow.
  const d = await rpc(port, "ordis.delegate", { task: "phase4-mission-iso", idempotencyKey: "phase4-key-iso" });
  assert.ok(d.httpOk, "the delegation is accepted: " + JSON.stringify(d.error ?? ""));
  const ref = d.result?.reference as { missionId?: string; admissionId?: string } | undefined;
  assert.ok(ref && ref.missionId, "the delegation reference carries the mission");
  // wait for the admission to reach its authoritative state (bounded).
  await boundedWait(
    () => { const v = gw.ordis!.getStatus(String(ref?.admissionId ?? ""), "admin") as { ok: boolean; value?: Record<string, unknown> }; if (!v.ok || !v.value) return null; return { state: String(v.value.state ?? "") }; },
    (v) => v.state === "RESOLVED" || v.state === "UNRESOLVED",
    30_000,
    "the delegation settles",
  );
  const adminList = JSON.stringify((await rpc(port, "ordis.list", {})).result);
  assert.ok(adminList.includes(String(ref?.missionId)), "the host surface sees its OWN mission");
  const aws = await deviceSocket(port, a.secret);
  const bws = await deviceSocket(port, b.secret);
  const listA = JSON.stringify(await rpcOver(aws, "ordis.list", {}));
  const listB = JSON.stringify(await rpcOver(bws, "ordis.list", {}));
  assert.ok(!listA.includes(String(ref?.missionId)), "device A NEVER sees the host's mission (principal-scoped reads)");
  assert.ok(!listB.includes(String(ref?.missionId)), "device B NEVER sees the host's mission (principal-scoped reads)");
  // ONE Ordis identity serves all surfaces (the SAME integration; NO
  // per-device identity / second cognitive context): the device principal
  // context is STABLE + idempotent (the SAME core anchor on re-resolution).
  const rebind1 = gw.ordis!.ensurePrincipalContext(a.deviceId);
  const rebind2 = gw.ordis!.ensurePrincipalContext(a.deviceId);
  assert.ok(rebind1.ok && rebind2.ok, "the device principal context re-resolves");
  assert.equal(rebind1.ok ? rebind1.value.coreContextSessionId : "", rebind2.ok ? rebind2.value.coreContextSessionId : "", "the SAME core anchor (idempotent binding)");
  aws.close(); bws.close();
});

// ============================================================================
// Opt-OFF bit-identity: the governed device wiring is ABSENT when the
// opt-in is OFF (the baseline stands verbatim — an install NEVER governed
// keeps the baseline).
// ============================================================================

test("opt-OFF bit-identity: deviceGoverned OFF => the governed device wiring is ABSENT and the baseline stands verbatim", async () => {
  const dir = tmp();
  const fake = await providerHttp();
  const port = ++portSeq;
  seedGatewayFiles(dir, fake.url);
  const gw = new Gateway({ port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "phase4-token" }, dir);
  gw.registry.register({ id: "localbox", name: "localbox", kind: "local", status: "connected", capabilities: ["exec"], localHandler: async (method: string) => ({ handled: true, method }), connectedAt: Date.now(), lastSeen: Date.now() });
  await gw.start();
  active.push({ gw, fake });
  // the governed device surface is NEVER composed.
  assert.equal(gw.governedDevices, null, "the governed device surface is ABSENT (opt-OFF)");
  // the baseline device path stands verbatim: a paired device executes on
  // the local handler (NO governed refusal).
  const d1 = await pair(port, ["admin"], "f001-off-1");
  const ws1 = await deviceSocket(port, d1.secret);
  const res = await rpcOver(ws1, "device.exec", { deviceId: "localbox", command: "echo baseline" });
  assert.equal(res.handled, true, "the baseline device path is verbatim");
  // the baseline grants.list is UNSCOPED (the isolation discipline is NOT
  // composed => bit-identical).
  gw.grants.grant("granted-x", "toolX");
  gw.grants.grant(d1.deviceId, "toolY");
  const all = await rpcOver(ws1, "grants.list", {});
  const allText = JSON.stringify(all);
  assert.ok(allText.includes("toolX") && allText.includes("toolY"), "the baseline grants.list stays UNSCOPED (bit-identical)");
  // governed access is REFUSED when the D-001 assembly is absent (unchanged).
  await assert.rejects(rpcOver(ws1, "chat.send", { governed: true, sessionId: "main", message: "phase4-off" }), (e: Error) => /governed access REFUSED/i.test(e.message), "governed access is refused without the assembly (baseline preserved)");
  ws1.close();
});
