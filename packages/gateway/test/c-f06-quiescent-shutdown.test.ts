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
import { rmSync } from "node:fs";
import { join } from "node:path";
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