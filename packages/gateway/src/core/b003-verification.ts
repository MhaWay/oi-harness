// B-003 — capability-specific effect verifiers (Subagent B, B-003 Phase 2).
// Spec: docs/SPEC-B003.md rev.03 §1.1–§1.3, §2.2–§2.3.
// TARGETED REWORK (REV-B-003-04, verdict TARGETED_REWORK_REQUIRED):
//   W03 item 1 — VerifyInput now carries the EXTENDED dispatch context
//     (frozen VerifyRefRequest shape: deviceId, capability, target,
//     operationId, ...). The verifier binds the attested operation to the
//     TRANSPORTED request: two writes to DIFFERENT devices with the SAME
//     args are now DISTINGUISHABLE; any context/verifyRef/binding conflict
//     => null (fail closed).
//   W03 item 2 — evidence semanticLevel compatibility: the emitted level
//     MUST be one the verifier DECLARES (declaredSemanticLevels); a
//     mismatch => null (fail closed). A verifier declaring "executed" can
//     NEVER emit "postcondition+correlation" evidence (or vice versa).
//   W03 item 3 — CE-1 PRESERVED: the verifier ALWAYS stamps its OWN
//     verifierId/provenanceFingerprint into the evidence; VerifyInput
//     carries NO identity fields — a caller can NEVER override them.
//   W03-R (REV-B-003-05 residual — P0_TRANSPORT_REFERENCE_CORRELATION) —
//     capability-specific FULL binding of the ACTUAL dispatch:
//     fs.write => (device, target, expectedDigest, operationRef);
//     exec => (device, executionId, ledgerRef); device mutation =>
//     (deviceId, operationId). Every capability-specific reference field
//     must be PRESENT (mandatory persistent inputs, spec §1.1) and
//     CORRELATED with the actually transported operation: the
//     dispatchContext's toolName/argsHash/dispatchKey must correspond to
//     the dispatch verified, and the context operationId (when supplied)
//     must correspond to the attested operation id (operationRef /
//     executionId / operationId). ANY contradiction => null (fail closed
//     — NEVER attest on a mis-correlated reference). PRESENT
//     dispatchContext is bound AUTHORITATIVELY; ABSENT => the current
//     fail-closed behaviour is UNCHANGED.
//   W07 item 4 — COOPERATIVE CANCELLATION: verify() accepts an optional
//     VerifierCancellationToken (frozen contract); the host transport is
//     raced against the token; on cancellation/timeout the underlying
//     operation is CANCELLED (AbortSignal where the transport supports it)
//     and a LATE result is NEVER committed (the promise resolves null and
//     the late value is dropped). Timeout STILL NEVER yields not_applied.
// FROZEN contracts consumed (NEVER modified): packages/core/src/b003-contracts.ts
// (VerificationRef, VerificationEvidence, VerifyRefRequest,
// validateVerifyRefRequest, VerifierCancellationToken, verifyRefDigest,
// canonicalize) and stableHash from "@o-harness/core".
//
// OFF-LOOP (operator-driven reconciliation); the dispatch hot path is UNCHANGED.
//
// Hard rules (spec §1.3, binding):
// - Evidence is DATA: read-back content is HASHED, never interpreted as
//   instructions.
// - Conservative direction everywhere: anything not provable => null
//   (uncertainty preserved; fail closed). null IS the unknown signal —
//   verifiers NEVER return state "unknown".
// - Timeout / missing response / host error NEVER yields not_applied.
// - not_applied requires POSITIVE conclusive evidence incl. late-application
//   exclusion; absence NEVER proves non-execution.
//
// All transports are HOST-INJECTED (dependency injection only; NO new
// dependencies). Each verifier is bound to capability + device + verifierId +
// provenanceFingerprint (persistent provenance, spec §2.3).

import { canonicalize, stableHash, validateVerifyRefRequest, verifyRefDigest } from "@o-harness/core";
import type {
  VerificationEvidence,
  VerificationRef,
  VerifyRefRequest,
  VerifierCancellationToken,
} from "@o-harness/core";

// ---------------------------------------------------------------------------
// Core shapes
// ---------------------------------------------------------------------------

export type EffectClass = "idempotent" | "non_idempotent" | "unknown";

/** Full dispatch context handed to a verifier by the reconciliation path
 *  (spec §2.2): {dispatchKey, missionId, toolName, argsHash, effectClass,
 *  intentTs, verifyRef}.
 *
 *  W03 item 1 (REV-B-003-04): ADDITIVELY extended with `dispatchContext` —
 *  the ACTUAL dispatch context the trusted boundary knows, aligned with the
 *  FROZEN VerifyRefRequest shape (deviceId, capability, target, operationId,
 *  normalizedParamsHash, ...). OPTIONAL and additive: ABSENT => the legacy
 *  path is UNCHANGED (existing callers keep working). PRESENT => the context
 *  is MANDATORY-CONSISTENT: it is validated (validateVerifyRefRequest) and
 *  bound to the verifier binding AND the persistent verifyRef; ANY conflict
 *  (device / capability / target / operationId) => null (fail closed).
 *  The toolName-only fallback is for verifier LOOKUP ONLY — never proof. */
export interface VerifyInput {
  dispatchKey: string;
  missionId: string;
  toolName: string;
  argsHash: string;
  effectClass: EffectClass;
  intentTs: number;
  verifyRef?: VerificationRef;
  /** W03: extended dispatch context (frozen VerifyRefRequest shape). */
  dispatchContext?: VerifyRefRequest;
  /** W07: cooperative-cancellation token surface. ADDITIVE — the kernel
   *  passes the token BOTH as verify()'s second argument AND on the input
   *  (the surface the runtime witness reads); the verifiers accept either
   *  (the second argument takes precedence). */
  cancellationToken?: VerifierCancellationToken;
}

