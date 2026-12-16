// SPEC-E001 Tranche E — S-C targeted tests: the REAL TELEGRAM HTTP
// TRANSPORT (finding E-W01 rework) — getUpdates long/short polling,
// sendMessage acceptance, getMe probe, error handling + credential
// redaction. Node --test; repo conventions (node:test + assert/strict).
// NO conditional skips.
//
// TRANSPORT DOUBLE DISCLOSURE (loud — authorized + disclosed): the HTTP
// boundary (fetch) is DOUBLED in every test below via the opt-in
// `fetchImpl` seam. The double is NOT real-platform validation: no real
// credentials exist in this environment (every token here is a fabricated
// string), no real Telegram Bot API semantics are proven, and nothing here
// simulates a real-platform activation (production_cutover: BLOCKED).

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TelegramHttpTransport,
  TelegramHttpTransportError,
  TELEGRAM_API_BASE,
} from "../src/plugins/telegram/telegram-http-transport.ts";
import type { TelegramHttpFetchFn } from "../src/plugins/telegram/telegram-http-transport.ts";
import type { TelegramInboundMessage } from "../src/plugins/telegram/telegram-transport.ts";

// The test credential (a fabricated string — NEVER a real credential).
const TOKEN = "TEST-TOKEN-123";

// ============================================================================
// The fetch double (the transport double boundary — opt-in fetchImpl)
// ============================================================================

interface RecordedCall {
  url: string;
  method: string | undefined;
  headers: Record<string, string> | undefined;
  body: string | undefined;
  signal: AbortSignal | undefined;
}

interface FetchStep {
  status?: number;
  body?: unknown;
  /** Throw a network failure (the message may deliberately leak the token —
   *  the transport MUST redact it). */
  networkError?: string;
  /** Hang until the signal aborts (timeout path). */
  hang?: boolean;
}

function scriptedFetch(steps: FetchStep[]): { fn: TelegramHttpFetchFn; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const queue = [...steps];
  const fn: TelegramHttpFetchFn = async (url, init) => {
    calls.push({ url, method: init?.method, headers: init?.headers, body: init?.body, signal: init?.signal });
    const step = queue.shift();
    if (step === undefined) {
      throw new Error("scripted fetch double: unexpected extra fetch call");
    }
    if (step.networkError !== undefined) {
      throw new Error(step.networkError);
    }
    if (step.hang === true) {
      return await new Promise((_resolve, reject) => {
        const onAbort = () => reject(new Error("This operation was aborted"));
        const signal = init?.signal;
        if (signal === undefined) {
          throw new Error("scripted fetch double: hang step requires an abort signal");
        }
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      });
    }
    const status = step.status ?? 200;
    const text = JSON.stringify(step.body ?? {});
    return {
      ok: status >= 200 && status < 300,
      status,
      async text() {
        return text;
      },
    };
  };
  return { fn, calls };
}

/** A raw official-API update shape (as the Bot API would return it). */
function rawUpdate(updateId: number, message?: Record<string, unknown>): Record<string, unknown> {
  return message === undefined ? { update_id: updateId } : { update_id: updateId, message };
}

function rawMessage(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    message_id: 501,
    text: "hello from the owner",
    chat: { id: -100500, type: "private" },
    from: { id: 77 },
    ...over,
  };
}

function transport(fetchImpl: TelegramHttpFetchFn, over: Record<string, unknown> = {}): TelegramHttpTransport {
  return new TelegramHttpTransport({ botToken: TOKEN, fetchImpl, ...over });
}

// ============================================================================
// Construction discipline
// ============================================================================

test("construction refuses without a credential (no implicit activation)", () => {
  assert.throws(() => new TelegramHttpTransport({ botToken: "" } as never), TelegramHttpTransportError);
  assert.throws(() => new TelegramHttpTransport({ botToken: "   " } as never), TelegramHttpTransportError);
  assert.throws(() => new TelegramHttpTransport({} as never), TelegramHttpTransportError);
});

test("platform identity is telegram (the frozen interface surface)", () => {
  const { fn } = scriptedFetch([]);
  assert.equal(transport(fn).platform, "telegram");
});

