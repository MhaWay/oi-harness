// ============================================================================
// P19-B — CROSS-DEVICE WORK CONTINUITY (ADDITIVE, GATED EXPERIMENTAL LAYER).
// External direction: verdict REV-G-001-78 §5 ("GO IMPLEMENTATION OFFLINE").
//
// WHAT THIS MODULE IS (and is NOT):
//   A thin CONTINUITY ORCHESTRATOR that composes the EXISTING primitives —
//   it is NOT a second cognitive runtime, NOT a second identity model, NOT
//   a second message broker, NOT a second PairingStore, NOT an accounting
//   system. Everything durable rides:
//     - the B-003 contracts (packages/core/src/b003-contracts.ts — the
//       continuation vocabulary: OperatorAction, resumeEpoch,
//       ContinuationGate / ContinuationGateInput / ContinuationDecision,
//       defaultContinuationGateCheck, RecoveryContext / ContinuationSeed
//       lineage, the W04 `resumed` epoch invariant);
//     - MissionJournal (packages/core/src/mission-journal.ts — the durable
//       mission state: writer == fold, monotonic budgets, absolute deadline,
//       explicit operator resume with expectedEpoch CAS);
//     - OrdisDelegation (packages/gateway/src/ordis-delegation.ts — FROZEN,
//       REUSED via its public seam: durable IDEMPOTENT admission records,
//       the EXCLUSIVE governed launch hook, computeLaunchAuthority
//       (A_launch = A_admission INTERSECT A_current, SHRINK ONLY),
//       validateLaunchPrerequisites, the frozen re-admission rule
//       validateReAdmission);
//     - the OPTIONAL governed device surface
//       (packages/gateway/src/ordis-device-surface.ts — FROZEN, REUSED:
//       use-time admission refuses a REVOKED device INCLUDING from
//       already-open connections).
//
// THE GATE (seam discipline):
//   `enabled` is resolved ONCE into the private field #gate (only the exact
//   value true enables) and read at exactly ONE place (#refuseIfDisabled,
//   the first statement of every public operation). ABSENT/false => every
//   operation refuses with p19b_gate_off and NOTHING is constructed, opened
//   or written (the production baseline is byte-identical). The module is
//   constructed by the lead ONLY behind the gate; this file is never
//   imported by the gateway production path without the gate.
//
// STATUS IS NOT A MISSION (the critical direction):
//   consultStatus() is a PURE DURABLE READ (MissionJournal.inspect — the
//   B-N04 read-only secondary access, NEVER the writer lock) + a scope
//   check. It NEVER calls delegate(), NEVER reaches the governed launch
//   seam, NEVER writes a journal line, and the layer carries NO cognitive
//   provider AT ALL — status is consultable WITHOUT any model. A simple
//   status-update request therefore CANNOT create a mission or an effect.
//
// CONTINUATION (the explicit act):
//   requestContinuation() is the ONLY path that continues a mission. It
//   runs the FULL conservative chain (fail closed at every step):
//     1. a FRESH durable fold (live read, never cached);
//     2. the conserved admission (OrdisDelegation.admissionForMission);
//     3. the frozen re-admission rule validateReAdmission — the mission
//        identity is PRESERVED, the ORIGINAL authority ceiling must be
//        contained in the CURRENT authority (an origin-side revocation
//        REFUSES), the ABSOLUTE deadline is NEVER renewed, the reserved
//        budget is NEVER extended;
//     4. A_launch = computeLaunchAuthority(A_admission, A_current) for the
//        REQUESTING context — SHRINK ONLY; an EMPTY intersection refuses;
//        every work item's capability must fall INSIDE A_launch (no
//        implicit privilege expansion);
//     5. the governed device surface admission (when a deviceRegistry is
//        wired): a revoked device is REFUSED even over an open connection;
//     6. the B-003 continuation gate (defaultContinuationGateCheck —
//       CONSERVATIVE semantic-replay prevention: toolName+argsHash EQUALITY
//       with a prior resolved effect is a sufficient refusal criterion;
//       remaining-work references come from the durable checkpoint lineage);
//     7. the durable MissionJournal.resume (the W04 `resumed` epoch
//       invariant: newEpoch == previousEpoch + 1 AND all effects resolved;
//       the operator identity is bound via the journal's authorityFor
//       provider — B-N06: NO implicit authority);
//     8. the work execution through the SAME governed execution path
//       (budget pre-commitment BEFORE the activity — B-N05/F03; durable
//       intent BEFORE execution; the ACTUAL effect recorded in the
//       INDEPENDENT append-only invocation counter with a UNIQUE
//       executionId — the record count is NEVER the proof; transport
//       settlement; effect settlement; the versioned checkpoint with the
//       ORIGINAL deadline and the recovered observations).
//
// RECOVERY AFTER RESTART:
//   stop() releases the writer; a FRESH instance over the SAME dataDir
//   re-derives everything from disk (the journal fold + the delegation
//   store): the mission id, the budgets, the deadline and the resumeEpoch
//   are PRESERVED; status stays consultable (MissionJournal.inspect needs
//   NO writer at all); a continuation after the restart works (a NEW epoch).
//
// Node --experimental-strip-types style: NO enums, NO namespaces, NO
// constructor parameter properties. Additive file: NO frozen file is
// modified; NO new dependency; NO new subsystem.
// ============================================================================

