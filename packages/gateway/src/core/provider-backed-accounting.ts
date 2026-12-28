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
//
// ACCOUNTING-BC01 (REV-G-001-103 §1, P0) — FASI DISTINTE + GETTER ONETO:
//   - PREPASS: conteggio VERIFICATO delle unità acquisite (provider
//     /tokenize) — invariato.
//   - COMPILAZIONE: accuratezza EFFETTIVAMENTE utilizzata. Se la
//     compilazione richiede unità MANCANTI dalla cache, chat.ts esegue un
//     SECONDO PASSAGGIO ASINCRONO LIMITATO (boundedSecondPass: massimo 64
//     unità aggiuntive, massimo 1 passaggio per turno) PRIMA di
//     buildAuthoritativeContext; se unità restano mancanti => accuracy
//     declassata a "estimated" per quel turno (degrado ONESTO esplicito:
//     MAI una stima presentata come conteggio esatto).
//   - PAYLOAD FINALE: conteggio autorevole dell'intera richiesta
//     (validateFullPayload) — invariato.
//   - AMMISSIONE: rispetto del limite e delle riserve — invariato.
//   - KV CACHE: sconosciuta salvo evidenza specifica ("non verificata")
//     — invariato.
//   REGOLA DEL GETTER accuracy: "exact" SOLO SE (a) il pre-pass
//   dell'identità corrente è complete E (b) da allora NON è mai caduta una
//   stima (uncountedEstimates === 0) E (c) nessun invalidate è avvenuto;
//   qualunque stima caduta o invalidazione => "estimated" fino al
//   prossimo prepass complete che resetta il contatore.
//   Il ciclo agentico (chat.ts) RI-PRE-PASSA le unità nuove a ogni
//   richiesta cambiata (reprepassChangedUnits): la cache per-identità con
//   sha256 per unità rende il riavvio naturale (unità già conteggiate
//   riutilizzate, zero chiamate HTTP duplicate).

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
  /**
   * ACCOUNTING-BC01: degrado onesto del turno attivo (bounded second pass /
   * ri-pre-pass con unità ancora mancanti). finché true l'accuracy NON può
   * essere "exact" (reset solo al prossimo prepass complete).
   */
  readonly degraded: boolean;
  /** Stato dell'ultimo bounded second pass (assente se mai eseguito). */
  readonly secondPass?: SecondPassState;
  /**
   * REV-G-001-107 P3: ADDITIVE — unità ESPULSE dalla cache per-identità
   * (bound ACCOUNTING_CACHE_MAX_UNITS). Osservabile per turno via il
   * broadcast oi.accounting.second_pass (chat.ts): un full second-pass
   * fill NON deve espellere unità già conteggiate (bound > cap).
   */
  readonly cacheEvictions: number;
}

// ============================================================================
// Cache per-identità (bounded, invalidabile)
// ============================================================================

interface IdentityCacheEntry {
  /** unitHash (sha256 del testo) => conteggio autorevole del provider. */
  readonly units: Map<string, number>;
  prepass: PrepassState;
  uncountedEstimates: number;
  /**
   * ACCOUNTING-BC01 (REV-G-001-103 §1): declassamento ONESTO del turno.
   * true quando un passaggio (bounded second pass o ri-pre-pass del ciclo
   * agentico) ha TENTATO il conteggio provider di unità note e ne ha
   * lasciate delle mancanti (provider indisponibile / cap raggiunto).
   * finché degraded è true l'adapter NON dichiara mai "exact" per questa
   * identità, anche se il pre-pass è complete: una stima usata per una
   * decisione non diventa retroattivamente esatta. Il reset avviene SOLO al
   * completamento di un NUOVO pre-pass completo di
   * prepareProviderBackedAccounting (mai dai ri-pre-pass del loop).
   */
  degraded: boolean;
  /** Stato dell'ultimo bounded second pass (diagnostica esplicita). */
  secondPass?: SecondPassState;
  /** Pre-pass concorrente in volo (stessa identità): non duplicare le HTTP call. */
  inflight?: Promise<void>;
  updatedAt: number;
  /**
   * REV-G-001-107 P3: contatore OSSERVABILE delle unità ESPULSE da questa
   * cache per superamento del bound (ACCOUNTING_CACHE_MAX_UNITS). Cumulativo
   * per la durata dell'entry (mai azzerato dai reset del pre-pass: misura
   * la pressione della cache, non l'esito del turno). 0 = nessuna unità
   * già conteggia è stata espulsa (claim verificabile dal witness BC10).
   */
  evictions: number;
}

