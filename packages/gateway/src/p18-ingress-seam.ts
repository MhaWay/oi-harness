// ============================================================================
// p18-ingress-seam.ts — P18-R01 (REV-G-001-68) — the P18 IDENTITY LAYER
// WIRED INTO THE GATEWAY INGRESS (P18-BC01, P0).
//
// OBJECTIVE: a message that arrives on the WhatsApp transport boundary is
// routed through the P18 identity hierarchy — the FROZEN channel-authority
// primitives + the EXISTING P17 authoritative policy store — BEFORE any
// cognitive acquisition, and the governed reply is delivered back on the
// SAME transport boundary. This is the wiring the rework identified as
// MISSING: the identity layer is no longer a standalone evaluator; it is
// the GATEWAY INGRESS.
//
// THE CONTROLLED DOUBLE REPLACES ONLY TWO BOUNDARIES:
//   - the WhatsApp transport boundary (the controlled transport double);
//   - the cognitive provider (the controlled provider double).
// EVERYTHING ELSE crosses the ACTUAL primitives: the FROZEN
// channel-authority evaluation (derivePrincipal / conversationScope /
// evaluateChannelAction via the governed dispatch path), the EXISTING
// P17AdminPolicyStore CAS (the authoritative grant / revocation state),
// the LIVE document reader (re-read on EVERY evaluation — NO cache), and
// the EXISTING governed conversational turn. NO second IAM. NO second
// execution kernel. NO second cognitive runtime. NO message broker.
//
// SEAM PATTERN (the P14/P15/P16/P17/P18 discipline):
//   - OPT-IN: the Gateway composes this seam ONLY behind the explicit
//     `whatsappIngress` opt-in (gateway.ts). ABSENT => the production
//     baseline is BYTE-IDENTICAL (no ingress seam is composed; the
//     transport events are never acquired; zero behaviour change).
//   - PRESENT => additive, reversible, fail-closed: an UNRESOLVABLE
//     identity / an ABSENT / unreadable / EXPIRED policy / a revoked
//     principal => an EXPLICIT refusal BEFORE cognitive acquisition
//     (absence NEVER degrades to allow).
//
// THE INDEPENDENT COUNTERS (directly observed; NEVER vacuous):
//   - acquisitions: EVERY event the ingress ACQUIRES (transport receipt).
//   - admittedTurns: the events that resolve an ACTIVE authority and are
//     forwarded to the governed turn.
//   - deliveries: the governed replies delivered back on the transport.
//   - refusals: the EXPLICIT pre-cognitive refusals (E001 / unknown /
//     revoked / no active policy).
//
// NO manual reinjection: the seam's policy view is a LIVE getter over the
// SAME authoritative P17 document the administration service writes through
// the CAS — a concession / a revocation between turns is honoured at the
// NEXT evaluation, NEVER cached, NEVER re-injected by the fixture.
//
// P19-R07 (verdict REV-G-001-77, tranche R07 — finding BC09 refinement):
// the mid-turn revocation withhold is REFINED from the LENIENT rule ("the
// reply is independently authorized => deliver") to the PRUDENT rule:
// when a link is revoked DURING the in-flight turn, the response is
// WITHHELD if it relies on data acquired through the (now-revoked) link —
// the DEFAULT is the PRUDENT REFUSAL UNLESS the response's independence
// from the revoked data is DEMONSTRATED (the host-supplied
// `revokedDataUsed` signal: ONLY an explicit `false` demonstrates
// independence; ABSENT / throwing / any other value => UNCERTAINTY =>
// WITHHOLD — fail closed; NO second automatic inference is ever run).
// The FROZEN evaluateChannelAction may STILL inform the decision but is
// NEVER the SOLE criterion that lets a revoked-data-bearing response
// through ("the principal may reply" does NOT prove "the response does
// not use the revoked association's data"). ADDITIVE + GATED: BOTH new
// options (`prudentRevocationWithhold` / `revokedDataUsed`) ABSENT =>
// the R03/P18 baseline stands byte-identically (the lenient rule is
// UNCHANGED while the gate is ABSENT).
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.
// ============================================================================

import { derivePrincipal, conversationScope, evaluateChannelAction } from "./core/channel-authority-p14.ts";
import type { ChannelBinding, ChannelPolicy, PrincipalAssociation } from "./core/channel-authority-p14.ts";
import { P17AdminPolicyStore } from "./p17-admin-store.ts";
import type { P17PolicyDocument } from "./p17-admin-store.ts";
import { p17LiveDocumentReader, p17GovernedChannelSeam } from "./p17-runtime-seam.ts";
import type { P17GovernedChannelSeam } from "./p17-runtime-seam.ts";

