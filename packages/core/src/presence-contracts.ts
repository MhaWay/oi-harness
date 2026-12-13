// SPEC-C001 — Presence Runtime (Tranche C / C-001) — FROZEN SHARED CONTRACTS.
//
// Freeze authority: GPT gate REV-C-001-03 (verdict SPEC_ACCEPTED,
// specification FROZEN_WITH_NORMATIVE_CLARIFICATIONS). Spec baseline: c69f914.
// These interfaces are the ONLY glue between the four work areas (S-A stores,
// S-B attention+temporal, S-C control integration, S-D validation). They are
// owned by the LEAD (integration_owner / HOST_AGENT); subagents import them
// from "@o-harness/core" and NEVER modify this file (changes go through lead).
//
// Style mirrors b003-contracts.ts: pure types + pure validation helpers, no
// side effects. Node --experimental-strip-types: NO enums, NO namespaces, NO
// constructor parameter properties.
//
// Reuse-first (R-7 / A-1): the Presence Plane is a THIN layer over existing
// subsystems; these contracts never fork grants / toolbroker / dispatch-gate /
// audit / scheduler / loop. Sibling stores (R-4 / A-2): the frozen mission
// journal (JOURNAL_VERSION=1) is NEVER modified; presence state lives here and
// references missionId by value. Opt-in gated (A-3): with the opt-in OFF the
// behaviour is bit-identical to b21c19d (INT-C-N6).
//
// Fundamental principle (§0.3, GPT verbatim): "OI possa prendere iniziativa
// senza diventare un sistema che si auto-autorizza, si auto-alimenta o ripete
// operazioni semplicemente perché ha ricevuto un nuovo evento. Vogliamo un
// assistente persistentemente presente, non persistentemente in esecuzione."

// ============================================================================
// Schema versions + frozen limits
// ============================================================================

export const PRESENCE_MAX_CAUSALITY_DEPTH = 8; // EI-13/EI-14: fail-closed cap.

// ============================================================================
// Shared primitive unions
// ============================================================================

/** §2.1.2 EI-11 source classes. NO privileged internal identity: every class is
 *  derived from its authenticated AuthCtx or its runtime service identity. */
export type PresenceEventSourceKind =
  | "user"
  | "device"
  | "scheduler"
  | "monitor"
  | "mission_result"
  | "objective"
  | "attention"
  | "intervention";

/** §2.1.2 EI-11 trust level, derived from the source class + AuthCtx. */
export type PresenceEventTrust =
  | "authenticated"
  | "paired_device"
  | "service"
  | "internal"
  | "observed";

/** §2.1.1 EI-7 wake lifecycle states (rev.02 reformulation, C-S01-R). The model
 *  PROPOSAL (evaluation_result) is durably distinguished from the AUTHORIZED
 *  decision (decision_committed). Only an authorized ACT reaches launch. */
export type WakeState =
  | "event_persisted" // bookend: the event exists before any decision
  | "wake_reserved" // identity + budget reserved durably before evaluation
  | "evaluation_result" // the MODEL'S PROPOSAL — explicitly NOT authority
  | "decision_committed" // Control Decision Gate verdict (IGNORE|RESCHEDULE|ACT)
  | "launch_reserved" // stable missionId + revalidation marker
  | "b003_execution" // the ONLY governed execution (Tranche B black box)
  | "outcome_recorded"; // bookend: observed outcome + consumption completed

/** §2.2.1 stage-1 / §2.1.1 the proposal kinds a Cognitive Evaluation may emit.
 *  GPT clarification EI-7: transitions must anticipate IGNORE / RESCHEDULE / ACT
 *  explicitly; ONLY an authorized ACT reaches the launch reservation. */
export type EvaluationProposalKind = "IGNORE" | "RESCHEDULE" | "ACT_PROPOSAL";

/** §2.1.1 / §2.2.1 the AUTHORIZED decision kinds (Control Decision Gate verdict). */
export type AuthorizedDecisionKind = "IGNORE" | "RESCHEDULE" | "ACT";

/** §2.3.1 TS-8 the three durable stages of an occurrence (C-S07-R). Recovery may
 *  repeat an idempotent EVENT delivery with the SAME identity; it never repeats
 *  an ambiguous mutative launch. */
