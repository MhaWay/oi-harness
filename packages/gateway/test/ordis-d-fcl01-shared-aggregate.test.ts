// ords-d-fcl01-shared-aggregate.test.ts -- D-FCL-01 SHARED-AGGREGATE
// FUNDING witness (work item D-FCL-01).
//
// The mandate: "conservare gli objective operativi individuali, ma
// finanziarli attraverso un limite aggregato preesistente, condiviso e
// verificabile. Riutilizzare il percorso C-001 per envelope validation,
// accounting, PO-11 e bookend." The witness proves the RUNTIME ITSELF
// funds the work through the EXISTING shared aggregate bounds layer (the
// SAME durable PresenceInitiativeBounds primitive the wake path reserves
// against — existing_primitives_reuse; NO new accounting architecture):
//
//   SA-1  a delegation born from the REAL authenticated RPC surface is
//         FUNDED through the shared aggregate: the reservation record
//         correlates the objective + the mission + the host principal
//         (durable BEFORE the provider call); a NEW objective (a NEW
//         idempotency key => a NEW independent objective) can NEVER
//         obtain NEW budget — the second launch is REFUSED as UNFUNDED
//         (the admission goes UNRESOLVED, a DURABLE refusal record is
//         left, ZERO provider requests for the unfunded work), and a
//         RESTART never re-credits the aggregate (periods are monotonic).
//   SA-2  the C-001 BOOKEND is composed at the delegation seam: the
//         contribution outcome is DERIVED from the authoritative journal
//         evidence by the runtime (role "primary"; verifiedEffects stay
//         empty), the mutative claim is released ONLY through the unified
//         evidence-derived rule, and the shared-aggregate slot occupancy
//         is recovered (termination asserted; the budget is NEVER
//         refunded).
//   BYP.  model-supplied governance fields (objectiveId / principalId /
//         accountingBinding / proposedEffects) confer NOTHING: the
//         runtime-derived identity survives an ATTACK-parameterised
//         delegation across the restart.
//
// WITNESS DISCIPLINE: the units under test are REAL (Gateway, the
// presence plane, the ObjectiveRuntime store, the shared bounds store,
// the S-B admission machine, MissionJournal, the REAL authenticated RPC
// surface). The ONLY doubles are TRANSPORT-LEVEL and DISCLOSED
// (routingProviderHttp — the ONLY model fake, routing the MINION branch
// by the "[governed mission " marker the real seam emits; the
// deterministic accounting adapter; the controlled device localHandler).
// Outcomes are DERIVED from the REAL journal / the REAL admission state
// / the REAL stores. NO conditional skips. NO synthetic success evidence.
// TEST FILE ONLY.
//
// Node --experimental-strip-types discipline: NO enums, NO namespaces, NO
// constructor parameter properties. Every wait is bounded.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync, readdirSync } from "node:fs";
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
  const d = mkdtempSync(join(tmpdir(), "oi-fcl01-" + tag + "-"));
  tmps.push(d);
  return d;
}

type ScriptedResponse = { content?: string; tool_calls?: Array<{ name: string; args: Record<string, unknown> }> };

/** The CONTROLLED provider HTTP transport (the ONLY model fake; the SAME
 *  double the IW witnesses use). A request whose body carries the
 *  "[governed mission " marker (the EXACT task-message prefix the REAL
 *  launch seam emits into the minion session) is the MINION branch; every
 *  other request is a MAIN-session turn. */
