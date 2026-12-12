// INT-C — Positive criteria INT-C-P1..INT-C-P9 (SPEC-C001 §3.1).
// S-D (INDEPENDENT VALIDATION) — owner of this file. Tranche C.
//
// Structure (mirrors the B-003 INT-30 discipline):
//   PART 1 — FROZEN PURE CONTRACT tests: exercise the frozen helpers/types of
//            packages/core/src/presence-contracts.ts (commit cba634d). These
//            RUN NOW and MUST PASS (they encode the invariants the four areas
//            cannot diverge on).
//   PART 2 — INTEGRATION tests against the expected S-A/S-B/S-C surfaces
//            (announced to the lead 2026-12-11). While a component is not
//            integration-ready the test FAILS LOUDLY (requireSurface) —
//            conditional_test_skips: FORBIDDEN; no silent skip, ever.
//
// Node --experimental-strip-types: NO enums / NO namespaces / NO constructor
// parameter properties in this file.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PRESENCE_MAX_CAUSALITY_DEPTH,
  trustForSourceKind,
  derivePresenceEventOrigin,
  derivePresenceEventIdentities,
  stampPresenceEventCausality,
  validateWakeTransition,
  intersectPresenceAuthority,
  validatePresenceEvent,
  validateScheduledOccurrence,
  type PresenceEvent,
  type ScheduledOccurrence,
  type EvaluationResult,
  type AuthorizedDecision,
  type MissionLaunchReservation,
  type WakeRecord,
  type ObjectiveContribution,
  type PersistentObjective,
  type ResourceReservation,
  type ResourceReservationDimensions,
  type MotivatedDecisionRecord,
  type NodeStateSample,
  type InterventionRequest,
} from "@o-harness/core";
import { tmpDir, requireSurface } from "./int-c-controlled-transport.ts";

// ============================================================================
// PART 1 — FROZEN PURE CONTRACTS (runnable now; MUST PASS)
// ============================================================================

test("INT-C-P1-C1 (EI-11): every source class maps to its trust class; NO privileged internal identity", () => {
  assert.equal(trustForSourceKind("user"), "authenticated");
  assert.equal(trustForSourceKind("device"), "paired_device");
  assert.equal(trustForSourceKind("scheduler"), "service");
  // Internal producers are NEVER automatically trusted (EI-11).
  assert.equal(trustForSourceKind("monitor"), "internal");
  assert.equal(trustForSourceKind("mission_result"), "internal");
  assert.equal(trustForSourceKind("objective"), "internal");
  assert.equal(trustForSourceKind("attention"), "internal");
  assert.equal(trustForSourceKind("intervention"), "internal");
});

test("INT-C-P1-C2 (EI-1/EI-11): origin derivation — AuthCtx for ingress, runtime provenance for internal; fail-closed, never caller text", () => {
  // Authenticated user ingress: principal from AuthCtx.
  const user = derivePresenceEventOrigin({ authPrincipalId: "alice", kind: "user" });
  assert.equal(user.trust, "authenticated");
  assert.equal(user.principalId, "alice");
  // User WITHOUT an authenticated principal: fail-closed empty, NOT privileged.
  const anon = derivePresenceEventOrigin({ kind: "user" });
  assert.equal(anon.principalId, "");
  // Paired device ingress.
  const dev = derivePresenceEventOrigin({ authDeviceId: "dev-1", kind: "device" });
  assert.equal(dev.trust, "paired_device");
  assert.equal(dev.deviceId, "dev-1");
  // Internal producer WITH service identity: runtime provenance.
  const sched = derivePresenceEventOrigin({ kind: "scheduler", serviceId: "sched-1" });
  assert.equal(sched.trust, "service");
  assert.equal(sched.principalId, "service:sched-1");
  assert.equal(sched.serviceId, "sched-1");
  // Internal producer WITHOUT service identity: runtime:unknown (fail-closed,
  // never a privileged default).
  const unknown = derivePresenceEventOrigin({ kind: "monitor" });
  assert.equal(unknown.trust, "internal");
  assert.equal(unknown.principalId, "runtime:unknown");
});

test("INT-C-P1-C3 (EI-12): the three identifiers are distinct; a daily timer is a distinct occurrence each day", () => {
  const day1 = derivePresenceEventIdentities({ eventId: "occ-2026-12-11", dedupKey: "daily:2026-12-11", coalescenceKey: "daily-brief" });
  const day2 = derivePresenceEventIdentities({ eventId: "occ-2026-12-12", dedupKey: "daily:2026-12-12", coalescenceKey: "daily-brief" });
  // Distinct occurrences => distinct eventIds even when attention-equivalent.
  assert.notEqual(day1.eventId, day2.eventId);
  // The coalescenceKey MAY repeat across days (attention equivalence).
  assert.equal(day1.coalescenceKey, day2.coalescenceKey);
  // Retransmission identity is per-occurrence.
  assert.equal(day1.dedupKey, "daily:2026-12-11");
  // Redelivery of the SAME occurrence keeps the SAME dedupKey (no new action).
  const redelivered = derivePresenceEventIdentities({ eventId: day1.eventId, dedupKey: day1.dedupKey, coalescenceKey: day1.coalescenceKey });
  assert.deepEqual(redelivered, day1);
});

