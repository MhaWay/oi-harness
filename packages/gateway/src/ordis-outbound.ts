// SPEC-E001 / CONTRACT-FREEZE-E001 — Tranche E (Multichannel Integration) — S-C.
// OUTBOUND CORRELATION LAYER (amendments E-N06 + clarification E-CF04). NEW
// file; S-C owns it.
//
// REUSES the frozen Tranche E shared contracts (ordis-channel-runtime.ts,
// commit 0f4c653): OutboundKind, OutboundCorrelation,
// validateOutboundCorrelation — and the frozen delivery-state vocabulary
// NotificationDeliveryState (ordis-contracts.ts §9). NO new subsystem, NO
// independent message broker, NO second identity model: this module is a
// CORRELATED-RECORD LAYER over a durable ledger (the same store discipline as
// the sibling stores — atomicWrite, fail-closed loads) plus a pure planner.
//
// E-CF04 rules enforced here (the contract-freeze §5 distinction PREVAILS):
//   - a conversational reply correlates to the inbound event + the
//     runtime-verified destination and creates NO synthetic mission /
//     subscription;
//   - a supervision result correlates to the authenticated request + scoped
//     subject;
//   - a mission notification correlates to subscription + mission +
//     authoritative event;
//   - a cancellation correlates to the authorized request + effective outcome;
//   - a delivery retry correlates to the original delivery identity +
//     evidence (a retry WITHOUT evidence refuses — blind resend FORBIDDEN).
//
// Every delivery preserves: the original identity, the content or its durable
// reference, the authorized destination and the transport evidence. A
// PLATFORM-API ACCEPTANCE IS NOT THE USER READING THE MESSAGE: dispatch
// records the acceptance as transport evidence and moves the record to
// "sent"; "acknowledged" is reachable ONLY through the observation port with
// transport-correlated evidence (CF-D04 discipline).
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.

import * as fs from "node:fs";
import * as path from "node:path";
import crypto from "node:crypto";
import { atomicWrite } from "@o-harness/core";
import type { NotificationDeliveryState } from "@o-harness/core";
import { validateOutboundCorrelation } from "./ordis-channel-runtime.ts";
import type { OutboundCorrelation, OutboundKind } from "./ordis-channel-runtime.ts";

// ============================================================================
// Errors
// ============================================================================

export class OrdisOutboundError extends Error {}
export class OrdisOutboundRefusalError extends OrdisOutboundError {}
export class OrdisOutboundStoreError extends OrdisOutboundError {}
export class OrdisOutboundCorruptionError extends OrdisOutboundStoreError {}

const ORDIS_OUTBOUND_STORE_VERSION = 1;

function isObj(x: unknown): x is Record<string, any> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function nonEmpty(v: unknown, field: string): string {
  if (typeof v !== "string" || v.length === 0) {
    throw new OrdisOutboundRefusalError(`${field} must be a non-empty string`);
  }
  return v;
}

function shaRef(prefix: string, value: string, len = 32): string {
  return prefix + crypto.createHash("sha256").update(value, "utf8").digest("hex").slice(0, len);
}

// ============================================================================
// 1. Per-kind correlation inputs (E-CF04)
// ============================================================================

export interface SupervisionSubjectRef {
  kind: "agent" | "mission" | "objective";
  id: string;
}

interface CommonInput {
  /** The RUNTIME-verified destination (E-CE10: NEVER model-chosen). The
   *  adapter resolves it from its runtime registry; the planner only refuses
   *  an empty/absent value. */
  authorizedDestination: string;
  /** The message content (the ledger ALSO stores a durable reference). */
  content: string;
}

export interface ConversationalReplyCorrelationInput extends CommonInput {
  kind: "conversational_reply";
  /** The inbound event id — the ONLY correlation identity (no synthetic
   *  mission/subscription id is ever created). */
  inboundEventId: string;
}

export interface SupervisionResultCorrelationInput extends CommonInput {
  kind: "supervision_result";
  /** The authenticated request id. */
  authenticatedRequestId: string;
  /** The scoped subject (the result is scoped — never global context). */
  subject: SupervisionSubjectRef;
}

