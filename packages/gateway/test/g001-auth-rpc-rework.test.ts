// AUTH-RPC-BC04..06 rework witnesses (REV-AUTH-RPC-001-02):
//   BC04 — the EFFECTIVE-scope divergence between the invocation gate
//          (#checkScope) and the use-time gate
//          (pairingAuthzAtUseResolver) is CENTRALIZED into the ONE shared
//          computation (resolveEffectiveRpcScope); the conditional gates
//          are PRESERVED; differential witnesses run on a CONFIGURED
//          gateway with an ACTUALLY-AVAILABLE method (positive AND
//          negative controls); SCOPE_FOR_METHOD is NOT modified.
//   BC05 — the revocation invalidation is COMPLETE over the live surface:
//          THREE connections of the SAME device + a SECOND valid device +
//          an INDEPENDENT admin connection; operations AND event
//          distribution are ACTIVE during the revocation; the THREE
//          outcomes are verified SEPARATELY: RPC refusal, delivery
//          cessation, close of the affected connections (the socket close
//          is COMPLEMENTARY to the use-time re-evaluation).
//   BC06 — the device.revoked observation is coordinated with the
//          EVENT-001 classification (EVENT_TOPIC_CLASSIFICATION): the
//          2x2 matrix AUTH-RPC ON/OFF x EVENT ON/OFF is witnessed; the
//          projection is the MINIMAL { deviceId } — NO new metadata
//          disclosure.
// Every negative witness is paired with a NON-VACUOUS positive control.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import {
  Gateway,
  pairingAuthzAtUseResolver,
  resolveEffectiveRpcScope,
  scopeHierarchySatisfies,
} from "../src/gateway.ts";
import { classifyEventTopic, EVENT_TOPIC_CLASSIFICATION } from "../src/core/event-router.ts";
import type { PairingStore } from "@o-harness/core";

const tmps: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "oh-authrpc-rw-")); tmps.push(d); return d; };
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
let port = 19820;
type Rig = { gw: Gateway; port: number; dir: string };

async function up(opts: {
  seam?: "absent" | "resolver-legacy" | "resolver-centralized";
  governed?: boolean;
  ordis?: boolean;
  router?: boolean;
  dir?: string;
} = {}): Promise<Rig> {
  port += 1; // fresh port per start
  if (gw) { await gw.stop().catch(() => {}); gw = null; }
  const dir = opts.dir ?? tmp();
  const holder: { pairing?: PairingStore; self?: Gateway } = {};
  let seam: ((input: { deviceId: string; method: string }) => boolean) | undefined;
  switch (opts.seam ?? "absent") {
    case "resolver-legacy":
      // the STANDALONE baseline wiring (NO resolveScope): the divergence
      // witness — the use-time gate consults ONLY SCOPE_FOR_METHOD.
      seam = ({ deviceId, method }) => {
        const p = holder.pairing;
        if (!p) return false;
        return pairingAuthzAtUseResolver(p)({ deviceId, method });
      };
      break;
    case "resolver-centralized":
      // the BC04 CENTRALIZED wiring: the SAME shared computation as
      // #checkScope, bound to the LIVE composition gates.
      seam = ({ deviceId, method }) => {
        const p = holder.pairing;
        const g = holder.self;
        if (!p || !g) return false;
        return pairingAuthzAtUseResolver(p, (m) => g.effectiveRpcScopeForDevice(m))({ deviceId, method });
      };
      break;
    case "absent": break;
  }
  gw = new Gateway({
    port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off",
    ...(opts.governed ? { deviceGoverned: true } : {}),
    ...(opts.ordis ? { presenceGoverned: true, ordisGoverned: true, deviceGoverned: true } : {}),
    ...(opts.router ? { governedEventRouting: true } : {}),
    ...(seam ? { deviceAuthzAtUse: seam } : {}),
  }, dir);
  holder.pairing = gw.pairing;
  holder.self = gw;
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
 *  reach). The path selects the channel: /api (the client channel — the
 *  invalidation closes it) or /node (the node channel — the gate is the
 *  authoritative backstop). */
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

/** A PERSISTENT ADMINISTRATIVE connection (the token WebSocket kept open
 *  across the revocation — the BC06 recipient observation). */
class AdminConn {
  ws: WebSocket;
  events: Array<{ topic: string; data: unknown }> = [];
  private opened = false;
  private openPromise: Promise<void>;
  constructor(r: Rig) {
    this.ws = new WebSocket("ws://127.0.0.1:" + r.port + "/api?token=" + r.gw.config.token);
    this.openPromise = new Promise<void>((resolve, reject) => {
      this.ws.on("open", () => { this.opened = true; resolve(); });
      this.ws.on("error", (e: Error) => { if (!this.opened) reject(new Error("admin handshake failed: " + e.message)); });
      this.ws.on("message", (raw: Buffer) => {
        const m = JSON.parse(String(raw)) as { type?: string; topic?: string; data?: unknown };
        if (m.type === "event" && typeof m.topic === "string") this.events.push({ topic: m.topic, data: m.data });
      });
    });
  }
  async ready(): Promise<void> { await this.openPromise; }
  async dispose(): Promise<void> { try { this.ws.close(); } catch { /* noop */ } await this.openPromise.catch(() => {}); }
}