export type OccurrenceDeliveryState =
  | "occurrence_reserved" // deadline identified + persisted
  | "event_delivered" // PresenceEvent persisted with stable identity
  | "processing_completed"; // decision or durable result recorded

/** §2.4 PO-7 objective lifecycle. */
export type ObjectiveLifecycle = "active" | "suspended" | "blocked" | "completed" | "cancelled";

/** §2.4 contribution role of a mission to an objective. */
export type ContributionRole = "primary" | "supporting" | "verification" | "replan";

/** §2.4 / §2.1.1(c) contribution outcome. `indeterminate` BLOCKS dependent work. */
export type ContributionOutcome = "succeeded" | "failed" | "indeterminate" | "pending";

/** §2.7 B3-2 / §2.3 TS-3 / §2.1.1 EI-8(c) conditions that require an authorized
 *  intervention. The Presence Plane records + notifies; it NEVER auto-acts. */
export type InterventionKind =
  | "resume_needed" // an interrupted mission requests resume (operator-gated)
  | "deadline_reconciliation" // deadline detected; closure only via admitted B-003
  | "launch_uncertain"; // launch reserved, journal shows neither (no substitution)

/** §2.10 node-state dimensions (availability / reachability / freshness / capacity). */
export type NodeStateDimension = "availability" | "reachability" | "freshness" | "capacity";

// ============================================================================
// 1. PresenceEvent — identity, provenance, causality (§2.1, §2.1.2; EI-1..EI-14)
// ============================================================================

/** §2.1.2 EI-1/EI-11: origin derived ONLY from the authenticated AuthCtx (user /
 *  device ingress) or the runtime service identity (internal producers). NEVER
 *  from caller-supplied text. GPT harmonization: AuthCtx for authenticated
 *  ingress; runtime provenance for internal producers — complementary, never
 *  substitutable by caller text. */
export interface PresenceEventOrigin {
  kind: PresenceEventSourceKind;
  trust: PresenceEventTrust;
  /** Bounded principal/device/service identity. Runtime-stamped; caller cannot forge. */
  principalId: string;
  /** Internal producers (scheduler/monitor/mission_result): service + job identity. */
  serviceId?: string;
  /** Device ingress: the paired device id. */
  deviceId?: string;
}

/** The normalized durable event. EI-12 splits identity into three identifiers;
 *  EI-13 causality is runtime-stamped (caller cannot clear causedBy / reset
 *  causalityDepth / claim oiGenerated:false); EI-14 bounds depth + saturation
 *  fail-closed. */
export interface PresenceEvent {
  schemaVersion: "presence-event-v1";
  /** Stable OCCURRENCE identity (EI-12). A daily timer is a distinct occurrence each day. */
  eventId: string;
  /** Log sequence, assigned by the PresenceEventLog (append order). */
  seq: number;
  /** Normalized event kind. */
  kind: string;
  origin: PresenceEventOrigin;
  /** Causal ancestry. Runtime-stamped; caller values ignored (EI-13). */
  causedBy: readonly string[];
  /** Runtime-stamped; capped at PRESENCE_MAX_CAUSALITY_DEPTH, fail-closed (EI-13/EI-14). */
  causalityDepth: number;
  /** RETRANSMISSION identity (EI-12): a redelivery does not create a new action. */
  dedupKey: string;
  /** ATTENTION-EQUIVALENCE identity (EI-12): events that coalesce share this key. */
  coalescenceKey: string;
  /** Runtime-stamped: caller cannot set false to impersonate an external origin (EI-13). */
  oiGenerated: boolean;
  /** Normalized payload. */
  payload: Readonly<Record<string, unknown>>;
  /** Epoch ms assigned by the log. */
  recordedAt: number;
  /** §2.3.1 TS-9 governed routing flag, PERSISTED on the event; non-downgrade. */
  governed: boolean;
}

// ============================================================================
// 2. WakeRecord — durable lifecycle of the evaluation (§2.1.1; EI-7..EI-10, EI-15, EI-16)
// ============================================================================

/** §2.1.1: the durable reservation/observation/recovery chain event → wake →
 *  decision → mission. Recorded in the sibling wake ledger; each transition is
 *  fsync-before-ack. The ledger distinguishes the model PROPOSAL from the
 *  AUTHORIZED decision. EI-15: fan-out membership is CLOSED at dispatch (a watch
 *  created after a restart never receives historical events). EI-16: compaction
 *  preserves dedupKey/eventId/missionId needed for dedup + recovery. */
