// SPEC-E001 / CONTRACT-FREEZE-E001 — Tranche E (Multichannel Integration) — S-C.
// TELEGRAM TRANSPORT SEAM. NEW file; S-C owns it.
//
// The adapter's transport is INJECTABLE (TelegramTransport). This environment
// holds NO real credentials, so the official-API polling transport is declared
// as an interface and the tests run against a CONTROLLED TRANSPORT DOUBLE.
//
// DISCLOSURE (loud): the ControlledTelegramTransport below is a TEST-ONLY
// controlled transport double. It is NOT real-platform validation and it
// NEVER simulates a real-platform activation. Any test that exercises the
// adapter through this double proves adapter logic ONLY — real Telegram Bot
// API behaviour (getUpdates semantics, sendMessage acceptance, error codes)
// is UNVALIDATED here and MUST be re-validated with real credentials before
// any production cutover (production_cutover: BLOCKED).
//
// Official-API discipline encoded in the interface:
//   - getUpdates(offset) long/short polling — the offset is the durable
//     acknowledgement point; the adapter advances it ONLY after durable
//     persistence of the inbound event (E-CF03 ack discipline).
//   - sendMessage returns a transport ACCEPTANCE reference — a platform-API
//     acceptance is NOT the user reading the message (E-CF04).
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.

// ============================================================================
// The injectable transport interface (the adapter's ONLY transport surface)
// ============================================================================

/** A platform chat reference AS SEEN BY THE TRANSPORT. `type` is the raw
 *  platform chat-type string; the adapter maps it onto the frozen
 *  ConversationKind (ordis-channel-runtime.ts) and REFUSES anything that is
 *  not verified private (isolation E-N05). */
export interface TelegramChatRef {
  id: string;
  /** Raw platform chat type (e.g. "private", "group", "supergroup",
   *  "channel", "broadcast"). UNTRUSTED as an authority source. */
  type: string;
}

/** One inbound update as delivered by the transport. `externalSenderRef` is
 *  the platform sender identifier — UNTRUSTED as an identity/authority source
 *  (E-CF01: never a privilege inference; the principal comes from the
 *  host-side VERIFIED binding). */
export interface TelegramInboundMessage {
  /** The platform update id (stable across redeliveries — the dedup identity
   *  base, EI-12). */
  updateId: number;
  messageId: number;
  text: string;
  chat: TelegramChatRef;
  externalSenderRef: string;
}

/** The transport acceptance of ONE outbound send. `transportRef` is the
 *  platform acceptance reference (transport evidence). DISCLOSURE: a
 *  platform-API acceptance is NOT the user reading the message (E-CF04). */
export interface TelegramSendAcceptance {
  accepted: boolean;
  transportRef: string;
  acceptedAt: number;
  /** Present when accepted === false (explicit error — never silent). */
  error?: string;
}

/** The injectable transport interface. The REAL implementation wraps the
 *  official Bot API (getUpdates long/short polling + sendMessage); the tests
 *  inject the controlled transport double below. NO real credentials exist in
 *  this environment — nothing here activates against a real platform. */
export interface TelegramTransport {
  readonly platform: "telegram";
  /** Official-API long/short polling. `offset` is EXCLUSIVE: the transport
   *  returns updates with updateId > offset (the same discipline as the
   *  official getUpdates offset). timeoutMs 0 = short poll. */
  getUpdates(input: { offset: number; timeoutMs?: number; limit?: number }): Promise<TelegramInboundMessage[]>;
  sendMessage(input: { destination: string; text: string }): Promise<TelegramSendAcceptance>;
  /** E-RC02 (additive, OPTIONAL): the official identity probe (getMe) —
   *  the bot-credential verification surface. The REAL transport and the
   *  controlled double both expose it; the adapter's operational
   *  activation gate REFUSES a transport that does NOT (fail closed). */
  getMe?(): Promise<{ id: string; username: string }>;
}

// ============================================================================
// Controlled transport double (TEST-ONLY — NOT real-platform validation)
// ============================================================================

export interface ControlledTelegramTransportOptions {
  transportId?: string;
  now?: () => number;
}

/**
 * CONTROLLED TRANSPORT DOUBLE — test-only scaffolding.
 *
 * DISCLOSURE: this double is NOT real-platform validation. It stands in for
 * the official-API transport boundary in tests (the same discipline as the
 * INT-C ControlledTransport: the fake replaces the transport, NEVER the unit
 * under test). It records what the adapter asked of the transport (offsets,
 * sends) so the tests can verify adapter discipline, and it supports fault
 * injection so the adapter's fail-closed behaviour is observable. It NEVER
 * simulates a real-platform activation and proves NOTHING about real Telegram
 * Bot API behaviour.
 */
