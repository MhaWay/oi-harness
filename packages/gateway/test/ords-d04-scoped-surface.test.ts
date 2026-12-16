// D-W04 (REV-D-001-04) — REQUIREMENTS 2, 3, 4.
//
// REQUIREMENT 2 (D-N12 BEFORE DATA ACQUISITION): the governed-operations
// gate (PrincipalContextBindingStore.assertActive — ordis-identity) and the
// scoped-surface control are enforced on the governed path BEFORE any
// model-context data acquisition: a REVOKED / runtime-UNRESOLVABLE principal
// is refused at the context gate — NO admission record is created and the
// governed launch seam (the model data-acquisition point) is NEVER reached.
// An ACTIVE principal proceeds. Existing enforcement is never removed.
//
// REQUIREMENT 3 (SCOPED_NON_ADMIN_API): the Ordis READ surface (status /
// list / reference / supervision) is reachable by an AUTHENTICATED paired
// device — scoped to the HOST-DERIVED principal (the device's own governed
// work ONLY; another principal's data is refused). UNMAPPED ords.* methods
// (delegate / bootstrap / subscribe / ...) keep the "*" fail-closed
// ADMIN-ONLY discipline. Unauthenticated callers get NOTHING.
//
// REQUIREMENT 4 (NO INDISCRIMINATE ADMIN): admin is NEVER blanket-assigned
// — the Ordis principal derives from the runtime AuthCtx ONLY (admin token
// => "admin"; paired device => its deviceId). A device paired with an ADMIN
// pairing scope does NOT obtain the "admin" principal: it still sees ONLY
// its own governed work (no escalation, no admin capability conferred).
//
// PROVES (REAL stores + REAL OrdisIntegration + REAL PresenceGateway +
// REAL Gateway HTTP surface — the unit under test is NEVER mocked; the
// chat bridge stands in ONLY for the provider transport, exactly like the
// existing wired rigs):
//   2a a REVOKED principal is refused at the context gate — zero governed
//      launches, zero admission records;
//   2b a runtime-UNRESOLVABLE principal is refused (orphan rule) — zero
//      governed launches;
//   2c an ACTIVE principal proceeds — the governed launch fires EXACTLY
//      ONCE through the REAL seam with the per-invocation durable hook;
//   2d the supervision projection gate refuses a REVOKED principal;
//   3  the scoped non-admin READ surface over the REAL HTTP RPC path
//      (scope gate + owner scoping + unmapped-method admin-only +
//      unauthenticated denial);
//   4  no admin escalation (admin-scope device sees ONLY its own work;
//      the admin principal path sees its own; opt-OFF => every ords
//      handler refuses).
//
// TEST FILE ONLY — no production file is touched. Node
// --experimental-strip-types discipline: NO enums, NO namespaces, NO
// constructor parameter properties.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GrantsStore, SessionsStore } from "@o-harness/core";
import { OrdisIntegration } from "../src/ordis-integration.ts";
import { PresenceGateway } from "../src/presence-gateway.ts";
import { AssistantIdentityStore } from "../src/ordis-identity.ts";
import { requireFullDurableHook, type DurableBoundaryHook } from "../src/core/durable-kernel.ts";
import { Gateway } from "../src/gateway.ts";

const tmps: string[] = [];
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });
function tmpDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmps.push(d);
  return d;
}

async function waitForCalls(rig: { calls: unknown[] }, n: number, timeoutMs = 8000): Promise<unknown> {
  const t0 = Date.now();
  for (;;) {
    if (rig.calls.length >= n) return rig.calls[rig.calls.length - 1];
    if (Date.now() - t0 >= timeoutMs) throw new Error("waitForCalls timeout: wanted " + n + ", got " + rig.calls.length);
    await new Promise((r) => setTimeout(r, 10));
  }
}