export interface MissionNotificationCorrelationInput extends CommonInput {
  kind: "mission_notification";
  subscriptionId: string;
  missionId: string;
  /** The authoritative event (a journal/ledger-derived event — never model
   *  memory). */
  authoritativeEventId: string;
}

export interface CancellationCorrelationInput extends CommonInput {
  kind: "cancellation";
  /** The authorized request id. */
  authorizedRequestId: string;
  /** The effective outcome (explicit — never smoothed). */
  effectiveOutcome: string;
}

export interface DeliveryRetryCorrelationInput extends CommonInput {
  kind: "delivery_retry";
  /** The original delivery identity (preserved — a retry NEVER mints a new
   *  unrelated identity). */
  originalDeliveryId: string;
  /** The evidence for the retry (a retry WITHOUT evidence refuses — blind
   *  resend FORBIDDEN; automatic_resume FORBIDDEN). */
  retryEvidence: string;
}

export type OutboundCorrelationInput =
  | ConversationalReplyCorrelationInput
  | SupervisionResultCorrelationInput
  | MissionNotificationCorrelationInput
  | CancellationCorrelationInput
  | DeliveryRetryCorrelationInput;

/** The planned correlation (everything EXCEPT the transport evidence, which
 *  only exists once the transport has accepted the dispatch). */
export interface OutboundPlannedCorrelation {
  schemaVersion: "outbound-planned-correlation-v1";
  kind: OutboundKind;
  /** Per-kind authoritative correlation identity (E-CF04):
   *  conversational_reply => the inbound event id;
   *  supervision_result => the authenticated request id;
   *  mission_notification => the canonical subscription+mission+event triple;
   *  cancellation => the authorized request id;
   *  delivery_retry => the original delivery id. */
  correlationId: string;
  authorizedDestination: string;
  /** The content's durable reference (the ledger stores the content itself;
   *  the reference is a deterministic content digest — never a synthetic
   *  mission/subscription identity). */
  contentRef: string;
  /** Additive per-kind correlation parts (NOT part of the frozen shape). */
  detail: Record<string, unknown>;
}

// ============================================================================
// 2. Pure planner — per-kind correlation rules (E-CF04 / E-N06)
// ============================================================================

/** Plan the authoritative correlation for ONE outbound delivery. FAILS CLOSED
 *  on every missing per-kind identity. A conversational reply NEVER carries
 *  mission/subscription correlation parts (structurally absent from its input
 *  shape; a runtime caller smuggling such fields is REFUSED). */
