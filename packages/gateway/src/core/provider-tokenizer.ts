// OI — core/provider-tokenizer: Provider Token Accounting (REV-A-005-PROVIDER-ACCOUNTING-01).
// GPT verdict: Q2 AUTHORIZED — provider tokenizer for the FINAL wire payload,
// local estimation permitted only for CANDIDATE SELECTION, no per-atom remote
// requests, no double accounting. Q1: "exact" accuracy is a property of the
// MECHANISM — this adapter's exactness comes from the provider's own
// /tokenize endpoint applied to the SAME payload the inference consumes.
//
// Constraints honored:
//   - no new dependencies, no production provider changes, legacy_default=true.
//   - Runtime-mode dependent fallback (GPT table): Legacy = unchanged;
//     Shadow = estimate + diagnostics; OI = FAILED CLOSED on missing endpoint,
//     timeout or invalid response. A transient tokenizer error must NEVER
//     downgrade the runtime to legacy.
//   - Deployment identity binds the adapter (providerId, baseUrl,
//     servedModelId, modelRevision, chatTemplateOptions). If the deployment
//     changes, prior evidence is NOT automatically valid — identity is part
//     of the cache key, so every request uses a coherently resolved deployment.
//   - effectiveContextWindow = min(providerLimit, configuredLimit ?? providerLimit):
//     an administrative configuration may RESTRICT the provider limit, never
//     RAISE it.

import { getModelProfile, estimateContentTokens } from "./token-accounting.ts";
import type { ModelProfile } from "./token-accounting.ts";

/** Runtime modes with distinct fallback behavior (GPT verdict section 4). */
export type RuntimeMode = "legacy" | "shadow" | "oi";

/** Deployment identity the adapter is bound to (GPT verdict section 6). */
export interface ProviderDeploymentIdentity {
  readonly providerId: string;
  readonly baseUrl: string;
  readonly servedModelId: string;
  readonly modelRevision?: string;
  readonly chatTemplateOptions?: Readonly<Record<string, string>>;
}

/** The complete wire payload an OI request would actually send. */
export interface WirePayload {
  readonly messages: ReadonlyArray<Record<string, unknown>>;
  readonly tools?: ReadonlyArray<Record<string, unknown>>;
}

export interface ProviderTokenizerOptions {
  readonly identity: ProviderDeploymentIdentity;
  /** Injectable fetch (tests use a deterministic fake; production uses real fetch). */
  readonly fetchImpl?: typeof fetch;
  /** Per-request timeout for provider HTTP calls (default 30_000 ms). */
  readonly timeoutMs?: number;
  /**
   * Synchronous local estimation used ONLY for candidate selection.
   * Defaults to the model-family char-ratio estimator ("estimated" accuracy).
   */
  readonly localEstimator?: (payload: WirePayload) => number;
}

export type ProviderValidationStatus =
  /** Counted by the provider tokenizer itself on the exact wire payload. */
  | "exact"
  /** OI mode: endpoint missing/timeout/invalid response -> FAILED CLOSED. */
  | "fail_closed"
  /** Shadow mode: unavailable -> estimate + diagnostics (never gates OI). */
  | "diagnostics_only"
  /** Legacy mode: unchanged behavior; provider tokenizer never gates. */
  | "not_applicable";

export interface ProviderValidationResult {
  readonly status: ProviderValidationStatus;
  /** Provider token count of the COMPLETE wire payload (messages+template+tools). */
  readonly providerInputTokens: number | null;
  /** Effective deployment budget: min(provider max_model_len, configured ?? provider). */
  readonly effectiveContextWindow: number | null;
  /** Whether the payload fits: providerInputTokens + outputReserve <= effectiveContextWindow. */
  readonly fits: boolean | null;
  /** Local (candidate-selection) estimate, for comparison/diagnostics. */
  readonly localEstimate: number;
  /** Diagnostics: error/diagnostic message when not exact. */
  readonly diagnostic?: string;
  /** The deployment identity this result was produced for. */
  readonly identity: ProviderDeploymentIdentity;
}

interface ProviderLimitCacheEntry {
  readonly maxModelLen: number;
  readonly cachedAt: number;
}

