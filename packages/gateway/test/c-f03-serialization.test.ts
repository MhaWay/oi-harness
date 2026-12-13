// ============================================================================
// c-f03-serialization.test.ts — C-F03 (GPT REV-C-001-07):
//   ONE ACTIVE MUTATING MISSION PER OBJECTIVE — durable ownership +
//   refusal of the subsequent launches under uncertainty.
//
//   GPT scenario: "two concurrent missions on the same objective, before
//   the first records its contribution. An empty contribution registry
//   does NOT prove the absence of prior/concurrent work." The
//   conservative solution: the CLAIM is the authority — persisted with
//   the objective (objectives.json), held by the wake, released ONLY by
//   a recorded non-indeterminate resolution (the gateway bookend);
//   routeAct/kernel-stage refusals (the mission NEVER opened) and a
//   REFUSED reservation (ZERO provider requests) release it; an
//   uncertain chat failure KEEPS it (the EI-8 sweep owns the wake).
//
//   Node --experimental-strip-types: NO enums / NO namespaces / NO
//   parameter properties. Additive file: frozen files are NEVER touched;
//   existing assertions are NEVER modified. The ONLY fakes: the PROVIDER
//   (model seam) and the chat seam — the units under test are NEVER
//   mocked.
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
import { tmpDir as tmpDirSafe } from "./int-c-controlled-transport.ts";

/** The fixed clock: deterministic occurrence/wake/mission identities. */
const T0 = 1_700_000_000_000;
/** The probe objective (C-F03: ONE mutating mission at a time). */
const OBJ = "obj-cf03";

/** R-5: the mission's OWN ABSOLUTE deadline must be in the REAL future. */
function realFutureDeadline(): number {
  return Math.max(3_600_000, Date.now() - T0 + 3_600_000);
}

/** Scripted tool-less evaluator at the PROVIDER boundary (the ONLY model
 *  fake — INT-C discipline): every fire proposes the SAME mutating effect
 *  on the SAME objective. */
function actProvider(task: string, objectiveId: string, effectsRef: string): EvaluationProvider & { calls: number } {
  const provider = {
    calls: 0,
    async evaluate(input: EvaluationProviderInput): Promise<EvaluationProviderOutput> {
      provider.calls += 1;
      return {
        schemaVersion: "evaluation-result-v1",
        kind: "ACT_PROPOSAL",
        reason: "the scheduled condition warrants the mission (C-F03 script)",
        wakeId: input.wakeId,
        proposedMission: { task, objectiveId, effort: "low", proposedEffects: [effectsRef] },
        evaluatedAt: T0,
      };
    },
  };
  return provider;
}

type SeamMode = "hold-throw" | "resolve";

/** The chat seam: "resolve" opens + closes the mission (the recorded
 *  resolution); "hold-throw" opens the mission and FAILS (the uncertain
 *  launch — the contribution is NEVER recorded; the claim STAYS). */
function witnessSeam(calls: string[], mode: SeamMode) {
  return async (sessionId: string, message: string, hookOpts?: { principalId?: string; durableHook?: DurableBoundaryHook }): Promise<{ text: string }> => {
    const hook = hookOpts?.durableHook;
    calls.push(String(sessionId) + ":" + String(message));
    if (!hook) throw new Error("C-F03 witness: the governed chat arrived WITHOUT the per-invocation durable hook (B3-1 violated)");
    requireFullDurableHook(hook);
    hook.openMission({ principalId: hookOpts?.principalId, sessionId });
    hook.commitPreActivityBudget("governed mission: C-F03 serialization probe");
    if (mode === "resolve") {
      hook.closeMission("completed");
      return { text: "valve opened" };
    }
    // hold-throw: the mission stays OPEN and the chat FAILS — the
    // uncertain launch (the EI-8 sweep owns the wake; the claim STAYS).
    throw new Error("C-F03 witness: simulated chat failure (mission open, unresolved)");
  };
}

/** A PresenceGateway over `dir` (the rebuild re-reads the durable stores —
 *  the REAL restart). */
