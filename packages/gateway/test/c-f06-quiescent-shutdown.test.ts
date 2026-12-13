// ============================================================================
// c-f06-quiescent-shutdown.test.ts — C-F06 (GPT REV-C-001-07, P0:
// P0_QUIESCENT_SHUTDOWN). Verbatim requirement: "shutdown durante una
// valutazione o missione in corso, seguito dall'apertura dello stesso
// dataDir da parte di un nuovo runtime. Il runtime precedente non deve
// più poter scrivere dopo la cessione dell'ownership." The required
// lifecycle (verbatim): STOPPING (blocco nuove admission) -> drenaggio o
// cancellazione controllata delle attività -> persistenza dell'eventuale
// lavoro irrisolto -> rilascio writer lock -> STOPPED.
//
//   1. The DRAIN path: a fire in flight -> stopQuiescent blocks the new
//      admissions, DRAINS the in-flight operation (its bookend writes
//      during STOPPING), persists the unresolved inventory, releases the
//      writer lock, STOPPED; the OLD runtime is refused (no writes);
//      the NEW runtime over the SAME dataDir fires successfully.
//   2. The CONTROLLED CANCEL path: the bounded drain EXPIRES with the
//      mission in flight -> the late-settling bookend write is SKIPPED
//      (the wake stays UNFINISHED in the durable ledger) -> the NEW
//      runtime RECOVERS it (the reconstruction records the derived
//      outcome; the wake completes) -> the OLD runtime stays refused.
//   3. Idempotence: stopQuiescent twice => ONE stopped audit; the
//      synchronous close() stays a no-op afterwards (PRESERVED).
//
// Node --experimental-strip-types: NO enums / NO namespaces / NO parameter
// properties. The rig discipline is the c-w05r/c-w06r one (the provider +
// the chat seam's gate are the ONLY fakes; the units under test are NEVER
// mocked).
// ============================================================================

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { GrantsStore } from "@o-harness/core";
import { PresenceGateway } from "../src/presence-gateway.ts";
import { requireFullDurableHook } from "../src/core/durable-kernel.ts";
import type { DurableBoundaryHook } from "../src/core/durable-kernel.ts";
import type { EvaluationProvider, EvaluationProviderInput, EvaluationProviderOutput } from "../src/presence-control-plane.ts";
import { tmpDir } from "./int-c-controlled-transport.ts";

/** The fixed clock: deterministic occurrence/wake/mission identities. */
const T0 = 1_700_000_000_000;

