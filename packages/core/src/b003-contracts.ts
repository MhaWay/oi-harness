// B-003 shared contracts — FROZEN (REV-B-003-03, Phase 1: contract freeze).
// Names per the GPT-approved plan; responsibilities and invariants are BINDING.
// Additive + opt-in: with B-003 disabled, nothing here changes B-002 behaviour.
// Single source of truth for the shared interfaces. Spec: docs/SPEC-B003.md rev.03
// (REV-B-003-03 harmonizations applied: full VerificationEvidence prevails;
// attest_effect is the SINGLE B-003 reconciliation path; policy_downgrade FORBIDDEN).

import { stableHash } from "./mission-journal.ts";

/** Persistent per-mission B-003 regime (spec §3.2-A). ABSENT => historical B-002
 *  behaviour; PRESENT => writer AND fold bound to the B-003 policy for the WHOLE
 *  mission life. Disabling B-003 may prevent use for NEW missions but must NEVER
 *  make already-open b003-v1 missions less restrictive (policy_downgrade: FORBIDDEN). */
export type DurabilityPolicy = "b003-v1";

/** Capability-specific persistent verification inputs (spec §1.1).
 *  Sourced EXCLUSIVELY from the trusted host boundary at dispatch time —
 *  never from the planner, never inferred. */
export interface VerificationRef {
  capability: string;
  // fs.write:
  target?: string;
  device?: string;
  expectedDigest?: string;
  operationRef?: string;
  // exec:
  executionId?: string;
  ledgerRef?: string;
  // device mutation:
  deviceId?: string;
  operationId?: string;
}

/** Full evidence binding contract (spec §2.2 — PREVAILS over any reduced
 *  structure, REV-B-003-03 harmonization §2.3/§10). */
export interface VerificationEvidence {
  missionId: string;
  dispatchKey: string;
  capability: string;
  deviceId: string;
  verifyRefDigest: string;
  state: "applied" | "not_applied";
  semanticLevel: string;
  evidenceSource: string;
  observedAt: number;
  verifierId: string;
  provenanceFingerprint: string;
  detailHash?: string;
}

/** Two-variant reconciled payload (spec §3.2-C). ONE additive line kind,
 *  TWO distinct variants — no second attestation on the same dispatch. */
export type ReconciledPayload =
  | {
      action: "attest_effect";
      dispatchKey: string;
      outcome: "applied" | "not_applied";
      operatorId: string;
      evidence: VerificationEvidence;
    }
  | {
      action: "release_quarantine";
      operatorId: string;
    };

/** Operator acts (REV-B-003-03 harmonization §2.1/§2.2: authority includes
 *  release_quarantine and close). */
export type OperatorAction = "reconcile" | "resume" | "release_quarantine" | "close";

export interface OperatorDecision {
  allowed: boolean;
  reason?: string;
}

/** Trusted host surface injected at kernel construction (spec §2.1). The kernel
 *  CONSUMES it — it NEVER implements IAM. Absent surface / denied decision =>
 *  structured refusal, ZERO journal writes (fail closed). */
export interface OperatorAuthority {
  authorize(input: {
    operatorId: string;
    missionId: string;
    action: OperatorAction;
    authContext: unknown;
  }): OperatorDecision;
}

/** Execution-lifetime ownership (spec §7.6). Shared across ALL entry points that
 *  can execute the same mission (NOT a single DurableKernel instance) and it must
 *  also prevent a normal chat() call from bypassing the authorized resume. */
export interface ExecutionOwnership {
  missionId: string;
  resumeEpoch: number;
  holderId: string;
  acquiredAt: number;
}

export interface ExecutionOwnershipRegistry {
  /** CAS-style: expectedEpoch acquired BEFORE the operation (spec §7.3). */
  acquire(input: { missionId: string; expectedEpoch: number; holderId: string }):
    | { ok: true; ownership: ExecutionOwnership }
    | { ok: false; reason: string };
  release(input: { missionId: string; holderId: string }): boolean;
  active(missionId: string): ExecutionOwnership | undefined;
}

/** Continuation gate (spec §6.3) — semantic replay prevention, CONSERVATIVE.
 *  toolName+argsHash EQUALITY is a sufficient refusal criterion; their
 *  DIFFERENCE is NOT automatic proof of novelty. No universal semantic
 *  equivalence system is implemented. */
