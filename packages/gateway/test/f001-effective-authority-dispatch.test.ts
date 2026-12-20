// F-001 Tranche F — F-R02: the EFFECTIVE AUTHORITY + DISPATCH BOUNDARY
// counterexamples (F-BC02): the TYPED authority resolution keeps the FOUR
// frozen vocabularies DISTINCT (RPC scope · paired scopes · target grant ·
// principal policy), an unmapped method is "*" fail-closed, an EMPTY
// effective REFUSES, and the ExecutionContext is propagated from the device
// surface ALL THE WAY into the ToolBroker / #callDevice / #callTransport —
// the ctx-less permissive path can NEVER admit a device-originated call in
// governed mode (the dispatch gate re-validates immediately before EACH
// attempt).
//
// WITNESS DISCLOSURE: REAL primitives ONLY — the REAL Gateway over the REAL
// PairingStore + the REAL device registry + the REAL GrantsStore + REAL
// WebSockets (the real /api and /pair surfaces). The registry-level cases
// use a REAL GovernedDeviceRegistry over REAL PairingStore + Registry +
// GrantsStore. NO doubles are used. Development-phase witness
// (real_platform_validation: NOT_PERFORMED).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { Gateway } from "../src/gateway.ts";
import { GovernedDeviceRegistry } from "../src/ordis-device-surface.ts";
import { PairingStore, Registry, GrantsStore } from "@o-harness/core";

const tmps: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "oh-f001-fr02-")); tmps.push(d); return d; };

const actives: Array<{ gw: Gateway; sockets: WebSocket[] }> = [];
after(async () => {
  for (const r of actives) { for (const s of r.sockets) { try { s.close(); } catch { /* noop */ } } await r.gw.stop().catch(() => {}); }
  for (const d of tmps) rmSync(d, { recursive: true, force: true });
});

