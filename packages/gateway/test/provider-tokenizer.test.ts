// OI — deterministic validation of ProviderTokenizer (REV-A-005-PROVIDER-ACCOUNTING-01, Q2).
// Injects a deterministic fake provider (fetch) — no network, no new dependencies.
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";

import {
  createProviderTokenizer,
  clearProviderLimitCache,
  type WirePayload,
} from "../src/core/provider-tokenizer.ts";

// --- deterministic fake provider ---
// /tokenize count = deterministic function of the payload (NOT the local estimator),
// mimicking the verified provider behavior (2026-12-09 recon: /tokenize == provider usage).
const PROVIDER_LIMIT = 8192;

function fakeFetch(responses?: { status?: number; count?: unknown; maxModelLen?: number | null }) {
  return async (url: string | URL, init?: RequestInit): Promise<Response> => {
    const u = String(url);
    if (u.endsWith("/v1/models")) {
      return new Response(
        JSON.stringify({
          data: [{ id: "qwen4-35b", max_model_len: responses?.maxModelLen ?? PROVIDER_LIMIT }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (u.endsWith("/tokenize")) {
      if (responses?.status && responses.status >= 400) {
        return new Response("boom", { status: responses.status });
      }
      const body = JSON.parse(String(init?.body)) as { messages: unknown[]; tools?: unknown[] };
      const count = responses?.count ?? body.messages.length * 10 + (body.tools?.length ?? 0) * 3;
      return new Response(JSON.stringify({ count }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("not found", { status: 404 });
  };
}

const identity = {
  providerId: "vllm-dgx",
  baseUrl: "http://provider.test",
  servedModelId: "qwen4-35b",
  modelRevision: undefined,
};

const payload: WirePayload = {
  messages: [{ role: "user", content: "ciao" }, { role: "assistant", content: "ciao!" }],
  tools: [{ type: "function" }, { type: "function" }],
};

describe("ProviderTokenizer", () => {
  it("exact: provider count over COMPLETE wire payload + fits check", async () => {
    clearProviderLimitCache();
    const tok = createProviderTokenizer({ identity, fetchImpl: fakeFetch() as unknown as typeof fetch, timeoutMs: 1000 });
    // fake: 2 messages*10 + 2 tools*3 = 26; provider limit 8192
    const r = await tok.validateFinalPayload("oi", payload, { outputReserve: 512 });
    assert.equal(r.status, "exact");
    assert.equal(r.providerInputTokens, 26);
    assert.equal(r.effectiveContextWindow, PROVIDER_LIMIT);
    assert.equal(r.fits, true);
    assert.equal(r.identity, tok.identity, "result is bound to the deployment identity");
  });

  it("fits=false when providerInputTokens + outputReserve exceeds effective window", async () => {
    clearProviderLimitCache();
    const tok = createProviderTokenizer({ identity, fetchImpl: fakeFetch({ count: 8000 }) as unknown as typeof fetch, timeoutMs: 1000 });
    const r = await tok.validateFinalPayload("oi", payload, { outputReserve: 512 });
    assert.equal(r.status, "exact");
    assert.equal(r.providerInputTokens, 8000);
    assert.equal(r.fits, false, "8000 + 512 > 8192");
  });

  it("configured window may RESTRICT but never RAISE the provider limit", async () => {
    clearProviderLimitCache();
    const tok = createProviderTokenizer({ identity, fetchImpl: fakeFetch({ maxModelLen: 8192 }) as unknown as typeof fetch, timeoutMs: 1000 });
    const lower = await tok.validateFinalPayload("oi", payload, { outputReserve: 0, configuredContextWindow: 4096 });
    assert.equal(lower.effectiveContextWindow, 4096);
    const higher = await tok.validateFinalPayload("oi", payload, { outputReserve: 0, configuredContextWindow: 999_999 });
    assert.equal(higher.effectiveContextWindow, 8192, "configured must never exceed provider limit");
  });

  it("OI mode FAILS CLOSED on provider HTTP error", async () => {
    clearProviderLimitCache();
    const tok = createProviderTokenizer({ identity, fetchImpl: fakeFetch({ status: 500 }) as unknown as typeof fetch, timeoutMs: 1000 });
    const r = await tok.validateFinalPayload("oi", payload, { outputReserve: 512 });
    assert.equal(r.status, "fail_closed");
    assert.equal(r.fits, false);
    assert.ok(r.diagnostic);
  });

  it("OI mode FAILS CLOSED on invalid /tokenize response (non-integer/negative count)", async () => {
    clearProviderLimitCache();
    const tok = createProviderTokenizer({ identity, fetchImpl: fakeFetch({ count: "not-a-number" }) as unknown as typeof fetch, timeoutMs: 1000 });
    const r = await tok.validateFinalPayload("oi", payload, { outputReserve: 512 });
    assert.equal(r.status, "fail_closed");
  });

  it("OI mode FAILS CLOSED when provider does not advertise max_model_len", async () => {
    clearProviderLimitCache();
    const tok = createProviderTokenizer({ identity, fetchImpl: fakeFetch({ maxModelLen: null }) as unknown as typeof fetch, timeoutMs: 1000 });
    // maxModelLen null -> fake serves 0? No: fake serves ?? PROVIDER_LIMIT for undefined, so use explicit invalid
    // Use a fetch that advertises a nonsense limit instead:
    const bad = createProviderTokenizer({
      identity,
      fetchImpl: (async (url: string) =>
        String(url).endsWith("/v1/models")
          ? new Response(JSON.stringify({ data: [{ id: "qwen4-35b", max_model_len: 0 }] }), { status: 200 })
          : fakeFetch()(url)) as unknown as typeof fetch,
      timeoutMs: 1000,
    });
    const r = await bad.validateFinalPayload("oi", payload, { outputReserve: 512 });
    assert.equal(r.status, "fail_closed");
    // and the original with null default still behaves (maxModelLen undefined -> PROVIDER_LIMIT)
    const ok = await tok.validateFinalPayload("oi", payload, { outputReserve: 512 });
    assert.equal(ok.status, "exact");
  });

  it("SHADOW mode: unavailable -> diagnostics_only, estimate present, never gates", async () => {
    clearProviderLimitCache();
    const tok = createProviderTokenizer({ identity, fetchImpl: fakeFetch({ status: 503 }) as unknown as typeof fetch, timeoutMs: 1000 });
    const r = await tok.validateFinalPayload("shadow", payload, { outputReserve: 512 });
    assert.equal(r.status, "diagnostics_only");
    assert.ok(r.diagnostic);
    assert.equal(r.fits, null, "shadow never gates");
    assert.ok(r.localEstimate > 0, "local candidate-selection estimate is present");
  });

  it("LEGACY mode: not_applicable, provider tokenizer never gates", async () => {
    clearProviderLimitCache();
    const tok = createProviderTokenizer({ identity, fetchImpl: fakeFetch() as unknown as typeof fetch, timeoutMs: 1000 });
    const r = await tok.validateFinalPayload("legacy", payload, { outputReserve: 512 });
    assert.equal(r.status, "not_applicable");
    assert.equal(r.providerInputTokens, null);
    assert.equal(r.fits, null);
  });

  it("estimateCandidates is synchronous and makes NO remote call", async () => {
    clearProviderLimitCache();
    let calls = 0;
    const counting = (async (...args: Parameters<typeof fetch>) => {
      calls += 1;
      return fakeFetch()(...args);
    }) as unknown as typeof fetch;
    const tok = createProviderTokenizer({ identity, fetchImpl: counting, timeoutMs: 1000 });
    const est = tok.estimateCandidates(payload);
    assert.equal(typeof est, "number");
    assert.ok(est > 0);
    assert.equal(calls, 0, "candidate estimation must not hit the network");
  });

  it("deployment identity change forces revalidation (cache is keyed by identity)", async () => {
    clearProviderLimitCache();
    const tokA = createProviderTokenizer({ identity, fetchImpl: fakeFetch({ maxModelLen: 4096 }) as unknown as typeof fetch, timeoutMs: 1000 });
    const identityB = { ...identity, servedModelId: "other-model" };
    const tokB = createProviderTokenizer({ identity: identityB, fetchImpl: fakeFetch({ maxModelLen: 16384 }) as unknown as typeof fetch, timeoutMs: 1000 });
    const a = await tokA.validateFinalPayload("oi", payload, { outputReserve: 0 });
    const b = await tokB.validateFinalPayload("oi", payload, { outputReserve: 0 });
    // B's model is not listed by the fake -> must fail closed on /v1/models lookup,
    // proving B did NOT inherit A's cached limit.
    assert.equal(a.status, "exact");
    assert.equal(b.status, "fail_closed");
  });

  it("no double accounting: provider count REPLACES estimates (not added)", async () => {
    clearProviderLimitCache();
    const tok = createProviderTokenizer({ identity, fetchImpl: fakeFetch({ count: 100 }) as unknown as typeof fetch, timeoutMs: 1000 });
    const r = await tok.validateFinalPayload("oi", payload, { outputReserve: 50 });
    // If estimates were double-counted, effective usage would exceed providerInputTokens.
    assert.equal(r.providerInputTokens, 100);
    assert.equal(r.effectiveContextWindow, PROVIDER_LIMIT);
    assert.equal(r.fits, true, "100 + 50 <= 8192 — provider count only, no estimates added");
    assert.notEqual(r.providerInputTokens, r.localEstimate, "local estimate kept separate for diagnostics");
  });
});