/**
 * P14-B (R02 rework) — Governed Capability Availability & Recovery
 * Integration: generalized recovery taxonomy with INDEPENDENT dimensions.
 *
 * Resumes P13-D (the recovery matrix) and generalizes the P12 read-only
 * semantics (experimentalSemanticsResolver, V1/V3 — NOT modified here) from
 * the binary read_only/mutating classification to the FULL error-state
 * taxonomy, driven by TRUSTED operation metadata (registry/device-declared),
 * NEVER by the tool name alone and NEVER by planner output.
 *
 * R02 REWORK (BC02): the effect state is NO LONGER derived from the error
 * origin. All dimensions are tracked INDEPENDENTLY:
 *
 *  1. ORIGINE:        application | transport | validation | authorization
 *  2. STATO EFFETTO:  absent | applied | partial | indeterminate
 *  3. SEMANTICA:      read-only | mutating | unknown (conservative)
 *  4. VERIFICABILITÀ: verifiable | not_verifiable
 *  5. RECOVERY:      retry | observe | reconcile | block
 *
 * CORE RULES (BC02):
 *  - The error origin NEVER determines the effect state. A transport error
 *    may coexist with reliable evidence that the effect already happened,
 *    or that dispatch never started — and vice versa.
 *  - VERIFIED/OBSERVED effect evidence PREVAILS over any origin-derived
 *    assumption. Assumed (unverified) evidence carries no authority and is
 *    discounted (treated as indeterminate).
 *  - A PARTIALLY applied effect requires reconciliation before any further
 *    action (B-003 path).
 *  - observe / reconcile / block CONCRETELY prevent a new mutation
 *    (blocksNewMutation=true): the loop must honour the flag and re-check
 *    authority, budget and deadline on every dispatch.
 *  - IDEMPOTENCY never authorizes a replay: an idempotent mutation whose
 *    effect state is unverified stays under mandatory observation.
 *  - Errors surfaced to the model are sanitized observations compatible with
 *    the principal's authorizations (sanitizeErrorForModel=true).
 *  - RETRY is BOUNDED: this module classifies; the execution loop enforces
 *    the retry budget/deadline and re-checks authority (AUTH-06) before
 *    EVERY act — a retry is a fresh dispatch that re-passes the gate.
 *
 * GOVERNANCE CONTRACT (inherited — UNCHANGED):
 *  - Errors are surfaced as READ-ONLY OBSERVATIONS (never hard stops); the
 *    model observes them and the runtime decides recovery.
 *  - Classification/presentation ONLY: it NEVER decides execution and NEVER
 *    verifies effects on its own; the dispatch gate (AUTH-06), the
 *    uncertain_effect guard and the B-003 reconciliation path remain the
 *    enforcement points.
 *  - Opt-in / reversible / isolated: NEW module. The frozen P12 semantics
 *    resolver and the frozen A-F governance contracts are NOT modified.
 */

/** Where an error originated (dimension 1). */
export type ErrorOrigin = "application" | "transport" | "validation" | "authorization";

/** State of the operation's effect (dimension 2) — independent of origin. */
export type EffectState = "absent" | "applied" | "partial" | "indeterminate";

/** Provenance of an effect-evidence claim. Only verified/observed is authoritative. */
export type EffectEvidenceSource = "verified" | "observed" | "assumed";

/** Dimension 4: can the runtime verify the effect state by observation? */
export type EffectVerifiability = "verifiable" | "not_verifiable";

/** Recovery policy (dimension 5). */
export type RecoveryPolicy = "retry" | "observe" | "reconcile" | "block";

/**
 * TRUSTED operation semantics (dimension 3): declared by the registry /
 * device tool metadata — NOT guessed from the tool name and NOT from planner
 * output. When a property is unknown the wiring MUST supply the CONSERVATIVE
 * value (readOnly=false, idempotent=false, observable=false, known=false).
 */
export interface OperationSemantics {
  /** Produces no effect (a read). */
  readonly readOnly: boolean;
  /** Safe to repeat without duplicating an effect. */
  readonly idempotent: boolean;
  /** The effect is observable / verifiable after the fact. */
  readonly observable: boolean;
  /** Trusted metadata EXISTS for this operation (false => conservative). */
  readonly known: boolean;
}

/** Runtime evidence about whether the operation's effect took place. */
export interface EffectEvidence {
  /** The claimed effect state. */
  readonly state: EffectState;
  /**
   * Provenance. `verified` (durable record / B-003 reconciliation) and
   * `observed` (runtime observation) are AUTHORITATIVE; `assumed` is not.
   */
  readonly source: EffectEvidenceSource;
  /** Optional machine/human-readable provenance detail. */
  readonly detail?: string;
}

export interface RecoveryContext {
  /** Trusted operation semantics; omitted => CONSERVATIVE_SEMANTICS applies. */
  readonly semantics?: OperationSemantics;
  /** Where the error originated (dimension 1). */
  readonly origin: ErrorOrigin;
  /** Runtime evidence about the effect; absent => effect INDETERMINATE. */
  readonly effectEvidence?: EffectEvidence;
  /** Whether the runtime can verify the effect by observation. */
  readonly effectVerifiable?: boolean;
}

