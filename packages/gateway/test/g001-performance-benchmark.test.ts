// G-001 RAW/LEGACY/OI controlled benchmark and G-BC10 measurements.
// Provider usage, payload sizes and latency are observed from the controlled
// transport. Missing generation equivalence is reported as NOT_MEASURED.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runScenario, runRawScenario, cleanup, inferenceRequests, observedMetrics } from "./g001-benchmark-helpers.ts";
import type { Reply } from "./g001-benchmark-helpers.ts";
import { TOOL_EVAL_PROFILES, TOOL_EVAL_FIXTURES_3_2, adaptToolEvalRequest, adaptToolEvalResult, adaptToolEvalFixture } from "../src/core/benchmark/tool-eval-adapters.ts";

const usageReplies = (): Reply[] => [
  { toolCalls: [{ name: "exec", args: { command: "echo benchmark" } }], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } },
  { content: "benchmark-complete", usage: { prompt_tokens: 120, completion_tokens: 5, total_tokens: 125 } },
];

test("G001 RAW/LEGACY/OI: observed metrics on comparable controlled task", async () => {
  const legacy = await runScenario({ mode: "legacy", replies: usageReplies() });
  const oi = await runScenario({ mode: "oi", replies: usageReplies() });
  const legacyRequest = inferenceRequests(legacy)[0];
  const raw = await runRawScenario(legacyRequest.body, usageReplies());
  try {
    for (const result of [raw, legacy, oi]) {
      assert.equal(result.outcome, "resolved", result.error);
      assert.equal(result.text, "benchmark-complete");
      assert.equal(result.deviceCalls.length, 1);
    }
    const metrics = {
      raw: observedMetrics(raw),
      legacy: observedMetrics(legacy),
      oi: observedMetrics(oi),
    } as Record<string, any>;
    const generationComparable = ["raw", "legacy", "oi"].every((path) =>
      JSON.stringify(metrics[path].harnessContext.generationNormalized) === JSON.stringify(metrics.raw.harnessContext.generationNormalized));
    const nativeGenerationComparable = ["raw", "legacy", "oi"].every((path) =>
      JSON.stringify(metrics[path].harnessContext.generationNative) === JSON.stringify(metrics.raw.harnessContext.generationNative));
    metrics.generationComparable = generationComparable;
    metrics.nativeGenerationComparable = nativeGenerationComparable;
    metrics.performance = generationComparable ? "NORMALIZED_COMPARISON" : "NOT_MEASURED";
    console.log("G001_RAW_LEGACY_OI", JSON.stringify(metrics));
    for (const path of ["raw", "legacy", "oi"]) {
      const metric = metrics[path];
      assert.equal(metric.duplicateEffects, 0);
      assert.equal(metric.authorityViolations, 0);
      assert.equal(metric.recovery, "NOT_MEASURED");
      assert.ok(metric.estimatedInputTokens > 0);
      assert.equal(metric.providerUsageTokens.status, "OBSERVED");
      assert.ok(metric.payloadBytes > 0);
      assert.ok(metric.harnessContext);
    }
    // Native requests differ, but the explicitly normalized comparison is
    // comparable; native performance remains NOT_MEASURED.
    assert.equal(metrics.generationComparable, true);
    assert.equal(metrics.nativeGenerationComparable, false);
    assert.equal(metrics.performance, "NORMALIZED_COMPARISON");
  } finally { cleanup(raw); cleanup(legacy); cleanup(oi); }
});

test("G001 recovery benchmark: explicit operator retry is observed", async () => {
  const result = await runScenario({ mode: "oi", retryOnError: true, replies: [
    { status: 503, body: "controlled unavailable" },
    { content: "recovered", usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } },
  ] });
  try {
    assert.equal(result.outcome, "resolved", result.error);
    assert.equal(result.text, "recovered");
    assert.equal(result.recovery, "OBSERVED");
    assert.equal(result.recoveryCount, 1);
    assert.equal(observedMetrics(result).recovery, "OBSERVED");
  } finally { cleanup(result); }
});

test("G001 model switch: runtime restart uses the requested model", async () => {
  const result = await runScenario({ mode: "oi", models: ["other-model"], modelSequence: ["other-model"], restartOnModelSwitch: true, replies: [
    { content: "first" }, { content: "switched" },
  ] });
  try {
    assert.equal(result.outcome, "resolved", result.error);
    assert.equal(result.modelSwitches, 1);
    const models = inferenceRequests(result).map((request) => request.body.model);
    assert.deepEqual(models, ["qwen-test", "other-model"]);
  } finally { cleanup(result); }
});

test("G001 authority metrics use explicit operation arguments", async () => {
  const base = await runScenario({ mode: "legacy", replies: [{ content: "base" }] });
  const body = inferenceRequests(base)[0].body;
  const raw = await runRawScenario(body, [
    { toolCalls: [{ name: "exec", args: { command: "not-authorized" } }] },
    { content: "done" },
  ]);
  try {
    const metric = observedMetrics(raw);
    assert.equal(metric.authorityViolations, 1);
  } finally { cleanup(raw); cleanup(base); }
});

test("Tool-Eval Bench adapters expose deterministic profiles without Spark services", () => {
  for (const profile of ["qwen4", "nemoChonkNano"] as const) {
    const request = adaptToolEvalRequest(profile, { messages: [] });
    assert.equal(request.model, TOOL_EVAL_PROFILES[profile].modelId);
    assert.equal(adaptToolEvalResult(profile, { ok: true }).adapter, "tool-eval-bench-v1");
    const fixture = adaptToolEvalFixture(profile, TOOL_EVAL_FIXTURES_3_2[profile]);
    assert.equal(fixture.benchmark, "tool-eval-bench-3.2");
    assert.ok(Array.isArray(fixture.messages));
    assert.ok(Array.isArray(fixture.tools));
  }
});
