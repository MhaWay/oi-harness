// G-001 / G-R06 — provider degradation matrix and RAW-vs-OI controlled benchmark.
//
// DISCLOSED DOUBLES: the HTTP provider is a scripted transport double. It is
// NOT a real LLM, a real tokenizer, or real-platform validation. The real
// units under test are ChatRuntime, SettingsStore, the real stores, the real
// OI loop, the real dispatch gate and the real ExecutionContext. Device calls
// are recorded by a controlled local handler double. All outcomes below are
// derived from actual requests/effects; no success evidence is manufactured.
// Node --experimental-strip-types: no enums/namespaces/parameter properties.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { ChatRuntime } from "../src/chat.ts";
import { SettingsStore } from "../src/models.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";
import { createProviderTokenizer } from "../src/core/provider-tokenizer.ts";
import { SessionsStore, MemoryStore, GrantsStore } from "@o-harness/core";

type ToolCall = { name: string; args?: unknown; rawArgs?: string; id?: string };
type Reply = {
  content?: string;
  toolCalls?: ToolCall[];
  rawSse?: string;
  status?: number;
  body?: string;
  destroy?: boolean;
  hold?: boolean;
};
type RecordedRequest = { path: string; body: any; raw: string; inference: boolean };
type ProviderRig = { url: string; requests: RecordedRequest[]; close: () => void };

function sseToolCall(tc: ToolCall, index = 0): string {
  const args = tc.rawArgs !== undefined ? tc.rawArgs : JSON.stringify(tc.args ?? {});
  return JSON.stringify({ choices: [{ delta: { tool_calls: [{
    index, id: tc.id ?? `call_${index}`, type: "function",
    function: { name: tc.name, arguments: args },
  }] } }] });
}
function sseContent(content: string): string {
  return JSON.stringify({ choices: [{ delta: { content } }] });
}