export const P18_INGRESS_CODES = {
  E001_GROUP_REFUSED: "P18-INGRESS-E001-GROUP-REFUSED",
  E001_PUBLIC_REFUSED: "P18-INGRESS-E001-PUBLIC-REFUSED",
  E001_UNKNOWN_REFUSED: "P18-INGRESS-E001-UNKNOWN-REFUSED",
  NO_ACTIVE_AUTHORITY: "P18-INGRESS-NO-ACTIVE-AUTHORITY",
  TURN_REFUSED: "P18-INGRESS-TURN-REFUSED",
  DELIVERY_FAILED: "P18-INGRESS-DELIVERY-FAILED",
  /** P18-R08: the recipient-bound delivery contract could NOT be derived
   *  from the VERIFIED binding (a binding dimension missing / malformed)
   *  — the delivery is REFUSED fail-closed (an unresolvable recipient
   *  NEVER delivers). */
  RECIPIENT_CONTRACT_UNRESOLVABLE: "P18-INGRESS-RECIPIENT-CONTRACT-UNRESOLVABLE",
  /** P18-R08: a delivery toward a THIRD PARTY (a recipient / conversation
   *  other than the originating one) — REFUSED as an ordinary reply; a
   *  third-party send requires the DISTINCT operation with explicit
   *  authorization for recipient + action. */
  THIRD_PARTY_DESTINATION_REFUSED: "P18-INGRESS-THIRD-PARTY-DESTINATION-REFUSED",
  /** P18-R09 (REV-G-001-70, P18-BC08, P0): the AUTHORITATIVE PRE-DELIVERY
   *  REVIEW refusal codes — immediately before the delivery (coordinated
   *  with the ACTUAL send boundary) the seam re-verifies, at minimum:
   *  binding validity, current authority for the reply, allowed recipient,
   *  connection validity, generation relevance and the delivery-ledger
   *  state. EACH check has its OWN explicit code (a refusal is NEVER
   *  silent; absence NEVER degrades to allow). */
  PRE_DELIVERY_BINDING_INVALID: "P18-INGRESS-PRE-DELIVERY-BINDING-INVALID",
  PRE_DELIVERY_AUTHORITY_STALE: "P18-INGRESS-PRE-DELIVERY-AUTHORITY-STALE",
  PRE_DELIVERY_RECIPIENT_REFUSED: "P18-INGRESS-PRE-DELIVERY-RECIPIENT-REFUSED",
  PRE_DELIVERY_CONNECTION_INVALID: "P18-INGRESS-PRE-DELIVERY-CONNECTION-INVALID",
  PRE_DELIVERY_GENERATION_STALE: "P18-INGRESS-PRE-DELIVERY-GENERATION-STALE",
  PRE_DELIVERY_LEDGER_SETTLED: "P18-INGRESS-PRE-DELIVERY-LEDGER-SETTLED",
  /** R03 (REV-G-001-76, BC09, P0): the MID-TURN ASSOCIATION RE-EVALUATION
   *  refusal code — a link that was ACTIVE at the context acquisition was
   *  REVOKED during the in-flight turn (the delivery-boundary re-read
   *  observed the difference) and the reply is NOT independently
   *  authorized through the principal's OWN binding/policy => the
   *  delivery is WITHHELD (information made accessible ONLY through the
   *  revoked association link is NEVER disclosed; fail closed). */
  ASSOCIATION_REVOKED_DURING_TURN: "P18-INGRESS-ASSOCIATION-REVOKED-DURING-TURN",
  /** P18-R13 (REV-G-001-71, P18-BC12, P0): the pre-delivery recheck used
   *  to verify ONLY that a policy EXISTS (recheck.policy !== undefined).
   *  That proves the PRESENCE of a policy but NOT that it authorizes the
   *  `reply` ACTION. With the gate explicitReplyAuthorization PRESENT the
   *  seam re-resolves the CURRENT policy and evaluates the `reply` action
   *  EXPLICITLY through the FROZEN evaluateChannelAction primitive (the
   *  P17 conversation / reply / tool distinction is PRESERVED — the reply
   *  capability is NEVER conflated with the tool whitelist): a policy can
   *  keep existing while having LOST a specific capability, and the send
   *  is then REFUSED with this explicit code (fail closed). */
  PRE_DELIVERY_REPLY_NOT_AUTHORIZED: "P18-INGRESS-PRE-DELIVERY-REPLY-NOT-AUTHORIZED",
  /** P18-R14 (REV-G-001-71, P18-BC13, P0 BLOCKING FOR ADOPTION): the
   *  GENERATION PRECISION — in the adoptable profile, if the generation
   *  becomes NON-VERIFIABLE during processing (the probe ABSENT / a
   *  non-numeric / non-finite result / a throwing probe) the send is
   *  REFUSED EVEN IF it was numeric-and-different before (a generation
   *  that WAS verifiable is NOT sufficient — the CURRENT state is what
   *  counts). */
  PRE_DELIVERY_GENERATION_UNVERIFIABLE: "P18-INGRESS-PRE-DELIVERY-GENERATION-UNVERIFIABLE",
  /** P18-R14: the ACCOUNT PRECISION — same principle for the verified
   *  account: if the account signal becomes NON-VERIFIABLE during
   *  processing (the probe returns a non-string / null / a mismatch) the
   *  send is REFUSED. */
  PRE_DELIVERY_ACCOUNT_UNVERIFIED: "P18-INGRESS-PRE-DELIVERY-ACCOUNT-UNVERIFIED",
  /** P18-R14: the LEDGER PRECISION — same principle for the ledger state:
   *  an UNREADABLE ledger during processing (the probe THROWS) REFUSES
   *  the send (unreadable is NEVER treated as "no state" — the guarantee
   *  is NOT verifiable). */
  PRE_DELIVERY_LEDGER_UNREADABLE: "P18-INGRESS-PRE-DELIVERY-LEDGER-UNREADABLE",
  /** P18-R11 (REV-G-001-70, P18-BC10): the account of the binding is
   *  NOT the authenticated transport account — the event is REFUSED
   *  BEFORE cognitive acquisition (the AUTHORITATIVE account origin is
   *  the authenticated transport; an account that is "true by
   *  construction" is NEVER sufficient). */
  ACCOUNT_ORIGIN_UNVERIFIED: "P18-INGRESS-ACCOUNT-ORIGIN-UNVERIFIED",
  /** P18-R11: the gated mandatoryGeneration is PRESENT and the event
   *  carries NO numeric generation — the event is REFUSED fail-closed
   *  (in the adoptable governed profile the verifiable generation is
   *  MANDATORY; the generation-agnostic behavior stands ONLY in the
   *  declared legacy path). */
  GENERATION_REQUIRED: "P18-INGRESS-GENERATION-REQUIRED",
  /** P18-R11: the event generation does NOT match the CURRENT connection
   *  generation (the connection was replaced / the event is stale) — the
   *  event is REFUSED fail-closed at the seam. */
  GENERATION_STALE: "P18-INGRESS-GENERATION-STALE",
  /** P18-R11: the gated mandatoryGeneration is PRESENT but the
   *  connection-generation probe is ABSENT — the generation is NOT
   *  verifiable, therefore the event is REFUSED fail-closed (prudent). */
  GENERATION_PROBE_ABSENT: "P18-INGRESS-GENERATION-PROBE-ABSENT",
  /** P18-R05: the event's provenance is NOT a genuine human-written
   *  inbound (the assistant's own message / a transport echo / a
   *  history-synced message / an ambiguous fromMe case) — the event is
   *  REFUSED BEFORE cognitive acquisition (the assistant loop is
   *  prevented; fromMe ALONE is NEVER sufficient). */
  PROVENANCE_REFUSED: "P18-INGRESS-PROVENANCE-REFUSED",
  /** P18-R05: the connection is NOT the intended trusted connection
   *  (disassociated / stale / not connected) — the event is REFUSED
   *  BEFORE cognitive acquisition (a dead connection NEVER derives
   *  authority). */
  CONNECTION_UNTRUSTED: "P18-INGRESS-CONNECTION-UNTRUSTED",
} as const;

/** P18-R05 (REV-G-001-68, P18-BC05): the PROVENANCE vocabulary — OI MUST
 *  reliably distinguish messages written by Manu / sent by the assistant /
 *  transport echoes / messages synced from the history. The fromMe
 *  attribute ALONE is NEVER sufficient (the owner's own device AND the
 *  assistant's replies both appear fromMe); the OI-originated deliveries
 *  are CORRELATED and the ambiguous cases are conservatively refused. */
export const P18_PROVENANCE = {
  /** A genuine human-written inbound (the owner or an interlocutor — a
   *  human, NEVER OI): the ONLY class admitted for processing. */
  MANU_WRITTEN: "manu_written",
  /** The event correlates (by identity) to an OI-originated delivery:
   *  the assistant's OWN message — refused (loop prevention). */
  ASSISTANT_SENT: "assistant_sent",
  /** The event correlates (by content) to an OI-originated delivery: a
   *  TRANSPORT ECHO of the assistant's delivery — refused. */
  TRANSPORT_ECHO: "transport_echo",
  /** The event was synced from the HISTORY (not a new message) —
   *  refused. */
  HISTORY_SYNC: "history_sync",
  /** A fromMe event that does NOT correlate to any OI-originated
   *  delivery: AMBIGUOUS — conservatively refused (fromMe alone is
   *  NEVER sufficient). */
  AMBIGUOUS: "ambiguous",
} as const;

export type P18Provenance = (typeof P18_PROVENANCE)[keyof typeof P18_PROVENANCE];

/** An OI-originated delivery (the echo-correlation source — the registry
 *  of the deliveries OI itself produced on the transport boundary). */
export interface OIOriginatedDelivery {
  sendId: string;
  missionId: string;
  chat: string;
  body: string;
}

/** The provenance classification input (the host-verified event metadata
 *  + the UNTRUSTED text — the text is used ONLY for the content
 *  correlation, NEVER as an identity). */
export interface P18ProvenanceInput {
  text: string;
  chat: string;
  sender: string;
  /** The transport's fromMe flag — NECESSARY but NEVER SUFFICIENT. */
  fromMe?: boolean;
  /** The history-sync marker (a synced message is NOT a new message). */
  historySync?: boolean;
  /** The OI-originated delivery correlation (identity correlation). */
  sendId?: string;
  missionId?: string;
}

/** The ONE provenance classifier (reused by the ingress enforcement AND
 *  by the experimental identity layer). Order: history-sync > identity
 *  correlation > content correlation > ambiguous fromMe > genuine
 *  human-written inbound. */
export function classifyProvenance(input: P18ProvenanceInput, oiDeliveries: readonly OIOriginatedDelivery[]): P18Provenance {
  if (!input || typeof input !== "object") return P18_PROVENANCE.AMBIGUOUS;
  if (input.historySync === true) return P18_PROVENANCE.HISTORY_SYNC;
  const deliveries = Array.isArray(oiDeliveries) ? oiDeliveries : [];
  for (const d of deliveries) {
    if (!d || typeof d !== "object") continue;
    // Identity correlation: the event carries an OI-originated delivery
    // identity => the assistant's OWN message.
    if ((typeof input.sendId === "string" && input.sendId.length > 0 && input.sendId === d.sendId)
      || (typeof input.missionId === "string" && input.missionId.length > 0 && input.missionId === d.missionId)) {
      return P18_PROVENANCE.ASSISTANT_SENT;
    }
    // Content correlation: the same conversation + the same body => a
    // TRANSPORT ECHO of an OI-originated delivery.
    if (typeof input.chat === "string" && input.chat.length > 0 && input.chat === d.chat
      && typeof input.text === "string" && input.text.length > 0 && input.text === d.body) {
      return P18_PROVENANCE.TRANSPORT_ECHO;
    }
  }
  // fromMe ALONE is NEVER sufficient: an uncorrelated fromMe event is
  // AMBIGUOUS (it could be the assistant's reply, a transport echo, or
  // the owner's own device) => conservative refusal.
  if (input.fromMe === true) return P18_PROVENANCE.AMBIGUOUS;
  return P18_PROVENANCE.MANU_WRITTEN;
}