/** Pair a device through the EXISTING flow (admin code + /pair redemption). */
async function pair(r: Rig, scopes: string[], name = "authrpc-rw"): Promise<{ deviceId: string; secret: string }> {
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

/** BOUNDED condition-based synchronization: poll until `pred()` holds or
 *  the bounded timeout elapses (the witness FAILS on expiry — NEVER waits
 *  unboundedly; a fixed sleep is NEVER used for delivery ordering). */
async function waitForCondition(pred: () => boolean, timeoutMs: number, label: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (pred()) return;
    if (Date.now() >= deadline) throw new Error("bounded wait expired (" + timeoutMs + "ms): " + label);
    await new Promise((res) => setTimeout(res, 25));
  }
}

// ========================================================================
// BC04-W1 (unit differential): the ONE shared computation vs the
// STANDALONE baseline wiring — the divergence is closed on the SAME
// durable record. Positive AND negative controls.
// ========================================================================
test("BC04-W1 (unit): resolveEffectiveRpcScope is the ONE shared determination — the conditional gates are PRESERVED and the standalone divergence is witnessed", () => {
  // (1) the shared computation: the scoped-read mapping applies ONLY
  //     while the Ordis surface is present; the P18 transport READ tier
  //     applies ONLY while the transport gate is present.
  assert.equal(resolveEffectiveRpcScope("ordis.status", { ordisSurfacePresent: true, whatsappTransportPresent: false }), "read");
  assert.equal(resolveEffectiveRpcScope("ordis.list", { ordisSurfacePresent: true, whatsappTransportPresent: false }), "read");
  assert.equal(resolveEffectiveRpcScope("ordis.getreference", { ordisSurfacePresent: true, whatsappTransportPresent: false }), "read");
  assert.equal(resolveEffectiveRpcScope("ordis.supervise", { ordisSurfacePresent: true, whatsappTransportPresent: false }), "read");
  // the NEGATIVE control: the gate ABSENT => the unmapped "*" fail-closed
  // stands (the conditional gate is NOT indiscriminately widened)
  assert.equal(resolveEffectiveRpcScope("ordis.status", { ordisSurfacePresent: false, whatsappTransportPresent: false }), "*");
  assert.equal(resolveEffectiveRpcScope("whatsapp.transport.status", { ordisSurfacePresent: false, whatsappTransportPresent: true }), "read");
  assert.equal(resolveEffectiveRpcScope("whatsapp.transport.status", { ordisSurfacePresent: false, whatsappTransportPresent: false }), "*");
  // the transport ADMINISTRATIVE methods keep their own tier (the shared
  // computation does NOT invent a new vocabulary)
  assert.equal(resolveEffectiveRpcScope("sessions.list", { ordisSurfacePresent: false, whatsappTransportPresent: false }), "read");
  assert.equal(resolveEffectiveRpcScope("sessions.append", { ordisSurfacePresent: false, whatsappTransportPresent: false }), "write");
  // an admin-mapped method stays admin (the table is NOT modified) and a
  // truly UNMAPPED method stays "*" fail-closed
  assert.equal(resolveEffectiveRpcScope("pairing.list", { ordisSurfacePresent: true, whatsappTransportPresent: true }), "admin");
  assert.equal(resolveEffectiveRpcScope("nonexistent.method", { ordisSurfacePresent: true, whatsappTransportPresent: true }), "*");

  // (2) the resolver differential on the SAME durable record: the
  //     STANDALONE wiring (no resolveScope) refuses the configured-gateway
  //     read method (the DIVERGENCE — SCOPE_FOR_METHOD only); the
  //     CENTRALIZED wiring admits it (the ONE shared computation).
  const fakePairing = {
    get: (id: string) => id === "dev-ok"
      ? { id: "dev-ok", revokedAt: undefined, secretHash: "a".repeat(64), scopes: ["read"] }
      : id === "dev-revoked"
        ? { id: "dev-revoked", revokedAt: Date.now(), secretHash: "a".repeat(64), scopes: ["read"] }
        : id === "dev-corrupt"
          ? { id: "dev-corrupt", revokedAt: undefined, secretHash: "not-a-hash", scopes: ["read"] }
          : undefined,
  } as unknown as PairingStore;
  const legacy = pairingAuthzAtUseResolver(fakePairing);
  const centralized = pairingAuthzAtUseResolver(fakePairing, (m) => resolveEffectiveRpcScope(m, { ordisSurfacePresent: true, whatsappTransportPresent: false }));
  // the DIVERGENCE witness (the pre-rework behavior of the standalone
  // wiring — the invocation gate would ADMIT, the standalone gate REFUSED)
  assert.equal(legacy({ deviceId: "dev-ok", method: "ordis.status" }), false, "the standalone wiring refuses the configured read method (the divergence)");
  assert.equal(centralized({ deviceId: "dev-ok", method: "ordis.status" }), true, "the centralized wiring admits it (the ONE shared computation)");
  // the NEGATIVE controls hold in BOTH wirings (no widening)
  assert.equal(legacy({ deviceId: "dev-ok", method: "sessions.append" }), false);
  assert.equal(centralized({ deviceId: "dev-ok", method: "sessions.append" }), false, "the write method is still refused for a read-scoped device");
  assert.equal(centralized({ deviceId: "dev-revoked", method: "ordis.status" }), false, "the revoked device is refused in BOTH wirings");
  assert.equal(centralized({ deviceId: "dev-corrupt", method: "ordis.status" }), false, "the corrupt evidence is refused in BOTH wirings");
  assert.equal(centralized({ deviceId: "dev-unknown", method: "ordis.status" }), false, "the unknown device is refused in BOTH wirings");
  // the hierarchy helper stays the ONE shared computation
  assert.equal(scopeHierarchySatisfies("read", ["read", "write"]), true);
  assert.equal(scopeHierarchySatisfies("*", ["admin"]), false);
});

