// SPEC-C001 — Presence Runtime (Tranche C / C-001) — S-A (Durable Stores).
//
// ObjectiveRuntime: sibling atomic-JSON stores (ProjectRuntime pattern,
// projects.ts) for the frozen §2.4 contracts:
//   - PersistentObjective  (lifecycle PO-7, owner isolation PO-8, goal
//     revision PO-8, MANDATORY aggregate accounting PO-5/PO-9)
//   - ObjectiveContribution (contribution registry with verified effects,
//     PO-11 cross-mission replay detection)
//   - HandoffRef           (verifiable cross-mission handoff, PO-3/PO-10)
//
// Three sibling store files under one directory (atomic writes, temp + fsync
// + rename via atomicWrite):
//   objectives.json      — objectives + lifecycle history + goal lineage
//   contributions.json   — contributions per objective (by value)
//   handoffs.json        — verifiable handoff references (PO-3)
//
// API surface = the S-D INT-C contract (lead, 2026-12-11):
//   new ObjectiveRuntime({stateDir})
//   createObjective({objectiveId, goal, ownerPrincipalId, horizon?, governed?})
//   getObjective(objectiveId)
//   setLifecycle(objectiveId, lifecycle, reason?)   (refuses FROM
//       completed/cancelled — PO-7)
//   recordContribution(objectiveId, contributionInput)
//   getContributions(objectiveId)
//   checkReplay(objectiveId, proposedEffects) -> {allowed, refusedEffects}
//       (PO-11: compares the proposal's authoritative mutation binding —
//       EvaluationResult.proposedMission.proposedEffects, contract f4f660e —
//       against the contribution registry, verifiedEffects by journal value)
//   consumeAggregate(objectiveId, dims)  (monotonic; never re-credit)
//
// Invariants enforced here:
//   - PO-5/PO-9: aggregate accounting is MANDATORY on every objective and
//     MONOTONIC (B-N05 discipline): counters never decrease; a new missionId
//     NEVER resets the accounting; periodStart is immutable (restart /
//     regression never re-credit).
//   - PO-7: explicit lifecycle active|suspended|blocked|completed|cancelled
//     with validated transitions; completed/cancelled are TERMINAL (they
//     authorize NO new missions); every transition is recorded with a
//     revision + audit trail.
//   - PO-8: owner isolation (list/queries filtered by ownerPrincipalId);
//     goal revision bumps invalidate stale decisions (the Control Decision
//     Gate — S-C — refuses stale-bound work; the runtime records the
//     lineage and exposes currentRevision for that check).
//   - PO-10: an indeterminate predecessor outcome BLOCKS dependent work
//     (objective -> blocked); unverifiable handoff refs block dependent work.
//   - PO-11: conservative replay control — when a proposed mutation cannot
//     be distinguished from an already-applied verified effect, REFUSE
//     (absent an authoritative binding to new work).
//   - R-4/A-2: the mission journal is NEVER written; missionIds are
//     referenced BY VALUE. TS-9/A-8: the governed flag is persisted on the
//     objective and is NON-DOWNGRADEABLE.
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.
//
// C-W05 (REV-C-001-05) — authoritative objective progression (additive):
//   - EVIDENCE-BASED contributions: when an evidence port is wired, every
//     contribution rests on the AUTHORITATIVE B-003 mission journal —
//     "succeeded" requires a journal-CLOSED mission (no succeeded without
//     evidence), an unknown mission is REFUSED (fail closed);
//   - OWNER-PRINCIPAL filter: only the objective OWNER's principal may
//     contribute (mismatch / unverifiable principal => REFUSED);
//   - IDEMPOTENT post-restart reconstruction: the mission is its own
//     contribution key (recordContribution no-ops on re-observation;
//     reconstructContributions reconciles BY VALUE, never double-counting;
//     checkReplay keeps the PO-11 registry consistent).

import * as fs from "node:fs";
import * as path from "node:path";
import { atomicWrite } from "./jsonfile.ts";
import type {
  ContributionOutcome,
  ContributionRole,
  HandoffRef,
  ObjectiveAggregateAccounting,
  ObjectiveContribution,
  ObjectiveLifecycle,
  PersistentObjective,
} from "./presence-contracts.ts";

// ============================================================================
// Version + errors
// ============================================================================

export const OBJECTIVE_STORE_VERSION = 1;

export class ObjectiveRuntimeError extends Error {}
export class ObjectiveStoreCorruptionError extends ObjectiveRuntimeError {}
export class ObjectiveLifecycleError extends ObjectiveRuntimeError {}
export class ObjectiveRevisionError extends ObjectiveRuntimeError {}
export class ObjectiveInputError extends ObjectiveRuntimeError {}
export class ObjectiveReplayRefusalError extends ObjectiveRuntimeError {}
/** C-W04-R: a VERIFIED mission-inference reservation could not be made
 *  (unverified missionId / exhausted envelope / unwired evidence) — the
 *  inference is REFUSED (fail closed; the provider receives ZERO
 *  requests). */
export class MissionReservationRefusalError extends ObjectiveRuntimeError {}

// ============================================================================
// Public shapes
// ============================================================================

export interface ObjectiveCreateInput {
  /** Caller-supplied stable id (S-D surface). When absent a deterministic
   *  "obj-<random>" id is generated. */
  objectiveId?: string;
  goal: string;
  /** Owner principal (PO-8): events/objectives/memory/contributions isolated. */
  ownerPrincipalId: string;
  horizon?: number;
  /** C-F02-R2 (REV-C-001-10 arbitration, OPTION B): the AUTHORITATIVE
   *  LOGICAL-OWNER BINDING — host-set at creation, persisted, NEVER the
   *  model proposal and NEVER auto-migrated from the current caller.
   *  The governed launch ownership check binds THIS (fallback:
   *  ownerPrincipalId) to the FIRING watch's logical owner; a
   *  service-titled objective WITHOUT this binding is REFUSED. The
   *  technical ownerPrincipalId (B-003 stamp / C-W05 bookend filter)
   *  stays DISTINCT and UNTOUCHED. */
  logicalOwnerPrincipalId?: string;
  /** TS-9: governed routing persisted on the objective; non-downgrade. */
  governed?: boolean;
}

export interface ObjectiveListOptions {
  /** PO-8 owner isolation: only this owner's objectives. */
  ownerPrincipalId?: string;
  lifecycle?: ObjectiveLifecycle;
}

/** Aggregate delta consumed against the objective's MANDATORY accounting
 *  (PO-5/PO-9; BI-8 dimensions). Monotonic: negative deltas THROW. */
export interface AggregateDelta {
  wakes?: number;
  inferences?: number;
  tokensReserved?: number;
  missionsAuthorized?: number;
  /** C-W04-R (REV-C-001-06 residual, PROVIDER_AND_MISSION_ACCOUNTING):
   *  the REAL B-003 missionId the inferences are reserved for. REQUIRED
   *  whenever `inferences > 0` — the consumeAggregate chokepoint refuses
   *  (fail closed) unless a VERIFIED mission reservation covers the delta
   *  (runMissionInference is the ONLY sanctioned reservation path). */
  missionId?: string;
}

// ============================================================================
// C-W04-R (REV-C-001-06 residual) — VERIFIED mission-inference reservations
// + the per-mission aggregate envelope (PROVIDER_AND_MISSION_ACCOUNTING)
// ============================================================================

/** C-W04-R: the per-mission aggregate envelope caps (BI-10: the envelope
 *  covers authorized work — retries are not unlimited). The envelope is
 *  ACCUMULATED for every REAL B-003 missionId unconditionally; when a cap
 *  is configured it is ENFORCED — an EXHAUSTED envelope REFUSES the
 *  inference (fail closed; the provider receives ZERO requests). */
export interface MissionEnvelopeCap {
  /** Per-mission cap on reserved inferences. */
  inferences?: number;
  /** Per-mission cap on reserved tokens. */
  tokensReserved?: number;
}

/** C-W04-R: the VERIFIED mission-inference reservation — the MANDATORY
 *  envelope entry every inference rests on. `verified` is TRUE only after
 *  the authoritative gate passes (the routing-issued launch binding OR
 *  the B-003 journal evidence); a synthetic/eval missionId NEVER
 *  verifies (an unverified reservation is NEVER committed). */
export interface MissionInferenceReservation {
  schemaVersion: "mission-inference-reservation-v1";
  reservationId: string;
  objectiveId: string;
  /** The REAL B-003 missionId (journal-/launch-verified — NEVER a
   *  synthetic "eval:"/"wake:" envelope id). */
  missionId: string;
  /** TRUE — the reservation is verified (the gate is fail-closed). */
  verified: true;
  /** Reserved inferences (monotonic; never re-credited, B-N05). */
  inferences: number;
  /** Reserved tokens (monotonic; never re-credited, B-N05). */
  tokensReserved: number;
  reservedAt: number;
}

/** C-W04-R: the runMissionInference input. */
export interface MissionInferenceInput {
  /** The REAL B-003 missionId (never a synthetic/eval envelope id). */
  missionId: string;
  /** Reserved inferences (default 1). */
  inferences?: number;
  /** Reserved tokens (default 0). */
  tokensReserved?: number;
  /** The routing-issued MissionLaunchReservation — the AUTHORITATIVE
   *  pre-open identity binding (the mission is opened INSIDE chat, B3-1,
   *  so a freshly routed mission is NOT journal-known yet). When
   *  supplied it replaces the journal gate; its schemaVersion must be
   *  "mission-launch-reservation-v1" and its missionId MUST match.
   *  Absent => the B-003 journal evidence gate applies (fail closed when
   *  no evidence port is wired). */
  launchBinding?: { schemaVersion: string; missionId: string; wakeId?: string };
  /** The provider call — runs ONLY behind the verified reservation. */
  execute(reservation: MissionInferenceReservation): unknown;
}

export interface ContributionInput {
  /** The contributing mission, referenced BY VALUE (R-4; journal frozen). */
  missionId: string;
  role: ContributionRole;
  /** Defaults to "pending"; the PO-11 registry grows with verified effects. */
  outcome?: ContributionOutcome;
  verifiedEffects?: readonly string[];
  handoffRefs?: readonly HandoffRef[];
  /** Optional explicit contributionId (S-D may address a contribution). */
  contributionId?: string;
}

export interface HandoffInput {
  /** Mission A produced the artifact/effect (by journal value). */
  fromMissionId: string;
  /** Mission B consumes it (optional at record time). */
  toMissionId?: string;
  /** Stable digest/reference of the verified effect or artifact. */
  effectRef: string;
  /** PO-8/PO-10: verified at handoff time; UNVERIFIED references BLOCK
   *  dependent work. */
  verified: boolean;
  /** Optional contribution this handoff attaches to (by contributionId). */
  contributionId?: string;
}

// ============================================================================
// C-W05 (REV-C-001-05) — authoritative objective progression
// ============================================================================

/** C-W05: the AUTHORITATIVE mission evidence BY VALUE — the read-only view
 *  of the B-003 mission journal a progression decision rests on. The
 *  mission journal is FROZEN (R-4): this shape is NEVER written through the
 *  evidence port; it only READS the journal's folded state. */