export function planOutboundCorrelation(input: OutboundCorrelationInput): OutboundPlannedCorrelation {
  if (!isObj(input)) throw new OrdisOutboundRefusalError("outbound: correlation input must be an object");
  const kind = input.kind;
  const authorizedDestination = nonEmpty(input.authorizedDestination, "authorizedDestination (runtime-determined, E-CE10)");
  const content = nonEmpty(input.content, "content");
  const contentRef = shaRef("content:sha256:", content);
  const detail: Record<string, unknown> = {};

  switch (kind) {
    case "conversational_reply": {
      // E-CF04: the reply correlates to the inbound event ONLY. A synthetic
      // mission/subscription identity is refused even if smuggled in.
      if ((input as Record<string, unknown>).missionId !== undefined || (input as Record<string, unknown>).subscriptionId !== undefined) {
        throw new OrdisOutboundRefusalError("outbound: a conversational reply creates NO synthetic mission/subscription id (E-CF04)");
      }
      const inboundEventId = nonEmpty((input as ConversationalReplyCorrelationInput).inboundEventId, "inboundEventId (conversational replies correlate to the inbound event — no synthetic ids)");
      if (/synthetic|placeholder/i.test(inboundEventId)) {
        throw new OrdisOutboundRefusalError("outbound: a conversational reply MUST NOT use a synthetic mission/subscription id (frozen validateOutboundCorrelation)");
      }
      detail.inboundEventId = inboundEventId;
      return { schemaVersion: "outbound-planned-correlation-v1", kind, correlationId: inboundEventId, authorizedDestination, contentRef, detail };
    }
    case "supervision_result": {
      const authenticatedRequestId = nonEmpty((input as SupervisionResultCorrelationInput).authenticatedRequestId, "authenticatedRequestId (supervision results correlate to the authenticated request)");
      const subject = (input as SupervisionResultCorrelationInput).subject;
      if (!isObj(subject) || !nonEmpty(subject.id, "subject.id")) {
        throw new OrdisOutboundRefusalError("outbound: supervision_result requires the scoped subject (kind + id)");
      }
      if (!["agent", "mission", "objective"].includes(String(subject.kind))) {
        throw new OrdisOutboundRefusalError("outbound: supervision subject kind must be agent|mission|objective (frozen vocabulary)");
      }
      detail.authenticatedRequestId = authenticatedRequestId;
      detail.subject = { kind: subject.kind, id: subject.id };
      return { schemaVersion: "outbound-planned-correlation-v1", kind, correlationId: authenticatedRequestId, authorizedDestination, contentRef, detail };
    }
    case "mission_notification": {
      const subscriptionId = nonEmpty((input as MissionNotificationCorrelationInput).subscriptionId, "subscriptionId");
      const missionId = nonEmpty((input as MissionNotificationCorrelationInput).missionId, "missionId");
      const authoritativeEventId = nonEmpty((input as MissionNotificationCorrelationInput).authoritativeEventId, "authoritativeEventId (a journal/ledger-derived event — never model memory)");
      detail.subscriptionId = subscriptionId;
      detail.missionId = missionId;
      detail.authoritativeEventId = authoritativeEventId;
      // Canonical, collision-free triple representation (runtime-derived).
      const correlationId = "sub:" + subscriptionId + "|mission:" + missionId + "|event:" + authoritativeEventId;
      return { schemaVersion: "outbound-planned-correlation-v1", kind, correlationId, authorizedDestination, contentRef, detail };
    }
    case "cancellation": {
      const authorizedRequestId = nonEmpty((input as CancellationCorrelationInput).authorizedRequestId, "authorizedRequestId (cancellations correlate to the authorized request)");
      const effectiveOutcome = nonEmpty((input as CancellationCorrelationInput).effectiveOutcome, "effectiveOutcome (explicit — never smoothed)");
      detail.authorizedRequestId = authorizedRequestId;
      detail.effectiveOutcome = effectiveOutcome;
      return { schemaVersion: "outbound-planned-correlation-v1", kind, correlationId: authorizedRequestId, authorizedDestination, contentRef, detail };
    }
    case "delivery_retry": {
      const originalDeliveryId = nonEmpty((input as DeliveryRetryCorrelationInput).originalDeliveryId, "originalDeliveryId (delivery retries correlate to the original delivery identity)");
      const retryEvidence = nonEmpty((input as DeliveryRetryCorrelationInput).retryEvidence, "retryEvidence (a retry WITHOUT evidence refuses — blind resend FORBIDDEN)");
      detail.originalDeliveryId = originalDeliveryId;
      detail.retryEvidence = retryEvidence;
      return { schemaVersion: "outbound-planned-correlation-v1", kind, correlationId: originalDeliveryId, authorizedDestination, contentRef, detail };
    }
    default:
      throw new OrdisOutboundRefusalError(`outbound: unknown kind "${String(kind)}" (the OutboundKind vocabulary is frozen)`);
  }
}

/** Materialize the FROZEN OutboundCorrelation (ordis-channel-runtime.ts) once
 *  the transport evidence exists, and run the frozen validator. The
 *  transportEvidence is the transport acceptance reference — a platform-API
 *  acceptance, explicitly NOT a user read (E-CF04). */
export function materializeOutboundCorrelation(
  plan: OutboundPlannedCorrelation,
  transportEvidenceRef: string,
): OutboundCorrelation {
  const evidence = nonEmpty(transportEvidenceRef, "transportEvidence (the transport acceptance reference — NOT a user read)");
  const correlation: OutboundCorrelation = {
    schemaVersion: "outbound-correlation-v1",
    kind: plan.kind,
    correlationId: plan.correlationId,
    authorizedDestination: plan.authorizedDestination,
    contentRef: plan.contentRef,
    transportEvidence: evidence,
  };
  const structural = validateOutboundCorrelation(correlation);
  if (structural !== null) throw new OrdisOutboundRefusalError("outbound: " + structural);
  return correlation;
}

