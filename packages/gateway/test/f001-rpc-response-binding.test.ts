// F-001 Tranche F — F-BC01 (RPC_RESPONSE_IDENTITY_BINDING / F-S01): the
// counterexample witness for the RPC response identity binding.
//
// The confirmed counterexample (A = originator, B = the authorized target,
// C = an unrelated connection): a result arriving from C used to be accepted
// as B's result (the three receive paths correlated the response by RPC id
// ONLY) and the corresponding effect was recorded as delivered. The fix binds
// EVERY pending request to the request id + the target device + the
// authenticated connection (with a connection generation) and verifies the
// association BEFORE settling: a response arriving from a different connection
// is NEITHER completed NOR removed.
//
// WITNESS DISCLOSURE: REAL primitives ONLY — the REAL Gateway over the REAL
// PairingStore + the REAL device registry + the REAL GrantsStore + the REAL
// effect-durability seam + REAL WebSockets (the real /node + /api surfaces +
// a REAL direct endpoint). NO doubles are used in this file. Development-phase
// witness (real_platform_validation: NOT_PERFORMED).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket, WebSocketServer } from "ws";
import { Gateway } from "../src/gateway.ts";

const tmps: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "oh-f001-bc01-")); tmps.push(d); return d; };

const actives: Array<{ gw: Gateway; sockets: WebSocket[]; servers: WebSocketServer[] }> = [];
after(async () => {
  for (const r of actives) {
    for (const s of r.sockets) { try { s.close(); } catch { /* noop */ } }
    for (const srv of r.servers) { try { srv.close(); } catch { /* noop */ } }
    await r.gw.stop().catch(() => {});
  }
  for (const d of tmps) rmSync(d, { recursive: true, force: true });
});

let gw: Gateway | null = null;
let port = 19971;
let directPort = 29971;
async function up(opts: { deviceGoverned?: boolean; dir?: string } = {}) {
  port += 1;
  directPort += 1;
  if (gw) { await gw.stop().catch(() => {}); gw = null; }
  const dir = opts.dir ?? tmp();
  gw = new Gateway({ port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", deviceGoverned: opts.deviceGoverned === true }, dir);
  await gw.start();
  actives.push({ gw, sockets: [], servers: [] });
  return dir;
}

/** RPC as admin (token). */
function call(method: string, params: unknown): Promise<any> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?token=" + gw!.config.token);
    const id = "f001bc-" + Math.random().toString(36).slice(2);
    const timer = setTimeout(() => { s.close(); rejectPromise(new Error("rpc timeout " + method)); }, 8000);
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
function deviceSocket(secret: string): Promise<WebSocket> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?secret=" + encodeURIComponent(secret));
    const timer = setTimeout(() => { try { s.close(); } catch { /* noop */ } rejectPromise(new Error("device socket open timeout")); }, 8000);
    s.on("open", () => { clearTimeout(timer); resolvePromise(s); });
    s.on("error", (e: Error) => { clearTimeout(timer); rejectPromise(e); });
  });
}

/** Connect to /node with a device secret + one Hello (the node-side device). */
function nodeSocket(secret: string, hello: Record<string, unknown>): Promise<WebSocket> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/node?secret=" + encodeURIComponent(secret));
    const timer = setTimeout(() => { try { s.close(); } catch { /* noop */ } rejectPromise(new Error("node connect timeout")); }, 8000);
    s.on("open", () => { s.send(JSON.stringify({ type: "hello", ...hello })); });
    s.on("message", (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as { type?: string; ok?: boolean };
      if (m.type === "welcome") { clearTimeout(timer); resolvePromise(s); }
    });
    s.on("error", (e: Error) => { clearTimeout(timer); rejectPromise(e); });
  });
}

