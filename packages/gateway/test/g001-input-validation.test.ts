import { test } from "node:test";
import assert from "node:assert/strict";
import { ExecutionAdapter } from "../src/core/execution-adapter.ts";

function rig() {
  let deviceCalls = 0;
  let toolCalls = 0;
  const deviceToolNames = new Map([
    ["phone:calendar.add", {
      deviceId: "phone", tool: "calendar.add",
      parameters: { type: "object", properties: { title: { type: "string" } }, required: ["title"], additionalProperties: false },
    }],
  ]);
  const adapter = new ExecutionAdapter({
    callDevice: async (_deviceId, method) => {
      deviceCalls++;
      return method === "fs.read" ? { content: "hello world" } : { ok: true };
    },
    callTool: async () => { toolCalls++; return { ok: true }; },
    memory: { search: () => [], add: () => ({ id: "x" }) },
    sessions: {},
    shareFile: () => null,
    webFetch: async () => ({}),
    runProcess: async () => ({}),
    deviceToolNames,
  } as any);
  return { adapter, deviceCalls: () => deviceCalls, toolCalls: () => toolCalls };
}

test("G001 input validation: malformed and incompatible arguments never dispatch", async () => {
  const { adapter, deviceCalls } = rig();
  for (const args of [{}, { command: 42 }, null, []]) {
    const result = await adapter.execute("exec", args, "invalid");
    assert.equal(result.isError, true);
    assert.equal(result.outcome?.cause, "invalid_tool_arguments");
    assert.equal(result.outcome?.effectState, "not_applied");
  }
  assert.equal(deviceCalls(), 0);
});

test("G001 input validation: unknown tools and device schema are fail-closed", async () => {
  const { adapter, deviceCalls, toolCalls } = rig();
  const unknown = await adapter.execute("not_a_real_tool", {}, "unknown");
  assert.equal(unknown.outcome?.cause, "invalid_tool_arguments");
  const missing = await adapter.execute("phone:calendar.add", {}, "missing");
  assert.equal(missing.outcome?.cause, "invalid_tool_arguments");
  const wrongType = await adapter.execute("phone:calendar.add", { title: 42 }, "wrong-type");
  assert.equal(wrongType.outcome?.cause, "invalid_tool_arguments");
  assert.equal(deviceCalls(), 0);
  assert.equal(toolCalls(), 0);
  const valid = await adapter.execute("phone:calendar.add", { title: "OI" }, "valid");
  assert.equal(valid.isError, false);
  assert.equal(toolCalls(), 1);
});

test("G001 input validation: edit_file aliases remain compatible", async () => {
  const { adapter, deviceCalls } = rig();
  const result = await adapter.execute("edit_file", {
    deviceId: "local", path: "/tmp/x", old: "world", new: "OI",
  }, "edit");
  assert.equal(result.isError, false);
  assert.equal(deviceCalls(), 2);
});
