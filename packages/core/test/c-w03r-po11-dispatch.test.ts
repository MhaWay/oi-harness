// OI — C-W03-R (REV-C-001-06 residual integration): the REAL ExecutionAdapter
// MUST invoke the FROZEN po11DispatchBoundaryCheck BEFORE every governed
// operation (BEFORE hook.commitElementary). This focused test covers the
// conservative matrix:
//   1. allow-authorized-read;
//   2. allow-first-mutation-within-ceiling;
//   3. refuse-subsequent-indeterminable-mutation;
//   4. refuse-unknown-classification-as-mutation;
//   5. idempotent-is-not-a-bypass (effectClass:"idempotent" NEVER means
//      non-mutating; idempotence grants nothing outside the ceiling).
// NO frozen file is modified; the check is REUSED as-is (no new deps).
import { test } from "node:test";
import assert from "node:assert/strict";
import { ExecutionAdapter } from "../../gateway/src/core/execution-adapter.ts";
import { TransportError } from "../../gateway/src/core/loop/types.ts";
import { po11DispatchBoundaryCheck } from "../../gateway/src/presence-routing.ts";

// ============================================================================
// Stubs (minimal, mirroring the durable-kernel wiring-test conventions)
// ============================================================================

function stubHook(): {
  committed: Array<Record<string, unknown>>;
  settled: Array<Record<string, unknown>>;
  commitElementary(input: Record<string, unknown>): { ok: boolean; dispatchKey?: string };
  recheckAuthority(): { ok: boolean };
  settleTransport(input: Record<string, unknown>): void;
} {
  const committed: Array<Record<string, unknown>> = [];
  const settled: Array<Record<string, unknown>> = [];
  return {
    committed,
    settled,
    commitElementary(input) {
      committed.push(input);
      return { ok: true, dispatchKey: "dk-" + committed.length };
    },
    recheckAuthority() {
      return { ok: true };
    },
    settleTransport(input) {
      settled.push(input);
    },
  };
}

function stubOpts(over: Record<string, unknown> = {}): any {
  return {
    callDevice: async (_deviceId: string, method: string) => ({ ok: true, method }),
    memory: {} as any,
    sessions: {} as any,
    shareFile: () => null,
    webFetch: async () => ({}),
    runProcess: async () => ({}),
    chat: async () => ({ text: "", entries: 0 }),
    deviceToolNames: new Map(),
    ...over,
  };
}

/** The AUTHORITATIVE binding shape the frozen check demands
 *  (presence-authority-binding-v1 + principalId + NON-EMPTY ceiling). */
function binding(ceiling: string[], principalId = "p-1") {
  return { schemaVersion: "presence-authority-binding-v1", principalId, ceiling } as any;
}

/** A prior contribution on the objective: novelty MUST now be demonstrable
 *  through authoritative data; without it the mutation is REFUSED. */
function runtimeWithPriorContribution() {
  return {
    contributionsOf: (_objectiveId: string) => [
      { contributionId: "c-1", missionId: "m-1", outcome: "applied", verifiedEffects: ["effect:first"] },
    ],
  } as any;
}

function runtimeWithoutPriorContribution() {
  return { contributionsOf: (_objectiveId: string) => [] } as any;
}

// ============================================================================
// 1. ALLOW — authorized read within the ceiling (AU-5)
// ============================================================================
test("allow-authorized-read", async () => {
  let calls = 0;
  const hook = stubHook();
  const adapter = new ExecutionAdapter(stubOpts({
    callDevice: async (_d: string, method: string) => { calls++; return { ok: true, method }; },
    durableHook: hook,
    po11Boundary: () => ({ binding: binding(["fs.read", "fs.write"]) }),
  }));
  const res = await adapter.execute("read_file", { path: "/tmp/x.txt" }, "tc1");
  assert.equal(calls, 1, "authorized read dispatches exactly once");
  assert.equal(res.isError, false, "authorized read is not an error");
  assert.equal(hook.committed.length, 1, "the durable boundary committed the read");
});

// ============================================================================
// 2. ALLOW — first authorized-work mutation within the ceiling (+ B-003 path)
// ============================================================================
test("allow-first-mutation-within-ceiling", async () => {
  let calls = 0;
  const hook = stubHook();
  const adapter = new ExecutionAdapter(stubOpts({
    callDevice: async (_d: string, method: string) => { calls++; return { ok: true, method }; },
    durableHook: hook,
    // Objective bound, runtime wired, NO prior contribution => first
    // authorized work: the mutation proceeds within the ceiling.
    po11Boundary: () => ({
      binding: binding(["fs.write"]),
      objectiveId: "obj-1",
      objectiveRuntime: runtimeWithoutPriorContribution(),
    }),
  }));
  const res = await adapter.execute("write_file", { path: "/tmp/y.txt", content: "hello" }, "tc1");
  assert.equal(calls, 1, "first authorized-work mutation dispatches exactly once");
  assert.equal(res.isError, false, "first mutation within the ceiling is allowed");
  assert.equal(hook.committed.length, 1, "the durable boundary committed the mutation");
});