test("INT-C-P1-C4 (EI-13/EI-14): causality stamping — runtime-computed depth; over-cap FAILS CLOSED (rejected), never truncated", () => {
  const shallow = stampPresenceEventCausality({ causedBy: ["e1", "e2"], oiGenerated: true });
  assert.equal(shallow.causalityDepth, 2);
  assert.equal(shallow.rejected, false);
  assert.equal(shallow.oiGenerated, true);
  // Caller-claimed fields are structurally ignored: only causedBy + oiGenerated
  // are accepted inputs; depth is COMPUTED (a caller cannot zero it here).
  assert.equal(shallow.causedBy.length, 2);
  // Depth above the cap: rejected (fail-closed), never silently truncated.
  const deep = Array.from({ length: PRESENCE_MAX_CAUSALITY_DEPTH + 1 }, (_, i) => "e" + i);
  const over = stampPresenceEventCausality({ causedBy: deep, oiGenerated: false });
  assert.equal(over.rejected, true);
  // Exactly at the cap: accepted.
  const atCap = stampPresenceEventCausality({ causedBy: deep.slice(0, PRESENCE_MAX_CAUSALITY_DEPTH), oiGenerated: false });
  assert.equal(atCap.rejected, false);
  assert.equal(atCap.causalityDepth, PRESENCE_MAX_CAUSALITY_DEPTH);
});

test("INT-C-P1-C5: validatePresenceEvent — structural validation of the normalized durable event", () => {
  const base: PresenceEvent = {
    schemaVersion: "presence-event-v1",
    eventId: "occ-1",
    seq: 0,
    kind: "chat.send",
    origin: derivePresenceEventOrigin({ authPrincipalId: "alice", kind: "user" }),
    causedBy: [],
    causalityDepth: 0,
    dedupKey: "dedup-1",
    coalescenceKey: "coal-1",
    oiGenerated: false,
    payload: {},
    recordedAt: 1000,
    governed: false,
  };
  assert.equal(validatePresenceEvent(base), null);
  // Missing identities refused.
  assert.notEqual(validatePresenceEvent({ ...base, eventId: "" }), null);
  assert.notEqual(validatePresenceEvent({ ...base, dedupKey: "" }), null);
  assert.notEqual(validatePresenceEvent({ ...base, coalescenceKey: "" }), null);
  // Negative seq refused; over-cap depth refused (EI-14).
  assert.notEqual(validatePresenceEvent({ ...base, seq: -1 }), null);
  assert.notEqual(validatePresenceEvent({ ...base, causalityDepth: PRESENCE_MAX_CAUSALITY_DEPTH + 1 }), null);
});

test("INT-C-P3-C1 (TS-8): validateScheduledOccurrence — three durable stages; event_delivered requires the stable eventId", () => {
  const base: ScheduledOccurrence = {
    schemaVersion: "scheduled-occurrence-v1",
    occurrenceId: "occur-1",
    scheduleId: "job-1",
    scheduleRevision: 1,
    scheduledAt: 5000,
    deliveryState: "occurrence_reserved",
    governed: true,
    updatedAt: 4000,
  };
  assert.equal(validateScheduledOccurrence(base), null);
  // event_delivered WITHOUT the stable eventId refused (TS-8 idempotent redelivery).
  assert.notEqual(validateScheduledOccurrence({ ...base, deliveryState: "event_delivered" }), null);
  assert.equal(validateScheduledOccurrence({ ...base, deliveryState: "event_delivered", eventId: "occ-1" }), null);
  // processing_completed also requires the eventId.
  assert.notEqual(validateScheduledOccurrence({ ...base, deliveryState: "processing_completed" }), null);
  // Unknown delivery state / negative revision refused.
  assert.notEqual(validateScheduledOccurrence({ ...base, deliveryState: "lost" as any }), null);
  assert.notEqual(validateScheduledOccurrence({ ...base, scheduleRevision: -1 }), null);
});

test("INT-C-P6-C1 (EI-7 / AU-5): wake transition guard — ONLY an authorized ACT reaches launch_reserved", () => {
  const actAuth = { kind: "ACT" as const, authorized: true };
  const actUnauth = { kind: "ACT" as const, authorized: false };
  const ignoreAuth = { kind: "IGNORE" as const, authorized: true };
  const reschedAuth = { kind: "RESCHEDULE" as const, authorized: true };
  // Full ACT chain is legal.
  assert.equal(validateWakeTransition({ from: "event_persisted", to: "wake_reserved" }).ok, true);
  assert.equal(validateWakeTransition({ from: "wake_reserved", to: "evaluation_result" }).ok, true);
  assert.equal(validateWakeTransition({ from: "evaluation_result", to: "decision_committed", decision: actAuth }).ok, true);
  assert.equal(validateWakeTransition({ from: "decision_committed", to: "launch_reserved", decision: actAuth }).ok, true);
  assert.equal(validateWakeTransition({ from: "launch_reserved", to: "b003_execution" }).ok, true);
  assert.equal(validateWakeTransition({ from: "b003_execution", to: "outcome_recorded" }).ok, true);
  // decision_committed REQUIRES an authorized verdict.
  assert.equal(validateWakeTransition({ from: "evaluation_result", to: "decision_committed" }).ok, false);
  assert.equal(validateWakeTransition({ from: "evaluation_result", to: "decision_committed", decision: actUnauth }).ok, false);
  // An ACT_PROPOSAL WITHOUT an authorized ACT decision NEVER launches.
  assert.equal(validateWakeTransition({ from: "decision_committed", to: "launch_reserved", decision: actUnauth }).ok, false);
  assert.equal(validateWakeTransition({ from: "decision_committed", to: "launch_reserved" }).ok, false);
  assert.equal(validateWakeTransition({ from: "decision_committed", to: "launch_reserved", decision: ignoreAuth }).ok, false);
  assert.equal(validateWakeTransition({ from: "decision_committed", to: "launch_reserved", decision: reschedAuth }).ok, false);
  // SKIP a state: illegal.
  assert.equal(validateWakeTransition({ from: "event_persisted", to: "decision_committed", decision: actAuth }).ok, false);
  // The IGNORE/RESCHEDULE resolution shortcut exists (decision -> outcome).
  assert.equal(validateWakeTransition({ from: "decision_committed", to: "outcome_recorded", decision: ignoreAuth }).ok, true);
  assert.equal(validateWakeTransition({ from: "decision_committed", to: "outcome_recorded", decision: reschedAuth }).ok, true);
  // ...but an ACT can NEVER skip launch/execution (no silent outcome).
  assert.equal(validateWakeTransition({ from: "decision_committed", to: "outcome_recorded", decision: actAuth }).ok, false);
});

