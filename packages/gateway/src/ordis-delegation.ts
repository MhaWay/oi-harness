// ============================================================================
// ORDIS DELEGATION — Tranche D / D-S2 governed delegation (S-B).
//
// SPEC-D001 rev01 §2.2 (D-02), §2.4 (D-04 admission/execution separation +
// crash windows + saturation), §2.5 (D-05 recovery table), §3 (D-INT/D-CE);
// CONTRACT-FREEZE-D001 §2.4/§2.5 + §9 amendments CF-D01 / CF-D05.
//
// WHAT THIS MODULE IS
//   The governed delegation seam: a DURABLE, IDEMPOTENT admission record
//   (DelegationAdmission, the frozen contract in @o-harness/core) whose
//   MissionReference is returned to the caller BEFORE any execution
//   (D-04a / D-N08 — a void promise is NOT delegation). Execution is then
//   queued and runs EXCLUSIVELY through the injected governed launch seam
//   (the lead wires it to the EXISTING governed path: presence routing ->
//   MissionLaunchReservation -> durable kernel -> chat() WITH the per-
//   invocation durable hook + the per-inference reservation C-F01).
//   NO second execution path exists here: if the seam is unreachable the
//   delegation FAILS CLOSED (the b3-6_minion_path_excluded discipline is
//   preserved and extended — D-N07; the unmanaged AgentRuntime #run loop
//   is LEGACY ONLY and is never called from this module).
//
// WHAT THIS MODULE IS NOT
//   Not a second AgentRuntime (the Minion LIFECYCLE stays in AgentRuntime),
//   not a second execution kernel, not a second accounting system (every
//   governed inference rides the EXISTING envelope/per-inference machinery
//   through the wired chat seam; this module only conserved the reserved
//   budget at admission and re-validates the ceiling — D-N13/C-F01), not
//   a queue replacement (the bounded in-process execution queue below ADAPTS
//   the existing concurrency discipline — REUSE_WITH_ADAPTER).
//
// FROZEN DISCIPLINE ENFORCED HERE
//   - The DelegationAdmission state machine is the FROZEN one from
//     validateDelegationAdmissionTransition (REQUESTED -> ACCEPTED_NOT_STARTED
//     -> LAUNCH_CLAIMED -> MISSION_OPENED -> RESOLVED; any pre-RESOLVED ->
//     UNRESOLVED). ANY other transition REFUSES (fail closed).
//   - CF-D01: delegationContentHash + classifyAdmissionRetry — the SAME
//     principal+key+content returns the SAME admission (NEVER a second
//     Minion/mission); different content => idempotency-conflict REFUSAL;
//     different principal => no sharing. The admission conserves
//     originalTask / ownerRef / agentBindingRef / authorityCeiling /
//     deadlineAt / reservedBudget — the worker NEVER reconstructs them from
//     a new model proposal. validateReAdmission gates ACCEPTED_NOT_STARTED
//     re-admission (same missionId + current-authority revalidation + NO
//     deadline/budget renewal). LAUNCH_CLAIMED requires the durable
//     launchClaimedAt; MISSION_OPENED requires the OBSERVED journal
//     (journalObservedAt) — the accepted-vs-uncertain distinction is
//     PERSISTED EVIDENCE, never deduced from journal absence.
//   - Crash windows (D-04b): pre-durable => never happened (explicit retry
//     only); accepted-not-started => re-admission per policy, NEVER auto-
//     relaunch; mission opened => reference recoverable by value (EI-8(b)
//     adoption), NO duplicate execution; uncertain launch => UNRESOLVED +
//     intervention (EI-8(c)), NEVER re-fired. recover() NEVER relaunches.
//   - Saturation (D-04c + CF-D05): OrdisBoundsConfig enforced (defaults
//     30000ms admission wait / concurrencyLimit 4 / admissionLimit 16 /
//     interactiveSlotReserve 1). Deterministic status/cancellation reads
//     bypass inference entirely and are NEVER subject to the wait limit.
//     Under a SERIAL provider the module NEVER promises simultaneous
//     cognitive responses. Bound exceeded => refusal with an audited reason
//     (fail closed, never a silent drop).
//   - Cancellation (D-05a): requested => cooperative interruption of the
//     running governed work (AbortSignal handed to the launch seam);
//     confirmed => terminal state derived from EVIDENCE (journal/
//     contributions), NEVER from the request alone.
//   - Lifecycle (D-N13): delegated work counts in the quiescence discipline
//     (pending-work guard + TERMINAL close FCL-04 pattern); NO ownership
//     handover while an old worker can still perform governed operations.
//   - Principals are HOST-DERIVED (the gateway resolves the AuthCtx and
//     passes the principalId in the request); possession of an identifier
//     authorizes NOTHING — every read/mutation verifies the owner scope
//     (validateSupervisionScope, D-01d).
//   - Opt-in OFF => the lead NEVER constructs/invokes this module and the
//     behaviour is bit-identical to the baseline; defensively, every
//     mutator refuses while enabled=false.
//
// Node --experimental-strip-types style: NO enums, NO namespaces, NO
// constructor parameter properties. Additive file: NO frozen file is
// modified; NO new dependency; NO new subsystem.
// ============================================================================

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  atomicWrite,
  classifyAdmissionRetry,
  delegationContentHash,
  ORDIS_BOUNDS_DEFAULTS,
  validateDelegationAdmission,
  validateDelegationAdmissionTransition,
  validateMissionReference,
  validateOrdisBoundsConfig,
  validateReAdmission,
  validateSupervisionScope,
} from "@o-harness/core";
import type {
  AuthoritativeAccountingBinding,
  DelegationAdmission,
  DelegationAdmissionState,
  MissionReference,
  OrdisBoundsConfig,
} from "@o-harness/core";

// ============================================================================
// Public port types (the seams the LEAD wires — see the report for the exact
// integration points in gateway.ts / presence-gateway.ts)
// ============================================================================

/** CF-D02: the B-003 technical principal vs the logical owner distinction. */
export interface DelegationOwnerRef {
  technicalPrincipalId: string;
  logicalOwner: string;
}

/** The AUTHORITATIVE B-003 journal observation (fold-based). UNKNOWN is
 *  NEVER "absent" (C-W06 discipline): an unreadable journal yields
 *  kind="unreadable" — the caller must fail closed. */
export type JournalObservation =
  | { kind: "known"; missionId: string; status: string; terminalReason?: string; observedAt: number }
  | { kind: "absent"; missionId: string; observedAt: number }
  | { kind: "unreadable"; missionId: string; observedAt: number };

/** Evidence for outcome derivation / cancellation confirmation (journal +
 *  contributions). Terminal evidence carries the DERIVED outcome; an open
 *  or unreadable observation NEVER fabricates an outcome. */
export type MissionEvidence =
  | { kind: "terminal"; outcome: "succeeded" | "failed"; evidenceRefs: readonly string[]; observedAt: number }
  | { kind: "open"; observedAt: number }
  | { kind: "unreadable"; observedAt: number };

/** The governed launch hook — the ONLY legal execution path. The lead wires
 *  it to the EXISTING governed launch (presence routing ->
 *  MissionLaunchReservation -> durable kernel -> chat() WITH the per-
 *  invocation durable hook + the per-inference reservation). It receives
 *  the PERSISTED admission BY VALUE (the worker NEVER reconstructs the
 *  conserved fields from a new model proposal — CF-D01) and an AbortSignal
 *  for the cooperative cancellation (D-05a). */
export interface GovernedLaunchResult {
  ok: boolean;
  /** Audited refusal reason (present when ok=false). */
  reason?: string;
  /** true => the launch is UNCERTAIN (the mission may or may not have
   *  opened) => UNRESOLVED + intervention (EI-8(c)), never re-fired.
   *  false/absent => a DEFINITE outcome (the module still derives the
   *  admission state from the OBSERVED journal, never from this flag). */
  uncertain?: boolean;
}

export type GovernedLaunchHook = (
  admission: DelegationAdmission,
  opts: { signal: AbortSignal; launchProof?: GovernedLaunchProof },
) => Promise<GovernedLaunchResult>;

/** D-W02 (REV-D-001-04): the VERIFIABLE launch handoff — the persisted
 *  gate evidence the module hands to the governed launch seam. The adapter
 *  NEVER trusts the seam caller: every field here is derived from the
 *  DURABLE admission record (exclusive claim + verifiable reservation +
 *  the SHRUNK launch ceiling). Additive: the pre-rework hook signature
 *  ({ signal }) remains valid — launchProof is optional for old adapters. */
export interface GovernedLaunchProof {
  admissionId: string;
  missionId: string;
  /** The frozen CF-D01 delegationContentHash of the admission — carried
   *  BY VALUE from the persisted record (never recomputed here; the hash
   *  semantics are FROZEN). The seam verifies it against the admission
   *  identity so the AuthorizedDecision backing is auditable
   *  end-to-end (D-W02: checksPassed sustained by an actually
   *  verified authoritative admission, not trust in the seam caller).
   *  Coverage gaps of the frozen hash (agentBindingRef / authorityCeiling
   *  / deadlineAt / reservedBudget.reservationId) are disclosed for
   *  REV-D-001-05; the module-side divergence layer is the mitigation. */
  contentHash: string;
  /** D-W01 (authorized additive extension): the authoritative accounting
   *  binding carried BY VALUE from the DelegationRequest through the
   *  module-side durable sidecar (the FROZEN DelegationAdmission record is
   *  NEVER extended — the binding is NOT a record field). The seam's
   *  objective-bound path verifies it via the frozen
   *  validateAccountingBinding (envelope + reservation existence) and
   *  executes with C-001 protections. ABSENT => the request carried no
   *  binding (NO fabrication; task-only delegations need none). */
  accountingBinding?: AuthoritativeAccountingBinding;
  /** The EXCLUSIVE claim timestamp — persisted BEFORE start (CF-D01). */
  launchClaimedAt: number;
  /** The conserved reserved-budget reservation id (verifiable against the
   *  EXISTING reservation machinery — D-W02c). */
  reservationId: string;
  /** A_launch = A_admission INTERSECT A_current — SHRINK ONLY, NEVER
   *  EXPAND (D-W02b). The launch NEVER exceeds the conserved ceiling. */
  launchCeiling: readonly string[];
  /** The conserved ORIGINAL ceiling (the adapter's audit trail). */
  originalAuthorityCeiling: readonly string[];
  /** The conserved ABSOLUTE deadline (R-5: verified still in the future
   *  at launch time; NEVER renewed). */
  deadlineAt: number;
}

/** D-W02b: A_launch = A_admission INTERSECT A_current — PURE, SHRINK
 *  ONLY. The launch authority is the intersection of the conserved
 *  original ceiling and the CURRENT authority: it can NEVER expand past
 *  the admission (no implicit authority delegation, D-N02/D-01c). An
 *  EMPTY intersection authorizes NOTHING => the launch refuses. */
export function computeLaunchAuthority(
  admissionCeiling: readonly string[],
  currentCeiling: readonly string[],
): readonly string[] {
  if (!Array.isArray(admissionCeiling) || !Array.isArray(currentCeiling)) return [];
  const current = new Set(currentCeiling);
  const out: string[] = [];
  for (const c of admissionCeiling) {
    if (current.has(c) && !out.includes(c)) out.push(c);
  }
  return out;
}

/** D-W02c: the launch prerequisites — a VALID admission + the EXCLUSIVE
 *  durable claim + a VERIFIABLE reservation. PURE (string refusal reason
 *  or null); the module gates EVERY launch through it BEFORE the seam is
 *  called: NO trust in the seam caller. */
export function validateLaunchPrerequisites(admission: DelegationAdmission, nowMs: number): string | null {
  if (!admission || typeof admission !== "object") return "the admission record is absent — the launch REFUSES";
  if (admission.state !== "LAUNCH_CLAIMED") {
    return "the admission is NOT in the exclusive LAUNCH_CLAIMED state (state: " + String(admission.state) + ") — the launch REFUSES (no trust in the seam caller)";
  }
  if (!Number.isFinite(admission.launchClaimedAt)) {
    return "the durable launch claim (launchClaimedAt) is MISSING — CF-D01: LAUNCH_CLAIMED requires the persisted claim";
  }
  if (!admission.reservedBudget || typeof admission.reservedBudget.reservationId !== "string" || admission.reservedBudget.reservationId.length === 0) {
    return "the reserved budget carries NO verifiable reservationId — the launch REFUSES (D-W02c: verifiable reservation required)";
  }
  if (!Array.isArray(admission.authorityCeiling) || admission.authorityCeiling.length === 0) {
    return "the conserved authority ceiling is EMPTY — nothing is authorized (fail closed)";
  }
  if (!(admission.deadlineAt > nowMs)) {
    return "the ABSOLUTE deadline has PASSED at launch time — the launch REFUSES (R-5; the deadline is NEVER renewed)";
  }
  if (!admission.originalTask || typeof admission.originalTask !== "string") {
    return "the conserved originalTask is MISSING — the launch REFUSES (CF-D01 conservation)";
  }
  if (typeof admission.contentHash !== "string" || admission.contentHash.length === 0) {
    return "the admission's frozen contentHash is MISSING — the launch REFUSES (the by-value hash witness is required for the seam's identity verification; D-W02)";
  }
  return null;
}

/** A structured intervention record (EI-8(c)): uncertain launch /
 *  unreadable journal / incomplete admission — NEVER auto-resolved. */
export interface InterventionRecord {
  interventionId: string;
  admissionId: string;
  missionId: string;
  kind: "uncertain_launch" | "unreadable_journal" | "incomplete_admission" | "recovery_unresolved";
  detail: string;
  createdAt: number;
}

/** The durable cancellation record (D-05a): the REQUEST is recorded
 *  durably; the CONFIRMATION is derived from EVIDENCE only. */
export interface DelegationCancellationRecord {
  admissionId: string;
  missionId: string;
  principalId: string;
  requestedAt: number;
  requestedBy: string;
  confirmedAt?: number;
  confirmedBy?: string;
  /** Evidence refs backing the confirmation (journal/contribution canonical
   *  identities — NEVER the cancellation request itself). */
  evidenceRefs?: readonly string[];
  /** The outcome DERIVED from the evidence (never fabricated). */
  outcome?: "succeeded" | "failed";
}

/** The admission-time aggregate ceiling check — wired by the lead to the
 *  EXISTING envelope/aggregate machinery (PO-5/PO-9). The module NEVER
 *  re-implements accounting; it only consults the ceiling at admission and
 *  NEVER re-credits (monotonic). Per-inference consumption stays inside
 *  the wired chat seam (C-F01) — this module adds NO second accounting. */
export interface AggregateCeilingCheck {
  (principalId: string, admission: DelegationAdmission): { ok: true } | { ok: false; reason: string };
}

