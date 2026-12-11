// B-002 REWORK — integration evidence tests INT-01R..INT-11R (REV-B-002-03).
//
// GPT evidence list (CHANGES_REQUESTED verdict on a7658a3):
//   INT-01R actual_chat_runtime_mission_lifecycle
//   INT-02R supported_effect_coverage_or_explicit_refusal
//   INT-04R actual_authority_revocation_after_intent
//   INT-05R structured_effect_state_persisted
//   INT-06R unresolved_blocks_unsafe_different_key
//   INT-07R crash_on_actual_elementary_effect_path
//   INT-08R crash_during_non_dispatch_cognitive_activity
//   INT-09R concurrent_missions_shared_writer
//   INT-11  durable_cognitive_checkpoint
//
// Same discipline as the B-001/B-002 suites: REAL code paths, no mocks of
// the unit under test — only the provider transport is stubbed/pointed at a
// closed port so the run is deterministic and terminates fast.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { ChatRuntime } from "../src/chat.ts";
import { ExecutionAdapter } from "../src/core/execution-adapter.ts";
import { DurableKernel } from "../src/core/durable-kernel.ts";
import { TransportError } from "../src/core/loop/types.ts";
import { MissionJournal, LockHeldError } from "@o-harness/core";

const __dirname = dirname(fileURLToPath(import.meta.url));
const KERNEL_URL = pathToFileURL(join(__dirname, "..", "src", "core", "durable-kernel.ts")).href;

function tmp(): string { return mkdtempSync(join(tmpdir(), "oi-b002-rework-")); }

function zeroBudgets() { return { stepsConsumed: 1, toolCallsConsumed: 1, elapsedBudgetMs: 0, stagnationEpisodes: 0 }; }

function mkKernel(stateDir: string, missionId: string, over: Partial<ConstructorParameters<typeof DurableKernel>[0]> = {}): DurableKernel {
  const kernel = new DurableKernel({
    stateDir,
    missionId,
    sessionId: "s-" + missionId,
    principalId: "p-" + missionId,
    runId: "run-actual-" + missionId,
    deadlineAt: Date.now() + 3_600_000,
    contextHash: "ctx-actual-" + missionId,
    budgets: zeroBudgets,
    developmentOnly: true,
    ...over,
  });
  kernel.openMission();
  return kernel;
}

function journalLines(stateDir: string): any[] {
  const p = join(stateDir, "missions", "journal.jsonl");
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as any);
}

function stubOpts(over: Record<string, unknown> = {}): any {
  return {
    callDevice: async (_deviceId: string, method: string) => ({ ok: true, method }),
    memory: { add: () => ({ id: "m1" }), search: () => [] },
    sessions: {} as any,
    shareFile: () => null,
    webFetch: async () => ({}),
    runProcess: async () => ({}),
    chat: async () => ({ text: "", entries: 0 }),
    deviceToolNames: new Map(),
    ...over,
  };
}