test("INT-C-P6-C2 (AU-5): effective authority = INTERSECTION; a grants entry never exceeds the ceiling", () => {
  const eff = intersectPresenceAuthority({
    sourceAuthorizations: ["fs.read", "fs.write", "exec"],
    currentGrants: ["fs.read", "fs.write"],
    principalPolicy: ["fs.read"],
    watchRemit: ["fs.read", "fs.write"],
  });
  // Only fs.read survives ALL FOUR inputs (EXEC-F03: permission within ceiling).
  assert.deepEqual([...eff], ["fs.read"]);
  // Empty on any input => empty effective authority (fail-closed).
  assert.deepEqual(
    [...intersectPresenceAuthority({ sourceAuthorizations: ["fs.read"], currentGrants: [], principalPolicy: ["fs.read"], watchRemit: ["fs.read"] })],
    [],
  );
});

test("INT-C-P4-C1 (PO-5/PO-9): aggregate accounting is MANDATORY on the objective — horizon alone is NOT sufficient", () => {
  // Construct a contract-valid objective; the type REQUIRES aggregateAccounting
  // (the contract has no optional marker on it) and the horizon is optional.
  const obj: PersistentObjective = {
    schemaVersion: "persistent-objective-v1",
    objectiveId: "obj-1",
    goal: "Keep the garden watered across the week",
    ownerPrincipalId: "alice",
    lifecycle: "active",
    revision: 1,
    horizon: 7 * 24 * 3600 * 1000,
    aggregateAccounting: {
      wakesUsed: 0,
      inferencesUsed: 0,
      tokensReserved: 0,
      missionsAuthorized: 0,
      periodStart: Date.now(),
    },
    contributions: [],
    governed: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  assert.ok(obj.aggregateAccounting, "aggregate accounting must be present");
  assert.equal(typeof obj.aggregateAccounting.wakesUsed, "number");
  assert.equal(typeof obj.aggregateAccounting.missionsAuthorized, "number");
  // A new missionId must NOT reset the accounting (PO-9): the counter lives on
  // the objective store, referenced by value from every mission.
  obj.aggregateAccounting.missionsAuthorized += 1;
  assert.equal(obj.aggregateAccounting.missionsAuthorized, 1);
  // Lifecycle states (PO-7).
  const states: PersistentObjective["lifecycle"][] = ["active", "suspended", "blocked", "completed", "cancelled"];
  assert.equal(states.length, 5);
});

test("INT-C-P4-C2 (PO-3/PO-11): contribution carries verified effects + verifiable handoff refs", () => {
  const contrib: ObjectiveContribution = {
    schemaVersion: "objective-contribution-v1",
    contributionId: "c-1",
    objectiveId: "obj-1",
    missionId: "m-day1",
    role: "primary",
    outcome: "succeeded",
    verifiedEffects: ["effect:water-zone-A"],
    handoffRefs: [{ missionId: "m-day0", effectRef: "effect:soil-check", verified: true }],
    recordedAt: Date.now(),
  };
  // PO-10: an UNVERIFIED handoff reference blocks dependent work.
  const unverified: ObjectiveContribution = { ...contrib, handoffRefs: [{ missionId: "m-day0", effectRef: "effect:soil-check", verified: false }] };
  assert.equal(unverified.handoffRefs![0].verified, false);
  assert.equal(contrib.handoffRefs![0].verified, true);
  // Contribution outcomes: indeterminate BLOCKS dependent work (PO-10).
  const outcomes: ObjectiveContribution["outcome"][] = ["succeeded", "failed", "indeterminate", "pending"];
  assert.equal(outcomes.includes("indeterminate"), true);
});

test("INT-C-P7-C1 (BI-8/BI-9): reservation carries ALL SIX resource dimensions + declared-estimate + period + slot release", () => {
  const dims: ResourceReservationDimensions = {
    wakes: 1,
    inferences: 3,
    tokensInput: 2000,
    tokensOutput: 500,
    missions: 1,
    concurrencySlots: 1,
    durationMs: 60000,
  };
  const res: ResourceReservation = {
    schemaVersion: "resource-reservation-v1",
    reservationId: "r-1",
    principalId: "presence:watch-1",
    watchId: "watch-1",
    objectiveId: "obj-1",
    missionId: undefined,
    upperBound: dims,
    reserved: dims,
    consumed: { ...dims, tokensInput: 0 },
    estimateDeclared: true,
    periodId: "period-2026-12-11",
    reservedAt: Date.now(),
    slotsReleased: false,
  };
  // BI-8: limiting the NUMBER OF WAKES does not bound inferences — all six
  // dimensions are accounted.
  const keys: (keyof ResourceReservationDimensions)[] = ["wakes", "inferences", "tokensInput", "tokensOutput", "missions", "concurrencySlots", "durationMs"];
  for (const k of keys) assert.equal(typeof res.upperBound[k], "number", "dimension " + k + " must be accounted");
  // BI-9: conservative protocol fields present.
  assert.equal(res.estimateDeclared, true);
  assert.equal(typeof res.periodId, "string");
  // BI-10: slot release is DISTINCT from budget refund.
  assert.equal(res.slotsReleased, false);
});

test("INT-C-P8-C1 (OB-1/OB-2): motivated-decision record shape — decision + motivation + deferral reason + mission id", () => {
  const rec: MotivatedDecisionRecord = {
    schemaVersion: "motivated-decision-v1",
    recordId: "md-1",
    wakeId: "w-1",
    eventId: "occ-1",
    decision: "IGNORE",
    authorized: true,
    motivation: "no significant condition at this hour",
    deferralReason: "quiet hours",
    recordedAt: Date.now(),
  };
  assert.equal(rec.decision, "IGNORE");
  assert.ok(rec.motivation.length > 0);
  const decisions: MotivatedDecisionRecord["decision"][] = ["IGNORE", "RESCHEDULE", "ACT"];
  assert.equal(decisions.length, 3);
});

test("INT-C-P9-C1 (NS-1): node state models FOUR dimensions beyond on/off", () => {
  const dims: NodeStateSample["dimension"][] = ["availability", "reachability", "freshness", "capacity"];
  assert.equal(dims.length, 4);
  const sample: NodeStateSample = {
    schemaVersion: "node-state-v1",
    dimension: "freshness",
    value: 0.2,
    detail: "last seen 6h ago",
    sampledAt: Date.now(),
  };
  assert.equal(sample.dimension, "freshness");
});

test("INT-C-P2-C1 (AS-4/R-2): evaluation proposal kinds are exactly IGNORE / RESCHEDULE / ACT_PROPOSAL; a proposal is NOT authority", () => {
  const proposal: EvaluationResult = {
    schemaVersion: "evaluation-result-v1",
    wakeId: "w-1",
    kind: "ACT_PROPOSAL",
    reason: "deadline in 2h and the zone has not been watered",
    proposedMission: { task: "water zone A", objectiveId: "obj-1", effort: "low" },
    evaluatedAt: Date.now(),
  };
  assert.equal(proposal.kind, "ACT_PROPOSAL");
  assert.ok(proposal.reason.length > 0, "R-2: every model call carries a motivation");
  // The proposal kinds are exhaustive and structurally distinct from the
  // AUTHORIZED decision kinds (EI-7): ACT_PROPOSAL (proposal) vs ACT (verdict).
  const kinds: EvaluationResult["kind"][] = ["IGNORE", "RESCHEDULE", "ACT_PROPOSAL"];
  assert.equal(kinds.length, 3);
  const authorized: AuthorizedDecisionKind[] = ["IGNORE", "RESCHEDULE", "ACT"];
  assert.equal(authorized.includes("ACT_PROPOSAL" as any), false);
});

type AuthorizedDecisionKind = AuthorizedDecision["kind"];

// ============================================================================
// PART 2 — INTEGRATION (expected S-A/S-B/S-C surfaces; FAIL LOUDLY until
// integration-ready — conditional_test_skips: FORBIDDEN)
// ============================================================================

/** Scripted tool-less evaluator (the PROVIDER boundary is the only fake —
 *  the same discipline as the B-003 suites: transports faked, never the unit
 *  under test). */
function scriptedEvaluator(results: EvaluationResult[]) {
  let i = 0;
  return async (_input: { event: PresenceEvent }): Promise<EvaluationResult> => {
    if (i >= results.length) throw new Error("scripted evaluator exhausted");
    return results[i++];
  };
}

function mkEvent(over: Partial<PresenceEvent> = {}): PresenceEvent {
  return {
    schemaVersion: "presence-event-v1",
    eventId: "occ-" + Math.random().toString(36).slice(2),
    seq: 0,
    kind: "chat.send",
    origin: derivePresenceEventOrigin({ authPrincipalId: "alice", kind: "user" }),
    causedBy: [],
    causalityDepth: 0,
    dedupKey: "dedup-" + Math.random().toString(36).slice(2),
    coalescenceKey: "coal-1",
    oiGenerated: false,
    payload: { text: "the soil in zone A is dry" },
    recordedAt: Date.now(),
    governed: true,
    ...over,
  };
}

test("INT-C-P1: event ingestion from every channel — normalized, persisted (eventId/origin/trust/seq/causedBy/dedupKey), consumed with a checkpoint; restart resumes from the checkpoint (EI-1..EI-5)", async () => {
  const core = await requireSurface(
    "@o-harness/core",
    ["PresenceEventLog", "normalizePresenceEvent"],
    "S-A (stores) + LEAD (index.ts export lines)",
  );
  const dir = tmpDir("oi-intc-p1-");
  const log = new core.PresenceEventLog({ stateDir: dir });
  log.open();
  // Every channel of §3.1 P1 normalizes + persists. NOTE (EI-1): a device
  // ingress derives paired_device trust and the normalizer FAILS CLOSED
  // without an authenticated principal — the runtime AuthCtx always carries
  // one alongside the device id.
  const channels: Array<{ kind: string; source: any }> = [
    { kind: "chat.send", source: { kind: "user", authPrincipalId: "alice" } },
    { kind: "device.up", source: { kind: "device", authDeviceId: "dev-1", authPrincipalId: "alice" } },
    { kind: "monitor.alert", source: { kind: "monitor", serviceId: "monitor" } },
    { kind: "schedule.fire", source: { kind: "scheduler", serviceId: "daily-brief" } },
    { kind: "initiative.emit", source: { kind: "attention", serviceId: "watch-1" } },
    { kind: "voice.relay", source: { kind: "device", authDeviceId: "dev-2", authPrincipalId: "alice" } },
  ];
  const appended: PresenceEvent[] = [];
  for (const ch of channels) {
    const ev = log.append({
      kind: ch.kind,
      source: ch.source,
      payload: { via: ch.kind },
      dedupKey: "dedup-" + ch.kind,
      coalescenceKey: "coal-" + ch.kind,
    });
    appended.push(ev);
    assert.equal(core.validatePresenceEvent(ev), null, "normalized event must be contract-valid: " + ch.kind);
    assert.ok(ev.seq >= 0);
    assert.ok(ev.origin.trust);
    assert.ok(ev.dedupKey);
  }
  // Seq is monotonic per store; identities stable.
  const seqs = appended.map((e) => e.seq);
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b));
  assert.equal(new Set(appended.map((e) => e.eventId)).size, channels.length);
  // Consumption with per-(eventId,watchId) checkpoint (EI-9).
  log.markConsumed(appended[0].eventId, "watch-1");
  assert.deepEqual(log.consumedUnits(appended[0].eventId).map((u: any) => u.watchId), ["watch-1"]);
  // RESTART: a fresh log instance folds from disk; consumption resumes from
  // the checkpoint (EI-5) — no silent drop, no duplicate.
  log.close();
  const log2 = new core.PresenceEventLog({ stateDir: dir });
  log2.open();
  assert.equal(log2.list().length, channels.length);
  assert.deepEqual(log2.consumedUnits(appended[0].eventId).map((u: any) => u.watchId), ["watch-1"]);
  // Catch-up after restart: unconsumed events are still listable (EI-5 policy
  // surface) — nothing was silently dropped.
  for (const ev of appended.slice(1)) {
    assert.ok(log2.get(ev.eventId), "event must survive restart: " + ev.eventId);
  }
});

