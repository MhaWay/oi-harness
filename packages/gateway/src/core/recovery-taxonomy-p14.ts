/**
 * P14-B — Governed Capability Availability & Recovery Integration:
 *          generalized recovery taxonomy.
 *
 * Resumes P13-D (the recovery matrix) and generalizes the P12 read-only
 * semantics (experimentalSemanticsResolver, V1/V3 — NOT modified here) from
 * the binary read_only/mutating classification to the FULL error-state
 * taxonomy, driven by TRUSTED operation metadata (registry/device-declared),
 * NEVER by the tool name alone and NEVER by planner output.
 *
 * P13-D TAXONOMY (three independent dimensions):
 *  1. ERROR ORIGIN: application (the tool ran and returned an error) vs
 *     transport (the request did not arrive / did not come back).
 *  2. EFFECT STATE: certainly ABSENT / ALREADY APPLIED / INDETERMINATE —
 *     tracked independently of the error origin.
 *  3. OBSERVABILITY / REPEATABILITY: is the effect observable/verifiable?
 *     is the operation idempotent/repeatable?
 *
 * GOVERNANCE CONTRACT (inherited — UNCHANGED):
 *  - Errors are surfaced as READ-ONLY OBSERVATIONS (never hard stops); the
 *    model observes them and the runtime decides recovery.
 *  - TRANSPORT errors => the effect is AT MOST indeterminate => mandatory
 *    observation, no blind retry.
 *  - APPLIED effects => a retry would DUPLICATE the effect => blocked
 *    (B-003 reconciliation path).
 *  - INDETERMINATE effects => the uncertain_effect guard blocks blind retry
 *    => mandatory observation.
 *  - RETRY is BOUNDED: this module classifies; the execution loop enforces
 *    the retry budget/deadline and re-checks authority (AUTH-06) before
 *    EVERY act — a retry is a fresh dispatch that re-passes the gate.
 *  - Classification/presentation ONLY: it NEVER decides execution and NEVER
 *    verifies effects on its own; the dispatch gate (AUTH-06) and the
 *    uncertain_effect guard remain the enforcement points.
 *  - Opt-in / reversible / isolated: NEW module. The frozen P12 semantics
 *    resolver and the frozen A-F governance contracts are NOT modified.
 */

/** Where an error originated (P13-D dimension 1). */
export type ErrorOrigin = "application" | "transport";

/** State of the operation's effect (P13-D dimension 2), independent of origin. */
export type EffectState = "absent" | "applied" | "indeterminate";

/** Recovery policy derived from the taxonomy. */
export type RecoveryPolicy = "retry_safe" | "observe_required" | "block";

/**
 * TRUSTED operation semantics (P14-B): declared by the registry / device tool
 * metadata — NOT guessed from the tool name and NOT from planner output. When
 * a property is unknown the wiring MUST supply the CONSERVATIVE value
 * (readOnly=false, idempotent=false, observable=false).
 */
export interface OperationSemantics {
  /** Produces no effect (a read). */
  readonly readOnly: boolean;
  /** Safe to repeat without duplicating an effect. */
  readonly idempotent: boolean;
  /** The effect is observable / verifiable after the fact. */
  readonly observable: boolean;
}

export interface RecoveryContext {
  /** Trusted operation semantics (see OperationSemantics). */
  readonly semantics: OperationSemantics;
  /** Where the error originated. */
  readonly origin: ErrorOrigin;
  /**
   * Runtime-observed effect application for mutations. `true` = effect applied,
   * `false` = certainly not applied, `undefined` = unknown (treated as
   * INDETERMINATE — conservative). Read-only operations ignore this (no effect).
   */
  readonly effectApplied?: boolean;
}

export interface RecoveryClassification {
  readonly origin: ErrorOrigin;
  readonly effectState: EffectState;
  readonly semantics: OperationSemantics;
  readonly policy: RecoveryPolicy;
  /** true: the error is surfaced to the model as a read-only observation. */
  readonly surfaceAsObservation: boolean;
  readonly reason: string;
}

/** Conservative default semantics (used when trusted metadata is missing). */
export const CONSERVATIVE_SEMANTICS: OperationSemantics = {
  readOnly: false,
  idempotent: false,
  observable: false,
};

/**
 * Classify a failed operation into the P13-D recovery taxonomy and derive the
 * recovery policy. Pure + deterministic. Classification/presentation only.
 */
export function classifyRecovery(ctx: RecoveryContext): RecoveryClassification {
  const { semantics, origin } = ctx;

  // Read-only operations produce NO effect: an error is always a safe,
  // retryable observation (regardless of origin).
  if (semantics.readOnly) {
    return {
      origin,
      effectState: "absent",
      semantics,
      policy: "retry_safe",
      surfaceAsObservation: true,
      reason:
        "read-only operation (trusted metadata): no effect possible; error observed " +
        "as a read-only observation; retry safe (bounded by the loop, AUTH-06 rechecked)",
    };
  }

  // Mutation: determine the effect state (independent of the error origin).
  let effectState: EffectState;
  if (origin === "transport") {
    // Transport: the request may not have arrived / not have come back — the
    // effect is AT MOST indeterminate (conservative), regardless of effectApplied.
    effectState = "indeterminate";
  } else {
    // Application: use the runtime-observed effect state; unknown -> indeterminate.
    effectState =
      ctx.effectApplied === true ? "applied" : ctx.effectApplied === false ? "absent" : "indeterminate";
  }

  let policy: RecoveryPolicy;
  let reason: string;
  if (effectState === "applied") {
    policy = "block";
    reason =
      "mutation effect ALREADY APPLIED: a retry would DUPLICATE the effect -> retry blocked; " +
      "route to B-003 reconciliation; error surfaced as observation";
  } else if (effectState === "indeterminate") {
    policy = "observe_required";
    reason =
      "mutation effect INDETERMINATE (transport, or unverified outcome): uncertain_effect " +
      "guard blocks blind retry -> mandatory observation";
  } else {
    policy = "retry_safe";
    reason =
      "mutation effect CERTAINLY ABSENT: a retry duplicates no effect -> retry safe " +
      "(bounded by the loop; AUTH-06 rechecked at every dispatch)";
  }

  return { origin, effectState, semantics, policy, surfaceAsObservation: true, reason };
}
