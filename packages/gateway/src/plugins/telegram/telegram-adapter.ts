// SPEC-E001 / CONTRACT-FREEZE-E001 — Tranche E (Multichannel Integration) — S-C.
// TELEGRAM CHANNEL ADAPTER PLUGIN — the FIRST OPERATIONAL ADAPTER
// (amendments E-N01/E-N03/E-N05/E-N06 + clarifications E-CF01/E-CF04).
//
// REUSES the frozen foundation UNCHANGED:
//   - ChannelAdapterContract + validateAdapterLoad (ordis-channels.ts /
//     ordis-contracts.ts §11);
//   - ChannelIdentityBindingStore + normalizeChannelInbound +
//     scopedSurfacesForBinding + isGroupOrPublicChannel (ordis-channels.ts);
//   - the shared Tranche E contracts (ordis-channel-runtime.ts, commit
//     0f4c653): ChannelAdapterIdentity, ChannelConversationDimensions,
//     frozenChannelSourceKind, ProcessingClaim, postRestartAction,
//     canAcknowledgeInbound, OutboundCorrelation (+ the outbound layer
//     ordis-outbound.ts);
//   - PresenceEventLog (the EXISTING event log — durable persistence +
//     dedup; NO new subsystem, NO independent message broker, NO second
//     identity model, NO second cognitive runtime).
//
// OPERATIONAL SURFACE:
//   - start/stop integrated into the Gateway lifecycle (plugins/telegram/
//     index.ts implements the frozen OHarnessPlugin shape);
//   - receive: verifiable origin (host-side VERIFIED binding ONLY — channel
//     metadata authorizes NOTHING) + dedup (EI-12 dedupKey) + ack ONLY after
//     durable persistence (E-CF03);
//   - send: authorized destination (RUNTIME registry — never model-chosen,
//     E-CE10) + authoritative correlation (E-CF04, ordis-outbound.ts);
//   - capabilities: a HOST-SIDE allowlist — a declared contract confers NO
//     privileges (validateAdapterLoad is a NECESSARY gate, NOT the only
//     activation condition);
//   - health: observable with EXPLICIT errors (never implicit);
//   - bounded-queue backpressure: an explicit refusal, never a silent drop;
//   - recovery: explicit uncertainty via the frozen postRestartAction — NO
//     blind resend, NO automatic resume (automatic_resume FORBIDDEN;
//     blind_effect_replay FORBIDDEN);
//   - credentials: the bot token is protected (private field), REDACTED
//     from every log/audit/error string and ABSENT from the cognitive
//     context (the normalized event payload carries only the untrusted
//     channel content).
//
// ISOLATION (E-N05): the first integration accepts VERIFIED PRIVATE
// conversations ONLY. Group/public conversations and PUBLIC channel kinds
// are REFUSED; an UNKNOWN conversation kind is REFUSED (never defaulted to
// private).
//
// TRANSPORT DISCLOSURE: this environment holds NO real credentials. The
// official-API transport is injectable (telegram-transport.ts) and the tests
// run against a CONTROLLED TRANSPORT DOUBLE — NOT real-platform validation;
// no real-platform activation is simulated (production_cutover: BLOCKED;
// development_only_opt_in REQUIRED).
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
  PresenceEvent,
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
// E-W02 (Tranche E): the runtime-derived namespaced binding key (the SAME
// derivation the host-side pairing uses — the channel NEVER chooses it).
// E-W03 (Tranche E): the sender-vs-binding identity comparison + the
// DURABLE binding proof (a fresh durable-record read — NEVER an
// in-memory get; fail closed).
import { deriveBindingKey, durableBindingRecordPresent, validateNamespacedBindingKey, verifySenderAgainstBinding, KNOWN_PRIVATE_CHANNEL_KINDS } from "../../ordis-pairing.ts";
import type { PairingStore as ChannelPairingStore } from "../../ordis-pairing.ts";
import type {
  OutboundCorrelationInput,
  OutboundDeliveryRecord,
  OutboundObservationPort,
  SupervisionSubjectRef,
} from "../../ordis-outbound.ts";
import type { TelegramTransport, TelegramInboundMessage } from "./telegram-transport.ts";

// ============================================================================
// Errors + constants
// ============================================================================

export class TelegramAdapterError extends Error {}
export class TelegramAdapterRefusalError extends TelegramAdapterError {}
/** Deterministic refusal (isolation / verifiable-origin / kind) — audited
 *  and acked (poison-message defence); the event is NEVER persisted. */
export class TelegramAdapterIsolationError extends TelegramAdapterRefusalError {}
/** Bounded-queue saturation — an EXPLICIT backpressure refusal (never a
 *  silent drop); the offset stays, so redelivery is dedup-safe. */
export class TelegramAdapterBackpressureError extends TelegramAdapterError {}
export class TelegramAdapterStoreError extends TelegramAdapterError {}
export class TelegramAdapterCorruptionError extends TelegramAdapterStoreError {}

export const TELEGRAM_ADAPTER_ID = "telegram-channel-adapter";
export const TELEGRAM_ADAPTER_STORE_VERSION = 1;

/** The adapter's DECLARED capabilities. A declaration confers NO privileges:
 *  the EFFECTIVE set is the host-side allowlist intersection (fail closed). */
export const TELEGRAM_DECLARED_CAPABILITIES: readonly string[] = [
  "receive.inbound",
  "send.outbound",
  "health.observe",
  "recovery.report",
];

/** Map the RAW platform chat type onto the frozen ConversationKind.
 *  "private" => private; group/supergroup => group; channel/broadcast =>
 *  public; ANYTHING ELSE => unknown (REFUSED — never defaulted to private). */
export function mapTelegramChatType(rawType: string): ConversationKind {
  const t = String(rawType ?? "").toLowerCase();
  if (t === "private") return "private";
  if (t === "group" || t === "supergroup") return "group";
  if (t === "channel" || t === "broadcast") return "public";
  return "unknown";
}

// ============================================================================
// Options + shapes
// ============================================================================

/** E-W02 (Tranche E): the structural port of the SHARED governed ingress
 *  seam (the real ChannelIngressSeam satisfies it structurally — the
 *  adapter NEVER invokes the cognitive runtime directly; it traverses the
 *  seam, which drives the EXISTING unified governed ingress). */
export interface TelegramIngressSeamPort {
  processInbound(
    input: PresenceEventNormalizeInput,
    addressing: {
      key: NamespacedBindingKey;
      conversation: ChannelConversationDimensions;
    },
  ): Promise<{ accepted: boolean; refusalReason?: string; eventId?: string; duplicate?: boolean }>;
}