export class ControlledTelegramTransport implements TelegramTransport {
  readonly platform = "telegram";
  readonly transportId: string;
  #queue: TelegramInboundMessage[] = [];
  #sends: Array<{ destination: string; text: string; at: number; accepted: boolean }> = [];
  #offsetsSeen: number[] = [];
  #failGetUpdates: string | null = null;
  #failSend: string | null = null;
  #rejectSend: string | null = null;
  /** E-RC02: the getMe credential-verification fault seam. */
  #failGetMe: string | null = null;
  /** E-RC02: the controlled bot identity returned by getMe (fabricated —
   *  NOT a real credential; the double is NOT real-platform validation). */
  readonly controlledBotIdentity = { id: "controlled-telegram-bot-id", username: "controlled_telegram_bot" };
  #now: () => number;

  constructor(opts: ControlledTelegramTransportOptions = {}) {
    this.transportId = opts.transportId ?? "controlled-telegram-transport-1";
    this.#now = opts.now ?? (() => Date.now());
  }

  // ---- fault injection (test seams) ----
  /** The NEXT getUpdates call throws with this reason (transport outage). */
  failNextGetUpdates(reason: string): void { this.#failGetUpdates = reason; }
  /** The NEXT sendMessage call throws with this reason. */
  failNextSend(reason: string): void { this.#failSend = reason; }
  /** The NEXT sendMessage returns accepted:false with this error. */
  rejectNextSend(error: string): void { this.#rejectSend = error; }
  /** E-RC02: the NEXT getMe call throws with this reason (credential
   *  verification failure — the operational activation gate must REFUSE). */
  failNextGetMe(reason: string): void { this.#failGetMe = reason; }

  // ---- scripting (test seams) ----
  /** Queue inbound updates (the double serves them in updateId order,
   *  filtering by the exclusive offset exactly like the official API). */
  enqueue(...messages: TelegramInboundMessage[]): void {
    this.#queue.push(...messages);
    this.#queue.sort((a, b) => a.updateId - b.updateId);
  }

  /** The offsets the adapter passed to getUpdates (ack discipline check). */
  offsetsSeen(): number[] { return [...this.#offsetsSeen]; }
  /** Every sendMessage the adapter performed (evidence of NO blind resend). */
  sends(): ReadonlyArray<{ destination: string; text: string; at: number; accepted: boolean }> {
    return [...this.#sends];
  }
  /** Drop everything (per-test reset). */
  reset(): void {
    this.#queue = [];
    this.#sends = [];
    this.#offsetsSeen = [];
    this.#failGetUpdates = null;
    this.#failSend = null;
    this.#rejectSend = null;
    this.#failGetMe = null;
  }

  /** E-RC02: the getMe credential-verification probe (the double's
   *  controlled bot identity; failNextGetMe injects an explicit failure). */
  async getMe(): Promise<{ id: string; username: string }> {
    if (this.#failGetMe !== null) {
      const reason = this.#failGetMe;
      this.#failGetMe = null;
      throw new Error("controlled transport getMe failure: " + reason);
    }
    return { ...this.controlledBotIdentity };
  }

  async getUpdates(input: { offset: number; timeoutMs?: number; limit?: number }): Promise<TelegramInboundMessage[]> {
    this.#offsetsSeen.push(Number(input.offset));
    if (this.#failGetUpdates !== null) {
      const reason = this.#failGetUpdates;
      this.#failGetUpdates = null;
      throw new Error("controlled transport getUpdates failure: " + reason);
    }
    const offset = Number(input.offset);
    const limit = Number.isInteger(input.limit) && input.limit! > 0 ? input.limit! : 100;
    // Official-API offset discipline: EXCLUSIVE (updateId > offset). Updates
    // are RETAINED until the offset acknowledgement advances past them —
    // exactly like the real server-side semantics: an un-acked update is
    // redelivered on the next poll (the adapter's dedup makes that safe).
    return this.#queue.filter((m) => m.updateId > offset).slice(0, limit);
  }

  async sendMessage(input: { destination: string; text: string }): Promise<TelegramSendAcceptance> {
    if (this.#failSend !== null) {
      const reason = this.#failSend;
      this.#failSend = null;
      throw new Error("controlled transport sendMessage failure: " + reason);
    }
    if (this.#rejectSend !== null) {
      const error = this.#rejectSend;
      this.#rejectSend = null;
      const at = this.#now();
      this.#sends.push({ destination: input.destination, text: input.text, at, accepted: false });
      return { accepted: false, transportRef: "", acceptedAt: at, error };
    }
    const at = this.#now();
    this.#sends.push({ destination: input.destination, text: input.text, at, accepted: true });
    // The acceptance reference is TRANSPORT evidence only — a platform-API
    // acceptance is NOT the user reading the message (E-CF04).
    return { accepted: true, transportRef: "ctl-accept-" + this.#sends.length, acceptedAt: at };
  }
}