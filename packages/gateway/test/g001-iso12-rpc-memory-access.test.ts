/**
 * ISO12 — ALPHA-GOV-ISO-01 / ISO-BC07 ACCEPTANCE WITNESSES: the four
 * memory RPC surfaces (memory.add / memory.forget / memory.search /
 * memory.list) reserve GLOBAL memory visibility to the ADMINISTRATIVE
 * authority; a paired device's memory access is confined to its
 * HOST-DERIVED authorized scope (the deviceMemoryScopeResolver seam);
 * an unverifiable caller gets PRUDENT refusals (empty reads / refused
 * writes). The invocation gate (#checkScope — level 1) is UNTOUCHED:
 * authz.test.ts stays invariant (a read-scope device may still invoke
 * memory.search; only the VISIBILITY of the results changes).
 *
 *   ISO12-A read-scope device CAN invoke memory.search (level-1 contract preserved)
 *   ISO12-B the admin's private memory is NOT disclosed to a device
 *   ISO12-C POSITIVE CONTROL: a device retrieves its explicitly authorized memory
 *   ISO12-D memory.list honors the same visibility
 *   ISO12-E forget + supersede on out-of-scope records refused (no oracle)
 *   ISO12-F legitimate administrative access preserved (global)
 *   ISO12-G unverifiable context (neither admin nor device): no global access
 *   ISO12-H revocation takes effect over an ALREADY-OPEN connection
 *
 * The witnesses run through the REAL gateway (loopback + WS), mirroring
 * authz.test.ts. The device scope is wired HOST-SIDE (the test acts as
 * the host wiring the resolver seam) — NEVER as a client param.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { Gateway } from "../src/gateway.ts";
import { Msg } from "@o-harness/protocol";
import type { MemoryVisibility } from "@o-harness/core";

const tmps: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "oi-iso12-")); tmps.push(d); return d; };
after(async () => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

/** Host-wired scope map: deviceId -> authorized memory visibility scopes.
 *  The resolver seam reads THIS map at every call (host-side wiring; a
 *  client param can never reach it). */
const scopeByDevice = new Map<string, readonly MemoryVisibility[]>();

let gw: Gateway | null = null;
const portBase = Number(process.env.OI_TEST_PORT || process.env.OI_TEST_PORT_BASE || 19227) || 19227;
let port = portBase;
async function up(opts: { resolver?: boolean } = {}) {
  port += 1; // fresh port per start: keeps undici connection pools off a stopped server
  if (gw) { await gw.stop().catch(() => {}); gw = null; }
  scopeByDevice.clear();
  const dir = tmp();
  const cfg: Record<string, unknown> = { port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off" };
  if (opts.resolver !== false) {
    // HOST-WIRED resolver seam (ISO-BC07): derives the device's authorized
    // memory scopes from the durable pairing identity — host-side ONLY.
    cfg.deviceMemoryScopeResolver = (deviceId: string) => scopeByDevice.get(deviceId);
  }
  gw = new Gateway(cfg as any, dir);
  await gw.start();
  return dir;
}
/** RPC as admin (token). */
function call(method: string, params: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?token=" + gw!.config.token);
    const id = "t" + Math.random();
    const timer = setTimeout(() => { s.close(); reject(new Error("rpc timeout " + method)); }, 8000);
    s.on("open", () => s.send(JSON.stringify({ type: "rpc:req", id, method, params })));
    s.on("message", (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as Msg;
      if ("type" in m && m.type === "rpc:res" && m.id === id) { clearTimeout(timer); s.close();
        if ("error" in m && m.error) reject(new Error(m.error)); else resolve((m as any).result); }
    });
    s.on("error", (e: Error) => { clearTimeout(timer); reject(e); });
  });
}
/** RPC as a paired device (secret). */
function deviceCall(secret: string, method: string, params: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?secret=" + secret);
    const id = "d" + Math.random();
    const timer = setTimeout(() => { s.close(); reject(new Error("rpc timeout " + method)); }, 8000);
    s.on("open", () => s.send(JSON.stringify({ type: "rpc:req", id, method, params })));
    s.on("message", (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as Msg;
      if ("type" in m && m.type === "rpc:res" && m.id === id) { clearTimeout(timer); s.close();
        if ("error" in m && m.error) reject(new Error(m.error)); else resolve((m as any).result); }
    });
    s.on("error", (e: Error) => { clearTimeout(timer); reject(e); });
  });
}
async function pair(scopes: string[]): Promise<{ deviceId: string; secret: string }> {
  const code = await call("pairing.create", { kind: "test", scopes });
  const res = await fetch("http://127.0.0.1:" + port + "/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: code.code, name: "iso12-test" }) });
  const j = (await res.json()) as any;
  assert.ok(j.ok, "pair redeem: " + JSON.stringify(j));
  return j;
}
const fail = async (p: Promise<any>, msg: string) => {
  await assert.rejects(p, (e: Error) => e.message.includes(msg));
};
/** Open ONE socket and keep it (ISO12-H: revocation over an open connection). */
function openSocket(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const s = new WebSocket(url);
    const timer = setTimeout(() => { s.close(); reject(new Error("ws open timeout")); }, 5000);
    s.on("open", () => { clearTimeout(timer); resolve(s); });
    s.on("error", (e: Error) => { clearTimeout(timer); reject(e); });
  });
}
/** Issue one RPC over an ALREADY-OPEN socket. */
function rpcOn(s: WebSocket, method: string, params: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const id = "h" + Math.random().toString(36).slice(2);
    const timer = setTimeout(() => reject(new Error("rpc timeout " + method)), 8000);
    const onMsg = (raw: Buffer) => {
      let m: Msg;
      try { m = JSON.parse(String(raw)) as Msg; } catch { return; }
      if ("type" in m && m.type === "rpc:res" && (m as any).id === id) {
        clearTimeout(timer); s.off("message", onMsg);
        if ("error" in m && m.error) reject(new Error((m as any).error)); else resolve((m as any).result);
      }
    };
    s.on("message", onMsg);
    s.send(JSON.stringify({ type: "rpc:req", id, method, params }));
  });
}

