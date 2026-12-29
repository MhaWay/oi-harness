// ============================================================================
// presence-gateway.ts — C-001 Tranche (Presence Runtime) GATEWAY WIRING
// ----------------------------------------------------------------------------
// LEAD-OWNED module (freeze doc §8 deployment rule 4: the lead integrates —
// gateway wiring + REAL DurableKernel construction — validates the full
// suite, reviews the diff and reports the DELTA per gate).
//
// WHAT THIS MODULE IS
//   The seam between the REUSED skeletons (SchedulerRuntime / InitiativeRuntime
//   / ChatRuntime) and the governed presence components built by S-A/S-B/S-C:
//   PresenceEventLog, PresenceWakeLedger, ObjectiveRuntime,
//   PresenceInitiativeBounds, PresenceRouting, PresenceControlPlane,
//   PresenceAttentionScheduler, PresenceTemporalScheduler — and, per B3-5,
//   the REAL DurableKernel construction behind the development-only opt-in.
//
// WHAT THIS MODULE IS NOT
//   NOT a fork (R-7/A-1): every skeleton is REUSED as-is; this module only
//   wires options behind the opt-in. NOT a legacy path (A-3/TS-7): when the
//   opt-in is OFF the Gateway never constructs this class at all, and the
//   legacy fire path stays bit-identical to b21c19d (INT-C-N6).
//
// GOVERNED FIRE PIPELINE (B3-1..B3-6, EI-7/EI-8, TS-5/TS-8)
//   1. TS-5  the ScheduledOccurrence is persisted (validated frozen shape)
//            BEFORE any execution (scheduler fires).
//   2. C-N01 the event is persisted as EVIDENCE (S-A's normalize input; the
//            log stamps origin/trust/causality — caller text never forges).
//   3. EI-7  the wake is reserved in the ledger (wake_reserved BEFORE any
//            evaluation; idempotent on (eventId, watchId)).
//   4. The Control Plane evaluates a TYPED wake request (tool-less by
//      construction) and decides; an AUTHORIZED ACT commits decision +
//      launch reservation durably INSIDE decide() (EI-7).
//   5. B3-4  routeAct re-checks PO-11 (proposedEffects, contract f4f660e)
//            and revalidates the authority binding at launch time.
//   6. B3-5  the REAL DurableKernel is constructed fail-closed: authority
//            snapshot (A-5 reuse — no new grant type), objective BY VALUE
//            (R-4), unique missionId, ABSOLUTE deadline (R-5), deterministic
//            contextHash, conservative budget baseline, B-003 grants view
//            (live dispatch re-check, W06), developmentOnly:true.
//   7. B3-1/B3-6 the mission executes ONLY through ChatRuntime.chat() WITH
//      the per-invocation durable hook — the ONLY legal chat form in
//      governed mode. The unmanaged minion spawn path is EXCLUDED (B3-6):
//      governed routing that cannot reach the seam FAILS CLOSED.
//   8. EI-7  the wake ledger is closed: b003_execution -> outcome_recorded,
//            and the objective contribution is recorded BY VALUE (R-4).
//
// RECOVERY (EI-8) — tickOnce()/startupRecovery()
//   recoverPending (TS-8 crash window, SAME identity) -> temporal tick ->
//   occurrence sweep -> wake recovery sweep over the FROZEN recovery table
//   (re_evaluate / complete_consumption / restore_reschedule /
//   revalidate_and_reserve / adopt_never_relaunch / launch_uncertain /
//   record_outcome / observe_and_complete). An UNCERTAIN launch is marked +
//   surfaced as an operator-visible intervention; a substitute mission is
//   NEVER created automatically and automatic_resume is structurally absent
//   (B3-2/C-N03).
//
// NODE CONSTRAINT: --experimental-strip-types — NO enums, NO namespaces,
// NO constructor parameter properties.
// ============================================================================

import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  deriveContributionOutcome,
  delegationContentHash,
  validateAccountingBinding,
  MissionJournal,
  MissionReservationRefusalError,
  ObjectiveRuntime,
  PresenceEventLog,
  PresenceWakeLedger,
} from "@o-harness/core";
import type {
  AuthorizedDecision,
  AuthoritativeAccountingBinding,
  EvaluationResult,
  GrantsStore,
  InterventionRequest,
  MissionEnvelopeCap,
  MissionGrantsView,
  MissionLaunchReservation,
  ObjectiveMissionAttestation,
  ObjectiveMissionEvidence,
  OperatorAuthority,
  PersistentObjective,
  PresenceEvent,
  ResourceReservationDimensions,
  ScheduledOccurrence,
  WakeRecord,
  VerifyRefRequest,
  VerificationRef,
  WakeRecoveryAction,
  WakeRecoveryObserver,
} from "@o-harness/core";
import { acquireAuthority } from "./core/authority.ts";
import type { AuthoritySnapshot } from "./core/authority.ts";
import { DurableKernel, requireFullDurableHook } from "./core/durable-kernel.ts";
import type { DurableBudgetSnapshot } from "./core/durable-kernel.ts";
import type { EffectVerifier } from "./core/b003-verification.ts";
import {
  derivePresenceAuthorityBinding,
  revalidatePresenceAuthority,
} from "./presence-authority.ts";
import type { PresenceAuthorityDerivationInput } from "./presence-authority.ts";
import { createPresenceControlPlane } from "./presence-control-plane.ts";
import type {
  ControlPlaneWake,
  ControlPlaneWakeOutcome,
  EvaluationProvider,
  PresenceBoundsPort,
} from "./presence-control-plane.ts";
import { PresenceAttentionScheduler } from "./presence-attention-scheduler.ts";
import { PresenceTemporalScheduler } from "./presence-temporal-scheduler.ts";
import { PresenceRouting, RoutingRefusalError } from "./presence-routing.ts";
import { PresenceInitiativeBounds } from "./presence-initiative-bounds.ts";

// ============================================================================
// Constants + helpers
// ============================================================================

/** The runtime service identity stamped on governed events (EI-11: origin
 *  comes from the RUNTIME service identity, never from caller text). */
const SERVICE_ID = "oi-presence-gateway";

/** BI-9: the declared conservative upper bound for ONE evaluation
 *  inference when the wiring does not supply an explicit one. */
const DEFAULT_EVAL_UPPER_BOUND = { tokensInput: 4096, tokensOutput: 1024 };

/** R-5: the mission's OWN absolute deadline (default 24h — a governed
 *  launch NEVER inherits a private runtime clock). */
const DEFAULT_MISSION_DEADLINE_MS = 24 * 60 * 60 * 1000;

/** C-F02 (REV-C-001-07): the deterministic content-digest identity
 *  helper — EXPORTED (additive) so the wiring tests can declare the
 *  EXPLICIT action scope keyed by the SAME resolved watch identity the
 *  registration uses (a fire WITHOUT a jobId resolves to
 *  "legacy-sched-" + digestText(sessionId + "\n" + message)). */
export function digestText(text: string): string {
  return createHash("sha1").update(text).digest("hex").slice(0, 16);
}

// ============================================================================
// Public types
// ============================================================================

/** The effort union accepted by ChatRuntime.chat() per invocation. */
export type ChatEffort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

/** Per-invocation chat options handed to the wired chat() seam (B3-1: the
 *  per-invocation durableHook is the ONLY legal chat form in governed mode). */
export interface PresenceGatewayChatOptions {
  effort?: ChatEffort;
  principalId?: string;
  durableHook?: import("./core/durable-kernel.ts").DurableBoundaryHook;
  /** C-F01 (REV-C-001-07): the PER-INFERENCE Presence reservation seam —
   *  wired by the governed launch for objective-bound missions: EVERY
   *  REAL provider inference runs behind its OWN verified reservation
   *  (the SAME runMissionInference/missionEnvelope machinery at the
   *  correct granularity). Absent => the direct call stands (unbound /
   *  legacy deployments unchanged). */
  inferenceReservation?: (info: { turn: number; label: string; tokensCap?: number }, run: () => Promise<unknown>) => Promise<unknown>;
  /** D-RG02: the governed context flag -- the governed launch PROPAGATES
   *  it (the memory acquisition is SCOPED to the launch principal; the
   *  unscoped legacy branch is NEVER used on a governed launch). */
  governedContext?: boolean;
  /** D-RG03: the tool-less boundary -- a cognitive review turn offers NO
   *  tools (the EMPTY catalog rides the invocation's own wiring). */
  toolless?: boolean;
}

/** D-RG05-R: the PRE-AUTHORITY refusal codes -- a launch refused BEFORE
 *  the authoritative admission verification (the seam resolver block)
 *  NEVER releases the claim nor mutates objective / accounting /
 *  contribution (an authority refusal must NOT produce an indirect
 *  mutation through the cleanup path). Post-authority refusals (the
 *  resolver PASSED) keep the frozen evidence-derived release rule. */
const PRE_AUTHORITY_REFUSAL_CODES: ReadonlySet<string> = new Set([
  "objective_required_at_seam",
  "admission_identity_required",
  "reservation_required_at_seam",
  "po11_effects_binding_required",
  "identity_witness_missing",
  "identity_witness_unverifiable",
  "identity_witness_mismatch",
  "admission_resolver_unavailable",
  "admission_record_missing",
  "admission_divergence",
  "admission_not_active",
  "admission_principal_divergence",
  "admission_deadline_divergence",
  "admission_reservation_divergence",
  "admission_ceiling_divergence",
  "admission_owner_mismatch",
  // D-RG05-R: the four integral-identity divergence codes are ALSO
  // pre-authority refusals (they live INSIDE the resolver block, before
  // the authoritative verification passes) -- they MUST be in the set so a
  // refusal on them NEVER reaches the claim-release path.
  "admission_task_divergence",
  "admission_content_hash_divergence",
  "admission_objective_divergence",
  "admission_session_divergence",
]);

/** D-RG05: the host-side AUTHORITATIVE admission view the seam verifies
 *  against the durable record (the resolver is host-wired -- NEVER
 *  caller-supplied text). D-RG05-R: the view carries the INTEGRAL
 *  identity (the original task, the persisted content hash, the
 *  associated objective, the worker session binding) so the comparison
 *  proves the FULL identity of the work being authorized. */
export interface AuthoritativeAdmissionView {
  admissionId: string;
  state: string;
  principalId: string;
  deadlineAt: number;
  authorityCeiling: readonly string[];
  reservationId: string;
  originalTask: string;
  contentHash: string;
  objectiveId: string;
  workerSessionId: string;
}

export interface PresenceGatewayOptions {
  /** The gateway data directory; the presence stores live under
   *  <dataDir>/presence/* (sibling stores — the frozen mission journal is
   *  NEVER written outside the per-mission dirs, A-2/R-4). */
  dataDir: string;
  /** A-5: the EXISTING GrantsStore — the only authorization source. The
   *  presence plane NEVER creates a new grant type or store. */
  grants: GrantsStore;
  /** The wired ChatRuntime.chat() seam (the gateway passes its own chat
   *  runtime; governed launches go through it WITH the durable hook). */
  chat: (sessionId: string, message: string, opts?: PresenceGatewayChatOptions) => Promise<{ text: string }>;
  /** ALPHA-GOV-P1R-01 (P1-R05, SEAM, reversible): the delegated-WORKER
   *  result capture (the G10 drop-point fix). ABSENT / not exactly true
   *  => the baseline stands byte-identical (the worker result is NOT
   *  captured, NOT audited, NOT carried). EXACTLY true => the worker's
   *  result is captured AT THE AUTHORITATIVE POINT (the chat seam's OWN
   *  return — never re-derived, never inferred from error text), audited
   *  and carried additively in the launch result. A LATER failure (the
   *  bookend, the STOPPED skip) NEVER erases the captured+audited worker
   *  result. Resolved ONCE in the constructor (seam pattern). */
  delegatedWorkerResultCapture?: boolean;
  /** The bounded presence principal (the runtime service identity for
   *  gateway-driven fires). Fail-closed: an absent/empty principal makes
   *  the authority snapshot UNAUTHENTICATED and every launch REFUSES. */
  principalId?: string;
  /** AU-5: the principal policy ceiling (limits, never creates). */
  principalPolicy?: readonly string[];
  /** AU-4: the OWNER's persisted standing authorizations (granted tool
   *  names + owner-persisted configuration operations) carried by the
   *  gateway-driven wakes as the SOURCE authorizations of the AU-5
   *  intersection (intersectPresenceAuthority). The OWNER configures them
   *  through the existing configuration surfaces — they are NEVER the
   *  service-principal string and NEVER event-conferring. Limits, never
   *  creates: absent or empty => the derived ceiling is EMPTY => the
   *  Control Decision Gate REFUSE_ACTs (fail closed). */
  ownerAuthorizations?: readonly string[];
  /** C-W02-R(b) (REV-C-001-06): the PER-PRINCIPAL owner authorizations —
   *  the authenticated owner principal => its persisted standing
   *  authorizations. STRICT isolation: when this map is wired, the
   *  authorizations resolve ONLY by the authenticated owner (an
   *  unknown/absent principal => [] => EMPTY ceiling => REFUSE_ACT — no
   *  implicit owner, no cross-principal leakage). ABSENT => the legacy
   *  flat ownerAuthorizations (single-owner semantics, unchanged). */
  ownerAuthorizationsByPrincipal?: Record<string, readonly string[]>;
  /** C-W02-R(b): the AUTHENTICATED operational owner principal — wired
   *  by the host from the REAL RPC auth context (never caller-supplied
   *  text within the governed path; the same discipline as C-W07's
   *  callerPrincipalId). ABSENT/empty => the service principal remains
   *  the documented fail-closed placeholder (it can NEVER carry implicit
   *  owner authorizations: an unwired owner resolves the per-principal
   *  map to [] => EMPTY ceiling => REFUSE_ACT). */
  ownerPrincipalId?: string;
  /** C-F02 (REV-C-001-07): the EXPLICIT ACTION SCOPE per watch — the
   *  owner-declared SPECIFIC SUBSET of capabilities a watch is authorized
   *  for (keyed by watchId; wired from the REAL Gateway configuration +
   *  the authenticated owner). The registration persists it SEPARATELY
   *  from the observational remit (observes vs actions); a MISSING action
   *  scope is NEVER substituted with the owner's full authorizations (the
   *  derivation sees an EMPTY action scope => fail-closed refusal). */
  watchActionScopes?: Record<string, readonly string[]>;
  /** C-W08-R (REV-C-001-06): the HOST-SUPPLIED B-003 verification
   *  surface — wired into the REAL kernel at construction (the designed
   *  production seam: the kernel NEVER implements IAM and NEVER
   *  synthesizes a verifyRef — the HOST supplies verifiers +
   *  verifyRefProvider + operatorAuthority). ABSENT => the kernel stays
   *  verifier-less (the conservative semantics UNCHANGED: a mutating
   *  effect stays UNRESOLVED and BLOCKS closure — no downgrade, no
   *  synthesis, no automatic resume). */
  b003Verification?: {
    operatorAuthority?: OperatorAuthority;
    verifiers?: readonly EffectVerifier[];
    verifyRefProvider?: (input: VerifyRefRequest) => VerificationRef | undefined;
  };
  /** The evaluation provider (the lead wires the actual provider + Context
   *  Compiler). ABSENT => evaluation THROWS (fail-closed: the governed
   *  path NEVER falls back to a mutating chat() call). */
  evaluationProvider?: EvaluationProvider;
  /** BI-9: declared conservative upper bound for one evaluation. */
  evaluationUpperBound?: { tokensInput: number; tokensOutput: number };
  /** C-W04-R (REV-C-001-06 residual, PROVIDER_AND_MISSION_ACCOUNTING):
   *  the per-mission aggregate envelope caps passed through to the
   *  ObjectiveRuntime — the governed mission inference (chat) runs ONLY
   *  behind a VERIFIED reservation tied to the REAL B-003 missionId; an
   *  EXHAUSTED envelope REFUSES the launch (fail closed — the provider
   *  receives ZERO requests). Absent => reservations ACCUMULATE
   *  unconditionally (no cap enforcement). */
  missionEnvelope?: MissionEnvelopeCap;
  /** D-RG05: the HOST-SIDE authoritative admission resolver -- wired by
   *  the assembly (a LAZY closure over the durable delegation store).
   *  The seam re-verifies the DURABLE admission record + the ownership
   *  correspondence AT THE SEAM (a recomputable hash alone proves
   *  NOTHING). ABSENT at call time => the launch REFUSES (fail closed). */
  admissionResolver?: (missionId: string) => AuthoritativeAdmissionView | null;
  /** C-F03 (REV-C-001-07): the HOST-DECLARED bounds limits (additive
   *  passthrough — the FROZEN conservative DEFAULTS (DEFAULT_BOUNDS_LIMITS)
   *  are NEVER changed; a host MAY declare its own ceilings, enforced by
   *  the SAME bounds layer (BI-4 mechanics UNTOUCHED). */
  boundsLimits?: Partial<ResourceReservationDimensions>;
  /** B3-2: operator-visible notification (interventions are NEVER auto-acted). */
  notify?: (title: string, body: string) => void | Promise<void>;
  audit?: (event: string, meta: Record<string, unknown>) => void;
  broadcast?: (topic: string, data: unknown) => void;
  log?: (m: string) => void;
  now?: () => number;
  /** R-5: the governed mission deadline (absolute, per mission). */
  missionDeadlineMs?: number;
  /** The REUSED InitiativeRuntime bridge (legacy passthrough for
   *  never-governed watches + best-effort watch resolution for governed
   *  fires; the skeleton is NEVER forked, R-7). */
  initiativeBridge?: () => {
    emit?(sig: unknown): void;
    list?(): Array<{ id: string; enabled: boolean; dotSessionId?: string; remit?: readonly string[] }>;
  };
  /** C-W01 (additive): the legacy job resolver — the gateway wires it so
   *  the governed delivery of an RPC-created legacy schedule carries the
   *  job's OWN message/session/label (the legacy SchedulerRuntime store
   *  stays the configuration source, R-7: reused, never forked). The
   *  resolver is keyed by the temporal scheduleId ("rpc-<jobId>" for
   *  RPC-created jobs). Absent => the generic governed occurrence text. */
  legacyJobResolver?: (scheduleId: string) =>
    | { sessionId?: string; message?: string; label?: string }
    | undefined;
  /** A-8/B3-5: construction REQUIRES the explicit development-only opt-in
   *  (permanent YAML: development_only: true, explicit_opt_in: required,
   *  legacy_default: unchanged, production_cutover: BLOCKED). */
  developmentOnly: true;
}

/** B3-5: the options of the REAL DurableKernel construction. */
export interface KernelConstructionOptions {
  /** The session the governed mission runs in (default "s-<missionId>"). */
  sessionId?: string;
  /** C-W07 (REV-C-001-05, S-C integration point 1): the BINDING's runtime
   *  principalId (snapshot.identity.principalId derived in
   *  presence-authority.ts) the governed mission is STAMPED with — the
   *  AUTHORITATIVE runtime identity, NOT the hard-coded SERVICE_ID. This
   *  lets the C-W05 owner-principal filter attribute the mission to the
   *  correct principal. Absent/empty => the bounded presence principal
   *  (this.principalId): the unchanged fail-closed default. The wiring T3
   *  assertion (chat opts principalId === "oi-presence-gateway") STAYS
   *  GREEN because the binding's principal IS the default service principal
   *  in every test configuration (the authority derivation is untouched). */
  principalId?: string;
  /** C-W02-R (REV-C-001-06, S-C integration): the AUTHORITATIVE binding's AU-5
   *  ceiling (binding.ceiling - the effective authority derived in
   *  presence-authority.ts). The dispatch-time grants check bounds the
   *  effective capability WITHIN this ceiling (AUTH-06/EXEC-F03). Absent =>
   *  the ceiling check is skipped (unchanged for direct construction without
   *  a binding); the governed launch path ALWAYS supplies it. */
  authorityCeiling?: readonly string[];
  /** C-W03-R (REV-C-001-06): the AUTHORITATIVE derived binding of the
   *  governed launch — wired into the kernel's po11Context so the
   *  runtime's FROZEN PO-11 dispatch-boundary check runs for EVERY
   *  elementary dispatch (fail closed: a binding-less governed kernel
   *  refuses — rule 1). */
  binding?: ReturnType<typeof derivePresenceAuthorityBinding>;
  /** R-5: the ABSOLUTE deadline (default now + missionDeadlineMs). */
  deadlineAt?: number;
  /** The context hash (default: deterministic over the wake/mission/
   *  objective/session/deadline identity — B002-W02 requires a REAL,
   *  non-fabricated hash). */
  contextHash?: string;
  /** The budget snapshot provider (default: the conservative
   *  zero-consumption baseline — the kernel's own accounting is the
   *  increment and a snapshot NEVER replenishes, B-N05). */
  budgets?: () => DurableBudgetSnapshot;
}

/** B3-5: the constructed mission (kernel + the authority snapshot it was
 *  built under + the objective BY VALUE). */
export interface ConstructedMission {
  kernel: DurableKernel;
  authority: AuthoritySnapshot;
  objective: PersistentObjective | null;
  missionId: string;
  sessionId: string;
  deadlineAt: number;
  contextHash: string;
}

/** The structured launch/verdict result (never a silent failure). */
/** C-W01: the legacy job cadence as the RPC ingress carries it (the
 *  legacy SchedulerRuntime cadence shape — reused, never forked, R-7). */
export interface LegacyScheduleCadence {
  type: "every" | "daily" | "once";
  /** every: the interval in minutes. */
  minutes?: number;
  /** daily: "HH:mm" local. */
  time?: string;
  /** once: an ISO datetime. */
  at?: string;
}

/** C-W01: the legacy cadence -> the temporal scheduler cadence spec.
 *  The translation is deterministic; an invalid cadence THROWS (the
 *  ingress never guesses — the legacy SchedulerRuntime.create validates
 *  the same shape first). */
function translateLegacyCadence(
  cadence: LegacyScheduleCadence,
): { type: "every"; intervalMs: number } | { type: "daily"; time?: string } | { type: "once"; at?: number } {
  const c = (cadence ?? { type: "every", minutes: 60 }) as LegacyScheduleCadence;
  if (c.type === "every") {
    const minutes = Number(c.minutes);
    if (!Number.isFinite(minutes) || minutes <= 0) {
      throw new PresenceGatewayError("bad_cadence", "ts-1", "registerLegacyScheduleJob: 'every' requires minutes > 0");
    }
    return { type: "every", intervalMs: minutes * 60_000 };
  }
  if (c.type === "daily") return { type: "daily", time: typeof c.time === "string" ? c.time : "00:00" };
  if (c.type === "once") return { type: "once", at: typeof c.at === "string" ? Date.parse(c.at) : undefined };
  throw new PresenceGatewayError("bad_cadence", "ts-1", "registerLegacyScheduleJob: bad cadence type " + String((c as { type?: unknown }).type));
}

/** C-W01: the governed initiative ingress result (structured, never
 *  silent — a gate refusal is a refusal WITH a reason, C-N02). */
export interface GovernedInitiativeEmitResult {
  ok: boolean;
  outcome: string;
  wakeId?: string;
  reason?: string;
  text?: string;
  /** The number of watches whose signal crossed the gate and fired. */
  fired: number;
  /** Per-watch structured results (deterministic order). */
  results: Array<{ watchId: string; ok: boolean; outcome: string; wakeId?: string; reason?: string; text?: string }>;
}

export interface GovernedLaunchResult {
  ok: boolean;
  stage: string;
  reason?: string;
  code?: string;
  missionId?: string;
  wakeId?: string;
  text?: string;
}

/** The governed launch context (wake identity + execution session). */
export interface GovernedLaunchContext {
  wakeId: string;
  sessionId: string;
  message: string;
  objectiveId?: string;
  effort?: string;
  watchId?: string;
  /** F-BC06 (Tranche F): the AMBIENT wake settlement (governedWakeSettlement)
   *  carries the HOST-CONFIGURED authority axis (the firing logical owner —
   *  the watch's persisted owner, the authenticated-owner fallback) as the
   *  mission's principal: the SAME mission is then supervisable end-to-end
   *  (the supervision owner scope resolves it from the durable journal —
   *  F-INT-W1). ABSENT => the EXISTING discipline stands VERBATIM (the
   *  binding's runtime identity — bit-identical for every existing path). */
  principalId?: string;
  /** Recovery path only: commit the launch reservation in the ledger
   *  BEFORE the kernel construction (a fresh launch already carries it —
   *  decide() commits decision + launch together, EI-7). */
  reserveLaunchFirst?: boolean;
}

/** The periodic tick summary (startupRecovery/tickOnce). */
export interface TickSummary {
  pending: { redelivered: number; expired: number; cancelled: number; invalidated: number };
  tick: { fired: number; coalesced: number; skipped: number };
  occurrencesProcessed: number;
  wakesRecovered: number;
  /** C-W06-R: the deadline sweep is wired to the gateway's REAL
   *  lifecycle (the SAME tick that drives the fires + the recovery —
   *  NOT an autonomous primitive). TS-3: DETECTION ONLY. */
  deadlines: { interventions: number };
  errors: string[];
}

/** Structured, fail-closed gateway error (code + stage are stable). */
export class PresenceGatewayError extends Error {
  readonly code: string;
  readonly stage: string;
  constructor(code: string, stage: string, message: string) {
    super(message);
    this.name = "PresenceGatewayError";
    this.code = code;
    this.stage = stage;
  }
}

/** C-W06 (REV-C-001-05, criterion 1): the TRI-STATE result of the
 *  AUTHORITATIVE journal fold read (MissionJournal.inspect — the frozen
 *  journal's read-only secondary access; it NEVER takes the writer lock
 *  and NEVER mutates the journal, R-4/B-N04).
 *  - "known":   the journal folded cleanly AND carries the mission.
 *  - "absent":  the journal folded cleanly AND does NOT carry the
 *               mission (a genuinely unopened mission).
 *  - "unknown": UNKNOWN_NOT_ABSENT — the journal is UNREADABLE (IO
 *               error) or the fold STOPPED at a corrupt record / the
 *               mission folded JOURNAL_INCONSISTENT. An unreadable
 *               journal NEVER means "the mission did not happen"
 *               (fail closed): consumers must REFUSE/DEFER, never act
 *               on "absent". */
/** C-W05-R: the RELEVANT EFFECT STATE of a folded mission (by value —
 *  the fold's dispatch records aggregated; the frozen journal is NEVER
 *  written, only read). */
export interface MissionEffectState {
  dispatches: number;
  settled: number;
  uncertain: number;
  applied: number;
}

export type MissionFoldProbe =
  | { kind: "known"; status: string; principalId?: string; terminalReason?: string; effectState?: MissionEffectState }
  | { kind: "absent" }
  | { kind: "unknown" };

interface WakeDeliveryInput {
  event: PresenceEvent;
  watchId: string;
  coalescenceKey: string;
  motivation: string;
  remit?: readonly string[];
  ctx: GovernedLaunchContext;
}

// ============================================================================
// PresenceGateway
// ============================================================================

/** D-FCL-05: the runAdmissionLaunch INPUT shape — extracted VERBATIM from
 *  the former inline signature (the fields + the documented semantics are
 *  UNCHANGED; the extraction exists so the public wrapper + the private body
 *  share ONE type). The seam composition itself lives in the wrapper below. */
export interface RunAdmissionLaunchInput {
  admissionId: string;
  missionId: string;
  task: string;
  objectiveId?: string;
  effort?: string;
  /** HOST-DERIVED principal (runtime AuthCtx — NEVER a caller string). */
  principalId: string;
  /** The worker session (the GovernedAgentBinding session — REUSED). */
  sessionId: string;
  /** Host-configured delegation action scope (AU-4: only the owner
   *  configures; absent/empty => EMPTY ceiling => REFUSE fail closed). */
  remit: readonly string[];
  /** Cooperative cancellation (D-05a) — wired to ChatRuntime.chat's
   *  AbortSignal (chat.ts accepts `signal` in its opts). */
  signal?: AbortSignal;
  /** D-W01: the AUTHORITATIVE accounting binding for the objective-bound
   *  delegation (host-derived at admission, carried BY VALUE via
   *  GovernedLaunchProof). Verified at the seam via the FROZEN
   *  validateAccountingBinding (envelope + reservation existence). */
  accountingBinding?: AuthoritativeAccountingBinding;
  /** D-W02: the conserved reserved-budget reservation id (cross-checked
   *  against the accounting binding's reservationId — the SAME mutative
   *  claim identity, no second reservation). */
  reservationId?: string;
  /** D-W02: the frozen CF-D01 delegationContentHash identity witness —
   *  RECOMPUTED at the seam (a REAL admission verification, not an audit
   *  trace). */
  contentHash?: string;
  /** D-W02b: A_launch = A_admission INTERSECT A_current — SHRINK ONLY.
   *  The verified intersection carried BY VALUE from S-B (REQUIRED). */
  launchCeiling?: readonly string[];
  /** D-W02: the conserved ABSOLUTE deadline (verified still in the future
   *  at launch; NEVER renewed). */
  deadlineAt?: number;
  /** D-W02-R: the conserved idempotency key — the seam RECOMPUTES the
   *  frozen delegationContentHash over the conserved fields (the identity
   *  witness is a REAL admission verification, not an audit trace). */
  idempotencyKey?: string;
  /** P16-B (REV-G-001-55, ADDITIVE): the governed-memory scope of a SECURE
   *  governed delegation — the canonical conversation-scope key + the
   *  HOST-DERIVED memory subject carried BY VALUE from the S-B adapter.
   *  The launch carries it into the worker chat turn so the delegated
   *  agent's memory tool authority is CONVERSATION-SCOPED (NEVER the
   *  whole store). ABSENT (the pre-P16-B baseline / an unscoped
   *  delegation) => the chat turn carries NO delegated memory scope
   *  (BYTE-IDENTICAL). */
  governedMemoryScope?: { conversationScopeKey: string; memorySubject: string };
}

/** D-FCL-05: the runAdmissionLaunch RESULT shape (UNCHANGED). */
/** ALPHA-GOV-P1R-01 (P1-R05, SEAM): the captured delegated-WORKER result
 *  (the chat seam's OWN return — the authoritative point; never re-derived,
 *  never inferred from error text). ADDITIVE: the baseline launch result
 *  shape is UNCHANGED when the seam is ABSENT. */
export interface WorkerLaunchOutcome {
  /** The worker chat's OWN stop reason (empty when the wired seam does not
   *  report one — never fabricated). */
  stopReason: string;
  /** The number of tool steps the worker chat reported. */
  toolSteps: number;
  /** The communicated text length (chars). */
  textChars: number;
  /** The communicated text excerpt (first 500 chars — size discipline). */
  textExcerpt: string;
}

export interface RunAdmissionLaunchResult {
  ok: boolean;
  stage?: string;
  code?: string;
  reason?: string;
  missionId: string;
  uncertain: boolean;
  /** ALPHA-GOV-P1R-01 (P1-R05, SEAM): the captured worker result — present
   *  ONLY when the seam is ON and the worker chat RESOLVED (a chat that
   *  THREW has NO result to capture). Carried on EVERY return path after
   *  the capture (ok, STOPPED-skip, contribution-write-failure): a later
   *  failure NEVER erases the verified worker result. */
  workerOutcome?: WorkerLaunchOutcome;
}

export class PresenceGateway {
  readonly rootDir: string;
  readonly principalId: string;
  readonly grants: GrantsStore;
  readonly eventLog: PresenceEventLog;
  readonly ledger: PresenceWakeLedger;
  readonly objectives: ObjectiveRuntime;
  readonly bounds: PresenceInitiativeBounds;
  readonly routing: PresenceRouting;
  readonly controlPlane: ReturnType<typeof createPresenceControlPlane>;
  readonly attention: PresenceAttentionScheduler;
  readonly temporal: PresenceTemporalScheduler;

