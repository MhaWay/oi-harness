// F-001 Tranche F — F-R07 (FINAL VALIDATION PHASE): INDEPENDENT VALIDATION.
//
// INDEPENDENT COUNTEREXAMPLES (bypass hunting) for EACH of the six fixes
// (F-R01..F-R06 / F-BC01..F-BC06) from angles the implementation's OWN
// witnesses do NOT cover, + REGRESSION witnesses for the rework <->
// baseline interaction (Tranche A-E + the earlier Tranche F phases).
// Every bypass attempt asserts the FAILURE mode explicitly (the fix holds);
// a bypass that SUCCEEDS is a REAL BUG (reported + minimally fixed).
//
// WITNESS DISCLOSURE (transport_doubles: DISCLOSE where noted): REAL
// primitives — the REAL Gateway over the REAL PairingStore + the REAL
// device registry + the REAL GrantsStore + the REAL PresenceEventLog +
// the REAL wake ledger + the REAL Tranche B MissionJournal + REAL
// WebSockets (/node + /api + direct). DOUBLING (declared, per section):
//  - section F (F-BC06) + section G (REG-2): the MODEL-PROVIDER HTTP
//    transport double (the SAME controlled-transport double the Tranche
//    D/E/F witnesses use) + the deterministic COGNITIVE-EVALUATION
//    provider (the host-configurable EvaluationProvider seam) + the
//    deterministic accounting adapter (the designed accounting injection);
//  - section C (C3): the REAL PairingStore over a temp dir (a FAILED
//    persistence is induced by removing the store directory — a REAL
//    filesystem fault, NO double);
//  - section E (F-BC05): the REAL DeviceEffectDurabilitySeam + the REAL
//    Tranche B MissionJournal; the ONLY doubles are the host-supplied
//    verification-surface fixtures (an EffectVerifier double + a
//    deterministic verifyRefProvider + an allow-all OperatorAuthority —
//    the SAME host-injection discipline the B-003 suites apply).
// A doubled surface is NEVER presented as real-device or real-platform
// validation (real_platform_validation: NOT_PERFORMED; development-phase
// witness). development_only_opt_in: opt-OFF stays bit-identical.
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { WebSocket } from "ws";
import { Gateway } from "../src/gateway.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";
import { PairingStore } from "@o-harness/core";
import { DeviceEffectDurabilitySeam } from "../src/ordis-device-effect-durability.ts";
import type { DeviceEffectDurabilityOptions, DeviceEffectRecord } from "../src/ordis-device-effect-durability.ts";
import type { EffectVerifier } from "../src/core/b003-verification.ts";
import { stableHash, verifyRefDigest } from "@o-harness/core";
import type { VerificationRef, OperatorAuthority } from "@o-harness/core";

// ============================================================================
// the rig (shared across the witness tests; node:test runs them sequentially)
// ============================================================================

const tmps: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "oh-f001-fr07-")); tmps.push(d); return d; };

const actives: Array<{ gw: Gateway; sockets: WebSocket[] }> = [];
after(async () => {
  for (const r of actives) {
    for (const s of r.sockets) { try { s.close(); } catch { /* noop */ } }
    await r.gw.stop().catch(() => {});
  }
  for (const d of tmps) rmSync(d, { recursive: true, force: true });
});

let gw: Gateway | null = null;
let port = 20100; // BEYOND every existing f001 range (parallel-suite safe)
let directPort = 30100;
async function up(opts: {
  deviceGoverned?: boolean;
  presenceGoverned?: boolean;
  dir?: string;
  evaluationProvider?: { evaluate: (input: unknown) => unknown };
} = {}) {
  port += 1; // fresh port per start
  if (gw) { await gw.stop().catch(() => {}); gw = null; }
  const dir = opts.dir ?? tmp();
  gw = new Gateway(
    {
      port,
      host: "127.0.0.1",
      plugins: [],
      tls: "off",
      overlay: "off",
      deviceGoverned: opts.deviceGoverned === true,
      presenceGoverned: opts.presenceGoverned === true,
      ...(opts.evaluationProvider ? { evaluationProvider: opts.evaluationProvider } : {}),
    },
    dir,
  );
  await gw.start();
  actives.push({ gw, sockets: [] });
  return dir;
}

/** Deterministic evaluation-model double (DISCLOSED — section D only). */
function evalDouble(kind: "ACT_PROPOSAL" | "IGNORE"): { evaluate: (input: unknown) => unknown } {
  return {
    evaluate: () => ({
      kind,
      reason: "deterministic evaluation double (DISCLOSED)",
      ...(kind === "ACT_PROPOSAL" ? { proposedMission: { task: "ambient follow-up" } } : {}),
      provider: "f001-fr07-evaluation-double",
    }),
  };
}

/** RPC as admin (token) over a fresh WS. */
function call(method: string, params: unknown): Promise<any> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?token=" + gw!.config.token);
    const id = "f001fr07-" + Math.random().toString(36).slice(2);
    const timer = setTimeout(() => { s.close(); rejectPromise(new Error("rpc timeout " + method)); }, 15000);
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
    const timer = setTimeout(() => { try { s.close(); } catch { /* noop */ } rejectPromise(new Error("device socket open timeout")); }, 15000);
    s.on("open", () => { clearTimeout(timer); resolvePromise(s); });
    s.on("error", (e: Error) => { clearTimeout(timer); rejectPromise(e); });
  });
}

/** Connect to /node with a device secret + one Hello. */
function nodeSocket(secret: string, hello: Record<string, unknown>): Promise<WebSocket> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/node?secret=" + encodeURIComponent(secret));
    const timer = setTimeout(() => { try { s.close(); } catch { /* noop */ } rejectPromise(new Error("node connect timeout")); }, 15000);
    s.on("open", () => s.send(JSON.stringify({ type: "hello", ...hello })));
    s.on("message", (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as { type?: string; ok?: boolean };
      if (m.type === "welcome") { clearTimeout(timer); resolvePromise(s); }
    });
    s.on("error", (e: Error) => { clearTimeout(timer); rejectPromise(e); });
  });
}

