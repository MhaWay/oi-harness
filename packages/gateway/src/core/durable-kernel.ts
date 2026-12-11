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
import { MissionJournal, ElementaryEffectCoordinator, dispatchIsUncertain, stableHash } from "@o-harness/core";

/** Structured result of the pre-dispatch durable commit. */
export type DurableCommitResult =
  | { ok: true; dispatchKey: string }
  | { ok: false; reason: string };

/** B002-F01 (REV-B-002-06): the AUTHORITATIVE identity bound to a mission
 *  at openMission. PER-INVOCATION binding: the host runtime hands the
 *  invocation's actual authenticated principal; the returned identity is
 *  shared by the mission record, the runtime, the ExecutionContext and the
 *  Control Kernel — ONE identity, ONE absolute deadline, no divergent
 *  clocks and no static shared-hook artifact. */
export interface DurableBoundIdentity {
  /** B002-F01-R (REV-B-002-07): the mission this identity is bound to —
   *  the runtime threads it through the ExecutionContext/LoopContext so
   *  ONE identity (mission / runtime / loop) is observable per invocation. */
  missionId: string;
  principalId: string;
  runId: string;
  deadlineAt: number;
  contextHash: string;
  sessionId: string;
}

/**
 * The hook the ExecutionAdapter calls per elementary dispatch. Defined here
 * (not in the adapter) so the adapter keeps zero dependency on the journal.
 * The lifecycle methods (openMission/closeMission/checkpointCognitive/
 * commitPreActivityBudget) are OPTIONAL seams consumed by the chat runtime
 * (W02/W03/W06); the ExecutionAdapter itself only ever calls
 * commitElementary/settleTransport.
 * B002-R01: ANY host binding this hook MUST supply the FULL lifecycle set.
 * requireFullDurableHook() validates a candidate hook at BINDING time and
 * throws on a partial hook, so the chat runtime can never run over a
 * half-durable seam (fail-closed: no silent dev fallback).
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
   *  the runtime calls it when present (dev harnesses only).
   *  B002-F01 (REV-B-002-06): PER-INVOCATION identity binding — the caller
   *  may hand the invocation's ACTUAL authenticated principal; the bound
   *  identity is RETURNED and is AUTHORITATIVE for the whole run.
   *  B002-F01-R2 (REV-B-002-08): the binding ALSO carries the invocation's
   *  REAL sessionId — the mission may NEVER run (and record checkpoints)
   *  under a session different from the one it actually executes in; an
   *  INCOMPATIBLE session is REFUSED before any cognitive activity. */
  openMission?(identity?: { principalId?: string; sessionId?: string }): DurableBoundIdentity;
  /** W02/W05: terminal close, preserving unresolved effects. Optional. */
  closeMission?(terminalReason: string): void;
  /** W06: persist a cognitive checkpoint at a turn boundary. Optional. */
  checkpointCognitive?(input: {
    turnCount: number;
    turnsCompleted: number;
    observations?: CheckpointReference[];
    remainingWork?: { pendingIntents: string[]; openDirectives: number };
  }): void;
  /** B002-F03 (REV-B-002-06): authority RE-CHECK inside the durable
   *  boundary — called by the adapter AFTER the write-ahead intent is
   *  persisted and BEFORE the transport is invoked. { ok: false } => the
   *  adapter MUST refuse the dispatch (zero transport invocations) and the
   *  refusal is durably recorded through refuseElementary. */
  recheckAuthority?(input: { dispatchKey: string; toolName: string }): DurableCommitResult;
  /** B002-F03: persist a structured REFUSAL for an already-committed intent
   *  whose transport was NEVER invoked: transport settlement (error +
   *  structured cause + provably NOT applied) + effect settlement not_applied
   *  with trusted verifiedBy evidence. The refusal is never silent, never
   *  simulated as applied and never concealed as uncertain. */
  refuseElementary?(input: { dispatchKey: string; reason: string }): void;
  /** W03: pre-commit the cognitive (non-dispatch) budget BEFORE an activity
   *  consumes it. Optional. */
  commitPreActivityBudget?(activity: string): void;
  /** B002-R03 (REV-B-002-05): the planner-interruption predicate. When a hook
   *  is bound, the planner MUST consult THIS predicate (journal-persisted
   *  deadline) instead of a private wall-clock comparison. */
  plannerDeadlineExceeded?(): boolean;
  /** B002-R03 (REV-B-002-05): durable failure/recovery-episode recording.
   *  The runtime MUST record observe() failure verdicts through this seam so
   *  the stagnation dimension survives restarts. */
  noteFailureEpisode?(): void;
}

