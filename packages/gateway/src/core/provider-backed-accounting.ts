// OI — core/provider-backed-accounting: ALPHA-GOV-ACCOUNTING-01
// (directive revisore REV-G-001-102, P0).
//
// PROBLEMA: il gate ACTIVE-03 (authoritative-context.ts) esige
// deployment active-ready = limiti configured/provider + accounting accuracy
// "exact" o "calibrated". L'adapter di default (model-family estimator,
// token-accounting.ts) è onestamente "estimated" => il branch OI falliva
// fail-closed SENZA via operativa sul prodotto installato.
//
// SOLUZIONE (autorizzata dal revisore):
//   1. Il tokenizer autorevole del provider È GIÀ disponibile:
//      core/provider-tokenizer.ts createProviderTokenizer (endpoint provider
//      /tokenize; vLLM su http://127.0.0.1:8000/v1 per qwen4-35b). Il
//      conteggio del provider È la fonte autorevole per QUEL modello.
//   2. Pre-pass ASINCRONO (chat.ts, PRIMA di buildAuthoritativeContext):
//      conta system prompt + messaggi + tool defs via il provider tokenizer
//      e POPOLA una cache keyed per identità
//      (providerId + modelId + baseUrl + servedModelId + tokenizerId).
//   3. Adapter SINCRONO retrocompatibile con l'interfaccia AccountingAdapter
//      (id, accuracy, estimate(text) sincrono) che legge dalla cache:
//        - tutte le unità conteggiate con successo via provider tokenizer
//          per l'identità corrente  => accuracy "exact" (il tokenizer del
//          provider È autorevole per quel modello);
//        - pre-pass/provider tokenizer non disponibile o fallito
//          => accuracy "estimated" (il gate ACTIVE-03 fallisce
//          ESPPLICITAMENTE come oggi: NESSUN fallback silenzioso, NESSUNA
//          disattivazione di ACTIVE-03).
//   4. Validazione finale del payload COMPLETO dopo la compile, via lo
//      STESSO provider tokenizer: se eccede il limite risolvibile =>
//      fail-closed con diagnostica esplicita (chat.ts).
//   5. Cache CIRCONSCRITTA all'identità effettiva del modello+tokenizer:
//      chiave = identità; al cambio di modello/tokenizer la chiave cambia
//      => cache diversa; chat.ts invalida ESPPLICITAMENTE la cache
//      dell'identità precedente quando l'identità risolta cambia (il
//      deployment è risolto PER TURNO in chat.ts).
//   6. Diagnostica che SEPARA "contextLimit" (limite del modello dal
//      deployment) da "kvCacheAvailability" (dichiarata "non verificata" —
//      NON viene inventata alcuna sonda).
//
// VINCOLI INDEROGABILI rispettati:
//   - nessun adapter arbitrariamente dichiarato exact/calibrated:
//     "exact" DERIVA esclusivamente da conteggi reali del provider tokenizer
//     riusciti per l'identità corrente;
//   - nessun conteggio deterministico fittizio nel prodotto distribuito
//     (il sintetico resta confinato ai TEST: qui non esiste alcun fake
//     contatore — i conteggi arrivano solo da /tokenize);
//   - nessuna disattivazione di ACTIVE-03, nessun fallback silenzioso al
//     percorso legacy, nessuna nuova dipendenza esterna (solo fetch nativo
//     + node:crypto), nessuna infrastruttura parallela di inferenza.

import { createHash } from "node:crypto";
import {
  createProviderTokenizer,
  type ProviderTokenizer,
  type ProviderValidationResult,
  type WirePayload,
} from "./provider-tokenizer.ts";
import {
  getModelProfile,
  estimateContentTokens,
  type AccountingAdapter,
} from "./token-accounting.ts";

// ============================================================================
// Identità del conteggio (chiave della cache)
// ============================================================================

