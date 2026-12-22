// Offline Tool-Eval Bench 3.2 runner. Controlled provider doubles only.
import { provider, runScenario, runRawScenario, cleanup, observedMetrics } from "../../../test/g001-benchmark-helpers.ts";

export type ToolEvalMode = "raw" | "legacy" | "oi" | "all";

export async function runToolEvalBenchmark(opts: { profile: string; model: string; mode: ToolEvalMode }) {
  const modes = opts.mode === "all" ? ["legacy", "oi", "raw"] as const : [opts.mode] as const;
  const results: Record<string, unknown> = {};
  const replies = () => [
    { toolCalls: [{ name: "exec", args: { command: "echo benchmark" } }], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } },
    { content: "done", usage: { prompt_tokens: 12, completion_tokens: 1, total_tokens: 13 } },
  ];
  const scenarios: any[] = [];
  try {
    if (modes.includes("legacy") || modes.includes("oi") || modes.includes("raw")) {
      const legacy = await runScenario({ mode: "legacy", model: opts.model, models: [opts.model], replies: replies() });
      scenarios.push(legacy);
      if (modes.includes("legacy")) results.legacy = observedMetrics(legacy);
      if (modes.includes("oi")) {
        const oi = await runScenario({ mode: "oi", model: opts.model, models: [opts.model], replies: replies() });
        scenarios.push(oi);
        results.oi = observedMetrics(oi);
      }
      if (modes.includes("raw")) {
        const body = legacy.requests.find((request) => request.inference)?.body;
        const raw = await runRawScenario(body, replies());
        scenarios.push(raw);
        results.raw = observedMetrics(raw);
      }
    }
    return { profile: opts.profile, model: opts.model, modes: results,
      doubles: "Controlled HTTP provider/tokenizer/device doubles; no real model or platform service is used." };
  } finally {
    for (const scenario of scenarios.reverse()) cleanup(scenario);
  }
}