// ----------------------------------------------------------------------------
// Part A harness — the REAL-wired rig (same construction as the existing
// wired rigs): REAL GrantsStore + REAL SessionsStore + REAL PresenceGateway
// (developmentOnly) + REAL OrdisIntegration. The chat bridge drives the
// mission lifecycle through the REAL kernel hook (the wiring NEVER
// pre-opens the mission). TWO-STAGE construction over the SAME stores:
// stage A bootstraps the identity; stage B drives.
// ----------------------------------------------------------------------------
function wiredRig(dir: string, opts: { isPrincipalResolvable?: (p: string) => boolean } = {}) {
  const grants = new GrantsStore(join(dir, "grants"));
  grants.grant("local", "fs.read");
  grants.grant("local", "fs.write");
  const sessions = new SessionsStore(join(dir, "sessions"));
  const calls: Array<{ sessionId: string; message: string; principalId?: string }> = [];
  const chatBridge = async (sessionId: string, message: string, chatOpts: { durableHook?: unknown; principalId?: string; signal?: AbortSignal } = {}): Promise<{ text: string }> => {
    const hook = chatOpts && chatOpts.durableHook ? (chatOpts.durableHook as DurableBoundaryHook) : null;
    // The governed chat MUST arrive with the per-invocation durable hook —
    // the model data-acquisition seam is only reached THROUGH the gate.
    if (!hook) throw new Error("the governed chat arrived WITHOUT the per-invocation durable hook");
    requireFullDurableHook(hook);
    const mm = /\[governed mission ([^\]]+)\]/.exec(String(message));
    const missionId = mm ? mm[1] : "";
    hook.openMission?.({ principalId: chatOpts.principalId, sessionId });
    hook.commitPreActivityBudget?.("cognitive");
    hook.checkpointCognitive?.({ turnCount: 1, turnsCompleted: 1 });
    calls.push({ sessionId, message: String(message), principalId: chatOpts.principalId });
    hook.closeMission?.("completed");
    return { text: "governed mission " + missionId + " completed" };
  };
  // D-RG05: the host-side authoritative resolver -- the SAME lazy wiring
  // the Gateway assembly uses (the durable admission record + the
  // ownership correspondence are re-verified AT THE SEAM).
  let integrationRef: OrdisIntegration | null = null;
  const presence = new PresenceGateway({
    dataDir: dir,
    grants,
    chat: chatBridge,
    principalId: "p-w1",
    ownerAuthorizations: ["fs.read", "fs.write"],
    principalPolicy: ["fs.read", "fs.write"],
    admissionResolver: (missionId: string) => (integrationRef ? integrationRef.admissionRecordFor(missionId) : null),
    // D-RG01-R: the MANDATORY mission envelope -- the rig wiring carries
    // the envelope the governed launch accounts for (the launch REFUSES
    // UNFUNDED without it; the WAKE path's envelope check is COMPOSED
    // into the launch). Wiring-only adaptation: every assertion is
    // PRESERVED.
    missionEnvelope: { inferences: 16 },
    developmentOnly: true,
  });
  const auditNotes: Array<{ event: string; meta?: Record<string, unknown> }> = [];
  const audit = { note: (event: string, meta?: Record<string, unknown>) => { auditNotes.push({ event, meta }); } };
  const integrationOpts = {
    enabled: true,
    dataDir: dir,
    sessions,
    audit,
    grants,
    presence,
    ownerAuthorizations: ["fs.read", "fs.write"],
    principalPolicy: ["fs.read", "fs.write"],
    delegationRemit: ["fs.read", "fs.write"],
    ...(opts.isPrincipalResolvable ? { isPrincipalResolvable: opts.isPrincipalResolvable } : {}),
  };
  const stageA = new OrdisIntegration(integrationOpts);
  const boot = stageA.bootstrapIdentity();
  assert.equal(boot.ok, true, "identity bootstrap: " + (boot.ok ? "" : boot.reason));
  const integration = new OrdisIntegration(integrationOpts);
  integrationRef = integration;
  return { grants, sessions, presence, calls, auditNotes, integration };
}// ----------------------------------------------------------------------------
// 2a — a REVOKED principal is refused at the context gate (BEFORE any
//      model-context data acquisition)
// ----------------------------------------------------------------------------
test("D-W04/2a: a REVOKED principal is refused at the governed-operations gate — NO admission record, the governed launch seam (model data acquisition) is NEVER reached", async () => {
  const dir = tmpDir("oi-d04-2a-");
  const rig = wiredRig(dir);
  const integration = rig.integration;

  // The principal gets its context, then is REVOKED (terminal — CF-D02).
  const ctx = integration.ensurePrincipalContext("p-rev");
  assert.equal(ctx.ok, true, "context created: " + (ctx.ok ? "" : ctx.reason));
  const revoked = integration.principalBindings.revoke("p-rev", { revokedBy: "admin", authorityRef: "d04-2a" });
  assert.equal(revoked.ok, true, "revocation: " + (revoked.ok ? "" : revoked.reason));

  // The delegate path is REFUSED at the context gate (D-N12 / D-INT-2).
  const res = await integration.delegate("p-rev", { task: "the refused work", idempotencyKey: "d04-2a-k" });
  assert.equal(res.ok, false, "the revoked principal is REFUSED");
  assert.equal(res.ok ? "" : res.code, "d001_principal_unbound");

  // NO model-context data acquisition: the governed launch seam (the chat
  // bridge standing in for the provider transport) was NEVER reached.
  assert.equal(rig.calls.length, 0, "zero governed launches for a revoked principal");
  // NO admission record was created for the principal.
  const listed = integration.listMissions("p-rev");
  assert.equal(listed.ok, true);
  assert.equal(listed.ok ? listed.value.length : -1, 0, "no admission record for the revoked principal");
});