/** RPC over an open socket; resolves with the result the gateway returns. */
function rpcOver(ws: WebSocket, method: string, params: unknown, timeoutMs = 8000): Promise<any> {
  return new Promise((resolvePromise, rejectPromise) => {
    const id = "f001bc-" + Math.random().toString(36).slice(2);
    const timer = setTimeout(() => rejectPromise(new Error("rpc timeout " + method)), timeoutMs);
    const onMsg = (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as { type?: string; id?: string; result?: unknown; error?: unknown };
      if (m.type !== "rpc:res" || m.id !== id) return;
      ws.off("message", onMsg); clearTimeout(timer);
      if (m.error !== undefined) rejectPromise(new Error(String(m.error)));
      else resolvePromise(m.result);
    };
    ws.on("message", onMsg);
    ws.send(JSON.stringify({ type: "rpc:req", id, method, params }));
  });
}

/** Redeem a pairing code through the REAL /pair HTTP surface. */
async function redeem(code: string, name: string): Promise<{ deviceId: string; secret: string }> {
  const r = await fetch("http://127.0.0.1:" + port + "/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, name }) });
  const j = (await r.json()) as { ok?: boolean; deviceId?: string; secret?: string; error?: string };
  if (!j.ok) throw new Error(String(j.error ?? "redeem failed"));
  return { deviceId: String(j.deviceId), secret: String(j.secret) };
}

/** Pair a device through the REAL host surfaces. */
async function pair(scopes: string[], name: string): Promise<{ deviceId: string; secret: string }> {
  const c = await call("pairing.create", { kind: "remote", scopes });
  return redeem(String(c.code), name);
}

/** Bounded wait (the witness MUST NOT hang). */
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
function auditText(q: string): string {
  try { return JSON.stringify(gw!.audit.tail({ q, limit: 300 })); } catch { return ""; }
}

/** The number of binding-refusal audit notes carrying the given request id. */
function refusalCount(id: string): number {
  const t = auditText("device.rpc_response_binding_refused");
  return t.split(id).length - 1;
}

/** The device effect settlement store (the REAL durable file). */
function settlementStore(dir: string): Array<Record<string, unknown>> {
  const file = join(dir, "device-effect-settlement.json");
  if (!existsSync(file)) return [];
  const j = JSON.parse(readFileSync(file, "utf8")) as { records?: Array<Record<string, unknown>> };
  return Array.isArray(j.records) ? j.records : [];
}

/** A one-shot request-id capture. */
function idCapture(): { promise: Promise<string>; capture: (id: string) => void } {
  let resolveId!: (id: string) => void;
  const promise = new Promise<string>((r) => { resolveId = r; });
  return { promise, capture: (id: string) => resolveId(id) };
}

/** A bounded witness step (the witness MUST NOT hang). */
function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolvePromise, rejectPromise) => {
    const t = setTimeout(() => rejectPromise(new Error("witness timeout (" + ms + "ms): " + label)), ms);
    p.then((v) => { clearTimeout(t); resolvePromise(v); }, (e: unknown) => { clearTimeout(t); rejectPromise(e instanceof Error ? e : new Error(String(e))); });
  });
}

/** An /api responder device: captures the request id and answers after
 *  holdMs (or stays silent when holdMs === null). */
function apiResponder(secret: string, behavior: (id: string) => { holdMs: number | null; result?: unknown }): Promise<WebSocket> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?secret=" + encodeURIComponent(secret));
    s.on("open", () => resolvePromise(s));
    s.on("message", (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as { type?: string; id?: string; method?: string };
      if (m.type !== "rpc:req" || typeof m.id !== "string") return;
      const b = behavior(m.id);
      if (b.holdMs === null) return;
      setTimeout(() => {
        try { s.send(JSON.stringify({ type: "rpc:res", id: m.id, result: b.result })); } catch { /* the socket may be gone */ }
      }, b.holdMs);
    });
    s.on("error", (e: Error) => rejectPromise(e));
  });
}

/** A direct-endpoint WS server (stands in for the device's direct socket
 *  side): captures the rpc:req ids and answers on demand. */
