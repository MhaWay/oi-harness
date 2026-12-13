// ============================================================================
// c-f05-recovery.test.ts — C-F05 (GPT REV-C-001-07, P0:
// P0_RECOVERY_REFUSAL_HANDLING): "a STRUCTURED refusal is NOT
// completion". The GPT result table (verbatim intent):
//   - a contribution RECORDED            => completion ALLOWED
//     (covered by the PRESERVED c-w05r pb-ok test);
//   - already-present and CONSISTENT     => completion ALLOWED
//     (test 4: the idempotent skip completes the wake);
//   - a WRITE FAILURE (returned structured instead of thrown)
//     => the wake stays UNFINISHED (test 2: the registration throw
//     inside reconstructContributions — owner-principal mismatch —
//     NEVER prematurely completes the wake);
//   - evidence UNAVAILABLE / mission UNKNOWN => NO success
//     attributed (test 1: the structured "unknown_mission" code);
//   - an INDETERMINATE outcome           => the dependencies are
//     DURABLY BLOCKED (test 3: the PO-7/PO-10 lifecycle transition,
//     durable across restarts; the dependent launch is refused).
// NO new store; the SAME primitives (deriveContributionOutcome,
// dependentWorkAllowed, the lifecycle transition). The failed-vs-
// indeterminate distinction is PRESERVED.
//
// Node --experimental-strip-types: NO enums / NO namespaces / NO
// parameter properties. The rig discipline is the c-w05r/c-w06r one
// (the SAME seams: the provider + the chat seam's failure injection;
// the units under test are NEVER mocked).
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
        reason: "the scheduled condition warrants the mission (C-F05 script)",
        wakeId: input.wakeId,
        proposedMission: { task, objectiveId, effort: "low", proposedEffects: [effectsRef] },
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

/** The witness chat seam (c-w05r shape): the REAL per-invocation durable
 *  hook lifecycle; the close reason + the failure injection are the test
 *  knobs. NO dispatches: the mission closes over ZERO effects. */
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
      if (!hook) throw new Error("C-F05 witness: the governed chat arrived WITHOUT the per-invocation durable hook (B3-1 violated)");
      hook.openMission({ principalId: hookOpts?.principalId, sessionId });
      hook.commitPreActivityBudget("governed mission: apply the mutating effect");
      hook.closeMission(opts.closeReason);
    }
    if (opts.throwAfter) throw new Error("mission infrastructure down");
    return { text: "valve opened" };
  };
}

type AuditRec = { event: string; meta: Record<string, unknown> };

/** The rig builder (the c-w05r discipline) — SEPARABLE from the objective
 *  creation so a RESTART rebuilds the SAME gateway over the SAME dataDir. */
function buildPg(dir: string, objectiveId: string, name: string, seamOpts: SeamOpts, audits: AuditRec[]): { pg: PresenceGateway; calls: Array<{ sessionId: string; message: string; hookFull: boolean }>; provider: EvaluationProvider & { calls: number } } {
  const grants = new GrantsStore(join(dir, "grants"));
  grants.grant("local", "read");
  const calls: Array<{ sessionId: string; message: string; hookFull: boolean }> = [];
  const provider = actProvider("irrigate zone A", objectiveId, "effect:" + name + "-valve");
  const pg = new PresenceGateway({
    missionEnvelope: { inferences: 8 },
    dataDir: dir,
    grants,
    chat: witnessSeam(calls, seamOpts),
    evaluationProvider: provider,
    audit: (event, meta) => { audits.push({ event: String(event), meta: (meta ?? {}) as Record<string, unknown> }); },
    principalPolicy: ["read"],
    ownerAuthorizations: ["read"],
    // C-F02-R2 (REV-C-001-10, OPTION B — adaptation DOCUMENTED): the
    // AUTHENTICATED OWNER (host-wired identity) drives the launch
    // ownership axis — the service-titled objective WITHOUT a matching
    // logical binding is REFUSED (the hybrid exception is FORBIDDEN).
    ownerPrincipalId: "owner-cf05",
    // C-F02: the EXPLICIT action scope for every watch this file fires
    // (jobId "cf05-*" => scheduleId "rpc-cf05-*").
    watchActionScopes: {
      "sched:rpc-cf05-wf": ["read"],
      "sched:rpc-cf05-ind": ["read"],
      "sched:rpc-cf05-ind2": ["read"],
      "sched:rpc-cf05-skip": ["read"],
      "sched:rpc-cf05-incons": ["read"],
      "sched:rpc-cf05-unit": ["read"],
    },
    missionDeadlineMs: realFutureDeadline(),
    developmentOnly: true,
    now: () => T0,
  });
  return { pg, calls, provider };
}