// ============================================================================
// 3. REFUSE — subsequent mutation whose novelty is INDETERMINABLE
// ============================================================================
test("refuse-subsequent-indeterminable-mutation", async () => {
  let calls = 0;
  const hook = stubHook();
  const adapter = new ExecutionAdapter(stubOpts({
    callDevice: async (_d: string, method: string) => { calls++; return { ok: true, method }; },
    durableHook: hook,
    // PRIOR contribution exists and NO authoritative novelty evidence is
    // supplied => the mutation's novelty is indeterminable => REFUSED.
    po11Boundary: () => ({
      binding: binding(["fs.write"]),
      objectiveId: "obj-1",
      objectiveRuntime: runtimeWithPriorContribution(),
    }),
  }));
  await assert.rejects(
    () => adapter.execute("write_file", { path: "/tmp/y.txt", content: "again" }, "tc1"),
    (err: any) => {
      assert.ok(err instanceof TransportError, "refusal propagates as a structured control error");
      assert.equal(err.status, "not_dispatched");
      assert.equal(err.effectState, "not_applied");
      assert.match(String(err.message), /REFUSED/);
      return true;
    },
  );
  assert.equal(calls, 0, "the transport is NEVER invoked after a PO-11 refusal");
  assert.equal(hook.committed.length, 0, "NOTHING is journaled after a PO-11 refusal (refusal precedes commitElementary)");
});

// ============================================================================
// 4. REFUSE — unknown classification treated as a MUTATION (fail closed)
// ============================================================================
test("refuse-unknown-classification-as-mutation", async () => {
  let calls = 0;
  const hook = stubHook();
  const deviceToolNames = new Map([["remote_thing", { deviceId: "d1", tool: "remote_thing", method: "custom.do" }]]);
  const adapter = new ExecutionAdapter(stubOpts({
    deviceToolNames,
    callDevice: async (_d: string, method: string) => { calls++; return { ok: true, method }; },
    durableHook: hook,
    // An UNKNOWN method (custom.do) is classified as a MUTATION by the
    // adapter; with prior work on the objective and no authoritative
    // novelty evidence => REFUSED (never silently allowed).
    po11Boundary: () => ({
      binding: binding(["custom.do"]),
      objectiveId: "obj-1",
      objectiveRuntime: runtimeWithPriorContribution(),
    }),
  }));
  await assert.rejects(
    () => adapter.execute("remote_thing", { x: 1 }, "tc1"),
    (err: any) => {
      assert.ok(err instanceof TransportError, "unknown-classification refusal propagates as a structured control error");
      assert.equal(err.status, "not_dispatched");
      assert.match(String(err.message), /REFUSED/);
      return true;
    },
  );
  assert.equal(calls, 0, "the unknown-classification mutation NEVER reaches the transport");
  assert.equal(hook.committed.length, 0, "NOTHING is journaled for the refused unknown classification");
});

// ============================================================================
// 5. IDEMPOTENT IS NOT A BYPASS
// ============================================================================
test("idempotent-is-not-a-bypass", async () => {
  // (a) The FROZEN check itself: effectClass:"idempotent" is NOT a read/
  // verify — it is treated as a MUTATION (conservative). With prior work on
  // the objective and no authoritative novelty evidence it is REFUSED.
  const direct = po11DispatchBoundaryCheck({
    operation: { capability: "fs.write" },
    effectClass: "idempotent" as any,
    binding: binding(["fs.write"]),
    objectiveId: "obj-1",
    objectiveRuntime: runtimeWithPriorContribution(),
  });
  assert.equal(direct.ok, false, "effectClass:'idempotent' NEVER bypasses the novelty discipline — it is treated as a mutation");
  assert.match(direct.reason, /REFUSED/);

  // (b) Adapter-level: even an operation the durable journal classifies
  // idempotent (fs.read) MUST cross the binding ceiling — idempotence
  // grants NOTHING outside the AU-5 ceiling. A read whose capability is
  // NOT in the ceiling is REFUSED before the durable boundary.
  let calls = 0;
  const hook = stubHook();
  const adapter = new ExecutionAdapter(stubOpts({
    callDevice: async (_d: string, method: string) => { calls++; return { ok: true, method }; },
    durableHook: hook,
    po11Boundary: () => ({ binding: binding(["fs.write"]) }), // ceiling WITHOUT fs.read
  }));
  await assert.rejects(
    () => adapter.execute("read_file", { path: "/tmp/x.txt" }, "tc1"),
    (err: any) => {
      assert.ok(err instanceof TransportError, "out-of-ceiling read refusal propagates as a structured control error");
      assert.equal(err.status, "not_dispatched");
      assert.match(String(err.message), /OUTSIDE the binding ceiling/);
      return true;
    },
  );
  assert.equal(calls, 0, "an idempotent-classified read NEVER bypasses the ceiling");
  assert.equal(hook.committed.length, 0, "NOTHING is journaled for the refused read");
});