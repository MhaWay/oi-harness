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
// D-FCL-02 WITNESS: PRINCIPAL-SCOPED COGNITIVE CONTEXT
// ============================================================================
// The runtime RESOLVES the governed conversational context through the
// host-derived binding (NEVER the caller-supplied sessionId); governed turns
// acquire memory ONLY within the principal's OWN scope; the legacy surface
// stays bit-identical and governed sessions are NEVER reopened to legacy
// callers. Units under test are REAL (Gateway, ChatRuntime OI loop,
// OrdisIntegration, the sessions/memory/pairing stores, the real provider
// HTTP transport double); NO cognitive decision is constructed by the test.

const PORT_G = 19648; // the governed rig
const PORT_L = 19649; // the legacy rig (opt-OFF -- bit-identical baseline)

test("D-FCL-02: principal-scoped cognitive context -- A and B share ONE ChatRuntime and ONE Ordis identity with SEPARATE contexts, memory and missions", async () => {
  const dir = tmpDir("fcl02");
  const fake = await routingProviderHttp({ minionResponse: "fcl02-minion-done" });
  const rig = await bootGoverned(dir, PORT_G, fake);
  const gw = rig.gw;
  assert.ok(gw.ordis, "the D-001 assembly is present (opt-ON)");

  // ---- seed the three memory scopes (DATA for the acquisition; never decisions)
  gw.memory.add({ text: "FCL02-A-FACTOR alpha private fact: the alpha project uses vault K7.", subject: "principal:admin" });
  const code = gw.pairing.createCode({ kind: "mobile", scopes: ["read", "write"] });
  const paired = gw.pairing.redeem(code.code, "fcl02-b");
  const bId = paired.device.id;
  gw.memory.add({ text: "FCL02-B-FACTOR bravo private fact: the bravo project uses vault Z9.", subject: "principal:" + bId });
  gw.memory.add({ text: "FCL02-LEGACY-FACTOR shared legacy fact: the gateway serves everyone.", subject: "user" });

  // ---- the runtime-resolved contexts (host-derived bindings) -------------
  const bindA = gw.ordis!.ensurePrincipalContext("admin");
  assert.ok(bindA.ok, "principal A binds: " + JSON.stringify(bindA));
  const ccsA = bindA.ok ? bindA.value.coreContextSessionId : "";
  const bindB = gw.ordis!.ensurePrincipalContext(bId);
  assert.ok(bindB.ok, "principal B binds");
  const ccsB = bindB.ok ? bindB.value.coreContextSessionId : "";
  assert.ok(ccsA.length > 0 && ccsB.length > 0 && ccsA !== ccsB, "A and B resolve to SEPARATE core contexts: " + ccsA + " vs " + ccsB);
  assert.ok(gw.sessions.get(ccsA) && gw.sessions.get(ccsB), "both core-context sessions are REAL");

  // ---- NA-1: A's governed turn rides A's OWN context + scoped memory ----
  fake.requests.length = 0;
  const rA = await rpc(PORT_G, "chat.send", { governed: true, sessionId: "main", message: "recall the private fact FCL02-A-FACTOR about alpha" });
  assert.equal(rA.httpOk, true, "A's governed chat.send is accepted: " + JSON.stringify(rA.error ?? ""));
  const wireA = fake.requests.filter((r) => !r.isMinion).map((r) => r.body).join("\n");
  assert.ok(wireA.includes("FCL02-A-FACTOR"), "A's governed turn ACQUIRES A's scoped memory into the model context");
  assert.ok(!wireA.includes("FCL02-B-FACTOR"), "A's governed turn NEVER acquires B's memory (scoped acquisition)");
  const entA = JSON.stringify(gw.sessions.get(ccsA)?.entries ?? []);
  assert.ok(entA.includes("FCL02-A-FACTOR"), "the conversation history lands in A's OWN core context (runtime-resolved)");
  const entMain = JSON.stringify(gw.sessions.get("main")?.entries ?? []);
  assert.ok(!entMain.includes("FCL02-A-FACTOR"), "the caller-supplied sessionId 'main' is NEVER used for a governed turn");

  // ---- NA-2: B's governed turn rides B's OWN context (shared runtime) ----
  fake.requests.length = 0;
  const rB = await rpc(PORT_G, "chat.send", { governed: true, sessionId: "main", message: "recall the private fact FCL02-B-FACTOR about bravo" }, paired.secret);
  assert.equal(rB.httpOk, true, "B's governed chat.send is accepted (paired-device principal): " + JSON.stringify(rB.error ?? ""));
  const wireB = fake.requests.filter((r) => !r.isMinion).map((r) => r.body).join("\n");
  assert.ok(wireB.includes("FCL02-B-FACTOR"), "B's governed turn ACQUIRES B's scoped memory");
  assert.ok(!wireB.includes("FCL02-A-FACTOR"), "B's governed turn NEVER acquires A's memory");
  const entB = JSON.stringify(gw.sessions.get(ccsB)?.entries ?? []);
  assert.ok(entB.includes("FCL02-B-FACTOR"), "B's conversation history lands in B's OWN core context");
  // ONE Ordis identity, TWO separate cognitive contexts:
  const bindA2 = gw.ordis!.ensurePrincipalContext("admin");
  const bindB2 = gw.ordis!.ensurePrincipalContext(bId);
  assert.ok(bindA2.ok && bindB2.ok, "the SAME Ordis integration serves both principals (single identity)");
  assert.equal(bindA2.ok ? bindA2.value.coreContextSessionId : "", ccsA, "A's binding is stable (idempotent)");
  assert.equal(bindB2.ok ? bindB2.value.coreContextSessionId : "", ccsB, "B's binding is stable (idempotent)");

  // ---- NA-3: the caller's sessionId authorizes NOTHING -------------------
  const ccsBBefore = JSON.stringify(gw.sessions.get(ccsB)?.entries ?? []);
  const rCross = await rpc(PORT_G, "chat.send", { governed: true, sessionId: ccsB, message: "cross-attempt FCL02-A-FACTOR about alpha" });
  assert.equal(rCross.httpOk, true, "A's cross-attempt is accepted but RESOLVED through A's binding");
  const entACross = JSON.stringify(gw.sessions.get(ccsA)?.entries ?? []);
  assert.ok(entACross.includes("cross-attempt"), "the cross-attempt turn ran in A's OWN context (the binding wins)");
  assert.equal(JSON.stringify(gw.sessions.get(ccsB)?.entries ?? []), ccsBBefore, "B's context is UNTOUCHED by A's cross-attempt");

  // ---- NA-4: legacy surfaces stay refused; missions are principal-scoped -
  const rLegacyGov = await rpc(PORT_G, "chat.send", { sessionId: ccsA, message: "legacy reopen attempt" });
  assert.equal(rLegacyGov.httpOk, false, "the legacy surface REFUSES the governed session id (D-W04-R preserved)");
  assert.match(String(rLegacyGov.error ?? ""), /governed session/);
  const rLegacyPlain = await rpc(PORT_G, "chat.send", { sessionId: "main", message: "plain legacy turn FCL02" });
  assert.equal(rLegacyPlain.httpOk, true, "the legacy path still works for non-governed sessions");
  const dA = await rpc(PORT_G, "ordis.delegate", { task: "fcl02-mission-alpha", idempotencyKey: "fcl02-key-alpha" });
  assert.equal(dA.httpOk, true, "A's delegation is accepted: " + JSON.stringify(dA.error ?? ""));
  const refA = dA.result?.reference as { missionId?: string; admissionId?: string } | undefined;
  assert.ok(refA && refA.missionId, "the delegation reference carries A's mission");
  const settledA = await awaitAdmissionState(gw, String(refA?.admissionId ?? ""), (s) => s === "RESOLVED" || s === "UNRESOLVED", 30_000, "A's delegation settles");
  assert.equal(settledA.state, "RESOLVED", "A's delegation RESOLVES through the real journal");
  const listA = await rpc(PORT_G, "ordis.list", {});
  const listB = await rpc(PORT_G, "ordis.list", {}, paired.secret);
  assert.ok(JSON.stringify(listA.result ?? "").includes(String(refA?.missionId)), "A's scoped list shows A's mission");
  assert.ok(!JSON.stringify(listB.result ?? "").includes(String(refA?.missionId)), "B's scoped list NEVER shows A's mission (principal-scoped reads)");
  await rig.gw.stop();
  fake.close();
});

