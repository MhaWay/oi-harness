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
import type {
  MissionBudgets, EffectClass, TransportOutcome, EffectState, CheckpointReference,
  MissionState, OperatorAuthority, OperatorAction, ExecutionOwnershipRegistry,
  ExecutionOwnership, VerificationRef, VerificationEvidence, ContinuationGateInput,
  ContinuationDecision, RecoveryContext, WorkUnitRef, VerifyRefRequest,
  MissionGrantsView, OwnershipExecutionPrecondition, AuthoritativeSnapshot,
  CheckpointPayload, VerifierCancellationToken,
} from "@o-harness/core";
import {
  MissionJournal, ElementaryEffectCoordinator, dispatchIsUncertain, stableHash,
  isDispatchResolvedB003, validateEvidence, validateVerifyRefRequest,
  defaultRemainingWorkBindingCheck, snapshotRevalidationOk,
  CHECKPOINT_MAX_VERSION, AuthorityDeniedError, IllegalTransitionError,
} from "@o-harness/core";
import type { EffectVerifier, VerifyInput } from "./b003-verification.ts";
import { buildVerifierRegistry, resolveVerifier, compatibleSemanticLevel } from "./b003-verification.ts";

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
    /** W03 (REV-B-003-04): the ACTUAL dispatch context the boundary knows —
     *  supplied by the ExecutionAdapter AT THE TRANSPORT BOUNDARY, BEFORE
     *  the write-ahead intent. Consumed by the extended verifyRefProvider
     *  input (VerifyRefRequest) and by the W06 dispatch-grants check.
     *  OPTIONAL for B-002 hooks (absent => conservative fallbacks; the
     *  dispatch stays UNVERIFIABLE when no valid ref can be sourced). */
    deviceId?: string;
    capability?: string;
    target?: string;
    operationId?: string;
    normalizedParamsHash?: string;
    /** W05: the specific remaining-work unit this operation claims to
     *  realize (post-resume mutative binding; absent => the gate HALTs a
     *  post-resume mutative operation — fail closed, never silent
     *  re-execution). */
    claimedWorkUnitId?: string;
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
    /** W05: the durable remaining-work unit lineage (WorkUnitRef[]) the
     *  checkpoint CARRIES — consumed by the continuation gate and by
     *  buildRecoveryContext. */
    workUnits?: WorkUnitRef[];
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
  /** B-003 (§7 / binding condition 1): the chat() BYPASS gate. OPTIONAL
   *  seam (NOT part of FULL_DURABLE_LIFECYCLE — B-002 hooks remain valid
   *  unchanged): chat() consults it BEFORE openMission so a mission whose
   *  PERSISTED state carries durabilityPolicy "b003-v1" can never be
   *  executed by a normal chat() call while UNRESOLVED/QUARANTINED or while
   *  execution ownership is held by another holder. The gate keys off the
   *  MISSION's persisted policy, never the current kernel flag. */
  b003EntryGate?(callerHolderId?: string): { ok: boolean; reason?: string };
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
  /** B-003 (spec §10): explicit opt-in — effect verification + authenticated
   *  operational resume. ABSENT or enabled !== true => the B-003 hot-path
   *  code does NOT execute (B-002 bit-identical). The PER-MISSION
   *  durabilityPolicy (journal-persisted) remains authoritative for the
   *  lifecycle rules even when the kernel flag is disabled
   *  (policy_downgrade FORBIDDEN — binding condition 3). */
  b003?: DurableKernelB003Options;
}

/** B-003 kernel option shape (REV-B-003-03 deliverable 1). */
export interface DurableKernelB003Options {
  /** Opt-in switch; disabled => B-002 identical. */
  enabled?: boolean;
  /** Trusted host authority surface (spec §2.1) — the kernel NEVER
   *  implements IAM; absent/denied => structured refusal, zero writes. */
  operatorAuthority?: OperatorAuthority;
  /** Capability-specific verifiers (spec §2.2); a duplicate capability
   *  binding throws AT CONSTRUCTION (buildVerifierRegistry). */
  verifiers?: EffectVerifier[];
  /** Host-supplied persistent verification inputs at dispatch time
   *  (spec §1.1) — the kernel NEVER synthesizes a verifyRef. W03: the
   *  provider receives the EXTENDED VerifyRefRequest (the ACTUAL dispatch
   *  context: deviceId, capability, target, operationId, normalizedParamsHash)
   *  — the reference is generated AT THE BOUNDARY THAT KNOWS THE ACTUAL
   *  OPERATION, BEFORE the write-ahead intent. Without a valid verifyRef the
   *  dispatch stays UNVERIFIABLE — the toolName-only fallback is for
   *  verifier LOOKUP ONLY, never sufficient proof. */
  verifyRefProvider?: (input: VerifyRefRequest) => VerificationRef | undefined;
  /** W06: the mission's CURRENT grants of the ORIGINAL PRINCIPAL (the
   *  MissionGrantsView-equivalent surface — ACTUALLY CONSUMED, not a mere
   *  implementation detail): check (2) at resume (ORIGINAL-PRINCIPAL
   *  binding), check (3) at dispatch (PRINCIPAL + DEVICE + CAPABILITY +
   *  OPERATION). A generic authorityFor(missionId, operatorId) does NOT
   *  prove (2)/(3). ABSENT => the existing authorityFor seam stands. */
  grantsView?: MissionGrantsView;
  /** Execution-lifetime ownership registry (spec §7.6). DEFAULT: the
   *  module-level singleton (defaultOwnershipRegistry) shared by EVERY
   *  kernel instance and every entry point (binding condition 1). */
  ownershipRegistry?: ExecutionOwnershipRegistry;
  /** Explicit reconcile timeout (ms); default 5000. */
  reconcileTimeoutMs?: number;
  /** C-W03-R (REV-C-001-06): the AUTHORITATIVE mission context for the
   *  runtime's FROZEN PO-11 dispatch-boundary check — the derived binding
   *  of the governed launch + the objective registry port. The adapter's
   *  po11Boundary resolver reads it from the PER-INVOCATION hook and the
   *  check runs for EVERY elementary dispatch. ABSENT => the invocation
   *  carries NO presence-authority context (NON-GOVERNED construction:
   *  legacy chat / rig kernels) => the presence boundary is skipped and
   *  the kernel's OWN B-002/B-003 discipline governs (UNCHANGED). This
   *  is NEVER a bypass for governed launches: the gateway ALWAYS wires
   *  the context at kernel construction (a binding-less governed kernel
   *  FAILS the check's rule 1 — fail closed). */
  po11Context?: DurableKernelPo11Context;
}

/** C-W03-R: the structural PO-11 mission context (the full types live in
 *  presence-contracts / presence-routing; TYPE-ONLY imports — no runtime
 *  cycle). */
export interface DurableKernelPo11Context {
  /** The derived PresenceAuthorityBinding of the governed launch. */
  binding?: import("@o-harness/core").PresenceAuthorityBinding;
  /** The objective the mission binds to (ABSENT => no registry to consult). */
  objectiveId?: string;
  /** The objective runtime port (contributions / verified-effects views). */
  objectiveRuntime?: import("../presence-routing.ts").RoutingObjectivePort;
}

/** Structured refusal error (B-003 operator acts). */
export class B003RefusalError extends Error {
  readonly code: string;
  readonly missionId: string;
  constructor(code: string, missionId: string, message: string) {
    super(message);
    this.name = "B003RefusalError";
    this.code = code;
    this.missionId = missionId;
  }
}

/** Reconciliation report (spec §4.6): observable, structured, never silent. */
export interface ReconcileReport {
  missionId: string;
  /** Conclusive attestations appended via the SINGLE reconcileAttest path. */
  reconciled: Array<{ dispatchKey: string; outcome: "applied" | "not_applied"; semanticLevel: string }>;
  /** Inconclusive / timed out / no verifier — NO append, uncertainty preserved. */
  unknownRetained: string[];
  errors: string[];
}

/** Authenticated resume report (spec §6/§7.6). */
export interface ResumeReport {
  ok: boolean;
  missionId: string;
  /** New resumeEpoch (frozen journal writer) + ownership holder on success. */
  epoch?: number;
  holderId?: string;
  /** Structured refusal: code + reason (zero journal writes on refusal). */
  code?: string;
  reason?: string;
}

/** Quarantine-release report. */
export interface ReleaseQuarantineReport {
  missionId: string;
  released: true;
}

/** Module-level execution-ownership registry (spec §7.6 / binding
 *  condition 1): ONE registry shared by EVERY DurableKernel instance and
 *  EVERY runtime entry point (including the chat() bypass gate) — ownership
 *  is NEVER stored in a single kernel instance. */
export class ModuleExecutionOwnershipRegistry implements ExecutionOwnershipRegistry {
  #ownerships = new Map<string, ExecutionOwnership>();
  acquire(input: { missionId: string; expectedEpoch: number; holderId: string }):
    | { ok: true; ownership: ExecutionOwnership }
    | { ok: false; reason: string } {
    if (typeof input?.missionId !== "string" || input.missionId.length === 0) return { ok: false, reason: "invalid_missionId" };
    if (typeof input?.holderId !== "string" || input.holderId.length === 0) return { ok: false, reason: "invalid_holderId" };
    if (!Number.isSafeInteger(input?.expectedEpoch) || (input.expectedEpoch as number) < 0) return { ok: false, reason: "invalid_expectedEpoch" };
    const existing = this.#ownerships.get(input.missionId);
    if (existing) {
      // INT-30R-8: a second resume during an ACTIVE execution is refused.
      if (existing.holderId === input.holderId) return { ok: false, reason: "ownership_already_held:" + existing.holderId };
      return { ok: false, reason: "ownership_held_by:" + existing.holderId };
    }
    const ownership: ExecutionOwnership = {
      missionId: input.missionId,
      resumeEpoch: input.expectedEpoch as number,
      holderId: input.holderId,
      acquiredAt: Date.now(),
    };
    this.#ownerships.set(input.missionId, ownership);
    return { ok: true, ownership };
  }
  release(input: { missionId: string; holderId: string }): boolean {
    const existing = this.#ownerships.get(input?.missionId);
    if (!existing || existing.holderId !== input?.holderId) return false;
    this.#ownerships.delete(input.missionId);
    return true;
  }
  active(missionId: string): ExecutionOwnership | undefined {
    return this.#ownerships.get(missionId);
  }
}

