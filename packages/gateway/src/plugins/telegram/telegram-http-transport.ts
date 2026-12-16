// SPEC-E001 / CONTRACT-FREEZE-E001 — Tranche E (Multichannel Integration) — S-C.
// REAL TELEGRAM BOT API TRANSPORT (finding E-W01 rework): the official-API
// transport implemented over the Node 24 GLOBAL fetch — the ONLY HTTP
// mechanism; NO new dependency (new_dependencies: FORBIDDEN).
//
// This class implements the FROZEN TelegramTransport interface
// (telegram-transport.ts) UNCHANGED (frozen_contract_shapes: PRESERVE —
// telegram-transport.ts is NOT modified). It is the production-shaped
// counterpart of ControlledTelegramTransport: same interface, real HTTP.
//
// TRANSPORT DOUBLE DISCLOSURE (loud — authorized transport double): in the
// test suite the fetch boundary is replaced by an INJECTED fetch double
// (opt-in `fetchImpl` constructor parameter). The double is NOT
// real-platform validation: no real credentials exist in this environment,
// no real Telegram Bot API semantics are proven here, and NOTHING here
// activates against a real platform (production_cutover: BLOCKED;
// development_only_opt_in is enforced at the adapter/plugin level, NOT in
// this transport). Real-platform re-validation with real credentials is
// REQUIRED before any production cutover.
//
// Credential discipline: the bot token is a PRIVATE field and is REDACTED
// from every error/message that leaves this class (the same
// split/join redact() pattern as telegram-adapter.ts). The token appears
// in the request URL path (https://api.telegram.org/bot<token>/<method>) —
// it is NEVER included in any error string, log line, or thrown message.
//
// Official-API discipline encoded here:
//   - getUpdates(offset) long/short polling with the EXCLUSIVE offset
//     (updateId > offset — the same server-side discipline; a defensive
//     client-side filter mirrors it). timeoutMs is the long-poll window in
//     MILLISECONDS; the official `timeout` parameter is in SECONDS and is
//     clamped to the official maximum (50 s).
//   - sendMessage returns a transport ACCEPTANCE reference — a platform-API
//     acceptance is NOT the user reading the message (E-CF04).
//   - Explicit errors ONLY: non-2xx responses, network failures, and
//     timeouts all throw redacted errors (never implicit, never silent).
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.

import type {
  TelegramTransport,
  TelegramInboundMessage,
  TelegramSendAcceptance,
} from "./telegram-transport.ts";

// ============================================================================
// Constants + error type
// ============================================================================

/** The official Bot API base (the ONLY endpoint this transport talks to). */
export const TELEGRAM_API_BASE = "https://api.telegram.org";

/** The official getUpdates long-poll maximum (seconds). */
const TELEGRAM_MAX_POLL_TIMEOUT_SECONDS = 50;

/** The official getUpdates limit maximum (updates per poll). */
const TELEGRAM_MAX_GET_UPDATES_LIMIT = 100;

/** Default HTTP timeout for sendMessage (ms). */
const DEFAULT_SEND_TIMEOUT_MS = 30_000;

/** Default grace beyond the long-poll window before the client-side abort
 *  (ms): the client must outlive the server-side wait so a legitimate long
 *  poll is not cut off mid-window. */
const DEFAULT_POLL_GRACE_MS = 5_000;

/** Every failure this transport raises (explicit, redacted — never silent). */
export class TelegramHttpTransportError extends Error {}

// ============================================================================
// Options + the fetch seam (the transport double boundary)
// ============================================================================

/** The minimal response shape this transport consumes (the global Response
 *  satisfies it structurally; the test double implements it directly). */
export interface TelegramHttpFetchResponse {
  ok: boolean;
  status: number;
  text(): Promise<string>;
}

/** The fetch seam. The DEFAULT is the Node 24 global fetch (the ONLY HTTP
 *  mechanism — no new dependency); tests inject a double via `fetchImpl`
 *  (authorized transport double — NOT real-platform validation). */
