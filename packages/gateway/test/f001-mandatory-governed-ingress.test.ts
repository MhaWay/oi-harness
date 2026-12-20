// F-001 Tranche F — F-R03: F-BC03 — MANDATORY GOVERNED INGRESS +
// NON-DOWNGRADE (F-04 / F-S05 / F-CE-11).
//
// COUNTEREXAMPLE WITNESSES — the three runtime counterexamples the
// existing f001 tests did NOT catch (each witness FAILS against the
// pre-fix behavior and PASSES with the F-BC03 fix):
//  (A) CALLER-CONTROLLED governed path: an authenticated governed
//      device decided by OMITTING the caller-supplied 'governed' param
//      whether to cross the governed path — the request reached the
//      legacy main context;
//  (B) governance recognition depended on the EXISTENCE of effect
//      records: a governed pairing + registration with ZERO persisted
//      effects was DOWNGRADED to legacy after a restart with the
//      opt-in DISABLED;
//  (C) the queue path enqueued + confirmed BEFORE the governed turn
//      ran and the drain did NOT preserve the same authority
//      association.
//
// WITNESS DISCLOSURE: REAL primitives ONLY — the REAL Gateway (opt-ins
// deviceGoverned + presenceGoverned + ordisGoverned ON per phase, and
// OFF per phase for the persistence phases), REAL PairingStore, REAL
// GrantsStore, REAL device registry, REAL OrdisIntegration, REAL
// WebSockets (the real /api + /pair + /node surfaces), REAL HTTP RPC,
// REAL durable stores. The ONLY double is the DETERMINISTIC model-
// provider HTTP transport (the SAME controlled-transport double the
// Tranche D/E/F witnesses use — DISCLOSED, transport_doubles:
// DISCLOSED; never presented as real-platform validation) + the
// DETERMINISTIC accounting adapter (the SAME designed injection).
// Development-phase witness (real_platform_validation: NOT_PERFORMED).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { WebSocket } from "ws";
import { Gateway } from "../src/gateway.ts";
import { GovernedDeviceRegistry } from "../src/ordis-device-surface.ts";
import { PairingStore, Registry } from "@o-harness/core";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";

const tmps: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "oh-f001-bc03-")); tmps.push(d); return d; };

let active: Array<{ gw: Gateway; fake?: { close: () => void }; sockets: WebSocket[] }> = [];
after(async () => {
  for (const r of active) {
    for (const s of r.sockets) { try { s.close(); } catch { /* noop */ } }
    await r.gw.stop().catch(() => {});
    r.fake?.close();
  }
  active = [];
  for (const d of tmps) rmSync(d, { recursive: true, force: true });
});

let portSeq = 19730;

// ============================================================================
// The CONTROLLED provider HTTP transport (the ONLY model double; the SAME
// double the Tranche D/E/F witnesses use). `hold` GATES the main-session
// responses: a held request is answered ONLY when `release()` is called
// — the deterministic serialization-window construction of the queue
// witnesses (the session stays busy while held).
// ============================================================================
function providerHttp(opts: { content?: string; minionResponse?: string } = {}) {
  const content = opts.content ?? "controlled-answer";
  const minionResponse = opts.minionResponse ?? "bc03-minion-done";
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
        res.end(JSON.stringify({ data: [{ id: "bc03model", max_model_len: 32768 }] }));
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
        release: () => { hold = false; const list = held.splice(0); for (const fn of list) fn(); },
        mainCount: () => requests.filter((r) => !r.isMinion).length,
      });
    });
  });
}

/** Seed the persisted gateway files (the existing-witness DAY pattern). */
function seedGatewayFiles(dir: string, providerUrl: string) {
  const settings = {
    providers: [{
      id: "bc03prov",
      name: "bc03prov",
      baseUrl: providerUrl,
      models: [{ id: "bc03model", reasoningEfforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] }],
      extra: { configuredContextWindow: 32768 },
    }],
    default: { providerId: "bc03prov", modelId: "bc03model", effort: "none" },
  };
  writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
  writeFileSync(join(dir, "pairing.json"), JSON.stringify({ devices: [] }));
}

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
    accountingAdapter: createDeterministicAccountingAdapter("exact", "bc03-deterministic-accounting"),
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
  active.push({ gw, fake, sockets: [] });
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
    const id = "f001bc03-" + Math.random().toString(36).slice(2);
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

/** RPC over an open device socket (the REAL /api RPC transport). */
function rpcOver(ws: WebSocket, method: string, params: unknown, timeoutMs = 30_000): Promise<any> {
  return new Promise((resolvePromise, rejectPromise) => {
    const id = "f001bc03-" + Math.random().toString(36).slice(2);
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
async function pair(port: number, scopes: string[], name = "fr03-device", token = "phase4-token"): Promise<{ deviceId: string; secret: string }> {
  const code = await callWs(port, token)("pairing.create", { kind: "remote", scopes });
  const res = await fetch("http://127.0.0.1:" + port + "/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: code.code, name }) });
  const j = await res.json() as { ok: boolean; deviceId?: string; secret?: string; error?: string };
  assert.ok(j.ok, "pair redeem: " + JSON.stringify(j));
  return { deviceId: j.deviceId!, secret: j.secret! };
}

/** Connect to /node, send ONE Hello, report the outcome: the Welcome
 *  (registration accepted) or an explicit close (governed refusal). */
function nodeHello(port: number, credential: string, hello: Record<string, unknown>): Promise<{ welcome?: { nodeId?: string }; closeCode?: number }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/node?secret=" + encodeURIComponent(credential));
    const timer = setTimeout(() => { try { s.close(); } catch { /* noop */ } rejectPromise(new Error("node hello timeout")); }, 8000);
    let settled = false;
    s.on("open", () => { s.send(JSON.stringify({ type: "hello", ...hello })); });
    s.on("message", (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as { type?: string; ok?: boolean; nodeId?: string };
      if (m.type === "welcome") {
        settled = true; clearTimeout(timer);
        resolvePromise({ welcome: m });
        try { s.close(); } catch { /* noop */ }
      }
    });
    s.on("close", (code: number) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      resolvePromise({ closeCode: code });
    });
    s.on("error", (e: Error) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      rejectPromise(e);
    });
  });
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
  try { return JSON.stringify(gw.audit.tail({ q, limit: 300 })); } catch { return ""; }
}