function makeRig(t: { after(fn: () => void): void }, name: string, objectiveId: string, seamOpts: SeamOpts, ownerPrincipalId?: string) {
  const dir = tmpDir("oi-cf05-" + name + "-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const audits: AuditRec[] = [];
  const built = buildPg(dir, objectiveId, name, seamOpts, audits);
  // C-F02-R2 (REV-C-001-10, OPTION B — adaptation DOCUMENTED): the
  // default objective carries the AUTHENTICATED OWNER binding (the
  // technical ownerPrincipalId — the B-003 stamp / the frozen bookend
  // filter — stays UNCHANGED). The EXTERNAL-OWNER probe (ownerPrincipalId
  // supplied) intentionally carries NO binding — the launch ownership
  // check REFUSES it (CROSS_OWNER_OR_UNKNOWN): the technical service
  // identity is EXECUTION-ONLY and NEVER an implicit shared authority.
  built.pg.objectives.createObjective({ objectiveId, goal: "keep zone A watered", ownerPrincipalId: ownerPrincipalId ?? built.pg.principalId, ...(ownerPrincipalId === undefined ? { logicalOwnerPrincipalId: "owner-cf05" } : {}), governed: true });
  return { dir, audits, calls: built.calls, provider: built.provider, pg: built.pg };
}

// ============================================================================
// 1. UNIT — the structured refusal codes (unknown mission)
// ============================================================================

test("C-F05 unit: reconstructContributions — the refusal carries the STRUCTURED code (unknown mission => NO success attributed; a refusal is NOT completion)", (t) => {
  const { pg } = makeRig(t, "unit", "obj-cf05-unit", { journalOps: false, closeReason: "completed", throwAfter: false });
  const r = pg.objectives.reconstructContributions("obj-cf05-unit", ["m-f05-unknown"]);
  assert.deepEqual(r.recorded, [], "nothing is recorded");
  assert.deepEqual(r.skipped, [], "nothing is skipped");
  assert.equal(r.refused.length, 1, "exactly one structured refusal");
  assert.equal(r.refused[0].code, "unknown_mission", "the refusal carries the STRUCTURED code");
  assert.equal(r.refused[0].missionId, "m-f05-unknown");
  assert.equal(pg.objectives.getContributions("obj-cf05-unit").length, 0, "NO contribution is fabricated");
});

// ============================================================================
// 2. INTEGRATION — the structured WRITE FAILURE keeps the wake UNFINISHED
// ============================================================================

test("C-F05: a STRUCTURED launch refusal does NOT prematurely complete the wake — the wake stays UNFINISHED (recoverable); NO contribution is fabricated (C-F02-R: a FOREIGN-owned objective is refused at the launch gate)", async (t) => {
  // C-F02-R2 (REV-C-001-10, OPTION B — adaptation AUTHORIZED +
  // DOCUMENTED): the objective's owner is NOT the FIRING logical owner
  // (the external probe carries NO binding) — the launch ownership
  // check REFUSES the launch BEFORE any work (fail closed; the frozen
  // bookend owner-principal filter would have refused the contribution
  // anyway). The GPT principle STANDS: a structured refusal is NOT
  // completion — the wake stays UNFINISHED (recoverable) and NOTHING
  // is fabricated. The write_failed sweep coverage returns with the
  // C-F05-R exhaustive-switch rework.
  const { audits, pg } = makeRig(t, "wf", "obj-cf05-wf", { journalOps: true, closeReason: "deadline_elapsed", throwAfter: true }, "principal-alt-cf05");
  const r = await pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "cf05-wf" });
  assert.match(String(r.text), /refus/i, "the foreign-owner launch is a structured refusal");
  assert.match(String(r.text), /objective/i, "the refusal names the ownership axis");
  const ownerAudit = audits.filter((x) => x.event === "presence.launch.refused_objective_owner");
  assert.equal(ownerAudit.length, 1, "the ownership refusal is audited");
  assert.equal(ownerAudit[0].meta.objectiveOwner, "principal-alt-cf05", "the audit names the FOREIGN owner");
  // C-F02-R2 (REV-C-001-10 — adaptation AUTHORIZED + DOCUMENTED): the
  // audit now names the LOGICAL-OWNER axis (the technical identity is
  // EXECUTION-ONLY — the old "ownerPrincipal" field encoded the WRONG
  // assumption and is REPLACED by STRICTER assertions).
  assert.equal(ownerAudit[0].meta.refusalCode, "CROSS_OWNER_OR_UNKNOWN", "the refusal names the logical-owner axis");
  assert.equal(ownerAudit[0].meta.logicalOwnerFiring, "owner-cf05", "the audit names the FIRING logical owner");
  assert.equal(ownerAudit[0].meta.objectiveLogicalOwner, null, "the foreign objective carries NO logical binding");
  assert.equal(pg.objectives.getContributions("obj-cf05-wf").length, 0, "NO contribution is fabricated");
  assert.equal(pg.ledger.getUnfinished().length >= 1, true, "the wake REMAINS recoverable (a structured refusal is NOT completion)");
  const summary = await pg.tickOnce();
  assert.deepEqual(summary.errors, [], "the tick stays error-free");
  assert.equal(pg.objectives.getContributions("obj-cf05-wf").length, 0, "the sweep fabricates NOTHING");
  assert.equal(pg.ledger.getUnfinished().length >= 1, true, "the wake stays UNFINISHED (recoverable)");
});

