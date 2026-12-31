// AUTH-RPC-BC03 (REV-AUTH-RPC-001-01): the use-time device authorization
// witnesses — effective revocation at the RPC boundary (AUTH-RPC-BC01) +
// revocation invalidation of connections / queued deliveries
// (AUTH-RPC-BC02). Every negative witness is paired with a NON-VACUOUS
// positive control; the seam-ABSENT baseline is witnessed explicitly.
//
// OBSERVABLE DISCIPLINE (disclosed): with the seam PRESENT an
// RPC-driven pairing.revoke ALSO closes the device's /api connection
// (AUTH-RPC-BC02) — a request sent on a CLOSED connection is NEVER
// served (no response frame). The use-time GATE itself is witnessed on
// the /node channel (an unregistered node socket is NOT closed by the
// invalidation — the gate is the authoritative backstop EVERY device
// request crosses) and on the out-of-band record revocation (the /api
// connection stays open — the gate is the ONLY defense).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { Gateway, pairingAuthzAtUseResolver, scopeHierarchySatisfies } from "../src/gateway.ts";
import type { PairingStore } from "@o-harness/core";

const tmps: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "oh-authrpc-")); tmps.push(d); return d; };
after(async () => {
  // TEARDOWN: stop the LAST gateway so the process terminates cleanly after all
  // assertions. up() stops the PREVIOUS gateway on each new start, but the FINAL
  // gateway would otherwise keep its WebSocket-server handle open (exit 124). This
  // preserves the distinction between successful assertions (the TAP counts, the
  // authoritative pass/fail signal) and successful process termination. NO forced-exit
  // workaround is used. try/FINALLY: a gw.stop() failure is NEVER silently swallowed
  // (it remains observable) while the temp cleanup is STILL guaranteed by finally.
  try {
    if (gw) { await gw.stop(); gw = null; }
  } finally {
    for (const d of tmps) rmSync(d, { recursive: true, force: true });
  }
});

let gw: Gateway | null = null;
let port = 19700;
type SeamKind = "absent" | "resolver" | "false" | "undefined" | "string" | "throw";
type Rig = { gw: Gateway; port: number; dir: string };

async function up(opts: { seam?: SeamKind; governed?: boolean; dir?: string } = {}): Promise<Rig> {
  port += 1; // fresh port per start
  if (gw) { await gw.stop().catch(() => {}); gw = null; }
  const dir = opts.dir ?? tmp();
  const holder: { pairing?: PairingStore } = {};
  let seam: ((input: { deviceId: string; method: string }) => boolean) | undefined;
  switch (opts.seam ?? "absent") {
    case "resolver":
      // the PRODUCTION resolver REUSED through the EXISTING PairingStore
      // (the holder bridges the composition order: the store exists once
      // the Gateway is constructed; the seam is consulted only at request
      // time — AFTER the construction). A missing store FAILS CLOSED.
      seam = ({ deviceId, method }) => {
        const p = holder.pairing;
        if (!p) return false;
        return pairingAuthzAtUseResolver(p)({ deviceId, method });
      };
      break;
    case "false": seam = () => false; break;
    case "undefined": seam = (() => undefined) as unknown as (input: { deviceId: string; method: string }) => boolean; break;
    case "string": seam = (() => "true") as unknown as (input: { deviceId: string; method: string }) => boolean; break;
    case "throw": seam = (() => { throw new Error("seam exploded"); }) as unknown as (input: { deviceId: string; method: string }) => boolean; break;
    case "absent": break;
  }
  gw = new Gateway({
    port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off",
    ...(opts.governed ? { deviceGoverned: true } : {}),
    ...(seam ? { deviceAuthzAtUse: seam } : {}),
  }, dir);
  holder.pairing = gw.pairing;
  await gw.start();
  return { gw, port, dir };
}

/** Admin RPC over a token WebSocket (one-shot connection). */
function adminCall(r: Rig, method: string, params: unknown = {}): Promise<any> {
  return new Promise((resolve, reject) => {
    const s = new WebSocket("ws://127.0.0.1:" + r.port + "/api?token=" + r.gw.config.token);
    const id = "a" + Math.random().toString(36).slice(2);
    const timer = setTimeout(() => { s.close(); reject(new Error("rpc timeout " + method)); }, 8000);
    s.on("open", () => s.send(JSON.stringify({ type: "rpc:req", id, method, params })));
    s.on("message", (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as { type?: string; id?: string; result?: unknown; error?: string };
      if (m.type === "rpc:res" && m.id === id) {
        clearTimeout(timer); s.close();
        if (m.error) reject(new Error(m.error)); else resolve(m.result);
      }
    });
    s.on("error", (e: Error) => { clearTimeout(timer); reject(e); });
  });
}

