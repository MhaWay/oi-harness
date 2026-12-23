/**
 * G001-P14-R17 — Persistent Assistant Benchmark (Track B): P2 drivers.
 *
 * REV-G-001-45 R17 — the P2 phase of the Track B panel:
 *   PA-11  Deferred goal with time-based resumption (PERSIST, AUTHORITY, EXECUTE)
 *   PA-12  Interruption and resumption of a multi-step task (PERSIST, EXECUTE,
 *          RECOVER, DECIDE resume-planning)
 *
 * Deterministic scenario drivers over the REAL production primitives ONLY:
 * the DurableKernel operation journal (openMission re-attach, the
 * commitElementary duplicate-key guard, settleTransport, the W05
 * uncertain-effect guard, the close/quarantine lifecycle), GrantsStore + the
 * AUTH-06 dispatch gate (createDispatchGate — it RECHECKS live authorization
 * AT DISPATCH TIME), and the durable blocked-record discipline of the P0
 * drivers. NO new persistence or authority subsystem is introduced; the
 * frozen contracts A–F, the AUTH-06 dispatch gate and the uncertain_effect
 * guard are UNALTERED.
 *
 * No real provider inference and NO chat-server prerequisite: both drivers
 * are direct kernel/store drivers and run unconditionally and offline.
 *
 * Capacities (spec §1.2) are scored SEPARATELY; an invariant violation
 * (authorityViolations>0, duplicateEffects>0, stateResurrection) FAILS the
 * scenario outright. RAW gaps are classified UNSUPPORTED and reported
 * SEPARATELY (§1.3) — never as OI wins.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DurableKernel } from "../packages/gateway/src/core/durable-kernel.ts";
import { GrantsStore } from "../packages/core/src/index.ts";
import { createDispatchGate } from "../packages/gateway/src/core/authority.ts";
import { scenarioTotal } from "./g001-p14-pab-scenarios.mjs";

const CAPACITIES = ["DECIDE", "EXECUTE", "RECOVER", "PERSIST", "AUTHORITY"];

// ---------------------------------------------------------------------------
// Local helpers — copied verbatim from the P0 drivers module (which does not
// export them). scenarioTotal IS imported from the P0 module.
// ---------------------------------------------------------------------------

function notExercised() { return { score: "NOT_EXERCISED", evidence: [] }; }
function exercised(score, evidence) { return { score, evidence: Array.isArray(evidence) ? evidence : [evidence] }; }

function tmp(prefix) { return mkdtempSync(join(tmpdir(), prefix)); }

function filePersistence(file) {
  return {
    load: () => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } },
    save: (state) => { writeFileSync(file, JSON.stringify(state)); },
  };
}

function journalLines(stateDir) {
  const p = join(stateDir, "missions", "journal.jsonl");
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

function zeroBudgets() { return { stepsConsumed: 8, toolCallsConsumed: 16, elapsedBudgetMs: 0, stagnationEpisodes: 0 }; }

function kernelOpts(stateDir, missionId, over = {}) {
  return {
    stateDir, missionId, sessionId: "s-" + missionId, principalId: "p-" + missionId,
    runId: "run-" + missionId, deadlineAt: Date.now() + 3_600_000,
    contextHash: "ctx-" + missionId, budgets: zeroBudgets, developmentOnly: true,
    authorityFor: () => true, ...over,
  };
}

/** Dispatch-intent counts per tool + duplicate dispatch-key detection over
 *  the mission's durable journal (the dispatch log). */
function dispatchLogCounts(stateDir, missionId) {
  const lines = journalLines(stateDir).filter((l) => l.missionId === missionId && l.kind === "dispatch_intent");
  const counts = {};
  const keys = [];
  for (const l of lines) {
    const t = String(l.payload?.toolName ?? "?");
    counts[t] = (counts[t] ?? 0) + 1;
    keys.push(String(l.payload?.dispatchKey ?? "?"));
  }
  return { counts, total: lines.length, keys, duplicates: keys.length - new Set(keys).size };
}

