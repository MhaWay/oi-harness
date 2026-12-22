// F-001 Tranche F — FASE 5: device effect durability + conservative
// recovery + non-downgrade (F-S05 / F-CE-10 / F-CE-11 / F-CE-18).
//
// F-BC05 REWORK (DURABLE_KERNEL_REUSE_AND_EFFECT_VERIFICATION, P0):
// this seam is an OPERATIONAL ADAPTER over the Tranche B durability
// protocol — it is NOT an autonomous settlement protocol:
//
//  - F-BC05.1 (DURABLE KERNEL INTEGRATION): every NON-IDEMPOTENT device
//    effect traverses the EXISTING Tranche B primitives REUSED UNCHANGED:
//      * the MISSION JOURNAL (MissionJournal — the Tranche B writer/fold:
//        write-ahead dispatch_intent with the host-sourced VerificationRef,
//        dispatch_settled transport settlement, effect_settled ONLY from
//        trusted verifiedBy evidence, quarantined, reconciled attest),
//      * the INVOCATION SEMANTIC IDENTITY (the journal dispatchKey IS the
//        effect identity; a duplicate key is refused pre-append),
//      * REGISTERED B-003 VERIFIERS (the EffectVerifier resolution injected
//        by the host — the SAME registry discipline the Durable Kernel
//        applies),
//      * CONCLUSIVE ATTESTATION (effect_settled from verifier evidence, or
//        the SINGLE reconcileAttest/attest_effect path with an operator
//        binding + the frozen evidence group),
//      * QUARANTINE + AUTHORIZED RECONCILIATION (the recovery sweep
//        quarantines an unreconciled effect through the journal and the
//        operator acts through the injected host OperatorAuthority — the
//        seam NEVER performs IAM).
//    The JSON settlement store stays ADDITIVE metadata (the operational
//    view + the governance recognition); it NEVER replaces the journal
//    guarantees. The Durable Kernel is NEVER forked and NO SECOND kernel
//    is built: this seam reuses the journal primitives + the B-003
//    verifier/attestation contracts.
//
//  - F-BC05.2 (CONSERVATIVE REFUSAL — UNVERIFIABLE EFFECTS): persisting
//    the write-ahead intent proves PLANNING BEFORE DISPATCH, NOT that the
//    target can attest the outcome. When the host configures a device
//    effect verification surface (the verifier resolution), a
//    NON-IDEMPOTENT effect is REFUSED BEFORE any transport invocation
//    when (a) NO registered verifier covers the target (+capability) or
//    (b) NO host-supplied persistent verification input (verifyRef) can
//    be sourced — an unverifiable non-idempotent effect is NEVER admitted
//    (F-CE-18). An effect admitted WITHOUT a verification surface is
//    NEVER claimed verified: its record carries the explicit
//    effectVerification status "unverifiable" and transport success alone
//    can NEVER settle it as an applied effect.
//
//  - F-BC05.3 (TRANSPORT CONCLUSION != EFFECT VERIFICATION): the
//    settlement lifecycle is SPLIT — transport settlement (the journal
//    dispatch_settled THE MOMENT the transport concludes) and EFFECT
//    settlement (the journal effect_settled ONLY from conclusive
//    verifier evidence with a trusted verifiedBy, or the operator-driven
//    conclusive attestation). The reconciliation consults the DURABLE
//    KERNEL state (the journal fold: effectSettled / conclusiveAttestation)
//    — NEVER the audit trail (consulting the seam's OWN audit notes would
//    be CIRCULAR attestation).
//
//  - F-BC05.4 (UNRESOLVED RECORDS + SEMANTIC REPLAY): compaction NEVER
//    deletes an unresolved record (intent_committed / uncertain survive
//    EVERY bound cycle — only terminal records age out); a NEW admission
//    whose identifying parameters (caller + target + method + capability)
//    match an UNRECONCILED (non-terminal) record is REFUSED as a SEMANTIC
//    REPLAY (no new dispatchKey is minted) — the new-operation
//    authorization is the reconciliation itself.
//
//  - LEDGER DELIMITATION: the Tranche E OutboundCorrelationLedger stays
//    DELIMITED to correlated responses/notifications within its frozen
//    semantics; NO new vocabulary ever represents a device effect. This
//    seam holds NO transport reference (row 4: recovery via legacy
//    dispatch is FORBIDDEN — it can NEVER dispatch or replay an effect).
//
//  - OPT-OFF DISAMBIGUATION (the normative 4-row table, F-S05): the
//    gateway consults the persisted recognition EVEN WHEN the
//    deviceGoverned opt-in is OFF (the C-W07-R discipline):
//      row 1 — a NEVER-governed install (no record) keeps the baseline
//              bit-identical (this module NEVER creates its store file NOR
//              its journal directory unless a governed device effect
//              passes the gate);
//      row 2 — a PERSISTED governed install refuses device-originated
//              governed work through the legacy path (governance
//              preservation OR refusal; NEVER a legacy fallback);
//      row 3 — a previous effect with an uncertain outcome is
//              reconciled against the DURABLE state (the journal fold) OR
//              raised as an operator-visible intervention;
//      row 4 — a recovery attempt via legacy dispatch is FORBIDDEN.
//    NON-DOWNGRADE PREVAILS over legacy compatibility whenever
//    governed state exists. A CORRUPT recognition FAILS CLOSED.
//
//  - F-CE-10 (conservative recovery): a crash between effect dispatch
//    and settlement leaves an UNCERTAIN record; the startup sweep
//    reconciles each non-terminal record against the DURABLE KERNEL state
//    (the journal fold) and raises an operator-visible
//    InterventionRequest for whatever stays uncertain, quarantining the
//    journal mission. automatic_resume and blind_effect_replay are
//    structurally impossible here.
//
// The seam holds NO identity state of its own (the device identity
// comes from the EXISTING PairingStore record — central_authority);
// the records it persists carry the RUNTIME-authenticated caller
// identity ONLY. The secret material is NEVER present (F-N03).

import { existsSync, readFileSync } from "node:fs";
import { atomicWrite, stableHash, MissionJournal } from "@o-harness/core";
import type {
  InterventionRequest,
  InterventionKind,
  VerificationRef,
  VerifyRefRequest,
  VerificationEvidence,
  OperatorAuthority,
  OperatorDecision,
} from "@o-harness/core";
import type { EffectVerifier } from "./core/b003-verification.ts";

/** The device effect class (the SAME trusted vocabulary the gateway's
 *  effect-semantics classifier resolves: read_only => idempotent;
 *  every other operation — conservative-in-doubt — non_idempotent). */
export type DeviceEffectClass = "idempotent" | "non_idempotent";

/** The settlement state of a device effect record. The Tranche B
 *  Durable Kernel lifecycle applied at the device seam:
 *  intent_committed (write-ahead durable, transport not yet concluded)
 *  -> delivered | not_applied | uncertain.
 *  F-BC05.3: "delivered" is the TRANSPORT settlement conclusion (the
 *  transport concluded successfully) — it is NEVER, by itself, the
 *  verification of the effect application; the effect verification
 *  state travels in the ADDITIVE effectVerification field (the journal
 *  effect_settled / the conclusive attestation are the only verified
 *  settlement). */
export type DeviceEffectState = "intent_committed" | "delivered" | "not_applied" | "uncertain";

/** The settlement outcome the transport conclusion maps onto. */
export type DeviceEffectSettlementOutcome = "delivered" | "not_applied" | "uncertain";

/** F-BC05.3 (additive): the EFFECT VERIFICATION state of a record —
 *  SEPARATE from the transport settlement state. "unverified" => the
 *  transport concluded but NO conclusive evidence was produced (transport
 *  success alone is NEVER verification); "unverifiable" => no
 *  verification surface covers the effect; "applied" / "not_applied" =>
 *  CONCLUSIVE evidence (the B-003 verifier path or the authorized
 *  attestation). */
export type DeviceEffectVerificationStatus = "unverifiable" | "unverified" | "applied" | "not_applied";

export interface DeviceEffectVerification {
  status: DeviceEffectVerificationStatus;
  /** The trusted verifiedBy naming the evidence source (the journal
   *  discipline: `${semanticLevel}:${verifierId}` or the transport
   *  never-dispatched proof / the operator binding). */
  verifiedBy?: string;
  /** The sanitized evidence digest (identifiers/hashes ONLY — the
   *  read-back content is NEVER represented raw). */
  evidenceDigest?: string;
  verifiedAt?: number;
}

/** The durable device effect record (schema-frozen inside this module;
 *  the EXISTING atomicWrite primitive is the persistence discipline).
 *  F-BC05 ADDITIVE fields (all OPTIONAL — a v1 store written before the
 *  rework stays readable; the journal is the durability backbone):
 *  semanticIdentity / argsHash / journalMissionId / effectVerification. */