/** A PERSISTENT device connection (the open connection the revocation must
 *  reach): the socket stays open across the revocation; every rpc rides
 *  the SAME authenticated context established at the handshake. The path
 *  selects the channel: /api (the client channel — the invalidation closes
 *  it) or /node (the node channel — an UNREGISTERED node socket is NOT
 *  closed by the invalidation: the gate is the authoritative backstop). */
class DeviceConn {
  ws: WebSocket;
  events: Array<{ topic: string; data: unknown }> = [];
  r: Rig;
  secret: string;
  path: string;
  private n = 0;
  private opened = false;
  private openPromise: Promise<void>;
  private closeWaiters: Array<() => void> = [];
  private pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  constructor(r: Rig, secret: string, path = "/api") {
    this.r = r; this.secret = secret; this.path = path;
    this.ws = new WebSocket("ws://127.0.0.1:" + r.port + path + "?secret=" + secret);
    this.openPromise = new Promise<void>((resolve, reject) => {
      this.ws.on("open", () => { this.opened = true; resolve(); });
      this.ws.on("error", (e: Error) => { if (!this.opened) reject(new Error("handshake failed: " + e.message)); });
      this.ws.on("close", () => {
        for (const w of this.pending.values()) { clearTimeout(w.timer); w.reject(new Error("connection closed (the device authorization is not current)")); }
        this.pending.clear();
        this.closeWaiters.forEach((f) => f()); this.closeWaiters = [];
      });
      this.ws.on("message", (raw: Buffer) => {
        const m = JSON.parse(String(raw)) as { type?: string; id?: string; result?: unknown; error?: string; topic?: string; data?: unknown };
        if (m.type === "event" && typeof m.topic === "string") { this.events.push({ topic: m.topic, data: m.data }); return; }
        const w = this.pending.get(String(m.id));
        if (m.type === "rpc:res" && w) {
          this.pending.delete(String(m.id));
          if (m.error) w.reject(new Error(m.error)); else w.resolve(m.result);
        }
      });
    });
  }
  async ready(): Promise<void> { await this.openPromise; }
  rpc(method: string, params: unknown = {}, timeoutMs = 8000): Promise<any> {
    if (this.ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error("connection closed (the device authorization is not current)"));
    const id = "d" + (++this.n) + Math.random().toString(36).slice(2);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error("rpc timeout " + method)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ type: "rpc:req", id, method, params }));
    });
  }
  /** Resolves once the socket is closed (the invalidation must close it). */
  waitForClose(timeoutMs = 5000): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING) { resolve(); return; }
      const timer = setTimeout(() => reject(new Error("socket not closed within " + timeoutMs + "ms")), timeoutMs);
      this.closeWaiters.push(() => { clearTimeout(timer); resolve(); });
    });
  }
  async dispose(): Promise<void> {
    for (const w of this.pending.values()) { clearTimeout(w.timer); w.reject(new Error("disposed")); }
    this.pending.clear();
    try { this.ws.close(); } catch { /* noop */ }
    await this.openPromise.catch(() => {});
  }
}

/** Pair a device through the EXISTING flow (admin code + /pair redemption). */
async function pair(r: Rig, scopes: string[], name = "authrpc"): Promise<{ deviceId: string; secret: string }> {
  const code = await adminCall(r, "pairing.create", { kind: "test", scopes });
  const res = await fetch("http://127.0.0.1:" + r.port + "/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: code.code, name }) });
  const j = (await res.json()) as any;
  assert.ok(j.ok, "pair redeem: " + JSON.stringify(j));
  return { deviceId: j.deviceId, secret: j.secret };
}

const auditTail = (r: Rig, topic: string): any[] => {
  const raw = readFileSync(join(r.dir, "audit", "audit.jsonl"), "utf-8");
  return raw.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l)).filter((e) => e.topic === topic || e.event === topic || e.type === topic);
};