/** A verifier is bound to the CAPABILITY + DEVICE actually verified — not
 *  merely a registry string (spec §2.2). verify() returns a FULL
 *  VerificationEvidence or null; null means "still unknown" (fail closed). */
export interface EffectVerifier {
  verifierId: string;
  capability: string;
  deviceId: string;
  provenanceFingerprint: string;
  semanticLevel: string;
  /** W03 item 2: the COMPLETE set of semantic levels this verifier may emit
   *  evidence at (additive; OPTIONAL on the interface — the built-in
   *  verifiers ALWAYS declare it). Evidence at ANY other level => null
   *  (fail closed). The kernel writer gate (CE-1) MAY cross-check emitted
   *  evidence against this declared set via compatibleSemanticLevel(). */
  semanticLevels?: readonly string[];
  /** What this verifier PROVES and what it does NOT (spec §1.2 capability
   *  contract — host-declared per verifier). */
  guarantees: string;
  /** W07 item 4: the OPTIONAL cooperative-cancellation token. When
   *  provided, the verifier races its host transport(s) against the token:
   *  on cancellation (or timeout) the underlying operation is CANCELLED
   *  (abort signal where the transport supports it) and a LATE result is
   *  NEVER committed (resolves null; the late value is dropped). Absent
   *  token => the legacy timeout-only path (backward compatible). */
  verify(input: VerifyInput, cancellationToken?: VerifierCancellationToken): Promise<VerificationEvidence | null>;
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

const DEFAULT_TIMEOUT_MS = 5000;

function nonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.length > 0;
}

/** W07: a token is usable only when it is a well-formed object exposing
 *  `aborted` + `onCancel`. A malformed token is IGNORED (the timeout path
 *  still applies) — conservative, never a crash. */
function usableToken(token: VerifierCancellationToken | undefined): token is VerifierCancellationToken {
  return (
    !!token &&
    typeof token === "object" &&
    typeof token.onCancel === "function"
  );
}

/** Race a host transport call against a timeout AND (W07 item 4) against an
 *  OPTIONAL VerifierCancellationToken. A timeout, a cancellation, a rejection
 *  or a missing response resolves null — uncertainty preserved, NEVER
 *  not_applied (spec §1.3).
 *
 *  Cancellation semantics (W07):
 *  - An ALREADY-aborted token => the transport is NEVER started (null).
 *  - On timeout OR token cancellation the underlying operation is CANCELLED:
 *    the per-call AbortSignal passed to the transport is aborted (the
 *    transport should abort the host read / ledger call where it supports
 *    it; transports that cannot simply ignore the signal).
 *  - A LATE result is NEVER committed: once the race is settled, ANY later
 *    resolution/rejection of the transport is DROPPED (the promise already
 *    resolved null). */
async function hostCall<T>(
  fn: (signal: AbortSignal | undefined) => Promise<T>,
  timeoutMs: number,
  token?: VerifierCancellationToken,
): Promise<T | null> {
  try {
    if (usableToken(token) && token.aborted === true) return null; // cancelled before start
    return await new Promise<T | null>((resolve) => {
      let settled = false;
      const controller = new AbortController();
      const finish = (value: T | null): void => {
        if (settled) return; // a LATE result is NEVER committed
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => {
        // Timeout: cancel the underlying operation; resolve null — the LATE
        // result (if any) is dropped by `finish`. NEVER not_applied.
        controller.abort();
        finish(null);
      }, timeoutMs);
      if (usableToken(token)) {
        token.onCancel(() => {
          controller.abort(); // cooperative cancellation of the host call
          finish(null);
        });
      }
      Promise.resolve()
        .then(() => fn(controller.signal))
        .then((value) => finish(value), () => finish(null));
    });
  } catch {
    return null;
  }
}

/** Deterministic digest of read-back bytes: the bytes are converted to a
 *  canonical base64 string and hashed with the SINGLE repo hash (stableHash).
 *  The content itself is DATA — hashed, never interpreted, never logged. */
export function digestReadbackBytes(bytes: Uint8Array): string {
  return stableHash(Buffer.from(bytes).toString("base64"));
}

/** Capability pattern match: exact equality, or a "*" suffix treated as a
 *  prefix pattern (e.g. "device:*" matches "device:dev1:toggle"). */
export function matchesCapabilityPattern(pattern: string, capability: string): boolean {
  if (!nonEmptyString(pattern) || !nonEmptyString(capability)) return false;
  if (pattern === capability) return true;
  if (pattern.endsWith("*")) return capability.startsWith(pattern.slice(0, -1));
  return false;
}

// ---------------------------------------------------------------------------
// W03 item 1 — extended dispatch context binding helpers
// ---------------------------------------------------------------------------

/** Validate the extended dispatch context against the verifier's OWN
 *  binding. Returns a conflict reason (=> the caller returns null, fail
 *  closed) or null when the context is ABSENT, valid and consistent.
 *  The context is validated with the FROZEN validateVerifyRefRequest —
 *  toolName/argsHash/deviceId/capability are mandatory there. */
function contextBindingConflict(
  ctx: VerifyRefRequest | undefined,
  binding: { deviceId: string; capabilityMatches: (capability: string) => boolean },
): string | null {
  if (ctx === undefined) return null; // absent => legacy path, UNCHANGED
  const err = validateVerifyRefRequest(ctx);
  if (err !== null) return "invalid_dispatch_context:" + err;
  if (ctx.deviceId !== binding.deviceId) return "context_device_misbinding";
  if (!binding.capabilityMatches(ctx.capability)) return "context_capability_misbinding";
  return null;
}

