// OI — REV-A-005-PROVIDER-ACCOUNTING-02: AUTH-F04 / F05 / F06 acceptance.
// GPT verdict: "Procedi con tutti e tre i blocchi autorizzati."
//
// AUTH-F04: trusted action semantics come from a TRUSTED runtime source; an
//          unknown capability gets NO replay after an uncertain effect.
//          A planner-claimed semantics stamp must NOT buy retry rights.
// AUTH-F05: a logical timeout is NOT "the underlying work finished"; the
//          shadow concurrency limit cannot be bypassed by timeout succession.
// AUTH-F06: legacy and shadow/OI are compared on the SAME observed snapshot
//          (one atomic acquisition); live authority revalidation before
//          dispatch remains DISTINCT (live grants store, never the snapshot).

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runLoop } from "../src/core/loop/loop.ts";
import type { PlanResult, LoopHooks, LoopContext } from "../src/core/loop/types.ts";
import { semanticsForTool } from "../src/core/execution-adapter.ts";
import { runShadow, buildShadowSnapshot } from "../src/core/shadow.ts";
import { runShadowComparison } from "../src/core/benchmark/shadow-comparison.ts";
import type { Budget } from "../src/core/context/index.ts";
import { SessionsStore, MemoryStore, GrantsStore } from "@o-harness/core";
import { createDispatchGate } from "../src/core/authority.ts";

// A trusted capability registry stand-in: SAME source production uses
// (semanticsForTool over the device-tool registry; empty device set here).
function trustedExecutionContext() {
  return {
    semanticsFor: (name: string) => semanticsForTool(name, new Map()),
    derive: (signal: AbortSignal) => ({ signal }),
  } as any;
}

function loopCtx(): LoopContext {
  return {
    sessionId: "auth-blocks",
    decision: { missionId: "auth-blocks", now: new Date().toISOString() },
    budget: { maxTokens: 1000 },
  };
}

// ============================================================================
// AUTH-F04 — planner lying about semantics does NOT buy replay rights.
// ============================================================================

test("AUTH-F04-A: a planner-claimed 'read_only' on a mutation with uncertain effect blocks retry (no replay)", async () => {
  let actCalls = 0;
  let planCalls = 0;
  const hooks: LoopHooks = {
    plan: async (): Promise<PlanResult> => {
      planCalls++;
      if (planCalls === 1) {
        // The UNTRUSTED planner stamps read_only on an unknown mutation tool.
        return { status: "ready", plan: { tool: "memory-delete-forever", args: { id: 7 }, semantics: "read_only" } };
      }
      return { status: "completed", text: "unreachable" };
    },
    act: async () => {
      actCalls++;
      // The effect is UNCERTAIN: the device died mid-write.
      throw new Error("device connection lost during write");
    },
    observe: () => ({ action: "retry", cause: "network", effectState: "unknown" }),
    decide: () => "halt",
  };

  const result = await runLoop(loopCtx(), hooks, { maxSteps: 6, executionContext: trustedExecutionContext() });

  assert.equal(result.guard, "uncertain_effect", "the trusted registry maps the unknown capability to non_idempotent -> retry blocked");
  assert.equal(actCalls, 1, "the action is executed EXACTLY ONCE — no replay after an uncertain effect");
});

test("AUTH-F04-B: trusted read-only semantics DO allow bounded replay (positive control)", async () => {
  let actCalls = 0;
  let planCalls = 0;
  const hooks: LoopHooks = {
    plan: async (): Promise<PlanResult> => {
      planCalls++;
      if (planCalls === 1) {
        return { status: "ready", plan: { tool: "read_file", args: { path: "/tmp/x" } } };
      }
      return { status: "completed", text: "unreachable" };
    },
    act: async () => {
      actCalls++;
      throw new Error("transient read failure");
    },
    // No claim from the observe side about effect: read_only means replay is safe.
    observe: () => ({ action: "retry", cause: "tool_error", effectState: "applied" }),
    decide: () => "halt",
  };

  const result = await runLoop(loopCtx(), hooks, {
    maxSteps: 8,
    recovery: { defaultRetries: 2 },
    executionContext: trustedExecutionContext(),
  });

  // read_file is read_only in the trusted registry: effectState is irrelevant,
  // replay is bounded ONLY by the per-cause retry budget -> defaultRetries 2
  // => initial + 2 retries = 3 attempts, then cause_budget.
  assert.equal(actCalls, 3, "read-only actions are replayed up to the per-cause budget");
  assert.equal(result.guard, "cause_budget", "replay stopped by the bounded recovery policy, not by the uncertain-effect guard");
});

// ============================================================================
// AUTH-F05 — timeout succession cannot bypass the shadow concurrency limit.
// ============================================================================

/** A real, authority-available snapshot heavy enough that each compile runs
 *  for a measurable time (drop-loop over ~250 oversized summary atoms). */