// ========================================================================
// BC04-W2 (gateway differential): a CONFIGURED gateway with an
// ACTUALLY-AVAILABLE method — the SAME rig, the SAME device: the
// STANDALONE wiring refuses ords.list at the use-time gate (the
// divergence); the CENTRALIZED wiring admits it (the invocation gate and
// the use-time gate resolve the SAME effective scope). The NEGATIVE
// controls: the write method is refused; the UNCONFIGURED gateway keeps
// the "*" fail-closed (the conditional gate is preserved).
// ========================================================================
test("BC04-W2 (gateway): the configured gateway with an available method — the centralized wiring admits what the invocation gate admits", async () => {
  // (1) the CONFIGURED gateway (the Ordis surface actually constructed)
  //     + the CENTRALIZED wiring: the read device reaches the ACTUALLY
  //     AVAILABLE method (positive control — the result is a real
  //     domain response, NEVER an authorization refusal).
  const rc = await up({ seam: "resolver-centralized", ordis: true });
  const devC = await pair(rc, ["read"], "devCentralized");
  const connC = new DeviceConn(rc, devC.secret);
  await connC.ready();
  const listResult = await connC.rpc("ordis.list", {});
  assert.equal(listResult?.ok, true, "the centralized wiring admits the configured read method (the domain responds ok — NEVER an authorization refusal)");
  assert.ok(Array.isArray(listResult?.value), "the domain response carries the mission list");
  // the NEGATIVE control: the write method is refused for the read device
  await assert.rejects(
    connC.rpc("sessions.append", { id: "main", from: "devCentralized", kind: "chat", data: { role: "user", text: "no" } }),
    (e: Error) => /lacks scope|not currently authorized/.test(e.message),
    "the write method is still refused (no widening)",
  );
  await connC.dispose();
  // (2) the SAME configuration + the STANDALONE wiring: the DIVERGENCE —
  //     the use-time gate refuses ords.list (the SCOPE_FOR_METHOD-only
  //     resolution) EVEN THOUGH the invocation gate admits it. This is
  //     the pre-rework behavior, witnessed on the SAME rig.
  const rl = await up({ seam: "resolver-legacy", ordis: true });
  const devL = await pair(rl, ["read"], "devLegacy");
  const connL = new DeviceConn(rl, devL.secret);
  await connL.ready();
  await assert.rejects(
    connL.rpc("ordis.list", {}),
    (e: Error) => /not currently authorized/.test(e.message),
    "the standalone wiring refuses the configured read method (the divergence — preserved as the witness)",
  );
  // the positive control on the SAME legacy rig: the mapped methods work
  assert.ok(Array.isArray(await connL.rpc("sessions.list")), "the standalone wiring still serves the MAPPED read methods");
  await connL.dispose();
  // (3) the NEGATIVE control — the UNCONFIGURED gateway: the scoped-read
  //     mapping is ABSENT => the "*" fail-closed stands in BOTH wirings
  //     (the conditional gate is preserved — NO indiscriminate widening).
  const rn = await up({ seam: "resolver-centralized" });
  const devN = await pair(rn, ["read"], "devUnconfigured");
  const connN = new DeviceConn(rn, devN.secret);
  await connN.ready();
  await assert.rejects(
    connN.rpc("ordis.status", {}),
    (e: Error) => /not currently authorized|D-001 opt-in is OFF/.test(e.message),
    "the unconfigured gateway keeps the fail-closed discipline",
  );
  assert.ok(Array.isArray(await connN.rpc("sessions.list")), "the mapped methods keep working (the positive control)");
  await connN.dispose();
});

