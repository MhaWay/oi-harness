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
import { SessionsStore, MemoryStore, GrantsStore, MissionJournal, dispatchIsUncertain } from "@o-harness/core";
import { ChatRuntime } from "../src/chat.ts";
import { ExecutionAdapter } from "../src/core/execution-adapter.ts";
import { DurableKernel, requireFullDurableHook, stableHash, type DurableBoundaryHook } from "../src/core/durable-kernel.ts";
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
  responses: Array<{ content: string; tool_calls?: any[]; delayMs?: number }>;
  setResponses: (r: Array<{ content: string; tool_calls?: any[]; delayMs?: number }>) => void;
  setMatchedResponses: (m: Record<string, Array<{ content: string; tool_calls?: any[]; delayMs?: number }>>) => void;
}> {
  const captured: Array<{ messages: any[] }> = [];
  const responses: Array<{ content: string; tool_calls?: any[]; delayMs?: number }> = [];
  // B002-F01-R2 (REV-B-002-08): per-invocation response queues routed by the
  // request content (the invocation's own user message) — two CONCURRENT
  // invocations of ONE runtime never cross-consume responses.
  const matched: Record<string, Array<{ content: string; tool_calls?: any[]; delayMs?: number }>> = {};
  return new Promise((resolve) => {
    const srv = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: any) => { body += chunk; });
      req.on("end", () => {
        try { captured.push({ messages: JSON.parse(body).messages ?? [] }); } catch { /* ignore */ }
        let resp: { content: string; tool_calls?: any[]; delayMs?: number } | undefined;
        for (const key of Object.keys(matched)) {
          if (body.includes(key)) {
            const q = matched[key];
            if (q.length > 0) resp = q.shift();
            break;
          }
        }
        if (!resp) resp = responses.length > 0 ? responses.shift()! : { content: "Hello from fake provider" };
        // B002-F01-R (REV-B-002-07): an optional per-response delay models
        // an INFERENCE IN FLIGHT while the mission deadline expires
        // (INT-14a in-flight subcase).
        const respond = () => {
          try {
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
          } catch { /* the client may be gone (deadline/abort) — never throw in the timer */ }
        };
        if (typeof resp.delayMs === "number" && resp.delayMs > 0) {
          setTimeout(respond, resp.delayMs);
        } else {
          respond();
        }
      });
    });
    srv.listen(0, "127.0.0.1", () => {
      const url = "http://127.0.0.1:" + (srv.address() as any).port + "/v1";
      resolve({ url, close: () => srv.close(), captured, responses, setResponses: (r) => { responses.length = 0; responses.push(...r); }, setMatchedResponses: (m) => { for (const k of Object.keys(matched)) delete matched[k]; for (const k of Object.keys(m)) matched[k] = [...m[k]]; } });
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

  // B002-F01-R (REV-B-002-07) subcase: the persisted identity is a
  // CONSTRAINT ON THE AUTHENTICATED IDENTITY of the execution — an
  // invocation claiming an INCOMPATIBLE principal is REFUSED (mismatch =>
  // refusal; zero inference/dispatch under the impostor identity).
  {
    const dir = tmp();
    try {
      const k1 = mkKernelRaw(dir, missionId, { deadlineAt: D, principalId: "p-static" });
      const eff1 = k1.openMission();
      assert.equal(eff1.principalId, "p-static", "the bound identity is the construction principal");
      assert.equal(eff1.missionId, missionId, "the bound identity carries the mission id");
      // B002-F01-R: an invocation claiming an INCOMPATIBLE principal is
      // REFUSED at re-attach (no substitution, no rebinding — the persisted
      // identity constrains the authenticated identity, it never grants its
      // privileges).
      assert.throws(() => k1.openMission({ principalId: "p-impostor" }), /principalId|B002-F01-R/, "impostor principal refused");
      // A COMPATIBLE re-attach still works and keeps the bound identity.
      const eff2 = k1.openMission({ principalId: "p-static" });
      assert.equal(eff2.principalId, "p-static", "a compatible invocation keeps the bound identity");
      assert.equal(eff2.missionId, missionId, "the bound identity is COMPLETE (mission id)");
      k1.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  // Runtime level (B002-F01-R, REV-B-002-07): the REAL chat() invocation
  // runs under its OWN AUTHENTICATED principal; the persisted identity is
  // a CONSTRAINT — an invocation claiming an INCOMPATIBLE principal is
  // REFUSED at binding: zero inference, zero dispatch, the mission record
  // is never re-bound, the impostor never reaches the dispatch gate.
  {
    const fake = await fakeProvider();
    fake.setResponses([
      { content: "", tool_calls: [{ id: "call_1", name: "exec", args: { command: "echo hi" } }] },
      { content: "done" },
    ]);
    const dir = tmp();
    // B002-F01-R2 (REV-B-002-08): the binding carries the REAL runtime session — the kernel is constructed with the invocation's actual session ("main"); an incompatible session is refused at re-attach (direct necessity of F01-R2).
    const kernel = mkKernelRaw(dir, "i13-run", { deadlineAt: D, sessionId: "main" });
    kernel.openMission(); // binds the construction principal "p-i13-run"
    const seenPrincipals: string[] = [];
    const rig = await oiRig(fake.url, {
      durableHook: kernel,
      localOpsForPrincipal: (p: string) => { seenPrincipals.push(p); return ["exec"]; },
    });
    try {
      // A COMPATIBLE invocation runs under its authenticated principal.
      await rig.chat.chat("main", "hello", { principalId: "p-i13-run" });
      const capturedBefore = fake.captured.length;
      assert.ok(capturedBefore >= 1, "the compatible invocation reached the provider");
      // An IMPOSTOR principal is refused at binding (mismatch => refusal).
      await assert.rejects(
        () => rig.chat.chat("main", "hello impostor", { principalId: "p-impostor" }),
        (err: any) => /B002-R01/.test(String(err?.message)) && /principalId/.test(String(err?.message)),
        "the impostor invocation is refused BEFORE any activity",
      );
      assert.equal(fake.captured.length, capturedBefore, "ZERO inference for the impostor invocation");
      assert.ok(seenPrincipals.length > 0, "the dispatch gate consulted the runtime identity");
      assert.ok(seenPrincipals.every((p) => p === "p-i13-run"), "the gate saw ONLY the authenticated principal: " + JSON.stringify(seenPrincipals));
      assert.ok(!seenPrincipals.includes("p-impostor"), "the impostor principal NEVER reaches the dispatch gate");
      const openedLines = journalLines(dir).filter((l) => l.kind === "opened");
      assert.equal(openedLines.length, 1, "the mission record is opened exactly ONCE");
      assert.equal(openedLines[0].payload.principalId, "p-i13-run", "the mission record carries the BOUND principal");
      assert.equal(kernel.identity.principalId, "p-i13-run", "the bound identity is the AUTHENTICATED one");
      assert.equal(kernel.identity.missionId, "i13-run", "the bound identity is COMPLETE (mission id)");
    } finally {
      kernel.close();
      fake.close();
      rmSync(rig.dir, { recursive: true, force: true });
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

// ============================================================================
// INT-14a: the planner consumes the PERSISTED deadline (journal-folded
// deadlineAt) — a past deadline terminates the REAL run with ZERO inference.
// ============================================================================
test("INT-14a: planner consumes the journal-persisted deadline; zero inference when elapsed", async () => {
  const past = Date.now() - 1000;
  const fake = await fakeProvider();
  const dir = tmp();
  // B002-F01 (REV-B-002-06): the mission is NOT pre-opened with a divergent
  // private clock — chat() binds it AT INVOCATION with the PAST absolute
  // deadline. The BOUND (journal-persisted) deadline is the SINGLE absolute
  // deadline of the run: the runtime adopts it (no second oiRunDeadline).
  const kernel = mkKernelRaw(dir, "i14a", { deadlineAt: past });
  const rig = await oiRig(fake.url, { durableHook: kernel });
  try {
    fake.setResponses([{ content: "MUST NEVER BE ASKED" }]);
    const out = await rig.chat.chat("main", "hello", { principalId: "p-i14a" });
    // The run terminates on the bound deadline with ZERO inference.
    assert.equal(fake.captured.length, 0, "ZERO provider inference after the deadline is detected");
    assert.match(String(out.text) + " " + String((out as any).stopReason ?? ""), /deadline/i, "run terminates on the bound deadline");
    // The persisted deadline IS the single absolute deadline: the journal
    // value, the bound identity the runtime adopted and the planner
    // predicate are the SAME value (no divergent clocks).
    const st = kernel.journal.state("i14a");
    assert.equal(st?.deadlineAt, past, "deadlineAt is persisted in the journal (folded state)");
    assert.equal(kernel.identity.deadlineAt, past, "the runtime adopted the BOUND deadline (no second clock)");
    assert.equal(kernel.plannerDeadlineExceeded(), true, "persisted deadline elapsed => planner deadline exceeded");
  } finally {
    kernel.close();
    rig.chat.close?.();
    fake.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(rig.dir, { recursive: true, force: true });
  }

  // B002-F01-R (REV-B-002-07) IN-FLIGHT subcase: the mission deadline
  // expires WHILE an inference is IN FLIGHT — the run terminates on the
  // BOUND (journal-persisted) deadline: no further activity beyond the
  // in-flight inference, the terminal reason names the deadline.
  {
    const fake2 = await fakeProvider();
    // The FIRST (and only) inference is delayed: the run's deadline
    // (500ms) expires while the provider holds the request; the delayed
    // tool_call can NEVER be dispatched (the deadline has passed).
    fake2.setResponses([
      { content: "", tool_calls: [{ id: "call_1", name: "exec", args: { command: "echo x" } }], delayMs: 2500 },
    ]);
    const dir2 = tmp();
    const kernel2 = mkKernelRaw(dir2, "i14a-inflight", { deadlineAt: Date.now() + 500 });
    const rig2 = await oiRig(fake2.url, { durableHook: kernel2 });
    try {
      const out = await rig2.chat.chat("main", "hello", { principalId: "p-i14a-inflight" });
      assert.equal(fake2.captured.length, 1, "the in-flight inference reached the provider exactly once");
      // The BOUND deadline expires WHILE the inference is in flight: the
      // loop's bounded operation runs with T_eff = min(T_operation,
      // T_remaining) — the remaining time of the BOUND deadline aborts the
      // wait (the delayed response is NEVER processed) and the run stops.
      assert.match(String((out as any).stopReason ?? "") + " " + String(out.text), /operation_timeout|deadline|elapsed/i, "the run terminates when the BOUND deadline expires in flight");
      assert.ok(!journalLines(dir2).some((l) => l.kind === "dispatch_intent"), "the delayed tool_call was NEVER dispatched");
      assert.equal(kernel2.plannerDeadlineExceeded(), true, "the persisted deadline is elapsed");
    } finally {
      kernel2.close();
      rig2.chat.close?.();
      fake2.close();
      rmSync(dir2, { recursive: true, force: true });
      rmSync(rig2.dir, { recursive: true, force: true });
    }
  }
});

// ============================================================================
// INT-14b: a PRE-COMMIT exists for EVERY REAL cognitive activity, labelled
// with the REAL activity label (not a synthetic placeholder).
// ============================================================================
test("INT-14b: pre-committed budget carries REAL consumed values + failed pre-commit blocks the next activity", async () => {
  const fake = await fakeProvider();
  fake.setResponses([
    { content: "", tool_calls: [{ id: "call_1", name: "exec", args: { command: "echo test" } }] },
    { content: "Tool executed successfully" },
  ]);
  const dir = tmp();
  // B002-F01-R: the invocation runs under its OWN AUTHENTICATED principal
  // (the mission binds it at first open — no divergent caller id).
  const kernel = mkKernelRaw(dir, "i14b");
  const rig = await oiRig(fake.url, { durableHook: kernel });
  try {
    const out = await rig.chat.chat("main", "run echo test", { principalId: "p-i14b" });
    assert.match(String(out.text), /Tool executed successfully/);

    // Label subcase (PRESERVED from REV-B-002-05): EVERY real cognitive
    // activity pre-commits with its REAL activity label.
    const lines = journalLines(dir);
    const commits = lines.filter((l) => l.kind === "budget_committed").map((l) => l.payload);
    const activities = commits.map((c) => c.activity).filter((a): a is string => typeof a === "string");
    assert.ok(activities.includes("chat.run.pre-activity"), "run pre-activity pre-commit recorded");
    assert.ok(
      activities.some((a) => /^chat\.oi\.plan:turn=\d+$/.test(a)),
      "EVERY plan activity pre-commits with its REAL label: " + JSON.stringify(activities),
    );
    assert.ok(activities.length >= 3, "pre-commits exist for the run + EACH plan turn, got " + JSON.stringify(activities));

    // B002-F02 (REV-B-002-06) NUMERIC subcase: the durable counters are
    // tied to the activities the Control Kernel ACTUALLY accounted:
    // stepsConsumed increases with EVERY pre-committed cognitive activity
    // (1 run pre-activity + 2 plan turns => [1, 2, 3]), and the dispatch
    // budget record carries the REAL tool-call consumption (>= 1).
    const labeled = commits.filter((c) => typeof c.activity === "string");
    const stepsSeq = labeled.map((c) => c.budgets.stepsConsumed);
    // B002-F02-R1 (REV-B-002-08): the snapshot floor (1 = prior consumption
    // per the budgets() contract) is applied BEFORE the increment => the
    // sequence is [2, 3, 4] (max(local, durable, snapshot) + 1 per activity).
    assert.deepEqual(stepsSeq, [2, 3, 4], "stepsConsumed tracks the REAL accounted activities (snapshot floor BEFORE the increment): " + JSON.stringify(stepsSeq));
    for (let i = 1; i < stepsSeq.length; i++) {
      assert.ok(stepsSeq[i] > stepsSeq[i - 1], "the counter never stagnates while activities are accounted: " + JSON.stringify(stepsSeq));
    }
    const dispatchCommit = commits.find((c) => typeof c.dispatchKey === "string");
    assert.ok(dispatchCommit, "the elementary dispatch pre-committed its budget");
    assert.ok(dispatchCommit.budgets.toolCallsConsumed >= 1, "REAL tool-call consumption recorded: " + JSON.stringify(dispatchCommit.budgets));
  } finally {
    kernel.close();
    fake.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(rig.dir, { recursive: true, force: true });
  }

  // B002-F02 (REV-B-002-06): a pre-commit failure AFTER the run started
  // PREVENTS the next activity: the plan inference following the failed
  // pre-commit NEVER reaches the provider; the failure is structured
  // (observable), never silent.
  {
    const fake2 = await fakeProvider();
    fake2.setResponses([
      { content: "", tool_calls: [{ id: "call_1", name: "exec", args: { command: "echo test" } }] },
      { content: "MUST NEVER BE ASKED (turn 2)" },
    ]);
    const dir2 = tmp();
    let budgetAppends = 0;
    const kernel2 = mkKernelRaw(dir2, "i14b-fail", {
      failPoint: (op: string) => {
        if (op === "append:before:budget_committed") {
          budgetAppends++;
          // Commit order: 1=run pre-activity, 2=plan turn1, 3=dispatch
          // budget, 4=plan turn2 pre-commit => the FOURTH commit fails: the
          // turn-2 plan activity must NOT start.
          if (budgetAppends >= 4) throw new Error("injected pre-commit failure");
        }
      },
    });
    const events: Array<{ topic: string; data: any }> = [];
    const rig2 = await oiRig(fake2.url, {
      durableHook: kernel2,
      broadcast: (topic: string, data: unknown) => { events.push({ topic, data }); },
    });
    try {
      await assert.rejects(
        () => rig2.chat.chat("main", "run echo test", { principalId: "p-i14b-fail" }),
        "a failed pre-commit terminates the run STRUCTURALLY (no silent continuation)",
      );
      assert.equal(fake2.captured.length, 1, "the activity after the failed pre-commit NEVER ran: " + fake2.captured.length);
      assert.ok(
        events.some((e) => e.topic === "chat.oi.error" && /injected pre-commit failure/.test(String(e.data?.error))),
        "the failure is OBSERVABLE (structured diagnostic): " + JSON.stringify(events.map((e) => e.topic)),
      );
      const lines2 = journalLines(dir2);
      assert.equal(lines2.filter((l) => l.kind === "budget_committed").length, 3, "the failed pre-commit never became durable");
      assert.equal(lines2.filter((l) => l.kind === "dispatch_intent").length, 1, "no dispatch beyond the first one");
    } finally {
      kernel2.close();
      fake2.close();
      rmSync(dir2, { recursive: true, force: true });
      rmSync(rig2.dir, { recursive: true, force: true });
    }
  }

  // B002-F02-R (REV-B-002-07) subcase: the durable sync happens BEFORE the
  // increment — after a REBUILD the FIRST increment carries the durable
  // consumed value (the increment is NEVER swallowed by the floor).
  {
    const dirR = tmp();
    const DR = Date.now() + 3_600_000;
    try {
      const k1 = mkKernelRaw(dirR, "i14b-rebuild", { deadlineAt: DR });
      k1.openMission({ principalId: "p-i14b-r" });
      for (let i = 0; i < 10; i++) k1.commitPreActivityBudget("warmup:" + i);
      const c1 = k1.commitElementary({ step: 1, elemIndex: 1, toolName: "exec", args: { c: "x" }, effectClass: "idempotent" });
      assert.equal(c1.ok, true);
      const key1 = journalLines(dirR).find((l) => l.kind === "dispatch_intent")!.payload.dispatchKey;
      k1.settleTransport({ dispatchKey: key1, outcome: "ok" });
      k1.close(); // journal resource released; the mission is NOT terminal
      // REBUILD: a fresh kernel re-attaches with the SAME identity.
      const k2 = mkKernelRaw(dirR, "i14b-rebuild", { deadlineAt: DR });
      k2.openMission({ principalId: "p-i14b-r" });
      k2.commitPreActivityBudget("after-rebuild");
      const commits = journalLines(dirR).filter((l) => l.kind === "budget_committed").map((l) => l.payload);
      const lastStep = commits[commits.length - 1];
      assert.equal(lastStep.budgets.stepsConsumed, 12, "the FIRST increment after the rebuild carries the durable value (11 warmup records with the snapshot floor) + 1: " + JSON.stringify(lastStep.budgets));
      const c2 = k2.commitElementary({ step: 2, elemIndex: 2, toolName: "exec", args: { c: "y" }, effectClass: "idempotent" });
      assert.equal(c2.ok, true, "the rebuild does not leave the mission blocked");
      const lastTool = journalLines(dirR).filter((l) => l.kind === "budget_committed").map((l) => l.payload).at(-1);
      assert.equal(lastTool.budgets.toolCallsConsumed, 3, "the tool-call counter continues from the durable value (sync BEFORE the increment)");
      k2.close();
    } finally { rmSync(dirR, { recursive: true, force: true }); }
  }

  // B002-F02-R1 (REV-B-002-08) subcase: an EXTERNAL SNAPSHOT HIGHER than the
  // durable state floors the accounting BEFORE the increment (the snapshot
  // represents the consumption BEFORE the new activity — it never includes
  // the imminent activity; no double counting).
  {
    const dirS = tmp();
    const DS = Date.now() + 3_600_000;
    try {
      const k = mkKernelRaw(dirS, "i14b-snap", {
        deadlineAt: DS,
        budgets: () => ({ stepsConsumed: 15, toolCallsConsumed: 5, elapsedBudgetMs: 0, stagnationEpisodes: 0 }),
      });
      k.openMission({ principalId: "p-i14b-snap" });
      k.commitPreActivityBudget("after-snapshot");
      const last = journalLines(dirS).filter((l) => l.kind === "budget_committed").map((l) => l.payload).at(-1);
      assert.equal(last.budgets.stepsConsumed, 16, "the snapshot floor (15) is applied BEFORE the increment => 16, never absorbed by the later Math.max: " + JSON.stringify(last.budgets));
      const c = k.commitElementary({ step: 1, elemIndex: 1, toolName: "exec", args: { c: "x" }, effectClass: "idempotent" });
      assert.equal(c.ok, true);
      const lastT = journalLines(dirS).filter((l) => l.kind === "budget_committed").map((l) => l.payload).at(-1);
      assert.equal(lastT.budgets.toolCallsConsumed, 6, "the tool-call accounting floors at the external snapshot BEFORE the increment => 6");
      k.close();
    } finally { rmSync(dirS, { recursive: true, force: true }); }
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
    // B002-F01-R: principal alignment (direct necessity — the invocation
    // binds its OWN authenticated principal at first open).
    const kernel = mkKernelRaw(dirA, "i14c");
    const rig = await oiRig(fake.url, {
      durableHook: kernel,
      callDevice: async () => { throw new Error("ECONNRESET device offline"); },
    });
    try {
      try { await rig.chat.chat("main", "run echo test", { principalId: "p-i14c" }); } catch { /* terminal close may be refused over the uncertain effect — journal is the evidence */ }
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
// INT-18: authority revoked AFTER the CURRENT intent is persisted and BEFORE
// its transport invocation — zero transport invocations, structured refusal,
// coherent durable state (REV-B-002-06 F03). The two-dispatch revocation
// scenario is already covered by INT-04R; THIS test isolates the window
// between the durable intent and the transport of the SAME dispatch.
// ============================================================================
test("INT-18: revocation between durable intent and transport => zero transport invocations", async () => {
  const dir = tmp();
  let allow = true;
  let revokeAfterIntent = false;
  const realKernel = new DurableKernel(baseKernelOpts(dir, "i18", { authorityFor: () => allow }) as any);
  realKernel.openMission();
  // The hook wrapper is a TEST SEAM for the revocation WINDOW: the authority
  // is revoked EXACTLY between the persisted intent (commitElementary) and
  // the transport invocation. The kernel/journal/adapter under test are REAL.
  const hook: DurableBoundaryHook = {
    commitElementary: (input) => {
      const r = realKernel.commitElementary(input);
      // Revocation INSIDE the window: intent persisted -> authority revoked
      // -> the adapter's re-check MUST catch it BEFORE the transport.
      if (revokeAfterIntent && r.ok) allow = false;
      return r;
    },
    settleTransport: (i) => realKernel.settleTransport(i),
    recheckAuthority: (i) => realKernel.recheckAuthority(i),
    refuseElementary: (i) => realKernel.refuseElementary(i),
    openMission: () => realKernel.openMission(),
    closeMission: (reason) => realKernel.closeMission(reason),
    checkpointCognitive: (i) => realKernel.checkpointCognitive(i),
    commitPreActivityBudget: (a) => realKernel.commitPreActivityBudget(a),
    plannerDeadlineExceeded: () => realKernel.plannerDeadlineExceeded(),
    noteFailureEpisode: () => realKernel.noteFailureEpisode(),
  };
  let transportCalls = 0;
  const adapter = new ExecutionAdapter(stubOpts({
    durableHook: hook,
    callDevice: async () => { transportCalls++; return { ok: true }; },
  }));
  try {
    // The FIRST dispatch is a REAL adapter dispatch while the authority is
    // alive: durable intent -> recheck -> transport -> settlement.
    await adapter.execute("exec", { command: "ls", cwd: "." }, "tc18a");
    assert.equal(transportCalls, 1, "the pre-revocation dispatch reached the transport exactly once");

    // Revoke AFTER the CURRENT dispatch's intent is persisted and BEFORE
    // its transport invocation.
    revokeAfterIntent = true;
    await assert.rejects(
      () => adapter.execute("exec", { command: "ls", cwd: "." }, "tc18b"),
      (e: any) => {
        assert.ok(e instanceof TransportError, "structured refusal propagates");
        assert.equal(e.status, "not_dispatched", "the dispatch NEVER reached the transport");
        assert.equal(e.effectState, "not_applied", "the refusal never claims an effect");
        assert.match(e.cause, /authority_revoked/, "the refusal carries the durable cause");
        return true;
      },
      "revocation between intent and transport refuses the dispatch",
    );
    assert.equal(transportCalls, 1, "ZERO transport invocations after the revocation");

    // Durable state: the CURRENT intent IS persisted (write-ahead BEFORE the
    // revocation), and the revocation is durably recorded as a structured
    // refusal — the effect is provably NOT applied (the transport was never
    // invoked): nothing simulated as applied, nothing concealed as uncertain.
    const lines = journalLines(dir);
    const intents = lines.filter((l) => l.kind === "dispatch_intent");
    assert.equal(intents.length, 2, "BOTH intents are durable (the refused one was persisted BEFORE the revocation)");
    const refusedKey = intents[1].payload.dispatchKey;
    const settled = lines.find((l) => l.kind === "dispatch_settled" && l.payload.dispatchKey === refusedKey);
    assert.ok(settled, "the refusal is durably recorded");
    assert.equal(settled.payload.transportOutcome, "error");
    assert.match(String(settled.payload.cause), /authority_revoked/);
    assert.equal(settled.payload.effectMayBeApplied, false, "the effect is provably NOT applied (no concealment, no simulation)");
    const eff = lines.find((l) => l.kind === "effect_settled" && l.payload.dispatchKey === refusedKey);
    assert.ok(eff, "the provable not_applied is settled with trusted evidence");
    assert.equal(eff.payload.effectState, "not_applied");
    assert.match(String(eff.payload.verifiedBy), /pre-transport/);
    // The refused dispatch leaves NO uncertain effect behind: the durable
    // state stays coherent (the shared core predicate agrees).
    const st = realKernel.journal.state("i18")!;
    assert.equal(dispatchIsUncertain(st.dispatches.get(refusedKey)!), false, "the refusal leaves no uncertain effect");
  } finally {
    realKernel.close();
    rmSync(dir, { recursive: true, force: true });
  }

  // B002-F03-R (REV-B-002-07) OPERATIONAL subcase: the LIVE operational
  // authority (the EXISTING ExecutionContext authorize()) is re-checked
  // INSIDE the durable boundary — AFTER the write-ahead intent and BEFORE
  // the transport. A denial in this window refuses the dispatch: zero
  // transport invocations, the provable not_applied durably settled.
  {
    const dir2 = tmp();
    const kernel2 = new DurableKernel(baseKernelOpts(dir2, "i18-op") as any);
    kernel2.openMission();
    let transportCalls = 0;
    // The fake operational authority denies as soon as the journal carries
    // a persisted intent: the PRE-dispatch authorize passes (no intent yet),
    // the POST-intent re-check denies (the intent of THIS dispatch exists).
    const fakeCtx: any = {
      invocationId: "inv-int18-op",
      isCancelled: () => false,
      isDeadlinePassed: () => false,
      withInvocationId: (_id: string) => fakeCtx,
      authorize: () => journalLines(dir2).some((l) => l.kind === "dispatch_intent")
        ? { authorized: false, reason: "authority revoked after the write-ahead intent" }
        : { authorized: true },
    };
    const adapter2 = new ExecutionAdapter(stubOpts({
      durableHook: kernel2,
      callDevice: async () => { transportCalls++; return { ok: true }; },
    }));
    try {
      await assert.rejects(
        () => adapter2.execute("exec", { command: "ls", cwd: "." }, "tc18op", fakeCtx),
        (e: any) => {
          assert.ok(e instanceof TransportError, "structured refusal propagates");
          assert.equal(e.status, "not_dispatched", "the dispatch NEVER reached the transport");
          assert.equal(e.effectState, "not_applied", "the refusal never claims an effect");
          assert.match(e.cause, /operational_authority_revoked/, "the refusal carries the operational cause");
          return true;
        },
        "the post-intent operational re-check refuses the dispatch",
      );
      assert.equal(transportCalls, 0, "ZERO transport invocations after the revocation");
      const lines2 = journalLines(dir2);
      const intents2 = lines2.filter((l) => l.kind === "dispatch_intent");
      assert.equal(intents2.length, 1, "the write-ahead intent IS durable (committed BEFORE the re-check)");
      const settled2 = lines2.find((l) => l.kind === "dispatch_settled");
      assert.ok(settled2, "the refusal is durably recorded");
      assert.equal(settled2.payload.transportOutcome, "error");
      assert.match(String(settled2.payload.cause), /operational_authority_revoked/);
      assert.equal(settled2.payload.effectMayBeApplied, false, "the effect is provably NOT applied");
      const eff2 = lines2.find((l) => l.kind === "effect_settled");
      assert.ok(eff2, "the provable not_applied is settled with trusted evidence");
      assert.equal(eff2.payload.effectState, "not_applied");
      const st2 = kernel2.journal.state("i18-op")!;
      assert.equal(dispatchIsUncertain(st2.dispatches.get(intents2[0].payload.dispatchKey)!), false, "the refusal leaves no uncertain effect");
    } finally {
      kernel2.close();
      rmSync(dir2, { recursive: true, force: true });
    }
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
  // B002-F01-R: principal alignment (direct necessity — the invocation
  // binds its OWN authenticated principal at first open).
  const kernel = mkKernelRaw(dir, "i19");
  const rig = await oiRig(fake.url, { durableHook: kernel });
  try {
    const out = await rig.chat.chat("main", "run echo hi", { principalId: "p-i19" });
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
      // B002-F01-R2 (REV-B-002-09): the checkpoint goalRef carries the REAL
      // bound session (the invocation's actual session claimed at first
      // open), NOT the construction session.
      assert.equal(c.payload.goalRef.sessionId, "main", "checkpoint goalRef is the REAL BOUND session");
      assert.ok(Array.isArray(c.payload.remainingWork.pendingIntents), "remainingWork is kernel-derived");
    }

    // B002-F04 (REV-B-002-06) subcase: the observation refs are RECOVERABLE
    // — the referenced CONTENT is durable WITH the ref and the integrity
    // hash RECOMPUTES from the stored content (hash == content). After a
    // journal REOPEN the checkpoint is usable: refs resolve, hashes verify.
    kernel.close();
    {
      const j2 = new MissionJournal(dir, { authorityFor: () => true });
      j2.open();
      const st = j2.state("i19")!;
      const obs = st.lastCheckpoint?.observations ?? [];
      assert.ok(obs.length >= 1, "observation refs survive the journal reopen");
      for (const o of obs) {
        assert.equal(typeof o.content, "string", "the referenced observation CONTENT is durable (recoverable ref)");
        assert.equal(stableHash(o.content!), o.contentHash, "the integrity hash recomputes from the durable content");
        assert.match(String(o.ref), /^loop:observation:/, "observation ref is loop-derived");
      }
      // A LATER checkpoint WITHOUT observations never REPLACES the durable
      // refs: the last durable view keeps carrying them (union by ref).
      j2.openMission({ missionId: "i19-refs", sessionId: "s-i19", principalId: "p-i19", runId: "run-i19", deadlineAt: st.deadlineAt!, contextHash: "ctx-i19" });
      j2.checkpoint({
        missionId: "i19-refs",
        goalRef: { sessionId: "s-i19", turnCount: 1 },
        progress: { turnsCompleted: 1, lastObservedAt: Date.now() },
        budgets: { stepsConsumed: 1, toolCallsConsumed: 1, elapsedBudgetMs: 1, stagnationEpisodes: 0 },
        remainingWork: { pendingIntents: [] },
        deadlineAt: st.deadlineAt!,
        observations: [{ ref: "loop:observation:OBSERVE:1", contentHash: stableHash("obs-one"), content: "obs-one" }],
      });
      j2.checkpoint({
        missionId: "i19-refs",
        goalRef: { sessionId: "s-i19", turnCount: 2 },
        progress: { turnsCompleted: 2, lastObservedAt: Date.now() },
        budgets: { stepsConsumed: 2, toolCallsConsumed: 1, elapsedBudgetMs: 2, stagnationEpisodes: 0 },
        remainingWork: { pendingIntents: [] },
        deadlineAt: st.deadlineAt!,
        // NO observations in this later checkpoint.
      });
      const st2 = j2.state("i19-refs")!;
      const obs2 = st2.lastCheckpoint?.observations ?? [];
      assert.equal(obs2.length, 1, "a checkpoint WITHOUT observations never loses the refs: " + JSON.stringify(obs2.map((o) => o.ref)));
      assert.equal(obs2[0].ref, "loop:observation:OBSERVE:1");
      assert.equal(obs2[0].content, "obs-one", "the surviving ref still carries recoverable content");
      assert.equal(stableHash(obs2[0].content!), obs2[0].contentHash);
      j2.close();
    }

    // B002-F04 (REV-B-002-06) subcase: a checkpoint persistence failure is
    // NEVER silent — the run terminates STRUCTURALLY and the failure is
    // OBSERVABLE (broadcast diagnostic + structured rejection).
    {
      const fake2 = await fakeProvider();
      fake2.setResponses([
        { content: "", tool_calls: [{ id: "call_1", name: "exec", args: { command: "echo hi" } }] },
        { content: "FINAL ANSWER AFTER FAILED CHECKPOINT (must never run)" },
      ]);
      const dir2 = tmp();
      const kernel2 = mkKernelRaw(dir2, "i19-fail", {
        failPoint: (op: string) => { if (op === "append:before:checkpoint") throw new Error("injected checkpoint failure"); },
      });
      const events: Array<{ topic: string; data: any }> = [];
      const rig2 = await oiRig(fake2.url, {
        durableHook: kernel2,
        broadcast: (topic: string, data: unknown) => { events.push({ topic, data }); },
      });
      try {
        await assert.rejects(
          () => rig2.chat.chat("main", "run echo hi", { principalId: "p-i19-fail" }),
          "a lost durable progress record terminates the run (fail-closed, never silent)",
        );
        assert.ok(
          events.some((e) => e.topic === "oi.checkpoint_failed" && /injected checkpoint failure/.test(String(e.data?.error))),
          "the checkpoint failure is OBSERVABLE (broadcast diagnostic): " + JSON.stringify(events.map((e) => e.topic)),
        );
        assert.equal(fake2.captured.length, 1, "the run stopped at the failed checkpoint — no further activity: " + fake2.captured.length);
      } finally {
        kernel2.close();
        fake2.close();
        rmSync(dir2, { recursive: true, force: true });
        rmSync(rig2.dir, { recursive: true, force: true });
      }
    }

    // B002-F04-R (REV-B-002-07) subcases: REFERENCE INTEGRITY is enforced
    // by the journal ITSELF — a checkpoint whose contentHash does NOT
    // recompute from the stored content is refused by the WRITER before
    // the append (the journal is unchanged), and a SMUGGLED journal with
    // the same ref carrying two different contents poisons the fold
    // (JOURNAL_INCONSISTENT — fail closed).
    {
      const dirI = tmp();
      try {
        const kI = mkKernel(dirI, "i19-int");
        try {
          const before = journalLines(dirI).length;
          assert.throws(
            () => kI.checkpointCognitive({
              turnCount: 1,
              turnsCompleted: 1,
              observations: [{ ref: "loop:observation:OBSERVE:1", contentHash: "fnv1a:deadbeef:len0", content: "actual stored content" }],
            }),
            /contentHash/,
            "a mismatched integrity hash is refused pre-append",
          );
          assert.equal(journalLines(dirI).length, before, "the journal is UNCHANGED (nothing was written)");
          assert.ok(!journalLines(dirI).some((l) => l.kind === "checkpoint"), "no checkpoint line exists");
        } finally { kI.close(); }
      } finally { rmSync(dirI, { recursive: true, force: true }); }
    }
    {
      // The SMUGGLED journal: two checkpoints, the SAME ref, different
      // self-consistent contents. Each record passes the schema alone;
      // the FOLD refuses the incompatible duplicate ref (fail closed).
      const dirS = tmp();
      try {
        const now = Date.now();
        const obs1 = { ref: "loop:observation:OBSERVE:1", contentHash: stableHash("content-one"), content: "content-one" };
        const obs2 = { ref: "loop:observation:OBSERVE:1", contentHash: stableHash("content-two"), content: "content-two" };
        const cpBase = (turns: number, steps: number, observations: unknown[]) => ({
          version: 1,
          goalRef: { sessionId: "s", turnCount: turns },
          progress: { turnsCompleted: turns, lastObservedAt: now },
          budgets: { stepsConsumed: steps, toolCallsConsumed: 0, elapsedBudgetMs: steps, stagnationEpisodes: 0 },
          remainingWork: { pendingIntents: [] },
          deadlineAt: now + 3_600_000,
          observations,
        });
        const rows = [
          { v: 1, seq: 0, ts: now, missionId: "i19-smuggle", kind: "opened", payload: { sessionId: "s", principalId: "p", runId: "r", deadlineAt: now + 3_600_000, contextHash: "c" } },
          { v: 1, seq: 1, ts: now, missionId: "i19-smuggle", kind: "checkpoint", payload: cpBase(1, 1, [obs1]) },
          { v: 1, seq: 2, ts: now, missionId: "i19-smuggle", kind: "checkpoint", payload: cpBase(2, 2, [obs2]) },
        ];
        mkdirSync(join(dirS, "missions"), { recursive: true });
        writeFileSync(join(dirS, "missions", "journal.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
        const jS = new MissionJournal(dirS, { authorityFor: () => true });
        jS.open();
        const stS = jS.state("i19-smuggle");
        assert.ok(stS, "the mission was folded");
        assert.equal(stS.status, "JOURNAL_INCONSISTENT", "the smuggled duplicate ref poisons the fold (fail closed)");
        jS.close();
      } finally { rmSync(dirS, { recursive: true, force: true }); }
    }

    // B002-F04-R1 (REV-B-002-08) subcases: INTRA-CHECKPOINT reference
    // integrity — ONE checkpoint carrying the SAME ref twice with different
    // self-consistent contents is refused by the WRITER pre-append, and a
    // smuggled single-record journal is refused by the STRICT OPEN (the
    // union+validation rule applies WITHIN a single record too).
    {
      const dirD = tmp();
      try {
        const kD = mkKernel(dirD, "i19-intra");
        try {
          const before = journalLines(dirD).length;
          assert.throws(
            () => kD.checkpointCognitive({
              turnCount: 1,
              turnsCompleted: 1,
              observations: [
                { ref: "obs-1", contentHash: stableHash("A"), content: "A" },
                { ref: "obs-1", contentHash: stableHash("B"), content: "B" },
              ],
            }),
            /twice|reference integrity/i,
            "the intra-record incompatible duplicate ref is refused pre-append",
          );
          // B002-F04-R1 (REV-B-002-09): the GPT counterexample — the SAME
          // hash with content present on ONE side only is INCOMPATIBLE
          // (content AND hash are compared; no hash collision needed).
          assert.throws(
            () => kD.checkpointCognitive({
              turnCount: 2,
              turnsCompleted: 2,
              observations: [
                { ref: "obs-1", contentHash: stableHash("A") },
                { ref: "obs-1", contentHash: stableHash("A"), content: "A" },
              ],
            }),
            /twice|reference integrity/i,
            "same-hash / content-present-only duplicate is refused (content AND hash compared)",
          );
          assert.equal(journalLines(dirD).length, before, "the journal is UNCHANGED (nothing was written)");
          assert.ok(!journalLines(dirD).some((l) => l.kind === "checkpoint"), "no checkpoint line exists");
        } finally { kD.close(); }
      } finally { rmSync(dirD, { recursive: true, force: true }); }
    }
    {
      const dirX = tmp();
      try {
        const now = Date.now();
        const rows = [
          { v: 1, seq: 0, ts: now, missionId: "i19-intra-smuggle", kind: "opened", payload: { sessionId: "s", principalId: "p", runId: "r", deadlineAt: now + 3_600_000, contextHash: "c" } },
          { v: 1, seq: 1, ts: now, missionId: "i19-intra-smuggle", kind: "checkpoint", payload: {
            version: 1,
            goalRef: { sessionId: "s", turnCount: 1 },
            progress: { turnsCompleted: 1, lastObservedAt: now },
            budgets: { stepsConsumed: 1, toolCallsConsumed: 0, elapsedBudgetMs: 1, stagnationEpisodes: 0 },
            remainingWork: { pendingIntents: [] },
            deadlineAt: now + 3_600_000,
            observations: [
              { ref: "obs-1", contentHash: stableHash("A"), content: "A" },
              { ref: "obs-1", contentHash: stableHash("B"), content: "B" },
            ],
          } },
        ];
        mkdirSync(join(dirX, "missions"), { recursive: true });
        writeFileSync(join(dirX, "missions", "journal.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
        const jX = new MissionJournal(dirX, { authorityFor: () => true });
        assert.throws(
          () => jX.open(),
          /corrupt record|twice|reference integrity/i,
          "the strict open refuses the intra-record ambiguous ref (fail closed — the fold never accepts it)",
        );
      } finally { rmSync(dirX, { recursive: true, force: true }); }
    }
  } finally {
    kernel.close();
    fake.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(rig.dir, { recursive: true, force: true });
  }
});

// ============================================================================
// INT-20 (REV-B-002-07 redesign): TWO CONCURRENT invocations of the SAME
// runtime — each invocation carries its OWN durable hook (per-invocation
// binding). Isolated identity, isolated budget, isolated fold; the hook is
// isolated PER INVOCATION. An impostor invocation is refused WITHOUT
// touching the other invocation's mission.
// ============================================================================
test("INT-20: two concurrent invocations of the SAME runtime — isolated identity, budget and hook", async () => {
  const fake = await fakeProvider();
  const dirKA = tmp();
  const dirKB = tmp();
  // ONE runtime, TWO sessions, TWO per-invocation durable hooks.
  const dir = tmp();
  const sessions = new SessionsStore(dir);
  sessions.create("run A", "sA");
  sessions.create("run B", "sB");
  const memory = new MemoryStore(dir);
  const grants = new GrantsStore(dir);
  grants.grant("local", "exec");
  const seenPrincipals: string[] = [];
  const rt = new ChatRuntime({
    settings: mkSettings(fake.url),
    sessions,
    memory,
    grants,
    callDevice: async () => ({}),
    contextMode: "oi",
    accountingAdapter: testAccounting,
    host: () => ({ platform: "linux", arch: "x64", hostname: "test-host" }),
    localOpsForPrincipal: (p: string) => { seenPrincipals.push(p); return ["exec"]; },
  } as any);
  // The kernels are NOT pre-opened — each REAL invocation binds its OWN
  // authenticated principal AT FIRST OPEN through ITS OWN hook.
  const kernelA = mkKernelRaw(dirKA, "conc-a");
  const kernelB = mkKernelRaw(dirKB, "conc-b");
  // B002-F01-R2 (REV-B-002-08): EACH concurrent invocation performs ONE
  // REAL dispatch through the SHARED adapter — routed by the invocation's
  // OWN user message so the two runs never cross-consume responses.
  fake.setMatchedResponses({
    "hello A": [
      { content: "", tool_calls: [{ id: "call_a1", name: "exec", args: { command: "echo dispatch-A" } }] },
      { content: "FINAL ANSWER A" },
    ],
    "hello B": [
      { content: "", tool_calls: [{ id: "call_b1", name: "exec", args: { command: "echo dispatch-B" } }] },
      { content: "FINAL ANSWER B" },
    ],
  });
  try {
    const [outA, outB] = await Promise.all([
      rt.chat("sA", "hello A", { principalId: "p-conc-a", durableHook: kernelA }),
      rt.chat("sB", "hello B", { principalId: "p-conc-b", durableHook: kernelB }),
    ]);
    assert.match(String(outA.text), /FINAL ANSWER A/, "run A completed");
    assert.match(String(outB.text), /FINAL ANSWER B/, "run B completed");
    assert.ok(fake.captured.length >= 2, "both invocations reached the provider independently");
    const linesA = journalLines(dirKA);
    const linesB = journalLines(dirKB);
    assert.ok(linesA.length > 0 && linesB.length > 0, "both journals carry durable records");
    // Journal purity: no cross-mission line exists in either journal.
    assert.ok(linesA.every((l) => l.missionId === "conc-a"), "journal A contains ONLY mission conc-a");
    assert.ok(linesB.every((l) => l.missionId === "conc-b"), "journal B contains ONLY mission conc-b");
    // Identity: each invocation bound ITS OWN authenticated principal.
    const openA = linesA.find((l) => l.kind === "opened")!.payload;
    const openB = linesB.find((l) => l.kind === "opened")!.payload;
    assert.equal(openA.principalId, "p-conc-a", "run A's mission carries invocation A's authenticated principal");
    assert.equal(openB.principalId, "p-conc-b", "run B's mission carries invocation B's authenticated principal");
    assert.notEqual(openA.runId, openB.runId);
    // B002-F01-R2: the binding carries the REAL runtime session — each
    // mission records under the session it ACTUALLY executes in.
    assert.equal(openA.sessionId, "sA", "run A's mission is bound to the REAL runtime session sA");
    assert.equal(openB.sessionId, "sB", "run B's mission is bound to the REAL runtime session sB");
    assert.notEqual(openA.contextHash, openB.contextHash);
    // B002-F01-R2: EACH invocation performed at least ONE REAL dispatch
    // through the SHARED adapter — and it landed in ITS OWN journal.
    const intentsA = linesA.filter((l) => l.kind === "dispatch_intent");
    const intentsB = linesB.filter((l) => l.kind === "dispatch_intent");
    assert.ok(intentsA.length >= 1, "run A dispatched at least once through the shared adapter");
    assert.ok(intentsB.length >= 1, "run B dispatched at least once through the shared adapter");
    assert.ok(intentsA.every((l) => l.payload.toolName === "exec"), "every intent of journal A is the exec dispatch of run A");
    assert.ok(intentsB.every((l) => l.payload.toolName === "exec"), "every intent of journal B is the exec dispatch of run B");
    // B002-F01-R2 (REV-B-002-09): the two dispatches are DISTINGUISHABLE
    // (distinct args hashes) and each journal's CHECKPOINTS carry the REAL
    // bound session of their OWN invocation (not the construction session).
    assert.notEqual(intentsA[0].payload.argsHash, intentsB[0].payload.argsHash, "dispatch-A and dispatch-B carry distinct args hashes");
    const cpsA = linesA.filter((l) => l.kind === "checkpoint");
    const cpsB = linesB.filter((l) => l.kind === "checkpoint");
    assert.ok(cpsA.length >= 1, "run A checkpointed at a turn boundary");
    assert.ok(cpsB.length >= 1, "run B checkpointed at a turn boundary");
    assert.ok(cpsA.every((l) => l.payload.goalRef.sessionId === "sA"), "journal A checkpoints carry the REAL session sA: " + JSON.stringify(cpsA.map((l) => l.payload.goalRef)));
    assert.ok(cpsB.every((l) => l.payload.goalRef.sessionId === "sB"), "journal B checkpoints carry the REAL session sB: " + JSON.stringify(cpsB.map((l) => l.payload.goalRef)));
    // The dispatch gate consulted EACH invocation's OWN principal.
    assert.ok(seenPrincipals.length > 0, "the dispatch gate was consulted");
    assert.ok(seenPrincipals.includes("p-conc-a") && seenPrincipals.includes("p-conc-b"), "both authenticated principals reached their OWN gate: " + JSON.stringify(seenPrincipals));
    // Budget isolation: each mission pre-committed its OWN cognitive budget.
    assert.ok(linesA.some((l) => l.kind === "budget_committed"), "run A budget committed in journal A");
    assert.ok(linesB.some((l) => l.kind === "budget_committed"), "run B budget committed in journal B");
    // Fold isolation: each kernel's OWN folded state recovers exactly its
    // own mission — and NEVER the other one (no cross-mission state).
    assert.ok(kernelA.journal.state("conc-a"), "mission conc-a recovered from journal A");
    assert.ok(kernelB.journal.state("conc-b"), "mission conc-b recovered from journal B");
    assert.equal(kernelA.journal.state("conc-b"), undefined, "journal A never knows mission conc-b");
    assert.equal(kernelB.journal.state("conc-a"), undefined, "journal B never knows mission conc-a");
    assert.equal(kernelA.journal.state("conc-a")!.principalId, "p-conc-a", "folded identity A is the bound one");
    assert.equal(kernelB.journal.state("conc-b")!.principalId, "p-conc-b", "folded identity B is the bound one");
    // The bound identities are COMPLETE (mission id included) and distinct.
    assert.equal(kernelA.identity.missionId, "conc-a");
    assert.equal(kernelB.identity.missionId, "conc-b");
    // HOOK isolation: an impostor invocation is refused and NEVER touches
    // the other invocation's mission.
    const beforeB = journalLines(dirKB).length;
    await assert.rejects(
      () => rt.chat("sA", "impostor", { principalId: "p-impostor", durableHook: kernelA }),
      (err: any) => /B002-R01/.test(String(err?.message)) && /principalId/.test(String(err?.message)),
      "the impostor invocation is refused at binding",
    );
    assert.equal(journalLines(dirKB).length, beforeB, "mission B is untouched by the impostor invocation");
    assert.ok(!seenPrincipals.includes("p-impostor"), "the impostor principal NEVER reaches the dispatch gate");
  } finally {
    kernelA.close();
    kernelB.close();
    fake.close();
    rmSync(dirKA, { recursive: true, force: true });
    rmSync(dirKB, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});