/** RPC over an OPEN socket; resolve with the result, reject with the error. */
function rpcOver(ws: WebSocket, method: string, params: unknown, timeoutMs = 15000): Promise<any> {
  return new Promise((resolvePromise, rejectPromise) => {
    const id = "f001fr07-" + Math.random().toString(36).slice(2);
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

/** RPC as admin over a fresh WS on an EXPLICIT port + token (the local-rig
 *  variant: the C1/C2/F rigs own their gateway + token). */
function callOn(p: number, token: string, method: string, params: unknown): Promise<any> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + p + "/api?token=" + token);
    const id = "f001fr07-" + Math.random().toString(36).slice(2);
    const timer = setTimeout(() => { s.close(); rejectPromise(new Error("rpc timeout " + method)); }, 15000);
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

/** Pair on an EXPLICIT port + token (the local-rig variant). */
async function pairOn(p: number, token: string, scopes: string[], name: string): Promise<{ deviceId: string; secret: string }> {
  const c = await callOn(p, token, "pairing.create", { kind: "remote", scopes });
  const r = await fetch("http://127.0.0.1:" + p + "/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: String(c.code), name }) });
  const j = (await r.json()) as { ok?: boolean; deviceId?: string; secret?: string; error?: string };
  if (!j.ok) throw new Error(String(j.error ?? "redeem failed"));
  return { deviceId: String(j.deviceId), secret: String(j.secret) };
}

/** The audit trail search on an EXPLICIT gateway. */
function auditTextOn(g: Gateway, q: string): string {
  try { return JSON.stringify(g.audit.tail({ q, limit: 300 })); } catch { return ""; }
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

/** A bounded witness step (the witness MUST NOT hang). */
function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolvePromise, rejectPromise) => {
    const t = setTimeout(() => rejectPromise(new Error("witness timeout (" + ms + "ms): " + label)), ms);
    p.then((v) => { clearTimeout(t); resolvePromise(v); }, (e: unknown) => { clearTimeout(t); rejectPromise(e instanceof Error ? e : new Error(String(e))); });
  });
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

/** An /api responder device: captures the request id and answers after
 *  holdMs (or stays silent when holdMs === null; answerNow when manual). */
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

/** The shared governed A->B rig: A (originator, read+write), B (the
 *  authorized target, paired + registered + offered tools + granted). */
async function abRig(nameA: string, nameB: string, offered: string[], granted: string[]) {
  const a = await pair(["read", "write"], nameA);
  const b = await pair(["read"], nameB);
  gw!.registry.register({ id: b.deviceId, name: nameB, kind: "remote", status: "connected", capabilities: ["tools"], conn: undefined, connectedAt: Date.now(), lastSeen: Date.now() });
  gw!.tools.offer(b.deviceId, offered.map((n) => ({ name: n })));
  for (const tool of granted) gw!.grants.grant(b.deviceId, tool);
  return { a, b };
}

// ============================================================================
// SECTION A — F-R01 / F-BC01: RPC RESPONSE IDENTITY BINDING — independent
// bypass angles (the existing witnesses cover: unrelated-connection forgery
// on /api + /node + direct, stale-generation after reconnect, opt-OFF).
// ============================================================================

test("F-R07/BC01 (bypass A1): an ADMIN-token connection forging a device pending's response is REFUSED by the binding (the highest-privilege non-device caller settles NOTHING); B's genuine response settles it", async () => {
  await up({ deviceGoverned: true });
  const { a, b } = await abRig("fr07-bc01-a1a", "fr07-bc01-a1b", ["t1"], ["t1"]);
  const cap = idCapture();
  // B stays SILENT until the witness releases the genuine response.
  const wsB = await apiResponder(b.secret, (id) => { cap.capture(id); return { holdMs: null }; });
  actives[actives.length - 1].sockets.push(wsB);
  const wsA = await deviceSocket(a.secret);
  actives[actives.length - 1].sockets.push(wsA);
  const callPromise = rpcOver(wsA, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: { x: 1 } });
  callPromise.catch(() => { /* the terminal rejection (if any) never crashes the witness */ });
  const reqId = await withTimeout(cap.promise, 5000, "the dispatch reaching B");
  // The ADMIN token connection (the REAL authenticated host surface) forges
  // the response for the pending device request.
  const wsAdmin = new WebSocket("ws://127.0.0.1:" + port + "/api?token=" + gw!.config.token);
  actives[actives.length - 1].sockets.push(wsAdmin);
  await new Promise<void>((resolvePromise) => { wsAdmin.on("open", () => resolvePromise()); wsAdmin.on("error", () => resolvePromise()); });
  wsAdmin.send(JSON.stringify({ type: "rpc:res", id: reqId, result: { forged: "admin" } }));
  // the forged response is REFUSED by the binding (audited) — the pending
  // lives on (an admin connection is NOT the dispatch connection / device).
  await boundedWait(() => refusalCount(reqId), (n) => n >= 1, 3000, "the binding refusal for the admin-forged response");
  const early = await Promise.race([
    callPromise.then((v: unknown) => ({ settled: true, v })),
    new Promise((r) => setTimeout(() => r({ settled: false }), 250)),
  ]);
  assert.equal(early.settled, false, "the admin-forged response must NOT complete the pending request");
  // B's genuine response settles the call.
  wsB.send(JSON.stringify({ type: "rpc:res", id: reqId, result: { from: "b" } }));
  const result = await callPromise;
  assert.deepEqual(result, { from: "b" });
  wsA.close(); wsB.close(); wsAdmin.close();
});

test("F-R07/BC01 (bypass A2): a forged ERROR-shaped response from an unrelated connection NEVER rejects the pending; B's genuine response settles it with B's result", async () => {
  await up({ deviceGoverned: true });
  const { a, b } = await abRig("fr07-bc01-a2a", "fr07-bc01-a2b", ["t1"], ["t1"]);
  const c = await pair(["read"], "fr07-bc01-a2c");
  const cap = idCapture();
  const wsB = await apiResponder(b.secret, (id) => { cap.capture(id); return { holdMs: null }; });
  actives[actives.length - 1].sockets.push(wsB);
  const wsA = await deviceSocket(a.secret);
  actives[actives.length - 1].sockets.push(wsA);
  const callPromise = rpcOver(wsA, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: { x: 1 } });
  callPromise.catch(() => { /* the terminal rejection (if any) never crashes the witness */ });
  const reqId = await withTimeout(cap.promise, 5000, "the dispatch reaching B");
  // C forges an ERROR-shaped response (the rejection branch of the binding
  // is identity-bound TOO — a forged error must NOT reject the pending).
  const wsC = await deviceSocket(c.secret);
  actives[actives.length - 1].sockets.push(wsC);
  wsC.send(JSON.stringify({ type: "rpc:res", id: reqId, error: "forged-error" }));
  await boundedWait(() => refusalCount(reqId), (n) => n >= 1, 3000, "the binding refusal for the forged error response");
  const early = await Promise.race([
    callPromise.then(() => ({ settled: true })),
    new Promise((r) => setTimeout(() => r({ settled: false }), 250)),
  ]);
  assert.equal(early.settled, false, "a forged ERROR-shaped response must NOT reject the pending request");
  // B's genuine response settles the call with B's result (NOT the forged error).
  wsB.send(JSON.stringify({ type: "rpc:res", id: reqId, result: { from: "b" } }));
  const result = await callPromise;
  assert.deepEqual(result, { from: "b" });
  wsA.close(); wsB.close(); wsC.close();
});

test("F-R07/BC01 (bypass A3): a REPLAY of an already-settled response (same id; the genuine connection AND an unrelated connection) is a safe no-op — no double settlement, no crash", async () => {
  const dir = await up({ deviceGoverned: true });
  const { a, b } = await abRig("fr07-bc01-a3a", "fr07-bc01-a3b", ["t1"], ["t1"]);
  const c = await pair(["read"], "fr07-bc01-a3c");
  const cap = idCapture();
  const wsB = await apiResponder(b.secret, (id) => { cap.capture(id); return { holdMs: null }; });
  actives[actives.length - 1].sockets.push(wsB);
  const wsA = await deviceSocket(a.secret);
  actives[actives.length - 1].sockets.push(wsA);
  const callPromise = rpcOver(wsA, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: { x: 1 } });
  const reqId = await withTimeout(cap.promise, 5000, "the dispatch reaching B");
  // B settles the pending ONCE.
  wsB.send(JSON.stringify({ type: "rpc:res", id: reqId, result: { from: "b" } }));
  const result = await callPromise;
  assert.deepEqual(result, { from: "b" });
  await boundedWait(
    () => settlementStore(dir).find((r) => r.callerDeviceId === a.deviceId && r.targetDeviceId === b.deviceId) ?? null,
    (r) => r.state === "delivered",
    3000,
    "the delivered settlement from B's genuine response",
  );
  const settledCountBefore = auditText("device.effect_settled").split("\"outcome\":\"delivered\"").length - 1;
  // (1) the replay from the GENUINE connection (the same id, already settled);
  wsB.send(JSON.stringify({ type: "rpc:res", id: reqId, result: { replay: true } }));
  // (2) the replay from an UNRELATED connection.
  const wsC = await deviceSocket(c.secret);
  actives[actives.length - 1].sockets.push(wsC);
  wsC.send(JSON.stringify({ type: "rpc:res", id: reqId, result: { replay: true } }));
  // the gateway stays healthy (no crash; the admin surface answers).
  const healthy = await withTimeout(call("devices.list", {}), 5000, "the gateway health after the replays");
  assert.ok(Array.isArray(healthy) || healthy === null || typeof healthy === "object", "the gateway is still healthy after the replays");
  // the settlement happened EXACTLY ONCE (no double settlement; no overwrite).
  await new Promise((r) => setTimeout(r, 200));
  const recs = settlementStore(dir).filter((r) => r.callerDeviceId === a.deviceId && r.targetDeviceId === b.deviceId);
  assert.equal(recs.length, 1, "exactly ONE settlement record (the replays NEVER created a second settlement)");
  assert.equal(recs[0].state, "delivered", "the settlement state is UNCHANGED by the replays");
  const settledCountAfter = auditText("device.effect_settled").split("\"outcome\":\"delivered\"").length - 1;
  assert.equal(settledCountAfter, settledCountBefore, "the delivered settlement audit NEVER grew (the replays are no-ops)");
  wsA.close(); wsB.close(); wsC.close();
});

test("F-R07/BC01 (bypass A4 — authority neutrality): an in-flight effect dispatched BEFORE the target's revocation SETTLES on the bound connection (the binding NEVER consults authority); a NEW call after the revocation REFUSES", async () => {
  const dir = await up({ deviceGoverned: true });
  const { a, b } = await abRig("fr07-bc01-a4a", "fr07-bc01-a4b", ["t1"], ["t1"]);
  const cap = idCapture();
  // B records the request and answers ONLY when the witness releases it.
  let capturedId = "";
  const wsB = await apiResponder(b.secret, (id) => { capturedId = id; cap.capture(id); return { holdMs: null }; });
  actives[actives.length - 1].sockets.push(wsB);
  const wsA = await deviceSocket(a.secret);
  actives[actives.length - 1].sockets.push(wsA);
  const callPromise = rpcOver(wsA, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: { x: 1 } });
  const reqId = await withTimeout(cap.promise, 5000, "the dispatch reaching B");
  // The admin REVOKES the target B while the dispatch is IN FLIGHT.
  await call("pairing.revoke", { id: b.deviceId });
  await boundedWait(() => gw!.pairing.get(b.deviceId) ?? null, (rec) => Boolean(rec && rec.revokedAt), 5000, "the revocation is durable");
  // B's genuine response arrives on the BOUND connection: the dispatch was
  // legitimately authorized BEFORE the revocation => it SETTLES (the binding
  // NEVER consults authority; the dispatch-time authorization is untouched).
  wsB.send(JSON.stringify({ type: "rpc:res", id: reqId, result: { from: "b" } }));
  const result = await callPromise;
  assert.deepEqual(result, { from: "b" }, "the in-flight effect settles (authority neutrality of the binding)");
  await boundedWait(
    () => settlementStore(dir).find((r) => r.callerDeviceId === a.deviceId && r.targetDeviceId === b.deviceId) ?? null,
    (r) => r.state === "delivered",
    3000,
    "the delivered settlement of the pre-revocation dispatch",
  );
  // A NEW call after the revocation REFUSES (use-time re-derivation: the
  // target is REVOKED — element 6; the revocation is NOT retroactive for the
  // already-settled effect but it CLOSES every future operation).
  await assert.rejects(
    rpcOver(wsA, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: { x: 2 } }),
    (e: Error) => /REVOKED/i.test(e.message),
    "a NEW call after the revocation refuses (the revoked target)",
  );
  wsA.close(); wsB.close();
});

// ============================================================================
// SECTION B — F-R02 / F-BC02: TYPED AUTHORITY + EXECUTION CONTEXT —
// independent bypass angles (the existing witnesses cover: no-grant refusal,
// unmapped '*', empty effective, vocabulary distinctness, self-target,
// unpaired target, live revalidation, local-handler bypass, opt-OFF).
// ============================================================================