export interface WakeRecord {
  schemaVersion: "wake-record-v1";
  wakeId: string;
  eventId: string;
  coalescenceKey: string;
  watchId: string;
  state: WakeState;
  /** Set at evaluation_result: the model PROPOSAL. Confers NOTHING (not authority). */
  proposal?: EvaluationResult;
  /** Set at decision_committed: the AUTHORIZED verdict (IGNORE|RESCHEDULE|ACT). */
  decision?: AuthorizedDecision;
  /** Set at launch_reserved: stable missionId + revalidation. */
  launch?: MissionLaunchReservation;
  /** §2.5.1 reservation id (BI-4: reserved BEFORE the inference). */
  budgetReservationId?: string;
  /** EI-9: per-(eventId,watchId) fan-out units; completion is per unit. */
  fanoutUnits?: readonly string[];
  /** EI-8(c): launch_uncertain marker (reservation exists, journal shows neither). */
  launchUncertain?: boolean;
  updatedAt: number;
}

// ============================================================================
// 3. EvaluationResult — the model's structured proposal (§2.2.1 stage 1)
// ============================================================================

/** Tool-less Cognitive Evaluation output. R-2: every model call carries a
 *  motivation (reason) + a budget check. This is a PROPOSAL; it is explicitly
 *  NOT authority and NEVER launches by itself (EI-7). */
export interface EvaluationResult {
  schemaVersion: "evaluation-result-v1";
  wakeId: string;
  kind: EvaluationProposalKind;
  /** Motivation for the wake (R-2). A dispatcher refuses when no significant condition. */
  reason: string;
  /** ACT_PROPOSAL: the proposed NEW mission (day-N+k is a NEW mission, R-5). */
  proposedMission?: {
    task: string;
    objectiveId?: string;
    effort?: string;
    /** PO-11 authoritative mutation binding (ADDITIVE field, contracts-owner
     *  prerogative per S-D flag): the effect-refs this proposal intends to produce.
     *  The Control Decision Gate compares these against the objective contribution
     *  registry (verifiedEffects of prior missions, by journal value). Different
     *  arguments do NOT prove a mutation is new; absent an authoritative binding to
     *  new work the gate REFUSES conservatively. The binding therefore travels
     *  INSIDE the proposal. Effective also at the dispatch boundary. */
    proposedEffects?: readonly string[];
  };
  /** RESCHEDULE: absolute epoch ms of the future condition (never extends a deadline). */
  rescheduleTo?: number;
  /** Provider/model used (BI-8 inference accounting). */
  provider?: string;
  /** Declared conservative token estimate for the reservation (BI-9). */
  tokenEstimate?: number;
  evaluatedAt: number;
}

// ============================================================================
// 4. AuthorizedDecision — Control Decision Gate verdict (§2.1.1 / §2.2.1)
// ============================================================================

/** The AUTHORIZED decision. An ACT_PROPOSAL without an authorized decision NEVER
 *  launches (EI-7). GPT clarification EI-7: the verdict branches explicitly on
 *  IGNORE / RESCHEDULE / ACT; only an authorized ACT reaches launch_reserved.
 *  PO-11: the objective-level replay check runs here AND at the dispatch boundary. */
export interface AuthorizedDecision {
  schemaVersion: "authorized-decision-v1";
  wakeId: string;
  kind: AuthorizedDecisionKind;
  /** True only when the verdict is accepted by the Control Decision Gate. */
  authorized: boolean;
  gateReason: string;
  checksPassed: {
    /** Within the presence principal ceiling (AU-4..AU-6). */
    authority: boolean;
    /** Resource reservation admitted (BI-4..BI-10). */
    budget: boolean;
    /** PO-11 cross-mission semantic replay check passed. */
    objectiveReplay: boolean;
    /** Ceiling / remit not exceeded (AU-5 intersection). */
    ceiling: boolean;
  };
  /** For an authorized ACT: the launch binding (stable missionId). */
  launchBinding?: MissionLaunchReservation;
  decidedAt: number;
}

// ============================================================================
// 5. MissionLaunchReservation — stable wake → mission association (§2.1.1)
// ============================================================================

/** "Launch reserved": a stable missionId is reserved + the authority/ceiling is
 *  revalidated at launch time (B3-4). Lets a restart distinguish "not launched"
 *  from "maybe launched" (EI-8). The mission itself is opened by Tranche B only. */
