// F-001 Tranche F — FASE 6: the mandatory counterexample sweep
// (F-CE-01..F-CE-18) — the sweep documentation + the EXPLICIT gap-fill
// witnesses (F-CE-07 / F-CE-08 / F-CE-09) + the bypass-hunting confirmations.
//
// SWEEP MAPPING (the F-CE -> covering-test documentation; every ID is covered
// by an EXPLICITLY labeled test):
//   F-CE-01  f001-device-identity.test.ts — "F-CE-01 (governed): a registration
//            WITHOUT a pairing is OBSERVABLE but confers ZERO governed operations"
//            (+ the F-INT-W1 witness step 2: ghost registration + declared
//            capabilities are a SELECTOR, never authority).
//   F-CE-02  f001-device-identity.test.ts — "F-CE-02 (governed): a revoked device
//            is TERMINAL — the old secret NEVER works again" (+ witness step 7).
//   F-CE-03  f001-ambient-presence.test.ts — "F-CE-03: a device event forges its
//            origin ... claims IGNORED, origin runtime-stamped" (+ witness step 3:
//            forged identity claims structurally IGNORED).
//   F-CE-04  f001-ambient-presence.test.ts — "F-CE-04: an ambient wake emits a
//            PROPOSAL without an authorized decision — NO launch" (+ witness
//            step 4: the PROPOSAL / AUTHORIZED decision / launch separation).
//   F-CE-05  f001-ambient-presence.test.ts — "F-CE-05: an over-depth device event
//            chain is DROPPED fail-closed; unverified or foreign causality refs
//            are REFUSED".
//   F-CE-06  f001-ambient-presence.test.ts — "F-CE-06: a retransmitted device
//            event (same dedupKey) is deduplicated" (+ witness step 3 and the
//            witness restart phase: dedup survives a real restart).
//   F-CE-07  THIS FILE (explicit gap-fill): device A calls a tool on device B
//            with NO grant intersection — REFUSED (registry-level TYPED
//            resolution + gateway-level zero dispatch).
//   F-CE-08  THIS FILE (explicit gap-fill): a device calls a method UNMAPPED in
//            SCOPE_FOR_METHOD — REFUSED ("*" fail-closed, never satisfied;
//            registry-level + gateway-level, governed AND baseline).
//   F-CE-09  f001-governed-ingress.test.ts — "F-04 (execution-time
//            re-validation): a pairing revoked AFTER admission but BEFORE
//            cognitive acquisition REFUSES the queued turn" + THIS FILE
//            (explicit reinforcement): a pairing/grant revoked AFTER receipt but
//            BEFORE execution REFUSES at execution (no stale authority).
//   F-CE-10  f001-effect-durability.test.ts — the effect-side + wake-side
//            recovery witnesses (operator-visible intervention; NEVER automatic
//            resume; NEVER blind replay).
//   F-CE-11  f001-effect-durability.test.ts — persisted governed device under
//            opt-OFF REFUSED on the legacy path; never-governed install keeps
//            the baseline bit-identical.
//   F-CE-12  f001-governed-ingress.test.ts — the isolation witnesses (grants /
//            missions / conversational context — isolation BEFORE data
//            acquisition).
//   F-CE-13  f001-device-identity.test.ts — foreign identity claims REFUSED
//            (tool offers + /node Hello).
//   F-CE-14  f001-typed-authority.test.ts — grant present on the target but the
//            SOURCE principal unauthorized/revoked — ZERO dispatch.
//   F-CE-15  f001-ambient-presence.test.ts — two devices emitting the same event
//            identifier — NO contamination.
//   F-CE-16  f001-pairing-hardening.test.ts + f001-device-identity.test.ts —
//            persistence failures during pairing/revocation — NO false authority.
//   F-CE-17  f001-device-identity.test.ts + f001-governed-ingress.test.ts — a
//            revoked device with an OPEN connection/WS gets NO new operation.
//   F-CE-18  f001-effect-durability.test.ts — a non-idempotent tool without
//            durable guarantees is REFUSED (no legacy bypass); the write-ahead
//            ordering witness.
//
// BYPASS-HUNTING CONFIRMATIONS (this file adds the missing explicit labels):
//   registration alone (F-CE-01 + witness step 2) / unmapped method (F-CE-08
//   below) / no-grant (F-CE-07 below) / revoked-open-socket (F-CE-09 below +
//   the existing F-CE-17 tests) / legacy fallback (the existing F-CE-11 tests)
//   / local-handler substitution (F-CE-07 below: a LOCAL-handler target is NOT
//   a device target).
//
// WITNESS DISCLOSURE: REAL primitives ONLY — the REAL Gateway over the REAL
// PairingStore + the REAL device registry + the REAL GrantsStore + the REAL
// GovernedDeviceRegistry + REAL WebSockets (the real /api + /pair surfaces).
// NO doubles are used in this file. Development-phase witness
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
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "oh-f001-sweep-")); tmps.push(d); return d; };