// ============================================================================
// getUpdates — offset, timeout, long-polling, empty list
// ============================================================================

test("getUpdates maps the official result onto the frozen inbound shape", async () => {
  const { fn, calls } = scriptedFetch([
    {
      status: 200,
      body: {
        ok: true,
        result: [
          rawUpdate(101, rawMessage()),
          // An unmappable update (no message) — dropped at the boundary.
          rawUpdate(102),
        ],
      },
    },
  ]);
  const updates: TelegramInboundMessage[] = await transport(fn).getUpdates({ offset: 100, limit: 50 });
  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0], {
    updateId: 101,
    messageId: 501,
    text: "hello from the owner",
    chat: { id: "-100500", type: "private" },
    externalSenderRef: "77",
  });
  // The request URL: the official endpoint with the token in the path.
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.startsWith(TELEGRAM_API_BASE + "/bot"));
  assert.ok(new URL(calls[0].url).pathname.endsWith("/getUpdates"));
  // The official query parameters: offset + timeout (seconds) + limit.
  const url = new URL(calls[0].url);
  assert.equal(url.searchParams.get("offset"), "100");
  assert.equal(url.searchParams.get("timeout"), "0");
  assert.equal(url.searchParams.get("limit"), "50");
  assert.equal(calls[0].method, "GET");
  // The abort signal is always wired (client-side timeout discipline).
  assert.ok(calls[0].signal instanceof AbortSignal);
});

test("getUpdates: empty update list returns an empty array", async () => {
  const { fn } = scriptedFetch([{ status: 200, body: { ok: true, result: [] } }]);
  const updates = await transport(fn).getUpdates({ offset: 0 });
  assert.deepEqual(updates, []);
});

test("getUpdates: timeoutMs maps to the official SECONDS parameter (long polling)", async () => {
  const { fn, calls } = scriptedFetch([
    { status: 200, body: { ok: true, result: [] } },
    { status: 200, body: { ok: true, result: [] } },
    { status: 200, body: { ok: true, result: [] } },
  ]);
  const t = transport(fn, { pollGraceMs: 10 });
  await t.getUpdates({ offset: 5, timeoutMs: 30_000 });
  await t.getUpdates({ offset: 5, timeoutMs: 45_000 });
  await t.getUpdates({ offset: 5, timeoutMs: 60_000 });
  const url1 = new URL(calls[0].url);
  const url2 = new URL(calls[1].url);
  const url3 = new URL(calls[2].url);
  // 30000 ms => 30 s; 45000 ms => 45 s; the official maximum clamps at 50.
  assert.equal(url1.searchParams.get("timeout"), "30");
  assert.equal(url2.searchParams.get("timeout"), "45");
  assert.equal(url3.searchParams.get("timeout"), "50");
  assert.equal(url1.searchParams.get("offset"), "5");
});

test("getUpdates: the exclusive offset is enforced defensively (updateId > offset)", async () => {
  const { fn } = scriptedFetch([
    {
      status: 200,
      body: {
        ok: true,
        result: [
          rawUpdate(99, rawMessage({ message_id: 1 })), // <= offset: excluded
          rawUpdate(100, rawMessage({ message_id: 2 })), // == offset: excluded
          rawUpdate(101, rawMessage({ message_id: 3 })), // > offset: kept
        ],
      },
    },
  ]);
  const updates = await transport(fn).getUpdates({ offset: 100 });
  assert.equal(updates.length, 1);
  assert.equal(updates[0].updateId, 101);
});

test("getUpdates: a message without text normalizes to an empty text", async () => {
  const { fn } = scriptedFetch([
    { status: 200, body: { ok: true, result: [rawUpdate(1, rawMessage({ text: undefined, message_id: 9 }))] } },
  ]);
  const updates = await transport(fn).getUpdates({ offset: 0 });
  assert.equal(updates.length, 1);
  assert.equal(updates[0].text, "");
});

// ============================================================================
// getUpdates — error handling + redaction
// ============================================================================

