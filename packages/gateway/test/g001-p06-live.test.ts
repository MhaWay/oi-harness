// G-R08-P06 — live wiring and resume-integrity witnesses.
//
// 1. Resume witness: a campaign interrupted mid-way, resumed, produces the
//    SAME aggregate as an equivalent uninterrupted campaign.
// 2. Infrastructure errors are recorded, excluded from comparisons and
//    retryable on resume (never duplicated as valid completions).
// 3. Live provider wiring against an isolated local endpoint (disclosed
//    double): the campaign runs the primary paths RAW/LEGACY/OI against an
//    endpoint external to the runner process.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  runCampaign, loadState,
} from "../../../scripts/tool-eval-campaign.mjs";
import { startStubEndpoint } from "../../../scripts/tool-eval-stub-endpoint.mjs";

const CLI_PREREQ = "/home/mhaway/benchmarks/tool-eval-3.2/.venv/bin/tool-eval-bench";

test("P06 resume witness: interrupted campaign resumes to the identical aggregate", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p06-resume-"));
  try {
    const stateA = join(dir, "state-a.json");
    const stateB = join(dir, "state-b.json");
    const passExecutor = async () => ({ scoring: { status: "pass", points: 2 }, extra: {} });
    const baseOpts = { suite: "pilot" as const, modes: ["raw", "oi"] as const, models: ["m1"], scenario: undefined };
    // Interrupted run: the oi executor aborts on the third combination.
    let seen = 0;
    const interruptExecutor = async () => {
      seen++;
      if (seen === 3) { const err = new Error("interrupted"); (err as any).interrupt = true; throw err; }
      return { scoring: { status: "pass", points: 2 }, extra: {} };
    };
    await assert.rejects(
      runCampaign({ ...baseOpts, scenarios: ["TC-01", "TC-02"], executors: { raw: interruptExecutor, oi: interruptExecutor }, stateFile: stateA }),
      /interrupted/,
    );
    const partial = loadState(stateA);
    assert.ok(partial, "partial state persisted");
    const partialRecords = Object.values(Object.values(partial.configs)[0].records);
    assert.equal(partialRecords.filter((r: any) => r.status === "pass").length, 2, "two combinations completed before interruption");
    assert.equal(partialRecords.filter((r: any) => r.status === "interrupted").length, 1, "the interrupted combination is marked");
    // Resume with a clean executor.
    const resumed = await runCampaign({ ...baseOpts, scenarios: ["TC-01", "TC-02"], executors: { raw: passExecutor, oi: passExecutor }, stateFile: stateA });
    assert.equal(resumed.completed.length, 2, "resume executes only the missing combinations");
    // Equivalent uninterrupted campaign.
    const uninterrupted = await runCampaign({ ...baseOpts, scenarios: ["TC-01", "TC-02"], executors: { raw: passExecutor, oi: passExecutor }, stateFile: stateB });
    assert.deepEqual(resumed.aggregate, uninterrupted.aggregate, "aggregate identical after resume");
    assert.deepEqual(resumed.gainRegression, uninterrupted.gainRegression, "gain/regression identical after resume");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P06 infrastructure errors: recorded, excluded from comparisons, retryable", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p06-infra-"));
  try {
    const stateFile = join(dir, "state.json");
    let firstCall = true;
    const flakyExecutor = async () => {
      if (firstCall) { firstCall = false; throw new Error("transport failure"); }
      return { scoring: { status: "pass", points: 2 }, extra: {} };
    };
    const run1 = await runCampaign({ modes: ["raw"], models: ["m1"], scenarios: ["TC-01"], executors: { raw: flakyExecutor }, stateFile });
    const state = loadState(stateFile);
    const recs = Object.values(state.configs)[0].records;
    assert.equal(recs["m1|raw|TC-01"].status, "error", "infrastructure error recorded");
    assert.equal(run1.aggregate.m1, undefined, "infrastructure errors excluded from the aggregate");
    // Resume retries the errored combination (never duplicated as valid).
    const run2 = await runCampaign({ modes: ["raw"], models: ["m1"], scenarios: ["TC-01"], executors: { raw: flakyExecutor }, stateFile });
    assert.equal(run2.completed.length, 1, "errored combination retried on resume");
    assert.equal(Object.values(loadState(stateFile).configs)[0].records["m1|raw|TC-01"].status, "pass");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P06 live provider requires explicit endpoint and model (no synthetic fallback)", async () => {
  await assert.rejects(
    runCampaign({ modes: ["oi"], models: ["m1"], scenarios: ["TC-01"], provider: "live" }),
    /live provider requires explicit/,
  );
});

test("P06 live wiring: primary paths RAW/LEGACY/OI against an isolated local endpoint", async (t) => {
  if (!existsSync(CLI_PREREQ)) {
    t.skip("Tool-Eval Bench 3.2 CLI prerequisite missing");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "oi-p06-live-"));
  const stub = await startStubEndpoint("stub-model");
  try {
    // The endpoint lives in a separate server instance, external to the
    // runner process; the disclosed double answers the scenario task.
    const out = await runCampaign({
      modes: ["raw", "legacy", "oi"],
      models: ["stub-model"],
      scenarios: ["TC-01"],
      provider: "live",
      baseUrl: stub.url,
      model: "stub-model",
      stateFile: join(dir, "state.json"),
    });
    assert.equal(out.completed.length, 3, "all three primary paths executed live");
    for (const rec of out.completed) {
      assert.equal(rec.metrics.originalStatus, "pass", `${rec.mode} passed against the live endpoint`);
    }
    assert.equal(out.aggregate["stub-model"].raw["TC-01"], "pass");
    assert.equal(out.aggregate["stub-model"].legacy["TC-01"], "pass");
    assert.equal(out.aggregate["stub-model"].oi["TC-01"], "pass");
    // Preflight probe against the live endpoint.
    const { preflightEndpoint } = await import("../../../scripts/tool-eval-campaign.mjs");
    const probe = await preflightEndpoint({ provider: "live", baseUrl: stub.url, model: "stub-model" });
    assert.equal(probe.ok, true);
    assert.equal(probe.modelPresent, true);
  } finally {
    stub.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