const actives: Array<{ gw: Gateway; sockets: WebSocket[] }> = [];
after(async () => {
  for (const r of actives) { for (const s of r.sockets) { try { s.close(); } catch { /* noop */ } } await r.gw.stop().catch(() => {}); }
  for (const d of tmps) rmSync(d, { recursive: true, force: true });
});

let gw: Gateway | null = null;
let port = 19950;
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
    const id = "f001sw-" + Math.random().toString(36).slice(2);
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

/** RPC over an open device WebSocket. */
function rpcOver(ws: WebSocket, method: string, params: unknown): Promise<any> {
  return new Promise((resolvePromise, rejectPromise) => {
    const id = "f001sw-" + Math.random().toString(36).slice(2);
    const timer = setTimeout(() => rejectPromise(new Error("rpc timeout " + method)), 8000);
    ws.on("message", function onMsg(raw: Buffer) {
      const m = JSON.parse(String(raw)) as { type?: string; id?: string; result?: unknown; error?: unknown };
      if (m.type !== "rpc:res" || m.id !== id) return;
      ws.off("message", onMsg); clearTimeout(timer);
      if (m.error !== undefined) rejectPromise(new Error(String(m.error)));
      else resolvePromise(m.result);
    });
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

/** Pair a device through the REAL host surfaces (pairing.create + /pair redeem). */
async function pair(scopes: string[], name: string): Promise<{ deviceId: string; secret: string }> {
  const c = await call("pairing.create", { kind: "remote", scopes });
  return redeem(String(c.code), name);
}

/** The REAL registry over REAL stores (the typed-resolution witness rig). */
function makeRegistry(dir: string) {
  const pairing = new PairingStore(dir);
  const registry = new Registry();
  const grants = new GrantsStore(dir);
  const gov = new GovernedDeviceRegistry({ pairing, registry, audit: () => {}, grants });
  return { pairing, registry, grants, gov };
}

/** Pair a device through the REAL PairingStore primitives (the same
 *  createCode + redeem discipline the gateway surfaces use). */
function regPair(pairing: PairingStore, scopes: string[], name: string): { deviceId: string; secret: string } {
  const code = pairing.createCode({ kind: "remote", scopes });
  const out = pairing.redeem(code.code, name);
  return { deviceId: out.device.id, secret: out.secret };
}

/** Open an /api WebSocket that answers every device-bound RPC with `handler`. */
function responderSocket(secret: string, handler: (method: string, params: unknown) => unknown): Promise<WebSocket> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?secret=" + encodeURIComponent(secret));
    s.on("open", () => resolvePromise(s));
    s.on("message", (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as { type?: string; id?: string; method?: string; params?: unknown };
      if (m.type !== "rpc:req" || typeof m.id !== "string") return;
      try { s.send(JSON.stringify({ type: "rpc:res", id: m.id, result: handler(String(m.method ?? ""), m.params) })); }
      catch { s.send(JSON.stringify({ type: "rpc:res", id: m.id, error: "responder failure" })); }
    });
    s.on("error", (e: Error) => rejectPromise(e));
  });
}