export interface MissionLaunchReservation {
  schemaVersion: "mission-launch-reservation-v1";
  wakeId: string;
  /** Stable missionId, assigned at reservation (referenced by value elsewhere). */
  missionId: string;
  objectiveId?: string;
  /** Revalidation marker: authority/ceiling revalidated before the mission opens. */
  revalidationMarker: string;
  reservedAt: number;
}

// ============================================================================
// 6. ScheduledOccurrence — occurrence identity + delivery (§2.3.1; TS-5/TS-6/TS-8)
// ============================================================================

/** TS-5: persisted BEFORE execution; nextRunAt updated only after the record is
 *  durable. TS-8: three durable stages; recovery re-delivers idempotently with
 *  the SAME event identity, never an ambiguous mutative launch. TS-6: a stale
 *  scheduleRevision invalidates the wake. Governed policy persisted (TS-9). */
export interface ScheduledOccurrence {
  schemaVersion: "scheduled-occurrence-v1";
  occurrenceId: string;
  /** The governing job id (schedule.* surface). */
  scheduleId: string;
  /** Bumped on job modification; a stale revision invalidates the wake (TS-6). */
  scheduleRevision: number;
  /** Absolute scheduled time (epoch ms); never extended. */
  scheduledAt: number;
  deliveryState: OccurrenceDeliveryState;
  /** Set at event_delivered: the stable PresenceEvent identity (TS-8). */
  eventId?: string;
  /** TS-9: governed routing persisted on the occurrence; non-downgrade. */
  governed: boolean;
  updatedAt: number;
}

// ============================================================================
// 7. PersistentObjective — lifecycle, ownership, revision (§2.4; PO-7..PO-11)
// ============================================================================

/** §2.5.1/PO-9 aggregate accounting: MANDATORY (GPT harmonization PO-5/PO-9).
 *  The horizon alone is NOT sufficient — a new missionId does not reset the
 *  accounting. Explicit accounting periods (BI-7). */
export interface ObjectiveAggregateAccounting {
  wakesUsed: number;
  inferencesUsed: number;
  tokensReserved: number;
  missionsAuthorized: number;
  /** Current accounting period start (epoch ms); restart/regression never re-credit. */
  periodStart: number;
}

/** Manu's multi-day requirement. The objective SURVIVES mission expiry without
 *  extending any deadline (R-5: day-N+k is a NEW mission with its own budget +
 *  deadline). Owner isolation (PO-8); goal revision invalidates stale decisions.
 *  GPT clarification INT-C-W1: the witness must not attribute operator authority
 *  to the Presence Plane. */
export interface PersistentObjective {
  schemaVersion: "persistent-objective-v1";
  objectiveId: string;
  goal: string;
  /** Owner principal (PO-8): events/objectives/memory/contributions are isolated. */
  ownerPrincipalId: string;
  /** C-F02-R2 (REV-C-001-10 arbitration, OPTION B): the AUTHORITATIVE
   *  LOGICAL-OWNER BINDING (host-set at creation, persisted — NEVER the
   *  model proposal, NEVER auto-migrated from the caller). The governed
   *  launch ownership check compares THIS (fallback: ownerPrincipalId)
   *  against the FIRING watch's logical owner; a service-titled
   *  objective WITHOUT this binding is REFUSED (fail closed). The
   *  technical ownerPrincipalId (the B-003 stamp + the C-W05 bookend
   *  owner-principal filter) stays DISTINCT and UNTOUCHED. */
  logicalOwnerPrincipalId?: string;
  lifecycle: ObjectiveLifecycle;
  /** Goal revision (PO-8); bumping invalidates stale decisions. */
  revision: number;
  /** Horizon is NOT sufficient alone; aggregateAccounting is mandatory (PO-5/PO-9). */
  horizon?: number;
  aggregateAccounting: ObjectiveAggregateAccounting;
  /** ObjectiveContribution ids, referenced by value (R-4). */
  contributions: readonly string[];
  /** TS-9: governed policy persisted on the objective; non-downgrade. */
  governed: boolean;
  /** C-F03 (REV-C-001-07): the DURABLE mutating-mission claim — ONE
   *  active mutating mission per objective. The claim survives restarts
   *  (objectives.json) and is released ONLY by a recorded, non-
   *  indeterminate resolution; an uncertain/unclosed mission KEEPS it,
   *  so the subsequent launches are REFUSED (an empty contribution
   *  registry NEVER proves the absence of prior/concurrent work). */
  activeMissionClaim?: { wakeId: string; claimedAt: number };
  createdAt: number;
  updatedAt: number;
}

