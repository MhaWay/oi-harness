// SPEC-E001 / CONTRACT-FREEZE-E001 — Tranche E (Multichannel Integration) —
// E001_WHATSAPP_OFFICIAL_VERTICAL: WHATSAPP TRANSPORT SEAM. NEW file.
//
// OFFICIAL INTEGRATION ONLY (WA-01): the WhatsApp transport follows the
// WhatsApp Business Platform / Cloud API shape — messages send, webhook
// inbound (the official webhook payload grammar), media. Unsupported
// workarounds (unofficial libraries, reverse-engineered protocols) are
// FORBIDDEN and are NOT present here.
//
// EXTERNAL PREREQUISITES (DECLARED — never simulated; real_platform_validation
// stays NOT_PERFORMED while these do not exist): a Meta Business account
// (business verification for production), WhatsApp Business Platform /
// Cloud API access, a DEDICATED phone number (not on a normal WhatsApp), a
// Meta app with the WhatsApp product enabled, API credentials (permanent
// token, Phone Number ID, HTTPS webhook + App Secret). With the prerequisites
// unavailable the vertical proceeds in development-only mode with a
// CONTROLLED TRANSPORT DOUBLE; the double is NEVER presented as real-platform
// validation (synthetic_success_evidence: FORBIDDEN; transport_doubles:
// DISCLOSE).
//
// DISCLOSURE (loud): the ControlledWhatsAppTransport below is a TEST-ONLY
// controlled transport double. It is NOT real-platform validation and it
// NEVER simulates a real-platform activation. Any test that exercises the
// adapter through this double proves adapter logic ONLY — real Cloud API
// behaviour (webhook delivery semantics, messages acceptance, error codes,
// media) is UNVALIDATED here and MUST be re-validated with real credentials
// and the declared prerequisites before any production cutover
// (production_cutover: BLOCKED).
//
// Official-API discipline encoded in the interface:
//   - inbound arrives as OFFICIAL WEBHOOK payloads (parseWhatsAppWebhookPayload
//     validates the ACTUAL official Meta grammar: the business number is
//     identified by metadata.phone_number_id, the sender by messages[].from
//     and the message kind by messages[].type — the official messages surface
//     carries NO conversation-type field; an absent business identity AND no
//     explicit conversation type is UNKNOWN and the adapter REFUSES — never
//     defaulted to private, E-CE06); the OFFICIAL Groups API discriminator
//     messages[].group_id is RECOGNIZED: a message carrying group_id is a
//     GROUP message (from = the PARTICIPANT who sent it) — classified "group"
//     and REFUSED by the adapter BEFORE any authority mutation (no operational
//     group support is required);
//   - sendMessage returns a transport ACCEPTANCE reference — a platform-API
//     acceptance is NOT the user reading the message (E-CF04);
//   - the webhook acknowledgement is given ONLY after the durable
//     persistence of the inbound event (E-CF03 ack discipline).
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.

// ============================================================================
// The injectable transport interface (the adapter's ONLY transport surface)
// ============================================================================

/** A conversation reference AS SEEN BY THE TRANSPORT. `type` is the RAW
 *  platform conversation-type string; the adapter maps it onto the frozen
 *  ConversationKind (ordis-channel-runtime.ts) EXPLICITLY and REFUSES
 *  anything that is not verified private (WA-02/E-CE06). */
export interface WhatsAppChatRef {
  id: string;
  /** Raw platform conversation type (e.g. "personal", "group", "broadcast").
   *  UNTRUSTED as an authority source; classified EXPLICITLY — an unknown
   *  type is REFUSED, never defaulted to private. */
  type: string;
}

/** One inbound message as delivered by the transport (parsed from the
 *  official webhook payload). `externalSenderRef` is the platform sender
 *  identifier (the sender wa_id) — UNTRUSTED as an identity/authority source
 *  (E-CF01: never a privilege inference; the principal comes from the
 *  host-side VERIFIED binding). `wamid` is the platform message id — the
 *  dedup identity base (stable across webhook redeliveries, EI-12). */
