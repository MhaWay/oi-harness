// F-001 Tranche F — FASE 5: effect durability + recovery + non-downgrade
// (F-S05 / F-CE-10 / F-CE-11 / F-CE-18).
//
// WITNESS DISCLOSURE: REAL primitives — the REAL Gateway (deviceGoverned
// opt-in ON over the SAME dataDir across the ON/OFF phases), REAL
// PairingStore, REAL GrantsStore, REAL device registry, REAL ToolBroker,
// REAL PresenceWakeLedger (via the REAL presence plane), REAL audit
// trail, REAL WebSockets (the real /api + /pair surfaces), REAL durable
// stores (atomicWrite). NO model-provider double is needed (NO governed
// cognitive turn is exercised here); NO platform-API doubles. The ONLY
// constructed element is the deterministic crash-window witness (a wake
// whose launch is reserved and whose mission NEVER opens — built through
// the REAL ledger transitions, each validated by the FROZEN transition
// helper). Development-phase witness (real_platform_validation:
// NOT_PERFORMED).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { Gateway } from "../src/gateway.ts";
import { DeviceEffectDurabilitySeam } from "../src/ordis-device-effect-durability.ts";

const tmps: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "oh-f001-p5-")); tmps.push(d); return d; };

let active: Array<{ gw: Gateway; sockets: WebSocket[] }> = [];
after(async () => {
  for (const r of active) {
    for (const s of r.sockets) { try { s.close(); } catch { /* noop */ } }
    await r.gw.stop().catch(() => {});
  }
  active = [];
  for (const d of tmps) rmSync(d, { recursive: true, force: true });
});

let portSeq = 19920;

/** RPC as admin over a fresh WS (the REAL authenticated surface). */
function callWs(port: number, method: string, params: unknown, token = "phase5-token"): Promise<any> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?token=" + token);
    const id = "f001p5-" + Math.random().toString(36).slice(2);
    const timer = setTimeout(() => { try { s.close(); } catch { /* noop */ } rejectPromise(new Error("rpc timeout " + method)); }, 30_000);
    s.on("open", () => s.send(JSON.stringify({ type: "rpc:req", id, method, params })));
    s.on("message", (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as { type?: string; id?: string; result?: unknown; error?: unknown };
      if (m.type !== "rpc:res" || m.id !== id) return;
      clearTimeout(timer); try { s.close(); } catch { /* noop */ }
      if (m.error !== undefined) rejectPromise(new Error(String(m.error)));
      else resolvePromise(m.result);
    });
    s.on("error", (e: Error) => { clearTimeout(timer); rejectPromise(e); });
  });
}

/** Open an /api WebSocket authenticated through a device secret. */
function deviceSocket(port: number, secret: string): Promise<WebSocket> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?secret=" + encodeURIComponent(secret));
    const timer = setTimeout(() => { try { s.close(); } catch { /* noop */ } rejectPromise(new Error("device socket open timeout")); }, 8000);
    s.on("open", () => { clearTimeout(timer); resolvePromise(s); });
    s.on("error", (e: Error) => { clearTimeout(timer); rejectPromise(e); });
  });
}

/** Open an /api WebSocket that answers every tool invocation (the target
 *  of a governed device effect: the dispatch is delivered). */
function deviceResponder(port: number, secret: string): Promise<WebSocket> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?secret=" + encodeURIComponent(secret));
    const timer = setTimeout(() => { try { s.close(); } catch { /* noop */ } rejectPromise(new Error("responder open timeout")); }, 8000);
    s.on("open", () => { clearTimeout(timer); resolvePromise(s); });
    s.on("message", (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as { type?: string; id?: string; method?: string };
      if (m.type === "rpc:req" && typeof m.id === "string") {
        s.send(JSON.stringify({ type: "rpc:res", id: m.id, result: { handled: true, method: m.method ?? "" } }));
      }
    });
    s.on("error", (e: Error) => { clearTimeout(timer); rejectPromise(e); });
  });
}

