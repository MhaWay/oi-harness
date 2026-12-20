// D-RG RUNTIME-GUARANTEE WITNESS (D-RG01..D-RG05): the cognitive review
// is FUNDED + tool-less + shared-scheduled + lifecycle-triggered through
// an authenticated ingress; the governed launch PROPAGATES the governed
// context; the notification delivery falls under the lifecycle + the
// quiescence discipline with a recoverable volatile enqueue; the seam
// re-verifies the AUTHORITATIVE admission + ownership BEFORE funding.
// UNITS UNDER TEST ARE REAL (Gateway, ChatRuntime OI loop, PresenceGateway
// seam, OrdisIntegration, the delegation/collaboration/notification
// stores, the REAL provider HTTP transport double). The ONLY doubles are
// transport-level and DISCLOSED: routingProviderHttp + the deterministic
// accounting adapter + the controlled device localHandler + (RG05) the
// host-port resolver double. NO cognitive decision is constructed by the
// test; NO conditional skip exists.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { Gateway } from "../src/gateway.ts";
import { PresenceGateway } from "../src/presence-gateway.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";
import { GrantsStore, delegationContentHash } from "@o-harness/core";

// ============================================================================
// Helpers (the existing-witness rig pattern; transport doubles only)
// ============================================================================

const tmps: string[] = [];
function tmpDir(tag: string): string {
  const d = mkdtempSync(join(tmpdir(), "oi-rg-" + tag + "-"));
  tmps.push(d);
  return d;
}
after(() => { for (const d of tmps) { try { rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } } });

type ScriptedResponse = { content?: string; tool_calls?: Array<{ name: string; args: unknown }> };

/** The CONTROLLED provider HTTP transport (the ONLY model fake; the SAME
 *  double the FCL/IW witnesses use). The minion branch keys on the
 *  "[governed mission " marker; minionGate HOLDS the minion response so
 *  the witness can drive reviews while the mission is verifiably ACTIVE. */
function routingProviderHttp(opts: { script?: ScriptedResponse[]; minionResponse?: string; minionGate?: () => Promise<void>; reviewGate?: () => Promise<void> } = {}) {
  const script = [...(opts.script ?? [])];
  const minionResponse = opts.minionResponse ?? "rg-minion-done";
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
        // the d08r-proven detection: the REVIEW turns (the collaboration
        // instruction marker) route through the scripted queue and are NEVER
        // gated -- ONLY the governed launch turn is the minion branch.
        const isMinion = body.includes("[governed mission ") && !body.includes("[ordis collaboration review");
        const stream = /"stream"\s*:\s*true/.test(body);
        requests.push({ body, isMinion, stream });
        const resp: ScriptedResponse = isMinion ? { content: minionResponse } : (script.length > 0 ? script.shift()! : { content: "controlled-answer" });
        const message: Record<string, unknown> = { role: "assistant", content: resp.content ?? "controlled-answer" };
        if (resp.tool_calls && resp.tool_calls.length > 0) {
          message.tool_calls = resp.tool_calls.map((tc, i) => ({
            id: "call_" + i, type: "function",
            function: { name: tc.name, arguments: JSON.stringify(tc.args ?? {}) },
          }));
        }
        const finish = () => {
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
                      index: i, id: "call_" + i, type: "function",
                      function: { name: tc.name, arguments: JSON.stringify(tc.args ?? {}) },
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
        };
        const isReview = body.includes("[ordis collaboration review");
        if (isMinion && opts.minionGate) { void opts.minionGate().then(finish, finish); }
        else if (isReview && opts.reviewGate) { void opts.reviewGate().then(finish, finish); }
        else { finish(); }
      });
    });
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const url = "http://127.0.0.1:" + (typeof addr === "object" && addr ? addr.port : 0) + "/v1";
      resolve({ url, close: () => { try { srv.close(); } catch { /* noop */ } }, setScript: (r) => { script.length = 0; script.push(...r); }, requests });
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
 *  seeds. The mission envelope rides the constructor config (the SAME
 *  presenceMissionEnvelope surface the C-F01 witnesses use). */
/** The D-RG01-R rig-wiring extension: the envelope/bounds config knobs
 *  (the DEFAULTS are UNCHANGED -- the existing witnesses ride the same
 *  defaults; ONLY the new counterexamples opt into them). */
type RigEnvelopeOpts = {
  envelopeInferences?: number;
  boundsLimits?: { wakes?: number; inferences?: number; tokensInput?: number; tokensOutput?: number; missions?: number; concurrencySlots?: number; durationMs?: number };
  envelopeAbsent?: boolean;
  envelopeRaw?: unknown;
};