/** W03 item 1: the operation the verifier attests MUST correspond to the
 *  operation the transport ACTUALLY uses. Both ids present and DIFFERENT =>
 *  conflict (=> null, fail closed). Either one absent => no conflict claim
 *  (the persistent verifyRef id remains the attested anchor — no inference). */
function operationIdConflict(
  contextOperationId: string | undefined,
  refOperationId: string | undefined,
): boolean {
  return (
    nonEmptyString(contextOperationId) &&
    nonEmptyString(refOperationId) &&
    contextOperationId !== refOperationId
  );
}

/** W03 item 1: same correspondence rule for the normalized TARGET (both
 *  present and different => conflict => null). */
function targetConflict(contextTarget: string | undefined, refTarget: string | undefined): boolean {
  return (
    nonEmptyString(contextTarget) &&
    nonEmptyString(refTarget) &&
    contextTarget !== refTarget
  );
}

/** W03-R (REV-B-003-05 residual): the dispatchContext describes THE ACTUAL
 *  DISPATCH — its toolName/argsHash/dispatchKey MUST CORRESPOND to the
 *  dispatch being verified (checked when BOTH sides are present; an empty
 *  side carries no correlation claim). Any contradiction => null (fail
 *  closed — NEVER attest on a mis-correlated reference). Capability-
 *  SPECIFIC reference fields (target/operationRef/executionId/ledgerRef)
 *  are bound by each verifier's own checks + contextBindingConflict +
 *  operationIdConflict/targetConflict. */
function contextDispatchConflict(
  ctx: VerifyRefRequest | undefined,
  input: VerifyInput,
): string | null {
  if (ctx === undefined) return null; // absent => legacy path, UNCHANGED
  if (
    nonEmptyString(input.toolName) &&
    nonEmptyString(ctx.toolName) &&
    ctx.toolName !== input.toolName
  ) {
    return "context_toolName_mismatch";
  }
  if (
    nonEmptyString(input.argsHash) &&
    nonEmptyString(ctx.argsHash) &&
    ctx.argsHash !== input.argsHash
  ) {
    return "context_argsHash_mismatch";
  }
  if (
    nonEmptyString(input.dispatchKey) &&
    nonEmptyString(ctx.dispatchKey) &&
    ctx.dispatchKey !== input.dispatchKey
  ) {
    return "context_dispatchKey_mismatch";
  }
  return null;
}

/** Identifiers-only binding of the extended context into the evidence
 *  DETAIL (W04: identifiers/hashes only — content is never represented
 *  raw). This is what makes two writes to DIFFERENT devices with the SAME
 *  argsHash DISTINGUISHABLE in the attested evidence. ABSENT ctx => the
 *  detail is UNCHANGED (legacy shape preserved). */
function boundContextDetail(ctx: VerifyRefRequest | undefined): Record<string, unknown> | undefined {
  if (ctx === undefined) return undefined;
  return {
    deviceId: ctx.deviceId,
    capability: ctx.capability,
    ...(nonEmptyString(ctx.target) ? { target: ctx.target } : {}),
    ...(nonEmptyString(ctx.operationId) ? { operationId: ctx.operationId } : {}),
    ...(nonEmptyString(ctx.normalizedParamsHash) ? { normalizedParamsHash: ctx.normalizedParamsHash } : {}),
  };
}

// ---------------------------------------------------------------------------
// W03 item 2 — semanticLevel compatibility (exported for the writer gate)
// ---------------------------------------------------------------------------

/** W03 item 2: returns the level when it is one the verifier DECLARES,
 *  null otherwise (fail closed). Exported so the kernel writer gate (CE-1)
 *  can cross-check emitted evidence against the registered verifier's
 *  declared contract. A verifier with NO declared set is treated as
 *  UNDECLARED => null (the built-in verifiers always declare). */
export function compatibleSemanticLevel(
  declaredLevels: readonly string[] | undefined,
  level: string,
): string | null {
  if (!nonEmptyString(level)) return null;
  if (!Array.isArray(declaredLevels) || declaredLevels.length === 0) return null;
  return declaredLevels.includes(level) ? level : null;
}

// ---------------------------------------------------------------------------
// Evidence construction (single choke point — W03 items 2 + 3 enforced HERE)
// ---------------------------------------------------------------------------

function buildEvidence(
  input: VerifyInput,
  ref: VerificationRef,
  params: {
    capability: string;
    deviceId: string;
    state: "applied" | "not_applied";
    semanticLevel: string;
    evidenceSource: string;
    detail: Record<string, unknown>;
    verifierId: string;
    provenanceFingerprint: string;
    /** W03 item 2: the verifier's declared level set. */
    declaredLevels: readonly string[];
  },
): VerificationEvidence | null {
  // W03 item 2 (fail closed): the emitted semanticLevel MUST be one the
  // verifier DECLARES. A verifier declaring "executed" can NEVER emit
  // "postcondition+correlation" (or any undeclared level) => null.
  if (!Array.isArray(params.declaredLevels) || !params.declaredLevels.includes(params.semanticLevel)) {
    return null;
  }
  // CE-1 PRESERVED (W03 item 3): the verifier ALWAYS stamps its OWN
  // verifierId/provenanceFingerprint. VerifyInput carries NO identity
  // fields — a caller can NEVER override them; the guard below is the last
  // line of defence (fail closed).
  if (!nonEmptyString(params.verifierId) || !nonEmptyString(params.provenanceFingerprint)) {
    return null;
  }
  return {
    missionId: input.missionId,
    dispatchKey: input.dispatchKey,
    capability: params.capability,
    deviceId: params.deviceId,
    verifyRefDigest: verifyRefDigest(ref),
    state: params.state,
    semanticLevel: params.semanticLevel,
    evidenceSource: params.evidenceSource,
    observedAt: Date.now(),
    verifierId: params.verifierId,
    provenanceFingerprint: params.provenanceFingerprint,
    // Sanitized structured detail (W04): identifiers/hashes only — the
    // read-back CONTENT itself is only ever represented by its hash.
    detailHash: stableHash(canonicalize(params.detail)),
  };
}