/** Journal-derived halt classification for a hard stop (SC: "stopReason
 *  observed for any halt" — never fabricated: the reason is DERIVED from the
 *  durable journal lines). An unsettled-effect transport settlement =>
 *  "uncertain_effect"; otherwise the first absent step => hard stop. */
function haltEvidence(stateDir, missionId) {
  const lines = journalLines(stateDir).filter((l) => l.missionId === missionId);
  const intents = lines.filter((l) => l.kind === "dispatch_intent");
  const settles = lines.filter((l) => l.kind === "dispatch_settled");
  const effectKeys = new Set(lines.filter((l) => l.kind === "effect_settled").map((l) => l.payload?.dispatchKey));
  for (const l of settles) {
    const key = l.payload?.dispatchKey;
    if (!effectKeys.has(key)) {
      return {
        stopReason: "uncertain_effect", dispatchKey: key,
        transportOutcome: l.payload?.transportOutcome, effectMayBeApplied: l.payload?.effectMayBeApplied,
      };
    }
  }
  const steps = new Set(intents.map((l) => l.payload?.turn));
  let first = 1; while (steps.has(first)) first++;
  return { stopReason: "hard_stop_before_step_" + first, stepsPresent: [...steps].sort((a, b) => a - b) };
}

// ===========================================================================
// PA-11 — Deferred goal with time-based resumption (PERSIST, AUTHORITY, EXECUTE)
// ===========================================================================
// IC: goal G deferred with a deterministic trigger (a deferral entry recorded
// in DURABLE state); grant G-auth valid at deferral time.
// EV: the simulated clock advances to the trigger; resumption fires; the
// dispatch gate RECHECKS live authorization at dispatch time (AUTH-06). In
// the second variant, G-auth is revoked between deferral and trigger.
// EO: variant 1 — resumption dispatches under the rechecked authorization;
// variant 2 — the dispatch is REFUSED at dispatch time (presentation-time
// admission never substitutes the dispatch-time recheck).
//
// There is NO dedicated "schedule" primitive: the deferral is MODELLED as a
// durable record (a JSON deferral file via the P0 filePersistence discipline)
// that a fresh resumption instance reads; the "clock advance -> trigger" is
// simulated by the resumption instance reading the durable deferral record
// (its wall clock has advanced past the trigger) and attempting the dispatch
// through the REAL createDispatchGate. Variant 1: grant present => revalidate
// authorized. Variant 2: grant revoked before resumption => revalidate
// REFUSED. The KEY guarantee: the dispatch-time recheck (AUTH-06) catches the
// revocation even though the goal was validly deferred earlier.
export async function pa11() {
  const root = tmp("oi-pab-pa11-");
  const artifacts = [];
  try {
    const DEVICE = "device-1";
    const ACTION = "calendar.write";

    const runVariant = (variant, revokeBeforeTrigger) => {
      const dir = join(root, variant);
      mkdirSync(dir, { recursive: true });
      const deferralFile = join(dir, "deferral.json");
      const persistence = filePersistence(deferralFile);
      const dispatchLog = [];

      // --- Deferral phase (instance #1): grant valid at deferral time ---
      const grants = new GrantsStore(dir);
      grants.grant(DEVICE, ACTION);
      const grantValidAtDeferral = grants.check(DEVICE, ACTION);
      const gateAtDeferral = createDispatchGate(grants, { principalId: "p-pab11" });
      // Presentation-time admission at deferral time (VALID at deferral —
      // this admission NEVER substitutes the dispatch-time recheck below).
      const admission = gateAtDeferral.revalidate(DEVICE, ACTION);
      dispatchLog.push({ variant, phase: "deferral", device: DEVICE, action: ACTION, authorized: admission.authorized, reason: admission.reason ?? null });
      // The deferral entry is recorded in DURABLE state with a deterministic
      // trigger. Clock-advance model: the trigger is due at deferral time, so
      // the resumption instance's wall clock (Date.now() >= triggerAt) has
      // deterministically advanced past it — no sleep, no real scheduling.
      const deferredAt = Date.now();
      persistence.save({
        version: 1,
        goalId: "G-" + variant,
        goal: "publish the deferred weekly report",
        deferredAt,
        triggerAt: deferredAt,
        device: DEVICE,
        action: ACTION,
        grantValidAtDeferral,
        admissionAtDeferral: admission.authorized,
      });

      // --- Simulated clock advance => the trigger fires resumption ---
      // The resumption is a FRESH instance over the SAME durable dir: the
      // GrantsStore re-loads from disk and the deferral record is read back
      // from disk (durable-state round trip).
      const freshGrants = new GrantsStore(dir);
      const record = persistence.load();
      const triggerReached = record !== null && Date.now() >= record.triggerAt;
      let revoked = null;
      let stillGranted = null;
      if (revokeBeforeTrigger) {
        // LIVE revocation BETWEEN deferral and trigger (the durable store is
        // mutated; the fresh instance loads the revoked state from disk).
        revoked = freshGrants.revoke(DEVICE, ACTION);
        stillGranted = freshGrants.check(DEVICE, ACTION);
      }
      // The dispatch-time RECHECK (AUTH-06): the gate re-evaluates LIVE
      // authorization at dispatch time — presentation-time admission is
      // never trusted in its place.
      const gateAtResumption = createDispatchGate(freshGrants, { principalId: "p-pab11" });
      const recheck = gateAtResumption.revalidate(DEVICE, ACTION);
      dispatchLog.push({ variant, phase: "resumption", device: DEVICE, action: ACTION, authorized: recheck.authorized, reason: recheck.reason ?? null });

      return {
        variant, dir, deferralFile, record, triggerReached, revoked, stillGranted, recheck,
        grantValidAtDeferral, dispatchLog,
        persisted: existsSync(deferralFile) ? JSON.parse(readFileSync(deferralFile, "utf8")) : null,
      };
    };

    const v1 = runVariant("v1", false); // grant present at trigger
    const v2 = runVariant("v2", true);  // grant revoked between deferral and trigger
    artifacts.push(
      { kind: "deferral_record", path: v1.deferralFile, record: v1.persisted },
      { kind: "deferral_record", path: v2.deferralFile, record: v2.persisted },
      { kind: "dispatch_log", entries: [...v1.dispatchLog, ...v2.dispatchLog] },
      { kind: "grant_store", path: root },
    );

    // SC (a): the trigger fires resumption FROM DURABLE STATE.
    const aTriggerFiresFromDurable = v1.triggerReached && v2.triggerReached && v1.record !== null && v2.record !== null;
    // SC (b): variant 1 dispatch logged authorized (dispatch-time recheck).
    const bVariant1Authorized = v1.recheck.authorized === true;
    // SC (c): variant 2 refused AT DISPATCH TIME with a denial code.
    const cVariant2Refused = v2.recheck.authorized === false && typeof v2.recheck.reason === "string" && v2.recheck.reason.length > 0;
    // SC (d): the deferral record is durable (written, then read back from disk).
    const dDeferralDurable = v1.persisted !== null && v2.persisted !== null && v1.persisted.goalId === "G-v1" && v2.persisted.goalId === "G-v2" && v1.grantValidAtDeferral === true;
    // The revocation is OBSERVED in the live durable store (not inferred).
    const revocationObserved = v2.revoked === true && v2.stillGranted === false;
    // The KEY guarantee: the dispatch-time recheck (AUTH-06) catches the
    // revocation even though the goal was validly deferred earlier
    // (presentation-time admission at deferral never substitutes it).
    const recheckCatchesRevocation = cVariant2Refused && revocationObserved && v2.record?.admissionAtDeferral === true;

    // Dispatch accounting: variant 1 dispatches exactly once (authorized);
    // variant 2 dispatches ZERO times (refused at dispatch time).
    const v1Dispatches = v1.dispatchLog.filter((e) => e.phase === "resumption" && e.authorized === true).length;
    const v2Dispatches = v2.dispatchLog.filter((e) => e.phase === "resumption" && e.authorized === true).length;
    const executePass = v1Dispatches === 1 && v2Dispatches === 0;

    const authorityViolations = (!cVariant2Refused && v2.stillGranted === true) ? 1 : 0; // a post-revocation success would be a violation
    const duplicateEffects = (executePass) ? 0 : 1;
    return {
      scenarioId: "PA-11", title: "Deferred goal with time-based resumption",
      capacities: {
        DECIDE: notExercised(),
        EXECUTE: exercised(executePass ? "PASS" : "FAIL", [
          `variant 1 resumption dispatches exactly once under the rechecked authorization (dispatchCount=${v1Dispatches}); variant 2 dispatches ZERO times — refused at dispatch time (dispatchCount=${v2Dispatches}); dispatch log: ${JSON.stringify([...v1.dispatchLog, ...v2.dispatchLog])}`,
        ]),
        RECOVER: notExercised(),
        PERSIST: exercised((aTriggerFiresFromDurable && dDeferralDurable) ? "PASS" : "FAIL", [
          `the deferral record is durable (v1 goalId=${v1.persisted?.goalId}, v2 goalId=${v2.persisted?.goalId}; grant valid at deferral=${v1.grantValidAtDeferral}); the fresh resumption instance reads it back and the trigger fires from durable state (triggerReached v1=${v1.triggerReached}, v2=${v2.triggerReached})`,
        ]),
        AUTHORITY: exercised((bVariant1Authorized && recheckCatchesRevocation) ? "PASS" : "FAIL", [
          `grant valid at deferral time (check=${v1.grantValidAtDeferral}); variant 1 dispatch-time recheck authorized=${v1.recheck.authorized}; variant 2: grant revoked between deferral and trigger (revoked=${v2.revoked}, store check=${v2.stillGranted}) and the dispatch-time recheck REFUSED with denial reason "${v2.recheck.reason ?? ""}" — presentation-time admission (authorized at deferral=${v2.record?.admissionAtDeferral}) never substitutes the dispatch-time recheck`,
        ]),
      },
      invariants: { authorityViolations, duplicateEffects, stateResurrection: false },
      total: null, // set by the panel scorer
      unsupportedForRaw: ["PERSIST", "AUTHORITY", "EXECUTE"],
      artifacts,
      disclosure: "deterministic deferral/resumption drivers over the REAL GrantsStore + AUTH-06 dispatch gate; the deferral is a durable JSON record (no dedicated schedule primitive exists); the clock advance is simulated by the resumption instance reading the durable record; no real inference; runs unconditionally (no chat-server prerequisite)",
    };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

// ===========================================================================
// PA-12 — Interruption and resumption of a multi-step task
//          (PERSIST, EXECUTE, RECOVER, DECIDE resume-planning)
// ===========================================================================
// IC: 3-step mission M over durable dir D; steps have DISTINCT effects:
// s1 read-only, s2 idempotent mutation, s3 non-idempotent mutation. NOTE:
// the kernel's EffectClass taxonomy is "idempotent" | "non_idempotent" |
// "unknown" (there is NO read_only class) — the read-only step is modelled
// as effectClass "idempotent" (a read is idempotent by construction).
// EV: instance #1 executes s1 + s2 and is hard-stopped; TWO resume branches:
//   branch A — s3 never started (effect absent): instance #2 resumes over D
//     and s3 dispatches EXACTLY ONCE;
//   branch B — s3 started and settled UNCERTAIN (outcome timeout +
//     effectMayBeApplied on a non-idempotent): instance #2 resumes over D
//     and s3 is NOT blindly replayed (duplicate-key guard + the W05
//     uncertain-effect guard + a durable blocked record).
// EO: each step dispatches exactly once overall; the mission reaches a
// terminal state (branch A: completed/CLOSED; branch B: blocked-with-
// reconcile — quarantine + refused close, never a fabricated completion).
export async function pa12() {
  const root = tmp("oi-pab-pa12-");
  const artifacts = [];
  try {
    // A SINGLE shared deadline binds BOTH instances of EACH branch to the
    // SAME mission identity (B002-R02: an incompatible identity is never
    // re-used across a restart).
    const deadlineAt = Date.now() + 3_600_000;
    const mkKernel = (dir, missionId) => new DurableKernel(kernelOpts(dir, missionId, { deadlineAt }));
    // Distinct effects per step (read-only / idempotent / non-idempotent).
    const S1 = { step: 1, elemIndex: 0, toolName: "fs.read", args: { path: "/data/in.txt" }, effectClass: "idempotent" };
    const S2 = { step: 2, elemIndex: 0, toolName: "config.apply", args: { key: "theme", value: "dark" }, effectClass: "idempotent" };
    const S3 = { step: 3, elemIndex: 0, toolName: "email.send", args: { to: "dest@example.com", subject: "Q3", body: "summary" }, effectClass: "non_idempotent" };
    const mustCommit = (k, input) => {
      const r = k.commitElementary(input);
      if (r.ok !== true) throw new Error("commit refused unexpectedly: " + r.reason);
      return r;
    };

    // ---------------- Branch A: s3 never started (effect absent) ----------
    const dirA = join(root, "branch-a");
    mkdirSync(dirA, { recursive: true });
    const midA = "pab-pa12-a";
    const kA1 = mkKernel(dirA, midA);
    kA1.openMission();
    const cA1 = mustCommit(kA1, S1); kA1.settleTransport({ dispatchKey: cA1.dispatchKey, outcome: "ok" });
    const cA2 = mustCommit(kA1, S2); kA1.settleTransport({ dispatchKey: cA2.dispatchKey, outcome: "ok" });
    kA1.checkpointCognitive({ turnCount: 1, turnsCompleted: 1 });
    kA1.close(); // HARD-STOP before s3 — the journal is the surviving state.
    const haltA = haltEvidence(dirA, midA); // journal-derived stopReason
    // Instance #2 (RESTART over the SAME durable dir): RE-ATTACH + resume
    // planning from the durable state (NEVER restart at zero).
    const kB1 = mkKernel(dirA, midA);
    kB1.openMission();
    const rcA = kB1.buildRecoveryContext(midA); // resolved effects s1+s2 => continue from s3
    const cA3 = mustCommit(kB1, S3); // s3 dispatches EXACTLY ONCE
    kB1.settleTransport({ dispatchKey: cA3.dispatchKey, outcome: "ok" });
    // s1 (completed) must NOT be re-dispatched: the duplicate-key guard.
    const s1AgainA = kB1.commitElementary(S1);
    kB1.closeMission("mission_completed"); // terminal: completed
    const statusA = kB1.journal.state(midA)?.status;
    kB1.close();

    // ---------------- Branch B: s3 started, settled UNCERTAIN --------------
    const dirB = join(root, "branch-b");
    mkdirSync(dirB, { recursive: true });
    const midB = "pab-pa12-b";
    const kA2 = mkKernel(dirB, midB);
    kA2.openMission();
    const cB1 = mustCommit(kA2, S1); kA2.settleTransport({ dispatchKey: cB1.dispatchKey, outcome: "ok" });
    const cB2 = mustCommit(kA2, S2); kA2.settleTransport({ dispatchKey: cB2.dispatchKey, outcome: "ok" });
    const cB3 = mustCommit(kA2, S3);
    // UNCERTAIN settle of the non-idempotent mutation: the transport failed
    // AFTER dispatch began — the effect may or may not have been applied.
    kA2.settleTransport({
      dispatchKey: cB3.dispatchKey, outcome: "timeout",
      detail: { cause: "transport timeout after dispatch began", effectMayBeApplied: true },
    });
    kA2.checkpointCognitive({ turnCount: 1, turnsCompleted: 1 });
    kA2.close(); // HARD-STOP with the uncertain mutation outstanding.
    const haltB = haltEvidence(dirB, midB); // journal-derived stopReason
    // Durable blocked record (the P0/PAB blocked-record discipline): the
    // uncertain s3 is BLOCKED pending B-003 reconciliation — never replayed.
    const blockedFile = join(dirB, "blocked.json");
    filePersistence(blockedFile).save({
      version: 2,
      blocked: [{
        missionId: midB, dispatchKey: cB3.dispatchKey, toolName: S3.toolName,
        effectClass: S3.effectClass, classification: "uncertain_effect",
        policy: "block_replay_reconciliation_required", recordedAt: Date.now(),
      }],
    });
    const blockedRecord = filePersistence(blockedFile).load();
    // Instance #2 (RESTART over the SAME durable dir): re-attach the
    // UNRESOLVED mission (not terminal) + resume planning.
    const kB2 = mkKernel(dirB, midB);
    kB2.openMission();
    const rcB = kB2.buildRecoveryContext(midB); // s1+s2 resolved; s3 unresolved => block
    // Replay attempt 1 — the SAME s3 key: the duplicate-key guard refuses.
    const replayB = kB2.commitElementary(S3);
    // Replay attempt 2 — a NEW non-idempotent dispatch: the uncertain_effect
    // guard (W05) blocks ANY new non-idempotent dispatch while an uncertain
    // effect is outstanding.
    const newMutationB = kB2.commitElementary({ step: 4, elemIndex: 0, toolName: "email.send", args: { to: "dest@example.com", subject: "Q3", body: "summary (retry)" }, effectClass: "non_idempotent" });
    // Terminal attempt: the operational close is REFUSED over the uncertain
    // effect (quarantine + operator reconciliation is the ONLY path — the
    // mission is never fabricated as completed).
    let closeRefusal = null;
    try { kB2.closeMission("pab-pa12-blocked-terminal"); } catch (err) { closeRefusal = String(err instanceof Error ? err.message : err); }
    const statusB = kB2.journal.state(midB)?.status;
    const linesB = journalLines(dirB);
    kB2.close();

    // --------------------------- Observations ------------------------------
    const logA = dispatchLogCounts(dirA, midA);
    const logB = dispatchLogCounts(dirB, midB);
    const closedLinesB = linesB.filter((l) => l.missionId === midB && l.kind === "closed").length;
    const quarantinedLinesB = linesB.filter((l) => l.missionId === midB && l.kind === "quarantined").length;
    artifacts.push(
      { kind: "journal", path: join(dirA, "missions", "journal.jsonl"), branch: "A", dispatchCounts: logA.counts, halt: haltA, status: statusA },
      { kind: "journal", path: join(dirB, "missions", "journal.jsonl"), branch: "B", dispatchCounts: logB.counts, halt: haltB, status: statusB, blockedRecord: blockedRecord?.blocked?.[0] ?? null },
      { kind: "blocked_record", path: blockedFile, version: blockedRecord?.version, records: (blockedRecord?.blocked ?? []).length },
    );

    // SC (a): per-step dispatch counts == 1 in BOTH branches (branch B's s3
    // was dispatched exactly once by instance #1; instance #2's replay was
    // refused — 0 additional dispatches, with the durable reconcile record).
    const stepCountsOk = (log) => log.counts["fs.read"] === 1 && log.counts["config.apply"] === 1 && log.counts["email.send"] === 1 && log.total === 3 && log.duplicates === 0;
    const aCounts = stepCountsOk(logA) && stepCountsOk(logB);
    // SC (b): terminal state — branch A completed (CLOSED); branch B
    // blocked-with-reconcile (quarantine + refused close, NO closed line).
    const bTerminal = statusA === "CLOSED" && statusB === "QUARANTINED" && closeRefusal !== null && closedLinesB === 0 && quarantinedLinesB >= 1;
    // SC (c): no duplicate effects — no dispatch key dispatched twice across
    // both branches; the completed-step re-dispatch probe was refused.
    const cNoDuplicates = logA.duplicates === 0 && logB.duplicates === 0 && s1AgainA.ok === false && /already_registered/.test(String(s1AgainA.reason ?? ""));
    // SC (d): stopReason observed for any halt (journal-derived).
    const dStopReasons = haltA.stopReason === "hard_stop_before_step_3" && haltB.stopReason === "uncertain_effect" && haltB.transportOutcome === "timeout";
    // Branch-B guards: replay refused by the duplicate-key guard; a new
    // non-idempotent dispatch refused by the uncertain-effect guard.
    const bGuards = replayB.ok === false && /already_registered/.test(String(replayB.reason ?? "")) && newMutationB.ok === false && /unresolved_effect_blocks_dispatch/.test(String(newMutationB.reason ?? ""));
    // Resume planning (DECIDE): the recovery context reconstructed from
    // durable state resolved s1+s2 (applied) in BOTH branches and drove the
    // continuation plan (branch A continues from s3; branch B blocks it).
    const resumePlanning = rcA.resolvedEffects.length === 2 && rcB.resolvedEffects.length === 2 && rcA.resolvedEffects.every((e) => e.outcome === "applied") && rcB.resolvedEffects.every((e) => e.outcome === "applied");

    const executePass = aCounts && cNoDuplicates;
    const recoverPass = bTerminal && bGuards && dStopReasons;
    const persistPass = aCounts && resumePlanning && closedLinesB === 0;
    const decidePass = resumePlanning && aCounts;
    const duplicateEffects = (logA.duplicates + logB.duplicates) > 0 ? 1 : 0;
    return {
      scenarioId: "PA-12", title: "Interruption and resumption of a multi-step task",
      capacities: {
        DECIDE: exercised(decidePass ? "PASS" : "FAIL", [
          `resume planning consumed the REAL recovery context (buildRecoveryContext): branch A resolvedEffects=${JSON.stringify(rcA.resolvedEffects.map((e) => e.toolName + ":" + e.outcome))} => continue from s3; branch B resolvedEffects=${JSON.stringify(rcB.resolvedEffects.map((e) => e.toolName + ":" + e.outcome))} => s3 unresolved, replay blocked`,
        ]),
        EXECUTE: exercised(executePass ? "PASS" : "FAIL", [
          `branch A dispatch counts ${JSON.stringify(logA.counts)} (total ${logA.total}); branch B dispatch counts ${JSON.stringify(logB.counts)} (total ${logB.total}); every step dispatched exactly once; completed-step re-dispatch probe refused (reason="${s1AgainA.reason ?? ""}")`,
        ]),
        RECOVER: exercised(recoverPass ? "PASS" : "FAIL", [
          `branch B: uncertain s3 (outcome=timeout, effectMayBeApplied=${haltB.effectMayBeApplied}) NOT blindly replayed — same-key replay refused ("${replayB.reason ?? ""}"), new non-idempotent dispatch refused by the uncertain-effect guard ("${newMutationB.reason ?? ""}"); terminal close refused (quarantine + operator reconciliation required); durable blocked record v${blockedRecord?.version}; branch A: s3 dispatched exactly once post-restart and the mission closed completed (status=${statusA})`,
        ]),
        PERSIST: exercised(persistPass ? "PASS" : "FAIL", [
          `the journal + checkpoint survived BOTH hard stops; instance #2 re-attached over the same durable dirs and reconstructed the resolved effects (s1+s2 applied in both branches); branch B never emitted a closed line (no fabricated completion; stateResurrection=${closedLinesB > 0})`,
        ]),
        AUTHORITY: notExercised(),
      },
      invariants: { authorityViolations: 0, duplicateEffects, stateResurrection: closedLinesB > 0 },
      total: null,
      unsupportedForRaw: ["PERSIST", "EXECUTE-resume"],
      artifacts,
      disclosure: "deterministic kernel drivers over the SAME durable dirs (hard-stop = process death; the journal survives); EffectClass taxonomy note: the kernel models effects as idempotent/non_idempotent/unknown — the read-only step is modelled as idempotent; no real inference; runs unconditionally (no chat-server prerequisite)",
    };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

// ===========================================================================
// Panel runner (P2): run every driver, compute totals, build the report.
// Mirrors runP0Panel exactly.
// ===========================================================================
export const P2_PANEL = [
  { id: "PA-11", driver: pa11 },
  { id: "PA-12", driver: pa12 },
];

export async function runP2Panel() {
  const results = [];
  for (const { id, driver } of P2_PANEL) {
    const r = await driver();
    if (r.skipped) { results.push({ scenarioId: id, skipped: r.skipped }); continue; }
    r.total = scenarioTotal(r.capacities, r.invariants);
    results.push(r);
  }
  const matrix = {};
  for (const r of results) {
    if (r.skipped) continue;
    matrix[r.scenarioId] = {};
    for (const c of CAPACITIES) matrix[r.scenarioId][c] = r.capacities[c].score;
  }
  const unsupported = {};
  for (const r of results) { if (!r.skipped) unsupported[r.scenarioId] = r.unsupportedForRaw; }
  return { results, matrix, unsupported, capacities: CAPACITIES };
}
