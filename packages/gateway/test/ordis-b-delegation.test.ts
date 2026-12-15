// ============================================================================
// ORDIS-B DELEGATION TESTS (S-B — Tranche D / D-S2 governed delegation).
//
// Targeted acceptance evidence for S-B:
//   - CF-D01 IMMUTABLE_IDEMPOTENT_ADMISSION unit coverage: same / conflict /
//     different-principal retry classification; conservation of
//     originalTask/ownerRef/agentBindingRef/authorityCeiling/deadlineAt/
//     reservedBudget; re-admission rules (same missionId + current-authority
//     revalidation + NO deadline/budget renewal); LAUNCH_CLAIMED without the
//     durable claim refuses; MISSION_OPENED without the observed journal
//     refuses (frozen validators + store quarantine).
//   - D-CE-2: the mission reference is returned BEFORE completion.
//   - D-CE-7: crash injected in EACH main delegation window => per-table
//     behavior (D-04b / D-05a), NO auto-resume, NO blind replay.
//
// Rig discipline (mirrors the c-* tests): CONTROLLED fakes at the seams
// (launch hook / journal observation / evidence probe / audit) — the real
// runtime wiring is the lead's integration point; the semantics under test
// are THIS module's. NO conditional skips; NO synthetic success evidence
// (every outcome assertion derives from the module's durable state).
//
// Node --experimental-strip-types: NO enums / NO namespaces / NO parameter
// properties. Additive file: frozen files are NEVER touched.
// ============================================================================

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  delegationContentHash,
  validateDelegationAdmission,
  validateDelegationAdmissionTransition,
} from "@o-harness/core";
import type { DelegationAdmission, DelegationAdmissionState } from "@o-harness/core";
import { OrdisDelegation } from "../src/ordis-delegation.ts";
import type {
  GovernedLaunchProof,
  GovernedLaunchResult,
  InterventionRecord,
  JournalObservation,
  MissionEvidence,
  OrdisDelegationOptions,
} from "../src/ordis-delegation.ts";
import { computeLaunchAuthority, validateLaunchPrerequisites } from "../src/ordis-delegation.ts";

// ---------------------------------------------------------------------------
// Rig helpers
// ---------------------------------------------------------------------------

interface Rig {
  dir: string;
  deleg: OrdisDelegation;
  audits: Array<{ kind: string; data: Record<string, unknown> }>;
  interventions: InterventionRecord[];
  launchCalls: Array<{ admission: DelegationAdmission; signal: AbortSignal; proof?: GovernedLaunchProof }>;
  journalOverrides: Map<string, JournalObservation>;
  evidence: MissionEvidence;
  hookBehavior: "gate" | "ok" | "fail-uncertain" | "fail-definite";
  gateOutcome: GovernedLaunchResult;
  releaseGate: () => void;
  gatePending: () => boolean;
  principalId: string;
  ceiling: readonly string[];
  setCeiling: (c: readonly string[]) => void;
  makeDeleg: (over?: Partial<OrdisDelegationOptions>) => OrdisDelegation;
}

function makeRig(over: Partial<OrdisDelegationOptions> = {}): Rig {
  const dir = mkdtempSync(join(tmpdir(), "ordis-b-deleg-"));
  const audits: Array<{ kind: string; data: Record<string, unknown> }> = [];
  const interventions: InterventionRecord[] = [];
  const launchCalls: Array<{ admission: DelegationAdmission; signal: AbortSignal }> = [];
  const journalOverrides = new Map<string, JournalObservation>();
  let releaseGateFn: () => void = () => {};
  const gate = new Promise<void>((res) => { releaseGateFn = res; });
  let gateResolved = false;
  const rig: Rig = {
    dir,
    deleg: null as unknown as OrdisDelegation,
    audits,
    interventions,
    launchCalls,
    journalOverrides,
    evidence: { kind: "terminal", outcome: "succeeded", evidenceRefs: ["journal:mission:closed"], observedAt: Date.now() },
    hookBehavior: "gate",
    gateOutcome: { ok: true },
    releaseGate: () => { if (!gateResolved) { gateResolved = true; releaseGateFn(); } },
    gatePending: () => !gateResolved,
    principalId: "p1",
    ceiling: ["tool:read", "tool:write"],
    setCeiling: (c) => { rig.ceiling = c; },
    makeDeleg: (o) => new OrdisDelegation({
      enabled: true,
      dataDir: dir,
      assistantId: "asst-1",
      audit: (kind, data) => audits.push({ kind, data }),
      recordIntervention: (r) => interventions.push(r),
      resolveOwnerRef: (p) => ({ technicalPrincipalId: "tech-" + p, logicalOwner: "owner-" + p }),
      authorityCeilingFor: () => rig.ceiling,
      governedLaunch: async (admission, opts) => {
        launchCalls.push({ admission, signal: opts.signal, proof: opts.launchProof });
        if (rig.hookBehavior === "gate") {
          await gate;
          return rig.gateOutcome;
        }
        if (rig.hookBehavior === "fail-uncertain") return { ok: false, uncertain: true, reason: "scripted uncertain launch" };
        if (rig.hookBehavior === "fail-definite") return { ok: false, reason: "scripted definite refusal" };
        return { ok: true };
      },
      observeJournal: (missionId) =>
        journalOverrides.get(missionId) ?? { kind: "known", missionId, status: "OPEN", observedAt: Date.now() },
      observeEvidence: () => rig.evidence,
      ...o,
    }),
  };
  rig.deleg = rig.makeDeleg();
  return rig;
}

const SEED_NOW = Date.now();

function seedRecord(overrides: {
  admissionId: string;
  missionId: string;
  state: DelegationAdmissionState;
  principalId?: string;
  idempotencyKey?: string;
  contentHash?: string;
  task?: string;
  ceiling?: readonly string[];
  deadlineAt?: number;
  reservationId?: string;
  launchClaimedAt?: number;
  journalObservedAt?: number;
  refusalReason?: string;
}): DelegationAdmission {
  const principalId = overrides.principalId ?? "p1";
  const now = SEED_NOW;
  return {
    schemaVersion: "delegation-admission-v1",
    admissionId: overrides.admissionId,
    idempotencyKey: overrides.idempotencyKey ?? "key-" + overrides.admissionId,
    principalId,
    assistantId: "asst-1",
    contentHash: overrides.contentHash ?? "hash-" + overrides.admissionId,
    missionId: overrides.missionId,
    state: overrides.state,
    originalTask: overrides.task ?? "seeded task",
    ownerRef: { technicalPrincipalId: "tech-" + principalId, logicalOwner: "owner-" + principalId },
    agentBindingRef: "gab-seed",
    authorityCeiling: overrides.ceiling ?? ["tool:read"],
    deadlineAt: overrides.deadlineAt ?? now + 3_600_000,
    reservedBudget: { reservationId: overrides.reservationId ?? "res-seed-" + overrides.admissionId },
    missionRef: {
      schemaVersion: "mission-reference-v1",
      missionId: overrides.missionId,
      admissionId: overrides.admissionId,
      ownerPrincipalId: principalId,
      state: overrides.state,
      createdAt: now,
      updatedAt: now,
    },
    ...(overrides.launchClaimedAt !== undefined ? { launchClaimedAt: overrides.launchClaimedAt } : {}),
    ...(overrides.journalObservedAt !== undefined ? { journalObservedAt: overrides.journalObservedAt } : {}),
    ...(overrides.refusalReason !== undefined ? { refusalReason: overrides.refusalReason } : {}),
    revision: 0,
    createdAt: now,
    updatedAt: now,
  };
}

function seedStore(dir: string, records: DelegationAdmission[]): void {
  mkdirSync(join(dir, "ordis"), { recursive: true });
  writeFileSync(
    join(dir, "ordis", "admissions.json"),
    JSON.stringify({
      schemaVersion: "ordis-delegation-store-v1",
      savedAt: Date.now(),
      admissions: records,
      cancellations: [],
      interventions: [],
      outcomes: [],
      supersessions: [],
    }),
  );
}

function readStore(dir: string): { admissions: DelegationAdmission[] } {
  return JSON.parse(readFileSync(join(dir, "ordis", "admissions.json"), "utf8")) as { admissions: DelegationAdmission[] };
}

async function waitFor(pred: () => boolean, timeoutMs = 3000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 10));
  }
  return pred();
}

function baseReq(over: Record<string, unknown> = {}) {
  return {
    principalId: "p1",
    idempotencyKey: "k1",
    task: "summarize the quarterly report",
    agentBindingRef: "gab-1",
    authorityCeiling: ["tool:read", "tool:write"],
    ...over,
  };
}

// ---------------------------------------------------------------------------
// CF-D01 — IMMUTABLE_IDEMPOTENT_ADMISSION
// ---------------------------------------------------------------------------

test("CF-D01: same principal + key + content => the SAME admission (NEVER a second Minion/mission)", async () => {
  const rig = makeRig();
  const r1 = await rig.deleg.delegate(baseReq());
  assert.equal(r1.ok, true);
  const r2 = await rig.deleg.delegate(baseReq());
  assert.equal(r2.ok, true);
  if (!r1.ok || !r2.ok) return;
  assert.equal(r2.value.admissionId, r1.value.admissionId);
  assert.equal(r2.value.missionId, r1.value.missionId);
  // ONE launch only — the retry NEVER generates a second execution.
  assert.equal(rig.launchCalls.length, 1);
  rig.releaseGate();
  assert.equal((await waitFor(() => {
    const st = rig.deleg.getStatus(r1.value.missionId, "p1");
    return st.ok && st.value.state === "RESOLVED";
  })), true);
  assert.equal(rig.launchCalls.length, 1);
});

test("CF-D01: same key + DIFFERENT content => idempotency-conflict REFUSAL", async () => {
  const rig = makeRig();
  const r1 = await rig.deleg.delegate(baseReq());
  assert.equal(r1.ok, true);
  const r2 = await rig.deleg.delegate(baseReq({ task: "a COMPLETELY different task" }));
  assert.equal(r2.ok, false);
  if (!r2.ok) assert.equal(r2.code, "d001_idempotency_conflict");
  assert.equal(rig.launchCalls.length, 1);
});