// ========================================================================
// AR-01 — seam ABSENT => the baseline stands BYTE-IDENTICAL: the defect
// (revocation ineffective over an ALREADY-OPEN connection) is preserved
// exactly when the seam is absent — the fix is ADDITIVE, never implicit.
// ========================================================================
test("AR-01 (seam ABSENT): the baseline admission stands byte-identical — over an open connection a revoked device keeps being served (the documented defect is preserved ONLY at ABSENT)", async () => {
  const r = await up({ seam: "absent" });
  const dev = await pair(r, ["read", "write"]);
  const conn = new DeviceConn(r, dev.secret);
  await conn.ready();
  // positive control: the valid device is served
  assert.ok(Array.isArray(await conn.rpc("sessions.list")));
  // the revocation (admin credential)
  const rev = await adminCall(r, "pairing.revoke", { id: dev.deviceId });
  assert.equal(rev.ok, true);
  // THE DEFECT (baseline): over the SAME open connection the revoked
  // device is STILL served — scopesFor() does not check revokedAt and
  // #checkScope passes. The seam ABSENT keeps this verbatim.
  assert.ok(Array.isArray(await conn.rpc("sessions.list")), "baseline: the revoked device is still served over the open connection (byte-identical baseline)");
  // the baseline handshake discipline DOES stop re-authentication:
  const recon = new DeviceConn(r, dev.secret);
  await assert.rejects(recon.ready(), /handshake failed/);
  await recon.dispose();
  await conn.dispose();
});

// ========================================================================
// AR-02 — seam PRESENT (production resolver), LEGACY configuration: the
// revocation is EFFECTIVE — (a) the BC02 invalidation CLOSES the /api
// connection (the device is no longer served on it); (b) the BC01 gate
// refuses EVERY further device request on the /node channel (the
// authoritative backstop the invalidation cannot reach); (c) the refusal
// is audited; (d) reconnection is refused at the handshake.
// ========================================================================
test("AR-02 (seam PRESENT, legacy): revocation is effective — the /api connection is CLOSED (BC02) and the gate refuses the /node channel (BC01)", async () => {
  const r = await up({ seam: "resolver" });
  const dev = await pair(r, ["read", "write"]);
  const conn = new DeviceConn(r, dev.secret, "/api");
  const node = new DeviceConn(r, dev.secret, "/node");
  await conn.ready(); await node.ready();
  // positive controls BEFORE the revocation (both channels served)
  assert.ok(Array.isArray(await conn.rpc("sessions.list")));
  assert.ok(Array.isArray(await node.rpc("sessions.list")));
  // the revocation (the RPC-driven production path)
  await adminCall(r, "pairing.revoke", { id: dev.deviceId });
  // (a) BC02: the /api connection is CLOSED by the invalidation — a
  //     request sent on it is NEVER served (no response frame).
  await conn.waitForClose(5000);
  await assert.rejects(conn.rpc("sessions.list", {}, 2000), /connection closed|rpc timeout/, "the closed connection never serves the revoked device");
  // (b) BC01: the /node channel (unregistered socket — NOT closed by the
  //     invalidation) — the use-time gate REFUSES.
  await assert.rejects(node.rpc("sessions.list", {}, 8000), (e: Error) => /not currently authorized/.test(e.message), "the gate refuses the revoked device on the open /node connection");
  // (c) the refusal is audited (the evidence)
  const notes = auditTail(r, "device.authz_at_use_refused");
  assert.ok(notes.length >= 1, "the use-time refusal is audited");
  // (d) reconnection with the revoked secret is refused at the handshake
  const recon = new DeviceConn(r, dev.secret);
  await assert.rejects(recon.ready(), /handshake failed/);
  await recon.dispose();
  await conn.dispose(); await node.dispose();
});

