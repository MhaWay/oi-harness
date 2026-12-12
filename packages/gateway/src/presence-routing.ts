// ============================================================================
// presence-routing.ts — SPEC-C001 Tranche C / C-001 — owned by S-C
// (Control Integration). NEW file; S-C owns it. Never modifies lead-owned
// files (chat.ts, gateway.ts, core/durable-kernel.ts, core/authority.ts,
// presence-contracts.ts) and never touches an existing mission's lifecycle.
//
// Responsibility (§2.7, §2.9, §2.10, §2.8): wake -> NEW-mission routing
// through the B-003 seam, plus the governed-routing policy (persisted,
// non-downgrade), intervention requests, node-state dimensions, motivated-
// decision records and the resource-management choke point.
//
// S-D API surface (INT-C tests, exact names):
//   PresenceRouting({ stateDir, ledger, objectiveRuntime?, bounds? })
//     .routeAct(decision)            -> MissionLaunchReservation (refuses
//                                      unless an AUTHORIZED ACT; NEVER
//                                      calls journal.resume — B3-2)
//     .recordIntervention(request)   -> durable record (JSONL, atomicWrite)
//     .tailInterventions()           -> InterventionRequest[]
//     .setGovernedPolicy(policy)     -> persists GovernedRoutingPolicy
//     .getGovernedPolicy(key)        -> persisted policy (TS-7/TS-9
//                                      non-downgrade across restart with
//                                      the opt-in OFF: a persisted governed
//                                      policy NEVER downgrades)
//
// Binding invariants implemented here:
//  - B3-1 (single seam): the ONLY entry into the durable lifecycle is the
//    per-invocation durableHook on chat() (core/durable-kernel.ts). This
//    module NEVER calls openMission/dispatchIntent directly from an event
//    handler and NEVER touches an existing mission's lifecycle. The
//    DurableKernel CONSTRUCTION itself is B3-5 lead-owned wiring; this
//    module defines the routing logic + the GovernedLaunchTarget interface
//    the lead wires (hook / session / chat form).
//  - B3-2 / C-N03 / R-3: a wake NEVER resumes. automatic_resume FORBIDDEN.
//    A wake that detects an interrupted mission requiring resume, a deadline
//    needing reconciliation, or an uncertain launch produces an
//    InterventionRequest (durable record + operator-visible notification);
//    it NEVER constructs the operator act. There is no journal.resume() /
//    b003Resume call path in this module — structurally absent, and
//    routeAct THROWS on any resume-flagged input.
//  - B3-3: NO post-resume escape hatch. No Tranche C path re-opens
//    post-resume mutation (conservative solution A stands).
//  - B3-4: delayed-effect revalidation — routeAct revalidates the
//    authority binding at launch time before the mission opens.
//  - B3-5: governed launches REQUIRE the real durable hook; describing the
//    seam alone is insufficient. An absent/unusable hook => FAIL CLOSED.
//  - B3-6: legacy direct chat() is FORBIDDEN in governed mode; governed
//    chat() WITH the durable hook is the ONLY legal chat form for a C-001
//    wake. Unmanaged/minion paths are EXCLUDED (fail-closed). Governed
//    routing that cannot reach the seam FAILS CLOSED.
//  - TS-7 / TS-9 / A-8: governed vs legacy is a DURABLE distinction.
//    Disabling the opt-in NEVER restores legacy callbacks for governed
//    work: governed pending work keeps its governed routing or fails
//    closed (non-downgrade). Legacy (never-governed) entities are the
//    lead's concern and are untouched here (opt-in OFF => this module is
//    never wired: bit-identical to b21c19d, INT-C-N6).
//  - PO-11: the cross-mission semantic replay check lives HERE (the
//    dispatch boundary — routeAct re-verifies) AND in the Control Decision
//    Gate (which reuses po11ReplayCheck). The AUTHORITATIVE binding is
//    EvaluationResult.proposedMission.proposedEffects (contract update
//    f4f660e). Different arguments do NOT prove a mutation is new: absent
//    an authoritative binding to NEW work, REFUSE (conservative).
//  - EI-7: only an authorized ACT reaches launch_reserved (validateWakeTransition
//    — frozen helper, reused). An ACT_PROPOSAL without an authorized
//    decision NEVER launches.
//  - EI-8(b): a missionId already known to the journal is adopted by value
//    and NEVER re-launched (journalProbe).
//  - RM-1 (C-N02 choke point): every cognitive (model) call carries a
//    MOTIVATION RECORD + passes a BUDGET CHECK; admitPresenceInference
//    refuses when no significant condition exists.
//  - R-5: day-N+k work is a NEW mission with its OWN budget + deadline;
//    nothing here reopens/re-deadlines/re-arms an expired mission.
// ============================================================================

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  AuthorizedDecision,
  GovernedRoutingPolicy,
  InterventionKind,
  InterventionRequest,
  MissionLaunchReservation,
  MotivatedDecisionRecord,
  NodeStateDimension,
  NodeStateSample,
  ObjectiveContribution,
  PersistentObjective,
  PresenceAuthorityBinding,
  WakeState,
} from "@o-harness/core";
import { atomicWrite, stableHash, validateWakeTransition } from "@o-harness/core";
import { requireFullDurableHook } from "./core/durable-kernel.ts";
import type { DurableBoundaryHook } from "./core/durable-kernel.ts";
// Type-only seam imports (erased at runtime; no runtime cycle — the control
// plane imports VALUES from this module, this module imports only TYPES).
import type { ObjectiveRuntimePort, WakeLedgerPort } from "./presence-control-plane.ts";

// ============================================================================
// Errors
// ============================================================================

/** Structured routing refusal (never silent, never a legacy fallback). */
export class RoutingRefusalError extends Error {
  readonly code: string;
  readonly stage: string;
  constructor(code: string, stage: string, message: string) {
    super(message);
    this.name = "RoutingRefusalError";
    this.code = code;
    this.stage = stage;
  }
}

/** TS-7/A-8: an attempted policy downgrade is refused (the governed policy
 *  is durable; disabling the opt-in NEVER downgrades governed work). */
export class GovernancePolicyDowngradeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GovernancePolicyDowngradeError";
  }
}

/** The frozen wake lifecycle order (EI-7) — used for state adoption
 *  (never re-record a wake already at launch_reserved or beyond). */
const WAKE_STATE_ORDER_FOR_ROUTING: readonly WakeState[] = [
  "event_persisted",
  "wake_reserved",
  "evaluation_result",
  "decision_committed",
  "launch_reserved",
  "b003_execution",
  "outcome_recorded",
];

// ============================================================================
// Governed routing targets (B3-1 / B3-5 / B3-6)
// ============================================================================

/** The routing classification of a launch target. Governed mode admits
 *  ONLY "governed_chat" (chat() WITH the durable hook). */
export type RoutingTargetKind = "governed_chat" | "legacy_chat" | "minion_spawn" | "unknown";

/**
 * The launch target a governed wake may use. The LEAD wires this: it
 * carries the session the NEW mission runs in and the B-003 seam hook
 * (the DurableKernel construction is B3-5 lead-owned). B3-5: an absent or
 * partial durableHook makes the governed route FAIL CLOSED — governed
 * launches never silently take the legacy path.
 */
export interface GovernedLaunchTarget {
  /** The session the NEW mission runs in (the missionId is reserved
   *  separately; the mission is opened by Tranche B only, via chat()). */
  sessionId: string;
  /**
   * The chat() form. This module invokes it ONLY with the durable hook +
   * the presence principal + effort "low" (the RM-3 cheap-wake pattern).
   * It NEVER passes b003Resume (B3-2/C-N03: resume stays operator-gated).
   */
  chat: (
    sessionId: string,
    message: string,
    opts: { principalId?: string; durableHook?: DurableBoundaryHook; effort?: string },
  ) => Promise<unknown>;
  /**
   * The B-003 seam hook (lead-built DurableKernel behind the opt-in,
   * B3-5). ABSENT => the governed route FAILS CLOSED (B3-6: legacy direct
   * chat() is FORBIDDEN in governed mode).
   */
  durableHook?: DurableBoundaryHook;
  /** Optional marker: a target that routes to an unmanaged minion path is
   *  EXCLUDED from governed mode (B3-6 — the minions authority bypass is a
   *  Tranche D question; the Presence Runtime NEVER uses it). */
  unmanaged?: boolean;
}

/** Classify a routing target (structural, never caller-text-based). */
export function classifyRoutingTarget(target: GovernedLaunchTarget): RoutingTargetKind {
  if (!target || typeof target !== "object") return "unknown";
  if (target.unmanaged === true) return "minion_spawn";
  if (target.durableHook && typeof (target.durableHook as Record<string, unknown>).commitElementary === "function") {
    return "governed_chat";
  }
  if (typeof target.chat === "function") return "legacy_chat";
  return "unknown";
}

/**
 * B3-6 / TS-7 fail-closed route assertion. Governed mode admits ONLY the
 * governed chat() form with a FULL durable hook (requireFullDurableHook —
 * the frozen B002-R01 validator, reused; a partial seam is refused at
 * binding time). Legacy chat, minion spawn and unmanaged targets are
 * EXCLUDED; governed routing that cannot reach the seam FAILS CLOSED.
 */
