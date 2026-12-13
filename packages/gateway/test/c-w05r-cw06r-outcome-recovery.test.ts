// ============================================================================
// c-w05r-cw06r-outcome-recovery.test.ts — C-W05-R + C-W06-R (GPT
// REV-C-001-06 residuals):
//   - C-W05-R (P0_AUTHORITATIVE_CONTRIBUTION_OUTCOME): CLOSED is NOT
//     necessarily "succeeded" — the fold exposes the TERMINATION REASON +
//     the relevant EFFECT STATE and deriveContributionOutcome() maps the
//     authoritative evidence: demonstrable completion => "succeeded";
//     failure/deadline closure => "failed"; anything else (including
//     ABSENT evidence) => "indeterminate" (NO success without evidence).
//   - C-W06-R problem A (P0_DURABLE_COMPLETION_ORDER): the occurrence
//     bookend — the wake's EXISTENCE proves the RESERVATION, NOT the
//     durable resolution; an unresolved wake leaves the occurrence
//     RECOVERABLE (explicit audited delegation, never a fabricated
//     conclusion).
//   - C-W06-R problem B: record_outcome reconstructs the contribution
//     BEFORE persisting the outcome — a reconstruction write failure
//     leaves the wake UNFINISHED (recoverable).
//   - C-W06-R lifecycle wiring: deadlineSweep + fan-out ride the gateway
//     tick; close() releases the presence writer lock (stop() wiring).
//
// Node --experimental-strip-types: NO enums / NO namespaces / NO parameter
// properties. Additive file: frozen files are NEVER touched; existing
// assertions are NEVER modified. The ONLY fakes: the PROVIDER (model seam)
// and the chat seam's failure injection — the units under test are NEVER
// mocked.
// ============================================================================

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { deriveContributionOutcome, GrantsStore } from "@o-harness/core";
import { PresenceGateway } from "../src/presence-gateway.ts";
import { requireFullDurableHook } from "../src/core/durable-kernel.ts";
import type { DurableBoundaryHook } from "../src/core/durable-kernel.ts";
import type { EvaluationProvider, EvaluationProviderInput, EvaluationProviderOutput } from "../src/presence-control-plane.ts";

/** The fixed clock: deterministic occurrence/wake/mission identities. */
const T0 = 1_700_000_000_000;

/** R-5: the mission's OWN ABSOLUTE deadline must be in the REAL future. */
function realFutureDeadline(): number {
  return Math.max(3_600_000, Date.now() - T0 + 3_600_000);
}

/** Scripted tool-less evaluator at the PROVIDER boundary (the ONLY model
 *  fake — INT-C discipline). */
function actProvider(task: string, objectiveId: string | undefined, effectsRef: string): EvaluationProvider & { calls: number } {
  const provider = {
    calls: 0,
    async evaluate(input: EvaluationProviderInput): Promise<EvaluationProviderOutput> {
      provider.calls += 1;
      return {
        schemaVersion: "evaluation-result-v1",
        kind: "ACT_PROPOSAL",
        reason: "the scheduled condition warrants the mission (C-W05-R/C-W06-R script)",
        wakeId: input.wakeId,
        proposedMission: {
          task,
          ...(objectiveId !== undefined ? { objectiveId } : {}),
          effort: "low",
          proposedEffects: [effectsRef],
        },
        evaluatedAt: T0,
      };
    },
  };
  return provider;
}

interface SeamOpts {
  /** Drive the REAL kernel mission lifecycle (openMission -> budget ->
   *  closeMission(closeReason)) inside the chat seam. */
  journalOps: boolean;
  /** The mission's TERMINATION REASON (the journal's closed record). */
  closeReason: string;
  /** Throw AFTER the journal ops (the crash-window / chat-failure
   *  injection: the wake stays b003_execution, the mission is CLOSED). */
  throwAfter: boolean;
}

/** The witness chat seam (c-w08 shape): the REAL per-invocation durable
 *  hook lifecycle; the close reason + the failure injection are the test
 *  knobs. NO dispatches: the mission closes over ZERO effects (the close
 *  invariants hold trivially). */
