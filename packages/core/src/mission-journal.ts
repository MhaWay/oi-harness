// B-001 Durable Storage Foundation (Tranche B) — ISOLATED CORE ONLY.
//
// Work order B-001 (GPT REV-B-DMR-RFC-02): journal schema + validation,
// durable serialized writer, writer ownership/recovery, deterministic fold,
// versioned checkpoint contracts, mission/effect state machines.
// FORBIDDEN here: Control Kernel integration, automatic resume, production
// deployment, Tranche A RC1 modification, new dependencies.
//
// Binding implementation notes integrated: B-N01 (recoverable references +
// integrity + fail-closed), B-N02 (transport != effect settlement), B-N03
// (stable dispatchKey, ephemeral invocationId never persisted, no dedup
// solely from keys), B-N04 (exclusive writer, race-safe stale-lock recovery,
// fail-closed persistence, read-only secondary process), B-N05 (P0: budget
// never increased after restart; consumed budget persisted before
// execution), B-N06 (authorized explicit resume only).

import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
// B-003 (REV-B-003-03, spec §3.2/§5): the FROZEN shared contracts, imported
// additively. With B-003 unused (no durabilityPolicy, no reconciled lines)
// the journal behaves bit-identically to the accepted B-002 surface. The
// contracts import stableHash from THIS module — the cycle is safe: both
// modules expose only hoisted function declarations at their top level.
import type {
  DurabilityPolicy,
  VerificationEvidence,
  VerificationRef,
} from "./b003-contracts.ts";
import {
  foldResumedEpochOk,
  isDispatchResolvedB003,
  validateEvidence,
  verifyRefDigest,
} from "./b003-contracts.ts";

export const JOURNAL_VERSION = 1;
export const CHECKPOINT_MAX_VERSION = 1;

export type JournalKind =
  | "opened"
  | "dispatch_intent"
  | "dispatch_settled"
  | "effect_settled"
  | "quarantined"
  | "checkpoint"
  | "resumed"
  | "closed"
  // REV-B-001-03 F03 / B-002 contract F03: additive pre-commitment record.
  // Budget consumption MUST be committed durably BEFORE the activity that
  // consumes it (post-step checkpoints alone are insufficient: a restart
  // after an uncommitted step would return budget to the mission).
  | "budget_committed"
  // B-003 (spec §3.2-C): ONE additive line kind, TWO variants (attest_effect
  // / release_quarantine) — the minimum necessary extension for the lifecycle
  // (QUARANTINED exit + resolution of non-RUNNING missions). Old journals
  // never contain it => fold identical.
  | "reconciled";

export type EffectClass = "idempotent" | "non_idempotent" | "unknown";
export type TransportOutcome = "ok" | "error" | "timeout" | "unknown";
export type EffectState = "applied" | "not_applied";

export interface MissionBudgets {
  stepsConsumed: number;
  toolCallsConsumed: number;
  elapsedBudgetMs: number;
  stagnationEpisodes: number;
}

export interface CheckpointReference {
  /** Recoverable reference to one observation needed for continuation. */
  ref: string;
  /** Integrity hash of the referenced content (reference-integrity, B-N01). */
  contentHash: string;
  /** REV-B-002-06 F04: the PERSISTED content of the referenced observation.
   *  A reference is RECOVERABLE when the content it points to is durable and
   *  its integrity hash can be RECOMPUTED from it and compared (hash ==
   *  content). Optional: refs without content remain integrity-only. */
  content?: string;
}

export interface CheckpointPayload {
  version: number;
  goalRef: { sessionId: string; turnCount: number };
  progress: { turnsCompleted: number; lastObservedAt: number };
  budgets: MissionBudgets;
  remainingWork: { pendingIntents: string[]; openDirectives: number };
  deadlineAt: number;
  /** REV-B-001-03 F07: stable recoverable references. The SCHEMA supports
   *  (a) an immutable goal revision identifier, (b) a stable turn identifier
   *  with a content hash proving the recovered content is the original, and
   *  (c) recoverable references for the observations needed to continue.
   *  Concrete population happens during B-002/B-003 integration; the durable
   *  format must already carry it. */
  goalRevision?: string;
  turnRef?: { turnId: string; contentHash: string };
  observations?: CheckpointReference[];
}

export interface JournalLine {
  v: number;
  seq: number;
  ts: number;
  kind: JournalKind;
  missionId: string;
  payload: Record<string, any>;
}

export class JournalError extends Error {}
export class JournalValidationError extends JournalError {}
export class JournalCorruptionError extends JournalError {}
export class JournalWriteError extends JournalError {}
export class LockHeldError extends JournalError {}
export class IllegalTransitionError extends JournalError {}
export class AuthorityDeniedError extends JournalError {}
export class CheckpointTooNewError extends JournalError {}

// ---------------------------------------------------------------------------
// Schema validation (B-N01: integrity validation, fail closed)
// ---------------------------------------------------------------------------

const KINDS: ReadonlySet<string> = new Set<JournalKind>([
  "opened", "dispatch_intent", "dispatch_settled", "effect_settled",
  "quarantined", "checkpoint", "resumed", "closed", "budget_committed",
  // B-003: additive kind (old journals never contain it).
  "reconciled",
]);

function isObj(x: unknown): x is Record<string, any> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function need(cond: boolean, msg: string): void {
  if (!cond) throw new JournalValidationError(msg);
}

/** B002-F04-R (REV-B-002-07): deterministic content hash (FNV-1a) — the
 *  SINGLE hash function for the checkpoint observation references. The
 *  journal ENFORCES reference integrity: when a recoverable reference
 *  carries its content, the contentHash MUST recompute from the STORED
 *  content (one rule: writer pre-append == strict open == recovery fold).
 *  The gateway kernel RE-EXPORTS this function — no second algorithm. */
export function stableHash(value: unknown): string {
  const s = JSON.stringify(value ?? null);
  let h1 = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h1 ^= s.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193) >>> 0;
  }
  return "fnv1a:" + h1.toString(16) + ":len" + s.length;
}