/** R-5: the mission's OWN ABSOLUTE deadline must be in the REAL future. */
function realFutureDeadline(): number {
  return Math.max(3_600_000, Date.now() - T0 + 3_600_000);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Scripted tool-less evaluator at the PROVIDER boundary (the ONLY model
 *  fake — INT-C discipline). */
function actProvider(task: string, objectiveId: string, effectsRef: string): EvaluationProvider & { calls: number } {
  const provider = {
    calls: 0,
    async evaluate(input: EvaluationProviderInput): Promise<EvaluationProviderOutput> {
      provider.calls += 1;
      return {
        schemaVersion: "evaluation-result-v1",
        kind: "ACT_PROPOSAL",
        reason: "the scheduled condition warrants the mission (C-F06 script)",
        wakeId: input.wakeId,
        proposedMission: { task, objectiveId, effort: "low", proposedEffects: [effectsRef] },
        evaluatedAt: T0,
      };
    },
  };
  return provider;
}

type AuditRec = { event: string; meta: Record<string, unknown> };

interface GateSeam {
  chat: (sessionId: string, message: string, hookOpts?: { principalId?: string; durableHook?: DurableBoundaryHook }) => Promise<{ text: string }>;
  release: () => void;
  calls: Array<{ sessionId: string; message: string }>;
}

/** The GATED chat seam: the mission lifecycle runs (journalOps), then the
 *  chat WAITS on the test-controlled gate (the in-flight window) — the
 *  test decides WHEN the mission settles (drain vs controlled cancel). */
function gateSeam(opts: { journalOps: boolean; closeReason: string }): GateSeam {
  const calls: Array<{ sessionId: string; message: string }> = [];
  let releaseFn: (() => void) | undefined;
  const gate = new Promise<void>((r) => { releaseFn = r; });
  const chat = async (sessionId: string, message: string, hookOpts?: { principalId?: string; durableHook?: DurableBoundaryHook }): Promise<{ text: string }> => {
    const hook = hookOpts?.durableHook;
    if (hook) {
      try { requireFullDurableHook(hook); } catch { /* the shape probe is not the unit under test */ }
    }
    calls.push({ sessionId: String(sessionId), message: String(message) });
    if (opts.journalOps) {
      if (!hook) throw new Error("C-F06 witness: the governed chat arrived WITHOUT the per-invocation durable hook (B3-1 violated)");
      hook.openMission({ principalId: hookOpts?.principalId, sessionId });
      hook.commitPreActivityBudget("governed mission: apply the mutating effect");
      hook.closeMission(opts.closeReason);
    }
    await gate;
    return { text: "valve opened" };
  };
  return { chat, release: () => { if (releaseFn) releaseFn(); }, calls };
}

/** The IMMEDIATE chat seam (the NEW runtime's fires settle at once). */
function immediateSeam(): GateSeam {
  const calls: Array<{ sessionId: string; message: string }> = [];
  return {
    calls,
    release: () => undefined,
    chat: async (sessionId: string, message: string, hookOpts?: { principalId?: string; durableHook?: DurableBoundaryHook }): Promise<{ text: string }> => {
      const hook = hookOpts?.durableHook;
      if (hook) { try { requireFullDurableHook(hook); } catch { /* probe only */ } }
      calls.push({ sessionId: String(sessionId), message: String(message) });
      if (hook) {
        hook.openMission({ principalId: hookOpts?.principalId, sessionId });
        hook.commitPreActivityBudget("governed mission: apply the mutating effect");
        hook.closeMission("completed");
      }
      return { text: "valve opened" };
    },
  };
}

function buildPg(dir: string, objectiveId: string, name: string, seam: GateSeam, audits: AuditRec[]): PresenceGateway {
  const grants = new GrantsStore(join(dir, "grants"));
  grants.grant("local", "read");
  const provider = actProvider("irrigate zone A", objectiveId, "effect:" + name + "-valve");
  return new PresenceGateway({
    missionEnvelope: { inferences: 8 },
    dataDir: dir,
    grants,
    chat: seam.chat,
    evaluationProvider: provider,
    audit: (event, meta) => { audits.push({ event: String(event), meta: (meta ?? {}) as Record<string, unknown> }); },
    principalPolicy: ["read"],
    ownerAuthorizations: ["read"],
    // C-F02-R2 (REV-C-001-10, OPTION B — adaptation DOCUMENTED): the
    // AUTHENTICATED OWNER (host-wired identity) drives the launch
    // ownership axis — the service-titled objective WITHOUT a matching
    // logical binding is REFUSED (the hybrid exception is FORBIDDEN).
    ownerPrincipalId: "owner-cf06",
    // C-F02: the EXPLICIT action scope for every watch this file fires
    // (jobId "cf06-*" => scheduleId "rpc-cf06-*").
    watchActionScopes: {
      "sched:rpc-cf06-a": ["read"],
      "sched:rpc-cf06-a2": ["read"],
      "sched:rpc-cf06-b": ["read"],
      "sched:rpc-cf06-c": ["read"],
    },
    missionDeadlineMs: realFutureDeadline(),
    developmentOnly: true,
    now: () => T0,
  });
}

function makeRig(t: { after(fn: () => void): void }, name: string, objectiveId: string, seamOpts: { journalOps: boolean; closeReason: string }) {
  const dir = tmpDir("oi-cf06-" + name + "-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const audits: AuditRec[] = [];
  const seam = gateSeam(seamOpts);
  const pg = buildPg(dir, objectiveId, name, seam, audits);
  // C-F02-R2: the logical-owner binding (the technical ownerPrincipalId
  // — the B-003 stamp / the frozen bookend filter — stays UNCHANGED).
  pg.objectives.createObjective({ objectiveId, goal: "keep zone A watered", ownerPrincipalId: pg.principalId, logicalOwnerPrincipalId: "owner-cf06", governed: true });
  return { dir, audits, seam, pg };
}

// ============================================================================
// 1. The DRAIN path — shutdown during an in-flight MISSION
// ============================================================================

test("C-F06: shutdown during an in-flight MISSION — STOPPING blocks the new admissions, the DRAIN settles the in-flight work, the unresolved inventory is persisted, the writer lock is released, STOPPED; the OLD runtime is refused; the NEW runtime over the SAME dataDir fires", async (t) => {
  const { dir, audits, seam, pg } = makeRig(t, "a", "obj-cf06-a", { journalOps: true, closeReason: "completed" });
  // The fire IN FLIGHT: the evaluation + the launch ran; the chat WAITS
  // on the gate (the mission is mid-flight).
  const fireP = pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "cf06-a" });
  await sleep(120);
  assert.equal(seam.calls.length, 1, "the chat is IN FLIGHT (the gate holds it)");
  // The shutdown: STOPPING -> drain (the gate releases DURING the drain)
  // -> persist -> release -> STOPPED.
  const stopping = pg.stopQuiescent({ drainTimeoutMs: 3000 });
  await sleep(30);
  seam.release();
  await stopping;
  const fireText = await fireP;
  assert.equal(fireText.text, "valve opened", "the in-flight fire SETTLED during the drain (its bookend wrote during STOPPING)");
  // The lifecycle audits (the verbatim sequence).
  assert.ok(audits.some((x) => x.event === "presence.shutdown.stopping"), "STOPPING audited");
  assert.ok(audits.some((x) => x.event === "presence.shutdown.drained"), "the DRAIN settled the in-flight work");
  assert.ok(!audits.some((x) => x.event === "presence.shutdown.drain_timeout"), "no drain timeout (the work settled)");
  assert.ok(audits.some((x) => x.event === "presence.shutdown.unresolved_persisted"), "the unresolved inventory persisted");
  assert.ok(audits.some((x) => x.event === "presence.shutdown.stopped"), "STOPPED audited");
  // The wake's bookend ran DURING the drain (STOPPING — writes allowed).
  assert.equal(pg.ledger.list()[0].state, "outcome_recorded", "the in-flight fire completed its bookend during the drain");
  // The OLD runtime is refused (NO new admission — no writes).
  const refused = await pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "cf06-a2" });
  assert.match(String(refused.text), /shutdown/i, "the OLD runtime's new fire is REFUSED");
  assert.ok(audits.some((x) => x.event === "presence.admission.refused"), "the refusal is audited");
  const tickRefused = await pg.tickOnce();
  assert.ok(tickRefused.errors.length >= 1 && /REFUSED/.test(tickRefused.errors[0]), "the OLD runtime's tick is REFUSED");
  // The NEW runtime over the SAME dataDir: the writer lock was released
  // => the ownership transferred => the new runtime FIRES successfully.
  const audits2: AuditRec[] = [];
  const seam2 = immediateSeam();
  const pg2 = buildPg(dir, "obj-cf06-a", "a2", seam2, audits2);
  const r2 = await pg2.governedSchedulerChat("main", "irrigate zone A", { jobId: "cf06-a2" });
  assert.equal(r2.text, "valve opened", "the NEW runtime fires over the SAME dataDir (the ownership transferred)");
});

