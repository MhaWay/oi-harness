#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { runToolEvalBenchmark } from "../packages/gateway/src/core/benchmark/tool-eval-runner.ts";

const args = process.argv.slice(2).filter((arg) => arg !== "--");
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const profile = option("--profile", "qwen4");
const model = option("--model", profile === "nemoChonkNano" ? "nemo-chonk-nano-test" : "qwen-test");
const mode = option("--mode", "all");
const output = option("--output", "");
try {
  const result = await runToolEvalBenchmark({ profile, model, mode });
  const text = JSON.stringify({ command: `node scripts/tool-eval-bench.mjs --profile ${profile} --mode ${mode} --model ${model}`, ...result }, null, 2);
  if (output) writeFileSync(output, text + "\n");
  else console.log(text);
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
}
