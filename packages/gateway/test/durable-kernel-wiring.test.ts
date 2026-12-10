// B-002 ACTIVE WIRING — integration acceptance tests INT-01..INT-10.
//
// Gate (REV-B-002-02 acceptance list):
//   INT-01 ordinary mission journal
//   INT-02 composite elementary intents
//   INT-03 fsync-fail zero effects (fail-closed)
//   INT-04 authority revocation after intent
//   INT-05 structured transport exception
//   INT-06 uncertain mutation no replay
//   INT-07 REAL crash after applied effect (subprocess SIGKILL)
//   INT-08 non-dispatch budget preservation (subprocess SIGKILL)
//   INT-09 concurrent mission isolation
//   INT-10 disabled DMR no regression
//
// All tests drive the REAL ExecutionAdapter path (execute -> #guardedCall ->
// #durableTransport). No kernel/network/provider involved: pure filesystem +
// fold semantics, matching the B-001 test discipline.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { ExecutionAdapter } from "../src/core/execution-adapter.ts";
import { TransportError } from "../src/core/loop/types.ts";
import { DurableKernel } from "../src/core/durable-kernel.ts";
import { MissionJournal, IllegalTransitionError, LockHeldError } from "@o-harness/core";

const __dirname = dirname(fileURLToPath(import.meta.url));
const KERNEL_URL = pathToFileURL(join(__dirname, "..", "src", "core", "durable-kernel.ts")).href;

function tmp(): string { return mkdtempSync(join(tmpdir(), "oi-b002-wiring-")); }

function zeroBudgets() { return { stepsConsumed: 1, toolCallsConsumed: 1, elapsedBudgetMs: 0, stagnationEpisodes: 0 }; }

function mkKernel(stateDir: string, missionId: string, over: Partial<ConstructorParameters<typeof DurableKernel>[0]> = {}): DurableKernel {
  // B002-W02 (REV-B-002-03): the kernel binds the ACTUAL run identity at
  // construction (runId/deadlineAt/contextHash are REQUIRED — no synthetic
  // fallback). The test host then opens the mission BEFORE any activity,
  // exactly as the chat runtime does.
  const kernel = new DurableKernel({
    stateDir,
    missionId,
    sessionId: "s-" + missionId,
    principalId: "p-" + missionId,
    runId: "run-" + missionId,
    deadlineAt: Date.now() + 3_600_000,
    contextHash: "ctx:" + missionId,
    budgets: zeroBudgets,
    developmentOnly: true,
    ...over,
  });
  kernel.openMission();
  return kernel;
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

function journalLines(stateDir: string): any[] {
  const p = join(stateDir, "missions", "journal.jsonl");
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as any);
}