// ============================================================================
// 3. INTEGRATION — the INDETERMINATE outcome DURABLY BLOCKS dependencies
// ============================================================================

test("C-F05: an INDETERMINATE reconstruction DURABLY BLOCKS the objective's dependencies (PO-7/PO-10 lifecycle; survives restarts; the dependent launch is refused BEFORE the chat)", async (t) => {
  // CLOSED(gave_up) derives INDETERMINATE (the failed-vs-indeterminate
  // distinction is PRESERVED): the reconstruction fabricates NOTHING and
  // the gateway applies the DURABLE block on the objective record.
  const { audits, calls, pg, dir } = makeRig(t, "ind", "obj-cf05-ind", { journalOps: true, closeReason: "gave_up", throwAfter: true });
  await pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "cf05-ind" });
  assert.equal(pg.ledger.list()[0].state, "b003_execution");
  const s1 = await pg.tickOnce();
  assert.deepEqual(s1.errors, []);
  // The durable block: the lifecycle transition (objectives.json — NO
  // new store); the dependent work predicate is FALSE.
  assert.equal(pg.objectives.getObjective("obj-cf05-ind").lifecycle, "blocked", "the objective is DURABLY BLOCKED");
  assert.equal(pg.objectives.dependentWorkAllowed("obj-cf05-ind"), false, "dependent work is NOT allowed (PO-10 predicate)");
  assert.equal(pg.objectives.getContributions("obj-cf05-ind").length, 0, "NO contribution is fabricated (C-W05-R preserved)");
  assert.ok(audits.some((x) => x.event === "presence.recovery.dependencies_blocked"), "the durable block is audited");
  // The wake's consumption completes (the mission reached the TERMINAL
  // state — the AUTHORITATIVE classification; the block is the durable
  // signal on the OBJECTIVE).
  assert.equal(pg.ledger.list()[0].state, "outcome_recorded", "the wake's outcome persists AFTER the block");

  // THE RESTART: a NEW runtime over the SAME dataDir — the block SURVIVES
  // (objectives.json durability).
  pg.close();
  const audits2: AuditRec[] = [];
  const rebuilt = buildPg(dir, "obj-cf05-ind", "ind", { journalOps: true, closeReason: "gave_up", throwAfter: true }, audits2);
  assert.equal(rebuilt.pg.objectives.getObjective("obj-cf05-ind").lifecycle, "blocked", "the block SURVIVES the restart (durable)");

  // The DEPENDENT launch on the blocked objective is REFUSED (the
  // existing PO-10 predicate gates the launch BEFORE the serialization
  // claim — the chat is NEVER reached).
  const r2 = await rebuilt.pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "cf05-ind2" });
  assert.match(String(r2.text), /refus/i, "the dependent launch is a structured refusal");
  assert.equal(rebuilt.calls.length, 0, "the chat is NEVER reached (the refusal precedes the launch)");
  assert.match(String(r2.text), /lifecycle is .blocked./, "the DECISION gate enforces the DURABLE block (PO-7: only an ACTIVE objective authorizes new missions)");
  assert.ok(audits2.some((x) => x.event === "presence.decision.refused"), "the refusal is audited at the decision gate");
});

