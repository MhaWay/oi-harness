// F-001 Tranche F — FASE 5: device effect durability + conservative
// recovery + non-downgrade (F-S05 / F-CE-10 / F-CE-11 / F-CE-18).
//
// CONTRACT (docs/CONTRACT-FREEZE-F001.md §5.1 + docs/SPEC-F001.md §0.9 /
// §2 F-04 / §4 refusal table / §8 F-CE-10/11/18):
//
//  - LEDGER DELIMITATION: the Tranche E OutboundCorrelationLedger stays
//    DELIMITED to correlated responses/notifications within its frozen
//    semantics; NO new OutboundKind ever represents a device effect.
//    Device effects reuse the Tranche B Durable Kernel dispatch /
//    verification / reconciliation GUARANTEES: this seam applies the
//    SAME durable discipline at the device surface —
//      1. budget/intent pre-commit (the WRITE-AHEAD intent) BEFORE any
//         transport invocation,
//      2. transport settlement THE MOMENT the transport returns,
//      3. effect settlement only from durable evidence (an uncertain
//         outcome is NEVER smoothed).
//    The Durable Kernel itself is mission-scoped and is NEVER forked;
//    this seam is the ADDITIVE device-surface adapter (the
//    REUSE_WITH_ADAPTER disposition of docs/REUSE-AUDIT-F001.md §4).
//
//  - CONSERVATIVE REFUSAL (F-CE-18): a NON-IDEMPOTENT device effect
//    whose write-ahead intent CANNOT be persisted durably is REFUSED
//    BEFORE any transport invocation (zero device effects; fail
//    closed). An IDEMPOTENT effect is retry-safe and requires NO
//    guarantee (its record is best-effort observability).
//
//  - OPT-OFF DISAMBIGUATION (the normative 4-row table, F-S05): the
//    gateway consults the persisted recognition EVEN WHEN the
//    deviceGoverned opt-in is OFF (the C-W07-R discipline):
//      row 1 — a NEVER-governed install (no record) keeps the baseline
//              bit-identical (this module NEVER creates its store file
//              unless a governed device effect passes the gate);
//      row 2 — a PERSISTED governed install refuses device-originated
//              governed work through the legacy path (governance
//              preservation OR refusal; NEVER a legacy fallback);
//      row 3 — a previous effect with an uncertain outcome is
//              reconciled against the durable state OR raised as an
//              operator-visible intervention;
//      row 4 — a recovery attempt via legacy dispatch is FORBIDDEN
//              (this seam holds NO transport reference: it can NEVER
//              dispatch or replay an effect).
//    NON-DOWNGRADE PREVAILS over legacy compatibility whenever
//    governed state exists. A CORRUPT recognition FAILS CLOSED (it can
//    NEVER certify "never governed").
//
//  - F-CE-10 (conservative recovery): a crash between effect dispatch
//    and settlement leaves an UNCERTAIN record; the startup sweep
//    reconciles each non-terminal record against the DURABLE state (the
//    audit trail consulted BY VALUE) and raises an operator-visible
//    InterventionRequest for whatever stays uncertain. automatic_resume
//    and blind_effect_replay are structurally impossible here: the
//    sweep NEVER dispatches, and the InterventionRequest is the
//    operator's decision, never the seam's.
//
// The seam holds NO identity state of its own (the device identity
// comes from the EXISTING PairingStore record — central_authority);
// the records it persists carry the RUNTIME-authenticated caller
// identity ONLY. The secret material is NEVER present (F-N03).

import { existsSync, readFileSync } from "node:fs";
import { atomicWrite, stableHash } from "@o-harness/core";
import type { InterventionRequest, InterventionKind } from "@o-harness/core";

/** The device effect class (the SAME trusted vocabulary the gateway's
 *  effect-semantics classifier resolves: read_only => idempotent;
 *  every other operation — conservative-in-doubt — non_idempotent). */
export type DeviceEffectClass = "idempotent" | "non_idempotent";