  #opts: PresenceGatewayOptions;
  /** In-process guard: an intervention is raised ONCE per deterministic id
   *  (a restart may raise it once more — operator-visible, never silent). */
  #raisedInterventions: Set<string> = new Set();
  /** C-W06-R: close() idempotence (the writer-lock release). */
  #closed = false;
  /** C-F06-R2 (REV-C-001-10, arbitration C-F06-R2): the DIRECT close()
   *  BYPASS GUARD — the quiescent-release flag (stopQuiescent sets it
   *  after a SUCCESSFUL drain: the ONLY route that may release the
   *  writer lock while work is pending) + the pending-tick counter (a
   *  queued or running tick is TRACKED governed work — the SAME work
   *  set the drain covers). */
  #quiescentRelease = false;
  #pendingTicks = 0;
  // C-F06 (REV-C-001-07): the QUIESCENT SHUTDOWN lifecycle — RUNNING ->
  // STOPPING (new admissions BLOCKED) -> drain / controlled cancel ->
  // persist the unresolved-work inventory -> release the writer lock ->
  // STOPPED. The in-flight governed operations are TRACKED (the drain
  // owns them); after STOPPED every admission AND every late bookend
  // write is refused (the OLD runtime NEVER writes after the ownership
  // transfer — the NEW runtime over the SAME dataDir recovers the
  // unresolved work).
  #shutdownState: "RUNNING" | "STOPPING" | "STOPPED" = "RUNNING";
  /** ALPHA-GOV-P1R-01 (P1-R05, SEAM): the delegated-worker result capture
   *  gate, resolved ONCE in the constructor (ABSENT => baseline). */
  #workerResultCapture = false;
  #inFlightOps = new Set<Promise<unknown>>();
  /** C-W06 criterion 4: the tick/recovery SERIALIZATION queue — every
   *  tickOnce() (and startupRecovery(), which delegates to it) runs
   *  INSIDE this chain, so concurrent ticks queue instead of
   *  double-processing the same occurrence/wake. The queue never
   *  rejects: a failed tick does not poison the next one. */
  #tickQueue: Promise<unknown> = Promise.resolve();

  constructor(opts: PresenceGatewayOptions) {
    if (!opts || typeof opts !== "object") {
      throw new PresenceGatewayError("options_required", "opt-in", "PresenceGateway: the options object is required");
    }
    // A-8/B3-5: the REAL kernel construction is development-only and
    // requires the EXPLICIT opt-in. No implicit elevation, ever.
    if ((opts as { developmentOnly?: unknown }).developmentOnly !== true) {
      throw new PresenceGatewayError(
        "development_only_required",
        "opt-in",
        "B3-5/A-8: PresenceGateway construction requires developmentOnly:true — the REAL DurableKernel construction is a development-only seam (production_cutover: BLOCKED)",
      );
    }
    if (typeof opts.dataDir !== "string" || opts.dataDir.length === 0) {
      throw new PresenceGatewayError("data_dir_required", "opt-in", "PresenceGateway: dataDir is required");
    }
    if (!opts.grants) {
      throw new PresenceGatewayError(
        "grants_required",
        "a-5",
        "B3-5/A-5: the EXISTING GrantsStore must be wired — the presence plane REUSES the authority stack and NEVER creates a new grant source",
      );
    }
    if (typeof opts.chat !== "function") {
      throw new PresenceGatewayError("chat_seam_required", "b3-1", "B3-1: the ChatRuntime.chat() seam must be wired — governed launches have NO other legal chat form");
    }
    this.#opts = opts;
    // ALPHA-GOV-P1R-01 (P1-R05): the capture gate, resolved ONCE (seam
    // pattern: only the EXACT value true enables it; ABSENT => baseline).
    this.#workerResultCapture = opts.delegatedWorkerResultCapture === true;
    this.principalId = String(opts.principalId && String(opts.principalId).trim().length > 0 ? opts.principalId : SERVICE_ID);
    this.grants = opts.grants;
    this.rootDir = join(opts.dataDir, "presence");
    for (const sub of ["events", "wake", "objectives", "attention", "temporal", "bounds", "routing", "missions"]) {
      mkdirSync(join(this.rootDir, sub), { recursive: true });
    }
    const now = opts.now;
    // ---- S-A stores (sibling durable stores; the journal stays frozen) ----
    this.eventLog = new PresenceEventLog({ stateDir: join(this.rootDir, "events"), ...(now ? { now } : {}) });
    this.ledger = new PresenceWakeLedger({ stateDir: join(this.rootDir, "wake"), ...(now ? { now } : {}) });
    this.objectives = new ObjectiveRuntime({
      stateDir: join(this.rootDir, "objectives"),
      ...(now ? { now } : {}),
      // C-W04-R: the per-mission envelope caps pass through — verified
      // mission-inference reservations are ENFORCED against them
      // (exhausted envelope => the provider receives ZERO requests,
      // fail closed). Absent => accumulate unconditionally.
      ...(opts.missionEnvelope ? { missionEnvelope: opts.missionEnvelope } : {}),
      // C-W05 (REV-C-001-05): the AUTHORITATIVE evidence port — a READ-ONLY
      // BY VALUE view of the B-003 mission journal. MissionJournal.inspect
      // NEVER takes the writer lock and NEVER mutates the frozen journal
      // (R-4/INT-C-N4); an unreadable journal is NO evidence (fail closed).
      evidence: {
        missionState: (missionId: string): ObjectiveMissionEvidence | undefined => this.#missionEvidence(missionId),
        // C-F04-R2 (REV-C-001-09): the AUTHORITATIVE attestation source —
        // folded from the SAME B-003 journal MissionJournal.inspect view.
        // registerVerifiedEffect REQUIRES it for provenance (a
        // self-consistent but UNATTESTED attestation is REFUSED).
        attestationFor: (missionId: string): ObjectiveMissionAttestation | undefined => this.#missionAttestation(missionId),
      },
    });
    this.bounds = new PresenceInitiativeBounds({
      stateDir: join(this.rootDir, "bounds"),
      ...(now ? { now } : {}),
      ...(opts.audit ? { audit: opts.audit } : {}),
      // C-F03: the host-declared limits (additive; the frozen defaults
      // are the fallback).
      ...(opts.boundsLimits ? { limits: opts.boundsLimits } : {}),
    });
    // ---- routing (B3-4 revalidation seam wired by the LEAD) ----
    this.routing = new PresenceRouting({
      stateDir: join(this.rootDir, "routing"),
      ledger: this.ledger,
      objectiveRuntime: this.objectives,
      bounds: this.bounds,
      revalidate: (binding) => revalidatePresenceAuthority(binding, this.#derivationInput(binding)),
      ...(opts.audit ? { audit: opts.audit } : {}),
      ...(opts.notify
        ? {
            notify: async (title: string, body: string) => {
              await this.#notify(title, body);
              return true;
            },
          }
        : {}),
      ...(opts.broadcast ? { broadcast: opts.broadcast } : {}),
      ...(now ? { now } : {}),
    });
    // ---- control plane (S-C; governed:true — the opt-in lives HERE at the
    // wiring layer, exactly as the A-3 discipline requires) ----
    this.controlPlane = createPresenceControlPlane({
      ...(opts.evaluationProvider ? { evaluator: opts.evaluationProvider } : {}),
      ledger: this.ledger,
      bounds: this.#boundsPort(),
      objectiveRuntime: this.objectives,
      grants: this.grants,
      principalId: this.principalId,
      // B3-5/EI-8(b): the mission identity is FILESYSTEM-SAFE (Windows
      // forbids ':' in path segments; the stableHash fallback format
      // contains colons and would break the mission dir/journal naming).
      // Deterministic: the SAME wake+objective always mints the SAME id
      // (the journal adoption path relies on it). C-F03-R: the SAME mint
      // is shared with the routeAct ctx + the launch catch zones
      // (#mintMissionId — the claim-release probe re-derives it).
      missionIdFor: (wakeId: string, objectiveId?: string) => this.#mintMissionId(wakeId, objectiveId),
      ...(opts.principalPolicy ? { principalPolicy: opts.principalPolicy } : {}),
      governed: true,
      onIntervention: (request) => {
        void this.#handleIntervention(request);
      },
      ...(opts.evaluationUpperBound ? { evaluationUpperBound: opts.evaluationUpperBound } : {}),
      ...(opts.audit ? { audit: opts.audit } : {}),
      ...(now ? { now } : {}),
    });
    // ---- attention (S-B; C-N01 gate + Control Plane routing, NEVER chat) ----
    this.attention = new PresenceAttentionScheduler({
      stateDir: join(this.rootDir, "attention"),
      eventLog: this.eventLog,
      ledger: this.ledger,
      controlPlane: this.controlPlane,
      bounds: this.bounds,
      objectives: { get: (objectiveId: string) => this.#objectiveById(objectiveId) },
      // C-F06-R2 (witness fix): the initiative ingress path resolves the
      // watch owner's PERSISTED standing authorizations through the
      // EXISTING #ownerAuthorizations seam (the SAME resolution the
      // converged #deliverWake path uses — per-principal strict
      // isolation when the map is wired; flat single-owner otherwise).
      ownerAuthorizations: (ownerPrincipalId: string) => this.#ownerAuthorizations(ownerPrincipalId),
      ...(opts.initiativeBridge ? { runtime: opts.initiativeBridge() } : {}),
      serviceId: SERVICE_ID,
      ...(opts.audit ? { audit: opts.audit } : {}),
      ...(opts.broadcast ? { broadcast: opts.broadcast } : {}),
      ...(opts.log ? { log: opts.log } : {}),
      ...(now ? { now } : {}),
    });
    // ---- temporal (S-B; occurrences persisted BEFORE execution, TS-5) ----
    this.temporal = new PresenceTemporalScheduler({
      stateDir: join(this.rootDir, "temporal"),
      eventLog: this.eventLog,
      serviceId: SERVICE_ID,
      ...(opts.audit ? { audit: opts.audit } : {}),
      ...(opts.broadcast ? { broadcast: opts.broadcast } : {}),
      ...(opts.log ? { log: opts.log } : {}),
      ...(now ? { now } : {}),
    });
  }

  // ==========================================================================
  // Private helpers
  // ==========================================================================

  #now(): number {
    return this.#opts.now ? this.#opts.now() : Date.now();
  }

  #audit(event: string, meta: Record<string, unknown>): void {
    try {
      this.#opts.audit?.(event, meta);
    } catch {
      /* audit is observability — never fatal to the lifecycle */
    }
  }