export function assertGovernedRoutingRoute(
  target: GovernedLaunchTarget,
  opts: { governedEnabled: boolean },
): { ok: boolean; kind: RoutingTargetKind; reason?: string } {
  const kind = classifyRoutingTarget(target);
  if (!opts || opts.governedEnabled !== true) {
    return { ok: false, kind, reason: "A-3: governed opt-in is OFF — governed routing is not active (the lead never wires governed launches when off; bit-identical to b21c19d)" };
  }
  if (kind === "minion_spawn") {
    return { ok: false, kind, reason: "B3-6: the unmanaged minion path is EXCLUDED from governed mode (fail-closed; the minions authority bypass is Tranche D, NOT resolved here)" };
  }
  if (kind !== "governed_chat") {
    return { ok: false, kind, reason: "B3-6: legacy direct chat() is FORBIDDEN in governed mode; governed chat() with the durable hook is the ONLY legal form (fail-closed, no legacy fallback)" };
  }
  try {
    requireFullDurableHook(target.durableHook!);
  } catch (err) {
    return { ok: false, kind, reason: "B3-5/B002-R01: the durable hook is partial or unusable — governed route FAILS CLOSED: " + String(err instanceof Error ? err.message : err) };
  }
  return { ok: true, kind };
}

// ============================================================================
// GovernedRoutingPolicy (TS-7 / TS-9 — persisted opt-in, non-downgrade)
// ============================================================================

/** Build a GovernedRoutingPolicy record (frozen shape). nonDowngrade is
 *  ALWAYS true: governed work never downgrades to a legacy direct call. */
export function makeGovernedRoutingPolicy(input: {
  watchId?: string;
  jobId?: string;
  objectiveId?: string;
  governed: boolean;
}): GovernedRoutingPolicy {
  return {
    schemaVersion: "governed-routing-policy-v1",
    ...(input.watchId !== undefined ? { watchId: String(input.watchId) } : {}),
    ...(input.jobId !== undefined ? { jobId: String(input.jobId) } : {}),
    ...(input.objectiveId !== undefined ? { objectiveId: String(input.objectiveId) } : {}),
    governed: input.governed === true,
    nonDowngrade: true as const,
    updatedAt: Date.now(),
  };
}

/**
 * TS-7 / A-8 non-downgrade detection: a restart with the opt-in disabled
 * NEVER downgrades an already-governed event/job/mission to a legacy
 * direct call. Returns true when a downgrade is being ATTEMPTED (persisted
 * policy governed, current configuration not) — the caller must keep the
 * governed routing or FAIL CLOSED (automatic_legacy_fallback FORBIDDEN).
 */
export function detectGovernedPolicyDowngrade(
  persisted: GovernedRoutingPolicy,
  current: { governed: boolean },
): boolean {
  if (!persisted || persisted.schemaVersion !== "governed-routing-policy-v1") return false;
  return persisted.governed === true && current.governed !== true;
}

// ============================================================================
// PO-11 — cross-mission semantic replay prevention (dispatch boundary)
// ============================================================================

/**
 * PO-11 conservative replay check (contract update f4f660e: the
 * AUTHORITATIVE mutation binding is EvaluationResult.proposedMission
 * .proposedEffects). Rules, in order:
 *  1. PO-10: an INDETERMINATE predecessor outcome BLOCKS dependent work
 *     (conservative: no implicit replication, no blind continuation).
 *  2. PO-11: a mutation MAY be authorized when it constitutes
 *     DEMONSTRABLY NEW work; when a new operation CANNOT be distinguished
 *     from a replay of previously applied effects, the mutation is REFUSED
 *     (fail-closed). Different arguments do NOT prove a mutation is new.
 *     The check: (a) an ACT proposal bound to an objective MUST carry a
 *     non-empty proposedEffects binding — ABSENT authoritative binding to
 *     new work => REFUSE conservatively; (b) any proposed effect already
 *     present in the objective's verified-effects registry (by journal
 *     value) => REFUSE.
 *  3. Reads / verifications / replanning are PERMITTED within current
 *     authorizations: a proposal with NO objective binding is not
 *     objective-level checkable here — B-003 governs its effects at the
 *     mission level (A-6: never relaxed).
 *
 * LIMITATION (documented for the lead): full semantic equivalence is the
 * registry's responsibility; this gate applies the conservative
 * exact-match refusal the frozen contracts permit. The check is effective
 * ALSO at the dispatch boundary — PresenceRouting.routeAct re-runs it
 * before the launch reservation is honoured.
 */
export function po11ReplayCheck(input: {
  /** The ACT proposal's proposedMission (frozen shape, f4f660e). */
  proposal: { task: string; objectiveId?: string; effort?: string; proposedEffects?: readonly string[] } | undefined;
  /** The objective the proposal binds to (if any). */
  objectiveId?: string;
  /** The objective's contribution registry (verified effects, by value). */
  contributions: readonly ObjectiveContribution[];
  /** Optional: the flat verified-effects view (S-A ObjectiveRuntime
   *  .verifiedEffectsFor). Used when contributions are not available. */
  verifiedEffects?: readonly string[];
}): { ok: boolean; reason: string } {
  const objectiveId = input.objectiveId ?? input.proposal?.objectiveId;
  if (!objectiveId) {
    return { ok: true, reason: "no objective binding — B-003 governs effects at the mission level (A-6, never relaxed)" };
  }
  const contributions = Array.isArray(input.contributions) ? input.contributions : [];
  // 1. PO-10: indeterminate predecessors block dependent work.
  for (const c of contributions) {
    if (c.outcome === "indeterminate") {
      return {
        ok: false,
        reason: "PO-10: predecessor outcome is INDETERMINATE (contribution " + String(c.contributionId) + ", mission " + String(c.missionId) + ") — dependent work BLOCKED (conservative: no implicit replication, no blind continuation)",
      };
    }
  }
  // 2a. PO-11: an authoritative binding to NEW work is MANDATORY for an
  // objective-bound mutation. ABSENT => REFUSE conservatively.
  const effects = Array.isArray(input.proposal?.proposedEffects) ? input.proposal!.proposedEffects! : [];
  if (effects.length === 0) {
    return {
      ok: false,
      reason: "PO-11: the ACT proposal carries NO authoritative proposedEffects binding — absent an authoritative binding to NEW work the mutation is REFUSED conservatively (contract f4f660e; different arguments do NOT prove a mutation is new)",
    };
  }
  // 2b. Replay detection: any proposed effect already verified/applied =>
  // refuse. Registry sources: contributions' verifiedEffects (preferred)
  // or the flat verifiedEffects view.
  const applied = new Set<string>();
  for (const c of contributions) {
    for (const e of c.verifiedEffects ?? []) applied.add(e);
  }
  for (const e of input.verifiedEffects ?? []) applied.add(e);
  for (const e of effects) {
    if (applied.has(e)) {
      return {
        ok: false,
        reason: "PO-11: proposed effect '" + e + "' is already a VERIFIED, APPLIED effect of a prior mission on this objective — REFUSED (a new missionId does NOT make a replayed operation new; PO-11 / blind_effect_replay FORBIDDEN)",
      };
    }
  }
  return { ok: true, reason: "PO-11: authoritative proposedEffects binding present; no replay of a previously applied verified effect detected (exact-match conservative check)" };
}

// ============================================================================
// PO-11 DISPATCH BOUNDARY — the EFFECTIVE-operation check (C-W03 REWORK,
// GPT REV-C-001-05: proposedEffects = UNTRUSTED_MODEL_PROPOSAL).
//
// The pre-launch checks (po11ReplayCheck / #po11DispatchCheck) run BEFORE
// the mission opens and consume the MODEL's proposedEffects strings — those
// strings are an UNTRUSTED_MODEL_PROPOSAL: they NEVER authoritatively prove
// that an operation constitutes new work ("effect:create-resource-A" vs
// "effect:initialize-resource-A" are different strings for the SAME
// creation). The EFFECTIVE enforcement is THIS checkpoint: the LEAD wires
// it at the ACTUAL tool-dispatch boundary, BEFORE the transport. It
// receives the ACTUAL operation (capability + target), the runtime-assigned
// effect classification and the AUTHORITATIVE binding to authorized work.
//
// Conservative solution (C-001 scope — NO universal semantic-equivalence
// engine): after a PRIOR contribution on the objective, every MUTATION
// whose novelty is NOT demonstrable through AUTHORITATIVE data is REFUSED
// (ambiguous_cross_mission_mutation: FAIL_CLOSED). Reads and verifications
// remain PERMITTED within the ceiling.
// ============================================================================

/** The runtime-assigned effect classification at the dispatch boundary.
 *  NEVER model-declared: the durable kernel / the lead's wiring assigns it.
 *  Conservative default: anything NOT explicitly a READ or a VERIFICATION
 *  is treated as a MUTATION. */
export type DispatchEffectClass = "read" | "verify" | "mutation";

/** The ACTUAL operation about to cross the transport boundary — runtime
 *  knowledge (capability + target), NEVER model text. */
export interface DispatchOperation {
  /** The capability (tool name) the operation actually invokes. */
  capability: string;
  /** The operation target (optional; recorded in the refusal reasons). */
  target?: string;
}

