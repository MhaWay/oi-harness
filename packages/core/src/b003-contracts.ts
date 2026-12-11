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