// ========================================================================
// BC04-W3 (structural): the extraction is real — #checkScope rides the
// shared computation; SCOPE_FOR_METHOD is NOT modified; the handler-level
// administrative controls are UNTOUCHED.
// ========================================================================
test("BC04-W3 (structural): the centralization is real and SCOPE_FOR_METHOD is untouched", () => {
  const src = readFileSync(new URL("../src/gateway.ts", import.meta.url), "utf-8");
  // (1) #checkScope resolves through the ONE shared computation
  assert.ok(src.includes("const required = this.#effectiveRpcScope(method);"), "#checkScope rides the shared computation");
  assert.ok(src.includes("export function resolveEffectiveRpcScope"), "the shared computation is exported");
  // (2) the resolver accepts the host-wired scope resolution (the fallback
  //     keeps the EXISTING SCOPE_FOR_METHOD hierarchy — byte-identical
  //     standalone baseline)
  const factoryBody = src.slice(src.indexOf("export function pairingAuthzAtUseResolver"), src.indexOf("export class Gateway"));
  assert.ok(factoryBody.includes("resolveScope ? resolveScope(method) : SCOPE_FOR_METHOD[method] ?? \"*\""), "the resolver uses the centralized resolution with the legacy fallback");
  // (3) SCOPE_FOR_METHOD is NOT modified (the core table has NO ordis
  //     / transport entries — the fail-closed discipline stands)
  const coreSrc = readFileSync(new URL("../../core/src/pairing.ts", import.meta.url), "utf-8");
  const tableBody = coreSrc.slice(coreSrc.indexOf("export const SCOPE_FOR_METHOD"), coreSrc.indexOf("};", coreSrc.indexOf("export const SCOPE_FOR_METHOD")));
  assert.ok(!tableBody.includes("ordis.status"), "SCOPE_FOR_METHOD is NOT modified (no ordis entries added)");
  assert.ok(!tableBody.includes("whatsapp.transport"), "SCOPE_FOR_METHOD is NOT modified (no transport entries added)");
  // (4) the handler-level ADMINISTRATIVE controls are UNTOUCHED (the
  //     shared computation NEVER confers administrative authority)
  assert.ok(src.includes("#p18AdministrativeAuthority(operator: string)"), "the handler-level administrative authority check stands");
});

