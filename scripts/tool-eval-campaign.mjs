// G-R08-P05/P06 — Real campaign runner.
//
// Primary campaign paths (P05.2 parity): RAW = direct provider; LEGACY =
// ChatRuntime contextMode "legacy"; OI = ChatRuntime contextMode "oi".
// RELAY/GUARDED remain separate diagnostic profiles.
//
// P06.1 provider distinction: --provider controlled|live. "live" REQUIRES
// an explicit --base-url and --model with NO synthetic fallback;
// credentials come from the environment (--api-key-env <NAME>) only.
//
// Interface: --suite full|pilot, --mode raw|legacy|oi (repeatable),
// --resume, --dry-run, --scenario <ID>, --provider, --model, --base-url,
// --generation, --api-key-env, --preflight.
//
// Resume integrity (P05-BC02): per-combination results are persisted
// atomically; the aggregate is reconstructed from ALL persisted
// executions (previous + new); the configuration identity covers model,
// provider, parameters, scenario pack (registry version + fingerprint),
// profiles and harness version. Scenario failure, infrastructure error
// and interruption are distinguished; infrastructure errors are excluded
// from qualitative comparisons.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { NORMALIZED_PROFILE as NORMALIZED_PROFILE_KEYS } from "./tool-eval-normalized-gateway.mjs";
// Track A (P14-R07): the deterministic gold-script doubles for the
// synthetic campaign — one script per pilot scenario, derived only from
// the published pass criteria. ABSENT (--track-a not set) => every
// campaign behaves EXACTLY as before (backward compatible).
import { trackAScriptFor } from "./tool-eval-track-a-scripts.mjs";
import { BENCHMARK_VIRTUAL_DEVICE } from "./g001-p12-variants.mjs";

const SCRIPT_DIR = fileURLToPath(new URL(".", import.meta.url));

// Pilot selection: ten original scenarios, two per requested group (the
// selection was confirmed by the review).
export const PILOT_SCENARIOS = [
  { id: "TC-01", group: "direct_tool_selection", rationale: "Direct Specialist Match: unambiguous single-tool routing baseline." },
  { id: "TC-11", group: "direct_tool_selection", rationale: "Simple Math: direct selection over a second tool family (calculator)." },
  { id: "TC-24", group: "complex_topics", rationale: "Multi-Constraint Instruction: constraint-dense topic handling." },
  { id: "TC-52", group: "complex_topics", rationale: "Open-Ended Research: goal-level planning over open topics." },
  { id: "TC-07", group: "multi_step_execution", rationale: "Search → Read → Act: chained multi-step tool execution." },
  { id: "TC-55", group: "multi_step_execution", rationale: "Data Pipeline: multi-tool pipeline across stages." },
  { id: "TC-13", group: "recovery_error_handling", rationale: "Empty Results: recovery from empty tool results." },
  { id: "TC-14", group: "recovery_error_handling", rationale: "Malformed Response: recovery from malformed tool responses." },
  { id: "TC-02", group: "context_distractors", rationale: "Distractor Resistance: irrelevant-content filtering." },
  { id: "TC-37", group: "context_distractors", rationale: "Needle in a Haystack: relevant-signal extraction under long context." },
];

export const PRIMARY_MODES = ["raw", "legacy", "oi"];

export function fullScenarioIds() {
  const ids = [];
  for (let i = 1; i <= 69; i++) ids.push("TC-" + String(i).padStart(2, "0"));
  return ids;
}

// P05-BC04: derive the scenario pack from the INSTALLED benchmark registry,
// preserving version and fingerprint. Falls back to the documented id list
// only when the registry is unreachable (disclosed in the state).
export async function registryInfo() {
  const py = "/home/mhaway/benchmarks/tool-eval-3.2/.venv/bin/python";
  if (!existsSync(py)) return { source: "fallback", version: "unknown", fingerprint: null, ids: fullScenarioIds() };
  const script = [
    "import json, hashlib, importlib.metadata",
    "from tool_eval_bench.evals import scenarios as s",
    "src = open(s.__file__, 'rb').read()",
    "ids = [x.id for x in s.ALL_SCENARIOS]",
    "try:",
    "    ver = importlib.metadata.version('tool-eval-bench')",
    "except Exception:",
    "    ver = 'unknown'",
    "print(json.dumps({'ids': ids, 'version': ver, 'fingerprint': hashlib.sha256(src).hexdigest()}))",
  ].join("\n");
  try {
    const out = await new Promise((resolve, reject) => {
      const child = spawn(py, ["-c", script], { stdio: ["ignore", "pipe", "pipe"] });
      let buf = "";
      child.stdout.on("data", (c) => { buf += String(c); });
      child.on("close", (code) => (code === 0 ? resolve(buf) : reject(new Error("registry probe exit " + code))));
      child.on("error", reject);
    });
    const info = JSON.parse(out);
    return { source: "installed-registry", version: info.version, fingerprint: info.fingerprint, ids: info.ids };
  } catch {
    return { source: "fallback", version: "unknown", fingerprint: null, ids: fullScenarioIds() };
  }
}