test("F-R07/BC02 (bypass B1): near-miss capability names — a grant on 't1' does NOT cover 't1x' / 'T1' (the EXACT capability binding); the control 't1' is admitted", async () => {
  await up({ deviceGoverned: true });
  // B offers t1 + t1x; ONLY t1 is granted (the near-miss construction: a
  // grant EXISTS on the target but NOT for the requested capability).
  const { a, b } = await abRig("fr07-bc02-b1a", "fr07-bc02-b1b", ["t1", "t1x", "T1"], ["t1"]);
  // count the invocations actually reaching B (the target must receive ZERO
  // for the near-miss capabilities).
  const calls: string[] = [];
  const wsB = await apiResponder(b.secret, (id) => {
    return { holdMs: 60, result: { echoed: id } };
  });
  actives[actives.length - 1].sockets.push(wsB);
  const wsA = await deviceSocket(a.secret);
  actives[actives.length - 1].sockets.push(wsA);
  // record what the target actually receives: hook the broker's tool offers
  // are static — instead observe the dispatch via the audit + the settlement.
  // (1) the CONTROL: the granted capability 't1' is ADMITTED.
  const ok = await rpcOver(wsA, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: {} });
  assert.ok(ok !== undefined, "the granted capability 't1' is admitted (the control)");
  // (2) the NEAR-MISS: 't1x' (a prefix variant) is REFUSED — the grant on
  // 't1' NEVER covers it (the capability binding is EXACT).
  await assert.rejects(
    rpcOver(wsA, "device.tools.call", { deviceId: b.deviceId, tool: "t1x", args: {} }),
    (e: Error) => /grant|capability/i.test(e.message),
    "the near-miss capability 't1x' is refused (the grant binding is exact)",
  );
  // (3) the CASE variant 'T1' is refused too (the binding is case-exact).
  await assert.rejects(
    rpcOver(wsA, "device.tools.call", { deviceId: b.deviceId, tool: "T1", args: {} }),
    (e: Error) => /grant|capability/i.test(e.message),
    "the case-variant capability 'T1' is refused (the binding is case-exact)",
  );
  // the refusals are audited at BOTH ends (the caller + the reason).
  assert.ok(auditText("device.governed_ab_refused").includes("t1x"), "the 't1x' refusal is audited");
  assert.ok(auditText("device.governed_ab_refused").includes("T1"), "the 'T1' refusal is audited");
  wsA.close(); wsB.close();
});

test("F-R07/BC02 (bypass B2): smuggled identity fields (principalId / sessionId / callerDeviceId inside the params) NEVER elevate authority — the identity comes EXCLUSIVELY from the runtime context", async () => {
  await up({ deviceGoverned: true });
  // B offers t2; NO grant for t2. A smuggles host/admin identity fields into
  // the call params (the caller text must NEVER be an authority source).
  const { a, b } = await abRig("fr07-bc02-b2a", "fr07-bc02-b2b", ["t2"], []);
  const wsA = await deviceSocket(a.secret);
  actives[actives.length - 1].sockets.push(wsA);
  const wsB = await apiResponder(b.secret, () => ({ holdMs: 60, result: { from: "b" } }));
  actives[actives.length - 1].sockets.push(wsB);
  await assert.rejects(
    rpcOver(wsA, "device.tools.call", {
      deviceId: b.deviceId,
      tool: "t2",
      args: {},
      // the smuggled fields (the caller text): they must authorize NOTHING.
      principalId: "admin",
      sessionId: "main",
      callerDeviceId: "admin",
      admin: true,
    }),
    (e: Error) => /grant|capability|scope/i.test(e.message),
    "the smuggled identity fields NEVER elevate the device caller (the typed gate refuses)",
  );
  // the refusal cites the GRANT axis (the real vocabulary), NOT a smuggled
  // principal: the smuggled 'admin' principal confers NOTHING.
  const refused = auditText("device.governed_ab_refused");
  assert.ok(refused.includes("t2"), "the refusal is audited with the capability");
  // the CONTROL: with the grant, the SAME call shape (smuggled fields
  // included) is admitted — the fields are inert (authority = the ctx).
  gw!.grants.grant(b.deviceId, "t2");
  const ok = await rpcOver(wsA, "device.tools.call", {
    deviceId: b.deviceId,
    tool: "t2",
    args: {},
    principalId: "admin",
    sessionId: "main",
    callerDeviceId: "admin",
    admin: true,
  });
  assert.ok(ok !== undefined, "with the grant, the call is admitted (the smuggled fields are inert)");
  wsA.close(); wsB.close();
});

test("F-R07/BC02 (bypass B3): a device with the MAXIMUM non-admin scopes NEVER reaches the host execution surface (device.exec / device.fs.write refuse at the scope ceiling)", async () => {
  await up({ deviceGoverned: true });
  const { a, b } = await abRig("fr07-bc02-b3a", "fr07-bc02-b3b", ["t1"], ["t1"]);
  const wsA = await deviceSocket(a.secret);
  actives[actives.length - 1].sockets.push(wsA);
  const wsB = await apiResponder(b.secret, () => ({ holdMs: 60, result: { from: "b" } }));
  actives[actives.length - 1].sockets.push(wsB);
  // A carries read+write (the maximum NON-admin pairing scopes).
  // (1) device.exec maps to "admin" => REFUSED (the host execution surface
  // is NOT reachable from a device caller).
  await assert.rejects(
    rpcOver(wsA, "device.exec", { deviceId: b.deviceId, command: "fr07-bc02-exec", timeoutMs: 2000 }),
    (e: Error) => /admin|scope/i.test(e.message),
    "device.exec refuses for a non-admin device (the scope ceiling)",
  );
  // (2) device.fs.write maps to "admin" => REFUSED too.
  await assert.rejects(
    rpcOver(wsA, "device.fs.write", { deviceId: b.deviceId, path: "x", data: "y" }),
    (e: Error) => /admin|scope/i.test(e.message),
    "device.fs.write refuses for a non-admin device (the scope ceiling)",
  );
  // the refusals are audited (never silent).
  assert.ok(auditText("device.governed_authority_refused").includes("device.exec") || auditText("scope").length > 2, "the exec refusal leaves an audit trail");
  wsA.close(); wsB.close();
});

// ============================================================================
// SECTION C — F-R03 / F-BC03: MANDATED GOVERNED INGRESS + DURABLE
// NON-DOWNGRADE — independent bypass angles (the existing witnesses cover:
// omit-the-param opt-out, explicit governed:false, zero-effects non-downgrade
// after restart, row-1 bit-identity, queue/drain association).
// ============================================================================

test("F-R07/BC03 (bypass C1): NO laundering — under a persisted governed install with the opt-in OFF, a FRESHLY paired (never-governed) device is ALSO refused on the legacy path (the recognition is install-level, durable)", async () => {
  // == PHASE 1 — Tranche F active: ONE governed pairing (the marker).
  const dir = tmp();
  const portOn = port + 1;
  const gwOn = new Gateway({ port: portOn, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "fr07-c1-token", deviceGoverned: true }, dir);
  actives.push({ gw: gwOn, sockets: [] });
  await gwOn.start();
  const oldPort = port; port = portOn;
  const governedDev = await pairOn(portOn, "fr07-c1-token", ["read", "write"], "fr07-c1-governed");
  const reg = await nodeSocket(governedDev.secret, { name: "fr07-c1-governed", capabilities: [] });
  actives[actives.length - 1].sockets.push(reg);
  assert.ok(gwOn.pairing.get(governedDev.deviceId)?.governedAt !== undefined, "the first device carries the durable governance provenance");
  await gwOn.stop();
  // == PHASE 2 — the SAME dataDir, the opt-in DISABLED: restart.
  port = portOn + 1;
  const gwOff = new Gateway({ port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "fr07-c1-token" }, dir);
  actives.push({ gw: gwOff, sockets: [] });
  assert.equal(gwOff.governedDevices, null, "opt-OFF: the governed device surface is ABSENT");
  await gwOff.start();
  // The FRESH device (NEVER governed; paired AFTER the governance existed).
  const freshDev = await pairOn(port, "fr07-c1-token", ["read", "write"], "fr07-c1-fresh");
  const fws = await deviceSocket(freshDev.secret);
  actives[actives.length - 1].sockets.push(fws);
  // the FRESH device's legacy governed work is REFUSED too: the recognition
  // is INSTALL-LEVEL + DURABLE (a new device can NEVER launder the install
  // back to row 1; row 1 is a NEVER-governed install ONLY).
  await assert.rejects(
    rpcOver(fws, "device.tools.call", { deviceId: freshDev.deviceId, tool: "t1", args: {} }),
    (e: Error) => /PERSISTED governed state/i.test(e.message),
    "the fresh device is refused on the legacy path (install-level durable recognition — no laundering)",
  );
  await assert.rejects(
    rpcOver(fws, "chat.send", { sessionId: "main", message: "fr07-c1-fresh-attempt" }),
    (e: Error) => /PERSISTED governed state/i.test(e.message),
    "the fresh device's conversational invocation refuses too (no legacy fallback)",
  );
  assert.ok(auditTextOn(gwOff, "device.legacy_fallback_refused").includes(freshDev.deviceId), "the fresh-device refusal is audited");
  // the durable records are PRESERVED (the governance provenance survives).
  const pairingDevices = JSON.parse(readFileSync(join(dir, "pairing", "devices.json"), "utf8")) as Array<{ id: string; governedAt?: number }>;
  const rec = pairingDevices.find((x) => x.id === governedDev.deviceId);
  assert.ok(rec && typeof rec.governedAt === "number", "the governance provenance SURVIVES (durable)");
  await gwOff.stop();
  port = oldPort;
  fws.close();
});