// ========================================================================
// BC05-W1 (live): the COMPLETE invalidation — THREE connections of the
// SAME device + a SECOND valid device + an INDEPENDENT admin connection;
// operations AND event distribution ACTIVE during the revocation. The
// THREE outcomes are verified SEPARATELY:
//   (a) RPC refusal (the closed connections NEVER serve; the /node
//       channel — the gate backstop — refuses);
//   (b) delivery cessation (the revoked connections receive NO subsequent
//       event — the synchronous removal from the distribution set);
//   (c) close of the affected connections (ALL THREE close; the second
//       device + the admin connection stay open and keep working).
// ========================================================================
test("BC05-W1 (live): three connections of the same device are ALL invalidated — RPC refusal, delivery cessation and socket close verified SEPARATELY", async () => {
  const r = await up({ seam: "resolver-centralized" });
  const devA = await pair(r, ["read", "write"], "devA");
  const devB = await pair(r, ["read", "write"], "devB");
  // THREE connections of the SAME device (the #deviceConns map keeps ONLY
  // the LATEST binding — the sweep must reach ALL of them) + one /node
  // connection (the gate backstop channel)
  const cA1 = new DeviceConn(r, devA.secret, "/api");
  const cA2 = new DeviceConn(r, devA.secret, "/api");
  const cA3 = new DeviceConn(r, devA.secret, "/api");
  const nA = new DeviceConn(r, devA.secret, "/node");
  const cB = new DeviceConn(r, devB.secret, "/api");
  const admin = new AdminConn(r);
  await cA1.ready(); await cA2.ready(); await cA3.ready(); await nA.ready(); await cB.ready(); await admin.ready();
  // (0) operations ACTIVE before the revocation (the positive controls)
  assert.ok(Array.isArray(await cA1.rpc("sessions.list")));
  assert.ok(Array.isArray(await cA2.rpc("sessions.list")));
  assert.ok(Array.isArray(await cA3.rpc("sessions.list")));
  assert.ok(Array.isArray(await cB.rpc("sessions.list")));
  // event distribution ACTIVE before the revocation: a new device
  // connecting broadcasts device.up — the revoked device's connections
  // are part of the distribution set
  const devC = await pair(r, ["read"], "devC");
  const cC = new DeviceConn(r, devC.secret);
  await cC.ready();
  await new Promise((res) => setTimeout(res, 250));
  assert.ok(cA1.events.some((e) => e.topic === "device.up"), "event distribution is ACTIVE before the revocation (cA1 receives device.up)");
  assert.ok(cA2.events.some((e) => e.topic === "device.up"), "event distribution is ACTIVE before the revocation (cA2 receives device.up)");
  assert.ok(cA3.events.some((e) => e.topic === "device.up"), "event distribution is ACTIVE before the revocation (cA3 receives device.up)");
  // THE REVOCATION (the RPC-driven production path)
  await adminCall(r, "pairing.revoke", { id: devA.deviceId });
  // (c) CLOSE of the affected connections — ALL THREE + the node channel
  //     is complementary (the node socket is NOT closed by the
  //     invalidation by design — the gate is its backstop)
  await cA1.waitForClose(5000);
  await cA2.waitForClose(5000);
  await cA3.waitForClose(5000);
  // the SECOND valid device + the admin connection stay OPEN
  assert.equal(cB.ws.readyState, WebSocket.OPEN, "the second device's connection stays open");
  assert.equal(admin.ws.readyState, WebSocket.OPEN, "the independent admin connection stays open");
  // (a) RPC REFUSAL — the closed connections NEVER serve ...
  await assert.rejects(cA1.rpc("sessions.list", {}, 2000), /connection closed|rpc timeout/);
  await assert.rejects(cA2.rpc("sessions.list", {}, 2000), /connection closed|rpc timeout/);
  await assert.rejects(cA3.rpc("sessions.list", {}, 2000), /connection closed|rpc timeout/);
  // ... and the /node channel (the socket the invalidation does NOT close)
  // is refused by the use-time GATE (the complementarity: the close is
  // complementary to the re-evaluation — the gate is the authoritative
  // backstop EVERY device request crosses)
  await assert.rejects(nA.rpc("sessions.list", {}, 8000), (e: Error) => /not currently authorized/.test(e.message), "the gate refuses the revoked device on the open /node connection");
  // (b) DELIVERY CESSATION — a subsequent broadcast (a fourth device
  //     connecting) reaches the survivors but NEVER the revoked device
  const eventsA1 = cA1.events.length, eventsA2 = cA2.events.length, eventsA3 = cA3.events.length, eventsB = cB.events.length;
  const devD = await pair(r, ["read"], "devD");
  const cD = new DeviceConn(r, devD.secret);
  await cD.ready();
  await new Promise((res) => setTimeout(res, 250));
  assert.equal(cA1.events.length, eventsA1, "cA1 receives NO subsequent event");
  assert.equal(cA2.events.length, eventsA2, "cA2 receives NO subsequent event");
  assert.equal(cA3.events.length, eventsA3, "cA3 receives NO subsequent event");
  assert.ok(cB.events.length > eventsB, "the second device keeps receiving events (the distribution is NOT broken)");
  // the second device keeps SERVING (the positive control)
  assert.ok(Array.isArray(await cB.rpc("sessions.list")));
  // the reconnection with the revoked secret is refused at the handshake
  const recon = new DeviceConn(r, devA.secret);
  await assert.rejects(recon.ready(), /handshake failed/);
  await recon.dispose();
  await cA1.dispose(); await cA2.dispose(); await cA3.dispose(); await nA.dispose();
  await cB.dispose(); await cC.dispose(); await cD.dispose(); await admin.dispose();
});

// ========================================================================
// BC05-W2 (structural): the sweep is in the invalidation body; the
// synchronous removal from the distribution set is what stops the
// deliveries IMMEDIATELY (the close itself is asynchronous); the
// administrative credential NEVER rides the sweep.
// ========================================================================
test("BC05-W2 (structural): the #clientSockets sweep is complete and the admin credential never rides it", () => {
  const src = readFileSync(new URL("../src/gateway.ts", import.meta.url), "utf-8");
  const invalBody = src.slice(src.indexOf("#invalidateRevokedDeviceSurface(deviceId: string): void"), src.indexOf("F-CE-10: the operator-visible delivery"));
  // (1) the sweep is present and closes + removes SYNCHRONOUSLY
  assert.ok(invalBody.includes("for (const ws of [...this.#clientSockets])"), "the invalidation sweeps the client-socket distribution set");
  assert.ok(invalBody.includes("this.#clientSockets.delete(ws);"), "the sweep removes the sockets from the distribution set (the deliveries stop immediately)");
  assert.ok(invalBody.includes("ws.close(1008, \"device revoked\")"), "the sweep closes the affected sockets");
  // (2) the administrative credential NEVER rides the sweep
  assert.ok(invalBody.includes("!c.admin && c.deviceId === deviceId"), "the admin sockets are NEVER swept");
  // (3) the B-003 boundary stands (the durability is NEVER touched)
  assert.ok(!invalBody.includes("#deviceEffectDurability"), "the revocation invalidation NEVER touches the effect durability");
});