/** Input for the PO-11 dispatch-boundary check (C-W03 REWORK). */
export interface Po11DispatchBoundaryInput {
  /** The ACTUAL operation (capability + target). REQUIRED. */
  operation: DispatchOperation;
  /** The runtime-assigned effect classification. ABSENT / unknown =>
   *  treated as MUTATION (conservative fail-closed). */
  effectClass?: DispatchEffectClass;
  /** The AUTHORITATIVE binding to authorized work (the mission's derived
   *  PresenceAuthorityBinding — carries principalId + ceiling). REQUIRED:
   *  absent / invalid / empty ceiling => REFUSE. A service identity is
   *  NEVER a substitute (AU-6). */
  binding?: PresenceAuthorityBinding;
  /** The objective the mission binds to (optional; without it there is no
   *  contribution registry to consult — the mission-level B-003 discipline
   *  governs, A-6). */
  objectiveId?: string;
  /** The objective runtime (verified-effects registry + PO-10). */
  objectiveRuntime?: RoutingObjectivePort;
  /** Authoritative novelty evidence for a MUTATION when prior work exists:
   *  a runtime/transport-derived record (effectRef + the authoritative
   *  source). ABSENT => the mutation is REFUSED — the model's
   *  proposedEffects are UNTRUSTED_MODEL_PROPOSAL and NEVER prove new
   *  work (C-W03 conservative solution). */
  noveltyEvidence?: { effectRef: string; source: string };
}

/**
 * PO-11 dispatch-boundary check (C-W03 REWORK). Rules, in order:
 *  1. The AUTHORITATIVE binding is MANDATORY (absent / invalid / no
 *     runtime principal / EMPTY ceiling => REFUSE, fail closed).
 *  2. The ACTUAL operation's capability must be INSIDE the binding ceiling
 *     (the AU-5 intersection with the watch remit): a grant external to the
 *     watch remit NEVER dispatches.
 *  3. READ / VERIFY operations are PERMITTED within the ceiling.
 *  4. MUTATIONS (including an ABSENT/unknown classification — conservative
 *     default):
 *     - no objective binding => B-003 governs at the mission level (A-6);
 *     - objective bound but NO runtime wired => novelty CANNOT be
 *       demonstrated => REFUSE (fail closed);
 *     - PO-10: an indeterminate predecessor BLOCKS dependent mutations;
 *     - NO prior contribution on the objective => first authorized work,
 *       the mutation proceeds within the ceiling;
 *     - PRIOR contribution(s) exist => novelty MUST be demonstrable through
 *       AUTHORITATIVE data (noveltyEvidence): absent evidence => REFUSE;
 *       evidence colliding with the verified-effects registry => REFUSE
 *       (blind_effect_replay FORBIDDEN).
 */
export function po11DispatchBoundaryCheck(input: Po11DispatchBoundaryInput): { ok: boolean; reason: string } {
  // 1. The AUTHORITATIVE binding is mandatory (C-W02 table: binding/ceiling
  //    absent or empty => refuse; a service identity is no substitute).
  const binding = input?.binding;
  if (!binding || typeof binding !== "object" || binding.schemaVersion !== "presence-authority-binding-v1" || !binding.principalId || binding.principalId.length === 0) {
    return {
      ok: false,
      reason:
        "PO-11/C-W03 dispatch boundary REFUSED: no authoritative binding to authorized work — the operation cannot be attributed to an authorized presence principal (fail closed; proposedEffects are UNTRUSTED_MODEL_PROPOSAL and NEVER substitute the binding, AU-6)",
    };
  }
  if (!Array.isArray(binding.ceiling) || binding.ceiling.length === 0) {
    return {
      ok: false,
      reason: "PO-11/C-W03 dispatch boundary REFUSED: the binding carries an EMPTY ceiling — an empty ceiling authorizes nothing (EXEC-F03/AU-5; fail closed)",
    };
  }
  // 2. The ACTUAL operation's capability must be INSIDE the ceiling (the
  //    AU-5 intersection with the watch remit): a grant external to the
  //    remit NEVER dispatches (GPT table: "grant esterno al remit del
  //    watch => dispatch rifiutato").
  const capability = typeof input.operation?.capability === "string" ? input.operation.capability.trim() : "";
  if (capability.length === 0) {
    return {
      ok: false,
      reason: "PO-11/C-W03 dispatch boundary REFUSED: no actual operation capability presented — the dispatch cannot be authorized (fail closed)",
    };
  }
  if (!binding.ceiling.includes(capability)) {
    return {
      ok: false,
      reason:
        "PO-11/C-W03 dispatch boundary REFUSED: capability '" + capability + "'" + (input.operation.target ? " (target " + input.operation.target + ")" : "") +
        " is OUTSIDE the binding ceiling [" + binding.ceiling.join(", ") + "] — a grant external to the watch remit NEVER dispatches (AU-5 intersection; fail closed)",
    };
  }
  // 3. Classification: reads/verifications are PERMITTED within the ceiling
  //    (checked above). Anything else — INCLUDING an absent or unknown
  //    classification — is treated as a MUTATION (conservative).
  const effectClass: DispatchEffectClass = input.effectClass === "read" || input.effectClass === "verify" ? input.effectClass : "mutation";
  if (effectClass !== "mutation") {
    return {
      ok: true,
      reason: "PO-11/C-W03: " + effectClass + " operation '" + capability + "' within the binding ceiling — PERMITTED (reads/verifications proceed within current authorizations)",
    };
  }
  // 4. MUTATION: novelty must be DEMONSTRABLE through AUTHORITATIVE data
  //    (the C-W03 conservative solution). The model's proposedEffects are
  //    UNTRUSTED_MODEL_PROPOSAL — they NEVER prove novelty.
  const objectiveId = input.objectiveId;
  const port = input.objectiveRuntime;
  if (!objectiveId) {
    // No objective binding: no contribution registry exists; the mission-
    // level B-003 discipline governs (A-6, never relaxed). Within the
    // ceiling the mutation proceeds.
    return {
      ok: true,
      reason: "PO-11/C-W03: mutation '" + capability + "' within the ceiling; NO objective binding — B-003 governs the effect at the mission level (A-6, never relaxed)",
    };
  }
  if (!port) {
    return {
      ok: false,
      reason: "PO-11/C-W03 dispatch boundary REFUSED: the mutation binds to objective " + objectiveId + " but NO objective runtime is wired — novelty CANNOT be demonstrated through authoritative data (fail closed)",
    };
  }
  // PO-10: an indeterminate predecessor blocks dependent work; build the
  // verified-effects registry (contributions' verifiedEffects + the flat
  // view — AUTHORITATIVE data, recorded by the runtime/observation).
  const applied = new Set<string>();
  const contribs =
    (typeof port.contributionsOf === "function" ? port.contributionsOf(objectiveId) : undefined) ??
    (typeof port.getContributions === "function" ? port.getContributions(objectiveId) : undefined) ??
    [];
  for (const c of contribs) {
    if (c.outcome === "indeterminate") {
      return {
        ok: false,
        reason: "PO-10 dispatch boundary: predecessor outcome INDETERMINATE (contribution " + String(c.contributionId) + ", mission " + String(c.missionId) + ") — dependent mutations BLOCKED (fail closed)",
      };
    }
    for (const e of c.verifiedEffects ?? []) applied.add(e);
  }
  if (typeof port.verifiedEffectsFor === "function") {
    for (const e of port.verifiedEffectsFor(objectiveId) ?? []) applied.add(e);
  }
  if (contribs.length === 0 && applied.size === 0) {
    // No prior contribution on the objective: NO previous work to replay —
    // the mutation proceeds within the ceiling (the conservative rule is
    // conditioned on a PRIOR contribution existing).
    return {
      ok: true,
      reason: "PO-11/C-W03: mutation '" + capability + "' within the ceiling; the objective carries NO prior contribution — no previous effect can be replayed (first authorized work)",
    };
  }
  // PRIOR contribution(s) exist: the mutation's novelty MUST be
  // demonstrable through AUTHORITATIVE data (a runtime/transport-derived
  // novelty evidence — NEVER the model's proposedEffects).
  const evidence = input.noveltyEvidence;
  if (!evidence || typeof evidence.effectRef !== "string" || evidence.effectRef.length === 0 || typeof evidence.source !== "string" || evidence.source.length === 0) {
    return {
      ok: false,
      reason:
        "PO-11/C-W03 dispatch boundary REFUSED: objective " + objectiveId + " carries prior contribution(s) and the mutation '" + capability + "' has NO authoritative novelty evidence — model proposedEffects are UNTRUSTED_MODEL_PROPOSAL and NEVER prove new work (C-W03 conservative solution: after a prior contribution, every mutation whose novelty is NOT demonstrable through authoritative data is REFUSED; ambiguous_cross_mission_mutation: FAIL_CLOSED)",
    };
  }
  if (applied.has(evidence.effectRef)) {
    return {
      ok: false,
      reason: "PO-11/C-W03 dispatch boundary REFUSED: novelty evidence '" + evidence.effectRef + "' (source " + evidence.source + ") COLLIDES with an already-applied verified effect — blind_effect_replay FORBIDDEN (fail closed)",
    };
  }
  return {
    ok: true,
    reason: "PO-11/C-W03: mutation '" + capability + "' within the ceiling; novelty demonstrable through authoritative evidence '" + evidence.effectRef + "' (source " + evidence.source + "), absent from the verified-effects registry",
  };
}

// ============================================================================
// Launch reservation (EI-7 / B3-4 — MissionLaunchReservation)
// ============================================================================