async function startGateway(dir: string, port: number, opts: RigEnvelopeOpts = {}) {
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
    // D-RG01-R: envelopeAbsent => NO envelope config (the mandatory-
    // envelope counterexample); envelopeRaw => the RAW envelope (the
    // Gateway sanitizers decide its fate); boundsLimits => the host-
    // declared SHARED aggregate caps. The DEFAULT is UNCHANGED.
    ...(opts.envelopeAbsent || opts.envelopeRaw !== undefined
      ? { presenceMissionEnvelope: opts.envelopeRaw as { inferences?: number; tokensReserved?: number } | undefined }
      : { presenceMissionEnvelope: { inferences: opts.envelopeInferences ?? 8 } }),
    ...(opts.boundsLimits ? { presenceBoundsLimits: opts.boundsLimits } : {}),
    // DISCLOSED transport-level double (the DESIGNED deterministic
    // accounting injection; the units under test are NEVER mocked):
    accountingAdapter: createDeterministicAccountingAdapter("exact", "rg-deterministic-accounting"),
    ordisGoverned: true,
    ordisDelegationRemit: ["fs.read", "fs.write"],
  }, dir);
  const effects: Array<{ deviceId: string; method: string; params: unknown }> = [];
  gw.registry.register({
    id: "local",
    name: "rg-local",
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

/** Bootstrap (fresh install) + restart recovery => a WORKING governed
 *  gateway over the SAME dataDir (the documented F-1 procedure). */
async function bootGoverned(dir: string, port: number, fake: Awaited<ReturnType<typeof routingProviderHttp>>, opts: RigEnvelopeOpts = {}) {
  seedGatewayFiles(dir, fake.url);
  let rig = await startGateway(dir, port, opts);
  await rpc(port, "ordis.bootstrap");
  await rig.gw.stop();
  rig = await startGateway(dir, port, opts);
  return rig;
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

/** The bounded wait for an admission's authoritative state. */
async function awaitAdmissionState(gw: Gateway, admissionId: string, pred: (state: string) => boolean, timeoutMs: number, label: string) {
  return boundedWait(
    () => {
      const v = gw.ordis!.getStatus(admissionId, "admin") as { ok: boolean; value?: Record<string, unknown> };
      if (!v.ok || !v.value) return null;
      return String(v.value.state ?? "");
    },
    (state) => pred(state),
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
// D-RG01: the cognitive review is FUNDED (the C-001 envelope, verified
// BEFORE the provider HTTP) -- and the post-terminal review makes ZERO
// provider requests.
// ============================================================================
const PORT_RG1 = 19671;
const PORT_RG1B = 19681;

test("D-RG01: the funded review -- the review turn rides the mission envelope; an exhausted/terminal envelope REFUSES with ZERO provider requests", async () => {
  const dir = tmpDir("rg01");
  let releaseGate!: () => void;
  const gate = new Promise<void>((res) => { releaseGate = res; });
  const fake = await routingProviderHttp({
    minionResponse: "rg01-minion-done",
    minionGate: () => gate,
    script: [{ content: "DECISION: REVIEW | rg01 funded review accepted" }],
  });
  // envelope: 2 inferences -- the launch consumes 1, the review consumes 1
  const rig = await bootGoverned(dir, PORT_RG1, fake, { envelopeInferences: 2 });
  const gw = rig.gw;
  const d = await rpc(PORT_RG1, "ordis.delegate", { task: "rg01 mission task", idempotencyKey: "rg01-key-1" });
  assert.equal(d.httpOk, true, "the delegation is accepted: " + JSON.stringify(d.error ?? ""));
  const ref = d.result?.reference as { missionId?: string; admissionId?: string } | undefined;
  const mid = String(ref?.missionId ?? "");
  const admId = String(ref?.admissionId ?? "");
  assert.ok(mid && admId, "the reference carries the mission identity");
  // the mission is OPENED while the launch turn is gated (ACTIVE)
  const fold = await boundedWait(() => gw.presence.missionFoldProbe(mid), (f) => f.kind === "known", 15000, "the mission is OPENED in the real journal");
  assert.notEqual(fold.kind === "known" ? fold.status : "", "CLOSED", "the mission is verifiably ACTIVE (not CLOSED) at review time");
  const reqsBefore = fake.requests.length;
  const rev = await rpc(PORT_RG1, "ordis.review", { missionId: mid });
  const rv = rev.result as { ok?: boolean; reason?: string; review?: { intent?: string; iteration?: number } } | undefined;
  assert.equal(rev.httpOk, true, "the review ingress is accepted: " + JSON.stringify(rev.error ?? ""));
  assert.ok(rv && rv.ok === true, "the FUNDED review ran through the RPC ingress: " + JSON.stringify(rv ?? {}));
  assert.equal(rv?.review?.intent, "REVIEW", "the model's decision was parsed STRICTLY (the test NEVER constructs a decision)");
  // the review turn reached the provider (funded) and carried NO tools
  const reviewReq = fake.requests.slice(reqsBefore).find((r) => r.body.includes("[ordis collaboration review "));
  assert.ok(reviewReq, "the funded review inference reached the provider");
  releaseGate();
  const settled = await awaitAdmissionState(gw, admId, (s) => s === "RESOLVED" || s === "UNRESOLVED", 30000, "the mission settles");
  assert.equal(settled, "RESOLVED", "the mission RESOLVES through the real journal");
  // the post-terminal review: the terminal objective authorizes NO new
  // work -- the refusal carries ZERO provider requests
  const reqsAfter = fake.requests.length;
  const rev2 = await rpc(PORT_RG1, "ordis.review", { missionId: mid });
  const rv2 = rev2.result as { ok?: boolean; reason?: string } | undefined;
  assert.ok(rv2 && rv2.ok === false, "the post-terminal review is REFUSED (the terminal objective authorizes no new work): " + JSON.stringify(rv2 ?? {}));
  assert.equal(fake.requests.length, reqsAfter, "the refused review made ZERO provider requests (the envelope/PO-7 check precedes the provider HTTP)");
  await rig.gw.stop();
  fake.close();

  // the EXHAUSTED-envelope contrast: cap 1 -- the launch consumes it, so
  // the review REFUSES before the provider (ZERO review requests)
  const dir2 = tmpDir("rg01b");
  let releaseGate2!: () => void;
  const gate2 = new Promise<void>((res) => { releaseGate2 = res; });
  const fake2 = await routingProviderHttp({ minionResponse: "rg01b-minion-done", minionGate: () => gate2, script: [{ content: "DECISION: REVIEW | must never run" }] });
  const rig2 = await bootGoverned(dir2, PORT_RG1B, fake2, { envelopeInferences: 1 });
  const d2 = await rpc(PORT_RG1B, "ordis.delegate", { task: "rg01b mission task", idempotencyKey: "rg01b-key-1" });
  assert.equal(d2.httpOk, true, "the delegation is accepted (the launch consumes the envelope): " + JSON.stringify(d2.error ?? ""));
  const ref2 = d2.result?.reference as { missionId?: string } | undefined;
  const mid2 = String(ref2?.missionId ?? "");
  const fold2 = await boundedWait(() => rig2.gw.presence.missionFoldProbe(mid2), (f) => f.kind === "known", 15000, "the mission is OPENED");
  assert.ok(fold2, "the launch ran on the exhausted-after envelope");
  const reqsBefore2 = fake2.requests.length;
  const revE = await rpc(PORT_RG1B, "ordis.review", { missionId: mid2 });
  const rvE = revE.result as { ok?: boolean; reason?: string } | undefined;
  assert.ok(rvE && rvE.ok === false, "the EXHAUSTED-envelope review is REFUSED (the envelope is verified BEFORE the provider HTTP): " + JSON.stringify(rvE ?? {}));
  const reviewReqs = fake2.requests.slice(reqsBefore2).filter((r) => r.body.includes("[ordis collaboration review "));
  assert.equal(reviewReqs.length, 0, "the exhausted review made ZERO review provider requests");
  releaseGate2();
  await rig2.gw.stop();
  fake2.close();
});

// ============================================================================
// D-RG02: UNIFORM governed context propagation -- the governed launch
// PASSES the governed context (scoped acquisition); a governed invocation
// with NO principal acquires NOTHING (NEVER the global pool); the legacy
// surface is bit-identical.
// ============================================================================
const PORT_RG2 = 19672;

test("D-RG02: governed propagation + uniform shadow semantics -- scoped acquisition on the governed launch; ZERO acquisition governed+absent; legacy unchanged", async () => {
  const dir = tmpDir("rg02");
  const fake = await routingProviderHttp({ minionResponse: "rg02-minion-done" });
  const rig = await bootGoverned(dir, PORT_RG2, fake);
  const gw = rig.gw;
  // seed the three memory scopes (DATA for the acquisition; never decisions)
  gw.memory.add({ text: "RG02-OWN-FACTOR alpha private fact: the alpha project uses vault K7.", subject: "principal:admin" });
  gw.memory.add({ text: "RG02-FOREIGN-FACTOR bravo private fact: the bravo project uses vault Z9.", subject: "principal:someone-else" });
  gw.memory.add({ text: "RG02-LEGACY-FACTOR shared legacy fact: the gateway serves everyone.", subject: "user" });
  const d = await rpc(PORT_RG2, "ordis.delegate", { task: "rg02 mission task", idempotencyKey: "rg02-key-1" });
  assert.equal(d.httpOk, true, "the delegation is accepted: " + JSON.stringify(d.error ?? ""));
  const ref = d.result?.reference as { missionId?: string; admissionId?: string } | undefined;
  const settled = await awaitAdmissionState(gw, String(ref?.admissionId ?? ""), (s) => s === "RESOLVED" || s === "UNRESOLVED", 30000, "the mission settles");
  assert.equal(settled, "RESOLVED", "the mission RESOLVES");
  // (a) the LAUNCH turn acquires ONLY the launch principal's scope
  const minionBody = fake.requests.filter((r) => r.isMinion).map((r) => r.body).join("\n");
  assert.ok(minionBody.length > 0, "the governed launch reached the provider");
  assert.ok(minionBody.includes("RG02-OWN-FACTOR"), "the governed launch ACQUIRES the launch principal's scoped memory (governedContext PROPAGATED)");
  assert.ok(!minionBody.includes("RG02-FOREIGN-FACTOR"), "the governed launch NEVER acquires a foreign principal's memory");
  // (b) the OI snapshot: governed + NO principal => ZERO acquisition
  fake.requests.length = 0;
  await gw.chat.chat("main", "rg02 shadow probe", { governedContext: true });
  const wireGov = fake.requests.map((r) => r.body).join("\n");
  assert.ok(wireGov.length > 0, "the governed probe reached the provider");
  assert.ok(!wireGov.includes("RG02-"), "a governed invocation with NO runtime principal acquires NOTHING (NEVER the global pool)");
  // (c) governed + principal => scoped
  fake.requests.length = 0;
  await gw.chat.chat("main", "rg02 scoped probe", { governedContext: true, principalId: "admin" });
  const wireScoped = fake.requests.map((r) => r.body).join("\n");
  assert.ok(wireScoped.includes("RG02-OWN-FACTOR"), "the governed+principal invocation acquires ONLY its own scope");
  assert.ok(!wireScoped.includes("RG02-FOREIGN-FACTOR"), "the governed+principal invocation NEVER acquires a foreign scope");
  // (d) legacy => bit-identical (the unscoped acquisition is preserved)
  fake.requests.length = 0;
  await gw.chat.chat("main", "rg02 legacy own foreign shared factor probe");
  const wireLegacy = fake.requests.map((r) => r.body).join("\n");
  assert.ok(wireLegacy.includes("RG02-OWN-FACTOR") && wireLegacy.includes("RG02-FOREIGN-FACTOR") && wireLegacy.includes("RG02-LEGACY-FACTOR"), "the legacy turn keeps the UNSCOPED acquisition (bit-identical baseline)");
  await rig.gw.stop();
  fake.close();
});

// ============================================================================
// D-RG03: SAFE cognitive review execution -- the review turn is
// tool-less + funded + shared-scheduled; the agent reviewer is verified
// against the EFFECTIVE lifecycle; the ingress is authenticated.
// ============================================================================
const PORT_RG3 = 19673;

test("D-RG03: safe review execution -- tool-less funded turns, lifecycle-verified agent reviewer, authenticated ingress", async () => {
  const dir = tmpDir("rg03");
  let releaseGate!: () => void;
  const gate = new Promise<void>((res) => { releaseGate = res; });
  const fake = await routingProviderHttp({
    minionResponse: "rg03-minion-done",
    minionGate: () => gate,
    script: [
      { content: "DECISION: REVIEW | rg03 assistant review accepted" },
      { content: "DECISION: REVIEW | rg03 agent review accepted" },
      // the DISPATCH-TIME escape probe: a DISPATCHABLE tool_call despite
      // the EMPTY offered catalog -- the hard failure ends the turn
      // (ZERO dispatch). "read_file" IS dispatchable through the rig's
      // device handler: WITHOUT the dispatch-time boundary the effect
      // WOULD be recorded (the probe discriminates).
      { tool_calls: [{ name: "read_file", args: { path: "rg03-escape-probe" } }] },
    ],
  });
  const rig = await bootGoverned(dir, PORT_RG3, fake);
  const gw = rig.gw;
  const d = await rpc(PORT_RG3, "ordis.delegate", { task: "rg03 mission task", idempotencyKey: "rg03-key-1" });
  assert.equal(d.httpOk, true, "the delegation is accepted: " + JSON.stringify(d.error ?? ""));
  const ref = d.result?.reference as { missionId?: string; admissionId?: string } | undefined;
  const mid = String(ref?.missionId ?? "");
  const admId = String(ref?.admissionId ?? "");
  const fold = await boundedWait(() => gw.presence.missionFoldProbe(mid), (f) => f.kind === "known", 15000, "the mission is OPENED");
  assert.notEqual(fold.kind === "known" ? fold.status : "", "CLOSED", "the mission is verifiably ACTIVE at review time");

  // (a) the ingress REQUIRES the host-derived admin authentication
  const rNoAuth = await rpc(PORT_RG3, "ordis.review", { missionId: mid }, null);
  assert.equal(rNoAuth.httpOk, false, "the UNAUTHENTICATED review call is refused (401; the ingress is admin-only by the existing RPC policy)");
  // a NON-OWNER principal is refused at the adapter (direct method call --
  // the device surface never reaches the handler: admin-only policy)
  const rForeign = await gw.ordis!.reviewMission({ principal: "someone-else", missionId: mid });
  assert.equal(rForeign.ok, false, "a NON-OWNER principal is refused at the review ingress");
  assert.match(String((rForeign as { reason?: string }).reason ?? ""), /NOT the mission owner/i, "the refusal names the ownership divergence");

  // (b) the owner's assistant review: funded + TOOL-LESS (differential)
  const reqsBefore = fake.requests.length;
  const rA = await rpc(PORT_RG3, "ordis.review", { missionId: mid });
  const rvA = rA.result as { ok?: boolean; reason?: string; review?: { intent?: string } } | undefined;
  assert.ok(rvA && rvA.ok === true, "the owner's assistant review ran: " + JSON.stringify(rvA ?? {}));
  assert.equal(rvA?.review?.intent, "REVIEW", "the decision was parsed STRICTLY from the model output");
  const reviewBody = fake.requests.slice(reqsBefore).find((r) => r.body.includes("[ordis collaboration review "))?.body ?? "";
  const launchBody = fake.requests.find((r) => r.isMinion)?.body ?? "";
  assert.ok(reviewBody.length > 0 && launchBody.length > 0, "both turns reached the provider");
  const toolsOf = (body: string): unknown[] => {
    try { const p = JSON.parse(body) as { tools?: unknown }; return Array.isArray(p.tools) ? p.tools : []; } catch { return []; }
  };
  assert.equal(toolsOf(reviewBody).length, 0, "the review turn is TOOL-LESS (the EMPTY catalog is the boundary)");
  assert.ok(toolsOf(launchBody).length > 0, "the launch turn carries the FULL catalog (the tool-less boundary is review-specific)");

  // (c) the AGENT reviewer: the STILL-ACTIVE Minion acquires the review
  const rAg = await rpc(PORT_RG3, "ordis.review", { missionId: mid, reviewer: "agent" });
  const rvAg = rAg.result as { ok?: boolean; reason?: string; review?: { intent?: string } } | undefined;
  assert.ok(rvAg && rvAg.ok === true, "the agent review ran on the still-active Minion (fold known + lifecycle ACTIVE + binding): " + JSON.stringify(rvAg ?? {}));

  // (e) DISPATCH-TIME boundary: a model-emitted tool_call despite the
  // EMPTY offered catalog is a HARD FAILURE -- ZERO dispatch (the
  // boundary is dispatch-time, not offer-time-only). The probe scripts a
  // DISPATCHABLE tool name (read_file): the ZERO-effects assertion is the
  // DISCRIMINATOR -- without the dispatch-time boundary the owner
  // principal's grant WOULD let the device handler record the effect.
  const effectsBefore = rig.effects.length;
  const rEsc = await rpc(PORT_RG3, "ordis.review", { missionId: mid });
  const rvEsc = rEsc.result as { ok?: boolean; reason?: string } | undefined;
  assert.ok(rvEsc && rvEsc.ok === false, "the tool-escape review turn is REFUSED (the hard failure ends the turn; NO decision line is posted): " + JSON.stringify(rvEsc ?? {}));
  assert.match(String(rvEsc?.reason ?? ""), /NO parseable decision|HARD FAILURE|tool/i, "the refusal names the dispatch-time boundary");
  assert.equal(rig.effects.length, effectsBefore, "ZERO dispatch (the device handler was NEVER invoked on the review turn)");

  // (d) post-terminal: the agent reviewer REFUSES (CLOSED fold + effective lifecycle)
  releaseGate();
  const settled = await awaitAdmissionState(gw, admId, (s) => s === "RESOLVED" || s === "UNRESOLVED", 30000, "the mission settles");
  assert.equal(settled, "RESOLVED", "the mission RESOLVES");
  const rAg2 = await rpc(PORT_RG3, "ordis.review", { missionId: mid, reviewer: "agent" });
  const rvAg2 = rAg2.result as { ok?: boolean; reason?: string } | undefined;
  assert.ok(rvAg2 && rvAg2.ok === false, "the post-terminal agent review is REFUSED");
  assert.match(String(rvAg2?.reason ?? ""), /CLOSED|lifecycle|EFFECTIVE/i, "the refusal names the lifecycle verification");
  await rig.gw.stop();
  fake.close();
});

// ============================================================================
// D-RG03 (bypass-2 closure): NO concurrent review execution on the SAME
// session -- the latch refuses the overlapping wake (the bounds iteration
// counter and the decision posting are NEVER raced); the in-flight LAUNCH
// turn is NOT latched (the Minion acquires the review inside its OWN
// governed loop -- the accepted central-witness pattern, PRESERVED);
// the latch is RELEASED after the wake (sequential reviews still run).
// ============================================================================
const PORT_RG3B = 19677;

test("D-RG03b: the review latch -- overlapping review wakes on the same session REFUSE; the sequential wake still runs", async () => {
  const dir = tmpDir("rg03b");
  let releaseReview!: () => void;
  const reviewGate = new Promise<void>((res) => { releaseReview = res; });
  const fake = await routingProviderHttp({
    minionResponse: "rg03b-minion-done",
    reviewGate: () => reviewGate,
    script: [
      { content: "DECISION: REVIEW | rg03b first review accepted" },
      { content: "DECISION: REVIEW | rg03b sequential review accepted" },
    ],
  });
  const rig = await bootGoverned(dir, PORT_RG3B, fake);
  const gw = rig.gw;
  const d = await rpc(PORT_RG3B, "ordis.delegate", { task: "rg03b mission task", idempotencyKey: "rg03b-key-1" });
  assert.equal(d.httpOk, true, "the delegation is accepted: " + JSON.stringify(d.error ?? ""));
  const ref = d.result?.reference as { missionId?: string; admissionId?: string } | undefined;
  const mid = String(ref?.missionId ?? "");
  const admId = String(ref?.admissionId ?? "");
  const fold = await boundedWait(() => gw.presence.missionFoldProbe(mid), (f) => f.kind === "known", 15000, "the mission is OPENED");
  assert.ok(fold, "the mission is OPENED");
  // (a) the FIRST review wake goes IN-FLIGHT (the gated review turn holds
  // the latch across the WHOLE critical section: advance -> turn -> post)
  const pA = rpc(PORT_RG3B, "ordis.review", { missionId: mid });
  await new Promise((r) => setTimeout(r, 600));
  // (b) the OVERLAPPING wake REFUSES (the bounds thread AND the reviewer
  // session are both latched; NO concurrent execution on the same session)
  const rB = await rpc(PORT_RG3B, "ordis.review", { missionId: mid });
  const rvB = rB.result as { ok?: boolean; reason?: string } | undefined;
  assert.ok(rvB && rvB.ok === false, "the overlapping review wake is REFUSED: " + JSON.stringify(rvB ?? {}));
  assert.match(String(rvB?.reason ?? ""), /ALREADY IN FLIGHT|concurrent/i, "the refusal names the latch");
  // (c) releasing the gate completes wake A (the model-produced DECISION)
  releaseReview();
  const rvA = (await pA).result as { ok?: boolean; reason?: string; review?: { intent?: string } } | undefined;
  assert.ok(rvA && rvA.ok === true, "the first review wake completed: " + JSON.stringify(rvA ?? {}));
  assert.equal(rvA?.review?.intent, "REVIEW", "the decision is the model's (strictly parsed by the runtime)");
  // (d) the latch is RELEASED: the SEQUENTIAL wake still runs (NO
  // perpetual block; the bounded termination owns the dialogue limit)
  const rC = await rpc(PORT_RG3B, "ordis.review", { missionId: mid });
  const rvC = rC.result as { ok?: boolean; reason?: string; review?: { intent?: string } } | undefined;
  assert.ok(rvC && rvC.ok === true, "the sequential review after the latch release runs: " + JSON.stringify(rvC ?? {}));
  assert.equal(rvC?.review?.intent, "REVIEW", "the second decision is the model's");
  await rig.gw.stop();
  fake.close();
});

// ============================================================================
// D-RG04: RUNTIME notification + durable delivery -- the lifecycle
// produces the notification (NO manual invocation); the volatile enqueue
// is RECOVERABLE across a restart (equivalent evidence or explicit
// uncertainty); a revoked subscription NEVER receives.
// ============================================================================
const PORT_RG4 = 19674;
const PORT_RG4C = 19675;
// D-RG04-R: the THREE targeted counterexamples (d)(e)(f) each run on a
// FRESH port (the existing ports 19671-19677 are TAKEN).
const PORT_RG4D = 19678;
const PORT_RG4E = 19679;
const PORT_RG4F = 19680;

test("D-RG04: lifecycle-produced notification + restart recovery of the volatile enqueue + revoked-subscription refusal", async () => {
  const dir = tmpDir("rg04");
  let releaseGate!: () => void;
  const gate = new Promise<void>((res) => { releaseGate = res; });
  const fake = await routingProviderHttp({ minionResponse: "rg04-minion-done", minionGate: () => gate });
  const rig = await bootGoverned(dir, PORT_RG4, fake);
  const gw = rig.gw;
  const d = await rpc(PORT_RG4, "ordis.delegate", { task: "rg04 mission task", idempotencyKey: "rg04-key-1" });
  assert.equal(d.httpOk, true, "the delegation is accepted: " + JSON.stringify(d.error ?? ""));
  const ref = d.result?.reference as { missionId?: string; admissionId?: string } | undefined;
  const mid = String(ref?.missionId ?? "");
  const admId = String(ref?.admissionId ?? "");
  const fold = await boundedWait(() => gw.presence.missionFoldProbe(mid), (f) => f.kind === "known", 15000, "the mission is OPENED");
  assert.ok(fold, "the mission is OPENED while gated");
  // the subscription is created BEFORE the outcome (the lifecycle fires at completion)
  const sub = gw.ordis!.subscribeToMission({ principalId: "admin", scope: { missionId: mid }, triggerStates: ["outcome_recorded", "completed"] });
  assert.ok(sub && typeof sub.subscriptionId === "string" && sub.subscriptionId.length > 0, "the subscription is DURABLE (host-derived principal + scoped + vocabulary-checked)");
  releaseGate();
  const settled = await awaitAdmissionState(gw, admId, (s) => s === "RESOLVED" || s === "UNRESOLVED", 30000, "the mission settles");
  assert.equal(settled, "RESOLVED", "the mission RESOLVES through the real journal");
  // (a) the LIFECYCLE produced the notification AUTOMATICALLY (the trigger
  // is re-derived from the authoritative journal; NO manual invocation)
  const delivered = await boundedWait(() => {
    const all = gw.ordis!.deliveries.listAll();
    return all.find((x) => x.missionId === mid && (x.state === "sent" || x.state === "acknowledged")) ?? null;
  }, (v) => v !== null, 10000, "the lifecycle notification is delivered");
  assert.ok(delivered, "the mission outcome notification was delivered through the EXISTING lifecycle");
  assert.ok(auditHas(gw, "ordis.notify.lifecycle_delivered", mid), "the lifecycle delivery is audited (the runtime observed the outcome)");
  // the transport receipt is DURABLE
  const receiptsFile = join(dir, "ordis", "collab", "ordis-transport-receipts.json");
  const receiptsRaw = JSON.parse(readFileSync(receiptsFile, "utf8")) as { receipts?: Array<{ deliveryId?: string; recoveredAt?: number }> };
  const receiptBefore = (receiptsRaw.receipts ?? []).find((r) => r.deliveryId === delivered?.deliveryId);
  assert.ok(receiptBefore, "the enqueue receipt is durable");
  assert.equal(receiptBefore?.recoveredAt, undefined, "no recovery stamp before the restart");
  // (b) RESTART: the volatile buffer is PROVABLY lost => the recovery
  // REPAIRS it (the SAME delivery identity, re-verified destination)
  await rig.gw.stop();
  const rig2 = await startGateway(dir, PORT_RG4, fake);
  const gw2 = rig2.gw;
  assert.ok(auditHas(gw2, "ordis.notify.enqueue_recovered", String(delivered?.deliveryId)), "the recovery RE-ENQUEUED the lost volatile message (the same delivery identity)");
  const stillSent = gw2.ordis!.deliveries.listAll().find((x) => x.deliveryId === delivered?.deliveryId);
  assert.ok(stillSent && (stillSent.state === "sent" || stillSent.state === "acknowledged"), "the recovery NEVER fabricates a state transition (the durable record is intact)");
  const receiptsRaw2 = JSON.parse(readFileSync(receiptsFile, "utf8")) as { receipts?: Array<{ deliveryId?: string; recoveredAt?: number }> };
  const receiptAfter = (receiptsRaw2.receipts ?? []).find((r) => r.deliveryId === delivered?.deliveryId);
  assert.ok(receiptAfter && typeof receiptAfter.recoveredAt === "number" && receiptAfter.recoveredAt > 0, "the recovery evidence stamps the durable receipt (recoveredAt)");
  await rig2.gw.stop();

  // (c) the REVOKED subscription NEVER receives: the recovery REFUSES and
  // the delivery goes to EXPLICIT uncertainty. A delivered subscription is
  // TERMINAL (CF-D04: delivered>revoked is NOT allowed), so the revoked
  // case is arranged on a SECOND mission: the delivery is SENT through the
  // REAL store + REAL send path while its subscription is still ACTIVE,
  // the subscription is then REVOKED (active->revoked is legal), and the
  // restart recovery REFUSES (a revoked subscription NEVER receives =>
  // delivery_uncertain; NEVER a blind resend).
  const dirC = tmpDir("rg04c");
  let releaseGateC!: () => void;
  const gateC = new Promise<void>((res) => { releaseGateC = res; });
  const fakeC = await routingProviderHttp({ minionResponse: "rg04c-minion-done", minionGate: () => gateC });
  const rigC = await bootGoverned(dirC, PORT_RG4C, fakeC);
  const gwC = rigC.gw;
  const dC = await rpc(PORT_RG4C, "ordis.delegate", { task: "rg04c mission task", idempotencyKey: "rg04c-key-1" });
  assert.equal(dC.httpOk, true, "the second delegation is accepted: " + JSON.stringify(dC.error ?? ""));
  const refC = dC.result?.reference as { missionId?: string } | undefined;
  const midC = String(refC?.missionId ?? "");
  const foldC = await boundedWait(() => gwC.presence.missionFoldProbe(midC), (f) => f.kind === "known", 15000, "the second mission is OPENED");
  assert.ok(foldC, "the second mission is OPENED while gated");
  const subC = gwC.ordis!.subscribeToMission({ principalId: "admin", scope: { missionId: midC }, triggerStates: ["outcome_recorded", "completed"] });
  assert.ok(subC && subC.subscriptionId, "the second subscription is DURABLE");
  // ARRANGE the SENT delivery through the REAL store + REAL send path:
  const ctxC = gwC.ordis!.ensurePrincipalContext("admin");
  const ccsC = ctxC.ok ? String((ctxC.value as { coreContextSessionId?: string }).coreContextSessionId ?? "") : "";
  assert.ok(ccsC, "the principal context resolves to the governed core session");
  const recC = gwC.ordis!.deliveries.receiveEvent({ subscriptionId: String(subC.subscriptionId), sourceEventId: "rg04c-arranged-event:CLOSED", destinationRef: "session:" + ccsC, missionId: midC });
  gwC.ordis!.deliveries.reserve(recC.deliveryId);
  const sentC = gwC.ordis!.sendNotification(recC.deliveryId);
  assert.ok(sentC.ok, "the arranged delivery is SENT through the REAL path: " + JSON.stringify((sentC as { reason?: string }).reason ?? ""));
  // the subscription is now REVOKED (active -> revoked: a LEGAL transition)
  gwC.ordis!.subscriptions.revoke(String(subC.subscriptionId), { revokedBy: "admin" });
  releaseGateC();
  await boundedWait(() => { const f = gwC.presence.missionFoldProbe(midC); return f.kind === "known" && f.status === "CLOSED" ? "closed" : null; }, (v) => v === "closed", 30000, "the second mission settles");
  await rigC.gw.stop();
  const rigC2 = await startGateway(dirC, PORT_RG4C, fakeC);
  assert.ok(auditHas(rigC2.gw, "ordis.notify.enqueue_recovery_uncertain", recC.deliveryId), "the REVOKED delivery is NOT re-sent (the recovery REFUSES)");
  const uncertain = rigC2.gw.ordis!.deliveries.listAll().find((x) => x.deliveryId === recC.deliveryId);
  assert.equal(uncertain?.state, "delivery_uncertain", "the delivery is EXPLICITLY delivery_uncertain (NEVER a blind resend)");
  await rigC2.gw.stop();
  fakeC.close();

  // ---- D-RG04-R (d): GRANT/authority REVOKED BEFORE recovery -- the
  // recovery runs the SAME CURRENT-authority verification the send path
  // consults. The subscription itself is NEVER revoked (case (c) owns the
  // revoked-subscription check); the UNDERLYING grant surface (the
  // principal context binding) is REVOKED => verifyCurrentAuthority is
  // FALSE => the recovery REFUSES => the delivery goes to EXPLICIT
  // uncertainty (NEVER a blind resend). The audit refusal NAMES the
  // CURRENT-authority re-verification (NOT the subscription-state check).
  const dirD = tmpDir("rg04d");
  let releaseGateD!: () => void;
  const gateD = new Promise<void>((res) => { releaseGateD = res; });
  const fakeD = await routingProviderHttp({ minionResponse: "rg04d-minion-done", minionGate: () => gateD });
  const rigD = await bootGoverned(dirD, PORT_RG4D, fakeD);
  const gwD = rigD.gw;
  const dD = await rpc(PORT_RG4D, "ordis.delegate", { task: "rg04d mission task", idempotencyKey: "rg04d-key-1" });
  assert.equal(dD.httpOk, true, "the third delegation is accepted: " + JSON.stringify(dD.error ?? ""));
  const refD = dD.result?.reference as { missionId?: string } | undefined;
  const midD = String(refD?.missionId ?? "");
  const foldD = await boundedWait(() => gwD.presence.missionFoldProbe(midD), (f) => f.kind === "known", 15000, "the third mission is OPENED");
  assert.ok(foldD, "the third mission is OPENED while gated");
  const subD = gwD.ordis!.subscribeToMission({ principalId: "admin", scope: { missionId: midD }, triggerStates: ["outcome_recorded", "completed"] });
  assert.ok(subD && subD.subscriptionId, "the third subscription is DURABLE");
  // ARRANGE the SENT delivery through the REAL store + REAL send path (the
  // case-(c) idiom) while the subscription is ACTIVE AND the authority is INTACT.
  const ctxD = gwD.ordis!.ensurePrincipalContext("admin");
  const ccsD = ctxD.ok ? String((ctxD.value as { coreContextSessionId?: string }).coreContextSessionId ?? "") : "";
  assert.ok(ccsD, "the principal context resolves to the governed core session");
  const recD = gwD.ordis!.deliveries.receiveEvent({ subscriptionId: String(subD.subscriptionId), sourceEventId: "rg04d-arranged-event:CLOSED", destinationRef: "session:" + ccsD, missionId: midD });
  gwD.ordis!.deliveries.reserve(recD.deliveryId);
  const sentD = gwD.ordis!.sendNotification(recD.deliveryId);
  assert.ok(sentD.ok, "the arranged delivery is SENT through the REAL path while the authority is INTACT: " + JSON.stringify((sentD as { reason?: string }).reason ?? ""));
  // REVOKE the UNDERLYING grant surface: the principal context binding is
  // TERMINALLY revoked (the HOST action; durable). The SUBSCRIPTION itself
  // is NEVER revoked -- the CURRENT-authority verification is what bites.
  const revokedBindD = gwD.ordis!.principalBindings.revoke("admin", { revokedBy: "admin" });
  assert.ok(revokedBindD.ok, "the principal context binding is REVOKED (HOST action; durable + TERMINAL): " + JSON.stringify((revokedBindD as { reason?: string }).reason ?? ""));
  const subDState = gwD.ordis!.subscriptions.get(String(subD.subscriptionId));
  assert.ok(subDState && subDState.state === "active", "the subscription is STILL active (the CURRENT-authority check -- NOT the subscription-state check -- is what must bite)");
  releaseGateD();
  await boundedWait(() => { const f = gwD.presence.missionFoldProbe(midD); return f.kind === "known" && f.status === "CLOSED" ? "closed" : null; }, (v) => v === "closed", 30000, "the third mission settles");
  await rigD.gw.stop();
  const rigD2 = await startGateway(dirD, PORT_RG4D, fakeD);
  assert.ok(auditHas(rigD2.gw, "ordis.notify.enqueue_recovery_uncertain", recD.deliveryId), "the recovery REFUSES when the CURRENT authority is GONE (the revoked binding => verifyCurrentAuthority FALSE)");
  assert.ok(auditHas(rigD2.gw, "ordis.notify.enqueue_recovery_uncertain", "CURRENT-authority"), "the refusal NAMES the CURRENT-authority re-verification (NOT the subscription-state check of case (c))");
  const uncertainD = rigD2.gw.ordis!.deliveries.listAll().find((x) => x.deliveryId === recD.deliveryId);
  assert.equal(uncertainD?.state, "delivery_uncertain", "the delivery is EXPLICITLY delivery_uncertain (NEVER a blind resend)");
  const subDState2 = rigD2.gw.ordis!.subscriptions.get(String(subD.subscriptionId));
  assert.ok(subDState2 && subDState2.state === "active", "the subscription is STILL active across the restart (the refusal is the authority check, NOT the subscription state)");
  await rigD2.gw.stop();
  fakeD.close();

  // ---- D-RG04-R (e): SEND under STOPPING -- the QUIESCENCE gate applies
  // to EVERY send path: the ords.notify.send RPC is NOT a bypass. The
  // gateway is driven toward STOPPING through the SAME primitive the
  // gateway stop() sequence calls FIRST (OrdisDelegation.beginShutdown);
  // a fully valid reserved delivery (active subscription + intact
  // authority + attributed destination -- the ONLY difference from the
  // working case (c) is the shutdown state) is REFUSED in that window:
  // NO enqueue, NO receipt, NO state transition. The LIFECYCLE
  // notification is quiescent TOO; the TERMINAL state refuses identically.
  const dirE = tmpDir("rg04e");
  let releaseGateE!: () => void;
  const gateE = new Promise<void>((res) => { releaseGateE = res; });
  const fakeE = await routingProviderHttp({ minionResponse: "rg04e-minion-done", minionGate: () => gateE });
  const rigE = await bootGoverned(dirE, PORT_RG4E, fakeE);
  const gwE = rigE.gw;
  const dE = await rpc(PORT_RG4E, "ordis.delegate", { task: "rg04e mission task", idempotencyKey: "rg04e-key-1" });
  assert.equal(dE.httpOk, true, "the fourth delegation is accepted: " + JSON.stringify(dE.error ?? ""));
  const refE = dE.result?.reference as { missionId?: string } | undefined;
  const midE = String(refE?.missionId ?? "");
  const foldE = await boundedWait(() => gwE.presence.missionFoldProbe(midE), (f) => f.kind === "known", 15000, "the fourth mission is OPENED");
  assert.ok(foldE, "the fourth mission is OPENED while gated");
  const subE = gwE.ordis!.subscribeToMission({ principalId: "admin", scope: { missionId: midE }, triggerStates: ["outcome_recorded", "completed"] });
  assert.ok(subE && subE.subscriptionId, "the fourth subscription is DURABLE");
  // ARRANGE a RESERVED delivery through the REAL store (the case-(c) idiom
  // MINUS the send: the delivery is FULLY valid while RUNNING).
  const ctxE = gwE.ordis!.ensurePrincipalContext("admin");
  const ccsE = ctxE.ok ? String((ctxE.value as { coreContextSessionId?: string }).coreContextSessionId ?? "") : "";
  assert.ok(ccsE, "the principal context resolves to the governed core session");
  const recE = gwE.ordis!.deliveries.receiveEvent({ subscriptionId: String(subE.subscriptionId), sourceEventId: "rg04e-reserved-event:CLOSED", destinationRef: "session:" + ccsE, missionId: midE });
  gwE.ordis!.deliveries.reserve(recE.deliveryId);
  // drive the gateway toward STOPPING (the SAME primitive gw.stop() calls
  // FIRST -- the gateway stop composition step (1)).
  gwE.ordis!.delegation.beginShutdown();
  assert.equal(gwE.ordis!.delegation.shutdownState, "STOPPING", "the shutdown state observably transitions to STOPPING");
  // the DIRECT send path REFUSES (the quiescence gate on EVERY send path) ...
  const sentE = gwE.ordis!.sendNotification(recE.deliveryId);
  assert.equal(sentE.ok, false, "the send under STOPPING is REFUSED (the quiescence gate)");
  assert.match(String((sentE as { reason?: string }).reason ?? ""), /QUIESCENT|STOPPING/, "the refusal names the quiescence discipline");
  // ... AND the ords.notify.send RPC path refuses IDENTICALLY (NOT a bypass).
  const rpcE = await rpc(PORT_RG4E, "ordis.notify.send", { deliveryId: recE.deliveryId });
  const rvE = rpcE.result as { ok?: boolean; reason?: string } | undefined;
  assert.equal(rpcE.httpOk, true, "the RPC ingress is reachable (the refusal is the GATE, not the ingress): " + JSON.stringify(rpcE.error ?? ""));
  assert.ok(rvE && rvE.ok === false, "the ords.notify.send RPC REFUSES under STOPPING (NOT a bypass)");
  assert.match(String(rvE?.reason ?? ""), /QUIESCENT|STOPPING/, "the RPC refusal names the quiescence discipline");
  // NO enqueue / NO receipt / NO state transition.
  const stateE = gwE.ordis!.deliveries.listAll().find((x) => x.deliveryId === recE.deliveryId);
  assert.equal(stateE?.state, "delivery_reserved", "the delivery NEVER transitioned (NO enqueue under STOPPING)");
  assert.equal(auditHas(gwE, "ordis.notify.sent", recE.deliveryId), false, "NO ordis.notify.sent audit (the enqueue NEVER happened)");
  const receiptsFileE = join(dirE, "ordis", "collab", "ordis-transport-receipts.json");
  let receiptEntriesE: Array<{ deliveryId?: string }> = [];
  if (existsSync(receiptsFileE)) { try { receiptEntriesE = ((JSON.parse(readFileSync(receiptsFileE, "utf8")) as { receipts?: Array<{ deliveryId?: string }> }).receipts) ?? []; } catch { receiptEntriesE = []; } }
  assert.equal(receiptEntriesE.some((r) => r.deliveryId === recE.deliveryId), false, "NO transport receipt exists for the delivery (the send NEVER happened)");
  // release the gate: the mission settles; the LIFECYCLE notification is
  // quiescent TOO under STOPPING (the SAME discipline).
  releaseGateE();
  await boundedWait(() => { const f = gwE.presence.missionFoldProbe(midE); return f.kind === "known" && f.status === "CLOSED" ? "closed" : null; }, (v) => v === "closed", 30000, "the fourth mission settles");
  assert.ok(auditHas(gwE, "ordis.notify.lifecycle_skipped_quiescent", midE), "the LIFECYCLE notification is quiescent TOO under STOPPING");
  // the FULL stop reaches the TERMINAL state; a send there refuses identically.
  await rigE.gw.stop();
  assert.notEqual(gwE.ordis!.delegation.shutdownState, "RUNNING", "the gateway reaches a NON-RUNNING state after the full stop");
  const sentE2 = gwE.ordis!.sendNotification(recE.deliveryId);
  assert.equal(sentE2.ok, false, "the send under the TERMINAL state is ALSO refused (STOPPED is NOT RUNNING)");
  fakeE.close();

  // ---- D-RG04-R (f): RECOVERY WRITE FAILURE -- the recovery evidence
  // stamp is DURABLE: a receipt-store failure is NEVER swallowed as
  // best-effort. The mission settles FIRST (NO subscription exists yet =>
  // the lifecycle is a no-op; the durable receipt store carries the
  // arranged delivery ONLY), THEN the durable receipt store is CORRUPTED,
  // THEN the restart recovery's #loadReceipts FAILS CLOSED => the delivery
  // goes to EXPLICIT uncertainty (NEVER a silent best-effort success; NO
  // enqueue_recovered claim for it).
  const dirF = tmpDir("rg04f");
  let releaseGateF!: () => void;
  const gateF = new Promise<void>((res) => { releaseGateF = res; });
  const fakeF = await routingProviderHttp({ minionResponse: "rg04f-minion-done", minionGate: () => gateF });
  const rigF = await bootGoverned(dirF, PORT_RG4F, fakeF);
  const gwF = rigF.gw;
  const dF = await rpc(PORT_RG4F, "ordis.delegate", { task: "rg04f mission task", idempotencyKey: "rg04f-key-1" });
  assert.equal(dF.httpOk, true, "the fifth delegation is accepted: " + JSON.stringify(dF.error ?? ""));
  const refF = dF.result?.reference as { missionId?: string } | undefined;
  const midF = String(refF?.missionId ?? "");
  const foldF = await boundedWait(() => gwF.presence.missionFoldProbe(midF), (f) => f.kind === "known", 15000, "the fifth mission is OPENED");
  assert.ok(foldF, "the fifth mission is OPENED while gated");
  releaseGateF();
  await boundedWait(() => { const f = gwF.presence.missionFoldProbe(midF); return f.kind === "known" && f.status === "CLOSED" ? "closed" : null; }, (v) => v === "closed", 30000, "the fifth mission settles");
  // the subscription + the arranged SENT delivery AFTER the settlement (NO
  // lifecycle delivery exists: the subscription was created AFTER the
  // outcome -- the durable receipt store carries the arranged delivery ONLY).
  const subF = gwF.ordis!.subscribeToMission({ principalId: "admin", scope: { missionId: midF }, triggerStates: ["outcome_recorded", "completed"] });
  assert.ok(subF && subF.subscriptionId, "the fifth subscription is DURABLE");
  const ctxF = gwF.ordis!.ensurePrincipalContext("admin");
  const ccsF = ctxF.ok ? String((ctxF.value as { coreContextSessionId?: string }).coreContextSessionId ?? "") : "";
  assert.ok(ccsF, "the principal context resolves to the governed core session");
  const recF = gwF.ordis!.deliveries.receiveEvent({ subscriptionId: String(subF.subscriptionId), sourceEventId: "rg04f-arranged-event:CLOSED", destinationRef: "session:" + ccsF, missionId: midF });
  gwF.ordis!.deliveries.reserve(recF.deliveryId);
  const sentF = gwF.ordis!.sendNotification(recF.deliveryId);
  assert.ok(sentF.ok, "the arranged delivery is SENT through the REAL path (the receipt is persisted): " + JSON.stringify((sentF as { reason?: string }).reason ?? ""));
  // the receipt store EXISTS + is valid BEFORE the corruption (the recovery
  // would otherwise never reach the load).
  const receiptsFileF = join(dirF, "ordis", "collab", "ordis-transport-receipts.json");
  assert.ok(existsSync(receiptsFileF), "the durable receipt store EXISTS (the send persisted the receipt)");
  // CORRUPT the durable receipt store: the restart recovery's
  // #loadReceipts FAILS CLOSED (the parse error PROPAGATES -- it is NOT
  // swallowed; the outer guard moves the delivery to uncertainty).
  writeFileSync(receiptsFileF, "{ this is NOT a valid receipt store ]");
  await rigF.gw.stop();
  const rigF2 = await startGateway(dirF, PORT_RG4F, fakeF);
  assert.ok(auditHas(rigF2.gw, "ordis.notify.enqueue_recovery_uncertain", recF.deliveryId), "the recovery REFUSES on an UNREADABLE evidence store (the failure PROPAGATES => uncertainty)");
  assert.ok(auditHas(rigF2.gw, "ordis.notify.enqueue_recovery_uncertain", "unreadable"), "the refusal NAMES the unreadable receipt store (fail closed; D-FCL-04)");
  const uncertainF = rigF2.gw.ordis!.deliveries.listAll().find((x) => x.deliveryId === recF.deliveryId);
  assert.equal(uncertainF?.state, "delivery_uncertain", "the delivery is EXPLICITLY delivery_uncertain (NEVER a silent best-effort success)");
  assert.equal(auditHas(rigF2.gw, "ordis.notify.enqueue_recovered", recF.deliveryId), false, "NO recovery claim for the delivery (unverifiable evidence is NEVER a recovery claim)");
  await rigF2.gw.stop();
  fakeF.close();

  fake.close();
});

// ============================================================================
// D-RG05: AUTHORITATIVE launch + lifecycle -- the seam re-verifies the
// DURABLE admission record + the ownership correspondence AT THE SEAM
// (a recomputable hash alone proves NOTHING); EVERY divergence REFUSES
// BEFORE the binding derivation, the funding and ANY accounting mutation.
// ============================================================================
const PORT_RG5 = 19676;

test("D-RG05: the seam re-verifies the authoritative admission -- real-assembly verification + every divergence refuses (fail closed)", async () => {
  // (a) the REAL assembly: the launch passed the seam's authoritative
  // verification (the resolver is host-wired to the durable store)
  const dirA = tmpDir("rg05a");
  const fakeA = await routingProviderHttp({ minionResponse: "rg05-minion-done" });
  const rigA = await bootGoverned(dirA, PORT_RG5, fakeA);
  const gwA = rigA.gw;
  const d = await rpc(PORT_RG5, "ordis.delegate", { task: "rg05 mission task", idempotencyKey: "rg05-key-a" });
  assert.equal(d.httpOk, true, "the delegation is accepted: " + JSON.stringify(d.error ?? ""));
  const refA = d.result?.reference as { missionId?: string; admissionId?: string } | undefined;
  const settledA = await awaitAdmissionState(gwA, String(refA?.admissionId ?? ""), (s) => s === "RESOLVED" || s === "UNRESOLVED", 30000, "the mission settles");
  assert.equal(settledA, "RESOLVED", "the mission RESOLVES through the verified seam");
  assert.ok(auditHas(gwA, "ordis.launch.admission_verified_at_seam", String(refA?.missionId ?? "")), "the REAL launch passed the seam's AUTHORITATIVE admission verification");
  await rigA.gw.stop();
  fakeA.close();

  // (b)-(g): the DIRECT seam counterexamples -- the units under test are
  // REAL (the seam); the resolver is a HOST-PORT double (disclosed: the
  // real assembly wires it lazily to the durable delegation store). Each
  // divergence REFUSES BEFORE the funding (chatCalls === 0 ALWAYS).
  type View = { admissionId: string; state: string; principalId: string; deadlineAt: number; authorityCeiling: readonly string[]; reservationId: string; originalTask: string; contentHash: string; objectiveId: string; workerSessionId: string };
  async function seamCase(resolver: ((missionId: string) => View | null) | undefined, deadline: number, over?: { ceiling?: string[]; objectiveId?: string; owner?: string }): Promise<{ ok: boolean; code: string; chatCalls: number }> {
    const dir = tmpDir("rg05case");
    let chatCalls = 0;
    const pg = new PresenceGateway({
      dataDir: dir,
      grants: new GrantsStore(join(dir, "grants")),
      chat: async () => { chatCalls++; return { text: "never" }; },
      developmentOnly: true,
      ...(resolver ? { admissionResolver: resolver } : {}),
    });
    const oid = over?.objectiveId ?? "rg05-obj";
    pg.objectives.createObjective({ objectiveId: oid, goal: "rg05 witness", ownerPrincipalId: over?.owner ?? "admin", governed: true });
    pg.objectives.claimMutatingMission(oid, "rg05-res");
    const input = {
      admissionId: "rg05-adm",
      missionId: "rg05-mission",
      task: "rg05 task",
      objectiveId: oid,
      principalId: "admin",
      sessionId: "rg05-session",
      remit: [],
      reservationId: "rg05-res",
      contentHash: delegationContentHash({ principalId: "admin", idempotencyKey: "rg05-key", task: "rg05 task", objectiveId: oid }),
      idempotencyKey: "rg05-key",
      accountingBinding: { schemaVersion: "ordis-accounting-binding-v1", envelopeRef: "objective:" + oid, reservationId: "rg05-res", effectsScope: ["fs.read"], boundAt: Date.now() },
      launchCeiling: over?.ceiling ?? [],
      deadlineAt: deadline,
    } as Parameters<PresenceGateway["runAdmissionLaunch"]>[0];
    const r = await pg.runAdmissionLaunch(input);
    return { ok: Boolean(r.ok), code: String((r as { code?: string }).code ?? ""), chatCalls };
  }
  const deadline = Date.now() + 120000;
  const baseView: View = {
    admissionId: "rg05-adm", state: "MISSION_OPENED", principalId: "admin", deadlineAt: deadline, authorityCeiling: [], reservationId: "rg05-res",
    // D-RG05-R: the INTEGRAL identity (matching the launch input).
    originalTask: "rg05 task",
    contentHash: delegationContentHash({ principalId: "admin", idempotencyKey: "rg05-key", task: "rg05 task", objectiveId: "rg05-obj" }),
    objectiveId: "rg05-obj",
    workerSessionId: "rg05-session",
  };

  // (b) NO resolver => the seam REFUSES (the authoritative admission
  // CANNOT be verified => fail closed)
  const rb = await seamCase(undefined, deadline);
  assert.equal(rb.ok, false, "without the host-side resolver the launch REFUSES");
  assert.equal(rb.code, "admission_resolver_unavailable", "the refusal names the missing resolver");
  assert.equal(rb.chatCalls, 0, "the refusal precedes the funding (ZERO provider requests)");
  // (c) the resolver finds NO durable record => REFUSES (a recomputable
  // hash alone proves NOTHING)
  const rc = await seamCase(() => null, deadline);
  assert.equal(rc.code, "admission_record_missing", "a MISSING durable admission record refuses the launch");
  assert.equal(rc.chatCalls, 0, "zero provider requests");
  // (d) the durable admission is NOT in an active launch state => REFUSES
  const rd = await seamCase(() => ({ ...baseView, state: "RESOLVED" }), deadline);
  assert.equal(rd.code, "admission_not_active", "a RESOLVED admission NEVER launches (the effective lifecycle is verified)");
  assert.equal(rd.chatCalls, 0, "zero provider requests");
  // (e) the carried principal DIVERGES from the durable admission => REFUSES
  const re = await seamCase(() => ({ ...baseView, principalId: "other-principal" }), deadline);
  assert.equal(re.code, "admission_principal_divergence", "a principal divergence refuses the launch");
  assert.equal(re.chatCalls, 0, "zero provider requests");
  // (f) the conserved reservation DIVERGES => REFUSES (NO second reservation)
  const rf = await seamCase(() => ({ ...baseView, reservationId: "other-res" }), deadline);
  assert.equal(rf.code, "admission_reservation_divergence", "a reservation divergence refuses the launch");
  assert.equal(rf.chatCalls, 0, "zero provider requests");
  // (g) the carried deadline DIVERGES from the conserved one => REFUSES
  const rg = await seamCase(() => ({ ...baseView, deadlineAt: deadline + 1 }), deadline);
  assert.equal(rg.code, "admission_deadline_divergence", "a deadline divergence refuses the launch (the deadline is NEVER renewed)");
  assert.equal(rg.chatCalls, 0, "zero provider requests");
  // (h) the launch ceiling EXPANDS beyond the conserved authority => REFUSES
  const rh = await seamCase(() => baseView, deadline, { ceiling: ["fs.write"] });
  assert.equal(rh.code, "admission_ceiling_divergence", "an authority EXPANSION refuses the launch (authority may only SHRINK)");
  assert.equal(rh.chatCalls, 0, "zero provider requests");
  // (i) the objective's LOGICAL owner DIVERGES from the admission principal
  // => REFUSES BEFORE any accounting mutation or claim release
  const ri = await seamCase(() => baseView, deadline, { objectiveId: "rg05-obj-owner", owner: "other-principal" });
  assert.equal(ri.code, "admission_owner_mismatch", "the owner correspondence is verified BEFORE any accounting mutation");
  assert.equal(ri.chatCalls, 0, "zero provider requests");

  // ---- D-RG05-R: the INTEGRAL identity + the PRE-AUTHORITY release gate ----
  // (k) the carried task DIVERGES from the durable ORIGINAL task => REFUSES
  const rk = await seamCase(() => ({ ...baseView, originalTask: "a DIFFERENT task" }), deadline);
  assert.equal(rk.code, "admission_task_divergence", "a task divergence refuses the launch (the identity is NOT integral)");
  assert.equal(rk.chatCalls, 0, "zero provider requests");
  // (l) the carried contentHash DIVERGES from the PERSISTED hash => REFUSES
  const rl = await seamCase(() => ({ ...baseView, contentHash: "a DIFFERENT hash" }), deadline);
  assert.equal(rl.code, "admission_content_hash_divergence", "a persisted-content-hash divergence refuses the launch");
  assert.equal(rl.chatCalls, 0, "zero provider requests");
  // (m) the bound objective DIVERGES from the associated objective => REFUSES
  const rm = await seamCase(() => ({ ...baseView, objectiveId: "rg05-obj-DIFFERENT" }), deadline);
  assert.equal(rm.code, "admission_objective_divergence", "an objective divergence refuses the launch");
  assert.equal(rm.chatCalls, 0, "zero provider requests");
  // (n) the worker session DIVERGES from the durable binding => REFUSES
  const rn = await seamCase(() => ({ ...baseView, workerSessionId: "rg05-session-DIFFERENT" }), deadline);
  assert.equal(rn.code, "admission_session_divergence", "a worker-session-binding divergence refuses the launch");
  assert.equal(rn.chatCalls, 0, "zero provider requests");
  // (o) an UNVERIFIABLE worker session binding (empty) => REFUSES
  const ro = await seamCase(() => ({ ...baseView, workerSessionId: "" }), deadline);
  assert.equal(ro.code, "admission_session_divergence", "an unverifiable worker session binding refuses the launch");
  assert.equal(ro.chatCalls, 0, "zero provider requests");

  // (p) THE decisive counterexample: an EXISTING objective + reservationId
  // but a NON-EXISTENT missionId + INVALID admission. The seam REFUSES
  // (PRE-authority) and the claim is NEVER released -- an authority refusal
  // produces NO indirect mutation through the cleanup path. The
  // authoritative stores are INVARIANT (not only chatCalls === 0).
  const dirP = tmpDir("rg05p");
  let chatCallsP = 0;
  const pgP = new PresenceGateway({
    dataDir: dirP,
    grants: new GrantsStore(join(dirP, "grants")),
    chat: async () => { chatCallsP++; return { text: "never" }; },
    developmentOnly: true,
    admissionResolver: () => null, // the NON-EXISTENT missionId has NO durable admission
  });
  const oidP = "rg05-obj-p";
  pgP.objectives.createObjective({ objectiveId: oidP, goal: "rg05 witness p", ownerPrincipalId: "admin", governed: true });
  pgP.objectives.claimMutatingMission(oidP, "rg05-res-p");
  const claimBefore = pgP.objectives.activeMissionClaim(oidP);
  assert.ok(claimBefore, "the mutative claim EXISTS before the refused launch");
  const objBefore = pgP.objectives.getObjective(oidP);
  const rP = await pgP.runAdmissionLaunch({
    admissionId: "rg05-adm-p",
    missionId: "rg05-mission-NONEXISTENT",
    task: "rg05 task p",
    objectiveId: oidP,
    principalId: "admin",
    sessionId: "rg05-session-p",
    remit: [],
    reservationId: "rg05-res-p",
    contentHash: delegationContentHash({ principalId: "admin", idempotencyKey: "rg05-key-p", task: "rg05 task p", objectiveId: oidP }),
    idempotencyKey: "rg05-key-p",
    accountingBinding: { schemaVersion: "ordis-accounting-binding-v1", envelopeRef: "objective:" + oidP, reservationId: "rg05-res-p", effectsScope: ["fs.read"], boundAt: Date.now() },
    launchCeiling: [],
    deadlineAt: Date.now() + 120000,
  } as Parameters<PresenceGateway["runAdmissionLaunch"]>[0]);
  assert.equal(rP.ok, false, "the launch REFUSES (PRE-authority: invalid admission)");
  assert.equal(String((rP as { code?: string }).code ?? ""), "admission_record_missing", "the refusal is the PRE-AUTHORITY admission verification");
  assert.equal(chatCallsP, 0, "zero provider requests");
  // the claim is NEVER released + the authoritative stores are INVARIANT
  const claimAfter = pgP.objectives.activeMissionClaim(oidP);
  assert.ok(claimAfter, "the mutative claim is STILL HELD -- a PRE-authority refusal NEVER releases it (no indirect mutation through the cleanup path)");
  assert.equal(claimAfter && claimAfter.wakeId, "rg05-res-p", "the claim identity is INVARIANT");
  const objAfter = pgP.objectives.getObjective(oidP);
  assert.equal(objAfter && objAfter.goal, objBefore && objBefore.goal, "the objective is INVARIANT (no accounting mutation)");

  // (q) D-RG05-R GATE DISCRIMINATION: for EACH integral-identity
  // divergence code a PRE-authority refusal NEVER releases the mutative
  // claim nor mutates the objective. The missionId is JOURNAL-ABSENT (the
  // frozen evidence-derived release rule WOULD release it), so ONLY the
  // PRE_AUTHORITY_REFUSAL_CODES gate holds the claim -- the gate itself is
  // discriminated: without these codes in the set the claim WOULD be released.
  const dqDeadline = Date.now() + 120000;
  const qDivergences = [
    { label: "task", over: { originalTask: "a DIFFERENT task" }, code: "admission_task_divergence" },
    { label: "contentHash", over: { contentHash: "a DIFFERENT hash" }, code: "admission_content_hash_divergence" },
    { label: "objectiveId", over: { objectiveId: "rg05-obj-q-DIFFERENT" }, code: "admission_objective_divergence" },
    { label: "session", over: { workerSessionId: "rg05-session-q-DIFFERENT" }, code: "admission_session_divergence" },
  ];
  for (const dv of qDivergences) {
    const dirQ = tmpDir("rg05q-" + dv.label);
    let chatCallsQ = 0;
    const oidQ = "rg05-obj-q-" + dv.label;
    const qContentHash = delegationContentHash({ principalId: "admin", idempotencyKey: "rg05-key-q", task: "rg05 task q", objectiveId: oidQ });
    const pgQ = new PresenceGateway({
      dataDir: dirQ,
      grants: new GrantsStore(join(dirQ, "grants")),
      chat: async () => { chatCallsQ++; return { text: "never" }; },
      developmentOnly: true,
      admissionResolver: () => ({
        admissionId: "rg05-adm-q", state: "MISSION_OPENED", principalId: "admin",
        deadlineAt: dqDeadline, authorityCeiling: [], reservationId: "rg05-res-q",
        originalTask: "rg05 task q", contentHash: qContentHash, objectiveId: oidQ, workerSessionId: "rg05-session-q",
        ...dv.over,
      }),
    });
    pgQ.objectives.createObjective({ objectiveId: oidQ, goal: "rg05 witness q", ownerPrincipalId: "admin", governed: true });
    pgQ.objectives.claimMutatingMission(oidQ, "rg05-res-q");
    const claimBeforeQ = pgQ.objectives.activeMissionClaim(oidQ);
    assert.ok(claimBeforeQ, "the mutative claim EXISTS before the refused launch (" + dv.label + ")");
    const objBeforeQ = pgQ.objectives.getObjective(oidQ);
    const rQ = await pgQ.runAdmissionLaunch({
      admissionId: "rg05-adm-q",
      missionId: "rg05-mission-q-NONEXISTENT",
      task: "rg05 task q",
      objectiveId: oidQ,
      principalId: "admin",
      sessionId: "rg05-session-q",
      remit: [],
      reservationId: "rg05-res-q",
      contentHash: qContentHash,
      idempotencyKey: "rg05-key-q",
      accountingBinding: { schemaVersion: "ordis-accounting-binding-v1", envelopeRef: "objective:" + oidQ, reservationId: "rg05-res-q", effectsScope: ["fs.read"], boundAt: Date.now() },
      launchCeiling: [],
      deadlineAt: dqDeadline,
    } as Parameters<PresenceGateway["runAdmissionLaunch"]>[0]);
    assert.equal(rQ.ok, false, "the launch REFUSES (" + dv.label + " divergence)");
    assert.equal(String((rQ as { code?: string }).code ?? ""), dv.code, "the refusal is the " + dv.label + " divergence code");
    assert.equal(chatCallsQ, 0, "zero provider requests");
    const claimAfterQ = pgQ.objectives.activeMissionClaim(oidQ);
    assert.ok(claimAfterQ, "the mutative claim is STILL HELD -- the gate covers " + dv.code + " (a pre-authority refusal NEVER releases it)");
    assert.equal(claimAfterQ && claimAfterQ.wakeId, "rg05-res-q", "the claim identity is INVARIANT (" + dv.label + ")");
    const objAfterQ = pgQ.objectives.getObjective(oidQ);
    assert.equal(objAfterQ && objAfterQ.goal, objBeforeQ && objBeforeQ.goal, "the objective is INVARIANT (" + dv.label + ")");
  }
});
// ============================================================================
// D-RG01-R: SHARED_BUDGET_AND_MANDATORY_ENVELOPE -- the SHARED aggregate
// budget accounts for the envelope's INFERENCE/TOKEN dimensions (NOT only
// the mission count): a governed CORE turn + 2 Minions on DIFFERENT
// objectives drain the SAME aggregate; the NEXT request REFUSES BEFORE any
// provider HTTP (ZERO requests). An ABSENT envelope (operational surface)
// or a PRESENT-BUT-INVALID envelope (the direct seam) => the launch
// REFUSES (UNFUNDED, BEFORE the funding). The per-mission individual
// envelope (runMissionInference) is PRESERVED -- the shared layer is
// ADDITIVE (aggregate), NEVER a replacement.
// ============================================================================
const PORT_RG1R = 19682;

test("D-RG01-R: the SHARED aggregate funds Core + Minions on DIFFERENT objectives -- the drained aggregate REFUSES BEFORE provider HTTP; a missing/invalid envelope REFUSES (unfunded)", async () => {
  // ---- (i) the DRAIN: envelope {inferences: 2}; the shared cap 5 ----
  const dir = tmpDir("rg01r");
  const fake = await routingProviderHttp({ minionResponse: "rg01r-minion-done" });
  const rig = await bootGoverned(dir, PORT_RG1R, fake, { envelopeInferences: 2, boundsLimits: { inferences: 5, missions: 4 } });
  const gw = rig.gw;
  // The governed CORE turn is FUNDED while the aggregate has room: its
  // provider inference reserves ONE inference against the SHARED bounds
  // (the request REACHES the provider -- the funding wiring is REAL).
  const cs1 = await rpc(PORT_RG1R, "chat.send", { sessionId: "main", message: "rg01r core governed probe #1", governed: true });
  assert.equal(cs1.httpOk, true, "the FIRST governed CORE turn is FUNDED through the SHARED bounds: " + JSON.stringify(cs1.error ?? ""));
  assert.ok(fake.requests.length >= 1, "the funded CORE turn reached the provider (the reservation precedes the provider HTTP)");
  // Minion A (its OWN objective): the launch funds the envelope dimension
  // against the SHARED aggregate (missions AND inferences).
  const dA = await rpc(PORT_RG1R, "ordis.delegate", { task: "rg01r mission A", idempotencyKey: "rg01r-key-a" });
  assert.equal(dA.httpOk, true, "the first delegation is accepted: " + JSON.stringify(dA.error ?? ""));
  const refA = (dA.result?.reference ?? {}) as { missionId?: string; admissionId?: string };
  const midA = String(refA.missionId ?? "");
  const admA = String(refA.admissionId ?? "");
  const foldA = await boundedWait(() => gw.presence.missionFoldProbe(midA), (f) => f.kind === "known", 15000, "mission A is OPENED (its launch funded the envelope dimension)");
  assert.ok(foldA, "mission A is OPENED");
  const settledA = await awaitAdmissionState(gw, admA, (s) => s === "RESOLVED" || s === "UNRESOLVED", 30000, "mission A settles");
  assert.equal(settledA, "RESOLVED", "mission A RESOLVES through the real journal");
  // Minion B (a DIFFERENT objective): the SAME shared aggregate.
  const dB = await rpc(PORT_RG1R, "ordis.delegate", { task: "rg01r mission B", idempotencyKey: "rg01r-key-b" });
  assert.equal(dB.httpOk, true, "the second delegation is accepted: " + JSON.stringify(dB.error ?? ""));
  const refB = (dB.result?.reference ?? {}) as { missionId?: string; admissionId?: string };
  const midB = String(refB.missionId ?? "");
  const admB = String(refB.admissionId ?? "");
  const foldB = await boundedWait(() => gw.presence.missionFoldProbe(midB), (f) => f.kind === "known", 15000, "mission B is OPENED");
  assert.ok(foldB, "mission B is OPENED");
  const settledB = await awaitAdmissionState(gw, admB, (s) => s === "RESOLVED" || s === "UNRESOLVED", 30000, "mission B settles");
  assert.equal(settledB, "RESOLVED", "mission B RESOLVES through the real journal");
  // The shared aggregate is DRAINED: CORE 1 + launch A 2 + launch B 2 = 5
  // = the configured cap. The NEXT request -- the governed CORE turn --
  // REFUSES BEFORE any provider HTTP (ZERO requests).
  const reqsBefore = fake.requests.length;
  const cs2 = await rpc(PORT_RG1R, "chat.send", { sessionId: "main", message: "rg01r core governed probe #2", governed: true });
  // The refusal is the chat runtime's CANONICAL turn-failure surface (the
  // SAME "structured, never silent" discipline the wake path applies to a
  // bounds refusal): the turn does NOT run -- stopReason "error" carrying
  // the bounds refusal reason -- and ZERO provider requests.
  assert.equal(cs2.httpOk, true, "the chat ingress is reachable (the refusal is the FUNDING gate, NOT the ingress): " + JSON.stringify(cs2.error ?? ""));
  const cs2Result = cs2.result as { text?: string; stopReason?: string } | undefined;
  assert.ok(cs2Result && cs2Result.stopReason === "error", "the governed CORE turn is REFUSED on the DRAINED shared aggregate (BEFORE the provider HTTP): " + JSON.stringify(cs2Result ?? {}));
  assert.match(String(cs2Result?.text ?? ""), /BoundsLimitExceededError|limit exceeded|inferences/i, "the refusal NAMES the exhausted aggregate dimension");
  assert.equal(fake.requests.length, reqsBefore, "ZERO provider requests (the reservation refusal precedes the provider HTTP)");
  await rig.gw.stop();
  fake.close();

  // ---- (ii) the MANDATORY ENVELOPE at the operational surface: an
  // ABSENT envelope => the governed launch REFUSES (UNFUNDED, BEFORE the
  // funding): the refusal is audited, the mission NEVER opens, ZERO
  // provider requests.
  const dir2 = tmpDir("rg01r2");
  const fake2 = await routingProviderHttp({ minionResponse: "rg01r2-never" });
  const rig2 = await bootGoverned(dir2, PORT_RG1R + 1, fake2, { envelopeAbsent: true });
  const d2 = await rpc(PORT_RG1R + 1, "ordis.delegate", { task: "rg01r2 mission", idempotencyKey: "rg01r2-key" });
  assert.equal(d2.httpOk, true, "the admission is accepted at the D-001 boundary (the envelope refusal is at the LAUNCH funding): " + JSON.stringify(d2.error ?? ""));
  const mid2 = String(((d2.result?.reference ?? {}) as { missionId?: string }).missionId ?? "");
  const refused2 = await boundedWait(() => (auditHas(rig2.gw, "ordis.launch.refused_missing_envelope", mid2) ? "refused" : null), (v) => v === "refused", 15000, "the MISSING-envelope launch refusal is audited");
  assert.ok(refused2, "the MISSING-envelope refusal is audited (UNFUNDED, BEFORE the funding)");
  const fold2 = rig2.gw.presence.missionFoldProbe(mid2);
  assert.ok(fold2.kind !== "known", "the mission NEVER opens (the launch REFUSED BEFORE routeAct)");
  assert.equal(fake2.requests.length, 0, "ZERO provider requests (the unfunded launch NEVER reached the provider)");
  await rig2.gw.stop();
  fake2.close();

  // ---- (iii) the DIRECT seam: an envelope PRESENT but WITHOUT an
  // effective dimension ({} -- every dimension invalid/stripped) => the
  // launch REFUSES with mission_envelope_invalid (ZERO provider
  // requests). The Gateway config sanitizers strip an all-invalid
  // envelope to ABSENT (case (ii)); the DIRECT seam proves the
  // present-but-invalid branch TOO.
  const dir3 = tmpDir("rg01r3");
  let chatCalls3 = 0;
  const grants3 = new GrantsStore(join(dir3, "grants"));
  grants3.grant("local", "fs.read");
  grants3.grant("local", "fs.write");
  const deadline3 = Date.now() + 120000;
  const contentHash3 = delegationContentHash({ principalId: "admin", idempotencyKey: "rg01r3-key", task: "rg01r3 task", objectiveId: "rg01r3-obj" });
  const pg3 = new PresenceGateway({
    dataDir: dir3,
    grants: grants3,
    chat: async () => { chatCalls3++; return { text: "never" }; },
    developmentOnly: true,
    ownerPrincipalId: "admin",
    ownerAuthorizations: ["fs.read", "fs.write"],
    principalPolicy: ["fs.read", "fs.write"],
    missionEnvelope: {}, // PRESENT but NO valid dimension
    admissionResolver: () => ({
      admissionId: "rg01r3-adm",
      state: "MISSION_OPENED",
      principalId: "admin",
      deadlineAt: deadline3,
      authorityCeiling: ["fs.read", "fs.write"],
      reservationId: "rg01r3-res",
      originalTask: "rg01r3 task",
      contentHash: contentHash3,
      objectiveId: "rg01r3-obj",
      workerSessionId: "rg01r3-session",
    }),
  });
  pg3.objectives.createObjective({ objectiveId: "rg01r3-obj", goal: "rg01r3 witness", ownerPrincipalId: "admin", governed: true });
  pg3.objectives.claimMutatingMission("rg01r3-obj", "rg01r3-res");
  const r3 = await pg3.runAdmissionLaunch({
    admissionId: "rg01r3-adm",
    missionId: "rg01r3-mission",
    task: "rg01r3 task",
    objectiveId: "rg01r3-obj",
    principalId: "admin",
    sessionId: "rg01r3-session",
    remit: ["fs.read"],
    reservationId: "rg01r3-res",
    contentHash: contentHash3,
    idempotencyKey: "rg01r3-key",
    accountingBinding: { schemaVersion: "ordis-accounting-binding-v1", envelopeRef: "objective:rg01r3-obj", reservationId: "rg01r3-res", effectsScope: ["fs.read"], boundAt: Date.now() },
    launchCeiling: ["fs.read"],
    deadlineAt: deadline3,
  } as Parameters<PresenceGateway["runAdmissionLaunch"]>[0]);
  assert.equal(r3.ok, false, "the PRESENT-BUT-INVALID envelope REFUSES the launch (mission_envelope_invalid)");
  assert.equal(String((r3 as { code?: string }).code ?? ""), "mission_envelope_invalid", "the refusal is the composed envelope check (the WAKE path's check COMPOSED into the launch)");
  assert.equal(chatCalls3, 0, "zero provider requests (the unfunded launch NEVER reached the provider)");
});

// ============================================================================
// D-RG01-R2: SHARED_TOKEN_ACCOUNTING -- the SHARED aggregate accounts the
// AUTHORITATIVE token bound TOO: a governed CORE turn whose aggregate
// tokensInput is EXHAUSTED (while inferences keep RESIDUAL capacity)
// REFUSES BEFORE the provider HTTP (ZERO requests; the refusal NAMES the
// token dimension); an inference-limited envelope's Minion consumes the
// aggregate tokensInput dimension per inference; the review consumes it
// TOO -- and an ABSENT review cap is REFUSED BEFORE the provider
// (missing_operational_token_bound: REFUSE -- the inference-only baseline
// for an absent cap is REMOVED). The individual envelope (runMissionInference) is
// PRESERVED; NO double accounting when the envelope's INITIAL reservation
// already covers tokens.
// ============================================================================
const PORT_RG1R2 = 19686;
const PORT_RG1R2B = 19687;
const PORT_RG1R2C = 19688;

test("D-RG01-R2: the SHARED aggregate consumes the AUTHORITATIVE token bound -- an exhausted tokensInput REFUSES BEFORE provider HTTP while inferences keep residual capacity (Core + Minion + review; absent cap is REFUSED)", async () => {
  // ---- (i) the CORE turn: the aggregate tokensInput is EXHAUSTED (cap
  // 100) while inferences keep RESIDUAL capacity (cap 5) => the governed
  // turn REFUSES BEFORE any provider HTTP (ZERO requests) and the refusal
  // NAMES the token dimension.
  const dir = tmpDir("rg01r2");
  const fake = await routingProviderHttp({ minionResponse: "rg01r2-never" });
  const rig = await bootGoverned(dir, PORT_RG1R2, fake, { boundsLimits: { inferences: 5, missions: 4, tokensInput: 100 } });
  const gw = rig.gw;
  const reqsBefore = fake.requests.length;
  const cs = await rpc(PORT_RG1R2, "chat.send", { sessionId: "main", message: "rg01r2 core governed probe", governed: true });
  assert.equal(cs.httpOk, true, "the chat ingress is reachable (the refusal is the FUNDING gate, NOT the ingress): " + JSON.stringify(cs.error ?? ""));
  const csResult = cs.result as { text?: string; stopReason?: string } | undefined;
  assert.ok(csResult && csResult.stopReason === "error", "the governed CORE turn is REFUSED on the token-EXHAUSTED aggregate (BEFORE the provider HTTP): " + JSON.stringify(csResult ?? {}));
  assert.match(String(csResult?.text ?? ""), /tokensInput|limit exceeded/i, "the refusal NAMES the exhausted aggregate TOKEN dimension (the inferences dimension still has residual capacity)");
  assert.equal(fake.requests.length, reqsBefore, "ZERO provider requests (the token reservation refusal precedes the provider HTTP)");
  await rig.gw.stop();
  fake.close();

  // ---- (ii) the MINION: an INFERENCE-LIMITED envelope {inferences: 2}
  // (NO tokensReserved) on a token-EXHAUSTED aggregate => the per-inference
  // seam consumes the aggregate tokensInput dimension => the launch is
  // REFUSED BEFORE the provider (ZERO requests).
  const dir2 = tmpDir("rg01r2b");
  const fake2 = await routingProviderHttp({ minionResponse: "rg01r2b-never" });
  const rig2 = await bootGoverned(dir2, PORT_RG1R2B, fake2, { envelopeInferences: 2, boundsLimits: { inferences: 5, missions: 4, tokensInput: 100 } });
  const gw2 = rig2.gw;
  const d2 = await rpc(PORT_RG1R2B, "ordis.delegate", { task: "rg01r2b mission", idempotencyKey: "rg01r2b-key" });
  assert.equal(d2.httpOk, true, "the admission is accepted at the D-001 boundary (the token refusal is at the per-inference funding seam): " + JSON.stringify(d2.error ?? ""));
  const ref2 = (d2.result?.reference ?? {}) as { missionId?: string; admissionId?: string };
  const mid2 = String(ref2.missionId ?? "");
  const adm2 = String(ref2.admissionId ?? "");
  // The per-inference token refusal lands INSIDE the cognitive loop (the
  // loop absorbs a failed turn's error, so the launch SETTLES with a
  // failed contribution rather than surfacing ordis.launch.chat_failed).
  // The EXACT discriminator is ZERO provider requests: PRE-fix the seam
  // reserved ONLY inferences (the provider WAS reached); POST-fix the
  // aggregate tokensInput refusal precedes the provider HTTP (ZERO).
  const settled2 = await awaitAdmissionState(rig2.gw, adm2, (s) => s === "RESOLVED" || s === "UNRESOLVED", 30000, "the token-refused Minion launch settles");
  assert.ok(settled2 === "RESOLVED" || settled2 === "UNRESOLVED", "the token-refused Minion launch settles (the per-inference token refusal is terminal): " + String(settled2));
  assert.equal(fake2.requests.length, 0, "ZERO provider requests (the inference-limited envelope's Minion consumes the aggregate TOKEN dimension per inference -- the refusal precedes the provider HTTP)");
  await rig2.gw.stop();
  fake2.close();

  // ---- (iii) the REVIEW: the mission launches on the DEFAULT aggregate
  // (the launch funded); the aggregate tokensInput is then DRAINED (the
  // SAME monotonic discipline: reserved dimensions KEEP counting toward
  // the caps) => the agent review REFUSES BEFORE the provider (ZERO
  // review requests). D-RG01-R3 (missing_operational_token_bound: REFUSE):
  // an ABSENT review cap is REFUSED BEFORE the provider (the inference-only
  // baseline for an absent cap is REMOVED -- the authorized correction of
  // the previous expectation).
  const dir3 = tmpDir("rg01r2c");
  let releaseGate3!: () => void;
  const gate3 = new Promise<void>((res) => { releaseGate3 = res; });
  const fake3 = await routingProviderHttp({
    minionResponse: "rg01r2c-minion-done",
    minionGate: () => gate3,
    script: [{ content: "DECISION: REVIEW | must never run" }],
  });
  const rig3 = await bootGoverned(dir3, PORT_RG1R2C, fake3, { envelopeInferences: 2 });
  const gw3 = rig3.gw;
  const d3 = await rpc(PORT_RG1R2C, "ordis.delegate", { task: "rg01r2c mission", idempotencyKey: "rg01r2c-key" });
  assert.equal(d3.httpOk, true, "the delegation is accepted: " + JSON.stringify(d3.error ?? ""));
  const ref3 = (d3.result?.reference ?? {}) as { missionId?: string; admissionId?: string };
  const mid3 = String(ref3.missionId ?? "");
  const adm3 = String(ref3.admissionId ?? "");
  const fold3 = await boundedWait(() => gw3.presence.missionFoldProbe(mid3), (f) => f.kind === "known", 15000, "the mission is OPENED (its launch turn is IN-FLIGHT, gated)");
  assert.ok(fold3, "the mission is OPENED");
  // D-RG01-R3 (missing_operational_token_bound: REFUSE): the ABSENT-cap
  // review inference is REFUSED BEFORE the provider -- the inference-only
  // baseline for an absent cap is REMOVED (the authorized correction).
  const obj3 = gw3.ordis!.admissionRecordFor(mid3)?.objectiveId ?? "";
  assert.ok(obj3, "the mission carries its conserved objective");
  let absentCapRan = false;
  assert.throws(
    () => gw3.ordis!.runGovernedReviewInference({ missionId: mid3, objectiveId: obj3 }, { turn: 1, label: "rg01r2-absent-cap" }, async () => { absentCapRan = true; return "rg01r2-absent-cap-ran"; }),
    /ABSENT or NOT determinable/,
  );
  assert.equal(absentCapRan, false, "the REFUSED review's inference NEVER ran (ZERO provider requests)");
  // BARRIER (observable event; NO arbitrary sleep): the launch turn's
  // funding reservation PRECEDES the provider HTTP, so the minion request
  // arriving at the controlled transport PROVES the turn is FUNDED and
  // gated IN-FLIGHT. Draining the aggregate BEFORE that point could land
  // between the reservation attempt and its commit: the in-flight turn
  // would then be refused its reservation, settle run:error, and the
  // journal would CLOSE -- the review below would refuse at the
  // fold-closed gate instead of the intended TOKEN-dimension gate (the
  // tokensInput assertion could never observe its own refusal). The
  // ordering is platform-timing dependent; the barrier makes it
  // deterministic on EVERY platform.
  await boundedWait(
    () => (fake3.requests.some((r) => r.isMinion) ? "arrived" : null),
    (v) => v === "arrived",
    15000,
    "the launch turn reached the provider (funding reserved; the minion response stays gated IN-FLIGHT)",
  );
  // DRAIN the aggregate tokensInput (chunked; the drain lands BELOW the
  // review's per-inference cap so the review's token reservation is the
  // FIRST refusal).
  for (const chunk of [65536, 2048, 256]) {
    for (;;) {
      try {
        gw3.presence.bounds.reserve({ principalId: "admin", upperBound: { tokensInput: chunk } });
      } catch { break; }
    }
  }
  const reqsBefore3 = fake3.requests.filter((r) => r.body.includes("[ordis collaboration review ")).length;
  const r3 = await rpc(PORT_RG1R2C, "ordis.review", { missionId: mid3, reviewer: "agent" });
  const rv3 = r3.result as { ok?: boolean; reason?: string } | undefined;
  assert.ok(rv3 && rv3.ok === false, "the token-EXHAUSTED agent review is REFUSED BEFORE the provider (the review consumes the aggregate tokensInput dimension TOO): " + JSON.stringify(rv3 ?? {}));
  assert.match(String(rv3?.reason ?? ""), /tokensInput|limit exceeded/i, "the review refusal NAMES the exhausted aggregate TOKEN dimension");
  assert.equal(fake3.requests.filter((r) => r.body.includes("[ordis collaboration review ")).length, reqsBefore3, "ZERO review provider requests (the token reservation refusal precedes the provider HTTP)");
  releaseGate3();
  const settled3 = await awaitAdmissionState(gw3, adm3, (s) => s === "RESOLVED" || s === "UNRESOLVED", 30000, "the mission settles");
  assert.ok(settled3 === "RESOLVED" || settled3 === "UNRESOLVED", "the mission settles after the gate release: " + String(settled3));
  await rig3.gw.stop();
  fake3.close();
});

// ============================================================================
// D-RG03-R2: SESSION EXECUTION EXCLUSIVITY (ISOLATED READ-ONLY SNAPSHOT) --
// the agent reviewer NEVER invokes chat() on the mission's worker session:
// the review acquires a deep-frozen scoped SNAPSHOT (REUSE:
// buildShadowSnapshot + runShadow) and runs ONE tool-less funded inference
// (REUSE: chatOnce + runGovernedReviewInference). The DISCRIMINATOR: the
// mission's provider request is held IN-FLIGHT while the review completes
// -- the worker session is NEVER appended to (ZERO writes) and NO second
// concurrent inference runs on it. The ENTIRE review operation (turn ->
// parse -> POST) is INSIDE the interactive slot: a shutdown during the
// review quiesces (isQuiescent true) with the posting INSIDE the
// quiescence window (the review registry participates in isQuiescent()).
// ============================================================================
const PORT_RG3R = 19684;
const PORT_RG3R_SERIAL = 19685;

test("D-RG03-R2: the agent review runs on an ISOLATED READ-ONLY SNAPSHOT -- NO concurrent worker-session invocation, ZERO writes on the worker session; shutdown during review quiesces with the posting INSIDE the quiescence window", async () => {
  // ---- PART A (THE DISCRIMINATOR): the mission's provider request is
  // HELD IN-FLIGHT while the agent review completes on the isolated
  // snapshot -- the worker session is NEVER invoked/written by the review.
  const dirA = tmpDir("rg03r2-a");
  let releaseMinion!: () => void;
  const minionGate = new Promise<void>((res) => { releaseMinion = res; });
  // the review gate is ARMED only for the shutdown phase (a1's review
  // completes immediately; a2's review is HELD in-flight so stop() lands
  // mid-critical-section).
  let reviewGateActive = false;
  let releaseReviewA2!: () => void;
  const reviewGateA2 = new Promise<void>((res) => { releaseReviewA2 = res; });
  const fakeA = await routingProviderHttp({
    minionResponse: "rg03r2-minion-done",
    minionGate: () => minionGate,
    reviewGate: () => (reviewGateActive ? reviewGateA2 : Promise.resolve()),
    script: [
      { content: "DECISION: REVIEW | rg03r2 isolated snapshot review accepted" },
      { content: "DECISION: REVIEW | rg03r2 shutdown-phase review accepted" },
    ],
  });
  const rigA = await bootGoverned(dirA, PORT_RG3R, fakeA);
  const gwA = rigA.gw;
  const dA = await rpc(PORT_RG3R, "ordis.delegate", { task: "rg03r2 mission one", idempotencyKey: "rg03r2-key-a1" });
  assert.equal(dA.httpOk, true, "the delegation is accepted: " + JSON.stringify(dA.error ?? ""));
  const refA = dA.result?.reference as { missionId?: string; admissionId?: string } | undefined;
  const midA = String(refA?.missionId ?? "");
  const admA = String(refA?.admissionId ?? "");
  const foldA = await boundedWait(() => gwA.presence.missionFoldProbe(midA), (f) => f.kind === "known", 15000, "mission one is OPENED (its launch turn is IN-FLIGHT, gated)");
  assert.ok(foldA, "mission one is OPENED (its governed launch is IN-FLIGHT on the worker session)");

  // (a1) THE ISOLATED REVIEW: the mission's provider request is HELD
  // IN-FLIGHT (the gate) while the agent review runs. The review acquires
  // a READ-ONLY SNAPSHOT of the worker session's context and runs ONE
  // tool-less isolated inference -- the worker session is NEVER invoked
  // (NO second concurrent inference appended to / running on it) and
  // NEVER written.
  const reviewReqCount = () => fakeA.requests.filter((r) => r.body.includes("[ordis collaboration review ")).length;
  const reqsBeforeA1 = reviewReqCount();
  // The provider request may be RECORDED just AFTER the fold-known (the
  // durable hook opens the mission before the first inference is recorded):
  // WAIT for it (bounded) -- the gate holds the response, so once recorded
  // it stays IN-FLIGHT.
  const inflightA = await boundedWait(() => (fakeA.requests.some((r) => r.isMinion) ? "inflight" : null), (v) => v === "inflight", 15000, "the mission's provider request is IN-FLIGHT (recorded; the gate holds it)");
  assert.ok(inflightA, "the mission's provider request is IN-FLIGHT (recorded; the gate holds it)");
  const recA = gwA.ordis!.admissionRecordFor(midA);
  const workerSessionA = String(recA?.workerSessionId ?? "");
  assert.ok(workerSessionA, "the worker session is resolved from the durable admission record");
  const workerEntriesBefore = gwA.sessions.get(workerSessionA)?.entries.length ?? -1;
  const rAgA = await rpc(PORT_RG3R, "ordis.review", { missionId: midA, reviewer: "agent" });
  const rvAgA = rAgA.result as { ok?: boolean; reason?: string; review?: { intent?: string } } | undefined;
  assert.ok(rvAgA && rvAgA.ok === true, "the agent review completed on the ISOLATED snapshot while the mission's inference is STILL IN-FLIGHT: " + JSON.stringify(rvAgA ?? {}));
  assert.equal(rvAgA?.review?.intent, "REVIEW", "the decision is the model's output (STRICTLY parsed by the runtime)");
  assert.equal(reviewReqCount() - reqsBeforeA1, 1, "the isolated review is EXACTLY ONE tool-less inference (NO second runtime is spawned)");
  // THE DISCRIMINATOR (1): the worker session was NEVER appended to by
  // the review (the snapshot is a deep-frozen READ-ONLY acquisition; the
  // governed loop KEEPS the worker session).
  const workerEntriesAfter = gwA.sessions.get(workerSessionA)?.entries.length ?? -2;
  assert.equal(workerEntriesAfter, workerEntriesBefore, "the review made ZERO writes on the worker session (the ISOLATED snapshot acquired the context READ-ONLY -- NO concurrent worker-session invocation)");
  // THE DISCRIMINATOR (2): the mission's governed execution is STILL
  // IN-FLIGHT (the gate was NEVER released by the review; the admission
  // is NOT settled -- the review NEVER touched the worker loop).
  const stateA1 = gwA.ordis!.getStatus(admA, "admin") as { ok: boolean; value?: Record<string, unknown> };
  assert.ok(stateA1.ok && stateA1.value && (stateA1.value.state === "LAUNCH_CLAIMED" || stateA1.value.state === "MISSION_OPENED"), "the mission's governed execution is STILL IN-FLIGHT (the review did NOT touch the worker loop): " + JSON.stringify(stateA1.value ?? {}));

  // (a2) SHUTDOWN DURING REVIEW: a review wake is HELD IN-FLIGHT (gated)
  // while the gateway stops -- the ENTIRE operation (turn -> parse ->
  // POST) is INSIDE the interactive slot: stop() RESOLVES cleanly (NO
  // hang), the review outcome is DETERMINISTIC, the posting lands INSIDE
  // the quiescence window, and the delegation reaches the TERMINAL
  // quiescent state (the review registry participates in isQuiescent()).
  reviewGateActive = true;
  const pAgA2 = rpc(PORT_RG3R, "ordis.review", { missionId: midA, reviewer: "agent" });
  await boundedWait(reviewReqCount, (n) => n >= reqsBeforeA1 + 2, 15000, "the shutdown-phase review turn is IN-FLIGHT (gated)");
  const pStop = gwA.stop();
  await new Promise((r) => setTimeout(r, 300));
  releaseReviewA2();   // the gated review turn completes (INSIDE the slot)
  releaseMinion();     // the gated launch turn completes (the mission settles)
  await pStop;
  const rvAgA2 = (await pAgA2).result as { ok?: boolean; reason?: string; review?: { intent?: string } } | undefined;
  assert.ok(rvAgA2 && rvAgA2.ok === true, "the shutdown-phase review completed INSIDE the quiescence window (the posting is INSIDE the slot): " + JSON.stringify(rvAgA2 ?? {}));
  assert.equal(rvAgA2?.review?.intent, "REVIEW", "the shutdown-phase decision is the model's (posted before the quiescence completed)");
  assert.equal(gwA.ordis!.delegation.shutdownState, "STOPPED", "the delegation reached the TERMINAL STOPPED state (quiescence achieved; the ownership ceded ONLY after quiescence)");
  assert.equal(gwA.ordis!.isQuiescent(), true, "the runtime is QUIESCENT after the shutdown-phase review (the review registry participates in isQuiescent)");
  assert.ok(auditHas(gwA, "ordis.collab.review", midA), "the shutdown-phase review's decision was POSTED (the posting is INSIDE the quiescence window)");

  // ---- PART B: once the governed EXECUTION WINDOW CLOSES, the review
  // opens NO runtime on the worker session. The gated launch completes
  // (the IN-FLIGHT registry window closes); the mission SETTLES; a
  // subsequent agent review REFUSES with ZERO provider requests -- the
  // review NEVER opens a second concurrent runtime on the session of
  // a mission whose worker is no longer active.
  //
  // DESIGN NOTE (disclosed): LAUNCH_CLAIMED / MISSION_OPENED are NEVER
  // treated as proof of an ACTIVE worker -- the #missionExecInFlight
  // registry detects the ACTUAL in-flight execution around the
  // #governedLaunch seam window. In the existing flow the fold/lifecycle
  // checks refuse a non-active mission FIRST (a settled mission is
  // CLOSED); the registry is the EXPLICIT execution guarantee and
  // defense-in-depth on top. A queued-but-not-in-flight mission is NOT
  // reachable as a reviewable state: under a SERIAL provider a saturated
  // second delegate REFUSES after the bounded admission wait (no record),
  // and under CONCURRENT capacity a second launch is immediately
  // IN-FLIGHT -- so the registry's refusal is the backstop, never the
  // sole gate. ----
  const dirB = tmpDir("rg03r-b");
  let releaseMinionB!: () => void;
  const minionGateB = new Promise<void>((res) => { releaseMinionB = res; });
  const fakeB = await routingProviderHttp({
    minionResponse: "rg03r-b-minion-done",
    minionGate: () => minionGateB,
  });
  const rigB = await bootGoverned(dirB, PORT_RG3R_SERIAL, fakeB);
  const gwB = rigB.gw;
  const dB = await rpc(PORT_RG3R_SERIAL, "ordis.delegate", { task: "rg03r window mission", idempotencyKey: "rg03r-key-b1" });
  assert.equal(dB.httpOk, true, "the delegation is accepted: " + JSON.stringify(dB.error ?? ""));
  const refB = dB.result?.reference as { missionId?: string; admissionId?: string } | undefined;
  const midB = String(refB?.missionId ?? "");
  const admB = String(refB?.admissionId ?? "");
  await boundedWait(() => gwB.presence.missionFoldProbe(midB), (f) => f.kind === "known", 15000, "the window mission is OPENED (its launch turn is IN-FLIGHT, gated)");
  // release the gate => the launch turn completes => the registry window CLOSES.
  releaseMinionB();
  const settledB = await awaitAdmissionState(gwB, admB, (s) => s === "RESOLVED" || s === "UNRESOLVED", 30000, "the window mission settles (the execution window has CLOSED)");
  assert.ok(settledB === "RESOLVED" || settledB === "UNRESOLVED", "the window mission settles (the governed execution is NO LONGER in-flight): " + String(settledB));
  // the review now opens NO runtime on the session (ZERO provider requests).
  const reqsBeforeB = fakeB.requests.length;
  const rAgB = await rpc(PORT_RG3R_SERIAL, "ordis.review", { missionId: midB, reviewer: "agent" });
  const rvAgB = rAgB.result as { ok?: boolean; reason?: string } | undefined;
  assert.ok(rvAgB && rvAgB.ok === false, "the agent review after the execution window CLOSED refuses (the worker is NO LONGER active): " + JSON.stringify(rvAgB ?? {}));
  assert.equal(fakeB.requests.length, reqsBeforeB, "the post-window review made ZERO provider requests (NO second runtime is opened on the session)");
  await rigB.gw.stop();
  fakeB.close();
  await rigA.gw.stop().catch(() => { /* already stopped in a2 */ });
  fakeA.close();
});

// ============================================================================
// D-RG01-R3: TOKEN_BOUND_FINAL_CLOSURE -- the agent review binds the
// DEPLOYMENT'S EFFECTIVE context window (the CONSERVATIVE guarantee: REUSE
// of the resolveDeployment primitive, configured > provider > assumed), NOT
// the REMOVED chars/4 LOCAL estimate. The rig's provider carries
// extra.configuredContextWindow = 32768 (the model entry has NO extra), so
// the review's bound resolves to 32768 (limitSource "configured") in EVERY
// D-RG rig. DISCRIMINATORS:
//   (A) the review's SHARED-AGGREGATE token reservation MAGNITUDE is
//       EXACTLY 32768 (a pre-fix chars/4 binding was ~2-3K for the recorded
//       review wire -- STRICTLY below the in-test chars/4 upper bound);
//   (B) an aggregate refusal boundary BETWEEN the chars/4 estimate and
//       32768 REFUSES the review BEFORE the provider (a pre-fix chars/4
//       binding would have FIT and RUN -- the refusal assertion FAILS
//       pre-fix);
//   (C) when the mission envelope carries tokensReserved the review makes
//       NO second aggregate token reservation (NO double accounting) while
//       the review is STILL FUNDED + RUNS (coverage witness for the
//       D-RG01-R2/D-RG01-R3 interaction).
// ============================================================================
const PORT_RG1R3 = 19691;
const PORT_RG1R3B = 19692;
const PORT_RG1R3C = 19693;
const PORT_RG1R3D = 19694;
const PORT_RG1R3E = 19695;
const PORT_RG1R3F = 19696;

/** The mission's OPEN + IN-FLIGHT launch state (the gated-launch pattern of
 *  the existing D-RG01 witnesses): fold KNOWN, the launch's provider request
 *  RECORDED (its own reservation already durable), the objective resolved. */
async function openGatedMission(gw: Gateway, fake: { requests: Array<{ body: string; isMinion: boolean }> }, port: number, task: string, key: string, mid: { value: string }, adm: { value: string }) {
  const d = await rpc(port, "ordis.delegate", { task, idempotencyKey: key });
  assert.equal(d.httpOk, true, "the delegation is accepted: " + JSON.stringify(d.error ?? ""));
  const ref = (d.result?.reference ?? {}) as { missionId?: string; admissionId?: string };
  mid.value = String(ref.missionId ?? "");
  adm.value = String(ref.admissionId ?? "");
  await boundedWait(() => gw.presence.missionFoldProbe(mid.value), (f) => f.kind === "known", 15000, "the mission is OPENED (its launch turn is IN-FLIGHT, gated)");
  await boundedWait(() => (fake.requests.some((r) => r.isMinion) ? "inflight" : null), (v) => v === "inflight", 15000, "the launch's provider request is IN-FLIGHT (recorded; the gate holds it)");
  const obj = String(gw.ordis!.admissionRecordFor(mid.value)?.objectiveId ?? "");
  assert.ok(obj, "the mission carries its conserved objective");
  return obj;
}

const isReviewReq = (r: { body: string }) => r.body.includes("[ordis collaboration review");

test("D-RG01-R3-A: the agent review's aggregate token reservation MAGNITUDE is the deployment's effective context window (32768) -- NOT the removed chars/4 estimate -- and the review is FUNDED + RUNS", async () => {
  const dir = tmpDir("rg01r3-a");
  let releaseMinion!: () => void;
  const minionGate = new Promise<void>((res) => { releaseMinion = res; });
  const fake = await routingProviderHttp({
    minionResponse: "rg01r3-a-minion-done",
    minionGate: () => minionGate,
    script: [{ content: "DECISION: REVIEW | rg01r3-a review accepted" }],
  });
  const rig = await bootGoverned(dir, PORT_RG1R3, fake, {});
  const gw = rig.gw;
  const mid = { value: "" };
  const adm = { value: "" };
  const obj = await openGatedMission(gw, fake, PORT_RG1R3, "rg01r3-a mission task", "rg01r3-a-key", mid, adm);
  // The PRE-REVIEW baseline (the launch's own reservations/aggregates are
  // already durable -- the launch turn is gated IN-FLIGHT).
  const idsBefore = new Set(gw.presence.bounds.snapshot().reservations.map((r: { reservationId: string }) => r.reservationId));
  const aggBefore = gw.presence.objectives.aggregateAccounting(obj);
  // THE REVIEW: FUNDED + RUNS on the sufficient aggregate.
  const reqsBefore = fake.requests.filter(isReviewReq).length;
  const rAg = await rpc(PORT_RG1R3, "ordis.review", { missionId: mid.value, reviewer: "agent" });
  const rv = rAg.result as { ok?: boolean; review?: { intent?: string } } | undefined;
  assert.ok(rv && rv.ok === true, "the agent review is FUNDED and RUNS on a sufficient aggregate: " + JSON.stringify(rv ?? rAg.error ?? {}));
  assert.equal(rv?.review?.intent, "REVIEW", "the decision is the model's output (the funded review turn RAN)");
  assert.equal(fake.requests.filter(isReviewReq).length, reqsBefore + 1, "the review is EXACTLY ONE tool-less provider request");
  // THE DISCRIMINATOR (1): the review's SHARED-AGGREGATE token reservation
  // MAGNITUDE is the DEPLOYMENT'S EFFECTIVE context window (32768 -- the
  // rig's provider.extra.configuredContextWindow), NOT the removed chars/4
  // LOCAL estimate. The reservation is OBSERVABLE AFTER the RPC returns (the
  // releaseSlots recovery is NEVER a token refund -- BI-10: the reserved
  // amount STAYS accounted for the period).
  const newResv = gw.presence.bounds.snapshot().reservations.filter((r: { reservationId: string; missionId?: string }) => !idsBefore.has(r.reservationId) && r.missionId === mid.value);
  assert.equal(newResv.length, 1, "the review made EXACTLY ONE new aggregate token reservation");
  const dim = gw.presence.bounds.effectiveUpperBound(String((newResv[0] as { reservationId: string }).reservationId));
  assert.ok(dim && dim.tokensInput === 32768, "the review's reservation binds the DEPLOYMENT WINDOW (tokensInput=32768, limitSource configured): " + JSON.stringify(dim ?? null));
  // THE DISCRIMINATOR (2): the objective AGGREGATE consumed EXACTLY the
  // deployment window for the review (a pre-fix chars/4 binding would have
  // added ~2-3K -- STRICTLY below the recorded wire's chars/4 upper bound).
  const aggAfter = gw.presence.objectives.aggregateAccounting(obj);
  assert.equal(aggAfter.tokensReserved - aggBefore.tokensReserved, 32768, "the review's aggregate token consumption is EXACTLY the deployment window (32768)");
  assert.equal(aggAfter.inferencesUsed - aggBefore.inferencesUsed, 1, "the review consumed EXACTLY one aggregate inference");
  // THE PRE-FIX BOUND (in-test evidence): the removed chars/4 LOCAL estimate
  // for the RECORDED review wire (+ the 2048 output reserve) is STRICTLY
  // BELOW the deployment window -- a pre-fix binding could NEVER equal
  // 32768, so the magnitude assertions above FAIL pre-fix.
  const reviewBody = fake.requests.filter(isReviewReq).pop();
  assert.ok(reviewBody, "the review wire was recorded");
  const chars4Upper = Math.ceil(String(reviewBody?.body ?? "").length / 4) + 2048;
  assert.ok(32768 > chars4Upper, "the deployment window (32768) STRICTLY EXCEEDS the most generous chars/4 estimate of the recorded review wire (" + String(chars4Upper) + ") -- the LOCAL estimate is NOT the bound");
  releaseMinion();
  const settled = await awaitAdmissionState(gw, adm.value, (s) => s === "RESOLVED" || s === "UNRESOLVED", 30000, "the mission settles");
  assert.ok(settled === "RESOLVED" || settled === "UNRESOLVED", "the mission settles after the gate release: " + String(settled));
  await rig.gw.stop();
  fake.close();
});

test("D-RG01-R3-B: an aggregate refusal boundary BETWEEN the chars/4 estimate and the deployment window REFUSES the agent review BEFORE the provider (ZERO review requests) -- a pre-fix chars/4 binding would have FIT and RUN", async () => {
  // The aggregate tokensInput cap (36000) sits BELOW launch(~6K)+32768 and
  // FAR ABOVE the launch consumption + ANY plausible chars/4 estimate for a
  // KB-sized snapshot wire (~2-3K; the recorded review wire of the sibling
  // witness is ~1.5K chars => chars/4+2048 ~= 2.4K). The DEPLOYMENT-WINDOW
  // binding (32768) is therefore the FIRST refusal; the pre-fix chars/4
  // binding would have FIT the residual (~30K) and RUN -- the refusal
  // assertion below FAILS pre-fix.
  const dir = tmpDir("rg01r3-b");
  let releaseMinion!: () => void;
  const minionGate = new Promise<void>((res) => { releaseMinion = res; });
  const fake = await routingProviderHttp({
    minionResponse: "rg01r3-b-minion-done",
    minionGate: () => minionGate,
    script: [{ content: "DECISION: REVIEW | must never run" }],
  });
  const rig = await bootGoverned(dir, PORT_RG1R3B, fake, { boundsLimits: { tokensInput: 36000 } });
  const gw = rig.gw;
  const mid = { value: "" };
  const adm = { value: "" };
  await openGatedMission(gw, fake, PORT_RG1R3B, "rg01r3-b mission task", "rg01r3-b-key", mid, adm);
  // The launch was FUNDED on the bounded aggregate (its own token
  // reservation landed and fits the cap).
  const launchTokenResv = gw.presence.bounds.snapshot().reservations.filter((r: { missionId?: string; upperBound: { tokensInput: number } }) => r.missionId === mid.value && r.upperBound.tokensInput > 0);
  assert.ok(launchTokenResv.length >= 1, "the launch's own token reservation is durable (the launch was funded on the bounded aggregate)");
  const residual = 36000 - launchTokenResv.reduce((a: number, r: { upperBound: { tokensInput: number } }) => a + r.upperBound.tokensInput, 0);
  assert.ok(residual < 32768, "the residual aggregate capacity (" + String(residual) + ") is BELOW the deployment window (32768) -- the review's binding MUST refuse");
  assert.ok(residual > 8192, "the residual (" + String(residual) + ") keeps the pre-fix chars/4 headroom (above any plausible chars/4 estimate) -- the refusal is SPECIFIC to the 32768 binding");
  const reqsBefore = fake.requests.filter(isReviewReq).length;
  const rB = await rpc(PORT_RG1R3B, "ordis.review", { missionId: mid.value, reviewer: "agent" });
  const rv = rB.result as { ok?: boolean; reason?: string } | undefined;
  assert.ok(rv && rv.ok === false, "the agent review is REFUSED: the deployment-window reservation (32768) EXCEEDS the residual aggregate capacity: " + JSON.stringify(rv ?? rB.error ?? {}));
  assert.match(String(rv?.reason ?? ""), /tokensInput|limit exceeded/i, "the review refusal NAMES the exhausted aggregate TOKEN dimension");
  assert.equal(fake.requests.filter(isReviewReq).length, reqsBefore, "ZERO review provider requests (the token reservation refusal precedes the provider HTTP)");
  releaseMinion();
  const settled = await awaitAdmissionState(gw, adm.value, (s) => s === "RESOLVED" || s === "UNRESOLVED", 30000, "the mission settles");
  assert.ok(settled === "RESOLVED" || settled === "UNRESOLVED", "the mission settles after the gate release: " + String(settled));
  await rig.gw.stop();
  fake.close();
});

test("D-RG01-R3-C: when the mission envelope carries tokensReserved the review makes NO second aggregate token reservation (NO double accounting) while the review is STILL FUNDED + RUNS", async () => {
  // The envelope's INITIAL shared-aggregate reservation CARRIES the token
  // dimension (tokensReserved = 40000 >= the review's 32768 binding; the
  // envelope's numbers map CONSERVATIVELY onto the tokensInput dimension):
  // it is the mission's ONE and ONLY token reservation -- the per-inference
  // launch seam AND the review seam BOTH skip their own bounds token
  // reserve (envTokens > 0 => NO double accounting). (The objective-level
  // PER-MISSION envelope accounting of the inference is UNCHANGED -- that
  // is the D-RG01-R2 design; the NO-double-accounting guarantee is on the
  // SHARED aggregate dimension.)
  const dir = tmpDir("rg01r3-c");
  let releaseMinion!: () => void;
  const minionGate = new Promise<void>((res) => { releaseMinion = res; });
  const fake = await routingProviderHttp({
    minionResponse: "rg01r3-c-minion-done",
    minionGate: () => minionGate,
    script: [{ content: "DECISION: REVIEW | rg01r3-c review accepted" }],
  });
  const rig = await bootGoverned(dir, PORT_RG1R3C, fake, { envelopeRaw: { inferences: 2, tokensReserved: 40000 } });
  const gw = rig.gw;
  const mid = { value: "" };
  const adm = { value: "" };
  const obj = await openGatedMission(gw, fake, PORT_RG1R3C, "rg01r3-c mission task", "rg01r3-c-key", mid, adm);
  const tokenResvForMission = () => gw.presence.bounds.snapshot().reservations.filter((r: { missionId?: string; upperBound: { tokensInput: number } }) => r.missionId === mid.value && r.upperBound.tokensInput > 0);
  const initialTokenResv = tokenResvForMission();
  assert.equal(initialTokenResv.length, 1, "the envelope's INITIAL shared-aggregate reservation is the mission's ONLY token reservation (the per-inference launch seam made NO second one)");
  assert.equal((initialTokenResv[0] as { upperBound: { tokensInput: number } }).upperBound.tokensInput, 40000, "the INITIAL reservation carries the envelope's tokensReserved (40000) on the tokensInput dimension");
  const aggBefore = gw.presence.objectives.aggregateAccounting(obj);
  const reqsBefore = fake.requests.filter(isReviewReq).length;
  const rAg = await rpc(PORT_RG1R3C, "ordis.review", { missionId: mid.value, reviewer: "agent" });
  const rv = rAg.result as { ok?: boolean; review?: { intent?: string } } | undefined;
  assert.ok(rv && rv.ok === true, "the review is STILL FUNDED + RUNS on the envelope-covered aggregate: " + JSON.stringify(rv ?? rAg.error ?? {}));
  assert.equal(rv?.review?.intent, "REVIEW", "the decision is the model's output (the funded review turn RAN)");
  assert.equal(fake.requests.filter(isReviewReq).length, reqsBefore + 1, "the review is EXACTLY ONE tool-less provider request");
  assert.equal(tokenResvForMission().length, 1, "the review made NO second aggregate token reservation (NO double accounting: the dimension is already covered by the envelope's INITIAL reservation)");
  assert.equal(gw.presence.objectives.aggregateAccounting(obj).inferencesUsed - aggBefore.inferencesUsed, 1, "the review consumed EXACTLY one aggregate inference");
  releaseMinion();
  const settled = await awaitAdmissionState(gw, adm.value, (s) => s === "RESOLVED" || s === "UNRESOLVED", 30000, "the mission settles");
  assert.ok(settled === "RESOLVED" || settled === "UNRESOLVED", "the mission settles after the gate release: " + String(settled));
  await rig.gw.stop();
  fake.close();
});

// ============================================================================
// D-RG01-R3 COUNTEREXAMPLES (the three residual closures):
//   (D) assumed_context_window: FORBIDDEN -- the review REFUSES an ASSUMED
//       window provenance (ONLY configured/provider are accepted).
//   (E) persisted_reservation_coverage: REQUIRED -- the configured envelope
//       claim ALONE does NOT skip the per-inference token reservation; a
//       VERIFIED persisted aggregate reservation correlated to the mission
//       is required.
//   (F) missing_operational_token_bound: REFUSE -- an ABSENT or INVALID
//       tokensCap is REFUSED BEFORE the provider (the inference NEVER runs).
// ============================================================================

test("D-RG01-R3-D: the agent review REFUSES an ASSUMED context-window provenance (ONLY configured/provider limits are accepted) -- ZERO review requests", async () => {
  const dir = tmpDir("rg01r3-d");
  let releaseMinion!: () => void;
  const minionGate = new Promise<void>((res) => { releaseMinion = res; });
  const fake = await routingProviderHttp({
    minionResponse: "rg01r3-d-minion-done",
    minionGate: () => minionGate,
    script: [{ content: "DECISION: REVIEW | must never run" }],
  });
  const rig = await bootGoverned(dir, PORT_RG1R3D, fake, {});
  const gw = rig.gw;
  const mid = { value: "" };
  const adm = { value: "" };
  await openGatedMission(gw, fake, PORT_RG1R3D, "rg01r3-d mission task", "rg01r3-d-key", mid, adm);
  // The operator REMOVES the configured context window AFTER the launch (the
  // mission is OPEN + IN-FLIGHT). The review's deployment resolution now has
  // NEITHER a configured NOR a provider limit => the provenance is ASSUMED
  // (the model-family fallback). The OI launch gate would have refused this
  // window at launch time -- the review seam must refuse it TOO (a review of
  // a mission launched under an older configuration must NEVER fall back to
  // an assumed window).
  const sBefore = gw.settings.get();
  const sMutated = { ...sBefore, providers: sBefore.providers.map((p) => (p.id === "d08rprov" ? { ...p, extra: {} } : p)) };
  gw.settings.save(sMutated);
  const reqsBefore = fake.requests.filter(isReviewReq).length;
  const rD = await rpc(PORT_RG1R3D, "ordis.review", { missionId: mid.value, reviewer: "agent" });
  const rvD = rD.result as { ok?: boolean; reason?: string } | undefined;
  assert.ok(rvD && rvD.ok === false, "the agent review is REFUSED: the deployment window provenance is ASSUMED (NOT configured/provider): " + JSON.stringify(rvD ?? rD.error ?? {}));
  assert.match(String(rvD?.reason ?? ""), /assumed|provenance/i, "the refusal NAMES the assumed provenance");
  assert.equal(fake.requests.filter(isReviewReq).length, reqsBefore, "ZERO review provider requests (the provenance refusal precedes the provider HTTP)");
  releaseMinion();
  const settled = await awaitAdmissionState(gw, adm.value, (s) => s === "RESOLVED" || s === "UNRESOLVED", 30000, "the mission settles");
  assert.ok(settled === "RESOLVED" || settled === "UNRESOLVED", "the mission settles after the gate release: " + String(settled));
  await rig.gw.stop();
  fake.close();
});

test("D-RG01-R3-E: the review coverage exemption requires a VERIFIED persisted aggregate reservation -- the configured envelope claim ALONE does NOT skip the per-inference token reservation", async () => {
  const dir = tmpDir("rg01r3-e");
  let releaseMinion!: () => void;
  const minionGate = new Promise<void>((res) => { releaseMinion = res; });
  const fake = await routingProviderHttp({
    minionResponse: "rg01r3-e-minion-done",
    minionGate: () => minionGate,
    script: [{ content: "DECISION: REVIEW | rg01r3-e review accepted" }],
  });
  const rig = await bootGoverned(dir, PORT_RG1R3E, fake, {});
  const gw = rig.gw;
  const mid = { value: "" };
  const adm = { value: "" };
  const obj = await openGatedMission(gw, fake, PORT_RG1R3E, "rg01r3-e mission task", "rg01r3-e-key", mid, adm);
  // The mission's ONLY aggregate reservation is the LAUNCH one (the mission
  // dimension, NO token dimension: the envelope carries NO tokensReserved).
  // The CONFIG claim (aggregateTokensCovered: true -- the value gateway.ts
  // computes from the envelope config when tokensReserved IS present) is NOT
  // a persisted reservation: the seam MUST verify the mission-correlated
  // aggregate reservation and, when it is MISSING, reserve the tokens BEFORE
  // the inference (per inference).
  const idsBefore = new Set(gw.presence.bounds.snapshot().reservations.map((r: { reservationId: string }) => r.reservationId));
  let ran = false;
  await gw.ordis!.runGovernedReviewInference(
    { missionId: mid.value, objectiveId: obj, aggregateTokensCovered: true },
    { turn: 1, label: "rg01r3-e", tokensCap: 32768 },
    async () => { ran = true; return "rg01r3-e-ran"; },
  );
  assert.equal(ran, true, "the review inference RAN (it is FUNDED -- the reservation precedes it)");
  const newResv = gw.presence.bounds.snapshot().reservations.filter((r: { reservationId: string; missionId?: string }) => !idsBefore.has(r.reservationId) && r.missionId === mid.value);
  assert.equal(newResv.length, 1, "the review seam made EXACTLY ONE new mission token reservation (the config-only claim did NOT skip it)");
  const dim = gw.presence.bounds.effectiveUpperBound(String((newResv[0] as { reservationId: string }).reservationId));
  assert.ok(dim && dim.tokensInput === 32768, "the new reservation binds the per-inference token cap (tokensInput=32768): " + JSON.stringify(dim ?? null));
  releaseMinion();
  const settled = await awaitAdmissionState(gw, adm.value, (s) => s === "RESOLVED" || s === "UNRESOLVED", 30000, "the mission settles");
  assert.ok(settled === "RESOLVED" || settled === "UNRESOLVED", "the mission settles after the gate release: " + String(settled));
  await rig.gw.stop();
  fake.close();
});

test("D-RG01-R3-F: the review seam REFUSES an ABSENT or INVALID tokensCap (missing operational token bound) -- the inference NEVER runs", async () => {
  const dir = tmpDir("rg01r3-f");
  const fake = await routingProviderHttp({ minionResponse: "rg01r3-f-never" });
  const rig = await bootGoverned(dir, PORT_RG1R3F, fake, {});
  const gw = rig.gw;
  let ran = false;
  const run = async () => { ran = true; return "rg01r3-f-never-runs"; };
  // ABSENT cap:
  assert.throws(
    () => gw.ordis!.runGovernedReviewInference({ missionId: "rg01r3-f-mission", objectiveId: "rg01r3-f-objective" }, { turn: 1, label: "rg01r3-f-absent" }, run),
    /ABSENT or NOT determinable/,
  );
  assert.equal(ran, false, "the ABSENT-cap review inference NEVER ran");
  // INVALID cap (zero):
  assert.throws(
    () => gw.ordis!.runGovernedReviewInference({ missionId: "rg01r3-f-mission", objectiveId: "rg01r3-f-objective" }, { turn: 1, label: "rg01r3-f-zero", tokensCap: 0 }, run),
    /ABSENT or NOT determinable/,
  );
  // INVALID cap (NaN):
  assert.throws(
    () => gw.ordis!.runGovernedReviewInference({ missionId: "rg01r3-f-mission", objectiveId: "rg01r3-f-objective" }, { turn: 1, label: "rg01r3-f-nan", tokensCap: Number.NaN }, run),
    /ABSENT or NOT determinable/,
  );
  assert.equal(ran, false, "NO review inference ran on an absent or invalid bound");
  assert.equal(fake.requests.length, 0, "ZERO provider requests (the bound refusal precedes any inference)");
  await rig.gw.stop();
  fake.close();
});