  #log(m: string): void {
    try {
      this.#opts.log?.(m);
    } catch {
      /* isolated */
    }
  }

  #broadcast(topic: string, data: unknown): void {
    try {
      this.#opts.broadcast?.(topic, data);
    } catch {
      /* isolated */
    }
  }

  async #notify(title: string, body: string): Promise<void> {
    if (!this.#opts.notify) return;
    try {
      await this.#opts.notify(title, body);
    } catch (err) {
      this.#log("presence notify failed: " + String(err));
    }
  }

  #objectiveById(objectiveId: string): PersistentObjective | null {
    try {
      return this.objectives.list().find((o) => o.objectiveId === objectiveId) ?? null;
    } catch {
      return null;
    }
  }

  #missionDirFor(missionId: string): string {
    return join(this.rootDir, "missions", missionId);
  }

  /** C-W06 (REV-C-001-05, criterion 1): the AUTHORITATIVE journal fold
   *  read (the legacy blind `journal.state()`-style probe is REMOVED).
   *  MissionJournal.inspect NEVER takes the writer lock and NEVER mutates
   *  the frozen journal (R-4/B-N04) — it is the authoritative read-only
   *  fold. Fail-closed tri-state:
   *   - an IO error / unreadable journal            => "unknown"
   *   - the fold STOPPED at a corrupt record        => "unknown"
   *     (a mission created after the corrupt point is INVISIBLE in the
   *     partial fold — claiming "absent" would be a fabrication);
   *   - the mission folded JOURNAL_INCONSISTENT     => "unknown";
   *   - a clean fold without the mission            => "absent";
   *   - a clean fold WITH the mission               => "known". */
  #missionFold(missionId: string): MissionFoldProbe {
    let fold;
    try {
      fold = MissionJournal.inspect(this.#missionDirFor(missionId));
    } catch {
      // IO error / unreadable journal => UNKNOWN_NOT_ABSENT (fail closed).
      return { kind: "unknown" };
    }
    // The frozen journal's inspect() stops folding at the FIRST invalid
    // record and reports it with this exact marker; everything from there
    // on is unknown.
    if (fold.inconsistent.includes("<inspection-stopped-at-corrupt-record>")) return { kind: "unknown" };
    const st = fold.missions.get(missionId);
    if (!st) return { kind: "absent" };
    if (fold.inconsistent.includes(missionId) || st.status === "JOURNAL_INCONSISTENT") return { kind: "unknown" };
    // C-W05-R (REV-C-001-06): the fold ALREADY exposes the TERMINATION
    // REASON (the closed record's terminalReason) + the dispatch records
    // (the relevant EFFECT STATE) — both are read BY VALUE and exposed
    // (CLOSED alone is NOT success: the reason + the effect state
    // decide the contribution outcome). The uncertain mirror is the
    // frozen journal's OWN predicate (effectSettled || the
    // transport-acknowledged ok); the settled mirror is the frozen
    // close rule (effectSettled || the conclusive attestation).
    const dispatches = st.dispatches instanceof Map ? Array.from(st.dispatches.values()) : [];
    return {
      kind: "known",
      status: String(st.status),
      ...(st.principalId !== undefined ? { principalId: String(st.principalId) } : {}),
      ...(typeof st.terminalReason === "string" && st.terminalReason.length > 0 ? { terminalReason: st.terminalReason } : {}),
      effectState: {
        dispatches: dispatches.length,
        settled: dispatches.filter((d) => d.effectSettled === true || d.conclusiveAttestation === true).length,
        uncertain: dispatches.filter((d) => d.effectSettled !== true && !(d.transportSettled === true && d.transportOutcome === "ok")).length,
        applied: dispatches.filter((d) => d.effectState === "applied" || d.attestedOutcome === "applied").length,
      },
    };
  }

  /** C-F03-R (REV-C-001-08): the DETERMINISTIC mission identity — the
   *  SAME wake+objective always mints the SAME id (filesystem-safe: the
   *  journal dir naming forbids ':'). SHARED by the control-plane wiring,
   *  the routeAct ctx and the launch catch zones: the claim-release
   *  decision re-derives the id this launch WOULD have opened and probes
   *  the journal for it (the AUTHORITATIVE absence evidence). */
  #mintMissionId(wakeId: string, objectiveId?: string): string {
    return "presence-" + createHash("sha1").update(wakeId + "\n" + (objectiveId ?? "")).digest("hex");
  }

  /** C-F03-R (REV-C-001-08): the claim-release DECISION — derived from
   *  the AUTHORITATIVE journal evidence (#missionFold — the
   *  UNKNOWN_NOT_ABSENT discipline) + the reservation state; NEVER from
   *  the exception type (the C-F03-R requirement). Release is allowed
   *  ONLY when (a) the work NEVER started — the journal CERTIFIES
   *  absence (or no mission identity was ever assigned), or (b) the
   *  mission is TERMINALLY RESOLVED (CLOSED + terminalReason + the
   *  contribution recorded/resolved). FORBIDDEN: an OPEN/unresolved
   *  mission, an UNREADABLE journal (UNKNOWN_NOT_ABSENT), envelope
   *  exhaustion AFTER activity — all KEEP the claim (fail closed; the
   *  EI-8 sweep owns the wake). */
  #claimReleaseAllowed(objectiveId: string, missionId: string | undefined): { allow: boolean; reason: string } {
    if (missionId === undefined) {
      return { allow: true, reason: "no mission identity was ever assigned: the work NEVER started (certified by the reservation state)" };
    }
    const fold = this.#missionFold(missionId);
    if (fold.kind === "unknown") {
      return { allow: false, reason: "the journal is UNREADABLE — UNKNOWN_NOT_ABSENT: the claim is HELD (fail closed; an unreadable journal NEVER means 'absent')" };
    }
    if (fold.kind === "absent") {
      return { allow: true, reason: "the AUTHORITATIVE journal CERTIFIES absence: no mission was ever opened for this identity" };
    }
    if (fold.status !== "CLOSED") {
      return { allow: false, reason: "the mission is " + String(fold.status ?? "UNKNOWN") + " (NOT terminal): the claim is HELD (open/unresolved mission work keeps the ownership)" };
    }
    if (!fold.terminalReason) {
      return { allow: false, reason: "the mission is CLOSED WITHOUT a recognizable terminalReason — NOT demonstrable resolution: the claim is HELD" };
    }
    try {
      const contribs = this.objectives.getContributions(objectiveId);
      const c = contribs.find((x) => x.missionId === missionId);
      if (!c) {
        return { allow: false, reason: "no contribution recorded for the mission: the claim is HELD (a terminal contribution must be recorded+persisted)" };
      }
      // C-F03-R2 (REV-C-001-09): a PENDING or INDETERMINATE contribution is
      // NOT a resolved terminal outcome => the claim is HELD (the design note:
      // "Contribution indeterminate => Vietato").
      if (c.outcome === "pending" || c.outcome === "indeterminate") {
        return { allow: false, reason: "the contribution is " + String(c.outcome) + " (NOT a resolved terminal outcome): the claim is HELD (REV-C-001-09: indeterminate => Vietato)" };
      }
      // C-F03-R2: the contribution must be CONSISTENT with the
      // AUTHORITATIVE journal (the outcome DERIVED from the fold). An
      // INCONSISTENT contribution => the claim is HELD (the design note:
      // "Contribution incoerente con il journal => Vietato").
      const derivedForRelease = deriveContributionOutcome(this.#missionEvidence(missionId));
      if (c.outcome !== derivedForRelease) {
        return { allow: false, reason: "the contribution outcome (" + String(c.outcome) + ") is INCONSISTENT with the authoritative journal derivation (" + String(derivedForRelease) + "): the claim is HELD (REV-C-001-09: incoerente col journal => Vietato)" };
      }
      return { allow: true, reason: "the mission is TERMINALLY RESOLVED (CLOSED/" + fold.terminalReason + "; contribution " + String(c.outcome) + " consistent with the journal + persisted)" };
    } catch (err) {
      return { allow: false, reason: "the contribution registry is UNREADABLE: the claim is HELD (fail closed): " + String(err instanceof Error ? err.message : err) };
    }
  }

  /** C-F03-R: the claim-release WRAPPER — derives the decision
   *  (#claimReleaseAllowed), releases ONLY when allowed (best-effort +
   *  audited); otherwise the claim is HELD (audited). */
  #releaseClaimIfAllowed(objectiveId: string, wakeId: string, missionId: string | undefined, context: string): void {
    let decision: { allow: boolean; reason: string };
    try {
      decision = this.#claimReleaseAllowed(objectiveId, missionId);
    } catch (err) {
      decision = { allow: false, reason: "the release decision could not be derived: " + String(err instanceof Error ? err.message : err) };
    }
    if (!decision.allow) {
      this.#audit("presence.serialization.claim_held", { wakeId, objectiveId, missionId: missionId ?? null, context, reason: decision.reason });
      return;
    }
    try {
      this.objectives.releaseMutatingMission(objectiveId, wakeId);
      this.#audit("presence.serialization.released", { wakeId, objectiveId, missionId: missionId ?? null, context, reason: decision.reason });
    } catch {
      this.#audit("presence.serialization.release_failed", { wakeId, objectiveId, missionId: missionId ?? null, context, detail: "best-effort: the claim STAYS (fail closed)" });
    }
  }

  /** C-W01-R checkpoint-03 precision (REV-C-001-06): the DEFINITIVE-vs-
   *  TEMPORARY gate refusal probe — a SUSPENDED watch is a DEFINITIVE
   *  refusal (the operator gate): the occurrence sweep + the wake
   *  recovery DEFER (audited) instead of attempting perpetual re-fires.
   *  A probe failure is NOT a suspension: the authoritative gate
   *  re-checks the suspension anyway (fail closed AT THE GATE). */
  #watchSuspended(watchId: string): boolean {
    try {
      return this.attention.getBoundsState(watchId).suspended === true;
    } catch {
      return false;
    }
  }

  /** C-W05 (REV-C-001-05): the AUTHORITATIVE B-003 journal evidence BY
   *  VALUE — the read-only folded state the evidence-based progression
   *  rests on. C-W06: routed through #missionFold (the SAME authoritative
   *  read) — absent OR unreadable (UNKNOWN_NOT_ABSENT) => NO evidence
   *  (fail closed). undefined = no authoritative evidence for the
   *  mission. */
  #missionEvidence(missionId: string): ObjectiveMissionEvidence | undefined {
    const fold = this.#missionFold(missionId);
    if (fold.kind !== "known") return undefined; // absent OR unknown => NO evidence
    return {
      status: fold.status,
      ...(fold.principalId !== undefined ? { principalId: fold.principalId } : {}),
      // C-W05-R: the TERMINATION REASON + the relevant EFFECT STATE are
      // exposed BY VALUE (the wired evidence port carries them to the
      // ObjectiveRuntime progression gate).
      ...(fold.terminalReason !== undefined ? { terminalReason: fold.terminalReason } : {}),
      ...(fold.effectState !== undefined ? { effectState: fold.effectState } : {}),
    };
  }

  /** C-F04-R2 (REV-C-001-09): the AUTHORITATIVE attestation for a mission's
   *  operation — FOLDED from the SAME B-003 journal (#missionFold's
   *  MissionJournal.inspect view). registerVerifiedEffect REQUIRES this for
   *  PROVENANCE: a self-consistent but UNATTESTED attestation (fabricated
   *  fields) is REFUSED. `undefined` = the fold carries NO conclusive
   *  attest_effect for the mission (fail closed: no provenance). */
  #missionAttestation(missionId: string): ObjectiveMissionAttestation | undefined {
    let fold;
    try {
      fold = MissionJournal.inspect(this.#missionDirFor(missionId));
    } catch {
      return undefined; // IO error / unreadable journal => NO provenance (fail closed).
    }
    if (fold.inconsistent.includes("<inspection-stopped-at-corrupt-record>")) return undefined;
    const st = fold.missions.get(missionId);
    if (!st) return undefined; // absent => NO provenance.
    if (fold.inconsistent.includes(missionId) || st.status === "JOURNAL_INCONSISTENT") return undefined;
    const dispatches = st.dispatches instanceof Map ? Array.from(st.dispatches.values()) : [];
    // The conclusively ATTESTED dispatch (the reconciled attest_effect record
    // with a conclusive outcome) — the fold's OWN predicate.
    const attested = dispatches.find((d) => d.conclusiveAttestation === true && typeof d.attestedOutcome === "string" && d.attestedOutcome.length > 0);
    if (!attested) return undefined; // no conclusive attestation => NO provenance.
    const vr = attested.verifyRef;
    // FCL-03 (REV-C-001-10): the CANONICAL effect identifier — the
    // journal's own per-operation identity (the dispatchKey — stable,
    // persistent, fold-verified). registerVerifiedEffect REQUIRES the
    // declared effectRef to EQUAL it (the host-side correlation: the
    // journal NEVER stores the caller's free-form label).
    return {
      dispatchKey: String(attested.dispatchKey ?? ""),
      capability: String(vr?.capability ?? ""),
      executionId: String(vr?.executionId ?? ""),
      verifyRefDigest: String(attested.verifyRefDigest ?? ""),
      attestedOutcome: String(attested.attestedOutcome),
      missionStatus: String(st.status),
      canonicalEffectRef: String(attested.dispatchKey ?? ""),
    };
  }

  /** The authority derivation input (AU-4/AU-5: the binding is DERIVED
   *  from persisted authorizations — never caller-forged). */
  #derivationInput(binding?: {
    sourceAuthorizations?: readonly string[];
    principalPolicy?: readonly string[];
    watchRemit?: readonly string[];
    watchId?: string;
  }): PresenceAuthorityDerivationInput {
    const input: PresenceAuthorityDerivationInput = {
      grants: this.grants,
      principalId: this.principalId,
    };
    if (binding) {
      if (binding.sourceAuthorizations) input.sourceAuthorizations = binding.sourceAuthorizations;
      if (binding.watchRemit) input.watchRemit = binding.watchRemit;
      if (binding.watchId !== undefined) input.watchId = binding.watchId;
    }
    const policy = this.#opts.principalPolicy ?? binding?.principalPolicy;
    if (policy) input.principalPolicy = policy;
    return input;
  }

  /** AU-4: the owner's persisted standing authorizations. C-W02-R(b)
   *  (REV-C-001-06): PER-PRINCIPAL resolution — when
   *  ownerAuthorizationsByPrincipal is wired, the authorizations resolve
   *  STRICTLY by the authenticated owner principal (an unknown/absent
   *  principal => [] — fail closed: no implicit owner, no cross-principal
   *  leakage: the service principal is NEVER a substitute for the
   *  authorized identity, AU-6). The legacy flat ownerAuthorizations
   *  option remains the single-owner fallback (unchanged semantics).
   *  Absent/empty => [] — the derivation then fails closed
   *  (REFUSE_ACT). Never the service-principal string, never
   *  event-conferring. */
  #ownerAuthorizations(forPrincipal?: string): readonly string[] {
    const map = this.#opts.ownerAuthorizationsByPrincipal;
    if (map && typeof map === "object") {
      const key = typeof forPrincipal === "string" ? forPrincipal.trim() : "";
      const list = key.length > 0 ? (map as Record<string, readonly string[]>)[key] : undefined;
      if (!Array.isArray(list)) return [];
      return this.#dedupeTools(list);
    }
    const raw = this.#opts.ownerAuthorizations;
    if (!Array.isArray(raw)) return [];
    return this.#dedupeTools(raw);
  }

  #dedupeTools(raw: readonly string[]): string[] {
    const out: string[] = [];
    for (const a of raw) {
      const s = typeof a === "string" ? a.trim() : "";
      if (s.length > 0 && !out.includes(s)) out.push(s);
    }
    return out;
  }

  /** C-W02-R(b): the AUTHENTICATED operational owner principal — the
   *  host-wired identity (the REAL RPC auth context; never
   *  caller-supplied text). Absent/empty => the service principal
   *  remains the documented fail-closed PLACEHOLDER (it can NEVER carry
   *  implicit owner authorizations). */
  #authenticatedOwnerPrincipal(): string {
    const s = typeof this.#opts.ownerPrincipalId === "string" ? this.#opts.ownerPrincipalId.trim() : "";
    return s.length > 0 ? s : this.principalId;
  }

  /** C-W02-R(b): the watch's persisted OWNER (the registration
   *  configuration — AU-4: a watch is configured by its owner).
   *  Absent => undefined (the caller falls back to the authenticated
   *  owner / the documented placeholder). */
  #watchOwnerPrincipal(watchId: string): string | undefined {
    try {
      const w = this.attention.getWatch(watchId);
      const s = typeof w?.ownerPrincipalId === "string" ? w.ownerPrincipalId.trim() : "";
      return s.length > 0 ? s : undefined;
    } catch {
      return undefined;
    }
  }

  /** C-W02-R(c): the watch's PERSISTED remit (the owner-registered
   *  configuration — THE authoritative scope). The derivation and the
   *  control-plane watch record READ it and NEVER re-expand it: each
   *  revalidation can only RESTRICT (grants/policy can only shrink the
   *  intersection). Absent => undefined (fail closed at the caller). */
  #persistedWatchRemit(watchId: string): readonly string[] | undefined {
    try {
      const w = this.attention.getWatch(watchId);
      return w && Array.isArray(w.remit) && w.remit.length > 0 ? w.remit : undefined;
    } catch {
      return undefined;
    }
  }

  /** C-F02: the watch's PERSISTED explicit action scope (the owner-
   *  declared subset — kept SEPARATE from the observational remit). */
  #persistedWatchActions(watchId: string): readonly string[] | undefined {
    try {
      const w = this.attention.getWatch(watchId);
      return w && Array.isArray(w.actions) && w.actions.length > 0 ? w.actions : undefined;
    } catch {
      return undefined;
    }
  }

  /** The watch remit: the base remit (the fire source's topics/actions).
   *  C-W02-R(c) (REV-C-001-06): the remit RESTRICTS — it is NEVER
   *  auto-expanded with the owner's authorizations (the old UNION made
   *  the AU-5 intersection succeed BY CONSTRUCTION: the watch scope
   *  never restricted anything, and two watches could not carry
   *  different authorizations). The capabilities the owner declared for
   *  a watch enter the remit ONLY through the owner-driven REGISTRATION
   *  (#registeredRemit — persisted, audited configuration); the
   *  derivation reads the PERSISTED remit and never re-expands it. */
  #watchRemit(base: readonly string[]): readonly string[] {
    const out: string[] = [];
    for (const r of base) {
      const s = typeof r === "string" ? r.trim() : "";
      if (s.length > 0 && !out.includes(s)) out.push(s);
    }
    return out;
  }

  /** C-F02 (REV-C-001-07): the registration scope — the OBSERVATIONAL
   *  base (topics) + the watch's EXPLICIT owner-declared ACTION SCOPE (a
   *  specific subset from the host-wired watchActionScopes map). The
   *  registration NEVER unions the owner's full standing authorizations
   *  into the scope (the previously contested union is RETIRED:
   *  persisting a union does not make it a restriction); a MISSING
   *  action scope stays EMPTY => the derivation sees an EMPTY action
   *  scope => fail-closed refusal. The PERSISTED configuration keeps
   *  observes (remit) and actions SEPARATE. */
  #registrationScope(base: readonly string[], watchId?: string): { remit: readonly string[]; actions: readonly string[] } {
    const remit = this.#watchRemit(base);
    const map = this.#opts.watchActionScopes;
    const declared = watchId !== undefined && map !== undefined && typeof map === "object"
      ? (map as Record<string, readonly string[]>)[watchId]
      : undefined;
    const actions = Array.isArray(declared) ? this.#dedupeTools(declared.map((x) => String(x))) : [];
    return { remit, actions };
  }

  /** The bounds port adapter (BI-4/BI-9: the Control Plane's admission +
   *  inference reservation run THROUGH the durable bounds layer — a
   *  refusal here is a refusal of the wake, never a silent pass). */
  #boundsPort(): PresenceBoundsPort {
    const self = this;
    return {
      admitWake(input) {
        try {
          const r = self.bounds.reserve({
            principalId: input.principalId ?? self.principalId,
            ...(input.scopeId !== undefined ? { watchId: input.scopeId } : {}),
            ...(input.objectiveId !== undefined ? { objectiveId: input.objectiveId } : {}),
            missionId: "wake:" + input.scopeId,
            upperBound: { wakes: 1, inferences: 1, concurrencySlots: 1 },
          });
          return { admitted: true, reservationId: r.reservationId };
        } catch (err) {
          return { admitted: false, reason: String(err instanceof Error ? err.message : err) };
        }
      },
      reserveInference(input) {
        const upper = self.#opts.evaluationUpperBound ?? DEFAULT_EVAL_UPPER_BOUND;
        try {
          const r = self.bounds.reserve({
            principalId: input.principalId ?? self.principalId,
            ...(input.scopeId !== undefined ? { watchId: input.scopeId } : {}),
            ...(input.objectiveId !== undefined ? { objectiveId: input.objectiveId } : {}),
            missionId: "eval:" + (input.scopeId ?? "control-plane"),
            upperBound: { inferences: 1, tokensInput: upper.tokensInput, tokensOutput: upper.tokensOutput, concurrencySlots: 1 },
          });
          return { ok: true, admitted: true, reservationId: r.reservationId };
        } catch (err) {
          return { ok: false, admitted: false, reason: String(err instanceof Error ? err.message : err) };
        }
      },
      releaseSlots(reservationId: string): boolean {
        return self.bounds.releaseSlots(reservationId);
      },
      recordWakeOutcome(input: { scopeId: string; outcome: "noop" | "acted" | "deferred" | "decided"; reservationId?: string }): void {
        self.#audit("bounds.wake_outcome", { scopeId: input.scopeId, outcome: input.outcome, reservationId: input.reservationId ?? null });
      },
    };
  }

  /** B3-2: an intervention is a durable operator-visible record +
   *  notification — the presence plane NEVER auto-acts on one. */
  async #handleIntervention(request: InterventionRequest): Promise<void> {
    try {
      this.routing.recordIntervention(request);
    } catch (err) {
      this.#audit("presence.intervention.record_failed", { kind: request.kind, error: String(err) });
    }
    this.#audit("presence.intervention", {
      interventionId: request.interventionId,
      kind: request.kind,
      missionId: request.missionId ?? null,
      wakeId: request.wakeId ?? null,
      detail: request.detail,
    });
    this.#broadcast("presence.intervention", {
      interventionId: request.interventionId,
      kind: request.kind,
      missionId: request.missionId ?? null,
      wakeId: request.wakeId ?? null,
      detail: request.detail,
    });
    if (!this.#raisedInterventions.has(request.interventionId)) {
      this.#raisedInterventions.add(request.interventionId);
      await this.#notify(
        "Presence intervention required (" + request.kind + ")",
        request.detail + (request.missionId ? " — mission " + request.missionId : "") + (request.wakeId ? " — wake " + request.wakeId : ""),
      );
    }
  }

  // ==========================================================================
  // B3-5 — the REAL DurableKernel construction (fail-closed)
  // ==========================================================================

  /**
   * B3-5: construct the REAL gateway DurableKernel for a launch
   * reservation. EVERY precondition fails CLOSED (no legacy path exists):
   *  - the authority snapshot is acquired through the EXISTING stack
   *    (A-5: acquireAuthority + the GrantsStore; no new grant type); an
   *    unavailable/unauthenticated snapshot REFUSES the launch;
   *  - the objective is bound BY VALUE (R-4): it must EXIST, be ACTIVE
   *    (PO-7) and be GOVERNED (TS-9 non-downgrade);
   *  - the missionId comes from the reservation (stable, unique);
   *  - the deadline is ABSOLUTE (R-5 — the mission's own bound);
   *  - the contextHash is REAL and deterministic (B002-W02);
   *  - the B-003 grants view live-references the CURRENT grants at the
   *    dispatch boundary (W06: a revoked grant refuses the dispatch).
   * The FULL hook is validated BEFORE any activity (B002-R01).
   */
  constructKernelForReservation(
    reservation: MissionLaunchReservation,
    opts: KernelConstructionOptions = {},
  ): ConstructedMission {
    if (!reservation || typeof reservation !== "object" || typeof reservation.missionId !== "string" || reservation.missionId.length === 0) {
      throw new PresenceGatewayError("reservation_shape", "b3-5", "B3-5: a MissionLaunchReservation with a stable missionId is required (fail closed)");
    }
    const missionId = reservation.missionId;
    // C-W07 (REV-C-001-05, S-C integration point 1): the STAMP principal is
    // the BINDING's runtime identity (snapshot.identity.principalId), passed
    // via opts.principalId — the AUTHORITATIVE runtime identity, NOT the
    // hard-coded SERVICE_ID. Absent/empty => the bounded presence principal
    // (this.principalId): the unchanged fail-closed default. The authority
    // PRECONDITION below stays on this.principalId (the presence service
    // identity) so the fail-closed acquisition semantics are UNCHANGED; only
    // the mission STAMP follows the binding.
    const stampPrincipalId =
      typeof opts.principalId === "string" && opts.principalId.trim().length > 0
        ? opts.principalId.trim()
        : this.principalId;
    // ---- authority (A-5 reuse; AUTH-08 fail-closed) ----
    const authority = acquireAuthority({ grants: this.grants, principalId: this.principalId });
    if (authority.status !== "available") {
      throw new PresenceGatewayError(
        "authority_unavailable",
        "b3-5",
        "B3-5/A-5: authority acquisition failed (" + (authority.status === "unavailable" ? authority.reason : "unknown") + ") — the governed launch REFUSES (fail closed; there is NO legacy path)",
      );
    }
    if (authority.identity.role !== "principal") {
      throw new PresenceGatewayError(
        "authority_unauthenticated",
        "b3-5",
        "B3-5/A-5: the presence principal is not runtime-authenticated (role: " + authority.identity.role + ") — the governed launch REFUSES (AUTH-08: an unauthenticated principal is never silently elevated)",
      );
    }
    // ---- objective BY VALUE (R-4/PO-7/TS-9) ----
    let objective: PersistentObjective | null = null;
    if (typeof reservation.objectiveId === "string" && reservation.objectiveId.length > 0) {
      objective = this.#objectiveById(reservation.objectiveId);
      if (!objective) {
        throw new PresenceGatewayError(
          "objective_missing",
          "b3-5",
          "B3-5/R-4: objective " + reservation.objectiveId + " does not exist — the launch binds the objective BY VALUE and REFUSES (fail closed)",
        );
      }
      if (objective.lifecycle !== "active") {
        throw new PresenceGatewayError(
          "objective_not_active",
          "b3-5",
          "PO-7: objective " + reservation.objectiveId + " lifecycle is " + objective.lifecycle + " — no new work is authorized",
        );
      }
      if (objective.governed !== true) {
        throw new PresenceGatewayError(
          "objective_not_governed",
          "b3-5",
          "TS-9 non-downgrade: objective " + reservation.objectiveId + " is not governed — a governed launch can NEVER take a non-governed path",
        );
      }
    }
    // ---- identity + ABSOLUTE deadline (R-5) ----
    const sessionId = String(opts.sessionId ?? ("s-" + missionId));
    const deadlineAt =
      typeof opts.deadlineAt === "number" && Number.isFinite(opts.deadlineAt)
        ? opts.deadlineAt
        : this.#now() + (this.#opts.missionDeadlineMs ?? DEFAULT_MISSION_DEADLINE_MS);
    if (!(deadlineAt > this.#now())) {
      throw new PresenceGatewayError(
        "deadline_invalid",
        "b3-5",
        "B3-5/R-5: the mission deadline must be ABSOLUTE and in the future — refused (fail closed)",
      );
    }
    // ---- deterministic context hash (B002-W02: REAL, never fabricated) ----
    const contextHash =
      typeof opts.contextHash === "string" && opts.contextHash.length > 0
        ? opts.contextHash
        : createHash("sha1")
            .update(
              JSON.stringify({
                wakeId: String(reservation.wakeId ?? ""),
                missionId,
                objectiveId: String(reservation.objectiveId ?? ""),
                sessionId,
                deadlineAt,
              }),
            )
            .digest("hex");
    // ---- budgets: the conservative zero-consumption baseline (the
    // kernel's own accounting is the increment; a snapshot NEVER
    // replenishes across a restart — B-N05) ----
    const budgets =
      opts.budgets ??
      ((): DurableBudgetSnapshot => ({ stepsConsumed: 0, toolCallsConsumed: 0, elapsedBudgetMs: 0, stagnationEpisodes: 0 }));
    // ---- the B-003 grants view: dispatch check (3) live-references the
    // CURRENT grants (W06). The EXISTING store has device+tool
    // granularity; capability/operation are BOTH matched against the
    // granted tool (documented — no new grant type is invented). ----
    const grantsStore = this.grants;
    const grantsView: MissionGrantsView = {
      // C-W07: the grants view is bound to the STAMP principal (the binding's
      // runtime identity) so the W06 check 2 (grants view principal === the
      // mission's ORIGINAL principal) stays consistent with the kernel stamp.
      principalId: stampPrincipalId,
      check(input: { deviceId?: string; capability?: string; operation?: string }) {
        const deviceId = String(input.deviceId ?? "local");
        const capability = String(input.capability ?? input.operation ?? "");
        const operation = String(input.operation ?? "");
        // A-5: the EXISTING GrantsStore is the only authorization source
        // (device+tool granularity; capability/operation are BOTH matched
        // against the granted tool — no new grant type is invented).
        const ok = grantsStore.list(deviceId).some((g) => g.tool === capability || (operation.length > 0 && g.tool === operation));
        // C-W02-R (REV-C-001-06): the AUTHORITATIVE binding's AU-5 ceiling
        // bounds the effective capability. A GrantsStore grant is a permission
        // WITHIN the ceiling, never a way to exceed it (AUTH-06/EXEC-F03).
        // Outside the ceiling => REFUSE even when a grant exists.
        const ceiling = opts.authorityCeiling;
        if (ceiling !== undefined) {
          const withinCeiling =
            ceiling.includes(capability) || (operation.length > 0 && ceiling.includes(operation));
          if (!withinCeiling) {
            return {
              authorized: false,
              reason:
                "ceiling_refused: capability " + capability + " is OUTSIDE the AU-5 binding ceiling (C-W02-R)",
            };
          }
        }
        return ok
          ? { authorized: true }
          : {
              authorized: false,
              reason:
                "grants_refused: no grant for device " + deviceId + " / tool " + capability + " (A-5: the EXISTING GrantsStore is the only authorization source)",
            };
      },
    };
    // ---- the REAL kernel (development-only; B002-W02 preconditions are
    // all satisfied above: real runId/deadlineAt/contextHash) ----
    const stateDir = this.#missionDirFor(missionId);
    mkdirSync(stateDir, { recursive: true });
    const kernel = new DurableKernel({
      stateDir,
      missionId,
      sessionId,
      // C-W07: the mission is stamped with the BINDING's runtime principal
      // (authoritative runtime identity), NOT the hard-coded SERVICE_ID —
      // the C-W05 owner-principal filter attributes the mission to the
      // correct principal (S-C integration point 1).
      principalId: stampPrincipalId,
      runId: "run-" + missionId,
      deadlineAt,
      contextHash,
      budgets,
      // C-W03-R: the AUTHORITATIVE mission context for the runtime's
      // PO-11 dispatch-boundary resolver — the derived binding + the
      // objective registry port. A governed launch ALWAYS carries it;
      // a binding-less governed kernel FAILS the check's rule 1.
      po11Context: {
        ...(opts.binding !== undefined ? { binding: opts.binding } : {}),
        ...(String(reservation.objectiveId ?? "").length > 0 ? { objectiveId: String(reservation.objectiveId) } : {}),
        objectiveRuntime: this.objectives,
      },
      developmentOnly: true,
      // C-W08-R: the HOST-SUPPLIED B-003 verification surface (the
      // designed production seam — the kernel NEVER synthesizes a
      // verifyRef and NEVER implements IAM). ABSENT => the kernel
      // stays verifier-less (conservative: a mutating effect blocks
      // closure — no downgrade).
      b003: {
        enabled: true,
        grantsView,
        ...(this.#opts.b003Verification?.operatorAuthority !== undefined
          ? { operatorAuthority: this.#opts.b003Verification.operatorAuthority }
          : {}),
        ...(this.#opts.b003Verification?.verifiers !== undefined
          ? { verifiers: [...this.#opts.b003Verification.verifiers] }
          : {}),
        ...(this.#opts.b003Verification?.verifyRefProvider !== undefined
          ? { verifyRefProvider: this.#opts.b003Verification.verifyRefProvider }
          : {}),
      },
    });
    // B002-R01 discipline: the FULL hook is validated BEFORE any activity.
    requireFullDurableHook(kernel);
    this.#audit("presence.kernel.constructed", {
      missionId,
      sessionId,
      principalId: stampPrincipalId,
      deadlineAt,
      objectiveId: reservation.objectiveId ?? null,
      wakeId: reservation.wakeId ?? null,
    });
    return { kernel, authority, objective, missionId, sessionId, deadlineAt, contextHash };
  }

  // ==========================================================================
  // The governed fire pipeline (B3-1..B3-6, EI-7, TS-5)
  // ==========================================================================

  /**
   * The governed scheduler fire (B3-6 wrapper for the REUSED
   * SchedulerRuntime chat option). TS-5: the ScheduledOccurrence is
   * persisted BEFORE any execution; then the event is persisted as
   * EVIDENCE, the wake is reserved, the Control Plane evaluates + decides,
   * and ONLY an authorized ACT launches through chat() WITH the durable
   * hook (B3-1). Every refusal is structured — there is NO legacy
   * fallback (TS-7/automatic_legacy_fallback FORBIDDEN).
   */
  async governedSchedulerChat(sessionId: string, message: string, ctx?: { jobId?: string; label?: string }): Promise<{ text: string }> {
    // C-F06 (REV-C-001-07): the ADMISSION GUARD + the in-flight tracking
    // (the drain in stopQuiescent owns the tracked operations). While
    // STOPPING/STOPPED every NEW fire is REFUSED (structured; audited).
    if (this.#shutdownState !== "RUNNING") {
      this.#audit("presence.admission.refused", { entry: "governedSchedulerChat", state: this.#shutdownState });
      return { text: this.#refuseShutdownAdmission("governedSchedulerChat") };
    }
    const op = this.#governedSchedulerChatRun(sessionId, message, ctx);
    this.#inFlightOps.add(op);
    return op.then(
      (v) => { this.#inFlightOps.delete(op); return v; },
      (e) => { this.#inFlightOps.delete(op); throw e; },
    );
  }

  /** C-F06: the former governedSchedulerChat body (the admission guard +
   *  the in-flight tracking live in the public wrapper — the pipeline is
   *  UNCHANGED). */
  async #governedSchedulerChatRun(sessionId: string, message: string, ctx?: { jobId?: string; label?: string }): Promise<{ text: string }> {
    const now = this.#now();
    // C-W07 (items 4+6, ADDITIVE seam): the schedule identity. When the fire
    // seam carries the job's TRUE jobId (the additive SchedulerRuntime chat
    // ctx), the REAL temporal identity ("rpc-"+jobId — the SAME scheduleId
    // ScheduleCreate registers with the temporal scheduler) is used, NOT a
    // synthetic content digest. Absent jobId (direct / reused-skeleton
    // callers, e.g. the wiring tests) => the deterministic content-digest
    // fallback (UNCHANGED; EI-12/TS-8 stable occurrence identity). ADDITIVE:
    // the legacy 2-argument fire callback still works (R-7 — the Scheduler
    // option signature is EXTENDED, never broken).
    const jobId = typeof ctx?.jobId === "string" ? ctx.jobId.trim() : "";
    const scheduleId = jobId.length > 0 ? "rpc-" + jobId : "legacy-sched-" + digestText(sessionId + "\n" + message);
    // The governing job (TS-8): registered ONCE — re-registration bumps
    // the revision (TS-6), which would change the occurrence identity on
    // replay. The job also keeps recoverPending from EXPIRING the
    // occurrence (a jobless occurrence is expired: "job gone").
    if (!this.temporal.getJob(scheduleId)) {
      try {
        this.temporal.registerJob({ scheduleId, cadence: { type: "once", at: now }, governed: true });
      } catch (err) {
        this.#log("governed job registration failed (the occurrence stays durable; recovery best-effort): " + String(err));
      }
    }
    let occurrence: ScheduledOccurrence | null;
    try {
      occurrence = this.temporal.recordOccurrenceOnly({ scheduleId, scheduledAt: now });
    } catch (err) {
      throw new PresenceGatewayError(
        "occurrence_not_persisted",
        "ts-5",
        "B3-6/TS-5: the ScheduledOccurrence could not be persisted — the governed fire REFUSES (no execution without a durable record; no legacy fallback): " + String(err),
      );
    }
    if (!occurrence) {
      throw new PresenceGatewayError(
        "occurrence_not_persisted",
        "ts-5",
        "B3-6/TS-5: the ScheduledOccurrence could not be persisted — the governed fire REFUSES (no execution without a durable record; no legacy fallback)",
      );
    }
    const text = await this.#runOccurrence(occurrence, { sessionId, message, source: "scheduler" });
    return { text };
  }

  /**
   * B3-6: the unmanaged minion spawn path is EXCLUDED from governed mode.
   * A governed wake must reach the B-003 durable seam through chat() WITH
   * the per-invocation durable hook; governed routing that cannot reach the
   * seam FAILS CLOSED. The legacy #fire catches this and records it as a
   * structured lastResult — no minion is ever spawned (the Tranche D
   * question stays open; nothing here pre-empts it).
   */
  governedSchedulerSpawn(task: string, opts?: { title?: string }): unknown {
    void task;
    void opts;
    throw new PresenceGatewayError(
      "b3-6_minion_path_excluded",
      "routing",
      "B3-6: the unmanaged minion spawn path is EXCLUDED from governed mode — a governed wake must reach the B-003 durable seam through chat() WITH the per-invocation durable hook; governed routing that cannot reach the seam FAILS CLOSED (no legacy spawn, no automatic_legacy_fallback)",
    );
  }

  /**
   * The governed initiative fire (B3-6 wrapper for the REUSED
   * InitiativeRuntime chat/send options). The fire callback carries no
   * watch identity (R-7: InitiativeRuntime is NEVER forked), so the
   * governing watch is resolved best-effort by dotSessionId (deterministic:
   * first by id); the fallback is a per-signal governed watch derived from
   * the content identity (stable across restarts — EI-12).
   */
  async governedInitiativeChat(
    sessionId: string,
    message: string,
    opts?: { effort?: string; persona?: "core" | "dot" },
  ): Promise<{ text: string }> {
    return this.#initiativeFire(sessionId, message, "initiative.signal", opts?.effort, opts?.persona);
  }

  /** The governed initiative send (same pipeline; kind initiative.message). */
  async governedInitiativeSend(sessionId: string, message: string, mode?: string): Promise<{ text: string }> {
    return this.#initiativeFire(sessionId, message, "initiative.message", undefined, undefined, mode);
  }

  // ==========================================================================
  // C-W01 — the governed RPC ingress (register-once + the attention
  // crossing). The gateway RPC handlers route HERE under the opt-in; the
  // legacy SchedulerRuntime/InitiativeRuntime stay the CONFIGURATION
  // sources (R-7: reused, never forked), while every FIRE crosses the
  // governed pipeline (the temporal scheduler / the Attention Scheduler).
  // Opt-OFF: these methods are NEVER reached (the gateway keeps the
  // legacy path verbatim — bit-identical to b21c19d, INT-C-N6).
  // ==========================================================================

  /** C-W01/TS-6: register an RPC-created legacy schedule with the
   *  temporal scheduler — ONCE. registerJob bumps the revision on EVERY
   *  call (TS-6: a modification invalidates pending wakes), so a
   *  per-fire/per-update re-registration would be a self-inflicted wake
   *  invalidation: the guard below makes the ingress idempotent (a repeat
   *  registers NOTHING). The legacy timer is NOT started under the
   *  opt-in — the temporal tick (tickOnce) owns the governed fires. */
  registerLegacyScheduleJob(p: { scheduleId: string; cadence: LegacyScheduleCadence }): boolean {
    const scheduleId = String(p?.scheduleId ?? "");
    if (!scheduleId) {
      throw new PresenceGatewayError("schedule_id_required", "c-w01", "registerLegacyScheduleJob: scheduleId required");
    }
    if (this.temporal.getJob(scheduleId)) {
      // Register ONCE: an existing job is NEVER re-registered (the
      // revision bump would invalidate its pending occurrences).
      return false;
    }
    const cadence = translateLegacyCadence(p.cadence);
    const firstRunAt =
      p.cadence && p.cadence.type === "once" && typeof p.cadence.at === "string"
        ? Date.parse(p.cadence.at)
        : undefined;
    this.temporal.registerJob({
      scheduleId,
      cadence,
      ...(Number.isFinite(firstRunAt as number) && (firstRunAt as number) > 0 ? { firstRunAt: firstRunAt as number } : {}),
      governed: true,
    });
    this.#audit("presence.ingress.schedule_registered", { scheduleId, cadence: cadence.type });
    return true;
  }

  /** C-W01: the governed ScheduleRunNow. The fire crosses the SAME
   *  governed pipeline as every scheduled fire (occurrence -> event
   *  evidence -> wake -> the Control Decision Gate -> chat() WITH the
   *  per-invocation durable hook). Register-once: an unregistered job
   *  (legacy state predating the ingress) is registered with a
   *  once-cadence whose firstRunAt is NEVER due — the run-now occurrence
   *  is the ONLY fire (the temporal tick never fires it). */
  async governedScheduleRunNow(p: { scheduleId: string; sessionId?: string; message?: string; label?: string }): Promise<string> {
    // C-F06 (REV-C-001-07): the admission guard + in-flight tracking (as
    // governedSchedulerChat — the former body is UNCHANGED inside the
    // private inner method).
    if (this.#shutdownState !== "RUNNING") {
      this.#audit("presence.admission.refused", { entry: "governedScheduleRunNow", state: this.#shutdownState });
      return this.#refuseShutdownAdmission("governedScheduleRunNow");
    }
    const op = this.#governedScheduleRunNowInner(p);
    this.#inFlightOps.add(op);
    return op.then(
      (v) => { this.#inFlightOps.delete(op); return v; },
      (e) => { this.#inFlightOps.delete(op); throw e; },
    );
  }

  /** C-F06: the former governedScheduleRunNow body (UNCHANGED). */
  async #governedScheduleRunNowInner(p: { scheduleId: string; sessionId?: string; message?: string; label?: string }): Promise<string> {
    const scheduleId = String(p?.scheduleId ?? "");
    if (!scheduleId) {
      throw new PresenceGatewayError("schedule_id_required", "c-w01", "governedScheduleRunNow: scheduleId required");
    }
    const now = this.#now();
    if (!this.temporal.getJob(scheduleId)) {
      this.temporal.registerJob({
        scheduleId,
        cadence: { type: "once", at: now },
        // firstRunAt NEVER due: the temporal tick must not double-fire a
        // run-now job — the occurrence below is the ONLY fire.
        firstRunAt: Number.MAX_SAFE_INTEGER,
        governed: true,
      });
      this.#audit("presence.ingress.schedule_registered", { scheduleId, cadence: "once(run-now)" });
    }
    const occurrence = this.temporal.recordOccurrenceOnly({ scheduleId, scheduledAt: now });
    if (!occurrence) {
      throw new PresenceGatewayError(
        "occurrence_not_persisted",
        "ts-5",
        "TS-5: the run-now occurrence could not be persisted — the governed fire REFUSES (fail closed; no evaluation without a durable occurrence)",
      );
    }
    const spec = this.#opts.legacyJobResolver ? this.#opts.legacyJobResolver(scheduleId) : undefined;
    const sessionId = String(p.sessionId ?? spec?.sessionId ?? "main");
    const message = String(p.message ?? spec?.message ?? "[governed run-now] schedule " + scheduleId + " fired on request");
    return this.#runOccurrence(occurrence, { sessionId, message, source: "scheduler" });
  }

  /** C-W01: the governed ScheduleSetDisabled / ScheduleRemove companion.
   *  The temporal scheduler has NO removeJob primitive — an operator
   *  disable IS the governed equivalent of a removal (disableJob CANCELS
   *  the pending reserved occurrences, TS-6 situation 4; the job record
   *  stays durable for observability). Fail-closed: a disabled job never
   *  fires; an enable re-arms it. */
  setLegacyScheduleDisabled(scheduleId: string, disabled: boolean): boolean {
    const id = String(scheduleId ?? "");
    if (!id) return false;
    return disabled ? this.temporal.disableJob(id) : this.temporal.enableJob(id);
  }

  /** C-W01: the governed InitiativeEmit ingress. The signal crosses the
   *  ATTENTION SCHEDULER — the legacy fire path (InitiativeRuntime.emit
   *  -> #fire -> direct chat) BYPASSES it (CONTRACT-FREEZE-C001.md §3:
   *  "the legacy fire path bypasses it"); here every signal crosses the
   *  C-N01 gate (attention.emit: remit match, dedup, coalescence,
   *  cooldown, budget, frequency, stagnation — deterministic pre-filters
   *  BEFORE any wake / model call, R-6/C-N02) and its delivery crosses
   *  pump() -> the Control Plane (processWake). The authorized-ACT
   *  launch + the IGNORE/RESCHEDULE resolution consume the DURABLE
   *  decision (EI-7) through the SAME verdict pipeline (#runVerdict); a
   *  decision that does not settle within the bounded convergence stays
   *  durable for the EI-8 recovery sweep (tickOnce) — never lost, never
   *  duplicated (the ledger state probe + the routeAct journal probe
   *  refuse any repeat). A gate refusal makes ZERO model calls (C-N02);
   *  a refused ingress is structured, never silent. */
  /** C-F06-R2 (REV-C-001-09): the initiative ingress carries the SAME
   *  admission guard + the SAME #inFlightOps tracking as the scheduler
   *  paths (governedSchedulerChat / governedScheduleRunNow), so the
   *  quiescent drain OWNS the initiative evaluations too (an EMPTY drain
   *  queue does NOT prove the absence of work). While STOPPING/STOPPED
   *  every NEW emit is REFUSED (structured; audited). */
  async governedInitiativeEmit(p: {
    signal: { kind: string; text?: string; source?: string; meta?: Record<string, unknown> };
    callerPrincipalId?: string;
  }): Promise<GovernedInitiativeEmitResult> {
    if (this.#shutdownState !== "RUNNING") {
      this.#audit("presence.admission.refused", { entry: "governedInitiativeEmit", state: this.#shutdownState });
      return { ok: false, outcome: "refused_shutdown", reason: this.#refuseShutdownAdmission("governedInitiativeEmit"), fired: 0, results: [] };
    }
    const op = this.#governedInitiativeEmitRun(p);
    this.#inFlightOps.add(op);
    return op.then(
      (v) => { this.#inFlightOps.delete(op); return v; },
      (e) => { this.#inFlightOps.delete(op); throw e; },
    );
  }

  /** C-F06-R2: the former public body — now the tracked inner run. */
  async #governedInitiativeEmitRun(p: {
    signal: { kind: string; text?: string; source?: string; meta?: Record<string, unknown> };
    /** AU-4: the caller's owner principal (the RPC auth context — the
     *  identity that configured the watches). Absent => the bounded
     *  presence principal (fail-closed: the decision gate derives the
     *  ceiling from the watch's standing authorizations; an unwired
     *  owner => REFUSE_ACT — never faked). */
    callerPrincipalId?: string;
  }): Promise<GovernedInitiativeEmitResult> {
    const sig = p?.signal;
    if (!sig || typeof sig !== "object" || !String(sig.kind ?? "").trim()) {
      return { ok: false, outcome: "refused_input", reason: "the signal carries no kind — refused (fail closed; the ingress never guesses)", fired: 0, results: [] };
    }
    const kind = String(sig.kind);
    const text = String(sig.text ?? "");
    // Deterministic signal identity (EI-12: a retransmission is idempotent).
    const sigId = digestText(kind + "\n" + text + "\n" + String(sig.source ?? "") + "\n" + JSON.stringify(sig.meta ?? null));
    // Best-effort legacy watch resolution (the REUSED skeleton's watches
    // are the configuration source — R-7: never forked). The legacy emit
    // discipline: a signal matching NO enabled watch is a no-op.
    const watches = this.#resolveLegacyWatches(kind, text);
    if (watches.length === 0) {
      this.#audit("presence.ingress.no_watch", { kind, sigId });
      return {
        ok: true,
        outcome: "no_watch",
        reason: "no enabled watch observes this signal (the legacy emit discipline: a non-matching signal is a no-op)",
        fired: 0,
        results: [],
      };
    }
    const results: GovernedInitiativeEmitResult["results"] = [];
    for (const w of watches) {
      results.push(await this.#ingressWatchWake(w, sig, sigId, p.callerPrincipalId));
    }
    const anyActed = results.some((r) => r.ok && r.outcome === "acted");
    const anyReplay = results.some((r) => r.outcome === "already_fired");
    const firstBad = results.find((r) => !r.ok);
    const firstText = results.find((r) => typeof r.text === "string" && r.text.length > 0);
    return {
      ok: anyActed || anyReplay,
      outcome: anyActed ? "fired" : anyReplay ? "already_fired" : String(firstBad?.outcome ?? "refused"),
      ...(firstBad?.wakeId ? { wakeId: firstBad.wakeId } : {}),
      ...(firstBad?.reason ? { reason: firstBad.reason } : {}),
      ...(firstText?.text ? { text: firstText.text } : {}),
      fired: results.filter((r) => r.ok && r.outcome === "acted").length,
      results,
    };
  }

  /** C-W01: the best-effort legacy watch resolution for the ingress. The
   *  bridge exposes NO observe-kinds — the deterministic discipline falls
   *  back to the legacy remit filter (InitiativeRuntime.#defaultJudge
   *  semantics: an empty remit matches; otherwise the signal must contain
   *  a remit word). A resolution failure yields NO watches (the ingress
   *  fires NOTHING — fail closed, never a guess). */
  #resolveLegacyWatches(kind: string, text: string): Array<{ id: string; dotSessionId?: string; remit: readonly string[]; label?: string }> {
    try {
      const bridge = this.#opts.initiativeBridge ? this.#opts.initiativeBridge() : undefined;
      const list = bridge?.list?.() ?? [];
      return list
        .filter((w) => w && w.enabled !== false)
        .filter((w) => {
          const remit = Array.isArray(w.remit) ? w.remit : [];
          if (remit.length === 0) return true;
          const hay = (text + " " + kind + " " + String((w as { label?: string }).label ?? "")).toLowerCase();
          const words = remit.join(" ").toLowerCase().split(/\s+/).filter((x) => x.length > 2);
          if (words.length === 0) return true;
          return words.some((wd) => hay.includes(wd));
        })
        .map((w) => ({
          id: String(w.id),
          dotSessionId: w.dotSessionId,
          remit: Array.isArray(w.remit) ? w.remit : [],
          label: (w as { label?: string }).label,
        }));
    } catch (err) {
      this.#log("legacy watch resolution failed (the ingress fires NOTHING — fail closed): " + String(err));
      return [];
    }
  }

  /** C-W01: one watch's ingress leg — the attention watch configuration
   *  (AU-4/TS-9) -> the C-N01 gate (attention.emit) -> the delivery
   *  crossing (pump -> processWake) -> the durable-decision consumption
   *  (#runVerdict -> #launchAuthorizedAct). */
  async #ingressWatchWake(
    w: { id: string; dotSessionId?: string; remit: readonly string[]; label?: string },
    sig: { kind: string; text?: string; source?: string; meta?: Record<string, unknown> },
    sigId: string,
    callerPrincipalId?: string,
  ): Promise<{ watchId: string; ok: boolean; outcome: string; wakeId?: string; reason?: string; text?: string }> {
    const watchId = "init:" + String(w.id);
    // 1. The attention watch configuration (AU-4: configured by its owner
    //    — the caller principal; TS-9: governed, never downgraded).
    //    Idempotent: configureWatch updates an existing record.
    // C-W07 (item 1, EI-1): the owner principal IS the AuthCtx binding.
    //    callerPrincipalId is DERIVED from the REAL RPC auth context (the
    //    gateway wires ctx.admin -> "admin" / ctx.deviceId -> deviceId;
    //    never caller-supplied text), BOUND to the watch via configureWatch
    //    and RE-DERIVED at launch (derivePresenceAuthorityBinding) — the
    //    initiative's authority is DERIVED/BOUND, never assumed. The
    //    "|| this.principalId" fallback is a fail-closed PLACEHOLDER only:
    //    an unwired owner yields an EMPTY derived ceiling => REFUSE_ACT
    //    (the gate never fakes an owner; AU-4/AU-6).
    const ownerPrincipalId = String(callerPrincipalId ?? "").trim() || this.principalId;
    // C-F02-R (REV-C-001-08): INGRESS NEVER OVERWRITES AUTHORITATIVE
    //    CONFIGURATION — the signal EMITTER cannot redefine the owner or
    //    the configuration of an EXISTING watch: ONLY an ABSENT watch is
    //    registered (the first registration binds the caller as its
    //    owner); an EXISTING watch keeps its persisted owner + config
    //    UNTOUCHED (the SAME discipline as the admission convergence).
    let existingWatch: unknown;
    try { existingWatch = this.attention.getWatch(watchId); } catch { existingWatch = undefined; }
    if (existingWatch) {
      this.#audit("presence.ingress.config_preserved", { watchId, detail: "C-F02-R: the watch EXISTS — its persisted owner + configuration are PRESERVED (the event emitter NEVER redefines an existing watch)" });
    } else {
      try {
        this.attention.configureWatch({
          watchId,
          ownerPrincipalId,
          // C-F02 (REV-C-001-07): the registration persists the
          //    OBSERVATIONAL remit and the EXPLICIT owner-declared ACTION
          //    SCOPE SEPARATELY (observes vs actions). The union with the
          //    owner's full standing authorizations is RETIRED — a missing
          //    action scope stays EMPTY (fail closed at the derivation).
          //    callerPrincipalId is DERIVED from the REAL RPC auth context
          //    — never caller-supplied text (C-W07).
          remit: this.#registrationScope(Array.isArray(w.remit) && w.remit.length > 0 ? w.remit : ["initiative"], watchId).remit,
          actions: this.#registrationScope(Array.isArray(w.remit) && w.remit.length > 0 ? w.remit : ["initiative"], watchId).actions,
          governed: true,
          bounds: { wakesPerDay: 50, cooldownMs: 0 },
        });
      } catch (err) {
        return { watchId, ok: false, outcome: "refused_config", reason: "the attention watch could not be configured — refused (fail closed; TS-7: no downgrade): " + String(err) };
      }
    }
    // 2. The C-N01 gate (attention.emit): the deterministic pre-filters
    //    (remit match, dedup, coalescence, cooldown, budget, frequency,
    //    stagnation) run BEFORE any wake / model call (R-6 / C-N02). The
    //    wake is reserved in the ledger BEFORE evaluation (EI-7).
    // EI-12: a REPLAYED signal at the SAME identity is an idempotent
    // no-op — the wake identity (derived from the dedupKey) already
    // exists; re-emitting would re-run the verdict against a settled
    // wake (the ledger stage probe + the routeAct journal probe refuse
    // any repeat — fail closed, but the operator-visible result must be
    // the IDEMPOTENT fact, not a confusing stage refusal).
    const dedupKey = "dedup-init-" + sigId;
    try {
      const replay = this.attention.listWakes().some((w) => w.dedupKey === dedupKey);
      if (replay) {
        this.#audit("presence.ingress.replay", { watchId, dedupKey });
        return { watchId, ok: true, outcome: "already_fired", reason: "the identical signal identity was already processed (EI-12 idempotence — replayed, never duplicated; the original verdict stands)" };
      }
    } catch {
      /* best-effort probe: the emit proceeds — the ledger reserve stays
       * idempotent (the SAME wake identity) and the stage probes refuse
       * any repeat (fail closed). */
    }
    const gate = this.attention.emit({
      watchId,
      kind: String(sig.kind),
      payload: {
        text: String(sig.text ?? ""),
        source: sig.source ?? null,
        meta: sig.meta ?? null,
        watchLabel: w.label ?? null,
        dotSessionId: w.dotSessionId ?? null,
      },
      dedupKey,
      coalescenceKey: watchId,
      causedBy: [],
      oiGenerated: false,
    });
    if (gate.outcome !== "queued" && gate.outcome !== "coalesced") {
      // A gate refusal is a structured refusal with ZERO model calls
      // (C-N02: the deterministic pre-filter IS the significance check).
      this.#audit("presence.ingress.gate_refused", { watchId, outcome: gate.outcome, reason: gate.reason ?? null });
      return { watchId, ok: false, outcome: gate.outcome, ...(gate.wakeId ? { wakeId: gate.wakeId } : {}), reason: String(gate.reason ?? "") };
    }
    // 3. Delivery crosses the Attention Scheduler: pump() hands the
    //    queued wake request to the Control Plane (processWake —
    //    tool-less evaluation + the Control Decision Gate).
    this.attention.pump();
    // 4. The legacy audit topic (the InitiativeFires RPC tail keeps
    //    working under the opt-in).
    // C-W07 (item 1, EI-1): attribute the AUTHORITY CONTEXT to the action —
    //    the AuthCtx-derived caller principal + the bound watch owner, so the
    //    initiative's authority is provably DERIVED/BOUND from the real auth
    //    context (authBound=false => the fail-closed placeholder owner; the
    //    Control Decision Gate REFUSE_ACTs an unwired owner — never faked).
    this.#audit("initiative.fire", { watch: watchId, dot: w.dotSessionId ?? null, kind: String(sig.kind), source: sig.source ?? null, ingress: "attention", authBound: String(callerPrincipalId ?? "").trim().length > 0, callerPrincipalId: String(callerPrincipalId ?? "").trim() || null, ownerPrincipalId });
    // 5. Consume the SETTLEMENT (bounded convergence): the launch of an
    //    authorized ACT + the IGNORE/RESCHEDULE resolution reuse the SAME
    //    verdict pipeline (#runVerdict -> #launchAuthorizedAct). An
    //    unauthorized verdict is NEVER committed to the ledger (EI-7) —
    //    the attention record carries that settlement (ok/stage/reason).
    const wakeId = String(gate.wakeId ?? "");
    const settled = wakeId ? await this.#awaitWakeSettlement(wakeId) : undefined;
    if (!wakeId || !settled) {
      return { watchId, ok: false, outcome: "convergence", ...(wakeId ? { wakeId } : {}), reason: "the wake did not settle within the bounded convergence — the EI-8 recovery sweep takes over (fail closed; never lost, never duplicated)" };
    }
    if (!settled.decision) {
      // Settled WITHOUT a committed decision: the verdict was refused by
      // the gate (an unauthorized verdict is NEVER committed — EI-7) or
      // the wake failed closed at a seam. Structured refusal, ZERO launch.
      return {
        watchId,
        ok: false,
        outcome: "refused_" + String(settled.stage ?? "gate"),
        wakeId,
        reason: String(settled.reason ?? "the verdict was refused (fail closed; no legacy fallback)"),
      };
    }
    const decision = settled.decision as NonNullable<ControlPlaneWakeOutcome["decision"]>;
    const outcome: ControlPlaneWakeOutcome = {
      ok: decision.authorized === true,
      stage: decision.authorized === true ? "completed" : "decision-gate",
      reason: String(decision.gateReason ?? ""),
      ...(settled.proposal ? { evaluation: settled.proposal as ControlPlaneWakeOutcome["evaluation"] } : {}),
      decision,
      ...(settled.launch ? { launch: settled.launch as ControlPlaneWakeOutcome["launch"] } : {}),
    };
    const verdict = await this.#runVerdict(outcome, {
      wakeId,
      sessionId: String(w.dotSessionId ?? "main"),
      message: String(sig.text ?? ""),
      watchId,
    });
    return {
      watchId,
      ok: verdict.ok,
      outcome: verdict.ok ? "acted" : "refused_" + String(verdict.stage ?? "gate"),
      wakeId,
      ...(verdict.reason ? { reason: verdict.reason } : {}),
      ...(verdict.text ? { text: verdict.text } : {}),
    };
  }

  /** C-W01: the bounded settlement convergence — pump() dispatches
   *  processWake asynchronously; the settlement is read from TWO durable
   *  sources: (1) the wake ledger — an AUTHORIZED decision is committed
   *  (EI-7); (2) the attention record — the settlement (ok/stage/reason)
   *  lands when processWake resolves, INCLUDING the unauthorized verdicts
   *  that are NEVER committed (EI-7) and the fail-closed seam/bookend
   *  failures. The wait is BOUNDED: a wake that does not settle stays
   *  durable for the EI-8 recovery sweep (tickOnce) — never lost, never
   *  duplicated (the ledger state probe + the routeAct journal probe
   *  refuse any repeat). */
  async #awaitWakeSettlement(
    wakeId: string,
  ): Promise<{ decision?: unknown; proposal?: unknown; launch?: unknown; stage?: string; reason?: string } | undefined> {
    for (let i = 0; i < 120; i++) {
      try {
        const rec = this.ledger.get(wakeId);
        if (rec && (rec.decision || rec.state === "outcome_recorded")) {
          return {
            ...(rec.decision ? { decision: rec.decision } : {}),
            ...(rec.proposal ? { proposal: rec.proposal } : {}),
            ...(rec.launch ? { launch: rec.launch } : {}),
          };
        }
      } catch {
        /* best-effort probe */
      }
      try {
        const aw = this.attention.getWake(wakeId);
        if (aw && aw.outcome) {
          return { stage: aw.outcome.stage, reason: aw.outcome.reason };
        }
      } catch {
        /* best-effort probe */
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return undefined;
  }

  async #initiativeFire(
    sessionId: string,
    message: string,
    kind: string,
    effort?: string,
    persona?: string,
    mode?: string,
  ): Promise<{ text: string }> {
    const sigId = digestText(sessionId + "\n" + message + "\n" + (mode ?? ""));
    // Best-effort legacy watch resolution (the reused skeleton's callback
    // carries no watch id — R-7 forbids forking InitiativeRuntime).
    let legacyWatchId: string | undefined;
    let legacyRemit: readonly string[] | undefined;
    try {
      const bridge = this.#opts.initiativeBridge ? this.#opts.initiativeBridge() : undefined;
      const watches = (bridge?.list?.() ?? []).filter((w) => w && w.enabled && w.dotSessionId === sessionId);
      watches.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      if (watches.length > 0) {
        legacyWatchId = String(watches[0].id);
        legacyRemit = Array.isArray(watches[0].remit) ? watches[0].remit : undefined;
      }
    } catch (err) {
      this.#log("initiative bridge resolution failed (per-signal fallback): " + String(err));
    }
    const watchId = legacyWatchId ? "init:" + legacyWatchId : "sig:" + sigId;
    const remit =
      legacyRemit && legacyRemit.length > 0
        ? legacyRemit
        : String(message)
            .split(/[\s,;:]+/)
            .filter((w) => w.length > 2)
            .slice(0, 8);
    // C-N01: the event is persisted as EVIDENCE BEFORE evaluation. The
    // dedupKey is the stable signal identity (EI-12: a redelivery never
    // creates a new action).
    let event: PresenceEvent;
    try {
      event = this.eventLog.append({
        eventId: "evt-" + kind.split(".")[0] + "-" + sigId,
        kind,
        source: { kind: "monitor", serviceId: SERVICE_ID },
        dedupKey: "dedup-" + sigId,
        coalescenceKey: "init:" + watchId,
        causedBy: [],
        oiGenerated: false,
        payload: {
          sessionId,
          message,
          watchId,
          legacyWatchId: legacyWatchId ?? null,
          effort: effort ?? null,
          persona: persona ?? null,
          mode: mode ?? null,
          // C-W07 (REV-C-001-05, item 2): TRUE PROVENANCE / causal chain —
          // WHAT led to this governed fire (the signal identity, the resolved
          // TRUE watch identity, the originating session), NOT a synthetic
          // placeholder. ADDITIVE evidence field; the event identity
          // (eventId/dedupKey) and causality stamping are UNCHANGED.
          provenance: {
            signalId: sigId,
            trueWatchId: legacyWatchId ?? null,
            effectiveWatchId: watchId,
            sessionId,
            ingress: "initiative.fire",
          },
        },
        governed: true,
      });
    } catch (err) {
      throw new PresenceGatewayError(
        "event_not_persisted",
        "c-n01",
        "C-N01: the initiative event could not be persisted — the governed fire REFUSES (fail closed; no evaluation without a durable event; no legacy fallback): " + String(err),
      );
    }
    const verdict = await this.#deliverWake({
      event,
      watchId,
      coalescenceKey: "init:" + watchId,
      remit,
      motivation:
        "initiative signal on watch " + watchId + ": " + String(message).slice(0, 160) + (mode ? " (mode " + mode + ")" : ""),
      ctx: {
        wakeId: "",
        sessionId,
        message: String(message),
        effort,
        watchId,
      },
    });
    return { text: verdict.text ?? (verdict.ok ? "" : "governed refusal (" + verdict.stage + "): " + String(verdict.reason ?? "")) };
  }

  /** The occurrence pipeline: event evidence -> wake -> processWake ->
   *  verdict -> occurrence bookend (TS-5: the durable record precedes the
   *  execution; the bookend closes it). */
  async #runOccurrence(
    occurrence: ScheduledOccurrence,
    ctx: { sessionId: string; message: string; source: "scheduler" | "temporal" },
  ): Promise<string> {
    let event: PresenceEvent;
    try {
      event = this.eventLog.append({
        eventId: occurrence.occurrenceId,
        kind: "schedule.fire",
        source: { kind: "scheduler", serviceId: SERVICE_ID },
        dedupKey: "dedup-" + occurrence.occurrenceId,
        coalescenceKey: "sched:" + occurrence.scheduleId,
        causedBy: [],
        oiGenerated: false, // a schedule fire is NOT OI-generated text (EI-13)
        payload: {
          scheduleId: occurrence.scheduleId,
          scheduleRevision: occurrence.scheduleRevision,
          scheduledAt: occurrence.scheduledAt,
          sessionId: ctx.sessionId,
          message: ctx.message,
          fireSource: ctx.source,
          // C-W07 (REV-C-001-05, items 2+4): TRUE temporal provenance — the
          // ACTUAL occurrence identity (occurrenceId) + the job's REAL
          // revision from the temporal scheduler (TS-5), NOT a synthetic
          // placeholder. ADDITIVE evidence field; the event identity and
          // dedup/dedupKey behaviour are UNCHANGED.
          provenance: {
            occurrenceId: occurrence.occurrenceId,
            scheduleId: occurrence.scheduleId,
            scheduleRevision: occurrence.scheduleRevision,
            scheduledAt: occurrence.scheduledAt,
            fireSource: ctx.source,
            ingress: "scheduler.occurrence",
          },
        },
        governed: true,
      });
    } catch (err) {
      throw new PresenceGatewayError(
        "event_not_persisted",
        "c-n01",
        "C-N01/TS-5: the schedule event could not be persisted — the governed fire REFUSES (fail closed): " + String(err),
      );
    }
    // C-W06-R (REV-C-001-06, EI-9/EI-15): the fan-out is wired to the
    // gateway's REAL fire lifecycle — the membership snapshot is CLOSED
    // at dispatch (the event is durable BEFORE the fan-out); the
    // consumption units are marked ONLY with the resolution (the
    // #completeOccurrence bookend). Best-effort: a dispatch failure is
    // audited (the consumption marking still creates the units on
    // demand — the event is NEVER fabricated as consumed).
    try {
      this.eventLog.dispatchFanOut({ eventId: event.eventId, watchIds: ["sched:" + occurrence.scheduleId] });
    } catch (err) {
      this.#audit("presence.fanout.dispatch_failed", { eventId: event.eventId, watchId: "sched:" + occurrence.scheduleId, error: String(err) });
    }
    // TS-8 delivery convergence: the occurrence leaves the reserved state
    // through the temporal scheduler's OWN delivery path (recoverPending
    // redelivers reserved occurrences with the SAME identity; the log
    // dedups by dedupKey, so the manual append above keeps its richer
    // evidence payload). Without this the markProcessingCompleted
    // bookend below would be a stage skip (refused: TS-8).
    try {
      this.temporal.recoverPending(occurrence.scheduledAt);
    } catch (err) {
      this.#log("occurrence delivery convergence failed (the tick sweep retries the SAME identity): " + String(err));
    }
    const verdict = await this.#deliverWake({
      event,
      watchId: "sched:" + occurrence.scheduleId,
      coalescenceKey: "sched:" + occurrence.scheduleId,
      motivation:
        "scheduled fire: occurrence " + occurrence.occurrenceId + " of job " + occurrence.scheduleId + " (TS-5 durable record precedes execution)",
      ctx: { wakeId: "", sessionId: ctx.sessionId, message: ctx.message, watchId: "sched:" + occurrence.scheduleId },
    });
    // C-W06-R problem A (REV-C-001-06): the occurrence bookend — the
    // wake's EXISTENCE proves the RESERVATION, NOT the durable
    // resolution (#completeOccurrence: the completion is recorded ONLY
    // when the resolution chain is durable; otherwise the responsibility
    // transfer to the wake ledger is EXPLICIT + durable + recoverable —
    // the occurrence is NEVER represented as concluded that has not
    // concluded; no stage-skip: markProcessingCompleted still refuses an
    // occurrence_reserved stage skip with TS-8).
    const bookend = this.#completeOccurrence(occurrence.occurrenceId, event.eventId, "sched:" + occurrence.scheduleId, verdict);
    if (bookend === "no_wake") {
      this.#log("occurrence " + occurrence.occurrenceId + " NOT completed — no durable wake record (stage " + String(verdict.stage) + "); the occurrence stays delivered and the tick sweep retries the SAME identity (TS-8/C-W06)");
    }
    return verdict.text ?? (verdict.ok ? "" : "governed refusal (" + verdict.stage + "): " + String(verdict.reason ?? ""));
  }

  /** C-W06-R problem A (REV-C-001-06): the occurrence completion
   *  bookend — ONE implementation shared by #runOccurrence and the tick
   *  sweep. The wake's EXISTENCE proves the RESERVATION (EI-7 identity +
   *  budget), NOT the durable resolution: the completion is recorded
   *  ONLY when the resolution chain is durably recorded (this delivery's
   *  verdict ok => the resolution was recorded; or the wake ledger
   *  ALREADY carries outcome_recorded — e.g. an EI-8 recovery sweep
   *  resolved it). Otherwise the responsibility transfer to the wake
   *  ledger is EXPLICIT + durable + recoverable: an audit marker
   *  (presence.occurrence.completion_delegated) and the occurrence
   *  STAYS event_delivered (the tick sweep retries the SAME identity —
   *  nothing is represented as concluded that has not concluded). The
   *  fan-out consumption (EI-9/EI-15) is marked ONLY with the
   *  resolution. */
  #completeOccurrence(occurrenceId: string, eventId: string, watchId: string, verdict: GovernedLaunchResult): "completed" | "delegated" | "no_wake" {
    const completed = (): "completed" => {
      try {
        this.temporal.markProcessingCompleted(occurrenceId);
      } catch (err) {
        this.#log("occurrence completion bookend failed (recoverPending will retry the SAME identity): " + String(err));
      }
      try {
        this.eventLog.markConsumed(eventId, watchId);
      } catch (err) {
        this.#audit("presence.fanout.mark_failed", { eventId, watchId, error: String(err) });
      }
      return "completed";
    };
    if (verdict.ok === true) return completed();
    if (verdict.wakeId === undefined) return "no_wake";
    let state = "unknown";
    try {
      state = String(this.ledger.get(verdict.wakeId)?.state ?? "unknown");
    } catch {
      state = "unknown";
    }
    if (state === "outcome_recorded") return completed();
    this.#audit("presence.occurrence.completion_delegated", {
      occurrenceId,
      wakeId: verdict.wakeId,
      stage: verdict.stage,
      reason: verdict.reason ?? null,
      wakeState: state,
      detail: "the wake is durably RESERVED but its resolution is NOT recorded — the completion responsibility is delegated to the EI-8 recovery table; the occurrence stays event_delivered (C-W06-R problem A: recoverable, never fabricated)",
    });
    this.#log("occurrence " + occurrenceId + " NOT completed — the resolution is delegated to wake " + verdict.wakeId + " (the EI-8 recovery owns it; the tick sweep retries the SAME identity)");
    return "delegated";
  }

  /** The bounded wake delivery: reserve (EI-7 identity BEFORE evaluation)
   *  -> the typed ControlPlaneWake -> processWake (tool-less evaluation +
   *  the Control Decision Gate; an authorized ACT commits decision + launch
   *  reservation durably INSIDE decide()) -> the verdict resolution. */
  async #deliverWake(input: WakeDeliveryInput): Promise<GovernedLaunchResult> {
    // C-W01-R (REV-C-001-06 residual, P0_UNIFIED_GOVERNED_PIPELINE): the
    // converged wake paths — the schedule fire (#runOccurrence), the
    // occurrence sweep (#tickSweep), the recovery re-evaluation
    // (#recoverWake) and the initiative bridge (#initiativeFire) — run
    // the SAME C-N01 governed admission as the native attention path:
    // the Attention Scheduler's admit() gate (suspended/stagnation ->
    // remit -> causality -> dedup/coalescence -> cooldown -> budget ->
    // frequency) BEFORE the ledger reserve and ANY model call. A gate
    // refusal is a structured refusal with ZERO model calls (C-N02); an
    // admission consumes the SAME per-watch accounting (recordAdmission).
    // Identities, watch, objective and the ORIGINAL reservations are
    // PRESERVED: the ledger.reserve -> processWake -> #runVerdict chain
    // below is UNCHANGED (NEVER a more-permissive path — REV-C-001-06:
    // the converged paths NO LONGER bypass the gate; the former
    // unconditional significantCondition: true is now EARNED by the
    // deterministic pre-filter, C-N02).
    const admitWatchId = input.watchId;
    try {
      // AU-4/TS-9: the watch is configured with the SAME remit discipline
      // as #ingressWatchWake — the remit LIMITS the existing authorization
      // (#watchRemit never creates new authorization), governed, never
      // downgraded. C-W01-R checkpoint-03 precision (REV-C-001-06):
      // CONVERGENCE NEVER OVERWRITES AUTHORITATIVE CONFIGURATION — a
      // reconfiguration would zero the cooldown, replace the remit and
      // reset the bounds ceiling. The convergence registers ONLY an ABSENT
      // watch (the registration defaults); an EXISTING watch keeps its
      // authoritative config UNTOUCHED (the suspension lives in the runtime
      // state — configureWatch never touches it; the gate enforces the
      // EXISTING bounds authoritatively).
      if (!this.attention.getWatch(admitWatchId)) {
        // C-F02 (REV-C-001-07): the registration owner is the
        // AUTHENTICATED owner principal (the host-wired identity — the
        // service principal is NEVER the implicit owner when wired);
        // the persisted configuration carries the OBSERVATIONAL base and
        // the EXPLICIT owner-declared ACTION SCOPE SEPARATELY — the
        // union with the owner's full standing authorizations is
        // RETIRED (a missing action scope stays EMPTY => fail closed).
        const ownerPrincipal = this.#authenticatedOwnerPrincipal();
        this.attention.configureWatch({
          watchId: admitWatchId,
          ownerPrincipalId: ownerPrincipal,
          remit: this.#registrationScope(input.remit ?? ["scheduled"], admitWatchId).remit,
          actions: this.#registrationScope(input.remit ?? ["scheduled"], admitWatchId).actions,
          governed: true,
          bounds: { wakesPerDay: 50, cooldownMs: 0 },
        });
      }
    } catch (err) {
      this.#audit("presence.wake.admission_config_failed", { watchId: admitWatchId, error: String(err) });
      return {
        ok: false,
        stage: "gate",
        reason: "unified governed admission (C-W01-R): the attention watch could not be configured — refused (fail closed; TS-9 no downgrade): " + String(err instanceof Error ? err.message : err),
      };
    }
    let gate;
    try {
      gate = this.attention.admit({
        watchId: admitWatchId,
        kind: String(input.event.kind ?? ""),
        payload: (input.event as { payload?: Record<string, unknown> }).payload,
        dedupKey: String(input.event.dedupKey ?? ""),
        coalescenceKey: input.coalescenceKey,
        causedBy: [],
        oiGenerated: false,
      });
    } catch (err) {
      this.#audit("presence.wake.admission_failed", { watchId: admitWatchId, error: String(err) });
      return {
        ok: false,
        stage: "gate",
        reason: "unified governed admission (C-W01-R) failed closed: " + String(err instanceof Error ? err.message : err),
      };
    }
    if (!gate.admitted) {
      if (gate.outcome === "coalesced") {
        // EI-12 idempotence: the SAME wake identity was already admitted —
        // the ORIGINAL verdict/wake stands; ZERO model calls, ZERO new
        // action. The caller's bookend keeps the ORIGINAL wake identity
        // (the ledger reservation of the first fire is authoritative).
        this.#audit("presence.wake.admission_coalesced", { watchId: admitWatchId, wakeId: gate.wakeId ?? null, reason: gate.reason ?? null });
        return {
          ok: true,
          stage: "coalesced",
          reason: String(gate.reason ?? "the identical wake identity was already admitted (EI-12 idempotence — no new action)"),
          ...(gate.wakeId ? { wakeId: gate.wakeId } : {}),
        };
      }
      // A gate refusal is a structured refusal with ZERO model calls
      // (C-N02: the deterministic pre-filter IS the significance check).
      this.#audit("presence.wake.admission_refused", { watchId: admitWatchId, outcome: gate.outcome ?? null, reason: gate.reason ?? null });
      return {
        ok: false,
        stage: "gate",
        reason: "unified governed admission (C-N01/C-W01-R): " + String(gate.outcome ?? "refused") + ": " + String(gate.reason ?? ""),
      };
    }
    // C-W01-R: the ledger is the AUTHORITATIVE identity store — an
    // EXISTING reservation for the SAME event identity (a replayed fire /
    // an EI-8 recovery re-evaluation of the SAME wake) NEVER re-consumes
    // the shared admission budget. The pre-check is synchronous (the
    // single-writer event loop — no interleave before the reserve).
    const preexistingWake = this.ledger.list().some((r) => String(r.eventId) === String(input.event.eventId ?? "") && String(r.watchId) === String(input.watchId));
    let wake: WakeRecord;
    try {
      wake = this.ledger.reserve({
        eventId: input.event.eventId,
        watchId: input.watchId,
        coalescenceKey: input.coalescenceKey,
      });
    } catch (err) {
      this.#audit("presence.wake.reserve_failed", { eventId: input.event.eventId, watchId: input.watchId, error: String(err) });
      return {
        ok: false,
        stage: "reserve",
        reason: "the wake could not be reserved durably — refused (fail closed): " + String(err instanceof Error ? err.message : err),
      };
    }
    const wakeId = wake.wakeId;
    // C-W01-R: the admission accounting is RECORDED — but ONLY for a
    // NEWLY reserved wake: the ledger is the AUTHORITATIVE identity
    // store, so an idempotent reserve hit (a replayed fire) and an EI-8
    // recovery re-evaluation of the SAME reservation NEVER re-consume
    // the shared budget, and the attention-side dedup registration stays
    // with emit()'s commit (the converged paths keep the ledger stage
    // probe as their repeat authority — the c-w08 replay mechanism is
    // PRESERVED). The counters are ONE implementation (recordAdmission):
    // the converged fire consumes the shared per-watch
    // budget/cooldown/frequency accounting. SYNCHRONOUS — no interleave
    // between the admit probe and the ledger reserve (single-writer
    // event loop). Best-effort visibility: the wake STANDS (the ledger
    // reservation is the authoritative identity); a counter failure
    // NEVER fabricates a refusal.
    if (!preexistingWake) {
      try {
        this.attention.recordAdmission({ watchId: admitWatchId, wakeId });
      } catch (err) {
        this.#log("C-W01-R admission accounting failed (the wake stands; the EI-8 recovery sweep owns the retry): " + String(err));
      }
    }
    const controlPlaneWake: ControlPlaneWake = {
      wakeId,
      eventId: input.event.eventId,
      watchId: input.watchId,
      event: input.event,
      watch: {
        id: input.watchId,
        // C-F02-R (REV-C-001-08): SEMANTIC SEPARATION — the
        // OBSERVATIONAL remit determines event relevance and NEVER
        // confers authority; the ACTION scope is the ONLY ceiling source
        // (the AU-5 intersection). A missing action scope contributes
        // NOTHING (EMPTY => REFUSE_ACT, fail closed).
        remit:
          this.#persistedWatchRemit(input.watchId) ??
          this.#registrationScope(input.remit ?? ["scheduled"], input.watchId).remit,
        actions:
          this.#persistedWatchActions(input.watchId) ??
          this.#registrationScope(input.remit ?? ["scheduled"], input.watchId).actions,
        // AU-4: the watch carries the AUTHENTICATED OWNER's persisted
        // standing authorizations as the SOURCE of the AU-5
        // intersection — resolved PER-PRINCIPAL (strict isolation), never
        // the service-principal string (it can never intersect the
        // granted tool names), never event-conferring. Absent/empty =>
        // the Control Plane derives an EMPTY ceiling => REFUSE_ACT (fail
        // closed).
        standingAuthorizations: this.#ownerAuthorizations(
          this.#watchOwnerPrincipal(input.watchId) ?? this.#authenticatedOwnerPrincipal(),
        ),
        governed: true,
      },
      governed: true,
      motivation: input.motivation,
      significantCondition: true,
      interventionHints: [],
    };
    let outcome: ControlPlaneWakeOutcome;
    try {
      outcome = await this.controlPlane.processWake(controlPlaneWake);
    } catch (err) {
      this.#audit("presence.wake.pipeline_failed", { wakeId, error: String(err) });
      return {
        ok: false,
        stage: "pipeline",
        reason: "the governed wake pipeline failed closed: " + String(err instanceof Error ? err.message : err),
        wakeId,
      };
    }
    return this.#runVerdict(outcome, {
      wakeId,
      sessionId: input.ctx.sessionId,
      message: input.ctx.message,
      objectiveId: input.ctx.objectiveId,
      effort: input.ctx.effort,
      watchId: input.ctx.watchId ?? input.watchId,
      reserveLaunchFirst: input.ctx.reserveLaunchFirst === true,
    });
  }

  /** The EI-7 verdict resolution: an AUTHORIZED ACT launches through the
   *  B-003 seam; an authorized IGNORE/RESCHEDULE closes the consumption;
   *  an unauthorized verdict is NEVER committed (it stays at
   *  evaluation_result — the EI-8 recovery re-evaluates within budget);
   *  no decision is a structured refusal. */
  async #runVerdict(outcome: ControlPlaneWakeOutcome, ctx: GovernedLaunchContext): Promise<GovernedLaunchResult> {
    const decision = outcome.decision;
    if (decision && decision.authorized === true && decision.kind === "ACT") {
      return this.#launchAuthorizedAct(decision, outcome.evaluation, ctx);
    }
    if (decision && decision.authorized === true && (decision.kind === "IGNORE" || decision.kind === "RESCHEDULE")) {
      // C-W06 criterion 2 (DURABLE ORDERING): for RESCHEDULE the future
      // condition is persisted BEFORE consumptionCompleted is recorded —
      // there is NO window where the completion is durable but the
      // condition is not. A condition persistence failure NEVER records
      // the completion: the wake stays at decision_committed and the EI-8
      // recovery sweep (restore_reschedule) retries the SAME identity.
      if (decision.kind === "RESCHEDULE") {
        const evaluation = outcome.evaluation;
        const rescheduleTo = evaluation && typeof evaluation.rescheduleTo === "number" ? evaluation.rescheduleTo : undefined;
        if (rescheduleTo === undefined || !Number.isFinite(rescheduleTo)) {
          // Defensive degenerate branch (the Control Plane hard-fails a
          // RESCHEDULE without a FUTURE target — reschedule_not_future):
          // the condition can NEVER be restored — record the outcome
          // WITHOUT claiming completion (operator-visible; never a silent
          // "completed" claim).
          this.#audit("presence.verdict.reschedule_lost", {
            wakeId: ctx.wakeId,
            detail: "RESCHEDULE without a finite target — the condition is recorded as lost (operator-visible); completion NOT claimed",
          });
          try {
            this.ledger.recordOutcome(ctx.wakeId, {
              observed: "rescheduled",
              consumptionCompleted: false,
              detail: "C-W06: RESCHEDULE without a finite target — the condition is recorded as lost (operator-visible); completion NOT claimed",
            });
          } catch (err) {
            this.#audit("presence.verdict.outcome_failed", { wakeId: ctx.wakeId, error: String(err) });
          }
          return {
            ok: true,
            stage: "verdict",
            wakeId: ctx.wakeId,
            text: "presence verdict: RESCHEDULE — the condition is recorded as lost (operator-visible)",
          };
        }
        const scheduleId = "resched:" + ctx.wakeId;
        if (!this.temporal.getJob(scheduleId)) {
          try {
            this.temporal.registerJob({ scheduleId, cadence: { type: "once", at: rescheduleTo }, governed: true });
          } catch (err) {
            // The condition is NOT durable => the completion is NOT
            // recorded (C-W06 criterion 2 ordering; fail closed).
            this.#audit("presence.verdict.reschedule_condition_failed", { wakeId: ctx.wakeId, scheduleId, error: String(err) });
            return {
              ok: false,
              stage: "reschedule-condition",
              reason: "the reschedule condition could not be persisted — completion NOT recorded (fail closed; the wake stays decision_committed and the EI-8 recovery retries the SAME identity): " + String(err instanceof Error ? err.message : err),
              wakeId: ctx.wakeId,
            };
          }
        }
      }
      // The wake resolves through the EI-8 recovery table; the fresh path
      // closes the consumption directly (decision_committed ->
      // outcome_recorded, the non-ACT resolution shortcut).
      try {
        this.ledger.recordOutcome(ctx.wakeId, {
          observed: decision.kind === "IGNORE" ? "ignored" : "rescheduled",
          consumptionCompleted: true,
          detail: decision.gateReason,
        });
      } catch (err) {
        this.#audit("presence.verdict.outcome_failed", { wakeId: ctx.wakeId, error: String(err) });
      }
      this.#audit("presence.verdict", { wakeId: ctx.wakeId, kind: decision.kind, authorized: true });
      return {
        ok: true,
        stage: "verdict",
        wakeId: ctx.wakeId,
        text: "presence verdict: " + decision.kind + " — " + String(decision.gateReason ?? ""),
      };
    }
    if (decision && decision.authorized !== true) {
      // EI-7: an UNAUTHORIZED verdict is NEVER committed; the wake stays at
      // evaluation_result and the recovery re-evaluates within budget.
      this.#audit("presence.verdict.refused", { wakeId: ctx.wakeId, stage: outcome.stage ?? "gate", reason: outcome.reason ?? "" });
      return {
        ok: false,
        stage: outcome.stage ?? "gate",
        reason: String(outcome.reason ?? "the Control Decision Gate refused the wake (fail closed)"),
        wakeId: ctx.wakeId,
      };
    }
    // No decision at all: a pipeline failure (evaluation hard failure,
    // bounds refusal, opt-in refusal...) — structured, never silent.
    return {
      ok: false,
      stage: outcome.stage ?? "pipeline",
      reason: String(outcome.reason ?? "no decision produced (fail closed)"),
      wakeId: ctx.wakeId,
    };
  }

  /**
   * B3-1/B3-5/B3-6: launch an AUTHORIZED ACT as a NEW mission through the
   * ONLY legal governed path: routeAct (PO-11 re-check + B3-4 revalidation
   * + EI-8(b) journal probe) -> the REAL kernel construction -> the wake
   * ledger b003_execution -> ChatRuntime.chat() WITH the per-invocation
   * durable hook -> outcome_recorded + the objective contribution BY VALUE.
   * A chat() failure leaves the wake at launch_reserved: the recovery
   * sweep adopts an opened mission (EI-8(b)) or raises the uncertain
   * launch intervention (EI-8(c)) — it NEVER substitutes a mission.
   */
  async #launchAuthorizedAct(
    decision: AuthorizedDecision,
    evaluation: EvaluationResult | undefined,
    ctx: GovernedLaunchContext,
  ): Promise<GovernedLaunchResult> {
    const wakeId = ctx.wakeId;
    const proposalSource = evaluation && typeof evaluation === "object" ? evaluation.proposedMission : undefined;
    // The ACT proposal (frozen shape, contract f4f660e) travels INTO
    // routeAct — the dispatch-boundary PO-11 re-check consumes
    // proposedEffects (the AUTHORITATIVE binding; different arguments do
    // NOT prove a mutation is new).
    const proposal: { task: string; objectiveId?: string; effort?: string; proposedEffects?: readonly string[] } = {
      task: String(proposalSource?.task ?? ctx.message),
      ...(proposalSource?.objectiveId !== undefined || ctx.objectiveId !== undefined
        ? { objectiveId: String(proposalSource?.objectiveId ?? ctx.objectiveId) }
        : {}),
      ...(proposalSource?.effort !== undefined || ctx.effort !== undefined ? { effort: String(proposalSource?.effort ?? ctx.effort) } : {}),
      ...(proposalSource?.proposedEffects !== undefined ? { proposedEffects: proposalSource.proposedEffects } : {}),
    };
    // C-F01-R (REV-C-001-08): EVERY governed launch carries a
    // VERIFIABLE ENVELOPE. The persistent objective is the ADDITIONAL
    // accounting scope the per-inference envelope reserves against (the
    // objective aggregate): an UNBOUND launch (no objective) OR a
    // deployment WITHOUT the envelope config is REFUSED BEFORE any
    // provider request (fail closed — ZERO chat/inference requests).
    // The objective is NOT the prerequisite of the AUTHORITY (the
    // ceiling derives from the watch/owner axis — AU-4/AU-5); it is
    // the accounting scope: a mission without a verifiable envelope is
    // REFUSED (REV-C-001-08).
    if (proposal.objectiveId === undefined) {
      this.#audit("presence.launch.refused_envelope", { wakeId, reason: "no_objective", detail: "the launch is UNBOUND (no persistent objective): no verifiable envelope exists for this mission" });
      return {
        ok: false,
        stage: "envelope",
        reason: "C-F01-R: the launch is UNBOUND (no persistent objective) — a mission WITHOUT a verifiable envelope is REFUSED (the objective is the accounting scope the per-inference envelope reserves against; fail closed; ZERO provider requests)",
        wakeId,
      };
    }
    if (this.#opts.missionEnvelope === undefined) {
      this.#audit("presence.launch.refused_envelope", { wakeId, objectiveId: proposal.objectiveId, reason: "no_envelope_config", detail: "the deployment carries NO mission envelope config" });
      return {
        ok: false,
        stage: "envelope",
        reason: "C-F01-R: the deployment carries NO mission envelope — a mission WITHOUT a verifiable envelope is REFUSED (fail closed; ZERO provider requests)",
        wakeId,
      };
    }
    // C-F01-R2 (REV-C-001-09): an envelope that EXISTS but carries NO
    // effective limit (empty object, or every dimension invalid / stripped
    // by the sanitizers) is NOT a verifiable bounded envelope: REFUSE
    // (fail closed; ZERO provider requests). The bounded envelope must
    // declare AT LEAST ONE effective dimension.
    {
      const env = this.#opts.missionEnvelope as { inferences?: unknown; tokensReserved?: unknown } | undefined;
      const validInferences = typeof env?.inferences === "number" && Number.isInteger(env.inferences) && env.inferences >= 0;
      const validTokens = typeof env?.tokensReserved === "number" && Number.isInteger(env.tokensReserved) && env.tokensReserved >= 0;
      if (env !== undefined && !validInferences && !validTokens) {
        this.#audit("presence.launch.refused_envelope", { wakeId, objectiveId: proposal.objectiveId, reason: "invalid_envelope", detail: "the mission envelope carries NO effective limit (empty or all-invalid dimensions)" });
        return {
          ok: false,
          stage: "envelope",
          reason: "C-F01-R2: the mission envelope is EMPTY/INVALID (no effective inferences or tokensReserved limit) — a mission WITHOUT a verifiable BOUNDED envelope is REFUSED (fail closed; ZERO provider requests)",
          wakeId,
        };
      }
    }
    // FCL-02 (REV-C-001-10): the ownership check runs BEFORE ANY
    // objective mutation — the aggregate accounting below NEVER touches a
    // FOREIGN objective: a cross-owner proposal is REFUSED with ZERO
    // accounting / contribution / claim side effects on the foreign unit.
    // C-F02-R2 (REV-C-001-10 arbitration — OPTION B, definitive): the
    // objective's LOGICAL owner drives the launch authorization. The
    // TECHNICAL identity (this.principalId — the B-003 mission stamp /
    // the C-W05 bookend owner-principal filter input) is EXECUTION-ONLY
    // and can NEVER carry implicit shared authority. The logical
    // binding is the PERSISTED logicalOwnerPrincipalId (host-set at
    // creation — NEVER model-proposal text, NEVER auto-migrated from
    // the current caller), falling back to ownerPrincipalId for legacy
    // records. The FIRING logical owner is the watch's persisted owner,
    // else the authenticated owner. A SERVICE-TITLED objective WITHOUT
    // a verifiable logical binding is REFUSED (fail closed — the hybrid
    // service-owner exception is FORBIDDEN); a binding that does NOT
    // EQUAL the firing logical owner (cross-owner / unknown) is
    // REFUSED BEFORE any work/effect (zero chat invocations).
    if (proposal.objectiveId !== undefined) {
      const firingLogicalOwner = (ctx.watchId !== undefined ? this.#watchOwnerPrincipal(ctx.watchId) : undefined) ?? this.#authenticatedOwnerPrincipal();
      let objOwner: string | undefined;
      let objLogicalOwner: string | undefined;
      try {
        const obj = this.objectives.getObjective(proposal.objectiveId);
        objOwner = obj && typeof obj.ownerPrincipalId === "string" && obj.ownerPrincipalId.trim().length > 0 ? obj.ownerPrincipalId.trim() : undefined;
        objLogicalOwner = obj && typeof obj.logicalOwnerPrincipalId === "string" && obj.logicalOwnerPrincipalId.trim().length > 0 ? obj.logicalOwnerPrincipalId.trim() : undefined;
      } catch {
        objOwner = undefined;
        objLogicalOwner = undefined;
      }
      const effectiveOwner = objLogicalOwner ?? objOwner;
      const serviceTitled = effectiveOwner !== undefined && effectiveOwner === this.principalId;
      if (effectiveOwner === undefined || serviceTitled || effectiveOwner !== firingLogicalOwner) {
        const refusalCode = effectiveOwner === undefined ? "UNREADABLE_OR_ABSENT" : serviceTitled ? "SERVICE_TITLED_NO_LOGICAL_BINDING" : "CROSS_OWNER_OR_UNKNOWN";
        this.#audit("presence.launch.refused_objective_owner", { wakeId, objectiveId: proposal.objectiveId, logicalOwnerFiring: firingLogicalOwner, objectiveOwner: objOwner ?? null, objectiveLogicalOwner: objLogicalOwner ?? null, refusalCode });
        return {
          ok: false,
          stage: "objective_owner",
          reason: "C-F02-R2: objective " + String(proposal.objectiveId) + " REFUSED (" + refusalCode + ") — the launch REQUIRES the objective's AUTHORITATIVE logical-owner binding to EQUAL the firing watch's logical owner (" + String(firingLogicalOwner) + "; objective owner: " + String(objOwner ?? "UNREADABLE/ABSENT") + ", logical binding: " + String(objLogicalOwner ?? "ABSENT") + "); the technical service identity is EXECUTION-ONLY and is NEVER an implicit shared authority (fail closed; REV-C-001-10)",
          wakeId,
        };
      }
    }
    // C-W05 criterion 4 (REV-C-001-05): AGGREGATE ACCOUNTING BEFORE
    // ADMISSION (PO-5/PO-9 MANDATORY + monotonic). The mission is accounted
    // against the objective BEFORE the launch is admitted (routeAct ->
    // kernel -> chat). A failure here FAILS the launch (fail closed); the
    // monotonic accounting NEVER re-credits, so an accounted-but-refused
    // mission over-counts against the cap — the conservative direction.
    const accountingObjectiveId = proposal.objectiveId;
    if (accountingObjectiveId !== undefined) {
      try {
        this.objectives.consumeAggregate(accountingObjectiveId, { missionsAuthorized: 1 });
      } catch (err) {
        this.#audit("presence.aggregate.failed", { wakeId, objectiveId: accountingObjectiveId, error: String(err) });
        return {
          ok: false,
          stage: "aggregate",
          reason: "aggregate accounting failed before admission — the launch is REFUSED (fail closed; PO-5/PO-9; REV-C-001-05): " + String(err instanceof Error ? err.message : err),
          wakeId,
        };
      }
    }
    // C-F05 (REV-C-001-07): a BLOCKED objective (or an indeterminate
    // predecessor / unverified handoff) authorizes NO dependent mutating
    // work — the EXISTING PO-10 predicate (dependentWorkAllowed) gates
    // the launch BEFORE the serialization claim. The durable block
    // survives restarts (objectives.json); an UNREADABLE objective state
    // fails closed (no launch).
    if (proposal.objectiveId !== undefined) {
      let dependentAllowed = false;
      try {
        dependentAllowed = this.objectives.dependentWorkAllowed(proposal.objectiveId);
      } catch {
        dependentAllowed = false;
      }
      if (!dependentAllowed) {
        this.#audit("presence.launch.refused_objective_blocked", { wakeId, objectiveId: proposal.objectiveId });
        return {
          ok: false,
          stage: "objective_blocked",
          reason: "C-F05: dependent work is NOT allowed on objective " + String(proposal.objectiveId) + " — the objective is blocked, or an indeterminate predecessor / unverified handoff exists (PO-7/PO-10; fail closed)",
          wakeId,
        };
      }
    }
    // C-F03 (REV-C-001-07): ONE ACTIVE MUTATING MISSION PER OBJECTIVE —
    // DURABLE OWNERSHIP + refusal of the subsequent launches under
    // uncertainty. An EMPTY contribution registry NEVER proves the
    // absence of prior/concurrent work: the durable claim is the
    // authority. C-F03-R (REV-C-001-08): the release decision is DERIVED
    // from the AUTHORITATIVE journal evidence (#missionFold) + the
    // reservation state — NEVER from the exception type: release is
    // allowed ONLY when the journal CERTIFIES absence (no mission ever
    // opened) or the mission is TERMINALLY RESOLVED (CLOSED +
    // terminalReason + contribution recorded/resolved). An OPEN/
    // unresolved mission, an UNREADABLE journal (UNKNOWN_NOT_ABSENT) or
    // envelope exhaustion AFTER activity KEEPS the claim (fail closed;
    // the EI-8 sweep owns the wake).
    let serializationClaimed = false;
    if (proposal.objectiveId !== undefined) {
      try {
        const claim = this.objectives.claimMutatingMission(proposal.objectiveId, wakeId);
        if (!claim.claimed) {
          this.#audit("presence.launch.refused_serialization", { wakeId, objectiveId: proposal.objectiveId, holder: claim.holder });
          return {
            ok: false,
            stage: "serialization",
            reason: "C-F03 (REV-C-001-07): one active mutating mission per objective — wake " + claim.holder + " durably owns this objective; the subsequent launch is REFUSED under uncertainty (an empty contribution registry NEVER proves the absence of prior/concurrent work)",
            wakeId,
          };
        }
        serializationClaimed = true;
      } catch (err) {
        this.#audit("presence.serialization.claim_failed", { wakeId, objectiveId: proposal.objectiveId, error: String(err) });
        return {
          ok: false,
          stage: "serialization",
          reason: "the durable mutating-mission claim could not be persisted — the launch is REFUSED (fail closed; C-F03): " + String(err instanceof Error ? err.message : err),
          wakeId,
        };
      }
    }
    // B3-4: the binding the decision was authorized under — DERIVED (never
    // caller-forged) and REVALIDATED at launch time through the routing
    // revalidate seam.
    let binding: ReturnType<typeof derivePresenceAuthorityBinding> | undefined;
    try {
      // C-W02-R(b)/(c) (REV-C-001-06): the launch-time binding
      // re-derives from the AUTHENTICATED OWNER's persisted configuration
      // — the SERVICE principal is NEVER the operational identity when an
      // authenticated owner is wired (the watch's persisted owner, else
      // the host-wired ownerPrincipalId, else the documented
      // fail-closed placeholder); the SOURCE authorizations resolve
      // PER-PRINCIPAL (strict isolation — an unknown principal => [] =>
      // EMPTY ceiling => REFUSE_ACT); the remit is the watch's
      // PERSISTED remit (the owner-registered configuration — the
      // derivation NEVER re-expands it: each revalidation can only
      // RESTRICT). Absent/empty authorizations derive an EMPTY ceiling
      // => routeAct REFUSES (fail closed; an empty ceiling authorizes
      // nothing).
      const ownerPrincipal =
        (ctx.watchId !== undefined ? this.#watchOwnerPrincipal(ctx.watchId) : undefined) ??
        this.#authenticatedOwnerPrincipal();
      // C-F02-R: the derivation reads ONLY the watch's explicit ACTION
      // scope (the observation remit NEVER confers authority); a missing
      // action scope contributes NOTHING (EMPTY ceiling => REFUSE_ACT).
      const persistedActions = ctx.watchId !== undefined ? this.#persistedWatchActions(ctx.watchId) : undefined;
      const watchActions = persistedActions ?? this.#registrationScope(["scheduled", "initiative"], ctx.watchId).actions;
      binding = derivePresenceAuthorityBinding(
        this.#derivationInput({
          ...(ctx.watchId !== undefined ? { watchId: ctx.watchId } : {}),
          sourceAuthorizations: this.#ownerAuthorizations(ownerPrincipal),
          watchRemit: watchActions,
        }),
      );
      this.#audit("presence.binding.derived", {
        wakeId,
        ...(ctx.watchId !== undefined ? { watchId: ctx.watchId } : {}),
        ownerPrincipalId: ownerPrincipal,
        persistedActions: persistedActions !== undefined,
        ceiling: binding.ceiling,
      });
    } catch (err) {
      this.#audit("presence.binding.derive_failed", { wakeId, error: String(err) });
      binding = undefined;
    }
    // EI-8(b) journal probe + the reservation (routeAct THROWS a
    // structured RoutingRefusalError on every refusal — fail closed).
    let reservation: MissionLaunchReservation;
    try {
      reservation = this.routing.routeAct(decision, {
        proposal,
        // C-F03-R: the SAME deterministic mission identity as the
        // control-plane wiring (#mintMissionId — the claim-release probe
        // re-derives it from the journal evidence).
        missionIdFor: (wakeId: string, objectiveId?: string) => this.#mintMissionId(wakeId, objectiveId),
        ...(binding ? { binding } : {}),
        journalProbe: (missionId: string) => {
          // C-W06 criterion 1: the AUTHORITATIVE fold read. An UNREADABLE
          // journal is UNKNOWN_NOT_ABSENT — the probe THROWS so routing
          // REFUSES the launch through its journal-probe fail-closed catch
          // ("never launch on an unreadable journal"). An unreadable
          // journal NEVER reads as "absent" (that would allow a duplicate
          // mission for work that may already exist).
          const fold = this.#missionFold(missionId);
          if (fold.kind === "unknown") {
            throw new PresenceGatewayError(
              "journal_unreadable",
              "ei-8b",
              "C-W06: the journal for mission " + missionId + " is UNREADABLE — UNKNOWN_NOT_ABSENT; the EI-8(b) probe fails closed (routing refuses the launch; an unreadable journal never means 'absent')",
            );
          }
          return fold.kind === "known";
        },
      });
    } catch (err) {
      // C-F03-R (REV-C-001-08): the release decision is DERIVED from the
      // AUTHORITATIVE journal evidence (#missionFold) + the reservation
      // state — NEVER from the exception type. routeAct threw => no
      // reservation was returned: probe the journal for the deterministic
      // id this launch WOULD have opened (#mintMissionId).
      if (serializationClaimed && proposal.objectiveId !== undefined) {
        this.#releaseClaimIfAllowed(proposal.objectiveId, wakeId, this.#mintMissionId(wakeId, proposal.objectiveId), "routeAct refused/failed (no reservation returned)");
      }
      if (err instanceof RoutingRefusalError) {
        this.#audit("presence.route.refused", { wakeId, code: err.code, stage: err.stage, reason: err.message });
        return { ok: false, stage: "route", code: err.code, reason: err.message, wakeId };
      }
      this.#audit("presence.route.failed", { wakeId, error: String(err) });
      return { ok: false, stage: "route", reason: "routeAct failed closed: " + String(err instanceof Error ? err.message : err), wakeId };
    }
    // Recovery path only: commit the launch reservation BEFORE the kernel
    // (a fresh launch already carries it — decide() commits decision +
    // launch together, EI-7).
    if (ctx.reserveLaunchFirst === true) {
      try {
        this.ledger.reserveLaunch(wakeId, reservation);
      } catch (err) {
        // C-F03-R: the release decision is DERIVED from the AUTHORITATIVE
        // journal evidence (#missionFold) — NEVER from the exception
        // type: the reservation's mission identity is probed (certified
        // absence => release; unknown/OPEN => the claim is HELD).
        if (serializationClaimed && proposal.objectiveId !== undefined) {
          this.#releaseClaimIfAllowed(proposal.objectiveId, wakeId, reservation.missionId, "reserveLaunch failed (reservation never reached the ledger)");
        }
        this.#audit("presence.reserve_launch.failed", { wakeId, missionId: reservation.missionId, error: String(err) });
        return {
          ok: false,
          stage: "ledger",
          reason: "the launch reservation could not be committed — refused (fail closed): " + String(err instanceof Error ? err.message : err),
          missionId: reservation.missionId,
          wakeId,
        };
      }
    }
    // B3-5: the REAL kernel construction (fail-closed on every
    // precondition: authority, objective BY VALUE, absolute deadline).
    // C-W07: the launch principal is the BINDING's runtime identity
    // (snapshot.identity.principalId) — the AUTHORITATIVE runtime identity.
    // Absent (derivation failed / no binding) => the bounded presence
    // principal (this.principalId): the unchanged fail-closed default.
    // F-BC06 (Tranche F): the AMBIENT wake settlement (governedWakeSettlement)
    // carries the HOST-CONFIGURED authority axis (the firing logical owner)
    // as ctx.principalId — the mission is stamped with the axis that
    // AUTHORIZED it (the supervision subject; the SAME mission identity is
    // preserved end-to-end). ABSENT => the EXISTING discipline stands
    // VERBATIM (bit-identical for every existing path: the schedule fire,
    // the initiative bridge and the recovery sweep never set it).
    const ctxPrincipalId =
      typeof ctx.principalId === "string" && ctx.principalId.trim().length > 0
        ? ctx.principalId.trim()
        : "";
    const launchPrincipalId =
      ctxPrincipalId.length > 0
        ? ctxPrincipalId
        : binding && typeof binding.principalId === "string" && binding.principalId.trim().length > 0
          ? binding.principalId.trim()
          : this.principalId;
    let built: ConstructedMission;
    try {
      built = this.constructKernelForReservation(reservation, { sessionId: ctx.sessionId, principalId: launchPrincipalId, authorityCeiling: binding?.ceiling, binding });
    } catch (err) {
      const code = err instanceof PresenceGatewayError ? err.code : "kernel_construction_failed";
      // C-F03-R: the release decision is DERIVED from the AUTHORITATIVE
      // journal evidence (#missionFold) — NEVER from the exception type:
      // a PARTIAL journal write (known/OPEN) or an UNREADABLE journal
      // (unknown) KEEPS the claim; only a certified absence releases it.
      if (serializationClaimed && proposal.objectiveId !== undefined) {
        this.#releaseClaimIfAllowed(proposal.objectiveId, wakeId, reservation.missionId, "kernel construction refused");
      }
      this.#audit("presence.kernel.refused", { wakeId, missionId: reservation.missionId, code, error: String(err) });
      return {
        ok: false,
        stage: "kernel",
        code,
        reason: String(err instanceof Error ? err.message : err),
        missionId: reservation.missionId,
        wakeId,
      };
    }
    // EI-7: b003_execution — the ONLY governed execution — is recorded
    // BEFORE the chat seam. A refusal here aborts the launch (the wake
    // stays launch_reserved for the recovery sweep).
    try {
      this.ledger.markExecution(wakeId);
    } catch (err) {
      this.#audit("presence.mark_execution.failed", { wakeId, missionId: reservation.missionId, error: String(err) });
      return {
        ok: false,
        stage: "ledger",
        reason: "markExecution failed — the governed launch is REFUSED (fail closed): " + String(err instanceof Error ? err.message : err),
        missionId: reservation.missionId,
        wakeId,
      };
    }
    // B3-1/B3-6: chat() WITH the per-invocation durable hook — the ONLY
    // legal chat form in governed mode. chat() drives the mission lifecycle
    // (openMission/commitPreActivityBudget/checkpoint/close) through the
    // hook; the wiring NEVER pre-opens the mission (B3-1).
    // C-W04-R (REV-C-001-06 residual, PROVIDER_AND_MISSION_ACCOUNTING) as
    // REFINED by C-F01 (REV-C-001-07): EVERY REAL cognitive inference runs
    // ONLY behind a MANDATORY VERIFIED reservation tied to the REAL B-003
    // missionId (the routing-issued launch identity; the mission is opened
    // INSIDE chat, B3-1, so the journal does NOT know it yet — the durable
    // launch binding is the authoritative pre-open verification). The
    // accounting granularity is THE INFERENCE: the loop seam calls the SAME
    // runMissionInference machinery IMMEDIATELY BEFORE EACH provider call
    // (the chat-level aggregate wrapper is REPLACED — not duplicated; no
    // second accounting system). An exhausted envelope REFUSES the
    // inference BEFORE the provider HTTP call (the counter comes from the
    // REAL provider transport). An unbound launch (no objective) keeps the
    // direct chat form (no objective aggregate to account against).
    const taskMessage = "[governed mission " + reservation.missionId + "] " + proposal.task;
    const inferenceObjectiveId = reservation.objectiveId ?? proposal.objectiveId;
    let text = "";
    try {
      const chatOpts = {
        ...(proposal.effort !== undefined ? { effort: proposal.effort as ChatEffort } : {}),
        // C-W07: the chat invocation carries the SAME authoritative principal
        // as the kernel stamp (the binding's runtime identity).
        principalId: launchPrincipalId,
        durableHook: built.kernel,
        // C-F01: PER-INFERENCE reservation — the cognitive loop calls this
        // seam IMMEDIATELY BEFORE EACH REAL chatOnceStream (turn-granular,
        // verified, durable, monotonic; a failed inference NEVER re-credits).
        ...(inferenceObjectiveId !== undefined
          ? {
              inferenceReservation: (info: { turn: number; label: string; tokensCap?: number }, run: () => Promise<unknown>) => {
                // C-F01-R (REV-C-001-08): the REAL per-inference token
                // cap (the model's output reserve, carried BY THE LOOP)
                // is RESERVED in the envelope (tokensReserved) BEFORE
                // the provider HTTP (the SAME verified reservation).
                const capTokens = typeof info?.tokensCap === "number" && Number.isFinite(info.tokensCap) && info.tokensCap > 0 ? Math.floor(info.tokensCap) : 0;
                // D-RG01-R3 (missing_operational_token_bound: REFUSE): the
                // wake inference REQUIRES its AUTHORITATIVE, determinable
                // token bound: an ABSENT or INVALID tokensCap is REFUSED
                // BEFORE the provider (fail closed; ZERO provider requests).
                if (!capTokens) throw new Error("D-RG01-R3: the wake inference's authoritative token bound (info.tokensCap) is ABSENT or NOT determinable -- REFUSED BEFORE the provider (fail closed; ZERO provider requests)");
                // D-RG01-R3 (persisted_reservation_coverage: REQUIRED): the
                // per-inference token reservation is SKIPPED ONLY when the
                // envelope declares tokensReserved AND the mission carries a
                // VERIFIED PERSISTED aggregate token reservation (the launch
                // reservation with the token dimension) -- NEVER on the
                // configured envelope ALONE. Unverified => the tokens are
                // RESERVED BEFORE the inference (the SAME existing accounting
                // discipline is REUSED -- bounds.reserve + releaseSlots; the
                // slot recovery is NEVER a refund -- BI-10).
                const envTokens = typeof this.#opts.missionEnvelope?.tokensReserved === "number" && Number.isInteger(this.#opts.missionEnvelope?.tokensReserved) && (this.#opts.missionEnvelope?.tokensReserved as number) >= 0 ? (this.#opts.missionEnvelope?.tokensReserved as number) : 0;
                const aggregateCoveredVerified = envTokens > 0 && this.bounds.hasVerifiedAggregateTokenReservation(reservation.missionId);
                let tokenResv: { reservationId: string } | undefined;
                if (!aggregateCoveredVerified) {
                  tokenResv = this.bounds.reserve({ principalId: launchPrincipalId, missionId: reservation.missionId, upperBound: { tokensInput: capTokens } });
                }
                try {
                  return this.objectives.runMissionInference(inferenceObjectiveId, {
                    missionId: reservation.missionId,
                    launchBinding: reservation,
                    inferences: 1,
                    ...(capTokens > 0 ? { tokensReserved: capTokens } : {}),
                    execute: run,
                  });
                } finally {
                  if (tokenResv) { try { this.bounds.releaseSlots(tokenResv.reservationId); } catch { /* the slot recovery is NEVER a refund (BI-10) */ } }
                }
              },
            }
          : {}),
      };
      const r = await this.#opts.chat(ctx.sessionId, taskMessage, chatOpts);
      text = String((r as { text?: unknown })?.text ?? "");
    } catch (err) {
      // The mission may or may not have been opened. NO outcome is marked
      // here: the recovery sweep observes the journal — an opened mission
      // is adopted BY VALUE (EI-8(b)); an absent one is the uncertain
      // launch (EI-8(c): intervention, never a substitute).
      // C-F03: a REFUSED verified reservation means the mission NEVER
      // opened (ZERO provider requests) — release the claim (definitely
      // no work). A chat failure is UNCERTAIN (the mission may be open
      // and unresolved) — the claim STAYS (the EI-8 sweep owns it).
      // C-F03-R (REV-C-001-08): a REFUSED reservation is NOT evidence of
      // ZERO activity — the Day-4 shape proves it (the mission OPENED,
      // the first inference was authorized, the mutation REACHED the
      // transport, THEN the envelope refused): the release decision is
      // DERIVED from the AUTHORITATIVE journal evidence (#missionFold) +
      // the reservation state — NEVER from the exception type. An
      // OPEN/unresolved mission or an UNREADABLE journal KEEPS the claim.
      if (serializationClaimed && proposal.objectiveId !== undefined && err instanceof MissionReservationRefusalError) {
        this.#releaseClaimIfAllowed(proposal.objectiveId, wakeId, reservation.missionId, "mission inference reservation REFUSED (chat seam)");
      }
      this.#audit("presence.launch.chat_failed", { wakeId, missionId: reservation.missionId, error: String(err) });
      return {
        ok: false,
        // C-W04-R: a REFUSED verified reservation (exhausted envelope /
        // unverifiable missionId) is a reservation-stage refusal — the
        // provider received ZERO requests.
        stage: err instanceof MissionReservationRefusalError ? "reservation" : "chat",
        reason: (err instanceof MissionReservationRefusalError
          ? "the mission inference reservation was REFUSED (fail closed; C-W04-R): "
          : "the governed chat (with durable hook) failed: ") + String(err instanceof Error ? err.message : err),
        missionId: reservation.missionId,
        wakeId,
      };
    }
    // C-F06 (REV-C-001-07): the CONTROLLED CANCEL — a LATE-SETTLING
    // in-flight operation NEVER writes after STOPPED: the bookend is
    // SKIPPED (audited) and the wake stays UNFINISHED in the durable
    // ledger (the NEXT runtime's EI-8 recovery owns it — nothing is
    // lost; the OLD runtime NEVER writes after the ownership transfer).
    if (this.#shutdownState === "STOPPED") {
      this.#audit("presence.shutdown.bookend_skipped", { wakeId, missionId: reservation.missionId, detail: "C-F06: the gateway is STOPPED — the late-settling bookend write is SKIPPED (controlled cancel; the wake stays UNFINISHED in the durable ledger)" });
      return {
        ok: false,
        stage: "shutdown",
        reason: "C-F06: the gateway is STOPPED — the late-settling launch does NOT write (controlled cancel; the unresolved wake stays UNFINISHED in the durable ledger — the NEXT runtime's recovery owns it)",
        missionId: reservation.missionId,
        wakeId,
      };
    }
    // C-W05 (REV-C-001-05) EI-7 bookend — EVIDENCE-BASED progression: the
    // contribution outcome is derived from the AUTHORITATIVE B-003 journal
    // view (BY VALUE): only a mission the journal CLOSED may be recorded
    // "succeeded" (NO succeeded without evidence); an unclosed/unknown
    // mission is recorded "indeterminate" (PO-10 blocks dependent work).
    // A contribution WRITE ERROR FAILS the launch (fail closed), and the
    // ledger's success bookend is recorded only AFTER the contribution
    // landed. verifiedEffects stay EMPTY: the wiring has NO verifier
    // surface (the host supplies verifiers/verifyRefProvider in production
    // — C-001 production_cutover is BLOCKED), so the PO-11 registry grows
    // only with verified effects (conservative replay protection).
    const objectiveId = reservation.objectiveId ?? proposal.objectiveId;
    const evidence = this.#missionEvidence(reservation.missionId);
    // C-W05-R (REV-C-001-06): CLOSED is NOT automatically "succeeded" —
    // the outcome is DERIVED from the authoritative evidence (the
    // TERMINATION REASON + the relevant EFFECT STATE, BY VALUE): a
    // demonstrable completion => "succeeded"; a failure/deadline closure
    // => "failed"; anything else (including ABSENT evidence) =>
    // "indeterminate" (NO success without evidence; PO-10 blocks
    // dependent work on indeterminate — a failed outcome does NOT).
    const contributionOutcome = deriveContributionOutcome(evidence);
    if (objectiveId) {
      try {
        this.objectives.recordContribution(objectiveId, {
          missionId: reservation.missionId,
          role: "primary",
          outcome: contributionOutcome,
          verifiedEffects: [],
          handoffRefs: [],
        });
      } catch (err) {
        // C-W05 criterion 3: the contribution write FAILED — the launch
        // FAILS (fail closed; REV-C-001-05). The wake stays at
        // b003_execution for the EI-8 recovery sweep.
        this.#audit("presence.contribution.failed", { wakeId, objectiveId, missionId: reservation.missionId, error: String(err) });
        return {
          ok: false,
          stage: "contribution",
          reason: "the objective contribution could not be recorded — the launch is REFUSED (fail closed; REV-C-001-05: contribution write errors fail the launch): " + String(err instanceof Error ? err.message : err),
          missionId: reservation.missionId,
          wakeId,
        };
      }
    }
    // C-F03-R2 (REV-C-001-09): the ledger outcome is persisted FIRST
    // (outcome durability PRECEDES ANY ownership transfer), then the claim
    // release goes through the UNIFIED #releaseClaimIfAllowed /
    // #claimReleaseAllowed rule — the SAME rule as the refusal paths and
    // the recovery sweep (NO parallel paths with different conditions).
    // An INDETERMINATE / inconsistent / journal-unreadable / write-failed
    // resolution KEEPS the claim (the design note: "Scrittura dell'outcome fallita =>
    // Vietato"; "il bookend non rilascia il claim prima di persistere
    // l'outcome").
    let bookendOutcomePersisted = false;
    try {
      // The ledger bookend follows the SAME evidence: an objective-bound
      // launch without terminal journal evidence is "indeterminate" (the
      // contribution already blocked dependent work — PO-10); an
      // unbound launch (no objective, no contribution) keeps the chat
      // verdict "succeeded".
      this.ledger.recordOutcome(wakeId, {
        // C-W05-R: the ledger bookend carries the DERIVED outcome BY
        // VALUE (an unbound launch — no objective, no contribution —
        // keeps the chat verdict "succeeded").
        observed: objectiveId !== undefined ? contributionOutcome : "succeeded",
        consumptionCompleted: true,
        detail: "C-W05-R: the outcome follows the authoritative journal evidence (BY VALUE — termination reason + effect state derived)",
      });
      bookendOutcomePersisted = true;
    } catch (err) {
      this.#audit("presence.outcome.failed", { wakeId, missionId: reservation.missionId, error: String(err) });
    }
    // C-F03-R2: release ONLY after the outcome is persisted, via the
    // UNIFIED rule (#claimReleaseAllowed: indeterminate / inconsistent /
    // journal-unreadable => the claim is HELD).
    if (serializationClaimed && objectiveId !== undefined && bookendOutcomePersisted) {
      this.#releaseClaimIfAllowed(objectiveId, wakeId, reservation.missionId, "bookend (the resolution is recorded+persisted)");
    }
    this.#audit("presence.launch.succeeded", { wakeId, missionId: reservation.missionId, objectiveId: objectiveId ?? null });
    this.#broadcast("presence.launch", { wakeId, missionId: reservation.missionId, objectiveId: objectiveId ?? null });
    return { ok: true, stage: "launched", missionId: reservation.missionId, wakeId, text };
  }

  // ==========================================================================
  // F-001 Tranche F — F-BC06 (ADDITIVE seam): the AMBIENT wake settlement
  // ==========================================================================

  /** F-BC06 (Tranche F): the AMBIENT wake settlement — the device ambient
   *  seam (gateway.ts) feeds the SAME wake through the plane's verdict
   *  consumption + governed launch. The wake was reserved by the Control
   *  Plane's requestWake pipeline (reserve -> evaluation PROPOSAL ->
   *  authorized decision; an authorized ACT commits decision + launch
   *  reservation INSIDE decide(), EI-7). This seam drives the SAME wake
   *  (the SAME identity — NO substitute mission) through the EXISTING
   *  #runVerdict -> #launchAuthorizedAct chain: the committed decision is
   *  CONSUMED (not merely recorded), the launch is REVALIDATED at the
   *  boundary (B3-4 + the routeAct journal probe), the wake ledger crosses
   *  b003_execution -> outcome_recorded through the SINGLE B-003 execution
   *  chain, and the mission is stamped with the HOST-CONFIGURED authority
   *  axis (the firing logical owner) so the SAME mission is supervisable
   *  end-to-end (F-INT-W1). A reservation is NEVER presented as completed
   *  execution: a refusal leaves the wake where the pipeline left it (the
   *  EI-8 recovery owns it) and is reported EXPLICITLY. NO second cognitive
   *  cycle, NO new scheduler, NO resident loop (F-N02: request-driven
   *  ONLY); the seam delegates to the EXISTING primitives — REUSE, never
   *  fork. */
  async governedWakeSettlement(input: {
    wakeId: string;
    sessionId: string;
    message: string;
    watchId: string;
  }): Promise<GovernedLaunchResult> {
    if (this.#shutdownState !== "RUNNING") {
      this.#audit("presence.wake_settlement.refused", { entry: "governedWakeSettlement", state: this.#shutdownState, wakeId: typeof input?.wakeId === "string" ? input.wakeId : null });
      return { ok: false, stage: "shutdown", reason: this.#refuseShutdownAdmission("governedWakeSettlement"), wakeId: typeof input?.wakeId === "string" ? input.wakeId : undefined };
    }
    const wakeId = String(input?.wakeId ?? "");
    const watchId = String(input?.watchId ?? "");
    if (!wakeId) {
      this.#audit("presence.wake_settlement.refused", { reason: "no wake identity" });
      return { ok: false, stage: "input", reason: "governedWakeSettlement: NO wake identity — refused (fail closed)" };
    }
    if (!watchId) {
      this.#audit("presence.wake_settlement.refused", { wakeId, reason: "no watch identity" });
      return { ok: false, stage: "input", reason: "governedWakeSettlement: NO watch identity — refused (fail closed)", wakeId };
    }
    // 1. The wake record: the ledger is the AUTHORITATIVE identity store —
    //    the wake was reserved by the Control Plane pipeline BEFORE this
    //    call (EI-7). An UNKNOWN wake => a structured refusal (never a
    //    phantom launch).
    let rec: WakeRecord | undefined;
    try {
      rec = this.ledger.get(wakeId);
    } catch {
      rec = undefined;
    }
    if (!rec) {
      this.#audit("presence.wake_settlement.refused", { wakeId, reason: "unknown wake" });
      return { ok: false, stage: "ledger", reason: "governedWakeSettlement: wake " + wakeId + " is UNKNOWN to the ledger — refused (fail closed; the wake was never reserved)", wakeId };
    }
    // F-R07 (independent validation — wake-identity binding): the PRESENTED
    // watch MUST be the watch the wake was RESERVED for (rec.watchId). The
    // wakeId is derived from (eventId, watchId) (bindAmbientWakeRequestId),
    // so every wake carries its reserved watch. A SUBSTITUTION (settling a
    // wake reserved for watch U while presenting watch V) would (a) move the
    // mission's AUTHORITY AXIS — the firing logical owner is derived from the
    // PRESENTED watch below — and (b) BYPASS the reserved watch's suspension
    // state (the suspension gate reads the PRESENTED watch). REFUSED (fail
    // closed). This NEVER affects a legitimate flow: the ambient seam always
    // presents the resolved (= reserved) watch, and the EI-8 recovery sweep
    // re-arms rec.watchId directly through #launchAuthorizedAct (it never
    // presents a substitute watch to this method).
    if (rec.watchId !== watchId) {
      this.#audit("presence.wake_settlement.refused", { wakeId, watchId, reservedWatchId: rec.watchId, reason: "wake-watch substitution" });
      return { ok: false, stage: "watch", reason: "governedWakeSettlement: the watch " + watchId + " is NOT the watch " + wakeId + " was reserved for (" + rec.watchId + ") — launch refused (fail closed; the wake identity binding: NO watch substitution — the mission's authority axis is the RESERVED watch's)", wakeId };
    }
    // 2. The watch CURRENT STATE (the HOST-configured watch on the EXISTING
    //    watch surface): removed / never-governed / suspended => REFUSED
    //    (the SAME pump-time discipline: "watch removed / not governed /
    //    suspended at pump time"). The ambient event NEVER reconfigures
    //    the watch — the owner/config axis is the HOST's.
    let watch: { governed?: boolean } | undefined;
    try {
      watch = this.attention.getWatch(watchId) as { governed?: boolean } | undefined;
    } catch {
      watch = undefined;
    }
    if (!watch) {
      this.#audit("presence.wake_settlement.refused", { wakeId, watchId, reason: "watch removed" });
      return { ok: false, stage: "watch", reason: "governedWakeSettlement: the watch " + watchId + " is REMOVED — launch refused (fail closed; the watch axis is the HOST's configuration)", wakeId };
    }
    if (watch.governed !== true) {
      this.#audit("presence.wake_settlement.refused", { wakeId, watchId, reason: "watch not governed" });
      return { ok: false, stage: "watch", reason: "governedWakeSettlement: the watch " + watchId + " is NOT governed — launch refused (fail closed; TS-7: no downgrade)", wakeId };
    }
    if (this.#watchSuspended(watchId)) {
      this.#audit("presence.wake_settlement.refused", { wakeId, watchId, reason: "watch suspended" });
      return { ok: false, stage: "watch", reason: "governedWakeSettlement: the watch " + watchId + " is SUSPENDED (operator-gated) — launch refused (fail closed; the recovery sweep re-arms the SAME identity after the resume)", wakeId };
    }
    // 3. The committed decision (EI-7: the verdict consumption reads the
    //    DURABLE record — an ACT_PROPOSAL without an authorized decision
    //    NEVER launches). No decision => a structured refusal.
    const decision = rec.decision;
    if (!decision || decision.authorized !== true) {
      this.#audit("presence.wake_settlement.refused", { wakeId, reason: "no authorized decision" });
      return { ok: false, stage: "decision", reason: "governedWakeSettlement: wake " + wakeId + " carries NO authorized decision — refused (fail closed; EI-7: an ACT_PROPOSAL without an authorized decision NEVER launches)", wakeId };
    }
    // 4. The firing logical owner (C-W07: the mission's principal IS the
    //    HOST-CONFIGURED authority axis — the watch's persisted owner, the
    //    authenticated-owner fallback; NEVER caller text): the SAME axis
    //    the objective ownership check derives. The mission is stamped
    //    with it so the SAME mission is supervisable end-to-end.
    const firingLogicalOwner = this.#watchOwnerPrincipal(watchId) ?? this.#authenticatedOwnerPrincipal();
    // 5. The verdict consumption + governed launch — the EXISTING chain
    //    (#runVerdict -> #launchAuthorizedAct: routeAct revalidation +
    //    journal probe -> kernel construction -> markExecution
    //    (b003_execution) -> chat WITH the durable hook -> contribution +
    //    recordOutcome (outcome_recorded)). The wake identity travels BY
    //    VALUE (the SAME mission identity — NO substitute).
    const ctx: GovernedLaunchContext = {
      wakeId,
      sessionId: String(input.sessionId ?? ""),
      message: String(input.message ?? ""),
      watchId,
      principalId: firingLogicalOwner,
    };
    const outcome: ControlPlaneWakeOutcome = {
      ok: decision.authorized === true,
      stage: "consumed",
      reason: String(decision.gateReason ?? ""),
      ...(rec.proposal ? { evaluation: rec.proposal } : {}),
      decision,
      ...(rec.launch ? { launch: rec.launch } : {}),
    };
    this.#audit("presence.wake_settlement.consumed", { wakeId, watchId, kind: decision.kind, authorized: decision.authorized === true });
    return this.#runVerdict(outcome, ctx);
  }

  // ==========================================================================
  // Recovery + periodic tick (EI-8, TS-8)
  // ==========================================================================

  /**
   * The periodic governed tick (the gateway drives it — the components
   * own NO internal timers, no divergent wall-clock loops):
   *  1. TS-8 recoverPending — reserved occurrences are redelivered with
   *     the SAME identity (the crash window between the durable record and
   *     the event insertion).
   *  2. temporal.tick — governed jobs registered on the presence surface.
   *  3. The occurrence sweep — delivered governed occurrences run through
   *     the wake pipeline.
   *  4. The EI-8 wake recovery sweep over the FROZEN recovery table.
   * Every step is idempotent; a failure in one step never blocks the
   * others (errors are collected, never silent).
   */
  /** C-W06 criterion 4: the tick/recovery SERIALIZATION gate — concurrent
   *  tickOnce()/startupRecovery() calls QUEUE (never interleave), so no two
   *  sweeps can double-process the same occurrence/wake. The queue never
   *  rejects: a failed tick does not poison the next one. */
  async tickOnce(): Promise<TickSummary> {
    // C-F06 (REV-C-001-07): a tick is an ADMISSION — while
    // STOPPING/STOPPED it is REFUSED (structured; audited). The ticks
    // QUEUED before the shutdown still run inside the drain.
    if (this.#shutdownState !== "RUNNING") {
      this.#audit("presence.admission.refused", { entry: "tickOnce", state: this.#shutdownState });
      return {
        pending: { redelivered: 0, expired: 0, cancelled: 0, invalidated: 0 },
        tick: { fired: 0, coalesced: 0, skipped: 0 },
        occurrencesProcessed: 0,
        wakesRecovered: 0,
        deadlines: { interventions: 0 },
        errors: ["the gateway is " + this.#shutdownState + " — the tick admission is REFUSED (C-F06 quiescent shutdown; the unresolved work is durably persisted and the writer lock is released)"],
      };
    }
    // C-F06-R2: the pending-tick counter — a queued or running tick is
    // TRACKED governed work (the close() guard covers the SAME work set
    // the drain covers).
    this.#pendingTicks += 1;
    const run = this.#tickQueue.then(
      () => this.#tickSweep(),
      () => this.#tickSweep(),
    );
    this.#tickQueue = run.then(
      () => { this.#pendingTicks -= 1; return undefined; },
      () => { this.#pendingTicks -= 1; return undefined; },
    );
    return run;
  }

  /** The serialized sweep body (the former tickOnce body — C-W06
   *  criterion 4: every tickOnce caller runs INSIDE this gate). */
  async #tickSweep(): Promise<TickSummary> {
    const now = this.#now();
    const errors: string[] = [];
    const summary: TickSummary = {
      pending: { redelivered: 0, expired: 0, cancelled: 0, invalidated: 0 },
      tick: { fired: 0, coalesced: 0, skipped: 0 },
      occurrencesProcessed: 0,
      wakesRecovered: 0,
      deadlines: { interventions: 0 },
      errors,
    };
    // 1. TS-8: the crash-window recovery (reserved occurrences).
    try {
      const r = this.temporal.recoverPending(now);
      summary.pending = { redelivered: r.redelivered.length, expired: r.expired, cancelled: r.cancelled, invalidated: r.invalidated };
      if (r.redelivered.length > 0) {
        this.#audit("presence.recovery.redelivered", { count: r.redelivered.length });
      }
    } catch (err) {
      errors.push("recoverPending: " + String(err instanceof Error ? err.message : err));
    }
    // 2. The governed temporal fires.
    try {
      const t = this.temporal.tick(now);
      summary.tick = { fired: t.firedOccurrences.length, coalesced: t.coalesced, skipped: t.skipped };
    } catch (err) {
      errors.push("tick: " + String(err instanceof Error ? err.message : err));
    }
    // 2b. C-W06-R (REV-C-001-06): the deadline sweep is wired to the
    // gateway's REAL lifecycle — the SAME tick that drives the fires and
    // the recovery (NOT an autonomous primitive). TS-3: DETECTION ONLY —
    // the interventions are operator-visible through the SAME
    // intervention surface (recorded + notified); deadlineSweep NEVER
    // closes a mission and NEVER resumes one.
    try {
      const d = this.temporal.deadlineSweep(now);
      summary.deadlines = { interventions: d.interventions.length };
      for (const intervention of d.interventions) {
        await this.#handleIntervention(intervention);
      }
    } catch (err) {
      errors.push("deadlineSweep: " + String(err instanceof Error ? err.message : err));
    }
    // 3. The occurrence sweep: delivered governed occurrences that are not
    // yet completed run through the wake pipeline (idempotent: the ledger
    // reserve + the processWake state probe dedup a repeat).
    try {
      for (const env of this.temporal.listOccurrences()) {
        const occurrence: ScheduledOccurrence | undefined =
          (env as { occurrence?: ScheduledOccurrence }).occurrence ?? (env as unknown as ScheduledOccurrence);
        if (!occurrence || occurrence.governed !== true) continue;
        if (occurrence.deliveryState !== "event_delivered") continue;
        if (!occurrence.eventId) continue;
        let event: PresenceEvent | null | undefined = null;
        try {
          event = this.eventLog.get(occurrence.eventId);
        } catch {
          event = null;
        }
        if (!event) {
          errors.push("occurrence sweep: the event is missing for " + occurrence.eventId + " (fail closed — the occurrence stays delivered for the next sweep)");
          continue;
        }
        // C-W01-R checkpoint-03 precision (REV-C-001-06): DEFINITIVE vs
        // TEMPORARY gate refusals — a SUSPENDED watch is a DEFINITIVE
        // refusal (operator-gated): the sweep must NEVER generate
        // perpetual recovery attempts. The occurrence is DEFERRED
        // (audited; it stays event_delivered — honest: neither consumed
        // nor completed); when the operator RESUMES the watch, the next
        // sweep runs the SAME identity. A temporary refusal (budget/
        // cooldown/frequency) keeps its retry semantics UNCHANGED.
        if (this.#watchSuspended("sched:" + occurrence.scheduleId)) {
          this.#audit("presence.occurrence.deferred_suspended", {
            occurrenceId: occurrence.occurrenceId,
            watchId: "sched:" + occurrence.scheduleId,
            detail: "the watch is suspended (operator-gated, DEFINITIVE refusal) — the occurrence is DEFERRED, NOT re-fired (no perpetual recovery attempts; the resume re-arms the next sweep)",
          });
          continue;
        }
        // C-W01: the RPC-created legacy jobs carry their OWN message/
        // session (the legacy SchedulerRuntime store stays the
        // configuration source; the resolver is additive — absent =>
        // the generic governed occurrence text).
        const jobSpec = this.#opts.legacyJobResolver ? this.#opts.legacyJobResolver(occurrence.scheduleId) : undefined;
        try {
          const verdict = await this.#deliverWake({
            event,
            watchId: "sched:" + occurrence.scheduleId,
            coalescenceKey: "sched:" + occurrence.scheduleId,
            motivation: "temporal occurrence " + occurrence.occurrenceId + " (job " + occurrence.scheduleId + ", scheduled " + new Date(occurrence.scheduledAt).toISOString() + ")",
            ctx: {
              wakeId: "",
              sessionId: jobSpec?.sessionId ? String(jobSpec.sessionId) : "main",
              message: jobSpec
                ? "[scheduled: " + String(jobSpec.label ?? occurrence.scheduleId) + "] " + String(jobSpec.message ?? "")
                : "[governed occurrence " + occurrence.occurrenceId + "] schedule " + occurrence.scheduleId + " fired",
              watchId: "sched:" + occurrence.scheduleId,
            },
          });
          summary.occurrencesProcessed += 1;
          // C-W06-R problem A (REV-C-001-06): the SAME completion
          // bookend (#completeOccurrence — the wake's existence proves
          // the reservation, NOT the durable resolution; an unresolved
          // wake leaves the occurrence RECOVERABLE: it stays
          // event_delivered and the next sweep retries the SAME
          // identity; the responsibility transfer is audited, never
          // fabricated as a conclusion).
          const bookend = this.#completeOccurrence(occurrence.occurrenceId, event.eventId, "sched:" + occurrence.scheduleId, verdict);
          if (bookend === "no_wake") {
            errors.push("occurrence " + occurrence.occurrenceId + " NOT completed — no durable wake record (verdict stage " + String(verdict.stage) + "); the occurrence stays delivered for the next sweep (TS-8/C-W06)");
          }
          this.#audit("presence.occurrence.processed", {
            occurrenceId: occurrence.occurrenceId,
            scheduleId: occurrence.scheduleId,
            ok: verdict.ok,
            stage: verdict.stage,
          });
        } catch (err) {
          errors.push("occurrence pipeline: " + String(err instanceof Error ? err.message : err));
        }
      }
    } catch (err) {
      errors.push("occurrence sweep: " + String(err instanceof Error ? err.message : err));
    }
    // 4. The EI-8 wake recovery sweep (the FROZEN recovery table).
    // C-W06 criterion 1: the observer reads the AUTHORITATIVE fold — an
    // UNREADABLE journal yields UNKNOWN_NOT_ABSENT and the observer
    // THROWS, so the affected wake is DEFERRED (an unreadable journal is
    // NEVER classified as "absent"). C-W06: classification runs PER WAKE
    // so one unreadable journal defers ONLY the wakes that consult it.
    // C-W06 criterion 4: the whole sweep runs inside the serialized tick
    // gate (tickOnce).
    try {
      const observer: WakeRecoveryObserver = {
        missionExists: (missionId: string): boolean => {
          const fold = this.#missionFold(missionId);
          if (fold.kind === "unknown") {
            throw new PresenceGatewayError(
              "journal_unreadable",
              "ei-8",
              "C-W06: the journal for mission " + missionId + " is UNREADABLE — UNKNOWN_NOT_ABSENT; the recovery classification is DEFERRED to the next sweep (an unreadable journal never means 'absent')",
            );
          }
          return fold.kind === "known";
        },
        missionState: (missionId: string): string => {
          const fold = this.#missionFold(missionId);
          if (fold.kind === "unknown") {
            throw new PresenceGatewayError(
              "journal_unreadable",
              "ei-8",
              "C-W06: the journal for mission " + missionId + " is UNREADABLE — UNKNOWN_NOT_ABSENT; the recovery classification is DEFERRED to the next sweep (an unreadable journal never means 'absent')",
            );
          }
          return fold.kind === "known" ? fold.status : "ABSENT";
        },
      };
      for (const rec of this.ledger.getUnfinished()) {
        let action: WakeRecoveryAction;
        try {
          action = this.ledger.classifyRecovery(rec.wakeId, observer);
        } catch (err) {
          errors.push("recovery classification " + rec.wakeId + " (" + rec.state + "): " + String(err instanceof Error ? err.message : err) + " — deferred to the next sweep (fail closed)");
          continue;
        }
        try {
          await this.#recoverWake(rec.wakeId, action);
          summary.wakesRecovered += 1;
        } catch (err) {
          errors.push("recoverWake " + rec.wakeId + " (" + action + "): " + String(err instanceof Error ? err.message : err));
        }
      }
    } catch (err) {
      errors.push("wake recovery sweep: " + String(err instanceof Error ? err.message : err));
    }
    return summary;
  }

  /** The startup recovery (the gateway calls it once at start, then the
   *  periodic tick keeps the recovery table drained). */
  async startupRecovery(): Promise<TickSummary> {
    this.#audit("presence.startup_recovery", { rootDir: this.rootDir, principalId: this.principalId });
    return this.tickOnce();
  }

  // ==========================================================================
  // D-001 Tranche (ADDITIVE seam — LEAD-owned; REV-D-001-03
  // additive_integration_seams: AUTHORIZED): the governed launch for an
  // ORDIS ADMISSION (SPEC-D001 §2.2 D-02b / §2.4 D-04a). Reuses the EXACT
  // governed primitives as #launchAuthorizedAct (routeAct ->
  // constructKernelForReservation -> chat() WITH the per-invocation
  // durable hook). NO second execution path (D-02c); NO second accounting
  // (the C-F01 per-inference reservation stays INSIDE the wired chat
  // seam — an unbound launch keeps the direct chat form, the frozen
  // discipline at the wake path).
  //
  // LEAD RULINGS recorded here (D-001 integration):
  //  - The wake ledger is WAKE-ONLY: an admission launch is NOT a wake —
  //    NO phantom wake record is created and ledger.markExecution is NOT
  //    called. The admission's LAUNCH_CLAIMED record (S-B, persisted
  //    BEFORE the launch) carries the SAME EI-7 "durable claim before
  //    start" role; the B-003 journal (opened by chat's durableHook)
  //    remains the AUTHORITATIVE execution record.
  //  - Objective-bound admissions are REFUSED at this seam (PO-11: an
  //    objective-bound mutation requires an authoritative proposedEffects
  //    binding, which the D-001 DelegationRequest does NOT carry — fail
  //    closed; the extension is a contract change requiring review).
  //  - C-F06 controlled cancel: S-B owns the shutdown discipline
  //    (beginShutdown blocks admissions; late writes after STOPPED are
  //    skipped) — this seam adds NO parallel shutdown state.
  // ==========================================================================

  /** D-001: the governed launch seam for an Ordis admission — the ONLY
   *  legal execution path for governed delegated work (D-02b). The
   *  admission fields arrive BY VALUE (CF-D01: the worker NEVER
   *  reconstructs them from a new model proposal). */
  /** D-FCL-05: the PUBLIC wrapper — the C-F06 admission guard + the
   *  in-flight tracking (the SAME pattern as governedSchedulerChat /
   *  governedScheduleRunNow) + the definite-refusal claim release.
   *  Admission and launch are allowed ONLY under ACTIVE + VERIFIABLE
   *  ownership (RUNNING); the tracked operation feeds the shutdown drain
   *  (no ownership handover while delegated work can still operate —
   *  D-N13 / C-F06). The pipeline itself lives in #runAdmissionLaunchRun
   *  (UNCHANGED except the D-FCL-01/D-FCL-05 composition anchors). */
  async runAdmissionLaunch(input: RunAdmissionLaunchInput): Promise<RunAdmissionLaunchResult> {
    if (this.#shutdownState !== "RUNNING") {
      this.#audit("presence.admission.refused", { entry: "runAdmissionLaunch", state: this.#shutdownState, admissionId: typeof input?.admissionId === "string" ? input.admissionId : null });
      return { ok: false, stage: "shutdown", code: "admission_refused", reason: this.#refuseShutdownAdmission("runAdmissionLaunch"), missionId: typeof input?.missionId === "string" ? input.missionId : "", uncertain: false };
    }
    const op = this.#runAdmissionLaunchTracked(input);
    this.#inFlightOps.add(op);
    return op.then(
      (v) => { this.#inFlightOps.delete(op); return v; },
      (e) => { this.#inFlightOps.delete(op); throw e; },
    );
  }

  /** D-FCL-01/C-F03-R mirror: the tracked intermediate — the DEFINITE
   *  refusal (uncertain !== true) means the work NEVER opened (zero
   *  provider requests on the pre-chat refusals): the claim release goes
   *  through the UNIFIED evidence-derived rule (#claimReleaseAllowed — an
   *  OPEN/unreadable mission or a missing/indeterminate contribution KEEPS
   *  the claim; a journal-CERTIFIED-ABSENT identity releases). UNCERTAIN
   *  launches NEVER release here (the EI-8 recovery owns them) and a
   *  STOPPED-state settlement NEVER writes (C-F06). The guard refusal in
   *  the public wrapper never reaches here (the claim stays HELD —
   *  conservative; no writes during shutdown). */
  async #runAdmissionLaunchTracked(input: RunAdmissionLaunchInput): Promise<RunAdmissionLaunchResult> {
    const res = await this.#runAdmissionLaunchRun(input);
    // D-RG05-R: the claim release uses ONLY an already-verified
    // authoritative correlation -- a PRE-AUTHORITY refusal (the seam
    // resolver block itself refused) NEVER releases the claim nor mutates
    // objective / accounting / contribution (an authority refusal must NOT
    // produce an indirect mutation through the cleanup path).
    if (!res.ok && res.uncertain !== true && this.#shutdownState !== "STOPPED"
      && !PRE_AUTHORITY_REFUSAL_CODES.has(String(res.code ?? ""))
      && typeof input?.objectiveId === "string" && input.objectiveId.trim().length > 0
      && typeof input?.reservationId === "string" && input.reservationId.trim().length > 0) {
      this.#releaseClaimIfAllowed(input.objectiveId.trim(), input.reservationId, typeof input?.missionId === "string" ? input.missionId : "", "definite launch refusal (" + String(res.code ?? res.stage ?? "refused") + ")");
    }
    return res;
  }

  /**
   * ALPHA-GOV-P1R-01 (P1-R05, SEAM, reversible): the delegated-WORKER
   * result capture at the AUTHORITATIVE point (the chat seam's OWN return
   * — never re-derived, never inferred from error text). Seam ABSENT =>
   * undefined (the baseline drop stands byte-identical). The captured
   * fields are the chat result's OWN (text; plus the runtime's ADDITIVE
   * fields when the wired seam carries them — read defensively, never
   * fabricated: an unreported stop reason stays empty).
   */
  #captureWorkerOutcome(r: unknown): WorkerLaunchOutcome | undefined {
    if (!this.#workerResultCapture) return undefined;
    const text = String((r as { text?: unknown })?.text ?? "");
    const stopReason = String((r as { stopReason?: unknown })?.stopReason ?? "");
    const toolStepsRaw = (r as { toolSteps?: unknown })?.toolSteps;
    const toolSteps = Array.isArray(toolStepsRaw) ? toolStepsRaw.length : 0;
    return {
      stopReason,
      toolSteps,
      textChars: text.length,
      textExcerpt: text.slice(0, 500),
    };
  }

  /** The former runAdmissionLaunch body (the input shape is extracted
   *  VERBATIM to RunAdmissionLaunchInput — D-FCL-05). */
  async #runAdmissionLaunchRun(input: RunAdmissionLaunchInput): Promise<RunAdmissionLaunchResult> {
    const missionId = input.missionId;
    // D-FCL-05: the seam is INESCAPABLE — the objective-bound accounting
    // verification is NO LONGER CONDITIONAL on the presence of objectiveId:
    // its ABSENCE is DIRECTLY REFUSED by the seam itself, independently of
    // any wrapper protection. No direct launch without the objective, the
    // authoritative admission identity and the authoritative reservation.
    const boundObjectiveId = typeof input.objectiveId === "string" ? input.objectiveId.trim() : "";
    if (!boundObjectiveId) {
      this.#audit("ordis.launch.refused_objective_required", { admissionId: typeof input.admissionId === "string" ? input.admissionId : null, missionId });
      return { ok: false, stage: "accounting", code: "objective_required_at_seam", reason: "D-FCL-05: a governed launch WITHOUT an objective is REFUSED directly at the seam (the accounting-binding + content-hash verification is unconditional; fail closed)", missionId, uncertain: false };
    }
    if (typeof missionId !== "string" || missionId.trim().length === 0 || typeof input.admissionId !== "string" || input.admissionId.trim().length === 0 || typeof input.sessionId !== "string" || input.sessionId.trim().length === 0 || typeof input.principalId !== "string" || input.principalId.trim().length === 0) {
      this.#audit("ordis.launch.refused_admission_identity", { missionId });
      return { ok: false, stage: "accounting", code: "admission_identity_required", reason: "D-FCL-05: the launch requires the authoritative admission identity (missionId + admissionId + worker session + host-derived principal) — REFUSED (fail closed)", missionId, uncertain: false };
    }
    if (typeof input.reservationId !== "string" || input.reservationId.trim().length === 0) {
      this.#audit("ordis.launch.refused_reservation_required", { admissionId: input.admissionId, missionId });
      return { ok: false, stage: "accounting", code: "reservation_required_at_seam", reason: "D-FCL-05: no direct launch without the AUTHORITATIVE reservation (the conserved mutative-claim identity) — REFUSED (fail closed)", missionId, uncertain: false };
    }
    const boundReservationId = input.reservationId;
    {
      // D-W01 (REV-D-001-04, authorized additive extension): an objective-bound
      // delegation requires the AUTHORITATIVE accounting binding (host-derived
      // at admission, carried BY VALUE via GovernedLaunchProof). The model's
      // proposedEffects remain NON-AUTHORITATIVE (they cannot prove the
      // novelty of a mutation). The envelope + reservation existence is verified
      // via the FROZEN validateAccountingBinding; the REAL envelope/objective
      // enforcement rides the C-001 runMissionInference seam at execution
      // (fail closed C-W04-R/BI-10 — an exhausted/unverifiable envelope REFUSES
      // BEFORE the provider HTTP, ZERO requests).
      const acctBinding = input.accountingBinding;
      // D-W01-R: the existence indicators are REAL verifications against
      // the AUTHORITATIVE C-001 store (the ObjectiveRuntime —
      // objectives.json), NOT string-presence proxies:
      //  - envelopeKnown: the bound objective EXISTS + is governed and the
      //    envelopeRef references it canonically ("objective:<objectiveId>");
      //  - reservationKnown: the objective's DURABLE mutative claim carries
      //    the binding's reservationId AND it equals the launch-proof
      //    reservationId (the SAME mutative claim identity — no second
      //    reservation). An unreadable/corrupt store THROWS => fail closed.
      // (boundObjectiveId is REQUIRED + hoisted at the seam head — D-FCL-05;
      //  the accounting verification below is now UNCONDITIONAL)
      let envelopeKnown = false;
      let reservationKnown = false;
      if (acctBinding !== undefined && boundObjectiveId.length > 0) {
        try {
          const obj = this.objectives.getObjective(boundObjectiveId);
          envelopeKnown = obj !== null && obj.governed === true && acctBinding.envelopeRef === "objective:" + boundObjectiveId;
          if (typeof acctBinding.reservationId === "string" && acctBinding.reservationId.length > 0 && acctBinding.reservationId === input.reservationId) {
            const claim = this.objectives.activeMissionClaim(boundObjectiveId);
            reservationKnown = claim !== null && claim.wakeId === acctBinding.reservationId;
          }
        } catch (err) {
          this.#audit("ordis.launch.refused_unfunded", { admissionId: input.admissionId, missionId, objectiveId: boundObjectiveId, reason: "the authoritative C-001 store could not be read: " + String(err instanceof Error ? err.message : err) });
          return { ok: false, stage: "accounting", code: "po11_effects_binding_required", reason: "PO-11/D-W01-R: the authoritative C-001 store is UNREADABLE — the objective-bound delegation is UNVERIFIABLE => UNFUNDED (conservative refusal; fail closed)", missionId, uncertain: false };
        }
      }
      const bindErr = validateAccountingBinding(acctBinding, { envelopeKnown, reservationKnown });
      if (bindErr) {
        this.#audit("ordis.launch.refused_unfunded", { admissionId: input.admissionId, missionId, objectiveId: input.objectiveId, reason: bindErr, envelopeKnown, reservationKnown });
        return { ok: false, stage: "accounting", code: "po11_effects_binding_required", reason: "PO-11/D-W01-R: " + bindErr + " — the objective-bound delegation is UNFUNDED (conservative refusal; the authoritative store verification failed: envelopeKnown=" + String(envelopeKnown) + " reservationKnown=" + String(reservationKnown) + ")", missionId, uncertain: false };
      }
      // D-W02-R(b): the contentHash identity witness is a REAL admission
      // verification, NOT an audit-only trace: the FROZEN
      // delegationContentHash is RECOMPUTED over the conserved fields (BY
      // VALUE) and MUST equal the carried witness — a missing witness or a
      // mismatch REFUSES BEFORE routeAct (zero provider requests).
      if (typeof input.contentHash !== "string" || input.contentHash.length === 0) {
        this.#audit("ordis.launch.refused_identity_witness", { admissionId: input.admissionId, missionId, reason: "the identity witness is MISSING" });
        return { ok: false, stage: "accounting", code: "identity_witness_missing", reason: "D-W02-R: the admission identity witness is MISSING — the objective-bound launch REFUSES (fail closed; no trust in the seam caller)", missionId, uncertain: false };
      }
      if (typeof input.idempotencyKey !== "string" || input.idempotencyKey.length === 0) {
        this.#audit("ordis.launch.refused_identity_witness", { admissionId: input.admissionId, missionId, reason: "the identity witness cannot be recomputed (idempotencyKey absent)" });
        return { ok: false, stage: "accounting", code: "identity_witness_unverifiable", reason: "D-W02-R: the identity witness cannot be recomputed (the conserved idempotencyKey is absent) — the launch REFUSES (fail closed)", missionId, uncertain: false };
      }
      const recomputedHash = delegationContentHash({
        principalId: input.principalId,
        idempotencyKey: input.idempotencyKey,
        task: input.task,
        ...(input.objectiveId !== undefined ? { objectiveId: input.objectiveId } : {}),
      });
      if (recomputedHash !== input.contentHash) {
        this.#audit("ordis.launch.refused_identity_witness", { admissionId: input.admissionId, missionId, reason: "the contentHash witness does not match the frozen recomputation" });
        return { ok: false, stage: "accounting", code: "identity_witness_mismatch", reason: "D-W02-R: the contentHash identity witness does NOT match the FROZEN delegationContentHash recomputed over the conserved fields — the launch REFUSES (fail closed)", missionId, uncertain: false };
      }
      this.#audit("ordis.launch.identity_witness", { admissionId: input.admissionId, missionId, contentHash: input.contentHash, verified: true });
    }
    // D-RG05: the AUTHORITATIVE admission verification AT THE SEAM -- a
    // recomputable hash does NOT prove, by itself, that a specific
    // authorized admission EXISTS: the host-wired resolver re-reads the
    // DURABLE record and EVERY divergence REFUSES (fail closed) BEFORE
    // the binding derivation, the funding and ANY accounting mutation.
    {
      const resolver = this.#opts.admissionResolver;
      if (!resolver) {
        this.#audit("ordis.launch.refused_admission_resolver", { admissionId: input.admissionId, missionId });
        return { ok: false, stage: "accounting", code: "admission_resolver_unavailable", reason: "D-RG05: the seam has NO host-side admission resolver -- the authoritative admission CANNOT be verified => the launch REFUSES (fail closed)", missionId, uncertain: false };
      }
      let admView: AuthoritativeAdmissionView | null = null;
      try { admView = resolver(missionId) ?? null; } catch (err) { admView = null; this.#audit("ordis.launch.refused_admission_resolver", { admissionId: input.admissionId, missionId, error: String(err) }); }
      if (!admView) {
        this.#audit("ordis.launch.refused_admission_record", { admissionId: input.admissionId, missionId });
        return { ok: false, stage: "accounting", code: "admission_record_missing", reason: "D-RG05: the DURABLE admission record for mission " + missionId + " is MISSING/unreadable -- a recomputable hash alone proves NOTHING => the launch REFUSES (fail closed)", missionId, uncertain: false };
      }
      if (admView.admissionId !== input.admissionId) {
        this.#audit("ordis.launch.refused_admission_divergence", { admissionId: input.admissionId, missionId, carried: admView.admissionId });
        return { ok: false, stage: "accounting", code: "admission_divergence", reason: "D-RG05: the carried admissionId DIVERGES from the durable record -- the launch REFUSES (fail closed)", missionId, uncertain: false };
      }
      if (admView.state !== "LAUNCH_CLAIMED" && admView.state !== "MISSION_OPENED") {
        this.#audit("ordis.launch.refused_admission_state", { admissionId: input.admissionId, missionId, state: admView.state });
        return { ok: false, stage: "accounting", code: "admission_not_active", reason: "D-RG05: the durable admission is in state '" + admView.state + "' -- NOT an active launch state (the mission is NOT verifiably authorized to launch; fail closed)", missionId, uncertain: false };
      }
      if (admView.principalId !== input.principalId) {
        this.#audit("ordis.launch.refused_admission_principal", { admissionId: input.admissionId, missionId, carried: input.principalId, durable: admView.principalId });
        return { ok: false, stage: "accounting", code: "admission_principal_divergence", reason: "D-RG05: the carried principalId DIVERGES from the durable admission principal -- the launch REFUSES (fail closed)", missionId, uncertain: false };
      }
      if (typeof input.deadlineAt === "number" && admView.deadlineAt !== input.deadlineAt) {
        this.#audit("ordis.launch.refused_admission_deadline", { admissionId: input.admissionId, missionId });
        return { ok: false, stage: "accounting", code: "admission_deadline_divergence", reason: "D-RG05: the carried deadline DIVERGES from the conserved durable deadline -- the launch REFUSES (the deadline is NEVER renewed; fail closed)", missionId, uncertain: false };
      }
      if (admView.reservationId !== boundReservationId) {
        this.#audit("ordis.launch.refused_admission_reservation", { admissionId: input.admissionId, missionId });
        return { ok: false, stage: "accounting", code: "admission_reservation_divergence", reason: "D-RG05: the conserved reservation DIVERGES from the durable admission's reserved budget -- the launch REFUSES (NO second reservation; fail closed)", missionId, uncertain: false };
      }
      if (Array.isArray(input.launchCeiling)) {
        for (const c of input.launchCeiling) {
          if (!admView.authorityCeiling.includes(c)) {
            this.#audit("ordis.launch.refused_admission_ceiling", { admissionId: input.admissionId, missionId, ceiling: c });
            return { ok: false, stage: "accounting", code: "admission_ceiling_divergence", reason: "D-RG05: the launch ceiling carries '" + c + "' which is NOT in the DURABLE conserved authority ceiling -- the launch REFUSES (authority may only SHRINK; fail closed)", missionId, uncertain: false };
          }
        }
      }
      // The owner correspondence: the objective's LOGICAL owner MUST be
      // the admission principal BEFORE any accounting mutation or claim
      // release (D-RG05). An unverifiable owner REFUSES (fail closed).
      let objOwner = "";
      try { const obj = this.objectives.getObjective(boundObjectiveId); objOwner = obj ? String((obj as { ownerPrincipalId?: string }).ownerPrincipalId ?? "") : ""; } catch { objOwner = ""; }
      if (!objOwner || objOwner !== admView.principalId) {
        this.#audit("ordis.launch.refused_admission_owner", { admissionId: input.admissionId, missionId, objectiveId: boundObjectiveId, objOwner: objOwner || null, admissionPrincipal: admView.principalId });
        return { ok: false, stage: "accounting", code: "admission_owner_mismatch", reason: "D-RG05: the objective's logical owner (" + (objOwner || "unverifiable") + ") does NOT match the admission principal -- the launch REFUSES BEFORE any accounting mutation or claim release (fail closed)", missionId, uncertain: false };
      }
      // D-RG05-R: the INTEGRAL identity -- the comparison proves the FULL
      // identity of the work being authorized (the original task, the
      // persisted content hash, the associated objective, the worker
      // session binding). ANY divergence REFUSES (fail closed) BEFORE any
      // accounting mutation.
      if (admView.originalTask !== input.task) {
        this.#audit("ordis.launch.refused_admission_task", { admissionId: input.admissionId, missionId });
        return { ok: false, stage: "accounting", code: "admission_task_divergence", reason: "D-RG05-R: the carried task DIVERGES from the durable admission's ORIGINAL task -- the launch REFUSES (the work identity is NOT integral; fail closed)", missionId, uncertain: false };
      }
      if (typeof input.contentHash === "string" && input.contentHash.length > 0 && admView.contentHash !== input.contentHash) {
        this.#audit("ordis.launch.refused_admission_content_hash", { admissionId: input.admissionId, missionId });
        return { ok: false, stage: "accounting", code: "admission_content_hash_divergence", reason: "D-RG05-R: the carried contentHash DIVERGES from the durable admission's PERSISTED content hash -- the launch REFUSES (fail closed)", missionId, uncertain: false };
      }
      if (admView.objectiveId !== boundObjectiveId) {
        this.#audit("ordis.launch.refused_admission_objective", { admissionId: input.admissionId, missionId, objectiveId: boundObjectiveId });
        return { ok: false, stage: "accounting", code: "admission_objective_divergence", reason: "D-RG05-R: the bound objective DIVERGES from the durable admission's associated objective -- the launch REFUSES (fail closed)", missionId, uncertain: false };
      }
      if (!admView.workerSessionId || admView.workerSessionId !== input.sessionId) {
        this.#audit("ordis.launch.refused_admission_session", { admissionId: input.admissionId, missionId, sessionId: input.sessionId, durableBinding: admView.workerSessionId || null });
        return { ok: false, stage: "accounting", code: "admission_session_divergence", reason: "D-RG05-R: the worker session DIVERGES from the durable admission's worker session binding (or the binding is unverifiable) -- the launch REFUSES (fail closed)", missionId, uncertain: false };
      }
      this.#audit("ordis.launch.admission_verified_at_seam", { admissionId: input.admissionId, missionId, state: admView.state, ownerMatched: true });
    }
    // B3-4/AU-5: the binding is DERIVED (never caller-forged) from the
    // SAME authority stack (the per-principal owner authorizations + the
    // live grants + the principal policy + the configured delegation
    // remit). An unauthenticated/unknown principal FAILS CLOSED (AU-6:
    // no implicit owner; the service principal is NEVER a substitute).
    let binding: PresenceAuthorityBinding;
    try {
      binding = derivePresenceAuthorityBinding({
        grants: this.grants,
        principalId: input.principalId,
        sourceAuthorizations: this.#ownerAuthorizations(input.principalId),
        principalPolicy: this.#opts.principalPolicy ?? [],
        watchRemit: input.remit,
      });
    } catch (err) {
      this.#audit("ordis.launch.binding_failed", { admissionId: input.admissionId, missionId, error: String(err) });
      return { ok: false, stage: "authority", code: "binding_derivation_failed", reason: "the authority binding could not be derived — launch REFUSED (fail closed; AU-6): " + String(err instanceof Error ? err.message : err), missionId, uncertain: false };
    }
    if (binding.ceiling.length === 0) {
      this.#audit("ordis.launch.refused_empty_ceiling", { admissionId: input.admissionId, missionId, principalId: input.principalId });
      return { ok: false, stage: "authority", code: "empty_ceiling", reason: "AU-5: the delegation remit x grants x policy intersection is EMPTY — an empty ceiling authorizes NOTHING (REFUSE fail closed)", missionId, uncertain: false };
    }
    // D-W02-R(a)/(c): the conserved ABSOLUTE deadline and the SHRUNK launch
    // ceiling are REQUIRED at this seam — NO fallback to a derived deadline
    // and NO fallback to the current derived ceiling (authority may only
    // SHRINK: A_launch = A_admission ∩ A_current). Both are verified BEFORE
    // routeAct (zero provider requests on refusal).
    if (typeof input.deadlineAt !== "number" || !Number.isFinite(input.deadlineAt) || input.deadlineAt <= this.#now()) {
      this.#audit("ordis.launch.refused_deadline", { admissionId: input.admissionId, missionId, deadlineAt: input.deadlineAt ?? null });
      return { ok: false, stage: "deadline", code: "deadline_required", reason: "D-W02-R: the conserved ABSOLUTE deadline is missing or expired at launch — REFUSE (NO fallback to a derived deadline; the deadline is NEVER renewed; R-5)", missionId, uncertain: false };
    }
    if (!Array.isArray(input.launchCeiling) || input.launchCeiling.length === 0) {
      this.#audit("ordis.launch.refused_ceiling", { admissionId: input.admissionId, missionId });
      return { ok: false, stage: "authority", code: "launch_ceiling_required", reason: "D-W02-R: the SHRUNK launch ceiling is REQUIRED — NO fallback to the current derived ceiling (authority may only SHRINK: A_launch = A_admission ∩ A_current)", missionId, uncertain: false };
    }
    // D-FCL-01: the launch is FUNDED through the EXISTING SHARED aggregate
    // bounds layer — the SAME durable PresenceInitiativeBounds primitive the
    // wake path reserves against (BI-4/BI-5/BI-9: atomic admission; DURABLE
    // BEFORE the provider call; per-period GLOBAL caps + per-principal scope
    // caps; monotonic — periods are NEVER re-credited and a pruned period
    // can NEVER be re-opened; a NON-DURABLE reservation is NEVER admitted,
    // C-W04). Individual operational objectives are PRESERVED, but they are
    // funded THROUGH the shared aggregate: creating a NEW objective (a new
    // idempotency key) can NEVER obtain NEW budget (D-N13). An exhausted /
    // unverifiable aggregate => UNFUNDED refusal (conservative; the wrapper
    // releases the claim through the unified evidence-derived rule).
    // D-RG01-R (SHARED_BUDGET_AND_MANDATORY_ENVELOPE): EVERY governed
    // launch carries a VERIFIABLE ENVELOPE -- the SAME check the WAKE path
    // performs (C-F01-R/C-F01-R2) is COMPOSED into the delegation launch:
    // an ABSENT envelope or one WITHOUT an effective dimension => the
    // launch is UNFUNDED and REFUSES BEFORE the shared-aggregate funding
    // (ZERO provider requests; the funding NEVER stands without the
    // envelope it accounts for).
    const launchEnvelope = this.#opts.missionEnvelope;
    if (launchEnvelope === undefined) {
      this.#audit("ordis.launch.refused_missing_envelope", { admissionId: input.admissionId, missionId, objectiveId: boundObjectiveId });
      return { ok: false, stage: "accounting", code: "mission_envelope_required", reason: "D-RG01-R: the deployment carries NO mission envelope -- the governed launch is UNFUNDED and REFUSES BEFORE the shared-aggregate funding (the WAKE path's envelope check is COMPOSED into the launch; fail closed; ZERO provider requests)", missionId, uncertain: false };
    }
    {
      const validInferences = typeof launchEnvelope.inferences === "number" && Number.isInteger(launchEnvelope.inferences) && launchEnvelope.inferences >= 0;
      const validTokens = typeof launchEnvelope.tokensReserved === "number" && Number.isInteger(launchEnvelope.tokensReserved) && launchEnvelope.tokensReserved >= 0;
      if (!validInferences && !validTokens) {
        this.#audit("ordis.launch.refused_invalid_envelope", { admissionId: input.admissionId, missionId, objectiveId: boundObjectiveId });
        return { ok: false, stage: "accounting", code: "mission_envelope_invalid", reason: "D-RG01-R: the mission envelope carries NO effective limit (empty or all-invalid dimensions) -- the governed launch is UNFUNDED and REFUSES BEFORE the shared-aggregate funding (fail closed; ZERO provider requests)", missionId, uncertain: false };
      }
    }
    // D-RG01-R: the SHARED aggregate accounts for the envelope's
    // INFERENCE/TOKEN dimensions (NOT only the mission count): the
    // envelope's numbers ride the reserved upperBound (sourced from the
    // CONFIGURED mission envelope -- the SAME envelope the per-mission
    // runMissionInference enforcement consults; the individual envelope is
    // PRESERVED -- the shared layer is ADDITIVE). The single
    // reserved-token dimension maps CONSERVATIVELY onto the tokensInput
    // aggregate dimension. The reservation stays DURABLE-OR-REFUSED
    // (C-W04: a non-durable reservation is NEVER admitted).
    const envInferences = typeof launchEnvelope.inferences === "number" && Number.isInteger(launchEnvelope.inferences) && launchEnvelope.inferences >= 0 ? launchEnvelope.inferences : 0;
    const envTokens = typeof launchEnvelope.tokensReserved === "number" && Number.isInteger(launchEnvelope.tokensReserved) && launchEnvelope.tokensReserved >= 0 ? launchEnvelope.tokensReserved : 0;
    let sharedAggregateReservationId = "";
    try {
      const fundResv = this.bounds.reserve({
        principalId: input.principalId,
        objectiveId: boundObjectiveId,
        missionId,
        upperBound: { missions: 1, ...(envInferences > 0 ? { inferences: envInferences } : {}), ...(envTokens > 0 ? { tokensInput: envTokens } : {}) },
      });
      sharedAggregateReservationId = fundResv.reservationId;
      this.#audit("ordis.launch.shared_aggregate_reserved", { admissionId: input.admissionId, missionId, objectiveId: boundObjectiveId, reservationId: fundResv.reservationId });
    } catch (err) {
      this.#audit("ordis.launch.refused_shared_aggregate", { admissionId: input.admissionId, missionId, objectiveId: boundObjectiveId, error: String(err instanceof Error ? err.message : err) });
      return { ok: false, stage: "accounting", code: "shared_aggregate_refused", reason: "D-FCL-01: the SHARED aggregate bounds reserve REFUSED the launch — the delegation is UNFUNDED (a new objective can NEVER obtain new budget; D-N13; the reservation is durable-or-refused, C-W04): " + String(err instanceof Error ? err.message : err), missionId, uncertain: false };
    }
    // The ADMISSION is the authorized decision (validated at the D-001
    // admission boundary: CF-D01 conserved fields + authority + budget +
    // bounds). routeAct re-runs the PO-11 dispatch boundary + the B3-4
    // revalidation + the EI-8(b) journal probe — the frozen gates.
    const decision: AuthorizedDecision = {
      schemaVersion: "authorized-decision-v1",
      wakeId: "ordis-" + input.admissionId,
      kind: "ACT",
      authorized: true,
      gateReason: "ordis-admission:" + input.admissionId + " — validated at the D-001 admission boundary (CF-D01 conserved)",
      checksPassed: { authority: true, budget: true, objectiveReplay: true, ceiling: true },
      decidedAt: Date.now(),
    };
    let reservation: MissionLaunchReservation;
    try {
      reservation = this.routing.routeAct(decision, {
        proposal: {
          task: input.task,
          // D-FCL-01: the objective reference for the correlation along the
          // routing path (routeAct carries it on the reservation + the
          // ledger record). The AUTHORITATIVE binding to NEW work is the
          // FROZEN contentHash identity witness recomputed + verified ABOVE
          // — NEVER the capability ceiling (which is NOT the canonical
          // identity of an effect) and NEVER a model string. The routing
          // PO-11 pre-check consults the C-001 registry (checkReplay)
          // against it (conservative replay protection; PO-10 blocks on an
          // indeterminate predecessor contribution).
          objectiveId: boundObjectiveId,
          proposedEffects: ["ordis-delegated-work:" + String(input.contentHash ?? "")],
        },
        binding,
        journalProbe: (probed: string) => {
          // C-W06 criterion 1 (the SAME discipline as the wake path): an
          // UNREADABLE journal is UNKNOWN_NOT_ABSENT — the probe THROWS so
          // routing REFUSES the launch ("never launch on an unreadable
          // journal"); an unreadable journal NEVER reads as "absent".
          const fold = this.#missionFold(probed);
          if (fold.kind === "unknown") {
            throw new PresenceGatewayError("journal_unreadable", "ei-8b", "C-W06: the journal for mission " + probed + " is UNREADABLE — UNKNOWN_NOT_ABSENT; the EI-8(b) probe fails closed");
          }
          return fold.kind === "known";
        },
        // CF-D01: the mission identity is the ADMISSION's stable missionId
        // (never minted from a wake identity — retransmissions and
        // re-admissions preserve the SAME mission identity).
        missionIdFor: () => missionId,
      });
    } catch (err) {
      if (err instanceof RoutingRefusalError) {
        this.#audit("ordis.route.refused", { admissionId: input.admissionId, missionId, code: err.code, stage: err.stage, reason: err.message });
        return { ok: false, stage: "route", code: err.code, reason: err.message, missionId, uncertain: false };
      }
      this.#audit("ordis.route.failed", { admissionId: input.admissionId, missionId, error: String(err) });
      return { ok: false, stage: "route", reason: "routeAct failed closed: " + String(err instanceof Error ? err.message : err), missionId, uncertain: false };
    }
    // B3-5: the REAL kernel construction (fail-closed on every
    // precondition). The launch principal = the binding's runtime identity
    // (the SAME discipline as the wake path, C-W07).
    const launchPrincipalId =
      typeof binding.principalId === "string" && binding.principalId.trim().length > 0
        ? binding.principalId.trim()
        : input.principalId;
    // D-W02b/D-W02-R(c): the effective launch ceiling is the SHRUNK
    // intersection (A_launch = A_admission ∩ A_current). input.launchCeiling
    // is the verified intersection carried BY VALUE from S-B (REQUIRED —
    // the gate above REFUSED its absence: NO fallback to the current
    // derived ceiling); re-intersect with the derived current ceiling as
    // DEFENSE IN DEPTH (the launch can NEVER exceed it — shrink only,
    // D-N02/D-01c). An EMPTY intersection authorizes NOTHING => REFUSE.
    const launchCeiling = input.launchCeiling as readonly string[];
    const effectiveCeiling = launchCeiling.filter((c) => binding.ceiling.includes(c));
    if (effectiveCeiling.length === 0) {
      this.#audit("ordis.launch.refused_empty_intersection", { admissionId: input.admissionId, missionId, launchCeiling });
      return { ok: false, stage: "authority", code: "empty_launch_ceiling", reason: "D-W02b: A_launch = A_admission ∩ A_current is EMPTY — nothing is authorized (REFUSE; shrink only)", missionId, uncertain: false };
    }
    let built: ConstructedMission;
    try {
      // D-W02-R(a): the persisted conserved deadlineAt rides through to the
      // REAL kernel construction (the mission's OWN absolute bound — R-5;
      // NO fallback to the derived default on this path — the gate above
      // required it).
      built = this.constructKernelForReservation(reservation, { sessionId: input.sessionId, principalId: launchPrincipalId, authorityCeiling: effectiveCeiling, binding, deadlineAt: input.deadlineAt });
    } catch (err) {
      const code = err instanceof PresenceGatewayError ? err.code : "kernel_construction_failed";
      this.#audit("ordis.kernel.refused", { admissionId: input.admissionId, missionId, code, error: String(err) });
      return { ok: false, stage: "kernel", code, reason: String(err instanceof Error ? err.message : err), missionId, uncertain: false };
    }
    // B3-1/B3-6: chat() WITH the per-invocation durable hook — the ONLY
    // legal chat form in governed mode. chat() drives the mission lifecycle
    // (openMission/checkpoint/close) through the hook; the wiring NEVER
    // pre-opens the mission. The `signal` flows through to ChatRuntime.chat
    // (chat.ts opts accept AbortSignal — cooperative cancellation, D-05a).
    const taskMessage = "[governed mission " + missionId + "] " + input.task;
    try {
      const chatOpts = {
        ...(input.effort !== undefined ? { effort: input.effort as ChatEffort } : {}),
        principalId: launchPrincipalId,
        // D-RG02: the governed launch PROPAGATES the governed context --
        // the memory acquisition is SCOPED to the launch principal (the
        // SAME D-FCL-02 semantics; NEVER the unscoped legacy branch).
        governedContext: true,
        // P16-B (ADDITIVE): the governed-memory scope of a SECURE governed
        // delegation rides into the worker chat turn (the delegated agent's
        // memory tool authority is CONVERSATION-SCOPED). ABSENT => the
        // turn carries NO delegated memory scope (byte-identical baseline).
        ...(input.governedMemoryScope ? { governedMemoryScope: input.governedMemoryScope } : {}),
        durableHook: built.kernel,
        ...(input.signal ? { signal: input.signal } : {}),
        // D-W01 (REV-D-001-04): an objective-bound governed launch runs EVERY
        // cognitive inference behind the C-001 VERIFIED mission-inference
        // reservation (the SAME runMissionInference machinery as the wake path
        // — turn-granular, durable, monotonic; an exhausted/unverifiable envelope
        // REFUSES BEFORE the provider HTTP, C-W04-R/BI-10). The model's
        // proposedEffects are NEVER the authoritative binding.
        ...(input.objectiveId !== undefined
          ? {
              inferenceReservation: (info: { turn: number; label: string; tokensCap?: number }, run: () => Promise<unknown>) => {
                const capTokens = typeof info?.tokensCap === "number" && Number.isFinite(info.tokensCap) && info.tokensCap > 0 ? Math.floor(info.tokensCap) : 0;
                // D-RG01-R3 (missing_operational_token_bound: REFUSE): the
                // delegated launch inference REQUIRES its AUTHORITATIVE,
                // determinable token bound: an ABSENT or INVALID tokensCap
                // is REFUSED BEFORE the provider (fail closed; ZERO provider
                // requests).
                if (!capTokens) throw new Error("D-RG01-R3: the delegated launch's authoritative token bound (info.tokensCap) is ABSENT or NOT determinable -- REFUSED BEFORE the provider (fail closed; ZERO provider requests)");
                // D-RG01-R3 (persisted_reservation_coverage: REQUIRED): the
                // per-inference token reservation is SKIPPED ONLY when the
                // envelope declares tokensReserved AND the mission carries a
                // VERIFIED PERSISTED aggregate token reservation (the launch
                // reservation with the token dimension) -- NEVER on the
                // configured envelope ALONE. Unverified => the tokens are
                // RESERVED BEFORE the inference (the SAME existing accounting
                // discipline is REUSED -- bounds.reserve + releaseSlots; the
                // slot recovery is NEVER a refund -- BI-10).
                const envTokens = typeof launchEnvelope?.tokensReserved === "number" && Number.isInteger(launchEnvelope.tokensReserved) && launchEnvelope.tokensReserved >= 0 ? launchEnvelope.tokensReserved : 0;
                const aggregateCoveredVerified = envTokens > 0 && this.bounds.hasVerifiedAggregateTokenReservation(missionId);
                let tokenResv: { reservationId: string } | undefined;
                if (!aggregateCoveredVerified) {
                  tokenResv = this.bounds.reserve({ principalId: input.principalId, missionId, upperBound: { tokensInput: capTokens } });
                }
                try {
                  return this.objectives.runMissionInference(input.objectiveId as string, {
                    missionId,
                    launchBinding: reservation,
                    inferences: 1,
                    ...(capTokens > 0 ? { tokensReserved: capTokens } : {}),
                    execute: run,
                  });
                } finally {
                  if (tokenResv) { try { this.bounds.releaseSlots(tokenResv.reservationId); } catch { /* the slot recovery is NEVER a refund (BI-10) */ } }
                }
              },
            }
          : {}),
      };
      // ALPHA-GOV-P1R-01 (P1-R05, SEAM, reversible): the G10 drop-point
      // fix — the WORKER's result is captured AT THE AUTHORITATIVE POINT
      // (the chat seam's OWN return — never re-derived, never inferred
      // from error text) + audited BEFORE any later step. Seam ABSENT =>
      // the baseline stands byte-identical (no capture, no audit, no carry).
      const workerChatResult = await this.#opts.chat(input.sessionId, taskMessage, chatOpts);
      const workerOutcome = this.#captureWorkerOutcome(workerChatResult);
      if (workerOutcome !== undefined) {
        this.#audit("ordis.launch.worker_result", { admissionId: input.admissionId, missionId, captured: true, stopReason: workerOutcome.stopReason, toolSteps: workerOutcome.toolSteps, textChars: workerOutcome.textChars, textExcerpt: workerOutcome.textExcerpt });
      }
      // D-FCL-01: the C-001 BOOKEND composed at the delegation seam — the
      // SAME evidence-based composition as the wake path (C-W05/C-W05-R/
      // C-F03-R2): the contribution outcome is DERIVED from the
      // AUTHORITATIVE B-003 journal evidence (BY VALUE; NO success without
      // evidence), the authoritative contribution is recorded (role
      // "primary"; verifiedEffects stay EMPTY — the wiring has NO verifier
      // surface), and the mutative claim is released ONLY through the
      // UNIFIED #claimReleaseAllowed rule (an indeterminate / inconsistent /
      // journal-unreadable / write-failed resolution KEEPS the claim).
      // C-F06 mirror: a LATE-SETTLING operation under STOPPED NEVER writes
      // — the bookend is SKIPPED (audited) and the admission stays
      // UNFINISHED for the NEXT runtime's recovery.
      if (this.#shutdownState === "STOPPED") {
        this.#audit("ordis.shutdown.bookend_skipped", { admissionId: input.admissionId, missionId, detail: "C-F06: the gateway is STOPPED — the late-settling delegation bookend does NOT write (controlled cancel; the NEXT runtime's recovery owns the unfinished admission)" });
        return { ok: false, stage: "shutdown", code: "bookend_skipped_on_stop", reason: "C-F06: the gateway is STOPPED — the late-settling delegation bookend does NOT write (the admission stays UNFINISHED in the durable records; the NEXT runtime's recovery owns it)", missionId, uncertain: false, ...(workerOutcome !== undefined ? { workerOutcome } : {}) };
      }
      const bookendOutcome = deriveContributionOutcome(this.#missionEvidence(missionId));
      try {
        this.objectives.recordContribution(boundObjectiveId, {
          missionId,
          role: "primary",
          outcome: bookendOutcome,
          verifiedEffects: [],
          handoffRefs: [],
        });
      } catch (err) {
        // C-W05 criterion 3 mirror (wake path): the contribution write
        // FAILED — the launch FAILS (fail closed). The claim STAYS (the
        // unified rule holds it: no persisted contribution => no release).
        this.#audit("ordis.contribution.failed", { admissionId: input.admissionId, missionId, objectiveId: boundObjectiveId, error: String(err instanceof Error ? err.message : err) });
        return { ok: false, stage: "contribution", code: "contribution_write_failed", reason: "the objective contribution could not be recorded — the launch is REFUSED (fail closed; a contribution write error fails the launch): " + String(err instanceof Error ? err.message : err), missionId, uncertain: false, ...(workerOutcome !== undefined ? { workerOutcome } : {}) };
      }
      // The resolution IS persisted (the contribution record is durable) —
      // release the mutative claim ONLY through the UNIFIED rule (the rule
      // re-derives the decision from the authoritative evidence: an
      // indeterminate/inconsistent/unreadable resolution KEEPS the claim).
      this.#releaseClaimIfAllowed(boundObjectiveId, boundReservationId, missionId, "delegation bookend (the resolution is recorded+persisted)");
      // The shared-aggregate slot occupancy is recovered (BI-10: termination
      // asserted — the budget is NEVER refunded; best-effort + audited).
      if (sharedAggregateReservationId) {
        try { this.bounds.releaseSlots(sharedAggregateReservationId); } catch { /* best-effort; the slot recovery is not a refund */ }
      }
      this.#audit("ordis.launch.completed", { admissionId: input.admissionId, missionId, sessionId: input.sessionId, objectiveId: boundObjectiveId, outcome: bookendOutcome });
      return { ok: true, missionId, uncertain: false, ...(workerOutcome !== undefined ? { workerOutcome } : {}) };
    } catch (err) {
      // The mission may or may not have been opened: an UNCERTAIN launch
      // (EI-8(c) — S-B drives the recovery: adopt BY VALUE or raise the
      // intervention; NEVER re-fired). A MissionReservationRefusalError
      // is a reservation-stage refusal (ZERO provider requests — DEFINITE;
      // C-W04-R). An abort is mapped like any chat failure (the mission
      // may be open and unresolved — the outcome is NEVER fabricated).
      const definite = err instanceof MissionReservationRefusalError;
      this.#audit("ordis.launch.chat_failed", { admissionId: input.admissionId, missionId, uncertain: !definite, error: String(err) });
      return {
        ok: false,
        stage: definite ? "reservation" : "chat",
        reason: (definite ? "the mission inference reservation was REFUSED (fail closed; C-W04-R): " : "the governed chat (with durable hook) failed: ") + String(err instanceof Error ? err.message : err),
        missionId,
        uncertain: !definite,
      };
    }
  }

  /** D-001 (additive, read-only): the authoritative journal fold probe —
   *  the SAME #missionFold tri-state (UNKNOWN_NOT_ABSENT, C-W06) for the
   *  Ordis integration adapters (observeJournal / supervision journal). */
  missionFoldProbe(missionId: string): MissionFoldProbe {
    return this.#missionFold(missionId);
  }

  /** D-001 (additive, read-only): the authoritative journal evidence view —
   *  the SAME #missionEvidence mapping for the Ordis evidence adapters
   *  (deriveContributionOutcome stays the frozen derivation — never
   *  reimplemented). */
  missionEvidenceProbe(missionId: string): ObjectiveMissionEvidence | undefined {
    return this.#missionEvidence(missionId);
  }

  /** The per-wake recovery action handling (the FROZEN EI-8 table — the
   *  actions are NEVER re-interpreted here, only executed). */
  async #recoverWake(wakeId: string, action: string): Promise<void> {
    let rec: WakeRecord | undefined;
    try {
      rec = this.ledger.get(wakeId);
    } catch {
      rec = undefined;
    }
    if (!rec) return;
    switch (action) {
      case "re_evaluate": {
        // No decision committed -> re-evaluation WITHIN budget (a fresh
        // Evaluation result; a previous PROPOSAL is never auto-converted
        // into authority — EI-7).
        if (rec.state === "outcome_recorded") return;
        let event: PresenceEvent | null | undefined = null;
        try {
          event = this.eventLog.get(rec.eventId);
        } catch {
          event = null;
        }
        if (!event) {
          this.#audit("presence.recovery.no_event", { wakeId, eventId: rec.eventId, detail: "the event is missing — cannot re-evaluate (fail closed)" });
          return;
        }
        // C-W01-R checkpoint-03 precision (REV-C-001-06): DEFINITIVE vs
        // TEMPORARY gate refusals — a SUSPENDED watch must NEVER generate
        // perpetual recovery attempts: the re-evaluation is DEFERRED
        // (audited; the wake stays UNFINISHED — honest: neither resolved
        // nor fabricated); the operator RESUME re-arms the next sweep's
        // re-evaluation of the SAME wake.
        if (this.#watchSuspended(rec.watchId)) {
          this.#audit("presence.recovery.deferred_suspended", {
            wakeId,
            watchId: rec.watchId,
            state: rec.state,
            detail: "the watch is suspended (operator-gated, DEFINITIVE refusal) — the re-evaluation is DEFERRED, NOT attempted (no perpetual recovery attempts; the resume re-arms the next sweep)",
          });
          return;
        }
        const verdict = await this.#deliverWake({
          event,
          watchId: rec.watchId,
          coalescenceKey: rec.coalescenceKey,
          remit: rec.watchId.startsWith("sched:") ? ["scheduled"] : ["initiative"],
          motivation: "EI-8 recovery: re-evaluation within budget (wake " + wakeId + ")",
          ctx: { wakeId, sessionId: "main", message: "[governed recovery] wake " + wakeId, watchId: rec.watchId },
        });
        this.#audit("presence.recovery.re_evaluated", { wakeId, ok: verdict.ok, stage: verdict.stage });
        return;
      }
      case "complete_consumption": {
        // IGNORE committed: the consumption completion.
        try {
          this.ledger.recordOutcome(wakeId, { observed: "ignored", consumptionCompleted: true, detail: "EI-8 recovery: the IGNORE consumption is complete" });
        } catch (err) {
          this.#audit("presence.recovery.complete_failed", { wakeId, error: String(err) });
        }
        return;
      }
      case "restore_reschedule": {
        // RESCHEDULE committed: restore the future condition WITHOUT
        // duplicating it (the occurrence identity is stable).
        // C-W06 criterion 2 (DURABLE ORDERING): the condition is persisted
        // BEFORE consumptionCompleted is recorded — NO window where the
        // completion is durable but the condition is not. A registration
        // failure NEVER records the completion: the wake STAYS at
        // decision_committed and the next sweep retries the SAME identity.
        const rescheduleTo = rec.proposal && typeof rec.proposal.rescheduleTo === "number" ? rec.proposal.rescheduleTo : undefined;
        if (rescheduleTo === undefined || !Number.isFinite(rescheduleTo)) {
          // Defensive degenerate branch: the condition can NEVER be
          // restored — record WITHOUT claiming completion (operator-visible).
          try {
            this.ledger.recordOutcome(wakeId, {
              observed: "rescheduled",
              consumptionCompleted: false,
              detail: "EI-8 recovery: RESCHEDULE committed without a target — the condition is recorded as lost (operator-visible); completion NOT claimed",
            });
          } catch (err) {
            this.#audit("presence.recovery.complete_failed", { wakeId, error: String(err) });
          }
          return;
        }
        const scheduleId = "resched:" + wakeId;
        if (!this.temporal.getJob(scheduleId)) {
          try {
            this.temporal.registerJob({ scheduleId, cadence: { type: "once", at: rescheduleTo }, governed: true });
          } catch (err) {
            // The condition is NOT durable => the completion is NOT
            // recorded (C-W06 criterion 2 ordering; fail closed). The
            // next sweep retries the SAME identity.
            this.#audit("presence.recovery.reschedule_failed", {
              wakeId,
              error: String(err),
              detail: "completion NOT recorded — the wake stays decision_committed for retry",
            });
            return;
          }
        }
        // The condition IS durable NOW — record the completion.
        try {
          this.ledger.recordOutcome(wakeId, {
            observed: "rescheduled",
            consumptionCompleted: true,
            detail: "EI-8 recovery: the future condition is restored without duplication",
          });
        } catch (err) {
          this.#audit("presence.recovery.complete_failed", { wakeId, error: String(err) });
        }
        return;
      }
      case "revalidate_and_reserve": {
        // ACT authorized but NO launch reservation: revalidate + reserve
        // + launch (the recovery path of the fresh launch; the ledger
        // reservation is committed BEFORE the kernel).
        const decision = rec.decision;
        if (!decision || decision.authorized !== true || decision.kind !== "ACT") {
          this.#audit("presence.recovery.revalidate_skipped", { wakeId, detail: "no authorized ACT decision on the wake (fail closed)" });
          return;
        }
        const verdict = await this.#launchAuthorizedAct(decision, rec.proposal, {
          wakeId,
          sessionId: "main",
          message: String(rec.proposal?.proposedMission?.task ?? "[governed recovery] wake " + wakeId),
          objectiveId: decision.launchBinding?.objectiveId,
          watchId: rec.watchId,
          reserveLaunchFirst: true,
        });
        this.#audit("presence.recovery.revalidated", { wakeId, ok: verdict.ok, stage: verdict.stage });
        return;
      }
      case "adopt_never_relaunch": {
        // EI-8(b): the mission ACTUALLY OPENED -> adopt BY VALUE, never
        // re-launch. The wake stays launch_reserved until the mission
        // reaches a terminal state (then the sweep records the outcome).
        this.#audit("presence.recovery.adopted", {
          wakeId,
          missionId: rec.launch?.missionId ?? null,
          detail: "EI-8(b): the mission is adopted BY VALUE — never re-launched",
        });
        this.#broadcast("presence.recovery.adopted", { wakeId, missionId: rec.launch?.missionId ?? null });
        return;
      }
      case "launch_uncertain": {
        // EI-8(c): the journal shows neither an opened nor a terminated
        // mission -> the ledger marked it; the wiring surfaces the
        // operator-visible intervention. NO substitute mission is EVER
        // created automatically.
        const missionId = rec.launch?.missionId;
        const interventionId = "iv-" + digestText("launch_uncertain:" + wakeId + ":" + String(missionId ?? ""));
        if (this.#raisedInterventions.has(interventionId)) return;
        const request: InterventionRequest = {
          schemaVersion: "intervention-request-v1",
          interventionId,
          kind: "launch_uncertain",
          ...(missionId ? { missionId } : {}),
          wakeId,
          detail:
            "EI-8(c): the launch is reserved but the journal shows neither an opened nor a terminated mission — operator intervention REQUIRED; no substitute mission is ever created automatically",
          operatorVisible: true,
          createdAt: this.#now(),
        };
        this.#raisedInterventions.add(interventionId);
        await this.#handleIntervention(request);
        return;
      }
      case "record_outcome": {
        // C-W06-R problem B (REV-C-001-06) — the CORRECT ORDER:
        //  1. the AUTHORITATIVE journal observation (classifyRecovery
        //     folded it; the reconstruction re-reads BY VALUE);
        //  2. the idempotent contribution reconstruction;
        //  3. the outcome persistence;
        //  4. the consumption completion (the SAME ledger write).
        // C-F05 (REV-C-001-07): a STRUCTURED refusal is NOT completion —
        // the result table (no new store; the SAME primitives; the
        // failed-vs-indeterminate distinction PRESERVED):
        //  - a contribution RECORDED             => completion ALLOWED;
        //  - already-present and CONSISTENT
        //    (idempotent skip)                   => completion ALLOWED;
        //  - a WRITE FAILURE (returned structured
        //    instead of thrown)                 => the wake stays
        //    UNFINISHED (recoverable — the next sweep retries the SAME
        //    identity);
        //  - evidence UNAVAILABLE / mission
        //    UNKNOWN                           => NO success attributed
        //    (nothing is recorded; the outcome persists the AUTHORITATIVE
        //    terminal classification ONLY);
        //  - an INDETERMINATE outcome            => the dependencies are
        //    DURABLY BLOCKED (the PO-7/PO-10 lifecycle transition,
        //    durable via objectives.json) BEFORE the outcome persists;
        //    if the block CANNOT be applied the wake stays UNFINISHED
        //    (fail closed).
        const missionId = rec.launch?.missionId;
        const objectiveId = rec.decision?.launchBinding?.objectiveId ?? rec.proposal?.proposedMission?.objectiveId;
        // C-F05-R2 (REV-C-001-09): the WHITELIST governs COMPLETION
        // (recordOutcome) AND the claim release. completionAllowed => the
        // outcome is persisted; resolutionClean => the claim is released
        // (via the UNIFIED #releaseClaimIfAllowed). An INDETERMINATE /
        // EMPTY resolution is NEITHER completed NOR released (the work
        // stays recoverable).
        let completionAllowed = true;
        let resolutionClean = false;
        if (missionId && objectiveId) {
          completionAllowed = false;
          let r: { recorded: string[]; skipped: string[]; refused: Array<{ missionId: string; code: string; reason: string }> };
          try {
            r = this.objectives.reconstructContributions(objectiveId, [missionId]);
          } catch (err) {
            this.#audit("presence.recovery.reconstruct_failed", { wakeId, objectiveId, missionId, error: String(err), detail: "the outcome is NOT recorded — the wake stays UNFINISHED for the next sweep (C-W06-R problem B: recoverable)" });
            return;
          }
          this.#audit("presence.recovery.contribution_reconstructed", { wakeId, objectiveId, missionId, recorded: r.recorded.length, skipped: r.skipped.length, refused: r.refused.map((x) => ({ code: x.code, reason: x.reason })) });
          // C-F05-R (REV-C-001-08): EXHAUSTIVE handling — the result
          // table is a WHITELIST of RESOLVED outcomes (recorded /
          // consistent-skip): EVERY structured refusal code (write_failed,
          // evidence_unavailable, unknown_mission, inconsistent) — AND
          // ANY UNRECOGNIZED code (a future union extension) — KEEPS the
          // wake UNFINISHED (recoverable; the next sweep retries the SAME
          // identity; NO success is ever attributed). The ONLY refusal
          // that proceeds to completion is "indeterminate" (the
          // dependencies are DURABLY BLOCKED first — PO-7/PO-10).
          const refusal = r.refused[0];
          if (refusal && String(refusal.code) === "indeterminate") {
            try {
              this.objectives.blockForIndeterminateRecovery(objectiveId, missionId);
              this.#audit("presence.recovery.dependencies_blocked", { wakeId, objectiveId, missionId, detail: "C-F05: an indeterminate reconstruction DURABLY blocks the objective's dependencies (PO-7/PO-10 lifecycle transition; durable across restarts via objectives.json)" });
            } catch (err) {
              this.#audit("presence.recovery.block_failed", { wakeId, objectiveId, missionId, error: String(err), detail: "C-F05: the durable block could NOT be applied — the wake stays UNFINISHED (fail closed; the next sweep retries)" });
              return;
            }
            // C-F05-R2: the indeterminate block PERSISTED => completion
            // ALLOWED (the terminal state is classified from the
            // AUTHORITATIVE journal fold); the claim is NOT released
            // (resolutionClean stays FALSE — an indeterminate contribution
            // KEEPS the ownership).
            completionAllowed = true;
          } else if (refusal) {
            // write_failed / evidence_unavailable / unknown_mission /
            // inconsistent / UNRECOGNIZED: UNRESOLVED => UNFINISHED.
            this.#audit("presence.recovery.wake_unfinished", { wakeId, objectiveId, missionId, code: String(refusal.code) || "unrecognized", reason: refusal.reason, detail: "C-F05-R: an UNRESOLVED reconstruction result (a recognized refusal code OR an UNRECOGNIZED code) KEEPS the wake UNFINISHED — the outcome is NOT recorded; the next sweep retries the SAME identity (recoverable; fail closed)" });
            return;
          } else if (r.recorded.length > 0) {
            // C-F05-R2: a RESOLVED recorded contribution => completion +
            // clean (the claim is released via the UNIFIED rule).
            completionAllowed = true;
            resolutionClean = true;
          } else if (r.skipped.length > 0) {
            // C-F05-R2 (REV-C-001-09): a consistent-skip is clean ONLY
            // when the existing contribution is RESOLVED (succeeded /
            // failed). A skip whose contribution is INDETERMINATE /
            // PENDING is NOT clean resolution (the design note: "uno skip coerente
            // con un outcome indeterminate non deve essere trattato come
            // risoluzione pulita ai fini del rilascio") => it is blocked
            // like the indeterminate branch (completion allowed, claim
            // KEPT).
            const skippedContribs = this.objectives.getContributions(objectiveId);
            const skippedC = skippedContribs.find((x) => x.missionId === missionId);
            if (skippedC && (skippedC.outcome === "succeeded" || skippedC.outcome === "failed")) {
              completionAllowed = true;
              resolutionClean = true;
            } else {
              try {
                this.objectives.blockForIndeterminateRecovery(objectiveId, missionId);
                this.#audit("presence.recovery.dependencies_blocked", { wakeId, objectiveId, missionId, detail: "C-F05-R2: an INDETERMINATE/PENDING consistent-skip is NOT clean resolution — the dependencies are DURABLY blocked (the claim is KEPT)" });
              } catch (err) {
                this.#audit("presence.recovery.block_failed", { wakeId, objectiveId, missionId, error: String(err), detail: "C-F05-R2: the durable block could NOT be applied — the wake stays UNFINISHED (fail closed)" });
                return;
              }
              completionAllowed = true;
            }
          } else {
            // C-F05-R2: an EMPTY result (NO recorded / skipped / refused)
            // is NOT completion => the wake stays UNFINISHED (recoverable;
            // the next sweep retries the SAME identity).
            this.#audit("presence.recovery.wake_unfinished", { wakeId, objectiveId, missionId, code: "empty_result", detail: "C-F05-R2: a reconstruction result with NO recorded/skipped/refused is NOT completion — the wake stays UNFINISHED (recoverable)" });
            return;
          }
        }
        // C-F05-R2: the WHITELIST governs COMPLETION — recordOutcome is
        // reached ONLY when completionAllowed (a recorded-resolved /
        // consistent-skip-resolved / indeterminate-block-persisted
        // resolution). Any OTHER result keeps the work recoverable (the
        // early returns above already left the wake UNFINISHED).
        let outcomePersisted = false;
        if (completionAllowed) {
          try {
            this.ledger.recordOutcome(wakeId, { observed: "mission_terminal", consumptionCompleted: true, detail: "EI-8 recovery: the mission reached a terminal state (C-W06-R order: the reconstruction precedes the persistence)" });
            outcomePersisted = true;
          } catch (err) {
            this.#audit("presence.recovery.outcome_failed", { wakeId, error: String(err) });
          }
        }
        // C-F03-R2: after a SUCCESSFUL resolution (resolutionClean + the
        // persisted outcome), the durable claim is released via the
        // UNIFIED #releaseClaimIfAllowed rule (the SAME rule as the
        // bookend and the refusal paths — NO parallel paths).
        if (outcomePersisted && resolutionClean && missionId && objectiveId) {
          this.#releaseClaimIfAllowed(objectiveId, wakeId, missionId, "recovery sweep (idempotent — the resolution is recorded+persisted)");
        }
        return;
      }
      case "observe_and_complete": {
        // The mission is still open: the next sweep completes it.
        this.#audit("presence.recovery.observing", { wakeId, missionId: rec.launch?.missionId ?? null });
        return;
      }
      default:
        // "none" (or an unknown action): nothing to do.
        return;
    }
  }

  /** C-F06 (REV-C-001-07): the ADMISSION refusal text — every governed
   *  entry point refuses a NEW admission while STOPPING/STOPPED. */
  #refuseShutdownAdmission(entry: string): string {
    return "governed refusal (shutdown): the gateway is " + this.#shutdownState + " — NO new admission (" + entry + "); the unresolved work is durably persisted and the writer lock is released (C-F06 quiescent shutdown)";
  }

  /** C-F06 (REV-C-001-07): the QUIESCENT SHUTDOWN — the required
   *  lifecycle (REV-C-001-07 verbatim):
   *   STOPPING (new admissions BLOCKED) -> drain OR controlled cancel of
   *   the in-flight governed work (bounded wait) -> persist the
   *   unresolved-work inventory -> release the writer lock -> STOPPED.
   *  After STOPPED: every admission is refused AND a late-settling
   *  in-flight bookend write is SKIPPED (audited) — the OLD runtime
   *  NEVER writes after the ownership transfer; the NEW runtime over
   *  the SAME dataDir recovers the unresolved work (the wakes stay
   *  UNFINISHED in the durable ledger — EI-8 owns them). Idempotent.
   *  The synchronous close() is PRESERVED (the direct callers keep the
   *  C-W06-R behavior; stopQuiescent uses it as the release step). */
  async stopQuiescent(opts?: { drainTimeoutMs?: number }): Promise<{ ok: boolean; state: "STOPPED" | "STOPPING"; reason?: string }> {
    if (this.#shutdownState === "STOPPED") return { ok: true, state: "STOPPED" };
    // C-F06-R (REV-C-001-08): a PREVIOUS drain EXPIRED (or a shutdown is
    // in progress): the ownership is STILL HELD — a RETRY re-attempts the
    // drain (the quiescence can still complete; the lock is NEVER
    // released without quiescence).
    this.#shutdownState = "STOPPING";
    this.#audit("presence.shutdown.stopping", { detail: "C-F06: new admissions are BLOCKED (STOPPING); the in-flight governed work drains (the bounded wait NEVER releases the ownership without quiescence — C-F06-R)" });
    const drainTimeoutMs = typeof opts?.drainTimeoutMs === "number" && opts.drainTimeoutMs >= 0 ? opts.drainTimeoutMs : 5000;
    // DRAIN: the serialized tick queue + the tracked in-flight operations
    // (bounded — a stuck operation is controlled-CANCELLED, never hung).
    const drain = Promise.allSettled([
      this.#tickQueue.then(() => undefined, () => undefined),
      ...[...this.#inFlightOps],
      // C-F06-R2 (REV-C-001-09): the Attention Scheduler's ASYNC delivery
      // promises are governed work — an EMPTY drain queue does NOT prove
      // the absence of work unless it includes them (REV-C-001-09:
      // "riutilizzare il tracking esistente ... per le Promise di delivery
      // dell'Attention Scheduler").
      ...this.attention.pendingDeliveries(),
    ]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<"timeout">((r) => { timer = setTimeout(() => r("timeout"), drainTimeoutMs); timer.unref?.(); });
    const outcome = await Promise.race([drain.then(() => "drained" as const), timeout]);
    if (timer) clearTimeout(timer);
    if (outcome === "timeout") {
      // C-F06-R (REV-C-001-08): the bounded drain EXPIRED — QUIESCENCE
      // was NOT achieved: the ownership is NOT ceded. The runtime stays
      // STOPPING and the writer lock is HELD: a new runtime CANNOT open
      // the SAME dataDir while this runtime may still be operational.
      // The in-flight operations keep running under their own guards
      // (their bookends may write — the owner is retained); the
      // STRUCTURED failure is reported (NO safe ownership transfer is
      // declared; the unsafe close() fallback is FORBIDDEN).
      const unfinishedAtTimeout = this.ledger.getUnfinished().length;
      this.#audit("presence.shutdown.drain_timeout", { drainTimeoutMs, unfinishedWakes: unfinishedAtTimeout, detail: "C-F06: the bounded drain EXPIRED — the in-flight operations keep running under STOPPING (the owner is retained; their bookends may write)" });
      this.#audit("presence.shutdown.incomplete", { drainTimeoutMs, unfinishedWakes: unfinishedAtTimeout, detail: "C-F06-R: quiescence NOT achieved — the ownership is NOT ceded: the runtime stays STOPPING and the writer lock is HELD (the SAME dataDir CANNOT be reopened while this runtime may still be operational); the structured failure is reported (NO safe ownership transfer is declared)" });
      return { ok: false, state: "STOPPING", reason: "C-F06-R: the bounded drain expired — quiescence NOT achieved: the runtime stays STOPPING and the writer lock is HELD (the ownership is NOT ceded; reopening the SAME dataDir is refused while this runtime may still be operational)" };
    } else {
      this.#audit("presence.shutdown.drained", { detail: "C-F06: the in-flight governed work SETTLED (drained)" });
    }
    // PERSIST the unresolved-work inventory: the wakes are ALREADY
    // durable (the ledger writes are synchronous/atomic — a crash never
    // proves termination); the inventory is the EXPLICIT record of what
    // the NEXT runtime over the SAME dataDir owns (EI-8 recovery).
    const unfinished = this.ledger.getUnfinished().length;
    this.#audit("presence.shutdown.unresolved_persisted", { unfinishedWakes: unfinished, detail: "C-F06: the unresolved-work inventory is persisted — the wakes stay UNFINISHED in the durable ledger (nothing is lost, nothing is fabricated)" });
    // RELEASE the writer lock (the SAME synchronous close() — the event
    // log's exclusive, token-guarded lock). C-F06-R2: the quiescent
    // release flag — the drain SUCCEEDED, so the close() guard (the
    // DIRECT-bypass FORBIDDEN) releases the lock through the quiescent
    // route (the ONLY route under pending work).
    this.#quiescentRelease = true;
    this.close();
    this.#shutdownState = "STOPPED";
    this.#audit("presence.shutdown.stopped", { detail: "C-F06: STOPPED — the writer lock is released; every admission AND every late bookend write is refused (the OLD runtime NEVER writes after the ownership transfer)" });
    return { ok: true, state: "STOPPED" };
  }

  /** C-W06-R (REV-C-001-06): the writer-lock release is wired to the
   *  gateway's REAL lifecycle — Gateway.stop() clears the tick timers
   *  AND calls close(): the presence plane's durable writer lock (the
   *  event log's exclusive lock, token-guarded — never another writer's
   *  lock) is RELEASED, so a stopped gateway NEVER leaves a held lock
   *  behind. The atomic stores (ledger/objectives/attention/temporal)
   *  hold NO persistent lock; the per-mission journal locks belong to
   *  the mission lifecycle (closeMission). Idempotent. */
  close(): void {
    if (this.#closed) return;
    // C-F06-R2 (REV-C-001-10, arbitration C-F06-R2): the DIRECT close()
    // BYPASS is FORBIDDEN — while governed work is PENDING (tracked
    // in-flight ops / attention deliveries / queued ticks), the writer
    // lock is NEVER released: a released lock would let a SECOND
    // runtime open the SAME dataDir while this runtime may still write
    // (an UNSAFE ownership transfer — the unsafe close() fallback is
    // FORBIDDEN). The quiescent path (stopQuiescent) releases the lock
    // ONLY after a SUCCESSFUL drain (#quiescentRelease). The refusal is
    // audited; #closed stays false so a later stopQuiescent RETRY can
    // still complete the cession.
    if (!this.#quiescentRelease) {
      const pendingDeliveries = this.attention.pendingDeliveries().length;
      if (this.#inFlightOps.size > 0 || pendingDeliveries > 0 || this.#pendingTicks > 0) {
        this.#audit("presence.close.refused_pending_work", { pendingOps: this.#inFlightOps.size, pendingDeliveries, pendingTicks: this.#pendingTicks, detail: "C-F06-R2: the DIRECT close() BYPASS is FORBIDDEN — the writer lock is HELD while governed work is pending (the ownership is NEVER ceded without quiescence; the quiescent path — stopQuiescent — is the ONLY release route)" });
        return;
      }
    }
    this.#closed = true;
    // FCL-04 (REV-C-001-10): a SUCCESSFUL close() is TERMINAL — the
    // instance NEVER becomes operational again: EVERY subsequent
    // admission is REFUSED (the EXISTING #shutdownState guards) and the
    // event log NEVER implicitly re-acquires the writer lock (terminal
    // event log). An instance that ceded ownership stays ceded.
    this.#shutdownState = "STOPPED";
    try {
      this.eventLog.closeTerminal();
      this.#audit("presence.closed", { rootDir: this.rootDir, detail: "the presence plane writer lock is released (C-W06-R lifecycle wiring)" });
    } catch (err) {
      this.#log("presence close: the event log release failed: " + String(err));
    }
  }

  /** The lean observability snapshot. */
  snapshot(): { rootDir: string; principalId: string; serviceId: string; developmentOnly: true } {
    return { rootDir: this.rootDir, principalId: this.principalId, serviceId: SERVICE_ID, developmentOnly: true };
  }
}
