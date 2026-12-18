// F-001 Tranche F — authenticated device identity, pairing and durable
// revocation at the Gateway (F-S01 / F-CE-13 / F-CE-16 / F-CE-17 /
// F-CE-01 / F-CE-02 / F-S04 / GF-6).
//
// WITNESS DISCLOSURE: REAL primitives ONLY — the REAL Gateway over the
// REAL PairingStore + the REAL device registry + REAL WebSockets (the
// real /pair, /node and /api surfaces). The persistence failures are
// REAL filesystem states (the target store file is replaced by a
// directory so the atomic rename genuinely fails — EPERM on this
// platform; NO doubles are used). NO model-provider or platform-API
// double is needed by this file. Development-phase witness
// (real_platform_validation: NOT_PERFORMED).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { Gateway } from "../src/gateway.ts";
import { GovernedDeviceRegistry } from "../src/ordis-device-surface.ts";
import { PairingStore, Registry } from "@o-harness/core";

const tmps: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "oh-f001-dev-")); tmps.push(d); return d; };
after(async () => { if (gw) { await gw.stop().catch(() => {}); gw = null; } for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

let gw: Gateway | null = null;
let port = 19900;
async function up(opts: { deviceGoverned?: boolean; dir?: string } = {}) {
  port += 1; // fresh port per start: keeps undici connection pools off a stopped server
  if (gw) { await gw.stop().catch(() => {}); gw = null; }
  const dir = opts.dir ?? tmp();
  gw = new Gateway({ port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", deviceGoverned: opts.deviceGoverned === true }, dir);
  await gw.start();
  return dir;
}

/** RPC as admin (token). */
function call(method: string, params: unknown): Promise<any> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?token=" + gw!.config.token);
    const id = "f001a-" + Math.random().toString(36).slice(2);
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

/** Connect WITHOUT throwing: `opened` reports whether the upgrade passed
 *  (a revoked device is refused at the upgrade — 401). */
function deviceSocketProbe(secret: string): Promise<{ opened: boolean; ws?: WebSocket }> {
  return new Promise((resolvePromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?secret=" + encodeURIComponent(secret));
    const timer = setTimeout(() => { try { s.close(); } catch { /* noop */ } resolvePromise({ opened: false }); }, 8000);
    s.on("open", () => { clearTimeout(timer); resolvePromise({ opened: true, ws: s }); });
    s.on("error", () => { clearTimeout(timer); resolvePromise({ opened: false }); });
  });
}

/** Send one RPC over an OPEN socket; resolve with the result, reject
 *  with the error the gateway sent. */
function rpcOver(ws: WebSocket, method: string, params: unknown): Promise<any> {
  return new Promise((resolvePromise, rejectPromise) => {
    const id = "f001-" + Math.random().toString(36).slice(2);
    const timer = setTimeout(() => { try { ws.close(); } catch { /* noop */ } rejectPromise(new Error("rpc timeout " + method)); }, 8000);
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
async function pair(scopes: string[]): Promise<{ deviceId: string; secret: string }> {
  const code = await call("pairing.create", { kind: "remote", scopes });
  const res = await fetch("http://127.0.0.1:" + port + "/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: code.code, name: "f001-device" }) });
  const j = (await res.json()) as { ok: boolean; deviceId?: string; secret?: string; error?: string };
  assert.ok(j.ok, "pair redeem: " + JSON.stringify(j));
  return { deviceId: j.deviceId!, secret: j.secret! };
}

/** Connect to /node, send ONE Hello, report the outcome: the Welcome
 *  (registration accepted) or an explicit close (governed refusal). */
function nodeHello(credential: string, hello: Record<string, unknown>, via: "secret" | "token" = "secret"): Promise<{ welcome?: { nodeId?: string }; closeCode?: number }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/node?" + via + "=" + encodeURIComponent(credential));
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

// ---------------------------------------------------------------------------
// F-CE-13 — device A declares the identity or the tools of device B: REFUSED
// ---------------------------------------------------------------------------

test("F-CE-13 (governed): device A offering device B's tools is REFUSED (identity provenance — F-S01)", async () => {
  await up({ deviceGoverned: true });
  const a = await pair(["read", "write"]);
  const b = await pair(["read", "write"]);
  const ws = await deviceSocket(a.secret);
  // A claims B's identity in the tool offer:
  const refused = rpcOver(ws, "device.tools.offer", { deviceId: b.deviceId, tools: [{ name: "pretender-tool", description: "x" }] });
  await assert.rejects(refused, (e: Error) => /F-S01/.test(e.message));
  // B's offered tools are UNCHANGED (nothing was offered under B by A):
  const tools = await call("device.tools.list", {});
  assert.ok(!tools[b.deviceId] || (tools[b.deviceId] ?? []).length === 0, "B must have NO tools offered under its identity by A");
  // A CAN offer its OWN tools (the identity matches the pairing):
  const ok = await rpcOver(ws, "device.tools.offer", { tools: [{ name: "own-tool", description: "x" }] });
  assert.ok(ok.ok);
  assert.equal(ok.deviceId, a.deviceId);
  ws.close();
});

test("F-CE-13 (governed): a /node Hello claiming another device's identity is REFUSED (F-S01)", async () => {
  await up({ deviceGoverned: true });
  const a = await pair(["read", "write"]);
  const b = await pair(["read", "write"]);
  // B registers through its OWN authenticated pairing:
  const bReg = await nodeHello(b.secret, { name: "b-device", capabilities: [] });
  assert.ok(bReg.welcome, "B registers under its own identity");
  // A connects authenticated through ITS pairing and claims B's id:
  const outcome = await nodeHello(a.secret, { deviceId: b.deviceId, name: "pretender", capabilities: ["exec"] });
  // the connection is closed EXPLICITLY (policy violation) — NO Hello
  // replaces another device's identity:
  assert.equal(outcome.closeCode, 1008);
  // B's registration stays B's (the registry still lists B):
  const devices = await call("devices.list", {});
  assert.ok(devices.some((d: { id: string }) => d.id === b.deviceId));
  // A registering with ITS OWN identity works:
  const aReg = await nodeHello(a.secret, { name: "a-device", capabilities: [] });
  assert.ok(aReg.welcome);
  assert.equal(aReg.welcome?.nodeId, a.deviceId);
  const devices2 = await call("devices.list", {});
  assert.ok(devices2.some((d: { id: string }) => d.id === a.deviceId));
  assert.ok(devices2.some((d: { id: string }) => d.id === b.deviceId));
});

test("opt-OFF (bit-identity): the baseline identity surfaces stand verbatim (an install never governed keeps the baseline)", async () => {
  await up({ deviceGoverned: false }); // default OFF
  const a = await pair(["read", "write"]);
  const b = await pair(["read", "write"]);
  // The governed surface is NOT composed (null => the discipline is
  // NEVER consulted => the legacy path is bit-identical):
  assert.equal(gw!.governedDevices, null);
  const ws = await deviceSocket(a.secret);
  // BASELINE: the caller-provided id is honoured (legacy_default
  // PRESERVE — the governed discipline requires the explicit opt-in):
  const res = await rpcOver(ws, "device.tools.offer", { deviceId: b.deviceId, tools: [{ name: "baseline-offer", description: "x" }] });
  assert.ok(res.ok);
  assert.equal(res.deviceId, b.deviceId);
  ws.close();
  // BASELINE: the /node id resolution is verbatim (a claimed id is used):
  const outcome = await nodeHello(a.secret, { deviceId: "baseline-node-id", name: "baseline", capabilities: [] });
  assert.ok(outcome.welcome);
  assert.equal(outcome.welcome?.nodeId, "baseline-node-id");
});

// ---------------------------------------------------------------------------
// F-CE-17 — a revoked device with an OPEN WebSocket: NO new operation
// ---------------------------------------------------------------------------

test("F-CE-17 (governed): a revoked device with an OPEN connection gets NO new operation; reconnect NEVER recovers authority", async () => {
  const dir = await up({ deviceGoverned: true });
  const a = await pair(["read", "write"]);
  const ws = await deviceSocket(a.secret);
  // the device operates while the pairing is current:
  const before = await rpcOver(ws, "devices.list", {});
  assert.ok(Array.isArray(before));
  // the operator revokes the device (the EXISTING admin pairing path):
  await call("pairing.revoke", { id: a.deviceId });
  // the SAME open connection now gets NO new operation: the admission is
  // re-derived AT USE TIME — the revocation closes it:
  await assert.rejects(rpcOver(ws, "devices.list", {}), (e: Error) => /REVOKED/.test(e.message));
  ws.close();
  // a reconnect with the OLD secret NEVER recovers authority (the
  // upgrade is refused — the pairing record is terminal):
  const reconnect = await deviceSocketProbe(a.secret);
  assert.ok(!reconnect.opened, "a revoked device can NEVER reconnect");
  if (reconnect.ws) { try { reconnect.ws.close(); } catch { /* noop */ } }
  // durability: a restart keeps the terminal revocation:
  await gw!.stop(); gw = null;
  port += 1;
  gw = new Gateway({ port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", deviceGoverned: true }, dir);
  await gw.start();
  assert.ok(gw.pairing.get(a.deviceId)?.revokedAt, "revokedAt is durably represented across the restart");
  assert.equal(gw.pairing.auth(a.secret), undefined);
  const reconnect2 = await deviceSocketProbe(a.secret);
  assert.ok(!reconnect2.opened, "reconnect NEVER recovers authority (terminal)");
  if (reconnect2.ws) { try { reconnect2.ws.close(); } catch { /* noop */ } }
});

// ---------------------------------------------------------------------------
// F-CE-01 / F-CE-02 — registered ≠ paired; revocation terminal
// ---------------------------------------------------------------------------

test("F-CE-01 (governed): a registration WITHOUT a pairing is OBSERVABLE but confers ZERO governed operations", async () => {
  const dir = await up({ deviceGoverned: true });
  // A host-driven /node registration WITHOUT any pairing record (the
  // admin token is the host authority — F-01: an unpaired device can at
  // most be LISTED AS UNPAIRED):
  const outcome = await nodeHello(gw!.config.token, { deviceId: "ghost-1", name: "ghost", capabilities: ["exec"] }, "token");
  assert.ok(outcome.welcome, "the registration succeeds (observation)");
  // the device is OBSERVABLE through the EXISTING registry:
  const devices = await call("devices.list", {});
  assert.ok(devices.some((d: { id: string }) => d.id === "ghost-1"));
  // the governed lifecycle reports it as registered WITHOUT a pairing —
  // and the governed admission REFUSES every operation:
  const gov = gw!.governedDevices!;
  assert.equal(gov.lifecycleOf("ghost-1"), "registered");
  const adm = gov.admitOperation("ghost-1", "device.exec");
  assert.ok(!adm.ok);
  assert.match(adm.reason!, /ZERO governed operations/);
  // the declared capability is a SELECTOR: it NEVER produces an
  // admission by itself (no governed surface exists):
  assert.equal(gov.surfaceFor("ghost-1"), null);
  // the registration was audited WITH its pairing provenance:
  const auditRaw = readFileSync(join(dir, "audit", "audit.jsonl"), "utf-8");
  const notes = auditRaw.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { event: string; meta?: { deviceId?: string; paired?: boolean } });
  const reg = notes.find((n) => n.event === "device.governed_registration" && n.meta?.deviceId === "ghost-1");
  assert.ok(reg, "the governed registration note is audited");
  assert.equal(reg!.meta?.paired, false);
});

test("F-CE-02 (governed): a revoked device is TERMINAL — the old secret NEVER works again (even across a restart)", async () => {
  const dir = await up({ deviceGoverned: true });
  const a = await pair(["read", "write"]);
  assert.ok(gw!.pairing.auth(a.secret), "the device authenticates while paired");
  await call("pairing.revoke", { id: a.deviceId });
  // the old secret is dead in-process:
  assert.equal(gw!.pairing.auth(a.secret), undefined);
  // ...and across a restart (terminal + durable):
  await gw!.stop(); gw = null;
  port += 1;
  gw = new Gateway({ port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", deviceGoverned: true }, dir);
  await gw.start();
  assert.equal(gw!.pairing.auth(a.secret), undefined);
  assert.ok(gw!.pairing.get(a.deviceId)?.revokedAt);
  // a revoked device is NEVER re-paired through the old secret: a fresh
  // pairing requires a FRESH code (the old secret material is gone).
  const code = await call("pairing.create", { kind: "remote", scopes: ["read"] });
  const res = await fetch("http://127.0.0.1:" + port + "/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: code.code, name: "fresh" }) });
  const j = (await res.json()) as { ok: boolean; deviceId?: string; secret?: string };
  assert.ok(j.ok);
  assert.notEqual(j.deviceId, a.deviceId);
  assert.ok(j.secret);
});

// ---------------------------------------------------------------------------
// F-S01 — distinct devices NEVER automatically share a principal
// ---------------------------------------------------------------------------

test("F-S01 (governed): distinct devices NEVER automatically share a principal (continuity rides the EXISTING associations)", async () => {
  await up({ deviceGoverned: true });
  const a = await pair(["read", "write"]);
  const b = await pair(["read", "write"]);
  assert.notEqual(a.deviceId, b.deviceId);
  const gov = gw!.governedDevices!;
  // each device binds to ITS OWN pairing record (host-assigned id):
  const sa = gov.surfaceFor(a.deviceId);
  const sb = gov.surfaceFor(b.deviceId);
  assert.ok(sa && sa.deviceId === a.deviceId && sa.pairingRef === a.deviceId);
  assert.ok(sb && sb.deviceId === b.deviceId && sb.pairingRef === b.deviceId);
  // admitting A NEVER admits B (and vice versa):
  assert.ok(gov.admitOperation(a.deviceId, "devices.list").ok);
  assert.ok(gov.admitOperation(b.deviceId, "devices.list").ok);
  // revoking B leaves A untouched (no shared principal, no cascade):
  await call("pairing.revoke", { id: b.deviceId });
  assert.ok(!gov.admitOperation(b.deviceId, "devices.list").ok);
  assert.ok(gov.admitOperation(a.deviceId, "devices.list").ok);
  assert.equal(gov.surfaceFor(b.deviceId), null);
  assert.ok(gov.surfaceFor(a.deviceId));
});

// ---------------------------------------------------------------------------
// F-CE-16 (gateway level) — persistence failure: NO false authority
// ---------------------------------------------------------------------------

test("F-CE-16 (governed): a persistence failure during pairing or revocation produces NO false authority", async () => {
  const dir = await up({ deviceGoverned: true });
  const devPath = join(dir, "pairing", "devices.json");
  // --- pairing (redeem) failure ---
  const code = await call("pairing.create", { kind: "remote", scopes: ["read", "write"] });
  const backup1 = readFileSync(devPath, "utf-8");
  rmSync(devPath, { recursive: true, force: true });
  mkdirSync(devPath); // the atomic rename onto a directory GENUINELY fails
  try {
    const res = await fetch("http://127.0.0.1:" + port + "/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: code.code, name: "x" }) });
    const j = (await res.json()) as { ok: boolean; error?: string };
    assert.ok(!j.ok, "the redemption must FAIL (the persistence failure propagates)");
    assert.ok(j.error && j.error.length > 0);
  } finally {
    rmSync(devPath, { recursive: true, force: true });
    writeFileSync(devPath, backup1, "utf-8");
  }
  // NO false authority: NO device was created ...
  const list = await call("pairing.list", {});
  assert.equal((list ?? []).length, 0);
  // ...and the interrupted code cannot materialize a second device: a
  // FRESH code re-issues the pairing (exactly ONE device).
  const code2 = await call("pairing.create", { kind: "remote", scopes: ["read", "write"] });
  const res2 = await fetch("http://127.0.0.1:" + port + "/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: code2.code, name: "y" }) });
  const j2 = (await res2.json()) as { ok: boolean; deviceId?: string; secret?: string };
  assert.ok(j2.ok);
  assert.equal((await call("pairing.list", {})).length, 1);
  // --- revocation failure ---
  const backup2 = readFileSync(devPath, "utf-8");
  rmSync(devPath, { recursive: true, force: true });
  mkdirSync(devPath);
  try {
    await assert.rejects(call("pairing.revoke", { id: j2.deviceId! }), (e: Error) => e.message.length > 0);
  } finally {
    rmSync(devPath, { recursive: true, force: true });
    writeFileSync(devPath, backup2, "utf-8");
  }
  // NO false revocation attestation: the device still authenticates ...
  assert.ok(gw!.pairing.auth(j2.secret!));
  // ...and the retry succeeds (terminal + durable):
  await call("pairing.revoke", { id: j2.deviceId! });
  assert.equal(gw!.pairing.auth(j2.secret!), undefined);
});

// ---------------------------------------------------------------------------
// F-S04 — stopping the gateway is NOT a terminal identity revocation
// ---------------------------------------------------------------------------

test("F-S04 (governed): stopping the gateway is NOT a terminal identity revocation (shutdown ≠ revoke — distinct semantics)", async () => {
  const dir = await up({ deviceGoverned: true });
  const a = await pair(["read", "write"]);
  // an open device connection + a clean gateway stop:
  const ws = await deviceSocket(a.secret);
  const r0 = await rpcOver(ws, "devices.list", {});
  assert.ok(Array.isArray(r0));
  ws.close();
  await gw!.stop(); gw = null;
  // restart: the identity SURVIVES, is NOT revoked, keeps its scopes:
  port += 1;
  gw = new Gateway({ port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", deviceGoverned: true }, dir);
  await gw.start();
  assert.equal(gw!.pairing.get(a.deviceId)?.revokedAt, undefined);
  assert.ok(gw!.pairing.auth(a.secret));
  assert.deepEqual(gw!.pairing.get(a.deviceId)?.scopes, ["read", "write"]);
  // the device reconnects and operates (a shutdown NEVER revokes):
  const ws2 = await deviceSocket(a.secret);
  const r = await rpcOver(ws2, "devices.list", {});
  assert.ok(Array.isArray(r));
  ws2.close();
});

// ---------------------------------------------------------------------------
// F-06 — lifecycle observability + the governed surface shape
// ---------------------------------------------------------------------------

test("F-06 (governed): the lifecycle states are observable (paired → registered → revoked; terminal)", async () => {
  await up({ deviceGoverned: true });
  const a = await pair(["read", "write"]);
  const gov = gw!.governedDevices!;
  // paired (not registered yet):
  assert.equal(gov.lifecycleOf(a.deviceId), "paired");
  // register through the /node seam (the device connects):
  const outcome = await nodeHello(a.secret, { name: "phone", capabilities: ["tools"] });
  assert.ok(outcome.welcome);
  // registered — OBSERVABLE, NOT authority:
  assert.equal(gov.lifecycleOf(a.deviceId), "registered");
  // revoked — TERMINAL:
  await call("pairing.revoke", { id: a.deviceId });
  assert.equal(gov.lifecycleOf(a.deviceId), "revoked");
  assert.equal(gov.surfaceFor(a.deviceId), null);
});

test("GovernedDeviceSurface: declaredCapabilities is a SELECTOR (never a grant); health() is explicit", async () => {
  await up({ deviceGoverned: true });
  const a = await pair(["read", "write"]);
  // register through the /node seam declaring capabilities:
  const outcome = await nodeHello(a.secret, { name: "phone", capabilities: ["fs.read", "monitor.status"] });
  assert.ok(outcome.welcome);
  const gov = gw!.governedDevices!;
  const surface = gov.surfaceFor(a.deviceId);
  assert.ok(surface);
  assert.equal(surface!.deviceId, a.deviceId);
  assert.equal(surface!.pairingRef, a.deviceId);
  assert.deepEqual([...surface!.declaredCapabilities], ["fs.read", "monitor.status"]);
  // the SELECTOR is a frozen snapshot — it confers NOTHING by itself:
  assert.ok(Object.isFrozen(surface!.declaredCapabilities));
  // health(): explicit, observable state (NO silent failure; the secret
  // material is NEVER present — F-N03):
  const health = surface!.health();
  assert.equal(health.paired, true);
  assert.equal(health.registered, true);
  assert.equal(health.revoked, false);
  assert.equal(health.lifecycle, "registered");
  assert.ok(!JSON.stringify(health).includes(a.secret), "the secret material must NEVER appear in the observable state");
});

// ---------------------------------------------------------------------------
// Backpressure — the bounded admission window (GF-1 surface discipline)
// ---------------------------------------------------------------------------

test("GovernedDeviceSurface: the bounded admission window fails closed (backpressure — NO unbounded buffer)", () => {
  // REAL primitives: the REAL PairingStore + the REAL Registry; the
  // bounded window is the surface under test (disclosed development
  // rig — NOT real-platform validation).
  const dir = tmp();
  const pairing = new PairingStore(dir);
  const registry = new Registry();
  const code = pairing.createCode({});
  const { device } = pairing.redeem(code.code, "bp-device");
  const gov = new GovernedDeviceRegistry({ pairing, registry, audit: () => {}, maxInFlightPerDevice: 2 });
  assert.ok(gov.tryAcquireAdmission(device.id));
  assert.ok(gov.tryAcquireAdmission(device.id));
  assert.equal(gov.inFlightCount(device.id), 2);
  // the bound is EXHAUSTED: a third acquisition REFUSES (no buffering):
  assert.ok(!gov.tryAcquireAdmission(device.id));
  assert.equal(gov.inFlightCount(device.id), 2);
  gov.releaseAdmission(device.id);
  assert.equal(gov.inFlightCount(device.id), 1);
  assert.ok(gov.tryAcquireAdmission(device.id));
  gov.releaseAdmission(device.id);
  gov.releaseAdmission(device.id);
  assert.equal(gov.inFlightCount(device.id), 0);
});

test("GovernedDeviceSurface: the admission window releases after each completed operation (no leak)", async () => {
  await up({ deviceGoverned: true });
  const a = await pair(["read"]);
  const ws = await deviceSocket(a.secret);
  // 15 sequential governed operations — the window (default bound 8)
  // releases every time: NO leak, NO accumulation.
  for (let i = 0; i < 15; i++) {
    const r = await rpcOver(ws, "devices.list", {});
    assert.ok(Array.isArray(r));
  }
  const gov = gw!.governedDevices!;
  assert.equal(gov.inFlightCount(a.deviceId), 0);
  ws.close();
});
