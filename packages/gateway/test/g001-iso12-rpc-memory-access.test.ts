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
 *   ISO12-I an INCOMPLETE resolver scope never grants wildcard access (R1)
 *   ISO12-J the write destination is ORDER-INDEPENDENT (R2)
 *   ISO12-K an AMBIGUOUS write destination is refused, zero mutation (R2)
 *   ISO12-L supersede PRESERVES the original visibility; incompatible
 *          simultaneous supersession is refused (R2)
 *   ISO12-M an INCOMPLETE personal scope is NORMALIZED to the runtime-
 *          derived verified identity — NEVER a wildcard over OTHER
 *          identities' personal records; an ownerless historical personal
 *          record is INDETERMINATE (never admitted by a scoped read)
 *   ISO12-N read AND modify are confined to the verified owner
 *   ISO12-O supersede/forget on ANOTHER principal's personal memory is
 *          IMPOSSIBLE — refused + audited + zero mutation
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

test("ISO12-I: an INCOMPLETE resolver scope never grants wildcard access (ISO-BC07-R1)", async () => {
  await up();
  // seed two project-scoped records via correctly-scoped devices (the
  // visibility kinds REQUIRED ids — a missing id must NOT act as a wildcard)
  const dA = await pair(["read", "write"]);
  scopeByDevice.set(dA.deviceId, [{ kind: "project", id: "proj-A" }]);
  const recA = await deviceCall(dA.secret, "memory.add", { subject: "proj:a", text: "ISO12_I_PROJ_A_RECORD" });
  assert.ok(recA && recA.id);
  const dB = await pair(["read", "write"]);
  scopeByDevice.set(dB.deviceId, [{ kind: "project", id: "proj-B" }]);
  const recB = await deviceCall(dB.secret, "memory.add", { subject: "proj:b", text: "ISO12_I_PROJ_B_RECORD" });
  assert.ok(recB && recB.id);
  // the device with an INCOMPLETE host configuration: {kind:"project"} with
  // NO id (a would-be category wildcard) + an "indeterminate" scope (never
  // admissible for a device). R1 VALIDATES the resolver output: both scopes
  // are INVALID => filtered => no valid scope remains => prudent behaviour.
  const dC = await pair(["read", "write"]);
  scopeByDevice.set(dC.deviceId, [{ kind: "project" } as MemoryVisibility, { kind: "indeterminate" }]);
  const hitsA = await deviceCall(dC.secret, "memory.search", { query: "ISO12_I_PROJ_A_RECORD" });
  assert.deepEqual(hitsA, [], "an id-less project scope does NOT match ANY project record");
  const hitsB = await deviceCall(dC.secret, "memory.search", { query: "ISO12_I_PROJ_B_RECORD" });
  assert.deepEqual(hitsB, [], "no cross-project wildcard leak");
  const listed = await deviceCall(dC.secret, "memory.list", {});
  assert.deepEqual(listed, [], "the incomplete scope grants no reads");
  await fail(deviceCall(dC.secret, "memory.add", { text: "ISO12_I_EVIL_WRITE" }), "refused");
  // ZERO mutation: the refused write created NOTHING
  const evil = await call("memory.search", { query: "ISO12_I_EVIL_WRITE", validity: "history" });
  assert.ok(!evil.some((m: any) => String(m.text).includes("ISO12_I_EVIL_WRITE")));
  // anti-vacuity positive control: the seeded records EXIST and the
  // correctly-scoped devices still retrieve them (an always-empty
  // implementation would FAIL here)
  const ctrlA = await deviceCall(dA.secret, "memory.search", { query: "ISO12_I_PROJ_A_RECORD" });
  assert.equal(ctrlA.length, 1, "the correctly-scoped device still reads its project record");
  const adminSeen = await call("memory.search", { query: "ISO12_I_PROJ_A_RECORD" });
  assert.ok(adminSeen.some((m: any) => m.id === recA.id), "the seeded record exists (the empty reads are scoping, not mis-seeding)");
  // FILTERING policy (not list-rejection): a MIXED list keeps the VALID
  // scope and drops the invalid one — access is confined to proj-A only.
  scopeByDevice.set(dC.deviceId, [{ kind: "project" } as MemoryVisibility, { kind: "project", id: "proj-A" }]);
  const mixedA = await deviceCall(dC.secret, "memory.search", { query: "ISO12_I_PROJ_A_RECORD" });
  assert.equal(mixedA.length, 1, "the VALID scope of the mixed list survives validation");
  const mixedB = await deviceCall(dC.secret, "memory.search", { query: "ISO12_I_PROJ_B_RECORD" });
  assert.ok(!mixedB.some((m: any) => m.id === recB.id), "the id-less scope is NOT widened into a wildcard over proj-B");
  // an empty id string is equally invalid (non-empty string required)
  scopeByDevice.set(dC.deviceId, [{ kind: "project", id: "" }]);
  const emptyId = await deviceCall(dC.secret, "memory.search", { query: "ISO12_I_PROJ_A_RECORD" });
  assert.deepEqual(emptyId, [], "an empty-string project id is invalid (no wildcard)");
});