function witnessSeam(calls: Array<{ sessionId: string; message: string; hookFull: boolean }>, opts: SeamOpts) {
  return async (sessionId: string, message: string, hookOpts?: { principalId?: string; durableHook?: DurableBoundaryHook }): Promise<{ text: string }> => {
    const hook = hookOpts?.durableHook;
    let hookFull = false;
    if (hook) {
      try {
        requireFullDurableHook(hook);
        hookFull = true;
      } catch {
        hookFull = false;
      }
    }
    calls.push({ sessionId: String(sessionId), message: String(message), hookFull });
    if (opts.journalOps) {
      if (!hook) throw new Error("C-W05-R witness: the governed chat arrived WITHOUT the per-invocation durable hook (B3-1 violated)");
      hook.openMission({ principalId: hookOpts?.principalId, sessionId });
      hook.commitPreActivityBudget("governed mission: apply the mutating effect");
      hook.closeMission(opts.closeReason);
    }
    if (opts.throwAfter) throw new Error(opts.journalOps ? "simulated chat failure (post-close)" : "mission infrastructure down");
    return { text: "valve opened" };
  };
}

function makeRig(t: { after(fn: () => void): void }, name: string, objectiveId: string, seamOpts: SeamOpts) {
  const dir = tmpDirSafe("oi-cw0506-" + name + "-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const audits: Array<{ event: string; meta: Record<string, unknown> }> = [];
  const calls: Array<{ sessionId: string; message: string; hookFull: boolean }> = [];
  const grants = new GrantsStore(join(dir, "grants"));
  grants.grant("local", "read");
  const pg = new PresenceGateway({
    missionEnvelope: { inferences: 8 },
    dataDir: dir,
    grants,
    chat: witnessSeam(calls, seamOpts),
    evaluationProvider: actProvider("irrigate zone A", objectiveId, "effect:" + name + "-valve"),
    audit: (event, meta) => { audits.push({ event: String(event), meta: (meta ?? {}) as Record<string, unknown> }); },
    // AU-4/AU-5: the granted tool ("read") is ALSO the owner's standing
    // authorization + the principal policy ceiling (a COHERENT
    // non-empty intersection — T7 rig discipline).
    principalPolicy: ["read"],
    ownerAuthorizations: ["read"],
    // C-F02-R2 (REV-C-001-10, OPTION B — adaptation DOCUMENTED): the
    // AUTHENTICATED OWNER (host-wired identity) drives the launch
    // ownership axis — the service-titled objective WITHOUT a matching
    // logical binding is REFUSED (the hybrid exception is FORBIDDEN).
    ownerPrincipalId: "owner-cw0506",
    // C-F02 (REV-C-001-07): the EXPLICIT action scope for every watch
    // this file fires (jobId "cw0506-*" => scheduleId "rpc-cw0506-*").
    watchActionScopes: {
      "sched:rpc-cw0506-a": ["read"],
      "sched:rpc-cw0506-b": ["read"],
      "sched:rpc-cw0506-deleg": ["read"],
      "sched:rpc-cw0506-pbthrow": ["read"],
      "sched:rpc-cw0506-pbok": ["read"],
      "sched:rpc-cw0506-close": ["read"],
    },
    missionDeadlineMs: realFutureDeadline(),
    developmentOnly: true,
    now: () => T0,
  });
  // C-F02-R2: the logical-owner binding (the technical ownerPrincipalId
  // — the B-003 stamp / the frozen bookend filter — stays UNCHANGED).
  pg.objectives.createObjective({ objectiveId, goal: "keep zone A watered", ownerPrincipalId: pg.principalId, logicalOwnerPrincipalId: "owner-cw0506", governed: true });
  return { dir, audits, calls, pg };
}

// tmpDir comes from the INT-C transport helper (shared rig discipline).
import { tmpDir as tmpDirSafe } from "./int-c-controlled-transport.ts";

// ============================================================================
// 1. UNIT — deriveContributionOutcome: CLOSED is NOT succeeded
// ============================================================================

test("C-W05-R unit: deriveContributionOutcome — CLOSED is NOT automatically 'succeeded' (the termination reason + the effect state decide; absent evidence NEVER attributes success)", () => {
  // No evidence => NO success is ever attributed.
  assert.equal(deriveContributionOutcome(undefined), "indeterminate");
  // Non-CLOSED statuses => indeterminate.
  for (const status of ["OPEN", "RUNNING", "UNRESOLVED", "QUARANTINED", "JOURNAL_INCONSISTENT"]) {
    assert.equal(deriveContributionOutcome({ status }), "indeterminate", status + " => indeterminate");
  }
  // CLOSED + demonstrable completion => succeeded (with/without the
  // effect state; the wired fold ALWAYS carries it).
  assert.equal(deriveContributionOutcome({ status: "CLOSED", terminalReason: "completed" }), "succeeded");
  assert.equal(deriveContributionOutcome({ status: "CLOSED", terminalReason: "completed", effectState: { dispatches: 1, settled: 1, uncertain: 0, applied: 1 } }), "succeeded");
  // CLOSED + completion reason but UNCLEAR effects => indeterminate (the
  // result is NOT demonstrable).
  assert.equal(deriveContributionOutcome({ status: "CLOSED", terminalReason: "completed", effectState: { dispatches: 1, settled: 0, uncertain: 1, applied: 0 } }), "indeterminate");
  // CLOSED + failure/deadline reasons => failed.
  assert.equal(deriveContributionOutcome({ status: "CLOSED", terminalReason: "deadline_elapsed" }), "failed");
  assert.equal(deriveContributionOutcome({ status: "CLOSED", terminalReason: "authority_lost" }), "failed");
  assert.equal(deriveContributionOutcome({ status: "CLOSED", terminalReason: "failed" }), "failed");
  // C-W08-R: the REAL ChatRuntime terminal reason carries the "run:"
  // prefix ("run:" + stopReason) — the KNOWN runtime prefix is
  // NORMALIZED; an UNKNOWN prefixed reason stays indeterminate (NO
  // widening of the success set).
  assert.equal(deriveContributionOutcome({ status: "CLOSED", terminalReason: "run:completed" }), "succeeded");
  assert.equal(deriveContributionOutcome({ status: "CLOSED", terminalReason: "run:completed", effectState: { dispatches: 1, settled: 1, uncertain: 0, applied: 1 } }), "succeeded");
  assert.equal(deriveContributionOutcome({ status: "CLOSED", terminalReason: "run:deadline_elapsed" }), "failed");
  assert.equal(deriveContributionOutcome({ status: "CLOSED", terminalReason: "run:death-loop" }), "indeterminate");
  // CLOSED + journal-integrity / UNRECOGNIZABLE / ABSENT reasons =>
  // indeterminate (the absence of verification is NEVER compensated by
  // attributing success).
  assert.equal(deriveContributionOutcome({ status: "CLOSED", terminalReason: "checkpoint_invalid" }), "indeterminate");
  assert.equal(deriveContributionOutcome({ status: "CLOSED", terminalReason: "gave_up" }), "indeterminate");
  assert.equal(deriveContributionOutcome({ status: "CLOSED" }), "indeterminate");
});

// ============================================================================
// 2. INTEGRATION — the launch bookend DERIVES the outcome
// ============================================================================

test("C-W05-R: the launch bookend DERIVES the contribution outcome — a deadline closure records 'failed' (NOT 'succeeded'), the objective stays active (PO-10 blocks ONLY indeterminate); a completed closure records 'succeeded'", async (t) => {
  // (a) The mission closes with the DEADLINE reason => "failed".
  const a = makeRig(t, "derive-failed", "obj-cw0506-a", { journalOps: true, closeReason: "deadline_elapsed", throwAfter: false });
  const r = await a.pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "cw0506-a" });
  assert.equal(r.text, "valve opened");
  const contribsA = a.pg.objectives.getContributions("obj-cw0506-a");
  assert.equal(contribsA.length, 1, "the gateway recorded the contribution BY THE GATEWAY itself");
  assert.equal(contribsA[0].outcome, "failed", "CLOSED(deadline_elapsed) => 'failed' (CLOSED alone is NOT success — C-W05-R)");
  assert.deepEqual(contribsA[0].verifiedEffects, [], "NO synthetic attestation");
  assert.equal(a.pg.objectives.getObjective("obj-cw0506-a").lifecycle, "active", "a FAILED outcome does NOT block (PO-10 blocks ONLY indeterminate)");
  assert.equal(a.pg.ledger.list()[0].state, "outcome_recorded");
  // The occurrence completes + the fan-out consumption is marked ONLY
  // with the resolution (EI-9/EI-15).
  const occA = a.pg.temporal.listOccurrences()[0].occurrence;
  assert.equal(occA.deliveryState, "processing_completed");
  const unitsA = a.pg.eventLog.consumedUnits(occA.eventId);
  assert.equal(unitsA.length, 1);
  assert.equal(unitsA[0].state, "completed");
  assert.equal(a.pg.eventLog.isEventConsumed(occA.eventId), true);

  // (b) The mission closes with the COMPLETION reason => "succeeded".
  const b = makeRig(t, "derive-ok", "obj-cw0506-b", { journalOps: true, closeReason: "completed", throwAfter: false });
  const r2 = await b.pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "cw0506-b" });
  assert.equal(r2.text, "valve opened");
  const contribsB = b.pg.objectives.getContributions("obj-cw0506-b");
  assert.equal(contribsB[0].outcome, "succeeded", "CLOSED(completed) + no unclear effects => 'succeeded'");
  assert.equal(b.pg.objectives.getObjective("obj-cw0506-b").lifecycle, "active");
});