test("CF-D01: different principal => NO sharing (independent admissions; retries stay scoped)", async () => {
  const rig = makeRig();
  const a = await rig.deleg.delegate(baseReq({ principalId: "pA", idempotencyKey: "shared-key" }));
  const b = await rig.deleg.delegate(baseReq({ principalId: "pB", idempotencyKey: "shared-key", task: "b's own task" }));
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  if (!a.ok || !b.ok) return;
  assert.notEqual(a.value.admissionId, b.value.admissionId);
  assert.notEqual(a.value.missionId, b.value.missionId);
  assert.equal(rig.launchCalls.length, 2);
  // A's retry returns A's admission (never B's); B's retry returns B's.
  const aRetry = await rig.deleg.delegate(baseReq({ principalId: "pA", idempotencyKey: "shared-key" }));
  const bRetry = await rig.deleg.delegate(baseReq({ principalId: "pB", idempotencyKey: "shared-key", task: "b's own task" }));
  assert.equal(aRetry.ok && aRetry.value.admissionId, a.value.admissionId);
  assert.equal(bRetry.ok && bRetry.value.admissionId, b.value.admissionId);
  assert.equal(rig.launchCalls.length, 2);
  rig.releaseGate();
  assert.equal((await waitFor(() => {
    const sa = rig.deleg.getStatus(a.value.missionId, "pA");
    const sb = rig.deleg.getStatus(b.value.missionId, "pB");
    return sa.ok && sa.value.state === "RESOLVED" && sb.ok && sb.value.state === "RESOLVED";
  })), true);
});

test("CF-D01 conservation: the launch seam receives the PERSISTED admission BY VALUE (never a new model proposal)", async () => {
  const rig = makeRig();
  // The request carries an objectiveId => the D-W01 funding wiring flag
  // must be set (the conservative refusal otherwise stands — tested
  // separately in the D-W01 test).
  const deleg = rig.makeDeleg({ objectiveFundingWired: true });
  const deadlineAt = Date.now() + 600_000;
  const r = await deleg.delegate(baseReq({
    deadlineAt,
    reservationId: "res-fixed-1",
    objectiveId: "obj-1",
  }));
  assert.equal(r.ok, true);
  assert.equal(rig.launchCalls.length, 1);
  const admitted = rig.launchCalls[0].admission;
  // The conserved fields — the worker NEVER reconstructs them.
  assert.equal(admitted.originalTask, "summarize the quarterly report");
  assert.deepEqual(admitted.authorityCeiling, ["tool:read", "tool:write"]);
  assert.equal(admitted.deadlineAt, deadlineAt);
  assert.equal(admitted.reservedBudget.reservationId, "res-fixed-1");
  assert.deepEqual(admitted.ownerRef, { technicalPrincipalId: "tech-p1", logicalOwner: "owner-p1" });
  assert.equal(admitted.agentBindingRef, "gab-1");
  assert.equal(admitted.assistantId, "asst-1");
  assert.equal(admitted.missionRef.objectiveId, "obj-1");
  rig.releaseGate();
  assert.equal((await waitFor(() => {
    const st = deleg.getStatus(admitted.missionId, "p1");
    return st.ok && st.value.state === "RESOLVED";
  })), true);
});

// ---------------------------------------------------------------------------
// D-CE-2 — the reference is returned BEFORE completion
// ---------------------------------------------------------------------------

test("D-CE-2: the MissionReference is returned BEFORE completion (durable record first; fire-and-forget is NOT delegation)", async () => {
  const rig = makeRig();
  const t0 = Date.now();
  const r = await rig.deleg.delegate(baseReq());
  const elapsed = Date.now() - t0;
  assert.equal(r.ok, true);
  if (!r.ok) return;
  // The reference EXISTS and is returned while the mission is STILL
  // executing (the launch hook is blocked on the controlled provider).
  assert.equal(r.value.schemaVersion, "mission-reference-v1");
  assert.equal(r.value.state, "ACCEPTED_NOT_STARTED");
  assert.equal(r.value.ownerPrincipalId, "p1");
  assert.equal(rig.gatePending(), true, "the mission must still be in progress when the reference is returned");
  assert.ok(elapsed < 2000, "the reference is returned without awaiting completion");
  // The execution meanwhile claimed the launch durably (BEFORE start).
  const st = rig.deleg.getStatus(r.value.missionId, "p1");
  assert.equal(st.ok && st.value.state, "LAUNCH_CLAIMED");
  assert.ok(st.ok && Number.isFinite(st.value.launchClaimedAt));
  // Completion happens only AFTER the release — evidence-derived.
  rig.releaseGate();
  assert.equal((await waitFor(() => {
    const s = rig.deleg.getStatus(r.value.missionId, "p1");
    return s.ok && s.value.state === "RESOLVED";
  })), true);
  const fin = rig.deleg.getStatus(r.value.missionId, "p1");
  assert.ok(fin.ok);
  assert.equal(fin.value.outcome?.outcome, "succeeded");
  assert.deepEqual(fin.value.outcome?.evidenceRefs, ["journal:mission:closed"]);
  assert.ok(Number.isFinite(fin.value.journalObservedAt));
});

// ---------------------------------------------------------------------------
// Frozen state machine + frozen validators (CF-D01 evidence requirements)
// ---------------------------------------------------------------------------

test("frozen state machine: ONLY the frozen transitions are allowed; every other transition refuses", () => {
  const allowed: Array<[DelegationAdmissionState, DelegationAdmissionState]> = [
    ["REQUESTED", "ACCEPTED_NOT_STARTED"],
    ["ACCEPTED_NOT_STARTED", "LAUNCH_CLAIMED"],
    ["LAUNCH_CLAIMED", "MISSION_OPENED"],
    ["MISSION_OPENED", "RESOLVED"],
    ["REQUESTED", "UNRESOLVED"],
    ["ACCEPTED_NOT_STARTED", "UNRESOLVED"],
    ["LAUNCH_CLAIMED", "UNRESOLVED"],
    ["MISSION_OPENED", "UNRESOLVED"],
  ];
  for (const [from, to] of allowed) {
    assert.equal(validateDelegationAdmissionTransition({ from, to }), null, from + ">" + to + " must be allowed");
  }
  const refused: Array<[DelegationAdmissionState, DelegationAdmissionState]> = [
    ["REQUESTED", "RESOLVED"],
    ["ACCEPTED_NOT_STARTED", "RESOLVED"],
    ["REQUESTED", "LAUNCH_CLAIMED"],
    ["MISSION_OPENED", "ACCEPTED_NOT_STARTED"],
    ["RESOLVED", "UNRESOLVED"],
    ["UNRESOLVED", "MISSION_OPENED"],
    ["RESOLVED", "REQUESTED"],
  ];
  for (const [from, to] of refused) {
    assert.notEqual(validateDelegationAdmissionTransition({ from, to }), null, from + ">" + to + " must REFUSE");
  }
});

test("CF-D01: LAUNCH_CLAIMED without the durable claim / MISSION_OPENED without the observed journal REFUSE (frozen validator + store quarantine)", async () => {
  // The FROZEN validators themselves:
  const badClaim = seedRecord({ admissionId: "adm-x", missionId: "msn-x", state: "LAUNCH_CLAIMED" });
  assert.match(validateDelegationAdmission(badClaim) ?? "", /launchClaimedAt/);
  const badOpened = seedRecord({ admissionId: "adm-y", missionId: "msn-y", state: "MISSION_OPENED" });
  assert.match(validateDelegationAdmission(badOpened) ?? "", /journalObservedAt|OBSERVED journal/);
  // The MODULE refuses to TRUST them either: a store carrying such records
  // QUARANTINES them at load (never silently trusted).
  const rig = makeRig();
  seedStore(rig.dir, [badClaim, badOpened]);
  const reloaded = new OrdisDelegation({
    enabled: true,
    dataDir: rig.dir,
    assistantId: "asst-1",
    resolveOwnerRef: (p) => ({ technicalPrincipalId: "tech-" + p, logicalOwner: "owner-" + p }),
    authorityCeilingFor: () => ["tool:read"],
    governedLaunch: async () => ({ ok: true }),
    observeJournal: (missionId) => ({ kind: "known", missionId, status: "OPEN", observedAt: Date.now() }),
    observeEvidence: () => ({ kind: "open", observedAt: Date.now() }),
  });
  const report = reloaded.recover();
  assert.equal(report.quarantined, 2);
  assert.equal(report.loaded, 0);
  const st = reloaded.getStatus("msn-x", "p1");
  assert.equal(st.ok, false);
});

// ---------------------------------------------------------------------------
// D-CE-7 — crash injected in EACH main delegation window (D-04b / D-05a)
// ---------------------------------------------------------------------------

test("D-CE-7 window 1: pre-durable admission => the delegation NEVER happened (explicit retry only)", async () => {
  // A crash BEFORE the admission record is durable leaves NOTHING in the
  // store: the explicit retry is the only path (no silent re-fire).
  const rig = makeRig();
  seedStore(rig.dir, []);
  const reloaded = new OrdisDelegation({
    enabled: true,
    dataDir: rig.dir,
    assistantId: "asst-1",
    resolveOwnerRef: (p) => ({ technicalPrincipalId: "tech-" + p, logicalOwner: "owner-" + p }),
    authorityCeilingFor: () => ["tool:read"],
    governedLaunch: async () => { throw new Error("MUST NEVER be called"); },
    observeJournal: (missionId) => ({ kind: "absent", missionId, observedAt: Date.now() }),
    observeEvidence: () => ({ kind: "open", observedAt: Date.now() }),
  });
  const report = reloaded.recover();
  assert.equal(report.loaded, 0);
  assert.deepEqual(report.reAdmissible, []);
  assert.deepEqual(report.unresolved, []);
  // The explicit retry (a fresh delegate) works — and is the ONLY path.
  const r = await reloaded.delegate(baseReq({ authorityCeiling: ["tool:read"] }));
  assert.equal(r.ok, true);
});