test("D-FCL-02/NA-5: the LEGACY rig (opt-OFF) is bit-identical -- governed access REFUSED, unscoped legacy acquisition preserved", async () => {
  const dir = tmpDir("fcl02l");
  const fake = await routingProviderHttp();
  seedGatewayFiles(dir, fake.url);
  const gw = new Gateway({ port: PORT_L, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "legacy-token" }, dir);
  gw.registry.register({ id: "local", name: "fcl02-legacy-local", kind: "local", trusted: true, scopes: ["read", "write", "admin"], localHandler: () => ({ ok: true, output: "x" }) });
  gw.memory.add({ text: "FCL02-A-FACTOR alpha private fact.", subject: "principal:admin" });
  gw.memory.add({ text: "FCL02-B-FACTOR bravo private fact.", subject: "principal:some-b" });
  gw.memory.add({ text: "FCL02-LEGACY-FACTOR shared legacy fact.", subject: "user" });
  await gw.start();
  assert.equal(gw.ordis, null, "the D-001 assembly is ABSENT (opt-OFF)");
  const rGov = await rpc(PORT_L, "chat.send", { governed: true, sessionId: "main", message: "governed attempt on the legacy rig" }, "legacy-token");
  assert.equal(rGov.httpOk, false, "governed access is REFUSED when the D-001 assembly is absent");
  assert.match(String(rGov.error ?? ""), /governed access REFUSED/);
  fake.requests.length = 0;
  const rLegacy = await rpc(PORT_L, "chat.send", { sessionId: "main", message: "FCL02 legacy shared factor check" }, "legacy-token");
  assert.equal(rLegacy.httpOk, true, "the legacy chat.send works: " + JSON.stringify(rLegacy.error ?? ""));
  const wire = fake.requests.map((r) => r.body).join("\n");
  assert.ok(wire.includes("FCL02-A-FACTOR") && wire.includes("FCL02-B-FACTOR") && wire.includes("FCL02-LEGACY-FACTOR"), "the legacy turn keeps the UNSCOPED acquisition (bit-identical baseline)");
  await gw.stop();
  fake.close();
});