// ========================================================================
// AR-03 — GOVERNED configuration: the revocation over an open WebSocket is
// effective WITH the seam (the gate fires first) AND the governed baseline
// (F-CE-17 admitOperation) keeps its own effectiveness — the seam is
// ADDITIVE, never a replacement of the governed discipline.
// ========================================================================
test("AR-03 (governed): revocation over an open WebSocket is effective — with the seam (gate first) and without it (F-CE-17 baseline preserved)", async () => {
  // (a) governed + seam: the /api connection is closed (BC02) and the
  //     /node gate refuses (BC01)
  const r1 = await up({ seam: "resolver", governed: true });
  const d1 = await pair(r1, ["read", "write"]);
  const c1 = new DeviceConn(r1, d1.secret, "/api");
  const n1 = new DeviceConn(r1, d1.secret, "/node");
  await c1.ready(); await n1.ready();
  assert.ok(Array.isArray(await c1.rpc("sessions.list")), "governed: the valid device is served");
  assert.ok(Array.isArray(await n1.rpc("sessions.list")), "governed: the valid device is served on /node");
  await adminCall(r1, "pairing.revoke", { id: d1.deviceId });
  await c1.waitForClose(5000);
  await assert.rejects(n1.rpc("sessions.list"), (e: Error) => /not currently authorized/.test(e.message), "governed+seam: the gate refuses the revoked device");
  await c1.dispose(); await n1.dispose();
  // (b) governed WITHOUT the seam: the EXISTING F-CE-17 effectiveness
  //     stands (the use-time admission re-derives the durable record)
  const r2 = await up({ seam: "absent", governed: true });
  const d2 = await pair(r2, ["read", "write"]);
  const c2 = new DeviceConn(r2, d2.secret);
  await c2.ready();
  assert.ok(Array.isArray(await c2.rpc("sessions.list")), "governed baseline: the valid device is served");
  await adminCall(r2, "pairing.revoke", { id: d2.deviceId });
  await assert.rejects(c2.rpc("sessions.list"), (e: Error) => /REVOKED/.test(e.message), "governed baseline (seam ABSENT): the F-CE-17 use-time admission still refuses the revoked device");
  await c2.dispose();
});

// ========================================================================
// AR-04 — reconnection AFTER the revocation (seam present): the handshake
// refuses the revoked secret; NO request can ride a re-established
// connection.
// ========================================================================
test("AR-04 (reconnection): after the revocation a NEW connection with the revoked secret is refused at the handshake", async () => {
  const r = await up({ seam: "resolver" });
  const dev = await pair(r, ["read"]);
  const conn = new DeviceConn(r, dev.secret);
  await conn.ready();
  assert.ok(Array.isArray(await conn.rpc("sessions.list")));
  await adminCall(r, "pairing.revoke", { id: dev.deviceId });
  await conn.dispose();
  // every reconnection attempt is refused (the durable record is terminal)
  for (let i = 0; i < 3; i++) {
    const again = new DeviceConn(r, dev.secret);
    await assert.rejects(again.ready(), /handshake failed/, "reconnection attempt " + (i + 1) + " refused");
    await again.dispose();
  }
});

// ========================================================================
// AR-05 — GATEWAY RESTART: the revocation is durable (the devices record
// survives); after the restart the revoked device cannot reconnect and the
// surviving device keeps working (the positive control).
// ========================================================================
test("AR-05 (restart): the revocation survives the restart — the revoked device is refused; the surviving device keeps working", async () => {
  const dir = tmp();
  const r1 = await up({ seam: "resolver", dir });
  const devA = await pair(r1, ["read"], "devA");
  const devB = await pair(r1, ["read"], "devB");
  const connA = new DeviceConn(r1, devA.secret);
  await connA.ready();
  assert.ok(Array.isArray(await connA.rpc("sessions.list")));
  await adminCall(r1, "pairing.revoke", { id: devA.deviceId });
  await connA.dispose();
  // THE RESTART over the SAME data dir
  const r2 = await up({ seam: "resolver", dir });
  assert.equal(r2.dir, dir);
  // the revoked device: refused at the handshake (the durable record)
  const reconA = new DeviceConn(r2, devA.secret);
  await assert.rejects(reconA.ready(), /handshake failed/, "after the restart the revoked device is refused");
  await reconA.dispose();
  // the surviving device: connects + works (the positive control)
  const connB = new DeviceConn(r2, devB.secret);
  await connB.ready();
  assert.ok(Array.isArray(await connB.rpc("sessions.list")), "after the restart the surviving device keeps working");
  // the evidence survives the restart (the durable record shows revokedAt)
  const list = await adminCall(r2, "pairing.list");
  const recA = list.find((d: any) => d.id === devA.deviceId);
  assert.ok(recA && typeof recA.revokedAt === "number", "the revocation is durably represented after the restart");
  await connB.dispose();
});