let gw: Gateway | null = null;
let port = 19850; // below every other f001 range (parallel-suite safe)
async function up(opts: { deviceGoverned?: boolean; dir?: string } = {}) {
  port += 1; // fresh port per start: keeps undici connection pools off a stopped server
  if (gw) { await gw.stop().catch(() => {}); gw = null; }
  const dir = opts.dir ?? tmp();
  gw = new Gateway({ port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", deviceGoverned: opts.deviceGoverned === true }, dir);
  await gw.start();
  actives.push({ gw, sockets: [] });
  return dir;
}

/** RPC as admin (token). */
function call(method: string, params: unknown): Promise<any> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?token=" + gw!.config.token);
    const id = "f001fr02-" + Math.random().toString(36).slice(2);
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
    const id = "f001fr02-" + Math.random().toString(36).slice(2);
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
  const res = await fetch("http://127.0.0.1:" + port + "/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: code.code, name: "f001-fr02-device" }) });
  const j = (await res.json()) as { ok: boolean; deviceId?: string; secret?: string; error?: string };
  assert.ok(j.ok, "pair redeem: " + JSON.stringify(j));
  return { deviceId: j.deviceId!, secret: j.secret! };
}

/** The REAL registry over REAL stores (the typed-resolution witness rig). */
function makeRegistry(dir: string) {
  const pairing = new PairingStore(dir);
  const registry = new Registry();
  const grants = new GrantsStore(dir);
  const gov = new GovernedDeviceRegistry({ pairing, registry, audit: () => {}, grants });
  return { pairing, registry, grants, gov };
}

/** Pair through the REAL PairingStore primitives. */
function regPair(r: ReturnType<typeof makeRegistry>, scopes: string[], name: string): { deviceId: string; secret: string } {
  const code = r.pairing.createCode({ kind: "remote", scopes });
  const out = r.pairing.redeem(code.code, name);
  return { deviceId: out.device.id, secret: out.secret };
}

/** Register a plain REMOTE target device in the REAL registry. */
function registerRemoteDevice(r: ReturnType<typeof makeRegistry>, id: string): void {
  r.registry.register({ id, name: id, kind: "remote", status: "connected", capabilities: ["tools"], connectedAt: Date.now(), lastSeen: Date.now() });
}

const auditText = (g: Gateway, event: string): string => {
  try { return JSON.stringify(g.audit.tail({ q: event, limit: 20 })); } catch { return ""; }
};

// ============================================================================
// (a) — in governed mode a device-originated call with NO grant REFUSES
// fail-closed and NEVER raises the interactive approval as a bypass; the
// target receives ZERO invocations.
// ============================================================================

test("F-BC02 (a): in governed mode a device-originated call with NO grant REFUSES fail-closed — the interactive approval is NEVER raised as a bypass; the target receives ZERO invocations", async () => {
  await up({ deviceGoverned: true });
  const a = await pair(["read", "write"]);
  const b = await pair(["read", "write"]);
  let bTargetCalls = 0;
  const bws = await deviceResponder(b.secret, (method) => { bTargetCalls += 1; return { echoed: method }; });
  actives[actives.length - 1].sockets.push(bws);
  gw!.tools.offer(b.deviceId, [{ name: "t1" }]);
  // NO grant on the target.
  const aws = await deviceSocket(a.secret);
  actives[actives.length - 1].sockets.push(aws);
  await assert.rejects(
    rpcOver(aws, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: { x: 1 } }),
    (e: Error) => /grant/i.test(e.message),
    "the no-grant device-originated call refuses fail-closed",
  );
  // the interactive approval is NEVER raised as an alternative path.
  const pending = await call("tools.pending", {});
  assert.deepEqual(pending, [], "the interactive approval must NOT be raised as a bypass");
  // ZERO dispatch: the target NEVER received the invocation.
  assert.equal(bTargetCalls, 0, "the refused call NEVER reached the target");
  // the refusal is audited with BOTH ends.
  const refused = auditText(gw!, "device.governed_ab_refused");
  assert.ok(refused.includes(a.deviceId) && refused.includes(b.deviceId), "the refusal audit carries both ends");
  aws.close(); bws.close();
});

// ============================================================================
// (b) — an unmapped method is "*" fail-closed (NEVER permissive, even for an
// admin-scoped source) through the typed A→B resolution.
// ============================================================================

test("F-BC02 (b): an unmapped method is '*' fail-closed through the typed A→B resolution — NEVER satisfied, even by the maximum device scopes", () => {
  const r = makeRegistry(tmp());
  const a = regPair(r, ["read", "write"], "fr02-a");
  const admin = regPair(r, ["admin", "write", "read"], "fr02-admin");
  const b = regPair(r, ["read", "write"], "fr02-b");
  registerRemoteDevice(r, b.deviceId);
  r.grants.grant(b.deviceId, "t1");
  for (const dev of [a, admin]) {
    const res = r.gov.resolveDeviceToDevice({ callerDeviceId: dev.deviceId, targetDeviceId: b.deviceId, method: "ords.cancel", capability: "t1" });
    assert.equal(res.ok, false, "an unmapped A→B method is NEVER admitted");
    assert.equal(res.resolution!.mappedScope, "*");
    assert.equal(res.resolution!.effective.unmapped, true);
    assert.match(String(res.reason), /UNMAPPED|fail-closed/);
    // the revalidation carries the SAME "*" discipline (the dispatch gate
    // re-derives the LIVE authority — an unmapped method NEVER revalidates).
    const reval = res.revalidate();
    assert.equal(reval.ok, false);
  }
  // CONTROL: a MAPPED method with the grant is admitted (the refusal above
  // was the UNMAPPED "*" — never a vacuous refusal).
  const ok = r.gov.resolveDeviceToDevice({ callerDeviceId: a.deviceId, targetDeviceId: b.deviceId, method: "device.tools.call", capability: "t1" });
  assert.equal(ok.ok, true, "the mapped control must be admitted: " + ok.reason);
});

// ============================================================================
// (c) — an EMPTY effective REFUSES: an unpaired caller and an EMPTY scope
// set derive an EMPTY authority (conservative refusal of an unfunded
// capability — the D-W01 discipline).
// ============================================================================

test("F-BC02 (c): an EMPTY effective REFUSES — an unpaired caller and an EMPTY scope set derive an empty authority (fail closed)", () => {
  const r = makeRegistry(tmp());
  const a = regPair(r, ["read", "write"], "fr02-c-a");
  const b = regPair(r, ["read", "write"], "fr02-c-b");
  registerRemoteDevice(r, b.deviceId);
  r.grants.grant(b.deviceId, "t1");
  // an UNPAIRED caller: the effective is EMPTY (no pairing record).
  const unpaired = r.gov.resolveAuthority({ method: "device.tools.call", callerDeviceId: "ghost-fr02", targetDeviceId: b.deviceId, capability: "t1" });
  assert.equal(unpaired.effective.permitted, false);
  assert.match(String(unpaired.effective.reason), /pairing/i);
  const unpairedAB = r.gov.resolveDeviceToDevice({ callerDeviceId: "ghost-fr02", targetDeviceId: b.deviceId, method: "device.tools.call", capability: "t1" });
  assert.equal(unpairedAB.ok, false);
  // an EMPTY scope set: the derived principal policy is EMPTY (a deny-all
  // ceiling — fail closed) => the effective is EMPTY.
  const empty = regPair(r, [], "fr02-empty");
  const res = r.gov.resolveAuthority({ method: "devices.list", callerDeviceId: empty.deviceId });
  assert.equal(res.effective.permitted, false);
  assert.deepEqual([...res.deviceScopes], []);
  assert.deepEqual([...res.effective.principalPolicy], [], "an empty scope set derives an EMPTY principal policy");
  assert.equal(res.effective.policyCovers, false);
  // CONTROL: the paired caller with the grant is admitted.
  const ok = r.gov.resolveDeviceToDevice({ callerDeviceId: a.deviceId, targetDeviceId: b.deviceId, method: "device.tools.call", capability: "t1" });
  assert.equal(ok.ok, true, "the authorized control must be admitted: " + ok.reason);
});

// ============================================================================
// (d) — the FOUR vocabularies stay DISTINCT: a grant on the target does NOT
// elevate the call when the SOURCE principal is unauthorized (the grant is
// a permission WITHIN the ceiling — AU-5 — NEVER a way to exceed it).
// ============================================================================

test("F-BC02 (d): the four vocabularies stay DISTINCT — a grant on the target NEVER elevates an unauthorized source (registry level)", () => {
  const r = makeRegistry(tmp());
  // A has ONLY "read"; device.tools.call maps to "write". The grant on the
  // target IS present, but the SOURCE principal is NOT authorized.
  const a = regPair(r, ["read"], "fr02-d-a");
  const b = regPair(r, ["read", "write"], "fr02-d-b");
  registerRemoteDevice(r, b.deviceId);
  r.grants.grant(b.deviceId, "t1");
  const res = r.gov.resolveDeviceToDevice({ callerDeviceId: a.deviceId, targetDeviceId: b.deviceId, method: "device.tools.call", capability: "t1" });
  assert.equal(res.ok, false, "an unauthorized source is refused EVEN WITH a grant on the target");
  assert.match(String(res.reason), /scope/i);
  const resolution = res.resolution!;
  // the FOUR vocabularies are DISTINCT typed fields — NEVER conflated:
  // (a) the RPC scope is a SINGLE string from SCOPE_FOR_METHOD; (b) the
  // paired scopes; (c) the target grants; (d) the derived principal policy.
  assert.equal(resolution.mappedScope, "write"); // (a)
  assert.deepEqual([...resolution.deviceScopes], ["read"]); // (b)
  assert.deepEqual([...resolution.deviceGrants], ["t1"]); // (c) — the grant IS present
  assert.deepEqual([...resolution.effective.principalPolicy], ["read"], "(d) the derived policy is DISTINCT from the raw paired scopes");
  assert.equal(resolution.effective.grantCurrent, true, "the grant IS current — the refusal rests on the SOURCE, never the grant");
  assert.equal(resolution.effective.scopeAuthorized, false);
  assert.equal(resolution.effective.policyCovers, false);
  assert.equal(resolution.effective.permitted, false);
  // the grant NEVER influences the principal policy (AU-5: a permission
  // WITHIN the ceiling — NEVER a way to exceed it).
  assert.notEqual(resolution.deviceGrants.join(","), resolution.effective.principalPolicy.join(","));
  // CONTROL: the SAME grant + an authorized source => admitted.
  const a2 = regPair(r, ["read", "write"], "fr02-d-a2");
  const ok = r.gov.resolveDeviceToDevice({ callerDeviceId: a2.deviceId, targetDeviceId: b.deviceId, method: "device.tools.call", capability: "t1" });
  assert.equal(ok.ok, true, "the authorized source with the grant must be admitted: " + ok.reason);
  assert.deepEqual([...ok.resolution!.effective.principalPolicy], ["read", "write"]);
});

test("F-BC02 (d) (gateway): a read-only source with a grant on the target is refused by the typed ceiling — ZERO dispatch to the target", async () => {
  await up({ deviceGoverned: true });
  const b = await pair(["read", "write"]);
  const c = await pair(["read"]); // READ-ONLY ceiling
  let bTargetCalls = 0;
  const bws = await deviceResponder(b.secret, (method) => { bTargetCalls += 1; return { echoed: method }; });
  actives[actives.length - 1].sockets.push(bws);
  gw!.tools.offer(b.deviceId, [{ name: "t1" }]);
  gw!.grants.grant(b.deviceId, "t1"); // the grant IS present on the target
  const cws = await deviceSocket(c.secret);
  actives[actives.length - 1].sockets.push(cws);
  await assert.rejects(
    rpcOver(cws, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: {} }),
    (e: Error) => /scope/i.test(e.message),
    "the read-only source is refused by the typed ceiling even with a grant on the target",
  );
  assert.equal(bTargetCalls, 0, "ZERO dispatch reached the target");
  cws.close(); bws.close();
});