test("ISO12-J: the write destination does NOT depend on the scope array ORDER (ISO-BC07-R2)", async () => {
  await up();
  const dev = await pair(["read", "write"]);
  // AMBIGUOUS destination (personal + project): the policy is refusal —
  // and the refusal must be IDENTICAL under BOTH array orders.
  scopeByDevice.set(dev.deviceId, [{ kind: "personal", id: "principal-luca" }, { kind: "project", id: "proj-A" }]);
  let msgForward = "";
  try { await deviceCall(dev.secret, "memory.add", { text: "ISO12_J_ORDER_FWD" }); } catch (e: any) { msgForward = e.message; }
  assert.ok(msgForward, "the ambiguous destination is refused (forward order)");
  scopeByDevice.set(dev.deviceId, [{ kind: "project", id: "proj-A" }, { kind: "personal", id: "principal-luca" }]);
  let msgInverted = "";
  try { await deviceCall(dev.secret, "memory.add", { text: "ISO12_J_ORDER_INV" }); } catch (e: any) { msgInverted = e.message; }
  assert.ok(msgInverted, "the ambiguous destination is refused (inverted order)");
  assert.equal(msgForward, msgInverted, "order-independent: byte-identical refusal under both orders");
  // ZERO mutation under both orders
  const evil = await call("memory.search", { query: "ISO12_J_ORDER", validity: "history" });
  assert.ok(!evil.some((m: any) => String(m.text).includes("ISO12_J_ORDER")), "neither ordered attempt created a record");
  // UNAMBIGUOUS destination: one valid scope => the record rides it — and
  // duplicated identical scopes (same kind+id) deduplicate to the SAME
  // destination regardless of array order.
  scopeByDevice.set(dev.deviceId, [{ kind: "project", id: "proj-A" }, { kind: "project", id: "proj-A" }]);
  const dup = await deviceCall(dev.secret, "memory.add", { text: "ISO12_J_DEDUP_DST" });
  assert.ok(dup && dup.id);
  assert.deepEqual(dup.visibility, { kind: "project", id: "proj-A" }, "duplicated identical scopes => one deterministic destination");
  scopeByDevice.set(dev.deviceId, [{ kind: "project", id: "proj-A" }]);
  const single = await deviceCall(dev.secret, "memory.add", { text: "ISO12_J_SINGLE_DST" });
  assert.deepEqual(single.visibility, { kind: "project", id: "proj-A" }, "the single scope is the destination");
  assert.equal(dup.visibility!.kind, single.visibility!.kind);
  assert.equal(dup.visibility!.id, single.visibility!.id);
});

