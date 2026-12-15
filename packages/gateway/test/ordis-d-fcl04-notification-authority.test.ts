// ordis-d-fcl04-notification-authority.test.ts -- D-FCL-04 NOTIFICATION
// AUTHORITY + CRASH-WINDOW RECOVERY + DURABLE RECEIPTS + AUTHORITATIVE
// COMPOSITION witness (work item D-FCL-04).
//
// The mandate: the runtime itself must NOTIFY the outcomes -- the
// destination must be AUTHORIZED (the existence of a session proves
// NOTHING: the destination must BELONG to the subscription principal via
// the host-derived context binding), the crash window between the
// reservation and the send must be RECOVERED conservatively (a delivery
// reserved at the previous interruption MAY have been performed =>
// delivery_uncertain; the automatic re-send is REFUSED -- NEVER a blind
// resend; the state is NEVER smoothed), the transport receipt must be
// DURABLE (the dedup + the acknowledgement survive the restart), and the
// whole sequence must be produced by the RUNTIME (notifyMissionOutcome:
// the trigger is derived ONLY from the REAL journal fold, the destination
// is HOST-DERIVED, the sourceEventId is DERIVED from the authoritative
// observation, the frozen lifecycle runs to completion).
//
//   NA-1  a FOREIGN session that EXISTS is REFUSED as a destination
//         (existence alone authorizes NOTHING); the refusal happens
//         BEFORE the enqueue (the state is untouched).
//   NA-2  the crash-window sweep: a delivery persisted in
//         delivery_reserved at STARTUP becomes delivery_uncertain
//         (ABSORBING; requires intervention); the send is REFUSED; the
//         correlation is STABLE across the crash and the uncertain state
//         is NEVER smoothed by a re-receive; the sweep is audited.
//   NA-3  the receipt is DURABLE (the sibling atomic JSON store): after
//         the restart the re-send is REFUSED (dedup) and the
//         acknowledgement SUCCEEDS through the durable transport-observed
//         evidence; the swept state survives the second restart.
//   NA-4  the AUTHORITATIVE composition: a REAL delegation (authenticated
//         RPC) resolves through the REAL journal; a mission NEVER observed
//         is NEVER notified; a missionId outside the subscription scope is
//         REFUSED; then notifyMissionOutcome derives the trigger
//         (CLOSED), the destination (the governed core context session),
//         the sourceEventId ("journal-outcome:<missionId>:CLOSED") and
//         runs the frozen lifecycle to the terminal delivered state; the
//         re-notification is REFUSED.
//
// WITNESS DISCIPLINE: the units under test are REAL (Gateway, RpcRouter,
// the presence plane, the S-B admission machine, MissionJournal, the
// collaboration/subscription/delivery stores, the principal context
// bindings, the REAL authenticated RPC surface). The ONLY doubles are
// TRANSPORT-LEVEL and DISCLOSED (routingProviderHttp -- the ONLY model
// fake, routing the MINION branch by the "[governed mission " marker the
// real seam emits; the deterministic accounting adapter; the controlled
// device localHandler). Outcomes are DERIVED from the REAL journal / the
// REAL admission state / the REAL stores. NO conditional skips. NO
// synthetic success evidence. NO test-constructed cognitive decisions.
// TEST FILE ONLY.
//
// Node --experimental-strip-types discipline: NO enums, NO namespaces, NO
// constructor parameter properties. Every wait is bounded.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { Gateway } from "../src/gateway.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";

// ============================================================================
// Helpers (the existing-witness rig pattern; transport doubles only)
// ============================================================================

const tmps: string[] = [];
function tmpDir(tag: string): string {
  const d = mkdtempSync(join(tmpdir(), "oi-fcl04-" + tag + "-"));
  tmps.push(d);
  return d;
}
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

type ScriptedResponse = { content?: string };

/** The CONTROLLED provider HTTP transport (the ONLY model fake; the SAME
 *  double the IW witnesses use). A request whose body carries the
 *  "[governed mission " marker (the EXACT task-message prefix the REAL
 *  launch seam emits into the minion session) is the MINION branch; every
 *  other request is a MAIN-session turn. */
