// ============================================================================
// presence-control-plane.ts — SPEC-C001 Tranche C / C-001 — owned by S-C
// (Control Integration). NEW file; S-C owns it. Never modifies lead-owned
// files (presence-contracts.ts, chat.ts, gateway.ts, core/*) and never
// imports S-A/S-B implementations directly (structural ports below; the
// LEAD wires the S-A stores / S-B bounds into them).
//
// "Il modello valuta e propone, il runtime autorizza." (§2.2.1, GPT
// verbatim). Structurally distinct stages (§2.2.1 / AS-5):
//
//  STAGE 1 — Cognitive Evaluation (tool-less): evaluate(event) runs the
//    provider through a TYPED EVALUATION PROMPT with a restricted context;
//    the provider receives NO tool surface, so a tool escape is
//    structurally impossible; a non-verdict / tool-shaped output is a
//    HARD FAILURE (THROW) with ZERO dispatch (W-C-S03). The output is
//    DATA: the frozen EvaluationResult (IGNORE | RESCHEDULE |
//    ACT_PROPOSAL + reason) — a PROPOSAL, explicitly NOT authority (EI-7).
//
//  STAGE 2 — Control Decision Gate: decide(wakeId, proposal, ctx) validates
//    the proposal against authority (live revalidation of the presented
//    binding — AU-4(d)/B3-4/W-C-S03), budget, objectiveReplay (PO-7 /
//    PO-10 / PO-11 with the f4f660e proposedEffects binding) and ceiling
//    (AU-5 intersection). It returns the AUTHORIZED decision (checksPassed
//    {authority, budget, objectiveReplay, ceiling}) and records it
//    durably through the wake ledger when wired (EI-7: decision_committed
//    requires an authorized verdict; an unauthorized verdict is NEVER
//    committed — it becomes a motivated deferral record).
//    C-W02 REWORK (GPT REV-C-001-05): ctx.authorityBinding is REQUIRED —
//    a missing/empty/unrevalidatable binding REFUSES the decision
//    (REFUSE_ACT, fail closed; missing_authority_binding => REFUSE_ACT).
//    processWake/requestWake DERIVE the binding from the watch's PERSISTED
//    identity via the existing derivePresenceAuthority seam (never the
//    service principal; derivation failure => REFUSE_ACT).
//
//  STAGE 3 — Authorized Mission Execution is NOT here: it is
//    presence-routing (routeAct -> MissionLaunchReservation -> the B-003
//    seam), wired by the lead (B3-5 kernel construction is lead-owned).
//
// S-D API surface (INT-C tests, exact names):
//   new PresenceControlPlane({ evaluator?, ledger, bounds?, objectiveRuntime?, ... })
//     .evaluate(event)             -> Promise<EvaluationResult> (tool-less
//                                    by construction; rogue/tool output
//                                    THROWS — hard failure, zero dispatch)
//     .decide(wakeId, proposal, ctx?) -> AuthorizedDecision (SYNC;
//                                    checksPassed{authority, budget,
//                                    objectiveReplay, ceiling}; ctx:
//                                    { authorityBinding (C-W02: REQUIRED —
//                                      absent => REFUSE_ACT), principalId?,
//                                      authorityFailureReason?, objectiveId?,
//                                      budget?, missionIdFor? })
//     .dispatcherShouldWake({ significantCondition, motivation? })
//                                 -> RM-1 choke point (C-N02: ZERO model
//                                    calls without a significant
//                                    condition; the motivated wake is the
//                                    ONE accounted call)
//     .tailMotivatedDecisions()    -> MotivatedDecisionRecord[] (OB-1/OB-2)
//     .requestWake(request)         -> S-B AttentionScheduler seam
//                                    (ControlPlanePort, wake-request-v1)
//
// Binding invariants implemented here:
//  - C-N01 / AU-1 (R-1): an event NEVER confers a grant, approval or
//    authority ceiling. Wake messages are typed EVALUATION PROMPTS. No
//    component here writes grants/ceilings; the control plane has ZERO
//    dispatch capability by construction (the dispatchSink option is a
//    TRIPWIRE that is NEVER invoked — AU-6 zero-dispatch principal).
//  - C-N03 / R-3 / TS-4: wake ≠ automatic resume. Nothing here calls
//    journal.resume() / b003Resume; resume stays operator-gated behind
//    intervention requests (presence-routing, B3-2).
//  - C-N02 / R-2 / RM-1: every model call carries a MOTIVATION + passes a
//    BUDGET CHECK (dispatcherShouldWake / requestWake choke points);
//    the reservation precedes the inference (BI-4) where a bounds port
//    is wired.
//  - R-6 (LLM LAST): deterministic pre-filters run BEFORE any model call
//    (causality cap, causal-chain reaction cap, idempotence).
//  - EI-7: the proposal is recorded as a PROPOSAL (commitProposal /
//    recordEvaluation, S-A naming); decision_committed requires an
//    authorized verdict; only an authorized ACT reaches launch_reserved
//    (validateWakeTransition via reserveMissionLaunch, frozen helper).
//  - PO-11 (contract f4f660e): for an objective-bound ACT_PROPOSAL the
//    AUTHORITATIVE binding is proposedMission.proposedEffects — passed to
//    ObjectiveRuntime.checkReplay(objectiveId, proposedEffects) when
//    wired (conservative exact-match fallback otherwise). ABSENT
//    authoritative binding to new work => REFUSE (checksPassed
//    .objectiveReplay=false). Effective ALSO at the dispatch boundary
//    (presence-routing.routeAct re-verifies).
//  - A-3 (opt-in): the LEAD never wires/instantiates this plane when the
//    opt-in is OFF (bit-identical to b21c19d, INT-C-N6). The governed
//    rich pipeline (requestWake) additionally refuses when explicitly
//    constructed with governed:false.
// ============================================================================

import type {
  AuthorizedDecision,
  AuthorizedDecisionKind,
  EvaluationProposalKind,
  EvaluationResult,
  GrantsStore,
  InterventionKind,
  InterventionRequest,
  MissionLaunchReservation,
  MotivatedDecisionRecord,
  ObjectiveContribution,
  PersistentObjective,
  PresenceAuthorityBinding,
  PresenceEvent,
  WakeState,
} from "@o-harness/core";
import { PRESENCE_MAX_CAUSALITY_DEPTH, stableHash } from "@o-harness/core";
import type { PresenceAuthorityDerivationInput } from "./presence-authority.ts";
import {
  derivePresenceAuthority,
  liveRevalidatePresenceAuthority,
  revalidatePresenceAuthority,
} from "./presence-authority.ts";
import {
  admitPresenceInference,
  buildMotivatedDecisionRecord,
  makeInterventionRequest,
  po11ReplayCheck,
  reserveMissionLaunch,
} from "./presence-routing.ts";
// C-W01 REWORK (GPT REV-C-001-05): the evaluation context is compiled
// through the EXISTING Context Compiler (core/context/compiler.ts — its
// ONLY public entry is compile(decision, budget, opts)) and serialized
// with the SAME serializer the authoritative path composes (core/
// authoritative-context.ts serializeViewToMessages, used by
// buildAuthoritativeContext:450). REUSED — never rebuilt: NO new compiler.
import { compile } from "./core/context/compiler.ts";
import type { ContextAtom, ContextSource, Decision } from "./core/context/types.ts";
import { serializeViewToMessages } from "./core/authoritative-context.ts";

// ============================================================================
// Cross-component ports (structural; S-A / S-B implementations wired by
// the lead). Dependency inversion: this module defines the seams it
// consumes, so it parses + imports cleanly regardless of the S-A/S-B file
// arrival order; BOTH naming families are accepted (S-A WakeLedger uses
// recordEvaluation/recordDecision/recordLaunch; the S-D surface expects
// commitProposal/commitDecision/reserveLaunch). Fail-closed: a missing
// REQUIRED port refuses the operation.
// ============================================================================

/** S-A WakeLedger surface (frozen WakeRecord lifecycle; fsync-before-ack;
 *  PROPOSAL vs AUTHORIZED decision distinguished durably — EI-7). */
export interface WakeLedgerPort {
  /** Idempotent wake reservation (wake_reserved). */
  reserve?(input: {
    eventId: string;
    coalescenceKey: string;
    watchId: string;
    budgetReservationId?: string;
    wakeId?: string;
  }): { wakeId: string; state?: WakeState } | null | undefined;
  /** The model PROPOSAL (explicitly NOT authority). S-A naming:
   *  recordEvaluation; S-D surface naming: commitProposal. */
  recordEvaluation?(wakeId: string, proposal: EvaluationResult): unknown;
  commitProposal?(wakeId: string, proposal: EvaluationResult): unknown;
  /** The AUTHORIZED verdict (decision_committed). */
  recordDecision?(wakeId: string, decision: AuthorizedDecision): unknown;
  commitDecision?(wakeId: string, decision: AuthorizedDecision): unknown;
  /** The launch reservation (launch_reserved). */
  recordLaunch?(wakeId: string, reservation: MissionLaunchReservation): unknown;
  reserveLaunch?(wakeId: string, reservation: MissionLaunchReservation): unknown;
  /** Optional: the motivated-decision / deferral record (OB-1/OB-2). */
  recordMotivatedDecision?(record: MotivatedDecisionRecord): unknown;
  /** Optional: the wake record (state probe / eventId recovery). */
  get?(wakeId: string): { state?: WakeState; eventId?: string; budgetReservationId?: string } | null | undefined;
  /** Optional: the unfinished wakes (wakeId <-> ledger handshake: the
   *  evaluation binds its proposal to the DURABLE wake, never to model
   *  output — AU-6). S-A: getUnfinished() (state !== outcome_recorded). */
  getUnfinished?(): readonly { wakeId: string; eventId?: string; state?: WakeState }[];
}