test("ISO12-K: an AMBIGUOUS write destination is refused with ZERO mutation (ISO-BC07-R2)", async () => {
  await up();
  // canary: the administrative authority's record must stay untouched
  const canary = await call("memory.add", { subject: "user:admin", text: "ISO12_K_CANARY", importance: 0.9 });
  assert.ok(canary && canary.id);
  const dev = await pair(["read", "write"]);
  // personal + TWO DIFFERENT projects: no verified tie-break exists =>
  // the destination is genuinely AMBIGUOUS => prudent refusal.
  scopeByDevice.set(dev.deviceId, [
    { kind: "personal", id: "principal-luca" },
    { kind: "project", id: "proj-A" },
    { kind: "project", id: "proj-B" },
  ]);
  await fail(deviceCall(dev.secret, "memory.add", { text: "ISO12_K_EVIL_WRITE" }), "refused");
  // ZERO mutation: the target store is unchanged
  const evil = await call("memory.search", { query: "ISO12_K_EVIL_WRITE", validity: "history" });
  assert.ok(!evil.some((m: any) => String(m.text).includes("ISO12_K_EVIL_WRITE")), "the refused add created NOTHING");
  const hist = await call("memory.search", { query: "ISO12_K_CANARY", validity: "history" });
  const c = hist.find((m: any) => m.id === canary.id);
  assert.ok(c, "the canary is still retrievable");
  assert.equal(c.supersededBy, undefined, "the canary was NOT superseded");
  assert.ok(c.validUntil === undefined || c.validUntil > Date.now(), "the canary stays valid");
  // anti-vacuity positive control: with the ambiguity REMOVED (one valid
  // scope) the SAME device writes successfully into that scope
  scopeByDevice.set(dev.deviceId, [{ kind: "personal", id: "principal-luca" }]);
  const ok = await deviceCall(dev.secret, "memory.add", { text: "ISO12_K_OK_WRITE" });
  assert.ok(ok && ok.id, "the unambiguous write succeeds");
  assert.deepEqual(ok.visibility, { kind: "personal", id: "principal-luca" });
  const back = await deviceCall(dev.secret, "memory.search", { query: "ISO12_K_OK_WRITE" });
  assert.equal(back.length, 1, "the written record is retrievable within its scope");
});