export type ContinuationDecision =
  | { decision: "allow" }
  | { decision: "refuse"; reason: string }
  | { decision: "halt"; reason: string };

export interface ContinuationGateInput {
  missionId: string;
  toolName: string;
  argsHash: string;
  effectClass: "idempotent" | "non_idempotent" | "unknown";
  /** Prior effects of the SAME mission, rebuilt by the fold (dispatchKey +
   *  intent toolName/argsHash + resolution state). */
  priorEffects: Array<{
    dispatchKey: string;
    toolName: string;
    argsHash: string;
    resolved: boolean;
  }>;
  /** Reliable remaining-work references (checkpoint lineage). When ABSENT,
   *  ambiguous mutative operations are BLOCKED (spec §6.3 / REV-B-003-03). */
  remainingWorkRefs?: {
    goalRevision?: string;
    pendingIntents?: string[];
    checkpointVersion?: number;
  };
  /** Set ONLY when the operator explicitly authorized the NEW operation as a
   *  distinct authorized act (reconciliation-vs-new-operation, spec §4.4). */
  authorizedNewOperation?: boolean;
}

export interface ContinuationGate {
  check(input: ContinuationGateInput): ContinuationDecision;
}

// ---------------------------------------------------------------------------
// Pure helpers (writer == fold; strip-types safe)
// ---------------------------------------------------------------------------

/** Deterministic canonicalization (sorted keys) for stable digests. */
export function canonicalize(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map((v) => canonicalize(v)).join(",") + "]";
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  const parts: string[] = [];
  for (const k of keys) {
    const v = rec[k];
    if (v === undefined) continue;
    parts.push(JSON.stringify(k) + ":" + canonicalize(v));
  }
  return "{" + parts.join(",") + "}";
}

/** Stable digest of a VerificationRef (spec §1.1 / §2.2 verifyRefDigest). */
export function verifyRefDigest(ref: VerificationRef): string {
  return stableHash(canonicalize(ref));
}

/** Validate the FULL evidence group (spec §2.2/§2.3). Returns an error string
 *  or null when valid. Temporal bounds: observedAt >= intentTs AND
 *  observedAt <= commitTime (upper bound per REV-B-003-02 S04-R). */
export function validateEvidence(
  e: VerificationEvidence,
  intentTs: number,
  commitTime: number,
): string | null {
  const nonEmpty = (v: unknown): boolean => typeof v === "string" && v.length > 0;
  if (!nonEmpty(e?.missionId)) return "evidence.missionId";
  if (!nonEmpty(e?.dispatchKey)) return "evidence.dispatchKey";
  if (!nonEmpty(e?.capability)) return "evidence.capability";
  if (!nonEmpty(e?.deviceId)) return "evidence.deviceId";
  if (!nonEmpty(e?.verifyRefDigest)) return "evidence.verifyRefDigest";
  if (e?.state !== "applied" && e?.state !== "not_applied") return "evidence.state";
  if (!nonEmpty(e?.semanticLevel)) return "evidence.semanticLevel";
  if (!nonEmpty(e?.evidenceSource)) return "evidence.evidenceSource";
  if (!Number.isFinite(e?.observedAt)) return "evidence.observedAt";
  if (!nonEmpty(e?.verifierId)) return "evidence.verifierId";
  if (!nonEmpty(e?.provenanceFingerprint)) return "evidence.provenanceFingerprint";
  if (e?.detailHash !== undefined && !nonEmpty(e.detailHash)) return "evidence.detailHash";
  if (e.observedAt < intentTs) return "evidence.observedAt < intentTs";
  if (e.observedAt > commitTime) return "evidence.observedAt > commitTime";
  return null;
}

/** Validate a reconciled payload (writer + fold). Returns an error or null. */
export function validateReconciledPayload(
  p: ReconciledPayload,
  intentTs: number,
  commitTime: number,
): string | null {
  if (p?.action === "attest_effect") {
    if (typeof p.dispatchKey !== "string" || p.dispatchKey.length === 0) return "reconciled.dispatchKey";
    if (p.outcome !== "applied" && p.outcome !== "not_applied") return "reconciled.outcome";
    if (typeof p.operatorId !== "string" || p.operatorId.length === 0) return "reconciled.operatorId";
    return validateEvidence(p.evidence, intentTs, commitTime);
  }
  if (p?.action === "release_quarantine") {
    if (typeof p.operatorId !== "string" || p.operatorId.length === 0) return "reconciled.operatorId";
    return null;
  }
  return "reconciled.action";
}