/** The DEFAULT ownership registry — module-level singleton, shared by every
 *  kernel instance and every entry point (binding condition 1). */
export const defaultOwnershipRegistry: ExecutionOwnershipRegistry = new ModuleExecutionOwnershipRegistry();

/** Per-mission operation mutex (spec §7.1 layer 2): serializes
 *  snapshot->commit of the SAME mission; different missions never block.
 *  Module-level so it is shared across kernel instances. */
const missionOperationLocks = new Map<string, Promise<void>>();
async function withMissionOperationLock<T>(missionId: string, fn: () => Promise<T>): Promise<T> {
  const prevTail = missionOperationLocks.get(missionId) ?? Promise.resolve();
  let release!: () => void;
  const myTurn = new Promise<void>((resolve) => { release = resolve; });
  const chained = prevTail.then(() => myTurn);
  missionOperationLocks.set(missionId, chained);
  await prevTail;
  try {
    return await fn();
  } finally {
    release();
    if (missionOperationLocks.get(missionId) === chained) missionOperationLocks.delete(missionId);
  }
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
  /** B-003: the opt-in option bundle (spec §10). */
  readonly #b003: DurableKernelB003Options;
  /** B-003 (spec §7.6): the execution-ownership registry — DEFAULT the
   *  module-level singleton shared by every kernel instance/entry point. */
  readonly #ownershipRegistry: ExecutionOwnershipRegistry;
  /** B-003 (spec §2.2): the verifier registry (built at construction when
   *  b003.enabled; duplicate capability bindings throw). */
  readonly #verifierRegistry: ReadonlyMap<string, EffectVerifier> | undefined;
  /** B-003: explicit reconcile timeout (ms), default 5000. */
  readonly #reconcileTimeoutMs: number;
  /** W02 (REV-B-003-04): THIS kernel's active execution of the mission —
   *  the ownership holder bound to this kernel (initial open or resume).
   *  Ownership release and commitElementary dispatch authorization verify
   *  the holder belongs to THIS terminating execution (a foreign instance
   *  can neither execute without ownership nor release another's). */
  #executionHolder: { holderId: string; resumeEpoch: number; source: "open" | "resume" } | undefined;
  /** W02-R (REV-B-003-05): the RUNTIME execution of THIS kernel is active
   *  (the runtime entered the execution via commitPreActivityBudget and has
   *  NOT entered the terminal path yet). A resume DURING an active runtime
   *  execution is REFUSED even from the same instance — the ownership
   *  belonging to the same instance does NOT prove the original execution
   *  terminated. */
  #runtimeExecutionActive = false;
  /** W01: kernel-side record of attested outcomes (dispatchKey => outcome)
   *  so buildRecoveryContext exposes the resolved-effects history even
   *  when the fold does not retain the attested outcome. */
  #attestedOutcomes = new Map<string, "applied" | "not_applied">();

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
    // B-003 (spec §10): opt-in option bundle. ABSENT/disabled => the B-003
    // hot-path code never executes (B-002 bit-identical). The ownership
    // registry DEFAULTS to the module-level singleton (binding condition 1).
    const b003 = options.b003 ?? {};
    this.#b003 = b003;
    this.#ownershipRegistry = b003.ownershipRegistry ?? defaultOwnershipRegistry;
    this.#verifierRegistry =
      b003.enabled === true && b003.verifiers !== undefined
        ? buildVerifierRegistry(b003.verifiers)
        : undefined;
    if (b003.reconcileTimeoutMs !== undefined &&
        (!Number.isFinite(b003.reconcileTimeoutMs) || (b003.reconcileTimeoutMs as number) <= 0)) {
      throw new Error("B-003: reconcileTimeoutMs must be a positive finite number");
    }
    this.#reconcileTimeoutMs = b003.reconcileTimeoutMs ?? 5000;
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
      // B-003 (spec §3.2-A): b003.enabled => the mission is opened with the
      // PERSISTENT per-mission policy "b003-v1" (policy_downgrade FORBIDDEN:
      // the rules follow the MISSION's policy for its whole life, never the
      // current kernel flag). Disabled => byte-identical B-002 open.
      this.#journal.openMission({
        missionId: this.#options.missionId,
        sessionId: effSessionId,
        principalId: effPrincipal,
        runId: this.#options.runId,
        deadlineAt: this.#options.deadlineAt,
        contextHash: this.#options.contextHash,
        ...(this.#b003.enabled === true ? { durabilityPolicy: "b003-v1" as const } : {}),
      });
      this.#missionReady = true;
      // W02: an AUTHORIZED INITIAL open of a b003-v1 mission ACQUIRES the
      // initial execution ownership (bound to the current epoch). Absence
      // of ownership is NEVER authorization; acquisition failure THROWS
      // (fail closed — the mission never executes without ownership).
      if (this.#b003.enabled === true) this.#acquireInitialOwnership(0);
      this.#boundIdentity = { missionId: this.#options.missionId, principalId: effPrincipal, runId: this.#options.runId, deadlineAt: this.#options.deadlineAt, contextHash: this.#options.contextHash, sessionId: effSessionId };
      return this.#boundIdentity;
    }
    // Re-attach: the EFFECTIVE (authenticated) principal is validated
    // against the persisted binding — an impostor principal is refused
    // (B002-F01-R: mismatch => refusal; the persisted identity constrains
    // the authenticated identity, it never grants its privileges).
    validateMissionIdentityBinding(existing, { ...this.#options, principalId: effPrincipal, sessionId: effSessionId });
    this.#missionReady = true;
    // W02-R (REV-B-003-05): a RE-ATTACH of a persisted mission LOADS and
    // validates the identity ONLY — it NEVER acquires ownership. A recovered
    // mission re-opened WITHOUT an authenticated resume stays READ_ONLY
    // (reattach_without_resume): dispatch and cognitive activity refuse at
    // the ownership precondition; only an AUTHENTICATED resume act acquires
    // a NEW ownership. The bypass — re-attach acquiring ownership at the
    // persisted epoch and passing the dispatch ownership check — is CLOSED.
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
    // W02-R1 (REV-B-003-06): the cognitive PRECOMMIT (budget) REQUIRES
    // operational ownership on a b003-v1 mission — a READ_ONLY re-attach
    // (or any kernel without ownership) is REFUSED BEFORE it consumes
    // budget or flips the execution-active flag. Keyed off the MISSION's
    // persisted policy (the B-002 path is bit-identical). Reuses the SAME
    // ownership check already present in checkpointCognitive().
    {
      const mState = this.#journal.state(this.#options.missionId);
      if (mState && mState.durabilityPolicy === "b003-v1") {
        const own = this.#checkDispatchOwnership(mState.resumeEpoch);
        if (!own.ok) {
          throw new Error("B003-COGNITIVE-REFUSED: " + own.reason + " — cognitive precommit (budget) without ownership is refused (W02-R1)");
        }
      }
    }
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
    // W02-R: the runtime execution is now ACTIVE — a resume during this
    // window is REFUSED (even from the same instance).
    this.#runtimeExecutionActive = true;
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
    // W02-R (REV-B-003-05): cognitive activity REQUIRES operational
    // ownership on a b003-v1 mission — a READ_ONLY re-attach (or any kernel
    // without ownership) is REFUSED BEFORE the checkpoint write. Keyed off
    // the MISSION's persisted policy (the B-002 path is unchanged).
    {
      const mState = this.#journal.state(this.#options.missionId);
      if (mState && mState.durabilityPolicy === "b003-v1") {
        const own = this.#checkDispatchOwnership(mState.resumeEpoch);
        if (!own.ok) {
          throw new Error("B003-COGNITIVE-REFUSED: " + own.reason + " — cognitive activity without ownership is refused (W02-R)");
        }
      }
    }
    // B002-F02-R: sync BEFORE the checkpoint budgets are read (the durable
    // floor keeps every dimension monotonic across a rebuild).
    this.#syncStagnationFromJournal();
    const m = this.#journal.state(this.#options.missionId);
    // remainingWork is DERIVED from the durable dispatch records: the
    // unsettled intents ARE the remaining work — never planner-asserted
    // when the host does not supply its own view. B-003 (spec §3.2-B,
    // additive; keyed off the MISSION's persisted policy): for a b003-v1
    // mission a CONCLUSIVELY reconciled dispatch is NO LONGER remaining
    // work — the unified predicate keeps the checkpoint lineage
    // trustworthy for the continuation gate (B-002 disabled => the exact
    // B-002 derivation, bit-identical).
    const pendingIntents = m
      ? [...m.dispatches.values()]
          .filter((d) => (m.durabilityPolicy === "b003-v1" ? !isDispatchResolvedB003(d) : !d.effectSettled))
          .map((d) => d.dispatchKey)
      : [];
    const remainingWork: { pendingIntents: string[]; openDirectives?: number; workUnits?: WorkUnitRef[] } =
      input.remainingWork ?? { pendingIntents };
    // W05: the checkpoint CARRIES the work-unit lineage (additive, inside
    // remainingWork — the journal persists the object verbatim; writer ==
    // fold == recovery all see it).
    if (Array.isArray(input.workUnits) && input.workUnits.length > 0) {
      (remainingWork as { workUnits?: WorkUnitRef[] }).workUnits = input.workUnits;
    }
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
      // W02: ownership is a MANDATORY execution precondition for b003-v1
      // missions — dispatch WITHOUT valid ownership => ZERO writes, ZERO
      // transport. The injected registry keeps the shared exclusivity for
      // ALL entry points; it is never a bypass.
      if (state && state.durabilityPolicy === "b003-v1") {
        const own = this.#checkDispatchOwnership(state.resumeEpoch);
        if (!own.ok) return { ok: false, reason: own.reason };
      }
      // W05: a GENUINELY UNCERTAIN dispatch blocks ANY new non-idempotent
      // dispatch — under ANY key. Uncertain = an unsettled intent (crash
      // before settlement) or a transport error/timeout/unknown outcome without
      // effect settlement. A transport-ACKNOWLEDGED (ok) but effect-unverified
      // dispatch is DISTINGUISHED and does not block: the effect is likely
      // applied and the duplicate-key guard covers replay; the refusal reason
      // names the distinction for evidence.
      // B-003 continuation gate (spec §6.3 / binding condition 2): on a
      // b003-v1 mission AFTER a resume, a mutating dispatch repeating an
      // already-settled/reconciled logical operation is refused (toolName+
      // argsHash EQUALITY is a sufficient refusal criterion); without
      // reliable remaining-work references ambiguous mutative operations are
      // HALTED (explicit recovery decision — never silent re-execution).
      // Keyed off the MISSION's persisted policy, never the kernel flag.
      if (state && state.durabilityPolicy === "b003-v1" && state.resumeEpoch > 0) {
        // W05: a post-resume MUTATIVE operation requires a DEMONSTRABLE
        // binding to a SPECIFIC remaining-work unit (WorkUnitRef). Equality
        // with a prior resolved effect => refuse; no claimed/unbound work
        // unit => HALT (never silent re-execution). The
        // authorizedNewOperation escape hatch stays UNIMPLEMENTED and FAILS
        // CLOSED (no implicit bypass).
        const gate = this.#remainingWorkBindingCheck(state, input);
        if (gate.decision !== "allow") {
          return { ok: false, reason: "continuation_gate_" + gate.decision + ":" + gate.reason };
        }
      }
      if (state && input.effectClass !== "idempotent") {
        // B-003 (spec §3.4.7): additive opt-in rule — a CONCLUSIVELY
        // reconciled dispatch is no longer uncertain (B-003 disabled => the
        // exact B-002 filter, bit-identical).
        const uncertain = [...state.dispatches.values()].filter(
          (d) => !d.effectSettled && !(d.transportSettled && d.transportOutcome === "ok") &&
            !(state.durabilityPolicy === "b003-v1" && d.conclusiveAttestation),
        );
        if (uncertain.length > 0) {
          const kind = uncertain.every((b) => b.transportSettled && b.transportOutcome !== "ok")
            ? "transport_failed"
            : "unsettled_intent";
          return { ok: false, reason: "unresolved_effect_blocks_dispatch:" + kind + ":" + uncertain[0].dispatchKey };
        }
      }
      // W06 check (3): ACTUAL dispatch authorization => PRINCIPAL + DEVICE +
      // CAPABILITY + OPERATION — the mission's CURRENT grants of the
      // ORIGINAL principal are consulted LIVE at the dispatch boundary (a
      // grant revoked during an interruption refuses the continuation with
      // ZERO writes). Consumed only when the host wires the grants surface.
      if (state && state.durabilityPolicy === "b003-v1" && this.#b003.grantsView) {
        const gv = this.#b003.grantsView;
        const gdec = gv.check({
          deviceId: typeof input.deviceId === "string" && input.deviceId.length > 0 ? input.deviceId : "local",
          capability: typeof input.capability === "string" && input.capability.length > 0 ? input.capability : input.toolName,
          operation: input.toolName,
        });
        if (!gdec || gdec.authorized !== true) {
          return { ok: false, reason: "grants_refused:" + (gdec?.reason ?? "the original principal's CURRENT grants do not authorize this dispatch (W06 check 3: PRINCIPAL+DEVICE+CAPABILITY+OPERATION)") };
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
      const argsHash = stableHash(input.args);
      // B-003 (spec §1.1): the verifyRef is sourced EXCLUSIVELY from the
      // host-supplied provider at dispatch time — the kernel NEVER
      // synthesizes it. No provider / no ref => dispatch WITHOUT verifyRef
      // (unverifiable => reconciliation yields unknown_retained => resume
      // blocked — conservative). B-003 disabled => the intent payload stays
      // byte-identical to B-002 (no verifyRef key at all).
      let verifyRef: VerificationRef | undefined;
      if (this.#b003.enabled === true && typeof this.#b003.verifyRefProvider === "function") {
        try {
          // W03: the reference is generated from the EXTENDED VerifyRefRequest
          // — the ACTUAL dispatch context the boundary knows (deviceId,
          // capability, target, the operationId the transport ACTUALLY uses,
          // the normalized params hash). Without a valid verifyRef the
          // dispatch stays UNVERIFIABLE (conservative: reconciliation yields
          // unknown_retained => resume blocked).
          const request: VerifyRefRequest = {
            toolName: input.toolName,
            argsHash,
            deviceId: typeof input.deviceId === "string" && input.deviceId.length > 0 ? input.deviceId : "local",
            capability: typeof input.capability === "string" && input.capability.length > 0 ? input.capability : input.toolName,
            dispatchKey,
            ...(input.target !== undefined ? { target: input.target } : {}),
            ...(input.operationId !== undefined ? { operationId: input.operationId } : {}),
            ...(input.normalizedParamsHash !== undefined ? { normalizedParamsHash: input.normalizedParamsHash } : {}),
          };
          if (validateVerifyRefRequest(request) === null) {
            const supplied = this.#b003.verifyRefProvider(request);
            if (supplied !== undefined && typeof supplied === "object" &&
                typeof supplied.capability === "string" && supplied.capability.length > 0 &&
                this.#verifyRefConsistent(supplied, request)) {
              verifyRef = supplied;
            }
          }
          // An invalid/absent/inconsistent ref => unverifiable (fail closed).
        } catch {
          verifyRef = undefined; // provider failure => unverifiable (conservative)
        }
      }
      this.#journal.dispatchIntent({
        missionId: this.#options.missionId,
        dispatchKey,
        turn: input.step,
        toolName: input.toolName,
        argsHash,
        effectClass: input.effectClass,
        verificationLevel: "gateway-v1",
        ...(verifyRef !== undefined ? { verifyRef } : {}),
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

  // -------------------------------------------------------------------------
  // B-003 (spec §4/§6/§7) — operator-driven reconciliation, authenticated
  // resume and quarantine release. OFF-LOOP: the dispatch hot path is
  // UNCHANGED. Fail closed everywhere: authority absent/denied => ZERO
  // journal writes; verifier timeout => unknown_retained, NEVER
  // not_applied; the journal is never modified on a refusal.
  // -------------------------------------------------------------------------

  /** B-003: the shared authority gate (spec §2.1). Absent surface / denied
   *  decision / authority error => { allowed: false } — the callers refuse
   *  with ZERO journal writes (fail closed). */
  #authorizeAct(missionId: string, operatorId: string, action: OperatorAction, authContext: unknown): { allowed: boolean; reason?: string } {
    const authority = this.#b003.operatorAuthority;
    if (!authority || typeof authority.authorize !== "function") {
      return { allowed: false, reason: "operator_authority_unavailable (fail closed)" };
    }
    try {
      const decision = authority.authorize({ operatorId, missionId, action, authContext });
      if (!decision || decision.allowed !== true) {
        return { allowed: false, reason: decision?.reason ?? "denied" };
      }
      return { allowed: true };
    } catch (err) {
      return { allowed: false, reason: "authority_error:" + String(err) };
    }
  }

  /** B-003: run a verifier with the EXPLICIT timeout (default 5000 ms) and
   *  cancellation on timeout (spec §7.1 layer 3). A timeout, an error or a
   *  null => null — uncertainty preserved, NEVER not_applied. A result
   *  arriving AFTER the timeout is DISCARDED (the abandoned verifier result
   *  is never persisted; the commit-time revalidation is the INT-30F-4
   *  guard). */
  #runVerifierWithTimeout(verifier: EffectVerifier, input: VerifyInput): Promise<VerificationEvidence | null> {
    return new Promise<VerificationEvidence | null>((resolve) => {
      let settled = false;
      // W07: cooperative cancellation — the verifier receives a
      // VerifierCancellationToken (frozen b003-contracts.ts) BOTH as the
      // verify() SECOND argument (the EffectVerifier signature) AND on the
      // input (input.cancellationToken — the surface the runtime witness
      // reads); the timeout ABORTS the token and FIRES the registered
      // callbacks so the underlying operation stops. A LATE result is
      // discarded (never committed): the settled flag guards every
      // resolution path.
      const cbs: Array<() => void> = [];
      const token: VerifierCancellationToken = {
        aborted: false,
        onCancel(cb: () => void) {
          if (token.aborted) { try { cb(); } catch { /* ignore */ } return; }
          cbs.push(cb);
        },
      };
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          token.aborted = true;
          for (const cb of cbs) { try { cb(); } catch { /* ignore */ } }
          resolve(null);
        }
      }, this.#reconcileTimeoutMs);
      Promise.resolve()
        .then(() => verifier.verify({ ...input, cancellationToken: token } as VerifyInput, token))
        .then(
          (evidence) => {
            if (!settled) { settled = true; clearTimeout(timer); resolve(evidence ?? null); }
          },
          () => {
            if (!settled) { settled = true; clearTimeout(timer); resolve(null); }
          },
        );
    });
  }

  /** B-003 (spec §6.3): build the CONTINUATION GATE input from the durable
   *  journal state + checkpoint lineage and run the conservative default
   *  check. priorEffects: every dispatch carrying toolName/argsHash with
   *  its unified resolution state; remainingWorkRefs: the checkpoint
   *  goalRevision/remainingWork/checkpointVersion lineage WHEN the payload
   *  carries reliable refs — otherwise ABSENT => the gate halts ambiguous
   *  mutative operations (binding condition 2). */
  /** W05 / W05-R (REV-B-003-05) SOLUTION A: the remaining-work binding for
   *  a post-resume operation. A post-resume MUTATIVE operation is HALTED
   *  unless a SPECIFIC durable unit genuinely constrains the proposed
   *  operation (capability/target) — the frozen WorkUnitRef carries NO
   *  operational constraint, so "a generic ID cannot unlock an ambiguous
   *  mutation": mutative continuation is DISABLED when not demonstrable
   *  (reads, verification and replanning remain permitted; advanced
   *  mutating continuation is deferred to a later tranche). The remaining
   *  work units are the EXPLICIT checkpoint lineage ONLY — pendingIntents
   *  alone are NOT work units. The authorizedNewOperation escape hatch is
   *  NOT passed (UNIMPLEMENTED, fails closed — no implicit bypass). */
  #remainingWorkBindingCheck(state: MissionState, input: { toolName: string; args: unknown; effectClass: EffectClass; claimedWorkUnitId?: string }): ContinuationDecision {
    const argsHash = stableHash(input.args);
    const priorEffects: ContinuationGateInput["priorEffects"] = [];
    for (const d of state.dispatches.values()) {
      if (typeof d.toolName === "string" && d.toolName.length > 0 &&
          typeof d.argsHash === "string" && d.argsHash.length > 0) {
        priorEffects.push({
          dispatchKey: d.dispatchKey,
          toolName: d.toolName,
          argsHash: d.argsHash,
          resolved: isDispatchResolvedB003(d),
        });
      }
    }
    // W05-R (REV-B-003-05) SOLUTION A: a post-resume MUTATIVE operation is
    // HALTED unless a SPECIFIC durable unit genuinely constrains the proposed
    // operation (capability/target). The frozen WorkUnitRef carries NO
    // operational constraint (no capability/target/allowedOperation field) —
    // "a generic ID cannot unlock an ambiguous mutation": at this tranche no
    // authoritative binding is demonstrable, so mutative continuation is
    // DISABLED (FAIL_CLOSED). Reads (idempotent), verification and
    // replanning remain permitted through the frozen check below.
    if (input.effectClass !== "idempotent") {
      return {
        decision: "halt",
        reason: "ambiguous_post_resume_mutation: no authoritative work_unit binding exists — a generic workUnitId (or a pendingIntent reference) does NOT constrain the proposed operation's capability/target; FAIL_CLOSED (W05-R solution A)",
      };
    }
    return defaultRemainingWorkBindingCheck({
      missionId: this.#options.missionId,
      toolName: input.toolName,
      argsHash,
      effectClass: input.effectClass,
      ...(input.claimedWorkUnitId !== undefined ? { claimedWorkUnitId: input.claimedWorkUnitId } : {}),
      remainingWorkUnits: this.#workUnitsFromCheckpoint(state.lastCheckpoint),
      priorEffects,
    });
  }

  /** W05 / W05-R (REV-B-003-05): the durable remaining-work unit lineage a
   *  checkpoint CARRIES — the EXPLICIT workUnits lineage ONLY (checkpoint
   *  remainingWork extension / top-level workUnits). W05-R: pendingIntents
   *  alone are NOT work units (they are historical references to
   *  later-reconciled dispatches, not necessarily work still to do, and
   *  carry NO operational constraint) — absent an explicit lineage the
   *  lineage is EMPTY (fail closed). */
  #workUnitsFromCheckpoint(cp: CheckpointPayload | undefined): WorkUnitRef[] {
    if (!cp) return [];
    const rec = cp as unknown as Record<string, unknown>;
    const rw = cp.remainingWork as unknown as Record<string, unknown> | undefined;
    const raw = (rw && Array.isArray(rw.workUnits) ? rw.workUnits : undefined)
      ?? (Array.isArray(rec.workUnits) ? rec.workUnits : undefined);
    if (Array.isArray(raw) && raw.length > 0) {
      const units: WorkUnitRef[] = [];
      for (const u of raw as WorkUnitRef[]) {
        if (u && typeof u.workUnitId === "string" && u.workUnitId.length > 0) {
          units.push({
            workUnitId: u.workUnitId,
            ...(u.goalRevision !== undefined ? { goalRevision: u.goalRevision } : {}),
            ...(Array.isArray(u.dispatchKeyLineage) ? { dispatchKeyLineage: u.dispatchKeyLineage } : {}),
            ...(typeof u.description === "string" ? { description: u.description } : {}),
          });
        }
      }
      if (units.length > 0) return units;
    }
    // W05-R (REV-B-003-05) SOLUTION A: pendingIntents ALONE are NOT work
    // units — the derivation is REMOVED. Only an explicit durable
    // work-unit lineage (persisted by the checkpoint consumer) is a
    // remaining-work unit; absent it the lineage is EMPTY (fail closed —
    // "a generic ID cannot unlock an ambiguous mutation").
    return [];
  }

  /** W02: release the execution-lifetime ownership ONLY when the holder
   *  belongs to THIS terminating execution. A foreign instance can NEVER
   *  release an active execution's ownership (the registry release verifies
   *  the holder; the kernel verifies its OWN execution identity first). */
  #releaseExecutionOwnership(): boolean {
    try {
      const exec = this.#executionHolder;
      if (!exec) return false; // no execution of this kernel => refused
      const ownership = this.#ownershipRegistry.active(this.#options.missionId);
      if (!ownership || ownership.holderId !== exec.holderId) return false; // foreign => refused
      const released = this.#ownershipRegistry.release({ missionId: this.#options.missionId, holderId: exec.holderId });
      if (released) this.#executionHolder = undefined;
      return released;
    } catch { return false; }
  }

  /** W02: acquire the INITIAL execution ownership for a b003-v1 mission
   *  (authorized initial open). Idempotent per kernel instance (a second
   *  openMission of the SAME execution reuses it); a concurrent or foreign
   *  holder REFUSES the open (fail closed — the mission never executes
   *  without ownership). The ownership is bound to the CURRENT epoch. */
  #acquireInitialOwnership(resumeEpoch: number): void {
    if (this.#executionHolder) return;
    const holderId = "open:" + this.#options.runId + ":" + Date.now();
    const acq = this.#ownershipRegistry.acquire({ missionId: this.#options.missionId, expectedEpoch: resumeEpoch, holderId });
    if (!acq.ok) {
      throw new Error("B003-W02: initial ownership acquisition refused (" + acq.reason + ") — a b003-v1 mission requires exclusive execution ownership (spec §7.6)");
    }
    this.#executionHolder = { holderId, resumeEpoch, source: "open" };
  }

  /** W02: the dispatch-side ownership precondition — commitElementary
   *  refuses dispatch WITHOUT valid ownership (ZERO writes, ZERO
   *  transport). */
  #checkDispatchOwnership(expectedEpoch: number): { ok: true } | { ok: false; reason: string } {
    const exec = this.#executionHolder;
    if (!exec) return { ok: false, reason: "ownership_required: this kernel has no active execution ownership — dispatch refused with ZERO transport (W02)" };
    let ownership: ExecutionOwnership | undefined;
    try { ownership = this.#ownershipRegistry.active(this.#options.missionId); } catch { return { ok: false, reason: "ownership_registry_unavailable (fail closed)" }; }
    if (!ownership || ownership.holderId !== exec.holderId) {
      return { ok: false, reason: "ownership_required: dispatch without valid ownership — ZERO transport (W02; active holder: " + (ownership ? ownership.holderId : "none") + ")" };
    }
    if (ownership.resumeEpoch !== expectedEpoch) {
      return { ok: false, reason: "ownership_epoch_stale: ownership bound to epoch " + ownership.resumeEpoch + " != mission epoch " + expectedEpoch };
    }
    return { ok: true };
  }

  /** W02: the frozen OwnershipExecutionPrecondition surface (checkOwnership
   *  + releaseOwned) — consumed by the runtime continuation entry. */
  ownershipPrecondition(): OwnershipExecutionPrecondition {
    return {
      checkOwnership: (input) => this.#checkOwnership(input),
      releaseOwned: (input) => this.#releaseOwned(input),
    };
  }

  #checkOwnership(input: { missionId: string; callerHolderId?: string; expectedEpoch: number }): { ok: true; ownership: ExecutionOwnership } | { ok: false; reason: string } {
    try {
      if (this.#ownsJournal && !this.#journalOpened) { this.#journal.open(); this.#journalOpened = true; }
    } catch (err) { return { ok: false, reason: "journal_unavailable:" + String(err) }; }
    let m: MissionState | undefined;
    try { m = this.#journal.state(input.missionId); } catch (err) { return { ok: false, reason: "journal_unavailable:" + String(err) }; }
    if (!m) return { ok: false, reason: "unknown_mission:" + String(input.missionId) };
    if (typeof input.callerHolderId !== "string" || input.callerHolderId.length === 0) {
      return { ok: false, reason: "caller_holder_required: ownership absence is NEVER authorization (W02)" };
    }
    let ownership: ExecutionOwnership | undefined;
    try { ownership = this.#ownershipRegistry.active(input.missionId); } catch { return { ok: false, reason: "ownership_registry_unavailable (fail closed)" }; }
    if (!ownership) return { ok: false, reason: "no_active_ownership: a b003-v1 execution requires ownership acquired and bound to the epoch (spec §7.6)" };
    if (ownership.holderId !== input.callerHolderId) return { ok: false, reason: "ownership_held_by:" + ownership.holderId };
    if (ownership.resumeEpoch !== input.expectedEpoch) return { ok: false, reason: "ownership_epoch_mismatch: ownership bound to " + ownership.resumeEpoch + ", expected " + input.expectedEpoch };
    return { ok: true, ownership };
  }

  #releaseOwned(input: { missionId: string; holderId: string }): boolean {
    try {
      const exec = this.#executionHolder;
      if (!exec || exec.holderId !== input.holderId) return false; // foreign release REFUSED
      const ownership = this.#ownershipRegistry.active(input.missionId);
      if (!ownership || ownership.holderId !== input.holderId) return false;
      const released = this.#ownershipRegistry.release({ missionId: input.missionId, holderId: input.holderId });
      if (released && this.#executionHolder && this.#executionHolder.holderId === input.holderId) this.#executionHolder = undefined;
      return released;
    } catch { return false; }
  }

  /** W03 / W03-R (REV-B-003-05): the supplied verifyRef MUST be coherent
   *  with what was ACTUALLY TRANSPORTED — EVERY capability-specific field
   *  the boundary knows is compared against the actual dispatch reference
   *  (fs.write: device/target/operationRef; exec + device mutation:
   *  deviceId/operationId), not just with the evidence. An inconsistent ref
   *  => UNVERIFIABLE (discarded). The ledger-attested executionId stays the
   *  VERIFIER's correlation domain, bound through dispatchContext at
   *  reconcile time (B's dispatchContext validation). */
  #verifyRefConsistent(ref: VerificationRef, request: VerifyRefRequest): boolean {
    if (typeof ref.deviceId === "string" && ref.deviceId.length > 0 && ref.deviceId !== request.deviceId) return false;
    if (typeof ref.device === "string" && ref.device.length > 0 && ref.device !== request.deviceId) return false;
    if (typeof ref.operationId === "string" && ref.operationId.length > 0 && typeof request.operationId === "string" && request.operationId.length > 0 && ref.operationId !== request.operationId) return false;
    if (typeof ref.operationRef === "string" && ref.operationRef.length > 0 && typeof request.operationId === "string" && request.operationId.length > 0 && ref.operationRef !== request.operationId) return false;
    // W03-R1-A (REV-B-003-06): AUTHORITATIVE (not self-referential) exec
    // correlation — the ledger-attested executionId (B) is compared with
    // the ACTUAL transported operationId (A) the boundary knows, BEFORE
    // persistence. A != B => the reference is NOT verifiable (discarded).
    // The proof comes from the verifyRef-vs-ACTUAL-request comparison at
    // the dispatch boundary, never from the verifyRef alone.
    if (typeof ref.executionId === "string" && ref.executionId.length > 0 && typeof request.operationId === "string" && request.operationId.length > 0 && ref.executionId !== request.operationId) return false;
    // W03-R2 (REV-B-003-07): for EXEC the correlation is IMPPOSED BY THE
    // KERNEL, never left to the provider's goodwill — an ABSENT operationId
    // (or a non-string/absent executionId) is NOT a valid correlation: the
    // dispatch stays UNVERIFIABLE. An unknown condition is never read as a
    // favourable one. (The accepted central fixture echoes the real
    // operationId, so it still correlates.)
    if (ref.capability === "exec") {
      if (
        typeof request.operationId !== "string" ||
        request.operationId.length === 0 ||
        typeof ref.executionId !== "string" ||
        ref.executionId !== request.operationId
      ) {
        return false;
      }
    }
    if (typeof ref.target === "string" && ref.target.length > 0 && typeof request.target === "string" && request.target.length > 0 && ref.target !== request.target) return false;
    if (ref.capability !== request.capability) return false;
    return true;
  }

  /** W08: capture the FULL authoritative snapshot (status, epoch, ownership
   *  holder, dispatch resolution) — captured BEFORE the async verify and
   *  revalidated at commit (snapshotRevalidationOk — frozen). */
  #captureAuthoritativeSnapshot(missionId: string): AuthoritativeSnapshot | undefined {
    try {
      const cur = this.#journal.state(missionId);
      if (!cur) return undefined;
      const resolvedDispatchKeys: string[] = [];
      const unsettledDispatchKeys: string[] = [];
      for (const d of cur.dispatches.values()) {
        if (isDispatchResolvedB003(d)) resolvedDispatchKeys.push(d.dispatchKey);
        else unsettledDispatchKeys.push(d.dispatchKey);
      }
      let ownershipHolderId: string | undefined;
      try { ownershipHolderId = this.#ownershipRegistry.active(missionId)?.holderId; } catch { ownershipHolderId = undefined; }
      return {
        missionId,
        status: cur.status,
        resumeEpoch: cur.resumeEpoch,
        ...(ownershipHolderId !== undefined ? { ownershipHolderId } : {}),
        resolvedDispatchKeys,
        unsettledDispatchKeys,
      };
    } catch { return undefined; }
  }

  /** B-003 (spec §4): AUTHENTICATED operator reconciliation. For every
   *  dispatch NOT resolved by the unified predicate: resolve the verifier
   *  (dispatch.verifyRef capability, fallback the toolName-derived key),
   *  run verify() with the explicit timeout OUTSIDE the mission mutex, then
   *  commit SERIALIZED (per-mission operation mutex) with REVALIDATION at
   *  commit (status/epoch/authority/dispatch still unsettled — a verifier
   *  completing after a state change is REFUSED, evidence NOT applied:
   *  INT-30F-4). attest_effect is the SINGLE reconciliation path, ALSO when
   *  the mission is RUNNING. Inconclusive / timeout / error => report
   *  unknown_retained, NO append. */
  /** C-W03-R: the AUTHORITATIVE mission context for the runtime's PO-11
   *  dispatch-boundary resolver (frozen check input: binding + objective
   *  registry). ABSENT => NON-GOVERNED construction (the presence
   *  boundary is skipped; the kernel's own discipline governs). */
  po11BoundaryContext(): DurableKernelPo11Context | undefined {
    return this.#options.po11Context;
  }

  async reconcileMission(missionId: string, input: { operatorId: string; authContext?: unknown }): Promise<ReconcileReport> {
    const report: ReconcileReport = { missionId: String(missionId), reconciled: [], unknownRetained: [], errors: [] };
    if (typeof missionId !== "string" || missionId.length === 0) {
      report.errors.push("invalid_missionId");
      return report;
    }
    const operatorId = input?.operatorId;
    if (typeof operatorId !== "string" || operatorId.length === 0) {
      report.errors.push("authority_refused:operatorId_required");
      return report;
    }
    // 1. Operator gate — absent/denied => structured refusal, ZERO writes.
    const auth = this.#authorizeAct(missionId, operatorId, "reconcile", input?.authContext);
    if (!auth.allowed) {
      report.errors.push("authority_denied:" + (auth.reason ?? ""));
      return report;
    }
    // The journal must be readable (self-owned journals open lazily).
    try {
      if (this.#ownsJournal && !this.#journalOpened) { this.#journal.open(); this.#journalOpened = true; }
    } catch (err) {
      report.errors.push("journal_unavailable:" + String(err));
      return report;
    }
    let m: MissionState | undefined;
    try { m = this.#journal.state(missionId); } catch (err) {
      report.errors.push("journal_unavailable:" + String(err));
      return report;
    }
    if (!m) { report.errors.push("unknown_mission:" + missionId); return report; }
    if (m.status === "CLOSED") { report.errors.push("mission_closed:reconciliation_refused"); return report; }
    if (m.status === "JOURNAL_INCONSISTENT") { report.errors.push("journal_inconsistent:reconciliation_refused"); return report; }
    // Snapshot the AUTHORITATIVE expected values FIRST (spec §7.2).
    const snapshotEpoch = m.resumeEpoch;
    const unresolved = [...m.dispatches.values()].filter((d) => !isDispatchResolvedB003(d));
    // 2. Per unsettled dispatch — ONE settlement act at a time.
    for (const d of unresolved) {
      // Capability: the dispatch's verifyRef capability, fallback the
      // toolName-derived key. No capability => unverifiable.
      const capability = d.verifyRef?.capability ?? (typeof d.toolName === "string" && d.toolName.length > 0 ? d.toolName : undefined);
      const verifier = capability && this.#verifierRegistry
        ? resolveVerifier(this.#verifierRegistry, capability)
        : undefined;
      if (!verifier) {
        // No verifier (or no capability) => unknown_retained, NO append.
        report.unknownRetained.push(d.dispatchKey);
        continue;
      }
      // W03-R (REV-B-003-05): POPULATE the dispatch context — the ACTUAL
      // transported request context the boundary knows (rebuilt from the
      // DURABLE dispatch record + the persisted verifyRef), so the verifiers
      // bind the evidence to the operation that was REALLY transported (B's
      // dispatchContext validation: device/capability binding, operationId/
      // target correspondence). Absent/degenerate record => the context
      // stays absent (the verifiers fall back to ref-only, conservative).
      const vr = d.verifyRef;
      let dispatchContext: VerifyRefRequest | undefined;
      if (typeof d.toolName === "string" && d.toolName.length > 0 && typeof d.argsHash === "string" && d.argsHash.length > 0) {
        const ctxDevice = (typeof vr?.device === "string" && vr.device.length > 0)
          ? vr.device
          : (typeof vr?.deviceId === "string" && vr.deviceId.length > 0) ? vr.deviceId : "local";
        const ctxCandidate: VerifyRefRequest = {
          toolName: d.toolName,
          argsHash: d.argsHash,
          deviceId: ctxDevice,
          capability: (typeof vr?.capability === "string" && vr.capability.length > 0) ? vr.capability : d.toolName,
          dispatchKey: d.dispatchKey,
          ...(typeof vr?.target === "string" && vr.target.length > 0 ? { target: vr.target } : {}),
          ...(typeof vr?.operationId === "string" && vr.operationId.length > 0 ? { operationId: vr.operationId } : {}),
        };
        if (validateVerifyRefRequest(ctxCandidate) === null) dispatchContext = ctxCandidate;
      }
      const verifyInput: VerifyInput = {
        dispatchKey: d.dispatchKey,
        missionId,
        toolName: typeof d.toolName === "string" ? d.toolName : "",
        argsHash: typeof d.argsHash === "string" ? d.argsHash : "",
        effectClass: d.effectClass,
        intentTs: typeof d.intentTs === "number" && Number.isFinite(d.intentTs) ? d.intentTs : 0,
        verifyRef: d.verifyRef,
        ...(dispatchContext !== undefined ? { dispatchContext } : {}),
      };
      // W08: the FULL authoritative snapshot (status + epoch + ownership
      // holder + dispatch resolution) is captured BEFORE the async verify.
      const snapshot = this.#captureAuthoritativeSnapshot(missionId);
      if (!snapshot) {
        report.errors.push(d.dispatchKey + ":snapshot_unavailable");
        continue;
      }
      // Verifier async OUTSIDE the mission-operation mutex (spec §7.1).
      const evidence = await this.#runVerifierWithTimeout(verifier, verifyInput);
      if (evidence === null) {
        // null / timeout / error => unknown_retained, NO append.
        report.unknownRetained.push(d.dispatchKey);
        continue;
      }
      // 3. Commit SERIALIZED (per-mission mutex) + REVALIDATION at commit.
      try {
        await withMissionOperationLock(missionId, async () => {
          const cur = this.#journal.state(missionId);
          if (!cur) throw new Error("mission_vanished");
          if (cur.status === "CLOSED" || cur.status === "JOURNAL_INCONSISTENT") {
            throw new Error("mission_not_reconcilable:" + cur.status);
          }
          if (cur.resumeEpoch !== snapshotEpoch) throw new Error("epoch_changed_during_verification");
          const authNow = this.#authorizeAct(missionId, operatorId, "reconcile", input?.authContext);
          if (!authNow.allowed) throw new Error("authority_revoked:" + (authNow.reason ?? ""));
          // W08: FULL snapshot revalidation at commit — EVERY captured
          // dimension (status, epoch, ownership holder, dispatch resolution)
          // must still match; ANY divergence => refuse, evidence NOT applied
          // (INT-30F-4 strengthened).
          const currentSnap = this.#captureAuthoritativeSnapshot(missionId);
          if (!currentSnap) throw new Error("mission_vanished");
          const divergence = snapshotRevalidationOk(snapshot, currentSnap);
          if (divergence) throw new Error("snapshot_divergence:" + divergence);
          const cd = cur.dispatches.get(d.dispatchKey);
          if (!cd) throw new Error("dispatch_missing");
          if (isDispatchResolvedB003(cd)) throw new Error("already_resolved (duplication forbidden)");
          if (cd.verifyRefDigest !== d.verifyRefDigest) throw new Error("verifyRef_changed_during_verification");
          // Evidence binding (spec §2.2): THIS mission + THIS dispatch.
          if (evidence.missionId !== missionId || evidence.dispatchKey !== d.dispatchKey) {
            throw new Error("evidence_misbound");
          }
          if (d.verifyRef && evidence.capability !== d.verifyRef.capability) {
            throw new Error("evidence_capability_misbound");
          }
          // CE-1 (spec §2.2/§2.3 persistent provenance): the evidence MUST
          // carry the identity of the REGISTERED verifier that ACTUALLY
          // produced it — verifierId + provenanceFingerprint are bound at
          // the kernel WRITE GATE (the journal cannot know registered
          // verifiers; a verifier removed LATER must NOT corrupt a
          // historically valid journal — that is the journal's write-time
          // gate, not a recovery-time membership check). A forged or
          // unregistered identity => refusal for THIS dispatch (ZERO
          // writes, fail closed); the other dispatches continue (per-
          // settlement atomicity, spec §4.5).
          if (evidence.verifierId !== verifier.verifierId ||
              evidence.provenanceFingerprint !== verifier.provenanceFingerprint) {
            throw new Error("evidence_verifier_misbound");
          }
          // W03-R1-B (REV-B-003-06): the writer gate ALSO cross-checks the
          // emitted semanticLevel against the REGISTERED verifier's declared
          // levels — a host-provided verifier can NEVER attest a semantic
          // level it did not declare. Reuses the verifier's OWN semantic
          // check (compatibleSemanticLevel), no new structure.
          {
            const declared = Array.isArray(verifier.semanticLevels) && verifier.semanticLevels.length > 0
              ? verifier.semanticLevels
              : (typeof verifier.semanticLevel === "string" && verifier.semanticLevel.length > 0 ? [verifier.semanticLevel] : undefined);
            if (compatibleSemanticLevel(declared, evidence.semanticLevel) === null) {
              throw new Error("evidence_semantic_level_undeclared: emitted level '" + evidence.semanticLevel + "' is not declared by verifier '" + verifier.verifierId + "' (W03-R1-B)");
            }
          }
          const intentTs = typeof d.intentTs === "number" && Number.isFinite(d.intentTs) ? d.intentTs : 0;
          const vErr = validateEvidence(evidence, intentTs, Date.now());
          if (vErr) throw new Error("evidence_invalid:" + vErr);
          // The SINGLE B-003 reconciliation path — also when RUNNING.
          this.#journal.reconcileAttest({
            missionId,
            action: "attest_effect",
            dispatchKey: d.dispatchKey,
            outcome: evidence.state,
            operatorId,
            evidence,
          });
        });
        this.#attestedOutcomes.set(d.dispatchKey, evidence.state);
        report.reconciled.push({
          dispatchKey: d.dispatchKey,
          outcome: evidence.state,
          semanticLevel: evidence.semanticLevel,
        });
      } catch (err) {
        // Revalidation failed => REFUSAL, evidence NOT applied, NO record.
        report.errors.push(d.dispatchKey + ":" + String(err));
      }
    }
    return report;
  }

  /** B-003 (spec §6/§7): AUTHENTICATED operational resume wrapping the
   *  FROZEN journal resume() — no automatic restart anywhere (a consumed
   *  epoch does NOT auto-authorize a new start: §7.7 requires a NEW explicit
   *  operator act with revalidated preconditions). Preconditions: unified
   *  resolution predicate (transport-acked-but-unverified STILL blocks —
   *  INT-30N-14), valid checkpoint, deadline, budget floors, current
   *  authority. Ownership: expected epoch acquired AT SNAPSHOT (§7.3),
   *  exclusive ownership via the shared registry (INT-30R-8), released on
   *  terminal paths + a finally-style guard on failure. */
  resumeMission(missionId: string, input: { operatorId: string; authContext?: unknown; expectedEpoch?: number }): ResumeReport {
    const fail = (code: string, reason: string): ResumeReport => ({ ok: false, missionId: String(missionId), code, reason });
    if (typeof missionId !== "string" || missionId.length === 0) return fail("invalid_missionId", "missionId must be a non-empty string");
    const operatorId = input?.operatorId;
    if (typeof operatorId !== "string" || operatorId.length === 0) {
      return fail("authority_refused", "operatorId must be a non-empty string");
    }
    // 1. Authority gate (action "resume") — absent/denied => ZERO writes.
    const auth = this.#authorizeAct(missionId, operatorId, "resume", input?.authContext);
    if (!auth.allowed) return fail("authority_denied", auth.reason ?? "");
    // Journal readable.
    try {
      if (this.#ownsJournal && !this.#journalOpened) { this.#journal.open(); this.#journalOpened = true; }
    } catch (err) {
      return fail("journal_unavailable", String(err));
    }
    let m: MissionState | undefined;
    try { m = this.#journal.state(missionId); } catch (err) {
      return fail("journal_unavailable", String(err));
    }
    if (!m) return fail("unknown_mission", "no journal record for mission " + missionId);
    if (m.status === "CLOSED") return fail("mission_closed", "a closed mission is terminal (frozen)");
    if (m.status === "QUARANTINED") {
      return fail("quarantined", "QUARANTINED missions require release_quarantine first (spec §3.4.1) — mission requires authenticated resume — §7");
    }
    // W06-R (REV-B-003-05) check (2): the mission's CURRENT grants of the
    // ORIGINAL PRINCIPAL are MANDATORY for a b003-v1 resume — an ABSENT or
    // unusable grants view FAILS CLOSED (missing_grants_surface): absence is
    // NEVER authorization, and the principalId string alone proves NOTHING.
    // The CURRENT authorizations applicable to the continuation are
    // ACTUALLY verified via a LIVE consultation of the view. The B-002
    // operational live recheck before transport is MAINTAINED at the
    // dispatch boundary (no second IAM is introduced).
    if (m.durabilityPolicy === "b003-v1") {
      const gv = this.#b003.grantsView;
      if (!gv || typeof gv.check !== "function" || typeof gv.principalId !== "string" || gv.principalId.length === 0) {
        return fail("missing_grants_surface", "the mission's CURRENT grants surface (MissionGrantsView) is absent or unusable — resume REFUSED (W06-R: fail closed; a generic authorityFor()/OperatorAuthority does NOT prove the ORIGINAL principal's current grants)");
      }
      if (typeof m.principalId === "string" && m.principalId.length > 0 && gv.principalId !== m.principalId) {
        return fail("grants_principal_mismatch", "the grants view is bound to principal '" + gv.principalId + "' but the mission's ORIGINAL principal is '" + m.principalId + "' — resume refused (W06 check 2)");
      }
      // W06-R: ACTUALLY verify the CURRENT authorizations applicable to the
      // continuation (not just the principalId string) — LIVE consultation
      // of the grants surface at the resume act.
      const gdec = gv.check({
        deviceId: typeof m.sessionId === "string" && m.sessionId.length > 0 ? m.sessionId : "local",
        capability: "mission:continuation",
        operation: "resume",
      });
      if (!gdec || gdec.authorized !== true) {
        return fail("grants_revoked", "the ORIGINAL principal's CURRENT grants do not authorize the continuation (W06-R live consultation at resume): " + (gdec && gdec.reason ? gdec.reason : "the grants view is unavailable"));
      }
    }
    // 2. Preconditions — the UNIFIED resolution predicate follows the
    // MISSION's persisted policy (condition 3): a transport-acknowledged-but-
    // unverified dispatch STILL blocks resume on a b003-v1 mission (INT-30N-14).
    const unresolved = m.durabilityPolicy === "b003-v1"
      ? [...m.dispatches.values()].filter((d) => !isDispatchResolvedB003(d))
      : [...m.dispatches.values()].filter((d) => !d.effectSettled);
    if (unresolved.length > 0) {
      return fail("unresolved_effects", "resume refused: dispatch " + unresolved[0].dispatchKey + " is not resolved by the unified predicate (spec §3.2-B; RC-2)");
    }
    // Valid checkpoint (§6.1): no checkpoint => refusal WITHOUT inventing
    // progress; a too-new checkpoint is not interpretable.
    const cp = m.lastCheckpoint;
    if (!cp) return fail("insufficient_checkpoint", "no durable checkpoint — resume refused (spec §6.1)");
    if (cp.version > CHECKPOINT_MAX_VERSION) return fail("checkpoint_too_new", "checkpoint version " + cp.version + " > supported " + CHECKPOINT_MAX_VERSION);
    // Budget floors: the CURRENT snapshot must never replenish the durable
    // committed budget (B-N05 monotonicity). W06: the resume RECONSTRUCTS
    // the counters FROM THE JOURNAL within the CURRENT runtime (never
    // deferred to Tranche D) — the durable floors are synced BEFORE the
    // comparison; a snapshot below the durable committed budget is refused.
    this.#syncStagnationFromJournal();
    const snap = this.budgetsNow();
    const cb = m.committedBudgets;
    if (snap.stepsConsumed < cb.stepsConsumed || snap.toolCallsConsumed < cb.toolCallsConsumed ||
        snap.elapsedBudgetMs < cb.elapsedBudgetMs || snap.stagnationEpisodes < cb.stagnationEpisodes) {
      return fail("budget_floor_violation", "the current budget snapshot is below the durable committed budget (no replenishment)");
    }
    // 3. Expected epoch acquired AT SNAPSHOT (spec §7.3 epoch CAS).
    const expectedEpoch = input?.expectedEpoch !== undefined ? input.expectedEpoch : m.resumeEpoch;
    if (!Number.isSafeInteger(expectedEpoch) || (expectedEpoch as number) < 0) {
      return fail("invalid_expected_epoch", "expectedEpoch must be a non-negative safe integer");
    }
    if (expectedEpoch !== m.resumeEpoch) {
      return fail("epoch_cas_mismatch", "expectedEpoch " + String(expectedEpoch) + " != current resumeEpoch " + String(m.resumeEpoch) + " — a stale request is refused");
    }
    // 4. Exclusive execution-lifetime ownership (spec §7.6 / INT-30R-8 /
    // W02): the TERMINATING execution releases its OWN ownership (holder
    // verified); a second entry during an active execution is REFUSED — the
    // same holderId twice does NOT authorize a second launch.
    // W02-R (REV-B-003-05): a resume DURING an ACTIVE RUNTIME execution is
    // REFUSED even from the SAME instance — the ownership belonging to the
    // same instance does NOT prove the original execution terminated. The
    // runtime execution is active from the pre-activity budget commit until
    // the terminal path (closeMission) is entered.
    if (this.#runtimeExecutionActive) {
      return fail("resume_during_active_execution", "resume refused: the runtime execution of this instance is STILL ACTIVE (terminal path not entered) — a resume mid-execution would replace a live execution (W02-R; refused even from the same instance)");
    }
    let currentOwnership: ExecutionOwnership | undefined;
    try { currentOwnership = this.#ownershipRegistry.active(missionId); } catch { currentOwnership = undefined; }
    if (currentOwnership) {
      if (this.#executionHolder && currentOwnership.holderId === this.#executionHolder.holderId && this.#executionHolder.source === "open") {
        // The SAME instance holds its INITIAL-open ownership and its runtime
        // execution is NOT active (the resume act IS the new explicit
        // decision): release the initial ownership and acquire a NEW one.
        // A source "resume" holder is an ACTIVE resumed execution — the
        // second resume stays REFUSED (ownership_held, INT-30R-8).
        this.#ownershipRegistry.release({ missionId, holderId: this.#executionHolder.holderId });
        this.#executionHolder = undefined;
      } else {
        return fail("ownership_held", "second resume during an active execution is refused (INT-30R-8/W02): ownership held by " + currentOwnership.holderId);
      }
    }
    const holderId = "resume:" + operatorId + ":" + Date.now();
    const acq = this.#ownershipRegistry.acquire({ missionId, expectedEpoch: expectedEpoch as number, holderId });
    if (!acq.ok) {
      return fail("ownership_held", "second resume during an active execution is refused (INT-30R-8): " + acq.reason);
    }
    // 5. The FROZEN journal resume writer (QUARANTINED refused until
    // released; authorityFor re-checked; deadline_elapsed close preserved).
    // finally-style guard: ownership released if the commit fails.
    let committed = false;
    try {
      // W04-R-A (REV-B-003-05): the expectedEpoch acquired AT SNAPSHOT is
      // FORWARDED to the journal writer — the writer CAS (A's landed
      // expectedEpoch validation) is exercised END-TO-END (stale => ZERO
      // writes: no seq consumed, no line written, writer un-poisoned).
      // B-002 ignores expectedEpoch entirely (bit-identical).
      const epoch = this.#journal.resume({ missionId, operatorId, expectedEpoch: expectedEpoch as number });
      if (epoch !== (expectedEpoch as number) + 1) {
        return fail("epoch_cas_mismatch", "resumed epoch " + String(epoch) + " != expected " + String((expectedEpoch as number) + 1));
      }
      // W02: ownership BOUND TO THE EPOCH — the acquisition (expected epoch,
      // §7.3 CAS) is re-bound to the COMMITTED epoch so every entry point
      // sees the ownership tied to the resumed epoch.
      this.#ownershipRegistry.release({ missionId, holderId });
      const rebound = this.#ownershipRegistry.acquire({ missionId, expectedEpoch: epoch, holderId });
      if (!rebound.ok) {
        return fail("ownership_rebind_failed", "ownership could not be re-bound to the resumed epoch: " + rebound.reason);
      }
      this.#executionHolder = { holderId, resumeEpoch: epoch, source: "resume" };
      committed = true;
      return { ok: true, missionId, epoch, holderId };
    } catch (err) {
      const code = err instanceof AuthorityDeniedError
        ? "authority_denied"
        : err instanceof IllegalTransitionError
          ? "illegal_transition"
          : "journal_error";
      return fail(code, String(err));
    } finally {
      if (!committed) this.#ownershipRegistry.release({ missionId, holderId });
    }
  }

  /** B-003 (spec §3.2-C / §3.4.1): AUTHENTICATED quarantine release —
   *  QUARANTINED => OPEN, exclusively through the authorized, verifiable
   *  transition (the journal writer enforces QUARANTINED + ALL-resolved
   *  pre-append; the pre-check mirrors it). Refusals propagate as
   *  structured errors (B003RefusalError). */
  releaseQuarantine(missionId: string, input: { operatorId: string; authContext?: unknown }): ReleaseQuarantineReport {
    if (typeof missionId !== "string" || missionId.length === 0) {
      throw new B003RefusalError("invalid_missionId", String(missionId), "missionId must be a non-empty string");
    }
    const operatorId = input?.operatorId;
    if (typeof operatorId !== "string" || operatorId.length === 0) {
      throw new B003RefusalError("authority_refused", missionId, "operatorId must be a non-empty string");
    }
    // Authority gate (action "release_quarantine") — absent/denied => zero
    // writes, structured refusal.
    const auth = this.#authorizeAct(missionId, operatorId, "release_quarantine", input?.authContext);
    if (!auth.allowed) {
      throw new B003RefusalError("authority_denied", missionId, "release_quarantine refused: authority " + (auth.reason ?? "denied"));
    }
    try {
      if (this.#ownsJournal && !this.#journalOpened) { this.#journal.open(); this.#journalOpened = true; }
    } catch (err) {
      throw new B003RefusalError("journal_unavailable", missionId, String(err));
    }
    let m: MissionState | undefined;
    try { m = this.#journal.state(missionId); } catch (err) {
      throw new B003RefusalError("journal_unavailable", missionId, String(err));
    }
    if (!m) throw new B003RefusalError("unknown_mission", missionId, "no journal record for mission " + missionId);
    if (m.status !== "QUARANTINED") {
      throw new B003RefusalError("not_quarantined", missionId, "release_quarantine refused: mission is " + m.status + ", not QUARANTINED");
    }
    // Pre-append revalidation mirror (the journal writer enforces the same
    // rule): ALL dispatches resolved by the unified predicate.
    const unres = [...m.dispatches.values()].filter((d) => !isDispatchResolvedB003(d));
    if (unres.length > 0) {
      throw new B003RefusalError("unresolved_effects", missionId, "release_quarantine refused: dispatch " + unres[0].dispatchKey + " is not resolved (spec §3.2-B)");
    }
    try {
      this.#journal.reconcileAttest({ missionId, action: "release_quarantine", operatorId });
    } catch (err) {
      throw new B003RefusalError("journal_refused", missionId, String(err));
    }
    return { missionId, released: true };
  }

  /** B-003 (§7 / binding conditions 1+3): the chat() BYPASS gate consumed
   *  by the runtime entry (chat.ts). Keys off the MISSION's persisted
   *  durabilityPolicy — NEVER the current kernel flag (policy_downgrade
   *  FORBIDDEN): a b003-v1 mission is NOT executable through a normal
   *  chat() call while UNRESOLVED/QUARANTINED or while execution ownership
   *  is held by another holder. Missions WITHOUT the policy: unchanged. */
  b003EntryGate(callerHolderId?: string): { ok: boolean; reason?: string } {
    // W02: the gate LOADS THE PERSISTED STATE FIRST (never gate before the
    // journal is readable) — a fresh kernel may not have loaded the journal,
    // and a recovered mission must never pass the gate unnoticed.
    let m: MissionState | undefined;
    try {
      if (this.#ownsJournal && !this.#journalOpened) { this.#journal.open(); this.#journalOpened = true; }
      m = this.#journal.state(this.#options.missionId);
    } catch {
      return { ok: false, reason: "journal_unreadable — fail closed (spec §7)" };
    }
    // INITIAL launch: no persisted record at all => the gate passes; the
    // openMission binding ACQUIRES the initial ownership (b003-v1) or keeps
    // the exact B-002 behaviour (no policy).
    if (!m) return { ok: true };
    // Keys off the MISSION's persisted policy, NEVER the current kernel
    // flag (policy_downgrade FORBIDDEN). Missions WITHOUT the policy: the
    // unchanged B-002 behaviour (bit-identical).
    if (m.durabilityPolicy !== "b003-v1") return { ok: true };
    if (m.status === "UNRESOLVED" || m.status === "QUARANTINED") {
      return {
        ok: false,
        reason: "mission is " + m.status + " — it requires the authenticated reconcile/resume path (spec §7); a normal chat() invocation must not execute it",
      };
    }
    // CONTINUATION of a persisted b003-v1 mission: ownership is a MANDATORY
    // execution precondition. ABSENCE of ownership is NEVER authorization
    // (a recovered mission with NO holder is REFUSED); presenting a
    // holderId does NOT authorize a second launch either — a NEW explicit
    // authenticated resume act (epoch CAS + fresh ownership) is required
    // (spec §7.6/§7.7). Two invocations with the SAME holderId both passing
    // is structurally impossible: the active execution holds the ownership
    // and any normal entry is refused.
    const ownership = this.#ownershipRegistry.active(this.#options.missionId);
    if (!ownership) {
      return {
        ok: false,
        reason: "recovered/persisted b003-v1 mission with NO execution ownership — execution REFUSED; a NEW explicit authenticated resume (epoch CAS + ownership acquisition) is required (spec §7.6/§7.7)",
      };
    }
    return {
      ok: false,
      reason: "persisted b003-v1 mission: a normal chat() entry is NEVER an execution path — the mission requires the authenticated resume continuation (holder " + ownership.holderId + " active; a second launch, even with the same holderId, is refused)",
    };
  }

  /** W01: build the RECOVERY CONTEXT the runtime CONSUMES to continue a
   *  RESUMED mission from its durable state (NEVER restart at zero):
   *  cumulative turn counters, recovered observations, goal/remaining-work
   *  lineage (WorkUnitRef[]), the resolved-effects history and the durable
   *  budget floors — built from the journal + checkpoint (verifiable
   *  reconstruction). Throws when no recoverable state exists (fail
   *  closed — progress is never invented). */
  buildRecoveryContext(missionId: string): RecoveryContext {
    if (typeof missionId !== "string" || missionId.length === 0) {
      throw new Error("B-003-W01: buildRecoveryContext requires a non-empty missionId");
    }
    try {
      if (this.#ownsJournal && !this.#journalOpened) { this.#journal.open(); this.#journalOpened = true; }
    } catch (err) {
      throw new Error("B-003-W01: journal unavailable — " + String(err));
    }
    let m: MissionState | undefined;
    try { m = this.#journal.state(missionId); } catch (err) {
      throw new Error("B-003-W01: journal unreadable — " + String(err));
    }
    if (!m) throw new Error("B-003-W01: unknown mission " + missionId + " — no recovery context can be built (fail closed)");
    const cp = m.lastCheckpoint;
    if (!cp) throw new Error("B-003-W01: no durable checkpoint — recovery refused (spec §6.1: never invent progress)");
    // W06: the counters are RECONSTRUCTED from the journal within the
    // CURRENT runtime (never deferred; B-N05 monotonicity preserved).
    this.#syncStagnationFromJournal();
    const observations = (cp.observations ?? []).map((o) => ({
      ref: o.ref,
      contentHash: o.contentHash,
      ...(o.content !== undefined ? { content: o.content } : {}),
    }));
    const resolvedEffects: RecoveryContext["resolvedEffects"] = [];
    for (const d of m.dispatches.values()) {
      if (!isDispatchResolvedB003(d)) continue;
      let outcome: "applied" | "not_applied" | undefined;
      if (d.effectSettled && (d.effectState === "applied" || d.effectState === "not_applied")) {
        outcome = d.effectState;
      } else {
        // Forward-compatible: the fold may retain the attested outcome;
        // the kernel's own record covers the non-restart case. An
        // undeterminable outcome is NEVER fabricated.
        const att = (d as unknown as Record<string, unknown>).attestedOutcome;
        if (att === "applied" || att === "not_applied") outcome = att;
        else outcome = this.#attestedOutcomes.get(d.dispatchKey);
      }
      if (outcome === undefined) continue;
      resolvedEffects.push({
        dispatchKey: d.dispatchKey,
        toolName: typeof d.toolName === "string" ? d.toolName : "",
        argsHash: typeof d.argsHash === "string" ? d.argsHash : "",
        outcome,
      });
    }
    return {
      missionId,
      resumeEpoch: m.resumeEpoch,
      turnCount: cp.goalRef.turnCount,
      turnsCompleted: cp.progress.turnsCompleted,
      observations,
      goal: {
        ...(cp.goalRevision !== undefined ? { goalRevision: cp.goalRevision } : {}),
        workUnits: this.#workUnitsFromCheckpoint(cp),
        ...(Array.isArray(cp.remainingWork?.pendingIntents) ? { pendingIntents: cp.remainingWork!.pendingIntents } : {}),
      },
      resolvedEffects,
      budgets: { ...m.committedBudgets },
      deadlineAt: m.deadlineAt ?? cp.deadlineAt ?? this.#options.deadlineAt,
    };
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
    // W04-R-B (REV-B-003-05): the OPERATIONAL close requires the caller to
    // HOLD operational ownership (keyed off the MISSION's persisted policy):
    // a second instance / a READ_ONLY re-attach can NOT close a mission
    // belonging to an active execution — even when it cannot release its
    // ownership. The operator-requested EXPLICIT close is a DISTINCT act
    // (closeMissionByOperator — OperatorAuthority action "close").
    if (m && m.durabilityPolicy === "b003-v1") {
      const exec = this.#executionHolder;
      if (!exec) {
        throw new B003RefusalError("ownership_required", this.#options.missionId, "the operational close requires the caller to hold execution ownership — a foreign or READ_ONLY instance cannot close a mission belonging to an active execution (W04-R-B)");
      }
      let active: ExecutionOwnership | undefined;
      try { active = this.#ownershipRegistry.active(this.#options.missionId); } catch { active = undefined; }
      if (!active || active.holderId !== exec.holderId) {
        throw new B003RefusalError("ownership_not_held", this.#options.missionId, "the operational close requires the ACTIVE ownership of this execution — refused (W04-R-B; active holder: " + (active ? active.holderId : "none") + ")");
      }
    }
    // W02-R: entering the terminal path ENDS this kernel's runtime
    // execution (whatever the close outcome — the invocation is over).
    this.#runtimeExecutionActive = false;
    if (m && m.status !== "QUARANTINED") {
      // Quarantine-worthy uncertain dispatches. W04-R-C (REV-B-003-05):
      // under b003-v1 the B-003 resolution semantics apply — a dispatch
      // RESOLVED by the unified predicate (conclusive attestation) is NO
      // LONGER quarantine-worthy even when its transport failed; the
      // historical B-002 predicate is UNCHANGED for B-002 missions.
      const mPolicy = m.durabilityPolicy;
      const dispatches = m.dispatches;
      const uncertain = [...dispatches.values()].filter((d) =>
        mPolicy === "b003-v1" ? dispatchIsUncertain(d) && !isDispatchResolvedB003(d) : dispatchIsUncertain(d),
      );
      if (uncertain.length > 0) {
        this.#journal.quarantine({ missionId: this.#options.missionId, reason: "effect_unknown", dispatchKey: uncertain[0].dispatchKey });
        // B-003 (§7.6): a terminal path (quarantined) releases the
        // execution-lifetime ownership.
        this.#releaseExecutionOwnership();
      }
    }
    // The writer's own closeMission applies the shared invariant over the
    // folded state: a refused close over a still-uncertain dispatch throws
    // (no durable closed line) instead of being swallowed.
    this.#journal.closeMission({ missionId: this.#options.missionId, terminalReason });
    // B-003 (§7.6): the closed terminal path releases ONLY the ownership
    // actually held (holder-verified).
    this.#releaseExecutionOwnership();
  }

  /** W04-R-B (REV-B-003-05): the EXPLICIT post-reconciliation close through
   *  the OperatorAuthority action "close". The operator-requested explicit
   *  close and the operational close of an authorized execution
   *  (closeMission) are DISTINCT acts: this one crosses the authority
   *  surface (action "close") and NEVER requires holding operational
   *  ownership — the journal writer enforces the close invariant
   *  (post-reconciliation for b003-v1: a close over an unresolved
   *  non-idempotent dispatch throws; QUARANTINED requires
   *  release_quarantine first). A second instance can NOT close a mission
   *  belonging to an ACTIVE execution: the writer refuses it while effects
   *  are unresolved. Ownership is released ONLY when actually held
   *  (holder-verified). */
  closeMissionByOperator(input: { missionId: string; operatorId: string; authContext?: unknown; terminalReason: string }): { ok: true; missionId: string } | { ok: false; code: string; reason: string } {
    const missionId = input?.missionId;
    if (typeof missionId !== "string" || missionId.length === 0) {
      return { ok: false, code: "invalid_missionId", reason: "missionId must be a non-empty string" };
    }
    const operatorId = input?.operatorId;
    if (typeof operatorId !== "string" || operatorId.length === 0) {
      return { ok: false, code: "authority_refused", reason: "operatorId must be a non-empty string" };
    }
    const terminalReason = input?.terminalReason;
    if (typeof terminalReason !== "string" || terminalReason.length === 0) {
      return { ok: false, code: "invalid_terminal_reason", reason: "terminalReason must be a non-empty string" };
    }
    // 1. Authority gate (action "close") — absent/denied => ZERO writes.
    const auth = this.#authorizeAct(missionId, operatorId, "close", input?.authContext);
    if (!auth.allowed) return { ok: false, code: "authority_denied", reason: auth.reason ?? "" };
    try {
      if (this.#ownsJournal && !this.#journalOpened) { this.#journal.open(); this.#journalOpened = true; }
    } catch (err) {
      return { ok: false, code: "journal_unavailable", reason: String(err) };
    }
    let m: MissionState | undefined;
    try { m = this.#journal.state(missionId); } catch (err) {
      return { ok: false, code: "journal_unavailable", reason: String(err) };
    }
    if (!m) return { ok: false, code: "unknown_mission", reason: "no journal record for mission " + missionId };
    if (m.status === "CLOSED") return { ok: false, code: "mission_closed", reason: "a closed mission is terminal (frozen)" };
    // W04-R1 (REV-B-003-06): an explicit post-reconciliation close REFUSES
    // a mission with ACTIVE operational ownership — effect resolution is
    // NOT execution termination (Ordis can be mid-inference with every
    // prior dispatch resolved). A future authorized-interruption path must
    // FIRST stop the execution, THEN close. No mission-cancellation
    // infrastructure is added now. Keyed off the persisted policy.
    if (m.durabilityPolicy === "b003-v1") {
      let activeOwner: ExecutionOwnership | undefined;
      try {
        activeOwner = this.#ownershipRegistry.active(missionId);
      } catch {
        // W04-R2 (REV-B-003-07): a registry lookup FAILURE is NOT interpreted
        // as absence of ownership — an unknown condition is never read as a
        // favourable one. Refuse structurally (zero writes, mission not closed).
        return { ok: false, code: "ownership_registry_unavailable", reason: "Cannot establish absence of active ownership — the ownership registry lookup failed (W04-R2)" };
      }
      if (activeOwner) {
        return { ok: false, code: "active_ownership", reason: "mission " + missionId + " has active operational ownership (holder " + activeOwner.holderId + ") — an explicit operator close is refused while an execution is active; stop the execution first (W04-R1)" };
      }
    }
    // 2. The writer enforces the close invariant (post-reconciliation).
    try {
      this.#journal.closeMission({ missionId, terminalReason });
    } catch (err) {
      return { ok: false, code: err instanceof IllegalTransitionError ? "illegal_transition" : "journal_error", reason: String(err) };
    }
    // 3. Release ONLY the ownership actually held (holder-verified).
    this.#releaseExecutionOwnership();
    return { ok: true, missionId };
  }

  close(): void {
    // W02: a kernel teardown releases ITS OWN execution ownership (holder
    // verified — a foreign instance can never release it).
    this.#releaseExecutionOwnership();
    if (!this.#ownsJournal) return; // shared writer: the owner closes it
    try { this.#journal.close(); } catch { /* best effort */ }
  }
}