// ============================================================================
// F-BC03-A — the governed path is determined RUNTIME-SIDE: an
// authenticated governed device CANNOT opt out by omitting (or by
// explicitly negating) the caller-supplied 'governed' param.
// ============================================================================

test("F-BC03-A (mandatory ingress witness): an authenticated governed device CANNOT opt out — chat.send WITHOUT any governed param traverses the governed ingress (the principal's OWN core context; the legacy main context is NEVER reached)", async () => {
  const { gw, fake, port } = await upGoverned();
  assert.ok(gw.ordis, "the D-001 assembly is present");
  assert.ok(gw.governedDevices, "the governed device surface is composed (deviceGoverned ON)");
  const a = await pair(port, ["read", "write"]);
  const ws = await deviceSocket(port, a.secret);
  active[active.length - 1].sockets.push(ws);
  fake.requests.length = 0;
  // NO governed param — the runtime decides, NOT the caller (the
  // caller-supplied param authorizes NOTHING; it can NEVER opt out).
  const res = await rpcOver(ws, "chat.send", { sessionId: "main", message: "fr03-mandatory-alpha" });
  assert.ok(res && typeof res.text === "string" && res.text.length > 0, "the mandatory governed turn returns the model answer: " + JSON.stringify(res));
  assert.ok(fake.mainCount() >= 1, "the turn traversed the REAL governed cognitive path (the provider transport received the request)");
  // the conversational context is the principal's OWN governed core
  // context (runtime-resolved); the caller-supplied sessionId "main" is
  // NEVER used for a governed device caller.
  const bound = gw.ordis!.ensurePrincipalContext(a.deviceId);
  assert.ok(bound.ok, "the device principal binds through the REAL principal-context binding");
  const ccs = bound.ok ? bound.value.coreContextSessionId : "";
  assert.ok(ccs && ccs !== "main", "the governed session is the principal's OWN core context");
  const ent = JSON.stringify(gw.sessions.get(ccs)?.entries ?? []);
  assert.ok(ent.includes("fr03-mandatory-alpha"), "the history lands in the device principal's OWN core context");
  const entMain = JSON.stringify(gw.sessions.get("main")?.entries ?? []);
  assert.ok(!entMain.includes("fr03-mandatory-alpha"), "the legacy main context is NEVER reached by a governed device caller (the opt-out violation is closed)");
  ws.close();
});

test("F-BC03-A (no opt-out): an explicit governed:false param NEVER downgrades a governed device; a read-only device is REFUSED by the typed scope (NEVER a legacy fallback)", async () => {
  const { gw, fake, port } = await upGoverned();
  const a = await pair(port, ["read", "write"], "fr03-noopt-a");
  const c = await pair(port, ["read"], "fr03-noopt-c");
  const aws = await deviceSocket(port, a.secret);
  const cws = await deviceSocket(port, c.secret);
  active[active.length - 1].sockets.push(aws, cws);
  // (1) governed:false is IGNORED for the determination (the runtime
  // decides): the turn STILL traverses the governed ingress.
  fake.requests.length = 0;
  const res = await rpcOver(aws, "chat.send", { governed: false, sessionId: "main", message: "fr03-noopt-explicit" });
  assert.ok(res && typeof res.text === "string", "the governed:false param NEVER downgrades the governed device: " + JSON.stringify(res));
  const bound = gw.ordis!.ensurePrincipalContext(a.deviceId);
  const ccs = bound.ok ? bound.value.coreContextSessionId : "";
  assert.ok(JSON.stringify(gw.sessions.get(ccs)?.entries ?? []).includes("fr03-noopt-explicit"), "the turn ran in the device principal's OWN core context");
  assert.ok(!JSON.stringify(gw.sessions.get("main")?.entries ?? []).includes("fr03-noopt-explicit"), "the legacy main context stays untouched");
  // (2) a READ-ONLY device: chat.send maps to "write" — the typed
  // resolution REFUSES (explicit; NEVER a legacy fallback; the
  // execution-time re-validation rides the cognitive acquisition).
  const fakeBefore = fake.mainCount();
  await assert.rejects(
    rpcOver(cws, "chat.send", { sessionId: "main", message: "fr03-noopt-readonly" }),
    (e: Error) => /typed authority|scope/i.test(e.message),
    "a read-only device is refused by the typed scope (no legacy fallback)",
  );
  assert.equal(fake.mainCount(), fakeBefore, "ZERO cognitive acquisition under the refused authority");
  aws.close();
  cws.close();
});

test("F-BC03-A (host baseline): an admin caller WITHOUT the governed param keeps the legacy baseline (the device governance NEVER degrades the brain — central_authority)", async () => {
  const { gw, fake, port } = await upGoverned();
  fake.requests.length = 0;
  const res = await rpc(port, "chat.send", { sessionId: "main", message: "fr03-host-baseline" });
  assert.ok(res.httpOk, "the admin chat.send keeps working without the governed param: " + JSON.stringify(res.error));
  assert.ok(JSON.stringify(gw.sessions.get("main")?.entries ?? []).includes("fr03-host-baseline"), "the admin turn stays on the legacy main context (baseline preserved)");
  assert.ok(fake.mainCount() >= 1, "the host turn traversed the cognitive path (baseline)");
});