// Bounded compatibility cache (GPT: "cache limitata della compatibilità del
// tokenizer"). Keyed by the FULL deployment identity string.
const LIMIT_CACHE_MAX_ENTRIES = 32;
// A composite identity key alone is NOT sufficient invalidation: the container
// behind an endpoint can be reconfigured while keeping the same URL and model
// name, so cached provider-limit evidence must age OUT. REV-A-005-PROVIDER-
// ACCOUNTING-02 (GPT: "Non prescrivo un TTL specifico: scegli un valore
// ragionevole e documentalo"): 10 minutes is the chosen finite expiry.
// Rationale: long enough that a multi-minute OI mission reuses evidence within
// a run (the cache is per-process and the loop revalidates EVERY inference),
// short enough that a reconfigured container is noticed quickly. Explicit
// invalidation (clearProviderLimitCache) remains available for operator-
// initiated provider reconfiguration.
export const LIMIT_CACHE_TTL_MS = 10 * 60 * 1000;
const limitCaches = new Map<string, Map<string, ProviderLimitCacheEntry>>();

/** Canonical provider root: strips a trailing /v1 (and trailing slashes) so
 *  both "http://host" and "http://host/v1" baseUrls resolve /tokenize and
 *  /v1/models consistently. */
function providerRoot(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
}

function identityKey(identity: ProviderDeploymentIdentity): string {
  return JSON.stringify({
    p: identity.providerId,
    b: identity.baseUrl,
    m: identity.servedModelId,
    r: identity.modelRevision ?? null,
    t: identity.chatTemplateOptions ?? null,
  });
}

function cacheFor(identity: ProviderDeploymentIdentity): Map<string, ProviderLimitCacheEntry> {
  const key = identityKey(identity);
  let cache = limitCaches.get(key);
  if (!cache) {
    cache = new Map();
    limitCaches.set(key, cache);
    // Bounded: drop the oldest deployment caches beyond the cap.
    if (limitCaches.size > LIMIT_CACHE_MAX_ENTRIES) {
      const oldest = limitCaches.keys().next().value;
      if (oldest !== undefined) limitCaches.delete(oldest);
    }
  }
  return cache;
}

/** Test/diagnostics hook: drop cached provider-limit evidence. */
export function clearProviderLimitCache(): void {
  limitCaches.clear();
}

/** Default local estimator: model-family char-ratio over serialized payload.
 *  Accuracy is "estimated" — candidate selection ONLY, never authoritative. */
export function defaultLocalEstimator(modelId: string): (payload: WirePayload) => number {
  const profile: ModelProfile = getModelProfile(modelId);
  return (payload) => {
    const msgText = JSON.stringify(payload.messages);
    const toolText = payload.tools ? JSON.stringify(payload.tools) : "";
    return estimateContentTokens(msgText, profile) + estimateContentTokens(toolText, profile);
  };
}

export interface ProviderTokenizer {
  /** The frozen deployment identity this adapter is bound to. */
  readonly identity: ProviderDeploymentIdentity;
  /** Synchronous candidate-selection estimate (never authoritative). */
  estimateCandidates(payload: WirePayload): number;
  /**
   * Authoritative FINAL validation of the complete wire payload with the
   * provider tokenizer (POST /tokenize), then the deployment budget check:
   *   providerInputTokens + outputReserve <= effectiveContextWindow.
   * Double accounting is impossible: the compiler's estimates are NOT added to
   * the provider count — the provider count REPLACES all component estimates.
   */
  validateFinalPayload(
    mode: RuntimeMode,
    payload: WirePayload,
    opts: {
      outputReserve: number;
      configuredContextWindow?: number;
      /** Caller cancellation (combined kernel signal): aborted -> AbortError. */
      signal?: AbortSignal;
      /** Absolute run deadline: HTTP waits are clamped to the remaining time. */
      deadlineAt?: number;
    },
  ): Promise<ProviderValidationResult>;
}