// ============================================================================
// F-CE-07 — device A calls a tool on device B with NO grant intersection:
// REFUSED. The refusal rests on the TYPED resolution over the FOUR DISTINCT
// vocabularies (SCOPE_FOR_METHOD mapped scope / paired scopes / grants /
// principal policy) — NEVER a literal string intersection (the binding
// precision (1) of the acceptance verdict).
// ============================================================================

test("F-CE-07 (typed resolution): A->B WITHOUT the grant intersection REFUSES — the four vocabularies stay DISTINCT typed fields (never a literal intersection); the grant presence is the control", () => {
  const { pairing, registry, grants, gov } = makeRegistry(tmp());
  const a = regPair(pairing, ["read", "write"], "a");
  const b = regPair(pairing, ["read"], "b");
  registry.register({ id: b.deviceId, name: "b", kind: "remote", status: "connected", capabilities: ["tools"], conn: undefined, connectedAt: Date.now(), lastSeen: Date.now() });
  // NO grant on the target => the typed resolution REFUSES (element 5).
  const res = gov.resolveDeviceToDevice({ callerDeviceId: a.deviceId, targetDeviceId: b.deviceId, method: "device.tools.call", capability: "t1" });
  assert.equal(res.ok, false, "no grant intersection => REFUSED");
  assert.match(String(res.reason), /grant/i);
  // TYPED-resolution witness: the resolution fields are DISTINCT typed
  // inputs — the mapped scope is a SINGLE string from SCOPE_FOR_METHOD, the
  // paired scopes + the grants are SEPARATE arrays. A literal string
  // intersection would conflate them; the EMPTY grant set does NOT blank the
  // mapped-scope field (the vocabularies NEVER merge).
  const r = res.resolution!;
  assert.equal(r.mappedScope, "write"); // vocabulary (a): SCOPE_FOR_METHOD["device.tools.call"]
  assert.deepEqual([...r.deviceScopes], ["read", "write"]); // vocabulary (b): the PAIRED scopes
  assert.deepEqual([...r.deviceGrants], []); // vocabulary (c): the GRANTS (empty — no grant)
  assert.equal(r.effective.permitted, false);
  assert.equal(r.effective.grantCurrent, false);
  assert.ok(Array.isArray(r.effective.principalPolicy)); // vocabulary (d): distinct
  // CONTROL: the grant on the target makes the SAME resolution succeed (the
  // refusal above was the MISSING GRANT — never a vacuous refusal).
  grants.grant(b.deviceId, "t1");
  const res2 = gov.resolveDeviceToDevice({ callerDeviceId: a.deviceId, targetDeviceId: b.deviceId, method: "device.tools.call", capability: "t1" });
  assert.equal(res2.ok, true);
  assert.equal(res2.resolution!.effective.grantCurrent, true);
  // LOCAL-handler substitution: the host execution surface is NEVER a device
  // target (bypass (c) at the typed-resolution level).
  registry.register({ id: "localbox", name: "localbox", kind: "local", status: "connected", capabilities: ["exec"], conn: undefined, localHandler: async () => ({ handled: true }), connectedAt: Date.now(), lastSeen: Date.now() });
  grants.grant("localbox", "t1");
  const resLocal = gov.resolveDeviceToDevice({ callerDeviceId: a.deviceId, targetDeviceId: "localbox", method: "device.tools.call", capability: "t1" });
  assert.equal(resLocal.ok, false);
  assert.match(String(resLocal.reason), /LOCAL handler/i);
});