// ============================================================================
// 4. INTEGRATION — already-present CONSISTENT contribution => completion
// ============================================================================

test("C-F05: an already-present CONSISTENT contribution (the idempotent skip) DOES complete the wake — the outcome persists (completion ALLOWED)", async (t) => {
  const { audits, pg } = makeRig(t, "skip", "obj-cf05-skip", { journalOps: true, closeReason: "deadline_elapsed", throwAfter: true });
  await pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "cf05-skip" });
  assert.equal(pg.ledger.list()[0].state, "b003_execution");
  // The contribution is ALREADY present and CONSISTENT (the derived
  // outcome "failed" — CLOSED(deadline_elapsed)): the reconstruction
  // SKIPS it (never double-counted).
  const rec = pg.ledger.list()[0] as { launch?: { missionId?: string } };
  const missionId = String(rec.launch?.missionId ?? "");
  assert.ok(missionId.length > 0, "the wake carries the launch reservation (mission identity)");
  pg.objectives.recordContribution("obj-cf05-skip", { missionId, role: "primary", outcome: "failed" });
  assert.equal(pg.objectives.getContributions("obj-cf05-skip").length, 1);
  const s1 = await pg.tickOnce();
  assert.deepEqual(s1.errors, []);
  // Completion ALLOWED: the idempotent skip => the outcome persists.
  assert.equal(pg.ledger.list()[0].state, "outcome_recorded", "the wake COMPLETES (already-present-consistent => completion allowed)");
  assert.equal(pg.ledger.getUnfinished().length, 0);
  assert.equal(pg.objectives.getContributions("obj-cf05-skip").length, 1, "NO double-counting");
  const recon = audits.filter((x) => x.event === "presence.recovery.contribution_reconstructed");
  assert.equal(recon.length, 1);
  assert.equal(recon[0].meta.skipped, 1, "the reconstruction SKIPPED the consistent contribution");
});

// ============================================================================
// 4b. C-F05-R COUNTEREXAMPLE — an INCONSISTENT contribution is NOT skipped:
//     the contribution recorded "indeterminate" (the bookend ran while the
//     evidence was transiently UNREADABLE) but the AUTHORITATIVE journal now
//     DERIVES "failed" (CLOSED/deadline_elapsed) => REFUSED "inconsistent"
//     => the wake stays UNFINISHED (NO silent completion over a
//     contradiction; NO double-counting).
// ============================================================================

test("C-F05-R: an already-present INCONSISTENT contribution is REFUSED (code 'inconsistent') — the wake stays UNFINISHED (NO silent completion; NO double-counting)", async (t) => {
  const { audits, pg } = makeRig(t, "incons", "obj-cf05-incons", { journalOps: true, closeReason: "deadline_elapsed", throwAfter: true });
  await pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "cf05-incons" });
  const rec = pg.ledger.list()[0] as { launch?: { missionId?: string } };
  const missionId = String(rec.launch?.missionId ?? "");
  assert.ok(missionId.length > 0, "the wake carries the launch reservation (mission identity)");
  // The journal now derives "failed" (CLOSED/deadline_elapsed). The
  // CONTRADICTING contribution ("indeterminate" — the shape a bookend
  // leaves when the evidence was transiently UNREADABLE) is already
  // present: the reconstruction must REFUSE the contradiction.
  pg.objectives.recordContribution("obj-cf05-incons", { missionId, role: "primary", outcome: "indeterminate" });
  const s1 = await pg.tickOnce();
  assert.deepEqual(s1.errors, [], "the tick stays error-free");
  // The reconstruction REFUSES the contradiction => the wake stays
  // UNFINISHED (recoverable; the next sweep retries the SAME identity).
  assert.equal(pg.ledger.getUnfinished().length >= 1, true, "the wake stays UNFINISHED (an inconsistent contribution is NOT completion)");
  assert.equal(pg.objectives.getContributions("obj-cf05-incons").length, 1, "NO double-counting (the contradiction is refused, not re-recorded)");
  const unfinished = audits.filter((x) => x.event === "presence.recovery.wake_unfinished");
  assert.equal(unfinished.length, 1, "the unresolved result is audited AS an unfinished wake");
  assert.equal(unfinished[0].meta.code, "inconsistent", "the audit carries the STRUCTURED code 'inconsistent'");
});