// ----------------------------------------------------------------------------
// 2b — a runtime-UNRESOLVABLE principal is refused (orphan rule)
// ----------------------------------------------------------------------------
test("D-W04/2b: a runtime-UNRESOLVABLE principal is refused (CF-D02 orphan rule) — the governed launch seam is NEVER reached", async () => {
  const dir = tmpDir("oi-d04-2b-");
  const rig = wiredRig(dir, { isPrincipalResolvable: (p) => p === "p-w1" });
  const integration = rig.integration;

  const res = await integration.delegate("p-x", { task: "the orphaned work", idempotencyKey: "d04-2b-k" });
  assert.equal(res.ok, false, "the unresolvable principal is REFUSED (fail closed; never silently re-bound)");
  assert.equal(res.ok ? "" : res.code, "d001_principal_unbound");
  assert.equal(rig.calls.length, 0, "zero governed launches for an unresolvable principal");
  const listed = integration.listMissions("p-x");
  assert.equal(listed.ok, true);
  assert.equal(listed.ok ? listed.value.length : -1, 0);
});

// ----------------------------------------------------------------------------
// 2c — an ACTIVE principal proceeds (the gate passes ONLY the active
//      principal; the launch fires through the REAL seam)
// ----------------------------------------------------------------------------
test("D-W04/2c: an ACTIVE principal proceeds — the governed launch fires EXACTLY ONCE through the REAL seam with the per-invocation durable hook (the data-acquisition point is BEHIND the gate)", async () => {
  const dir = tmpDir("oi-d04-2c-");
  const rig = wiredRig(dir);
  const integration = rig.integration;

  const res = await integration.delegate("p-w1", { task: "the admitted work", idempotencyKey: "d04-2c-k" });
  assert.equal(res.ok, true, "the active principal is ADMITTED: " + (res.ok ? "" : res.code + " " + res.reason));
  assert.ok(res.reference.admissionId);
  assert.ok(res.reference.missionId);

  // The governed launch (model data acquisition) fired — EXACTLY ONCE —
  // through the REAL seam; the chat bridge asserted the per-invocation
  // durable hook on arrival.
  await waitForCalls(rig, 1);
  assert.equal(rig.calls.length, 1, "the governed launch fired EXACTLY ONCE");

  // The admission record is listed for the owner principal.
  const listed = integration.listMissions("p-w1");
  assert.equal(listed.ok, true);
  assert.ok(listed.ok && listed.value.some((v) => v.missionId === res.reference.missionId));
});

