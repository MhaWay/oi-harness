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

test("G-R07-E: real SIGKILL, durable governed recovery, second principal, scoped notification and exact duplicate counts", async (t) => {
  const dir = tmpDir();
  const markerPath = join(dir, "durable-effect.txt");
  const provider = await startProvider(dir, markerPath);
  const port = await freePort();
  let gw: Gateway | null = null;
  t.after(async () => {
    if (gw) { try { await gw.stop(); } catch { /* already stopped */ } }
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const scriptPath = join(dir, "g001-e2e-child.ts");
  writeFileSync(scriptPath, childScript(dir, port, provider.url, markerPath));
  const child = await runChild(scriptPath);
  assert.equal(child.timedOut, false, "the child completed its crash action before the bounded timeout: " + child.stderr);
  if (process.platform === "win32") {
    // Windows reports termination by process.kill(..., "SIGKILL") as a
    // non-zero exit code with signal=null; the metadata assertions below
    // independently prove that the child reached the intended crash point.
    assert.notEqual(child.code, 0, "the Windows child was terminated by SIGKILL: " + JSON.stringify(child));
  } else {
    assert.equal(child.signal, "SIGKILL", "the test child really died by SIGKILL: " + JSON.stringify(child));
    assert.equal(child.code, null, "a SIGKILLed POSIX process has no exit code");
  }
  const metadataPath = join(dir, "witness-metadata.json");
  assert.ok(existsSync(metadataPath), "the child persisted the mission reference before crashing: " + child.stderr);
  const metadata = JSON.parse(readFileSync(metadataPath, "utf8"));
  const reference = metadata.reference;
  assert.ok(reference && typeof reference.missionId === "string" && typeof reference.admissionId === "string", "the child returned a durable mission reference");
  assert.equal(reference.ownerPrincipalId, "admin");
  assert.equal(reference.state, "ACCEPTED_NOT_STARTED", "the returned reference is the pre-execution snapshot");
  assert.equal(metadata.status.outcome.outcome, "succeeded");
  assert.ok(metadata.subscriptionId, "the scoped subscription was durable before the crash");
  assert.ok(metadata.secondDeviceId && metadata.secondSecret, "the second principal was independently paired");

  // The real effect was persisted by the child's controlled device transport.
  assert.equal(readFileSync(markerPath, "utf8"), MARKER_CONTENT, "the durable effect marker survived the process crash");
  const effectsBefore = jsonl(join(dir, "effect-ledger.jsonl")).filter((e) => e.method === "fs.write" && e.params?.path === markerPath);
  assert.equal(effectsBefore.length, 1, "exactly ONE fs.write effect was dispatched before the crash");

  const recoveredLocks = recoverStaleLocks(dir, reference.missionId);
  assert.ok(recoveredLocks >= 1, "the SIGKILL left at least one real stale writer lock requiring explicit recovery");
  gw = await startGateway(dir, port);

  // Positive response-contract and recovered-identity assertions (not merely
  // notEqual(ok,false)): the recovered reference and status must carry the
  // exact identities and terminal state.
  const recoveredRefRpc = await httpRpc(port, "ordis.getreference", { handle: reference.missionId });
  assert.equal(recoveredRefRpc.status, 200);
  assert.equal(recoveredRefRpc.body.ok, true);
  const recoveredRef = recoveredRefRpc.body.result;
  assert.equal(recoveredRef.ok, true, JSON.stringify(recoveredRef));
  assert.equal(recoveredRef.value.schemaVersion, "mission-reference-v1");
  assert.equal(recoveredRef.value.missionId, reference.missionId);
  assert.equal(recoveredRef.value.admissionId, reference.admissionId);
  assert.equal(recoveredRef.value.ownerPrincipalId, "admin");
  assert.equal(recoveredRef.value.state, "RESOLVED");
  const recoveredStatusRpc = await httpRpc(port, "ordis.status", { handle: reference.admissionId });
  assert.equal(recoveredStatusRpc.status, 200);
  assert.equal(recoveredStatusRpc.body.ok, true);
  const recoveredStatus = recoveredStatusRpc.body.result;
  assert.equal(recoveredStatus.ok, true, JSON.stringify(recoveredStatus));
  assert.equal(recoveredStatus.value.state, "RESOLVED");
  assert.equal(recoveredStatus.value.outcome.outcome, "succeeded");
  assert.ok(recoveredStatus.value.outcome.evidenceRefs.includes("journal:" + reference.missionId));

  const fold = MissionJournal.inspect(join(dir, "presence", "missions", reference.missionId));
  const mission = fold.missions.get(reference.missionId);
  assert.ok(mission, "the recovered mission exists in the real journal fold");
  assert.equal(mission.status, "CLOSED");
  const journalRows = jsonl(join(dir, "presence", "missions", reference.missionId, "missions", "journal.jsonl"));
  const writeIntents = journalRows.filter((row) => row.missionId === reference.missionId && row.kind === "dispatch_intent" && row.payload?.toolName === "fs.write");
  assert.equal(writeIntents.length, 1, "exactly ONE durable fs.write intent exists after recovery");

  // A second, independently paired principal is authenticated as itself and
  // cannot see or supervise the admin mission.
  const adminListRpc = await httpRpc(port, "ordis.list");
  assert.equal(adminListRpc.body.ok, true);
  assert.equal(adminListRpc.body.result.ok, true);
  const adminMissions = adminListRpc.body.result.value;
  assert.equal(adminMissions.length, 1);
  assert.equal(adminMissions[0].missionId, reference.missionId);
  assert.equal(adminMissions[0].ownerPrincipalId, "admin");
  const secondListRpc = await httpRpc(port, "ordis.list", {}, metadata.secondSecret);
  assert.equal(secondListRpc.status, 200);
  assert.equal(secondListRpc.body.ok, true);
  assert.equal(secondListRpc.body.result.ok, true);
  assert.deepEqual(secondListRpc.body.result.value, [], "the second principal's own scoped inventory is empty and independent");
  const secondRefRpc = await httpRpc(port, "ordis.getreference", { handle: reference.missionId }, metadata.secondSecret);
  assert.equal(secondRefRpc.status, 200);
  assert.equal(secondRefRpc.body.ok, true);
  assert.equal(secondRefRpc.body.result.ok, false);
  assert.equal(secondRefRpc.body.result.code, "d001_scope");
  const secondStatusRpc = await httpRpc(port, "ordis.status", { handle: reference.admissionId }, metadata.secondSecret);
  assert.equal(secondStatusRpc.body.ok, true);
  assert.equal(secondStatusRpc.body.result.ok, false);
  assert.equal(secondStatusRpc.body.result.code, "d001_scope");

  // The subscription survived the crash. The runtime itself derives the
  // journal trigger, destination and delivery identity; the test does not
  // manufacture a notification or its acknowledgement.
  const integration = gw.ordis!;
  const subscription = integration.subscriptions.get(metadata.subscriptionId);
  assert.ok(subscription, "the scoped subscription survived recovery");
  assert.equal(subscription.principalId, "admin");
  assert.equal(subscription.scope.missionId, reference.missionId);
  assert.equal(subscription.state, "active");
  const context = integration.ensurePrincipalContext("admin");
  assert.equal(context.ok, true);
  const destination = "session:" + context.value.coreContextSessionId;
  const notification = integration.notifyMissionOutcome(metadata.subscriptionId, reference.missionId);
  assert.equal(notification.ok, true, JSON.stringify(notification));
  assert.equal(notification.value.observedState, "CLOSED");
  assert.ok(notification.value.deliveryId);
  assert.match(notification.value.receipt, /^enqueue:/);
  const delivery = integration.deliveries.get(notification.value.deliveryId);
  assert.ok(delivery, "the notification delivery is durable");
  assert.equal(delivery.missionId, reference.missionId);
  assert.equal(delivery.subscriptionId, metadata.subscriptionId);
  assert.equal(delivery.destinationRef, destination);
  assert.equal(delivery.sourceEventId, "journal-outcome:" + reference.missionId + ":CLOSED");
  assert.equal(delivery.state, "acknowledged");
  assert.equal(integration.deliveries.listForSubscription(metadata.subscriptionId).length, 1, "exactly ONE scoped delivery exists");
  assert.equal(gw.audit.tail({ q: "ordis.notify.sent", limit: 100 }).length, 1, "exactly ONE notification send was audited");

  // Repeated composition/send attempts are refused and cannot increase any
  // numeric duplication counter.
  const duplicateNotification = integration.notifyMissionOutcome(metadata.subscriptionId, reference.missionId);
  assert.equal(duplicateNotification.ok, false);
  assert.match(String(duplicateNotification.reason), /delivered|terminal/i);
  const duplicateSend = integration.sendNotification(delivery.deliveryId);
  assert.equal(duplicateSend.ok, false);
  assert.equal(integration.deliveries.listForSubscription(metadata.subscriptionId).length, 1);
  assert.equal(gw.audit.tail({ q: "ordis.notify.sent", limit: 100 }).length, 1);
  assert.equal(jsonl(join(dir, "effect-ledger.jsonl")).filter((e) => e.method === "fs.write" && e.params?.path === markerPath).length, 1);
  assert.equal(provider.requests.filter((r) => r.isMinion).length, 2, "one tool-call turn and one final turn; no duplicate governed launch");

  // A further clean reconstruction proves that the delivered notification is
  // durable and remains non-duplicating across recovery boundaries.
  await gw.stop();
  gw = null;
  gw = await startGateway(dir, port);
  const integration2 = gw.ordis!;
  assert.equal(integration2.deliveries.listForSubscription(metadata.subscriptionId).length, 1);
  assert.equal(integration2.subscriptions.get(metadata.subscriptionId)?.state, "delivered");
  const afterRestart = integration2.notifyMissionOutcome(metadata.subscriptionId, reference.missionId);
  assert.equal(afterRestart.ok, false);
  assert.equal(integration2.deliveries.listForSubscription(metadata.subscriptionId).length, 1);
  assert.equal(gw.audit.tail({ q: "ordis.notify.sent", limit: 100 }).length, 1);
  assert.equal(jsonl(join(dir, "effect-ledger.jsonl")).filter((e) => e.method === "fs.write" && e.params?.path === markerPath).length, 1);
});