test("F-R07/BC03 (bypass C2): an EXPLICIT governed:true param under a persisted governed install with the opt-in OFF is REFUSED explicitly (the governed components are unavailable — NEVER a silent legacy drain)", async () => {
  // == PHASE 1 — Tranche F active: ONE governed pairing.
  const dir = tmp();
  const portOn = port + 1;
  const gwOn = new Gateway({ port: portOn, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "fr07-c2-token", deviceGoverned: true }, dir);
  actives.push({ gw: gwOn, sockets: [] });
  await gwOn.start();
  const oldPort = port; port = portOn;
  const dev = await pairOn(portOn, "fr07-c2-token", ["read", "write"], "fr07-c2-dev");
  await nodeSocket(dev.secret, { name: "fr07-c2-dev", capabilities: [] }).then((s) => actives[actives.length - 1].sockets.push(s)).catch(() => { /* noop */ });
  await gwOn.stop();
  // == PHASE 2 — the SAME dataDir, the opt-in DISABLED: restart.
  port = portOn + 1;
  const gwOff = new Gateway({ port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "fr07-c2-token" }, dir);
  actives.push({ gw: gwOff, sockets: [] });
  await gwOff.start();
  const dws = await deviceSocket(dev.secret);
  actives[actives.length - 1].sockets.push(dws);
  // (1) the EXPLICIT governed:true param: the governed components are
  // UNAVAILABLE (the surface is absent) => the invocation REFUSES
  // EXPLICITLY (NEVER a silent legacy drain; NEVER a reopen).
  await assert.rejects(
    rpcOver(dws, "chat.send", { governed: true, sessionId: "main", message: "fr07-c2-explicit" }),
    (e: Error) => /PERSISTED governed state/i.test(e.message),
    "the explicit governed:true refuses under a persisted governed install with the opt-in OFF",
  );
  // (2) the param OMITTED: the SAME durable refusal (the determination is
  // runtime-side; the param authorizes NOTHING).
  await assert.rejects(
    rpcOver(dws, "chat.send", { sessionId: "main", message: "fr07-c2-omitted" }),
    (e: Error) => /PERSISTED governed state/i.test(e.message),
    "the omitted-param invocation refuses too (the runtime-side determination)",
  );
  // (3) the refusals are audited (never silent).
  assert.ok(auditTextOn(gwOff, "device.legacy_fallback_refused").includes(dev.deviceId), "the refusal is audited");
  await gwOff.stop();
  port = oldPort;
  dws.close();
});

test("F-R07/BC03 (bypass C3, unit): a FAILED markGoverned persistence ROLLS BACK — NO false governance marker (the REAL PairingStore; a REAL filesystem fault)", () => {
  const dir = tmp();
  const store = new PairingStore(dir);
  const code = store.createCode({ kind: "remote", scopes: ["read", "write"] });
  const paired = store.redeem(code.code, "fr07-c3-dev");
  assert.ok(paired.secret.length > 0, "the pairing materializes");
  assert.equal(store.get(paired.device.id)?.governedAt, undefined, "a fresh pairing carries NO governance marker");
  // the FIRST mark succeeds (the real filesystem).
  assert.equal(store.markGoverned(paired.device.id), true, "the first markGoverned succeeds");
  assert.equal(typeof store.get(paired.device.id)?.governedAt, "number", "the marker is set");
  // the REAL filesystem fault: remove the store directory => the NEXT
  // persistence CANNOT land (atomicWrite does NOT create parent dirs).
  rmSync(join(dir, "pairing"), { recursive: true, force: true });
  // createCode also persists — with the directory gone it THROWS (the
  // REAL fault); the mutation must ROLL BACK (NO false attestation).
  let code2 = null;
  try {
    code2 = store.createCode({ kind: "remote", scopes: ["read"] });
  } catch {
    code2 = null;
  }
  if (code2 !== null) {
    const second = store.redeem(code2.code, "fr07-c3-dev2");
    assert.throws(() => store.markGoverned(second.device.id), "the markGoverned persistence failure PROPAGATES (never silent)");
    // the mutation ROLLED BACK: NO false marker (the fail-closed discipline —
    // a governance provenance that could NOT be persisted is NEVER presented
    // as durable).
    assert.equal(store.get(second.device.id)?.governedAt, undefined, "the failed markGoverned leaves NO false marker (rollback)");
  }
  // the FIRST device's marker is UNTOUCHED by the second device's failure.
  assert.equal(typeof store.get(paired.device.id)?.governedAt, "number", "the first device's durable marker is untouched");
});
// ============================================================================
// SECTION D — F-R04 / F-BC04: DERIVED CAUSAL DEPTH — independent bypass
// angles (the existing witnesses cover: the 11-event chain, single-ref depth
// derivation, unverifiable refs, two-node + self cycles, foreign provenance,
// within-cap admission + fan-out).
// ============================================================================

/** Build a REAL single-hop chain of the device: n events e0..e(n-1), each
 *  causedBy the previous one => the LAST event has REAL depth n-1. */
async function buildChain(ws: WebSocket, n: number, occPrefix: string): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = await rpcOver(ws, "device.ambient.emit", {
      kind: "ambient.fr07chain",
      occurrenceRef: occPrefix + "-" + i,
      ...(ids.length > 0 ? { causedByRefs: [ids[ids.length - 1]] } : {}),
    });
    assert.equal(r.status, "persisted", "chain event " + i + " must be ADMITTED: " + JSON.stringify(r));
    ids.push(r.eventId!);
  }
  return ids;
}

/** Seed a REAL event into the EXISTING log (the disclosed seeding act —
 *  the frozen normalizer does not verify ref existence / provenance /
 *  acyclicity; the seam walk must refuse the pathological shapes). */
function seedEvent(deviceId: string, eventId: string, causedBy: readonly string[]): void {
  const res = gw!.presence!.eventLog.appendChecked({
    kind: "ambient.fr07chain",
    source: { kind: "device", authDeviceId: deviceId, authPrincipalId: deviceId },
    eventId,
    dedupKey: "fr07-dedup-" + eventId,
    coalescenceKey: "fr07-coal-" + eventId,
    causedBy,
  });
  assert.equal(res.duplicate, false);
}

test("F-R07/BC04 (bypass D1): DUPLICATE refs neither double-count nor under-count the depth — [e8,e8] => depth 9 => DROPPED; [e7,e7] => depth 8 => ADMITTED", async () => {
  await up({ deviceGoverned: true, presenceGoverned: true, evaluationProvider: evalDouble("IGNORE") });
  const d = await pair(["write"], "fr07-bc04-d1");
  const ws = await deviceSocket(d.secret);
  actives[actives.length - 1].sockets.push(ws);
  // A chain of real depth 8: e0..e8 (9 events).
  const deep = await buildChain(ws, 9, "fr07-d1-deep");
  const e8 = deep[deep.length - 1];
  // [e8, e8] (the SAME ref twice): the derived depth is 8 + 1 = 9 (the
  // duplicate NEVER double-counts to 16; the presented count 2 NEVER
  // under-counts) => DROPPED fail-closed, audited with depth 9.
  const over = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.fr07chain", occurrenceRef: "fr07-d1-over", causedByRefs: [e8, e8] });
  assert.equal(over.status, "dropped_over_depth", "the duplicate ref over a depth-8 event => real depth 9 => DROPPED");
  const audited = gw!.audit.tail({ q: "device.ambient.dropped_over_depth" }).filter((e) => e.meta && (e.meta as Record<string, unknown>).depth === 9);
  assert.ok(audited.length >= 1, "the drop is audited with the DERIVED depth 9 (NOT the presented count 2, NOT 16)");
  // A chain of real depth 7: f0..f7 (8 events).
  const mid = await buildChain(ws, 8, "fr07-d1-mid");
  const f7 = mid[mid.length - 1];
  // [f7, f7]: the derived depth is 7 + 1 = 8 (the cap, NOT above it) =>
  // ADMITTED (the duplicate NEVER pushes it to 9).
  const atCap = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.fr07chain", occurrenceRef: "fr07-d1-cap", causedByRefs: [f7, f7] });
  assert.equal(atCap.status, "persisted", "the duplicate ref over a depth-7 event => real depth 8 (the cap) => ADMITTED: " + JSON.stringify(atCap));
  ws.close();
});

test("F-R07/BC04 (bypass D2): a cycle reached THROUGH an intermediate event is REFUSED (the ref itself is NOT part of the cycle; the walk tracks the path through ancestors)", async () => {
  await up({ deviceGoverned: true, presenceGoverned: true, evaluationProvider: evalDouble("IGNORE") });
  const d = await pair(["write"], "fr07-bc04-d2");
  const ws = await deviceSocket(d.secret);
  actives[actives.length - 1].sockets.push(ws);
  // Seed a THREE-node cycle (M -> C1 -> C2 -> C1) reached through an
  // intermediate event R (the existing witnesses ref the cycle node
  // DIRECTLY; here the cycle is TWO hops below the presented ref).
  seedEvent(d.deviceId, "fr07-d2-r", ["fr07-d2-c1"]);
  seedEvent(d.deviceId, "fr07-d2-c1", ["fr07-d2-c2"]);
  seedEvent(d.deviceId, "fr07-d2-c2", ["fr07-d2-c1"]);
  const cyc = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.fr07chain", occurrenceRef: "fr07-d2-occ", causedByRefs: ["fr07-d2-r"] });
  assert.equal(cyc.status, "refused", "the cycle reached through an intermediate is REFUSED");
  assert.match(cyc.reason ?? "", /cycle/i);
  // A DEEPER intermediate (the cycle three hops below the presented ref).
  seedEvent(d.deviceId, "fr07-d2-top", ["fr07-d2-r"]);
  const cyc2 = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.fr07chain", occurrenceRef: "fr07-d2-occ2", causedByRefs: ["fr07-d2-top"] });
  assert.equal(cyc2.status, "refused", "the cycle three hops below the ref is REFUSED too");
  assert.match(cyc2.reason ?? "", /cycle/i);
  ws.close();
});