export interface WhatsAppInboundMessage {
  wamid: string;
  text: string;
  conversation: WhatsAppChatRef;
  externalSenderRef: string;
  /** The ORIGINAL timestamp of the authenticated message (epoch MILLISECONDS,
   *  parsed from the official webhook messages[].timestamp — the official
   *  epoch-seconds string). The customer service window is opened/reset by
   *  THIS timestamp — NEVER by the processing clock (a redelivery, a restart
   *  or an out-of-order delivery NEVER extends the temporal authority).
   *  ABSENT / invalid => undefined (NO implicit window — fail closed). */
  timestamp?: number;
  /** The business identity the webhook identifies (the official
   *  metadata.phone_number_id). The adapter compares it against the
   *  credential-VERIFIED phone-number identity (fail closed — a webhook for
   *  another business number is refused WITHOUT mutations). */
  businessPhoneNumberId?: string;
  /** The OFFICIAL Groups API discriminator (messages[].group_id): PRESENT
   *  when the message belongs to a GROUP (from = the PARTICIPANT who sent
   *  it). The adapter REFUSES group messages BEFORE any authority mutation
   *  (no operational group support is required). ABSENT for 1:1 messages. */
  groupId?: string;
  /** Optional media reference (the official Cloud API media grammar: an
   *  image/document/etc. reference + an optional caption). */
  media?: { type: string; id: string; caption?: string };
}

/** The OFFICIAL Cloud API template component shape (WA-09 — the platform
 *  messaging restriction): {type, parameters} pairs. */
export interface WhatsAppTemplateComponent {
  /** The official component type (header/body/button/...). */
  type: string;
  /** The component parameters (official grammar: {type, text} pairs). */
  parameters?: Array<{ type: string; text?: string }>;
}

/** The OFFICIAL Cloud API TEMPLATE message shape (WA-09 — the platform
 *  messaging restriction, per the official Meta platform documentation):
 *  the official proactive-messaging mechanism. Platform facts: a NON-
 *  template (service) message may be sent ONLY inside the 24-hour CUSTOMER
 *  SERVICE WINDOW that each USER message OPENS and RESETS (free-form
 *  proactive contact is FORBIDDEN outside the window); TEMPLATE messages
 *  (marketing/utility/authentication categories) may be sent at ANY time.
 *  The wire shape is the official messages-request grammar: type "template"
 *  with template.name, template.language.code and template.components.
 *  DISCLOSURE: the platform's guarantee is NOT equivalent to the Telegram
 *  transport guarantee (Telegram allows free-form proactive sends anytime;
 *  WhatsApp FORBIDS them outside the window — the two transports are NEVER
 *  assumed equivalent). */
export interface WhatsAppTemplateMessage {
  /** The APPROVED template name (as registered with the platform). */
  name: string;
  /** The official template language grammar: { code }. */
  language: { code: string };
  /** The official template components ({type, parameters} pairs). */
  components?: WhatsAppTemplateComponent[];
}

/** The transport acceptance of ONE outbound send. `transportRef` is the
 *  platform acceptance reference (transport evidence). DISCLOSURE: a
 *  platform-API acceptance is NOT the user reading the message (E-CF04). */
export interface WhatsAppSendAcceptance {
  accepted: boolean;
  transportRef: string;
  acceptedAt: number;
  /** Present when accepted === false (explicit error — never silent). */
  error?: string;
}

/** The injectable transport interface (Cloud API shape). The REAL
 *  implementation wraps the official WhatsApp Business Platform / Cloud API
 *  (messages endpoint + webhook verification); the tests inject the
 *  controlled transport double below. NO real credentials exist in this
 *  environment — nothing here activates against a real platform. */
export interface WhatsAppTransport {
  readonly platform: "whatsapp";
  /** Official Cloud API messages send (POST /{phone-number-id}/messages
   *  shape). The destination is the RUNTIME-verified conversation id
   *  (never model-chosen — E-CE10); the adapter gate supplies it. When
   *  `template` is present the official request carries the TEMPLATE
   *  shape (type "template" with template.name / template.language.code /
   *  template.components — WA-09: the proactive mechanism); when absent the
   *  free-form text shape is sent (the REPLY shape, allowed ONLY inside the
   *  24-hour customer service window — the adapter enforces the rule). */
  sendMessage(input: { destination: string; text: string; template?: WhatsAppTemplateMessage }): Promise<WhatsAppSendAcceptance>;
  /** Official Cloud API media send (additive capability; the SAME gate +
   *  ledger discipline applies — ONE transport boundary). */
  sendMedia?(input: { destination: string; mediaRef: string; caption?: string }): Promise<WhatsAppSendAcceptance>;
  /** The identity probe (the official Phone Number profile surface) — the
   *  credential-verification seam: the adapter's operational activation
   *  gate REFUSES a transport that does NOT expose it (fail closed;
   *  E-CE14: an absent/invalid credential => NO false activation). */
  getPhoneNumberProfile?(): Promise<{ phoneNumberId: string; displayName: string; verifiedName?: string }>;
}