export interface TelegramAdapterOptions {
  /** development_only_opt_in REQUIRED: anything other than true REFUSES
   *  construction (production_cutover: BLOCKED — no implicit activation). */
  developmentOnly: boolean;
  /** Gateway data dir; the adapter state lives under <stateDir>/. */
  stateDir: string;
  /** The bot credential. PROTECTED: private field, redacted from every
   *  log/audit/error string, absent from the cognitive context. Absent =>
   *  construction refuses. */
  botToken: string;
  /** The injectable official-API transport (the tests inject the controlled
   *  transport double — NOT real-platform validation). */
  transport: TelegramTransport;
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
  /** Poll timer interval in ms (default 0 = manual pollOnce only; the Lead
   *  wires the Gateway-lifecycle timer). */
  pollIntervalMs?: number;
  /** Long-poll timeout for getUpdates (default 0 = short poll). */
  pollTimeoutMs?: number;
  /** Recovery input: whether a mission was already admitted for an event
   *  (wired by the Lead over the EXISTING admission/journal machinery).
   *  Absent => false (fail closed). */
  missionAdmittedFor?: (eventId: string) => boolean;
  /** Structured audit sink (audit.ts discipline — every refusal audited). */
  audit?: (event: string, detail: Record<string, unknown>) => void;
  /** Log sink (the credential is redacted before it reaches ANY sink). */
  log?: (line: string) => void;
  /** E-W02 (Tranche E): the SHARED governed ingress seam (structural port
   *  — the real ChannelIngressSeam satisfies it). The ONE owner of
   *  ingest in the operational path: persistence + dedup + durable ack +
   *  exclusive claim + unified governed turn + correlated response.
   *  Absent => ingest REFUSES (fail closed — NO duplicated ingest
   *  responsibility). Attach at construction OR via attachIngress() (the
   *  Gateway composes the seam AFTER the adapter — the seam needs the
   *  adapter identity). */
  ingressSeam?: TelegramIngressSeamPort;
  /** E-RC02: when true, start() REFUSES until the bot credential has been
   *  VERIFIED through the transport getMe identity probe (fail closed —
   *  the adapter NEVER becomes operational without verification). The
   *  Gateway composition sets this; ABSENT (default false) keeps the
   *  legacy start() path BIT-IDENTICAL. */
  credentialVerificationRequired?: boolean;
  /** E-BC01: the host-composed channel pairing store — the EXISTING
   *  single-use PairingStore primitive (get/channelKindFor/redeem; NO
   *  new pairing mechanism). When present, the adapter INBOUND boundary
   *  recognizes an outstanding single-use pairing code carried by an
   *  ACTUAL authenticated Telegram message and REDEEMS it with the
   *  TRANSPORT-DERIVED sender + conversation — the external-identity
   *  possession proof (the conversation is NEVER trusted from a
   *  caller-supplied value; the transport decides). ABSENT => the
   *  pairing-code recognition is DISABLED and the inbound path stays
   *  BIT-IDENTICAL (legacy_default PRESERVE). */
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

export interface TelegramSendInput {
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
}

export interface TelegramAdapterHealth {
  adapterId: string;
  adapterInstanceId: string;
  running: boolean;
  /** The durable acknowledgement offset (the getUpdates offset). */
  offset: number;
  queueDepth: number;
  maxQueueDepth: number;
  /** The LAST explicit error (redacted) — never implicit. */
  lastError: string | null;
  consecutiveTransportFailures: number;
  openClaims: number;
  pendingDeliveries: number;
  updatedAt: number;
  /** LOUD disclosure: transport validation in this environment is
   *  controlled-double based — NOT real-platform validation. */
  transportDisclosure: string;
}

interface AdapterStateFile {
  version: number;
  savedAt: number;
  offset: number;
}

interface ClaimsFile {
  version: number;
  savedAt: number;
  claims: ProcessingClaim[];
}

/** E-RC02: the DURABLE destination-registry backing file — the runtime
 *  registry (#conversations) persisted so a conversation registered
 *  through the operational pairing CONTINUES after a restart. */
interface ConversationsFile {
  version: number;
  savedAt: number;
  conversations: RegisteredConversation[];
}

interface RecoveryEntry {
  eventId: string;
  claimId: string;
  claimState: ProcessingClaim["claimState"];
  action: PostRestartAction;
}

// ============================================================================
// The adapter
// ============================================================================

export class TelegramChannelAdapter {
  #opts: TelegramAdapterOptions;
  #identity: ChannelAdapterIdentity;
  #contract: ChannelAdapterContract;
  #botToken: string;
  #transport: TelegramTransport;
  #bindingStore: ChannelIdentityBindingStore;
  #eventLog: PresenceEventLog;
  #ledger: OutboundCorrelationLedger;
  #conversations = new Map<string, RegisteredConversation>();
  #queue: TelegramInboundMessage[] = [];
  #offset = 0;
  #running = false;
  #timer: ReturnType<typeof setInterval> | null = null;
  #lastError: string | null = null;
  #consecutiveTransportFailures = 0;
  #claims = new Map<string, ProcessingClaim>();
  /** E-W02: the attached governed ingress seam (the ONE owner of ingest
   *  in the operational path; null => ingest REFUSES — fail closed). */
  #ingress: TelegramIngressSeamPort | null;
  /** E-W06: the in-flight poll cycle (NO re-entrancy; quiesce() awaits
   *  it before the ownership release). */
  #inFlight: Promise<{ fetched: number; processed: number; duplicates: number; refused: number }> | null = null;
  /** E-RC05: in-flight GATED dispatch counter — every delivery that rides
   *  the adapter gate registers BEFORE the transport send (quiesce()
   *  awaits it before the ownership release; fail closed). */
  #outboundInFlight = 0;
  /** E-BC03: transport-boundary exclusivity — the deliveryIds whose
   *  dispatch is IN-FLIGHT at the gate. The gate is the ONE transport
   *  boundary and a concurrent SECOND dispatch of the SAME delivery is
   *  refused; the set ENFORCES the ledger's EXCLUSIVE dispatch claim at
   *  the boundary — it is NOT a third claim mechanism (the durable claim
   *  stays the ledger's reserve/dispatch claim). */
  #dispatchingDeliveries = new Set<string>();
  /** E-BC03-R: the OUTBOUND ADMISSION state — the in-flight counter is
   *  TRACKING, NOT admission. CLOSED by the EXISTING stop() lifecycle
   *  primitive: a NEW gated dispatch AFTER the admission closes REFUSES
   *  (fail closed). Operations ALREADY admitted BEFORE the admission
   *  closes COMPLETE through the drain (the gate NEVER aborts an
   *  admitted operation). The EXISTING start() RE-OPENS the admission
   *  with the lifecycle. */
  #outboundAdmissionOpen = true;
  #stateFile: string;
  #claimsFile: string;
  /** E-RC02: the DURABLE destination-registry backing file. */
  #conversationsFile: string;
  /** E-RC02: the getMe credential-verification state (verified BEFORE
   *  the adapter becomes operational; fail closed). */
  #credentialVerified = false;
  #botIdentity: { id: string; username: string } | null = null;
  #maxQueueDepth: number;
  #now: () => number;

