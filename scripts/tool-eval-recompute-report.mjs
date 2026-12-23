#!/usr/bin/env node
// Re-derives a campaign report from a persisted state file using the
// CURRENT campaign semantics. Zero inference: it reads the persisted
// state and the runtime-only evidence carried by the original report
// (generation parity capture) and rebuilds aggregate, gain/regression
// and sample integrity from the persisted records.
//
// P10-BC02: NO import-time side effects — the executable flow runs only
// when this file is the process entry point (main guard). Importing the
// module for tests/library use never reads argv, never writes output.
//
// BENCH-02 (REV-G-001-21): WITHOUT the original report the plan is NOT
// verifiable — `planned` is reported as NOT_MEASURED and the status as
// INDETERMINATE (never COMPLETE): a record-count-derived plan would let
// an interrupted campaign appear complete. WITH the original report the
// plan comes from the original sampleIntegrity, the comparison against
// original.completed (plan keys) is reported SEPARATELY from the
// comparison against the expected plan (planned vs completedValid).
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { loadState, rebuildAggregate, computeGainRegression, computeVariantComparisons } from "./tool-eval-campaign.mjs";

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : null;
}

/** A refusal carries an explicit exit code (2 = usage, 1 = refusal). */
export class RecomputeRefusal extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.name = "RecomputeRefusal";
    this.exitCode = exitCode;
  }
}

/**
 * Pure re-derivation. Throws RecomputeRefusal on refusals; returns the
 * report object on success. NO process exit, NO stdout/stderr side
 * effects — the CLI wrapper below owns those.
 */
