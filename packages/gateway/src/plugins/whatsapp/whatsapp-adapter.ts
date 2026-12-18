// SPEC-E001 / CONTRACT-FREEZE-E001 — Tranche E (Multichannel Integration) —
// E001_WHATSAPP_OFFICIAL_VERTICAL: WHATSAPP CHANNEL ADAPTER PLUGIN.
//
// GOVERNING PRINCIPLE (verdict): do NOT replicate the Telegram architecture —
// REUSE the accepted multichannel vertical (Shared Channel Runtime: Identity ·
// Pairing · Ingress · Delivery · Settlement) and implement ONLY the
// responsibilities specific to the new transport (WhatsApp Business Platform /
// Cloud API). FORBIDDEN: second identity model, second cognitive runtime,
// independent message broker, new subsystems, new dependencies, architecture
// redesign. AUTHORIZED: additive_adapter_integration. REQUIRED:
// existing_primitives_reuse.
//
// REUSES the frozen foundation UNCHANGED:
//   - ChannelAdapterContract + validateAdapterLoad (ordis-channels.ts /
//     ordis-contracts.ts §11);
//   - ChannelIdentityBindingStore + normalizeChannelInbound +
//     scopedSurfacesForBinding + isGroupOrPublicChannel (ordis-channels.ts);
//   - the shared Tranche E contracts (ordis-channel-runtime.ts):
//     ChannelAdapterIdentity, ChannelConversationDimensions,
//     frozenChannelSourceKind, ProcessingClaim, postRestartAction,
//     canAcknowledgeInbound, OutboundCorrelation (+ the outbound layer
//     ordis-outbound.ts — the SAME ledger, the SAME reserve/dispatch claim,
//     the SAME settlement/quiescence discipline);
//   - the EXISTING single-use PairingStore primitive (ordis-pairing.ts —
//     deriveBindingKey, verifySenderAgainstBinding, durableBindingRecordPresent,
//     KNOWN_PRIVATE_CHANNEL_KINDS; NO new pairing mechanism);
//   - PresenceEventLog (the EXISTING event log — durable persistence +
//     dedup; NO new subsystem, NO independent message broker).
//
// WHATSAPP-SPECIFIC RESPONSIBILITIES (the ONLY new code):
//   - the Cloud API transport seam (whatsapp-transport.ts — messages
//     send/receive, webhook inbound, media) + the controlled double;
//   - the official webhook payload grammar parse + the webhook ack
//     discipline (ack ONLY after the durable persistence — E-CF03);
//   - the WhatsApp conversation-type mapping (EXPLICIT classification;
//     group/public/unknown are REFUSED — never defaulted to private,
//     WA-02/E-CE06);
//   - the inbound pairing redemption over the TRANSPORT-derived sender +
//     conversation (WA-03, the SAME pattern the accepted Telegram vertical
//     uses over the EXISTING PairingStore).
//
// OPERATIONAL SURFACE:
//   - start/stop integrated into the Gateway lifecycle (plugins/whatsapp/
//     index.ts implements the frozen OHarnessPlugin shape);
//   - receive: verifiable origin (host-side VERIFIED binding ONLY — channel
//     metadata authorizes NOTHING) + dedup (dedupKey over the wamid) + ack
//     ONLY after durable persistence (E-CF03);
//   - send: authorized destination (RUNTIME registry — never model-chosen,
//     E-CE10) + authoritative correlation (E-CF04, ordis-outbound.ts);
//   - capabilities: a HOST-SIDE allowlist — a declared contract confers NO
//     privileges (validateAdapterLoad is a NECESSARY gate, NOT the only
//     activation condition);
//   - health: observable with EXPLICIT errors (never implicit);
//   - bounded-queue backpressure: an explicit refusal, never a silent drop;
//   - recovery: explicit uncertainty via the frozen postRestartAction — NO
//     blind resend, NO automatic resume;
//   - settlement/quiescence (WA-06): the ledger `delivery_reserved` marker +
//     the LIVE exclusive dispatch claim BEFORE the transport; a pending
//     settlement BLOCKS quiescence (ownership HELD — fail closed); a
//     persistence failure ROLLS BACK (no false settlement); premature
//     ownership release FORBIDDEN;
//   - credentials: the access token is protected (private field), REDACTED
//     from every log/audit/error string and ABSENT from the cognitive
//     context.
//
// ISOLATION (WA-07/E-N05): the first integration accepts VERIFIED PRIVATE
// conversations ONLY. Group/public conversations and PUBLIC channel kinds
// are REFUSED; an UNKNOWN conversation kind is REFUSED (never defaulted to
// private).
//
// TRANSPORT DISCLOSURE (WA-01): this environment holds NO real credentials.
// The official Cloud API transport is injectable (whatsapp-transport.ts) and
// the tests run against a CONTROLLED TRANSPORT DOUBLE — NOT real-platform
// validation. External prerequisites (Meta Business account, Cloud API
// credentials, dedicated number) are DECLARED (WHATSAPP_EXTERNAL_PREREQUISITES),
// never simulated; real_platform_validation stays NOT_PERFORMED.
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.

import * as fs from "node:fs";
import * as path from "node:path";
import crypto from "node:crypto";
import { atomicWrite } from "@o-harness/core";
import type {
  ChannelAdapterContract,
  ChannelIdentityBinding,
  PresenceEventLog,
  PresenceEventNormalizeInput,
} from "@o-harness/core";
import {
  ChannelIdentityBindingStore,
  isGroupOrPublicChannel,
  normalizeChannelInbound,
  scopedSurfacesForBinding,
  validateAdapterLoad,
} from "../../ordis-channels.ts";
import {
  canAcknowledgeInbound,
  frozenChannelSourceKind,
  postRestartAction,
} from "../../ordis-channel-runtime.ts";
import type {
  ChannelAdapterIdentity,
  ChannelConversationDimensions,
  ConversationKind,
  NamespacedBindingKey,
  OutboundKind,
  PostRestartAction,
  ProcessingClaim,
  SingleUsePairing,
} from "../../ordis-channel-runtime.ts";
import { OutboundCorrelationLedger } from "../../ordis-outbound.ts";
// The runtime-derived namespaced binding key (the SAME derivation the
// host-side pairing uses — the channel NEVER chooses it) + the sender-vs-
// binding identity comparison + the DURABLE binding proof (a fresh durable-
// record read — NEVER an in-memory get; fail closed).
import { deriveBindingKey, durableBindingRecordPresent, validateNamespacedBindingKey, verifySenderAgainstBinding, KNOWN_PRIVATE_CHANNEL_KINDS } from "../../ordis-pairing.ts";
import type { PairingStore as ChannelPairingStore } from "../../ordis-pairing.ts";
import type {
  OutboundCorrelationInput,
  OutboundDeliveryRecord,
  OutboundObservationPort,
  SupervisionSubjectRef,
} from "../../ordis-outbound.ts";
import type { WhatsAppTransport, WhatsAppInboundMessage, WhatsAppTemplateMessage, WhatsAppTemplateComponent } from "./whatsapp-transport.ts";
import { parseWhatsAppWebhookPayload } from "./whatsapp-transport.ts";

// ============================================================================
// Errors + constants
// ============================================================================

export class WhatsAppAdapterError extends Error {}
export class WhatsAppAdapterRefusalError extends WhatsAppAdapterError {}
/** Deterministic refusal (isolation / verifiable-origin / kind) — audited
 *  and acked (poison-message defence); the event is NEVER persisted. */
export class WhatsAppAdapterIsolationError extends WhatsAppAdapterRefusalError {}
/** Bounded-queue saturation — an EXPLICIT backpressure refusal (never a
 *  silent drop); the webhook is NOT acked, so redelivery is dedup-safe. */
export class WhatsAppAdapterBackpressureError extends WhatsAppAdapterError {}
export class WhatsAppAdapterStoreError extends WhatsAppAdapterError {}
export class WhatsAppAdapterCorruptionError extends WhatsAppAdapterStoreError {}

export const WHATSAPP_ADAPTER_ID = "whatsapp-channel-adapter";
export const WHATSAPP_ADAPTER_STORE_VERSION = 1;

/** The OFFICIAL 24-hour CUSTOMER SERVICE WINDOW (WA-09 — the platform
 *  messaging restriction, per the official Meta platform documentation):
 *  a NON-template (service) message may be sent ONLY inside the window
 *  that a USER message OPENS and RESETS; free-form proactive contact is
 *  FORBIDDEN outside the window. TEMPLATE messages (marketing/utility/
 *  authentication categories) may be sent at ANY time — the official
 *  proactive mechanism. DISCLOSURE: the platform's guarantee is NOT
 *  equivalent to the Telegram transport guarantee (Telegram allows
 *  free-form proactive sends anytime; WhatsApp FORBIDS them outside the
 *  window — the two transports are NEVER assumed equivalent). */
export const WHATSAPP_CUSTOMER_SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

/** WA-01 (DECLARED — never simulated): the external prerequisites a real-
 *  platform validation would REQUIRE. They are ABSENT in this environment;
 *  real_platform_validation stays NOT_PERFORMED while they do not exist. */
export const WHATSAPP_EXTERNAL_PREREQUISITES: readonly string[] = [
  "Meta Business account (business verification for production)",
  "WhatsApp Business Platform / Cloud API access",
  "a dedicated phone number (NOT on a normal WhatsApp)",
  "a Meta app with the WhatsApp product enabled",
  "API credentials: permanent token + Phone Number ID + HTTPS webhook + App Secret",
];

/** The adapter's DECLARED capabilities. A declaration confers NO privileges:
 *  the EFFECTIVE set is the host-side allowlist intersection (fail closed). */
export const WHATSAPP_DECLARED_CAPABILITIES: readonly string[] = [
  "receive.inbound",
  "send.outbound",
  "health.observe",
  "recovery.report",
];

/** Map the RAW platform conversation type onto the frozen ConversationKind
 *  EXPLICITLY (WA-02/E-CE06): "personal"/"private"/"dm" => private;
 *  "group" => group; "broadcast"/"public"/"channel" => public; ANYTHING
 *  ELSE => unknown (REFUSED — never defaulted to private). */
export function mapWhatsAppConversationType(rawType: string): ConversationKind {
  const t = String(rawType ?? "").toLowerCase();
  if (t === "personal" || t === "private" || t === "dm") return "private";
  if (t === "group") return "group";
  if (t === "broadcast" || t === "public" || t === "channel") return "public";
  return "unknown";
}

// ============================================================================
// Options + shapes
// ============================================================================

/** The structural port of the SHARED governed ingress seam (the real
 *  ChannelIngressSeam satisfies it structurally — the adapter NEVER invokes
 *  the cognitive runtime directly; it traverses the seam, which drives the
 *  EXISTING unified governed ingress). */
export interface WhatsAppIngressSeamPort {
  processInbound(
    input: PresenceEventNormalizeInput,
    addressing: {
      key: NamespacedBindingKey;
      conversation: ChannelConversationDimensions;
    },
  ): Promise<{ accepted: boolean; refusalReason?: string; eventId?: string; duplicate?: boolean }>;
}

export interface WhatsAppAdapterOptions {
  /** development_only_opt_in REQUIRED: anything other than true REFUSES
   *  construction (production_cutover: BLOCKED — no implicit activation). */
  developmentOnly: boolean;
  /** Gateway data dir; the adapter state lives under <stateDir>/. */
  stateDir: string;
  /** The access credential (the Cloud API permanent token). PROTECTED:
   *  private field, redacted from every log/audit/error string, absent from
   *  the cognitive context. Absent => construction refuses (E-CE14). */
  accessToken: string;
  /** The injectable official-API transport (the tests inject the controlled
   *  transport double — NOT real-platform validation). */
  transport: WhatsAppTransport;
  /** The EXISTING host-side binding store (ordis-channels.ts) — the ONLY
   *  source of a verifiable origin. */
  bindingStore: ChannelIdentityBindingStore;
  /** The EXISTING event log (durable persistence + dedup). */
  eventLog: PresenceEventLog;
  /** The authorized integration instance id (E-CF02 namespacing). */
  adapterInstanceId?: string;
  /** HOST-SIDE capability allowlist. Absent => NOTHING is effective (fail
   *  closed): a declared contract confers NO privileges. */
  capabilitiesAllowlist?: readonly string[];
  /** The outbound correlation ledger (default: a ledger under stateDir). */
  outboundLedger?: OutboundCorrelationLedger;
  /** The transport observation port authorizing "acknowledged" (CF-D04). */
  observationPort?: OutboundObservationPort;
  /** Bounded inbound queue depth (default 32). Saturation => an explicit
   *  backpressure refusal (never a silent drop). */
  maxQueueDepth?: number;
  /** Recovery input: whether a mission was already admitted for an event
   *  (wired by the Lead over the EXISTING admission/journal machinery).
   *  Absent => false (fail closed). */
  missionAdmittedFor?: (eventId: string) => boolean;
  /** Structured audit sink (audit.ts discipline — every refusal audited). */
  audit?: (event: string, detail: Record<string, unknown>) => void;
  /** Log sink (the credential is redacted before it reaches ANY sink). */
  log?: (line: string) => void;
  /** The SHARED governed ingress seam (structural port — the real
   *  ChannelIngressSeam satisfies it). The ONE owner of ingest in the
   *  operational path: persistence + dedup + durable ack + exclusive claim +
   *  unified governed turn + correlated response. Absent => ingest REFUSES
   *  (fail closed — NO duplicated ingest responsibility). Attach at
   *  construction OR via attachIngress(). */
  ingressSeam?: WhatsAppIngressSeamPort;
  /** The credential-verification gate: when true, start() REFUSES until the
   *  access credential has been VERIFIED through the transport identity
   *  probe (fail closed — the adapter NEVER becomes operational without
   *  verification; E-CE14). ABSENT (default false) keeps the legacy start()
   *  path BIT-IDENTICAL. */
  credentialVerificationRequired?: boolean;
  /** The host-composed channel pairing store — the EXISTING single-use
   *  PairingStore primitive (get/channelKindFor/redeem; NO new pairing
   *  mechanism). When present, the adapter INBOUND boundary recognizes an
   *  outstanding single-use pairing code carried by an ACTUAL authenticated
   *  WhatsApp message and REDEEMS it with the TRANSPORT-DERIVED sender +
   *  conversation (WA-03). ABSENT => the pairing-code recognition is
   *  DISABLED and the inbound path stays BIT-IDENTICAL (legacy_default
   *  PRESERVE). */
  channelPairingStore?: ChannelPairingStore;
  /** Test seam: clock. */
  now?: () => number;
}