// ============================================================================
// 2. The CONTROLLED CANCEL — the bounded drain EXPIRES with the mission in
//    flight; the NEW runtime RECOVERS the unresolved wake
// ============================================================================

test("C-F06-R: shutdown during an in-flight EVALUATION/MISSION with the drain EXPIRING — quiescence NOT achieved: the STRUCTURED failure ({ok:false, STOPPING}), the ownership is NOT ceded (the writer lock is HELD — the NEW runtime over the SAME dataDir is REFUSED); the late settle WRITES under STOPPING (the owner is retained); the RETRY completes the quiescence (STOPPED) and the NEW runtime then opens", async (t) => {
  const { dir, audits, seam, pg } = makeRig(t, "b", "obj-cf06-b", { journalOps: true, closeReason: "completed" });
  const fireP = pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "cf06-b" });
  await sleep(120);
  assert.equal(seam.calls.length, 1, "the chat is IN FLIGHT (the gate holds it)");
  // The shutdown with a SHORT drain: the gate stays held => the bounded
  // drain EXPIRES => quiescence NOT achieved: the STRUCTURED failure,
  // the ownership NOT ceded (the runtime stays STOPPING; the lock HELD).
  const res = await pg.stopQuiescent({ drainTimeoutMs: 150 });
  assert.equal(res.ok, false, "C-F06-R: the structured failure (quiescence NOT achieved)");
  assert.equal(res.state, "STOPPING", "the runtime stays STOPPING (the ownership is NOT ceded)");
  assert.ok(audits.some((x) => x.event === "presence.shutdown.incomplete"), "the incomplete shutdown is audited");
  assert.ok(audits.some((x) => x.event === "presence.shutdown.drain_timeout"), "the bounded drain EXPIRED (audited)");
  assert.equal(audits.filter((x) => x.event === "presence.shutdown.stopped").length, 0, "NO stopped audit (the ownership was NEVER ceded)");
  // The NEW runtime over the SAME dataDir: the construction is LAZY
  // (the writer-open happens at the first WRITE), but its writer-lock
  // acquisition is REFUSED while the OLD runtime (STOPPING) holds the
  // lock (B001-LOCK-01: no automatic stale-lock reclamation) — the
  // dataDir CANNOT be reopened for WRITING while the old runtime is
  // still operational (C-F06-R).
  const auditsLock: AuditRec[] = [];
  const pgLock = buildPg(dir, "obj-cf06-b", "b2", immediateSeam(), auditsLock);
  let reopenErr: unknown = undefined;
  try {
    pgLock.eventLog.open();
  } catch (err) {
    reopenErr = err;
  }
  assert.ok(reopenErr !== undefined, "the NEW runtime CANNOT acquire the writer lock while the OLD runtime holds it (C-F06-R)");
  assert.match(String(reopenErr instanceof Error ? reopenErr.message : reopenErr), /lock/i, "the refusal names the held writer lock");
  // The late settle: the chat completes AFTER the expiry — under
  // STOPPING the owner is RETAINED: the bookend WRITES (the wake
  // resolves — the quiescence can still complete).
  seam.release();
  const lateText = await fireP;
  assert.doesNotMatch(String(lateText.text), /STOPPED/i, "the late-settling fire writes under STOPPING (the owner is retained)");
  assert.equal(pg.ledger.list()[0].state, "outcome_recorded", "the bookend resolved the wake under STOPPING (the owner is retained)");
  // The RETRY completes the quiescence: the drain is now empty =>
  // drained => the lock is released => STOPPED.
  const res2 = await pg.stopQuiescent();
  assert.equal(res2.ok, true, "the RETRY completes the quiescence");
  assert.equal(res2.state, "STOPPED", "STOPPED (the ownership is ceded ONLY after quiescence)");
  assert.equal(audits.filter((x) => x.event === "presence.shutdown.stopped").length, 1, "ONE stopped audit (the cession is declared ONCE)");
  // The NEW runtime over the SAME dataDir now opens (the lock released
  // after quiescence) and finds NOTHING unfinished (the old runtime
  // resolved its own wake before the cession).
  const audits2: AuditRec[] = [];
  const pg2 = buildPg(dir, "obj-cf06-b", "b2", immediateSeam(), audits2);
  assert.ok(pg2, "the NEW runtime opens the SAME dataDir AFTER quiescence");
  assert.equal(pg2.ledger.getUnfinished().length, 0, "NOTHING unfinished remains (the old runtime resolved its own wake)");
  const contribs = pg2.objectives.getContributions("obj-cf06-b");
  assert.equal(contribs.length, 1, "the contribution was recorded by the OLD runtime's bookend (under STOPPING)");
  // The OLD runtime stays refused (NO admissions after STOPPED).
  const oldTick = await pg.tickOnce();
  assert.ok(oldTick.errors.length >= 1 && /REFUSED/.test(oldTick.errors[0]), "the OLD runtime's tick stays REFUSED");
});