// ============================================================================
// Official webhook payload grammar (Cloud API webhook inbound)
// ============================================================================

export class WhatsAppWebhookError extends Error {}

/** Parse ONE official Cloud API webhook payload into normalized inbound
 *  messages. The grammar is the ACTUAL official WhatsApp Business Platform
 *  webhook shape: entry[].changes[].value.{messages[], metadata} — the
 *  business number is identified by metadata.phone_number_id, the sender by
 *  messages[].from and the message kind by messages[].type. The official
 *  messages surface carries NO conversation-type field: the classification
 *  is DERIVED from the official fields (messages[].from + messages[].type +
 *  metadata.phone_number_id => the official VERIFIED 1:1 PRIVATE path); the
 *  OFFICIAL Groups API discriminator messages[].group_id WINS when present
 *  (the message is a GROUP message — `from` is the PARTICIPANT — classified
 *  "group" and REFUSED by the adapter BEFORE any authority mutation); an
 *  EXPLICIT conversation type (when a deployment supplies one) is read
 *  EXPLICITLY and WINS when present; absent official fields yield "unknown"
 *  — the adapter REFUSES it (never defaulted to private; E-CE06/WA-02). A
 *  malformed payload REFUSES (WhatsAppWebhookError — the adapter treats a
 *  deterministic parse failure as a poison message: audited + acked). */