/** B002-R01: the FULL lifecycle a host MUST supply when it binds the hook.
 *  A partial hook (missing ANY lifecycle method — including the R03
 *  plannerDeadlineExceeded/noteFailureEpisode seams) is REFUSED at binding
 *  time by the host runtime (chat.ts) — fail-closed, no silent dev fallback.
 *  B002-R03 (REV-B-002-05) / INT-12: the lifecycle methods are no longer
 *  optional seams — requireFullDurableHook enforces the FULL set. */
export const FULL_DURABLE_LIFECYCLE = [
  "openMission",
  "closeMission",
  "checkpointCognitive",
  "commitPreActivityBudget",
  "plannerDeadlineExceeded",
  "noteFailureEpisode",
  // B002-F03-R (REV-B-002-07): the post-intent authority re-check and its
  // durable refusal recording are MANDATORY lifecycle members — a half-
  // durable boundary can never silently skip the live re-check window.
  "recheckAuthority",
  "refuseElementary",
] as const;

/** Validate a candidate hook at BINDING time (R01): throws a structured
 *  error listing the missing lifecycle methods when a partial hook is
 *  supplied. The host runtime calls this BEFORE opening the mission so a
 *  partial seam can never start a cognitive activity. */
export function requireFullDurableHook(hook: DurableBoundaryHook): void {
  const missing = FULL_DURABLE_LIFECYCLE.filter((m) => typeof (hook as any)[m] !== "function");
  if (missing.length > 0) {
    throw new Error(
      "B002-R01: durableHook is PARTIAL — missing lifecycle method(s) " + missing.join(", ") +
      "; a half-durable seam is refused at binding time (fail-closed, no fallback).",
    );
  }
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

/** B002-F04-R (REV-B-002-07): the SINGLE content hash for the durable
 *  references lives in the CORE journal module — the journal ENFORCES
 *  reference integrity with it (validateLine + applyLine). The kernel
 *  RE-EXPORTS it: no second algorithm can ever diverge from the enforced
 *  one (the runtime's durable observation refs and the write-ahead intent
 *  args identity keep using THIS function via the re-export). */
export { stableHash };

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

/** B002-R02 (REV-B-002-05): the persisted `opened` record must match the
 *  identity the kernel was BOUND to. A pre-existing mission with ANY
 *  mismatched identity field, or a terminal/recovered/inconsistent status,
 *  is REFUSED: an incompatible or terminal/inconsistent mission is never
 *  silently re-used for the current run.
 *  GPT criterion: "La deadline assoluta della stessa missione non può essere
 *  estesa implicitamente attraverso la costruzione di un nuovo kernel."
 *  => deadlineAt IS compared: a new kernel constructing with a DIFFERENT
 *  deadline cannot silently extend the same mission's absolute deadline.
 *  => JOURNAL_INCONSISTENT is explicitly excluded (fail closed): a mission
 *  whose fold has been poisoned must never be re-opened by a new kernel.  */
function validateMissionIdentityBinding(m: NonNullable<ReturnType<MissionJournal["state"]>>, o: DurableKernelOptions): void {
  if (m.status === "JOURNAL_INCONSISTENT") {
    throw new Error(
      "B002-R02: mission " + o.missionId + " is JOURNAL_INCONSISTENT — a fold-poisoned mission is never re-opened (fail closed)",
    );
  }
  const mismatches: string[] = [];
  if (m.sessionId !== o.sessionId) mismatches.push("sessionId");
  if (m.principalId !== o.principalId) mismatches.push("principalId");
  if (m.runId !== o.runId) mismatches.push("runId");
  if (m.contextHash !== o.contextHash) mismatches.push("contextHash");
  // GPT R02: deadlineAt IS compared — the absolute deadline of a mission must
  // not be implicitly extended by constructing a new kernel with a different
  // value. A mismatch means the caller is attempting to re-use a mission with
  // a different run window; refuse it.
  if (m.deadlineAt !== undefined && m.deadlineAt !== o.deadlineAt) {
    mismatches.push("deadlineAt (existing=" + m.deadlineAt + ", requested=" + o.deadlineAt + ")");
  }
  if (mismatches.length > 0) {
    throw new Error(
      "B002-R02: mission " + o.missionId + " exists with a DIFFERENT bound identity (" + mismatches.join(", ") +
      ") — an incompatible mission is never re-used; refuse the open (no implicit identity reuse or deadline extension)",
    );
  }
  if (m.status === "CLOSED" || m.status === "QUARANTINED") {
    throw new Error(
      "B002-R02: mission " + o.missionId + " is " + m.status + " — a terminal mission is never re-used for a new run; refuse the open",
    );
  }
  // UNRESOLVED is NOT terminal — it is the crash-recovered state. The kernel
  // may re-attach to an UNRESOLVED mission; dispatches on existing keys are
  // refused by the already_registered guard (not by openMission).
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
  #journalOpened = false;
  #startedAt = Date.now();
  #stagnationEpisodes = 0;
  /** B002-F02 (REV-B-002-06): REAL Control-Kernel accounting counters —
   *  cognitive activities (steps) and elementary dispatches (toolCalls)
   *  actually accounted by the kernel, committed BEFORE execution. */
  #accountedSteps = 0;
  #accountedToolCalls = 0;
  /** B002-F02-R (REV-B-002-07): the durable elapsed floor — the elapsed
   *  budget last committed by THIS mission. budgetsNow() no longer syncs
   *  internally (the sync happens BEFORE every increment, in the commit
   *  paths); the floor keeps elapsedBudgetMs monotonic across a restart
   *  even between syncs (a restart can never replenish time — B-N05). */
  #durableElapsedFloor = 0;
  /** B002-F01: the identity bound at the LAST openMission (per invocation). */
  #boundIdentity: DurableBoundIdentity | undefined;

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
   *  would throw JournalWriteError); a shared journal is opened by its owner.
   *  B002-R02: a pre-existing mission record is validated against the bound
   *  identity (and refused when terminal) BEFORE reuse; identity mismatch or
   *  terminal status throws (fail closed — no implicit identity reuse).
   *  Throws on failure (fail closed — the caller decides, no silent
   *  fallback path exists). */
  openMission(identity?: { principalId?: string; sessionId?: string }): DurableBoundIdentity {
    // B002-R02 (REV-B-002-05): journal open is idempotent (guarded by
    // #journalOpened, NOT by #missionReady — the journal is a resource,
    // not a guarantee). Validation ALWAYS runs on every call: GPT criterion
    // "una garanzia dichiarata deve essere imposta dall'architettura".
    if (this.#ownsJournal && !this.#journalOpened) {
      this.#journal.open();
      this.#journalOpened = true;
    }
    const existing = this.#journal.state(this.#options.missionId);
    // B002-F01-R (REV-B-002-07): the persisted mission identity is a
    // CONSTRAINT ON THE AUTHENTICATED IDENTITY OF THE EXECUTION — NOT an
    // authorization to operate with the mission's privileges (GPT: "Non
    // interpretare l'identità persistita come autorizzazione..."). The
    // invocation hands its ACTUAL authenticated principal; when ABSENT the
    // construction principal stands. A principal INCOMPATIBLE with an
    // existing mission is REFUSED at re-attach (no substitution, no
    // rebinding, zero inference/dispatch under an impostor identity).
    const claimed = identity?.principalId;
    const effPrincipal = (typeof claimed === "string" && claimed.length > 0) ? claimed : this.#options.principalId;
    // B002-F01-R2 (REV-B-002-08): the binding ALSO carries the invocation's
    // REAL sessionId — the mission may NEVER run (and record checkpoints)
    // under a session different from the one it actually executes in. At
    // FIRST OPEN the invocation's real session is CLAIMED; at RE-ATTACH an
    // INCOMPATIBLE session is REFUSED here, before any cognitive activity.
    const claimedSession = identity?.sessionId;
    const effSessionId = (typeof claimedSession === "string" && claimedSession.length > 0) ? claimedSession : this.#options.sessionId;
    if (!existing) {
      this.#journal.openMission({
        missionId: this.#options.missionId,
        sessionId: effSessionId,
        principalId: effPrincipal,
        runId: this.#options.runId,
        deadlineAt: this.#options.deadlineAt,
        contextHash: this.#options.contextHash,
      });
      this.#missionReady = true;
      this.#boundIdentity = { missionId: this.#options.missionId, principalId: effPrincipal, runId: this.#options.runId, deadlineAt: this.#options.deadlineAt, contextHash: this.#options.contextHash, sessionId: effSessionId };
      return this.#boundIdentity;
    }
    // Re-attach: the EFFECTIVE (authenticated) principal is validated
    // against the persisted binding — an impostor principal is refused
    // (B002-F01-R: mismatch => refusal; the persisted identity constrains
    // the authenticated identity, it never grants its privileges).
    validateMissionIdentityBinding(existing, { ...this.#options, principalId: effPrincipal, sessionId: effSessionId });
    this.#missionReady = true;
    // The BOUND deadline is the PERSISTED one: a re-attach can never extend
    // or replace the mission's absolute deadline (R02).
    this.#boundIdentity = { missionId: this.#options.missionId, principalId: effPrincipal, runId: this.#options.runId, deadlineAt: existing.deadlineAt ?? this.#options.deadlineAt, contextHash: this.#options.contextHash, sessionId: effSessionId };
    return this.#boundIdentity;
  }

  get journal(): MissionJournal { return this.#journal; }
  get coordinator(): ElementaryEffectCoordinator { return this.#coordinator; }

  /** W02/F01: the BOUND identity (read-only view for hosts/tests). After a
   *  per-invocation openMission this is the EFFECTIVE bound identity (the
   *  invocation principal + the PERSISTED deadline). */
  get identity(): { missionId: string; principalId: string; runId: string; deadlineAt: number; contextHash: string } {
    return {
      missionId: this.#options.missionId,
      principalId: this.#boundIdentity?.principalId ?? this.#options.principalId,
      runId: this.#boundIdentity?.runId ?? this.#options.runId,
      deadlineAt: this.#boundIdentity?.deadlineAt ?? this.#options.deadlineAt,
      contextHash: this.#boundIdentity?.contextHash ?? this.#options.contextHash,
    };
  }

  /** Record a stagnation episode observed by the kernel (B002-INT-03: the
   *  stagnation dimension is a REAL kernel state, persisted with budgets).
   *  B002-R03: the counter is REBUILT from the durable budgets on mission
   *  open so a restart never resets it to zero. */
  noteStagnationEpisode(): void {
    this.#syncStagnationFromJournal();
    this.#floorFromSnapshot("stagnation");
    this.#stagnationEpisodes++;
  }

  /** W03: a FAILURE/RECOVERY episode — persisted durably: the stagnation
   *  dimension carries it across a restart, unlike a pure in-memory tally. */
  noteFailureEpisode(): void {
    this.#syncStagnationFromJournal();
    this.#floorFromSnapshot("stagnation");
    this.#stagnationEpisodes++;
    this.#requireMission();
    this.#journal.commitBudget({ missionId: this.#options.missionId, budgets: this.budgetsNow() });
  }

  /** B002-R03/F02: derive the durable counters from the budget records the
   *  fold already reconstructed (committedBudgets), so NO counter is lost
   *  or replenished across a restart: stagnation, the kernel's accounted
   *  steps and the accounted tool calls are all floored at the durable
   *  state (a restart can never hand budget back — B-N05). */
  #syncStagnationFromJournal(): void {
    let m: ReturnType<MissionJournal["state"]>;
    try { m = this.#journal.state(this.#options.missionId); } catch { return; }
    if (!m) return;
    const durable = m.committedBudgets;
    if (Number.isSafeInteger(durable.stagnationEpisodes) && durable.stagnationEpisodes > this.#stagnationEpisodes) {
      this.#stagnationEpisodes = durable.stagnationEpisodes;
    }
    if (Number.isSafeInteger(durable.stepsConsumed) && durable.stepsConsumed > this.#accountedSteps) {
      this.#accountedSteps = durable.stepsConsumed;
    }
    if (Number.isSafeInteger(durable.toolCallsConsumed) && durable.toolCallsConsumed > this.#accountedToolCalls) {
      this.#accountedToolCalls = durable.toolCallsConsumed;
    }
    // B002-F02-R: the elapsed floor tracks the durable elapsed budget (the
    // monotonicity rule compares elapsedBudgetMs too — a rebuild can never
    // hand time back).
    if (Number.isSafeInteger(durable.elapsedBudgetMs) && durable.elapsedBudgetMs > this.#durableElapsedFloor) {
      this.#durableElapsedFloor = durable.elapsedBudgetMs;
    }
  }

  /** B002-F02-R1 (REV-B-002-08): the EXTERNAL SNAPSHOT floor is applied
   *  BEFORE the increment: the budgets() snapshot represents the consumption
   *  BEFORE the new activity (contract: it NEVER includes the imminent
   *  activity — no double counting). The increment becomes
   *  max(local, durable, snapshot) + 1 — a snapshot HIGHER than the durable
   *  state can no longer be absorbed by the later Math.max() in budgetsNow().
   *  The same semantics apply to the elementary (tool-call) consumption and
   *  to the stagnation episodes. */
  #floorFromSnapshot(kind: "steps" | "toolCalls" | "stagnation"): void {
    const snap = this.#options.budgets();
    const v = kind === "steps" ? snap.stepsConsumed : kind === "toolCalls" ? snap.toolCallsConsumed : snap.stagnationEpisodes;
    if (!Number.isSafeInteger(v)) return;
    if (kind === "steps") { if (v > this.#accountedSteps) this.#accountedSteps = v; }
    else if (kind === "toolCalls") { if (v > this.#accountedToolCalls) this.#accountedToolCalls = v; }
    else { if (v > this.#stagnationEpisodes) this.#stagnationEpisodes = v; }
  }

  /** W03: PRE-commit the cognitive (NON-dispatch) budget BEFORE a cognitive
   *  activity (plan/observe/decide/recover) consumes it. The durable record
   *  carries NO dispatchKey — a restart can never hand the budget back.
   *  B002-R03: the REAL activity label is persisted IN the durable budget
   *  record, so the evidence shows WHICH cognitive activity pre-committed.
   *  Throws on journal failure (fail closed: the activity must not start). */
  commitPreActivityBudget(activity: string): void {
    this.#requireMission();
    if (typeof activity !== "string" || activity.length === 0) {
      throw new Error("B002-R03: commitPreActivityBudget requires the REAL activity label");
    }
    // B002-F02-R (REV-B-002-07): REAL Control-Kernel accounting — the
    // durable state is synced BEFORE the increment, so the FIRST increment
    // after a rebuild carries the durable consumed value (the increment is
    // NEVER swallowed by the durable floor); the durable record carries the
    // ACTUAL consumed value, never a constant external snapshot alone.
    this.#syncStagnationFromJournal();
    this.#floorFromSnapshot("steps");
    this.#accountedSteps++;
    this.#journal.commitBudget({ missionId: this.#options.missionId, budgets: this.budgetsNow(), activity });
  }

  /** W03/R03: the planner-interruption predicate against the PERSISTED
   *  deadline. B002-R03 (REV-B-002-05): the predicate reads the ACTUAL
   *  `deadlineAt` from the journal's folded mission state (the durable
   *  record), falling back to the bound options only when no mission record
   *  exists yet. The planner can no longer extend or ignore the mission's
   *  absolute deadline with a private wall-clock comparison. */
  plannerDeadlineExceeded(): boolean {
    let persisted: number | undefined;
    try {
      persisted = this.#journal.state(this.#options.missionId)?.deadlineAt;
    } catch { /* journal not readable yet — fall back to the bound value */ }
    const effective = typeof persisted === "number" && Number.isFinite(persisted)
      ? persisted
      : this.#options.deadlineAt;
    return Date.now() > effective;
  }

  /** W06: persist a cognitive checkpoint (objective reference, observation
   *  refs, cognitive progress, remaining work + budgets) at a turn boundary.
   *  B002-R05/R06: openDirectives is passed ONLY when the host has a REAL
   *  view — absent runtime data is NEVER persisted as an assumed 0. The
   *  observation references are passed through to the durable record.
   *  Throws on journal failure (fail closed for the checkpoint consumer). */
  checkpointCognitive(input: {
    turnCount: number;
    turnsCompleted: number;
    observations?: CheckpointReference[];
    remainingWork?: { pendingIntents: string[]; openDirectives: number };
  }): void {
    this.#requireMission();
    // B002-F02-R: sync BEFORE the checkpoint budgets are read (the durable
    // floor keeps every dimension monotonic across a rebuild).
    this.#syncStagnationFromJournal();
    const m = this.#journal.state(this.#options.missionId);
    // remainingWork is DERIVED from the durable dispatch records: the
    // unsettled intents ARE the remaining work — never planner-asserted
    // when the host does not supply its own view.
    const pendingIntents = m
      ? [...m.dispatches.values()].filter((d) => !d.effectSettled).map((d) => d.dispatchKey)
      : [];
    const remainingWork: { pendingIntents: string[]; openDirectives?: number } =
      input.remainingWork ?? { pendingIntents };
    this.#journal.checkpoint({
      missionId: this.#options.missionId,
      // B002-F01-R2 (REV-B-002-09): the checkpoint goalRef carries the
      // BOUND (validated) session — NEVER the construction session: the
      // mission records checkpoints under the session it ACTUALLY runs in.
      goalRef: { sessionId: this.#boundIdentity!.sessionId, turnCount: input.turnCount },
      progress: { turnsCompleted: input.turnsCompleted, lastObservedAt: Date.now() },
      budgets: this.budgetsNow(),
      remainingWork,
      deadlineAt: this.#options.deadlineAt,
      ...(input.observations !== undefined ? { observations: input.observations } : {}),
    });
  }

  #requireMission(): void {
    if (!this.#missionReady) {
      throw new Error("B002-W02: mission not opened — the host must call openMission() before the first cognitive activity");
    }
  }

  private budgetsNow(): MissionBudgets {
    // B002-F02-R (REV-B-002-07): NO internal sync here — the sync happens
    // BEFORE every increment (commitPreActivityBudget / commitElementary /
    // noteFailureEpisode), so the FIRST increment after a rebuild carries
    // the durable consumed value. The elapsed dimension carries the
    // durable floor (a restart can never replenish time — B-N05).
    const snap = this.#options.budgets();
    return {
      stepsConsumed: Math.max(snap.stepsConsumed, this.#accountedSteps),
      toolCallsConsumed: Math.max(snap.toolCallsConsumed, this.#accountedToolCalls),
      elapsedBudgetMs: Math.max(snap.elapsedBudgetMs, Date.now() - this.#startedAt, this.#durableElapsedFloor),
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
      // before settlement) or a transport error/timeout/unknown outcome without
      // effect settlement. A transport-ACKNOWLEDGED (ok) but effect-unverified
      // dispatch is DISTINGUISHED and does not block: the effect is likely
      // applied and the duplicate-key guard covers replay; the refusal reason
      // names the distinction for evidence.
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
      // B002-F02-R (REV-B-002-07): REAL accounting — the durable state is
      // synced BEFORE the increment (the first increment after a rebuild
      // carries the durable consumed value); the elementary dispatch is
      // charged to the kernel tool-call counter BEFORE execution (the
      // budget is pre-committed with the ACTUAL consumed value; B-N05:
      // never handed back on failure).
      this.#syncStagnationFromJournal();
      this.#floorFromSnapshot("toolCalls");
      this.#accountedToolCalls++;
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

  /** B002-F03 (REV-B-002-06): authority RE-CHECK inside the durable
   *  boundary — AFTER the write-ahead intent is persisted and BEFORE the
   *  transport is invoked. A revocation in this window refuses the dispatch:
   *  zero transport invocations, structured refusal, durable state coherent
   *  (the provable not_applied is settled — never simulated as applied,
   *  never concealed as uncertain). */
  recheckAuthority(input: { dispatchKey: string; toolName: string }): DurableCommitResult {
    try {
      this.#requireMission();
      const m = this.#journal.state(this.#options.missionId);
      if (!m) return { ok: false, reason: "mission_state_unavailable" };
      if (m.status === "CLOSED" || m.status === "QUARANTINED" || m.status === "JOURNAL_INCONSISTENT") {
        return { ok: false, reason: "mission_not_live:" + m.status };
      }
      const d = m.dispatches.get(input.dispatchKey);
      if (!d) return { ok: false, reason: "intent_missing:" + input.dispatchKey };
      if (d.transportSettled) return { ok: false, reason: "already_settled:" + input.dispatchKey };
      if (this.#options.authorityFor && !this.#options.authorityFor(this.#options.missionId)) {
        return { ok: false, reason: "authority_revoked" };
      }
      return { ok: true };
    } catch (err) {
      // Fail-closed: the re-check itself failed => the dispatch is refused.
      return { ok: false, reason: "journal_unavailable:" + String(err) };
    }
  }

  /** B002-F03: persist the structured refusal of an already-committed
   *  intent whose transport was NEVER invoked: transport settlement (error +
   *  structured cause + effectMayBeApplied=false — the boundary itself
   *  attests zero invocation) + effect settlement not_applied with trusted
   *  verifiedBy evidence. The mission stays LIVE and coherent: no uncertain
   *  effect is left behind by the refusal itself. */
  refuseElementary(input: { dispatchKey: string; reason: string }): void {
    const cause = sanitizeDiagnostic(input.reason) ?? "refused";
    this.#journal.dispatchSettled({
      missionId: this.#options.missionId,
      dispatchKey: input.dispatchKey,
      transportOutcome: "error",
      verificationLevel: "gateway-v1",
      cause,
      effectMayBeApplied: false,
    });
    this.#journal.effectSettled({
      missionId: this.#options.missionId,
      dispatchKey: input.dispatchKey,
      effectState: "not_applied",
      verifiedBy: "pre-transport-authority-refusal",
    });
  }

  /** W05: terminal closure preserving unresolved effects. An UNCERTAIN
   *  dispatch (unsettled intent OR failed/unknown transport without effect
   *  settlement) QUARANTINES the mission first — the terminal lifecycle must
   *  never conceal it. A quarantined mission may only end through the
   *  operator reconciliation lifecycle (resume -> explicit close), never by
   *  an ordinary terminal close. B002-R05: a quarantine-write failure
   *  PROPAGATES (the close does NOT proceed: quarantine failure must never
   *  be swallowed), and there is NO outer catch-all — journal failures on
   *  the terminal path surface to the caller instead of being silently
   *  claimed as "no claim". JournalWriteError on a refused close propagates. */
  closeMission(terminalReason: string): void {
    const m = this.#journal.state(this.#options.missionId);
    if (m && m.status !== "QUARANTINED") {
      // Quarantine-worthy uncertain dispatches (shared core predicate):
      //  - transport settled with a NON-OK outcome and no effect settlement; or
      //  - an unsettled intent the effect may still belong to.
      const uncertain = [...m.dispatches.values()].filter(dispatchIsUncertain);
      if (uncertain.length > 0) {
        this.#journal.quarantine({ missionId: this.#options.missionId, reason: "effect_unknown", dispatchKey: uncertain[0].dispatchKey });
      }
    }
    // The writer's own closeMission applies the shared invariant over the
    // folded state: a refused close over a still-uncertain dispatch throws
    // (no durable closed line) instead of being swallowed.
    this.#journal.closeMission({ missionId: this.#options.missionId, terminalReason });
  }

  close(): void {
    if (!this.#ownsJournal) return; // shared writer: the owner closes it
    try { this.#journal.close(); } catch { /* best effort */ }
  }
}