  constructor(opts: TelegramAdapterOptions) {
    if (!isObj(opts)) throw new TelegramAdapterRefusalError("TelegramChannelAdapter requires an options object");
    // development_only_opt_in REQUIRED (no implicit activation;
    // production_cutover: BLOCKED).
    if (opts.developmentOnly !== true) {
      throw new TelegramAdapterRefusalError(
        "TelegramChannelAdapter: development_only_opt_in is REQUIRED (developmentOnly:true) — the adapter is a development-only seam (production_cutover: BLOCKED)",
      );
    }
    if (typeof opts.botToken !== "string" || opts.botToken.trim().length === 0) {
      throw new TelegramAdapterRefusalError("TelegramChannelAdapter: the bot credential is required (absent or whitespace-only credentials refuse; no real-platform activation is simulated)");
    }
    if (!isObj(opts.transport) || opts.transport.platform !== "telegram") {
      throw new TelegramAdapterRefusalError("TelegramChannelAdapter: an official-API telegram transport must be injected (the controlled transport double is test-only — NOT real-platform validation)");
    }
    if (!opts.bindingStore || typeof opts.bindingStore.requireVerified !== "function") {
      throw new TelegramAdapterRefusalError("TelegramChannelAdapter: the EXISTING ChannelIdentityBindingStore must be wired (verifiable origin — no second identity model)");
    }
    if (!opts.eventLog || typeof opts.eventLog.appendChecked !== "function") {
      throw new TelegramAdapterRefusalError("TelegramChannelAdapter: the EXISTING PresenceEventLog must be wired (durable persistence + dedup — no independent message broker)");
    }
    if (typeof opts.stateDir !== "string" || opts.stateDir.length === 0) {
      throw new TelegramAdapterRefusalError("TelegramChannelAdapter: stateDir is required");
    }

    this.#opts = opts;
    this.#botToken = opts.botToken;
    this.#transport = opts.transport;
    this.#bindingStore = opts.bindingStore;
    this.#eventLog = opts.eventLog;
    this.#now = opts.now ?? (() => Date.now());
    this.#maxQueueDepth = Number.isInteger(opts.maxQueueDepth) && opts.maxQueueDepth! > 0 ? opts.maxQueueDepth! : 32;
    // E-W02: the governed ingress seam (optional at construction; the
    // Gateway attaches it via attachIngress() AFTER composing it over the
    // adapter identity). ABSENT => ingest REFUSES (fail closed).
    if (opts.ingressSeam !== undefined) {
      if (!opts.ingressSeam || typeof opts.ingressSeam.processInbound !== "function") {
        throw new TelegramAdapterRefusalError("TelegramChannelAdapter: ingressSeam must be a governed ingress seam with processInbound (fail closed; ONE owner of ingest — E-W02)");
      }
      this.#ingress = opts.ingressSeam;
    } else {
      this.#ingress = null;
    }

    // ---- the frozen contract + identity (E-CF01) ----
    this.#identity = {
      schemaVersion: "channel-adapter-identity-v1",
      platform: "telegram",
      adapterInstanceId: nonEmptyStr(opts.adapterInstanceId ?? "telegram-instance-01", "adapterInstanceId"),
      // FROZEN: authenticated inbound normalizes to "user" — the adapter can
      // NEVER choose a higher trust class through its own declaration.
      sourceKind: frozenChannelSourceKind(),
    };
    this.#contract = Object.freeze({
      schemaVersion: "channel-adapter-contract-v1" as const,
      adapterId: TELEGRAM_ADAPTER_ID,
      channelKind: "telegram",
      optIn: Object.freeze({ ownerOptIn: true as const }),
      outbound: Object.freeze({ scoped: true as const, auditable: true as const }),
      inboundNormalization: "presence-event-compatible" as const,
      capabilities: Object.freeze([...TELEGRAM_DECLARED_CAPABILITIES]),
    });
    // The adapter-load gate is a NECESSARY gate, NOT the only activation
    // condition: the contract must validate AND the declared source kind must
    // map onto the frozen trust vocabulary.
    const load = validateAdapterLoad(this.#contract, this.#identity.sourceKind);
    if (!load.ok) {
      throw new TelegramAdapterRefusalError("TelegramChannelAdapter refuses to load: " + String(load.reason));
    }
    if (this.#identity.sourceKind !== frozenChannelSourceKind()) {
      throw new TelegramAdapterRefusalError("TelegramChannelAdapter: the declared source kind is frozen (frozenChannelSourceKind) — a higher trust class through the adapter's own declaration is structurally impossible");
    }

    this.#ledger = opts.outboundLedger ?? new OutboundCorrelationLedger({
      stateDir: path.join(opts.stateDir, "outbound"),
      transportObserver: opts.observationPort,
      audit: opts.audit ? (d) => opts.audit!("outbound", { op: d.op, detail: d.detail }) : undefined,
    });

    fs.mkdirSync(opts.stateDir, { recursive: true, mode: 0o700 });
    this.#stateFile = path.join(opts.stateDir, "telegram-adapter-state.json");
    this.#claimsFile = path.join(opts.stateDir, "telegram-processing-claims.json");
    this.#conversationsFile = path.join(opts.stateDir, "telegram-conversations.json");
    this.#loadDurable();
  }

  // ---- accessors ----
  get contract(): ChannelAdapterContract { return this.#contract; }
  get identity(): ChannelAdapterIdentity { return { ...this.#identity }; }
  get offset(): number { return this.#offset; }

  /** The EFFECTIVE capabilities: declared ∩ HOST allowlist. Fail closed —
   *  without a host allowlist NOTHING is effective (a declared contract
   *  confers NO privileges). */
  effectiveCapabilities(): readonly string[] {
    const allow = this.#opts.capabilitiesAllowlist;
    if (!Array.isArray(allow)) return [];
    return TELEGRAM_DECLARED_CAPABILITIES.filter((c) => allow.includes(c));
  }

  requireCapability(name: string): void {
    if (!this.effectiveCapabilities().includes(name)) {
      throw new TelegramAdapterRefusalError(`capability "${name}" is NOT in the host-side allowlist (the effective set is declared ∩ host-allowed; fail closed)`);
    }
  }

  // ---- lifecycle (Gateway integration) ----
  /** E-W02: attach the SHARED governed ingress seam AFTER construction
   *  (the Gateway composes the seam over the adapter identity +
   *  outbound). A SECOND attach refuses explicitly (ONE owner of
   *  ingest; no silent replacement). */
  attachIngress(seam: TelegramIngressSeamPort): void {
    if (!seam || typeof seam.processInbound !== "function") {
      throw new TelegramAdapterRefusalError("attachIngress: a governed ingress seam with processInbound is required (fail closed; ONE owner of ingest — E-W02)");
    }
    if (this.#ingress) {
      throw new TelegramAdapterRefusalError("attachIngress: the governed ingress seam is ALREADY attached — a second attach refuses (ONE owner of ingest; E-W02)");
    }
    this.#ingress = seam;
    this.#audit("telegram.ingress.attached", {});
  }

  start(): void {
    if (this.#running) throw new TelegramAdapterRefusalError("start: the adapter is already running");
    // E-RC02: the operational activation gate — when the host composition
    // requires it, the bot credential MUST have been verified (getMe)
    // BEFORE the adapter becomes operational (fail closed). ABSENT option
    // => the legacy start() path is BIT-IDENTICAL.
    if (this.#opts.credentialVerificationRequired === true && !this.#credentialVerified) {
      throw new TelegramAdapterRefusalError("start: refused — the bot credential is NOT verified (getMe verification is REQUIRED before the adapter becomes operational — fail closed; call verifyCredential() first)");
    }
    this.#running = true;
    // E-BC03-R: the EXISTING lifecycle RE-OPENS the outbound admission.
    this.#outboundAdmissionOpen = true;
    const interval = this.#opts.pollIntervalMs;
    if (Number.isInteger(interval) && interval! > 0) {
      this.#timer = setInterval(() => {
        this.pollOnce().catch((err) => this.#noteError(err));
      }, interval);
    }
    this.#log("telegram adapter started (development-only seam; controlled-transport validation only — NOT real-platform validation)");
  }

  stop(): void {
    if (this.#timer) { clearInterval(this.#timer); this.#timer = null; }
    this.#running = false;
    // E-BC03-R: the EXISTING stop() CLOSES the outbound admission — a
    // NEW gated dispatch AFTER this point REFUSES (fail closed); the
    // operations ALREADY admitted COMPLETE through the drain (the gate
    // NEVER aborts an admitted operation — quiesce() still awaits them).
    this.#outboundAdmissionOpen = false;
    this.#log("telegram adapter stopped");
  }

  get running(): boolean { return this.#running; }

  /** E-RC02: the bot-credential verification probe — the transport
   *  getMe identity probe runs BEFORE the adapter is declared
   *  operational. A transport WITHOUT getMe, a throw, or an unusable
   *  identity ALL REFUSE (fail closed — the adapter NEVER becomes
   *  operational without verification). The verified bot identity is
   *  recorded for the audit (the credential itself stays private +
   *  redacted; only the NON-SECRET identity is audited). */
  async verifyCredential(): Promise<{ id: string; username: string }> {
    if (typeof this.#transport.getMe !== "function") {
      throw new TelegramAdapterRefusalError("verifyCredential: the transport exposes NO getMe identity probe — the bot credential CANNOT be verified — fail closed (the adapter NEVER becomes operational without verification)");
    }
    const me = await this.#transport.getMe();
    if (!isObj(me) || typeof me.id !== "string" || me.id.length === 0) {
      throw new TelegramAdapterRefusalError("verifyCredential: the getMe identity probe returned NO usable bot identity — fail closed");
    }
    this.#botIdentity = { id: me.id, username: typeof me.username === "string" ? me.username : "" };
    this.#credentialVerified = true;
    this.#audit("telegram.credential.verified", { botId: this.#botIdentity.id, botUsername: this.#botIdentity.username });
    return this.#botIdentity;
  }

  /** E-RC02 (additive): whether the bot credential HAS been verified
   *  (the operational activation precondition). */
  get credentialVerified(): boolean { return this.#credentialVerified; }

  // ---- host-side conversation registry (runtime destinations) ----
  /** Register a conversation destination. HOST-SIDE act; the FIRST
   *  integration accepts PRIVATE conversations ONLY (group/public/unknown
   *  refuse at registration AND at receive — E-N05). */
  registerConversation(input: { conversationId: string; channelId: string; kind: ConversationKind }): RegisteredConversation {
    const conversationId = nonEmptyStr(input?.conversationId, "conversationId");
    const channelId = nonEmptyStr(input?.channelId, "channelId");
    const kind = input?.kind;
    if (kind !== "private") {
      throw new TelegramAdapterIsolationError(`registerConversation: the first integration accepts VERIFIED PRIVATE conversations ONLY — kind "${String(kind)}" is REFUSED (group/public channels are refused; an unknown kind is never defaulted to private — E-N05)`);
    }
    const entry: RegisteredConversation = { conversationId, channelId, kind, registeredAt: this.#now() };
    this.#conversations.set(conversationId, entry);
    // E-RC02: WRITE-THROUGH — the runtime registry is persisted DURABLY
    // (atomicWrite; the SAME primitive the ack offset + the claims use),
    // so a conversation registered through the operational pairing
    // CONTINUES after a restart. A persistence failure ROLLS BACK the
    // registration (fail closed — NO registry entry that is NOT durable).
    try {
      this.#persistConversations();
    } catch (err) {
      this.#conversations.delete(conversationId);
      throw new TelegramAdapterStoreError("registerConversation: the destination registry could NOT be persisted (fail closed; the registration is rolled back): " + this.#redact(String((err as Error)?.message ?? err)));
    }
    this.#audit("telegram.conversation.registered", { conversationId, channelId });
    return entry;
  }

  /** E-RC02: persist the RUNTIME destination registry (the durable
   *  backing of #conversations — the ONLY legal destination source,
   *  E-CE10, CONTINUES after a restart). */
  #persistConversations(): void {
    const file: ConversationsFile = { version: TELEGRAM_ADAPTER_STORE_VERSION, savedAt: this.#now(), conversations: [...this.#conversations.values()] };
    atomicWrite(this.#conversationsFile, JSON.stringify(file, null, 2), 0o600);
  }

  /** Runtime destination lookup (the ONLY legal send destinations). */
  resolveDestination(conversationId: string): RegisteredConversation | null {
    return this.#conversations.get(String(conversationId)) ?? null;
  }

  /** E-RC04 (additive, READ-ONLY): the registered conversations BY
   *  VALUE (a copy — the registry is NEVER mutable through the
   *  return). The RUNTIME registry is the ONLY legal destination
   *  source (E-CE10); the mission-notification composition resolves
   *  the subscription principal's channel destination through it
   *  (host-derived; NEVER a channel claim). */
  listRegisteredConversations(): RegisteredConversation[] {
    return [...this.#conversations.values()];
  }

  // ---- bounded inbound queue (backpressure) ----
  /** Enqueue ONE inbound message. Saturation => an EXPLICIT backpressure
   *  refusal (never a silent drop); the offset stays, so redelivery is
   *  dedup-safe (EI-12). */
  receive(msg: TelegramInboundMessage): void {
    if (!isObj(msg) || !Number.isFinite(msg.updateId) || msg.updateId <= 0) {
      throw new TelegramAdapterRefusalError("receive: an update with a finite positive updateId is required");
    }
    if (this.#queue.length >= this.#maxQueueDepth) {
      throw new TelegramAdapterBackpressureError(`receive: the bounded inbound queue is saturated (${this.#maxQueueDepth}) — explicit backpressure refusal (no silent drop; the offset stays and redelivery is dedup-safe)`);
    }
    this.#queue.push(msg);
  }

  get queueDepth(): number { return this.#queue.length; }

  // ---- polling (official-API getUpdates with offset) ----
  /** ONE polling cycle: getUpdates(offset) -> bounded receive -> drain.
   *  The offset advances ONLY after durable persistence (E-CF03 ack
   *  discipline). A transient failure leaves the offset untouched (the
   *  un-acked updates are redelivered — dedup-safe). */
  async pollOnce(): Promise<{ fetched: number; processed: number; duplicates: number; refused: number }> {
    // E-W06: NO re-entrancy — a timer tick NEVER starts a new poll
    // while a previous one is still in-flight (the offset discipline
    // stays intact; the skipped tick is audited explicitly, never
    // silent).
    if (this.#inFlight) {
      this.#audit("telegram.poll.skipped", { reason: "a previous poll is still in-flight (E-W06: no re-entrancy)" });
      return { fetched: 0, processed: 0, duplicates: 0, refused: 0 };
    }
    const cycle = this.#pollCycle();
    this.#inFlight = cycle;
    try {
      return await cycle;
    } finally {
      if (this.#inFlight === cycle) this.#inFlight = null;
    }
  }

  /** E-W06/E-RC05: await the in-flight poll cycle AND every in-flight
   *  GATED dispatch — the Gateway drain calls this BEFORE the ownership
   *  release; on timeout the caller HOLDS the ownership (fail closed).
   *  A delivery started independently of polling is NEVER untracked:
   *  quiesce() awaits the outbound dispatch counter as well. E-BC03-R2:
   *  quiescence ALSO awaits the PENDING-SETTLEMENT markers — a delivery
   *  whose ledger record has NOT yet LEFT delivery_reserved (the HTTP
   *  completed but the durable settlement is pending or unverifiable)
   *  is NOT quiescent: the ownership ends ONLY at the durable
   *  settlement. The queue is NOT drained here: un-drained updates keep
   *  their offset => redelivery is dedup-safe (EI-12). */
  async quiesce(timeoutMs = 10_000): Promise<{ quiescent: boolean; inFlight: boolean; queueDepth: number; outboundInFlight: number; pendingSettlement: number }> {
    const deadline = Date.now() + Math.max(0, timeoutMs);
    for (;;) {
      // E-BC03-R: the drain sweep — the exclusivity markers of DURABLY
      // settled deliveries are reconciled here. E-BC03-R2: the markers
      // of deliveries awaiting durable settlement are KEPT (the record
      // is STILL delivery_reserved) and TRACKED as pendingSettlement —
      // the wait condition considers them: quiesce() NEVER reports
      // quiescent while a dispatch awaits its durable settlement.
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

  /** E-BC03-R: the DURABLE-SETTLEMENT reconciliation — the gate holds
   *  a delivery's exclusivity marker from admission until the claim is
   *  DURABLY settled (the ledger record LEAVES delivery_reserved: the
   *  receipt persisted or the explicit uncertainty recorded). A marker
   *  whose record already LEFT delivery_reserved is stale — the
   *  ownership ended AT the durable settlement, NOT at the HTTP
   *  completion. Reconciled at every gate entry for the SAME delivery
   *  and by the quiesce() drain sweep. */
  #reconcileDispatchMarkers(): void {
    if (this.#dispatchingDeliveries.size === 0) return;
    for (const deliveryId of [...this.#dispatchingDeliveries]) {
      const rec = this.#ledger.get(deliveryId);
      if (!rec || rec.state !== "delivery_reserved") this.#dispatchingDeliveries.delete(deliveryId);
    }
  }

  async #pollCycle(): Promise<{ fetched: number; processed: number; duplicates: number; refused: number }> {
    this.requireCapability("receive.inbound");
    if (!this.#running) throw new TelegramAdapterRefusalError("pollOnce: the adapter is not running (start() first — Gateway lifecycle integration)");
    let fetched = 0, processed = 0, duplicates = 0, refused = 0;
    let updates: TelegramInboundMessage[];
    try {
      updates = await this.#transport.getUpdates({ offset: this.#offset, timeoutMs: this.#opts.pollTimeoutMs ?? 0 });
    } catch (err) {
      this.#noteError(err);
      throw new TelegramAdapterError(this.#redact(String((err as Error)?.message ?? err)));
    }
    fetched = Array.isArray(updates) ? updates.length : 0;
    for (const msg of Array.isArray(updates) ? updates : []) {
      try {
        this.receive(msg);
      } catch (err) {
        // Backpressure: abort the cycle WITHOUT acking (the offset stays;
        // redelivery is dedup-safe). Explicit, never silent.
        this.#noteError(err);
        throw err;
      }
    }
    // Drain.
    while (this.#queue.length > 0) {
      const msg = this.#queue.shift()!;
      try {
        const res = await this.#handleUpdate(msg);
        processed += 1;
        if (res.duplicate) duplicates += 1;
        this.#acknowledge(msg.updateId);
      } catch (err) {
        if (err instanceof TelegramAdapterRefusalError) {
          // Deterministic refusal (isolation / verifiable origin / kind):
          // audited + acked (poison-message defence). The event is NEVER
          // persisted — there is NO principal binding to persist it under.
          refused += 1;
          this.#audit("telegram.inbound.refused", { updateId: msg.updateId, reason: this.#redact(String((err as Error)?.message ?? err)) });
          this.#acknowledge(msg.updateId);
        } else {
          // Transient failure (e.g. the durable write failed): NO ack — the
          // offset stays; the update is redelivered on the next poll and
          // dedup makes that safe (EI-12).
          this.#noteError(err);
          throw new TelegramAdapterError(this.#redact(String((err as Error)?.message ?? err)));
        }
      }
    }
    return { fetched, processed, duplicates, refused };
  }

  // ---- inbound handling (verifiable origin + isolation + dedup + ack) ----
  async #handleUpdate(msg: TelegramInboundMessage): Promise<{ eventId?: string; duplicate: boolean }> {
    // 1. Conversation-kind isolation (E-N05): private ONLY; unknown REFUSES
    //    (never defaulted to private).
    const kind = mapTelegramChatType(msg.chat?.type);
    if (kind !== "private") {
      throw new TelegramAdapterIsolationError(`inbound refused: conversation kind "${kind}" (raw chat type "${String(msg.chat?.type)}") — the first integration accepts VERIFIED PRIVATE conversations ONLY; group/public are refused and an unknown kind is NEVER defaulted to private (E-N05)`);
    }
    // 1b. E-BC01 — INBOUND-TRIGGERED PAIRING REDEMPTION (the external
    //     identity possession proof): when the host composed the
    //     channel pairing store, an inbound message carrying an
    //     outstanding single-use pairing code is recognized HERE — at
    //     the adapter inbound boundary, BEFORE the governed
    //     conversational seam (the binding does NOT exist yet for
    //     that conversation). The redemption derives the sender +
    //     conversation FROM THE TRANSPORT (this update — an actual
    //     authenticated Telegram message) — NEVER a caller-supplied
    //     value — and materialises the VERIFIED binding through the
    //     EXISTING single-use pairing primitive. The code message is
    //     CONSUMED by the redemption (audited + acked; it NEVER
    //     traverses the governed conversational seam). A message
    //     carrying NO outstanding code is UNAFFECTED (the normal
    //     governed path stays BIT-IDENTICAL).
    if (this.#opts.channelPairingStore) {
      const code = typeof msg.text === "string" ? msg.text.trim() : "";
      if (code.length > 0) {
        const pairing = this.#opts.channelPairingStore.get(code);
        if (pairing) {
          this.#redeemPairingFromTransport(pairing, msg);
          this.#audit("telegram.pairing.inbound_code_consumed", { updateId: msg.updateId, pairingId: pairing.pairingId, note: "the pairing code message is consumed by the inbound redemption — it NEVER enters the governed conversational seam (E-BC01)" });
          return { duplicate: false };
        }
      }
    }
    // 2. Verifiable origin: the conversation must be host-registered AND
    //    resolve to a VERIFIED binding. Channel metadata (chat id, sender
    //    ref, phone, chat name) authorizes NOTHING (D-06/D-N04/E-CF01).
    const entry = this.#conversations.get(msg.chat.id);
    if (!entry) {
      throw new TelegramAdapterIsolationError(`inbound refused: conversation "${String(msg.chat?.id)}" is NOT in the runtime registry — an unregistered conversation has NO verifiable origin (fail closed)`);
    }
    if (entry.kind !== "private") {
      throw new TelegramAdapterIsolationError(`inbound refused: registered conversation kind "${entry.kind}" is not private (E-N05)`);
    }
    const binding: ChannelIdentityBinding | null = this.#bindingStore.requireVerified(entry.channelId);
    if (!binding) {
      throw new TelegramAdapterIsolationError(`inbound refused: the binding for conversation "${entry.conversationId}" is NOT verified (unverified/revoked => NO principal binding — D-INT-2 negative; fail closed)`);
    }
    if (isGroupOrPublicChannel(binding.channelKind)) {
      throw new TelegramAdapterIsolationError(`inbound refused: the binding channelKind "${binding.channelKind}" is a group/public channel kind (scoped surfaces only; the first integration refuses — E-N05/D-07)`);
    }
    const surfaces = scopedSurfacesForBinding(binding);
    if (surfaces.length === 0) {
      throw new TelegramAdapterIsolationError("inbound refused: the verified binding grants NO surfaces (fail closed)");
    }
    // 2b. E-W03: sender-vs-binding identity comparison + DURABLE binding
    // proof. The ACTUAL sender ref is UNTRUSTED channel metadata
    // (E-CF01): it is COMPARED against the identity associated with the
    // VERIFIED binding (the runtime-derived namespaced key's externalId,
    // re-derived tamper-evidently) and REFUSES on mismatch/absence/
    // in-memory-only binding (deterministic family: audited + acked —
    // poison-message defence; the event is NEVER persisted). Durable
    // presence is proven by a FRESH durable-record read of the binding
    // store FILE (NEVER an in-memory get — E-W03). The principal comes
    // from the VERIFIED binding ONLY; sender and conversation stay
    // DISTINCT.
    const senderCheck = verifySenderAgainstBinding({
      binding,
      observedExternalSenderRef: msg.externalSenderRef,
      durableRecordPresent: durableBindingRecordPresent(this.#bindingStore, entry.channelId),
    });
    if (!senderCheck.ok) {
      throw new TelegramAdapterIsolationError("inbound refused: " + String(senderCheck.refusalReason));
    }
    // 3. Dedup identity (EI-12 retransmission identity; stable across
    //    redeliveries).
    const dedupKey = "telegram:" + this.#identity.adapterInstanceId + ":" + msg.updateId;
    // 4. Normalization through the FROZEN helper: the frozen source kind
    //    "user" (trust "authenticated"), the principal from the VERIFIED
    //    host-side binding, the content marked UNTRUSTED (D-07/§2.7).
    const normalized = normalizeChannelInbound({
      binding,
      text: typeof msg.text === "string" ? msg.text : "",
      dedupKey,
    });
    // 5. ONE owner of ingest (E-W02): the SHARED governed seam drives
    //    persistence + dedup + the durable ack + the EXCLUSIVE claim +
    //    the unified governed turn + the correlated response. The
    //    adapter NEVER appends on its own here (NO duplicated ingest
    //    responsibility; the operational claim owner is the attached
    //    lifecycle — NO second authoritative claim store in the
    //    operational path). Absent seam => REFUSE (fail closed;
    //    transient family: the offset stays => redelivery is
    //    dedup-safe).
    if (!this.#ingress) {
      throw new TelegramAdapterError(
        "inbound refused: NO governed ingress seam attached — the operational path MUST traverse the shared ChannelIngressSeam (ONE owner of ingest; E-W02). The update is NOT acked (redelivery is dedup-safe)",
      );
    }
    // 6. The runtime-derived addressing (E-CF01/E-CF02): the namespaced
    //    key comes from the VERIFIED binding's canonical channelId (the
    //    runtime derivation — NEVER channel metadata); sender and
    //    conversation stay DISTINCT (the sender ref is UNTRUSTED as an
    //    identity/authority source).
    const key = this.#deriveIngressKey(binding);
    const addressing = {
      key,
      conversation: {
        schemaVersion: "channel-conversation-dimensions-v1" as const,
        conversationKind: "private" as const,
        externalSenderRef: typeof msg.externalSenderRef === "string" ? msg.externalSenderRef : "",
        conversationId: msg.chat.id,
      },
    };
    const res = await this.#ingress.processInbound(normalized, addressing);
    if (!res.accepted) {
      if (res.eventId) {
        // Persisted but the governed turn / delivery failed: transient
        // family — NO ack (the claim stays explicit-uncertain; a
        // redelivery is a dedup HIT => NO second turn; E-CE09).
        throw new TelegramAdapterError(
          "inbound: the governed ingress did NOT accept (explicit uncertainty — NO blind replay, E-CE09): " + String(res.refusalReason ?? ""),
        );
      }
      // Pre-persistence refusal (no verified+durable binding / isolation
      // / trust dimensions): deterministic — audited + acked
      // (poison-message defence); the event is NEVER persisted.
      throw new TelegramAdapterIsolationError(
        "inbound refused by the governed ingress (fail closed): " + String(res.refusalReason ?? ""),
      );
    }
    return { eventId: res.eventId, duplicate: res.duplicate === true };
  }

  /** E-W02: derive the namespaced ingress key from the VERIFIED
   *  binding's canonical channelId (the runtime derivation the
   *  host-side pairing uses — the channel NEVER chooses it, E-CF02). A
   *  non-canonical or mismatched key REFUSES (deterministic; fail
   *  closed). */
  #deriveIngressKey(binding: ChannelIdentityBinding): NamespacedBindingKey {
    const canonical = String(binding?.channelId ?? "");
    const parts = canonical.split("\u0000");
    if (parts.length !== 3) {
      throw new TelegramAdapterIsolationError(
        "inbound refused: the binding channelId is NOT a runtime-derived namespaced canonical key (E-CF02) — fail closed",
      );
    }
    const [platform, instanceId, externalId] = parts;
    if (platform !== "telegram" || instanceId !== this.#identity.adapterInstanceId || !externalId) {
      throw new TelegramAdapterIsolationError(
        "inbound refused: the namespaced binding key does NOT match this adapter instance (E-CF02 canonical key) — fail closed",
      );
    }
    return deriveBindingKey("telegram", this.#identity.adapterInstanceId, externalId);
  }

  /** E-BC01 — the INBOUND-TRIGGERED pairing redemption: the possession
   *  proof of the EXTERNAL identity. The sender + conversation are
   *  derived FROM THE TRANSPORT (this update — an actual authenticated
   *  Telegram message): the transport reveals the TRUE sender
   *  (external sender ref) + conversation (chat ref). A caller-supplied
   *  conversation id authorizes NOTHING here: the pairing's intended
   *  namespace (the conversation the issue RPC namespaced over) must be
   *  CONFIRMED BY THE TRANSPORT — a mismatch REFUSES BEFORE the pairing
   *  is consumed (the caller-supplied intent is NEVER the trusted
   *  destination). Fail-closed throughout (conservative refusal): an
   *  absent transport identity, a violated private-identity invariant,
   *  a mismatched namespace, a non-private pairing kind or ANY store
   *  failure => NO binding (deterministic family: audited + acked —
   *  poison-message defence). The EXISTING single-use pairing primitive
   *  is REUSED (get/channelKindFor/redeem — NO new pairing mechanism);
   *  the principal comes ONLY from the pairing's host-issued
   *  boundPrincipalId — the transport NEVER supplies a principal
   *  (E-CF01: a channel-supplied claim is structurally impossible). */
  #redeemPairingFromTransport(pairing: SingleUsePairing, msg: TelegramInboundMessage): void {
    const store = this.#opts.channelPairingStore;
    if (!store) {
      throw new TelegramAdapterRefusalError("inbound pairing redemption refused: NO channel pairing store composed (fail closed)");
    }
    const transportConversation = String(msg.chat?.id ?? "");
    const transportSender = typeof msg.externalSenderRef === "string" ? msg.externalSenderRef : "";
    if (!transportConversation || !transportSender) {
      throw new TelegramAdapterIsolationError("inbound pairing redemption refused: the transport revealed NO sender/conversation identity — a pairing REQUIRES the transport-derived identity (fail closed)");
    }
    if (transportSender !== transportConversation) {
      throw new TelegramAdapterIsolationError(`inbound pairing redemption refused: the transport sender "${transportSender}" does NOT match the transport conversation "${transportConversation}" — the private-identity invariant is violated; the pairing is NOT consumed (fail closed)`);
    }
    // The intended namespace must be CONFIRMED BY THE TRANSPORT: the
    // caller-supplied conversation id (the issue-time intent) is NOT
    // the trusted destination — the transport decides (E-BC01).
    if (transportConversation !== pairing.key.externalId) {
      throw new TelegramAdapterIsolationError(`inbound pairing redemption refused: the transport conversation "${transportConversation}" does NOT match the pairing's intended namespace "${pairing.key.externalId}" — NO possession proof; the pairing is NOT consumed (fail closed)`);
    }
    // NAMESPACED-KEY VERIFICATION BEFORE the redemption (the SYMMETRIC
    // namespace isolation: NO channel may redeem a pairing belonging to
    // ANOTHER namespace). The pairing's platform + adapter instance +
    // canonical key are verified against THIS adapter instance BEFORE
    // the consumption — a pairing of ANOTHER platform/instance (even
    // with the SAME external ID) is REFUSED and NOT consumed (fail
    // closed). The externalId comparison ALONE is an INCOMPLETE
    // namespace check now that both platforms share the PairingStore.
    const pairingKeyValidation = validateNamespacedBindingKey(pairing.key);
    let expectedCanonical = "";
    try {
      expectedCanonical = deriveBindingKey("telegram", this.#identity.adapterInstanceId, pairing.key.externalId).canonical;
    } catch {
      throw new TelegramAdapterIsolationError(
        "inbound pairing redemption refused: the pairing key CANNOT be re-derived for this adapter instance (fail closed) — the pairing is NOT consumed",
      );
    }
    if (
      pairingKeyValidation !== null ||
      pairing.key.platform !== "telegram" ||
      pairing.key.adapterInstanceId !== this.#identity.adapterInstanceId ||
      pairing.key.canonical !== expectedCanonical
    ) {
      throw new TelegramAdapterIsolationError(
        `inbound pairing redemption refused: the pairing's namespaced key does NOT belong to THIS Telegram adapter instance (platform "${pairing.key.platform}" / instance "${pairing.key.adapterInstanceId}") — the externalId comparison ALONE is NOT a complete namespace check (the SYMMETRIC property: NO channel redeems another namespace's pairing); the pairing is NOT consumed (fail closed)`,
      );
    }
    // PRIVATE kind ONLY (E-N05) — checked BEFORE the pairing is
    // consumed (the first integration registers PRIVATE conversations
    // ONLY; the pairing is NOT consumed on a kind refusal).
    const channelKind = store.channelKindFor(pairing.pairingId) ?? "";
    if (!KNOWN_PRIVATE_CHANNEL_KINDS.includes(channelKind)) {
      throw new TelegramAdapterIsolationError(`inbound pairing redemption refused: the pairing channelKind "${channelKind}" is NOT private (E-N05; the pairing is NOT consumed — fail closed)`);
    }
    // The durable single-use redemption — the EXISTING primitive (the
    // consumption marker is DURABLE before the binding; the
    // gateway-owned ownership gate backs concurrent protection). EVERY
    // store failure refuses (deterministic family): an expired/
    // consumed/replayed pairing NEVER produces a verified binding.
    let binding: ChannelIdentityBinding;
    try {
      binding = store.redeem(pairing.pairingId, { redeemedBy: "telegram-transport-inbound:" + transportSender });
    } catch (err) {
      throw new TelegramAdapterIsolationError("inbound pairing redemption refused: the single-use redemption FAILED (" + this.#redact(String((err as Error)?.message ?? err)) + ") — NO binding materialises (fail closed)");
    }
    // The conversation becomes a LEGAL destination (the SAME
    // registration act the host-side redemption performs — the runtime
    // destination registry is DURABLE, E-CE10).
    this.registerConversation({ conversationId: pairing.key.externalId, channelId: binding.channelId, kind: "private" });
    this.#audit("telegram.pairing.inbound_redeemed", { pairingId: pairing.pairingId, principalId: binding.principalId, canonicalKey: binding.channelId, conversationId: pairing.key.externalId, senderRef: transportSender, note: "transport-derived sender + conversation — the external-identity possession proof (E-BC01)" });
  }

  /** Advance the durable acknowledgement offset (updateId EXCLUSIVE — the
   *  official getUpdates offset semantics). */
  #acknowledge(updateId: number): void {
    const next = Math.max(this.#offset, updateId + 1);
    if (next === this.#offset) return;
    // E-W06: the in-memory offset advances ONLY AFTER the durable write
    // succeeded — a write failure leaves the offset untouched (the
    // redelivery is dedup-safe); the ack is NEVER ahead of durability.
    const file: AdapterStateFile = { version: TELEGRAM_ADAPTER_STORE_VERSION, savedAt: this.#now(), offset: next };
    atomicWrite(this.#stateFile, JSON.stringify(file, null, 2), 0o600);
    this.#offset = next;
  }

  // ---- outbound (E-CF04 correlation; runtime-determined destination) ----
  async send(input: TelegramSendInput): Promise<OutboundDeliveryRecord> {
    this.requireCapability("send.outbound");
    if (!isObj(input)) throw new TelegramAdapterRefusalError("send: an input object is required");
    // 1. The destination is RUNTIME-determined (E-CE10): the runtime
    //    registry is the ONLY legal destination source; a model-chosen or
    //    caller-claimed destination authorizes NOTHING.
    const entry = this.resolveDestination(input?.conversationId);
    if (!entry) {
      throw new TelegramAdapterRefusalError(`send refused: conversation "${String(input?.conversationId)}" is NOT in the runtime registry — the destination is RUNTIME-determined (E-CE10); an unregistered destination refuses`);
    }
    if (entry.kind !== "private") {
      throw new TelegramAdapterIsolationError(`send refused: the destination conversation kind "${entry.kind}" is not private (E-N05)`);
    }
    const binding = this.#bindingStore.requireVerified(entry.channelId);
    if (!binding) {
      throw new TelegramAdapterIsolationError(`send refused: the binding for destination "${entry.conversationId}" is NOT verified (fail closed)`);
    }
    const destinationRef = "telegram:" + this.#identity.adapterInstanceId + ":" + entry.conversationId;
    if (input.claimedDestination !== undefined && input.claimedDestination !== destinationRef) {
      throw new TelegramAdapterRefusalError("send refused: the claimed destination does NOT match the runtime-resolved destination (a claim authorizes NOTHING — E-CE10)");
    }
    // 2. Per-kind correlation input (E-CF04) — the outbound layer refuses
    //    every missing per-kind identity (a conversational reply NEVER
    //    carries a synthetic mission/subscription).
    const correlationInput = this.#buildCorrelationInput(input, destinationRef);
    const record = this.#ledger.reserve(correlationInput);
    if (record.state !== "delivery_reserved") {
      // An idempotent re-reserve of an already-dispatched delivery: NO
      // blind resend (automatic_resume FORBIDDEN).
      return record;
    }
    // 3. E-BC03: the dispatch RIDES THE ONE TRANSPORT GATE — send()
    //    NEVER calls the transport directly (the gate is INESCAPABLE):
    //    the gate verifies the durable delivery identity + the ledger's
    //    EXCLUSIVE dispatch claim (reserved above — the SAME claim
    //    primitive), the capability, the RUNTIME-resolved destination,
    //    the private kind and the CURRENT verified binding, and tracks
    //    the dispatch for quiescence. A platform-API acceptance is NOT
    //    the user reading the message (E-CF04) — the record stays
    //    "sent".
    let acceptance;
    try {
      acceptance = await this.dispatchThroughGate({ conversationId: entry.conversationId, text: String(input.text ?? ""), deliveryId: record.deliveryId });
    } catch (err) {
      try { this.#ledger.markUncertain(record.deliveryId, "the gated dispatch failed: " + this.#redact(String((err as Error)?.message ?? err))); } catch { /* a record already settled by another authoritative path is NEVER overwritten */ }
      this.#noteError(err);
      throw new TelegramAdapterError("send failed (explicit uncertainty recorded — NO blind resend): " + this.#redact(String((err as Error)?.message ?? err)));
    }
    if (!acceptance || acceptance.accepted !== true) {
      const why = "the transport refused the send" + (acceptance?.error ? ": " + acceptance.error : "");
      try { this.#ledger.markUncertain(record.deliveryId, why); } catch { /* a record already settled by another authoritative path is NEVER overwritten */ }
      throw new TelegramAdapterRefusalError("send refused: " + why + " (explicit uncertainty recorded — NO blind resend)");
    }
    const dispatched = this.#ledger.dispatch(record.deliveryId, {
      kind: "telegram-bot-api-acceptance",
      ref: String(acceptance.transportRef),
      acceptedAt: acceptance.acceptedAt,
    });
    this.#audit("telegram.outbound.sent", { deliveryId: dispatched.deliveryId, kind: dispatched.kind, correlationId: dispatched.correlationId, note: "platform acceptance — NOT a user read" });
    return dispatched;
  }

  /** E-RC05 / E-BC03: the GATED transport dispatch — the ONE transport
   *  boundary EVERY delivery rides (conversational reply AND mission
   *  notification AND the ledger-reserve path). The gate applies the
   *  checks (send.outbound capability + RUNTIME-resolved destination +
   *  private kind + the CURRENT verified binding at execution time) AND
   *  CONSUMES the durable delivery identity: the input MUST carry the
   *  ledger `deliveryId` and the gate VERIFIES the EXCLUSIVE dispatch
   *  claim is ACTIVE for it (the ledger state delivery_reserved + the
   *  live claim — the SAME reserve/dispatch claim primitive; NO third
   *  claim mechanism) BEFORE the transport send. An UNCLAIMED or
   *  ALREADY-SETTLED delivery is UNREACHABLE through the gate; a
   *  concurrent second dispatch of the SAME delivery is refused
   *  (boundary exclusivity). The dispatch registers for QUIESCENCE
   *  tracking (quiesce() awaits it — a delivery started independently
   *  of polling is NEVER untracked). The lifecycle owns the dispatch
   *  evidence; this primitive audits the gated dispatch ONLY (never
   *  "sent"). A transport throw PROPAGATES (the caller records the
   *  explicit uncertainty — NO blind resend). E-BC03-R: the transport
   *  carries EXCLUSIVELY the ledger-AUTHORIZED destination + content
   *  (the claim is the authority — a caller-supplied mismatch REFUSES
   *  with ZERO HTTP); the exclusivity is held until the DURABLE
   *  settlement (NOT the HTTP completion); the OUTBOUND ADMISSION gate
   *  refuses a NEW dispatch AFTER stop() closed the admission
   *  (already-admitted operations COMPLETE through the drain). */
  async dispatchThroughGate(input: { conversationId: string; text: string; deliveryId: string }): Promise<{ accepted: boolean; transportRef?: string; acceptedAt?: number; error?: string }> {
    this.requireCapability("send.outbound");
    if (!isObj(input)) throw new TelegramAdapterRefusalError("dispatchThroughGate: an input object is required");
    // 0. E-BC03: the DURABLE delivery identity is REQUIRED — the gate is
    //    unreachable with an unclaimed delivery (fail closed).
    const deliveryId = nonEmptyStr(input.deliveryId, "deliveryId (the durable delivery identity — the gate is unreachable with an unclaimed delivery; E-BC03)");
    // 0b. E-BC03-R: the OUTBOUND ADMISSION gate — the in-flight counter
    //     is TRACKING, NOT admission: a NEW dispatch request AFTER the
    //     adapter's EXISTING stop() CLOSED the admission REFUSES (fail
    //     closed). The operations ALREADY admitted BEFORE the admission
    //     closed COMPLETE through the drain (the gate NEVER aborts an
    //     admitted operation — quiesce() still awaits them).
    if (!this.#outboundAdmissionOpen) {
      throw new TelegramAdapterRefusalError(`dispatchThroughGate refused: the adapter's OUTBOUND ADMISSION is CLOSED (stop initiated — the adapter is draining): a NEW dispatch request REFUSES (fail closed; E-BC03-R); operations admitted BEFORE the admission closed complete through the drain`);
    }
    // 1. The destination is RUNTIME-determined (E-CE10): the runtime
    //    registry is the ONLY legal destination source; an unregistered
    //    destination refuses.
    const entry = this.resolveDestination(input.conversationId);
    if (!entry) {
      throw new TelegramAdapterRefusalError(`dispatchThroughGate refused: conversation "${String(input.conversationId)}" is NOT in the runtime registry — the destination is RUNTIME-determined (E-CE10); an unregistered destination refuses`);
    }
    if (entry.kind !== "private") {
      throw new TelegramAdapterIsolationError(`dispatchThroughGate refused: the destination conversation kind "${entry.kind}" is not private (E-N05)`);
    }
    // 2. CURRENT authority verified at execution time (fail closed — a
    //    binding verified ONCE at pairing is NOT enough if it is no
    //    longer verified at dispatch).
    const binding = this.#bindingStore.requireVerified(entry.channelId);
    if (!binding) {
      throw new TelegramAdapterIsolationError(`dispatchThroughGate refused: the binding for destination "${entry.conversationId}" is NOT verified at execution time (fail closed)`);
    }
    // 3. E-BC03/E-BC03-R: the EXCLUSIVE dispatch claim is VERIFIED
    //    ACTIVE in the SHARED ledger BEFORE the transport send (the SAME
    //    claim primitive reserve/dispatch use). An unclaimed /
    //    already-settled delivery NEVER reaches the transport. The
    //    exclusivity marker is held from admission until the claim is
    //    DURABLY settled (the ledger record LEAVES delivery_reserved) —
    //    NOT until the HTTP returns: a marker whose record already LEFT
    //    delivery_reserved is stale (released HERE — the claim check
    //    below refuses ANY re-dispatch of a settled delivery), while a
    //    marker whose record is STILL delivery_reserved is the REAL
    //    in-flight window (the HTTP pending OR the post-HTTP
    //    receipt-persistence window) => the reservation is consumed
    //    EXACTLY ONCE across the ENTIRE operational window.
    if (this.#dispatchingDeliveries.has(deliveryId)) {
      const markerRecord = this.#ledger.get(deliveryId);
      if (markerRecord && markerRecord.state === "delivery_reserved") {
        throw new TelegramAdapterRefusalError(`dispatchThroughGate refused: delivery "${deliveryId}" carries an EXCLUSIVE dispatch that is IN-FLIGHT / NOT yet durably settled — the gate is exclusive until the DURABLE receipt persists (E-BC03/E-BC03-R; fail closed)`);
      }
      this.#dispatchingDeliveries.delete(deliveryId);
    }
    const claimRecord = this.#ledger.get(deliveryId);
    if (!claimRecord || claimRecord.state !== "delivery_reserved" || !claimRecord.dispatchClaim) {
      throw new TelegramAdapterRefusalError(`dispatchThroughGate refused: delivery "${deliveryId}" does NOT carry an ACTIVE exclusive dispatch claim in the outbound ledger (state: ${claimRecord ? claimRecord.state : "unknown"}) — an unclaimed or already-settled delivery NEVER reaches the transport (E-BC03; fail closed)`);
    }
    // 3b. E-BC03-R: the AUTHORITATIVE destination + content — the claim
    //     record is the AUTHORITY: the caller-supplied destination /
    //     content are CROSS-CHECKED against the ledger-AUTHORIZED values
    //     (a mismatch is a forgery/tamper => REFUSE with ZERO HTTP) and
    //     the transport sends EXCLUSIVELY the ledger-authorized data.
    const authorizedDestinationRef = "telegram:" + this.#identity.adapterInstanceId + ":" + entry.conversationId;
    if (claimRecord.authorizedDestination !== authorizedDestinationRef) {
      throw new TelegramAdapterRefusalError(`dispatchThroughGate refused: the caller-supplied destination does NOT match the ledger-AUTHORIZED destination of claim "${deliveryId}" (authorized: "${claimRecord.authorizedDestination}"; presented: "${authorizedDestinationRef}") — the transport sends ONLY the ledger-authorized data (E-BC03-R; fail closed)`);
    }
    const authorizedContent = String(claimRecord.content ?? "");
    const presentedContent = String(input.text ?? "");
    if (presentedContent !== authorizedContent) {
      throw new TelegramAdapterRefusalError(`dispatchThroughGate refused: the caller-supplied content does NOT match the ledger-AUTHORIZED content of claim "${deliveryId}" — the transport sends ONLY the ledger-authorized data (E-BC03-R; fail closed)`);
    }
    // 4. Quiescence tracking + DURABLE-SETTLEMENT exclusivity: the
    //    dispatch is registered BEFORE the transport send. The in-flight
    //    counter resolves in finally (the HTTP tracking — quiesce()
    //    awaits it), while the exclusivity marker is held until the
    //    DURABLE settlement (the ledger record leaves
    //    delivery_reserved; reconciled at the next gate entry for this
    //    delivery + by the quiesce() drain sweep) — the ownership of
    //    the operation ends ONLY at the durable receipt (or the explicit
    //    uncertainty), NOT at the HTTP completion.
    this.#dispatchingDeliveries.add(deliveryId);
    this.#outboundInFlight += 1;
    let acceptance;
    try {
      // E-BC03-R: the transport carries EXCLUSIVELY the
      // ledger-AUTHORIZED content (the destination is the SAME
      // runtime-resolved conversation the claim authorizes — verified
      // equal above).
      acceptance = await this.#transport.sendMessage({ destination: entry.conversationId, text: authorizedContent });
    } finally {
      this.#outboundInFlight -= 1;
      // E-BC03-R: the exclusivity marker is NOT released HERE — the HTTP
      // completion is NOT the durable settlement (the stale marker is
      // reconciled at the next gate entry for this delivery and by the
      // quiesce() drain sweep; the claim check refuses ANY re-dispatch
      // of a settled delivery).
    }
    this.#audit("telegram.outbound.dispatch_gated", { conversationId: entry.conversationId, deliveryId, accepted: acceptance?.accepted === true, note: "gated transport dispatch — the delivery identity + the ledger's EXCLUSIVE dispatch claim verified at the boundary (E-BC03); the lifecycle owns the dispatch evidence (E-RC05)" });
    const out: { accepted: boolean; transportRef?: string; acceptedAt?: number; error?: string } = { accepted: acceptance?.accepted === true };
    if (acceptance && acceptance.transportRef !== undefined) out.transportRef = String(acceptance.transportRef);
    if (acceptance && acceptance.acceptedAt !== undefined) out.acceptedAt = acceptance.acceptedAt;
    if (acceptance && acceptance.error !== undefined) out.error = String(acceptance.error);
    return out;
  }

  #buildCorrelationInput(input: TelegramSendInput, destinationRef: string): OutboundCorrelationInput {
    const base = { authorizedDestination: destinationRef, content: String(input.text ?? "") };
    switch (input.kind) {
      case "conversational_reply":
        return { ...base, kind: "conversational_reply", inboundEventId: nonEmptyStr(input.inboundEventId, "inboundEventId (a conversational reply correlates to the inbound event — no synthetic ids)") };
      case "supervision_result": {
        const subject = input.subject;
        if (!isObj(subject) || !nonEmptyStr(subject.id, "subject.id")) {
          throw new TelegramAdapterRefusalError("send refused: supervision_result requires the authenticated request id + the scoped subject");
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
        throw new TelegramAdapterRefusalError(`send refused: unknown outbound kind "${String(input.kind)}" (the OutboundKind vocabulary is frozen)`);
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
  // E-W02 DISCLOSURE: in the OPERATIONAL path the EXCLUSIVE claim owner
  // is the attached governed ingress lifecycle (InboundLifecycle /
  // ProcessingClaimStore — ONE authoritative claim store). The ladder
  // below is a COMPONENT PRIMITIVE (host-side direct calls); it is
  // NEVER part of the operational ingest path and is NOT an
  // authoritative source there.
  /** Reserve the EXCLUSIVE, DURABLE processing claim correlated to the event
   *  identity (E-CF03). A second claim for the same live event refuses. */
  reserveProcessingClaim(input: { eventId: string; principalId: string }): ProcessingClaim {
    this.requireCapability("receive.inbound");
    const eventId = nonEmptyStr(input?.eventId, "eventId");
    const principalId = nonEmptyStr(input?.principalId, "principalId (host-side verified)");
    for (const existing of this.#claims.values()) {
      if (existing.eventId === eventId && existing.claimState !== "response_persisted") {
        throw new TelegramAdapterRefusalError(`reserveProcessingClaim: event ${eventId} already carries a live claim (${existing.claimState}) — the claim is EXCLUSIVE (E-CF03)`);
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
    this.#audit("telegram.claim.reserved", { eventId, claimId: claim.claimId });
    return claim;
  }

  /** Advance a claim through the frozen lifecycle (reserved -> turn_started
   *  -> response_persisted; turn_started -> indeterminate). */
  advanceProcessingClaim(claimId: string, state: "turn_started" | "response_persisted" | "indeterminate"): ProcessingClaim {
    this.loadClaims();
    const claim = this.#claims.get(String(claimId));
    if (!claim) throw new TelegramAdapterStoreError(`advanceProcessingClaim: unknown claimId ${String(claimId)}`);
    const ok =
      (claim.claimState === "reserved" && state === "turn_started") ||
      (claim.claimState === "turn_started" && (state === "response_persisted" || state === "indeterminate"));
    if (!ok) {
      throw new TelegramAdapterRefusalError(`advanceProcessingClaim: the transition ${claim.claimState} -> ${state} is NOT allowed (fail closed)`);
    }
    claim.claimState = state;
    this.#persistClaims();
    this.#audit("telegram.claim.advanced", { claimId, state });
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
      this.#audit("telegram.recovery", { eventId: claim.eventId, claimState: claim.claimState, action });
    }
    return entries;
  }

  // ---- health (observable with explicit errors) ----
  health(): TelegramAdapterHealth {
    this.requireCapability("health.observe");
    this.loadClaims();
    const records = this.#ledger.list();
    return {
      adapterId: TELEGRAM_ADAPTER_ID,
      adapterInstanceId: this.#identity.adapterInstanceId,
      running: this.#running,
      offset: this.#offset,
      queueDepth: this.#queue.length,
      maxQueueDepth: this.#maxQueueDepth,
      lastError: this.#lastError,
      consecutiveTransportFailures: this.#consecutiveTransportFailures,
      openClaims: this.openClaims,
      pendingDeliveries: records.filter((r) => r.state === "delivery_reserved" || r.state === "sent").length,
      updatedAt: this.#now(),
      transportDisclosure: "controlled-transport validation only — NOT real-platform validation (no real credentials in this environment; production_cutover: BLOCKED)",
    };
  }

  // ---- credential protection ----
  /** Redact the bot credential from ANY string leaving the adapter (logs,
   *  audit, errors). The credential is NEVER part of the cognitive context:
   *  the normalized event payload carries only the untrusted channel
   *  content (normalizeChannelInbound, D-07/§2.7). */
  redact(text: string): string { return this.#redact(text); }

  #redact(text: string): string {
    if (typeof text !== "string" || this.#botToken.length === 0) return String(text ?? "");
    return text.split(this.#botToken).join("[redacted:telegram-credential]");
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
    this.#log("telegram adapter error: " + this.#lastError);
  }

  // ---- durable state ----
  #loadDurable(): void {
    if (fs.existsSync(this.#stateFile)) {
      let raw: unknown;
      try { raw = JSON.parse(fs.readFileSync(this.#stateFile, "utf8")); }
      catch (err) { throw new TelegramAdapterCorruptionError(`adapter state unreadable (fail closed): ${String(err)}`); }
      if (!isObj(raw) || raw.version !== TELEGRAM_ADAPTER_STORE_VERSION || !Number.isFinite(raw.offset)) {
        throw new TelegramAdapterCorruptionError("adapter state has an unsupported shape (fail closed)");
      }
      this.#offset = raw.offset as number;
    }
    // E-RC02: the DURABLE destination registry is REBUILT at construction
    // (a conversation paired BEFORE a restart is a legal destination
    // AFTER it — the runtime registry CONTINUES).
    this.#loadConversations();
    this.loadClaims();
  }

  /** E-RC02: LOAD the durable destination registry (fail closed on any
   *  corruption — the SAME discipline as the state + claims stores). */
  #loadConversations(): void {
    if (!fs.existsSync(this.#conversationsFile)) return;
    let raw: unknown;
    try { raw = JSON.parse(fs.readFileSync(this.#conversationsFile, "utf8")); }
    catch (err) { throw new TelegramAdapterCorruptionError(`destination registry unreadable (fail closed): ${String(err)}`); }
    if (!isObj(raw) || raw.version !== TELEGRAM_ADAPTER_STORE_VERSION || !Array.isArray(raw.conversations)) {
      throw new TelegramAdapterCorruptionError("destination registry has an unsupported shape (fail closed)");
    }
    for (const c of raw.conversations as unknown[]) {
      if (!isObj(c) || typeof c.conversationId !== "string" || c.conversationId.length === 0 || typeof c.channelId !== "string" || c.channelId.length === 0 || c.kind !== "private" || !Number.isFinite(c.registeredAt)) {
        throw new TelegramAdapterCorruptionError("destination registry record invalid (fail closed)");
      }
      this.#conversations.set(c.conversationId as string, c as RegisteredConversation);
    }
  }

  loadClaims(): void {
    if (!fs.existsSync(this.#claimsFile)) return;
    let raw: unknown;
    try { raw = JSON.parse(fs.readFileSync(this.#claimsFile, "utf8")); }
    catch (err) { throw new TelegramAdapterCorruptionError(`claims store unreadable (fail closed): ${String(err)}`); }
    if (!isObj(raw) || raw.version !== TELEGRAM_ADAPTER_STORE_VERSION || !Array.isArray(raw.claims)) {
      throw new TelegramAdapterCorruptionError("claims store has an unsupported shape (fail closed)");
    }
    this.#claims.clear();
    for (const c of raw.claims as unknown[]) {
      if (isObj(c) && typeof c.claimId === "string" && c.claimId) {
        this.#claims.set(c.claimId as string, c as ProcessingClaim);
      }
    }
  }

  #persistClaims(): void {
    const file: ClaimsFile = { version: TELEGRAM_ADAPTER_STORE_VERSION, savedAt: this.#now(), claims: [...this.#claims.values()] };
    atomicWrite(this.#claimsFile, JSON.stringify(file, null, 2), 0o600);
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
    throw new TelegramAdapterRefusalError(`${field} must be a non-empty string`);
  }
  return v;
}

// Re-export the transport seam + the controlled double (loud disclosure in
// telegram-transport.ts: the double is NOT real-platform validation).
export { ControlledTelegramTransport } from "./telegram-transport.ts";
export type { TelegramTransport, TelegramInboundMessage, TelegramSendAcceptance, TelegramChatRef } from "./telegram-transport.ts";