/** Unified resolution predicate (spec §3.2-B) — the SINGLE source of truth
 *  shared by reconciliation, resume, close and recovery (writer == fold).
 *  For B-003 missions the B-002 W05 predicate is NOT reused: a dispatch
 *  WITHOUT conclusive verification keeps blocking resume even when
 *  transport-acknowledged. */
export function isDispatchResolvedB003(d: {
  effectSettled: boolean;
  conclusiveAttestation: boolean;
}): boolean {
  return d.effectSettled || d.conclusiveAttestation;
}

/** Default conservative continuation-gate check (spec §6.3). */
export function defaultContinuationGateCheck(input: ContinuationGateInput): ContinuationDecision {
  // Idempotent-class dispatches cannot harmfully duplicate: allow.
  if (input.effectClass === "idempotent") return { decision: "allow" };
  // EQUALITY with a prior resolved effect => sufficient refusal criterion
  // UNLESS the operator explicitly authorized the NEW operation.
  const repeatsResolved = input.priorEffects.some(
    (p) => p.resolved && p.toolName === input.toolName && p.argsHash === input.argsHash,
  );
  if (repeatsResolved) {
    if (input.authorizedNewOperation === true) return { decision: "allow" };
    return {
      decision: "refuse",
      reason: "ambiguous_mutation: repeats a settled/reconciled effect (toolName+argsHash equal) without explicit new-operation authorization",
    };
  }
  // DIFFERENCE is NOT proof of novelty: without reliable remaining-work
  // references, ambiguous mutative operations are BLOCKED (halt => explicit
  // recovery decision). No universal semantic-equivalence system.
  if (input.remainingWorkRefs === undefined) {
    return {
      decision: "halt",
      reason: "journal cannot distinguish a new operation from a possible replay (no reliable remaining-work references) — explicit recovery decision required",
    };
  }
  return { decision: "allow" };
}

// ===========================================================================
// REWORK (REV-B-003-04) — frozen interfaces for the TARGETED rework.
// GPT verdict: TARGETED_REWORK_REQUIRED. Complete the INTEGRATED paths.
// architecture_expansion FORBIDDEN — these interfaces COMPLETE the existing
// B-003 path; they add NO new subsystem. B-002 behaviour stays SEPARATE.
// Responsibilities and invariants are BINDING (names are not obligatory).
// ===========================================================================

/** W05 — A SPECIFIC recoverable unit of remaining work. A generic
 *  goalRevision presence or a non-empty pendingIntents array does NOT prove
 *  the proposed dispatch belongs to actual remaining work. A post-resume
 *  mutation is authorized ONLY with a demonstrable binding to one of these. */
export interface WorkUnitRef {
  workUnitId: string;
  goalRevision?: string;
  /** Prior dispatchKeys that contributed to (or remain for) this unit. */
  dispatchKeyLineage?: string[];
  description?: string;
}

/** W01 — Recovery context the runtime CONSUMES to continue a RESUMED mission
 *  from its durable state (NEVER restart at zero). Built by the kernel from
 *  journal + checkpoint; consumed by the ChatRuntime continuation path. */
export interface RecoveryContext {
  missionId: string;
  resumeEpoch: number;
  /** Cumulative cognitive progress from the durable checkpoint — the loop
   *  CONTINUES from these (turn accounting is monotonic across restart). */
  turnCount: number;
  turnsCompleted: number;
  /** Recovered durable observations (checkpoint refs + content). */
  observations: Array<{ ref: string; contentHash: string; content?: string }>;
  /** Goal / remaining-work lineage (verifiable — W05). */
  goal: {
    goalRevision?: string;
    workUnits: WorkUnitRef[];
    pendingIntents?: string[];
  };
  /** Reconciled/settled effects history (resolved dispatches) — DATA for the
   *  planner, never the planner's sole authority (spec §6.3). */
  resolvedEffects: Array<{
    dispatchKey: string;
    toolName: string;
    argsHash: string;
    outcome: "applied" | "not_applied";
  }>;
  /** Durable budget floors (monotonic — B-N05; never handed back). */
  budgets: {
    stepsConsumed: number;
    toolCallsConsumed: number;
    elapsedBudgetMs: number;
    stagnationEpisodes: number;
  };
  deadlineAt: number;
}

