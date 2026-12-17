// SPEC-E001 / CONTRACT-FREEZE-E001 — Tranche E (Multichannel Integration) — SHARED
// OPERATIONAL CONTRACTS. Materialized by the LEAD BEFORE the subagents implement their
// components (avoids concurrent definitions of the same contract). ADDITIVE: the frozen
// Tranche D contracts (ordis-contracts.ts §10/§11) and stores (ordis-channels.ts) are
// REUSED UNCHANGED. Incorporates the binding clarifications E-CF01..E-CF04.
//
// Global prohibitions (FROZEN): NO new subsystem, NO independent message broker, NO
// second identity model, NO second cognitive runtime, NO implicit authority expansion.
// `frozen_contract_shapes: PRESERVE`; `additive_integration_seams: AUTHORIZED`.
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor parameter properties.

import type {
  ChannelIdentityBinding,
  ChannelBindingState,
  PresenceEventSourceKind,
} from "@o-harness/core";

// ============================================================================
// E-CF01 — DISTINCT CHANNEL AND TRUST IDENTITIES
// ============================================================================
// Platform, adapter instance, source kind, conversation kind, external sender and
// conversation id are DISTINCT concepts. "telegram" / "private" are NOT Presence Runtime
// source kinds. The Telegram adapter normalizes AUTHENTICATED inbound as the frozen source
// kind "user" and can NEVER choose a higher trust class through its own declaration. The
// concrete field representation is the lead's responsibility; the D-001 shapes are preserved.

/** The adapter's declared identity — namespaced per platform AND adapter instance
 *  (E-CF02 canonical key below). NEVER a trust class. */
export interface ChannelAdapterIdentity {
  schemaVersion: "channel-adapter-identity-v1";
  /** e.g. "telegram" | "whatsapp" | "webui-api" — NOT a PresenceEventSourceKind. */
  platform: string;
  /** the specific authorized integration instance (e.g. "telegram-instance-01"). */
  adapterInstanceId: string;
  /** the FROZEN source kind the adapter normalizes authenticated inbound to ("user").
   *  MUST map onto PresenceEventSourceKind or the adapter REFUSES to load. */
  sourceKind: PresenceEventSourceKind;
}

/** The conversation/destination dimensions — DISTINCT from the adapter identity and from
 *  the source kind. "private" / "group" / "public" are conversation kinds, NOT source
 *  kinds and NOT trust classes. */
export type ConversationKind = "private" | "group" | "public" | "unknown";

export interface ChannelConversationDimensions {
  schemaVersion: "channel-conversation-dimensions-v1";
  conversationKind: ConversationKind;
  /** the platform-VERIFIED sender identifier — UNTRUSTED as an identity/authority source
   *  (E-CF01: never a privilege inference; the principal comes from the verified binding). */
  externalSenderRef: string;
  /** the verified destination (a reply destination is RUNTIME-determined, E-CF04). */
  conversationId: string;
}

/** The FULL distinct-identity set (E-CF01): the five identities are never conflated. */
export interface ChannelTrustDimensions {
  adapter: ChannelAdapterIdentity;
  conversation: ChannelConversationDimensions;
  /** the OI principal resolved through the VERIFIED binding — NEVER from channel metadata. */
  principalId: string;
  /** the persistent Ordis singleton (assistant identity) — distinct from the principal. */
  assistantIdentity: "ordis-singleton";
}

/** FROZEN: an authenticated channel inbound normalizes to the source kind "user" (trust
 *  "authenticated" via the frozen helper). An adapter declaring a HIGHER trust class is
 *  refused (no new trust semantics). */
export function frozenChannelSourceKind(): PresenceEventSourceKind {
  return "user";
}

// ============================================================================
// E-CF02 — DURABLE SINGLE-USE PAIRING + NAMESPACED BINDING
// ============================================================================
// A one-time pairing has an expiry, a DURABLE consumption and protection against
// concurrent redemption. The namespaced key uses a canonical, collision-free
// representation derived from the runtime. Sender and conversation stay distinct even
// when the platform assigns coincident identifiers. Structural binding verification does
// NOT replace provenance verification; a persistence failure must NOT make an in-memory
// only verified binding usable.

/** The canonical, collision-free namespaced binding key (runtime-derived). The SAME
 *  externalId on two platforms/adapter instances MUST NOT collide (E-CE02). */
export interface NamespacedBindingKey {
  schemaVersion: "namespaced-binding-key-v1";
  /** canonical string: platform + "\u0000" + adapterInstanceId + "\u0000" + externalId
   *  (a separator that cannot appear in the identifiers; derived by the runtime, NEVER
   *  chosen by the channel). */
  canonical: string;
  platform: string;
  adapterInstanceId: string;
  externalId: string;
}

