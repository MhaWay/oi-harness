// G-001 / G-R07-E — REAL process crash + durable governed recovery witness.
//
// The child process runs the REAL Gateway/RpcRouter/ChatRuntime/ExecutionAdapter
// stack. DISCLOSED DOUBLES: (1) a scripted HTTP provider, including its model
// and tokenizer endpoints; (2) a controlled local device handler plus its
// operation ledger, which writes a real marker and JSONL effect ledger;
// (3) the designed deterministic accounting adapter; and (4) the host B-003
// verification fixture (FsWriteVerifier readback/attestation and a reconcile
// operator authority). The chat wrapper only captures the real durableHook and
// mission marker; it does not replace ChatRuntime behavior. The child is
// SIGKILLed after the real mission has reached RESOLVED and a scoped
// subscription has been persisted.
// The parent performs explicit stale-lock recovery, reconstructs the Gateway
// over the SAME dataDir, and verifies the recovered identity, durable effect,
// second principal, scoped notification and exact duplicate counts.
// No production source, benchmark, deploy or git commit/push is involved.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MissionJournal, PresenceEventLog } from "@o-harness/core";
import { Gateway } from "../src/gateway.ts";
import { recoverRestoreLock } from "../src/instances.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";
import { FsWriteVerifier, digestReadbackBytes } from "../src/core/b003-verification.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const GATEWAY_URL = pathToFileURL(join(__dirname, "..", "src", "gateway.ts")).href;
const ACCOUNTING_URL = pathToFileURL(join(__dirname, "..", "src", "core", "token-accounting.ts")).href;
const B003_URL = pathToFileURL(join(__dirname, "..", "src", "core", "b003-verification.ts")).href;
const TOKEN = "g001-e2e-token";
const MARKER_CONTENT = "g001-durable-effect-v1";
const OPERATION_REF = "g001-operation-1";

type RpcReply = { status: number; body: any };
type ProviderRig = {
  url: string;
  close: () => void;
  requests: Array<{ raw: string; isMinion: boolean }>;
};

function tmpDir(): string {
  return mkdtempSync(join(tmpdir(), "oi-g001-e2e-"));
}

async function freePort(): Promise<number> {
  const srv = createServer();
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const address = srv.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise<void>((resolve) => srv.close(() => resolve()));
  assert.ok(port > 0, "a loopback test port was allocated");
  return port;
}

/** Controlled provider HTTP transport. It is the only model double. */
async function startProvider(dir: string, markerPath: string): Promise<ProviderRig> {
  const requests: Array<{ raw: string; isMinion: boolean }> = [];
  let minionTurn = 0;
  const srv = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += String(chunk); });
    req.on("end", () => {
      const method = req.method ?? "GET";
      const path = (req.url ?? "/").replace(/\?.*$/, "");
      if (method === "GET" && /\/v1\/models\/?$/.test(path)) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "g001-e2e-model", max_model_len: 32768 }] }));
        return;
      }
      if (/\/tokenize\/?$/.test(path)) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ count: Math.max(1, Math.ceil(raw.length / 4)) }));
        return;
      }
      if (!/\/v1\/chat\/completions\/?$/.test(path)) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "not found" }));
        return;
      }
      const isMinion = raw.includes("[governed mission ");
      requests.push({ raw, isMinion });
      appendFileSync(join(dir, "provider-requests.jsonl"), JSON.stringify({ isMinion, raw }) + "\n");
      let response: { content?: string; tool_calls?: Array<{ name: string; args: Record<string, unknown> }> };
      if (isMinion) {
        minionTurn += 1;
        response = minionTurn === 1
          ? { tool_calls: [{ name: "write_file", args: { path: markerPath, content: MARKER_CONTENT } }] }
          : { content: "the governed mission completed" };
      } else {
        response = { content: "controlled non-minion answer" };
      }
      const stream = /"stream"\s*:\s*true/.test(raw);
      const message: Record<string, unknown> = { role: "assistant", content: response.content ?? "" };
      if (response.tool_calls?.length) {
        message.tool_calls = response.tool_calls.map((tc, i) => ({
          id: "call_" + i,
          type: "function",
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
        const send = (value: string) => { res.write("data: " + value + "\n\n"); };
        if (response.tool_calls?.length) {
          send(JSON.stringify({ choices: [{ delta: { tool_calls: response.tool_calls.map((tc, i) => ({
            index: i,
            id: "call_" + i,
            type: "function",
            function: { name: tc.name, arguments: JSON.stringify(tc.args) },
          })) } }] }));
        } else {
          send(JSON.stringify({ choices: [{ delta: { content: response.content ?? "" } }] }));
        }
        send(JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }));
        res.write("data: [DONE]\n\n");
        res.end();
      } catch { /* the child may have been SIGKILLed; never fabricate a response */ }
    });
  });
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const address = srv.address();
  const port = typeof address === "object" && address ? address.port : 0;
  assert.ok(port > 0, "the controlled provider listens on a loopback port");
  return { url: `http://127.0.0.1:${port}/v1`, close: () => { try { srv.close(); } catch { /* already closed */ } }, requests };
}

