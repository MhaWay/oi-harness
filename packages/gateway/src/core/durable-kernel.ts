// B-002 ACTIVE WIRING — durable elementary-effect boundary for the gateway.
//
// CONTRACT (oi-docs rev.2, e5a683f + REV-B-002-02 verdict):
//   - development_only: true          — activation is refused unless the
//                                       runtime declares itself a dev harness.
//   - explicit_opt_in: required        — the boundary exists ONLY when the
//                                       host explicitly constructs a
//                                       DurableKernel and hands it to the
//                                       ExecutionAdapter. Absent kernel =>
//                                       ZERO behaviour change (default
//                                       runtime behaviour is unchanged).
//   - default_runtime_behavior: unchanged.
//
// DESIGN (single execution path):
//   The Control Kernel remains the sole decision owner. The kernel does NOT
//   replace the loop or the authority system; it adds DURABLE CONFINS around
//   each elementary dispatch (#guardedCall):
//     1. budget pre-commit + write-ahead intent  BEFORE the elementary call
//     2. transport settlement                    THE MOMENT the transport
//        returns (ok | error | unknown), persisted
//     3. effect settlement                       only from VERIFIED evidence
//        (the gateway has no V2/V3 verifier on this path, so effects stay
//        unsettled => the mission goes UNRESOLVED and constrains further
//        execution — B002-INT-04: unresolved is BINDING)
//   A journal failure BEFORE the effect refuses the dispatch (fail-closed):
//   the transport is never called and a structured refusal propagates.
import type { MissionBudgets, EffectClass, TransportOutcome } from "@o-harness/core";
import { MissionJournal, ElementaryEffectCoordinator } from "@o-harness/core";

/** Structured result of the pre-dispatch durable commit. */
export type DurableCommitResult =
  | { ok: true; dispatchKey: string }
  | { ok: false; reason: string };

/**
 * The hook the ExecutionAdapter calls per elementary dispatch. Defined here
 * (not in the adapter) so the adapter keeps zero dependency on the journal.
 */
export interface DurableBoundaryHook {
  /** Boundary 1: budget pre-commit + write-ahead intent. Called AFTER live
   *  authorization and BEFORE the transport. `{ ok: false }` => the adapter
   *  MUST refuse the dispatch (fail-closed, zero device effects). */
  commitElementary(input: {
    step: number;
    elemIndex: number;
    toolName: string;
    args: unknown;
    effectClass: EffectClass;
  }): DurableCommitResult;
  /** Boundary 2: transport settlement THE MOMENT the transport returns. */
  settleTransport(input: {
    dispatchKey: string;
    outcome: TransportOutcome;
    /** Structured detail persisted for reconciliation (B002-INT-01): a
     *  failure carries cause + whether the effect may have been applied. */
    detail?: { cause?: string; effectMayBeApplied?: boolean };
  }): void;
}

/** Kernel-side budget dimensions actually consumed by the run (B002-INT-03:
 *  the REAL kernel counters, not fixture zeros). */
export interface DurableBudgetSnapshot {
  stepsConsumed: number;
  toolCallsConsumed: number;
  elapsedBudgetMs: number;
  stagnationEpisodes: number;
}

export interface DurableKernelOptions {
  /** Directory holding the mission journal (per-mission journal.jsonl). */
  stateDir: string;
  /** Stable mission identity (session-scoped). */
  missionId: string;
  sessionId: string;
  principalId: string;
  /** Live budget snapshot provided by the runtime at commit time. */
  budgets: () => DurableBudgetSnapshot;
  /** Journal authority provider (operator-driven recovery, B001-LOCK-01). */
  authorityFor?: (missionId: string, operatorId?: string) => boolean;
  /** Test seam (B002-INT-03): injected into the journal so an integration
   *  test can simulate a durable fsync failure (fail-closed, zero effects). */
  failPoint?: (op: string) => void;
  /** development_only activation guard: the runtime must declare itself. */
  developmentOnly?: boolean;
}

function stableHash(value: unknown): string {
  // Deterministic content hash for the write-ahead intent (args identity).
  const s = JSON.stringify(value ?? null);
  let h1 = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h1 ^= s.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193) >>> 0;
  }
  return "fnv1a:" + h1.toString(16) + ":len" + s.length;
}

/**
 * DurableKernel: owns the MissionJournal + ElementaryEffectCoordinator for
 * ONE mission and exposes the DurableBoundaryHook consumed by the
 * ExecutionAdapter. Constructed ONLY by an explicit opt-in host (dev).
 */
export class DurableKernel implements DurableBoundaryHook {
  readonly #journal: MissionJournal;
  readonly #coordinator: ElementaryEffectCoordinator;
  readonly #options: DurableKernelOptions;
  #missionReady = false;
  #startedAt = Date.now();
  #stagnationEpisodes = 0;