// ----------------------------------------------------------------------------
// 2d — the supervision projection gate refuses a REVOKED principal
// ----------------------------------------------------------------------------
test("D-W04/2d: the supervision projection gate refuses a REVOKED principal (the governed-operations gate covers the supervision reads too)", async () => {
  const dir = tmpDir("oi-d04-2d-");
  const rig = wiredRig(dir);
  const integration = rig.integration;

  const ctx = integration.ensurePrincipalContext("p-sup");
  assert.equal(ctx.ok, true, "context created: " + (ctx.ok ? "" : ctx.reason));
  // An agent binding owned by the principal (for the subject).
  const workerSession = integration.ensurePrincipalContext("p-sup-worker-session-holder");
  assert.ok(workerSession.ok);
  const agentBind = integration.agentBindings.bind({
    agentId: "ordis-agent-d04-2d",
    ownerPrincipalId: "p-sup",
    sessionId: workerSession.ok ? workerSession.value.coreContextSessionId : "",
    authorityCeiling: ["fs.read"],
  });
  assert.equal(agentBind.ok, true, "agent binding: " + (agentBind.ok ? "" : agentBind.reason));

  const revoked = integration.principalBindings.revoke("p-sup", { revokedBy: "admin", authorityRef: "d04-2d" });
  assert.equal(revoked.ok, true, "revocation: " + (revoked.ok ? "" : revoked.reason));

  // The supervision read is REFUSED for the revoked principal (the
  // projection's checkActive gate — the governed-operations gate).
  const sup = integration.supervise({ kind: "agent", id: "ordis-agent-d04-2d" }, "p-sup");
  assert.equal(sup.ok, false, "the supervision read is REFUSED for the revoked principal");
  assert.equal(rig.calls.length, 0, "no governed launch from the supervision path");
});// ----------------------------------------------------------------------------
// Part B — the REAL Gateway HTTP RPC surface (scoped non-admin access +
// no indiscriminate admin assignment)
// ----------------------------------------------------------------------------
let gwPort = 19361;

async function scopedGateway(dir: string, opts: { ords?: boolean } = {}) {
  // TWO-STAGE host flow (the SAME discipline as the wired rigs): the
  // assistant identity must EXIST at OrdisIntegration construction (the
  // governed delegation path FAILS CLOSED on an absent identity — it is
  // NEVER auto-created from a caller string). Pre-seed the identity with
  // the REAL stores before the Gateway construction.
  if (opts.ords !== false) {
    const preSessions = new SessionsStore(dir);
    const anchor = preSessions.create("d04 core anchor", undefined, "core");
    const preIdentity = new AssistantIdentityStore({ dataDir: join(dir, "ordis"), sessions: preSessions });
    const created = preIdentity.createIdentity({ assistantId: "ordis", coreSessionId: anchor.id });
    assert.equal(created.ok, true, "identity pre-seed: " + (created.ok ? "" : created.reason));
  }
  const port = gwPort++;
  const gw = new Gateway({
    port,
    host: "127.0.0.1",
    plugins: [],
    tls: "off",
    overlay: "off",
    ...(opts.ords === false ? {} : {
      presenceGoverned: true,
      ordisGoverned: true,
      presenceOwnerAuthorizations: ["fs.read"],
      presencePrincipalPolicy: ["fs.read"],
      ordisDelegationRemit: ["fs.read"],
    }),
  }, dir);
  await gw.start();
  // The host's standing grant (the SAME configuration surface as the wired
  // rigs): acquireAuthority reads ALL grants (AUTH-03) => the AU-5
  // intersection is non-empty for the configured capability.
  gw.grants.grant("local", "fs.read");
  return { dir, gw, base: "http://127.0.0.1:" + String(port) };
}

async function httpRpc(base: string, method: string, params: unknown, secret?: string): Promise<{ status: number; body: any }> {
  const q = secret ? "?secret=" + encodeURIComponent(secret) : "";
  const res = await fetch(base + "/rpc" + q, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ method, params }),
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

async function httpPair(base: string, code: string, name: string): Promise<{ status: number; body: any }> {
  const res = await fetch(base + "/pair", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, name }),
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

