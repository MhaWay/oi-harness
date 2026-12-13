// ============================================================================
// c-w01r-unified-admission.test.ts — C-W01-R (GPT REV-C-001-06 residual,
// P0_UNIFIED_GOVERNED_PIPELINE): schedule, initiative and recovery fires
// CONVERGE on the SAME governed admission path — the Attention Scheduler's
// admit() gate (ONE implementation; emit() delegates to it) with the
// SHARED admission accounting (recordAdmission). A gate refusal is a
// structured refusal with ZERO model calls (C-N02); an admitted fire keeps
// the ORIGINAL identities, watch, objective and reservations (the
// ledger.reserve -> processWake -> #runVerdict chain is UNCHANGED).
//
// WHAT IS PROVEN HERE
//   1. UNIT: admit()/recordAdmission() preserve the emit() gate semantics
//      (unknown watch -> refused_remit; dedup -> coalesced with the
//      ORIGINAL wake identity; budget -> refused_budget) and emit()
//      delegates to the SAME gate (no fork).
//   2. INTEGRATION (converged schedule fire): the fire configures the
//      shared watch, passes the gate, is accounted in the SAME per-watch
//      counters (getBoundsState().wakesUsed), evaluates ONCE, chats
//      EXACTLY ONCE with the FULL durable hook, and the occurrence
//      completes only AFTER the durable resolution.
//   3. INTEGRATION (suspended watch): the refusal happens at the SHARED
//      gate BEFORE the ledger reserve and ANY model call — ZERO
//      evaluation, ZERO chat; the occurrence stays durable for the EI-8
//      recovery sweep (never lost).
//   4. INTEGRATION (replay): a replayed fire with the SAME occurrence
//      identity passes the shared gate and is refused as a repeat by the
//      ledger identity probe (the AUTHORITATIVE identity store) — ZERO
//      additional model calls, ZERO additional budget, the ORIGINAL
//      reservation stands (the c-w08 replay mechanism PRESERVED).
//
// The rig mirrors c-w08-integrated-witness (the ONLY fakes: the PROVIDER
// at the model seam and the CONTROLLED TRANSPORT at the device boundary;
// the units under test are NEVER mocked). Node --experimental-strip-types:
// NO enums / NO namespaces / NO parameter properties. Additive file:
// frozen files are NEVER touched; existing assertions are NEVER modified.
// ============================================================================

import test from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { GrantsStore } from "@o-harness/core";
import { PresenceGateway } from "../src/presence-gateway.ts";
import { PresenceAttentionScheduler } from "../src/presence-attention-scheduler.ts";
import { requireFullDurableHook } from "../src/core/durable-kernel.ts";
import type { DurableBoundaryHook } from "../src/core/durable-kernel.ts";
import type { EvaluationProvider, EvaluationProviderInput, EvaluationProviderOutput } from "../src/presence-control-plane.ts";
import { ControlledTransport, tmpDir } from "./int-c-controlled-transport.ts";

/** The fixed clock: deterministic occurrence/wake/mission identities. */
const T0 = 1_700_000_000_000;

/** R-5: the mission's OWN ABSOLUTE deadline must be in the REAL future
 *  (the frozen journal refuses a dispatch once the wall clock passes the
 *  deadline — RC-3). The fixed T0 clock keeps the IDENTITIES deterministic;
 *  the kernel deadline is a real absolute bound (1h margin, c-w08 rig). */
function realFutureDeadline(): number {
  return Math.max(3_600_000, Date.now() - T0 + 3_600_000);
}

/** Scripted tool-less evaluator at the PROVIDER boundary (the ONLY model
 *  fake — INT-C discipline). Returns an ACT_PROPOSAL bound to the given
 *  objective + effect (contract f4f660e proposedEffects). */
function actProvider(task: string, objectiveId: string | undefined, effectRef: string): EvaluationProvider & { calls: number } {
  const provider = {
    calls: 0,
    async evaluate(input: EvaluationProviderInput): Promise<EvaluationProviderOutput> {
      provider.calls += 1;
      return {
        schemaVersion: "evaluation-result-v1",
        kind: "ACT_PROPOSAL",
        reason: "the scheduled condition warrants the mission (C-W01-R script)",
        wakeId: input.wakeId,
        proposedMission: {
          task,
          ...(objectiveId !== undefined ? { objectiveId } : {}),
          effort: "low",
          proposedEffects: [effectRef],
        },
        evaluatedAt: T0,
      };
    },
  };
  return provider;
}