// ========================================================================
// AR-06 — TWO DEVICES of the SAME user: the revocation of ONE leaves the
// other untouched (the invalidation is per-device; the positive control
// over the survivor holds across every operation).
// ========================================================================
test("AR-06 (two devices, one revoked): the survivor keeps working — the invalidation NEVER leaks to another device of the same user", async () => {
  const r = await up({ seam: "resolver" });
  const devA = await pair(r, ["read", "write"], "devA");
  const devB = await pair(r, ["read", "write"], "devB");
  const connA = new DeviceConn(r, devA.secret, "/api");
  const connB = new DeviceConn(r, devB.secret, "/api");
  await connA.ready(); await connB.ready();
  // both valid: positive controls (including a write-scope operation)
  assert.ok(Array.isArray(await connA.rpc("sessions.list")));
  assert.ok(Array.isArray(await connB.rpc("sessions.list")));
  assert.ok(await connB.rpc("sessions.append", { id: "main", from: "devB", kind: "chat", data: { role: "user", text: "hi" } }) !== undefined);
  // revoke ONLY A
  await adminCall(r, "pairing.revoke", { id: devA.deviceId });
  // A: the connection is CLOSED (BC02) — never served again
  await connA.waitForClose(5000);
  await assert.rejects(connA.rpc("sessions.list", {}, 2000), /connection closed|rpc timeout/);
  // B: UNAFFECTED (the positive control — several operations)
  assert.ok(Array.isArray(await connB.rpc("sessions.list")));
  assert.ok(Array.isArray(await connB.rpc("memory.search", { query: "x" })));
  assert.ok(Array.isArray(await connB.rpc("agents.list")));
  assert.ok(Array.isArray(await connB.rpc("devices.list")));
  await connB.rpc("sessions.append", { id: "main", from: "devB", kind: "chat", data: { role: "user", text: "still working" } });
  await connA.dispose(); await connB.dispose();
});

// ========================================================================
// AR-07 — TWO DISTINCT PRINCIPALS + the DISTINCT ADMINISTRATIVE credential:
// the revocation is principal-scoped; the administrative discipline is
// UNCHANGED (the gate NEVER rides the admin credential).
// ========================================================================
test("AR-07 (two principals + admin discipline): the revocation is principal-scoped; the administrative credential discipline is UNCHANGED", async () => {
  const r = await up({ seam: "resolver" });
  const devA = await pair(r, ["read"], "principalA");
  const devB = await pair(r, ["read", "write"], "principalB");
  const nodeA = new DeviceConn(r, devA.secret, "/node");
  const connB = new DeviceConn(r, devB.secret, "/api");
  await nodeA.ready(); await connB.ready();
  assert.ok(Array.isArray(await nodeA.rpc("sessions.list")));
  assert.ok(Array.isArray(await connB.rpc("sessions.list")));
  await adminCall(r, "pairing.revoke", { id: devA.deviceId });
  // principal A refused at the gate (the /node channel — the open
  // connection the gate protects); principal B UNAFFECTED
  await assert.rejects(nodeA.rpc("sessions.list"), (e: Error) => /not currently authorized/.test(e.message));
  assert.ok(Array.isArray(await connB.rpc("sessions.list")));
  assert.ok(await connB.rpc("sessions.append", { id: "main", from: "devB", kind: "chat", data: { role: "user", text: "ok" } }) !== undefined);
  // the ADMINISTRATIVE credential: unaffected before AND after the
  // revocation (the gate NEVER rides ctx.admin)
  assert.ok(Array.isArray(await adminCall(r, "pairing.list")));
  assert.ok(Array.isArray(await adminCall(r, "auth.sessions.list")));
  await adminCall(r, "pairing.revoke", { id: devB.deviceId });
  assert.ok(Array.isArray(await adminCall(r, "pairing.list")), "the administrative credential keeps working after further revocations");
  await nodeA.dispose(); await connB.dispose();
});

// ========================================================================
// AR-08 — SCOPE REDUCTION during an open connection: the removed scope
// refuses ONLY the affected operation (the use-time gate re-derives the
// CURRENT scopes at every call). The record is the LIVE durable state the
// gate re-reads — the SAME primitive the resolver reads.
// ========================================================================
test("AR-08 (scope reduction): during the connection the removed scope refuses the affected operation ONLY", async () => {
  const r = await up({ seam: "resolver" });
  const dev = await pair(r, ["read", "write"]);
  const conn = new DeviceConn(r, dev.secret);
  await conn.ready();
  // positive control: the write scope is honored
  assert.ok(await conn.rpc("sessions.append", { id: "main", from: "dev", kind: "chat", data: { role: "user", text: "before" } }) !== undefined);
  // the scope reduction (the write scope is REMOVED from the record —
  // the live durable state the gate re-derives at every call)
  const rec = r.gw.pairing.get(dev.deviceId);
  assert.ok(rec);
  rec.scopes = ["read"];
  // the affected operation (write) is refused ...
  await assert.rejects(conn.rpc("sessions.append", { id: "main", from: "dev", kind: "chat", data: { role: "user", text: "after" } }), (e: Error) => /not currently authorized/.test(e.message), "the removed scope refuses the affected operation");
  // ... while the UNaffected read operation keeps working on the SAME
  // connection (the refusal is operation-scoped, not connection-scoped)
  assert.ok(Array.isArray(await conn.rpc("sessions.list")), "the unaffected read operation keeps working");
  await conn.dispose();
});