/**
 * L'identità effettiva del modello+tokenizer che governa il conteggio.
 * La chiave della cache È questa identità COMPLETA: provider, modello,
 * endpoint, modello servito e meccanismo di tokenizer. Due identità diverse
 * hanno chiavi diverse => cache separate (mai eredità tra identità).
 */
export interface ProviderBackedAccountingIdentity {
  readonly providerId: string;
  readonly modelId: string;
  readonly baseUrl: string;
  readonly servedModelId: string;
  readonly tokenizerId: string;
}

/** Chiave canonica della cache per-identità (stable, deterministica). */
export function providerBackedAccountingIdentityKey(identity: ProviderBackedAccountingIdentity): string {
  return JSON.stringify([
    identity.providerId,
    identity.modelId,
    identity.baseUrl,
    identity.servedModelId,
    identity.tokenizerId,
  ]);
}

// ============================================================================
// Stato del pre-pass / diagnostica
// ============================================================================

export type PrepassStatus =
  /** Tutte le unità del pre-pass sono state conteggiate via provider tokenizer. */
  | "complete"
  /** Provider tokenizer indisponibile/fallito per una o più unità. */
  | "failed"
  /** Il pre-pass non è mai stato eseguito per questa identità. */
  | "not_attempted";

export interface PrepassState {
  readonly status: PrepassStatus;
  readonly unitsTotal: number;
  readonly unitsCounted: number;
  readonly diagnostic?: string;
  /** ISO timestamp dell'ultimo esito del pre-pass (quando tentato). */
  readonly countedAt?: string;
}

/** Limite di contesto del MODELLO/DEPLOYMENT (sorgente dichiarata). */
export interface ContextLimitDiagnostic {
  readonly value: number | null;
  readonly source: "configured" | "provider" | "unknown";
}

/**
 * Diagnostica esplicita (ALPHA-GOV-ACCOUNTING-01 item 6): separa il
 * contextLimit del deployment dalla DISPONIBILITÀ EFFETTIVA della KV cache.
 * La disponibilità della KV cache NON è verificata da questo meccanismo e
 * viene dichiarata "non verificata" — NON viene inventata alcuna sonda.
 */
export interface ProviderBackedAccountingDiagnostics {
  readonly identity: ProviderBackedAccountingIdentity;
  readonly identityKey: string;
  readonly prepass: PrepassState;
  /** Limite di contesto del modello secondo il deployment (NON è la KV cache). */
  readonly contextLimit: ContextLimitDiagnostic;
  /** Disponibilità KV cache: dichiarata "non verificata" (nessuna sonda). */
  readonly kvCacheAvailability: {
    readonly status: "non verificata";
    readonly note: string;
  };
  /** Stime su testi MAI conteggiati via provider (uso diagnostico/fallback). */
  readonly uncountedEstimates: number;
}

// ============================================================================
// Cache per-identità (bounded, invalidabile)
// ============================================================================

interface IdentityCacheEntry {
  /** unitHash (sha256 del testo) => conteggio autorevole del provider. */
  readonly units: Map<string, number>;
  prepass: PrepassState;
  uncountedEstimates: number;
  /** Pre-pass concorrente in volo (stessa identità): non duplicare le HTTP call. */
  inflight?: Promise<void>;
  updatedAt: number;
}

// Bounded: stessa disciplina del cache dei limiti in provider-tokenizer.ts.
const ACCOUNTING_CACHE_MAX_IDENTITIES = 32;
const ACCOUNTING_CACHE_MAX_UNITS = 512;
const accountingCaches = new Map<string, IdentityCacheEntry>();