export function parseWhatsAppWebhookPayload(payload: unknown): WhatsAppInboundMessage[] {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw new WhatsAppWebhookError("webhook payload must be an object (the official Cloud API webhook grammar)");
  }
  const root = payload as Record<string, unknown>;
  const entries = Array.isArray(root.entry) ? root.entry : [];
  if (entries.length === 0) {
    throw new WhatsAppWebhookError("webhook payload carries NO entry (the official Cloud API webhook grammar)");
  }
  const out: WhatsAppInboundMessage[] = [];
  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) throw new WhatsAppWebhookError("webhook entry must be an object");
    const changes = Array.isArray((entry as Record<string, unknown>).changes) ? ((entry as Record<string, unknown>).changes as unknown[]) : [];
    for (const change of changes) {
      if (typeof change !== "object" || change === null) throw new WhatsAppWebhookError("webhook change must be an object");
      const value = (change as Record<string, unknown>).value;
      if (typeof value !== "object" || value === null) throw new WhatsAppWebhookError("webhook change.value must be an object");
      const v = value as Record<string, unknown>;
      // The OFFICIAL grammar: the business number is identified by
      // metadata.phone_number_id; an EXPLICIT conversation type (when a
      // deployment supplies one) is read EXPLICITLY and WINS when present.
      const meta = typeof v.metadata === "object" && v.metadata !== null ? (v.metadata as Record<string, unknown>) : {};
      const phoneNumberId = typeof meta.phone_number_id === "string" && meta.phone_number_id.length > 0 ? meta.phone_number_id : "";
      const explicitType = typeof meta.conversation_type === "string" && meta.conversation_type.length > 0 ? meta.conversation_type : "";
      const messages = Array.isArray(v.messages) ? (v.messages as unknown[]) : [];
      for (const m of messages) {
        if (typeof m !== "object" || m === null) throw new WhatsAppWebhookError("webhook message must be an object");
        const msg = m as Record<string, unknown>;
        const wamid = typeof msg.id === "string" ? msg.id : "";
        if (!wamid) throw new WhatsAppWebhookError("webhook message carries NO platform message id (wamid) — the dedup identity is REQUIRED");
        const from = typeof msg.from === "string" ? msg.from : "";
        if (!from) throw new WhatsAppWebhookError("webhook message carries NO sender (from) — the transport-derived sender identity is REQUIRED");
        const msgType = typeof msg.type === "string" ? msg.type : "";
        // The ORIGINAL message timestamp (official grammar: messages[].
        // timestamp — the epoch-seconds string). Absent / invalid => the
        // customer service window opens NO implicit window (fail closed).
        let timestamp: number | undefined;
        const tsRaw = typeof msg.timestamp === "string" ? msg.timestamp : (typeof msg.timestamp === "number" && Number.isFinite(msg.timestamp) ? String(msg.timestamp) : "");
        const tsSec = Number(tsRaw);
        if (tsRaw.length > 0 && Number.isFinite(tsSec) && tsSec > 0) timestamp = Math.floor(tsSec * 1000);
        let text = "";
        let media: WhatsAppInboundMessage["media"];
        if (typeof msg.text === "object" && msg.text !== null && typeof (msg.text as Record<string, unknown>).body === "string") {
          text = String((msg.text as Record<string, unknown>).body);
        } else if (msgType && typeof msg[msgType] === "object" && msg[msgType] !== null) {
          // Media grammar (image/document/video/audio/sticker/...): the
          // caption (when present) is the textual surface; otherwise the
          // normalized text describes the media type (UNTRUSTED payload).
          const part = msg[msgType] as Record<string, unknown>;
          const caption = typeof part.caption === "string" ? part.caption : "";
          const mediaId = typeof part.id === "string" ? part.id : "";
          media = { type: msgType, id: mediaId, ...(caption ? { caption } : {}) };
          text = caption || ("media:" + msgType);
        }
        // The OFFICIAL Groups API discriminator (messages[].group_id): the
        // official webhook of a GROUP message carries group_id while `from`
        // identifies the PARTICIPANT who sent it. A non-empty group_id is
        // RECOGNIZED as the authoritative group discriminator — the message
        // is classified "group" (the adapter REFUSES it BEFORE any authority
        // mutation; no operational group support is required). The presence
        // of from + type + phone_number_id alone NEVER implies a private
        // conversation when group_id is present.
        const groupIdRaw = typeof msg.group_id === "string" ? msg.group_id : "";
        const groupId = groupIdRaw.length > 0 ? groupIdRaw : undefined;
        // CLASSIFICATION — the ACTUAL official grammar: messages[].from +
        // messages[].type + metadata.phone_number_id => the official VERIFIED
        // 1:1 PRIVATE path (the Cloud API messages surface carries the 1:1
        // business chat ONLY). The OFFICIAL group_id discriminator WINS when
        // present (group); an EXPLICIT conversation type WINS when present
        // (group/public are REFUSED downstream). Absent official fields =>
        // "unknown" (REFUSED — never defaulted to private).
        let convType = groupId !== undefined ? "group" : explicitType;
        if (!convType) convType = (from && msgType && phoneNumberId) ? "personal" : "unknown";
        // In a verified PRIVATE conversation the conversation id IS the
        // sender wa_id (the official 1:1 business-chat shape: the reply
        // destination is the user's wa_id). Groups are REFUSED by the
        // adapter BEFORE this shape matters (E-CE06).
        out.push({
          wamid,
          text,
          conversation: { id: from, type: convType },
          externalSenderRef: from,
          ...(timestamp !== undefined ? { timestamp } : {}),
          ...(phoneNumberId ? { businessPhoneNumberId: phoneNumberId } : {}),
          ...(groupId !== undefined ? { groupId } : {}),
          ...(media ? { media } : {}),
        });
      }
    }
  }
  return out;
}

// ============================================================================
// Controlled transport double (TEST-ONLY — NOT real-platform validation)
// ============================================================================

export interface ControlledWhatsAppTransportOptions {
  transportId?: string;
  now?: () => number;
}

/**
 * CONTROLLED TRANSPORT DOUBLE — test-only scaffolding.
 *
 * DISCLOSURE: this double is NOT real-platform validation. It stands in for
 * the Cloud API transport boundary in tests (the same discipline as the
 * controlled Telegram/INT-C doubles: the fake replaces the transport, NEVER
 * the unit under test). It records what the adapter asked of the transport
 * (sends) so the tests can verify adapter discipline, and it supports fault
 * injection so the adapter's fail-closed behaviour is observable. It NEVER
 * simulates a real-platform activation and proves NOTHING about real
 * WhatsApp Cloud API behaviour.
 */
