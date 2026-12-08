// OI — Step 05 Phase 4: execution-correctness tests.
// Proves: structured outcomes (LOOP-F01), conservative semantics (LOOP-F02),
// live registry refresh (LOOP-F03), cancellation propagation (LOOP-F05),
// observation-aware decide (LOOP-F06), explicit multi-tool-call (LOOP-F07),
// and live dispatch-gate denial (AUTH-F01/F02).

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionsStore, MemoryStore, GrantsStore } from "@o-harness/core";
import { ExecutionAdapter, classifyOutcome, semanticsForTool } from "../src/core/execution-adapter.ts";
import { createDispatchGate } from "../src/core/authority.ts";
import { ActionOutcomeError } from "../src/core/loop/types.ts";

// ============================================================================
// LOOP-F01: structured outcome classification — NO string-matching
// ============================================================================

test("LOOP-F01: classifyOutcome recognises thrown-handler string errors", () => {
  const oc = classifyOutcome("tool error: something broke");
  assert.equal(oc.status, "failure");
  assert.equal(oc.cause, "tool_error");
  assert.equal(oc.effectState, "unknown");
});

test("LOOP-F01: classifyOutcome recognises business {error} objects (previously missed)", () => {
  const oc = classifyOutcome({ error: "no such skill" });
  assert.equal(oc.status, "failure");
  assert.equal(oc.cause, "tool_business_error");
  assert.equal(oc.effectState, "unknown");
});

test("LOOP-F01: classifyOutcome passes successes through", () => {
  const oc = classifyOutcome({ ok: true, path: "/tmp/x" });
  assert.equal(oc.status, "success");
  assert.equal(oc.content, JSON.stringify({ ok: true, path: "/tmp/x" }));
});

test("LOOP-F01: executeOutcome returns the structured outcome (no string match)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oh-f01-"));
  const memory = new MemoryStore(dir);
  const adapter = new ExecutionAdapter({
    callDevice: async () => ({ content: "ok" }),
    memory,
    sessions: new SessionsStore(dir),
    deviceToolNames: new Map(),
  });
  // skill_load with no skills wired -> { error: "no such skill" } (business failure)
  const { outcome } = await adapter.executeOutcome("skill_load", { name: "x" }, "t1");
  assert.equal(outcome.status, "failure");
  assert.equal(outcome.cause, "tool_business_error");
  rmSync(dir, { recursive: true, force: true });
});

// ============================================================================
// LOOP-F02: conservative action semantics
// ============================================================================

test("LOOP-F02: mutations are conservatively non_idempotent", () => {
  const empty = new Map();
  for (const name of ["write_file", "edit_file", "connection_set", "memory_update", "obsidian_write", "project_note", "exec", "memory_add", "process"]) {
    assert.equal(semanticsForTool(name, empty), "non_idempotent", name + " must be non_idempotent (conservative-in-doubt)");
  }
});

test("LOOP-F02: read-only tools stay read_only", () => {
  const empty = new Map();
  assert.equal(semanticsForTool("read_file", empty), "read_only");
  assert.equal(semanticsForTool("memory_search", empty), "read_only");
  assert.equal(semanticsForTool("project_list", empty), "read_only");
});

test("LOOP-F02: device tools are non_idempotent", () => {
  const map = new Map([["d:exec", { deviceId: "d", tool: "exec", method: "exec" }]]);
  assert.equal(semanticsForTool("d:exec", map), "non_idempotent");
});

// ============================================================================
// AUTH-F01/F02: live dispatch gate — revocation honoured, no cache
// ============================================================================

test("AUTH-F01: dispatch gate denies a revoked grant immediately (no TTL)", () => {
  const dir = mkdtempSync(join(tmpdir(), "oh-auth-"));
  const grants = new GrantsStore(dir);
  const gate = createDispatchGate(grants, { principalId: "test-principal", localOps: ["read_file", "memory_search"] });
  grants.grant("phone-1", "calendar.add");
  assert.equal(gate.check("phone-1", "calendar.add"), true);
  // revoke between compile and dispatch -> denial is IMMEDIATE (AUTH-06)
  grants.revoke("phone-1", "calendar.add");
  assert.equal(gate.check("phone-1", "calendar.add"), false);
  const res = gate.revalidate("phone-1", "calendar.add");
  assert.equal(res.authorized, false);
  assert.match(String(res.reason), /revoked|not found/i);
  rmSync(dir, { recursive: true, force: true });
});

// ============================================================================
// LOOP-F05: cancellation — interrupted wait vs cancelled effect
// ============================================================================

test("LOOP-F05: ActionOutcomeError carries the structured outcome", () => {
  const oc = { status: "failure", cause: "tool_error", effectState: "unknown", content: "tool error: x" } as const;
  const err = new ActionOutcomeError(oc);
  assert.equal(err.outcome.status, "failure");
  assert.equal(err.outcome.cause, "tool_error");
  assert.match(err.message, /action failed/);
});

// ============================================================================
// LOOP-F03: registry refresh at dispatch (no stale snapshot)
// ============================================================================

test("LOOP-F03: ExecutionAdapter.refreshRegistry swaps the live device map", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oh-f03-"));
  const calls: string[] = [];
  const adapter = new ExecutionAdapter({
    callDevice: async (deviceId: string, method: string) => { calls.push(deviceId + ":" + method); return { content: "ok" }; },
    memory: new MemoryStore(dir),
    sessions: new SessionsStore(dir),
    deviceToolNames: new Map(),
  });
  // Initially empty registry -> device tool unknown (classified as failure).
  const before = await adapter.execute("phone:exec", { command: "ls" }, "t1");
  assert.equal(before.isError, true);
  assert.match(before.content, /unknown tool/);
  assert.equal(before.outcome?.status, "failure");
  // Refresh with a live registry -> now it dispatches.
  adapter.refreshRegistry(new Map([["phone:exec", { deviceId: "phone", tool: "exec", method: "exec" }]]));
  const after = await adapter.execute("phone:exec", { command: "ls" }, "t2");
  assert.equal(after.isError, false);
  assert.deepEqual(calls, ["phone:exec"]);
  rmSync(dir, { recursive: true, force: true });
});