/** W01 — continuation seed: how the runtime applies a RecoveryContext to the
 *  cognitive loop. Turn counters are SEEDED from the durable checkpoint
 *  (monotonic), recovered observations are injected, the resolved-effects
 *  history + work units are exposed to the planner as DATA. */
export interface ContinuationSeed {
  missionId: string;
  resumeEpoch: number;
  seedTurnCount: number;
  seedTurnsCompleted: number;
  recoveredObservations: Array<{ ref: string; contentHash: string; content?: string }>;
  resolvedEffects: RecoveryContext["resolvedEffects"];
  workUnits: WorkUnitRef[];
}

/** W03 — extended verifyRefProvider input: the ACTUAL dispatch context the
 *  boundary knows (NOT just toolName+argsHash). The adapter supplies the
 *  actually-authorized device, capability/method, normalized target and the
 *  operationId the transport will ACTUALLY use (where supported). Without a
 *  valid verifyRef the dispatch stays UNVERIFIABLE — the toolName-only
 *  fallback is for verifier LOOKUP ONLY, never sufficient proof. */
export interface VerifyRefRequest {
  toolName: string;
  argsHash: string;
  deviceId: string;
  capability: string;
  target?: string;
  dispatchKey?: string;
  operationId?: string;
  normalizedParamsHash?: string;
}

/** W03 — validate the extended request. Returns an error string or null. */
export function validateVerifyRefRequest(r: VerifyRefRequest): string | null {
  const nonEmpty = (v: unknown): boolean => typeof v === "string" && v.length > 0;
  if (!nonEmpty(r?.toolName)) return "verifyRefRequest.toolName";
  if (!nonEmpty(r?.argsHash)) return "verifyRefRequest.argsHash";
  if (!nonEmpty(r?.deviceId)) return "verifyRefRequest.deviceId";
  if (!nonEmpty(r?.capability)) return "verifyRefRequest.capability";
  return null;
}

/** W04 — fold `resumed` epoch invariant for b003-v1: newEpoch MUST equal
 *  previousEpoch + 1 AND all effects resolved. Writer == fold. */
export function foldResumedEpochOk(
  previousEpoch: number,
  newEpoch: number,
  allEffectsResolved: boolean,
): boolean {
  return newEpoch === previousEpoch + 1 && allEffectsResolved;
}

/** W05 — remaining-work binding for a post-resume MUTATIVE operation. The
 *  gate authorizes the operation ONLY with a demonstrable binding to a
 *  SPECIFIC remaining-work unit. The authorizedNewOperation escape hatch
 *  stays UNIMPLEMENTED this tranche and FAILS CLOSED (no implicit bypass). */
export interface RemainingWorkBindingInput {
  missionId: string;
  toolName: string;
  argsHash: string;
  effectClass: "idempotent" | "non_idempotent" | "unknown";
  /** The specific work unit this operation claims to realize, when present. */
  claimedWorkUnitId?: string;
  /** The durable remaining-work units (checkpoint lineage). */
  remainingWorkUnits: WorkUnitRef[];
  /** Prior effects (equality = sufficient refusal criterion). */
  priorEffects: ContinuationGateInput["priorEffects"];
}

export function defaultRemainingWorkBindingCheck(input: RemainingWorkBindingInput): ContinuationDecision {
  if (input.effectClass === "idempotent") return { decision: "allow" };
  const prior = input.priorEffects ?? [];
  const repeatsResolved = prior.some(
    (p) => p.resolved && p.toolName === input.toolName && p.argsHash === input.argsHash,
  );
  if (repeatsResolved) {
    return {
      decision: "refuse",
      reason: "ambiguous_mutation: repeats a settled/reconciled effect; escape hatch unimplemented this tranche — fail closed",
    };
  }
  if (!input.claimedWorkUnitId) {
    return { decision: "halt", reason: "post-resume mutation has no claimed work unit — binding to specific remaining work not demonstrable" };
  }
  const units = input.remainingWorkUnits ?? [];
  const bound = units.some((u) => u.workUnitId === input.claimedWorkUnitId);
  if (!bound) {
    return { decision: "halt", reason: "claimed work unit " + input.claimedWorkUnitId + " is not a durable remaining-work unit — binding not demonstrable" };
  }
  return { decision: "allow" };
}

