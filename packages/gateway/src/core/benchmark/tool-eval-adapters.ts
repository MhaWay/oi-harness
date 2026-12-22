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


export const TOOL_EVAL_FIXTURES_3_2 = {
  qwen4: {
    messages: [{ role: "user", content: "run the controlled command" }],
    tools: [{ type: "function", function: { name: "exec", parameters: { type: "object" } } }],
    expected: { tool_calls: [{ name: "exec", arguments: { command: "echo benchmark" } }] },
  },
  nemoChonkNano: {
    messages: [{ role: "user", content: "run the controlled command" }],
    tools: [{ type: "function", function: { name: "exec", parameters: { type: "object" } } }],
    expected: { tool_calls: [{ name: "exec", arguments: { command: "echo benchmark" } }] },
  },
} as const;

export function adaptToolEvalFixture(profile: "qwen4" | "nemoChonkNano", fixture: Record<string, unknown>) {
  return { ...fixture, benchmark: "tool-eval-bench-3.2", model: TOOL_EVAL_PROFILES[profile].modelId,
    generation: { ...TOOL_EVAL_PROFILES[profile].generation } };
}