export interface OrdisDelegationOptions {
  /** Opt-in (development_only_opt_in REQUIRED). false => every mutator
   *  refuses; the lead NEVER routes governed work here (bit-identical
   *  baseline behaviour). */
  enabled: boolean;
  /** Gateway data dir; the admission store lives under <dataDir>/ordis/. */
  dataDir: string;
  /** Host-derived persistent assistant identity (the S-A AssistantIdentity
   *  record). Absent => delegate() refuses (fail closed — never auto-
   *  created from a caller string). */
  assistantId?: string;
  /** CF-D05 configurable bounds (merged over ORDIS_BOUNDS_DEFAULTS). */
  bounds?: Partial<OrdisBoundsConfig>;
  /** Provider capacity: 1 = SERIAL (never promises simultaneous cognitive
   *  responses); >1 = concurrent. Absent => the concurrencyLimit governs. */
  providerConcurrency?: number;
  /** Test seam: clock. */
  now?: () => number;
  /** Structured audit sink (audit.ts discipline — every refusal audited). */
  audit?: (kind: string, data: Record<string, unknown>) => void;
  /** CF-D02 ownerRef resolution (host-side binding; S-A store wiring). */
  resolveOwnerRef: (principalId: string) => DelegationOwnerRef | null;
  /** The CURRENT authority ceiling (the AU-5 intersection, computed by the
   *  existing authority stack — D-01c). null/absent => delegate/refuse. */
  authorityCeilingFor: (principalId: string) => readonly string[] | null;
  /** THE governed launch seam (the ONLY legal execution path). Absent =>
   *  every delegation FAILS CLOSED (b3-6 discipline extended — D-N07). */
  governedLaunch?: GovernedLaunchHook;
  /** The AUTHORITATIVE B-003 journal observation (the lead wires the
   *  MissionJournal fold). Absent => the module cannot establish
   *  MISSION_OPENED => every delegation FAILS CLOSED. */
  observeJournal?: (missionId: string) => JournalObservation;
  /** The evidence probe for outcome derivation + cancellation
   *  confirmation. Absent => RESOLVED can never be derived => FAILS
   *  CLOSED at admission. */
  observeEvidence?: (admission: DelegationAdmission) => MissionEvidence;
  /** Optional aggregate ceiling check at admission (existing machinery). */
  aggregateCheck?: AggregateCeilingCheck;
  /** D-W01 (REV-D-001-04): the objective-bound funding wiring gate.
   *  Objective-bound delegations become LEGAL ONLY with the C-001 envelope
   *  + reservation wiring (the lead's AUTHORIZED additive DelegationRequest
   *  extension in ordis-contracts.ts — reusing the EXISTING reservation /
   *  mutative claim / PO-10 / PO-11 / inference seams; NO new kernel, NO
   *  new dependencies). Until that wiring is completed and wired by the
   *  lead, this flag stays ABSENT/false and the module keeps the
   *  CONSERVATIVE refusal of unfundable missions (d001_objective_unfundable;
   *  fail closed — PO-11: an objective-bound mutation requires the
   *  authoritative proposedEffects binding). */
  objectiveFundingWired?: boolean;
  /** Optional intervention sink (EI-8(c)); defaults to the audit sink. */
  recordIntervention?: (record: InterventionRecord) => void;
  /** Default ABSOLUTE mission deadline when the request omits one. */
  defaultDeadlineMs?: number;
}

// ============================================================================
// Request / result shapes
// ============================================================================

/** A delegation request. `principalId` is HOST-DERIVED (the gateway resolves
 *  the AuthCtx); a caller-supplied string NEVER authorizes anything
 *  (D-01d). `authorityCeiling` is the host-computed AU-5 intersection
 *  SOURCE — the module re-validates it against the CURRENT ceiling (no
 *  growth, D-01c). */
export interface DelegationRequest {
  principalId: string;
  idempotencyKey: string;
  task: string;
  objectiveId?: string;
  /** The GovernedAgentBinding id (S-A store — the lead validates the
   *  binding before calling delegate; this module CONSERVES the ref). */
  agentBindingRef: string;
  /** The host-computed original authority ceiling (AU-5 intersection). */
  authorityCeiling: readonly string[];
  /** ABSOLUTE deadline (ms epoch). Absent => now + defaultDeadlineMs. */
  deadlineAt?: number;
  /** Pre-reserved budget reservation id (existing machinery). Absent => a
   *  fresh reservation id is minted and CONSERVED (re-admission never
   *  extends it — validateReAdmission). */
  reservationId?: string;
  envelopeRef?: string;
  /** D-W01 (REV-D-001-04, AUTHORIZED additive extension —
   *  delegation_request_additive_extension): the HOST-DERIVED
   *  AUTHORITATIVE accounting binding for an objective-bound delegation
   *  (the C-001 envelope ref + the mutative-claim reservation id + the
   *  authoritative PO-11 effect scope; NEVER the model's non-authoritative
   *  proposedEffects). The FROZEN DelegationAdmission contract is
   *  UNCHANGED — the binding rides a module-side DURABLE SIDECAR
   *  (admissionId -> binding) and is carried BY VALUE into the
   *  GovernedLaunchProof; the seam verifies it via the frozen
   *  validateAccountingBinding (envelope + reservation existence) and
   *  executes with C-001 protections. ABSENT => the request carried no
   *  binding (task-only delegations need none; NO fabrication). */
  accountingBinding?: AuthoritativeAccountingBinding;
}

export type DelegationResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: string; reason: string };

/** The deterministic status view (reads NEVER wait, NEVER infer). */
export interface DelegationStatusView {
  admissionId: string;
  missionId: string;
  state: DelegationAdmissionState;
  ownerPrincipalId: string;
  objectiveId?: string;
  createdAt: number;
  updatedAt: number;
  revision: number;
  running: boolean;
  queued: boolean;
  cancellationRequested: boolean;
  cancellationConfirmed: boolean;
  journalObservedAt?: number;
  launchClaimedAt?: number;
  outcome?: { outcome: "succeeded" | "failed"; evidenceRefs: readonly string[]; observedAt: number };
  refusalReason?: string;
}

export interface DelegationRecoveryReport {
  loaded: number;
  quarantined: number;
  /** ACCEPTED_NOT_STARTED records: re-admission-eligible per policy; the
   *  recovery NEVER auto-relaunches them. */
  reAdmissible: string[];
  /** Durable REQUESTED records whose admission never completed: the caller
   *  completes them by EXPLICIT retry (same idempotency key + content). */
  incompleteAdmissions: string[];
  /** LAUNCH_CLAIMED records ADOPTED BY VALUE (journal observed): no
   *  duplicate execution. */
  adoptedOpened: string[];
  /** Records driven to UNRESOLVED (uncertain launch / incomplete). */
  unresolved: string[];
  interventions: string[];
}

// ============================================================================
// Store file shape (jsonfile atomic writes; NO new subsystem — the frozen
// DelegationAdmission records ride the existing jsonfile primitive; the
// sidecar records below are additive optional companions, the frozen
// admission schema itself is NEVER extended)
// ============================================================================

interface DelegationOutcomeRecord {
  admissionId: string;
  missionId: string;
  outcome: "succeeded" | "failed";
  evidenceRefs: readonly string[];
  observedAt: number;
}

interface DelegationSupersessionRecord {
  admissionId: string;
  supersededBy: string;
  reason: string;
  at: number;
}

interface AdmissionStoreFile {
  schemaVersion: "ordis-delegation-store-v1";
  savedAt: number;
  admissions: DelegationAdmission[];
  cancellations: DelegationCancellationRecord[];
  interventions: InterventionRecord[];
  outcomes: DelegationOutcomeRecord[];
  supersessions: DelegationSupersessionRecord[];
  /** D-W01 (authorized additive extension): the authoritative accounting
   *  bindings ride this ADDITIVE module-side sidecar (admissionId ->
   *  binding) — the FROZEN DelegationAdmission records are NEVER
   *  extended. Old store files WITHOUT this array load with an empty
   *  sidecar (task-only admissions never had one). */
  accountingBindings: Array<{ admissionId: string; binding: AuthoritativeAccountingBinding }>;
}

/** The SHAPE check of an authoritative accounting binding — it mirrors the
 *  FROZEN validateAccountingBinding's non-ctx checks (schemaVersion /
 *  envelopeRef / reservationId / effectsScope / boundAt); the EXISTENCE
 *  verification (envelope + reservation) belongs to the SEAM, which calls
 *  the frozen validateAccountingBinding with the real ctx flags. The
 *  module fails closed on a malformed binding at ADMISSION (never at
 *  launch only). */
function bindingShapeError(binding: unknown): string | null {
  if (!isPlainObject(binding)) return "not an object";
  if (binding.schemaVersion !== "ordis-accounting-binding-v1") return "bad schemaVersion";
  if (typeof binding.envelopeRef !== "string" || binding.envelopeRef.length === 0) return "envelopeRef missing/empty";
  if (typeof binding.reservationId !== "string" || binding.reservationId.length === 0) return "reservationId missing/empty";
  if (!Array.isArray(binding.effectsScope) || binding.effectsScope.length === 0 || !binding.effectsScope.every((s: unknown) => typeof s === "string")) {
    return "effectsScope missing/empty/not-all-strings (the authoritative PO-11 effect binding is required)";
  }
  if (typeof binding.boundAt !== "number" || !Number.isFinite(binding.boundAt) || binding.boundAt <= 0) return "boundAt missing/invalid";
  return null;
}

const DEFAULT_DEADLINE_MS = 3_600_000;
const CAPACITY_POLL_MS = 10;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

// ============================================================================
// The module
// ============================================================================

export class OrdisDelegation {
  #opts: OrdisDelegationOptions;
  #bounds: OrdisBoundsConfig;
  #now: () => number;
  #storeFile: string;
  #records = new Map<string, DelegationAdmission>();
  /** (principalId, idempotencyKey) -> the CURRENT admissionId (a re-
   *  admission successor replaces the mapping; the old record stays as
   *  durable historical evidence — never deleted). */
  #byKey = new Map<string, string>();
  #cancellations = new Map<string, DelegationCancellationRecord>();
  #outcomes = new Map<string, DelegationOutcomeRecord>();
  #interventions: InterventionRecord[] = [];
  #supersessions: DelegationSupersessionRecord[] = [];
  /** D-W01: admissionId -> the authoritative accounting binding (the
   *  ADDITIVE durable sidecar; the FROZEN admission record is NEVER
   *  extended). The runtime copy of the persisted sidecar. */
  #accountingBindings = new Map<string, AuthoritativeAccountingBinding>();
  #quarantined = 0;
  /** Runtime-only state (NEVER persisted; a restart recovers per the D-04b
   *  table — recover() never relaunches). */
  #running = new Map<string, { ac: AbortController; startedAt: number }>();
  #queue: string[] = [];
  #runningDelegated = 0;
  #runningInteractive = 0;
  /** Ruling-2 (FI-5): the number of INTERACTIVE requests currently WAITING
   *  for capacity. Runtime-only (NEVER persisted): while it is held, the
   *  pump defers NEW delegated launches and the delegated admission
   *  reservation yields — the NEXT AVAILABLE slot goes to the interactive
   *  request (interactive priority). NO forced preemption: in-flight
   *  delegated inference keeps its slot. */
  #interactiveWaiting = 0;
  /** Ruling-1(5) (pre-build arbitration): the admissionIds of records
   *  LOADED FROM DISK (recovered). Runtime-only (NEVER persisted): the
   *  objective-bound launch binding gate FAILS CLOSED for RECOVERED
   *  records only — a FRESH in-process admission stays permissive
   *  ("wired => legal": the seam's validateAccountingBinding is the
   *  funding authority for fresh admissions; the lead flips the funding
   *  gate when the seam consumption lands). */
  #recoveredAdmissionIds = new Set<string>();
  /** Soft capacity reservations held between the admission acceptance and
   *  the pump launch (synchronous hand-off — no double-booking window). */
  #capacityReserved = 0;
  #shutdownState: "RUNNING" | "STOPPING" | "STOPPED" = "RUNNING";
  #drainWaiters: Array<() => void> = [];

  constructor(opts: OrdisDelegationOptions) {
    this.#opts = opts;
    this.#now = opts.now ?? (() => Date.now());
    this.#bounds = {
      ...ORDIS_BOUNDS_DEFAULTS,
      ...opts.bounds,
      collaboration: { ...ORDIS_BOUNDS_DEFAULTS.collaboration, ...(opts.bounds?.collaboration ?? {}) },
    };
    const boundsErr = validateOrdisBoundsConfig(this.#bounds);
    if (boundsErr) throw new Error("ordis-delegation: invalid bounds config: " + boundsErr);
    this.#storeFile = join(opts.dataDir, "ordis", "admissions.json");
    this.#load();
  }

  // ==========================================================================
  // Persistence (jsonfile atomic writes — tmp + fsync + rename)
  // ==========================================================================

