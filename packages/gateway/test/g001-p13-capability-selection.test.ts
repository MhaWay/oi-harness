// OI — P13: Adaptive Context Selection — A1 availability-only selector tests
// + F02 visibility-boundary corrections.
// Verifies the deterministic capability-selection engine
// (src/core/capability-selection.ts): grant-key resolution, availability
// filtering against the runtime authority snapshot, the F02 visibility
// boundary (authority unavailable => NEVER the full catalog; perimeter-only
// or fail-closed), the approval-usable exemption (absence of an explicit
// grant must not hide perimeter capabilities), grant-based generality (a
// granted LOCAL tool is exposed), and determinism.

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
    assert.equal(result.failClosed, false);
    assert.equal(result.exposureState, "granted");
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

// F02 — the fail-safe correction: when the authority snapshot is NOT
// available the selector NEVER discloses the full catalog (that would expose
// the existence, names and schemas of capabilities that may be private /
// not-visible to the principal — a visibility-boundary violation).
test("F02: authority unavailable WITHOUT perimeter -> FAIL CLOSED (full catalog NOT exposed)", () => {
  const toolDefs = [tool("exec"), tool("scenario:get_weather")];
  const authority = { status: "unavailable", reason: "grants store not wired" } as const;
  const result = selectAvailableCapabilities({ toolDefs, authority });
  assert.equal(result.failClosed, true);
  assert.equal(result.exposureState, "fail-closed");
  // The FULL catalog is NOT exposed: nothing is disclosed.
  assert.deepEqual(result.toolDefs, []);
  assert.deepEqual(result.exposedTools, []);
  assert.deepEqual(result.hiddenTools, ["exec", "scenario:get_weather"]);
  assert.ok(result.selectionReason.includes("FAIL CLOSED"));
});

test("F02: authority unavailable WITH perimeter -> ONLY the certainly-visible subset (never the full catalog)", () => {
  const toolDefs = [tool("exec"), tool("scenario:get_weather"), tool("read_file")];
  const authority = { status: "unavailable", reason: "grants store threw" } as const;
  const result = selectAvailableCapabilities({
    toolDefs,
    authority,
    visibilityPerimeter: ["scenario:get_weather"],
  });
  assert.equal(result.failClosed, false);
  assert.equal(result.exposureState, "perimeter");
  // Only the perimeter tool is exposed; the full catalog is NOT disclosed.
  assert.deepEqual(result.toolDefs, [tool("scenario:get_weather")]);
  assert.deepEqual(result.exposedTools, ["scenario:get_weather"]);
  assert.deepEqual(result.hiddenTools, ["exec", "read_file"]);
});

test("F02: authority unavailable + EMPTY perimeter -> fail closed (an empty perimeter is not a perimeter)", () => {
  const toolDefs = [tool("exec")];
  const authority = { status: "unavailable", reason: "not wired" } as const;
  const result = selectAvailableCapabilities({ toolDefs, authority, visibilityPerimeter: [] });
  assert.equal(result.failClosed, true);
  assert.equal(result.exposureState, "fail-closed");
  assert.deepEqual(result.toolDefs, []);
});

test("F02: unknown authority state -> fail closed (no privileged exposure)", () => {
  const toolDefs = [tool("exec"), tool("scenario:get_weather")];
  const authority = { status: "transient-error" } as unknown as import("../src/core/authority.ts").AuthoritySnapshot;
  const result = selectAvailableCapabilities({ toolDefs, authority, visibilityPerimeter: ["scenario:get_weather"] });
  // An unverifiable/unknown state must not elevate to perimeter exposure.
  assert.equal(result.failClosed, true);
  assert.equal(result.exposureState, "fail-closed");
  assert.deepEqual(result.toolDefs, []);
});

test("F02: absence of an explicit grant does NOT hide approval-usable perimeter capabilities (granted UNION perimeter)", () => {
  const dir = mkdtempSync(join(tmpdir(), "p13-cap-"));
  try {
    const grants = new GrantsStore(dir);
    grants.grant("scenario", "get_weather"); // send_sms has NO standing grant
    const authority = acquireAuthority({ grants, principalId: "p13-test" });
    const toolDefs = [tool("exec"), tool("scenario:get_weather"), tool("scenario:send_sms")];
    const result = selectAvailableCapabilities({
      toolDefs,
      authority,
      // send_sms is device-offered (owner may approve at dispatch) -> perimeter.
      visibilityPerimeter: ["scenario:send_sms"],
    });
    assert.equal(result.exposureState, "granted");
    // Granted tool + approval-usable perimeter tool exposed; exec hidden.
    assert.deepEqual(result.exposedTools, ["scenario:get_weather", "scenario:send_sms"]);
    assert.deepEqual(result.hiddenTools, ["exec"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("A1: available-but-empty grants hide every tool (AUTH-04: empty != unavailable)", () => {
  const dir = mkdtempSync(join(tmpdir(), "p13-cap-"));
  try {
    const grants = new GrantsStore(dir); // no grants at all
    const authority = acquireAuthority({ grants, principalId: "p13-test" });
    assert.equal(authority.status, "available");
    const toolDefs = [tool("exec"), tool("scenario:get_weather")];
    const result = selectAvailableCapabilities({ toolDefs, authority });
    assert.equal(result.failClosed, false);
    assert.equal(result.exposureState, "granted");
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