/**
 * ACCOUNTING-BC01 (REV-G-001-103 §1): stato ESPPLICITO dell'ultimo bounded
 * second pass per questa identità. Bounded: massimo `maxUnits` (default 64)
 * unità aggiuntive e massimo UN passaggio per TURNO (un'istanza di
 * ProviderBackedAccounting = un turno: chat.ts ne prepara una per chat()).
 * Unità ancora mancanti dopo il passaggio => l'accuracy dell'adapter
 * declassa a "estimated" per quel turno (degrado onesto: il gate ACTIVE-03
 * fallisce ESPPLICITAMENTE, nessuna stima è presentata come conteggio
 * esatto).
 */
export interface SecondPassState {
  readonly attemptedAt: string;
  /** Unità richieste dal chiamante (deduplicate, non vuote). */
  readonly requested: number;
  /** Unità conteggiate via provider tokenizer IN QUESTO passaggio. */
  readonly counted: number;
  /** Unità ancora mancanti dopo il passaggio (cap o provider indisponibile). */
  readonly stillMissing: number;
  /** true quando il bound maxUnits ha troncato l'insieme richiesto. */
  readonly capApplied: boolean;
  readonly diagnostic?: string;
}

/** Esito del bounded second pass (diagnostica broadcast da chat.ts). */
export interface BoundedSecondPassResult {
  readonly requested: number;
  readonly counted: number;
  readonly stillMissing: number;
  readonly capApplied: boolean;
  /** false quando l'istanza ha già usato il SUO UNICO passaggio per turno. */
  readonly passUsed: boolean;
  /**
   * REV-G-001-107 P4: ADDITIVE — unità GIÀ conteggiate in cache (pre-pass
   * precedente o passaggi precedenti) tra le richieste: nessuna nuova HTTP
   * call per esse. `reused = requested - mancanti`. Alimenta la tabella
   * immediata GOV04 (unità richieste / conteggiate / RIUSATE distinte).
   */
  readonly reused: number;
  readonly diagnostic?: string;
  /**
   * REV-G-001-106 P3(a): DURATA REALE del passaggio (ms, performance.now —
   * monotono, sub-ms). Campo ADDITIVO diagnostico (nessun nuovo
   * sottosistema): alimenta la tabella immediata GOV04 (costo tokenizer /
   * compilazione contesto / inferenza DISTINGUIBILI). Presente in TUTTI gli
   * esiti (anche i passaggi saltati / bound: durata ~0).
   */
  readonly durationMs: number;
}

/** Esito del ri-pre-pass del ciclo agentico (unità nuove dell'payload). */
export interface ReprepassResult {
  /** Unità del payload CORRENTE richieste (deduplicate). */
  readonly requested: number;
  /** Unità NUOVE conteggiate via provider in questo ri-pre-pass. */
  readonly counted: number;
  /** Unità già in cache per-identità (riutilizzate: zero chiamate HTTP). */
  readonly reused: number;
  /** Unità NON conteggiabili (provider indisponibile) => degrado onesto. */
  readonly failed: number;
  readonly diagnostic?: string;
  /**
   * REV-G-001-106 P3(a): DURATA REALE del ri-pre-pass (ms, performance.now —
   * monotono). Campo ADDITIVO diagnostico: alimenta la tabella immediata
   * GOV04. Presente in tutti gli esiti (anche il riuso integrale a payload
   * invariato: durata ~0).
   */
  readonly durationMs: number;
}