  #load(): void {
    if (!existsSync(this.#storeFile)) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.#storeFile, "utf8"));
    } catch {
      // A corrupt store NEVER silently resets: every record is quarantined
      // and the load report discloses it (fail closed).
      this.#quarantined += 1;
      this.#audit("ordis.delegation.store_corrupt", { file: this.#storeFile });
      return;
    }
    if (!isPlainObject(parsed) || parsed.schemaVersion !== "ordis-delegation-store-v1") {
      this.#quarantined += 1;
      this.#audit("ordis.delegation.store_corrupt", { file: this.#storeFile, detail: "bad schemaVersion" });
      return;
    }
    const admissions = Array.isArray(parsed.admissions) ? parsed.admissions : [];
    for (const raw of admissions) {
      if (!isPlainObject(raw)) { this.#quarantined += 1; continue; }
      const rec = raw as unknown as DelegationAdmission;
      // Every loaded record must pass the FROZEN validator — a record that
      // violates it (e.g. LAUNCH_CLAIMED without the durable launchClaimedAt,
      // MISSION_OPENED without the observed journal) is QUARANTINED, never
      // silently trusted (CF-D01).
      const err = validateDelegationAdmission(rec) ?? validateMissionReference(rec.missionRef);
      if (err) {
        this.#quarantined += 1;
        this.#audit("ordis.delegation.record_quarantined", { admissionId: String(rec?.admissionId ?? "?"), reason: err });
        continue;
      }
      this.#records.set(rec.admissionId, rec);
      // Ruling-1(5): mark the record as RECOVERED (loaded from disk) —
      // the objective-bound launch binding gate FAILS CLOSED for
      // recovered records only.
      this.#recoveredAdmissionIds.add(rec.admissionId);
      const key = rec.principalId + "\u0000" + rec.idempotencyKey;
      const existing = this.#byKey.get(key);
      // The LATEST record for a key wins (a re-admission successor replaces
      // the mapping; supersession records keep the chain auditable).
      if (existing === undefined || (this.#records.get(existing)?.updatedAt ?? 0) <= rec.updatedAt) {
        this.#byKey.set(key, rec.admissionId);
      }
    }
    for (const c of Array.isArray(parsed.cancellations) ? parsed.cancellations : []) {
      if (isPlainObject(c)) this.#cancellations.set(String(c.admissionId), c as DelegationCancellationRecord);
    }
    for (const o of Array.isArray(parsed.outcomes) ? parsed.outcomes : []) {
      if (isPlainObject(o)) this.#outcomes.set(String(o.admissionId), o as DelegationOutcomeRecord);
    }
    for (const i of Array.isArray(parsed.interventions) ? parsed.interventions : []) {
      if (isPlainObject(i)) this.#interventions.push(i as InterventionRecord);
    }
    for (const s of Array.isArray(parsed.supersessions) ? parsed.supersessions : []) {
      if (isPlainObject(s)) this.#supersessions.push(s as DelegationSupersessionRecord);
    }
    // D-W01: the ADDITIVE binding sidecar (old store files WITHOUT it load
    // with an empty sidecar). A malformed sidecar entry is QUARANTINED,
    // never silently trusted (the same discipline as the records).
    for (const b of Array.isArray(parsed.accountingBindings) ? parsed.accountingBindings : []) {
      if (!isPlainObject(b)) { this.#quarantined += 1; continue; }
      const admissionId = b.admissionId;
      const err = typeof admissionId !== "string" || admissionId.length === 0
        ? "sidecar: admissionId missing"
        : bindingShapeError(b.binding);
      if (err) {
        this.#quarantined += 1;
        this.#audit("ordis.delegation.binding_quarantined", { admissionId: String(admissionId ?? "?"), reason: err });
        continue;
      }
      this.#accountingBindings.set(admissionId, b.binding as AuthoritativeAccountingBinding);
    }
    this.#audit("ordis.delegation.store_loaded", { records: this.#records.size, quarantined: this.#quarantined });
  }

  /** C-F06 discipline: a late-settling write AFTER STOPPED is SKIPPED
   *  (audited) — the ownership is never transferred while an old worker can
   *  still write (D-N13). */
  #persistIfAllowed(context: string): boolean {
    if (this.#shutdownState === "STOPPED") {
      this.#audit("ordis.delegation.write_skipped", { context, detail: "STOPPED — the late-settling write is SKIPPED (C-F06 pattern; nothing is fabricated)" });
      return false;
    }
    this.#persist();
    return true;
  }

  #persist(): void {
    try {
      const dir = dirname(this.#storeFile);
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      const file: AdmissionStoreFile = {
        schemaVersion: "ordis-delegation-store-v1",
        savedAt: this.#now(),
        admissions: [...this.#records.values()],
        cancellations: [...this.#cancellations.values()],
        interventions: this.#interventions,
        outcomes: [...this.#outcomes.values()],
        supersessions: this.#supersessions,
        accountingBindings: [...this.#accountingBindings.entries()].map(([admissionId, binding]) => ({
          admissionId,
          binding: this.#copyBinding(binding),
        })),
      };
      atomicWrite(this.#storeFile, JSON.stringify(file));
    } catch (err) {
      this.#audit("ordis.delegation.persist_failed", { error: String(err instanceof Error ? err.message : err) });
      throw err;
    }
  }

  #audit(kind: string, data: Record<string, unknown>): void {
    try { this.#opts.audit?.(kind, data); } catch { /* the audit sink must never break the discipline */ }
  }

  // ==========================================================================
  // Bounds / capacity (D-04c + CF-D05)
  // ==========================================================================

  get bounds(): OrdisBoundsConfig { return { ...this.#bounds }; }
  get providerConcurrency(): number | undefined { return this.#opts.providerConcurrency; }

  /** The delegated-work concurrency cap: the interactive reserve is NEVER
   *  consumed by delegated work (CF-D05 — actually exercisable), and a
   *  SERIAL provider is never promised simultaneous responses. */
  #delegatedCap(): number {
    // Ruling-2 (pre-build arbitration; FI-5): the interactive slot
    // reserve is taken from the EFFECTIVE provider capacity
    // (min(concurrencyLimit, providerConcurrency)): provider concurrency 4
    // with reserve 1 => 1 slot reserved for interactive, 3 for delegated.
    // The reserve is NEVER consumed by delegated work; a SERIAL provider
    // is never promised simultaneous responses (the floor of 1 keeps a lone
    // delegated mission runnable — interactive PRIORITY under a serial
    // provider is completed by the #pump deferral + the reservation yield,
    // NOT by a second scheduler).
    const reserve = this.#bounds.interactiveSlotReserve;
    const total = this.#inferenceCap();
    return Math.max(1, total - reserve);
  }

  /** The total inference concurrency (delegated + interactive): a SERIAL
   *  provider caps BOTH — an interactive cognitive request NEVER pretends
   *  to run simultaneously with a delegated inference it cannot. */
  #inferenceCap(): number {
    const pc = this.#opts.providerConcurrency;
    const cap = pc !== undefined && pc > 0 ? Math.min(this.#bounds.concurrencyLimit, pc) : this.#bounds.concurrencyLimit;
    return Math.max(1, cap);
  }

  #tryReserveDelegatedCapacity(): boolean {
    // Ruling-2 (FI-5): a NEW delegated admission NEVER systematically
    // subtracts the slot from an INTERACTIVE request already waiting — the
    // reservation YIELDS while one waits (its bounded wait => refusal
    // discipline is UNCHANGED). Existing reservation primitive ONLY — NO
    // second scheduler.
    if (this.#interactiveWaiting > 0) return false;
    if (this.#runningDelegated + this.#capacityReserved >= this.#delegatedCap()) return false;
    this.#capacityReserved += 1;
    return true;
  }

  #releaseCapacityReservation(): void {
    if (this.#capacityReserved > 0) this.#capacityReserved -= 1;
  }

  /** Bounded wait for a delegated capacity slot. Saturation => refusal
   *  (fail closed, audited) — NEVER a silent drop, NEVER an unbounded wait.
   *  This limit concerns the ADMISSION wait ONLY (CF-D05: it is NEVER an
   *  obligation to wait as long for a deterministic status request). */
  async #awaitDelegatedCapacity(waitLimitMs: number): Promise<boolean> {
    const deadline = this.#now() + waitLimitMs;
    for (;;) {
      if (this.#tryReserveDelegatedCapacity()) return true;
      if (this.#now() >= deadline) return false;
      await sleep(CAPACITY_POLL_MS);
    }
  }

  /** Pending governed delegations per principal (admissionLimit — CF-D05).
   *  A cancellation-requested admission is no longer pending (it will not
   *  run); UNRESOLVED/RESOLVED are terminal for the wait discipline. */
  #pendingForPrincipal(principalId: string): number {
    const superseded = new Set(this.#supersessions.map((s) => s.admissionId));
    let n = 0;
    for (const rec of this.#records.values()) {
      if (rec.principalId !== principalId) continue;
      if (rec.state === "RESOLVED" || rec.state === "UNRESOLVED") continue;
      if (superseded.has(rec.admissionId)) continue;
      if (this.#cancellations.has(rec.admissionId)) continue;
      n += 1;
    }
    return n;
  }

  // ==========================================================================
  // Internal record helpers
  // ==========================================================================

  #getByKey(principalId: string, idempotencyKey: string): DelegationAdmission | undefined {
    const id = this.#byKey.get(principalId + "\u0000" + idempotencyKey);
    return id === undefined ? undefined : this.#records.get(id);
  }

  /** Find a record by admissionId OR missionId (both are durable handles;
   *  possession authorizes NOTHING — every caller path scope-checks). */
  #findByHandle(handle: string): DelegationAdmission | undefined {
    const direct = this.#records.get(handle);
    if (direct) return direct;
    for (const rec of this.#records.values()) {
      if (rec.missionId === handle) return rec;
    }
    return undefined;
  }

  #scopeCheck(rec: DelegationAdmission, callerPrincipalId: string): string | null {
    return validateSupervisionScope(rec.missionRef, callerPrincipalId);
  }

  /** The FROZEN transition gate: EVERY state change goes through
   *  validateDelegationAdmissionTransition + validateDelegationAdmission;
   *  any other transition REFUSES (fail closed). */
  #transition(rec: DelegationAdmission, to: DelegationAdmissionState, mutate?: (r: DelegationAdmission) => void): string | null {
    const tErr = validateDelegationAdmissionTransition({ from: rec.state, to });
    if (tErr) return tErr;
    const next: DelegationAdmission = { ...rec, state: to, updatedAt: this.#now(), revision: rec.revision + 1 };
    if (mutate) mutate(next);
    // The MissionReference MIRRORS the admission state (frozen §2.5:
    // read-through, never divergent).
    next.missionRef = { ...next.missionRef, state: to, updatedAt: next.updatedAt };
    // CF-D01 evidence requirements are enforced by the FROZEN validator:
    // LAUNCH_CLAIMED requires the durable launchClaimedAt; MISSION_OPENED
    // requires the OBSERVED journalObservedAt — a transition that cannot
    // carry the evidence REFUSES.
    const vErr = validateDelegationAdmission(next);
    if (vErr) return vErr;
    this.#records.set(next.admissionId, next);
    return null;
  }

  #persistTransition(rec: DelegationAdmission, to: DelegationAdmissionState, context: string, mutate?: (r: DelegationAdmission) => void): string | null {
    const err = this.#transition(rec, to, mutate);
    if (err) {
      this.#audit("ordis.delegation.transition_refused", { admissionId: rec.admissionId, from: rec.state, to, reason: err });
      return err;
    }
    try {
      this.#persistIfAllowed(context);
    } catch (persistErr) {
      // The transition is in-memory only; a persistence failure FAILS
      // CLOSED: the record is rolled back to the pre-transition state.
      this.#records.set(rec.admissionId, rec);
      return "admission: the transition could not be persisted — refused (fail closed): " + String(persistErr instanceof Error ? persistErr.message : persistErr);
    }
    return null;
  }

  #recordIntervention(kind: InterventionRecord["kind"], rec: DelegationAdmission, detail: string): void {
    const record: InterventionRecord = {
      interventionId: "int-" + randomUUID(),
      admissionId: rec.admissionId,
      missionId: rec.missionId,
      kind,
      detail,
      createdAt: this.#now(),
    };
    this.#interventions.push(record);
    try { this.#opts.recordIntervention?.(record); } catch { /* best effort */ }
    this.#audit("ordis.delegation.intervention", { kind, admissionId: rec.admissionId, missionId: rec.missionId, detail });
  }

  /** A DEEP BY-VALUE copy of an admission record (D-W02a: every frozen
   *  field — conserved ceiling, ownerRef, reservedBudget, missionRef — is
   *  exposed BY VALUE to the seam; the caller can NEVER mutate the store). */
  #copyAdmission(rec: DelegationAdmission): DelegationAdmission {
    return {
      ...rec,
      authorityCeiling: [...rec.authorityCeiling],
      ownerRef: { ...rec.ownerRef },
      reservedBudget: { ...rec.reservedBudget },
      missionRef: { ...rec.missionRef },
    };
  }

  /** A DEEP BY-VALUE copy of an accounting binding (the effectsScope array
   *  is copied — the seam can NEVER mutate the sidecar through the proof). */
  #copyBinding(binding: AuthoritativeAccountingBinding): AuthoritativeAccountingBinding {
    return { ...binding, effectsScope: [...binding.effectsScope] };
  }

  /** Ruling-1 (pre-build arbitration, D001_PRE_FINAL_BUILD): FULL
   *  CF-D01 coverage at the retry boundary. The FROZEN
   *  delegationContentHash is PRESERVED (never unfrozen; it covers
   *  principalId + idempotencyKey + task + objectiveId ONLY) and this
   *  module-level layer carries the immutability of the runtime-assigned
   *  operational parameters:
   *    - agentBindingRef, authorityCeiling (set-equality), deadlineAt,
   *      reservedBudget (reservationId + envelopeRef) and
   *      accountingBinding — each explicitly provided => compared against
   *      the CONSERVED values;
   *    - ownerRef is NOT request-provided (host-derived, CF-D02) — it is
   *      covered by #ownerRefCoherence (re-resolution against the CURRENT
   *      host derivation); the principal-derived identity is covered by
   *      the frozen hash (principalId).
   *  An explicitly MODIFIED or INVALID parameter => a REFUSAL with a
   *  discriminating code — NEVER silently interpreted as
   *  absent/unchanged. An OMITTED optional parameter => the CONSERVED
   *  value governs (CF-D01 "same": the admission is IMMUTABLE and the
   *  runtime-assigned values are NEVER regenerated). */
  #operationalDivergence(existing: DelegationAdmission, req: DelegationRequest): { code: string; reason: string } | null {
    // ---- agentBindingRef (required upstream; shape-gated upstream) ----
    if (req.agentBindingRef !== undefined) {
      if (typeof req.agentBindingRef !== "string" || req.agentBindingRef.length === 0) {
        return { code: "d001_request_shape", reason: "agentBindingRef, when provided, must be a NON-EMPTY string — an INVALID value is a REFUSAL, never silently interpreted as absent" };
      }
      if (req.agentBindingRef !== existing.agentBindingRef) {
        return { code: "d001_idempotency_conflict", reason: "agentBindingRef " + req.agentBindingRef + " != conserved " + existing.agentBindingRef + " (the idempotency key is bound to the SAME content but the request MODIFIES an immutable operational parameter — the admission NEVER adopts new parameters)" };
      }
    }
    // ---- authorityCeiling (set-equality; non-array is shape-gated
    //      upstream; a CURRENT-authority variation is a SEPARATE,
    //      exclusively-restrictive revalidation — #authorityRevalidation) ----
    if (Array.isArray(req.authorityCeiling)) {
      const a = [...req.authorityCeiling].sort();
      const b = [...existing.authorityCeiling].sort();
      if (a.length !== b.length || a.some((x, i) => x !== b[i])) {
        return { code: "d001_idempotency_conflict", reason: "authorityCeiling [" + a.join(",") + "] != conserved [" + b.join(",") + "] (an explicit MODIFICATION of an immutable parameter => idempotency-conflict refusal; the current authority NEVER expands the conserved admission)" };
      }
    }
    // ---- deadlineAt ----
    if (req.deadlineAt !== undefined) {
      if (typeof req.deadlineAt !== "number" || !Number.isFinite(req.deadlineAt)) {
        return { code: "d001_deadline_invalid", reason: "deadlineAt " + String(req.deadlineAt) + " is not a finite number — an INVALID value is a REFUSAL, never silently interpreted as absent/unchanged" };
      }
      if (req.deadlineAt !== existing.deadlineAt) {
        return { code: "d001_idempotency_conflict", reason: "deadlineAt " + req.deadlineAt + " != conserved " + existing.deadlineAt + " (the ABSOLUTE deadline is NEVER renewed)" };
      }
    }
    // ---- reservedBudget.reservationId ----
    if (req.reservationId !== undefined) {
      if (typeof req.reservationId !== "string" || req.reservationId.length === 0) {
        return { code: "d001_request_shape", reason: "reservationId, when provided, must be a NON-EMPTY string — an INVALID value is a REFUSAL, never silently interpreted as absent" };
      }
      if (req.reservationId !== existing.reservedBudget.reservationId) {
        return { code: "d001_idempotency_conflict", reason: "reservationId " + req.reservationId + " != conserved " + existing.reservedBudget.reservationId + " (the reserved budget is NEVER extended)" };
      }
    }
    // ---- reservedBudget.envelopeRef ----
    if (req.envelopeRef !== undefined) {
      if (typeof req.envelopeRef !== "string" || req.envelopeRef.length === 0) {
        return { code: "d001_request_shape", reason: "envelopeRef, when provided, must be a NON-EMPTY string — an INVALID value is a REFUSAL, never silently interpreted as absent" };
      }
      if (existing.reservedBudget.envelopeRef === undefined) {
        return { code: "d001_idempotency_conflict", reason: "envelopeRef: the conserved admission carries NO envelopeRef — a retry CANNOT add one (CF-D01 immutability; the admission NEVER adopts new parameters)" };
      }
      if (req.envelopeRef !== existing.reservedBudget.envelopeRef) {
        return { code: "d001_idempotency_conflict", reason: "envelopeRef " + req.envelopeRef + " != conserved " + existing.reservedBudget.envelopeRef };
      }
    }
    // ---- accountingBinding (D-W01; NOT covered by the frozen hash —
    //      disclosed; INVALID => refusal, MODIFIED/added => conflict) ----
    if (req.accountingBinding !== undefined) {
      const bErr = bindingShapeError(req.accountingBinding);
      if (bErr) {
        return { code: "d001_accounting_binding_invalid", reason: "accountingBinding: " + bErr + " — an INVALID binding is a REFUSAL, never silently interpreted as absent" };
      }
      const retained = this.#accountingBindings.get(existing.admissionId);
      if (!retained) {
        return { code: "d001_idempotency_conflict", reason: "accountingBinding: the conserved admission carries NO accounting binding — a retry CANNOT add one (CF-D01 immutability; the binding is conserved at admission only)" };
      }
      const a = req.accountingBinding;
      const b = retained;
      if (a.schemaVersion !== b.schemaVersion || a.envelopeRef !== b.envelopeRef || a.reservationId !== b.reservationId || a.boundAt !== b.boundAt
        || a.effectsScope.length !== b.effectsScope.length || a.effectsScope.some((s, i) => s !== b.effectsScope[i])) {
        return { code: "d001_idempotency_conflict", reason: "accountingBinding divergence (envelopeRef / reservationId / effectsScope / boundAt must match the conserved binding exactly)" };
      }
    }
    return null;
  }

  /** Ruling-1(1): ownerRef is part of the CF-D01 immutable set but is NOT
   *  request-provided (host-derived, CF-D02) — the coverage is a COHERENCE
   *  re-verification: the CURRENT host resolution must deep-equal the
   *  conserved ownerRef. A mismatch (or an unreachable resolver) is a
   *  FAIL-CLOSED refusal: the record NEVER adopts a new identity and an
   *  unverifiable identity is NEVER trusted. */
  #ownerRefCoherence(existing: DelegationAdmission): string | null {
    if (!this.#opts.resolveOwnerRef) {
      return "the ownerRef resolution is NOT wired — the conserved ownerRef cannot be re-verified (CF-D02); FAILS CLOSED";
    }
    let fresh: DelegationOwnerRef | null | undefined;
    try {
      fresh = this.#opts.resolveOwnerRef(existing.principalId);
    } catch {
      fresh = null;
    }
    if (!fresh || !fresh.technicalPrincipalId || !fresh.logicalOwner) {
      return "the ownerRef could not be re-resolved for the host-derived principal (CF-D02); FAILS CLOSED";
    }
    if (fresh.technicalPrincipalId !== existing.ownerRef.technicalPrincipalId || fresh.logicalOwner !== existing.ownerRef.logicalOwner) {
      return "the conserved ownerRef (" + existing.ownerRef.technicalPrincipalId + " / " + existing.ownerRef.logicalOwner + ") does NOT match the CURRENT host resolution (" + fresh.technicalPrincipalId + " / " + fresh.logicalOwner + ") — the admission identity is INCOHERENT; FAILS CLOSED (CF-D01: the record NEVER adopts a new identity)";
    }
    return null;
  }

  /** Ruling-1(6): the CURRENT-AUTHORITY variation is DISTINCT from an
   *  explicit admission modification: the retry REVALIDATES the conserved
   *  ceiling against the CURRENT ceiling — EXCLUSIVELY RESTRICTIVE. A
   *  shrunk current ceiling that no longer contains the conserved one
   *  REFUSES (revoked authority is NEVER re-exercised); a grown current
   *  ceiling NEVER expands the conserved admission (the record is
   *  immutable; the launch-time intersection D-W02b caps the effective
   *  authority regardless). */
  #authorityRevalidation(existing: DelegationAdmission): { code: string; reason: string } | null {
    const currentCeiling = this.#opts.authorityCeilingFor(existing.principalId);
    if (currentCeiling === null || currentCeiling === undefined) {
      return { code: "d001_authority_unavailable", reason: "the current authority ceiling is unavailable — the retry FAILS CLOSED (D-01c; exclusively-restrictive revalidation)" };
    }
    for (const c of existing.authorityCeiling) {
      if (!currentCeiling.includes(c)) {
        return { code: "d001_authority_growth", reason: "the conserved authority ceiling is NOT contained in the CURRENT authority — the retry REFUSES (the current-authority variation is revalidated EXCLUSIVELY restrictively; revoked authority is NEVER re-exercised, D-01c)" };
      }
    }
    return null;
  }