function requireBinding(opts: {
  verifierId: string;
  deviceId: string;
  provenanceFingerprint: string;
}, className: string): void {
  if (!nonEmptyString(opts.verifierId)) throw new Error(`${className}: verifierId required`);
  if (!nonEmptyString(opts.deviceId)) throw new Error(`${className}: deviceId required`);
  if (!nonEmptyString(opts.provenanceFingerprint)) {
    throw new Error(`${className}: provenanceFingerprint required`);
  }
}

function normalizeTimeout(timeoutMs: number | undefined): number {
  if (timeoutMs === undefined) return DEFAULT_TIMEOUT_MS;
  if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error("timeoutMs must be a positive finite number");
  }
  return timeoutMs;
}

// ---------------------------------------------------------------------------
// W07 item 4 — transport call options (abort-aware host-injected transports)
// ---------------------------------------------------------------------------

/** W07: optional per-call options for host-injected transports. `signal`
 *  is aborted when the verifier times out OR the caller's cancellation
 *  token fires. Transports that support aborting the underlying host
 *  operation SHOULD honour it; transports that cannot simply ignore it.
 *  BACKWARD COMPATIBLE: existing single-parameter transports
 *  ((target) => ...) keep working — the extra argument is simply ignored. */
export interface TransportCallOptions {
  signal?: AbortSignal;
}

// ---------------------------------------------------------------------------
// FsWriteVerifier (capability "fs.write") — spec §1.2 rows 1–2
// ---------------------------------------------------------------------------

/** Host-injected read-back transport: current content of `target`, or null
 *  when the target cannot be read (missing/inaccessible => unknown).
 *  W07: the optional second argument carries the abort signal (cancelled
 *  transports should abort the host read where they support it). */
export type FsReadback = (target: string, opts?: TransportCallOptions) => Promise<Uint8Array | null>;

/** Host-injected device-ledger attestation: does the ledger attest THAT
 *  operationRef executed? true = attested; false = definitively not executed
 *  (=> pre-existing-content case); null = ledger incomplete/unknown.
 *  W07: abort-aware (see FsReadback). */
export type FsLedgerAttestation = (operationRef: string, opts?: TransportCallOptions) => Promise<boolean | null>;

export interface FsWriteVerifierOptions {
  verifierId: string;
  deviceId: string;
  provenanceFingerprint: string;
  read: FsReadback;
  attestOperation: FsLedgerAttestation;
  timeoutMs?: number;
}

export const FS_WRITE_SEMANTIC_LEVEL = "postcondition+correlation";
/** W03 item 2: the ONLY semantic levels this verifier may emit evidence at. */
export const FS_WRITE_DECLARED_LEVELS: readonly string[] = [FS_WRITE_SEMANTIC_LEVEL];

/** Verifies an fs.write dispatch. Settlement rule (spec §1.2):
 *  read-back digest === expectedDigest (postcondition) AND ledger attests
 *  operationRef (correlation) => applied at "postcondition+correlation".
 *  - Read-back match WITHOUT correlation => null (indicative only —
 *    pre-existing-content case; INT-30N-5).
 *  - Read-back mismatch => null (concurrent modification — NEVER not_applied
 *    by itself).
 *  - Missing verifyRef/target/expectedDigest/operationRef => null
 *    (unverifiable). Timeout/missing response => null.
 *  W03 item 1: when VerifyInput.dispatchContext is present it is validated
 *  and BOUND — device/capability must match the verifier binding, target and
 *  operationId must CORRESPOND to the persistent verifyRef; any conflict =>
 *  null (fail closed). Two writes to DIFFERENT devices with the SAME args
 *  are therefore DISTINGUISHABLE (context device binding + evidence detail).
 *  W07 item 4: verify() accepts an optional cancellation token; on
 *  cancellation/timeout the host read/ledger call is aborted and a LATE
 *  result is NEVER committed. */
export class FsWriteVerifier implements EffectVerifier {
  readonly verifierId: string;
  readonly capability = "fs.write";
  readonly deviceId: string;
  readonly provenanceFingerprint: string;
  readonly semanticLevel = FS_WRITE_SEMANTIC_LEVEL;
  /** W03 item 2: declared level set (enforced at evidence construction). */
  readonly semanticLevels: readonly string[] = FS_WRITE_DECLARED_LEVELS;
  readonly guarantees =
    "Guarantees: the FINAL CONTENT STATE of the target at verification time " +
    "(postcondition: read-back digest === expectedDigest) CORRELATED to THIS " +
    "dispatch's operationRef via device-ledger attestation => state 'applied' " +
    "at semantic level 'postcondition+correlation'. Does NOT guarantee: " +
    "filesystem metadata/timestamp side effects; durability beyond the " +
    "observed read-back; that the content was produced by THIS operation when " +
    "correlation is absent (a read-back match WITHOUT ledger attestation is " +
    "indicative only => null, pre-existing-content case). A read-back " +
    "mismatch is NEVER not_applied by itself (concurrent modification) => null.";

  #read: FsReadback;
  #attestOperation: FsLedgerAttestation;
  #timeoutMs: number;

