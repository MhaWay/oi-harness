// G-R08-P03 — Tool-Eval execution bridge witness.
//
// Runs ONE ORIGINAL Tool-Eval Bench 3.2 scenario (TC-01) through RAW,
// LEGACY and OI with the benchmark's own CLI, orchestrator, tool execution
// and scoring. DISCLOSED DOUBLES: the upstream provider is a scripted
// transport double; token counts are deterministic estimates. The real
// units under test are the governed relay admission path (GrantsStore
// fail-closed check, governedAt/provenance, accounting), the real stores
// and the original benchmark scoring. No success evidence is manufactured.
// Node --experimental-strip-types: no enums/namespaces/parameter properties.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CLI, runBridge, startScriptedProvider } from "../../../scripts/tool-eval-bridge.mjs";
import { GrantsStore } from "../../../packages/core/src/index.ts";
import { ADAPTER_PY, runP04Adapter } from "../../../scripts/tool-eval-p04-run.mjs";
import { CHAT_SERVER_PY, runP04Chat } from "../../../scripts/tool-eval-p04-chatrun.mjs";
import { startModelServer } from "../../../scripts/oi-model-server.mjs";

test("P03-BR-01 original scenario completes through RAW, LEGACY and OI with original scoring", async (t) => {
  // P03-R3: the benchmark CLI is an external prerequisite; absence is
  // reported as a skip here and as prerequisite_missing by the runner.
  if (!existsSync(DEFAULT_CLI)) {
    t.skip("Tool-Eval Bench 3.2 CLI prerequisite missing");
    return;
  }
  const outDir = mkdtempSync(join(tmpdir(), "oi-p03-test-"));
  const report: any = await runBridge({ outDir });
  try {
    assert.equal(report.consistency.allCompleted, true);
    assert.equal(report.consistency.identicalAcrossModes, true);
    for (const mode of ["raw", "legacy", "oi"] as const) {
      const scoring = report.modes[mode].scoring;
      assert.equal(scoring.status, "pass", `${mode} scenario status`);
      assert.equal(scoring.points, 2, `${mode} original points`);
      assert.equal(scoring.summary, "Used get_weather with Berlin only.", `${mode} original summary`);
      // Tools executed exactly once, by the benchmark itself.
      assert.equal(scoring.toolCallsMade.length, 1, `${mode} single tool execution`);
      assert.match(String(scoring.toolCallsMade[0]), /get_weather\(location=Berlin\)/);
    }
    const oiTraces: any[] = report.modes.oi.trace;
    assert.ok(oiTraces.length >= 2, "oi trace has turns");
    assert.ok(oiTraces.every((t) => t.decision === "admitted"), "every oi turn admitted");
    assert.ok(oiTraces.every((t) => typeof t.governedAt === "number"), "governedAt recorded");
    assert.ok(oiTraces.every((t) => typeof t.estimatedInputTokens === "number" && t.estimatedInputTokens > 0), "accounting estimate recorded");
    // Sanitized traces: no message content ever leaves the relay.
    for (const t of oiTraces) {
      assert.equal(t.content, undefined);
      assert.equal(t.messages, undefined);
      assert.equal(t.rawBody, undefined);
    }
    // Identical generation limits between legacy and oi on the scenario turns.
    const oiLimits = oiTraces.filter((t) => t.toolCount === 12).map((t) => t.generationLimits);
    const legacyLimits: any[] = report.modes.legacy.trace.filter((t: any) => t.toolCount === 12).map((t: any) => t.generationLimits);
    assert.ok(oiLimits.length >= 1, "scenario turn present");
    assert.deepEqual(oiLimits, legacyLimits);
    assert.equal(report.modes.raw.harness, "none (direct provider)");
    assert.equal(report.modes.legacy.scoring.summary, report.modes.raw.scoring.summary);
    // P03-R2: the shareable report carries no original witness trace; the
    // protected local evidence keeps it with restricted permissions.
    const shared = JSON.parse(readFileSync(join(outDir, "report.json"), "utf-8"));
    assert.equal(shared.modes.raw.scoring.rawLog, undefined);
    assert.equal(shared.modes.oi.scoring.rawLog, undefined);
    const originalPath = join(outDir, "report-original.json");
    assert.ok(existsSync(originalPath), "protected original evidence exists");
    const original = JSON.parse(readFileSync(originalPath, "utf-8"));
    assert.ok(original.modes.oi.scoring.rawLog, "original evidence keeps the raw witness trace");
    // P03-R1: the generation limits ACTUALLY RECEIVED by the controlled
    // provider in RAW mode equal the legacy/OI scenario-turn limits.
    const rawLimits: any = report.modes.raw.measured.rawGenerationLimits;
    const parityLegacy: any[] = report.modes.legacy.trace.filter((t2: any) => t2.toolCount === 12).map((t2: any) => t2.generationLimits);
    assert.ok(Array.isArray(rawLimits) && rawLimits.length >= 1, "raw generation limits captured");
    assert.deepEqual(rawLimits, parityLegacy);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("P03-BR-02 OI admission is fail-closed without an explicit grant", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p03-deny-"));
  const provider = await startScriptedProvider();
  try {
    // No grant is created: the principal holds NO authority.
    const server: any = await startModelServer({ mode: "oi", providerUrl: provider.url, dataDir: dir, principal: "ungranted-principal" });
    try {
      const res = await fetch(server.url + "/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "qwen-test", messages: [{ role: "user", content: "hello" }] }),
      });
      assert.equal(res.status, 403);
      const body: any = await res.json();
      assert.equal(body.error.type, "admission_denied");
      assert.ok(server.traces.some((t: any) => t.decision === "denied"), "denial recorded in trace");
    } finally {
      server.stop();
    }
  } finally {
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P03-BR-03 legacy relay forwards without governance (disclosed baseline)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p03-legacy-"));
  const provider = await startScriptedProvider();
  try {
    const server: any = await startModelServer({ mode: "legacy", providerUrl: provider.url, dataDir: dir, principal: "baseline" });
    try {
      const res = await fetch(server.url + "/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "qwen-test", messages: [{ role: "user", content: "hello" }] }),
      });
      assert.equal(res.status, 200);
      const body: any = await res.json();
      assert.equal(body.choices[0].message.content, "ok");
      assert.ok(server.traces.every((t: any) => t.decision === "forwarded"), "legacy turns forwarded without admission");
      assert.ok(server.traces.every((t: any) => t.estimatedInputTokens === undefined), "legacy records no accounting");
    } finally {
      server.stop();
    }
  } finally {
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P03-BR-04 relay never fabricates success on provider transport failure", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p03-fault-"));
  // Reserve a port then close it: the provider is unreachable by construction.
  const probe = await import("node:http");
  const tmp = probe.createServer(() => {});
  await new Promise((r) => tmp.listen(0, "127.0.0.1", r));
  const deadPort = (tmp.address() as any).port;
  tmp.close();
  const grants = new (await import("@o-harness/core")).GrantsStore(dir);
  grants.grant("local", "inference");
  const server: any = await startModelServer({
    mode: "oi",
    providerUrl: `http://127.0.0.1:${deadPort}/v1`,
    dataDir: dir,
    principal: "bridge-operator",
  });
  try {
    const res = await fetch(server.url + "/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "qwen-test", messages: [{ role: "user", content: "hello" }] }),
    });
    assert.equal(res.status, 502);
    const body: any = await res.json();
    assert.equal(body.error.type, "relay_error");
    const last = server.traces[server.traces.length - 1];
    assert.equal(last.outcome, "transport_error");
    assert.equal(last.decision, "admitted");
    assert.ok(!("content" in last) || last.responseContentChars === undefined || last.responseContentChars === 0);
  } finally {
    server.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P04-BR-01 OI exercises validation, correction and governed recovery with original scoring", async (t) => {
  if (!existsSync(DEFAULT_CLI)) {
    t.skip("Tool-Eval Bench 3.2 CLI prerequisite missing");
    return;
  }
  const outDir = mkdtempSync(join(tmpdir(), "oi-p04-test-"));
  const report: any = await runBridge({ profile: "full", modes: ["raw", "oi"], outDir });
  try {
    // Original scoring preserved for the RAW baseline.
    assert.equal(report.modes.raw.scoring.status, "pass");
    const oi = report.modes.oi;
    assert.equal(oi.scoring.status, "pass");
    assert.equal(oi.scoring.points, 2);
    assert.equal(oi.scoring.toolCallsMade.length, 1);
    const trace: any[] = oi.trace;
    const recovered = trace.find((x) => x.recovery);
    assert.ok(recovered, "governed bounded retry recorded");
    assert.equal(recovered.recovery.attempts, 2);
    const validated = trace.find((x) => x.validation);
    assert.ok(validated, "validation recorded");
    assert.ok(validated.validation.some((v: any) => v.round === 0 && !v.valid && v.errorCategory === "required_field_missing"), "invalid call refused with structured category");
    assert.ok(validated.reproposal >= 1, "model re-proposed within budget");
    assert.equal(validated.correction, undefined, "no scenario-specific correction rule");
    // Sanitized shared report: decision path visible, raw trace absent.
    const shared = JSON.parse(readFileSync(join(outDir, "report.json"), "utf-8"));
    assert.equal(shared.modes.oi.scoring.rawLog, undefined);
    assert.ok(shared.modes.oi.trace.some((x: any) => x.validation && x.validation.length), "decision path visible in shared report");
    assert.ok(shared.modes.oi.trace.some((x: any) => x.reproposal >= 1), "reproposal recorded in shared report");
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

const GET_WEATHER_SCHEMA = {
  type: "function",
  function: {
    name: "get_weather",
    description: "Get current weather for a location.",
    parameters: {
      type: "object",
      properties: { location: { type: "string" }, units: { type: "string", enum: ["celsius", "fahrenheit"], default: "celsius" } },
      required: ["location"],
      additionalProperties: false,
    },
  },
};
const CALC_SCHEMA = {
  type: "function",
  function: {
    name: "calculator",
    description: "Evaluate a math expression.",
    parameters: { type: "object", properties: { expression: { type: "string" } }, required: ["expression"], additionalProperties: false },
  },
};

async function startGrantedOi(provider: any, serverOpts: any = {}) {
  const dir = mkdtempSync(join(tmpdir(), "oi-p04-w-"));
  const grants = new GrantsStore(dir);
  grants.grant("local", "inference");
  const server: any = await startModelServer({ mode: "oi", providerUrl: provider.url, dataDir: dir, principal: "witness-principal", ...serverOpts });
  return { dir, server };
}

async function chatRequest(server: any, body: any) {
  const res = await fetch(server.url + "/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

test("P04-W02 missing required parameter: structured observation then model-generated correction", async () => {
  const provider = await startScriptedProvider({ invalidToolArgs: true });
  const { dir, server } = await startGrantedOi(provider, { profile: "full" });
  try {
    const { status, body } = await chatRequest(server, {
      model: "qwen-test",
      messages: [{ role: "user", content: "What's the weather like in Berlin right now?" }],
      tools: [GET_WEATHER_SCHEMA],
      max_tokens: 100,
    });
    assert.equal(status, 200);
    const call = body.choices[0].message.tool_calls[0];
    assert.equal(call.function.name, "get_weather");
    assert.deepEqual(JSON.parse(call.function.arguments), { location: "Berlin" });
    const trace = server.traces.find((t: any) => t.validation);
    assert.ok(trace, "validation recorded");
    assert.ok(trace.validation.some((v: any) => v.round === 0 && !v.valid && v.errorCategory === "required_field_missing"), "structured error category");
    assert.equal(trace.reproposal, 1);
    assert.equal(trace.correction, undefined, "no scenario-specific correction rule");
  } finally {
    server.stop();
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P04-W03 second tool with different schema: same generic strategy without specific code", async () => {
  const provider = await startScriptedProvider({ secondToolInvalid: true });
  const { dir, server } = await startGrantedOi(provider, { profile: "full" });
  try {
    const { status, body } = await chatRequest(server, {
      model: "qwen-test",
      messages: [{ role: "user", content: "compute 2+2" }],
      tools: [CALC_SCHEMA],
      max_tokens: 100,
    });
    assert.equal(status, 200);
    const call = body.choices[0].message.tool_calls[0];
    assert.equal(call.function.name, "calculator");
    assert.deepEqual(JSON.parse(call.function.arguments), { expression: "2+2" });
    const trace = server.traces.find((t: any) => t.validation);
    assert.ok(trace.validation.some((v: any) => v.round === 0 && v.tool === "calculator" && v.errorCategory === "required_field_missing"), "same generic strategy on a different schema");
  } finally {
    server.stop();
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P04-W05 definitively invalid arguments: bounded termination with zero effects", async () => {
  const provider = await startScriptedProvider({ alwaysInvalid: true });
  const { dir, server } = await startGrantedOi(provider, { profile: "full" });
  try {
    const { status, body } = await chatRequest(server, {
      model: "qwen-test",
      messages: [{ role: "user", content: "What's the weather like in Berlin right now?" }],
      tools: [GET_WEATHER_SCHEMA],
      max_tokens: 100,
    });
    assert.equal(status, 422);
    assert.equal(body.error.type, "tool_validation_refusal");
    assert.equal(body.error.reason, "bounded_reproposal_exhausted");
    const trace = server.traces.find((t: any) => t.outcome === "tool_validation_refusal");
    assert.ok(trace, "refusal recorded");
    assert.equal(trace.reproposal, 2, "bounded budget exhausted");
  } finally {
    server.stop();
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P04-W06 tool absent from catalog: refusal with zero executions", async () => {
  const provider = await startScriptedProvider({ unknownTool: true });
  const { dir, server } = await startGrantedOi(provider, { profile: "full" });
  try {
    const { status, body } = await chatRequest(server, {
      model: "qwen-test",
      messages: [{ role: "user", content: "fly to the moon" }],
      tools: [GET_WEATHER_SCHEMA],
      max_tokens: 100,
    });
    assert.equal(status, 422);
    assert.equal(body.error.type, "tool_validation_refusal");
    const trace = server.traces.find((t: any) => t.outcome === "tool_validation_refusal");
    assert.ok(trace.validation.some((v: any) => v.errorCategory === "unknown_tool"), "unknown tool category");
    assert.equal(trace.reproposal, 2, "bounded budget exhausted");
  } finally {
    server.stop();
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P04-BC02-STD standard campaign: equal conditions, no induced fault, identical original scoring", async (t) => {
  if (!existsSync(DEFAULT_CLI)) {
    t.skip("Tool-Eval Bench 3.2 CLI prerequisite missing");
    return;
  }
  const outDir = mkdtempSync(join(tmpdir(), "oi-p04-std-"));
  const report: any = await runBridge({ campaign: "standard", profile: "full", modes: ["raw", "legacy", "oi"], outDir });
  try {
    assert.equal(report.campaign, "standard");
    assert.deepEqual(report.faultPolicy, { inducedFault: "none" });
    for (const mode of ["raw", "legacy", "oi"]) {
      assert.equal(report.modes[mode].scoring.status, "pass", `${mode} passes under standard conditions`);
      assert.equal(report.modes[mode].scoring.points, 2);
      assert.equal(report.comparison.modes[mode].governedRecovery, false, `${mode} has no recovery under standard conditions`);
    }
    assert.deepEqual(
      [report.modes.raw.scoring.points, report.modes.legacy.scoring.points, report.modes.oi.scoring.points],
      [2, 2, 2],
    );
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("P04-BC02-RES resilience campaign (W04/W07): equal fault policy, honest failures, governed recovery only where designed", async (t) => {
  if (!existsSync(DEFAULT_CLI)) {
    t.skip("Tool-Eval Bench 3.2 CLI prerequisite missing");
    return;
  }
  const outDir = mkdtempSync(join(tmpdir(), "oi-p04-res-"));
  const report: any = await runBridge({ campaign: "resilience", profile: "full", modes: ["raw", "legacy", "oi"], outDir });
  try {
    assert.equal(report.campaign, "resilience");
    assert.deepEqual(report.faultPolicy, { faultFirstInference: true });
    assert.deepEqual(report.comparison.faultPolicy, { faultFirstInference: true });
    // Equal fault policy reached every mode (honest per-mode outcomes):
    // RAW fails under the fault (no recovery mechanism at harness level).
    assert.notEqual(report.modes.raw.scoring.status, "pass", "raw fails honestly under the fault policy");
    // LEGACY's relay surfaces the fault (transport_error in its trace); its
    // final verdict is whatever the honest measurement shows.
    assert.ok(report.modes.legacy.trace.some((x: any) => x.outcome === "transport_error"), "fault reached the legacy relay");
    // OI recovers through its governed bounded retry (production decision path).
    assert.equal(report.modes.oi.scoring.status, "pass");
    assert.equal(report.modes.oi.scoring.points, 2);
    assert.equal(report.comparison.modes.oi.governedRecovery, true, "governed recovery recorded in comparison");
    assert.equal(report.comparison.modes.raw.governedRecovery, false);
    // Sanitized comparison carries no free text.
    const shared = JSON.parse(readFileSync(join(outDir, "report.json"), "utf-8"));
    assert.equal(shared.comparison.modes.raw.verdict !== undefined, true);
    assert.equal(shared.modes.oi.scoring.summary, undefined);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("P04-BC03-W01 original scenario through the OI runtime with original benchmark primitives owning the loop", async (t) => {
  if (!existsSync(ADAPTER_PY)) {
    t.skip("Tool-Eval Bench 3.2 venv python prerequisite missing");
    return;
  }
  const outDir = mkdtempSync(join(tmpdir(), "oi-p04-w01-"));
  const report: any = await runP04Adapter({ outDir });
  try {
    // Original scoring through the runtime, owned by the benchmark primitives.
    assert.equal(report.adapter.scoring.status, "pass");
    assert.equal(report.adapter.scoring.points, 2);
    assert.equal(report.adapter.toolCallsMade.length, 1);
    const dp: any[] = report.adapter.decisionPath;
    assert.ok(dp.some((d) => d.outcome === "tool_executed_by_benchmark"), "tool executed by the benchmark");
    assert.ok(dp.some((d) => d.outcome === "final_answer"), "final answer closed the loop");
    // Governance: every model turn admitted by the OI runtime.
    assert.ok(report.serverTrace.length >= 2);
    assert.ok(report.serverTrace.every((t2: any) => t2.decision === "admitted"), "all turns admitted");
    // Privacy: the shared report carries no free-text summary; the protected
    // original keeps it.
    const shared = JSON.parse(readFileSync(join(outDir, "report.json"), "utf-8"));
    assert.equal(shared.adapter.scoring.summary, undefined);
    const original = JSON.parse(readFileSync(join(outDir, "report-original.json"), "utf-8"));
    assert.ok(original.adapter.scoring.summary, "protected evidence keeps the summary");
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

const EXEC_SCHEMA = {
  type: "function",
  function: {
    name: "exec",
    description: "Run a shell command.",
    parameters: { type: "object", properties: { command: { type: "string" }, cwd: { type: "string" } }, required: ["command"], additionalProperties: false },
  },
};

test("P04-W06-B runtime-known tool absent from scenario catalog: refusal", async () => {
  const provider = await startScriptedProvider({ localToolInvalid: true });
  const { dir, server } = await startGrantedOi(provider, { profile: "full" });
  try {
    const { status, body } = await chatRequest(server, {
      model: "qwen-test",
      messages: [{ role: "user", content: "run something" }],
      tools: [GET_WEATHER_SCHEMA],
      max_tokens: 100,
    });
    assert.equal(status, 422);
    assert.equal(body.error.type, "tool_validation_refusal");
    const trace = server.traces.find((t: any) => t.outcome === "tool_validation_refusal");
    assert.ok(trace.validation.some((v: any) => v.tool === "exec" && v.errorCategory === "unknown_tool"), "exec refused as absent from catalog");
  } finally {
    server.stop();
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P04-W06-C same tool explicitly present in catalog: scenario-schema validation", async () => {
  const provider = await startScriptedProvider({ localToolInvalid: true });
  const { dir, server } = await startGrantedOi(provider, { profile: "full" });
  try {
    const { status, body } = await chatRequest(server, {
      model: "qwen-test",
      messages: [{ role: "user", content: "run something" }],
      tools: [GET_WEATHER_SCHEMA, EXEC_SCHEMA],
      max_tokens: 100,
    });
    assert.equal(status, 200);
    const call = body.choices[0].message.tool_calls[0];
    assert.equal(call.function.name, "exec");
    assert.deepEqual(JSON.parse(call.function.arguments), { command: "echo hi" });
    const trace = server.traces.find((t: any) => t.validation);
    assert.ok(trace.validation.some((v: any) => v.round === 0 && v.tool === "exec" && !v.valid), "scenario-schema validation applied");
  } finally {
    server.stop();
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P04-BC06-W synthetic argument value absent from shared report, kept in protected evidence", async (t) => {
  if (!existsSync(ADAPTER_PY)) {
    t.skip("Tool-Eval Bench 3.2 venv python prerequisite missing");
    return;
  }
  const marker = "ZZUNIQUE777";
  const outDir = mkdtempSync(join(tmpdir(), "oi-p04-priv-"));
  const report: any = await runP04Adapter({ outDir, providerOpts: { uniqueArgValue: marker } });
  try {
    const sharedText = readFileSync(join(outDir, "report.json"), "utf-8");
    assert.ok(!sharedText.includes(marker), "synthetic argument value absent from the whole shared JSON");
    const originalText = readFileSync(join(outDir, "report-original.json"), "utf-8");
    assert.ok(originalText.includes(marker), "synthetic argument value kept in the protected evidence");
    const shared = JSON.parse(sharedText);
    assert.deepEqual(shared.adapter.toolNames, ["get_weather"]);
    assert.equal(shared.adapter.toolCallCount, 1);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

for (const profile of ["legacy", "oi"] as const) {
  test(`P04-BC03-CHAT-${profile}: ChatRuntime ${profile} context with benchmark primitives owning execution/scoring`, async (t) => {
    if (!existsSync(CHAT_SERVER_PY)) {
      t.skip("Tool-Eval Bench 3.2 venv python prerequisite missing");
      return;
    }
    const outDir = mkdtempSync(join(tmpdir(), `oi-p04-chat-${profile}-`));
    const report: any = await runP04Chat({ profile, outDir });
    try {
      // Original scoring through the ChatRuntime loop.
      assert.equal(report.scoring.status, "pass");
      assert.equal(report.scoring.points, 2);
      assert.equal(report.scoring.toolCalls.length, 1);
      // Sanitized shared report: allowlist only.
      const shared = JSON.parse(readFileSync(join(outDir, "report.json"), "utf-8"));
      assert.equal(shared.scoring.summary, undefined);
      assert.deepEqual(shared.scoring.toolNames, ["get_weather"]);
      assert.equal(shared.scoring.toolCallCount, 1);
      // Protected evidence keeps the original content.
      const original = JSON.parse(readFileSync(join(outDir, "report-original.json"), "utf-8"));
      assert.ok(original.scoring.summary, "protected evidence keeps the summary");
      assert.ok(original.toolSteps.length >= 1, "protected evidence keeps the tool steps");
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });
}

test("P04-W10 production validation error recovered through the OI production path", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) {
    t.skip("Tool-Eval Bench 3.2 venv python prerequisite missing");
    return;
  }
  const outDir = mkdtempSync(join(tmpdir(), "oi-p04-w10-"));
  const report: any = await runP04Chat({ profile: "oi", providerOpts: { invalidToolArgs: true }, outDir });
  try {
    // The production path refused the invalid call (observed refusal).
    assert.ok(report.measured.productionRefusalObservations >= 1, "production refusal observed");
    // Recovery: the model re-proposed and the original handler executed once.
    assert.equal(report.scoring.status, "pass");
    assert.equal(report.scoring.points, 2);
    assert.equal(report.scoring.toolCalls.length, 1);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("P04-W11 scoring receives exclusively effects observed by the original handler", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) {
    t.skip("Tool-Eval Bench 3.2 venv python prerequisite missing");
    return;
  }
  const outDir = mkdtempSync(join(tmpdir(), "oi-p04-w11-"));
  const report: any = await runP04Chat({ profile: "oi", providerOpts: { invalidToolArgs: true }, outDir });
  try {
    // The refused call is NOT in the scoring state: only handler-observed effects.
    assert.equal(report.scoring.toolCalls.length, 1);
    assert.ok(report.scoring.toolCalls[0].includes("get_weather"));
    // The protected evidence keeps the full step path (refusal + valid step).
    const original = JSON.parse(readFileSync(join(outDir, "report-original.json"), "utf-8"));
    assert.ok(original.toolSteps.length >= 2, "protected evidence shows refusal and valid step");
    // The shared report carries no argument values.
    const sharedText = readFileSync(join(outDir, "report.json"), "utf-8");
    assert.ok(!sharedText.includes("Berlin"), "no argument values in shared report");
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});
