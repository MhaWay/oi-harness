import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MissionJournal, SessionsStore, MemoryStore, GrantsStore } from "@o-harness/core";
import { ChatRuntime } from "../src/chat.ts";
import { DurableKernel } from "../src/core/durable-kernel.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";
import { createProviderTokenizer } from "../src/core/provider-tokenizer.ts";
import { provider, settingsFor } from "./g001-benchmark-helpers.ts";

const ROOT = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const childScript = `
import { ChatRuntime } from "./packages/gateway/src/chat.ts";
import { DurableKernel } from "./packages/gateway/src/core/durable-kernel.ts";
import { createDeterministicAccountingAdapter } from "./packages/gateway/src/core/token-accounting.ts";
import { createProviderTokenizer } from "./packages/gateway/src/core/provider-tokenizer.ts";
import { SessionsStore, MemoryStore, GrantsStore } from "@o-harness/core";
import { provider, settingsFor } from "./packages/gateway/test/g001-benchmark-helpers.ts";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
const dir = process.env.DATA_DIR;
const rig = await provider([{ content: "first-turn" }]);
const settings = settingsFor(dir, rig.url, "qwen-test", 131072, ["other-model"]);
const sessions = new SessionsStore(dir); sessions.create("benchmark", "main");
const grants = new GrantsStore(dir); grants.grant("local", "exec");
const kernel = new DurableKernel({
  stateDir: join(dir, "missions", "mission-1"), missionId: "mission-1", sessionId: "main",
  principalId: "test-caller", runId: "run-1", deadlineAt: Date.now() + 60000, contextHash: "context-1",
  budgets: () => ({ stepsConsumed: 1, toolCallsConsumed: 1, elapsedBudgetMs: 0, stagnationEpisodes: 0 }),
  developmentOnly: true, authorityFor: () => true,
  b003: { enabled: true, operatorAuthority: { authorize: () => ({ allowed: true }) },
    grantsView: { principalId: "test-caller", check: () => ({ authorized: true }) } },
});
const checkpoint = kernel.checkpointCognitive.bind(kernel);
kernel.checkpointCognitive = (input) => {
  const result = checkpoint(input);
  writeFileSync(join(dir, "first-checkpoint"), "done");
  process.kill(process.pid, "SIGKILL");
  return result;
};
const chat = new ChatRuntime({
  settings, sessions, memory: new MemoryStore(dir), grants,
  callDevice: async () => ({ content: "controlled" }), contextMode: "oi",
  accountingAdapter: createDeterministicAccountingAdapter("calibrated"),
  providerTokenizerFactory: ({ providerId, baseUrl, modelId }) => createProviderTokenizer({ identity: { providerId, baseUrl, servedModelId: modelId }, timeoutMs: 1000 }),
  host: () => ({ platform: "linux", arch: "x64", hostname: "model-switch" }),
} as any);
await chat.chat("main", "execute the controlled task", { principalId: "test-caller", model: "qwen-test", durableHook: kernel });`;

function requireWrite(path: string, content: string): void {
  writeFileSync(path, content);
}

function runChild(data: string): Promise<{ code: number | null; signal: NodeJS.Signals | null; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    const scriptPath = join(data, "model-switch-child.ts");
    const packagesUrl = pathToFileURL(join(ROOT, "packages") + "/").href;
    const coreUrl = pathToFileURL(join(ROOT, "packages", "core", "src", "index.ts")).href;
    const script = childScript.replaceAll('"./packages/', `"${packagesUrl}`).replaceAll('"@o-harness/core"', `"${coreUrl}"`);
    requireWrite(scriptPath, script);
    const proc = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", scriptPath], {
      cwd: ROOT, env: { ...process.env, DATA_DIR: data }, stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    proc.stderr.on("data", (chunk) => { stderr += String(chunk); });
    const timer = setTimeout(() => { proc.kill("SIGKILL"); reject(new Error("child timeout: " + stderr)); }, 15000);
    proc.on("error", reject);
    proc.on("close", (code, signal) => { clearTimeout(timer); resolvePromise({ code, signal, stderr }); });
  });
}