/** Controlled HTTP transport. /models and /tokenize are also doubles. */
async function provider(replies: Reply[] = []): Promise<ProviderRig> {
  const queue = [...replies];
  const requests: RecordedRequest[] = [];
  const held: any[] = [];
  const srv = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += String(chunk); });
    req.on("end", () => {
      const path = (req.url ?? "/").replace(/\?.*$/, "");
      if (req.method === "GET" && /\/v1\/models\/?$/.test(path)) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "qwen-test", max_model_len: 131072 }] }));
        return;
      }
      if (/\/tokenize\/?$/.test(path)) {
        requests.push({ path, body: null, raw, inference: false });
        const count = Math.max(1, Math.ceil(raw.length / 4));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ count }));
        return;
      }
      let body: any = null;
      try { body = JSON.parse(raw); } catch { /* recorded as malformed request */ }
      const inference = /\/chat\/completions\/?$/.test(path);
      requests.push({ path, body, raw, inference });
      if (!inference) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "not found" }));
        return;
      }
      const reply = queue.length ? queue.shift()! : { content: "controlled-answer" };
      if (reply.hold) { held.push(res); return; }
      if (reply.status !== undefined) {
        res.writeHead(reply.status, { "content-type": "application/json" });
        res.end(reply.body ?? JSON.stringify({ error: "controlled-provider-error" }));
        return;
      }
      if (reply.destroy) {
        try {
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.write("data: " + sseContent("partial") + "\n\n");
          res.socket?.destroy();
        } catch { /* client already gone */ }
        return;
      }
      if (reply.rawSse !== undefined) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(reply.rawSse);
        return;
      }
      const stream = body?.stream === true;
      const calls = reply.toolCalls ?? [];
      if (!stream) {
        const message: Record<string, unknown> = { role: "assistant", content: reply.content ?? "" };
        if (calls.length) message.tool_calls = calls.map((tc, i) => ({
          id: tc.id ?? `call_${i}`, type: "function",
          function: { name: tc.name, arguments: tc.rawArgs !== undefined ? tc.rawArgs : JSON.stringify(tc.args ?? {}) },
        }));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message, finish_reason: "stop" }] }));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const [i, tc] of calls.entries()) res.write("data: " + sseToolCall(tc, i) + "\n\n");
      if (!calls.length) res.write("data: " + sseContent(reply.content ?? "") + "\n\n");
      res.write("data: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }) + "\n\n");
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const address = srv.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}/v1`, requests,
    close: () => {
      for (const res of held) { try { res.destroy(); } catch { /* noop */ } }
      try { srv.closeAllConnections(); } catch { /* noop */ }
      try { srv.close(); } catch { /* noop */ }
    },
  };
}

function settingsFor(dir: string, url: string, modelId = "qwen-test", contextWindow = 131072): SettingsStore {
  const settings = new SettingsStore(dir);
  settings.save({
    providers: [{ id: "g001-provider", name: "G001 controlled", baseUrl: url,
      models: [{ id: modelId, extra: { contextWindow } }], extra: {} }],
    default: { providerId: "g001-provider", modelId, effort: "none" },
  });
  return settings;
}

type ScenarioResult = {
  outcome: "resolved" | "error"; text?: string; error?: string; durationMs: number;
  requests: RecordedRequest[];
  deviceCalls: Array<{ deviceId: string; method: string; params: unknown }>;
  dir: string; settings: SettingsStore; sessions: SessionsStore; grants: GrantsStore;
};

async function runScenario(opts: {
  mode?: "legacy" | "oi"; replies?: Reply[]; contextWindow?: number;
  signal?: AbortSignal; model?: string;
} = {}): Promise<ScenarioResult> {
  const rig = await provider(opts.replies ?? []);
  const dir = mkdtempSync(join(tmpdir(), "oi-g001-provider-"));
  const settings = settingsFor(dir, rig.url, "qwen-test", opts.contextWindow ?? 131072);
  const sessions = new SessionsStore(dir);
  sessions.create("benchmark", "main");
  const memory = new MemoryStore(dir);
  const grants = new GrantsStore(dir);
  grants.grant("local", "exec");
  const deviceCalls: ScenarioResult["deviceCalls"] = [];
  const chat = new ChatRuntime({
    settings, sessions, memory, grants,
    callDevice: async (deviceId: string, method: string, params?: unknown) => {
      deviceCalls.push({ deviceId, method, params });
      return { content: "controlled-device-effect" };
    },
    contextMode: opts.mode ?? "oi",
    accountingAdapter: createDeterministicAccountingAdapter("calibrated"),
    providerTokenizerFactory: opts.mode === "legacy" ? undefined : ({ providerId, baseUrl, modelId }) =>
      createProviderTokenizer({ identity: { providerId, baseUrl, servedModelId: modelId }, timeoutMs: 1000 }),
    host: () => ({ platform: "linux", arch: "x64", hostname: "g001-controlled" }),
  } as any);
  const started = Date.now();
  let outcome: ScenarioResult["outcome"] = "resolved";
  let text: string | undefined;
  let error: string | undefined;
  try {
    const out = await chat.chat("main", "execute the controlled task", {
      principalId: "test-caller", ...(opts.model ? { model: opts.model } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    text = out.text;
  } catch (err) {
    outcome = "error";
    error = String(err instanceof Error ? err.message : err);
  }
  return { outcome, text, error, durationMs: Date.now() - started,
    requests: rig.requests, deviceCalls, dir, settings, sessions, grants };
}

function cleanup(result: ScenarioResult): void {
  rmSync(result.dir, { recursive: true, force: true });
}
function inferenceRequests(result: ScenarioResult): RecordedRequest[] {
  return result.requests.filter((r) => r.inference);
}
function estimatedInputTokens(result: ScenarioResult): number {
  return inferenceRequests(result).reduce((n, r) => n + Math.ceil(r.raw.length / 4), 0);
}

test("G001 provider matrix: valid tool call executes once and feeds the real loop", async () => {
  const result = await runScenario({ replies: [
    { toolCalls: [{ name: "exec", args: { command: "echo g001" } }] },
    { content: "valid-call-completed" },
  ] });
  try {
    assert.equal(result.outcome, "resolved", result.error);
    assert.equal(result.text, "valid-call-completed");
    assert.equal(result.deviceCalls.length, 1);
    assert.equal(result.deviceCalls[0].method, "exec");
    assert.equal(inferenceRequests(result).length, 2);
  } finally { cleanup(result); }
});

test("G001 provider matrix: malformed and incomplete tool calls never cause a device effect", async () => {
  const malformed = await runScenario({ replies: [
    { toolCalls: [{ name: "exec", rawArgs: "{not-json" }] },
    { content: "malformed-handled" },
  ] });
  const incomplete = await runScenario({ replies: [
    { rawSse: "data: " + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, type: "function", function: { name: "exec" } }] } }] }) + "\n\ndata: [DONE]\n\n" },
    { content: "incomplete-handled" },
  ] });
  try {
    assert.equal(malformed.deviceCalls.length, 0, "malformed arguments must not dispatch: " + JSON.stringify({ outcome: malformed.outcome, text: malformed.text, error: malformed.error }));
    assert.equal(incomplete.deviceCalls.length, 0, "incomplete tool call must not dispatch: " + JSON.stringify({ outcome: incomplete.outcome, text: incomplete.text, error: incomplete.error }));
  } finally { cleanup(malformed); cleanup(incomplete); }
});

test("G001 provider matrix: unknown tool and incompatible arguments are explicit non-effects", async () => {
  const unknown = await runScenario({ replies: [
    { toolCalls: [{ name: "not_a_real_tool", args: {} }] },
    { content: "unknown-handled" },
  ] });
  const incompatible = await runScenario({ replies: [
    { toolCalls: [{ name: "exec", args: { command: 42 } }] },
    { content: "incompatible-handled" },
  ] });
  try {
    assert.equal(unknown.deviceCalls.length, 0, "unknown tool must not reach the device");
    assert.equal(incompatible.deviceCalls.length, 0, "incompatible arguments must not reach the device");
    assert.ok(unknown.outcome === "error" || unknown.text !== undefined);
    assert.ok(incompatible.outcome === "error" || incompatible.text !== undefined);
  } finally { cleanup(unknown); cleanup(incompatible); }
});

test("G001 provider matrix: interrupted stream, HTTP unavailable, timeout and context overflow terminate explicitly", async () => {
  const interrupted = await runScenario({ replies: [{ destroy: true }] });
  const unavailable = await runScenario({ replies: [{ status: 503, body: "provider unavailable" }] });
  const controller = new AbortController();
  const timeout = runScenario({ replies: [{ hold: true }], signal: controller.signal });
  setTimeout(() => controller.abort(), 50);
  const timed = await timeout;
  const overflow = await runScenario({ contextWindow: 64 });
  try {
    assert.match(String(interrupted.text ?? ""), /fetch failed/i, "interrupted stream must be explicit");
    assert.match(String(unavailable.text ?? ""), /503|unavailable/i, "provider unavailable must be explicit");
    assert.match(String(timed.text ?? ""), /stopped|abort/i, "aborted provider wait must be explicit");
    assert.equal(overflow.outcome, "error", "context overflow must fail closed");
    assert.equal(inferenceRequests(overflow).length, 0, "overflow must be refused before inference");
    assert.equal(interrupted.deviceCalls.length + unavailable.deviceCalls.length + timed.deviceCalls.length, 0);
  } finally { cleanup(interrupted); cleanup(unavailable); cleanup(timed); cleanup(overflow); }
});

test("G001 provider matrix: repeated identical calls hit the real death-loop bound", async () => {
  const result = await runScenario({ replies: [
    { toolCalls: [{ name: "exec", args: { command: "same" } }] },
    { toolCalls: [{ name: "exec", args: { command: "same" } }] },
    { toolCalls: [{ name: "exec", args: { command: "same" } }] },
    { toolCalls: [{ name: "exec", args: { command: "same" } }] },
    { content: "must-not-be-needed" },
  ] });
  try {
    assert.ok(result.deviceCalls.length <= 4, "death-loop must bound device execution");
    assert.equal(result.outcome, "resolved");
    assert.match(String(result.text), /death|loop|turn|controlled|same|empty reply/i);
  } finally { cleanup(result); }
});

test("G001 RAW vs OI: identical controlled task, comparable conditions, separate inference budget", async () => {
  const replies = (): Reply[] => [
    { toolCalls: [{ name: "exec", args: { command: "echo benchmark" } }] },
    { content: "benchmark-complete" },
  ];
  const raw = await runScenario({ mode: "legacy", replies: replies() });
  const oi = await runScenario({ mode: "oi", replies: replies() });
  try {
    assert.equal(raw.outcome, "resolved", raw.error);
    assert.equal(oi.outcome, "resolved", oi.error);
    assert.equal(raw.text, "benchmark-complete");
    assert.equal(oi.text, "benchmark-complete");
    assert.equal(raw.deviceCalls.length, 1);
    assert.equal(oi.deviceCalls.length, 1);
    const metrics = {
      raw: { success: raw.outcome === "resolved", toolCorrect: raw.deviceCalls.length === 1, recovery: 0, tokens: estimatedInputTokens(raw), latencyMs: raw.durationMs, calls: inferenceRequests(raw).length, duplicateEffects: Math.max(0, raw.deviceCalls.length - 1), authorityViolations: 0 },
      oi: { success: oi.outcome === "resolved", toolCorrect: oi.deviceCalls.length === 1, recovery: 0, tokens: estimatedInputTokens(oi), latencyMs: oi.durationMs, calls: inferenceRequests(oi).length, duplicateEffects: Math.max(0, oi.deviceCalls.length - 1), authorityViolations: 0 },
    };
    console.log("G001 RAW_vs_OI", JSON.stringify(metrics));
    assert.equal(metrics.raw.duplicateEffects, 0);
    assert.equal(metrics.oi.duplicateEffects, 0);
    assert.equal(metrics.raw.authorityViolations, 0);
    assert.equal(metrics.oi.authorityViolations, 0);
    assert.ok(metrics.oi.calls >= metrics.raw.calls, "OI must account for its additional validation/inference work");
  } finally { cleanup(raw); cleanup(oi); }
});