export function validateLine(raw: string): JournalLine {
  let line: unknown;
  try {
    line = JSON.parse(raw);
  } catch {
    throw new JournalValidationError("line is not valid JSON");
  }
  need(isObj(line), "line is not an object");
  need(line.v === JOURNAL_VERSION, `unsupported journal version ${String(line.v)}`);
  need(Number.isInteger(line.seq) && (line.seq as number) >= 0, "seq must be a non-negative integer");
  need(Number.isFinite(line.ts), "ts must be finite");
  need(typeof line.missionId === "string" && (line.missionId as string).length > 0, "missionId required");
  need(typeof line.kind === "string" && KINDS.has(line.kind), `unknown kind ${String(line.kind)}`);
  need(isObj(line.payload), "payload must be an object");
  const p = line.payload;
  switch (line.kind) {
    case "opened":
      // B-N05: deadlines are absolute finite numbers; a negative epoch is a
      // malformed value, not a policy decision.
      need(p.deadlineAt >= 0, "opened.deadlineAt must be >= 0");
      need(Number.isSafeInteger(p.deadlineAt) || p.deadlineAt === Number.MAX_SAFE_INTEGER, "opened.deadlineAt must be a safe integer");
      need(typeof p.sessionId === "string", "opened.sessionId");
      need(typeof p.principalId === "string", "opened.principalId");
      need(typeof p.runId === "string", "opened.runId");
      need(Number.isFinite(p.deadlineAt), "opened.deadlineAt");
      need(typeof p.contextHash === "string", "opened.contextHash");
      // B-003 (spec §3.2-A): additive persistent per-mission opt-in. When
      // present it MUST be exactly "b003-v1" (absent => historical B-002).
      if (p.durabilityPolicy !== undefined) {
        need(p.durabilityPolicy === "b003-v1", "opened.durabilityPolicy must be 'b003-v1' when present");
      }
      break;
    case "dispatch_intent":
      need(typeof p.dispatchKey === "string" && (p.dispatchKey as string).length > 0, "dispatch_intent.dispatchKey");
      need(Number.isInteger(p.turn), "dispatch_intent.turn");
      need(typeof p.toolName === "string", "dispatch_intent.toolName");
      need(typeof p.argsHash === "string", "dispatch_intent.argsHash");
      need(p.effectClass === "idempotent" || p.effectClass === "non_idempotent" || p.effectClass === "unknown", "dispatch_intent.effectClass");
      need(typeof p.verificationLevel === "string", "dispatch_intent.verificationLevel");
      // REV-B-001-02 F03 / B-N05: a consumedDelta may only ADD consumption.
      // Negative values would replenish the budget after restart.
      if (p.consumedDelta !== undefined) {
        need(isObj(p.consumedDelta), "dispatch_intent.consumedDelta must be an object");
        if (p.consumedDelta.steps !== undefined) {
          need(Number.isSafeInteger(p.consumedDelta.steps) && (p.consumedDelta.steps as number) >= 0, "consumedDelta.steps must be a non-negative safe integer");
        }
        if (p.consumedDelta.toolCalls !== undefined) {
          need(Number.isSafeInteger(p.consumedDelta.toolCalls) && (p.consumedDelta.toolCalls as number) >= 0, "consumedDelta.toolCalls must be a non-negative safe integer");
        }
      }
      // B-003 (spec §1.1): the PERSISTENT verification input, persisted
      // verbatim on the line (post-crash reconciliation needs the FULL ref).
      // Structural validation — the SAME rules as the dispatchIntent input
      // validation (capability non-empty; other fields strings when present).
      // Absent => byte-identical B-002 payload.
      if (p.verifyRef !== undefined) {
        need(isObj(p.verifyRef), "dispatch_intent.verifyRef must be an object");
        need(typeof p.verifyRef.capability === "string" && (p.verifyRef.capability as string).length > 0, "verifyRef.capability must be a non-empty string");
        for (const k of ["target", "device", "expectedDigest", "operationRef", "executionId", "ledgerRef", "deviceId", "operationId"] as const) {
          const v = (p.verifyRef as Record<string, unknown>)[k];
          if (v !== undefined) need(typeof v === "string", "verifyRef." + k + " must be a string when present");
        }
      }
      // B-003 (spec §1.1/§5.1): additive canonical digest of the host-supplied
      // verifyRef (computed by the writer via verifyRefDigest from the frozen
      // contracts). Absent => byte-identical B-002 payload.
      if (p.verifyRefDigest !== undefined) {
        need(typeof p.verifyRefDigest === "string" && (p.verifyRefDigest as string).length > 0, "dispatch_intent.verifyRefDigest must be a non-empty string");
      }
      break;
    case "dispatch_settled":
      need(typeof p.dispatchKey === "string", "dispatch_settled.dispatchKey");
      need(p.transportOutcome === "ok" || p.transportOutcome === "error" || p.transportOutcome === "timeout" || p.transportOutcome === "unknown", "dispatch_settled.transportOutcome");
      need(typeof p.verificationLevel === "string", "dispatch_settled.verificationLevel");
      // B002-R04: the structured transport diagnostic, validated in the schema
      // exactly like the writer validates it (one rule, validate == writer == fold).
      if (p.cause !== undefined) need(typeof p.cause === "string" && (p.cause as string).length <= 512, "dispatch_settled.cause");
      if (p.effectMayBeApplied !== undefined) need(typeof p.effectMayBeApplied === "boolean", "dispatch_settled.effectMayBeApplied");
      break;
    case "effect_settled":
      need(typeof p.dispatchKey === "string", "effect_settled.dispatchKey");
      need(p.effectState === "applied" || p.effectState === "not_applied", "effect_settled.effectState");
      need(typeof p.verifiedBy === "string" && (p.verifiedBy as string).length > 0, "effect_settled.verifiedBy");
      break;
    case "quarantined":
      need(p.reason === "effect_unknown" || p.reason === "journal_inconsistent" || p.reason === "checkpoint_invalid", "quarantined.reason");
      break;
    case "checkpoint": {
      // B-N01/B-N05: versioned checkpoint contract.
      need(Number.isInteger(p.version), "checkpoint.version");
      need((p.version as number) >= 1, "checkpoint.version >= 1");
      if ((p.version as number) > CHECKPOINT_MAX_VERSION) throw new CheckpointTooNewError(`checkpoint version ${p.version} > supported ${CHECKPOINT_MAX_VERSION}`);
      need(isObj(p.goalRef) && typeof p.goalRef.sessionId === "string" && Number.isInteger(p.goalRef.turnCount), "checkpoint.goalRef");
      need(isObj(p.progress) && Number.isInteger(p.progress.turnsCompleted) && Number.isFinite(p.progress.lastObservedAt), "checkpoint.progress");
      // F03: checkpoint budget counters must be NON-NEGATIVE (a checkpoint
      // can never grant budget back).
      need(isObj(p.budgets) && Number.isSafeInteger(p.budgets.stepsConsumed) && (p.budgets.stepsConsumed as number) >= 0, "checkpoint.budgets.stepsConsumed must be a non-negative safe integer");
      need(Number.isSafeInteger(p.budgets.toolCallsConsumed) && (p.budgets.toolCallsConsumed as number) >= 0, "checkpoint.budgets.toolCallsConsumed must be a non-negative safe integer");
      need(Number.isFinite(p.budgets.elapsedBudgetMs) && (p.budgets.elapsedBudgetMs as number) >= 0, "checkpoint.budgets.elapsedBudgetMs must be non-negative");
      need(Number.isSafeInteger(p.budgets.stagnationEpisodes) && (p.budgets.stagnationEpisodes as number) >= 0, "checkpoint.budgets.stagnationEpisodes must be a non-negative safe integer");
      need(isObj(p.remainingWork) && Array.isArray(p.remainingWork.pendingIntents), "checkpoint.remainingWork");
      if (p.remainingWork.openDirectives !== undefined) {
        need(Number.isInteger(p.remainingWork.openDirectives), "checkpoint.remainingWork.openDirectives must be an integer when present");
      }
      need(Number.isFinite(p.deadlineAt), "checkpoint.deadlineAt absolute");
      // REV-B-001-03 F07: recoverable references, validated when present.
      if (p.goalRevision !== undefined) {
        need(typeof p.goalRevision === "string" && (p.goalRevision as string).length > 0, "checkpoint.goalRevision must be a non-empty string");
      }
      if (p.turnRef !== undefined) {
        need(isObj(p.turnRef) && typeof p.turnRef.turnId === "string" && (p.turnRef.turnId as string).length > 0 && typeof p.turnRef.contentHash === "string" && (p.turnRef.contentHash as string).length > 0, "checkpoint.turnRef requires turnId + contentHash");
      }
      if (p.observations !== undefined) {
        need(Array.isArray(p.observations), "checkpoint.observations must be an array");
        for (const obs of p.observations as unknown[]) {
          need(isObj(obs) && typeof (obs as any).ref === "string" && (obs as any).ref.length > 0 && typeof (obs as any).contentHash === "string" && (obs as any).contentHash.length > 0, "checkpoint.observations[] requires ref + contentHash");
          // REV-B-002-06 F04: the recoverable content (when present) is part
          // of the record contract — validated identically on the writer and
          // on every recovery fold (one rule, validate == writer == fold).
          if ((obs as any).content !== undefined) {
            need(typeof (obs as any).content === "string", "checkpoint.observations[].content must be a string when present");
            // B002-F04-R (REV-B-002-07): REFERENCE INTEGRITY ENFORCEMENT —
            // when the referenced content IS durable with the ref, the
            // integrity hash MUST equal stableHash(content). ONE rule,
            // enforced by the writer pre-append, by the strict open and by
            // the recovery fold (validateLine is the single schema gate).
            need((obs as any).contentHash === stableHash((obs as any).content), "checkpoint.observations[].contentHash must equal stableHash(content) (reference integrity)");
          }
        }
        // B002-F04-R1 (REV-B-002-09): the SAME union+integrity rule applies
        // WITHIN a single checkpoint (starting from an empty collection): a
        // ref may NEVER appear twice with DIFFERENT content/hash inside ONE
        // record — the resolution of the ref would be ambiguous. The FULL
        // reference is kept and compared EXACTLY as the cross-checkpoint
        // rule (content AND hash — content is optional: a ref present with
        // content and absent/with different content is INCOMPATIBLE, even
        // without an hash collision). Enforced by the single schema gate
        // (writer pre-append == strict open == fold).
        const seenObs = new Map<string, CheckpointReference>();
        for (const obs of p.observations as unknown[]) {
          const ref = (obs as any).ref as string;
          const prev = seenObs.get(ref);
          if (prev !== undefined) {
            need(
              prev.contentHash === (obs as any).contentHash && prev.content === (obs as any).content,
              "checkpoint.observations: ref " + ref + " appears twice with DIFFERENT content/hash (intra-checkpoint reference integrity)",
            );
            continue;
          }
          seenObs.set(ref, obs as CheckpointReference);
        }
      }
      break;
    }
    case "resumed":
      need(Number.isInteger(p.resumeEpoch) && (p.resumeEpoch as number) >= 1, "resumed.resumeEpoch");
      need(p.byOperator === true, "resumed requires byOperator=true (B-N06: startup never resumes)");
      // REV-B-001-03 F08: operator binding is represented (not judged here —
      // authentication belongs to the governed resume entry point / adapter).
      if (p.operatorId !== undefined) {
        need(typeof p.operatorId === "string" && (p.operatorId as string).length > 0, "resumed.operatorId must be a non-empty string");
      }
      break;
    case "budget_committed": {
      // REV-B-001-03 F03 / B-002 contract: pre-commitment of budget BEFORE
      // the activity that consumes it. Cumulative monotonic counters, same
      // rules as checkpoint budgets (non-negative safe integers).
      need(isObj(p.budgets) && Number.isSafeInteger(p.budgets.stepsConsumed) && (p.budgets.stepsConsumed as number) >= 0, "budget_committed.budgets.stepsConsumed must be a non-negative safe integer");
      need(Number.isSafeInteger(p.budgets.toolCallsConsumed) && (p.budgets.toolCallsConsumed as number) >= 0, "budget_committed.budgets.toolCallsConsumed must be a non-negative safe integer");
      need(Number.isFinite(p.budgets.elapsedBudgetMs) && (p.budgets.elapsedBudgetMs as number) >= 0, "budget_committed.budgets.elapsedBudgetMs must be non-negative");
      need(Number.isSafeInteger(p.budgets.stagnationEpisodes) && (p.budgets.stagnationEpisodes as number) >= 0, "budget_committed.budgets.stagnationEpisodes must be a non-negative safe integer");
      if (p.dispatchKey !== undefined) {
        need(typeof p.dispatchKey === "string" && (p.dispatchKey as string).length > 0, "budget_committed.dispatchKey");
      }
      // B002-R03: the cognitive activity label (optional, when present it
      // must be a non-empty string — validated identically on both paths).
      if (p.activity !== undefined) {
        need(typeof p.activity === "string" && (p.activity as string).length > 0, "budget_committed.activity");
      }
      break;
    }
    case "reconciled": {
      // B-003 (spec §3.2-C / §5.2): ONE additive line kind, TWO variants.
      // STRUCTURAL gate only: the variant is recognized, the required fields
      // are present with the correct types, and the FULL VerificationEvidence
      // group follows the contracts' shape (group-mandatory, §2.3). The
      // TEMPORAL bounds (observedAt >= intentTs, <= commitTime) need the
      // dispatch's intent ts — enforced at fold/applyLine time via
      // validateEvidence from the frozen contracts. Old journals never
      // contain this kind => the fold is identical.
      need(p.action === "attest_effect" || p.action === "release_quarantine", "reconciled.action must be attest_effect|release_quarantine");
      if (p.action === "attest_effect") {
        need(typeof p.operatorId === "string" && (p.operatorId as string).length > 0, "reconciled.operatorId must be a non-empty string");
        need(typeof p.dispatchKey === "string" && (p.dispatchKey as string).length > 0, "reconciled.dispatchKey");
        need(p.outcome === "applied" || p.outcome === "not_applied", "reconciled.outcome must be applied|not_applied");
        need(isObj(p.evidence), "reconciled.evidence must be an object");
        const e = p.evidence;
        const nonEmptyStr = (v: unknown): boolean => typeof v === "string" && (v as string).length > 0;
        need(nonEmptyStr(e.missionId), "reconciled.evidence.missionId");
        need(nonEmptyStr(e.dispatchKey), "reconciled.evidence.dispatchKey");
        need(nonEmptyStr(e.capability), "reconciled.evidence.capability");
        need(nonEmptyStr(e.deviceId), "reconciled.evidence.deviceId");
        need(nonEmptyStr(e.verifyRefDigest), "reconciled.evidence.verifyRefDigest");
        need(e.state === "applied" || e.state === "not_applied", "reconciled.evidence.state");
        need(nonEmptyStr(e.semanticLevel), "reconciled.evidence.semanticLevel");
        need(nonEmptyStr(e.evidenceSource), "reconciled.evidence.evidenceSource");
        need(Number.isFinite(e.observedAt), "reconciled.evidence.observedAt");
        need(nonEmptyStr(e.verifierId), "reconciled.evidence.verifierId");
        need(nonEmptyStr(e.provenanceFingerprint), "reconciled.evidence.provenanceFingerprint");
        if (e.detailHash !== undefined) need(nonEmptyStr(e.detailHash), "reconciled.evidence.detailHash");
      } else {
        // release_quarantine: the operator binding is the only required field.
        need(typeof p.operatorId === "string" && (p.operatorId as string).length > 0, "reconciled.operatorId must be a non-empty string");
      }
      break;
    }
    case "closed":
      need(typeof p.terminalReason === "string" && (p.terminalReason as string).length > 0, "closed.terminalReason");
      break;
  }
  return line as JournalLine;
}

// ---------------------------------------------------------------------------
// State machine (RFC-DMR-5) — mission + dispatch/effect lifecycles
// ---------------------------------------------------------------------------

export type MissionStatus =
  | "OPEN"                // opened, no dispatch intent yet
  | "RUNNING"             // at least one durable intent
  | "UNRESOLVED"          // intent without effect settlement (recovery view)
  | "QUARANTINED"
  | "CLOSED"
  | "JOURNAL_INCONSISTENT";