test("MS-01 open mission resumes with model B and preserves B-003 identity", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "g001-model-switch-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const child = await runChild(dir);
  if (process.platform === "win32") assert.notEqual(child.code, 0, child.stderr);
  else { assert.equal(child.signal, "SIGKILL", child.stderr); assert.equal(child.code, null); }
  assert.equal(existsSync(join(dir, "first-checkpoint")), true, child.stderr);

  const stateDir = join(dir, "missions", "mission-1");
  const journal = new MissionJournal(stateDir);
  const lock = join(stateDir, "missions", "journal.lock");
  if (existsSync(lock)) {
    assert.throws(() => journal.open(), /lock/i);
    journal.recoverStaleLock();
  }
  journal.open();
  const before = journal.state("mission-1");
  journal.close();
  assert.ok(before, "the interrupted mission is durable");
  assert.ok(before.lastCheckpoint, "the interruption left a durable checkpoint");

  const rig = await provider([{ content: "resumed-with-b" }], ["other-model"]);
  t.after(() => rig.close());
  const settings = settingsFor(dir, rig.url, "other-model", 131072, ["qwen-test"]);
  const sessions = new SessionsStore(dir);
  const grants = new GrantsStore(dir);
  grants.grant("local", "exec");
  const deviceCalls: any[] = [];
  let grantAuthorized = false;
  const kernel = new DurableKernel({
    stateDir, missionId: "mission-1", sessionId: "main", principalId: "test-caller",
    runId: "run-1", deadlineAt: before.deadlineAt, contextHash: "context-1",
    budgets: () => ({ stepsConsumed: 1, toolCallsConsumed: 1, elapsedBudgetMs: 0, stagnationEpisodes: 0 }),
    developmentOnly: true, authorityFor: () => true,
    b003: { enabled: true, operatorAuthority: { authorize: () => ({ allowed: true }) },
      grantsView: { principalId: "test-caller", check: () => ({ authorized: grantAuthorized }) } },
  } as any);
  const chat = new ChatRuntime({
    settings, sessions, memory: new MemoryStore(dir), grants,
    callDevice: async (deviceId, method, params) => { deviceCalls.push({ deviceId, method, params }); return { content: "controlled" }; },
    contextMode: "oi", accountingAdapter: createDeterministicAccountingAdapter("calibrated"),
    providerTokenizerFactory: ({ providerId, baseUrl, modelId }) => createProviderTokenizer({ identity: { providerId, baseUrl, servedModelId: modelId }, timeoutMs: 1000 }),
    host: () => ({ platform: "linux", arch: "x64", hostname: "model-switch" }),
  } as any);
  let refusal;
  try {
    refusal = await chat.chat("main", "continue controlled task", {
      principalId: "test-caller", model: "other-model", durableHook: kernel,
      b003Resume: { operatorId: "operator-1", expectedEpoch: before.resumeEpoch },
    });
  } catch (err) { refusal = { text: String(err) }; }
  assert.match(String(refusal?.text ?? refusal), /grants_revoked|resume_refused|authority|grants/i, "reduced grants must refuse the resume");
  grantAuthorized = true;

  const result = await chat.chat("main", "continue controlled task", {
    principalId: "test-caller", model: "other-model", durableHook: kernel,
    b003Resume: { operatorId: "operator-1", expectedEpoch: before.resumeEpoch },
  });
  assert.equal(result.text, "resumed-with-b", JSON.stringify(result));
  assert.equal(deviceCalls.length, 0, "the content-only continuation must not duplicate effects");
  const requests = rig.requests.filter((request) => request.inference);
  assert.equal(requests[0].body.model, "other-model");
  kernel.journal.close();
  const after = new MissionJournal(stateDir);
  after.open();
  const recovered = after.state("mission-1");
  after.close();
  assert.equal(recovered.missionId, before.missionId);
  assert.equal(recovered.principalId, before.principalId);
  assert.equal(recovered.deadlineAt, before.deadlineAt);
  assert.ok(recovered.resumeEpoch > before.resumeEpoch, "B-003 resume advanced the epoch");
  assert.ok(recovered.lastCheckpoint.budgets.elapsedBudgetMs >= before.lastCheckpoint.budgets.elapsedBudgetMs, "elapsed budget must not be refunded");
  assert.ok(recovered.lastCheckpoint.budgets.stepsConsumed >= before.lastCheckpoint.budgets.stepsConsumed, "consumed steps must not decrease");
});
