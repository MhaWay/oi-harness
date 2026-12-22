// G-R08-P05 — Real campaign runner (offline preflight).
//
// Primary campaign paths (REV-G-001-14 P05.2): RAW = direct provider;
// LEGACY = ChatRuntime contextMode "legacy"; OI = ChatRuntime contextMode
// "oi". RELAY/GUARDED remain separate diagnostic profiles and are NOT
// part of the primary campaign.
//
// Interface: --suite full|pilot, --mode raw|legacy|oi (repeatable),
// --resume, --dry-run, --scenario <ID>. Resume skips combinations already
// completed and validated for the same configuration.
//
// Metrics per model/mode/scenario combination use NOT_MEASURED whenever a
// value is not available; Recovery Gain and Regression Rate are computed
// on comparable executions of the same model and a null denominator is
// classified as not measurable.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = fileURLToPath(new URL(".", import.meta.url));

// Pilot selection: ten original scenarios, two per requested group, with
// the rationale documented in docs/G001_TOOL_EVAL.md.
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

export function buildPlan(opts = {}) {
  const suite = opts.suite ?? "pilot";
  const scenarios = suite === "full"
    ? fullScenarioIds()
    : PILOT_SCENARIOS.map((p) => p.id);
  const wanted = opts.scenario ? [opts.scenario] : scenarios;
  const modes = (opts.modes && opts.modes.length ? opts.modes : PRIMARY_MODES);
  const models = opts.models && opts.models.length ? opts.models : ["qwen-test"];
  const combos = [];
  for (const model of models) for (const mode of modes) for (const scenarioId of wanted) {
    combos.push({ model, mode, scenarioId, key: `${model}|${mode}|${scenarioId}` });
  }
  return { suite, models, modes, scenarioCount: wanted.length, combos };
}

export function configHash(plan) {
  return JSON.stringify({ suite: plan.suite, models: plan.models, modes: plan.modes, scenarios: plan.combos.map((c) => c.scenarioId).sort() });
}

export function loadCompleted(stateFile) {
  if (!stateFile || !existsSync(stateFile)) return null;
  try { return JSON.parse(readFileSync(stateFile, "utf-8")); } catch { return null; }
}

export function saveCompleted(stateFile, state) {
  if (!stateFile) return;
  mkdirSync(dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify(state, null, 2) + "\n");
}

const METRIC_FIELDS = [
  "originalScore", "taskSuccess", "toolCorrectness", "validationRefusals",
  "successfulRecovery", "failedRecovery", "inputTokens", "outputTokens",
  "ttftMs", "e2eLatencyMs", "inferenceCount", "duplicateEffects",
  "authorityViolations", "peakContext",
];

export function emptyMetrics() {
  const m = {};
  for (const f of METRIC_FIELDS) m[f] = "NOT_MEASURED";
  return m;
}

// Map a bridge/chatrun scoring object onto the metric schema; anything not
// available stays NOT_MEASURED.
export function metricsFromScoring(scoring, extra = {}) {
  const m = emptyMetrics();
  if (scoring?.status !== undefined) m.originalScore = scoring.status;
  if (scoring?.status !== undefined) m.taskSuccess = scoring.status === "pass";
  if (scoring?.points !== undefined) m.toolCorrectness = scoring.points;
  if (extra.validationRefusals !== undefined) m.validationRefusals = extra.validationRefusals;
  if (extra.successfulRecovery !== undefined) m.successfulRecovery = extra.successfulRecovery;
  if (extra.failedRecovery !== undefined) m.failedRecovery = extra.failedRecovery;
  if (extra.inferenceCount !== undefined) m.inferenceCount = extra.inferenceCount;
  if (extra.e2eLatencyMs !== undefined) m.e2eLatencyMs = extra.e2eLatencyMs;
  if (extra.duplicateEffects !== undefined) m.duplicateEffects = extra.duplicateEffects;
  if (extra.authorityViolations !== undefined) m.authorityViolations = extra.authorityViolations;
  return m;
}