// --------------------------------------------------------------------------
// P18-R08 (REV-G-001-70, P18-BC07, P0) — THE RECIPIENT-BOUND DELIVERY
// CONTRACT. The delivery receives an identifier, a correlation and the
// content of the reply, but WITHOUT an explicit binding to the recipient
// and to the authenticated conversation an identifier alone (e.g. the
// missionId) does NOT prove the transport actually addressed the reply to
// the requesting interlocutor. The contract below is DERIVED FROM THE
// VERIFIED HOST BINDING + the event ONLY (the frozen channel-authority
// primitives are REUSED — NEVER forked): the ACTUAL recipient identity
// comes from the event and the verified binding, NEVER from the message
// content. An ordinary reply is destined EXCLUSIVELY to the originating
// conversation; a send toward a third party requires a DISTINCT operation
// with explicit authorization for recipient + action.
// --------------------------------------------------------------------------

/** The recipient-bound delivery contract (derived from the verified host
 *  binding + the originating event). */
export interface P18RecipientContract {
  /** The linked account (binding.account — the verified transport account). */
  account: string;
  /** The ORIGINATING conversation (binding.conversation — the reply is
   *  destined EXCLUSIVELY here). */
  conversation: string;
  /** The ACTUAL recipient identity (binding.sender — the requesting
   *  interlocutor on the originating conversation; NEVER message content). */
  recipient: string;
  /** The principal of the verified binding (derivePrincipal — FROZEN). */
  principalId: string;
  /** The conversation scope of the verified binding (FROZEN). */
  conversationScope: string;
  /** The originating event identity (the mission correlation). */
  missionId: string;
}

/** Derive the recipient contract from the VERIFIED binding + the event.
 *  Fail closed: ANY missing / malformed binding dimension or event identity
 *  yields null (an unresolvable recipient NEVER delivers). */
export function deriveRecipientContract(binding: ChannelBinding, eventId: string): P18RecipientContract | null {
  if (!binding || typeof binding !== "object") return null;
  if (typeof binding.account !== "string" || !binding.account) return null;
  if (typeof binding.conversation !== "string" || !binding.conversation) return null;
  if (typeof binding.sender !== "string" || !binding.sender) return null;
  if (typeof eventId !== "string" || !eventId) return null;
  return {
    account: binding.account,
    conversation: binding.conversation,
    recipient: binding.sender,
    principalId: derivePrincipal(binding),
    conversationScope: conversationScope(binding),
    missionId: eventId,
  };
}

/** The PRODUCTION delivery correlation (replaces the experimental
 *  "w21-send-" prefix): the namespace is REQUIRED and the EVENT / MISSION
 *  / DELIVERY dimensions are PRESERVED and distinguishable. */
export function productionDeliveryCorrelation(input: { account: string; conversation: string; eventId: string }): { sendId: string; missionId: string } {
  const ns = "oi-p18";
  const eventId = String(input.eventId ?? "");
  const account = String(input.account ?? "");
  const conversation = String(input.conversation ?? "");
  return {
    // The MISSION dimension: correlated to the originating event.
    missionId: ns + ":mission:" + eventId,
    // The DELIVERY dimension: the namespace + the account + the originating
    // conversation + the event — the delivery identity is bound to the
    // recipient dimensions it must satisfy.
    sendId: ns + ":delivery:" + account + ":" + conversation + ":" + eventId,
  };
}

/** The delivery record the seam hands to the host-supplied deliver port
 *  (P18-R08: the recipient contract fields are ADDITIVE — ABSENT on the
 *  baseline path => the record is byte-identical to the pre-R08 shape). */
export interface P18DeliveryRecord {
  sendId: string;
  missionId: string;
  body: string;
  /** P18-R08 (ADDITIVE): the ACTUAL recipient identity (the requesting
   *  interlocutor — from the event + the verified binding). */
  recipient?: string;
  /** P18-R08 (ADDITIVE): the verified linked account. */
  account?: string;
  /** P18-R08 (ADDITIVE): the originating conversation (the ONLY lawful
   *  destination of an ordinary reply). */
  conversation?: string;
  /** P18-R08 (ADDITIVE): the principal of the verified binding. */
  principalId?: string;
  /** P18-R08 (ADDITIVE): the conversation scope of the verified binding. */
  conversationScope?: string;
}

/** The explicit third-party authorization (the DISTINCT operation: a send
 *  toward a recipient / conversation other than the originating one
 *  requires an EXPLICIT authorization naming BOTH the recipient AND the
 *  action — an ordinary reply NEVER carries one implicitly). */
export interface P18ThirdPartyAuthorization {
  recipient: string;
  action: string;
  approvedBy: string;
}

/** The third-party destination check (the DISTINCT operation). An ordinary
 *  reply (the originating conversation + the requesting recipient) passes;
 *  ANY other destination is REFUSED unless an explicit authorization names
 *  the recipient AND the action (fail closed — never a silent pass). */
export function checkDeliveryDestination(
  contract: P18RecipientContract,
  target: { recipient: string; conversation: string; action?: string },
  authorization?: P18ThirdPartyAuthorization | null,
): { ok: boolean; code?: string; reason?: string } {
  if (!contract || typeof contract !== "object") return { ok: false, code: P18_INGRESS_CODES.RECIPIENT_CONTRACT_UNRESOLVABLE, reason: "the recipient contract is UNRESOLVABLE (fail closed)" };
  const action = typeof target.action === "string" && target.action ? target.action : "reply";
  // The ORDINARY reply: the originating conversation + the requesting
  // recipient ONLY.
  if (target.conversation === contract.conversation && target.recipient === contract.recipient && action === "reply") {
    return { ok: true };
  }
  // EVERYTHING ELSE is a third-party send => the DISTINCT operation with
  // explicit authorization (recipient + action named; fail closed).
  if (!authorization || typeof authorization !== "object") return { ok: false, code: P18_INGRESS_CODES.THIRD_PARTY_DESTINATION_REFUSED, reason: "a send toward a third party requires a DISTINCT operation with EXPLICIT authorization for recipient + action (fail closed)" };
  if (typeof authorization.recipient !== "string" || !authorization.recipient) return { ok: false, code: P18_INGRESS_CODES.THIRD_PARTY_DESTINATION_REFUSED, reason: "the third-party authorization does NOT name the recipient (fail closed)" };
  if (typeof authorization.action !== "string" || !authorization.action) return { ok: false, code: P18_INGRESS_CODES.THIRD_PARTY_DESTINATION_REFUSED, reason: "the third-party authorization does NOT name the action (fail closed)" };
  if (typeof authorization.approvedBy !== "string" || !authorization.approvedBy) return { ok: false, code: P18_INGRESS_CODES.THIRD_PARTY_DESTINATION_REFUSED, reason: "the third-party authorization does NOT name the approving authority (fail closed)" };
  if (authorization.recipient !== target.recipient) return { ok: false, code: P18_INGRESS_CODES.THIRD_PARTY_DESTINATION_REFUSED, reason: "the third-party authorization does NOT name the target recipient (fail closed)" };
  return { ok: true };
}

export const P18_INGRESS_ROLES = {
  OWNER: "owner",
  COLLABORATOR: "collaborator",
  CONTACT: "contact",
  UNKNOWN: "unknown",
  REVOKED: "revoked",
} as const;
export type P18IngressRole = (typeof P18_INGRESS_ROLES)[keyof typeof P18_INGRESS_ROLES];

export interface P18IngressEvent {
  eventId: string;
  sender: string;
  chat: string;
  text: string;
  isGroup: boolean;
  conversationKind: string;
  /** P18-R05 (ADDITIVE, OPTIONAL): the transport's fromMe flag —
   *  NECESSARY but NEVER SUFFICIENT for provenance. */
  fromMe?: boolean;
  /** P18-R05 (ADDITIVE, OPTIONAL): the history-sync marker. */
  historySync?: boolean;
  /** P18-R05 (ADDITIVE, OPTIONAL): the OI-originated delivery
   *  correlation (identity correlation). */
  sendId?: string;
  missionId?: string;
  /** P18-R09 (ADDITIVE, OPTIONAL): the connection GENERATION the event
   *  belongs to (stamped by the transport). PRESENT => the pre-delivery
   *  review can verify the generation relevance at delivery time. */
  generation?: number;
}

export interface P18IngressOutcome {
  ok: boolean;
  code?: string;
  reason?: string;
  principalId?: string;
  role?: P18IngressRole;
  conversationScope?: string;
  text?: string;
}