test("ISO12-A: a read-scope device CAN invoke memory.search (level-1 contract preserved)", async () => {
  await up();
  const { secret } = await pair(["read"]);
  // the METHOD is invocable: the #checkScope contract is intact (the
  // result visibility is level 2 — empty here because NO scope is wired).
  assert.ok(Array.isArray(await deviceCall(secret, "memory.search", { query: "anything" })));
  assert.ok(Array.isArray(await deviceCall(secret, "memory.list", {})));
  // write-scope methods stay denied by the untouched level-1 gate
  await fail(deviceCall(secret, "memory.add", { text: "nope" }), "lacks scope");
});

test("ISO12-B: the admin's private memory is NOT disclosed to a device", async () => {
  await up();
  // the administrative authority stores a private record (no device may see it)
  await call("memory.add", { subject: "user:admin", text: "ADMIN_PRIVATE_CANARY_TOKEN", importance: 0.9 });
  const { deviceId, secret } = await pair(["read"]);
  scopeByDevice.set(deviceId, [{ kind: "personal", id: "principal-other" }]);
  const hits = await deviceCall(secret, "memory.search", { query: "ADMIN_PRIVATE_CANARY_TOKEN" });
  assert.deepEqual(hits, [], "admin private memory not disclosed to the device");
  const listed = await deviceCall(secret, "memory.list", {});
  assert.ok(!listed.some((m: any) => String(m.text).includes("ADMIN_PRIVATE_CANARY_TOKEN")), "admin private memory absent from the device list");
  // presence control (anti-vacuity): the record EXISTS and the admin sees it
  const adminSeen = await call("memory.search", { query: "ADMIN_PRIVATE_CANARY_TOKEN" });
  assert.equal(adminSeen.length, 1, "the record exists (the device absence is scoping, not mis-seeding)");
});

test("ISO12-C: POSITIVE CONTROL — a device retrieves its explicitly authorized memory", async () => {
  await up();
  const { deviceId, secret } = await pair(["read", "write"]);
  // host wiring: this device is authorized for principal-luca's personal scope
  scopeByDevice.set(deviceId, [{ kind: "personal", id: "principal-luca" }]);
  const added = await deviceCall(secret, "memory.add", { subject: "user:luca", text: "LUCA_PREFERS_TEAL_COLOR", importance: 0.7 });
  assert.ok(added && typeof added.id === "string", "the device add succeeds within its scope");
  assert.deepEqual(added.visibility, { kind: "personal", id: "principal-luca" }, "the record rides the device's authorized scope");
  // the SAME device retrieves it (an always-empty implementation would FAIL here)
  const hits = await deviceCall(secret, "memory.search", { query: "LUCA_PREFERS_TEAL_COLOR" });
  assert.equal(hits.length, 1, "the device retrieves its authorized memory");
  assert.equal(hits[0].id, added.id);
  const listed = await deviceCall(secret, "memory.list", {});
  assert.ok(listed.some((m: any) => m.id === added.id), "the device list carries its authorized record");
});