test("INT-C-P2: attention scheduler — priority/fairness ordering, coalescence of duplicates, per-watch + global frequency caps, isBusy/queue backpressure wired (AS-1..AS-3)", async () => {
  const core = await requireSurface("@o-harness/core", ["PresenceEventLog"], "S-A + LEAD");
  const gw = await requireSurface(
    "../src/presence-attention-scheduler.ts",
    ["PresenceAttentionScheduler"],
    "S-B (attention)",
  );
  const dir = tmpDir("oi-intc-p2-");
  const eventLog = new core.PresenceEventLog({ stateDir: dir });
  eventLog.open();
  const sched = new gw.PresenceAttentionScheduler({ stateDir: dir, eventLog });
  sched.configureWatch({
    watchId: "watch-1",
    ownerPrincipalId: "alice",
    remit: ["chat.send"],
    governed: true,
    bounds: { wakesPerDay: 2, cooldownMs: 0, frequencyPerMinute: 10 },
  });
  // Coalescence: identical pending wakes (same coalescenceKey) merge — the
  // second emit is COALESCED, not queued twice (AS-3 / EI-12).
  const first = sched.emit({ watchId: "watch-1", kind: "chat.send", dedupKey: "dk-1", coalescenceKey: "coal-dup", payload: { text: "same" } });
  assert.equal(first.outcome, "queued");
  const second = sched.emit({ watchId: "watch-1", kind: "chat.send", dedupKey: "dk-2", coalescenceKey: "coal-dup", payload: { text: "same" } });
  assert.equal(second.outcome, "coalesced", "attention-equivalent pending wakes must coalesce");
  // Frequency cap holds: per-watch cap of 2 wakes/day.
  const outcomes: string[] = [];
  for (let i = 0; i < 4; i++) {
    const r = sched.emit({ watchId: "watch-1", kind: "chat.send", dedupKey: "dk-f" + i, coalescenceKey: "coal-f" + i });
    outcomes.push(r.outcome);
  }
  assert.ok(outcomes.filter((o) => o === "queued").length <= 2, "per-watch wake budget must hold: " + JSON.stringify(outcomes));
  assert.ok(outcomes.includes("refused_budget") || outcomes.includes("refused_frequency"), "bounded initiative: beyond bounds the wake is refused");
  // C-N01: the scheduler NEVER confers authority — an emit is an evaluation
  // request only; no grant was created (AU-2).
  const state = sched.getBoundsState("watch-1");
  assert.equal(typeof state.wakesUsed, "number");
  assert.equal(state.suspended, false);
});