function directEndpoint(): { srv: WebSocketServer; url: string; waitForId: () => Promise<string>; answerLast: (result: unknown) => boolean } {
  const ids: string[] = [];
  const queue: string[] = [];
  let socket: WebSocket | null = null;
  const waiters: Array<(id: string) => void> = [];
  const srv = new WebSocketServer({ port: directPort });
  actives[actives.length - 1].servers.push(srv);
  srv.on("connection", (ws: WebSocket) => {
    socket = ws;
    ws.on("message", (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as { type?: string; id?: string };
      if (m.type !== "rpc:req" || typeof m.id !== "string") return;
      ids.push(m.id);
      queue.push(m.id);
      while (waiters.length > 0 && queue.length > 0) { const w = waiters.shift()!; w(queue.shift()!); }
    });
  });
  return {
    srv,
    url: "ws://127.0.0.1:" + directPort,
    // queue semantics: each waitForId gets the NEXT arriving request id.
    waitForId: () => new Promise((res) => { if (queue.length > 0) { res(queue.shift()!); return; } waiters.push(res); }),
    answerLast: (result: unknown): boolean => {
      const id = ids[ids.length - 1];
      if (!id || !socket) return false;
      try { socket.send(JSON.stringify({ type: "rpc:res", id, result })); return true; } catch { return false; }
    },
  };
}

/** The shared governed A->B rig: A (originator, read+write), B (the
 *  authorized target, paired + registered + offered t1 + granted t1). */
async function abRig(nameA: string, nameB: string) {
  const a = await pair(["read", "write"], nameA);
  const b = await pair(["read"], nameB);
  gw!.registry.register({ id: b.deviceId, name: nameB, kind: "remote", status: "connected", capabilities: ["tools"], conn: undefined, connectedAt: Date.now(), lastSeen: Date.now() });
  gw!.tools.offer(b.deviceId, [{ name: "t1" }]);
  gw!.grants.grant(b.deviceId, "t1");
  return { a, b };
}

// ============================================================================
// F-BC01 — the CORE counterexample (the /api client receive path): A =
// originator, B = the authorized target, C = an unrelated connection. A
// result arriving from C must NOT complete or remove the legitimate pending
// request (A->B) and must NOT be recorded as B's delivered effect.
// ============================================================================

test("F-BC01: a response from an UNRELATED connection NEVER completes or removes the legitimate pending request (A->B); B's genuine response settles it", async () => {
  const dir = await up({ deviceGoverned: true });
  const { a, b } = await abRig("f001-bc01-a", "f001-bc01-b");
  const c = await pair(["read"], "f001-bc01-c");
  const cap = idCapture();
  const wsB = await apiResponder(b.secret, (id) => { cap.capture(id); return { holdMs: 600, result: { from: "b", echoed: "tool.invoke" } }; });
  actives[actives.length - 1].sockets.push(wsB);
  const wsA = await deviceSocket(a.secret);
  actives[actives.length - 1].sockets.push(wsA);
  const callPromise = rpcOver(wsA, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: { x: 1 } }, 15000);
  const reqId = await withTimeout(cap.promise, 5000, "the dispatch reaching B");
  // C — an UNRELATED device — forges B's response on its OWN connection.
  const wsC = await deviceSocket(c.secret);
  actives[actives.length - 1].sockets.push(wsC);
  wsC.send(JSON.stringify({ type: "rpc:res", id: reqId, result: { forged: true } }));
  // the forged response is REFUSED by the binding (audited) — the pending
  // request lives on.
  await boundedWait(() => refusalCount(reqId), (n) => n >= 1, 3000, "the binding refusal for the forged response");
  // the forged response must NOT COMPLETE the pending request: within the
  // window before B's genuine response (600ms) the call is still open.
  const early = await Promise.race([
    callPromise.then((v: unknown) => ({ settled: true, v })),
    new Promise((r) => setTimeout(() => r({ settled: false }), 250)),
  ]);
  assert.equal(early.settled, false, "the forged response from C must NOT complete the pending request");
  // B's genuine response settles the call — with B's result, NEVER the
  // forged one (the forged response neither completed nor removed it).
  const result = await callPromise;
  assert.deepEqual(result, { from: "b", echoed: "tool.invoke" });
  // the effect settles DELIVERED — from B's genuine response only.
  await boundedWait(
    () => settlementStore(dir).find((r) => r.callerDeviceId === a.deviceId && r.targetDeviceId === b.deviceId) ?? null,
    (r) => r.state === "delivered",
    3000,
    "the delivered settlement from B's genuine response",
  );
  wsA.close(); wsB.close(); wsC.close();
});