test("getUpdates: non-2xx throws an explicit redacted error (never silent)", async () => {
  const { fn } = scriptedFetch([
    { status: 401, body: { ok: false, error_code: 401, description: "Unauthorized" } },
  ]);
  await assert.rejects(
    () => transport(fn).getUpdates({ offset: 0 }),
    (err: unknown) => {
      assert.ok(err instanceof TelegramHttpTransportError);
      const msg = String((err as Error).message);
      assert.ok(msg.includes("401"));
      assert.ok(msg.includes("Unauthorized"));
      // The credential is NEVER part of the error.
      assert.ok(!msg.includes(TOKEN));
      return true;
    },
  );
});

test("getUpdates: ok:false on a 2xx body throws (explicit, never implicit)", async () => {
  const { fn } = scriptedFetch([
    { status: 200, body: { ok: false, error_code: 400, description: "Bad Request: wrong offset" } },
  ]);
  await assert.rejects(
    () => transport(fn).getUpdates({ offset: 0 }),
    (err: unknown) => {
      const msg = String((err as Error).message);
      assert.ok(msg.includes("Bad Request: wrong offset"));
      assert.ok(!msg.includes(TOKEN));
      return true;
    },
  );
});

test("getUpdates: a network failure is redacted (even when the cause leaks the token)", async () => {
  // A deliberately LEAKY cause: the low-level error embeds the URL (and
  // therefore the token). The transport MUST redact it.
  const { fn } = scriptedFetch([
    { networkError: "fetch failed: " + TELEGRAM_API_BASE + "/bot" + TOKEN + "/getUpdates" },
  ]);
  await assert.rejects(
    () => transport(fn).getUpdates({ offset: 0 }),
    (err: unknown) => {
      assert.ok(err instanceof TelegramHttpTransportError);
      const msg = String((err as Error).message);
      assert.ok(msg.includes("network failure"));
      assert.ok(msg.includes("[redacted:telegram-credential]"));
      assert.ok(!msg.includes(TOKEN));
      return true;
    },
  );
});

test("getUpdates: the long-poll timeout aborts the client side (explicit timeout)", async () => {
  const { fn } = scriptedFetch([{ hang: true }]);
  // timeoutMs 0 => 0 s window + a tiny grace => the abort fires quickly.
  await assert.rejects(
    () => transport(fn, { pollGraceMs: 30 }).getUpdates({ offset: 0, timeoutMs: 0 }),
    (err: unknown) => {
      assert.ok(err instanceof TelegramHttpTransportError);
      const msg = String((err as Error).message);
      assert.ok(msg.includes("timed out"));
      assert.ok(!msg.includes(TOKEN));
      return true;
    },
  );
});

// ============================================================================
// sendMessage — success, non-2xx, network error, timeout
// ============================================================================

test("sendMessage: success returns the platform acceptance (transport evidence only)", async () => {
  const { fn, calls } = scriptedFetch([
    { status: 200, body: { ok: true, result: { message_id: 4242, chat: { id: -100500, type: "private" } } } },
  ]);
  const nowValue = 1_700_000_000_000;
  const t = new TelegramHttpTransport({ botToken: TOKEN, fetchImpl: fn, now: () => nowValue });
  const acceptance = await t.sendMessage({ destination: "-100500", text: "the reply" });
  assert.equal(acceptance.accepted, true);
  assert.equal(acceptance.transportRef, "tg-message-4242");
  assert.equal(acceptance.acceptedAt, nowValue);
  assert.equal(acceptance.error, undefined);
  // The request: the official endpoint, POST + JSON body.
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.startsWith(TELEGRAM_API_BASE + "/bot"));
  assert.ok(calls[0].url.endsWith("/sendMessage"));
  assert.equal(calls[0].method, "POST");
  assert.deepEqual(JSON.parse(String(calls[0].body)), { chat_id: "-100500", text: "the reply" });
});

test("sendMessage: an empty destination refuses (explicit, no silent send)", async () => {
  const { fn } = scriptedFetch([]);
  await assert.rejects(
    () => transport(fn).sendMessage({ destination: "", text: "x" }),
    TelegramHttpTransportError,
  );
});

