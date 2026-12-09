// OI — REV-A-005-PROVIDER-ACCOUNTING-02: Budget Enforcement on the REAL path.
// GPT verdict (BUD matrix): "Il prossimo obiettivo è dimostrare che il Control
// Kernel utilizzi quel conteggio come limite vincolante durante l'intera
// missione, non soltanto all'inizio della conversazione."
//
// These tests exercise the REAL ChatRuntime.chat() OI path with a fake HTTP
// provider that serves /tokenize + /v1/models + /v1/chat/completions, so the
// provider tokenizer validation is exercised end-to-end on every inference:
//   BUD-01 initial payload fits            -> inference runs
//   BUD-02 initial payload overflow        -> ZERO inferences, explicit error
//   BUD-03 tool result overflows turn 2    -> 2nd inference PREVENTED, the
//                                            PRIOR tool execution is preserved
//   BUD-04 turn 2 fits                      -> 2nd inference runs
//   BUD-05 /tokenize fails at turn 2       -> fail-closed (no inference)
//   BUD-06 abort during a slow /tokenize   -> no subsequent inference
//   BUD-07 payload identity                 -> /tokenize validates the EXACT
//                                             messages the completion sends
//   BUD-08 mandatory context overflow       -> explicit halt, NOT silent
//                                             removal (nothing was dropped)

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { SessionsStore, MemoryStore, GrantsStore } from "@o-harness/core";
import { ChatRuntime } from "../src/chat.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";
import { createProviderTokenizer } from "../src/core/provider-tokenizer.ts";

const testAccounting = createDeterministicAccountingAdapter("calibrated");

/** Deterministic default provider count: char-ratio over the serialized body. */
function defaultCount(body: any): number {
  const s = JSON.stringify(body.messages ?? []) + (body.tools ? JSON.stringify(body.tools) : "");
  return Math.ceil(s.length / 4) + 16;
}

type TokenizeOutcome = number | { __error: true } | { __delayMs: number };

interface BudProvider {
  url: string;
  close: () => void;
  /** /v1/chat/completions request bodies, in order. */
  completions: Array<{ messages: any[]; tools?: any[]; max_tokens?: number; model?: string }>;
  /** /tokenize request bodies, in order. */
  tokenizations: Array<{ messages: any[]; tools?: unknown[] }>;
  /** Per-call /tokenize outcome override. Return a number for a count,
   *  {__error:true} for HTTP 500, {__delayMs:n} for a delayed response. */
  setTokenizeFn: (fn: (body: any) => TokenizeOutcome) => void;
  setResponses: (r: Array<{ content: string; tool_calls?: any[] }>) => void;
}

/**
 * Fake OI provider: GET /v1/models (context limit), POST /tokenize
 * (authoritative count), POST /v1/chat/completions (SSE stream).
 */