import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MissionJournal,
  canonicalize,
  defaultContinuationGateCheck,
  isDispatchResolvedB003,
  stableHash,
  validateReAdmission,
} from "@o-harness/core";
import type {
  ContinuationGate,
  ContinuationGateInput,
  EffectClass,
  MissionBudgets,
  MissionStatus,
} from "@o-harness/core";
import {
  OrdisDelegation,
  computeLaunchAuthority,
  validateLaunchPrerequisites,
} from "./ordis-delegation.ts";
import type {
  DelegationOwnerRef,
  GovernedLaunchHook,
  GovernedLaunchProof,
  JournalObservation,
  MissionEvidence,
  MissionReference,
} from "./ordis-delegation.ts";
import type { GovernedDeviceRegistry } from "./ordis-device-surface.ts";

// ---------------------------------------------------------------------------
// Public shapes (the continuity vocabulary — ADDITIVE; the B-003 contracts
// are REUSED, never forked).
// ---------------------------------------------------------------------------

/** One unit of governed work. `capability` is the HOST-declared capability
 *  the item exercises (checked against the SHRUNK launch ceiling — a
 *  continuation NEVER expands authority). `effectClass` is exactly the
 *  B-003 vocabulary. */
export interface P19BWorkItem {
  readonly toolName: string;
  readonly args: unknown;
  readonly capability: string;
  readonly effectClass: "idempotent" | "non_idempotent" | "unknown";
  /** The durable remaining-work unit this item claims to realize (W05
   *  lineage; informational here — the gate consumes the checkpoint
   *  lineage). */
  readonly workUnitId?: string;
  readonly resultLabel?: string;
}

export interface P19BStartInput {
  /** HOST-DERIVED principal (the gateway resolves the AuthCtx; a
   *  caller-supplied string NEVER authorizes anything). */
  readonly principalId: string;
  readonly idempotencyKey: string;
  readonly task: string;
  readonly work: readonly P19BWorkItem[];
  readonly sessionId?: string;
  /** ABSOLUTE deadline (ms epoch). Absent => the delegation default. */
  readonly deadlineAt?: number;
}

/** One executed effect as observed through the journal fold (the
 *  dispatch summary; the INDEPENDENT counter is the execution evidence). */
export interface P19BDispatchSummary {
  readonly dispatchKey: string;
  readonly toolName: string;
  readonly argsHash: string;
  readonly effectClass: EffectClass;
  readonly effectState: "applied" | "not_applied" | "unsettled";
  readonly resolved: boolean;
}

export interface P19BCheckpointSummary {
  readonly version: number;
  readonly goalRevision?: string;
  readonly turnsCompleted: number;
  readonly observationCount: number;
  readonly deadlineAt: number;
}

export interface P19BStatusView {
  readonly missionId: string;
  readonly exists: boolean;
  readonly status?: MissionStatus;
  readonly resumeEpoch: number;
  readonly deadlineAt?: number;
  readonly committedBudgets?: MissionBudgets;
  readonly durabilityPolicy?: string;
  readonly dispatches: readonly P19BDispatchSummary[];
  readonly checkpoint?: P19BCheckpointSummary;
  readonly admissionState?: string;
  /** The authoritative mission count (the "status does NOT create a
   *  mission" proof: this number NEVER advances through a status query). */
  readonly missionCount: number;
  readonly observedAt: number;
}

export interface P19BInvocationRecord {
  readonly seq: number;
  readonly executionId: string;
  readonly missionId: string;
  readonly epoch: number;
  readonly dispatchKey: string;
  readonly tool: string;
  readonly label: string;
  readonly principalId: string;
  readonly at: number;
}

export type P19BContinuationResult =
  | { ok: true; missionId: string; resumeEpoch: number; deadlineAt: number; executed: number }
  | { ok: false; code: string; reason: string };

export interface P19BContinuityOptions {
  /** THE GATE — resolved ONCE into a private field; only the exact value
   *  true enables the layer. ABSENT/false => every operation refuses and
   *  NOTHING is constructed or written (byte-identical baseline). */
  readonly enabled: boolean;
  /** The gateway dataDir: the MissionJournal state + the invocation
   *  counter live under it (the delegation admission store lives under
   *  <dataDir>/ordis/ per the FROZEN module). */
  readonly dataDir: string;
  /** The host-derived assistant identity (the FROZEN delegation module
   *  refuses without it — never auto-created from a caller string). */
  readonly assistantId: string;
  /** Test seam: clock (default Date.now). */
  readonly now?: () => number;
  /** The CURRENT authority ceiling per host-derived principal (the AU-5
   *  source — RE-RESOLVED at EVERY call, never cached). null/absent =>
   *  the operation FAILS CLOSED. */
  readonly authorityCeilingFor: (principalId: string) => readonly string[] | null;
  /** The journal's authority provider (B-N06: the durable resume REQUIRES
   *  an explicit authenticated authority check; the operator identity is
   *  handed through). ABSENT => resume refuses (the journal's own
   *  fail-closed default). */
  readonly operatorAuthorityFor?: (missionId: string, operatorId?: string) => boolean;
  /** CF-D02 ownerRef resolution (host-side binding). */
  readonly resolveOwnerRef: (principalId: string) => DelegationOwnerRef | null;
  /** The OPTIONAL governed device surface (FROZEN ordis-device-surface —
   *  REUSED). PRESENT => a continuation bound to a device is admitted at
   *  USE time (a revoked device is refused EVEN over an open connection).
   *  ABSENT => a continuation carrying a deviceId FAILS CLOSED. */
  readonly deviceRegistry?: GovernedDeviceRegistry;
  /** The continuation gate override (default: the FROZEN
   *  defaultContinuationGateCheck — CONSERVATIVE semantic-replay
   *  prevention). */
  readonly continuationGate?: ContinuationGate;
  /** Structured audit sink. */
  readonly audit?: (kind: string, data: Record<string, unknown>) => void;
  /** The INDEPENDENT append-only invocation counter path (default:
   *  <dataDir>/p19b-invocations.jsonl). */
  readonly invocationsLog?: string;
}