function buildPg(dir: string, mode: SeamMode, calls: string[], audits: Array<{ event: string; meta: Record<string, unknown> }>): PresenceGateway {
  const grants = new GrantsStore(join(dir, "grants"));
  grants.grant("local", "fs.write");
  return new PresenceGateway({
    missionEnvelope: { inferences: 8 },
    dataDir: dir,
    grants,
    chat: witnessSeam(calls, mode),
    evaluationProvider: actProvider("irrigate zone A", OBJ, "effect:cf03-valve"),
    audit: (event, meta) => { audits.push({ event: String(event), meta: (meta ?? {}) as Record<string, unknown> }); },
    // AU-4/AU-5 coherence: the granted tool is ALSO the owner's standing
    // authorization + the principal policy ceiling; C-F02: the EXPLICIT
    // per-watch action scope (the fire jobIds cf03-1..4).
    principalPolicy: ["fs.write"],
    ownerAuthorizations: ["fs.write"],
    // C-F02-R2 (REV-C-001-10, OPTION B — adaptation DOCUMENTED): the
    // AUTHENTICATED OWNER (host-wired identity) drives the launch
    // ownership axis — the service-titled objective WITHOUT a matching
    // logical binding is REFUSED (the hybrid exception is FORBIDDEN).
    ownerPrincipalId: "owner-cf03",
    watchActionScopes: {
      "sched:rpc-cf03-1": ["fs.write"],
      "sched:rpc-cf03-2": ["fs.write"],
      "sched:rpc-cf03-3": ["fs.write"],
      "sched:rpc-cf03-4": ["fs.write"],
    },
    missionDeadlineMs: realFutureDeadline(),
    developmentOnly: true,
    now: () => T0,
  });
}

function makeRig(t: { after(fn: () => void): void }, name: string, mode: SeamMode) {
  const dir = tmpDirSafe("oi-cf03-" + name + "-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const audits: Array<{ event: string; meta: Record<string, unknown> }> = [];
  const calls: string[] = [];
  const pg = buildPg(dir, mode, calls, audits);
  // C-F02-R2: the logical-owner binding (the technical ownerPrincipalId
  // — the B-003 stamp / the frozen bookend filter — stays UNCHANGED).
  pg.objectives.createObjective({ objectiveId: OBJ, goal: "serialization probe (C-F03)", ownerPrincipalId: pg.principalId, logicalOwnerPrincipalId: "owner-cf03", governed: true });
  return { dir, audits, calls, pg };
}

// ============================================================================
// 1. INTEGRATION — two concurrent missions on the SAME objective: the
//    SECOND is refused under uncertainty; the EMPTY contribution registry
//    is NOT the proof; the ownership is DURABLE across restarts.
// ============================================================================

test("C-F03: TWO concurrent missions on the SAME objective — the SECOND is REFUSED under uncertainty; the EMPTY contribution registry is NOT the proof; the ownership is DURABLE across restarts", async (t) => {
  const rig = makeRig(t, "hold", "hold-throw");
  // fire-1: the mission OPENS and the chat FAILS (uncertain launch —
  // the contribution is NEVER recorded; the claim STAYS).
  const r1 = await rig.pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "cf03-1" });
  assert.match(String(r1.text), /refus|fail/i, "fire-1 fails (the chat failure is structured — no legacy fallback)");
  assert.equal(rig.calls.length, 1, "fire-1 reached the chat EXACTLY ONCE");
  assert.equal(rig.pg.objectives.getContributions(OBJ).length, 0, "the contribution registry is EMPTY (nothing was recorded)");
  const claim = rig.pg.objectives.activeMissionClaim(OBJ);
  assert.ok(claim, "C-F03: the durable mutating-mission claim STAYS (uncertain launch — fail closed)");

  // fire-2 (a DIFFERENT wake on the SAME objective): the claim is the
  // AUTHORITY — the empty registry NEVER proves the absence of prior/
  // concurrent work => the launch is REFUSED (serialization).
  const r2 = await rig.pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "cf03-2" });
  assert.match(String(r2.text), /refus/i, "fire-2 is REFUSED (structured refusal — no legacy fallback)");
  assert.equal(rig.audits.filter((a) => a.event === "presence.launch.refused_serialization").length, 1, "the refusal is the C-F03 serialization audit");
  assert.equal(rig.calls.length, 1, "fire-2 made ZERO chat invocations");
  assert.equal(rig.pg.objectives.getContributions(OBJ).length, 0, "the registry is STILL empty (no fabricated contribution)");

  // DURABLE OWNERSHIP ACROSS RESTART: a NEW runtime over the SAME dataDir
  // re-reads the claim — fire-3 is STILL refused by the SAME wake.
  rig.pg.close();
  const pg2 = buildPg(rig.dir, "hold-throw", [], rig.audits);
  const r3 = await pg2.governedSchedulerChat("main", "irrigate zone A", { jobId: "cf03-3" });
  assert.match(String(r3.text), /refus/i, "fire-3 across restart is STILL refused (durable ownership)");
  assert.equal(pg2.objectives.activeMissionClaim(OBJ)?.wakeId, claim?.wakeId, "the SAME wake durably owns the claim across the restart");
  pg2.close();
});