test("ISO12-D: memory.list honors the same visibility (cross-device isolation)", async () => {
  await up();
  const d1 = await pair(["read", "write"]);
  scopeByDevice.set(d1.deviceId, [{ kind: "personal", id: "principal-luca" }]);
  const r1 = await deviceCall(d1.secret, "memory.add", { subject: "user:luca", text: "D1_PRIVATE_NOTE" });
  assert.ok(r1 && r1.id);
  const d2 = await pair(["read"]);
  scopeByDevice.set(d2.deviceId, [{ kind: "personal", id: "principal-zoe" }]);
  // d2 lists: its own scope admits NOTHING of d1's; d1's record stays private
  const l2 = await deviceCall(d2.secret, "memory.list", {});
  assert.ok(Array.isArray(l2));
  assert.ok(!l2.some((m: any) => String(m.text).includes("D1_PRIVATE_NOTE")), "d2 does not see d1's scoped record");
  const l1 = await deviceCall(d1.secret, "memory.list", {});
  assert.ok(l1.some((m: any) => m.id === r1.id), "d1 sees its own record");
  assert.ok(!l1.some((m: any) => String(m.text).includes("ADMIN")), "no stray foreign record");
  // the administrative authority sees EVERYTHING (global baseline)
  const all = await call("memory.list", {});
  assert.ok(all.some((m: any) => m.id === r1.id), "admin sees the device-scoped record");
});

test("ISO12-E: forget + supersede on out-of-scope records refused (no oracle, zero mutation)", async () => {
  await up();
  const adminRec = await call("memory.add", { subject: "user:admin", text: "ADMIN_RECORD_FOR_FORGET_TEST", importance: 0.8 });
  assert.ok(adminRec && adminRec.id);
  const dev = await pair(["read", "write"]);
  scopeByDevice.set(dev.deviceId, [{ kind: "personal", id: "principal-luca" }]);
  // forget on the foreign record: refused
  await fail(deviceCall(dev.secret, "memory.forget", { id: adminRec.id }), "memory.forget");
  // NO ORACLE: an absent id and an out-of-scope id refuse IDENTICALLY
  let msgForeign = "", msgAbsent = "";
  try { await deviceCall(dev.secret, "memory.forget", { id: adminRec.id }); } catch (e: any) { msgForeign = e.message; }
  try { await deviceCall(dev.secret, "memory.forget", { id: "nonexistent9" }); } catch (e: any) { msgAbsent = e.message; }
  assert.ok(msgForeign, "the foreign forget was refused");
  assert.equal(msgForeign, msgAbsent, "no oracle: identical refusal for absent and out-of-scope");
  // ZERO mutation: the foreign record is untouched (still valid, not superseded)
  const hist = await call("memory.search", { query: "ADMIN_RECORD_FOR_FORGET_TEST", validity: "history" });
  const foreign = hist.find((m: any) => m.id === adminRec.id);
  assert.ok(foreign, "the foreign record is still retrievable (history)");
  assert.equal(foreign.supersededBy, undefined);
  assert.ok(foreign.validUntil === undefined || foreign.validUntil > Date.now(), "the foreign record stays valid");
  // supersede on the foreign record: refused, zero mutation
  await fail(deviceCall(dev.secret, "memory.add", { text: "EVIL_SUPERSEDE", supersedes: [adminRec.id] }), "supersede");
  const hist2 = await call("memory.search", { query: "ADMIN_RECORD_FOR_FORGET_TEST", validity: "history" });
  const foreign2 = hist2.find((m: any) => m.id === adminRec.id);
  assert.ok(foreign2 && foreign2.supersededBy === undefined, "the foreign record was NOT superseded");
  const evil = await call("memory.search", { query: "EVIL_SUPERSEDE", validity: "history" });
  assert.ok(!evil.some((m: any) => String(m.text).includes("EVIL_SUPERSEDE")), "the refused add created NOTHING");
  // the device MAY supersede its OWN (in-scope) record
  const own1 = await deviceCall(dev.secret, "memory.add", { text: "OWN_V1" });
  const own2 = await deviceCall(dev.secret, "memory.add", { text: "OWN_V2", supersedes: [own1.id] });
  assert.ok(own2 && own2.id);
  const ownHist = await call("memory.search", { query: "OWN_V1", validity: "history" });
  assert.ok(ownHist.some((m: any) => m.id === own1.id && m.supersededBy === own2.id), "in-scope supersede works (ADD-only: old preserved)");
});