export interface P19BContinuity {
  readonly enabled: boolean;
  readonly invocationsLog: string;
  /** Start the mission THROUGH the governed delegation admission
   *  (idempotent admission records; the EXCLUSIVE launch seam is the ONLY
   *  legal execution path). Returns the MissionReference BEFORE execution
   *  completes (the pump runs the seam asynchronously). */
  startMission(input: P19BStartInput): Promise<
    { ok: true; reference: MissionReference } | { ok: false; code: string; reason: string }
  >;
  /** The PURE durable status read (NO provider, NO writer lock, NO
   *  delegate, NO launch — a status query can NEVER create a mission or
   *  an effect). */
  consultStatus(missionId: string, callerPrincipalId: string):
    | { ok: true; value: P19BStatusView }
    | { ok: false; code: string; reason: string };
  /** The EXPLICIT continuation act (the FULL conservative chain — see the
   *  header). A continuation NEVER resets/extends budget or deadline and
   *  NEVER expands authority. */
  requestContinuation(input: {
    missionId: string;
    /** The bound OPERATOR identity (the durable `resumed` record carries
     *  WHO resumed — B-N06). */
    operatorId: string;
    /** The HOST-DERIVED principal of the REQUESTING context (the device
     *  the act originates from — its CURRENT ceiling shrinks the launch
     *  ceiling; it NEVER expands it). */
    requestingPrincipalId: string;
    /** The requesting device (when a deviceRegistry is wired). */
    deviceId?: string;
    readonly work: readonly P19BWorkItem[];
    /** Set ONLY when the operator explicitly authorized a NEW operation
     *  as a distinct authorized act (the B-003 gate consumes it). */
    authorizedNewOperation?: boolean;
  }): P19BContinuationResult;
  /** The INDEPENDENT invocation counter (observational). */
  invocations(): readonly P19BInvocationRecord[];
  /** Release the writer (the restart discipline: a FRESH instance over
   *  the SAME dataDir re-derives everything from disk). */
  stop(): void;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function nonEmpty(v: unknown): v is string {
  return typeof v === "string" && v.length > 0;
}

function shapeError(work: unknown): string | null {
  if (!Array.isArray(work)) return "work must be an array";
  for (const item of work) {
    if (!item || typeof item !== "object") return "a work item must be an object";
    const it = item as Record<string, unknown>;
    if (!nonEmpty(it.toolName)) return "work[].toolName must be a non-empty string";
    if (!nonEmpty(it.capability)) return "work[].capability must be a non-empty string";
    if (it.effectClass !== "idempotent" && it.effectClass !== "non_idempotent" && it.effectClass !== "unknown") {
      return "work[].effectClass must be exactly 'idempotent' | 'non_idempotent' | 'unknown'";
    }
    if (it.workUnitId !== undefined && !nonEmpty(it.workUnitId)) return "work[].workUnitId must be a non-empty string when present";
    if (it.resultLabel !== undefined && !nonEmpty(it.resultLabel)) return "work[].resultLabel must be a non-empty string when present";
  }
  return null;
}

// ---------------------------------------------------------------------------
// The continuity layer
// ---------------------------------------------------------------------------

class P19ContinuityLayer implements P19BContinuity {
  readonly enabled: boolean;
  readonly invocationsLog: string;
  readonly #opts: P19BContinuityOptions;
  readonly #now: () => number;
  /** THE GATE — resolved ONCE (only the exact value true enables). */
  readonly #gate: boolean;
  #journal: MissionJournal | null = null;
  #delegation: OrdisDelegation | null = null;
  /** The initial-launch work items (in-process, keyed by missionId): the
   *  conserved admission fields ride BY VALUE through the FROZEN seam;
   *  the structured work rides the admission path ONCE. A continuation
   *  NEVER needs this (everything is re-derived from the DURABLE state). */
  #pendingWork = new Map<string, readonly P19BWorkItem[]>();
  /** The initial-launch sessionId (in-process, keyed by missionId). */
  #pendingSession = new Map<string, string>();

  constructor(opts: P19BContinuityOptions) {
    this.#opts = opts;
    this.#gate = opts !== null && typeof opts === "object" && (opts as { enabled?: unknown }).enabled === true;
    this.enabled = this.#gate;
    this.#now = opts?.now ?? (() => Date.now());
    this.invocationsLog = (opts?.invocationsLog && typeof opts.invocationsLog === "string" && opts.invocationsLog.length > 0)
      ? opts.invocationsLog
      : join(String(opts?.dataDir ?? ""), "p19b-invocations.jsonl");
  }

