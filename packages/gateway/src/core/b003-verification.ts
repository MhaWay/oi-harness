// B-003 — capability-specific effect verifiers (Subagent B, B-003 Phase 2).
// Spec: docs/SPEC-B003.md rev.03 (REV-B-003-03 accepted) §1.1–§1.3, §2.2–§2.3.
// FROZEN contracts consumed (NEVER modified): packages/core/src/b003-contracts.ts
// (VerificationRef, VerificationEvidence, verifyRefDigest, canonicalize) and
// stableHash from "@o-harness/core".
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

import { canonicalize, stableHash, verifyRefDigest } from "@o-harness/core";
import type { VerificationEvidence, VerificationRef } from "@o-harness/core";

// ---------------------------------------------------------------------------
// Core shapes
// ---------------------------------------------------------------------------

export type EffectClass = "idempotent" | "non_idempotent" | "unknown";

/** Full dispatch context handed to a verifier by the reconciliation path
 *  (spec §2.2): {dispatchKey, missionId, toolName, argsHash, effectClass,
 *  intentTs, verifyRef}. */
export interface VerifyInput {
  dispatchKey: string;
  missionId: string;
  toolName: string;
  argsHash: string;
  effectClass: EffectClass;
  intentTs: number;
  verifyRef?: VerificationRef;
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
  /** What this verifier PROVES and what it does NOT (spec §1.2 capability
   *  contract — host-declared per verifier). */
  guarantees: string;
  verify(input: VerifyInput): Promise<VerificationEvidence | null>;
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

const DEFAULT_TIMEOUT_MS = 5000;

function nonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.length > 0;
}

/** Race a host transport call against a timeout. A timeout, a rejection or a
 *  missing response resolves null — uncertainty preserved, NEVER not_applied
 *  (spec §1.3). */