test("ISO12-F: legitimate administrative access preserved (global visibility)", async () => {
  await up();
  const dev = await pair(["read", "write"]);
  scopeByDevice.set(dev.deviceId, [{ kind: "personal", id: "principal-luca" }]);
  const devRec = await deviceCall(dev.secret, "memory.add", { subject: "user:luca", text: "DEVICE_SCOPED_RECORD_F" });
  assert.ok(devRec && devRec.id);
  await call("memory.add", { subject: "user:admin", text: "ADMIN_GLOBAL_F" });
  // the administrative authority reads GLOBALLY: both records visible
  const adminSearch = await call("memory.search", { query: "DEVICE_SCOPED_RECORD_F" });
  assert.ok(adminSearch.some((m: any) => m.id === devRec.id), "admin sees the device-scoped record globally");
  const adminAll = await call("memory.list", {});
  assert.ok(adminAll.some((m: any) => m.id === devRec.id));
  assert.ok(adminAll.some((m: any) => m.text === "ADMIN_GLOBAL_F"));
  // the administrative authority modifies globally: forget + supersede
  const fr = await call("memory.forget", { id: devRec.id });
  assert.equal(fr.ok, true, "admin forgets the device-scoped record");
  const a1 = await call("memory.add", { text: "ADMIN_A1_F" });
  const a2 = await call("memory.add", { text: "ADMIN_A2_F", supersedes: [a1.id] });
  assert.ok(a2 && a2.id, "admin supersedes freely");
  // after the administrative forget, the record vanishes from now-reads
  const devSearch = await deviceCall(dev.secret, "memory.search", { query: "DEVICE_SCOPED_RECORD_F" });
  assert.equal(devSearch.length, 0, "the forgotten record is excluded from now-reads");
});

test("ISO12-G: unverifiable context (neither admin nor device) gets NO global access", async () => {
  await up();
  // transport level: an UNAUTHENTICATED connection is refused at the
  // upgrade (it never reaches the handlers)
  await assert.rejects(openSocket("ws://127.0.0.1:" + port + "/api"), /timeout|error|Unexpected|401|socket/i);
  const res = await fetch("http://127.0.0.1:" + port + "/rpc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ method: "memory.search", params: {} }) });
  assert.equal(res.status, 401, "the unauthenticated HTTP RPC path is refused");
  // handler level (defence in depth): a context with NEITHER admin NOR
  // deviceId NEVER falls back to global access — prudent refusals.
  const empty = await gw!.rpc.call("memory.search", { query: "anything" }, {});
  assert.deepEqual(empty, [], "unverifiable context: empty search results");
  const emptyList = await gw!.rpc.call("memory.list", {}, {});
  assert.deepEqual(emptyList, [], "unverifiable context: empty list results");
  await assert.rejects(gw!.rpc.call("memory.add", { text: "X" }, {}), /refused/);
  await assert.rejects(gw!.rpc.call("memory.forget", { id: "x" }, {}), /refused/);
});

test("ISO12-H: revocation takes effect over an ALREADY-OPEN connection", async () => {
  await up();
  const dev = await pair(["read", "write"]);
  scopeByDevice.set(dev.deviceId, [{ kind: "personal", id: "principal-luca" }]);
  const rec = await deviceCall(dev.secret, "memory.add", { text: "PRE_REVOCATION_RECORD_H" });
  assert.ok(rec && rec.id);
  // ONE connection, opened BEFORE the revocation, kept open across it
  const s = await openSocket("ws://127.0.0.1:" + port + "/api?secret=" + dev.secret);
  try {
    // sanity: the open connection served the device before revocation
    const before = await rpcOn(s, "memory.search", { query: "PRE_REVOCATION_RECORD_H" });
    assert.ok(before.some((m: any) => m.id === rec.id), "the open connection served the device before revocation");
    // revoke WHILE the connection stays open
    await call("pairing.revoke", { id: dev.deviceId });
    // reads over the SAME open connection: prudent EMPTY (the pairing
    // record is re-read at every call — no global access survives)
    const after = await rpcOn(s, "memory.search", { query: "PRE_REVOCATION_RECORD_H" });
    assert.deepEqual(after, [], "the revoked device gets empty reads over the open connection");
    const afterList = await rpcOn(s, "memory.list", {});
    assert.deepEqual(afterList, [], "the revoked device gets empty lists over the open connection");
    // writes over the SAME open connection: refused
    await assert.rejects(rpcOn(s, "memory.add", { text: "POST_REVOCATION_WRITE" }), /refused/);
    await assert.rejects(rpcOn(s, "memory.forget", { id: rec.id }), /refused/);
    // ZERO mutation + preservation: the pre-existing record is untouched
    const adminCheck = await call("memory.search", { query: "PRE_REVOCATION_RECORD_H", validity: "history" });
    assert.ok(adminCheck.some((m: any) => m.id === rec.id), "the pre-existing record survives the revocation");
    const evil = await call("memory.search", { query: "POST_REVOCATION_WRITE", validity: "history" });
    assert.ok(!evil.some((m: any) => String(m.text).includes("POST_REVOCATION_WRITE")), "the refused post-revocation write created NOTHING");
  } finally { s.close(); }
});