// ============================================================================
// 3. INTEGRATION — C-W06-R problem A: reservation != resolution
// ============================================================================

test("C-W06-R problem A: an unresolved wake leaves the occurrence RECOVERABLE — the completion is EXPLICITLY delegated (audited), NEVER fabricated; the fan-out unit stays pending; the tick stays error-free", async (t) => {
  const { audits, pg } = makeRig(t, "deleg", "obj-cw0506-deleg", { journalOps: false, closeReason: "completed", throwAfter: true });
  const r = await pg.governedSchedulerChat("main", "daily zone check", { jobId: "cw0506-deleg" });
  assert.match(String(r.text), /refus/i, "the chat failure is a structured refusal");
  // The wake is durably RESERVED (b003_execution) but its resolution is
  // NOT recorded.
  assert.equal(pg.ledger.list()[0].state, "b003_execution");
  // PROBLEM A: the occurrence is NOT represented as concluded — the
  // responsibility transfer to the wake ledger is EXPLICIT (audited) and
  // the occurrence stays event_delivered (the tick sweep retries the
  // SAME identity: recoverable).
  const occ = pg.temporal.listOccurrences()[0].occurrence;
  assert.equal(occ.deliveryState, "event_delivered", "the occurrence is NOT completed (the wake proves the reservation, NOT the resolution)");
  assert.ok(audits.some((x) => x.event === "presence.occurrence.completion_delegated"), "the delegation is audited (explicit, durable)");
  // The fan-out unit is dispatched (membership CLOSED at dispatch) but
  // stays PENDING (the consumption is marked ONLY with the resolution).
  const units = pg.eventLog.consumedUnits(occ.eventId);
  assert.equal(units.length, 1);
  assert.equal(units[0].state, "pending");
  assert.equal(pg.eventLog.isEventConsumed(occ.eventId), false);
  // The tick: the sweep retries the SAME identity (still delegated); the
  // wake recovery OBSERVES (never substitutes); the deadline sweep rides
  // the SAME lifecycle (additive summary field); NO errors.
  const summary = await pg.tickOnce();
  assert.deepEqual(summary.errors, []);
  assert.equal(summary.wakesRecovered, 1);
  assert.equal(typeof summary.deadlines.interventions, "number", "the deadline sweep is wired to the gateway lifecycle (C-W06-R)");
  assert.equal(pg.ledger.list()[0].state, "b003_execution", "observe, never substitute");
  assert.equal(pg.temporal.listOccurrences()[0].occurrence.deliveryState, "event_delivered", "still recoverable — NOT concluded");
});