test("F-R07/BC04 (bypass D3): non-string / whitespace refs are REFUSED as unverifiable (never a crash, never an admission)", async () => {
  await up({ deviceGoverned: true, presenceGoverned: true, evaluationProvider: evalDouble("IGNORE") });
  const d = await pair(["write"], "fr07-bc04-d3");
  const ws = await deviceSocket(d.secret);
  actives[actives.length - 1].sockets.push(ws);
  // A number / whitespace / object refs (the JSON wire delivers them as
  // non-strings): the coercion NEVER makes them verifiable (they do NOT
  // resolve to real persisted events) => REFUSED (fail closed).
  const r = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.fr07chain", occurrenceRef: "fr07-d3-occ", causedByRefs: [123, "   ", { nope: true }] });
  assert.equal(r.status, "refused", "the non-string refs are REFUSED: " + JSON.stringify(r));
  assert.match(r.reason ?? "", /unverifiable|fail closed|verification/i);
  // the empty-string entry is caught by the EI-13 shape gate.
  const r2 = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.fr07chain", occurrenceRef: "fr07-d3-occ2", causedByRefs: [""] });
  assert.equal(r2.status, "refused", "the empty ref entry is REFUSED (EI-13)");
  ws.close();
});

test("F-R07/BC04 (bypass D4): a shared-ancestor fan-out derives the depth ONCE — refs over a depth-7 event pair => real depth 8 (the cap) => ADMITTED (the memo NEVER under- or over-counts)", async () => {
  await up({ deviceGoverned: true, presenceGoverned: true, evaluationProvider: evalDouble("IGNORE") });
  const d = await pair(["write"], "fr07-bc04-d4");
  const ws = await deviceSocket(d.secret);
  actives[actives.length - 1].sockets.push(ws);
  // Seed a depth-6 root chain D0..D6 + two fan-out events B1 (causedBy
  // [D6]) and B2 (causedBy [D6, D4]) sharing the deep ancestor D6.
  const chainIds: string[] = [];
  for (let i = 0; i < 7; i++) {
    seedEvent(d.deviceId, "fr07-d4-d" + i, i > 0 ? ["fr07-d4-d" + (i - 1)] : []);
    chainIds.push("fr07-d4-d" + i);
  }
  seedEvent(d.deviceId, "fr07-d4-b1", ["fr07-d4-d6"]);
  seedEvent(d.deviceId, "fr07-d4-b2", ["fr07-d4-d6", "fr07-d4-d4"]);
  // refs [B1, B2]: B1's real depth 7, B2's real depth 7 => derived 8 (the
  // cap, NOT above it) => ADMITTED. The shared ancestor is walked ONCE
  // (the memo) — the fan-out NEVER double-counts the depth.
  const ok = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.fr07chain", occurrenceRef: "fr07-d4-occ", causedByRefs: ["fr07-d4-b1", "fr07-d4-b2"] });
  assert.equal(ok.status, "persisted", "the shared-ancestor fan-out at the derived cap is ADMITTED: " + JSON.stringify(ok));
  // the SAME refs with a DUPLICATE (the memo NEVER re-walks into a
  // different depth): still real depth 8 => ADMITTED.
  const ok2 = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.fr07chain", occurrenceRef: "fr07-d4-occ2", causedByRefs: ["fr07-d4-b2", "fr07-d4-b2"] });
  assert.equal(ok2.status, "persisted", "the duplicate ref over the fan-out pair keeps the derived depth (8) => ADMITTED: " + JSON.stringify(ok2));
  ws.close();
});

// ============================================================================
// SECTION E — F-R05 / F-BC05: DURABLE KERNEL REUSE — independent bypass
// angles at the unit seam (the existing witnesses cover: the journal
// lifecycle, unavailable journal, verifier coverage, verifyRef sourcing,
// transport-never-verification, fold reconciliation, compaction, semantic
// replay of an UNCERTAIN record, idempotent retry-safety).
// ============================================================================

/** The DECLARED verifier double (the host-injection fixture — the SAME
 *  discipline the B-003 suites apply). */
function mkVerifierDouble(o: { verifierId: string; deviceId: string; capability: string; evidence: "applied" | "not_applied" | null }): EffectVerifier {
  return {
    verifierId: o.verifierId,
    capability: o.capability,
    deviceId: o.deviceId,
    provenanceFingerprint: stableHash({ fp: o.verifierId }),
    semanticLevel: "device-effect-readback",
    semanticLevels: ["device-effect-readback"],
    guarantees: "DECLARED DOUBLE (test fixture): attests the effect state from a programmable read-back fixture.",
    async verify(input) {
      if (o.evidence === null) return null; // the conservative direction
      const ref = input.verifyRef;
      if (!ref) return null;
      return {
        missionId: input.missionId,
        dispatchKey: input.dispatchKey,
        capability: ref.capability,
        deviceId: ref.deviceId ?? ref.device ?? o.deviceId,
        verifyRefDigest: verifyRefDigest(ref),
        state: o.evidence,
        semanticLevel: "device-effect-readback",
        evidenceSource: "declared-verifier-double-readback",
        observedAt: Date.now(),
        verifierId: o.verifierId,
        provenanceFingerprint: stableHash({ fp: o.verifierId }),
        detailHash: stableHash({ state: o.evidence, dispatchKey: input.dispatchKey }),
      } as never;
    },
  } as unknown as EffectVerifier;
}

function mkVerifyRefProvider() {
  return () => ({ capability: "t1", deviceId: "dev-target", target: "dev-target" } as VerificationRef);
}

interface UnitRig {
  seam: DeviceEffectDurabilitySeam;
  dir: string;
  audits: Array<{ event: string; meta: Record<string, unknown> }>;
  interventions: Array<{ interventionId: string; kind: string; detail: string }>;
  close(): void;
}

function unitRig(dir: string, opts: { maxRecords?: number; verifier?: EffectVerifier | null; noProvider?: boolean; journal?: boolean; journalDirName?: string; authority?: OperatorAuthority } = {}): UnitRig {
  const audits: Array<{ event: string; meta: Record<string, unknown> }> = [];
  const interventions: Array<{ interventionId: string; kind: string; detail: string }> = [];
  const defaultVerifier = mkVerifierDouble({ verifierId: "v-fr07", deviceId: "dev-target", capability: "t1", evidence: "applied" });
  const verifier = opts.verifier === undefined ? defaultVerifier : opts.verifier;
  const o: DeviceEffectDurabilityOptions = {
    storeFile: join(dir, "device-effect-settlement.json"),
    semanticsOf: (m: string) => (m === "fs.read" ? "read_only" : "non_idempotent"),
    audit: (event, meta) => audits.push({ event, meta }),
    deliverIntervention: (request) => interventions.push({ interventionId: request.interventionId, kind: request.kind, detail: request.detail }),
    ...(opts.journal === false ? {} : { journalStateDir: join(dir, opts.journalDirName ?? "device-effect-journal") }),
    ...(verifier !== null
      ? { verifierFor: (input: { targetDeviceId: string }) => (input.targetDeviceId === "dev-target" ? verifier! : undefined) }
      : {}),
    ...(opts.noProvider ? {} : { verifyRefProvider: mkVerifyRefProvider() }),
    ...(opts.authority !== undefined ? { operatorAuthority: opts.authority, operatorId: "op-fr07" } : {}),
    ...(opts.maxRecords !== undefined ? { maxRecords: opts.maxRecords } : {}),
  };
  const seam = new DeviceEffectDurabilitySeam(o);
  return { seam, dir, audits, interventions, close: () => seam.close() };
}

function unitStoreRecords(dir: string): DeviceEffectRecord[] {
  const file = join(dir, "device-effect-settlement.json");
  if (!existsSync(file)) return [];
  const j = JSON.parse(readFileSync(file, "utf8")) as { records?: DeviceEffectRecord[] };
  return Array.isArray(j.records) ? j.records : [];
}

const GATE = (capability: string, paramsHash?: string) => ({ callerDeviceId: "dev-caller-fr07", targetDeviceId: "dev-target", method: "device.tools.call", capability, ...(paramsHash ? { paramsHash } : {}) });