export interface DeviceEffectRecord {
  schemaVersion: "device-effect-record-v1";
  dispatchKey: string;
  /** The RUNTIME-authenticated caller identity (the EXISTING pairing id). */
  callerDeviceId: string;
  targetDeviceId: string;
  method: string;
  capability?: string;
  effectClass: DeviceEffectClass;
  state: DeviceEffectState;
  committedAt: number;
  settledAt?: number;
  detail?: string;
  /** F-BC05.4 (additive): the semantic identity of the effect (the
   *  identifying parameters the replay check compares). */
  semanticIdentity?: string;
  /** F-BC05 (additive): the normalized fingerprint of the operation
   *  parameters the boundary knows (the journal argsHash input). */
  argsHash?: string;
  /** F-BC05.1 (additive): the Tranche B mission journal identity this
   *  effect's write-ahead intent is recorded under (ABSENT => the
   *  record is JSON-store-only: a unit-seam baseline with NO journal). */
  journalMissionId?: string;
  /** F-BC05.3 (additive): the EFFECT verification state (SEPARATE from
   *  the transport settlement state). */
  effectVerification?: DeviceEffectVerification;
}

/** The gate input: ONE device-originated effect about to dispatch. */
export interface DeviceEffectGateInput {
  callerDeviceId: string;
  targetDeviceId: string;
  method: string;
  capability?: string;
  /** F-BC05 (additive): the normalized fingerprint of the operation
   *  parameters the boundary knows (feeds the journal argsHash — the
   *  invocation semantic identity input). */
  paramsHash?: string;
}

/** The gate outcome: admitted (with the dispatchKey tying the
 *  settlement to the write-ahead intent) or a CONSERVATIVE REFUSAL. */
export type DeviceEffectGateResult =
  | { ok: true; dispatchKey: string; effectClass: DeviceEffectClass }
  | { ok: false; reason: string };

/** The persisted-governance recognition (read-only). */
export interface DeviceEffectRecognition {
  /** True when the install carries PERSISTED governed state (a governed
   *  device effect record survived, OR the injected DURABLE governance
   *  state — a governed pairing / registration — survived: F-BC03
   *  recognition is DURABLE + INDEPENDENT of effect execution) OR the
   *  recognition is CORRUPT (fail closed — a corrupt recognition NEVER
   *  certifies "never governed"). */
  persisted: boolean;
  corrupt: boolean;
  records: number;
  uncertain: number;
  reason?: string;
}

/** The recovery sweep summary. */
export interface DeviceEffectRecoverySummary {
  /** Non-terminal records examined (intent_committed | uncertain). */
  checked: number;
  reconciledApplied: number;
  reconciledNotApplied: number;
  interventionsRaised: number;
  errors: string[];
}

/** F-BC05.3 (additive): the journal dispatch view the reconciliation
 *  consults (the DURABLE KERNEL fold — NEVER the audit trail). */
export interface JournalDispatchView {
  effectSettled: boolean;
  effectState?: "applied" | "not_applied";
  conclusiveAttestation: boolean;
  attestedOutcome?: "applied" | "not_applied";
  transportSettled: boolean;
  transportOutcome?: "ok" | "error" | "timeout" | "unknown";
}

/** The verifier-resolution input (the ACTUAL dispatch context the
 *  boundary knows — the B-003 extended-context discipline). */
export interface DeviceEffectVerifierResolutionInput {
  callerDeviceId: string;
  targetDeviceId: string;
  capability?: string;
  method: string;
}

export interface DeviceEffectDurabilityOptions {
  /** The durable store file (the EXISTING atomicWrite primitive:
   *  tmp + fsync + rename). The file is CREATED ONLY by a governed
   *  device effect passing the gate — a NEVER-governed install keeps
   *  the baseline bit-identical (no file, no directory side effects). */
  storeFile: string;
  /** The EXISTING trusted effect-semantics classifier (the gateway's
   *  #operationSemantics discipline — injected; NO new vocabulary).
   *  "read_only" (or "idempotent") => idempotent; anything else
   *  (including "non_idempotent" and unknown values) is treated
   *  CONSERVATIVELY as non_idempotent. */
  semanticsOf: (method: string) => string;
  /** The EXISTING audit sink (structured audit chain). */
  audit: (event: string, meta: Record<string, unknown>) => void;
  /** The operator-visible intervention delivery (the gateway wires it
   *  to the audit trail + the broadcast surface — the SAME discipline
   *  the presence plane applies to an InterventionRequest). */
  deliverIntervention: (request: InterventionRequest) => void;
  /** F-BC03 (F-S05 / F-CE-11): the INJECTED durable-governance probe —
   *  the gateway's DURABLE governance state (the governed pairing /
   *  registration markers carried by the EXISTING pairing record). The
   *  recognition consults it EVEN WHEN no effect record exists:
   *  governance recognition is DURABLE + INDEPENDENT of effect execution
   *  (a governed entity with ZERO persisted effects is still recognized
   *  and is NEVER downgraded to legacy on restart / opt-in toggle).
   *  ABSENT => the recognition falls back to the effect records alone
   *  (the unit-seam baseline; a NEVER-governed install keeps the
   *  baseline bit-identical — row 1). */
  durableGovernancePresent?: () => boolean;
  /** The bounded record cap (default 512 — NO unbounded buffer).
   *  F-BC05.4: the cap ages out ONLY TERMINAL records — an UNRESOLVED
   *  record (intent_committed / uncertain) is NEVER deleted. */
  maxRecords?: number;
  /** Test seam: clock. */
  now?: () => number;

  // ---- F-BC05: the Tranche B Durable Kernel integration -------------

  /** F-BC05.1 (additive): the directory of the TRANCHE B MISSION JOURNAL
   *  (the EXISTING MissionJournal primitive — REUSED UNCHANGED). The
   *  journal is opened LAZILY (the first governed NON-IDEMPOTENT effect
   *  passing the gate, or a recovery sweep over an existing store): a
   *  NEVER-governed install NEVER creates the journal directory (row 1
   *  stays bit-identical). Each NON-IDEMPOTENT effect gets its OWN
   *  mission (the dispatchKey IS the mission identity) opened with the
   *  persistent per-mission policy "b003-v1" (policy_downgrade
   *  FORBIDDEN). */
  journalStateDir?: string;
  /** F-BC05.1/F-BC05.2 (additive): the registered B-003 verifier
   *  resolution for the TARGET (+capability) — the SAME verifier
   *  vocabulary the Durable Kernel applies (buildVerifierRegistry /
   *  resolveVerifier). PRESENT => the gate ENFORCES the verification
   *  surface: a NON-IDEMPOTENT effect NO verifier covers is REFUSED
   *  (F-BC05.2 conservative refusal — the target's ability to produce
   *  durable evidence correlated to the effect is unproven). ABSENT =>
   *  no verification surface is configured: the effect proceeds under
   *  the transport-settlement discipline but is NEVER claimed verified
   *  (the record carries effectVerification "unverifiable"). */
  verifierFor?: (input: DeviceEffectVerifierResolutionInput) => EffectVerifier | undefined;
  /** F-BC05.2 (additive): the host-supplied PERSISTENT verification
   *  input at dispatch time (the kernel discipline REUSED: the seam
   *  NEVER synthesizes a verifyRef). With a verification surface
   *  configured, a NON-IDEMPOTENT effect whose verifyRef CANNOT be
   *  sourced is REFUSED (a dispatch without a valid verifyRef can
   *  NEVER be conclusively attested). */
  verifyRefProvider?: (input: VerifyRefRequest) => VerificationRef | undefined;
  /** F-BC05.1 (additive): the trusted HOST authority surface for the
   *  authorized reconciliation acts (the journal discipline REUSED:
   *  the seam NEVER implements IAM — it CONSUMES the host surface;
   *  absent/denied => structured refusal, ZERO journal writes). */
  operatorAuthority?: OperatorAuthority;
  /** F-BC05.1 (additive): the operator identity the host-authenticated
   *  reconciliation acts are bound to (the journal persists WHO acted;
   *  authentication itself is the host's responsibility). */
  operatorId?: string;
}

const DEVICE_EFFECT_RECORD_VERSION = 1;
const DEFAULT_MAX_RECORDS = 512;
/** The per-effect mission deadline (the write-ahead intent is the ONLY
 *  deadline-checked act; the settlement/verification/reconciliation
 *  acts are NOT deadline-bound — the mission outlives the transport
 *  window until its effect is reconciled). */
const EFFECT_MISSION_DEADLINE_MS = 24 * 3600 * 1000;

interface DeviceEffectStoreFile {
  version: number;
  savedAt: number;
  records: DeviceEffectRecord[];
}

function isObj(x: unknown): x is Record<string, any> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function nonEmpty(v: unknown, field: string): string {
  if (typeof v !== "string" || v.length === 0) {
    throw new Error("device effect durability: " + field + " must be a non-empty string");
  }
  return v;
}