  /** A DEFINITE launch refusal (prerequisites / authority): the record
   *  goes to UNRESOLVED with the refusalReason (the ONLY legal edge from
   *  LAUNCH_CLAIMED besides MISSION_OPENED — the mission NEVER reached
   *  the seam, so the journal cannot be known); the reason DISCRIMINATES
   *  a definite refusal from an uncertain launch (audited; fail closed). */
  #refuseLaunchDefinitively(rec: DelegationAdmission, reason: string): void {
    const cur = this.#records.get(rec.admissionId) ?? rec;
    const uErr = this.#persistTransition(cur, "UNRESOLVED", "launch.prerequisites_refused", (next) => {
      next.refusalReason = "the governed launch was DEFINITIVELY refused — " + reason + " (zero execution claimed; NO outcome fabricated)";
    });
    if (uErr) this.#recordIntervention("recovery_unresolved", cur, uErr);
    this.#audit("ordis.delegation.launch_refused", { admissionId: cur.admissionId, missionId: cur.missionId, reason, uncertain: false, definite: true });
  }

  // ==========================================================================
  // THE ADMISSION (D-04a — the persisted reference EXISTS before execution)
  // ==========================================================================

  /**
   * Governed delegation. Flow (SPEC §2.4 D-04a):
   *   1. validation (opt-in, host-derived principal, seams reachable,
   *      bounds, admissionLimit, aggregate ceiling — every refusal AUDITED);
   *   2. CF-D01 idempotency classification (same => the SAME admission;
   *      conflict => REFUSE; different-principal => no sharing);
   *   3. bounded capacity wait (waitLimitMs; saturation => refusal);
   *   4. PERSIST the admission (REQUESTED -> ACCEPTED_NOT_STARTED) — a
   *      persistence failure means the delegation NEVER happened (explicit
   *      retry only);
   *   5. return the MissionReference — BEFORE any execution (D-N08);
   *   6. queue the execution; the pump runs it through the INJECTED
   *      governed launch seam ONLY (no second path; fail closed when the
   *      seam is unreachable).
   */
  async delegate(req: DelegationRequest): Promise<DelegationResult<MissionReference>> {
    const refuse = (code: string, reason: string): DelegationResult<MissionReference> => {
      this.#audit("ordis.delegation.admission_refused", { code, reason, principalId: req?.principalId ?? null, idempotencyKey: req?.idempotencyKey ?? null });
      return { ok: false, code, reason };
    };
    if (!this.#opts.enabled) return refuse("d001_opt_in_off", "the governed delegation is behind the development opt-in — OFF: the mutator refuses (bit-identical baseline behaviour)");
    if (this.#shutdownState !== "RUNNING") {
      return refuse("d001_shutdown", "the gateway is " + this.#shutdownState + " — NO new admission (C-F06 quiescent shutdown discipline; the unresolved work is durably persisted)");
    }
    if (!req || typeof req !== "object") return refuse("d001_request_shape", "the delegation request must be an object");
    // Host-derived principal: the gateway resolves the AuthCtx and passes
    // it HERE; a caller-supplied string NEVER authorizes anything (D-01d).
    if (!req.principalId || typeof req.principalId !== "string") return refuse("d001_principal_required", "principalId is required and must be HOST-DERIVED (AuthCtx)");
    if (!req.idempotencyKey || typeof req.idempotencyKey !== "string") return refuse("d001_idempotency_key_required", "idempotencyKey is required (CF-D01)");
    if (!req.task || typeof req.task !== "string") return refuse("d001_task_required", "the original task is required (CF-D01: conserved, never reconstructed)");
    if (req.objectiveId !== undefined && (typeof req.objectiveId !== "string" || req.objectiveId.length === 0)) {
      return refuse("d001_request_shape", "objectiveId, when provided, must be a NON-EMPTY string — an INVALID value is a REFUSAL, never silently interpreted as absent (ruling: invalid => refusal)");
    }
    if (!req.agentBindingRef || typeof req.agentBindingRef !== "string") return refuse("d001_agent_binding_required", "agentBindingRef is required (CF-D01: the GovernedAgentBinding ref is conserved)");
    if (!Array.isArray(req.authorityCeiling)) return refuse("d001_authority_ceiling_required", "authorityCeiling is required (the host-computed AU-5 intersection source — D-01c)");
    if (!this.#opts.assistantId) return refuse("d001_identity_absent", "the assistant identity is absent — the governed delegation path FAILS CLOSED (never auto-created from a caller string)");

    // ---- CF-D01 idempotency FIRST (REV-D-001-04 F-2 ORDER FIX): the retry
    //      is classified BEFORE any capacity/limit/aggregate check and
    //      BEFORE any new agent/session/reservation is created — a same-key
    //      retry under SATURATION or over a TERMINAL admission returns the
    //      EXISTING admission (never a capacity refusal, never a second
    //      launch; arbitrated). ----
    const contentHash = delegationContentHash({
      principalId: req.principalId,
      idempotencyKey: req.idempotencyKey,
      task: req.task,
      ...(req.objectiveId !== undefined ? { objectiveId: req.objectiveId } : {}),
    });
    const existing = this.#getByKey(req.principalId, req.idempotencyKey);
    if (existing) {
      const cls = classifyAdmissionRetry(existing, {
        principalId: req.principalId,
        idempotencyKey: req.idempotencyKey,
        contentHash,
      });
      if (cls === "conflict") {
        return refuse("d001_idempotency_conflict", "the idempotency key is already bound to DIFFERENT content for this principal — REFUSE idempotency conflict (CF-D01: the admission is IMMUTABLE)");
      }
      if (cls === "different-principal") {
        // No sharing: this principal's admission is INDEPENDENT (the
        // composite key scopes the index; a global collision never merges
        // two principals' admissions).
        this.#audit("ordis.delegation.retry_different_principal", { admissionId: existing.admissionId, detail: "no sharing — a separate admission is created for this principal" });
      } else {
        // "same": return the SAME admission — NEVER a second Minion or a
        // new mission (CF-D01 / D-N09). The operational-parameter
        // divergence verification FIRST: the FROZEN delegationContentHash
        // covers principalId + idempotencyKey + task + objectiveId ONLY,
        // while the CF-D01 immutable set ALSO includes ownerRef /
        // agentBindingRef / authorityCeiling / deadlineAt / reservedBudget
        // (GAP REPORTED to the lead — hash semantics are NEVER silently
        // changed; the module verifies the explicitly provided operational
        // parameters against the CONSERVED values and refuses a divergence
        // as an idempotency conflict — the conserved admission NEVER adopts
        // new parameters).
        const div = this.#operationalDivergence(existing, req);
        if (div) {
          return refuse(div.code, div.reason);
        }
        // Ruling-1(1)+(6): ownerRef coherence (re-resolved against the
        // CURRENT host derivation — CF-D02) + the CURRENT-authority
        // revalidation (EXCLUSIVELY restrictive). Runtime-assigned values
        // are NEVER regenerated here: the conserved admission is returned
        // BY VALUE (CF-D01 "same" — idempotent reuse of the persisted
        // admission; NO new agent/session/reservation is created).
        const ownerErr = this.#ownerRefCoherence(existing);
        if (ownerErr) return refuse("d001_owner_ref_incoherent", ownerErr);
        const authErr = this.#authorityRevalidation(existing);
        if (authErr) return refuse(authErr.code, authErr.reason);
        if (existing.state === "REQUESTED") {
          // A durable-but-incomplete admission (crash between the REQUESTED
          // persist and the acceptance): the EXPLICIT retry completes it
          // (the crash-window table row 1 — explicit retry only). The
          // completion path revalidates CONSERVATIVELY (seam reachability,
          // current authority, deadline freshness) — NEVER auto-relaunch.
          if (!this.#opts.governedLaunch) {
            return refuse("d001_durable_seam_unreachable", "the governed launch seam is NOT wired — an incomplete admission cannot be completed through a legacy path (b3-6 discipline; FAILS CLOSED)");
          }
          const curCeiling = this.#opts.authorityCeilingFor(existing.principalId);
          if (curCeiling === null || curCeiling === undefined) {
            return refuse("d001_authority_unavailable", "the current authority ceiling is unavailable — the completion FAILS CLOSED (D-01c)");
          }
          for (const c of existing.authorityCeiling) {
            if (!curCeiling.includes(c)) {
              return refuse("d001_authority_growth", "the conserved authority ceiling is NOT contained in the CURRENT authority — the completion REFUSES (no implicit authority delegation, D-N02)");
            }
          }
          if (!(existing.deadlineAt > this.#now())) {
            return refuse("d001_deadline_expired", "the conserved ABSOLUTE deadline has passed — the completion REFUSES (the deadline is NEVER renewed; D-05a)");
          }
          const err = this.#persistTransition(existing, "ACCEPTED_NOT_STARTED", "delegate.retry_completes_incomplete");
          if (err) return refuse("d001_admission_incomplete", err);
          const completed = this.#records.get(existing.admissionId)!;
          this.#audit("ordis.delegation.retry_completed_incomplete", { admissionId: completed.admissionId, missionId: completed.missionId });
          this.#enqueue(completed);
          return { ok: true, value: { ...completed.missionRef } };
        }
        this.#audit("ordis.delegation.retry_same", { admissionId: existing.admissionId, missionId: existing.missionId, state: existing.state });
        return { ok: true, value: { ...existing.missionRef } };
      }
    }

    // ---- NEW admission (only after the retry classification found NO
    //      existing admission for this principal+key): the FULL validation
    //      chain. ----
    // ---- the governed seams must be reachable (D-N07 / b3-6 discipline) ----
    if (!this.#opts.governedLaunch) return refuse("d001_durable_seam_unreachable", "the governed launch seam is NOT wired — a governed delegation that cannot reach the B-003 durable seam FAILS CLOSED (b3-6_minion_path_excluded discipline; no legacy spawn, no automatic_legacy_fallback)");
    if (!this.#opts.observeJournal) return refuse("d001_journal_probe_unreachable", "the authoritative journal observation is NOT wired — MISSION_OPENED can never be established; FAILS CLOSED");
    if (!this.#opts.observeEvidence) return refuse("d001_evidence_probe_unreachable", "the evidence probe is NOT wired — RESOLVED can never be derived from evidence; FAILS CLOSED");
    if (!this.#opts.resolveOwnerRef) return refuse("d001_owner_ref_unreachable", "the ownerRef resolution is NOT wired (CF-D02); FAILS CLOSED");
    const ownerRef = this.#opts.resolveOwnerRef(req.principalId);
    if (!ownerRef || !ownerRef.technicalPrincipalId || !ownerRef.logicalOwner) {
      return refuse("d001_owner_ref_unresolvable", "the ownerRef could not be resolved for the host-derived principal (CF-D02: technical principal + logical owner); FAILS CLOSED");
    }
    // ---- current authority (D-01c: no growth; the ceiling is revalidated) ----
    const currentCeiling = this.#opts.authorityCeilingFor(req.principalId);
    if (currentCeiling === null || currentCeiling === undefined) {
      return refuse("d001_authority_unavailable", "the current authority ceiling is unavailable — the delegation FAILS CLOSED (D-01c)");
    }
    for (const c of req.authorityCeiling) {
      if (!currentCeiling.includes(c)) {
        return refuse("d001_authority_growth", "the requested authority ceiling is NOT contained in the CURRENT authority — refuse (no implicit authority delegation, D-N02)");
      }
    }
    // ---- D-W01 (REV-D-001-04): an objective-bound delegation is LEGAL
    //      ONLY with the C-001 envelope + reservation wiring (the lead's
    //      authorized additive DelegationRequest extension in
    //      ordis-contracts.ts — reusing the EXISTING reservation / mutative
    //      claim / PO-10 / PO-11 / inference seams). Until that wiring is
    //      completed and wired by the lead, the CONSERVATIVE refusal of
    //      unfundable missions stands (fail closed; PO-11: an
    //      objective-bound mutation requires the authoritative
    //      proposedEffects binding). ----
    if (req.objectiveId !== undefined && this.#opts.objectiveFundingWired !== true) {
      return refuse("d001_objective_unfundable", "objective-bound delegation: the C-001 envelope + reservation funding wiring is NOT complete — the conservative refusal stands (fail closed; NO launch without authoritative funding; PO-11 / D-W01)");
    }
    // ---- D-W01 (AUTHORIZED additive extension): the authoritative
    //      accounting binding — SHAPE-verified at ADMISSION (fail closed
    //      on a malformed binding); the EXISTENCE verification (envelope +
    //      reservation) belongs to the seam's frozen validateAccountingBinding.
    //      The FROZEN DelegationAdmission contract is UNCHANGED: the
    //      binding rides the module-side durable sidecar + the launch
    //      proof, NEVER the admission record. ----
    if (req.accountingBinding !== undefined) {
      const bErr = bindingShapeError(req.accountingBinding);
      if (bErr) return refuse("d001_accounting_binding_invalid", "the authoritative accounting binding is malformed — " + bErr + " (fail closed at admission; the seam re-verifies via the frozen validateAccountingBinding)");
    }
    // ---- bounds: per-principal admissionLimit (CF-D05) ----
    if (this.#pendingForPrincipal(req.principalId) >= this.#bounds.admissionLimit) {
      return refuse("d001_admission_limit", "the principal already has " + this.#bounds.admissionLimit + " pending governed delegations (admissionLimit — CF-D05); refuse (fail closed, never a silent drop)");
    }
    // ---- absolute deadline ----
    const now = this.#now();
    const deadlineAt = typeof req.deadlineAt === "number" && Number.isFinite(req.deadlineAt)
      ? req.deadlineAt
      : now + (this.#opts.defaultDeadlineMs ?? DEFAULT_DEADLINE_MS);
    if (!(deadlineAt > now)) return refuse("d001_deadline_invalid", "the mission deadline must be ABSOLUTE and in the future — refused (fail closed)");

    // ---- aggregate ceiling (the EXISTING machinery — consulted, never
    //      re-implemented; monotonic, never re-credited — D-N13) ----
    const reservationId = req.reservationId && typeof req.reservationId === "string"
      ? req.reservationId
      : "res-" + randomUUID();
    if (req.accountingBinding !== undefined && req.accountingBinding.reservationId !== reservationId) {
      return refuse("d001_accounting_binding_invalid", "the accounting binding references reservationId " + req.accountingBinding.reservationId + " but the admission's conserved reservation is " + reservationId + " — the binding must reference the SAME mutative claim identity (fail closed; NO second reservation, NO silent switch)");
    }
    const provisional: DelegationAdmission = {
      schemaVersion: "delegation-admission-v1",
      admissionId: "adm-" + randomUUID(),
      idempotencyKey: req.idempotencyKey,
      principalId: req.principalId,
      assistantId: this.#opts.assistantId,
      contentHash,
      missionId: "msn-" + randomUUID(),
      state: "REQUESTED",
      originalTask: req.task,
      ownerRef,
      agentBindingRef: req.agentBindingRef,
      authorityCeiling: req.authorityCeiling,
      deadlineAt,
      reservedBudget: {
        reservationId,
        ...(req.envelopeRef !== undefined ? { envelopeRef: req.envelopeRef } : {}),
      },
      missionRef: {
        schemaVersion: "mission-reference-v1",
        missionId: "msn-" + randomUUID(), // replaced below (must equal admission.missionId)
        admissionId: "adm-" + randomUUID(), // replaced below
        ownerPrincipalId: req.principalId,
        ...(req.objectiveId !== undefined ? { objectiveId: req.objectiveId } : {}),
        state: "REQUESTED",
        createdAt: now,
        updatedAt: now,
      },
      revision: 0,
      createdAt: now,
      updatedAt: now,
    };
    // Stabilise the identities (the reference MUST carry the SAME missionId
    // and admissionId as the record — the frozen validator enforces it).
    provisional.admissionId = "adm-" + randomUUID();
    provisional.missionRef.admissionId = provisional.admissionId;
    provisional.missionRef.missionId = provisional.missionId;
    if (this.#opts.aggregateCheck) {
      const agg = this.#opts.aggregateCheck(req.principalId, provisional);
      if (!agg.ok) return refuse("d001_aggregate_ceiling", agg.reason);
    }

    // ---- bounded capacity wait (D-04c: saturation => refusal) ----
    const hasCapacity = await this.#awaitDelegatedCapacity(this.#bounds.waitLimitMs);
    if (!hasCapacity) {
      this.#releaseCapacityReservation();
      return refuse("d001_admission_wait_limit", "the delegated admission wait limit (" + this.#bounds.waitLimitMs + "ms) expired under saturation — REFUSE with an audited reason (fail closed, never a silent drop; D-04c/CF-D05)");
    }

    // ---- PERSIST the admission BEFORE any execution (D-04a; D-N08) ----
    // A failure here means the delegation NEVER happened: the caller
    // retries EXPLICITLY (crash-window row 1).
    try {
      this.#records.set(provisional.admissionId, provisional);
      if (req.accountingBinding !== undefined) {
        // D-W01: the binding rides the ADDITIVE sidecar (durably persisted
        // WITH the record; the FROZEN admission record is UNCHANGED).
        this.#accountingBindings.set(provisional.admissionId, this.#copyBinding(req.accountingBinding));
      }
      this.#byKey.set(provisional.principalId + "\u0000" + provisional.idempotencyKey, provisional.admissionId);
      this.#persist();
    } catch (err) {
      this.#records.delete(provisional.admissionId);
      this.#accountingBindings.delete(provisional.admissionId);
      this.#byKey.delete(provisional.principalId + "\u0000" + provisional.idempotencyKey);
      this.#releaseCapacityReservation();
      return refuse("d001_persistence_failed", "the admission record could not be persisted — the delegation NEVER happened (explicit retry only; crash window D-04b row 1): " + String(err instanceof Error ? err.message : err));
    }
    // ---- REQUESTED -> ACCEPTED_NOT_STARTED (the frozen transition; the
    //      authority/budget/objective verification happened above) ----
    const tErr = this.#persistTransition(provisional, "ACCEPTED_NOT_STARTED", "delegate.accept");
    if (tErr) {
      // The record is durable but the acceptance could not complete: it is
      // recoverable (recover() lists it as incomplete; an explicit retry
      // with the SAME key+content completes it).
      this.#releaseCapacityReservation();
      return refuse("d001_acceptance_failed", tErr);
    }
    const accepted = this.#records.get(provisional.admissionId)!;
    this.#audit("ordis.delegation.admitted", {
      admissionId: accepted.admissionId,
      missionId: accepted.missionId,
      principalId: accepted.principalId,
      contentHash,
      deadlineAt,
      reservationId,
    });
    // ---- the reference is returned BEFORE execution (D-CE-2) ----
    const reference: MissionReference = { ...accepted.missionRef };
    // ---- queue the execution (the pump runs it through the governed
    //      seam ONLY; the void here is EXECUTION, not admission — the
    //      durable record + reference already exist — D-N08) ----
    this.#enqueue(accepted);
    return { ok: true, value: reference };
  }

  // ==========================================================================
  // Execution queue + the governed launch pump (ADMISSION/EXECUTION
  // SEPARATION — the additive seam; NO second execution path)
  // ==========================================================================

  #enqueue(rec: DelegationAdmission): void {
    if (this.#queue.includes(rec.admissionId)) return;
    this.#queue.push(rec.admissionId);
    this.#pump();
  }

  #pump(): void {
    // Ruling-2 (FI-5): while an INTERACTIVE request is WAITING, the pump
    // defers NEW delegated launches — the NEXT AVAILABLE slot goes to the
    // interactive request. NO forced preemption: the in-flight delegated
    // missions keep their slots and run to settlement. Existing-primitive
    // coordination ONLY — NO second scheduler.
    // D-W03-R (P0): the pump enforces the TOTAL inference budget
    // SIMULTANEOUSLY — N_delegated + N_interactive <= #inferenceCap()
    // (the effective provider capacity), NOT only the delegated-worker
    // limit: a NEW delegated launch NEVER takes the slot of an
    // ALREADY-RUNNING interactive request under ANY provider shape
    // (including a SERIAL provider — together with the WAITING deferral
    // above this is the COMPLETE coordination of the EXISTING
    // primitives: #runningDelegated / #runningInteractive / #queue /
    // #interactiveWaiting / #capacityReserved). NO second scheduler;
    // NO forced preemption — in-flight delegated inference keeps its
    // slot and runs to settlement.
    while (this.#runningDelegated < this.#delegatedCap()
      && this.#runningDelegated + this.#runningInteractive < this.#inferenceCap()
      && this.#queue.length > 0
      && this.#interactiveWaiting === 0) {
      const admissionId = this.#queue.shift()!;
      const rec = this.#records.get(admissionId);
      if (!rec) continue;
      // A cancelled / no-longer-accepted record NEVER runs.
      if (this.#cancellations.has(rec.admissionId)) continue;
      if (rec.state !== "ACCEPTED_NOT_STARTED") continue;
      if (this.#running.has(rec.admissionId)) continue;
      // The capacity reservation is consumed by the launch.
      if (this.#capacityReserved > 0) this.#capacityReserved -= 1;
      this.#runningDelegated += 1;
      void this.#runAdmission(rec).finally(() => {
        this.#runningDelegated -= 1;
        this.#pump();
        this.#notifyDrain();
      });
    }
  }

  /** Run ONE admission through the GOVERNED launch seam. The unmanaged
   *  AgentRuntime #run loop is LEGACY ONLY and is NEVER invoked here
   *  (D-N07); the seam is injected by the lead and routes to the EXISTING
   *  governed path (presence routing -> MissionLaunchReservation ->
   *  durable kernel -> chat() WITH the per-invocation durable hook). */
  async #runAdmission(rec: DelegationAdmission): Promise<void> {
    const ac = new AbortController();
    this.#running.set(rec.admissionId, { ac, startedAt: this.#now() });
    // ---- LAUNCH_CLAIMED: exclusive ownership persisted BEFORE start
    //      (CF-D01: the durable launchClaimedAt is REQUIRED — a claim that
    //      cannot be persisted NEVER starts the mission). ----
    const claimErr = this.#persistTransition(rec, "LAUNCH_CLAIMED", "launch.claim", (next) => {
      next.launchClaimedAt = this.#now();
    });
    if (claimErr) {
      // The claim is NOT durable => the mission NEVER started (fail
      // closed). The record stays ACCEPTED_NOT_STARTED (re-admission per
      // policy; NEVER auto-relaunch).
      this.#recordIntervention("incomplete_admission", rec, "the launch claim could not be persisted — the mission NEVER started (fail closed; re-admission per policy only): " + claimErr);
      this.#running.delete(rec.admissionId);
      return;
    }
    const claimed = this.#records.get(rec.admissionId)!;
    this.#audit("ordis.delegation.launch_claimed", { admissionId: claimed.admissionId, missionId: claimed.missionId, launchClaimedAt: claimed.launchClaimedAt });
    // ---- D-W02c (REV-D-001-04): the launch REQUIRES a valid admission +
    //      the EXCLUSIVE durable claim + a VERIFIABLE reservation — the
    //      module gates EVERY launch through the PURE prerequisites BEFORE
    //      the seam is called: NO trust in the seam caller. ----
    const preErr = validateLaunchPrerequisites(claimed, this.#now());
    if (preErr) {
      this.#refuseLaunchDefinitively(claimed, "launch prerequisites failed: " + preErr + " (the mission NEVER reached the seam; zero execution claimed)");
      this.#running.delete(rec.admissionId);
      return;
    }
    // ---- D-W02b: A_launch = A_admission INTERSECT A_current — SHRINK
    //      ONLY, NEVER EXPAND. The conserved original ceiling is NEVER
    //      exceeded; an unavailable current authority or an EMPTY
    //      intersection refuses the launch (fail closed; AU-5/D-01c). ----
    const currentCeiling = this.#opts.authorityCeilingFor(claimed.principalId);
    if (currentCeiling === null || currentCeiling === undefined) {
      this.#refuseLaunchDefinitively(claimed, "the CURRENT authority ceiling is unavailable at launch time — the launch REFUSES (fail closed; D-W02b)");
      this.#running.delete(rec.admissionId);
      return;
    }
    const launchCeiling = computeLaunchAuthority(claimed.authorityCeiling, currentCeiling);
    if (launchCeiling.length === 0) {
      this.#refuseLaunchDefinitively(claimed, "A_launch = A_admission ∩ A_current is EMPTY — nothing is authorized (the launch REFUSES; the conserved ceiling is NEVER expanded, D-W02b/D-01c)");
      this.#running.delete(rec.admissionId);
      return;
    }
    // D-W01: the conserved accounting binding (if any) is carried BY VALUE
    // into the launch proof (the FROZEN admission record is UNCHANGED).
    const retainedBinding = this.#accountingBindings.get(claimed.admissionId);
    // Ruling-1(5): a RECOVERED objective-bound record REQUIRES a present +
    // coherent accountingBinding — MISSING/INCOHERENT (sidecar
    // loss/quarantine/corruption) FAILS CLOSED at the launch boundary: the
    // mission NEVER reaches the seam unfunded. A FRESH in-process
    // admission stays permissive ("wired => legal" — the seam's
    // validateAccountingBinding is the funding authority there). Task-only
    // admissions need no binding.
    if (claimed.missionRef.objectiveId !== undefined && this.#recoveredAdmissionIds.has(claimed.admissionId)) {
      const bErr = retainedBinding === undefined
        ? "MISSING (sidecar entry absent — loss/quarantine/corruption)"
        : bindingShapeError(retainedBinding);
      if (bErr) {
        this.#refuseLaunchDefinitively(claimed, "objective-bound admission with " + bErr + " accountingBinding — FAILS CLOSED (D-W01: no unfunded launch; zero execution claimed)");
        this.#running.delete(rec.admissionId);
        return;
      }
    }
    let out: GovernedLaunchResult;
    try {
      // The hook receives the PERSISTED admission BY VALUE (CF-D01: the
      // worker NEVER reconstructs originalTask/ownerRef/authorityCeiling/
      // deadlineAt/reservedBudget from a new model proposal) + the
      // VERIFIABLE launch proof (D-W02: exclusive claim + reservation +
      // the SHRUNK launch ceiling).
      out = await this.#opts.governedLaunch!(this.#copyAdmission(claimed), {
        signal: ac.signal,
        launchProof: {
          admissionId: claimed.admissionId,
          missionId: claimed.missionId,
          contentHash: claimed.contentHash,
          ...(retainedBinding !== undefined ? { accountingBinding: this.#copyBinding(retainedBinding) } : {}),
          launchClaimedAt: claimed.launchClaimedAt as number,
          reservationId: claimed.reservedBudget.reservationId,
          launchCeiling,
          originalAuthorityCeiling: [...claimed.authorityCeiling],
          deadlineAt: claimed.deadlineAt,
        },
      });
    } catch (err) {
      // An exception from the seam is UNCERTAIN (the mission may or may
      // not have opened): UNRESOLVED + intervention (EI-8(c)), NEVER
      // re-fired, NEVER a substitute.
      const cur = this.#records.get(rec.admissionId);
      if (cur) {
        const uErr = this.#persistTransition(cur, "UNRESOLVED", "launch.seam_exception", (next) => {
          next.refusalReason = "the governed launch seam threw — the launch is UNCERTAIN (EI-8(c): intervention, never re-fired): " + String(err instanceof Error ? err.message : err);
        });
        if (uErr) this.#recordIntervention("uncertain_launch", cur, uErr);
        else this.#recordIntervention("uncertain_launch", cur, "the governed launch seam threw — uncertain launch; intervention required (EI-8(c))");
      }
      this.#running.delete(rec.admissionId);
      return;
    }
    this.#running.delete(rec.admissionId);
    const cur = this.#records.get(rec.admissionId);
    if (!cur) return;
    // ---- the cancellation may have interrupted the work cooperatively ----
    const cancelled = this.#cancellations.get(cur.admissionId);
    if (out.ok) {
      // ---- MISSION_OPENED requires the OBSERVED journal (the B-003 is
      //      THE authoritative source — never inferred from absence) ----
      const obs = this.#opts.observeJournal!(cur.missionId);
      if (obs.kind === "known") {
        const oErr = this.#persistTransition(cur, "MISSION_OPENED", "launch.journal_observed", (next) => {
          next.journalObservedAt = obs.observedAt;
          next.missionRef = { ...next.missionRef, journalRef: cur.missionId };
        });
        if (oErr) {
          this.#recordIntervention("recovery_unresolved", cur, oErr);
          return;
        }
        this.#audit("ordis.delegation.mission_opened", { admissionId: cur.admissionId, missionId: cur.missionId, journalObservedAt: obs.observedAt });
        // ---- RESOLVED requires a VERIFIED outcome from EVIDENCE (never
        //      fabricated; synthetic_success_evidence FORBIDDEN) ----
        this.#deriveOutcome(cur.admissionId);
        return;
      }
      if (obs.kind === "unreadable") {
        // UNKNOWN_NOT_ABSENT: an unreadable journal NEVER reads as
        // "absent" — fail closed to UNRESOLVED (EI-8(c)).
        const uErr = this.#persistTransition(cur, "UNRESOLVED", "launch.journal_unreadable", (next) => {
          next.refusalReason = "the journal is UNREADABLE — UNKNOWN_NOT_ABSENT: the launch outcome is UNCERTAIN (EI-8(c): intervention; an unreadable journal NEVER means 'absent')";
        });
        if (uErr) this.#recordIntervention("unreadable_journal", cur, uErr);
        else this.#recordIntervention("unreadable_journal", cur, "claimed launch + UNREADABLE journal => UNRESOLVED; intervention required");
        return;
      }
      // claimed + DEFINITELY absent journal => UNRESOLVED, NO relaunch
      // (CF-D01: claimed+absent journal => UNRESOLVED, no relaunch).
      const uErr = this.#persistTransition(cur, "UNRESOLVED", "launch.journal_absent", (next) => {
        next.refusalReason = "launch claimed but the journal is ABSENT — the launch is UNCERTAIN (EI-8(c): intervention; NEVER re-fired, automatic_resume FORBIDDEN)";
      });
      if (uErr) this.#recordIntervention("uncertain_launch", cur, uErr);
      else this.#recordIntervention("uncertain_launch", cur, "claimed launch + absent journal => UNRESOLVED; intervention required (never re-fired)");
      return;
    }
    // ---- the seam refused / the work was interrupted ----
    if (out.uncertain === true) {
      const uErr = this.#persistTransition(cur, "UNRESOLVED", "launch.uncertain", (next) => {
        next.refusalReason = "the governed launch is UNCERTAIN — " + String(out.reason ?? "no reason given") + " (EI-8(c): intervention, never re-fired)";
      });
      if (uErr) this.#recordIntervention("uncertain_launch", cur, uErr);
      else this.#recordIntervention("uncertain_launch", cur, "uncertain launch; intervention required");
      return;
    }
    // A DEFINITE refusal: probe the AUTHORITATIVE journal FIRST — if the
    // mission DID open (the interruption landed after the open), the
    // truthful state is MISSION_OPENED (NO outcome fabricated; the record
    // stays open for recovery/supervision). The frozen state machine has
    // NO "rejected" state — when the journal is absent the refusal is
    // recorded (refusalReason) and the record goes to UNRESOLVED (the
    // ONLY legal edge from LAUNCH_CLAIMED besides MISSION_OPENED). The
    // refusalReason DISCRIMINATES a definite refusal from an uncertain
    // launch (see the report to the lead).
    const refusalObs = this.#opts.observeJournal!(cur.missionId);
    if (refusalObs.kind === "known") {
      const oErr = this.#persistTransition(cur, "MISSION_OPENED", "launch.journal_observed_after_refusal", (next) => {
        next.journalObservedAt = refusalObs.observedAt;
        next.missionRef = { ...next.missionRef, journalRef: cur.missionId };
      });
      if (oErr) {
        this.#recordIntervention("recovery_unresolved", cur, oErr);
        return;
      }
      this.#audit("ordis.delegation.launch_refused_but_opened", {
        admissionId: cur.admissionId,
        missionId: cur.missionId,
        reason: out.reason ?? null,
        detail: "the governed work was interrupted/refused AFTER the mission opened — the journal is AUTHORITATIVE: MISSION_OPENED, NO outcome fabricated (D-05a)",
      });
      return;
    }
    const cancelledNote = cancelled !== undefined && ac.signal.aborted
      ? " (cancellation requested — cooperative interruption observed)"
      : "";
    const uErr = this.#persistTransition(cur, "UNRESOLVED", "launch.definite_refusal", (next) => {
      next.refusalReason = "the governed launch was DEFINITIVELY refused — " + String(out.reason ?? "no reason given") + cancelledNote + " (zero execution claimed; NO outcome fabricated)";
    });
    if (uErr) this.#recordIntervention("recovery_unresolved", cur, uErr);
    this.#audit("ordis.delegation.launch_refused", { admissionId: cur.admissionId, missionId: cur.missionId, reason: out.reason ?? null, uncertain: false });
  }

  /** Derive the RESOLVED outcome from the AUTHORITATIVE evidence (the
   *  journal/contributions probe) — an open/unreadable observation NEVER
   *  fabricates an outcome (the record stays MISSION_OPENED for recovery). */
  #deriveOutcome(admissionId: string): void {
    const rec = this.#records.get(admissionId);
    if (!rec || rec.state !== "MISSION_OPENED") return;
    const ev = this.#opts.observeEvidence!({ ...rec });
    if (ev.kind === "terminal") {
      const tErr = this.#persistTransition(rec, "RESOLVED", "outcome.derived");
      if (tErr) {
        this.#recordIntervention("recovery_unresolved", rec, tErr);
        return;
      }
      this.#outcomes.set(admissionId, {
        admissionId,
        missionId: rec.missionId,
        outcome: ev.outcome,
        evidenceRefs: ev.evidenceRefs,
        observedAt: ev.observedAt,
      });
      try { this.#persistIfAllowed("outcome.recorded"); } catch { /* the admission state is already durable */ }
      this.#audit("ordis.delegation.resolved", { admissionId, missionId: rec.missionId, outcome: ev.outcome, evidenceRefs: ev.evidenceRefs });
      return;
    }
    // open / unreadable => the mission stays MISSION_OPENED (authoritative
    // observation; NO automatic resume — the recovery sweep / supervision
    // owns it). The uncertainty is REPORTED, never smoothed.
    this.#audit("ordis.delegation.outcome_pending", { admissionId, missionId: rec.missionId, evidence: ev.kind });
  }

  // ==========================================================================
  // Re-admission (D-04b row 2 / D-05a row 1 — policy-driven ONLY)
  // ==========================================================================

  /**
   * Re-admit ACCEPTED_NOT_STARTED work (accepted-but-never-started): a
   * NEW admission record carrying the SAME missionId (the frozen
   * validator's re-admission rule), gated by validateReAdmission — the
   * CURRENT authority is revalidated, the ABSOLUTE deadline is NEVER
   * renewed and the reserved budget is NEVER extended. This is an EXPLICIT
   * policy action: recover() NEVER calls it (NEVER auto-relaunch).
   */
  reAdmit(admissionId: string, callerPrincipalId: string): DelegationResult<MissionReference> {
    const refuse = (code: string, reason: string): DelegationResult<MissionReference> => {
      this.#audit("ordis.delegation.readmit_refused", { admissionId, code, reason });
      return { ok: false, code, reason };
    };
    if (!this.#opts.enabled) return refuse("d001_opt_in_off", "the governed delegation is behind the development opt-in — OFF");
    if (this.#shutdownState !== "RUNNING") return refuse("d001_shutdown", "the gateway is " + this.#shutdownState + " — NO new admission");
    const rec = this.#findByHandle(admissionId);
    if (!rec) return refuse("d001_not_found", "no admission record for " + admissionId);
    const scopeErr = this.#scopeCheck(rec, callerPrincipalId);
    if (scopeErr) return refuse("d001_scope", scopeErr);
    if (rec.state !== "ACCEPTED_NOT_STARTED") {
      // The crash-window table: only accepted-never-started work is
      // re-admissible; opened/interrupted => authoritative observation,
      // NO automatic resume; uncertain => intervention.
      return refuse("d001_not_re_admissible", "re-admission applies to ACCEPTED_NOT_STARTED work ONLY (state: " + rec.state + ") — opened/interrupted work gets an authoritative observation, an uncertain launch gets an intervention (D-05a table; NEVER auto-relaunch)");
    }
    if (this.#cancellations.has(rec.admissionId)) {
      return refuse("d001_cancellation_requested", "the cancellation was requested — the admission is NOT re-admissible (a cancelled mission never runs)");
    }
    if (this.#queue.includes(rec.admissionId) || this.#running.has(rec.admissionId)) {
      return refuse("d001_already_queued", "the admission is already queued/running in THIS runtime — a re-admission would duplicate it (D-04b: NO duplicate execution)");
    }
    // ---- the CURRENT authority revalidation (D-01c: no growth) ----
    const currentCeiling = this.#opts.authorityCeilingFor(rec.principalId);
    if (currentCeiling === null || currentCeiling === undefined) {
      return refuse("d001_authority_unavailable", "the current authority ceiling is unavailable — the re-admission FAILS CLOSED");
    }
    // ---- NO renewal by construction: the deadline and the reservation are
    //      carried from the EXISTING record (validateReAdmission enforces
    //      the rule even if a future caller tries to pass fresher ones). ----
    const reErr = validateReAdmission(rec, {
      missionId: rec.missionId,
      currentAuthorityCeiling: currentCeiling,
      deadlineAt: rec.deadlineAt,
      reservationId: rec.reservedBudget.reservationId,
    });
    if (reErr) return refuse("d001_re_admission_rule", reErr);
    if (!(rec.deadlineAt > this.#now())) {
      return refuse("d001_deadline_expired", "the ABSOLUTE deadline has passed — re-admission refuses (the deadline is NEVER renewed; D-05a)");
    }
    // Ruling-1(5): an OBJECTIVE-BOUND admission with a MISSING or
    // INCOHERENT accountingBinding after recovery FAILS CLOSED — the
    // binding IS the authoritative funding (D-W01); an unfundable mission
    // is NEVER re-admitted (the seam's validateAccountingBinding would
    // refuse it anyway; the module refuses EARLIER with a discriminating
    // reason). Task-only admissions need no binding.
    if (rec.missionRef.objectiveId !== undefined) {
      const retainedB = this.#accountingBindings.get(rec.admissionId);
      const bErr = retainedB === undefined
        ? "MISSING (the sidecar entry is absent — loss/quarantine/corruption)"
        : bindingShapeError(retainedB);
      if (bErr) {
        return refuse("d001_accounting_binding_missing", "objective-bound re-admission: the authoritative accounting binding is " + bErr + " — FAILS CLOSED (D-W01: no unfunded re-admission; NO execution claimed)");
      }
    }
    // ---- the successor record: SAME missionId + SAME conserved fields
    //      (CF-D01); the old record stays as durable evidence. ----
    const now = this.#now();
    const successor: DelegationAdmission = {
      ...rec,
      admissionId: "adm-" + randomUUID(),
      state: "REQUESTED",
      missionRef: { ...rec.missionRef, admissionId: "", state: "REQUESTED", createdAt: now, updatedAt: now },
      launchClaimedAt: undefined,
      journalObservedAt: undefined,
      refusalReason: undefined,
      revision: 0,
      createdAt: now,
      updatedAt: now,
    };
    successor.missionRef.admissionId = successor.admissionId;
    const vErr = validateDelegationAdmission(successor);
    if (vErr) return refuse("d001_successor_invalid", vErr);
    // D-W01: the successor INHERITS the conserved accounting binding BY
    // VALUE (the reservation/envelope identity is UNCHANGED — NO renewal;
    // validateReAdmission enforces the no-renewal rule).
    const inheritedBinding = this.#accountingBindings.get(rec.admissionId);
    if (inheritedBinding !== undefined) {
      this.#accountingBindings.set(successor.admissionId, this.#copyBinding(inheritedBinding));
    }
    const aErr = this.#persistTransition(successor, "ACCEPTED_NOT_STARTED", "readmit.accept");
    if (aErr) {
      if (inheritedBinding !== undefined) this.#accountingBindings.delete(successor.admissionId);
      return refuse("d001_acceptance_failed", aErr);
    }
    const accepted = this.#records.get(successor.admissionId)!;
    this.#supersessions.push({
      admissionId: rec.admissionId,
      supersededBy: accepted.admissionId,
      reason: "explicit re-admission of ACCEPTED_NOT_STARTED work (same missionId; NO deadline/budget renewal)",
      at: now,
    });
    this.#byKey.set(rec.principalId + "\u0000" + rec.idempotencyKey, accepted.admissionId);
    try {
      this.#persist();
    } catch (err) {
      return refuse("d001_persistence_failed", "the re-admission could not be persisted — refused (fail closed): " + String(err instanceof Error ? err.message : err));
    }
    this.#audit("ordis.delegation.readmitted", {
      fromAdmissionId: rec.admissionId,
      admissionId: accepted.admissionId,
      missionId: accepted.missionId,
      deadlineAt: accepted.deadlineAt,
      reservationId: accepted.reservedBudget.reservationId,
    });
    this.#enqueue(accepted);
    return { ok: true, value: { ...accepted.missionRef } };
  }

  // ==========================================================================
  // Deterministic status / supervision reads (D-04c row 1: NEVER wait,
  // NEVER infer — they read the durable state; the wait limit NEVER
  // applies to them)
  // ==========================================================================

  #statusView(rec: DelegationAdmission): DelegationStatusView {
    const cancel = this.#cancellations.get(rec.admissionId);
    const outcome = this.#outcomes.get(rec.admissionId);
    return {
      admissionId: rec.admissionId,
      missionId: rec.missionId,
      state: rec.state,
      ownerPrincipalId: rec.principalId,
      ...(rec.missionRef.objectiveId !== undefined ? { objectiveId: rec.missionRef.objectiveId } : {}),
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt,
      revision: rec.revision,
      running: this.#running.has(rec.admissionId),
      queued: this.#queue.includes(rec.admissionId),
      cancellationRequested: cancel !== undefined,
      cancellationConfirmed: cancel?.confirmedAt !== undefined,
      ...(rec.journalObservedAt !== undefined ? { journalObservedAt: rec.journalObservedAt } : {}),
      ...(rec.launchClaimedAt !== undefined ? { launchClaimedAt: rec.launchClaimedAt } : {}),
      ...(outcome !== undefined ? { outcome: { outcome: outcome.outcome, evidenceRefs: outcome.evidenceRefs, observedAt: outcome.observedAt } } : {}),
      ...(rec.refusalReason !== undefined ? { refusalReason: rec.refusalReason } : {}),
    };
  }

  /**
   * The LEAD's SupervisionProjection seam (S-A SupervisionAdmissionPort in
   * ordis-supervision.ts:83-85): a RAW, UNscoped durable lookup by
   * missionId. The supervision projection applies its OWN caller-scope
   * check (principalAccess) BEFORE exposing anything — possession of a
   * missionId authorizes NOTHING (D-01d); this accessor is the same trust
   * level as the underlying #findByHandle of getStatus. READ-ONLY: it
   * returns a BY-VALUE copy and performs NO mutation.
   * Re-admitted missions resolve to the CURRENT successor record (the
   * supersession sidecar keeps the old records as durable evidence — the
   * projection never exposes a superseded admission while a successor
   * exists); if EVERY matching record were somehow superseded (an exotic
   * partial-supersession store), the LATEST record is returned — never
   * undefined while a durable record exists.
   */
  admissionForMission(missionId: string): DelegationAdmission | undefined {
    if (!missionId || typeof missionId !== "string") return undefined;
    const superseded = new Set(this.#supersessions.map((s) => s.admissionId));
    // D-W02a: the FULL record BY VALUE (deep copy — the supervision
    // projection can NEVER mutate the store through the returned record).
    const copy = (rec: DelegationAdmission): DelegationAdmission => this.#copyAdmission(rec);
    let best: DelegationAdmission | undefined;
    for (const rec of this.#records.values()) {
      if (rec.missionId !== missionId) continue;
      if (superseded.has(rec.admissionId)) continue;
      if (best === undefined || rec.updatedAt >= best.updatedAt) best = rec;
    }
    if (best !== undefined) return copy(best);
    for (const rec of this.#records.values()) {
      if (rec.missionId !== missionId) continue;
      if (best === undefined || rec.updatedAt >= best.updatedAt) best = rec;
    }
    return best === undefined ? undefined : copy(best);
  }

  /** D-W02-R: the PUBLIC read of the CURRENT admission for
   *  (principalId, idempotencyKey) — the CF-D01 idempotency check must
   *  PRECEDE any agent/session/reservation creation in the adapter (the
   *  wrapper asks FIRST, creates SECOND). READ-ONLY: it returns a
   *  BY-VALUE copy of the CURRENT (latest) record for the composite key —
   *  the SAME index delegate() consults for the retry classification;
   *  possession authorizes NOTHING (every consumer path scope-checks). */
  admissionForKey(principalId: string, idempotencyKey: string): DelegationAdmission | undefined {
    if (!principalId || typeof principalId !== "string") return undefined;
    if (!idempotencyKey || typeof idempotencyKey !== "string") return undefined;
    const rec = this.#getByKey(principalId, idempotencyKey);
    return rec === undefined ? undefined : this.#copyAdmission(rec);
  }

  /** Deterministic status read — durable state only, NO inference, NO
   *  capacity wait (D-04c row 1; CF-D05: the wait limit is NEVER applied
   *  to a deterministic status request). Scope-verified (D-01d). */
  getStatus(handle: string, callerPrincipalId: string): DelegationResult<DelegationStatusView> {
    const refuse = (code: string, reason: string): DelegationResult<DelegationStatusView> => {
      this.#audit("ordis.delegation.status_refused", { handle, code, reason });
      return { ok: false, code, reason };
    };
    if (!callerPrincipalId) return refuse("d001_scope", "the caller principal is required (host-derived — possession of an identifier authorizes NOTHING)");
    const rec = this.#findByHandle(handle);
    if (!rec) return refuse("d001_not_found", "no admission/mission record for " + handle);
    const scopeErr = this.#scopeCheck(rec, callerPrincipalId);
    if (scopeErr) return refuse("d001_scope", scopeErr);
    return { ok: true, value: this.#statusView(rec) };
  }

  /** Scoped list of the caller's OWN missions (cross-principal visibility
   *  is impossible — D-CE-4 discipline; durable reads only). */
  listMissions(callerPrincipalId: string): DelegationResult<DelegationStatusView[]> {
    if (!callerPrincipalId) return { ok: false, code: "d001_scope", reason: "the caller principal is required (host-derived)" };
    const views = [...this.#records.values()]
      .filter((r) => r.principalId === callerPrincipalId)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((r) => this.#statusView(r));
    return { ok: true, value: views };
  }

  /** Recoverable reference BY VALUE (EI-8(b) adoption): after a crash
   *  before the return, the reference is recoverable from the durable
   *  record — NO duplicate execution. */
  getReference(handle: string, callerPrincipalId: string): DelegationResult<MissionReference> {
    if (!callerPrincipalId) return { ok: false, code: "d001_scope", reason: "the caller principal is required (host-derived)" };
    const rec = this.#findByHandle(handle);
    if (!rec) return { ok: false, code: "d001_not_found", reason: "no admission/mission record for " + handle };
    const scopeErr = this.#scopeCheck(rec, callerPrincipalId);
    if (scopeErr) return { ok: false, code: "d001_scope", reason: scopeErr };
    return { ok: true, value: { ...rec.missionRef } };
  }

  // ==========================================================================
  // Cancellation (D-05a)
  // ==========================================================================

  /** E-RC04 (additive, READ-ONLY): the durable cancellation record BY
   *  VALUE — the outbound ledger's cancellation verification derives the
   *  relationship from the REAL cancellation source (the durable request +
   *  evidence-derived confirmation), NEVER from caller claims. undefined =>
   *  NO cancellation was requested for the admission (fail closed). A
   *  BY-VALUE copy (the store is NEVER mutable through the return). */
  cancellationRecord(admissionId: string): DelegationCancellationRecord | undefined {
    if (!admissionId || typeof admissionId !== "string") return undefined;
    const rec = this.#cancellations.get(admissionId);
    return rec ? { ...rec } : undefined;
  }

  /**
   * Cancellation REQUEST: durably recorded; a RUNNING governed mission is
   * COOPERATIVELY interrupted (the AbortSignal reaches the launch seam —
   * the running mission observes the cancellation and stops; NO fabricated
   * outcome). A queued/never-started admission is removed from the queue
   * (it will NEVER run). The terminal state is NEVER derived from the
   * request alone — confirmCancellation derives it from EVIDENCE.
   */
  requestCancellation(admissionId: string, callerPrincipalId: string): DelegationResult<{ mode: "cooperative" | "not_started" }> {
    const refuse = (code: string, reason: string): DelegationResult<{ mode: "cooperative" | "not_started" }> => {
      this.#audit("ordis.delegation.cancellation_refused", { admissionId, code, reason });
      return { ok: false, code, reason };
    };
    if (!this.#opts.enabled) return refuse("d001_opt_in_off", "the governed delegation is behind the development opt-in — OFF");
    if (!callerPrincipalId) return refuse("d001_scope", "the caller principal is required (host-derived)");
    const rec = this.#findByHandle(admissionId);
    if (!rec) return refuse("d001_not_found", "no admission/mission record for " + admissionId);
    const scopeErr = this.#scopeCheck(rec, callerPrincipalId);
    if (scopeErr) return refuse("d001_scope", scopeErr);
    if (rec.state === "RESOLVED") return refuse("d001_terminal", "the mission is already RESOLVED (terminal) — nothing to cancel");
    if (rec.state === "UNRESOLVED") return refuse("d001_uncertain", "an UNRESOLVED admission is an UNCERTAIN launch — it requires an INTERVENTION (EI-8(c)), not a cancellation; it is NEVER re-fired");
    const already = this.#cancellations.get(rec.admissionId);
    const now = this.#now();
    const record: DelegationCancellationRecord = already ?? {
      admissionId: rec.admissionId,
      missionId: rec.missionId,
      principalId: rec.principalId,
      requestedAt: now,
      requestedBy: callerPrincipalId,
    };
    this.#cancellations.set(rec.admissionId, record);
    // Remove a queued admission (it will NEVER run).
    const qIdx = this.#queue.indexOf(rec.admissionId);
    if (qIdx >= 0) this.#queue.splice(qIdx, 1);
    // Cooperative interruption of the RUNNING governed work.
    const run = this.#running.get(rec.admissionId);
    if (run) run.ac.abort();
    try { this.#persistIfAllowed("cancellation.requested"); } catch { /* best-effort sidecar persistence */ }
    this.#audit("ordis.delegation.cancellation_requested", {
      admissionId: rec.admissionId,
      missionId: rec.missionId,
      mode: run ? "cooperative" : "not_started",
      requestedBy: callerPrincipalId,
    });
    return { ok: true, value: { mode: run ? "cooperative" : "not_started" } };
  }

  /**
   * Cancellation CONFIRMATION: the terminal state is derived from
   * EVIDENCE (the journal/contributions probe), NEVER from the
   * cancellation request alone (D-05a). Never-started work confirms from
   * the durable record (the claim was NEVER persisted — persisted
   * evidence of non-start); launched work requires TERMINAL evidence —
   * an open/unreadable observation REFUSES (the outcome is NOT
   * fabricated).
   */
  confirmCancellation(admissionId: string, callerPrincipalId: string): DelegationResult<{ outcome?: "succeeded" | "failed"; evidenceRefs: readonly string[] }> {
    const refuse = (code: string, reason: string): DelegationResult<{ outcome?: "succeeded" | "failed"; evidenceRefs: readonly string[] }> => {
      this.#audit("ordis.delegation.confirm_refused", { admissionId, code, reason });
      return { ok: false, code, reason };
    };
    if (!this.#opts.enabled) return refuse("d001_opt_in_off", "the governed delegation is behind the development opt-in — OFF");
    if (!callerPrincipalId) return refuse("d001_scope", "the caller principal is required (host-derived)");
    const rec = this.#findByHandle(admissionId);
    if (!rec) return refuse("d001_not_found", "no admission/mission record for " + admissionId);
    const scopeErr = this.#scopeCheck(rec, callerPrincipalId);
    if (scopeErr) return refuse("d001_scope", scopeErr);
    const cancel = this.#cancellations.get(rec.admissionId);
    if (!cancel) return refuse("d001_not_requested", "no cancellation was REQUESTED for this admission — a confirmation requires the durable request record");
    if (cancel.confirmedAt !== undefined) {
      return { ok: true, value: { ...(cancel.outcome !== undefined ? { outcome: cancel.outcome } : {}), evidenceRefs: cancel.evidenceRefs ?? [] } };
    }
    const now = this.#now();
    // ---- never-launched work: the durable evidence is the record itself
    //      (the launch claim was NEVER persisted => the mission NEVER
    //      started — persisted evidence of non-start, NOT the request). ----
    if (rec.launchClaimedAt === undefined && (rec.state === "ACCEPTED_NOT_STARTED" || rec.state === "REQUESTED")) {
      const confirmed: DelegationCancellationRecord = {
        ...cancel,
        confirmedAt: now,
        confirmedBy: callerPrincipalId,
        evidenceRefs: ["admission:" + rec.admissionId + ":never-launched"],
      };
      this.#cancellations.set(rec.admissionId, confirmed);
      try { this.#persistIfAllowed("cancellation.confirmed_never_started"); } catch { /* best effort */ }
      this.#audit("ordis.delegation.cancellation_confirmed", { admissionId: rec.admissionId, missionId: rec.missionId, basis: "never-launched (durable record evidence)" });
      return { ok: true, value: { evidenceRefs: confirmed.evidenceRefs! } };
    }
    // ---- launched work: the terminal state REQUIRES terminal evidence ----
    const ev = this.#opts.observeEvidence!({ ...rec });
    if (ev.kind !== "terminal") {
      return refuse("d001_outcome_not_derivable", "the cancellation outcome is NOT fabricated — the evidence is " + ev.kind + " (terminal evidence required: journal/contributions; D-05a)");
    }
    // The admission must reach RESOLVED through the FROZEN transitions:
    // LAUNCH_CLAIMED -> MISSION_OPENED requires the OBSERVED journal.
    let cur = rec;
    if (cur.state === "LAUNCH_CLAIMED") {
      const obs = this.#opts.observeJournal!(cur.missionId);
      if (obs.kind !== "known") {
        return refuse("d001_journal_not_observed", "the mission cannot be resolved: the journal is " + obs.kind + " — MISSION_OPENED requires the OBSERVED journal (CF-D01)");
      }
      const oErr = this.#persistTransition(cur, "MISSION_OPENED", "confirm.journal_observed", (next) => {
        next.journalObservedAt = obs.observedAt;
        next.missionRef = { ...next.missionRef, state: "MISSION_OPENED", updatedAt: next.updatedAt };
      });
      if (oErr) return refuse("d001_transition_refused", oErr);
      cur = this.#records.get(rec.admissionId)!;
    }
    if (cur.state === "MISSION_OPENED") {
      const tErr = this.#persistTransition(cur, "RESOLVED", "confirm.resolved_from_evidence");
      if (tErr) return refuse("d001_transition_refused", tErr);
    }
    const confirmed: DelegationCancellationRecord = {
      ...cancel,
      confirmedAt: now,
      confirmedBy: callerPrincipalId,
      evidenceRefs: ev.evidenceRefs,
      outcome: ev.outcome,
    };
    this.#cancellations.set(rec.admissionId, confirmed);
    this.#outcomes.set(rec.admissionId, {
      admissionId: rec.admissionId,
      missionId: rec.missionId,
      outcome: ev.outcome,
      evidenceRefs: ev.evidenceRefs,
      observedAt: ev.observedAt,
    });
    try { this.#persistIfAllowed("cancellation.confirmed"); } catch { /* best effort */ }
    this.#audit("ordis.delegation.cancellation_confirmed", {
      admissionId: rec.admissionId,
      missionId: rec.missionId,
      outcome: ev.outcome,
      evidenceRefs: ev.evidenceRefs,
      basis: "terminal evidence (journal/contributions) — NEVER the request alone",
    });
    return { ok: true, value: { outcome: ev.outcome, evidenceRefs: ev.evidenceRefs } };
  }

  // ==========================================================================
  // Interactive priority (CF-D05 — the interactive slot reserve is
  // ACTUALLY exercisable; under a SERIAL provider an interactive cognitive
  // request NEVER pretends to run simultaneously with delegated work)
  // ==========================================================================

  /**
   * Run an INTERACTIVE cognitive request (the core conversation) under
   * the slot discipline: delegated work NEVER consumes the whole capacity
   * indiscriminately (interactiveSlotReserve is left free), and the
   * provider capacity is NEVER over-promised (a SERIAL provider caps the
   * total). Bounded wait => refusal (audited; never a silent drop).
   */
  async runInteractiveWork<T>(fn: () => Promise<T>): Promise<DelegationResult<T>> {
    const refuse = (code: string, reason: string): DelegationResult<T> => ({ ok: false, code, reason });
    // Opt-in discipline: with the D-001 opt-in OFF the governed paths are
    // UNREACHABLE (bit-identical baseline behaviour) — BOTH paths refuse.
    if (!this.#opts.enabled) {
      return refuse("d001_opt_in_off", "the governed delegation is behind the development opt-in — OFF: the interactive governed path refuses (bit-identical baseline behaviour)");
    }
    if (this.#shutdownState !== "RUNNING") {
      return refuse("d001_shutdown", "the gateway is " + this.#shutdownState + " — NO new interactive admission");
    }
    // Ruling-2 (FI-5): the WAITING interactive request claims priority on
    // the NEXT AVAILABLE slot (#pump defers NEW delegated launches + the
    // delegated admission reservation yields while this counter is held) —
    // the delegated queue NEVER systematically subtracts the slot from an
    // interactive request already waiting. NO forced preemption.
    this.#interactiveWaiting += 1;
    // D-W03-R (P0): #interactiveWaiting counts the interactive
    // requests WAITING for capacity (its documented meaning). The
    // moment THIS request acquires its slot it is NO LONGER waiting:
    // the counter is released BEFORE fn runs (exactly-once via the
    // flag below). While the request executes, the TOTAL budget
    // (#runningDelegated + #runningInteractive < #inferenceCap()) and
    // the delegated cap protect it; the pump deferral + the delegated
    // admission reservation yield apply ONLY to requests STILL
    // waiting for capacity. This keeps an interactive turn that
    // dispatches a delegated admission (D-W03-R: ChatSend rides this
    // seam) from starving its OWN admission via the waiting-yield
    // rule. NO second scheduler; NO forced preemption.
    let waitingReleased = false;
    try {
      const cap = this.#inferenceCap();
      const deadline = this.#now() + this.#bounds.waitLimitMs;
      for (;;) {
        if (this.#runningDelegated + this.#runningInteractive < cap) {
          // D-W03-R: the slot is ACQUIRED — the request is no longer
          // WAITING (the counter is released exactly once).
          this.#interactiveWaiting -= 1;
          waitingReleased = true;
          this.#runningInteractive += 1;
          try {
            const value = await fn();
            return { ok: true, value };
          } finally {
            this.#runningInteractive -= 1;
            this.#pump();
          }
        }
        if (this.#now() >= deadline) {
          this.#audit("ordis.delegation.interactive_refused", {
            reason: "the interactive wait limit expired under saturation",
            providerConcurrency: this.#opts.providerConcurrency ?? null,
            detail: "the system NEVER promises simultaneous cognitive responses when the provider does not support them (D-04c row 3; CF-D05)",
          });
          return refuse("d001_interactive_wait_limit", "interactive saturation: the provider capacity is fully occupied — refusal with an audited reason (fail closed; NEVER a silent drop; under a SERIAL provider simultaneous responses are NEVER promised)");
        }
        await sleep(CAPACITY_POLL_MS);
      }
    } finally {
      // D-W03-R: exactly-once release (the acquisition path already
      // released the counter when the slot was taken).
      if (!waitingReleased) this.#interactiveWaiting -= 1;
      // The priority yields back: the queued delegated work resumes.
      this.#pump();
    }
  }

  // ==========================================================================
  // Recovery (D-04b crash windows + D-05a table — recover() NEVER
  // relaunches, NEVER replays; automatic_resume / blind_effect_replay
  // FORBIDDEN)
  // ==========================================================================

  /**
   * Startup recovery of the persisted admissions. Per-window behaviour
   * (D-04b / D-05a):
   *  - a record that is NOT durable never happened (explicit retry only —
   *    nothing to do here);
   *  - a durable REQUESTED whose acceptance never completed => listed as
   *    INCOMPLETE (the caller's EXPLICIT retry with the same key+content
   *    completes it);
   *  - ACCEPTED_NOT_STARTED => re-admission-eligible per policy — NEVER
   *    auto-relaunched;
   *  - LAUNCH_CLAIMED + journal OBSERVED => adopted BY VALUE (EI-8(b)):
   *    MISSION_OPENED, NO duplicate execution;
   *  - LAUNCH_CLAIMED + journal absent/unreadable => UNRESOLVED +
   *    intervention (EI-8(c)) — NEVER re-fired;
   *  - MISSION_OPENED => the reference is recoverable; the outcome is
   *    derived from evidence ONLY;
   *  - UNRESOLVED => stays; intervention recorded; NEVER re-fired.
   */
  recover(): DelegationRecoveryReport {
    const report: DelegationRecoveryReport = {
      loaded: this.#records.size,
      quarantined: this.#quarantined,
      reAdmissible: [],
      incompleteAdmissions: [],
      adoptedOpened: [],
      unresolved: [],
      interventions: [],
    };
    if (this.#shutdownState === "STOPPED") return report;
    for (const rec of [...this.#records.values()]) {
      const cur = this.#records.get(rec.admissionId);
      if (!cur) continue;
      if (cur.state === "REQUESTED") {
        report.incompleteAdmissions.push(cur.admissionId);
        continue; // the EXPLICIT retry completes it (crash row 1)
      }
      if (cur.state === "ACCEPTED_NOT_STARTED") {
        // accepted-but-not-started: DISTINGUISHABLE from an uncertain
        // launch; re-admission per policy ONLY — NEVER auto-relaunch.
        report.reAdmissible.push(cur.admissionId);
        continue;
      }
      if (cur.state === "LAUNCH_CLAIMED") {
        const obs = this.#opts.observeJournal?.(cur.missionId);
        if (obs && obs.kind === "known") {
          // Adopted BY VALUE (EI-8(b)): the journal IS the authoritative
          // source — the mission is OPENED, the reference is recoverable,
          // NO duplicate execution.
          const oErr = this.#persistTransition(cur, "MISSION_OPENED", "recover.adopt", (next) => {
            next.journalObservedAt = obs.observedAt;
            next.missionRef = { ...next.missionRef, state: "MISSION_OPENED", updatedAt: next.updatedAt };
          });
          if (oErr) {
            report.unresolved.push(cur.admissionId);
            this.#recordIntervention("recovery_unresolved", cur, oErr);
          } else {
            report.adoptedOpened.push(cur.admissionId);
          }
          continue;
        }
        // absent OR unreadable OR the probe is unwired => UNCERTAIN
        // launch => UNRESOLVED + intervention (EI-8(c)); NEVER re-fired.
        const detail = obs === undefined
          ? "the journal probe is unwired — the launch outcome is UNKNOWN (UNKNOWN_NOT_ABSENT)"
          : obs.kind === "unreadable"
            ? "the journal is UNREADABLE — UNKNOWN_NOT_ABSENT (an unreadable journal NEVER means 'absent')"
            : "launch claimed + the journal is ABSENT — uncertain launch (EI-8(c))";
        const uErr = this.#persistTransition(cur, "UNRESOLVED", "recover.unresolved", (next) => {
          next.refusalReason = "recovery: " + detail + " — intervention required; NEVER re-fired (automatic_resume FORBIDDEN)";
        });
        if (uErr) {
          report.unresolved.push(cur.admissionId);
        } else {
          report.unresolved.push(cur.admissionId);
          this.#recordIntervention(obs?.kind === "unreadable" ? "unreadable_journal" : "uncertain_launch", cur, detail);
        }
        continue;
      }
      if (cur.state === "MISSION_OPENED") {
        // The reference is recoverable; the outcome is derived from
        // EVIDENCE only (NO automatic resume).
        this.#deriveOutcome(cur.admissionId);
        const after = this.#records.get(cur.admissionId)!;
        if (after.state !== "RESOLVED") report.reAdmissible.push(cur.admissionId + " (observation-only; re-admission NOT applicable)");
        continue;
      }
      // RESOLVED / UNRESOLVED: terminal — nothing to do (UNRESOLVED keeps
      // its intervention record; NEVER re-fired).
      if (cur.state === "UNRESOLVED") report.unresolved.push(cur.admissionId);
    }
    this.#audit("ordis.delegation.recovered", {
      loaded: report.loaded,
      reAdmissible: report.reAdmissible.length,
      incomplete: report.incompleteAdmissions.length,
      adoptedOpened: report.adoptedOpened.length,
      unresolved: report.unresolved.length,
    });
    return report;
  }

  // ==========================================================================
  // Lifecycle (D-N13 — the quiescence discipline; the existing pending-
  // work guard + TERMINAL close FCL-04 pattern; NO ownership handover
  // while an old worker can still perform governed operations)
  // ==========================================================================

  get shutdownState(): "RUNNING" | "STOPPING" | "STOPPED" { return this.#shutdownState; }

  /** The work THIS runtime owns: running launches + the execution queue.
   *  (Recovered-but-idle durable records are owned by NO live worker —
   *  they never block a handover; the shutdown report inventories them.) */
  pendingWorkCount(): number {
    return this.#runningDelegated + this.#queue.length + this.#runningInteractive;
  }

  /** D-W07 (REV-D-001-04): the in-flight admission identities THIS runtime
   *  tracks (running launches + the execution queue) — the gateway's
   *  in-flight-tracking / runAdmissionLaunch accountability surface.
   *  Deterministic read: NO inference, NO wait. */
  inFlightAdmissionIds(): string[] {
    return [...new Set([...this.#running.keys(), ...this.#queue])];
  }

  /** D-W07: a SINGLE deterministic lifecycle snapshot for the gateway stop
   *  sequence (one read; NO inference, NO capacity wait — CF-D05). */
  lifecycleSnapshot(): {
    state: "RUNNING" | "STOPPING" | "STOPPED";
    runningDelegated: number;
    queued: number;
    interactive: number;
    pendingWork: number;
    unresolved: number;
    inFlight: string[];
  } {
    return {
      state: this.#shutdownState,
      runningDelegated: this.#runningDelegated,
      queued: this.#queue.length,
      interactive: this.#runningInteractive,
      pendingWork: this.pendingWorkCount(),
      unresolved: this.unresolvedInventory().length,
      inFlight: this.inFlightAdmissionIds(),
    };
  }

  /**
   * D-W07 — THE GATEWAY.STOP() COMPOSITION CONTRACT (the lead owns the
   * gateway part; NO second shutdown protocol exists — the gateway
   * delegates to THESE hooks only):
   *   1. gateway.stop() FIRST calls `beginShutdown()` — new admissions
   *      (delegate/reAdmit/runInteractiveWork) are BLOCKED (STOPPING);
   *      the in-flight governed work DRAINS (the queue keeps running to
   *      settlement — the C-F06 discipline).
   *   2. the gateway's pending-work guard consults `pendingWorkCount()`
   *      (or the single `lifecycleSnapshot()` read) — delegated work is
   *      INCLUDED (D-N13); `inFlightAdmissionIds()` discloses exactly
   *      which admissions are still owned by this runtime.
   *   3. the gateway's EXISTING bounded drain calls
   *      `completeShutdown(drainTimeoutMs)`: STOPPED is declared ONLY
   *      after quiescence; a TIMEOUT RETAINS ownership (the runtime stays
   *      STOPPING — C-F06: the ownership is NEVER ceded without
   *      quiescence; the SAME dataDir can NEVER be reopened while an old
   *      worker may still perform governed operations).
   *   4. BEFORE any ownership transfer / writer-lock release the gateway
   *      calls `assertHandoverSafe()` — it THROWS while an old worker can
   *      still perform governed operations (D-N13).
   *   5. late-settling writes after STOPPED are SKIPPED (audited — the
   *      C-F06 bookend pattern): `#persistIfAllowed`.
   * The gateway NEVER invents a parallel shutdown state; `shutdownState`
   * + `unresolvedInventory()` are the read-only disclosures.
   */

  isQuiescent(): boolean {
    return this.#runningDelegated === 0 && this.#queue.length === 0 && this.#runningInteractive === 0;
  }

  /** Unresolved-work inventory (the C-F06 pattern: persisted, disclosed,
   *  NEVER fabricated). */
  unresolvedInventory(): Array<{ admissionId: string; missionId: string; state: DelegationAdmissionState }> {
    return [...this.#records.values()]
      .filter((r) => r.state !== "RESOLVED")
      .map((r) => ({ admissionId: r.admissionId, missionId: r.missionId, state: r.state }));
  }

  /** STOPPING: new admissions are BLOCKED; the in-flight governed work
   *  DRAINS (the queue keeps running to settlement — the C-F06
   *  discipline). */
  beginShutdown(): void {
    if (this.#shutdownState !== "RUNNING") return;
    this.#shutdownState = "STOPPING";
    this.#audit("ordis.delegation.shutdown.stopping", { detail: "C-F06 pattern: new admissions are BLOCKED; the in-flight governed work drains; the ownership is NEVER ceded without quiescence (D-N13)" });
  }

  #notifyDrain(): void {
    if (this.isQuiescent()) {
      const waiters = this.#drainWaiters;
      this.#drainWaiters = [];
      for (const w of waiters) w();
    }
  }

  /** Bounded drain: STOPPED is declared ONLY after quiescence (or the
   *  bounded wait expires — in that case the runtime stays STOPPING and
   *  the ownership is NOT ceded: the SAME dataDir can NEVER be reopened
   *  while an old worker may still perform governed operations — D-N13). */
  async completeShutdown(timeoutMs: number): Promise<{ quiescent: boolean; state: "RUNNING" | "STOPPING" | "STOPPED"; pendingWork: number; unresolved: number }> {
    this.beginShutdown();
    const deadline = this.#now() + Math.max(0, timeoutMs);
    while (!this.isQuiescent() && this.#now() < deadline) {
      await sleep(CAPACITY_POLL_MS);
    }
    if (this.isQuiescent()) {
      this.#shutdownState = "STOPPED";
      this.#audit("ordis.delegation.shutdown.stopped", { detail: "C-F06/FCL-04: the delegated work SETTLED (quiescence achieved); the TERMINAL close discipline holds; the ownership is ceded ONLY after quiescence" });
      return { quiescent: true, state: "STOPPED", pendingWork: 0, unresolved: this.unresolvedInventory().length };
    }
    this.#audit("ordis.delegation.shutdown.incomplete", {
      timeoutMs,
      pendingWork: this.pendingWorkCount(),
      detail: "C-F06 pattern: the bounded drain expired — quiescence NOT achieved; the runtime stays STOPPING and the ownership is NOT ceded (NO handover while an old worker can still perform governed operations — D-N13)",
    });
    return { quiescent: false, state: this.#shutdownState, pendingWork: this.pendingWorkCount(), unresolved: this.unresolvedInventory().length };
  }

  /** The handover assertion: THROWS while an old worker can still
   *  perform governed operations (D-N13 — NO ownership handover). */
  assertHandoverSafe(): void {
    if (!this.isQuiescent()) {
      throw new Error("ordis-delegation: handover REFUSED — " + this.pendingWorkCount() + " governed operation(s) may still run (D-N13: NO ownership handover while an old worker can still perform governed operations)");
    }
  }
}

export default OrdisDelegation;