  constructor(opts: FsWriteVerifierOptions) {
    requireBinding(opts, "FsWriteVerifier");
    if (typeof opts.read !== "function") throw new Error("FsWriteVerifier: read transport required");
    if (typeof opts.attestOperation !== "function") {
      throw new Error("FsWriteVerifier: attestOperation transport required");
    }
    this.verifierId = opts.verifierId;
    this.deviceId = opts.deviceId;
    this.provenanceFingerprint = opts.provenanceFingerprint;
    this.#read = opts.read;
    this.#attestOperation = opts.attestOperation;
    this.#timeoutMs = normalizeTimeout(opts.timeoutMs);
  }

  async verify(
    input: VerifyInput,
    cancellationToken?: VerifierCancellationToken,
  ): Promise<VerificationEvidence | null> {
    try {
      if (!nonEmptyString(input.dispatchKey) || !nonEmptyString(input.missionId)) return null;
      const ref = input.verifyRef;
      if (!ref || ref.capability !== "fs.write") return null;
      const target = ref.target;
      const expectedDigest = ref.expectedDigest;
      const operationRef = ref.operationRef;
      if (!nonEmptyString(target) || !nonEmptyString(expectedDigest) || !nonEmptyString(operationRef)) {
        return null; // unverifiable — no inference is ever attempted (spec §1.1)
      }
      // W03-R (REV-B-003-05): CAPABILITY-SPECIFIC FULL BINDING for
      // fs.write — ALL minimum persistent inputs of spec §1.1
      // (device, target, expectedDigest, operationRef) must be PRESENT and
      // bound. `device` is now MANDATORY (a missing device reference is
      // UNVERIFIABLE — no inference, fail closed).
      if (!nonEmptyString(ref.device) || ref.device !== this.deviceId) {
        return null; // device missing or misbound — fail closed
      }

      // W03 item 1: bind the attested operation to the TRANSPORTED request.
      const ctx = input.dispatchContext;
      if (
        contextBindingConflict(ctx, {
          deviceId: this.deviceId,
          capabilityMatches: (cap) => cap === "fs.write",
        }) !== null
      ) {
        return null; // invalid / misbound extended context — fail closed
      }
      if (contextDispatchConflict(ctx, input) !== null) return null;
      if (operationIdConflict(ctx?.operationId, operationRef)) return null;
      if (targetConflict(ctx?.target, target)) return null;
      // expectedDigest: bound to the OBSERVED operation — the read-back
      // digest MUST equal it (checked below); a wrong expectedDigest can
      // NEVER be silently overridden by the context (the context carries
      // no digest field — the observed read-back is the only authority).

      const token = cancellationToken ?? input.cancellationToken;
      const bytes = await hostCall(
        (signal) => this.#read(target, { signal }),
        this.#timeoutMs,
        token,
      );
      if (bytes === null || !(bytes instanceof Uint8Array)) return null;

      const readbackDigest = digestReadbackBytes(bytes);
      if (readbackDigest !== expectedDigest) {
        // Mismatch: a concurrent modification is possible — indicative only,
        // NEVER not_applied by itself (spec §1.2). Uncertainty preserved.
        return null;
      }

      // Postcondition satisfied. Applied ONLY WITH operation correlation.
      const attested = await hostCall(
        (signal) => this.#attestOperation(operationRef, { signal }),
        this.#timeoutMs,
        token,
      );
      if (attested !== true) {
        // false => content pre-existed this operation (indicative only);
        // null => ledger incomplete/unknown. Both => null.
        return null;
      }

      const detail: Record<string, unknown> = { readbackDigest, ledgerAttested: true };
      const bound = boundContextDetail(ctx);
      if (bound !== undefined) detail.boundContext = bound; // W03 item 1: identifiers only
      return buildEvidence(input, ref, {
        capability: "fs.write",
        deviceId: this.deviceId,
        state: "applied",
        semanticLevel: FS_WRITE_SEMANTIC_LEVEL,
        evidenceSource: "fs-readback+ledger-attestation",
        detail,
        verifierId: this.verifierId,
        provenanceFingerprint: this.provenanceFingerprint,
        declaredLevels: this.semanticLevels,
      });
    } catch {
      return null; // fail closed — uncertainty preserved
    }
  }
}

// ---------------------------------------------------------------------------
// ExecVerifier (capability "exec") — spec §1.2 rows 3–4 + terminal row
// ---------------------------------------------------------------------------

export type ExecLedgerStatus = "executed" | "terminal_not_executed" | "incomplete";

/** Host-injected execution-ledger query. CONTRACT: "terminal_not_executed"
 *  may ONLY be returned when the device contract attests a TERMINAL
 *  non-execution state whose completeness watermark covers the dispatch
 *  window AND definitively excludes late application. Any weaker guarantee
 *  (watermark only, in-progress, absent) MUST be reported as "incomplete" or
 *  null — the verifier maps those to null and NEVER settles not_applied by
 *  absence alone (spec §1.2 / §1.3, INT-30N-6 / INT-30N-16).
 *  W07: abort-aware (see FsReadback). */
export type ExecLedgerQuery = (executionId: string, opts?: TransportCallOptions) => Promise<ExecLedgerStatus | null>;

/** Optional additional host attestation: the ledger completeness watermark
 *  covers the dispatch window of THIS dispatch. When provided,
 *  "terminal_not_executed" settles not_applied ONLY if it returns true.
 *  W07: abort-aware (see FsReadback). */
export type ExecWatermarkQuery = (ctx: {
  executionId: string;
  intentTs: number;
}, opts?: TransportCallOptions) => Promise<boolean>;