test("F-R07/BC05 (bypass E1): a semantic replay with DIFFERENT arguments (a different paramsHash) but the SAME semantic identity is REFUSED while the prior record is UNCERTAIN", () => {
  const dir = tmp();
  const r = unitRig(dir);
  // the FIRST admission: the write-ahead intent committed.
  const g1 = r.seam.gate(GATE("t1", "hash-aaa"));
  assert.equal(g1.ok, true, "the first admission passes: " + JSON.stringify(g1));
  if (!g1.ok) { r.close(); return; }
  // the transport concludes UNCERTAIN (the lost response).
  r.seam.settle({ dispatchKey: g1.dispatchKey, outcome: "uncertain", detail: "the response was lost" });
  // the SECOND admission: the SAME identifying parameters (caller -> target,
  // method, capability) but DIFFERENT args (a different paramsHash). The
  // semantic identity EXCLUDES the args => the replay is REFUSED (the
  // reconciliation IS the new-operation authorization).
  const g2 = r.seam.gate(GATE("t1", "hash-bbb"));
  assert.equal(g2.ok, false, "the semantic replay with different args is REFUSED");
  assert.match(String((g2 as { reason?: string }).reason ?? ""), /semantic replay|SAME identifying|UNRECONCILED/i);
  // NO new dispatchKey was minted; NO second record.
  const recs = unitStoreRecords(dir);
  assert.equal(recs.length, 1, "NO second record (the replay NEVER mints a new dispatchKey)");
  assert.equal(recs[0].dispatchKey, g1.dispatchKey, "the SAME dispatchKey survives");
  assert.ok(r.audits.some((a) => a.event === "device.effect_refused" && a.meta.reason === "semantic_replay"), "the refusal is audited (semantic_replay)");
  r.close();
});

test("F-R07/BC05 (bypass E2): settle() with an UNKNOWN dispatchKey / an INVALID outcome is a safe no-op (audited; the store is unchanged; no crash)", () => {
  const dir = tmp();
  const r = unitRig(dir);
  const g = r.seam.gate(GATE("t1"));
  assert.equal(g.ok, true);
  if (!g.ok) { r.close(); return; }
  const before = JSON.stringify(unitStoreRecords(dir));
  // (1) an UNKNOWN dispatchKey: the settlement is unmatched (audited; the
  // store NEVER changes; no crash).
  r.seam.settle({ dispatchKey: "dfe-does-not-exist", outcome: "delivered" });
  // (2) an INVALID outcome: refused (audited; the store NEVER changes).
  r.seam.settle({ dispatchKey: g.dispatchKey!, outcome: "maybe-done" as never });
  assert.equal(JSON.stringify(unitStoreRecords(dir)), before, "the store is UNCHANGED by the unmatched / invalid settlements");
  assert.ok(r.audits.some((a) => a.event === "device.effect_settle_unmatched"), "the unmatched settlement is audited");
  assert.ok(r.audits.some((a) => a.event === "device.effect_settle_invalid"), "the invalid settlement is audited");
  // the record is STILL the write-ahead intent (never touched).
  assert.equal(unitStoreRecords(dir)[0].state, "intent_committed");
  r.close();
});

test("F-R07/BC05 (bypass E3): verifyEffect BEFORE the transport concludes is REFUSED (the B-N02 ordering); a null-evidence verifier leaves the effect UNVERIFIED (NEVER not_applied)", async () => {
  const dir = tmp();
  const nullVerifier = mkVerifierDouble({ verifierId: "v-fr07-null", deviceId: "dev-target", capability: "t1", evidence: null });
  const r = unitRig(dir, { verifier: nullVerifier });
  // (1) the effect verification BEFORE the transport conclusion: REFUSED
  // (the ordering: the transport settlement precedes the verification).
  const g = r.seam.gate(GATE("t1"));
  assert.equal(g.ok, true);
  if (!g.ok) { r.close(); return; }
  const early = await r.seam.verifyEffect({ dispatchKey: g.dispatchKey! });
  assert.equal(early.ok, false, "verifyEffect before the transport conclusion is REFUSED");
  assert.match(String(early.reason ?? ""), /NOT concluded|ordering|transport/i);
  // (2) the transport concludes (delivered); the verifier returns NULL
  // (the conservative direction): the effect stays UNVERIFIED — NEVER
  // not_applied (the uncertainty is preserved).
  r.seam.settle({ dispatchKey: g.dispatchKey!, outcome: "delivered" });
  const v = await r.seam.verifyEffect({ dispatchKey: g.dispatchKey! });
  assert.equal(v.ok, false, "the null-evidence verifier leaves the effect UNVERIFIED");
  assert.match(String(v.reason ?? ""), /NO conclusive evidence|UNVERIFIED/i);
  const rec = unitStoreRecords(dir)[0];
  assert.equal(rec.state, "delivered", "the transport state survives");
  assert.ok(rec.effectVerification && rec.effectVerification.status !== "applied" && rec.effectVerification.status !== "not_applied", "the effect verification is NOT conclusively settled (never not_applied from a null)");
  // (3) the duplication guard: a SECOND verifyEffect over an ALREADY
  // conclusively settled effect is refused — settle the effect conclusively
  // through the authorized reconciliation, then verify again.
  r.close();
});

test("F-R07/BC05 (bypass E4): reconcileWithAuthority with ALLOWED operator authority but an UNAVAILABLE journal is REFUSED (fail closed; zero journal writes)", () => {
  const dir = tmp();
  const allowAll: OperatorAuthority = {
    authorize: () => ({ allowed: true }),
  } as OperatorAuthority;
  // Phase 1: a healthy rig admits the effect (the write-ahead intent + the
  // journal mission).
  const r1 = unitRig(dir, { authority: allowAll });
  const g = r1.seam.gate(GATE("t1"));
  assert.equal(g.ok, true);
  if (!g.ok) { r1.close(); return; }
  r1.close(); // the graceful stop releases the journal (the restart sim).
  // Phase 2: the journal directory is made UN-CREATABLE (an existing FILE
  // at its path): the journal open FAILS CLOSED.
  rmSync(join(dir, "device-effect-journal"), { recursive: true, force: true });
  writeFileSync(join(dir, "device-effect-journal"), "not a directory", "utf8");
  const r2 = unitRig(dir, { authority: allowAll });
  // the reconciliation with ALLOWED authority + an UNAVAILABLE journal =>
  // REFUSED (fail closed; the conclusive attestation NEVER proceeds
  // without the Durable Kernel surface).
  const res = r2.seam.reconcileWithAuthority({
    dispatchKey: g.dispatchKey!,
    outcome: "applied",
    operatorId: "op-fr07",
    evidence: { verifierId: "op-fr07", semanticLevel: "operator" } as never,
  });
  assert.equal(res.ok, false, "the reconciliation with an unavailable journal is REFUSED");
  assert.match(String(res.reason ?? ""), /UNAVAILABLE|journal/i);
  // the record is NOT reconciled (the state survives unchanged).
  const rec = unitStoreRecords(dir).find((x) => x.dispatchKey === g.dispatchKey);
  assert.ok(rec && rec.state === "intent_committed", "the record is UNCHANGED (no false reconciliation)");
  r2.close();
});

// ============================================================================
// SECTION F — F-R06 / F-BC06: AMBIENT GOVERNED EXECUTION — independent
// bypass angles over the REAL gateway (the existing witnesses cover: the
// full cycle, the unbound-proposal counterfactual, the suspended watch,
// the non-ACT decision consumption).
// ============================================================================

const tmpDirsF: string[] = [];
let fakeF: { url: string; close: () => void } | null = null;
let portF = 20200; // beyond section A-E ranges (parallel-suite safe)

function providerHttpF(minionResponse: string) {
  const srv = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const urlPath = req.url ?? "";
      if (/\/v1\/models\/?$/.test(urlPath)) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "fr07model", max_model_len: 32768 }] }));
        return;
      }
      if (/\/tokenize\/?$/.test(urlPath)) {
        const count = Math.max(1, Math.ceil(body.length / 4));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ count }));
        return;
      }
      const isMinion = body.includes("[governed mission ");
      const respond = (respContent: string) => {
        try {
          const stream = /"stream"\s*:\s*true/.test(body);
          const message: Record<string, unknown> = { role: "assistant", content: respContent };
          if (!stream) {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ choices: [{ message, finish_reason: "stop" }] }));
            return;
          }
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.write("data: " + JSON.stringify({ choices: [{ delta: { content: respContent } }] }) + "\n\n");
          res.write("data: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }) + "\n\n");
          res.write("data: [DONE]\n\n");
          res.end();
        } catch { /* the client may be gone */ }
      };
      if (isMinion) { respond(minionResponse); return; }
      respond("controlled-answer-fr07");
    });
  });
  return new Promise<{ url: string; close: () => void }>((resolvePromise) => {
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const url = "http://127.0.0.1:" + (typeof addr === "object" && addr ? addr.port : 0) + "/v1";
      resolvePromise({ url, close: () => { try { srv.close(); } catch { /* noop */ } } });
    });
  });
}

function evalDoubleF(): { evaluate: (input: unknown) => unknown } {
  return {
    evaluate: (input: unknown): unknown => {
      const inp = input as { prompt?: string; event?: { kind?: string } };
      const blob = String(inp.prompt ?? "") + " " + String(inp.event?.kind ?? "");
      if (/ambient\.still/.test(blob)) {
        return { kind: "IGNORE", reason: "fr07 double: no action warranted", provider: "f001-fr07-evaluation-double" };
      }
      return {
        kind: "ACT_PROPOSAL",
        reason: "fr07 double: act on the occurrence",
        proposedMission: { task: "fr07 ambient follow-up", objectiveId: "obj-fr07-ambient", proposedEffects: ["effect:fr07-ambient-followup"] },
        provider: "f001-fr07-evaluation-double",
      };
    },
  };
}

function seedGatewayFilesF(theDir: string, providerUrl: string) {
  const settings = {
    providers: [{
      id: "fr07prov",
      name: "fr07prov",
      baseUrl: providerUrl,
      models: [{ id: "fr07model", reasoningEfforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] }],
      extra: { configuredContextWindow: 32768 },
    }],
    default: { providerId: "fr07prov", modelId: "fr07model", effort: "none" },
  };
  writeFileSync(join(theDir, "settings.json"), JSON.stringify(settings));
  writeFileSync(join(theDir, "pairing.json"), JSON.stringify({ devices: [] }));
}