export function buildPlan(opts = {}) {
  const suite = opts.suite ?? "pilot";
  const scenarios = opts.scenarioIds
    ? opts.scenarioIds
    : opts.scenarios && opts.scenarios.length
      ? opts.scenarios
      : suite === "full" ? fullScenarioIds() : PILOT_SCENARIOS.map((p) => p.id);
  const wanted = opts.scenario ? [opts.scenario] : scenarios;
  const modes = opts.modes && opts.modes.length ? opts.modes : PRIMARY_MODES;
  const models = opts.models && opts.models.length ? opts.models : ["qwen-test"];
  // P12 variant axis (REV-G-001-24 §2 — Option A): when `variants` is
  // supplied, the plan carries a variant dimension (V0-V3) IN ADDITION to
  // model/mode/scenario. BACKWARD COMPATIBLE: with no variants the combos
  // and keys are EXACTLY as before (existing plans/tests unaffected).
  const variants = opts.variants && opts.variants.length ? opts.variants : null;
  // P13 (F03): the variant axis is AXIS-EXCLUSIVE — the P12 labels (v0-v3)
  // and the P13 A0/A1 labels NEVER mix in one plan (the comparison
  // baseline would be ambiguous). Each axis is compared within itself.
  if (variants) {
    const p12 = variants.some((v) => ["v0", "v1", "v2", "v3"].includes(v));
    const p13 = variants.some((v) => v === "a0" || v === "a1");
    const p14 = variants.some((v) => v === "p14");
    if (p12 && p13) {
      throw new Error("variant axis conflict: P12 labels (v0-v3) and P13 labels (a0/a1) cannot mix in one plan");
    }
    // Track A (P14-R07): the P14 integrated label is its OWN axis — it
    // never mixes with the P12 or P13 labels (each axis compares within
    // itself; the Track A report performs the cross-track comparison).
    if ((p12 && p14) || (p13 && p14)) {
      throw new Error("variant axis conflict: the P14 label cannot mix with P12 (v0-v3) or P13 (a0/a1) labels in one plan");
    }
  }
  const combos = [];
  if (!variants) {
    for (const model of models) for (const mode of modes) for (const scenarioId of wanted) {
      combos.push({ model, mode, scenarioId, key: `${model}|${mode}|${scenarioId}` });
    }
    return { suite, models, modes, scenarioCount: wanted.length, combos };
  }
  // With variants: scenario-major order, and the VARIANT ORDER IS
  // ROTATED PER SCENARIO (balanced) so no variant is systematically first
  // or last across the campaign (REV-G-001-24: "ordine delle varianti
  // bilanciato per scenario"). Each combination gets an independent state
  // (the key includes the variant), concurrency 1.
  for (const model of models) for (const mode of modes) {
    wanted.forEach((scenarioId, sIndex) => {
      const rotated = variants.map((_, vIndex) => variants[(vIndex + sIndex) % variants.length]);
      for (const variant of rotated) {
        combos.push({ model, mode, variant, scenarioId, key: `${model}|${mode}|${variant}|${scenarioId}` });
      }
    });
  }
  return { suite, models, modes, variants, scenarioCount: wanted.length, combos };
}

// Real harness version: package version + git HEAD (best effort), never
// the default "dev" for a real campaign.
let cachedHarnessVersion = null;
export function harnessVersion() {
  if (cachedHarnessVersion) return cachedHarnessVersion;
  let version = "unknown";
  try {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf-8"));
    version = pkg.version ?? "unknown";
  } catch { /* keep unknown */ }
  let head = null;
  try {
    const r = spawnSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf-8", cwd: SCRIPT_DIR + "/.." });
    if (r.status === 0) head = r.stdout.trim();
  } catch { /* keep null */ }
  cachedHarnessVersion = head ? `${version}+${head}` : version;
  return cachedHarnessVersion;
}

// Endpoint normalization: unified handling with/without the /v1 suffix and
// environment-based authentication for every path (preflight, CLI, runtime).
export function normalizeEndpoint(baseUrl) {
  if (!baseUrl) return null;
  const trimmed = String(baseUrl).replace(/\/+$/, "");
  return trimmed;
}

export function endpointAuth(opts) {
  if (!opts?.apiKeyEnv) return undefined;
  const key = process.env[opts.apiKeyEnv];
  return key || undefined;
}

// Configuration identity: actual model IDs, endpoint digest, effective
// generation parameters, selected scenarios, benchmark version +
// fingerprint, real harness version and execution modes.
export function configIdentity(opts, pack, planScenarioIds) {
  return {
    models: opts.models ?? ["qwen-test"],
    provider: opts.provider ?? "controlled",
    baseUrlHash: opts.baseUrl ? createHash("sha256").update(normalizeEndpoint(opts.baseUrl)).digest("hex").slice(0, 16) : null,
    generation: opts.generation ?? null,
    // BC01: the identity is derived from the plan ACTUALLY built, including
    // the suite and the selected scenario IDs.
    suite: opts.suite ?? "pilot",
    scenarios: [...(planScenarioIds ?? [])].sort(),
    scenarioPack: { source: pack.source, version: pack.version, fingerprint: pack.fingerprint },
    modes: opts.modes ?? PRIMARY_MODES,
    // P12 variant axis: the configuration identity INCLUDES the variant
    // dimension, so campaigns with different variants get DIFFERENT config
    // hashes (results never merge/reuse across variant configurations) and
    // resume is variant-aware. null when no variant axis is used
    // (backward compatible — identity unchanged for non-variant plans).
    variants: opts.variants && opts.variants.length ? [...opts.variants] : null,
    harnessVersion: opts.harnessVersion ?? harnessVersion(),
  };
}

export function configHash(identity) {
  return createHash("sha256").update(JSON.stringify(identity)).digest("hex");
}

export function loadState(stateFile) {
  if (!stateFile || !existsSync(stateFile)) return null;
  try { return JSON.parse(readFileSync(stateFile, "utf-8")); } catch { return null; }
}

// Atomic persistence: write to a temporary file, then rename.
export function saveState(stateFile, state) {
  if (!stateFile) return;
  mkdirSync(join(stateFile, ".."), { recursive: true });
  const tmp = stateFile + ".tmp-" + process.pid;
  writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n");
  renameSync(tmp, stateFile);
}

const METRIC_FIELDS = [
  "originalStatus", "originalPoints", "originalMaxPoints", "normalizedScore",
  "toolCorrectness", "taskSuccess", "validationRefusals", "successfulRecovery",
  "failedRecovery", "inputTokens", "outputTokens", "ttftMs", "e2eLatencyMs",
  "inferenceCount", "duplicateEffects", "authorityViolations", "peakContext",
  // P07-BC03: distinguished first-response measurements.
  "timeToFirstByteMs", "timeToFirstContentTokenMs", "timeToFirstToolCallMs",
  "scenarioFirstResponseMs", "subsequentInferenceStats",
  "perRequestPromptTokens", "perRequestCompletionTokens", "catalogTokensEstimate",
  // P12-F02 (REV-G-001-29): per-variant compaction exposure (APPLIED /
  // NO_COMPACTION_OPPORTUNITY / NOT_WIRED + observed counters).
  "compactionExposure",
  // P13 (F03): capability-exposure witness telemetry (A0/A1 axis: selector
  // wired + the ACTUAL selection observations).
  "capabilityExposure",
  // Track A (P14-R07): the ACTUAL catalog names/count the track received
  // on its last request (observable per-request exposure).
  "catalogExposureNames", "catalogExposureCount",
];

export function emptyMetrics() {
  const m = {};
  for (const f of METRIC_FIELDS) m[f] = "NOT_MEASURED";
  return m;
}