function routingProviderHttp(opts: { minionResponse?: string } = {}) {
  const minionResponse = opts.minionResponse ?? "fcl04-minion-done";
  const requests: Array<{ body: string; isMinion: boolean; stream: boolean }> = [];
  return new Promise<{ url: string; close: () => void; requests: typeof requests }>((resolve) => {
    const srv = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const urlPath = req.url ?? "";
        if (/\/v1\/models\/?$/.test(urlPath)) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ data: [{ id: "d08rmodel", max_model_len: 32768 }] }));
          return;
        }
        if (/\/tokenize\/?$/.test(urlPath)) {
          const count = Math.max(1, Math.ceil(body.length / 4));
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ count }));
          return;
        }
        const isMinion = body.includes("[governed mission ");
        const stream = /"stream"\s*:\s*true/.test(body);
        requests.push({ body, isMinion, stream });
        const resp: ScriptedResponse = isMinion ? { content: minionResponse } : { content: "controlled-answer" };
        const message: Record<string, unknown> = { role: "assistant", content: resp.content ?? "controlled-answer" };
        try {
          if (!stream) {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ choices: [{ message, finish_reason: "stop" }] }));
            return;
          }
          res.writeHead(200, { "content-type": "text/event-stream" });
          const send = (o: string) => { res.write("data: " + o + "\n\n"); };
          send(JSON.stringify({ choices: [{ delta: { content: resp.content ?? "controlled-answer" } }] }));
          send(JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }));
          res.write("data: [DONE]\n\n");
          res.end();
        } catch { /* the client may be gone -- never throw in the responder */ }
      });
    });
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const url = "http://127.0.0.1:" + (typeof addr === "object" && addr ? addr.port : 0) + "/v1";
      resolve({ url, close: () => { try { srv.close(); } catch { /* noop */ } }, requests });
    });
  });
}

/** Seed the persisted gateway files (the existing-witness DAY pattern). */
function seedGatewayFiles(dir: string, providerUrl: string) {
  const settings = {
    providers: [{
      id: "d08rprov",
      name: "d08rprov",
      baseUrl: providerUrl,
      models: [{ id: "d08rmodel", reasoningEfforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] }],
      extra: { configuredContextWindow: 32768 },
    }],
    default: { providerId: "d08rprov", modelId: "d08rmodel", effort: "none" },
  };
  writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
  writeFileSync(join(dir, "pairing.json"), JSON.stringify({ devices: [] }));
}

/** The REAL Gateway + the controlled device transport + the REAL grants
 *  seeds (the SAME rig the D-FCL-01 witness uses). */
async function startGateway(dir: string, port: number) {
  const gw = new Gateway({
    port,
    host: "127.0.0.1",
    plugins: [],
    tls: "off",
    overlay: "off",
    token: "witness-token",
    presenceGoverned: true,
    presenceOwnerPrincipalId: "admin",
    presenceOwnerAuthorizations: ["fs.read", "fs.write"],
    presencePrincipalPolicy: ["fs.read", "fs.write"],
    presenceMissionEnvelope: { inferences: 8 },
    // DISCLOSED transport-level double (the DESIGNED deterministic
    // accounting injection; the units under test are NEVER mocked):
    accountingAdapter: createDeterministicAccountingAdapter("exact", "fcl04-deterministic-accounting"),
    ordisGoverned: true,
    ordisDelegationRemit: ["fs.read", "fs.write"],
  }, dir);
  gw.registry.register({
    id: "local",
    name: "fcl04-local",
    kind: "local",
    trusted: true,
    scopes: ["read", "write", "admin"],
    localHandler: () => ({ ok: true, output: "controlled-local-effect" }),
  });
  gw.grants.grant("local", "fs.read");
  gw.grants.grant("local", "fs.write");
  await gw.start();
  return { gw };
}

/** The authenticated HTTP RPC helper (the REAL authenticated surface). */
async function rpc(port: number, method: string, params: Record<string, unknown> = {}, token: string | null = "witness-token") {
  const headers: Record<string, string> = { "content-type": "application/json", connection: "close" };
  if (token) headers.authorization = "Bearer " + token;
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch("http://127.0.0.1:" + port + "/rpc", { method: "POST", headers, body: JSON.stringify({ method, params }) });
      const body = await res.json().catch(() => ({}));
      return { status: res.status, httpOk: Boolean(body && body.ok), result: body ? body.result : undefined, error: body ? body.error : undefined };
    } catch (err) {
      lastErr = err;
      const code = (err as { cause?: { code?: string } })?.cause?.code ?? (err as { code?: string })?.code ?? "";
      if (code !== "ECONNRESET" && code !== "ECONNREFUSED" && code !== "EPIPE") throw err;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw lastErr;
}

