// F-001 Tranche F — FASE 6: the CENTRAL witness F-INT-W1 (SPEC-F001 §8) on
// the REAL Gateway — end-to-end, in the 8 VERBATIM steps + the restart phase.
//
// EVERY state the witness demonstrates is born from REAL surfaces: pairing
// codes issued/redeemed through the REAL host + /pair HTTP surfaces, device
// registration through the EXISTING registerDevice seam (/node Hello),
// ambient events through device.ambient.emit over REAL device WebSockets,
// wakes through the EXISTING wake pipeline (PresenceEventLog + Control
// Decision Gate + PresenceWakeLedger), device-to-device calls through the
// host callDevice seam (audited at BOTH ends), supervision through the
// REAL ords.supervise surface (the READ-ONLY projection over DURABLE state),
// revocation through the REAL pairing.revoke (durable, terminal), and the
// restart phase reopens EVERYTHING from the SAME FILES. NO hand-built state:
// no state is assembled directly — each state traverses the real surfaces.
//
// WITNESS DISCLOSURE (transport_doubles: DISCLOSE): the ONLY doubles are
// (1) the COGNITIVE-EVALUATION model provider (deterministic — the
// host-configurable EvaluationProvider seam) and (2) the MODEL-PROVIDER
// HTTP transport (the SAME controlled-transport double the Tranche D/E
// witnesses use, for the delegated-mission chat). NO platform-API doubles.
// A doubled surface is NEVER presented as real-device or real-platform
// validation (real_platform_validation: NOT_PERFORMED; development-phase
// witness).
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { WebSocket } from "ws";
import { Gateway } from "../src/gateway.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";
import { SCOPE_FOR_METHOD, validateSupervisionResult } from "@o-harness/core";

// ============================================================================
// the rig (shared across the witness tests; node:test runs them sequentially)
// ============================================================================

const tmps: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "oh-f001-w1-")); tmps.push(d); return d; };

let dir = "";
let gw: Gateway | null = null;
let fake: { url: string; close: () => void } | null = null;
let portSeq = 20010; // beyond every other f001 range (parallel-suite safe)
const sockets: WebSocket[] = [];

let devA: { deviceId: string; secret: string } | null = null;
let devB: { deviceId: string; secret: string } | null = null;
let devC: { deviceId: string; secret: string } | null = null;
let wsA: WebSocket | null = null;
let wsB: WebSocket | null = null;
let ambientEventA1Id = "";
let ambientDedupKeyA1 = "";
let ambientMissionId = "";
let occB1DedupKey = "";
let delegatedMissionId = "";
let delegatedAdmissionId = "";
let bTargetCalls = 0;

after(async () => {
  for (const s of sockets) { try { s.close(); } catch { /* noop */ } }
  if (gw) { await gw.stop().catch(() => {}); gw = null; }
  if (fake) fake.close();
  for (const d of tmps) rmSync(d, { recursive: true, force: true });
});

// ============================================================================
// DOUBLES (DISCLOSED): the model-provider HTTP transport (the SAME controlled
// transport the Tranche D/E witnesses use) + the deterministic evaluation
// provider (the host-configurable seam).
// ============================================================================

function providerHttp(minionResponse: string) {
  const srv = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const urlPath = req.url ?? "";
      if (/\/v1\/models\/?$/.test(urlPath)) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "w1model", max_model_len: 32768 }] }));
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
      respond("controlled-answer-w1");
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

/** The deterministic evaluation provider (DISCLOSED — the ONLY cognitive
 *  double): the "ambient.motion" occurrence receives an ACT_PROPOSAL; the
 *  "ambient.still" occurrence receives an IGNORE (the proposal-alone
 *  branch of the witness step 4). */
function evalDouble(): { evaluate: (input: unknown) => unknown } {
  return {
    evaluate: (input: unknown): unknown => {
      const inp = input as { prompt?: string; event?: { kind?: string } };
      const blob = String(inp.prompt ?? "") + " " + String(inp.event?.kind ?? "");
      if (/ambient\.still/.test(blob)) {
        return { kind: "IGNORE", reason: "w1 double: no action warranted for this occurrence", provider: "f001-w1-evaluation-double" };
      }
      return {
        kind: "ACT_PROPOSAL",
        reason: "w1 double: act on the occurrence",
        // the objective binding (the accounting scope) + the PO-11
        // authoritative proposedEffects binding: the integrated governed
        // completion drives the wake through the SINGLE B-003 chain
        // (b003_execution -> outcome_recorded).
        proposedMission: { task: "f001-w1 ambient follow-up", objectiveId: "obj-w1-ambient", proposedEffects: ["effect:w1-ambient-followup"] },
        provider: "f001-w1-evaluation-double",
      };
    },
  };
}

function seedGatewayFiles(theDir: string, providerUrl: string) {
  const settings = {
    providers: [{
      id: "w1prov",
      name: "w1prov",
      baseUrl: providerUrl,
      models: [{ id: "w1model", reasoningEfforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] }],
      extra: { configuredContextWindow: 32768 },
    }],
    default: { providerId: "w1prov", modelId: "w1model", effort: "none" },
  };
  writeFileSync(join(theDir, "settings.json"), JSON.stringify(settings));
  writeFileSync(join(theDir, "pairing.json"), JSON.stringify({ devices: [] }));
}

/** Construct the REAL governed gateway over the SAME dataDir (the opt-ins
 *  deviceGoverned + presenceGoverned + ordisGoverned ON — development_only_
 *  opt_in REQUIRED; the host/admin path is NEVER degraded). */
function mkGateway(port: number): Gateway {
  return new Gateway({
    port,
    host: "127.0.0.1",
    plugins: [],
    tls: "off",
    overlay: "off",
    token: "f001-w1-token",
    presenceGoverned: true,
    presenceOwnerPrincipalId: "admin",
    presenceOwnerAuthorizations: ["read", "fs.read", "fs.write"],
    presencePrincipalPolicy: ["read", "fs.read", "fs.write"],
    // the HOST-configured ambient action ceiling (absent => REFUSE_ACT).
    presenceAmbientAllowedActions: ["read"],
    presenceMissionEnvelope: { inferences: 8 },
    // DISCLOSED transport-level double (the designed deterministic
    // accounting injection; the units under test are NEVER mocked):
    accountingAdapter: createDeterministicAccountingAdapter("exact", "f001-w1-accounting"),
    ordisGoverned: true,
    ordisDelegationRemit: ["fs.read", "fs.write"],
    deviceGoverned: true,
    // DISCLOSED deterministic evaluation provider (the host seam).
    evaluationProvider: evalDouble(),
  }, dir);
}