test("F-BC01: a forged response NEVER records the delivered effect while the transport has NOT concluded; B's genuine response settles it afterwards (the pending was NOT removed)", async () => {
  const dir = await up({ deviceGoverned: true });
  const { a, b } = await abRig("f001-bc01-ledger-a", "f001-bc01-ledger-b");
  const c = await pair(["read"], "f001-bc01-ledger-c");
  const cap = idCapture();
  // B stays SILENT: the transport does NOT conclude on its own.
  const wsB = await apiResponder(b.secret, (id) => { cap.capture(id); return { holdMs: null }; });
  actives[actives.length - 1].sockets.push(wsB);
  const wsA = await deviceSocket(a.secret);
  actives[actives.length - 1].sockets.push(wsA);
  const callPromise = rpcOver(wsA, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: { x: 1 } }, 15000);
  callPromise.catch(() => { /* the terminal rejection (if any) never crashes the witness */ });
  const reqId = await withTimeout(cap.promise, 5000, "the dispatch reaching B");
  const wsC = await deviceSocket(c.secret);
  actives[actives.length - 1].sockets.push(wsC);
  wsC.send(JSON.stringify({ type: "rpc:res", id: reqId, result: { forged: true } }));
  await boundedWait(() => refusalCount(reqId), (n) => n >= 1, 3000, "the binding refusal for the forged response");
  // the durable record stays UNSETTLED (write-ahead intent committed): the
  // forged response NEVER produced a delivered settlement.
  const rec = settlementStore(dir).find((r) => r.callerDeviceId === a.deviceId && r.targetDeviceId === b.deviceId);
  assert.ok(rec, "the write-ahead intent is persisted BEFORE the dispatch");
  assert.equal(rec.state, "intent_committed");
  assert.equal(rec.settledAt, undefined);
  assert.ok(!auditText("device.effect_settled").includes("delivered"), "NO delivered settlement while the transport has NOT concluded");
  // B's genuine response STILL settles — the pending was NOT removed by the
  // forged response.
  wsB.send(JSON.stringify({ type: "rpc:res", id: reqId, result: { from: "b" } }));
  const result = await callPromise;
  assert.deepEqual(result, { from: "b" });
  await boundedWait(
    () => settlementStore(dir).find((r) => r.callerDeviceId === a.deviceId && r.targetDeviceId === b.deviceId) ?? null,
    (r) => r.state === "delivered",
    3000,
    "the delivered settlement from B's genuine response",
  );
  wsA.close(); wsB.close(); wsC.close();
});

// ============================================================================
// F-BC01 — the /node receive path: B joins through /node; a forged response
// from an unrelated /node connection is REFUSED; B's /node response settles
// through the bound connection.
// ============================================================================

test("F-BC01 (/node path): a forged response from an unrelated /node connection is REFUSED; B's /node response settles through the bound connection", async () => {
  const dir = await up({ deviceGoverned: true });
  const { a, b } = await abRig("f001-bc01-node-a", "f001-bc01-node-b");
  const c = await pair(["read"], "f001-bc01-node-c");
  // B joins through the /node surface (the identity comes from the pairing).
  const cap = idCapture();
  const wsB = await nodeSocket(b.secret, { name: "b-node", capabilities: ["tools"] });
  actives[actives.length - 1].sockets.push(wsB);
  wsB.on("message", (raw: Buffer) => {
    const m = JSON.parse(String(raw)) as { type?: string; id?: string; method?: string };
    if (m.type !== "rpc:req" || typeof m.id !== "string") return;
    cap.capture(m.id);
    setTimeout(() => { try { wsB.send(JSON.stringify({ type: "rpc:res", id: m.id, result: { from: "b-node" } })); } catch { /* noop */ } }, 400);
  });
  const wsA = await deviceSocket(a.secret);
  actives[actives.length - 1].sockets.push(wsA);
  const callPromise = rpcOver(wsA, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: { x: 1 } }, 15000);
  const reqId = await withTimeout(cap.promise, 5000, "the dispatch reaching B over its /node connection");
  // C — an UNRELATED device — forges the response from its OWN /node connection.
  const wsC = await nodeSocket(c.secret, { name: "c-node", capabilities: [] });
  actives[actives.length - 1].sockets.push(wsC);
  wsC.send(JSON.stringify({ type: "rpc:res", id: reqId, result: { forged: true } }));
  await boundedWait(() => refusalCount(reqId), (n) => n >= 1, 3000, "the binding refusal for the forged /node response");
  // B's genuine /node response settles the call.
  const result = await callPromise;
  assert.deepEqual(result, { from: "b-node" });
  // the effect settles DELIVERED from B's genuine response.
  await boundedWait(
    () => settlementStore(dir).find((r) => r.callerDeviceId === a.deviceId && r.targetDeviceId === b.deviceId) ?? null,
    (r) => r.state === "delivered",
    3000,
    "the delivered settlement from B's genuine response",
  );
  wsA.close(); wsB.close(); wsC.close();
});

