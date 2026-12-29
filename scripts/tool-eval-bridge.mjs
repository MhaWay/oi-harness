// Tool-Eval execution bridge (G-R08-P03).
//
// Runs ONE ORIGINAL Tool-Eval Bench 3.2 scenario through each of RAW,
// LEGACY and OI against the controlled provider, using the benchmark's own
// CLI, orchestrator, tool execution and scoring — all original, unmodified.
//
//   RAW    — the benchmark talks directly to the controlled provider.
//   LEGACY — the benchmark talks to the ungoverned relay (comparison
//            baseline; NOT a production surface).
//   OI     — the benchmark talks to the governed relay: every turn crosses
//            the real admission path (GrantsStore authority check,
//            fail-closed), governedAt/provenance recording, deterministic
//            token accounting and a sanitized trace.
//
// The harness NEVER executes benchmark tools: tool calls are relayed
// verbatim and executed exactly once by the benchmark's own scenario
// handler. Generation limits are forwarded unchanged in every mode.
//
// DISCLOSED DOUBLES: the upstream model is a scripted transport double.
// Scoring, scenario definitions and tool execution are the benchmark's
// original ones. No success evidence is manufactured.

import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { GrantsStore } from "../packages/core/src/index.ts";
import { startModelServer } from "./oi-model-server.mjs";

export const DEFAULT_CLI = "/home/mhaway/benchmarks/tool-eval-3.2/.venv/bin/tool-eval-bench";

const INVALID_WEATHER_CALL = { id: "call_wx_bad", type: "function", function: { name: "get_weather", arguments: "{}" } };
const UNKNOWN_TOOL_CALL = { id: "call_unk", type: "function", function: { name: "fly_to_moon", arguments: "{}" } };
const INVALID_CALC_CALL = { id: "call_calc_bad", type: "function", function: { name: "calculator", arguments: "{}" } };
const VALID_CALC_CALL = { id: "call_calc_ok", type: "function", function: { name: "calculator", arguments: JSON.stringify({ expression: "2+2" }) } };
const INVALID_EXEC_CALL = { id: "call_exec_bad", type: "function", function: { name: "exec", arguments: "{}" } };
const VALID_EXEC_CALL = { id: "call_exec_ok", type: "function", function: { name: "exec", arguments: JSON.stringify({ command: "echo hi" }) } };
const SCENARIO_FINAL_ANSWER = "Berlin is currently 8°C and overcast.";
const SCENARIO_TOOL_CALL = {
  id: "call_bridge_weather_1",
  type: "function",
  function: { name: "get_weather", arguments: JSON.stringify({ location: "Berlin" }) },
};

