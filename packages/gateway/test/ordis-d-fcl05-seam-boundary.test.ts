// ordis-d-fcl05-seam-boundary.test.ts -- D-FCL-05 DIRECT-BOUNDARY
// counterexamples (work item D-FCL-05).
//
// The mandate: the shutdown witness is PRESERVED unchanged; ONLY the
// direct-boundary COUNTEREXAMPLE is added. A DIRECT call to the launch
// seam (bypassing the pump + the admission pipeline entirely) must be
// refused by the seam ITSELF — the boundary is inescapable, independently
// of any wrapper protection ("L'assenza dell'objective deve essere
// direttamente rifiutata dalla seam, indipendentemente dalle protezioni
// del wrapper"):
//   IW-1  a launch WITHOUT the objective        -> objective_required_at_seam
//   IW-2  a launch WITHOUT the authoritative
//          reservation                          -> reservation_required_at_seam
//   IW-3  a launch WITHOUT the admission
//          identity (each blank field)          -> admission_identity_required
//   IW-4  a complete-looking launch with an
//          UNVERIFIABLE objective               -> the D-W01-R accounting
//                                                 verification refuses (fail closed)
//   IW-5  a launch under STOPPED ownership      -> admission_refused (C-F06 guard)
//
// Every refusal is STRUCTURED (stage/code/reason/missionId/uncertain:false),
// audited by the seam, and produces ZERO provider requests (the work NEVER
// opened: no inference, no chat turn). The refusals happen at the seam
// HEAD — BEFORE any bounds reservation (the shared-aggregate layer records
// NOTHING for a refused identity) and before any claim mutation.
//
// The tracked composition (C-F06 admission guard + #inFlightOps drain
// participation + definite-refusal claim release through the UNIFIED
// evidence-derived rule) is the SAME code path the PRESERVED shutdown
// witness (the d08r central witness condition 5 + the IW-3 mirror)
// exercises — preserved, not rewritten.
//
// WITNESS DISCIPLINE: the units under test are REAL (Gateway, the presence
// plane, the ObjectiveRuntime store, the shared bounds store, the REAL
// authenticated RPC surface). The ONLY doubles are TRANSPORT-LEVEL and
// DISCLOSED (routingProviderHttp — the ONLY model fake; the controlled
// device localHandler; the deterministic accounting adapter). Outcomes are
// DERIVED from the REAL seam returns / the REAL stores. NO conditional
// skips. NO synthetic success evidence. TEST FILE ONLY.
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
import type { RunAdmissionLaunchInput } from "../src/presence-gateway.ts";

// ============================================================================
// Helpers (the existing-witness rig pattern; transport doubles only)
// ============================================================================

const tmps: string[] = [];
function tmpDir(tag: string): string {
  const d = mkdtempSync(join(tmpdir(), "oi-fcl05-" + tag + "-"));
  tmps.push(d);
  return d;
}

type ScriptedResponse = { content?: string; tool_calls?: Array<{ name: string; args: Record<string, unknown> }> };

/** The CONTROLLED provider HTTP transport (the ONLY model fake; the SAME
 *  double the IW witnesses use). Routes by request content: a request whose
 *  body carries the "[governed mission " marker (the EXACT task-message
 *  prefix the REAL launch seam emits into the minion session) is the MINION
 *  branch; every other request is a MAIN-session turn. */