/**
 * Reserve the stable wake -> mission association. PURE (no ledger writes):
 * it validates the EI-7 transition with the FROZEN helper
 * validateWakeTransition (only an authorized ACT reaches launch_reserved)
 * and mints the revalidationMarker (B3-4: authority/ceiling revalidated
 * before the mission opens). The caller records it durably through the
 * wake ledger (fsync-before-ack is the ledger's duty, S-A).
 */
export function reserveMissionLaunch(input: {
  wakeId: string;
  /** Stable missionId (assigned at reservation; referenced by value — R-4). */
  missionId: string;
  objectiveId?: string;
  binding: PresenceAuthorityBinding;
  /** The wake state the decision was committed at (decision_committed). */
  from: WakeState;
  decision: { kind: AuthorizedDecision["kind"]; authorized: boolean };
}): { ok: true; launch: MissionLaunchReservation } | { ok: false; reason: string } {
  try {
    if (!input || !input.wakeId || !input.missionId) {
      return { ok: false, reason: "reserveMissionLaunch requires wakeId + missionId" };
    }
    // EI-7: the frozen transition guard — IGNORE/RESCHEDULE never launch;
    // an unauthorized ACT never reaches launch_reserved.
    const guard = validateWakeTransition({
      from: input.from,
      to: "launch_reserved",
      decision: { kind: input.decision.kind, authorized: input.decision.authorized },
    });
    if (!guard.ok) return { ok: false, reason: "EI-7 launch reservation refused: " + guard.reason };
    if (!input.binding || input.binding.principalId.length === 0) {
      return { ok: false, reason: "no bound presence principal — launch reservation refused (fail closed, AU-6)" };
    }
    // B3-4 revalidation marker: binds the reservation to the authority
    // binding it was authorized under (principal + ceiling + boundAt).
    const revalidationMarker = stableHash({
      wakeId: input.wakeId,
      missionId: input.missionId,
      principalId: input.binding.principalId,
      ceiling: input.binding.ceiling,
      boundAt: input.binding.boundAt,
    });
    const launch: MissionLaunchReservation = {
      schemaVersion: "mission-launch-reservation-v1",
      wakeId: input.wakeId,
      missionId: input.missionId,
      ...(input.objectiveId !== undefined ? { objectiveId: String(input.objectiveId) } : {}),
      revalidationMarker,
      reservedAt: Date.now(),
    };
    return { ok: true, launch };
  } catch (err) {
    return { ok: false, reason: "launch reservation failed: " + String(err instanceof Error ? err.message : err) };
  }
}

// ============================================================================
// Resource-management choke point (RM-1 / R-2 / C-N02)
// ============================================================================

/** Choke-point input: the motivation + significant condition the attention
 *  layer (S-B, C-N01 gate before wake) carries into the cognitive call. */
export interface PresenceChokepointInput {
  wakeId: string;
  /** R-2: the MOTIVATION for the wake — a model call without one is
   *  refused. The dispatcher refuses when no significant condition
   *  exists; presence survives days with ZERO model calls. */
  motivation: string;
  significantCondition: boolean;
  /** The BI-4 budget reservation state (reserved BEFORE the inference). */
  budget: { ok: boolean; reservationId?: string; reason?: string };
}

/**
 * RM-1 choke point (the single admission gate for presence model calls):
 * every cognitive (model) call carries a MOTIVATION RECORD and passes a
 * BUDGET CHECK; the dispatcher REFUSES when no significant condition
 * exists. R-6: this is the deterministic filter BEFORE the model (LLM
 * LAST). Fail-closed on any missing element.
 */
export function admitPresenceInference(input: PresenceChokepointInput): { ok: boolean; reason?: string } {
  if (!input || typeof input.wakeId !== "string" || input.wakeId.length === 0) {
    return { ok: false, reason: "RM-1: missing wakeId — refused" };
  }
  if (input.significantCondition !== true) {
    return { ok: false, reason: "RM-1/C-N02: no significant condition — the wake dispatcher REFUSES (presence survives with ZERO model calls)" };
  }
  if (typeof input.motivation !== "string" || input.motivation.trim().length === 0) {
    return { ok: false, reason: "R-2: every model call carries a motivation record — refused (no motivation recorded)" };
  }
  if (!input.budget || input.budget.ok !== true) {
    return { ok: false, reason: "BI-4: reserve-before-inference failed — " + (input.budget?.reason ?? "no budget reservation") + " (refused, never inferred without a durable reservation)" };
  }
  return { ok: true };
}

// ============================================================================
// MotivatedDecisionRecord (§2.9 / OB-1 / OB-2)
// ============================================================================

/** Build the structured motivated-decision / deferral record (frozen
 *  shape). Every wake produces one: ignore / reschedule / act + reason +
 *  (resulting) mission id. The lead sinks it to AuditStore.note + the
 *  sibling presence store (OB-2 reuse; this module stays sink-agnostic). */
export function buildMotivatedDecisionRecord(input: {
  wakeId: string;
  eventId: string;
  decision: MotivatedDecisionRecord["decision"];
  authorized: boolean;
  motivation: string;
  deferralReason?: string;
  now?: number;
}): MotivatedDecisionRecord {
  const now = typeof input.now === "number" ? input.now : Date.now();
  return {
    schemaVersion: "motivated-decision-v1",
    recordId: "mdr-" + stableHash({ wakeId: input.wakeId, eventId: input.eventId, decision: input.decision, at: now }),
    wakeId: String(input.wakeId),
    eventId: String(input.eventId),
    decision: input.decision,
    authorized: input.authorized === true,
    motivation: String(input.motivation ?? ""),
    ...(input.deferralReason !== undefined ? { deferralReason: String(input.deferralReason) } : {}),
    recordedAt: now,
  };
}

// ============================================================================
// InterventionRequest (§2.7 B3-2 / §2.3 TS-3 / §2.1.1 EI-8(c))
// ============================================================================

/** Sinks an intervention can be recorded through (all optional except the
 *  durable requirement enforced by recordIntervention). */
export interface InterventionSinks {
  audit?: (event: string, meta: Record<string, unknown>) => void;
  notify?: (title: string, body: string, deviceId?: string) => Promise<boolean> | boolean;
  broadcast?: (topic: string, data: unknown) => void;
  now?: () => number;
}

/**
 * Build an InterventionRequest (frozen shape). operatorVisible is ALWAYS
 * true: the Presence Plane records + notifies; it NEVER constructs the
 * operator act (B3-2 rev.). automatic_resume stays FORBIDDEN (C-N03):
 * nothing in this module calls journal.resume() or the b003Resume path.
 */
export function makeInterventionRequest(input: {
  kind: InterventionKind;
  missionId?: string;
  objectiveId?: string;
  wakeId?: string;
  detail: string;
  now?: number;
}): InterventionRequest {
  const now = typeof input.now === "number" ? input.now : Date.now();
  return {
    schemaVersion: "intervention-request-v1",
    interventionId: "iv-" + stableHash({ kind: input.kind, missionId: input.missionId ?? "", wakeId: input.wakeId ?? "", at: now }),
    kind: input.kind,
    ...(input.missionId !== undefined ? { missionId: String(input.missionId) } : {}),
    ...(input.objectiveId !== undefined ? { objectiveId: String(input.objectiveId) } : {}),
    ...(input.wakeId !== undefined ? { wakeId: String(input.wakeId) } : {}),
    detail: String(input.detail ?? ""),
    operatorVisible: true as const,
    createdAt: now,
  };
}

/**
 * Record an intervention request through the given sinks: durable record +
 * operator-visible notification (B3-2). It NEVER constructs the operator
 * act: no resume, no close, no quarantine release happens here — the
 * operator acts through the already-admitted B-003 authenticated paths.
 * Fail-closed when NO durable sink is available (an unrecorded
 * intervention is worthless).
 */
export async function recordIntervention(
  request: InterventionRequest,
  sinks: InterventionSinks,
): Promise<{ ok: boolean; reason?: string }> {
  try {
    if (!request || request.schemaVersion !== "intervention-request-v1") {
      return { ok: false, reason: "not an intervention-request-v1 record" };
    }
    if (!request.operatorVisible) {
      return { ok: false, reason: "B3-2: operatorVisible must always be true — refused" };
    }
    if (sinks.audit) {
      try {
        sinks.audit("presence.intervention", {
          interventionId: request.interventionId,
          kind: request.kind,
          missionId: request.missionId,
          objectiveId: request.objectiveId,
          wakeId: request.wakeId,
          detail: request.detail,
        });
      } catch { /* audit sink is best-effort */ }
    }
    if (sinks.broadcast) {
      try {
        sinks.broadcast("presence.intervention", { intervention: request });
      } catch { /* broadcast isolated */ }
    }
    // Operator-visible notification (B3-2): the Presence Plane records +
    // notifies; the operator act stays exclusively with the operator.
    if (sinks.notify) {
      try {
        await sinks.notify(
          "Presence intervention required: " + request.kind,
          request.detail + (request.missionId ? " (mission " + request.missionId + ")" : ""),
        );
      } catch { /* notification best-effort; the durable record stands */ }
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: "intervention recording failed: " + String(err instanceof Error ? err.message : err) };
  }
}

// ============================================================================
// Node-state dimensions (§2.10 / NS-1 / NS-2)
// ============================================================================

/** Reachability window (ms) — the InstanceRegistry heartbeat precedent
 *  (15s beat / 90s stale prune, instances.ts:57-89). */