test("ISO12-L: supersede PRESERVES the original visibility; incompatible simultaneous supersession refused (ISO-BC07-R2)", async () => {
  await up();
  // two seed records with DIFFERENT visibilities, written by two correctly-
  // scoped devices (the test device itself may not plain-add: ambiguous)
  const d1 = await pair(["read", "write"]);
  scopeByDevice.set(d1.deviceId, [{ kind: "personal", id: "principal-luca" }]);
  const recP = await deviceCall(d1.secret, "memory.add", { subject: "user:luca", text: "ISO12_L_PERSONAL_V1" });
  assert.ok(recP && recP.id);
  assert.deepEqual(recP.visibility, { kind: "personal", id: "principal-luca" });
  const d2 = await pair(["read", "write"]);
  scopeByDevice.set(d2.deviceId, [{ kind: "project", id: "proj-A" }]);
  const recJ = await deviceCall(d2.secret, "memory.add", { subject: "proj:a", text: "ISO12_L_PROJECT_V1" });
  assert.ok(recJ && recJ.id);
  assert.deepEqual(recJ.visibility, { kind: "project", id: "proj-A" });
  // TWO more personal records (same visibility as recP) for the compatible
  // simultaneous-supersession case
  const recP2 = await deviceCall(d1.secret, "memory.add", { subject: "user:luca", text: "ISO12_L_PERSONAL_V2" });
  assert.ok(recP2 && recP2.id);
  const recP3 = await deviceCall(d1.secret, "memory.add", { subject: "user:luca", text: "ISO12_L_PERSONAL_V3" });
  assert.ok(recP3 && recP3.id);
  // the superseding device: authorized for BOTH scopes (each supersede
  // target individually in-scope; plain adds stay ambiguous-refused)
  const d3 = await pair(["read", "write"]);
  scopeByDevice.set(d3.deviceId, [{ kind: "personal", id: "principal-luca" }, { kind: "project", id: "proj-A" }]);
  // SUPERSEDE of the personal record: the NEW record PRESERVES its visibility
  const supP = await deviceCall(d3.secret, "memory.add", { text: "ISO12_L_PERSONAL_V2_SUPERSEDES", supersedes: [recP.id] });
  assert.ok(supP && supP.id);
  assert.deepEqual(supP.visibility, { kind: "personal", id: "principal-luca" }, "supersede preserves the ORIGINAL visibility");
  // SUPERSEDE of the project record: same preservation
  const supJ = await deviceCall(d3.secret, "memory.add", { text: "ISO12_L_PROJECT_V2_SUPERSEDES", supersedes: [recJ.id] });
  assert.ok(supJ && supJ.id);
  assert.deepEqual(supJ.visibility, { kind: "project", id: "proj-A" }, "supersede preserves the ORIGINAL visibility");
  // the superseded originals keep their visibility and carry supersededBy
  const histP = await call("memory.search", { query: "ISO12_L_PERSONAL_V1", validity: "history" });
  const hp = histP.find((m: any) => m.id === recP.id);
  assert.ok(hp && hp.supersededBy === supP.id, "the original personal record is superseded (ADD-only: preserved)");
  assert.deepEqual(hp.visibility, { kind: "personal", id: "principal-luca" });
  // COMPATIBLE simultaneous supersession (BOTH targets share one visibility):
  // allowed; the new record carries that shared visibility
  const supBoth = await deviceCall(d3.secret, "memory.add", { text: "ISO12_L_COMPAT_SUPERSEDE", supersedes: [recP2.id, recP3.id] });
  assert.ok(supBoth && supBoth.id);
  assert.deepEqual(supBoth.visibility, { kind: "personal", id: "principal-luca" });
  const histC = await call("memory.search", { query: "ISO12_L_PERSONAL_V2", validity: "history" });
  assert.ok(histC.some((m: any) => m.id === recP2.id && m.supersededBy === supBoth.id), "both compatible targets are superseded");
  const histC3 = await call("memory.search", { query: "ISO12_L_PERSONAL_V3", validity: "history" });
  assert.ok(histC3.some((m: any) => m.id === recP3.id && m.supersededBy === supBoth.id), "both compatible targets are superseded");
  // INCOMPATIBLE simultaneous supersession (personal + project targets):
  // REFUSED with ZERO mutation, byte-identical to the unknown/out-of-scope refusal
  let msgIncompat = "";
  try { await deviceCall(d3.secret, "memory.add", { text: "ISO12_L_EVIL_SUPERSEDE", supersedes: [recP.id, recJ.id] }); } catch (e: any) { msgIncompat = e.message; }
  assert.ok(msgIncompat, "the incompatible simultaneous supersession is refused");
  let msgUnknown = "";
  try { await deviceCall(d3.secret, "memory.add", { text: "ISO12_L_EVIL_SUPERSEDE", supersedes: ["nonexistent9"] }); } catch (e: any) { msgUnknown = e.message; }
  assert.ok(msgUnknown);
  assert.equal(msgIncompat, msgUnknown, "no oracle: the incompatible refusal is byte-identical to the unknown-target refusal");
  // ZERO mutation: neither target was superseded, nothing was created
  const histP2 = await call("memory.search", { query: "ISO12_L_PERSONAL_V1", validity: "history" });
  const hp2 = histP2.find((m: any) => m.id === recP.id);
  assert.ok(hp2 && hp2.supersededBy === supP.id, "recP keeps its earlier superseder (the refused attempt changed NOTHING)");
  const histJ = await call("memory.search", { query: "ISO12_L_PROJECT_V1", validity: "history" });
  const hj = histJ.find((m: any) => m.id === recJ.id);
  assert.ok(hj && hj.supersededBy === supJ.id, "recJ keeps its earlier superseder (the refused attempt changed NOTHING)");
  const evil = await call("memory.search", { query: "ISO12_L_EVIL_SUPERSEDE", validity: "history" });
  assert.ok(!evil.some((m: any) => String(m.text).includes("ISO12_L_EVIL_SUPERSEDE")), "the refused add created NOTHING");
  // the preserved-visibility records are readable by their scope owners
  const readBack = await deviceCall(d1.secret, "memory.search", { query: "ISO12_L_PERSONAL_V2_SUPERSEDES" });
  assert.ok(readBack.some((m: any) => m.id === supP.id), "the superseding record rides the ORIGINAL personal visibility");
});

// ---------------------------------------------------------------------------
// ISO-BC12 (verified personal identity): an INCOMPLETE personal scope (no id)
// is NEVER a wildcard over OTHER identities' personal records — it is
// NORMALIZED to the caller's RUNTIME-DERIVED verified identity (the EXISTING
// AUTH-F02 host-derived device principal) or DROPPED (fail closed). A
// historical personal record WITHOUT a verifiable owner is INDETERMINATE.
// ---------------------------------------------------------------------------