/** The witness chat seam (c-w08 rig, reused UNCHANGED in shape): drives the
 *  REAL kernel lifecycle through the REAL per-invocation durable hook and
 *  hands the mutating effect to the CONTROLLED TRANSPORT at the dispatch
 *  boundary (write-ahead: commitElementary -> frozen journal -> transport). */
function witnessChatSeam(transport: ControlledTransport, effectRef: string, calls: Array<{ sessionId: string; message: string; principalId?: string; hookFull: boolean }>) {
  return async (sessionId: string, message: string, opts?: { principalId?: string; durableHook?: DurableBoundaryHook }): Promise<{ text: string }> => {
    const hook = opts?.durableHook;
    let hookFull = false;
    if (hook) {
      try {
        requireFullDurableHook(hook);
        hookFull = true;
      } catch {
        hookFull = false;
      }
    }
    calls.push({ sessionId: String(sessionId), message: String(message), principalId: opts?.principalId, hookFull });
    if (!hook) throw new Error("C-W01-R witness: the governed chat arrived WITHOUT the per-invocation durable hook (B3-1 violated)");
    // The REAL mission lifecycle through the REAL kernel (B002-W02/W05):
    hook.openMission({ principalId: opts?.principalId, sessionId });
    hook.commitPreActivityBudget("governed mission: apply the mutating effect");
    const m = /\[governed mission ([^\]]+)\]/.exec(message);
    const missionId = m ? m[1] : "unknown-mission";
    // BOUNDARY 1 — the write-ahead dispatch intent (frozen journal).
    const commit = hook.commitElementary({
      step: 1,
      elemIndex: 0,
      toolName: "fs.write",
      args: { zone: "A", action: "valve-open" },
      effectClass: "idempotent",
      capability: "fs.write",
      deviceId: "local",
      target: "zone-A",
    });
    assert.equal(commit.ok, true, "the write-ahead dispatch boundary must commit: " + (commit.ok ? "" : String((commit as { reason?: string }).reason)));
    // THE dispatch boundary hands the MUTATING effect to the CONTROLLED
    // TRANSPORT (the test-only transport adapter — the ONLY effect sink).
    transport.recordEffect({
      missionId,
      effectRef,
      effectClass: "idempotent",
      detail: "zone A valve opened (controlled transport, C-W01-R witness)",
    });
    // BOUNDARY 2 — transport settlement the moment the transport returns:
    hook.settleTransport({ dispatchKey: (commit as { dispatchKey: string }).dispatchKey, outcome: "ok" });
    hook.closeMission("completed");
    return { text: "valve opened" };
  };
}

/** The shared rig (c-w08 construction, UNCHANGED in shape): grants +
 *  principal policy ceiling + owner standing authorizations + the scripted
 *  provider + the witness chat seam + the controlled transport. */