// ============================================================================
// 4. INTEGRATION — C-W06-R problem B: the record_outcome order
// ============================================================================

test("C-W06-R problem B: a reconstruction WRITE FAILURE leaves the wake UNFINISHED (the outcome is NOT recorded — recoverable); NO fabricated contribution", async (t) => {
  const { audits, pg } = makeRig(t, "pb-throw", "obj-cw0506-pbthrow", { journalOps: true, closeReason: "deadline_elapsed", throwAfter: true });
  const r = await pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "cw0506-pbthrow" });
  assert.match(String(r.text), /refus/i);
  assert.equal(pg.ledger.list()[0].state, "b003_execution");
  // The mission is CLOSED(deadline_elapsed) in the journal; the objective
  // is made TERMINAL (the reconstruction write FAILS — PO-7).
  pg.objectives.setLifecycle("obj-cw0506-pbthrow", "cancelled", "test: the reconstruction write failure");
  const summary = await pg.tickOnce();
  assert.deepEqual(summary.errors, []);
  // The reconstruction FAILED => the outcome is NOT recorded => the wake
  // stays UNFINISHED (the next sweep retries the SAME identity — the work
  // REMAINS RECOVERABLE — C-W06-R problem B).
  assert.equal(pg.ledger.list()[0].state, "b003_execution", "the wake stays UNFINISHED (recoverable)");
  assert.equal(pg.ledger.getUnfinished().length, 1);
  assert.equal(pg.objectives.getContributions("obj-cw0506-pbthrow").length, 0, "NO fabricated contribution");
  const failed = audits.filter((x) => x.event === "presence.recovery.reconstruct_failed");
  assert.equal(failed.length, 1);
  assert.match(String(failed[0].meta.detail ?? ""), /NOT recorded/);
});