async function hostCall<T>(fn: () => Promise<T>, timeoutMs: number): Promise<T | null> {
  try {
    return await new Promise<T | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), timeoutMs);
      Promise.resolve().then(fn).then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        () => {
          clearTimeout(timer);
          resolve(null);
        },
      );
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
  },
): VerificationEvidence {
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
// FsWriteVerifier (capability "fs.write") — spec §1.2 rows 1–2
// ---------------------------------------------------------------------------

/** Host-injected read-back transport: current content of `target`, or null
 *  when the target cannot be read (missing/inaccessible => unknown). */
export type FsReadback = (target: string) => Promise<Uint8Array | null>;

/** Host-injected device-ledger attestation: does the ledger attest THAT
 *  operationRef executed? true = attested; false = definitively not executed
 *  (=> pre-existing-content case); null = ledger incomplete/unknown. */
export type FsLedgerAttestation = (operationRef: string) => Promise<boolean | null>;

export interface FsWriteVerifierOptions {
  verifierId: string;
  deviceId: string;
  provenanceFingerprint: string;
  read: FsReadback;
  attestOperation: FsLedgerAttestation;
  timeoutMs?: number;
}

export const FS_WRITE_SEMANTIC_LEVEL = "postcondition+correlation";

/** Verifies an fs.write dispatch. Settlement rule (spec §1.2):
 *  read-back digest === expectedDigest (postcondition) AND ledger attests
 *  operationRef (correlation) => applied at "postcondition+correlation".
 *  - Read-back match WITHOUT correlation => null (indicative only —
 *    pre-existing-content case; INT-30N-5).
 *  - Read-back mismatch => null (concurrent modification — NEVER not_applied
 *    by itself).
 *  - Missing verifyRef/target/expectedDigest/operationRef => null
 *    (unverifiable). Timeout/missing response => null. */
export class FsWriteVerifier implements EffectVerifier {
  readonly verifierId: string;
  readonly capability = "fs.write";
  readonly deviceId: string;
  readonly provenanceFingerprint: string;
  readonly semanticLevel = FS_WRITE_SEMANTIC_LEVEL;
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

  async verify(input: VerifyInput): Promise<VerificationEvidence | null> {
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
      if (ref.device !== undefined && ref.device !== this.deviceId) {
        return null; // device misbinding — fail closed
      }

      const bytes = await hostCall(() => this.#read(target), this.#timeoutMs);
      if (bytes === null || !(bytes instanceof Uint8Array)) return null;

      const readbackDigest = digestReadbackBytes(bytes);
      if (readbackDigest !== expectedDigest) {
        // Mismatch: a concurrent modification is possible — indicative only,
        // NEVER not_applied by itself (spec §1.2). Uncertainty preserved.
        return null;
      }

      // Postcondition satisfied. Applied ONLY WITH operation correlation.
      const attested = await hostCall(() => this.#attestOperation(operationRef), this.#timeoutMs);
      if (attested !== true) {
        // false => content pre-existed this operation (indicative only);
        // null => ledger incomplete/unknown. Both => null.
        return null;
      }

      return buildEvidence(input, ref, {
        capability: "fs.write",
        deviceId: this.deviceId,
        state: "applied",
        semanticLevel: FS_WRITE_SEMANTIC_LEVEL,
        evidenceSource: "fs-readback+ledger-attestation",
        detail: { readbackDigest, ledgerAttested: true },
        verifierId: this.verifierId,
        provenanceFingerprint: this.provenanceFingerprint,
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
 *  absence alone (spec §1.2 / §1.3, INT-30N-6 / INT-30N-16). */
export type ExecLedgerQuery = (executionId: string) => Promise<ExecLedgerStatus | null>;

/** Optional additional host attestation: the ledger completeness watermark
 *  covers the dispatch window of THIS dispatch. When provided,
 *  "terminal_not_executed" settles not_applied ONLY if it returns true. */
export type ExecWatermarkQuery = (ctx: {
  executionId: string;
  intentTs: number;
}) => Promise<boolean>;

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

/** Verifies an exec dispatch against the device execution ledger.
 *  - "executed" => applied at "executed" — the contract declares this level
 *    proves OPERATION EXECUTION, NOT goal attainment nor all side effects.
 *  - "terminal_not_executed" (terminal attestation; watermark covering the
 *    dispatch window + late-application exclusion per the host contract)
 *    => not_applied at "terminal_non_execution".
 *  - "incomplete" / null / absent / timeout => null (NEVER not_applied by
 *    absence alone). */
export class ExecVerifier implements EffectVerifier {
  readonly verifierId: string;
  readonly capability = "exec";
  readonly deviceId: string;
  readonly provenanceFingerprint: string;
  /** Positive settlement level. not_applied evidence carries
   *  "terminal_non_execution" (see verify()). */
  readonly semanticLevel = EXEC_EXECUTED_LEVEL;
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

  async verify(input: VerifyInput): Promise<VerificationEvidence | null> {
    try {
      if (!nonEmptyString(input.dispatchKey) || !nonEmptyString(input.missionId)) return null;
      const ref = input.verifyRef;
      if (!ref || ref.capability !== "exec") return null;
      const executionId = ref.executionId;
      if (!nonEmptyString(executionId)) return null;
      if (ref.device !== undefined && ref.device !== this.deviceId) {
        return null; // device misbinding — fail closed
      }

      const status = await hostCall(() => this.#ledgerStatus(executionId), this.#timeoutMs);
      if (status === "executed") {
        return buildEvidence(input, ref, {
          capability: "exec",
          deviceId: this.deviceId,
          state: "applied",
          semanticLevel: EXEC_EXECUTED_LEVEL,
          evidenceSource: "device-execution-ledger",
          detail: { ledgerStatus: "executed" },
          verifierId: this.verifierId,
          provenanceFingerprint: this.provenanceFingerprint,
        });
      }
      if (status === "terminal_not_executed") {
        if (this.#watermark !== undefined) {
          const covers = await hostCall(
            () => this.#watermark!({ executionId, intentTs: input.intentTs }),
            this.#timeoutMs,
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

export type DeviceAttestation = (
  deviceId: string,
  operationId: string,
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

/** Verifies a device-mutation dispatch: the responsible device attests THIS
 *  operationId ("attested") => applied at "device_ack". Missing/null
 *  attestation => null (uncertainty preserved). */
export class DeviceMutationVerifier implements EffectVerifier {
  readonly verifierId: string;
  readonly capability: string;
  readonly deviceId: string;
  readonly provenanceFingerprint: string;
  readonly semanticLevel = DEVICE_ACK_LEVEL;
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

  async verify(input: VerifyInput): Promise<VerificationEvidence | null> {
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

      const ack = await hostCall(
        () => this.#attestation(this.deviceId, operationId),
        this.#timeoutMs,
      );
      if (ack !== "attested") return null;

      return buildEvidence(input, ref, {
        capability: ref.capability,
        deviceId: this.deviceId,
        state: "applied",
        semanticLevel: DEVICE_ACK_LEVEL,
        evidenceSource: "device-attestation",
        detail: { deviceAck: true },
        verifierId: this.verifierId,
        provenanceFingerprint: this.provenanceFingerprint,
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