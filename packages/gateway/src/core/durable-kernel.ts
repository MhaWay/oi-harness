// B-002 ACTIVE WIRING — durable elementary-effect boundary for the gateway.
//
// CONTRACT (oi-docs rev.2, e5a683f + REV-B-002-03 verdict):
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
// REV-B-002-03 REWORK (B002-W01..W06):
//   W02 — the mission identity is BOUND AT CONSTRUCTION from the ACTUAL run
//         (runId, absolute deadlineAt, contextHash). NO synthetic fallback
//         metadata ("run-"+sessionId / +1h / "dev") exists any more — the
//         constructor refuses to build a kernel without the real identity.
//         The host opens the mission BEFORE the first cognitive activity
//         via openMission(); the kernel never opens it lazily from a
//         dispatch.
//   W03 — the cognitive (non-dispatch) budget is PRE-committed through
//         commitPreActivityBudget() BEFORE a cognitive activity consumes
//         it; failure/recovery episodes are persisted (noteFailureEpisode)
//         so stagnation survives restarts through the durable budgets.
//   W04 — the transport cause is persisted as a STRUCTURED, SANITIZED
//         dispatch_settled payload field, INDEPENDENT of verificationLevel
//         (V1/V2/V3 semantics stay exactly "gateway-v1"). Effect state is
//         settled ONLY through effect_settled with trusted verifiedBy
//         evidence (idempotent-class + transport-acknowledged ok).
//   W05 — a GENUINELY UNCERTAIN dispatch (unsettled intent, or transport
//         error/timeout/unknown without effect settlement) blocks ANY new
//         non-idempotent dispatch under a DIFFERENT key. A transport-
//         acknowledged-but-unverified dispatch is DISTINGUISHED (allowed;
//         refusal reasons name the distinction). Closing a mission with
//         uncertain dispatches quarantines them first, so the terminal
//         lifecycle never conceals an unresolved effect.
//   W06 — cognitive checkpoints (objective reference, observation refs,
//         progress, remaining work derived from the DURABLE records,
//         budgets) are persisted through the versioned checkpoint
//         contract.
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
import type { MissionBudgets, EffectClass, TransportOutcome, EffectState, CheckpointReference } from "@o-harness/core";
import { MissionJournal, ElementaryEffectCoordinator } from "@o-harness/core";

/** Structured result of the pre-dispatch durable commit. */
export type DurableCommitResult =
  | { ok: true; dispatchKey: string }
  | { ok: false; reason: string };

/**
 * The hook the ExecutionAdapter calls per elementary dispatch. Defined here
 * (not in the adapter) so the adapter keeps zero dependency on the journal.
 * The lifecycle methods (openMission/closeMission/checkpointCognitive/
 * commitPreActivityBudget) are OPTIONAL seams consumed by the chat runtime
 * (W02/W03/W06); the ExecutionAdapter itself only ever calls
 * commitElementary/settleTransport.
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
     *  failure carries cause + whether the effect may have been applied.
     *  W04: the cause is persisted SANITIZED + STRUCTURED, never crammed
     *  into the verificationLevel string. */
    detail?: { cause?: string; effectMayBeApplied?: boolean };
  }): void;
  /** W02: open the mission BEFORE the first cognitive activity. Optional —
   *  the runtime calls it when present (dev harnesses only). */
  openMission?(): void;
  /** W02/W05: terminal close, preserving unresolved effects. Optional. */
  closeMission?(terminalReason: string): void;
  /** W06: persist a cognitive checkpoint at a turn boundary. Optional. */
  checkpointCognitive?(input: {
    turnCount: number;
    turnsCompleted: number;
    observations?: CheckpointReference[];
    remainingWork?: { pendingIntents: string[]; openDirectives: number };
  }): void;
  /** W03: pre-commit the cognitive (non-dispatch) budget BEFORE an activity
   *  consumes it. Optional. */
  commitPreActivityBudget?(activity: string): void;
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
  /** W02 (REV-B-002-03): the ACTUAL run identity, bound at construction.
   *  runId = the real run identifier; deadlineAt = the REAL absolute
   *  deadline of the run; contextHash = the hash of the ACTUAL compiled
   *  context snapshot. All three are REQUIRED — there is no synthetic
   *  fallback, and the constructor refuses to build a kernel without them. */
  runId: string;
  deadlineAt: number;
  contextHash: string;
  /** Live budget snapshot provided by the runtime at commit time. */
  budgets: () => DurableBudgetSnapshot;
  /** Journal authority provider (operator-driven recovery, B001-LOCK-01). */
  authorityFor?: (missionId: string, operatorId?: string) => boolean;
  /** Test seam (B002-INT-03): injected into the journal so an integration
   *  test can simulate a durable fsync failure (fail-closed, zero effects). */
  failPoint?: (op: string) => void;
  /** development_only activation guard: the runtime must declare itself. */
  developmentOnly?: boolean;
  /** INT-09R: an EXTERNALLY OWNED shared writer journal (concurrent
   *  missions sharing ONE writer). When provided, the kernel uses it
   *  instead of constructing its own per-stateDir journal; the caller owns
   *  open/close. */
  sharedJournal?: MissionJournal;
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