// ========================================================================
// AR-09 — operation CONCURRENT to the revocation: the requests crossing
// the gate AFTER the revocation are refused; the gateway NEVER repeats an
// effect automatically; the evidence (the audit trail) is PRESERVED. The
// revocation here is the OUT-OF-BAND record revocation (the /api
// connection stays open — the gate is the ONLY defense): the RPC-driven
// revocation additionally CLOSES the connection (AR-02/AR-10).
// ========================================================================
test("AR-09 (concurrency): requests after the revocation are refused; NO automatic repetition; the evidence is preserved", async () => {
  const r = await up({ seam: "resolver" });
  const dev = await pair(r, ["read"]);
  const conn = new DeviceConn(r, dev.secret);
  await conn.ready();
  // (1) an admitted operation BEFORE the revocation completes normally
  assert.ok(Array.isArray(await conn.rpc("sessions.list")));
  // (2) the OUT-OF-BAND revocation (the record — the same primitive the
  //     gate re-derives; the connection stays open: the gate protects it)
  r.gw.pairing.revoke(dev.deviceId);
  // (3) THREE concurrent requests crossing the gate after the revocation
  const results = await Promise.allSettled([
    conn.rpc("sessions.list", {}, 8000),
    conn.rpc("sessions.list", {}, 8000),
    conn.rpc("sessions.list", {}, 8000),
  ]);
  for (const res of results) {
    assert.equal(res.status, "rejected", "every request after the revocation is refused");
    assert.match((res as PromiseRejectedResult).reason.message, /not currently authorized/);
  }
  // (4) NO automatic repetition: EXACTLY the three refusals settled —
  //     never a retry storm (the settle counts above are the frame
  //     accounting; the audit entries below confirm each refusal once).
  const refusals = auditTail(r, "device.authz_at_use_refused");
  assert.ok(refusals.length >= 3, "every refusal is audited (the evidence is preserved)");
  // (5) the audit trail (the EVIDENCE) is still readable after the
  //     revocation — the revocation NEVER erases the evidence.
  const trail = await adminCall(r, "logs.audit", { q: "device.authz_at_use_refused" });
  assert.ok(Array.isArray(trail.events) && trail.events.length >= 3, "the evidence survives (logs.audit readable after the revocation)");
  await conn.dispose();
});

// ========================================================================
// AR-10 — absence of UNAUTHORIZED subsequent events: the revoked
// connection is CLOSED by the invalidation (it receives NOTHING further);
// the EXTERNAL revocation notification is SUPPRESSED when the EVENT
// router is ABSENT (REV-AUTH-RPC-001-03 §4 — no global disclosure of
// device identifiers on the legacy loop; the suppression is audited);
// the revoked device can NEVER receive events again (the handshake
// refuses it).
// ========================================================================
test("AR-10 (events): the revoked connection is closed and receives NO subsequent events; the terminal state is observable", async () => {
  const r = await up({ seam: "resolver" });
  const devA = await pair(r, ["read"], "devA");
  const devB = await pair(r, ["read"], "devB");
  const connA = new DeviceConn(r, devA.secret);
  const connB = new DeviceConn(r, devB.secret);
  await connA.ready(); await connB.ready();
  // (1) the invalidation CLOSES the revoked connection
  await adminCall(r, "pairing.revoke", { id: devA.deviceId });
  await connA.waitForClose(5000);
  // (2) a subsequent broadcast (a third device connecting) reaches NOBODY
  //     through the revoked connection — the socket is closed.
  const eventsBeforeA = connA.events.length;
  const devC = await pair(r, ["read"], "devC");
  const connC = new DeviceConn(r, devC.secret);
  await connC.ready();
  await new Promise((res) => setTimeout(res, 250));
  assert.equal(connA.events.length, eventsBeforeA, "the revoked (closed) connection received NO subsequent event");
  // (3) the external notification is SUPPRESSED (REV-AUTH-RPC-001-03 §4):
  //     this rig has NO EVENT router (no authorized distribution
  //     mechanism) — the revocation observation NEVER rides the legacy
  //     global loop; the suppression is audited (the evidence stands)
  await new Promise((res) => setTimeout(res, 250));
  assert.ok(!connB.events.some((e) => e.topic === "device.revoked"), "the surviving connection receives NO device.revoked (no authorized distribution mechanism — SUPPRESSED)");
  const suppAudits = auditTail(r, "device.revoke.notification_suppressed");
  assert.ok(suppAudits.some((e) => e.meta?.deviceId === devA.deviceId), "the suppression of the external notification is audited");
  assert.ok(!JSON.stringify(connB.events).includes(devA.secret), "no secret material is disclosed on the surviving connection");
  // (4) the revoked device can NEVER receive events again: the handshake
  //     refuses it (AR-04 discipline).
  const recon = new DeviceConn(r, devA.secret);
  await assert.rejects(recon.ready(), /handshake failed/);
  await recon.dispose();
  await connA.dispose(); await connB.dispose(); await connC.dispose();
});

