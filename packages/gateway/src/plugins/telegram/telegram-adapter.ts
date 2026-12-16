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
  ConversationKind,
  OutboundKind,
  PostRestartAction,
  ProcessingClaim,
} from "../../ordis-channel-runtime.ts";
import { OutboundCorrelationLedger } from "../../ordis-outbound.ts";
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
  #stateFile: string;
  #claimsFile: string;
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
  start(): void {
    if (this.#running) throw new TelegramAdapterRefusalError("start: the adapter is already running");
    this.#running = true;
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
    this.#log("telegram adapter stopped");
  }

  get running(): boolean { return this.#running; }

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
    this.#audit("telegram.conversation.registered", { conversationId, channelId });
    return entry;
  }

  /** Runtime destination lookup (the ONLY legal send destinations). */
  resolveDestination(conversationId: string): RegisteredConversation | null {
    return this.#conversations.get(String(conversationId)) ?? null;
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
  async #handleUpdate(msg: TelegramInboundMessage): Promise<{ event: PresenceEvent; duplicate: boolean }> {
    // 1. Conversation-kind isolation (E-N05): private ONLY; unknown REFUSES
    //    (never defaulted to private).
    const kind = mapTelegramChatType(msg.chat?.type);
    if (kind !== "private") {
      throw new TelegramAdapterIsolationError(`inbound refused: conversation kind "${kind}" (raw chat type "${String(msg.chat?.type)}") — the first integration accepts VERIFIED PRIVATE conversations ONLY; group/public are refused and an unknown kind is NEVER defaulted to private (E-N05)`);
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
    // 5. Durable persistence through the EXISTING event log (fsync before
    //    ack; dedup on the dedupKey).
    const res = this.#eventLog.appendChecked(normalized);
    // 6. Ack gate (E-CF03): the acknowledgement happens ONLY after the
    //    durable persistence returned.
    if (!canAcknowledgeInbound(true)) {
      throw new TelegramAdapterError("inbound: the ack gate refused after persistence (internal invariant violation)");
    }
    return res;
  }

  /** Advance the durable acknowledgement offset (updateId EXCLUSIVE — the
   *  official getUpdates offset semantics). */
  #acknowledge(updateId: number): void {
    const next = Math.max(this.#offset, updateId + 1);
    if (next === this.#offset) return;
    this.#offset = next;
    const file: AdapterStateFile = { version: TELEGRAM_ADAPTER_STORE_VERSION, savedAt: this.#now(), offset: this.#offset };
    atomicWrite(this.#stateFile, JSON.stringify(file, null, 2), 0o600);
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
    // 3. Dispatch through the transport. A platform-API acceptance is NOT
    //    the user reading the message (E-CF04) — the record stays "sent".
    let acceptance;
    try {
      acceptance = await this.#transport.sendMessage({ destination: entry.conversationId, text: String(input.text ?? "") });
    } catch (err) {
      this.#ledger.markUncertain(record.deliveryId, "the transport send threw: " + this.#redact(String((err as Error)?.message ?? err)));
      this.#noteError(err);
      throw new TelegramAdapterError("send failed (explicit uncertainty recorded — NO blind resend): " + this.#redact(String((err as Error)?.message ?? err)));
    }
    if (!acceptance || acceptance.accepted !== true) {
      const why = "the transport refused the send" + (acceptance?.error ? ": " + acceptance.error : "");
      this.#ledger.markUncertain(record.deliveryId, why);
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
    this.loadClaims();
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