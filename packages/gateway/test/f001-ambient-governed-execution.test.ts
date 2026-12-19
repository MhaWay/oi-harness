// F-001 Tranche F — F-BC06 (AMBIENT_GOVERNED_EXECUTION_AND_CENTRAL_WITNESS_COMPLETENESS):
// the device ambient seam feeds the Presence Plane's INTEGRATED GOVERNED
// path. The witness below demonstrates, over the REAL Gateway + the REAL
// surfaces, that the ambient mission preserves the mission identity from
// the INITIAL EVENT through SUPERVISION + DURABLE OUTCOME: the wake crosses
// event_persisted -> wake_reserved -> evaluation_result -> decision_committed
// -> launch_reserved -> b003_execution -> outcome_recorded via the SINGLE
// B-003 execution chain. A reservation is NEVER presented as completed
// execution: the counterfactual witnesses (an UNBOUND proposal refused at
// the envelope; a SUSPENDED watch refused at the current-state gate) leave
// the wake where the pipeline left it and report the refusal EXPLICITLY.
//
// WITNESS DISCLOSURE (transport_doubles: DISCLOSE): the ONLY doubles are
// (1) the COGNITIVE-EVALUATION model provider (deterministic — the
// host-configurable EvaluationProvider seam) and (2) the MODEL-PROVIDER
// HTTP transport (the SAME controlled-transport double the Tranche D/E/F
// witnesses use, for the governed-mission chat). NO platform-API doubles.
// A doubled surface is NEVER presented as real-device or real-platform
// validation (real_platform_validation: NOT_PERFORMED; development-phase
// witness).
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { WebSocket } from "ws";
import { Gateway } from "../src/gateway.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";

// ============================================================================
// the rig (shared across the witness tests; node:test runs them sequentially)
// ============================================================================

const tmps: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "oh-f001-fr06-")); tmps.push(d); return d; };

let dir = "";
let gw: Gateway | null = null;
let fake: { url: string; close: () => void } | null = null;
let portSeq = 20050; // beyond every other f001 range (parallel-suite safe)
const sockets: WebSocket[] = [];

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
        res.end(JSON.stringify({ data: [{ id: "fr06model", max_model_len: 32768 }] }));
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
      respond("controlled-answer-fr06");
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
 *  double). The "ambient.motion" occurrence receives an ACT_PROPOSAL bound
 *  to the host-seeded objective (objectiveId + the PO-11 authoritative
 *  proposedEffects binding); the "ambient.unbound" occurrence receives an
 *  UNBOUND ACT_PROPOSAL (the envelope counterfactual: a mission WITHOUT a
 *  verifiable envelope is REFUSED — ZERO provider requests); the
 *  "ambient.still" occurrence receives an IGNORE (the non-ACT verdict
 *  consumption branch). */
function evalDouble(): { evaluate: (input: unknown) => unknown } {
  return {
    evaluate: (input: unknown): unknown => {
      const inp = input as { prompt?: string; event?: { kind?: string } };
      const blob = String(inp.prompt ?? "") + " " + String(inp.event?.kind ?? "");
      if (/ambient\.still/.test(blob)) {
        return { kind: "IGNORE", reason: "fr06 double: no action warranted for this occurrence", provider: "f001-fr06-evaluation-double" };
      }
      if (/ambient\.unbound/.test(blob)) {
        return { kind: "ACT_PROPOSAL", reason: "fr06 double: act without an objective binding", proposedMission: { task: "f001-fr06 unbound follow-up" }, provider: "f001-fr06-evaluation-double" };
      }
      return {
        kind: "ACT_PROPOSAL",
        reason: "fr06 double: act on the occurrence",
        proposedMission: { task: "f001-fr06 ambient follow-up", objectiveId: "obj-fr06-ambient", proposedEffects: ["effect:fr06-ambient-followup"] },
        provider: "f001-fr06-evaluation-double",
      };
    },
  };
}

function seedGatewayFiles(theDir: string, providerUrl: string) {
  const settings = {
    providers: [{
      id: "fr06prov",
      name: "fr06prov",
      baseUrl: providerUrl,
      models: [{ id: "fr06model", reasoningEfforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] }],
      extra: { configuredContextWindow: 32768 },
    }],
    default: { providerId: "fr06prov", modelId: "fr06model", effort: "none" },
  };
  writeFileSync(join(theDir, "settings.json"), JSON.stringify(settings));
  writeFileSync(join(theDir, "pairing.json"), JSON.stringify({ devices: [] }));
}