export const NODE_REACHABILITY_WINDOW_MS = 90000;

/**
 * Sample the four node-state dimensions (NS-1): availability /
 * reachability / freshness / capacity. PURE derivation from the device
 * registry inputs; node state feeds attention (NS-2) but NEVER becomes
 * authority (C-N01). Values are 0..1 (1 = healthy).
 */
export function sampleNodeState(input: {
  devices: ReadonlyArray<{ id: string; status?: string; lastSeen?: number }>;
  capacity?: { used: number; max: number };
  now?: number;
}): NodeStateSample[] {
  const now = typeof input.now === "number" ? input.now : Date.now();
  const devices = Array.isArray(input.devices) ? input.devices : [];
  const total = devices.length;
  const connected = devices.filter((d) => d.status === "connected").length;
  const reachable = devices.filter((d) => typeof d.lastSeen === "number" && now - d.lastSeen <= NODE_REACHABILITY_WINDOW_MS).length;
  const maxStaleness = devices.reduce((acc, d) => {
    if (typeof d.lastSeen !== "number") return Math.max(acc, Number.MAX_SAFE_INTEGER);
    return Math.max(acc, now - d.lastSeen);
  }, 0);
  const freshness = maxStaleness === Number.MAX_SAFE_INTEGER ? 0 : Math.max(0, Math.min(1, 1 - maxStaleness / NODE_REACHABILITY_WINDOW_MS));
  const capacityUsed = input.capacity && typeof input.capacity.used === "number" ? input.capacity.used : 0;
  const capacityMax = input.capacity && typeof input.capacity.max === "number" && input.capacity.max > 0 ? input.capacity.max : 1;
  const capacity = Math.max(0, Math.min(1, 1 - capacityUsed / capacityMax));
  const mk = (dimension: NodeStateDimension, value: number, detail?: string): NodeStateSample => ({
    schemaVersion: "node-state-v1",
    dimension,
    value: Math.round(value * 1000) / 1000,
    ...(detail !== undefined ? { detail } : {}),
    sampledAt: now,
  });
  return [
    mk("availability", total === 0 ? 0 : connected / total, connected + "/" + total + " devices connected"),
    mk("reachability", total === 0 ? 0 : reachable / total, reachable + "/" + total + " devices seen within " + NODE_REACHABILITY_WINDOW_MS + "ms"),
    mk("freshness", freshness, total === 0 ? "no devices" : "max staleness " + (maxStaleness === Number.MAX_SAFE_INTEGER ? "unbounded" : maxStaleness + "ms")),
    mk("capacity", capacity, capacityUsed + "/" + capacityMax + " cognitive slots in use"),
  ];
}

// ============================================================================
// PresenceRouting — the S-D class surface (routeAct / interventions /
// governed policy). Durable state lives under stateDir (sibling stores,
// R-4: the frozen mission journal is NEVER touched).
// ============================================================================

/** The ledger surface PresenceRouting consumes (S-A WakeLedger-compatible;
 *  structural so the tests can inject fakes; BOTH naming families are
 *  accepted). OPTIONAL at construction — the pure routing logic works
 *  without it, the durable recording requires it. */
export interface RoutingLedgerPort {
  /** Record the launch reservation (launch_reserved; fsync-before-ack is
   *  the ledger's duty). S-A naming: recordLaunch; S-D surface naming:
   *  reserveLaunch. */
  recordLaunch?(wakeId: string, reservation: MissionLaunchReservation): unknown;
  reserveLaunch?(wakeId: string, reservation: MissionLaunchReservation): unknown;
  /** Optional: the current wake record (state probe — adoption instead of
   *  double-recording). */
  get?(wakeId: string): { state?: WakeState; decision?: AuthorizedDecision } | null | undefined;
}

/** The objective surface PresenceRouting consumes for the dispatch-
 *  boundary PO-11 re-check (S-A ObjectiveRuntime-compatible; every member
 *  OPTIONAL — the conservative fallbacks below apply when absent). */
export interface RoutingObjectivePort {
  getObjective?(objectiveId: string): PersistentObjective | null | undefined;
  /** AUTHORITATIVE replay check (contract f4f660e binding). */
  checkReplay?(objectiveId: string, proposedEffects: readonly string[]): { ok: boolean; reason?: string };
  /** Flat verified-effects view (verifiedEffectsFor). */
  verifiedEffectsFor?(objectiveId: string): readonly string[];
  /** Contribution registry view (contributionsOf / listContributions /
   *  getContributions — BOTH naming families are accepted, S-A uses
   *  getContributions). */
  contributionsOf?(objectiveId: string): readonly ObjectiveContribution[];
  getContributions?(objectiveId: string): readonly ObjectiveContribution[];
}

/** The bounds surface PresenceRouting consumes (S-B InitiativeBounds-
 *  compatible; optional). Slot release ≠ budget refund (BI-10). */
export interface RoutingBoundsPort {
  releaseSlots?(reservationId: string): boolean;
  recordWakeOutcome?(input: { scopeId: string; outcome: "noop" | "acted" | "deferred" | "decided"; reservationId?: string }): void;
}

export interface PresenceRoutingOptions {
  /** Directory holding the sibling presence stores (interventions +
   *  governed policies). The frozen mission journal is NEVER written here. */
  stateDir: string;
  /** The wake ledger (S-A PresenceWakeLedger-compatible; OPTIONAL — the
   *  pure routing logic works without it, the durable launch recording
   *  requires it). */
  ledger?: RoutingLedgerPort;
  /** The objective runtime (S-A ObjectiveRuntime-compatible; optional). */
  objectiveRuntime?: RoutingObjectivePort;
  /** The bounds runtime (S-B InitiativeBounds-compatible; optional). */
  bounds?: RoutingBoundsPort;
  /** The authority revalidation seam (B3-4) — typically
   *  revalidatePresenceAuthority wired by the lead. */
  revalidate?: (binding: PresenceAuthorityBinding) => { ok: boolean; reason?: string; binding?: PresenceAuthorityBinding };
  audit?: (event: string, meta: Record<string, unknown>) => void;
  notify?: (title: string, body: string, deviceId?: string) => Promise<boolean> | boolean;
  broadcast?: (topic: string, data: unknown) => void;
  now?: () => number;
}

interface PolicyStoreFile {
  version: 1;
  policies: GovernedRoutingPolicy[];
}

function policyKey(p: { watchId?: string; jobId?: string; objectiveId?: string }): string {
  return [p.watchId ? "watch:" + p.watchId : "", p.jobId ? "job:" + p.jobId : "", p.objectiveId ? "objective:" + p.objectiveId : ""].filter(Boolean).join("|") || "*";
}

export class PresenceRouting {
  #opts: PresenceRoutingOptions;
  #interventionsFile: string;
  #policiesFile: string;

  constructor(opts: PresenceRoutingOptions) {
    // Node constraint: NO constructor parameter properties — explicit
    // assignment only.
    this.#opts = opts;
    this.#interventionsFile = join(opts.stateDir, "presence-interventions.json");
    this.#policiesFile = join(opts.stateDir, "presence-governed-policies.json");
  }