// ============================================================================
// 8. ObjectiveContribution — results, effects, handoff (§2.4; PO-1/PO-3/PO-11)
// ============================================================================

/** Verifiable handoff reference to a prior mission outcome (by journal value). */
export interface HandoffRef {
  /** The referenced mission id (by value; journal frozen). */
  missionId: string;
  /** Stable digest/reference of the verified effect or artifact. */
  effectRef: string;
  /** Verified at handoff time (PO-8): unverifiable references block dependent work. */
  verified: boolean;
}

/** PO-11: the contribution registry carries, per objective, the verified effects
 *  applied by prior missions (by journal value). The Control Decision Gate
 *  compares each ACT_PROPOSAL's mutations against this registry — effective ALSO
 *  at the dispatch boundary. Different arguments do NOT prove a mutation is new:
 *  absent an authoritative binding to new work, refuse (conservative). */
export interface ObjectiveContribution {
  schemaVersion: "objective-contribution-v1";
  contributionId: string;
  objectiveId: string;
  /** The contributing mission, referenced by value (R-4). */
  missionId: string;
  role: ContributionRole;
  outcome: ContributionOutcome;
  /** Verified effects applied by this mission (by journal value) — PO-11 replay detection. */
  verifiedEffects: readonly string[];
  /** Verifiable handoff references to prior outcomes (PO-8). */
  handoffRefs?: readonly HandoffRef[];
  recordedAt: number;
}

// ============================================================================
// 9. ResourceReservation — aggregate accounting + limits (§2.5.1; BI-4..BI-10)
// ============================================================================

/** BI-8 resource dimensions: limiting the NUMBER OF WAKES does not bound the
 *  Cognitive Loop's inferences. All six dimensions are accounted. */
export interface ResourceReservationDimensions {
  wakes: number;
  inferences: number;
  tokensInput: number;
  tokensOutput: number;
  missions: number;
  concurrencySlots: number;
  durationMs: number;
}

/** BI-9 conservative reservation protocol: (1) compute an admissible upper bound
 *  BEFORE the call; (2) reserve it durably + atomically against ALL applicable
 *  limits; (3) really enforce it on the request + runtime; (4) record observed
 *  consumption when available; (5) on crash / indeterminate consumption NEVER
 *  auto-refund. If the provider lacks exact accounting, a DECLARED conservative
 *  estimate is used. BI-10: the aggregate mission envelope covers authorized work
 *  (retries are not unlimited); slot release is DISTINCT from budget refund.
 *  GPT clarification BI-10: a gateway crash does not prove a remote inference
 *  ended — recover slots WITHOUT refunding budget and WITHOUT uncontrolled concurrency. */
export interface ResourceReservation {
  schemaVersion: "resource-reservation-v1";
  reservationId: string;
  principalId: string;
  watchId?: string;
  objectiveId?: string;
  missionId?: string;
  /** Step 1: admissible upper bound computed before the call. */
  upperBound: ResourceReservationDimensions;
  /** Step 2: durably + atomically reserved against every applicable limit. */
  reserved: ResourceReservationDimensions;
  /** Step 4: observed consumption, recorded when available. */
  consumed: ResourceReservationDimensions;
  /** True when a declared conservative estimate stands in for exact accounting. */
  estimateDeclared: boolean;
  /** Explicit accounting period (BI-7); restart/regression never re-credit. */
  periodId: string;
  reservedAt: number;
  /** Concurrency slots released after termination/crash (BI-10), distinct from budget. */
  slotsReleased: boolean;
}

// ============================================================================
// 10. PresenceAuthorityBinding — principal, authorizations, ceiling (§2.6; AU-1..AU-6)
// ============================================================================