/** Construct the REAL governed gateway over the SAME dataDir (the opt-ins
 *  deviceGoverned + presenceGoverned ON — development_only_opt_in REQUIRED;
 *  the host/admin path is NEVER degraded). */
function mkGateway(port: number): Gateway {
  return new Gateway({
    port,
    host: "127.0.0.1",
    plugins: [],
    tls: "off",
    overlay: "off",
    token: "f001-fr06-token",
    presenceGoverned: true,
    presenceOwnerPrincipalId: "admin",
    presenceOwnerAuthorizations: ["read", "fs.read", "fs.write"],
    presencePrincipalPolicy: ["read", "fs.read", "fs.write"],
    // the HOST-configured ambient action ceiling (absent => REFUSE_ACT).
    presenceAmbientAllowedActions: ["read"],
    presenceMissionEnvelope: { inferences: 8 },
    // DISCLOSED transport-level double (the designed deterministic
    // accounting injection; the units under test are NEVER mocked):
    accountingAdapter: createDeterministicAccountingAdapter("exact", "f001-fr06-accounting"),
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
    const id = "f001fr06-" + Math.random().toString(36).slice(2);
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

/** RPC over an open device WebSocket. */
function rpcOver(ws: WebSocket, method: string, params: unknown): Promise<any> {
  return new Promise((resolvePromise, rejectPromise) => {
    const id = "f001fr06-" + Math.random().toString(36).slice(2);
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
 *  registration accepted through the EXISTING registerDevice seam). */
function nodeHello(credential: string, hello: Record<string, unknown>): Promise<{ welcome?: { nodeId?: string }; closeCode?: number }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + portSeq + "/node?secret=" + encodeURIComponent(credential));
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
      settled = true;
      resolvePromise({ closeCode: code });
    });
    s.on("error", (e: Error) => {
      if (settled) return;
      settled = true;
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
 *  NEVER configures watches — only the host does). The owner IS the
 *  firing logical owner axis the mission is stamped with. */
function hostConfigureWatch(kind: string, opts: { owner?: string; actions?: string[]; governed?: boolean } = {}): void {
  gw!.presence!.attention.configureWatch({
    watchId: "devambient:" + kind,
    ownerPrincipalId: opts.owner ?? "admin",
    remit: ["read"],
    ...(opts.actions ? { actions: opts.actions } : {}),
    governed: opts.governed !== false,
    bounds: { wakesPerDay: 50, cooldownMs: 0 },
  });
}

function auditText(q: string): string {
  try { return JSON.stringify(gw!.audit.tail({ q, limit: 300 })); } catch { return ""; }
}

/** Bring up a FRESH governed gateway + host seeding (the objective, the
 *  watches, the grants, the paired + registered device). Each witness test
 *  runs over its OWN gateway (no cross-test state). */
async function setUp(): Promise<{ dev: { deviceId: string; secret: string }; ws: WebSocket }> {
  dir = tmp();
  if (!fake) fake = await providerHttp("fr06-mission-done");
  seedGatewayFiles(dir, fake.url);
  portSeq += 1;
  gw = mkGateway(portSeq);
  await gw.start();
  // host-side seeding (the host role): the ambient ceiling input + the
  // HOST-configured watches + the HOST-seeded objective (the accounting
  // scope; the owner IS the firing logical owner axis).
  gw.grants.grant("local", "read");
  gw.presence!.objectives.createObjective({
    objectiveId: "obj-fr06-ambient",
    goal: "f001-fr06 ambient follow-up",
    ownerPrincipalId: "admin",
    logicalOwnerPrincipalId: "admin",
    governed: true,
  });
  hostConfigureWatch("ambient.motion", { actions: ["read"] });
  hostConfigureWatch("ambient.unbound", { actions: ["read"] });
  hostConfigureWatch("ambient.still", { actions: ["read"] });
  // the paired + registered device (the REAL surfaces).
  const dev = await pair(["read", "write"], "f001-fr06-device");
  const hello = await nodeHello(dev.secret, { name: "f001-fr06-node", kind: "local", capabilities: ["fs.read"] });
  assert.ok(hello.welcome, "the /node registration through the registerDevice seam was accepted");
  const ws = await deviceSocket(dev.secret);
  return { dev, ws };
}

// ============================================================================
// F-BC06-A — the FULL cycle: the ambient mission crosses
// b003_execution -> outcome_recorded; the mission identity is preserved
// from the INITIAL EVENT through the DURABLE OUTCOME; the launch binding
// rides the ACTUAL watch's owner/remit; the committed decision is CONSUMED.
// ============================================================================

test("F-BC06-A: the ambient mission crosses b003_execution -> outcome_recorded via the SINGLE B-003 chain — the mission identity is preserved from the initial event (a reservation is NEVER presented as completed execution)", async () => {
  const { ws } = await setUp();
  // the ambient emission: the wake pipeline reserves + evaluates + decides;
  // the INTEGRATED governed completion drives the SAME wake through the
  // verdict consumption + the governed launch (the SINGLE B-003 chain).
  const em = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.motion", occurrenceRef: "fr06-occ-1", payload: { note: "fr06" } });
  assert.equal(em.status, "persisted", "the ambient event is persisted");
  assert.equal(em.wake?.fed, true, "the event fed the EXISTING wake pipeline");
  assert.equal(em.wake?.accepted, true, "the wake pipeline committed an authorized decision");
  // the INTEGRATED governed completion: the wake crossed the FULL cycle.
  assert.ok(em.completion, "the INTEGRATED governed completion is reported (the seam does NOT stop at the reservation)");
  assert.equal(em.completion!.ok, true, "the wake crossed the FULL governed cycle: " + JSON.stringify(em.completion));
  assert.equal(em.completion!.stage, "launched");
  const missionId = String(em.completion!.missionId);
  assert.ok(missionId.length > 0, "the completion carries the mission identity");
  assert.equal(em.completion!.text, "fr06-mission-done", "the mission ran through the disclosed model-transport double");
  // the wake ledger: the terminal state is outcome_recorded — for an ACT
  // wake this PROVES b003_execution crossed (the frozen transition rule:
  // an ACT wake CANNOT record an outcome without launch + execution).
  const rec = gw!.presence!.ledger.list().find((w) => w.eventId === String(em.eventId));
  assert.ok(rec, "the wake is durably reserved in the EXISTING wake ledger");
  assert.equal(rec!.state, "outcome_recorded", "the wake crossed b003_execution -> outcome_recorded (NOT stop at the reservation)");
  assert.equal(rec!.decision?.kind, "ACT");
  assert.equal(rec!.decision?.authorized, true, "the Control Decision Gate committed an AUTHORIZED decision");
  // the mission identity is preserved: the reservation == the execution.
  assert.equal(rec!.launch?.missionId, missionId, "the mission identity is preserved (the launch reservation IS the executed mission — NO substitute)");
  assert.ok(rec!.decision?.launchBinding?.revalidationMarker, "the B3-4 revalidation marker is carried by the reservation");
  // the ledger outcome: the committed decision is CONSUMED (not merely recorded).
  const out = gw!.presence!.ledger.getOutcome(rec!.wakeId);
  assert.ok(out, "the ledger outcome is recorded");
  assert.equal(out!.observed, "succeeded", "the outcome follows the authoritative journal evidence BY VALUE");
  assert.equal(out!.consumptionCompleted, true, "the committed decision is CONSUMED (the verdict consumption closed the wake)");
  // the B-003 journal: the mission is OPENED + CLOSED (b003_execution crossed).
  const fold = gw!.presence!.missionFoldProbe(missionId);
  assert.equal(fold.kind, "known", "the mission is OPENED in the B-003 journal (b003_execution crossed)");
  assert.equal((fold as { status?: string }).status, "CLOSED", "the mission journal is CLOSED (the run finalized)");
  assert.equal((fold as { principalId?: string }).principalId, "admin", "the mission is stamped with the HOST-CONFIGURED authority axis (the firing logical owner — the watch's persisted owner)");
  // the objective contribution BY VALUE.
  const contribs = gw!.presence!.objectives.getContributions("obj-fr06-ambient");
  const contrib = contribs.find((c) => c.missionId === missionId);
  assert.ok(contrib, "the objective contribution is recorded BY VALUE");
  assert.equal(contrib!.outcome, "succeeded");
  // the audit trail (explicit; never smoothed).
  assert.ok(auditText("device.ambient.governed_completion").includes('"ok":true'), "the governed completion is audited ok");
  assert.ok(auditText("presence.wake_settlement.consumed").includes(rec!.wakeId), "the verdict consumption is audited");
  assert.ok(auditText("presence.launch.succeeded").includes(missionId), "the launch success is audited with the mission identity");
  // owner/remit: the launch binding rides the ACTUAL watch's persisted
  // owner + action scope (NOT the global ambientAllowedActions axis alone).
  const bindingAudit = auditText("presence.binding.derived");
  assert.ok(bindingAudit.includes('"ownerPrincipalId":"admin"'), "the launch binding is derived from the ACTUAL watch owner");
  assert.ok(bindingAudit.includes('"persistedActions":true'), "the launch binding carries the watch's persisted action scope (the remit — the derivation NEVER re-expands it)");
});

// ============================================================================
// F-BC06-A2 (COUNTERFACTUAL) — a reservation is NOT proof of execution: an
// UNBOUND ACT proposal (no objective => NO verifiable envelope) is REFUSED
// at the envelope BEFORE any provider request; the wake STAYS
// launch_reserved; the refusal is EXPLICIT + audited; the journal knows
// NOTHING (the mission is NEVER opened).
// ============================================================================

test("F-BC06-A2 (counterfactual): an UNBOUND ACT proposal is REFUSED at the envelope — the wake STAYS launch_reserved (a reservation is NOT execution; the refusal is explicit + audited; ZERO provider requests)", async () => {
  const { ws } = await setUp();
  const em = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.unbound", occurrenceRef: "fr06-occ-unbound-1", payload: {} });
  assert.equal(em.status, "persisted");
  assert.equal(em.wake?.fed, true, "the event fed the EXISTING wake pipeline");
  assert.equal(em.wake?.accepted, true, "the wake pipeline committed an authorized ACT decision (the launch reservation exists)");
  // the completion is EXPLICITLY refused (never smoothed into the wake feed outcome).
  assert.ok(em.completion, "the governed completion is reported");
  assert.equal(em.completion!.ok, false, "the UNBOUND launch is REFUSED at the envelope");
  assert.equal(em.completion!.stage, "envelope");
  assert.match(String(em.completion!.reason), /UNBOUND|envelope/i);
  // the wake STAYS launch_reserved (the decision + reservation are durable;
  // the EI-8 recovery owns the wake — it is NEVER presented as execution).
  const rec = gw!.presence!.ledger.list().find((w) => w.eventId === String(em.eventId));
  assert.ok(rec);
  assert.equal(rec!.state, "launch_reserved", "the wake STAYS at the reservation (a reservation is NOT execution)");
  assert.equal(rec!.decision?.authorized, true);
  assert.ok(rec!.launch?.missionId, "the launch reservation exists (authorized ACT)");
  // the journal knows NOTHING: the mission is NEVER opened.
  const fold = gw!.presence!.missionFoldProbe(String(rec!.launch!.missionId));
  assert.equal(fold.kind, "absent", "the mission is NEVER opened (the envelope refusal precedes ANY kernel construction / provider request)");
  // NO ledger outcome (the wake was NOT consumed).
  assert.equal(gw!.presence!.ledger.getOutcome(rec!.wakeId), null, "NO outcome is recorded for a refused launch");
  // the refusal is audited (explicit; never silent).
  assert.ok(auditText("presence.launch.refused_envelope").includes(rec!.wakeId), "the envelope refusal is audited with the wake identity");
});

// ============================================================================
// F-BC06-C (CURRENT STATE) — the event crosses the ACTUAL watch's
// CURRENT STATE: a SUSPENDED watch (operator-gated) refuses the completion
// (the wake STAYS launch_reserved); the RESUME re-arms the SAME identity
// discipline (a NEW occurrence crosses the FULL cycle).
// ============================================================================

test("F-BC06-C (current state): a SUSPENDED watch refuses the completion at the current-state gate (the wake STAYS launch_reserved); the RESUME re-arms the SAME discipline (a NEW occurrence crosses the FULL cycle)", async () => {
  const { ws } = await setUp();
  const watchId = "devambient:ambient.motion";
  // (1) the operator SUSPENDS the watch (the REAL attention surface).
  assert.equal(gw!.presence!.attention.suspendWatch(watchId), true, "the watch suspension is applied through the REAL attention surface");
  assert.equal(gw!.presence!.attention.getBoundsState(watchId).suspended, true);
  // (2) a NEW occurrence: the wake pipeline still reserves + decides, but
  // the completion REFUSES at the current-state gate.
  const em = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.motion", occurrenceRef: "fr06-occ-susp-1", payload: {} });
  assert.equal(em.status, "persisted");
  assert.equal(em.wake?.fed, true, "the event fed the EXISTING wake pipeline");
  assert.ok(em.completion, "the governed completion is reported");
  assert.equal(em.completion!.ok, false, "the SUSPENDED watch refuses the completion (the operator gate)");
  assert.equal(em.completion!.stage, "watch");
  assert.match(String(em.completion!.reason), /SUSPENDED/i);
  // the wake STAYS launch_reserved (the decision + reservation are durable;
  // the mission is NEVER opened; the EI-8 recovery owns the wake).
  const rec = gw!.presence!.ledger.list().find((w) => w.eventId === String(em.eventId));
  assert.ok(rec);
  assert.equal(rec!.state, "launch_reserved", "the wake STAYS at the reservation under suspension (NOT execution)");
  const fold = gw!.presence!.missionFoldProbe(String(rec!.launch!.missionId));
  assert.equal(fold.kind, "absent", "the mission is NEVER opened under suspension");
  assert.equal(gw!.presence!.ledger.getOutcome(rec!.wakeId), null, "NO outcome is recorded under suspension");
  // the refusal is audited (explicit; never silent).
  assert.ok(auditText("presence.wake_settlement.refused").includes(rec!.wakeId), "the current-state refusal is audited with the wake identity");
  // (3) the operator RESUMES the watch; a NEW occurrence crosses the FULL cycle.
  assert.equal(gw!.presence!.attention.unsuspendWatch(watchId), true, "the watch resume is applied through the REAL attention surface");
  const em2 = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.motion", occurrenceRef: "fr06-occ-resume-1", payload: {} });
  assert.equal(em2.status, "persisted");
  assert.ok(em2.completion, "the governed completion is reported after the resume");
  assert.equal(em2.completion!.ok, true, "after the resume the NEW occurrence crosses the FULL cycle: " + JSON.stringify(em2.completion));
  const rec2 = gw!.presence!.ledger.list().find((w) => w.eventId === String(em2.eventId));
  assert.ok(rec2);
  assert.equal(rec2!.state, "outcome_recorded", "the post-resume occurrence crosses b003_execution -> outcome_recorded");
  assert.equal(rec2!.launch?.missionId, String(em2.completion!.missionId), "the mission identity is preserved (the SAME wake identity discipline)");
  const fold2 = gw!.presence!.missionFoldProbe(String(rec2!.launch!.missionId));
  assert.equal(fold2.kind, "known", "the post-resume mission is OPENED in the B-003 journal");
});

// ============================================================================
// F-BC06-C (DECISION CONSUMPTION — NON-ACT BRANCH) — the verdict consumption
// is NOT ACT-only: an authorized IGNORE closes the consumption
// (decision_committed -> outcome_recorded, the non-ACT resolution
// shortcut); the committed decision is CONSUMED (never merely recorded).
// ============================================================================

test("F-BC06-C (decision consumption — non-ACT branch): an authorized IGNORE closes the consumption (decision_committed -> outcome_recorded); the committed decision is CONSUMED, never merely recorded", async () => {
  const { ws } = await setUp();
  const em = await rpcOver(ws, "device.ambient.emit", { kind: "ambient.still", occurrenceRef: "fr06-occ-still-1", payload: {} });
  assert.equal(em.status, "persisted");
  assert.equal(em.wake?.fed, true);
  assert.equal(em.wake?.accepted, true, "the verdict is accepted (durable record)");
  // the completion consumes the verdict (the non-ACT resolution shortcut).
  assert.ok(em.completion, "the governed completion is reported");
  assert.equal(em.completion!.ok, true, "the authorized IGNORE closes the consumption: " + JSON.stringify(em.completion));
  assert.equal(em.completion!.stage, "verdict");
  const rec = gw!.presence!.ledger.list().find((w) => w.eventId === String(em.eventId));
  assert.ok(rec);
  assert.equal(rec!.proposal?.kind, "IGNORE", "the evaluation emitted an IGNORE proposal");
  assert.equal(rec!.launch, undefined, "a non-ACT proposal reserves NO launch");
  assert.equal(rec!.state, "outcome_recorded", "the wake resolves through the non-ACT resolution shortcut (decision_committed -> outcome_recorded)");
  const out = gw!.presence!.ledger.getOutcome(rec!.wakeId);
  assert.ok(out, "the ledger outcome is recorded");
  assert.equal(out!.observed, "ignored", "the observed outcome is the DERIVED verdict (IGNORE => ignored)");
  assert.equal(out!.consumptionCompleted, true, "the committed decision is CONSUMED (the verdict consumption closed the wake)");
});