function routingProviderHttp(opts: { script?: ScriptedResponse[]; minionResponse?: string; gateMinion?: Promise<void> } = {}) {
  const script = [...(opts.script ?? [])];
  const minionResponse = opts.minionResponse ?? "fcl05-minion-done";
  const requests: Array<{ body: string; isMinion: boolean; stream: boolean }> = [];
  return new Promise<{ url: string; close: () => void; setScript: (r: ScriptedResponse[]) => void; requests: typeof requests }>((resolve) => {
    const srv = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", async () => {
        const urlPath = req.url ?? "";
        if (/\/v1\/models\/?$/.test(urlPath)) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ data: [{ id: "d08rmodel", max_model_len: 32768 }] }));
          return;
        }
        // Provider tokenizer (the REAL final-payload validation rides it).
        if (/\/tokenize\/?$/.test(urlPath)) {
          const count = Math.max(1, Math.ceil(body.length / 4));
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ count }));
          return;
        }
        // Inference: POST /v1/chat/completions.
        const isMinion = body.includes("[governed mission ");
        const stream = /"stream"\s*:\s*true/.test(body);
        requests.push({ body, isMinion, stream });
        if (isMinion && opts.gateMinion) await opts.gateMinion;
        const resp = isMinion
          ? { content: minionResponse }
          : (script.length > 0 ? script.shift()! : { content: "controlled-answer" });
        const message: Record<string, unknown> = { role: "assistant", content: resp.content ?? "controlled-answer" };
        if (resp.tool_calls && resp.tool_calls.length > 0) {
          message.tool_calls = resp.tool_calls.map((tc, i) => ({
            id: "call_" + i, type: "function",
            function: { name: tc.name, arguments: JSON.stringify(tc.args) },
          }));
        }
        try {
          if (!stream) {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ choices: [{ message, finish_reason: "stop" }] }));
            return;
          }
          res.writeHead(200, { "content-type": "text/event-stream" });
          const send = (o: string) => { res.write("data: " + o + "\n\n"); };
          if (resp.tool_calls && resp.tool_calls.length > 0) {
            send(JSON.stringify({
              choices: [{
                delta: {
                  tool_calls: resp.tool_calls.map((tc, i) => ({
                    index: i,
                    id: "call_" + i,
                    type: "function",
                    function: { name: tc.name, arguments: JSON.stringify(tc.args) },
                  })),
                },
              }],
            }));
          } else {
            send(JSON.stringify({ choices: [{ delta: { content: resp.content ?? "controlled-answer" } }] }));
          }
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

/** The REAL Gateway + the controlled device transport (the effect ledger)
 *  + the REAL grants seeds. */