// ============================================================================
// 2. INTEGRATION — the recorded resolution RELEASES the claim: the
//    subsequent mutating mission on the SAME objective IS authorized.
// ============================================================================

test("C-F03: the recorded resolution RELEASES the claim — the SUBSEQUENT mutating mission on the SAME objective IS authorized (ownership ends with the recorded outcome)", async (t) => {
  const rig = makeRig(t, "resolve", "resolve");
  const r1 = await rig.pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "cf03-1" });
  assert.equal(r1.text, "valve opened", "fire-1 succeeds (the mission closes cleanly)");
  const contribs = rig.pg.objectives.getContributions(OBJ);
  assert.equal(contribs.length, 1, "the contribution was recorded from the journal evidence");
  assert.equal(contribs[0].outcome, "succeeded", "CLOSED(completed) => succeeded (DERIVED — no synthetic evidence)");
  assert.equal(rig.pg.objectives.activeMissionClaim(OBJ), null, "C-F03: the recorded resolution RELEASED the claim");
  // The subsequent mutating mission on the SAME objective IS authorized.
  const r2 = await rig.pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "cf03-2" });
  assert.equal(r2.text, "valve opened", "fire-2 launches (the claim is free — NOT a serialization refusal)");
  assert.equal(rig.calls.length, 2, "BOTH missions reached the chat");
  assert.equal(rig.audits.filter((a) => a.event === "presence.launch.refused_serialization").length, 0, "ZERO serialization refusals");
});

// ============================================================================
// 3. UNIT — claim/release semantics: idempotent for the SAME wake,
//    refused for a DIFFERENT wake, ownership-checked release, DURABLE
//    across restarts.
// ============================================================================

test("C-F03 unit: claim/release semantics — idempotent for the SAME wake, refused for a DIFFERENT wake, ownership-checked release, DURABLE across restarts", (t) => {
  const rig = makeRig(t, "unit", "resolve");
  const o = rig.pg.objectives;
  assert.equal(o.activeMissionClaim(OBJ), null, "free before any claim");
  assert.deepEqual(o.claimMutatingMission(OBJ, "wake-a"), { claimed: true }, "wake-a claims the slot");
  assert.deepEqual(o.claimMutatingMission(OBJ, "wake-a"), { claimed: true }, "the SAME wake re-claims (idempotent — a recovery re-fire never deadlocks)");
  assert.deepEqual(o.claimMutatingMission(OBJ, "wake-b"), { claimed: false, holder: "wake-a" }, "wake-b is REFUSED while the claim stands (durable ownership)");
  assert.equal(o.activeMissionClaim(OBJ)?.wakeId, "wake-a", "the claim carries the holder");
  assert.equal(o.releaseMutatingMission(OBJ, "wake-b"), false, "a NON-holder NEVER releases the claim");
  assert.equal(o.releaseMutatingMission(OBJ, "wake-a"), true, "the holder releases");
  assert.equal(o.activeMissionClaim(OBJ), null, "free after the release");
  // DURABLE across restarts: the claim survives the runtime lifecycle.
  assert.deepEqual(o.claimMutatingMission(OBJ, "wake-c"), { claimed: true }, "wake-c claims");
  rig.pg.close();
  const pg2 = buildPg(rig.dir, "resolve", [], rig.audits);
  assert.equal(pg2.objectives.activeMissionClaim(OBJ)?.wakeId, "wake-c", "the claim is DURABLE (objectives.json) across the restart");
  assert.equal(pg2.objectives.releaseMutatingMission(OBJ, "wake-c"), true, "the holder releases across the restart");
  assert.equal(pg2.objectives.activeMissionClaim(OBJ), null, "free after the cross-restart release");
  pg2.close();
});