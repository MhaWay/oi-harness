// G-R08-P05 — campaign runner offline preflight witness.
//
// Pure orchestration checks: plan building, pilot group balance, resume
// skipping, dry-run isolation and Recovery Gain / Regression Rate
// semantics (null denominator classified as not measurable). No external
// service is touched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PILOT_SCENARIOS, buildPlan, computeGainRegression, configHash, runCampaign,
} from "../../../scripts/tool-eval-campaign.mjs";

test("P05 plan: pilot has ten scenarios balanced two per group; full suite covers the registry", () => {
  const pilot = buildPlan({ suite: "pilot" });
  assert.equal(pilot.scenarioCount, 10);
  assert.equal(pilot.combos.length, 30);
  const groups = new Map<string, number>();
  for (const p of PILOT_SCENARIOS) groups.set(p.group, (groups.get(p.group) ?? 0) + 1);
  assert.equal(groups.size, 5);
  for (const count of groups.values()) assert.equal(count, 2);
  const full = buildPlan({ suite: "full" });
  assert.equal(full.scenarioCount, 69);
});

test("P05 dry-run never executes; resume skips completed combinations", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p05-"));
  try {
    let calls = 0;
    const executor = async () => { calls++; return { scoring: { status: "pass", points: 2 } }; };
    const executors = { raw: executor, legacy: executor, oi: executor };
    const stateFile = join(dir, "state.json");
    const first = await runCampaign({ suite: "pilot", modes: ["oi"], models: ["m1"], executors, stateFile });
    assert.equal(calls, 10);
    assert.equal(first.completed.length, 10);
    const second = await runCampaign({ suite: "pilot", modes: ["oi"], models: ["m1"], executors, stateFile });
    assert.equal(calls, 10, "resume must not re-execute completed combinations");
    assert.equal(second.completed.length, 0);
    const dry = await runCampaign({ suite: "pilot", modes: ["oi"], models: ["m1"], executors, dryRun: true });
    assert.equal(calls, 10, "dry-run must not execute");
    assert.equal(dry.dryRun, true);
    assert.ok(dry.plan.combos.length > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P05 metrics: Recovery Gain and Regression Rate with null denominator NOT_MEASURED", () => {
  const results = {
    m1: { raw: { "TC-01": "fail", "TC-02": "fail" }, oi: { "TC-01": "pass", "TC-02": "fail" } },
    m2: { raw: { "TC-01": "pass" }, oi: { "TC-01": "fail" } },
    m3: { raw: {}, oi: {} },
  };
  const out = computeGainRegression(results);
  assert.equal(out.m1.recoveryGain, 0.5);
  assert.equal(out.m1.regressionRate, "NOT_MEASURED");
  assert.equal(out.m2.recoveryGain, "NOT_MEASURED");
  assert.equal(out.m2.regressionRate, 1);
  assert.equal(out.m3.recoveryGain, "NOT_MEASURED");
  assert.equal(out.m3.regressionRate, "NOT_MEASURED");
  assert.equal(configHash(buildPlan({ suite: "pilot" })), configHash(buildPlan({ suite: "pilot" })));
});