export interface P18IngressCounters {
  acquisitions: number;
  admittedTurns: number;
  deliveries: number;
  refusals: number;
  /** P18-R08 (ADDITIVE): the deliveries that carried the recipient-bound
   *  contract (gated — 0 while the gate is ABSENT). */
  recipientBoundDeliveries: number;
  /** P18-R08 (ADDITIVE): the deliveries REFUSED by the recipient-binding
   *  gate (unresolvable contract / third-party destination — gated). */
  recipientBindingRefusals: number;
  /** P18-R09 (ADDITIVE): the pre-delivery reviews RUN (gated — 0 while the
   *  gate is ABSENT). */
  preDeliveryReviews: number;
  /** P18-R09 (ADDITIVE): the deliveries REFUSED by the pre-delivery
   *  review (gated). */
  preDeliveryRefusals: number;
  /** P18-R09 (ADDITIVE): the pre-delivery refusal codes tally (which of
   *  the six checks refused — directly observable via the counters RPC). */
  preDeliveryRefusalCodes: Record<string, number>;
  /** R03 (ADDITIVE): the MID-TURN association revocations DETECTED at the
   *  delivery boundary (gated — 0 while the gate is ABSENT). The
   *  detection is an INDEPENDENT tally: the re-read fired and observed a
   *  link ACTIVE at the context acquisition ABSENT/revoked at delivery
   *  (the delivery outcome carries its OWN explicit refusal code). */
  associationRevokedDuringTurn: number;
}

export interface P18IngressSeamOptions {
  account: string;
  ownerSender: string;
  ownerPolicy: ChannelPolicy;
  policyDataDir: string;
  associations?: readonly PrincipalAssociation[];
  /** P19-A (ADDITIVE, GATED): the LIVE associations reader — the host
   *  composition (the gateway's p19Persona gate) supplies a reader that
   *  re-reads the DURABLE host-verified association records at EVERY
   *  dispatch (a FRESH full load — never cached; a revocation between
   *  turns is honoured at the NEXT dispatch; an unreadable registry
   *  resolves to EMPTY — fail closed: no sharing, never a silent allow).
   *  PRESENT => the associations vector is POPULATED from the durable
   *  records ONLY (NEVER from message content or model input). ABSENT
   *  => the static `associations` option stands (the P18 baseline,
   *  byte-identical: the FROZEN default empty vector — no sharing). */
  readAssociations?: () => readonly PrincipalAssociation[];
  /** R03 (ADDITIVE, GATED: REV-G-001-76 / BC09): the MID-TURN ASSOCIATION
   *  RE-EVALUATION. ABSENT => the baseline stands (the associations vector
   *  is acquired ONCE before the governed turn and re-used at the delivery
   *  review — byte-identical). PRESENT (true) => inside the pre-delivery
   *  review the seam RE-READS the associations through opts.readAssociations
   *  (the SAME live reader — NO cache): a link ACTIVE at the context
   *  acquisition that is ABSENT/revoked at the delivery boundary WITHHOLDS
   *  the delivery (ASSOCIATION_REVOKED_DURING_TURN) UNLESS the reply is
   *  independently authorized through the principal's OWN binding/policy
   *  (the FROZEN evaluateChannelAction re-evaluated with the CURRENT
   *  vector — the association dimension of the pre-delivery authority
   *  recheck). INERT without a readAssociations reader (no live source —
   *  the recheck can NEVER be weaker than the acquisition). */
  revocationDuringTurn?: boolean;
  /** P19-R07 (ADDITIVE, GATED — verdict REV-G-001-77 / BC09 refinement):
   *  the PRUDENT MID-TURN WITHHOLD gate. ABSENT => the R03 baseline
   *  stands byte-identically (the LENIENT rule: the delivery is withheld
   *  ONLY when the reply is NOT independently authorized through the
   *  principal's OWN binding/policy). PRESENT (true) => the DEFAULT is
   *  the PRUDENT REFUSAL: when a link is revoked DURING the turn, the
   *  response is WITHHELD unless its INDEPENDENCE from the revoked
   *  link's data is DEMONSTRATED through `revokedDataUsed` (the
   *  FROZEN evaluateChannelAction may STILL inform the decision but is
   *  NEVER the SOLE criterion that lets a revoked-data-bearing response
   *  through). Fail closed: UNCERTAINTY (the signal ABSENT / throwing /
   *  non-boolean) => WITHHOLD. NO second automatic inference (the
   *  provider is NEVER re-run). */
  prudentRevocationWithhold?: boolean;
  /** P19-R07 (ADDITIVE, GATED — verdict REV-G-001-77 / BC09 refinement):
   *  the INDEPENDENCE SIGNAL — the host composition (the governed-turn
   *  double) reports whether the in-flight turn ACQUIRED data through
   *  the revoked link. Consulted ONLY when `prudentRevocationWithhold`
   *  is PRESENT and a mid-turn revocation is DETECTED. ONLY an explicit
   *  `false` DEMONSTRATES the response's independence from the revoked
   *  data; ANY other outcome (ABSENT / throwing / `true` / non-boolean)
   *  => UNCERTAINTY => the PRUDENT REFUSAL applies (fail closed). */
  revokedDataUsed?: () => boolean;
  actionContracts?: Readonly<Record<string, { requiresRecipient?: boolean; actionClass?: "communication" | "memory_read" | "memory_write" | "other"; memoryNamespace?: string }>>;
  /** P18-R10 (ADDITIVE): the input carries the VERIFIED BINDING as well
   *  (the gateway's own host-verified derivation) — the host path can
   *  compose the governed route FROM THE BINDING (principal + scope +
   *  session + policy) WITHOUT any participant-name knowledge. ABSENT on
   *  the baseline consumers (the field is additive; they ignore it). */
  runGovernedTurn: (input: { principalId: string; message: string; channelSeam: P17GovernedChannelSeam; binding?: ChannelBinding }) => Promise<{ text: string }>;
  deliver: (rec: P18DeliveryRecord) => { ok: boolean; code?: string; reason?: string };
  now?: () => number;
  /** P18-R08 (ADDITIVE, GATED): the recipient-bound delivery. ABSENT =>
   *  the baseline stands (the delivery carries sendId/missionId/body — the
   *  experimental "w21-send-" correlation; byte-identical). PRESENT (true)
   *  => EVERY ordinary reply is delivered with the recipient contract
   *  DERIVED FROM THE VERIFIED BINDING + the event; the delivery is
   *  destined EXCLUSIVELY to the originating conversation; a send toward a
   *  third party requires the DISTINCT explicitly-authorized operation
   *  (checkDeliveryDestination). Fail closed: an unresolvable contract
   *  REFUSES the delivery. */
  recipientBoundDelivery?: boolean;
  /** P18-R09 (ADDITIVE, GATED): the AUTHORITATIVE PRE-DELIVERY REVIEW.
   *  ABSENT => the baseline stands (the reply is forwarded directly to
   *  opts.deliver — byte-identical). PRESENT (true) => immediately before
   *  the delivery — coordinated with the ACTUAL send boundary — the seam
   *  re-verifies AT LEAST: (1) binding validity, (2) current authority
   *  for the reply (the LIVE P17 re-resolution — a revocation / an
   *  expiration between acquisition and completion of generation is
   *  honoured), (3) allowed recipient (the originating conversation),
   *  (4) connection validity (the trusted-connection probe), (5)
   *  generation relevance (the event generation vs the current
   *  connection generation), (6) the delivery-ledger state (a delivery
   *  already settled is NEVER delivered again). A review that FAILS any
   *  check REFUSES the delivery with its OWN explicit code (fail closed —
   *  the revocation CANNOT erase information already legitimately
   *  processed, but it MUST prevent new unauthorized disclosures). */
  preDeliveryReview?: boolean;
  /** P18-R09 (ADDITIVE, GATED): the CURRENT connection generation probe
   *  (the transport's connectionGeneration). ABSENT => the generation
   *  check stays INERT. PRESENT => a reply acquired on a PREVIOUS
   *  connection generation is REFUSED at delivery time (a replaced
   *  connection NEVER delivers the stale reply). */
  connectionGeneration?: () => number;
  /** P18-R09 (ADDITIVE, GATED): the delivery-ledger state probe (the E001
   *  outbound ledger state for the delivery identity). ABSENT => the
   *  ledger check stays INERT. PRESENT => a delivery identity whose ledger
   *  state is already settled (sent / acknowledged / delivery_uncertain)
   *  is NEVER delivered again. */
  ledgerStateFor?: (sendId: string) => { state: string } | null;
  /** P18-R11 (ADDITIVE, GATED): the AUTHORITATIVE account origin (the
   *  account authenticated by the transport / the associated session).
   *  ABSENT => the binding account stays "true by construction" (the
   *  experimental legacy path — byte-identical). PRESENT => the account
   *  of EVERY binding is verified against the probe: a mismatch (or a
   *  non-string / null result — e.g. a disassociated transport) is
   *  REFUSED BEFORE cognitive acquisition (ACCOUNT_ORIGIN_UNVERIFIED). */
  verifiedAccount?: () => string | null;
  /** P18-R11 (ADDITIVE, GATED): the MANDATORY verifiable generation (the
   *  adoptable governed profile). ABSENT => the generation-agnostic
   *  behavior stands (the declared legacy path — byte-identical). PRESENT
   *  (true) => EVERY event MUST carry a numeric generation that MATCHES
   *  the CURRENT connection generation (the connectionGeneration probe):
   *  a MISSING generation (GENERATION_REQUIRED), a STALE generation
   *  (GENERATION_STALE) or an ABSENT probe (GENERATION_PROBE_ABSENT) is
   *  REFUSED fail-closed BEFORE cognitive acquisition. */
  mandatoryGeneration?: boolean;
  /** P18-R13 (ADDITIVE, GATED): the EXPLICIT REPLY AUTHORIZATION at the
   *  pre-delivery review. ABSENT => the baseline stands (the review
   *  verifies that a policy EXISTS — byte-identical). PRESENT (true) =>
   *  before the send the seam: (a) re-resolves the CURRENT policy (the
   *  LIVE reader — NO cache); (b) evaluates the `reply` action
   *  EXPLICITLY through the FROZEN evaluateChannelAction primitive (the
   *  P17 conversation / reply / tool distinction is PRESERVED — the reply
   *  capability is NEVER conflated with the tool whitelist); (c) applies
   *  the pertinent recipient constraints (the recipient contract of the
   *  verified binding); (d) verifies the authorization is STILL valid;
   *  (e) preserves the binding + connection checks. A policy can keep
   *  existing while having lost a specific capability => the send is
   *  REFUSED with PRE_DELIVERY_REPLY_NOT_AUTHORIZED (fail closed). */
  explicitReplyAuthorization?: boolean;
  /** P18-R14 (ADDITIVE, GATED): the ADOPTABLE GOVERNED PROFILE precision
   *  gates. ABSENT => the declared legacy path stands (byte-identical).
   *  PRESENT (true) => the pre-delivery review applies the PRECISION
   *  discipline: a generation that becomes NON-VERIFIABLE during
   *  processing REFUSES the send EVEN IF it was numeric-and-different
   *  before; the same principle for the verified account and the ledger
   *  state (an UNREADABLE ledger is NEVER treated as "no state"). */
  adoptableProfile?: boolean;
  /** P18-R05 (ADDITIVE, GATED): the registry of the OI-originated
   *  deliveries — the echo-correlation source. ABSENT => the baseline
   *  stands (byte-identical). PRESENT => the provenance gate refuses the
   *  assistant's own message / the transport echo / the history-synced
   *  message / the ambiguous fromMe case BEFORE cognitive acquisition. */
  oiDeliveries?: () => readonly OIOriginatedDelivery[];
  /** P18-R05 (ADDITIVE, GATED): the trusted-connection probe (the
   *  intended trusted connection: connected + current generation).
   *  ABSENT => the baseline stands. PRESENT => a connection that is NOT
   *  trusted (disassociated / stale) NEVER derives authority. */
  trustedConnection?: () => boolean;
}

