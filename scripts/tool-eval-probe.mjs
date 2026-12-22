#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { provider } from "../packages/gateway/test/g001-benchmark-helpers.ts";

const mode = process.argv[2] ?? "probe";
const cli = "/home/mhaway/benchmarks/tool-eval-3.2/.venv/bin/tool-eval-bench";
if (!existsSync(cli)) throw new Error("Tool-Eval Bench 3.2 CLI not found: " + cli);
const rig = await provider([{ toolCalls: [{ name: "probe_ping", args: { value: "ok" } }] }, { content: "done" }]);
const args = mode === "dry-run"
  ? ["run", "--dry-run", "--base-url", rig.url, "--model", "qwen-test", "--json", "--redact-url"]
  : ["probe", "--base-url", rig.url, "--model", "qwen-test", "--check-tools", "--json", "--redact-url"];
const child = spawn(cli, args, { stdio: ["ignore", "pipe", "pipe"] });
let stdout = "", stderr = "";
child.stdout.on("data", (chunk) => { stdout += String(chunk); });
child.stderr.on("data", (chunk) => { stderr += String(chunk); });
const code = await new Promise((resolve) => child.on("close", resolve));
rig.close();
if (code !== 0) {
  console.error(stderr || stdout);
  process.exitCode = code ?? 1;
} else {
  console.log(JSON.stringify({ mode, status: "ok", cli, output: (stdout || stderr).slice(0, 12000) }, null, 2));
}