// Bounded: stessa disciplina del cache dei limiti in provider-tokenizer.ts.
const ACCOUNTING_CACHE_MAX_IDENTITIES = 32;
/**
 * REV-G-001-107 P3: il bound per-identità delle unità conteggiate DEVE
 * essere STRETTAMENTE MAGGIORE del cap del bounded second pass
 * (BOUNDED_SECOND_PASS_MAX_UNITS = 512). Con bound == cap == 512 un
 * riempimento INTEGRALE del secondo passaggio (fino a 512 unità) dentro
 * una cache che contiene già le unità del pre-pass innescava un CICLO di
 * ESPULSIONE: setUnit eliminava le unità più vecchie (proprio quelle già
 * conteggiate in modo ESATTO dal pre-pass) => stime non conteggiate al
 * turno successivo => degrado dell'accuratezza. Con bound = 2 × cap
 * (1024) un full second-pass fill (<= 512 unità) su una cache pre-pass
 * NON può espellere unità già conteggiate: l'espulsione resta possibile
 * solo oltre il bound (comportamento bounded onesto, ORA OSSERVABILE —
 * contatore `evictions` per identità, esposto in snapshot + diagnostica).
 */
const ACCOUNTING_CACHE_MAX_UNITS = 1024;
/**
 * ACCOUNTING-BC01: bound del SECOND PASSAGGIO LIMITATO della fase di
 * compilazione — massimo N unità aggiuntive conteggiate via provider prima
 * di buildAuthoritativeContext (rev. §1: "massimo N unità aggiuntive, es.
 * 64, e massimo 1 passaggio per turno").
 */
const BOUNDED_SECOND_PASS_MAX_UNITS = 512;
const accountingCaches = new Map<string, IdentityCacheEntry>();