// ============================================================================
// (e) — in governed mode a device-originated call NEVER takes the ctx-less
// permissive path: the ExecutionContext is ALWAYS present and re-validated
// at dispatch (the dispatch gate re-derives the typed authority
// immediately before EACH attempt).
// ============================================================================

test("F-BC02 (e): the governed A→B dispatch carries the ExecutionContext end-to-end — the dispatch REACHES the target through the governed path", async () => {
  await up({ deviceGoverned: true });
  const a = await pair(["read", "write"]);
  const b = await pair(["read", "write"]);
  let bTargetCalls = 0;
  const bws = await deviceResponder(b.secret, (method) => { bTargetCalls += 1; return { echoed: method }; });
  actives[actives.length - 1].sockets.push(bws);
  gw!.tools.offer(b.deviceId, [{ name: "t1" }]);
  gw!.grants.grant(b.deviceId, "t1");
  const aws = await deviceSocket(a.secret);
  actives[actives.length - 1].sockets.push(aws);
  const result = await rpcOver(aws, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: { n: 1 } });
  assert.ok(result, "the governed dispatch returns the target result");
  assert.equal(result.echoed, "tool.invoke");
  assert.equal(bTargetCalls, 1, "the dispatch reached the target EXACTLY once");
  // the success is audited with BOTH ends (never smoothed).
  const govCall = auditText(gw!, "device.governed_call");
  assert.ok(govCall.includes(a.deviceId) && govCall.includes(b.deviceId), "the audit carries BOTH ends");
  aws.close(); bws.close();
});