// ========================================================================
// BC06-W1 (the matrix — AUTH-RPC OFF and EVENT OFF): with the AUTH-RPC
// seam ABSENT the revocation observation is NEVER EMITTED (the
// invalidation is gated) — in BOTH router states. The baseline revocation
// (the durable record) stands.
// ========================================================================
test("BC06-W1 (matrix AUTH-RPC OFF): no revocation observation is emitted — EVENT OFF and EVENT ON alike", async () => {
  for (const router of [false, true] as const) {
    const r = await up({ seam: "absent", router });
    const devA = await pair(r, ["read"], "devA");
    const devB = await pair(r, ["read"], "devB");
    const cB = new DeviceConn(r, devB.secret);
    const admin = new AdminConn(r);
    await cB.ready(); await admin.ready();
    // the positive control: the baseline surface works in both router states
    assert.ok(Array.isArray(await cB.rpc("sessions.list")), "router=" + router + ": the valid device is served");
    // the revocation (the durable record — the baseline effect)
    const rev = await adminCall(r, "pairing.revoke", { id: devA.deviceId });
    assert.equal(rev.ok, true);
    await new Promise((res) => setTimeout(res, 250));
    // NO revocation observation reaches ANY connection (the invalidation —
    // and with it the observation — is gated by the AUTH-RPC seam)
    assert.ok(!cB.events.some((e) => e.topic === "device.revoked"), "router=" + router + ": the surviving device receives NO device.revoked (never emitted)");
    assert.ok(!admin.events.some((e) => e.topic === "device.revoked"), "router=" + router + ": the admin connection receives NO device.revoked (never emitted)");
    // the reconnection with the revoked secret is refused (the durable
    // record is the baseline effect — unchanged)
    const recon = new DeviceConn(r, devA.secret);
    await assert.rejects(recon.ready(), /handshake failed/);
    await recon.dispose();
    await cB.dispose(); await admin.dispose();
  }
});