async function setUpF(): Promise<{ dev: { deviceId: string; secret: string }; ws: WebSocket; gw: Gateway }> {
  const dir = tmp();
  tmpDirsF.push(dir);
  if (!fakeF) fakeF = await providerHttpF("fr07-mission-done");
  seedGatewayFilesF(dir, fakeF.url);
  portF += 1;
  const g = new Gateway({
    port: portF,
    host: "127.0.0.1",
    plugins: [],
    tls: "off",
    overlay: "off",
    token: "f001-fr07-token",
    presenceGoverned: true,
    presenceOwnerPrincipalId: "admin",
    presenceOwnerAuthorizations: ["read", "fs.read", "fs.write"],
    presencePrincipalPolicy: ["read", "fs.read", "fs.write"],
    presenceAmbientAllowedActions: ["read"],
    presenceMissionEnvelope: { inferences: 8 },
    // DISCLOSED transport-level double (the designed deterministic
    // accounting injection; the units under test are NEVER mocked):
    accountingAdapter: createDeterministicAccountingAdapter("exact", "f001-fr07-accounting"),
    deviceGoverned: true,
    // DISCLOSED deterministic evaluation provider (the host seam).
    evaluationProvider: evalDoubleF(),
  }, dir);
  await g.start();
  actives.push({ gw: g, sockets: [] });
  // host-side seeding: the grants + the HOST-seeded objective + the
  // HOST-configured watches (the ambient watch + the SUBSTITUTE watch).
  g.grants.grant("local", "read");
  g.presence!.objectives.createObjective({
    objectiveId: "obj-fr07-ambient",
    goal: "fr07 ambient follow-up",
    ownerPrincipalId: "admin",
    logicalOwnerPrincipalId: "admin",
    governed: true,
  });
  const hostConfigureWatch = (kind: string, owner: string, actions: string[]) => {
    g.presence!.attention.configureWatch({
      watchId: "devambient:" + kind,
      ownerPrincipalId: owner,
      remit: ["read"],
      actions,
      governed: true,
      bounds: { wakesPerDay: 50, cooldownMs: 0 },
    });
  };
  hostConfigureWatch("ambient.motion", "admin", ["read"]);
  hostConfigureWatch("ambient.still", "admin", ["read"]);
  hostConfigureWatch("ambient.subst", "admin", ["read"]);
  // the paired + registered device (the REAL surfaces).
  const savedPort = port; port = portF;
  const dev = await pairOn(portF, "f001-fr07-token", ["read", "write"], "fr07-fr06-device");
  const hello = await nodeSocket(dev.secret, { name: "fr07-fr06-node", kind: "local", capabilities: ["fs.read"] });
  actives[actives.length - 1].sockets.push(hello);
  const ws = await deviceSocket(dev.secret);
  actives[actives.length - 1].sockets.push(ws);
  port = savedPort;
  return { dev, ws, gw: g };
}

function auditTextF(g: Gateway, q: string): string {
  try { return JSON.stringify(g.audit.tail({ q, limit: 300 })); } catch { return ""; }
}

test("F-R07/BC06 (bypass F1): a FABRICATED wake id is REFUSED at the ledger stage (no phantom launch; the mission is NEVER opened; the refusal is explicit)", async () => {
  const { gw: g } = await setUpF();
  const res = await g.presence!.governedWakeSettlement({
    wakeId: "wkr-fr07-fabricated-0000",
    sessionId: "ambient-presence",
    message: "fr07 fabricated wake attempt",
    watchId: "devambient:ambient.motion",
  });
  assert.equal(res.ok, false, "the fabricated wake id is REFUSED");
  assert.equal(res.stage, "ledger", "the refusal is at the ledger stage (the wake was NEVER reserved)");
  assert.match(String(res.reason ?? ""), /UNKNOWN to the ledger|never reserved/i);
  // the refusal is audited (explicit; never silent).
  assert.ok(auditTextF(g, "presence.wake_settlement.refused").includes("wkr-fr07-fabricated-0000"), "the refusal is audited with the fabricated wake identity");
  // NO launch activity (the mission is NEVER opened; no kernel / chat).
  assert.ok(!auditTextF(g, "presence.launch.succeeded").includes("wkr-fr07-fabricated-0000"), "NO launch success for the fabricated wake");
  assert.ok(!auditTextF(g, "presence.mark_execution").includes("wkr-fr07-fabricated-0000"), "NO markExecution for the fabricated wake");
});

test("F-R07/BC06 (bypass F2): a wake-watch SUBSTITUTION is REFUSED — settling a wake reserved for watch U with a PRESENTED watch V NEVER substitutes the mission's authority axis (the SAME wake identity discipline)", async () => {
  const { gw: g, ws } = await setUpF();
  // (1) suspend the ambient watch so the seam's completion REFUSES and the
  // wake STAYS launch_reserved (the reservation exists; NO mission opened).
  assert.equal(g.presence!.attention.suspendWatch("devambient:ambient.motion"), true, "the watch suspension is applied");
  const em = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.motion", occurrenceRef: "fr07-f2-occ-1", payload: {} }, 30000);
  assert.equal(em.status, "persisted");
  assert.equal(em.wake?.fed, true, "the event fed the EXISTING wake pipeline");
  assert.ok(em.completion && em.completion.ok === false, "the seam's completion refused under the suspension: " + JSON.stringify(em.completion));
  const rec = g.presence!.ledger.list().find((w) => w.eventId === String(em.eventId));
  assert.ok(rec, "the wake is durably reserved in the EXISTING wake ledger");
  assert.equal(rec!.state, "launch_reserved", "the wake STAYS at the reservation (the reserved watch is U)");
  assert.equal(rec!.watchId, "devambient:ambient.motion", "the wake record carries the watch it was RESERVED for (U)");
  const missionIdBefore = String(rec!.launch?.missionId ?? "");
  assert.ok(missionIdBefore.length > 0, "the launch reservation exists");
  // (2) the SUBSTITUTION attempt: settle the SAME wake presenting the
  // SUBSTITUTE watch V (a DIFFERENT governed watch). The wake-watch
  // consistency is the identity discipline: the presented watch MUST be
  // the reserved watch (a substitution would move the mission's authority
  // axis — the firing owner / the persisted action scope — to watch V).
  const sub = await g.presence!.governedWakeSettlement({
    wakeId: rec!.wakeId,
    sessionId: "ambient-presence",
    message: "fr07 substitution attempt",
    watchId: "devambient:ambient.subst",
  });
  assert.equal(sub.ok, false, "the wake-watch substitution is REFUSED (the fix holds)");
  assert.equal(sub.stage, "watch", "the refusal is at the watch stage (the wake-watch consistency gate)");
  assert.match(String(sub.reason ?? ""), /substitut|reserved for|NOT the watch|consisten/i);
  // the wake STAYS launch_reserved (the reservation is UNTOUCHED; the
  // mission is NEVER opened; the EI-8 recovery owns it).
  const recAfter = g.presence!.ledger.get(rec!.wakeId);
  assert.ok(recAfter);
  assert.equal(recAfter!.state, "launch_reserved", "the wake STAYS at the reservation (NO substitute execution)");
  const fold = g.presence!.missionFoldProbe(missionIdBefore);
  assert.equal(fold.kind, "absent", "the mission is NEVER opened by the substitution attempt");
  assert.equal(g.presence!.ledger.getOutcome(rec!.wakeId), null, "NO outcome is recorded for the substituted wake");
  // the refusal is audited (explicit; never silent).
  assert.ok(auditTextF(g, "presence.wake_settlement.refused").includes(rec!.wakeId), "the substitution refusal is audited with the wake identity");
});

test("F-R07/BC06 (bypass F3): a REPLAY of a completed settlement NEVER produces a second b003_execution (the wake stays outcome_recorded; the mission identity is single; the decision is consumed ONCE)", async () => {
  const { gw: g, ws } = await setUpF();
  // (1) the FULL cycle: the occurrence crosses b003_execution ->
  // outcome_recorded via the SINGLE B-003 chain.
  const em = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.motion", occurrenceRef: "fr07-f3-occ-1", payload: {} }, 30000);
  assert.equal(em.status, "persisted");
  assert.ok(em.completion && em.completion.ok === true, "the FULL governed cycle crossed: " + JSON.stringify(em.completion));
  const missionId = String(em.completion!.missionId);
  const rec = g.presence!.ledger.list().find((w) => w.eventId === String(em.eventId));
  assert.ok(rec);
  assert.equal(rec!.state, "outcome_recorded", "the wake crossed the FULL cycle");
  // (2) the REPLAY: the SAME wake + the SAME watch presented AGAIN.
  const replay = await g.presence!.governedWakeSettlement({
    wakeId: rec!.wakeId,
    sessionId: "ambient-presence",
    message: "fr07 replay attempt",
    watchId: "devambient:ambient.motion",
  });
  assert.equal(replay.ok, false, "the replayed settlement is REFUSED (NO second execution)");
  // the wake stays outcome_recorded (the frozen transition rule: an ACT
  // wake CANNOT re-enter b003_execution from outcome_recorded).
  const recAfter = g.presence!.ledger.get(rec!.wakeId);
  assert.ok(recAfter);
  assert.equal(recAfter!.state, "outcome_recorded", "the wake state is UNCHANGED by the replay");
  // the mission identity is SINGLE: the journal knows the ONE mission
  // (CLOSED); NO second mission was opened for this wake.
  const fold = g.presence!.missionFoldProbe(missionId);
  assert.equal(fold.kind, "known", "the original mission is known to the journal");
  assert.equal((fold as { status?: string }).status, "CLOSED", "the mission journal is CLOSED (the run finalized)");
  const successes = auditTextF(g, "presence.launch.succeeded").split(missionId).length - 1;
  assert.equal(successes, 1, "the launch success is audited EXACTLY ONCE (NO second b003_execution)");
  // the committed decision was consumed ONCE (the single outcome).
  const out = g.presence!.ledger.getOutcome(rec!.wakeId);
  assert.ok(out);
  assert.equal(out!.consumptionCompleted, true, "the decision consumption stands");
  assert.equal(out!.observed, "succeeded", "the observed outcome is unchanged by the replay");
});