test("F-CE-07 (gateway): the no-grant-intersection A->B call REFUSES and the target receives ZERO invocations (no dispatch); the audit records both ends", async () => {
  await up({ deviceGoverned: true });
  const a = await pair(["read", "write"], "f001-sweep-a");
  const b = await pair(["read"], "f001-sweep-b");
  // B registers through the REAL registry seam + offers the tool; NO grant.
  gw!.registry.register({ id: b.deviceId, name: "b", kind: "remote", status: "connected", capabilities: ["tools"], conn: undefined, connectedAt: Date.now(), lastSeen: Date.now() });
  let targetCalls = 0;
  const wsB = await responderSocket(b.secret, (method) => { targetCalls += 1; return { echoed: method }; });
  actives[actives.length - 1].sockets.push(wsB);
  gw!.tools.offer(b.deviceId, [{ name: "t1" }]);
  const wsA = await deviceSocket(a.secret);
  actives[actives.length - 1].sockets.push(wsA);
  // The device-originated A->B call REFUSES (the typed resolution gates
  // BEFORE the broker/dispatch).
  await assert.rejects(rpcOver(wsA, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: { x: 1 } }), /grant|authority/i);
  // ZERO dispatch: the target NEVER received the invocation.
  assert.equal(targetCalls, 0, "the refused call NEVER reached the target");
  // The refusal is audited with BOTH ends.
  const notes = gw!.audit.tail({ q: "device.governed_ab_refused", limit: 10 });
  const text = JSON.stringify(notes);
  assert.ok(text.includes(a.deviceId) && text.includes(b.deviceId), "the refusal audit carries both ends");
  wsA.close(); wsB.close();
});

// ============================================================================
// F-CE-08 — a device calls a method UNMAPPED in SCOPE_FOR_METHOD: REFUSED
// ("*" fail-closed, NEVER satisfied). The discipline stands in governed mode
// AND in the baseline (opt-OFF) — the unmapped "*" is the FROZEN fail-closed
// default, never a permissive default.
// ============================================================================

test("F-CE-08 (typed resolution): an UNMAPPED method is '*' fail-closed — NEVER satisfied, even by an 'admin'-scoped device; a mapped method is the control", () => {
  const { pairing, gov } = makeRegistry(tmp());
  const a = regPair(pairing, ["read", "write"], "a0");
  const admin = regPair(pairing, ["admin"], "adm");
  // UNMAPPED in SCOPE_FOR_METHOD => "*" => refused for ANY device scope set.
  for (const dev of [a, admin]) {
    const res = gov.resolveAuthority({ method: "ords.cancel", callerDeviceId: dev.deviceId });
    assert.equal(res.effective.permitted, false, "an unmapped method is never satisfied");
    assert.equal(res.mappedScope, "*");
    assert.equal(res.effective.unmapped, true);
    assert.match(String(res.effective.reason), /UNMAPPED|fail-closed/);
  }
  // An unmapped method stays unmapped for a device with the maximum scopes.
  const maxScopes = regPair(pairing, ["admin", "write", "read"], "max");
  const resMax = gov.resolveAuthority({ method: "pairing.revoke.extra", callerDeviceId: maxScopes.deviceId });
  assert.equal(resMax.effective.permitted, false);
  assert.equal(resMax.mappedScope, "*");
  // CONTROL: a MAPPED method with the paired scope is admitted (the refusal
  // above was the UNMAPPED "*" — never a vacuous refusal).
  const resMapped = gov.resolveAuthority({ method: "devices.list", callerDeviceId: a.deviceId });
  assert.equal(resMapped.effective.permitted, true);
  assert.equal(resMapped.mappedScope, "read");
  assert.equal(resMapped.effective.unmapped, false);
});

test("F-CE-08 (gateway): an unmapped method over a device connection REFUSES ('*' fail-closed) — governed mode AND baseline; even maximum device scopes never satisfy '*'", async () => {
  // governed mode
  await up({ deviceGoverned: true });
  const dev = await pair(["admin", "write", "read"], "f001-sweep-unmapped");
  const ws = await deviceSocket(dev.secret);
  actives[actives.length - 1].sockets.push(ws);
  // "ords.cancel" is UNMAPPED in SCOPE_FOR_METHOD (and NOT one of the four
  // scoped-read exceptions) => "*" => REFUSED even for an admin-scoped device.
  await assert.rejects(rpcOver(ws, "ords.cancel", { admissionId: "x" }), /lacks scope/i);
  // an unknown method name stays unmapped => the same "*" refusal.
  await assert.rejects(rpcOver(ws, "no.such.method", {}), /lacks scope/i);
  // the audit records the "*" requirement.
  const notes = gw!.audit.tail({ q: "scope.deny", limit: 10 });
  assert.ok(JSON.stringify(notes).includes("*"), "the scope deny audit records the '*' requirement");
  ws.close();
  // baseline (opt-OFF): the SAME unmapped "*" discipline stands verbatim.
  await up({ deviceGoverned: false });
  const dev2 = await pair(["admin", "write", "read"], "f001-sweep-unmapped-base");
  const ws2 = await deviceSocket(dev2.secret);
  actives[actives.length - 1].sockets.push(ws2);
  await assert.rejects(rpcOver(ws2, "ords.cancel", { admissionId: "x" }), /lacks scope/i);
  ws2.close();
});