export interface DispatchState {
  dispatchKey: string;
  effectClass: EffectClass;
  transportSettled: boolean;
  transportOutcome?: TransportOutcome;
  effectSettled: boolean;
  effectState?: EffectState;
  verifiedBy?: string;
  /** B002-R04: the structured transport diagnostic, REBUILT by the fold so
   *  recovery never loses the settlement evidence the writer persisted. */
  cause?: string;
  effectMayBeApplied?: boolean;
  /** B-003 (spec §1.1/§5.1): additive dispatch fields REBUILT by the fold
   *  from the dispatch_intent line — reconciliation works after a restart. */
  toolName?: string;
  argsHash?: string;
  /** B-003 (spec §1.1): the FULL host-supplied verification inputs,
   *  REBUILT by the fold — post-crash reconciliation/re-verification needs
   *  them (target, expectedDigest, operationRef, executionId, ledgerRef,
   *  deviceId, operationId), NOT just the digest. */
  verifyRef?: VerificationRef;
  /** Canonical digest of the host-supplied verifyRef (spec §1.1). */
  verifyRefDigest?: string;
  /** The intent line's timestamp — the fold needs it for the temporal
   *  validation of attest_effect evidence (observedAt >= intentTs). */
  intentTs?: number;
  /** B-003 (spec §3.2-B): true iff a reconciled/attest_effect record exists
   *  for this dispatchKey with a conclusive outcome (applied|not_applied).
   *  Rebuilt by the fold; the unified predicate reads it. */
  conclusiveAttestation: boolean;
  /** W01 (REV-B-003-04 follow-up): the ATTESTED OUTCOME (applied|not_applied)
   *  of the conclusive reconciled/attest_effect record. Set by applyLine
   *  (the SINGLE application path — writer mirror AND recovery fold), so
   *  buildRecoveryContext enumerates the resolved effects identically LIVE
   *  and after a journal reopen (never restart at zero). The
   *  release_quarantine variant carries NO outcome and leaves it untouched.
   *  B-002 (no durabilityPolicy): never set — bit-identical. */
  attestedOutcome?: "applied" | "not_applied";
}

export interface MissionState {
  missionId: string;
  status: MissionStatus;
  sessionId?: string;
  principalId?: string;
  runId?: string;
  deadlineAt?: number;
  contextHash?: string;
  resumeEpoch: number;
  lastCheckpoint?: CheckpointPayload;
  /** B-N05: consumed-budget deltas persisted with intents BEFORE execution. */
  consumedDelta: { steps: number; toolCalls: number };
  /** REV-B-001-03 F03: last durable budget state (checkpoint or
   *  budget_committed, whichever advanced further). Checkpoints that violate
   *  monotonicity versus this state are REJECTED by the fold, exactly like
   *  the writer rejects them — a sequence refused by the writer can never be
   *  accepted during recovery. */
  committedBudgets: MissionBudgets;
  dispatches: Map<string, DispatchState>;
  /** B-003 (spec §3.2-A): persistent per-mission B-003 opt-in. ABSENT =>
   *  historical B-002 behaviour; PRESENT => writer AND fold bound to the
   *  B-003 policy for the WHOLE mission life (policy_downgrade FORBIDDEN). */
  durabilityPolicy?: DurabilityPolicy;
  terminalReason?: string;
}

function emptyMission(missionId: string): MissionState {
  return { missionId, status: "OPEN", resumeEpoch: 0, consumedDelta: { steps: 0, toolCalls: 0 }, committedBudgets: { stepsConsumed: 0, toolCallsConsumed: 0, elapsedBudgetMs: 0, stagnationEpisodes: 0 }, dispatches: new Map() };
}

/** REV-B-001-03 F03: identical monotonicity rule for writer and recovery
 *  fold. Throws IllegalTransitionError on any decrease. */
function requireMonotonicBudgets(m: MissionState, next: MissionBudgets, op: string): void {
  const prev = m.committedBudgets;
  if (next.stepsConsumed < prev.stepsConsumed) throw new IllegalTransitionError(`${op}: stepsConsumed must not decrease (B-N05 monotonicity)`);
  if (next.toolCallsConsumed < prev.toolCallsConsumed) throw new IllegalTransitionError(`${op}: toolCallsConsumed must not decrease (B-N05 monotonicity)`);
  if (next.elapsedBudgetMs < prev.elapsedBudgetMs) throw new IllegalTransitionError(`${op}: elapsedBudgetMs must not decrease (B-N05 monotonicity)`);
  if (next.stagnationEpisodes < prev.stagnationEpisodes) throw new IllegalTransitionError(`${op}: stagnationEpisodes must not decrease (B-N05 monotonicity)`);
  // Safe-accumulation check: the summed state cannot overflow.
  if (!Number.isSafeInteger(next.stepsConsumed) || !Number.isSafeInteger(next.toolCallsConsumed) || !Number.isSafeInteger(next.stagnationEpisodes)) {
    throw new IllegalTransitionError(`${op}: budget counters must be safe integers`);
  }
  m.committedBudgets = { ...next };
}

/** B002-R05 (writer AND fold share ONE predicate): a dispatch is UNCERTAIN
 *  when its effect is unsettled AND the transport did not acknowledge it with
 *  a structured ok. An unsettled intent alone IS uncertain (the effect may be
 *  in flight / applied on crash); a transport error/timeout/unknown outcome
 *  without effect settlement IS uncertain. Only a transport-acknowledged (ok)
 *  dispatch is DISTINGUISHED — and even then the ack authorizes no semantic
 *  replay and no dependent activity beyond the duplicate-key guard. */
export function dispatchIsUncertain(d: DispatchState): boolean {
  return !d.effectSettled && !(d.transportSettled && d.transportOutcome === "ok");
}

/** B002-R05: the journal's own invariant for ordinary terminal closure. A
 *  `closed` record may NEVER be applied over a mission holding an uncertain
 *  dispatch — the writer refuses it pre-append AND the recovery fold rejects
 *  it (JOURNAL_INCONSISTENT), so a smuggled or legacy CLOSE line can never
 *  conceal a genuinely uncertain effect on either path. */
export function assertNoUncertainDispatches(m: MissionState, op: string): void {
  const uncertain = [...m.dispatches.values()].filter(dispatchIsUncertain);
  if (uncertain.length > 0) {
    throw new IllegalTransitionError(
      `${op}: terminal close refused over an uncertain effect (B002-R05) — dispatch ${uncertain[0].dispatchKey} is unsettled; quarantine + operator reconciliation is the ONLY path`,
    );
  }
}

/** B-003 (spec §3.4.6): the shared close invariant for BOTH the writer and
 *  the fold (writer == fold, B-001 discipline). WITHOUT durabilityPolicy the
 *  behaviour is byte-identical to B-002 (assertNoUncertainDispatches alone).
 *  For a b003-v1 opt-in mission the STRICTER rule replaces the W05 uncertain
 *  check for non-idempotent dispatches: close is refused while ANY
 *  non-idempotent dispatch is not resolved by the unified predicate
 *  (effectSettled || conclusiveAttestation) — closing must never make a
 *  necessary verification unreachable (a transport-acknowledged-but-
 *  UNVERIFIED effect blocks close just like a genuinely uncertain one;
 *  a conclusively ATTESTED effect unblocks it). Idempotent dispatches keep
 *  the exact B-002 treatment (transport-acknowledged ok is clean;
 *  genuinely uncertain ones are still refused). */
function assertCloseDispatches(m: MissionState, op: string): void {
  if (m.durabilityPolicy !== "b003-v1") {
    assertNoUncertainDispatches(m, op);
    return;
  }
  const bad = [...m.dispatches.values()].filter(
    (d) =>
      (d.effectClass !== "idempotent" && !isDispatchResolvedB003(d)) ||
      // W04.3 (REV-B-003-04): the idempotent branch ALSO honours the
      // conclusive attestation — a conclusively ATTESTED dispatch unblocks
      // close consistently with the unified predicate (the historical B-002
      // dispatchIsUncertain alone is NOT the resolution decision for a
      // b003-v1 mission).
      (d.effectClass === "idempotent" && dispatchIsUncertain(d) && !isDispatchResolvedB003(d)),
  );
  if (bad.length > 0) {
    const d = bad[0];
    throw new IllegalTransitionError(
      d.effectClass !== "idempotent"
        ? op + ": B-003 close refused over an unresolved non-idempotent effect (spec §3.4.6) — dispatch " + d.dispatchKey + " must be reconciled first (closing must not make verification unreachable)"
        : op + ": terminal close refused over an uncertain effect (B002-R05) — dispatch " + d.dispatchKey + " is unsettled; quarantine + operator reconciliation is the ONLY path",
    );
  }
}

/** B-003 W03/W04 (REV-B-003-04): ONE shared attest_effect rule applied by
 *  BOTH the writer (reconcileAttest, pre-append) AND the recovery fold
 *  (applyLine "reconciled") — writer == fold discipline (B-001). The B-002
 *  historical path is SEPARATE and untouched: the reconciled kind exists
 *  ONLY for missions bound to durabilityPolicy "b003-v1" (opt-in per
 *  mission; policy_downgrade FORBIDDEN). Fail closed: any violation throws
 *  (the fold marks the mission JOURNAL_INCONSISTENT; the writer refuses
 *  BEFORE the durable append — zero writes, no seq consumed, writer
 *  un-poisoned). */
function assertAttestEffectBinding(
  m: MissionState,
  dispatchKey: string,
  d: DispatchState | undefined,
  e: VerificationEvidence,
  outcome: "applied" | "not_applied",
  commitTime: number,
  op: string,
): void {
  // W04.4: policy presence — attesting on a mission WITHOUT the persisted
  // b003-v1 policy is refused (B-002 default unchanged).
  if (m.durabilityPolicy !== "b003-v1") {
    throw new IllegalTransitionError(op + ": attest_effect refused — the B-003 reconciled lifecycle requires durabilityPolicy 'b003-v1' on the mission (opt-in per mission; B-002 default unchanged)");
  }
  if (!d) throw new IllegalTransitionError(op + ": attest_effect without intent");
  if (d.effectSettled || d.conclusiveAttestation) {
    throw new IllegalTransitionError(op + ": refused: dispatch " + dispatchKey + " already resolved (duplication forbidden)");
  }
  // spec §2.2: mission + dispatch binding; outcome coherence.
  if (e.missionId !== m.missionId) throw new JournalValidationError(op + ": evidence.missionId does not bind to this mission");
  if (e.dispatchKey !== dispatchKey) throw new JournalValidationError(op + ": evidence.dispatchKey does not bind to this dispatch");
  if (e.state !== outcome) throw new JournalValidationError(op + ": evidence.state must equal the attested outcome");
  // W03: a dispatch WITHOUT a persisted verifyRef CANNOT be conclusively
  // attested — the toolName-only fallback is for verifier LOOKUP only,
  // never sufficient proof (reconciliation yields unknown_retained; the
  // journal refuses any attempted binding, fail closed).
  if (d.verifyRef === undefined || d.verifyRefDigest === undefined) {
    throw new JournalValidationError(op + ": dispatch " + dispatchKey + " carries no persisted verifyRef — a dispatch without a valid verifyRef cannot be conclusively attested (unknown_retained; never a fabricated binding)");
  }
  // W03 digest integrity: the PERSISTED digest must recompute from the
  // PERSISTED verifyRef (a smuggled/tampered intent line fails closed),
  // and the evidence digest must equal it.
  const recomputed = verifyRefDigest(d.verifyRef);
  if (recomputed !== d.verifyRefDigest) {
    throw new JournalValidationError(op + ": dispatch " + dispatchKey + " persisted verifyRefDigest does not recompute from its verifyRef (fail closed)");
  }
  if (e.verifyRefDigest !== d.verifyRefDigest) {
    throw new JournalValidationError(op + ": evidence.verifyRefDigest does not match the dispatch's persisted verifyRefDigest");
  }
  // W03: capability + device binding against the PERSISTED verifyRef.
  if (e.capability !== d.verifyRef.capability) {
    throw new JournalValidationError(op + ": evidence.capability does not bind to the dispatch's persisted verifyRef capability");
  }
  const persistedDevice = d.verifyRef.device ?? d.verifyRef.deviceId;
  if (persistedDevice === undefined) {
    throw new JournalValidationError(op + ": dispatch " + dispatchKey + " verifyRef carries no device binding — the evidence cannot be bound to a device (fail closed)");
  }
  if (e.deviceId !== persistedDevice) {
    throw new JournalValidationError(op + ": evidence.deviceId does not bind to the dispatch's persisted verifyRef device");
  }
  // spec §2.3: temporal bounds + intent coherence — the contracts'
  // validator (observedAt >= intentTs AND <= commitTime).
  if (!Number.isFinite(d.intentTs)) throw new JournalValidationError(op + ": dispatch intent ts unknown (fail closed)");
  const vErr = validateEvidence(e, d.intentTs as number, commitTime);
  if (vErr) throw new JournalValidationError(op + ": invalid evidence (" + vErr + ")");
}

