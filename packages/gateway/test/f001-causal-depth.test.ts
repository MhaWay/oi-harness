// F-001 Tranche F — F-R04 (F-BC04 / F-S03 / F-CE-05): AUTHENTICATED_CAUSAL_DEPTH.
//
// COUNTEREXAMPLE WITNESSES: the causal depth of a device ambient event is
// DERIVED by a TRANSITIVE chain walk through the EXISTING PresenceEventLog
// — NEVER counted from the presented refs and NEVER assumed from a single
// direct ref. The runtime counterexample (a depth-10 chain ADMITTED; an
// 11-event real chain ALL accepted by the count-based check) is now
// REFUSED: real depth > 8 is DROPPED fail-closed; refs that do not resolve
// to a real persisted event are REFUSED; causal CYCLES are REFUSED; refs
// INCOMPATIBLE with the authenticated provenance are REFUSED; a chain
// WITHIN the frozen cap with verified refs is ADMITTED.
//
// WITNESS DISCLOSURE: REAL primitives — the REAL Gateway (deviceGoverned +
// presenceGoverned opt-ins ON) over the REAL PairingStore + the REAL device
// registry + the REAL PresenceEventLog + the REAL ambient seam + REAL
// WebSockets. DISCLOSED DOUBLING: NONE of the platform APIs are doubled;
// the ONLY extra act is SEEDING the REAL PresenceEventLog through its
// append surface (the frozen normalizer does not verify ref existence /
// provenance / acyclicity — the durable log CAN hold such events; the
// seam walk must refuse them: missing ancestor / cycle / foreign
// ancestor). Development-phase witness (real_platform_validation:
// NOT_PERFORMED).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { Gateway } from "../src/gateway.ts";