// ============================================================================
// F-CE-09 — a pairing or grant revoked AFTER receipt but BEFORE execution:
// REFUSED at execution (no stale authority). The behavior is behaviorally
// covered by f001-governed-ingress ("F-04 (execution-time re-validation)");
// this test adds the EXPLICIT label at the typed-resolution + gateway levels.
// ============================================================================

test("F-CE-09 (typed resolution + gateway): a revocation AFTER receipt but BEFORE execution REFUSES at execution — the pre-dispatch revalidation and the use-time re-derivation carry NO stale authority", async () => {
  const dir = tmp();
  // ---- registry level: the grant revoked between receipt and execution ----
  {
    const { pairing, registry, grants, gov } = makeRegistry(dir);
    const a = regPair(pairing, ["read", "write"], "ra");
    const b = regPair(pairing, ["read"], "rb");
    registry.register({ id: b.deviceId, name: "b", kind: "remote", status: "connected", capabilities: ["tools"], conn: undefined, connectedAt: Date.now(), lastSeen: Date.now() });
    grants.grant(b.deviceId, "t1");
    const ab = gov.resolveDeviceToDevice({ callerDeviceId: a.deviceId, targetDeviceId: b.deviceId, method: "device.tools.call", capability: "t1" });
    assert.equal(ab.ok, true, "the receipt (grant present) resolves");
    // the grant is revoked AFTER the receipt but BEFORE the execution.
    grants.revoke(b.deviceId, "t1");
    const reval = ab.revalidate();
    assert.equal(reval.ok, false, "the pre-dispatch revalidation REFUSES (no stale authority)");
    // a FRESH resolution also refuses (the grant is gone).
    const fresh = gov.resolveDeviceToDevice({ callerDeviceId: a.deviceId, targetDeviceId: b.deviceId, method: "device.tools.call", capability: "t1" });
    assert.equal(fresh.ok, false);
  }
  // ---- gateway level: the pairing revoked over an OPEN connection ----
  await up({ deviceGoverned: true, dir });
  const a = await pair(["read", "write"], "f001-sweep-09-a");
  const b = await pair(["read"], "f001-sweep-09-b");
  gw!.registry.register({ id: b.deviceId, name: "b", kind: "remote", status: "connected", capabilities: ["tools"], conn: undefined, connectedAt: Date.now(), lastSeen: Date.now() });
  let targetCalls = 0;
  const wsB = await responderSocket(b.secret, (method) => { targetCalls += 1; return { echoed: method }; });
  actives[actives.length - 1].sockets.push(wsB);
  gw!.tools.offer(b.deviceId, [{ name: "t1" }]);
  gw!.grants.grant(b.deviceId, "t1");
  const wsA = await deviceSocket(a.secret);
  actives[actives.length - 1].sockets.push(wsA);
  // the receipt: the call succeeds (grant present + pairing current).
  const ok = await rpcOver(wsA, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: {} });
  assert.deepEqual(ok, { echoed: "tool.invoke" });
  // the pairing is revoked AFTER the receipt but BEFORE the next execution.
  await call("pairing.revoke", { id: a.deviceId });
  // the OPEN connection carries NO stale authority: the next call REFUSES.
  await assert.rejects(rpcOver(wsA, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: {} }), /REVOKED/);
  // ZERO additional dispatch reached the target after the revocation.
  assert.equal(targetCalls, 1, "only the pre-revocation call reached the target");
  wsA.close(); wsB.close();
});