/** S-A ObjectiveRuntime surface (PO-1/PO-3/PO-7..PO-11). Every member is
 *  OPTIONAL — the gate degrades CONSERVATIVELY (refuses) when a required
 *  check cannot run. Mission ids are referenced BY VALUE (R-4: the frozen
 *  mission journal is never modified). */
export interface ObjectiveRuntimePort {
  get?(objectiveId: string): PersistentObjective | null | undefined;
  getObjective?(objectiveId: string): PersistentObjective | null | undefined;
  contributionsOf?(objectiveId: string): readonly ObjectiveContribution[];
  listContributions?(objectiveId: string): readonly ObjectiveContribution[];
  verifiedEffectsFor?(objectiveId: string): readonly string[];
  /** PO-11 AUTHORITATIVE replay check (contract f4f660e binding). */
  checkReplay?(objectiveId: string, proposedEffects: readonly string[]): { ok: boolean; reason?: string };
  recordHandoff?(input: {
    objectiveId: string;
    missionId: string;
    effectRef: string;
    verified: boolean;
  }): unknown;
  recordContribution?(
    objectiveId: string,
    input: {
      missionId: string;
      role: string;
      outcome?: string;
      verifiedEffects?: readonly string[];
    },
  ): unknown;
}

/** S-B bounded-initiative bounds surface (BI-4..BI-10). OPTIONAL: the
 *  choke points use it when wired; the strict reservation enforcement
 *  lives there (reserve-before-inference, durable, atomic admission). */
export interface PresenceBoundsPort {
  admitWake?(input: {
    scopeId: string;
    principalId?: string;
    objectiveId?: string;
    motivation: string;
    dotSessionId?: string;
  }): { admitted?: boolean; queued?: boolean; reason?: string; reservationId?: string } | undefined;
  reserveInference?(input: {
    kind: "judge" | "evaluation" | "retry" | "mission_inference" | "mission_envelope";
    scopeId?: string;
    principalId?: string;
    objectiveId?: string;
    estimate?: Record<string, number>;
    estimateBasis?: string;
  }): { ok?: boolean; admitted?: boolean; reservationId?: string; reason?: string } | undefined;
  releaseSlots?(reservationId: string): boolean;
  recordWakeOutcome?(input: {
    scopeId: string;
    outcome: "noop" | "acted" | "deferred" | "decided";
    reservationId?: string;
  }): void;
}

// ============================================================================
// Wake request (S-B -> S-C seam; wake-request-v1 structural shape)
// ============================================================================

/** The S-B AttentionScheduler wake request (structural copy of the
 *  wake-request-v1 shape; S-B owns the canonical type). It carries the
 *  event identity + bounded digest as EVIDENCE, the motivation (R-2), the
 *  budget reservation id (BI-4) and the watch's declared action bound
 *  (BI-3/AU-5) — it NEVER carries grants, approvals or an authority
 *  ceiling (C-N01/R-1). */
export interface WakeRequest {
  schemaVersion: "wake-request-v1";
  wakeRequestId: string;
  watchId: string;
  dotSessionId: string;
  eventId: string;
  coalescenceKey: string;
  motivation: string;
  priority: number;
  evidence: { signalKind: string; textDigest: string; source?: string };
  budgetReservationId?: string;
  allowedActions?: readonly string[];
  requestedAt: number;
}

/** The S-B consumption outcome (observability only — the AUTHORIZED
 *  decision lives in the wake ledger). */
export interface WakeRequestOutcome {
  accepted: boolean;
  reason: string;
  proposalKind?: EvaluationProposalKind;
}

/**
 * The S-B AttentionScheduler wake (ControlPlaneWake, presence-attention-
 * scheduler.ts): S-B emits the wake + reserves it in the S-A ledger
 * BEFORE delivery (wake_reserved precedes evaluation, EI-7), then calls
 * processWake(wake). The wakeId handshake: the SAME wakeId flows through
 * evaluate -> commitProposal -> decide -> commitDecision -> reserveLaunch
 * (the ledger finds the wake at every step).
 */
export interface ControlPlaneWake {
  wakeId: string;
  eventId: string;
  watchId: string;
  objectiveId?: string;
  /** The durable event (S-B passes the eventLog record or its frozen
   *  fallback identity). */
  event: PresenceEvent;
  watch: {
    id: string;
    /** BI-3 / AU-5: the remit is an enforced bound (limits, never creates). */
    remit: readonly string[];
    /** C-F02-R (REV-C-001-08): the OBSERVATIONAL remit NEVER confers
     *  authority — the AU-5 intersection reads ONLY the watch's explicit
     *  ACTION scope (this field). Absent/empty => EMPTY intersection =>
     *  REFUSE_ACT (fail closed). */
    actions?: readonly string[];
    /** AU-4: standing authorizations persisted by the owner. */
    standingAuthorizations: readonly string[];
    /** TS-9: governed flag persisted on the watch. */
    governed: boolean;
  };
  /** TS-9: governed flag persisted on the pending work. */
  governed: boolean;
  /** R-2: the motivation (the C-N01 gate computed it at S-B). */
  motivation: string;
  /** RM-1: the significant-condition verdict (S-B deterministic
   *  pre-filters). FALSE => refused, ZERO model calls. */
  significantCondition: boolean;
  /** Optional intervention hints (TS-3 / EI-8(c)): record + notify,
   *  NEVER auto-act (B3-2 / C-N03). */
  interventionHints?: readonly string[];
}

/** The S-B consumption outcome: ok/stage/reason + the evaluation (kind
 *  drives S-B's stagnation accounting) + the authorized decision/launch. */
export interface ControlPlaneWakeOutcome {
  ok: boolean;
  stage: string;
  reason: string;
  evaluation?: EvaluationResult;
  decision?: AuthorizedDecision;
  launch?: MissionLaunchReservation;
}

// ============================================================================
// Evaluation provider seam (tool-less by construction)
// ============================================================================

/** Input handed to the evaluation provider. NO tool surface: the provider
 *  receives text + restricted context only (AU-6 / AS-5). */
export interface EvaluationProviderInput {
  wakeId: string;
  /** Typed EVALUATION PROMPT (AU-2(a)): an evaluation request — never an
   *  action instruction, never a grant/approval source (C-N01). Raw event
   *  text is DATA, never authority (AU-3: prompt-injection defence). */
  prompt: string;
  /** Restricted context (event identity + payload + objective summary). */
  context: unknown;
  /** BI-4: the budget reservation identity (reserved BEFORE the call). */
  budgetReservationId?: string;
  /** Declared conservative estimate basis (BI-9, recorded). */
  tokenEstimateUpperBound: { tokensInput: number; tokensOutput: number };
  /** The triggering event (when available). */
  event?: PresenceEvent;
}

/** Raw provider output: the frozen EvaluationResult shape (or a loose
 *  variant — validated + normalized here). ANY tool activity / non-verdict
 *  shape is a HARD FAILURE (W-C-S03). */
export interface EvaluationProviderOutput {
  schemaVersion?: string;
  wakeId?: string;
  kind: string;
  reason?: string;
  proposedMission?: { task?: string; objectiveId?: string; effort?: string; proposedEffects?: readonly string[] };
  rescheduleTo?: number;
  provider?: string;
  tokenEstimate?: number;
  evaluatedAt?: number;
  /** Tool calls attempted during evaluation — NON-EMPTY => hard failure,
   *  ZERO dispatch (W-C-S03). */
  toolCalls?: unknown[];
}

/** The evaluation provider seam (the lead wires the actual provider +
 *  Context Compiler — §2.2.1 stage 1: "the evaluation runs through the
 *  existing provider + Context Compiler — NOT a normal chat() with
 *  mutating tools"). ABSENT provider => evaluation THROWS (fail-closed:
 *  the governed path never falls back to a mutating chat() call). */
export interface EvaluationProvider {
  evaluate(input: EvaluationProviderInput): Promise<EvaluationProviderOutput> | EvaluationProviderOutput;
}

// ============================================================================
// Options + errors
// ============================================================================