// ============================================================================
// F-BC03-B — governance recognition is DURABLE + INDEPENDENT of effect
// execution: a persisted governed entity with ZERO persisted effects is
// NEVER downgraded on restart / opt-in toggle.
// ============================================================================

test("F-BC03-B (non-downgrade witness, ZERO effects): a persisted governed entity with ZERO persisted effects is NOT downgraded after a restart with the opt-in DISABLED — governance is recognized from DURABLE state; the legacy invocation REFUSES", async () => {
  // == PHASE 1 — Tranche F active: governed pairing + registration.
  // NO device effect is EVER executed (the counterexample's premise:
  // ZERO persisted effects).
  const dir = tmp();
  const portOn = ++portSeq;
  const gwOn = new Gateway({ port: portOn, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "fr03-token", deviceGoverned: true }, dir);
  active.push({ gw: gwOn, sockets: [] });
  await gwOn.start();
  const a = await pair(portOn, ["read", "write"], "fr03-b-dev", "fr03-token");
  // the REAL /node registration under the governed surface.
  const reg = await nodeHello(portOn, a.secret, { name: "fr03-b-dev", capabilities: [] });
  assert.ok(reg.welcome, "the /node registration is accepted under Tranche F: " + JSON.stringify(reg));
  assert.equal(reg.welcome?.nodeId, a.deviceId, "the registration binds the pairing identity");
  // ZERO device effects: NO device.tools.call / device.exec was EVER
  // invoked => the settlement store file was NEVER created.
  assert.equal(existsSync(join(dir, "device-effect-settlement.json")), false, "ZERO persisted effects (the counterexample's premise)");
  // the durable governance provenance is recorded on the EXISTING
  // pairing record (NOT a second store).
  const recOn = gwOn.pairing.get(a.deviceId);
  assert.ok(recOn && typeof recOn.governedAt === "number", "the pairing carries the durable governance provenance");
  await gwOn.stop();
  // == PHASE 2 — the SAME dataDir, the opt-in DISABLED: restart.
  const portOff = ++portSeq;
  const gwOff = new Gateway({ port: portOff, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "fr03-token" }, dir);
  active.push({ gw: gwOff, sockets: [] });
  assert.equal(gwOff.governedDevices, null, "opt-OFF: the governed device surface is ABSENT");
  await gwOff.start();
  // the device reconnects through its EXISTING secret (the pairing
  // record survives the restart).
  const dws = await deviceSocket(portOff, a.secret);
  active[active.length - 1].sockets.push(dws);
  // (1) chat.send (NO governed param — the legacy invocation): REFUSED
  // (governance recognized from DURABLE state; NEVER a legacy
  // fallback — the downgrading invocation is closed).
  await assert.rejects(
    rpcOver(dws, "chat.send", { sessionId: "main", message: "fr03-b-downgrade-attempt" }),
    (e: Error) => /PERSISTED governed state/i.test(e.message) && /non-downgrade/i.test(e.message),
    "the legacy conversational invocation is REFUSED (no downgrade)",
  );
  // (2) the device tool surface: the SAME durable refusal covers EVERY
  // device-originated governed ingress.
  await assert.rejects(
    rpcOver(dws, "device.tools.call", { deviceId: a.deviceId, tool: "t1", args: {} }),
    (e: Error) => /PERSISTED governed state/i.test(e.message),
    "the legacy device path is REFUSED too (durable recognition)",
  );
  // (3) the refusal is EXPLICIT (audited — never silent).
  assert.ok(auditText(gwOff, "device.legacy_fallback_refused").includes(a.deviceId), "the refusal is audited");
  // (4) the recognition is INDEPENDENT of effect execution: the
  // settlement store was NEVER created (ZERO effects) yet the entity is
  // recognized as governed.
  assert.equal(existsSync(join(dir, "device-effect-settlement.json")), false, "recognition is INDEPENDENT of effect execution (ZERO effects)");
  // (5) the durable records are PRESERVED (governance preservation).
  const pairingDevices = JSON.parse(readFileSync(join(dir, "pairing", "devices.json"), "utf8")) as Array<{ id: string; governedAt?: number }>;
  const rec = pairingDevices.find((x) => x.id === a.deviceId);
  assert.ok(rec && typeof rec.governedAt === "number", "the governance provenance SURVIVES the restart (durable)");
  // (6) the HOST/ADMIN path is NOT degraded (central_authority).
  const adminDevices = await callWs(portOff, "fr03-token")("devices.list", {});
  assert.ok(Array.isArray(adminDevices), "the admin device surface is NOT degraded");
  dws.close();
});

