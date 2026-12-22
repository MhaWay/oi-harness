// G-R08-P04 Profile B runner: original benchmark primitives (Python
// adapter) driving the conversation loop, with every model turn decided
// by the OI runtime through its production primitives. The adapter keeps
// tool execution and scoring exclusively with the benchmark.
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { GrantsStore } from "../packages/core/src/index.ts";
import { startModelServer } from "./oi-model-server.mjs";
import { startScriptedProvider } from "./tool-eval-bridge.mjs";

const SCRIPT_DIR = fileURLToPath(new URL(".", import.meta.url));
export const ADAPTER_PY = "/home/mhaway/benchmarks/tool-eval-3.2/.venv/bin/python";
export const ADAPTER_PATH = join(SCRIPT_DIR, "tool-eval-p04-adapter.py");

function runAdapter(py, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(py, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => { stdout += String(c); });
    child.stderr.on("data", (c) => { stderr += String(c); });
    child.on("close", (code) => {
      if (code !== 0) reject(new Error(`adapter exit ${code}: ${(stderr || stdout).slice(0, 500)}`));
      else resolve({ stdout, stderr });
    });
  });
}

export async function runP04Adapter(opts = {}) {
  const scenarioId = opts.scenarioId ?? "TC-01";
  const model = opts.model ?? "qwen-test";
  if (!existsSync(ADAPTER_PY)) throw new Error("Tool-Eval Bench 3.2 venv python not found: " + ADAPTER_PY);
  const outDir = opts.outDir ?? mkdtempSync(join(tmpdir(), "oi-p04-"));
  const dataDir = mkdtempSync(join(tmpdir(), "oi-p04-data-"));
  const provider = await startScriptedProvider(opts.providerOpts ?? {});
  const grants = new GrantsStore(dataDir);
  grants.grant("local", "inference");
  const server = await startModelServer({
    mode: "oi",
    providerUrl: provider.url,
    dataDir,
    principal: "p04-adapter",
    runId: `p04-${Date.now()}`,
    profile: "full",
  });
  try {
    const started = Date.now();
    // Single execution; the adapter prints its JSON report on stdout.
    const { stdout } = await runAdapter(ADAPTER_PY, [
      ADAPTER_PATH,
      "--scenario", scenarioId,
      "--base-url", server.url,
      "--model", model,
    ], dataDir);
    const elapsedMs = Date.now() - started;
    const adapterReport = JSON.parse(stdout);
    const report = {
      harness: "P04 Profile B external adapter (original benchmark primitives)",
      scenarioId,
      model,
      integrationPoint: "adapter-owned bounded loop; OI runtime decides every model turn through production primitives; benchmark owns tool execution + scoring",
      measured: { elapsedMs, providerRequests: provider.requests.length, serverTraceTurns: server.traces.length },
      adapter: adapterReport,
      serverTrace: server.traces,
    };
    // P04-BC06: shareable report built with an explicit allowlist.
    const sanitized = {
      harness: report.harness,
      scenarioId: report.scenarioId,
      model: report.model,
      integrationPoint: report.integrationPoint,
      measured: report.measured,
      adapter: {
        scoring: {
          status: report.adapter.scoring.status,
          points: report.adapter.scoring.points,
          failureKind: report.adapter.scoring.failureKind,
        },
        decisionPath: report.adapter.decisionPath,
        toolCallCount: report.adapter.toolCallsMade.length,
        toolNames: report.adapter.toolCallsMade.map((c) => String(c).split("(")[0]),
        turns: report.adapter.turns,
        answered: report.adapter.answered,
      },
      serverTrace: report.serverTrace.map((t) => ({
        seq: t.seq, decision: t.decision, outcome: t.outcome,
        responseToolNames: t.responseToolNames, validation: t.validation,
        reproposal: t.reproposal, recovery: t.recovery, refusal: t.refusal,
        latencyMs: t.latencyMs,
      })),
    };
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "report.json"), JSON.stringify(sanitized, null, 2) + "\n");
    const originalPath = join(outDir, "report-original.json");
    const fd = openSync(originalPath, "wx", 0o600);
    try { writeFileSync(fd, JSON.stringify(report, null, 2) + "\n"); } finally { closeSync(fd); }
    report.reportPath = join(outDir, "report.json");
    report.originalPath = originalPath;
    return report;
  } finally {
    server.stop();
    provider.close();
    if (!opts.keepDataDirs) rmSync(dataDir, { recursive: true, force: true });
  }
}
