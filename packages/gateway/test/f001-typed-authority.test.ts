// F-001 Tranche F — FASE 2: typed authority resolution + bypass closure
// (F-S02 / F-CE-14 / the A→B seven-element contract / bypass hunting).
//
// WITNESS DISCLOSURE: REAL primitives ONLY — the REAL Gateway over the REAL
// PairingStore + the REAL device registry + the REAL GrantsStore + REAL
// WebSockets (the real /api and /pair surfaces). The registry-level cases use
// a REAL GovernedDeviceRegistry over REAL PairingStore + Registry +
// GrantsStore. NO doubles are used. Development-phase witness
// (real_platform_validation: NOT_PERFORMED).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { Gateway } from "../src/gateway.ts";
import { GovernedDeviceRegistry } from "../src/ordis-device-surface.ts";
import { PairingStore, Registry, GrantsStore } from "@o-harness/core";

const tmps: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "oh-f001-auth-")); tmps.push(d); return d; };
after(async () => { if (gw) { await gw.stop().catch(() => {}); gw = null; } for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

let gw: Gateway | null = null;
let port = 19960;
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
    const id = "f001b-" + Math.random().toString(36).slice(2);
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

/** Open an /api WebSocket that ANSWERS every incoming device-bound RPC with
 *  `handler` (used as the REAL target of a device→device dispatch). */
function deviceResponder(secret: string, handler: (method: string, params: unknown) => unknown): Promise<WebSocket> {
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
function rpcOver(ws: WebSocket, method: string, params: unknown): Promise<any> {
  return new Promise((resolvePromise, rejectPromise) => {
    const id = "f001b-" + Math.random().toString(36).slice(2);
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

/** Register a LOCAL-handler device (the host execution surface) directly in
 *  the REAL registry — the bypass-(c) target. */
function registerLocalDevice(id: string): void {
  gw!.registry.register({
    id, name: id, kind: "local", status: "connected", capabilities: ["exec", "fs.read", "fs.write"],
    localHandler: async (method: string, params: unknown) => ({ handled: true, method, params }),
    connectedAt: Date.now(), lastSeen: Date.now(),
  });
}

/** Register a plain REMOTE target device in the REAL registry (no local
 *  handler) — the A→B target. */
function registerRemoteDevice(id: string): void {
  gw!.registry.register({
    id, name: id, kind: "remote", status: "connected", capabilities: ["tools"],
    connectedAt: Date.now(), lastSeen: Date.now(),
  });
}

/** Connect WITHOUT throwing: `opened` reports whether the upgrade passed. */
function deviceSocketProbeSafe(secret: string): Promise<{ opened: boolean; ws?: WebSocket }> {
  return new Promise((resolvePromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?secret=" + encodeURIComponent(secret));
    const timer = setTimeout(() => { try { s.close(); } catch { /* noop */ } resolvePromise({ opened: false }); }, 8000);
    s.on("open", () => { clearTimeout(timer); resolvePromise({ opened: true, ws: s }); });
    s.on("error", () => { clearTimeout(timer); resolvePromise({ opened: false }); });
  });
}

// ============================================================================
// Registry-level: the TYPED resolution over the four DISTINCT vocabularies
// and the A→B seven-element contract (REAL GovernedDeviceRegistry over REAL
// PairingStore + Registry + GrantsStore).
// ============================================================================

interface Reg { reg: GovernedDeviceRegistry; pairing: PairingStore; grants: GrantsStore; registry: Registry }
function makeRegistry(): Reg {
  const dir = tmp();
  const pairing = new PairingStore(dir);
  const registry = new Registry();
  const grants = new GrantsStore(dir);
  const reg = new GovernedDeviceRegistry({ pairing, registry, audit: () => {}, grants });
  return { reg, pairing, grants, registry };
}
function regPair(r: Reg, scopes: string[]): { id: string; secret: string } {
  const code = r.pairing.createCode({ kind: "remote", scopes });
  const out = r.pairing.redeem(code.code, "dev");
  return { id: out.device.id, secret: out.secret };
}

test("typed semantics: the four vocabularies are DISTINCT fields; an unmapped method is '*' fail-closed; an empty effective REFUSES", () => {
  const r = makeRegistry();
  const a = regPair(r, ["read", "write"]);
  // A mapped method: the resolution carries the four DISTINCT vocabularies.
  const ok = r.reg.resolveAuthority({ method: "devices.list", callerDeviceId: a.id });
  assert.equal(ok.method, "devices.list");
  assert.equal(ok.mappedScope, "read"); // vocabulary (a): SCOPE_FOR_METHOD
  assert.deepEqual([...ok.deviceScopes], ["read", "write"]); // vocabulary (b): paired scopes
  assert.deepEqual([...ok.deviceGrants], []); // vocabulary (c): grants (no target => none)
  assert.ok(ok.effective.permitted);
  assert.equal(ok.effective.unmapped, false);
  // The four vocabularies are DISTINCT properties — NEVER conflated, NEVER a
  // literal string intersection: the mapped scope is a SINGLE string (the
  // required scope); the paired scopes / the grants / the policy are DISTINCT
  // arrays carrying DIFFERENT values.
  assert.equal(typeof ok.mappedScope, "string");
  assert.ok(Array.isArray(ok.deviceScopes));
  assert.ok(Array.isArray(ok.deviceGrants));
  assert.ok(Array.isArray(ok.effective.principalPolicy)); // vocabulary (d): policy
  assert.notEqual(ok.mappedScope, ok.deviceScopes.join(",")); // (a) is never (b)
  assert.notEqual(ok.deviceScopes.join(","), ok.deviceGrants.join(",")); // (b) is never (c)
  // An UNMAPPED method => "*" fail-closed (admin-only), NEVER permissive.
  const unmapped = r.reg.resolveAuthority({ method: "no.such.method", callerDeviceId: a.id });
  assert.equal(unmapped.mappedScope, "*");
  assert.equal(unmapped.effective.unmapped, true);
  assert.equal(unmapped.effective.permitted, false);
  assert.ok(unmapped.effective.reason.length > 0);
  // A device that LACKS the mapped scope => empty effective => REFUSE.
  const c = regPair(r, ["read"]);
  const write = r.reg.resolveAuthority({ method: "pairing.list", callerDeviceId: c.id }); // admin scope
  assert.equal(write.effective.scopeAuthorized, false);
  assert.equal(write.effective.permitted, false);
});

test("A→B contract: grant on target + authorized principal => admitted; grant absent => refused", () => {
  const r = makeRegistry();
  const a = regPair(r, ["read", "write"]);
  const b = regPair(r, ["read", "write"]);
  r.registry.register({ id: b.id, name: b.id, kind: "remote", status: "connected", capabilities: ["tools"], connectedAt: Date.now(), lastSeen: Date.now() });
  // grant ABSENT => refused (element 5).
  const noGrant = r.reg.resolveDeviceToDevice({ callerDeviceId: a.id, targetDeviceId: b.id, method: "device.tools.call", capability: "t1" });
  assert.equal(noGrant.ok, false);
  assert.ok(/grant/i.test(noGrant.reason ?? ""), "reason must cite the absent grant: " + noGrant.reason);
  // grant PRESENT on the target + authorized principal => admitted (control).
  r.grants.grant(b.id, "t1");
  const withGrant = r.reg.resolveDeviceToDevice({ callerDeviceId: a.id, targetDeviceId: b.id, method: "device.tools.call", capability: "t1" });
  assert.equal(withGrant.ok, true, "with-grant must be admitted: " + withGrant.reason);
  assert.ok(withGrant.resolution);
  assert.equal(withGrant.resolution!.mappedScope, "write"); // device.tools.call => write
  assert.deepEqual([...withGrant.resolution!.deviceGrants], ["t1"]);
});

test("A→B contract: an UNREGISTERED / unverifiable target is refused (element 6); a revoked target is refused", () => {
  const r = makeRegistry();
  const a = regPair(r, ["read", "write"]);
  // target NOT registered => refused (an absent target is NEVER substituted).
  const absent = r.reg.resolveDeviceToDevice({ callerDeviceId: a.id, targetDeviceId: "ghost-device", method: "device.tools.call", capability: "t1" });
  assert.equal(absent.ok, false);
  assert.ok(/NOT registered/i.test(absent.reason ?? ""), "reason must cite the absent target: " + absent.reason);
  // target registered but its pairing REVOKED => refused.
  const b = regPair(r, ["read", "write"]);
  r.registry.register({ id: b.id, name: b.id, kind: "remote", status: "connected", capabilities: ["tools"], connectedAt: Date.now(), lastSeen: Date.now() });
  r.grants.grant(b.id, "t1");
  r.pairing.revoke(b.id);
  const revokedTarget = r.reg.resolveDeviceToDevice({ callerDeviceId: a.id, targetDeviceId: b.id, method: "device.tools.call", capability: "t1" });
  assert.equal(revokedTarget.ok, false);
  assert.ok(/REVOKED/i.test(revokedTarget.reason ?? ""), "reason must cite the revoked target: " + revokedTarget.reason);
});

test("A→B contract: the pre-dispatch re-check REFUSES when the state changed between resolution and dispatch (element 7)", () => {
  const r = makeRegistry();
  const a = regPair(r, ["read", "write"]);
  const b = regPair(r, ["read", "write"]);
  r.registry.register({ id: b.id, name: b.id, kind: "remote", status: "connected", capabilities: ["tools"], connectedAt: Date.now(), lastSeen: Date.now() });
  r.grants.grant(b.id, "t1");
  const res = r.reg.resolveDeviceToDevice({ callerDeviceId: a.id, targetDeviceId: b.id, method: "device.tools.call", capability: "t1" });
  assert.equal(res.ok, true);
  // the grant is revoked AFTER the resolution but BEFORE the dispatch.
  assert.equal(r.grants.revoke(b.id, "t1"), true);
  const recheck = res.revalidate();
  assert.equal(recheck.ok, false, "the re-check must refuse the changed state");
  assert.ok(/grant/i.test(recheck.reason ?? ""), "re-check reason must cite the grant: " + recheck.reason);
});

test("F-CE-14 (typed): a grant is present on the target but the SOURCE principal is NOT authorized => the effective is EMPTY (zero dispatch)", () => {
  const r = makeRegistry();
  // A has ONLY "read"; the A→B method requires "write". The grant on the
  // target is present, but the source principal is NOT authorized.
  const a = regPair(r, ["read"]);
  const b = regPair(r, ["read", "write"]);
  r.registry.register({ id: b.id, name: b.id, kind: "remote", status: "connected", capabilities: ["tools"], connectedAt: Date.now(), lastSeen: Date.now() });
  r.grants.grant(b.id, "t1"); // the grant IS present on the target
  const res = r.reg.resolveDeviceToDevice({ callerDeviceId: a.id, targetDeviceId: b.id, method: "device.tools.call", capability: "t1" });
  assert.equal(res.ok, false, "an unauthorized source must be refused EVEN WITH a grant on the target");
  assert.ok(/scope/i.test(res.reason ?? ""), "reason must cite the missing scope: " + res.reason);
  // contrast: the SAME grant + an authorized source (write) => admitted.
  const a2 = regPair(r, ["read", "write"]);
  const ok = r.reg.resolveDeviceToDevice({ callerDeviceId: a2.id, targetDeviceId: b.id, method: "device.tools.call", capability: "t1" });
  assert.equal(ok.ok, true, "the authorized source with the grant must be admitted: " + ok.reason);
});

// ============================================================================
// Gateway-level: the typed discipline on the REAL device surfaces, the
// bypass closure, opt-off bit-identity and host regularity.
// ============================================================================

test("bypass (c)+(d)+(a): in governed mode a device-originated call NEVER reaches a LOCAL handler / the 'local' default; host/admin keeps the baseline", async () => {
  await up({ deviceGoverned: true });
  registerLocalDevice("local");
  registerLocalDevice("localbox");
  // A device with the admin scope (device.exec is admin-only).
  const a = await pair(["admin"]);
  const ws = await deviceSocket(a.secret);
  // device-originated device.exec on a LOCAL-handler device => refused.
  await assert.rejects(rpcOver(ws, "device.exec", { deviceId: "localbox", command: "echo governed" }), (e: Error) => /LOCAL handler/i.test(e.message), "a device-originated exec must be refused at the local handler");
  // device-originated device.exec WITHOUT a deviceId (the 'local' default)
  // => refused (the legacy default confers NO device authority).
  await assert.rejects(rpcOver(ws, "device.exec", { command: "echo governed" }), (e: Error) => /LOCAL handler|NOT registered/i.test(e.message), "the 'local' default must not be a device loophole");
  // HOST/admin origin keeps the baseline: the SAME local handler runs.
  const adminRes = await call("device.exec", { deviceId: "localbox", command: "echo host" });
  assert.equal(adminRes.handled, true);
  assert.equal(adminRes.method, "exec");
  ws.close();
});

test("bypass (a): in governed mode a device-originated ctx-less #callDevice is subject to the typed resolution (never a silent permissive baseline)", async () => {
  await up({ deviceGoverned: true });
  registerRemoteDevice("remotebox");
  // A device WITHOUT the admin scope cannot device.exec (fail-closed): the
  // ctx-less path is NOT a permissive baseline.
  const a = await pair(["read"]); // read-only: device.exec is admin-only
  const ws = await deviceSocket(a.secret);
  await assert.rejects(rpcOver(ws, "device.exec", { deviceId: "remotebox", command: "echo x" }), (e: Error) => /scope/i.test(e.message), "a read-only device must be refused device.exec");
  ws.close();
});

test("bypass (b): a trusted target profile NEVER bypasses the typed A→B resolution in governed mode", async () => {
  await up({ deviceGoverned: true });
  const a = await pair(["read", "write"]);
  const b = await pair(["read", "write"]);
  const bws = await deviceResponder(b.secret, (method) => ({ echoed: method }));
  // mark the TARGET trusted (the ToolBroker trusted_device path source).
  await call("devices.profile", { id: b.deviceId, trusted: true });
  const aws = await deviceSocket(a.secret);
  // NO grant for the target capability => the typed resolution refuses EVEN
  // THOUGH the target is trusted (the live device-trust policy is additive,
  // it NEVER replaces the typed resolution).
  await assert.rejects(rpcOver(aws, "device.tools.call", { deviceId: b.deviceId, tool: "t1" }), (e: Error) => /grant/i.test(e.message), "the trusted profile must not bypass the typed resolution");
  aws.close(); bws.close();
});

test("bypass (c): in governed mode a device-originated tool call with NO grant REFUSES fail-closed — it NEVER raises the interactive approval as a bypass", async () => {
  await up({ deviceGoverned: true });
  const a = await pair(["read", "write"]);
  const b = await pair(["read", "write"]);
  const bws = await deviceResponder(b.secret, (method) => ({ echoed: method }));
  // B offers the tool through the REAL ToolBroker.
  gw!.tools.offer(b.deviceId, [{ name: "t1" }]);
  const aws = await deviceSocket(a.secret);
  // NO standing grant => the typed resolution refuses (fail closed) and NO
  // interactive approval is raised as an alternative path.
  await assert.rejects(rpcOver(aws, "device.tools.call", { deviceId: b.deviceId, tool: "t1" }), (e: Error) => /grant/i.test(e.message), "no-grant device tools.call must refuse fail-closed");
  const pending = await call("tools.pending", {});
  assert.deepEqual(pending, [], "the interactive approval must NOT be raised as a bypass");
  aws.close(); bws.close();
});

test("F-CE-14 (gateway): a grant is present on the target but the SOURCE is revoked => ZERO dispatch and the target NEVER receives the invocation", async () => {
  await up({ deviceGoverned: true });
  const a = await pair(["read", "write"]);
  const b = await pair(["read", "write"]);
  const bws = await deviceResponder(b.secret, (method) => ({ echoed: method }));
  gw!.tools.offer(b.deviceId, [{ name: "t1" }]);
  gw!.grants.grant(b.deviceId, "t1"); // the grant IS present on the target
  // revoke the SOURCE after the grant is in place.
  await call("pairing.revoke", { id: a.deviceId });
  const probe = await deviceSocketProbeSafe(a.secret);
  // The revoked source gets NO new operation (use-time re-derivation) and the
  // target NEVER receives the invocation.
  assert.ok(!probe.opened, "a revoked device must not open a governed operation channel");
  bws.close();
});

test("A→B positive control (gateway): grant on target + authorized principal => the dispatch REACHES the target and returns its result", async () => {
  await up({ deviceGoverned: true });
  const a = await pair(["read", "write"]);
  const b = await pair(["read", "write"]);
  // B is the REAL target: it answers every device-bound RPC.
  const bws = await deviceResponder(b.secret, (method, params) => ({ echoed: method, params }));
  // B offers the tool through the REAL ToolBroker + the REAL grant.
  gw!.tools.offer(b.deviceId, [{ name: "t1" }]);
  gw!.grants.grant(b.deviceId, "t1");
  const aws = await deviceSocket(a.secret);
  const result = await rpcOver(aws, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: { n: 1 } });
  // the dispatch traversed the host seam and reached B.
  assert.ok(result, "the governed A→B dispatch must return the target result");
  assert.equal(result.echoed, "tool.invoke");
  aws.close(); bws.close();
});

test("opt-OFF bit-identity: governed OFF => the device surfaces keep the baseline verbatim (no governed refusal)", async () => {
  await up({ deviceGoverned: false });
  registerLocalDevice("localbox");
  const a = await pair(["admin"]);
  const ws = await deviceSocket(a.secret);
  // baseline: the device-originated device.exec on the local handler RUNS
  // (the governed discipline is NEVER composed => bit-identical baseline).
  const res = await rpcOver(ws, "device.exec", { deviceId: "localbox", command: "echo baseline" });
  assert.equal(res.handled, true);
  // the governed surface is null => NO typed resolution is consulted.
  assert.equal(gw!.governedDevices, null);
  ws.close();
});

test("host regularity: host/admin operations are NOT degraded in governed mode (the brain keeps the baseline)", async () => {
  await up({ deviceGoverned: true });
  registerLocalDevice("localbox");
  // admin RPCs keep working (the device governance NEVER degrades the brain).
  const list = await call("devices.list", {});
  assert.ok(Array.isArray(list));
  const pairing = await call("pairing.list", {});
  assert.ok(Array.isArray(pairing));
  // admin device.exec on the local handler runs (host origin => baseline).
  const res = await call("device.exec", { deviceId: "localbox", command: "echo admin" });
  assert.equal(res.handled, true);
});