function hashText(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function cacheEntryFor(identityKey: string): IdentityCacheEntry {
  let entry = accountingCaches.get(identityKey);
  if (!entry) {
    entry = {
      units: new Map(),
      prepass: { status: "not_attempted", unitsTotal: 0, unitsCounted: 0 },
      uncountedEstimates: 0,
      updatedAt: Date.now(),
    };
    accountingCaches.set(identityKey, entry);
    // Bounded: elimina la cache d'identità più vecchia oltre il limite.
    if (accountingCaches.size > ACCOUNTING_CACHE_MAX_IDENTITIES) {
      const oldest = accountingCaches.keys().next().value;
      if (oldest !== undefined) accountingCaches.delete(oldest);
    }
  }
  return entry;
}

function setUnit(entry: IdentityCacheEntry, unitHash: string, tokens: number): void {
  entry.units.set(unitHash, tokens);
  // Bounded per identità: elimina le unità più vecchie oltre il limite.
  if (entry.units.size > ACCOUNTING_CACHE_MAX_UNITS) {
    const oldest = entry.units.keys().next().value;
    if (oldest !== undefined) entry.units.delete(oldest);
  }
  entry.updatedAt = Date.now();
}

/**
 * Invalidazione esplicita della cache (item 5). Senza argomenti azzera TUTTE
 * le cache per-identità; con un'identità elimina SOLO quella chiave.
 * chat.ts la usa quando l'identità risolta DEL DEPLOYMENT cambia a runtime
 * (il deployment è risolto per turno): la cache dell'identità precedente non
 * deve sopravvivere al cambio di modello/tokenizer.
 */
export function invalidateProviderBackedAccountingCache(identity?: ProviderBackedAccountingIdentity): void {
  if (identity === undefined) {
    accountingCaches.clear();
    return;
  }
  accountingCaches.delete(providerBackedAccountingIdentityKey(identity));
}

/** Snapshot READ-ONLY della cache di un'identità (diagnostica/test). */
export function getProviderBackedAccountingCacheSnapshot(
  identity: ProviderBackedAccountingIdentity,
): { identityKey: string; unitsCounted: number; prepass: PrepassState } | undefined {
  const entry = accountingCaches.get(providerBackedAccountingIdentityKey(identity));
  if (!entry) return undefined;
  return {
    identityKey: providerBackedAccountingIdentityKey(identity),
    unitsCounted: entry.units.size,
    prepass: entry.prepass,
  };
}

// ============================================================================
// Pre-pass + adapter
// ============================================================================

export interface PrepareProviderBackedAccountingOptions {
  /** Identità effettiva del modello+tokenizer (chiave della cache). */
  identity: ProviderBackedAccountingIdentity;
  /**
   * Unità di testo da conteggiare via provider tokenizer nel pre-pass:
   * system prompt, messaggi, tool defs (chat.ts le passa).
   */
  units: ReadonlyArray<string>;
  /** fetch iniettabile (test deterministici; produzione = fetch reale). */
  readonly fetchImpl?: typeof fetch;
  /** Timeout per chiamata provider (default 30_000 ms, come provider-tokenizer). */
  readonly timeoutMs?: number;
  /** Cancellation del chiamante. */
  readonly signal?: AbortSignal;
  /** Deadline assoluta del run: le attese HTTP sono clampate. */
  readonly deadlineAt?: number;
}

export interface ProviderBackedAccounting {
  readonly identity: ProviderBackedAccountingIdentity;
  readonly identityKey: string;
  /**
   * Adapter SINCRONO retrocompatibile con AccountingAdapter
   * (id, accuracy, estimate(text)): legge dalla cache per-identità.
   * accuracy === "exact" SOLO se il pre-pass è completo (tutte le unità
   * conteggiate via provider tokenizer per l'identità corrente);
   * altrimenti "estimated" => il gate ACTIVE-03 fallisce esplicitamente.
   */
  readonly adapter: AccountingAdapter;
  /** Il tokenizer provider riusato per la validazione finale del payload. */
  readonly tokenizer: ProviderTokenizer;
  /** Stato corrente del pre-pass (live, read-only). */
  prepassState(): PrepassState;
  /**
   * Item 4: validazione del payload COMPLETO via lo STESSO provider
   * tokenizer (POST /tokenize + GET /v1/models). Il risultato va
   * interpretato da chat.ts: status !== "exact" oppure fits !== true
   * => fail-closed con diagnostica esplicita.
   */
  validateFullPayload(
    payload: WirePayload,
    opts: {
      outputReserve: number;
      configuredContextWindow?: number;
      signal?: AbortSignal;
      deadlineAt?: number;
    },
  ): Promise<ProviderValidationResult>;
  /** Diagnostica esplicita contextLimit vs kvCacheAvailability (item 6). */
  diagnostics(input?: { contextLimit?: ContextLimitDiagnostic }): ProviderBackedAccountingDiagnostics;
}

const KV_CACHE_NOTE =
  "La disponibilità EFFETTIVA della KV cache NON è verificata da questo meccanismo: " +
  "nessuna sonda KV è stata eseguita (nessuna sonda inventata). Il valore dichiarato è il " +
  "contextLimit del deployment (limite del modello), DISTINCT dalla disponibilità KV effettiva.";

/**
 * Esegue il pre-pass asincrono e restituisce l'adapter sincrono.
 * NON lancia su indisponibilità del provider tokenizer: lo STATO del pre-pass
 * diventa "failed" e l'adapter dichiara onestamente "estimated" (il gate
 * ACTIVE-03 fallirà esplicitamente — comportamento autorizzato: nessun
 * fallback silenzioso, nessuna disattivazione del gate).
 */
export async function prepareProviderBackedAccounting(
  opts: PrepareProviderBackedAccountingOptions,
): Promise<ProviderBackedAccounting> {
  const identity: ProviderBackedAccountingIdentity = Object.freeze({ ...opts.identity });
  const identityKey = providerBackedAccountingIdentityKey(identity);
  const entry = cacheEntryFor(identityKey);

  await runPrepass(entry, identity, opts);

  // Lo STESSO meccanismo autorevole (provider-tokenizer) governa anche la
  // validazione finale del payload completo (item 4).
  const tokenizer = createProviderTokenizer({
    identity: {
      providerId: identity.providerId,
      baseUrl: identity.baseUrl,
      servedModelId: identity.servedModelId,
    },
    fetchImpl: opts.fetchImpl,
    timeoutMs: opts.timeoutMs,
  });

  const profile = getModelProfile(identity.servedModelId);

  // Risoluzione LIVE della cache per-identità: l'adapter NON cattura mai una
  // reference obsoleta. Se la cache di QUESTA identità è stata invalidata
  // (invalidateProviderBackedAccountingCache) o eliminata (bound), ogni
  // lettura degrada onestamente: accuracy "estimated", zero conteggi
  // provider, prepass "not_attempted". Mai un "exact" sopravvive all'invalidazione.
  const liveEntry = (): IdentityCacheEntry | undefined => accountingCaches.get(identityKey);

  // Adapter SINCRONO retrocompatibile con AccountingAdapter.
  // accuracy È un getter LIVE: dipende dallo stato della cache per-identità
  // => l'invalidazione della cache declassa immediatamente l'accuratezza.
  const adapter: AccountingAdapter = {
    get id() {
      return "provider-backed-accounting:" + identity.tokenizerId;
    },
    get accuracy() {
      const live = liveEntry();
      return live !== undefined && live.prepass.status === "complete" ? ("exact" as const) : ("estimated" as const);
    },
    estimate(text: string): number {
      const live = liveEntry();
      const cached = live?.units.get(hashText(text));
      if (typeof cached === "number") return cached;
      // Testo MAI conteggiato via provider per questa identità (o cache
      // invalidata): fallback diagnostico dell'estimator di famiglia. QUESTO
      // valore NON diventa mai la fonte di un claim "exact": se il pre-pass
      // non è completo, accuracy resta "estimated" e il gate fallisce
      // esplicitamente; la validazione finale del payload completo (item 4)
      // riconta il payload REALE via provider prima della spedizione.
      if (live) live.uncountedEstimates += 1;
      return estimateContentTokens(text, profile);
    },
  };

  return Object.freeze({
    identity,
    identityKey,
    adapter,
    tokenizer,
    prepassState(): PrepassState {
      return liveEntry()?.prepass ?? { status: "not_attempted" as const, unitsTotal: 0, unitsCounted: 0 };
    },
    validateFullPayload(payload, opts2) {
      return tokenizer.validateFinalPayload("oi", payload, opts2);
    },
    diagnostics(input) {
      const live = liveEntry();
      return Object.freeze({
        identity,
        identityKey,
        prepass: live?.prepass ?? { status: "not_attempted" as const, unitsTotal: 0, unitsCounted: 0 },
        contextLimit: input?.contextLimit ?? { value: null, source: "unknown" as const },
        kvCacheAvailability: Object.freeze({ status: "non verificata" as const, note: KV_CACHE_NOTE }),
        uncountedEstimates: live?.uncountedEstimates ?? 0,
      });
    },
  });
}

/**
 * Pre-pass: per ogni unità, conteggio via provider tokenizer
 * (createProviderTokenizer.validateFinalPayload("oi", ...) — riuso DEL
 * meccanismo autorevole già disponibile; NESSUN contatore sintetico).
 * Le unità già conteggiate per QUESTA identità escono dalla cache (niente
 * duplicate HTTP call ai turni successivi). Qualsiasi fallimento =>
 * prepass "failed" + diagnostica esplicita (l'adapter resta "estimated").
 */
async function runPrepass(
  entry: IdentityCacheEntry,
  identity: ProviderBackedAccountingIdentity,
  opts: PrepareProviderBackedAccountingOptions,
): Promise<void> {
  const units = opts.units.filter((u): u is string => typeof u === "string" && u.length > 0);

  // Cache calda per QUESTA identità: tutte le unità già conteggiate via
  // provider => nessuna chiamata HTTP (riuso legittimo della cache).
  if (units.length > 0 && units.every((u) => entry.units.has(hashText(u))) && entry.prepass.status === "complete") {
    return;
  }

  // Pre-pass concorrente sulla stessa identità: attendi, non duplicare.
  if (entry.inflight) {
    await entry.inflight.catch(() => { /* l'esito è nello stato del pre-pass */ });
    if (units.length > 0 && units.every((u) => entry.units.has(hashText(u))) && entry.prepass.status === "complete") {
      return;
    }
  }

  const prepass: Promise<void> = (async () => {
    const tok = createProviderTokenizer({
      identity: {
        providerId: identity.providerId,
        baseUrl: identity.baseUrl,
        servedModelId: identity.servedModelId,
      },
      fetchImpl: opts.fetchImpl,
      timeoutMs: opts.timeoutMs,
    });
    let counted = 0;
    let failure: string | undefined;
    for (const unit of units) {
      const h = hashText(unit);
      if (entry.units.has(h)) { counted += 1; continue; }
      try {
        const r = await tok.validateFinalPayload(
          "oi",
          { messages: [{ role: "user", content: unit }] },
          { outputReserve: 0, signal: opts.signal, deadlineAt: opts.deadlineAt },
        );
        if (r.status === "exact" && typeof r.providerInputTokens === "number" && Number.isSafeInteger(r.providerInputTokens) && r.providerInputTokens >= 0) {
          setUnit(entry, h, r.providerInputTokens);
          counted += 1;
        } else {
          failure = r.diagnostic ?? "provider tokenizer status=" + r.status;
          break;
        }
      } catch (err) {
        failure = err instanceof Error ? err.message : String(err);
        break;
      }
    }
    entry.prepass = Object.freeze({
      status: units.length > 0 && failure === undefined && counted === units.length
        ? ("complete" as const)
        : ("failed" as const),
      unitsTotal: units.length,
      unitsCounted: counted,
      ...(failure !== undefined ? { diagnostic: failure } : units.length === 0 ? { diagnostic: "nessuna unità da conteggiare" } : {}),
      countedAt: new Date().toISOString(),
    });
    entry.updatedAt = Date.now();
  })();

  entry.inflight = prepass;
  try {
    await prepass;
  } finally {
    if (entry.inflight === prepass) entry.inflight = undefined;
  }
}