// ----------------------------------------------------------------------------
// 3 — the scoped non-admin READ surface (REAL HTTP path)
// ----------------------------------------------------------------------------
test("D-W04/3: the scoped non-admin READ surface — an authenticated paired device reads ONLY its own governed work; unmapped ords.* methods stay ADMIN-ONLY; unauthenticated callers get NOTHING", async () => {
  const dir = tmpDir("oi-d04-3-");
  const { gw, base } = await scopedGateway(dir);
  try {
    assert.ok(gw.ordis, "the D-001 surface is constructed (opt-ON)");
    // Bootstrap the identity through the admin path.
    const boot = await gw.rpc.call("ordis.bootstrap", {}, { admin: true }) as { ok: boolean; reason?: string };
    assert.equal(boot.ok, true, "bootstrap: " + (boot.ok ? "" : boot.reason));

    // Pair a READ-scoped device and a NO-scope device (the REAL pairing flow).
    const readCode = gw.pairing.createCode({ scopes: ["read"] });
    const readPair = await httpPair(base, readCode.code, "read-device");
    assert.equal(readPair.status, 200, "pairing (read device): " + JSON.stringify(readPair.body));
    const readDeviceId = String(readPair.body.deviceId);
    const readSecret = String(readPair.body.secret);
    const noCode = gw.pairing.createCode({ scopes: [] });
    const noPair = await httpPair(base, noCode.code, "noscope-device");
    assert.equal(noPair.status, 200, "pairing (no-scope device): " + JSON.stringify(noPair.body));
    const noScopeSecret = String(noPair.body.secret);

    // Host-driven: the device's OWN governed work + the admin's work.
    const devCtx = gw.ordis!.ensurePrincipalContext(readDeviceId);
    assert.equal(devCtx.ok, true, "device context: " + (devCtx.ok ? "" : devCtx.reason));
    const devRes = await gw.ordis!.delegate(readDeviceId, { task: "the device governed work", idempotencyKey: "d04-3-dev" });
    assert.equal(devRes.ok, true, "device work admitted: " + (devRes.ok ? "" : devRes.code + " " + devRes.reason));
    const admRes = await gw.ordis!.delegate("admin", { task: "the admin governed work", idempotencyKey: "d04-3-adm" });
    assert.equal(admRes.ok, true, "admin work admitted: " + (admRes.ok ? "" : admRes.code + " " + admRes.reason));

    // (a) ords.list — the READ-scoped device sees ONLY its OWN work.
    const listR = await httpRpc(base, "ordis.list", {}, readSecret);
    assert.equal(listR.status, 200, "the scoped READ surface is reachable: " + JSON.stringify(listR.body).slice(0, 200));
    assert.equal(listR.body.ok, true);
    assert.equal(listR.body.result.ok, true);
    const devMissions = (listR.body.result.value as Array<{ missionId: string }>).map((v) => v.missionId);
    assert.ok(devMissions.includes(devRes.reference.missionId), "the device sees ITS OWN work");
    assert.ok(!devMissions.includes(admRes.reference.missionId), "the device NEVER sees the admin's work");

    // (b) ords.status — own admission readable; another principal's REFUSED.
    const stOwn = await httpRpc(base, "ordis.status", { handle: devRes.reference.admissionId }, readSecret);
    assert.equal(stOwn.status, 200);
    assert.equal(stOwn.body.result.ok, true, "own status: " + JSON.stringify(stOwn.body.result).slice(0, 200));
    const stOther = await httpRpc(base, "ordis.status", { handle: admRes.reference.admissionId }, readSecret);
    assert.equal(stOther.status, 200);
    assert.equal(stOther.body.result.ok, false, "another principal's admission is REFUSED");
    assert.equal(stOther.body.result.code, "d001_scope");

    // (c) ords.getreference — the device's OWN reference.
    const refOwn = await httpRpc(base, "ordis.getreference", { handle: devRes.reference.admissionId }, readSecret);
    assert.equal(refOwn.status, 200);
    assert.equal(refOwn.body.result.ok, true);
    assert.equal(refOwn.body.result.value.missionId, devRes.reference.missionId);

    // (d) ords.supervise — the device supervises ITS OWN mission.
    const supOwn = await httpRpc(base, "ordis.supervise", { kind: "mission", id: devRes.reference.missionId }, readSecret);
    assert.equal(supOwn.status, 200);
    assert.equal(supOwn.body.result.ok, true, "own-mission supervision: " + JSON.stringify(supOwn.body.result).slice(0, 300));

    // (e) UNMAPPED ords.* methods stay ADMIN-ONLY (the "*" fail-closed
    // discipline stands for delegate/bootstrap/subscribe/...).
    const delDev = await httpRpc(base, "ordis.delegate", { task: "x", idempotencyKey: "d04-3-x" }, readSecret);
    assert.equal(delDev.status, 403, "ordis.delegate stays ADMIN-ONLY for devices");
    assert.equal(delDev.body.ok, false);
    assert.match(String(delDev.body.error), /lacks scope/);
    const denyEvents = gw.audit.tail({ q: "scope.deny", limit: 50 });
    assert.ok(denyEvents.some((e) => String((e.meta as { method?: string })?.method) === "ordis.delegate"), "the scope denial is audited");

    // (f) a device WITHOUT the read scope gets NOTHING on the READ surface.
    const listNo = await httpRpc(base, "ordis.list", {}, noScopeSecret);
    assert.equal(listNo.status, 403, "a no-scope device is refused (fail closed)");
    assert.match(String(listNo.body.error), /lacks scope/);

    // (g) UNAUTHENTICATED callers get NOTHING.
    const listUn = await httpRpc(base, "ordis.list", {});
    assert.equal(listUn.status, 401);
  } finally {
    await gw.stop();
  }
});