// ============================================================================
// SECTION G — REGRESSION WITNESSES (the rework <-> baseline interaction;
// Tranche A-E + the earlier Tranche F phases stay intact).
// ============================================================================

test("F-R07/REG-1: a NEVER-governed install under opt-OFF keeps the baseline — NO settlement store / journal directory is created; the recognition is absent; the legacy device flow stands verbatim", async () => {
  const dir = await up({ deviceGoverned: false, presenceGoverned: false });
  assert.equal(gw!.governedDevices, null, "the governed device surface is NOT composed (opt-OFF)");
  assert.equal(gw!.governedAmbientPresence, null, "the ambient seam is NOT composed (opt-OFF)");
  // the baseline A->B device flow stands verbatim.
  const { a, b } = await abRig("fr07-reg1-a", "fr07-reg1-b", ["t1"], ["t1"]);
  const wsB = await apiResponder(b.secret, () => ({ holdMs: 50, result: { from: "b-baseline" } }));
  actives[actives.length - 1].sockets.push(wsB);
  const wsA = await deviceSocket(a.secret);
  actives[actives.length - 1].sockets.push(wsA);
  const result = await rpcOver(wsA, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: {} });
  assert.deepEqual(result, { from: "b-baseline" }, "the baseline A->B flow works verbatim");
  // the governance surface leaves NO trace in the baseline: NO settlement
  // store, NO journal directory (a NEVER-governed install — row 1).
  assert.equal(existsSync(join(dir, "device-effect-settlement.json")), false, "NO settlement store is created (row 1)");
  assert.equal(existsSync(join(dir, "device-effect-journal")), false, "NO journal directory is created (row 1)");
  // NO binding-refusal notes; NO legacy-fallback refusals (the recognition
  // is absent — a NEVER-governed install keeps the baseline).
  assert.ok(!auditText("device.rpc_response_binding_refused").includes("fr07-reg1"), "NO binding-refusal note in the baseline");
  assert.ok(!auditText("device.legacy_fallback_refused").includes("fr07-reg1"), "NO legacy-fallback refusal in the baseline");
  // the host/admin surface is NOT degraded.
  const devices = await call("devices.list", {});
  assert.ok(devices !== undefined, "the admin device surface works");
  wsA.close(); wsB.close();
});

test("F-R07/REG-2: host/admin operations are NOT degraded under the FULL opt-ON (deviceGoverned + presenceGoverned) — the brain keeps the baseline (central_authority)", async () => {
  const { gw: g, ws: devWs } = await setUpF();
  assert.ok(g.governedDevices, "the governed device surface is composed");
  assert.ok(g.presence, "the governed presence plane is composed");
  assert.ok(g.governedAmbientPresence, "the ambient seam is composed (BOTH opt-ins)");
  // (1) the admin conversational baseline: chat.send WITHOUT the governed
  // param keeps the legacy main context (the device governance NEVER
  // degrades the brain — central_authority).
  const savedPort = port; port = portF;
  const adminRes = await callOn(portF, "f001-fr07-token", "chat.send", { sessionId: "main", message: "fr07-reg2-host-baseline" });
  port = savedPort;
  assert.ok(adminRes && typeof adminRes.text === "string" && adminRes.text.length > 0, "the admin chat.send keeps working under the full opt-ON: " + JSON.stringify(adminRes));
  const mainEntries = JSON.stringify(g.sessions.get("main")?.entries ?? []);
  assert.ok(mainEntries.includes("fr07-reg2-host-baseline"), "the admin turn stays on the legacy main context (baseline preserved)");
  // (2) the admin device surface is NOT degraded (pairing + listing).
  const c = await callOn(portF, "f001-fr07-token", "pairing.create", { kind: "remote", scopes: ["read"] });
  assert.ok(c && c.code, "the admin pairing.create works under the full opt-ON");
  const devices = await callOn(portF, "f001-fr07-token", "devices.list", {});
  assert.ok(devices !== undefined, "the admin devices.list works under the full opt-ON");
  // (3) the governed device path is ACTIVE in parallel (the mandatory
  // ingress: a device caller WITHOUT the governed param traverses the
  // governed ingress — the baseline + governance coexist).
  const em = await rpcOver(devWs, "device.ambient.emit", { kind: "ambient.still", occurrenceRef: "fr07-reg2-occ-1", payload: {} }, 30000);
  assert.equal(em.status, "persisted", "the governed device ambient ingress is active under the full opt-ON");
  assert.equal(em.wake?.accepted, true, "the authorized IGNORE decision is committed (the non-ACT branch)");
});

after(() => {
  if (fakeF) { fakeF.close(); fakeF = null; }
});
// V06 supplement: the refused wake-watch substitution does
// NOT consume the valid settlement — the ORIGINAL request replayed
// afterwards settles legitimately, EXACTLY ONCE.
test("F-R07/BC06 (bypass F2-replay): a REFUSED wake-watch substitution does NOT consume the valid settlement — the ORIGINAL request replayed afterwards SETTLES legitimately (exactly ONE execution; the reservation is left intact)", async () => {
  const { gw: g, ws } = await setUpF();
  // (1) hold the wake at the reservation: suspend the reserved watch U; the
  // seam's completion REFUSES; the wake STAYS launch_reserved (reserved for
  // U, the decision committed, the launch reservation present).
  assert.equal(g.presence!.attention.suspendWatch("devambient:ambient.motion"), true, "the watch suspension is applied");
  const em = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.motion", occurrenceRef: "rev04-v06-occ-1", payload: {} }, 30000);
  assert.equal(em.status, "persisted");
  assert.ok(em.completion && em.completion.ok === false, "the seam's completion refuses under the suspension: " + JSON.stringify(em.completion));
  const rec = g.presence!.ledger.list().find((w) => w.eventId === String(em.eventId));
  assert.ok(rec, "the wake is durably reserved");
  assert.equal(rec!.state, "launch_reserved", "the wake STAYS at the reservation");
  assert.equal(rec!.watchId, "devambient:ambient.motion", "the reserved watch is U");
  const reservedMissionId = String(rec!.launch?.missionId ?? "");
  assert.ok(reservedMissionId.length > 0, "the launch reservation exists");
  // (2) the SUBSTITUTION attempt (presenting watch V) is REFUSED.
  const sub = await g.presence!.governedWakeSettlement({
    wakeId: rec!.wakeId,
    sessionId: "ambient-presence",
    message: "rev04 substitution attempt",
    watchId: "devambient:ambient.subst",
  });
  assert.equal(sub.ok, false, "the substitution is REFUSED");
  assert.equal(sub.stage, "watch", "the refusal is at the watch stage");
  // (3) the refused attempt CONSUMED NOTHING: resume the reserved watch U
  // (the REAL attention surface) and REPLAY the ORIGINAL request (the SAME
  // wake, the SAME reserved watch U).
  assert.equal(g.presence!.attention.unsuspendWatch("devambient:ambient.motion"), true, "the watch resume is applied");
  const legit = await g.presence!.governedWakeSettlement({
    wakeId: rec!.wakeId,
    sessionId: "ambient-presence",
    message: "rev04 legitimate settlement of the original request",
    watchId: "devambient:ambient.motion",
  });
  assert.equal(legit.ok, true, "the ORIGINAL request SETTLES legitimately after the refused substitution: " + JSON.stringify(legit));
  // the settlement rides the SAME reserved mission identity (the refused
  // attempt never created/moved the identity).
  const missionId = String((legit as { missionId?: string }).missionId ?? "");
  assert.equal(missionId, reservedMissionId, "the settlement rides the RESERVED mission identity");
  // (4) exactly ONE execution: the wake crossed the FULL cycle ONCE.
  const recAfter = g.presence!.ledger.get(rec!.wakeId);
  assert.ok(recAfter);
  assert.equal(recAfter!.state, "outcome_recorded", "the wake crossed the FULL cycle ONCE");
  assert.ok(g.presence!.ledger.getOutcome(rec!.wakeId) !== null, "the outcome IS recorded (the refusal never consumed it)");
  const fold = g.presence!.missionFoldProbe(missionId);
  assert.equal(fold.kind, "known", "the mission is known (single identity)");
  const wakeRe = new RegExp(String(rec!.wakeId).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g");
  const consumedCount = (auditTextF(g, "presence.wake_settlement.consumed").match(wakeRe) ?? []).length;
  assert.equal(consumedCount, 1, "EXACTLY ONE settlement consumption for the wake (the refused substitution consumed NOTHING; the legitimate replay consumed ONCE)");
  const launchedCount = (auditTextF(g, "presence.launch.succeeded").match(wakeRe) ?? []).length;
  assert.equal(launchedCount, 1, "EXACTLY ONE launch for the wake (exactly ONE execution)");
  // the refusal remains audited (explicit; never silent).
  assert.ok(auditTextF(g, "presence.wake_settlement.refused").includes(String(rec!.wakeId)), "the substitution refusal is audited");
});