// ============================================================================
// F-BC01 — the direct channel: the pending is bound to the direct connection;
// a forged response from an unrelated /api connection NEVER settles it; the
// genuine direct response settles it.
// ============================================================================

test("F-BC01 (direct channel): the pending is bound to the direct connection; a forged response from an unrelated /api connection NEVER settles it; the genuine direct response settles it", async () => {
  const dir = await up({ deviceGoverned: true });
  const { a, b } = await abRig("f001-bc01-dir-a", "f001-bc01-dir-b");
  const c = await pair(["read"], "f001-bc01-dir-c");
  const ep = directEndpoint();
  // B is reachable ONLY through the direct channel (no gateway conn).
  gw!.registry.update(b.deviceId, { addresses: [ep.url] });
  const wsA = await deviceSocket(a.secret);
  actives[actives.length - 1].sockets.push(wsA);
  // Step 1 — establish the direct socket: the probe dial opens the device's
  // direct connection (the EXISTING probe behaviour is UNTOUCHED by the fix;
  // the establishment dispatch concludes not_dispatched while the socket
  // opens as a side effect and becomes dev.direct).
  const establish = rpcOver(wsA, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: { phase: "establish" } }, 8000);
  establish.catch(() => { /* the establishment dispatch concludes not_dispatched */ });
  await boundedWait(
    () => (gw!.registry.get(b.deviceId)?.direct as WebSocket | undefined) ?? null,
    (d) => d.readyState === WebSocket.OPEN,
    5000,
    "the direct socket opening",
  );
  // Step 2 — the governed dispatch over the OPEN direct socket: the pending
  // is bound to the target device + the direct connection + its generation.
  const callPromise = rpcOver(wsA, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: { x: 1 } }, 15000);
  const reqId = await withTimeout(ep.waitForId(), 5000, "the dispatch reaching the direct endpoint");
  // C forges the response from an unrelated /api connection.
  const wsC = await deviceSocket(c.secret);
  actives[actives.length - 1].sockets.push(wsC);
  wsC.send(JSON.stringify({ type: "rpc:res", id: reqId, result: { forged: true } }));
  await boundedWait(() => refusalCount(reqId), (n) => n >= 1, 3000, "the binding refusal for the forged direct response");
  // the genuine DIRECT response settles the call.
  assert.equal(ep.answerLast({ from: "b-direct" }), true);
  const result = await callPromise;
  assert.deepEqual(result, { from: "b-direct" });
  // the effect settles DELIVERED from the genuine direct response.
  await boundedWait(
    () => settlementStore(dir).find((r) => r.targetDeviceId === b.deviceId && r.state === "delivered") ?? null,
    (r) => r.state === "delivered",
    3000,
    "the delivered settlement from the genuine direct response",
  );
  wsA.close(); wsC.close();
});

// ============================================================================
// F-BC01 — connection generations: after a RECONNECT a stale-generation
// response NEVER resolves the live pending request (conservative handling of
// replaced connections); the new connection serves new calls normally.
// ============================================================================

