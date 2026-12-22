import { test } from "node:test";
import assert from "node:assert/strict";
import { generationProxy } from "../src/core/benchmark/generation-proxy.ts";
import { normalizeRequestGeneration } from "../src/core/benchmark/measurement.ts";
import { provider, runScenario, runRawScenario, cleanup } from "./g001-benchmark-helpers.ts";

function replies() {
  return Array.from({ length: 6 }, (_, index) => index % 2 === 0
    ? { toolCalls: [{ name: "exec", args: { command: "echo benchmark" } }], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } }
    : { content: "done", usage: { prompt_tokens: 12, completion_tokens: 1, total_tokens: 13 } });
}

test("NORMALIZED_EXECUTION applies generation before inference and verifies provider payloads", async () => {
  const backend = await provider(replies(), ["other-model"]);
  const proxy = await generationProxy(backend.url, normalizeRequestGeneration);
  let legacy;
  let oi;
  let raw;
  try {
    legacy = await runScenario({ mode: "legacy", rig: proxy, backendRig: backend });
    oi = await runScenario({ mode: "oi", rig: proxy, backendRig: backend });
    raw = await runRawScenario(legacy.nativeRequests.find((request) => request.inference).nativeBody, [], proxy, backend);
    for (const result of [legacy, oi, raw]) {
      assert.equal(result.outcome, "resolved", result.error);
      assert.equal(result.text, "done");
    }
    const normalized = backend.requests.filter((request) => request.inference).map((request) => request.body);
    assert.equal(normalized.length, 6);
    for (const body of normalized) {
      assert.equal(body.max_tokens, 2048);
      assert.equal(body.reasoning_effort, "none");
      assert.equal(body.temperature, 0);
    }
    const native = proxy.requests.map((request) => request.nativeBody);
    assert.ok(native.some((body) => body.max_tokens === undefined), "native requests must retain their original generation differences");
    assert.ok(native.some((body) => body.max_tokens === 2048), "OI native max_tokens must be recorded separately");
    console.log("NORMALIZED_EXECUTION", JSON.stringify({ native: native.map((body) => ({ max_tokens: body.max_tokens ?? null })), normalized: normalized.map((body) => ({ max_tokens: body.max_tokens, reasoning_effort: body.reasoning_effort, temperature: body.temperature })) }));
  } finally {
    if (raw) cleanup(raw);
    if (oi) cleanup(oi);
    if (legacy) cleanup(legacy);
    proxy.close();
    backend.close();
  }
});