interface P18IngressResolution {
  principalId: string;
  conversationScope: string;
  role: P18IngressRole;
  policy: ChannelPolicy | undefined;
  code: string;
}

export function p18IngressResolve(opts: P18IngressSeamOptions, binding: ChannelBinding, readDocument: () => P17PolicyDocument, now: () => number): P18IngressResolution {
  const principalId = derivePrincipal(binding);
  const scope = conversationScope(binding);
  // P18-R05: the owner authority is scoped to the ACCOUNT as well as to
  // the sender (the same sender identity on a DIFFERENT account NEVER
  // derives owner authority — the comparison is binding.sender ===
  // ownerSender AND binding.account === opts.account).
  if (typeof opts.ownerSender === "string" && opts.ownerSender.length > 0 && binding.sender === opts.ownerSender && binding.account === opts.account) {
    return { principalId, conversationScope: scope, role: P18_INGRESS_ROLES.OWNER, policy: opts.ownerPolicy, code: "P18-INGRESS-OWNER-AUTHORITY-FROM-BINDING" };
  }
  let doc: P17PolicyDocument;
  try {
    doc = readDocument();
  } catch {
    return { principalId, conversationScope: scope, role: P18_INGRESS_ROLES.UNKNOWN, policy: undefined, code: P18_INGRESS_CODES.NO_ACTIVE_AUTHORITY };
  }
  const entry = P17AdminPolicyStore.findByPrincipal(doc, principalId);
  if (entry && P17AdminPolicyStore.isActive(entry, now())) {
    if (entry.profile === "admin" || entry.profile === "operator") {
      return { principalId, conversationScope: scope, role: P18_INGRESS_ROLES.COLLABORATOR, policy: entry.policy, code: "P18-INGRESS-COLLABORATOR-EXPLICIT-POLICY" };
    }
    if (entry.profile === "contact") {
      return { principalId, conversationScope: scope, role: P18_INGRESS_ROLES.CONTACT, policy: entry.policy, code: "P18-INGRESS-CONTACT-WHITELIST-LIMITED" };
    }
  }
  const role = entry !== undefined ? P18_INGRESS_ROLES.REVOKED : P18_INGRESS_ROLES.UNKNOWN;
  return { principalId, conversationScope: scope, role, policy: undefined, code: P18_INGRESS_CODES.NO_ACTIVE_AUTHORITY };
}

export interface P18IngressSeam {
  ingest(event: P18IngressEvent): Promise<P18IngressOutcome>;
  counters(): P18IngressCounters;
  bindingFor(event: P18IngressEvent): ChannelBinding;
}

/** R03: the REVOKED links between the vector acquired at the CONTEXT
 *  ACQUISITION and the vector re-read at the DELIVERY boundary — an entry
 *  whose link (or one of its associated identities) is GONE at delivery
 *  is reported (conservative: a shrinking vector counts as a revocation
 *  of the missing part; the principal comparison is normalized exactly
 *  like the FROZEN resolveAssociatedIdentities — trim + lowercase). An
 *  ABSENT/empty acquired vector can NEVER yield a revocation (nothing
 *  was acquired through an association). */
function revokedLinksBetween(
  acquired: readonly PrincipalAssociation[] | undefined,
  current: readonly PrincipalAssociation[],
): PrincipalAssociation[] {
  if (!Array.isArray(acquired) || acquired.length === 0) return [];
  const normId = (v: unknown): string => (typeof v === "string" ? v.trim().toLowerCase() : "");
  const revoked: PrincipalAssociation[] = [];
  for (const a of acquired) {
    if (!a || typeof a !== "object") continue;
    const aPrincipal = normId((a as PrincipalAssociation).principal);
    if (aPrincipal.length === 0) continue;
    const cur = (Array.isArray(current) ? current : []).find(
      (c) => c && typeof c === "object" && normId((c as PrincipalAssociation).principal) === aPrincipal,
    );
    const had = Array.isArray((a as PrincipalAssociation).associated) ? (a as PrincipalAssociation).associated as readonly string[] : [];
    const has = cur && Array.isArray((cur as PrincipalAssociation).associated) ? (cur as PrincipalAssociation).associated as readonly string[] : [];
    const lost = had.filter((id) => normId(id).length > 0 && !has.some((h) => normId(h) === normId(id)));
    if (lost.length > 0) revoked.push({ principal: String((a as PrincipalAssociation).principal), associated: lost });
  }
  return revoked;
}