/** A durable single-use pairing (E-CF02). `consumedAt` is DURABLE (atomicWrite) so a
 *  concurrent / replayed redemption is refused. An expired or consumed pairing NEVER
 *  produces a verified binding. */
export interface SingleUsePairing {
  schemaVersion: "single-use-pairing-v1";
  pairingId: string;
  key: NamespacedBindingKey;
  /** the already-authenticated principal the pairing is bound to (host-side). */
  boundPrincipalId: string;
  expiresAt: number;
  /** DURABLE consumption marker (finite once consumed; NEVER re-consumable). */
  consumedAt?: number;
  createdAt: number;
}

/** FROZEN pairing lifecycle: an unverified pairing becomes `verified` ONLY through an
 *  effective host-side redemption that is (a) unexpired, (b) durably consumed, (c) not
 *  concurrently redeemed. Returns the verified binding or refuses. */
export function isRedeemablePairing(p: SingleUsePairing, now: number): boolean {
  if (!p || p.consumedAt !== undefined) return false; // already consumed (durable)
  if (!Number.isFinite(p.expiresAt) || now >= p.expiresAt) return false; // expired
  if (!p.boundPrincipalId) return false; // must bind to an authenticated principal
  return true;
}

/** A verified binding is usable ONLY when its persistence is durable. A persistence
 *  failure must NOT leave an in-memory-only verified binding usable (E-CF02). The store
 *  (ordis-channels.ts) owns durability; this gate re-checks the durable state. */
export function isBindingDurableAndVerified(
  binding: ChannelIdentityBinding,
  durableRecordPresent: boolean,
): boolean {
  if (!durableRecordPresent) return false; // in-memory-only verified => NOT usable
  return binding.state === "verified" && !!binding.principalId && Number.isFinite(binding.verifiedAt ?? NaN);
}

// ============================================================================
// E-CF03 — DURABLE ACK + EXCLUSIVE PROCESSING CLAIM
// ============================================================================
// `receive(onInbound)` registers a handler; it does NOT imply an early acknowledgement.
// The adapter acknowledges receipt ONLY after the durable persistence of the event (to
// the extent the transport allows). Before the cognitive turn an EXCLUSIVE, DURABLE
// processing claim correlated to the event identity exists. Reuse event log + wake
// ledger + admission; NO new orchestrator / state machine.

/** The FROZEN inbound lifecycle states (E-N04/E-CF03), bound to the EXISTING primitives
 *  (event log + wake ledger + admission). A retransmission never makes a second mission;
 *  a persisted-but-unprocessed event is distinguishable from an indeterminate one. */
export type InboundLifecycleState =
  | "authenticated"
  | "persisted_deduplicated"
  | "processing_reserved"
  | "governed_turn"
  | "response_persisted"
  | "delivery_observed"
  | "delivery_indeterminate";

/** The EXCLUSIVE, DURABLE processing claim correlated to the event identity (E-CF03).
 *  `claimState` distinguishes "certainly not started" from "potentially started" so a
 *  restart NEVER blind-replays. */
export interface ProcessingClaim {
  schemaVersion: "processing-claim-v1";
  /** the event identity (event-log dedup identity) — the claim is correlated to it. */
  eventId: string;
  claimId: string;
  claimState: "reserved" | "turn_started" | "response_persisted" | "indeterminate";
  claimedAt: number;
  /** the principal/binding the claim is attributed to (host-side verified). */
  principalId: string;
}

/** Post-restart behaviour (E-CF03), derived from the durable claim + event state. NO
 *  automatic resume, NO blind effect replay. */
export type PostRestartAction =
  | "revalidate_and_maybe_process" // persisted, processing CERTAINLY not started
  | "explicit_uncertainty_no_replay" // processing potentially started
  | "reuse_existing_mission_reference" // mission already admitted
  | "recover_original_delivery" // response already persisted
  | "no_resend_without_evidence"; // send potentially performed

export function postRestartAction(
  claim: ProcessingClaim | null,
  missionAdmitted: boolean,
  responsePersisted: boolean,
  sendEvidencePresent: boolean,
): PostRestartAction {
  if (missionAdmitted) return "reuse_existing_mission_reference";
  if (responsePersisted) return "recover_original_delivery";
  if (!claim) return "revalidate_and_maybe_process";
  if (claim.claimState === "reserved") return "revalidate_and_maybe_process";
  if (claim.claimState === "turn_started" || claim.claimState === "indeterminate") {
    return sendEvidencePresent ? "recover_original_delivery" : "explicit_uncertainty_no_replay";
  }
  return "explicit_uncertainty_no_replay";
}

