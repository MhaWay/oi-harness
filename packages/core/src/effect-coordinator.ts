// B-002 ISOLATED ADAPTER PROTOTYPE (contract rev.2, commit e5a683f of oi-docs)
// REV-B-002-01 / F01–F06: executable contract for the elementary-effect
// boundaries. ISOLATED BY DESIGN: this module imports ONLY the journal and
// is never imported by the active execution path (loop.ts / chat.ts /
// gateway.ts stay untouched — B-002 active wiring remains PENDING).
//
// The four persistence boundaries (§2e of the contract):
//   1. intent + budget pre-commit  BEFORE the elementary dispatch
//   2. transport settlement          THE MOMENT the transport returns
//   3. effect settlement              only on VERIFIED effect (V2/V3)
//   4. cognitive checkpoint           after observation processing
import {
  MissionJournal,
  type MissionBudgets,
  type EffectClass,
} from "./mission-journal.ts";

/** Elementary operation request driven by a deterministic transport fixture. */
export interface ElementaryOpRequest {
  missionId: string;
  /** Plan step that owns this operation. */
  step: number;
  /** Position of the elementary operation INSIDE the ACT plan (F01: per
   *  elementary operation, not per whole ACT). */
  elemIndex: number;
  toolName: string;
  argsHash: string;
  /** Trusted semantics from the capability registry (AUTH-07), never the
   *  planner. `unknown` receives the same conservative treatment as
   *  `non_idempotent` (§2e). */
  effectClass: EffectClass;
  /** Budgets AS THEY WILL BE after this operation — committed BEFORE it. */
  budgetsAfter: MissionBudgets;
  /** Deterministic fixture standing in for the elementary transport. */
  transport: () => Promise<TransportResultFixture>;
  /** Optional trusted verification evidence (V2/V3). Absence means the
   *  effect stays UNVERIFIED even on transport success: idempotency +
   *  transport-ok never establishes effect (F05). */
  verification?: { level: "V2" | "V3"; effectState: "applied" | "not_applied"; verifiedBy: string };
}

export interface TransportResultFixture {
  outcome: "ok" | "error" | "timeout" | "unknown";
}

/** Structured result of an elementary execution through the coordinator. */
export type ElementaryExecutionResult =
  /** The operation was executed and durably settled. */
  | { status: "executed"; dispatchKey: string; effectState: "applied" | "not_applied" | "unverified" }
  /** Executed, transport returned non-ok, effect unresolved → quarantine
   *  is available and resume is refused until operator reconciliation. */
  | { status: "unresolved"; dispatchKey: string }
  /** Refused BEFORE any effect: journal persistence or semantics failed.
   *  The transport was NEVER called (zero device effects). */
  | { status: "refused"; reason: string }
  /** The logical operation is already durably registered (same stable key
   *  after a resumption): it is NOT renamed and NOT re-dispatched;
   *  reconciliation + current authority decide any re-execution (F04). */
  | { status: "already_registered"; dispatchKey: string };

/**
 * Isolated adapter: composes the journal's four boundaries into ONE
 * fail-closed elementary execution. The Gateway/Control Kernel remains the
 * sole decision owner; this adapter only records obligations and
 * settlements (contract §1, invariant I-2).
 */