  /** THE ONE PLACE the gate is read: every public operation starts here. */
  #refuseIfDisabled(): { ok: false; code: string; reason: string } | null {
    if (this.#gate) return null;
    return {
      ok: false,
      code: "p19b_gate_off",
      reason: "the P19-B continuity gate is ABSENT/false — the layer refuses (the production baseline is byte-identical; NOTHING is constructed or written)",
    };
  }

  #audit(kind: string, data: Record<string, unknown>): void {
    try { this.#opts.audit?.(kind, data); } catch { /* the audit sink must never break the discipline */ }
  }

  // ---- lazy construction (ONLY behind the gate) --------------------------

  #ensureJournal(): MissionJournal {
    if (this.#journal) return this.#journal;
    const journal = new MissionJournal(this.#opts.dataDir, {
      now: this.#now,
      ...(this.#opts.operatorAuthorityFor !== undefined ? { authorityFor: this.#opts.operatorAuthorityFor } : {}),
    });
    journal.open();
    this.#journal = journal;
    return journal;
  }

  #ensureDelegation(): OrdisDelegation {
    if (this.#delegation) return this.#delegation;
    const observeJournal = (missionId: string): JournalObservation => {
      // The AUTHORITATIVE fold (B-N04 read-only inspection — UNKNOWN is
      // NEVER "absent": an unreadable journal yields kind="unreadable").
      const insp = MissionJournal.inspect(this.#opts.dataDir);
      const m = insp.missions.get(missionId);
      if (!m) return { kind: "absent", missionId, observedAt: this.#now() };
      if (insp.inconsistent.length > 0 || m.status === "JOURNAL_INCONSISTENT") {
        return { kind: "unreadable", missionId, observedAt: this.#now() };
      }
      return { kind: "known", missionId, status: m.status, ...(m.terminalReason !== undefined ? { terminalReason: m.terminalReason } : {}), observedAt: this.#now() };
    };
    const observeEvidence = (admission: { missionId: string }): MissionEvidence => {
      const insp = MissionJournal.inspect(this.#opts.dataDir);
      const m = insp.missions.get(admission.missionId);
      if (!m) return { kind: "open", observedAt: this.#now() };
      if (m.status === "CLOSED") {
        const succeeded = m.terminalReason === "completed" || m.terminalReason === "succeeded";
        return { kind: "terminal", outcome: succeeded ? "succeeded" : "failed", evidenceRefs: ["journal:" + admission.missionId + ":" + String(m.terminalReason ?? "closed")], observedAt: this.#now() };
      }
      return { kind: "open", observedAt: this.#now() };
    };
    const hook: GovernedLaunchHook = (admission, hookOpts) => this.#launchSeam(admission, hookOpts);
    this.#delegation = new OrdisDelegation({
      enabled: true,
      dataDir: this.#opts.dataDir,
      assistantId: this.#opts.assistantId,
      now: this.#now,
      resolveOwnerRef: this.#opts.resolveOwnerRef,
      authorityCeilingFor: this.#opts.authorityCeilingFor,
      governedLaunch: hook,
      observeJournal,
      observeEvidence,
      ...(this.#opts.audit !== undefined ? { audit: this.#opts.audit } : {}),
    });
    return this.#delegation;
  }

  // ---- the INDEPENDENT invocation counter --------------------------------

  #readInvocations(): P19BInvocationRecord[] {
    if (!existsSync(this.invocationsLog)) return [];
    // Every line MUST parse (a partial / corrupt line THROWS — the counter
    // is the proof, NEVER the file count alone).
    return readFileSync(this.invocationsLog, "utf8")
      .split("\n")
      .filter((l) => l.trim().length > 0)
      .map((l) => JSON.parse(l) as P19BInvocationRecord);
  }

  #appendInvocation(input: { missionId: string; epoch: number; dispatchKey: string; tool: string; label: string; principalId: string }): P19BInvocationRecord {
    const existing = this.#readInvocations();
    const record: P19BInvocationRecord = {
      seq: existing.length + 1,
      executionId: "p19b-inv-" + randomUUID(),
      missionId: input.missionId,
      epoch: input.epoch,
      dispatchKey: input.dispatchKey,
      tool: input.tool,
      label: input.label,
      principalId: input.principalId,
      at: this.#now(),
    };
    appendFileSync(this.invocationsLog, JSON.stringify(record) + "\n");
    return record;
  }

  invocations(): readonly P19BInvocationRecord[] {
    const off = this.#refuseIfDisabled();
    if (off) return [];
    return this.#readInvocations();
  }

  // ---- the EXCLUSIVE governed launch seam (the ONLY legal execution path)

  async #launchSeam(
    admission: Parameters<GovernedLaunchHook>[0],
    hookOpts: { signal: AbortSignal; launchProof?: GovernedLaunchProof },
  ): Promise<{ ok: boolean; reason?: string; uncertain?: boolean }> {
    const now = this.#now();
    // (1) the PURE launch prerequisites — RE-VERIFIED here: NO trust in
    //     the seam caller (the FROZEN module gates too; the seam re-checks).
    const preErr = validateLaunchPrerequisites(admission, now);
    if (preErr) return { ok: false, reason: "p19b_launch_prerequisites: " + preErr };
    const proof = hookOpts.launchProof;
    if (!proof) return { ok: false, reason: "p19b_launch_proof_absent: the verifiable launch handoff is required (D-W02)" };
    // (2) the frozen contentHash carried BY VALUE (never recomputed here).
    if (proof.contentHash !== admission.contentHash) return { ok: false, reason: "p19b_launch_proof_hash_mismatch" };
    // (3) the conserved ABSOLUTE deadline (R-5: NEVER renewed).
    if (proof.deadlineAt !== admission.deadlineAt) return { ok: false, reason: "p19b_launch_deadline_divergence" };
    // (4) A_launch = A_admission INTERSECT A_current — SHRINK ONLY.
    const current = this.#opts.authorityCeilingFor(admission.principalId);
    if (current === null || current === undefined) return { ok: false, reason: "p19b_authority_unavailable: the current authority ceiling is unavailable — the launch FAILS CLOSED (D-01c)" };
    const launchCeiling = computeLaunchAuthority(admission.authorityCeiling, current);
    if (launchCeiling.length === 0) return { ok: false, reason: "p19b_authority_empty: A_launch = A_admission INTERSECT A_current is EMPTY — nothing is authorized (D-W02b)" };
    // (5) the work items (the admission path carries them ONCE, in-process;
    //     the conserved fields ride BY VALUE through the FROZEN seam). The
    //     lookup key is the COMPOSITE (principalId, idempotencyKey) — it is
    //     known BEFORE the FROZEN module returns the reference (the pump
    //     may reach the seam before the start call re-keys anything).
    const pendingKey = "pending:" + admission.principalId + "\u0000" + admission.idempotencyKey;
    const work = this.#pendingWork.get(pendingKey) ?? [];
    if (work.length === 0) return { ok: false, reason: "p19b_work_absent: the initial launch carries NO work items" };
    for (const item of work) {
      if (!launchCeiling.includes(item.capability)) {
        return { ok: false, reason: "p19b_capability_outside_launch_ceiling: the work item capability '" + item.capability + "' is NOT inside A_launch — the launch REFUSES (no implicit privilege expansion)" };
      }
    }
    // (6) the durable execution (the journal IS the mission state).
    const journal = this.#ensureJournal();
    const sessionId = this.#pendingSession.get("session:" + pendingKey) ?? "p19b-" + admission.admissionId;
    try {
      journal.openMission({
        missionId: admission.missionId,
        sessionId,
        principalId: admission.principalId,
        runId: admission.admissionId,
        // The ORIGINAL absolute deadline — PRESERVED, NEVER renewed.
        deadlineAt: admission.deadlineAt,
        contextHash: admission.contentHash,
        durabilityPolicy: "b003-v1",
      });
    } catch (err) {
      // The mission open is DEFINITE knowledge (a journal error is an
      // explicit refusal, never uncertain): the FROZEN module probes the
      // journal and derives the state from the OBSERVED record.
      return { ok: false, reason: "p19b_mission_open_refused: " + String(err instanceof Error ? err.message : err) };
    }
    const records = this.#executeItems(journal, admission, 0, work);
    this.#writeCheckpoint(journal, admission, 0, records);
    // The initial launch is COMPLETE: the pending work entry is retired
    // (a continuation NEVER needs it — everything is re-derived from the
    // DURABLE state). A REFUSED launch keeps the entry (an explicit retry
    // can complete through the SAME seam).
    this.#pendingWork.delete(pendingKey);
    this.#pendingSession.delete("session:" + pendingKey);
    this.#audit("p19b.launch.completed", { missionId: admission.missionId, admissionId: admission.admissionId, executed: records.length, launchCeiling: [...launchCeiling] });
    return { ok: true };
  }

  // ---- the shared governed execution path --------------------------------

  #executeItems(
    journal: MissionJournal,
    admission: { missionId: string; principalId: string },
    epoch: number,
    work: readonly P19BWorkItem[],
  ): P19BInvocationRecord[] {
    const m = journal.state(admission.missionId);
    if (!m) throw new Error("p19b: mission state absent during execution");
    let steps = m.committedBudgets.stepsConsumed;
    let toolCalls = m.committedBudgets.toolCallsConsumed;
    const stagnation = m.committedBudgets.stagnationEpisodes;
    const records: P19BInvocationRecord[] = [];
    for (let i = 0; i < work.length; i++) {
      const item = work[i];
      const dispatchKey = admission.missionId + "|e" + String(epoch) + "|w" + String(i);
      const argsHash = stableHash(canonicalize(item.args));
      // B-N05 / F03: the budget is PRE-COMMITTED BEFORE the activity.
      steps += 1;
      toolCalls += 1;
      journal.commitBudget({
        missionId: admission.missionId,
        budgets: { stepsConsumed: steps, toolCallsConsumed: toolCalls, elapsedBudgetMs: this.#now(), stagnationEpisodes: stagnation },
        dispatchKey,
        activity: "p19b-governed-work",
      });
      // B-N04: the durable intent BEFORE the execution.
      journal.dispatchIntent({
        missionId: admission.missionId,
        dispatchKey,
        turn: epoch * 100 + i,
        toolName: item.toolName,
        argsHash,
        effectClass: item.effectClass,
        verificationLevel: "governed-launch-seam",
        consumedDelta: { steps: 1, toolCalls: 1 },
        verifyRef: {
          capability: item.capability,
          ...(item.workUnitId !== undefined ? { operationRef: item.workUnitId } : {}),
        },
      });
      // The ACTUAL effect execution — the INDEPENDENT append-only counter
      // with a UNIQUE executionId (the P17-BC14/W23 discipline: the file
      // count is NEVER the proof).
      const rec = this.#appendInvocation({
        missionId: admission.missionId,
        epoch,
        dispatchKey,
        tool: item.toolName,
        label: item.resultLabel ?? item.toolName,
        principalId: admission.principalId,
      });
      records.push(rec);
      // Transport settlement + effect settlement (B-N02 ordering).
      journal.dispatchSettled({ missionId: admission.missionId, dispatchKey, transportOutcome: "ok", verificationLevel: "governed-launch-seam" });
      journal.effectSettled({ missionId: admission.missionId, dispatchKey, effectState: "applied", verifiedBy: "p19b-governed-launch-seam" });
    }
    return records;
  }

  #writeCheckpoint(
    journal: MissionJournal,
    admission: { missionId: string; deadlineAt: number },
    epoch: number,
    records: readonly P19BInvocationRecord[],
  ): void {
    const m = journal.state(admission.missionId);
    if (!m) return;
    const observations = records.map((r) => {
      const content = "p19b-result:" + r.label;
      return { ref: "p19b-obs-" + r.dispatchKey, contentHash: stableHash(content), content };
    });
    journal.checkpoint({
      missionId: admission.missionId,
      version: 1,
      goalRef: { sessionId: m.sessionId ?? "p19b-" + admission.missionId, turnCount: epoch + 1 },
      progress: { turnsCompleted: epoch + 1, lastObservedAt: this.#now() },
      budgets: { ...m.committedBudgets },
      remainingWork: { pendingIntents: [] },
      // The ORIGINAL absolute deadline — PRESERVED (never renewed).
      deadlineAt: admission.deadlineAt,
      goalRevision: "p19b-rev-e" + String(epoch),
      ...(observations.length > 0 ? { observations } : {}),
    });
  }

  // ---- public operations ---------------------------------------------------

  async startMission(input: P19BStartInput): Promise<{ ok: true; reference: MissionReference } | { ok: false; code: string; reason: string }> {
    const off = this.#refuseIfDisabled();
    if (off) return off;
    if (!input || typeof input !== "object") return { ok: false, code: "p19b_request_shape", reason: "the start input must be an object" };
    if (!nonEmpty(input.principalId)) return { ok: false, code: "p19b_principal_required", reason: "principalId is required and must be HOST-DERIVED" };
    if (!nonEmpty(input.idempotencyKey)) return { ok: false, code: "p19b_idempotency_key_required", reason: "idempotencyKey is required (CF-D01)" };
    if (!nonEmpty(input.task)) return { ok: false, code: "p19b_task_required", reason: "the original task is required (CF-D01: conserved)" };
    const workErr = shapeError(input.work);
    if (workErr) return { ok: false, code: "p19b_work_shape", reason: workErr };
    if (input.work.length === 0) return { ok: false, code: "p19b_work_empty", reason: "a mission needs at least one work item" };
    // The pending work is keyed by the COMPOSITE (principalId,
    // idempotencyKey) — the seam resolves it BEFORE the FROZEN module
    // returns the reference (the pump may reach the seam within the same
    // tick). The conserved fields ride BY VALUE through the FROZEN seam.
    const pendingKey = "pending:" + input.principalId + "\u0000" + input.idempotencyKey;
    this.#pendingWork.set(pendingKey, input.work);
    if (input.sessionId !== undefined) this.#pendingSession.set("session:" + pendingKey, input.sessionId);
    const delegation = this.#ensureDelegation();
    const result = await delegation.delegate({
      principalId: input.principalId,
      idempotencyKey: input.idempotencyKey,
      task: input.task,
      agentBindingRef: "p19b-agent-binding",
      authorityCeiling: this.#opts.authorityCeilingFor(input.principalId) ?? [],
      ...(input.deadlineAt !== undefined ? { deadlineAt: input.deadlineAt } : {}),
    });
    if (!result.ok) {
      // A DEFINITE admission refusal: the pending work is retired (an
      // explicit retry re-sets it).
      this.#pendingWork.delete(pendingKey);
      this.#pendingSession.delete("session:" + pendingKey);
      return { ok: false, code: result.code, reason: result.reason };
    }
    this.#audit("p19b.mission.started", { missionId: result.value.missionId, principalId: input.principalId, idempotencyKey: input.idempotencyKey });
    return { ok: true, reference: result.value };
  }

  consultStatus(missionId: string, callerPrincipalId: string): { ok: true; value: P19BStatusView } | { ok: false; code: string; reason: string } {
    const off = this.#refuseIfDisabled();
    if (off) return off;
    if (!nonEmpty(missionId)) return { ok: false, code: "p19b_mission_id_required", reason: "missionId is required" };
    if (!nonEmpty(callerPrincipalId)) return { ok: false, code: "p19b_caller_required", reason: "the caller principal is required (host-derived — possession authorizes NOTHING)" };
    // The PURE durable read (the B-N04 read-only secondary access — the
    // writer lock is NEVER taken; NO cognitive provider exists in this
    // layer, so NO model is required for a status consultation).
    const folded = MissionJournal.inspect(this.#opts.dataDir);
    const delegation = this.#ensureDelegation();
    const admission = delegation.admissionForMission(missionId);
    // The scope check (D-01d): ONLY the OWNER principal of the conserved
    // admission may consult the mission (ONE UNIFORM refusal — NO oracle).
    if (!admission || admission.principalId !== callerPrincipalId) {
      return { ok: false, code: "p19b_scope", reason: "the caller is NOT the owner principal of this mission reference — refuse (possession authorizes NOTHING; UNIFORM refusal — NO oracle)" };
    }
    const m = folded.missions.get(missionId);
    const observedAt = this.#now();
    if (!m) {
      return {
        ok: true,
        value: { missionId, exists: false, resumeEpoch: 0, dispatches: [], missionCount: folded.missions.size, observedAt },
      };
    }
    const dispatches = [...m.dispatches.values()].map((d) => ({
      dispatchKey: d.dispatchKey,
      toolName: d.toolName ?? "",
      argsHash: d.argsHash ?? "",
      effectClass: d.effectClass,
      effectState: d.effectSettled ? (d.effectState ?? "unsettled") : "unsettled",
      resolved: isDispatchResolvedB003(d),
    }));
    const cp = m.lastCheckpoint;
    return {
      ok: true,
      value: {
        missionId,
        exists: true,
        status: m.status,
        resumeEpoch: m.resumeEpoch,
        ...(m.deadlineAt !== undefined ? { deadlineAt: m.deadlineAt } : {}),
        ...(m.committedBudgets !== undefined ? { committedBudgets: { ...m.committedBudgets } } : {}),
        ...(m.durabilityPolicy !== undefined ? { durabilityPolicy: m.durabilityPolicy } : {}),
        dispatches,
        ...(cp !== undefined ? {
          checkpoint: {
            version: cp.version,
            ...(cp.goalRevision !== undefined ? { goalRevision: cp.goalRevision } : {}),
            turnsCompleted: cp.progress.turnsCompleted,
            observationCount: cp.observations?.length ?? 0,
            deadlineAt: cp.deadlineAt,
          },
        } : {}),
        admissionState: admission.state,
        missionCount: folded.missions.size,
        observedAt,
      },
    };
  }

  requestContinuation(input: {
    missionId: string;
    operatorId: string;
    requestingPrincipalId: string;
    deviceId?: string;
    readonly work: readonly P19BWorkItem[];
    authorizedNewOperation?: boolean;
  }): P19BContinuationResult {
    const refuse = (code: string, reason: string): P19BContinuationResult => {
      this.#audit("p19b.continuation.refused", { missionId: input?.missionId ?? null, code, reason });
      return { ok: false, code, reason };
    };
    const off = this.#refuseIfDisabled();
    if (off) return off;
    if (!input || typeof input !== "object") return refuse("p19b_request_shape", "the continuation input must be an object");
    if (!nonEmpty(input.missionId)) return refuse("p19b_mission_id_required", "missionId is required");
    if (!nonEmpty(input.operatorId)) return refuse("p19b_operator_required", "operatorId is required (the durable `resumed` record carries WHO resumed — B-N06)");
    if (!nonEmpty(input.requestingPrincipalId)) return refuse("p19b_requesting_principal_required", "requestingPrincipalId is required (host-derived)");
    const workErr = shapeError(input.work);
    if (workErr) return refuse("p19b_work_shape", workErr);
    if (input.work.length === 0) return refuse("p19b_work_empty", "a continuation needs at least one work item");

    // (1) the FRESH durable fold (live read — NEVER cached).
    const folded = MissionJournal.inspect(this.#opts.dataDir);
    if (folded.inconsistent.length > 0) return refuse("p19b_journal_inconsistent", "the journal fold reports an inconsistent mission — fail closed");
    const m = folded.missions.get(input.missionId);
    if (!m) return refuse("p19b_mission_unknown", "the mission is UNKNOWN in the durable journal — a continuation NEVER creates a mission");
    if (m.status === "CLOSED" || m.status === "JOURNAL_INCONSISTENT") return refuse("p19b_mission_terminal", "the mission is TERMINAL (" + String(m.status) + ") — a continuation NEVER reopens a closed mission");

    // (2) the conserved admission (the FROZEN delegation record).
    const delegation = this.#ensureDelegation();
    const admission = delegation.admissionForMission(input.missionId);
    if (!admission) return refuse("p19b_admission_unknown", "the conserved admission record is absent — fail closed");

    // (3) the FROZEN re-admission rule: mission identity PRESERVED, the
    //     ORIGINAL ceiling contained in the CURRENT authority (an origin-
    //     side revocation REFUSES), the deadline NEVER renewed, the
    //     reserved budget NEVER extended.
    const originCurrent = this.#opts.authorityCeilingFor(admission.principalId);
    if (originCurrent === null || originCurrent === undefined) return refuse("p19b_authority_unavailable", "the CURRENT authority ceiling of the origin principal is unavailable — the continuation FAILS CLOSED (D-01c)");
    const reErr = validateReAdmission(admission, {
      missionId: input.missionId,
      currentAuthorityCeiling: originCurrent,
      // The deadline is NEVER renewed: the conserved value is the value.
      deadlineAt: admission.deadlineAt,
      reservationId: admission.reservedBudget.reservationId,
    });
    if (reErr) return refuse("p19b_re_admission_refused", reErr);

    // (4) A_launch for the REQUESTING context — SHRINK ONLY. A device
    //     with LESS authority can continue WITHIN the intersection; it
    //     NEVER expands the ceiling.
    const reqCurrent = this.#opts.authorityCeilingFor(input.requestingPrincipalId);
    if (reqCurrent === null || reqCurrent === undefined) return refuse("p19b_authority_unavailable", "the CURRENT authority ceiling of the requesting context is unavailable — the continuation FAILS CLOSED (D-01c)");
    const launchCeiling = computeLaunchAuthority(admission.authorityCeiling, reqCurrent);
    if (launchCeiling.length === 0) return refuse("p19b_authority_empty", "A_launch = A_admission INTERSECT A_current is EMPTY — nothing is authorized (the conserved ceiling is NEVER expanded, D-W02b)");
    for (const item of input.work) {
      if (!launchCeiling.includes(item.capability)) {
        return refuse("p19b_capability_outside_launch_ceiling", "the work item capability '" + item.capability + "' is NOT inside A_launch — the continuation REFUSES (no implicit privilege expansion)");
      }
    }

    // (5) the governed device surface admission (use-time: a REVOKED
    //     device is refused EVEN over an already-open connection).
    if (input.deviceId !== undefined) {
      if (!this.#opts.deviceRegistry) return refuse("p19b_device_registry_unavailable", "a continuation bound to a device REQUIRES the governed device surface — FAILS CLOSED (no silent device admission)");
      const adm = this.#opts.deviceRegistry.admitOperation(input.deviceId, "mission.continuation");
      if (!adm.ok) return refuse("p19b_device_refused", adm.reason ?? "the device admission refused");
    }

    // (6) the B-003 continuation gate (CONSERVATIVE semantic-replay
    //     prevention): the prior effects come from the durable fold; the
    //     remaining-work references from the durable checkpoint lineage.
    const gate: ContinuationGate = this.#opts.continuationGate ?? { check: defaultContinuationGateCheck };
    const cp = m.lastCheckpoint;
    const remainingWorkRefs: ContinuationGateInput["remainingWorkRefs"] | undefined = cp !== undefined
      ? {
          ...(cp.goalRevision !== undefined ? { goalRevision: cp.goalRevision } : {}),
          pendingIntents: cp.remainingWork.pendingIntents,
          checkpointVersion: cp.version,
        }
      : undefined;
    const priorEffects = [...m.dispatches.values()].map((d) => ({
      dispatchKey: d.dispatchKey,
      toolName: d.toolName ?? "",
      argsHash: d.argsHash ?? "",
      resolved: isDispatchResolvedB003(d),
    }));
    for (const item of input.work) {
      const decision = gate.check({
        missionId: input.missionId,
        toolName: item.toolName,
        argsHash: stableHash(canonicalize(item.args)),
        effectClass: item.effectClass,
        priorEffects,
        ...(remainingWorkRefs !== undefined ? { remainingWorkRefs } : {}),
        ...(input.authorizedNewOperation === true ? { authorizedNewOperation: true } : {}),
      });
      if (decision.decision !== "allow") {
        return refuse("p19b_continuation_gate_" + decision.decision, decision.reason ?? "the B-003 continuation gate refused the operation");
      }
    }

    // (7) the DURABLE resume (the W04 `resumed` epoch invariant:
    //     newEpoch == previousEpoch + 1 AND all effects resolved; the
    //     operator identity is bound via the journal's authorityFor
    //     provider — B-N06: NO implicit authority).
    const journal = this.#ensureJournal();
    let epoch: number;
    try {
      epoch = journal.resume({ missionId: input.missionId, operatorId: input.operatorId, expectedEpoch: m.resumeEpoch });
    } catch (err) {
      return refuse("p19b_resume_refused", String(err instanceof Error ? err.message : err));
    }

    // (8) the work execution through the SAME governed execution path
    //     (budget pre-commitment BEFORE the activity; the durable intent
    //     BEFORE execution; the INDEPENDENT counter with a UNIQUE
    //     executionId; the checkpoint with the ORIGINAL deadline).
    const records = this.#executeItems(journal, admission, epoch, input.work);
    this.#writeCheckpoint(journal, admission, epoch, records);
    this.#audit("p19b.continuation.completed", {
      missionId: input.missionId, resumeEpoch: epoch, executed: records.length,
      requestingPrincipalId: input.requestingPrincipalId, ...(input.deviceId !== undefined ? { deviceId: input.deviceId } : {}),
      launchCeiling: [...launchCeiling], deadlineAt: admission.deadlineAt,
    });
    return { ok: true, missionId: input.missionId, resumeEpoch: epoch, deadlineAt: admission.deadlineAt, executed: records.length };
  }

  stop(): void {
    const off = this.#refuseIfDisabled();
    if (off) return;
    try { this.#journal?.close(); } catch { /* already closed */ }
    this.#journal = null;
    this.#delegation = null;
    this.#pendingWork.clear();
    this.#pendingSession.clear();
  }
}

// ---------------------------------------------------------------------------
// The factory (the seam pattern: the gate is resolved ONCE at construction).
// ---------------------------------------------------------------------------

export function createP19Continuity(opts: P19BContinuityOptions): P19BContinuity {
  if (!opts || typeof opts !== "object" || !nonEmpty((opts as { dataDir?: unknown }).dataDir)) {
    throw new Error("createP19Continuity requires { dataDir }");
  }
  if (!nonEmpty((opts as { assistantId?: unknown }).assistantId)) {
    throw new Error("createP19Continuity requires an assistantId (the FROZEN delegation module refuses without a host-derived identity)");
  }
  return new P19ContinuityLayer(opts);
}