const tmps: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "oh-f001-cdepth-")); tmps.push(d); return d; };
after(async () => { if (gw) { await gw.stop().catch(() => {}); gw = null; } for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

let gw: Gateway | null = null;
let port = 19640; // below the f001 ranges (parallel-suite safe)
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
  return dir;
}

/** Deterministic evaluation-model double (DISCLOSED — the ONLY double). */
function evalDouble(kind: "ACT_PROPOSAL" | "IGNORE"): { evaluate: (input: unknown) => unknown } {
  return {
    evaluate: () => ({
      kind,
      reason: "deterministic evaluation double (DISCLOSED)",
      ...(kind === "ACT_PROPOSAL" ? { proposedMission: { task: "ambient follow-up" } } : {}),
      provider: "double-evaluation",
    }),
  };
}

/** RPC as admin (token). */
function call(method: string, params: unknown): Promise<any> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?token=" + gw!.config.token);
    const id = "f001-cdepth-" + Math.random().toString(36).slice(2);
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

/** Send one RPC over an OPEN socket; resolve with the result, reject with
 *  the error the gateway sent. */
function rpcOver(ws: WebSocket, method: string, params: unknown): Promise<any> {
  return new Promise((resolvePromise, rejectPromise) => {
    const id = "f001-cdepth-" + Math.random().toString(36).slice(2);
    const timer = setTimeout(() => { try { ws.close(); } catch { /* noop */ } rejectPromise(new Error("rpc timeout " + method)); }, 15000);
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
  const res = await fetch("http://127.0.0.1:" + port + "/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: code.code, name: "f001-cdepth" }) });
  const j = (await res.json()) as { ok: boolean; deviceId?: string; secret?: string; error?: string };
  assert.ok(j.ok, "pair redeem: " + JSON.stringify(j));
  return { deviceId: j.deviceId!, secret: j.secret! };
}

/** Build a REAL single-hop chain of the device: n events e0..e(n-1), each
 *  causedBy the previous one => the LAST event has REAL depth n-1 (the
 *  depth is derived by the seam's transitive walk, hop by hop). Returns
 *  the eventIds in chain order; asserts every event is ADMITTED. */
async function buildChain(ws: WebSocket, n: number, occPrefix: string): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = await rpcOver(ws, "device.ambient.emit", {
      kind: "ambient.depthchain",
      occurrenceRef: occPrefix + "-" + i,
      ...(ids.length > 0 ? { causedByRefs: [ids[ids.length - 1]] } : {}),
    });
    assert.equal(r.status, "persisted", "chain event " + i + " must be ADMITTED (real depth " + i + " <= cap): " + JSON.stringify(r));
    ids.push(r.eventId!);
  }
  return ids;
}

// ============================================================================
// F-BC04 (a) — the runtime counterexample: an 11-event REAL chain. The
// count-based check admitted ALL of it (each emission presented a SINGLE
// ref — 1 <= 8). The fix DERIVES the real depth by walking the chain:
// real depth > 8 is DROPPED fail-closed, so the 11-event chain NEVER
// materializes — the log stops at real depth 8 (the frozen cap).
// ============================================================================

test("F-BC04 (a): an 11-event REAL chain — real depth > 8 is DROPPED fail-closed (the count-based admission is DEAD; never silently truncated)", async () => {
  await up({ deviceGoverned: true, presenceGoverned: true, evaluationProvider: evalDouble("IGNORE") });
  const d = await pair(["write"]);
  const ws = await deviceSocket(d.secret);
  // Attempt a REAL chain of 11 events (e0..e10) through the gateway —
  // the runtime counterexample the count-based check let through.
  const statuses: string[] = [];
  let lastEventId: string | undefined;
  for (let i = 0; i < 11; i++) {
    const r = await rpcOver(ws, "device.ambient.emit", {
      kind: "ambient.depthchain",
      occurrenceRef: "occ-depth-" + i,
      ...(lastEventId ? { causedByRefs: [lastEventId] } : {}),
    });
    statuses.push(r.status);
    if (r.status !== "persisted") break;
    lastEventId = r.eventId;
  }
  // e0..e8 = real depth 0..8 => 9 events ADMITTED (the cap is 8: depth 8
  // is WITHIN it); the 10th attempt (real depth 9) is DROPPED.
  assert.deepEqual(statuses.slice(0, 9), Array(9).fill("persisted"), "the first 9 events (real depth 0..8) are ADMITTED");
  assert.equal(statuses[9], "dropped_over_depth", "the emission at REAL depth 9 is DROPPED fail-closed");
  const events = gw!.presence!.eventLog.list().filter((e) => e.kind === "ambient.depthchain");
  assert.equal(events.length, 9, "the 11-event real chain NEVER materializes — the log stops at real depth 8 (the frozen cap)");
  for (const ev of events) {
    assert.equal(ev.origin.deviceId, d.deviceId);
    assert.equal(ev.origin.trust, "paired_device");
  }
  // The drop is AUDITED with the DERIVED depth (9 — NOT the presented
  // ref count, which is 1).
  const audited = gw!.audit.tail({ q: "device.ambient.dropped_over_depth" }).filter((e) => e.meta && (e.meta as Record<string, unknown>).depth === 9);
  assert.ok(audited.length >= 1, "the drop is audited with the derived real depth 9");
  ws.close();
});

// ============================================================================
// F-BC04 (d) — a SINGLE direct ref does NOT prove depth 1: the depth is
// DERIVED from the walked chain. One ref to a real-depth-8 event => real
// depth 9 => DROPPED (the count-based check would ADMIT it: 1 <= 8).
// Control: the SAME single-ref shape onto a real-depth-7 event => real
// depth 8 (the cap, NOT above it) => ADMITTED — the boundary is the
// DERIVED depth, never the ref count.
// ============================================================================

test("F-BC04 (d): a SINGLE direct ref NEVER proves depth 1 — the depth is derived from the walked chain (one ref to real depth 8 => 9 => DROPPED; one ref to real depth 7 => 8 => ADMITTED)", async () => {
  await up({ deviceGoverned: true, presenceGoverned: true, evaluationProvider: evalDouble("IGNORE") });
  const d = await pair(["write"]);
  const ws = await deviceSocket(d.secret);
  // A chain of real depth 8: e0..e8 (9 events, each presented a SINGLE ref).
  const ids = await buildChain(ws, 9, "occ-single");
  // ONE presented ref (count 1 <= 8) to the real-depth-8 event => the
  // derived REAL depth is 9 > 8 => DROPPED fail-closed.
  const before = gw!.presence!.eventLog.list().filter((e) => e.kind === "ambient.depthchain").length;
  const over = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.depthchain", occurrenceRef: "occ-single-over", causedByRefs: [ids[8]] });
  assert.equal(over.status, "dropped_over_depth");
  assert.match(over.reason ?? "", /real causality depth 9/);
  const after = gw!.presence!.eventLog.list().filter((e) => e.kind === "ambient.depthchain").length;
  assert.equal(after, before, "the over-depth event is DROPPED — never ingested, never truncated");
  // CONTROL: the SAME single-ref shape onto the real-depth-7 event =>
  // derived real depth 8 == the cap (NOT above it) => ADMITTED.
  const atCap = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.depthchain", occurrenceRef: "occ-single-atcap", causedByRefs: [ids[7]] });
  assert.equal(atCap.status, "persisted", "one ref to real depth 7 derives real depth 8 (the cap) — ADMITTED");
  const atCapEvent = gw!.presence!.eventLog.list().find((e) => e.eventId === atCap.eventId);
  assert.ok(atCapEvent);
  assert.deepEqual([...atCapEvent.causedBy], [ids[7]], "the admitted event carries the runtime-verified chain");
  ws.close();
});

// ============================================================================
// F-BC04 (b) — an UNVERIFIABLE ref is REFUSED: a ref that does NOT
// resolve to a real persisted event in the PresenceEventLog — directly
// OR as an ancestor reached by the transitive walk (a seeded log event
// whose ancestor is absent: the frozen normalizer does not verify ref
// existence, so the durable log CAN hold such an event).
// ============================================================================

test("F-BC04 (b): an UNVERIFIABLE ref is REFUSED — a ref absent from the EXISTING event log (directly or as an ancestor of the walked chain)", async () => {
  await up({ deviceGoverned: true, presenceGoverned: true, evaluationProvider: evalDouble("IGNORE") });
  const d = await pair(["write"]);
  const ws = await deviceSocket(d.secret);
  // A DIRECT ref absent from the EXISTING event log => REFUSED.
  const unknown = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.depthchain", occurrenceRef: "occ-unknown", causedByRefs: ["evt-not-in-the-log"] });
  assert.equal(unknown.status, "refused");
  assert.match(unknown.reason ?? "", /unverifiable/i);
  // A ref that RESOLVES but whose ANCESTOR is missing (seeded through the
  // REAL log surface — the frozen normalizer does not verify ref
  // existence) => the walk reaches the missing ancestor => REFUSED.
  const seeded = gw!.presence!.eventLog.appendChecked({
    kind: "ambient.depthchain",
    source: { kind: "device", authDeviceId: d.deviceId, authPrincipalId: d.deviceId },
    eventId: "evt-seeded-missing-ancestor",
    dedupKey: "dedup-seeded-missing-ancestor",
    coalescenceKey: "coal-seeded-missing-ancestor",
    causedBy: ["evt-ancestor-absent"],
  });
  assert.equal(seeded.duplicate, false);
  const viaSeeded = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.depthchain", occurrenceRef: "occ-via-seeded", causedByRefs: ["evt-seeded-missing-ancestor"] });
  assert.equal(viaSeeded.status, "refused");
  assert.match(viaSeeded.reason ?? "", /unverifiable/i);
  // Nothing was ingested for either attempt.
  assert.equal(gw!.presence!.eventLog.list().filter((e) => e.kind === "ambient.depthchain" && e.origin.deviceId === d.deviceId && !e.eventId.startsWith("evt-seeded-")).length, 0);
  ws.close();
});

// ============================================================================
// F-BC04 (c) — a causal CYCLE is REFUSED: the transitive walk never
// assumes an acyclic ancestry (a two-node cycle and a self-cycle, both
// seeded through the REAL log surface).
// ============================================================================

test("F-BC04 (c): a causal CYCLE is REFUSED — the walk never assumes an acyclic ancestry (two-node and self cycles)", async () => {
  await up({ deviceGoverned: true, presenceGoverned: true, evaluationProvider: evalDouble("IGNORE") });
  const d = await pair(["write"]);
  const ws = await deviceSocket(d.secret);
  const seed = (eventId: string, causedBy: readonly string[]) => {
    const res = gw!.presence!.eventLog.appendChecked({
      kind: "ambient.depthchain",
      source: { kind: "device", authDeviceId: d.deviceId, authPrincipalId: d.deviceId },
      eventId,
      dedupKey: "dedup-" + eventId,
      coalescenceKey: "coal-" + eventId,
      causedBy,
    });
    assert.equal(res.duplicate, false);
  };
  // Seed a REAL two-node cycle into the EXISTING log: CA causedBy [CB],
  // CB causedBy [CA] (the frozen normalizer does not verify acyclicity).
  seed("evt-cycle-a", ["evt-cycle-b"]);
  seed("evt-cycle-b", ["evt-cycle-a"]);
  const cyc = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.depthchain", occurrenceRef: "occ-cycle", causedByRefs: ["evt-cycle-a"] });
  assert.equal(cyc.status, "refused");
  assert.match(cyc.reason ?? "", /cycle/i);
  // A SELF-cycle is refused too.
  seed("evt-self-cycle", ["evt-self-cycle"]);
  const selfCyc = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.depthchain", occurrenceRef: "occ-self-cycle", causedByRefs: ["evt-self-cycle"] });
  assert.equal(selfCyc.status, "refused");
  assert.match(selfCyc.reason ?? "", /cycle/i);
  ws.close();
});

// ============================================================================
// F-BC04 — provenance-INCOMPATIBLE refs are REFUSED: every hop of the
// walked chain must belong to the emitting device's OWN chain. A seeded
// log event of the device whose causedBy reaches ANOTHER device's event
// => REFUSED (the count-based check honoured it when the direct ref
// resolved — the walk re-verifies EVERY hop).
// ============================================================================

test("F-BC04: a ref whose chain reaches ANOTHER device's event is REFUSED — provenance-INCOMPATIBLE (every walked hop must belong to the emitting device's OWN chain)", async () => {
  await up({ deviceGoverned: true, presenceGoverned: true, evaluationProvider: evalDouble("IGNORE") });
  const d = await pair(["write"]);
  const other = await pair(["write"]);
  const ws = await deviceSocket(d.secret);
  // Seed through the REAL log surface: an event of device B, then an
  // event of device A whose causedBy reaches B's event (the frozen
  // normalizer does not verify ref provenance).
  const foreignB = gw!.presence!.eventLog.appendChecked({
    kind: "ambient.depthchain",
    source: { kind: "device", authDeviceId: other.deviceId, authPrincipalId: other.deviceId },
    eventId: "evt-foreign-b",
    dedupKey: "dedup-foreign-b",
    coalescenceKey: "coal-foreign-b",
  });
  assert.equal(foreignB.duplicate, false);
  const own = gw!.presence!.eventLog.appendChecked({
    kind: "ambient.depthchain",
    source: { kind: "device", authDeviceId: d.deviceId, authPrincipalId: d.deviceId },
    eventId: "evt-own-reaching-b",
    dedupKey: "dedup-own-reaching-b",
    coalescenceKey: "coal-own-reaching-b",
    causedBy: ["evt-foreign-b"],
  });
  assert.equal(own.duplicate, false);
  // Device A emits with a ref to its OWN seeded event — but the walk
  // reaches B's event => provenance-INCOMPATIBLE => REFUSED.
  const res = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.depthchain", occurrenceRef: "occ-provenance", causedByRefs: ["evt-own-reaching-b"] });
  assert.equal(res.status, "refused");
  assert.match(res.reason ?? "", /ANOTHER device/i);
  ws.close();
});

// ============================================================================
// F-BC04 (e) — a chain WITHIN the frozen cap with verified refs is
// ADMITTED: real depth 8 (the cap — NOT above it) is admitted; a fan-out
// emission derives the depth from the DEEPEST walked branch (the ref
// count is never the depth).
// ============================================================================

test("F-BC04 (e): a chain WITHIN the frozen cap with verified refs is ADMITTED — real depth 8 admitted; fan-out depth derived from the deepest walked branch", async () => {
  await up({ deviceGoverned: true, presenceGoverned: true, evaluationProvider: evalDouble("IGNORE") });
  const d = await pair(["write"]);
  const ws = await deviceSocket(d.secret);
  // A chain of real depth 7: e0..e7 (8 events).
  const ids = await buildChain(ws, 8, "occ-within");
  // ONE ref to the real-depth-7 event => derived real depth 8 == the cap
  // (NOT above it) => ADMITTED.
  const atCap = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.depthchain", occurrenceRef: "occ-within-cap", causedByRefs: [ids[7]] });
  assert.equal(atCap.status, "persisted");
  // FAN-OUT: refs [e0 (real depth 0), e7 (real depth 7)] => the derived
  // real depth is 1 + max(0, 7) = 8 (the DEEPEST walked branch — NOT the
  // ref count 2, NOT an assumed 1) => ADMITTED.
  const fan = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.depthchain", occurrenceRef: "occ-within-fan", causedByRefs: [ids[0], ids[7]] });
  assert.equal(fan.status, "persisted");
  const fanEvent = gw!.presence!.eventLog.list().find((e) => e.eventId === fan.eventId);
  assert.ok(fanEvent);
  assert.deepEqual([...fanEvent.causedBy], [ids[0], ids[7]]);
  assert.equal(fanEvent.origin.deviceId, d.deviceId);
  assert.equal(fanEvent.governed, true);
  // The whole verified chain materialized: 8 chain events + the 2
  // admitted emissions.
  assert.equal(gw!.presence!.eventLog.list().filter((e) => e.kind === "ambient.depthchain").length, 10);
  ws.close();
});