/** The settlement state of a device effect record. The Tranche B
 *  Durable Kernel lifecycle applied at the device seam:
 *  intent_committed (write-ahead durable, transport not yet concluded)
 *  -> delivered | not_applied | uncertain. */
export type DeviceEffectState = "intent_committed" | "delivered" | "not_applied" | "uncertain";

/** The settlement outcome the transport conclusion maps onto. */
export type DeviceEffectSettlementOutcome = "delivered" | "not_applied" | "uncertain";

/** The durable device effect record (schema-frozen inside this module;
 *  the EXISTING atomicWrite primitive is the persistence discipline). */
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
}

/** The gate input: ONE device-originated effect about to dispatch. */
export interface DeviceEffectGateInput {
  callerDeviceId: string;
  targetDeviceId: string;
  method: string;
  capability?: string;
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
  /** The bounded record cap (default 512 — NO unbounded buffer). */
  maxRecords?: number;
  /** Test seam: clock. */
  now?: () => number;
}

const DEVICE_EFFECT_RECORD_VERSION = 1;
const DEFAULT_MAX_RECORDS = 512;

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

/** The device effect durability seam (FASE 5). ADDITIVE wiring ONLY:
 *  the Tranche B Durable Kernel / the Tranche E OutboundCorrelationLedger
 *  / the PresenceWakeLedger / the mission journal are NEVER forked or
 *  reshaped — this seam applies the SAME dispatch/verification/
 *  reconciliation discipline to the device surface and delegates every
 *  recovery decision to the operator through an InterventionRequest. */
