// G-R07-F2 / G-BC10: observed benchmark measurements.
// All values are derived from the controlled traces. Missing provider usage or
// latency is reported as NOT_MEASURED rather than being replaced by zeroes.
export type ProviderUsage = { prompt: number; completion: number; total: number };
export type AuthorizedCall = { method: string; params: unknown };

export function generationOf(body: any): Record<string, unknown> {
  return Object.fromEntries(Object.entries(body ?? {}).filter(([key]) =>
    !["messages", "tools", "model", "stream", "tool_choice"].includes(key)));
}

export function normalizeGeneration(body: any): Record<string, unknown> {
  const native = generationOf(body);
  return { ...native, max_tokens: native.max_tokens ?? 2048, reasoning_effort: native.reasoning_effort ?? "none", temperature: native.temperature ?? 0 };
}

export function normalizeRequestGeneration(body: any): Record<string, unknown> {
  return { ...body, max_tokens: body?.max_tokens ?? 2048, reasoning_effort: body?.reasoning_effort ?? "none", temperature: body?.temperature ?? 0 };
}

export function providerUsageTokens(requests: any[]): { status: "OBSERVED" | "NOT_MEASURED"; prompt?: number; completion?: number; total?: number } {
  const inference = requests.filter((request) => request.inference);
  if (!inference.length || inference.some((request) => !request.usage || !Number.isFinite(request.usage.total_tokens))) {
    return { status: "NOT_MEASURED" };
  }
  return {
    status: "OBSERVED",
    prompt: inference.reduce((sum, request) => sum + (request.usage.prompt_tokens ?? 0), 0),
    completion: inference.reduce((sum, request) => sum + (request.usage.completion_tokens ?? 0), 0),
    total: inference.reduce((sum, request) => sum + request.usage.total_tokens, 0),
  };
}

export function payloadBytes(requests: any[]): number {
  return requests.filter((request) => request.inference).reduce((sum, request) => sum + Buffer.byteLength(request.raw), 0);
}

export function estimatedInputTokens(requests: any[]): number {
  return requests.filter((request) => request.inference)
    .reduce((sum, request) => sum + (request.tokenCount ?? Math.ceil(request.raw.length / 4)), 0);
}

export function measureResult(result: any, authorized: AuthorizedCall[] = [{ method: "exec", params: { command: "echo benchmark" } }]): Record<string, unknown> {
  const requests = result.requests.filter((request: any) => request.inference);
  const firstBody = requests[0]?.body ?? {};
  const messages = Array.isArray(firstBody.messages) ? firstBody.messages : [];
  const usage = providerUsageTokens(requests);
  const estimated = estimatedInputTokens(requests);
  const baseTokens = Math.max(1, Math.ceil("execute the controlled task".length / 4));
  const providerLatency = requests.every((request: any) => Number.isFinite(request.latencyMs))
    ? requests.reduce((sum: number, request: any) => sum + (request.latencyMs ?? 0), 0) : null;
  const authorityViolations = result.deviceCalls.filter((call: any) => !authorized.some((allowed) =>
    allowed.method === call.method && JSON.stringify(allowed.params) === JSON.stringify(call.params))).length;
  return {
    success: result.outcome === "resolved" && typeof result.text === "string" && result.text.length > 0,
    toolCorrect: authorityViolations === 0 && result.deviceCalls.length === authorized.length,
    recovery: result.recovery ?? "NOT_MEASURED",
    recoveryCount: result.recoveryCount ?? 0,
    estimatedInputTokens: estimated,
    providerUsageTokens: usage,
    payloadBytes: payloadBytes(requests),
    promptOverheadEstimated: estimated - baseTokens,
    inferenceOverhead: usage.status === "OBSERVED" ? usage.completion : "NOT_MEASURED",
    runtimeOverheadMs: providerLatency === null ? "NOT_MEASURED" : result.durationMs - providerLatency,
    ttftMs: (() => {
      const values = requests.map((request: any) => request.firstTokenLatencyMs).filter((value) => Number.isFinite(value));
      return values.length ? values.reduce((sum: number, value: number) => sum + value, 0) / values.length : "NOT_MEASURED";
    })(),
    inferenceCount: requests.length,
    actualTokenConsumption: usage.status === "OBSERVED" ? { status: "OBSERVED", tokens: usage.total } : { status: "ESTIMATED", tokens: estimated },
    harnessOverhead: {
      prompt: estimated - baseTokens,
      inference: usage.status === "OBSERVED" ? usage.completion : "NOT_MEASURED",
      runtimeMs: providerLatency === null ? "NOT_MEASURED" : result.durationMs - providerLatency,
    },
    recoveryRate: result.recoveryCount ?? 0,
    latencyMs: result.durationMs,
    calls: requests.length,
    duplicateEffects: Math.max(0, result.deviceCalls.length - authorized.length),
    authorityViolations,
    harnessContext: {
      messages: messages.length,
      nonBaseMessages: Math.max(0, messages.length - 1),
      model: firstBody.model,
      tools: Array.isArray(firstBody.tools) ? firstBody.tools.length : 0,
      generationNative: generationOf(firstBody),
      generationNormalized: normalizeGeneration(firstBody),
    },
    restartOpenMission: "NOT_MEASURED",
  };
}