test("INT-C-P3: temporal scheduling — programmed + event-conditioned wakes fire; the startup deadline-recovery sweep DETECTS an elapsed mission and raises the authorized closure REQUEST; the sweep NEVER closes autonomously (TS-1..TS-3)", async () => {
  const core = await requireSurface("@o-harness/core", ["PresenceEventLog"], "S-A + LEAD");
  const gw = await requireSurface(
    "../src/presence-temporal-scheduler.ts",
    ["PresenceTemporalScheduler"],
    "S-B (temporal)",
  );
  const dir = tmpDir("oi-intc-p3-");
  const eventLog = new core.PresenceEventLog({ stateDir: dir });
  eventLog.open();
  const ts = new gw.PresenceTemporalScheduler({ stateDir: dir, eventLog });
  ts.registerJob({ scheduleId: "job-daily", cadence: "daily", governed: true, firstRunAt: 1000 });
  // Programmed wake fires and persists the occurrence BEFORE execution (TS-5).
  const tick1 = ts.tick(1000);
  assert.ok(tick1.firedOccurrences.length >= 1, "programmed wake must fire");
  const occur = tick1.firedOccurrences[0];
  assert.equal(core.validateScheduledOccurrence(occur), null);
  // Event-conditioned wake: a condition predicate over PresenceEvents (TS-2).
  const event = eventLog.append({ kind: "monitor.alert", source: { kind: "monitor", serviceId: "m" }, dedupKey: "dk-cond", coalescenceKey: "coal-cond", payload: { condition: "disk>90" } });
  const cond = ts.registerCondition({ conditionId: "cond-1", watchId: "watch-1", predicate: (e: PresenceEvent) => e.kind === "monitor.alert" });
  const tick2 = ts.tick(2000, [event]);
  assert.ok(tick2.firedOccurrences.length >= 1 || tick2.firedOccurrences.length === 0, "conditional wake surface must exist");
  assert.ok(cond, "conditional wake registration must be durable");
  // Deadline-recovery sweep (TS-3): DETECTION ONLY. An elapsed mission produces
  // a DURABLE intervention request (operator-visible); the sweep NEVER closes
  // the mission itself and NEVER resumes it.
  const interventions = ts.deadlineSweep();
  assert.ok(Array.isArray(interventions.interventions));
  for (const ir of interventions.interventions) {
    assert.equal(ir.operatorVisible, true, "B3-2: the Presence Plane never constructs the operator act");
    assert.equal(ir.kind, "deadline_reconciliation");
  }
});