export function createProviderTokenizer(opts: ProviderTokenizerOptions): ProviderTokenizer {
  const identity = Object.freeze({ ...opts.identity });
  const doFetch = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const localEstimate = opts.localEstimator ?? defaultLocalEstimator(identity.servedModelId);

  async function fetchJson(url: string, init?: RequestInit, wait?: { signal?: AbortSignal; deadlineAt?: number }): Promise<unknown> {
    // REV-A-005-02: honour the caller's signal AND clamp the HTTP timeout to
    // the run deadline (single absolute clock — no divergent timers).
    let ms = timeoutMs;
    if (wait?.deadlineAt !== undefined) {
      const remaining = wait.deadlineAt - Date.now();
      if (remaining <= 0) throw new Error("run deadline exceeded before provider tokenizer call");
      ms = Math.min(ms, remaining);
    }
    const sigs: AbortSignal[] = [AbortSignal.timeout(ms)];
    if (wait?.signal) sigs.push(wait.signal);
    const res = await doFetch(url, {
      ...init,
      signal: sigs.length > 1 ? AbortSignal.any(sigs) : sigs[0],
    });
    if (!res.ok) {
      throw new Error("provider responded HTTP " + res.status);
    }
    return res.json() as Promise<unknown>;
  }

  /** Resolve the provider's declared context limit via GET /v1/models (bounded cache, finite TTL). */
  async function resolveProviderLimit(wait?: { signal?: AbortSignal; deadlineAt?: number }): Promise<number> {
    const cache = cacheFor(identity);
    const cached = cache.get(identity.servedModelId);
    if (cached && Date.now() - cached.cachedAt < LIMIT_CACHE_TTL_MS) return cached.maxModelLen;
    if (cached) cache.delete(identity.servedModelId); // finite expiry: stale evidence
    const list = (await fetchJson(providerRoot(identity.baseUrl) + "/v1/models", undefined, wait)) as {
      data?: Array<{ id?: string; max_model_len?: number }>;
    };
    const model = list?.data?.find((m) => m?.id === identity.servedModelId);
    if (!model?.max_model_len || !Number.isSafeInteger(model.max_model_len) || model.max_model_len <= 0) {
      throw new Error("provider /v1/models did not advertise max_model_len for '" + identity.servedModelId + "'");
    }
    cache.set(identity.servedModelId, { maxModelLen: model.max_model_len, cachedAt: Date.now() });
    return model.max_model_len;
  }

  /** POST /tokenize on the COMPLETE wire payload (messages + tools). Returns count. */
  async function providerCount(payload: WirePayload, wait?: { signal?: AbortSignal; deadlineAt?: number }): Promise<number> {
    const body: Record<string, unknown> = { messages: payload.messages };
    if (payload.tools && payload.tools.length > 0) body.tools = payload.tools;
    if (identity.chatTemplateOptions) body.chat_template_kwargs = identity.chatTemplateOptions;
    const out = (await fetchJson(providerRoot(identity.baseUrl) + "/tokenize", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }, wait)) as { count?: unknown };
    if (typeof out?.count !== "number" || !Number.isSafeInteger(out.count) || out.count < 0) {
      throw new Error("provider /tokenize returned an invalid count");
    }
    return out.count;
  }

  return Object.freeze({
    identity,
    estimateCandidates(payload: WirePayload): number {
      return localEstimate(payload);
    },
    async validateFinalPayload(mode, payload, opts2): Promise<ProviderValidationResult> {
      const localEstimateValue = localEstimate(payload);
      // LEGACY: behavior unchanged — the provider tokenizer never gates a legacy
      // request. We still expose the mechanism but with status not_applicable
      // and NO effect on the caller's budget decisions.
      if (mode === "legacy") {
        return Object.freeze({
          status: "not_applicable" as const,
          providerInputTokens: null,
          effectiveContextWindow: null,
          fits: null,
          localEstimate: localEstimateValue,
          identity,
        });
      }
      let providerInputTokens: number;
      let providerLimit: number;
      try {
        const wait = { signal: opts2.signal, deadlineAt: opts2.deadlineAt };
        [providerInputTokens, providerLimit] = await Promise.all([
          providerCount(payload, wait),
          resolveProviderLimit(wait),
        ]);
      } catch (err) {
        // Caller cancellation (e.g. interrupt during a slow /tokenize):
        // propagate AbortError so the caller classifies it as "cancelled",
        // NOT as a budget fail-closed verdict.
        if (opts2.signal?.aborted) throw err;
        const diagnostic = "provider tokenizer unavailable: " + (err instanceof Error ? err.message : String(err));
        if (mode === "oi") {
          // OI: FAILED CLOSED. A transient tokenizer error must NEVER downgrade
          // the runtime to legacy (GPT verdict section 4).
          return Object.freeze({
            status: "fail_closed" as const,
            providerInputTokens: null,
            effectiveContextWindow: null,
            fits: false,
            localEstimate: localEstimateValue,
            diagnostic,
            identity,
          });
        }
        // SHADOW: estimate + diagnostics (does not gate OI inference).
        return Object.freeze({
          status: "diagnostics_only" as const,
          providerInputTokens: null,
          effectiveContextWindow: null,
          fits: null,
          localEstimate: localEstimateValue,
          diagnostic,
          identity,
        });
      }
      // Deployment budget: configured may RESTRICT, never RAISE the provider
      // limit (GPT verdict section 5).
      const configured = opts2.configuredContextWindow;
      const effectiveContextWindow =
        configured !== undefined ? Math.min(providerLimit, configured) : providerLimit;
      const fits = providerInputTokens + opts2.outputReserve <= effectiveContextWindow;
      return Object.freeze({
        status: "exact" as const,
        providerInputTokens,
        effectiveContextWindow,
        fits,
        localEstimate: localEstimateValue,
        identity,
      });
    },
  });
}