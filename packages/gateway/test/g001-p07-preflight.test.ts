// G-R08-P07 — preflight order, model isolation and sample integrity.
//
// 1. Negative preflight: a missing model produces ZERO inference requests,
//    no completed combination and a PreflightError (non-zero exit path).
// 2. Model isolation: two model IDs on the same endpoint and state file
//    never reuse each other's results.
// 3. Sample integrity: an incomplete campaign is explicitly PARTIAL with
//    the full field breakdown.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCampaign, PreflightError } from "../../../scripts/tool-eval-campaign.mjs";
import { startStubEndpoint } from "../../../scripts/tool-eval-stub-endpoint.mjs";
import { NORMALIZED_PROFILE } from "../../../scripts/tool-eval-normalized-gateway.mjs";

test("P07 negative preflight: zero inference requests on a missing model", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p07-pre-"));
  const stub = await startStubEndpoint("stub-model");
  try {
    const stateFile = join(dir, "state.json");
    let calls = 0;
    const countingExecutor = async () => { calls++; return { scoring: { status: "pass", points: 2 }, extra: {} }; };
    await assert.rejects(
      runCampaign({
        provider: "live", baseUrl: stub.url, models: ["missing-model"],
        modes: ["raw", "legacy", "oi"], scenarios: ["TC-01"],
        executors: { raw: countingExecutor, legacy: countingExecutor, oi: countingExecutor },
        stateFile,
      }),
      (err: any) => err instanceof PreflightError && err.diagnostics?.modelPresent === false,
    );
    assert.equal(calls, 0, "zero inference requests after a failed preflight");
    assert.equal(existsSync(stateFile), false, "no state written on preflight failure");
  } finally {
    stub.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P07 model isolation: results never cross model IDs on the same state file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p07-iso-"));
  try {
    const stateFile = join(dir, "state.json");
    const executor = async () => ({ scoring: { status: "pass", points: 2 }, extra: {} });
    const runA = await runCampaign({
      modes: ["raw"], scenarios: ["TC-01"], models: ["model-a"],
      executors: { raw: executor }, stateFile, preflight: false,
    });
    assert.equal(runA.completed.length, 1);
    const runB = await runCampaign({
      modes: ["raw"], scenarios: ["TC-01"], models: ["model-b"],
      executors: { raw: executor }, stateFile, preflight: false,
    });
    assert.equal(runB.completed.length, 1, "model-b executes fresh (no reuse of model-a results)");
    assert.notEqual(runA.configHash, runB.configHash, "configurations differ by actual model ID");
    const { loadState } = await import("../../../scripts/tool-eval-campaign.mjs");
    const state = loadState(stateFile);
    const allRecords = Object.values(state.configs).flatMap((c: any) => Object.values(c.records));
    assert.ok(allRecords.some((r: any) => r.key === "model-a|raw|TC-01"), "model-a record preserved");
    assert.ok(allRecords.some((r: any) => r.key === "model-b|raw|TC-01"), "model-b record preserved");
    assert.equal(Object.keys(state.configs).length, 2, "two distinct configuration hashes coexist");
    assert.equal(runB.aggregate["model-a"], undefined, "model-a results excluded from model-b aggregate");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P07 sample integrity: incomplete campaign is explicitly PARTIAL", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p07-int-"));
  try {
    const stateFile = join(dir, "state.json");
    let first = true;
    const flaky = async () => {
      if (first) { first = false; throw new Error("transport failure"); }
      return { scoring: { status: "pass", points: 2 }, extra: {} };
    };
    const out = await runCampaign({
      modes: ["raw"], scenarios: ["TC-01", "TC-02"], models: ["m1"],
      executors: { raw: flaky }, stateFile, preflight: false,
    });
    assert.equal(out.sampleIntegrity.planned, 2);
    assert.equal(out.sampleIntegrity.completed, 1);
    assert.equal(out.sampleIntegrity.infrastructureErrors, 1);
    assert.equal(out.sampleIntegrity.coverage, 0.5);
    assert.equal(out.sampleIntegrity.status, "PARTIAL");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P07 normalized generation parity across the three live modes", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p07-par-"));
  const stub = await startStubEndpoint("stub-model");
  try {
    const out = await runCampaign({
      provider: "live", baseUrl: stub.url, models: ["stub-model"],
      modes: ["raw", "legacy", "oi"], scenarios: ["TC-01"],
      generation: "normalized", stateFile: join(dir, "state.json"),
    });
    assert.equal(out.completed.length, 3, "all three primary paths executed");
    // Parity evidence: every effective normalized payload identical.
    assert.equal(out.generationParity.identical, true, "normalized payloads identical across modes");
    assert.deepEqual(out.generationParity.profile, NORMALIZED_PROFILE);
    // RAW telemetry comes from the real CLI trace.
    const raw = out.completed.find((c) => c.mode === "raw");
    assert.equal(typeof raw.metrics.ttftMs, "number", "RAW TTFT from the real CLI trace");
    assert.equal(typeof raw.metrics.inputTokens, "number", "RAW input tokens from the real trace");
    assert.equal(typeof raw.metrics.outputTokens, "number", "RAW output tokens from the real trace");
    // Tool correctness is NEVER conflated with the overall score.
    for (const c of out.completed) {
      assert.equal(c.metrics.toolCorrectness, "NOT_MEASURED", "toolCorrectness requires specific verification");
      assert.equal(c.metrics.originalPoints, 2);
    }
    // LEGACY/OI telemetry fed from the real captured requests.
    const oi = out.completed.find((c) => c.mode === "oi");
    assert.equal(typeof oi.metrics.ttftMs, "number", "OI TTFT from captured real requests");
    assert.equal(typeof oi.metrics.inputTokens, "number", "OI input tokens from captured real requests");
  } finally {
    stub.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