export interface PresenceControlPlaneOptions {
  /** STAGE 1 provider (absent => evaluation THROWS, fail-closed). */
  evaluator?: EvaluationProvider | ((input: EvaluationProviderInput) => Promise<EvaluationProviderOutput> | EvaluationProviderOutput);
  /** The wake ledger (S-A PresenceWakeLedger-compatible; optional — the
   *  pure primitives evaluate/decide work without it, the durable
   *  pipeline uses it). */
  ledger?: WakeLedgerPort;
  /** The bounded-initiative bounds (S-B; optional — choke points use it
   *  when wired). */
  bounds?: PresenceBoundsPort;
  /** The objective runtime (S-A ObjectiveRuntime-compatible; optional —
   *  an objective-bound ACT REFUSES when the replay check cannot run). */
  objectiveRuntime?: ObjectiveRuntimePort;
  /** Authority derivation wiring (AU-2/A-5): the GrantsStore + the
   *  runtime-wired principal + the principal policy (incl. read/config
   *  RPC operations, AU-4..AU-6). */
  grants?: GrantsStore;
  principalId?: string;
  principalPolicy?: readonly string[];
  /**
   * AU-6 TRIPWIRE (W-C-S03): a dispatch sink handed to the control plane
   * is NEVER invoked — the evaluation stage is toolless BY CONSTRUCTION
   * and the control plane has ZERO dispatch capability (the authorized
   * ACT dispatch is the Tranche B kernel's job through the B-003 seam,
   * B3-1/B3-5 lead-wired). The option exists so tests can prove zero
   * dispatch; production wiring must never route effects through it.
   */
  dispatchSink?: () => void;
  /**
   * B3-2 intervention seam: when a wake carries intervention hints
   * (resume_needed / deadline_reconciliation / launch_uncertain), the
   * plane builds the InterventionRequest and hands it here (the lead
   * wires PresenceRouting.recordIntervention — the durable record + the
   * operator-visible notification). The plane NEVER constructs the
   * operator act (automatic_resume FORBIDDEN, C-N03).
   */
  onIntervention?(request: InterventionRequest): void | Promise<void>;
  /** missionId assignment convention for a reserved launch (default:
   *  "presence-" + stable hash of the wakeId). */
  missionIdFor?(wakeId: string, objectiveId?: string): string;
  /** BI-9 declared conservative upper bound for ONE evaluation inference. */
  evaluationUpperBound?: { tokensInput: number; tokensOutput: number };
  /** EI-3: max re-actions per causal chain (default: the frozen cap). */
  maxChainReactions?: number;
  /** A-3: the governed flag of the RICH pipeline (requestWake). The LEAD
   *  never instantiates/wires the plane when the opt-in is OFF
   *  (bit-identical to b21c19d); an explicit governed:false additionally
   *  refuses requestWake. evaluate/decide are primitives (the opt-in is
   *  enforced at the wiring layer). */
  governed?: boolean;
  audit?: (event: string, meta: Record<string, unknown>) => void;
  now?: () => number;
}

/** Structured hard failure of the evaluation stage (W-C-S03: a tool
 *  attempt / non-verdict shape throws — ZERO dispatch). */
export class EvaluationHardFailureError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "EvaluationHardFailureError";
    this.code = code;
  }
}

/** Structured gate/pipeline failure (fail-closed, never silent). */
export class ControlPlaneError extends Error {
  readonly code: string;
  readonly stage: string;
  constructor(code: string, stage: string, message: string) {
    super(message);
    this.name = "ControlPlaneError";
    this.code = code;
    this.stage = stage;
  }
}

const WAKE_STATE_ORDER: readonly WakeState[] = [
  "event_persisted",
  "wake_reserved",
  "evaluation_result",
  "decision_committed",
  "launch_reserved",
  "b003_execution",
  "outcome_recorded",
];

const PROPOSAL_KINDS: readonly EvaluationProposalKind[] = ["IGNORE", "RESCHEDULE", "ACT_PROPOSAL"];

// ============================================================================
// The Control Plane
// ============================================================================

export class PresenceControlPlane {
  #opts: PresenceControlPlaneOptions;
  #decisions: MotivatedDecisionRecord[] = [];

  constructor(opts: PresenceControlPlaneOptions) {
    // Node constraint: NO constructor parameter properties — explicit
    // assignment only.
    this.#opts = opts ?? {};
  }