// ----------------------------------------------------------------------------
// 4 — NO INDISCRIMINATE ADMIN: the principal derives from the runtime
//     AuthCtx ONLY; an ADMIN pairing scope NEVER escalates the Ordis
//     principal to "admin"
// ----------------------------------------------------------------------------
test("D-W04/4: admin is NEVER blanket-assigned — an ADMIN-pairing-scoped device still gets the DEVICE principal (its own work ONLY; no escalation; admin-only RPCs stay closed)", async () => {
  const dir = tmpDir("oi-d04-4-");
  const { gw, base } = await scopedGateway(dir);
  try {
    assert.ok(gw.ordis, "the D-001 surface is constructed (opt-ON)");
    const boot = await gw.rpc.call("ordis.bootstrap", {}, { admin: true }) as { ok: boolean };
    assert.equal(boot.ok, true, "bootstrap");

    // The admin's own governed work (the ADMIN token path => "admin").
    const admRes = await gw.ordis!.delegate("admin", { task: "the admin governed work", idempotencyKey: "d04-4-adm" });
    assert.equal(admRes.ok, true, "admin work admitted: " + (admRes.ok ? "" : admRes.code + " " + admRes.reason));

    // A device paired with an ADMIN pairing scope.
    const code = gw.pairing.createCode({ scopes: ["admin"] });
    const pair = await httpPair(base, code.code, "admin-scope-device");
    assert.equal(pair.status, 200, "pairing: " + JSON.stringify(pair.body));
    const secret = String(pair.body.secret);

    // The READ surface is reachable (the admin pairing scope satisfies the
    // read tier) — but the ORDIS PRINCIPAL is the DEVICE's (host-derived):
    // the admin's work is INVISIBLE (no escalation, no admin capability).
    const list = await httpRpc(base, "ordis.list", {}, secret);
    assert.equal(list.status, 200, "the read tier is satisfied by the pairing scope: " + JSON.stringify(list.body).slice(0, 200));
    assert.equal(list.body.result.ok, true);
    const visible = (list.body.result.value as Array<{ missionId: string }>).map((v) => v.missionId);
    assert.ok(!visible.includes(admRes.reference.missionId), "the admin's work is NEVER visible to a device principal (no escalation)");

    // Even the admin pairing scope does NOT reach the admin-only RPCs.
    const del = await httpRpc(base, "ordis.delegate", { task: "x", idempotencyKey: "d04-4-x" }, secret);
    assert.equal(del.status, 403, "the admin-only RPCs stay closed to devices");

    // The ADMIN token path sees its OWN work (the "admin" principal).
    const admList = await gw.rpc.call("ordis.list", {}, { admin: true }) as { ok: boolean; value?: Array<{ missionId: string }> };
    assert.equal(admList.ok, true);
    assert.ok((admList.value ?? []).some((v) => v.missionId === admRes.reference.missionId), "the admin principal sees its own work");
  } finally {
    await gw.stop();
  }
});

// ----------------------------------------------------------------------------
// opt-OFF baseline — every ords handler refuses; nothing is constructed
// ----------------------------------------------------------------------------
test("D-W04/opt-off: with the D-001 opt-OFF, gw.ordis stays null and EVERY ords handler refuses (bit-identical baseline)", async () => {
  const dir = tmpDir("oi-d04-off-");
  const { gw } = await scopedGateway(dir, { ords: false });
  try {
    assert.equal(gw.ordis, null, "nothing is constructed with the opt-OFF");
    await assert.rejects(() => gw.rpc.call("ordis.list", {}, { admin: true }), /opt-in is OFF/);
    await assert.rejects(() => gw.rpc.call("ordis.bootstrap", {}, { admin: true }), /opt-in is OFF/);
    await assert.rejects(() => gw.rpc.call("ordis.supervise", { kind: "mission", id: "x" }, { admin: true }), /opt-in is OFF/);
  } finally {
    await gw.stop();
  }
});