// ========================================================================
// BC06-W2 (the matrix — AUTH-RPC ON x EVENT OFF): REV-AUTH-RPC-001-03 §4
// — the revocation is EFFECTIVE (the internal invalidation: the revoked
// connection is CLOSED, the queued deliveries dropped, the audit stands)
// but the EXTERNAL notification is SUPPRESSED: with NO authorized
// distribution mechanism (the EVENT router ABSENT) the legacy global loop
// NEVER carries the device identifier — NO global disclosure of device
// identifiers (the historical AR-10 global legacy loop is NOT a
// compatibility obligation for an event INTRODUCED by the AUTH-RPC seam).
// NON-VACUITY: AFTER the revocation the SAME rig distributes OTHER events
// — a new device connecting => a NEW device.up SPECIFICALLY attributable
// to that device reaches the surviving device (observed against a FRESH
// snapshot taken immediately BEFORE the connection) — the positive
// control FAILS if post-revocation distribution is disabled; the event
// capture is alive; ONLY the revocation notification is suppressed.
// The negative assertions are evaluated AFTER the bounded delivery
// barrier (the subsequent authorized event), so delayed
// revocation-related notifications are covered as well; the
// identifier-content check covers EVERY newly observed event payload on
// BOTH surviving connections — INCLUDING unexpected topics.
// ========================================================================
test("BC06-W2 (matrix AUTH-RPC ON x EVENT OFF): NO global device-identifier disclosure — the external notification is suppressed; the internal invalidation + the audit stand", async () => {
  const r = await up({ seam: "resolver-centralized", router: false });
  const devA = await pair(r, ["read"], "devA");
  const devB = await pair(r, ["read"], "devB");
  const cA = new DeviceConn(r, devA.secret);
  const cB = new DeviceConn(r, devB.secret);
  const admin = new AdminConn(r);
  await cA.ready(); await cB.ready(); await admin.ready();
  // the snapshot BEFORE the revocation (the PRE-EXISTING topics — e.g. the
  // device.up of the connecting devices — are the baseline distribution;
  // the witness concerns ONLY what the REVOCATION introduces)
  const cBBefore = cB.events.length;
  const adminBefore = admin.events.length;
  // THE REVOCATION
  await adminCall(r, "pairing.revoke", { id: devA.deviceId });
  // (1) the INTERNAL invalidation stands: the revoked connection is CLOSED
  await cA.waitForClose(5000);
  // (2) BOUNDED CONDITION-BASED delivery barrier: a NEW device (C) is
  //     paired + connected AFTER the revocation — its device.up is the
  //     SUBSEQUENT authorized event used as the delivery barrier. The
  //     wait is BOUNDED (the bounded timeout fails the witness — the
  //     test NEVER waits unboundedly; a fixed sleep is NEVER used for
  //     delivery ordering).
  const devC = await pair(r, ["read"], "devC");
  // the FRESH snapshot of the surviving connection taken IMMEDIATELY
  // BEFORE connecting device C (the pre-revocation snapshot is NEVER
  // reused for the positive control)
  const cBFresh = cB.events.length;
  // the FRESH ADMINISTRATIVE snapshot taken IMMEDIATELY BEFORE connecting device C
  // (the pre-revocation adminBefore snapshot is NEVER reused for the administrative
  // barrier): the administrative WebSocket has an INDEPENDENT delivery lifecycle, so
  // it gets its OWN fresh snapshot + its OWN bounded delivery barrier.
  const adminFresh = admin.events.length;
  const cC = new DeviceConn(r, devC.secret);
  await cC.ready();
  await waitForCondition(
    () => cB.events.slice(cBFresh).some((e) => e.topic === "device.up" && (e.data as { deviceId?: string } | undefined)?.deviceId === devC.deviceId),
    5000,
    "the device.up of device C reaches the surviving connection AFTER the revocation",
  );
  // the INDEPENDENT ADMINISTRATIVE delivery barrier: C's device.up must ALSO reach the
  // administrative connection AFTER the fresh administrative snapshot. This is a
  // SEPARATE bounded wait on the administrative connection — the administrative
  // delivery lifecycle is verified INDEPENDENTLY of the surviving device's.
  await waitForCondition(
    () => admin.events.slice(adminFresh).some((e) => e.topic === "device.up" && (e.data as { deviceId?: string } | undefined)?.deviceId === devC.deviceId),
    5000,
    "the device.up of device C reaches the ADMINISTRATIVE connection AFTER the revocation",
  );
  // (3) NON-VACUITY positive control: the NEW device.up is SPECIFICALLY
  //     attributable to device C (the payload carries C's deviceId) and
  //     appeared AFTER the fresh snapshot — distribution remains
  //     operational AFTER the revocation. The control FAILS if
  //     post-revocation distribution is disabled (the pre-revocation
  //     snapshot CANNOT satisfy it: C did not exist before).
  const cBCUp = cB.events.slice(cBFresh).find((e) => e.topic === "device.up" && (e.data as { deviceId?: string } | undefined)?.deviceId === devC.deviceId);
  assert.ok(cBCUp, "the surviving device receives a NEW device.up SPECIFICALLY attributable to device C AFTER the revocation — post-revocation distribution remains operational (the suppression is NOT a dead capture)");
  // (4) NO NEW global disclosure — evaluated AFTER the delivery barrier,
  //     so DELAYED revocation-related notifications are covered as well:
  //     the revocation introduces NO new event carrying the revoked
  //     device identifier — neither the device.revoked observation nor
  //     the device.down status observation — on ANY connection (the
  //     surviving device, the admin connection included: with NO
  //     authorized distribution mechanism the external notification is
  //     SUPPRESSED). The identifier-content check covers EVERY newly
  //     observed event payload on BOTH surviving connections —
  //     INCLUDING unexpected topics (the revoked deviceId never rides
  //     ANY payload, whatever its topic).
  const cBNew = cB.events.slice(cBBefore);
  const adminNew = admin.events.slice(adminBefore);
  assert.ok(!cBNew.some((e) => e.topic === "device.revoked" || e.topic === "device.down"), "the surviving device receives NO new device.revoked / device.down (SUPPRESSED — no authorized distribution mechanism)");
  assert.ok(!cBNew.some((e) => JSON.stringify(e.data).includes(devA.deviceId)), "NO device identifier of the revoked device is disclosed on the surviving connection (NEW events only, ANY topic)");
  assert.ok(!adminNew.some((e) => e.topic === "device.revoked" || e.topic === "device.down"), "the admin connection receives NO new device.revoked / device.down (the external notification is suppressed when the EVENT router is ABSENT)");
  assert.ok(!adminNew.some((e) => JSON.stringify(e.data).includes(devA.deviceId)), "NO device identifier of the revoked device is disclosed on the admin connection (NEW events only, ANY topic — unexpected topics included)");
  assert.ok(!cA.events.some((e) => e.topic === "device.revoked"), "the revoked connection receives NO device.revoked");
  // (5) the AUDIT stands: the revocation is recorded + the suppression is
  //     audited (the evidence is preserved)
  const revAudits = auditTail(r, "device.revoke");
  assert.ok(revAudits.some((e) => e.meta?.id === devA.deviceId), "the revocation is audited (device.revoke)");
  const suppAudits = auditTail(r, "device.revoke.notification_suppressed");
  assert.ok(suppAudits.some((e) => e.meta?.deviceId === devA.deviceId), "the suppression of the external notification is audited");
  // (6) the revoked device can NEVER reconnect (the durable record stands)
  const recon = new DeviceConn(r, devA.secret);
  await assert.rejects(recon.ready(), /handshake failed/);
  await recon.dispose();
  // (7) the surviving device keeps working (the revocation is effective
  //     WITHOUT breaking the baseline surface)
  assert.ok(Array.isArray(await cB.rpc("sessions.list")), "the surviving device keeps working");
  await cA.dispose(); await cB.dispose(); await cC.dispose(); await admin.dispose();
});