export type TelegramHttpFetchFn = (
  url: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<TelegramHttpFetchResponse>;

export interface TelegramHttpTransportOptions {
  /** The bot credential. PROTECTED: private field, REDACTED from every
   *  error/message leaving this class. Absent/whitespace => construction
   *  refuses. Never a real credential in tests (fabricated only). */
  botToken: string;
  /** Opt-in TEST seam: replaces the global fetch with a double. ABSENT =>
   *  the Node 24 global fetch (the only HTTP mechanism). */
  fetchImpl?: TelegramHttpFetchFn;
  /** HTTP timeout for sendMessage in ms (default 30000). */
  sendTimeoutMs?: number;
  /** Client-side grace beyond the long-poll window in ms (default 5000).
   *  The abort deadline for getUpdates is
   *  timeoutSeconds*1000 + pollGraceMs. */
  pollGraceMs?: number;
  /** Test seam: clock (acceptedAt timestamps). */
  now?: () => number;
}

// ============================================================================
// The real HTTP transport
// ============================================================================

/**
 * REAL Telegram Bot API transport over the Node 24 global fetch.
 *
 * DISCLOSURE: in tests the fetch boundary is DOUBLED via the opt-in
 * `fetchImpl` seam — that is a transport double (authorized + disclosed),
 * NOT real-platform validation. No real credentials exist in this
 * environment; production_cutover is BLOCKED until re-validation with real
 * credentials.
 */
export class TelegramHttpTransport implements TelegramTransport {
  readonly platform = "telegram";
  #botToken: string;
  #fetch: TelegramHttpFetchFn;
  #sendTimeoutMs: number;
  #pollGraceMs: number;
  #now: () => number;

  constructor(opts: TelegramHttpTransportOptions) {
    if (!isObj(opts)) {
      throw new TelegramHttpTransportError("TelegramHttpTransport requires an options object");
    }
    if (typeof opts.botToken !== "string" || opts.botToken.trim().length === 0) {
      throw new TelegramHttpTransportError(
        "TelegramHttpTransport: the bot credential is required (absent or whitespace-only credentials refuse; no real-platform activation is simulated)",
      );
    }
    this.#botToken = opts.botToken;
    if (typeof opts.fetchImpl === "function") {
      // Opt-in transport double (tests ONLY — disclosed, NOT real-platform
      // validation).
      this.#fetch = opts.fetchImpl;
    } else if (typeof globalThis.fetch === "function") {
      // The DEFAULT and ONLY HTTP mechanism: the Node 24 global fetch.
      this.#fetch = (url, init) => globalThis.fetch(url, init);
    } else {
      throw new TelegramHttpTransportError(
        "TelegramHttpTransport: the global fetch is required (Node 24) and is unavailable; no other HTTP mechanism exists (new_dependencies: FORBIDDEN)",
      );
    }
    this.#sendTimeoutMs =
      Number.isInteger(opts.sendTimeoutMs) && opts.sendTimeoutMs! > 0 ? opts.sendTimeoutMs! : DEFAULT_SEND_TIMEOUT_MS;
    this.#pollGraceMs = Number.isFinite(opts.pollGraceMs) && opts.pollGraceMs! >= 0 ? opts.pollGraceMs! : DEFAULT_POLL_GRACE_MS;
    this.#now = opts.now ?? (() => Date.now());
  }

  // ---- TelegramTransport: official-API long/short polling ----
  async getUpdates(input: { offset: number; timeoutMs?: number; limit?: number }): Promise<TelegramInboundMessage[]> {
    const offset = Number.isFinite(input?.offset) && input.offset! > 0 ? Math.floor(input.offset!) : 0;
    // timeoutMs is the long-poll window in ms; the official `timeout`
    // parameter is in SECONDS, clamped to the official maximum.
    const requestedMs = Number.isFinite(input?.timeoutMs) && input.timeoutMs! > 0 ? input.timeoutMs! : 0;
    const timeoutSeconds = Math.min(TELEGRAM_MAX_POLL_TIMEOUT_SECONDS, Math.ceil(requestedMs / 1000));
    const limit =
      Number.isInteger(input?.limit) && input.limit! > 0
        ? Math.min(TELEGRAM_MAX_GET_UPDATES_LIMIT, input.limit!)
        : undefined;

    const query = new URLSearchParams();
    query.set("offset", String(offset));
    query.set("timeout", String(timeoutSeconds));
    if (limit !== undefined) query.set("limit", String(limit));

    const parsed = await this.#call("getUpdates", {
      query,
      timeoutMs: timeoutSeconds * 1000 + this.#pollGraceMs,
    });
    if (parsed.ok !== true) {
      throw new TelegramHttpTransportError(this.#redact(this.#describeFailure("getUpdates", parsed.body)));
    }
    return this.#mapUpdates(parsed.result, offset);
  }

  // ---- TelegramTransport: outbound send (platform acceptance only) ----
  async sendMessage(input: { destination: string; text: string }): Promise<TelegramSendAcceptance> {
    const destination = typeof input?.destination === "string" ? input.destination : "";
    if (destination.length === 0) {
      throw new TelegramHttpTransportError("sendMessage: destination is required (a model-chosen or empty destination authorizes NOTHING — E-CE10)");
    }
    const text = typeof input?.text === "string" ? input.text : "";
    const at = this.#now();
    const parsed = await this.#call("sendMessage", {
      body: JSON.stringify({ chat_id: destination, text }),
      timeoutMs: this.#sendTimeoutMs,
    });
    // A 2xx response with ok:false is defensive-only (the official API
    // signals errors via non-2xx): an EXPLICIT refusal, never silent.
    if (parsed.ok !== true) {
      return {
        accepted: false,
        transportRef: "",
        acceptedAt: at,
        error: this.#redact(this.#describeFailure("sendMessage", parsed.body)),
      };
    }
    // The acceptance reference is TRANSPORT evidence only — a platform-API
    // acceptance is NOT the user reading the message (E-CF04).
    const messageId = isObj(parsed.result) && Number.isFinite(parsed.result.message_id) ? String(parsed.result.message_id) : "";
    return { accepted: true, transportRef: messageId.length > 0 ? "tg-message-" + messageId : "tg-message-unknown", acceptedAt: at };
  }

  // ---- credential verification probe (NOT polling; explicit errors) ----
  /** getMe: the official identity probe — a cheap explicit credential/
   *  endpoint check. Throws redacted errors on any failure. */
  async getMe(): Promise<{ id: string; username: string }> {
    const parsed = await this.#call("getMe", { timeoutMs: this.#sendTimeoutMs });
    if (parsed.ok !== true) {
      throw new TelegramHttpTransportError(this.#redact(this.#describeFailure("getMe", parsed.body)));
    }
    const result = isObj(parsed.result) ? parsed.result : {};
    return {
      id: Number.isFinite(result.id) ? String(result.id) : "",
      username: typeof result.username === "string" ? result.username : "",
    };
  }

  // ---- internals ----

  /** ONE HTTP call to https://api.telegram.org/bot<token>/<method>. The
   *  token lives ONLY in the URL (private field); NO error string ever
   *  contains the URL or the token (everything leaving this class passes
   *  through #redact). */
  async #call(method: string, opts: { query?: URLSearchParams; body?: string; timeoutMs: number }): Promise<{ ok: boolean; result: unknown; body: Record<string, any> }> {
    let url = TELEGRAM_API_BASE + "/bot" + this.#botToken + "/" + method;
    if (opts.query !== undefined) url += "?" + opts.query.toString();
    const init =
      opts.body !== undefined
        ? { method: "POST", headers: { "content-type": "application/json" }, body: opts.body }
        : { method: "GET" };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
    let res: TelegramHttpFetchResponse;
    try {
      res = await this.#fetch(url, { ...init, signal: controller.signal });
    } catch (err) {
      if (controller.signal.aborted) {
        throw new TelegramHttpTransportError(
          this.#redact(`telegram http transport: ${method} timed out after ${opts.timeoutMs}ms (client-side abort — explicit failure, never implicit)`),
        );
      }
      throw new TelegramHttpTransportError(
        this.#redact(`telegram http transport: ${method} network failure: ${String((err as Error)?.message ?? err)}`),
      );
    } finally {
      clearTimeout(timer);
    }

    let raw: string;
    try {
      raw = await res.text();
    } catch {
      raw = "";
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new TelegramHttpTransportError(
        this.#redact(`telegram http transport: ${method} returned a non-JSON response (HTTP ${res.status})`),
      );
    }
    // NON-2xx: an explicit redacted failure (never silent). The official
    // error shape ({ok:false, error_code, description}) is surfaced.
    if (!res.ok) {
      const detail = isObj(parsed) ? this.#describeFailure(method, parsed) : `HTTP ${res.status}`;
      throw new TelegramHttpTransportError(this.#redact(detail));
    }
    if (!isObj(parsed)) {
      throw new TelegramHttpTransportError(this.#redact(`telegram http transport: ${method} returned a malformed response body (HTTP ${res.status})`));
    }
    return { ok: parsed.ok === true, result: parsed.result, body: parsed };
  }

  /** Map the raw official getUpdates result onto the FROZEN inbound
   *  message shape. Updates that do not carry a mappable message (edits,
   *  channel posts, reactions, ...) are DROPPED at the transport boundary:
   *  the offset discipline is preserved (only acked updates advance the
   *  offset; redelivery is dedup-safe — EI-12). The EXCLUSIVE offset is
   *  enforced defensively (updateId > offset) on top of the server-side
   *  semantics. */
  #mapUpdates(result: unknown, offset: number): TelegramInboundMessage[] {
    if (!Array.isArray(result)) {
      throw new TelegramHttpTransportError(this.#redact("telegram http transport: getUpdates returned a malformed result (expected an array of updates)"));
    }
    const out: TelegramInboundMessage[] = [];
    for (const raw of result) {
      if (!isObj(raw) || !Number.isFinite(raw.update_id)) continue;
      const updateId = Number(raw.update_id);
      const m = raw.message;
      if (!isObj(m)) continue; // unmappable update kinds are dropped (see above)
      const chat = isObj(m.chat) ? m.chat : null;
      if (!chat || !Number.isFinite(chat.id)) continue;
      const from = isObj(m.from) ? m.from : null;
      out.push({
        updateId,
        messageId: Number.isFinite(m.message_id) ? Number(m.message_id) : 0,
        text: typeof m.text === "string" ? m.text : "",
        chat: {
          id: String(chat.id),
          // Raw platform chat type — UNTRUSTED as an authority source; the
          // adapter maps/refuses it (E-N05).
          type: typeof chat.type === "string" ? chat.type : "",
        },
        externalSenderRef: from && Number.isFinite(from.id) ? String(from.id) : "",
      });
    }
    return out.filter((u) => u.updateId > offset);
  }

  /** The explicit failure description for an {ok:false} body (the official
   *  error shape). Redacted before it leaves the class. */
  #describeFailure(method: string, parsed: unknown): string {
    if (!isObj(parsed)) return `telegram http transport: ${method} failed (malformed failure body)`;
    const code = Number.isFinite(parsed.error_code) ? ", error_code " + String(parsed.error_code) : "";
    const description = typeof parsed.description === "string" && parsed.description.length > 0 ? ": " + parsed.description : "";
    return `telegram http transport: ${method} failed (ok:false${code})${description}`;
  }

  /** REDACT the bot credential from ANY string leaving this class (the
   *  same split/join pattern as telegram-adapter.ts#redact). The token is
   *  NEVER part of an error message, log line, or thrown string. */
  #redact(text: string): string {
    if (typeof text !== "string" || this.#botToken.length === 0) return String(text ?? "");
    return text.split(this.#botToken).join("[redacted:telegram-credential]");
  }
}

// ============================================================================
// Small helpers
// ============================================================================

function isObj(x: unknown): x is Record<string, any> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}