// ============================================================================
// 3. Idempotence + the PRESERVED synchronous close()
// ============================================================================

test("C-F06: stopQuiescent is IDEMPOTENT (ONE stopped audit) and the synchronous close() stays a no-op afterwards (the C-W06-R direct-callers path PRESERVED)", async (t) => {
  const { audits, pg } = makeRig(t, "c", "obj-cf06-c", { journalOps: false, closeReason: "completed" });
  await pg.stopQuiescent({ drainTimeoutMs: 0 });
  await pg.stopQuiescent();
  const stopped = audits.filter((x) => x.event === "presence.shutdown.stopped");
  assert.equal(stopped.length, 1, "idempotent: ONE stopped audit");
  // The synchronous close() after STOPPED: a no-op (the lock was already
  // released; no throw — the direct-callers path is PRESERVED).
  pg.close();
  pg.close();
  assert.ok(audits.filter((x) => x.event === "presence.closed").length <= 1, "the close() release is audited at most once");
});

// ============================================================================
// 4. C-F06-R2 DEDICATED WITNESS (REV-C-001-10, arbitration C-F06-R2) —
//    the SUSPENDED PROVIDER: the controlled Promise holds the initiative
//    evaluation at the PROVIDER seam (the initiativeBridge wiring is
//    AUTHORIZED by the arbitration — the REUSED components, NO new
//    primitive); the shutdown timeout keeps the writer lock under
//    STOPPING; the new admissions are REFUSED; the DIRECT close() BYPASS
//    is FORBIDDEN; the provider completes and the pending work
//    terminates under the ORIGINAL ownership; the RETRY reaches STOPPED
//    and ONLY THEN the NEW runtime acquires the SAME dataDir.
// ============================================================================