export class ControlledWhatsAppTransport implements WhatsAppTransport {
  readonly platform = "whatsapp";
  readonly transportId: string;
  #sends: Array<{ destination: string; text: string; at: number; accepted: boolean; media?: boolean; template?: WhatsAppTemplateMessage }> = [];
  #failSend: string | null = null;
  #rejectSend: string | null = null;
  #failProfile: string | null = null;
  /** The controlled phone-number identity returned by the profile probe
   *  (fabricated — NOT a real credential; the double is NOT real-platform
   *  validation). */
  readonly controlledProfile = { phoneNumberId: "controlled-phone-number-id", displayName: "Controlled WhatsApp Number", verifiedName: "controlled" };
  #now: () => number;

  constructor(opts: ControlledWhatsAppTransportOptions = {}) {
    this.transportId = opts.transportId ?? "controlled-whatsapp-transport-1";
    this.#now = opts.now ?? (() => Date.now());
  }

  // ---- fault injection (test seams) ----
  /** The NEXT sendMessage call throws with this reason (transport outage). */
  failNextSend(reason: string): void { this.#failSend = reason; }
  /** The NEXT sendMessage returns accepted:false with this error. */
  rejectNextSend(error: string): void { this.#rejectSend = error; }
  /** The NEXT getPhoneNumberProfile call throws with this reason (the
   *  credential verification must REFUSE — fail closed). */
  failNextProfile(reason: string): void { this.#failProfile = reason; }

  // ---- scripting (test seams) ----
  /** Every sendMessage/sendMedia the adapter performed (evidence of NO
   *  blind resend). */
  sends(): ReadonlyArray<{ destination: string; text: string; at: number; accepted: boolean; media?: boolean; template?: WhatsAppTemplateMessage }> {
    return [...this.#sends];
  }
  /** Drop everything (per-test reset). */
  reset(): void {
    this.#sends = [];
    this.#failSend = null;
    this.#rejectSend = null;
    this.#failProfile = null;
  }

  /** The identity probe (the controlled profile; failNextProfile injects an
   *  explicit failure — the operational activation gate must REFUSE). */
  async getPhoneNumberProfile(): Promise<{ phoneNumberId: string; displayName: string; verifiedName?: string }> {
    if (this.#failProfile !== null) {
      const reason = this.#failProfile;
      this.#failProfile = null;
      throw new Error("controlled transport getPhoneNumberProfile failure: " + reason);
    }
    return { ...this.controlledProfile };
  }

  async sendMessage(input: { destination: string; text: string; template?: WhatsAppTemplateMessage }): Promise<WhatsAppSendAcceptance> {
    if (this.#failSend !== null) {
      const reason = this.#failSend;
      this.#failSend = null;
      throw new Error("controlled transport sendMessage failure: " + reason);
    }
    if (this.#rejectSend !== null) {
      const error = this.#rejectSend;
      this.#rejectSend = null;
      const at = this.#now();
      this.#sends.push({ destination: input.destination, text: input.text, at, accepted: false, ...(input.template ? { template: input.template } : {}) });
      return { accepted: false, transportRef: "", acceptedAt: at, error };
    }
    const at = this.#now();
    this.#sends.push({ destination: input.destination, text: input.text, at, accepted: true, ...(input.template ? { template: input.template } : {}) });
    // The acceptance reference is TRANSPORT evidence only — a platform-API
    // acceptance is NOT the user reading the message (E-CF04).
    return { accepted: true, transportRef: "ctl-accept-" + this.#sends.length, acceptedAt: at };
  }

  async sendMedia(input: { destination: string; mediaRef: string; caption?: string }): Promise<WhatsAppSendAcceptance> {
    if (this.#failSend !== null) {
      const reason = this.#failSend;
      this.#failSend = null;
      throw new Error("controlled transport sendMedia failure: " + reason);
    }
    const at = this.#now();
    this.#sends.push({ destination: input.destination, text: String(input.caption ?? ""), at, accepted: true, media: true });
    return { accepted: true, transportRef: "ctl-media-" + this.#sends.length, acceptedAt: at };
  }
}