test("F-BC03-B (row 1 preserved): a NEVER-governed install stays bit-identical across restarts — NO governance marker is EVER written; the legacy device + conversational paths stand verbatim", async () => {
  // == PHASE 1 — a NEVER-governed install (the opt-in was NEVER ON).
  const dir = tmp();
  const fake = await providerHttp();
  seedGatewayFiles(dir, fake.url);
  const portOn = ++portSeq;
  const gwOn = new Gateway({ port: portOn, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "fr03-token" }, dir);
  gwOn.registry.register({ id: "localbox", name: "localbox", kind: "local", status: "connected", capabilities: ["exec"], connectedAt: Date.now(), lastSeen: Date.now(), localHandler: async (method: string) => ({ handled: true, deviceId: "localbox", method, echo: "baseline" }) });
  active.push({ gw: gwOn, fake, sockets: [] });
  await gwOn.start();
  const d = await pair(portOn, ["admin"], "fr03-row1-dev", "fr03-token");
  // NO governance marker (the governed surface was NEVER composed).
  const recOn = gwOn.pairing.get(d.deviceId);
  assert.ok(recOn && recOn.governedAt === undefined, "a NEVER-governed pairing is NEVER marked");
  const dws = await deviceSocket(portOn, d.secret);
  active[active.length - 1].sockets.push(dws);
  // the baseline device path stands verbatim.
  const res = await rpcOver(dws, "device.exec", { deviceId: "localbox", command: "echo baseline" });
  assert.equal((res as { handled?: boolean }).handled, true, "the baseline device path is verbatim (row 1)");
  // the legacy conversational path stands verbatim (NO governed param;
  // the NEVER-governed device caller reaches the legacy main context —
  // the baseline; development_only_opt_in REQUIRED).
  fake.requests.length = 0;
  const chat = await rpcOver(dws, "chat.send", { sessionId: "main", message: "fr03-row1-chat" });
  assert.ok(chat && typeof chat.text === "string", "the baseline chat.send stands verbatim: " + JSON.stringify(chat));
  assert.ok(JSON.stringify(gwOn.sessions.get("main")?.entries ?? []).includes("fr03-row1-chat"), "the NEVER-governed device keeps the legacy main context (bit-identical)");
  assert.equal(existsSync(join(dir, "device-effect-settlement.json")), false, "NO settlement store (bit-identical)");
  dws.close();
  await gwOn.stop();
  // == PHASE 2 — restart (still NEVER governed): the baseline stands.
  const portOff = ++portSeq;
  const gwOff = new Gateway({ port: portOff, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "fr03-token" }, dir);
  gwOff.registry.register({ id: "localbox", name: "localbox", kind: "local", status: "connected", capabilities: ["exec"], connectedAt: Date.now(), lastSeen: Date.now(), localHandler: async (method: string) => ({ handled: true, deviceId: "localbox", method, echo: "baseline-2" }) });
  active.push({ gw: gwOff, sockets: [] });
  await gwOff.start();
  assert.equal(gwOff.governedDevices, null, "opt-OFF: the governed device surface is ABSENT");
  const dws2 = await deviceSocket(portOff, d.secret);
  active[active.length - 1].sockets.push(dws2);
  const recOff = gwOff.pairing.get(d.deviceId);
  assert.ok(recOff && recOff.governedAt === undefined, "NO governance marker after the restart (row 1)");
  const res2 = await rpcOver(dws2, "device.exec", { deviceId: "localbox", command: "echo baseline-2" });
  assert.equal((res2 as { handled?: boolean }).handled, true, "the baseline device path survives the restart (bit-identical)");
  dws2.close();
});

// ============================================================================
// F-BC03-C — provenance + authority are preserved THROUGH queue /
// scheduling / drain: the drained turn carries the SAME authority
// association as the admitted turn (the LIVE authority is re-validated
// at drain time; an explicit refusal — never a silent legacy drain).
// ============================================================================

test("F-BC03-C (queue/drain association): a queued governed turn drains WITH its authority association preserved — the drained turn carries the SAME caller association (re-validated at drain time; audited under the SAME caller)", async () => {
  const { gw, fake, port } = await upGoverned();
  const a = await pair(port, ["read", "write"], "fr03-c-dev");
  const ws = await deviceSocket(port, a.secret);
  active[active.length - 1].sockets.push(ws);
  // GATE the provider: turn ONE is held (the session stays busy).
  fake.setHold(true);
  fake.requests.length = 0;
  const p1 = rpcOver(ws, "chat.send", { sessionId: "main", message: "fr03-c-turn-one" });
  await boundedWait(() => (fake.mainCount() >= 1 ? true : null), (v) => v === true, 15_000, "turn ONE reaches the provider");
  // turn TWO: queued WHILE turn ONE runs (mode=queue + busy) — the
  // confirmation is returned BEFORE the governed turn runs.
  const p2 = await rpcOver(ws, "chat.send", { sessionId: "main", message: "fr03-c-turn-two", mode: "queue" });
  assert.ok(p2 && p2.ok === true && p2.queued === true, "the queued confirmation is returned: " + JSON.stringify(p2));
  // the enqueue is audited WITH the RUNTIME-authenticated caller
  // association (the association travels WITH the queued turn).
  assert.ok(auditText(gw, "chat.send.queued_governed").includes(a.deviceId), "the enqueue records the RUNTIME-authenticated caller association");
  // release turn ONE; its drain now carries the queued turn.
  fake.release();
  const r1 = await p1;
  assert.ok(r1 && typeof r1.text === "string", "turn ONE completes: " + JSON.stringify(r1));
  // BOTH turns reached the provider (the drained turn ran — the
  // association was preserved THROUGH the queue).
  assert.equal(fake.mainCount(), 2, "the queued turn was delivered (ONE inference per turn)");
  // the drained turn is audited UNDER THE SAME caller association (the
  // drain re-validated the LIVE authority at drain time).
  const drainedAudit = auditText(gw, "chat.send.queued_governed_drained");
  assert.ok(drainedAudit.includes(a.deviceId), "the drain re-validated + records the SAME caller: " + drainedAudit.slice(0, 300));
  // both messages land in the device principal's OWN core context.
  const bound = gw.ordis!.ensurePrincipalContext(a.deviceId);
  const ccs = bound.ok ? bound.value.coreContextSessionId : "";
  const ent = JSON.stringify(gw.sessions.get(ccs)?.entries ?? []);
  assert.ok(ent.includes("fr03-c-turn-one") && ent.includes("fr03-c-turn-two"), "both turns ran in the device principal's OWN core context");
  ws.close();
});