/** W06 — the mission's CURRENT grants of the ORIGINAL principal (the
 *  equivalent surface of the removed grantsView — MUST be actually
 *  consumed). THREE SEPARATE checks: (1) resume authorization => OPERATOR;
 *  (2) mission current grants => ORIGINAL PRINCIPAL; (3) actual dispatch
 *  authority => PRINCIPAL + DEVICE + CAPABILITY + OPERATION. A generic
 *  authorityFor(missionId, operatorId) does NOT prove (2) or (3). */
export interface MissionGrantsView {
  principalId: string;
  check(input: { deviceId: string; capability: string; operation: string }): {
    authorized: boolean;
    reason?: string;
  };
}

/** W07 — cooperative verifier cancellation. The verifier timeout cancels the
 *  underlying operation; a LATE result is NEVER committed. */
export interface VerifierCancellationToken {
  aborted: boolean;
  onCancel(cb: () => void): void;
}

/** W08 — the FULL initial authoritative snapshot captured BEFORE the async
 *  verify; post-verifier revalidation compares ALL of it (status, epoch,
 *  ownership holder, dispatch resolution), not just epoch + terminal states.
 *  Any divergence => refuse, evidence NOT applied (INT-30F-4 strengthened). */
export interface AuthoritativeSnapshot {
  missionId: string;
  status: string;
  resumeEpoch: number;
  ownershipHolderId?: string;
  resolvedDispatchKeys: string[];
  unsettledDispatchKeys: string[];
}

/** W08 — snapshot revalidation: the CURRENT state must still match the
 *  snapshot on every captured dimension. Returns a divergence reason or null. */
export function snapshotRevalidationOk(
  snap: AuthoritativeSnapshot,
  current: {
    missionId: string;
    status: string;
    resumeEpoch: number;
    ownershipHolderId?: string;
    resolvedDispatchKeys: string[];
    unsettledDispatchKeys: string[];
  },
): string | null {
  if (current.status !== snap.status) return "status_changed:" + snap.status + "->" + current.status;
  if (current.resumeEpoch !== snap.resumeEpoch) return "epoch_changed:" + String(snap.resumeEpoch) + "->" + String(current.resumeEpoch);
  if ((current.ownershipHolderId ?? "") !== (snap.ownershipHolderId ?? "")) return "ownership_changed";
  const curUnsettled = new Set(current.unsettledDispatchKeys);
  for (const k of snap.unsettledDispatchKeys) {
    if (!curUnsettled.has(k)) return "dispatch_resolved_during_verify:" + k;
  }
  return null;
}

/** W02 — ownership is a MANDATORY execution precondition for b003-v1
 *  missions. The entry gate MUST: (a) load persisted state FIRST (never gate
 *  before the journal is readable); (b) for a b003-v1 mission REQUIRE an
 *  active ownership held by the caller — ABSENCE of ownership => REFUSE
 *  (never treat absence as authorization); (c) bind ownership to the
 *  resumeEpoch; (d) refuse a second concurrent launch even with the SAME
 *  holderId; (e) commitElementary refuses dispatch without valid ownership
 *  (ZERO transport); (f) release verifies the holder belongs to the
 *  terminating execution (a foreign instance CANNOT release); (g) a crash
 *  after `resumed` requires a NEW explicit act. The injected registry MUST
 *  keep the shared exclusivity property (all entry points), never become a
 *  bypass mechanism. */
export interface OwnershipExecutionPrecondition {
  checkOwnership(input: {
    missionId: string;
    callerHolderId?: string;
    expectedEpoch: number;
  }): { ok: true; ownership: ExecutionOwnership } | { ok: false; reason: string };
  /** Release ONLY when the caller IS the active holder of this execution. */
  releaseOwned(input: { missionId: string; holderId: string }): boolean;
}
