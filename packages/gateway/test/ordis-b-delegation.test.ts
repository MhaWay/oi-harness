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
  GovernedLaunchResult,
  InterventionRecord,
  JournalObservation,
  MissionEvidence,
  OrdisDelegationOptions,
} from "../src/ordis-delegation.ts";

// ---------------------------------------------------------------------------
// Rig helpers
// ---------------------------------------------------------------------------

interface Rig {
  dir: string;
  deleg: OrdisDelegation;
  audits: Array<{ kind: string; data: Record<string, unknown> }>;
  interventions: InterventionRecord[];
  launchCalls: Array<{ admission: DelegationAdmission; signal: AbortSignal }>;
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
        launchCalls.push({ admission, signal: opts.signal });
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
  const deadlineAt = Date.now() + 600_000;
  const r = await rig.deleg.delegate(baseReq({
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
    const st = rig.deleg.getStatus(admitted.missionId, "p1");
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
  const retry = await reloaded.delegate(baseReq({ idempotencyKey: "key-adm-lo" }));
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
  const retry = await reloaded.delegate(baseReq({ idempotencyKey: "k-ua" }));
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
  const retry = await reloaded.delegate(baseReq({ idempotencyKey: "k-inc", task, authorityCeiling: ["tool:read"] }));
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
  const r = await rig.deleg.delegate(baseReq({ objectiveId: "obj-proj" }));
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const rec = rig.deleg.admissionForMission(r.value.missionId);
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
  const st = rig.deleg.getStatus(r.value.missionId, "p1");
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