/** Open an /api WebSocket that RECORDS every incoming device-bound RPC
 *  (the target of a device effect dispatch) — it NEVER answers: the
 *  deterministic construction of a LOST response (the transport outcome
 *  stays UNCERTAIN — the effect was dispatched, the result lost). */
function silentResponder(port: number, secret: string): Promise<{ ws: WebSocket; received: string[] }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?secret=" + encodeURIComponent(secret));
    const received: string[] = [];
    const timer = setTimeout(() => { try { s.close(); } catch { /* noop */ } rejectPromise(new Error("responder open timeout")); }, 8000);
    s.on("open", () => { clearTimeout(timer); resolvePromise({ ws: s, received }); });
    s.on("message", (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as { type?: string; method?: string };
      if (m.type === "rpc:req") received.push(String(m.method ?? ""));
      // NO answer: the response is lost (the crash-window construction).
    });
    s.on("error", (e: Error) => { clearTimeout(timer); rejectPromise(e); });
  });
}

/** Send one RPC over an OPEN socket. */
function rpcOver(ws: WebSocket, method: string, params: unknown, timeoutMs = 30_000): Promise<any> {
  return new Promise((resolvePromise, rejectPromise) => {
    const id = "f001p5-" + Math.random().toString(36).slice(2);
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

/** Pair through the REAL flow: pairing.create (admin) + /pair redeem. */
async function pair(port: number, scopes: string[], name: string): Promise<{ deviceId: string; secret: string }> {
  const code = await callWs(port, "pairing.create", { kind: "remote", scopes }) as { code: string };
  const res = await fetch("http://127.0.0.1:" + port + "/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: code.code, name }) });
  const j = await res.json() as { ok: boolean; deviceId?: string; secret?: string; error?: string };
  assert.ok(j.ok, "pair redeem: " + JSON.stringify(j));
  return { deviceId: j.deviceId!, secret: j.secret! };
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

/** The audit trail search (the REAL AuditStore tail). */
function auditText(gw: Gateway, q: string): string {
  try { return JSON.stringify(gw.audit.tail({ q, limit: 300 })); } catch { return ""; }
}

/** The device effect settlement store (the REAL durable file). */
function settlementStore(dir: string): Array<Record<string, unknown>> {
  const file = join(dir, "device-effect-settlement.json");
  if (!existsSync(file)) return [];
  const j = JSON.parse(readFileSync(file, "utf8")) as { records?: Array<Record<string, unknown>> };
  return Array.isArray(j.records) ? j.records : [];
}

// ============================================================================
// F-S05 — LEDGER DELIMITATION (structural): device effects NEVER create a
// new OutboundKind; the Tranche E outbound ledger stays DELIMITED to
// correlated responses/notifications; the device effect seam holds NO
// transport reference (recovery via legacy dispatch is FORBIDDEN — row
// 4 of the F-S05 table).
// ============================================================================

test("F-S05 (ledger delimitation, structural): the device effect seam touches NO outbound vocabulary and holds NO transport reference", async () => {
  const seamRaw = readFileSync(new URL("../src/ordis-device-effect-durability.ts", import.meta.url), "utf-8");
  // The witness targets the CODE: the comments (which cite the frozen
  // contract in prose) are EXCLUDED.
  const seamSrc = seamRaw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  // NO new OutboundKind: the seam NEVER references the outbound vocabulary.
  assert.ok(!/OutboundKind/.test(seamSrc), "the seam code NEVER references OutboundKind (NO new kind for a device effect)");
  assert.ok(!/OutboundCorrelationLedger|ordis-outbound/.test(seamSrc), "the seam code NEVER touches the Tranche E outbound ledger (delimited to correlated responses/notifications)");
  // NO transport reference: the seam can NEVER dispatch or replay an
  // effect (recovery via legacy dispatch is FORBIDDEN — row 4).
  assert.ok(!/WebSocket/.test(seamSrc), "the seam code holds NO WebSocket reference (it can NEVER dispatch)");
  assert.ok(!/callTransport|callDevice/.test(seamSrc), "the seam code holds NO transport dispatch reference");
  assert.ok(!/from ".*transport/.test(seamSrc), "the seam imports NO transport module");
  // The FROZEN OutboundKind vocabulary is UNCHANGED (Tranche E frozen).
  const channelSrc = readFileSync(new URL("../src/ordis-channel-runtime.ts", import.meta.url), "utf-8");
  const kindBlock = channelSrc.match(/export type OutboundKind =[\s\S]*?;/);
  assert.ok(kindBlock, "the frozen OutboundKind vocabulary is present");
  const kinds = (kindBlock![0].match(/"[a-z_]+"/g) ?? []).length;
  assert.equal(kinds, 5, "the OutboundKind vocabulary stays at its FROZEN 5 kinds — NO new kind for a device effect");
});

// ============================================================================
// F-CE-18 — CONSERVATIVE REFUSAL (unit): a NON-IDEMPOTENT device effect
// that cannot provide the durable guarantees is REFUSED BEFORE any
// transport invocation; an IDEMPOTENT effect needs NO guarantee.
// ============================================================================

test("F-CE-18 (unit): a NON-IDEMPOTENT device effect without durable guarantees is REFUSED; an IDEMPOTENT effect is admitted (no guarantee required)", async () => {
  const dir = tmp();
  const audits: Array<{ event: string; meta: Record<string, unknown> }> = [];
  const mkSeam = (storeFile: string) => new DeviceEffectDurabilitySeam({
    storeFile,
    semanticsOf: (m: string) => (m === "fs.read" ? "read_only" : "non_idempotent"),
    audit: (event, meta) => audits.push({ event, meta }),
    deliverIntervention: () => {},
  });
  // (1) an UNWRITABLE store: the write-ahead intent CANNOT be persisted
  // => the NON-IDEMPOTENT effect is REFUSED (zero device effects); the
  // IDEMPOTENT effect is admitted (best-effort record).
  const unwritable = join(dir, "no-such-dir", "store.json");
  const seam = mkSeam(unwritable);
  const nonIdem = seam.gate({ callerDeviceId: "devA", targetDeviceId: "devB", method: "exec", capability: "shell" });
  assert.equal(nonIdem.ok, false, "a NON-IDEMPOTENT effect without durable guarantees is REFUSED");
  assert.match(String((nonIdem as { reason?: string }).reason), /conservative refusal/i);
  assert.match(String((nonIdem as { reason?: string }).reason), /REFUSED BEFORE any transport invocation/i);
  const idem = seam.gate({ callerDeviceId: "devA", targetDeviceId: "devB", method: "fs.read" });
  assert.equal(idem.ok, true, "an IDEMPOTENT effect is admitted (retry-safe; NO guarantee required)");
  // (2) a CORRUPT store FAILS CLOSED for the NON-IDEMPOTENT effect and
  // the recognition NEVER certifies "never governed".
  const corruptFile = join(dir, "corrupt.json");
  writeFileSync(corruptFile, "{ this is not a valid store", "utf8");
  const seam2 = mkSeam(corruptFile);
  const nonIdem2 = seam2.gate({ callerDeviceId: "devA", targetDeviceId: "devB", method: "exec" });
  assert.equal(nonIdem2.ok, false, "a CORRUPT settlement store FAILS CLOSED for the NON-IDEMPOTENT effect");
  const rec = seam2.recognizePersistedGovernance();
  assert.equal(rec.persisted, true, "a CORRUPT recognition is treated as PERSISTED governed state (fail closed)");
  assert.equal(rec.corrupt, true, "the corrupt recognition is EXPLICIT (operator-visible)");
  assert.ok(audits.some((a) => a.event === "device.effect_refused"), "the conservative refusal is audited");
});

// ============================================================================
// F-S05 / F-CE-18 (witness, REAL gateway): a governed device effect
// carries the write-ahead intent + the durable settlement (the Tranche B
// Durable Kernel discipline at the device seam; the settlement is a
// durable record — NEVER smoothed).
// ============================================================================

test("F-S05/F-CE-18 (witness): a governed device effect carries the write-ahead intent + the durable settlement record", async () => {
  const dir = tmp();
  const port = ++portSeq;
  const gw = new Gateway({ port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "phase5-token", deviceGoverned: true }, dir);
  await gw.start();
  active.push({ gw, sockets: [] });
  const a = await pair(port, ["read", "write"], "f001-p5-src");
  const b = await pair(port, ["read", "write"], "f001-p5-tgt");
  const bws = await deviceResponder(port, b.secret);
  gw.tools.offer(b.deviceId, [{ name: "t1" }]);
  gw.grants.grant(b.deviceId, "t1");
  const aws = await deviceSocket(port, a.secret);
  // A NON-IDEMPOTENT device effect (a tool invocation mutates): admitted
  // WITH the durable guarantees => the dispatch proceeds + settles.
  const result = await rpcOver(aws, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: { n: 1 } });
  assert.ok(result, "the governed device effect is delivered: " + JSON.stringify(result));
  // The write-ahead intent + the settlement are DURABLE records.
  const store = settlementStore(dir);
  assert.equal(store.length, 1, "exactly ONE settlement record for the device effect");
  assert.equal(store[0].state, "delivered", "the settlement state is delivered (THE MOMENT the transport concluded)");
  assert.equal(store[0].callerDeviceId, a.deviceId, "the record carries the RUNTIME-authenticated caller identity");
  assert.equal(store[0].targetDeviceId, b.deviceId, "the record carries the target");
  assert.equal(store[0].effectClass, "non_idempotent", "a tool invocation is classified NON-IDEMPOTENT (conservative-in-doubt)");
  // The audit trail carries the intent + the settlement (never smoothed).
  assert.ok(auditText(gw, "device.effect_intent_committed").includes("dfe-"), "the write-ahead intent is audited");
  assert.ok(auditText(gw, "device.effect_settled").includes("delivered"), "the settlement is audited");
  aws.close();
  bws.close();
});

// ============================================================================
// F-CE-11 (device witness): the development opt-in disabled AFTER
// persistence — NO downgrade for PERSISTED governed entities: the
// device-authenticated refusal of the legacy path (NEVER a legacy
// fallback) + the governance preservation of the durable records. The
// HOST/ADMIN path is NOT degraded (central_authority).
// ============================================================================

test("F-CE-11 (device witness): a persisted governed device under opt-OFF is REFUSED on the legacy path; the durable records are PRESERVED; the host/admin path is NOT degraded", async () => {
  // == PHASE 1 — opt-in ON: pair the device + perform a governed effect.
  const dir = tmp();
  let deviceSecret = "";
  let deviceId = "";
  let targetId = "";
  {
    const portOn = ++portSeq;
    const gwOn = new Gateway({ port: portOn, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "phase5-token", deviceGoverned: true }, dir);
    await gwOn.start();
    active.push({ gw: gwOn, sockets: [] });
    const a = await pair(portOn, ["read", "write"], "f001-p5-dev");
    deviceId = a.deviceId;
    deviceSecret = a.secret;
    const b = await pair(portOn, ["read", "write"], "f001-p5-dev-tgt");
    targetId = b.deviceId;
    const bws = await deviceResponder(portOn, b.secret);
    gwOn.tools.offer(b.deviceId, [{ name: "t1" }]);
    gwOn.grants.grant(b.deviceId, "t1");
    const aws = await deviceSocket(portOn, a.secret);
    const result = await rpcOver(aws, "device.tools.call", { deviceId: b.deviceId, tool: "t1", args: { n: 1 } });
    assert.ok(result, "the governed device effect ran under the opt-in");
    aws.close();
    bws.close();
    await gwOn.stop();
  }
  // The governed effect is durably recorded (the persisted governed state).
  assert.ok(settlementStore(dir).length >= 1, "the governed device effect left a durable settlement record");

  // == PHASE 2 — the SAME dataDir, opt-in OFF: restart. The device
  // reconnects through its EXISTING secret (the pairing record survives)
  // and its device-originated operations are REFUSED (row 2: NEVER a
  // legacy fallback; non-downgrade prevails).
  const portOff = ++portSeq;
  const gwOff = new Gateway({ port: portOff, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "phase5-token" }, dir);
  assert.equal(gwOff.governedDevices, null, "opt-OFF: the governed device surface is ABSENT");
  await gwOff.start();
  active.push({ gw: gwOff, sockets: [] });
  const dws = await deviceSocket(portOff, deviceSecret);
  active[active.length - 1].sockets.push(dws);
  // device.tools.call (the mapped scope "write" passes the BASELINE
  // scope check) => the persisted-governance recognition REFUSES it.
  await assert.rejects(
    rpcOver(dws, "device.tools.call", { deviceId: targetId, tool: "t1", args: {} }),
    (e: Error) => /PERSISTED governed state/i.test(e.message) && /non-downgrade/i.test(e.message),
    "a persisted governed device is REFUSED on the legacy path (NEVER a legacy fallback)",
  );
  // device.fs.read (the mapped scope "read" passes the baseline) => the
  // SAME refusal (row 2 covers governed work — fail closed).
  await assert.rejects(
    rpcOver(dws, "device.fs.read", { deviceId: targetId, path: "/tmp/x" }),
    (e: Error) => /PERSISTED governed state/i.test(e.message),
    "even the idempotent device operations are refused for a persisted governed install (fail closed)",
  );
  // The refusal is AUDITED (explicit — never silent).
  assert.ok(auditText(gwOff, "device.legacy_fallback_refused").includes(deviceId), "the refusal is audited");
  // The HOST/ADMIN path is NOT degraded (central_authority): the admin
  // surface keeps the full baseline (device list + grants).
  const adminDevices = await callWs(portOff, "devices.list", {});
  assert.ok(Array.isArray(adminDevices), "the admin device surface is NOT degraded");
  const adminGrants = await callWs(portOff, "grants.list", {});
  assert.ok(JSON.stringify(adminGrants).includes("t1"), "the admin grant surface is NOT degraded");
  // The governed identity records are PRESERVED (governance preservation:
  // the durable records survive the opt-OFF — the revocation state, the
  // scopes and the grants are NEVER downgraded).
  const pairingDevices = JSON.parse(readFileSync(join(dir, "pairing", "devices.json"), "utf8")) as Array<{ id: string; scopes: string[]; revokedAt?: number }>;
  const rec = pairingDevices.find((x) => x.id === deviceId);
  assert.ok(rec, "the pairing record SURVIVES (governance preservation)");
  assert.deepEqual(rec!.scopes, ["read", "write"], "the host-assigned scopes SURVIVE (governance preservation)");
  assert.equal(rec!.revokedAt, undefined, "no revocation was introduced by the opt-OFF");
  dws.close();
});

// ============================================================================
// F-CE-11 (row 1): a NEVER-governed install keeps the baseline
// bit-identical under the opt-OFF (NO settlement store is ever created;
// the device path stands verbatim).
// ============================================================================

test("F-S05 (row 1): a NEVER-governed install under opt-OFF keeps the baseline bit-identical (NO settlement store is created)", async () => {
  const dir = tmp();
  const port = ++portSeq;
  const gw = new Gateway({ port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "phase5-token" }, dir);
  await gw.start();
  active.push({ gw, sockets: [] });
  // A baseline local device + the baseline device path stands verbatim.
  gw.registry.register({ id: "localbox", name: "localbox", kind: "local", status: "connected", capabilities: ["exec"], localHandler: async (method: string) => ({ handled: true, method }), connectedAt: Date.now(), lastSeen: Date.now() });
  const d = await pair(port, ["admin"], "f001-p5-never");
  const dws = await deviceSocket(port, d.secret);
  active[active.length - 1].sockets.push(dws);
  const res = await rpcOver(dws, "device.exec", { deviceId: "localbox", command: "echo baseline" });
  assert.equal((res as { handled?: boolean }).handled, true, "the baseline device path is verbatim (row 1)");
  // NO settlement store file is created (the gate is NEVER consulted:
  // the governed surface is absent => the baseline is bit-identical).
  assert.equal(existsSync(join(dir, "device-effect-settlement.json")), false, "a NEVER-governed install creates NO settlement store (bit-identical)");
});

// ============================================================================
// F-CE-10 (witness, effect side): a crash between the effect dispatch and
// the settlement leaves an UNCERTAIN record; the restart reconciles
// against the durable state and raises an operator-visible
// InterventionRequest. NEVER automatic resume, NEVER blind effect
// replay. The revocation NEVER retroactively cancels the settlement
// duty (verdict precision (4)).
// ============================================================================

test("F-CE-10 (witness, effect side): uncertain outcome => restart => operator-visible InterventionRequest; NO automatic resume; NO blind replay; revocation is NOT retroactive", async () => {
  const dir = tmp();
  // == PHASE 1 — opt-in ON: the device effect is dispatched; the response
  // is LOST (the silent responder NEVER answers) => the transport outcome
  // is UNCERTAIN => the settlement records the explicit uncertainty.
  const portOn = ++portSeq;
  const gwOn = new Gateway({ port: portOn, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "phase5-token", deviceGoverned: true }, dir);
  await gwOn.start();
  active.push({ gw: gwOn, sockets: [] });
  const a = await pair(portOn, ["admin", "read", "write"], "f001-p5-unc-a");
  const b = await pair(portOn, ["admin", "read", "write"], "f001-p5-unc-b");
  // The target: a device socket that RECORDS the request but NEVER
  // answers (the lost-response construction).
  // The A->B typed resolution binds the capability (the EXISTING phase-2
  // discipline: capability ?? method) => the target carries the grant
  // for the operation.
  gwOn.grants.grant(b.deviceId, "exec");
  const responder = await silentResponder(portOn, b.secret);
  const aws = await deviceSocket(portOn, a.secret);
  active[active.length - 1].sockets.push(aws, responder.ws);
  // device.exec maps to "admin" (the EXISTING scope map): A carries it.
  // The short timeout keeps the witness bounded; the silent responder
  // guarantees the outcome stays UNCERTAIN (failed/unknown).
  const callPromise = rpcOver(aws, "device.exec", { deviceId: b.deviceId, command: "phase5-uncertain-effect", timeoutMs: 600 }, 20_000);
  // Wait until the dispatch REACHED the target (the request was sent —
  // the effect was dispatched; the outcome will stay uncertain).
  await boundedWait(() => (responder.received.length >= 1 ? true : null), (v) => v === true, 15_000, "the dispatch reached the target");
  // The response is lost: the RPC rejects (the transport outcome is
  // failed/unknown — the effect state is UNCERTAIN, never smoothed).
  await assert.rejects(callPromise, (e: Error) => e.message.length > 0, "the lost response rejects the RPC");
  // The settlement is the EXPLICIT uncertainty (never smoothed).
  const storeAfterDispatch = settlementStore(dir);
  assert.equal(storeAfterDispatch.length, 1, "exactly ONE settlement record");
  assert.equal(storeAfterDispatch[0].state, "uncertain", "the settlement state is the EXPLICIT uncertainty (never smoothed)");
  // The phase-4 audit discipline stands: the failed/uncertain outcome is
  // audited EXPLICITLY.
  assert.ok(auditText(gwOn, "dispatch_failed_or_uncertain").includes(a.deviceId), "the uncertain outcome is audited (phase 4)");
  assert.ok(auditText(gwOn, "device.effect_settled").includes("uncertain"), "the settlement of the uncertainty is audited");
  // The revocation NEVER retroactively cancels the settlement: the
  // device is revoked TERMINALLY — the UNCERTAIN record SURVIVES (the
  // settlement duty persists; verdict precision (4)).
  await callWs(portOn, "pairing.revoke", { id: a.deviceId });
  await boundedWait(() => { const rec = gwOn.pairing.get(a.deviceId); return rec && rec.revokedAt ? rec : null; }, (rec) => !!rec.revokedAt, 10_000, "the revocation is durable");
  assert.equal(settlementStore(dir)[0].state, "uncertain", "the revocation NEVER retroactively cancels the uncertain settlement (durable record survives)");
  try { responder.ws.close(); } catch { /* noop */ }
  aws.close();
  await gwOn.stop();
  // == PHASE 2 — restart (the crash aftermath): the recovery sweep
  // reconciles the UNCERTAIN record against the durable state; the
  // outcome stays UNPROVEN => the operator-visible intervention.
  const portRestart = ++portSeq;
  const gwRestart = new Gateway({ port: portRestart, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "phase5-token", deviceGoverned: true }, dir);
  await gwRestart.start();
  active.push({ gw: gwRestart, sockets: [] });
  // Bounded wait: the recovery sweep ran at start().
  await boundedWait(() => (auditText(gwRestart, "device.effect_recovery_sweep").length > 2 ? true : null), (v) => v === true, 15_000, "the recovery sweep ran");
  const sweepAudit = auditText(gwRestart, "device.effect_recovery_sweep");
  assert.ok(sweepAudit.includes('"checked":1'), "the sweep examined the ONE uncertain record: " + sweepAudit.slice(0, 300));
  assert.ok(sweepAudit.includes('"interventionsRaised":1'), "the sweep raised the intervention: " + sweepAudit.slice(0, 300));
  // The intervention is operator-visible (kind launch_uncertain).
  const interventionAudit = auditText(gwRestart, "device.effect_intervention");
  assert.ok(interventionAudit.includes("launch_uncertain"), "the intervention kind is launch_uncertain: " + interventionAudit.slice(0, 300));
  assert.ok(interventionAudit.includes("operatorVisible"), "the intervention is operator-visible");
  assert.ok(interventionAudit.includes("NO automatic resume") && interventionAudit.includes("NO blind effect replay"), "the intervention names the FORBIDDEN behaviours explicitly");
  // NO blind replay: the record is STILL the uncertain one (the SAME
  // dispatchKey; the sweep NEVER re-dispatched the effect).
  const storeAfterRestart = settlementStore(dir);
  assert.equal(storeAfterRestart.length, 1, "the sweep NEVER created a second dispatch (no blind replay)");
  assert.equal(storeAfterRestart[0].state, "uncertain", "the uncertain record SURVIVES the restart (never smoothed)");
  assert.equal(storeAfterRestart[0].dispatchKey, storeAfterDispatch[0].dispatchKey, "the SAME dispatchKey (no re-dispatch)");
  // NO new dispatch intent was committed by the sweep (the recovery via
  // legacy dispatch is FORBIDDEN — row 4). The audit trail SURVIVES the
  // restart (the SAME dataDir): the dispatchKey appears in the intent
  // audits EXACTLY ONCE (the phase-1 original — the sweep NEVER
  // re-committed an intent).
  const intentAudits = auditText(gwRestart, "device.effect_intent_committed");
  const intentCount = intentAudits.split(String(storeAfterRestart[0].dispatchKey)).length - 1;
  assert.equal(intentCount, 1, "the dispatchKey appears in the intent audits EXACTLY ONCE (the sweep NEVER re-committed an intent — recovery via legacy dispatch FORBIDDEN)");
});

// ============================================================================
// F-CE-10 (witness, wake side): a crash between the wake persistence and
// the governed turn (the launch reserved, the mission NEVER opened) =>
// the restart produces the operator-visible InterventionRequest (kind
// launch_uncertain) through the REAL PresenceWakeLedger recovery + the
// REAL startup sweep. NEVER automatic resume, NEVER blind replay.
// ============================================================================

test("F-CE-10 (witness, wake side): interrupted wake (launch reserved, mission never opened) => restart => launch_uncertain intervention (real ledger + real sweep)", async () => {
  const dir = tmp();
  const missionId = "f001-p5-mission-never-opened";
  let wakeId = "";
  // == PHASE 1 — opt-ON: the wake is driven through the REAL ledger
  // transitions (each validated by the FROZEN transition helper) up to
  // the launch reservation; the mission NEVER opens (the crash window).
  {
    const portOn = ++portSeq;
    const gwOn = new Gateway({ port: portOn, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "phase5-token", presenceGoverned: true, deviceGoverned: true }, dir);
    await gwOn.start();
    active.push({ gw: gwOn, sockets: [] });
    assert.ok(gwOn.presence, "the presence plane is composed");
    const ledger = gwOn.presence.ledger;
    // The device ambient identity (the RUNTIME-authenticated pairing).
    await pair(portOn, ["read", "write"], "f001-p5-wake");
    // (1) reserve the wake (the event identity + the coalescence key).
    const rec = ledger.reserve({ eventId: "f001-p5-event-crash", coalescenceKey: "f001-p5-coal", watchId: "devambient:f001-crash" });
    wakeId = rec.wakeId;
    // (2) the model PROPOSAL (explicitly NOT authority).
    ledger.commitProposal(wakeId, { schemaVersion: "evaluation-result-v1", wakeId, kind: "ACT_PROPOSAL", reason: "f001 phase5 wake-side crash-window witness", proposedMission: { task: "f001-p5-crash-window-mission" } });
    // (3) the AUTHORIZED decision (the Control Decision Gate verdict).
    ledger.commitDecision(wakeId, {
      schemaVersion: "authorized-decision-v1",
      wakeId,
      kind: "ACT",
      authorized: true,
      gateReason: "f001 phase5 witness decision (deterministic)",
      checksPassed: { authority: true, budget: true, objectiveReplay: true, ceiling: true },
      launchBinding: { schemaVersion: "mission-launch-reservation-v1", wakeId, missionId, revalidationMarker: "f001-p5-marker", reservedAt: Date.now() },
      decidedAt: Date.now(),
    });
    // (4) the launch reservation (the stable missionId) — the mission
    // NEVER opens (the crash window: between the reservation and the
    // mission open).
    ledger.reserveLaunch(wakeId, { schemaVersion: "mission-launch-reservation-v1", wakeId, missionId, revalidationMarker: "f001-p5-marker", reservedAt: Date.now() });
    assert.equal(ledger.get(wakeId).state, "launch_reserved", "the wake is at launch_reserved (the crash window)");
    await gwOn.stop();
  }
  // == PHASE 2 — restart: the REAL startup sweep classifies the wake
  // through the REAL observer (the mission journal shows the mission
  // ABSENT — it was NEVER opened) => launch_uncertain => the durable
  // mark + the operator-visible intervention. NO substitute mission.
  const portRestart = ++portSeq;
  const gwRestart = new Gateway({ port: portRestart, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "phase5-token", presenceGoverned: true, deviceGoverned: true }, dir);
  await gwRestart.start();
  active.push({ gw: gwRestart, sockets: [] });
  // Bounded wait: the startup recovery sweep ran (it is fire-and-forget
  // at start()).
  await boundedWait(() => (auditText(gwRestart, "presence.intervention").length > 2 ? true : null), (v) => v === true, 20_000, "the startup recovery raised the intervention");
  // The intervention is operator-visible (kind launch_uncertain).
  const interventionAudit = auditText(gwRestart, "presence.intervention");
  assert.ok(interventionAudit.includes("launch_uncertain"), "the wake intervention kind is launch_uncertain: " + interventionAudit.slice(0, 300));
  assert.ok(interventionAudit.includes(wakeId), "the intervention names the wake");
  // The wake carries the DURABLE launch_uncertain mark (EI-8(c): NO
  // automatic substitution — the mark is durable).
  const recAfter = gwRestart.presence!.ledger.get(wakeId);
  assert.equal((recAfter as { launchUncertain?: boolean }).launchUncertain, true, "the wake carries the durable launch_uncertain mark");
  assert.equal(recAfter.state, "launch_reserved", "the wake stays at launch_reserved (the sweep NEVER fabricates a terminal state)");
  // NO substitute mission: the journal shows NOTHING for the reserved
  // missionId (the mission was NEVER opened; the sweep NEVER creates a
  // substitute automatically).
  const journalFile = join(dir, "presence", "missions", "journal.jsonl");
  if (existsSync(journalFile)) {
    const journalText = readFileSync(journalFile, "utf8");
    assert.ok(!journalText.includes(missionId), "NO substitute mission was EVER created (the reserved missionId never opened)");
  }
});