export class DeviceEffectDurabilitySeam {
  #storeFile: string;
  #semanticsOf: (method: string) => string;
  #audit: (event: string, meta: Record<string, unknown>) => void;
  #deliverIntervention: (request: InterventionRequest) => void;
  #maxRecords: number;
  #now: () => number;
  #durableGovernancePresent: (() => boolean) | undefined;
  #dispatchSeq = 0;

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
  }

  // --------------------------------------------------------------------------
  // The gate: classification + write-ahead (F-S05 conservative refusal)
  // --------------------------------------------------------------------------

  /** The pre-dispatch gate for ONE device-originated effect. The effect
   *  class comes from the INJECTED trusted classifier (the EXISTING
   *  semantics discipline — NO new vocabulary). A NON-IDEMPOTENT effect
   *  requires the durable guarantees: the write-ahead intent is persisted
   *  BEFORE any transport invocation; a persistence failure (or a CORRUPT
   *  store) REFUSES the dispatch (zero device effects — F-CE-18). An
   *  IDEMPOTENT effect is retry-safe: the record is best-effort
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
    this.#dispatchSeq += 1;
    const dispatchKey = "dfe-" + stableHash({
      caller: input.callerDeviceId,
      target: input.targetDeviceId,
      method: input.method,
      capability: input.capability ?? null,
      seq: this.#dispatchSeq,
      at: this.#now(),
    }).slice(0, 24);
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
    };
    if (effectClass === "non_idempotent") {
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
    } else {
      // Idempotent: retry-safe; the record is best-effort.
      try {
        this.#persistRecord(record);
      } catch {
        this.#auditSafe("device.effect_record_best_effort_failed", { caller: input.callerDeviceId, target: input.targetDeviceId, method: input.method, note: "idempotent effect — record best-effort; dispatch NOT refused (no guarantee required)" });
      }
    }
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

  // --------------------------------------------------------------------------
  // The settlement (THE MOMENT the transport concludes)
  // --------------------------------------------------------------------------

  /** Settle ONE dispatch. "delivered" / "not_applied" are terminal;
   *  "uncertain" is the explicit uncertainty (NEVER smoothed — the
   *  recovery target of F-CE-10). A persistence failure is audited: the
   *  record stays as-is and the recovery sweep re-examines it (the safe
   *  direction — an unsettled record is NEVER silently dropped). */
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
        dispatchKey: input.dispatchKey,
        outcome: input.outcome,
        caller: rec.callerDeviceId,
        target: rec.targetDeviceId,
        method: rec.method,
        detail: rec.detail ?? null,
      });
    } catch (err) {
      this.#auditSafe("device.effect_settle_invalid", { error: String(err instanceof Error ? err.message : err) });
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
  // The conservative recovery sweep (F-CE-10)
  // --------------------------------------------------------------------------

  /** The startup recovery sweep. EVERY non-terminal record (an
   *  interrupted dispatch — a crash between the write-ahead and the
   *  settlement) is reconciled against the DURABLE state through the
   *  injected reconcile hook (consulted BY VALUE; absent => UNKNOWN,
   *  fail closed). A reconciled outcome settles the record; an
   *  UNRECONCILED outcome raises an operator-visible InterventionRequest
   *  (kind launch_uncertain — the uncertain launch/effect outcome) and
   *  the record STAYS uncertain (NEVER smoothed). The sweep NEVER
   *  dispatches and NEVER replays an effect: recovery via legacy
   *  dispatch is FORBIDDEN (row 4 of the opt-OFF table — structural:
   *  this seam holds NO transport reference). */
  recover(input: { reconcile?: (rec: DeviceEffectRecord) => "applied" | "not_applied" | "unknown" }): DeviceEffectRecoverySummary {
    const summary: DeviceEffectRecoverySummary = { checked: 0, reconciledApplied: 0, reconciledNotApplied: 0, interventionsRaised: 0, errors: [] };
    if (!existsSync(this.#storeFile)) return summary; // NEVER governed: no-op (baseline bit-identical)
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
      if (rec.state !== "intent_committed" && rec.state !== "uncertain") continue;
      summary.checked += 1;
      let verdict: "applied" | "not_applied" | "unknown";
      try {
        verdict = input.reconcile ? input.reconcile(rec) : "unknown";
      } catch (err) {
        // An unreadable reconciliation source is UNKNOWN (fail closed —
        // the SAME discipline the wake recovery applies to an unreadable
        // journal: UNKNOWN_NOT_ABSENT).
        summary.errors.push("reconciliation for " + rec.dispatchKey + " failed: " + String(err instanceof Error ? err.message : err));
        verdict = "unknown";
      }
      if (verdict === "applied") {
        rec.state = "delivered";
        rec.settledAt = this.#now();
        rec.detail = "reconciled: the durable state proves the effect was applied";
        dirty = true;
        summary.reconciledApplied += 1;
        this.#auditSafe("device.effect_reconciled", { dispatchKey: rec.dispatchKey, outcome: "delivered" });
        continue;
      }
      if (verdict === "not_applied") {
        rec.state = "not_applied";
        rec.settledAt = this.#now();
        rec.detail = "reconciled: the durable state proves the effect was NOT applied";
        dirty = true;
        summary.reconciledNotApplied += 1;
        this.#auditSafe("device.effect_reconciled", { dispatchKey: rec.dispatchKey, outcome: "not_applied" });
        continue;
      }
      // UNKNOWN: the outcome stays UNCERTAIN (NEVER smoothed) and an
      // operator-visible intervention is raised. NO automatic resume,
      // NO blind effect replay.
      this.#raiseIntervention({
        interventionId: "devfx-" + stableHash({ dispatchKey: rec.dispatchKey }).slice(0, 16),
        kind: "launch_uncertain",
        detail: "a device-originated effect (caller " + rec.callerDeviceId + " -> target " + rec.targetDeviceId + ", method " + rec.method + ", dispatch " + rec.dispatchKey + ") has an UNCERTAIN outcome: the dispatch was interrupted (a crash between the effect dispatch and the settlement) and the reconciliation against the durable state could NOT prove the outcome — operator reconciliation required; NO automatic resume, NO blind effect replay (recovery via legacy dispatch is FORBIDDEN)",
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
    // Bounded buffer: the OLDEST records are dropped beyond the cap (the
    // audit trail remains the long-term record; the store is the
    // operational settlement state — NO unbounded buffer).
    const bounded = records.length > this.#maxRecords ? records.slice(records.length - this.#maxRecords) : records;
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