test("D-CE-7 window 2: accepted-not-started => re-admission per policy; NEVER auto-relaunch", async () => {
  const rig = makeRig();
  const seeded = seedRecord({ admissionId: "adm-ans", missionId: "msn-ans", state: "ACCEPTED_NOT_STARTED", task: "accepted but not started" });
  seedStore(rig.dir, [seeded]);
  const reloaded = rig.makeDeleg();
  const report = reloaded.recover();
  // Recovery NEVER relaunches: it only lists the re-admission candidates.
  assert.ok(report.reAdmissible.includes("adm-ans"));
  assert.equal(rig.launchCalls.length, 0, "recover() MUST NOT relaunch anything");
  // EXPLICIT re-admission (policy): same missionId, NO renewal.
  const re = reloaded.reAdmit("adm-ans", "p1");
  assert.equal(re.ok, true);
  if (re.ok) {
    assert.equal(re.value.missionId, "msn-ans", "the mission identity MUST be preserved");
    assert.notEqual(re.value.admissionId, "adm-ans", "the re-admission is a NEW admission record");
  }
  assert.equal(rig.launchCalls.length, 1, "the explicit re-admission queues the execution ONCE");
  const successorId = re.ok ? re.value.admissionId : "";
  const st = reloaded.getStatus(successorId, "p1");
  // The pump claimed the launch durably BEFORE the gated start.
  assert.equal(st.ok && st.value.state, "LAUNCH_CLAIMED");
  rig.releaseGate();
  assert.equal((await waitFor(() => {
    const s = reloaded.getStatus(successorId, "p1");
    return s.ok && s.value.state === "RESOLVED";
  })), true);
});

test("D-CE-7 window 2 (policy): re-admission revalidates the CURRENT authority and NEVER renews deadline/budget", async () => {
  const rig = makeRig();
  const deadlineAt = SEED_NOW + 1_800_000;
  const seeded = seedRecord({
    admissionId: "adm-ra", missionId: "msn-ra", state: "ACCEPTED_NOT_STARTED",
    ceiling: ["tool:read", "tool:write"], deadlineAt, reservationId: "res-ra-1",
  });
  seedStore(rig.dir, [seeded]);
  const reloaded = rig.makeDeleg();
  reloaded.recover();
  // (a) authority GROWTH refuses (the original ceiling is not contained).
  rig.setCeiling(["tool:read"]);
  const refused = reloaded.reAdmit("adm-ra", "p1");
  assert.equal(refused.ok, false);
  if (!refused.ok) assert.equal(refused.code, "d001_re_admission_rule");
  // (b) scope: a NON-owner caller refuses (possession authorizes nothing).
  rig.setCeiling(["tool:read", "tool:write"]);
  const scopeRefused = reloaded.reAdmit("adm-ra", "p2");
  assert.equal(scopeRefused.ok, false);
  if (!scopeRefused.ok) assert.equal(scopeRefused.code, "d001_scope");
  // (c) the valid re-admission conserves deadline + reservation (NO renewal).
  const ok = reloaded.reAdmit("adm-ra", "p1");
  assert.equal(ok.ok, true);
  // The successor record carries the SAME deadlineAt and reservationId.
  const file = readStore(rig.dir);
  const successorId = ok.ok ? ok.value.admissionId : "";
  const successor = file.admissions.find((a) => a.admissionId === successorId);
  assert.ok(successor);
  assert.equal(successor.deadlineAt, deadlineAt, "the ABSOLUTE deadline is NEVER renewed");
  assert.equal(successor.reservedBudget.reservationId, "res-ra-1", "the reserved budget is NEVER extended");
  assert.equal(successor.missionId, "msn-ra");
});

test("D-CE-7 window 2 (policy): a cancellation-requested admission is NOT re-admissible", async () => {
  const rig = makeRig();
  seedStore(rig.dir, [seedRecord({ admissionId: "adm-cx", missionId: "msn-cx", state: "ACCEPTED_NOT_STARTED" })]);
  const reloaded = rig.makeDeleg();
  reloaded.recover();
  const cancel = reloaded.requestCancellation("adm-cx", "p1");
  assert.equal(cancel.ok, true);
  if (cancel.ok) assert.equal(cancel.value.mode, "not_started");
  const re = reloaded.reAdmit("adm-cx", "p1");
  assert.equal(re.ok, false);
  if (!re.ok) assert.equal(re.code, "d001_cancellation_requested");
  assert.equal(rig.launchCalls.length, 0);
});

test("D-CE-7 window 3: LAUNCH_CLAIMED + journal OBSERVED => adopted BY VALUE (MISSION_OPENED); NO duplicate execution", async () => {
  const rig = makeRig();
  seedStore(rig.dir, [seedRecord({
    admissionId: "adm-lo", missionId: "msn-lo", state: "LAUNCH_CLAIMED", launchClaimedAt: SEED_NOW + 1000,
    contentHash: delegationContentHash({ principalId: "p1", idempotencyKey: "key-adm-lo", task: "summarize the quarterly report" }),
  })]);
  const reloaded = rig.makeDeleg();
  const report = reloaded.recover();
  assert.ok(report.adoptedOpened.includes("adm-lo"));
  assert.equal(rig.launchCalls.length, 0, "adoption NEVER re-executes");
  const st = reloaded.getStatus("msn-lo", "p1");
  assert.equal(st.ok && st.value.state, "MISSION_OPENED");
  assert.ok(st.ok && Number.isFinite(st.value.journalObservedAt), "the OBSERVED journal timestamp is persisted");
  // The reference is recoverable BY VALUE after the crash (EI-8(b)).
  const ref = reloaded.getReference("msn-lo", "p1");
  assert.equal(ref.ok, true);
  assert.equal(ref.ok && ref.value.state, "MISSION_OPENED");
  // A retry with the same idempotency key returns the SAME admission.
  const retry = await reloaded.delegate(baseReq({ idempotencyKey: "key-adm-lo", agentBindingRef: "gab-seed", authorityCeiling: ["tool:read"] }));
  assert.equal(retry.ok, true);
  assert.equal(retry.ok && retry.value.missionId, "msn-lo");
  assert.equal(rig.launchCalls.length, 0, "the retry NEVER re-fires an opened mission");
});

test("D-CE-7 window 4: LAUNCH_CLAIMED + journal ABSENT => UNRESOLVED + intervention (EI-8(c)); NEVER re-fired", async () => {
  const rig = makeRig();
  seedStore(rig.dir, [seedRecord({
    admissionId: "adm-ua", missionId: "msn-ua", state: "LAUNCH_CLAIMED", launchClaimedAt: SEED_NOW + 1000, idempotencyKey: "k-ua",
    contentHash: delegationContentHash({ principalId: "p1", idempotencyKey: "k-ua", task: "summarize the quarterly report" }),
  })]);
  rig.journalOverrides.set("msn-ua", { kind: "absent", missionId: "msn-ua", observedAt: Date.now() });
  const reloaded = rig.makeDeleg();
  const report = reloaded.recover();
  assert.ok(report.unresolved.includes("adm-ua"));
  assert.equal(rig.launchCalls.length, 0, "an uncertain launch is NEVER re-fired");
  const st = reloaded.getStatus("msn-ua", "p1");
  assert.equal(st.ok && st.value.state, "UNRESOLVED");
  assert.ok(rig.interventions.some((i) => i.admissionId === "adm-ua" && i.kind === "uncertain_launch"));
  // An explicit retry returns the SAME UNRESOLVED admission — no re-fire.
  const retry = await reloaded.delegate(baseReq({ idempotencyKey: "k-ua", agentBindingRef: "gab-seed", authorityCeiling: ["tool:read"] }));
  assert.equal(retry.ok, true);
  assert.equal(retry.ok && retry.value.state, "UNRESOLVED");
  assert.equal(rig.launchCalls.length, 0);
  // Cancellation of an UNRESOLVED admission is an INTERVENTION, not a cancel.
  const cancel = reloaded.requestCancellation("adm-ua", "p1");
  assert.equal(cancel.ok, false);
  if (!cancel.ok) assert.equal(cancel.code, "d001_uncertain");
});

test("D-CE-7 window 4 (unreadable): journal UNREADABLE => UNRESOLVED (UNKNOWN_NOT_ABSENT); absence is NEVER claimed", async () => {
  const rig = makeRig();
  seedStore(rig.dir, [seedRecord({ admissionId: "adm-ur", missionId: "msn-ur", state: "LAUNCH_CLAIMED", launchClaimedAt: SEED_NOW + 1000 })]);
  rig.journalOverrides.set("msn-ur", { kind: "unreadable", missionId: "msn-ur", observedAt: Date.now() });
  const reloaded = rig.makeDeleg();
  reloaded.recover();
  const st = reloaded.getStatus("msn-ur", "p1");
  assert.equal(st.ok && st.value.state, "UNRESOLVED");
  assert.match(st.ok ? st.value.refusalReason ?? "" : "", /UNKNOWN_NOT_ABSENT/);
  assert.ok(rig.interventions.some((i) => i.admissionId === "adm-ur" && i.kind === "unreadable_journal"));
  assert.equal(rig.launchCalls.length, 0);
});

test("D-CE-7 window 5: MISSION_OPENED => reference recoverable; outcome derived from EVIDENCE ONLY (no auto-resume)", async () => {
  const rig = makeRig();
  seedStore(rig.dir, [seedRecord({ admissionId: "adm-mo", missionId: "msn-mo", state: "MISSION_OPENED", launchClaimedAt: SEED_NOW + 1000, journalObservedAt: SEED_NOW + 2000 })]);
  rig.evidence = { kind: "open", observedAt: Date.now() };
  const reloaded = rig.makeDeleg();
  reloaded.recover();
  let st = reloaded.getStatus("msn-mo", "p1");
  assert.equal(st.ok && st.value.state, "MISSION_OPENED", "an OPEN mission is NEVER fabricated into a resolution");
  assert.equal(rig.launchCalls.length, 0, "NO automatic resume");
  // The reference is recoverable BY VALUE (scope-verified).
  const ref = reloaded.getReference("msn-mo", "p1");
  assert.equal(ref.ok, true);
  const foreign = reloaded.getReference("msn-mo", "p2");
  assert.equal(foreign.ok, false, "possession of a missionId authorizes NOTHING");
  // Terminal evidence => RESOLVED with the evidence-derived outcome.
  rig.evidence = { kind: "terminal", outcome: "failed", evidenceRefs: ["journal:msn-mo:closed"], observedAt: Date.now() };
  reloaded.recover();
  st = reloaded.getStatus("msn-mo", "p1");
  assert.equal(st.ok && st.value.state, "RESOLVED");
  assert.equal(st.ok && st.value.outcome?.outcome, "failed");
  assert.deepEqual(st.ok && st.value.outcome?.evidenceRefs, ["journal:msn-mo:closed"]);
  assert.equal(rig.launchCalls.length, 0);
});