// ============================================================================
// REAL-surface helpers (every state traverses a real surface)
// ============================================================================

/** RPC as admin over a fresh WS (the REAL authenticated surface). */
function call(method: string, params: unknown): Promise<any> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + portSeq + "/api?token=" + (gw!.config.token));
    const id = "f001w1-" + Math.random().toString(36).slice(2);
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
function deviceSocket(secret: string): Promise<WebSocket> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + portSeq + "/api?secret=" + encodeURIComponent(secret));
    const timer = setTimeout(() => { try { s.close(); } catch { /* noop */ } rejectPromise(new Error("device socket open timeout")); }, 8000);
    s.on("open", () => { clearTimeout(timer); sockets.push(s); resolvePromise(s); });
    s.on("error", (e: Error) => { clearTimeout(timer); rejectPromise(e); });
  });
}

/** Connect WITHOUT throwing: `opened` reports whether the upgrade passed
 *  (a revoked device is refused at the upgrade — 401). */
function deviceSocketProbe(secret: string): Promise<boolean> {
  return new Promise((resolvePromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + portSeq + "/api?secret=" + encodeURIComponent(secret));
    const timer = setTimeout(() => { try { s.close(); } catch { /* noop */ } resolvePromise(false); }, 4000);
    s.on("open", () => { clearTimeout(timer); try { s.close(); } catch { /* noop */ } resolvePromise(true); });
    s.on("close", () => { clearTimeout(timer); resolvePromise(false); });
    s.on("error", () => { clearTimeout(timer); resolvePromise(false); });
  });
}

/** RPC over an open device WebSocket. */
function rpcOver(ws: WebSocket, method: string, params: unknown): Promise<any> {
  return new Promise((resolvePromise, rejectPromise) => {
    const id = "f001w1-" + Math.random().toString(36).slice(2);
    const timer = setTimeout(() => rejectPromise(new Error("rpc timeout " + method)), 30_000);
    const onMsg = (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as { type?: string; id?: string; result?: unknown; error?: unknown };
      if (m.type !== "rpc:res" || m.id !== id) return;
      clearTimeout(timer); ws.off("message", onMsg);
      if (m.error !== undefined) rejectPromise(new Error(String(m.error)));
      else resolvePromise(m.result);
    };
    ws.on("message", onMsg);
    ws.send(JSON.stringify({ type: "rpc:req", id, method, params }));
  });
}

/** Connect to /node, send ONE Hello, report the outcome (the Welcome =
 *  registration accepted through the EXISTING registerDevice seam, or an
 *  explicit close = governed refusal). */
function nodeHello(credential: string, hello: Record<string, unknown>, via: "secret" | "token" = "secret"): Promise<{ welcome?: { nodeId?: string }; closeCode?: number }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + portSeq + "/node?" + via + "=" + encodeURIComponent(credential));
    const timer = setTimeout(() => { try { s.close(); } catch { /* noop */ } rejectPromise(new Error("node hello timeout")); }, 8000);
    let settled = false;
    s.on("open", () => { s.send(JSON.stringify({ type: "hello", ...hello })); });
    s.on("message", (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as { type?: string; nodeId?: string };
      if (m.type === "welcome") {
        settled = true; clearTimeout(timer);
        resolvePromise({ welcome: m });
        try { s.close(); } catch { /* noop */ }
      }
    });
    s.on("close", (code: number) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      resolvePromise({ closeCode: code });
    });
    s.on("error", (e: Error) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      rejectPromise(e);
    });
  });
}

/** Redeem a pairing code through the REAL /pair HTTP surface. */
async function redeem(code: string, name: string): Promise<{ deviceId: string; secret: string }> {
  const r = await fetch("http://127.0.0.1:" + portSeq + "/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, name }) });
  const j = (await r.json()) as { ok?: boolean; deviceId?: string; secret?: string; error?: string };
  assert.ok(j.ok, "pair redeem: " + JSON.stringify(j));
  return { deviceId: String(j.deviceId), secret: String(j.secret) };
}

/** Pair a device through the REAL host surfaces (pairing.create + /pair redeem). */
async function pair(scopes: string[], name: string): Promise<{ deviceId: string; secret: string }> {
  const c = await call("pairing.create", { kind: "remote", scopes });
  return redeem(String(c.code), name);
}

/** HOST-configured ambient watch on the EXISTING watch surface (the seam
 *  NEVER configures watches — only the host does). */
function hostConfigureWatch(kind: string, opts: { owner?: string; actions?: string[] } = {}): void {
  gw!.presence!.attention.configureWatch({
    watchId: "devambient:" + kind,
    ownerPrincipalId: opts.owner ?? "owner-w1",
    remit: ["read"],
    ...(opts.actions ? { actions: opts.actions } : {}),
    governed: true,
    bounds: { wakesPerDay: 50, cooldownMs: 0 },
  });
}

/** Open an /api WebSocket that answers every device-bound RPC (the REAL
 *  target of a device-to-device dispatch). */
function deviceResponder(secret: string, handler: (method: string, params: unknown) => unknown): Promise<WebSocket> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + portSeq + "/api?secret=" + encodeURIComponent(secret));
    s.on("open", () => { sockets.push(s); resolvePromise(s); });
    s.on("message", (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as { type?: string; id?: string; method?: string; params?: unknown };
      if (m.type !== "rpc:req" || typeof m.id !== "string") return;
      try { s.send(JSON.stringify({ type: "rpc:res", id: m.id, result: handler(String(m.method ?? ""), m.params) })); }
      catch { s.send(JSON.stringify({ type: "rpc:res", id: m.id, error: "responder failure" })); }
    });
    s.on("error", (e: Error) => rejectPromise(e));
  });
}