async function startGateway(dir: string, port: number, opts: { ordisGoverned?: boolean; remit?: readonly string[]; boundsLimits?: Record<string, number> } = {}) {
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
    accountingAdapter: createDeterministicAccountingAdapter("exact", "fcl05-deterministic-accounting"),
    ordisGoverned: opts.ordisGoverned !== false,
    ordisDelegationRemit: opts.remit ?? ["fs.read", "fs.write"],
    // D-FCL-01: the host-declared SHARED aggregate limits (the SAME
    // existing boundsLimits surface; absent => the frozen defaults).
    ...(opts.boundsLimits !== undefined ? { presenceBoundsLimits: opts.boundsLimits } : {}),
  }, dir);
  const effects: Array<{ deviceId: string; method: string; params: unknown }> = [];
  gw.registry.register({
    id: "local",
    name: "fcl05-local",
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
      if (code !== "ECONNRESET" && code !== "ECONNREFUSED" && code !== "EPIPE" && code !== "ECONNABORTED") throw err;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw lastErr;
}

/** Bootstrap (fresh install) + restart recovery => a WORKING governed
 *  gateway over the SAME dataDir (the documented F-1 procedure). */
async function bootGoverned(dir: string, port: number, fake: Awaited<ReturnType<typeof routingProviderHttp>>, opts: { remit?: readonly string[]; boundsLimits?: Record<string, number> } = {}) {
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
function findBoundsFile(dir: string): string | null {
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
  return null;
}

const PORT = 19642;

/** A complete-looking seam input (every field the real pump carries); the
 *  counterexamples blank/omit ONE field at a time. */
function seamInput(over: Record<string, unknown> = {}): RunAdmissionLaunchInput {
  return {
    admissionId: "fcl05-adm-1",
    missionId: "fcl05-mission-1",
    task: "fcl05 direct-boundary task",
    objectiveId: "fcl05-objective-1",
    principalId: "admin",
    sessionId: "fcl05-worker-session",
    remit: ["fs.read"],
    accountingBinding: { schemaVersion: "ordis-accounting-binding-v1", envelopeRef: "objective:fcl05-objective-1", reservationId: "fcl05-reservation-1", effectsScope: ["fs.read"], boundAt: Date.now() } as unknown as RunAdmissionLaunchInput["accountingBinding"],
    reservationId: "fcl05-reservation-1",
    contentHash: "fcl05-content-hash-1",
    launchCeiling: ["fs.read"],
    deadlineAt: Date.now() + 3_600_000,
    idempotencyKey: "fcl05-idempotency-key-1",
    ...over,
  } as unknown as RunAdmissionLaunchInput;
}

// ============================================================================
// THE DIRECT-BOUNDARY COUNTEREXAMPLES
// ============================================================================

test("D-FCL-05: the launch seam is an inescapable boundary (direct counterexamples)", async () => {
  const dir = tmpDir("fcl05");
  const fake = await routingProviderHttp({ minionResponse: "fcl05-minion-done" });
  const rig = await bootGoverned(dir, PORT, fake);
  const pg = rig.gw.presence!;
  assert.ok(pg, "the governed presence plane is constructed (the seam under test)");

  // ---- IW-1: no objective -> the seam ITSELF refuses ---------------------
  const r1 = await pg.runAdmissionLaunch(seamInput({ objectiveId: undefined }));
  assert.equal(r1.ok, false, "IW-1: a launch WITHOUT the objective is REFUSED");
  assert.equal(r1.code, "objective_required_at_seam");
  assert.equal(r1.stage, "accounting");
  assert.equal(r1.uncertain, false, "IW-1: a seam-head refusal is DEFINITE (not uncertain)");
  assert.equal(r1.missionId, "fcl05-mission-1");
  assert.ok(typeof r1.reason === "string" && r1.reason.length > 0, "IW-1: the refusal carries a reason");
  assert.ok(auditHas(rig.gw, "refused_objective_required", "fcl05-mission-1"), "IW-1: the refusal is audited by the seam");
  assert.equal(fake.requests.length, 0, "IW-1: zero provider requests — the work NEVER opened");

  // ---- IW-2: no authoritative reservation -------------------------------
  const r2 = await pg.runAdmissionLaunch(seamInput({ reservationId: undefined }));
  assert.equal(r2.ok, false, "IW-2: no direct launch without the authoritative reservation");
  assert.equal(r2.code, "reservation_required_at_seam");
  assert.equal(r2.stage, "accounting");
  assert.equal(r2.uncertain, false);
  assert.equal(fake.requests.length, 0, "IW-2: zero provider requests");

  // ---- IW-3: no admission identity (each blank field refuses) ------------
  for (const blank of [{ admissionId: "" }, { principalId: "" }, { sessionId: "" }, { missionId: "" }]) {
    const r3 = await pg.runAdmissionLaunch(seamInput(blank));
    assert.equal(r3.ok, false, "IW-3: a blank identity field refuses: " + JSON.stringify(blank));
    assert.equal(r3.code, "admission_identity_required");
    assert.equal(r3.uncertain, false);
  }
  assert.equal(fake.requests.length, 0, "IW-3: zero provider requests");

  // ---- IW-4: unverifiable objective -> fail closed ------------------------
  const r4 = await pg.runAdmissionLaunch(seamInput({ objectiveId: "fcl05-nonexistent-objective" }));
  assert.equal(r4.ok, false, "IW-4: an UNVERIFIABLE objective never launches (fail closed)");
  assert.equal(r4.code, "po11_effects_binding_required");
  assert.equal(r4.uncertain, false);
  assert.equal(fake.requests.length, 0, "IW-4: zero provider requests — the accounting verification precedes the work");

  // ---- the refusals happen at the seam HEAD: NO bounds side effects -------
  const boundsPath = findBoundsFile(dir);
  // The ABSENCE of the file is the STRONGEST proof: the bounds store persists
  // ONLY on reserve/refuse — a seam-head refusal NEVER reaches it.
  const boundsState = boundsPath !== null ? JSON.parse(readFileSync(boundsPath, "utf-8")) : { reservations: [], refusals: [] };
  assert.equal(
    (boundsState.reservations ?? []).filter((r: { missionId?: string }) => String(r.missionId ?? "").startsWith("fcl05-")).length,
    0,
    "the refused identities recorded NO shared-aggregate reservation (the seam head precedes the funding layer)",
  );
  assert.equal(
    (boundsState.refusals ?? []).filter((r: { missionId?: string }) => String(r.missionId ?? "").startsWith("fcl05-")).length,
    0,
    "the seam-head refusals never reached the bounds layer",
  );

  // ---- IW-5: STOPPED ownership -> the C-F06 guard refuses -----------------
  await rig.gw.stop();
  const r5 = await pg.runAdmissionLaunch(seamInput({ admissionId: "fcl05-adm-5", missionId: "fcl05-mission-5" }));
  assert.equal(r5.ok, false, "IW-5: admission and launch are refused under STOPPED ownership");
  assert.equal(r5.stage, "shutdown");
  assert.equal(r5.code, "admission_refused");
  assert.equal(r5.uncertain, false);
  assert.equal(r5.missionId, "fcl05-mission-5");
  assert.ok(typeof r5.reason === "string" && r5.reason.length > 0, "IW-5: the guard refusal carries the shutdown reason");
  assert.ok(auditHas(rig.gw, "presence.admission.refused", "runAdmissionLaunch"), "IW-5: the guard refusal is audited");
  assert.equal(fake.requests.length, 0, "IW-5: zero provider requests under STOPPED ownership");

  fake.close();
});

after(() => {
  for (const d of tmps) {
    try { rmSync(d, { recursive: true, force: true }); } catch { /* best-effort */ }
  }
});