test("ISO12-M: an INCOMPLETE personal scope is normalized to the runtime-derived verified identity — never a wildcard (ISO-BC12)", async () => {
  await up();
  // TWO distinct owners' personal records (seeded through correctly-scoped devices)
  const dAlice = await pair(["read", "write"]);
  scopeByDevice.set(dAlice.deviceId, [{ kind: "personal", id: "principal-alice" }]);
  const recAlice = await deviceCall(dAlice.secret, "memory.add", { subject: "user:alice", text: "BC12_M_ALICE_CANARY" });
  assert.ok(recAlice && recAlice.id);
  assert.deepEqual(recAlice.visibility, { kind: "personal", id: "principal-alice" });
  const dBob = await pair(["read", "write"]);
  scopeByDevice.set(dBob.deviceId, [{ kind: "personal", id: "principal-bob" }]);
  const recBob = await deviceCall(dBob.secret, "memory.add", { subject: "user:bob", text: "BC12_M_BOB_CANARY" });
  assert.ok(recBob && recBob.id);
  assert.deepEqual(recBob.visibility, { kind: "personal", id: "principal-bob" });
  // ANTI-VACUITY / WILDCARD-PROOF control: the records EXIST and their
  // owners retrieve them (an always-empty implementation would FAIL here).
  // Under the REMOVED `a.id === undefined` wildcard disjunct, the
  // incomplete scope below would have leaked BOTH canaries — the absence
  // assertions are the mutation check (they fail on the wildcard).
  const ctrlAlice = await deviceCall(dAlice.secret, "memory.search", { query: "BC12_M_ALICE_CANARY" });
  assert.equal(ctrlAlice.length, 1, "alice retrieves her own record (positive control)");
  const ctrlBob = await deviceCall(dBob.secret, "memory.search", { query: "BC12_M_BOB_CANARY" });
  assert.equal(ctrlBob.length, 1, "bob retrieves his own record (positive control)");
  // THE INCOMPLETE personal scope: {kind:"personal"} WITHOUT id
  const dX = await pair(["read", "write"]);
  scopeByDevice.set(dX.deviceId, [{ kind: "personal" } as MemoryVisibility]);
  // NO resolvable owner for the OTHER identities => NO ACCESS to either
  // owner's records (the normalization carries dX's OWN verified identity,
  // which matches NEITHER alice's NOR bob's records).
  const xHits = await deviceCall(dX.secret, "memory.search", { query: "CANARY" });
  assert.ok(!xHits.some((m: any) => String(m.text).includes("BC12_M_ALICE_CANARY")), "alice's record does NOT leak into the incomplete scope");
  assert.ok(!xHits.some((m: any) => String(m.text).includes("BC12_M_BOB_CANARY")), "bob's record does NOT leak into the incomplete scope");
  const xList = await deviceCall(dX.secret, "memory.list", {});
  assert.deepEqual(xList, [], "the incomplete scope leaks NEITHER owner's record (list)");
  // NORMALIZATION when resolvable: the incomplete scope carries the
  // caller's RUNTIME-DERIVED verified identity (the host-derived device
  // principal — the EXISTING AUTH-F02 derivation, NEVER a client string).
  // A record under THAT concrete identity IS admitted — proving the
  // normalization is REAL (not a filter-to-empty).
  const own = gw!.memory.add({ subject: "user:x", text: "BC12_M_X_OWN", visibility: { kind: "personal", id: dX.deviceId } });
  assert.ok(own && own.id);
  const xOwn = await deviceCall(dX.secret, "memory.search", { query: "BC12_M_X_OWN" });
  assert.ok(xOwn.some((m: any) => m.id === own.id), "the normalized personal scope admits the caller's OWN verified-identity record");
  // the incomplete scope also WRITES into the normalized destination
  const xWrite = await deviceCall(dX.secret, "memory.add", { subject: "user:x", text: "BC12_M_X_WRITE" });
  assert.ok(xWrite && xWrite.id);
  assert.deepEqual(xWrite.visibility, { kind: "personal", id: dX.deviceId }, "the write destination carries the runtime-derived verified id");
  const xReadBack = await deviceCall(dX.secret, "memory.search", { query: "BC12_M_X_WRITE" });
  assert.ok(xReadBack.some((m: any) => m.id === xWrite.id), "the written record reads back within the normalized scope");
  // NO ACCESS for a historical personal record WITHOUT a verifiable owner
  // (INDETERMINATE): never admitted by an ordinary scoped read ...
  const hist = gw!.memory.add({ subject: "general", text: "BC12_M_HIST_OWNERLESS", visibility: { kind: "personal" } });
  assert.ok(hist && hist.id);
  const xHist = await deviceCall(dX.secret, "memory.search", { query: "BC12_M_HIST_OWNERLESS" });
  assert.ok(!xHist.some((m: any) => m.id === hist.id), "the ownerless personal record is NOT admitted by the ordinary scoped read");
  const aHist = await deviceCall(dAlice.secret, "memory.search", { query: "BC12_M_HIST_OWNERLESS" });
  assert.ok(!aHist.some((m: any) => m.id === hist.id), "nor by ANOTHER principal's properly-scoped read");
  // ... while the ADMINISTRATIVE global path still sees it (the record
  // EXISTS — the exclusions above are scoping, not mis-seeding)
  const adminSeen = await call("memory.search", { query: "BC12_M_HIST_OWNERLESS" });
  assert.ok(adminSeen.some((m: any) => m.id === hist.id), "the ownerless record exists and the administrative path sees it");
});