function makeRig(t: { after(fn: () => void): void }, name: string, objectiveId: string) {
  const dir = tmpDir("oi-cw01-" + name + "-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const effectRef = "effect:" + name + "-valve";
  const transport = new ControlledTransport({ stateDir: join(dir, "transport"), transportId: "cw01-" + name });
  const provider = actProvider("irrigate zone A", objectiveId, effectRef);
  const calls: Array<{ sessionId: string; message: string; principalId?: string; hookFull: boolean }> = [];
  const grants = new GrantsStore(join(dir, "grants"));
  grants.grant("local", "fs.write");
  const pg = new PresenceGateway({
    missionEnvelope: { inferences: 8 },
    dataDir: dir,
    grants,
    chat: witnessChatSeam(transport, effectRef, calls),
    evaluationProvider: provider,
    // AU-4/AU-5 provisioning: the granted tool ("fs.write") is ALSO the
    // owner's persisted standing authorization (AU-4 source) and the
    // principal policy ceiling (AU-5) — a COHERENT non-empty intersection.
    principalPolicy: ["fs.write"],
    ownerAuthorizations: ["fs.write"],
    // C-F02-R2 (REV-C-001-10, OPTION B — adaptation DOCUMENTED): the
    // AUTHENTICATED OWNER (host-wired identity) drives the launch
    // ownership axis — the service-titled objective WITHOUT a matching
    // logical binding is REFUSED (the hybrid exception is FORBIDDEN).
    ownerPrincipalId: "owner-cw01",
    // C-F02 (REV-C-001-07): the EXPLICIT action scope for this rig's
    // watch (jobId "cw01-<name>" => scheduleId "rpc-cw01-<name>").
    watchActionScopes: { ["sched:rpc-cw01-" + name]: ["fs.write"] },
    missionDeadlineMs: realFutureDeadline(),
    developmentOnly: true,
    now: () => T0,
  });
  // C-F02-R2: the logical-owner binding (the technical ownerPrincipalId
  // — the B-003 stamp / the frozen bookend filter — stays UNCHANGED).
  pg.objectives.createObjective({ objectiveId, goal: "keep zone A watered", ownerPrincipalId: pg.principalId, logicalOwnerPrincipalId: "owner-cw01", governed: true });
  return { dir, effectRef, transport, provider, calls, pg };
}

// ============================================================================
// 1. UNIT — admit()/recordAdmission() ARE the emit() gate (ONE gate)
// ============================================================================

test("C-W01-R unit: admit()/recordAdmission() preserve the emit() gate semantics — dedup/coalescence/budget/PO-7/suspension, ONE implementation (no fork)", () => {
  const dir = tmpDir("oi-cw01-unit-");
  try {
    const sched = new PresenceAttentionScheduler({ stateDir: join(dir, "attention"), now: () => T0 });
    sched.configureWatch({ watchId: "w1", ownerPrincipalId: "owner-1", remit: ["scheduled"], governed: true, bounds: { wakesPerDay: 2, cooldownMs: 0 } });
    // Unknown watch => refused_remit (BI-3: no owner-declared remit).
    assert.equal(sched.admit({ watchId: "wX", kind: "schedule.fire" }).outcome, "refused_remit");
    // Admitted (kind + payload match the owner-declared remit keyword).
    const a1 = sched.admit({ watchId: "w1", kind: "schedule.fire", payload: { scheduledAt: T0 }, dedupKey: "dk1" });
    assert.equal(a1.admitted, true);
    // recordAdmission consumes the SHARED accounting (the same counters
    // emit()'s commit uses — ONE implementation).
    sched.recordAdmission({ watchId: "w1", dedupKey: "dk1", wakeId: "wake-x" });
    assert.equal(sched.getBoundsState("w1").wakesUsed, 1);
    // Same dedupKey => coalesced with the ORIGINAL wake identity (EI-12:
    // the redelivery does NOT create a new action).
    const a2 = sched.admit({ watchId: "w1", kind: "schedule.fire", payload: { scheduledAt: T0 }, dedupKey: "dk1" });
    assert.equal(a2.admitted, false);
    assert.equal(a2.outcome, "coalesced");
    assert.equal(a2.wakeId, "wake-x");
    // New identity => admitted until the budget (wakesPerDay 2) is reached.
    assert.equal(sched.admit({ watchId: "w1", kind: "schedule.fire", payload: { scheduledAt: T0 }, dedupKey: "dk2" }).admitted, true);
    sched.recordAdmission({ watchId: "w1", dedupKey: "dk2", wakeId: "wake-y" });
    const a4 = sched.admit({ watchId: "w1", kind: "schedule.fire", payload: { scheduledAt: T0 }, dedupKey: "dk3" });
    assert.equal(a4.admitted, false);
    assert.equal(a4.outcome, "refused_budget");
    // emit() delegates to the SAME gate: unknown watch + coalesced replay.
    assert.equal(sched.emit({ watchId: "wX", kind: "schedule.fire" }).outcome, "refused_remit");
    assert.equal(sched.emit({ watchId: "w1", kind: "schedule.fire", payload: { scheduledAt: T0 }, dedupKey: "dk1" }).outcome, "coalesced");
    // Suspension is honored by the gate (refused_suspended) and by emit().
    assert.equal(sched.suspendWatch("w1"), true);
    assert.equal(sched.admit({ watchId: "w1", kind: "schedule.fire", payload: { scheduledAt: T0 }, dedupKey: "dk9" }).outcome, "refused_suspended");
    assert.equal(sched.emit({ watchId: "w1", kind: "schedule.fire", payload: { scheduledAt: T0 }, dedupKey: "dk9" }).outcome, "refused_suspended");
    assert.equal(sched.unsuspendWatch("w1"), true);
    // C-W01-R: recordAdmission WITHOUT dedupKey = counters only (the
    // converged wake paths — the ledger stays the AUTHORITATIVE identity
    // store; NO attention-side dedup registration => the gate replay
    // probe does NOT coalesce for those paths).
    const sched3 = new PresenceAttentionScheduler({ stateDir: join(dir, "attention3"), now: () => T0 });
    sched3.configureWatch({ watchId: "w3", ownerPrincipalId: "owner-1", remit: ["scheduled"], governed: true, bounds: { wakesPerDay: 5, cooldownMs: 0 } });
    sched3.recordAdmission({ watchId: "w3", wakeId: "wake-c1" });
    sched3.recordAdmission({ watchId: "w3", wakeId: "wake-c2" });
    assert.equal(sched3.getBoundsState("w3").wakesUsed, 2);
    assert.equal(sched3.admit({ watchId: "w3", kind: "schedule.fire", payload: { scheduledAt: T0 }, dedupKey: "anything" }).admitted, true);
    // PO-7: the watch's objective is NOT active => refused_budget.
    const sched2 = new PresenceAttentionScheduler({
      stateDir: join(dir, "attention2"),
      now: () => T0,
      objectives: { get: () => ({ lifecycle: "completed" }) },
    });
    sched2.configureWatch({ watchId: "w2", ownerPrincipalId: "owner-1", remit: ["scheduled"], governed: true, bounds: { wakesPerDay: 5, cooldownMs: 0 }, objectiveId: "obj-x" });
    const a5 = sched2.admit({ watchId: "w2", kind: "schedule.fire", payload: { scheduledAt: T0 }, dedupKey: "dk" });
    assert.equal(a5.admitted, false);
    assert.equal(a5.outcome, "refused_budget");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// 2. INTEGRATION — the converged schedule fire runs the SHARED admission
// ============================================================================

test("C-W01-R: the converged schedule fire runs the SHARED admission — the SAME per-watch accounting (wakesUsed), ONE evaluation, the governed chat EXACTLY ONCE, the occurrence completes AFTER the durable resolution", async (t) => {
  const { effectRef, transport, provider, calls, pg } = makeRig(t, "ok", "obj-cw01-ok");
  const WATCH = "sched:rpc-cw01-ok";
  // Before the fire the converged watch is NOT configured (the gate step
  // configures it — idempotent, governed, remit-limited).
  assert.equal(pg.attention.getWatch(WATCH), undefined);
  const r = await pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "cw01-ok" });
  assert.equal(r.text, "valve opened", "the governed fire delivers the mission text");
  // ONE evaluation, ONE governed chat WITH the FULL durable hook.
  assert.equal(provider.calls, 1, "exactly ONE evaluation inference");
  assert.equal(calls.length, 1, "exactly ONE chat invocation");
  assert.equal(calls[0].hookFull, true, "the chat arrived WITH the full per-invocation durable hook (B3-1)");
  // The SHARED admission accounting RECORDED the fire (ONE implementation:
  // recordAdmission — the same counters the native emit() commit uses).
  const w = pg.attention.getWatch(WATCH);
  assert.ok(w, "the converged watch is configured by the gate step");
  assert.equal(w.governed, true, "the converged watch is governed (never downgraded)");
  assert.equal(pg.attention.getBoundsState(WATCH).wakesUsed, 1, "the fire consumed the shared per-watch budget ONCE");
  // The occurrence completes only AFTER the durable resolution (C-W06).
  const occs = pg.temporal.listOccurrences();
  assert.equal(occs.length, 1);
  assert.equal(occs[0].occurrence.deliveryState, "processing_completed");
  // The mutating effect crossed the controlled transport EXACTLY ONCE.
  assert.equal(transport.effectCount(effectRef), 1, "the effect was received EXACTLY ONCE by the controlled transport");
});

// ============================================================================
// 3. INTEGRATION — a suspended watch refuses at the SHARED gate: ZERO
//    model calls, the occurrence stays durable for the EI-8 recovery sweep
// ============================================================================

test("C-W01-R: a SUSPENDED watch refuses the converged schedule fire at the SHARED gate — ZERO evaluation, ZERO chat (C-N02); the occurrence stays durable for the EI-8 recovery sweep", async (t) => {
  const { provider, calls, pg } = makeRig(t, "susp", "obj-cw01-susp");
  const WATCH = "sched:rpc-cw01-susp";
  // Operator suspension BEFORE the fire (runtime state; configureWatch —
  // which the gate step runs — NEVER resets it: TS-9 no downgrade).
  assert.equal(pg.attention.suspendWatch(WATCH), true);
  const r = await pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "cw01-susp" });
  // ZERO model calls: the gate refusal happens BEFORE the ledger reserve,
  // the evaluation AND the chat (C-N02: the deterministic pre-filter IS
  // the significance check).
  assert.equal(provider.calls, 0, "the gate refusal happens BEFORE any evaluation — ZERO model calls");
  assert.equal(calls.length, 0, "ZERO chat invocations");
  assert.match(String(r.text), /refusal \(gate\)/, "the refusal is structured (stage gate)");
  assert.match(String(r.text), /refused_suspended/, "the refusal names the gate outcome");
  // The occurrence stays durable (event_delivered) for the EI-8 recovery
  // sweep — a gate refusal NEVER loses the occurrence.
  const occs = pg.temporal.listOccurrences();
  assert.equal(occs.length, 1);
  assert.equal(occs[0].occurrence.deliveryState, "event_delivered");
  // The shared accounting was NOT consumed (the refusal happened before
  // the ledger reserve + recordAdmission).
  assert.equal(pg.attention.getBoundsState(WATCH).wakesUsed, 0);
});