/** One host-registered conversation (the RUNTIME destination registry — the
 *  ONLY legal send destinations; registration is a host-side act). */
export interface RegisteredConversation {
  conversationId: string;
  /** The host-side binding channel id (resolved to a VERIFIED binding at
   *  receive/send time — fail closed when unverified/revoked). */
  channelId: string;
  /** Conversation kind at registration time (private ONLY for the first
   *  integration). */
  kind: ConversationKind;
  registeredAt: number;
}

export interface WhatsAppSendInput {
  kind: OutboundKind;
  /** The conversation id — looked up in the RUNTIME registry; an
   *  unregistered destination refuses (a model-chosen destination authorizes
   *  NOTHING, E-CE10). */
  conversationId: string;
  /** The message content (the ledger preserves the content + its durable
   *  reference). */
  text: string;
  // ---- per-kind correlation parts (validated per kind, E-CF04) ----
  inboundEventId?: string;
  authenticatedRequestId?: string;
  subject?: SupervisionSubjectRef;
  subscriptionId?: string;
  missionId?: string;
  authoritativeEventId?: string;
  effectiveOutcome?: string;
  originalDeliveryId?: string;
  retryEvidence?: string;
  /** Optional caller-claimed destination; when present it MUST EQUAL the
   *  runtime-resolved destination (a claim authorizes NOTHING). */
  claimedDestination?: string;
  /** Optional media reference (the official Cloud API media send): the
   *  ledger content stays the text/caption; the gate dispatches the media
   *  through the SAME exclusive claim (ONE transport boundary). */
  mediaRef?: string;
  /** The OFFICIAL Cloud API TEMPLATE message shape (WA-09 — the platform
   *  messaging restriction): REQUIRED for PROACTIVE outbound kinds (a
   *  proactive NON-template send REFUSES with ZERO HTTP); optional for
   *  conversational replies (free-form text is the reply shape inside the
   *  customer service window). */
  template?: WhatsAppTemplateMessage;
}

export interface WhatsAppAdapterHealth {
  adapterId: string;
  adapterInstanceId: string;
  running: boolean;
  /** Cumulative webhook counters (observability; advisory only — the
   *  durability discipline lives in the event log + the ledger). */
  webhookBatches: number;
  processed: number;
  refused: number;
  duplicates: number;
  queueDepth: number;
  maxQueueDepth: number;
  /** The LAST explicit error (redacted) — never implicit. */
  lastError: string | null;
  consecutiveTransportFailures: number;
  openClaims: number;
  pendingDeliveries: number;
  updatedAt: number;
  /** The OFFICIAL 24-hour CUSTOMER SERVICE WINDOW (WA-09 — the platform
   *  messaging restriction): a NON-template (free-form) send is allowed
   *  ONLY inside the window (an USER message within 24h); template
   *  messages may be sent at ANY time. */
  customerServiceWindowMs: number;
  /** DECLARED degradation (WA-09): true when the window store could NOT be
   *  persisted durably (the window stays in-memory; a restart loses it =>
   *  non-template sends refuse — fail closed). */
  customerServiceWindowsDegraded: boolean;
  /** LOUD disclosure: transport validation in this environment is
   *  controlled-double based — NOT real-platform validation. */
  transportDisclosure: string;
}

interface AdapterStateFile {
  version: number;
  savedAt: number;
  webhookBatches: number;
  processed: number;
  refused: number;
  duplicates: number;
}

interface ClaimsFile {
  version: number;
  savedAt: number;
  claims: ProcessingClaim[];
}

/** The DURABLE destination-registry backing file — the runtime registry
 *  (#conversations) persisted so a conversation registered through the
 *  operational pairing CONTINUES after a restart. */
interface ConversationsFile {
  version: number;
  savedAt: number;
  conversations: RegisteredConversation[];
}

/** The DURABLE customer-service-window store (WA-09): per-conversation
 *  last USER-message timestamp (epoch ms). A NON-template (free-form) send
 *  is allowed ONLY while the window is OPEN (a USER message within 24h).
 *  VERSION DISCRIMINATOR (WA-BC04): version 2 — the PREVIOUS window
 *  implementation keyed the window by the PROCESSING clock; its persisted
 *  timestamps carry NO temporal authority and are CONSERVATIVELY INVALIDATED
 *  at load (the store starts EMPTY — no implicit window; fail closed). */
const CUSTOMER_SERVICE_WINDOWS_FILE_VERSION = 2;
interface CustomerServiceWindowsFile {
  version: number;
  savedAt: number;
  windows: Record<string, number>;
}

interface RecoveryEntry {
  eventId: string;
  claimId: string;
  claimState: ProcessingClaim["claimState"];
  action: PostRestartAction;
}

/** The webhook processing outcome (the official webhook ack discipline:
 *  `acknowledged` true => the webhook may be answered 200; false => the
 *  platform redelivers — the redelivery is dedup-safe, E-CF03/E-CE07). */
export interface WhatsAppWebhookResult {
  received: number;
  processed: number;
  duplicates: number;
  refused: number;
  acknowledged: boolean;
  /** Present when the ack was withheld (explicit reason — never silent). */
  reason?: string;
}

// ============================================================================
// The adapter
// ============================================================================

export class WhatsAppChannelAdapter {
  #opts: WhatsAppAdapterOptions;
  #identity: ChannelAdapterIdentity;
  #contract: ChannelAdapterContract;
  #accessToken: string;
  #transport: WhatsAppTransport;
  #bindingStore: ChannelIdentityBindingStore;
  #eventLog: PresenceEventLog;
  #ledger: OutboundCorrelationLedger;
  #conversations = new Map<string, RegisteredConversation>();
  #queue: WhatsAppInboundMessage[] = [];
  #running = false;
  #lastError: string | null = null;
  #consecutiveTransportFailures = 0;
  #claims = new Map<string, ProcessingClaim>();
  /** The attached governed ingress seam (the ONE owner of ingest in the
   *  operational path; null => ingest REFUSES — fail closed). */
  #ingress: WhatsAppIngressSeamPort | null;
  /** The in-flight webhook batch (NO re-entrancy; quiesce() awaits it
   *  before the ownership release). */
  #inFlight: Promise<WhatsAppWebhookResult> | null = null;
  /** The in-flight GATED dispatch counter — every delivery that rides the
   *  adapter gate registers BEFORE the transport send (quiesce() awaits it
   *  before the ownership release; fail closed). */
  #outboundInFlight = 0;
  /** The transport-boundary exclusivity marker: the deliveryIds whose
   *  dispatch is IN-FLIGHT at the gate OR whose durable settlement is
   *  PENDING. The marker is held until the DURABLE settlement (the ledger
   *  record LEAVES delivery_reserved) — NOT until the HTTP returns: a
   *  pending settlement BLOCKS quiescence (ownership HELD — fail closed;
   *  WA-06). It is NOT a third claim mechanism (the durable claim stays
   *  the ledger's reserve/dispatch claim). */
  #dispatchingDeliveries = new Set<string>();
  /** The OUTBOUND ADMISSION state — CLOSED by the EXISTING stop() lifecycle
   *  primitive: a NEW gated dispatch AFTER the admission closes REFUSES
   *  (fail closed). Operations ALREADY admitted BEFORE the admission closes
   *  COMPLETE through the drain (the gate NEVER aborts an admitted
   *  operation). The EXISTING start() RE-OPENS the admission. */
  #outboundAdmissionOpen = true;
  #stateFile: string;
  #claimsFile: string;
  #conversationsFile: string;
  #csWindowsFile: string;
  /** The customer-service-window store (WA-09): conversationId => last
   *  USER-message timestamp (epoch ms). OPEN = an USER message within 24h. */
  #csWindows = new Map<string, number>();
  /** DECLARED degradation flag (WA-09): the window store could NOT be
   *  persisted durably — the window stays IN-MEMORY (process lifetime); a
   *  restart LOSES it => the non-template sends REFUSE (fail closed) until
   *  a new USER message re-opens the window. */
  #csWindowsDegraded = false;
  /** Redelivery-safety guard (WA-09): the platform message ids (wamid)
   *  already counted as USER messages in THIS process lifetime — a webhook
   *  REDELIVERY never resets the window (the window resets on a NEW USER
   *  message only).
   *  DISCLOSURE (WA-BC04 — CORRECTED): this guard is IN-MEMORY ONLY — it
   *  is NOT persisted (the durable windows file carries ONLY the timestamp
   *  map; NO wamid registry exists). Identical-redelivery protection does
   *  NOT rely on the guard's persistence: the MONOTONIC original-timestamp
   *  rule is the durable authority — an older/equal timestamp NEVER extends
   *  the window, so a redelivery NEVER resets the window even after a
   *  restart. The guard is a bounded best-effort optimization within the
   *  process lifetime, NOT the durability mechanism. */
  #seenWamids = new Set<string>();
  #credentialVerified = false;
  #phoneNumberProfile: { phoneNumberId: string; displayName: string; verifiedName?: string } | null = null;
  #maxQueueDepth: number;
  #now: () => number;
  #counters = { webhookBatches: 0, processed: 0, refused: 0, duplicates: 0 };