function auditText(q: string): string {
  try { return JSON.stringify(gw!.audit.tail({ q, limit: 300 })); } catch { return ""; }
}

/** The device effect settlement store (the REAL durable file: {records}). */
function settlementRecords(): Array<Record<string, unknown>> {
  const file = join(dir, "device-effect-settlement.json");
  if (!existsSync(file)) return [];
  const j = JSON.parse(readFileSync(file, "utf8")) as { records?: Array<Record<string, unknown>> };
  return Array.isArray(j.records) ? j.records : [];
}

// ============================================================================
// F-INT-W1 STEPS 1-5 — governed join + ambient presence + authorized ACT +
// audited device-to-device call.
// ============================================================================

test("F-INT-W1 (steps 1-5): the device joins under governed authority and exercises ambient presence over the EXISTING Presence Plane — pairing (secret hashed at rest), registration (named-scope capabilities, registration confers NOTHING), ambient event (runtime-stamped origin + dedup), wake ledger (PROPOSAL -> AUTHORIZED decision -> authorized ACT launch reservation), audited A->B call", async () => {
  // ---- rig: the REAL gateway over a REAL dataDir (bootstrap + restart, the
  // documented assembly boot). ----
  dir = tmp();
  fake = await providerHttp("w1-mission-done");
  seedGatewayFiles(dir, fake.url);
  portSeq += 1;
  gw = mkGateway(portSeq);
  await gw.start();
  await call("ordis.bootstrap", {});
  await gw!.stop();
  gw = null;
  portSeq += 1;
  gw = mkGateway(portSeq);
  await gw.start();
  // host-side seeding (the host role): the ambient ceiling input + the
  // HOST-configured watches (the seam NEVER owns a watch) + the HOST-seeded
  // objective (the accounting scope; the owner IS the firing logical owner
  // axis the mission is stamped with).
  gw.grants.grant("local", "read");
  gw.presence!.objectives.createObjective({
    objectiveId: "obj-w1-ambient",
    goal: "f001-w1 ambient follow-up",
    ownerPrincipalId: "admin",
    logicalOwnerPrincipalId: "admin",
    governed: true,
  });
  // the ambient.motion watch owner IS the firing logical owner axis (the
  // mission is stamped with it; the supervision owner scope resolves it).
  hostConfigureWatch("ambient.motion", { owner: "admin", actions: ["read"] });
  hostConfigureWatch("ambient.still", { actions: ["read"] });

  // ==========================================================================
  // STEP 1 — the host issues a ONE-TIME pairing code; the device redeems it
  // and becomes a PairedDevice with host-assigned scopes (secret HASHED at
  // rest — the raw secret is NEVER persisted).
  // ==========================================================================
  const pc = await call("pairing.create", { kind: "remote", scopes: ["read", "write"] });
  assert.ok(pc && typeof pc.code === "string" && pc.code.length > 0, "pairing.create refused");
  assert.match(String(pc.code), /^\d{6}$/, "the pairing code is a one-time 6-digit code");
  // the code record is durable BEFORE the redemption (one-time discipline).
  const codesFile = join(dir, "pairing", "codes.json");
  const codesBefore = JSON.parse(readFileSync(codesFile, "utf8")) as Array<{ code: string; usedBy?: string }>;
  assert.ok(codesBefore.some((c) => c.code === pc.code && c.usedBy === undefined), "the code is durable and unused before the redemption");
  devA = await redeem(String(pc.code), "f001-w1-device-a");
  // secret HASHED at rest: the raw secret NEVER appears in the durable file.
  const devicesFile = join(dir, "pairing", "devices.json");
  const devicesRaw = readFileSync(devicesFile, "utf8");
  assert.ok(!devicesRaw.includes(devA.secret), "the raw device secret is NEVER persisted (hashed at rest)");
  const recA = (JSON.parse(devicesRaw) as Array<Record<string, unknown>>).find((d) => d.id === devA.deviceId);
  assert.ok(recA, "the PairedDevice record exists");
  assert.match(String(recA.secretHash), /^[0-9a-f]{64}$/, "the secret is stored as a sha256 hash");
  assert.equal(recA.secret, undefined, "NO raw secret field in the durable record");
  assert.deepEqual(recA.scopes, ["read", "write"], "host-assigned scopes");
  assert.equal(recA.revokedAt, undefined);
  // ONE-TIME: a second redemption of the SAME code fails; the consumption is
  // durably recorded (the code was consumed BEFORE the materialization).
  await assert.rejects(redeem(String(pc.code), "replay"), /already used/);
  const codesAfter = JSON.parse(readFileSync(codesFile, "utf8")) as Array<{ code: string; usedBy?: string }>;
  assert.ok(codesAfter.some((c) => c.code === pc.code && c.usedBy === devA.deviceId), "the code consumption is durable");

  // ==========================================================================
  // STEP 2 — the device registers through the EXISTING registerDevice seam
  // and declares capabilities — each a NAMED scope checked against
  // SCOPE_FOR_METHOD and its grants; registration ALONE confers NOTHING.
  // ==========================================================================
  const welcome = await nodeHello(devA.secret, { name: "f001-w1-node-a", kind: "local", capabilities: ["fs.read", "monitor.status"] });
  assert.ok(welcome.welcome, "the /node registration through the registerDevice seam was accepted");
  assert.equal(welcome.welcome!.nodeId, devA.deviceId, "the registration identity IS the authenticated pairing id");
  // declaredCapabilities: a FROZEN SELECTOR (never a grant).
  const surfA = gw.governedDevices!.surfaceFor(devA.deviceId);
  assert.ok(surfA, "the governed surface exists for the CURRENT pairing");
  assert.deepEqual([...surfA!.declaredCapabilities], ["fs.read", "monitor.status"]);
  assert.ok(Object.isFrozen(surfA!.declaredCapabilities), "the declared capabilities are a frozen SELECTOR");
  // each declared capability maps through the EXISTING scope hierarchy:
  // the device RPC method of the capability is a NAMED SCOPE in
  // SCOPE_FOR_METHOD (the declaration is a selector; the mapped scope +
  // the grants are the gate).
  assert.equal(SCOPE_FOR_METHOD["device.fs.read"], "read");
  assert.equal(SCOPE_FOR_METHOD["monitor.status"], "read");
  assert.equal(SCOPE_FOR_METHOD["device.exec"], "admin", "a privileged method demands the admin scope");
  // registration ALONE confers NOTHING:
  // (a) an UNPAIRED registration is OBSERVABLE but ZERO governed operations.
  const ghost = await nodeHello(gw!.config.token, { deviceId: "f001-w1-ghost", name: "f001-w1-ghost", capabilities: ["exec"] }, "token");
  assert.ok(ghost.welcome, "the host-driven registration is observable");
  assert.equal(gw.governedDevices!.surfaceFor("f001-w1-ghost"), null, "an unpaired registration has NO governed surface");
  const admGhost = gw.governedDevices!.admitOperation("f001-w1-ghost", "devices.list");
  assert.equal(admGhost.ok, false, "an unpaired registration confers ZERO governed operations");
  // (b) a DECLARED capability NEVER substitutes authority: A (paired scopes
  // read+write) cannot device.exec (mapped "admin") — the declaration is a
  // selector, the scope + grant resolution is the gate.
  wsA = await deviceSocket(devA.secret);
  await assert.rejects(rpcOver(wsA, "device.exec", { deviceId: "local", command: "echo w1" }), /scope|admin/i, "a declared capability NEVER substitutes the mapped scope");

  // ==========================================================================
  // STEP 3 — the device emits an ambient event that lands in the event log
  // with origin.kind "device", trust paired_device, runtime-stamped deviceId
  // and a dedupKey; a RETRANSMISSION (same dedupKey) is deduplicated.
  // ==========================================================================
  // forged identity claims in the caller text (structurally IGNORED — the
  // origin is derived EXCLUSIVELY from the authenticated pairing context).
  const em = await rpcOver(wsA, "device.ambient.emit", {
    kind: "ambient.motion",
    occurrenceRef: "f001-w1-occ-a1",
    payload: { note: "w1 ambient" },
    // forged claims:
    deviceId: "f001-w1-ghost", trust: "operator", principalId: "admin", eventId: "forge-1", dedupKey: "forge-dedup",
  });
  assert.equal(em.status, "persisted", "the ambient event is persisted");
  assert.ok(em.eventId && em.dedupKey, "the event carries an eventId + a dedupKey");
  ambientEventA1Id = String(em.eventId);
  ambientDedupKeyA1 = String(em.dedupKey);
  // the event log provenance: runtime-stamped from the authenticated pairing.
  const evA = gw.presence!.eventLog.list().find((e) => e.eventId === ambientEventA1Id);
  assert.ok(evA, "the event landed in the EXISTING event log");
  assert.equal(evA!.schemaVersion, "presence-event-v1");
  assert.equal(evA!.origin.kind, "device");
  assert.equal(evA!.origin.trust, "paired_device");
  assert.equal(evA!.origin.deviceId, devA.deviceId, "the deviceId is runtime-stamped (the forged claim IGNORED)");
  assert.match(ambientDedupKeyA1, /^dea-/, "the dedupKey is bound to the authenticated identity + occurrence");
  assert.equal(evA!.governed, true);
  // the retransmission (same occurrence) is DEDUPLICATED — no second wake.
  const em2 = await rpcOver(wsA, "device.ambient.emit", { kind: "ambient.motion", occurrenceRef: "f001-w1-occ-a1", payload: { note: "w1 ambient" } });
  assert.equal(em2.status, "deduplicated", "the retransmission is deduplicated");
  assert.equal(em2.dedupKey, ambientDedupKeyA1);
  assert.equal(em2.wake?.fed ?? false, false, "NO second wake for a retransmission");
  assert.equal(gw.presence!.eventLog.list().filter((e) => e.eventId === ambientEventA1Id).length, 1, "NO second event");

  // ==========================================================================
  // STEP 4 — the event enters the wake ledger: the evaluation emits a
  // PROPOSAL, the Control Decision Gate commits an AUTHORIZED decision, and
  // ONLY the authorized ACT reserves a launch into governed execution — the
  // proposal ALONE launches NOTHING.
  // ==========================================================================
  // (a) the authorized chain (ambient.motion => ACT_PROPOSAL): the wake
  // crosses the FULL governed cycle via the SINGLE B-003 chain — the
  // INTEGRATED governed completion drives the SAME wake through the
  // verdict consumption + the governed launch (b003_execution ->
  // outcome_recorded). A reservation is NEVER presented as completed
  // execution.
  assert.equal(em.wake?.fed, true, "the event fed the EXISTING wake pipeline");
  assert.ok(em.completion, "the INTEGRATED governed completion is reported (the seam does NOT stop at the reservation)");
  assert.equal(em.completion!.ok, true, "the ambient wake crossed the FULL governed cycle: " + JSON.stringify(em.completion));
  assert.equal(em.completion!.stage, "launched");
  const rec = gw.presence!.ledger.list().find((w) => w.eventId === ambientEventA1Id);
  assert.ok(rec, "the wake is durably reserved in the EXISTING wake ledger");
  assert.equal(rec!.proposal?.kind, "ACT_PROPOSAL", "the evaluation emitted a PROPOSAL (durably committed as a proposal)");
  assert.equal(rec!.decision?.kind, "ACT");
  assert.equal(rec!.decision?.authorized, true, "the Control Decision Gate committed an AUTHORIZED decision");
  // the terminal state: for an ACT wake this PROVES b003_execution crossed
  // (the frozen transition rule: an ACT wake CANNOT record an outcome
  // without launch + execution).
  assert.equal(rec!.state, "outcome_recorded", "the wake crossed b003_execution -> outcome_recorded (NOT stop at the reservation)");
  assert.ok(rec!.launch?.missionId, "the authorized ACT carries the launch reservation (missionId)");
  ambientMissionId = String(rec!.launch!.missionId);
  // the mission identity is preserved: the reservation == the executed
  // mission (the completion carries the SAME identity — NO substitute).
  assert.equal(em.completion!.missionId, ambientMissionId, "the mission identity is preserved from the initial event (the launch reservation IS the executed mission)");
  // the PROPOSAL/decision/launch separation: the ledger record shows the
  // launch exists ONLY under the AUTHORIZED decision (the proposal alone
  // launched NOTHING — the refusal path is the f001-ambient-presence F-CE-04
  // witness: an unauthorized verdict is NEVER committed and launches NOTHING).
  assert.equal(rec!.decision!.launchBinding?.missionId, ambientMissionId);
  // the ledger outcome: the committed decision is CONSUMED (not merely recorded).
  const outA = gw.presence!.ledger.getOutcome(rec!.wakeId);
  assert.ok(outA, "the ledger outcome is recorded");
  assert.equal(outA!.observed, "succeeded", "the outcome follows the authoritative journal evidence BY VALUE");
  assert.equal(outA!.consumptionCompleted, true, "the committed decision is CONSUMED (the verdict consumption closed the wake)");
  // the B-003 journal: the mission is OPENED + CLOSED + stamped with the
  // HOST-CONFIGURED authority axis (the firing logical owner).
  const foldA = gw.presence!.missionFoldProbe(ambientMissionId);
  assert.equal(foldA.kind, "known", "the mission is OPENED in the B-003 journal (b003_execution crossed)");
  assert.equal((foldA as { status?: string }).status, "CLOSED", "the mission journal is CLOSED (the run finalized)");
  assert.equal((foldA as { principalId?: string }).principalId, "admin", "the mission is stamped with the HOST-CONFIGURED authority axis (the watch's persisted owner)");
  // the objective contribution BY VALUE.
  const contribA = gw.presence!.objectives.getContributions("obj-w1-ambient").find((c) => c.missionId === ambientMissionId);
  assert.ok(contribA, "the objective contribution is recorded BY VALUE");
  assert.equal(contribA!.outcome, "succeeded");
  // (b) the proposal-alone branch (ambient.still => IGNORE): the verdict
  // commits as an IGNORE decision and reserves NO launch; the completion
  // consumes the verdict through the non-ACT resolution shortcut.
  const emS = await rpcOver(wsA, "device.ambient.emit", { kind: "ambient.still", occurrenceRef: "f001-w1-occ-a2", payload: {} });
  assert.equal(emS.status, "persisted");
  assert.ok(emS.completion, "the governed completion is reported for the IGNORE verdict");
  assert.equal(emS.completion!.ok, true, "the authorized IGNORE closes the consumption: " + JSON.stringify(emS.completion));
  const recS = gw.presence!.ledger.list().find((w) => w.eventId === String(emS.eventId));
  assert.ok(recS, "the second occurrence entered the wake ledger");
  assert.equal(recS!.proposal?.kind, "IGNORE", "the evaluation emitted an IGNORE proposal");
  assert.equal(recS!.launch, undefined, "a non-ACT proposal reserves NO launch");
  assert.equal(recS!.state, "outcome_recorded", "the non-ACT verdict resolves through the resolution shortcut (decision_committed -> outcome_recorded)");

  // ==========================================================================
  // STEP 5 — the device invokes a tool on a SECOND device through the host
  // callDevice seam with a NON-EMPTY scope/grant intersection, AUDITED at
  // BOTH ends.
  // ==========================================================================
  devB = await pair(["read", "write"], "f001-w1-device-b");
  const welcomeB = await nodeHello(devB.secret, { name: "f001-w1-node-b", kind: "remote", capabilities: ["tools"] });
  assert.ok(welcomeB.welcome, "B registered through the registerDevice seam");
  wsB = await deviceResponder(devB.secret, (method) => { bTargetCalls += 1; return { echoed: method }; });
  // B offers the tool; the HOST grants the capability on the target (the
  // intersection input); B also emits its own occurrence (unwatched kind =>
  // durable evidence with NO wake — the restart phase retransmits it).
  gw.tools.offer(devB.deviceId, [{ name: "t1" }]);
  gw.grants.grant(devB.deviceId, "t1");
  const emB = await rpcOver(wsB, "device.ambient.emit", { kind: "ambient.unwatched", occurrenceRef: "f001-w1-occ-b1", payload: {} });
  assert.equal(emB.status, "persisted", "B's ambient event is durable evidence");
  assert.equal(emB.wake?.fed, false, "an unwatched kind triggers NO evaluation (durable EVIDENCE, fail closed)");
  occB1DedupKey = String(emB.dedupKey);
  // the A->B invocation: the NON-EMPTY intersection (A: write scope + B
  // grant t1) admits it; the dispatch reaches B; the success is AUDITED at
  // BOTH ends (never smoothed).
  bTargetCalls = 0;
  const callRes = await rpcOver(wsA, "device.tools.call", { deviceId: devB.deviceId, tool: "t1", args: { x: 1 } });
  assert.deepEqual(callRes, { echoed: "tool.invoke" }, "the dispatch REACHED the second device");
  assert.equal(bTargetCalls, 1);
  const govCallAudit = auditText("device.governed_call");
  assert.ok(govCallAudit.includes(devA.deviceId) && govCallAudit.includes(devB.deviceId), "the audit records BOTH ends");
  assert.ok(govCallAudit.includes("invoked"), "the success outcome is recorded (never smoothed)");
  // the effect settlement: a NON-IDEMPOTENT tool invocation carries the
  // durable guarantees (write-ahead intent + delivered settlement).
  const settlements = settlementRecords();
  assert.ok(settlements.length > 0, "the device effect settlement store exists");
  const settled = settlements.find((s) => s.callerDeviceId === devA.deviceId && s.targetDeviceId === devB.deviceId);
  assert.ok(settled, "the A->B effect carries a durable settlement record");
  assert.equal(settled!.state, "delivered");
  assert.equal(settled!.effectClass, "non_idempotent");
});