function heavySnapshot(): any {
  const entries = Array.from({ length: 250 }, (_, i) => ({
    seq: i,
    ts: Date.now() - i,
    from: "user",
    kind: "summary",
    data: { text: ("payload-" + i + " ").repeat(2500) },
  }));
  return buildShadowSnapshot({
    sessions: { get: (id: string) => ({ id, title: "S", entries, list: () => [] }), update: () => {}, create: () => {} } as any,
    sessionId: "s",
    memory: { search: () => [] } as any,
    grants: { list: () => [], check: () => true } as any,
    devices: () => [{ id: "local", name: "L", kind: "gateway", status: "online", capabilities: ["exec"] }],
    host: () => ({ platform: "linux", arch: "x64", hostname: "bench" }),
    memoryQuery: "x",
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("AUTH-F05: the concurrency limit holds while compiles are in flight; slots drain only at settlement", async () => {
  const snapshot = heavySnapshot();
  const timeBudgetMs = 10; // every call returns on a tight logical budget

  // Fire MAX_CONCURRENT (4) shadows WITHOUT awaiting: each takes its slot
  // synchronously and suspends with its compile still running/pending.
  const first4 = Array.from({ length: 4 }, () => runShadow({ snapshot, timeBudgetMs } as any));

  // The 5th call is dispatched in the same turn, while the first four
  // compiles have NOT settled: the limit must hold — a logical timeout /
  // logical return is NOT "the underlying work finished".
  const fifth = await runShadow({ snapshot, timeBudgetMs } as any);
  assert.ok(
    fifth.diagnostics.some((d) => /concurrency limit reached/.test(d)),
    "the concurrency limit must hold while compiles are still in flight (timeout ≠ finished work)",
  );
  assert.equal(fifth.compileCompleted, false, "the skipped compile did NOT run");

  // Await the four in-flight shadows; their compiles now SETTLE.
  const results = await Promise.all(first4);
  assert.equal(results.length, 4);

  // Only once the underlying work actually settled are the slots released:
  // a following call is no longer skipped for concurrency reasons.
  const probe = await runShadow({ snapshot, timeBudgetMs } as any);
  assert.ok(
    !probe.diagnostics.some((d) => /concurrency limit reached/.test(d)),
    "slots must be released once the underlying work actually settles",
  );
});

// ============================================================================
// AUTH-F06 — same observed snapshot for both sides; live revalidation distinct.
// ============================================================================

test("AUTH-F06-A: legacy and OI are fed by ONE atomic acquisition of the inputs", async () => {
  let sessionReads = 0;
  let memoryReads = 0;
  let deviceReads = 0;
  let hostReads = 0;

  const entry = { seq: 0, ts: Date.now() - 1000, from: "user", kind: "summary", data: { text: "Earlier session summary." } };
  const store: any = {
    sessions: {
      get: (id: string) => {
        sessionReads++;
        return id === "s" ? { id, title: "S", entries: [entry] } : null;
      },
      list: () => [],
    },
    memory: {
      search: (opts: { query: string; limit?: number }) => {
        memoryReads++;
        return [{ memory: { id: "f1", text: "User prefers TypeScript", subject: "preferences" }, score: 1 }];
      },
    },
    grants: { list: () => [], check: () => true },
    devices: () => {
      deviceReads++;
      return [{ id: "local", name: "Local", kind: "gateway", status: "online", capabilities: ["exec"] }];
    },
    host: () => {
      hostReads++;
      return { platform: "linux", arch: "x64", hostname: "bench" };
    },
  };

  const result = await runShadowComparison(store, "s", "User prefers TypeScript", { maxTokens: 1000 } as Budget, ["mission"]);

  // ONE acquisition per read surface — both sides consume the frozen copy.
  assert.equal(sessionReads, 1, "the session store is read EXACTLY ONCE (single acquisition)");
  assert.equal(memoryReads, 1, "the memory store is read EXACTLY ONCE");
  assert.equal(deviceReads, 1, "devices are sampled EXACTLY ONCE");
  // host() is sampled during the single ACQUISITION (snapshot + authority
  // binding); neither comparison side re-reads any surface afterwards.
  assert.ok(hostReads <= 2, `host is only touched inside the atomic acquisition (got ${hostReads})`);

  // Both sides therefore observed the SAME memory hits.
  assert.equal(result.comparison.legacyHasMemory, true, "legacy side sees the acquired memory hits");
  assert.equal(result.comparison.oiHasMemory, true, "OI side sees the SAME acquired memory hits");
  assert.equal(result.comparison.legacyHasSummary, true);
});

test("AUTH-F06-B: live dispatch revalidation stays DISTINCT — a snapshot never freezes dispatch authority", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oh-authf06-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sessions = new SessionsStore(dir);
  sessions.create("s", "T");
  const memory = new MemoryStore(dir);
  const grants = new GrantsStore(dir);
  grants.grant("local", "exec");

  // The trusted dispatch gate reads the LIVE grants store. NO localOps policy
  // is wired: authorization comes SOLELY from the grants store, so revoking
  // the grant is the discriminating action.
  const gate = createDispatchGate(grants, { principalId: "p1" });
  assert.equal(gate.revalidate("local", "exec").authorized, true, "pre-snapshot: dispatch authorized");

  // Acquire an authoritative snapshot WHILE the grant exists.
  const observed = buildShadowSnapshot({ sessions, sessionId: "s", memory, grants, memoryQuery: "x" });
  assert.equal(observed.authority.status, "available", "snapshot captured authority at acquisition time");

  // Revoke LIVE, between snapshot and dispatch.
  grants.revoke("local", "exec");

  // The dispatch gate RECHECKS LIVE: the revocation is honoured even though
  // the earlier snapshot said "available" (the snapshot never freezes dispatch).
  const after = gate.revalidate("local", "exec");
  assert.equal(after.authorized, false, "live revalidation must deny after revocation (AUTH-F06: distinct from the snapshot)");
  assert.match(String(after.reason), /revoke|not permitted|AUTH/i);
});