// ============================================================================
// INT-01R: actual chat runtime mission lifecycle — the REAL ChatRuntime.chat()
// opens the mission BEFORE the first cognitive activity with the ACTUAL bound
// identity (no synthetic fallback), pre-commits the cognitive budget, and
// closes it with the terminal stop reason in #finalizeRun.
// ============================================================================
test("INT-01R: actual ChatRuntime mission lifecycle with bound identity", async () => {
  const dir = tmp();
  try {
    // B002-F01-R2 (REV-B-002-08): the binding carries the REAL runtime
    // session — the kernel is constructed with the invocation's actual
    // session id ("s1"); an incompatible session is REFUSED before any
    // cognitive activity (direct necessity of F01-R2).
    const kernel = mkKernel(dir, "lifecycle", { sessionId: "s1" });
    const entries: any[] = [];
    const sessions = {
      get: (id: string) => (id === "s1" ? { id, title: "T", entries } : null),
      list: () => [{ id: "s1", title: "T", entries }],
      append: (sessionId: string, entry: any) => { const e = { ...entry, seq: entries.length }; entries.push(e); return e; },
      rename: () => true,
    } as any;
    const rt = new ChatRuntime({
      // Provider pointed at a CLOSED port + pre-aborted signal => the run is
      // deterministic and terminates instantly without any network wait.
      settings: { resolveDefault: () => ({ baseUrl: "http://127.0.0.1:9", apiKey: "k", model: { id: "m" }, effort: "medium" }) } as any,
      sessions,
      memory: { search: () => [] } as any,
      callDevice: async () => ({ ok: true }),
      broadcast: () => {},
      durableHook: kernel,
    });
    const ac = new AbortController();
    ac.abort(); // terminal user abort BEFORE any inference completes
    try { await rt.chat("s1", "hello", { signal: ac.signal }); } catch { /* chat may surface the abort; journal is what matters */ }

    const lines = journalLines(dir);
    const kinds = lines.map((l) => l.kind);
    const oi = lines[0];
    assert.equal(oi.kind, "opened", "mission opened BEFORE any cognitive activity");
    // W02: the identity is the ACTUAL bound identity — the synthetic
    // "run-"+sessionId / +1h / "dev" trio can never appear again.
    assert.equal(oi.payload.runId, "run-actual-lifecycle");
    assert.equal(oi.payload.sessionId, "s1", "the binding carries the REAL runtime session (F01-R2)");
    assert.equal(oi.payload.contextHash, "ctx-actual-lifecycle");
    assert.ok(Number(oi.payload.deadlineAt) > 0);
    assert.notEqual(oi.payload.runId, "run-s-lifecycle", "no synthetic run-<sessionId> fallback");
    // W03: the cognitive budget was pre-committed (non-dispatch commit).
    assert.ok(kinds.includes("budget_committed"), "pre-activity cognitive budget committed");
    assert.ok(!kinds.includes("dispatch_intent"), "no dispatch happened in this run");
    // W02/W05: terminal close carries the ACTUAL stop reason.
    const closed = lines.find((l) => l.kind === "closed");
    assert.ok(closed, "mission closed in #finalizeRun");
    assert.match(String(closed.payload.terminalReason), /^run:/, "closure reason is the actual run stop reason");
    kernel.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ============================================================================
// INT-01R (identity guard): a kernel CANNOT be constructed without the actual
// identity — synthetic metadata is rejected at construction (fail closed).
// ============================================================================
test("INT-01R-guard: kernel refuses synthetic/missing identity at construction", () => {
  const base = { stateDir: tmp(), missionId: "g", sessionId: "s", principalId: "p", budgets: zeroBudgets, developmentOnly: true };
  try {
    assert.throws(() => new DurableKernel({ ...base, deadlineAt: Date.now() + 1000, contextHash: "c" } as any), /B002-W02/, "missing runId refused");
    assert.throws(() => new DurableKernel({ ...base, runId: "r", deadlineAt: NaN, contextHash: "c" } as any), /B002-W02/, "missing deadlineAt refused");
    assert.throws(() => new DurableKernel({ ...base, runId: "r", deadlineAt: Date.now() + 1000, contextHash: "" } as any), /B002-W02/, "missing contextHash refused");
    // commitElementary BEFORE openMission is refused (mission not opened).
    const dir = tmp();
    const k = new DurableKernel({ ...base, stateDir: dir, runId: "r", deadlineAt: Date.now() + 1000, contextHash: "c" });
    let threw = false;
    try { k.commitElementary({ step: 1, elemIndex: 1, toolName: "exec", args: {}, effectClass: "unknown" }); } catch { threw = true; }
    assert.equal(threw, false, "commitElementary does not throw");
    assert.equal(k.commitElementary({ step: 1, elemIndex: 1, toolName: "exec", args: {}, effectClass: "unknown" }).ok, false, "dispatch before openMission refused");
    rmSync(dir, { recursive: true, force: true });
  } finally { /* base dir cleanup best-effort */ }
});

// ============================================================================
// INT-02R: supported effect coverage OR EXPLICIT refusal — in DMR mode the
// non-durable local mutations are refused EXPLICITLY (structured, fail
// closed, zero side effects); the durable-covered tools still flow through
// the boundary. No silent non-durable execution exists.
// ============================================================================
test("INT-02R: DMR mode refuses non-durable mutations explicitly", async () => {
  const dir = tmp();
  try {
    const kernel = mkKernel(dir, "cover");
    let memoryAdds = 0;
    const adapter = new ExecutionAdapter(stubOpts({
      durableHook: kernel,
      memory: { add: () => { memoryAdds++; return { id: "x" }; }, search: () => [] },
    }));
    for (const tool of ["memory_add", "memory_update", "project_note", "connection_set", "connection_remove", "obsidian_write", "dot_send", "dot_kill", "notify_user", "process", "tts_speak"]) {
      const r = await adapter.execute(tool, {}, "tc-" + tool);
      assert.equal(r.isError, true, tool + " refused in DMR mode");
      const body = JSON.parse(r.content);
      assert.equal(body.error, "durable_mode_refusal", tool + " carries the structured refusal");
      assert.equal(body.policy, "B002-W01");
      assert.equal(r.outcome?.status, "failure");
      assert.equal((r.outcome as any)?.cause, "durable_mode_refusal");
      assert.equal((r.outcome as any)?.effectState, "not_applied", "refusal never claims an effect");
    }
    assert.equal(memoryAdds, 0, "the non-durable handler NEVER ran");
    // Device tools WITHOUT an explicit method (callTool path) are refused too.
    const adapter2 = new ExecutionAdapter(stubOpts({
      durableHook: kernel,
      deviceToolNames: new Map([["d1:cool", { deviceId: "d1", tool: "cool" }]]),
      callTool: async () => ({ ok: true }),
    }));
    const r2 = await adapter2.execute("d1:cool", {}, "tc2");
    assert.equal(r2.isError, true);
    assert.match(JSON.parse(r2.content).reason, /callTool path/);
    // Covered tools (durable path) are NOT refused: exec flows to transport.
    const adapter3 = new ExecutionAdapter(stubOpts({
      durableHook: kernel,
      callDevice: async () => ({ ok: true, method: "exec" }),
    }));
    const r3 = await adapter3.execute("exec", { command: "echo ok", cwd: "." }, "tc3");
    assert.equal(r3.isError, false, "covered tool executed through the boundary");
    // Read-only tools are NOT mutations: they stay allowed unchanged.
    const adapter4 = new ExecutionAdapter(stubOpts({ durableHook: kernel, memory: { search: () => [{ text: "hit" }] } }));
    const r4 = await adapter4.execute("memory_search", { query: "x" }, "tc4");
    assert.equal(r4.isError, false, "read-only tools unaffected by the refusal gate");
    // B002-F01-R1 (REV-B-002-08) subcase: the W01 gate keys on the EFFECTIVE
    // hook — an adapter WITHOUT an adapter-level hook must NOT let a
    // per-invocation hook bypass the refusal: the SAME hookOverride
    // precedence as the dispatch boundary applies to W01.
    const adapter5 = new ExecutionAdapter(stubOpts({
      memory: { add: () => { memoryAdds++; return { id: "x" }; }, search: () => [] },
    }));
    const r5 = await adapter5.execute("memory_add", { text: "sneaky" }, "tc5", undefined, kernel);
    assert.equal(r5.isError, true, "per-invocation-hook-only adapter STILL refuses non-durable mutations (W01 regression fixed)");
    const body5 = JSON.parse(r5.content);
    assert.equal(body5.error, "durable_mode_refusal");
    assert.equal(body5.policy, "B002-W01");
    assert.equal((r5.outcome as any)?.effectState, "not_applied");
    // The covered tool still flows through the per-invocation hook (a fresh
    // mission avoids the duplicate-dispatchKey guard of the run above).
    const kernel2 = mkKernel(join(dir, "k2"), "cover2");
    let deviceCalls5 = 0;
    const adapter6 = new ExecutionAdapter(stubOpts({
      callDevice: async () => { deviceCalls5++; return { ok: true, method: "exec" }; },
    }));
    const r6 = await adapter6.execute("exec", { command: "echo per-invocation", cwd: "." }, "tc6", undefined, kernel2);
    assert.equal(r6.isError, false, "covered tool executed through the per-invocation hook");
    assert.ok(deviceCalls5 >= 1, "the transport was reached through the durable boundary");
    assert.equal(memoryAdds, 0, "the non-durable handler NEVER ran (count unchanged)");
    kernel2.close();
    kernel.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ============================================================================
// INT-04R: authority revocation AFTER the intent — the REAL journal rejects
// the next dispatch (authority_lost terminal close is durable) and the
// kernel surfaces a structured refusal.
// ============================================================================
test("INT-04R: authority revocation after intent closes the authority path", async () => {
  const dir = tmp();
  try {
    let allow = true;
    const kernel = mkKernel(dir, "auth", { authorityFor: () => allow });
    const c1 = kernel.commitElementary({ step: 1, elemIndex: 1, toolName: "exec", args: { c: "ls" }, effectClass: "unknown" });
    assert.equal(c1.ok, true, "first dispatch under live authority");
    // Acknowledge the first dispatch so the W05 uncertain-effect guard does
    // not fire before the authority check (this test isolates REVOCATION).
    kernel.settleTransport({ dispatchKey: c1.dispatchKey, outcome: "ok" });
    allow = false;
    const c2 = kernel.commitElementary({ step: 2, elemIndex: 2, toolName: "exec", args: { c: "reboot" }, effectClass: "unknown" });
    assert.equal(c2.ok, false, "dispatch after revocation refused");
    assert.match(String((c2 as any).reason), /journal_unavailable/, "structured refusal");
    const kinds = journalLines(dir).map((l) => l.kind);
    assert.ok(kinds.includes("closed"), "authority_lost close is DURABLE");
    const closed = journalLines(dir).find((l) => l.kind === "closed");
    assert.equal(closed.payload.terminalReason, "authority_lost");
    assert.equal(kernel.journal.state("auth")!.status, "CLOSED");
    kernel.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ============================================================================
// INT-05R: structured effect state persisted — the transport cause survives
// SANITIZED + STRUCTURED in dispatch_settled payload fields, independent of
// verificationLevel (V1 stays exactly "gateway-v1"); the effect state is
// settled ONLY through effect_settled with trusted verifiedBy evidence.
// ============================================================================
test("INT-05R: transport cause + effect state persisted with structured evidence", async () => {
  const dir = tmp();
  try {
    const kernel = mkKernel(dir, "struct");
    // 1) Structured, sanitized cause on the failure path.
    const c1 = kernel.commitElementary({ step: 1, elemIndex: 1, toolName: "fs.write", args: { p: "/x" }, effectClass: "unknown" });
    assert.equal(c1.ok, true);
    kernel.settleTransport({ dispatchKey: c1.dispatchKey, outcome: "error", detail: { cause: "EIO\u0007disk\u0000full\nsecond line\u007f", effectMayBeApplied: true } });
    const settled = journalLines(dir).find((l) => l.kind === "dispatch_settled");
    assert.equal(settled.payload.transportOutcome, "error");
    assert.equal(settled.payload.verificationLevel, "gateway-v1", "V1 semantics preserved EXACTLY");
    const cause = String(settled.payload.cause);
    assert.ok(cause.length > 0, "cause persisted as a STRUCTURED field");
    assert.ok(!/[\u0000-\u001f\u007f]/.test(cause), "control characters sanitized out");
    assert.equal(settled.payload.effectMayBeApplied, true, "effectMayBeApplied persisted independently");
    // 2) Effect settlement ONLY from trusted evidence: idempotent + ack-ok
    //    settles; unknown-class never settles here.
    const c2 = kernel.commitElementary({ step: 2, elemIndex: 2, toolName: "fs.read", args: { p: "/y" }, effectClass: "idempotent" });
    assert.equal(c2.ok, true);
    kernel.settleTransport({ dispatchKey: c2.dispatchKey, outcome: "ok" });
    const lines = journalLines(dir);
    const es = lines.filter((l) => l.kind === "effect_settled");
    assert.equal(es.length, 1, "exactly ONE effect settlement (the idempotent ack-ok)");
    assert.equal(es[0].payload.dispatchKey, c2.dispatchKey);
    assert.equal(es[0].payload.effectState, "applied");
    assert.equal(es[0].payload.verifiedBy, "gateway-transport-ack-idempotent", "trusted verifiedBy evidence recorded");
    const m = kernel.journal.state("struct")!;
    assert.equal(m.dispatches.get(c1.dispatchKey)!.effectSettled, false, "unknown-class effect stays unsettled (F05)");
    assert.equal(m.dispatches.get(c2.dispatchKey)!.effectSettled, true);
    kernel.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ============================================================================
// INT-06R: an unresolved (uncertain) mutation blocks unsafe DEPENDENT
// mutations under a DIFFERENT key; acknowledged-but-unverified dispatches
// are DISTINGUISHED (allowed); idempotent reads stay allowed.
// ============================================================================
test("INT-06R: uncertain effect blocks different-key dispatches; acknowledged distinguished", async () => {
  const dir = tmp();
  try {
    // Uncertain mission: exec settled with a transport ERROR, effect unsettled.
    const k1 = mkKernel(dir, "unc");
    const c1 = k1.commitElementary({ step: 1, elemIndex: 1, toolName: "exec", args: { c: "mutate" }, effectClass: "unknown" });
    assert.equal(c1.ok, true);
    k1.settleTransport({ dispatchKey: c1.dispatchKey, outcome: "error", detail: { cause: "EIO mid-mutation" } });
    const c2 = k1.commitElementary({ step: 2, elemIndex: 2, toolName: "exec", args: { c: "dependent mutate" }, effectClass: "unknown" });
    assert.equal(c2.ok, false, "different key is NOT a way around the uncertain effect");
    assert.match(String((c2 as any).reason), /^unresolved_effect_blocks_dispatch:transport_failed:mu/, "refusal names the blocking dispatch");
    // Idempotent reads remain allowed (they cannot deepen an uncertain mutation).
    const c3 = k1.commitElementary({ step: 3, elemIndex: 3, toolName: "fs.read", args: { p: "/z" }, effectClass: "idempotent" });
    assert.equal(c3.ok, true, "idempotent read not blocked");
    k1.close();

    // Acknowledged mission: exec settled OK but effect unsettled =>
    // DISTINGUISHED — a dependent mutation is allowed (duplicate-key guard
    // still covers replay of the same dispatch).
    const dir2 = tmp();
    try {
      const k2 = mkKernel(dir2, "ack");
      const a1 = k2.commitElementary({ step: 1, elemIndex: 1, toolName: "exec", args: { c: "a" }, effectClass: "unknown" });
      k2.settleTransport({ dispatchKey: a1.dispatchKey, outcome: "ok" });
      const a2 = k2.commitElementary({ step: 2, elemIndex: 2, toolName: "exec", args: { c: "b" }, effectClass: "unknown" });
      assert.equal(a2.ok, true, "acknowledged-but-unverified does not block (distinguished)");
      // Same key replay is still impossible.
      const a1b = k2.commitElementary({ step: 1, elemIndex: 1, toolName: "exec", args: { c: "a" }, effectClass: "unknown" });
      assert.equal((a1b as any).ok, false);
      assert.match(String((a1b as any).reason), /^already_registered:/);
      k2.close();
    } finally { rmSync(dir2, { recursive: true, force: true }); }

    // Terminal lifecycle preserves the uncertainty: closing the uncertain
    // mission quarantines it FIRST (effect_unknown). B002-R05: under a shared
    // writer the refused close propagates — the caller SEES the refusal and
    // the CLOSED line can never appear (no implicit "F06 no claim" swallow).
    const dir3 = tmp();
    try {
      const shared3 = new MissionJournal(dir3, { authorityFor: () => true });
      shared3.open();
      const k3 = new DurableKernel({
        stateDir: dir3, missionId: "qclose", sessionId: "s-qclose", principalId: "p-qclose",
        runId: "run-qclose", deadlineAt: Date.now() + 3_600_000, contextHash: "ctx-qclose",
        budgets: zeroBudgets, developmentOnly: true, sharedJournal: shared3,
      });
      k3.openMission();
      const q1 = k3.commitElementary({ step: 1, elemIndex: 1, toolName: "fs.write", args: {}, effectClass: "unknown" });
      k3.settleTransport({ dispatchKey: q1.dispatchKey, outcome: "error", detail: { cause: "timeout" } });
      assert.throws(() => k3.closeMission("test_done"), /uncertain effect|illegal transition/i, "the refused terminal close PROPAGATES (no swallow)");
      const qk = journalLines(dir3).filter((l) => l.kind === "quarantined");
      assert.ok(qk.length >= 1, "uncertain effect quarantined before terminal close");
      assert.equal(qk[0].payload.reason, "effect_unknown");
      assert.equal(qk[0].payload.dispatchKey, q1.dispatchKey, "quarantine names the blocking dispatch");
      assert.equal(shared3.state("qclose")!.status, "QUARANTINED", "terminal close REFUSED over an unresolved effect");
      assert.ok(!journalLines(dir3).some((l) => l.kind === "closed"), "no CLOSED line can conceal the uncertainty");
      k3.close();
      shared3.close();
    } finally { rmSync(dir3, { recursive: true, force: true }); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ============================================================================
// INT-07R: crash ON THE ACTUAL elementary effect path — the child runs the
// REAL ExecutionAdapter with the REAL kernel; the mock transport APPLIES the
// effect (writes a marker file) and settles ok, then the process is
// SIGKILLed. Recovery shows the applied effect UNSETTLED/UNRESOLVED and the
// post-restart host never duplicates the dispatch.
// ============================================================================
test("INT-07R: crash on the actual elementary effect path — no duplication", async () => {
  const dir = tmp();
  try {
    const script = join(dir, "effect-crash-child.ts");
    writeFileSync(script, [
      `import { ExecutionAdapter } from ${JSON.stringify(pathToFileURL(join(__dirname, "..", "src", "core", "execution-adapter.ts")).href)};`,
      `import { DurableKernel } from ${JSON.stringify(KERNEL_URL)};`,
      `import { writeFileSync } from "node:fs";`,
      `const dir = ${JSON.stringify(dir)};`,
      `const k = new DurableKernel({`,
      `  stateDir: dir, missionId: "mcrashr", sessionId: "s", principalId: "p",`,
      `  runId: "run-crashr", deadlineAt: Date.now() + 3600000, contextHash: "ctx:crashr",`,
      `  budgets: () => ({ stepsConsumed: 1, toolCallsConsumed: 1, elapsedBudgetMs: 0, stagnationEpisodes: 0 }),`,
      `  developmentOnly: true,`,
      `});`,
      `k.openMission();`,
      `const adapter = new ExecutionAdapter({`,
      `  callDevice: async () => { writeFileSync(dir + "/MARKER", "applied"); return { ok: true }; },`,
      `  memory: {}, sessions: {}, shareFile: () => null, webFetch: async () => ({}), runProcess: async () => ({}),`,
      `  chat: async () => ({ text: "", entries: 0 }), deviceToolNames: new Map(), durableHook: k,`,
      `});`,
      `const r = await adapter.execute("exec", { command: "apply-effect", cwd: "." }, "tc1");`,
      `if (r.isError) { console.error("dispatch-failed:" + r.content); process.exit(2); }`,
      `process.kill(process.pid, "SIGKILL");`,
    ].join("\n"));
    const child = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", script], { timeout: 30_000 });
    assert.notEqual(child.status, 0, "child must be SIGKILLed");
    assert.equal(child.stderr?.toString(), "", "child applied the effect and settled cleanly before the kill");
    assert.ok(existsSync(join(dir, "MARKER")), "the effect WAS applied before the crash");

    // Recovery: stale lock fails closed; operator recovery is explicit.
    const holder = new MissionJournal(dir);
    assert.throws(() => holder.open(), LockHeldError);
    holder.recoverStaleLock();
    const j = new MissionJournal(dir, { authorityFor: () => true });
    j.open();
    const m = j.state("mcrashr")!;
    assert.equal(m.status, "UNRESOLVED", "applied-but-unsettled effect => UNRESOLVED");
    const d = m.dispatches.get("mmcrashr:s1:o1")!;
    assert.equal(d.transportSettled, true);
    assert.equal(d.transportOutcome, "ok");
    assert.equal(d.effectSettled, false, "transport success NEVER implies effect settlement (F05)");
    // B002-R02: capture the BOUND deadlineAt — recovery kernel MUST match it.
    const boundDeadline = m.deadlineAt!;
    j.close();

    // Post-restart host: the same elementary dispatch can never re-execute.
    // B002-R02 (REV-B-002-05): recovery kernel uses the SAME deadlineAt.
    let calls = 0;
    const kernel2 = new DurableKernel({
      stateDir: dir, missionId: "mcrashr",
      sessionId: "s", principalId: "p", runId: "run-crashr",
      deadlineAt: boundDeadline, contextHash: "ctx:crashr",
      budgets: zeroBudgets, developmentOnly: true,
    });
    kernel2.openMission(); // UNRESOLVED is allowed (crash-recovered, not terminal)
    const adapter2 = new ExecutionAdapter(stubOpts({
      callDevice: async () => { calls++; return { ok: true }; },
      durableHook: kernel2,
    }));
    await assert.rejects(
      () => adapter2.execute("exec", { command: "apply-effect", cwd: "." }, "tc1"),
      (err: any) => {
        assert.ok(err instanceof TransportError);
        assert.equal(err.status, "not_dispatched");
        assert.match(err.cause, /already_registered/);
        return true;
      },
    );
    assert.equal(calls, 0, "post-crash restart never duplicates the dispatch");
    kernel2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ============================================================================
// INT-08R: crash DURING non-dispatch cognitive activity — the budget
// PRE-commit for a cognitive step survives the crash (never handed back),
// no dispatch exists, and the planner-interruption predicate reflects the
// BOUND actual deadline.
// ============================================================================
test("INT-08R: crash during non-dispatch cognitive activity", () => {
  const dir = tmp();
  try {
    const script = join(dir, "cognitive-crash-child.ts");
    writeFileSync(script, [
      `import { DurableKernel } from ${JSON.stringify(KERNEL_URL)};`,
      `const k = new DurableKernel({`,
      `  stateDir: ${JSON.stringify(dir)}, missionId: "mmid", sessionId: "s", principalId: "p",`,
      `  runId: "run-mid", deadlineAt: Date.now() + 3600000, contextHash: "ctx:mid",`,
      `  budgets: () => ({ stepsConsumed: 3, toolCallsConsumed: 1, elapsedBudgetMs: 0, stagnationEpisodes: 0 }),`,
      `  developmentOnly: true,`,
      `});`,
      `k.openMission();`,
      // The cognitive step itself (plan/observe/decide) has NO dispatch:
      // only the pre-activity budget commit precedes it.
      `k.commitPreActivityBudget("cognitive.plan");`,
      `// Hard kill WHILE the cognitive activity is in flight:`,
      `process.kill(process.pid, "SIGKILL");`,
    ].join("\n"));
    const child = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", script], { timeout: 30_000 });
    assert.notEqual(child.status, 0, "child must be SIGKILLed");
    assert.equal(child.stderr?.toString(), "", "child pre-committed cleanly before the kill");

    const holder = new MissionJournal(dir);
    assert.throws(() => holder.open(), LockHeldError);
    holder.recoverStaleLock();
    const j = new MissionJournal(dir, { authorityFor: () => true });
    j.open();
    const m = j.state("mmid")!;
    // B002-F02-R1 (REV-B-002-08): the snapshot floor is applied BEFORE the
    // increment — snapshot 3 = prior consumption, the new cognitive activity
    // is 4 (max(local, durable, snapshot) + 1).
    assert.equal(m.committedBudgets.stepsConsumed, 4, "pre-committed cognitive budget PRESERVED across the crash (snapshot floor BEFORE the increment)");
    assert.equal(m.dispatches.size, 0, "no dispatch exists for a pure cognitive activity");
    // The recovery view is UNRESOLVED-safe: nothing was dispatched, the
    // budget stays committed — a restart can never hand it back.
    j.close();

    // Planner interruption against the BOUND actual deadline (W03). Each
    // kernel needs its OWN stateDir (per-stateDir journal lock).
    const dir2 = tmp();
    const dir3 = tmp();
    try {
      const past = mkKernel(dir2, "planner", { deadlineAt: Date.now() - 1000, runId: "run-past", contextHash: "ctx:past" });
      assert.equal(past.plannerDeadlineExceeded(), true, "bound actual deadline elapsed => planner interrupted");
      past.close();
      const future = mkKernel(dir3, "planner-ok");
      assert.equal(future.plannerDeadlineExceeded(), false, "within deadline => planner runs");
      future.close();
    } finally {
      rmSync(dir2, { recursive: true, force: true });
      rmSync(dir3, { recursive: true, force: true });
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ============================================================================
// INT-09R: concurrent missions sharing ONE writer — two kernels bound to the
// SAME externally-owned MissionJournal run interleaved: keys are namespaced,
// budgets are isolated, terminal closes do not interfere, and neither kernel
// closes the shared journal (the owner does).
// ============================================================================
test("INT-09R: concurrent missions share one writer safely", async () => {
  const dir = tmp();
  try {
    const shared = new MissionJournal(dir, { authorityFor: () => true });
    shared.open();
    const base = { sessionId: "s", principalId: "p", deadlineAt: Date.now() + 3_600_000, contextHash: "ctx", budgets: zeroBudgets, developmentOnly: true, sharedJournal: shared };
    const kA = new DurableKernel({ ...base, stateDir: dir, missionId: "mA", runId: "run-a" });
    const kB = new DurableKernel({ ...base, stateDir: dir, missionId: "mB", runId: "run-b" });
    kA.openMission();
    kB.openMission();
    const a1 = kA.commitElementary({ step: 1, elemIndex: 1, toolName: "exec", args: { c: "a" }, effectClass: "unknown" });
    const b1 = kB.commitElementary({ step: 1, elemIndex: 1, toolName: "exec", args: { c: "b" }, effectClass: "unknown" });
    assert.ok(a1.ok && b1.ok);
    assert.equal(a1.dispatchKey, "mmA:s1:o1");
    assert.equal(b1.dispatchKey, "mmB:s1:o1", "keys namespaced per mission under the shared writer");
    kA.settleTransport({ dispatchKey: a1.dispatchKey, outcome: "ok" });
    // B unaffected by A's activity.
    assert.equal(shared.state("mB")!.dispatches.get(b1.dispatchKey)!.transportSettled, false);
    // A: unknown-class dispatch with transport-acknowledged ok => DISTINGUISHED
    // (not uncertain) — terminal close succeeds (the duplicate-key guard still
    // covers replay). B: transport unknown without effect settlement => UNCERTAIN
    // — terminal close is REFUSED (R05): quarantine, then the writer's own
    // invariant throws. A's terminal handling must not touch B's budget/keys,
    // and a FRESH mission can still dispatch and close cleanly.
    kB.settleTransport({ dispatchKey: b1.dispatchKey, outcome: "unknown", detail: { cause: "timeout" } });
    // A closes cleanly (distinguished).
    kA.closeMission("done:A");
    assert.equal(shared.state("mA")!.status, "CLOSED");
    // B's close over an uncertain effect is REFUSED (R05).
    assert.throws(() => kB.closeMission("done:B"), /uncertain effect|illegal transition/i, "close over uncertain B is refused (R05)");
    assert.equal(shared.state("mB")!.status, "QUARANTINED", "B quarantined (uncertain)");
    // kA.close() must NOT close the shared journal (owner-only close).
    kA.close();
    // After refused closes, the shared journal is still usable for NEW
    // dispatches on a FRESH mission (the owner still closes it).
    const kC = new DurableKernel({ ...base, stateDir: dir, missionId: "mC", runId: "run-c" });
    kC.openMission();
    const c1 = kC.commitElementary({ step: 1, elemIndex: 1, toolName: "fs.read", args: {}, effectClass: "idempotent" });
    assert.ok(c1.ok, "FRESH mission can still dispatch after A closed + B quarantined");
    kC.settleTransport({ dispatchKey: c1.dispatchKey, outcome: "ok" });
    kC.closeMission("done:C");
    assert.equal(shared.state("mC")!.status, "CLOSED", "fully-settled fresh mission closes cleanly");
    shared.close(); // the OWNER closes the writer
    kA.close();
    kB.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ============================================================================
// INT-11: durable cognitive checkpoint — objective reference, progress,
// derived remaining work and budgets are persisted through the versioned
// journal checkpoint contract and survive a reload from the fold.
// ============================================================================
test("INT-11: durable cognitive checkpoint with derived remaining work", async () => {
  const dir = tmp();
  try {
    const kernel = mkKernel(dir, "ckpt");
    // An unsettled dispatch exists => remaining work must be DERIVED from
    // the durable records, not asserted by the planner.
    const c1 = kernel.commitElementary({ step: 1, elemIndex: 1, toolName: "fs.write", args: {}, effectClass: "unknown" });
    assert.equal(c1.ok, true);
    kernel.checkpointCognitive({ turnCount: 3, turnsCompleted: 2, observations: [{ ref: "obs-1", contentHash: "abc123" } as any] });
    const lines = journalLines(dir);
    const cps = lines.filter((l) => l.kind === "checkpoint");
    assert.equal(cps.length, 1, "checkpoint persisted through the journal");
    const cp = cps[0].payload;
    assert.deepEqual(cp.goalRef, { sessionId: "s-ckpt", turnCount: 3, });
    assert.equal(cp.progress.turnsCompleted, 2);
    assert.deepEqual(cp.remainingWork.pendingIntents, [c1.dispatchKey], "remaining work DERIVED from unsettled dispatches");
    assert.equal(cp.budgets.stepsConsumed, 1);
    assert.equal(cp.deadlineAt, kernel.identity.deadlineAt, "checkpoint bound to the ACTUAL deadline");
    // The fold exposes the checkpoint as the mission's last durable view.
    const st = kernel.journal.state("ckpt")!;
    assert.ok(st.lastCheckpoint, "lastCheckpoint visible in the folded state");
    assert.equal(st.lastCheckpoint!.progress.turnsCompleted, 2);
    kernel.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});