// ============================================================================
// F-INT-W1 STEPS 6-8 — supervision from a second surface + terminal durable
// revocation + the no-grant device refused at EVERY step.
// ============================================================================

test("F-INT-W1 (steps 6-8): the operator supervises the SAME mission state from a SECOND surface (READ-ONLY projection over DURABLE state, exhaustive source enumeration, no second context, no duplication); the revocation is terminal + durable; a second device WITHOUT grants is REFUSED at every step", async () => {
  assert.ok(gw && devA && devB && ambientMissionId, "the steps 1-5 prerequisite ran");
  const port = portSeq;

  // ---- the delegation target: the "local" registered device (the host role
  // seeds the local handler + the remit grants — the SAME pattern the
  // Tranche D/E witnesses use). ----
  gw.registry.register({ id: "local", name: "localbox", kind: "local", status: "connected", capabilities: ["fs.read", "fs.write"], conn: undefined, localHandler: async (method: string, params: unknown) => ({ ok: true, method, params }), meta: {}, connectedAt: Date.now(), lastSeen: Date.now() });
  gw.grants.grant("local", "fs.read");
  gw.grants.grant("local", "fs.write");
  // the SECOND admin surface (the supervision reads traverse it).
  const wsAdmin2 = new WebSocket("ws://127.0.0.1:" + port + "/api?token=" + gw.config.token);
  await new Promise<void>((resolvePromise, rejectPromise) => { wsAdmin2.on("open", () => resolvePromise()); wsAdmin2.on("error", rejectPromise); });
  sockets.push(wsAdmin2);

  // ==========================================================================
  // STEP 6 — from a SECOND surface, the operator supervises the SAME mission
  // state (exhaustive SupervisionSource enumeration) — no second context, no
  // duplication (READ-ONLY projection over DURABLE state).
  // ==========================================================================
  // (a) the POSITIVE projection control: the operator delegates a mission
  // through the REAL governed surface, waits for the settle, then supervises
  // it from the SAME second surface — the projection is a READ-ONLY view
  // over the DURABLE state (exhaustive source enumeration; the outcome
  // vocabulary never smooths uncertainty).
  const deleg = await call("ordis.delegate", { task: "f001-w1 supervised mission", idempotencyKey: "f001-w1-deleg-1", deadlineAt: Date.now() + 300_000 });
  assert.ok(deleg.ok, "the governed delegation was refused: " + JSON.stringify(deleg));
  delegatedMissionId = String(deleg.reference.missionId);
  delegatedAdmissionId = String(deleg.reference.admissionId);
  // bounded wait for the settle (the mission runs through the REAL governed
  // launch over the disclosed model-transport double).
  let settleState = "";
  for (let i = 0; i < 150; i++) {
    const st = await new Promise<any>((resolvePromise) => {
      const s = new WebSocket("ws://127.0.0.1:" + port + "/api?token=" + gw!.config.token);
      const id = "f001w1-st-" + Math.random().toString(36).slice(2);
      const timer = setTimeout(() => { try { s.close(); } catch { /* noop */ } resolvePromise(null); }, 5000);
      s.on("open", () => s.send(JSON.stringify({ type: "rpc:req", id, method: "ordis.status", params: { handle: delegatedAdmissionId } })));
      s.on("message", (raw: Buffer) => {
        const m = JSON.parse(String(raw)) as { type?: string; id?: string; result?: any };
        if (m.type !== "rpc:res" || m.id !== id) return;
        clearTimeout(timer); try { s.close(); } catch { /* noop */ }
        resolvePromise(m.result);
      });
      s.on("error", () => { clearTimeout(timer); resolvePromise(null); });
    });
    settleState = String(st?.value?.state ?? "");
    if (settleState === "RESOLVED" || settleState === "UNRESOLVED") break;
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.ok(settleState === "RESOLVED" || settleState === "UNRESOLVED", "the delegated mission settled (" + settleState + ")");
  const sessionsBefore = ((await call("sessions.list", {})) as unknown[]).length;
  const listBefore = JSON.stringify(await call("ordis.list", {}));
  const sup1 = await rpcOver(wsAdmin2, "ordis.supervise", { kind: "mission", id: delegatedMissionId });
  assert.ok(sup1.ok, "the supervision of the delegated mission succeeded: " + JSON.stringify(sup1));
  const supRes = sup1.result;
  assert.equal(validateSupervisionResult(supRes), null, "the SupervisionResult validates against the FROZEN contract");
  assert.equal(supRes.subject.id, delegatedMissionId);
  assert.ok(["journal", "ledger", "objectives", "contributions", "admission"].includes(supRes.source), "the source is one of the EXHAUSTIVE durable enumeration");
  assert.ok(supRes.outcome === undefined || ["succeeded", "failed", "indeterminate", "pending"].includes(supRes.outcome), "the outcome stays in the accepted vocabulary (never smoothed)");
  // NO second context, NO duplication: the supervision read is a SYNCHRONOUS
  // projection over durable state — it opens NO session, adds NO mission, and
  // a second read returns the SAME state.
  const sup2 = await rpcOver(wsAdmin2, "ordis.supervise", { kind: "mission", id: delegatedMissionId });
  assert.ok(sup2.ok);
  assert.equal(sup2.result.state, supRes.state, "the repeated read returns the SAME durable state");
  assert.equal(sup2.result.source, supRes.source);
  assert.equal(((await call("sessions.list", {})) as unknown[]).length, sessionsBefore, "the supervision read opened NO second context");
  assert.equal(JSON.stringify(await call("ordis.list", {})), listBefore, "NO duplication (the mission set is unchanged)");
  // (b) the ambient mission of step 4: the SAME ambient mission is
  // supervised through the ENTIRE cycle (initial event -> supervision +
  // durable outcome) — NO substitute mission. The mission crossed
  // b003_execution -> outcome_recorded (the journal + the ledger know it);
  // the supervision projection is a READ-ONLY view over that DURABLE state.
  const supAmbient = await rpcOver(wsAdmin2, "ordis.supervise", { kind: "mission", id: ambientMissionId });
  assert.ok(supAmbient.ok, "the supervision of the SAME ambient mission succeeded: " + JSON.stringify(supAmbient));
  const supAmbientRes = supAmbient.result;
  assert.equal(validateSupervisionResult(supAmbientRes), null, "the SupervisionResult validates against the FROZEN contract");
  assert.equal(supAmbientRes.subject.id, ambientMissionId, "the supervision subject IS the ambient mission (the SAME identity — NO substitute)");
  assert.ok(["journal", "ledger", "objectives", "contributions", "admission"].includes(supAmbientRes.source), "the source is one of the EXHAUSTIVE durable enumeration");
  assert.equal(supAmbientRes.state, "CLOSED", "the ambient mission journal is CLOSED (the durable outcome)");
  assert.equal(supAmbientRes.outcome, "succeeded", "the outcome is derived BY VALUE from the authoritative evidence (never smoothed)");
  // the fail-closed discipline is KEPT: a FABRICATED mission id (no durable
  // source knows it) is REFUSED — possession of the mission id authorizes
  // NOTHING (D-01d); the projection NEVER fabricates a state.
  const supFabricated = await rpcOver(wsAdmin2, "ordis.supervise", { kind: "mission", id: "presence-fabricated-000" });
  assert.equal(supFabricated.ok, false, "a fabricated mission supervision FAILS CLOSED (no durable source knows it)");
  assert.match(String(supFabricated.reason), /NO durable source knows|owner/i, "the refusal names the durable-source absence (no fabrication)");

  // ==========================================================================
  // STEP 7 — the operator REVOKES the device: every pending and subsequent
  // operation REFUSES (terminal, durable — revocation through the REAL
  // pairing.revoke; the secret is deleted).
  // ==========================================================================
  await call("pairing.revoke", { id: devA.deviceId });
  const recAfter = gw.pairing.get(devA.deviceId);
  assert.ok(recAfter?.revokedAt, "the revocation is durably represented (revokedAt)");
  assert.equal(recAfter?.secretHash, undefined, "the secret material is DELETED at revocation");
  const devicesRawAfter = readFileSync(join(dir, "pairing", "devices.json"), "utf8");
  assert.ok(!devicesRawAfter.includes(devA.secret), "the secret NEVER survives the revocation");
  assert.equal(gw.pairing.auth(devA.secret), undefined, "the old secret NEVER authenticates again");
  // every subsequent operation REFUSES — over the ALREADY-OPEN connection.
  await assert.rejects(rpcOver(wsA, "devices.list", {}), /REVOKED/);
  await assert.rejects(rpcOver(wsA, "device.ambient.emit", { kind: "ambient.motion", occurrenceRef: "f001-w1-occ-a3", payload: {} }), /REVOKED/);
  await assert.rejects(rpcOver(wsA, "device.tools.call", { deviceId: devB.deviceId, tool: "t1", args: {} }), /REVOKED/);
  // a reconnect NEVER recovers the authority (terminal).
  assert.equal(await deviceSocketProbe(devA.secret), false, "the revoked device is refused at the upgrade");
  assert.equal(gw.governedDevices!.lifecycleOf(devA.deviceId), "revoked");
  assert.equal(gw.governedDevices!.surfaceFor(devA.deviceId), null);
  // the verdict precision (4): the effect dispatched in step 5 ALREADY
  // settled (delivered) BEFORE the revocation — the revocation does NOT
  // retroactively cancel it; the settlement stays durable.
  const settlementsAfter = settlementRecords();
  assert.ok(settlementsAfter.some((s) => s.callerDeviceId === devA.deviceId && s.state === "delivered"), "the settled effect stays durable (settlement, not cancellation)");

  // ==========================================================================
  // STEP 8 — a SECOND device WITHOUT grants attempts the SAME operations and
  // is REFUSED at EVERY step (fail closed).
  // ==========================================================================
  const pcC = await call("pairing.create", { kind: "remote", scopes: ["read"] });
  devC = await redeem(String(pcC.code), "f001-w1-device-c");
  const wsC = await deviceSocket(devC.secret);
  await nodeHello(devC.secret, { name: "f001-w1-node-c", kind: "remote", capabilities: ["fs.read"] });
  const callsBeforeC = bTargetCalls;
  // (1) the A->B tool call (needs the write scope + the grant):
  await assert.rejects(rpcOver(wsC, "device.tools.call", { deviceId: devB.deviceId, tool: "t1", args: {} }), /scope|grant|authority/i);
  // (2) the ambient emit (needs the write scope):
  await assert.rejects(rpcOver(wsC, "device.ambient.emit", { kind: "ambient.motion", occurrenceRef: "f001-w1-occ-c1", payload: {} }), /scope/);
  // (3) the foreign grants.list (isolation BEFORE data acquisition):
  await assert.rejects(rpcOver(wsC, "grants.list", { deviceId: devB.deviceId }), /F-CE-12|isolation|refused/i);
  // (4) the unmapped method ("*" fail-closed):
  await assert.rejects(rpcOver(wsC, "ords.cancel", { admissionId: "x" }), /lacks scope/i);
  // (5) the admin method:
  await assert.rejects(rpcOver(wsC, "pairing.revoke", { id: devB.deviceId }), /scope|admin/i);
  // (6) the supervision of the host mission (owner scope):
  const supC = await rpcOver(wsC, "ordis.supervise", { kind: "mission", id: delegatedMissionId }).then((r) => r).catch(() => ({ ok: false, reason: "rpc refused" }));
  assert.equal(supC.ok, false, "the no-grant device is refused by the supervision surface too");
  // B received NOTHING from C (zero dispatch).
  assert.equal(bTargetCalls, callsBeforeC, "C NEVER reached the target device");
});

// ============================================================================
// F-INT-W1 — the RESTART phase: identities, dedup, scopes and revocations
// keep their guarantees (a REAL persistence round-trip: the stores + the
// gateway reopen from the SAME files).
// ============================================================================

test("F-INT-W1 (restart): after a REAL restart the identities, dedup, scopes and revocations keep their guarantees (the revoked device stays terminal; the dedupKey stays deduplicated; the scopes stay)", async () => {
  assert.ok(gw && devA && devB && devC && ambientEventA1Id && occB1DedupKey && ambientMissionId && delegatedMissionId, "the steps 1-8 prerequisite ran");
  // close every socket + stop the gateway.
  for (const s of sockets) { try { s.close(); } catch { /* noop */ } }
  sockets.length = 0;
  await gw!.stop();
  gw = null;
  // RESTART: a fresh gateway over the SAME files (the REAL persistence
  // round-trip).
  portSeq += 1;
  gw = mkGateway(portSeq);
  await gw.start();

  // identities + revocations MANTENGONO le garanzie:
  const recA = gw.pairing.get(devA.deviceId);
  assert.ok(recA?.revokedAt, "the revocation SURVIVES the restart (terminal)");
  assert.equal(recA?.secretHash, undefined, "the secret stays deleted");
  assert.equal(gw.pairing.auth(devA.secret), undefined, "the old secret stays dead");
  assert.equal(await deviceSocketProbe(devA.secret), false, "the revoked device stays refused at the upgrade");
  assert.equal(gw.governedDevices!.lifecycleOf(devA.deviceId), "revoked");
  assert.equal(gw.governedDevices!.surfaceFor(devA.deviceId), null);
  // scopes MANTENGONO:
  assert.deepEqual(gw.pairing.get(devB.deviceId)?.scopes, ["read", "write"], "B's scopes survive");
  assert.deepEqual(gw.pairing.get(devC.deviceId)?.scopes, ["read"], "C's scopes survive");
  // grants MANTENGONO:
  assert.ok(gw.grants.check(devB.deviceId, "t1"), "B's grant survives");
  // dedup MANTIENE le garanzie (cross-restart): B retransmits its phase-1
  // occurrence — the SAME device + SAME occurrence maps to the SAME dedupKey
  // => deduplicated (no second event, no second wake).
  const wsB2 = await deviceSocket(devB.secret);
  const emB2 = await rpcOver(wsB2, "device.ambient.emit", { kind: "ambient.unwatched", occurrenceRef: "f001-w1-occ-b1", payload: {} });
  assert.equal(emB2.status, "deduplicated", "the retransmission is deduplicated ACROSS the restart");
  assert.equal(emB2.dedupKey, occB1DedupKey, "the dedupKey is bound to the identity + occurrence (stable across restarts)");
  assert.equal(emB2.wake?.fed ?? false, false);
  // the event log + the wake ledger MANTENGONO:
  assert.ok(gw.presence!.eventLog.list().some((e) => e.eventId === ambientEventA1Id), "the step-3 event survives");
  const recRestart = gw.presence!.ledger.list().find((w) => w.eventId === ambientEventA1Id);
  assert.ok(recRestart, "the wake record survives");
  // the DURABLE OUTCOME survives the restart (the wake crossed
  // b003_execution -> outcome_recorded BEFORE the restart; the terminal
  // state + the outcome are durable).
  assert.equal(recRestart!.state, "outcome_recorded", "the terminal state (outcome_recorded) survives the restart");
  assert.equal(recRestart!.decision?.authorized, true);
  assert.equal(String(recRestart!.launch?.missionId), ambientMissionId, "the mission identity survives the restart");
  const outRestart = gw.presence!.ledger.getOutcome(recRestart!.wakeId);
  assert.ok(outRestart, "the ledger outcome survives the restart");
  assert.equal(outRestart!.observed, "succeeded", "the durable outcome survives the restart");
  assert.equal(outRestart!.consumptionCompleted, true);
  // the B-003 journal survives the restart (the mission identity is durable).
  const foldRestart = gw.presence!.missionFoldProbe(ambientMissionId);
  assert.equal(foldRestart.kind, "known", "the mission journal survives the restart");
  assert.equal((foldRestart as { status?: string }).status, "CLOSED");
  assert.equal((foldRestart as { principalId?: string }).principalId, "admin", "the mission stamp (the HOST-CONFIGURED authority axis) survives the restart");
  // the SUPERVISION of the SAME ambient mission survives the restart (the
  // READ-ONLY projection over the DURABLE state — the SAME mission identity,
  // NO substitute).
  const wsAdminR = new WebSocket("ws://127.0.0.1:" + portSeq + "/api?token=" + gw.config.token);
  await new Promise<void>((resolvePromise, rejectPromise) => { wsAdminR.on("open", () => resolvePromise()); wsAdminR.on("error", rejectPromise); });
  sockets.push(wsAdminR);
  const supRestart = await rpcOver(wsAdminR, "ordis.supervise", { kind: "mission", id: ambientMissionId });
  assert.ok(supRestart.ok, "the supervision of the SAME ambient mission survives the restart: " + JSON.stringify(supRestart));
  assert.equal(supRestart.result.subject.id, ambientMissionId, "the supervision subject IS the ambient mission (NO substitute)");
  assert.equal(supRestart.result.state, "CLOSED");
  assert.equal(supRestart.result.outcome, "succeeded");
  assert.equal(validateSupervisionResult(supRestart.result), null, "the SupervisionResult validates against the FROZEN contract");
  // the effect settlement MANTIENE:
  const settlementsRestart = settlementRecords();
  assert.ok(settlementsRestart.some((s) => s.callerDeviceId === devA.deviceId && s.targetDeviceId === devB.deviceId && s.state === "delivered"), "the delivered settlement survives");
  // the audit MANTIENE (both-ends call):
  const auditRestart = auditText("device.governed_call");
  assert.ok(auditRestart.includes(devA.deviceId) && auditRestart.includes(devB.deviceId));
  // C reconnects and is STILL refused (no write scope — fail closed).
  const wsC2 = await deviceSocket(devC.secret);
  await assert.rejects(rpcOver(wsC2, "device.ambient.emit", { kind: "ambient.motion", occurrenceRef: "f001-w1-occ-c2", payload: {} }), /scope/);
  // B (still paired + granted) keeps operating: a NEW occurrence persists.
  const emB3 = await rpcOver(wsB2, "device.ambient.emit", { kind: "ambient.unwatched", occurrenceRef: "f001-w1-occ-b2", payload: {} });
  assert.equal(emB3.status, "persisted", "the still-paired device keeps operating after the restart");
});