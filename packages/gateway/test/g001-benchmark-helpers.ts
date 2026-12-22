// Shared controlled provider rig for G-001 regression and benchmark suites.
// The HTTP provider and tokenizer are disclosed transport doubles; no real
// platform validation is claimed.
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
import { SettingsStore, chatOnceStream } from "../src/models.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";
import { createProviderTokenizer } from "../src/core/provider-tokenizer.ts";
import { measureResult } from "../src/core/benchmark/measurement.ts";
import { SessionsStore, MemoryStore, GrantsStore } from "@o-harness/core";

export type ToolCall = { name: string; args?: unknown; rawArgs?: string; id?: string };
export type Reply = {
  content?: string;
  toolCalls?: ToolCall[];
  rawSse?: string;
  status?: number;
  body?: string;
  destroy?: boolean;
  hold?: boolean;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
};
export type RecordedRequest = { path: string; body: any; raw: string; inference: boolean; tokenCount?: number; usage?: Reply["usage"]; latencyMs?: number; firstTokenLatencyMs?: number };
export type ProviderRig = { url: string; requests: RecordedRequest[]; close: () => void };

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
export async function provider(replies: Reply[] = [], additionalModels: string[] = []): Promise<ProviderRig> {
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
        res.end(JSON.stringify({ data: [
          { id: "qwen-test", max_model_len: 131072 },
          ...additionalModels.map((id) => ({ id, max_model_len: 131072 })),
        ] }));
        return;
      }
      if (/\/tokenize\/?$/.test(path)) {
        const count = Math.max(1, Math.ceil(raw.length / 4));
        requests.push({ path, body: null, raw, inference: false, tokenCount: count });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ count }));
        return;
      }
      let body: any = null;
      try { body = JSON.parse(raw); } catch { /* recorded as malformed request */ }
      const inference = /\/chat\/completions\/?$/.test(path);
      const requestRecord = { path, body, raw, inference };
      requests.push(requestRecord);
      if (!inference) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "not found" }));
        return;
      }
      const reply = queue.length ? queue.shift()! : { content: "controlled-answer" };
      const requestStarted = Date.now();
      if (reply.usage) requestRecord.usage = reply.usage;
      res.on("finish", () => { requestRecord.latencyMs = Date.now() - requestStarted; });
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
        res.end(JSON.stringify({ choices: [{ message, finish_reason: "stop" }], ...(reply.usage ? { usage: reply.usage } : {}) }));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const [i, tc] of calls.entries()) res.write("data: " + sseToolCall(tc, i) + "\n\n");
      if (!calls.length) {
        if (requestRecord.firstTokenLatencyMs === undefined) requestRecord.firstTokenLatencyMs = Date.now() - requestStarted;
        res.write("data: " + sseContent(reply.content ?? "") + "\n\n");
      }
      res.write("data: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], ...(reply.usage ? { usage: reply.usage } : {}) }) + "\n\n");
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

export function settingsFor(dir: string, url: string, modelId = "qwen-test", contextWindow = 131072, additionalModels: string[] = []): SettingsStore {
  const settings = new SettingsStore(dir);
  settings.save({
    providers: [{ id: "g001-provider", name: "G001 controlled", baseUrl: url,
      models: [{ id: modelId, extra: { contextWindow } }, ...additionalModels.map((id) => ({ id, extra: { contextWindow } }))], extra: {} }],
    default: { providerId: "g001-provider", modelId, effort: "none" },
  });
  return settings;
}

export type ScenarioResult = {
  outcome: "resolved" | "error"; text?: string; error?: string; durationMs: number;
  requests: RecordedRequest[];
  nativeRequests?: RecordedRequest[];
  deviceCalls: Array<{ deviceId: string; method: string; params: unknown }>;
  dir: string; settings: SettingsStore; sessions: SessionsStore; grants: GrantsStore;
};

export async function runScenario(opts: {
  mode?: "legacy" | "oi"; replies?: Reply[]; contextWindow?: number; models?: string[];
  signal?: AbortSignal; model?: string; retryOnError?: boolean;
  modelSequence?: string[]; restartOnModelSwitch?: boolean;
  rig?: ProviderRig; backendRig?: ProviderRig;
} = {}): Promise<ScenarioResult> {
  const rig = opts.rig ?? await provider(opts.replies ?? [], opts.models ?? []);
  const requestsRig = opts.backendRig ?? rig;
  const dir = mkdtempSync(join(tmpdir(), "oi-g001-provider-"));
  const settings = settingsFor(dir, rig.url, "qwen-test", opts.contextWindow ?? 131072, opts.models ?? []);
  const sessions = new SessionsStore(dir);
  sessions.create("benchmark", "main");
  const memory = new MemoryStore(dir);
  const grants = new GrantsStore(dir);
  grants.grant("local", "exec");
  const deviceCalls: ScenarioResult["deviceCalls"] = [];
  const makeChat = () => new ChatRuntime({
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
  const chat = makeChat();
  const invoke = (runtime: any, message: string, model?: string) => runtime.chat("main", message, {
    principalId: "test-caller", ...(model ? { model } : {}), ...(opts.signal ? { signal: opts.signal } : {}),
  });
  const started = Date.now();
  let outcome: ScenarioResult["outcome"] = "resolved";
  let text: string | undefined;
  let error: string | undefined;
  let recovery = "NOT_MEASURED";
  let recoveryCount = 0;
  let modelSwitches = 0;
  try {
    const out = await invoke(chat, "execute the controlled task", opts.model);
    text = out.text;
    if (typeof text === "string" && text.startsWith("error")) { outcome = "error"; error = text; }
  } catch (err) {
    outcome = "error";
    error = String(err instanceof Error ? err.message : err);
  }
  if (outcome === "error" && opts.retryOnError) {
    recovery = "OBSERVED";
    recoveryCount = 1;
    try {
      const retry = await invoke(chat, "retry controlled task", opts.modelSequence?.[0] ?? opts.model);
      text = retry.text;
      outcome = "resolved";
      error = undefined;
    } catch (err) { error = String(err instanceof Error ? err.message : err); }
  }
  if (opts.modelSequence?.length && outcome === "resolved") {
    try {
      if (opts.restartOnModelSwitch) {
        const restarted = makeChat();
        const switched = await invoke(restarted, "switch after restart", opts.modelSequence[0]);
        text = switched.text;
      } else {
        const switched = await invoke(chat, "switch controlled model", opts.modelSequence[0]);
        text = switched.text;
      }
      modelSwitches++;
    } catch (err) {
      outcome = "error";
      error = String(err instanceof Error ? err.message : err);
    }
  }
  return { outcome, text, error, durationMs: Date.now() - started,
    requests: requestsRig.requests, nativeRequests: rig.requests, deviceCalls, dir, settings, sessions, grants,
    close: opts.rig || opts.backendRig ? undefined : rig.close,
    recovery, recoveryCount, modelSwitches } as ScenarioResult;
}

export function cleanup(result: ScenarioResult): void {
  try { result.close?.(); } catch { /* provider already closed */ }
  if (result.dir) rmSync(result.dir, { recursive: true, force: true });
}
export function inferenceRequests(result: ScenarioResult): RecordedRequest[] {
  return result.requests.filter((r) => r.inference);
}
function estimatedInputTokens(result: ScenarioResult): number {
  return inferenceRequests(result).reduce((n, r) => n + Math.ceil(r.raw.length / 4), 0);
}

export async function runRawScenario(body: any, replies: Reply[], rig?: ProviderRig, backendRig?: ProviderRig): Promise<ScenarioResult> {
  const owned = !rig;
  rig = rig ?? await provider(replies);
  const requestsRig = backendRig ?? rig;
  const deviceCalls: ScenarioResult["deviceCalls"] = [];
  const started = Date.now();
  let outcome: ScenarioResult["outcome"] = "resolved";
  let text = "";
  let error: string | undefined;
  const generation = Object.fromEntries(Object.entries(body ?? {}).filter(([key]) =>
    !["messages", "tools", "model", "stream", "tool_choice", "reasoning_effort"].includes(key)));
  const call = (messages: any[]) => chatOnceStream({
    baseUrl: rig.url,
    model: body.model,
    messages,
    tools: body.tools,
    effort: body.reasoning_effort,
    extra: generation,
  });
  try {
    const first = await call(body.messages);
    const message = first?.choices?.[0]?.message ?? {};
    if (message.tool_calls?.length) {
      const messages = [...body.messages, { role: "assistant", content: message.content ?? "", tool_calls: message.tool_calls }];
      for (const tc of message.tool_calls) {
        let args: any = {};
        try { args = JSON.parse(tc.function?.arguments ?? "{}"); } catch { /* recorded as an invalid raw call */ }
        deviceCalls.push({ deviceId: "local", method: tc.function?.name, params: args });
        const content = "controlled-device-effect";
        messages.push({ role: "tool", tool_call_id: tc.id, content });
      }
      const second = await call(messages);
      text = String(second?.choices?.[0]?.message?.content ?? "");
    } else {
      text = String(message.content ?? "");
    }
  } catch (err) {
    outcome = "error";
    error = String(err instanceof Error ? err.message : err);
  }
  return { outcome, text, error, durationMs: Date.now() - started,
    requests: requestsRig.requests, nativeRequests: rig.requests, deviceCalls, dir: "", close: owned ? rig.close : undefined } as ScenarioResult;
}

export function observedMetrics(result: ScenarioResult): Record<string, unknown> {
  return measureResult(result);
}