test("C-F06-R2 DEDICATED WITNESS: suspended initiative at the PROVIDER — the shutdown timeout holds the writer lock under STOPPING; the new admissions are REFUSED; the DIRECT close() BYPASS is FORBIDDEN; the provider completes under the ORIGINAL ownership; the RETRY reaches STOPPED and ONLY THEN the NEW runtime acquires the SAME dataDir", async (t) => {
  const dir = tmpDir("oi-cf06r2-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const audits: AuditRec[] = [];
  // THE PROVIDER HOLD: the controlled Promise suspends the initiative
  // evaluation at the provider seam (the ONLY model fake — INT-C
  // discipline; the bridge wiring reuses the REUSED shape).
  let releaseProvider: (() => void) | undefined;
  const provider = {
    calls: 0,
    async evaluate(input: EvaluationProviderInput): Promise<EvaluationProviderOutput> {
      provider.calls += 1;
      await new Promise<void>((r) => { releaseProvider = r; });
      return {
        schemaVersion: "evaluation-result-v1",
        kind: "ACT_PROPOSAL",
        reason: "the initiative condition warrants the mission (C-F06-R2 witness)",
        wakeId: input.wakeId,
        proposedMission: { task: "zone A valve report", objectiveId: "obj-cf06r2", effort: "low", proposedEffects: ["effect:cf06r2-valve"] },
        evaluatedAt: T0,
      };
    },
  } as EvaluationProvider & { calls: number };
  const chatCalls: Array<{ sessionId: string; message: string }> = [];
  const grants = new GrantsStore(join(dir, "grants"));
  grants.grant("local", "read");
  const pg = new PresenceGateway({
    missionEnvelope: { inferences: 8 },
    dataDir: dir,
    grants,
    chat: async (sessionId, message, hookOpts) => {
      const hook = hookOpts?.durableHook;
      if (hook) { try { requireFullDurableHook(hook); } catch { /* the shape probe is not the unit under test */ } }
      chatCalls.push({ sessionId: String(sessionId), message: String(message) });
      if (hook) {
        hook.openMission({ principalId: hookOpts?.principalId, sessionId });
        hook.commitPreActivityBudget("governed mission: the initiative settles");
        hook.closeMission("completed");
      }
      return { text: "zone A valve nominal" };
    },
    evaluationProvider: provider,
    // The initiativeBridge wiring (AUTHORIZED by the arbitration): the
    // REUSED bridge shape (list/emit) — the deterministic ingress
    // resolves the watch (the remit filter matches "zone").
    initiativeBridge: () => ({
      list: () => [{ id: "w1", enabled: true, dotSessionId: "main", remit: ["zone"] }],
      emit: () => {},
    }),
    audit: (event, meta) => { audits.push({ event: String(event), meta: (meta ?? {}) as Record<string, unknown> }); },
    principalPolicy: ["read"],
    ownerAuthorizations: ["read"],
    // C-F02-R2: the AUTHENTICATED OWNER (host-wired identity).
    ownerPrincipalId: "owner-cf06r2",
    // The ingress watch's EXPLICIT action scope (watchId "init:w1").
    watchActionScopes: { "init:w1": ["read"] },
    missionDeadlineMs: realFutureDeadline(),
    developmentOnly: true,
    now: () => T0,
  });
  // The objective: the AUTHORITATIVE logical-owner binding matches the
  // authenticated owner (the technical ownerPrincipalId — the B-003 stamp
  // / the frozen bookend filter — stays UNCHANGED).
  pg.objectives.createObjective({ objectiveId: "obj-cf06r2", goal: "zone A valve watch", ownerPrincipalId: pg.principalId, logicalOwnerPrincipalId: "owner-cf06r2", governed: true });
  const lockPath = join(dirname(pg.eventLog.logPath), "presence-events.lock");

  // == PHASE 1 — THE SUSPENSION: the emit runs; the evaluation is held
  // at the provider (the wake is in-flight; the op is TRACKED).
  const emitP = pg.governedInitiativeEmit({ signal: { kind: "zone.report", text: "zone A valve report", source: "c-f06r2-witness" }, callerPrincipalId: "owner-cf06r2" });
  for (let i = 0; i < 50 && provider.calls === 0; i++) await sleep(20);
  assert.equal(provider.calls, 1, "the evaluation is IN FLIGHT (the provider gate holds it)");
  assert.equal(existsSync(lockPath), true, "the event log holds the writer lock (the evidence write opened it)");

  // == PHASE 2 — the shutdown timeout: quiescence NOT achieved — the
  // runtime stays STOPPING and the writer lock is HELD.
  const res = await pg.stopQuiescent({ drainTimeoutMs: 150 });
  assert.equal(res.ok, false, "the structured failure (quiescence NOT achieved)");
  assert.equal(res.state, "STOPPING", "the runtime stays STOPPING (the ownership is NOT ceded)");
  assert.ok(audits.some((x) => x.event === "presence.shutdown.drain_timeout"), "the bounded drain EXPIRED (audited)");
  assert.ok(audits.some((x) => x.event === "presence.shutdown.incomplete"), "the incomplete shutdown is audited");
  assert.equal(audits.filter((x) => x.event === "presence.shutdown.stopped").length, 0, "NO stopped audit (the ownership was NEVER ceded)");
  // The NEW runtime CANNOT acquire the SAME dataDir (the lock is HELD).
  const pgLock = new PresenceGateway({ dataDir: dir, grants: new GrantsStore(join(dir, "grants")), chat: async () => ({ text: "never" }), developmentOnly: true });
  let reopenErr: unknown = undefined;
  try { pgLock.eventLog.open(); } catch (err) { reopenErr = err; }
  assert.ok(reopenErr !== undefined, "the NEW runtime CANNOT acquire the writer lock while the OLD runtime holds it");
  assert.match(String(reopenErr instanceof Error ? reopenErr.message : reopenErr), /lock/i, "the refusal names the held writer lock");

  // == PHASE 3 — the new admissions are REFUSED (every governed entry).
  const emit2 = await pg.governedInitiativeEmit({ signal: { kind: "zone.report", text: "zone A valve report", source: "c-f06r2-second" }, callerPrincipalId: "owner-cf06r2" });
  assert.equal(emit2.ok, false, "the second emit is REFUSED");
  assert.equal(emit2.outcome, "refused_shutdown", "the refusal is the structured shutdown outcome");
  const chat2 = await pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "cf06r2-x" });
  assert.match(String(chat2.text), /shutdown/i, "the governed chat is REFUSED");
  const tick2 = await pg.tickOnce();
  assert.ok(tick2.errors.length >= 1 && /REFUSED/.test(tick2.errors[0]), "the tick is REFUSED");
  assert.ok(audits.filter((x) => x.event === "presence.admission.refused").length >= 3, "the refusals are audited");

  // == PHASE 4 — the DIRECT close() BYPASS is FORBIDDEN: the direct
  // close() NEVER releases the lock while the work is pending.
  pg.close();
  assert.ok(audits.some((x) => x.event === "presence.close.refused_pending_work"), "the direct-bypass refusal is audited");
  assert.equal(audits.filter((x) => x.event === "presence.closed").length, 0, "the lock was NEVER released by the direct close()");
  assert.equal(existsSync(lockPath), true, "the writer lock is STILL HELD after the direct close() attempt");
  assert.equal(provider.calls, 1, "the direct close() NEVER abandoned the in-flight evaluation");

  // == PHASE 5 — the provider completes: the pending work terminates
  // under the ORIGINAL ownership (the owner is RETAINED under STOPPING;
  // the bookend WRITES; the wake resolves).
  assert.ok(typeof releaseProvider === "function", "the provider gate exists");
  (releaseProvider as () => void)();
  const emitResult = await emitP;
  assert.equal(emitResult.ok, true, "the suspended emit SETTLED");
  assert.equal(emitResult.outcome, "fired", "the outcome is 'fired' (the watch acted under the ORIGINAL ownership)");
  assert.equal(emitResult.fired, 1, "EXACTLY ONE watch fired");
  assert.equal(provider.calls, 1, "the evaluation ran EXACTLY ONCE");
  assert.equal(chatCalls.length, 1, "the launch happened EXACTLY ONCE (under the ORIGINAL ownership)");
  assert.equal(pg.ledger.list()[0].state, "outcome_recorded", "the wake resolved under STOPPING (the owner is retained)");
  const contribs = pg.objectives.getContributions("obj-cf06r2");
  assert.equal(contribs.length, 1, "the contribution was recorded by the ORIGINAL owner's bookend");

  // == PHASE 6 — the RETRY completes the quiescence: STOPPED, and ONLY
  // THEN the NEW runtime acquires the SAME dataDir.
  const res2 = await pg.stopQuiescent();
  assert.equal(res2.ok, true, "the RETRY completes the quiescence");
  assert.equal(res2.state, "STOPPED", "STOPPED (the ownership is ceded ONLY after quiescence)");
  assert.equal(audits.filter((x) => x.event === "presence.shutdown.stopped").length, 1, "ONE stopped audit");
  assert.equal(audits.filter((x) => x.event === "presence.closed").length, 1, "the quiescent release closed the event log ONCE");
  assert.equal(existsSync(lockPath), false, "the writer lock is RELEASED (the quiescent route)");
  // The NEW runtime opens the SAME dataDir (the lock released) and finds
  // the work RESOLVED (nothing unfinished; the contribution durable).
  const pg2 = new PresenceGateway({ dataDir: dir, grants: new GrantsStore(join(dir, "grants")), chat: async () => ({ text: "never" }), developmentOnly: true });
  pg2.eventLog.open();
  assert.equal(pg2.ledger.getUnfinished().length, 0, "NOTHING unfinished remains (the original owner resolved its own wake)");
  assert.equal(pg2.objectives.getContributions("obj-cf06r2").length, 1, "the contribution is durable for the NEW runtime");
  // The OLD runtime stays refused (NO admissions after STOPPED).
  const tick3 = await pg.tickOnce();
  assert.ok(tick3.errors.length >= 1 && /REFUSED/.test(tick3.errors[0]), "the OLD runtime's tick stays REFUSED");
});