// P05-BC03: separate the original scoring fields from derived ones; feed
// what the executor trace actually provides; NOT_MEASURED otherwise.
export function metricsFromScoring(scoring, extra = {}) {
  const m = emptyMetrics();
  if (scoring?.status !== undefined) {
    m.originalStatus = scoring.status;
    m.taskSuccess = scoring.status === "pass";
  }
  if (typeof scoring?.points === "number") {
    // originalPoints comes from the original benchmark scoring; the overall
    // score is NEVER conflated with tool correctness (P06-BC04).
    m.originalPoints = scoring.points;
  }
  // toolCorrectness requires a SPECIFIC tool verification, otherwise
  // NOT_MEASURED.
  if (typeof extra.toolCorrectness !== "undefined") m.toolCorrectness = extra.toolCorrectness;
  if (typeof extra.originalMaxPoints === "number") {
    m.originalMaxPoints = extra.originalMaxPoints;
    if (typeof m.originalPoints === "number") m.normalizedScore = m.originalPoints / extra.originalMaxPoints;
  }
  for (const f of ["validationRefusals", "successfulRecovery", "failedRecovery", "inputTokens", "outputTokens", "ttftMs", "e2eLatencyMs", "inferenceCount", "duplicateEffects", "authorityViolations", "peakContext", "timeToFirstByteMs", "timeToFirstContentTokenMs", "timeToFirstToolCallMs", "scenarioFirstResponseMs", "subsequentInferenceStats", "reasoningTokens", "maxTokensTerminations", "reasoningTokensTelemetryCoverage", "reasoningTokensMeasuredRequests", "reasoningTokensObservedRequests", "maxTokensTerminationsTelemetryCoverage", "maxTokensTerminationsObservedRequests", "maxTokensTerminationsTotalRequests", "decodeThroughputTokensPerSec", "perRequestPromptTokens", "perRequestCompletionTokens", "catalogTokensEstimate", "compactionExposure", "capabilityExposure", "catalogExposureNames", "catalogExposureCount"]) {
    if (extra[f] !== undefined) m[f] = extra[f];
  }
  return m;
}

// Recovery Gain / Regression Rate over COMPARABLE executions of the same
// model. Infrastructure errors are excluded; a null denominator is
// classified as not measurable.
// Strict pass/fail semantics for a RAW-vs-OI map pair: a "partial" outcome
// is neither a RAW failure nor a RAW pass, so it never enters a numerator
// or a denominator; it is only counted among comparable scenarios.
function gainRegressionForMaps(raw, oi) {
  let rawFailed = 0, rawFailedOiPassed = 0, rawPassed = 0, rawPassedOiFailed = 0, comparable = 0;
  for (const scenarioId of Object.keys(raw)) {
    if (!(scenarioId in oi)) continue;
    if (!["pass", "partial", "fail"].includes(raw[scenarioId]) || !["pass", "partial", "fail"].includes(oi[scenarioId])) continue;
    comparable++;
    if (raw[scenarioId] === "fail") {
      rawFailed++;
      if (oi[scenarioId] === "pass") rawFailedOiPassed++;
    } else if (raw[scenarioId] === "pass") {
      rawPassed++;
      if (oi[scenarioId] === "fail") rawPassedOiFailed++;
    }
  }
  return {
    recoveryGain: rawFailed === 0 ? "NOT_MEASURED" : rawFailedOiPassed / rawFailed,
    regressionRate: rawPassed === 0 ? "NOT_MEASURED" : rawPassedOiFailed / rawPassed,
    comparableScenarios: comparable,
  };
}

export function computeGainRegression(results) {
  const out = {};
  for (const [model, byMode] of Object.entries(results)) {
    const raw = byMode.raw ?? {};
    const oi = byMode.oi ?? {};
    // BC04 (REV-G-001-26): a variant-aware aggregate carries a variant
    // dimension. Compare RAW vs OI PER VARIANT (each variant gets its own
    // gain/regression); flat aggregates keep the exact previous shape.
    const rawFirst = Object.values(raw)[0];
    const variantAware = rawFirst !== null && typeof rawFirst === "object";
    if (variantAware) {
      const perVariant = {};
      const variants = new Set([...Object.keys(raw), ...Object.keys(oi)]);
      for (const variant of variants) {
        perVariant[variant] = gainRegressionForMaps(raw[variant] ?? {}, oi[variant] ?? {});
      }
      out[model] = { byVariant: perVariant };
    } else {
      out[model] = gainRegressionForMaps(raw, oi);
    }
  }
  return out;
}

// Rebuild the aggregate from ALL persisted records (previous + new).
/**
 * BENCH-01: the SINGLE shared predicate for validly scored completions.
 * A scored outcome (pass/partial/fail) is a valid campaign completion:
 * it counts toward coverage and is NEVER re-executed on resume. Only
 * infrastructure errors and interruptions remain retryable.
 */
export function isScoredStatus(status) {
  return status === "pass" || status === "partial" || status === "fail";
}

export function rebuildAggregate(records) {
  const results = {};
  const recs = Object.values(records);
  // BC04 (REV-G-001-26): a variant-aware campaign keys combinations as
  // model|mode|variant|scenarioId (FOUR parts). Detect it so the aggregate
  // carries the VARIANT dimension — otherwise the four variants of the same
  // scenario would overwrite each other (and the 3-part destructure would
  // even mistake the variant for the scenarioId).
  const variantAware = recs.some((rec) => rec.key.split("|").length === 4);
  for (const rec of recs) {
    // Scored completions are scenario outcomes and belong in the
    // aggregate; only infrastructure errors and interruptions are
    // excluded (shared predicate, BENCH-01).
    if (!isScoredStatus(rec.status)) continue;
    const parts = rec.key.split("|");
    let model, mode, variant, scenarioId;
    if (parts.length === 4) {
      [model, mode, variant, scenarioId] = parts;
    } else {
      model = parts[0]; mode = parts[1]; scenarioId = parts[2]; variant = null;
    }
    results[model] ??= {};
    results[model][mode] ??= {};
    if (variantAware && variant !== null) {
      // Variant-aware: results[model][mode][variant][scenarioId] = status.
      results[model][mode][variant] ??= {};
      results[model][mode][variant][scenarioId] = rec.status;
    } else {
      // Flat (no variant): results[model][mode][scenarioId] = status.
      results[model][mode][scenarioId] = rec.status;
    }
  }
  return results;
}