// ============================================================================
// 3. Durable delivery ledger (the correlated record; NOT a broker)
// ============================================================================

/** The durable delivery record. The state vocabulary is the FROZEN
 *  NotificationDeliveryState (ordis-contracts.ts §9) — re-used, never
 *  redefined: event_received -> delivery_reserved -> sent -> acknowledged;
 *  any -> delivery_uncertain. */
export interface OutboundDeliveryRecord {
  schemaVersion: "outbound-delivery-record-v1";
  /** The durable correlated identity (stable across restarts AND retries). */
  deliveryId: string;
  state: NotificationDeliveryState;
  kind: OutboundKind;
  correlationId: string;
  authorizedDestination: string;
  contentRef: string;
  /** The content itself (the durable reference is contentRef; both are
   *  preserved — E-CF04). */
  content: string;
  /** Additive per-kind correlation parts (never part of the frozen shape). */
  detail: Record<string, unknown>;
  /** The transport acceptance (a platform-API acceptance — NOT a user read). */
  transportEvidence?: { kind: string; ref: string; acceptedAt: number };
  /** The acknowledgement evidence (transport-correlated — CF-D04: a string
   *  alone is NOT sufficient). */
  ackEvidence?: { kind: string; ref: string; correlatedTo: "sourceEventId" | "deliveryId" };
  createdAt: number;
  updatedAt: number;
}

/** The ACTUAL transport observation port (the same discipline as
 *  TransportObservationPort in ordis-collaboration.ts): an acknowledgement is
 *  reachable ONLY through an observed:true observation whose evidence is
 *  correlated to the delivery. */
export interface OutboundObservation {
  observed: boolean;
  evidence?: { kind: string; ref: string; correlatedTo: "sourceEventId" | "deliveryId" };
  reason?: string;
}

export interface OutboundObservationPort {
  observe(record: OutboundDeliveryRecord): OutboundObservation;
}

interface LedgerFile {
  version: number;
  savedAt: number;
  records: OutboundDeliveryRecord[];
}

export interface OutboundLedgerOptions {
  stateDir: string;
  now?: () => number;
  audit?: (decision: { op: string; detail: string }) => void;
  /** The observation port that authorizes "acknowledged". Absent => the
   *  acknowledge gate FAILS CLOSED (platform acceptance is not a user read). */
  transportObserver?: OutboundObservationPort;
}

export class OutboundCorrelationLedger {
  #stateDir: string;
  #storeFile: string;
  #opts: OutboundLedgerOptions;
  #records = new Map<string, OutboundDeliveryRecord>();
  #loaded = false;

