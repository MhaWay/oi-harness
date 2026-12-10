// B-002 REV-B-002-05 — FINAL acceptance evidence INT-12..INT-20.
//
// GPT directive (verbatim): "Procedere con correzioni E test contestualmente
// (INT-12..INT-20 come criteri di accettazione, NON adattare i test al
// comportamento corrente). Nessun'altra review intermedia: dopo le correzioni,
// presentare il commit finale con tutte le evidenze."
//
// Criterion (verbatim): "una garanzia dichiarata deve essere imposta
// dall'architettura, non dipendere dal fatto che il chiamante si comporti
// correttamente."
//
// Same discipline as the B-001/B-002 suites: REAL code paths. The only
// stubs are the provider HTTP transport (fake local server) and the device
// transport (callDevice) — the unit under test (kernel, journal, loop,
// ChatRuntime binding) is NEVER mocked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, appendFileSync, existsSync, readFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { SessionsStore, MemoryStore, GrantsStore, MissionJournal } from "@o-harness/core";
import { ChatRuntime } from "../src/chat.ts";
import { ExecutionAdapter } from "../src/core/execution-adapter.ts";
import { DurableKernel, requireFullDurableHook } from "../src/core/durable-kernel.ts";
import { TransportError } from "../src/core/loop/types.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";

const testAccounting = createDeterministicAccountingAdapter("calibrated");

// ============================================================================
// Helpers
// ============================================================================

function tmp(): string { return mkdtempSync(join(tmpdir(), "oi-b002-accept-")); }

function zeroBudgets() { return { stepsConsumed: 1, toolCallsConsumed: 1, elapsedBudgetMs: 0, stagnationEpisodes: 0 }; }

function baseKernelOpts(stateDir: string, missionId: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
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
  };
}

/** Kernel WITHOUT openMission (the runtime/binding or the test drives open). */
function mkKernelRaw(stateDir: string, missionId: string, over: Record<string, unknown> = {}): DurableKernel {
  return new DurableKernel(baseKernelOpts(stateDir, missionId, over) as any);
}

function mkKernel(stateDir: string, missionId: string, over: Record<string, unknown> = {}): DurableKernel {
  const kernel = mkKernelRaw(stateDir, missionId, over);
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

/** Fake streaming provider (same shape as e2e-authoritative.test.ts). */
function fakeProvider(): Promise<{
  url: string;
  close: () => void;
  captured: Array<{ messages: any[] }>;
  responses: Array<{ content: string; tool_calls?: any[] }>;
  setResponses: (r: Array<{ content: string; tool_calls?: any[] }>) => void;
}> {
  const captured: Array<{ messages: any[] }> = [];
  const responses: Array<{ content: string; tool_calls?: any[] }> = [];
  return new Promise((resolve) => {
    const srv = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: any) => { body += chunk; });
      req.on("end", () => {
        try { captured.push({ messages: JSON.parse(body).messages ?? [] }); } catch { /* ignore */ }
        const resp = responses.length > 0 ? responses.shift()! : { content: "Hello from fake provider" };
        res.writeHead(200, { "content-type": "text/event-stream" });
        const send = (o: string) => { res.write("data: " + o + "\n\n"); };
        if (resp.tool_calls) {
          send(JSON.stringify({
            choices: [{
              delta: {
                tool_calls: resp.tool_calls.map((tc, i) => ({
                  index: i,
                  id: tc.id ?? "call_" + i,
                  type: "function",
                  function: { name: tc.name, arguments: JSON.stringify(tc.args) },
                })),
              },
            }],
          }));
        } else {
          send(JSON.stringify({ choices: [{ delta: { content: resp.content } }] }));
        }
        send(JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }));
        res.write("data: [DONE]\n\n");
        res.end();
      });
    });
    srv.listen(0, "127.0.0.1", () => {
      const url = "http://127.0.0.1:" + (srv.address() as any).port + "/v1";
      resolve({ url, close: () => srv.close(), captured, responses, setResponses: (r) => { responses.length = 0; responses.push(...r); } });
    });
  });
}

function mkSettings(url: string) {
  return {
    resolveDefault: () => ({
      provider: { id: "test-provider", name: "test", baseUrl: url, models: [], extra: {} },
      baseUrl: url,
      apiKey: undefined,
      model: { id: "qwen-test", extra: { contextWindow: 131072 } },
      effort: "low" as const,
    }),
  };
}