test("F-BC01 (connection generation): after a RECONNECT a stale-generation response NEVER resolves the live pending request; the new connection serves new calls normally", async () => {
  await up({ deviceGoverned: true });
  const { a, b } = await abRig("f001-bc01-re-a", "f001-bc01-re-b");
  const cap = idCapture();
  // B connects (generation 1) and stays SILENT on the first request.
  const wsB1 = await apiResponder(b.secret, (id) => { cap.capture(id); return { holdMs: null }; });
  actives[actives.length - 1].sockets.push(wsB1);
  const wsA = await deviceSocket(a.secret);
  actives[actives.length - 1].sockets.push(wsA);
  const firstCall = rpcOver(wsA, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: {} }, 6000);
  firstCall.catch(() => { /* the terminal rejection never crashes the witness */ });
  const reqId = await withTimeout(cap.promise, 5000, "the dispatch reaching B");
  // B RECONNECTS: a NEW connection replaces the old one.
  const wsB2 = await deviceSocket(b.secret);
  actives[actives.length - 1].sockets.push(wsB2);
  // (a) the OLD connection's delayed response (stale generation) ...
  wsB1.send(JSON.stringify({ type: "rpc:res", id: reqId, result: { stale: true } }));
  // (b) the OLD request id replayed on the NEW connection ...
  wsB2.send(JSON.stringify({ type: "rpc:res", id: reqId, result: { replay: true } }));
  // ... BOTH are REFUSED by the binding (replaced connection / generation).
  await boundedWait(() => refusalCount(reqId), (n) => n >= 2, 3000, "two binding refusals (stale generation + replay)");
  // the live pending request is NOT resolved by either response.
  const early = await Promise.race([
    firstCall.then((v: unknown) => ({ settled: true, v })),
    new Promise((r) => setTimeout(() => r({ settled: false }), 250)),
  ]);
  assert.equal(early.settled, false, "a stale-generation response must NOT resolve the live pending request");
  // a NEW call over the NEW connection serves normally (the binding does not
  // break the post-reconnect operation).
  wsB2.on("message", (raw: Buffer) => {
    const m = JSON.parse(String(raw)) as { type?: string; id?: string };
    if (m.type !== "rpc:req" || typeof m.id !== "string") return;
    try { wsB2.send(JSON.stringify({ type: "rpc:res", id: m.id, result: { from: "b-reconnected" } })); } catch { /* noop */ }
  });
  const second = await rpcOver(wsA, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: {} }, 8000);
  assert.deepEqual(second, { from: "b-reconnected" });
  wsA.close(); wsB1.close(); wsB2.close();
});

// ============================================================================
// F-BC01 — opt-OFF bit-identity: with the governed feature OFF the binding
// discipline is NEVER composed (the governed surface is absent) and the
// baseline device flow stands verbatim.
// ============================================================================

test("F-BC01 (opt-OFF bit-identity): governed OFF => the binding discipline is NOT composed; the baseline device flow stands verbatim", async () => {
  const dir = await up({ deviceGoverned: false });
  assert.equal(gw!.governedDevices, null, "the governed device surface is NOT composed (opt-OFF)");
  const { a, b } = await abRig("f001-bc01-off-a", "f001-bc01-off-b");
  const wsB = await apiResponder(b.secret, () => ({ holdMs: 50, result: { from: "b-off" } }));
  actives[actives.length - 1].sockets.push(wsB);
  const wsA = await deviceSocket(a.secret);
  actives[actives.length - 1].sockets.push(wsA);
  // the baseline A->B flow works verbatim (the same-connection response).
  const result = await rpcOver(wsA, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: {} }, 8000);
  assert.deepEqual(result, { from: "b-off" });
  // the binding discipline leaves NO trace in the baseline (no refusal
  // notes; no settlement store for a never-governed install).
  assert.ok(!auditText("device.rpc_response_binding_refused").includes("f001-bc01-off"), "NO binding-refusal note in the baseline");
  assert.equal(existsSync(join(dir, "device-effect-settlement.json")), false, "a NEVER-governed install creates NO settlement store (bit-identical)");
  wsA.close(); wsB.close();
});