export function createP18IngressSeam(opts: P18IngressSeamOptions): P18IngressSeam {
  if (!opts || typeof opts !== "object") throw new Error("p18-ingress-seam requires an options object");
  if (typeof opts.runGovernedTurn !== "function") throw new Error("p18-ingress-seam requires a runGovernedTurn function");
  if (typeof opts.deliver !== "function") throw new Error("p18-ingress-seam requires a deliver function");
  const now = typeof opts.now === "function" ? opts.now : () => Date.now();
  const readDocument = p17LiveDocumentReader(opts.policyDataDir);
  const counters: P18IngressCounters = { acquisitions: 0, admittedTurns: 0, deliveries: 0, refusals: 0, recipientBoundDeliveries: 0, recipientBindingRefusals: 0, preDeliveryReviews: 0, preDeliveryRefusals: 0, preDeliveryRefusalCodes: {}, associationRevokedDuringTurn: 0 };

  const bindingFor = (event: P18IngressEvent): ChannelBinding => ({
    channel: "whatsapp",
    account: opts.account,
    conversation: event.chat,
    sender: event.sender,
    isGroup: false,
  });

  const refuse = (code: string, reason: string, principalId?: string, role?: P18IngressRole, scope?: string): P18IngressOutcome => {
    counters.refusals += 1;
    return { ok: false, code, reason, ...(principalId !== undefined ? { principalId } : {}), ...(role !== undefined ? { role } : {}), ...(scope !== undefined ? { conversationScope: scope } : {}) };
  };

  return {
    bindingFor,

    async ingest(event: P18IngressEvent): Promise<P18IngressOutcome> {
      counters.acquisitions += 1;
      const ev = event as Partial<P18IngressEvent> | undefined;
      if (!ev || typeof ev.eventId !== "string" || !ev.eventId || typeof ev.sender !== "string" || !ev.sender
        || typeof ev.chat !== "string" || !ev.chat || typeof ev.isGroup !== "boolean" || typeof ev.conversationKind !== "string" || typeof ev.text !== "string") {
        return refuse(P18_INGRESS_CODES.E001_UNKNOWN_REFUSED, "host-verified identity fields are REQUIRED (fail closed)");
      }
      if (ev.isGroup === true || ev.conversationKind === "group") {
        return refuse(P18_INGRESS_CODES.E001_GROUP_REFUSED, "group conversation kind is REFUSED at ingress (E001 FROZEN; private-only)");
      }
      if (ev.conversationKind === "public") {
        return refuse(P18_INGRESS_CODES.E001_PUBLIC_REFUSED, "public conversation kind is REFUSED at ingress (E001 FROZEN)");
      }
      if (ev.conversationKind !== "private") {
        return refuse(P18_INGRESS_CODES.E001_UNKNOWN_REFUSED, "unknown conversation kind is REFUSED at ingress (only the explicit private kind is admitted)");
      }
      // P18-R05: the PROVENANCE gate (ADDITIVE, GATED: oiDeliveries
      // PRESENT). OI MUST reliably distinguish messages written by Manu /
      // sent by the assistant / transport echoes / messages synced from
      // the history — fromMe ALONE is NEVER sufficient; OI-originated
      // deliveries are correlated and the ambiguous cases are
      // conservatively refused BEFORE cognitive acquisition.
      if (typeof opts.oiDeliveries === "function") {
        const registry = opts.oiDeliveries();
        const prov = classifyProvenance(
          {
            text: ev.text, chat: ev.chat, sender: ev.sender,
            ...(typeof ev.fromMe === "boolean" ? { fromMe: ev.fromMe } : {}),
            ...(typeof ev.historySync === "boolean" ? { historySync: ev.historySync } : {}),
            ...(typeof ev.sendId === "string" ? { sendId: ev.sendId } : {}),
            ...(typeof ev.missionId === "string" ? { missionId: ev.missionId } : {}),
          },
          Array.isArray(registry) ? registry : [],
        );
        if (prov !== P18_PROVENANCE.MANU_WRITTEN) {
          return refuse(P18_INGRESS_CODES.PROVENANCE_REFUSED, "the event provenance is NOT a genuine human-written inbound (" + prov + ") — REFUSED BEFORE cognitive acquisition (the assistant loop is prevented; fromMe ALONE is NEVER sufficient)");
        }
      }
      // P18-R05: the TRUSTED-CONNECTION gate (ADDITIVE, GATED:
      // trustedConnection PRESENT). A connection that is NOT the intended
      // trusted connection (disassociated / stale) NEVER derives
      // authority.
      if (typeof opts.trustedConnection === "function" && opts.trustedConnection() !== true) {
        return refuse(P18_INGRESS_CODES.CONNECTION_UNTRUSTED, "the connection is NOT the intended trusted connection — REFUSED BEFORE cognitive acquisition (a dead connection NEVER derives authority)");
      }
      // P18-R11 (ADDITIVE, GATED): the AUTHORITATIVE account origin — the
      // account of the binding is verified against the authenticated
      // transport probe (an account that is "true by construction" is
      // NEVER sufficient; a disassociated transport yields NO account).
      if (typeof opts.verifiedAccount === "function") {
        const authAccount = opts.verifiedAccount();
        if (typeof authAccount !== "string" || !authAccount || authAccount !== opts.account) {
          return refuse(P18_INGRESS_CODES.ACCOUNT_ORIGIN_UNVERIFIED, "the account of the binding is NOT the authenticated transport account — REFUSED BEFORE cognitive acquisition (the authoritative account origin is the authenticated transport + the associated session)");
        }
      }
      // P18-R11 (ADDITIVE, GATED): the MANDATORY verifiable generation
      // (the adoptable governed profile) — MISSING / STALE / probe-ABSENT
      // => prudent refusal BEFORE cognitive acquisition.
      if (opts.mandatoryGeneration === true) {
        if (typeof ev.generation !== "number") {
          return refuse(P18_INGRESS_CODES.GENERATION_REQUIRED, "the event carries NO numeric generation — REFUSED fail-closed (in the adoptable governed profile the verifiable generation is MANDATORY)");
        }
        if (typeof opts.connectionGeneration !== "function") {
          return refuse(P18_INGRESS_CODES.GENERATION_PROBE_ABSENT, "the connection-generation probe is ABSENT — the generation is NOT verifiable, therefore the event is REFUSED fail-closed (prudent)");
        }
        const currentGen = opts.connectionGeneration();
        if (typeof currentGen !== "number" || currentGen !== ev.generation) {
          return refuse(P18_INGRESS_CODES.GENERATION_STALE, "the event generation (" + String(ev.generation) + ") does NOT match the current connection generation (" + String(currentGen) + ") — REFUSED (the connection was replaced / the event is stale)");
        }
      }
      const binding = bindingFor(ev);
      const resolution = p18IngressResolve(opts, binding, readDocument, now);
      if (resolution.policy === undefined) {
        return refuse(P18_INGRESS_CODES.NO_ACTIVE_AUTHORITY, "the sender resolves NO active authority — the turn is REFUSED BEFORE cognitive acquisition (fail closed)", resolution.principalId, resolution.role, resolution.conversationScope);
      }
      counters.admittedTurns += 1;
      // P19-A (ADDITIVE, GATED): the LIVE associations vector — when the
      // host composition supplies a reader (the gateway's p19Persona
      // gate), the vector is re-read from the DURABLE records at EVERY
      // dispatch (never cached; a revocation between turns is honoured at
      // the NEXT dispatch). ABSENT reader => the static `associations`
      // option stands (the P18 baseline, byte-identical: undefined => the
      // FROZEN default empty vector — no sharing).
      const liveAssociations = typeof opts.readAssociations === "function"
        ? opts.readAssociations()
        : opts.associations;
      const channelSeam = p17GovernedChannelSeam({
        readDocument,
        binding,
        ...(liveAssociations !== undefined ? { associations: liveAssociations } : {}),
        ...(opts.actionContracts !== undefined ? { actionContracts: opts.actionContracts } : {}),
      });
      let result: { text: string };
      try {
        result = await opts.runGovernedTurn({ principalId: resolution.principalId, message: ev.text, channelSeam, binding });
      } catch (err) {
        return refuse(P18_INGRESS_CODES.TURN_REFUSED, "the governed turn refused: " + String(err instanceof Error ? err.message : err), resolution.principalId, resolution.role, resolution.conversationScope);
      }
      // P18-R09 (ADDITIVE, GATED): the AUTHORITATIVE PRE-DELIVERY REVIEW —
      // immediately before the delivery, coordinated with the ACTUAL send
      // boundary. ABSENT => the baseline stands. PRESENT => the six checks
      // below run; a failing check REFUSES the delivery with its OWN
      // explicit code (fail closed). The revocation CANNOT erase
      // information already legitimately processed, but it MUST prevent
      // new unauthorized disclosures.
      if (opts.preDeliveryReview === true) {
        counters.preDeliveryReviews += 1;
        const reviewRefuse = (code: string, reason: string): P18IngressOutcome => {
          counters.preDeliveryRefusals += 1;
          counters.preDeliveryRefusalCodes[code] = (counters.preDeliveryRefusalCodes[code] ?? 0) + 1;
          return refuse(code, "the pre-delivery review refused the delivery: " + reason, resolution.principalId, resolution.role, resolution.conversationScope);
        };
        // (1) BINDING VALIDITY — the recipient contract is re-derived from
        // the VERIFIED binding + the event (fail closed).
        const contract = deriveRecipientContract(binding, ev.eventId);
        if (!contract) return reviewRefuse(P18_INGRESS_CODES.PRE_DELIVERY_BINDING_INVALID, "the binding is INVALID (the recipient contract is unresolvable)");
        // (2) CURRENT AUTHORITY — the LIVE P17 re-resolution (a
        // revocation / an expiration between acquisition and completion of
        // generation is honoured; the SAME reader the ingress uses — NO
        // cache, NO re-injection).
        const recheck = p18IngressResolve(opts, binding, readDocument, now);
        if (recheck.policy === undefined) return reviewRefuse(P18_INGRESS_CODES.PRE_DELIVERY_AUTHORITY_STALE, "the current authority for the reply is NO LONGER active (revoked / expired between acquisition and delivery)");
        // P18-R13 (ADDITIVE, GATED): the EXPLICIT REPLY AUTHORIZATION —
        // the recheck above proves a policy EXISTS; this evaluates the
        // `reply` action EXPLICITLY through the FROZEN
        // evaluateChannelAction primitive (the P17 conversation / reply /
        // tool distinction is PRESERVED — NEVER conflated with the tool
        // whitelist) and applies the pertinent recipient constraints
        // (the recipient contract of the verified binding). A policy can
        // keep existing while having LOST the reply capability => the
        // send is REFUSED (fail closed).
        if (opts.explicitReplyAuthorization === true) {
          const replyDecision = evaluateChannelAction(
            { binding, action: "reply", recipients: [contract.recipient] },
            recheck.policy,
            Array.isArray(liveAssociations) ? liveAssociations : [],
          );
          if (!replyDecision.admitted) {
            return reviewRefuse(P18_INGRESS_CODES.PRE_DELIVERY_REPLY_NOT_AUTHORIZED, "the CURRENT policy EXISTS but does NOT authorize the reply action: " + replyDecision.reason + " (a policy can keep existing while having lost a specific capability)");
          }
        }
        // R03 (ADDITIVE, GATED: revocationDuringTurn PRESENT + the
        // readAssociations reader PRESENT — REV-G-001-76 / BC09): the
        // MID-TURN ASSOCIATION RE-EVALUATION. The vector acquired ONCE
        // before the governed turn is NOT re-used blindly: at the
        // DELIVERY boundary the seam RE-READS the associations through
        // the SAME live reader (NO cache — the P19-A live-read
        // discipline). A link ACTIVE at the context acquisition that is
        // ABSENT/revoked at the delivery boundary means the governed
        // turn produced its output UNDER a link that NO LONGER holds =>
        // the delivery is WITHHELD (the seam CANNOT semantically parse
        // the model's text: the CONSERVATIVE, EXPLICIT policy is that
        // EVERY output of a turn that ran under a now-revoked link is
        // withheld) UNLESS the reply is independently authorized through
        // the principal's OWN binding/policy — the FROZEN
        // evaluateChannelAction re-evaluated with the CURRENT (revoked)
        // vector (the association dimension of the authority recheck
        // above). An UNREADABLE vector at delivery resolves to EMPTY
        // (fail closed — the re-read can NEVER be less strict than the
        // acquisition). Normal operations the principal is STILL
        // independently authorized for are UNAFFECTED (the exception).
        if (opts.revocationDuringTurn === true && typeof opts.readAssociations === "function") {
          let currentVector: readonly PrincipalAssociation[] = [];
          try {
            const read = opts.readAssociations();
            if (Array.isArray(read)) currentVector = read;
          } catch {
            currentVector = [];
          }
          const revoked = revokedLinksBetween(liveAssociations, currentVector);
          if (revoked.length > 0) {
            counters.associationRevokedDuringTurn += 1;
            if (opts.prudentRevocationWithhold === true) {
              // P19-R07 (BC09 refinement — verdict REV-G-001-77): the
              // PRUDENT rule. The response is WITHHELD if it relies on
              // data acquired through the (now-revoked) link; the
              // DEFAULT is the PRUDENT REFUSAL UNLESS the response's
              // INDEPENDENCE from the revoked data is DEMONSTRATED.
              // The governed-turn double reports the acquisition through
              // the host-supplied signal: ONLY an explicit `false`
              // demonstrates independence; ABSENT / throwing / any
              // other value => UNCERTAINTY => WITHHOLD (fail closed).
              // NO second automatic inference: the provider is NEVER
              // re-run.
              let signalRan = false;
              let signalValue: unknown = null;
              if (typeof opts.revokedDataUsed === "function") {
                try {
                  signalValue = opts.revokedDataUsed();
                  signalRan = true;
                } catch {
                  signalRan = false; // a throwing signal => UNCERTAINTY
                }
              }
              const independenceDemonstrated = signalRan && signalValue === false;
              if (!independenceDemonstrated) {
                return reviewRefuse(
                  P18_INGRESS_CODES.ASSOCIATION_REVOKED_DURING_TURN,
                  "an association link ACTIVE at the context acquisition was REVOKED during the turn ("
                    + revoked.map((r) => r.principal).join(", ")
                    + ") and the response's INDEPENDENCE from the revoked link's data is NOT DEMONSTRATED ("
                    + (typeof opts.revokedDataUsed === "function"
                        ? (signalRan ? "the independence signal did NOT demonstrate independence" : "the independence signal THREW — uncertainty fails closed")
                        : "the independence signal is ABSENT — uncertainty fails closed")
                    + ") => the PRUDENT REFUSAL applies: the delivery is WITHHELD (a response bearing the revoked association's data is NEVER disclosed; NO second automatic inference is run)",
                );
              }
              // Independence DEMONSTRATED (the response does NOT rely on
              // the revoked link's data): the FROZEN re-evaluation STILL
              // informs the decision (the reply capability is NEVER
              // conflated) — but it is NEVER the SOLE criterion that
              // let a revoked-data-bearing response through.
              const indepPrudent = evaluateChannelAction(
                { binding, action: "reply", recipients: [contract.recipient] },
                recheck.policy,
                currentVector,
              );
              if (!indepPrudent.admitted) {
                return reviewRefuse(
                  P18_INGRESS_CODES.ASSOCIATION_REVOKED_DURING_TURN,
                  "the response's independence from the revoked link's data IS demonstrated ("
                  + revoked.map((r) => r.principal).join(", ")
                  + ") BUT the reply is NOT independently authorized through the principal's OWN binding/policy ("
                  + indepPrudent.reason
                  + ") => the delivery is WITHHELD (fail closed)",
                );
              }
            } else {
              // P19-R03 baseline (the prudent gate ABSENT — byte-identical):
              // the FROZEN evaluateChannelAction re-evaluated with the
              // CURRENT (revoked) vector is the criterion.
              const indep = evaluateChannelAction(
                { binding, action: "reply", recipients: [contract.recipient] },
                recheck.policy,
                currentVector,
              );
              if (!indep.admitted) {
                return reviewRefuse(
                  P18_INGRESS_CODES.ASSOCIATION_REVOKED_DURING_TURN,
                  "an association link ACTIVE at the context acquisition was REVOKED during the turn ("
                    + revoked.map((r) => r.principal).join(", ")
                    + ") and the reply is NOT independently authorized through the principal's OWN binding/policy ("
                    + indep.reason
                    + ") => the delivery is WITHHELD (information made accessible ONLY through the revoked association link is NEVER disclosed)",
                );
              }
            }
          }
        }
        // (3) ALLOWED RECIPIENT — the originating conversation ONLY.
        const dest = checkDeliveryDestination(contract, { recipient: contract.recipient, conversation: contract.conversation, action: "reply" });
        if (!dest.ok) return reviewRefuse(P18_INGRESS_CODES.PRE_DELIVERY_RECIPIENT_REFUSED, String(dest.reason ?? "the recipient is not allowed"));
        // (4) CONNECTION VALIDITY — the trusted-connection probe.
        if (typeof opts.trustedConnection === "function" && opts.trustedConnection() !== true) {
          return reviewRefuse(P18_INGRESS_CODES.PRE_DELIVERY_CONNECTION_INVALID, "the connection is NOT valid (disassociated / stale — a dead connection NEVER delivers)");
        }
        // (5) GENERATION RELEVANCE — the event generation vs the CURRENT
        // connection generation (a replaced connection NEVER delivers the
        // stale reply). In the ADOPTABLE profile this baseline check is
        // SUPERSEDED by the precision block below (a NON-VERIFIABLE
        // generation must carry its OWN explicit code — a NaN probe is
        // technically numeric but NOT a verifiable generation).
        if (opts.adoptableProfile !== true && typeof ev.generation === "number" && typeof opts.connectionGeneration === "function") {
          const current = opts.connectionGeneration();
          if (typeof current === "number" && current !== ev.generation) {
            return reviewRefuse(P18_INGRESS_CODES.PRE_DELIVERY_GENERATION_STALE, "the reply belongs to connection generation " + ev.generation + " but the current generation is " + current + " (the connection was REPLACED)");
          }
        }
        // (6) DELIVERY-LEDGER STATE — a delivery identity whose E001
        // ledger state is already settled is NEVER delivered again.
        if (typeof opts.ledgerStateFor === "function") {
          const corr = productionDeliveryCorrelation({ account: contract.account, conversation: contract.conversation, eventId: ev.eventId });
          let st: { state: string } | null = null;
          try { st = opts.ledgerStateFor(corr.sendId); } catch { st = null; }
          if (st && typeof st.state === "string" && (st.state === "sent" || st.state === "acknowledged" || st.state === "delivery_uncertain")) {
            return reviewRefuse(P18_INGRESS_CODES.PRE_DELIVERY_LEDGER_SETTLED, "the delivery ledger state for " + corr.sendId + " is already settled (" + st.state + ") — a settled delivery is NEVER delivered again");
          }
        }
        // P18-R14 (ADDITIVE, GATED): the PRECISION discipline of the
        // adoptable profile — a guarantee that becomes NON-VERIFIABLE
        // during processing REFUSES the send EVEN IF it was
        // numeric-and-valid before (the CURRENT state is what counts;
        // unreadable is NEVER treated as "no state").
        if (opts.adoptableProfile === true) {
          const corrPrec = productionDeliveryCorrelation({ account: contract.account, conversation: contract.conversation, eventId: ev.eventId });
          // (7) GENERATION PRECISION — the probe ABSENT / non-numeric /
          // non-finite / throwing => NON-VERIFIABLE => REFUSED.
          if (typeof opts.connectionGeneration !== "function") {
            return reviewRefuse(P18_INGRESS_CODES.PRE_DELIVERY_GENERATION_UNVERIFIABLE, "the connection-generation probe is ABSENT — the generation is NOT verifiable at the send boundary => the send is REFUSED (the adoptable profile requires a verifiable generation)");
          }
          let currentGen: unknown = null;
          try { currentGen = opts.connectionGeneration(); } catch { currentGen = null; }
          if (typeof currentGen !== "number" || !Number.isFinite(currentGen)) {
            return reviewRefuse(P18_INGRESS_CODES.PRE_DELIVERY_GENERATION_UNVERIFIABLE, "the generation became NON-VERIFIABLE during processing (the probe returned " + String(currentGen) + ") => the send is REFUSED EVEN IF it was numeric-and-different before");
          }
          if (currentGen !== ev.generation) {
            return reviewRefuse(P18_INGRESS_CODES.PRE_DELIVERY_GENERATION_STALE, "the reply belongs to connection generation " + String(ev.generation) + " but the current generation is " + String(currentGen) + " (the connection was REPLACED)");
          }
          // (8) ACCOUNT PRECISION — the verified account re-checked at
          // the send boundary: a non-string / null / mismatch => REFUSED.
          if (typeof opts.verifiedAccount === "function") {
            let authAccount: unknown = null;
            try { authAccount = opts.verifiedAccount(); } catch { authAccount = null; }
            if (typeof authAccount !== "string" || !authAccount || authAccount !== contract.account) {
              return reviewRefuse(P18_INGRESS_CODES.PRE_DELIVERY_ACCOUNT_UNVERIFIED, "the account signal became NON-VERIFIABLE during processing (the probe returned " + String(authAccount) + ") => the send is REFUSED EVEN IF it was verified before");
            }
          }
          // (9) LEDGER PRECISION — an UNREADABLE ledger (the probe THROWS)
          // is NEVER treated as "no state" => REFUSED.
          if (typeof opts.ledgerStateFor === "function") {
            try { opts.ledgerStateFor(corrPrec.sendId); } catch {
              return reviewRefuse(P18_INGRESS_CODES.PRE_DELIVERY_LEDGER_UNREADABLE, "the delivery ledger became UNREADABLE during processing => the send is REFUSED (unreadable is NEVER treated as \"no state\")");
            }
          }
        }
      }
      // P18-R08: the RECIPIENT-BOUND delivery (ADDITIVE, GATED). ABSENT =>
      // the baseline stands byte-identically. PRESENT => the delivery
      // contract is DERIVED FROM THE VERIFIED BINDING + the event: the
      // ACTUAL recipient identity comes from the event + the verified
      // binding (NEVER from content); an ordinary reply is destined
      // EXCLUSIVELY to the originating conversation.
      if (opts.recipientBoundDelivery === true) {
        const contract = deriveRecipientContract(binding, ev.eventId);
        if (!contract) {
          counters.recipientBindingRefusals += 1;
          return refuse(P18_INGRESS_CODES.RECIPIENT_CONTRACT_UNRESOLVABLE, "the recipient contract could NOT be derived from the verified binding — the delivery is REFUSED fail-closed (an unresolvable recipient NEVER delivers)", resolution.principalId, resolution.role, resolution.conversationScope);
        }
        // The ordinary reply: the destination check (the originating
        // conversation ONLY; a third-party destination would require the
        // DISTINCT explicitly-authorized operation — the ordinary path
        // NEVER carries one).
        const dest = checkDeliveryDestination(contract, { recipient: contract.recipient, conversation: contract.conversation, action: "reply" });
        if (!dest.ok) {
          counters.recipientBindingRefusals += 1;
          return refuse(String(dest.code ?? P18_INGRESS_CODES.THIRD_PARTY_DESTINATION_REFUSED), "the delivery destination was refused: " + String(dest.reason ?? ""), resolution.principalId, resolution.role, resolution.conversationScope);
        }
        const correlation = productionDeliveryCorrelation({ account: contract.account, conversation: contract.conversation, eventId: ev.eventId });
        const dl = opts.deliver({
          sendId: correlation.sendId,
          missionId: correlation.missionId,
          body: String(result?.text ?? ""),
          recipient: contract.recipient,
          account: contract.account,
          conversation: contract.conversation,
          principalId: contract.principalId,
          conversationScope: contract.conversationScope,
        });
        if (!dl.ok) {
          return refuse(P18_INGRESS_CODES.DELIVERY_FAILED, "the delivery back on the transport failed: " + String(dl.reason ?? dl.code ?? "unknown"), resolution.principalId, resolution.role, resolution.conversationScope);
        }
        counters.recipientBoundDeliveries += 1;
        counters.deliveries += 1;
        return { ok: true, code: resolution.code, principalId: resolution.principalId, role: resolution.role, conversationScope: resolution.conversationScope, text: String(result?.text ?? "") };
      }
      const sendId = "w21-send-" + ev.eventId;
      const dl = opts.deliver({ sendId, missionId: ev.eventId, body: String(result?.text ?? "") });
      if (!dl.ok) {
        return refuse(P18_INGRESS_CODES.DELIVERY_FAILED, "the delivery back on the transport failed: " + String(dl.reason ?? dl.code ?? "unknown"), resolution.principalId, resolution.role, resolution.conversationScope);
      }
      counters.deliveries += 1;
      return { ok: true, code: resolution.code, principalId: resolution.principalId, role: resolution.role, conversationScope: resolution.conversationScope, text: String(result?.text ?? "") };
    },

    counters(): P18IngressCounters { return { ...counters }; },
  };
}