  constructor(opts: OutboundLedgerOptions) {
    if (!opts || typeof opts.stateDir !== "string" || opts.stateDir.length === 0) {
      throw new OrdisOutboundStoreError("OutboundCorrelationLedger requires { stateDir }");
    }
    this.#stateDir = opts.stateDir;
    this.#storeFile = path.join(this.#stateDir, "ordis-outbound-deliveries.json");
    this.#opts = opts;
    fs.mkdirSync(this.#stateDir, { recursive: true, mode: 0o700 });
  }

  get storeFile(): string { return this.#storeFile; }

  load(): void {
    if (this.#loaded) return;
    this.#loaded = true;
    if (!fs.existsSync(this.#storeFile)) return;
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(this.#storeFile, "utf8"));
    } catch (err) {
      throw new OrdisOutboundCorruptionError(`outbound ledger unreadable (fail closed): ${String(err)}`);
    }
    if (!isObj(raw) || raw.version !== ORDIS_OUTBOUND_STORE_VERSION || !Array.isArray(raw.records)) {
      throw new OrdisOutboundCorruptionError("outbound ledger has an unsupported shape (fail closed)");
    }
    for (const r of raw.records as unknown[]) {
      if (!isObj(r) || typeof r.deliveryId !== "string" || !r.deliveryId) {
        throw new OrdisOutboundCorruptionError("outbound ledger record invalid (fail closed)");
      }
      this.#records.set(r.deliveryId as string, r as OutboundDeliveryRecord);
    }
  }

  #persist(): void {
    const file: LedgerFile = {
      version: ORDIS_OUTBOUND_STORE_VERSION,
      savedAt: this.#now(),
      records: [...this.#records.values()],
    };
    atomicWrite(this.#storeFile, JSON.stringify(file, null, 2), 0o600);
  }

  #now(): number { return this.#opts.now ? this.#opts.now() : Date.now(); }

  #require(deliveryId: string, op: string): OutboundDeliveryRecord {
    this.load();
    const r = this.#records.get(String(deliveryId));
    if (!r) throw new OrdisOutboundStoreError(`${op}: unknown deliveryId ${String(deliveryId)}`);
    return r;
  }

  /** Reserve a delivery: plan the correlation, persist the record in
   *  `delivery_reserved`. The deliveryId is derived from the correlated
   *  identity triple — the SAME input yields the SAME deliveryId (an
   *  idempotent re-reserve after a crash returns the existing record). */
  reserve(input: OutboundCorrelationInput): OutboundDeliveryRecord {
    const plan = planOutboundCorrelation(input);
    const now = this.#now();
    const deliveryId = "od-" + shaRef("", JSON.stringify([plan.kind, plan.correlationId, plan.authorizedDestination, plan.contentRef]), 24);
    this.load();
    const existing = this.#records.get(deliveryId);
    if (existing) return existing; // idempotent (stable identity — CF-D04 discipline)
    const record: OutboundDeliveryRecord = {
      schemaVersion: "outbound-delivery-record-v1",
      deliveryId,
      state: "delivery_reserved",
      kind: plan.kind,
      correlationId: plan.correlationId,
      authorizedDestination: plan.authorizedDestination,
      contentRef: plan.contentRef,
      content: input.content,
      detail: { ...plan.detail },
      createdAt: now,
      updatedAt: now,
    };
    this.#records.set(deliveryId, record);
    this.#persist();
    this.#opts.audit?.({ op: "outbound-reserve", detail: `reserved ${deliveryId} kind=${plan.kind} correlation=${plan.correlationId} destination=${plan.authorizedDestination}` });
    return record;
  }

  /** Record the transport acceptance: materialize the FROZEN
   *  OutboundCorrelation with the acceptance evidence (the frozen validator
   *  runs) and move the record to `sent`. DISCLOSURE: a platform-API
   *  acceptance is NOT the user reading the message — the state stays `sent`
   *  until the observation port reports correlated evidence. */
  dispatch(deliveryId: string, acceptance: { kind: string; ref: string; acceptedAt?: number }): OutboundDeliveryRecord {
    const r = this.#require(deliveryId, "dispatch");
    if (r.state !== "delivery_reserved") {
      throw new OrdisOutboundRefusalError(`dispatch: delivery ${deliveryId} is in state "${r.state}" — only delivery_reserved can be dispatched (no blind resend; automatic_resume FORBIDDEN)`);
    }
    const ref = nonEmpty(acceptance?.ref, "acceptance.ref (the transport acceptance reference)");
    const kindStr = nonEmpty(acceptance?.kind, "acceptance.kind");
    // Materialize + run the frozen validator BEFORE the state transition.
    materializeOutboundCorrelation(
      {
        schemaVersion: "outbound-planned-correlation-v1",
        kind: r.kind,
        correlationId: r.correlationId,
        authorizedDestination: r.authorizedDestination,
        contentRef: r.contentRef,
        detail: r.detail,
      },
      ref,
    );
    r.transportEvidence = { kind: kindStr, ref, acceptedAt: Number.isFinite(acceptance?.acceptedAt ?? NaN) ? acceptance!.acceptedAt! : this.#now() };
    r.state = "sent";
    r.updatedAt = this.#now();
    this.#persist();
    this.#opts.audit?.({ op: "outbound-dispatch", detail: `delivery ${deliveryId} transport-accepted (${kindStr}:${ref}) — platform acceptance, NOT a user read` });
    return r;
  }

  /** Acknowledge ONLY through the observation port with transport-correlated
   *  evidence (CF-D04: a correlated string alone is NOT sufficient). Without
   *  a port, or without an observed:true matching observation, this FAILS
   *  CLOSED — the record stays `sent`. */
  acknowledge(deliveryId: string): OutboundDeliveryRecord {
    const r = this.#require(deliveryId, "acknowledge");
    if (!this.#opts.transportObserver) {
      throw new OrdisOutboundRefusalError("acknowledge: the transport observation port is REQUIRED (a platform-API acceptance is NOT the user reading the message — fail closed without observation)");
    }
    if (r.state !== "sent") {
      throw new OrdisOutboundRefusalError(`acknowledge: delivery ${deliveryId} is in state "${r.state}" — only ` + '"sent" deliveries can be acknowledged');
    }
    const obs = this.#opts.transportObserver.observe(r);
    if (!obs || obs.observed !== true) {
      throw new OrdisOutboundRefusalError(`acknowledge: the transport observation did NOT observe the delivery (${obs?.reason ?? "no observation"})`);
    }
    const ev = obs.evidence;
    if (!ev || !ev.ref || !ev.kind) {
      throw new OrdisOutboundRefusalError("acknowledge: the observation evidence is incomplete (CF-D04: a string alone is NOT sufficient)");
    }
    if (ev.correlatedTo !== "deliveryId" && ev.correlatedTo !== "sourceEventId") {
      throw new OrdisOutboundRefusalError("acknowledge: the evidence MUST be correlated to the deliveryId or the sourceEventId (CF-D04)");
    }
    r.ackEvidence = { kind: ev.kind, ref: ev.ref, correlatedTo: ev.correlatedTo };
    r.state = "acknowledged";
    r.updatedAt = this.#now();
    this.#persist();
    this.#opts.audit?.({ op: "outbound-ack", detail: `delivery ${deliveryId} acknowledged via transport-correlated evidence (${ev.kind}:${ev.ref})` });
    return r;
  }

  /** Explicit uncertainty (the delivery state vocabulary's terminal-ambiguous
   *  state). NEVER a silent state: the reason is audited. */
  markUncertain(deliveryId: string, reason: string): OutboundDeliveryRecord {
    const r = this.#require(deliveryId, "markUncertain");
    const why = nonEmpty(reason, "reason (explicit uncertainty — never smoothed)");
    r.state = "delivery_uncertain";
    r.updatedAt = this.#now();
    this.#persist();
    this.#opts.audit?.({ op: "outbound-uncertain", detail: `delivery ${deliveryId} delivery_uncertain: ${why}` });
    return r;
  }

  /** A delivery retry: correlates to the ORIGINAL delivery identity and
   *  requires evidence (a retry WITHOUT evidence refuses — blind resend
   *  FORBIDDEN). The original record is PRESERVED untouched; the retry is a
   *  NEW correlated record whose correlationId IS the original delivery id. */
  retry(originalDeliveryId: string, input: { authorizedDestination: string; content: string; retryEvidence: string }): OutboundDeliveryRecord {
    const original = this.#require(originalDeliveryId, "retry");
    const retryInput: DeliveryRetryCorrelationInput = {
      kind: "delivery_retry",
      authorizedDestination: nonEmpty(input.authorizedDestination, "authorizedDestination (runtime-determined)"),
      content: nonEmpty(input.content, "content"),
      originalDeliveryId: original.deliveryId,
      retryEvidence: nonEmpty(input.retryEvidence, "retryEvidence (a retry WITHOUT evidence refuses — blind resend FORBIDDEN)"),
    };
    const record = this.reserve(retryInput);
    record.detail.originalDeliveryState = original.state;
    record.detail.originalCorrelationId = original.correlationId;
    this.#persist();
    return record;
  }

  get(deliveryId: string): OutboundDeliveryRecord | null {
    this.load();
    return this.#records.get(String(deliveryId)) ?? null;
  }

  /** All records, deterministic order: deliveryId. */
  list(): OutboundDeliveryRecord[] {
    this.load();
    return [...this.#records.values()].sort((a, b) => (a.deliveryId < b.deliveryId ? -1 : 1));
  }

  /** Whether a delivery with the given correlation identity carries transport
   *  evidence (used by the adapter's recovery: sendEvidencePresent). */
  hasTransportEvidenceForCorrelation(correlationId: string): boolean {
    this.load();
    for (const r of this.#records.values()) {
      if (r.correlationId === String(correlationId) && !!r.transportEvidence) return true;
    }
    return false;
  }
}