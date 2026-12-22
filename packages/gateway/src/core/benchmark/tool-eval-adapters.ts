// G-R07-F2: deterministic Tool-Eval Bench adapters. No Spark service is used.
export const TOOL_EVAL_PROFILES = {
  qwen4: { modelId: "qwen-test", generation: { temperature: 0 } },
  nemoChonkNano: { modelId: "nemo-chonk-nano-test", generation: { temperature: 0 } },
} as const;

export function adaptToolEvalRequest(profile: "qwen4" | "nemoChonkNano", request: Record<string, unknown>) {
  const selected = TOOL_EVAL_PROFILES[profile];
  return { ...request, model: selected.modelId, generation: { ...selected.generation } };
}

export function adaptToolEvalResult(profile: "qwen4" | "nemoChonkNano", result: Record<string, unknown>) {
  return { ...result, profile, adapter: "tool-eval-bench-v1" };
}
