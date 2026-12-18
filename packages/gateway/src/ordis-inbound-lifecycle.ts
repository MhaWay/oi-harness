// SPEC-E001 / CONTRACT-FREEZE-E001 — Tranche E (Multichannel Integration) —
// S-B: the DURABLE INBOUND LIFECYCLE (E-N04 / E-CF03) — processing claims,
// dedup, persistence and recovery.
//
// This module BINDS the frozen shared contracts (ordis-channel-runtime.ts:
// InboundLifecycleState / ProcessingClaim / PostRestartAction /
// postRestartAction / canAcknowledgeInbound) onto the EXISTING Tranche C
// durable primitives:
//   - PresenceEventLog   — the event log: durable persistence + the dedup
//                          identity (eventId / dedupKey); retransmissions are
//                          suppressed by the EXISTING dedup gate (EI-2/EI-12);
//   - PresenceWakeLedger — the wake ledger: evaluation / authorized decision /
//                          launch reservation (mission-admitted derivation);
//   - admission          — consulted BY VALUE through the injected observer
//                         seam (NO second admission store is created).
//
// REUSE-FIRST (R-7 / A-1): NO new subsystem, NO independent message broker,
// NO second identity model, NO second cognitive runtime, NO new orchestrator
// or autonomous runtime state machine. The lifecycle states are DERIVED from
// the durable facts above — they are never an independent machine.
//
// Frozen prohibitions honoured (CONTRACT-FREEZE-E001 §0):
//   automatic_resume: FORBIDDEN      — recovery NEVER processes on its own;
//                                      it only RETURNS the frozen action and
//                                      the caller decides.
//   blind_effect_replay: FORBIDDEN   — a potentially-started turn is NEVER
//                                      blind-replayed; explicit uncertainty
//                                      only (E-CE08/E-CE09).
//   development_only_opt_in: REQUIRED — enabled !== true => EVERY mutator
//                                      refuses (fail closed); read-only
//                                      derivation stays available.
//   legacy_default: PRESERVE         — with the opt-in OFF nothing is wired
//                                      and NO durable record is written.
//   frozen_contract_shapes: PRESERVE (additive only) — the ProcessingClaim
//                                      record shape is the FROZEN one from
//                                      ordis-channel-runtime.ts and is NEVER
//                                      extended; this module's own store
//                                      envelope is additive sibling data.
//
// E-CE07: a retransmission of the same event NEVER generates a second mission
//         (event-log dedup + ONE exclusive durable claim per event identity).
// E-CE08: a persisted-but-unprocessed event is DISTINGUISHABLE from an
//         indeterminate one (claimState "reserved" vs "turn_started"/
//         "indeterminate").
// E-CE09: a crash after send but before receipt => explicit uncertainty,
//         NEVER a blind resend (the claim ladder forbids re-advancing a
//         started turn; recovery routes to explicit_uncertainty_no_replay or
//         recover_original_delivery — never to a resend).
// E-CE12: stop() is TERMINAL and conserves ownership (the claim store is
//         durable per transition; a NEW instance owns the store after stop).
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.

import * as fs from "node:fs";
import * as path from "node:path";
import { atomicWrite, validateNotificationDelivery } from "@o-harness/core";
import type {
  ChannelIdentityBinding,
  NotificationDelivery,
  PresenceEvent,
  PresenceEventLog,
  PresenceEventNormalizeInput,
  PresenceWakeLedger,
} from "@o-harness/core";
import { canAcknowledgeInbound, postRestartAction } from "./ordis-channel-runtime.ts";
import type { OutboundCorrelationInput, OutboundDeliveryRecord } from "./ordis-outbound.ts";
import type {
  ChannelReplyEvidence,
  InboundLifecycleState,
  PostRestartAction,
  ProcessingClaim,
} from "./ordis-channel-runtime.ts";

// ============================================================================
// Constants + errors (fail-closed family, mirrors the store conventions)
// ============================================================================

export const ORDIS_INBOUND_LIFECYCLE_VERSION = 1;

export class OrdisInboundLifecycleError extends Error {}
export class OrdisInboundLifecycleRefusalError extends OrdisInboundLifecycleError {}
export class OrdisInboundLifecycleCorruptionError extends OrdisInboundLifecycleError {}
export class OrdisInboundLifecycleStoreError extends OrdisInboundLifecycleError {}

function isObj(x: unknown): x is Record<string, any> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function nonEmpty(v: unknown, field: string): string {
  if (typeof v !== "string" || v.length === 0) {
    throw new OrdisInboundLifecycleRefusalError(`${field} must be a non-empty string`);
  }
  return v;
}

// ============================================================================
// The FROZEN claim vocabulary (ordis-channel-runtime.ts) — re-declared as
// runtime lists for validation ONLY (the TYPES stay frozen; never redefined).
// ============================================================================

const CLAIM_STATES: readonly string[] = ["reserved", "turn_started", "response_persisted", "indeterminate"];

/** The claim ladder (claim DISCIPLINE, not a runtime state machine):
 *  reserved(0) -> turn_started(1) -> response_persisted(2), monotonic;
 *  "indeterminate" is reachable ONLY from "turn_started" (the durable crash
 *  marker, E-CE08) and is TERMINAL for the ladder (an uncertain claim is
 *  NEVER advanced — E-CE09: no blind replay). */
const CLAIM_LADDER: Readonly<Record<string, number>> = {
  reserved: 0,
  turn_started: 1,
  response_persisted: 2,
};

/** Structural validation of the FROZEN ProcessingClaim shape (one rule —
 *  writer == load; the record is NEVER extended). */
export function validateProcessingClaim(c: unknown): string | null {
  if (!isObj(c)) return "claim: not an object";
  if (c.schemaVersion !== "processing-claim-v1") return "claim: bad schemaVersion";
  if (typeof c.eventId !== "string" || c.eventId.length === 0) {
    return "claim: eventId required (the event-log dedup identity the claim is correlated to)";
  }
  if (typeof c.claimId !== "string" || c.claimId.length === 0) return "claim: claimId required";
  if (!CLAIM_STATES.includes(String(c.claimState))) {
    return "claim: claimState must be reserved|turn_started|response_persisted|indeterminate";
  }
  if (!Number.isFinite(c.claimedAt)) return "claim: claimedAt must be finite (durable)";
  if (typeof c.principalId !== "string" || c.principalId.length === 0) {
    return "claim: principalId required (host-side verified)";
  }
  return null;
}

// ============================================================================
// Delivery observations (additive sibling records of THIS module's store —
// the frozen NotificationDelivery record is NEVER extended; the delivery
// itself stays owned by the outbound side, E-N05).
// ============================================================================

/** The observed delivery milestone for one event identity. "observed" is
 *  reachable ONLY from a transport-correlated "acknowledged" delivery (a
 *  platform API acceptance is NOT a delivery observation, E-CF04). */
export interface DeliveryObservation {
  schemaVersion: "delivery-observation-v1";
  eventId: string;
  deliveryId: string;
  observed: "observed" | "indeterminate" | "in_flight";
  transportEvidenceRef?: string;
  observedAt: number;
}

function validateDeliveryObservation(d: unknown): string | null {
  if (!isObj(d)) return "delivery-observation: not an object";
  if (d.schemaVersion !== "delivery-observation-v1") return "delivery-observation: bad schemaVersion";
  if (typeof d.eventId !== "string" || d.eventId.length === 0) return "delivery-observation: eventId required";
  if (typeof d.deliveryId !== "string" || d.deliveryId.length === 0) return "delivery-observation: deliveryId required";
  if (!["observed", "indeterminate", "in_flight"].includes(String(d.observed))) {
    return "delivery-observation: observed must be observed|indeterminate|in_flight";
  }
  if (!Number.isFinite(d.observedAt)) return "delivery-observation: observedAt must be finite";
  return null;
}