test("D-CE-7 window 1 (durable REQUESTED): the EXPLICIT retry completes the incomplete admission; recover never relaunches", async () => {
  const rig = makeRig();
  const task = "incomplete admission task";
  const contentHash = delegationContentHash({ principalId: "p1", idempotencyKey: "k-inc", task });
  seedStore(rig.dir, [seedRecord({
    admissionId: "adm-inc", missionId: "msn-inc", state: "REQUESTED",
    idempotencyKey: "k-inc", contentHash, task, ceiling: ["tool:read"],
  })]);
  const reloaded = rig.makeDeleg();
  const report = reloaded.recover();
  assert.ok(report.incompleteAdmissions.includes("adm-inc"));
  assert.equal(rig.launchCalls.length, 0, "recover() NEVER relaunches an incomplete admission");
  // The caller's EXPLICIT retry (same principal + key + content) completes it.
  const retry = await reloaded.delegate(baseReq({ idempotencyKey: "k-inc", task, agentBindingRef: "gab-seed", authorityCeiling: ["tool:read"] }));
  assert.equal(retry.ok, true);
  if (!retry.ok) return;
  assert.equal(retry.value.missionId, "msn-inc", "the mission identity is preserved");
  const st = reloaded.getStatus("msn-inc", "p1");
  // The pump claimed the launch durably BEFORE the gated start.
  assert.equal(st.ok && st.value.state, "LAUNCH_CLAIMED");
  assert.equal(rig.launchCalls.length, 1);
  rig.releaseGate();
  assert.equal((await waitFor(() => {
    const s = reloaded.getStatus("msn-inc", "p1");
    return s.ok && s.value.state === "RESOLVED";
  })), true);
});

// ---------------------------------------------------------------------------
// Fail-closed guards (opt-in / seam reachability / authority / limits / scope)
// ---------------------------------------------------------------------------

test("opt-in OFF => every mutator refuses (bit-identical baseline behaviour)", async () => {
  const rig = makeRig();
  const off = rig.makeDeleg({ enabled: false });
  const r = await off.delegate(baseReq());
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, "d001_opt_in_off");
  const c = off.requestCancellation("anything", "p1");
  assert.equal(c.ok, false);
  const re = off.reAdmit("anything", "p1");
  assert.equal(re.ok, false);
});

test("D-CE-12 discipline: an unreachable durable seam FAILS CLOSED (b3-6_minion_path_excluded extended; no legacy fallback)", async () => {
  const rig = makeRig();
  const noLaunch = rig.makeDeleg({ governedLaunch: undefined });
  const r1 = await noLaunch.delegate(baseReq());
  assert.equal(r1.ok, false);
  if (!r1.ok) assert.equal(r1.code, "d001_durable_seam_unreachable");
  const noJournal = rig.makeDeleg({ observeJournal: undefined });
  const r2 = await noJournal.delegate(baseReq());
  assert.equal(r2.ok, false);
  if (!r2.ok) assert.equal(r2.code, "d001_journal_probe_unreachable");
  const noEvidence = rig.makeDeleg({ observeEvidence: undefined });
  const r3 = await noEvidence.delegate(baseReq());
  assert.equal(r3.ok, false);
  if (!r3.ok) assert.equal(r3.code, "d001_evidence_probe_unreachable");
  assert.equal(rig.launchCalls.length, 0, "NO execution without the durable seam");
});

test("authority growth refuses (D-01c / D-N02: no implicit authority delegation)", async () => {
  const rig = makeRig();
  rig.setCeiling(["tool:read"]);
  const r = await rig.deleg.delegate(baseReq({ authorityCeiling: ["tool:read", "tool:write"] }));
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, "d001_authority_growth");
});

test("admissionLimit (CF-D05): the pending cap refuses with an audited reason (never a silent drop)", async () => {
  const rig = makeRig();
  const limited = rig.makeDeleg({ bounds: { admissionLimit: 2 } });
  const r1 = await limited.delegate(baseReq({ idempotencyKey: "k-1" }));
  const r2 = await limited.delegate(baseReq({ idempotencyKey: "k-2" }));
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  const r3 = await limited.delegate(baseReq({ idempotencyKey: "k-3" }));
  assert.equal(r3.ok, false);
  if (!r3.ok) assert.equal(r3.code, "d001_admission_limit");
  assert.ok(rig.audits.some((a) => a.kind === "ordis.delegation.admission_refused" && a.data.code === "d001_admission_limit"));
});

test("scope discipline: status/get/cancel are owner-verified; possession authorizes NOTHING (D-01d)", async () => {
  const rig = makeRig();
  const r = await rig.deleg.delegate(baseReq());
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const foreignStatus = rig.deleg.getStatus(r.value.missionId, "p2");
  assert.equal(foreignStatus.ok, false);
  if (!foreignStatus.ok) assert.equal(foreignStatus.code, "d001_scope");
  const foreignCancel = rig.deleg.requestCancellation(r.value.missionId, "p2");
  assert.equal(foreignCancel.ok, false);
  const ownList = rig.deleg.listMissions("p1");
  assert.equal(ownList.ok && ownList.value.length, 1);
  const foreignList = rig.deleg.listMissions("p2");
  assert.equal(foreignList.ok && foreignList.value.length, 0);
});

// ---------------------------------------------------------------------------
// admissionForMission — the LEAD's SupervisionProjection seam (raw durable
// lookup; the projection applies its OWN caller-scope check — possession
// authorizes NOTHING; the accessor is read-only, by-value)
// ---------------------------------------------------------------------------

test("admissionForMission: a known missionId returns the durable record BY VALUE (SupervisionAdmissionPort fields); an unknown one returns undefined", async () => {
  const rig = makeRig();
  // The request carries an objectiveId => the D-W01 funding wiring flag
  // must be set (the conservative refusal otherwise stands).
  const deleg = rig.makeDeleg({ objectiveFundingWired: true });
  const r = await deleg.delegate(baseReq({ objectiveId: "obj-proj" }));
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const rec = deleg.admissionForMission(r.value.missionId);
  assert.ok(rec, "the known missionId MUST resolve");
  if (!rec) return;
  // The SupervisionAdmissionRecord projection fields (the LEAD's
  // ordis-integration.ts maps principalId -> ownerPrincipalId and
  // missionRef.objectiveId -> objectiveId):
  assert.equal(rec.admissionId, r.value.admissionId);
  assert.equal(rec.missionId, r.value.missionId);
  assert.equal(rec.state, "LAUNCH_CLAIMED");
  assert.equal(rec.principalId, "p1");
  assert.equal(rec.missionRef.ownerPrincipalId, "p1");
  assert.equal(rec.missionRef.objectiveId, "obj-proj");
  assert.equal(rec.refusalReason, undefined);
  assert.ok(Number.isFinite(rec.createdAt) && Number.isFinite(rec.updatedAt));
  assert.equal(rec.schemaVersion, "delegation-admission-v1");
  // BY VALUE: mutating the returned record NEVER touches the store.
  rec.state = "RESOLVED";
  rec.missionRef.state = "RESOLVED";
  const st = deleg.getStatus(r.value.missionId, "p1");
  assert.equal(st.ok && st.value.state, "LAUNCH_CLAIMED");
  // Unknown / empty missionIds => undefined (never a fabricated record).
  assert.equal(rig.deleg.admissionForMission("msn-does-not-exist"), undefined);
  assert.equal(rig.deleg.admissionForMission(""), undefined);
});

test("admissionForMission: a RE-ADMITTED mission resolves to the CURRENT successor (supersession sidecar), never the superseded record", async () => {
  const rig = makeRig();
  seedStore(rig.dir, [seedRecord({ admissionId: "adm-succ", missionId: "msn-succ", state: "ACCEPTED_NOT_STARTED", task: "successor probe" })]);
  const reloaded = rig.makeDeleg();
  reloaded.recover();
  // Before the re-admission the lookup resolves the original record.
  const before = reloaded.admissionForMission("msn-succ");
  assert.ok(before);
  assert.equal(before?.admissionId, "adm-succ");
  // The explicit re-admission mints the successor (same missionId).
  const re = reloaded.reAdmit("adm-succ", "p1");
  assert.equal(re.ok, true);
  if (!re.ok) return;
  const after = reloaded.admissionForMission("msn-succ");
  assert.ok(after);
  assert.equal(after?.admissionId, re.value.admissionId, "the CURRENT successor is returned");
  assert.notEqual(after?.admissionId, "adm-succ", "the superseded record is NEVER exposed while a successor exists");
  assert.equal(after?.missionId, "msn-succ", "the mission identity is preserved");
  // The superseded record stays durable (evidence) but the projection
  // never sees it: the store still carries both records.
  const file = readStore(rig.dir);
  const ids = file.admissions.map((a) => a.admissionId);
  assert.ok(ids.includes("adm-succ") && ids.includes(re.value.admissionId));
});

// ---------------------------------------------------------------------------
// REV-D-001-04 F-2 (GPT-arbitrated) — the idempotency ORDER fix: the retry
// is classified BEFORE any capacity/limit/aggregate check and BEFORE any
// new agent/session/reservation is created. New cases: (a) TERMINAL
// original, (b) SATURATED capacity (admissionLimit), (c) DIFFERENT
// operational parameters.
// ---------------------------------------------------------------------------

test("F-2 order fix: a same-key retry under admissionLimit SATURATION returns the EXISTING admission (idempotency PRECEDES capacity)", async () => {
  const rig = makeRig();
  const deleg = rig.makeDeleg({ bounds: { admissionLimit: 1 } });
  const m1 = await deleg.delegate(baseReq());
  assert.equal(m1.ok, true);
  if (!m1.ok) return;
  // The principal is now SATURATED (admissionLimit 1 reached; the mission
  // is still running on the controlled provider).
  const st = deleg.getStatus(m1.value.missionId, "p1");
  assert.equal(st.ok && st.value.running, true);
  // The same-key retry MUST return the EXISTING admission — NOT a capacity
  // refusal (the ORDER fix: classification precedes the limit check).
  const retry = await deleg.delegate(baseReq());
  assert.equal(retry.ok, true, "a same-key retry under saturation returns the EXISTING admission");
  if (retry.ok) {
    assert.equal(retry.value.admissionId, m1.value.admissionId);
    assert.equal(retry.value.missionId, m1.value.missionId);
  }
  assert.equal(rig.launchCalls.length, 1, "the retry NEVER creates a second launch/agent/session");
  assert.ok(rig.audits.some((a) => a.kind === "ordis.delegation.retry_same"));
});