export function recomputeFromState({ stateFile, originalReportFile = null, explicitHash = null }) {
  if (!stateFile) {
    throw new RecomputeRefusal("usage: tool-eval-recompute-report.mjs --state-file <path> [--original-report <path>] [--config-hash <hash>] [--out <path>]", 2);
  }
  const state = loadState(stateFile);
  const configs = state?.configs ?? {};
  const hashes = Object.keys(configs);
  if (hashes.length === 0) {
    throw new RecomputeRefusal("state file contains no configurations");
  }
  // BENCH-02: the recompute selects the ORIGINAL configuration explicitly.
  // Multiple configurations without an explicit selection are refused
  // (ambiguity would reintroduce cross-configuration contamination).
  let selectedHash;
  if (explicitHash) {
    if (!configs[explicitHash]) {
      throw new RecomputeRefusal(`refused: config hash ${explicitHash} not present in the state file (available: ${hashes.join(", ")})`);
    }
    selectedHash = explicitHash;
  } else if (hashes.length === 1) {
    selectedHash = hashes[0];
  } else {
    throw new RecomputeRefusal(`refused: the state file contains ${hashes.length} configurations (${hashes.join(", ")}); explicit --config-hash required to avoid cross-configuration contamination`);
  }
  const records = { ...(configs[selectedHash].records ?? {}) };

  const original = originalReportFile ? JSON.parse(readFileSync(originalReportFile, "utf-8")) : null;

  // BENCH-02: plan verification against the original report — the selected
  // configuration must cover exactly the plan's combinations. This is the
  // comparison against original.completed (the plan's ACTUAL combination
  // list), reported separately from the comparison against the expected
  // plan (planned count vs completedValid).
  let comparisonToOriginalCompleted = null;
  if (original) {
    const planKeys = new Set((original.completed ?? []).map((c) => c.key));
    const recKeys = new Set(Object.keys(records));
    const missing = [...planKeys].filter((k) => !recKeys.has(k));
    const extra = [...recKeys].filter((k) => !planKeys.has(k));
    if (missing.length || extra.length) {
      throw new RecomputeRefusal(`refused: selected configuration does not match the original plan (missing ${missing.length}, extra ${extra.length})`);
    }
    comparisonToOriginalCompleted = { match: true, missing: 0, extra: 0 };
  }

  // BENCH-02 (REV-G-001-21): the expected plan is verifiable ONLY from the
  // original report. Without it, `planned` is NOT_MEASURED and the status
  // INDETERMINATE — a record-count-derived plan would let an interrupted
  // campaign (fewer records than planned) appear COMPLETE.
  const plannedVerifiable = Boolean(original?.sampleIntegrity && typeof original.sampleIntegrity.planned === "number");
  const planned = plannedVerifiable ? original.sampleIntegrity.planned : "NOT_MEASURED";

  // Derive the inference count for LEGACY/OI records persisted before the
  // capture-count instrumentation: 1 (first pertinent inference) + the
  // count of subsequent inferences captured at the gateway. RAW per-request
  // counts were not persisted and stay NOT_MEASURED (disclosed).
  const completed = Object.values(records).map((rec) => {
    const metrics = { ...(rec.metrics ?? {}) };
    if (metrics.inferenceCount === undefined || metrics.inferenceCount === "NOT_MEASURED") {
      const sub = metrics.subsequentInferenceStats;
      if (sub && typeof sub.count === "number") metrics.inferenceCount = 1 + sub.count;
    }
    return { ...rec, metrics };
  });

  const aggregate = rebuildAggregate(records);
  const gainRegression = computeGainRegression(aggregate);
  // Aligned with the live campaign report: the offline reconstruction ALSO
  // preserves the variant comparisons (V1/V0, V2/V0, V3/V0, V3/V1, V3/V2)
  // so a re-derived report carries the same per-variant attribution.
  const variantComparisons = computeVariantComparisons(aggregate);
  const scoredStatuses = ["pass", "partial", "fail"];
  const completedValid = Object.values(records).filter((r) => scoredStatuses.includes(r.status)).length;
  const partialOutcomes = Object.values(records).filter((r) => r.status === "partial").length;
  const scenarioFailures = Object.values(records).filter((r) => r.status === "fail").length;
  const infrastructureErrors = Object.values(records).filter((r) => r.status === "error").length;
  const interrupted = Object.values(records).filter((r) => r.status === "interrupt").length;
  const comparablePairs = Object.values(gainRegression).reduce((acc, g) => acc + (g.comparableScenarios ?? 0), 0);
  const comparisonToExpectedPlan = plannedVerifiable
    ? { planned, completedValid, match: completedValid === planned }
    : "NOT_MEASURED";
  const status = !plannedVerifiable
    ? "INDETERMINATE"
    : planned > 0 && completedValid === planned && infrastructureErrors === 0 && interrupted === 0
      ? "COMPLETE"
      : "PARTIAL";

  return {
    rederived: true,
    note: "Re-derived from persisted records with the corrected campaign semantics (scored completions include partial outcomes; strict pass/fail gain/regression; inference counts from gateway captures where persisted). Zero new inference requests. BENCH-02: the expected plan is verifiable only from the original report; without it the status is INDETERMINATE.",
    stateFile,
    configHashes: [selectedHash],
    configSelection: explicitHash ? "explicit" : "single-configuration",
    planVerified: original ? true : "NOT_MEASURED",
    planSource: plannedVerifiable ? "original-report" : "NOT_MEASURED",
    comparisonToOriginalCompleted,
    comparisonToExpectedPlan,
    planned,
    completed,
    aggregate,
    gainRegression,
    variantComparisons,
    sampleIntegrity: {
      planned,
      completed: completedValid,
      partialOutcomes,
      scenarioFailures,
      infrastructureErrors,
      interrupted,
      comparablePairs,
      coverage: plannedVerifiable && planned > 0 ? completedValid / planned : "NOT_MEASURED",
      status,
    },
    generationParity: original?.generationParity ?? "NOT_MEASURED",
    identity: original?.identity ?? null,
  };
}

// P10-BC02: main guard — the executable flow runs ONLY as the process
// entry point. Importing this module never executes the flow.
const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  try {
    const report = recomputeFromState({
      stateFile: arg("--state-file"),
      originalReportFile: arg("--original-report"),
      explicitHash: arg("--config-hash"),
    });
    const text = JSON.stringify(report, null, 2);
    const outFile = arg("--out");
    if (outFile) writeFileSync(outFile, text);
    else console.log(text);
    console.error(`recomputed: planned=${report.sampleIntegrity.planned} completed=${report.sampleIntegrity.completed} partial=${report.sampleIntegrity.partialOutcomes} fail=${report.sampleIntegrity.scenarioFailures} error=${report.sampleIntegrity.infrastructureErrors} coverage=${typeof report.sampleIntegrity.coverage === "number" ? report.sampleIntegrity.coverage.toFixed(2) : report.sampleIntegrity.coverage} status=${report.sampleIntegrity.status}`);
  } catch (err) {
    if (err instanceof RecomputeRefusal) {
      console.error(err.message);
      process.exit(err.exitCode);
    }
    throw err;
  }
}