test("F-BC03-C (revoked mid-queue): a queued governed turn whose device is REVOKED before the drain is REFUSED explicitly at drain time — ZERO cognitive acquisition under the stale authority (NEVER a silent legacy drain)", async () => {
  const { gw, fake, port } = await upGoverned();
  const a = await pair(port, ["read", "write"], "fr03-c-revoke-dev");
  const ws = await deviceSocket(port, a.secret);
  active[active.length - 1].sockets.push(ws);
  fake.setHold(true);
  fake.requests.length = 0;
  const p1 = rpcOver(ws, "chat.send", { sessionId: "main", message: "fr03-c-revoke-one" });
  await boundedWait(() => (fake.mainCount() >= 1 ? true : null), (v) => v === true, 15_000, "turn ONE reaches the provider");
  const p2 = await rpcOver(ws, "chat.send", { sessionId: "main", message: "fr03-c-revoke-two", mode: "queue" });
  assert.ok(p2 && p2.queued === true, "the queued confirmation is returned: " + JSON.stringify(p2));
  // the host revokes the device TERMINALLY while turn TWO waits.
  await callWs(port, "phase4-token")("pairing.revoke", { id: a.deviceId });
  await boundedWait(() => { const rec = gw.pairing.get(a.deviceId); return rec && rec.revokedAt ? rec : null; }, (rec) => !!rec.revokedAt, 15_000, "the revocation is durable");
  // release turn ONE; its drain must REFUSE the queued turn (the
  // device pairing is NOT current at drain time — use-time
  // re-derivation; NEVER a stale association, NEVER a legacy drain).
  fake.release();
  const r1 = await p1;
  assert.ok(r1 && typeof r1.text === "string", "turn ONE (legitimately admitted before the revocation) completes");
  // ZERO cognitive acquisition for the queued turn under the stale
  // authority (the provider received ONLY turn ONE).
  assert.equal(fake.mainCount(), 1, "ZERO cognitive acquisition under the stale authority");
  // the refusal is EXPLICIT (audited + operator-visible; never smoothed).
  const refusalAudit = auditText(gw, "chat.send.queued_governed_refused");
  assert.ok(refusalAudit.includes(a.deviceId), "the drain-time refusal names the caller: " + refusalAudit.slice(0, 300));
  assert.ok(/REVOKED/.test(refusalAudit), "the refusal cites the terminal revocation");
  // the queued message was NEVER delivered into any context.
  const bound = gw.ordis!.ensurePrincipalContext(a.deviceId);
  const ccs = bound.ok ? bound.value.coreContextSessionId : "";
  const ent = ccs ? JSON.stringify(gw.sessions.get(ccs)?.entries ?? []) : "";
  assert.ok(!ent.includes("fr03-c-revoke-two"), "the refused queued turn was NEVER delivered");
  ws.close();
});
// ============================================================================
// V03-b supplement — registration-time governedAt persistence FAILURE:
// the REAL PairingStore over a REAL filesystem fault (the pairing store
// directory becomes READ-ONLY => the devices.json atomicWrite FAILS; the
// in-memory reads keep working; NO double). The registration path only
// AUDITS the markGoverned failure (it confers NO authority); the pairing
// path (/pair redeem) REFUSES. This witness walks the FULL arc: a
// LEGACY-paired device + governance ACTIVATION + a registration-time
// persistence failure => the registration is fail-closed (the device
// NEVER operates governed), NO marker is EVER persisted, ZERO governed
// effects; and the opt-off restart returns the device to the LEGACY
// baseline (row 1 — the install was NEVER durably governed). Expected
// outcome: NO governed work is accepted without durable downgrade
// protection.
// ============================================================================

