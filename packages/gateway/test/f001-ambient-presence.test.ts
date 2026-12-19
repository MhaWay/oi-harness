// F-001 Tranche F — FASE 3: ambient device presence over the Presence Plane
// (GF-3 / F-03 / F-S03 / F-N02 / F-CE-03 / F-CE-04 / F-CE-05 / F-CE-06 /
// F-CE-15 / the F-INT-W1 steps 3-4).
//
// WITNESS DISCLOSURE: REAL primitives — the REAL Gateway (deviceGoverned +
// presenceGoverned opt-ins ON) over the REAL PairingStore + the REAL device
// registry + the REAL PresenceEventLog + the REAL PresenceWakeLedger + the
// REAL Control Decision Gate + REAL WebSockets (the real /api + /pair
// surfaces). DOUBLES (DISCLOSED): ONLY the cognitive-evaluation model
// provider (deterministic); NO platform-API doubles. Development-phase
// witness (real_platform_validation: NOT_PERFORMED).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import { Gateway } from "../src/gateway.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const tmps: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "oh-f001-ambient-")); tmps.push(d); return d; };
after(async () => { if (gw) { await gw.stop().catch(() => {}); gw = null; } for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

let gw: Gateway | null = null;
let port = 19990;
async function up(opts: {
  deviceGoverned?: boolean;
  presenceGoverned?: boolean;
  dir?: string;
  evaluationProvider?: { evaluate: (input: unknown) => unknown };
  presenceOwnerAuthorizations?: string[];
  presencePrincipalPolicy?: string[];
  presenceAmbientAllowedActions?: string[];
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
      ...(opts.presenceOwnerAuthorizations ? { presenceOwnerAuthorizations: opts.presenceOwnerAuthorizations } : {}),
      ...(opts.presencePrincipalPolicy ? { presencePrincipalPolicy: opts.presencePrincipalPolicy } : {}),
      ...(opts.presenceAmbientAllowedActions ? { presenceAmbientAllowedActions: opts.presenceAmbientAllowedActions } : {}),
    },
    dir,
  );
  await gw.start();
  return dir;
}

/** RPC as admin (token). */
function call(method: string, params: unknown): Promise<any> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?token=" + gw!.config.token);
    const id = "f001-amb-" + Math.random().toString(36).slice(2);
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
    const id = "f001-amb-" + Math.random().toString(36).slice(2);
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
  const res = await fetch("http://127.0.0.1:" + port + "/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: code.code, name: "f001-ambient" }) });
  const j = (await res.json()) as { ok: boolean; deviceId?: string; secret?: string; error?: string };
  assert.ok(j.ok, "pair redeem: " + JSON.stringify(j));
  return { deviceId: j.deviceId!, secret: j.secret! };
}

/** HOST-configured ambient watch on the EXISTING watch surface (the seam
 *  NEVER configures watches — only the host does). */
function hostConfigureWatch(kind: string, opts: { owner?: string; actions?: string[] } = {}): void {
  gw!.presence!.attention.configureWatch({
    watchId: "devambient:" + kind,
    ownerPrincipalId: opts.owner ?? "owner-p3",
    remit: ["read"],
    ...(opts.actions ? { actions: opts.actions } : {}),
    governed: true,
    bounds: { wakesPerDay: 50, cooldownMs: 0 },
  });
}

/** Deterministic evaluation-model double (DISCLOSED — the ONLY double). */
function evalDouble(kind: "ACT_PROPOSAL" | "IGNORE"): { evaluate: (input: unknown) => unknown } {
  return {
    evaluate: () => ({
      kind,
      reason: "deterministic evaluation double (DISCLOSED): the ambient occurrence reached the host-configured watch",
      ...(kind === "ACT_PROPOSAL" ? { proposedMission: { task: "ambient follow-up" } } : {}),
      provider: "double-evaluation",
    }),
  };
}

// ============================================================================
// F-CE-03 — origin forgery: the caller text is IGNORED; the origin is
// runtime-stamped from the authenticated pairing context.
// ============================================================================

test("F-CE-03: a device event forges its origin (principalId/deviceId/trust in caller text) — claims IGNORED, origin runtime-stamped (trust paired_device)", async () => {
  await up({ deviceGoverned: true, presenceGoverned: true, evaluationProvider: evalDouble("IGNORE") });
  const d = await pair(["write"]);
  const ws = await deviceSocket(d.secret);
  const res = await rpcOver(ws, "device.ambient.emit", {
    kind: "ambient.motion",
    occurrenceRef: "occ-forgery",
    // Caller identity claims — structurally IGNORED (F-CE-03 / EI-1):
    eventId: "evt-forged",
    dedupKey: "dedup-forged",
    trust: "authenticated",
    principalId: "admin",
    payload: {
      origin: { kind: "user", trust: "authenticated", principalId: "admin", deviceId: "other-device" },
      deviceId: "other-device",
    },
  });
  assert.equal(res.status, "persisted");
  const ev = gw!.presence!.eventLog.list().find((e) => e.kind === "ambient.motion");
  assert.ok(ev, "the ambient event must be durable in the EXISTING event log");
  assert.equal(ev.origin.kind, "device");
  assert.equal(ev.origin.trust, "paired_device");
  assert.equal(ev.origin.deviceId, d.deviceId);
  assert.equal(ev.origin.principalId, d.deviceId);
  assert.notEqual(ev.eventId, "evt-forged");
  assert.notEqual(ev.dedupKey, "dedup-forged");
  ws.close();
});

// ============================================================================
// F-CE-06 — a retransmitted device event (same dedupKey) is deduplicated:
// no second wake, no second mission.
// ============================================================================

test("F-CE-06: a retransmitted device event (same dedupKey) is deduplicated — no second wake, no second mission", async () => {
  await up({ deviceGoverned: true, presenceGoverned: true, evaluationProvider: evalDouble("IGNORE") });
  hostConfigureWatch("ambient.motion");
  const d = await pair(["write"]);
  const ws = await deviceSocket(d.secret);
  const r1 = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.motion", occurrenceRef: "occ-redeliver" });
  assert.equal(r1.status, "persisted");
  assert.equal(r1.wake.fed, true);
  const r2 = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.motion", occurrenceRef: "occ-redeliver" });
  assert.equal(r2.status, "deduplicated");
  assert.equal(r2.dedupKey, r1.dedupKey);
  assert.equal(r2.wake.fed, false);
  // EXACTLY ONE event + at most ONE wake for the occurrence
  const events = gw!.presence!.eventLog.list().filter((e) => e.kind === "ambient.motion");
  assert.equal(events.length, 1);
  const wakes = gw!.presence!.ledger.list().filter((w) => w.eventId === r1.eventId);
  assert.ok(wakes.length <= 1, "a redelivery NEVER creates a second wake");
  ws.close();
});

// ============================================================================
// F-S03 — two DISTINCT occurrences with IDENTICAL content are NEVER
// erroneously deduplicated; the emitter is NOT the watch owner.
// ============================================================================

test("F-S03: two distinct occurrences with identical content are NOT erroneously deduplicated; emitter is NOT watch owner", async () => {
  await up({ deviceGoverned: true, presenceGoverned: true, evaluationProvider: evalDouble("IGNORE") });
  hostConfigureWatch("ambient.motion", { owner: "owner-p3" });
  const d = await pair(["write"]);
  const ws = await deviceSocket(d.secret);
  const payload = { content: "identical", n: 7 };
  const r1 = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.motion", occurrenceRef: "occ-a", payload });
  const r2 = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.motion", occurrenceRef: "occ-b", payload });
  assert.equal(r1.status, "persisted");
  assert.equal(r2.status, "persisted");
  assert.notEqual(r1.dedupKey, r2.dedupKey, "distinct occurrences carry DISTINCT dedupKeys");
  assert.notEqual(r1.eventId, r2.eventId);
  const events = gw!.presence!.eventLog.list().filter((e) => e.kind === "ambient.motion");
  assert.equal(events.length, 2, "both occurrences are durable — NEVER erroneously deduplicated");
  // emitter is NOT watch owner: the host-configured watch keeps its owner
  // + remit UNCHANGED (the event triggers a host-configured evaluation but
  // can NEVER change the watch owner, extend its remit or acquire authority).
  const watch = gw!.presence!.attention.getWatch("devambient:ambient.motion");
  assert.ok(watch);
  assert.equal(watch.ownerPrincipalId, "owner-p3");
  assert.deepEqual([...watch.remit], ["read"]);
  ws.close();
});

// ============================================================================
// F-CE-15 — two devices emit events with the SAME event identifier:
// NO contamination (the identities are bound to the device identity).
// ============================================================================

test("F-CE-15: two devices emit events with the same event identifier — NO contamination", async () => {
  await up({ deviceGoverned: true, presenceGoverned: true, evaluationProvider: evalDouble("IGNORE") });
  const a = await pair(["write"]);
  const b = await pair(["write"]);
  const wsA = await deviceSocket(a.secret);
  const wsB = await deviceSocket(b.secret);
  const shared = { eventId: "evt-shared", dedupKey: "dedup-shared" }; // caller claims — IGNORED
  const rA = await rpcOver(wsA, "device.ambient.emit", { kind: "ambient.motion", occurrenceRef: "occ-1", ...shared });
  const rB = await rpcOver(wsB, "device.ambient.emit", { kind: "ambient.motion", occurrenceRef: "occ-1", ...shared });
  assert.equal(rA.status, "persisted");
  assert.equal(rB.status, "persisted");
  assert.notEqual(rA.dedupKey, rB.dedupKey, "the dedupKey is bound to the device identity — NO collision across devices");
  assert.notEqual(rA.eventId, rB.eventId);
  const events = gw!.presence!.eventLog.list().filter((e) => e.kind === "ambient.motion");
  assert.equal(events.length, 2);
  const origins = events.map((e) => e.origin.deviceId).sort();
  assert.deepEqual(origins, [a.deviceId, b.deviceId].sort(), "each event keeps its OWN device provenance");
  wsA.close();
  wsB.close();
});

// ============================================================================
// F-CE-05 — an over-depth device event chain is DROPPED fail-closed (never
// silently truncated); unverified / foreign-device causality refs are
// REFUSED (causality is runtime-derived through verifiable references).
// ============================================================================

test("F-CE-05: an over-depth device event chain is DROPPED fail-closed; unverified or foreign causality refs are REFUSED", async () => {
  await up({ deviceGoverned: true, presenceGoverned: true, evaluationProvider: evalDouble("IGNORE") });
  const d = await pair(["write"]);
  const ws = await deviceSocket(d.secret);
  // build a chain of 9 durable events of the SAME device
  const refs: string[] = [];
  for (let i = 0; i < 9; i++) {
    const r = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.chain", occurrenceRef: "occ-chain-" + i });
    assert.equal(r.status, "persisted");
    refs.push(r.eventId!);
  }
  const before = gw!.presence!.eventLog.list().filter((e) => e.kind === "ambient.chain").length;
  const over = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.chain", occurrenceRef: "occ-over", causedByRefs: refs });
  assert.equal(over.status, "dropped_over_depth");
  assert.match(over.reason ?? "", /cap|F-CE-05/i);
  const after = gw!.presence!.eventLog.list().filter((e) => e.kind === "ambient.chain").length;
  assert.equal(after, before, "the over-depth event is DROPPED — never ingested, never truncated");
  // an UNVERIFIED reference => REFUSED
  const unknown = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.chain", occurrenceRef: "occ-unknown", causedByRefs: ["evt-does-not-exist"] });
  assert.equal(unknown.status, "refused");
  assert.match(unknown.reason ?? "", /unverifiable/i);
  // a FOREIGN-device reference => REFUSED (an arbitrary device-declared
  // chain is NEVER honoured)
  const other = await pair(["write"]);
  const wsOther = await deviceSocket(other.secret);
  const otherR = await rpcOver(wsOther, "device.ambient.emit", { kind: "ambient.chain", occurrenceRef: "occ-other" });
  assert.equal(otherR.status, "persisted");
  const foreign = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.chain", occurrenceRef: "occ-foreign", causedByRefs: [otherR.eventId!] });
  assert.equal(foreign.status, "refused");
  assert.match(foreign.reason ?? "", /ANOTHER device/i);
  ws.close();
  wsOther.close();
});

// ============================================================================
// F-CE-04 — an ambient wake emits a PROPOSAL without an authorized decision:
// NO launch (only an authorized ACT reaches launch_reserved).
// ============================================================================

test("F-CE-04: an ambient wake emits a PROPOSAL without an authorized decision — NO launch (only an authorized ACT reaches launch_reserved)", async () => {
  // NO host-configured ambient action scope => the Control Decision Gate
  // has NO authority binding => REFUSE_ACT (fail closed).
  await up({ deviceGoverned: true, presenceGoverned: true, evaluationProvider: evalDouble("ACT_PROPOSAL") });
  hostConfigureWatch("ambient.motion");
  const d = await pair(["write"]);
  const ws = await deviceSocket(d.secret);
  const res = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.motion", occurrenceRef: "occ-gate" });
  assert.equal(res.status, "persisted");
  assert.equal(res.wake.fed, true);
  assert.equal(res.wake.accepted, false, "the gate REFUSES an unauthorized decision (no host-configured ceiling)");
  const rec = gw!.presence!.ledger.list().find((w) => w.eventId === res.eventId);
  assert.ok(rec, "the wake is durably RESERVED");
  assert.equal(rec.state, "evaluation_result", "the PROPOSAL is durable; an UNAUTHORIZED verdict is NEVER committed");
  assert.equal(rec.proposal?.kind, "ACT_PROPOSAL");
  assert.equal(rec.decision, undefined);
  assert.equal(rec.launch, undefined, "the proposal alone launches NOTHING — NO launch reserved");
  ws.close();
});

// ============================================================================
// F-INT-W1 (steps 3-4) — device joined -> ambient event lands in
// the event log (origin.kind "device", trust paired_device, runtime-stamped
// deviceId, dedupKey) -> redelivery deduplicated -> wake ledger: PROPOSAL ->
// AUTHORIZED decision -> authorized ACT reserves the launch.
// ============================================================================

test("F-INT-W1 (steps 3-4): the full ambient chain — event log provenance, dedup, PROPOSAL, AUTHORIZED decision, authorized ACT reserves the launch", async () => {
  await up({
    deviceGoverned: true,
    presenceGoverned: true,
    evaluationProvider: evalDouble("ACT_PROPOSAL"),
    presenceOwnerAuthorizations: ["read"],
    presencePrincipalPolicy: ["read"],
    presenceAmbientAllowedActions: ["read"],
  });
  gw!.grants.grant("local", "read");
  hostConfigureWatch("ambient.motion", { owner: "owner-p3", actions: ["read"] });
  const d = await pair(["write"]);
  const ws = await deviceSocket(d.secret);
  // step 3: the ambient event lands in the EXISTING event log
  const res = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.motion", occurrenceRef: "occ-w1", payload: { motion: "corridor" } });
  assert.equal(res.status, "persisted");
  const ev = gw!.presence!.eventLog.list().find((e) => e.eventId === res.eventId);
  assert.ok(ev);
  assert.equal(ev.schemaVersion, "presence-event-v1");
  assert.equal(ev.origin.kind, "device");
  assert.equal(ev.origin.trust, "paired_device");
  assert.equal(ev.origin.deviceId, d.deviceId);
  assert.equal(ev.governed, true);
  assert.match(ev.dedupKey, /^dea-/);
  // step 3b: a retransmission is deduplicated
  const redel = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.motion", occurrenceRef: "occ-w1", payload: { motion: "corridor" } });
  assert.equal(redel.status, "deduplicated");
  // step 4: the wake ledger chain — PROPOSAL -> AUTHORIZED decision ->
  // ONLY the authorized ACT reserves the launch.
  assert.equal(res.wake.fed, true);
  assert.equal(res.wake.accepted, true);
  assert.equal(res.wake.proposalKind, "ACT_PROPOSAL");
  const rec = gw!.presence!.ledger.list().find((w) => w.eventId === res.eventId);
  assert.ok(rec);
  assert.equal(rec.proposal?.kind, "ACT_PROPOSAL");
  assert.equal(rec.decision?.kind, "ACT");
  assert.equal(rec.decision?.authorized, true);
  assert.equal(rec.state, "launch_reserved", "ONLY the authorized ACT reaches launch_reserved");
  assert.ok(rec.launch?.missionId);
  // the emitter acquired NO authority: the watch owner + remit are
  // UNCHANGED (host-configured; emitter is NOT watch owner).
  const watch = gw!.presence!.attention.getWatch("devambient:ambient.motion");
  assert.equal(watch?.ownerPrincipalId, "owner-p3");
  ws.close();
});

// ============================================================================
// Node state — device samples ride the EXISTING NodeStateSample vocabulary;
// an unmappable dimension is REFUSED (F-03).
// ============================================================================

test("node state samples ride the EXISTING NodeStateSample vocabulary; an unmappable dimension is REFUSED", async () => {
  await up({ deviceGoverned: true, presenceGoverned: true, evaluationProvider: evalDouble("IGNORE") });
  const d = await pair(["write"]);
  const ws = await deviceSocket(d.secret);
  const res = await rpcOver(ws, "device.ambient.emit", {
    kind: "ambient.state",
    occurrenceRef: "occ-state",
    nodeStateSamples: [
      { dimension: "availability", value: 1 },
      { dimension: "capacity", value: 0.42, detail: "battery 42%" },
    ],
  });
  assert.equal(res.status, "persisted");
  const ev = gw!.presence!.eventLog.list().find((e) => e.eventId === res.eventId);
  assert.ok(ev);
  const samples = (ev.payload.nodeStateSamples ?? []) as Array<Record<string, unknown>>;
  assert.equal(samples.length, 2);
  assert.equal(samples[0].schemaVersion, "node-state-v1");
  assert.equal(samples[0].dimension, "availability");
  assert.equal(samples[1].dimension, "capacity");
  assert.equal(samples[1].detail, "battery 42%");
  assert.ok(typeof samples[0].sampledAt === "number", "sampledAt is runtime-stamped");
  // the EXISTING bounded node-state surface received the samples
  const dims = gw!.presence!.attention.listNodeStateSamples().map((s) => s.dimension);
  assert.ok(dims.includes("availability"));
  // an UNMAPPABLE dimension => REFUSED (F-03)
  const bad = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.state", occurrenceRef: "occ-state-bad", nodeStateSamples: [{ dimension: "temperature", value: 1 }] });
  assert.equal(bad.status, "refused");
  assert.match(bad.reason ?? "", /UNMAPPABLE/i);
  ws.close();
});

// ============================================================================
// F-N02 (structural) — the seam starts NO listener/timer/resident loop:
// request-driven ONLY (code-level scan of the seam source).
// ============================================================================

test("F-N02 (structural): the seam source contains NO timer/listener/resident-loop construct — request-driven ONLY", () => {
  const raw = readFileSync(join(HERE, "..", "src", "ordis-ambient-presence.ts"), "utf8");
  // strip comments: the structural check applies to CODE ONLY
  const code = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  for (const forbidden of ["setInterval(", "setTimeout(", "requestAnimationFrame(", "new WebSocket(", ".on(", "addEventListener(", "process.on(", "while (true)", "while(true)"]) {
    assert.ok(!code.includes(forbidden), "the seam CODE must NOT contain " + forbidden + " (F-N02: no resident loop)");
  }
});

// ============================================================================
// Opt-OFF bit-identity — deviceGoverned OFF => the seam is NEVER composed;
// deviceGoverned ON WITHOUT the presence plane => the seam is NEVER
// composed (a standalone event log would be a SECOND presence plane —
// FORBIDDEN; fail closed).
// ============================================================================

test("opt-OFF bit-identity: the ambient seam is NEVER composed without BOTH opt-ins; the ambient ingress REFUSES explicitly", async () => {
  // deviceGoverned OFF (+ presence plane ON): the baseline presence channel
  // stays untouched — the ambient method REFUSES explicitly.
  await up({ deviceGoverned: false, presenceGoverned: true, evaluationProvider: evalDouble("IGNORE") });
  assert.equal(gw!.governedAmbientPresence, null, "the seam is NEVER composed without the deviceGoverned opt-in");
  const d = await pair(["write"]);
  const ws = await deviceSocket(d.secret);
  await assert.rejects(
    rpcOver(ws, "device.ambient.emit", { kind: "ambient.motion", occurrenceRef: "occ-off" }),
    /deviceGoverned opt-in/,
    "the ambient ingress REFUSES explicitly (fail closed — no silent baseline mutation)",
  );
  assert.equal(gw!.presence!.eventLog.list().filter((e) => e.kind === "ambient.motion").length, 0, "the presence channel baseline stays untouched");
  ws.close();
  // deviceGoverned ON WITHOUT the governed presence plane => fail closed
  // (NO second event bus).
  await up({ deviceGoverned: true, presenceGoverned: false });
  assert.equal(gw!.governedAmbientPresence, null, "the seam is NEVER composed without the presence plane");
  const d2 = await pair(["write"]);
  const ws2 = await deviceSocket(d2.secret);
  await assert.rejects(
    rpcOver(ws2, "device.ambient.emit", { kind: "ambient.motion", occurrenceRef: "occ-off2" }),
    /presence plane/,
  );
  ws2.close();
});

// ============================================================================
// The ambient ingress is a DEVICE ingress ONLY: a host/admin caller carries
// NO ambient device identity => REFUSED.
// ============================================================================

test("a host/admin caller has NO ambient device identity — the ambient ingress is a DEVICE ingress ONLY", async () => {
  await up({ deviceGoverned: true, presenceGoverned: true, evaluationProvider: evalDouble("IGNORE") });
  await assert.rejects(
    call("device.ambient.emit", { kind: "ambient.motion", occurrenceRef: "occ-admin" }),
    /DEVICE ingress/,
  );
});

// ============================================================================
// F-CE-02 at the ambient edge — a revoked device is REFUSED at use time
// (even over its still-open connection with a previously valid secret).
// ============================================================================

test("a revoked device is REFUSED at the ambient edge (use-time admission; the open connection does NOT survive revocation)", async () => {
  await up({ deviceGoverned: true, presenceGoverned: true, evaluationProvider: evalDouble("IGNORE") });
  const d = await pair(["write"]);
  const ws = await deviceSocket(d.secret);
  const ok = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.motion", occurrenceRef: "occ-pre" });
  assert.equal(ok.status, "persisted");
  await call("pairing.revoke", { id: d.deviceId });
  await assert.rejects(
    rpcOver(ws, "device.ambient.emit", { kind: "ambient.motion", occurrenceRef: "occ-post" }),
    /REVOKED/,
  );
  ws.close();
});