// ============================================================================
// 4. INTEGRATION — a REPLAYED fire with the SAME occurrence identity passes
//    the shared gate and is refused as a repeat by the ledger identity
//    probe (the AUTHORITATIVE identity store — EI-12 idempotence)
// ============================================================================

test("C-W01-R idempotence: a REPLAYED fire with the SAME occurrence identity is refused as a repeat — ZERO additional model calls, ZERO additional budget, the ORIGINAL reservation stands", async (t) => {
  const { provider, calls, pg } = makeRig(t, "replay", "obj-cw01-replay");
  const WATCH = "sched:rpc-cw01-replay";
  // First fire: admitted, accounted, delivered.
  const r1 = await pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "cw01-replay" });
  assert.equal(r1.text, "valve opened");
  assert.equal(provider.calls, 1);
  assert.equal(calls.length, 1);
  assert.equal(pg.attention.getBoundsState(WATCH).wakesUsed, 1);
  // Replay with the SAME identity: the fixed clock => the SAME
  // scheduleId/scheduledAt => recordOccurrenceOnly returns the SAME
  // occurrence => the SAME eventId. The fire passes the SHARED gate
  // (counters checked) and the ledger's idempotent reserve hit + stage
  // probe refuse any repeat (EI-12; the c-w08 mechanism PRESERVED).
  const r2 = await pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "cw01-replay" });
  assert.equal(provider.calls, 1, "ZERO additional evaluation (the resolved wake rejects any repeat — no model call)");
  assert.equal(calls.length, 1, "ZERO additional chat invocations");
  assert.match(String(r2.text), /refus/, "the replayed fire is a structured refusal (no new action)");
  assert.equal(pg.attention.getBoundsState(WATCH).wakesUsed, 1, "the replay NEVER re-consumed the shared budget (the ORIGINAL reservation stands)");
  // The occurrence bookend keeps the ORIGINAL wake identity (idempotent).
  const occs = pg.temporal.listOccurrences();
  assert.equal(occs.length, 1);
  assert.equal(occs[0].occurrence.deliveryState, "processing_completed");
});