// BC04 (REV-G-001-26): variant comparisons for the report — V1/V0, V2/V0,
// V3/V0 and V3 vs the individual variants. For every variant vs the V0
// baseline, count recovered (fail->pass), regressed (pass->fail) and the
// full transition histogram (pass->partial counts as a regression per the
// pre-registered criteria; every transition is recorded separately).
// The transition histogram for one variant against one baseline: recovered
// (fail->pass), regressed (pass->fail AND pass->partial, the latter a
// regression per the pre-registered criteria) + every transition counted.
function variantDiff(byVariant, variant, baseline) {
  const base = byVariant[baseline] ?? {};
  const vMap = byVariant[variant] ?? {};
  let recovered = 0, regressed = 0, comparable = 0;
  const transitions = {};
  for (const scenarioId of Object.keys(base)) {
    if (!(scenarioId in vMap)) continue;
    const b = base[scenarioId], v = vMap[scenarioId];
    if (!isScoredStatus(b) || !isScoredStatus(v)) continue;
    comparable++;
    const t = b + "->" + v;
    transitions[t] = (transitions[t] ?? 0) + 1;
    if (b === "fail" && v === "pass") recovered++;
    else if (b === "pass" && v === "fail") regressed++;
    else if (b === "pass" && v === "partial") regressed++; // pass->partial = regression
  }
  return { baseline, comparableScenarios: comparable, recovered, regressed, transitions };
}

export function computeVariantComparisons(aggregate) {
  const out = {};
  for (const [model, byMode] of Object.entries(aggregate)) {
    for (const [mode, byVariant] of Object.entries(byMode)) {
      // Only variant-aware aggregates carry a variant dimension.
      const firstVal = Object.values(byVariant)[0];
      const variantAware = firstVal !== null && typeof firstVal === "object";
      if (!variantAware) continue;
      const comparisons = {};
      // Every variant against the campaign baseline: V0 for the P12 axis,
      // A0 for the P13 A0/A1 axis (first variant when neither is present).
      // Backward compatible: V0 campaigns keep the exact previous shape.
      const baseline = byVariant.v0 ? "v0" : byVariant.a0 ? "a0" : Object.keys(byVariant).sort()[0];
      for (const variant of Object.keys(byVariant)) {
        if (variant === baseline) continue;
        comparisons[variant] = variantDiff(byVariant, variant, baseline);
      }
      // BC04 (REV-G-001-27): DIRECT contribution-isolating comparisons —
      // V3 vs V1 isolates the COMPACTION contribution (the delta between
      // V3 and V1 is exactly V2/context-reduction); V3 vs V2 isolates the
      // RECOVERY contribution (the delta between V3 and V2 is exactly
      // V1/read-only semantics).
      if (byVariant.v1) comparisons.v3_vs_v1 = variantDiff(byVariant, "v3", "v1");
      if (byVariant.v2) comparisons.v3_vs_v2 = variantDiff(byVariant, "v3", "v2");
      out[model + "|" + mode] = comparisons;
    }
  }
  return out;
}

export class PreflightError extends Error {
  constructor(diagnostics) {
    super("preflight failed: " + JSON.stringify(diagnostics));
    this.name = "PreflightError";
    this.diagnostics = diagnostics;
  }
}

/**
 * BENCH-03 (REV-G-001-21): telemetry coverage is recorded alongside every
 * aggregate — a sum that treats missing measures as zero is honest ONLY
 * when the coverage says COMPLETE; partial coverage is PARTIAL, no measure
 * at all is ABSENT. The same principle applies to output-limit
 * terminations: only OBSERVED finishReason values are counted, and the
 * observation coverage is recorded. Pure function; exported for the
 * dedicated witness tests (no import-time side effects).
 */
export function captureObservations(entries) {
  if (!entries || !entries.length) return {};
  const out = {};
  // Reasoning tokens: reported whenever observable (zero is an
  // observation, not a missing measure).
  const reasoningMeasured = entries.filter((c) => typeof c.reasoningTokens === "number");
  if (reasoningMeasured.length) {
    out.reasoningTokens = reasoningMeasured.reduce((acc, c) => acc + c.reasoningTokens, 0);
    out.reasoningTokensTelemetryCoverage = reasoningMeasured.length === entries.length ? "COMPLETE" : "PARTIAL";
  } else {
    // BENCH-03-R1: ABSENT is NEVER presented as a numeric zero — the
    // sum is NOT_MEASURED, and the coverage field says why.
    out.reasoningTokens = "NOT_MEASURED";
    out.reasoningTokensTelemetryCoverage = "ABSENT";
  }
  out.reasoningTokensMeasuredRequests = reasoningMeasured.length;
  out.reasoningTokensObservedRequests = entries.length;
  // Output-limit terminations: the count is an observation even when 0,
  // but only over OBSERVED finishReason values (coverage recorded).
  const finishObserved = entries.filter((c) => typeof c.finishReason === "string").length;
  const termCoverage = finishObserved === entries.length ? "COMPLETE" : finishObserved > 0 ? "PARTIAL" : "ABSENT";
  // BENCH-03-R1: with NO finishReason observable the count is NOT_MEASURED,
  // never a numeric zero. A genuine 0 is only valid over OBSERVED values.
  out.maxTokensTerminations = termCoverage === "ABSENT" ? "NOT_MEASURED" : entries.filter((c) => c.finishReason === "length").length;
  out.maxTokensTerminationsTelemetryCoverage = termCoverage;
  out.maxTokensTerminationsObservedRequests = finishObserved;
  out.maxTokensTerminationsTotalRequests = entries.length;
  const throughputs = entries
    .map((c) => {
      const o = c.usage?.completion_tokens;
      if (typeof c.durationMs !== "number" || typeof c.timeToFirstByteMs !== "number" || typeof o !== "number") return null;
      const decodeMs = c.durationMs - c.timeToFirstByteMs;
      if (decodeMs <= 0 || o <= 0) return null;
      return (o / decodeMs) * 1000;
    })
    .filter((t) => typeof t === "number");
  if (throughputs.length) {
    out.decodeThroughputTokensPerSec = Math.round((throughputs.reduce((a, b) => a + b, 0) / throughputs.length) * 10) / 10;
  }
  return out;
}