test("ISO12-N: read AND modify are confined to the verified owner (ISO-BC12)", async () => {
  await up();
  const dOwner = await pair(["read", "write"]);
  scopeByDevice.set(dOwner.deviceId, [{ kind: "personal", id: "principal-owner" }]);
  const rec = await deviceCall(dOwner.secret, "memory.add", { subject: "user:owner", text: "BC12_N_OWNER_RECORD" });
  assert.ok(rec && rec.id);
  assert.deepEqual(rec.visibility, { kind: "personal", id: "principal-owner" });
  // the owner READS its own (positive control — an always-empty impl fails)
  const ownRead = await deviceCall(dOwner.secret, "memory.search", { query: "BC12_N_OWNER_RECORD" });
  assert.equal(ownRead.length, 1, "the verified owner reads its own record");
  // another identity CANNOT read it
  const dOther = await pair(["read", "write"]);
  scopeByDevice.set(dOther.deviceId, [{ kind: "personal", id: "principal-other" }]);
  const otherRead = await deviceCall(dOther.secret, "memory.search", { query: "BC12_N_OWNER_RECORD" });
  assert.deepEqual(otherRead, [], "another identity does NOT read the owner's record");
  // an INCOMPLETE personal scope cannot either (normalized to the caller's
  // OWN verified identity — never the owner's)
  const dIncomplete = await pair(["read", "write"]);
  scopeByDevice.set(dIncomplete.deviceId, [{ kind: "personal" } as MemoryVisibility]);
  const incRead = await deviceCall(dIncomplete.secret, "memory.search", { query: "BC12_N_OWNER_RECORD" });
  assert.deepEqual(incRead, [], "an incomplete personal scope does NOT read the foreign owner's record");
  // the owner MODIFIES its own: supersede
  const v2 = await deviceCall(dOwner.secret, "memory.add", { text: "BC12_N_OWNER_V2", supersedes: [rec.id] });
  assert.ok(v2 && v2.id, "the owner supersedes its own record");
  assert.deepEqual(v2.visibility, { kind: "personal", id: "principal-owner" }, "supersede preserves the owner's visibility");
  // another identity CANNOT supersede the owner's record ...
  await fail(deviceCall(dOther.secret, "memory.add", { text: "BC12_N_EVIL", supersedes: [rec.id] }), "supersede");
  // ...nor forget it
  await fail(deviceCall(dOther.secret, "memory.forget", { id: rec.id }), "memory.forget");
  // ZERO mutation + the owner's own modification path still works
  const hist = await call("memory.search", { query: "BC12_N_OWNER_V2", validity: "history" });
  const v2h = hist.find((m: any) => m.id === v2.id);
  assert.ok(v2h, "the owner's v2 record survives the foreign attempts");
  assert.equal(v2h.supersededBy, undefined, "the foreign supersede changed NOTHING");
  const evil = await call("memory.search", { query: "BC12_N_EVIL", validity: "history" });
  assert.ok(!evil.some((m: any) => String(m.text).includes("BC12_N_EVIL")), "the refused foreign supersede created NOTHING");
  const fr = await deviceCall(dOwner.secret, "memory.forget", { id: v2.id });
  assert.equal(fr.ok, true, "the owner forgets its own record (positive control)");
  const afterForget = await deviceCall(dOwner.secret, "memory.search", { query: "BC12_N_OWNER_V2" });
  assert.equal(afterForget.length, 0, "the forgotten record leaves the owner's now-reads");
});