test("F-BC02 (e): the #callDevice governed-origin path refuses BEFORE the transport when the target lost its pairing — ZERO additional dispatch (the ctx-less permissive path NEVER admitted it)", async () => {
  await up({ deviceGoverned: true });
  const a = await pair(["admin", "read", "write"]);
  const b = await pair(["admin", "read", "write"]);
  let bTargetCalls = 0;
  const bws = await deviceResponder(b.secret, (method) => { bTargetCalls += 1; return { echoed: method }; });
  actives[actives.length - 1].sockets.push(bws);
  // device.exec maps to "admin" (A carries it); the capability ?? method
  // discipline binds the target capability => the target carries the grant.
  gw!.grants.grant(b.deviceId, "exec");
  const aws = await deviceSocket(a.secret);
  actives[actives.length - 1].sockets.push(aws);
  // the FIRST governed device.exec dispatch REACHES the target (the
  // ExecutionContext rides the dispatch: the transport gate admits it).
  const first = await rpcOver(aws, "device.exec", { deviceId: b.deviceId, command: "echo fr02" });
  assert.ok(first, "the governed device.exec dispatch returns: " + JSON.stringify(first));
  assert.equal(bTargetCalls, 1);
  // the target is REVOKED — the NEXT device-originated dispatch must be
  // refused by the governed chain BEFORE the transport (the typed A→B
  // resolution refuses; the permissive path is NEVER admitted).
  await call("pairing.revoke", { id: b.deviceId });
  await assert.rejects(
    rpcOver(aws, "device.exec", { deviceId: b.deviceId, command: "echo fr02" }),
    (e: Error) => /REVOKED/i.test(e.message),
    "the target lost its pairing => the dispatch is refused before the transport",
  );
  assert.equal(bTargetCalls, 1, "ZERO additional dispatch reached the target after the target revocation");
  aws.close(); bws.close();
});