export interface ObjectiveMissionEvidence {
  /** The mission's journal status (the B-003 MissionStatus, by value —
   *  e.g. "OPEN" / "RUNNING" / "CLOSED" / "QUARANTINED"). */
  status: string;
  /** The mission's principal (the owner-principal filter input). ABSENT
   *  when the journal record carries none — ownership then FAILS CLOSED
   *  (an unverifiable principal is never counted as the owner's). */
  principalId?: string;
  /** C-W05-R (REV-C-001-06 residual): the journal's TERMINATION REASON
   *  (by value — the fold's closed record, e.g. "completed" /
   *  "deadline_elapsed" / "authority_lost"). ABSENT => the reason is NOT
   *  knowable: a CLOSED WITHOUT a recognizable reason is NOT demonstrable
   *  completion (the journal guarantees the closure invariants, NOT the
   *  semantic success). */
  terminalReason?: string;
  /** C-W05-R: the RELEVANT EFFECT STATE (by value — the fold's dispatch
   *  records aggregated). ABSENT => not knowable. */
  effectState?: { dispatches: number; settled: number; uncertain: number; applied: number };
}

/** C-W05-R (REV-C-001-06 residual, P0_AUTHORITATIVE_CONTRIBUTION_OUTCOME):
 *  the contribution outcome DERIVED from the authoritative journal
 *  evidence — CLOSED is NOT automatically "succeeded": the journal
 *  guarantees the CLOSURE INVARIANTS, not the semantic SUCCESS of the
 *  objective. The derivation rests on the fold's TERMINATION REASON +
 *  the relevant EFFECT STATE (BY VALUE):
 *   - no evidence (absent/unreadable)              => "indeterminate"
 *     (NO success is ever attributed without evidence);
 *   - status NOT CLOSED (OPEN/RUNNING/UNRESOLVED/
 *     QUARANTINED/JOURNAL_INCONSISTENT)            => "indeterminate";
 *   - CLOSED + a demonstrable completion reason
 *     ("completed"/"success") + no unclear effect   => "succeeded";
 *   - CLOSED + a completion reason but effects
 *     unsettled/uncertain                          => "indeterminate"
 *     (the result is NOT demonstrable);
 *   - CLOSED + a failure/deadline reason
 *     ("deadline_elapsed"/"deadline"/"timeout"/
 *     "authority_lost"/"failed"/"failure"/
 *     "cancelled"/"error"/"aborted")               => "failed";
 *   - CLOSED + ANY OTHER/ABSENT reason              => "indeterminate"
 *     (an unrecognizable termination is NOT success — the absence of
 *     verification is NEVER compensated by attributing success). */
export function deriveContributionOutcome(ev: ObjectiveMissionEvidence | undefined): ContributionOutcome {
  if (!ev || typeof ev.status !== "string" || ev.status.length === 0) return "indeterminate";
  if (ev.status !== "CLOSED") return "indeterminate";
  const rawReason = typeof ev.terminalReason === "string" ? ev.terminalReason.trim().toLowerCase() : "";
  // C-W08-R (REV-C-001-06): the REAL ChatRuntime terminal reason
  // carries the "run:" prefix (chat.ts #finalizeRun:
  // "run:" + stopReason — e.g. "run:completed"). The derivation
  // NORMALIZES the KNOWN runtime prefix so the runtime's terminal
  // format is RECOGNIZED while the journal value stays INTACT (the
  // fold exposes it BY VALUE). An UNKNOWN reason stays
  // indeterminate (conservative — NO widening of the success set).
  const reason = rawReason.startsWith("run:") ? rawReason.slice(4) : rawReason;
  const es = ev.effectState;
  const effectsUnclear = es !== undefined && (es.uncertain > 0 || es.settled < es.dispatches);
  if (reason === "completed" || reason === "success") return effectsUnclear ? "indeterminate" : "succeeded";
  if (
    reason === "deadline_elapsed" || reason === "deadline" || reason === "timeout" ||
    reason === "authority_lost" || reason === "failed" || reason === "failure" ||
    reason === "cancelled" || reason === "error" || reason === "aborted"
  ) {
    return "failed";
  }
  return "indeterminate";
}

/** C-W05: the authoritative evidence port — a READ-ONLY BY VALUE view of
 *  the B-003 mission journal (structural: MissionJournal satisfies the
 *  shape through an inspect/fold adapter). When an ObjectiveRuntime is
 *  wired with this port, progression is EVIDENCE-BASED:
 *   - a contribution referencing a mission the journal does NOT know is
 *     REFUSED (fail closed — no authoritative source, no contribution);
 *   - the OWNER-PRINCIPAL filter applies: only the objective OWNER's
 *     principal may contribute (a mismatch — or an unverifiable principal
 *     — is REFUSED);
 *   - "succeeded" WITHOUT authoritative evidence is REFUSED: only a
 *     mission the journal CLOSED (the journal's own close invariant
 *     guarantees no uncertain dispatch behind a CLOSED) may be recorded
 *     "succeeded".
 *  When the port is ABSENT the runtime keeps its historical behaviour
 *  (contribution ids are the dedup key); the wired gateway always wires
 *  the port, so the governed path is always evidence-based. */
/** C-F04-R2 (REV-C-001-09): the AUTHORITATIVE attestation for a mission's
 *  operation — FOLDED from the B-003 journal (the reconciled attest_effect
 *  record + the dispatch_intent's verifyRef), BY VALUE. NOT derived from
 *  the caller-supplied registration fields: registerVerifiedEffect REQUIRES
 *  it for PROVENANCE (a self-consistent but UNATTESTED attestation is
 *  REFUSED). `undefined` = the journal fold carries NO conclusive
 *  attestation (fail closed: no provenance). */
export interface ObjectiveMissionAttestation {
  dispatchKey: string;
  capability: string;
  executionId: string;
  verifyRefDigest: string;
  attestedOutcome: string;
  /** The mission's journal status (the fold's own predicate). */
  missionStatus: string;
  /** FCL-03 (REV-C-001-10): the CANONICAL effect identifier DERIVED from
   *  the durable evidence — the journal's own per-operation identity (the
   *  dispatchKey). registerVerifiedEffect REQUIRES the declared effectRef
   *  to EQUAL it: an authentic attestation tied to an ALTERED identifier
   *  is REFUSED (the journal NEVER stores the caller's label; semantic
   *  correlation unavailable => the effectRef is NEVER registered). */
  canonicalEffectRef?: string;
}

export interface ObjectiveEvidencePort {
  /** The journal's authoritative state for a mission BY VALUE. `undefined`
   *  = the journal does NOT know the mission (fail closed: NO evidence). */
  missionState(missionId: string): ObjectiveMissionEvidence | undefined;
  /** C-F04-R2: the AUTHORITATIVE attestation from the journal FOLD. The
   *  wired gateway ALWAYS wires it; registerVerifiedEffect FAILS CLOSED
   *  when it is absent (no provenance source). */
  attestationFor?(missionId: string): ObjectiveMissionAttestation | undefined;
}

/** C-F04-R (REV-C-001-08): the EVIDENCE-CORRELATED effect registration
 *  input — the attestation is passed BY VALUE (R-4 — the journal is
 *  NEVER written through the runtime surface): the host verifier (or
 *  the witness) reads the AUTHORITATIVE journal + the transport and
 *  attests the correlation; the RUNTIME enforces it (the correlation
 *  control lives in the runtime, NOT in the caller). */
export interface VerifiedEffectRegistrationInput {
  /** The mission the attestation belongs to (the contribution's mission). */
  missionId: string;
  /** The effect being registered (among the proposed effects). */
  effectRef: string;
  /** The declared capability (the intent's verifyRef capability). */
  capability: string;
  /** The executing device (evidence.deviceId). */
  deviceId: string;
  /** The mission's PROPOSED effects (contract f4f660e) — effectRef must
   *  be among them (an uncorrelated effect never grows the registry). */
  proposedEffects: readonly string[];
  /** The BY-VALUE attestation (the journal's reconciled attest_effect
   *  line + the intent's digest, read by the host verifier). */
  attestation: {
    schemaVersion: string;
    dispatchKey: string;
    verifyRefDigest: string;
    executionId: string;
    attestedOutcome: string;
    evidence: {
      missionId: string;
      dispatchKey: string;
      capability: string;
      verifyRefDigest: string;
      state: string;
      deviceId: string;
    };
    missionClosed: boolean;
  };
}

export interface ObjectiveRuntimeOptions {
  /** Store directory (created 0o700 if missing). */
  stateDir: string;
  /** Test seam: clock. */
  now?: () => number;
  /** Audit sink (lifecycle transitions / revisions / aggregate consumption /
   *  replay refusals). */
  audit?: (decision: { op: string; detail: string }) => void;
  /** C-W05: the authoritative B-003 journal evidence port (read-only, BY
   *  VALUE). When wired, contributions are EVIDENCE-BASED (no "succeeded"
   *  without a CLOSED mission; owner-principal filter; mission-keyed
   *  idempotent reconstruction). */
  evidence?: ObjectiveEvidencePort;
  /** C-W04-R: the per-mission aggregate envelope caps (BI-10). Absent =>
   *  the envelope ACCUMULATES unconditionally (no cap enforcement);
   *  configured => an EXHAUSTED envelope REFUSES the inference (fail
   *  closed — the provider receives ZERO requests). */
  missionEnvelope?: MissionEnvelopeCap;
}

/** PO-11 checkReplay result. The S-D surface reads `.allowed` /
 *  `.refusedEffects`; the S-C gate ports (presence-control-plane /
 *  presence-routing) read `.ok` / `.reason`. BOTH shapes are carried
 *  additively — same verdict, no consumer changes needed. */
export interface ReplayCheckResult {
  /** TRUE when NO proposed effect collides with an already-applied verified
   *  effect (or when the proposal carries no authoritative binding). */
  allowed: boolean;
  /** The proposed effects that COLLIDE with the registry (by journal
   *  value) — the ones the Control Decision Gate must refuse. */
  refusedEffects: string[];
  /** S-C gate-port alias of `.allowed` (the control plane / routing read
   *  `.ok` when wiring ObjectiveRuntime as the PO-11 port). */
  ok: boolean;
  /** S-C gate-port refusal detail (present when the check REFUSED). */
  reason?: string;
}

/** PO-7 lifecycle transition table (terminal states authorize NO new work). */
const LIFECYCLE_TRANSITIONS: Readonly<Record<ObjectiveLifecycle, readonly ObjectiveLifecycle[]>> = {
  active: ["suspended", "blocked", "completed", "cancelled"],
  suspended: ["active", "blocked", "cancelled"],
  blocked: ["active", "suspended", "cancelled"],
  completed: [],
  cancelled: [],
};

interface ObjectiveHistoryEntry {
  objectiveId: string;
  from: ObjectiveLifecycle;
  to: ObjectiveLifecycle;
  reason?: string;
  revision: number;
  at: number;
}

interface GoalLineageEntry {
  revision: number;
  goal: string;
  at: number;
}

interface ObjectivesFile {
  version: number;
  savedAt: number;
  objectives: PersistentObjective[];
  history: ObjectiveHistoryEntry[];
  goalLineage: Record<string, GoalLineageEntry[]>;
  /** C-W04-R: the VERIFIED mission-inference reservations (durable,
   *  monotonic — the envelope NEVER re-credits across restarts). */
  missionReservations?: MissionInferenceReservation[];
}

interface ContributionsFile {
  version: number;
  savedAt: number;
  contributions: ObjectiveContribution[];
}

interface HandoffsFile {
  version: number;
  savedAt: number;
  handoffs: Array<{ handoffId: string; objectiveId: string; fromMissionId?: string; toMissionId?: string; ref: HandoffRef; recordedAt: number }>;
}

function isObj(x: unknown): x is Record<string, any> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function nonEmpty(v: unknown, field: string): string {
  if (typeof v !== "string" || v.length === 0) throw new ObjectiveInputError(`${field} must be a non-empty string`);
  return v;
}