/**
 * Apply a single validated line to a mission state. Throws
 * IllegalTransitionError on illegal transitions; CheckpointTooNewError for
 * unsupported checkpoint versions (fail-closed, B-N01).
 */
export function applyLine(m: MissionState, line: JournalLine): void {
  const p = line.payload;
  switch (line.kind) {
    case "opened": {
      if (m.status !== "OPEN") throw new IllegalTransitionError("opened on non-OPEN mission");
      m.sessionId = p.sessionId;
      m.principalId = p.principalId;
      m.runId = p.runId;
      m.deadlineAt = p.deadlineAt;
      m.contextHash = p.contextHash;
      // B-003 (spec §3.2-A): the fold rebuilds the additive opt-in field.
      if (p.durabilityPolicy !== undefined) m.durabilityPolicy = p.durabilityPolicy as DurabilityPolicy;
      break;
    }
    case "dispatch_intent": {
      if (m.status !== "OPEN" && m.status !== "RUNNING") throw new IllegalTransitionError("dispatch_intent on non-live mission");
      const key = p.dispatchKey as string;
      if (m.dispatches.has(key)) throw new IllegalTransitionError(`duplicate dispatchKey ${key}`);
      m.dispatches.set(key, {
        dispatchKey: key, effectClass: p.effectClass as EffectClass,
        transportSettled: false, effectSettled: false, conclusiveAttestation: false,
        // B-003: additive fields rebuilt from the intent line.
        toolName: p.toolName as string, argsHash: p.argsHash as string,
        ...(p.verifyRef !== undefined ? { verifyRef: p.verifyRef as VerificationRef } : {}),
        ...(p.verifyRefDigest !== undefined ? { verifyRefDigest: p.verifyRefDigest as string } : {}),
        intentTs: line.ts,
      });
      // B-N05 + REV-B-001-03 F03: the fold applies the IDENTICAL rule the
      // writer applies — a negative or non-safe-integer delta is REJECTED,
      // never silently skipped. A sequence the writer would refuse must never
      // be accepted during recovery.
      const delta = p.consumedDelta;
      if (delta !== undefined) {
        if (!isObj(delta)) throw new IllegalTransitionError("dispatch_intent consumedDelta must be an object");
        if (delta.steps !== undefined && !(Number.isSafeInteger(delta.steps) && (delta.steps as number) >= 0)) {
          throw new IllegalTransitionError("dispatch_intent consumedDelta.steps must be a non-negative safe integer");
        }
        if (delta.toolCalls !== undefined && !(Number.isSafeInteger(delta.toolCalls) && (delta.toolCalls as number) >= 0)) {
          throw new IllegalTransitionError("dispatch_intent consumedDelta.toolCalls must be a non-negative safe integer");
        }
        m.consumedDelta.steps += (delta.steps as number) ?? 0;
        m.consumedDelta.toolCalls += (delta.toolCalls as number) ?? 0;
      }
      m.status = "RUNNING";
      break;
    }
    case "dispatch_settled": {
      if (m.status !== "RUNNING") throw new IllegalTransitionError("dispatch_settled on non-RUNNING mission");
      const d = m.dispatches.get(p.dispatchKey as string);
      if (!d) throw new IllegalTransitionError("dispatch_settled without intent");
      if (d.transportSettled) throw new IllegalTransitionError("dispatch_settled twice");
      d.transportSettled = true;
      d.transportOutcome = p.transportOutcome as TransportOutcome;
      // B002-R04: the structured diagnostic is PART OF the fold — the same
      // fields the writer validated are rebuilt into DispatchState, so a
      // recovered mission reconciles exactly like the live one. A structurally
      // invalid diagnostic is rejected here exactly as validateLine rejects it.
      if (p.cause !== undefined) {
        need(typeof p.cause === "string" && (p.cause as string).length <= 512, "dispatch_settled.cause must be a string of at most 512 chars");
        d.cause = p.cause as string;
      }
      if (p.effectMayBeApplied !== undefined) {
        need(typeof p.effectMayBeApplied === "boolean", "dispatch_settled.effectMayBeApplied must be a boolean");
        d.effectMayBeApplied = p.effectMayBeApplied as boolean;
      }
      break;
    }
    case "effect_settled": {
      // B-N02: transport settlement does NOT establish effect settlement;
      // the effect record stands alone with explicit verification.
      // REV-B-001-02 F04: the fold/recovery path enforces the IDENTICAL
      // ordering the writer enforces — transport must be settled first.
      if (m.status !== "RUNNING" && m.status !== "UNRESOLVED") throw new IllegalTransitionError("effect_settled on non-RUNNING mission");
      const d = m.dispatches.get(p.dispatchKey as string);
      if (!d) throw new IllegalTransitionError("effect_settled without intent");
      if (!d.transportSettled) throw new IllegalTransitionError("effect_settled before transport settlement (B-N02 ordering)");
      if (d.effectSettled) throw new IllegalTransitionError("effect_settled twice");
      d.effectSettled = true;
      d.effectState = p.effectState as EffectState;
      d.verifiedBy = p.verifiedBy;
      break;
    }
    case "quarantined": {
      if (m.status === "CLOSED" || m.status === "JOURNAL_INCONSISTENT") throw new IllegalTransitionError("quarantine on terminal mission");
      m.status = "QUARANTINED";
      break;
    }
    case "checkpoint": {
      if (m.status === "CLOSED" || m.status === "QUARANTINED" || m.status === "JOURNAL_INCONSISTENT") throw new IllegalTransitionError("checkpoint on terminal mission");
      // REV-B-001-03 F03: the recovery fold enforces the SAME monotonicity
      // rule the writer enforces before appending — a checkpoint that would
      // decrease a committed counter is rejected here exactly as the writer
      // rejects it, so a restarted journal can never replenish budget.
      requireMonotonicBudgets(m, p.budgets as MissionBudgets, "fold checkpoint");
      // REV-B-002-06 F04: observation references are ACCUMULATED across
      // checkpoints in the last durable view — a later checkpoint WITHOUT
      // observations NEVER replaces/loses the refs already carried. The
      // writer mirror and the recovery fold share this ONE rule (applyLine
      // is the single application path). The on-disk record is untouched:
      // only the folded view accumulates (union by ref).
      const prevObs = m.lastCheckpoint?.observations;
      const nextObs = p.observations as CheckpointReference[] | undefined;
      if (prevObs && prevObs.length > 0) {
        const merged: CheckpointReference[] = [...prevObs];
        for (const o of nextObs ?? []) {
          const existing = merged.find((x) => x.ref === o.ref);
          if (existing) {
            // B002-F04-R (REV-B-002-07): reference integrity — the SAME ref
            // may NEVER re-appear with a different content/hash (a smuggled
            // duplicate poisons the fold: fail closed, JOURNAL_INCONSISTENT).
            if (existing.contentHash !== o.contentHash || existing.content !== o.content) {
              throw new IllegalTransitionError("checkpoint observation ref " + o.ref + " re-appears with DIFFERENT content/hash — reference integrity violation (fail closed)");
            }
            continue;
          }
          merged.push(o);
        }
        m.lastCheckpoint = { ...(p as unknown as CheckpointPayload), observations: merged };
      } else {
        m.lastCheckpoint = p as unknown as CheckpointPayload;
      }
      break;
    }
    case "budget_committed": {
      // REV-B-001-03 F03 / B-002 contract F03: pre-commitment of budget
      // BEFORE the activity that consumes it. Same monotonicity rule.
      if (m.status === "CLOSED" || m.status === "QUARANTINED" || m.status === "JOURNAL_INCONSISTENT") throw new IllegalTransitionError("budget_committed on terminal mission");
      requireMonotonicBudgets(m, p.budgets as MissionBudgets, "fold budget_committed");
      break;
    }
    case "reconciled": {
      // B-003 (spec §3.2-B/C): writer == fold discipline. ONE shared rule
      // (assertAttestEffectBinding) gates BOTH the writer (pre-append) and
      // this recovery path — the fold revalidates the temporal bounds, the
      // intent binding, the digest/capability/device binding and the
      // duplicate guard with the SAME code the writer ran. Fail closed:
      // any violation throws => foldLines marks the mission
      // JOURNAL_INCONSISTENT.
      if (m.status === "CLOSED" || m.status === "JOURNAL_INCONSISTENT") {
        throw new IllegalTransitionError("reconciled on terminal mission");
      }
      // W04.4 (REV-B-003-04): the B-003 lifecycle is OPT-IN per mission —
      // a reconciled record on a mission WITHOUT durabilityPolicy "b003-v1"
      // is refused (fail closed; B-002 journals never contain this kind).
      if (m.durabilityPolicy !== "b003-v1") {
        throw new IllegalTransitionError("reconciled refused at fold: the B-003 reconciled lifecycle requires durabilityPolicy 'b003-v1' on the mission (opt-in per mission; B-002 default unchanged)");
      }
      if (p.action === "attest_effect") {
        const key = p.dispatchKey as string;
        assertAttestEffectBinding(m, key, m.dispatches.get(key), p.evidence as VerificationEvidence, p.outcome as "applied" | "not_applied", line.ts, "fold reconciled");
        const d = m.dispatches.get(key)!;
        d.conclusiveAttestation = true;
        // W01 (REV-B-003-04 follow-up): persist the ATTESTED OUTCOME in the
        // applied state — buildRecoveryContext reads it to enumerate the
        // resolved effects (never restart at zero). The writer's in-memory
        // mirror is updated through THIS SAME applyLine (via #append), so
        // the live and the post-reopen states carry it identically. The
        // release_quarantine variant carries no outcome and never touches
        // it; B-002 never reaches this branch (policy-gated).
        d.attestedOutcome = p.outcome as "applied" | "not_applied";
        // Derived condition (spec §3.2-B): an UNRESOLVED mission whose
        // dispatches are ALL resolved recomputes to RUNNING — "reconciled"
        // is a DERIVED condition, never a new persistent status.
        if (m.status === "UNRESOLVED" && [...m.dispatches.values()].every((x) => isDispatchResolvedB003(x))) {
          m.status = "RUNNING";
        }
      } else {
        // release_quarantine (spec §3.2-C/§3.4.1): QUARANTINED => OPEN,
        // ONLY when ALL dispatches are resolved by the unified predicate —
        // the writer gated it; the fold REVALIDATES (fail closed).
        if (m.status !== "QUARANTINED") throw new IllegalTransitionError("release_quarantine on non-QUARANTINED mission");
        const unres = [...m.dispatches.values()].filter((x) => !isDispatchResolvedB003(x));
        if (unres.length > 0) {
          throw new JournalValidationError("release_quarantine refused at fold: unresolved dispatch " + unres[0].dispatchKey + " (fail closed)");
        }
        m.status = "OPEN";
      }
      break;
    }
    case "resumed": {
      if (m.status !== "OPEN" && m.status !== "RUNNING" && m.status !== "UNRESOLVED") throw new IllegalTransitionError("resume on non-resumable mission");
      // W04.1 (REV-B-003-04): for b003-v1 the fold enforces THE approved
      // epoch invariant via the frozen contracts' foldResumedEpochOk:
      // newEpoch === previousEpoch + 1 AND all effects resolved. An epoch
      // jump or a resumed over unresolved effects is REFUSED (fail closed).
      // Without durabilityPolicy: the EXACT B-002 behaviour (bit-identical).
      if (m.durabilityPolicy === "b003-v1") {
        const allEffectsResolved = [...m.dispatches.values()].every((x) => isDispatchResolvedB003(x));
        if (!foldResumedEpochOk(m.resumeEpoch, p.resumeEpoch as number, allEffectsResolved)) {
          throw new IllegalTransitionError("fold resumed: b003-v1 epoch invariant violated (expected previousEpoch+1 with ALL effects resolved) — previous " + m.resumeEpoch + ", new " + String(p.resumeEpoch));
        }
        m.resumeEpoch = p.resumeEpoch as number;
      } else {
        m.resumeEpoch = Math.max(m.resumeEpoch, p.resumeEpoch as number);
      }
      break;
    }
    case "closed": {
      if (m.status === "CLOSED" || m.status === "JOURNAL_INCONSISTENT") throw new IllegalTransitionError("double close");
      // B002-R05 (REV-B-002-05): writer and fold apply THE SAME invariant —
      // an ordinary `closed` over ANY non-clean state (including
      // QUARANTINED or an uncertain dispatch) is rejected. There is NO
      // implicit exception: only the operator reconciliation lifecycle
      // (B-003 resume -> explicit close) may end such a mission.
      assertCloseDispatches(m, "fold closed");
      if (m.status === "QUARANTINED") throw new IllegalTransitionError("fold closed: refuse to close a QUARANTINED mission (R05: no implicit exception; operator reconciliation required)");
      m.status = "CLOSED";
      m.terminalReason = p.terminalReason as string;
      break;
    }
  }
}