test("F-BC03-B2 (V03-b): a governedAt persistence FAILURE during /node registration is fail-closed — the registration is ABORTED (the device NEVER operates governed), NO marker is EVER persisted, ZERO governed effects; the opt-off restart returns the device to the LEGACY baseline (row 1) — NO governed work is accepted without durable downgrade protection", async () => {
  // == PHASE 1 — LEGACY pairing (the governance was NEVER on for this device).
  const dir = tmp();
  const portLegacy = ++portSeq;
  const gwLegacy = new Gateway({ port: portLegacy, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "fr03-token" }, dir);
  active.push({ gw: gwLegacy, sockets: [] });
  await gwLegacy.start();
  const a = await pair(portLegacy, ["read", "write"], "fr03-b2-dev", "fr03-token");
  const recLegacy = gwLegacy.pairing.get(a.deviceId);
  assert.ok(recLegacy, "the device IS paired (legacy)");
  assert.equal(recLegacy!.governedAt, undefined, "the legacy pairing carries NO governance marker");
  await gwLegacy.stop();

  // == PHASE 2 — governance ACTIVATION (the SAME dataDir, deviceGoverned ON).
  const portOn = ++portSeq;
  const gwOn = new Gateway({ port: portOn, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "fr03-token", deviceGoverned: true }, dir);
  active.push({ gw: gwOn, sockets: [] });
  await gwOn.start();
  // the device connects through /node with its EXISTING secret (the auth
  // happens NOW — the pairing store is still healthy).
  const ws = new WebSocket("ws://127.0.0.1:" + portOn + "/node?secret=" + encodeURIComponent(a.secret));
  active[active.length - 1].sockets.push(ws);
  await new Promise<void>((res, rej) => {
    const t = setTimeout(() => rej(new Error("node ws open timeout")), 8000);
    ws.on("open", () => { clearTimeout(t); res(); });
    ws.on("error", (e: Error) => { clearTimeout(t); rej(e); });
  });
  // == the REAL filesystem fault: the pairing store directory becomes
  // READ-ONLY => the NEXT devices.json persistence FAILS (the REAL
  // atomicWrite; the in-memory get/list keep working). Scoped to the
  // pairing directory ONLY (profiles / registry / effects unaffected).
  const pairingDir = join(dir, "pairing");
  chmodSync(pairingDir, 0o555);
  // the registration Hello NOW: the durable governance provenance CANNOT
  // be recorded. The markGoverned failure is AUDITED at the registration
  // (observation-only), and the SAME store write discipline fails the
  // registration's own touch/save => the registration is explicitly
  // ABORTED (fail closed).
  const outcome = await new Promise<{ welcome?: { nodeId?: string }; closeCode?: number }>((resolveOutcome) => {
    const timer = setTimeout(() => { try { ws.close(); } catch { /* noop */ } resolveOutcome({}); }, 8000);
    ws.on("message", (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as { type?: string; nodeId?: string };
      if (m.type === "welcome") { clearTimeout(timer); resolveOutcome({ welcome: { nodeId: m.nodeId } }); }
    });
    ws.on("close", (code: number) => { clearTimeout(timer); resolveOutcome({ closeCode: code }); });
    ws.on("error", () => { clearTimeout(timer); resolveOutcome({}); });
    ws.send(JSON.stringify({ type: "hello", name: "fr03-b2-dev", capabilities: [] }));
  });
  // (1) the registration is ABORTED: NO welcome; the connection is closed
  // explicitly — the device NEVER completes the registration => it NEVER
  // operates governed => NO governed work is accepted in this session.
  assert.equal(outcome.welcome, undefined, "NO welcome: the registration is ABORTED (the device never operates governed): " + JSON.stringify(outcome));
  assert.equal(outcome.closeCode, 1008, "the connection is closed explicitly (policy violation): " + JSON.stringify(outcome));
  // (2) the failure is AUDITED (never silent): the registration-stage
  // provenance failure + the aborted registration.
  assert.ok(auditText(gwOn, "device.governance_provenance_failed").includes(a.deviceId), "the registration-time provenance failure is audited with the device identity");
  assert.ok(auditText(gwOn, "node.identity_refused").length > 0, "the aborted registration is audited");
  // (3) NO marker ANYWHERE: the in-memory rollback + the durable file
  // untouched (the failed persistence wrote NOTHING).
  const recOn = gwOn.pairing.get(a.deviceId);
  assert.ok(recOn && recOn.governedAt === undefined, "the in-memory record carries NO marker (rollback)");
  const devicesJson = JSON.parse(readFileSync(join(dir, "pairing", "devices.json"), "utf8")) as Array<{ id: string; governedAt?: number }>;
  const recFile = devicesJson.find((x) => x.id === a.deviceId);
  assert.ok(recFile && recFile.governedAt === undefined, "the DURABLE record carries NO marker (the failed persistence wrote NOTHING)");
  // (4) ZERO persisted governed effects.
  assert.equal(existsSync(join(dir, "device-effect-settlement.json")), false, "ZERO persisted governed effects");
  // the fault is removed (scoped to the registration window ONLY).
  chmodSync(pairingDir, 0o700);
  await gwOn.stop();

  // == PHASE 3 — the SAME dataDir, the opt-in DISABLED: restart.
  const portOff = ++portSeq;
  const fake = await providerHttp();
  seedGatewayFiles(dir, fake.url);
  const gwOff = new Gateway({ port: portOff, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "fr03-token" }, dir);
  active.push({ gw: gwOff, fake, sockets: [] });
  assert.equal(gwOff.governedDevices, null, "opt-OFF: the governed device surface is ABSENT");
  await gwOff.start();
  // the durable recognition is ABSENT (the marker was NEVER persisted):
  // the device is recognized as NEVER-governed => it returns to the LEGACY
  // baseline (row 1) — the legacy conversational invocation STANDS.
  const recOff = gwOff.pairing.get(a.deviceId);
  assert.ok(recOff && recOff.governedAt === undefined, "NO durable marker survives (the failure was NEVER persisted)");
  const dws = await deviceSocket(portOff, a.secret);
  active[active.length - 1].sockets.push(dws);
  const chat = await rpcOver(dws, "chat.send", { sessionId: "main", message: "fr03-b2-legacy-probe" });
  assert.ok(chat && typeof chat.text === "string", "the device returns to the LEGACY baseline (row 1 — NEVER durably governed): " + JSON.stringify(chat));
  assert.ok(JSON.stringify(gwOff.sessions.get("main")?.entries ?? []).includes("fr03-b2-legacy-probe"), "the legacy main context carries the invocation (bit-identical row 1)");
  // the HOST/admin path is NOT degraded.
  const adminDevices = await callWs(portOff, "fr03-token")("devices.list", {});
  assert.ok(Array.isArray(adminDevices), "the admin device surface is NOT degraded");
  dws.close();
});

// ============================================================================
// F-R08 (R08.3) — B3 witnesses: the durable-provenance registration gate
// (R08.1) and the admission invariant (R08.2), including the TRANSIENT
// persistence-failure arc the persistent V03-b witness does NOT cover.
// REAL primitives ONLY (the REAL Gateway, REAL PairingStore, REAL
// filesystem fault, REAL /node + /pair + /api surfaces); the ONLY double
// is the disclosed deterministic provider transport.
// ============================================================================

/** Open a /node WS authenticated through the device secret. */
function b3OpenNode(port: number, secret: string): Promise<WebSocket> {
  return new Promise((res, rej) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/node?secret=" + encodeURIComponent(secret));
    const t = setTimeout(() => { try { s.close(); } catch { /* noop */ } rej(new Error("b3 node ws open timeout")); }, 8000);
    s.on("open", () => { clearTimeout(t); res(s); });
    s.on("error", (e: Error) => { clearTimeout(t); rej(e); });
  });
}