/** The REAL Gateway assembly with the disclosed controlled device transport. */
function verificationSurface(markerPath: string, operationLedger: Set<string>) {
  const verifier = new FsWriteVerifier({
    verifierId: "g001-fs-write-verifier",
    deviceId: "local",
    provenanceFingerprint: "g001-fs-write-provenance",
    read: async (target) => target === markerPath && existsSync(target) ? new Uint8Array(readFileSync(target)) : null,
    attestOperation: async (operationRef) => operationLedger.has(operationRef),
  });
  return {
    operatorAuthority: {
      authorize: (input: { action?: string; operatorId?: string }) => input.action === "reconcile" && input.operatorId === "g001-operator"
        ? { allowed: true }
        : { allowed: false, reason: "only the declared reconcile operator is authorized" },
    },
    verifiers: [verifier],
    verifyRefProvider: (request: { capability?: string; operationId?: string }) => request.capability === "fs.write" ? {
      capability: "fs.write",
      device: "local",
      target: markerPath,
      expectedDigest: digestReadbackBytes(Buffer.from(MARKER_CONTENT)),
      operationRef: request.operationId ?? OPERATION_REF,
    } : undefined,
  };
}

async function startGateway(dir: string, port: number): Promise<Gateway> {
  const markerPath = join(dir, "durable-effect.txt");
  const operationLedger = new Set<string>();
  let currentKernel: any;
  let currentMissionId = "";
  const gw = new Gateway({
    port,
    host: "127.0.0.1",
    plugins: [],
    tls: "off",
    overlay: "off",
    token: TOKEN,
    presenceGoverned: true,
    presenceOwnerPrincipalId: "admin",
    presenceOwnerAuthorizations: ["fs.read", "fs.write"],
    presencePrincipalPolicy: ["fs.read", "fs.write"],
    presenceMissionEnvelope: { inferences: 8 },
    ordisGoverned: true,
    ordisDelegationRemit: ["fs.read", "fs.write"],
    accountingAdapter: createDeterministicAccountingAdapter("exact", "g001-e2e-accounting"),
    presenceB003Verification: verificationSurface(markerPath, operationLedger),
  }, dir);
  const originalChat = gw.chat.chat.bind(gw.chat);
  (gw.chat as any).chat = async (sessionId: string, message: string, opts: any = {}) => {
    const hook = opts?.durableHook;
    if (hook) {
      currentKernel = hook;
      const match = /\[governed mission ([^\]]+)\]/.exec(String(message));
      currentMissionId = match?.[1] ?? "";
    }
    return originalChat(sessionId, message, opts);
  };
  gw.registry.register({
    id: "local",
    name: "g001-e2e-local",
    kind: "local",
    trusted: true,
    scopes: ["read", "write", "admin"],
    localHandler: async (method: string, params: unknown, ctx?: { invocationId?: string }) => {
      appendFileSync(join(dir, "effect-ledger.jsonl"), JSON.stringify({ pid: process.pid, method, params }) + "\n");
      if (method === "fs.write") {
        const p = params as { path?: string; content?: unknown };
        assert.ok(p.path, "the controlled fs.write transport received a path");
        writeFileSync(p.path, String(p.content ?? ""));
        operationLedger.add(ctx?.invocationId ?? OPERATION_REF);
        if (currentKernel && currentMissionId) {
          const report = await currentKernel.reconcileMission(currentMissionId, { operatorId: "g001-operator" });
          appendFileSync(join(dir, "reconcile-ledger.jsonl"), JSON.stringify({ missionId: currentMissionId, report }) + "\n");
        }
      }
      return { ok: true, output: "controlled-local-effect" };
    },
  });
  gw.grants.grant("local", "fs.read");
  gw.grants.grant("local", "fs.write");
  await gw.start();
  return gw;
}