// Recovery Gain / Regression Rate over comparable same-model executions.
// Null denominator -> NOT_MEASURED.
export function computeGainRegression(results) {
  // results: { model: { mode: { scenarioId: status } } }
  const out = {};
  for (const [model, byMode] of Object.entries(results)) {
    const raw = byMode.raw ?? {};
    const oi = byMode.oi ?? {};
    let rawFailed = 0, rawFailedOiPassed = 0, rawPassed = 0, rawPassedOiFailed = 0;
    for (const scenarioId of Object.keys(raw)) {
      if (!(scenarioId in oi)) continue; // comparable executions only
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

export async function runCampaign(opts = {}) {
  const plan = buildPlan(opts);
  if (opts.dryRun) return { dryRun: true, plan, completed: [] };
  const executors = opts.executors ?? {};
  const stateFile = opts.stateFile ?? null;
  const hash = configHash(plan);
  const prior = loadCompleted(stateFile);
  const completed = prior && prior.configHash === hash ? (prior.completed ?? []) : [];
  const results = {};
  const newlyCompleted = [];
  for (const combo of plan.combos) {
    if (completed.includes(combo.key)) continue;
    const executor = executors[combo.mode];
    if (!executor) throw new Error(`no executor wired for mode ${combo.mode}`);
    const scoring = await executor(combo);
    const metrics = metricsFromScoring(scoring.scoring, scoring.extra);
    results[combo.model] ??= {};
    results[combo.model][combo.mode] ??= {};
    results[combo.model][combo.mode][combo.scenarioId] = scoring.scoring?.status ?? "error";
    newlyCompleted.push({ ...combo, metrics });
    completed.push(combo.key);
    saveCompleted(stateFile, { configHash: hash, completed });
  }
  return { dryRun: false, plan, completed: newlyCompleted, gainRegression: computeGainRegression(results) };
}

// Offline wiring for the preflight: RAW through the bridge's direct-provider
// path, LEGACY/OI through the ChatRuntime runner. Real-model campaigns inject
// their own executors with authorized endpoints.
export async function wireDefaultExecutors() {
  const { runBridge } = await import("./tool-eval-bridge.mjs");
  const { runP04Chat } = await import("./tool-eval-p04-chatrun.mjs");
  return {
    raw: async (combo) => {
      const r = await runBridge({ modes: ["raw"], scenarioId: combo.scenarioId, model: combo.model, campaign: "standard" });
      return { scoring: r.modes.raw.scoring, extra: {} };
    },
    legacy: async (combo) => {
      const r = await runP04Chat({ profile: "legacy", scenarioId: combo.scenarioId, model: combo.model });
      return { scoring: r.scoring, extra: { inferenceCount: r.measured.providerRequests } };
    },
    oi: async (combo) => {
      const r = await runP04Chat({ profile: "oi", scenarioId: combo.scenarioId, model: combo.model });
      return { scoring: r.scoring, extra: { inferenceCount: r.measured.providerRequests } };
    },
  };
}

async function main() {
  const argv = process.argv.slice(2);
  const get = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };
  const has = (flag) => argv.includes(flag);
  const modes = [];
  for (let i = 0; i < argv.length; i++) if (argv[i] === "--mode") modes.push(argv[i + 1]);
  const opts = {
    suite: get("--suite") ?? "pilot",
    modes: modes.length ? modes : undefined,
    scenario: get("--scenario") ?? undefined,
    dryRun: has("--dry-run"),
    resume: has("--resume"),
    stateFile: get("--state-file") ?? (has("--resume") ? "/tmp/oi-campaign-state.json" : null),
  };
  const executors = opts.dryRun ? {} : await wireDefaultExecutors();
  const out = await runCampaign({ ...opts, executors });
  process.stdout.write(JSON.stringify(out, null, 2) + "\n");
}

if (process.argv[1] && process.argv[1].endsWith("tool-eval-campaign.mjs")) {
  main().catch((err) => { console.error(String(err instanceof Error ? err.message : err)); process.exit(1); });
}