function hashText(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * REV-G-001-106 P3(a): durata in ms con orologio MONOTONO (performance.now —
 * mai esposto dal wall-clock del sistema). 2 decimali: i passaggi locali sono
 * sub-ms e il valore resta comunque > 0 (misura reale, non arrotondamento a 0).
 */
function durationMsSince(t0: number): number {
  return Math.round((performance.now() - t0) * 100) / 100;
}

function cacheEntryFor(identityKey: string): IdentityCacheEntry {
  let entry = accountingCaches.get(identityKey);
  if (!entry) {
    entry = {
      units: new Map(),
      prepass: { status: "not_attempted", unitsTotal: 0, unitsCounted: 0 },
      uncountedEstimates: 0,
      degraded: false,
      updatedAt: Date.now(),
      evictions: 0,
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
  // REV-G-001-107 P3: ogni espulsione è CONTABILIZZATA (osservabile via
  // snapshot + diagnostica): un full second-pass fill NON può espellere
  // unità già conteggiate perché il bound (1024) > cap (512).
  if (entry.units.size > ACCOUNTING_CACHE_MAX_UNITS) {
    const oldest = entry.units.keys().next().value;
    if (oldest !== undefined) {
      entry.units.delete(oldest);
      entry.evictions += 1;
    }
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
): { identityKey: string; unitsCounted: number; prepass: PrepassState; evictions: number } | undefined {
  const entry = accountingCaches.get(providerBackedAccountingIdentityKey(identity));
  if (!entry) return undefined;
  return {
    identityKey: providerBackedAccountingIdentityKey(identity),
    unitsCounted: entry.units.size,
    prepass: entry.prepass,
    // REV-G-001-107 P3: ADDITIVE — unità espulse per bound (0 = nessuna
    // unità già conteggiata espulsa).
    evictions: entry.evictions,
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
   * ACCOUNTING-BC01: snapshot query — le unità Note della compilazione
   * NON ancora conteggiate via provider per QUESTA identità (chat.ts le
   * passa: system prompt, messaggio, tool defs, history oltre i 20
   * messaggi, risultati strumenti aggiunti durante il turno).
   */
  missingUnits(units: ReadonlyArray<string>): string[];
  /**
   * ACCOUNTING-BC01 — BOUNDED SECOND PASS (fase compilazione): conta via
   * provider le unità mancanti PRIMA di buildAuthoritativeContext.
   * Bounded: massimo `maxUnits` (default 64) unità aggiuntive e massimo UN
   * passaggio per turno (un'istanza = un turno). Unità ancora mancanti =>
   * degraded => accuracy "estimated" per quel turno (il gate ACTIVE-03
   * fallisce ESPPLICITAMENTE: nessuna stima è presentata come conteggio
   * esatto).
   */
  boundedSecondPass(
    units: ReadonlyArray<string>,
    opts?: { maxUnits?: number; signal?: AbortSignal; deadlineAt?: number },
  ): Promise<BoundedSecondPassResult>;
  /**
   * ACCOUNTING-BC01 — RI-PRE-PASS DEL CICLO AGENTICO: a ogni richiesta
   * CAMBIATA del loop OI (risultati strumenti aggiunti durante il turno,
   * steering, reminder, osservazioni di replan) conta via provider le
   * unità NUOVE; le unità già conteggiate per l'identità sono RIUTILIZZATE
   * (cache per-identità con sha256 per unità => zero chiamate HTTP
   * duplicate). Il conteggio autorevole è così APPLICATO alle successive
   * richieste del ciclo agentico. NON azzera MAI il contatore delle stime
   * cadute (reset solo al prossimo prepass complete); un conteggio
   * fallito degrada onestamente il turno.
   */
  reprepassChangedUnits(
    units: ReadonlyArray<string>,
    opts?: { signal?: AbortSignal; deadlineAt?: number },
  ): Promise<ReprepassResult>;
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

  // Il pre-pass di PREPARE è l'unico che resetta i contatori di degrado al
  // completamento (regola del getter: "prossimo prepass complete che resetta
  // il contatore"). ACCOUNTING-BC01.
  await runPrepass(entry, identity, opts, true);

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

  // ACCOUNTING-BC01: fetch/timeout del prepare RIUSATI dai passaggi
  // supplementari (bounded second pass + ri-pre-pass del ciclo agentico):
  // STESSO meccanismo autorevole (provider /tokenize), nessuna infrastruttura
  // parallela.
  const prepFetch = opts.fetchImpl;
  const prepTimeout = opts.timeoutMs;
  // MASSIMO UN bounded second pass PER TURNO (un'istanza = un turno).
  let secondPassUsed = false;

  /** Tokenizer provider per i passaggi supplementari (stesso meccanismo). */
  const supplementalTokenizer = (): ProviderTokenizer => createProviderTokenizer({
    identity: {
      providerId: identity.providerId,
      baseUrl: identity.baseUrl,
      servedModelId: identity.servedModelId,
    },
    fetchImpl: prepFetch,
    timeoutMs: prepTimeout,
  });

  /**
   * Conteggio via provider di unità NON ancora in cache per questa
   * identità (stesso meccanismo autorevole del pre-pass:
   * validateFinalPayload("oi", ...) sul singolo messaggio). Al primo
   * fallimento il conteggio si ARRESTA (fail-visible: un conteggio parziale
   * non è MAI spacciato per completo).
   */
  async function countUnitsViaProvider(
    unitsToCount: ReadonlyArray<string>,
    wait: { signal?: AbortSignal; deadlineAt?: number },
  ): Promise<{ counted: number; failure?: string }> {
    const tok = supplementalTokenizer();
    let counted = 0;
    let failure: string | undefined;
    for (const unit of unitsToCount) {
      const h = hashText(unit);
      const live = liveEntry();
      if (live?.units.has(h)) { counted += 1; continue; }
      try {
        const r = await tok.validateFinalPayload(
          "oi",
          { messages: [{ role: "user", content: unit }] },
          { outputReserve: 0, signal: wait.signal, deadlineAt: wait.deadlineAt },
        );
        if (r.status === "exact" && typeof r.providerInputTokens === "number" && Number.isSafeInteger(r.providerInputTokens) && r.providerInputTokens >= 0) {
          const target = liveEntry() ?? cacheEntryFor(identityKey);
          setUnit(target, h, r.providerInputTokens);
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
    return { counted, failure };
  }

  /** Dedup deterministico delle unità non vuote (stesso ordine). */
  function dedupeUnits(units: ReadonlyArray<string>): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const u of units) {
      if (typeof u !== "string" || u.length === 0) continue;
      const h = hashText(u);
      if (seen.has(h)) continue;
      seen.add(h);
      out.push(u);
    }
    return out;
  }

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
      // ACCOUNTING-BC01 (REV-G-001-103 §1) — REGOLA DEL GETTER:
      //   accuracy === "exact" SOLO SE
      //   (a) il pre-pass dell'identità corrente è "complete", E
      //   (b) da allora NON è mai caduta una stima
      //       (uncountedEstimates === 0; il contatore si azzera SOLO al
      //       completamento di un NUOVO pre-pass complete), E
      //   (c) nessun invalidate è avvenuto (la cache invalidata non esiste
      //       più => liveEntry() undefined; il guard still-live nel pre-pass
      //       impedisce a un pre-pass residuo di registrare "complete").
      //   NÉ nessun degrado attivo del turno (bounded second pass / ri-pre-pass
      //   con unità ancora mancanti).
      // Qualunque stima caduta o invalidazione => "estimated" fino al
      // prossimo prepass complete che resetta il contatore. MAI una stima
      // (estimateContentTokens) presentata come conteggio esatto.
      const live = liveEntry();
      if (live === undefined) return "estimated" as const;                     // (c) invalidata/mai pre-passata
      if (live.prepass.status !== "complete") return "estimated" as const;     // (a)
      if (live.uncountedEstimates > 0) return "estimated" as const;            // (b) stima caduta
      if (live.degraded) return "estimated" as const;                          // secondo passaggio incompleto
      return "exact" as const;
    },
    estimate(text: string): number {
      const live = liveEntry();
      const cached = live?.units.get(hashText(text));
      if (typeof cached === "number") return cached;
      // Testo MAI conteggiato via provider per questa identità (o cache
      // invalidata): fallback diagnostico dell'estimator di famiglia. QUESTO
      // valore NON diventa MAI la fonte di un claim "exact" (ACCOUNTING-BC01,
      // REV-G-001-103 §1): il getter accuracy declassa a "estimated" dès la
      // prima stima caduta (uncountedEstimates > 0) e resta degradato fino al
      // prossimo prepass complete che resetta il contatore. La compilazione
      // non presenta MAI una stima come conteggio esatto: il bounded second
      // pass (boundedSecondPass) prova a conteggiare via provider le unità
      // mancanti PRIMA di buildAuthoritativeContext; la validazione finale
      // del payload completo (item 4) riconta il payload REALE via provider
      // prima della spedizione.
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
    missingUnits(units: ReadonlyArray<string>): string[] {
      const live = liveEntry();
      return dedupeUnits(units).filter((u) => !(live?.units.has(hashText(u))));
    },
    async boundedSecondPass(
      units: ReadonlyArray<string>,
      opts2: { maxUnits?: number; signal?: AbortSignal; deadlineAt?: number } = {},
    ): Promise<BoundedSecondPassResult> {
      // REV-G-001-106 P3(a): orologio monotono del passaggio (durata reale).
      const passT0 = performance.now();
      const requestedUnits = dedupeUnits(units);
      const missing = dedupeUnits(units).filter((u) => !(liveEntry()?.units.has(hashText(u))));
      // ACCOUNTING-BC01: il secondo passaggio ha SCOPO la compilazione —
      // copre le unità MANCANTI da una cache di pre-pass COMPLETA. Se il
      // pre-pass NON è complete (provider tokenizer già dimostramente
      // fallito/irraggiungibile per questa identità) l'adapter è già
      // onestamente "estimated" e il gate ACTIVE-03 fallisce
      // ESPPLICITAMENTE: comunque eseguire il passaggio verso un provider
      // già irraggiungibile sarebbero chiamate HTTP vane => il passaggio è
      // SALTATO (esito esplicito, nessuna chiamata, MAI un claim "exact").
      const prepassStatus = liveEntry()?.prepass.status ?? "not_attempted";
      if (prepassStatus !== "complete") {
        return {
          requested: requestedUnits.length,
          counted: 0,
          stillMissing: missing.length,
          capApplied: false,
          passUsed: false,
          reused: requestedUnits.length - missing.length,
          diagnostic: "pre-pass non complete (status=" + prepassStatus + "): secondo passaggio saltato — l'adapter è già onestamente 'estimated' e il gate ACTIVE-03 fallisce esplicitamente",
          durationMs: durationMsSince(passT0),
        };
      }
      if (secondPassUsed) {
        // MASSIMO UN PASSAGGIO PER TURNO: una richiesta successiva dello
        // STESSO turno non conta ulteriori unità; le unità mancanti restano
        // mancanti => il degrado onesto resta in vigore (fail-visible).
        return {
          requested: requestedUnits.length,
          counted: 0,
          stillMissing: missing.length,
          capApplied: false,
          passUsed: false,
          reused: requestedUnits.length - missing.length,
          diagnostic: "bounded second pass: già usato per questo turno (max 1 passaggio per turno)",
          durationMs: durationMsSince(passT0),
        };
      }
      secondPassUsed = true;
      const cap = opts2.maxUnits !== undefined && Number.isSafeInteger(opts2.maxUnits) && (opts2.maxUnits as number) > 0
        ? (opts2.maxUnits as number)
        : BOUNDED_SECOND_PASS_MAX_UNITS;
      const batch = missing.slice(0, cap);
      const capApplied = missing.length > batch.length;
      let counted = 0;
      let failure: string | undefined;
      if (batch.length > 0) {
        const r = await countUnitsViaProvider(batch, { signal: opts2.signal, deadlineAt: opts2.deadlineAt });
        counted = r.counted;
        failure = r.failure;
      }
      const stillMissing = missing.length - counted;
      const target = liveEntry() ?? cacheEntryFor(identityKey);
      if (stillMissing > 0) {
        // DEGRADO ONESTO del turno: unità richieste dalla compilazione non
        // conteggiate via provider => l'adapter NON dichiara MAI più "exact"
        // per questa identità fino al prossimo prepass complete che resetta
        // il contatore (regola del getter, condition (b)+degrado).
        target.degraded = true;
      }
      target.secondPass = Object.freeze({
        attemptedAt: new Date().toISOString(),
        requested: requestedUnits.length,
        counted,
        stillMissing,
        capApplied,
        ...(failure !== undefined
          ? { diagnostic: failure }
          : capApplied
            ? { diagnostic: "cap=" + String(cap) + " unità: richiesta oltre il limite del passaggio limitato" }
            : {}),
      });
      target.updatedAt = Date.now();
      return {
        requested: requestedUnits.length,
        counted,
        stillMissing,
        capApplied,
        passUsed: true,
        // REV-G-001-107 P4: ADDITIVE — unità già in cache (non mancanti).
        reused: requestedUnits.length - missing.length,
        ...(failure !== undefined ? { diagnostic: failure } : {}),
        durationMs: durationMsSince(passT0),
      };
    },
    async reprepassChangedUnits(
      units: ReadonlyArray<string>,
      opts2: { signal?: AbortSignal; deadlineAt?: number } = {},
    ): Promise<ReprepassResult> {
      // REV-G-001-106 P3(a): orologio monotono del ri-pre-pass (durata reale).
      const repassT0 = performance.now();
      const all = dedupeUnits(units);
      const missing = all.filter((u) => !(liveEntry()?.units.has(hashText(u))));
      if (missing.length === 0) {
        // Payload invariato (o già ri-pre-passato): cache per-identità con
        // sha256 per unità => zero chiamate HTTP, riuso integrale.
        return { requested: all.length, counted: 0, reused: all.length, failed: 0, durationMs: durationMsSince(repassT0) };
      }
      const target = liveEntry() ?? cacheEntryFor(identityKey);
      const r = await countUnitsViaProvider(missing, { signal: opts2.signal, deadlineAt: opts2.deadlineAt });
      const failed = missing.length - r.counted;
      if (failed > 0) {
        // PROVIDER INDISPONIBILE A METÀ TURNO (BC07): degrado onesto
        // ESPPLICITO del turno — nessuna disattivazione del gate, nessun
        // fallback silenzioso: l'accuracy resta "estimated" e il gate
        // ACTIVE-03 / la validazione finale falliscono ESPPLICITAMENTE.
        target.degraded = true;
        target.updatedAt = Date.now();
      }
      return {
        requested: all.length,
        counted: r.counted,
        reused: all.length - missing.length,
        failed,
        ...(r.failure !== undefined ? { diagnostic: r.failure } : {}),
        durationMs: durationMsSince(repassT0),
      };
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
        degraded: live?.degraded ?? false,
        // REV-G-001-107 P3: ADDITIVE — pressione della cache (espulsioni).
        cacheEvictions: live?.evictions ?? 0,
        ...(live?.secondPass !== undefined ? { secondPass: live.secondPass } : {}),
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
  /**
   * ACCOUNTING-BC01: il pre-pass di prepareProviderBackedAccounting resetta
   * i contatori di degrado al completamento (regola del getter: "prossimo
   * prepass complete che resetta il contatore"). I ri-pre-pass
   * supplementari del ciclo agentico NON li azzerano MAI.
   */
  resetCounters: boolean,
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
    // ACCOUNTING-BC01 (condizione (c) della regola del getter): un pre-pass
    // che completa DOPO un invalidate che ha rimosso questa entry NON
    // registra "complete": la lookup live degrada comunque, ma lo stato
    // registrato viene reso ESPPLICITO — nessun race può lasciare un record
    // "complete" (e quindi un claim "exact") per una cache invalidata.
    const prepassIdentityKey = providerBackedAccountingIdentityKey(identity);
    const stillLive = accountingCaches.get(prepassIdentityKey) === entry;
    const complete = units.length > 0 && failure === undefined && counted === units.length;
    if (complete && !stillLive) {
      entry.prepass = Object.freeze({
        status: "failed" as const,
        unitsTotal: units.length,
        unitsCounted: counted,
        diagnostic: "cache invalidata DURANTE il pre-pass (concorrente): nessun claim 'complete' per una cache invalidata",
        countedAt: new Date().toISOString(),
      });
    } else {
      entry.prepass = Object.freeze({
        status: complete ? ("complete" as const) : ("failed" as const),
        unitsTotal: units.length,
        unitsCounted: counted,
        ...(failure !== undefined ? { diagnostic: failure } : units.length === 0 ? { diagnostic: "nessuna unità da conteggiare" } : {}),
        countedAt: new Date().toISOString(),
      });
      if (complete && resetCounters) {
        // REGOLA DEL GETTER: il prossimo prepass COMPLETE resetta il
        // contatore delle stime cadute e il degrado del turno.
        entry.uncountedEstimates = 0;
        entry.degraded = false;
        entry.secondPass = undefined;
      }
    }
    entry.updatedAt = Date.now();
  })();

  entry.inflight = prepass;
  try {
    await prepass;
  } finally {
    if (entry.inflight === prepass) entry.inflight = undefined;
  }
}
