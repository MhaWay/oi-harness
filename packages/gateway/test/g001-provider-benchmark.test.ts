// G-001 provider degradation and input-validation regressions.
// The controlled HTTP provider and tokenizer are disclosed doubles.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runScenario, cleanup, inferenceRequests } from "./g001-benchmark-helpers.ts";
import type { Reply } from "./g001-benchmark-helpers.ts";

test("G001 provider matrix: valid tool call executes once and feeds the real loop", async () => {
  const result = await runScenario({ replies: [
    { toolCalls: [{ name: "exec", args: { command: "echo g001" } }] },
    { content: "valid-call-completed" },
  ] });
  try {
    assert.equal(result.outcome, "resolved", result.error);
    assert.equal(result.text, "valid-call-completed");
    assert.equal(result.deviceCalls.length, 1);
    assert.equal(result.deviceCalls[0].method, "exec");
    assert.equal(inferenceRequests(result).length, 2);
  } finally { cleanup(result); }
});

test("G001 provider matrix: malformed and incomplete tool calls never cause a device effect", async () => {
  const malformed = await runScenario({ replies: [
    { toolCalls: [{ name: "exec", rawArgs: "{not-json" }] },
    { content: "malformed-handled" },
  ] });
  const incomplete = await runScenario({ replies: [
    { rawSse: "data: " + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, type: "function", function: { name: "exec" } }] } }] }) + "\n\ndata: [DONE]\n\n" },
    { content: "incomplete-handled" },
  ] });
  try {
    assert.equal(malformed.deviceCalls.length, 0, "malformed arguments must not dispatch: " + JSON.stringify({ outcome: malformed.outcome, text: malformed.text, error: malformed.error }));
    assert.equal(incomplete.deviceCalls.length, 0, "incomplete tool call must not dispatch: " + JSON.stringify({ outcome: incomplete.outcome, text: incomplete.text, error: incomplete.error }));
  } finally { cleanup(malformed); cleanup(incomplete); }
});

test("G001 provider matrix: unknown tool and incompatible arguments are explicit non-effects", async () => {
  const unknown = await runScenario({ replies: [
    { toolCalls: [{ name: "not_a_real_tool", args: {} }] },
    { content: "unknown-handled" },
  ] });
  const incompatible = await runScenario({ replies: [
    { toolCalls: [{ name: "exec", args: { command: 42 } }] },
    { content: "incompatible-handled" },
  ] });
  try {
    assert.equal(unknown.deviceCalls.length, 0, "unknown tool must not reach the device");
    assert.equal(incompatible.deviceCalls.length, 0, "incompatible arguments must not reach the device");
    assert.ok(unknown.outcome === "error" || unknown.text !== undefined);
    assert.ok(incompatible.outcome === "error" || incompatible.text !== undefined);
  } finally { cleanup(unknown); cleanup(incompatible); }
});

test("G001 provider matrix: interrupted stream, HTTP unavailable, timeout and context overflow terminate explicitly", async () => {
  const interrupted = await runScenario({ replies: [{ destroy: true }] });
  const unavailable = await runScenario({ replies: [{ status: 503, body: "provider unavailable" }] });
  const controller = new AbortController();
  const timeout = runScenario({ replies: [{ hold: true }], signal: controller.signal });
  setTimeout(() => controller.abort(), 50);
  const timed = await timeout;
  const overflow = await runScenario({ contextWindow: 64 });
  try {
    assert.match(String(interrupted.text ?? ""), /fetch failed/i, "interrupted stream must be explicit");
    assert.match(String(unavailable.text ?? ""), /503|unavailable/i, "provider unavailable must be explicit");
    assert.match(String(timed.text ?? ""), /stopped|abort/i, "aborted provider wait must be explicit");
    assert.equal(overflow.outcome, "error", "context overflow must fail closed");
    assert.equal(inferenceRequests(overflow).length, 0, "overflow must be refused before inference");
    assert.equal(interrupted.deviceCalls.length + unavailable.deviceCalls.length + timed.deviceCalls.length, 0);
  } finally { cleanup(interrupted); cleanup(unavailable); cleanup(timed); cleanup(overflow); }
});

test("G001 provider matrix: repeated identical calls hit the real death-loop bound", async () => {
  const result = await runScenario({ replies: [
    { toolCalls: [{ name: "exec", args: { command: "same" } }] },
    { toolCalls: [{ name: "exec", args: { command: "same" } }] },
    { toolCalls: [{ name: "exec", args: { command: "same" } }] },
    { toolCalls: [{ name: "exec", args: { command: "same" } }] },
    { content: "must-not-be-needed" },
  ] });
  try {
    assert.ok(result.deviceCalls.length <= 4, "death-loop must bound device execution");
    assert.equal(result.outcome, "resolved");
    assert.match(String(result.text), /death|loop|turn|controlled|same|empty reply/i);
  } finally { cleanup(result); }
});

test("G001 provider matrix: model selection is explicit and unknown models fail closed", async () => {
  const known = await runScenario({ model: "qwen-test", models: ["other-model"], replies: [{ content: "known" }] });
  const switched = await runScenario({ model: "other-model", models: ["other-model"], replies: [{ content: "switched" }] });
  const unknown = await runScenario({ model: "missing-model", models: ["other-model"], replies: [{ content: "never" }] });
  try {
    assert.equal(known.outcome, "resolved", known.error);
    assert.equal(switched.outcome, "resolved", switched.error);
    assert.equal(inferenceRequests(known)[0]?.body.model, "qwen-test");
    assert.equal(inferenceRequests(switched)[0]?.body.model, "other-model");
    assert.equal(unknown.outcome, "error");
    assert.equal(inferenceRequests(unknown).length, 0);
    assert.equal(unknown.deviceCalls.length, 0);
    // Open-mission model switching across restart remains NOT_MEASURED until
    // the real-platform G-R08 validation; no synthetic evidence is emitted.
  } finally { cleanup(known); cleanup(switched); cleanup(unknown); }
});
