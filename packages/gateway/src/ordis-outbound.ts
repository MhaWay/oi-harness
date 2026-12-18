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
// E-W04 / E-W05 (Tranche E rework): the correlation derives from REAL
// authoritative sources (OutboundAuthoritativeSources — fail-closed per kind
// when wired: reply => persisted inbound event + its binding principal;
// supervision => authenticated request + scoped subject; mission
// notification => current subscription + authoritative journal event;
// cancellation => authorized request + effective outcome; retry => the
// original delivery + STRUCTURED/CORRELATED evidence). Dispatch carries an
// EXCLUSIVE + DURABLE claim acquired at reserve (a concurrent second caller
// is refused BEFORE reaching the transport); a delivery_reserved record at
// load has an unverifiable outcome and recovers as delivery_uncertain
// (explicit — NEVER a blind resend).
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
// E-W05 — STRUCTURED RETRY EVIDENCE (a bare string is NOT sufficient)
// ============================================================================

/** The frozen retry-evidence source vocabulary. */
export const RETRY_EVIDENCE_SOURCES: readonly string[] = ["journal", "transport", "observation"];

/** Structured retry evidence: a retry is authorized ONLY by evidence that
 *  is structured AND correlated to the original delivery (E-W05). */
export interface StructuredRetryEvidence {
  /** The evidence kind (non-empty). */
  kind: string;
  /** The evidence source — FROZEN vocabulary: journal | transport |
   *  observation. */
  source: string;
  /** The evidence reference (non-empty; e.g. a journal seq / transport ref). */
  ref: string;
  /** When present it MUST equal the original delivery id (correlated
   *  evidence — enforced where the original identity is known). */
  correlatedToDeliveryId?: string;
}

/** Parse retry evidence into the structured form. Accepts:
 *  (a) the structured object { kind, source, ref, correlatedToDeliveryId? };
 *  (b) a string with the frozen grammar "<kind>:<source>:<ref>" where the
 *      source is in the frozen vocabulary and every part is non-empty.
 *  A bare/unstructured string REFUSES (E-W05: the mere presence of a
 *  retryEvidence string does NOT authorize a retry — blind resend
 *  FORBIDDEN). */
export function parseRetryEvidence(value: unknown): StructuredRetryEvidence {
  if (isObj(value)) {
    const kind = nonEmpty(value.kind, "retryEvidence.kind");
    const source = nonEmpty(value.source, "retryEvidence.source");
    const ref = nonEmpty(value.ref, "retryEvidence.ref");
    if (!RETRY_EVIDENCE_SOURCES.includes(source)) {
      throw new OrdisOutboundRefusalError(`retryEvidence.source must be one of ${RETRY_EVIDENCE_SOURCES.join("|")} (frozen vocabulary — E-W05: structured evidence required)`);
    }
    const out: StructuredRetryEvidence = { kind, source, ref };
    if (value.correlatedToDeliveryId !== undefined) {
      out.correlatedToDeliveryId = nonEmpty(value.correlatedToDeliveryId, "retryEvidence.correlatedToDeliveryId");
    }
    return out;
  }
  if (typeof value !== "string" || value.length === 0) {
    throw new OrdisOutboundRefusalError("retryEvidence (a retry WITHOUT evidence refuses — blind resend FORBIDDEN; automatic_resume FORBIDDEN)");
  }
  const parts = value.split(":").map((p) => p.trim()).filter((p) => p.length > 0);
  if (parts.length < 3) {
    throw new OrdisOutboundRefusalError(`retryEvidence "${value}" is NOT structured (E-W05: a bare string is NOT sufficient — the frozen grammar "<kind>:<source>:<ref>" with a source in ${RETRY_EVIDENCE_SOURCES.join("|")} is required)`);
  }
  const kind = parts[0];
  const source = parts[1];
  const ref = parts.slice(2).join(":");
  if (!RETRY_EVIDENCE_SOURCES.includes(source)) {
    throw new OrdisOutboundRefusalError(`retryEvidence "${value}": the source "${source}" is OUTSIDE the frozen vocabulary (${RETRY_EVIDENCE_SOURCES.join("|")}) — E-W05: structured/correlated evidence required`);
  }
  return { kind, source, ref };
}