/** AU-2/A-5: the presence principal is a BOUNDED identity with an explicit
 *  ceiling, REUSING acquireAuthority/createDispatchGate — NEVER a new grant type.
 *  GPT AU-4..AU-6 contract-freeze note: the current GrantsStore is NOT a complete
 *  per-owner IAM; the principal binding + ceiling MUST be actually DERIVED from
 *  persisted authorizations, including on read/config RPC operations. No second IAM.
 *  AU-5: effective authority = intersection (original authorization ∩ current grants
 *  ∩ principal policy ∩ watch remit). The principal is derived from the runtime,
 *  never a caller-supplied principalId string. */
export interface PresenceAuthorityBinding {
  schemaVersion: "presence-authority-binding-v1";
  /** Bounded presence principal, derived from the runtime (not a caller string). */
  principalId: string;
  watchId?: string;
  objectiveId?: string;
  /** Ceiling derived from persisted authorizations (incl. read/config RPCs). */
  ceiling: readonly string[];
  /** AU-5 intersection inputs (recorded for audit + revalidation). */
  sourceAuthorizations: readonly string[];
  currentGrants: readonly string[];
  principalPolicy: readonly string[];
  watchRemit: readonly string[];
  boundAt: number;
}

// ============================================================================
// 11. GovernedRoutingPolicy — persistent opt-in + non-downgrade (§2.3.1 TS-7/TS-9; §2.7)
// ============================================================================

/** TS-9: the governed policy is PERSISTED on watch, job, objective AND their
 *  pending work. Disabling the opt-in NEVER restores legacy callbacks for governed
 *  work (TS-7 non-downgrade, applied per B-003). GPT harmonization B3-6: direct
 *  legacy chat() is FORBIDDEN in governed mode; governed chat() with a durable hook
 *  is the only legal form. Governed routing that cannot reach the seam FAILS CLOSED. */
export interface GovernedRoutingPolicy {
  schemaVersion: "governed-routing-policy-v1";
  watchId?: string;
  jobId?: string;
  objectiveId?: string;
  /** Persisted opt-in flag. */
  governed: boolean;
  /** Always true: governed work never downgrades to a legacy direct call. */
  nonDowngrade: true;
  updatedAt: number;
}

// ============================================================================
// 12. InterventionRequest — conditions requiring authorized intervention (§2.7 B3-2)
// ============================================================================

/** B3-2: a wake that detects an interrupted mission requesting resume, a deadline
 *  needing reconciliation, or an uncertain launch produces an INTERVENTION REQUEST
 *  (durable record + operator-visible notification). It NEVER constructs the
 *  operator act; automatic_resume stays FORBIDDEN. TS-3/INT-C-P3: the sweep DETECTS
 *  the deadline; INT-C-N3: deadline closure only when admitted by B-003 invariants. */
export interface InterventionRequest {
  schemaVersion: "intervention-request-v1";
  interventionId: string;
  kind: InterventionKind;
  missionId?: string;
  objectiveId?: string;
  wakeId?: string;
  detail: string;
  /** Always true: operator-visible record + notification; the Presence Plane never auto-acts. */
  operatorVisible: true;
  createdAt: number;
}

// ============================================================================
// Supporting observability / node-state types (§2.9, §2.10)
// ============================================================================

/** §2.9: a motivated-decision / deferral record (R-2 motivation + observability). */
export interface MotivatedDecisionRecord {
  schemaVersion: "motivated-decision-v1";
  recordId: string;
  wakeId: string;
  eventId: string;
  decision: AuthorizedDecisionKind;
  authorized: boolean;
  motivation: string;
  /** Deferral reason when the decision is IGNORE/RESCHEDULE (no significant condition). */
  deferralReason?: string;
  recordedAt: number;
}

/** §2.10: a node-state dimension sample (availability / reachability / freshness / capacity). */
export interface NodeStateSample {
  schemaVersion: "node-state-v1";
  dimension: NodeStateDimension;
  value: number;
  /** Human-readable freshness/capacity descriptor when relevant. */
  detail?: string;
  sampledAt: number;
}// ============================================================================
// Pure derivation + validation helpers (no side effects; mirror b003-contracts.ts)
// These encode the shared invariants so the four work areas cannot diverge.
// They are intentionally conservative: fail-closed on ambiguity (GPT principle).
// ============================================================================

/** Input for deriving an event origin. Trust + principalId are derived from the
 *  authenticated AuthCtx (authenticated ingress) or the runtime service identity
 *  (internal producers) — NEVER taken from caller-supplied text. EI-1/EI-11 +
 *  GPT harmonization: AuthCtx for authenticated ingress; runtime provenance for
 *  internal producers (complementary, never substitutable by caller text). */
