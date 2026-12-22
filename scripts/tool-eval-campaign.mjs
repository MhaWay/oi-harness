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
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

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
  const combos = [];
  for (const model of models) for (const mode of modes) for (const scenarioId of wanted) {
    combos.push({ model, mode, scenarioId, key: `${model}|${mode}|${scenarioId}` });
  }
  return { suite, models, modes, scenarioCount: wanted.length, combos };
}

// Configuration identity: model, provider, parameters, scenario pack,
// profiles and harness version.
export function configIdentity(opts, pack) {
  return {
    models: opts.models ?? ["qwen-test"],
    provider: opts.provider ?? "controlled",
    baseUrlHash: opts.baseUrl ? createHash("sha256").update(opts.baseUrl).digest("hex").slice(0, 16) : null,
    generation: opts.generation ?? null,
    scenarioPack: { source: pack.source, version: pack.version, fingerprint: pack.fingerprint },
    modes: opts.modes ?? PRIMARY_MODES,
    harnessVersion: opts.harnessVersion ?? "dev",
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
    m.originalPoints = scoring.points;
    m.toolCorrectness = scoring.points;
  }
  if (typeof extra.originalMaxPoints === "number") {
    m.originalMaxPoints = extra.originalMaxPoints;
    if (typeof m.originalPoints === "number") m.normalizedScore = m.originalPoints / extra.originalMaxPoints;
  }
  for (const f of ["validationRefusals", "successfulRecovery", "failedRecovery", "inputTokens", "outputTokens", "ttftMs", "e2eLatencyMs", "inferenceCount", "duplicateEffects", "authorityViolations", "peakContext"]) {
    if (extra[f] !== undefined) m[f] = extra[f];
  }
  return m;
}

// Recovery Gain / Regression Rate over COMPARABLE executions of the same
// model. Infrastructure errors are excluded; a null denominator is
// classified as not measurable.
export function computeGainRegression(results) {
  const out = {};
  for (const [model, byMode] of Object.entries(results)) {
    const raw = byMode.raw ?? {};
    const oi = byMode.oi ?? {};
    let rawFailed = 0, rawFailedOiPassed = 0, rawPassed = 0, rawPassedOiFailed = 0;
    for (const scenarioId of Object.keys(raw)) {
      if (!(scenarioId in oi)) continue;
      if (raw[scenarioId] !== "pass") {
        rawFailed++;
        if (oi[scenarioId] === "pass") rawFailedOiPassed++;
      } else {
        rawPassed++;
        if (oi[scenarioId] !== "pass") rawPassedOiFailed++;
      }
    }
    out[model] = {
      recoveryGain: rawFailed === 0 ? "NOT_MEASURED" : rawFailedOiPassed / rawFailed,
      regressionRate: rawPassed === 0 ? "NOT_MEASURED" : rawPassedOiFailed / rawPassed,
      comparableScenarios: rawFailed + rawPassed,
    };
  }
  return out;
}

// Rebuild the aggregate from ALL persisted records (previous + new).
export function rebuildAggregate(records) {
  const results = {};
  for (const rec of Object.values(records)) {
    if (rec.status !== "pass" && rec.status !== "fail") continue; // infrastructure errors excluded
    const [model, mode, scenarioId] = rec.key.split("|");
    results[model] ??= {};
    results[model][mode] ??= {};
    results[model][mode][scenarioId] = rec.status;
  }
  return results;
}

export async function runCampaign(opts = {}) {
  const pack = await registryInfo();
  const suite = opts.suite ?? "pilot";
  const scenarioIds = opts.scenarios && opts.scenarios.length
    ? opts.scenarios
    : suite === "full" ? pack.ids : PILOT_SCENARIOS.map((p) => p.id);
  const plan = buildPlan({ ...opts, scenarioIds });
  const identity = configIdentity(opts, pack);
  const hash = configHash(identity);
  if (opts.dryRun) {
    return { dryRun: true, plan, identity, configHash: hash, preflight: opts.preflight ? await preflightEndpoint(opts) : "SKIPPED", completed: [] };
  }
  const executors = opts.executors ?? (await wireExecutors(opts));
  const stateFile = opts.stateFile ?? null;
  const prior = loadState(stateFile);
  const state = prior && prior.configHash === hash
    ? { configHash: hash, identity, records: prior.records ?? {} }
    : { configHash: hash, identity, records: {} };
  const newlyCompleted = [];
  for (const combo of plan.combos) {
    const existing = state.records[combo.key];
    // Validly completed combinations (pass/fail) are never re-executed;
    // infrastructure errors and interruptions are retryable.
    if (existing && (existing.status === "pass" || existing.status === "fail")) continue;
    const executor = executors[combo.mode];
    if (!executor) throw new Error(`no executor wired for mode ${combo.mode}`);
    let result;
    try {
      result = await executor(combo);
    } catch (err) {
      if (err && err.interrupt) {
        // Interruption: persist what completed, then abort (resume-safe).
        saveState(stateFile, state);
        throw err;
      }
      // Infrastructure error: recorded, excluded from comparisons, retryable.
      state.records[combo.key] = { key: combo.key, status: "error", error: String(err instanceof Error ? err.message : err).slice(0, 300), finishedAt: new Date().toISOString() };
      saveState(stateFile, state);
      continue;
    }
    const metrics = metricsFromScoring(result.scoring, result.extra);
    state.records[combo.key] = {
      key: combo.key,
      status: result.scoring?.status ?? "fail",
      metrics,
      finishedAt: new Date().toISOString(),
    };
    saveState(stateFile, state);
    newlyCompleted.push({ ...combo, metrics });
  }
  return {
    dryRun: false,
    plan,
    identity,
    configHash: hash,
    completed: newlyCompleted,
    aggregate: rebuildAggregate(state.records),
    gainRegression: computeGainRegression(rebuildAggregate(state.records)),
    preflight: opts.preflight ? await preflightEndpoint(opts) : "SKIPPED",
  };
}

