// OI — P13: Adaptive Context Selection — A1 availability-only selector tests.
// Verifies the deterministic capability-selection engine
// (src/core/capability-selection.ts): grant-key resolution, availability
// filtering against the runtime authority snapshot, fail-safe fallback when
// the authority is unavailable, grant-based generality (a granted LOCAL tool
// is exposed), and determinism.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GrantsStore } from "@o-harness/core";
import { acquireAuthority } from "../src/core/authority.ts";
import { resolveGrantKey, selectAvailableCapabilities } from "../src/core/capability-selection.ts";
import type { WireToolDef } from "../src/core/capability-selection.ts";

function tool(name: string): WireToolDef {
  return {
    type: "function",
    function: { name, description: "desc", parameters: { type: "object", properties: {} } },
  };
}

test("resolveGrantKey: device-prefixed names split; bare names default to local", () => {
  assert.deepEqual(resolveGrantKey("scenario:get_weather"), { deviceId: "scenario", tool: "get_weather" });
  assert.deepEqual(resolveGrantKey("exec"), { deviceId: "local", tool: "exec" });
  assert.deepEqual(resolveGrantKey("phone:send_sms"), { deviceId: "phone", tool: "send_sms" });
  // first colon wins; the remainder stays in the tool part
  assert.deepEqual(resolveGrantKey("dev:sub:tool"), { deviceId: "dev", tool: "sub:tool" });
});

test("A1: exposes only granted tools; hides ungranted (benchmark LOCAL_TOOLS case)", () => {
  const dir = mkdtempSync(join(tmpdir(), "p13-cap-"));
  try {
    const grants = new GrantsStore(dir);
    grants.grant("scenario", "get_weather");
    grants.grant("scenario", "send_sms");
    const authority = acquireAuthority({ grants, principalId: "p13-test" });
    assert.equal(authority.status, "available");

    const toolDefs = [
      tool("exec"),                   // local, NOT granted -> hidden
      tool("read_file"),              // local, NOT granted -> hidden
      tool("memory_search"),          // local, NOT granted -> hidden
      tool("scenario:get_weather"),   // granted -> exposed
      tool("scenario:send_sms"),      // granted -> exposed
    ];
    const result = selectAvailableCapabilities({ toolDefs, authority });
    assert.equal(result.fallbackUsed, false);
    assert.equal(result.mode, "availability");
    assert.deepEqual(result.exposedTools, ["scenario:get_weather", "scenario:send_sms"]);
    assert.deepEqual(result.hiddenTools, ["exec", "read_file", "memory_search"]);
    assert.deepEqual(result.toolDefs.map((t) => t.function.name), ["scenario:get_weather", "scenario:send_sms"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("A1: mechanism is grant-based, not hardcoded — a granted LOCAL tool is exposed", () => {
  const dir = mkdtempSync(join(tmpdir(), "p13-cap-"));
  try {
    const grants = new GrantsStore(dir);
    grants.grant("local", "exec"); // explicitly grant the local exec tool
    const authority = acquireAuthority({ grants, principalId: "p13-test" });
    const toolDefs = [tool("exec"), tool("scenario:get_weather")];
    const result = selectAvailableCapabilities({ toolDefs, authority });
    assert.deepEqual(result.exposedTools, ["exec"]);
    assert.deepEqual(result.hiddenTools, ["scenario:get_weather"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("A1: falls back to the FULL catalog when the authority snapshot is unavailable", () => {
  const toolDefs = [tool("exec"), tool("scenario:get_weather")];
  const authority = { status: "unavailable", reason: "grants store not wired" } as const;
  const result = selectAvailableCapabilities({ toolDefs, authority });
  assert.equal(result.fallbackUsed, true);
  assert.deepEqual(result.toolDefs, toolDefs); // full catalog unchanged
  assert.deepEqual(result.hiddenTools, []);
  assert.deepEqual(result.exposedTools, ["exec", "scenario:get_weather"]);
});

test("A1: available-but-empty grants hide every tool (AUTH-04: empty != unavailable)", () => {
  const dir = mkdtempSync(join(tmpdir(), "p13-cap-"));
  try {
    const grants = new GrantsStore(dir); // no grants at all
    const authority = acquireAuthority({ grants, principalId: "p13-test" });
    assert.equal(authority.status, "available");
    const toolDefs = [tool("exec"), tool("scenario:get_weather")];
    const result = selectAvailableCapabilities({ toolDefs, authority });
    assert.equal(result.fallbackUsed, false);
    assert.deepEqual(result.exposedTools, []);
    assert.deepEqual(result.hiddenTools, ["exec", "scenario:get_weather"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("A1: deterministic — same input yields the same output", () => {
  const dir = mkdtempSync(join(tmpdir(), "p13-cap-"));
  try {
    const grants = new GrantsStore(dir);
    grants.grant("scenario", "get_weather");
    const authority = acquireAuthority({ grants, principalId: "p13-test" });
    const toolDefs = [tool("exec"), tool("scenario:get_weather"), tool("read_file")];
    const a = selectAvailableCapabilities({ toolDefs, authority });
    const b = selectAvailableCapabilities({ toolDefs, authority });
    assert.deepEqual(a, b);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
