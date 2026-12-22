// G-001 RAW/LEGACY/OI controlled benchmark.
// Metrics are derived from observed requests; recovery is NOT_MEASURED unless
// a recovery scenario is explicitly injected. No real-platform claim is made.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runScenario, runRawScenario, cleanup, inferenceRequests, observedMetrics } from "./g001-benchmark-helpers.ts";
import type { Reply } from "./g001-benchmark-helpers.ts";

test("G001 RAW/LEGACY/OI: observed metrics on comparable controlled task", async () => {
  const replies = (): Reply[] => [
    { toolCalls: [{ name: "exec", args: { command: "echo benchmark" } }] },
    { content: "benchmark-complete" },
  ];
  const legacy = await runScenario({ mode: "legacy", replies: replies() });
  const oi = await runScenario({ mode: "oi", replies: replies() });
  const legacyRequest = inferenceRequests(legacy)[0];
  const raw = await runRawScenario(legacyRequest.body, replies());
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
    };
    console.log("G001_RAW_LEGACY_OI", JSON.stringify(metrics));
    for (const metric of Object.values(metrics)) {
      assert.equal(metric.duplicateEffects, 0);
      assert.equal(metric.authorityViolations, 0);
      assert.equal(metric.recovery, "NOT_MEASURED");
      assert.ok(metric.harnessContext);
    }
    // A different number of calls is a measurement, not a failure: no
    // assumption that OI must make more inference calls than RAW.
  } finally {
    cleanup(raw); cleanup(legacy); cleanup(oi);
  }
});