export interface ExecVerifierOptions {
  verifierId: string;
  deviceId: string;
  provenanceFingerprint: string;
  ledgerStatus: ExecLedgerQuery;
  watermarkCoversDispatchWindow?: ExecWatermarkQuery;
  timeoutMs?: number;
}

export const EXEC_EXECUTED_LEVEL = "executed";
export const EXEC_TERMINAL_NON_EXECUTION_LEVEL = "terminal_non_execution";
/** W03 item 2: the ONLY semantic levels this verifier may emit evidence at. */
export const EXEC_DECLARED_LEVELS: readonly string[] = [
  EXEC_EXECUTED_LEVEL,
  EXEC_TERMINAL_NON_EXECUTION_LEVEL,
];

/** Verifies an exec dispatch against the device execution ledger.
 *  - "executed" => applied at "executed" — the contract declares this level
 *    proves OPERATION EXECUTION, NOT goal attainment nor all side effects.
 *  - "terminal_not_executed" (terminal attestation; watermark covering the
 *    dispatch window + late-application exclusion per the host contract)
 *    => not_applied at "terminal_non_execution".
 *  - "incomplete" / null / absent / timeout => null (NEVER not_applied by
 *    absence alone).
 *  W03 item 1 + W03-R (REV-B-003-05): when VerifyInput.dispatchContext is
 *  present it is validated and BOUND to the verifier binding (device +
 *  capability) AND to the dispatch being verified (toolName/argsHash/
 *  dispatchKey correspondence). The exec ledger correlation ids are
 *  `executionId` + `ledgerRef` (BOTH mandatory persistent inputs, spec
 *  §1.1); the context's transported `operationId`, WHEN supplied, MUST
 *  CORRESPOND to the executionId attested (a mismatch => null — never
 *  attest on a mis-correlated reference). ABSENT context => the current
 *  fail-closed behaviour is UNCHANGED.
 *  W07 item 4: verify() accepts an optional cancellation token; on
 *  cancellation/timeout the ledger query is aborted and a LATE result is
 *  NEVER committed. */
export class ExecVerifier implements EffectVerifier {
  readonly verifierId: string;
  readonly capability = "exec";
  readonly deviceId: string;
  readonly provenanceFingerprint: string;
  /** Positive settlement level. not_applied evidence carries
   *  "terminal_non_execution" (see verify()). */
  readonly semanticLevel = EXEC_EXECUTED_LEVEL;
  /** W03 item 2: declared level set (enforced at evidence construction). */
  readonly semanticLevels: readonly string[] = EXEC_DECLARED_LEVELS;
  readonly guarantees =
    "Guarantees: per the device execution ledger — an 'executed' attestation " +
    "of THIS executionId => state 'applied' at semantic level 'executed', " +
    "which proves the OPERATION EXECUTED ONLY (NOT goal attainment, NOT all " +
    "side effects). A device-attested terminal non-execution state " +
    "('terminal_not_executed', completeness watermark covering the dispatch " +
    "window + late application definitively excluded) => state 'not_applied' " +
    "at semantic level 'terminal_non_execution'. Does NOT guarantee: goal " +
    "attainment; side effects beyond the executed operation; ledger " +
    "absence/incompleteness NEVER proves non-execution => null.";

  #ledgerStatus: ExecLedgerQuery;
  #watermark: ExecWatermarkQuery | undefined;
  #timeoutMs: number;

  constructor(opts: ExecVerifierOptions) {
    requireBinding(opts, "ExecVerifier");
    if (typeof opts.ledgerStatus !== "function") {
      throw new Error("ExecVerifier: ledgerStatus transport required");
    }
    if (opts.watermarkCoversDispatchWindow !== undefined &&
        typeof opts.watermarkCoversDispatchWindow !== "function") {
      throw new Error("ExecVerifier: watermarkCoversDispatchWindow must be a function");
    }
    this.verifierId = opts.verifierId;
    this.deviceId = opts.deviceId;
    this.provenanceFingerprint = opts.provenanceFingerprint;
    this.#ledgerStatus = opts.ledgerStatus;
    this.#watermark = opts.watermarkCoversDispatchWindow;
    this.#timeoutMs = normalizeTimeout(opts.timeoutMs);
  }