/** W04: sanitize a diagnostic for durable persistence — control characters
 *  are replaced (never trusted into the journal), length is capped. */
function sanitizeDiagnostic(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length === 0) return undefined;
  let out = "";
  for (const ch of value) {
    const c = ch.codePointAt(0)!;
    out += (c >= 32 && c !== 127) ? ch : "?";
  }
  return out.slice(0, 256);
}

/**
 * DurableKernel: owns the MissionJournal + ElementaryEffectCoordinator for
 * ONE mission and exposes the DurableBoundaryHook consumed by the
 * ExecutionAdapter. Constructed ONLY by an explicit opt-in host (dev).
 */
export class DurableKernel implements DurableBoundaryHook {
  readonly #journal: MissionJournal;
  readonly #ownsJournal: boolean;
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
    // W02: the ACTUAL run identity is MANDATORY. A kernel without a real
    // runId/deadlineAt/contextHash cannot exist — synthetic mission
    // metadata is rejected at construction (fail closed).
    if (typeof options.runId !== "string" || options.runId.length === 0) {
      throw new Error("B002-W02: DurableKernel requires the ACTUAL runId (no synthetic fallback)");
    }
    if (!Number.isFinite(options.deadlineAt) || options.deadlineAt <= 0) {
      throw new Error("B002-W02: DurableKernel requires the ACTUAL absolute deadlineAt (> 0)");
    }
    if (typeof options.contextHash !== "string" || options.contextHash.length === 0) {
      throw new Error("B002-W02: DurableKernel requires the ACTUAL contextHash (no synthetic fallback)");
    }
    this.#options = options;
    const journalOpts: { authorityFor?: (missionId: string, operatorId?: string) => boolean; failPoint?: (op: string) => void } = {};
    if (options.authorityFor) journalOpts.authorityFor = options.authorityFor;
    if (options.failPoint) journalOpts.failPoint = options.failPoint;
    if (options.sharedJournal) {
      // Shared-writer seam (INT-09R): the journal is externally owned/opened.
      this.#journal = options.sharedJournal;
      this.#ownsJournal = false;
    } else {
      this.#journal = new MissionJournal(options.stateDir, Object.keys(journalOpts).length > 0 ? journalOpts : undefined);
      this.#ownsJournal = true;
    }
    this.#coordinator = new ElementaryEffectCoordinator(this.#journal);
  }

  /** W02: open the journal + the mission record with the BOUND identity.
   *  The host MUST call this BEFORE the first cognitive activity. Idempotent:
   *  a self-owned journal is opened exactly ONCE per kernel (a second open()
   *  would throw JournalWriteError); a shared journal is opened by its
   *  owner. Throws on failure (fail closed — the caller decides, no silent
   *  fallback path exists). */
  openMission(): void {
    if (this.#missionReady) return;
    if (this.#ownsJournal) this.#journal.open();
    const existing = this.#journal.state(this.#options.missionId);
    if (!existing) {
      this.#journal.openMission({
        missionId: this.#options.missionId,
        sessionId: this.#options.sessionId,
        principalId: this.#options.principalId,
        runId: this.#options.runId,
        deadlineAt: this.#options.deadlineAt,
        contextHash: this.#options.contextHash,
      });
    }
    this.#missionReady = true;
  }

  get journal(): MissionJournal { return this.#journal; }
  get coordinator(): ElementaryEffectCoordinator { return this.#coordinator; }

  /** W02: the BOUND identity (read-only view for hosts/tests). */
  get identity(): { runId: string; deadlineAt: number; contextHash: string } {
    return { runId: this.#options.runId, deadlineAt: this.#options.deadlineAt, contextHash: this.#options.contextHash };
  }

  /** Record a stagnation episode observed by the kernel (B002-INT-03: the
   *  stagnation dimension is a REAL kernel state, persisted with budgets). */
  noteStagnationEpisode(): void { this.#stagnationEpisodes++; }

  /** W03: a FAILURE/RECOVERY episode — persisted durably: the stagnation
   *  dimension carries it across a restart, unlike a pure in-memory tally. */
  noteFailureEpisode(): void {
    this.#stagnationEpisodes++;
    this.#requireMission();
    this.#journal.commitBudget({ missionId: this.#options.missionId, budgets: this.budgetsNow() });
  }

  /** W03: PRE-commit the cognitive (NON-dispatch) budget BEFORE a cognitive
   *  activity (plan/observe/decide/recover) consumes it. The durable record
   *  carries NO dispatchKey — a restart can never hand the budget back.
   *  Throws on journal failure (fail closed: the activity must not start). */
  commitPreActivityBudget(activity: string): void {
    this.#requireMission();
    this.#journal.commitBudget({ missionId: this.#options.missionId, budgets: this.budgetsNow() });
  }

  /** W03: the planner-interruption predicate against the BOUND deadline.
   *  A true result means the run's ACTUAL deadline has elapsed — the
   *  planner must stop, and no new dispatch can pass the journal's RC-3
   *  deadline check. */
  plannerDeadlineExceeded(): boolean {
    return Date.now() > this.#options.deadlineAt;
  }

  /** W06: persist a cognitive checkpoint (objective reference, observation
   *  refs, cognitive progress, remaining work + budgets) at a turn boundary.
   *  Throws on journal failure (fail closed for the checkpoint consumer). */
  checkpointCognitive(input: {
    turnCount: number;
    turnsCompleted: number;
    observations?: CheckpointReference[];
    remainingWork?: { pendingIntents: string[]; openDirectives: number };
  }): void {
    this.#requireMission();
    const m = this.#journal.state(this.#options.missionId);
    // remainingWork is DERIVED from the durable dispatch records: the
    // unsettled intents ARE the remaining work — never planner-asserted
    // when the host does not supply its own view.
    const pendingIntents = m
      ? [...m.dispatches.values()].filter((d) => !d.effectSettled).map((d) => d.dispatchKey)
      : [];
    const remainingWork = input.remainingWork ?? { pendingIntents, openDirectives: 0 };
    this.#journal.checkpoint({
      missionId: this.#options.missionId,
      goalRef: { sessionId: this.#options.sessionId, turnCount: input.turnCount },
      progress: { turnsCompleted: input.turnsCompleted, lastObservedAt: Date.now() },
      budgets: this.budgetsNow(),
      remainingWork,
      deadlineAt: this.#options.deadlineAt,
    });
  }

  #requireMission(): void {
    if (!this.#missionReady) {
      throw new Error("B002-W02: mission not opened — the host must call openMission() before the first cognitive activity");
    }
  }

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
      this.#requireMission();
      const dispatchKey = ElementaryEffectCoordinator.dispatchKeyFor(this.#options.missionId, input.step, input.elemIndex);
      const state = this.#journal.state(this.#options.missionId);
      // Duplicate key (resumption): the coordinator semantics say already
      // registered => refuse re-dispatch (F04), never rename/replay.
      const existing = state?.dispatches.get(dispatchKey);
      if (existing) return { ok: false, reason: "already_registered:" + dispatchKey };
      // W05: a GENUINELY UNCERTAIN dispatch blocks ANY new non-idempotent
      // dispatch — under ANY key. Uncertain = an unsettled intent (crash
      // before settlement) or a transport error/timeout/unknown outcome
      // without effect settlement. A transport-ACKNOWLEDGED (ok) but
      // effect-unverified dispatch is DISTINGUISHED and does not block:
      // the effect is likely applied and the duplicate-key guard covers
      // replay; the refusal reason names the distinction for evidence.
      if (state && input.effectClass !== "idempotent") {
        const uncertain = [...state.dispatches.values()].filter(
          (d) => !d.effectSettled && !(d.transportSettled && d.transportOutcome === "ok"),
        );
        if (uncertain.length > 0) {
          const kind = uncertain.every((b) => b.transportSettled && b.transportOutcome !== "ok")
            ? "transport_failed"
            : "unsettled_intent";
          return { ok: false, reason: "unresolved_effect_blocks_dispatch:" + kind + ":" + uncertain[0].dispatchKey };
        }
      }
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
    const cause = sanitizeDiagnostic(input.detail?.cause);
    // W04: structured transport persistence (B002-INT-01): the outcome AND
    // its sanitized structured cause are written TOGETHER so a recovered
    // mission can reconcile. V1 semantics preserved EXACTLY —
    // verificationLevel stays "gateway-v1"; the structured diagnostic
    // rides as extra payload fields on dispatch_settled.
    this.#journal.dispatchSettled({
      missionId: this.#options.missionId,
      dispatchKey: input.dispatchKey,
      transportOutcome: input.outcome,
      verificationLevel: "gateway-v1",
      ...(cause !== undefined ? { cause } : {}),
      ...(input.detail?.effectMayBeApplied !== undefined ? { effectMayBeApplied: input.detail.effectMayBeApplied } : {}),
    });
    // W04: effect settlement ONLY from trusted evidence. On THIS gateway
    // path the sole trustworthy evidence is an idempotent-class dispatch
    // with a transport-acknowledged ok (a pure read: transport success IS
    // the effect evidence). Everything else stays unsettled — the mission
    // goes UNRESOLVED and constrains further execution (B002-INT-04).
    if (input.outcome === "ok") {
      const d = this.#journal.state(this.#options.missionId)?.dispatches.get(input.dispatchKey);
      if (d && d.effectClass === "idempotent" && !d.effectSettled) {
        try {
          this.#journal.effectSettled({
            missionId: this.#options.missionId,
            dispatchKey: input.dispatchKey,
            effectState: "applied" satisfies EffectState,
            verifiedBy: "gateway-transport-ack-idempotent",
          });
        } catch { /* settlement failure must not mask the transport result */ }
      }
    }
  }

  /** W05: terminal closure preserving unresolved effects. An UNCERTAIN
   *  dispatch (unsettled intent or failed/unknown transport without effect
   *  settlement) is quarantined BEFORE the close so the terminal lifecycle
   *  can never conceal it (durable reason: effect_unknown). Acknowledged-
   *  but-unverified dispatches are DISTINGUISHED and close normally. */
  closeMission(terminalReason: string): void {
    try {
      const m = this.#journal.state(this.#options.missionId);
      if (m) {
        // Quarantine-worthy uncertain dispatches:
        //  - transport settled with a NON-OK outcome and no effect settlement
        //    (the effect MAY have been applied — genuine uncertainty); or
        //  - a crash-flagged (UNRESOLVED/QUARANTINED) mission whose dispatch
        //    never reached transport settlement.
        // A RUNNING mission whose intent never reached transport is NOT
        // quarantined here: recovery views already surface unsettled intents
        // (RC-2), and the raw records survive any terminal lifecycle.
        const crashFlagged = m.status === "UNRESOLVED" || m.status === "QUARANTINED";
        const uncertain = [...m.dispatches.values()].filter(
          (d) => !d.effectSettled && !(d.transportSettled && d.transportOutcome === "ok") &&
            (d.transportSettled ? true : crashFlagged),
        );
        if (uncertain.length > 0) {
          try {
            this.#journal.quarantine({ missionId: this.#options.missionId, reason: "effect_unknown", dispatchKey: uncertain[0].dispatchKey });
          } catch { /* quarantine failure must not block the terminal close */ }
        }
      }
      this.#journal.closeMission({ missionId: this.#options.missionId, terminalReason });
    } catch { /* F06: no claim */ }
  }

  close(): void {
    if (!this.#ownsJournal) return; // shared writer: the owner closes it
    try { this.#journal.close(); } catch { /* best effort */ }
  }
}