export interface RecoveryClassification {
  readonly origin: ErrorOrigin;
  readonly effectState: EffectState;
  /** What determined the effect state: evidence source, semantics, or none. */
  readonly effectBasis: EffectEvidenceSource | "semantics" | "none";
  readonly semantics: OperationSemantics;
  readonly verifiability: EffectVerifiability;
  readonly policy: RecoveryPolicy;
  /**
   * Concrete enforcement flag: true when the loop MUST NOT dispatch a new
   * mutation for this operation while the classification stands
   * (observe/reconcile/block). The loop enforces it (R01 wiring; runtime
   * witnesses in R03).
   */
  readonly blocksNewMutation: boolean;
  /** True when the effect state can and must be verified by observation. */
  readonly verificationRequired: boolean;
  /** true: the error is surfaced to the model as a read-only observation. */
  readonly surfaceAsObservation: boolean;
  /** true: the surfaced error must be sanitized per the principal's authorizations. */
  readonly sanitizeErrorForModel: boolean;
  readonly reason: string;
}

/** Conservative default semantics (used when trusted metadata is missing/unknown). */
export const CONSERVATIVE_SEMANTICS: OperationSemantics = {
  readOnly: false,
  idempotent: false,
  observable: false,
  known: false,
};

/**
 * Classify a failed operation across the INDEPENDENT dimensions and derive
 * the recovery policy. Pure + deterministic. Classification/presentation only.
 */
export function classifyRecovery(ctx: RecoveryContext): RecoveryClassification {
  const semantics = ctx.semantics ?? CONSERVATIVE_SEMANTICS;
  const { origin } = ctx;
  const verifiable = ctx.effectVerifiable === true || semantics.observable;
  const verifiability: EffectVerifiability = verifiable ? "verifiable" : "not_verifiable";

  // Dimension 2 — effect state, determined ONLY by authoritative evidence or
  // read-only semantics. The error origin (dimension 1) NEVER determines it.
  const ev = ctx.effectEvidence;
  const authoritative =
    ev !== undefined && (ev.source === "verified" || ev.source === "observed");
  let effectState: EffectState;
  let effectBasis: RecoveryClassification["effectBasis"];
  if (authoritative) {
    // Verified/observed evidence prevails over every assumption (BC02) —
    // even over a read-only declaration (conservative: trust the evidence).
    effectState = ev!.state;
    effectBasis = ev!.source;
  } else if (semantics.readOnly) {
    // Read-only: no effect can exist (dimension 3 decides, not origin).
    effectState = "absent";
    effectBasis = "semantics";
  } else {
    // No authoritative evidence => conservative INDETERMINATE. Assumed
    // evidence is discounted (it carries no authority).
    effectState = "indeterminate";
    effectBasis = "none";
  }

  // Dimension 5 — recovery policy derived from the effect state.
  let policy: RecoveryPolicy;
  if (effectState === "absent") policy = "retry";
  else if (effectState === "applied") policy = "block";
  else if (effectState === "partial") policy = "reconcile";
  else policy = "observe";

  const blocksNewMutation = policy !== "retry";
  const verificationRequired = policy === "observe" && verifiable;

  let reason: string;
  if (policy === "retry" && effectBasis === "semantics") {
    reason =
      "read-only operation (trusted metadata): no effect possible; error surfaced as " +
      "sanitized read-only observation; retry safe (bounded by the loop; AUTH-06 " +
      "re-checked at every dispatch)";
  } else if (policy === "retry") {
    reason =
      "mutation effect verified ABSENT (" + effectBasis + " evidence): a retry duplicates " +
      "no effect -> retry authorized (bounded by the loop; AUTH-06 re-checked at every " +
      "dispatch; authority/budget/deadline re-examined through the loop)";
  } else if (policy === "block") {
    reason =
      "mutation effect ALREADY APPLIED (" + effectBasis + " evidence): a retry would " +
      "DUPLICATE the effect -> retry blocked; route to B-003 reconciliation when the " +
      "postcondition is uncertain; error surfaced as sanitized observation";
  } else if (policy === "reconcile") {
    reason =
      "mutation effect PARTIALLY APPLIED (" + effectBasis + " evidence): reconciliation is " +
      "MANDATORY before any further action (B-003 path); new mutations blocked";
  } else {
    const idempotencyNote = semantics.idempotent
      ? "; idempotency does NOT authorize a replay while the effect state is unverified"
      : "";
    const verificationNote = verificationRequired
      ? "; the effect is verifiable: observe/verify the effect state before any further act"
      : "";
    const assumedNote =
      ev !== undefined
        ? "; assumed (unverified) evidence discounted — only verified/observed evidence is authoritative"
        : "";
    reason =
      "mutation effect INDETERMINATE (no authoritative evidence — the error origin NEVER " +
      "determines the effect state): uncertain_effect guard blocks blind retry -> " +
      "mandatory observation" + idempotencyNote + verificationNote + assumedNote;
  }

  return {
    origin,
    effectState,
    effectBasis,
    semantics,
    verifiability,
    policy,
    blocksNewMutation,
    verificationRequired,
    surfaceAsObservation: true,
    sanitizeErrorForModel: true,
    reason,
  };
}
