#!/usr/bin/env node
// Re-derives a campaign report from a persisted state file using the
// CURRENT campaign semantics. Zero inference: it reads the persisted
// state and the runtime-only evidence carried by the original report
// (generation parity capture) and rebuilds aggregate, gain/regression
// and sample integrity from the persisted records.
import { readFileSync, writeFileSync } from "node:fs";
import { loadState, rebuildAggregate, computeGainRegression } from "./tool-eval-campaign.mjs";

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : null;
}

const stateFile = arg("--state-file");
const originalReportFile = arg("--original-report");
const outFile = arg("--out");
const explicitHash = arg("--config-hash");
if (!stateFile) {
  console.error("usage: tool-eval-recompute-report.mjs --state-file <path> [--original-report <path>] [--config-hash <hash>] [--out <path>]");
  process.exit(2);
}

const state = loadState(stateFile);
const configs = state?.configs ?? {};
const hashes = Object.keys(configs);
if (hashes.length === 0) {
  console.error("state file contains no configurations");
  process.exit(1);
}
// BENCH-02: the recompute selects the ORIGINAL configuration explicitly.
// Multiple configurations without an explicit selection are refused
// (ambiguity would reintroduce cross-configuration contamination).
let selectedHash;
if (explicitHash) {
  if (!configs[explicitHash]) {
    console.error(`refused: config hash ${explicitHash} not present in the state file (available: ${hashes.join(", ")})`);
    process.exit(1);
  }
  selectedHash = explicitHash;
} else if (hashes.length === 1) {
  selectedHash = hashes[0];
} else {
  console.error(`refused: the state file contains ${hashes.length} configurations (${hashes.join(", ")}); explicit --config-hash required to avoid cross-configuration contamination`);
  process.exit(1);
}
const records = { ...(configs[selectedHash].records ?? {}) };

// BENCH-02: plan verification against the original report — the selected
// configuration must cover exactly the plan's combinations.
if (originalReportFile) {
  const original = JSON.parse(readFileSync(originalReportFile, "utf-8"));
  const planKeys = new Set((original.completed ?? []).map((c) => c.key));
  const recKeys = new Set(Object.keys(records));
  const missing = [...planKeys].filter((k) => !recKeys.has(k));
  const extra = [...recKeys].filter((k) => !planKeys.has(k));
  if (missing.length || extra.length) {
    console.error(`refused: selected configuration does not match the original plan (missing ${missing.length}, extra ${extra.length})`);
    process.exit(1);
  }
}

const original = originalReportFile ? JSON.parse(readFileSync(originalReportFile, "utf-8")) : null;
const planned = original?.sampleIntegrity?.planned ?? Object.keys(records).length;
const selectedConfigs = [selectedHash];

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
const scoredStatuses = ["pass", "partial", "fail"];
const completedValid = Object.values(records).filter((r) => scoredStatuses.includes(r.status)).length;
const partialOutcomes = Object.values(records).filter((r) => r.status === "partial").length;
const scenarioFailures = Object.values(records).filter((r) => r.status === "fail").length;
const infrastructureErrors = Object.values(records).filter((r) => r.status === "error").length;
const interrupted = Object.values(records).filter((r) => r.status === "interrupt").length;
const comparablePairs = Object.values(gainRegression).reduce((acc, g) => acc + (g.comparableScenarios ?? 0), 0);
const status = planned > 0 && completedValid === planned && infrastructureErrors === 0 && interrupted === 0 ? "COMPLETE" : "PARTIAL";

const report = {
  rederived: true,
  note: "Re-derived from persisted records with the corrected campaign semantics (scored completions include partial outcomes; strict pass/fail gain/regression; inference counts from gateway captures where persisted). Zero new inference requests.",
  stateFile,
  configHashes: selectedConfigs,
  configSelection: explicitHash ? "explicit" : "single-configuration",
  planVerified: originalReportFile ? true : "NOT_MEASURED",
  planned,
  completed,
  aggregate,
  gainRegression,
  sampleIntegrity: {
    planned,
    completed: completedValid,
    partialOutcomes,
    scenarioFailures,
    infrastructureErrors,
    interrupted,
    comparablePairs,
    coverage: planned === 0 ? 0 : completedValid / planned,
    status,
  },
  generationParity: original?.generationParity ?? "NOT_MEASURED",
  identity: original?.identity ?? null,
};

const text = JSON.stringify(report, null, 2);
if (outFile) writeFileSync(outFile, text);
else console.log(text);
console.error(`recomputed: planned=${planned} completed=${completedValid} partial=${partialOutcomes} fail=${scenarioFailures} error=${infrastructureErrors} coverage=${(report.sampleIntegrity.coverage).toFixed(2)} status=${status}`);