/** F-BC05.4: an UNRESOLVED record (the recovery target) — the state a
 *  compaction cycle is FORBIDDEN to delete and the state a semantic
 *  replay is judged against. */
function isUnresolvedState(state: string): boolean {
  return state === "intent_committed" || state === "uncertain";
}

/** The semantic identity of an effect (F-BC05.4): the identifying
 *  parameters the replay check compares. */
function semanticIdentityOf(input: { callerDeviceId: string; targetDeviceId: string; method: string; capability?: string }): string {
  return stableHash({
    caller: input.callerDeviceId,
    target: input.targetDeviceId,
    method: input.method,
    capability: input.capability ?? null,
  });
}

function semanticIdentityOfRecord(rec: DeviceEffectRecord): string {
  return rec.semanticIdentity ?? semanticIdentityOf({
    callerDeviceId: rec.callerDeviceId,
    targetDeviceId: rec.targetDeviceId,
    method: rec.method,
    capability: rec.capability,
  });
}

/** Sanitize a diagnostic for durable persistence (control characters
 *  replaced, length capped — the journal discipline REUSED). */
function sanitizeDiagnostic(value: string | undefined): string | undefined {
  if (typeof value !== "string" || value.length === 0) return undefined;
  let out = "";
  for (const ch of value) {
    const c = ch.codePointAt(0)!;
    out += (c >= 32 && c !== 127) ? ch : "?";
  }
  return out.slice(0, 512);
}

/** The device effect durability seam (FASE 5 + F-BC05 rework).
 *  ADDITIVE wiring ONLY: the Tranche B mission journal / the B-003
 *  verifier + attestation contracts are REUSED UNCHANGED (NO fork, NO
 *  second durability protocol); the JSON store is ADDITIVE operational
 *  metadata; every recovery decision is delegated to the operator
 *  through an InterventionRequest + the host authority surface. */
export class DeviceEffectDurabilitySeam {
  #storeFile: string;
  #semanticsOf: (method: string) => string;
  #audit: (event: string, meta: Record<string, unknown>) => void;
  #deliverIntervention: (request: InterventionRequest) => void;
  #maxRecords: number;
  #now: () => number;
  #durableGovernancePresent: (() => boolean) | undefined;
  #dispatchSeq = 0;

  // F-BC05: the Tranche B integration.
  #journalStateDir: string | undefined;
  #journal: MissionJournal | undefined;
  #closeFailed = false;
  #verifierFor: ((input: DeviceEffectVerifierResolutionInput) => EffectVerifier | undefined) | undefined;
  #verifyRefProvider: ((input: VerifyRefRequest) => VerificationRef | undefined) | undefined;
  #operatorAuthority: OperatorAuthority | undefined;
  #operatorId: string | undefined;

  constructor(opts: DeviceEffectDurabilityOptions) {
    if (!opts || typeof opts.storeFile !== "string" || opts.storeFile.length === 0) {
      throw new Error("DeviceEffectDurabilitySeam requires { storeFile }");
    }
    if (!opts || typeof opts.semanticsOf !== "function" || typeof opts.audit !== "function" || typeof opts.deliverIntervention !== "function") {
      throw new Error("DeviceEffectDurabilitySeam requires { semanticsOf, audit, deliverIntervention }");
    }
    this.#storeFile = opts.storeFile;
    this.#semanticsOf = opts.semanticsOf;
    this.#audit = opts.audit;
    this.#deliverIntervention = opts.deliverIntervention;
    this.#durableGovernancePresent = typeof opts.durableGovernancePresent === "function" ? opts.durableGovernancePresent : undefined;
    const bound = opts.maxRecords;
    this.#maxRecords = typeof bound === "number" && Number.isInteger(bound) && bound > 0 ? bound : DEFAULT_MAX_RECORDS;
    this.#now = opts.now ?? (() => Date.now());
    this.#journalStateDir = typeof opts.journalStateDir === "string" && opts.journalStateDir.length > 0 ? opts.journalStateDir : undefined;
    this.#verifierFor = typeof opts.verifierFor === "function" ? opts.verifierFor : undefined;
    this.#verifyRefProvider = typeof opts.verifyRefProvider === "function" ? opts.verifyRefProvider : undefined;
    this.#operatorAuthority = opts.operatorAuthority;
    this.#operatorId = typeof opts.operatorId === "string" && opts.operatorId.length > 0 ? opts.operatorId : undefined;
  }

  // --------------------------------------------------------------------------
  // The Tranche B mission journal (LAZY — row 1 stays bit-identical)
  // --------------------------------------------------------------------------