test("F-2 order fix: retries with DIFFERENT operational parameters under the same key => idempotency-conflict REFUSAL (verified BEFORE capacity)", async () => {
  const rig = makeRig();
  const deleg = rig.makeDeleg({ bounds: { admissionLimit: 1 } });
  const deadline1 = Date.now() + 600_000;
  const m1 = await deleg.delegate(baseReq({
    agentBindingRef: "gab-1",
    deadlineAt: deadline1,
    reservationId: "res-1",
    authorityCeiling: ["tool:read", "tool:write"],
  }));
  assert.equal(m1.ok, true);
  if (!m1.ok) return;
  // The principal is SATURATED (limit 1, mission running). Each retry
  // carries the SAME key + SAME task but ONE DIVERGENT operational
  // parameter — every one is a verified idempotency-conflict REFUSAL
  // (the code is conflict, NEVER admission_limit: the order fix).
  const variants: Array<[string, Record<string, unknown>]> = [
    ["agentBindingRef", { agentBindingRef: "gab-2" }],
    ["deadlineAt", { deadlineAt: deadline1 + 1000 }],
    ["reservationId", { reservationId: "res-2" }],
    ["authorityCeiling", { authorityCeiling: ["tool:read"] }],
  ];
  for (const [label, over] of variants) {
    const r = await deleg.delegate(baseReq({
      agentBindingRef: "gab-1",
      deadlineAt: deadline1,
      reservationId: "res-1",
      authorityCeiling: ["tool:read", "tool:write"],
      ...over,
    }));
    assert.equal(r.ok, false, label + ": a divergent operational parameter REFUSES");
    if (!r.ok) {
      assert.equal(r.code, "d001_idempotency_conflict", label + ": the refusal is the IDEMPOTENCY conflict (not a capacity refusal)");
      assert.match(r.reason, new RegExp(label), label + ": the audited reason names the divergent parameter");
    }
  }
  assert.equal(rig.launchCalls.length, 1, "NO new launch/agent/session/reservation was created by any divergent retry");
  // The conserved admission is UNCHANGED (IMMUTABLE — CF-D01).
  const rec = deleg.admissionForMission(m1.value.missionId);
  assert.equal(rec?.agentBindingRef, "gab-1");
  assert.equal(rec?.deadlineAt, deadline1);
  assert.equal(rec?.reservedBudget.reservationId, "res-1");
  assert.deepEqual(rec?.authorityCeiling, ["tool:read", "tool:write"]);
});

test("F-2 order fix: a TERMINAL admission retried under saturation returns the SAME RESOLVED admission — never re-fired", async () => {
  const rig = makeRig();
  const deleg = rig.makeDeleg({ bounds: { admissionLimit: 1 } });
  const m1 = await deleg.delegate(baseReq({ idempotencyKey: "k-term" }));
  assert.equal(m1.ok, true);
  if (!m1.ok) return;
  rig.releaseGate();
  assert.equal((await waitFor(() => {
    const s = deleg.getStatus(m1.value.missionId, "p1");
    return s.ok && s.value.state === "RESOLVED";
  })), true);
  // A NEW admission saturates the limit (limit 1).
  const m2 = await deleg.delegate(baseReq({ idempotencyKey: "k-other" }));
  assert.equal(m2.ok, true);
  // The retry over the TERMINAL admission returns the SAME RESOLVED
  // admission — even under saturation — and NEVER re-fires.
  const retry = await deleg.delegate(baseReq({ idempotencyKey: "k-term" }));
  assert.equal(retry.ok, true);
  if (retry.ok) {
    assert.equal(retry.value.admissionId, m1.value.admissionId);
    assert.equal(retry.value.state, "RESOLVED");
  }
  const st = deleg.getStatus(m1.value.missionId, "p1");
  assert.equal(st.ok && st.value.state, "RESOLVED");
  assert.equal(rig.launchCalls.length, 2, "exactly TWO launches ever (m1 + m2) — the terminal retry NEVER re-fires");
});

// ---------------------------------------------------------------------------
// REV-D-001-04 D-W01 — the conservative refusal of unfundable missions
// (objective-bound delegations are LEGAL ONLY with the C-001 envelope +
// reservation wiring — the lead's authorized additive contract extension;
// until then the d001_objective_unfundable refusal stands).
// ---------------------------------------------------------------------------

test("D-W01: an objective-bound delegation is conservatively refused until the funding wiring lands (d001_objective_unfundable); wired => legal", async () => {
  const rig = makeRig();
  // (a) NOT wired (the default): the conservative refusal stands.
  const unwired = rig.makeDeleg();
  const r1 = await unwired.delegate(baseReq({ objectiveId: "obj-1" }));
  assert.equal(r1.ok, false);
  if (!r1.ok) assert.equal(r1.code, "d001_objective_unfundable");
  // A task-only delegation stays legal WITHOUT the funding wiring.
  const r3 = await unwired.delegate(baseReq({ idempotencyKey: "k-taskonly" }));
  assert.equal(r3.ok, true);
  // (b) wired (a SEPARATE dataDir — the lead flips the flag once the
  //     extension + C-001 wiring land): the objective-bound delegation is
  //     LEGAL and the binding is conserved BY VALUE.
  const rig2 = makeRig();
  const wired = rig2.makeDeleg({ objectiveFundingWired: true });
  const r2 = await wired.delegate(baseReq({ objectiveId: "obj-1", idempotencyKey: "k-obj" }));
  assert.equal(r2.ok, true);
  if (r2.ok) {
    assert.equal(r2.value.objectiveId, "obj-1");
    const rec = wired.admissionForMission(r2.value.missionId);
    assert.equal(rec?.missionRef.objectiveId, "obj-1");
  }
});

// ---------------------------------------------------------------------------
// REV-D-001-04 D-W02 — the persisted admission GOVERNS the launch:
// BY-VALUE handoff (claim + reservation + shrunk ceiling + deadline),
// A_launch = A_admission ∩ A_current (SHRINK ONLY), and the module-side
// launch prerequisites (NO trust in the seam caller).
// ---------------------------------------------------------------------------

test("D-W02: the governedLaunch handoff carries the admission + launchProof BY VALUE (claim, reservation, intersected ceiling, deadline)", async () => {
  const rig = makeRig();
  const deadlineAt = Date.now() + 600_000;
  const m1 = await rig.deleg.delegate(baseReq({
    reservationId: "res-w02",
    deadlineAt,
    authorityCeiling: ["tool:read", "tool:write"],
  }));
  assert.equal(m1.ok, true);
  if (!m1.ok) return;
  assert.equal(rig.launchCalls.length, 1);
  const call = rig.launchCalls[0];
  // (a) the FULL conserved record BY VALUE (deep copy — the seam can
  //     never mutate the store):
  assert.equal(call.admission.originalTask, "summarize the quarterly report");
  assert.deepEqual(call.admission.authorityCeiling, ["tool:read", "tool:write"]);
  assert.equal(call.admission.deadlineAt, deadlineAt);
  assert.equal(call.admission.reservedBudget.reservationId, "res-w02");
  assert.deepEqual(call.admission.ownerRef, { technicalPrincipalId: "tech-p1", logicalOwner: "owner-p1" });
  call.admission.authorityCeiling.push("tool:delete");
  const storeRec = rig.deleg.admissionForMission(m1.value.missionId);
  assert.deepEqual(storeRec?.authorityCeiling, ["tool:read", "tool:write"], "the STORE is untouched (the handoff is a DEEP by-value copy)");
  // (b) the VERIFIABLE launch proof:
  const proof = call.proof;
  assert.ok(proof, "the handoff carries the launchProof");
  if (!proof) return;
  assert.equal(proof.admissionId, m1.value.admissionId);
  assert.equal(proof.missionId, m1.value.missionId);
  assert.ok(Number.isFinite(proof.launchClaimedAt), "the EXCLUSIVE durable claim timestamp");
  assert.equal(proof.reservationId, "res-w02", "the verifiable reservation id");
  assert.deepEqual(proof.launchCeiling, ["tool:read", "tool:write"], "A_launch = A_admission ∩ A_current");
  assert.deepEqual(proof.originalAuthorityCeiling, ["tool:read", "tool:write"]);
  assert.equal(proof.deadlineAt, deadlineAt);
  rig.releaseGate();
  assert.equal((await waitFor(() => {
    const s = rig.deleg.getStatus(m1.value.missionId, "p1");
    return s.ok && s.value.state === "RESOLVED";
  })), true);
});

test("D-W02b: computeLaunchAuthority is PURE and SHRINKS ONLY (A_launch NEVER expands past A_admission)", () => {
  assert.deepEqual(computeLaunchAuthority(["a", "b"], ["b", "c"]), ["b"]);
  assert.deepEqual(computeLaunchAuthority(["a"], ["b"]), []);
  assert.deepEqual(computeLaunchAuthority(["a", "b"], []), []);
  assert.deepEqual(computeLaunchAuthority(["a", "a", "b"], ["a", "b"]), ["a", "b"]);
  assert.deepEqual(computeLaunchAuthority(["a", "b"], ["a", "b", "c"]), ["a", "b"], "the current authority NEVER expands the launch");
  assert.deepEqual(computeLaunchAuthority([], ["a"]), []);
  assert.deepEqual(computeLaunchAuthority("nope" as unknown as readonly string[], ["a"]), []);
});

test("D-W02c: validateLaunchPrerequisites — expired deadline / non-claimed state / missing claim / missing reservation / empty ceiling refuse; a valid claimed record passes", () => {
  const now = Date.now();
  const valid = seedRecord({
    admissionId: "adm-pre", missionId: "msn-pre", state: "LAUNCH_CLAIMED",
    launchClaimedAt: now, reservationId: "res-pre", deadlineAt: now + 600_000, ceiling: ["tool:read"],
  });
  assert.equal(validateLaunchPrerequisites(valid, now), null);
  const expired = seedRecord({
    admissionId: "adm-pre2", missionId: "msn-pre2", state: "LAUNCH_CLAIMED",
    launchClaimedAt: now - 2000, reservationId: "res-pre2", deadlineAt: now - 1000, ceiling: ["tool:read"],
  });
  assert.match(validateLaunchPrerequisites(expired, now) ?? "", /PASSED/);
  const wrongState = seedRecord({ admissionId: "adm-pre3", missionId: "msn-pre3", state: "ACCEPTED_NOT_STARTED" });
  assert.match(validateLaunchPrerequisites(wrongState, now) ?? "", /LAUNCH_CLAIMED/);
  const noReservation = seedRecord({
    admissionId: "adm-pre4", missionId: "msn-pre4", state: "LAUNCH_CLAIMED",
    launchClaimedAt: now, reservationId: "", deadlineAt: now + 600_000, ceiling: ["tool:read"],
  });
  assert.match(validateLaunchPrerequisites(noReservation, now) ?? "", /reservationId/);
  const emptyCeiling = seedRecord({
    admissionId: "adm-pre5", missionId: "msn-pre5", state: "LAUNCH_CLAIMED",
    launchClaimedAt: now, reservationId: "res-pre5", deadlineAt: now + 600_000, ceiling: [],
  });
  assert.match(validateLaunchPrerequisites(emptyCeiling, now) ?? "", /EMPTY/);
});