test("ISO12-O: supersede/forget on ANOTHER principal's personal memory is IMPOSSIBLE — refused + audited (ISO-BC12)", async () => {
  await up();
  const dAlice = await pair(["read", "write"]);
  scopeByDevice.set(dAlice.deviceId, [{ kind: "personal", id: "principal-alice-o" }]);
  const rec = await deviceCall(dAlice.secret, "memory.add", { subject: "user:alice", text: "BC12_O_ALICE_PRIVATE" });
  assert.ok(rec && rec.id);
  assert.deepEqual(rec.visibility, { kind: "personal", id: "principal-alice-o" });
  const dBob = await pair(["read", "write"]);
  scopeByDevice.set(dBob.deviceId, [{ kind: "personal", id: "principal-bob-o" }]);
  // NO oracle: the foreign refusal is byte-identical to the absent-target refusal
  let msgForeignSup = "";
  try { await deviceCall(dBob.secret, "memory.add", { text: "BC12_O_EVIL_SUPERSEDE", supersedes: [rec.id] }); } catch (e: any) { msgForeignSup = e.message; }
  let msgAbsentSup = "";
  try { await deviceCall(dBob.secret, "memory.add", { text: "BC12_O_EVIL_SUPERSEDE", supersedes: ["nonexistent9"] }); } catch (e: any) { msgAbsentSup = e.message; }
  assert.ok(msgForeignSup, "the foreign supersede is refused");
  assert.equal(msgForeignSup, msgAbsentSup, "no oracle: byte-identical refusal for foreign and absent targets");
  let msgForg = "";
  try { await deviceCall(dBob.secret, "memory.forget", { id: rec.id }); } catch (e: any) { msgForg = e.message; }
  assert.ok(msgForg, "the foreign forget is refused");
  // AUDITED: both refused calls are on the audit trail (device caller,
  // scoped mode — the observational note precedes the refusal)
  const notes = gw!.audit.tail({ q: "memory.rpc.access", limit: 100 });
  const addDeny = notes.find((e) => e.meta && (e.meta as any).method === "memory.add" && (e.meta as any).caller === "device" && (e.meta as any).mode === "scoped");
  const forgetDeny = notes.find((e) => e.meta && (e.meta as any).method === "memory.forget" && (e.meta as any).caller === "device" && (e.meta as any).mode === "scoped");
  assert.ok(addDeny, "the refused supersede is audited");
  assert.ok(forgetDeny, "the refused forget is audited");
  // ZERO mutation: the foreign record survives untouched
  const hist = await call("memory.search", { query: "BC12_O_ALICE_PRIVATE", validity: "history" });
  const h = hist.find((m: any) => m.id === rec.id);
  assert.ok(h, "the foreign record is still retrievable (history)");
  assert.equal(h.supersededBy, undefined, "the foreign record was NOT superseded");
  assert.ok(h.validUntil === undefined || h.validUntil > Date.now(), "the foreign record stays valid (NOT forgotten)");
  const evil = await call("memory.search", { query: "BC12_O_EVIL_SUPERSEDE", validity: "history" });
  assert.ok(!evil.some((m: any) => String(m.text).includes("BC12_O_EVIL_SUPERSEDE")), "the refused add created NOTHING");
  // positive control: alice CAN supersede + forget her OWN record
  const v2 = await deviceCall(dAlice.secret, "memory.add", { text: "BC12_O_ALICE_V2", supersedes: [rec.id] });
  assert.ok(v2 && v2.id, "alice supersedes her own record");
  assert.deepEqual(v2.visibility, { kind: "personal", id: "principal-alice-o" }, "supersede preserves alice's visibility");
  const fr = await deviceCall(dAlice.secret, "memory.forget", { id: v2.id });
  assert.equal(fr.ok, true, "alice forgets her own record");
});