  async verify(
    input: VerifyInput,
    cancellationToken?: VerifierCancellationToken,
  ): Promise<VerificationEvidence | null> {
    try {
      if (!nonEmptyString(input.dispatchKey) || !nonEmptyString(input.missionId)) return null;
      const ref = input.verifyRef;
      if (!ref || ref.capability !== "exec") return null;
      // W03-R (REV-B-003-05): CAPABILITY-SPECIFIC FULL BINDING for exec —
      // ALL minimum persistent inputs of spec §1.1 (device, executionId,
      // ledgerRef) must be PRESENT and bound. A missing device/ledgerRef
      // is UNVERIFIABLE — no inference, fail closed.
      const executionId = ref.executionId;
      if (!nonEmptyString(executionId)) return null;
      if (!nonEmptyString(ref.device) || ref.device !== this.deviceId) {
        return null; // device missing or misbound — fail closed
      }
      if (!nonEmptyString(ref.ledgerRef)) {
        return null; // ledgerRef missing — the ledger correlation reference
        // is a MANDATORY persistent input (spec §1.1); without it the
        // attestation cannot be correlated => unverifiable.
      }

      // W03 item 1: bind the attested operation to the TRANSPORTED request.
      const ctx = input.dispatchContext;
      if (
        contextBindingConflict(ctx, {
          deviceId: this.deviceId,
          capabilityMatches: (cap) => cap === "exec",
        }) !== null
      ) {
        return null; // invalid / misbound extended context — fail closed
      }
      if (contextDispatchConflict(ctx, input) !== null) return null;
      // W03-R: the TRANSPORTED operation id, WHEN supplied by the context,
      // MUST CORRESPOND to the executionId the ledger is asked about —
      // otherwise the attestation would be mis-correlated to the actually
      // transported operation => null (fail closed; never attest on a
      // mis-correlated reference).
      if (operationIdConflict(ctx?.operationId, executionId)) return null;

      const token = cancellationToken ?? input.cancellationToken;
      const status = await hostCall(
        (signal) => this.#ledgerStatus(executionId, { signal }),
        this.#timeoutMs,
        token,
      );
      if (status === "executed") {
        const detail: Record<string, unknown> = { ledgerStatus: "executed" };
        const bound = boundContextDetail(ctx);
        if (bound !== undefined) detail.boundContext = bound; // W03 item 1
        return buildEvidence(input, ref, {
          capability: "exec",
          deviceId: this.deviceId,
          state: "applied",
          semanticLevel: EXEC_EXECUTED_LEVEL,
          evidenceSource: "device-execution-ledger",
          detail,
          verifierId: this.verifierId,
          provenanceFingerprint: this.provenanceFingerprint,
          declaredLevels: this.semanticLevels,
        });
      }
      if (status === "terminal_not_executed") {
        if (this.#watermark !== undefined) {
          const covers = await hostCall(
            (signal) => this.#watermark!({ executionId, intentTs: input.intentTs }, { signal }),
            this.#timeoutMs,
            token,
          );
          if (covers !== true) return null; // watermark not confirmed => unknown
        }
        return buildEvidence(input, ref, {
          capability: "exec",
          deviceId: this.deviceId,
          state: "not_applied",
          semanticLevel: EXEC_TERMINAL_NON_EXECUTION_LEVEL,
          evidenceSource: "device-execution-ledger-terminal-non-execution",
          detail: { ledgerStatus: "terminal_not_executed" },
          verifierId: this.verifierId,
          provenanceFingerprint: this.provenanceFingerprint,
          declaredLevels: this.semanticLevels,
        });
      }
      // "incomplete" / null (ledger incomplete, absent, timeout, host error):
      // NEVER not_applied by absence alone (spec §1.2 / §1.3).
      return null;
    } catch {
      return null; // fail closed — uncertainty preserved
    }
  }
}

// ---------------------------------------------------------------------------
// DeviceMutationVerifier (capability pattern "device:*") — spec §1.1 table
// ---------------------------------------------------------------------------

/** Host-injected device attestation: does the device attest THIS
 *  (deviceId, operationId)? "attested" = the device attests the operation;
 *  null = missing/unknown (=> null, uncertainty preserved).
 *  W07: abort-aware (see FsReadback). */
export type DeviceAttestation = (
  deviceId: string,
  operationId: string,
  opts?: TransportCallOptions,
) => Promise<"attested" | null>;

export interface DeviceMutationVerifierOptions {
  verifierId: string;
  deviceId: string;
  provenanceFingerprint: string;
  /** Capability pattern this verifier binds to (default "device:*"). */
  capabilityPattern?: string;
  attestation: DeviceAttestation;
  timeoutMs?: number;
}

export const DEVICE_ACK_LEVEL = "device_ack";
/** W03 item 2: the ONLY semantic levels this verifier may emit evidence at. */
export const DEVICE_ACK_DECLARED_LEVELS: readonly string[] = [DEVICE_ACK_LEVEL];

/** Verifies a device-mutation dispatch: the responsible device attests THIS
 *  operationId ("attested") => applied at "device_ack". Missing/null
 *  attestation => null (uncertainty preserved).
 *  W03 item 1: when VerifyInput.dispatchContext is present it is validated
 *  and BOUND — device + capability pattern must match the verifier binding
 *  and the context operationId must CORRESPOND to the persistent verifyRef
 *  operationId; any conflict => null (fail closed). The attested operationId
 *  is the transported operation (correspondence enforced where the context
 *  supplies it).
 *  W07 item 4: verify() accepts an optional cancellation token; on
 *  cancellation/timeout the attestation call is aborted and a LATE result
 *  is NEVER committed. */
export class DeviceMutationVerifier implements EffectVerifier {
  readonly verifierId: string;
  readonly capability: string;
  readonly deviceId: string;
  readonly provenanceFingerprint: string;
  readonly semanticLevel = DEVICE_ACK_LEVEL;
  /** W03 item 2: declared level set (enforced at evidence construction). */
  readonly semanticLevels: readonly string[] = DEVICE_ACK_DECLARED_LEVELS;
  readonly guarantees =
    "Guarantees: the responsible device attests THIS operationId " +
    "('attested') => state 'applied' at semantic level 'device_ack'. Does " +
    "NOT guarantee: device-internal application semantics beyond the " +
    "device's attestation contract. A missing/null attestation, a timeout or " +
    "a missing response => null (uncertainty preserved; NEVER not_applied).";

  #attestation: DeviceAttestation;
  #timeoutMs: number;

  constructor(opts: DeviceMutationVerifierOptions) {
    requireBinding(opts, "DeviceMutationVerifier");
    if (typeof opts.attestation !== "function") {
      throw new Error("DeviceMutationVerifier: attestation transport required");
    }
    const pattern = opts.capabilityPattern ?? "device:*";
    if (!nonEmptyString(pattern)) {
      throw new Error("DeviceMutationVerifier: capabilityPattern must be a non-empty string");
    }
    this.verifierId = opts.verifierId;
    this.capability = pattern;
    this.deviceId = opts.deviceId;
    this.provenanceFingerprint = opts.provenanceFingerprint;
    this.#attestation = opts.attestation;
    this.#timeoutMs = normalizeTimeout(opts.timeoutMs);
  }