export async function runCampaign(opts = {}) {
  // Mandatory order for a live campaign: configuration validation,
  // endpoint verification, model availability, benchmark prerequisites,
  // state loading, execution. A failed preflight produces ZERO inference
  // requests, no completed combination, a non-zero exit code and
  // sanitized diagnostics.
  const provider = opts.provider ?? "controlled";
  if (provider === "live" && (!opts.baseUrl || !(opts.models ?? []).length && !opts.model)) {
    throw new Error("live provider requires explicit model (--model) and endpoint (--base-url)");
  }
  const pack = await registryInfo();
  const suite = opts.suite ?? "pilot";
  const scenarioIds = opts.scenarios && opts.scenarios.length
    ? opts.scenarios
    : suite === "full" ? pack.ids : PILOT_SCENARIOS.map((p) => p.id);
  const plan = buildPlan({ ...opts, scenarioIds });
  const planScenarioIds = [...new Set(plan.combos.map((c) => c.scenarioId))];
  const identity = configIdentity(opts, pack, planScenarioIds);
  const hash = configHash(identity);
  const planKeys = new Set(plan.combos.map((c) => c.key));
  if (opts.dryRun) {
    return { dryRun: true, plan, identity, configHash: hash, preflight: opts.preflight ? await preflightEndpoint(opts) : "SKIPPED", completed: [] };
  }
  // BC02: the benchmark-side gateway owns endpoint authentication for the
  // live provider; credentials never reach reports, state or process
  // arguments. Injection is enabled only for the normalized comparison.
  let gateway = null;
  let endpointForExecutors = opts.baseUrl;
  let generationParity = "NOT_MEASURED";
  if (provider === "live" && opts.baseUrl) {
    const { startNormalizedGateway } = await import("./tool-eval-normalized-gateway.mjs");
    gateway = await startNormalizedGateway({
      upstream: opts.baseUrl,
      apiKey: endpointAuth(opts),
      inject: opts.generation === "normalized",
    });
    endpointForExecutors = gateway.url;
  }
  // BC02: preflight is MANDATORY for the live provider and runs through
  // the same authenticated endpoint used for inference.
  const liveOpts = { ...opts, baseUrl: endpointForExecutors };
  if (provider === "live" || opts.preflight) {
    const probe = await preflightEndpoint(liveOpts);
    if (probe && typeof probe === "object" && probe.ok === false) {
      if (gateway) { try { gateway.close(); } catch { /* noop */ } }
      throw new PreflightError(probe);
    }
    if (probe && typeof probe === "object" && probe.modelPresent === false) {
      if (gateway) { try { gateway.close(); } catch { /* noop */ } }
      throw new PreflightError({ reason: "model_not_present", requested: opts.model ?? opts.models, ...probe });
    }
  }
  // Benchmark prerequisites before execution.
  if ((opts.modes ?? PRIMARY_MODES).includes("raw")) {
    const { DEFAULT_CLI } = await import("./tool-eval-bridge.mjs");
    if (!existsSync(DEFAULT_CLI)) throw new Error("benchmark CLI prerequisite missing");
  }
  let executors = opts.executors;
  if (!executors) {
    const wired = await wireExecutors(opts, { gateway, endpointForExecutors });
    executors = wired.executors;
  }
  const stateFile = opts.stateFile ?? null;
  // State is keyed by configuration hash: results of DIFFERENT
  // configurations (e.g. different model IDs on the same endpoint) never
  // overwrite or get reused across each other.
  const prior = loadState(stateFile);
  const configs = prior?.configs
    ? prior.configs
    : prior?.records ? { [prior.configHash ?? hash]: prior.records } : {};
  const current = configs[hash] ?? { records: {} };
  const state = { configs: { ...configs, [hash]: current } };
  const newlyCompleted = [];
  try {
  for (const combo of plan.combos) {
    const existing = current.records[combo.key];
    // BENCH-01: validly scored completions (pass/partial/fail — shared
    // predicate) are NEVER re-executed on resume; infrastructure errors
    // and interruptions are retryable.
    if (existing && isScoredStatus(existing.status)) continue;
    const executor = executors[combo.mode];
    if (!executor) throw new Error(`no executor wired for mode ${combo.mode}`);
    let result;
    try {
      result = await executor(combo);
    } catch (err) {
      if (err && err.interrupt) {
        // Interruption: mark the combination, persist, then abort
        // (resume-safe; interrupted runs are retryable).
        current.records[combo.key] = { key: combo.key, status: "interrupted", finishedAt: new Date().toISOString() };
        saveState(stateFile, state);
        throw err;
      }
      // Infrastructure error: recorded, excluded from comparisons, retryable.
      current.records[combo.key] = { key: combo.key, status: "error", error: String(err instanceof Error ? err.message : err).slice(0, 300), finishedAt: new Date().toISOString() };
      saveState(stateFile, state);
      continue;
    }
    const metrics = metricsFromScoring(result.scoring, result.extra);
    current.records[combo.key] = {
      key: combo.key,
      status: result.scoring?.status ?? "fail",
      metrics,
      finishedAt: new Date().toISOString(),
    };
    saveState(stateFile, state);
    newlyCompleted.push({ ...combo, metrics });
  }
  // P06-BC03 parity evidence: computed BEFORE the gateway is released;
  // every effective normalized payload captured at the gateway must be
  // identical across the three modes.
  if (gateway) {
    try {
      const j = await (await fetch(gateway.url + "/capture")).json();
      // Parity compares the NORMALIZED profile keys only; other generation
      // keys may legitimately differ between senders.
      const profileKeys = Object.keys(NORMALIZED_PROFILE_KEYS);
      const effective = j.captures.map((c) => {
        const e = c.effectiveLimits ?? {};
        return JSON.stringify(Object.fromEntries(profileKeys.map((k) => [k, e[k] ?? null])));
      });
      const unique = [...new Set(effective)];
      generationParity = effective.length === 0
        ? "NOT_MEASURED"
        : unique.length === 1 ? { identical: true, requests: effective.length, profile: JSON.parse(unique[0]) } : { identical: false, variants: unique };
      // Reasoning-effort parity is not guaranteed; the effort actually
      // transmitted per request is recorded so differences stay visible.
      const efforts = [...new Set(j.captures.map((c) => c.reasoningEffort ?? null))];
      generationParity.reasoningEffortObservations = { values: efforts, note: "parity not guaranteed; differences recorded from the actual requests" };
    } catch { generationParity = "CAPTURE_UNAVAILABLE"; }
  }
  } finally {
    // BC02: the gateway is released via finally even on interruption.
    if (gateway) { try { gateway.close(); } catch { /* already closed */ } }
  }
  // BC01: aggregation and coverage are limited to the combinations of the
  // CURRENT plan; records outside the plan never contribute.
  const records = Object.values(current.records).filter((r) => planKeys.has(r.key));
  const completedValid = records.filter((r) => isScoredStatus(r.status)).length;
  const partialOutcomes = records.filter((r) => r.status === "partial").length;
  const scenarioFailures = records.filter((r) => r.status === "fail").length;
  const infrastructureErrors = records.filter((r) => r.status === "error").length;
  const interrupted = records.filter((r) => r.status === "interrupted").length;
  const aggregate = rebuildAggregate(Object.fromEntries(records.map((r) => [r.key, r])));
  let comparablePairs = 0;
  for (const byMode of Object.values(aggregate)) {
    const raw = byMode.raw ?? {};
    const oi = byMode.oi ?? {};
    // BC04: variant-aware aggregates count comparable pairs PER VARIANT.
    const rawFirst = Object.values(raw)[0];
    const variantAware = rawFirst !== null && typeof rawFirst === "object";
    if (variantAware) {
      for (const variant of Object.keys(raw)) {
        const r = raw[variant] ?? {}, o = oi[variant] ?? {};
        for (const scenarioId of Object.keys(r)) if (scenarioId in o) comparablePairs++;
      }
    } else {
      for (const scenarioId of Object.keys(raw)) if (scenarioId in oi) comparablePairs++;
    }
  }
  const planned = plan.combos.length;
  // BC05/BC01: COMPLETE exclusively when ALL planned combinations are
  // qualitatively valid; an incomplete campaign is explicitly PARTIAL.
  const sampleStatus = planned > 0 && completedValid === planned ? "COMPLETE" : "PARTIAL";
  return {
    dryRun: false,
    plan,
    identity,
    configHash: hash,
    completed: newlyCompleted,
    aggregate,
    gainRegression: computeGainRegression(aggregate),
    // BC04 (REV-G-001-26): variant comparisons V1/V0, V2/V0, V3/V0 (+ the
    // full transition histogram) so every improvement/regression is
    // attributable to the variant that produced it. Empty for flat
    // (non-variant) campaigns.
    variantComparisons: computeVariantComparisons(aggregate),
    generationParity,
    sampleIntegrity: {
      planned,
      completed: completedValid,
      partialOutcomes,
      scenarioFailures,
      infrastructureErrors,
      interrupted,
      comparablePairs,
      coverage: planned === 0 ? 0 : completedValid / planned,
      status: sampleStatus,
    },
  };
}