export interface PresenceEventOriginInput {
  authPrincipalId?: string;
  authDeviceId?: string;
  serviceId?: string;
  kind: PresenceEventSourceKind;
}

/** EI-11: map a source kind to its trust class. NO privileged internal identity:
 *  internal producers are `internal`/`service`, never automatically trusted. */
export function trustForSourceKind(kind: PresenceEventSourceKind): PresenceEventTrust {
  switch (kind) {
    case "user":
      return "authenticated";
    case "device":
      return "paired_device";
    case "scheduler":
      return "service";
    case "monitor":
    case "mission_result":
    case "objective":
    case "attention":
    case "intervention":
      return "internal";
  }
}

/** EI-1/EI-11: derive the origin. principalId comes from the AuthCtx (authenticated
 *  ingress) or the runtime service identity — never from caller text. An internal
 *  producer with no serviceId is `runtime:unknown` (fail-closed, not privileged). */
export function derivePresenceEventOrigin(input: PresenceEventOriginInput): PresenceEventOrigin {
  const trust = trustForSourceKind(input.kind);
  const internal = trust === "internal" || trust === "service";
  let principalId: string;
  if (internal) {
    principalId = input.serviceId ? "service:" + String(input.serviceId) : "runtime:unknown";
  } else {
    principalId = input.authPrincipalId ? String(input.authPrincipalId) : "";
  }
  return {
    kind: input.kind,
    trust,
    principalId,
    serviceId: internal && input.serviceId ? String(input.serviceId) : undefined,
    deviceId: trust === "paired_device" && input.authDeviceId ? String(input.authDeviceId) : undefined,
  };
}

/** EI-12: the three identity identifiers. eventId = OCCURRENCE identity; dedupKey =
 *  RETRANSMISSION identity; coalescenceKey = ATTENTION-EQUIVALENCE identity. A daily
 *  timer is a distinct occurrence each day (different eventId; the coalescenceKey may
 *  repeat across days but the eventId never does). */
export function derivePresenceEventIdentities(p: {
  eventId: string;
  dedupKey: string;
  coalescenceKey: string;
}): { eventId: string; dedupKey: string; coalescenceKey: string } {
  return {
    eventId: String(p.eventId),
    dedupKey: String(p.dedupKey),
    coalescenceKey: String(p.coalescenceKey),
  };
}

/** EI-13/EI-14: stamp causality. The RUNTIME computes causalityDepth from causedBy;
 *  caller-claimed depth / oiGenerated are structurally ignored (not accepted here).
 *  Depth above PRESENCE_MAX_CAUSALITY_DEPTH is rejected (fail-closed: the event is
 *  dropped, never silently truncated). Returns rejected=true on over-depth. */
export function stampPresenceEventCausality(p: {
  causedBy: readonly string[];
  /** Runtime-determined (NOT caller-claimed): true when OI generated this event. */
  oiGenerated: boolean;
}): {
  causedBy: readonly string[];
  causalityDepth: number;
  oiGenerated: boolean;
  rejected: boolean;
} {
  const causedBy = Array.isArray(p.causedBy) ? p.causedBy.slice() : [];
  const causalityDepth = causedBy.length;
  const rejected = causalityDepth > PRESENCE_MAX_CAUSALITY_DEPTH;
  return { causedBy, causalityDepth, oiGenerated: !!p.oiGenerated, rejected };
}

/** EI-7 + GPT clarification: validate a wake state transition. The IGNORE /
 *  RESCHEDULE / ACT branches are explicit; ONLY an authorized ACT reaches
 *  launch_reserved. decision_committed requires an authorized verdict. The
 *  IGNORE/RESCHEDULE resolution paths follow the §2.1.1 recovery table (implemented
 *  by S-A ledger + S-C gate); this guard encodes the critical ACT→launch rule.
 *  Returns { ok, reason }. */