// ============================================================================
// E-W04 — AUTHORITATIVE RELATIONSHIP SOURCES (correlation derives from
// REAL sources, never caller-claimed strings)
// ============================================================================

/** The authoritative source ports the outbound correlation derives the
 *  relationship among the per-kind identities FROM (E-W04). The operational
 *  composition wires them over the REAL host sources (the durable event log,
 *  the host-side binding resolution, the supervision / subscription /
 *  journal verifiers). Absent => the source verification is not performed
 *  (component mode — the adapter-built ledger stays usable); present =>
 *  EVERY kind is enforced fail-closed (an INCOMPLETE wiring refuses). */
export interface OutboundAuthoritativeSources {
  /** The durable inbound event log (the real PresenceEventLog satisfies
   *  this structurally). Reply => the PERSISTED inbound event. */
  eventLog: { get(eventId: string): { origin?: { principalId?: string } } | null };
  /** The host-resolved VERIFIED binding principal for a runtime-resolved
   *  destination ref (the binding store BY VALUE). null => unresolvable /
   *  unverified (fail closed). */
  principalForDestination: (destinationRef: string) => string | null;
  /** Supervision => the authenticated request + the scoped subject. */
  verifySupervisionRequest?: (authenticatedRequestId: string, subject: SupervisionSubjectRef) => boolean;
  /** Mission notification => the CURRENT subscription. E-BC02: when an
   *  authorizedDestination is presented, the JOINT correlation also
   *  requires the subscription's OWN persisted destination binding to
   *  exist, equal the destination and carry the SAME principal (a
   *  destination that is NOT the subscription's authorized one refuses
   *  — the first-available-channel migration is FORBIDDEN). */
  verifyMissionSubscription?: (subscriptionId: string, missionId: string, authorizedDestination?: string) => boolean;
  /** Mission notification => the authoritative journal event. E-BC02:
   *  when the anchored mission is presented, the event MUST belong to
   *  the SAME mission (a valid subscription + a valid terminal event of
   *  ANOTHER mission prove NOTHING together). */
  verifyAuthoritativeEvent?: (authoritativeEventId: string, expectedMissionId?: string) => boolean;
  /** Cancellation => the authorized request + the effective outcome.
   *  E-BC02-R: the ledger ALSO presents the delivery's authorized
   *  destination + its host-resolved VERIFIED principal — the
   *  CONFIRMED request MUST correlate to BOTH (the confirmedBy string
   *  ALONE proves NOTHING; an uncorrelated cancellation delivery
   *  REFUSES — fail closed). */
  verifyAuthorizedCancellation?: (authorizedRequestId: string, effectiveOutcome: string, authorizedDestination?: string, authorizedPrincipal?: string) => boolean;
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
  /** Additive (WA-BC03 — outbound payload authority): the AUTHORIZED
   *  TEMPLATE surface carried BY the claim. When present at reserve, the
   *  durable claim authorizes the template payload (the official Cloud API
   *  template grammar — a STRUCTURAL shape; the shared layer NEVER imports
   *  plugin types) and the transport gate cross-checks EVERY presented
   *  template against it: a datum the claim does NOT authorize NEVER
   *  reaches the transport. ABSENT => unchanged behavior (NO template is
   *  authorized for the claim). */
  authorizedTemplate?: { name: string; language: { code: string }; components?: Array<{ type: string; parameters?: Array<{ type: string; text?: string }> }> };
  /** Additive (WA-BC03): the AUTHORIZED media surface reference carried BY
   *  the claim (the SAME cross-check discipline: a presented mediaRef that
   *  the claim does NOT authorize NEVER reaches the transport — conservative
   *  refusal). ABSENT => NO media reference is authorized. */
  authorizedMediaRef?: string;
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
   *  resend FORBIDDEN; automatic_resume FORBIDDEN). E-W05: a bare string
   *  is NOT sufficient — the evidence must be STRUCTURED (the frozen
   *  grammar "<kind>:<source>:<ref>") or the structured object below. */
  retryEvidence: string | StructuredRetryEvidence;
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
      const retryEvidenceRaw = (input as DeliveryRetryCorrelationInput).retryEvidence;
      if (retryEvidenceRaw === undefined || retryEvidenceRaw === null || (typeof retryEvidenceRaw === "string" && retryEvidenceRaw.length === 0)) {
        throw new OrdisOutboundRefusalError("retryEvidence (a retry WITHOUT evidence refuses — blind resend FORBIDDEN; automatic_resume FORBIDDEN)");
      }
      // E-W05: a bare string is NOT sufficient — the evidence parses into
      // the structured/correlated form (frozen grammar or object).
      const retryEvidenceParsed = parseRetryEvidence(retryEvidenceRaw);
      detail.originalDeliveryId = originalDeliveryId;
      detail.retryEvidence = retryEvidenceRaw;
      detail.retryEvidenceParsed = retryEvidenceParsed;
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