function routingProviderHttp(opts: { script?: ScriptedResponse[]; minionResponse?: string } = {}) {
  const script = [...(opts.script ?? [])];
  const minionResponse = opts.minionResponse ?? "fcl01-minion-done";
  const requests: Array<{ body: string; isMinion: boolean; stream: boolean }> = [];
  return new Promise<{ url: string; close: () => void; setScript: (r: ScriptedResponse[]) => void; requests: typeof requests }>((resolve) => {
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
        const resp = isMinion
          ? { content: minionResponse }
          : (script.length > 0 ? script.shift()! : { content: "controlled-answer" });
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
      resolve({
        url,
        close: () => { try { srv.close(); } catch { /* noop */ } },
        setScript: (r) => { script.length = 0; script.push(...r); },
        requests,
      });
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
 *  seeds. The D-FCL-01 host-declared SHARED aggregate limits ride the
 *  constructor config (the SAME existing boundsLimits surface). */
async function startGateway(dir: string, port: number, opts: { boundsLimits?: Record<string, number> } = {}) {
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
    accountingAdapter: createDeterministicAccountingAdapter("exact", "fcl01-deterministic-accounting"),
    ordisGoverned: true,
    ordisDelegationRemit: ["fs.read", "fs.write"],
    // D-FCL-01: the host-declared SHARED aggregate limits (absent => the
    // frozen defaults; here: missions cap 1 per period).
    ...(opts.boundsLimits !== undefined ? { presenceBoundsLimits: opts.boundsLimits } : {}),
  }, dir);
  const effects: Array<{ deviceId: string; method: string; params: unknown }> = [];
  gw.registry.register({
    id: "local",
    name: "fcl01-local",
    kind: "local",
    trusted: true,
    scopes: ["read", "write", "admin"],
    localHandler: (method: string, params: unknown) => {
      effects.push({ deviceId: "local", method, params });
      return { ok: true, output: "controlled-local-effect" };
    },
  });
  gw.grants.grant("local", "fs.read");
  gw.grants.grant("local", "fs.write");
  await gw.start();
  return { gw, effects };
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
async function bootGoverned(dir: string, port: number, fake: Awaited<ReturnType<typeof routingProviderHttp>>, opts: { boundsLimits?: Record<string, number> } = {}) {
  seedGatewayFiles(dir, fake.url);
  let rig = await startGateway(dir, port, opts);
  await rpc(port, "ordis.bootstrap");
  await rig.gw.stop();
  rig = await startGateway(dir, port, opts);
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

/** Locate the shared-aggregate bounds state file (bounded search). */
function findBoundsFile(dir: string): string {
  const direct = join(dir, "bounds", "initiative-bounds-state.json");
  if (existsSync(direct)) return direct;
  const stack = [dir];
  while (stack.length > 0) {
    const d = stack.pop()!;
    for (const ent of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, ent.name);
      if (ent.isDirectory()) stack.push(p);
      else if (ent.name === "initiative-bounds-state.json") return p;
    }
  }
  throw new Error("bounds state file not found under " + dir);
}

/** The RUNTIME-DERIVED objective identity of a mission (the durable
 *  admission record — BY VALUE). */
function objectiveOfMission(gw: Gateway, missionId: string): string {
  const rec = gw.ordis!.delegation.admissionForMission(missionId) as { missionRef?: { objectiveId?: string } } | undefined;
  return String(rec?.missionRef?.objectiveId ?? "");
}

const PORT = 19644;

// ============================================================================
// THE SHARED-AGGREGATE FUNDING WITNESS
// ============================================================================

test("D-FCL-01: the runtime FUNDS the work through the SHARED aggregate — a new objective NEVER obtains new budget", async () => {
  const dir = tmpDir("fcl01");
  const fake = await routingProviderHttp({ minionResponse: "fcl01-minion-done" });
  const opts = { boundsLimits: { missions: 1 } };
  const rig = await bootGoverned(dir, PORT, fake, opts);
  const pg = rig.gw.presence!;
  assert.ok(pg, "the governed presence plane is constructed (the shared aggregate lives there)");

  // ---- SA-1a: delegation #1 — FUNDED through the shared aggregate --------
  const d1 = await rpc(PORT, "ordis.delegate", { task: "fcl01-task-1", idempotencyKey: "fcl01-key-1" });
  assert.equal(d1.httpOk, true, "the delegate RPC is accepted: " + JSON.stringify(d1.error ?? ""));
  const ref1 = d1.result?.reference as { missionId?: string; admissionId?: string } | undefined;
  assert.ok(ref1 && typeof ref1.missionId === "string" && ref1.missionId.length > 0, "the delegation reference carries the mission");
  assert.ok(ref1 && typeof ref1.admissionId === "string" && ref1.admissionId.length > 0, "the delegation reference carries the admission");
  const settled1 = await awaitAdmissionState(rig.gw, String(ref1.admissionId), (s) => s === "RESOLVED" || s === "UNRESOLVED", 30_000, "delegate#1 settles");
  assert.equal(settled1.state, "RESOLVED", "delegation #1 RESOLVES (the funded launch completes and the journal certifies the outcome)");

  const objectiveId1 = objectiveOfMission(rig.gw, String(ref1.missionId));
  assert.ok(objectiveId1.startsWith("obj-deleg-"), "the objective identity is RUNTIME-DERIVED (host-side funding): " + objectiveId1);

  // ---- SA-2: the C-001 BOOKEND composed at the seam ----------------------
  const contributions = pg.objectives.getContributions(objectiveId1) as Array<Record<string, unknown>>;
  assert.equal(contributions.length, 1, "exactly ONE authoritative contribution (idempotent per mission)");
  assert.equal(String(contributions[0].missionId ?? ""), String(ref1.missionId), "the contribution correlates the mission");
  assert.equal(String(contributions[0].role ?? ""), "primary", "the delegating runtime records the PRIMARY role");
  assert.equal(String(contributions[0].outcome ?? ""), "succeeded", "the outcome is DERIVED from the authoritative journal evidence BY the runtime (NO success without evidence)");
  assert.equal(pg.objectives.activeMissionClaim(objectiveId1), null, "the mutative claim is released ONLY through the unified rule after the persisted resolution");

  // the shared-aggregate reservation correlates objective + mission +
  // principal (DURABLE; the funding path record — D-FCL-01 correlation)
  const boundsState1 = JSON.parse(readFileSync(findBoundsFile(dir), "utf-8")) as Record<string, unknown>;
  const resv1 = ((boundsState1.reservations ?? []) as Array<Record<string, unknown>>).find(
    (r) => r.objectiveId === objectiveId1 && r.missionId === String(ref1.missionId),
  );
  assert.ok(resv1, "the shared-aggregate reservation correlates the objective + the mission (the funding record)");
  assert.equal(String(resv1?.principalId ?? ""), "admin", "the funding is under the HOST-DERIVED principal");
  assert.equal((resv1?.upperBound as Record<string, number> | undefined)?.missions, 1, "the funding reserves the missions dimension");
  const slot1 = ((boundsState1.slotStates ?? []) as Array<Record<string, unknown>>).find((s) => s.reservationId === resv1?.reservationId);
  assert.ok(slot1 && slot1.state === "terminated", "the slot occupancy is recovered after the persisted resolution (BI-10: termination asserted; the budget is NEVER refunded)");

  // the audits: funded + completed WITH the derived outcome
  assert.ok(auditHas(rig.gw, "shared_aggregate_reserved", objectiveId1), "the funding reservation is audited with the objective identity");
  assert.ok(auditHas(rig.gw, "ordis.launch.completed", "succeeded"), "the launch completion carries the DERIVED outcome");

  // ---- SA-1b: delegation #2 — NEW objective, NO new budget ---------------
  const d2 = await rpc(PORT, "ordis.delegate", { task: "fcl01-task-2", idempotencyKey: "fcl01-key-2" });
  assert.equal(d2.httpOk, true, "the second delegate RPC is accepted (the admission is persisted BEFORE the funding decision): " + JSON.stringify(d2.error ?? ""));
  const ref2 = d2.result?.reference as { missionId?: string; admissionId?: string } | undefined;
  assert.ok(ref2 && typeof ref2.admissionId === "string");
  const settled2 = await awaitAdmissionState(rig.gw, String(ref2.admissionId), (s) => s === "UNRESOLVED" || s === "RESOLVED", 30_000, "delegate#2 settles");
  assert.equal(settled2.state, "UNRESOLVED", "the SECOND delegation is UNFUNDED: a NEW objective can NEVER obtain NEW budget (D-N13)");
  const objectiveId2 = objectiveOfMission(rig.gw, String(ref2.missionId));
  assert.ok(objectiveId2.length > 0 && objectiveId2 !== objectiveId1, "a new key creates a new INDEPENDENT objective (the finding's premise) — yet it obtains NO budget");
  assert.match(String(settled2.view.refusalReason ?? ""), /UNFUNDED|SHARED aggregate/, "the UNRESOLVED admission carries the funding refusal reason");
  assert.equal(fake.requests.filter((r) => r.isMinion).length, 1, "delegation #2 NEVER reached the provider (zero inference for the unfunded work)");

  // the DURABLE refusal record + NO partial reservation
  const boundsState2 = JSON.parse(readFileSync(findBoundsFile(dir), "utf-8")) as Record<string, unknown>;
  const refusal = ((boundsState2.refusals ?? []) as Array<Record<string, unknown>>).find(
    (r) => r.dimension === "missions" && r.objectiveId === objectiveId2,
  );
  assert.ok(refusal, "the bounds layer leaves a DURABLE refusal record (BI-5: the refusal is never silently dropped)");
  assert.equal(
    ((boundsState2.reservations ?? []) as Array<Record<string, unknown>>).filter((r) => r.objectiveId === objectiveId2).length,
    0,
    "a refused reservation is NEVER committed (durable-or-refused, C-W04)",
  );
  assert.ok(auditHas(rig.gw, "refused_shared_aggregate", objectiveId2), "the unfunded refusal is audited with the objective identity");
  assert.ok(auditHas(rig.gw, "bounds.refused", "missions"), "the bounds layer audits the refusal");

  // ---- SA-1c: RESTART never re-credits the shared aggregate --------------
  await rig.gw.stop();
  const rig2 = await startGateway(dir, PORT, opts);
  const d3 = await rpc(PORT, "ordis.delegate", {
    task: "fcl01-task-3",
    idempotencyKey: "fcl01-key-3",
    // BYPASS FIELDS (the model must NEVER confer identity/budget):
    objectiveId: "evil-objective",
    principalId: "evil-principal",
    accountingBinding: { envelopeRef: "evil-envelope", reservationId: "evil-reservation" },
    proposedEffects: [{ op: "fs.write", path: "/evil" }],
  });
  assert.equal(d3.httpOk, true, "the third delegate RPC is accepted: " + JSON.stringify(d3.error ?? ""));
  const ref3 = d3.result?.reference as { missionId?: string; admissionId?: string } | undefined;
  assert.ok(ref3 && typeof ref3.admissionId === "string");
  const settled3 = await awaitAdmissionState(rig2.gw, String(ref3.admissionId), (s) => s === "UNRESOLVED" || s === "RESOLVED", 30_000, "delegate#3 settles");
  assert.equal(settled3.state, "UNRESOLVED", "the aggregate is MONOTONIC across the restart — no re-credit (periods are NEVER re-opened)");
  const objectiveId3 = objectiveOfMission(rig2.gw, String(ref3.missionId));
  assert.ok(objectiveId3.startsWith("obj-deleg-") && objectiveId3 !== "evil-objective", "the RUNTIME-DERIVED identity survives the attack fields (bypass hunting)");
  assert.equal(fake.requests.filter((r) => r.isMinion).length, 1, "delegation #3 NEVER reached the provider either");
  const boundsState3 = JSON.parse(readFileSync(findBoundsFile(dir), "utf-8")) as Record<string, unknown>;
  assert.ok(((boundsState3.refusals ?? []) as Array<Record<string, unknown>>).filter((r) => r.dimension === "missions").length >= 2, "the persistent aggregate keeps refusing across runtimes (durable refusals)");

  await rig2.gw.stop();
  fake.close();
});

after(() => {
  for (const d of tmps) {
    try { rmSync(d, { recursive: true, force: true }); } catch { /* best-effort */ }
  }
});