function randomId(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

const LIFECYCLES: readonly ObjectiveLifecycle[] = ["active", "suspended", "blocked", "completed", "cancelled"];
const ROLES: readonly ContributionRole[] = ["primary", "supporting", "verification", "replan"];
const OUTCOMES: readonly ContributionOutcome[] = ["succeeded", "failed", "indeterminate", "pending"];

// ============================================================================
// ObjectiveRuntime
// ============================================================================

export class ObjectiveRuntime {
  #storeDir: string;
  #objectivesFile: string;
  #contributionsFile: string;
  #handoffsFile: string;
  #opts: ObjectiveRuntimeOptions;
  #objectives = new Map<string, PersistentObjective>();
  #contributions = new Map<string, ObjectiveContribution>(); // contributionId -> contribution
  #handoffs: Array<{ handoffId: string; objectiveId: string; fromMissionId?: string; toMissionId?: string; ref: HandoffRef; recordedAt: number }> = [];
  #history: ObjectiveHistoryEntry[] = [];
  #goalLineage = new Map<string, GoalLineageEntry[]>();
  /** C-W04-R: the VERIFIED mission-inference reservations (the per-mission
   *  envelope accumulates from these; monotonic — never re-credited). */
  #missionReservations: MissionInferenceReservation[] = [];
  #loaded = false;
  /** C-W05: the authoritative evidence port (ABSENT => historical
   *  behaviour; the governed gateway always wires it). */
  #evidence: ObjectiveEvidencePort | undefined;

  constructor(opts: ObjectiveRuntimeOptions) {
    if (!opts || typeof opts.stateDir !== "string" || opts.stateDir.length === 0) {
      throw new ObjectiveRuntimeError("ObjectiveRuntime requires { stateDir }");
    }
    this.#storeDir = opts.stateDir;
    this.#objectivesFile = path.join(this.#storeDir, "objectives.json");
    this.#contributionsFile = path.join(this.#storeDir, "contributions.json");
    this.#handoffsFile = path.join(this.#storeDir, "handoffs.json");
    this.#opts = opts;
    // C-W05: the evidence port must be a FUNCTIONAL shape when supplied
    // (fail closed: a malformed port is NO evidence, never a silent pass).
    if (opts.evidence !== undefined && (typeof opts.evidence !== "object" || typeof opts.evidence.missionState !== "function")) {
      throw new ObjectiveRuntimeError("ObjectiveRuntime: options.evidence must be an ObjectiveEvidencePort { missionState } (fail closed)");
    }
    this.#evidence = opts.evidence;
    fs.mkdirSync(this.#storeDir, { recursive: true, mode: 0o700 });
  }

  // --------------------------------------------------------------------------
  // Load / persist (three sibling atomic stores; fail closed on corruption)
  // --------------------------------------------------------------------------

  load(): void {
    if (this.#loaded) return;
    this.#loaded = true;
    // Fail closed: an unreadable store must NEVER silently restart empty
    // (aggregate accounting / lineage would be lost — PO-9).
    if (fs.existsSync(this.#objectivesFile)) {
      let raw: unknown;
      try {
        raw = JSON.parse(fs.readFileSync(this.#objectivesFile, "utf8"));
      } catch (err) {
        throw new ObjectiveStoreCorruptionError(`objectives store unreadable (fail closed): ${String(err)}`);
      }
      if (!isObj(raw) || raw.version !== OBJECTIVE_STORE_VERSION || !Array.isArray(raw.objectives)) {
        throw new ObjectiveStoreCorruptionError("objectives store has an unsupported shape (fail closed)");
      }
      for (const o of raw.objectives as unknown[]) {
        if (!isObj(o) || typeof o.objectiveId !== "string" || !LIFECYCLES.includes(o.lifecycle as ObjectiveLifecycle)) {
          throw new ObjectiveStoreCorruptionError("objective record is malformed (fail closed)");
        }
        this.#objectives.set(o.objectiveId as string, o as unknown as PersistentObjective);
      }
      this.#history = Array.isArray(raw.history) ? (raw.history as ObjectiveHistoryEntry[]) : [];
      // goalLineage persists as a RECORD (JSON) but the live field is a Map:
      // convert on load (Object.fromEntries/.set/.get all require the Map).
      const lineageRaw = isObj(raw.goalLineage) ? (raw.goalLineage as Record<string, GoalLineageEntry[]>) : {};
      this.#goalLineage = new Map(Object.entries(lineageRaw));
      // C-W04-R: the verified mission-inference reservations restore as-is
      // (the envelope NEVER re-credits across restarts — monotonic, B-N05).
      this.#missionReservations = Array.isArray(raw.missionReservations)
        ? (raw.missionReservations as MissionInferenceReservation[])
        : [];
    }
    if (fs.existsSync(this.#contributionsFile)) {
      let raw: unknown;
      try {
        raw = JSON.parse(fs.readFileSync(this.#contributionsFile, "utf8"));
      } catch (err) {
        throw new ObjectiveStoreCorruptionError(`contributions store unreadable (fail closed): ${String(err)}`);
      }
      if (!isObj(raw) || raw.version !== OBJECTIVE_STORE_VERSION || !Array.isArray(raw.contributions)) {
        throw new ObjectiveStoreCorruptionError("contributions store has an unsupported shape (fail closed)");
      }
      for (const c of raw.contributions as unknown[]) {
        if (!isObj(c) || typeof c.contributionId !== "string" || typeof c.objectiveId !== "string") {
          throw new ObjectiveStoreCorruptionError("contribution record is malformed (fail closed)");
        }
        this.#contributions.set(c.contributionId as string, c as unknown as ObjectiveContribution);
      }
    }
    if (fs.existsSync(this.#handoffsFile)) {
      let raw: unknown;
      try {
        raw = JSON.parse(fs.readFileSync(this.#handoffsFile, "utf8"));
      } catch (err) {
        throw new ObjectiveStoreCorruptionError(`handoffs store unreadable (fail closed): ${String(err)}`);
      }
      if (!isObj(raw) || raw.version !== OBJECTIVE_STORE_VERSION || !Array.isArray(raw.handoffs)) {
        throw new ObjectiveStoreCorruptionError("handoffs store has an unsupported shape (fail closed)");
      }
      this.#handoffs = raw.handoffs as Array<{ handoffId: string; objectiveId: string; fromMissionId?: string; toMissionId?: string; ref: HandoffRef; recordedAt: number }>;
    }
  }

  #persistObjectives(): void {
    const file: ObjectivesFile = {
      version: OBJECTIVE_STORE_VERSION,
      savedAt: this.#now(),
      objectives: [...this.#objectives.values()],
      history: this.#history,
      goalLineage: Object.fromEntries(this.#goalLineage),
      // C-W04-R: the verified mission-inference reservations are DURABLE
      // (the same atomic file as the accounting they feed — an exhausted
      // envelope survives restarts; no re-credit, B-N05).
      missionReservations: this.#missionReservations,
    };
    atomicWrite(this.#objectivesFile, JSON.stringify(file, null, 2), 0o600);
  }

  #persistContributions(): void {
    const file: ContributionsFile = {
      version: OBJECTIVE_STORE_VERSION,
      savedAt: this.#now(),
      contributions: [...this.#contributions.values()],
    };
    atomicWrite(this.#contributionsFile, JSON.stringify(file, null, 2), 0o600);
  }

  #persistHandoffs(): void {
    const file: HandoffsFile = {
      version: OBJECTIVE_STORE_VERSION,
      savedAt: this.#now(),
      handoffs: this.#handoffs,
    };
    atomicWrite(this.#handoffsFile, JSON.stringify(file, null, 2), 0o600);
  }

  #now(): number { return this.#opts.now ? this.#opts.now() : Date.now(); }

  #require(objectiveId: string, op: string): PersistentObjective {
    this.load();
    const o = this.#objectives.get(String(objectiveId));
    if (!o) throw new ObjectiveInputError(`${op}: unknown objective ${objectiveId}`);
    return o;
  }

  // --------------------------------------------------------------------------
  // createObjective / getObjective / list (PO-8 owner isolation)
  // --------------------------------------------------------------------------

  /** Create an objective. Aggregate accounting (PO-5/PO-9) is MANDATORY: it
   *  is initialized here (zeros + explicit period start) and can never be
   *  absent. The governed flag is persisted (TS-9). */
  createObjective(input: ObjectiveCreateInput): PersistentObjective {
    this.load();
    const goal = nonEmpty(input?.goal, "goal");
    const ownerPrincipalId = nonEmpty(input?.ownerPrincipalId, "ownerPrincipalId");
    const objectiveId = input.objectiveId !== undefined ? nonEmpty(input.objectiveId, "objectiveId") : "obj-" + randomId();
    if (this.#objectives.has(objectiveId)) {
      throw new ObjectiveInputError(`createObjective: objectiveId ${objectiveId} already exists`);
    }
    const now = this.#now();
    // C-F02-R2 (REV-C-001-10): the LOGICAL-OWNER BINDING is host-set at
    // creation (authoritative + persisted); a BLANK value is a caller
    // error (nonEmpty fails closed). ABSENT stays ABSENT — NO automatic
    // migration from the current caller is EVER performed.
    const logicalOwnerBinding = input.logicalOwnerPrincipalId !== undefined ? nonEmpty(input.logicalOwnerPrincipalId, "logicalOwnerPrincipalId") : undefined;
    const objective: PersistentObjective = {
      schemaVersion: "persistent-objective-v1",
      objectiveId,
      goal,
      ownerPrincipalId,
      ...(logicalOwnerBinding !== undefined ? { logicalOwnerPrincipalId: logicalOwnerBinding } : {}),
      lifecycle: "active",
      revision: 1,
      ...(input.horizon !== undefined ? { horizon: input.horizon } : {}),
      aggregateAccounting: {
        wakesUsed: 0,
        inferencesUsed: 0,
        tokensReserved: 0,
        missionsAuthorized: 0,
        periodStart: now,
      },
      contributions: [],
      governed: input.governed === true,
      createdAt: now,
      updatedAt: now,
    };
    this.#objectives.set(objectiveId, objective);
    this.#goalLineage.set(objectiveId, [{ revision: 1, goal, at: now }]);
    this.#persistObjectives();
    this.#opts.audit?.({ op: "objective", detail: `created ${objectiveId} (owner ${ownerPrincipalId})` });
    return objective;
  }

  getObjective(objectiveId: string): PersistentObjective | null {
    this.load();
    return this.#objectives.get(String(objectiveId)) ?? null;
  }

  // ------------------------------------------------------------------------
  // C-F03 (REV-C-001-07): ONE ACTIVE MUTATING MISSION PER OBJECTIVE —
  // durable ownership + refusal of the subsequent launches under
  // uncertainty. The claim is the AUTHORITY: an empty contribution
  // registry NEVER proves the absence of prior/concurrent work. The
  // claim is persisted with the objective (objectives.json) and is
  // released ONLY by a recorded, non-indeterminate resolution (the
  // gateway bookend) — an uncertain launch KEEPS it (fail closed).
  // ------------------------------------------------------------------------

  /** The durable mutating-mission claim of an objective (null = free). */
  activeMissionClaim(objectiveId: string): { wakeId: string; claimedAt: number } | null {
    this.load();
    const claim = this.#objectives.get(String(objectiveId))?.activeMissionClaim;
    if (!claim) return null;
    return { wakeId: String(claim.wakeId), claimedAt: Number(claim.claimedAt) };
  }

  /** Claim the objective's mutating slot for `wakeId`. Idempotent for
   *  the SAME wake (a recovery re-fire never deadlocks); a DIFFERENT
   *  wake is refused while the claim stands (durable ownership). */
  claimMutatingMission(objectiveId: string, wakeId: string): { claimed: true } | { claimed: false; holder: string } {
    this.load();
    const objective = this.#objectives.get(String(objectiveId));
    if (!objective) throw new Error("claimMutatingMission: unknown objective " + String(objectiveId));
    const existing = objective.activeMissionClaim;
    if (existing !== undefined) {
      if (String(existing.wakeId) === String(wakeId)) return { claimed: true };
      return { claimed: false, holder: String(existing.wakeId) };
    }
    objective.activeMissionClaim = { wakeId: String(wakeId), claimedAt: this.#now() };
    objective.updatedAt = this.#now();
    this.#persistObjectives();
    this.#opts.audit?.({ op: "objective", detail: "claimed the mutating-mission slot of " + String(objectiveId) + " (wake " + String(wakeId) + ")" });
    return { claimed: true };
  }

  /** Release the claim — ONLY its holder wake can release it (ownership;
   *  another wake's claim is NEVER released). Returns whether released. */
  releaseMutatingMission(objectiveId: string, wakeId: string): boolean {
    this.load();
    const objective = this.#objectives.get(String(objectiveId));
    const existing = objective?.activeMissionClaim;
    if (!objective || existing === undefined) return false;
    if (String(existing.wakeId) !== String(wakeId)) return false;
    delete objective.activeMissionClaim;
    objective.updatedAt = this.#now();
    this.#persistObjectives();
    this.#opts.audit?.({ op: "objective", detail: "released the mutating-mission slot of " + String(objectiveId) + " (wake " + String(wakeId) + ")" });
    return true;
  }

  /** PO-8 owner isolation: queries are filtered by owner principal. */
  list(opts: ObjectiveListOptions = {}): PersistentObjective[] {
    this.load();
    const out = [...this.#objectives.values()];
    const filtered = out.filter((o) => {
      if (opts.ownerPrincipalId !== undefined && o.ownerPrincipalId !== opts.ownerPrincipalId) return false;
      if (opts.lifecycle !== undefined && o.lifecycle !== opts.lifecycle) return false;
      return true;
    });
    filtered.sort((a, b) => b.updatedAt - a.updatedAt);
    return filtered;
  }


  // --------------------------------------------------------------------------
  // setLifecycle (PO-7) + reviseGoal (PO-8) + governed (TS-9)
  // --------------------------------------------------------------------------

  /** PO-7: explicit lifecycle transition, recorded with a revision bump +
   *  audit trail. completed/cancelled are TERMINAL: they authorize NO new
   *  missions and accept NO further transitions (THROWS from them). */
  setLifecycle(objectiveId: string, to: ObjectiveLifecycle, reason?: string): PersistentObjective {
    const o = this.#require(objectiveId, "setLifecycle");
    if (!LIFECYCLES.includes(to)) throw new ObjectiveInputError(`setLifecycle: unknown lifecycle ${String(to)}`);
    const from = o.lifecycle;
    if (from === to) return o; // idempotent
    const allowed = LIFECYCLE_TRANSITIONS[from];
    if (!allowed.includes(to)) {
      throw new ObjectiveLifecycleError(`setLifecycle: illegal lifecycle transition ${from} -> ${to}${allowed.length === 0 ? " (terminal state authorizes no further transitions — PO-7)" : ""}`);
    }
    o.lifecycle = to;
    o.revision += 1;
    o.updatedAt = this.#now();
    this.#history.push({ objectiveId: o.objectiveId, from, to, ...(reason !== undefined ? { reason } : {}), revision: o.revision, at: o.updatedAt });
    this.#persistObjectives();
    this.#opts.audit?.({ op: "objective", detail: `lifecycle ${o.objectiveId}: ${from} -> ${to} (revision ${o.revision})` });
    return o;
  }

  /** PO-8: goal-text revision. Bumping the revision INVALIDATES stale
   *  decisions/missions bound to an older revision (the Control Decision
   *  Gate — S-C — refuses them; currentRevision() exposes the check input).
   *  The lineage is recorded in the objective store (sibling, R-4). */
  reviseGoal(objectiveId: string, goal: string): PersistentObjective {
    const o = this.#require(objectiveId, "reviseGoal");
    const g = nonEmpty(goal, "goal");
    if (g === o.goal) return o; // idempotent
    if (o.lifecycle === "completed" || o.lifecycle === "cancelled") {
      throw new ObjectiveLifecycleError(`reviseGoal: a ${o.lifecycle} objective is terminal`);
    }
    o.goal = g;
    o.revision += 1;
    o.updatedAt = this.#now();
    const lineage = this.#goalLineage.get(objectiveId) ?? [];
    lineage.push({ revision: o.revision, goal: g, at: o.updatedAt });
    this.#goalLineage.set(objectiveId, lineage);
    this.#persistObjectives();
    this.#opts.audit?.({ op: "objective", detail: `goal revised for ${objectiveId} (revision ${o.revision}) — stale-bound decisions are invalidated (PO-8)` });
    return o;
  }

  /** PO-8 check input for the Control Decision Gate: the CURRENT revision. */
  currentRevision(objectiveId: string): number {
    return this.#require(objectiveId, "currentRevision").revision;
  }

  /** PO-8: TRUE when a decision/mission bound to `revision` is still current. */
  isRevisionCurrent(objectiveId: string, revision: number): boolean {
    return this.#require(objectiveId, "isRevisionCurrent").revision === revision;
  }

  goalLineage(objectiveId: string): readonly GoalLineageEntry[] {
    this.load();
    return (this.#goalLineage.get(String(objectiveId)) ?? []).slice();
  }

  lifecycleHistory(objectiveId: string): readonly ObjectiveHistoryEntry[] {
    this.load();
    return this.#history.filter((h) => h.objectiveId === String(objectiveId)).slice();
  }

  /** TS-9/A-8: the governed flag is persisted on the objective and is
   *  NON-DOWNGRADEABLE — disabling the opt-in never restores legacy routing
   *  for already-governed work (policy_downgrade: FORBIDDEN). */
  setGoverned(objectiveId: string, governed: boolean): PersistentObjective {
    const o = this.#require(objectiveId, "setGoverned");
    if (o.governed && governed === false) {
      throw new ObjectiveRuntimeError(`setGoverned: policy downgrade FORBIDDEN — ${objectiveId} is already governed (TS-9/A-8)`);
    }
    if (o.governed === (governed === true)) return o;
    o.governed = governed === true;
    o.updatedAt = this.#now();
    this.#persistObjectives();
    this.#opts.audit?.({ op: "objective", detail: `governed=${String(o.governed)} persisted on ${objectiveId}` });
    return o;
  }

  // --------------------------------------------------------------------------
  // Aggregate accounting (PO-5/PO-9 MANDATORY + monotonic; never re-credit)
  // --------------------------------------------------------------------------

  /** PO-5/PO-9: consume the objective's aggregate accounting. MONOTONIC
   *  (B-N05 discipline): deltas are non-negative integers only; counters
   *  never decrease; periodStart is IMMUTABLE (restart/regression never
   *  re-credit). A new missionId NEVER resets this accounting. Consumed by
   *  the Control Decision Gate as the additional cap on initiative. */
  consumeAggregate(objectiveId: string, delta: AggregateDelta): ObjectiveAggregateAccounting {
    const o = this.#require(objectiveId, "consumeAggregate");
    const acc = o.aggregateAccounting;
    if (!isObj(acc)) throw new ObjectiveStoreCorruptionError(`objective ${objectiveId} lacks aggregate accounting (PO-9 mandatory)`);
    const dWakes = nonNegInt(delta?.wakes, "wakes");
    const dInferences = nonNegInt(delta?.inferences, "inferences");
    const dTokens = nonNegInt(delta?.tokensReserved, "tokensReserved");
    const dMissions = nonNegInt(delta?.missionsAuthorized, "missionsAuthorized");
    // C-W04-R (REV-C-001-06 residual, PROVIDER_AND_MISSION_ACCOUNTING):
    // EVERY inference consumes against the objective's accounting ONLY
    // behind a VERIFIED mission reservation tied to the REAL B-003
    // missionId (fail closed — a synthetic/eval envelope id NEVER passes;
    // runMissionInference is the ONLY sanctioned reservation path).
    if (dInferences > 0) {
      const mId = typeof delta?.missionId === "string" ? (delta.missionId as string).trim() : "";
      if (!mId) {
        throw new MissionReservationRefusalError(`consumeAggregate: ${dInferences} inference(s) on ${objectiveId} WITHOUT a missionId — every inference requires a VERIFIED mission reservation (fail closed; C-W04-R)`);
      }
      let reserved = 0;
      for (const r of this.#missionReservations) {
        if (r.objectiveId === o.objectiveId && r.missionId === mId && r.verified === true) reserved += r.inferences;
      }
      if (reserved < dInferences) {
        throw new MissionReservationRefusalError(`consumeAggregate: mission ${mId} has NO verified reservation covering ${dInferences} inference(s) on ${objectiveId} (verified reserved: ${reserved}) — REFUSED (fail closed; C-W04-R)`);
      }
    }
    const next: ObjectiveAggregateAccounting = {
      wakesUsed: acc.wakesUsed + dWakes,
      inferencesUsed: acc.inferencesUsed + dInferences,
      tokensReserved: acc.tokensReserved + dTokens,
      missionsAuthorized: acc.missionsAuthorized + dMissions,
      // periodStart immutable: never re-credited on restart.
      periodStart: acc.periodStart,
    };
    o.aggregateAccounting = next;
    o.updatedAt = this.#now();
    this.#persistObjectives();
    this.#opts.audit?.({ op: "aggregate", detail: `consumed on ${objectiveId}: wakes+${dWakes} inferences+${dInferences} tokens+${dTokens} missions+${dMissions}` });
    return next;
  }

  aggregateAccounting(objectiveId: string): ObjectiveAggregateAccounting {
    return this.#require(objectiveId, "aggregateAccounting").aggregateAccounting;
  }

  // --------------------------------------------------------------------------
  // C-W04-R (REV-C-001-06 residual) — VERIFIED mission-inference
  // reservations + the per-mission envelope (PROVIDER_AND_MISSION_ACCOUNTING)
  // --------------------------------------------------------------------------

  /** C-W04-R: the per-mission reserved totals (BY VALUE, verified
   *  reservations only). */
  #missionEnvelopeUsed(objectiveId: string, missionId: string): { inferences: number; tokensReserved: number } {
    this.load();
    let inferences = 0;
    let tokensReserved = 0;
    for (const r of this.#missionReservations) {
      if (r.objectiveId === objectiveId && r.missionId === missionId && r.verified === true) {
        inferences += r.inferences;
        tokensReserved += r.tokensReserved;
      }
    }
    return { inferences, tokensReserved };
  }

  /** C-W04-R: the envelope usage reader (reserved vs cap). `remaining`
   *  carries ONLY the capped dimensions (clamped at 0); an absent cap
   *  dimension is uncapped (the envelope still ACCUMULATES
   *  unconditionally). */
  missionEnvelopeUsage(objectiveId: string, missionId: string): {
    objectiveId: string;
    missionId: string;
    reserved: { inferences: number; tokensReserved: number };
    cap?: { inferences?: number; tokensReserved?: number };
    remaining?: { inferences?: number; tokensReserved?: number };
  } {
    const objId = String(objectiveId);
    const mId = String(missionId);
    const used = this.#missionEnvelopeUsed(objId, mId);
    const cap = this.#opts.missionEnvelope;
    const out: {
      objectiveId: string;
      missionId: string;
      reserved: { inferences: number; tokensReserved: number };
      cap?: { inferences?: number; tokensReserved?: number };
      remaining?: { inferences?: number; tokensReserved?: number };
    } = { objectiveId: objId, missionId: mId, reserved: used };
    if (cap) {
      out.cap = {
        ...(cap.inferences !== undefined ? { inferences: cap.inferences } : {}),
        ...(cap.tokensReserved !== undefined ? { tokensReserved: cap.tokensReserved } : {}),
      };
      out.remaining = {
        ...(cap.inferences !== undefined ? { inferences: Math.max(0, cap.inferences - used.inferences) } : {}),
        ...(cap.tokensReserved !== undefined ? { tokensReserved: Math.max(0, cap.tokensReserved - used.tokensReserved) } : {}),
      };
    }
    return out;
  }

  /** C-W04-R (REV-C-001-06 residual, PROVIDER_AND_MISSION_ACCOUNTING):
   *  EVERY inference runs ONLY behind a MANDATORY VERIFIED reservation
   *  tied to the REAL B-003 missionId (NOT a synthetic/eval one).
   *  FAIL CLOSED on every unverifiable case:
   *   - no launch binding AND no evidence port wired   -> REFUSE;
   *   - the journal does NOT know the mission          -> REFUSE (a
   *     synthetic "eval:"/"wake:" id is NEVER journal-known);
   *   - the launch binding is not a routing-issued
   *     MissionLaunchReservation, or its missionId
   *     does NOT match                                 -> REFUSE;
   *   - the mission envelope is EXHAUSTED              -> REFUSE — the
   *     `execute` callback (the provider call) NEVER runs
   *     (the provider receives ZERO requests);
   *   - the objective is TERMINAL (PO-7)               -> REFUSE.
   *  The reservation is DURABLE + MONOTONIC (B-N05: never re-credit; a
   *  failed execute NEVER refunds) and consumes the objective's aggregate
   *  accounting through the SAME consumeAggregate primitive (which
   *  re-checks the verified-reservation chokepoint). */
  async runMissionInference<T = unknown>(objectiveId: string, input: MissionInferenceInput): Promise<T> {
    this.load();
    const o = this.#require(objectiveId, "runMissionInference");
    // PO-7: a TERMINAL objective authorizes NO new work.
    if (o.lifecycle === "completed" || o.lifecycle === "cancelled") {
      throw new ObjectiveLifecycleError(`runMissionInference: objective ${o.objectiveId} is ${o.lifecycle} — terminal (PO-7 authorizes no new work; C-W04-R)`);
    }
    const missionId = nonEmpty(input?.missionId, "missionId");
    const inferences = input?.inferences === undefined ? 1 : nonNegInt(input.inferences, "inferences");
    const tokensReserved = input?.tokensReserved === undefined ? 0 : nonNegInt(input.tokensReserved, "tokensReserved");
    if (typeof input?.execute !== "function") {
      throw new ObjectiveInputError("runMissionInference: execute (the provider call) must be a function");
    }
    // ---- VERIFIED gate (fail closed on every unverifiable case) ----
    const binding = input?.launchBinding;
    if (binding !== undefined) {
      // The routing-issued launch binding: the mission is opened INSIDE
      // chat (B3-1), so a freshly routed mission is NOT journal-known
      // yet — the DURABLE launch reservation is the authoritative
      // pre-open identity (the SAME shape the wake ledger validates).
      if (!isObj(binding)) {
        throw new MissionReservationRefusalError("runMissionInference: launchBinding must be the routing-issued MissionLaunchReservation (fail closed; C-W04-R)");
      }
      if (binding.schemaVersion !== "mission-launch-reservation-v1") {
        throw new MissionReservationRefusalError(`runMissionInference: launchBinding.schemaVersion "${String(binding.schemaVersion)}" is NOT "mission-launch-reservation-v1" — only the routing-issued launch identity verifies a mission inference (fail closed; C-W04-R)`);
      }
      const boundMissionId = typeof binding.missionId === "string" ? binding.missionId.trim() : "";
      if (boundMissionId.length === 0 || boundMissionId !== missionId) {
        throw new MissionReservationRefusalError(`runMissionInference: missionId "${missionId}" does NOT match the launch binding missionId "${boundMissionId}" — the envelope is tied to the REAL B-003 missionId ONLY (fail closed; C-W04-R)`);
      }
    } else {
      const port = this.#evidence;
      if (!port) {
        throw new MissionReservationRefusalError("runMissionInference: NO authoritative evidence port is wired and NO launch binding was supplied — the reservation CANNOT be verified (fail closed; C-W04-R)");
      }
      let ev: ObjectiveMissionEvidence | undefined;
      try {
        ev = port.missionState(missionId);
      } catch (err) {
        throw new MissionReservationRefusalError(`runMissionInference: the authoritative journal evidence for mission ${missionId} could not be read (${String(err instanceof Error ? err.message : err)}) — REFUSED (fail closed; C-W04-R)`);
      }
      if (!ev || typeof ev.status !== "string" || ev.status.length === 0) {
        throw new MissionReservationRefusalError(`runMissionInference: mission ${missionId} is UNKNOWN to the authoritative B-003 journal — a synthetic/eval missionId is NEVER reservable (fail closed; C-W04-R)`);
      }
    }
    // ---- ENVELOPE (BI-10): accumulated for EVERY missionId; enforced
    // when options.missionEnvelope is configured — an EXHAUSTED envelope
    // REFUSES (fail closed) and the provider call NEVER happens. ----
    const cap = this.#opts.missionEnvelope;
    const used = this.#missionEnvelopeUsed(o.objectiveId, missionId);
    if (cap) {
      if (cap.inferences !== undefined) {
        capInt(cap.inferences, "missionEnvelope.inferences");
        if (used.inferences + inferences > cap.inferences) {
          throw new MissionReservationRefusalError(`runMissionInference: mission envelope EXHAUSTED for mission ${missionId} on ${o.objectiveId} — inferences reserved ${used.inferences} + requested ${inferences} > envelope cap ${cap.inferences} (BI-10: retries are not unlimited; the provider receives ZERO requests; fail closed; C-W04-R)`);
        }
      }
      if (cap.tokensReserved !== undefined) {
        capInt(cap.tokensReserved, "missionEnvelope.tokensReserved");
        if (used.tokensReserved + tokensReserved > cap.tokensReserved) {
          throw new MissionReservationRefusalError(`runMissionInference: mission envelope EXHAUSTED for mission ${missionId} on ${o.objectiveId} — tokens reserved ${used.tokensReserved} + requested ${tokensReserved} > envelope cap ${cap.tokensReserved} (BI-10; fail closed; C-W04-R)`);
        }
      }
    }
    // ---- COMMIT: the verified reservation is durable BEFORE the
    // provider call; the aggregate accounting rides the SAME monotonic
    // consumeAggregate primitive (a failed execute NEVER re-credits). ----
    const reservation: MissionInferenceReservation = {
      schemaVersion: "mission-inference-reservation-v1",
      reservationId: "mir-" + randomId(),
      objectiveId: o.objectiveId,
      missionId,
      verified: true,
      inferences,
      tokensReserved,
      reservedAt: this.#now(),
    };
    this.#missionReservations.push(reservation);
    this.#persistObjectives();
    this.consumeAggregate(o.objectiveId, { inferences, tokensReserved, missionId });
    this.#opts.audit?.({ op: "mission-inference", detail: `VERIFIED reservation ${reservation.reservationId}: mission ${missionId} on ${o.objectiveId} — ${inferences} inference(s), ${tokensReserved} token(s) reserved` });
    // The provider call runs ONLY behind the verified reservation.
    return (await input.execute(reservation)) as T;
  }

  // --------------------------------------------------------------------------
  // Contributions (PO-1/PO-3/PO-10/PO-11)
  // --------------------------------------------------------------------------

  /** recordContribution — register a contribution: the contributing mission
   *  is referenced BY VALUE (R-4; the journal is never written). The
   *  contribution id is appended to the objective's contributions list (by
   *  value). PO-10: an indeterminate outcome BLOCKS dependent work
   *  (objective -> blocked). */
  recordContribution(objectiveId: string, input: ContributionInput): ObjectiveContribution {
    const o = this.#require(objectiveId, "recordContribution");
    // PO-7 (lead ruling, integration phase): a TERMINAL objective
    // (completed/cancelled) authorizes NO new work — the lifecycle table
    // authorizes no transition out of a terminal state, so recording a
    // contribution against it is REFUSED (fail closed).
    if (o.lifecycle === "completed" || o.lifecycle === "cancelled") {
      throw new ObjectiveLifecycleError(`recordContribution: objective ${o.objectiveId} is ${o.lifecycle} — terminal (PO-7 authorizes no new work against a terminal objective)`);
    }
    const missionId = nonEmpty(input?.missionId, "missionId");
    if (!ROLES.includes(input.role)) throw new ObjectiveInputError(`recordContribution: role must be one of ${ROLES.join("|")}`);
    const outcome: ContributionOutcome = input.outcome ?? "pending";
    if (!OUTCOMES.includes(outcome)) throw new ObjectiveInputError(`recordContribution: outcome must be one of ${OUTCOMES.join("|")}`);
    // C-F04-R2 (REV-C-001-09, bypass B): on the AUTHORITATIVE governed
    // path (the evidence port wired) the PO-11 registry grows ONLY through
    // the ATTESTED registerVerifiedEffect surface — a contribution is NEVER
    // created with caller-supplied verifiedEffects (an unattested "verified"
    // effect is a bypass). The legacy no-port runtime keeps its historical
    // behaviour (the port docstring's contract).
    if (this.#evidence && Array.isArray(input.verifiedEffects) && input.verifiedEffects.length > 0) {
      throw new ObjectiveInputError(`recordContribution: verifiedEffects are ONLY admitted through the ATTESTED registerVerifiedEffect surface — a governed contribution NEVER carries caller-supplied verified effects (REFUSED; C-F04-R2 bypass B)`);
    }
    // C-W05 criterion 5 (idempotent post-restart reconstruction): when the
    // evidence port is wired, a mission is its OWN contribution key — an
    // already-recorded mission contribution is an IDEMPOTENT no-op (the
    // EXISTING contribution is returned; nothing is double-counted, and
    // checkReplay keeps seeing the same registry). This is what makes the
    // recovery sweep's re-observation of a closure after a restart safe.
    if (this.#evidence) {
      const existing = this.#findMissionContribution(o.objectiveId, missionId);
      if (existing) {
        this.#opts.audit?.({ op: "contribution", detail: `recordContribution: mission ${missionId} on ${o.objectiveId} already contributed (${existing.contributionId}) — IDEMPOTENT no-op (no double-counting; REV-C-001-05)` });
        return existing;
      }
    }
    // C-W05 criteria 1+2 (evidence-based progression): when the evidence
    // port is wired, EVERY contribution rests on the AUTHORITATIVE B-003
    // journal — an unknown mission is refused, the owner-principal filter
    // applies, and "succeeded" requires a journal-CLOSED mission.
    if (this.#evidence) this.#requireJournalEvidence(o, missionId, outcome, "recordContribution");
    const contributionId = input.contributionId !== undefined ? nonEmpty(input.contributionId, "contributionId") : "contrib-" + randomId();
    if (this.#contributions.has(contributionId)) {
      throw new ObjectiveInputError(`recordContribution: contributionId ${contributionId} already exists`);
    }
    const contribution: ObjectiveContribution = {
      schemaVersion: "objective-contribution-v1",
      contributionId,
      objectiveId: o.objectiveId,
      missionId,
      role: input.role,
      outcome,
      verifiedEffects: Array.isArray(input.verifiedEffects) ? input.verifiedEffects.map((e) => nonEmpty(e, "verifiedEffects[]")) : [],
      ...(Array.isArray(input.handoffRefs) ? { handoffRefs: input.handoffRefs.map((h) => validateHandoffRef(h)) } : {}),
      recordedAt: this.#now(),
    };
    this.#contributions.set(contributionId, contribution);
    o.contributions = [...o.contributions, contributionId];
    o.updatedAt = this.#now();
    this.#persistContributions();
    this.#persistObjectives();
    this.#opts.audit?.({ op: "contribution", detail: `recorded ${contributionId} (mission ${missionId}, ${input.role}, ${outcome}) on ${objectiveId}` });
    // PO-10: an indeterminate predecessor outcome BLOCKS dependent work.
    if (outcome === "indeterminate") this.#blockForIndeterminate(objectiveId, contributionId);
    return contribution;
  }

  getContributions(objectiveId: string): ObjectiveContribution[] {
    this.load();
    const out = [...this.#contributions.values()].filter((c) => c.objectiveId === String(objectiveId));
    out.sort((a, b) => a.recordedAt - b.recordedAt || (a.contributionId < b.contributionId ? -1 : 1));
    return out;
  }

  getContribution(contributionId: string): ObjectiveContribution | null {
    this.load();
    return this.#contributions.get(String(contributionId)) ?? null;
  }

  /** Update a contribution's outcome/effects (mission closure observed via
   *  broadcasts is a NOTIFICATION, not the authoritative source — PO-4; the
   *  authoritative reconciliation observes the journal BY VALUE and feeds
   *  this method). */
  updateContribution(objectiveId: string, contributionId: string, patch: { outcome?: ContributionOutcome; verifiedEffects?: readonly string[] }): ObjectiveContribution {
    const o = this.#require(objectiveId, "updateContribution");
    const c = this.#contributions.get(String(contributionId));
    if (!c || c.objectiveId !== o.objectiveId) throw new ObjectiveInputError(`updateContribution: unknown contribution ${contributionId} on ${objectiveId}`);
    if (patch.outcome !== undefined) {
      if (!OUTCOMES.includes(patch.outcome)) throw new ObjectiveInputError(`updateContribution: outcome must be one of ${OUTCOMES.join("|")}`);
      // C-W05: an outcome update is progression — when the evidence port is
      // wired it rests on the AUTHORITATIVE journal (no "succeeded" without
      // a journal-CLOSED mission; owner-principal filter applies).
      if (this.#evidence) this.#requireJournalEvidence(o, c.missionId, patch.outcome, "updateContribution");
      c.outcome = patch.outcome;
    }
    if (patch.verifiedEffects !== undefined) {
      // C-F04-R (REV-C-001-08): UNATTESTED updates are BLOCKED on
      // GOVERNED contributions — the registry grows ONLY through the
      // registerVerifiedEffect surface (the evidence-correlated runtime
      // surface). Legacy contributions (NO mission identity — the
      // pre-governance shape) keep the direct path.
      if (typeof c.missionId === "string" && c.missionId.length > 0) {
        throw new ObjectiveInputError(`updateContribution: verifiedEffects updates on the GOVERNED contribution ${contributionId} (mission ${c.missionId}) are REFUSED — the registry grows ONLY through registerVerifiedEffect (the evidence-correlated surface; C-F04-R: unattested updates forbidden)`);
      }
      c.verifiedEffects = patch.verifiedEffects.map((e) => nonEmpty(e, "verifiedEffects[]"));
    }
    this.#persistContributions();
    this.#opts.audit?.({ op: "contribution", detail: `updated ${contributionId} (outcome ${c.outcome})` });
    if (c.outcome === "indeterminate") this.#blockForIndeterminate(objectiveId, contributionId);
    return c;
  }

  /** C-F04-R (REV-C-001-08): the EVIDENCE-CORRELATED registry growth —
   *  the correlation control lives in the RUNTIME (NOT in the caller):
   *  the attestation is passed BY VALUE (R-4 — the journal is NEVER
   *  written through this surface) and the runtime enforces the FULL
   *  correlation BEFORE the registry grows: missionId (the contribution's
   *  mission), effectRef (among the PROPOSED effects), the attestation
   *  structure (dispatchKey / capability / verifyRefDigest / executionId /
   *  the evidence group / applied / closed). ANY failed correlation
   *  THROWS (the registry stays UNCHANGED — fail closed). The witness
   *  (and the production host verifier surface) grow the registry
   *  THROUGH this method — the direct updateContribution path is
   *  BLOCKED on governed contributions. */
  registerVerifiedEffect(objectiveId: string, contributionId: string, input: VerifiedEffectRegistrationInput): ObjectiveContribution {
    const o = this.#require(objectiveId, "registerVerifiedEffect");
    const c = this.#contributions.get(String(contributionId));
    if (!c || c.objectiveId !== o.objectiveId) {
      throw new ObjectiveInputError(`registerVerifiedEffect: unknown contribution ${contributionId} on ${objectiveId}`);
    }
    // CORRELATION 1 — missionId: the attestation belongs to the
    // contribution's OWN mission.
    const missionId = nonEmpty(input?.missionId, "missionId");
    if (!c.missionId || c.missionId !== missionId) {
      throw new ObjectiveInputError(`registerVerifiedEffect: the attestation's mission ${missionId} does NOT correlate with contribution ${contributionId} (mission ${c.missionId || "ABSENT"}) — REFUSED (fail closed; C-F04-R)`);
    }
    // CORRELATION 2 — effectRef: among the mission's PROPOSED effects.
    const effectRef = nonEmpty(input?.effectRef, "effectRef");
    const proposed = Array.isArray(input?.proposedEffects) ? input!.proposedEffects : [];
    if (!proposed.includes(effectRef)) {
      throw new ObjectiveInputError(`registerVerifiedEffect: effectRef '${effectRef}' is NOT among the proposed effects — REFUSED (an uncorrelated effect NEVER grows the registry; C-F04-R)`);
    }
    if (c.verifiedEffects.includes(effectRef)) {
      // Idempotent: the effect is ALREADY registered (no double-counting).
      return c;
    }
    // CORRELATION 3 — the attestation structure (BY VALUE — R-4).
    const a = input?.attestation;
    if (!a || typeof a !== "object" || String(a.schemaVersion ?? "") !== "verified-effect-attestation-v1") {
      throw new ObjectiveInputError(`registerVerifiedEffect: the attestation is MISSING or carries the wrong schemaVersion — REFUSED (fail closed; C-F04-R)`);
    }
    const ev = (a.evidence ?? {}) as Record<string, unknown>;
    const dispatchKey = nonEmpty(a.dispatchKey, "attestation.dispatchKey");
    const verifyRefDigest = nonEmpty(a.verifyRefDigest, "attestation.verifyRefDigest");
    const executionId = nonEmpty(a.executionId, "attestation.executionId");
    if (String(ev.missionId ?? "") !== missionId) throw new ObjectiveInputError(`registerVerifiedEffect: evidence.missionId does NOT correlate with the mission — REFUSED (C-F04-R)`);
    if (String(ev.dispatchKey ?? "") !== dispatchKey) throw new ObjectiveInputError(`registerVerifiedEffect: evidence.dispatchKey does NOT correlate (intent / evidence) — REFUSED (C-F04-R)`);
    if (String(ev.capability ?? "") !== String(input?.capability ?? "")) throw new ObjectiveInputError(`registerVerifiedEffect: capability does NOT correlate (intent verifyRef / evidence / declared) — REFUSED (C-F04-R)`);
    if (String(ev.verifyRefDigest ?? "") !== verifyRefDigest) throw new ObjectiveInputError(`registerVerifiedEffect: verifyRefDigest does NOT correlate (intent / evidence) — REFUSED (C-F04-R)`);
    if (String(ev.deviceId ?? "") !== String(input?.deviceId ?? "")) throw new ObjectiveInputError(`registerVerifiedEffect: evidence.deviceId does NOT correlate — REFUSED (C-F04-R)`);
    if (String(a.attestedOutcome ?? "") !== "applied" || String(ev.state ?? "") !== "applied") throw new ObjectiveInputError(`registerVerifiedEffect: the attestation is NOT 'applied' — REFUSED (C-F04-R)`);
    if (a.missionClosed !== true) throw new ObjectiveInputError(`registerVerifiedEffect: the mission journal NEVER CLOSED — REFUSED (C-F04-R)`);
    // CORRELATION 4 (C-F04-R2) — AUTHORITATIVE PROVENANCE: the attestation
    // must MATCH the journal FOLD's attestation — NOT merely be internally
    // self-consistent. A fabricated but structurally consistent attestation
    // for a REAL mission is REFUSED (GPT REV-C-001-09: "Non fidarsi dei
    // soli campi forniti all'API"; the definitive counterexample). The
    // fold is the SAME MissionJournal.inspect view the host verifier reads.
    const evPort = this.#opts.evidence;
    if (!evPort || typeof evPort.attestationFor !== "function") {
      throw new ObjectiveInputError(`registerVerifiedEffect: NO AUTHORITATIVE attestation source — the evidence port does not expose attestationFor (a self-consistent attestation is NOT provenance; REFUSED fail closed; C-F04-R2)`);
    }
    const auth = evPort.attestationFor(missionId);
    if (!auth) {
      throw new ObjectiveInputError(`registerVerifiedEffect: the journal FOLD carries NO conclusive attestation for mission ${missionId} — REFUSED (no provenance; C-F04-R2)`);
    }
    if (String(auth.dispatchKey) !== dispatchKey) throw new ObjectiveInputError(`registerVerifiedEffect: attestation.dispatchKey does NOT match the journal fold's attestation — REFUSED (fabricated attestation; C-F04-R2)`);
    if (String(auth.verifyRefDigest) !== verifyRefDigest) throw new ObjectiveInputError(`registerVerifiedEffect: attestation.verifyRefDigest does NOT match the journal fold — REFUSED (fabricated; C-F04-R2)`);
    if (String(auth.executionId) !== executionId) throw new ObjectiveInputError(`registerVerifiedEffect: attestation.executionId does NOT match the journal fold — REFUSED (fabricated; C-F04-R2)`);
    if (String(auth.capability) !== String(input?.capability ?? "")) throw new ObjectiveInputError(`registerVerifiedEffect: capability does NOT match the journal fold's attestation — REFUSED (C-F04-R2)`);
    if (String(auth.attestedOutcome) !== "applied") throw new ObjectiveInputError(`registerVerifiedEffect: the journal fold's attested outcome is NOT 'applied' — REFUSED (C-F04-R2)`);
    // CORRELATION 5 (FCL-03, REV-C-001-10): the FOLD's OWN terminal
    // status — the missionStatus the evidence port returns BY VALUE —
    // MUST be CLOSED: the caller-asserted missionClosed is NEVER
    // sufficient; the fold value is AUTHORITATIVE (an attestation from a
    // NON-CLOSED mission state is REFUSED).
    if (String(auth.missionStatus ?? "") !== "CLOSED") {
      throw new ObjectiveInputError("registerVerifiedEffect: the journal fold's mission status is '" + String(auth.missionStatus ?? "ABSENT") + "' — NOT CLOSED: the attested operation's mission NEVER reached its terminal state — REFUSED (FCL-03; fail closed)");
    }
    // CORRELATION 6 (FCL-03, REV-C-001-10): CANONICAL effect identity —
    // the registrable effectRef MUST EQUAL the canonical identifier
    // DERIVED from the durable evidence (the fold's per-operation
    // dispatchKey). Counterexample (GPT REV-C-001-10): an AUTHENTIC
    // attestation tied to an ALTERED effectRef (with proposedEffects
    // carrying that label) is REFUSED — the journal NEVER stores the
    // caller's label, so a label the fold cannot corroborate is NOT an
    // attested effect. Semantic correlation UNAVAILABLE (canonical
    // absent) => the effectRef is NEVER registered (fail closed).
    const canonicalEffectRef = typeof auth.canonicalEffectRef === "string" ? auth.canonicalEffectRef.trim() : "";
    if (canonicalEffectRef.length === 0) {
      throw new ObjectiveInputError("registerVerifiedEffect: the evidence port returned NO canonical effect identity for the attested operation — the semantic correlation is NOT available: effectRef '" + effectRef + "' is NEVER registered (FCL-03; fail closed)");
    }
    if (effectRef !== canonicalEffectRef) {
      throw new ObjectiveInputError("registerVerifiedEffect: effectRef '" + effectRef + "' is NOT the canonical identity of the attested operation (canonical: '" + canonicalEffectRef + "') — an authentic attestation tied to an ALTERED identifier is REFUSED (FCL-03; fail closed; the registry NEVER grows on an uncorrelated label)");
    }
    // ALL correlations hold => the registry grows (the ONLY growth path
    // for governed contributions).
    c.verifiedEffects = [...c.verifiedEffects, effectRef];
    this.#persistContributions();
    this.#opts.audit?.({ op: "contribution", detail: `registered the verified effect '${effectRef}' on ${contributionId} (mission ${missionId}) — the EVIDENCE-CORRELATED runtime surface (C-F04-R)` });
    return c;
  }

  // --------------------------------------------------------------------------
  // C-W05 (REV-C-001-05): evidence-based progression helpers
  // --------------------------------------------------------------------------

  /** The mission-keyed contribution lookup (objective + mission BY VALUE).
   *  undefined when the mission has NOT contributed on this objective. */
  #findMissionContribution(objectiveId: string, missionId: string): ObjectiveContribution | undefined {
    for (const c of this.#contributions.values()) {
      if (c.objectiveId === objectiveId && c.missionId === missionId) return c;
    }
    return undefined;
  }

  /** TRUE when the mission already contributed on this objective (the
   *  reconstruction probe; BY VALUE). */
  hasMissionContribution(objectiveId: string, missionId: string): boolean {
    this.load();
    return this.#findMissionContribution(String(objectiveId), String(missionId)) !== undefined;
  }

  /** C-W05 criteria 1+2: the AUTHORITATIVE evidence gate. FAILS CLOSED on
   *  every unverifiable case:
   *   - the journal does NOT know the mission           -> REFUSE;
   *   - the mission carries NO principal (owner filter
   *     unverifiable)                                  -> REFUSE;
   *   - the mission's principal is NOT the objective
   *     OWNER (owner-principal filter)                 -> REFUSE;
   *   - outcome "succeeded"/"failed" that the
   *     authoritative evidence does NOT DERIVE (C-W05-R:
   *     CLOSED alone is NOT success)                    -> REFUSE.
   *  A CLOSED mission is the authoritative success evidence: the frozen
   *  journal's own close invariant (assertNoUncertainDispatches / the B-003
   *  stricter close rule) guarantees NO uncertain dispatch sits behind a
   *  CLOSED record. */
  #requireJournalEvidence(o: PersistentObjective, missionId: string, outcome: ContributionOutcome, op: string): void {
    const port = this.#evidence;
    if (!port) return; // the gate is only armed when the port is wired
    let ev: ObjectiveMissionEvidence | undefined;
    try {
      ev = port.missionState(missionId);
    } catch (err) {
      throw new ObjectiveRuntimeError(`${op}: the authoritative journal evidence for mission ${missionId} could not be read (${String(err instanceof Error ? err.message : err)}) — the contribution is REFUSED (fail closed; REV-C-001-05)`);
    }
    if (!ev || typeof ev.status !== "string" || ev.status.length === 0) {
      throw new ObjectiveRuntimeError(`${op}: mission ${missionId} is UNKNOWN to the authoritative B-003 journal — a contribution REQUIRES authoritative evidence (fail closed; REV-C-001-05)`);
    }
    const principal = typeof ev.principalId === "string" ? ev.principalId.trim() : "";
    if (principal.length === 0) {
      throw new ObjectiveRuntimeError(`${op}: mission ${missionId} carries NO principal — the owner-principal filter CANNOT verify ownership (fail closed; only the OWNER principal's contributions count)`);
    }
    if (principal !== o.ownerPrincipalId) {
      throw new ObjectiveRuntimeError(`${op}: mission ${missionId} principal "${principal}" is NOT the objective owner "${o.ownerPrincipalId}" — only the OWNER principal's contributions count (owner-principal filter; fail closed)`);
    }
    // C-W05-R (REV-C-001-06): "succeeded"/"failed" are DERIVED outcomes —
    // the gate requires the authoritative evidence to DERIVE the SAME
    // outcome (CLOSED alone is NOT success: the termination reason + the
    // relevant effect state decide; fail closed).
    if (outcome === "succeeded" || outcome === "failed") {
      const derived = deriveContributionOutcome(ev);
      if (derived !== outcome) {
        throw new ObjectiveRuntimeError(`${op}: outcome "${outcome}" REFUSED for mission ${missionId} — the AUTHORITATIVE journal evidence (status "${ev.status}", terminalReason "${ev.terminalReason ?? "ABSENT"}") derives "${derived}": a CLOSED mission is NOT automatically a success (REV-C-001-06 C-W05-R: the fold exposes the termination reason + the relevant effect state; fail closed)`);
      }
    }
  }

  /** C-W05 criterion 5: IDEMPOTENT post-restart reconstruction — reconcile
   *  a set of known mission identities (BY VALUE, e.g. the wake ledger's
   *  launch reservations) against the AUTHORITATIVE journal evidence.
   *  Per-mission semantics (C-F05 REV-C-001-07: EVERY refusal carries a
   *  STRUCTURED code — a refusal is NOT completion; the gateway applies
   *  the result table):
   *   - an already-recorded mission contribution        -> SKIPPED
   *     ("already present and consistent" => completion
   *     ALLOWED);
   *   - the journal evidence could NOT be read         -> REFUSED code
   *     "evidence_unavailable" (NO success attributed);
   *   - the journal does NOT know the mission          -> REFUSED code
   *     "unknown_mission" (a reconstruction NEVER fabricates an
   *     outcome);
   *   - the derived outcome is "indeterminate" (no
   *     demonstrable completion per C-W05-R)            -> REFUSED code
   *     "indeterminate" (the gateway DURABLY BLOCKS the objective's
   *     dependencies — PO-7/PO-10);
   *   - the registration (recordContribution) THREW    -> REFUSED code
   *     "write_failed" (the gateway keeps the wake UNFINISHED —
   *     recoverable; the next sweep retries the SAME identity);
   *   - the derived outcome is "succeeded"/"failed"
   *     (authoritative evidence + the owner-principal
   *     filter)                                        -> recorded via
   *     recordContribution (which re-runs the SAME gate
   *     and keeps checkReplay's registry consistent)
   *     => completion ALLOWED.
   *  The method NEVER throws on a per-mission refusal (each refusal is
   *  returned structured, WITH its code); it throws ONLY on an unwired
   *  evidence port or an unknown/terminal objective (fail closed). */
  reconstructContributions(objectiveId: string, missionIds: readonly string[]): { recorded: string[]; skipped: string[]; refused: Array<{ missionId: string; code: "evidence_unavailable" | "unknown_mission" | "indeterminate" | "write_failed" | "inconsistent"; reason: string }> } {
    const o = this.#require(objectiveId, "reconstructContributions");
    if (!this.#evidence) {
      throw new ObjectiveRuntimeError("reconstructContributions: NO authoritative evidence port is wired — reconstruction is REFUSED (fail closed; an unbacked reconstruction is never accepted; REV-C-001-05)");
    }
    // PO-7: a terminal objective authorizes NO new work — a contribution
    // against it is refused (the SAME ruling as recordContribution).
    if (o.lifecycle === "completed" || o.lifecycle === "cancelled") {
      throw new ObjectiveLifecycleError(`reconstructContributions: objective ${o.objectiveId} is ${o.lifecycle} — terminal (PO-7 authorizes no new work against a terminal objective)`);
    }
    if (!Array.isArray(missionIds)) throw new ObjectiveInputError("reconstructContributions: missionIds must be an array");
    const recorded: string[] = [];
    const skipped: string[] = [];
    const refused: Array<{ missionId: string; code: "evidence_unavailable" | "unknown_mission" | "indeterminate" | "write_failed" | "inconsistent"; reason: string }> = [];
    for (const rawMissionId of missionIds) {
      const missionId = nonEmpty(rawMissionId, "missionIds[]");
      // Idempotence FIRST: an existing mission contribution is never
      // re-recorded (no double-counting across restarts). C-F05-R
      // (REV-C-001-08): "skipped" REQUIRES EVIDENCE CONSISTENCY — the
      // existing contribution is skipped ONLY when the AUTHORITATIVE
      // journal evidence STILL derives the SAME outcome (the idempotent
      // re-observation is honest). An UNREADABLE journal =>
      // evidence_unavailable; an ABSENT mission => unknown_mission; a
      // DIFFERENT derivation => "inconsistent" (REFUSED — the
      // contribution and the journal DISAGREE: NO silent completion
      // over a contradiction; the wake stays recoverable).
      const existingContribution = this.#findMissionContribution(o.objectiveId, missionId);
      if (existingContribution) {
        let ev: ObjectiveMissionEvidence | undefined;
        try {
          ev = this.#evidence.missionState(missionId);
        } catch (err) {
          refused.push({ missionId, code: "evidence_unavailable", reason: "the journal evidence could not be read while checking the EXISTING contribution for consistency: " + String(err instanceof Error ? err.message : err) });
          continue;
        }
        if (!ev || typeof ev.status !== "string" || ev.status.length === 0) {
          refused.push({ missionId, code: "unknown_mission", reason: "the mission is UNKNOWN to the authoritative B-003 journal but a contribution EXISTS — the contradiction is REFUSED (fail closed; C-F05-R; NO silent completion)" });
          continue;
        }
        const derivedExisting = deriveContributionOutcome(ev);
        if (derivedExisting !== existingContribution.outcome) {
          refused.push({ missionId, code: "inconsistent", reason: "the AUTHORITATIVE journal evidence derives \"" + derivedExisting + "\" but the existing contribution records \"" + existingContribution.outcome + "\" — the contribution and the journal DISAGREE: REFUSED (NO silent completion; C-F05-R; the wake stays recoverable)" });
          continue;
        }
        skipped.push(missionId);
        continue;
      }
      let ev: ObjectiveMissionEvidence | undefined;
      try {
        ev = this.#evidence.missionState(missionId);
      } catch (err) {
        refused.push({ missionId, code: "evidence_unavailable", reason: "the journal evidence could not be read: " + String(err instanceof Error ? err.message : err) });
        continue;
      }
      if (!ev || typeof ev.status !== "string" || ev.status.length === 0) {
        refused.push({ missionId, code: "unknown_mission", reason: "the mission is UNKNOWN to the authoritative B-003 journal — nothing is reconstructed (fail closed)" });
        continue;
      }
      // C-W05-R: the outcome is DERIVED from the authoritative evidence
      // (the termination reason + the relevant effect state) — a
      // reconstruction records the DERIVED outcome ("succeeded" OR
      // "failed") and NEVER fabricates one: an "indeterminate"
      // derivation is REFUSED (nothing is recorded).
      const derived = deriveContributionOutcome(ev);
      if (derived === "indeterminate") {
        refused.push({ missionId, code: "indeterminate", reason: `the authoritative journal evidence (status "${ev.status}", terminalReason "${ev.terminalReason ?? "ABSENT"}") derives "indeterminate" — a reconstruction NEVER fabricates an outcome (fail closed; C-W05-R)` });
        continue;
      }
      try {
        this.recordContribution(o.objectiveId, { missionId, role: "primary", outcome: derived });
        recorded.push(missionId);
      } catch (err) {
        refused.push({ missionId, code: "write_failed", reason: "the contribution registration THREW (" + String(err instanceof Error ? err.message : err) + ") — C-F05: a structured registration refusal is NOT completion; the gateway keeps the wake UNFINISHED (recoverable)" });
      }
    }
    this.#opts.audit?.({ op: "contribution", detail: `reconstructContributions on ${o.objectiveId}: recorded ${recorded.length}, skipped ${skipped.length} (idempotent), refused ${refused.length}` });
    return { recorded, skipped, refused };
  }

  // --------------------------------------------------------------------------
  // PO-11 replay check (the S-C decide() boundary + dispatch boundary)
  // --------------------------------------------------------------------------

  /** PO-11 registry input: every verified effect applied by prior missions
   *  on this objective, by journal value (the contribution registry). */
  verifiedEffectsFor(objectiveId: string): readonly string[] {
    this.load();
    const out: string[] = [];
    for (const c of this.#contributions.values()) {
      if (c.objectiveId !== String(objectiveId)) continue;
      for (const e of c.verifiedEffects) {
        if (!out.includes(e)) out.push(e);
      }
    }
    return out;
  }

  /** PO-11 (contract f4f660e): compare a proposal's AUTHORITATIVE mutation
   *  binding (EvaluationResult.proposedMission.proposedEffects) against the
   *  contribution registry (verifiedEffects, by journal value). CONSERVATIVE
   *  rule: a proposed effect that COLLIDES with an already-applied verified
   *  effect is REFUSED — different arguments do NOT prove a mutation is
   *  new; absent an authoritative binding to new work, refuse (fail-closed).
   *  An EMPTY/absent proposedEffects list is NOT a refusal by itself: the
   *  gate's other checks (authority/budget/ceiling) still apply, and the
   *  dispatch boundary re-runs this check (effective ALSO there). */
  checkReplay(objectiveId: string, proposedEffects: readonly string[]): ReplayCheckResult {
    this.load();
    this.#require(objectiveId, "checkReplay");
    const registry = new Set(this.verifiedEffectsFor(objectiveId));
    const refusedEffects: string[] = [];
    if (Array.isArray(proposedEffects)) {
      for (const e of proposedEffects) {
        if (typeof e !== "string" || e.length === 0) {
          throw new ObjectiveInputError("checkReplay: proposedEffects entries must be non-empty strings");
        }
        if (registry.has(e) && !refusedEffects.includes(e)) refusedEffects.push(e);
      }
    }
    const allowed = refusedEffects.length === 0;
    this.#opts.audit?.({ op: "replay", detail: allowed ? `checkReplay allowed for ${objectiveId}` : `checkReplay REFUSED for ${objectiveId}: ${refusedEffects.join(", ")} (PO-11: indistinguishable from a replay of previous verified effects — fail closed)` });
    // Additive dual-shape result: `.allowed`/`.refusedEffects` (S-D surface)
    // + `.ok`/`.reason` (S-C gate ports). Same verdict, both consumers.
    return {
      allowed,
      refusedEffects,
      ok: allowed,
      ...(allowed
        ? {}
        : { reason: `PO-11: proposed effect(s) [${refusedEffects.join(", ")}] are indistinguishable from a replay of previously applied verified effects — REFUSED (fail closed)` }),
    };
  }

  /** PO-11 fail-closed helper for the gate: THROWS on a collision instead of
   *  returning the result (the gate may prefer the throwing form). */
  assertNoReplay(objectiveId: string, proposedEffects: readonly string[]): void {
    const result = this.checkReplay(objectiveId, proposedEffects);
    if (!result.allowed) {
      throw new ObjectiveReplayRefusalError(`PO-11 replay refusal on ${objectiveId}: effects [${result.refusedEffects.join(", ")}] match previously applied verified effects — REFUSED (absent an authoritative binding to new work)`);
    }
  }

  // --------------------------------------------------------------------------
  // Handoffs (PO-3 / PO-10 / PO-8)
  // --------------------------------------------------------------------------

  /** Record a verifiable handoff reference (mission A produced X -> mission B
   *  consumes X). UNVERIFIED references BLOCK dependent work (PO-10): the
   *  objective goes `blocked` and no implicit replication of previous
   *  effects happens (blind_effect_replay: FORBIDDEN). */
  recordHandoff(objectiveId: string, input: HandoffInput): HandoffRef {
    const o = this.#require(objectiveId, "recordHandoff");
    const ref = validateHandoffRef({
      missionId: nonEmpty(input?.fromMissionId, "fromMissionId"),
      effectRef: nonEmpty(input.effectRef, "effectRef"),
      verified: input.verified === true,
    });
    const handoffId = "handoff-" + randomId();
    this.#handoffs.push({
      handoffId,
      objectiveId: o.objectiveId,
      fromMissionId: ref.missionId,
      ...(input.toMissionId !== undefined ? { toMissionId: nonEmpty(input.toMissionId, "toMissionId") } : {}),
      ref,
      recordedAt: this.#now(),
    });
    // Attach to the contribution when addressed (PO-3 lineage carrier).
    if (input.contributionId !== undefined) {
      const c = this.#contributions.get(String(input.contributionId));
      if (c && c.objectiveId === o.objectiveId) {
        c.handoffRefs = [...(c.handoffRefs ?? []), ref];
        this.#persistContributions();
      }
    }
    this.#persistHandoffs();
    this.#opts.audit?.({ op: "handoff", detail: `recorded ${handoffId} on ${objectiveId} (verified=${String(ref.verified)})` });
    if (!ref.verified) this.#blockForUnverifiedHandoff(o.objectiveId, handoffId);
    return ref;
  }

  handoffsOf(objectiveId: string): ReadonlyArray<{ handoffId: string; ref: HandoffRef; recordedAt: number }> {
    this.load();
    return this.#handoffs
      .filter((h) => h.objectiveId === String(objectiveId))
      .map(({ handoffId, ref, recordedAt }) => ({ handoffId, ref, recordedAt }));
  }

  /** PO-10 conservative block: dependent work is allowed ONLY when every
   *  predecessor outcome is determinable and every handoff ref is verified. */
  dependentWorkAllowed(objectiveId: string): boolean {
    const o = this.#require(objectiveId, "dependentWorkAllowed");
    if (o.lifecycle !== "active") return false;
    for (const c of this.getContributions(objectiveId)) {
      if (c.outcome === "indeterminate") return false;
      for (const h of c.handoffRefs ?? []) {
        if (!h.verified) return false;
      }
    }
    return true;
  }

  /** C-F05 (REV-C-001-07): the DURABLE block for an INDETERMINATE
   *  reconstruction — the SAME PO-7/PO-10 lifecycle transition as
   *  #blockForIndeterminate (NO new store: the block lives ON the
   *  objective record, durable via objectives.json + the history). An
   *  indeterminate recovery refusal fabricates NO contribution
   *  (C-W05-R), so the durable block is the only honest signal: the
   *  objective's DEPENDENT work is refused (dependentWorkAllowed =>
   *  false) until an explicit operator transition resolves it.
   *  Idempotent: an already-blocked objective => { blocked: false }. */
  blockForIndeterminateRecovery(objectiveId: string, missionId: string): { blocked: boolean; reason?: string } {
    const o = this.#require(objectiveId, "blockForIndeterminateRecovery");
    if (o.lifecycle === "blocked") return { blocked: false, reason: "already blocked (idempotent)" };
    if (o.lifecycle === "completed" || o.lifecycle === "cancelled") return { blocked: false, reason: "terminal objective — PO-7 authorizes no transition" };
    const from = o.lifecycle;
    o.lifecycle = "blocked";
    o.revision += 1;
    o.updatedAt = this.#now();
    this.#history.push({ objectiveId, from, to: "blocked", reason: "indeterminate reconstruction of mission " + missionId + " (PO-10 durable block; C-F05)", revision: o.revision, at: o.updatedAt });
    this.#persistObjectives();
    this.#opts.audit?.({ op: "objective", detail: `${objectiveId} BLOCKED: indeterminate reconstruction (mission ${missionId}) — dependent work waits (PO-7/PO-10; C-F05 durable block)` });
    return { blocked: true };
  }

  #blockForIndeterminate(objectiveId: string, contributionId: string): void {
    const o = this.#objectives.get(objectiveId);
    if (!o || o.lifecycle === "blocked") return;
    if (o.lifecycle === "completed" || o.lifecycle === "cancelled") return;
    const from = o.lifecycle;
    o.lifecycle = "blocked";
    o.revision += 1;
    o.updatedAt = this.#now();
    this.#history.push({ objectiveId, from, to: "blocked", reason: `indeterminate contribution ${contributionId} (PO-10)`, revision: o.revision, at: o.updatedAt });
    this.#persistObjectives();
    this.#opts.audit?.({ op: "objective", detail: `${objectiveId} BLOCKED: indeterminate predecessor outcome (${contributionId}) — dependent work waits (PO-7/PO-10)` });
  }

  #blockForUnverifiedHandoff(objectiveId: string, handoffId: string): void {
    const o = this.#objectives.get(objectiveId);
    if (!o || o.lifecycle === "blocked" || o.lifecycle === "completed" || o.lifecycle === "cancelled") return;
    const from = o.lifecycle;
    o.lifecycle = "blocked";
    o.revision += 1;
    o.updatedAt = this.#now();
    this.#history.push({ objectiveId, from, to: "blocked", reason: `unverified handoff ${handoffId} (PO-10)`, revision: o.revision, at: o.updatedAt });
    this.#persistObjectives();
    this.#opts.audit?.({ op: "objective", detail: `${objectiveId} BLOCKED: unverifiable handoff (${handoffId}) — dependent work blocked, no blind continuation (PO-10)` });
  }
}

// ============================================================================
// Pure helpers
// ============================================================================

function validateHandoffRef(h: HandoffRef): HandoffRef {
  if (!isObj(h)) throw new ObjectiveInputError("handoffRef must be an object");
  return {
    missionId: nonEmpty(h.missionId, "handoffRef.missionId"),
    effectRef: nonEmpty(h.effectRef, "handoffRef.effectRef"),
    verified: h.verified === true,
  };
}

function nonNegInt(v: unknown, field: string): number {
  if (v === undefined) return 0;
  if (!Number.isSafeInteger(v) || (v as number) < 0) {
    throw new ObjectiveInputError(`${field} must be a non-negative safe integer (aggregate accounting is MONOTONIC — PO-5/PO-9)`);
  }
  return v as number;
}

/** C-W04-R: an envelope cap value (finite non-negative safe integer). */
function capInt(v: unknown, field: string): number {
  if (!Number.isSafeInteger(v) || (v as number) < 0) {
    throw new ObjectiveInputError(`${field} must be a non-negative safe integer (mission envelope caps; C-W04-R)`);
  }
  return v as number;
}