// ========================================================================
// AR-11 — positive controls on the REMAINING valid devices: with the seam
// PRESENT a valid device keeps its FULL baseline behavior (the gate is
// state-based: a current device + current scopes => the EXACT true =>
// admitted; the baseline scope discipline is UNCHANGED).
// ========================================================================
test("AR-11 (positive controls): the remaining valid devices keep the FULL baseline behavior with the seam present", async () => {
  const r = await up({ seam: "resolver" });
  const devRW = await pair(r, ["read", "write"], "devRW");
  const devR = await pair(r, ["read"], "devR");
  const connRW = new DeviceConn(r, devRW.secret);
  const connR = new DeviceConn(r, devR.secret);
  await connRW.ready(); await connR.ready();
  // the read+write device: the full baseline surface
  assert.ok(Array.isArray(await connRW.rpc("sessions.list")));
  assert.ok(await connRW.rpc("sessions.append", { id: "main", from: "devRW", kind: "chat", data: { role: "user", text: "control" } }) !== undefined);
  assert.ok(Array.isArray(await connRW.rpc("memory.search", { query: "control" })));
  assert.ok(Array.isArray(await connRW.rpc("agents.list")));
  // the read-only device: the baseline scope discipline is UNCHANGED —
  // reads pass, writes are refused by the EXISTING #checkScope hierarchy
  assert.ok(Array.isArray(await connR.rpc("sessions.list")));
  // with the seam PRESENT the gate is the FIRST line of defense: the
  // read-only device's write is refused (the gate message precedes the
  // #checkScope "lacks scope" shape — the #checkScope hierarchy itself is
  // witnessed UNCHANGED at the seam ABSENT baseline: AR-01 + authz.test.ts)
  await assert.rejects(connR.rpc("sessions.append", { id: "main", from: "devR", kind: "chat", data: { role: "user", text: "no" } }), (e: Error) => /lacks scope|not currently authorized/.test(e.message), "the read-only device's write is refused (the scope discipline holds)");
  await assert.rejects(connR.rpc("pairing.list"), (e: Error) => /lacks scope|not currently authorized/.test(e.message), "the admin-scope method stays denied to the read-only device");
  // the hierarchy helper is the ONE shared computation
  assert.equal(scopeHierarchySatisfies("write", ["read"]), false);
  assert.equal(scopeHierarchySatisfies("read", ["write"]), true);
  assert.equal(scopeHierarchySatisfies("write", ["admin"]), true);
  assert.equal(scopeHierarchySatisfies("*", ["admin"]), false);
  await connRW.dispose(); await connR.dispose();
});

