#!/usr/bin/env node
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

const args = process.argv.slice(2).filter((arg) => arg !== "--");
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const output = option("--output", "/tmp/tool-eval-campaign.json");
const cli = "/home/mhaway/benchmarks/tool-eval-3.2/.venv/bin/tool-eval-bench";
const child = spawn(cli, ["run", "--dry-run", "--json", "--redact-url"], { stdio: ["ignore", "pipe", "pipe"] });
let stdout = "", stderr = "";
child.stdout.on("data", (chunk) => { stdout += String(chunk); });
child.stderr.on("data", (chunk) => { stderr += String(chunk); });
const code = await new Promise((resolve) => child.on("close", resolve));
if (code !== 0) {
  console.error(stderr || stdout);
  process.exitCode = code ?? 1;
} else {
  const start = stdout.indexOf("{");
  const end = stdout.lastIndexOf("}");
  const dryRun = start >= 0 && end >= start ? JSON.parse(stdout.slice(start, end + 1)) : { raw: stdout };
  const campaign = {
    benchmark: "tool-eval-bench-3.2",
    source: "/home/mhaway/benchmarks/tool-eval-3.2",
    validation: { command: "tool-eval-bench run --dry-run --json --redact-url", exitCode: code, result: dryRun },
    matrix: {
      models: [
        { id: "Qwen4 35B", RAW: "pending", LEGACY: "pending", OI: "pending" },
        { id: "NemoChonk Nano", RAW: "pending", LEGACY: "pending", OI: "pending" },
      ],
      sparkAuthorization: "pending",
      endpoint: "pending-authorized-openai-compatible-endpoint",
    },
    originalResultsPreserved: true,
    memoryIsolation: "fresh temporary data directory per independent scenario",
    singleModeExecution: true,
    realModelValidation: "NOT_PERFORMED",
  };
  writeFileSync(output, JSON.stringify(campaign, null, 2) + "\n");
  console.log(JSON.stringify({ status: "ok", output, scenarios: dryRun.total_scenarios ?? null }, null, 2));
}