test("D-W02 witness: GovernedLaunchProof carries the frozen contentHash BY VALUE (the persisted hash == the frozen delegationContentHash of the conserved fields)", async () => {
  const rig = makeRig();
  const m1 = await rig.deleg.delegate(baseReq({ idempotencyKey: "k-hash-witness" }));
  assert.equal(m1.ok, true);
  if (!m1.ok) return;
  const call = rig.launchCalls[0];
  assert.ok(call.proof, "the handoff carries the launchProof");
  if (!call.proof) return;
  const rec = rig.deleg.admissionForMission(m1.value.missionId);
  assert.ok(rec);
  if (!rec) return;
  // The proof's hash is the PERSISTED frozen hash, carried BY VALUE
  // (never recomputed inside the module; the hash semantics are FROZEN).
  assert.equal(call.proof.contentHash, rec.contentHash);
  // And it EQUALS the frozen delegationContentHash of the conserved
  // fields (principalId + idempotencyKey + task + objectiveId) — the
  // seam can verify the proof against the admission identity
  // (AuthorizedDecision backing auditable end-to-end; GPT D-W02).
  assert.equal(
    call.proof.contentHash,
    delegationContentHash({
      principalId: rec.principalId,
      idempotencyKey: rec.idempotencyKey,
      task: rec.originalTask,
    }),
  );
  rig.releaseGate();
  assert.equal((await waitFor(() => {
    const s = rig.deleg.getStatus(m1.value.missionId, "p1");
    return s.ok && s.value.state === "RESOLVED";
  })), true);
});

test("D-W02 witness: a record whose frozen contentHash witness is MISSING is REFUSED at the launch prerequisites", () => {
  const now = Date.now();
  const noHash = seedRecord({
    admissionId: "adm-nohash", missionId: "msn-nohash", state: "LAUNCH_CLAIMED",
    launchClaimedAt: now, reservationId: "res-nohash", deadlineAt: now + 600_000,
    ceiling: ["tool:read"], contentHash: "",
  });
  assert.match(validateLaunchPrerequisites(noHash, now) ?? "", /contentHash/);
  // The same record WITH the witness passes (the check is the witness only).
  const withHash = seedRecord({
    admissionId: "adm-hash", missionId: "msn-hash", state: "LAUNCH_CLAIMED",
    launchClaimedAt: now, reservationId: "res-hash", deadlineAt: now + 600_000,
    ceiling: ["tool:read"],
  });
  assert.equal(validateLaunchPrerequisites(withHash, now), null);
});

test("D-W02c end-to-end: the ABSOLUTE deadline EXPIRING between admission and launch => DEFINITIVE refusal; the hook is NEVER called", async () => {
  const rig = makeRig();
  const base = Date.now();
  let fakeNow = base;
  // cap = 2 - 1 = 1: mission A holds the only slot; mission B waits.
  const deleg = rig.makeDeleg({
    now: () => fakeNow,
    bounds: { concurrencyLimit: 2, interactiveSlotReserve: 1, waitLimitMs: 5000 },
  });
  const mA = await deleg.delegate(baseReq({ idempotencyKey: "k-A" }));
  assert.equal(mA.ok, true);
  // B is admitted with an ABSOLUTE deadline; its capacity wait is bounded.
  const bPromise = deleg.delegate(baseReq({ idempotencyKey: "k-B", deadlineAt: fakeNow + 200 }));
  await new Promise((r) => setTimeout(r, 120));
  // The clock passes B's deadline WHILE B waits; A then settles, the slot
  // frees, and B launches — TOO LATE.
  fakeNow = base + 400;
  rig.releaseGate();
  const mB = await bPromise;
  assert.equal(mB.ok, true, "the ADMISSION of B succeeded (the deadline was verified at admission)");
  if (!mB.ok) return;
  assert.equal((await waitFor(() => {
    const s = deleg.getStatus(mB.value.missionId, "p1");
    return s.ok && s.value.state === "UNRESOLVED";
  })), true, "B's launch is DEFINITIVELY refused (deadline PASSED at launch time)");
  const st = deleg.getStatus(mB.value.missionId, "p1");
  assert.match(st.ok ? st.value.refusalReason ?? "" : "", /PASSED/);
  // The hook was called EXACTLY ONCE (mission A) — B NEVER reached the seam.
  assert.equal(rig.launchCalls.length, 1);
});

// ---------------------------------------------------------------------------
// REV-D-001-04 D-W07 — the lifecycle composition surface for the
// gateway stop sequence (the lead owns the gateway part; NO second
// shutdown protocol).
// ---------------------------------------------------------------------------

test("D-W07: lifecycleSnapshot + inFlightAdmissionIds expose the gateway-stop composition surface (deterministic reads)", async () => {
  const rig = makeRig();
  const deleg = rig.makeDeleg();
  const m1 = await deleg.delegate(baseReq());
  assert.equal(m1.ok, true);
  if (!m1.ok) return;
  let snap = deleg.lifecycleSnapshot();
  assert.equal(snap.state, "RUNNING");
  assert.equal(snap.runningDelegated, 1);
  assert.equal(snap.queued, 0);
  assert.equal(snap.pendingWork, 1);
  assert.deepEqual(snap.inFlight, [m1.value.admissionId]);
  assert.equal(snap.unresolved, 1, "the in-flight (non-RESOLVED) admission is DISCLOSED in the inventory");
  // STOPPING: the state is disclosed; the in-flight admission stays
  // tracked (the gateway's pending-work guard sees it — D-N13).
  deleg.beginShutdown();
  snap = deleg.lifecycleSnapshot();
  assert.equal(snap.state, "STOPPING");
  assert.deepEqual(snap.inFlight, [m1.value.admissionId]);
  // Settlement: the snapshot goes quiescent (the drain completes).
  rig.releaseGate();
  assert.equal((await waitFor(() => {
    const s = deleg.lifecycleSnapshot();
    return s.runningDelegated === 0 && s.inFlight.length === 0;
  })), true);
  snap = deleg.lifecycleSnapshot();
  assert.equal(snap.pendingWork, 0);
  assert.equal(snap.unresolved, 0, "the mission RESOLVED => the unresolved inventory is empty");
  // The in-flight ids are deterministic reads: NO inference, NO wait.
  assert.deepEqual(deleg.inFlightAdmissionIds(), []);
});

// ---------------------------------------------------------------------------
// REV-D-001-04 D-W01 AUTHORIZED ADDITIVE EXTENSION — the authoritative
// accounting binding: request -> module-side durable SIDECAR -> launch
// PROOF (BY VALUE). The FROZEN DelegationAdmission record is UNCHANGED;
// objectiveFundingWired stays FALSE (the lead flips it when the seam
// consumption lands).
// ---------------------------------------------------------------------------

function baseBinding(over: Record<string, unknown> = {}) {
  return {
    schemaVersion: "ordis-accounting-binding-v1",
    envelopeRef: "env-c001-1",
    reservationId: "res-bind-1",
    effectsScope: ["file.write", "git.commit"],
    boundAt: 1_700_000_000_000,
    ...over,
  };
}

test("D-W01 extension: the accountingBinding rides REQUEST -> PROOF BY VALUE UNCHANGED; absent => ABSENT (no fabrication)", async () => {
  const rig = makeRig();
  const binding = baseBinding();
  const withB = await rig.deleg.delegate(baseReq({ idempotencyKey: "k-bind", reservationId: "res-bind-1", accountingBinding: binding }));
  assert.equal(withB.ok, true);
  if (!withB.ok) return;
  assert.equal(rig.launchCalls.length, 1);
  const proof = rig.launchCalls[0].proof;
  assert.ok(proof, "the handoff carries the launchProof");
  if (!proof) return;
  // BY VALUE and UNCHANGED (deep equality on every field):
  assert.deepEqual(proof.accountingBinding, binding);
  assert.equal(proof.accountingBinding?.schemaVersion, "ordis-accounting-binding-v1");
  assert.equal(proof.accountingBinding?.envelopeRef, "env-c001-1");
  assert.equal(proof.accountingBinding?.reservationId, "res-bind-1");
  assert.deepEqual(proof.accountingBinding?.effectsScope, ["file.write", "git.commit"]);
  assert.equal(proof.accountingBinding?.boundAt, 1_700_000_000_000);
  // BY VALUE: the proof does NOT alias the request's objects:
  assert.notEqual(proof.accountingBinding, binding);
  assert.notEqual(proof.accountingBinding?.effectsScope, binding.effectsScope);
  // A request WITHOUT the binding => the proof carries NONE (no fabrication):
  const withoutB = await rig.deleg.delegate(baseReq({ idempotencyKey: "k-nobind" }));
  assert.equal(withoutB.ok, true);
  assert.equal(rig.launchCalls.length, 2);
  assert.equal(rig.launchCalls[1].proof?.accountingBinding, undefined);
});