test("sendMessage: non-2xx throws an explicit redacted error", async () => {
  const { fn } = scriptedFetch([
    { status: 400, body: { ok: false, error_code: 400, description: "Bad Request: chat not found" } },
  ]);
  await assert.rejects(
    () => transport(fn).sendMessage({ destination: "-100500", text: "x" }),
    (err: unknown) => {
      assert.ok(err instanceof TelegramHttpTransportError);
      const msg = String((err as Error).message);
      assert.ok(msg.includes("400"));
      assert.ok(msg.includes("chat not found"));
      assert.ok(!msg.includes(TOKEN));
      return true;
    },
  );
});

test("sendMessage: ok:false on a 2xx body is an explicit refusal (never silent)", async () => {
  const { fn } = scriptedFetch([
    { status: 200, body: { ok: false, error_code: 403, description: "Forbidden: bot was blocked by the user" } },
  ]);
  const acceptance = await transport(fn).sendMessage({ destination: "-100500", text: "x" });
  assert.equal(acceptance.accepted, false);
  assert.equal(acceptance.transportRef, "");
  assert.ok(String(acceptance.error ?? "").includes("bot was blocked"));
  assert.ok(!String(acceptance.error ?? "").includes(TOKEN));
});

test("sendMessage: a network failure is redacted (even when the cause leaks the token)", async () => {
  const { fn } = scriptedFetch([
    { networkError: "fetch failed: " + TELEGRAM_API_BASE + "/bot" + TOKEN + "/sendMessage" },
  ]);
  await assert.rejects(
    () => transport(fn).sendMessage({ destination: "-100500", text: "x" }),
    (err: unknown) => {
      assert.ok(err instanceof TelegramHttpTransportError);
      const msg = String((err as Error).message);
      assert.ok(msg.includes("network failure"));
      assert.ok(msg.includes("[redacted:telegram-credential]"));
      assert.ok(!msg.includes(TOKEN));
      return true;
    },
  );
});

test("sendMessage: the HTTP timeout aborts the request (explicit timeout)", async () => {
  const { fn } = scriptedFetch([{ hang: true }]);
  await assert.rejects(
    () => transport(fn, { sendTimeoutMs: 40 }).sendMessage({ destination: "-100500", text: "x" }),
    (err: unknown) => {
      assert.ok(err instanceof TelegramHttpTransportError);
      const msg = String((err as Error).message);
      assert.ok(msg.includes("timed out"));
      assert.ok(!msg.includes(TOKEN));
      return true;
    },
  );
});

// ============================================================================
// getMe — the credential probe
// ============================================================================

test("getMe: returns the bot identity; non-2xx throws redacted", async () => {
  const ok = scriptedFetch([{ status: 200, body: { ok: true, result: { id: 9, username: "testbot", is_bot: true } } }]);
  const me = await transport(ok.fn).getMe();
  assert.deepEqual(me, { id: "9", username: "testbot" });

  const bad = scriptedFetch([{ status: 401, body: { ok: false, error_code: 401, description: "Unauthorized" } }]);
  await assert.rejects(
    () => transport(bad.fn).getMe(),
    (err: unknown) => {
      const msg = String((err as Error).message);
      assert.ok(msg.includes("Unauthorized"));
      assert.ok(!msg.includes(TOKEN));
      return true;
    },
  );
});

// ============================================================================
// Credential redaction (global sweep)
// ============================================================================

test("no error surface ever contains the credential (malformed bodies included)", async () => {
  // A non-JSON body on a 2xx response: the parse failure is redacted too.
  const garbageFetch: TelegramHttpFetchFn = async () => ({
    ok: true,
    status: 200,
    async text() {
      return "<html>leak " + TOKEN + "</html>";
    },
  });
  await assert.rejects(
    () => transport(garbageFetch).getUpdates({ offset: 0 }),
    (err: unknown) => {
      const msg = String((err as Error).message);
      assert.ok(msg.includes("non-JSON response"));
      assert.ok(!msg.includes(TOKEN));
      return true;
    },
  );
});