// ============================================================================
// 5. FCL-04 (REV-C-001-10) — TERMINAL CLOSE (additive test; the
// existing assertions are NEVER modified). GPT: "dopo una close()
// riuscita, rendere terminale lo stato del PresenceGateway e rifiutare
// ogni successiva admission. Non consentire a un'istanza chiusa di
// riacquisire implicitamente il lock." — "Non serve aggiungere un altro
// witness complesso: basta il controesempio close -> nuova admission ->
// REFUSE, con verifica dell'assenza di riapertura dello store."
// ============================================================================

test("C-F06-R2 FCL-04: a SUCCESSFUL direct close() is TERMINAL — every subsequent admission is REFUSED (audited) and the event log NEVER re-acquires the writer lock (NO implicit store reopening)", async (t) => {
  const { audits, pg } = makeRig(t, "fcl04", "obj-cf06-fcl04", { journalOps: false, closeReason: "completed" });
  const lockPath = join(dirname(pg.eventLog.logPath), "presence-events.lock");
  // The idle direct close() SUCCEEDS (no pending work): the writer
  // lock is released and the instance becomes TERMINAL.
  pg.close();
  assert.ok(!existsSync(lockPath), "the idle close() RELEASED the writer lock (the cession succeeded)");
  assert.equal(audits.filter((x) => x.event === "presence.closed").length, 1, "the close is audited EXACTLY ONCE");
  // FCL-04 counterexample: close -> NEW ADMISSION -> REFUSED (both
  // admission surfaces; audited with the TERMINAL state).
  const tick1 = await pg.tickOnce();
  assert.ok(tick1.errors.length >= 1 && /REFUSED/.test(tick1.errors[0]) && /STOPPED/.test(tick1.errors[0]), "tickOnce after close: REFUSED (the instance is TERMINAL)");
  const r2 = await pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "fcl04-x" });
  assert.match(String((r2 as { text?: unknown }).text ?? ""), /refus|STOPPED|shutdown/i, "governedSchedulerChat after close: REFUSED (the instance is TERMINAL)");
  const refusalAudits = audits.filter((x) => x.event === "presence.admission.refused");
  assert.ok(refusalAudits.length >= 2, "BOTH refusals are audited (presence.admission.refused)");
  assert.ok(refusalAudits.every((x) => (x.meta as { state?: unknown }).state === "STOPPED"), "the refusals name the TERMINAL state");
  // NO store reopening: the event log is TERMINAL — open() refuses;
  // the writer lock file STAYS absent (the store belongs to the NEW
  // runtime instance).
  assert.throws(() => pg.eventLog.open(), /TERMINALLY CLOSED/, "the terminal event log NEVER re-opens (FCL-04)");
  assert.ok(!existsSync(lockPath), "the writer lock is NEVER implicitly re-acquired (NO store reopening)");
});