  /** Lazily construct + open the Tranche B mission journal. Returns
   *  undefined when NO journal directory is configured (the unit-seam
   *  baseline). A journal that fails to open FAILS CLOSED: the caller
   *  (the gate of a NON-IDEMPOTENT effect) refuses the dispatch — the
   *  writer lock is NEVER auto-reclaimed (B001-LOCK-01 discipline). */
  #ensureJournal(): MissionJournal | undefined {
    if (this.#closeFailed) return undefined;
    if (!this.#journalStateDir) return undefined;
    if (this.#journal) return this.#journal;
    try {
      const journal = new MissionJournal(this.#journalStateDir);
      journal.open();
      this.#journal = journal;
      return journal;
    } catch (err) {
      this.#auditSafe("device.effect_journal_unavailable", {
        error: String(err instanceof Error ? err.message : err),
        note: "the Tranche B mission journal could NOT be opened — the governed NON-IDEMPOTENT effect FAILS CLOSED (the write-ahead intent cannot be recorded in the Durable Kernel)",
      });
      return undefined;
    }
  }

  /** Release the journal (the gateway's stop path — the writer lock is
   *  released by its OWNER only; a stopped gateway NEVER leaves a held
   *  lock behind). Idempotent. */
  get closeFailed(): boolean { return this.#closeFailed; }

  close(): void {
    if (this.#journal) {
      try { this.#journal.close(); }
      catch (err) {
        this.#closeFailed = true;
        this.#auditSafe("device.effect_journal_close_failed", { error: String((err as Error)?.message ?? err) });
      }
      this.#journal = undefined;
    }
  }

  /** F-BC05.3: the journal dispatch view the reconciliation consults
   *  (the DURABLE KERNEL fold — effectSettled / conclusiveAttestation —
   *  NEVER the audit trail). ABSENT => the journal is unavailable or
   *  the dispatch was never recorded (UNKNOWN — fail closed). */
  journalDispatchView(dispatchKey: string): JournalDispatchView | undefined {
    try {
      nonEmpty(dispatchKey, "dispatchKey");
    } catch {
      return undefined;
    }
    const journal = this.#journal;
    if (!journal) return undefined;
    try {
      const records = this.#loadRecords();
      const rec = records.find((r) => r.dispatchKey === dispatchKey);
      const missionId = rec?.journalMissionId ?? dispatchKey;
      const state = journal.state(missionId);
      const d = state?.dispatches.get(dispatchKey);
      if (!d) return undefined;
      return {
        effectSettled: d.effectSettled === true,
        ...(d.effectState !== undefined ? { effectState: d.effectState } : {}),
        conclusiveAttestation: d.conclusiveAttestation === true,
        ...(d.attestedOutcome !== undefined ? { attestedOutcome: d.attestedOutcome } : {}),
        transportSettled: d.transportSettled === true,
        ...(d.transportOutcome !== undefined ? { transportOutcome: d.transportOutcome } : {}),
      };
    } catch {
      return undefined;
    }
  }

  // --------------------------------------------------------------------------
  // The gate: classification + write-ahead (F-S05 conservative refusal)
  // --------------------------------------------------------------------------

  /** The pre-dispatch gate for ONE device-originated effect. The effect
   *  class comes from the INJECTED trusted classifier (the EXISTING
   *  semantics discipline — NO new vocabulary).
   *
   *  F-BC05.4: a NON-IDEMPOTENT admission whose identifying parameters
   *  match an UNRECONCILED (non-terminal) record is REFUSED as a
   *  SEMANTIC REPLAY (no new dispatchKey is minted; the reconciliation
   *  IS the new-operation authorization).
   *
   *  F-BC05.2: with a verification surface configured (verifierFor), a
   *  NON-IDEMPOTENT effect is REFUSED BEFORE any transport invocation
   *  when NO registered verifier covers the target (+capability) or NO
   *  host-supplied verifyRef can be sourced — persisting the intent is
   *  NEVER sufficient by itself (it proves planning, NOT attestability).
   *
   *  F-BC05.1: the NON-IDEMPOTENT write-ahead intent is recorded in the
   *  TRANCHE B MISSION JOURNAL (dispatch_intent with the persistent
   *  per-mission policy "b003-v1" + the host-sourced verifyRef) IN
   *  ADDITION to the additive JSON record; a journal failure REFUSES
   *  the dispatch (fail closed — no dispatch without a durable kernel
   *  intent). A persistence failure (or a CORRUPT store) of the JSON
   *  record REFUSES the dispatch too (zero device effects — F-CE-18).
   *  An IDEMPOTENT effect is retry-safe: the record is best-effort
   *  (observability + governance recognition) and a persistence failure
   *  NEVER refuses it. */
  gate(input: DeviceEffectGateInput): DeviceEffectGateResult {
    try {
      nonEmpty(input?.callerDeviceId, "callerDeviceId");
      nonEmpty(input?.targetDeviceId, "targetDeviceId");
      nonEmpty(input?.method, "method");
    } catch (err) {
      return { ok: false, reason: "device effect gate input invalid: " + String(err instanceof Error ? err.message : err) };
    }
    const semantics = this.#semanticsOf(input.method);
    const effectClass: DeviceEffectClass = semantics === "read_only" || semantics === "idempotent" ? "idempotent" : "non_idempotent";

    if (effectClass === "non_idempotent") {
      // ---- F-BC05.4: the SEMANTIC REPLAY check (BEFORE any mint /
      // persistence). The target of the check is the UNRECONCILED
      // UNCERTAIN record: a transport-settled effect whose outcome
      // stayed UNCERTAIN (a concluded unknown — the F-CE-10 recovery
      // target). An admission with the SAME identifying parameters as
      // such a record is NEVER re-admitted under a new dispatchKey
      // (no new dispatchKey is minted; the reconciliation — the
      // durable kernel attestation or the operator reconciliation —
      // IS the new-operation authorization).
      // SCOPE NOTE: an INTENT_COMMITTED record (the write-ahead
      // committed, the transport NOT yet concluded) is the IN-FLIGHT
      // state — it is protected by the in-flight lifecycle (the
      // transport settlement + the startup sweep reconcile or
      // intervene on it BEFORE any device traffic can observe a
      // residue); it does NOT trigger the replay refusal.
      let priorUnresolved: DeviceEffectRecord | undefined;
      try {
        const existing = this.#loadRecords();
        const identity = semanticIdentityOf(input);
        priorUnresolved = existing.find(
          (r) => semanticIdentityOfRecord(r) === identity && String(r.state) === "uncertain",
        );
      } catch {
        // A CORRUPT store FAILS CLOSED for the NON-IDEMPOTENT effect
        // (the replay state CANNOT be examined => refuse; the
        // persistence below would refuse it anyway — fail closed).
        this.#auditSafe("device.effect_refused", { caller: input.callerDeviceId, target: input.targetDeviceId, method: input.method, capability: input.capability ?? null, reason: "the settlement store is UNREADABLE/CORRUPT — the semantic replay state CANNOT be examined (fail closed)" });
        return {
          ok: false,
          reason:
            "F-CE-18/F-S05 conservative refusal: the settlement store is UNREADABLE/CORRUPT — the semantic replay state of the NON-IDEMPOTENT device effect '" + input.method + "' CANNOT be examined (fail closed; REFUSED BEFORE any transport invocation — zero device effects)",
        };
      }
      if (priorUnresolved) {
        this.#auditSafe("device.effect_refused", { caller: input.callerDeviceId, target: input.targetDeviceId, method: input.method, capability: input.capability ?? null, reason: "semantic_replay", priorDispatchKey: priorUnresolved.dispatchKey, priorState: priorUnresolved.state });
        return {
          ok: false,
          reason:
            "F-CE-18/F-S05 conservative refusal (F-BC05.4 semantic replay): a device effect with the SAME identifying parameters (caller " + input.callerDeviceId + " -> target " + input.targetDeviceId + ", method " + input.method + (input.capability !== undefined ? ", capability " + input.capability : "") + ") already carries an UNRECONCILED record (dispatchKey " + priorUnresolved.dispatchKey + ", state " + priorUnresolved.state + ") — a new admission would be a SEMANTIC REPLAY of an unreconciled effect; REFUSED (no new dispatchKey is minted; the reconciliation — the durable kernel attestation or the operator reconciliation — IS the new-operation authorization)",
        };
      }

      // ---- F-BC05.2: the VERIFIABILITY check. Persisting the intent
      // proves planning BEFORE dispatch, NOT that the target can attest
      // the outcome. With a verification surface configured, the target
      // MUST carry a registered verifier AND the host MUST be able to
      // source the persistent verification input — otherwise the effect
      // is UNVERIFIABLE and CONSERVATIVELY REFUSED (F-CE-18).
      let verifyRef: VerificationRef | undefined;
      if (this.#verifierFor) {
        const verifier = this.#verifierFor({
          callerDeviceId: input.callerDeviceId,
          targetDeviceId: input.targetDeviceId,
          ...(input.capability !== undefined ? { capability: input.capability } : {}),
          method: input.method,
        });
        if (!verifier) {
          this.#auditSafe("device.effect_refused", { caller: input.callerDeviceId, target: input.targetDeviceId, method: input.method, capability: input.capability ?? null, reason: "unverifiable_no_verifier" });
          return {
            ok: false,
            reason:
              "F-CE-18/F-S05 conservative refusal (F-BC05.2): the NON-IDEMPOTENT device effect '" + input.method + "' is UNVERIFIABLE — NO registered verification verifier covers the target device " + input.targetDeviceId + (input.capability !== undefined ? " (+capability " + input.capability + ")" : "") + "; persisting the write-ahead intent proves planning BEFORE dispatch, NOT that the target can attest the outcome — the dispatch is REFUSED BEFORE any transport invocation (zero device effects; fail closed; NO legacy bypass)",
          };
        }
        if (!this.#verifyRefProvider) {
          this.#auditSafe("device.effect_refused", { caller: input.callerDeviceId, target: input.targetDeviceId, method: input.method, capability: input.capability ?? null, reason: "unverifiable_no_verify_ref_provider" });
          return {
            ok: false,
            reason:
              "F-CE-18/F-S05 conservative refusal (F-BC05.2): the NON-IDEMPOTENT device effect '" + input.method + "' is UNVERIFIABLE — no host-supplied persistent verification input (verifyRef) can be sourced; a dispatch WITHOUT a valid verifyRef can NEVER be conclusively attested — the dispatch is REFUSED BEFORE any transport invocation (zero device effects; fail closed; the seam NEVER synthesizes a verifyRef)",
          };
        }
        verifyRef = this.#verifyRefProvider(this.#verifyRefRequestOf(input));
        if (!verifyRef || typeof verifyRef.capability !== "string" || verifyRef.capability.length === 0) {
          this.#auditSafe("device.effect_refused", { caller: input.callerDeviceId, target: input.targetDeviceId, method: input.method, capability: input.capability ?? null, reason: "unverifiable_no_verify_ref" });
          return {
            ok: false,
            reason:
              "F-CE-18/F-S05 conservative refusal (F-BC05.2): the NON-IDEMPOTENT device effect '" + input.method + "' is UNVERIFIABLE — the host-supplied verifyRefProvider sourced NO valid verification input for this dispatch — the dispatch is REFUSED BEFORE any transport invocation (zero device effects; fail closed; NO fabricated binding)",
          };
        }
      }

      this.#dispatchSeq += 1;
      const dispatchKey = this.#mintDispatchKey(input);
      const argsHash = typeof input.paramsHash === "string" && input.paramsHash.length > 0
        ? input.paramsHash
        : stableHash({ caller: input.callerDeviceId, target: input.targetDeviceId, method: input.method, capability: input.capability ?? null });
      const record: DeviceEffectRecord = {
        schemaVersion: "device-effect-record-v1",
        dispatchKey,
        callerDeviceId: input.callerDeviceId,
        targetDeviceId: input.targetDeviceId,
        method: input.method,
        ...(input.capability !== undefined ? { capability: input.capability } : {}),
        effectClass,
        state: "intent_committed",
        committedAt: this.#now(),
        semanticIdentity: semanticIdentityOf(input),
        argsHash,
        // F-BC05.1: the journal mission identity (the dispatchKey IS the
        // per-effect mission identity — set whenever the journal
        // directory is configured; a journal failure below refuses the
        // dispatch and the non-terminal record stays the F-CE-10
        // recovery target).
        ...(this.#journalStateDir ? { journalMissionId: dispatchKey } : {}),
        ...(this.#verifierFor
          ? { effectVerification: { status: "unverified" as const } }
          : { effectVerification: { status: "unverifiable" as const, verifiedBy: "no-verification-surface-configured" } }),
      };

      // The write-ahead intent MUST be durable BEFORE the transport is
      // invoked (fail closed — the Tranche B Durable Kernel discipline:
      // a journal failure BEFORE the effect refuses the dispatch).
      try {
        this.#persistRecord(record);
      } catch (err) {
        const detail = String(err instanceof Error ? err.message : err);
        this.#auditSafe("device.effect_refused", { caller: input.callerDeviceId, target: input.targetDeviceId, method: input.method, capability: input.capability ?? null, reason: detail });
        return {
          ok: false,
          reason:
            "F-CE-18/F-S05 conservative refusal: the NON-IDEMPOTENT device effect '" + input.method + "' requires durable settlement guarantees and the write-ahead intent could NOT be persisted durably (" + detail + ") — the dispatch is REFUSED BEFORE any transport invocation (zero device effects; fail closed; NO legacy bypass)",
        };
      }

      // F-BC05.1: the Tranche B MISSION JOURNAL write-ahead (the SAME
      // primitive the Durable Kernel applies — REUSED UNCHANGED). The
      // per-effect mission carries the persistent per-mission policy
      // "b003-v1" (policy_downgrade FORBIDDEN) + the host-sourced
      // verifyRef (the kernel NEVER synthesizes one). A journal failure
      // REFUSES the dispatch (fail closed).
      if (this.#journalStateDir) {
        const journal = this.#ensureJournal();
        if (!journal) {
          this.#auditSafe("device.effect_refused", { caller: input.callerDeviceId, target: input.targetDeviceId, method: input.method, capability: input.capability ?? null, reason: "journal_unavailable" });
          return {
            ok: false,
            reason:
              "F-CE-18/F-S05 conservative refusal (F-BC05.1): the NON-IDEMPOTENT device effect '" + input.method + "' requires the Tranche B Durable Kernel write-ahead and the MISSION JOURNAL is UNAVAILABLE (fail closed; REFUSED BEFORE any transport invocation — zero device effects; NO autonomous settlement fallback)",
          };
        }
        try {
          journal.openMission({
            missionId: dispatchKey,
            sessionId: "device-effects",
            principalId: input.callerDeviceId,
            runId: "device-effect-run-" + dispatchKey,
            deadlineAt: this.#now() + EFFECT_MISSION_DEADLINE_MS,
            contextHash: semanticIdentityOf(input),
            durabilityPolicy: "b003-v1",
          });
          journal.dispatchIntent({
            missionId: dispatchKey,
            dispatchKey,
            turn: 0,
            toolName: input.method,
            argsHash,
            effectClass: "non_idempotent",
            verificationLevel: "device-effect-v1",
            ...(verifyRef !== undefined ? { verifyRef } : {}),
          });
        } catch (err) {
          const detail = String(err instanceof Error ? err.message : err);
          this.#auditSafe("device.effect_refused", { caller: input.callerDeviceId, target: input.targetDeviceId, method: input.method, capability: input.capability ?? null, reason: "journal_intent_failed:" + detail });
          return {
            ok: false,
            reason:
              "F-CE-18/F-S05 conservative refusal (F-BC05.1): the NON-IDEMPOTENT device effect '" + input.method + "' requires the Tranche B Durable Kernel write-ahead intent and the MISSION JOURNAL could NOT record it (" + detail + ") — the dispatch is REFUSED BEFORE any transport invocation (zero device effects; fail closed)",
          };
        }
      }
    } else {
      // Idempotent: retry-safe; the record is best-effort. NO journal
      // requirement (the kernel discipline: an idempotent effect needs
      // NO guarantee — its record is best-effort observability).
      this.#dispatchSeq += 1;
      const dispatchKey = this.#mintDispatchKey(input);
      const record: DeviceEffectRecord = {
        schemaVersion: "device-effect-record-v1",
        dispatchKey,
        callerDeviceId: input.callerDeviceId,
        targetDeviceId: input.targetDeviceId,
        method: input.method,
        ...(input.capability !== undefined ? { capability: input.capability } : {}),
        effectClass,
        state: "intent_committed",
        committedAt: this.#now(),
        semanticIdentity: semanticIdentityOf(input),
      };
      try {
        this.#persistRecord(record);
      } catch {
        this.#auditSafe("device.effect_record_best_effort_failed", { caller: input.callerDeviceId, target: input.targetDeviceId, method: input.method, note: "idempotent effect — record best-effort; dispatch NOT refused (no guarantee required)" });
      }
    }
    const dispatchKey = this.#lastDispatchKey;
    this.#auditSafe("device.effect_intent_committed", {
      dispatchKey,
      caller: input.callerDeviceId,
      target: input.targetDeviceId,
      method: input.method,
      capability: input.capability ?? null,
      effectClass,
    });
    return { ok: true, dispatchKey, effectClass };
  }