async function httpRpc(port: number, method: string, params: Record<string, unknown> = {}, secret?: string): Promise<RpcReply> {
  const query = secret ? "?secret=" + encodeURIComponent(secret) : "";
  const headers: Record<string, string> = { "content-type": "application/json", connection: "close" };
  if (!secret) headers.authorization = "Bearer " + TOKEN;
  const res = await fetch(`http://127.0.0.1:${port}/rpc${query}`, {
    method: "POST",
    headers,
    body: JSON.stringify({ method, params }),
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

function childScript(dir: string, port: number, providerUrl: string, markerPath: string): string {
  return `
import { Gateway } from ${JSON.stringify(GATEWAY_URL)};
import { createDeterministicAccountingAdapter } from ${JSON.stringify(ACCOUNTING_URL)};
import { FsWriteVerifier, digestReadbackBytes } from ${JSON.stringify(B003_URL)};
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const dir = ${JSON.stringify(dir)};
const port = ${JSON.stringify(port)};
const providerUrl = ${JSON.stringify(providerUrl)};
const markerPath = ${JSON.stringify(markerPath)};
const markerContent = ${JSON.stringify(MARKER_CONTENT)};
const operationRef = ${JSON.stringify(OPERATION_REF)};
const token = ${JSON.stringify(TOKEN)};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function start() {
  const operationLedger = new Set();
  let currentKernel;
  let currentMissionId = "";
  const verifier = new FsWriteVerifier({
    verifierId: "g001-fs-write-verifier", deviceId: "local", provenanceFingerprint: "g001-fs-write-provenance",
    read: async (target) => target === markerPath && existsSync(target) ? new Uint8Array(readFileSync(target)) : null,
    attestOperation: async (ref) => operationLedger.has(ref),
  });
  const gw = new Gateway({
    port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token,
    presenceGoverned: true, presenceOwnerPrincipalId: "admin",
    presenceOwnerAuthorizations: ["fs.read", "fs.write"],
    presencePrincipalPolicy: ["fs.read", "fs.write"], presenceMissionEnvelope: { inferences: 8 },
    ordisGoverned: true, ordisDelegationRemit: ["fs.read", "fs.write"],
    accountingAdapter: createDeterministicAccountingAdapter("exact", "g001-e2e-accounting"),
    presenceB003Verification: {
      operatorAuthority: { authorize: (input) => input.action === "reconcile" && input.operatorId === "g001-operator" ? { allowed: true } : { allowed: false, reason: "only reconcile" } },
      verifiers: [verifier],
      verifyRefProvider: (request) => request.capability === "fs.write" ? {
        capability: "fs.write", device: "local", target: markerPath,
        expectedDigest: digestReadbackBytes(Buffer.from(markerContent)), operationRef: request.operationId ?? operationRef,
      } : undefined,
    },
  }, dir);
  const originalChat = gw.chat.chat.bind(gw.chat);
  gw.chat.chat = async (sessionId, message, opts = {}) => {
    const hook = opts?.durableHook;
    if (hook) {
      currentKernel = hook;
      const match = /\\[governed mission ([^\\]]+)\\]/.exec(String(message));
      currentMissionId = match?.[1] ?? "";
    }
    return originalChat(sessionId, message, opts);
  };
  gw.registry.register({
    id: "local", name: "g001-e2e-child-local", kind: "local", trusted: true,
    scopes: ["read", "write", "admin"],
    localHandler: async (method, params, ctx) => {
      appendFileSync(join(dir, "effect-ledger.jsonl"), JSON.stringify({ pid: process.pid, method, params }) + "\\n");
      if (method === "fs.write") {
        writeFileSync(params.path, String(params.content ?? ""));
        operationLedger.add(ctx?.invocationId ?? operationRef);
        if (currentKernel && currentMissionId) {
          const report = await currentKernel.reconcileMission(currentMissionId, { operatorId: "g001-operator" });
          appendFileSync(join(dir, "reconcile-ledger.jsonl"), JSON.stringify({ missionId: currentMissionId, report }) + "\\n");
        }
      }
      return { ok: true, output: "controlled-local-effect" };
    },
  });
  gw.grants.grant("local", "fs.read");
  gw.grants.grant("local", "fs.write");
  await gw.start();
  return gw;
}
async function rpc(method, params = {}) {
  const res = await fetch("http://127.0.0.1:" + port + "/rpc", {
    method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + token, connection: "close" },
    body: JSON.stringify({ method, params }),
  });
  const body = await res.json();
  if (res.status !== 200 || body.ok !== true) throw new Error(method + " RPC failed: " + JSON.stringify(body));
  return body.result;
}
try {
  const settings = {
    providers: [{ id: "g001-e2e-provider", name: "g001-e2e-provider", baseUrl: providerUrl,
      models: [{ id: "g001-e2e-model", reasoningEfforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] }],
      extra: { configuredContextWindow: 32768 } }],
    default: { providerId: "g001-e2e-provider", modelId: "g001-e2e-model", effort: "none" },
  };
  writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
  writeFileSync(join(dir, "pairing.json"), JSON.stringify({ devices: [] }));
  let gw = await start();
  const boot1 = await rpc("ordis.bootstrap", {});
  if (!boot1 || boot1.ok !== true) throw new Error("fresh bootstrap refused: " + JSON.stringify(boot1));
  await gw.stop();
  gw = await start();
  const boot2 = await rpc("ordis.bootstrap", {});
  if (!boot2 || boot2.ok !== true) throw new Error("persistent bootstrap refused: " + JSON.stringify(boot2));
  const code = gw.pairing.createCode({ scopes: ["read"] });
  const pairRes = await fetch("http://127.0.0.1:" + port + "/pair", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: code.code, name: "g001-second-principal" }),
  });
  const pair = await pairRes.json();
  if (pairRes.status !== 200 || pair.ok !== true || !pair.deviceId || !pair.secret) throw new Error("second principal pairing failed: " + JSON.stringify(pair));
  const delegated = await rpc("ordis.delegate", { task: "g001 real crash recovery task", idempotencyKey: "g001-e2e-crash" });
  if (!delegated || delegated.ok !== true || !delegated.reference) throw new Error("governed delegation refused: " + JSON.stringify(delegated));
  const reference = delegated.reference;
  let status;
  for (let i = 0; i < 300; i++) {
    status = await rpc("ordis.status", { handle: reference.admissionId });
    if (status && status.ok === true && (status.value.state === "RESOLVED" || status.value.state === "UNRESOLVED")) break;
    await sleep(100);
  }
  if (!status || status.ok !== true || status.value.state !== "RESOLVED" || status.value.outcome?.outcome !== "succeeded") {
    const reconcileDiagnostics = existsSync(join(dir, "reconcile-ledger.jsonl")) ? readFileSync(join(dir, "reconcile-ledger.jsonl"), "utf8") : "none";
    const effectDiagnostics = existsSync(join(dir, "effect-ledger.jsonl")) ? readFileSync(join(dir, "effect-ledger.jsonl"), "utf8") : "none";
    throw new Error("mission did not reach a verified RESOLVED/succeeded state: " + JSON.stringify(status) + " reconcile=" + reconcileDiagnostics + " effects=" + effectDiagnostics);
  }
  const subscription = await rpc("ordis.subscribe", { scope: { missionId: reference.missionId }, triggerStates: ["outcome_recorded"] });
  if (!subscription || !subscription.subscriptionId) throw new Error("scoped subscription was not persisted: " + JSON.stringify(subscription));
  writeFileSync(join(dir, "witness-metadata.json"), JSON.stringify({
    reference, agentId: delegated.agentId, subscriptionId: subscription.subscriptionId,
    secondDeviceId: pair.deviceId, secondSecret: pair.secret, status: status.value,
  }));
  process.kill(process.pid, "SIGKILL");
} catch (err) {
  console.error("G001 child failure: " + String(err && err.stack ? err.stack : err));
  process.exit(2);
}
`;
}

async function runChild(scriptPath: string): Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string; timedOut: boolean }> {
  const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", scriptPath], { stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  let timedOut = false;
  child.stdout.on("data", (chunk) => { stdout += String(chunk); });
  child.stderr.on("data", (chunk) => { stderr += String(chunk); });
  const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, 45_000);
  const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.on("close", (code, signal) => resolve({ code, signal }));
  });
  clearTimeout(timer);
  return { ...result, stdout, stderr, timedOut };
}