test("D-W01 extension: a malformed binding or a reservation-identity mismatch is refused at ADMISSION (d001_accounting_binding_invalid)", async () => {
  const rig = makeRig();
  const badSchema = await rig.deleg.delegate(baseReq({ idempotencyKey: "k-b1", reservationId: "res-bind-1", accountingBinding: baseBinding({ schemaVersion: "wrong-schema" }) }));
  assert.equal(badSchema.ok, false);
  if (!badSchema.ok) assert.equal(badSchema.code, "d001_accounting_binding_invalid");
  const emptyScope = await rig.deleg.delegate(baseReq({ idempotencyKey: "k-b2", reservationId: "res-bind-1", accountingBinding: baseBinding({ effectsScope: [] }) }));
  assert.equal(emptyScope.ok, false);
  if (!emptyScope.ok) assert.equal(emptyScope.code, "d001_accounting_binding_invalid");
  const badBoundAt = await rig.deleg.delegate(baseReq({ idempotencyKey: "k-b3", reservationId: "res-bind-1", accountingBinding: baseBinding({ boundAt: 0 }) }));
  assert.equal(badBoundAt.ok, false);
  if (!badBoundAt.ok) assert.equal(badBoundAt.code, "d001_accounting_binding_invalid");
  // The binding must reference the SAME mutative claim identity as the
  // admission's conserved reservation:
  const mismatch = await rig.deleg.delegate(baseReq({ idempotencyKey: "k-b4", reservationId: "res-real", accountingBinding: baseBinding({ reservationId: "res-other" }) }));
  assert.equal(mismatch.ok, false);
  if (!mismatch.ok) {
    assert.equal(mismatch.code, "d001_accounting_binding_invalid");
    assert.match(mismatch.reason, /SAME mutative claim identity/);
  }
  assert.equal(rig.launchCalls.length, 0, "NO launch for a malformed binding");
});

test("D-W01 extension: a retry with a DIVERGENT accounting binding => idempotency conflict; the conserved binding governs; a retry CANNOT add one", async () => {
  const rig = makeRig();
  const binding = baseBinding();
  const m1 = await rig.deleg.delegate(baseReq({ idempotencyKey: "k-c", reservationId: "res-bind-1", accountingBinding: binding }));
  assert.equal(m1.ok, true);
  if (!m1.ok) return;
  // Divergent binding under the same key => CONFLICT (the binding is NOT
  // covered by the frozen hash — the module-side verification refuses it):
  const divergent = await rig.deleg.delegate(baseReq({ idempotencyKey: "k-c", reservationId: "res-bind-1", accountingBinding: baseBinding({ envelopeRef: "env-other" }) }));
  assert.equal(divergent.ok, false);
  if (!divergent.ok) {
    assert.equal(divergent.code, "d001_idempotency_conflict");
    assert.match(divergent.reason, /accountingBinding/);
  }
  // The SAME binding again => the SAME admission (CF-D01 "same"):
  const same = await rig.deleg.delegate(baseReq({ idempotencyKey: "k-c", reservationId: "res-bind-1", accountingBinding: baseBinding() }));
  assert.equal(same.ok, true);
  if (same.ok) assert.equal(same.value.admissionId, m1.value.admissionId);
  // A retry WITHOUT the binding => the conserved admission is returned; the
  // conserved binding STILL governs the launch (the proof carries it):
  const absent = await rig.deleg.delegate(baseReq({ idempotencyKey: "k-c" }));
  assert.equal(absent.ok, true);
  assert.equal(rig.launchCalls.length, 1, "no retry ever re-launches");
  assert.deepEqual(rig.launchCalls[0].proof?.accountingBinding, binding);
  // A retry CANNOT ADD a binding to an admission that never had one:
  const m2 = await rig.deleg.delegate(baseReq({ idempotencyKey: "k-nb" }));
  assert.equal(m2.ok, true);
  const addAttempt = await rig.deleg.delegate(baseReq({ idempotencyKey: "k-nb", accountingBinding: baseBinding() }));
  assert.equal(addAttempt.ok, false);
  if (!addAttempt.ok) {
    assert.equal(addAttempt.code, "d001_idempotency_conflict");
    assert.match(addAttempt.reason, /CANNOT add/);
  }
});

test("D-W01 extension: the binding rides the ADDITIVE store sidecar (FROZEN record UNCHANGED) — survives a restart; re-admission inherits it BY VALUE", () => {
  const rig = makeRig();
  const binding = baseBinding({ reservationId: "res-side" });
  // Seed a durable ACCEPTED_NOT_STARTED record + the sidecar binding:
  const rec = seedRecord({
    admissionId: "adm-side", missionId: "msn-side", state: "ACCEPTED_NOT_STARTED",
    idempotencyKey: "k-side", reservationId: "res-side",
  });
  mkdirSync(join(rig.dir, "ordis"), { recursive: true });
  writeFileSync(join(rig.dir, "ordis", "admissions.json"), JSON.stringify({
    schemaVersion: "ordis-delegation-store-v1",
    savedAt: Date.now(),
    admissions: [rec],
    cancellations: [],
    interventions: [],
    outcomes: [],
    supersessions: [],
    accountingBindings: [{ admissionId: "adm-side", binding }],
  }));
  const reloaded = rig.makeDeleg();
  const ra = reloaded.reAdmit("adm-side", "p1");
  assert.equal(ra.ok, true);
  if (!ra.ok) return;
  // The successor INHERITED the binding => the launch proof carries it BY VALUE:
  assert.equal(rig.launchCalls.length, 1);
  assert.deepEqual(rig.launchCalls[0].proof?.accountingBinding, binding);
  // The FROZEN admission record is UNCHANGED (no accountingBinding field):
  const file = readStore(rig.dir);
  const stored = file.admissions.find((a) => a.admissionId === ra.value.admissionId);
  assert.ok(stored);
  assert.equal((stored as unknown as Record<string, unknown>).accountingBinding, undefined, "the FROZEN record is UNCHANGED");
  // The sidecar carries the successor's binding (the old record stays as
  // durable evidence):
  assert.ok(file.accountingBindings.some((b) => b.admissionId === ra.value.admissionId && b.binding.envelopeRef === "env-c001-1"));
});

// ---------------------------------------------------------------------------
// PRE-BUILD ARBITRATION (D001_PRE_FINAL_BUILD) — RULING 1: the
// operationalDivergence layer carries the FULL CF-D01 immutability at the
// retry boundary (the frozen delegationContentHash is PRESERVED, never
// unfrozen). Runtime-assigned values are NEVER regenerated on a retry;
// an explicitly MODIFIED or INVALID parameter is a REFUSAL, never
// silently interpreted as absent/unchanged.
// ---------------------------------------------------------------------------

test("Ruling-1(1): FULL CF-D01 coverage — every immutable field explicitly MODIFIED on a retry => refusal (never silent)", async () => {
  const rig = makeRig();
  const deadline1 = Date.now() + 600_000;
  const binding = baseBinding({ reservationId: "res-r1" });
  const m1 = await rig.deleg.delegate(baseReq({
    idempotencyKey: "k-r1",
    reservationId: "res-r1",
    deadlineAt: deadline1,
    envelopeRef: "env-r1",
    accountingBinding: binding,
  }));
  assert.equal(m1.ok, true);
  if (!m1.ok) return;
  const same = (over: Record<string, unknown>) => baseReq({
    idempotencyKey: "k-r1",
    reservationId: "res-r1",
    deadlineAt: deadline1,
    envelopeRef: "env-r1",
    accountingBinding: binding,
    ...over,
  });
  const variants: Array<[string, Record<string, unknown>, RegExp]> = [
    ["agentBindingRef", { agentBindingRef: "gab-2" }, /agentBindingRef/],
    ["authorityCeiling", { authorityCeiling: ["tool:read"] }, /authorityCeiling/],
    ["deadlineAt", { deadlineAt: deadline1 + 1000 }, /deadlineAt/],
    ["reservationId", { reservationId: "res-other" }, /reservationId/],
    ["envelopeRef", { envelopeRef: "env-other" }, /envelopeRef/],
    ["accountingBinding", { accountingBinding: baseBinding({ reservationId: "res-r1", envelopeRef: "env-other" }) }, /accountingBinding/],
  ];
  for (const [label, over, reasonRe] of variants) {
    const r = await rig.deleg.delegate(same(over));
    assert.equal(r.ok, false, label + ": an explicit modification REFUSES");
    if (!r.ok) {
      assert.equal(r.code, "d001_idempotency_conflict", label + ": idempotency-conflict refusal");
      assert.match(r.reason, reasonRe, label + ": the reason names the modified parameter");
    }
  }
  assert.equal(rig.launchCalls.length, 1, "NO retry ever created a launch/agent/session/reservation");
  // The conserved record is UNCHANGED (IMMUTABLE):
  const rec = rig.deleg.admissionForMission(m1.value.missionId);
  assert.equal(rec?.agentBindingRef, "gab-1");
  assert.equal(rec?.deadlineAt, deadline1);
  assert.equal(rec?.reservedBudget.reservationId, "res-r1");
  assert.equal(rec?.reservedBudget.envelopeRef, "env-r1");
});

test("Ruling-1(2): an INVALID parameter is a REFUSAL — never silently interpreted as absent/unchanged", async () => {
  const rig = makeRig();
  const m1 = await rig.deleg.delegate(baseReq({ idempotencyKey: "k-r2" }));
  assert.equal(m1.ok, true);
  if (!m1.ok) return;
  const cases: Array<[string, Record<string, unknown>, string]> = [
    ["deadlineAt NaN", { deadlineAt: Number.NaN }, "d001_deadline_invalid"],
    ["reservationId empty", { reservationId: "" }, "d001_request_shape"],
    ["envelopeRef empty", { envelopeRef: "" }, "d001_request_shape"],
    ["accountingBinding malformed", { accountingBinding: baseBinding({ effectsScope: [] }) }, "d001_accounting_binding_invalid"],
    ["objectiveId empty", { objectiveId: "" }, "d001_request_shape"],
    ["objectiveId non-string", { objectiveId: 42 }, "d001_request_shape"],
  ];
  for (const [label, over, code] of cases) {
    const r = await rig.deleg.delegate(baseReq({ idempotencyKey: "k-r2", ...over }));
    assert.equal(r.ok, false, label + ": an INVALID value REFUSES");
    if (!r.ok) assert.equal(r.code, code, label + ": discriminating refusal code");
  }
  assert.equal(rig.launchCalls.length, 1);
});