/** Send the Hello over an open /node WS; resolve on welcome or close. */
function b3SendHello(ws: WebSocket, hello: Record<string, unknown>): Promise<{ welcome?: { nodeId?: string }; closeCode?: number }> {
  return new Promise((resolveOutcome) => {
    const timer = setTimeout(() => { try { ws.close(); } catch { /* noop */ } resolveOutcome({}); }, 8000);
    ws.on("message", (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as { type?: string; nodeId?: string };
      if (m.type === "welcome") { clearTimeout(timer); resolveOutcome({ welcome: { nodeId: m.nodeId } }); }
    });
    ws.on("close", (code: number) => { clearTimeout(timer); resolveOutcome({ closeCode: code }); });
    ws.on("error", () => { clearTimeout(timer); resolveOutcome({}); });
    ws.send(JSON.stringify({ type: "hello", ...hello }));
  });
}

test("F-BC03-B3.1-B3.3 (transient governedAt persistence arc): a TRANSIENT marker persistence failure REFUSES the /node registration (R08.1 hard gate — NO Welcome, explicit close, audited, NO registry residue), and once persistence is available again the SUBSEQUENT registration is ACCEPTED with the durable marker", async () => {
  // == PHASE 1 — LEGACY pairing (governance NEVER on): NO marker.
  const dir = tmp();
  const portLegacy = ++portSeq;
  const gwLegacy = new Gateway({ port: portLegacy, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "fr03-token" }, dir);
  active.push({ gw: gwLegacy, sockets: [] });
  await gwLegacy.start();
  const a = await pair(portLegacy, ["read", "write"], "fr03-b3-dev", "fr03-token");
  assert.equal(gwLegacy.pairing.get(a.deviceId)?.governedAt, undefined, "the legacy pairing carries NO governance marker");
  await gwLegacy.stop();

  // == PHASE 2 — governance ACTIVATION (the SAME dataDir, deviceGoverned ON).
  const portOn = ++portSeq;
  const gwOn = new Gateway({ port: portOn, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "fr03-token", deviceGoverned: true }, dir);
  active.push({ gw: gwOn, sockets: [] });
  await gwOn.start();

  // == B3.1 — the TRANSIENT governedAt persistence failure during the /node
  // registration: the R08.1 hard gate REFUSES it (the marker persistence is
  // a HARD GATE BEFORE any operational publication — NO reliance on touch).
  const ws1 = await b3OpenNode(portOn, a.secret);
  active[active.length - 1].sockets.push(ws1);
  const pairingDir = join(dir, "pairing");
  chmodSync(pairingDir, 0o555); // the TRANSIENT fault (lifted below)
  const refused = await b3SendHello(ws1, { name: "fr03-b3-dev", capabilities: [] });
  assert.equal(refused.welcome, undefined, "B3.1: NO Welcome — the registration is REFUSED by the R08.1 gate: " + JSON.stringify(refused));
  assert.equal(refused.closeCode, 1008, "B3.1: the connection is closed explicitly (policy violation)");
  assert.ok(auditText(gwOn, "device.governance_provenance_failed").includes(a.deviceId), "B3.1: the provenance failure is audited");
  assert.ok(auditText(gwOn, "node.identity_refused").length > 0, "B3.1: the refused registration is audited");
  assert.equal(gwOn.pairing.get(a.deviceId)?.governedAt, undefined, "B3.1: NO in-memory marker (rollback)");
  // == B3.3 — NO operational residue in the registry: the refused
  // registration published NOTHING (the gate throws BEFORE registry.register).
  assert.equal(gwOn.registry.get(a.deviceId), undefined, "B3.3: NO registry residue (the refused registration published NOTHING)");
  // lift the TRANSIENT fault (persistence available again).
  chmodSync(pairingDir, 0o700);

  // == B3.2 — persistence available again => the SUBSEQUENT registration is
  // ACCEPTED with the durable marker.
  const ws2 = await b3OpenNode(portOn, a.secret);
  active[active.length - 1].sockets.push(ws2);
  const accepted = await b3SendHello(ws2, { name: "fr03-b3-dev", capabilities: [] });
  assert.ok(accepted.welcome, "B3.2: the subsequent registration is ACCEPTED: " + JSON.stringify(accepted));
  assert.equal(accepted.welcome?.nodeId, a.deviceId, "B3.2: binds the pairing identity");
  assert.equal(typeof gwOn.pairing.get(a.deviceId)?.governedAt, "number", "B3.2: the durable marker is persisted");
  const devicesJson = JSON.parse(readFileSync(join(dir, "pairing", "devices.json"), "utf8")) as Array<{ id: string; governedAt?: number }>;
  assert.equal(typeof devicesJson.find((x) => x.id === a.deviceId)?.governedAt, "number", "B3.2: the marker is in the DURABLE record");
  ws1.close();
  ws2.close();
});

// ============================================================================
// F-R08 (R08.3) — B3.4: the ADMISSION INVARIANT witness. A governed
// operation originating from a device with NO durable governed provenance
// is admitted ONLY with PRIOR DURABLE MATERIALIZATION (B3.4); when
// persistence is UNAVAILABLE the materialization FAILS and the operation is
// REFUSED (fail closed). REAL primitives ONLY (REAL PairingStore + REAL
// GovernedDeviceRegistry + REAL filesystem fault); NO doubles.
// ============================================================================