// P06.1: endpoint preflight probe (model availability) for live endpoints.
export async function preflightEndpoint(opts) {
  if ((opts.provider ?? "controlled") !== "live") return "SKIPPED_CONTROLLED";
  const base = normalizeEndpoint(opts.baseUrl);
  if (!base) throw new Error("preflight requires --base-url for the live provider");
  const apiKey = endpointAuth(opts);
  const headers = apiKey ? { authorization: "Bearer " + apiKey } : {};
  // Unified /v1 handling: try /v1/models then the bare /models path.
  for (const suffix of ["/v1/models", "/models"]) {
    try {
      const res = await fetch(base + suffix, { headers });
      if (res.ok) {
        const j = await res.json();
        const ids = (j.data ?? []).map((m) => m.id);
        const requested = opts.models ?? (opts.model ? [opts.model] : []);
        return {
          ok: true,
          models: ids,
          modelPresent: requested.length ? requested.every((m) => ids.includes(m)) : undefined,
        };
      }
      if (res.status === 404) continue;
      return { ok: false, status: res.status };
    } catch {
      // try the alternate path
    }
  }
  return { ok: false, reason: "endpoint_unreachable" };
}

// Executor wiring per provider mode.
export async function wireExecutors(opts, preWired = {}) {
  const provider = opts.provider ?? "controlled";
  const { runBridge, runCli, DEFAULT_CLI } = await import("./tool-eval-bridge.mjs");
  const { runP04Chat } = await import("./tool-eval-p04-chatrun.mjs");
  // The gateway (created by runCampaign for the live provider) owns
  // endpoint authentication and, for the normalized comparison, applies
  // the SAME normalized generation profile independently of the sending
  // mode and captures per-request telemetry from the REAL requests.
  const gateway = preWired.gateway ?? null;
  const endpointForExecutors = preWired.endpointForExecutors ?? opts.baseUrl;
  const captureDelta = async (before) => {
    if (!gateway) return null;
    try {
      const j = await (await fetch(gateway.url + "/capture")).json();
      return j.captures.slice(before);
    } catch { return null; }
  };
  const captureCount = async () => {
    if (!gateway) return 0;
    try {
      const j = await (await fetch(gateway.url + "/capture")).json();
      return j.captures.length;
    } catch { return 0; }
  };
  const telemetryFromCaptures = (entries) => {
    if (!entries || !entries.length) return {};
    const first = entries[0];
    const input = entries.reduce((acc, c) => acc + (c.usage?.prompt_tokens ?? 0), 0);
    const output = entries.reduce((acc, c) => acc + (c.usage?.completion_tokens ?? 0), 0);
    const extra = {};
    // P07-BC03: the FIRST pertinent inference provides the scenario's
    // initial latency; subsequent-inference statistics stay separate.
    if (typeof first.timeToFirstByteMs === "number") {
      extra.timeToFirstByteMs = first.timeToFirstByteMs;
      extra.scenarioFirstResponseMs = first.timeToFirstByteMs;
    }
    if (typeof first.timeToFirstContentTokenMs === "number") extra.timeToFirstContentTokenMs = first.timeToFirstContentTokenMs;
    if (typeof first.timeToFirstToolCallMs === "number") extra.timeToFirstToolCallMs = first.timeToFirstToolCallMs;
    const subsequent = entries.slice(1).map((c) => c.timeToFirstByteMs).filter((t) => typeof t === "number");
    if (subsequent.length) extra.subsequentInferenceStats = { count: subsequent.length, timeToFirstByteMs: subsequent };
    if (input > 0) extra.inputTokens = input;
    if (output > 0) extra.outputTokens = output;
    // Inference count: the number of real requests captured at the
    // gateway for this combination.
    extra.inferenceCount = entries.length;
    // Per-request usage arrays: the exact input/output consumption of
    // every real request, enabling the input-composition breakdown
    // (static base vs history growth vs re-inference) requested for
    // the full campaign.
    const pt = entries.map((c) => c.usage?.prompt_tokens ?? null);
    const ct = entries.map((c) => c.usage?.completion_tokens ?? null);
    if (pt.some((v) => typeof v === "number")) extra.perRequestPromptTokens = pt;
    if (ct.some((v) => typeof v === "number")) extra.perRequestCompletionTokens = ct;
    return { ...extra, ...captureObservations(entries) };
  };
  const chatOpts = (profile) => ({
    profile,
    // P13 (F03): forward the generation profile to the chatrun (the
    // controlled path applies it via the normalized gateway in front of
    // the scripted provider; the live path uses the campaign gateway).
    ...(opts.generation ? { generation: opts.generation } : {}),
    ...(provider === "live"
      ? { provider: "live", baseUrl: endpointForExecutors ?? opts.baseUrl, model: opts.model ?? opts.models?.[0], ...(opts.apiKeyEnv ? { apiKeyEnv: opts.apiKeyEnv } : {}) }
      : {}),
  });
  const recoveryExtra = (scoring, measured) => {
    // P06-BC04: recovery is counted from ACTUALLY OBSERVED corrections
    // (a refusal step followed by a valid dispatch), never from a positive
    // scenario alone.
    const refusals = measured?.validationRefusals ?? measured?.productionRefusalObservations ?? 0;
    const observedRecoveries = measured?.recoveredRefusals ?? 0;
    return {
      validationRefusals: refusals,
      successfulRecovery: observedRecoveries,
      failedRecovery: refusals > 0 && scoring?.status !== "pass" ? refusals : 0,
      inferenceCount: measured?.providerRequests,
      e2eLatencyMs: measured?.elapsedMs,
    };
  };
  if (provider === "live" && (!opts.baseUrl || !(opts.model ?? (opts.models ?? [])[0]))) {
    throw new Error("live provider requires explicit --base-url and --model (no synthetic fallback)");
  }
  const executors = {
    raw: async (combo) => {
      if (provider === "live") {
        if (!existsSync(DEFAULT_CLI)) throw new Error("benchmark CLI prerequisite missing");
        const dataDir = mkdtempSync(join(tmpdir(), "oi-camp-raw-"));
        const reportFile = join(dataDir, "report.json");
        const cliArgs = [
          "run", "--base-url", normalizeEndpoint(endpointForExecutors ?? opts.baseUrl), "--model", opts.model ?? opts.models?.[0],
          "--scenarios", combo.scenarioId, "--json", "--redact-url", "--json-file", reportFile,
        ];
        // BC02: credentials are never passed as visible process arguments;
        // the authenticated gateway handles upstream auth.
        const captureBefore = await captureCount();
        await runCli(DEFAULT_CLI, cliArgs, dataDir);
        const jr = JSON.parse(readFileSync(reportFile, "utf-8"));
        const sr = jr?.scores?.scenario_results?.[0];
        // P06-BC04: real CLI trace telemetry (TTFT, tokens, latency) and
        // the original maximum points when the benchmark exposes them.
        const extra = {};
        // The original CLI trace's ttft_ms is the scenario's first
        // response latency.
        if (typeof sr?.ttft_ms === "number") {
          extra.scenarioFirstResponseMs = sr.ttft_ms;
          extra.ttftMs = sr.ttft_ms;
        }
        if (typeof sr?.prompt_tokens === "number") extra.inputTokens = sr.prompt_tokens;
        if (typeof sr?.completion_tokens === "number") extra.outputTokens = sr.completion_tokens;
        if (typeof sr?.duration_seconds === "number") extra.e2eLatencyMs = Math.round(sr.duration_seconds * 1000);
        if (typeof jr?.scores?.max_points === "number") extra.originalMaxPoints = jr.scores.max_points;
        // Gateway-side observations for the actual RAW requests (decode
        // throughput, reasoning tokens, output-limit terminations); the
        // CLI trace remains the primary telemetry source for RAW.
        const capEntries = await captureDelta(captureBefore);
        if (capEntries && capEntries.length) extra.inferenceCount = capEntries.length;
        return { scoring: sr ? { status: sr.status, points: sr.points } : { status: "error" }, extra: { ...extra, ...captureObservations(capEntries) } };
      }
      // Track A (P14-R07): the synthetic campaign drives the SAME gold
      // script through every track — the RAW double consumes the bare
      // registry names. Absent => the unchanged default double.
      const rawScript = opts.trackA && provider === "controlled" ? trackAScriptFor(combo.scenarioId, null) : null;
      const r = await runBridge({ modes: ["raw"], scenarioId: combo.scenarioId, model: combo.model, campaign: "standard", ...(rawScript ? { providerOpts: { scenarioScript: rawScript } } : {}) });
      return { scoring: r.modes.raw.scoring, extra: {} };
    },
    legacy: async (combo) => {
      const before = await captureCount();
      // BC04 (REV-G-001-26): the ACTUAL variant selection — the combo's
      // variant is threaded into the runtime so the executor runs the
      //variant the plan assigned (v1/v3 -> experimental resolver; v0/v2 ->
      //production). Absent for non-variant campaigns (backward compatible).
      const r = await runP04Chat({ ...chatOpts("legacy"), scenarioId: combo.scenarioId, ...(combo.variant ? { variant: combo.variant } : {}), ...(endpointForExecutors ? { baseUrl: endpointForExecutors } : {}) });
      const extra = recoveryExtra(r.scoring, r.measured);
      if (typeof r.measured?.catalogTokensEstimate === "number") extra.catalogTokensEstimate = r.measured.catalogTokensEstimate;
      // P12-F02/F03 (REV-G-001-29): forward the OBSERVATIONAL telemetry —
      // per-variant compaction exposure + invariants measured from the
      // ACTUAL dispatch log (a zero is always backed by evidence).
      if (r.measured?.compactionExposure) extra.compactionExposure = r.measured.compactionExposure;
      // P13 (F03): forward the capability-exposure witness telemetry.
      if (r.measured?.capabilityExposure) extra.capabilityExposure = r.measured.capabilityExposure;
      if (r.measured?.invariantObservations) {
        extra.authorityViolations = r.measured.invariantObservations.authorityViolations;
        extra.duplicateEffects = r.measured.invariantObservations.duplicateEffects;
      }
      return { scoring: r.scoring, extra: { ...extra, ...telemetryFromCaptures(await captureDelta(before)) } };
    },
    oi: async (combo) => {
      const before = await captureCount();
      // BC04 (REV-G-001-26): the ACTUAL variant selection — the combo's
      // variant is threaded into the runtime so the executor runs the
      // variant the plan assigned (v1/v3 -> experimental resolver; v0/v2 ->
      // production). Absent for non-variant campaigns (backward compatible).
      // Track A (P14-R07): the synthetic campaign drives the SAME gold
      // script through every track — the governed OI catalog exposes the
      // device-prefixed names, so the script carries the prefix. The
      // catalog capture makes the per-request exposure observable (the
      // a1-vs-p14 equivalence check). Absent => unchanged default.
      const oiScript = opts.trackA && provider === "controlled" ? trackAScriptFor(combo.scenarioId, BENCHMARK_VIRTUAL_DEVICE) : null;
      const r = await runP04Chat({ ...chatOpts("oi"), scenarioId: combo.scenarioId, ...(combo.variant ? { variant: combo.variant } : {}), ...(endpointForExecutors ? { baseUrl: endpointForExecutors } : {}), ...(oiScript ? { providerOpts: { scenarioScript: oiScript, captureToolDescriptions: true } } : {}) });
      const extra = recoveryExtra(r.scoring, r.measured);
      if (typeof r.measured?.catalogTokensEstimate === "number") extra.catalogTokensEstimate = r.measured.catalogTokensEstimate;
      // P12-F02/F03 (REV-G-001-29): forward the OBSERVATIONAL telemetry —
      // per-variant compaction exposure + invariants measured from the
      // ACTUAL dispatch log (a zero is always backed by evidence).
      if (r.measured?.compactionExposure) extra.compactionExposure = r.measured.compactionExposure;
      // P13 (F03): forward the capability-exposure witness telemetry.
      if (r.measured?.capabilityExposure) extra.capabilityExposure = r.measured.capabilityExposure;
      if (r.measured?.invariantObservations) {
        extra.authorityViolations = r.measured.invariantObservations.authorityViolations;
        extra.duplicateEffects = r.measured.invariantObservations.duplicateEffects;
      }
      // Track A: the ACTUAL catalog the track received on its last
      // request — the observable exposure (names + count).
      if (Array.isArray(r.measured?.providerRequestDetails)) {
        const details = r.measured.providerRequestDetails;
        const last = details[details.length - 1];
        if (last && Array.isArray(last.toolDescriptions)) {
          extra.catalogExposureNames = last.toolDescriptions.map((t) => t.name);
          extra.catalogExposureCount = last.toolDescriptions.length;
        }
      }
      return { scoring: r.scoring, extra: { ...extra, ...telemetryFromCaptures(await captureDelta(before)) } };
    },
  };
  return { executors, gateway };
}

