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
if (!stateFile) {
  console.error("usage: tool-eval-recompute-report.mjs --state-file <path> [--original-report <path>] [--out <path>]");
  process.exit(2);
}

const state = loadState(stateFile);
const configs = state?.configs ?? {};
const hashes = Object.keys(configs);
if (hashes.length === 0) {
  console.error("state file contains no configurations");
  process.exit(1);
}
// Union of records across configurations (a pilot state file holds the
// records of its own campaign configuration).
const records = {};
for (const h of hashes) Object.assign(records, configs[h].records ?? {});

const original = originalReportFile ? JSON.parse(readFileSync(originalReportFile, "utf-8")) : null;
const planned = original?.sampleIntegrity?.planned ?? Object.keys(records).length;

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
  configHashes: hashes,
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