/** Bootstrap (fresh install) + restart recovery => a WORKING governed
 *  gateway over the SAME dataDir (the documented F-1 procedure). */
async function bootGoverned(dir: string, port: number, fake: Awaited<ReturnType<typeof routingProviderHttp>>) {
  seedGatewayFiles(dir, fake.url);
  let rig = await startGateway(dir, port);
  await rpc(port, "ordis.bootstrap");
  await rig.gw.stop();
  rig = await startGateway(dir, port);
  return rig;
}

/** Bounded wait (the file MUST NOT hang): poll until pred or throw. */
async function boundedWait<T>(fn: () => T | null, pred: (v: T) => boolean, timeoutMs: number, label: string): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v !== null && v !== undefined && pred(v)) return v;
    if (Date.now() - t0 >= timeoutMs) throw new Error("boundedWait timeout (" + timeoutMs + "ms): " + label);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** The bounded wait for an admission's authoritative state (read through
 *  the REAL integration). */
async function awaitAdmissionState(gw: Gateway, admissionId: string, pred: (state: string, view: Record<string, unknown>) => boolean, timeoutMs: number, label: string) {
  return boundedWait(
    () => {
      const v = gw.ordis!.getStatus(admissionId, "admin") as { ok: boolean; value?: Record<string, unknown> };
      if (!v.ok || !v.value) return null;
      return { state: String(v.value.state ?? ""), view: v.value };
    },
    (v) => pred(v.state, v.view),
    timeoutMs,
    label,
  );
}

/** Audit assertion helper (defensive over the tail shape). */
function auditHas(gw: Gateway, q: string, substr: string): boolean {
  try {
    const t = gw.audit.tail({ q, limit: 200 }) as unknown;
    const arr: unknown[] = Array.isArray(t)
      ? t
      : Array.isArray((t as { events?: unknown[] })?.events)
        ? (t as { events?: unknown[] }).events
        : Array.isArray((t as { entries?: unknown[] })?.entries)
          ? (t as { entries?: unknown[] }).entries
          : [];
    return arr.length > 0 && arr.some((e) => JSON.stringify(e).includes(substr));
  } catch {
    return false;
  }
}

// ============================================================================
// NA-1 + NA-2 + NA-3 -- destination attribution, crash-window recovery,
// durable receipts (PORT 19646; two restarts over the SAME dataDir).
// ============================================================================