/** An INDEPENDENT + IMMUTABLE snapshot of an authorized payload surface
 *  (WA-BC03-R): a DEEP clone that NEVER shares a reference with the
 *  caller's object, DEEP-FROZEN so NO mutation through ANY returned
 *  reference can reach the durable authority. The record surfaces are pure
 *  JSON data — the JSON round-trip is the deep-copy mechanism. */
function immutableSnapshot(value: unknown): unknown {
  const clone = JSON.parse(JSON.stringify(value ?? null));
  const freezeDeep = (v: unknown): unknown => {
    if (typeof v !== "object" || v === null) return v;
    if (Array.isArray(v)) {
      for (const item of v) freezeDeep(item);
      return Object.freeze(v);
    }
    for (const k of Object.keys(v as Record<string, unknown>)) freezeDeep((v as Record<string, unknown>)[k]);
    return Object.freeze(v);
  };
  return freezeDeep(clone);
}

/** The ledger's OWN deep copy of a record: every reference handed to a
 *  caller is INDEPENDENT of the internal record — NO authority mutation
 *  through references returned from the ledger (WA-BC03-R). */
function detachedRecord(record: OutboundDeliveryRecord): OutboundDeliveryRecord {
  return JSON.parse(JSON.stringify(record)) as OutboundDeliveryRecord;
}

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
  /** E-W05: the EXCLUSIVE + DURABLE dispatch claim — acquired at reserve
   *  (durable BEFORE the transport send), resolved at dispatch /
   *  markUncertain. A delivery_reserved record AT LOAD has an unverifiable
   *  outcome: recovery marks it delivery_uncertain (explicit — NEVER a
   *  blind resend). */
  dispatchClaim?: { claimToken: string; claimedAt: number };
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
  /** E-W04: the authoritative relationship sources (absent => component
   *  mode, no source verification; present => enforced fail-closed per
   *  kind — an incomplete wiring refuses). */
  authoritativeSources?: OutboundAuthoritativeSources;
  /** E-RC05: the AUTHORITATIVE verifier of the previous delivery outcome —
   *  REQUIRED for ANY operational retry. Absent => EVERY retry REFUSES
   *  (unverifiable_retry REFUSE; conservative_refusal AUTHORIZED — a
   *  blind resend is NEVER authorized by a structured evidence grammar
   *  alone). The gateway composition does NOT wire a verifier => the
   *  operational retry is DISABLED (conservative). */
  retryOutcomeVerifier?: (originalDeliveryId: string) => boolean;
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
    // E-W05 crash recovery: a delivery_reserved record AT LOAD has an
    // UNVERIFIABLE transport outcome — an interrupted dispatch claim
    // without an acceptance, or a legacy record that never passed the
    // exclusive claim gate. Such records become EXPLICITLY
    // delivery_uncertain (NEVER blind-resent: automatic_resume FORBIDDEN;
    // recovery only DERIVES — the caller decides).
    let recovered = 0;
    for (const r of this.#records.values()) {
      if (r.state !== "delivery_reserved") continue;
      const why = r.dispatchClaim
        ? "an interrupted dispatch claim WITHOUT a transport acceptance (crash recovery — E-W05: explicit uncertainty, NEVER a blind resend)"
        : "a delivery_reserved record WITHOUT the exclusive dispatch claim (legacy/unverifiable outcome — E-W05 fail closed)";
      r.state = "delivery_uncertain";
      r.detail = { ...(isObj(r.detail) ? r.detail : {}), recoveryUncertain: why };
      r.updatedAt = this.#now();
      recovered += 1;
      this.#opts.audit?.({ op: "outbound-recovery", detail: `delivery ${r.deliveryId}: ${why}` });
    }
    if (recovered > 0) this.#persist();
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

  /** Reserve a delivery: plan the correlation, verify the authoritative
   *  relationship (E-W04), and persist the record in `delivery_reserved`
   *  WITH the exclusive dispatch claim (E-W05). The deliveryId is derived
   *  from the correlated identity triple — the SAME input yields the SAME
   *  deliveryId. A second reserve over a LIVE claim REFUSES (two concurrent
   *  calls must NOT both reach the transport); a completed/uncertain
   *  record is returned as-is (NO blind resend). */
  reserve(input: OutboundCorrelationInput): OutboundDeliveryRecord {
    const plan = planOutboundCorrelation(input);
    const now = this.#now();
    const deliveryId = "od-" + shaRef("", JSON.stringify([plan.kind, plan.correlationId, plan.authorizedDestination, plan.contentRef]), 24);
    this.load();
    // E-W04: a delivery_retry derives its relationship from the ledger's
    // OWN durable records — the original delivery MUST exist and be in the
    // explicit-uncertain state (a retry of a delivered delivery is a blind
    // resend — FORBIDDEN; a claimed/reserved original carries an in-flight
    // dispatch — refuse, wait for the outcome or the recovery).
    if (plan.kind === "delivery_retry") {
      const originalId = String(plan.detail.originalDeliveryId);
      const original = this.#records.get(originalId);
      if (!original) {
        throw new OrdisOutboundRefusalError(`reserve: the delivery_retry original ${originalId} is UNKNOWN — a retry correlates to an EXISTING original delivery identity (E-W04: original delivery + verified evidence)`);
      }
      if (original.state !== "delivery_uncertain") {
        throw new OrdisOutboundRefusalError(`reserve: the delivery_retry original ${originalId} is in state "${original.state}" — a retry is authorized ONLY from delivery_uncertain (a delivered delivery is NEVER blind-resent; a claimed/reserved original carries an in-flight dispatch — E-W05)`);
      }
      // E-RC05: the self-verification above is NECESSARY but NOT
      // SUFFICIENT — a retry ALSO requires an AUTHORITATIVE verifier of
      // the previous outcome, WIRED and CONFIRMING. Absent / not
      // confirming => the retry REFUSES (unverifiable_retry REFUSE;
      // conservative_refusal AUTHORIZED — a blind resend is NEVER
      // authorized by a structured grammar alone; the frozen evidence
      // grammar is unchanged — the refusal is additive).
      const outcomeVerifier = this.#opts.retryOutcomeVerifier;
      if (typeof outcomeVerifier !== "function" || outcomeVerifier(original.deliveryId) !== true) {
        throw new OrdisOutboundRefusalError(`reserve: retry REFUSED — no authoritative verifier of the previous outcome is wired (unverifiable_retry REFUSE; conservative_refusal AUTHORIZED — a blind resend is NEVER authorized by a structured grammar alone)`);
      }
    }
    // E-W04: the authoritative relationship verification (fail-closed per
    // kind when the sources are wired).
    this.#verifyAuthoritativeSources(plan);
    const existing = this.#records.get(deliveryId);
    if (existing) {
      // E-W05: the EXCLUSIVE dispatch claim — a LIVE claim means the
      // dispatch is in-flight; a concurrent second caller REFUSES before it
      // can reach the transport (the bare idempotent re-reserve WAS the
      // window where two calls both reached the transport).
      if (existing.state === "delivery_reserved" && existing.dispatchClaim) {
        throw new OrdisOutboundRefusalError(`reserve: delivery ${deliveryId} carries a LIVE exclusive dispatch claim — a concurrent dispatch REFUSES (E-W05: the claim is EXCLUSIVE + DURABLE BEFORE the transport send; two concurrent calls must NOT both reach the transport with the same delivery_reserved)`);
      }
      // WA-BC03-R: the caller receives an INDEPENDENT copy (stable
      // identity — CF-D04 discipline).
      return detachedRecord(existing); // idempotent
    }
    const record: OutboundDeliveryRecord = {
      schemaVersion: "outbound-delivery-record-v1",
      deliveryId,
      state: "delivery_reserved",
      kind: plan.kind,
      correlationId: plan.correlationId,
      authorizedDestination: plan.authorizedDestination,
      contentRef: plan.contentRef,
      content: input.content,
      // Additive (WA-BC03 / WA-BC03-R): the claim BINDS the authorized
      // template / media surfaces the caller bound at reserve (the
      // transport gate cross-checks the presented payload against them — a
      // datum the claim does NOT authorize NEVER reaches the transport).
      // The template is stored as an INDEPENDENT + IMMUTABLE SNAPSHOT (a
      // deep clone, deep-frozen): NO authority mutation through the
      // caller's reference EVER reaches the durable claim. ABSENT =>
      // BIT-IDENTICAL record shape (the existing callers are UNAFFECTED).
      detail: {
        ...plan.detail,
        ...((input as CommonInput).authorizedTemplate !== undefined ? { authorizedTemplate: immutableSnapshot((input as CommonInput).authorizedTemplate) } : {}),
        ...((input as CommonInput).authorizedMediaRef !== undefined ? { authorizedMediaRef: String((input as CommonInput).authorizedMediaRef) } : {}),
      },
      // E-W05: the EXCLUSIVE + DURABLE dispatch claim is acquired at
      // reserve — persisted BEFORE the transport send.
      dispatchClaim: { claimToken: crypto.randomUUID(), claimedAt: now },
      createdAt: now,
      updatedAt: now,
    };
    this.#records.set(deliveryId, record);
    try {
      this.#persist();
    } catch (err) {
      // WA-BC03-R: a FAILED reservation leaves NO usable claim — the
      // in-memory insertion is ROLLED BACK (a claim that was NOT durably
      // persisted can NEVER be consumed by the gate; fail closed).
      this.#records.delete(deliveryId);
      const reason = String((err as Error)?.message ?? err);
      this.#opts.audit?.({ op: "outbound-reserve-rollback", detail: `reserved ${deliveryId}: the reservation write FAILED — the claim is ROLLED BACK (NO usable claim for the gate — fail closed): ${reason}` });
      throw new OrdisOutboundStoreError(`reserve: the reservation write FAILED — delivery ${deliveryId} is NOT durably reserved; the claim is ROLLED BACK (NO usable claim for the gate — fail closed): ${reason}`);
    }
    this.#opts.audit?.({ op: "outbound-reserve", detail: `reserved ${deliveryId} kind=${plan.kind} correlation=${plan.correlationId} destination=${plan.authorizedDestination} (exclusive dispatch claim acquired — E-W05)` });
    // WA-BC03-R: the caller receives an INDEPENDENT copy — NO authority
    // mutation through references returned from the ledger.
    return detachedRecord(record);
  }

  /** E-W04: the fail-closed per-kind authoritative source verification.
   *  Absent wiring => component mode (no verification — the adapter-built
   *  ledger stays usable); present wiring => EVERY kind derives its
   *  relationship from the REAL sources (an incomplete wiring refuses). */
  #verifyAuthoritativeSources(plan: OutboundPlannedCorrelation): void {
    const sources = this.#opts.authoritativeSources;
    if (!sources) return;
    const refuse = (msg: string): never => {
      this.#opts.audit?.({ op: "outbound-source-refusal", detail: `${plan.kind}: ${msg}` });
      throw new OrdisOutboundRefusalError(`reserve: ${msg} (E-W04: the correlation must derive from REAL sources — fail closed)`);
    };
    switch (plan.kind) {
      case "conversational_reply": {
        if (typeof sources.eventLog?.get !== "function" || typeof sources.principalForDestination !== "function") {
          refuse("the authoritativeSources wiring is INCOMPLETE (eventLog + principalForDestination required)");
        }
        const inboundEventId = String(plan.detail.inboundEventId);
        const event = sources.eventLog.get(inboundEventId);
        if (!event) {
          refuse(`the inbound event ${inboundEventId} is NOT durably persisted — a reply correlates to the PERSISTED inbound event + its binding`);
        }
        const eventPrincipal = event ? event.origin?.principalId : undefined;
        if (!eventPrincipal) {
          refuse(`the persisted event ${inboundEventId} carries NO principal origin — fail closed`);
        }
        const destPrincipal = sources.principalForDestination(plan.authorizedDestination);
        if (!destPrincipal) {
          refuse(`the destination "${plan.authorizedDestination}" has NO host-resolved VERIFIED principal`);
        }
        if (destPrincipal !== eventPrincipal) {
          refuse(`the destination conversation is registered for principal "${destPrincipal}", NOT the reply's principal "${eventPrincipal}" — a conversation registered for principal B must NOT receive the reply to principal A's event`);
        }
        break;
      }
      case "supervision_result": {
        if (typeof sources.verifySupervisionRequest !== "function") {
          refuse("the authoritative source for supervision_result (verifySupervisionRequest) is NOT wired");
        }
        if (sources.verifySupervisionRequest(String(plan.detail.authenticatedRequestId), plan.detail.subject as SupervisionSubjectRef) !== true) {
          refuse(`the authenticated request ${String(plan.detail.authenticatedRequestId)} + the scoped subject could NOT be verified`);
        }
        break;
      }
      case "mission_notification": {
        if (typeof sources.verifyMissionSubscription !== "function" || typeof sources.verifyAuthoritativeEvent !== "function") {
          refuse("the authoritative sources for mission_notification (verifyMissionSubscription + verifyAuthoritativeEvent) are NOT wired");
        }
        // E-BC02: the JOINT correlation — subscription + mission + event
        // + destination are verified TOGETHER (the destination presented
        // at reserve MUST be the subscription's authorized destination;
        // the event MUST belong to the SAME mission).
        if (sources.verifyMissionSubscription(String(plan.detail.subscriptionId), String(plan.detail.missionId), String(plan.authorizedDestination ?? "")) !== true) {
          refuse(`the subscription ${String(plan.detail.subscriptionId)} is NOT current for mission ${String(plan.detail.missionId)} (or its AUTHORIZED destination binding does NOT match ${String(plan.authorizedDestination ?? "")})`);
        }
        if (sources.verifyAuthoritativeEvent(String(plan.detail.authoritativeEventId), String(plan.detail.missionId)) !== true) {
          refuse(`the authoritative event ${String(plan.detail.authoritativeEventId)} is NOT in the authoritative journal for mission ${String(plan.detail.missionId)}`);
        }
        break;
      }
      case "cancellation": {
        if (typeof sources.verifyAuthorizedCancellation !== "function") {
          refuse("the authoritative source for cancellation (verifyAuthorizedCancellation) is NOT wired");
        }
        // E-BC02-R: the CONFIRMED cancellation request MUST be
        // CORRELATED to the PRINCIPAL + the AUTHORIZED DESTINATION of
        // the delivery: the destination MUST resolve to a host-verified
        // principal (the confirmedBy string ALONE proves NOTHING); an
        // unresolvable destination REFUSES (fail closed —
        // unverifiable_cancellation_delivery REFUSE).
        if (typeof sources.principalForDestination !== "function") {
          refuse("the host destination-principal resolution (principalForDestination) is NOT wired — the cancellation CANNOT be correlated to principal + authorized destination (E-BC02-R; fail closed)");
        }
        const cancelDestPrincipal = sources.principalForDestination(String(plan.authorizedDestination ?? ""));
        if (!cancelDestPrincipal) {
          refuse(`the authorized destination "${String(plan.authorizedDestination ?? "")}" has NO host-resolved VERIFIED principal — the cancellation cannot be correlated (E-BC02-R; fail closed)`);
        }
        if (sources.verifyAuthorizedCancellation(String(plan.detail.authorizedRequestId), String(plan.detail.effectiveOutcome), String(plan.authorizedDestination ?? ""), String(cancelDestPrincipal)) !== true) {
          refuse(`the cancellation request ${String(plan.detail.authorizedRequestId)} + the effective outcome could NOT be verified`);
        }
        break;
      }
      case "delivery_retry":
        // The ledger's OWN durable records are the authoritative source for
        // the original delivery (verified in reserve() above).
        break;
    }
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
    // E-W05: the EXCLUSIVE dispatch claim is REQUIRED — acquired at
    // reserve, durable BEFORE the HTTP send. A reserved record WITHOUT a
    // claim never passed the claim gate (legacy/corrupted): fail closed.
    if (!r.dispatchClaim) {
      throw new OrdisOutboundRefusalError(`dispatch: delivery ${deliveryId} carries NO exclusive dispatch claim (E-W05: the claim is acquired at reserve — DURABLE BEFORE the transport send; fail closed)`);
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
    // E-BC03-R2: the PRIOR state is CAPTURED BEFORE the mutation — a
    // FAILED settlement write is NEVER a durable settlement: the
    // in-memory state is ROLLED BACK (the record NEVER leaves
    // delivery_reserved + the claim is KEPT on an unwritten state —
    // premature_ownership_release FORBIDDEN).
    const priorState = r.state;
    const priorClaim = r.dispatchClaim;
    const priorEvidence = r.transportEvidence;
    const priorUpdatedAt = r.updatedAt;
    r.transportEvidence = { kind: kindStr, ref, acceptedAt: Number.isFinite(acceptance?.acceptedAt ?? NaN) ? acceptance!.acceptedAt! : this.#now() };
    r.state = "sent";
    r.updatedAt = this.#now();
    // E-W05: the exclusive dispatch claim is RESOLVED at the transport
    // acceptance (never left dangling) — ONLY once the write is DURABLE.
    delete r.dispatchClaim;
    try {
      this.#persist();
    } catch (err) {
      // E-BC03-R2: the settlement write FAILED — ROLL BACK the
      // in-memory state (the prior state + the LIVE claim are restored;
      // the transport evidence is NOT settled on an unwritten state)
      // and PROPAGATE the failure: the ownership is CONSERVED (the
      // exclusivity marker stays until a DURABLE settlement or the
      // explicit uncertainty).
      r.state = priorState;
      r.dispatchClaim = priorClaim;
      if (priorEvidence === undefined) delete r.transportEvidence;
      else r.transportEvidence = priorEvidence;
      r.updatedAt = priorUpdatedAt;
      this.#opts.audit?.({ op: "outbound-dispatch-rollback", detail: `delivery ${deliveryId}: the settlement write FAILED — the in-memory state is ROLLED BACK (NOT a durable settlement): ${String((err as Error)?.message ?? err)}` });
      throw new OrdisOutboundStoreError(`dispatch: the settlement write FAILED — delivery ${deliveryId} is NOT durably settled; the in-memory state is ROLLED BACK (the claim is KEPT — premature ownership release FORBIDDEN): ${String((err as Error)?.message ?? err)}`);
    }
    this.#opts.audit?.({ op: "outbound-dispatch", detail: `delivery ${deliveryId} transport-accepted (${kindStr}:${ref}) — platform acceptance, NOT a user read` });
    // WA-BC03-R: the caller receives an INDEPENDENT copy — NO authority
    // mutation through references returned from the ledger.
    return detachedRecord(r);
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
    // WA-BC03-R: the caller receives an INDEPENDENT copy — NO authority
    // mutation through references returned from the ledger.
    return detachedRecord(r);
  }

  /** Explicit uncertainty (the delivery state vocabulary's terminal-ambiguous
   *  state). NEVER a silent state: the reason is audited. */
  markUncertain(deliveryId: string, reason: string): OutboundDeliveryRecord {
    const r = this.#require(deliveryId, "markUncertain");
    const why = nonEmpty(reason, "reason (explicit uncertainty — never smoothed)");
    // E-BC03-R2: the PRIOR state is CAPTURED — a FAILED write is NEVER
    // an explicit-uncertainty settlement on disk: ROLL BACK on failure.
    const priorState = r.state;
    const priorClaim = r.dispatchClaim;
    const priorUpdatedAt = r.updatedAt;
    r.state = "delivery_uncertain";
    // E-W05: the outcome is explicitly recorded — the dispatch claim is
    // RESOLVED (never left dangling) — ONLY once the write is DURABLE.
    delete r.dispatchClaim;
    r.updatedAt = this.#now();
    try {
      this.#persist();
    } catch (err) {
      // E-BC03-R2: ROLL BACK — the record NEVER leaves its prior state
      // on an unwritten outcome (the ownership is CONSERVED).
      r.state = priorState;
      r.dispatchClaim = priorClaim;
      r.updatedAt = priorUpdatedAt;
      this.#opts.audit?.({ op: "outbound-uncertain-rollback", detail: `delivery ${deliveryId}: the uncertainty write FAILED — the in-memory state is ROLLED BACK: ${String((err as Error)?.message ?? err)}` });
      throw new OrdisOutboundStoreError(`markUncertain: the write FAILED — delivery ${deliveryId} is NOT durably recorded; the in-memory state is ROLLED BACK (the claim is KEPT): ${String((err as Error)?.message ?? err)}`);
    }
    this.#opts.audit?.({ op: "outbound-uncertain", detail: `delivery ${deliveryId} delivery_uncertain: ${why}` });
    // WA-BC03-R: the caller receives an INDEPENDENT copy — NO authority
    // mutation through references returned from the ledger.
    return detachedRecord(r);
  }

  /** A delivery retry: correlates to the ORIGINAL delivery identity and
   *  requires evidence (a retry WITHOUT evidence refuses — blind resend
   *  FORBIDDEN). The original record is PRESERVED untouched; the retry is a
   *  NEW correlated record whose correlationId IS the original delivery id. */
  retry(originalDeliveryId: string, input: { authorizedDestination: string; content: string; retryEvidence: string | StructuredRetryEvidence }): OutboundDeliveryRecord {
    const original = this.#require(originalDeliveryId, "retry");
    const retryInput: DeliveryRetryCorrelationInput = {
      kind: "delivery_retry",
      authorizedDestination: nonEmpty(input.authorizedDestination, "authorizedDestination (runtime-determined)"),
      content: nonEmpty(input.content, "content"),
      originalDeliveryId: original.deliveryId,
      // E-W05: the evidence validation (structured/correlated) runs in the
      // planner — a retry WITHOUT structured evidence refuses there
      // (blind resend FORBIDDEN).
      retryEvidence: input.retryEvidence,
    };
    const record = this.reserve(retryInput);
    // WA-BC03-R: the retry correlation detail is attached to the INTERNAL
    // record through the ledger's OWN mutation path (with a rollback on a
    // persistence failure) — the record returned by reserve() is an
    // INDEPENDENT copy (mutating it would NEVER reach the durable record).
    this.#attachRetryDetail(record.deliveryId, original);
    return this.get(record.deliveryId) ?? record;
  }

  /** Attach the retry correlation detail to the INTERNAL record (the
   *  ledger's OWN mutation path) + persist with a rollback on failure
   *  (WA-BC03-R). */
  #attachRetryDetail(deliveryId: string, original: OutboundDeliveryRecord): void {
    const r = this.#require(deliveryId, "retry");
    const priorDetail = r.detail;
    r.detail = { ...r.detail, originalDeliveryState: original.state, originalCorrelationId: original.correlationId };
    try {
      this.#persist();
    } catch (err) {
      r.detail = priorDetail;
      throw new OrdisOutboundStoreError(`retry: the correlation-detail write FAILED for delivery ${deliveryId} (rolled back — fail closed): ${String((err as Error)?.message ?? err)}`);
    }
  }

  get(deliveryId: string): OutboundDeliveryRecord | null {
    this.load();
    const r = this.#records.get(String(deliveryId)) ?? null;
    // WA-BC03-R: the caller receives an INDEPENDENT copy — NO authority
    // mutation through references returned from the ledger.
    return r ? detachedRecord(r) : null;
  }

  /** E-RC03: the FIRST durable record correlated to an inbound event
   *  (kind "conversational_reply", correlationId == the event id) — the
   *  recovery lookup the deliver port uses when the in-memory response
   *  capture is gone (a restart): the PERSISTED content + the durable
   *  delivery state are read back from the ledger (NO blind resend —
   *  the caller decides). Additive read-only accessor. */
  recordForInboundEvent(eventId: string): OutboundDeliveryRecord | null {
    this.load();
    const eid = String(eventId ?? "");
    for (const r of this.#records.values()) {
      // WA-BC03-R: the caller receives an INDEPENDENT copy.
      if (r.kind === "conversational_reply" && r.correlationId === eid) return detachedRecord(r);
    }
    return null;
  }

  /** All records, deterministic order: deliveryId. */
  list(): OutboundDeliveryRecord[] {
    this.load();
    // WA-BC03-R: the caller receives INDEPENDENT copies — NO authority
    // mutation through references returned from the ledger.
    return [...this.#records.values()].sort((a, b) => (a.deliveryId < b.deliveryId ? -1 : 1)).map((r) => detachedRecord(r));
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