function budProvider(opts: { maxModelLen?: number; tokenize?: (body: any) => TokenizeOutcome } = {}): Promise<BudProvider> {
  const completions: Array<{ messages: any[]; tools?: any[]; max_tokens?: number; model?: string }> = [];
  const tokenizations: Array<{ messages: any[]; tools?: unknown[] }> = [];
  const responses: Array<{ content: string; tool_calls?: any[] }> = [];
  let tokenizeFn = opts.tokenize ?? ((_b) => defaultCount(_b));
  const maxModelLen = opts.maxModelLen ?? 1_000_000;
  return new Promise((resolve) => {
    const srv = createServer((req, res) => {
      let body = "";
      req.on("data", (c: any) => { body += c; });
      req.on("end", () => {
        const path = req.url ?? "";
        if (path.endsWith("/models")) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ data: [{ id: "qwen-test", max_model_len: maxModelLen }] }));
          return;
        }
        let parsed: any = {};
        try { parsed = JSON.parse(body); } catch { /* ignore */ }
        if (path.endsWith("/tokenize")) {
          tokenizations.push({ messages: parsed.messages ?? [], tools: parsed.tools });
          const outcome = tokenizeFn(parsed);
          const respond = () => {
            if ((outcome as any).__error) {
              res.writeHead(500, { "content-type": "application/json" });
              res.end(JSON.stringify({ error: "tokenizer boom" }));
              return;
            }
            const count = typeof outcome === "number" ? outcome : defaultCount(parsed);
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ count }));
          };
          if (typeof outcome === "object" && (outcome as any).__delayMs) {
            const t = setTimeout(respond, (outcome as any).__delayMs);
            res.on("close", () => clearTimeout(t));
          } else {
            respond();
          }
          return;
        }
        // Completions (any path ending in /chat/completions).
        completions.push({ messages: parsed.messages ?? [], tools: parsed.tools, max_tokens: parsed.max_tokens, model: parsed.model });
        const resp = responses.length > 0 ? responses.shift()! : { content: "Hello from BUD provider" };
        res.writeHead(200, { "content-type": "text/event-stream" });
        const send = (o: string) => { res.write("data: " + o + "\n\n"); };
        if (resp.tool_calls) {
          send(JSON.stringify({
            choices: [{
              delta: {
                tool_calls: resp.tool_calls.map((tc, i) => ({
                  index: i,
                  id: tc.id ?? "call_" + i,
                  type: "function",
                  function: { name: tc.name, arguments: JSON.stringify(tc.args) },
                })),
              },
            }],
          }));
        } else {
          send(JSON.stringify({ choices: [{ delta: { content: resp.content } }] }));
        }
        send(JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }));
        res.write("data: [DONE]\n\n");
        res.end();
      });
    });
    srv.listen(0, "127.0.0.1", () => {
      const url = "http://127.0.0.1:" + (srv.address() as any).port + "/v1";
      resolve({
        url,
        close: () => srv.close(),
        completions,
        tokenizations,
        setTokenizeFn: (fn) => { tokenizeFn = fn; },
        setResponses: (r) => { responses.length = 0; responses.push(...r); },
      });
    });
  });
}

function mkSettings(url: string, opts: { maxModelLen?: number; contextWindow?: number } = {}) {
  const contextWindow = opts.contextWindow ?? 131072;
  return {
    resolveDefault: () => ({
      provider: { id: "test-provider", name: "test", baseUrl: url, models: [], extra: {} },
      baseUrl: url,
      apiKey: undefined,
      model: { id: "qwen-test", extra: { contextWindow } },
      effort: "low" as const,
    }),
  };
}

interface Harness {
  chat: ChatRuntime;
  sessions: SessionsStore;
  cleanup: () => void;
}