test("D-FCL-04/NA-1..NA-3: the destination EXISTENCE authorizes NOTHING (the foreign session REFUSES); the crash-window delivery is swept to delivery_uncertain (NEVER a blind resend; NEVER smoothed; audited); the transport receipt is DURABLE (the dedup + the acknowledgement survive the restart)", async (t) => {
  const dir = tmpDir("na123");
  const PORT = 19646;
  const fake = await routingProviderHttp();
  let gw: Gateway | null = null;
  t.after(async () => { try { if (gw) await gw.stop(); } catch { /* already stopped */ } fake.close(); rmSync(dir, { recursive: true, force: true }); });
  let rig = await bootGoverned(dir, PORT, fake);
  gw = rig.gw;
  let integration = gw.ordis!;

  // ---- NA-1: the destination is AUTHORIZED by BELONGING, not existence --
  const ctx = integration.ensurePrincipalContext("admin");
  assert.ok(ctx.ok, "the principal context is bound: " + (ctx.ok ? "" : ctx.reason));
  const coreSessionId = ctx.ok ? ctx.value.coreContextSessionId : "";
  assert.ok(coreSessionId && gw.sessions.get(coreSessionId), "the governed core context session is REAL (the persisted binding)");
  const foreign = gw.sessions.create("fcl04-foreign", undefined);
  const sub1 = integration.subscribeToMission({ principalId: "admin", scope: { objectiveId: "fcl04-obj-1" }, triggerStates: ["outcome_recorded"] });
  assert.equal(sub1.state, "active", "the subscription is created ACTIVE");
  const rec1 = integration.receiveNotificationEvent({ subscriptionId: sub1.subscriptionId, sourceEventId: "fcl04-evil-1", destinationRef: "session:" + foreign.id, missionId: "fcl04-m1" });
  integration.reserveDelivery(rec1.deliveryId);
  const sn1 = integration.sendNotification(rec1.deliveryId);
  assert.equal(sn1.ok, false, "BYPASS: a FOREIGN session that EXISTS is REFUSED as a destination (existence alone authorizes NOTHING; D-FCL-04)");
  assert.match(String(sn1.ok ? "" : sn1.reason), /does NOT belong/);
  assert.equal(integration.deliveries.get(rec1.deliveryId)?.state, "delivery_reserved", "the refusal happens BEFORE the enqueue (the state is UNTOUCHED)");

  // ---- NA-2: the crash-window recovery sweep (R-8/EI-8(c)) --------------
  const sub2 = integration.subscribeToMission({ principalId: "admin", scope: { objectiveId: "fcl04-obj-2" }, triggerStates: ["outcome_recorded"] });
  const dest2 = "session:" + coreSessionId;
  const rec2 = integration.receiveNotificationEvent({ subscriptionId: sub2.subscriptionId, sourceEventId: "fcl04-crash", destinationRef: dest2, missionId: "fcl04-m2" });
  integration.reserveDelivery(rec2.deliveryId);
  assert.equal(integration.deliveries.get(rec2.deliveryId)?.state, "delivery_reserved", "the crash-window delivery is RESERVED (the previous runtime is interrupted here -- the send MAY have been performed)");
  // the interruption: the runtime goes down with the delivery RESERVED.
  await gw.stop();
  // the re-built runtime over the SAME dataDir (the documented recovery):
  rig = await startGateway(dir, PORT);
  gw = rig.gw;
  integration = gw.ordis!;
  assert.equal(integration.deliveries.get(rec2.deliveryId)?.state, "delivery_uncertain", "the STARTUP sweep marks the reserved delivery UNCERTAIN (it MAY have been performed -- the automatic re-send is REFUSED; recovery/intervention; NEVER a blind resend)");
  assert.equal(integration.deliveryRequiresIntervention(rec2.deliveryId), true, "the uncertain delivery REQUIRES intervention (frozen: delivery_uncertain is ABSORBING)");
  const sn2 = integration.sendNotification(rec2.deliveryId);
  assert.equal(sn2.ok, false, "BYPASS: the swept delivery is REFUSED (no blind resend across the crash)");
  assert.match(String(sn2.ok ? "" : sn2.reason), /NO valid reservation/);
  // the correlation is STABLE across the crash (CF-D04) and the uncertain
  // state is NEVER smoothed by a re-receive:
  const rec2b = integration.receiveNotificationEvent({ subscriptionId: sub2.subscriptionId, sourceEventId: "fcl04-crash", destinationRef: dest2, missionId: "fcl04-m2" });
  assert.equal(rec2b.deliveryId, rec2.deliveryId, "the re-receive returns the SAME deliveryId (the correlation survives the crash)");
  assert.equal(integration.deliveries.get(rec2.deliveryId)?.state, "delivery_uncertain", "the re-receive NEVER smooths the uncertain state back (the frozen transition table is ABSORBING)");
  assert.ok(auditHas(gw, "ordis.notify.recovery_sweep", rec2.deliveryId), "the sweep is audited (ordis.notify.recovery_sweep)");

  // ---- NA-3: the receipt is DURABLE (the dedup + the ack survive) ------
  const rec3 = integration.receiveNotificationEvent({ subscriptionId: sub2.subscriptionId, sourceEventId: "fcl04-receipt", destinationRef: dest2, missionId: "fcl04-m2" });
  integration.reserveDelivery(rec3.deliveryId);
  const sn3 = integration.sendNotification(rec3.deliveryId);
  assert.equal(sn3.ok, true, "the reserved delivery to the AUTHORIZED destination sends: " + (sn3.ok ? "" : sn3.reason));
  const receiptsFile = join(dir, "ordis", "collab", "ordis-transport-receipts.json");
  assert.ok(existsSync(receiptsFile), "the transport receipt is DURABLE (the sibling atomic JSON store -- NOT in-memory only)");
  const receiptsRaw = readFileSync(receiptsFile, "utf-8");
  assert.ok(receiptsRaw.includes(rec3.deliveryId), "the receipt file names the delivery (the evidence is durable BEFORE any restart)");
  // the SECOND restart: the dedup + the acknowledgement must survive:
  await gw.stop();
  rig = await startGateway(dir, PORT);
  gw = rig.gw;
  integration = gw.ordis!;
  const sn3dup = integration.sendNotification(rec3.deliveryId);
  assert.equal(sn3dup.ok, false, "BYPASS: the re-send is REFUSED across the restart (the DEDUP receipt is DURABLE -- no unjustified duplication)");
  assert.equal(integration.deliveries.get(rec3.deliveryId)?.state, "sent", "the refused re-send leaves the state UNCHANGED (no duplication side effect)");
  const a3 = integration.acknowledgeNotification(rec3.deliveryId);
  assert.equal(a3.ok, true, "the acknowledgement SUCCEEDS after the restart (the transport-observed evidence is durable): " + (a3.ok ? "" : a3.reason));
  assert.equal(integration.deliveries.get(rec3.deliveryId)?.state, "acknowledged", "the delivery reaches 'acknowledged' post-restart (the receipt correlates to the SINGLE delivery)");
  // the swept state SURVIVES the second restart (NEVER smoothed):
  assert.equal(integration.deliveries.get(rec2.deliveryId)?.state, "delivery_uncertain", "the crash-window sweep state SURVIVES the second restart (NEVER smoothed)");
  assert.ok(auditHas(gw, "ordis.notify.sent", rec3.deliveryId), "the send is audited (ordis.notify.sent)");
});