// ========================================================================
// BC06-W3 (the matrix — AUTH-RPC ON x EVENT ON): the governed router
// classifies the observation — the ADMINISTRATIVE class: the pertinent
// administrative authority (the admin connection) receives the MINIMAL
// { deviceId } projection; the ordinary device connections do NOT (the
// disclosed narrowing vs the legacy global loop); the revoked connection
// is closed AND the router's LIVE revocation check would deny it anyway
// (defense in depth). NO new metadata disclosure.
// ========================================================================
test("BC06-W3 (matrix AUTH-RPC ON x EVENT ON): the router delivers the MINIMAL projection to the administrative authority ONLY", async () => {
  const r = await up({ seam: "resolver-centralized", router: true });
  const devA = await pair(r, ["read"], "devA");
  const devB = await pair(r, ["read"], "devB");
  const cA = new DeviceConn(r, devA.secret);
  const cB = new DeviceConn(r, devB.secret);
  const admin = new AdminConn(r);
  await cA.ready(); await cB.ready(); await admin.ready();
  // the positive control BEFORE the revocation: the router distributes
  // (a new device connecting => device.up reaches the admin connection —
  // the device_scoped class: the target device + the admin)
  const devC = await pair(r, ["read"], "devC");
  const cC = new DeviceConn(r, devC.secret);
  await cC.ready();
  await new Promise((res) => setTimeout(res, 250));
  assert.ok(admin.events.some((e) => e.topic === "device.up"), "router ON: the admin connection receives device events (the router distributes)");
  // THE REVOCATION
  await adminCall(r, "pairing.revoke", { id: devA.deviceId });
  await cA.waitForClose(5000);
  await new Promise((res) => setTimeout(res, 250));
  // the ADMINISTRATIVE authority receives the observation — the MINIMAL
  // projection { deviceId } ONLY (deep equality: NOTHING else ever rides)
  const revEvents = admin.events.filter((e) => e.topic === "device.revoked");
  assert.ok(revEvents.length >= 1, "the admin connection receives the revocation observation");
  assert.deepEqual(revEvents[revEvents.length - 1].data, { deviceId: devA.deviceId }, "the projection is the MINIMAL { deviceId } — NO new metadata");
  // the ordinary device connection does NOT receive it (the disclosed
  // narrowing vs the legacy global loop — the administrative class)
  assert.ok(!cB.events.some((e) => e.topic === "device.revoked"), "the ordinary device connection does NOT receive the observation (administrative class)");
  // the revoked connection receives NOTHING (closed + the router's LIVE
  // revocation check denies it — defense in depth)
  assert.ok(!cA.events.some((e) => e.topic === "device.revoked"), "the revoked connection receives NO device.revoked");
  assert.ok(!JSON.stringify(admin.events).includes(devA.secret), "the observation NEVER carries the secret material");
  // the positive control AFTER the revocation: the surviving device keeps
  // working through the router
  assert.ok(Array.isArray(await cB.rpc("sessions.list")), "the surviving device keeps working with the router ON");
  await cA.dispose(); await cB.dispose(); await cC.dispose(); await admin.dispose();
});

// ========================================================================
// BC06-W4 (structural): the coordination with the FROZEN classification
// table — device.revoked is classified ADMINISTRATIVE (the coordination
// entry) and the projection spec enforces the minimal shape.
// ========================================================================
test("BC06-W4 (structural): the classification coordination is in the FROZEN table", () => {
  assert.equal(classifyEventTopic("device.revoked"), "administrative");
  assert.ok(Object.prototype.hasOwnProperty.call(EVENT_TOPIC_CLASSIFICATION, "device.revoked"), "the coordination entry is in the table");
  const routerSrc = readFileSync(new URL("../src/core/event-router.ts", import.meta.url), "utf-8");
  assert.ok(routerSrc.includes("\"device.revoked\": (d) =>"), "the MINIMAL projection spec exists");
  // the revocation NEVER rides the unclassified suppression path (the
  // topic is explicitly classified — the coordination is complete)
  assert.notEqual(classifyEventTopic("device.revoked"), undefined);
});