/**
 * Deterministic fold of journal lines (RC-1): a pure function of the prefix.
 * Per-line failures mark only the affected mission JOURNAL_INCONSISTENT
 * (fail-closed, RC-4); other missions keep folding. The RC-2 UNRESOLVED
 * classification is a recovery-VIEW only — the fold never writes.
 */
export function foldLines(lines: JournalLine[]): { missions: Map<string, MissionState>; inconsistent: string[] } {
  const missions = new Map<string, MissionState>();
  const inconsistent: string[] = [];
  for (const line of lines) {
    let m = missions.get(line.missionId);
    if (!m) { m = emptyMission(line.missionId); missions.set(line.missionId, m); }
    try {
      applyLine(m, line);
    } catch (err) {
      inconsistent.push(line.missionId);
      m.status = "JOURNAL_INCONSISTENT";
      if (err instanceof CheckpointTooNewError) m.terminalReason = "checkpoint_invalid";
    }
  }
  // RC-2: intent without effect settlement on a live mission -> UNRESOLVED.
  for (const m of missions.values()) {
    if (m.status === "RUNNING") {
      // B-003 (spec §3.2-B): for b003-v1 missions the RC-2 classification
      // uses the UNIFIED predicate — a transport-acknowledged-but-UNVERIFIED
      // dispatch keeps the mission UNRESOLVED. Without durabilityPolicy:
      // the EXACT B-002 check (bit-identical).
      const unresolved = m.durabilityPolicy === "b003-v1"
        ? [...m.dispatches.values()].some((d) => !isDispatchResolvedB003(d))
        : [...m.dispatches.values()].some((d) => !d.effectSettled);
      if (unresolved) m.status = "UNRESOLVED";
    }
  }
  return { missions, inconsistent };
}

// ---------------------------------------------------------------------------
// Writer (RFC-DMR-2 / B-N04) — exclusive ownership, serialized durable appends
// ---------------------------------------------------------------------------

export interface MissionJournalOptions {
  /** Test seam: invoked before each durable write with an op name; throwing
   *  aborts the write (fail-closed). */
  failPoint?: (op: string) => void;
  /** Test seam: clock. */
  now?: () => number;
  /** B-N06/B-N05 seam: live authority re-acquisition check performed at
   *  dispatchIntent and resume; false denies with `authority_lost`.
   *  REV-B-001-03 F08: on resume the governed entry point may hand the
   *  provider the bound OPERATOR identity (operatorId) so authority is
   *  evaluated against an authenticated operator, not just a missionId.
   *  Authentication itself remains the entry point's responsibility. */
  authorityFor?: (missionId: string, operatorId?: string) => boolean;
}

export interface FoldResult {
  missions: Map<string, MissionState>;
  tornTailTruncated: boolean;
  inconsistent: string[];
}

export class MissionJournal {
  #dir: string;
  #journalPath: string;
  #lockPath: string;
  #fd: number | null = null;
  #seq = 0;
  #opts: MissionJournalOptions;
  #missions = new Map<string, MissionState>();
  #opened = false;
  /** F02: identity of THIS instance's lock. Only a matching token may be
   *  removed. Set once when the lock is acquired. */
  #lockToken: string | null = null;
  /** F06: poisoned after an uncertain persistence failure — every further
   *  write is refused until the instance is reopened (fail closed). */
  #poisoned = false;

  constructor(stateDir: string, opts: MissionJournalOptions = {}) {
    this.#dir = path.join(stateDir, "missions");
    this.#journalPath = path.join(this.#dir, "journal.jsonl");
    this.#lockPath = path.join(this.#dir, "journal.lock");
    this.#opts = opts;
  }