// ============================================================================
// ProcessingClaimStore — the EXCLUSIVE, DURABLE claim store (E-CF03).
// Claims are correlated to the event identity (the event-log dedup identity)
// and are persisted through atomicWrite (temp + fsync + rename) BEFORE the
// acknowledgement — a claim that is not durable is NEVER usable.
// ============================================================================

interface ClaimStoreFile {
  version: number;
  savedAt: number;
  claims: ProcessingClaim[];
  /** Additive sibling records (old envelopes WITHOUT this array load with an
   *  empty map — the FROZEN claim records are NEVER extended). */
  deliveries: DeliveryObservation[];
}

export interface ProcessingClaimStoreOptions {
  stateDir: string;
  now?: () => number;
  audit?: (decision: { op: string; detail: string }) => void;
}

export class ProcessingClaimStore {
  #stateDir: string;
  #file: string;
  #now: () => number;
  #audit?: (decision: { op: string; detail: string }) => void;
  #claims = new Map<string, ProcessingClaim>();
  #deliveries = new Map<string, DeliveryObservation>();
  #loaded = false;

  constructor(opts: ProcessingClaimStoreOptions) {
    if (!opts || typeof opts.stateDir !== "string" || opts.stateDir.length === 0) {
      throw new OrdisInboundLifecycleStoreError("ProcessingClaimStore requires { stateDir }");
    }
    this.#stateDir = opts.stateDir;
    this.#file = path.join(this.#stateDir, "ordis-inbound-claims.json");
    this.#now = opts.now ?? (() => Date.now());
    this.#audit = opts.audit;
    fs.mkdirSync(this.#stateDir, { recursive: true, mode: 0o700 });
  }

  get storeFile(): string { return this.#file; }

  load(): void {
    if (this.#loaded) return;
    this.#loaded = true;
    if (!fs.existsSync(this.#file)) return;
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(this.#file, "utf8"));
    } catch (err) {
      // Fail closed: an unreadable claim store must NEVER silently restart
      // empty (that would lose the exclusive processing markers).
      throw new OrdisInboundLifecycleCorruptionError(`claim store unreadable (fail closed): ${String(err)}`);
    }
    if (!isObj(raw) || raw.version !== ORDIS_INBOUND_LIFECYCLE_VERSION || !Array.isArray(raw.claims)) {
      throw new OrdisInboundLifecycleCorruptionError("claim store has an unsupported shape (fail closed)");
    }
    for (const c of raw.claims as unknown[]) {
      const err = validateProcessingClaim(c);
      if (err) throw new OrdisInboundLifecycleCorruptionError(`claim store record invalid (fail closed): ${err}`);
      const claim = c as ProcessingClaim;
      if (this.#claims.has(claim.eventId)) {
        // EXCLUSIVE (E-CE07): one event identity => ONE claim. A duplicated
        // claim record is corruption, never a silent second claim.
        throw new OrdisInboundLifecycleCorruptionError(`claim store holds a DUPLICATE claim for eventId ${claim.eventId} (exclusive — fail closed)`);
      }
      this.#claims.set(claim.eventId, claim);
    }
    // Additive: old envelopes WITHOUT deliveries load with an empty map.
    if (Array.isArray(raw.deliveries)) {
      for (const d of raw.deliveries as unknown[]) {
        const err = validateDeliveryObservation(d);
        if (err) throw new OrdisInboundLifecycleCorruptionError(`claim store delivery record invalid (fail closed): ${err}`);
        const obs = d as DeliveryObservation;
        if (!this.#deliveries.has(obs.eventId)) this.#deliveries.set(obs.eventId, obs);
      }
    }
  }

  #persist(): void {
    const file: ClaimStoreFile = {
      version: ORDIS_INBOUND_LIFECYCLE_VERSION,
      savedAt: this.#now(),
      claims: [...this.#claims.values()],
      deliveries: [...this.#deliveries.values()],
    };
    // atomicWrite = temp + fsync + rename: the claim / transition is
    // DURABLE BEFORE the acknowledgement (E-CF03; fsync-before-ack).
    atomicWrite(this.#file, JSON.stringify(file, null, 2), 0o600);
  }

  /** The EXCLUSIVE reservation: the FIRST reservation for an event identity
   *  creates the durable claim; ANY later reservation RETURNS the existing
   *  claim and creates NOTHING (E-CE07: a retransmission never generates a
   *  second claim / mission). A persistence failure refuses the claim
   *  (fail closed — NO in-memory-only claim). */
  reserve(eventId: string, principalId: string): { claim: ProcessingClaim; acquired: boolean } {
    this.load();
    const eid = nonEmpty(eventId, "eventId");
    const pid = nonEmpty(principalId, "principalId (host-side verified)");
    const existing = this.#claims.get(eid);
    if (existing) {
      this.#audit?.({ op: "claim", detail: `reserve EXCLUSIVE hit for event ${eid} -> existing claim ${existing.claimId} (${existing.claimState}) — NO second claim (E-CE07)` });
      return { claim: existing, acquired: false };
    }
    const claim: ProcessingClaim = {
      schemaVersion: "processing-claim-v1",
      eventId: eid,
      // Deterministic 1:1 correlation to the event identity (the claim is
      // correlated to the event-log dedup identity, E-CF03).
      claimId: "claim:" + eid,
      claimState: "reserved",
      claimedAt: this.#now(),
      principalId: pid,
    };
    const structural = validateProcessingClaim(claim);
    if (structural !== null) throw new OrdisInboundLifecycleStoreError("reserve: " + structural);
    this.#claims.set(eid, claim);
    try {
      this.#persist();
    } catch (err) {
      this.#claims.delete(eid); // fail closed: NO claim without durability
      throw new OrdisInboundLifecycleStoreError(`reserve: durable claim write failed (fail closed — the claim is NOT usable): ${String(err)}`);
    }
    this.#audit?.({ op: "claim", detail: `reserved ${claim.claimId} for event ${eid} (principal ${pid}) — DURABLE before any processing` });
    return { claim, acquired: true };
  }

  /** Advance the claim through the monotonic ladder (each transition is
   *  DURABLE via atomicWrite BEFORE it is acknowledged). An invalid
   *  transition refuses (fail closed); on a persistence failure the previous
   *  state is restored (fail closed). */
  advance(eventId: string, to: string): ProcessingClaim {
    this.load();
    const claim = this.#claims.get(String(eventId));
    if (!claim) {
      throw new OrdisInboundLifecycleStoreError(`advance: unknown event ${String(eventId)} — NO claim without a durable reservation`);
    }
    const from = claim.claimState;
    const allowed =
      (to === "indeterminate" && from === "turn_started") ||
      (CLAIM_LADDER[to] !== undefined && CLAIM_LADDER[to] === CLAIM_LADDER[from] + 1);
    if (!allowed) {
      throw new OrdisInboundLifecycleStoreError(
        `advance: ${from} -> ${String(to)} is NOT allowed (the claim ladder is monotonic; an indeterminate claim is NEVER advanced — explicit uncertainty only, E-CE08/E-CE09)`,
      );
    }
    const previous = from;
    claim.claimState = to as ProcessingClaim["claimState"];
    try {
      this.#persist();
    } catch (err) {
      claim.claimState = previous; // fail closed: restore, never keep a
      throw new OrdisInboundLifecycleStoreError(`advance: durable transition write failed (restored ${previous}): ${String(err)}`);
    }
    this.#audit?.({ op: "claim", detail: `claim ${claim.claimId}: ${previous} -> ${to} (durable before ack)` });
    return claim;
  }

  /** E-CE08: mark a potentially-started turn indeterminate (the durable
   *  crash marker). ONLY a turn_started claim can be marked; an
   *  indeterminate claim is terminal for the ladder (recovery decides). */
  markIndeterminate(eventId: string, detail?: string): ProcessingClaim {
    this.load();
    const claim = this.#claims.get(String(eventId));
    if (!claim) {
      throw new OrdisInboundLifecycleStoreError(`markIndeterminate: unknown event ${String(eventId)}`);
    }
    if (claim.claimState !== "turn_started") {
      throw new OrdisInboundLifecycleStoreError(
        `markIndeterminate: only a turn_started claim can be marked indeterminate (a reserved claim is CERTAINLY not started — E-CE08 keeps it distinguishable; an indeterminate claim is already uncertain)`,
      );
    }
    const rec = this.advance(eventId, "indeterminate");
    this.#audit?.({ op: "claim", detail: `event ${eventId} marked INDETERMINATE${detail ? ": " + detail : ""} (E-CE08/E-CE09: explicit uncertainty; NO blind replay)` });
    return rec;
  }

  claimFor(eventId: string): ProcessingClaim | null {
    this.load();
    return this.#claims.get(String(eventId)) ?? null;
  }

  /** All claims, deterministic order: claimedAt then eventId. */
  list(): ProcessingClaim[] {
    this.load();
    return [...this.#claims.values()].sort((a, b) =>
      a.claimedAt !== b.claimedAt ? a.claimedAt - b.claimedAt : (a.eventId < b.eventId ? -1 : 1),
    );
  }

  recordDelivery(obs: DeliveryObservation): void {
    this.load();
    const err = validateDeliveryObservation(obs);
    if (err) throw new OrdisInboundLifecycleStoreError("recordDelivery: " + err);
    this.#deliveries.set(obs.eventId, obs);
    this.#persist();
    this.#audit?.({ op: "delivery", detail: `delivery observation for event ${obs.eventId}: ${obs.observed} (delivery ${obs.deliveryId})` });
  }

  deliveryFor(eventId: string): DeliveryObservation | null {
    this.load();
    return this.#deliveries.get(String(eventId)) ?? null;
  }
}

// ============================================================================
// Inbound lifecycle — the binding of the frozen states onto the EXISTING
// primitives (NO new orchestrator / state machine; states are DERIVED).
// ============================================================================

/** The governed cognitive turn seam (E-N03: the turn rides the EXISTING
 *  unified governed ingress — adapters NEVER invoke the cognitive runtime
 *  directly). Absent => runGovernedTurn REFUSES (NO second cognitive
 *  runtime). */
export type GovernedTurnHook = (ctx: GovernedTurnContext) => void | string | Promise<void | string>;
// E-RC01: the hook MAY return the ACTUAL cognitive result (the reply text)
// — captured by runGovernedTurn for the response-content persistence
// ordering (E-RC03: the content is persisted BEFORE the response_persisted
// transition). A hook returning nothing keeps the prior behavior.

export interface GovernedTurnContext {
  eventId: string;
  event: PresenceEvent;
  claim: ProcessingClaim;
  /** E-BC04: the channel binding reference the ingress seam resolved at
   *  RECEIPT — carried through the serialization wait + the interactive
   *  slot wait so the governed hook can RE-VALIDATE it (current authority:
   *  verified + the SAME principal + UNCHANGED scope) IMMEDIATELY BEFORE
   *  cognitive acquisition (E-CE03 closed; null when the seam had no
   *  binding reference). */
  binding: ChannelIdentityBinding | null;
}

/** The EXISTING admission / response / send evidence consulted BY VALUE at
 *  recovery (NO second admission store; every method is optional — absent
 *  evidence derives conservatively from the wake ledger + the claim store). */
export interface InboundRecoveryObserver {
  /** True when a mission for this event is ALREADY admitted (the admission /
   *  wake ledger by value). */
  missionAdmitted?(eventId: string): boolean;
  /** True when the response for this event is ALREADY durably persisted. */
  responsePersisted?(eventId: string): boolean;
  /** True when transport evidence indicates a send MAY HAVE been performed
   *  (E-CE09: no resend without evidence). */
  sendEvidencePresent?(eventId: string): boolean;
}

// ============================================================================
// E-W04 — OUTBOUND NOTIFICATION GENERATION (the lifecycle GENERATES the
// notification; it is NEVER a manually-invoked adapter.send() craft)
// ============================================================================

/** The subset of the outbound correlation ledger the lifecycle's
 *  notification generation drives (the real OutboundCorrelationLedger
 *  satisfies it structurally). The ledger owns the EXCLUSIVE dispatch claim
 *  (E-W05); the lifecycle NEVER mints a second delivery identity. */
export interface OutboundNotificationLedgerPort {
  reserve(input: OutboundCorrelationInput): OutboundDeliveryRecord;
  dispatch(deliveryId: string, acceptance: { kind: string; ref: string; acceptedAt?: number }): OutboundDeliveryRecord;
  markUncertain(deliveryId: string, reason: string): OutboundDeliveryRecord;
  get(deliveryId: string): OutboundDeliveryRecord | null;
}

/** The transport seam for the generated notification (structural — the real
 *  TelegramTransport satisfies sendMessage). Absent => the notification is
 *  RESERVED only (explicit — never silently dispatched). */
export interface OutboundNotificationTransportPort {
  /** E-BC03: the input carries the DURABLE delivery identity (the ledger
   *  record's deliveryId) — the gateway wires the transport to the
   *  adapter gate, and the gate verifies the ledger's EXCLUSIVE dispatch
   *  claim for it BEFORE the transport send (NO third claim mechanism). */
  sendMessage(input: { destination: string; text: string; deliveryId: string }): Promise<{ accepted: boolean; transportRef: string; acceptedAt: number; error?: string }>;
}

/** The GENERATED notification (E-W04): the durable delivery record + the
 *  kind-appropriate reply evidence for observeDelivery (a conversational
 *  reply NEVER synthesizes a mission/subscription identity — E-CF04). */
export interface GeneratedNotification {
  schemaVersion: "generated-notification-v1";
  eventId: string;
  record: OutboundDeliveryRecord;
  evidence: ChannelReplyEvidence;
}

export interface InboundLifecycleOptions {
  /** development_only_opt_in REQUIRED (CONTRACT-FREEZE-E001 §0): anything
   *  other than true => EVERY mutator refuses (legacy_default PRESERVE: with
   *  the opt-in OFF nothing is wired and NO durable record is written). */
  enabled: boolean;
  /** The EXISTING event log (durable persistence + the dedup identity). The
   *  module NEVER forks a broker; ingestion rides this instance. */
  eventLog: PresenceEventLog;
  /** Directory of the durable claim store (claims persist via atomicWrite). */
  stateDir: string;
  /** The EXISTING wake ledger (optional): mission-admitted derivation by
   *  value. */
  wakeLedger?: PresenceWakeLedger;
  /** The EXISTING admission / response / send evidence consulted BY VALUE
   *  (optional). */
  recoveryObserver?: InboundRecoveryObserver;
  /** THE governed cognitive turn seam (optional; see GovernedTurnHook). */
  governedTurn?: GovernedTurnHook;
  /** E-W04 (Tranche E rework): the outbound correlation layer the lifecycle
   *  GENERATES its outbound notifications through (the ledger's exclusive
   *  dispatch claim — E-W05). Absent => generateOutboundNotification REFUSES
   *  (fail closed). */
  outboundLedger?: OutboundNotificationLedgerPort;
  /** E-W04: the host-resolved VERIFIED binding principal for a
   *  runtime-resolved destination ref (the binding store BY VALUE). Absent
   *  => generateOutboundNotification REFUSES (fail closed). */
  destinationPrincipalFor?: (destinationRef: string) => string | null;
  /** E-W04: the transport seam for the generated notification's dispatch
   *  (structural — the real TelegramTransport satisfies sendMessage).
   *  Absent => the notification stays RESERVED (explicit — never silently
   *  dispatched). */
  notificationTransport?: OutboundNotificationTransportPort;
  /** Test seam: clock. */
  now?: () => number;
  /** Structured audit sink (every refusal / transition audited). */
  audit?: (decision: { op: string; detail: string }) => void;
}

/** The durable acknowledgement receipt (E-CF03): emitted ONLY after the
 *  event is durably persisted (canAcknowledgeInbound gate). */
export interface InboundAckReceipt {
  schemaVersion: "inbound-ack-receipt-v1";
  eventId: string;
  /** true when the ingestion was a dedup HIT (a retransmission). */
  duplicate: boolean;
  acknowledgedAt: number;
}

/** The handler receipt (receive() registration): delivered EXACTLY ONCE per
 *  event identity (a retransmission NEVER re-notifies => NO second mission,
 *  E-CE07). Registration is NOT an acknowledgement (E-CF03). */
export interface InboundHandlerReceipt {
  schemaVersion: "inbound-handler-receipt-v1";
  eventId: string;
  dedupKey: string;
  state: InboundLifecycleState;
}

export type InboundHandler = (receipt: InboundHandlerReceipt) => void;

export interface InboundResult {
  schemaVersion: "inbound-result-v1";
  eventId: string;
  state: InboundLifecycleState;
  duplicate: boolean;
  /** true ONLY when canAcknowledgeInbound passed (durable persistence). */
  acknowledged: boolean;
  claim: ProcessingClaim | null;
}

/** The post-restart recovery record (E-CE08/E-CE09): the action is the
 *  FROZEN postRestartAction() output; the module NEVER executes it. */
export interface PostRestartRecovery {
  schemaVersion: "post-restart-recovery-v1";
  eventId: string;
  action: PostRestartAction;
  claim: ProcessingClaim | null;
  /** true ONLY for revalidate_and_maybe_process. automatic_resume is
   *  FORBIDDEN: the module NEVER processes on its own — the CALLER decides,
   *  and any processing traverses the SAME idempotent ingest path (dedup +
   *  exclusive claim => NO second mission, E-CE07). */
  mayProcess: boolean;
  evidence: {
    missionAdmitted: boolean;
    responsePersisted: boolean;
    sendEvidencePresent: boolean;
  };
}

export class InboundLifecycle {
  #opts: InboundLifecycleOptions;
  #enabled: boolean;
  #now: () => number;
  #claims: ProcessingClaimStore;
  #handlers: Array<{ handlerId: string; handler: InboundHandler }> = [];
  #nextHandler = 1;
  #stopped = false;
  // E-RC01/E-RC03: the ACTUAL cognitive result (reply text) captured from
  // the governedTurn hook per event (in-memory, live flow). The DURABLE
  // persistence happens at reserveResponseContent (the ledger); a crash
  // before persistence leaves the claim turn_started => recovery reports
  // explicit uncertainty (NO replay).
  #responseContents = new Map<string, string>();

  constructor(opts: InboundLifecycleOptions) {
    if (!isObj(opts)) throw new OrdisInboundLifecycleRefusalError("InboundLifecycle requires an options object");
    if (!opts.eventLog || typeof (opts.eventLog as any).appendChecked !== "function" || typeof (opts.eventLog as any).get !== "function") {
      throw new OrdisInboundLifecycleRefusalError("InboundLifecycle requires the EXISTING PresenceEventLog instance (eventLog) — NO independent message broker");
    }
    this.#opts = opts;
    this.#enabled = opts.enabled === true;
    this.#now = opts.now ?? (() => Date.now());
    this.#claims = new ProcessingClaimStore({
      stateDir: opts.stateDir,
      now: this.#now,
      audit: opts.audit,
    });
  }

  /** development_only_opt_in REQUIRED — the mutator gate (E-N04/E-CF03). */
  get enabled(): boolean { return this.#enabled; }

  /** The durable claim store (read surface: claims / delivery observations). */
  get claims(): ProcessingClaimStore { return this.#claims; }

  #requireActive(op: string): void {
    if (this.#stopped) {
      throw new OrdisInboundLifecycleRefusalError(
        `${op}: refused — stop() is TERMINAL and conserves ownership (E-CE12: the claim store is durable per transition; a NEW instance owns the store)`,
      );
    }
    if (!this.#enabled) {
      throw new OrdisInboundLifecycleRefusalError(
        `${op}: refused — development_only_opt_in REQUIRED (enabled must be true; with the opt-in OFF the baseline behaviour is preserved bit-identically, legacy_default: PRESERVE)`,
      );
    }
  }

  // --------------------------------------------------------------------------
  // receive(handler) — registration is NOT an acknowledgement (E-CF03)
  // --------------------------------------------------------------------------

  /** Register an inbound handler. receive(handler) registers a handler; it
   *  does NOT imply an early ack: the handler is notified AFTER durable
   *  persistence (inside ingest), and the acknowledgement itself fires only
   *  through the canAcknowledgeInbound gate. */
  receive(handler: InboundHandler): { handlerId: string; registered: true } {
    if (typeof handler !== "function") {
      throw new OrdisInboundLifecycleRefusalError("receive: the handler must be a function");
    }
    const handlerId = "ih-" + this.#nextHandler++;
    this.#handlers.push({ handlerId, handler });
    this.#opts.audit?.({ op: "inbound", detail: `receive: handler ${handlerId} registered — registration is NOT an acknowledgement (E-CF03)` });
    return { handlerId, registered: true };
  }

  get handlerCount(): number { return this.#handlers.length; }

  // --------------------------------------------------------------------------
  // ingest — durable persistence + dedup + the ack gate (E-CF03/E-CE07)
  // --------------------------------------------------------------------------

  /** Persist an authenticated, normalized inbound (the frozen
   *  normalizeChannelInbound output shape) through the EXISTING event log.
   *  The adapter acknowledges receipt ONLY after the event is durably
   *  persisted (canAcknowledgeInbound); a persistence failure acknowledges
   *  NOTHING (fail closed). A retransmission is a dedup HIT: the SAME event
   *  is returned, NOTHING is appended and the handler is NOT notified again
   *  (E-CE07: NO second mission). */
  ingest(
    input: PresenceEventNormalizeInput,
    opts?: { onAcknowledge?: (receipt: InboundAckReceipt) => void },
  ): InboundResult {
    this.#requireActive("ingest");
    if (!isObj(input)) throw new OrdisInboundLifecycleRefusalError("ingest: the normalized input must be an object");
    // ONE normalization rule: the EXISTING event log re-runs the frozen
    // pipeline and assigns the authoritative seq/recordedAt; the dedup gate
    // suppresses retransmissions (EI-2/EI-12).
    const { event, duplicate } = this.#opts.eventLog.appendChecked(input);
    // E-CF03: the acknowledgement is gated on the DURABLE persistence — the
    // gate is re-checked against the durable log, NEVER on the in-memory
    // claim. canAcknowledgeInbound(false) refuses an early ack.
    const durablePersisted = this.#opts.eventLog.get(event.eventId) !== null;
    const acknowledged = canAcknowledgeInbound(durablePersisted);
    if (acknowledged) {
      const receipt: InboundAckReceipt = {
        schemaVersion: "inbound-ack-receipt-v1",
        eventId: event.eventId,
        duplicate,
        acknowledgedAt: this.#now(),
      };
      this.#opts.audit?.({ op: "inbound", detail: `ack AFTER durable persistence eventId=${event.eventId} duplicate=${String(duplicate)} (E-CF03)` });
      opts?.onAcknowledge?.(receipt);
    }
    // A NEW occurrence notifies the registered handler EXACTLY ONCE per
    // event identity; a retransmission NEVER re-notifies (E-CE07).
    if (!duplicate) {
      const receipt: InboundHandlerReceipt = {
        schemaVersion: "inbound-handler-receipt-v1",
        eventId: event.eventId,
        dedupKey: event.dedupKey,
        state: "persisted_deduplicated",
      };
      for (const h of this.#handlers) h.handler(receipt);
    }
    return {
      schemaVersion: "inbound-result-v1",
      eventId: event.eventId,
      state: this.lifecycleState(event.eventId),
      duplicate,
      acknowledged,
      claim: this.#claims.claimFor(event.eventId),
    };
  }

  // --------------------------------------------------------------------------
  // reserveProcessing — the EXCLUSIVE, DURABLE claim BEFORE the turn (E-CF03)
  // --------------------------------------------------------------------------

  /** Reserve the exclusive processing claim correlated to the event
   *  identity. The claim is durable (atomicWrite, fsync-before-ack) BEFORE
   *  any cognitive turn; a later reservation RETURNS the existing claim and
   *  creates NOTHING (E-CE07). An event that is NOT durably persisted NEVER
   *  gets a claim (fail closed — the claim is correlated to the event-log
   *  dedup identity). */
  reserveProcessing(eventId: string, principalId: string): { claim: ProcessingClaim; acquired: boolean; state: InboundLifecycleState } {
    this.#requireActive("reserveProcessing");
    const eid = nonEmpty(eventId, "eventId");
    const event = this.#opts.eventLog.get(eid);
    if (!event) {
      throw new OrdisInboundLifecycleRefusalError(
        `reserveProcessing: event ${eid} is NOT durably persisted — the claim is correlated to the event-log dedup identity (E-CF03; fail closed)`,
      );
    }
    const { claim, acquired } = this.#claims.reserve(eid, nonEmpty(principalId, "principalId (host-side verified)"));
    return { claim, acquired, state: this.lifecycleState(eid) };
  }

  // --------------------------------------------------------------------------
  // runGovernedTurn — the governed cognitive turn (E-N03; NO second runtime)
  // --------------------------------------------------------------------------

  /** Start the governed cognitive turn for an event. The turn-start claim
   *  transition is DURABLE (atomicWrite, fsync-before-turn) BEFORE the turn
   *  runs (E-CF03: the claim exists and is durable before the cognitive
   *  turn; E-CE08: the restart distinguishes "certainly not started" from
   *  "potentially started"). The turn itself rides the injected governed
   *  seam — absent => refusal (NO second cognitive runtime). */
  async runGovernedTurn(eventId: string, binding?: ChannelIdentityBinding | null): Promise<InboundLifecycleState> {
    this.#requireActive("runGovernedTurn");
    const eid = nonEmpty(eventId, "eventId");
    const claim = this.#claims.claimFor(eid);
    if (!claim) {
      throw new OrdisInboundLifecycleRefusalError(
        `runGovernedTurn: NO durable claim for event ${eid} — reserveProcessing FIRST (E-CF03: the exclusive claim exists and is durable BEFORE the cognitive turn)`,
      );
    }
    const event = this.#opts.eventLog.get(eid);
    if (!event) {
      throw new OrdisInboundLifecycleRefusalError(`runGovernedTurn: event ${eid} is NOT in the durable event log`);
    }
    if (claim.claimState !== "reserved") {
      // A turn that already started (or is uncertain) is NEVER blind-replayed
      // (E-CE09); the recovery path decides, with explicit uncertainty.
      throw new OrdisInboundLifecycleRefusalError(
        `runGovernedTurn: the claim for event ${eid} is ${claim.claimState} — a started/indeterminate turn is NEVER blind-replayed (E-CE09: explicit uncertainty only)`,
      );
    }
    // The governed seam is REQUIRED BEFORE any durable transition: a pure
    // refusal must NEVER leave a turn_started marker behind.
    const hook = this.#opts.governedTurn;
    if (!hook) {
      throw new OrdisInboundLifecycleRefusalError(
        `runGovernedTurn: no governed turn seam wired — NO second cognitive runtime (the turn rides the EXISTING unified governed ingress, E-N03; fail closed)`,
      );
    }
    // Durability BEFORE the turn: the ladder transition is fsync'd before
    // the cognitive turn starts.
    this.#claims.advance(eid, "turn_started");
    this.#opts.audit?.({ op: "inbound", detail: `event ${eid}: claim turn_started DURABLE — governed turn starting` });
    try {
      // E-BC04: the channel binding reference the seam resolved at RECEIPT
      // is CARRIED into the hook context (the hook re-validates it before
      // cognitive acquisition — E-CE03 closed).
      const hookResult = await hook({ eventId: eid, event, claim: this.#claims.claimFor(eid) as ProcessingClaim, binding: binding ?? null });
      // E-RC01: capture the ACTUAL cognitive result (reply text) when the
      // hook returns one — it becomes the response content persisted
      // BEFORE the response_persisted transition (E-RC03 ordering).
      if (typeof hookResult === "string" && hookResult.length > 0) {
        this.#responseContents.set(eid, hookResult);
      }
    } catch (err) {
      // The claim STAYS turn_started (durable): a failed turn is a
      // potentially-started turn — recovery reports explicit uncertainty and
      // NEVER blind-replays (E-CE09).
      this.#opts.audit?.({ op: "inbound", detail: `event ${eid}: governed turn failed (${String(err)}) — claim stays turn_started; recovery = explicit uncertainty, NO blind replay (E-CE09)` });
      throw err;
    }
    return this.lifecycleState(eid);
  }

  // --------------------------------------------------------------------------
  // Response + delivery milestones
  // --------------------------------------------------------------------------

  /** Record the correlated, persisted response milestone (the claim
   *  transition is durable). */
  markResponsePersisted(eventId: string): InboundLifecycleState {
    this.#requireActive("markResponsePersisted");
    const eid = nonEmpty(eventId, "eventId");
    this.#claims.advance(eid, "response_persisted");
    return this.lifecycleState(eid);
  }

  /** E-CE08: mark a potentially-started turn indeterminate (the durable
   *  crash marker). ONLY a turn_started claim can be marked. */
  markIndeterminate(eventId: string, detail?: string): InboundLifecycleState {
    this.#requireActive("markIndeterminate");
    const eid = nonEmpty(eventId, "eventId");
    this.#claims.markIndeterminate(eid, detail);
    return this.lifecycleState(eid);
  }

  /** Observe a delivery record for the event. The delivery is validated
   *  through the FROZEN validateNotificationDelivery and MUST be correlated
   *  to this event identity (CF-D04). Mapping: transport-correlated
   *  "acknowledged" => delivery_observed; "delivery_uncertain" =>
   *  delivery_indeterminate; anything else stays in_flight — a platform API
   *  acceptance is NOT a delivery observation (E-CF04). */
  observeDelivery(eventId: string, delivery: NotificationDelivery | ChannelReplyEvidence): InboundLifecycleState {
    this.#requireActive("observeDelivery");
    const eid = nonEmpty(eventId, "eventId");
    // E-W02 (Tranche E): the KIND-APPROPRIATE outbound evidence branch —
    // a conversational reply MUST NOT synthesize the subscription/mission
    // identities the FROZEN NotificationDelivery shape requires (E-CF04 /
    // CONTRACT-FREEZE-E001 section 5). The evidence branch preserves the
    // CF-D04 correlation (correlationId == the source event identity)
    // WITHOUT a synthetic identity. The NotificationDelivery branch below
    // is PRESERVED unchanged.
    if (isObj(delivery) && (delivery as { schemaVersion?: unknown }).schemaVersion === "channel-reply-evidence-v1") {
      const ev = delivery as ChannelReplyEvidence;
      if (!ev.deliveryId || !ev.correlationId || !ev.destinationRef) {
        throw new OrdisInboundLifecycleRefusalError("observeDelivery: the reply evidence requires deliveryId + correlationId + destinationRef (CF-D04)");
      }
      if (ev.correlationId !== eid) {
        throw new OrdisInboundLifecycleRefusalError(
          `observeDelivery: the reply evidence is correlated to ${ev.correlationId}, NOT ${eid} (the CF-D04 correlation is preserved; NO second identity model)`,
        );
      }
      const evObserved: DeliveryObservation["observed"] =
        ev.observed === "observed" ? "observed"
          : ev.observed === "indeterminate" ? "indeterminate"
            : "in_flight";
      this.#claims.recordDelivery({
        schemaVersion: "delivery-observation-v1",
        eventId: eid,
        deliveryId: ev.deliveryId,
        observed: evObserved,
        ...(ev.transportEvidenceRef ? { transportEvidenceRef: ev.transportEvidenceRef } : {}),
        observedAt: this.#now(),
      });
      return this.lifecycleState(eid);
    }
    const err = validateNotificationDelivery(delivery as NotificationDelivery);
    if (err !== null) throw new OrdisInboundLifecycleRefusalError("observeDelivery: " + err);
    if (delivery.sourceEventId !== eid) {
      throw new OrdisInboundLifecycleRefusalError(
        `observeDelivery: the delivery is correlated to sourceEventId ${delivery.sourceEventId}, NOT ${eid} (the CF-D04 correlation is preserved; NO second identity model)`,
      );
    }
    const observed: DeliveryObservation["observed"] =
      delivery.state === "acknowledged" ? "observed"
        : delivery.state === "delivery_uncertain" ? "indeterminate"
          : "in_flight";
    this.#claims.recordDelivery({
      schemaVersion: "delivery-observation-v1",
      eventId: eid,
      deliveryId: delivery.deliveryId,
      observed,
      ...(delivery.transportEvidence && delivery.transportEvidence.ref
        ? { transportEvidenceRef: delivery.transportEvidence.ref }
        : {}),
      observedAt: this.#now(),
    });
    return this.lifecycleState(eid);
  }

  // --------------------------------------------------------------------------
  // E-W04 — generateOutboundNotification: the lifecycle GENERATES the
  // outbound notification (the correlation derives from REAL sources)
  // --------------------------------------------------------------------------

  /** Generate the outbound notification for a processed inbound event. The
   *  LIFECYCLE — not a manually-invoked adapter.send() craft — generates the
   *  notification, and the relationship derives from REAL sources:
   *  (1) reply => the PERSISTED inbound event (the event log) + the
   *      lifecycle's OWN exclusive processing claim (the host-verified
   *      principal);
   *  (2) destination => the runtime-resolved destination ref + the
   *      host-resolved binding principal — a conversation registered for
   *      principal B must NOT receive the reply to principal A's event;
   *  (3) delivery => the outbound correlation layer (the exclusive dispatch
   *      claim — E-W05; NO second delivery identity is ever minted).
   *  Fail closed: an absent event / claim / ledger / principal resolver /
   *  principal mismatch ALL refuse. Without a transport seam the
   *  notification stays RESERVED (explicit — never silently dispatched).
   *  The returned evidence feeds the committed observeDelivery union
   *  (the ChannelReplyEvidence branch — PRESERVED unchanged). */
  async generateOutboundNotification(
    eventId: string,
    input: { authorizedDestination: string; content: string },
  ): Promise<GeneratedNotification> {
    this.#requireActive("generateOutboundNotification");
    const eid = nonEmpty(eventId, "eventId");
    const destination = nonEmpty(input?.authorizedDestination, "authorizedDestination (runtime-verified — NEVER inferred from message content, E-CE10)");
    const content = nonEmpty(input?.content, "content");
    // (1) reply => the PERSISTED inbound event.
    const event = this.#opts.eventLog.get(eid);
    if (!event) {
      throw new OrdisInboundLifecycleRefusalError(
        `generateOutboundNotification: event ${eid} is NOT durably persisted — the lifecycle generates notifications for persisted inbound events ONLY (E-W04: reply => the persisted inbound event + its binding)`,
      );
    }
    // (2) the lifecycle's OWN exclusive processing claim (the host-verified
    //     principal — never a caller-claimed identity).
    const claim = this.#claims.claimFor(eid);
    if (!claim) {
      throw new OrdisInboundLifecycleRefusalError(
        `generateOutboundNotification: NO durable processing claim for event ${eid} — the notification is GENERATED by the lifecycle for an event it holds the exclusive claim for (E-W04: NO manually-invoked adapter.send() craft)`,
      );
    }
    if (typeof this.#opts.destinationPrincipalFor !== "function") {
      throw new OrdisInboundLifecycleRefusalError(
        `generateOutboundNotification: destinationPrincipalFor is NOT wired — fail closed (E-W04: the destination principal is host-resolved from the VERIFIED binding)`,
      );
    }
    const destPrincipal = this.#opts.destinationPrincipalFor(destination);
    if (!destPrincipal) {
      throw new OrdisInboundLifecycleRefusalError(
        `generateOutboundNotification: the destination "${destination}" has NO host-resolved VERIFIED principal (fail closed — E-W04)`,
      );
    }
    if (destPrincipal !== claim.principalId) {
      throw new OrdisInboundLifecycleRefusalError(
        `generateOutboundNotification: the destination conversation is registered for principal "${destPrincipal}", NOT the reply's principal "${claim.principalId}" — a conversation registered for principal B must NOT receive the reply to principal A's event (E-W04)`,
      );
    }
    // (3) the delivery through the outbound correlation layer (the
    //     exclusive dispatch claim — E-W05; NO second delivery identity).
    const ledger = this.#opts.outboundLedger;
    if (!ledger) {
      throw new OrdisInboundLifecycleRefusalError(
        `generateOutboundNotification: the outbound ledger is NOT wired — fail closed (E-W04: the notification rides the outbound correlation layer)`,
      );
    }
    const record = ledger.reserve({
      kind: "conversational_reply",
      authorizedDestination: destination,
      content,
      inboundEventId: eid,
    });
    if (record.state !== "delivery_reserved") {
      // Already dispatched / uncertain / acknowledged: NO blind resend
      // (automatic_resume FORBIDDEN — the existing record is returned).
      const observed: DeliveryObservation["observed"] = record.state === "delivery_uncertain" ? "indeterminate" : "in_flight";
      return {
        schemaVersion: "generated-notification-v1",
        eventId: eid,
        record,
        evidence: this.#replyEvidence(eid, record, observed),
      };
    }
    // Dispatch through the transport seam (absent => RESERVED, explicit).
    // E-BC03: the transport call carries the DURABLE delivery identity —
    // the gateway wires it to the adapter gate, which verifies the
    // ledger's EXCLUSIVE dispatch claim BEFORE the transport send.
    let dispatched = record;
    let observed: DeliveryObservation["observed"] = "in_flight";
    const transport = this.#opts.notificationTransport;
    if (transport) {
      try {
        const acceptance = await transport.sendMessage({ destination, text: content, deliveryId: record.deliveryId });
        if (acceptance && acceptance.accepted === true) {
          dispatched = ledger.dispatch(record.deliveryId, {
            kind: "lifecycle-notification-dispatch",
            ref: String(acceptance.transportRef),
            acceptedAt: acceptance.acceptedAt,
          });
          // A platform-API acceptance is NOT the user reading the message
          // (E-CF04): the record stays "sent", the observation "in_flight".
        } else {
          const why = "the transport refused the generated notification" + (acceptance?.error ? ": " + acceptance.error : "");
          dispatched = ledger.markUncertain(record.deliveryId, why);
          observed = "indeterminate";
        }
      } catch (err) {
        dispatched = ledger.markUncertain(record.deliveryId, "the transport send threw: " + String((err as Error)?.message ?? err));
        observed = "indeterminate";
      }
    }
    this.#opts.audit?.({ op: "inbound", detail: `event ${eid}: generated outbound notification ${dispatched.deliveryId} (state ${dispatched.state}) — lifecycle-generated (E-W04)` });
    return {
      schemaVersion: "generated-notification-v1",
      eventId: eid,
      record: dispatched,
      evidence: this.#replyEvidence(eid, dispatched, observed),
    };
  }

  /** E-RC01/E-RC03: the ACTUAL cognitive result (reply text) captured from
   *  the governedTurn hook for this event (in-memory, live flow). The
   *  DURABLE persistence happens at reserveResponseContent (the ledger). */
  responseContentFor(eventId: string): string | null {
    const eid = nonEmpty(eventId, "eventId");
    const c = this.#responseContents.get(eid);
    return typeof c === "string" && c.length > 0 ? c : null;
  }

  /** E-RC03 (ordering fix): PERSIST the response content durably (the
   *  ledger reserve — the exclusive dispatch claim, E-W05) BEFORE the
   *  response_persisted transition, so the transition corresponds to a
   *  content or durable reference that is REALLY available. The validations
   *  are the SAME E-W04 checks (persisted event + the lifecycle's OWN
   *  exclusive claim + the host-resolved destination principal == the claim
   *  principal). Returns the ledger record (any state); a non-
   *  delivery_reserved record means an existing delivery (NO blind resend —
   *  the caller decides). Reuses the EXISTING lifecycle (NO new state
   *  machine). */
  reserveResponseContent(
    eventId: string,
    input: { authorizedDestination: string; content: string },
  ): OutboundDeliveryRecord {
    this.#requireActive("reserveResponseContent");
    const eid = nonEmpty(eventId, "eventId");
    const destination = nonEmpty(input?.authorizedDestination, "authorizedDestination (runtime-verified — NEVER inferred from message content, E-CE10)");
    const content = nonEmpty(input?.content, "content");
    const event = this.#opts.eventLog.get(eid);
    if (!event) {
      throw new OrdisInboundLifecycleRefusalError(
        `reserveResponseContent: event ${eid} is NOT durably persisted — a reply correlates to the PERSISTED inbound event (E-W04)`,
      );
    }
    const claim = this.#claims.claimFor(eid);
    if (!claim) {
      throw new OrdisInboundLifecycleRefusalError(
        `reserveResponseContent: NO durable processing claim for event ${eid} — the reply is persisted for an event the lifecycle holds the exclusive claim for (E-W04)`,
      );
    }
    if (typeof this.#opts.destinationPrincipalFor !== "function") {
      throw new OrdisInboundLifecycleRefusalError(
        `reserveResponseContent: destinationPrincipalFor is NOT wired — fail closed (E-W04)`,
      );
    }
    const destPrincipal = this.#opts.destinationPrincipalFor(destination);
    if (!destPrincipal) {
      throw new OrdisInboundLifecycleRefusalError(
        `reserveResponseContent: the destination "${destination}" has NO host-resolved VERIFIED principal (fail closed — E-W04)`,
      );
    }
    if (destPrincipal !== claim.principalId) {
      throw new OrdisInboundLifecycleRefusalError(
        `reserveResponseContent: the destination conversation is registered for principal "${destPrincipal}", NOT the reply's principal "${claim.principalId}" — a conversation registered for principal B must NOT receive the reply to principal A's event (E-W04)`,
      );
    }
    const ledger = this.#opts.outboundLedger;
    if (!ledger) {
      throw new OrdisInboundLifecycleRefusalError(
        `reserveResponseContent: the outbound ledger is NOT wired — fail closed (E-W04)`,
      );
    }
    return ledger.reserve({
      kind: "conversational_reply",
      authorizedDestination: destination,
      content,
      inboundEventId: eid,
    });
  }

  /** E-RC03 (ordering fix): DISPATCH an already-reserved response record
   *  through the transport seam (the exclusive dispatch claim — E-W05) and
   *  return the kind-appropriate evidence. A non-reserved record (already
   *  dispatched / uncertain / acknowledged) is NEVER blind-resent
   *  (automatic_resume FORBIDDEN): the existing record is returned with its
   *  evidence. The transport is the GATED dispatch (E-RC05: capability +
   *  current authority + quiescence — the gateway wires the adapter gate).
   *  The returned evidence feeds the committed observeDelivery union (the
   *  ChannelReplyEvidence branch — PRESERVED unchanged). */
  async dispatchReservedResponse(
    eventId: string,
    record: OutboundDeliveryRecord,
  ): Promise<GeneratedNotification> {
    this.#requireActive("dispatchReservedResponse");
    const eid = nonEmpty(eventId, "eventId");
    const ledger = this.#opts.outboundLedger;
    if (!ledger) {
      throw new OrdisInboundLifecycleRefusalError(
        `dispatchReservedResponse: the outbound ledger is NOT wired — fail closed (E-W04)`,
      );
    }
    if (record.state !== "delivery_reserved") {
      // Already dispatched / uncertain / acknowledged: NO blind resend
      // (automatic_resume FORBIDDEN — the existing record is returned).
      const observed: DeliveryObservation["observed"] = record.state === "delivery_uncertain" ? "indeterminate" : "in_flight";
      return {
        schemaVersion: "generated-notification-v1",
        eventId: eid,
        record,
        evidence: this.#replyEvidence(eid, record, observed),
      };
    }
    // E-BC04: BEFORE the HTTP, the caller-provided record MUST correspond
    // to the AUTHORITATIVE claim still ACTIVE in the ledger (the
    // post-HTTP claim check was TOO LATE — fail closed). The verification
    // reuses the ledger's OWN claim state (delivery_reserved + the live
    // exclusive dispatch claim) + the ORIGINAL correlation — NO new
    // subsystem, NO third claim mechanism.
    const authoritative = ledger.get(record.deliveryId);
    if (!authoritative) {
      throw new OrdisInboundLifecycleRefusalError(
        `dispatchReservedResponse: record ${record.deliveryId} is NOT in the outbound ledger — the caller-provided record carries NO authoritative dispatch claim: REFUSED BEFORE the transport (E-BC04; fail closed)`,
      );
    }
    if (authoritative.state !== "delivery_reserved") {
      throw new OrdisInboundLifecycleRefusalError(
        `dispatchReservedResponse: record ${record.deliveryId} is in state "${authoritative.state}" in the ledger — the AUTHORITATIVE claim is NOT active: REFUSED BEFORE the transport (E-BC04; NO blind resend)`,
      );
    }
    if (!authoritative.dispatchClaim) {
      throw new OrdisInboundLifecycleRefusalError(
        `dispatchReservedResponse: record ${record.deliveryId} carries NO exclusive dispatch claim in the ledger — REFUSED BEFORE the transport (E-BC04; fail closed)`,
      );
    }
    if (authoritative.kind !== "conversational_reply" || authoritative.correlationId !== eid) {
      throw new OrdisInboundLifecycleRefusalError(
        `dispatchReservedResponse: record ${record.deliveryId} is NOT correlated to the ORIGINAL event ${eid} (ledger kind "${authoritative.kind}", correlation "${authoritative.correlationId}") — REFUSED BEFORE the transport (E-BC04)`,
      );
    }
    if (authoritative.authorizedDestination !== record.authorizedDestination || authoritative.contentRef !== record.contentRef) {
      throw new OrdisInboundLifecycleRefusalError(
        `dispatchReservedResponse: record ${record.deliveryId} does NOT correspond to the authoritative ledger record (destination/content mismatch) — REFUSED BEFORE the transport (E-BC04; fail closed)`,
      );
    }
    const destination = record.authorizedDestination;
    const content = record.content;
    let dispatched = record;
    let observed: DeliveryObservation["observed"] = "in_flight";
    const transport = this.#opts.notificationTransport;
    if (transport) {
      try {
        // E-BC03: the transport call carries the DURABLE delivery identity
        // (the gateway wires it to the adapter gate — the gate verifies
        // the ledger's EXCLUSIVE dispatch claim BEFORE the send).
        const acceptance = await transport.sendMessage({ destination, text: content, deliveryId: record.deliveryId });
        if (acceptance && acceptance.accepted === true) {
          dispatched = ledger.dispatch(record.deliveryId, {
            kind: "lifecycle-notification-dispatch",
            ref: String(acceptance.transportRef),
            acceptedAt: acceptance.acceptedAt,
          });
          // A platform-API acceptance is NOT the user reading the message
          // (E-CF04): the record stays "sent", the observation "in_flight".
        } else {
          const why = "the transport refused the generated notification" + (acceptance?.error ? ": " + acceptance.error : "");
          dispatched = ledger.markUncertain(record.deliveryId, why);
          observed = "indeterminate";
        }
      } catch (err) {
        // E-BC03/E-BC04: the explicit-uncertainty resolution NEVER
        // overwrites a record already settled by another authoritative
        // path (the gate resolves the claim itself on a transport throw):
        // the CURRENT durable record is authoritative (NO smoothing;
        // NO blind resend).
        try {
          dispatched = ledger.markUncertain(record.deliveryId, "the transport send threw: " + String((err as Error)?.message ?? err));
          observed = "indeterminate";
        } catch {
          const current = ledger.get(record.deliveryId);
          dispatched = current ?? record;
          observed = dispatched.state === "delivery_uncertain" ? "indeterminate" : "in_flight";
        }
      }
    }
    this.#opts.audit?.({ op: "inbound", detail: `event ${eid}: dispatched reserved response ${dispatched.deliveryId} (state ${dispatched.state}) — lifecycle-generated (E-W04/E-RC03)` });
    return {
      schemaVersion: "generated-notification-v1",
      eventId: eid,
      record: dispatched,
      evidence: this.#replyEvidence(eid, dispatched, observed),
    };
  }

  /** The kind-appropriate reply evidence for a generated notification (a
   *  conversational reply NEVER synthesizes a mission/subscription identity
   *  — E-CF04; the CF-D04 correlation: correlationId == the source event). */
  #replyEvidence(eid: string, record: OutboundDeliveryRecord, observed: DeliveryObservation["observed"]): ChannelReplyEvidence {
    return {
      schemaVersion: "channel-reply-evidence-v1",
      kind: "conversational_reply",
      deliveryId: record.deliveryId,
      correlationId: record.correlationId,
      destinationRef: record.authorizedDestination,
      observed,
      ...(record.transportEvidence?.ref ? { transportEvidenceRef: record.transportEvidence.ref } : {}),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

  // --------------------------------------------------------------------------
  // lifecycleState — DERIVED from the durable facts (NOT a new machine)
  // --------------------------------------------------------------------------

  /** The lifecycle state DERIVED from the existing primitives:
   *  delivery observation (event log sibling records) > claim ladder
   *  (processing claim store) > durable event presence (event log) > the
   *  entry milestone. NO independent state machine (E-N04). */
  lifecycleState(eventId: string): InboundLifecycleState {
    const obs = this.#claims.deliveryFor(String(eventId));
    if (obs && obs.observed === "observed") return "delivery_observed";
    if (obs && obs.observed === "indeterminate") return "delivery_indeterminate";
    const claim = this.#claims.claimFor(String(eventId));
    if (claim) {
      if (claim.claimState === "response_persisted") return "response_persisted";
      // turn_started AND indeterminate both sit at the governed-turn
      // milestone; the uncertainty is a RECOVERY concern (E-CE08/E-CE09),
      // not a separate lifecycle state.
      if (claim.claimState === "turn_started" || claim.claimState === "indeterminate") return "governed_turn";
      return "processing_reserved";
    }
    if (this.#opts.eventLog.get(String(eventId)) !== null) return "persisted_deduplicated";
    // Entry milestone: authenticated inbound (frozen source kind "user"
    // through the verified binding) that is NOT durably persisted yet.
    return "authenticated";
  }

  // --------------------------------------------------------------------------
  // Post-restart recovery (E-CE08/E-CE09; automatic_resume FORBIDDEN)
  // --------------------------------------------------------------------------

  /** The post-restart recovery derivation for ONE event. The action is the
   *  FROZEN postRestartAction() output computed from the durable claim +
   *  the mission-admitted / response-persisted / send-evidence facts (the
   *  observer seam, else the wake ledger / claim store by value). The module
   *  NEVER executes the action: NO automatic resume, NO blind effect replay.
   *  READ-ONLY. */
  recoverPostRestart(eventId: string): PostRestartRecovery {
    const eid = String(eventId);
    const claim = this.#claims.claimFor(eid);
    const observer = this.#opts.recoveryObserver;
    const missionAdmitted = observer?.missionAdmitted !== undefined
      ? observer.missionAdmitted(eid) === true
      : this.#deriveMissionAdmitted(eid);
    const responsePersisted = observer?.responsePersisted !== undefined
      ? observer.responsePersisted(eid) === true
      : claim !== null && claim.claimState === "response_persisted";
    const sendEvidencePresent = observer?.sendEvidencePresent !== undefined
      ? observer.sendEvidencePresent(eid) === true
      : this.#claims.deliveryFor(eid)?.observed === "indeterminate";
    const action = postRestartAction(claim, missionAdmitted, responsePersisted, sendEvidencePresent);
    return {
      schemaVersion: "post-restart-recovery-v1",
      eventId: eid,
      action,
      claim,
      // automatic_resume FORBIDDEN: only revalidate_and_maybe_process EVER
      // permits processing, and even then only through the caller's explicit
      // decision + the same idempotent ingest path (E-CE07).
      mayProcess: action === "revalidate_and_maybe_process",
      evidence: { missionAdmitted, responsePersisted, sendEvidencePresent },
    };
  }

  /** Startup recovery sweep: every durable event in seq order => recovery
   *  records. READ-ONLY; the caller decides, never the module. */
  sweepPostRestart(): PostRestartRecovery[] {
    const out: PostRestartRecovery[] = [];
    for (const ev of this.#opts.eventLog.list()) {
      out.push(this.recoverPostRestart(ev.eventId));
    }
    return out;
  }

  /** Mission-admitted derivation BY VALUE from the EXISTING wake ledger
   *  (launch_reserved / b003_execution / outcome_recorded, or a committed
   *  authorized ACT). No ledger => conservative false (NOT admitted). */
  #deriveMissionAdmitted(eventId: string): boolean {
    const ledger = this.#opts.wakeLedger;
    if (!ledger) return false;
    for (const rec of ledger.list()) {
      if (rec.eventId !== eventId) continue;
      if (rec.state === "launch_reserved" || rec.state === "b003_execution" || rec.state === "outcome_recorded") return true;
      if (rec.state === "decision_committed" && rec.decision && rec.decision.kind === "ACT" && rec.decision.authorized === true) return true;
    }
    return false;
  }

  // --------------------------------------------------------------------------
  // stop() — TERMINAL, ownership conserved (E-CE12)
  // --------------------------------------------------------------------------

  /** Terminal shutdown. The claim store is durable per transition (nothing
   *  to reclaim); after stop() EVERY mutator refuses and a NEW instance
   *  owns the store (E-CE12: ownership conserved). Idempotent. */
  stop(): void {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#opts.audit?.({ op: "inbound", detail: "stop(): TERMINAL — ownership conserved (E-CE12); a NEW instance owns the store" });
  }

  get stopped(): boolean { return this.#stopped; }
}