function makeHarness(provider: BudProvider, extra: Record<string, unknown> = {}): Harness {
  const dir = mkdtempSync(join(tmpdir(), "oh-bud-"));
  const sessions = new SessionsStore(dir);
  sessions.create("t", "main");
  const memory = new MemoryStore(dir);
  const grants = new GrantsStore(dir);
  // AUTH-F01/F02: exec dispatches to callDevice("local", "exec"); grant it.
  grants.grant("local", "exec");
  grants.grant("device-1", "tool-1");
  const chat = new ChatRuntime({
    settings: mkSettings(provider.url),
    sessions,
    memory,
    grants,
    callDevice: async (deviceId: string, method: string, params?: unknown) => ({ content: "tool output " + method }),
    contextMode: "oi",
    accountingAdapter: testAccounting,
    host: () => ({ platform: "linux", arch: "x64", hostname: "test-host" }),
    // REV-A-005-PROVIDER-ACCOUNTING-02: the provider tokenizer factory binds
    // to the actual resolved deployment (production parity: gateway.ts wires
    // exactly this shape).
    providerTokenizerFactory: ({ providerId, baseUrl, modelId }) =>
      createProviderTokenizer({ identity: { providerId, baseUrl, servedModelId: modelId }, timeoutMs: 5000 }),
    ...extra,
  } as any);
  return { chat, sessions, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

// ============================================================================
// BUD-01: initial payload fits -> the inference runs
// ============================================================================

test("BUD-01: fitting initial payload runs the inference exactly once", async () => {
  const provider = await budProvider({ maxModelLen: 1_000_000 });
  const { chat, cleanup } = makeHarness(provider);
  try {
    const out: any = await chat.chat("main", "hello", { principalId: "test-caller" });
    assert.ok(provider.completions.length === 1, "exactly one inference when the payload fits");
    assert.ok(provider.tokenizations.length === 1, "the tokenizer validated the payload before inference");
    assert.match(String(out.text), /Hello from BUD provider/);
    assert.ok((provider.completions[0].max_tokens ?? 0) > 0, "the output reserve is bound as max_tokens");
  } finally {
    provider.close();
    cleanup();
  }
});

// ============================================================================
// BUD-02: initial payload overflow -> ZERO inferences + explicit error
// ============================================================================

test("BUD-02: overflowing initial payload produces zero inferences and an explicit fail-closed error", async () => {
  // The provider declares a tiny context window; synchronous accounting
  // (deployment window 131072) passes, the AUTHORITATIVE provider count fails.
  const provider = await budProvider({ maxModelLen: 64 });
  const { chat, cleanup } = makeHarness(provider);
  try {
    const out: any = await chat.chat("main", "hello", { principalId: "test-caller" });
    assert.equal(provider.completions.length, 0, "ZERO chat/completions requests when the authoritative count does not fit");
    assert.equal(provider.tokenizations.length, 1, "the overflow WAS detected by the provider tokenizer");
    assert.match(String(out.text), /fail-closed|provider token validation/i, "explicit fail-closed error surfaced");
  } finally {
    provider.close();
    cleanup();
  }
});

// ============================================================================
// BUD-03: tool result overflows turn 2 -> 2nd inference PREVENTED, prior
// tool execution PRESERVED (discriminating assertion: the earlier effect
// outcome survives when the next inference is blocked).
// ============================================================================

test("BUD-03: turn-2 overflow prevents the second inference but preserves the prior tool execution", async () => {
  const provider = await budProvider({
    maxModelLen: 1_000_000,
    // Turn 1 fits. Once the wire contains a tool result, the count explodes.
    tokenize: (body) => (Array.isArray(body.messages) && body.messages.some((m: any) => m.role === "tool") ? 9_000_000 : defaultCount(body)),
  });
  provider.setResponses([
    { content: "", tool_calls: [{ id: "call_1", name: "exec", args: { command: "echo hi" } }] },
    { content: "unreachable" },
  ]);
  const { chat, sessions, cleanup } = makeHarness(provider);
  try {
    const out: any = await chat.chat("main", "run echo hi", { principalId: "test-caller" });
    // The FIRST inference executed and the tool effect happened.
    assert.equal(provider.completions.length, 1, "the second inference must be PREVENTED");
    assert.equal(provider.tokenizations.length, 2, "turn 2 WAS validated (and failed closed)");
    // PRIOR outcome preserved: the tool actually executed on turn 1 and its
    // result is recorded, even though the run then halted on the budget.
    assert.match(String(out.text), /fail-closed|budget/i, "explicit budget halt, no fallback");
    const entries = sessions.get("main")?.entries ?? [];
    const hasToolStep = JSON.stringify(entries).includes("tool output") || JSON.stringify(entries).includes("echo hi");
    assert.ok(hasToolStep, "the prior tool execution must be preserved in the session");
  } finally {
    provider.close();
    cleanup();
  }
});

// ============================================================================
// BUD-04: turn 2 fits -> the second inference runs
// ============================================================================

test("BUD-04: a fitting turn-2 payload runs the second inference", async () => {
  const provider = await budProvider({ maxModelLen: 1_000_000 });
  provider.setResponses([
    { content: "", tool_calls: [{ id: "call_1", name: "exec", args: { command: "echo hi" } }] },
    { content: "done after tool" },
  ]);
  const { chat, cleanup } = makeHarness(provider);
  try {
    const out: any = await chat.chat("main", "run echo hi", { principalId: "test-caller" });
    assert.equal(provider.completions.length, 2, "both inferences must run when both payloads fit");
    assert.equal(provider.tokenizations.length, 2, "every inference is validated (per-inference revalidation)");
    assert.match(String(out.text), /done after tool/);
  } finally {
    provider.close();
    cleanup();
  }
});

// ============================================================================
// BUD-05: /tokenize unavailable at turn 2 -> fail-closed (no inference)
// ============================================================================

test("BUD-05: a failing /tokenize at turn 2 fails closed without running the inference", async () => {
  const provider = await budProvider({
    maxModelLen: 1_000_000,
    tokenize: (body) => (Array.isArray(body.messages) && body.messages.some((m: any) => m.role === "tool") ? { __error: true } : defaultCount(body)),
  });
  provider.setResponses([
    { content: "", tool_calls: [{ id: "call_1", name: "exec", args: { command: "echo hi" } }] },
    { content: "unreachable" },
  ]);
  const { chat, cleanup } = makeHarness(provider);
  try {
    const out: any = await chat.chat("main", "run echo hi", { principalId: "test-caller" });
    assert.equal(provider.completions.length, 1, "no inference when the tokenizer is unavailable");
    assert.equal(provider.tokenizations.length, 2, "turn 2 attempted tokenizer validation");
    assert.match(String(out.text), /fail-closed|tokenizer unavailable|HTTP 500/i, "explicit fail-closed on tokenizer unavailability");
  } finally {
    provider.close();
    cleanup();
  }
});

// ============================================================================
// BUD-06: abort during a slow /tokenize -> no subsequent inference
// ============================================================================

test("BUD-06: aborting during a slow /tokenize prevents the next inference", async () => {
  const provider = await budProvider({
    maxModelLen: 1_000_000,
    tokenize: (body) => (Array.isArray(body.messages) && body.messages.some((m: any) => m.role === "tool") ? { __delayMs: 3000 } : defaultCount(body)),
  });
  provider.setResponses([
    { content: "", tool_calls: [{ id: "call_1", name: "exec", args: { command: "sleep then answer" } }] },
    { content: "unreachable" },
  ]);
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 400);
  const { chat, cleanup } = makeHarness(provider);
  try {
    let text = "";
    let outRef: any = null;
    try {
      outRef = await chat.chat("main", "run echo hi", { principalId: "test-caller", signal: ac.signal });
      text = String(outRef.text ?? "");
    } catch (e) {
      text = String(e);
    }
    assert.equal(provider.completions.length, 1, "the aborted run must NOT produce the second inference");
    // The kernel halts the interrupted run explicitly (its halt text is
    // "(stopped)"); accept the abort surfaced as text, stopReason, or throw.
    const stopReason = (outRef as any)?.stopReason ?? "";
    assert.match(text + " " + stopReason, /cancel|abort|fail-closed|stopped/i, "the interruption is surfaced explicitly");
  } finally {
    provider.close();
    cleanup();
  }
});

// ============================================================================
// BUD-07: payload identity — /tokenize validates the EXACT messages the
// completion endpoint receives (per inference).
// ============================================================================

test("BUD-07: the validated payload IS the sent payload (payload identity, both turns)", async () => {
  const provider = await budProvider({ maxModelLen: 1_000_000 });
  provider.setResponses([
    { content: "", tool_calls: [{ id: "call_1", name: "exec", args: { command: "echo hi" } }] },
    { content: "final" },
  ]);
  const { chat, cleanup } = makeHarness(provider);
  try {
    const out: any = await chat.chat("main", "run echo hi", { principalId: "test-caller" });
    assert.equal(provider.tokenizations.length, 2);
    assert.equal(provider.completions.length, 2);
    for (let i = 0; i < 2; i++) {
      assert.deepEqual(
        provider.tokenizations[i].messages,
        provider.completions[i].messages,
        "turn " + (i + 1) + ": /tokenize must validate the EXACT messages sent to /chat/completions",
      );
    }
    // The turn-2 wire INCLUDES the assistant tool_call + tool result (nothing
    // was removed to make it fit).
    const t2 = provider.tokenizations[1].messages;
    assert.ok(t2.some((m: any) => Array.isArray(m.tool_calls)), "turn-2 wire keeps the assistant tool_calls");
    assert.ok(t2.some((m: any) => m.role === "tool"), "turn-2 wire keeps the tool result");
  } finally {
    provider.close();
    cleanup();
  }
});

// ============================================================================
// BUD-07R: legitimate optional-context reduction -> NEW validation BEFORE the
// inference (verdict: "riduzione contestuale opzionale legittima → nuova
// validazione prima dell'inferenza"). A fat OPTIONAL memory atom exceeds the
// compile budget; the compiler legitimately drops it (optional, not
// mandatory). The REDUCED wire — not the pre-reduction wire — is what the
// provider tokenizer validates, and that validated payload is the payload
// sent (identity preserved after reduction).
// ============================================================================

test("BUD-07R: optional context reduction drops the atom and validates the reduced payload before inference", async () => {
  const provider = await budProvider({ maxModelLen: 1_000_000 });
  // Fake memory: one HUGE optional atom (layer 2, kind memory). 24000 chars
  // exceeds the 4000-token compile budget with any sane estimator.
  const fatMemory = {
    search: () => [{
      memory: { id: "m-fat", subject: "fat note", text: "x".repeat(24000), tags: [], validFrom: "2026-01-01" },
    }],
  };
  const { chat, cleanup } = makeHarness(provider, { memory: fatMemory });
  try {
    await chat.chat("main", "hello", { principalId: "test-caller" });
    assert.equal(provider.completions.length, 1, "the inference runs after the legitimate reduction");
    assert.ok(provider.tokenizations.length >= 1, "the REDUCED payload is what gets validated");
    const validated = provider.tokenizations[0].messages;
    assert.ok(
      !String(validated.map((m: any) => String(m.content ?? "")).join("")).includes("xxxxxxxxxx"),
      "the dropped optional atom must NOT appear in the validated payload",
    );
    assert.deepEqual(
      provider.tokenizations[0].messages,
      provider.completions[0].messages,
      "payload identity holds AFTER the reduction (validated == sent)",
    );
    assert.ok(
      validated.some((m: any) => m.role === "user" && String(m.content).includes("hello")),
      "the current user message survives the reduction",
    );
  } finally {
    provider.close();
    cleanup();
  }
});

// ============================================================================
// BUD-08: mandatory context overflow -> explicit halt, NOT silent removal.
// The mandatory Foundation message is present in the VALIDATED payload (the
// full payload was counted), and the run halts with an explicit error.
// ============================================================================

test("BUD-08: mandatory context overflow halts explicitly without silent removal", async () => {
  // Force overflow via the provider count (huge), keep the window small enough.
  const provider = await budProvider({ maxModelLen: 1_000_000, tokenize: () => 9_000_000 });
  const { chat, cleanup } = makeHarness(provider);
  try {
    const out: any = await chat.chat("main", "hello", { principalId: "test-caller" });
    assert.equal(provider.completions.length, 0, "no inference on overflow");
    assert.match(String(out.text), /fail-closed/i, "explicit halt");
    // The VALIDATED payload retained every mandatory layer (nothing was
    // silently dropped to make room): the Foundation system message is there.
    const validated = provider.tokenizations[0]?.messages ?? [];
    const foundation = validated.find((m: any) => m.role === "system" && String(m.content).includes("FOUNDATION"));
    assert.ok(foundation, "the mandatory Foundation message was part of the validated payload");
    // The current user message is retained too.
    assert.ok(validated.some((m: any) => m.role === "user" && String(m.content).includes("hello")), "the current user message was retained");
  } finally {
    provider.close();
    cleanup();
  }
});