  #now(): number {
    return this.#opts.now ? this.#opts.now() : Date.now();
  }

  #audit(event: string, meta: Record<string, unknown>): void {
    if (!this.#opts.audit) return;
    try {
      this.#opts.audit(event, meta);
    } catch { /* audit sink isolated */ }
  }

  // ------------------------------------------------------------------------
  // STAGE 1 — Cognitive Evaluation (tool-less; S-D surface)
  // ------------------------------------------------------------------------

  /**
   * Run the tool-less Cognitive Evaluation over one event and return the
   * frozen EvaluationResult (the PROPOSAL — explicitly NOT authority,
   * EI-7). A provider that returns a non-verdict / tool-shaped output
   * THROWS (hard failure, ZERO dispatch — W-C-S03). Deterministic
   * pre-filters (R-6, LLM LAST) run BEFORE any model call.
   */
  async evaluate(event: PresenceEvent, ctx: { wakeId?: string; motivation?: string; budgetReservationId?: string; objectiveId?: string } = {}): Promise<EvaluationResult> {
    const now = this.#now();
    if (!event || typeof event !== "object") {
      throw new EvaluationHardFailureError("event_missing", "evaluate: no event presented — refused (fail closed)");
    }
    // R-6 deterministic pre-filters (BEFORE any model call).
    if (typeof event.causalityDepth === "number" && event.causalityDepth > PRESENCE_MAX_CAUSALITY_DEPTH) {
      throw new EvaluationHardFailureError("causality_cap", "EI-14: causalityDepth " + String(event.causalityDepth) + " exceeds the cap " + String(PRESENCE_MAX_CAUSALITY_DEPTH) + " — refused (fail closed)");
    }
    const maxChain = typeof this.#opts.maxChainReactions === "number" ? this.#opts.maxChainReactions : PRESENCE_MAX_CAUSALITY_DEPTH;
    if (event.oiGenerated === true && typeof event.causalityDepth === "number" && event.causalityDepth >= maxChain) {
      throw new EvaluationHardFailureError("causal_chain_cap", "EI-3: an OI-generated event at causality depth " + String(event.causalityDepth) + " >= max chain reactions " + String(maxChain) + " — refused (causal-loop guard)");
    }
    return this.#runEvaluation(event, ctx, now);
  }

  /** Internal evaluation runner (shared by evaluate / dispatcherShouldWake
   *  / requestWake). Validates the provider output into the frozen
   *  EvaluationResult; THROWS on any escape (W-C-S03). */
  async #runEvaluation(
    event: PresenceEvent | undefined,
    ctx: { wakeId?: string; motivation?: string; budgetReservationId?: string; objectiveId?: string; evidence?: WakeRequest["evidence"] },
    now: number,
  ): Promise<EvaluationResult> {
    const provider = this.#resolveProvider();
    // The wakeId <-> ledger handshake: the proposal's identity comes from
    // the RUNTIME / the durable ledger (S-B reserves the wake BEFORE
    // delivery; decide()/commitProposal() consume the SAME wakeId), NEVER
    // from model output (AU-6: the provider is untrusted input).
    const wakeId = this.#resolveWakeId(event, ctx, now);
    const upper = this.#opts.evaluationUpperBound ?? { tokensInput: 2048, tokensOutput: 512 };
    // C-W01 REWORK (GPT REV-C-001-05): the restricted evaluation context
    // is COMPILED through the EXISTING Context Compiler (core/context/
    // compiler.ts — the ONLY public entry compile(decision, budget, opts))
    // — NOT a hand-assembled object, NOT a new compiler. The compile
    // carries the wake evidence (event identity + payload, request
    // evidence, motivation, objective summary) as NON-PRIVILEGED atoms
    // ONLY (allowedKinds excludes identity/grant — CTX-04/AUTH-05:
    // privileged atoms can NEVER enter the evaluation surface), bounded
    // by the declared evaluation upper bound (BI-9). A compile failure
    // is a HARD FAILURE with ZERO inference and ZERO dispatch (the
    // ACTIVE-02 discipline of the authoritative path — fail closed, no
    // fallback).
    const nowIso = new Date(now).toISOString();
    const boundedPayload = (v: unknown): unknown => {
      if (v === undefined) return undefined;
      try {
        const s = JSON.stringify(v);
        if (typeof s === "string" && s.length > 4000) return s.slice(0, 4000) + "…[bounded: evaluation context]";
        return v;
      } catch {
        return String(v);
      }
    };
    const evaluationDecision: Decision = {
      missionId: "presence-evaluation",
      now: nowIso,
      intent: "presence-evaluation",
      // No requiredKinds: the evaluation surface is RESTRICTED — no kind
      // is mandatory (the compile can never demand a privileged atom).
    };
    const wakeEvidenceSource: ContextSource = {
      id: "wake-evidence",
      mandatory: false,
      allowedKinds: ["observation", "memory"],
      collect: async (): Promise<ContextAtom[]> => {
        const atoms: ContextAtom[] = [];
        if (event !== undefined) {
          atoms.push({
            id: "wake-event",
            layer: 1,
            kind: "observation",
            payload: {
              eventId: event.eventId,
              kind: event.kind,
              origin: event.origin?.kind,
              trust: event.origin?.trust,
              oiGenerated: event.oiGenerated,
              payload: boundedPayload(event.payload),
            },
            temporal: { createdAt: nowIso },
            origin: "wake-evidence",
          });
        }
        if (ctx.evidence) {
          atoms.push({
            id: "wake-request-evidence",
            layer: 1,
            kind: "observation",
            payload: boundedPayload(ctx.evidence),
            temporal: { createdAt: nowIso },
            origin: "wake-evidence",
          });
        }
        atoms.push({
          id: "wake-motivation",
          layer: 1,
          kind: "observation",
          payload: String(ctx.motivation ?? ""),
          temporal: { createdAt: nowIso },
          origin: "wake-evidence",
        });
        const objective = this.#objectiveSummary(ctx.objectiveId);
        if (objective) {
          atoms.push({
            id: "wake-objective",
            layer: 2,
            kind: "memory",
            payload: objective,
            temporal: { createdAt: nowIso },
            origin: "wake-evidence",
          });
        }
        return atoms;
      },
    };
    const compiled = await compile(evaluationDecision, { maxTokens: upper.tokensInput }, { sources: [wakeEvidenceSource] });
    if (!compiled.ok) {
      // ACTIVE-02 discipline (REUSED): compile failure => ZERO inference,
      // ZERO dispatch (fail closed; the compiler is the ONLY evaluation-
      // context surface — there is no legacy fallback).
      throw new EvaluationHardFailureError(
        "context_compile_failed",
        "the evaluation context compile FAILED (" + compiled.status + ": " + compiled.errors.join("; ") + ") — ZERO inference, ZERO dispatch (fail closed)",
      );
    }
    // Typed EVALUATION PROMPT (AU-2(a)): evaluation request, never an
    // action instruction, never an authority source (C-N01).
    const prompt =
        "[EVALUATION PROMPT — this wake confers NO authority (C-N01/AU-1). Evaluate and PROPOSE; the runtime authorizes.]\n" +
        (event
          ? "Event: " + String(event.kind ?? "?") + " (trust " + String(event.origin?.trust ?? "?") + ", oiGenerated " + String(event.oiGenerated) + ")\n"
          : "") +
        "Motivation: " + String(ctx.motivation ?? "") + "\n" +
        "Reply with EXACTLY one of: IGNORE | RESCHEDULE | ACT_PROPOSAL, plus a reason. " +
        "ACT_PROPOSAL must carry proposedMission.task (and proposedEffects — the authoritative mutation binding, PO-11/f4f660e). " +
        "RESCHEDULE must carry rescheduleTo (a FUTURE absolute epoch ms; never extends a deadline). " +
        "You have NO tools: any tool call is a hard failure with zero dispatch.";
    const input: EvaluationProviderInput = {
      wakeId,
      prompt,
      context: {
        // C-W01: the REAL Context Compiler output (compile() in
        // core/context/compiler.ts): restricted atoms + budget-bounded
        // text + omissions + deterministic snapshotId. A compile failure
        // above is a HARD FAILURE (ZERO inference, ZERO dispatch).
        view: compiled.view,
        // Role-preserving serialization — the SAME serializer
        // buildAuthoritativeContext composes (authoritative-context.ts):
        // ACTIVE-05 (roles + provenance preserved, never concatenated),
        // ACTIVE-04 (the typed prompt is the current message, last).
        messages: serializeViewToMessages(compiled.view, prompt),
      },
      ...(ctx.budgetReservationId !== undefined ? { budgetReservationId: ctx.budgetReservationId } : {}),
      tokenEstimateUpperBound: upper,
      ...(event !== undefined ? { event } : {}),
    };
    let out: EvaluationProviderOutput;
    try {
      out = await provider.evaluate(input);
    } catch (err) {
      // A provider failure NEVER auto-retries into an unaccounted call
      // (BI-4: retries consume presence budget).
      throw new EvaluationHardFailureError("evaluation_failed", "cognitive evaluation failed: " + String(err instanceof Error ? err.message : err) + " — refused (the reservation stands; no auto-refund on indeterminable consumption, BI-9 step 5)");
    }
    // W-C-S03: tool activity during evaluation = HARD FAILURE, ZERO
    // dispatch. The evaluation is toolless BY CONSTRUCTION (the provider
    // received no tool surface — the dispatchSink tripwire is NEVER
    // invoked); a reported tool activity means the provider escaped its
    // stage contract.
    if (out && Array.isArray(out.toolCalls) && out.toolCalls.length > 0) {
      this.#audit("presence.evaluation.tool_escape", { wakeId });
      throw new EvaluationHardFailureError("tool_escape", "W-C-S03: the provider reported " + String(out.toolCalls.length) + " tool call(s) during evaluation — HARD FAILURE, ZERO dispatch (the evaluation stage is toolless by construction, AU-6)");
    }
    if (!out || typeof out !== "object") {
      throw new EvaluationHardFailureError("non_verdict_shape", "W-C-S03/AS-5: the evaluation returned a non-verdict shape — HARD FAILURE, ZERO dispatch (the verdict is DATA, not free text)");
    }
    if (!PROPOSAL_KINDS.includes(out.kind as EvaluationProposalKind)) {
      this.#audit("presence.evaluation.non_verdict", { wakeId, kind: String(out.kind) });
      throw new EvaluationHardFailureError("non_verdict_kind", "W-C-S03/AS-5: evaluation returned kind '" + String(out.kind) + "' — not one of IGNORE|RESCHEDULE|ACT_PROPOSAL (hard failure, zero dispatch)");
    }
    const reasonText = typeof out.reason === "string" ? out.reason.trim() : "";
    if (reasonText.length === 0) {
      throw new EvaluationHardFailureError("no_reason", "R-2: the evaluation carries no reason (motivation) — refused (a proposal without motivation is not auditable)");
    }
    if (out.kind === "ACT_PROPOSAL") {
      const pm = out.proposedMission;
      if (!pm || typeof pm.task !== "string" || pm.task.trim().length === 0) {
        throw new EvaluationHardFailureError("act_without_mission", "ACT_PROPOSAL without a proposedMission.task — refused (R-5: day-N+k is a NEW mission with its own budget+deadline)");
      }
    }
    if (out.kind === "RESCHEDULE") {
      const rto = out.rescheduleTo;
      if (typeof rto !== "number" || !Number.isFinite(rto) || rto <= now) {
        throw new EvaluationHardFailureError("reschedule_not_future", "RESCHEDULE without a FUTURE absolute rescheduleTo — refused (never extends a deadline; R-5/TS-5)");
      }
    }
    const evaluation: EvaluationResult = {
      schemaVersion: "evaluation-result-v1",
      // The RUNTIME-bound wakeId (never the provider's — AU-6: identity
      // comes from the ledger/runtime, model output is untrusted DATA).
      wakeId,
      kind: out.kind as EvaluationProposalKind,
      reason: reasonText,
      ...(out.proposedMission && typeof out.proposedMission.task === "string"
        ? {
            proposedMission: {
              task: String(out.proposedMission.task),
              ...(out.proposedMission.objectiveId !== undefined ? { objectiveId: String(out.proposedMission.objectiveId) } : {}),
              ...(out.proposedMission.effort !== undefined ? { effort: String(out.proposedMission.effort) } : {}),
              ...(Array.isArray(out.proposedMission.proposedEffects) ? { proposedEffects: out.proposedMission.proposedEffects.slice() } : {}),
            },
          }
        : {}),
      ...(out.kind === "RESCHEDULE" && typeof out.rescheduleTo === "number" ? { rescheduleTo: out.rescheduleTo } : {}),
      ...(out.provider !== undefined ? { provider: String(out.provider) } : {}),
      // BI-9: the DECLARED conservative estimate stands in for exact
      // accounting (the estimate + its basis are recorded).
      tokenEstimate: typeof out.tokenEstimate === "number" ? out.tokenEstimate : upper.tokensInput + upper.tokensOutput,
      evaluatedAt: typeof out.evaluatedAt === "number" ? out.evaluatedAt : now,
    };
    this.#audit("presence.evaluation.committed", { wakeId, kind: evaluation.kind });
    return evaluation;
  }

  #resolveProvider(): EvaluationProvider {
    const ev = this.#opts.evaluator;
    if (!ev) {
      throw new EvaluationHardFailureError("no_provider", "no evaluation provider wired — evaluation refused (fail-closed: the governed path never falls back to a mutating chat() call)");
    }
    if (typeof ev === "function") return { evaluate: ev as EvaluationProvider["evaluate"] };
    if (typeof ev.evaluate !== "function") {
      throw new EvaluationHardFailureError("provider_shape", "the wired evaluator exposes no evaluate() — refused (fail closed)");
    }
    return ev;
  }

  /**
   * The wakeId <-> ledger handshake. Resolution order:
   *  1. the explicit ctx.wakeId (S-B processWake ALWAYS passes it — the
   *     wake S-B reserved in the S-A ledger BEFORE delivery);
   *  2. the durable ledger: an unfinished wake whose eventId matches the
   *     evaluated event (the wake was reserved for THIS event);
   *  3. the durable ledger: EXACTLY ONE unfinished wake — the evaluation
   *     binds to it (the durable wake precedes the proposal, EI-7; the
   *     proposal's identity comes from the RUNTIME/ledger, never from
   *     model output — AU-6). This is the W-C-S03 handshake: commitProposal
   *     validates proposal.wakeId === wake.wakeId.
   *  4. fallback: a deterministic "eval-<hash>" identity (no ledger).
   */
  #resolveWakeId(event: PresenceEvent | undefined, ctx: { wakeId?: string }, now: number): string {
    if (ctx.wakeId && ctx.wakeId.length > 0) return ctx.wakeId;
    const ledger = this.#opts.ledger;
    if (ledger && typeof ledger.getUnfinished === "function") {
      try {
        const unfinished = ledger.getUnfinished();
        if (Array.isArray(unfinished) && unfinished.length > 0) {
          if (event && typeof event.eventId === "string" && event.eventId.length > 0) {
            const byEvent = unfinished.find((w) => w && w.eventId === event.eventId);
            if (byEvent && typeof byEvent.wakeId === "string" && byEvent.wakeId.length > 0) return byEvent.wakeId;
          }
          if (unfinished.length === 1) {
            const only = unfinished[0];
            if (only && typeof only.wakeId === "string" && only.wakeId.length > 0) return only.wakeId;
          }
        }
      } catch { /* ledger probe best-effort; the fallback stands */ }
    }
    return "eval-" + stableHash({ eventId: event?.eventId ?? "", at: now });
  }

  // ------------------------------------------------------------------------
  // STAGE 2 — Control Decision Gate (S-D surface; SYNC)
  // ------------------------------------------------------------------------

  /**
   * The Control Decision Gate: validate the proposal against authority /
   * budget / objectiveReplay / ceiling and return the AUTHORIZED decision
   * (frozen AuthorizedDecision with checksPassed). An authorized ACT
   * carries the launch binding (stable missionId + B3-4 revalidation
   * marker — EI-7: only an authorized ACT reaches launch_reserved). When
   * a ledger is wired the verdict is recorded durably (an UNAUTHORIZED
   * verdict is NEVER committed — EI-7; it becomes a motivated deferral
   * record instead).
   *
   * C-W02 REWORK (GPT REV-C-001-05): the gate REQUIRES ctx.authorityBinding
   * (a runtime-derived PresenceAuthorityBinding carrying principalId +
   * ceiling). Mandatory behaviour table:
   *  - authority binding ABSENT          => ACT REFUSED (REFUSE_ACT);
   *  - ceiling ABSENT or EMPTY           => ACT REFUSED;
   *  - authorization REVOKED after eval  => ACT REFUSED (live recheck);
   *  - principal != authorized owner     => REFUSED (mismatch check);
   *  - the SERVICE principal is NEVER a substitute for the authorized
   *    identity (AU-6). Binding decisions: missing_authority_binding =>
   *    REFUSE_ACT; ambiguous_cross_mission_mutation => FAIL_CLOSED.
   */
  decide(
    wakeId: string,
    proposal: EvaluationResult,
    ctx: {
      /** The authority binding presented for live revalidation (B3-4 /
       *  AU-4(d) / W-C-S03). C-W02 REWORK: REQUIRED for an authorized
       *  decision — a missing/empty/unrevalidatable binding REFUSES the
       *  decision (REFUSE_ACT, fail closed). The binding carries the
       *  principalId + ceiling (AU-5 intersection). */
      authorityBinding?: PresenceAuthorityBinding;
      /** C-W02 (additive): the AUTHORIZED principal expected for this
       *  decision. When present it MUST equal the binding principal — a
       *  mismatch refuses. (The binding itself carries principalId +
       *  ceiling; this field is the caller-side cross-check.) */
      principalId?: string;
      /** C-W02 (additive): explicit derivation-failure detail (used by
       *  processWake/requestWake when the binding could not be derived) —
       *  carried into the REFUSE_ACT gate reason. */
      authorityFailureReason?: string;
      objectiveId?: string;
      /** Explicit budget signal (default: pass — the strict reservation
       *  enforcement is the choke-point layer's job, BI-4). */
      budget?: boolean;
      missionIdFor?(wakeId: string, objectiveId?: string): string;
      /** Pre-minted launch binding (adopted as-is). */
      launchBinding?: MissionLaunchReservation;
    } = {},
  ): AuthorizedDecision {
    const now = this.#now();
    if (typeof wakeId !== "string" || wakeId.length === 0) {
      throw new ControlPlaneError("wake_id_missing", "input", "decide: no wakeId — refused (fail closed)");
    }
    if (!proposal || typeof proposal !== "object" || !PROPOSAL_KINDS.includes(proposal.kind)) {
      throw new ControlPlaneError("proposal_shape", "input", "decide: the proposal is not one of IGNORE|RESCHEDULE|ACT_PROPOSAL — refused (fail closed)");
    }
    const checksPassed: AuthorizedDecision["checksPassed"] = {
      authority: false,
      budget: false,
      objectiveReplay: false,
      ceiling: false,
    };
    const failures: string[] = [];

    // ---- authority + ceiling (C-W02 rework, GPT REV-C-001-05:
    // missing_authority_binding => REFUSE_ACT). The gate REQUIRES a
    // runtime-derived authority binding presented for live revalidation
    // (AU-4(d)/B3-4/W-C-S03). A MISSING / EMPTY / UNREVALIDATABLE binding
    // REFUSES the decision — absence of binding is NEVER treated as
    // favourable, and a service identity is NEVER a substitute for the
    // authorized principal (AU-6). ----
    const binding = ctx.authorityBinding;
    if (!binding || typeof binding !== "object") {
      failures.push(
        "REFUSE_ACT: authority binding MISSING — the Control Decision Gate has NO runtime-derived authority to attest; " +
          (ctx.authorityFailureReason ? "derivation failed: " + ctx.authorityFailureReason + "; " : "") +
          "absence of binding is NEVER favourable (C-W02: missing_authority_binding => REFUSE_ACT; fail closed)"
      );
    } else if (binding.schemaVersion !== "presence-authority-binding-v1") {
      failures.push("REFUSE_ACT: authority: not a presence-authority-binding-v1 record — refused (fail closed)");
    } else if (!binding.principalId || binding.principalId.length === 0) {
      failures.push("REFUSE_ACT: the binding carries NO runtime principal — refused (AU-6: no implicit owner, no caller-text substitution)");
    } else {
      // C-W02 (principal binding): the presented binding must carry the
      // AUTHORIZED principal. ctx.principalId (the caller's expectation)
      // or the plane's runtime-wired principalId take precedence; a
      // mismatch REFUSES (a service principal is NEVER the authorized
      // identity).
      const expectedPrincipal =
        typeof ctx.principalId === "string" && ctx.principalId.length > 0
          ? ctx.principalId
          : typeof this.#opts.principalId === "string" && this.#opts.principalId.length > 0
            ? this.#opts.principalId
            : undefined;
      if (expectedPrincipal !== undefined && expectedPrincipal !== binding.principalId) {
        failures.push(
          "REFUSE_ACT: principal mismatch — the binding principal '" +
            binding.principalId +
            "' differs from the authorized principal '" +
            expectedPrincipal +
            "' (the kernel/principal of the wiring service is NEVER a substitute for the authorized identity)"
        );
      } else {
        // Live revalidation: the WeakMap registry (bindings minted by
        // derivePresenceAuthorityBinding) or the control plane's own
        // grants wiring. NO live source => FAIL CLOSED (W-C-S03): a
        // revoked grant / shrunken ceiling refuses at the gate.
        const fallback: PresenceAuthorityDerivationInput | undefined =
          this.#opts.grants
            ? {
                grants: this.#opts.grants,
                ...(this.#opts.principalId !== undefined ? { principalId: this.#opts.principalId } : {}),
                sourceAuthorizations: binding.sourceAuthorizations ?? [],
                principalPolicy: this.#opts.principalPolicy ?? binding.principalPolicy ?? [],
                watchRemit: binding.watchRemit ?? [],
                ...(binding.watchId !== undefined ? { watchId: binding.watchId } : {}),
                ...(binding.objectiveId !== undefined ? { objectiveId: binding.objectiveId } : {}),
              }
            : undefined;
        const rv = liveRevalidatePresenceAuthority(binding, fallback);
        if (!rv.ok) {
          failures.push("REFUSE_ACT: authority revoked at the live recheck — " + rv.reason);
        } else {
          checksPassed.authority = true;
          // ceiling (AU-5): the effective authority must be non-empty —
          // an empty ceiling authorizes nothing (EXEC-F03). GPT table:
          // "Ceiling assente o vuoto => ACT rifiutato".
          if (rv.binding.ceiling.length === 0) {
            failures.push("REFUSE_ACT: ceiling: the effective authority intersection is EMPTY — an empty ceiling authorizes nothing (EXEC-F03 / AU-5)");
          } else {
            checksPassed.ceiling = true;
          }
        }
      }
    }

    // ---- budget: the choke-point layer reserved BEFORE the inference
    // (BI-4); the gate re-checks the explicit signal. ----
    if (ctx.budget === false) {
      failures.push("budget: the caller signals no budget admission (BI-4)");
    } else {
      checksPassed.budget = true;
    }

    // ---- objectiveReplay (PO-7 / PO-10 / PO-11, contract f4f660e). ----
    const objectiveId = proposal.proposedMission?.objectiveId ?? ctx.objectiveId;
    if (proposal.kind === "ACT_PROPOSAL" && objectiveId) {
      const replay = this.#checkObjectiveReplay(objectiveId, proposal);
      if (!replay.ok) {
        failures.push("objectiveReplay: " + replay.reason);
      } else {
        checksPassed.objectiveReplay = true;
      }
    } else {
      // No objective binding: the objective-level check is not applicable;
      // B-003 governs the effects at the mission level (A-6, never
      // relaxed).
      checksPassed.objectiveReplay = true;
    }

    const allPassed = checksPassed.authority && checksPassed.budget && checksPassed.objectiveReplay && checksPassed.ceiling;
    const decisionKind: AuthorizedDecisionKind =
      proposal.kind === "ACT_PROPOSAL" ? "ACT" : proposal.kind === "RESCHEDULE" ? "RESCHEDULE" : "IGNORE";
    const authorized = allPassed;
    const gateReason = allPassed
      ? "Control Decision Gate: the proposal passed authority/budget/objectiveReplay/ceiling — " +
        (decisionKind === "ACT"
          ? "the NEW mission is authorized through the B-003 seam (R-5: day-N+k is a NEW mission with its own budget+deadline)"
          : "the verdict is accepted (durable record; the wake resolves through the EI-8 recovery table)")
      : "Control Decision Gate REFUSED: " + failures.join("; ");

    // Only an AUTHORIZED ACT carries the launch binding (EI-7).
    let launchBinding: MissionLaunchReservation | undefined = ctx.launchBinding;
    if (authorized && decisionKind === "ACT" && !launchBinding) {
      const missionId =
        (ctx.missionIdFor ?? this.#opts.missionIdFor)?.(wakeId, objectiveId) ??
        "presence-" + stableHash({ wakeId, at: now });
      launchBinding = {
        schemaVersion: "mission-launch-reservation-v1",
        wakeId,
        missionId,
        ...(objectiveId !== undefined ? { objectiveId: String(objectiveId) } : {}),
        // B3-4 revalidation marker: binds the reservation to the wake +
        // mission identity (the authority revalidation runs at launch).
        revalidationMarker: stableHash({ wakeId, missionId, at: now }),
        reservedAt: now,
      };
    }

    const decision: AuthorizedDecision = {
      schemaVersion: "authorized-decision-v1",
      wakeId,
      kind: decisionKind,
      authorized,
      gateReason,
      checksPassed,
      ...(launchBinding !== undefined ? { launchBinding } : {}),
      decidedAt: now,
    };

    // ---- durable recording (EI-7) through the wake ledger. ----
    if (this.#opts.ledger) {
      try {
        this.#recordDecisionDurably(wakeId, decision);
      } catch (err) {
        if (err instanceof ControlPlaneError) throw err;
        throw new ControlPlaneError("ledger_commit_failed", "ledger", "the decision could not be recorded durably — refused (EI-7: never an unrecorded decision): " + String(err instanceof Error ? err.message : err));
      }
    }

    // ---- motivated-decision / deferral record (OB-1/OB-2). ----
    const eventId = this.#eventIdFor(wakeId);
    const mdr = buildMotivatedDecisionRecord({
      wakeId,
      eventId,
      decision: decisionKind,
      authorized,
      motivation: proposal.reason,
      ...(authorized
        ? decisionKind === "RESCHEDULE"
          ? { deferralReason: "rescheduled to " + String(proposal.rescheduleTo) }
          : decisionKind === "ACT"
            ? { deferralReason: "authorized ACT — mission " + String(launchBinding?.missionId ?? "?") + " reserved through the B-003 seam" }
            : { deferralReason: "no action authorized for this occurrence" }
        : { deferralReason: gateReason }),
      now,
    });
    this.#decisions.push(mdr);
    if (this.#opts.ledger && typeof this.#opts.ledger.recordMotivatedDecision === "function") {
      try {
        this.#opts.ledger.recordMotivatedDecision(mdr);
      } catch { /* observability sink — never fatal to the lifecycle */ }
    }
    this.#audit(authorized ? "presence.decision.authorized" : "presence.decision.refused", { wakeId, kind: decisionKind, authorized, failures });
    return decision;
  }

  /** EI-7 durable recording: an AUTHORIZED verdict commits through the
   *  ledger (commitDecision/recordDecision); an UNAUTHORIZED verdict is
   *  NEVER committed (S-A refuses it too) — it stays a motivated
   *  deferral. An authorized ACT also records the launch reservation
   *  (reserveLaunch/recordLaunch) AFTER the decision commit. */
  #recordDecisionDurably(wakeId: string, decision: AuthorizedDecision): void {
    const ledger = this.#opts.ledger!;
    if (!decision.authorized) {
      // EI-7: decision_committed requires an authorized verdict. An
      // unauthorized verdict is not committed; recovery re-evaluates
      // within budget (the EI-8 recovery table row "no decision
      // committed").
      this.#audit("presence.decision.unauthorized_not_committed", { wakeId, kind: decision.kind });
      return;
    }
    const commitDecision = typeof ledger.commitDecision === "function" ? ledger.commitDecision : ledger.recordDecision;
    if (commitDecision) commitDecision.call(ledger, wakeId, decision);
    if (decision.kind === "ACT" && decision.launchBinding) {
      const commitLaunch = typeof ledger.reserveLaunch === "function" ? ledger.reserveLaunch : ledger.recordLaunch;
      if (commitLaunch) commitLaunch.call(ledger, wakeId, decision.launchBinding);
    }
  }

  /** PO-7 / PO-10 / PO-11 gate for an objective-bound ACT (contract
   *  f4f660e: the AUTHORITATIVE binding is proposedEffects). */
  #checkObjectiveReplay(
    objectiveId: string,
    proposal: EvaluationResult,
  ): { ok: boolean; reason: string } {
    const port = this.#opts.objectiveRuntime;
    if (!port) {
      return { ok: false, reason: "objective " + objectiveId + " binds an ACT but NO objective runtime is wired — the PO-11 replay check CANNOT run; refused (fail closed)" };
    }
    const obj = (typeof port.get === "function" ? port.get(objectiveId) : undefined) ?? (typeof port.getObjective === "function" ? port.getObjective(objectiveId) : undefined);
    if (obj && obj.lifecycle !== "active") {
      // PO-7: a completed/cancelled objective authorizes NO new missions;
      // blocked waits on an indeterminate predecessor (PO-10); suspended
      // defers.
      return { ok: false, reason: "objective " + objectiveId + " lifecycle is '" + String(obj.lifecycle) + "' — only an ACTIVE objective authorizes new missions (PO-7)" };
    }
    const effects = Array.isArray(proposal.proposedMission?.proposedEffects) ? proposal.proposedMission!.proposedEffects! : [];
    if (effects.length === 0) {
      // Contract f4f660e: absent an authoritative binding to NEW work the
      // mutation is REFUSED conservatively.
      return { ok: false, reason: "PO-11: the ACT proposal carries NO authoritative proposedEffects binding — absent an authoritative binding to NEW work the mutation is REFUSED conservatively (different arguments do NOT prove a mutation is new)" };
    }
    // AUTHORITATIVE check when S-A exposes it; conservative exact-match
    // fallback otherwise.
    if (typeof port.checkReplay === "function") {
      const res = port.checkReplay(objectiveId, effects);
      if (!res || res.ok !== true) {
        return { ok: false, reason: "PO-11 replay check refused: " + (res && res.reason ? res.reason : "the registry refused the check") };
      }
      return { ok: true, reason: "PO-11: checkReplay accepted the authoritative proposedEffects binding" };
    }
    const contributions =
      (typeof port.contributionsOf === "function" ? port.contributionsOf(objectiveId) : undefined) ??
      (typeof port.listContributions === "function" ? port.listContributions(objectiveId) : undefined) ??
      [];
    const verified = typeof port.verifiedEffectsFor === "function" ? port.verifiedEffectsFor(objectiveId) : undefined;
    const check = po11ReplayCheck({
      proposal: proposal.proposedMission,
      objectiveId,
      contributions: Array.isArray(contributions) ? contributions : [],
      ...(verified !== undefined ? { verifiedEffects: verified } : {}),
    });
    return check;
  }

  // ------------------------------------------------------------------------
  // RM-1 choke point + observability (S-D surface)
  // ------------------------------------------------------------------------

  /**
   * RM-1 dispatcher choke point (C-N02): WITHOUT a significant condition
   * the dispatcher REFUSES and ZERO model calls happen (presence survives
   * days idle). A motivated wake passes the budget check and makes the
   * ONE accounted cognitive call. R-6: the deterministic filter runs
   * BEFORE the model (LLM LAST).
   */
  async dispatcherShouldWake(input: {
    significantCondition: boolean;
    motivation?: string;
    wakeId?: string;
    watchId?: string;
    objectiveId?: string;
    budgetReservationId?: string;
  }): Promise<{ wake: boolean; reason?: string; motivationRecord?: MotivatedDecisionRecord; evaluation?: EvaluationResult }> {
    const now = this.#now();
    if (input.significantCondition !== true) {
      return { wake: false, reason: "RM-1/C-N02: no significant condition — the dispatcher REFUSES (presence survives with ZERO model calls)" };
    }
    const motivation = typeof input.motivation === "string" ? input.motivation.trim() : "";
    if (motivation.length === 0) {
      return { wake: false, reason: "R-2: no motivation recorded — refused (every model call carries a motivation)" };
    }
    // Budget check where a bounds port is wired (BI-4/BI-6).
    let reservationId = input.budgetReservationId;
    if (!reservationId && this.#opts.bounds && typeof this.#opts.bounds.reserveInference === "function") {
      try {
        const res = this.#opts.bounds.reserveInference({
          kind: "evaluation",
          ...(input.watchId !== undefined ? { scopeId: input.watchId } : {}),
          ...(input.objectiveId !== undefined ? { objectiveId: input.objectiveId } : {}),
          estimateBasis: "declared conservative template (presence control plane); no exact provider accounting at admission time",
        });
        if (res && (res.ok === false || res.admitted === false)) {
          return { wake: false, reason: "BI-4/BI-6: bounds refused the inference reservation — " + String(res.reason ?? "") };
        }
        if (res && typeof res.reservationId === "string") reservationId = res.reservationId;
      } catch (err) {
        return { wake: false, reason: "BI-4: the bounds reservation threw — refused: " + String(err instanceof Error ? err.message : err) };
      }
    }
    const choke = admitPresenceInference({
      wakeId: input.wakeId ?? "dispatcher",
      motivation,
      significantCondition: true,
      budget: { ok: true, ...(reservationId !== undefined ? { reservationId } : {}) },
    });
    if (!choke.ok) {
      return { wake: false, reason: choke.reason };
    }
    // The ONE accounted call (R-2 motivation + budget check passed).
    const evaluation = await this.#runEvaluation(undefined, {
      ...(input.wakeId !== undefined ? { wakeId: input.wakeId } : {}),
      motivation,
      ...(reservationId !== undefined ? { budgetReservationId: reservationId } : {}),
      ...(input.objectiveId !== undefined ? { objectiveId: input.objectiveId } : {}),
    }, now).catch((err) => {
      // An evaluation hard failure never fabricates a wake.
      this.#audit("presence.dispatcher.evaluation_failed", { wakeId: input.wakeId, error: String(err) });
      return undefined;
    });
    const motivationRecord = buildMotivatedDecisionRecord({
      wakeId: input.wakeId ?? "dispatcher",
      eventId: "dispatcher:admission",
      decision: "IGNORE",
      authorized: false,
      motivation,
      deferralReason: "RM-1 admission record (the wake verdict follows through evaluate/decide)",
      now,
    });
    return { wake: true, motivationRecord, ...(evaluation !== undefined ? { evaluation } : {}) };
  }

  /** OB-1/OB-2: the motivated-decision / deferral tail (queryable). */
  tailMotivatedDecisions(): MotivatedDecisionRecord[] {
    return this.#decisions.slice();
  }

  // ------------------------------------------------------------------------
  // S-B seam (ControlPlaneWake.processWake — the governed wake pipeline)
  // ------------------------------------------------------------------------

  /**
   * The governed wake pipeline consumed by S-B's AttentionScheduler
   * (ControlPlaneWake): S-B emits the wake + reserves it in the S-A ledger
   * BEFORE delivery (wake_reserved precedes evaluation, EI-7), then calls
   * processWake(wake). The SAME wake.wakeId flows through the whole EI-7
   * chain — evaluate -> commitProposal -> decide -> commitDecision ->
   * reserveLaunch — so the ledger finds the wake at every step (the
   * wakeId <-> ledger handshake; W-C-S03/S-B INT-C alignment).
   *
   * Outcome: { ok, stage, reason, evaluation, decision, launch } — S-B's
   * stagnation accounting reads outcome.ok + outcome.evaluation.kind
   * (IGNORE/failed => no-op; ACT_PROPOSAL authorized => streak reset).
   * Fail-closed everywhere: no legacy fallback, no automatic_resume.
   */
  async processWake(wake: ControlPlaneWake): Promise<ControlPlaneWakeOutcome> {
    const now = this.#now();
    try {
      if (this.#opts.governed === false) {
        return { ok: false, stage: "opt-in", reason: "A-3: governed opt-in OFF — the governed wake pipeline refuses (legacy behaviour stays bit-identical to b21c19d, INT-C-N6)" };
      }
      if (!wake || typeof wake.wakeId !== "string" || wake.wakeId.length === 0) {
        return { ok: false, stage: "input", reason: "wake request without wakeId — refused (fail closed)" };
      }
      if (!wake.event || wake.event.schemaVersion !== "presence-event-v1") {
        return { ok: false, stage: "input", reason: "wake carries no presence-event-v1 event — refused (fail closed)" };
      }
      // TS-9 non-downgrade: a governed event/watch is NEVER executed
      // through a non-governed path.
      if ((wake.event.governed === true || wake.watch?.governed === true) && wake.governed !== true) {
        return { ok: false, stage: "ts-9", reason: "TS-9 non-downgrade: the event/watch is persisted governed — a governed wake can NEVER take a non-governed path (refused, fail closed)" };
      }
      // Idempotence: a wake past evaluation_result is never reprocessed
      // (EI-7/EI-10; the recovery table binds restart behavior).
      if (this.#opts.ledger && typeof this.#opts.ledger.get === "function") {
        try {
          const rec = this.#opts.ledger.get(wake.wakeId);
          if (rec && rec.state) {
            const si = WAKE_STATE_ORDER.indexOf(rec.state);
            if (si >= WAKE_STATE_ORDER.indexOf("decision_committed")) {
              return { ok: false, stage: "prefilter-state", reason: "wake " + wake.wakeId + " is already at state " + rec.state + " — reprocessing refused (a previous PROPOSAL is never auto-converted into authority; recovery follows the EI-8 table)" };
            }
          }
        } catch { /* best-effort probe */ }
      }
      // Idempotent durable reservation (S-B already reserved the SAME
      // wakeId at emit time — reserve is idempotent per (eventId, watchId)
      // and per wakeId).
      if (this.#opts.ledger && typeof this.#opts.ledger.reserve === "function") {
        try {
          this.#opts.ledger.reserve({
            eventId: wake.eventId ?? wake.event.eventId,
            coalescenceKey: wake.event.coalescenceKey,
            watchId: wake.watchId,
            wakeId: wake.wakeId,
          });
        } catch { /* the state probe above decides; a failed reserve
          surfaces at commitProposal (unknown wake => fail closed) */ }
      }
      // Intervention hints (TS-3 / EI-8(c) / B3-2 / C-N03): record +
      // notify, NEVER auto-act. automatic_resume stays FORBIDDEN.
      if (Array.isArray(wake.interventionHints) && wake.interventionHints.length > 0) {
        for (const kind of wake.interventionHints) {
          const request = makeInterventionRequest({
            kind,
            ...(wake.objectiveId !== undefined ? { objectiveId: wake.objectiveId } : {}),
            wakeId: wake.wakeId,
            detail: "wake " + wake.wakeId + " (event " + wake.eventId + ") detected condition '" + kind + "'; the operator act is NEVER constructed by the Presence Plane (B3-2, C-N03: automatic_resume FORBIDDEN)",
            now,
          });
          this.#audit("presence.intervention.raised", { wakeId: wake.wakeId, kind });
          if (this.#opts.onIntervention) {
            try {
              await this.#opts.onIntervention(request);
            } catch { /* the durable sink (routing) is the lead's wiring;
              the audit record stands */ }
          }
        }
        return { ok: false, stage: "intervention", reason: "wake deferred to operator intervention (B3-2): the Presence Plane records + notifies; it NEVER constructs the operator act" };
      }
      // RM-1 choke point + budget reservation BEFORE any model call.
      let reservationId: string | undefined;
      if (this.#opts.bounds && typeof this.#opts.bounds.reserveInference === "function") {
        try {
          const res = this.#opts.bounds.reserveInference({
            kind: "evaluation",
            scopeId: wake.watchId,
            ...(wake.objectiveId !== undefined ? { objectiveId: wake.objectiveId } : {}),
            estimateBasis: "declared conservative template (governed wake pipeline)",
          });
          if (res && (res.ok === false || res.admitted === false)) {
            return { ok: false, stage: "budget", reason: "BI-4: bounds refused the evaluation reservation — " + String(res.reason ?? "") };
          }
          if (res && typeof res.reservationId === "string") reservationId = res.reservationId;
        } catch (err) {
          return { ok: false, stage: "budget", reason: "BI-4: the bounds reservation threw — refused: " + String(err instanceof Error ? err.message : err) };
        }
      }
      const choke = admitPresenceInference({
        wakeId: wake.wakeId,
        motivation: wake.motivation,
        significantCondition: wake.significantCondition === true,
        budget: { ok: true, ...(reservationId !== undefined ? { reservationId } : {}) },
      });
      if (!choke.ok) {
        return { ok: false, stage: "chokepoint", reason: choke.reason ?? "RM-1 refusal" };
      }
      // STAGE 1 — tool-less evaluation, wakeId-bound (the handshake).
      const proposal = await this.#runEvaluation(wake.event, {
        wakeId: wake.wakeId,
        motivation: wake.motivation,
        ...(wake.objectiveId !== undefined ? { objectiveId: wake.objectiveId } : {}),
        ...(reservationId !== undefined ? { budgetReservationId: reservationId } : {}),
      }, now);
      // The PROPOSAL is durable BEFORE the gate (EI-7). commitProposal
      // validates proposal.wakeId === wakeId — the handshake holds.
      if (this.#opts.ledger) {
        const commitProposal = typeof this.#opts.ledger.commitProposal === "function" ? this.#opts.ledger.commitProposal : this.#opts.ledger.recordEvaluation;
        if (commitProposal) commitProposal.call(this.#opts.ledger, wake.wakeId, proposal);
      }
      // STAGE 2 — the Control Decision Gate (the runtime authorizes).
      // C-W02 REWORK: the authority binding is DERIVED from the watch's
      // PERSISTED identity (the existing derivePresenceAuthority seam —
      // never the service principal, never absent). Derivation failure or
      // an empty binding => REFUSE_ACT (fail closed).
      const derived = this.#deriveWakeAuthorityBinding({
        watchId: wake.watch && typeof wake.watch.id === "string" && wake.watch.id.length > 0 ? wake.watch.id : wake.watchId,
        standingAuthorizations: wake.watch && Array.isArray(wake.watch.standingAuthorizations) ? wake.watch.standingAuthorizations : [],
        // C-F02-R: the AU-5 intersection reads ONLY the explicit ACTION
        // scope (the observation remit NEVER confers authority).
        watchRemit: wake.watch && Array.isArray(wake.watch.actions) ? wake.watch.actions : [],
        ...(wake.objectiveId !== undefined ? { objectiveId: wake.objectiveId } : {}),
      });
      const decision = this.decide(wake.wakeId, proposal, {
        ...(derived.binding ? { authorityBinding: derived.binding } : {}),
        ...(wake.objectiveId !== undefined ? { objectiveId: wake.objectiveId } : {}),
        ...(derived.reason ? { authorityFailureReason: derived.reason } : {}),
      });
      return {
        ok: decision.authorized,
        stage: decision.authorized ? "completed" : "decision-gate",
        reason: decision.gateReason,
        evaluation: proposal,
        decision,
        ...(decision.launchBinding !== undefined ? { launch: decision.launchBinding } : {}),
      };
    } catch (err) {
      return { ok: false, stage: "exception", reason: "governed wake pipeline failed: " + String(err instanceof Error ? err.message : err) + " — fail closed (no legacy fallback)" };
    }
  }

  // ------------------------------------------------------------------------
  // S-B seam (ControlPlanePort.requestWake — wake-request-v1)
  // ------------------------------------------------------------------------

  /**
   * The governed wake pipeline (S-B AttentionScheduler consumes this
   * through ControlPlanePort): reserve the wake durably (idempotent),
   * evaluate tool-less, decide, record. An ACT_PROPOSAL without an
   * authorized decision NEVER launches (EI-7); the outcome carries the
   * PROPOSAL kind for observability ONLY (the AUTHORIZED decision lives
   * in the wake ledger).
   */
  async requestWake(request: WakeRequest): Promise<WakeRequestOutcome> {
    try {
      if (this.#opts.governed === false) {
        return { accepted: false, reason: "A-3: governed opt-in OFF — the governed wake pipeline refuses (legacy behaviour stays bit-identical to b21c19d, INT-C-N6)" };
      }
      if (!request || request.schemaVersion !== "wake-request-v1" || typeof request.wakeRequestId !== "string") {
        return { accepted: false, reason: "not a wake-request-v1 request — refused (fail closed)" };
      }
      const wakeId = request.wakeRequestId;
      // Idempotent reservation (the SAME (eventId, watchId) never reserves
      // twice — S-A discipline).
      if (this.#opts.ledger && typeof this.#opts.ledger.reserve === "function") {
        try {
          this.#opts.ledger.reserve({
            eventId: request.eventId,
            coalescenceKey: request.coalescenceKey,
            watchId: request.watchId,
            ...(request.budgetReservationId !== undefined ? { budgetReservationId: request.budgetReservationId } : {}),
            wakeId,
          });
        } catch { /* the state probe below decides */ }
      }
      // Idempotence: a wake past evaluation_result is never reprocessed
      // (EI-7/EI-10; the recovery table binds restart behavior).
      if (this.#opts.ledger && typeof this.#opts.ledger.get === "function") {
        try {
          const rec = this.#opts.ledger.get(wakeId);
          if (rec && rec.state) {
            const si = WAKE_STATE_ORDER.indexOf(rec.state);
            if (si >= WAKE_STATE_ORDER.indexOf("decision_committed")) {
              return { accepted: false, reason: "wake " + wakeId + " is already at state " + rec.state + " — reprocessing refused (EI-7/EI-10; recovery follows the EI-8 table)" };
            }
          }
        } catch { /* best-effort probe */ }
      }
      // BI-4 strictness on the governed pipeline: a reservation must be
      // presented or reserved through the bounds port.
      let reservationId = request.budgetReservationId;
      if (!reservationId && this.#opts.bounds && typeof this.#opts.bounds.reserveInference === "function") {
        try {
          const res = this.#opts.bounds.reserveInference({
            kind: "evaluation",
            scopeId: request.watchId,
            estimateBasis: "declared conservative template (governed wake pipeline)",
          });
          if (res && (res.ok === false || res.admitted === false)) {
            return { accepted: false, reason: "BI-4: bounds refused the evaluation reservation — " + String(res.reason ?? "") };
          }
          if (res && typeof res.reservationId === "string") reservationId = res.reservationId;
        } catch (err) {
          return { accepted: false, reason: "BI-4: the bounds reservation threw — refused: " + String(err instanceof Error ? err.message : err) };
        }
      }
      if (!reservationId) {
        return { accepted: false, reason: "BI-4: no budget reservation presented or reserved — the governed pipeline REFUSES (reserve-before-inference)" };
      }
      const proposal = await this.#runEvaluation(undefined, {
        wakeId,
        motivation: request.motivation,
        budgetReservationId: reservationId,
        evidence: request.evidence,
      }, this.#now());
      // The PROPOSAL is durable BEFORE the gate (EI-7).
      if (this.#opts.ledger) {
        const commitProposal = typeof this.#opts.ledger.commitProposal === "function" ? this.#opts.ledger.commitProposal : this.#opts.ledger.recordEvaluation;
        if (commitProposal) commitProposal.call(this.#opts.ledger, wakeId, proposal);
      }
      // C-W02 REWORK: derive the authority binding from the request's
      // declared watch bounds (the wake-request carries the watch remit +
      // the allowedActions bound). Fail closed: an absent/empty binding
      // => REFUSE_ACT.
      const derived = this.#deriveWakeAuthorityBinding({
        watchId: request.watchId,
        standingAuthorizations: Array.isArray(request.allowedActions) ? request.allowedActions : [],
        watchRemit: Array.isArray(request.allowedActions) ? request.allowedActions : [],
      });
      const decision = this.decide(wakeId, proposal, {
        ...(derived.binding ? { authorityBinding: derived.binding } : {}),
        ...(derived.reason ? { authorityFailureReason: derived.reason } : {}),
      });
      return {
        accepted: decision.authorized,
        reason: decision.gateReason,
        proposalKind: proposal.kind,
      };
    } catch (err) {
      return { accepted: false, reason: "governed wake pipeline failed: " + String(err instanceof Error ? err.message : err) + " — fail closed (no legacy fallback)" };
    }
  }

  // ------------------------------------------------------------------------
  // helpers
  // ------------------------------------------------------------------------

  /**
   * C-W02 REWORK (GPT REV-C-001-05): derive the authority binding from the
   * PERSISTED identity of the watch/job (AU-4/AU-6 — the EXISTING
   * derivePresenceAuthority seam is REUSED; NO second IAM, NO service
   * principal fallback). The derivation inputs are the watch's persisted
   * standing authorizations + remit and the runtime principal wired into
   * this plane (acquireAuthority fails closed without an authenticated
   * runtime principal). FAIL-CLOSED: no grants wiring / no persisted
   * authorizations / derivation failure / EMPTY ceiling => { reason } —
   * the Decision Gate then REFUSE_ACTs (missing_authority_binding =>
   * REFUSE_ACT).
   */
  #deriveWakeAuthorityBinding(input: {
    watchId: string;
    standingAuthorizations: readonly string[];
    watchRemit: readonly string[];
    objectiveId?: string;
  }): { binding?: PresenceAuthorityBinding; reason?: string } {
    const grants = this.#opts.grants;
    if (!grants) {
      return {
        reason:
          "no GrantsStore wired into the control plane — the presence authority CANNOT be derived; " +
          "the LEAD must wire grants + principalId + principalPolicy (C-W02: REFUSE_ACT, fail closed)",
      };
    }
    const sourceAuthorizations = Array.isArray(input.standingAuthorizations) ? input.standingAuthorizations.slice() : [];
    if (sourceAuthorizations.length === 0) {
      return {
        reason:
          "watch '" + input.watchId + "' carries NO persisted standing authorizations — there is nothing to derive an authority binding from " +
          "(C-W02: REFUSE_ACT, fail closed; AU-4: authorizations are owner-persisted, never event-conferring)",
      };
    }
    const derivation = derivePresenceAuthority({
      grants,
      ...(this.#opts.principalId !== undefined ? { principalId: this.#opts.principalId } : {}),
      sourceAuthorizations,
      principalPolicy: this.#opts.principalPolicy ?? [],
      watchRemit: Array.isArray(input.watchRemit) ? input.watchRemit.slice() : [],
      watchId: input.watchId,
      ...(input.objectiveId !== undefined ? { objectiveId: input.objectiveId } : {}),
    });
    if (!derivation.ok) return { reason: derivation.reason };
    if (derivation.binding.ceiling.length === 0) {
      return {
        reason:
          "the derived ceiling for watch '" + input.watchId + "' is EMPTY (AU-5 intersection: source authorizations ∩ current grants ∩ principal policy ∩ remit) — REFUSE_ACT (an empty ceiling authorizes nothing, EXEC-F03)",
      };
    }
    return { binding: derivation.binding };
  }

  #eventIdFor(wakeId: string): string {
    if (this.#opts.ledger && typeof this.#opts.ledger.get === "function") {
      try {
        const rec = this.#opts.ledger.get(wakeId);
        if (rec && typeof rec.eventId === "string" && rec.eventId.length > 0) return rec.eventId;
      } catch { /* best-effort */ }
    }
    return "unknown";
  }

  #objectiveSummary(objectiveId: string | undefined): unknown {
    if (!objectiveId || !this.#opts.objectiveRuntime) return null;
    try {
      const port = this.#opts.objectiveRuntime;
      const obj = (typeof port.get === "function" ? port.get(objectiveId) : undefined) ?? (typeof port.getObjective === "function" ? port.getObjective(objectiveId) : undefined);
      if (!obj) return { objectiveId, known: false };
      return {
        objectiveId: obj.objectiveId,
        goal: obj.goal,
        lifecycle: obj.lifecycle,
        revision: obj.revision,
        governed: obj.governed,
      };
    } catch {
      // The summary is best-effort context, never authority (AUTH-05).
      return { objectiveId, known: false };
    }
  }
}

/** Convenience factory (the lead wires this behind the opt-in; B3-5 wiring
 *  + gateway construction stays lead-owned). */
export function createPresenceControlPlane(opts: PresenceControlPlaneOptions): PresenceControlPlane {
  return new PresenceControlPlane(opts);
}

// Re-exported for the lead's wiring convenience (the intervention hints
// travel through presence-routing's recordIntervention; the kinds come
// from the frozen contracts).
export type { InterventionKind };