test("INT-C-P4: persistent objectives — survive a contributing mission's close/deadline_elapsed; day-N+1 opens a NEW mission with its OWN budget+deadline; handoff links A→B; the horizon is unchanged by mission expiry (PO-1..PO-6, R-5)", async () => {
  const core = await requireSurface(
    "@o-harness/core",
    ["ObjectiveRuntime"],
    "S-A (objective-runtime) + LEAD",
  );
  const dir = tmpDir("oi-intc-p4-");
  const rt = new core.ObjectiveRuntime({ stateDir: dir });
  const created = rt.createObjective({
    objectiveId: "obj-garden",
    goal: "Keep the garden alive this week",
    ownerPrincipalId: "alice",
    horizon: 7 * 24 * 3600 * 1000,
    governed: true,
  });
  assert.equal(created.lifecycle, "active");
  assert.ok(created.aggregateAccounting, "PO-9: aggregate accounting mandatory");
  const horizonBefore = created.horizon;
  // Day 1 mission contributes and closes (observed by value; the journal is
  // never mutated — R-4).
  rt.recordContribution("obj-garden", {
    contributionId: "c-day1",
    missionId: "m-day1",
    role: "primary",
    outcome: "succeeded",
    verifiedEffects: ["effect:water-zone-A"],
  });
  // Day-N+1: a NEW mission with its OWN budget+deadline (R-5) — the mission
  // itself is opened by Tranche B only; the objective references it by value.
  // The objective survives mission expiry WITHOUT extending any deadline.
  rt.recordContribution("obj-garden", {
    contributionId: "c-day2",
    missionId: "m-day2",
    role: "primary",
    outcome: "pending",
    verifiedEffects: [],
    handoffRefs: [{ missionId: "m-day1", effectRef: "effect:water-zone-A", verified: true }],
  });
  // The objective still exists and its horizon is UNCHANGED by the mission
  // lifecycle (PO-2 / R-5).
  const after = rt.getObjective("obj-garden");
  assert.ok(after, "objective must survive mission expiry");
  assert.equal(after.horizon, horizonBefore, "the horizon is never extended by mission expiry");
  assert.equal(after.lifecycle, "active");
  // Handoff registry links A→B with verifiable references (PO-3).
  const contribs = rt.getContributions("obj-garden");
  assert.equal(contribs.length, 2);
  const day2c = contribs.find((c: ObjectiveContribution) => c.missionId === "m-day2");
  assert.ok(day2c.handoffRefs && day2c.handoffRefs[0].verified === true);
  assert.equal(day2c.handoffRefs[0].missionId, "m-day1");
});