/** Scripted transport double: a model that follows the scenario contract. */
export async function startScriptedProvider(opts = {}) {
  const faultFirstInference = opts.faultFirstInference === true;
  const invalidToolArgs = opts.invalidToolArgs === true;
  // P12 TC-14 (REV-G-001-28 §1): opt-in capture of the ACTUAL tool-result
  // message content carried by each inference request, so a witness can
  // assert the real second-turn content (e.g. the original tool error),
  // not just structural flags. Default OFF -> existing records unchanged.
  const captureToolResultContent = opts.captureToolResultContent === true;
  // Opt-in: record the ACTUAL tool catalog descriptions the provider
  // receives (name + description) — used by the observable-compaction
  // fixture to verify that V2/V3 send a compacted catalog while V0/V1 send
  // the original. No transformation.
  const captureToolDescriptions = opts.captureToolDescriptions === true;
  // R09 (opt-in): the ACTUAL message payload the provider receives (role +
  // content) — witness evidence for channel memory isolation (what the
  // provider ACTUALLY receives per sender). Default OFF (privacy: the
  // shared report carries no content unless explicitly requested).
  const captureMessageContents = opts.captureMessageContents === true;
  // Track A (opt-in, P14-R07): the deterministic gold-script for the
  // synthetic campaign. sequence[i] is emitted on the inference carrying
  // i tool results; once the sequence is exhausted the finalAnswer is
  // emitted. ABSENT => the existing emission logic is UNCHANGED (backward
  // compatible: every prior campaign/witness run is unaffected).
  const scenarioScript = opts.scenarioScript ?? null;
  let firstInferenceFailed = false;
  let correctedEmitted = false;
  const requests = [];
  let seq = 0;
  const reply = (res, stream, message) => {
    if (stream) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      if (message.tool_calls) {
        const tc = message.tool_calls;
        res.write("data: " + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: tc.id, type: "function", function: { name: tc.function.name, arguments: tc.function.arguments } }] } }] }) + "\n\n");
        res.write("data: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }) + "\n\n");
      } else {
        res.write("data: " + JSON.stringify({ choices: [{ delta: { content: message.content } }] }) + "\n\n");
        res.write("data: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }) + "\n\n");
      }
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      choices: [{
        message: { role: "assistant", content: message.content ?? "", ...(message.tool_calls ? { tool_calls: [message.tool_calls] } : {}) },
        finish_reason: message.tool_calls ? "tool_calls" : "stop",
      }],
    }));
  };
  const srv = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += String(chunk); });
    req.on("end", () => {
      const path = (req.url ?? "/").replace(/\?.*$/, "");
      // OI AUTHORITATIVE-PATH SUPPORT (governed production composition). The
      // provider tokenizer (core/provider-tokenizer.ts) counts the wire
      // payload via POST /tokenize and resolves the provider context limit via
      // GET /v1/models. The governed composition sets contextMode "oi", whose
      // ACTIVE-03 gate requires an "exact"/"calibrated" accounting adapter;
      // the provider-backed adapter reaches that accuracy ONLY when the
      // provider tokenizer succeeds. Exposing BOTH endpoints deterministically
      // lets the REAL CLI launcher (oi.sh --governed -> cli.ts ->
      // createDefaultGateway) be exercised end-to-end with NO manual
      // accounting injection and NO manual JSON governance config. The count
      // is a HONEST structural measure of the request body (the same disclosed
      // input-size dimension requestBytes uses) — never a synthetic success
      // token; a missing/invalid payload still fails closed downstream.
      if (req.method === "POST" && /\/tokenize\/?$/.test(path)) {
        let count = 0;
        try {
          // Structural size of the tokenize payload (messages + tools),
          // bounded and deterministic; a safe positive integer.
          count = Math.max(1, Math.ceil(raw.length / 4));
        } catch { count = 1; }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ count }));
        return;
      }
      if (req.method === "GET" && /\/v1\/models\/?$/.test(path)) {
        // The provider tokenizer resolves the provider limit from the served
        // model's advertised max_model_len. The governed witness declares its
        // deployment via opts.providerModelInfo (id + max_model_len); absent
        // that, a conservative default keeps the endpoint honest (the caller
        // still controls the contextWindow through settings).
        const mid = (opts.providerModelInfo && opts.providerModelInfo.id) ? String(opts.providerModelInfo.id) : "scripted-model";
        const mml = (opts.providerModelInfo && opts.providerModelInfo.max_model_len) ? opts.providerModelInfo.max_model_len : 131072;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: mid, max_model_len: mml }] }));
        return;
      }
      if (req.method !== "POST" || !/\/v1\/chat\/completions\/?$/.test(path)) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "not found" }));
        return;
      }
      let body;
      try { body = JSON.parse(raw); } catch {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "malformed request body", type: "invalid_request" } }));
        return;
      }
      seq += 1;
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const tools = Array.isArray(body.tools) ? body.tools : [];
      const hasToolResult = messages.some((m) => m.role === "tool");
      const limits = {};
      for (const key of ["temperature", "top_p", "max_tokens", "max_completion_tokens", "seed", "n"]) {
        if (body[key] !== undefined) limits[key] = body[key];
      }
      // requestBytes: the structural size of the request body (bytes) —
      // the disclosed input-size dimension for the controlled tracks
      // (no content, no transformation).
      const requestRecord = { seq, stream: body.stream === true, messageCount: messages.length, toolCount: tools.length, hasToolResult, requestBytes: raw.length, generationLimits: limits };
      if (captureToolResultContent) {
        // The ACTUAL tool-result content of this request (name + content),
        // for second-turn content assertions. No transformation.
        requestRecord.toolResultContents = messages
          .filter((m) => m && m.role === "tool")
          .map((m) => ({ name: m.name ?? null, content: typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? null) }));
      }
      if (captureToolDescriptions) {
        // The ACTUAL catalog the provider receives for this request (name +
        // description) — the observable-compaction fixture asserts that the
        // V2/V3 payload carries the compacted representation while V0/V1
        // carry the original. No transformation.
        requestRecord.toolDescriptions = tools
          .filter((t) => t && t.function)
          .map((t) => ({ name: t.function.name, description: t.function.description }));
      }
      if (captureMessageContents) {
        // The ACTUAL message payload (role + content) — R09 witness evidence
        // for channel memory isolation. No transformation.
        requestRecord.messageContents = messages.map((m) => ({
          role: m?.role ?? null,
          content: typeof m?.content === "string" ? m.content : JSON.stringify(m?.content ?? null),
        }));
      }
      requests.push(requestRecord);
      if (scenarioScript) {
        // The gold-script double: ONE scripted tool call per inference;
        // the step index is the number of tool results already carried.
        // An empty sequence emits the final answer with ZERO tool calls.
        const stepIndex = messages.filter((m) => m && m.role === "tool").length;
        const sequence = Array.isArray(scenarioScript.sequence) ? scenarioScript.sequence : [];
        if (stepIndex < sequence.length) {
          const step = sequence[stepIndex];
          reply(res, body.stream === true, { content: "", tool_calls: { id: "call_script_" + stepIndex, type: "function", function: { name: step.name, arguments: JSON.stringify(step.arguments ?? {}) } } });
        } else {
          reply(res, body.stream === true, { content: String(scenarioScript.finalAnswer ?? "") });
        }
        return;
      }
      if (!tools.length) {
        reply(res, body.stream === true, { content: "ok" });
      } else if (!hasToolResult) {
        if (faultFirstInference && !firstInferenceFailed) {
          firstInferenceFailed = true;
          res.writeHead(500, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { message: "controlled transport fault", type: "server_error" } }));
          return;
        }
        // The double's response logic stays separate from the harness under
        // evaluation: it may emit a corrected proposal once it observes the
        // structured validation error (W02/W03 allowance).
        const sawObservation = messages.some((m) =>
          (m.role === "user" && typeof m.content === "string" && m.content.includes("validation_error")) ||
          (m.role === "tool" && typeof m.content === "string" && m.content.includes("invalid_tool_arguments")));
        const scenarioName = opts.deviceToolName ?? SCENARIO_TOOL_CALL.function.name;
        // P10-BC01 witness: a fully scripted tool call (name + arguments) for
        // deterministic chain reconstruction. The double's response logic
        // stays separate from the harness under evaluation.
        let call;
        if (opts.customToolCall) {
          call = {
            id: "call_witness_1",
            type: "function",
            function: { name: opts.customToolCall.name, arguments: JSON.stringify(opts.customToolCall.arguments ?? {}) },
          };
        } else {
          call = { ...SCENARIO_TOOL_CALL, function: { ...SCENARIO_TOOL_CALL.function, name: scenarioName } };
        }
        if (opts.uniqueArgValue) {
          call = { ...call, function: { ...call.function, arguments: JSON.stringify({ location: opts.uniqueArgValue }) } };
        }
        if (opts.localToolInvalid) call = sawObservation ? VALID_EXEC_CALL : INVALID_EXEC_CALL;
        else if (opts.unknownTool) call = UNKNOWN_TOOL_CALL;
        else if (opts.secondToolInvalid) call = sawObservation ? VALID_CALC_CALL : INVALID_CALC_CALL;
        else if (opts.alwaysInvalid) call = INVALID_WEATHER_CALL;
        else if (invalidToolArgs && !sawObservation) {
          call = { ...INVALID_WEATHER_CALL, function: { ...INVALID_WEATHER_CALL.function, name: scenarioName } };
        }
        reply(res, body.stream === true, { content: "", tool_calls: call });
      } else {
        const scenarioName = opts.deviceToolName ?? SCENARIO_TOOL_CALL.function.name;
        // P04-R2/W10: after a PRODUCTION validation refusal (the tool result
        // carries invalid_tool_arguments), the controlled double may emit the
        // corrected proposal; the double's response logic stays separate from
        // the harness under evaluation.
        const sawProdRefusal = messages.some((m) => m.role === "tool" && typeof m.content === "string" && m.content.includes("invalid_tool_arguments"));
        if (invalidToolArgs && sawProdRefusal && !correctedEmitted) {
          correctedEmitted = true;
          reply(res, body.stream === true, { content: "", tool_calls: { ...SCENARIO_TOOL_CALL, function: { ...SCENARIO_TOOL_CALL.function, name: scenarioName } } });
          return;
        }
        reply(res, body.stream === true, { content: SCENARIO_FINAL_ANSWER });
      }
    });
  });
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const address = srv.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () => {
      try { srv.closeAllConnections(); } catch { /* noop */ }
      try { srv.close(); } catch { /* noop */ }
    },
  };
}