  get journalPath(): string { return this.#journalPath; }

  /** Acquire the EXCLUSIVE writer lock (race-safe stale recovery: a lock is
   *  reclaimed only after the owning pid is verified dead), then fold the
   *  existing journal and open the append file descriptor. */
  open(): FoldResult {
    if (this.#opened) throw new JournalWriteError("journal already open");
    fs.mkdirSync(this.#dir, { recursive: true });
    this.#acquireLock();
    try {
      const { lines, tornTail } = this.#readAndTruncateTornTail();
      const folded = foldLines(lines);
      this.#missions = folded.missions;
      this.#seq = lines.reduce((mx, l) => Math.max(mx, l.seq), -1);
      this.#fd = fs.openSync(this.#journalPath, "a");
      this.#opened = true;
      return { missions: this.#missions, tornTailTruncated: tornTail, inconsistent: folded.inconsistent };
    } catch (err) {
      // Failed open (e.g. mid-file corruption, fail-closed): release the
      // lock we took so a retry/inspection path is not blocked.
      this.close();
      throw err;
    }
  }

  close(): void {
    if (this.#fd !== null) { try { fs.closeSync(this.#fd); } catch { /* noop */ } this.#fd = null; }
    this.#opened = false;
    // F02B: the lock is removed ONLY by its owner, and ONLY when the file
    // still carries this instance's token (never another writer's lock).
    if (this.#lockToken !== null) {
      const token = this.#lockToken;
      this.#lockToken = null;
      try {
        const current = fs.readFileSync(this.#lockPath, "utf8");
        if (current === token) fs.rmSync(this.#lockPath, { force: true });
      } catch { /* lock gone or unreadable: nothing to release */ }
    }
  }

  #acquireLock(): void {
    // B001-LOCK-01 (REV-B-001-04, P0): NO automatic stale-lock reclamation.
    // An atomic rename does not provide conditional ownership transfer: a
    // racing creator can have replaced the lock between verification and
    // rename, so automatic reclamation is forbidden. open() fails closed on
    // ANY existing lock; recovery is an explicit, operator-driven act via
    // recoverStaleLock(), which is itself race-safe (quarantine rename +
    // content re-verification) but only ever removes a lock whose holder is
    // verified dead.
    const fd = (() => {
      try {
        return fs.openSync(this.#lockPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600);
      } catch (err: any) {
        if (err.code === "EEXIST") {
          throw new LockHeldError("journal lock held; open() fails closed (B001-LOCK-01: no automatic stale-lock reclamation)");
        }
        throw err;
      }
    })();
    try {
      // F02C: bootId is a real OS-boot identity when obtainable, with a
      // per-process random fallback; recovery consults pid + bootId.
      let bootId = "unknown";
      try {
        const uptime = os.uptime();
        bootId = String(Math.floor(Date.now() / 1000) - Math.floor(uptime));
      } catch { /* fallback stays "unknown" */ }
      const token = JSON.stringify({ pid: process.pid, bootId, openedAt: Date.now(), rand: Math.random().toString(36).slice(2) });
      try { fs.writeSync(fd, token); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      this.#lockToken = token; // F02: remember OUR token
    } catch (err) {
      try { fs.closeSync(fd); } catch { /* noop */ }
      throw err;
    }
  }

  /** B001-LOCK-01: EXPLICIT stale-lock recovery. Removes an existing lock
   *  file only when its holder pid is verified dead (ESRCH) — never for a
   *  live or unverifiable owner. The removal is race-safe: atomic quarantine
   *  rename followed by content re-verification; any mismatch fails closed.
   *  This is an operator action; automatic open() paths never call it. */
  recoverStaleLock(): void {
    let before: string;
    try {
      before = fs.readFileSync(this.#lockPath, "utf8");
    } catch {
      throw new LockHeldError("no lock file present; nothing to recover");
    }
    const holder = this.#parseDead(before);
    if (!holder) throw new LockHeldError("lock holder is live or unverifiable; recovery refused (fail closed)");
    const quarantine = `${this.#lockPath}.reclaimed-${process.pid}-${Math.random().toString(36).slice(2)}`;
    try {
      fs.renameSync(this.#lockPath, quarantine);
    } catch (renameErr: any) {
      if (renameErr.code === "ENOENT") throw new LockHeldError("lock vanished during recovery; nothing to remove");
      throw new LockHeldError(`explicit lock recovery failed closed: ${String(renameErr)}`);
    }
    let quarantined: string;
    try {
      quarantined = fs.readFileSync(quarantine, "utf8");
    } catch {
      // Unreadable quarantine: we cannot prove what we removed. Fail closed
      // and do not attempt any further mutation.
      throw new LockHeldError("quarantined lock unreadable after rename; failing closed");
    }
    if (quarantined !== before) {
      // The path changed between verification and rename: never proceed and
      // leave the quarantine in place as evidence rather than deleting it.
      throw new LockHeldError("lock replaced during recovery; failing closed");
    }
    try { fs.rmSync(quarantine, { force: true }); } catch { /* quarantine left behind is harmless */ }
    // The lock is gone. Callers must still open() explicitly: recovery
    // itself never opens the journal.
  }

  /** Parse a lock file and decide death. Returns the dead holder token,
   *  or null when the owner is live/unverifiable (fail closed). */
  #parseDead(contents: string): string | null {
    try {
      const holder = JSON.parse(contents) as { pid?: number; bootId?: string };
      if (!Number.isInteger(holder.pid)) return null;
      try {
        process.kill(holder.pid as number, 0);
        return null; // alive: never steal
      } catch (e: any) {
        if (e && (e.code === "ESRCH" || e.code === "ESrch")) return contents; // verifiably dead
        return null; // EPERM etc: liveness unverifiable -> fail closed
      }
    } catch { return null; } // unreadable lock: fail closed rather than steal
  }

  /** Read-only secondary access (B-N04: the second process runs
   *  inspection-only). Never takes the lock; NEVER mutates the file (no
   *  truncation — a torn tail is simply not folded). */
  static inspect(stateDir: string): FoldResult {
    const journalPath = path.join(stateDir, "missions", "journal.jsonl");
    if (!fs.existsSync(journalPath)) return { missions: new Map(), tornTailTruncated: false, inconsistent: [] };
    const raw = fs.readFileSync(journalPath, "utf8");
    const valid: JournalLine[] = [];
    let corrupt = false;
    for (const rawLine of raw.split("\n")) {
      const l = rawLine.trimEnd();
      if (!l) continue;
      try { valid.push(validateLine(l)); } catch { corrupt = true; break; }
    }
    const folded = foldLines(valid);
    if (corrupt) {
      // Fail closed on inspection: everything from the first invalid record
      // on is unknown; report it rather than trusting a partial fold.
      return { missions: folded.missions, tornTailTruncated: false, inconsistent: ["<inspection-stopped-at-corrupt-record>"] };
    }
    return { missions: folded.missions, tornTailTruncated: false, inconsistent: folded.inconsistent };
  }

  #readAndTruncateTornTail(): { lines: JournalLine[]; tornTail: boolean } {
    if (!fs.existsSync(this.#journalPath)) return { lines: [], tornTail: false };
    const raw = fs.readFileSync(this.#journalPath, "utf8");
    const rawLines = raw.split("\n");
    // REV-B-001-02 F01: a torn tail exists ONLY when the file does not end
    // with "\n" (each durable append writes JSON + "\n" under one fsync'd
    // write — a crash can leave a trailing partial line, never a dangling
    // newline). A complete-but-INVALID record is never a torn tail: the
    // durable prefix is preserved as-is and open() fails closed.
    const endsWithNewline = raw.endsWith("\n");
    const candidates = endsWithNewline
      ? rawLines.slice(0, -1)
      : rawLines.slice(0, -1).concat(rawLines[rawLines.length - 1]);
    const nonEmpty = candidates.filter((l) => l.trim().length > 0);
    const lines: JournalLine[] = [];
    let tornTail = false;
    // byte offset of the last valid+complete prefix (in characters == bytes
    // for the UTF-8 JSON we write; ASCII-only serialization guarantees it).
    let validByteLen = 0;
    let sawIncompleteTorn = false;
    for (let i = 0; i < nonEmpty.length; i++) {
      const isLast = i === nonEmpty.length - 1;
      const rawLine = nonEmpty[i];
      try {
        lines.push(validateLine(rawLine));
        validByteLen += Buffer.byteLength(rawLine, "utf8") + 1; // + "\n"
      } catch (err) {
        const incomplete = !endsWithNewline || !rawLine.includes("\n");
        if (isLast && !endsWithNewline) {
          // Candidate torn tail: partial write from a crash mid-append.
          // Verify it really is structurally incomplete (JSON.parse dies on
          // an unterminated token / trailing fragment), not merely an
          // invalid-but-complete record.
          let looksTorn = false;
          try { JSON.parse(rawLine); } catch { looksTorn = true; }
          if (looksTorn) {
            tornTail = true;
            sawIncompleteTorn = true;
            break;
          }
        }
        // Complete-but-invalid record (or mid-file corruption / unsupported
        // version): FAIL CLOSED for the whole journal (RC-4). The file is
        // NOT mutated: the durable prefix — including this record — is
        // preserved byte-for-byte.
        throw new JournalCorruptionError(`corrupt record at line ${i + 1}: ${String(err)}`);
      }
    }
    if (tornTail) {
      // Truncate IN PLACE at the valid prefix offset — never rewrite via
      // openSync(path, "w") (that would destroy the durable prefix if the
      // rewrite itself crashed). ftruncate on the owned fd, fsync'd, and
      // any repair failure PROPAGATES: open() refuses the writer.
      try {
        this.#opts.failPoint?.("repair:truncate");
        const fd = fs.openSync(this.#journalPath, fs.constants.O_RDWR);
        try {
          fs.ftruncateSync(fd, validByteLen);
          fs.fsyncSync(fd);
        } finally { fs.closeSync(fd); }
      } catch (err: any) {
        throw new JournalCorruptionError(`torn-tail repair failed; writer refused: ${String(err)}`);
      }
    }
    return { lines, tornTail: sawIncompleteTorn };
  }

  #append(kind: JournalKind, missionId: string, payload: Record<string, any>): void {
    // F06: fail-closed persistence discipline.
    // 1) A poisoned instance (previous persistence failure left durability
    //    uncertain) refuses EVERY further write until reopened.
    if (this.#poisoned) {
      throw new JournalWriteError(`writer poisoned after uncertain persistence failure; refusing ${kind} for ${missionId} — reopen required`);
    }
    try {
      this.#opts.failPoint?.("append:before:" + kind);
      if (this.#fd === null || !this.#opened) throw new JournalWriteError("journal not open");
    } catch (err) {
      this.#poison();
      if (err instanceof JournalWriteError) throw err;
      throw new JournalWriteError(`persistence check failed before ${kind} for ${missionId}: ${String(err)}`);
    }
    const line: JournalLine = {
      v: JOURNAL_VERSION,
      seq: ++this.#seq,
      ts: this.#opts.now ? this.#opts.now() : Date.now(),
      kind, missionId, payload,
    };
    // F06: validate the SERIALIZED record (schema) BEFORE any durable write,
    // so an invalid record can never reach the disk nor desync seq state in
    // the fold. The same record is re-validated on every recovery fold, so
    // writer and recovery apply identical semantics.
    try {
      validateLine(JSON.stringify(line));
    } catch (err) {
      throw new JournalWriteError(`pre-append validation failed for ${kind} on ${missionId}: ${String(err)}`);
    }
    // Serialized append + durable fsync BEFORE the operation it describes.
    // Any failure at this boundary surfaces as JournalWriteError (B-N04
    // fail-closed): the caller aborts the operation it describes, and the
    // writer is POISONED — after an uncertain fsync the on-disk state is
    // unknown, so no subsequent write may proceed on this instance.
    // REV-B-001-03 F06: two seams demonstrate the full failure envelope:
    // "append:fsync:<kind>" fails BEFORE any byte is written (guard case);
    // "append:postwrite:<kind>" fails AFTER writeSync but BEFORE fsync —
    // some bytes may already be on the device with durability UNCERTAIN,
    // which is precisely the poisoned-writer case.
    try {
      this.#opts.failPoint?.("append:fsync:" + kind);
      const raw = JSON.stringify(line) + "\n";
      fs.writeSync(this.#fd as number, raw);
      this.#opts.failPoint?.("append:postwrite:" + kind);
      fs.fsyncSync(this.#fd as number);
    } catch (err) {
      this.#poison();
      if (err instanceof JournalWriteError) throw err;
      throw new JournalWriteError(`durable append failed for ${kind}: ${String(err)}`);
    }
    // Mirror into the in-memory state (single serialized writer -> the
    // append order IS the fold order).
    let m = this.#missions.get(missionId);
    if (!m) { m = emptyMission(missionId); this.#missions.set(missionId, m); }
    try {
      applyLine(m, line);
    } catch (err) {
      // An append that violates the state machine means the in-memory
      // state can no longer mirror the durable log: poison too.
      this.#poison();
      m.status = "JOURNAL_INCONSISTENT";
      if (err instanceof CheckpointTooNewError) m.terminalReason = "checkpoint_invalid";
      throw err;
    }
  }

  #poison(): void { this.#poisoned = true; }

  #require(statuses: MissionStatus[], missionId: string, op: string): MissionState {
    const m = this.#missions.get(missionId);
    if (!m) throw new IllegalTransitionError(`${op}: unknown mission ${missionId}`);
    if (!statuses.includes(m.status)) throw new IllegalTransitionError(`${op}: illegal transition from ${m.status}`);
    return m;
  }

  openMission(input: { missionId: string; sessionId: string; principalId: string; runId: string; deadlineAt: number; contextHash: string; durabilityPolicy?: DurabilityPolicy }): MissionState {
    if (this.#missions.has(input.missionId)) throw new IllegalTransitionError("openMission: mission already exists in journal");
    // B-003 (spec §3.2-A): the additive per-mission opt-in — when present it
    // MUST be exactly "b003-v1" (fail closed, pre-append).
    if (input.durabilityPolicy !== undefined && input.durabilityPolicy !== "b003-v1") {
      throw new JournalValidationError("openMission: durabilityPolicy must be 'b003-v1' when present");
    }
    const m = emptyMission(input.missionId);
    this.#missions.set(input.missionId, m);
    this.#append("opened", input.missionId, {
      sessionId: input.sessionId, principalId: input.principalId, runId: input.runId,
      deadlineAt: input.deadlineAt, contextHash: input.contextHash,
      ...(input.durabilityPolicy !== undefined ? { durabilityPolicy: input.durabilityPolicy } : {}),
    });
    return m;
  }

  /** Write-ahead intent. B-N05: the consumed-budget delta is persisted WITH
   *  the intent, BEFORE execution. B-N04: a write failure propagates — the
   *  caller MUST abort the dispatch (fail-closed): no dispatch without a
   *  durable intent. REV-B-001-03 F06: the SEMANTIC transition validation
   *  (status, duplicate key, deadline) runs BEFORE the durable append — a
   *  rejected intent consumes no seq, produces no durable line, and leaves
   *  the writer un-poisoned (deterministic rejection, not a persistence
   *  failure). Schema validation alone is NOT transition validation. */
  dispatchIntent(input: { missionId: string; dispatchKey: string; turn: number; toolName: string; argsHash: string; effectClass: EffectClass; verificationLevel: string; consumedDelta?: { steps?: number; toolCalls?: number }; verifyRef?: VerificationRef }): void {
    const m = this.#require(["OPEN", "RUNNING"], input.missionId, "dispatchIntent");
    // Semantic transition checks BEFORE any durable write:
    if (m.dispatches.has(input.dispatchKey)) {
      throw new IllegalTransitionError(`duplicate dispatchKey ${input.dispatchKey} (refused pre-append, journal unchanged)`);
    }
    const now = this.#opts.now ? this.#opts.now() : Date.now();
    if (m.deadlineAt !== undefined && now > m.deadlineAt) {
      throw new IllegalTransitionError(`dispatch refused: deadline elapsed at ${String(m.deadlineAt)} (RC-3)`);
    }
    if (input.consumedDelta !== undefined) {
      need(isObj(input.consumedDelta), "dispatchIntent consumedDelta must be an object");
      if (input.consumedDelta.steps !== undefined) need(Number.isSafeInteger(input.consumedDelta.steps) && input.consumedDelta.steps >= 0, "consumedDelta.steps must be a non-negative safe integer");
      if (input.consumedDelta.toolCalls !== undefined) need(Number.isSafeInteger(input.consumedDelta.toolCalls) && input.consumedDelta.toolCalls >= 0, "consumedDelta.toolCalls must be a non-negative safe integer");
    }
    // B-003 (spec §1.1/§5.1): the additive, host-sourced verification
    // inputs. Validated STRUCTURALLY here (capability non-empty; every other
    // field a string when present); the canonical digest is computed via
    // verifyRefDigest from the frozen contracts and persisted on the line.
    // Absent verifyRef => the payload is byte-identical to B-002.
    if (input.verifyRef !== undefined) {
      need(isObj(input.verifyRef), "dispatchIntent.verifyRef must be an object");
      need(typeof input.verifyRef.capability === "string" && input.verifyRef.capability.length > 0, "verifyRef.capability must be a non-empty string");
      for (const k of ["target", "device", "expectedDigest", "operationRef", "executionId", "ledgerRef", "deviceId", "operationId"] as const) {
        const v = input.verifyRef[k];
        if (v !== undefined) need(typeof v === "string", "verifyRef." + k + " must be a string when present");
      }
    }
    if (this.#opts.authorityFor && !this.#opts.authorityFor(input.missionId)) {
      // B002-R05: the authority_lost path is NOT an ordinary terminal path —
      // closing over an uncertain effect would conceal it permanently. The
      // shared invariant refuses the close (IllegalTransitionError, no line);
      // otherwise the durable authority_lost close is recorded as before.
      try {
        assertCloseDispatches(m, "authority_lost close");
      } catch (invariantErr) {
        throw new AuthorityDeniedError("authority re-acquisition failed at dispatch; terminal close refused over an uncertain effect (B002-R05) — mission stays UNRESOLVED for operator reconciliation");
      }
      this.#append("closed", input.missionId, { terminalReason: "authority_lost" });
      throw new AuthorityDeniedError("authority re-acquisition failed at dispatch");
    }
    // B-003 (spec §1.1): the host-supplied verifyRef IS persisted verbatim
    // (PERSISTENT verification input — post-crash re-verification needs the
    // FULL ref, not just the digest) IN ADDITION to its canonical digest
    // (verifyRefDigest from the frozen contracts). Without verifyRef the
    // payload is byte-identical to B-002.
    const intentPayload: Record<string, any> = { ...input };
    if (input.verifyRef !== undefined) {
      intentPayload.verifyRefDigest = verifyRefDigest(input.verifyRef);
    }
    this.#append("dispatch_intent", input.missionId, intentPayload);
  }

  /** REV-B-001-03 F03 / B-002 contract F03: PRE-commitment of budget BEFORE
   *  the activity that consumes it. An additive durable record; the fold and
   *  the writer enforce the SAME monotonicity rules. A restart can then never
   *  return budget: the committed state is durable before consumption. */
  /** REV-B-001-03 F03 / B-002 contract F03: PRE-commitment of budget BEFORE
   *  the activity that consumes it. An additive durable record; the fold and
   *  the writer enforce the SAME monotonicity rules. A restart can then never
   *  return budget: the committed state is durable before consumption.
   *  B002-R03: `activity` labels the cognitive activity that pre-committed. */
  commitBudget(input: { missionId: string; budgets: MissionBudgets; dispatchKey?: string; activity?: string }): void {
    const m = this.#require(["OPEN", "RUNNING"], input.missionId, "commitBudget");
    need(isObj(input.budgets), "commitBudget budgets must be an object");
    need(Number.isSafeInteger(input.budgets.stepsConsumed) && input.budgets.stepsConsumed >= 0, "budgets.stepsConsumed must be a non-negative safe integer");
    need(Number.isSafeInteger(input.budgets.toolCallsConsumed) && input.budgets.toolCallsConsumed >= 0, "budgets.toolCallsConsumed must be a non-negative safe integer");
    need(Number.isFinite(input.budgets.elapsedBudgetMs) && input.budgets.elapsedBudgetMs >= 0, "budgets.elapsedBudgetMs must be non-negative");
    need(Number.isSafeInteger(input.budgets.stagnationEpisodes) && input.budgets.stagnationEpisodes >= 0, "budgets.stagnationEpisodes must be a non-negative safe integer");
    if (input.activity !== undefined) {
      need(typeof input.activity === "string" && (input.activity as string).length > 0, "commitBudget.activity must be a non-empty string when present");
    }
    // Semantic monotonicity validation BEFORE the durable append (identical
    // rule to the recovery fold — requireMonotonicBudgets).
    requireMonotonicBudgets({ ...m, committedBudgets: { ...m.committedBudgets } } as MissionState, input.budgets, "commitBudget");
    this.#append("budget_committed", input.missionId, { budgets: input.budgets, ...(input.dispatchKey !== undefined ? { dispatchKey: input.dispatchKey } : {}), ...(input.activity !== undefined ? { activity: input.activity } : {}) });
  }

  /** Transport settlement only (Tranche A contract preserved). Does NOT
   *  establish effect state (B-N02). B002-W04 (REV-B-002-03): the transport
   *  cause is persisted as a STRUCTURED, SANITIZED payload field INDEPENDENT
   *  of the verificationLevel string — the V1/V2/V3 verification semantics
   *  stay intact and the structured diagnostic survives reconciliation. The
   *  caller is responsible for sanitizing `cause` (control chars stripped,
   *  length capped); the writer stores it verbatim when present. */
  dispatchSettled(input: { missionId: string; dispatchKey: string; transportOutcome: TransportOutcome; verificationLevel: string; cause?: string; effectMayBeApplied?: boolean }): void {
    this.#require(["RUNNING"], input.missionId, "dispatchSettled");
    if (input.cause !== undefined) need(typeof input.cause === "string" && input.cause.length <= 512, "dispatchSettled.cause must be a string of at most 512 chars");
    if (input.effectMayBeApplied !== undefined) need(typeof input.effectMayBeApplied === "boolean", "dispatchSettled.effectMayBeApplied must be a boolean");
    this.#append("dispatch_settled", input.missionId, {
      dispatchKey: input.dispatchKey, transportOutcome: input.transportOutcome, verificationLevel: input.verificationLevel,
      ...(input.cause !== undefined ? { cause: input.cause } : {}),
      ...(input.effectMayBeApplied !== undefined ? { effectMayBeApplied: input.effectMayBeApplied } : {}),
    });
  }

  /** Effect settlement: written ONLY when the effect state is established
   *  (idempotent+ok, or explicit verification — verifiedBy names it).
   *  error/timeout transport outcomes never imply not_applied (B-N02). */
  effectSettled(input: { missionId: string; dispatchKey: string; effectState: EffectState; verifiedBy: string }): void {
    this.#require(["RUNNING"], input.missionId, "effectSettled");
    const m = this.#missions.get(input.missionId)!;
    const d = m.dispatches.get(input.dispatchKey);
    if (!d) throw new IllegalTransitionError("effectSettled without intent");
    if (!d.transportSettled) throw new IllegalTransitionError("effectSettled before transport settlement (B-N02 ordering)");
    this.#append("effect_settled", input.missionId, {
      dispatchKey: input.dispatchKey, effectState: input.effectState, verifiedBy: input.verifiedBy,
    });
  }

  /** B-003 (spec §3.2-C/§4): operator reconciliation act — writes the
   *  additive "reconciled" line kind. Fail-closed: ALL validation runs
   *  BEFORE the durable append (a refusal consumes no seq and leaves the
   *  journal unchanged). Authentication of the operator is the HOST
   *  authority surface's responsibility (spec §2.1); the journal persists
   *  and validates the operator binding (operatorId) — it never performs
   *  IAM itself. Variants:
   *  - attest_effect: the dispatch MUST exist and be UNSETTLED (no
   *    effectSettled, no prior conclusive attestation — duplication is
   *    refused); the evidence group is validated via the contracts'
   *    validateEvidence against the dispatch's intentTs and the commit
   *    time (now), and MUST bind to this mission + dispatch.
   *  - release_quarantine: the mission MUST be QUARANTINED and ALL
   *    dispatches resolved by the unified predicate (spec §3.2-B). */
  reconcileAttest(input: { missionId: string; action: "attest_effect"; dispatchKey: string; outcome: "applied" | "not_applied"; operatorId: string; evidence: VerificationEvidence } | { missionId: string; action: "release_quarantine"; operatorId: string }): void {
    if (input.action === "attest_effect") {
      const m = this.#require(["OPEN", "RUNNING", "UNRESOLVED", "QUARANTINED"], input.missionId, "reconcileAttest");
      // W04.4 (REV-B-003-04): the B-003 lifecycle is OPT-IN per mission —
      // attesting on a mission WITHOUT durabilityPolicy "b003-v1" is
      // refused (B-002 default unchanged; policy_downgrade FORBIDDEN).
      if (m.durabilityPolicy !== "b003-v1") {
        throw new IllegalTransitionError("reconcileAttest refused: the B-003 reconciled lifecycle requires durabilityPolicy 'b003-v1' on the mission (opt-in per mission; B-002 default unchanged)");
      }
      if (typeof input.operatorId !== "string" || input.operatorId.length === 0) {
        throw new JournalValidationError("reconcileAttest.operatorId must be a non-empty string");
      }
      if (input.outcome !== "applied" && input.outcome !== "not_applied") {
        throw new JournalValidationError("reconcileAttest.outcome must be applied|not_applied");
      }
      // W03/W04 (REV-B-003-04): ONE shared rule (assertAttestEffectBinding)
      // — the SAME code the recovery fold runs (writer == fold). It runs
      // BEFORE the durable append: a refusal consumes no seq, produces no
      // durable line and leaves the writer un-poisoned.
      const commitTime = this.#opts.now ? this.#opts.now() : Date.now();
      assertAttestEffectBinding(m, input.dispatchKey, m.dispatches.get(input.dispatchKey), input.evidence, input.outcome, commitTime, "reconcileAttest");
      this.#append("reconciled", input.missionId, {
        action: "attest_effect", dispatchKey: input.dispatchKey, outcome: input.outcome,
        operatorId: input.operatorId, evidence: input.evidence,
      });
      return;
    }
    // release_quarantine variant (spec §3.2-C/§3.4.1).
    const m = this.#require(["OPEN", "RUNNING", "UNRESOLVED", "QUARANTINED"], input.missionId, "reconcileAttest");
    // W04.4 (REV-B-003-04): the B-003 lifecycle is opt-in per mission —
    // release_quarantine on a mission WITHOUT durabilityPolicy "b003-v1"
    // is refused (B-002 default unchanged).
    if (m.durabilityPolicy !== "b003-v1") {
      throw new IllegalTransitionError("reconcileAttest release_quarantine refused: the B-003 reconciled lifecycle requires durabilityPolicy 'b003-v1' on the mission (opt-in per mission; B-002 default unchanged)");
    }
    if (typeof input.operatorId !== "string" || input.operatorId.length === 0) {
      throw new JournalValidationError("reconcileAttest.operatorId must be a non-empty string");
    }
    if (m.status !== "QUARANTINED") {
      throw new IllegalTransitionError("reconcileAttest release_quarantine refused: mission is " + m.status + ", not QUARANTINED");
    }
    const unres = [...m.dispatches.values()].filter((x) => !isDispatchResolvedB003(x));
    if (unres.length > 0) {
      throw new IllegalTransitionError("reconcileAttest release_quarantine refused: unresolved dispatch " + unres[0].dispatchKey + " — ALL effects must be resolved first (spec §3.2-B)");
    }
    this.#append("reconciled", input.missionId, { action: "release_quarantine", operatorId: input.operatorId });
  }

  /** Versioned checkpoint (B-N01 recoverable continuation). F03: budget
   *  counters must be non-negative AND monotonically non-decreasing versus
   *  the last durable checkpoint — a checkpoint can never grant budget back.
   *  Semantic validation runs BEFORE the durable append.
   *  B002-R05: remainingWork.openDirectives is an integer >= 0 or ABSENT —
   *  absent runtime data must never be persisted as an assumed 0. */
  checkpoint(input: { missionId: string; version?: number; goalRef: { sessionId: string; turnCount: number }; progress: { turnsCompleted: number; lastObservedAt: number }; budgets: MissionBudgets; remainingWork: { pendingIntents: string[]; openDirectives?: number }; deadlineAt: number; goalRevision?: string; turnRef?: { turnId: string; contentHash: string }; observations?: CheckpointReference[] }): void {
    this.#require(["OPEN", "RUNNING"], input.missionId, "checkpoint");
    const version = input.version ?? 1;
    if (version > CHECKPOINT_MAX_VERSION) throw new CheckpointTooNewError(`checkpoint version ${version} > supported ${CHECKPOINT_MAX_VERSION}`);
    need(isObj(input.budgets), "checkpoint budgets must be an object");
    need(Number.isSafeInteger(input.budgets.stepsConsumed) && input.budgets.stepsConsumed >= 0, "checkpoint budgets.stepsConsumed must be a non-negative safe integer");
    need(Number.isSafeInteger(input.budgets.toolCallsConsumed) && input.budgets.toolCallsConsumed >= 0, "checkpoint budgets.toolCallsConsumed must be a non-negative safe integer");
    need(Number.isFinite(input.budgets.elapsedBudgetMs) && input.budgets.elapsedBudgetMs >= 0, "checkpoint budgets.elapsedBudgetMs must be non-negative");
    need(Number.isSafeInteger(input.budgets.stagnationEpisodes) && input.budgets.stagnationEpisodes >= 0, "checkpoint budgets.stagnationEpisodes must be a non-negative safe integer");
    // B002-R06: turn counters are non-negative integers (real loop state).
    need(Number.isInteger(input.goalRef.turnCount) && input.goalRef.turnCount >= 0, "checkpoint.goalRef.turnCount must be a non-negative integer");
    need(Number.isInteger(input.progress.turnsCompleted) && input.progress.turnsCompleted >= 0, "checkpoint.progress.turnsCompleted must be a non-negative integer");
    need(Array.isArray(input.remainingWork.pendingIntents), "checkpoint.remainingWork.pendingIntents must be an array");
    if (input.remainingWork.openDirectives !== undefined) {
      need(Number.isInteger(input.remainingWork.openDirectives) && (input.remainingWork.openDirectives as number) >= 0, "checkpoint.remainingWork.openDirectives must be a non-negative integer when present");
    }
    const m = this.#missions.get(input.missionId)!;
    // REV-B-001-03 F03: the writer validates against the SAME committed state
    // the recovery fold validates against (one rule, writer == recovery).
    requireMonotonicBudgets(m, input.budgets, "checkpoint");
    // B002-F04-R (REV-B-002-07): reference integrity BEFORE the durable
    // append — the SAME observation ref may never be re-asserted with a
    // different content/hash. The writer mirror and the recovery fold share
    // this ONE rule (applyLine enforces it on every application path).
    const prevObsW = m.lastCheckpoint?.observations;
    if (prevObsW && prevObsW.length > 0 && input.observations) {
      for (const o of input.observations) {
        const existing = prevObsW.find((x) => x.ref === o.ref);
        if (existing && (existing.contentHash !== o.contentHash || existing.content !== o.content)) {
          throw new IllegalTransitionError("checkpoint observation ref " + o.ref + " re-appears with DIFFERENT content/hash — reference integrity violation (fail closed)");
        }
      }
    }
    this.#append("checkpoint", input.missionId, {
      version, goalRef: input.goalRef, progress: input.progress, budgets: input.budgets,
      remainingWork: input.remainingWork, deadlineAt: input.deadlineAt,
      ...(input.goalRevision !== undefined ? { goalRevision: input.goalRevision } : {}),
      ...(input.turnRef !== undefined ? { turnRef: input.turnRef } : {}),
      ...(input.observations !== undefined ? { observations: input.observations } : {}),
    });
  }

  quarantine(input: { missionId: string; reason: "effect_unknown" | "journal_inconsistent" | "checkpoint_invalid"; dispatchKey?: string }): void {
    this.#require(["OPEN", "RUNNING", "UNRESOLVED", "QUARANTINED"], input.missionId, "quarantine");
    this.#append("quarantined", input.missionId, { reason: input.reason, dispatchKey: input.dispatchKey });
  }

  /** Explicit operator resume (B-N06 / REV-B-001-02 F08 / REV-B-001-03 F08).
   *  There is NO automatic resume path and NO implicit authority: boot/inspect
   *  never call this, and a resume WITHOUT a configured, explicitly
   *  authenticated authority provider is DENIED (fail closed). The provider
   *  is also handed the OPERATOR identity from the governed resume entry
   *  point (adapter/CLI), so the durable `resumed` record carries WHO
   *  resumed — the journal persists and validates that binding; it does not
   *  perform authentication itself (no IAM inside the journal). Deadline
   *  re-compared ONCE (RC-3); elapsed deadline closes `deadline_elapsed`.
   *  W04-R-A (REV-B-003-05): the ADDITIVE optional `expectedEpoch` carries
   *  the value acquired AT SNAPSHOT TIME BEFORE the operation (spec §7.3
   *  epoch CAS) to the writer, validated BEFORE the durable write. */
  resume(input: { missionId: string; operatorId?: string; expectedEpoch?: number }): number {
    // RUNNING is resumable when every effect is settled (crash AFTER
    // settlement, B-001/DUR); UNRESOLVED is refused by the RC-2 check below.
    const m = this.#require(["OPEN", "RUNNING", "UNRESOLVED", "QUARANTINED"], input.missionId, "resume");
    if (m.status === "QUARANTINED") throw new IllegalTransitionError("resume of quarantined mission requires explicit operator reconciliation first");
    // W04-R-A (REV-B-003-05): the EXPECTED EPOCH acquired BEFORE the
    // operation (spec §7.3 CAS — the pre-acquired expected value, NOT a
    // value computed at write time) reaches the writer and is validated
    // BEFORE ANY durable write. A STALE expectedEpoch is refused with a
    // structured error: no seq consumed, no line written (neither the
    // `resumed` record nor the `deadline_elapsed`/`authority_lost`
    // side-effect closes below), writer un-poisoned. The kernel passes the
    // value from the journal read it holds BEFORE the operation. b003-v1
    // only — the B-002 path keeps its EXACT behaviour (the field is
    // ignored there; bit-identical).
    if (m.durabilityPolicy === "b003-v1" && input.expectedEpoch !== undefined) {
      if (!Number.isSafeInteger(input.expectedEpoch)) {
        throw new JournalValidationError("resume: expectedEpoch must be a safe integer when present");
      }
      if (input.expectedEpoch !== m.resumeEpoch) {
        throw new IllegalTransitionError("resume refused: stale expectedEpoch " + input.expectedEpoch + " (journal resumeEpoch is " + m.resumeEpoch + ") — the expected value must be acquired at snapshot time (spec §7.3); re-read the journal state and retry (ZERO writes)");
      }
    }
    // RC-2: an intent without effect settlement (UNRESOLVED) can NEVER be
    // resumed — the effect state is unknown; only operator reconciliation
    // (close / hand re-run) may resolve it. Automatic re-execution forbidden.
    // B-003 (spec §3.2-B): for b003-v1 missions the check uses the UNIFIED
    // predicate (effectSettled || conclusiveAttestation) — a transport-
    // acknowledged-but-unverified dispatch STILL blocks resume. Without
    // durabilityPolicy: the exact B-002 check (bit-identical).
    const unresolved = m.durabilityPolicy === "b003-v1"
      ? [...m.dispatches.values()].some((d) => !isDispatchResolvedB003(d))
      : [...m.dispatches.values()].some((d) => !d.effectSettled);
    if (unresolved) throw new IllegalTransitionError("resume refused: unresolved effect (RC-2 reconciliation required)");
    const now = this.#opts.now ? this.#opts.now() : Date.now();
    if (m.deadlineAt !== undefined && now > m.deadlineAt) {
      // B002-R05: the deadline_elapsed close is refused over an uncertain
      // effect too — the close invariant is not path-dependent.
      assertCloseDispatches(m, "deadline_elapsed close");
      this.#append("closed", input.missionId, { terminalReason: "deadline_elapsed" });
      throw new IllegalTransitionError("deadline elapsed: mission closed with deadline_elapsed, resume refused");
    }
    // F08: NO implicit authority — resume requires an EXPLICIT authenticated
    // authority provider (Tranche-A governance seam). A resume with no
    // provider configured is DENIED and does NOT close the mission (the
    // operator may reconfigure authority and retry). When an operatorId is
    // supplied by the governed entry point, it is passed to the provider so
    // authority can be evaluated against a BOUND operator identity, and it is
    // persisted in the durable `resumed` record.
    if (!this.#opts.authorityFor) {
      throw new AuthorityDeniedError("resume denied: no explicit authority provider configured (B-N06: no implicit authority)");
    }
    if (!this.#opts.authorityFor(input.missionId, input.operatorId)) {
      this.#append("closed", input.missionId, { terminalReason: "authority_lost" });
      throw new AuthorityDeniedError("resume denied: authority re-acquisition failed");
    }
    const epoch = m.resumeEpoch + 1;
    // W04.2 (REV-B-003-04): the expected epoch is validated BEFORE the
    // append (writer pre-check) with THE SAME shared rule the fold
    // enforces (foldResumedEpochOk: epoch+1 AND all effects resolved).
    // A refusal here is deterministic: no seq consumed, no durable line,
    // writer un-poisoned. B-002 (no durabilityPolicy): unchanged.
    if (m.durabilityPolicy === "b003-v1") {
      const allEffectsResolved = [...m.dispatches.values()].every((x) => isDispatchResolvedB003(x));
      if (!foldResumedEpochOk(m.resumeEpoch, epoch, allEffectsResolved)) {
        throw new IllegalTransitionError("resume refused: b003-v1 epoch precondition violated (expected epoch " + epoch + " with ALL effects resolved)");
      }
    }
    this.#append("resumed", input.missionId, {
      resumeEpoch: epoch, byOperator: true,
      ...(input.operatorId !== undefined ? { operatorId: input.operatorId } : {}),
    });
    return epoch;
  }

  /** Mission-level terminal close (explicit operator close with terminal
   *  reason). Distinct from the writer's argumentless close() (fd/lock
   *  release) — B-001 fix: the two used to collide under the same name.
   *  B002-R05: the close is REFUSED (pre-append, journal unchanged) when any
   *  dispatch holds a genuinely uncertain effect — only quarantine +
   *  operator reconciliation may end such a mission, never an ordinary
   *  CLOSED record. B-003 (spec §3.4.6): a b003-v1 mission additionally
   *  refuses close while ANY non-idempotent dispatch is unresolved by the
   *  unified predicate (stricter opt-in rule). */
  closeMission(input: { missionId: string; terminalReason: string }): void {
    const m = this.#require(["OPEN", "RUNNING", "UNRESOLVED"], input.missionId, "closeMission");
    assertCloseDispatches(m, "closeMission");
    this.#append("closed", input.missionId, { terminalReason: input.terminalReason });
  }

  state(missionId: string): MissionState | undefined { return this.#missions.get(missionId); }
}

export function missionJournalDir(stateDir: string): string {
  return path.join(stateDir, "missions");
}