test("Ruling-1(3): runtime-assigned parameters are NEVER regenerated on a retry (idempotent reuse of the persisted values)", async () => {
  const rig = makeRig();
  // Admission WITHOUT reservationId/deadlineAt => the module AUTO-MINTS:
  const m1 = await rig.deleg.delegate(baseReq({ idempotencyKey: "k-r3" }));
  assert.equal(m1.ok, true);
  if (!m1.ok) return;
  const rec0 = rig.deleg.admissionForMission(m1.value.missionId);
  assert.ok(rec0);
  if (!rec0) return;
  const mintedReservation = rec0.reservedBudget.reservationId;
  assert.match(mintedReservation, /^res-/);
  const mintedDeadline = rec0.deadlineAt;
  // The retry OMITS both => the persisted values are REUSED (never re-minted):
  const retry = await rig.deleg.delegate(baseReq({ idempotencyKey: "k-r3" }));
  assert.equal(retry.ok, true);
  if (retry.ok) assert.equal(retry.value.admissionId, m1.value.admissionId);
  const rec1 = rig.deleg.admissionForMission(m1.value.missionId);
  assert.ok(rec1);
  if (!rec1) return;
  assert.equal(rec1.reservedBudget.reservationId, mintedReservation, "the reservation is REUSED — never re-minted");
  assert.equal(rec1.deadlineAt, mintedDeadline, "the deadline is REUSED — never re-computed");
  assert.equal(rec1.admissionId, rec0.admissionId);
  assert.equal(rec1.missionId, rec0.missionId);
  // The retry may also provide the EXACT conserved values (same => ok):
  const explicit = await rig.deleg.delegate(baseReq({ idempotencyKey: "k-r3", reservationId: mintedReservation }));
  assert.equal(explicit.ok, true);
  assert.equal(rig.launchCalls.length, 1, "NO retry created a second launch");
});

test("Ruling-1(4): the idempotency check PRECEDES every side effect under CAPACITY saturation (and over a TERMINAL admission)", async () => {
  const rig = makeRig();
  // cap = 2 - 1 = 1: mission A holds the ONLY delegated slot (gate).
  const deleg = rig.makeDeleg({ bounds: { concurrencyLimit: 2, interactiveSlotReserve: 1, waitLimitMs: 5000 } });
  const mA = await deleg.delegate(baseReq({ idempotencyKey: "k-r4" }));
  assert.equal(mA.ok, true);
  if (!mA.ok) return;
  // The system is CAPACITY-SATURATED. The same-key retry MUST return the
  // EXISTING admission IMMEDIATELY (never a capacity wait/refusal, never
  // a new agent/session/reservation) — even under saturation.
  const t0 = Date.now();
  const retry = await deleg.delegate(baseReq({ idempotencyKey: "k-r4" }));
  const elapsed = Date.now() - t0;
  assert.equal(retry.ok, true, "the retry returns the EXISTING admission under saturation");
  if (retry.ok) assert.equal(retry.value.admissionId, mA.value.admissionId);
  assert.ok(elapsed < 4000, "the retry NEVER entered the capacity wait (elapsed " + elapsed + "ms)");
  assert.equal(rig.launchCalls.length, 1, "NO new launch/agent/session/reservation");
  // TERMINAL variant: A settles; the retry over the TERMINAL admission
  // still returns the SAME admission (never re-fired), saturated or not.
  rig.releaseGate();
  assert.equal((await waitFor(() => {
    const s = deleg.getStatus(mA.value.missionId, "p1");
    return s.ok && s.value.state === "RESOLVED";
  })), true);
  const retryTerminal = await deleg.delegate(baseReq({ idempotencyKey: "k-r4" }));
  assert.equal(retryTerminal.ok, true);
  if (retryTerminal.ok) assert.equal(retryTerminal.value.state, "RESOLVED");
  assert.equal(rig.launchCalls.length, 1, "the terminal retry NEVER re-fires");
});

test("Ruling-1(5): a MISSING/INCOHERENT accountingBinding after recovery FAILS CLOSED (re-admission)", () => {
  const rig = makeRig();
  const binding = baseBinding({ reservationId: "res-r5" });
  // Seed an OBJECTIVE-BOUND ACCEPTED_NOT_STARTED record (the frozen
  // record schema is UNCHANGED — the binding rides the sidecar):
  const rec = seedRecord({
    admissionId: "adm-r5", missionId: "msn-r5", state: "ACCEPTED_NOT_STARTED",
    idempotencyKey: "k-r5", reservationId: "res-r5",
  });
  rec.missionRef = { ...rec.missionRef, objectiveId: "obj-r5" };
  const write = (sidecar: unknown[]) => {
    mkdirSync(join(rig.dir, "ordis"), { recursive: true });
    writeFileSync(join(rig.dir, "ordis", "admissions.json"), JSON.stringify({
      schemaVersion: "ordis-delegation-store-v1",
      savedAt: Date.now(),
      admissions: [rec],
      cancellations: [], interventions: [], outcomes: [], supersessions: [],
      accountingBindings: sidecar,
    }));
  };
  // (a) MISSING binding (no sidecar entry) => re-admission FAILS CLOSED:
  write([]);
  const missing = rig.makeDeleg().reAdmit("adm-r5", "p1");
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.code, "d001_accounting_binding_missing");
  // (b) COHERENT binding in the sidecar => re-admission proceeds; the
  //     successor INHERITS it and the launch proof carries it BY VALUE:
  write([{ admissionId: "adm-r5", binding }]);
  const okDeleg = rig.makeDeleg();
  const ra = okDeleg.reAdmit("adm-r5", "p1");
  assert.equal(ra.ok, true);
  if (!ra.ok) return;
  assert.equal(rig.launchCalls.length, 1);
  assert.deepEqual(rig.launchCalls[0].proof?.accountingBinding, binding);
  // (c) INCOHERENT binding (malformed sidecar entry) => QUARANTINED at
  //     load => MISSING => re-admission FAILS CLOSED:
  write([{ admissionId: "adm-r5", binding: { ...binding, boundAt: 0 } }]);
  const corrupt = rig.makeDeleg().reAdmit("adm-r5", "p1");
  assert.equal(corrupt.ok, false);
  if (!corrupt.ok) assert.equal(corrupt.code, "d001_accounting_binding_missing");
});

test("Ruling-1(5): a RECOVERED objective-bound record with a MISSING binding FAILS CLOSED at the launch gate (hook NEVER called; fresh admissions stay permissive — the seam owns funding)", async () => {
  const rig = makeRig();
  const task = "recovery launch task";
  const contentHash = delegationContentHash({ principalId: "p1", idempotencyKey: "k-r5c", task, objectiveId: "obj-r5c" });
  const rec = seedRecord({
    admissionId: "adm-r5c", missionId: "msn-r5c", state: "REQUESTED",
    idempotencyKey: "k-r5c", contentHash, task, ceiling: ["tool:read"],
  });
  rec.missionRef = { ...rec.missionRef, objectiveId: "obj-r5c" };
  seedStore(rig.dir, [rec]);
  // The record was LOADED FROM DISK (recovered) and the sidecar binding is
  // MISSING (loss/quarantine/corruption) => the explicit retry completes
  // the REQUESTED admission (mission identity preserved), but the LAUNCH
  // GATE FAILS CLOSED: zero execution claimed.
  const reloaded = rig.makeDeleg();
  const retry = await reloaded.delegate(baseReq({
    idempotencyKey: "k-r5c", task, agentBindingRef: "gab-seed",
    authorityCeiling: ["tool:read"], objectiveId: "obj-r5c",
  }));
  assert.equal(retry.ok, true, "the retry completes the incomplete admission");
  if (!retry.ok) return;
  assert.equal(retry.value.missionId, "msn-r5c");
  assert.equal(rig.launchCalls.length, 0, "the hook was NEVER called — zero execution claimed");
  assert.equal((await waitFor(() => {
    const s = reloaded.getStatus("msn-r5c", "p1");
    return s.ok && s.value.state === "UNRESOLVED";
  })), true);
  const st = reloaded.getStatus("msn-r5c", "p1");
  assert.match(st.ok ? st.value.refusalReason ?? "" : "", /accountingBinding/);
});

test("Ruling-1(6): CURRENT-AUTHORITY variation => exclusively-restrictive revalidation; EXPLICIT modification => idempotency-conflict; ownerRef incoherence => refusal", async () => {
  const rig = makeRig();
  const m1 = await rig.deleg.delegate(baseReq({ idempotencyKey: "k-r6" }));
  assert.equal(m1.ok, true);
  if (!m1.ok) return;
  // (a) CURRENT authority SHRINKS below the conserved ceiling => the retry
  //     REFUSES (revoked authority is NEVER re-exercised):
  rig.setCeiling(["tool:read"]);
  const shrunk = await rig.deleg.delegate(baseReq({ idempotencyKey: "k-r6" }));
  assert.equal(shrunk.ok, false);
  if (!shrunk.ok) assert.equal(shrunk.code, "d001_authority_growth");
  // (b) CURRENT authority GROWS => the retry returns the SAME admission and
  //     the conserved ceiling is NEVER expanded (no implicit delegation):
  rig.setCeiling(["tool:read", "tool:write", "tool:delete"]);
  const grown = await rig.deleg.delegate(baseReq({ idempotencyKey: "k-r6" }));
  assert.equal(grown.ok, true);
  if (grown.ok) assert.equal(grown.value.admissionId, m1.value.admissionId);
  const rec = rig.deleg.admissionForMission(m1.value.missionId);
  assert.deepEqual(rec?.authorityCeiling, ["tool:read", "tool:write"], "the conserved ceiling is NEVER expanded");
  // (c) EXPLICIT modification under a STABLE authority => idempotency conflict:
  rig.setCeiling(["tool:read", "tool:write"]);
  const modified = await rig.deleg.delegate(baseReq({ idempotencyKey: "k-r6", authorityCeiling: ["tool:read", "tool:write", "tool:delete"] }));
  assert.equal(modified.ok, false);
  if (!modified.ok) assert.equal(modified.code, "d001_idempotency_conflict");
  // (d) ownerRef INCOHERENCE (the CURRENT host resolution diverges from the
  //     conserved identity) => FAIL-CLOSED refusal:
  const rig2 = makeRig();
  let flip = false;
  const stateful = rig2.makeDeleg({
    resolveOwnerRef: (p) => flip
      ? { technicalPrincipalId: "tech-X-" + p, logicalOwner: "owner-X-" + p }
      : { technicalPrincipalId: "tech-" + p, logicalOwner: "owner-" + p },
  });
  const m2 = await stateful.delegate(baseReq({ idempotencyKey: "k-r6d" }));
  assert.equal(m2.ok, true);
  flip = true;
  const incoherent = await stateful.delegate(baseReq({ idempotencyKey: "k-r6d" }));
  assert.equal(incoherent.ok, false);
  if (!incoherent.ok) assert.equal(incoherent.code, "d001_owner_ref_incoherent");
});