// P06.1: endpoint preflight probe (model availability) for live endpoints.
export async function preflightEndpoint(opts) {
  if ((opts.provider ?? "controlled") !== "live") return "SKIPPED_CONTROLLED";
  if (!opts.baseUrl) throw new Error("preflight requires --base-url for the live provider");
  try {
    const res = await fetch(opts.baseUrl.replace(/\/$/, "") + "/v1/models");
    if (!res.ok) return { ok: false, status: res.status };
    const j = await res.json();
    const ids = (j.data ?? []).map((m) => m.id);
    return { ok: true, models: ids, modelPresent: opts.model ? ids.includes(opts.model) : undefined };
  } catch (err) {
    return { ok: false, error: String(err instanceof Error ? err.message : err).slice(0, 200) };
  }
}

// Executor wiring per provider mode.
export async function wireExecutors(opts) {
  const provider = opts.provider ?? "controlled";
  const { runBridge, runCli, DEFAULT_CLI } = await import("./tool-eval-bridge.mjs");
  const { runP04Chat } = await import("./tool-eval-p04-chatrun.mjs");
  const chatOpts = (profile) => ({
    profile,
    ...(provider === "live"
      ? { provider: "live", baseUrl: opts.baseUrl, model: opts.model, ...(opts.apiKeyEnv ? { apiKeyEnv: opts.apiKeyEnv } : {}) }
      : {}),
  });
  const recoveryExtra = (scoring, measured) => {
    const refusals = measured?.productionRefusalObservations ?? 0;
    return {
      validationRefusals: refusals,
      successfulRecovery: refusals > 0 && scoring?.status === "pass" ? refusals : 0,
      failedRecovery: refusals > 0 && scoring?.status !== "pass" ? refusals : 0,
      inferenceCount: measured?.providerRequests,
      e2eLatencyMs: measured?.elapsedMs,
    };
  };
  if (provider === "live" && (!opts.baseUrl || !opts.model)) {
    throw new Error("live provider requires explicit --base-url and --model (no synthetic fallback)");
  }
  return {
    raw: async (combo) => {
      if (provider === "live") {
        if (!existsSync(DEFAULT_CLI)) throw new Error("benchmark CLI prerequisite missing");
        const dataDir = mkdtempSync(join(tmpdir(), "oi-camp-raw-"));
        const reportFile = join(dataDir, "report.json");
        await runCli(DEFAULT_CLI, [
          "run", "--base-url", opts.baseUrl, "--model", opts.model,
          "--scenarios", combo.scenarioId, "--json", "--redact-url", "--json-file", reportFile,
        ], dataDir);
        const jr = JSON.parse(readFileSync(reportFile, "utf-8"));
        const sr = jr?.scores?.scenario_results?.[0];
        return { scoring: sr ? { status: sr.status, points: sr.points } : { status: "error" }, extra: {} };
      }
      const r = await runBridge({ modes: ["raw"], scenarioId: combo.scenarioId, model: combo.model, campaign: "standard" });
      return { scoring: r.modes.raw.scoring, extra: {} };
    },
    legacy: async (combo) => {
      const r = await runP04Chat({ ...chatOpts("legacy"), scenarioId: combo.scenarioId });
      return { scoring: r.scoring, extra: recoveryExtra(r.scoring, r.measured) };
    },
    oi: async (combo) => {
      const r = await runP04Chat({ ...chatOpts("oi"), scenarioId: combo.scenarioId });
      return { scoring: r.scoring, extra: recoveryExtra(r.scoring, r.measured) };
    },
  };
}

async function main() {
  const argv = process.argv.slice(2);
  const get = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };
  const has = (flag) => argv.includes(flag);
  const modes = [];
  for (let i = 0; i < argv.length; i++) if (argv[i] === "--mode") modes.push(argv[i + 1]);
  const provider = get("--provider") ?? "controlled";
  const opts = {
    suite: get("--suite") ?? "pilot",
    modes: modes.length ? modes : undefined,
    scenario: get("--scenario") ?? undefined,
    provider,
    model: get("--model") ?? undefined,
    baseUrl: get("--base-url") ?? undefined,
    generation: get("--generation") ? Number(get("--generation")) : undefined,
    apiKeyEnv: get("--api-key-env") ?? undefined,
    dryRun: has("--dry-run"),
    resume: has("--resume"),
    preflight: has("--preflight"),
    stateFile: get("--state-file") ?? (has("--resume") ? "/tmp/oi-campaign-state.json" : null),
  };
  if (provider === "live" && (!opts.baseUrl || !opts.model)) {
    console.error("error: --provider live requires --base-url and --model (no synthetic fallback)");
    process.exit(2);
  }
  const out = await runCampaign(opts);
  process.stdout.write(JSON.stringify(out, null, 2) + "\n");
}

if (process.argv[1] && process.argv[1].endsWith("tool-eval-campaign.mjs")) {
  main().catch((err) => { console.error(String(err instanceof Error ? err.message : err)); process.exit(1); });
}