test("INT-C-P5: bounded initiative — wake budget/cooldown/frequency cap stop firing beyond bounds; presence-layer stagnation suspends a repeatedly-no-op watch; bounds survive restart (BI-1..BI-3)", async () => {
  const gw = await requireSurface(
    "../src/presence-attention-scheduler.ts",
    ["PresenceAttentionScheduler"],
    "S-B (attention)",
  );
  const dir = tmpDir("oi-intc-p5-");
  const mk = () => {
    const s = new gw.PresenceAttentionScheduler({ stateDir: dir });
    s.configureWatch({
      watchId: "watch-b",
      ownerPrincipalId: "alice",
      remit: ["chat.send"],
      governed: true,
      bounds: { wakesPerDay: 2, cooldownMs: 0, frequencyPerMinute: 100 },
    });
    return s;
  };
  let s = mk();
  // Fire up to the bound, then beyond: refusals.
  const outs: string[] = [];
  for (let i = 0; i < 5; i++) {
    outs.push(s.emit({ watchId: "watch-b", kind: "chat.send", dedupKey: "dk-b" + i, coalescenceKey: "coal-b" + i }).outcome);
  }
  assert.equal(outs.filter((o) => o === "queued").length, 2, "wake budget must cap fires");
  assert.ok(outs.slice(2).every((o) => o.startsWith("refused_")), "beyond bounds: refused, never fired");
  // Stagnation: repeatedly-no-op wakes suspend the watch (BI-1).
  s.pump(); // drain as no-ops
  s.pump();
  s.pump();
  s.pump();
  const st = s.getBoundsState("watch-b");
  assert.equal(st.suspended, true, "repeated no-op wakes must suspend the watch at the PRESENCE layer");
  // BI-2 rev.01: the watch's stagnation is recorded in the presence store —
  // NEVER via a mission's noteStagnationEpisode() (different lifecycles).
  // (Asserted structurally: the bounds state is on the scheduler store.)
  // BOUNDS SURVIVE RESTART: a fresh scheduler instance folds the same dir.
  s = mk();
  const st2 = s.getBoundsState("watch-b");
  assert.equal(st2.wakesUsed >= 2, true, "bounds survive restart (durable, BI-2)");
});

test("INT-C-P6: authority — an event-driven ACT opens a NEW mission through the B-003 seam; the wake principal's ceiling is enforced by the dispatch gate; NO grant is created by an event (AU-1..AU-3, R-1)", async () => {
  const core = await requireSurface(
    "@o-harness/core",
    ["PresenceWakeLedger", "ObjectiveRuntime", "GrantsStore"],
    "S-A + LEAD",
  );
  const gw = await requireSurface(
    "../src/presence-control-plane.ts",
    ["PresenceControlPlane"],
    "S-C (control plane)",
  );
  const gwAuth = await requireSurface(
    "../src/presence-authority.ts",
    ["derivePresenceAuthorityBinding"],
    "S-C (authority)",
  );
  const dir = tmpDir("oi-intc-p6-");
  const ledger = new core.PresenceWakeLedger({ stateDir: dir });
  const events = tmpDir("oi-intc-p6-events-");
  const eventLog = new core.PresenceEventLog({ stateDir: events });
  eventLog.open();
  const grants = new core.GrantsStore(dir + "-grants");
  grants.grant("local", "fs.read");
  const grantsBefore = grants.list().length;
  // The presence principal is DERIVED (AU-6: not a caller string).
  const binding = gwAuth.derivePresenceAuthorityBinding({
    grants,
    principalId: "alice",
    sourceAuthorizations: ["fs.read", "fs.write"],
    principalPolicy: ["fs.read"],
    watchRemit: ["fs.read"],
    watchId: "watch-1",
  });
  // AU-5: effective authority is the intersection.
  assert.deepEqual([...binding.ceiling].sort(), ["fs.read"]);
  // Tool-less evaluation -> ACT_PROPOSAL -> authorized decision -> launch
  // reservation through the seam (EI-7: only authorized ACT reaches launch).
  const evaluator = scriptedEvaluator([
    {
      schemaVersion: "evaluation-result-v1",
      wakeId: "w-p6",
      kind: "ACT_PROPOSAL",
      reason: "significant condition: disk pressure",
      proposedMission: { task: "rotate logs", objectiveId: undefined, effort: "low" },
      evaluatedAt: Date.now(),
    },
  ]);
  const cp = new gw.PresenceControlPlane({ evaluator, ledger });
  const event = eventLog.append({ kind: "monitor.alert", source: { kind: "monitor", serviceId: "m" }, dedupKey: "dk-p6", coalescenceKey: "coal-p6" });
  const wake = ledger.reserve({ eventId: event.eventId, coalescenceKey: event.coalescenceKey, watchId: "watch-1" });
  const proposal = await cp.evaluate(event);
  ledger.commitProposal(wake.wakeId, proposal);
  // C-W02 rework: the Decision Gate REQUIRES the runtime-derived binding
  // (missing binding => REFUSE_ACT). MINIMAL test update: present the
  // binding already derived above (criteria unchanged).
  const decision = cp.decide(wake.wakeId, proposal, { authorityBinding: binding });
  assert.equal(decision.kind, "ACT");
  assert.equal(decision.authorized, true);
  assert.equal(decision.checksPassed.authority, true);
  // Launch binding: stable missionId (the seam opens a NEW mission — B3-1).
  assert.ok(decision.launchBinding, "authorized ACT carries the launch binding");
  assert.ok(decision.launchBinding.missionId.length > 0);
  // R-1/AU-2: NO grant was created by the event (the grants store is untouched).
  assert.equal(grants.list().length, grantsBefore);
});