export class ElementaryEffectCoordinator {
  readonly #journal: MissionJournal;
  constructor(journal: MissionJournal) { this.#journal = journal; }
  private get journal(): MissionJournal { return this.#journal; }

  /** Stable ELEMENTARY dispatchKey: persistent logical identity, never
   *  embeds resumeEpoch (F04). */
  static dispatchKeyFor(missionId: string, step: number, elemIndex: number): string {
    return `m${missionId}:s${step}:o${elemIndex}`;
  }

  /** Boundary 1–4 for one elementary operation. */
  async executeElementary(req: ElementaryOpRequest): Promise<ElementaryExecutionResult> {
    const j = this.journal;
    const dispatchKey = ElementaryEffectCoordinator.dispatchKeyFor(req.missionId, req.step, req.elemIndex);

    // Duplicate/illegal transitions are refused PRE-append by the journal
    // (DUR-R10): surface them as already_registered, journal untouched.
    const existing = j.state(req.missionId)?.dispatches.get(dispatchKey);
    if (existing) return { status: "already_registered", dispatchKey };

    // Boundary 1a: budget PRE-commitment — durable BEFORE the activity (§2c).
    // A restart can never hand back budget that is about to be consumed.
    try {
      j.commitBudget({ missionId: req.missionId, budgets: req.budgetsAfter, dispatchKey });
    } catch (err) {
      return this.#halt(req.missionId, `budget_commit_failed: ${String(err)}`);
    }
    // Boundary 1b: write-ahead intent, fsynced BEFORE the effect (§2b).
    try {
      j.dispatchIntent({
        missionId: req.missionId, dispatchKey, turn: req.step,
        toolName: req.toolName, argsHash: req.argsHash,
        effectClass: req.effectClass, verificationLevel: "adapter-v1",
      });
    } catch (err) {
      return this.#halt(req.missionId, `intent_failed: ${String(err)}`);
    }

    // Boundary 2: transport settlement THE MOMENT the transport returns —
    // at this call site, not at OBSERVE (F02).
    const result = await req.transport();
    try {
      j.dispatchSettled({ missionId: req.missionId, dispatchKey, transportOutcome: result.outcome, verificationLevel: "adapter-v1" });
    } catch (err) {
      // Transport already happened; settlement persistence failed → the
      // writer is unusable; halt without claiming further durable records.
      this.#poisonHalting(req.missionId, `transport_settlement_failed: ${String(err)}`);
      return { status: "unresolved", dispatchKey };
    }

    // Boundary 3: effect settlement ONLY on verified effect (F05).
    // Transport success + idempotency class is NOT verification.
    const v = req.verification;
    if (v && (v.level === "V2" || v.level === "V3")) {
      try {
        j.effectSettled({ missionId: req.missionId, dispatchKey, effectState: v.effectState, verifiedBy: `${v.level}:${v.verifiedBy}` });
        return { status: "executed", dispatchKey, effectState: v.effectState };
      } catch {
        this.#poisonHalting(req.missionId, "effect_verification_persistence_failed");
        return { status: "unresolved", dispatchKey };
      }
    }
    // Unverified: read_only effects can be treated as applied only through
    // trusted evidence too (V1 registry is empty); everything else stays
    // unresolved for operator reconciliation / quarantine.
    return { status: "unresolved", dispatchKey };
  }

  /** Boundary 4: cognitive checkpoint AFTER observation processing (§2d). */
  cognitiveCheckpoint(input: {
    missionId: string;
    goalRef: { sessionId: string; turnCount: number };
    progress: { turnsCompleted: number; lastObservedAt: number };
    budgets: MissionBudgets;
    remainingWork: { pendingIntents: string[]; openDirectives: number };
    deadlineAt: number;
    goalRevision?: string;
    turnRef?: { turnId: string; contentHash: string };
    observations?: Array<{ ref: string; contentHash: string }>;
  }): void {
    this.journal.checkpoint(input);
  }

  /** Conservative quarantine for an unresolved elementary effect (F05:
   *  `unknown` is treated exactly like `non_idempotent`). */
  quarantineUnresolved(input: { missionId: string; dispatchKey: string }): void {
    this.journal.quarantine({ missionId: input.missionId, reason: "effect_unknown", dispatchKey: input.dispatchKey });
  }

  /** Fail-closed refusal: journal failure BEFORE the effect → the transport
   *  is never called; mission closed with an explicit reason (or, when the
   *  journal is unwritable, halt WITHOUT claiming a durable closure — F06:
   *  only "execution halted + no new effect" is guaranteed). */
  #halt(missionId: string, reason: string): ElementaryExecutionResult {
    try {
      this.journal.closeMission({ missionId, terminalReason: "journal_write_failed" });
      return { status: "refused", reason };
    } catch {
      // Storage unwritable: guarantee halt + no effect; do NOT claim the
      // closure record was written (F06).
      return { status: "refused", reason: `${reason}; closure_not_recorded` };
    }
  }

  #poisonHalting(missionId: string, reason: string): void {
    try {
      this.journal.closeMission({ missionId, terminalReason: `journal_uncertain:${reason}` });
    } catch {
      // same F06 guarantee: halted, no claim.
    }
  }
}