  constructor(options: DurableKernelOptions) {
    if (options.developmentOnly !== true) {
      // explicit_opt_in + development_only: refuse to activate outside a
      // declared dev harness. The caller must not fall back silently.
      throw new Error("DurableKernel requires developmentOnly:true (B-002 activation contract)");
    }
    this.#options = options;
    const journalOpts: { authorityFor?: (missionId: string, operatorId?: string) => boolean; failPoint?: (op: string) => void } = {};
    if (options.authorityFor) journalOpts.authorityFor = options.authorityFor;
    if (options.failPoint) journalOpts.failPoint = options.failPoint;
    this.#journal = new MissionJournal(options.stateDir, Object.keys(journalOpts).length > 0 ? journalOpts : undefined);
    this.#coordinator = new ElementaryEffectCoordinator(this.#journal);
  }

  /** Open the journal and ensure the mission record exists. Idempotent:
   *  the journal is opened exactly ONCE per kernel instance (a second open()
   *  would throw JournalWriteError). */
  ensureMission(input: { runId: string; deadlineAt: number; contextHash: string }): void {
    if (this.#missionReady) return;
    this.#journal.open();
    const existing = this.#journal.state(this.#options.missionId);
    if (!existing) {
      this.#journal.openMission({
        missionId: this.#options.missionId,
        sessionId: this.#options.sessionId,
        principalId: this.#options.principalId,
        runId: input.runId,
        deadlineAt: input.deadlineAt,
        contextHash: input.contextHash,
      });
    }
    this.#missionReady = true;
  }

  get journal(): MissionJournal { return this.#journal; }
  get coordinator(): ElementaryEffectCoordinator { return this.#coordinator; }

  /** Record a stagnation episode observed by the kernel (B002-INT-03: the
   *  stagnation dimension is a REAL kernel state, persisted with budgets). */
  noteStagnationEpisode(): void { this.#stagnationEpisodes++; }

  private budgetsNow(): MissionBudgets {
    const snap = this.#options.budgets();
    return {
      stepsConsumed: snap.stepsConsumed,
      toolCallsConsumed: snap.toolCallsConsumed,
      elapsedBudgetMs: Math.max(snap.elapsedBudgetMs, Date.now() - this.#startedAt),
      stagnationEpisodes: Math.max(snap.stagnationEpisodes, this.#stagnationEpisodes),
    };
  }

  /** DurableBoundaryHook — boundary 1. */
  commitElementary(input: { step: number; elemIndex: number; toolName: string; args: unknown; effectClass: EffectClass }): DurableCommitResult {
    try {
      this.ensureMission({ runId: "run-" + this.#options.sessionId, deadlineAt: Date.now() + 3600_000, contextHash: "dev" });
      const dispatchKey = ElementaryEffectCoordinator.dispatchKeyFor(this.#options.missionId, input.step, input.elemIndex);
      // Duplicate key (resumption): the coordinator semantics say already
      // registered => refuse re-dispatch (F04), never rename/replay.
      const existing = this.#journal.state(this.#options.missionId)?.dispatches.get(dispatchKey);
      if (existing) return { ok: false, reason: "already_registered:" + dispatchKey };
      this.#journal.commitBudget({ missionId: this.#options.missionId, budgets: this.budgetsNow(), dispatchKey });
      this.#journal.dispatchIntent({
        missionId: this.#options.missionId,
        dispatchKey,
        turn: input.step,
        toolName: input.toolName,
        argsHash: stableHash(input.args),
        effectClass: input.effectClass,
        verificationLevel: "gateway-v1",
      });
      return { ok: true, dispatchKey };
    } catch (err) {
      // Fail-closed: journal failure BEFORE the effect => refuse dispatch.
      return { ok: false, reason: "journal_unavailable:" + String(err) };
    }
  }

  /** DurableBoundaryHook — boundary 2. */
  settleTransport(input: { dispatchKey: string; outcome: TransportOutcome; detail?: { cause?: string; effectMayBeApplied?: boolean } }): void {
    // Structured transport persistence (B002-INT-01): the outcome AND its
    // cause are written together so a recovered mission can reconcile.
    this.#journal.dispatchSettled({
      missionId: this.#options.missionId,
      dispatchKey: input.dispatchKey,
      transportOutcome: input.outcome,
      verificationLevel: "gateway-v1" + (input.detail?.cause ? ":" + input.detail.cause.slice(0, 120) : ""),
    });
  }

  /** Terminal closure (called by the host when the run finishes). */
  closeMission(terminalReason: string): void {
    try { this.#journal.closeMission({ missionId: this.#options.missionId, terminalReason }); } catch { /* F06: no claim */ }
  }

  close(): void {
    try { this.#journal.close(); } catch { /* best effort */ }
  }
}