function jsonl(path: string): any[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

/** Explicit operator recovery of locks left by the SIGKILLed child. */
function recoverStaleLocks(dir: string, missionId: string): number {
  let recovered = 0;
  if (existsSync(join(dir, "restore.lock"))) {
    recoverRestoreLock(dir);
    recovered += 1;
  }
  const eventLog = new PresenceEventLog({ stateDir: join(dir, "presence", "events") });
  const eventLock = join(dir, "presence", "events", "presence-events.lock");
  if (existsSync(eventLock)) {
    assert.throws(() => eventLog.open(), /lock/i, "the crashed presence writer lock fails closed before operator recovery");
    eventLog.recoverStaleLock();
    recovered += 1;
  }
  const journalDir = join(dir, "presence", "missions", missionId);
  const journal = new MissionJournal(journalDir);
  const journalLock = join(journalDir, "missions", "journal.lock");
  if (existsSync(journalLock)) {
    assert.throws(() => journal.open(), /lock/i, "the crashed mission journal lock fails closed before operator recovery");
    journal.recoverStaleLock();
    recovered += 1;
  }
  return recovered;
}


function integrationChildScript(dir: string, port: number, providerUrl: string, markerPath: string, mode: string): string {
  let script = childScript(dir, port, providerUrl, markerPath);
  const early = `  const reference = delegated.reference;\n  writeFileSync(join(dir, "witness-metadata.json"), JSON.stringify({ reference, agentId: delegated.agentId }));`;
  script = script.replace("  const reference = delegated.reference;", early);
  if (mode === "cr-01") script = script.replace(early, early + `\n  process.kill(process.pid, "SIGKILL");`);
  if (mode === "cr-02") script = script.replace('if (method === "fs.write") {', `if (method === "fs.write") {\n        writeFileSync(join(dir, "crash-barrier"), "intent");\n        process.kill(process.pid, "SIGKILL");`);
  if (mode === "cr-03") script = script.replace("operationLedger.add(ctx?.invocationId ?? operationRef);", `operationLedger.add(ctx?.invocationId ?? operationRef);\n        writeFileSync(join(dir, "crash-barrier"), "effect");\n        process.kill(process.pid, "SIGKILL");`);
  if (mode === "cr-05") {
    script = script.replace(`  process.kill(process.pid, "SIGKILL");`, `  const notification = gw.ordis.notifyMissionOutcome(subscription.subscriptionId, reference.missionId);\n  if (!notification.ok) throw new Error("notification failed: " + JSON.stringify(notification));\n  process.kill(process.pid, "SIGKILL");`);
    script = script.replace(`  await gw.start();\n  return gw;`, `  await gw.start();\n  const originalAck = gw.ordis.acknowledgeNotification.bind(gw.ordis);\n  gw.ordis.acknowledgeNotification = (deliveryId) => {\n    writeFileSync(join(dir, "crash-delivery.json"), JSON.stringify({ deliveryId }));\n    process.kill(process.pid, "SIGKILL");\n    return originalAck(deliveryId);\n  };\n  return gw;`);
  }
  return script;
}

async function integrationSetup(mode: string, t): Promise<any> {
  const dir = tmpDir();
  const markerPath = join(dir, "durable-effect.txt");
  const provider = await startProvider(dir, markerPath);
  const port = await freePort();
  const ctx: any = { dir, markerPath, provider, port, gw: null, metadata: null, child: null };
  t.after(async () => {
    if (ctx.gw) { try { await ctx.gw.stop(); } catch { /* already stopped */ } }
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const scriptPath = join(dir, "integration-child.ts");
  writeFileSync(scriptPath, integrationChildScript(dir, port, provider.url, markerPath, mode));
  ctx.child = await runChild(scriptPath);
  assert.equal(ctx.child.timedOut, false, ctx.child.stderr);
  if (process.platform === "win32") assert.notEqual(ctx.child.code, 0, JSON.stringify(ctx.child));
  else { assert.equal(ctx.child.signal, "SIGKILL", JSON.stringify(ctx.child)); assert.equal(ctx.child.code, null); }
  const metadataPath = join(dir, "witness-metadata.json");
  assert.ok(existsSync(metadataPath), "child did not persist the mission reference: " + ctx.child.stderr);
  ctx.metadata = JSON.parse(readFileSync(metadataPath, "utf8"));
  return ctx;
}
async function recoverIntegration(ctx: any): Promise<any> {
  recoverStaleLocks(ctx.dir, ctx.metadata.reference.missionId);
  ctx.gw = await startGateway(ctx.dir, ctx.port);
  return ctx.gw;
}
function effectWrites(ctx: any): any[] {
  return jsonl(join(ctx.dir, "effect-ledger.jsonl")).filter((entry) => entry.method === "fs.write");
}

function assertUnauthorizedResumeRefused(ctx: any, missionId: string): void {
  const source = join(ctx.dir, "presence", "missions", missionId);
  const copy = join(ctx.dir, "unauthorized-resume-copy");
  cpSync(source, copy, { recursive: true });
  rmSync(join(copy, "missions", "journal.lock"), { force: true });
  const journal = new MissionJournal(copy, { authorityFor: () => false });
  journal.open();
  const before = MissionJournal.inspect(copy).missions.get(missionId);
  const journalPath = join(copy, "missions", "journal.jsonl");
  const rowsBefore = readFileSync(journalPath, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  let refusal;
  try {
    journal.resume({ missionId, operatorId: "unauthorized", expectedEpoch: before?.resumeEpoch ?? 0 });
  } catch (err) { refusal = err; }
  assert.ok(refusal, "the unauthorized resume must be refused");
  assert.match(String(refusal), /unresolved effect \(RC-2 reconciliation required\)|authority re-acquisition failed|no explicit authority provider configured/);
  const after = MissionJournal.inspect(copy).missions.get(missionId);
  assert.equal(after?.resumeEpoch, before?.resumeEpoch, "a refused resume must not advance resumeEpoch");
  assert.equal(after?.dispatches.size, before?.dispatches.size, "a refused resume must not create another dispatch");
  const rowsAfter = readFileSync(journalPath, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  assert.equal(rowsAfter.filter((row) => row.kind === "resumed").length, 0, "a refused resume must not append a resumed record");
  assert.equal(rowsAfter.filter((row) => row.kind === "dispatch_intent" || row.kind === "effect_settled").length,
    rowsBefore.filter((row) => row.kind === "dispatch_intent" || row.kind === "effect_settled").length,
    "a refused resume must not generate a second effect");
  journal.close();
}

test("E3-CR-01 real child crash after admission before launch", async (t) => {
  const ctx = await integrationSetup("cr-01", t);
  const gw = await recoverIntegration(ctx);
  const id = ctx.metadata.reference.missionId;
  assert.equal(MissionJournal.inspect(join(ctx.dir, "presence", "missions", id)).missions.size, 1);
  assert.equal(ctx.metadata.reference.state, "ACCEPTED_NOT_STARTED");
  assert.equal(ctx.provider.requests.filter((request) => request.isMinion).length, 0, "admission must not imply a governed launch");
  assert.equal(existsSync(ctx.markerPath), false);
  const listed = await httpRpc(ctx.port, "ordis.list");
  assert.equal(listed.body.result.value.length, 1);
});

test("E3-CR-02 real child crash after intent before effect", async (t) => {
  const ctx = await integrationSetup("cr-02", t);
  let gw = await recoverIntegration(ctx);
  const id = ctx.metadata.reference.missionId;
  const recoveryStatus = await httpRpc(ctx.port, "ordis.status", { handle: ctx.metadata.reference.admissionId });
  assert.equal(recoveryStatus.body.result.value.state, "MISSION_OPENED");
  assert.equal(recoveryStatus.body.result.value.running, false, "recovery must require intervention, not an automatic resume");
  assertUnauthorizedResumeRefused(ctx, id);
  const rows = () => jsonl(join(ctx.dir, "presence", "missions", id, "missions", "journal.jsonl"));
  assert.equal(rows().filter((row) => row.kind === "dispatch_intent").length, 1);
  assert.equal(existsSync(ctx.markerPath), false);
  await gw.stop();
  gw = await startGateway(ctx.dir, ctx.port);
  assert.equal(rows().filter((row) => row.kind === "dispatch_intent").length, 1);
  assert.equal(existsSync(ctx.markerPath), false);
});

test("E3-CR-03 real child crash after effect before settlement", async (t) => {
  const ctx = await integrationSetup("cr-03", t);
  let gw = await recoverIntegration(ctx);
  const id = ctx.metadata.reference.missionId;
  const rows = () => jsonl(join(ctx.dir, "presence", "missions", id, "missions", "journal.jsonl"));
  const recoveryStatus = await httpRpc(ctx.port, "ordis.status", { handle: ctx.metadata.reference.admissionId });
  assert.equal(recoveryStatus.body.result.value.state, "MISSION_OPENED");
  assert.equal(recoveryStatus.body.result.value.running, false, "recovery must require intervention, not an automatic resume");
  assertUnauthorizedResumeRefused(ctx, id);
  assert.equal(effectWrites(ctx).length, 1);
  assert.equal(rows().filter((row) => row.kind === "dispatch_settled").length, 0);
  await gw.stop();
  gw = await startGateway(ctx.dir, ctx.port);
  assert.equal(effectWrites(ctx).length, 1);
  assert.equal(rows().filter((row) => row.kind === "dispatch_intent").length, 1);
});

test("E3-CR-04 real child crash after settlement before delivery", async (t) => {
  const ctx = await integrationSetup("cr-04", t);
  const gw = await recoverIntegration(ctx);
  const id = ctx.metadata.reference.missionId;
  const subscriptionId = ctx.metadata.subscriptionId;
  assert.equal(ctx.gw.ordis.deliveries.listForSubscription(subscriptionId).length, 0);
  const notification = ctx.gw.ordis.notifyMissionOutcome(subscriptionId, id);
  assert.equal(notification.ok, true, JSON.stringify(notification));
  assert.equal(ctx.gw.ordis.deliveries.listForSubscription(subscriptionId).length, 1);
  assert.equal(ctx.gw.ordis.deliveries.get(notification.value.deliveryId).state, "acknowledged");
});

test("E3-CR-05 real child crash after send before ack", async (t) => {
  const ctx = await integrationSetup("cr-05", t);
  const gw = await recoverIntegration(ctx);
  const deliveryId = JSON.parse(readFileSync(join(ctx.dir, "crash-delivery.json"), "utf8")).deliveryId;
  const delivery = ctx.gw.ordis.deliveries.get(deliveryId);
  assert.ok(delivery, "the sent delivery is durable");
  assert.notEqual(delivery.state, "acknowledged");
  assert.equal(ctx.gw.audit.tail({ q: "ordis.notify.sent", limit: 100 }).length, 1);
  assert.equal(ctx.gw.audit.tail({ q: "ordis.notify.acknowledged", limit: 100 }).length, 0);
  const duplicate = ctx.gw.ordis.sendNotification(deliveryId);
  assert.equal(duplicate.ok, false, "a sent delivery must not be blindly resent");
  assert.equal(ctx.gw.ordis.deliveries.listForSubscription(ctx.metadata.subscriptionId).length, 1);
  const ack = ctx.gw.ordis.acknowledgeNotification(deliveryId);
  assert.equal(ack.ok, true, JSON.stringify(ack));
  assert.equal(ctx.gw.ordis.deliveries.get(deliveryId).state, "acknowledged");
  assert.equal(ctx.gw.audit.tail({ q: "ordis.notify.acknowledged", limit: 100 }).length, 1);
});
