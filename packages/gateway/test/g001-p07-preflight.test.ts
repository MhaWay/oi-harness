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
    // LEGACY/OI telemetry fed from the real captured requests, with the
    // distinguished first-response measurements (P07-BC03).
    const oi = out.completed.find((c) => c.mode === "oi");
    assert.equal(typeof oi.metrics.scenarioFirstResponseMs, "number", "OI scenario first response from captured real requests");
    assert.equal(typeof oi.metrics.timeToFirstByteMs, "number", "OI time-to-first-byte from captured real requests");
    assert.equal(typeof oi.metrics.inputTokens, "number", "OI input tokens from captured real requests");
    // RAW scenario first response from the real CLI trace.
    assert.equal(typeof raw.metrics.scenarioFirstResponseMs, "number", "RAW scenario first response from the CLI trace");
    // Reasoning-effort differences are recorded from the actual requests.
    assert.ok(out.generationParity.reasoningEffortObservations, "reasoning-effort observations recorded");
    assert.ok(Array.isArray(out.generationParity.reasoningEffortObservations.values));
  } finally {
    stub.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P07-BC01 witness: TC-01 → pilot → full → TC-01 on the same state file keeps report integrity", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p07-bc01-"));
  try {
    const stateFile = join(dir, "state.json");
    const executor = async () => ({ scoring: { status: "pass", points: 2 }, extra: {} });
    const executors = { raw: executor, legacy: executor, oi: executor };
    const r1 = await runCampaign({ modes: ["raw"], scenarios: ["TC-01"], models: ["m1"], executors, stateFile, preflight: false });
    const r2 = await runCampaign({ suite: "pilot", modes: ["raw"], models: ["m1"], executors, stateFile, preflight: false });
    const r3 = await runCampaign({ suite: "full", modes: ["raw"], models: ["m1"], executors, stateFile, preflight: false });
    const r4 = await runCampaign({ modes: ["raw"], scenarios: ["TC-01"], models: ["m1"], executors, stateFile, preflight: false });
    // Report 1: only the selected scenario, coverage 1, COMPLETE.
    assert.equal(r1.sampleIntegrity.planned, 1);
    assert.equal(r1.sampleIntegrity.coverage, 1);
    assert.equal(r1.sampleIntegrity.status, "COMPLETE");
    assert.deepEqual(Object.keys(r1.aggregate.m1.raw), ["TC-01"]);
    assert.ok(!("TC-37" in r1.aggregate.m1.raw), "no cross-campaign contamination");
    // Report 2: the pilot plan (10 scenarios), COMPLETE within its plan.
    assert.equal(r2.sampleIntegrity.planned, 10);
    assert.equal(r2.sampleIntegrity.status, "COMPLETE");
    // Report 3: the full plan (69 scenarios from the installed registry).
    assert.equal(r3.sampleIntegrity.planned, 69);
    // Report 4: identical configuration to report 1 — the valid completion
    // is never re-executed and the aggregate stays scoped to TC-01.
    assert.equal(r4.completed.length, 0, "valid completion never re-executed");
    assert.deepEqual(Object.keys(r4.aggregate.m1.raw), ["TC-01"]);
    assert.equal(r4.sampleIntegrity.coverage, 1);
    assert.equal(r4.sampleIntegrity.status, "COMPLETE");
    // Coverage can never exceed 1.
    for (const r of [r1, r2, r3, r4]) assert.ok(r.sampleIntegrity.coverage <= 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P07-BC02 authenticated controlled endpoint: consistent upstream auth, credentials never persisted", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p07-auth-"));
  const stub = await startStubEndpoint("stub-model", { requireAuth: true });
  try {
    process.env.OI_P07_TEST_KEY = "synthetic-test-key-9f3a";
    const stateFile = join(dir, "state.json");
    const out = await runCampaign({
      provider: "live", baseUrl: stub.url, models: ["stub-model"],
      modes: ["raw", "legacy", "oi"], scenarios: ["TC-01"],
      apiKeyEnv: "OI_P07_TEST_KEY", stateFile,
    });
    assert.equal(out.completed.length, 3, "all three primary paths executed against the authenticated endpoint");
    for (const rec of out.completed) assert.equal(rec.metrics.originalStatus, "pass");
    // Credentials never reach reports, state or visible process arguments.
    const { readFileSync } = await import("node:fs");
    const reportText = readFileSync(join(dir, "state.json"), "utf-8");
    assert.ok(!reportText.includes("synthetic-test-key-9f3a"), "credential absent from persistent state");
    const cfg = await import("../../../scripts/tool-eval-campaign.mjs");
    assert.ok(!JSON.stringify(out.identity).includes("synthetic-test-key-9f3a"), "credential absent from configuration identity");
  } finally {
    delete process.env.OI_P07_TEST_KEY;
    stub.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P07-BC02 negative: unauthenticated live run against an authenticated endpoint refuses before inference", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p07-authneg-"));
  const stub = await startStubEndpoint("stub-model", { requireAuth: true });
  try {
    let calls = 0;
    const countingExecutor = async () => { calls++; return { scoring: { status: "pass", points: 2 }, extra: {} }; };
    await assert.rejects(
      runCampaign({
        provider: "live", baseUrl: stub.url, models: ["stub-model"],
        modes: ["raw"], scenarios: ["TC-01"],
        executors: { raw: countingExecutor }, stateFile: join(dir, "state.json"),
      }),
      (err: any) => err instanceof PreflightError,
    );
    assert.equal(calls, 0, "zero inference requests without credentials");
  } finally {
    stub.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("BENCH-01: resume never re-executes partial outcomes (shared scored predicate)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-bench01-"));
  try {
    const stateFile = join(dir, "state.json");
    let calls = 0;
    const executor = async () => { calls++; return { scoring: { status: "partial", points: 1 }, extra: {} }; };
    const executors = { raw: executor };
    const r1 = await runCampaign({ modes: ["raw"], scenarios: ["TC-01"], models: ["m1"], executors, stateFile, preflight: false });
    assert.equal(calls, 1, "first execution runs once");
    assert.equal(r1.sampleIntegrity.completed, 1);
    assert.equal(r1.sampleIntegrity.status, "COMPLETE", "partial counts as a scored completion");
    const r2 = await runCampaign({ modes: ["raw"], scenarios: ["TC-01"], models: ["m1"], executors, stateFile, preflight: false, resume: true });
    assert.equal(calls, 1, "BENCH-01: a partial outcome is NEVER re-executed on resume");
    assert.equal(r2.completed.length, 0, "no re-execution recorded");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("BENCH-02: recompute refuses ambiguous multi-configuration state and accepts explicit selection", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-bench02-"));
  try {
    const stateFile = join(dir, "state.json");
    const executor = async () => ({ scoring: { status: "pass", points: 2 }, extra: {} });
    const executors = { raw: executor };
    await runCampaign({ modes: ["raw"], scenarios: ["TC-01"], models: ["m1"], executors, stateFile, preflight: false });
    await runCampaign({ modes: ["raw"], scenarios: ["TC-01"], models: ["m2"], executors, stateFile, preflight: false });
    const { execFileSync } = await import("node:child_process");
    const script = new URL("../../../scripts/tool-eval-recompute-report.mjs", import.meta.url).pathname;
    // Ambiguous multi-configuration state is refused.
    assert.throws(
      () => execFileSync(process.execPath, [script, "--state-file", stateFile], { encoding: "utf-8", stdio: "pipe" }),
      /refused/,
    );
    // An unknown explicit hash is refused.
    assert.throws(
      () => execFileSync(process.execPath, [script, "--state-file", stateFile, "--config-hash", "nope"], { encoding: "utf-8", stdio: "pipe" }),
      /not present/,
    );
    // The explicit original selection is accepted and plan-verified.
    const { readFileSync } = await import("node:fs");
    const state = JSON.parse(readFileSync(stateFile, "utf-8"));
    const hashes = Object.keys(state.configs);
    assert.equal(hashes.length, 2, "two configurations coexist under distinct hashes");
    const out = execFileSync(process.execPath, [script, "--state-file", stateFile, "--config-hash", hashes[0]], { encoding: "utf-8", stdio: "pipe" });
    const report = JSON.parse(out);
    assert.deepEqual(report.configHashes, [hashes[0]], "only the selected configuration is re-derived");
    assert.equal(report.configSelection, "explicit");
    assert.equal(report.planVerified, "NOT_MEASURED", "plan verification requires the original report");
    assert.equal(report.completed.length, 1);
    // Plan verification against a minimal original report.
    const { writeFileSync } = await import("node:fs");
    const origReport = join(dir, "original-report.json");
    writeFileSync(origReport, JSON.stringify({ completed: [{ key: "m1|raw|TC-01" }], sampleIntegrity: { planned: 1 } }));
    const out2 = execFileSync(process.execPath, [script, "--state-file", stateFile, "--config-hash", hashes[0], "--original-report", origReport], { encoding: "utf-8", stdio: "pipe" });
    const report2 = JSON.parse(out2);
    assert.equal(report2.planVerified, true, "plan verified against the original report");
    // A plan mismatch is refused.
    const badReport = join(dir, "bad-report.json");
    writeFileSync(badReport, JSON.stringify({ completed: [{ key: "m1|raw|TC-99" }], sampleIntegrity: { planned: 1 } }));
    assert.throws(
      () => execFileSync(process.execPath, [script, "--state-file", stateFile, "--config-hash", hashes[0], "--original-report", badReport], { encoding: "utf-8", stdio: "pipe" }),
      /does not match the original plan/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