/** The adapter acknowledges receipt ONLY after durable persistence (E-CF03). This gate
 *  refuses an early ack. */
export function canAcknowledgeInbound(durablePersisted: boolean): boolean {
  return durablePersisted === true;
}

// ============================================================================
// E-CF04 — AUTHORITATIVE OUTBOUND CORRELATION
// ============================================================================
// The contract-freeze §5 distinction PREVAILS over the generic spec wording that attributed
// every reply to NotificationDelivery. A conversational reply creates NO synthetic
// subscription or mission. Every delivery preserves: the original identity, the content or
// its durable reference, the authorized destination and the transport evidence. A platform
// API acceptance is NOT the user reading the message.

export type OutboundKind =
  | "conversational_reply"
  | "supervision_result"
  | "mission_notification"
  | "cancellation"
  | "delivery_retry";

/** The authoritative correlation per outbound kind (E-CF04). NO synthetic
 *  missionId/subscriptionId for a conversational reply. */
export interface OutboundCorrelation {
  schemaVersion: "outbound-correlation-v1";
  kind: OutboundKind;
  /** conversational_reply => the inbound event id; supervision_result => the authenticated
   *  request id; mission_notification => subscription + mission + authoritative event;
   *  cancellation => the authorized request id; delivery_retry => the original delivery id. */
  correlationId: string;
  /** the RUNTIME-verified destination — NEVER model-chosen (E-CE10). */
  authorizedDestination: string;
  /** the content or its durable reference (NEVER a synthetic mission/subscription). */
  contentRef: string;
  /** the transport evidence (a platform API acceptance is NOT a user read). */
  transportEvidence: string;
}

/** FROZEN: a conversational reply MUST NOT carry a synthetic mission/subscription id. */
export function validateOutboundCorrelation(c: OutboundCorrelation): string | null {
  if (!c || !c.correlationId) return "outbound: correlationId required";
  if (!c.authorizedDestination) return "outbound: authorizedDestination required (runtime-determined)";
  if (!c.contentRef) return "outbound: contentRef required";
  if (!c.transportEvidence) return "outbound: transportEvidence required";
  if (c.kind === "conversational_reply" && /synthetic|placeholder/i.test(c.correlationId)) {
    return "outbound: a conversational reply MUST NOT use a synthetic mission/subscription id";
  }
  return null;
}

// ============================================================================
// E-W02 (Tranche E) — KIND-APPROPRIATE OUTBOUND EVIDENCE (ADDITIVE).
// ============================================================================
// The FROZEN NotificationDelivery shape (core ordis-contracts.ts) REQUIRES a
// subscriptionId + a missionId — identities a CONVERSATIONAL REPLY MUST NOT
// synthesize (E-CF04 / CONTRACT-FREEZE-E001 §5). The evidence shape below is
// the additive sibling the shared ingress seam + the inbound lifecycle use to
// observe a reply delivery WITHOUT a synthetic identity: the CF-D04
// correlation (correlationId == the source event identity for a
// conversational_reply) + the RUNTIME-verified destination + the transport
// evidence. A platform-API acceptance is NOT a user read (the observed
// mapping mirrors the frozen delivery-state discipline).
export interface ChannelReplyEvidence {
  schemaVersion: "channel-reply-evidence-v1";
  /** the frozen OutboundKind vocabulary (ordis-channel-runtime.ts). */
  kind: string;
  /** the durable delivery identity (the outbound ledger record). */
  deliveryId: string;
  /** the authoritative correlation: conversational_reply => the inbound
   *  event id; supervision => the authenticated request id; (NEVER a
   *  synthetic mission/subscription identity — E-CF04). */
  correlationId: string;
  /** the RUNTIME-verified destination (NEVER model-chosen — E-CE10). */
  destinationRef: string;
  /** the observation mapping: "observed" ONLY for transport-correlated
   *  acknowledgement evidence; "indeterminate" for an unverifiable
   *  outcome; "in_flight" for a bare platform acceptance (NOT a user
   *  read — E-CF04). */
  observed: "observed" | "indeterminate" | "in_flight";
  /** the transport evidence reference (when correlated). */
  transportEvidenceRef?: string;
  createdAt: number;
  updatedAt: number;
}

// Re-export the frozen binding state vocabulary so consumers do NOT redefine it.
export type { ChannelIdentityBinding, ChannelBindingState };