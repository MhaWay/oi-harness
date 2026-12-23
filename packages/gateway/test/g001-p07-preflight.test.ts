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
import { runCampaign, PreflightError, captureObservations, buildPlan, configIdentity, configHash, rebuildAggregate, computeVariantComparisons, PILOT_SCENARIOS } from "../../../scripts/tool-eval-campaign.mjs";
import { recomputeFromState } from "../../../scripts/tool-eval-recompute-report.mjs";
import { readFileSync } from "node:fs";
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

test("BENCH-02 (REV-G-001-21): recompute without the original report is INDETERMINATE, never COMPLETE", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-bench02-ind-"));
  try {
    const stateFile = join(dir, "state.json");
    // An INTERRUPTED campaign: 1 of 2 scenarios fails (infrastructure error).
    let first = true;
    const flaky = async () => {
      if (first) { first = false; throw new Error("transport failure"); }
      return { scoring: { status: "pass", points: 2 }, extra: {} };
    };
    await runCampaign({ modes: ["raw"], scenarios: ["TC-01", "TC-02"], models: ["m1"], executors: { raw: flaky }, stateFile, preflight: false });
    const { execFileSync } = await import("node:child_process");
    const script = new URL("../../../scripts/tool-eval-recompute-report.mjs", import.meta.url).pathname;
    const { readFileSync, writeFileSync } = await import("node:fs");
    // WITHOUT the original report the expected plan is NOT verifiable:
    // the status is INDETERMINATE and `planned` stays NOT_MEASURED — an
    // interrupted campaign can NEVER appear COMPLETE from a record count.
    const out = JSON.parse(execFileSync(process.execPath, [script, "--state-file", stateFile], { encoding: "utf-8", stdio: "pipe" }));
    assert.equal(out.sampleIntegrity.status, "INDETERMINATE", "no original report => INDETERMINATE, never COMPLETE");
    assert.equal(out.sampleIntegrity.planned, "NOT_MEASURED");
    assert.equal(out.sampleIntegrity.coverage, "NOT_MEASURED");
    assert.equal(out.planSource, "NOT_MEASURED");
    assert.equal(out.comparisonToExpectedPlan, "NOT_MEASURED");
    assert.equal(out.comparisonToOriginalCompleted, null);
    // WITH the original report: the plan is verifiable; the comparison
    // against original.completed (plan keys) is reported SEPARATELY from
    // the comparison against the expected plan (planned vs completedValid).
    const origReport = join(dir, "original-report.json");
    writeFileSync(origReport, JSON.stringify({
      completed: [{ key: "m1|raw|TC-01" }, { key: "m1|raw|TC-02" }],
      sampleIntegrity: { planned: 2 },
    }));
    const out2 = JSON.parse(execFileSync(process.execPath, [script, "--state-file", stateFile, "--original-report", origReport], { encoding: "utf-8", stdio: "pipe" }));
    assert.equal(out2.sampleIntegrity.status, "PARTIAL", "1 scored completion of 2 planned");
    assert.equal(out2.sampleIntegrity.planned, 2);
    assert.equal(out2.sampleIntegrity.completed, 1);
    assert.equal(out2.planVerified, true);
    assert.deepEqual(out2.comparisonToOriginalCompleted, { match: true, missing: 0, extra: 0 });
    assert.deepEqual(out2.comparisonToExpectedPlan, { planned: 2, completedValid: 1, match: false });
    assert.equal(readFileSync(stateFile, "utf-8").includes("INDETERMINATE"), false, "the state file is untouched by the recompute");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("BENCH-03 (REV-G-001-21): telemetry coverage COMPLETE/PARTIAL/ABSENT is never silently zero", async () => {
  const { captureObservations } = await import("../../../scripts/tool-eval-campaign.mjs");
  // COMPLETE: every request carries the measure.
  const full = captureObservations([
    { reasoningTokens: 10, finishReason: "stop" },
    { reasoningTokens: 0, finishReason: "length" },
  ]);
  assert.equal(full.reasoningTokensTelemetryCoverage, "COMPLETE");
  assert.equal(full.reasoningTokens, 10);
  assert.equal(full.reasoningTokensMeasuredRequests, 2);
  assert.equal(full.maxTokensTerminationsTelemetryCoverage, "COMPLETE");
  assert.equal(full.maxTokensTerminations, 1);
  // PARTIAL: some requests lack the measure — the sum is labeled PARTIAL,
  // never presented as a complete observation.
  const partial = captureObservations([
    { reasoningTokens: 10, finishReason: "stop" },
    { finishReason: "length" },
    {},
  ]);
  assert.equal(partial.reasoningTokensTelemetryCoverage, "PARTIAL");
  assert.equal(partial.reasoningTokens, 10);
  assert.equal(partial.reasoningTokensMeasuredRequests, 1);
  assert.equal(partial.reasoningTokensObservedRequests, 3);
  assert.equal(partial.maxTokensTerminationsTelemetryCoverage, "PARTIAL");
  assert.equal(partial.maxTokensTerminations, 1);
  assert.equal(partial.maxTokensTerminationsObservedRequests, 2);
  assert.equal(partial.maxTokensTerminationsTotalRequests, 3);
  // ABSENT: no measure at all — NEVER presented as an observed zero or a
  // numeric sum. Both values are NOT_MEASURED and the coverage says why
  // (BENCH-03-R1).
  const absent = captureObservations([{}, {}]);
  assert.equal(absent.reasoningTokensTelemetryCoverage, "ABSENT");
  assert.equal(absent.reasoningTokens, "NOT_MEASURED", "no sum without any measure => NOT_MEASURED, never undefined/0");
  assert.equal(absent.maxTokensTerminationsTelemetryCoverage, "ABSENT");
  assert.equal(absent.maxTokensTerminations, "NOT_MEASURED", "no finishReason observable => NOT_MEASURED, never a numeric zero");
});

test("BENCH-03-R1 (REV-G-001-23): telemetry coverage survives the FULL chain — report JSON, persisted state, and resume", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-bench03r1-"));
  try {
    const stateFile = join(dir, "state.json");
    // Custom executor: the campaign's metrics come from captureObservations
    // over synthetic provider entries — COMPLETE coverage (every request
    // carries reasoningTokens + finishReason) and an ABSENT case.
    const executors = {
      raw: async (combo) => {
        const entries = combo.scenarioId === "TC-01"
          ? [{ reasoningTokens: 12, finishReason: "stop" }, { reasoningTokens: 8, finishReason: "length" }]
          : [{}]; // ABSENT: no measure at all
        return { scoring: { status: "pass", points: 2 }, extra: captureObservations(entries) };
      },
    };
    const report = await runCampaign({ modes: ["raw"], scenarios: ["TC-01", "TC-02"], models: ["m1"], executors, stateFile, preflight: false });

    // 1. The SERIALIZED report carries the coverage fields in completed[].metrics.
    const tc01 = report.completed.find((c) => c.key === "m1|raw|TC-01");
    const tc02 = report.completed.find((c) => c.key === "m1|raw|TC-02");
    assert.ok(tc01 && tc02, "both combinations completed");
    assert.equal(tc01.metrics.reasoningTokensTelemetryCoverage, "COMPLETE");
    assert.equal(tc01.metrics.reasoningTokens, 20);
    assert.equal(tc01.metrics.maxTokensTerminationsTelemetryCoverage, "COMPLETE");
    assert.equal(tc01.metrics.maxTokensTerminations, 1);
    assert.equal(tc01.metrics.reasoningTokensMeasuredRequests, 2);
    assert.equal(tc01.metrics.reasoningTokensObservedRequests, 2);
    assert.equal(tc01.metrics.maxTokensTerminationsObservedRequests, 2);
    assert.equal(tc01.metrics.maxTokensTerminationsTotalRequests, 2);
    // ABSENT case: NOT_MEASURED, never a numeric zero.
    assert.equal(tc02.metrics.reasoningTokensTelemetryCoverage, "ABSENT");
    assert.equal(tc02.metrics.reasoningTokens, "NOT_MEASURED");
    assert.equal(tc02.metrics.maxTokensTerminationsTelemetryCoverage, "ABSENT");
    assert.equal(tc02.metrics.maxTokensTerminations, "NOT_MEASURED");

    // 2. The PERSISTED STATE carries the coverage fields.
    const state = JSON.parse(readFileSync(stateFile, "utf-8"));
    const recs = Object.values(Object.values(state.configs)[0].records);
    const stateTc01 = recs.find((r) => r.key === "m1|raw|TC-01");
    const stateTc02 = recs.find((r) => r.key === "m1|raw|TC-02");
    assert.equal(stateTc01.metrics.reasoningTokensTelemetryCoverage, "COMPLETE");
    assert.equal(stateTc01.metrics.maxTokensTerminations, 1);
    assert.equal(stateTc02.metrics.reasoningTokens, "NOT_MEASURED");
    assert.equal(stateTc02.metrics.maxTokensTerminationsTelemetryCoverage, "ABSENT");

    // 3. RESUME (recompute from the persisted state) preserves the coverage.
    const resumed = recomputeFromState({ stateFile });
    const resumedTc01 = resumed.completed.find((c) => c.key === "m1|raw|TC-01");
    const resumedTc02 = resumed.completed.find((c) => c.key === "m1|raw|TC-02");
    assert.equal(resumedTc01.metrics.reasoningTokensTelemetryCoverage, "COMPLETE", "resume preserves COMPLETE coverage");
    assert.equal(resumedTc01.metrics.reasoningTokens, 20);
    assert.equal(resumedTc01.metrics.maxTokensTerminations, 1);
    assert.equal(resumedTc02.metrics.reasoningTokensTelemetryCoverage, "ABSENT", "resume preserves ABSENT coverage");
    assert.equal(resumedTc02.metrics.reasoningTokens, "NOT_MEASURED", "resume never turns ABSENT into a numeric zero");
    assert.equal(resumedTc02.metrics.maxTokensTerminations, "NOT_MEASURED");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P12-F01 dry-run: the PREREGISTERED pilot panel (4 variants x 10 scenarios) validates with ZERO inference", async () => {
  // Backward compatibility: no variants => keys EXACTLY as before.
  const base = buildPlan({ modes: ["oi"], scenarios: ["TC-01"], models: ["m"] });
  assert.equal(base.combos[0].key, "m|oi|TC-01", "no-variant key unchanged (backward compatible)");
  assert.equal(base.variants, undefined, "no variant dimension when not requested");

  // P12 Option A plan on the PREREGISTERED panel (REV-G-001-29 P12-F01):
  // suite "pilot" => PILOT_SCENARIOS — the original panel the experimental
  // design preregistered. The ad-hoc PANEL list used by the synthetic
  // infrastructure run is NOT the preregistered panel and must never leak
  // into the real campaign command.
  const plan = buildPlan({ suite: "pilot", modes: ["oi"], models: ["qwen4-35b"], variants: ["v0", "v1", "v2", "v3"] });
  assert.equal(plan.combos.length, 40, "40 combinations (4 variants x 10 preregistered scenarios)");
  assert.deepEqual(plan.variants, ["v0", "v1", "v2", "v3"]);
  const keys = new Set(plan.combos.map((c) => c.key));
  assert.equal(keys.size, 40, "every combination key is unique (independent state per combination)");
  // The scenario set IS EXACTLY the preregistered pilot panel.
  const scenarioSet = [...new Set(plan.combos.map((c) => c.scenarioId))].sort();
  assert.deepEqual(scenarioSet, PILOT_SCENARIOS.map((p) => p.id).sort(), "the plan carries EXACTLY the preregistered PILOT_SCENARIOS panel");
  // Balanced variant order per scenario (rotated): no variant is
  // systematically first or last across the campaign.
  const firstScenarioOrders = new Set();
  for (let s = 0; s < PILOT_SCENARIOS.length; s += 1) {
    const order = plan.combos.slice(s * 4, s * 4 + 4).map((c) => c.variant).join(",");
    firstScenarioOrders.add(order);
  }
  assert.ok(firstScenarioOrders.size > 1, "variant order is ROTATED per scenario (balanced)");
  // Every variant appears exactly 10 times.
  for (const v of ["v0", "v1", "v2", "v3"]) {
    assert.equal(plan.combos.filter((c) => c.variant === v).length, 10, v + " runs exactly 10 times");
  }

  // runCampaign dry-run on the REAL command shape (--suite pilot):
  // validates the plan with ZERO inference.
  const out = await runCampaign({
    suite: "pilot", modes: ["oi"], models: ["qwen4-35b"], variants: ["v0", "v1", "v2", "v3"],
    dryRun: true, preflight: false,
  });
  assert.equal(out.dryRun, true, "dry-run mode");
  assert.equal(out.plan.combos.length, 40, "dry-run plan carries the 40 combinations");
  assert.deepEqual(out.completed, [], "dry-run completes ZERO combinations (no inference)");
});

test("P12 config identity: the variant axis is part of the config hash (isolation + resume-aware)", () => {
  const pack = { source: "toolscale", version: "3.2", fingerprint: "fp-test" };
  // Backward compatibility: no variants -> identity.variants is null
  // (the identity/hash of a non-variant plan is UNCHANGED).
  const idNoVar = configIdentity({ models: ["m"], modes: ["oi"], suite: "pilot" }, pack, ["TC-01"]);
  assert.equal(idNoVar.variants, null, "no variant axis -> identity.variants null (backward compatible)");

  // Different variant sets -> DIFFERENT config hashes (results never merge
  // or get reused across variant configurations).
  const idFull = configIdentity({ models: ["qwen4-35b"], modes: ["oi"], variants: ["v0", "v1", "v2", "v3"] }, pack, ["TC-01"]);
  const idPart = configIdentity({ models: ["qwen4-35b"], modes: ["oi"], variants: ["v0", "v1"] }, pack, ["TC-01"]);
  assert.deepEqual(idFull.variants, ["v0", "v1", "v2", "v3"], "variant axis recorded in the identity");
  const hFull = configHash(idFull);
  const hPart = configHash(idPart);
  assert.notEqual(hFull, hPart, "different variant sets -> different config hashes (isolation)");

  // A variant campaign is NEVER confused with a non-variant campaign.
  const hNoVar = configHash(idNoVar);
  assert.notEqual(hFull, hNoVar, "variant campaign != non-variant campaign (different hashes)");

  // Resume-awareness at the dry-run level: the dry-run identity carries the
  // variant axis, and two dry-runs with DIFFERENT variant sets produce
  // DIFFERENT config hashes (so a resumed P12 campaign is keyed by its
  // variants — results never merge across variant configurations).
  return (async () => {
    const full = await runCampaign({
      modes: ["oi"], scenarios: ["TC-01"], models: ["qwen4-35b"], variants: ["v0", "v1", "v2", "v3"],
      dryRun: true, preflight: false,
    });
    const part = await runCampaign({
      modes: ["oi"], scenarios: ["TC-01"], models: ["qwen4-35b"], variants: ["v0", "v1"],
      dryRun: true, preflight: false,
    });
    assert.deepEqual(full.identity.variants, ["v0", "v1", "v2", "v3"], "dry-run identity carries the variant axis");
    assert.notEqual(full.configHash, part.configHash, "dry-run configHash differs by variant set (resume-aware isolation)");
    assert.equal(full.plan.combos.length, 4, "4 combinations for 1 scenario x 4 variants");
    assert.equal(part.plan.combos.length, 2, "2 combinations for 1 scenario x 2 variants");
  })();
});

test("P07-BC04: 4 intentionally different variant results on the same scenario survive aggregation, serialization and resume", () => {
  // BC04 (REV-G-001-26): the four variants of the SAME scenario must NOT
  // overwrite each other in the aggregate, and must survive serialization
  // and resume. Four INTENTIONALLY DIFFERENT statuses on the same scenario.
  const records = {
    "qwen4-35b|oi|v0|TC-14": { key: "qwen4-35b|oi|v0|TC-14", status: "fail" },
    "qwen4-35b|oi|v1|TC-14": { key: "qwen4-35b|oi|v1|TC-14", status: "pass" },
    "qwen4-35b|oi|v2|TC-14": { key: "qwen4-35b|oi|v2|TC-14", status: "partial" },
    "qwen4-35b|oi|v3|TC-14": { key: "qwen4-35b|oi|v3|TC-14", status: "fail" },
  };
  // 1. Aggregation preserves ALL FOUR under the variant dimension.
  const agg = rebuildAggregate(records);
  assert.equal(agg["qwen4-35b"].oi.v0["TC-14"], "fail", "V0 preserved");
  assert.equal(agg["qwen4-35b"].oi.v1["TC-14"], "pass", "V1 preserved (NOT overwritten by another variant)");
  assert.equal(agg["qwen4-35b"].oi.v2["TC-14"], "partial", "V2 preserved");
  assert.equal(agg["qwen4-35b"].oi.v3["TC-14"], "fail", "V3 preserved");
  // 2. Serialization round-trip: all four survive.
  const round = JSON.parse(JSON.stringify(agg));
  assert.deepEqual(round, agg, "the variant-aware aggregate survives serialization");
  assert.equal(round["qwen4-35b"].oi.v1["TC-14"], "pass", "V1 survives serialization");
  // 3. Resume: re-aggregating from the same persisted records is identical.
  const resumed = rebuildAggregate(records);
  assert.deepEqual(resumed, agg, "resume re-aggregation is identical (no drift)");
  // 4. Variant comparisons V1/V0, V2/V0, V3/V0 (+ transition histogram).
  const cmp = computeVariantComparisons(agg);
  const c = cmp["qwen4-35b|oi"];
  assert.ok(c.v1 && c.v2 && c.v3, "comparisons present for v1/v2/v3 vs the v0 baseline");
  assert.equal(c.v1.baseline, "v0", "the baseline is v0");
  // V0=fail, V1=pass -> a recovered scenario (fail->pass).
  assert.equal(c.v1.recovered, 1, "V1 recovered the V0 fail (fail->pass)");
  assert.equal(c.v1.transitions["fail->pass"], 1, "V1 transition fail->pass recorded");
  // V0=fail, V3=fail -> unchanged (fail->fail), no recovery.
  assert.equal(c.v3.recovered, 0, "V3 did not recover (fail->fail)");
  assert.equal(c.v3.transitions["fail->fail"], 1, "V3 transition fail->fail recorded");
  // V0=fail, V2=partial -> fail->partial is NOT a full recovery.
  assert.equal(c.v2.recovered, 0, "V2 fail->partial is not a full recovery");
  assert.equal(c.v2.transitions["fail->partial"], 1, "V2 transition fail->partial recorded");
});

test("P07-BC04-flat: a non-variant campaign keeps the EXACT previous aggregate shape", () => {
  // Backward compatibility: no variant axis -> results[model][mode][scenarioId].
  const records = {
    "qwen4-35b|oi|TC-14": { key: "qwen4-35b|oi|TC-14", status: "pass" },
    "qwen4-35b|raw|TC-14": { key: "qwen4-35b|raw|TC-14", status: "fail" },
  };
  const agg = rebuildAggregate(records);
  assert.equal(agg["qwen4-35b"].oi["TC-14"], "pass", "flat aggregate: oi scenario status");
  assert.equal(agg["qwen4-35b"].raw["TC-14"], "fail", "flat aggregate: raw scenario status");
  // No variant dimension leaked into the flat aggregate.
  assert.equal(typeof agg["qwen4-35b"].oi, "object");
  assert.equal(agg["qwen4-35b"].oi.v0, undefined, "flat aggregate has no variant dimension");
  // Variant comparisons are empty for a flat campaign.
  const cmp = computeVariantComparisons(agg);
  assert.deepEqual(cmp, {}, "no variant comparisons for a flat campaign");
});