test("F-BC02 (e): the dispatch gate re-validates the LIVE authority — a target unregistration / pairing revocation between resolution and dispatch REFUSES", () => {
  const r = makeRegistry(tmp());
  const a = regPair(r, ["read", "write"], "fr02-gate-a");
  const b = regPair(r, ["read", "write"], "fr02-gate-b");
  registerRemoteDevice(r, b.deviceId);
  r.grants.grant(b.deviceId, "t1");
  const res = r.gov.resolveDeviceToDevice({ callerDeviceId: a.deviceId, targetDeviceId: b.deviceId, method: "device.tools.call", capability: "t1" });
  assert.equal(res.ok, true);
  // the target is UNREGISTERED between the resolution and the dispatch.
  r.registry.remove(b.deviceId);
  const reval = res.revalidate();
  assert.equal(reval.ok, false, "the pre-dispatch revalidation refuses the unregistered target");
  assert.match(String(reval.reason), /NOT registered/i);
  // the grant revoked between resolution and dispatch also refuses.
  r.registry.register({ id: b.deviceId, name: b.deviceId, kind: "remote", status: "connected", capabilities: ["tools"], connectedAt: Date.now(), lastSeen: Date.now() });
  assert.equal(r.grants.revoke(b.deviceId, "t1"), true);
  const reval2 = res.revalidate();
  assert.equal(reval2.ok, false, "the pre-dispatch revalidation refuses the revoked grant");
  assert.match(String(reval2.reason), /grant/i);
  // the target pairing REVOKED between resolution and dispatch also refuses
  // (the target must remain a CURRENT paired principal).
  r.grants.grant(b.deviceId, "t1"); // re-grant for the target-pairing revocation case
  r.pairing.revoke(b.deviceId);
  const reval3 = res.revalidate();
  assert.equal(reval3.ok, false, "the pre-dispatch revalidation refuses the revoked target pairing");
  assert.match(String(reval3.reason), /REVOKED/i);
});