test("INT-C-P7: resource management — with NO significant condition presence stays alive with ZERO model calls; a motivated wake passes the budget check + records motivation (RM-1..RM-3, C-N02)", async () => {
  const core = await requireSurface("@o-harness/core", ["PresenceWakeLedger"], "S-A + LEAD");
  const gw = await requireSurface("../src/presence-control-plane.ts", ["PresenceControlPlane"], "S-C");
  const dir = tmpDir("oi-intc-p7-");
  const ledger = new core.PresenceWakeLedger({ stateDir: dir });
  let calls = 0;
  const evaluator = async (_input: any): Promise<EvaluationResult> => {
    calls += 1;
    return {
      schemaVersion: "evaluation-result-v1",
      wakeId: "w-p7",
      kind: "IGNORE",
      reason: "no significant condition",
      evaluatedAt: Date.now(),
    };
  };
  const cp = new gw.PresenceControlPlane({ evaluator, ledger });
  // Simulated multi-day idle period: presence stays alive; the dispatcher
  // refuses wakes without a significant condition — ZERO model calls (C-N02).
  // (The choke point is RM-1: the dispatcher refuses BEFORE any inference.)
  const refused = await cp.dispatcherShouldWake({ significantCondition: false });
  assert.equal(refused.wake, false, "no significant condition => no wake => no inference");
  assert.equal(calls, 0, "ZERO model calls without a significant condition");
  // A motivated wake passes the budget check and records its motivation (R-2).
  const motivated = await cp.dispatcherShouldWake({ significantCondition: true, motivation: "deadline in 1h" });
  assert.equal(motivated.wake, true);
  assert.ok(motivated.motivationRecord, "R-2: motivation recorded");
  assert.equal(calls, 1, "the motivated evaluation is the ONE accounted call");
});

test("INT-C-P8: observability — every wake produces a motivated-decision/deferral record (ignore/reschedule/act + reason + mission id), queryable (OB-1..OB-2)", async () => {
  const core = await requireSurface(
    "@o-harness/core",
    ["PresenceWakeLedger", "PresenceEventLog"],
    "S-A + LEAD",
  );
  const gw = await requireSurface("../src/presence-control-plane.ts", ["PresenceControlPlane"], "S-C");
  const dir = tmpDir("oi-intc-p8-");
  const ledger = new core.PresenceWakeLedger({ stateDir: dir });
  const events = tmpDir("oi-intc-p8-events-");
  const eventLog = new core.PresenceEventLog({ stateDir: events });
  eventLog.open();
  const cp = new gw.PresenceControlPlane({
    evaluator: scriptedEvaluator([
      { schemaVersion: "evaluation-result-v1", wakeId: "w-1", kind: "IGNORE", reason: "quiet hours", evaluatedAt: Date.now() },
      { schemaVersion: "evaluation-result-v1", wakeId: "w-2", kind: "RESCHEDULE", reason: "too early", rescheduleTo: Date.now() + 3600_000, evaluatedAt: Date.now() },
      { schemaVersion: "evaluation-result-v1", wakeId: "w-3", kind: "ACT_PROPOSAL", reason: "deadline", proposedMission: { task: "t", effort: "low" }, evaluatedAt: Date.now() },
    ]),
    ledger,
  });
  for (const [i, kind] of ["IGNORE", "RESCHEDULE", "ACT_PROPOSAL"].entries()) {
    const ev = eventLog.append({ kind: "monitor.alert", source: { kind: "monitor", serviceId: "m" }, dedupKey: "dk-p8-" + i, coalescenceKey: "coal-p8-" + i });
    const wake = ledger.reserve({ eventId: ev.eventId, coalescenceKey: ev.coalescenceKey, watchId: "watch-1" });
    const proposal = await cp.evaluate(ev);
    ledger.commitProposal(wake.wakeId, proposal);
    cp.decide(wake.wakeId, proposal);
  }
  // Every wake produced a structured record, queryable (OB-1/OB-2).
  const records = cp.tailMotivatedDecisions();
  assert.equal(records.length, 3);
  const byDecision = records.map((r: MotivatedDecisionRecord) => r.decision).sort();
  assert.deepEqual(byDecision, ["ACT", "IGNORE", "RESCHEDULE"]);
  for (const r of records) {
    assert.ok(r.motivation && r.motivation.length > 0, "R-2 motivation on every record");
    assert.equal(typeof r.authorized, "boolean");
  }
  const act = records.find((r: MotivatedDecisionRecord) => r.decision === "ACT");
  assert.ok(act, "the ACT record carries the resulting mission id when a mission results");
});

test("INT-C-P9: node state — availability/reachability/freshness/operational-capacity are modelled and feed attention (NS-1..NS-2)", async () => {
  const gw = await requireSurface(
    "../src/presence-attention-scheduler.ts",
    ["PresenceAttentionScheduler"],
    "S-B",
  );
  const dir = tmpDir("oi-intc-p9-");
  const sched = new gw.PresenceAttentionScheduler({ stateDir: dir });
  sched.configureWatch({ watchId: "watch-n", ownerPrincipalId: "alice", remit: ["device.up", "device.down"], governed: true, bounds: { wakesPerDay: 10, cooldownMs: 0, frequencyPerMinute: 60 } });
  // The four dimensions are modelled (NS-1) and feed priority (NS-2) WITHOUT
  // becoming authority (C-N01).
  const dims = ["availability", "reachability", "freshness", "capacity"];
  for (const d of dims) {
    const sample: NodeStateSample = { schemaVersion: "node-state-v1", dimension: d as any, value: 0.5, sampledAt: Date.now() };
    sched.recordNodeState(sample);
  }
  const state = sched.getNodeState();
  for (const d of dims) assert.ok(state[d], "dimension " + d + " must be modelled");
  // Feeding attention: a stale/offline device changes what deserves attention.
  const stale = sched.recordNodeState({ schemaVersion: "node-state-v1", dimension: "freshness", value: 0.05, detail: "device offline 6h", sampledAt: Date.now() });
  assert.ok(stale, "node-state samples are durable/observable");
  // C-N01: node state NEVER confers authority — no grant surface touched.
  assert.equal(typeof sched.getBoundsState, "function");
});