  constructor(opts: WhatsAppAdapterOptions) {
    if (!isObj(opts)) throw new WhatsAppAdapterRefusalError("WhatsAppChannelAdapter requires an options object");
    // development_only_opt_in REQUIRED (no implicit activation;
    // production_cutover: BLOCKED).
    if (opts.developmentOnly !== true) {
      throw new WhatsAppAdapterRefusalError(
        "WhatsAppChannelAdapter: development_only_opt_in is REQUIRED (developmentOnly:true) — the adapter is a development-only seam (production_cutover: BLOCKED)",
      );
    }
    if (typeof opts.accessToken !== "string" || opts.accessToken.trim().length === 0) {
      throw new WhatsAppAdapterRefusalError("WhatsAppChannelAdapter: the access credential is required (absent or whitespace-only credentials refuse — E-CE14: NO false activation; no real-platform activation is simulated)");
    }
    if (!isObj(opts.transport) || opts.transport.platform !== "whatsapp") {
      throw new WhatsAppAdapterRefusalError("WhatsAppChannelAdapter: an official-API whatsapp transport must be injected (the controlled transport double is test-only — NOT real-platform validation)");
    }
    if (!opts.bindingStore || typeof opts.bindingStore.requireVerified !== "function") {
      throw new WhatsAppAdapterRefusalError("WhatsAppChannelAdapter: the EXISTING ChannelIdentityBindingStore must be wired (verifiable origin — no second identity model)");
    }
    if (!opts.eventLog || typeof opts.eventLog.appendChecked !== "function") {
      throw new WhatsAppAdapterRefusalError("WhatsAppChannelAdapter: the EXISTING PresenceEventLog must be wired (durable persistence + dedup — no independent message broker)");
    }
    if (typeof opts.stateDir !== "string" || opts.stateDir.length === 0) {
      throw new WhatsAppAdapterRefusalError("WhatsAppChannelAdapter: stateDir is required");
    }

    this.#opts = opts;
    this.#accessToken = opts.accessToken;
    this.#transport = opts.transport;
    this.#bindingStore = opts.bindingStore;
    this.#eventLog = opts.eventLog;
    this.#now = opts.now ?? (() => Date.now());
    this.#maxQueueDepth = Number.isInteger(opts.maxQueueDepth) && opts.maxQueueDepth! > 0 ? opts.maxQueueDepth! : 32;
    if (opts.ingressSeam !== undefined) {
      if (!opts.ingressSeam || typeof opts.ingressSeam.processInbound !== "function") {
        throw new WhatsAppAdapterRefusalError("WhatsAppChannelAdapter: ingressSeam must be a governed ingress seam with processInbound (fail closed; ONE owner of ingest)");
      }
      this.#ingress = opts.ingressSeam;
    } else {
      this.#ingress = null;
    }

    // ---- the frozen contract + identity (WA-02/E-CF01) ----
    this.#identity = {
      schemaVersion: "channel-adapter-identity-v1",
      platform: "whatsapp",
      adapterInstanceId: nonEmptyStr(opts.adapterInstanceId ?? "whatsapp-instance-01", "adapterInstanceId"),
      // FROZEN: authenticated inbound normalizes to "user" — the adapter can
      // NEVER choose a higher trust class through its own declaration.
      sourceKind: frozenChannelSourceKind(),
    };
    this.#contract = Object.freeze({
      schemaVersion: "channel-adapter-contract-v1" as const,
      adapterId: WHATSAPP_ADAPTER_ID,
      channelKind: "whatsapp",
      optIn: Object.freeze({ ownerOptIn: true as const }),
      outbound: Object.freeze({ scoped: true as const, auditable: true as const }),
      inboundNormalization: "presence-event-compatible" as const,
      capabilities: Object.freeze([...WHATSAPP_DECLARED_CAPABILITIES]),
    });
    // The adapter-load gate is a NECESSARY gate, NOT the only activation
    // condition: the contract must validate AND the declared source kind must
    // map onto the frozen trust vocabulary.
    const load = validateAdapterLoad(this.#contract, this.#identity.sourceKind);
    if (!load.ok) {
      throw new WhatsAppAdapterRefusalError("WhatsAppChannelAdapter refuses to load: " + String(load.reason));
    }
    if (this.#identity.sourceKind !== frozenChannelSourceKind()) {
      throw new WhatsAppAdapterRefusalError("WhatsAppChannelAdapter: the declared source kind is frozen (frozenChannelSourceKind) — a higher trust class through the adapter's own declaration is structurally impossible");
    }

    this.#ledger = opts.outboundLedger ?? new OutboundCorrelationLedger({
      stateDir: path.join(opts.stateDir, "outbound"),
      transportObserver: opts.observationPort,
      audit: opts.audit ? (d) => opts.audit!("outbound", { op: d.op, detail: d.detail }) : undefined,
    });

    fs.mkdirSync(opts.stateDir, { recursive: true, mode: 0o700 });
    this.#stateFile = path.join(opts.stateDir, "whatsapp-adapter-state.json");
    this.#claimsFile = path.join(opts.stateDir, "whatsapp-processing-claims.json");
    this.#conversationsFile = path.join(opts.stateDir, "whatsapp-conversations.json");
    this.#csWindowsFile = path.join(opts.stateDir, "whatsapp-customer-service-windows.json");
    this.#loadDurable();
  }

  // ---- accessors ----
  get contract(): ChannelAdapterContract { return this.#contract; }
  get identity(): ChannelAdapterIdentity { return { ...this.#identity }; }

  /** The EFFECTIVE capabilities: declared ∩ HOST allowlist. Fail closed —
   *  without a host allowlist NOTHING is effective (a declared contract
   *  confers NO privileges). */
  effectiveCapabilities(): readonly string[] {
    const allow = this.#opts.capabilitiesAllowlist;
    if (!Array.isArray(allow)) return [];
    return WHATSAPP_DECLARED_CAPABILITIES.filter((c) => allow.includes(c));
  }

  requireCapability(name: string): void {
    if (!this.effectiveCapabilities().includes(name)) {
      throw new WhatsAppAdapterRefusalError(`capability "${name}" is NOT in the host-side allowlist (the effective set is declared ∩ host-allowed; fail closed)`);
    }
  }

  // ---- lifecycle (Gateway integration) ----
  /** Attach the SHARED governed ingress seam AFTER construction (the
   *  Gateway composes the seam over the adapter identity + outbound). A
   *  SECOND attach refuses explicitly (ONE owner of ingest; no silent
   *  replacement). */
  attachIngress(seam: WhatsAppIngressSeamPort): void {
    if (!seam || typeof seam.processInbound !== "function") {
      throw new WhatsAppAdapterRefusalError("attachIngress: a governed ingress seam with processInbound is required (fail closed; ONE owner of ingest)");
    }
    if (this.#ingress) {
      throw new WhatsAppAdapterRefusalError("attachIngress: the governed ingress seam is ALREADY attached — a second attach refuses (ONE owner of ingest)");
    }
    this.#ingress = seam;
    this.#audit("whatsapp.ingress.attached", {});
  }

  start(): void {
    if (this.#running) throw new WhatsAppAdapterRefusalError("start: the adapter is already running");
    // The operational activation gate — when the host composition requires
    // it, the access credential MUST have been verified (the identity probe)
    // BEFORE the adapter becomes operational (fail closed; E-CE14). ABSENT
    // option => the legacy start() path is BIT-IDENTICAL.
    if (this.#opts.credentialVerificationRequired === true && !this.#credentialVerified) {
      throw new WhatsAppAdapterRefusalError("start: refused — the access credential is NOT verified (the identity-probe verification is REQUIRED before the adapter becomes operational — fail closed; call verifyCredential() first)");
    }
    this.#running = true;
    // The EXISTING lifecycle RE-OPENS the outbound admission.
    this.#outboundAdmissionOpen = true;
    this.#log("whatsapp adapter started (development-only seam; controlled-transport validation only — NOT real-platform validation; external prerequisites DECLARED)");
  }

  stop(): void {
    this.#running = false;
    // The EXISTING stop() CLOSES the outbound admission — a NEW gated
    // dispatch AFTER this point REFUSES (fail closed); the operations
    // ALREADY admitted COMPLETE through the drain (the gate NEVER aborts an
    // admitted operation — quiesce() still awaits them). Ownership is
    // CONSERVED (E-CE12): the release happens ONLY after the quiescence.
    this.#outboundAdmissionOpen = false;
    this.#log("whatsapp adapter stopped");
  }

  get running(): boolean { return this.#running; }

  /** The credential-verification probe — the transport identity probe runs
   *  BEFORE the adapter is declared operational. A transport WITHOUT the
   *  probe, a throw, or an unusable profile ALL REFUSE (fail closed — the
   *  adapter NEVER becomes operational without verification; E-CE14). The
   *  verified profile (NON-SECRET) is recorded for the audit (the credential
   *  itself stays private + redacted). */
  async verifyCredential(): Promise<{ phoneNumberId: string; displayName: string; verifiedName?: string }> {
    if (typeof this.#transport.getPhoneNumberProfile !== "function") {
      throw new WhatsAppAdapterRefusalError("verifyCredential: the transport exposes NO identity probe — the access credential CANNOT be verified — fail closed (the adapter NEVER becomes operational without verification)");
    }
    const profile = await this.#transport.getPhoneNumberProfile();
    if (!isObj(profile) || typeof profile.phoneNumberId !== "string" || profile.phoneNumberId.length === 0) {
      throw new WhatsAppAdapterRefusalError("verifyCredential: the identity probe returned NO usable phone-number identity — fail closed");
    }
    this.#phoneNumberProfile = { phoneNumberId: profile.phoneNumberId, displayName: typeof profile.displayName === "string" ? profile.displayName : "", ...(profile.verifiedName !== undefined ? { verifiedName: profile.verifiedName } : {}) };
    this.#credentialVerified = true;
    this.#audit("whatsapp.credential.verified", { phoneNumberId: this.#phoneNumberProfile.phoneNumberId });
    return this.#phoneNumberProfile;
  }

  get credentialVerified(): boolean { return this.#credentialVerified; }

  // ---- host-side conversation registry (runtime destinations) ----
  /** Register a conversation destination. HOST-SIDE act; the FIRST
   *  integration accepts PRIVATE conversations ONLY (group/public/unknown
   *  refuse at registration AND at receive — WA-07/E-CE06). */
  registerConversation(input: { conversationId: string; channelId: string; kind: ConversationKind }): RegisteredConversation {
    const conversationId = nonEmptyStr(input?.conversationId, "conversationId");
    const channelId = nonEmptyStr(input?.channelId, "channelId");
    const kind = input?.kind;
    if (kind !== "private") {
      throw new WhatsAppAdapterIsolationError(`registerConversation: the first integration accepts VERIFIED PRIVATE conversations ONLY — kind "${String(kind)}" is REFUSED (group/public channels are refused; an unknown kind is never defaulted to private — E-CE06)`);
    }
    const entry: RegisteredConversation = { conversationId, channelId, kind, registeredAt: this.#now() };
    this.#conversations.set(conversationId, entry);
    // WRITE-THROUGH — the runtime registry is persisted DURABLY (atomicWrite;
    // the SAME primitive the claims use), so a conversation registered
    // through the operational pairing CONTINUES after a restart. A
    // persistence failure ROLLS BACK the registration (fail closed — NO
    // registry entry that is NOT durable).
    try {
      this.#persistConversations();
    } catch (err) {
      this.#conversations.delete(conversationId);
      throw new WhatsAppAdapterStoreError("registerConversation: the destination registry could NOT be persisted (fail closed; the registration is rolled back): " + this.#redact(String((err as Error)?.message ?? err)));
    }
    this.#audit("whatsapp.conversation.registered", { conversationId, channelId });
    return entry;
  }

  #persistConversations(): void {
    const file: ConversationsFile = { version: WHATSAPP_ADAPTER_STORE_VERSION, savedAt: this.#now(), conversations: [...this.#conversations.values()] };
    atomicWrite(this.#conversationsFile, JSON.stringify(file, null, 2), 0o600);
  }

  /** Runtime destination lookup (the ONLY legal send destinations). */
  resolveDestination(conversationId: string): RegisteredConversation | null {
    return this.#conversations.get(String(conversationId)) ?? null;
  }

  /** READ-ONLY: the registered conversations BY VALUE (a copy — the
   *  registry is NEVER mutable through the return). */
  listRegisteredConversations(): RegisteredConversation[] {
    return [...this.#conversations.values()];
  }

  // ---- bounded inbound queue (backpressure) ----
  /** Enqueue ONE inbound message. Saturation => an EXPLICIT backpressure
   *  refusal (never a silent drop); the webhook is NOT acked, so
   *  redelivery is dedup-safe. */
  receive(msg: WhatsAppInboundMessage): void {
    if (!isObj(msg) || typeof msg.wamid !== "string" || msg.wamid.length === 0) {
      throw new WhatsAppAdapterRefusalError("receive: a message with a non-empty wamid (the platform message id — the dedup identity base) is required");
    }
    if (this.#queue.length >= this.#maxQueueDepth) {
      throw new WhatsAppAdapterBackpressureError(`receive: the bounded inbound queue is saturated (${this.#maxQueueDepth}) — explicit backpressure refusal (no silent drop; the webhook is NOT acked and redelivery is dedup-safe)`);
    }
    this.#queue.push(msg);
  }

  get queueDepth(): number { return this.#queue.length; }

  // ---- webhook inbound (official Cloud API webhook discipline) ----
  /** ONE webhook batch: parse the OFFICIAL Cloud API webhook payload ->
   *  bounded receive -> drain. The ack is given ONLY after the durable
   *  persistence of every processed event (E-CF03): `acknowledged` true =>
   *  the webhook may be answered 200; a transient failure withholds the ack
   *  => the platform redelivers and the redelivery is dedup-safe (E-CE07).
   *  NO re-entrancy: a second batch arriving while one is in-flight REFUSES
   *  explicitly (the ack is withheld; the redelivery is dedup-safe). */
  async handleWebhook(payload: unknown): Promise<WhatsAppWebhookResult> {
    if (this.#inFlight) {
      this.#audit("whatsapp.webhook.skipped", { reason: "a previous webhook batch is still in-flight (no re-entrancy)" });
      return { received: 0, processed: 0, duplicates: 0, refused: 0, acknowledged: false, reason: "a previous webhook batch is still in-flight" };
    }
    const cycle = this.#webhookCycle(payload);
    this.#inFlight = cycle;
    try {
      return await cycle;
    } finally {
      if (this.#inFlight === cycle) this.#inFlight = null;
    }
  }

  /** WA-06/E-CE12: await the in-flight webhook batch AND every in-flight
   *  GATED dispatch AND every PENDING-SETTLEMENT marker — the Gateway drain
   *  calls this BEFORE the ownership release; on timeout the caller HOLDS
   *  the ownership (fail closed — premature_ownership_release FORBIDDEN). A
   *  delivery started independently of the webhook path is NEVER untracked.
   *  The queue is NOT drained here: un-acked webhook deliveries keep their
   *  redelivery => dedup-safe (E-CE07). */
  async quiesce(timeoutMs = 10_000): Promise<{ quiescent: boolean; inFlight: boolean; queueDepth: number; outboundInFlight: number; pendingSettlement: number }> {
    const deadline = Date.now() + Math.max(0, timeoutMs);
    for (;;) {
      // The drain sweep — the exclusivity markers of DURABLY settled
      // deliveries are reconciled here; the markers of deliveries awaiting
      // durable settlement are KEPT (the record is STILL
      // delivery_reserved) and TRACKED as pendingSettlement — quiesce()
      // NEVER reports quiescent while a dispatch awaits its durable
      // settlement.
      this.#reconcileDispatchMarkers();
      const pendingSettlement = this.#dispatchingDeliveries.size;
      if (!this.#inFlight && this.#outboundInFlight <= 0 && pendingSettlement === 0) break;
      if (Date.now() >= deadline) {
        return { quiescent: false, inFlight: Boolean(this.#inFlight), queueDepth: this.#queue.length, outboundInFlight: this.#outboundInFlight, pendingSettlement };
      }
      await new Promise((r) => setTimeout(r, 10));
    }
    return { quiescent: true, inFlight: false, queueDepth: this.#queue.length, outboundInFlight: 0, pendingSettlement: 0 };
  }

  /** The DURABLE-SETTLEMENT reconciliation — the gate holds a delivery's
   *  exclusivity marker from admission until the claim is DURABLY settled
   *  (the ledger record LEAVES delivery_reserved: the receipt persisted or
   *  the explicit uncertainty recorded). A marker whose record already LEFT
   *  delivery_reserved is stale — the ownership ended AT the durable
   *  settlement, NOT at the HTTP completion. */
  #reconcileDispatchMarkers(): void {
    if (this.#dispatchingDeliveries.size === 0) return;
    for (const deliveryId of [...this.#dispatchingDeliveries]) {
      const rec = this.#ledger.get(deliveryId);
      if (!rec || rec.state !== "delivery_reserved") this.#dispatchingDeliveries.delete(deliveryId);
    }
  }

  async #webhookCycle(payload: unknown): Promise<WhatsAppWebhookResult> {
    this.requireCapability("receive.inbound");
    if (!this.#running) {
      // Transient family: the webhook is NOT acked (the platform redelivers;
      // the redelivery is dedup-safe).
      return { received: 0, processed: 0, duplicates: 0, refused: 0, acknowledged: false, reason: "the adapter is not running (start() first — Gateway lifecycle integration)" };
    }
    let messages: WhatsAppInboundMessage[];
    try {
      messages = parseWhatsAppWebhookPayload(payload);
    } catch (err) {
      // Deterministic parse failure: poison-message defence — audited +
      // acked (a retry NEVER fixes a malformed body); the event is NEVER
      // persisted.
      const why = this.#redact(String((err as Error)?.message ?? err));
      this.#audit("whatsapp.webhook.malformed", { reason: why });
      this.#counters.webhookBatches += 1;
      this.#counters.refused += 1;
      this.#persistCounters();
      return { received: 0, processed: 0, duplicates: 0, refused: 1, acknowledged: true, reason: "malformed webhook payload (deterministic refusal — audited + acked)" };
    }
    this.#counters.webhookBatches += 1;
    let received = 0, processed = 0, duplicates = 0, refused = 0;
    // BACKPRESSURE WITH VERIFIABLE PROGRESS (WA-BC06): the batch is received
    // INTO the bounded queue and DRAINED message-by-message — each message
    // is received + drained BEFORE the next receive, and ANY message
    // ALREADY queued (a previous aborted cycle / the direct receive seam)
    // is drained FIRST. A redelivery NEVER finds a saturated queue without
    // ever reaching processing; bounded memory is preserved (the queue
    // stages the batch incrementally, NEVER beyond its depth); NOTHING is
    // silently dropped (every message is processed, deterministically
    // refused, or the ack is withheld => the redelivery is dedup-safe).
    const drainQueued = async (): Promise<unknown> => {
      while (this.#queue.length > 0) {
        const queued = this.#queue.shift()!;
        try {
          const res = await this.#handleMessage(queued);
          processed += 1;
          if (res.duplicate) duplicates += 1;
        } catch (err) {
          if (err instanceof WhatsAppAdapterRefusalError) {
            // Deterministic refusal (isolation / verifiable origin / kind):
            // audited + acked (poison-message defence). The event is NEVER
            // persisted — there is NO principal binding to persist it under.
            refused += 1;
            this.#audit("whatsapp.inbound.refused", { wamid: queued.wamid, reason: this.#redact(String((err as Error)?.message ?? err)) });
          } else {
            // Transient failure (e.g. the durable write failed): the error
            // PROPAGATES (NO ack — the platform redelivers the batch and the
            // dedup makes that safe; E-CE07).
            return err;
          }
        }
      }
      return null;
    };
    // Verifiable progress BEFORE receiving: drain any message ALREADY
    // queued (a saturated queue is NEVER stranded for the redelivery).
    {
      const transient = await drainQueued();
      if (transient !== null) {
        this.#noteError(transient);
        this.#persistCounters();
        return { received, processed, duplicates, refused, acknowledged: false, reason: this.#redact(String((transient as Error)?.message ?? transient)) };
      }
    }
    // Receive (bounded) + drain, INTERLEAVED: each message is received into
    // the queue and drained BEFORE the next receive (a batch LARGER than
    // the queue depth makes verifiable progress instead of stranding a
    // partially-populated queue).
    for (const msg of messages) {
      try {
        this.receive(msg);
        received += 1;
      } catch (err) {
        this.#noteError(err);
        this.#persistCounters();
        return { received, processed, duplicates, refused, acknowledged: false, reason: this.#redact(String((err as Error)?.message ?? err)) };
      }
      const transient = await drainQueued();
      if (transient !== null) {
        this.#noteError(transient);
        this.#persistCounters();
        return { received, processed, duplicates, refused, acknowledged: false, reason: this.#redact(String((transient as Error)?.message ?? transient)) };
      }
    }
    this.#counters.processed += processed;
    this.#counters.refused += refused;
    this.#counters.duplicates += duplicates;
    this.#persistCounters();
    // The ack discipline (E-CF03): the webhook acknowledgement is given ONLY
    // after the durable persistence gate of the shared seam ran for every
    // processed event (canAcknowledgeInbound — the SAME frozen helper).
    const acknowledged = canAcknowledgeInbound(true);
    return { received, processed, duplicates, refused, acknowledged };
  }

  // ---- inbound handling (verifiable origin + isolation + dedup + ack) ----
  async #handleMessage(msg: WhatsAppInboundMessage): Promise<{ eventId?: string; duplicate: boolean }> {
    // 0. OFFICIAL GROUP ISOLATION (the Groups API discriminator): a message
    //    carrying the official messages[].group_id is a GROUP message (from =
    //    the PARTICIPANT who sent it) — REFUSED BEFORE ANY AUTHORITY MUTATION
    //    (no binding, no governed turn, no customer-service-window update;
    //    no operational group support is required). The check runs FIRST —
    //    before the kind classification, the pairing redemption and the
    //    window note.
    if (typeof msg.groupId === "string" && msg.groupId.length > 0) {
      throw new WhatsAppAdapterIsolationError(`inbound refused: the official webhook message carries the GROUP discriminator (group_id "${msg.groupId}") — group messages are refused BEFORE any authority mutation (NO binding, NO governed turn, NO customer-service-window update; no operational group support — official_api_only)`);
    }
    // 1. Conversation-kind isolation (WA-07/E-CE06): private ONLY; unknown
    //    REFUSES (never defaulted to private).
    const kind = mapWhatsAppConversationType(msg.conversation?.type);
    if (kind !== "private") {
      throw new WhatsAppAdapterIsolationError(`inbound refused: conversation kind "${kind}" (raw conversation type "${String(msg.conversation?.type)}") — the first integration accepts VERIFIED PRIVATE conversations ONLY; group/public are refused and an unknown kind is NEVER defaulted to private (E-CE06)`);
    }
    // 1a. WEBHOOK TRANSPORT IDENTITY (WA-01): the webhook's business identity
    //     (metadata.phone_number_id) MUST match the credential-VERIFIED
    //     phone-number identity (the identity probe). A webhook for ANOTHER
    //     business number is REFUSED WITHOUT MUTATIONS (fail closed — the
    //     event is NEVER persisted, the customer service window is NEVER
    //     noted). The check is enforced ONLY when the credential was
    //     VERIFIED (an unverified adapter keeps the legacy path).
    if (this.#phoneNumberProfile) {
      const expectedPhoneNumberId = this.#phoneNumberProfile.phoneNumberId;
      const webhookPhoneNumberId = typeof msg.businessPhoneNumberId === "string" ? msg.businessPhoneNumberId : "";
      if (webhookPhoneNumberId.length === 0 || webhookPhoneNumberId !== expectedPhoneNumberId) {
        throw new WhatsAppAdapterIsolationError(`inbound refused: the webhook business identity (phone_number_id "${webhookPhoneNumberId || "absent"}") does NOT match the credential-VERIFIED phone-number identity ("${expectedPhoneNumberId}") — a webhook for another business number is refused WITHOUT mutations (fail closed)`);
      }
    }
    // 1b. INBOUND-TRIGGERED PAIRING REDEMPTION (WA-03 — the external
    //     identity possession proof): when the host composed the channel
    //     pairing store, an inbound message carrying an outstanding
    //     single-use pairing code is recognized HERE — at the adapter
    //     inbound boundary, BEFORE the governed conversational seam (the
    //     binding does NOT exist yet for that conversation). The redemption
    //     derives the sender + conversation FROM THE TRANSPORT (this
    //     message — an actual authenticated WhatsApp message) — NEVER a
    //     caller-supplied value — and materialises the VERIFIED binding
    //     through the EXISTING single-use pairing primitive. The code
    //     message is CONSUMED by the redemption (audited + acked; it NEVER
    //     traverses the governed conversational seam). A message carrying NO
    //     outstanding code is UNAFFECTED (the normal governed path stays
    //     BIT-IDENTICAL).
    if (this.#opts.channelPairingStore) {
      const code = typeof msg.text === "string" ? msg.text.trim() : "";
      if (code.length > 0) {
        const pairing = this.#opts.channelPairingStore.get(code);
        if (pairing) {
          this.#redeemPairingFromTransport(pairing, msg);
          this.#audit("whatsapp.pairing.inbound_code_consumed", { wamid: msg.wamid, pairingId: pairing.pairingId, note: "the pairing code message is consumed by the inbound redemption — it NEVER enters the governed conversational seam" });
          return { duplicate: false };
        }
      }
    }
    // 2. Verifiable origin: the conversation must be host-registered AND
    //    resolve to a VERIFIED binding. Channel metadata (wa_id, conversation
    //    type, display name) authorizes NOTHING (E-CF01/D-N04).
    const entry = this.#conversations.get(msg.conversation.id);
    if (!entry) {
      throw new WhatsAppAdapterIsolationError(`inbound refused: conversation "${String(msg.conversation?.id)}" is NOT in the runtime registry — an unregistered conversation has NO verifiable origin (fail closed)`);
    }
    if (entry.kind !== "private") {
      throw new WhatsAppAdapterIsolationError(`inbound refused: registered conversation kind "${entry.kind}" is not private (E-CE06)`);
    }
    const binding: ChannelIdentityBinding | null = this.#bindingStore.requireVerified(entry.channelId);
    if (!binding) {
      throw new WhatsAppAdapterIsolationError(`inbound refused: the binding for conversation "${entry.conversationId}" is NOT verified (unverified/revoked => NO principal binding — E-CE03; fail closed)`);
    }
    if (isGroupOrPublicChannel(binding.channelKind)) {
      throw new WhatsAppAdapterIsolationError(`inbound refused: the binding channelKind "${binding.channelKind}" is a group/public channel kind (scoped surfaces only; the first integration refuses — E-CE06)`);
    }
    const surfaces = scopedSurfacesForBinding(binding);
    if (surfaces.length === 0) {
      throw new WhatsAppAdapterIsolationError("inbound refused: the verified binding grants NO surfaces (fail closed)");
    }
    // 2b. Sender-vs-binding identity comparison + DURABLE binding proof.
    //     The ACTUAL sender ref is UNTRUSTED channel metadata (E-CF01): it
    //     is COMPARED against the identity associated with the VERIFIED
    //     binding (the runtime-derived namespaced key's externalId,
    //     re-derived tamper-evidently) and REFUSES on mismatch/absence/
    //     in-memory-only binding (deterministic family: audited + acked —
    //     poison-message defence; the event is NEVER persisted). Durable
    //     presence is proven by a FRESH durable-record read of the binding
    //     store FILE (NEVER an in-memory get). The principal comes from the
    //     VERIFIED binding ONLY; sender and conversation stay DISTINCT.
    const senderCheck = verifySenderAgainstBinding({
      binding,
      observedExternalSenderRef: msg.externalSenderRef,
      durableRecordPresent: durableBindingRecordPresent(this.#bindingStore, entry.channelId),
    });
    if (!senderCheck.ok) {
      throw new WhatsAppAdapterIsolationError("inbound refused: " + String(senderCheck.refusalReason));
    }
    // 2c. The CUSTOMER SERVICE WINDOW (WA-09 — the platform messaging
    //     restriction): an ACTUAL USER message from a verified origin
    //     OPENS (and RESETS) the 24-hour window for the conversation.
    //     Recorded BEFORE the governed seam (a reply generated by the
    //     inbound's OWN turn traverses the gate while the window is
    //     ALREADY open). The window is keyed by the message's ORIGINAL
    //     timestamp (NEVER the processing clock) and updated MONOTONICALLY +
    //     DURABLY: a redelivery, a restart or an out-of-order delivery
    //     NEVER extends the temporal authority.
    this.#noteCustomerServiceWindow(msg.conversation.id, msg.wamid, msg.timestamp);
    // 3. Dedup identity (EI-12 retransmission identity; stable across
    //    webhook redeliveries — the wamid).
    const dedupKey = "whatsapp:" + this.#identity.adapterInstanceId + ":" + msg.wamid;
    // 4. Normalization through the FROZEN helper: the frozen source kind
    //    "user" (trust "authenticated"), the principal from the VERIFIED
    //    host-side binding, the content marked UNTRUSTED (D-07/§2.7).
    const normalized = normalizeChannelInbound({
      binding,
      text: typeof msg.text === "string" ? msg.text : "",
      dedupKey,
    });
    // 5. ONE owner of ingest: the SHARED governed seam drives persistence +
    //    dedup + the durable ack + the EXCLUSIVE claim + the unified governed
    //    turn + the correlated response. The adapter NEVER appends on its own
    //    here (NO duplicated ingest responsibility). Absent seam => REFUSE
    //    (fail closed; transient family: the ack is withheld => redelivery
    //    is dedup-safe).
    if (!this.#ingress) {
      throw new WhatsAppAdapterError(
        "inbound refused: NO governed ingress seam attached — the operational path MUST traverse the shared ChannelIngressSeam (ONE owner of ingest). The message is NOT acked (redelivery is dedup-safe)",
      );
    }
    // 6. The runtime-derived addressing: the namespaced key comes from the
    //    VERIFIED binding's canonical channelId (the runtime derivation —
    //    NEVER channel metadata); sender and conversation stay DISTINCT.
    const key = this.#deriveIngressKey(binding);
    const addressing = {
      key,
      conversation: {
        schemaVersion: "channel-conversation-dimensions-v1" as const,
        conversationKind: "private" as const,
        externalSenderRef: typeof msg.externalSenderRef === "string" ? msg.externalSenderRef : "",
        conversationId: msg.conversation.id,
      },
    };
    const res = await this.#ingress.processInbound(normalized, addressing);
    if (!res.accepted) {
      if (res.eventId) {
        // Persisted but the governed turn / delivery failed: transient
        // family — NO ack (the claim stays explicit-uncertain; a redelivery
        // is a dedup HIT => NO second turn; E-CE09).
        throw new WhatsAppAdapterError(
          "inbound: the governed ingress did NOT accept (explicit uncertainty — NO blind replay, E-CE09): " + String(res.refusalReason ?? ""),
        );
      }
      // Pre-persistence refusal (no verified+durable binding / isolation /
      // trust dimensions): deterministic — audited + acked (poison-message
      // defence); the event is NEVER persisted.
      throw new WhatsAppAdapterIsolationError(
        "inbound refused by the governed ingress (fail closed): " + String(res.refusalReason ?? ""),
      );
    }
    return { eventId: res.eventId, duplicate: res.duplicate === true };
  }

  /** Derive the namespaced ingress key from the VERIFIED binding's
   *  canonical channelId (the runtime derivation the host-side pairing uses
   *  — the channel NEVER chooses it). A non-canonical or mismatched key
   *  REFUSES (deterministic; fail closed). */
  #deriveIngressKey(binding: ChannelIdentityBinding): NamespacedBindingKey {
    const canonical = String(binding?.channelId ?? "");
    const parts = canonical.split("\u0000");
    if (parts.length !== 3) {
      throw new WhatsAppAdapterIsolationError(
        "inbound refused: the binding channelId is NOT a runtime-derived namespaced canonical key — fail closed",
      );
    }
    const [platform, instanceId, externalId] = parts;
    if (platform !== "whatsapp" || instanceId !== this.#identity.adapterInstanceId || !externalId) {
      throw new WhatsAppAdapterIsolationError(
        "inbound refused: the namespaced binding key does NOT match this adapter instance — fail closed",
      );
    }
    return deriveBindingKey("whatsapp", this.#identity.adapterInstanceId, externalId);
  }

  /** The INBOUND-TRIGGERED pairing redemption (WA-03): the possession proof
   *  of the EXTERNAL identity. The sender + conversation are derived FROM
   *  THE TRANSPORT (this message — an actual authenticated WhatsApp
   *  message): the transport reveals the TRUE sender (the sender wa_id) +
   *  conversation (the 1:1 chat id). A caller-supplied conversation id
   *  authorizes NOTHING here: the pairing's intended namespace must be
   *  CONFIRMED BY THE TRANSPORT — a mismatch REFUSES BEFORE the pairing is
   *  consumed (the caller-supplied intent is NEVER the trusted
   *  destination). Fail-closed throughout (conservative refusal): an absent
   *  transport identity, a violated private-identity invariant, a mismatched
   *  namespace, a non-private pairing kind or ANY store failure => NO
   *  binding (deterministic family: audited + acked — poison-message
   *  defence). The EXISTING single-use pairing primitive is REUSED
   *  (get/channelKindFor/redeem — NO new pairing mechanism); the principal
   *  comes ONLY from the pairing's host-issued boundPrincipalId — the
   *  transport NEVER supplies a principal (E-CF01). */
  #redeemPairingFromTransport(pairing: SingleUsePairing, msg: WhatsAppInboundMessage): void {
    const store = this.#opts.channelPairingStore;
    if (!store) {
      throw new WhatsAppAdapterRefusalError("inbound pairing redemption refused: NO channel pairing store composed (fail closed)");
    }
    const transportConversation = String(msg.conversation?.id ?? "");
    const transportSender = typeof msg.externalSenderRef === "string" ? msg.externalSenderRef : "";
    if (!transportConversation || !transportSender) {
      throw new WhatsAppAdapterIsolationError("inbound pairing redemption refused: the transport revealed NO sender/conversation identity — a pairing REQUIRES the transport-derived identity (fail closed)");
    }
    if (transportSender !== transportConversation) {
      throw new WhatsAppAdapterIsolationError(`inbound pairing redemption refused: the transport sender "${transportSender}" does NOT match the transport conversation "${transportConversation}" — the private-identity invariant is violated; the pairing is NOT consumed (fail closed)`);
    }
    // The intended namespace must be CONFIRMED BY THE TRANSPORT: the
    // caller-supplied conversation id (the issue-time intent) is NOT the
    // trusted destination — the transport decides.
    if (transportConversation !== pairing.key.externalId) {
      throw new WhatsAppAdapterIsolationError(`inbound pairing redemption refused: the transport conversation "${transportConversation}" does NOT match the pairing's intended namespace "${pairing.key.externalId}" — NO possession proof; the pairing is NOT consumed (fail closed)`);
    }
    // The ENTIRE namespaced key must correspond to THIS adapter BEFORE the
    // pairing is consumed (WA-03): platform + adapterInstanceId + externalId
    // + canonical form (the EXISTING runtime derivation — the channel NEVER
    // chooses it; the canonical form is RE-DERIVED and compared). Possessing
    // the SAME external identity on ANOTHER platform / ANOTHER adapter
    // instance is NOT proof of the same identity HERE (E-CE02): such a
    // pairing is REFUSED and NOT consumed (fail closed).
    const pairingKeyValidation = validateNamespacedBindingKey(pairing.key);
    let expectedCanonical = "";
    try {
      expectedCanonical = deriveBindingKey("whatsapp", this.#identity.adapterInstanceId, pairing.key.externalId).canonical;
    } catch {
      throw new WhatsAppAdapterIsolationError("inbound pairing redemption refused: the pairing key CANNOT be re-derived for this adapter instance (fail closed) — the pairing is NOT consumed");
    }
    if (pairingKeyValidation !== null || pairing.key.platform !== "whatsapp" || pairing.key.adapterInstanceId !== this.#identity.adapterInstanceId || pairing.key.canonical !== expectedCanonical) {
      throw new WhatsAppAdapterIsolationError(`inbound pairing redemption refused: the pairing's namespaced key does NOT belong to THIS WhatsApp adapter instance (platform "${String(pairing.key.platform)}" / adapterInstanceId "${String(pairing.key.adapterInstanceId)}"${pairingKeyValidation !== null ? " / " + pairingKeyValidation : ""}) — a pairing of another platform/instance with the SAME external ID is NOT a possession proof; the pairing is NOT consumed (fail closed)`);
    }
    // PRIVATE kind ONLY (E-CE06) — checked BEFORE the pairing is consumed
    // (the first integration registers PRIVATE conversations ONLY; the
    // pairing is NOT consumed on a kind refusal).
    const channelKind = store.channelKindFor(pairing.pairingId) ?? "";
    if (!KNOWN_PRIVATE_CHANNEL_KINDS.includes(channelKind)) {
      throw new WhatsAppAdapterIsolationError(`inbound pairing redemption refused: the pairing channelKind "${channelKind}" is NOT private (E-CE06; the pairing is NOT consumed — fail closed)`);
    }
    // The durable single-use redemption — the EXISTING primitive (the
    // consumption marker is DURABLE before the binding; the gateway-owned
    // ownership gate backs concurrent protection). EVERY store failure
    // refuses (deterministic family): an expired/consumed/replayed pairing
    // NEVER produces a verified binding.
    let binding: ChannelIdentityBinding;
    try {
      binding = store.redeem(pairing.pairingId, { redeemedBy: "whatsapp-transport-inbound:" + transportSender });
    } catch (err) {
      throw new WhatsAppAdapterIsolationError("inbound pairing redemption refused: the single-use redemption FAILED (" + this.#redact(String((err as Error)?.message ?? err)) + ") — NO binding materialises (fail closed)");
    }
    // The conversation becomes a LEGAL destination (the SAME registration
    // act the host-side redemption performs — the runtime destination
    // registry is DURABLE, E-CE10).
    this.registerConversation({ conversationId: pairing.key.externalId, channelId: binding.channelId, kind: "private" });
    // The pairing-code message IS an ACTUAL USER message (WA-09): it OPENS
    // (resets) the 24-hour customer service window for the conversation
    // (the window is keyed by the message's ORIGINAL timestamp — NEVER the
    // processing clock).
    this.#noteCustomerServiceWindow(transportConversation, msg.wamid, msg.timestamp);
    this.#audit("whatsapp.pairing.inbound_redeemed", { pairingId: pairing.pairingId, principalId: binding.principalId, canonicalKey: binding.channelId, conversationId: pairing.key.externalId, senderRef: transportSender, note: "transport-derived sender + conversation — the external-identity possession proof" });
  }

  // ---- outbound (E-CF04 correlation; runtime-determined destination) ----
  async send(input: WhatsAppSendInput): Promise<OutboundDeliveryRecord> {
    this.requireCapability("send.outbound");
    if (!isObj(input)) throw new WhatsAppAdapterRefusalError("send: an input object is required");
    // 1. The destination is RUNTIME-determined (E-CE10): the runtime
    //    registry is the ONLY legal destination source; a model-chosen or
    //    caller-claimed destination authorizes NOTHING.
    const entry = this.resolveDestination(input?.conversationId);
    if (!entry) {
      throw new WhatsAppAdapterRefusalError(`send refused: conversation "${String(input?.conversationId)}" is NOT in the runtime registry — the destination is RUNTIME-determined (E-CE10); an unregistered destination refuses`);
    }
    if (entry.kind !== "private") {
      throw new WhatsAppAdapterIsolationError(`send refused: the destination conversation kind "${entry.kind}" is not private (E-CE06)`);
    }
    const binding = this.#bindingStore.requireVerified(entry.channelId);
    if (!binding) {
      throw new WhatsAppAdapterIsolationError(`send refused: the binding for destination "${entry.conversationId}" is NOT verified (fail closed — E-CE03)`);
    }
    const destinationRef = "whatsapp:" + this.#identity.adapterInstanceId + ":" + entry.conversationId;
    if (input.claimedDestination !== undefined && input.claimedDestination !== destinationRef) {
      throw new WhatsAppAdapterRefusalError("send refused: the claimed destination does NOT match the runtime-resolved destination (a claim authorizes NOTHING — E-CE10)");
    }
    // 1b. WA-09 — the platform messaging restriction (conservative refusal:
    //     ZERO HTTP AND NO ledger record on refusal):
    //     - PROACTIVE kinds (mission_notification, supervision_result,
    //       cancellation, delivery_retry — anything that CONTACTS the user
    //       rather than ANSWERING it): the platform FORBIDS free-form
    //       proactive contact => the official TEMPLATE shape is REQUIRED
    //       (template messages may be sent at ANY time). A proactive
    //       NON-template send REFUSES (audited; ZERO HTTP; NO record).
    //     - CONVERSATIONAL REPLIES ANSWER the user: free-form is allowed
    //       ONLY inside the 24-hour CUSTOMER SERVICE WINDOW (the last USER
    //       message within 24h; each USER message opens/resets it).
    //       Outside the window => REFUSAL (audited; ZERO HTTP).
    let validatedTemplate: WhatsAppTemplateMessage | undefined;
    if (input.kind === "conversational_reply") {
      this.#requireCustomerServiceWindowOpen(entry.conversationId, "send");
    } else {
      if (input.template === undefined) {
        this.#audit("whatsapp.outbound.refused", { where: "send", kind: String(input.kind), conversationId: entry.conversationId, reason: "a PROACTIVE outbound kind REQUIRES the official TEMPLATE shape (WA-09)" });
        throw new WhatsAppAdapterRefusalError(`send refused: the outbound kind "${String(input.kind)}" is PROACTIVE contact — the platform messaging restriction (WA-09) FORBIDS free-form proactive contact outside the customer service window => the official TEMPLATE shape is REQUIRED (ZERO HTTP; audited)`);
      }
      validatedTemplate = validateWhatsAppTemplate(input.template, "send refused: the PROACTIVE outbound kind requires the official TEMPLATE shape (WA-09)");
    }
    // 2. Per-kind correlation input (E-CF04) — the outbound layer refuses
    //    every missing per-kind identity (a conversational reply NEVER
    //    carries a synthetic mission/subscription). The claim BINDS the
    //    authorized payload surfaces (WA-BC03): the validated template +
    //    the media reference ride the LEDGER claim — the transport gate
    //    cross-checks EVERY presented datum against them (a datum the claim
    //    does NOT authorize NEVER reaches the transport).
    const correlationInput = this.#buildCorrelationInput(input, destinationRef, validatedTemplate);
    const record = this.#ledger.reserve(correlationInput);
    if (record.state !== "delivery_reserved") {
      // An idempotent re-reserve of an already-dispatched delivery: NO
      // blind resend (automatic_resume FORBIDDEN).
      return record;
    }
    // 3. The dispatch RIDES THE ONE TRANSPORT GATE — send() NEVER calls the
    //    transport directly (the gate is INESCAPABLE): the gate verifies the
    //    durable delivery identity + the ledger's EXCLUSIVE dispatch claim,
    //    the capability, the RUNTIME-resolved destination, the private kind
    //    and the CURRENT verified binding, and tracks the dispatch for
    //    quiescence. A platform-API acceptance is NOT the user reading the
    //    message (E-CF04) — the record stays "sent".
    let acceptance;
    try {
      acceptance = await this.dispatchThroughGate({ conversationId: entry.conversationId, text: String(input.text ?? ""), deliveryId: record.deliveryId, ...(input.mediaRef !== undefined ? { mediaRef: input.mediaRef } : {}), ...(validatedTemplate !== undefined ? { template: validatedTemplate } : {}) });
    } catch (err) {
      try { this.#ledger.markUncertain(record.deliveryId, "the gated dispatch failed: " + this.#redact(String((err as Error)?.message ?? err))); } catch { /* a record already settled by another authoritative path is NEVER overwritten */ }
      this.#noteError(err);
      throw new WhatsAppAdapterError("send failed (explicit uncertainty recorded — NO blind resend): " + this.#redact(String((err as Error)?.message ?? err)));
    }
    if (!acceptance || acceptance.accepted !== true) {
      const why = "the transport refused the send" + (acceptance?.error ? ": " + acceptance.error : "");
      try { this.#ledger.markUncertain(record.deliveryId, why); } catch { /* a record already settled by another authoritative path is NEVER overwritten */ }
      throw new WhatsAppAdapterRefusalError("send refused: " + why + " (explicit uncertainty recorded — NO blind resend)");
    }
    const dispatched = this.#ledger.dispatch(record.deliveryId, {
      kind: "whatsapp-cloud-api-acceptance",
      ref: String(acceptance.transportRef),
      acceptedAt: acceptance.acceptedAt,
    });
    this.#audit("whatsapp.outbound.sent", { deliveryId: dispatched.deliveryId, kind: dispatched.kind, correlationId: dispatched.correlationId, note: "platform acceptance — NOT a user read" });
    return dispatched;
  }

  /** The GATED transport dispatch — the ONE transport boundary EVERY
   *  delivery rides (conversational reply AND mission notification AND the
   *  ledger-reserve path). The gate applies the checks (send.outbound
   *  capability + RUNTIME-resolved destination + private kind + the CURRENT
   *  verified binding at execution time) AND CONSUMES the durable delivery
   *  identity: the input MUST carry the ledger `deliveryId` and the gate
   *  VERIFIES the EXCLUSIVE dispatch claim is ACTIVE for it (the ledger
   *  state delivery_reserved + the live claim — the SAME reserve/dispatch
   *  claim primitive; NO third claim mechanism) BEFORE the transport send.
   *  An UNCLAIMED or ALREADY-SETTLED delivery is UNREACHABLE through the
   *  gate; a concurrent second dispatch of the SAME delivery is refused
   *  (boundary exclusivity). The dispatch registers for QUIESCENCE tracking
   *  (quiesce() awaits it — a delivery started independently of the webhook
   *  path is NEVER untracked). A transport throw PROPAGATES (the caller
   *  records the explicit uncertainty — NO blind resend). The transport
   *  carries EXCLUSIVELY the ledger-AUTHORIZED destination + content (the
   *  claim is the authority — a caller-supplied mismatch REFUSES with ZERO
   *  HTTP); the exclusivity is held until the DURABLE settlement (NOT the
   *  HTTP completion); the OUTBOUND ADMISSION gate refuses a NEW dispatch
   *  AFTER stop() closed the admission (already-admitted operations COMPLETE
   *  through the drain). */
  async dispatchThroughGate(input: { conversationId: string; text: string; deliveryId: string; mediaRef?: string; template?: WhatsAppTemplateMessage }): Promise<{ accepted: boolean; transportRef?: string; acceptedAt?: number; error?: string }> {
    this.requireCapability("send.outbound");
    if (!isObj(input)) throw new WhatsAppAdapterRefusalError("dispatchThroughGate: an input object is required");
    // 0. The DURABLE delivery identity is REQUIRED — the gate is unreachable
    //    with an unclaimed delivery (fail closed).
    const deliveryId = nonEmptyStr(input.deliveryId, "deliveryId (the durable delivery identity — the gate is unreachable with an unclaimed delivery)");
    // 0b. The OUTBOUND ADMISSION gate — a NEW dispatch request AFTER the
    //     adapter's EXISTING stop() CLOSED the admission REFUSES (fail
    //     closed). Operations ALREADY admitted BEFORE the admission closed
    //     COMPLETE through the drain.
    if (!this.#outboundAdmissionOpen) {
      throw new WhatsAppAdapterRefusalError(`dispatchThroughGate refused: the adapter's OUTBOUND ADMISSION is CLOSED (stop initiated — the adapter is draining): a NEW dispatch request REFUSES (fail closed); operations admitted BEFORE the admission closed complete through the drain`);
    }
    // 1. The destination is RUNTIME-determined (E-CE10): the runtime
    //    registry is the ONLY legal destination source; an unregistered
    //    destination refuses.
    const entry = this.resolveDestination(input.conversationId);
    if (!entry) {
      throw new WhatsAppAdapterRefusalError(`dispatchThroughGate refused: conversation "${String(input.conversationId)}" is NOT in the runtime registry — the destination is RUNTIME-determined (E-CE10); an unregistered destination refuses`);
    }
    if (entry.kind !== "private") {
      throw new WhatsAppAdapterIsolationError(`dispatchThroughGate refused: the destination conversation kind "${entry.kind}" is not private (E-CE06)`);
    }
    // 2. CURRENT authority verified at execution time (fail closed — a
    //    binding verified ONCE at pairing is NOT enough if it is no longer
    //    verified at dispatch; E-CE03).
    const binding = this.#bindingStore.requireVerified(entry.channelId);
    if (!binding) {
      throw new WhatsAppAdapterIsolationError(`dispatchThroughGate refused: the binding for destination "${entry.conversationId}" is NOT verified at execution time (fail closed)`);
    }
    // 3. The EXCLUSIVE dispatch claim is VERIFIED ACTIVE in the SHARED
    //    ledger BEFORE the transport send (the SAME claim primitive
    //    reserve/dispatch use). An unclaimed / already-settled delivery
    //    NEVER reaches the transport.
    if (this.#dispatchingDeliveries.has(deliveryId)) {
      const markerRecord = this.#ledger.get(deliveryId);
      if (markerRecord && markerRecord.state === "delivery_reserved") {
        throw new WhatsAppAdapterRefusalError(`dispatchThroughGate refused: delivery "${deliveryId}" carries an EXCLUSIVE dispatch that is IN-FLIGHT / NOT yet durably settled — the gate is exclusive until the DURABLE receipt persists (fail closed)`);
      }
      this.#dispatchingDeliveries.delete(deliveryId);
    }
    const claimRecord = this.#ledger.get(deliveryId);
    if (!claimRecord || claimRecord.state !== "delivery_reserved" || !claimRecord.dispatchClaim) {
      throw new WhatsAppAdapterRefusalError(`dispatchThroughGate refused: delivery "${deliveryId}" does NOT carry an ACTIVE exclusive dispatch claim in the outbound ledger (state: ${claimRecord ? claimRecord.state : "unknown"}) — an unclaimed or already-settled delivery NEVER reaches the transport (fail closed)`);
    }
    // 3b. The AUTHORITATIVE destination + content — the claim record is the
    //     AUTHORITY: the caller-supplied destination / content are
    //     CROSS-CHECKED against the ledger-AUTHORIZED values (a mismatch is
    //     a forgery/tamper => REFUSE with ZERO HTTP) and the transport sends
    //     EXCLUSIVELY the ledger-authorized data.
    const authorizedDestinationRef = "whatsapp:" + this.#identity.adapterInstanceId + ":" + entry.conversationId;
    if (claimRecord.authorizedDestination !== authorizedDestinationRef) {
      throw new WhatsAppAdapterRefusalError(`dispatchThroughGate refused: the caller-supplied destination does NOT match the ledger-AUTHORIZED destination of claim "${deliveryId}" (authorized: "${claimRecord.authorizedDestination}"; presented: "${authorizedDestinationRef}") — the transport sends ONLY the ledger-authorized data (fail closed)`);
    }
    const authorizedContent = String(claimRecord.content ?? "");
    const presentedContent = String(input.text ?? "");
    if (presentedContent !== authorizedContent) {
      throw new WhatsAppAdapterRefusalError(`dispatchThroughGate refused: the caller-supplied content does NOT match the ledger-AUTHORIZED content of claim "${deliveryId}" — the transport sends ONLY the ledger-authorized data (fail closed)`);
    }
    // 3c. WA-09 — the platform messaging restriction (defense in depth at
    //     the transport boundary): the LEDGER-AUTHORIZED kind decides the
    //     rule. conversational_reply: free-form allowed ONLY inside the
    //     24-hour CUSTOMER SERVICE WINDOW. ANY other kind is PROACTIVE
    //     contact => the official TEMPLATE shape is REQUIRED — AND the
    //     template MUST be the one the LEDGER CLAIM AUTHORIZED (WA-BC03: a
    //     syntactically valid template is NOT an authorized template). The
    //     claim binds the authorized template surface at RESERVE
    //     (detail.authorizedTemplate); a presented template that the claim
    //     does NOT authorize / that was ALTERED AFTER the reservation =>
    //     CONSERVATIVE REFUSAL (ZERO transport calls; audited).
    const authorizedKind = String(claimRecord.kind ?? "");
    let gateTemplate: WhatsAppTemplateMessage | undefined;
    if (authorizedKind === "conversational_reply") {
      this.#requireCustomerServiceWindowOpen(entry.conversationId, "dispatchThroughGate");
    } else {
      const authorizedTemplateRaw = claimRecord.detail.authorizedTemplate;
      if (authorizedTemplateRaw === undefined) {
        this.#audit("whatsapp.outbound.refused", { where: "dispatchThroughGate", deliveryId, kind: authorizedKind, reason: "the ledger claim authorizes NO TEMPLATE surface (WA-BC03 — conservative refusal)" });
        throw new WhatsAppAdapterRefusalError(`dispatchThroughGate refused: the ledger claim "${deliveryId}" authorizes NO TEMPLATE surface — a PROACTIVE send REQUIRES the authorized TEMPLATE shape (WA-09/WA-BC03; ZERO HTTP)`);
      }
      const authorizedTemplate = validateWhatsAppTemplate(authorizedTemplateRaw, "dispatchThroughGate refused: the ledger-AUTHORIZED template has an invalid shape (WA-09)");
      if (input.template !== undefined) {
        const presentedTemplate = validateWhatsAppTemplate(input.template, "dispatchThroughGate refused: the PROACTIVE outbound kind requires the official TEMPLATE shape (WA-09)");
        if (!sameJsonPayload(presentedTemplate, authorizedTemplate)) {
          this.#audit("whatsapp.outbound.refused", { where: "dispatchThroughGate", deliveryId, kind: authorizedKind, reason: "the presented template does NOT match the ledger-AUTHORIZED template (altered AFTER the reservation — WA-BC03)" });
          throw new WhatsAppAdapterRefusalError(`dispatchThroughGate refused: the presented template does NOT match the ledger-AUTHORIZED template of claim "${deliveryId}" — the transport sends ONLY the ledger-authorized payload (a template altered AFTER the reservation NEVER reaches the transport; ZERO HTTP)`);
        }
      }
      // The CLAIM's template rides to the transport — NEVER the caller's
      // object (the durable claim is the ONLY authority).
      gateTemplate = authorizedTemplate;
    }
    // 3d. The AUTHORIZED MEDIA surface (WA-BC03 / WA-BC03-R): the send mode
    //     is DERIVED from the AUTHORIZED payload (the ledger claim) — NEVER
    //     from the optional presence of the caller's fields. A presented
    //     mediaRef must be the one the claim authorized at reserve (detail.
    //     authorizedMediaRef); an unauthorized / altered media reference =>
    //     CONSERVATIVE REFUSAL (ZERO transport calls; audited). A claim that
    //     authorized a media surface dispatches MEDIA even when the caller
    //     OMITS the mediaRef (NO implicit downgrade to a text send).
    const authorizedMediaRefRaw = claimRecord.detail.authorizedMediaRef;
    const authorizedMediaRef = typeof authorizedMediaRefRaw === "string" && authorizedMediaRefRaw.length > 0 ? authorizedMediaRefRaw : undefined;
    if (input.mediaRef !== undefined && gateTemplate === undefined) {
      if (authorizedMediaRef === undefined || authorizedMediaRef !== String(input.mediaRef)) {
        this.#audit("whatsapp.outbound.refused", { where: "dispatchThroughGate", deliveryId, kind: authorizedKind, reason: "the presented mediaRef is NOT authorized by the ledger claim (WA-BC03 — conservative refusal)" });
        throw new WhatsAppAdapterRefusalError(`dispatchThroughGate refused: the presented media reference is NOT authorized by the ledger claim "${deliveryId}" — the transport sends ONLY the ledger-authorized payload (ZERO HTTP)`);
      }
    }
    // 4. Quiescence tracking + DURABLE-SETTLEMENT exclusivity: the dispatch
    //    is registered BEFORE the transport send. The in-flight counter
    //    resolves in finally (the HTTP tracking — quiesce() awaits it),
    //    while the exclusivity marker is held until the DURABLE settlement
    //    (the ledger record leaves delivery_reserved) — a PENDING settlement
    //    BLOCKS quiescence (ownership HELD — fail closed; premature_
    //    ownership_release FORBIDDEN).
    this.#dispatchingDeliveries.add(deliveryId);
    this.#outboundInFlight += 1;
    let acceptance;
    try {
      // The send mode is DERIVED from the AUTHORIZED payload (the ledger
      // claim) — NOT from the optional presence of the caller's fields
      // (WA-BC03-R): an authorized MEDIA surface dispatches MEDIA even when
      // the caller OMITS the mediaRef (NO implicit downgrade to text); NO
      // implicit substitution between template, media and text.
      if (gateTemplate !== undefined) {
        // The OFFICIAL Cloud API TEMPLATE send (WA-09): the official
        // proactive mechanism (type "template" with the template shape).
        // A TEMPLATE send is NOT combined with the media surface (the
        // official shapes are distinct; the template shape wins).
        acceptance = await this.#transport.sendMessage({ destination: entry.conversationId, text: authorizedContent, template: gateTemplate });
      } else if (authorizedMediaRef !== undefined) {
        if (typeof this.#transport.sendMedia !== "function") {
          throw new WhatsAppAdapterRefusalError("dispatchThroughGate: the transport exposes NO media send capability — the media dispatch REFUSES (fail closed)");
        }
        acceptance = await this.#transport.sendMedia({ destination: entry.conversationId, mediaRef: authorizedMediaRef, caption: authorizedContent });
      } else {
        acceptance = await this.#transport.sendMessage({ destination: entry.conversationId, text: authorizedContent });
      }
    } finally {
      this.#outboundInFlight -= 1;
      // The exclusivity marker is NOT released HERE — the HTTP completion is
      // NOT the durable settlement (the stale marker is reconciled at the
      // next gate entry for this delivery and by the quiesce() drain sweep;
      // the claim check refuses ANY re-dispatch of a settled delivery).
    }
    this.#audit("whatsapp.outbound.dispatch_gated", { conversationId: entry.conversationId, deliveryId, accepted: acceptance?.accepted === true, note: "gated transport dispatch — the delivery identity + the ledger's EXCLUSIVE dispatch claim verified at the boundary; the lifecycle owns the dispatch evidence" });
    const out: { accepted: boolean; transportRef?: string; acceptedAt?: number; error?: string } = { accepted: acceptance?.accepted === true };
    if (acceptance && acceptance.transportRef !== undefined) out.transportRef = String(acceptance.transportRef);
    if (acceptance && acceptance.acceptedAt !== undefined) out.acceptedAt = acceptance.acceptedAt;
    if (acceptance && acceptance.error !== undefined) out.error = String(acceptance.error);
    return out;
  }

  #buildCorrelationInput(input: WhatsAppSendInput, destinationRef: string, authorizedTemplate?: WhatsAppTemplateMessage): OutboundCorrelationInput {
    const base = {
      authorizedDestination: destinationRef,
      content: String(input.text ?? ""),
      // The claim BINDS the authorized payload surfaces (WA-BC03): the
      // template + the media reference are authorized BY the ledger claim at
      // reserve — the gate cross-checks the presented payload against them
      // (an altered / unauthorized datum NEVER reaches the transport).
      ...(authorizedTemplate !== undefined ? { authorizedTemplate } : {}),
      ...(input.mediaRef !== undefined ? { authorizedMediaRef: String(input.mediaRef) } : {}),
    };
    switch (input.kind) {
      case "conversational_reply":
        return { ...base, kind: "conversational_reply", inboundEventId: nonEmptyStr(input.inboundEventId, "inboundEventId (a conversational reply correlates to the inbound event — no synthetic ids)") };
      case "supervision_result": {
        const subject = input.subject;
        if (!isObj(subject) || !nonEmptyStr(subject.id, "subject.id")) {
          throw new WhatsAppAdapterRefusalError("send refused: supervision_result requires the authenticated request id + the scoped subject");
        }
        return { ...base, kind: "supervision_result", authenticatedRequestId: nonEmptyStr(input.authenticatedRequestId, "authenticatedRequestId"), subject: { kind: subject.kind, id: subject.id } };
      }
      case "mission_notification":
        return {
          ...base,
          kind: "mission_notification",
          subscriptionId: nonEmptyStr(input.subscriptionId, "subscriptionId"),
          missionId: nonEmptyStr(input.missionId, "missionId"),
          authoritativeEventId: nonEmptyStr(input.authoritativeEventId, "authoritativeEventId"),
        };
      case "cancellation":
        return { ...base, kind: "cancellation", authorizedRequestId: nonEmptyStr(input.authorizedRequestId, "authorizedRequestId"), effectiveOutcome: nonEmptyStr(input.effectiveOutcome, "effectiveOutcome") };
      case "delivery_retry":
        return { ...base, kind: "delivery_retry", originalDeliveryId: nonEmptyStr(input.originalDeliveryId, "originalDeliveryId"), retryEvidence: nonEmptyStr(input.retryEvidence, "retryEvidence (a retry WITHOUT evidence refuses)") };
      default:
        throw new WhatsAppAdapterRefusalError(`send refused: unknown outbound kind "${String(input.kind)}" (the OutboundKind vocabulary is frozen)`);
    }
  }

  /** Acknowledge a delivery ONLY through the observation port with
   *  transport-correlated evidence (the ledger gate; CF-D04). */
  acknowledgeDelivery(deliveryId: string): OutboundDeliveryRecord {
    this.requireCapability("send.outbound");
    return this.#ledger.acknowledge(deliveryId);
  }

  get outboundLedger(): OutboundCorrelationLedger { return this.#ledger; }

  // ---- processing claims (E-CF03 exclusive durable claim) ----
  // DISCLOSURE: in the OPERATIONAL path the EXCLUSIVE claim owner is the
  // attached governed ingress lifecycle (InboundLifecycle /
  // ProcessingClaimStore — ONE authoritative claim store). The ladder below
  // is a COMPONENT PRIMITIVE (host-side direct calls); it is NEVER part of
  // the operational ingest path and is NOT an authoritative source there.
  /** Reserve the EXCLUSIVE, DURABLE processing claim correlated to the event
   *  identity (E-CF03). A second claim for the same live event refuses. */
  reserveProcessingClaim(input: { eventId: string; principalId: string }): ProcessingClaim {
    this.requireCapability("receive.inbound");
    const eventId = nonEmptyStr(input?.eventId, "eventId");
    const principalId = nonEmptyStr(input?.principalId, "principalId (host-side verified)");
    for (const existing of this.#claims.values()) {
      if (existing.eventId === eventId && existing.claimState !== "response_persisted") {
        throw new WhatsAppAdapterRefusalError(`reserveProcessingClaim: event ${eventId} already carries a live claim (${existing.claimState}) — the claim is EXCLUSIVE (E-CF03)`);
      }
    }
    const claim: ProcessingClaim = {
      schemaVersion: "processing-claim-v1",
      eventId,
      claimId: "claim-" + crypto.createHash("sha256").update(eventId, "utf8").digest("hex").slice(0, 16),
      claimState: "reserved",
      claimedAt: this.#now(),
      principalId,
    };
    this.#claims.set(claim.claimId, claim);
    this.#persistClaims();
    this.#audit("whatsapp.claim.reserved", { eventId, claimId: claim.claimId });
    return claim;
  }

  /** Advance a claim through the frozen lifecycle (reserved -> turn_started
   *  -> response_persisted; turn_started -> indeterminate). */
  advanceProcessingClaim(claimId: string, state: "turn_started" | "response_persisted" | "indeterminate"): ProcessingClaim {
    this.loadClaims();
    const claim = this.#claims.get(String(claimId));
    if (!claim) throw new WhatsAppAdapterStoreError(`advanceProcessingClaim: unknown claimId ${String(claimId)}`);
    const ok =
      (claim.claimState === "reserved" && state === "turn_started") ||
      (claim.claimState === "turn_started" && (state === "response_persisted" || state === "indeterminate"));
    if (!ok) {
      throw new WhatsAppAdapterRefusalError(`advanceProcessingClaim: the transition ${claim.claimState} -> ${state} is NOT allowed (fail closed)`);
    }
    claim.claimState = state;
    this.#persistClaims();
    this.#audit("whatsapp.claim.advanced", { claimId, state });
    return claim;
  }

  get openClaims(): number {
    this.loadClaims();
    let n = 0;
    for (const c of this.#claims.values()) if (c.claimState !== "response_persisted") n += 1;
    return n;
  }

  // ---- recovery (explicit uncertainty; NO blind resend) ----
  /** Post-restart recovery: derive the action for every live claim through
   *  the FROZEN postRestartAction. The adapter NEVER resends anything here —
   *  automatic_resume FORBIDDEN; blind_effect_replay FORBIDDEN; a
   *  potentially-started turn yields explicit uncertainty. */
  recover(): RecoveryEntry[] {
    this.requireCapability("recovery.report");
    this.loadClaims();
    const entries: RecoveryEntry[] = [];
    for (const claim of [...this.#claims.values()].sort((a, b) => (a.eventId < b.eventId ? -1 : 1))) {
      const missionAdmitted = this.#opts.missionAdmittedFor ? this.#opts.missionAdmittedFor(claim.eventId) === true : false;
      const responsePersisted = claim.claimState === "response_persisted";
      const sendEvidencePresent = this.#ledger.hasTransportEvidenceForCorrelation(claim.eventId);
      const action = postRestartAction(claim, missionAdmitted, responsePersisted, sendEvidencePresent);
      entries.push({ eventId: claim.eventId, claimId: claim.claimId, claimState: claim.claimState, action });
      this.#audit("whatsapp.recovery", { eventId: claim.eventId, claimState: claim.claimState, action });
    }
    return entries;
  }

  // ---- health (observable with explicit errors) ----
  health(): WhatsAppAdapterHealth {
    this.requireCapability("health.observe");
    this.loadClaims();
    const records = this.#ledger.list();
    return {
      adapterId: WHATSAPP_ADAPTER_ID,
      adapterInstanceId: this.#identity.adapterInstanceId,
      running: this.#running,
      webhookBatches: this.#counters.webhookBatches,
      processed: this.#counters.processed,
      refused: this.#counters.refused,
      duplicates: this.#counters.duplicates,
      queueDepth: this.#queue.length,
      maxQueueDepth: this.#maxQueueDepth,
      lastError: this.#lastError,
      consecutiveTransportFailures: this.#consecutiveTransportFailures,
      openClaims: this.openClaims,
      pendingDeliveries: records.filter((r) => r.state === "delivery_reserved" || r.state === "sent").length,
      updatedAt: this.#now(),
      customerServiceWindowMs: WHATSAPP_CUSTOMER_SERVICE_WINDOW_MS,
      customerServiceWindowsDegraded: this.#csWindowsDegraded,
      transportDisclosure: "controlled-transport validation only — NOT real-platform validation; external prerequisites (Meta Business account, Cloud API credentials, dedicated number) DECLARED — real_platform_validation NOT_PERFORMED (production_cutover: BLOCKED)",
    };
  }

  // ---- credential protection ----
  /** Redact the access credential from ANY string leaving the adapter
   *  (logs, audit, errors). The credential is NEVER part of the cognitive
   *  context: the normalized event payload carries only the untrusted
   *  channel content (normalizeChannelInbound, D-07/§2.7). */
  redact(text: string): string { return this.#redact(text); }

  #redact(text: string): string {
    if (typeof text !== "string" || this.#accessToken.length === 0) return String(text ?? "");
    return text.split(this.#accessToken).join("[redacted:whatsapp-credential]");
  }

  #log(line: string): void { this.#opts.log?.(this.#redact(line)); }

  #audit(event: string, detail: Record<string, unknown>): void {
    if (!this.#opts.audit) return;
    const scrubbed: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(detail)) scrubbed[k] = typeof v === "string" ? this.#redact(v) : v;
    this.#opts.audit(event, scrubbed);
  }

  #noteError(err: unknown): void {
    this.#lastError = this.#redact(String((err as Error)?.message ?? err));
    this.#consecutiveTransportFailures += 1;
    this.#log("whatsapp adapter error: " + this.#lastError);
  }

  // ---- WA-09: the platform messaging restriction (customer service
  //      window + template discipline — conservative refusal) ----
  /** The 24-hour CUSTOMER SERVICE WINDOW check: a NON-template (free-form)
   *  send is allowed ONLY while the window is OPEN — an ACTUAL USER message
   *  within the last 24h (WA-09 — the platform messaging restriction). An
   *  unknown/absent USER message => the window is CLOSED (fail-closed
   *  default: NO free-form contact to a conversation that has never been
   *  contacted by the user). The refusal is AUDITED (ZERO HTTP). */
  #requireCustomerServiceWindowOpen(conversationId: string, where: string): void {
    const last = this.#csWindows.get(conversationId);
    if (last === undefined) {
      this.#audit("whatsapp.outbound.refused", { where, conversationId, reason: "the CUSTOMER SERVICE WINDOW is CLOSED — NO USER message within 24h (WA-09)" });
      throw new WhatsAppAdapterRefusalError(where + " refused: the 24-hour CUSTOMER SERVICE WINDOW is CLOSED for conversation \"" + conversationId + "\" — NO USER message within 24h (the platform messaging restriction: a NON-template message may be sent ONLY inside the window that a USER message opens/resets — WA-09; ZERO HTTP)");
    }
    const age = this.#now() - last;
    if (age > WHATSAPP_CUSTOMER_SERVICE_WINDOW_MS || age < 0) {
      this.#audit("whatsapp.outbound.refused", { where, conversationId, ageMs: age, reason: "the CUSTOMER SERVICE WINDOW is CLOSED — the last USER message is beyond 24h (WA-09)" });
      throw new WhatsAppAdapterRefusalError(where + " refused: the 24-hour CUSTOMER SERVICE WINDOW is CLOSED for conversation \"" + conversationId + "\" — the last USER message was " + age + "ms ago (beyond the 24h window; WA-09; ZERO HTTP)");
    }
  }

  /** NOTE the USER message that OPENS/RESETS the customer service window
   *  (WA-09). The window is keyed by the message's ORIGINAL timestamp (the
   *  authenticated message's OWN timestamp — NEVER the processing clock)
   *  and updated MONOTONICALLY + DURABLY: an OLDER / EQUAL timestamp (a
   *  webhook REDELIVERY, an out-of-order delivery) NEVER extends the
   *  window; a RESTART cannot reopen an EXPIRED window (the durable store
   *  carries the original timestamp). Absent / invalid / FUTURE timestamps
   *  confer NO implicit window (fail closed). The store is DURABLE
   *  (write-through, the SAME primitive the claims/registry use); a
   *  persistence failure ROLLS BACK the update: a persistence failure
   *  confers NO new non-durable outbound authority (declared degradation). */
  #noteCustomerServiceWindow(conversationId: string, wamid: string, originalTimestampMs: number | undefined): void {
    if (typeof conversationId !== "string" || conversationId.length === 0) return;
    // Absent / invalid / future timestamps => NO implicit new window (fail
    // closed — the temporal authority is NEVER extended by an unverifiable
    // timestamp).
    if (originalTimestampMs === undefined || !Number.isFinite(originalTimestampMs) || originalTimestampMs <= 0) return;
    if (originalTimestampMs > this.#now()) return;
    // Redelivery guard (best-effort, IN-MEMORY ONLY — DISCLOSURE WA-BC04:
    // the wamid guard is NOT persisted; the durable windows file carries
    // ONLY the timestamp map): the SAME platform message id never resets
    // the window within the process lifetime. The MONOTONIC rule below is
    // the durable authority (a restart cannot extend the window either —
    // the durable store carries the original timestamp, so a redelivery
    // NEVER resets the window even after a restart).
    if (this.#seenWamids.has(String(wamid))) return;
    const prev = this.#csWindows.get(conversationId);
    // MONOTONIC: an OLDER / EQUAL timestamp NEVER extends the window (no
    // extension caused by redelivery, restart or out-of-order messages).
    if (prev !== undefined && originalTimestampMs <= prev) return;
    // DURABLE-FIRST: the update is persisted BEFORE it confers authority —
    // a persistence failure ROLLS BACK (NO new non-durable outbound
    // authority; the previous durable value is restored).
    try {
      this.#csWindows.set(conversationId, originalTimestampMs);
      this.#persistCsWindows();
    } catch (err) {
      if (prev === undefined) this.#csWindows.delete(conversationId); else this.#csWindows.set(conversationId, prev);
      this.#csWindowsDegraded = true;
      this.#audit("whatsapp.customer_service_window.persistence_degraded", { conversationId, reason: this.#redact(String((err as Error)?.message ?? err)), note: "DECLARED degradation: the window update is ROLLED BACK — a persistence failure confers NO new non-durable outbound authority (a restart loses the window => non-template sends refuse — fail closed)" });
      return;
    }
    this.#seenWamids.add(String(wamid));
    if (this.#seenWamids.size > 8192) this.#seenWamids.clear(); // bounded best-effort guard
  }

  #persistCsWindows(): void {
    const windows: Record<string, number> = {};
    for (const [k, v] of this.#csWindows) windows[k] = v;
    const file: CustomerServiceWindowsFile = { version: CUSTOMER_SERVICE_WINDOWS_FILE_VERSION, savedAt: this.#now(), windows };
    atomicWrite(this.#csWindowsFile, JSON.stringify(file, null, 2), 0o600);
  }

  #loadCsWindows(): void {
    if (!fs.existsSync(this.#csWindowsFile)) return;
    let raw: unknown;
    try { raw = JSON.parse(fs.readFileSync(this.#csWindowsFile, "utf8")); }
    catch (err) { throw new WhatsAppAdapterCorruptionError("customer-service-window store unreadable (fail closed): " + String(err)); }
    if (!isObj(raw)) {
      throw new WhatsAppAdapterCorruptionError("customer-service-window store has an unsupported shape (fail closed)");
    }
    // CONSERVATIVE INVALIDATION of the PREVIOUS window state (WA-BC04): the
    // previous implementation keyed the window by the PROCESSING clock —
    // its persisted timestamps carry NO temporal authority. A file with a
    // PREVIOUS version is INVALIDATED (the store starts EMPTY — NO implicit
    // window; fail closed — a new USER message must open the window again).
    // NO additional registry is required (the version discriminator rides
    // the existing store file).
    if (raw.version !== CUSTOMER_SERVICE_WINDOWS_FILE_VERSION) {
      this.#csWindows.clear();
      this.#audit("whatsapp.customer_service_window.previous_state_invalidated", { reason: "the persisted window store carries a PREVIOUS version (the previous implementation keyed the window by the PROCESSING clock — NO temporal authority); the previous window state is CONSERVATIVELY INVALIDATED — the store starts EMPTY (no implicit window; fail closed)" });
      return;
    }
    if (!isObj(raw.windows)) {
      throw new WhatsAppAdapterCorruptionError("customer-service-window store has an unsupported shape (fail closed)");
    }
    this.#csWindows.clear();
    for (const [conversationId, at] of Object.entries(raw.windows as Record<string, unknown>)) {
      if (typeof conversationId === "string" && conversationId.length > 0 && Number.isFinite(at)) {
        this.#csWindows.set(conversationId, at as number);
      }
    }
  }

  // ---- durable state ----
  #loadDurable(): void {
    if (fs.existsSync(this.#stateFile)) {
      let raw: unknown;
      try { raw = JSON.parse(fs.readFileSync(this.#stateFile, "utf8")); }
      catch (err) { throw new WhatsAppAdapterCorruptionError(`adapter state unreadable (fail closed): ${String(err)}`); }
      if (!isObj(raw) || raw.version !== WHATSAPP_ADAPTER_STORE_VERSION || !Number.isFinite(raw.webhookBatches) || !Number.isFinite(raw.processed) || !Number.isFinite(raw.refused) || !Number.isFinite(raw.duplicates)) {
        throw new WhatsAppAdapterCorruptionError("adapter state has an unsupported shape (fail closed)");
      }
      this.#counters = { webhookBatches: raw.webhookBatches as number, processed: raw.processed as number, refused: raw.refused as number, duplicates: raw.duplicates as number };
    }
    // The DURABLE destination registry is REBUILT at construction (a
    // conversation paired BEFORE a restart is a legal destination AFTER it —
    // the runtime registry CONTINUES).
    this.#loadConversations();
    // The DURABLE customer-service-window store is REBUILT at construction
    // (WA-09: a window opened BEFORE a restart is STILL open AFTER it within
    // 24h — the platform restriction is time-based, NOT process-based).
    this.#loadCsWindows();
    this.loadClaims();
  }

  /** LOAD the durable destination registry (fail closed on any corruption —
   *  the SAME discipline as the state + claims stores). */
  #loadConversations(): void {
    if (!fs.existsSync(this.#conversationsFile)) return;
    let raw: unknown;
    try { raw = JSON.parse(fs.readFileSync(this.#conversationsFile, "utf8")); }
    catch (err) { throw new WhatsAppAdapterCorruptionError(`destination registry unreadable (fail closed): ${String(err)}`); }
    if (!isObj(raw) || raw.version !== WHATSAPP_ADAPTER_STORE_VERSION || !Array.isArray(raw.conversations)) {
      throw new WhatsAppAdapterCorruptionError("destination registry has an unsupported shape (fail closed)");
    }
    for (const c of raw.conversations as unknown[]) {
      if (!isObj(c) || typeof c.conversationId !== "string" || c.conversationId.length === 0 || typeof c.channelId !== "string" || c.channelId.length === 0 || c.kind !== "private" || !Number.isFinite(c.registeredAt)) {
        throw new WhatsAppAdapterCorruptionError("destination registry record invalid (fail closed)");
      }
      this.#conversations.set(c.conversationId as string, c as RegisteredConversation);
    }
  }

  loadClaims(): void {
    if (!fs.existsSync(this.#claimsFile)) return;
    let raw: unknown;
    try { raw = JSON.parse(fs.readFileSync(this.#claimsFile, "utf8")); }
    catch (err) { throw new WhatsAppAdapterCorruptionError(`claims store unreadable (fail closed): ${String(err)}`); }
    if (!isObj(raw) || raw.version !== WHATSAPP_ADAPTER_STORE_VERSION || !Array.isArray(raw.claims)) {
      throw new WhatsAppAdapterCorruptionError("claims store has an unsupported shape (fail closed)");
    }
    this.#claims.clear();
    for (const c of raw.claims as unknown[]) {
      if (isObj(c) && typeof c.claimId === "string" && c.claimId) {
        this.#claims.set(c.claimId as string, c as ProcessingClaim);
      }
    }
  }

  #persistClaims(): void {
    const file: ClaimsFile = { version: WHATSAPP_ADAPTER_STORE_VERSION, savedAt: this.#now(), claims: [...this.#claims.values()] };
    atomicWrite(this.#claimsFile, JSON.stringify(file, null, 2), 0o600);
  }

  #persistCounters(): void {
    const file: AdapterStateFile = { version: WHATSAPP_ADAPTER_STORE_VERSION, savedAt: this.#now(), webhookBatches: this.#counters.webhookBatches, processed: this.#counters.processed, refused: this.#counters.refused, duplicates: this.#counters.duplicates };
    atomicWrite(this.#stateFile, JSON.stringify(file, null, 2), 0o600);
  }
}

// ============================================================================
// Small helpers
// ============================================================================

function isObj(x: unknown): x is Record<string, any> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function nonEmptyStr(v: unknown, field: string): string {
  if (typeof v !== "string" || v.length === 0) {
    throw new WhatsAppAdapterRefusalError(`${field} must be a non-empty string`);
  }
  return v;
}

/** Validate the OFFICIAL Cloud API TEMPLATE shape (WA-09): name (non-empty
 *  string), language.code (non-empty string) and components (optional array
 *  of {type, parameters} — each component type non-empty; each parameter
 *  type non-empty). An invalid shape REFUSES (conservative refusal — the
 *  template discipline is the platform's proactive-messaging rule). */
function validateWhatsAppTemplate(template: unknown, where: string): WhatsAppTemplateMessage {
  if (!isObj(template)) {
    throw new WhatsAppAdapterRefusalError(where + ": the official TEMPLATE shape { name, language: { code }, components? } is REQUIRED (WA-09)");
  }
  const name = template.name;
  if (typeof name !== "string" || name.length === 0) {
    throw new WhatsAppAdapterRefusalError(where + ": the TEMPLATE requires a non-empty name (the approved template name)");
  }
  const language = template.language;
  if (!isObj(language) || typeof language.code !== "string" || language.code.length === 0) {
    throw new WhatsAppAdapterRefusalError(where + ": the TEMPLATE requires language.code (the official template language grammar)");
  }
  const out: WhatsAppTemplateMessage = { name, language: { code: language.code } };
  if (template.components !== undefined) {
    if (!Array.isArray(template.components)) {
      throw new WhatsAppAdapterRefusalError(where + ": TEMPLATE components must be an array of {type, parameters} (the official grammar)");
    }
    const components: WhatsAppTemplateComponent[] = [];
    for (let i = 0; i < (template.components as unknown[]).length; i++) {
      const comp = (template.components as unknown[])[i];
      if (!isObj(comp) || typeof comp.type !== "string" || comp.type.length === 0) {
        throw new WhatsAppAdapterRefusalError(where + ": TEMPLATE components[" + i + "] requires a non-empty type");
      }
      const entry: WhatsAppTemplateComponent = { type: comp.type };
      if (comp.parameters !== undefined) {
        if (!Array.isArray(comp.parameters)) {
          throw new WhatsAppAdapterRefusalError(where + ": TEMPLATE components[" + i + "].parameters must be an array");
        }
        const parameters: Array<{ type: string; text?: string }> = [];
        for (let j = 0; j < (comp.parameters as unknown[]).length; j++) {
          const p = (comp.parameters as unknown[])[j];
          if (!isObj(p) || typeof p.type !== "string" || p.type.length === 0) {
            throw new WhatsAppAdapterRefusalError(where + ": TEMPLATE components[" + i + "].parameters[" + j + "] requires a non-empty type");
          }
          const param: { type: string; text?: string } = { type: p.type };
          if (typeof p.text === "string") param.text = p.text;
          parameters.push(param);
        }
        entry.parameters = parameters;
      }
      components.push(entry);
    }
    out.components = components;
  }
  return out;
}

/** Payload-surface comparison (WA-BC03): two normalized payload surfaces
 *  are EQUAL iff their canonical JSON forms are identical (the templates
 *  are shape-validated + REBUILT by validateWhatsAppTemplate BEFORE the
 *  comparison, so the key order is deterministic). A throw => NOT equal
 *  (fail closed). */
function sameJsonPayload(a: unknown, b: unknown): boolean {
  try { return JSON.stringify(a) === JSON.stringify(b); } catch { return false; }
}

// Re-export the transport seam + the controlled double (loud disclosure in
// whatsapp-transport.ts: the double is NOT real-platform validation).
export { ControlledWhatsAppTransport, parseWhatsAppWebhookPayload, WhatsAppWebhookError } from "./whatsapp-transport.ts";
export type { WhatsAppTransport, WhatsAppInboundMessage, WhatsAppSendAcceptance, WhatsAppChatRef, WhatsAppTemplateMessage, WhatsAppTemplateComponent } from "./whatsapp-transport.ts";