test("C-W06-R problem B (success path): the reconstruction precedes the persistence — the DERIVED 'failed' contribution is recorded, the wake closes, and a SECOND tick completes the occurrence + the fan-out", async (t) => {
  const { audits, pg } = makeRig(t, "pb-ok", "obj-cw0506-pbok", { journalOps: true, closeReason: "deadline_elapsed", throwAfter: true });
  await pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "cw0506-pbok" });
  assert.equal(pg.ledger.list()[0].state, "b003_execution");
  // Tick 1: the recovery classifies record_outcome (the mission reached
  // the terminal state) => the reconstruction derives 'failed' from the
  // AUTHORITATIVE evidence (CLOSED + deadline_elapsed) => the outcome is
  // persisted AFTER (the C-W06-R order).
  const s1 = await pg.tickOnce();
  assert.deepEqual(s1.errors, []);
  const contribs = pg.objectives.getContributions("obj-cw0506-pbok");
  assert.equal(contribs.length, 1);
  assert.equal(contribs[0].outcome, "failed", "the reconstruction records the DERIVED outcome (a bare CLOSED is NOT 'succeeded')");
  assert.equal(pg.ledger.list()[0].state, "outcome_recorded", "the outcome is persisted AFTER the reconstruction");
  assert.ok(audits.some((x) => x.event === "presence.recovery.contribution_reconstructed" && x.meta.recorded === 1));
  // Tick 2: the sweep retry now sees the RESOLVED wake => the occurrence
  // completes + the fan-out consumption is marked (the responsibility
  // transfer closed — recoverable end to end).
  const s2 = await pg.tickOnce();
  assert.deepEqual(s2.errors, []);
  const occ = pg.temporal.listOccurrences()[0].occurrence;
  assert.equal(occ.deliveryState, "processing_completed");
  assert.equal(pg.eventLog.isEventConsumed(occ.eventId), true);
});

// ============================================================================
// 5. INTEGRATION — the writer-lock release rides the gateway lifecycle
// ============================================================================

test("C-W06-R: close() releases the presence writer lock (the gateway stop() wiring) — idempotent, audited", async (t) => {
  const { audits, pg } = makeRig(t, "close", "obj-cw0506-close", { journalOps: true, closeReason: "completed", throwAfter: false });
  await pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "cw0506-close" });
  const lockPath = join(dirname(pg.eventLog.logPath), "presence-events.lock");
  // The fire opened the exclusive writer lock (the event is durable).
  assert.equal(existsSync(lockPath), true, "the writer lock is held while the gateway runs");
  pg.close();
  assert.equal(existsSync(lockPath), false, "close() releases the writer lock (a stopped gateway NEVER leaves a held lock behind)");
  pg.close(); // idempotent
  assert.ok(audits.some((x) => x.event === "presence.closed"), "the release is audited");
});