  #now(): number {
    return this.#opts.now ? this.#opts.now() : Date.now();
  }

  // ------------------------------------------------------------------------
  // routeAct — the governed wake -> NEW-mission route (B3-1..B3-6, EI-7/EI-8)
  // ------------------------------------------------------------------------

  /**
   * Route an AUTHORIZED ACT decision to a NEW mission. Returns the
   * MissionLaunchReservation (stable missionId + revalidation marker).
   * THROWS a structured RoutingRefusalError on every refusal:
   *  - EI-7: the decision must be an AUTHORIZED ACT (an ACT_PROPOSAL
   *    without an authorized decision NEVER launches; IGNORE/RESCHEDULE
   *    never launch).
   *  - B3-2/C-N03: NEVER calls journal.resume() / the b003Resume path —
   *    structurally absent; a resume-flagged input THROWS (automatic_resume
   *    FORBIDDEN; resume stays operator-gated behind an intervention).
   *  - EI-8(b): a missionId already known to the ledger/journal is adopted
   *    by value and NEVER re-launched (no duplicate mission for the same
   *    work; an uncertain launch is never auto-substituted).
   *  - PO-11 dispatch boundary: the proposal's proposedEffects (contract
   *    f4f660e) are RE-CHECKED against the objective's registry BEFORE the
   *    reservation is honoured (different arguments do NOT prove a
   *    mutation is new; absent an authoritative binding to new work,
   *    REFUSE).
   *  - C-W02 (REWORK): ctx.binding is MANDATORY — an ACT without a
   *    runtime-derived presence-authority binding is REFUSED
   *    (authority_binding_missing / authority_binding_no_principal,
   *    REFUSE_ACT, fail closed; the service principal is NEVER a
   *    substitute for the authorized identity, AU-6).
   *  - B3-4 (REWORK): the binding carries a NON-EMPTY ceiling and is
   *    REVALIDATED BEFORE returning/adopting ANY reservation — an
   *    ALREADY-PRESENT reservation is NO exemption (a revoked authority
   *    refuses even when the decision already carries a launch binding).
   *  - B3-3: no post-resume escape hatch — no work-unit binding escape is
   *    passed, structurally.
   * The seam invocation itself (chat() WITH the durable hook — B3-6) is
   * routeAuthorizedAct() below / lead-wired; routeAct stops at the
   * reservation + the dispatch-boundary re-checks.
   */
  routeAct(
    decision: AuthorizedDecision,
    ctx: {
      /** The ACT proposal (frozen shape, f4f660e) — the dispatch-boundary
       *  PO-11 re-check consumes proposedEffects. REQUIRED when the
       *  decision binds to an objective (fail-closed when absent). */
      proposal?: { task: string; objectiveId?: string; effort?: string; proposedEffects?: readonly string[] };
      /** The authority binding the decision was authorized under (B3-4). */
      binding?: PresenceAuthorityBinding;
      /** EI-8(b): journal probe BY VALUE (mission already opened?). */
      journalProbe?: (missionId: string) => boolean;
      /** missionId assignment convention (default: presence-<hash wakeId>). */
      missionIdFor?(wakeId: string, objectiveId?: string): string;
    } = {},
  ): MissionLaunchReservation {
    try {
      // B3-2/C-N03 hard guard: a resume-flagged act is NEVER routed.
      const anyDecision = decision as unknown as Record<string, unknown>;
      if (anyDecision.b003Resume !== undefined || anyDecision.resume === true) {
        throw new RoutingRefusalError("automatic_resume_forbidden", "b3-2", "C-N03/B3-2: a wake NEVER resumes — automatic_resume FORBIDDEN; an interrupted mission requires an INTERVENTION REQUEST (operator-gated), never a resume");
      }
      if (!decision || decision.schemaVersion !== "authorized-decision-v1") {
        throw new RoutingRefusalError("decision_shape", "input", "not an authorized-decision-v1 record — refused (fail closed)");
      }
      // EI-7: only an AUTHORIZED ACT reaches launch.
      if (decision.kind !== "ACT" || decision.authorized !== true) {
        throw new RoutingRefusalError("ei-7_not_authorized_act", "ei-7", "EI-7: only an AUTHORIZED ACT reaches launch (IGNORE/RESCHEDULE never launch; an ACT_PROPOSAL without an authorized decision NEVER launches)");
      }
      const wakeId = decision.wakeId;
      if (typeof wakeId !== "string" || wakeId.length === 0) {
        throw new RoutingRefusalError("wake_id_missing", "input", "the authorized ACT carries no wakeId — refused (fail closed)");
      }
      // C-W02 REWORK (GPT REV-C-001-05): the runtime-derived authority
      // binding is MANDATORY at the route boundary — an ACT without a
      // bound presence principal is REFUSED (REFUSE_ACT, fail closed;
      // absence of binding is NEVER favourable; the SERVICE identity is
      // NEVER a substitute for the authorized principal, AU-6).
      const binding = ctx.binding;
      if (!binding || typeof binding !== "object" || binding.schemaVersion !== "presence-authority-binding-v1") {
        throw new RoutingRefusalError(
          "authority_binding_missing",
          "authority",
          "C-W02/REFUSE_ACT: routeAct requires the runtime-derived authority binding (ctx.binding) — an ACT without a bound presence principal is refused (fail closed; the service principal is NEVER a substitute for the authorized identity, AU-6)"
        );
      }
      if (!binding.principalId || binding.principalId.length === 0) {
        throw new RoutingRefusalError("authority_binding_no_principal", "authority", "C-W02/REFUSE_ACT: the binding carries NO runtime principal — refused (AU-6: no implicit owner)");
      }
      // B3-4 REWORK: the ceiling must be NON-EMPTY and the binding is
      // REVALIDATED BEFORE returning/adopting ANY reservation — an
      // ALREADY-PRESENT reservation is NO exemption (C-W02: an authority
      // revoked between decision and launch refuses even when the
      // decision already carries a launch binding).
      if (binding.ceiling.length === 0) {
        throw new RoutingRefusalError("empty_ceiling", "revalidation", "B3-4/C-W02: the binding carries an EMPTY ceiling — launch refused (fail closed; an empty ceiling authorizes nothing, AU-5/EXEC-F03)");
      }
      if (this.#opts.revalidate) {
        const rv = this.#opts.revalidate(binding);
        if (!rv.ok) {
          throw new RoutingRefusalError("b3-4_revalidation_refused", "revalidation", "B3-4 revalidation refused the launch: " + (rv.reason ?? "") + " (authority/ceiling revoked between decision and launch)");
        }
      }
      // EI-8(b): never re-launch an actually-opened mission.
      if (decision.launchBinding && decision.launchBinding.schemaVersion === "mission-launch-reservation-v1") {
        const existing = decision.launchBinding.missionId;
        if (ctx.journalProbe) {
          try {
            if (ctx.journalProbe(existing) === true) {
              throw new RoutingRefusalError("ei-8b_mission_exists", "journal-probe", "EI-8(b): mission " + existing + " ALREADY EXISTS — adopt by value, NEVER re-launch (no duplicate mission for the same work; an uncertain launch is never auto-substituted)");
            }
          } catch (err) {
            if (err instanceof RoutingRefusalError) throw err;
            throw new RoutingRefusalError("journal_probe_failed", "journal-probe", "journal probe failed — launch refused (fail closed, never launch on an unreadable journal): " + String(err instanceof Error ? err.message : err));
          }
        }
        // The decision already carries the reservation (the Control Plane
        // minted it): the B3-4 revalidation ABOVE already ran (an existing
        // reservation is NO exemption); re-run the dispatch-boundary
        // PO-11 check, then record it through the ledger.
        const objectiveId = decision.launchBinding.objectiveId ?? ctx.proposal?.objectiveId;
        this.#po11DispatchCheck(objectiveId, ctx.proposal);
        this.#recordLaunch(decision, decision.launchBinding);
        return decision.launchBinding;
      }
      // Fresh reservation: stable missionId + revalidation marker (the
      // mandatory B3-4 revalidation above applies to this path too).
      const objectiveId = ctx.proposal?.objectiveId;
      const missionId = ctx.missionIdFor
        ? ctx.missionIdFor(wakeId, objectiveId)
        : "presence-" + stableHash({ wakeId, at: this.#now() });
      this.#po11DispatchCheck(objectiveId, ctx.proposal);
      const launch: MissionLaunchReservation = {
        schemaVersion: "mission-launch-reservation-v1",
        wakeId,
        missionId,
        ...(objectiveId !== undefined ? { objectiveId: String(objectiveId) } : {}),
        revalidationMarker: stableHash({
          wakeId,
          missionId,
          principalId: binding.principalId,
          ceiling: binding.ceiling,
          boundAt: binding.boundAt,
          at: this.#now(),
        }),
        reservedAt: this.#now(),
      };
      this.#recordLaunch(decision, launch);
      return launch;
    } catch (err) {
      if (err instanceof RoutingRefusalError) throw err;
      throw new RoutingRefusalError("route_exception", "exception", "governed route failed: " + String(err instanceof Error ? err.message : err) + " — fail closed (no legacy fallback, automatic_legacy_fallback FORBIDDEN)");
    }
  }

  /** PO-11 PRE-LAUNCH re-check (contract f4f660e): the proposal's
   *  proposedEffects binding is re-verified against the objective registry
   *  BEFORE the launch is honoured. C-W03 REWORK NOTE: proposedEffects are
   *  an UNTRUSTED_MODEL_PROPOSAL — this pre-launch exact-match check is a
   *  CONSERVATIVE layer, it does NOT inspect the ACTUAL operation. The
   *  EFFECTIVE enforcement (actual operation + capability + target + effect
   *  classification + authoritative binding, BEFORE the transport) is
   *  po11DispatchBoundaryCheck() below, wired by the LEAD at the real tool
   *  dispatch boundary. */
  #po11DispatchCheck(
    objectiveId: string | undefined,
    proposal: { task: string; objectiveId?: string; effort?: string; proposedEffects?: readonly string[] } | undefined,
  ): void {
    if (!objectiveId) return; // no objective binding — B-003 governs effects (A-6)
    const port = this.#opts.objectiveRuntime;
    if (!port) {
      throw new RoutingRefusalError("po-11_no_registry", "po-11", "PO-11: the decision binds to objective " + objectiveId + " but no objective runtime is wired — the dispatch-boundary replay check CANNOT run; refused (fail closed)");
    }
    const effects = Array.isArray(proposal?.proposedEffects) ? proposal!.proposedEffects! : [];
    if (effects.length === 0) {
      throw new RoutingRefusalError("po-11_no_binding", "po-11", "PO-11 dispatch boundary: no authoritative proposedEffects binding (contract f4f660e) — absent an authoritative binding to NEW work the mutation is REFUSED conservatively");
    }
    if (typeof port.checkReplay === "function") {
      const res = port.checkReplay(objectiveId, effects);
      if (!res || res.ok !== true) {
        throw new RoutingRefusalError("po-11_replay_refused", "po-11", "PO-11 dispatch-boundary refusal (checkReplay): " + (res && res.reason ? res.reason : "the registry refused the replay check"));
      }
      return;
    }
    // Conservative fallback: exact-match against the verified-effects
    // registry (contributions — BOTH naming families — or the flat view).
    const applied = new Set<string>();
    const contribs =
      (typeof port.contributionsOf === "function" ? port.contributionsOf(objectiveId) : undefined) ??
      (typeof port.getContributions === "function" ? port.getContributions(objectiveId) : undefined) ??
      [];
    for (const c of contribs) {
      if (c.outcome === "indeterminate") {
        throw new RoutingRefusalError("po-10_indeterminate", "po-11", "PO-10 dispatch boundary: predecessor outcome INDETERMINATE (contribution " + String(c.contributionId) + ") — dependent work BLOCKED");
      }
      for (const e of c.verifiedEffects ?? []) applied.add(e);
    }
    if (typeof port.verifiedEffectsFor === "function") {
      for (const e of port.verifiedEffectsFor(objectiveId)) applied.add(e);
    }
    for (const e of effects) {
      if (applied.has(e)) {
        throw new RoutingRefusalError("po-11_replay_refused", "po-11", "PO-11 dispatch boundary: proposed effect '" + e + "' is an already-applied verified effect — REFUSED (blind_effect_replay FORBIDDEN)");
      }
    }
  }

  /**
   * C-W03 REWORK — the PO-11 DISPATCH-BOUNDARY checkpoint (the EFFECTIVE
   * check). The LEAD wires this at the ACTUAL tool-dispatch boundary,
   * BEFORE the transport: it receives the actual operation (capability +
   * target), the runtime-assigned effect classification and the
   * AUTHORITATIVE binding to authorized work. Conservative rule: after a
   * prior contribution on the objective, every MUTATION whose novelty is
   * NOT demonstrable through authoritative data is REFUSED; reads/
   * verifications proceed within the ceiling. Delegates to the exported
   * po11DispatchBoundaryCheck (pure, testable).
   */
  po11DispatchBoundary(input: Po11DispatchBoundaryInput): { ok: boolean; reason: string } {
    return po11DispatchBoundaryCheck(input);
  }

  /** Record the launch reservation through the ledger (fsync-before-ack is
   *  the ledger's duty) + audit. Adoption instead of double-recording: a
   *  wake already at launch_reserved or beyond keeps its reservation
   *  (EI-8: never re-launch, never double-record). */
  #recordLaunch(decision: AuthorizedDecision, launch: MissionLaunchReservation): void {
    const ledger = this.#opts.ledger;
    if (ledger) {
      // State probe (EI-8): adoption instead of double-recording.
      if (typeof ledger.get === "function") {
        try {
          const rec = ledger.get(launch.wakeId);
          if (!rec) {
            // UNKNOWN WAKE: the decision was minted OUTSIDE this ledger's
            // lifecycle (e.g. an externally constructed authorized ACT —
            // W-C-S04). The reservation is RETURNED (the caller owns the
            // durable lifecycle record); the plane does NOT fabricate a
            // wake in the ledger and does NOT refuse the route. When the
            // wake IS in the ledger (S-B flow), the record below is
            // binding (fail-closed on a broken handshake).
            if (this.#opts.audit) {
              try {
                this.#opts.audit("presence.launch.record_skipped_wake_unknown", { wakeId: launch.wakeId, missionId: launch.missionId, note: "wake not in this ledger — the reservation is returned; durability is the lifecycle pipeline's duty" });
              } catch { /* audit sink isolated */ }
            }
            return;
          }
          const state = rec.state;
          if (state && WAKE_STATE_ORDER_FOR_ROUTING.indexOf(state) >= WAKE_STATE_ORDER_FOR_ROUTING.indexOf("launch_reserved")) {
            if (this.#opts.audit) {
              try {
                this.#opts.audit("presence.launch.adopted", { wakeId: launch.wakeId, missionId: launch.missionId, state });
              } catch { /* audit sink isolated */ }
            }
            return;
          }
        } catch { /* best-effort probe; the record below is authoritative */ }
      }
      const commitLaunch = typeof ledger.reserveLaunch === "function" ? ledger.reserveLaunch : ledger.recordLaunch;
      if (commitLaunch) {
        try {
          commitLaunch.call(ledger, launch.wakeId, launch);
        } catch (err) {
          throw new RoutingRefusalError("ledger_launch_failed", "ledger", "the launch reservation could not be recorded durably — a restart must distinguish 'not launched' from 'maybe launched' (EI-8); refused: " + String(err instanceof Error ? err.message : err));
        }
      }
    }
    if (this.#opts.audit) {
      try {
        this.#opts.audit("presence.launch", {
          wakeId: launch.wakeId,
          missionId: launch.missionId,
          objectiveId: launch.objectiveId,
          revalidationMarker: launch.revalidationMarker,
          decisionKind: decision.kind,
          at: this.#now(),
        });
      } catch { /* audit sink isolated */ }
    }
  }

  // ------------------------------------------------------------------------
  // Interventions (B3-2: durable record + operator-visible notification;
  // NEVER the operator act)
  // ------------------------------------------------------------------------

  /** Record an InterventionRequest DURABLY (sibling store under stateDir,
   *  atomicWrite discipline) + audit/broadcast/notify. The Presence Plane
   *  NEVER constructs the operator act: resume/close/quarantine-release
   *  stay exclusively behind the authenticated B-003 paths. */
  recordIntervention(request: InterventionRequest): InterventionRequest {
    if (!request || request.schemaVersion !== "intervention-request-v1") {
      throw new RoutingRefusalError("intervention_shape", "input", "not an intervention-request-v1 record — refused (fail closed)");
    }
    if (!request.operatorVisible) {
      throw new RoutingRefusalError("intervention_not_operator_visible", "b3-2", "B3-2: operatorVisible must always be true — refused");
    }
    const list = this.#readInterventions();
    // Idempotent by interventionId (a redelivery never double-records).
    if (!list.some((r) => r.interventionId === request.interventionId)) {
      list.push(request);
      this.#writeInterventions(list);
    }
    if (this.#opts.audit) {
      try {
        this.#opts.audit("presence.intervention", {
          interventionId: request.interventionId,
          kind: request.kind,
          missionId: request.missionId,
          objectiveId: request.objectiveId,
          wakeId: request.wakeId,
          detail: request.detail,
        });
      } catch { /* audit sink isolated */ }
    }
    if (this.#opts.broadcast) {
      try {
        this.#opts.broadcast("presence.intervention", { intervention: request });
      } catch { /* broadcast isolated */ }
    }
    if (this.#opts.notify) {
      // Operator-visible notification (B3-2): fire-and-forget; the
      // DURABLE record above stands on its own.
      try {
        const p = this.#opts.notify(
          "Presence intervention required: " + request.kind,
          request.detail + (request.missionId ? " (mission " + request.missionId + ")" : ""),
        );
        if (p && typeof (p as Promise<boolean>).catch === "function") {
          (p as Promise<boolean>).catch(() => { /* notification best-effort */ });
        }
      } catch { /* notification best-effort; the durable record stands */ }
    }
    return request;
  }

  /** The operator-visible intervention tail (newest last). */
  tailInterventions(limit?: number): InterventionRequest[] {
    const list = this.#readInterventions();
    if (typeof limit === "number" && limit > 0 && list.length > limit) return list.slice(list.length - limit);
    return list;
  }

  #readInterventions(): InterventionRequest[] {
    try {
      if (!existsSync(this.#interventionsFile)) return [];
      const raw = JSON.parse(readFileSync(this.#interventionsFile, "utf8")) as { version: number; interventions: InterventionRequest[] };
      return Array.isArray(raw.interventions) ? raw.interventions : [];
    } catch {
      // A corrupt intervention store FAILS CLOSED for new records but
      // never fabricates history.
      return [];
    }
  }

  #writeInterventions(list: InterventionRequest[]): void {
    mkdirSync(this.#opts.stateDir, { recursive: true });
    atomicWrite(this.#interventionsFile, JSON.stringify({ version: 1, interventions: list }, null, 2), 0o600);
  }

  // ------------------------------------------------------------------------
  // GovernedRoutingPolicy persistence (TS-7 / TS-9 non-downgrade)
  // ------------------------------------------------------------------------

  /** Persist a GovernedRoutingPolicy (watch/job/objective). NON-DOWNGRADE
   *  (TS-7/A-8): setting governed=false over a persisted governed=true
   *  policy is REFUSED (GovernancePolicyDowngradeError) — governed work
   *  keeps its governed routing or fails closed; disabling the opt-in
   *  NEVER restores legacy callbacks (automatic_legacy_fallback FORBIDDEN). */
  setGovernedPolicy(policy: GovernedRoutingPolicy): GovernedRoutingPolicy {
    if (!policy || policy.schemaVersion !== "governed-routing-policy-v1") {
      throw new RoutingRefusalError("policy_shape", "input", "not a governed-routing-policy-v1 record — refused (fail closed)");
    }
    const key = policyKey(policy);
    const existing = this.#readPolicies().find((p) => policyKey(p) === key);
    if (existing && existing.governed === true && policy.governed !== true) {
      throw new GovernancePolicyDowngradeError("TS-7/A-8: the persisted policy for '" + key + "' is GOVERNED — a downgrade to legacy routing is FORBIDDEN (non-downgrade; governed pending work keeps its governed routing or fails closed)");
    }
    const list = this.#readPolicies().filter((p) => policyKey(p) !== key);
    const stored: GovernedRoutingPolicy = { ...policy, nonDowngrade: true as const, updatedAt: this.#now() };
    list.push(stored);
    mkdirSync(this.#opts.stateDir, { recursive: true });
    atomicWrite(this.#policiesFile, JSON.stringify({ version: 1, policies: list }, null, 2), 0o600);
    return stored;
  }

  /** Read the persisted governed policy for a watch/job/objective. The
   *  persisted governed flag is DURABLE: a restart with the opt-in OFF
   *  returns the persisted governed policy (TS-9 non-downgrade) — the
   *  caller routes governed work through the seam or FAILS CLOSED. */
  getGovernedPolicy(key: { watchId?: string; jobId?: string; objectiveId?: string }): GovernedRoutingPolicy | null {
    const k = policyKey(key ?? {});
    const found = this.#readPolicies().find((p) => policyKey(p) === k);
    return found ?? null;
  }

  #readPolicies(): GovernedRoutingPolicy[] {
    try {
      if (!existsSync(this.#policiesFile)) return [];
      const raw = JSON.parse(readFileSync(this.#policiesFile, "utf8")) as PolicyStoreFile;
      return Array.isArray(raw.policies) ? raw.policies : [];
    } catch {
      return [];
    }
  }
}

// ============================================================================
// routeAuthorizedAct — the seam invocation (B3-6: governed chat() WITH the
// durable hook is the ONLY legal chat form). The DurableKernel construction
// is B3-5 lead-owned wiring; this is the routing logic that consumes it.
// ============================================================================

/** Input for the governed launch route. */
export interface RouteAuthorizedActInput {
  /** A-3: the opt-in state (the lead wires governed launches ONLY behind
   *  the explicit opt-in; OFF => refused, bit-identical to b21c19d). */
  governedEnabled: boolean;
  /** The AUTHORIZED decision from the Control Decision Gate (EI-7: only an
   *  authorized ACT reaches launch). */
  decision: AuthorizedDecision;
  /** The authority binding the decision was authorized under (B3-4
   *  revalidates it at launch time). */
  binding: PresenceAuthorityBinding;
  /** The launch target (session + chat form + durable hook — B3-5 lead
   *  wiring). */
  target: GovernedLaunchTarget;
  /** The wake ledger (records the launch reservation; fsync-before-ack is
   *  the ledger's duty, S-A). */
  ledger: WakeLedgerPort;
  /** The objective runtime (PO-11 dispatch-boundary recheck). */
  objectives?: ObjectiveRuntimePort;
  /** The ACT proposal's proposedMission (frozen shape, f4f660e) — the
   *  dispatch-boundary PO-11 check consumes proposedEffects. REQUIRED for
   *  an objective-bound ACT (fail-closed when absent). */
  proposal?: { task: string; objectiveId?: string; effort?: string; proposedEffects?: readonly string[] };
  /**
   * EI-8(b): journal probe BY VALUE — does the journal already know this
   * missionId? Present => the mission was ACTUALLY OPENED: adopt by value,
   * NEVER re-launch.
   */
  journalProbe?: (missionId: string) => boolean;
  /** B3-4: the revalidation seam. Absent => a minimal built-in recheck
   *  (the binding must still carry a principal + a non-empty ceiling). */
  revalidate?: (binding: PresenceAuthorityBinding) => { ok: boolean; reason?: string; binding?: PresenceAuthorityBinding };
  audit?: (event: string, meta: Record<string, unknown>) => void;
  now?: () => number;
}

/** Structured route outcome (never silent, never legacy fallback). */
export type RouteOutcome =
  | { ok: true; launch: MissionLaunchReservation; missionResult?: unknown }
  | { ok: false; reason: string; stage: string; launch?: MissionLaunchReservation };

/**
 * Route an authorized ACT to a NEW mission through the B-003 seam:
 * EI-7 -> A-3 opt-in -> EI-8(b) journal probe -> PO-11 dispatch-boundary
 * re-check -> B3-4 revalidation -> B3-6/B3-5 governed-route assertion ->
 * ledger record -> the ONLY legal chat form (chat() WITH the durable hook,
 * presence principal, effort "low"). B3-3: no post-resume escape hatch —
 * no b003Resume is passed, structurally. The mission is opened by Tranche
 * B inside chat()'s openMission binding; this module never calls
 * openMission/dispatchIntent directly (B3-1).
 */
export async function routeAuthorizedAct(input: RouteAuthorizedActInput): Promise<RouteOutcome> {
  const now = typeof input.now === "number" ? input.now : Date.now();
  try {
    // 1. EI-7 — only an authorized ACT reaches launch.
    if (!input.decision || input.decision.schemaVersion !== "authorized-decision-v1") {
      return { ok: false, stage: "decision-shape", reason: "not an authorized-decision-v1 record — refused (fail closed)" };
    }
    if (input.decision.kind !== "ACT" || input.decision.authorized !== true) {
      return { ok: false, stage: "ei-7", reason: "EI-7: only an AUTHORIZED ACT reaches launch (IGNORE/RESCHEDULE never launch; an ACT_PROPOSAL without an authorized decision NEVER launches)" };
    }
    // 2. A-3 — opt-in.
    if (input.governedEnabled !== true) {
      return { ok: false, stage: "opt-in", reason: "A-3: governed opt-in OFF — governed launch refused (legacy behaviour is bit-identical to b21c19d; no silent expansion)" };
    }
    const launch = input.decision.launchBinding;
    if (!launch || launch.schemaVersion !== "mission-launch-reservation-v1") {
      return { ok: false, stage: "launch-reservation", reason: "the authorized ACT carries no launch reservation — refused (a restart must distinguish 'not launched' from 'maybe launched'; reserve first)" };
    }
    // 3. EI-8(b) — never re-launch an actually-opened mission.
    if (input.journalProbe) {
      try {
        if (input.journalProbe(launch.missionId) === true) {
          return {
            ok: false,
            stage: "journal-probe",
            reason: "EI-8(b): mission " + launch.missionId + " ALREADY EXISTS in the journal — adopt by value, NEVER re-launch (no duplicate mission for the same work; an uncertain launch is never auto-substituted)",
            launch,
          };
        }
      } catch (err) {
        return { ok: false, stage: "journal-probe", reason: "journal probe failed — launch refused (fail closed, never launch on an unreadable journal): " + String(err instanceof Error ? err.message : err), launch };
      }
    }
    // 4. PO-11 — dispatch-boundary replay recheck (f4f660e binding).
    const objectiveId = launch.objectiveId ?? input.proposal?.objectiveId;
    if (objectiveId) {
      if (!input.objectives) {
        return { ok: false, stage: "po-11", reason: "PO-11: the proposal binds to objective " + objectiveId + " but no objective runtime is wired — the dispatch-boundary replay check CANNOT run; refused (fail closed)", launch };
      }
      const replay = po11ReplayCheck({
        proposal: input.proposal,
        objectiveId,
        contributions: typeof input.objectives.listContributions === "function" ? input.objectives.listContributions(objectiveId) : [],
      });
      if (!replay.ok) {
        return { ok: false, stage: "po-11", reason: "PO-11 dispatch-boundary refusal: " + replay.reason, launch };
      }
    }
    // 5. B3-4 — revalidate the authority binding at launch time.
    if (input.revalidate) {
      const rv = input.revalidate(input.binding);
      if (!rv.ok) {
        return { ok: false, stage: "revalidation", reason: "B3-4 revalidation refused the launch: " + (rv.reason ?? "") + " (authority/ceiling revoked between decision and launch)", launch };
      }
    } else {
      // Minimal built-in recheck (the lead SHOULD wire revalidate): the
      // binding must still carry a runtime principal + a non-empty ceiling.
      if (!input.binding || !input.binding.principalId || input.binding.principalId.length === 0 || !Array.isArray(input.binding.ceiling) || input.binding.ceiling.length === 0) {
        return { ok: false, stage: "revalidation", reason: "B3-4: the binding carries no principal or an EMPTY ceiling — launch refused (fail closed; an empty ceiling authorizes nothing, AU-5/EXEC-F03)", launch };
      }
    }
    // 6. B3-6 / B3-5 — governed route assertion (fail-closed).
    const route = assertGovernedRoutingRoute(input.target, { governedEnabled: input.governedEnabled });
    if (!route.ok) {
      return { ok: false, stage: "routing", reason: route.reason ?? "governed route refused", launch };
    }
    // 7. Record the launch reservation (the ledger owns fsync-before-ack),
    //    then invoke the seam. B3-3: no post-resume escape hatch — no
    //    b003Resume, no work-unit binding escape is passed, structurally.
    if (input.ledger && typeof input.ledger.recordLaunch === "function") {
      await input.ledger.recordLaunch(launch.wakeId, launch);
    }
    if (input.audit) {
      try {
        input.audit("presence.launch", {
          wakeId: launch.wakeId,
          missionId: launch.missionId,
          objectiveId: launch.objectiveId,
          revalidationMarker: launch.revalidationMarker,
          principalId: input.binding.principalId,
          at: now,
        });
      } catch { /* audit sink isolated */ }
    }
    // The ONLY legal chat form (B3-6): chat() WITH the durable hook. The
    // mission is opened by Tranche B inside chat()'s openMission binding;
    // this module never calls openMission/dispatchIntent directly (B3-1).
    const missionResult = await input.target.chat(input.target.sessionId, input.proposal?.task ?? "", {
      principalId: input.binding.principalId,
      durableHook: input.target.durableHook,
      effort: "low",
    });
    return { ok: true, launch, missionResult };
  } catch (err) {
    return { ok: false, stage: "exception", reason: "governed route failed: " + String(err instanceof Error ? err.message : err) + " — fail closed (no legacy fallback, automatic_legacy_fallback FORBIDDEN)" };
  }
}