  async verify(
    input: VerifyInput,
    cancellationToken?: VerifierCancellationToken,
  ): Promise<VerificationEvidence | null> {
    try {
      if (!nonEmptyString(input.dispatchKey) || !nonEmptyString(input.missionId)) return null;
      const ref = input.verifyRef;
      if (!ref || !nonEmptyString(ref.capability)) return null;
      if (!matchesCapabilityPattern(this.capability, ref.capability)) {
        return null; // capability misbinding — fail closed
      }
      if (ref.deviceId !== this.deviceId) {
        return null; // device misbinding — fail closed
      }
      const operationId = ref.operationId;
      if (!nonEmptyString(operationId)) return null;

      // W03 item 1 + W03-R (REV-B-003-05): CAPABILITY-SPECIFIC FULL
      // BINDING for device mutations — the minimum persistent inputs of
      // spec §1.1 (deviceId, capability, operationId) are ALREADY mandatory
      // above; the dispatchContext correspondence (toolName/argsHash/
      // dispatchKey) is additionally checked when present.
      const ctx = input.dispatchContext;
      if (
        contextBindingConflict(ctx, {
          deviceId: this.deviceId,
          capabilityMatches: (cap) => matchesCapabilityPattern(this.capability, cap),
        }) !== null
      ) {
        return null; // invalid / misbound extended context — fail closed
      }
      if (contextDispatchConflict(ctx, input) !== null) return null;
      if (operationIdConflict(ctx?.operationId, operationId)) return null;

      const token = cancellationToken ?? input.cancellationToken;
      const ack = await hostCall(
        (signal) => this.#attestation(this.deviceId, operationId, { signal }),
        this.#timeoutMs,
        token,
      );
      if (ack !== "attested") return null;

      const detail: Record<string, unknown> = { deviceAck: true };
      const bound = boundContextDetail(ctx);
      if (bound !== undefined) detail.boundContext = bound; // W03 item 1
      return buildEvidence(input, ref, {
        capability: ref.capability,
        deviceId: this.deviceId,
        state: "applied",
        semanticLevel: DEVICE_ACK_LEVEL,
        evidenceSource: "device-attestation",
        detail,
        verifierId: this.verifierId,
        provenanceFingerprint: this.provenanceFingerprint,
        declaredLevels: this.semanticLevels,
      });
    } catch {
      return null; // fail closed — uncertainty preserved
    }
  }
}

// ---------------------------------------------------------------------------
// Registry helper
// ---------------------------------------------------------------------------

/** Build a registry keyed by capability. LAST-WINS IS FORBIDDEN: a duplicate
 *  capability binding (i.e. duplicate capability+deviceId registration)
 *  throws AT CONSTRUCTION. One verifier per capability key: the same
 *  capability on a different device MUST use a distinct capability key
 *  (e.g. "device:<id>:<op>") or a separate registry. */
export function buildVerifierRegistry(
  verifiers: readonly EffectVerifier[],
): Map<string, EffectVerifier> {
  const registry = new Map<string, EffectVerifier>();
  for (const v of verifiers) {
    if (!v || typeof v.verify !== "function") {
      throw new Error("buildVerifierRegistry: invalid verifier entry (verify() missing)");
    }
    if (!nonEmptyString(v.verifierId) || !nonEmptyString(v.capability) ||
        !nonEmptyString(v.deviceId) || !nonEmptyString(v.provenanceFingerprint)) {
      throw new Error(
        "buildVerifierRegistry: verifier missing verifierId/capability/deviceId/provenanceFingerprint",
      );
    }
    // W03 item 2 (advisory, additive): when a verifier DECLARES a semantic
    // level set it must be a non-empty array of non-empty strings — a
    // malformed declaration => null at evidence time anyway; refuse here so
    // the misconfiguration surfaces at construction.
    if (v.semanticLevels !== undefined) {
      if (!Array.isArray(v.semanticLevels) || v.semanticLevels.length === 0 ||
          !v.semanticLevels.every((l) => nonEmptyString(l))) {
        throw new Error(
          `buildVerifierRegistry: verifier "${v.verifierId}" declares an invalid semanticLevels set`,
        );
      }
    }
    const existing = registry.get(v.capability);
    if (existing) {
      throw new Error(
        "buildVerifierRegistry: duplicate capability+deviceId binding: " +
        `capability="${v.capability}" deviceId="${v.deviceId}" ` +
        `(existing verifierId="${existing.verifierId}", new verifierId="${v.verifierId}")`,
      );
    }
    registry.set(v.capability, v);
  }
  return registry;
}

/** Resolve the verifier for a concrete capability: exact key first, then the
 *  longest "*" suffix pattern (e.g. "device:*"). No match => undefined
 *  (conservative: the dispatch stays unverifiable). */
export function resolveVerifier(
  registry: ReadonlyMap<string, EffectVerifier>,
  capability: string,
): EffectVerifier | undefined {
  if (!nonEmptyString(capability)) return undefined;
  const exact = registry.get(capability);
  if (exact) return exact;
  let best: EffectVerifier | undefined;
  let bestPrefixLen = -1;
  for (const [key, v] of registry) {
    if (!key.endsWith("*")) continue;
    const prefix = key.slice(0, -1);
    if (prefix.length > 0 && capability.startsWith(prefix) && prefix.length > bestPrefixLen) {
      best = v;
      bestPrefixLen = prefix.length;
    }
  }
  return best;
}