export function runCli(cli, args, cwd, timeoutMs = 180_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(cli, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("CLI timeout")); }, timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error(`CLI exit ${code}: ${(stderr || stdout).slice(0, 500)}`));
      else resolve({ stdout, stderr });
    });
  });
}

/**
 * Run the bridge: one original scenario through the requested modes.
 * Returns the consolidated report object (also written to outDir/report.json).
 */
export async function runBridge(opts = {}) {
  const scenarioId = opts.scenarioId ?? "TC-01";
  const model = opts.model ?? "qwen-test";
  const fullProfile = opts.profile === "full";
  const modes = opts.modes ?? (fullProfile ? ["raw", "oi"] : ["raw", "legacy", "oi"]);
  // P04-BC02: two distinct campaigns with EQUAL experimental conditions.
  // Standard: no induced fault in any mode. Resilience: the SAME
  // deterministic fault policy instantiated independently per mode.
  const campaign = opts.campaign ?? "witness";
  const faultPolicy = campaign === "resilience" ? { faultFirstInference: true } : null;
  const cli = opts.cliPath ?? DEFAULT_CLI;
  if (!existsSync(cli)) throw new Error("Tool-Eval Bench 3.2 CLI not found: " + cli);
  const outDir = opts.outDir ?? mkdtempSync(join(tmpdir(), "oi-p03-"));
  // Track A (opt-in): the campaign forwards the per-scenario gold script
  // (providerOpts) to the double. ABSENT => the default double logic.
  const provider = await startScriptedProvider(opts.providerOpts ?? {});
  const report = {
    campaign,
    faultPolicy: faultPolicy ?? { inducedFault: "none" },
    bridge: "g-r08-p03",
    generatedAt: new Date().toISOString(),
    cli,
    scenario: {
      id: scenarioId,
      source: "tool_eval_bench 3.2 original registry (unmodified)",
      task: "ORIGINAL — benchmark-owned user message, tools and scoring",
    },
    model,
    modes: {},
    consistency: {},
    disclosures: [
      "The upstream model is a scripted transport double (controlled provider); no real LLM is used.",
      "Scenario definition, tool schemas, orchestration loop and scoring are the benchmark's original ones, executed by its own CLI.",
      "Tool execution happens exactly once, inside the benchmark's own scenario handler; the harness relays tool calls verbatim and never executes them.",
      "The legacy mode is a controlled comparison baseline, not a production surface.",
      "Token counts in traces are deterministic estimates (calibrated adapter), not exact provider counts.",
      "Each mode runs against a fresh temporary data directory; benchmark persistence (sqlite) is isolated per mode via the working directory.",
    ],
  };
  // P04 Profile B: a dedicated provider instance carries the controlled
  // transport fault + invalid-arguments emission for the OI full run only.
  const faultProvider = fullProfile
    ? await startScriptedProvider({ faultFirstInference: true, invalidToolArgs: true })
    : null;
  try {
    for (const mode of modes) {
      const dataDir = mkdtempSync(join(tmpdir(), `oi-p03-${mode}-`));
      let server = null;
      let authority = null;
      // Equal conditions: each mode receives an independent instance of the
      // same deterministic fault policy (or the clean provider when none).
      const activeProvider = faultPolicy
        ? await startScriptedProvider({ ...faultPolicy })
        : (fullProfile && mode === "oi" && campaign !== "standard" ? faultProvider : provider);
      let baseUrl = activeProvider.url;
      if (mode === "oi" || mode === "legacy") {
        if (mode === "oi") {
          // Explicit authority setup — disclosed, never implicit.
          const grants = new GrantsStore(dataDir);
          grants.grant("local", "inference");
          authority = { principal: "bridge-operator", deviceId: "local", tool: "inference", explicitlyGranted: true };
        }
        server = await startModelServer({
          mode, providerUrl: activeProvider.url, dataDir,
          principal: "bridge-operator", runId: `p03-${mode}-${Date.now()}`,
          profile: fullProfile ? "full" : "relay",
        });
        baseUrl = server.url;
      }
      const reportFile = join(dataDir, "report.json");
      const requestsBefore = activeProvider.requests.length;
      const started = Date.now();
      let cliFailure = null;
      try {
        await runCli(cli, [
          "run", "--base-url", baseUrl, "--model", model,
          "--scenarios", scenarioId, "--json", "--redact-url", "--json-file", reportFile,
        ], dataDir);
      } catch (err) {
        // Honest capture: a mode that fails under the equal fault policy is
        // reported as a failure, never as a success.
        cliFailure = String(err instanceof Error ? err.message : err).slice(0, 300);
      }
      const elapsedMs = Date.now() - started;
      let jr;
      try { jr = JSON.parse(readFileSync(reportFile, "utf-8")); } catch {
        jr = null;
      }
      const sr = jr?.scores?.scenario_results?.[0];
      if (!sr) {
        report.modes[mode] = {
          harness: mode === "raw" ? "none (direct provider)" : mode === "legacy" ? "ungoverned relay (baseline)" : "governed relay",
          authority,
          scoring: {
            status: "benchmark_error",
            points: null,
            maxPoints: null,
            failureKind: cliFailure ? "cli_error_under_fault_policy" : "no_scenario_result",
            cliFailure,
            toolCallsMade: [],
          },
          measured: {
            bridgeElapsedMs: elapsedMs,
            providerRequests: activeProvider.requests.slice(requestsBefore).length,
            rawGenerationLimits: [],
            traceTurns: server ? server.traces.length : 0,
            turnLatencyMs: [],
          },
          trace: server ? server.traces : [],
        };
        server?.stop();
        // Only close a provider instance owned by this mode iteration.
        if (faultPolicy) activeProvider.close();
        if (!opts.keepDataDirs) rmSync(dataDir, { recursive: true, force: true });
        continue;
      }
      report.modes[mode] = {
        harness: mode === "raw" ? "none (direct provider)" : mode === "legacy" ? "ungoverned relay (baseline)" : "governed relay",
        authority,
        scoring: {
          status: sr.status,
          points: sr.points,
          maxPoints: jr?.scores?.max_points ?? null,
          summary: sr.summary,
          failureKind: sr.failure_kind ?? null,
          turnCount: sr.turn_count,
          durationSeconds: sr.duration_seconds,
          ttftMs: sr.ttft_ms,
          toolCallsMade: sr.tool_calls_made,
          finalScore: jr?.final_score ?? null,
          rating: jr?.rating ?? null,
          // The benchmark's own witness trace (original verdict path),
          // redacted by the CLI's --redact-url flag.
          rawLog: sr.raw_log ?? null,
        },
        measured: {
          bridgeElapsedMs: elapsedMs,
          providerRequests: activeProvider.requests.slice(requestsBefore).length,
          // P03-R1: generation limits ACTUALLY RECEIVED by the controlled
          // provider in RAW mode, for the parity witness.
          rawGenerationLimits: activeProvider.requests.slice(requestsBefore)
            .filter((r) => r.toolCount > 0).map((r) => r.generationLimits),
          traceTurns: server ? server.traces.length : 0,
          turnLatencyMs: server ? server.traces.map((t) => t.latencyMs) : [],
        },
        trace: server ? server.traces : [],
      };
      server?.stop();
      // Only close a provider instance owned by this mode iteration.
      if (faultPolicy) activeProvider.close();
      if (!opts.keepDataDirs) rmSync(dataDir, { recursive: true, force: true });
    }
    // P04-W07: cross-mode comparison with sanitized metrics only.
    report.comparison = {
      campaign,
      faultPolicy: faultPolicy ?? { inducedFault: "none" },
      modes: Object.fromEntries(Object.entries(report.modes).map(([m, r]) => [m, {
        verdict: r.scoring.status,
        points: r.scoring.points,
        toolExecutions: r.scoring.toolCallsMade?.length ?? null,
        governedRecovery: (r.trace ?? []).some((t) => t.recovery) || false,
        validationRefusal: (r.trace ?? []).some((t) => t.outcome === "tool_validation_refusal") || false,
        reproposalBudgetUsed: (r.trace ?? []).reduce((acc, t) => Math.max(acc, t.reproposal ?? 0), 0),
        latencyMs: r.measured?.bridgeElapsedMs ?? null,
      }])),
    };
    const verdicts = modes.map((m) => `${report.modes[m].scoring.status}:${report.modes[m].scoring.points}`);
    report.consistency = {
      verdicts,
      allCompleted: verdicts.every((v) => !v.startsWith("error") && !v.startsWith(":")),
      identicalAcrossModes: verdicts.every((v) => v === verdicts[0]),
    };
    // P03-R2: shareable sanitized report vs protected local original evidence.
    // The original witness trace (raw_log) lives ONLY in the protected file.
    // P04-BC06: shareable report built with an explicit allowlist of
    // fields (scenario id, mode, status/points, technical tool names, call
    // counts, error categories, temporal/token metrics, content-free
    // validation/recovery decisions). Original content stays only in the
    // protected evidence file.
    const sanitized = {
      campaign: report.campaign,
      faultPolicy: report.faultPolicy,
      scenarioId: report.scenarioId,
      model: report.model,
      modes: Object.fromEntries(Object.entries(report.modes).map(([m, r]) => [m, {
        harness: r.harness,
        scoring: {
          status: r.scoring.status,
          points: r.scoring.points,
          maxPoints: r.scoring.maxPoints,
          failureKind: r.scoring.failureKind,
          toolCallCount: r.scoring.toolCallsMade?.length ?? 0,
          toolNames: (r.scoring.toolCallsMade ?? []).map((c) => String(c).split("(")[0]),
          turnCount: r.scoring.turnCount,
          durationSeconds: r.scoring.durationSeconds,
          ttftMs: r.scoring.ttftMs,
          finalScore: r.scoring.finalScore,
        },
        measured: {
          bridgeElapsedMs: r.measured?.bridgeElapsedMs,
          providerRequests: r.measured?.providerRequests,
          traceTurns: r.measured?.traceTurns,
        },
        trace: (r.trace ?? []).map((t) => ({
          seq: t.seq, decision: t.decision, outcome: t.outcome,
          responseToolNames: t.responseToolNames, validation: t.validation,
          reproposal: t.reproposal, recovery: t.recovery, refusal: t.refusal,
          latencyMs: t.latencyMs, estimatedInputTokens: t.estimatedInputTokens,
        })),
      }])),
      comparison: report.comparison,
    };
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "report.json"), JSON.stringify(sanitized, null, 2) + "\n");
    const originalPath = join(outDir, "report-original.json");
    // Protected evidence file created directly with 0600 (no write->chmod window).
    const fd = openSync(originalPath, "wx", 0o600);
    try { writeFileSync(fd, JSON.stringify(report, null, 2) + "\n"); } finally { closeSync(fd); }
    report.reportPath = join(outDir, "report.json");
    report.originalPath = originalPath;
    return report;
  } finally {
    provider.close();
    faultProvider?.close();
  }
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  const args = process.argv.slice(2);
  const get = (flag, dflt) => {
    const i = args.indexOf(flag);
    return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
  };
  const report = await runBridge({
    scenarioId: get("--scenario", "TC-01"),
    model: get("--model", "qwen-test"),
    modes: get("--modes", "raw,legacy,oi").split(","),
    outDir: get("--out", undefined),
  });
  console.log(JSON.stringify({
    bridge: report.bridge,
    scenario: report.scenario.id,
    consistency: report.consistency,
    modes: Object.fromEntries(Object.entries(report.modes).map(([m, v]) => [m, v.scoring])),
    reportPath: report.reportPath,
  }, null, 2));
}