// ============================================================================
// NA-4 -- the AUTHORITATIVE composition (real delegate -> REAL journal ->
// runtime-derived notification). PORT 19647.
// ============================================================================

test("D-FCL-04/NA-4: the runtime produces the outcome notification itself -- a REAL delegation resolves through the REAL journal, then notifyMissionOutcome derives the trigger (CLOSED), the destination (the governed core context session) and the sourceEventId ('journal-outcome:<missionId>:CLOSED') and runs the frozen lifecycle to the terminal delivered state; a mission NEVER observed and a missionId outside the scope are NEVER notified; a delivered subscription NEVER re-notifies", async (t) => {
  const dir = tmpDir("na4");
  const PORT = 19647;
  const fake = await routingProviderHttp();
  let gw: Gateway | null = null;
  t.after(async () => { try { if (gw) await gw.stop(); } catch { /* already stopped */ } fake.close(); rmSync(dir, { recursive: true, force: true }); });
  const rig = await bootGoverned(dir, PORT, fake);
  gw = rig.gw;
  const integration = gw.ordis!;

  // the principal context (the host-derived destination anchor):
  const ctx = integration.ensurePrincipalContext("admin");
  assert.ok(ctx.ok, "the principal context is bound: " + (ctx.ok ? "" : ctx.reason));
  const dest = "session:" + (ctx.ok ? ctx.value.coreContextSessionId : "");

  // BYPASS: a mission NEVER observed in the journal is NEVER notified (the
  // trigger is journal-derived ONLY -- a caller-asserted trigger state
  // authorizes NOTHING):
  const subNever = integration.subscribeToMission({ principalId: "admin", scope: { missionId: "fcl04-never-mission" }, triggerStates: ["outcome_recorded"] });
  const notifNever = integration.notifyMissionOutcome(subNever.subscriptionId, "fcl04-never-mission");
  assert.equal(notifNever.ok, false, "BYPASS: a mission NEVER observed in the journal is NEVER notified");
  assert.match(String(notifNever.ok ? "" : notifNever.reason), /journal|observed/i);

  // the REAL delegation through the REAL authenticated RPC surface:
  const delegateRes = await rpc(PORT, "ordis.delegate", { task: "fcl04 authoritative outcome notification", idempotencyKey: "fcl04-na4-key-1" });
  assert.equal(delegateRes.httpOk, true, "the delegation RPC is accepted");
  const resObj = delegateRes.result as { ok?: boolean; reference?: { missionId?: string; admissionId?: string }; code?: string } | undefined;
  assert.equal(resObj?.ok, true, "the delegation is accepted by the admission machine: " + JSON.stringify(delegateRes.result));
  const missionId = resObj?.reference?.missionId ?? "";
  const admissionId = resObj?.reference?.admissionId ?? "";
  assert.ok(missionId && admissionId, "the runtime returns the mission + admission identities (runtime-derived)");

  // the authoritative terminal state (the REAL journal fold):
  await awaitAdmissionState(gw, admissionId, (state) => state === "RESOLVED" || state === "UNRESOLVED", 30000, "the NA-4 delegation resolves");
  const st = gw.ordis!.getStatus(admissionId, "admin") as { ok: boolean; value?: Record<string, unknown> };
  assert.ok(st.ok && st.value && st.value.state === "RESOLVED", "the delegation RESOLVES (the evidence-derived outcome; the journal reaches the terminal state)");

  // the subscription for the REAL mission (host surface):
  const sub4 = integration.subscribeToMission({ principalId: "admin", scope: { missionId }, triggerStates: ["outcome_recorded"] });
  assert.equal(sub4.state, "active", "the subscription is created ACTIVE");

  // BYPASS: a missionId OUTSIDE the subscription scope is REFUSED (the
  // scope is verified by the REAL store):
  const notifScope = integration.notifyMissionOutcome(sub4.subscriptionId, "fcl04-other-mission");
  assert.equal(notifScope.ok, false, "BYPASS: a missionId outside the subscription scope is REFUSED");
  assert.match(String(notifScope.ok ? "" : notifScope.reason), /scope|NOT/i);

  // THE COMPOSITION: the runtime derives the trigger, the destination and
  // the sourceEventId and runs the frozen lifecycle:
  const notif = integration.notifyMissionOutcome(sub4.subscriptionId, missionId);
  assert.equal(notif.ok, true, "the runtime composes the authoritative outcome notification: " + (notif.ok ? "" : (notif as { reason?: string }).reason));
  const v = notif.ok ? notif.value : undefined;
  assert.ok(v, "the composition returns the delivery evidence");
  assert.equal(v?.observedState, "CLOSED", "the observed journal state is the REAL fold state (CLOSED)");
  assert.match(v?.receipt ?? "", /^enqueue:/, "the receipt attests the ENQUEUE (local acceptance) -- NEVER user reading");
  const rec = integration.deliveries.get(v?.deliveryId ?? "");
  assert.ok(rec, "the delivery record is DURABLE (the composed identity)");
  assert.equal(rec?.destinationRef, dest, "the destination IS the principal's OWN governed core context session (host-derived; existence alone authorizes NOTHING)");
  assert.equal(rec?.sourceEventId, "journal-outcome:" + missionId + ":CLOSED", "the sourceEventId is DERIVED from the authoritative observation (NOT caller-constructed)");
  assert.equal(rec?.missionId, missionId, "the delivery correlates to the REAL mission");
  assert.equal(rec?.state, "acknowledged", "the frozen lifecycle ran to completion (receive -> reserve -> pre-send gate -> transport-observed acknowledgement)");
  assert.ok(auditHas(gw, "ordis.notify.sent", rec?.deliveryId ?? ""), "the send is audited (ordis.notify.sent)");
  assert.ok(auditHas(gw, "ordis.notify.acknowledged", rec?.deliveryId ?? ""), "the acknowledgement is audited (ordis.notify.acknowledged)");
  assert.ok(auditHas(gw, "ordis.notify.outcome_delivered", missionId), "the composition is audited (ordis.notify.outcome_delivered)");

  // TERMINAL: the delivered subscription NEVER re-evaluates and NEVER
  // re-notifies (no unjustified duplication; CF-D04/D-INT-4):
  assert.equal(integration.subscriptions.evaluateTrigger(sub4.subscriptionId, { missionId }).triggered, false, "a delivered subscription NEVER evaluates a new trigger");
  const notif2 = integration.notifyMissionOutcome(sub4.subscriptionId, missionId);
  assert.equal(notif2.ok, false, "BYPASS: a delivered subscription NEVER re-notifies (the terminal state is consulted)");
  const gateAfter = integration.subscriptions.deliveryGate(sub4.subscriptionId, { triggerState: "outcome_recorded" });
  assert.equal(gateAfter.ok, false, "BYPASS: a delivered subscription NEVER re-delivers (delivered is TERMINAL)");
  // BYPASS: the SAME deliveryId cannot re-send (the DEDUP receipt is DURABLE):
  const snDup = integration.sendNotification(v?.deliveryId ?? "");
  assert.equal(snDup.ok, false, "BYPASS: a re-send of the SAME deliveryId is REFUSED (dedup)");
  assert.equal(integration.deliveries.get(v?.deliveryId ?? "")?.state, "acknowledged", "the refused re-send leaves the state UNCHANGED");
});