test("F-BC03-B3.4 (admission invariant): a governed operation WITHOUT durable governed provenance gets PRIOR DURABLE MATERIALIZATION when persistence is available (admitted WITH the marker durable) and an explicit REFUSAL when it is NOT — NO governed operation is admitted without durable provenance", async () => {
  const dir = tmp();
  const pairing = new PairingStore(join(dir, "pairing-store"));
  const gov = new GovernedDeviceRegistry({ pairing, registry: new Registry(), audit: () => { /* sink */ } });
  // A paired device WITHOUT the governed marker (store-level redeem).
  const c1 = pairing.createCode({ kind: "remote", scopes: ["read"] });
  const d1 = pairing.redeem(c1.code, "b34-mat").device;
  assert.equal(pairing.get(d1.id)?.governedAt, undefined, "precondition: NO durable governed provenance");
  // Branch 1 — persistence AVAILABLE: PRIOR DURABLE MATERIALIZATION => admitted.
  const adm1 = gov.admitOperation(d1.id, "device.ambient.emit");
  assert.ok(adm1.ok, "B3.4: admitted after prior durable materialization: " + JSON.stringify(adm1));
  assert.equal(typeof pairing.get(d1.id)?.governedAt, "number", "B3.4: the marker is now DURABLE (materialized before admission)");
  // Branch 2 — persistence UNAVAILABLE: materialization FAILS => explicit REFUSAL.
  const c2 = pairing.createCode({ kind: "remote", scopes: ["read"] });
  const d2 = pairing.redeem(c2.code, "b34-ref").device;
  const pdir = join(dir, "pairing-store", "pairing");
  chmodSync(pdir, 0o555);
  let adm2;
  try {
    adm2 = gov.admitOperation(d2.id, "device.ambient.emit");
  } finally {
    chmodSync(pdir, 0o700);
  }
  assert.equal(adm2.ok, false, "B3.4: REFUSED when the provenance cannot be materialized (fail closed)");
  assert.match(String(adm2.reason ?? ""), /could NOT be materialized|REFUSED/i);
  assert.equal(pairing.get(d2.id)?.governedAt, undefined, "B3.4: NO marker after the failed materialization (rollback)");
});

// ============================================================================
// F-R08 (R08.3) — B3.5 / B3.6: the downgrade + compatibility guards.
// B3.5: a SUCCESSFUL governed activation (R08.1 durable marker) is NOT
// downgraded by a later restart with the opt-in DISABLED. B3.6: an install
// that is NEVER governed keeps the LEGACY baseline verbatim — the R08.1
// gate is ABSENT (the governed surface is not composed) and NO governance
// marker is EVER written. REAL primitives ONLY.
// ============================================================================

test("F-BC03-B3.5 (no downgrade after governed activation): a device SUCCESSFULLY governed-activated under R08.1 (durable marker) is NOT downgraded by a restart with the opt-in DISABLED — the durable marker SURVIVES; governance is recognized from DURABLE state", async () => {
  const dir = tmp();
  // PHASE 1 — governance ON: pair + /node registration => R08.1 durable activation.
  const portOn = ++portSeq;
  const gwOn = new Gateway({ port: portOn, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "fr03-token", deviceGoverned: true }, dir);
  active.push({ gw: gwOn, sockets: [] });
  await gwOn.start();
  const a = await pair(portOn, ["read", "write"], "fr03-b35-dev", "fr03-token");
  const wsOn = await b3OpenNode(portOn, a.secret);
  active[active.length - 1].sockets.push(wsOn);
  const reg = await b3SendHello(wsOn, { name: "fr03-b35-dev", capabilities: [] });
  assert.ok(reg.welcome, "B3.5: governed activation succeeded (R08.1 gate): " + JSON.stringify(reg));
  assert.equal(typeof gwOn.pairing.get(a.deviceId)?.governedAt, "number", "B3.5: the R08.1 durable marker is persisted at activation");
  wsOn.close();
  await gwOn.stop();
  // PHASE 2 — restart with the opt-in DISABLED.
  const portOff = ++portSeq;
  const gwOff = new Gateway({ port: portOff, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "fr03-token" }, dir);
  active.push({ gw: gwOff, sockets: [] });
  await gwOff.start();
  // The durable marker SURVIVES the opt-off restart (NO downgrade — governance
  // is recognized from DURABLE state; the opt-out NEVER erases it).
  assert.equal(typeof gwOff.pairing.get(a.deviceId)?.governedAt, "number", "B3.5: the durable marker SURVIVES the opt-off restart (NO downgrade)");
  await gwOff.stop();
});

test("F-BC03-B3.6 (never-governed install preserved): an install that is NEVER governed keeps the LEGACY baseline — the R08.1 gate is ABSENT (the governed surface is not composed), the /node registration stands verbatim, and NO governance marker is EVER written", async () => {
  const dir = tmp();
  const port = ++portSeq;
  // deviceGoverned OFF (NEVER governed): the governed surface is NOT composed.
  const gw = new Gateway({ port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "fr03-token" }, dir);
  active.push({ gw, sockets: [] });
  await gw.start();
  const a = await pair(port, ["read", "write"], "fr03-b36-dev", "fr03-token");
  assert.equal(gw.pairing.get(a.deviceId)?.governedAt, undefined, "B3.6: the legacy pairing writes NO governance marker");
  // /node registration under the NEVER-governed install: the R08.1 gate is
  // ABSENT => the legacy registration stands verbatim (Welcome), NO marker.
  const ws = await b3OpenNode(port, a.secret);
  active[active.length - 1].sockets.push(ws);
  const reg = await b3SendHello(ws, { name: "fr03-b36-dev", capabilities: [] });
  assert.ok(reg.welcome, "B3.6: the legacy /node registration stands verbatim (Welcome): " + JSON.stringify(reg));
  assert.equal(gw.pairing.get(a.deviceId)?.governedAt, undefined, "B3.6: NO governance marker is EVER written in a never-governed install");
  ws.close();
  await gw.stop();
});