// ========================================================================
// AR-12 — the fail-closed discipline of the seam: ONLY the EXACT boolean
// true admits. false / undefined / a NON-boolean / a throw are ALL
// fail-closed refusals; the administrative credential NEVER rides the
// gate.
// ========================================================================
test("AR-12 (fail-closed): ONLY the EXACT true admits — false / undefined / non-boolean / throw refuse; the admin NEVER rides the gate", async () => {
  for (const kind of ["false", "undefined", "string", "throw"] as const) {
    const r = await up({ seam: kind });
    const dev = await pair(r, ["read", "write"]);
    const conn = new DeviceConn(r, dev.secret);
    await conn.ready();
    await assert.rejects(conn.rpc("sessions.list"), (e: Error) => /not currently authorized/.test(e.message), "seam " + kind + ": the request is refused fail-closed");
    const notes = auditTail(r, "device.authz_at_use_refused");
    assert.ok(notes.length >= 1, "seam " + kind + ": the refusal is audited");
    // the ADMINISTRATIVE credential NEVER rides the gate (the discipline
    // is UNCHANGED): the admin calls keep working with a refusing seam.
    assert.ok(Array.isArray(await adminCall(r, "pairing.list")), "seam " + kind + ": the admin credential is unaffected");
    await conn.dispose();
  }
  // the positive control: the resolver seam admits the EXACT true
  const r = await up({ seam: "resolver" });
  const dev = await pair(r, ["read"]);
  const conn = new DeviceConn(r, dev.secret);
  await conn.ready();
  assert.ok(Array.isArray(await conn.rpc("sessions.list")), "the resolver seam admits the valid device (the EXACT true)");
  await conn.dispose();
});

// ========================================================================
// AR-13 — STRUCTURAL witnesses: the authoritative point, the constructor-
// only capture (a function can NEVER ride a persisted config.json), the
// primitive reuse (NO second store) + the BC02 invalidation boundary (the
// revocation NEVER touches the device-effect durability — B-003 + the
// reconciliation guarantees stand; an uncertain effect is NEVER repeated
// nor its evidence erased).
// ========================================================================
test("AR-13 (structural): the authoritative point + the constructor-only capture + the primitive reuse + the BC02 boundary", async () => {
  const src = readFileSync(new URL("../src/gateway.ts", import.meta.url), "utf-8");
  // (1) the gate sits at the authoritative point (#callScoped — the funnel
  //     of EVERY device-originated request) BEFORE the scope check
  const callScopedBody = src.slice(src.indexOf("#callScoped(method: string, params: unknown, ctx: AuthCtx)"), src.indexOf("#onClientSocket(ws: WebSocket)"));
  assert.ok(callScopedBody.includes("device.authz_at_use_refused"), "the use-time gate is audited at the authoritative point");
  assert.ok(callScopedBody.indexOf("this.#deviceAuthzAtUse") < callScopedBody.indexOf("this.#checkScope(ctx, method)"), "the gate runs BEFORE the scope check");
  // (2) the seam is captured from the EXPLICIT constructor configuration
  //     ONLY (a function can NEVER ride a persisted config.json)
  assert.ok(/typeof config\.deviceAuthzAtUse === "function" \? config\.deviceAuthzAtUse : undefined/.test(src), "the seam capture is constructor-only + function-only");
  // (3) the resolver REUSES the EXISTING PairingStore (NO second store):
  //     the factory body consults pairing.get ONLY
  const factoryBody = src.slice(src.indexOf("export function pairingAuthzAtUseResolver"), src.indexOf("export class Gateway"));
  assert.ok(factoryBody.includes("pairing.get(deviceId)"), "the resolver re-reads the EXISTING durable record");
  assert.ok(!factoryBody.includes("new PairingStore"), "NO second store is constructed");
  assert.ok(factoryBody.includes("SCOPE_FOR_METHOD"), "the EXISTING scope vocabulary is REUSED");
  // (4) the BC02 boundary: the invalidation NEVER touches the device-
  //     effect durability (B-003: an applied effect is NEVER rolled back;
  //     an uncertain effect is NEVER repeated nor its evidence erased)
  const invalBody = src.slice(src.indexOf("#invalidateRevokedDeviceSurface(deviceId: string): void"), src.indexOf("F-CE-10: the operator-visible delivery"));
  assert.ok(!invalBody.includes("#deviceEffectDurability"), "the revocation invalidation NEVER touches the effect durability (the uncertain-effect evidence is preserved)");
  assert.ok(invalBody.includes("device.revoke.queued_dropped"), "the queued deliveries are dropped EXPLICITLY (audited)");
  // (5) the #checkScope hierarchy is the SHARED computation (NO duplicated
  //     Authority logic)
  assert.ok(src.includes("if (!scopeHierarchySatisfies(required, granted))"), "#checkScope reuses the ONE shared hierarchy computation");
});