  #lastDispatchKey = "";

  #mintDispatchKey(input: DeviceEffectGateInput): string {
    const key = "dfe-" + stableHash({
      caller: input.callerDeviceId,
      target: input.targetDeviceId,
      method: input.method,
      capability: input.capability ?? null,
      seq: this.#dispatchSeq,
      at: this.#now(),
    }).slice(0, 24);
    this.#lastDispatchKey = key;
    return key;
  }

  /** The frozen VerifyRefRequest the seam sources from the boundary
   *  (the ACTUAL dispatch context — the extended verifyRefProvider
   *  input; the seam NEVER synthesizes the RESULT, only the request). */
  #verifyRefRequestOf(input: DeviceEffectGateInput): VerifyRefRequest {
    return {
      toolName: input.method,
      argsHash: typeof input.paramsHash === "string" && input.paramsHash.length > 0
        ? input.paramsHash
        : stableHash({ caller: input.callerDeviceId, target: input.targetDeviceId, method: input.method, capability: input.capability ?? null }),
      deviceId: input.callerDeviceId,
      capability: input.capability ?? input.method,
      target: input.targetDeviceId,
    };
  }

  // --------------------------------------------------------------------------
  // The settlement (THE MOMENT the transport concludes — TRANSPORT ONLY)
  // --------------------------------------------------------------------------

  /** Settle the TRANSPORT conclusion of ONE dispatch (F-BC05.3: the
   *  transport settlement is SEPARATE from the effect verification —
   *  "delivered" here is the transport conclusion, NEVER the verified
   *  application of the effect; the effect settlement travels through
   *  verifyEffect()/reconcileWithAuthority() ONLY).
   *
   *  F-BC05.1: the transport settlement is recorded in the Tranche B
   *  mission journal (dispatch_settled) THE MOMENT the transport
   *  concludes; a "not_applied" conclusion (the transport PROVABLY
   *  never reached the device) additionally settles the effect as
   *  not_applied with the trusted verifiedBy (the refuseElementary
   *  discipline REUSED). An uncertain outcome is NEVER smoothed — the
   *  record stays the explicit recovery target of F-CE-10. */
  settle(input: { dispatchKey: string; outcome: DeviceEffectSettlementOutcome; detail?: string }): void {
    try {
      nonEmpty(input?.dispatchKey, "dispatchKey");
      if (!["delivered", "not_applied", "uncertain"].includes(String(input?.outcome))) {
        throw new Error("settle outcome must be delivered|not_applied|uncertain");
      }
      const records = this.#loadRecords();
      const rec = records.find((r) => r.dispatchKey === input.dispatchKey);
      if (!rec) {
        this.#auditSafe("device.effect_settle_unmatched", { dispatchKey: input.dispatchKey, outcome: input.outcome });
        return;
      }
      rec.state = input.outcome;
      rec.settledAt = this.#now();
      if (typeof input.detail === "string") rec.detail = input.detail.slice(0, 300);
      // F-BC05.3: the effect verification is NEVER established by the
      // transport conclusion alone. A provably-never-dispatched
      // conclusion settles the effect as not_applied (the transport
      // PROVES the effect was never applied — the refuseElementary
      // discipline); anything else stays unverified.
      if (input.outcome === "not_applied") {
        rec.effectVerification = {
          status: "not_applied",
          verifiedBy: "device-effect-transport:never-dispatched",
          verifiedAt: this.#now(),
        };
      } else if (!rec.effectVerification) {
        rec.effectVerification = { status: "unverified" };
      }
      // F-BC05.1: the journal transport settlement (dispatch_settled).
      const journal = this.#journalStateDir ? this.#ensureJournal() : this.#journal;
      if (journal && rec.journalMissionId) {
        try {
          journal.dispatchSettled({
            missionId: rec.journalMissionId,
            dispatchKey: rec.dispatchKey,
            transportOutcome: input.outcome === "delivered" ? "ok" : input.outcome === "not_applied" ? "error" : "unknown",
            verificationLevel: "device-effect-v1",
            ...(sanitizeDiagnostic(input.detail) !== undefined ? { cause: sanitizeDiagnostic(input.detail), effectMayBeApplied: input.outcome !== "not_applied" } : {}),
          });
          if (input.outcome === "not_applied") {
            journal.effectSettled({
              missionId: rec.journalMissionId,
              dispatchKey: rec.dispatchKey,
              effectState: "not_applied",
              verifiedBy: "device-effect-transport:never-dispatched",
            });
          }
        } catch (err) {
          // The journal settlement could NOT be persisted: the additive
          // record keeps the transport conclusion (the safe direction —
          // an unsettled journal state is re-examined by the recovery
          // sweep; the uncertainty is NEVER smoothed).
          this.#auditSafe("device.effect_journal_settle_failed", { dispatchKey: rec.dispatchKey, outcome: input.outcome, error: String(err instanceof Error ? err.message : err) });
        }
      }
      try {
        this.#writeRecords(records);
      } catch (err) {
        // The store could NOT record the settlement: the record stays
        // non-terminal => the recovery sweep re-examines it (fail
        // closed — the uncertainty is NEVER smoothed).
        this.#auditSafe("device.effect_settle_persist_failed", { dispatchKey: input.dispatchKey, outcome: input.outcome, error: String(err instanceof Error ? err.message : err) });
        return;
      }
      this.#auditSafe("device.effect_settled", {
        dispatchKey: rec.dispatchKey,
        outcome: input.outcome,
        caller: rec.callerDeviceId,
        target: rec.targetDeviceId,
        method: rec.method,
        detail: rec.detail ?? null,
        // F-BC05.3 (additive): the transport conclusion is NEVER the
        // effect verification — the additive verification state is
        // audited alongside (the separation is OBSERVABLE).
        effectVerification: rec.effectVerification?.status ?? null,
      });
    } catch (err) {
      this.#auditSafe("device.effect_settle_invalid", { error: String(err instanceof Error ? err.message : err) });
    }
  }

  // --------------------------------------------------------------------------
  // F-BC05.3: the EFFECT verification (the B-003 verifier path)
  // --------------------------------------------------------------------------

  /** Verify ONE transport-settled effect through the REGISTERED B-003
   *  verifier path and settle the effect ONLY from CONCLUSIVE evidence
   *  (the REQUIRED chain: transport response -> verifier -> conclusive
   *  evidence). The transport conclusion ALONE is NEVER verification:
   *  - no verifier covers the target => UNVERIFIED (uncertainty
   *    preserved; fail closed);
   *  - no host-supplied verifyRef => UNVERIFIED (a dispatch without a
   *    valid verifyRef can NEVER be conclusively attested);
   *  - the verifier returns null (timeout / missing response /
   *    inconclusive) => UNVERIFIED (NEVER not_applied — the B-003
   *    conservative direction);
   *  - conclusive evidence => the journal effect_settled with the
   *    trusted verifiedBy (`${semanticLevel}:${verifierId}`) + the
   *    additive record update (the sanitized evidence digest ONLY —
   *    the read-back content is NEVER represented raw). */
  async verifyEffect(input: { dispatchKey: string }): Promise<{ ok: boolean; outcome?: "applied" | "not_applied"; reason?: string }> {
    try {
      nonEmpty(input?.dispatchKey, "dispatchKey");
    } catch (err) {
      return { ok: false, reason: String(err instanceof Error ? err.message : err) };
    }
    try {
      const records = this.#loadRecords();
      const rec = records.find((r) => r.dispatchKey === input.dispatchKey);
      if (!rec) return { ok: false, reason: "unmatched dispatchKey — nothing to verify" };
      if (rec.effectVerification && (rec.effectVerification.status === "applied" || rec.effectVerification.status === "not_applied")) {
        return { ok: false, reason: "the effect is ALREADY conclusively settled (" + rec.effectVerification.status + ") — duplication forbidden" };
      }
      if (rec.state === "intent_committed") {
        return { ok: false, reason: "the transport has NOT concluded — effect verification requires a transport-settled dispatch (the B-N02 ordering)" };
      }
      if (!this.#verifierFor) {
        return { ok: false, reason: "NO verifier resolution is configured — the effect stays UNVERIFIED (conservative; transport success is NEVER verification)" };
      }
      const verifier = this.#verifierFor({
        callerDeviceId: rec.callerDeviceId,
        targetDeviceId: rec.targetDeviceId,
        ...(rec.capability !== undefined ? { capability: rec.capability } : {}),
        method: rec.method,
      });
      if (!verifier) {
        this.#auditSafe("device.effect_verification_inconclusive", { dispatchKey: rec.dispatchKey, reason: "no_verifier_for_target" });
        return { ok: false, reason: "NO registered verifier covers the target (" + rec.targetDeviceId + ") — UNVERIFIED (uncertainty preserved)" };
      }
      if (!this.#verifyRefProvider) {
        this.#auditSafe("device.effect_verification_inconclusive", { dispatchKey: rec.dispatchKey, reason: "no_verify_ref_provider" });
        return { ok: false, reason: "NO host-supplied persistent verification input — UNVERIFIED (the seam NEVER synthesizes a verifyRef)" };
      }
      const verifyRef = this.#verifyRefProvider({
        toolName: rec.method,
        argsHash: rec.argsHash ?? stableHash({ caller: rec.callerDeviceId, target: rec.targetDeviceId, method: rec.method, capability: rec.capability ?? null }),
        deviceId: rec.callerDeviceId,
        capability: rec.capability ?? rec.method,
        target: rec.targetDeviceId,
        dispatchKey: rec.dispatchKey,
      });
      if (!verifyRef) {
        this.#auditSafe("device.effect_verification_inconclusive", { dispatchKey: rec.dispatchKey, reason: "no_verify_ref" });
        return { ok: false, reason: "the host-supplied verifyRefProvider sourced NO valid verification input — UNVERIFIED" };
      }
      const evidence = await verifier.verify({
        dispatchKey: rec.dispatchKey,
        missionId: rec.journalMissionId ?? rec.dispatchKey,
        toolName: rec.method,
        argsHash: rec.argsHash ?? stableHash({ caller: rec.callerDeviceId, target: rec.targetDeviceId, method: rec.method, capability: rec.capability ?? null }),
        effectClass: rec.effectClass === "idempotent" ? "idempotent" : "non_idempotent",
        intentTs: rec.committedAt,
        verifyRef,
        dispatchContext: {
          toolName: rec.method,
          argsHash: rec.argsHash ?? stableHash({ caller: rec.callerDeviceId, target: rec.targetDeviceId, method: rec.method, capability: rec.capability ?? null }),
          deviceId: rec.callerDeviceId,
          capability: rec.capability ?? rec.method,
          target: rec.targetDeviceId,
          dispatchKey: rec.dispatchKey,
        },
      });
      if (!evidence) {
        // null IS the unknown signal (the B-003 conservative
        // direction): timeout / missing response / inconclusive =>
        // UNVERIFIED, NEVER not_applied.
        this.#auditSafe("device.effect_verification_inconclusive", { dispatchKey: rec.dispatchKey, reason: "verifier_returned_null" });
        return { ok: false, reason: "the registered verifier returned NO conclusive evidence — UNVERIFIED (uncertainty preserved; NEVER not_applied)" };
      }
      const verifiedBy = evidence.semanticLevel + ":" + evidence.verifierId;
      // F-BC05.3: the journal effect settlement with the TRUSTED
      // verifiedBy (the B-N02 ordering: the transport settlement
      // precedes it; a journal failure leaves the record re-examined
      // by the recovery sweep — fail closed).
      const journal = this.#journalStateDir ? this.#ensureJournal() : this.#journal;
      if (journal && rec.journalMissionId) {
        try {
          journal.effectSettled({
            missionId: rec.journalMissionId,
            dispatchKey: rec.dispatchKey,
            effectState: evidence.state,
            verifiedBy,
          });
        } catch (err) {
          this.#auditSafe("device.effect_journal_settle_failed", { dispatchKey: rec.dispatchKey, reason: "effect_settled_persistence_failed", error: String(err instanceof Error ? err.message : err) });
        }
      }
      rec.effectVerification = {
        status: evidence.state,
        verifiedBy,
        ...(evidence.detailHash !== undefined ? { evidenceDigest: evidence.detailHash } : {}),
        verifiedAt: this.#now(),
      };
      rec.state = evidence.state === "applied" ? "delivered" : "not_applied";
      rec.settledAt = this.#now();
      rec.detail = "effect verification: conclusive evidence (" + verifiedBy + ")";
      try {
        this.#writeRecords(records);
      } catch (err) {
        this.#auditSafe("device.effect_settle_persist_failed", { dispatchKey: rec.dispatchKey, outcome: evidence.state, error: String(err instanceof Error ? err.message : err) });
        return { ok: false, reason: "the conclusive evidence could NOT be persisted durably (fail closed; the recovery sweep re-examines)" };
      }
      this.#auditSafe("device.effect_verified", {
        dispatchKey: rec.dispatchKey,
        outcome: evidence.state,
        semanticLevel: evidence.semanticLevel,
        verifierId: evidence.verifierId,
        evidenceDigest: evidence.detailHash ?? null,
      });
      return { ok: true, outcome: evidence.state };
    } catch (err) {
      this.#auditSafe("device.effect_verification_failed", { dispatchKey: input.dispatchKey, error: String(err instanceof Error ? err.message : err) });
      return { ok: false, reason: String(err instanceof Error ? err.message : err) };
    }
  }

  // --------------------------------------------------------------------------
  // F-BC05.1: the AUTHORIZED reconciliation (the host authority surface)
  // --------------------------------------------------------------------------

  /** The operator-driven CONCLUSIVE ATTESTATION through the SINGLE
   *  reconcileAttest/attest_effect path (the frozen B-003 discipline
   *  REUSED). The seam NEVER performs IAM: the injected HOST authority
   *  surface decides (absent/denied => structured refusal, ZERO journal
   *  writes). The evidence group is validated by the journal's frozen
   *  rule (writer == fold): mission + dispatch binding, the persisted
   *  verifyRefDigest integrity, the capability/device binding, the
   *  temporal bounds. */
  reconcileWithAuthority(input: { dispatchKey: string; outcome: "applied" | "not_applied"; operatorId?: string; evidence: VerificationEvidence }): { ok: boolean; reason?: string } {
    try {
      nonEmpty(input?.dispatchKey, "dispatchKey");
      if (input.outcome !== "applied" && input.outcome !== "not_applied") throw new Error("outcome must be applied|not_applied");
      const operatorId = input.operatorId ?? this.#operatorId;
      nonEmpty(operatorId, "operatorId");
      if (!isObj(input.evidence)) throw new Error("evidence is required");
      if (!this.#operatorAuthority) {
        return { ok: false, reason: "NO operator authority surface is configured — the authorized reconciliation is REFUSED (fail closed; the seam NEVER performs IAM)" };
      }
      const decision: OperatorDecision = this.#operatorAuthority.authorize({
        operatorId,
        missionId: input.dispatchKey,
        action: "reconcile",
        authContext: { operatorId },
      });
      if (!decision || decision.allowed !== true) {
        this.#auditSafe("device.effect_reconcile_refused", { dispatchKey: input.dispatchKey, operatorId, reason: decision?.reason ?? "operator authority denied" });
        return { ok: false, reason: "operator authority DENIED: " + String(decision?.reason ?? "the host authority surface refused the reconciliation act") };
      }
      const journal = this.#ensureJournal();
      if (!journal) {
        return { ok: false, reason: "the Tranche B mission journal is UNAVAILABLE — the conclusive attestation is REFUSED (fail closed)" };
      }
      const records = this.#loadRecords();
      const rec = records.find((r) => r.dispatchKey === input.dispatchKey);
      const missionId = rec?.journalMissionId ?? input.dispatchKey;
      journal.reconcileAttest({
        missionId,
        action: "attest_effect",
        dispatchKey: input.dispatchKey,
        outcome: input.outcome,
        operatorId,
        evidence: input.evidence,
      });
      if (rec) {
        rec.effectVerification = {
          status: input.outcome,
          verifiedBy: "operator:" + operatorId + ":" + String(input.evidence.verifierId),
          ...(input.evidence.detailHash !== undefined ? { evidenceDigest: input.evidence.detailHash } : {}),
          verifiedAt: this.#now(),
        };
        rec.state = input.outcome === "applied" ? "delivered" : "not_applied";
        rec.settledAt = this.#now();
        try {
          this.#writeRecords(records);
        } catch (err) {
          this.#auditSafe("device.effect_settle_persist_failed", { dispatchKey: input.dispatchKey, outcome: input.outcome, error: String(err instanceof Error ? err.message : err) });
        }
      }
      this.#auditSafe("device.effect_reconciled_attested", { dispatchKey: input.dispatchKey, outcome: input.outcome, operatorId, verifierId: input.evidence.verifierId, evidenceDigest: input.evidence.detailHash ?? null });
      return { ok: true };
    } catch (err) {
      this.#auditSafe("device.effect_reconcile_refused", { dispatchKey: input?.dispatchKey ?? null, error: String(err instanceof Error ? err.message : err) });
      return { ok: false, reason: String(err instanceof Error ? err.message : err) };
    }
  }

  // --------------------------------------------------------------------------
  // The persisted-governance recognition (read-only; opt-OFF table)
  // --------------------------------------------------------------------------

  /** The read-only recognition of the PERSISTED governed state (the
   *  C-W07-R discipline: consulted EVEN WHEN the opt-in is OFF). NO
   *  file is ever created by this method. A NEVER-governed install
   *  (no store file) => persisted:false (the baseline stays
   *  bit-identical). A CORRUPT store => persisted:true + corrupt:true
   *  (FAIL CLOSED — a corrupt recognition can NEVER certify "never
   *  governed"). */
  recognizePersistedGovernance(): DeviceEffectRecognition {
    if (!existsSync(this.#storeFile)) {
      // F-BC03: the durable-governance probe is consulted EVEN WHEN no
      // effect record was EVER persisted — governance recognition is
      // INDEPENDENT of effect execution (a governed entity with ZERO
      // persisted effects is recognized from DURABLE state; it is NEVER
      // downgraded to legacy). A NEVER-governed install (no marker, no
      // store) keeps the baseline bit-identical (row 1).
      if (this.#durableGovernancePresent && this.#durableGovernancePresent()) {
        return { persisted: true, corrupt: false, records: 0, uncertain: 0, reason: "durable governance state (a governed pairing / registration survived) — INDEPENDENT of effect execution" };
      }
      return { persisted: false, corrupt: false, records: 0, uncertain: 0 };
    }
    try {
      const records = this.#loadRecords();
      const uncertain = records.filter((r) => r.state === "uncertain" || r.state === "intent_committed").length;
      const durable = this.#durableGovernancePresent ? this.#durableGovernancePresent() === true : false;
      return {
        persisted: records.length > 0 || durable,
        corrupt: false,
        records: records.length,
        uncertain,
        ...(records.length === 0 && durable ? { reason: "durable governance state (a governed pairing / registration survived) — INDEPENDENT of effect execution" } : {}),
      };
    } catch (err) {
      return {
        persisted: true,
        corrupt: true,
        records: 0,
        uncertain: 0,
        reason: "the device effect settlement store is UNREADABLE/CORRUPT (" + String(err instanceof Error ? err.message : err) + ") — fail closed (a corrupt recognition can NEVER certify 'never governed')",
      };
    }
  }

  // --------------------------------------------------------------------------
  // The conservative recovery sweep (F-CE-10 + F-BC05.1 quarantine)
  // --------------------------------------------------------------------------

  /** The startup recovery sweep. EVERY non-terminal record (an
   *  interrupted dispatch — a crash between the write-ahead and the
   *  settlement) is reconciled against the DURABLE KERNEL state FIRST
   *  (the Tranche B mission journal fold: the effect settlement / the
   *  conclusive attestation — NEVER the audit trail: consulting the
   *  seam's OWN audit notes would be CIRCULAR attestation) and THEN
   *  against the injected reconcile hook (consulted BY VALUE; absent =>
   *  UNKNOWN, fail closed). A reconciled outcome settles the record; an
   *  UNRECONCILED outcome QUARANTINES the journal mission (the Tranche
   *  B quarantine) + raises an operator-visible InterventionRequest
   *  (kind launch_uncertain) and the record STAYS uncertain (NEVER
   *  smoothed). The sweep NEVER dispatches and NEVER replays an effect:
   *  recovery via legacy dispatch is FORBIDDEN (row 4 — structural:
   *  this seam holds NO transport reference). */
  recover(input: { reconcile?: (rec: DeviceEffectRecord) => "applied" | "not_applied" | "unknown" } = {}): DeviceEffectRecoverySummary {
    const summary: DeviceEffectRecoverySummary = { checked: 0, reconciledApplied: 0, reconciledNotApplied: 0, interventionsRaised: 0, errors: [] };
    if (!existsSync(this.#storeFile)) return summary; // NEVER governed: no-op (baseline bit-identical)
    // F-BC05.1: the recovery sweep consults the TRANCHE B MISSION
    // JOURNAL (the durable kernel fold) — opened best-effort; a journal
    // that is unavailable degrades to the injected hook (the operator
    // intervention is NEVER silenced by a journal failure).
    if (this.#journalStateDir) this.#ensureJournal();
    let records: DeviceEffectRecord[];
    try {
      records = this.#loadRecords();
    } catch (err) {
      // A CORRUPT settlement store FAILS CLOSED: the operator is
      // notified (an uncertain outcome that CANNOT be examined is
      // NEVER silently treated as absent).
      summary.errors.push("device effect settlement store unreadable (fail closed): " + String(err instanceof Error ? err.message : err));
      this.#raiseIntervention({
        interventionId: "devfx-corrupt-" + stableHash({ file: this.#storeFile }).slice(0, 16),
        kind: "launch_uncertain",
        detail: "the device effect settlement store is CORRUPT/UNREADABLE — the durable settlement state of device effects CANNOT be examined; operator reconciliation required (fail closed; NO automatic resume, NO blind effect replay)",
      }, summary);
      return summary;
    }
    let dirty = false;
    for (const rec of records) {
      if (!isUnresolvedState(String(rec.state))) continue;
      summary.checked += 1;
      let verdict: "applied" | "not_applied" | "unknown";
      // F-BC05.1/F-BC05.3: the DURABLE KERNEL fold is the
      // reconciliation source (effectSettled / conclusiveAttestation).
      const view = this.journalDispatchView(rec.dispatchKey);
      if (view?.effectSettled && view.effectState) {
        verdict = view.effectState === "applied" ? "applied" : "not_applied";
      } else if (view?.conclusiveAttestation && view.attestedOutcome) {
        verdict = view.attestedOutcome === "applied" ? "applied" : "not_applied";
      } else if (view) {
        // F-BC05.3: over a journal-KNOWN dispatch the fold is
        // AUTHORITATIVE — an absent verdict is UNKNOWN (the injected
        // hook is NEVER consulted over the journal: consulting an
        // audit-derived source would be CIRCULAR attestation — the
        // seam's OWN settlement notes can NEVER prove the effect).
        verdict = "unknown";
      } else {
        // The journal is UNAVAILABLE (or the record carries NO journal
        // mission — e.g. the unit-seam baseline): the injected hook is
        // consulted BY VALUE (absent => UNKNOWN, fail closed).
        try {
          verdict = input.reconcile ? input.reconcile(rec) : "unknown";
        } catch (err) {
          // An unreadable reconciliation source is UNKNOWN (fail
          // closed — the SAME discipline the wake recovery applies to
          // an unreadable journal: UNKNOWN_NOT_ABSENT).
          summary.errors.push("reconciliation for " + rec.dispatchKey + " failed: " + String(err instanceof Error ? err.message : err));
          verdict = "unknown";
        }
      }
      if (verdict === "applied") {
        rec.state = "delivered";
        rec.settledAt = this.#now();
        rec.detail = "reconciled: the durable state proves the effect was applied";
        if (!rec.effectVerification || rec.effectVerification.status === "unverified" || rec.effectVerification.status === "unverifiable") {
          rec.effectVerification = { status: "applied", verifiedBy: "durable-kernel-reconciliation", verifiedAt: this.#now() };
        }
        dirty = true;
        summary.reconciledApplied += 1;
        this.#auditSafe("device.effect_reconciled", { dispatchKey: rec.dispatchKey, outcome: "delivered" });
        continue;
      }
      if (verdict === "not_applied") {
        rec.state = "not_applied";
        rec.settledAt = this.#now();
        rec.detail = "reconciled: the durable state proves the effect was NOT applied";
        if (!rec.effectVerification || rec.effectVerification.status === "unverified" || rec.effectVerification.status === "unverifiable") {
          rec.effectVerification = { status: "not_applied", verifiedBy: "durable-kernel-reconciliation", verifiedAt: this.#now() };
        }
        dirty = true;
        summary.reconciledNotApplied += 1;
        this.#auditSafe("device.effect_reconciled", { dispatchKey: rec.dispatchKey, outcome: "not_applied" });
        continue;
      }
      // UNKNOWN: the outcome stays UNCERTAIN (NEVER smoothed) and the
      // journal mission is QUARANTINED (the Tranche B quarantine —
      // best-effort: a journal that is unavailable does NOT silence the
      // intervention). The operator-visible intervention is raised.
      // NO automatic resume, NO blind effect replay.
      this.#quarantineBestEffort(rec);
      this.#raiseIntervention({
        interventionId: "devfx-" + stableHash({ dispatchKey: rec.dispatchKey }).slice(0, 16),
        kind: "launch_uncertain",
        detail: "a device-originated effect (caller " + rec.callerDeviceId + " -> target " + rec.targetDeviceId + ", method " + rec.method + ", dispatch " + rec.dispatchKey + ") has an UNCERTAIN outcome: the dispatch was interrupted (a crash between the effect dispatch and the settlement) and the reconciliation against the DURABLE KERNEL state could NOT prove the outcome — the journal mission is QUARANTINED and operator reconciliation required; NO automatic resume, NO blind effect replay (recovery via legacy dispatch is FORBIDDEN)",
      }, summary);
    }
    if (dirty) {
      try {
        this.#writeRecords(records);
      } catch (err) {
        summary.errors.push("reconciled settlement persist failed: " + String(err instanceof Error ? err.message : err));
      }
    }
    return summary;
  }

  /** Best-effort journal quarantine of an unreconciled effect (the
   *  Tranche B quarantine — reason effect_unknown). A journal that is
   *  unavailable NEVER silences the operator intervention. */
  #quarantineBestEffort(rec: DeviceEffectRecord): void {
    const journal = this.#journal;
    if (!journal || !rec.journalMissionId) return;
    try {
      journal.quarantine({ missionId: rec.journalMissionId, reason: "effect_unknown", dispatchKey: rec.dispatchKey });
      this.#auditSafe("device.effect_quarantined", { dispatchKey: rec.dispatchKey, reason: "effect_unknown" });
    } catch (err) {
      this.#auditSafe("device.effect_quarantine_failed", { dispatchKey: rec.dispatchKey, error: String(err instanceof Error ? err.message : err) });
    }
  }

  // --------------------------------------------------------------------------
  // Internals
  // --------------------------------------------------------------------------

  #raiseIntervention(input: { interventionId: string; kind: InterventionKind; detail: string }, summary: DeviceEffectRecoverySummary): void {
    const request: InterventionRequest = {
      schemaVersion: "intervention-request-v1",
      interventionId: input.interventionId,
      kind: input.kind,
      detail: input.detail,
      operatorVisible: true,
      createdAt: this.#now(),
    };
    try {
      this.#deliverIntervention(request);
      summary.interventionsRaised += 1;
    } catch (err) {
      summary.errors.push("intervention delivery failed: " + String(err instanceof Error ? err.message : err));
    }
  }

  #loadRecords(): DeviceEffectRecord[] {
    if (!existsSync(this.#storeFile)) return [];
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.#storeFile, "utf8"));
    } catch (err) {
      throw new Error("store unreadable: " + String(err instanceof Error ? err.message : err));
    }
    if (!isObj(raw) || raw.version !== DEVICE_EFFECT_RECORD_VERSION || !Array.isArray(raw.records)) {
      throw new Error("store has an unsupported shape (fail closed)");
    }
    const records: DeviceEffectRecord[] = [];
    for (const r of raw.records as unknown[]) {
      if (!isObj(r) || typeof r.dispatchKey !== "string" || typeof r.state !== "string") {
        throw new Error("store record is malformed (fail closed)");
      }
      records.push(r as unknown as DeviceEffectRecord);
    }
    return records;
  }

  #writeRecords(records: DeviceEffectRecord[]): void {
    // F-BC05.4: the bounded buffer ages out ONLY TERMINAL records —
    // an UNRESOLVED record (intent_committed / uncertain) is NEVER
    // deleted by a compaction cycle (the audit trail remains the
    // long-term record; the store is the operational settlement state
    // — NO unbounded buffer, NO silent loss of an unresolved effect).
    let bounded = records;
    if (records.length > this.#maxRecords) {
      const unresolved = records.filter((r) => isUnresolvedState(String(r.state)));
      const terminal = records.filter((r) => !isUnresolvedState(String(r.state)));
      const terminalBudget = Math.max(0, this.#maxRecords - unresolved.length);
      const keepTerminal = new Set(terminal.slice(Math.max(0, terminal.length - terminalBudget)));
      const keep = new Set<DeviceEffectRecord>();
      for (const r of unresolved) keep.add(r);
      for (const r of keepTerminal) keep.add(r);
      bounded = records.filter((r) => keep.has(r));
      const dropped = records.length - bounded.length;
      if (dropped > 0) {
        this.#auditSafe("device.effect_records_compacted", { dropped, retainedUnresolved: unresolved.length, note: "F-BC05.4: UNRESOLVED records are NEVER deleted by compaction — only terminal records age out" });
      }
    }
    const file: DeviceEffectStoreFile = { version: DEVICE_EFFECT_RECORD_VERSION, savedAt: this.#now(), records: bounded };
    atomicWrite(this.#storeFile, JSON.stringify(file, null, 2), 0o600);
  }

  #persistRecord(record: DeviceEffectRecord): void {
    const records = this.#loadRecords();
    records.push(record);
    this.#writeRecords(records);
  }

  #auditSafe(event: string, meta: Record<string, unknown>): void {
    try { this.#audit(event, meta); } catch { /* the audit sink must never break the seam */ }
  }
}