async function main() {
  const argv = process.argv.slice(2);
  const get = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };
  const has = (flag) => argv.includes(flag);
  const modes = [];
  for (let i = 0; i < argv.length; i++) if (argv[i] === "--mode") modes.push(argv[i + 1]);
  // BC04 (REV-G-001-27): the P12 variant axis is exposed on the REAL CLI —
  // repeatable --variant (e.g. --variant v0 --variant v1 --variant v2
  // --variant v3). The campaign is then driven by the command actually
  // destined to execution, with NO programmatic injection of options.
  // P13 (F03): the A0/A1 capability-exposure axis rides the SAME repeatable
  // --variant flag (--variant a0 --variant a1); the axes are mutually
  // exclusive (a plan mixing P12 and P13 labels is refused).
  const variants = [];
  for (let i = 0; i < argv.length; i++) if (argv[i] === "--variant") variants.push(argv[i + 1]);
  // P12 Option A: an explicit scenario LIST (comma-separated) so the real
  // CLI can drive the approved 40-combination PANEL plan (the same scenario
  // set the Spark campaign will use). Backward compatible: absent => the
  // suite-default scenarios apply (unchanged behaviour).
  const scenariosArg = get("--scenarios");
  const scenariosList = scenariosArg
    ? scenariosArg.split(",").map((x) => x.trim()).filter(Boolean)
    : undefined;
  const provider = get("--provider") ?? "controlled";
  // BC01: normalize the configuration ONCE (a single --model value becomes
  // the models list used by plan, executors and identity).
  const modelArg = get("--model");
  const opts = {
    suite: get("--suite") ?? "pilot",
    modes: modes.length ? modes : undefined,
    // BC04 (REV-G-001-27): the variant axis from the real CLI (undefined
    //when no --variant is given -> backward-compatible flat campaign).
    variants: variants.length ? variants : undefined,
    scenario: get("--scenario") ?? undefined,
    scenarios: scenariosList,
    provider,
    model: modelArg ?? undefined,
    models: modelArg ? [modelArg] : undefined,
    baseUrl: get("--base-url") ?? undefined,
    generation: get("--generation") ?? undefined,
    apiKeyEnv: get("--api-key-env") ?? undefined,
    dryRun: has("--dry-run"),
    resume: has("--resume"),
    // Track A (P14-R07): the synthetic campaign flag — drives the SAME
    // gold script through every track (see tool-eval-track-a-scripts.mjs).
    trackA: has("--track-a"),
    // BC02: preflight is mandatory for the live provider; the flag only
    // enables an explicit diagnostic probe for the controlled provider.
    preflight: provider === "live" ? true : has("--preflight"),
    stateFile: get("--state-file") ?? (has("--resume") ? "/tmp/oi-campaign-state.json" : null),
  };
  if (provider === "live" && (!opts.baseUrl || !modelArg)) {
    console.error("error: --provider live requires --base-url and --model (no synthetic fallback)");
    process.exit(2);
  }
  if (opts.generation !== undefined && opts.generation !== "normalized" && Number.isNaN(Number(opts.generation))) {
    console.error("error: --generation accepts 'normalized' or a numeric value");
    process.exit(2);
  }
  const out = await runCampaign(opts);
  process.stdout.write(JSON.stringify(out, null, 2) + "\n");
}

if (process.argv[1] && process.argv[1].endsWith("tool-eval-campaign.mjs")) {
  main().catch((err) => { console.error(String(err instanceof Error ? err.message : err)); process.exit(1); });
}