export function validateWakeTransition(p: {
  from: WakeState;
  to: WakeState;
  decision?: { kind: AuthorizedDecisionKind; authorized: boolean };
}): { ok: boolean; reason: string } {
  const order: WakeState[] = [
    "event_persisted",
    "wake_reserved",
    "evaluation_result",
    "decision_committed",
    "launch_reserved",
    "b003_execution",
    "outcome_recorded",
  ];
  const fi = order.indexOf(p.from);
  const ti = order.indexOf(p.to);
  if (fi === -1 || ti === -1) return { ok: false, reason: "unknown wake state" };
  // Single-step forward, OR the IGNORE/RESCHEDULE resolution shortcut
  // (decision_committed -> outcome_recorded) which skips launch/execution.
  const resolutionShortcut =
    p.from === "decision_committed" &&
    p.to === "outcome_recorded" &&
    !!p.decision &&
    p.decision.kind !== "ACT";
  if (ti !== fi + 1 && !resolutionShortcut) {
    return { ok: false, reason: "illegal wake transition (advance one state): " + p.from + " -> " + p.to };
  }
  if (p.to === "decision_committed" && (!p.decision || !p.decision.authorized)) {
    return { ok: false, reason: "decision_committed requires an authorized verdict" };
  }
  if (
    p.to === "launch_reserved" &&
    (!p.decision || p.decision.kind !== "ACT" || !p.decision.authorized)
  ) {
    return {
      ok: false,
      reason: "only an authorized ACT reaches launch_reserved (IGNORE/RESCHEDULE never launch)",
    };
  }
  return { ok: true, reason: "" };
}

/** AU-5: effective authority = intersection of source authorization ∩ current grants
 *  ∩ principal policy ∩ watch remit. A grants entry is a permission WITHIN the
 *  ceiling, never a way to exceed it (EXEC-F03, reused from authority.ts). The
 *  principal binding + ceiling are DERIVED from persisted authorizations (GPT
 *  AU-4..AU-6: GrantsStore is not a complete per-owner IAM; no second IAM). */
export function intersectPresenceAuthority(p: {
  sourceAuthorizations: readonly string[];
  currentGrants: readonly string[];
  principalPolicy: readonly string[];
  watchRemit: readonly string[];
}): readonly string[] {
  const grants = new Set(p.currentGrants);
  const policy = new Set(p.principalPolicy);
  const remit = new Set(p.watchRemit);
  const out: string[] = [];
  for (const a of p.sourceAuthorizations) {
    if (grants.has(a) && policy.has(a) && remit.has(a)) out.push(a);
  }
  return out;
}

/** Structural validation of a PresenceEvent. Returns an error string, or null when valid. */
export function validatePresenceEvent(e: PresenceEvent): string | null {
  if (!e || typeof e !== "object") return "event missing";
  if (e.schemaVersion !== "presence-event-v1") return "bad schemaVersion: " + String(e.schemaVersion);
  if (!e.eventId) return "eventId required";
  if (!e.dedupKey) return "dedupKey required";
  if (!e.coalescenceKey) return "coalescenceKey required";
  if (!e.origin || !e.origin.kind) return "origin.kind required";
  if (typeof e.seq !== "number" || e.seq < 0 || !Number.isInteger(e.seq)) return "seq must be a non-negative integer";
  if (e.causalityDepth > PRESENCE_MAX_CAUSALITY_DEPTH) return "causalityDepth exceeds cap (fail-closed)";
  if (e.causalityDepth < 0) return "causalityDepth negative";
  return null;
}

/** Structural validation of a ScheduledOccurrence (TS-5/TS-8). Returns an error
 *  string, or null when valid. */
export function validateScheduledOccurrence(o: ScheduledOccurrence): string | null {
  if (!o || typeof o !== "object") return "occurrence missing";
  if (o.schemaVersion !== "scheduled-occurrence-v1") return "bad schemaVersion";
  if (!o.occurrenceId) return "occurrenceId required";
  if (!o.scheduleId) return "scheduleId required";
  if (typeof o.scheduleRevision !== "number" || o.scheduleRevision < 0) return "scheduleRevision must be >= 0";
  if (typeof o.scheduledAt !== "number" || !Number.isFinite(o.scheduledAt)) return "scheduledAt must be a finite epoch ms";
  const states: OccurrenceDeliveryState[] = ["occurrence_reserved", "event_delivered", "processing_completed"];
  if (!states.includes(o.deliveryState)) return "bad deliveryState";
  // event_delivered or beyond requires a stable eventId (TS-8 idempotent redelivery).
  if (o.deliveryState !== "occurrence_reserved" && !o.eventId) return "event_delivered requires a stable eventId (TS-8)";
  return null;
}