// ============================================================================
// INT-01: ordinary mission journal — a single wired dispatch produces the
// full durable prefix: opened -> budget_committed -> dispatch_intent ->
// dispatch_settled(ok), transport called exactly once, effect NEVER settled.
// ============================================================================
test("INT-01: ordinary mission journaled through the wired adapter", async () => {
  const dir = tmp();
  try {
    let calls = 0;
    const kernel = mkKernel(dir, "m1");
    const adapter = new ExecutionAdapter(stubOpts({
      callDevice: async (_d: string, method: string) => { calls++; return { ok: true, method }; },
      durableHook: kernel,
    }));
    const result = await adapter.execute("exec", { command: "echo hi", cwd: "." }, "tc1");
    assert.equal(calls, 1, "transport called exactly once");
    assert.equal(result.isError, false);

    const lines = journalLines(dir);
    const kinds = lines.map((l) => l.kind);
    assert.deepEqual(kinds.slice(0, 1), ["opened"]);
    // B002-INT-03 ordering: budget PRE-committed BEFORE the write-ahead intent.
    const bi = kinds.indexOf("budget_committed");
    const di = kinds.indexOf("dispatch_intent");
    const ds = kinds.indexOf("dispatch_settled");
    assert.ok(bi >= 0 && di > bi && ds > di, "budget_committed < dispatch_intent < dispatch_settled");
    const intent = lines[di].payload;
    assert.equal(intent.dispatchKey, "mm1:s1:o1");
    assert.equal(intent.effectClass, "unknown", "exec is conservatively unknown-class");
    assert.match(String(intent.argsHash), /^fnv1a:/);
    assert.equal(intent.verificationLevel, "gateway-v1");
    assert.equal(lines[ds].payload.transportOutcome, "ok");
    // B002-R04: the transport ACKNOWLEDGED the dispatch (ok) but the gateway
    // path itself has NO verified evidence (F05) — an unknown-class dispatch
    // stays unsettled here and is QUARANTINED at close (the effect may have
    // been applied). An IDEMPOTENT-class dispatch is the exception: its
    // transport ack IS the effect evidence (verifiedBy gateway-transport-ack-
    // idempotent). This test isolates the unknown-class no-effect-settlement
    // behaviour: effect_settled never appears on the unknown-class gateway
    // path.
    assert.ok(!kinds.includes("effect_settled"), "no effect_settled on the unknown-class gateway path");
    const m = kernel.journal.state("m1")!;
    assert.equal(m.status, "RUNNING");
    const d = m.dispatches.get("mm1:s1:o1")!;
    assert.equal(d.transportSettled, true);
    assert.equal(d.effectSettled, false);
    kernel.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ============================================================================
// INT-02: composite elementary intents — one composite tool (edit_file)
// crosses the durable boundary TWICE (fs.read, fs.write) with distinct,
// monotonically sequenced dispatchKeys.
// ============================================================================
test("INT-02: composite tool crosses the boundary twice with distinct keys", async () => {
  const dir = tmp();
  try {
    const kernel = mkKernel(dir, "m2");
    const seen: Array<{ method: string; params: any }> = [];
    const adapter = new ExecutionAdapter(stubOpts({
      callDevice: async (_d: string, method: string, params?: unknown) => {
        seen.push({ method, params });
        return method === "fs.read" ? { content: "alpha beta" } : { ok: true };
      },
      durableHook: kernel,
    }));
    const result = await adapter.execute("edit_file", { path: "/tmp/f.txt", old: "alpha", new: "gamma" }, "tc1");
    assert.equal(result.isError, false);
    assert.equal(seen.length, 2);
    assert.deepEqual(seen.map((s) => s.method), ["fs.read", "fs.write"]);

    const lines = journalLines(dir);
    const intents = lines.filter((l) => l.kind === "dispatch_intent");
    const settled = lines.filter((l) => l.kind === "dispatch_settled");
    assert.equal(intents.length, 2);
    assert.equal(settled.length, 2);
    assert.deepEqual(intents.map((i) => i.payload.dispatchKey), ["mm2:s1:o1", "mm2:s2:o2"]);
    assert.equal(intents[0].payload.effectClass, "idempotent", "fs.read is a pure read");
    assert.equal(intents[1].payload.effectClass, "unknown", "fs.write is conservatively unknown-class");
    assert.ok(settled.every((s) => s.payload.transportOutcome === "ok"));
    kernel.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ============================================================================
// INT-03: fsync failure AFTER budget pre-commit is fail-closed: the commit
// refuses, the transport is NEVER called, zero device effects, and the
// structured not_dispatched refusal propagates unflattened.
// ============================================================================
test("INT-03: fsync failure refuses the dispatch with zero effects", async () => {
  const dir = tmp();
  try {
    let calls = 0;
    const kernel = mkKernel(dir, "m3", {
      failPoint: (op) => { if (op === "append:fsync:budget_committed") throw new Error("EIO: simulated fsync failure"); },
    });
    const adapter = new ExecutionAdapter(stubOpts({
      callDevice: async () => { calls++; return { ok: true }; },
      durableHook: kernel,
    }));
    await assert.rejects(
      () => adapter.execute("exec", { command: "rm -rf /", cwd: "." }, "tc1"),
      (err: any) => {
        assert.ok(err instanceof TransportError, "structured control error propagates");
        assert.equal(err.status, "not_dispatched");
        assert.equal(err.effectState, "not_applied");
        assert.match(err.cause, /journal_unavailable/, "refusal carries the durable cause");
        return true;
      },
    );
    assert.equal(calls, 0, "transport NEVER invoked on journal failure");
    const kinds = journalLines(dir).map((l) => l.kind);
    assert.ok(!kinds.includes("dispatch_intent"), "no intent line after persistence failure");
    kernel.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ============================================================================
// INT-04: authority revocation AFTER the first intent halts the authority:
// the next dispatch is refused (authority_lost), the transport is never
// called again, and the journal records the terminal close.
// ============================================================================
test("INT-04: authority revocation after intent halts further dispatch", async () => {
  const dir = tmp();
  try {
    let allow = true;
    let calls = 0;
    const kernel = mkKernel(dir, "m4", { authorityFor: () => allow });
    const adapter = new ExecutionAdapter(stubOpts({
      callDevice: async () => { calls++; return { ok: true }; },
      durableHook: kernel,
    }));
    // First dispatch under live authority: succeeds and settles.
    const r1 = await adapter.execute("exec", { command: "ls", cwd: "." }, "tc1");
    assert.equal(r1.isError, false);
    assert.equal(calls, 1);
    // Authority revoked BEFORE the second dispatch.
    allow = false;
    await assert.rejects(
      () => adapter.execute("exec", { command: "reboot", cwd: "." }, "tc2"),
      (err: any) => {
        assert.ok(err instanceof TransportError);
        assert.equal(err.status, "not_dispatched");
        assert.equal(err.effectState, "not_applied");
        return true;
      },
    );
    assert.equal(calls, 1, "transport NEVER called after revocation");
    const kinds = journalLines(dir).map((l) => l.kind);
    assert.equal(kinds.filter((k) => k === "dispatch_intent").length, 1, "only the authorized intent is durable");
    assert.ok(kinds.includes("closed"), "authority_lost terminal close recorded");
    kernel.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ============================================================================
// INT-05: structured transport exceptions — outcome AND structured cause are
// persisted together; the structured error survives to the caller
// (B002-INT-01: never erased, never flattened).
// ============================================================================
test("INT-05: structured transport exception persisted with its cause", async () => {
  const dir = tmp();
  try {
    const kernel = mkKernel(dir, "m5");
    const boom = new TransportError("local", "exec", "failed", "unknown", "EIO disk full");
    const adapter = new ExecutionAdapter(stubOpts({
      callDevice: async () => { throw boom; },
      durableHook: kernel,
    }));
    await assert.rejects(
      () => adapter.execute("exec", { command: "dd", cwd: "." }, "tc1"),
      (err: any) => {
        assert.equal(err, boom, "the structured error survives UNFLATTENED");
        assert.equal(err.effectState, "unknown");
        return true;
      },
    );
    const settled = journalLines(dir).find((l) => l.kind === "dispatch_settled");
    assert.ok(settled, "settlement IS persisted");
    assert.equal(settled.payload.transportOutcome, "error");
    // B002-W04 (REV-B-002-03): V1 verification semantics stay EXACTLY
    // "gateway-v1"; the cause is a STRUCTURED, sanitized payload field,
    // independent of the verification level string.
    assert.equal(settled.payload.verificationLevel, "gateway-v1");
    assert.equal(settled.payload.cause, "EIO disk full", "structured cause persisted INDEPENDENT of verificationLevel");
    kernel.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ============================================================================
// INT-06: uncertain mutation — no replay. After an uncertain outcome the
// recovered mission is UNRESOLVED; resume is refused (RC-2) and the SAME
// elementary dispatch can never be re-registered/re-executed.
// ============================================================================
test("INT-06: uncertain mutation is never replayed (RC-2 + already_registered)", async () => {
  const dir = tmp();
  try {
    const kernel = mkKernel(dir, "m6");
    const adapter = new ExecutionAdapter(stubOpts({
      // A TransportError survives unflattened (isControlError); a generic
      // Error would be flattened into tool content and never settle the
      // dispatch as an error — the uncertain-mutation gate needs the
      // structured path.
      callDevice: async () => { throw new TransportError("local", "exec", "failed", "unknown", "EIO mid-mutation"); },
      durableHook: kernel,
    }));
    await assert.rejects(() => adapter.execute("exec", { command: "mutate", cwd: "." }, "tc1"));
    kernel.close();

    // Recovery fold: intent with unsettled effect -> UNRESOLVED.
    const j = new MissionJournal(dir, { authorityFor: () => true });
    j.open();
    assert.equal(j.state("m6")!.status, "UNRESOLVED");
    // RC-2: resume refused — automatic re-execution forbidden.
    assert.throws(() => j.resume({ missionId: "m6", operatorId: "op-1" }), IllegalTransitionError);
    // B002-R02: capture the BOUND deadlineAt — recovery kernel MUST match it.
    const boundDeadline = j.state("m6")!.deadlineAt!;
    j.close();

    // The SAME elementary dispatch is refused even if a new host re-runs the
    // identical step: already_registered, transport never called. The kernel
    // may re-attach to an UNRESOLVED mission (not terminal), but the duplicate
    // dispatchKey guard refuses re-dispatch (F04 / RC-2).
    let calls = 0;
    const kernel2 = mkKernel(dir, "m6", { deadlineAt: boundDeadline });
    const adapter2 = new ExecutionAdapter(stubOpts({
      callDevice: async () => { calls++; return { ok: true }; },
      durableHook: kernel2,
    }));
    await assert.rejects(
      () => adapter2.execute("exec", { command: "mutate", cwd: "." }, "tc1b"),
      (err: any) => {
        assert.ok(err instanceof TransportError);
        assert.equal(err.status, "not_dispatched");
        assert.match(err.cause, /already_registered/, "duplicate dispatchKey refused");
        return true;
      },
    );
    assert.equal(calls, 0, "no replay: transport never invoked for the registered intent");
    kernel2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ============================================================================
// INT-07: REAL process crash AFTER an (applied) effect. The hard-killed child
// wrote intent + transport settlement; the parent must recover, see exactly
// ONE settled-ok / effect-unsettled dispatch, and NEVER duplicate it.
// ============================================================================
test("INT-07: REAL crash after applied effect — no duplication on restart", async () => {
  const dir = tmp();
  try {
    const script = join(dir, "crash-child.ts");
    writeFileSync(script, [
      `import { DurableKernel } from ${JSON.stringify(KERNEL_URL)};`,
      `const k = new DurableKernel({`,
      `  stateDir: ${JSON.stringify(dir)}, missionId: "mcrash", sessionId: "s", principalId: "p",`,
      `  runId: "run-crash", deadlineAt: Date.now() + 3600000, contextHash: "ctx:crash",`,
      `  budgets: () => ({ stepsConsumed: 1, toolCallsConsumed: 1, elapsedBudgetMs: 0, stagnationEpisodes: 0 }),`,
      `  developmentOnly: true,`,
      `});`,
      `k.openMission();`,
      `const c = k.commitElementary({ step: 1, elemIndex: 1, toolName: "exec", args: { command: "boom" }, effectClass: "non_idempotent" });`,
      `if (!c.ok) { console.error("commit-failed:" + c.reason); process.exit(2); }`,
      `k.settleTransport({ dispatchKey: c.dispatchKey, outcome: "ok" });`,
      `process.kill(process.pid, "SIGKILL");`,
    ].join("\n"));
    const child = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", script], { timeout: 30_000 });
    assert.notEqual(child.status, 0, "child must be SIGKILLed");
    assert.equal(child.stderr?.toString(), "", "the child committed and settled cleanly before the kill");

    // B001-LOCK-01: open() FAILS CLOSED on the stale lock; recovery is an
    // explicit operator act.
    const holder = new MissionJournal(dir);
    assert.throws(() => holder.open(), LockHeldError, "open() must not auto-reclaim a stale lock");
    holder.recoverStaleLock();
    const j = new MissionJournal(dir, { authorityFor: () => true });
    j.open();
    const m = j.state("mcrash")!;
    assert.equal(m.status, "UNRESOLVED");
    const d = m.dispatches.get("mmcrash:s1:o1")!;
    assert.equal(d.transportSettled, true);
    assert.equal(d.transportOutcome, "ok");
    assert.equal(d.effectSettled, false, "transport success never implies effect settlement (F05)");
    // B002-R02 (REV-B-002-05): capture the BOUND deadlineAt from the durable
    // record — the recovery kernel MUST use the SAME absolute deadline. GPT:
    // "La deadline assoluta della stessa missione non può essere estesa
    // implicitamente attraverso la costruzione di un nuovo kernel."
    const boundDeadline = m.deadlineAt!;
    j.close();

    // The recovery kernel must match the CHILD's identity (sessionId,
    // principalId, runId, contextHash, deadlineAt) — including the deadline.
    let calls = 0;
    const kernel2 = new DurableKernel({
      stateDir: dir, missionId: "mcrash",
      sessionId: "s", principalId: "p", runId: "run-crash",
      deadlineAt: boundDeadline, contextHash: "ctx:crash",
      budgets: () => ({ stepsConsumed: 0, toolCallsConsumed: 0, elapsedBudgetMs: 0, stagnationEpisodes: 0 }),
      developmentOnly: true,
    });
    kernel2.openMission(); // UNRESOLVED is allowed (crash-recovered, not terminal)
    const adapter2 = new ExecutionAdapter(stubOpts({
      callDevice: async () => { calls++; return { ok: true }; },
      durableHook: kernel2,
    }));
    await assert.rejects(
      () => adapter2.execute("exec", { command: "boom", cwd: "." }, "tc1"),
      (err: any) => {
        assert.ok(err instanceof TransportError);
        assert.equal(err.status, "not_dispatched");
        assert.match(err.cause, /already_registered/);
        return true;
      },
    );
    assert.equal(calls, 0, "post-crash restart never duplicates the dispatch");
    kernel2.close();
    const intents = journalLines(dir).filter((l) => l.kind === "dispatch_intent");
    assert.equal(intents.length, 1, "exactly ONE durable intent across the crash");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ============================================================================
// INT-08: REAL process crash DURING a non-dispatch: the child committed and
// settled transport, then died before effect_settled. Recovery must show the
// effect as UNSETTLED/UNRESOLVED (B002-INT-02/04: no unsafe replay, terminal
// status must not conceal unresolved effects).
// ============================================================================
test("INT-08: crash mid-dispatch leaves the effect provably unsettled", () => {
  const dir = tmp();
  try {
    const script = join(dir, "mid-crash-child.ts");
    writeFileSync(script, [
      `import { DurableKernel } from ${JSON.stringify(KERNEL_URL)};`,
      `const k = new DurableKernel({`,
      `  stateDir: ${JSON.stringify(dir)}, missionId: "mmid", sessionId: "s", principalId: "p",`,
      `  runId: "run-mid", deadlineAt: Date.now() + 3600000, contextHash: "ctx:mid",`,
      `  budgets: () => ({ stepsConsumed: 1, toolCallsConsumed: 1, elapsedBudgetMs: 0, stagnationEpisodes: 0 }),`,
      `  developmentOnly: true,`,
      `});`,
      `k.openMission();`,
      `const c = k.commitElementary({ step: 1, elemIndex: 1, toolName: "fs.write", args: { path: "/x" }, effectClass: "unknown" });`,
      `if (!c.ok) { console.error("commit-failed:" + c.reason); process.exit(2); }`,
      `if (process.env.TRANSSETTLE !== "0") k.settleTransport({ dispatchKey: c.dispatchKey, outcome: "unknown", detail: { cause: "crashed mid-flight" } });`,
      `// Hard kill BEFORE any effect_settled is written:`,
      `process.kill(process.pid, "SIGKILL");`,
    ].join("\n"));
    const child = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", script], {
      timeout: 30_000,
      env: { ...process.env, TRANSSETTLE: "0" },
    });
    assert.notEqual(child.status, 0, "child must be SIGKILLed");
    assert.equal(child.stderr?.toString(), "", "child committed cleanly before the kill");

    const holder = new MissionJournal(dir);
    assert.throws(() => holder.open(), LockHeldError);
    holder.recoverStaleLock();
    const j = new MissionJournal(dir, { authorityFor: () => true });
    j.open();
    const m = j.state("mmid")!;
    // dispatchKeyFor(missionId, step, elemIndex) === `m${missionId}:s${step}:o${elemIndex}`
    // missionId "mmid" => "mmmid:s1:o1"
    const d = m.dispatches.get("mmmid:s1:o1")!;
    assert.ok(d, "the intent survived the crash");
    assert.equal(d.transportSettled, false, "no transport settlement was ever written (crash before settle)");
    assert.equal(d.effectSettled, false, "effect stays unsettled — never concealed (B002-INT-04)");
    // B002-INT-03: the pre-committed budget was NEVER handed back by the crash.
    assert.equal(m.committedBudgets.stepsConsumed, 1, "committed budget preserved across the crash");
    // The recovered mission is UNRESOLVED: execution of it is constrained.
    assert.equal(m.status, "UNRESOLVED", "unresolved outcome constrains the mission (B002-INT-04)");
    assert.throws(() => j.resume({ missionId: "mmid", operatorId: "op-1" }), IllegalTransitionError, "unsafe replay refused");
    j.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ============================================================================
// INT-09: concurrent mission isolation — two kernels on SEPARATE state dirs
// run interleaved; a failure/stagnation in one never touches the other's
// budget, dispatch keys, or terminal status.
// ============================================================================
test("INT-09: two concurrent missions are fully isolated", async () => {
  const dirA = tmp();
  const dirB = tmp();
  try {
    const kA = mkKernel(dirA, "mA");
    const kB = mkKernel(dirB, "mB");

    const aCommit = kA.commitElementary({ step: 1, elemIndex: 1, toolName: "exec", args: { cmd: "a" }, effectClass: "unknown" });
    const bCommit = kB.commitElementary({ step: 1, elemIndex: 1, toolName: "exec", args: { cmd: "b" }, effectClass: "unknown" });
    assert.ok(aCommit.ok && bCommit.ok);
    // Keys are namespaced per mission — no cross-talk even with equal seq.
    assert.notEqual(aCommit.dispatchKey, bCommit.dispatchKey);
    assert.equal(aCommit.dispatchKey, "mmA:s1:o1");
    assert.equal(bCommit.dispatchKey, "mmB:s1:o1");

    // Stagnation + budget churn in A only. Large elapsed keeps the
    // monotonicity guard satisfied regardless of wall-clock drift.
    kA.noteStagnationEpisode();
    kA.journal.commitBudget({ missionId: "mA", budgets: { stepsConsumed: 5, toolCallsConsumed: 5, elapsedBudgetMs: 999999, stagnationEpisodes: 9 } });
    const bBefore = kB.journal.state("mB")!.committedBudgets;
    assert.equal(bBefore.stepsConsumed, 1, "B budget untouched by A");
    // B002-R05: A settled ok but the effect stayed UNSETTLED (unknown-class)
    // — the mission carries an uncertain dispatch, so the terminal close is
    // REFUSED (quarantined) even on the plain gateway path; A's close never
    // touches B. The refusal PROPAGATES from the writer (no swallow): the
    // journal-level closeMission throws over an uncertain effect and surfaces
    // QUARANTINED — never a durable CLOSED line.
    assert.throws(() => kA.closeMission("test_done:A"), /uncertain effect|illegal transition|IllegalTransition/i, "plain close over an uncertain effect is refused (B002-R05)");
    assert.ok(kA.journal.state("mA")!.status !== "CLOSED", "A refused plain close over an uncertain effect (B002-R05)");
    assert.ok(kA.journal.state("mA")!.status === "QUARANTINED" || kA.journal.state("mA")!.status === "UNRESOLVED", "A surfaces QUARANTINED/UNRESOLVED, never CLOSED");
    assert.equal(kB.journal.state("mB")!.status, "RUNNING", "A's terminal handling never touches B");
    // A further commit on B STILL WORKS while A is quarantined — the failed
    // terminal handling of A never touches B's budget, keys or lifecycle.
    const b2 = kB.commitElementary({ step: 2, elemIndex: 2, toolName: "fs.read", args: { p: "b2" }, effectClass: "idempotent" });
    assert.ok(b2.ok);
    assert.equal(b2.dispatchKey, "mmB:s2:o2");
    kA.close();
    kB.close();
  } finally {
    rmSync(dirA, { recursive: true, force: true });
    rmSync(dirB, { recursive: true, force: true });
  }
});

// ============================================================================
// INT-10: DMR disabled -> ZERO behavior change. Without the hook the adapter
// is pure pass-through: identical results, no journal file ever created,
// no kernel construction side effects.
// ============================================================================
test("INT-10: kernel disabled (no hook) is a complete no-op", async () => {
  const dir = tmp();
  try {
    const stub = { content: "stub-result" };
    const calls: string[] = [];
    const opts: any = stubOpts({
      callDevice: async (_d: string, method: string) => { calls.push(method); return stub; },
      // NO durableHook — default behavior must be unchanged.
    });
    const adapter = new ExecutionAdapter(opts);
    const r1 = await adapter.execute("read_file", { path: "/tmp/a.txt" }, "tc1");
    const r2 = await adapter.execute("write_file", { path: "/tmp/a.txt", content: "x" }, "tc2");
    const r3 = await adapter.execute("read_file", { path: "/tmp/a.txt" }, "tc3");
    assert.equal(r1.isError, false);
    assert.equal(r2.isError, false);
    assert.equal(r3.isError, false);
    assert.deepEqual(calls, ["fs.read", "fs.write", "fs.read"]);
    // The state dir was NEVER created: no journal, no missions dir, no lock.
    assert.equal(existsSync(join(dir, "missions", "journal.jsonl")), false);
    assert.equal(existsSync(join(dir, "missions")), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});