test("F-BC02 (e) (structural): the principalPolicy collapse is REMOVED and the ctx-less permissive path is fail-closed for a governed origin", () => {
  const surfaceSrc = readFileSync(new URL("../src/ordis-device-surface.ts", import.meta.url), "utf-8");
  const gatewaySrc = readFileSync(new URL("../src/gateway.ts", import.meta.url), "utf-8");
  // the four vocabularies are resolved through DISTINCT typed derivations —
  // the collapse "principalPolicy = deviceScopes" is GONE.
  assert.ok(!/const principalPolicy = deviceScopes;/.test(surfaceSrc), "the principalPolicy collapse is REMOVED (the vocabularies stay DISTINCT)");
  assert.ok(/#principalPolicyFor/.test(surfaceSrc), "the principal policy is derived through its OWN typed derivation");
  assert.ok(/#policyCovers/.test(surfaceSrc), "the policy-ceiling check is DISTINCT from the paired-scope check");
  // the ExecutionContext rides from the device surface into the dispatch.
  assert.ok(/#governedDispatchContext/.test(gatewaySrc), "the governed dispatch context exists (the ExecutionContext rides the dispatch)");
  assert.ok(/governedOrigin \? false : true/.test(gatewaySrc), "the ctx-less permissive path FAILS CLOSED for a governed origin");
  assert.ok(/tools\.call\(targetDevice, tool, p\?\.args, "client", undefined, governedCtx\)/.test(gatewaySrc), "the governed ExecutionContext is threaded into tools.call");
});

// ============================================================================
// the target-side checks: a registered-but-UNPAIRED target is NEVER a
// governed A→B target; a self-target is REFUSED (the INDEPENDENT source
// principal); the target capability DECLARATION is re-derived live.
// ============================================================================

test("F-BC02 (target): a registered-but-UNPAIRED target is NEVER a governed A→B target; a self-target is REFUSED (the INDEPENDENT source principal)", () => {
  const r = makeRegistry(tmp());
  const a = regPair(r, ["read", "write"], "fr02-t-a");
  // a registration WITHOUT a pairing record (registration alone confers
  // ZERO governed authority — F-N01/F-CE-01 applied to the target).
  r.registry.register({ id: "reg-only-fr02", name: "reg-only", kind: "remote", status: "connected", capabilities: ["tools"], connectedAt: Date.now(), lastSeen: Date.now() });
  r.grants.grant("reg-only-fr02", "t1");
  const unpairedTarget = r.gov.resolveDeviceToDevice({ callerDeviceId: a.deviceId, targetDeviceId: "reg-only-fr02", method: "device.tools.call", capability: "t1" });
  assert.equal(unpairedTarget.ok, false);
  assert.match(String(unpairedTarget.reason), /NO pairing record/i);
  // a self-target: the A→B contract requires an INDEPENDENT source principal.
  const selfTarget = r.gov.resolveDeviceToDevice({ callerDeviceId: a.deviceId, targetDeviceId: a.deviceId, method: "device.tools.call", capability: "t1" });
  assert.equal(selfTarget.ok, false);
  assert.match(String(selfTarget.reason), /INDEPENDENT source principal/i);
  // CONTROL: a CURRENT paired target with the grant is admitted.
  const b = regPair(r, ["read", "write"], "fr02-t-b");
  registerRemoteDevice(r, b.deviceId);
  r.grants.grant(b.deviceId, "t1");
  const ok = r.gov.resolveDeviceToDevice({ callerDeviceId: a.deviceId, targetDeviceId: b.deviceId, method: "device.tools.call", capability: "t1" });
  assert.equal(ok.ok, true, "the paired control must be admitted: " + ok.reason);
});

// ============================================================================
// opt-OFF bit-identity: governed OFF => the device-originated A→B tool call
// keeps the BASELINE verbatim (NO governed dispatch context; the governed
// discipline is NEVER composed).
// ============================================================================

test("F-BC02 (opt-OFF bit-identity): governed OFF => the device-originated A→B tool call keeps the baseline verbatim", async () => {
  await up({ deviceGoverned: false });
  assert.equal(gw!.governedDevices, null, "opt-OFF: the governed device surface is ABSENT");
  const a = await pair(["read", "write"]);
  const b = await pair(["read", "write"]);
  let bTargetCalls = 0;
  const bws = await deviceResponder(b.secret, (method) => { bTargetCalls += 1; return { echoed: method }; });
  actives[actives.length - 1].sockets.push(bws);
  gw!.tools.offer(b.deviceId, [{ name: "t1" }]);
  gw!.grants.grant(b.deviceId, "t1");
  const aws = await deviceSocket(a.secret);
  actives[actives.length - 1].sockets.push(aws);
  // the baseline: the device-originated call runs verbatim (the governed
  // dispatch discipline is NEVER composed => bit-identical).
  const result = await rpcOver(aws, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: { n: 1 } });
  assert.ok(result, "the baseline A→B call stands verbatim: " + JSON.stringify(result));
  assert.equal(result.echoed, "tool.invoke");
  assert.equal(bTargetCalls, 1);
  aws.close(); bws.close();
});

// V02 supplement: authority REDUCTION (not only revocation)
// between admission and dispatch — the dispatch gate re-derives the LIVE
// set in BOTH directions.
test("F-BC02 (e) (reduction): authority REDUCED between resolution and dispatch — the reduced capability REFUSES while the SURVIVING capability still dispatches (the gate re-derives the LIVE set: NEVER the admission-time snapshot, NEVER a blanket refusal)", () => {
  const r = makeRegistry(tmp());
  const a = regPair(r, ["read", "write"], "fr02-reduction-a");
  const b = regPair(r, ["read", "write"], "fr02-reduction-b");
  registerRemoteDevice(r, b.deviceId);
  // the target's authority SET: {t1, t2}.
  r.grants.grant(b.deviceId, "t1");
  r.grants.grant(b.deviceId, "t2");
  // ADMISSION-TIME resolutions for BOTH capabilities (the snapshot an
  // admission-time authority would ride).
  const resT1 = r.gov.resolveDeviceToDevice({ callerDeviceId: a.deviceId, targetDeviceId: b.deviceId, method: "device.tools.call", capability: "t1" });
  const resT2 = r.gov.resolveDeviceToDevice({ callerDeviceId: a.deviceId, targetDeviceId: b.deviceId, method: "device.tools.call", capability: "t2" });
  assert.equal(resT1.ok, true, "t1 resolves at admission time");
  assert.equal(resT2.ok, true, "t2 resolves at admission time");
  // REDUCTION between admission and dispatch: the set SHRINKS {t1,t2} -> {t2}
  // (the authority is REDUCED, NOT revoked: the target stays paired+registered).
  assert.equal(r.grants.revoke(b.deviceId, "t1"), true, "the t1 grant is revoked (the set reduces)");
  // the REDUCED capability refuses at the dispatch gate (the stale
  // admission-time snapshot NEVER rides the dispatch).
  const revalT1 = resT1.revalidate();
  assert.equal(revalT1.ok, false, "the reduced capability (t1) REFUSES at the dispatch gate");
  assert.match(String(revalT1.reason), /grant/i);
  // the SURVIVING capability STILL dispatches (the gate re-derives the LIVE
  // reduced set — it is NEVER a blanket refusal of every call to the target).
  const revalT2 = resT2.revalidate();
  assert.equal(revalT2.ok, true, "the surviving capability (t2) STILL dispatches under the reduced authority");
});