/** A REAL OI-mode ChatRuntime rig (sessions/memory/grants on disk). */
async function oiRig(url: string, over: Record<string, unknown> = {}) {
  const dir = tmp();
  const sessions = new SessionsStore(dir);
  sessions.create("t", "main");
  const memory = new MemoryStore(dir);
  const grants = new GrantsStore(dir);
  grants.grant("local", "exec");
  grants.grant("device-1", "exec");
  const chat = new ChatRuntime({
    settings: mkSettings(url),
    sessions,
    memory,
    grants,
    callDevice: async () => ({}),
    contextMode: "oi",
    accountingAdapter: testAccounting,
    host: () => ({ platform: "linux", arch: "x64", hostname: "test-host" }),
    ...over,
  } as any);
  return { chat, dir, grants };
}

// ============================================================================
// INT-12: journal open/pre-commit failure => ZERO cognitive activity
// (fail-closed, structured termination BEFORE activity, no legacy fallback;
// lifecycle methods are no longer optional — a partial hook is refused).
// ============================================================================
test("INT-12: lifecycle enforcement + fail-closed structured termination before any activity", async () => {
  // (a) A PARTIAL hook is refused AT BINDING (the seam is no longer optional):
  // the new R03 lifecycle members are part of the mandatory set.
  const partial = {
    commitElementary: () => ({ ok: true, dispatchKey: "k" }),
    settleTransport: () => {},
  } as any;
  assert.throws(() => requireFullDurableHook(partial), /B002-R01/, "partial hook refused");
  try {
    requireFullDurableHook(partial);
  } catch (err) {
    const msg = String((err as Error).message);
    for (const name of ["openMission", "closeMission", "checkpointCognitive", "commitPreActivityBudget", "plannerDeadlineExceeded", "noteFailureEpisode"]) {
      assert.ok(msg.includes(name), "missing lifecycle method named in the refusal: " + name);
    }
  }

  // (b) Journal OPEN failure => the run terminates STRUCTURALLY before ANY
  // cognitive activity: no user entry is appended, no inference, no legacy
  // fallback path exists.
  {
    const dir = tmp();
    try {
      const kernel = mkKernelRaw(dir, "i12-open", {
        failPoint: (op: string) => { if (op.includes("opened")) throw new Error("injected open failure"); },
      });
      const entries: any[] = [];
      const sessions = {
        get: (id: string) => (id === "s1" ? { id, title: "T", entries } : null),
        list: () => [{ id: "s1", title: "T", entries }],
        append: (sessionId: string, entry: any) => { const e = { ...entry, seq: entries.length }; entries.push(e); return e; },
        rename: () => true,
      } as any;
      const rt = new ChatRuntime({
        settings: { resolveDefault: () => ({ baseUrl: "http://127.0.0.1:9", apiKey: "k", model: { id: "m" }, effort: "medium" }) } as any,
        sessions,
        memory: { search: () => [] } as any,
        callDevice: async () => ({ ok: true }),
        broadcast: () => {},
        durableHook: kernel,
      } as any);
      await assert.rejects(
        () => rt.chat("s1", "hello", {}),
        (err: any) => /B002-R01/.test(String(err?.message)) && /injected open failure/.test(String(err?.message)),
        "structured termination BEFORE activity",
      );
      assert.equal(entries.length, 0, "ZERO cognitive activity: no user entry appended");
      assert.ok(!journalLines(dir).some((l) => l.kind === "budget_committed"), "no budget committed after a refused open");
      kernel.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }

  // (c) Pre-commit (budget) failure => same structured termination: the
  // mission IS opened, but the activity never starts (no user entry, no
  // checkpoint, no inference).
  {
    const dir = tmp();
    try {
      const kernel = mkKernelRaw(dir, "i12-precommit", {
        failPoint: (op: string) => { if (op.includes("budget_committed")) throw new Error("injected pre-commit failure"); },
      });
      const entries: any[] = [];
      const sessions = {
        get: (id: string) => (id === "s1" ? { id, title: "T", entries } : null),
        list: () => [{ id: "s1", title: "T", entries }],
        append: (sessionId: string, entry: any) => { const e = { ...entry, seq: entries.length }; entries.push(e); return e; },
        rename: () => true,
      } as any;
      const rt = new ChatRuntime({
        settings: { resolveDefault: () => ({ baseUrl: "http://127.0.0.1:9", apiKey: "k", model: { id: "m" }, effort: "medium" }) } as any,
        sessions,
        memory: { search: () => [] } as any,
        callDevice: async () => ({ ok: true }),
        broadcast: () => {},
        durableHook: kernel,
      } as any);
      await assert.rejects(
        () => rt.chat("s1", "hello", {}),
        (err: any) => /B002-R01/.test(String(err?.message)) && /injected pre-commit failure/.test(String(err?.message)),
      );
      assert.equal(entries.length, 0, "ZERO cognitive activity: no user entry appended");
      const lines = journalLines(dir);
      assert.ok(lines.some((l) => l.kind === "opened"), "the mission open itself succeeded");
      assert.ok(!lines.some((l) => l.kind === "budget_committed"), "the pre-commit never became durable");
      assert.ok(!lines.some((l) => l.kind === "checkpoint"), "no checkpoint activity started");
      kernel.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

// ============================================================================
// INT-13: REAL runtime identity bound; mismatch refused. missionId/sessionId/
// principalId/runId/deadlineAt/contextHash are ALL validated; no incompatible
// or terminal mission is ever re-used (no implicit deadline extension).
// ============================================================================
test("INT-13: identity binding — every field compared; terminal/inconsistent missions refused", async () => {
  const missionId = "id13";
  // The deadline is FIXED for the whole test: a difference of even a few ms
  // between two kernel constructions must NOT accidentally create a mismatch
  // in the positive control (the test compares FIELDS, not wall-clock luck).
  const D = Date.now() + 3_600_000;

  function withKernelPair(run: (dir: string, k1: DurableKernel) => void, over: Record<string, unknown> = {}, terminalFirst = false) {
    const dir = tmp();
    try {
      const k1 = mkKernel(dir, missionId, { deadlineAt: D });
      if (terminalFirst) k1.closeMission("run:done");
      k1.close();
      run(dir, k1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }

  // Positive control: an IDENTICAL identity may re-attach (idempotent reuse).
  withKernelPair((dir) => {
    const k2 = new DurableKernel(baseKernelOpts(dir, missionId, { deadlineAt: D }) as any);
    k2.openMission(); // must NOT throw
    k2.close();
  });

  // deadlineAt IS compared: a new kernel with a DIFFERENT absolute deadline
  // cannot implicitly extend the same mission (GPT R02 criterion).
  withKernelPair((dir) => {
    const k2 = new DurableKernel(baseKernelOpts(dir, missionId, { deadlineAt: Date.now() + 7_200_000 }) as any);
    assert.throws(() => k2.openMission(), /deadlineAt/, "deadline mismatch refused");
    k2.close();
  });

  // runId / sessionId / contextHash / principalId mismatches refused.
  withKernelPair((dir) => {
    const k2 = new DurableKernel(baseKernelOpts(dir, missionId, { deadlineAt: D, runId: "run-other" }) as any);
    assert.throws(() => k2.openMission(), /runId/);
    k2.close();
  });
  withKernelPair((dir) => {
    const k2 = new DurableKernel(baseKernelOpts(dir, missionId, { deadlineAt: D, sessionId: "s-other" }) as any);
    assert.throws(() => k2.openMission(), /sessionId/);
    k2.close();
  });
  withKernelPair((dir) => {
    const k2 = new DurableKernel(baseKernelOpts(dir, missionId, { deadlineAt: D, contextHash: "ctx-other" }) as any);
    assert.throws(() => k2.openMission(), /contextHash/);
    k2.close();
  });
  withKernelPair((dir) => {
    const k2 = new DurableKernel(baseKernelOpts(dir, missionId, { deadlineAt: D, principalId: "p-other" }) as any);
    assert.throws(() => k2.openMission(), /principalId/);
    k2.close();
  });

  // A TERMINAL mission is never re-used for a new run.
  withKernelPair((dir) => {
    const k2 = new DurableKernel(baseKernelOpts(dir, missionId, { deadlineAt: D }) as any);
    assert.throws(() => k2.openMission(), /terminal mission is never re-used/, "CLOSED mission refused");
    k2.close();
  }, {}, true);

  // A JOURNAL_INCONSISTENT mission is explicitly excluded (fail closed):
  // a fold-poisoned journal is never re-opened by a new kernel.
  {
    const dir = tmp();
    try {
      const k1 = mkKernel(dir, missionId, { deadlineAt: D });
      k1.close();
      // Poison the fold: an invalid `closed` line (missing terminalReason).
      appendFileSync(
        join(dir, "missions", "journal.jsonl"),
        JSON.stringify({ v: 1, seq: 999, ts: Date.now(), missionId, kind: "closed", payload: {} }) + "\n",
      );
      const k2 = new DurableKernel(baseKernelOpts(dir, missionId, { deadlineAt: D }) as any);
      // Fail-closed either way: the strict open path refuses the whole
      // journal over a complete-but-invalid record (JournalCorruptionError),
      // or the recovery fold marks the mission JOURNAL_INCONSISTENT. Both
      // refuse the open — the poisoned mission is NEVER re-used.
      assert.throws(() => k2.openMission(), /corrupt record|JOURNAL_INCONSISTENT/, "poisoned fold refused (fail closed)");
      try { k2.close(); } catch { /* refusal may leave the kernel unopened */ }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

// ============================================================================
// INT-14a: the planner consumes the PERSISTED deadline (journal-folded
// deadlineAt) — a past deadline terminates the REAL run with ZERO inference.
// ============================================================================
test("INT-14a: planner consumes the journal-persisted deadline; zero inference when elapsed", async () => {
  const past = Date.now() - 1000;
  const fake = await fakeProvider();
  const kernel = mkKernel(tmp(), "i14a", { deadlineAt: past });
  const rig = await oiRig(fake.url, { durableHook: kernel });
  try {
    // The predicate reads the journal-FOLDED state, not a private clock.
    assert.equal(kernel.plannerDeadlineExceeded(), true, "persisted deadline elapsed => planner deadline exceeded");
    const st = kernel.journal.state("i14a");
    assert.equal(st?.deadlineAt, past, "deadlineAt is persisted in the journal (folded state)");

    fake.setResponses([{ content: "MUST NEVER BE ASKED" }]);
    const out = await rig.chat.chat("main", "hello", { principalId: "test-caller" });
    assert.match(String(out.text), /deadline elapsed/i, "run terminates on the persisted deadline");
    assert.equal(fake.captured.length, 0, "ZERO provider inference after the deadline is detected");
  } finally {
    kernel.close();
    rig.chat.close?.();
    fake.close();
    rmSync(rig.dir, { recursive: true, force: true });
  }
});

// ============================================================================
// INT-14b: a PRE-COMMIT exists for EVERY REAL cognitive activity, labelled
// with the REAL activity label (not a synthetic placeholder).
// ============================================================================
test("INT-14b: per-real-activity pre-commit with REAL activity labels in a REAL OI run", async () => {
  const fake = await fakeProvider();
  fake.setResponses([
    { content: "", tool_calls: [{ id: "call_1", name: "exec", args: { command: "echo test" } }] },
    { content: "Tool executed successfully" },
  ]);
  const dir = tmp();
  const kernel = mkKernel(dir, "i14b");
  const rig = await oiRig(fake.url, { durableHook: kernel });
  try {
    const out = await rig.chat.chat("main", "run echo test", { principalId: "test-caller" });
    assert.match(String(out.text), /Tool executed successfully/);

    const activities = journalLines(dir)
      .filter((l) => l.kind === "budget_committed")
      .map((l) => l.payload.activity)
      .filter((a): a is string => typeof a === "string");
    assert.ok(activities.includes("chat.run.pre-activity"), "run pre-activity pre-commit recorded");
    assert.ok(
      activities.some((a) => /^chat\.oi\.plan:turn=\d+$/.test(a)),
      "EVERY plan activity pre-commits with its REAL label: " + JSON.stringify(activities),
    );
    assert.ok(activities.length >= 3, "pre-commits exist for the run + EACH plan turn, got " + JSON.stringify(activities));
  } finally {
    kernel.close();
    fake.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(rig.dir, { recursive: true, force: true });
  }
});

// ============================================================================
// INT-14c: a REAL failure/recovery episode is durably recorded (observe path)
// and the stagnation counter is REBUILT from the journal across a restart —
// never inferred from callback counts, never reset to zero.
// ============================================================================
test("INT-14c: real failure episode durable + counter rebuilt from journal after restart", async () => {
  // Phase 1 — REAL runtime failure recorded durably.
  {
    const fake = await fakeProvider();
    fake.setResponses([
      { content: "", tool_calls: [{ id: "call_1", name: "exec", args: { command: "echo test" } }] },
      { content: "done" },
    ]);
    const dirA = tmp();
    const kernel = mkKernel(dirA, "i14c");
    const rig = await oiRig(fake.url, {
      durableHook: kernel,
      callDevice: async () => { throw new Error("ECONNRESET device offline"); },
    });
    try {
      try { await rig.chat.chat("main", "run echo test", { principalId: "test-caller" }); } catch { /* terminal close may be refused over the uncertain effect — journal is the evidence */ }
      const budgets = journalLines(dirA)
        .filter((l) => l.kind === "budget_committed")
        .map((l) => l.payload.budgets?.stagnationEpisodes ?? 0);
      assert.ok(budgets.some((v: number) => v >= 1), "a REAL failure episode is durably recorded: " + JSON.stringify(budgets));
    } finally {
      kernel.close();
      fake.close();
      rmSync(dirA, { recursive: true, force: true });
      rmSync(rig.dir, { recursive: true, force: true });
    }
  }

  // Phase 2 — restart: the counter is REBUILT from the durable records.
  {
    const dir = tmp();
    const D2 = Date.now() + 3_600_000; // fixed identity across the restart
    // Fixed elapsed floor: the monotonicity rule compares elapsedBudgetMs
    // too — a restart must never REPLENISH budget (B-N05).
    const fixedBudgets = () => ({ stepsConsumed: 1, toolCallsConsumed: 1, elapsedBudgetMs: 10_000, stagnationEpisodes: 0 });
    try {
      const k1 = mkKernel(dir, "i14c-restart", { deadlineAt: D2, budgets: fixedBudgets });
      k1.noteFailureEpisode();
      k1.noteFailureEpisode();
      k1.close(); // journal resource released; the mission is NOT terminal

      const k2 = mkKernel(dir, "i14c-restart", { deadlineAt: D2, budgets: fixedBudgets }); // re-attach after restart
      // Without the journal rebuild the fresh kernel would commit
      // stagnationEpisodes=1 and violate monotonicity (the fold already
      // committed 2). The commit succeeding IS the rebuild evidence.
      k2.noteFailureEpisode(); // must not throw
      const budgets = journalLines(dir)
        .filter((l) => l.kind === "budget_committed")
        .map((l) => l.payload.budgets?.stagnationEpisodes ?? 0);
      const last = budgets[budgets.length - 1];
      assert.ok(last >= 2, "counter rebuilt from the journal, never reset: " + JSON.stringify(budgets));
      k2.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

// ============================================================================
// INT-15: structured evidence adapter -> fold ROUND-TRIP. The effectState of
// a TransportError is propagated to the durable settlement, and the fold
// reconstructs the diagnostics exactly (cause + effectMayBeApplied).
// ============================================================================
test("INT-15: structured TransportError evidence survives the adapter->fold round-trip", async () => {
  const dir = tmp();
  const kernel = mkKernel(dir, "i15", { authorityFor: () => true });
  let transportCalls = 0;
  const adapter = new ExecutionAdapter(stubOpts({
    durableHook: kernel,
    callDevice: async () => {
      transportCalls++;
      throw new TransportError("d1", "exec", "failed", "applied", "device_timeout");
    },
  }));
  try {
    await assert.rejects(
      () => adapter.execute("exec", { command: "apply-effect", cwd: "." }, "tc15"),
      (e: any) => e instanceof TransportError,
      "the transport error propagates (not flattened)",
    );
    assert.equal(transportCalls, 1);

    const settled = journalLines(dir).find((l) => l.kind === "dispatch_settled");
    assert.ok(settled, "settlement persisted");
    assert.equal(settled.payload.transportOutcome, "error");
    assert.equal(settled.payload.cause, "device_timeout");
    // The TRUSTED effectState "applied" translates to effectMayBeApplied=true.
    assert.equal(settled.payload.effectMayBeApplied, true, "effectState propagated from the TransportError");

    // Fold round-trip: a fresh journal over the SAME records reconstructs
    // the diagnostics exactly.
    kernel.close();
    const j2 = new MissionJournal(dir, { authorityFor: () => true });
    j2.open();
    const st = j2.state("i15");
    assert.ok(st, "mission recovered from the fold");
    const d = st.dispatches.get(settled.payload.dispatchKey);
    assert.ok(d, "dispatch recovered");
    assert.equal(d.transportSettled, true);
    assert.equal(d.cause, "device_timeout", "fold rebuilds the structured cause");
    assert.equal(d.effectMayBeApplied, true, "fold rebuilds the structured effect evidence");
    j2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ============================================================================
// INT-16: unsettled intent + close => NO ordinary CLOSED — writer AND fold
// apply the SAME rule, including the authority_lost paths.
// ============================================================================
test("INT-16: unsettled intent blocks ordinary CLOSED (writer, authority_lost, fold)", async () => {
  // Writer path: an unsettled intent -> closeMission quarantines and the
  // ordinary closed line is NEVER written.
  {
    const dir = tmp();
    let allow = true;
    const k = new DurableKernel(baseKernelOpts(dir, "i16", { authorityFor: () => allow }) as any);
    k.openMission();
    try {
      const c1 = k.commitElementary({ step: 1, elemIndex: 1, toolName: "exec", args: { c: "mutate" }, effectClass: "unknown" });
      assert.equal(c1.ok, true);
      assert.equal((c1 as any).dispatchKey !== undefined, true);
      k.settleTransport({ dispatchKey: (c1 as any).dispatchKey, outcome: "error", detail: { cause: "timeout" } });

      // authority_lost path over an uncertain effect: the durable
      // authority_lost close is REFUSED too (no implicit exception).
      // (Checked while the mission is still RUNNING: the journal status is
      // the authoritative precondition.)
      allow = false;
      assert.throws(
        () => k.journal.dispatchIntent({
          missionId: "i16", dispatchKey: "manual-i16", turn: 2, toolName: "exec",
          argsHash: "h", effectClass: "unknown", verificationLevel: "gateway-v1",
        }),
        /authority|R05/,
        "authority_lost close refused over an uncertain effect",
      );
      let lines = journalLines(dir);
      assert.ok(!lines.some((l) => l.kind === "closed"), "authority_lost wrote NO closed line");

      // Ordinary close is refused AND quarantined instead.
      allow = true;
      assert.throws(() => k.closeMission("run:done"), "ordinary close refused over an unsettled intent");
      lines = journalLines(dir);
      assert.ok(lines.some((l) => l.kind === "quarantined"), "quarantine recorded instead of a normal close");
      assert.ok(!lines.some((l) => l.kind === "closed"), "NO ordinary closed line");

      // With authority restored the mission STILL cannot end ordinarily.
      assert.throws(() => k.closeMission("run:done"), "close remains refused after re-acquisition");
      lines = journalLines(dir);
      assert.ok(!lines.some((l) => l.kind === "closed"), "still NO ordinary closed line");
    } finally {
      k.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // Fold path: a hand-written `closed` over an UNSETTLED intent is rejected
  // by the fold exactly like the writer rejects it — the mission is NOT
  // CLOSED (fail closed: fold marks JOURNAL_INCONSISTENT).
  {
    const dir = tmp();
    try {
      const now = Date.now();
      const rows = [
        { v: 1, seq: 0, ts: now, missionId: "fold16", kind: "opened", payload: { sessionId: "s", principalId: "p", runId: "r", deadlineAt: now + 3_600_000, contextHash: "c" } },
        { v: 1, seq: 1, ts: now, missionId: "fold16", kind: "dispatch_intent", payload: { dispatchKey: "k1", turn: 1, toolName: "exec", argsHash: "h", effectClass: "unknown", verificationLevel: "gateway-v1" } },
        { v: 1, seq: 2, ts: now, missionId: "fold16", kind: "closed", payload: { terminalReason: "done" } },
      ];
      mkdirSync(join(dir, "missions"), { recursive: true });
      writeFileSync(join(dir, "missions", "journal.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
      const j = new MissionJournal(dir, { authorityFor: () => true });
      j.open();
      const st = j.state("fold16");
      assert.ok(st, "mission folded");
      assert.notEqual(st.status, "CLOSED", "fold NEVER accepts a closed record over an unsettled intent");
      assert.equal(st.status, "JOURNAL_INCONSISTENT", "fail-closed: the smuggled closure poisons the fold");
      j.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

// ============================================================================
// INT-17: a quarantine WRITE failure must never allow a subsequent ordinary
// close — the failure propagates and no closed line can ever appear.
// ============================================================================
test("INT-17: quarantine write failure blocks any subsequent close", async () => {
  const dir = tmp();
  const k = new DurableKernel(baseKernelOpts(dir, "i17", {
    failPoint: (op: string) => { if (op.includes("quarantined")) throw new Error("injected quarantine failure"); },
  }) as any);
  k.openMission();
  try {
    const c1 = k.commitElementary({ step: 1, elemIndex: 1, toolName: "exec", args: { c: "mutate" }, effectClass: "unknown" });
    assert.equal(c1.ok, true);
    k.settleTransport({ dispatchKey: (c1 as any).dispatchKey, outcome: "error", detail: { cause: "timeout" } });

    assert.throws(() => k.closeMission("run:done"), "quarantine failure PROPAGATES (never swallowed)");
    // A subsequent close must fail the SAME way — no path to a closed line.
    assert.throws(() => k.closeMission("run:done"), "retry also fails over the quarantine failure");

    const lines = journalLines(dir);
    assert.ok(!lines.some((l) => l.kind === "closed"), "NO closed line can appear");
    assert.ok(!lines.some((l) => l.kind === "quarantined"), "the failed quarantine wrote nothing");
    assert.ok(lines.some((l) => l.kind === "dispatch_intent"), "the intent evidence is intact");
  } finally {
    k.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// INT-18: authority revoked BETWEEN the durable intent and the transport
// invocation — the transport is NEVER invoked after revocation, and the
// refusal is durable (authority_lost), not a silent no-op.
// ============================================================================
test("INT-18: revocation between durable intent and transport => zero transport invocations", async () => {
  const dir = tmp();
  let allow = true;
  const k = new DurableKernel(baseKernelOpts(dir, "i18", { authorityFor: () => allow }) as any);
  k.openMission();
  let transportCalls = 0;
  const adapter = new ExecutionAdapter(stubOpts({
    durableHook: k,
    callDevice: async () => { transportCalls++; return { ok: true }; },
  }));
  try {
    // The FIRST dispatch is a REAL adapter dispatch while the authority is
    // alive: durable intent -> transport -> settlement, all journaled.
    await adapter.execute("exec", { command: "ls", cwd: "." }, "tc18a");
    assert.equal(transportCalls, 1, "the pre-revocation dispatch reached the transport exactly once");
    const intentCountBefore = journalLines(dir).filter((l) => l.kind === "dispatch_intent").length;
    assert.equal(intentCountBefore, 1, "the first dispatch carries a durable intent");

    // Revocation AFTER that durable record, BEFORE any further transport call.
    allow = false;
    await assert.rejects(
      () => adapter.execute("exec", { command: "ls", cwd: "." }, "tc18b"),
      (e: any) => e instanceof TransportError,
      "the revoked dispatch is refused with a structured TransportError",
    );
    assert.equal(transportCalls, 1, "the transport was NEVER invoked after the revocation");

    const lines = journalLines(dir);
    assert.equal(lines.filter((l) => l.kind === "dispatch_intent").length, 1, "NO second durable intent exists");
    assert.ok(
      lines.some((l) => l.kind === "closed" && l.payload.terminalReason === "authority_lost"),
      "the revocation is durably recorded (authority_lost), not silently skipped",
    );
  } finally {
    k.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// INT-19: a checkpoint from the REAL loop carries observation refs AND real
// progress derived from the Control Kernel state (not from callback counts).
// ============================================================================
test("INT-19: REAL loop checkpoints carry observation refs + kernel-derived progress", async () => {
  const fake = await fakeProvider();
  fake.setResponses([
    { content: "", tool_calls: [{ id: "call_1", name: "exec", args: { command: "echo hi" } }] },
    { content: "FINAL ANSWER" },
  ]);
  const dir = tmp();
  const kernel = mkKernel(dir, "i19");
  const rig = await oiRig(fake.url, { durableHook: kernel });
  try {
    const out = await rig.chat.chat("main", "run echo hi", { principalId: "test-caller" });
    assert.match(String(out.text), /FINAL ANSWER/);

    const checkpoints = journalLines(dir).filter((l) => l.kind === "checkpoint");
    assert.ok(checkpoints.length >= 2, "the REAL loop checkpoints at turn boundaries, got " + checkpoints.length);

    // Observation refs: EVERY observation reference is a real ref + content hash.
    const withObs = checkpoints.filter((c) => Array.isArray(c.payload.observations) && c.payload.observations.length > 0);
    assert.ok(withObs.length >= 1, "observations are transmitted to the checkpoint");
    for (const c of withObs) {
      for (const o of c.payload.observations) {
        assert.match(String(o.ref), /^loop:observation:/, "observation ref is loop-derived");
        assert.match(String(o.contentHash), /^fnv1a:/, "observation content hash is real");
      }
    }

    // Progress: derived from the loop state machine (a DECIDE step without a
    // guard), NOT from the absence of a guard on arbitrary callbacks.
    const progress = checkpoints.map((c) => c.payload.progress?.turnsCompleted ?? 0);
    assert.ok(progress.some((v: number) => v >= 1), "real progress (completed turns) persisted: " + JSON.stringify(progress));
    for (const c of checkpoints) {
      assert.equal(c.payload.goalRef.sessionId, "s-i19", "checkpoint goalRef is the BOUND identity");
      assert.ok(Array.isArray(c.payload.remainingWork.pendingIntents), "remainingWork is kernel-derived");
    }
  } finally {
    kernel.close();
    fake.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(rig.dir, { recursive: true, force: true });
  }
});

// ============================================================================
// INT-20: two CONCURRENT REAL runs — isolated identity and budget. No shared
// journal state, no cross-mission lines, independent budgets.
// ============================================================================
test("INT-20: two concurrent REAL runs with isolated identity and budget", async () => {
  const fake = await fakeProvider();
  const dirKA = tmp();
  const dirKB = tmp();
  const kernelA = mkKernel(dirKA, "conc-a");
  const kernelB = mkKernel(dirKB, "conc-b");
  const rigA = await oiRig(fake.url, { durableHook: kernelA });
  const rigB = await oiRig(fake.url, { durableHook: kernelB });
  try {
    const [outA, outB] = await Promise.all([
      rigA.chat.chat("main", "hello A", { principalId: "test-caller" }),
      rigB.chat.chat("main", "hello B", { principalId: "test-caller" }),
    ]);
    assert.match(String(outA.text), /Hello from fake provider/, "run A completed");
    assert.match(String(outB.text), /Hello from fake provider/, "run B completed");
    assert.ok(fake.captured.length >= 2, "both runs reached the provider independently");

    const linesA = journalLines(dirKA);
    const linesB = journalLines(dirKB);
    assert.ok(linesA.length > 0 && linesB.length > 0, "both journals carry durable records");
    // Identity isolation: no cross-mission line exists in either journal.
    assert.ok(linesA.every((l) => l.missionId === "conc-a"), "journal A contains ONLY mission conc-a");
    assert.ok(linesB.every((l) => l.missionId === "conc-b"), "journal B contains ONLY mission conc-b");
    // Bound identities differ in EVERY field.
    const openA = linesA.find((l) => l.kind === "opened")!.payload;
    const openB = linesB.find((l) => l.kind === "opened")!.payload;
    assert.notEqual(openA.runId, openB.runId);
    assert.notEqual(openA.sessionId, openB.sessionId);
    assert.notEqual(openA.principalId, openB.principalId);
    assert.notEqual(openA.contextHash, openB.contextHash);
    // Budget isolation: each mission pre-committed its OWN cognitive budget.
    assert.ok(linesA.some((l) => l.kind === "budget_committed"), "run A budget committed in journal A");
    assert.ok(linesB.some((l) => l.kind === "budget_committed"), "run B budget committed in journal B");
    assert.ok(linesA.every((l) => l.missionId === "conc-a" || l.kind !== "budget_committed"));
    // Fold isolation: each kernel's OWN folded state recovers exactly its
    // own mission — and NEVER the other one (no cross-mission state).
    assert.ok(kernelA.journal.state("conc-a"), "mission conc-a recovered from journal A");
    assert.ok(kernelB.journal.state("conc-b"), "mission conc-b recovered from journal B");
    assert.equal(kernelA.journal.state("conc-b"), undefined, "journal A never knows mission conc-b");
    assert.equal(kernelB.journal.state("conc-a"), undefined, "journal B never knows mission conc-a");
  } finally {
    kernelA.close();
    kernelB.close();
    fake.close();
    rmSync(dirKA, { recursive: true, force: true });
    rmSync(dirKB, { recursive: true, force: true });
    rmSync(rigA.dir, { recursive: true, force: true });
    rmSync(rigB.dir, { recursive: true, force: true });
  }
});