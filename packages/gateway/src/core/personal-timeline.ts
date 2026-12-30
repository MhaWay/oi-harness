// OI-CONT-001 M01 — FUNDAMENTA DELLA PROIEZIONE GOVERNATA (read projection).
//
// La timeline personale unificata è una READ PROJECTION sugli store esistenti:
// NON è un secondo archivio autorevole. Ogni fatto resta autorevole nel suo
// store sorgente (sessioni, mission journal, presence event log, delivery
// ledger, memoria, collaboratori, scheduler). Questo modulo:
//   1. non scrive MAI negli store sorgente durante una consultazione;
//   2. è ricostruibile da zero dopo ogni riavvio (fold dei sorgenti con le
//      funzioni read-only esistenti: validateLine / validateEventLine /
//      foldEventLines — disciplina writer==fold==inspection);
//   3. è invalidabile: l'indice derivato (dataDir/timeline-index/) contiene
//      SOLO chiavi canoniche + sourceRef + visibilità (mai contenuti), è
//      cancellabile e ricostruito; al boot gli high-water sono SCARTATI;
//   4. rivaluta le autorizzazioni a OGNI lettura (nessuna cache di esiti);
//   5. non introduce dipendenze dal modello (fold read-only, zero provider);
//   6. il contenuto recuperato eredita la visibilità della sorgente, mai i
//      privilegi del lettore (la visibilità derivata NON amplifica quella
//      della sorgente; evidenza insufficiente => esclusione prudenziale).
//
// Seam pattern (OBBLIGATORIO): il modulo è composto SOLO tramite opzione
// esplicita (GatewayConfig.personalTimeline). ASSENTE => baseline
// byte-identica (nessun modulo composto, nessun file, nessun read extra).
// PRESENTE => additivo, reversibile, fail-closed.
//
// Nessuna dipendenza RAG/embedding (ALPHA2-K01 rinviato): zero dipendenze
// esterne, BM25 solo se già presente negli store sorgente.

import { createHash, createHmac, randomBytes, createCipheriv, createDecipheriv } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import type {
  Memory,
  MemoryVisibility,
  NotificationDelivery,
  DelegationAdmission,
  JournalLine,
  PresenceEvent,
  Session,
  SessionEntry,
} from "@o-harness/core";
import { atomicWrite } from "@o-harness/core";
import { decideGovernedMemoryVisibility } from "./memory-visibility.ts";

// ============================================================================
// 1. Dominii sorgente e rango fisso (tabella fissata UNA volta — mai
//    ricalcolata per-run; EVENT-CONTRACT §2)
// ============================================================================

export const TIMELINE_SOURCE_RANK = Object.freeze({
  presence: 1,
  journal: 2,
  session: 3,
  delivery: 4,
  memory: 5,
  collaborator: 6,
  scheduler: 7,
} as const);

export type TimelineSourceDomain = keyof typeof TIMELINE_SOURCE_RANK;

/** Tabella di mapping eventKind: UNIONA i kind esistenti SENZA rinominarli
 *  (la normalizzazione è una TABELLA di mapping, non un nuovo vocabolario
 *  autorevole — EVENT-CONTRACT §1). */
export const TIMELINE_EVENT_KIND_MAP = Object.freeze({
  presence: (kind: string) => "presence." + kind,
  journal: (kind: string) => "journal." + kind,
  session: (kind: string) => "session." + kind,
  delivery: (state: string) => "delivery." + state,
  memory: (_layer?: string) => "memory.record",
  collaborator: (state: string) => "delegation." + state,
  scheduler: (kind: string) => "scheduler." + kind,
} as const);

// ============================================================================
// 2. Modello normalizzato + stati di verifica (EVENT-CONTRACT §1/§1.1/§1.2)
// ============================================================================

export type VerificationState =
  | "authorized"
  | "invoking"
  | "effect_applied"
  | "effect_not_applied"
  | "effect_verified_applied"
  | "effect_verified_not_applied"
  | "unverified"
  | "effect_uncertain"
  | "to_reconcile"
  | "delivered"
  | "objective_met";

export interface VerificationEvidence {
  /** Le evidenze da cui deriva lo stato (provenienza obbligatoria). */
  readonly evidence: readonly string[];
  readonly state: VerificationState;
}

/** Rappresentazione testuale normativa (§1.2, sette righe; la distinzione
 *  applicazione/verifica/obiettivo/consegna resta obbligatoria). */
export type EffectRepresentation =
  | "Effetto applicato"
  | "Effetto non applicato"
  | "Applicazione verificata"
  | "Mancata applicazione verificata"
  | "Non verificato"
  | "Effetto incerto"
  | "Da riconciliare";

/** Evidenze indipendenti (tabella §1.1): nessuna sostituisce/traduce
 *  un'altra; il risultato adapter è una DICHIARAZIONE, non una verifica. */
export interface IndependentEvidence {
  dispatchAuthorized?: boolean;
  invocationRegistered?: boolean;
  adapterResult?: boolean;
  effectApplied?: boolean;
  conclusiveAttestation?: "applied" | "not_applied";
  deliveryConfirmed?: boolean;
  objectiveVerified?: boolean;
  contradictory?: boolean;
  insufficient?: boolean;
}

/** Matrice normativa di derivazione (§1.1): contraddittorie =>
 *  "to_reconcile" (mai la più favorevole); insufficienti => "unverified"
 *  (mai implicito); ogni stato riporta la provenienza. */
export function deriveVerificationState(e: IndependentEvidence): VerificationEvidence {
  if (e.contradictory === true) {
    return { state: "to_reconcile", evidence: ["evidenze contraddittorie"] };
  }
  if (e.objectiveVerified === true) {
    return { state: "objective_met", evidence: ["criteri dell'attività verificati (B-003)"] };
  }
  if (e.conclusiveAttestation === "applied") {
    return { state: "effect_verified_applied", evidence: ["riconciliazione conclusiva applied"] };
  }
  if (e.conclusiveAttestation === "not_applied") {
    return { state: "effect_verified_not_applied", evidence: ["riconciliazione conclusiva not_applied"] };
  }
  if (e.effectApplied === true) {
    return { state: "effect_applied", evidence: ["effect_settled con applied"] };
  }
  if (e.dispatchAuthorized === true) {
    return { state: "authorized", evidence: ["dispatch autorizzato"] };
  }
  if (e.invocationRegistered === true) {
    // Un'invocazione registrata NON dimostra l'effetto (N31): stato
    // "non verificato", mai "applicato".
    return { state: "unverified", evidence: ["invocazione registrata (non dimostra l'effetto)"] };
  }
  if (e.adapterResult === true) {
    return { state: "unverified", evidence: ["risultato adapter (dichiarazione dell'esecutore, non verifica)"] };
  }
  if (e.deliveryConfirmed === true) {
    // Una delivery confermata NON dimostra la correttezza dell'attività
    // comunicata (N32): "consegnata" ≠ "obiettivo soddisfatto".
    return { state: "delivered", evidence: ["delivery confermata (CF-D04) — non dimostra la correttezza dell'attività"] };
  }
  return { state: "unverified", evidence: ["evidenza insufficiente (solo intent)"] };
}

/** Matrice normativa di RAPPRESENTAZIONE (§1.2, sette righe, vincolante).
 *  Un'attestazione conclusiva not_applied NON produce MAI una
 *  rappresentazione di successo (N40). */
export function deriveEffectRepresentation(input: {
  effectSettled?: "applied" | "not_applied";
  conclusiveReconciliation?: "applied" | "not_applied";
  dispatchIsUncertain?: boolean;
  adapterResultOnly?: boolean;
  contradictory?: boolean;
}): { representation: EffectRepresentation; provenance: readonly string[] } {
  if (input.contradictory === true) {
    return { representation: "Da riconciliare", provenance: ["evidenze contraddittorie"] };
  }
  if (input.dispatchIsUncertain === true) {
    return { representation: "Effetto incerto", provenance: ["dispatchIsUncertain"] };
  }
  if (input.effectSettled === "applied") {
    return { representation: "Effetto applicato", provenance: ["effect_settled applied"] };
  }
  if (input.effectSettled === "not_applied") {
    return { representation: "Effetto non applicato", provenance: ["effect_settled not_applied"] };
  }
  if (input.conclusiveReconciliation === "applied") {
    return { representation: "Applicazione verificata", provenance: ["riconciliazione conclusiva applied"] };
  }
  if (input.conclusiveReconciliation === "not_applied") {
    // N40: MAI una rappresentazione di successo o una conferma di modifica
    // avvenuta.
    return { representation: "Mancata applicazione verificata", provenance: ["riconciliazione conclusiva not_applied"] };
  }
  if (input.adapterResultOnly === true) {
    return { representation: "Non verificato", provenance: ["risultato adapter senza attestazione"] };
  }
  return { representation: "Non verificato", provenance: ["evidenza insufficiente"] };
}

// ============================================================================
// 3. Chiave canonica deterministica (EVENT-CONTRACT §2)
// ============================================================================

export interface CanonKeyInput {
  occurredAt: number;
  sourceRank: number;
  /** seq nativo (numerico, zero-pad) OPPURE identità stabile lessicografica
   *  (store privi di contatore monotono). */
  seqSlot: string;
  eventId: string;
}

function padNum(v: number, width: number): string {
  const s = String(Math.trunc(Math.abs(v)));
  return (v < 0 ? "-" : "") + (s.length >= width ? s : "0".repeat(width - s.length) + s);
}

/** Serializzazione a larghezza fissa: il confronto LESSICOGRAFICO sulla
 *  stringa intera coincide con l'ordine totale (occurredAt, sourceRank,
 *  seq/identità, eventId). */
export function buildCanonKey(input: CanonKeyInput): string {
  return [padNum(input.occurredAt, 13), padNum(input.sourceRank, 2), input.seqSlot, input.eventId].join("|");
}

/** Confronto lessicografico sull'INTERA chiave (mai sul solo occurredAt —
 *  N26). */
export function compareCanonKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function numericSeqSlot(seq: number): string {
  return padNum(seq, 12);
}

// ============================================================================
// 4. TimelineItem — campi logici minimi (riusati/derivati, mai duplicati)
// ============================================================================

export interface TimelineItem {
  eventId: string;
  sourceRef: string;
  sourceDomain: TimelineSourceDomain;
  sourceRank: number;
  occurredAt: number;
  recordedAt: number;
  principalRef?: string;
  sessionRef?: string;
  channelRef?: string;
  readonly parentRef: readonly string[];
  correlationRef?: string;
  /** §6.1.1: CERTA solo se riverificabile nel sorgente; altrimenti il campo
   *  è ASSENTE e l'elemento resta marcato "non correlato". */
  originalMessageRef?: string;
  uncorrelated?: boolean;
  eventKind: string;
  visibility?: MemoryVisibility;
  effectState?: "applied" | "not_applied";
  effectClass?: "idempotent" | "non_idempotent" | "unknown";
  verification?: VerificationEvidence;
  canonKey: string;
  dedupKey?: string;
  contentHash?: string;
}

// ============================================================================
// 5. Visibilità DERIVATA per sorgente (BC01 — tabella normativa
//    AUTHORITY-AND-VISIBILITY §1.4)
// ============================================================================

export interface SourceVisibilityEvidence {
  principalRef?: string;
  sessionRef?: string;
  missionOwnerRef?: string;
  missionScopeRef?: string;
  authenticatedOrigin?: boolean;
  applicablePolicy?: boolean;
  authorizedRecipientRef?: string;
  originalVisibility?: MemoryVisibility;
  authorizedMissionRelation?: boolean;
  jobOwnerRef?: string;
  jobScopeRef?: string;
}

/** Derivazione PURA delle evidenze della sorgente: restituisce la
 *  visibilità della sorgente oppure undefined (evidenza insufficiente =>
 *  ESCLUSIONE PRUDENZIALE; mai allow di default). La visibilità derivata
 *  NON amplifica quella della sorgente e NON dipende dal lettore. */
export function deriveSourceVisibility(
  domain: TimelineSourceDomain,
  e: SourceVisibilityEvidence,
): MemoryVisibility | undefined {
  const pid = typeof e.principalRef === "string" ? e.principalRef.trim() : "";
  const sid = typeof e.sessionRef === "string" ? e.sessionRef.trim() : "";
  switch (domain) {
    case "session": {
      // M01-R04: NO fabricated ownership evidence — the scope of a session
      // entry IS the session identity itself (the authoritative evidence
      // comes from the store); the ownership/visibility check is
      // SERVER-SIDE at read time (the allow list admits ONLY the reader's
      // OWN core context session).
      if (sid.length === 0) return undefined;
      return { kind: "session", id: sid };
    }
    case "journal": {
      const owner = typeof e.missionOwnerRef === "string" ? e.missionOwnerRef.trim() : "";
      const scope = typeof e.missionScopeRef === "string" ? e.missionScopeRef.trim() : "";
      if (owner.length === 0 && scope.length === 0) return undefined;
      if (scope.length > 0) return { kind: "session", id: scope };
      return { kind: "personal", id: owner };
    }
    case "presence": {
      if (e.authenticatedOrigin !== true || e.applicablePolicy !== true) return undefined;
      if (pid.length > 0 && sid.length > 0) return { kind: "session", id: sid };
      if (pid.length > 0) return { kind: "personal", id: pid };
      return undefined;
    }
    case "delivery": {
      const rec = typeof e.authorizedRecipientRef === "string" ? e.authorizedRecipientRef.trim() : "";
      if (rec.length === 0) return undefined;
      if (sid.length > 0) return { kind: "session", id: sid };
      return { kind: "personal", id: rec };
    }
    case "memory": {
      // Visibilità originale RIUSATA tal quale; indeterminate resta esclusa
      // dall'auto-recall (ISO-BC04) — la lettura la esclude.
      return e.originalVisibility;
    }
    case "collaborator": {
      if (e.authorizedMissionRelation !== true) return undefined;
      if (sid.length > 0) return { kind: "session", id: sid };
      if (pid.length > 0) return { kind: "personal", id: pid };
      return undefined;
    }
    case "scheduler": {
      const owner = typeof e.jobOwnerRef === "string" ? e.jobOwnerRef.trim() : "";
      const scope = typeof e.jobScopeRef === "string" ? e.jobScopeRef.trim() : "";
      if (owner.length === 0 && scope.length === 0) return undefined;
      if (scope.length > 0) return { kind: "session", id: scope };
      return { kind: "personal", id: owner };
    }
    default:
      return undefined;
  }
}

// ============================================================================
// 6. Deduplicazione — REGOLA NORMATIVA a quattro righe (§6)
// ============================================================================

export interface DedupResult {
  items: TimelineItem[];
  conflicts: Array<{ identity: string; key: string; eventIds: readonly string[] }>;
}

/** Stessa identità + stessa chiave + stesso contenuto => deduplicazione;
 *  stessa identità + stessa chiave + contenuto diverso => conflitto
 *  esplicito (fail-closed: nessuna delle due versioni è esposta);
 *  stessa identità + chiavi diverse + contenuto identico => richieste
 *  distinte; principal differenti => nessuna deduplicazione trasversale.
 *  Il contentHash da solo NON identifica una richiesta. */
export function applyNormativeDedup(items: readonly TimelineItem[]): DedupResult {
  const out: TimelineItem[] = [];
  const conflicts: DedupResult["conflicts"] = [];
  const seenByKey = new Map<string, { contentHash?: string; item: TimelineItem }>();
  for (const it of items) {
    const identity = typeof it.principalRef === "string" ? it.principalRef : "";
    const key = typeof it.dedupKey === "string" && it.dedupKey.length > 0 ? it.dedupKey : it.eventId;
    const composite = identity + "\u0000" + key;
    const prev = seenByKey.get(composite);
    if (prev === undefined) {
      seenByKey.set(composite, { contentHash: it.contentHash, item: it });
      out.push(it);
      continue;
    }
    if (prev.contentHash === it.contentHash) continue; // deduplicazione
    conflicts.push({ identity, key, eventIds: [prev.item.eventId, it.eventId] });
    const idx = out.indexOf(prev.item);
    if (idx >= 0) out.splice(idx, 1); // conflitto esplicito: nessuna versione autorevole
    continue;
  }
  return { items: out, conflicts };
}// ============================================================================
// 7. Snapshot + fold normalizzato (fold read-only; ZERO scritture)
// ============================================================================

export interface SchedulerJobSnapshot {
  id: string;
  label: string;
  kind: string;
  createdAt: number;
  lastRunAt?: number;
  sessionId?: string;
  /** Proprietario del job (evidenza minima per la derivazione). */
  ownerRef?: string;
}

/** M01-R01: typed health state of a SINGLE source. The four states are
 *  DISTINCT: "ok" (records read), "empty" (the source exists and holds no
 *  records), "unavailable" (the read FAILED — absence of memory is NEVER
 *  confused with store unavailability), "corrupt" (records failed
 *  validation — the fold TRUNCATED at the corrupt record). */
export type TimelineSourceHealth = "ok" | "empty" | "unavailable" | "corrupt";

export interface TimelineSourceStatus {
  domain: TimelineSourceDomain;
  health: TimelineSourceHealth;
  /** Explicit indication of a PARTIAL window when applicable (a corrupt
   *  source truncates the fold: the window IS partial). */
  partialWindow?: boolean;
  /** Non-sensitive reason code — NEVER a path, a record content or an
   *  internal identifier (no confidential disclosure through markers). */
  reasonCode?: "corrupt_record" | "read_error" | "no_records" | "unavailable";
}

export interface TimelineSnapshot {
  sessionEntries?: ReadonlyArray<{ session: Session; entry: SessionEntry }>;
  journalLines?: ReadonlyArray<JournalLine>;
  presenceEvents?: ReadonlyArray<PresenceEvent>;
  deliveries?: ReadonlyArray<NotificationDelivery>;
  memories?: ReadonlyArray<Memory>;
  admissions?: ReadonlyArray<DelegationAdmission>;
  schedulerJobs?: ReadonlyArray<SchedulerJobSnapshot>;
  /** M01-R01: typed state of EVERY source the supplier actually reads.
   *  ABSENT => no state is asserted (module-level baseline). */
  sourceStatus?: ReadonlyArray<TimelineSourceStatus>;
  /** M01-R04: EXPLICIT declaration of the source domains the projection
   *  covers. A domain NOT listed is NOT read by this projection — the
   *  coverage is declared, never deduced from an empty result. */
  coveredDomains?: ReadonlyArray<TimelineSourceDomain>;
}

function stableHashString(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex");
}

function destinationPrincipal(destinationRef: string): string | undefined {
  if (typeof destinationRef !== "string") return undefined;
  const m = /^principal:(.+)$/.exec(destinationRef);
  return m ? m[1] : undefined;
}

function destinationSession(destinationRef: string): string | undefined {
  if (typeof destinationRef !== "string") return undefined;
  const m = /^session:(.+)$/.exec(destinationRef);
  return m ? m[1] : undefined;
}

/** Fold completo di uno snapshot: normalizzazione per sorgente (rango fisso,
 *  chiave canonica, visibilità derivata) + ordinamento canonico +
 *  deduplicazione normativa. FUNZIONE PURA e deterministica: stesso dataset
 *  => stessa sequenza (P2). */
export interface JournalExclusion {
  missionId: string;
  seq: number;
  reasonCode: "missing_authoritative_context" | "contradictory_attribution";
}

export function foldSnapshot(snapshot: TimelineSnapshot): { items: TimelineItem[]; conflicts: DedupResult["conflicts"]; journalExclusions: JournalExclusion[] } {
  const raw: TimelineItem[] = [];
  const journalExclusions: JournalExclusion[] = [];

  // --- Sessioni (seq LOCALE alla sessione; identità composita
  //     session:<sessionId>#<seq>) ---
  for (const { session, entry } of snapshot.sessionEntries ?? []) {
    const eventId = "session:" + session.id + "#" + entry.seq;
    const occurredAt = Number(entry.ts) || 0;
    // M01-R04: the session scope comes ONLY from the session identity
    // (store evidence) — the former synthetic "session-owner:" value was
    // NOT verified ownership evidence and is REMOVED.
    const visibility = deriveSourceVisibility("session", { sessionRef: session.id });
    raw.push({
      eventId,
      sourceRef: eventId,
      sourceDomain: "session",
      sourceRank: TIMELINE_SOURCE_RANK.session,
      occurredAt,
      recordedAt: occurredAt,
      sessionRef: session.id,
      parentRef: [],
      eventKind: TIMELINE_EVENT_KIND_MAP.session(entry.kind),
      visibility,
      canonKey: buildCanonKey({ occurredAt, sourceRank: TIMELINE_SOURCE_RANK.session, seqSlot: numericSeqSlot(entry.seq), eventId }),
      dedupKey: eventId,
      contentHash: stableHashString(JSON.stringify(entry.data ?? null)),
    });
  }

  // --- Mission journal (M01-R06: contesto autorevole della missione) ---
  // Il contesto autorevole di ogni missione è RICOSTRUITO dalla sua riga
  // "opened" (il record che stabilisce la missione — disciplina di
  // validazione del journal preservata: validateLine è l'unica regola).
  // Proprietario (principalId) e scope (sessionId) derivano DA LÌ, mai dai
  // campi della singola riga; NESSUNA attribuzione per semplice vicinanza
  // temporale. Evidenze incompatibili o insufficienti => esclusione
  // prudenziale + segnalazione interna (journalExclusions).
  const missionContext = new Map<string, { principalId?: string; sessionId?: string }>();
  for (const line of snapshot.journalLines ?? []) {
    if (line.kind !== "opened" || missionContext.has(line.missionId)) continue;
    const cp = (line.payload ?? {}) as Record<string, unknown>;
    const cpid = typeof cp.principalId === "string" ? cp.principalId.trim() : "";
    const csid = typeof cp.sessionId === "string" ? cp.sessionId.trim() : "";
    missionContext.set(line.missionId, {
      principalId: cpid.length > 0 ? cpid : undefined,
      sessionId: csid.length > 0 ? csid : undefined,
    });
  }
  // M01-BC09: la verifica di coerenza dell'attribuzione PRECEDE OGNI
  // derivazione cross-riga. La scansione preliminare delle righe
  // effect_settled (che popolava settledDispatchKeys PRIMA delle
  // verifiche) consentiva a una riga di settlement successivamente
  // ESCLUSA (contesto autorevole mancante o attribuzione
  // contraddittoria) o PRIVA DI EVIDENZA VALIDA di influenzare
  // indirettamente lo stato di un effetto autorizzato: un
  // dispatch_intent della stessa missione poteva apparire "settled"
  // (perdendo effect_uncertain) sulla sola forza di una riga che il
  // fold scarterebbe comunque. DISCIPLINA: il verdetto di esclusione è
  // calcolato UNA SOLA VOLTA (stessa regola, stesso ordine) e le
  // chiavi dispatch settleate sono raccolte SOLO dalle righe
  // effect_settled AMMESSE con evidenza valida (effectState
  // applied|not_applied). Fail-closed: esclusione prudenziale con
  // reasonCode interno (journalExclusions — mai nella risposta
  // pubblica); un'incertezza non è MAI levigata da evidenze scartate.
  const journalLineKey = (line: JournalLine): string => line.missionId + "#" + line.seq;
  const excludedJournalLines = new Set<string>();
  for (const line of snapshot.journalLines ?? []) {
    const key = journalLineKey(line);
    // (a) missione di appartenenza + proprietario autorevole.
    const ctx = missionContext.get(line.missionId);
    if (ctx === undefined) {
      excludedJournalLines.add(key);
      journalExclusions.push({ missionId: line.missionId, seq: line.seq, reasonCode: "missing_authoritative_context" });
      continue;
    }
    // (b) verifica incompatibilità con le evidenze locali: i campi di
    //     attribuzione della riga NON devono contraddire il contesto
    //     autorevole della missione.
    const payload = (line.payload ?? {}) as Record<string, unknown>;
    const localPid = typeof payload.principalId === "string" ? payload.principalId.trim() : "";
    const localSid = typeof payload.sessionId === "string" ? payload.sessionId.trim() : "";
    if ((localPid.length > 0 && ctx.principalId !== undefined && localPid !== ctx.principalId)
      || (localSid.length > 0 && ctx.sessionId !== undefined && localSid !== ctx.sessionId)) {
      excludedJournalLines.add(key);
      journalExclusions.push({ missionId: line.missionId, seq: line.seq, reasonCode: "contradictory_attribution" });
    }
  }
  // Chiavi dispatch settleate per missione (B002-R05: un intent NON
  // settled è un effetto INCERTO — predicato condiviso writer==fold).
  // M01-BC09: populate SOLO da effect_settled AMMESSE (mai escluse) e
  // con evidenza di esito valida: una riga di settlement esclusa,
  // contraddittoria o priva di evidenza NON settlea alcun intento.
  const settledDispatchKeys = new Map<string, Set<string>>();
  for (const line of snapshot.journalLines ?? []) {
    if (line.kind !== "effect_settled") continue;
    if (excludedJournalLines.has(journalLineKey(line))) continue; // BC09
    const p = (line.payload ?? {}) as Record<string, unknown>;
    if (typeof p.dispatchKey !== "string" || p.dispatchKey.length === 0) continue;
    if (p.effectState !== "applied" && p.effectState !== "not_applied") continue; // BC09: senza evidenza valida non settlea
    let set = settledDispatchKeys.get(line.missionId);
    if (set === undefined) { set = new Set(); settledDispatchKeys.set(line.missionId, set); }
    set.add(p.dispatchKey);
  }
  for (const line of snapshot.journalLines ?? []) {
    const eventId = "journal:" + line.missionId + "#" + line.seq;
    const occurredAt = Number(line.ts) || 0;
    const payload = (line.payload ?? {}) as Record<string, unknown>;
    // (a)+(b) M01-BC09: verdetto di esclusione GIA calcolato (regola
    // unica — nessuna seconda interpretazione della stessa riga).
    if (excludedJournalLines.has(journalLineKey(line))) continue;
    // (c) scope applicabile + decisione di visibilità (tabella normativa).
    // M01-BC09: le righe ammesse hanno SEMPRE un contesto autorevole
    // (il verdetto di esclusione le garantisce — una riga senza
    // contesto è già stata esclusa sopra).
    const ctx = missionContext.get(line.missionId)!;
    const owner = ctx.principalId;
    const scope = ctx.sessionId;
    const visibility = deriveSourceVisibility("journal", { missionOwnerRef: owner, missionScopeRef: scope });
    const effectState = line.kind === "effect_settled"
      && (payload.effectState === "applied" || payload.effectState === "not_applied")
      ? (payload.effectState as "applied" | "not_applied")
      : undefined;
    const effectClass = payload.effectClass === "idempotent" || payload.effectClass === "non_idempotent" || payload.effectClass === "unknown"
      ? (payload.effectClass as TimelineItem["effectClass"])
      : undefined;
    // (d) semantica di rappresentazione (additiva, per riga).
    let verification: VerificationEvidence | undefined;
    const dk = typeof payload.dispatchKey === "string" && payload.dispatchKey.length > 0 ? payload.dispatchKey : undefined;
    if (line.kind === "effect_settled" && effectState !== undefined) {
      verification = {
        state: effectState === "applied" ? "effect_applied" : "effect_not_applied",
        evidence: ["effect_settled " + effectState],
      };
    } else if (line.kind === "reconciled" && payload.action === "attest_effect"
      && (payload.outcome === "applied" || payload.outcome === "not_applied")) {
      const outcome = payload.outcome as "applied" | "not_applied";
      verification = {
        state: outcome === "applied" ? "effect_verified_applied" : "effect_verified_not_applied",
        evidence: ["riconciliazione conclusiva " + outcome],
      };
    } else if (line.kind === "dispatch_intent" && dk !== undefined) {
      const settled = settledDispatchKeys.get(line.missionId)?.has(dk) ?? false;
      if (!settled) {
        verification = { state: "effect_uncertain", evidence: ["dispatch intent non settled — B002-R05: unsettled = incerto"] };
      }
    }
    raw.push({
      eventId,
      sourceRef: eventId,
      sourceDomain: "journal",
      sourceRank: TIMELINE_SOURCE_RANK.journal,
      occurredAt,
      recordedAt: occurredAt,
      sessionRef: scope,
      principalRef: owner,
      parentRef: typeof payload.parentRef === "string" ? [payload.parentRef] : [],
      correlationRef: typeof payload.correlationRef === "string" ? payload.correlationRef : undefined,
      eventKind: TIMELINE_EVENT_KIND_MAP.journal(line.kind),
      visibility,
      effectState,
      effectClass,
      verification,
      canonKey: buildCanonKey({ occurredAt, sourceRank: TIMELINE_SOURCE_RANK.journal, seqSlot: numericSeqSlot(line.seq), eventId }),
      dedupKey: eventId,
      contentHash: stableHashString(JSON.stringify(payload)),
    });
  }

  // --- Presence event log (identità EI-12/EI-13 runtime-stamped) ---
  for (const ev of snapshot.presenceEvents ?? []) {
    const payload = (ev.payload ?? {}) as Record<string, unknown>;
    const occurredAt = Number(payload.occurredAt) || ev.recordedAt;
    const originPid = typeof ev.origin?.principalId === "string" ? ev.origin.principalId : undefined;
    const originSid = typeof payload.sessionId === "string" ? payload.sessionId : undefined;
    const visibility = deriveSourceVisibility("presence", {
      principalRef: originPid,
      sessionRef: originSid,
      authenticatedOrigin: true, // il log autorizza solo provenienza autenticata (runtime-stamped)
      applicablePolicy: ev.governed === true || originPid !== undefined,
    });
    const eventId = "presence:" + ev.eventId;
    raw.push({
      eventId,
      sourceRef: eventId,
      sourceDomain: "presence",
      sourceRank: TIMELINE_SOURCE_RANK.presence,
      occurredAt,
      recordedAt: ev.recordedAt,
      principalRef: originPid,
      sessionRef: originSid,
      parentRef: Array.isArray(ev.causedBy) ? [...ev.causedBy] : [],
      correlationRef: typeof ev.dedupKey === "string" ? ev.dedupKey : undefined,
      eventKind: TIMELINE_EVENT_KIND_MAP.presence(ev.kind),
      visibility,
      canonKey: buildCanonKey({ occurredAt, sourceRank: TIMELINE_SOURCE_RANK.presence, seqSlot: numericSeqSlot(ev.seq), eventId }),
      dedupKey: ev.dedupKey,
      contentHash: stableHashString(JSON.stringify(ev.payload ?? {})),
    });
  }

  // --- Delivery ledger (NESSUN contatore monotono: il slot seq usa
  //     l'identità stabile deliveryId — ordinamento lessicografico) ---
  for (const d of snapshot.deliveries ?? []) {
    const occurredAt = Number(d.sentAt ?? d.ackAt ?? d.createdAt) || 0;
    const eventId = "delivery:" + d.deliveryId;
    raw.push({
      eventId,
      sourceRef: eventId,
      sourceDomain: "delivery",
      sourceRank: TIMELINE_SOURCE_RANK.delivery,
      occurredAt,
      recordedAt: Number(d.updatedAt) || occurredAt,
      sessionRef: destinationSession(d.destinationRef),
      parentRef: [d.sourceEventId, d.missionId].filter((x): x is string => typeof x === "string" && x.length > 0),
      correlationRef: d.sourceEventId,
      eventKind: TIMELINE_EVENT_KIND_MAP.delivery(d.state),
      visibility: deriveSourceVisibility("delivery", {
        authorizedRecipientRef: destinationPrincipal(d.destinationRef),
        sessionRef: destinationSession(d.destinationRef),
      }),
      canonKey: buildCanonKey({ occurredAt, sourceRank: TIMELINE_SOURCE_RANK.delivery, seqSlot: d.deliveryId, eventId }),
      dedupKey: d.deliveryId,
      contentHash: stableHashString(JSON.stringify({ state: d.state, destinationRef: d.destinationRef })),
    });
  }

  // --- Memoria semantica (la timeline la LEGGE; visibilità originale
  //     RIUSATA tal quale) ---
  for (const m of snapshot.memories ?? []) {
    const occurredAt = Number((m as { createdAt?: unknown }).createdAt) || 0;
    const eventId = "memory:" + m.id;
    raw.push({
      eventId,
      sourceRef: eventId,
      sourceDomain: "memory",
      sourceRank: TIMELINE_SOURCE_RANK.memory,
      occurredAt,
      recordedAt: occurredAt,
      parentRef: [],
      eventKind: TIMELINE_EVENT_KIND_MAP.memory((m as { layer?: string }).layer),
      visibility: m.visibility,
      canonKey: buildCanonKey({ occurredAt, sourceRank: TIMELINE_SOURCE_RANK.memory, seqSlot: m.id, eventId }),
      dedupKey: m.id,
      contentHash: stableHashString(String((m as { text?: unknown }).text ?? "")),
    });
  }

  // --- Collaboratori (DelegationAdmission: identità idempotente CF-D01) ---
  for (const a of snapshot.admissions ?? []) {
    const occurredAt = Number(a.createdAt) || 0;
    const eventId = "collaborator:" + a.admissionId;
    raw.push({
      eventId,
      sourceRef: eventId,
      sourceDomain: "collaborator",
      sourceRank: TIMELINE_SOURCE_RANK.collaborator,
      occurredAt,
      recordedAt: Number(a.updatedAt) || occurredAt,
      principalRef: a.principalId,
      sessionRef: (a.missionRef as { sessionId?: string } | undefined)?.sessionId,
      parentRef: [a.missionId].filter((x): x is string => typeof x === "string" && x.length > 0),
      correlationRef: a.admissionId,
      eventKind: TIMELINE_EVENT_KIND_MAP.collaborator(a.state),
      visibility: deriveSourceVisibility("collaborator", {
        principalRef: a.principalId,
        sessionRef: (a.missionRef as { sessionId?: string } | undefined)?.sessionId,
        authorizedMissionRelation: typeof a.missionId === "string" && a.missionId.length > 0,
      }),
      canonKey: buildCanonKey({ occurredAt, sourceRank: TIMELINE_SOURCE_RANK.collaborator, seqSlot: a.admissionId, eventId }),
      dedupKey: a.idempotencyKey,
      contentHash: a.contentHash,
    });
  }

  // --- Scheduler (proprietario e ambito del job) ---
  for (const j of snapshot.schedulerJobs ?? []) {
    const occurredAt = Number(j.createdAt) || 0;
    const eventId = "scheduler:" + j.id;
    raw.push({
      eventId,
      sourceRef: eventId,
      sourceDomain: "scheduler",
      sourceRank: TIMELINE_SOURCE_RANK.scheduler,
      occurredAt,
      recordedAt: Number(j.lastRunAt) || occurredAt,
      sessionRef: j.sessionId,
      parentRef: [],
      eventKind: TIMELINE_EVENT_KIND_MAP.scheduler(j.kind),
      visibility: deriveSourceVisibility("scheduler", { jobOwnerRef: j.ownerRef, jobScopeRef: j.sessionId }),
      canonKey: buildCanonKey({ occurredAt, sourceRank: TIMELINE_SOURCE_RANK.scheduler, seqSlot: j.id, eventId }),
      dedupKey: j.id,
      contentHash: stableHashString(JSON.stringify({ label: j.label, kind: j.kind })),
    });
  }

  raw.sort((a, b) => compareCanonKeys(a.canonKey, b.canonKey));
  const dedup = applyNormativeDedup(raw);
  return { items: dedup.items, conflicts: dedup.conflicts, journalExclusions };
}

// ============================================================================
// 8. originalMessageRef — identità del messaggio originario (§6.1.1)
// ============================================================================

export interface OriginalMessageSource {
  sessionExists(sessionId: string): boolean;
  /** Identità di incarnazione della sessione (es. createdAt): cambia se la
   *  sessione è cancellata e ricreata con lo stesso id (CONT-IMP-01). */
  incarnationOf(sessionId: string): string | undefined;
  entryAt(sessionId: string, seq: number): { ts: number; kind: string } | undefined;
}

export interface OriginalMessageRefResolution {
  correlated: boolean;
  /** Forma "session:<sessionId>#<seq>" — solo se CERTA. */
  ref?: string;
  reason?: string;
}

/** Risoluzione CERTA: la forma è session:<sessionId>#<seq> (identità
 *  autorevole della session entry). REGOLA (CONT-IMP-01): la semplice
 *  esistenza della coppia sessionId+seq NON basta dopo cancellazione e
 *  ricreazione — serve l'evidenza stabile dell'incarnazione. In assenza =>
 *  "non correlato" (mai link fabbricato; vietata l'inferenza da similarità
 *  testuale, ordine di arrivo o vicinanza temporale). */
export function resolveOriginalMessageRef(
  input: { sessionId: string; seq: number; incarnationAtAcquisition: number },
  source: OriginalMessageSource,
): OriginalMessageRefResolution {
  const sid = typeof input.sessionId === "string" ? input.sessionId.trim() : "";
  if (sid.length === 0 || !Number.isInteger(input.seq) || input.seq < 1) {
    return { correlated: false, reason: "riferimento incompleto (sessionId/seq mancanti)" };
  }
  if (!source.sessionExists(sid)) {
    return { correlated: false, reason: "sessione non più esistente nel sorgente — non correlato" };
  }
  const incarnation = source.incarnationOf(sid);
  if (incarnation === undefined) {
    return { correlated: false, reason: "incarnazione della sessione non verificabile — non correlato" };
  }
  if (incarnation !== String(input.incarnationAtAcquisition)) {
    return { correlated: false, reason: "incarnazione della sessione cambiata (identità riciclata) — non correlato" };
  }
  const entry = source.entryAt(sid, input.seq);
  if (entry === undefined) {
    return { correlated: false, reason: "entry originaria non più riverificabile nel sorgente — non correlato" };
  }
  return { correlated: true, ref: "session:" + sid + "#" + input.seq };
}

// ============================================================================
// 9. Paginazione con cursori (EVENT-CONTRACT §4)
// ============================================================================

function isCanonKeyShape(s: string): boolean {
  if (!/^\d{13}\|\d{1,2}\|/.test(s)) return false;
  return s.split("|").length >= 4;
}

export const TIMELINE_LIMIT_MIN = 1;
export const TIMELINE_LIMIT_MAX = 500; // pattern esistente (chat.history 1..500)

// ============================================================================
// 9.1 M01-R05 — Chiave cursori PERSISTENTE (per installazione) + token opaco
// ============================================================================

/** Chiave cursori DEDICATA alla protezione dei cursori (MAI riutilizzo
 *  diretto di token amministrativi o device). Conservazione locale protetta:
 *  directory 0o700 + atomicWrite (tmp+rename, stesso pattern dei restanti
 *  store) su <keyDir>/cursor-key.json con mode 0o600. La chiave NON è mai
 *  scritta negli store autorevoli durante una consultazione: si inizializza
 *  solo nel ciclo di composizione del servizio abilitato. Chiave persa o
 *  corrotta => nuova chiave => i cursori precedenti sono INVALIDATI
 *  ESPLICITAMENTE (i token non si decifrano più => RIFIUTO). Un cursore di
 *  un'ALTRA installazione (chiave diversa) non è MAI accettato. */
export const CURSOR_KEY_FILE = "cursor-key.json";

export function loadOrCreateCursorKey(keyDir: string): Buffer {
  mkdirSync(keyDir, { recursive: true, mode: 0o700 });
  const file = join(keyDir, CURSOR_KEY_FILE);
  if (existsSync(file)) {
    try {
      const doc = JSON.parse(readFileSync(file, "utf8")) as { schemaVersion?: unknown; key?: unknown };
      if (doc.schemaVersion === 1 && typeof doc.key === "string" && /^[0-9a-f]{64}$/.test(doc.key)) {
        return Buffer.from(doc.key, "hex");
      }
    } catch { /* chiave corrotta => invalidazione esplicita: nuova chiave */ }
  }
  const key = randomBytes(32);
  atomicWrite(file, JSON.stringify({ schemaVersion: 1, key: key.toString("hex") }), 0o600);
  return key;
}

/** Corpo di un cursore (ciò che il token protegge). */
export interface CursorBody {
  afterCanonKey: string;
  direction: "forward" | "backward";
  limit: number;
  mode: TimelineQueryMode;
  contextBinding: string;
}

/** Token OPACO: AES-256-GCM sul corpo del cursore con la chiave
 *  persistente. Formato "tc1.<iv>.<tag>.<ct>" (base64url). La firma
 *  garantisce integrità; il token garantisce ANCHE la riservatezza dei
 *  riferimenti: afterCanonKey (e quindi eventId/seq interni) NON compare
 *  MAI nella serializzazione pubblica. Token manomatto o di un'altra
 *  installazione => la decifratura FALLISCE => RIFIUTO esplicito. */
export function sealCursorToken(key: Buffer, body: CursorBody): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(JSON.stringify(body), "utf8"), cipher.final()]);
  return "tc1." + iv.toString("base64url") + "." + cipher.getAuthTag().toString("base64url") + "." + ct.toString("base64url");
}

export function openCursorToken(key: Buffer, token: string): CursorBody | undefined {
  const parts = token.split(".");
  if (parts.length !== 4 || parts[0] !== "tc1") return undefined;
  try {
    const iv = Buffer.from(parts[1], "base64url");
    const tag = Buffer.from(parts[2], "base64url");
    const ct = Buffer.from(parts[3], "base64url");
    if (iv.length !== 12 || tag.length !== 16) return undefined;
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    const pt = Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
    const body = JSON.parse(pt) as CursorBody;
    if (typeof body.afterCanonKey !== "string" || !isCanonKeyShape(body.afterCanonKey)) return undefined;
    if (body.direction !== "forward" && body.direction !== "backward") return undefined;
    if (!Number.isInteger(body.limit) || body.limit < TIMELINE_LIMIT_MIN || body.limit > TIMELINE_LIMIT_MAX) return undefined;
    // La modalità incremental resta DISATTIVATA anche dentro un token.
    if (body.mode !== "historical") return undefined;
    if (typeof body.contextBinding !== "string" || body.contextBinding.length === 0) return undefined;
    return body;
  } catch {
    return undefined; // manomisso o installazione diversa => RIFIUTO
  }
}

export type TimelineQueryMode = "historical" | "incremental";

/** Cursore OPACO: serializzazione deterministica dell'INTERA chiave
 *  canonica (mai un offset numerico, mai il solo timestamp). */
export interface TimelineCursor {
  afterCanonKey: string;
  direction: "forward" | "backward";
  limit: number;
  mode: TimelineQueryMode;
  /** Legame integro e verificabile al contesto autorizzato + filtri. */
  contextBinding: string;
  /** M01-R02: server-side integrity — HMAC-SHA256 over the cursor body,
   *  keyed by the installation cursor key (M01-R05: persistent) or, for
   *  module-level compositions WITHOUT a key dir, by a PER-INSTANCE secret.
   *  A tampered OR incomplete cursor is REFUSED (never silently
   *  reinterpreted). */
  signature?: string;
  /** M01-R05: token OPACO pubblico (AES-256-GCM sulla chiave persistente).
   *  La proiezione pubblica espone SOLO questo campo: afterCanonKey e gli
   *  altri riferimenti interni NON compaiono MAI nella serializzazione
   *  pubblica. */
  token?: string;
}

export interface TimelineFilters {
  sessionRef?: string;
  eventKind?: string;
  from?: number;
  to?: number;
}

/** Binding del cursore al contesto: hash stabile di (principal, sessione,
 *  filtri). Un cursore presentato con contesto/filtri DIVERSI viene
 *  RIFIUTATO esplicitamente (mai riinterpretazione — N27). */
export function computeCursorContextBinding(input: {
  principalId: string;
  sessionId?: string;
  filters?: TimelineFilters;
  /** M01-R02: the mode and the direction are BOUND to the cursor context —
   *  a historical cursor is NEVER reinterpreted under another mode or
   *  direction (the binding covers ALL of them). */
  mode?: TimelineQueryMode;
  direction?: "forward" | "backward";
}): string {
  return stableHashString(JSON.stringify({
    p: input.principalId,
    s: input.sessionId ?? null,
    f: input.filters ?? null,
    m: input.mode ?? "historical",
    d: input.direction ?? "forward",
  }));
}

export class TimelineCursorError extends Error {
  constructor(message: string) { super(message); this.name = "TimelineCursorError"; }
}

/** Forma di una chiave canonica: occurredAt (13 cifre) | sourceRank |
 *  seqSlot | eventId. Un cursore deve portarne UNA intera — mai frammenti. */
/** Input cursore VALIDATO strutturalmente (M01-R02). */
export interface TimelineCursorInput {
  afterCanonKey?: string;
  direction: "forward" | "backward";
  limit?: number;
  mode: TimelineQueryMode;
  contextBinding?: string;
  signature?: string;
  /** M01-R05: forma OPACA a token (continuazione persistente tra i
   *  riavvii: il corpo è protetto da AES-256-GCM con la chiave
   *  dell'installazione). */
  token?: string;
}

/** Validazione STRUTTURALE INTEGRALE del cursore in ingresso (M01-R02):
 *  - PRIMA richiesta (senza afterCanonKey): nessun binding richiesto; i
 *    campi presenti sono validati (limit intero 1..500, direction/mode
 *    enum, afterCanonKey a forma di chiave canonica intera);
 *  - CONTINUAZIONE (afterCanonKey presente): il cursore deve essere
 *    COMPLETO (direction, mode, limit, contextBinding, signature tutti
 *    presenti) — un cursore incompleto è RIFIUTATO, mai rigenerato in
 *    silenzio; la modalità "incremental" è DISATTIVATA su questa
 *    superficie fino al milestone dedicato (rifiuto ESPLICITO, mai
 *    reinterpretazione silenziosa come paginazione storica). */
export function validateTimelineCursorInput(cursor: unknown): TimelineCursorInput {
  if (cursor === undefined || cursor === null) {
    return { direction: "forward", mode: "historical" };
  }
  if (typeof cursor !== "object" || Array.isArray(cursor)) {
    throw new TimelineCursorError("cursor: oggetto strutturato atteso — RIFIUTO (mai riinterpretazione)");
  }
  const c = cursor as Record<string, unknown>;
  // M01-R05: forma OPACA a token — il corpo (direzione/limite/modalità/
  // binding) è protetto dalla chiave dell'installazione e viene validato
  // integralmente alla decifratura (openCursorToken).
  if (c.token !== undefined) {
    if (typeof c.token !== "string" || c.token.length === 0) {
      throw new TimelineCursorError("cursor.token: stringa non vuota attesa — RIFIUTO");
    }
    return { token: c.token, direction: "forward", mode: "historical" };
  }
  const out: TimelineCursorInput = { direction: "forward", mode: "historical" };
  if (c.afterCanonKey !== undefined) {
    if (typeof c.afterCanonKey !== "string" || c.afterCanonKey.length === 0 || !isCanonKeyShape(c.afterCanonKey)) {
      throw new TimelineCursorError("cursor.afterCanonKey: chiave canonica opaco intera atteso — RIFIUTO");
    }
    out.afterCanonKey = c.afterCanonKey;
  }
  if (c.direction !== undefined) {
    if (c.direction !== "forward" && c.direction !== "backward") {
      throw new TimelineCursorError("cursor.direction: 'forward'|'backward' atteso — RIFIUTO");
    }
    out.direction = c.direction;
  }
  if (c.mode !== undefined) {
    if (c.mode !== "historical" && c.mode !== "incremental") {
      throw new TimelineCursorError("cursor.mode: 'historical' atteso — RIFIUTO");
    }
    if (c.mode === "incremental") {
      throw new TimelineCursorError("cursor.mode 'incremental' DISATTIVATO sulla superficie governata (la sincronizzazione incrementale è un milestone successivo) — rifiuto esplicito, mai reinterpretazione silenziosa come paginazione storica");
    }
    out.mode = c.mode;
  }
  if (c.limit !== undefined) {
    if (typeof c.limit !== "number" || !Number.isInteger(c.limit) || c.limit < TIMELINE_LIMIT_MIN || c.limit > TIMELINE_LIMIT_MAX) {
      throw new TimelineCursorError("cursor.limit: intero in [" + TIMELINE_LIMIT_MIN + ".." + TIMELINE_LIMIT_MAX + "] atteso — RIFIUTO");
    }
    out.limit = c.limit;
  }
  if (c.contextBinding !== undefined) {
    if (typeof c.contextBinding !== "string" || c.contextBinding.length === 0) {
      throw new TimelineCursorError("cursor.contextBinding: stringa attesa — RIFIUTO");
    }
    out.contextBinding = c.contextBinding;
  }
  if (c.signature !== undefined) {
    if (typeof c.signature !== "string" || c.signature.length === 0) {
      throw new TimelineCursorError("cursor.signature: stringa attesa — RIFIUTO");
    }
    out.signature = c.signature;
  }
  // CONTINUAZIONE: il cursore deve essere COMPLETO (ogni campo obbligatorio).
  if (out.afterCanonKey !== undefined) {
    if (c.direction === undefined) {
      throw new TimelineCursorError("cursore di continuazione INCOMPLETO (direction mancante) — RIFIUTO (mai rigenerazione silenziosa)");
    }
    if (c.mode === undefined) {
      throw new TimelineCursorError("cursore di continuazione INCOMPLETO (mode mancante) — RIFIUTO (mai rigenerazione silenziosa)");
    }
    if (c.limit === undefined) {
      throw new TimelineCursorError("cursore di continuazione INCOMPLETO (limit mancante) — RIFIUTO (mai rigenerazione silenziosa)");
    }
    if (typeof c.contextBinding !== "string") {
      throw new TimelineCursorError("cursore di continuazione INCOMPLETO (contextBinding mancante) — RIFIUTO (mai rigenerazione silenziosa)");
    }
    if (typeof c.signature !== "string") {
      throw new TimelineCursorError("cursore di continuazione INCOMPLETO (signature mancante) — RIFIUTO (mai rigenerazione silenziosa)");
    }
  }
  return out;
}

/** Validazione strutturale dei filtri (M01-R02). */
export function validateTimelineFiltersInput(filters: unknown): TimelineFilters | undefined {
  if (filters === undefined || filters === null) return undefined;
  if (typeof filters !== "object" || Array.isArray(filters)) {
    throw new TimelineCursorError("filters: oggetto strutturato atteso — RIFIUTO");
  }
  const f = filters as Record<string, unknown>;
  const out: TimelineFilters = {};
  if (f.sessionRef !== undefined) {
    if (typeof f.sessionRef !== "string" || f.sessionRef.length === 0) {
      throw new TimelineCursorError("filters.sessionRef: stringa non vuota attesa — RIFIUTO");
    }
    out.sessionRef = f.sessionRef;
  }
  if (f.eventKind !== undefined) {
    if (typeof f.eventKind !== "string" || f.eventKind.length === 0) {
      throw new TimelineCursorError("filters.eventKind: stringa non vuota attesa — RIFIUTO");
    }
    out.eventKind = f.eventKind;
  }
  if (f.from !== undefined) {
    if (typeof f.from !== "number" || !Number.isFinite(f.from)) {
      throw new TimelineCursorError("filters.from: numero finito atteso — RIFIUTO");
    }
    out.from = f.from;
  }
  if (f.to !== undefined) {
    if (typeof f.to !== "number" || !Number.isFinite(f.to)) {
      throw new TimelineCursorError("filters.to: numero finito atteso — RIFIUTO");
    }
    out.to = f.to;
  }
  return out;
}

/** M01-R02: il confine RPC parses i parametri STRUTTURALMENTE (mai cast
 *  opachi): parametri malformati sono RIFIUTATI prima di ogni fold. */
export function parseTimelineReadRequest(p: unknown): { cursor?: TimelineCursorInput; filters?: TimelineFilters } {
  if (p === undefined || p === null) return {};
  if (typeof p !== "object" || Array.isArray(p)) {
    throw new TimelineCursorError("timeline.query params: oggetto strutturato atteso — RIFIUTO");
  }
  const params = p as Record<string, unknown>;
  return {
    cursor: validateTimelineCursorInput(params.cursor),
    filters: validateTimelineFiltersInput(params.filters),
  };
}

/** Finestra canonica: confronto LESSICOGRAFICO sulla chiave intera con
 *  confine STRETTAMENTE ESCLUSIVO (l'ultimo elemento restituito è escluso
 *  dalla finestra successiva: nessun duplicato, nessun perso — P12/N26).
 *  Le modalità historical/incremental NON si mischiano nello stesso cursore
 *  (mode è esplicito). */
export function paginateCanonically(
  items: readonly TimelineItem[],
  cursor: { afterCanonKey?: string; direction?: "forward" | "backward"; limit?: number; mode?: TimelineQueryMode },
  contextBinding: string,
): { page: TimelineItem[]; nextCursor?: TimelineCursor; truncated: boolean } {
  const direction = cursor.direction === "backward" ? "backward" : "forward";
  const mode: TimelineQueryMode = cursor.mode === "incremental" ? "incremental" : "historical";
  let limit = Number.isFinite(Number(cursor.limit)) ? Math.trunc(Number(cursor.limit)) : 50;
  limit = Math.min(TIMELINE_LIMIT_MAX, Math.max(TIMELINE_LIMIT_MIN, limit));
  const sorted = [...items].sort((a, b) => compareCanonKeys(a.canonKey, b.canonKey));
  let window = sorted;
  if (typeof cursor.afterCanonKey === "string" && cursor.afterCanonKey.length > 0) {
    const boundary = cursor.afterCanonKey;
    window = direction === "forward"
      ? sorted.filter((it) => compareCanonKeys(it.canonKey, boundary) > 0)
      : sorted.filter((it) => compareCanonKeys(it.canonKey, boundary) < 0).reverse();
  } else if (direction === "backward") {
    // M01-R03: la PRIMA pagina backward (senza cursore) inizia dagli
    // elementi PIÙ RECENTI (ordine DESCENDENTE) — mai dagli elementi più
    // vecchi: la WebUI può aprire immediatamente la parte più recente.
    window = [...sorted].reverse();
  }
  const page = window.slice(0, limit);
  const truncated = window.length > page.length;
  const last = page[page.length - 1];
  const nextCursor: TimelineCursor | undefined = truncated && last !== undefined
    ? { afterCanonKey: last.canonKey, direction, limit, mode, contextBinding }
    : undefined;
  return { page, nextCursor, truncated };
}

// ============================================================================
// 10. Sincronizzazione incrementale per dominio (§4.1/§4.2, BC02-R1)
// ============================================================================

export interface HighWater {
  domain: TimelineSourceDomain;
  domainId: string;
  seq?: number;
  recordedAt?: number;
}

/** High-water PER DOMINIO (mai globale tra sessioni — N36). Al boot gli
 *  high-water sono SCARTATI e il dominio riparte da un full rescan MARCATO
 *  (finestra parziale) — mai dedurre completezza (reg. 4). Un cambio del
 *  perimetro autorizzato invalida gli high-water dei domini coinvolti
 *  (reg. 5). Gli high-water NON sono persistiti: nessuna prova di
 *  completezza sopravvive a un riavvio. */
export class IncrementalSyncState {
  #waters = new Map<string, HighWater>();
  #fullRescan = new Set<string>();

  discardAllOnBoot(): void {
    this.#waters.clear();
    this.#fullRescan.clear();
  }

  markFullRescan(domain: TimelineSourceDomain, domainId: string): void {
    this.#fullRescan.add(domain + "\u0000" + domainId);
    this.#waters.delete(domain + "\u0000" + domainId);
  }

  isFullRescanMarked(domain: TimelineSourceDomain, domainId: string): boolean {
    return this.#fullRescan.has(domain + "\u0000" + domainId);
  }

  getWater(domain: TimelineSourceDomain, domainId: string): HighWater | undefined {
    return this.#waters.get(domain + "\u0000" + domainId);
  }

  setWater(water: HighWater): void {
    this.#waters.set(water.domain + "\u0000" + water.domainId, water);
    this.#fullRescan.delete(water.domain + "\u0000" + water.domainId);
  }

  /** Invalidazione al cambio del perimetro autorizzato (revoca/concessione):
   *  i record precedentemente esclusi possono diventare visibili e viceversa;
   *  un high-water valido sotto il vecchio perimetro NON è prova di
   *  completezza sotto il nuovo. */
  invalidateDomains(domains: ReadonlyArray<{ domain: TimelineSourceDomain; domainId?: string }>): void {
    for (const d of domains) {
      if (d.domainId === undefined) {
        for (const k of [...this.#waters.keys()]) {
          if (k.startsWith(d.domain + "\u0000")) { this.#waters.delete(k); this.#fullRescan.add(k); }
        }
      } else {
        this.markFullRescan(d.domain, d.domainId);
      }
    }
  }
}

/** Overlap window per i domini privi di contatore monotono (reg. 2). */
export const SYNC_OVERLAP_WINDOW_MS = 60_000;

export interface IncrementalSyncResult {
  items: TimelineItem[];
  partial: boolean;
  realignedDomains: string[];
}

function deliveryRecordedAt(d: NotificationDelivery): number {
  return Number(d.updatedAt) || 0;
}
function memoryRecordedAt(m: Memory): number {
  return Number((m as { createdAt?: unknown }).createdAt) || 0;
}

/** Sincronizzazione incrementale: high-water PER DOMINIO di sequenza
 *  indipendente; sovrapposizione + deduplicazione per identità stabile sui
 *  domini privi di contatore (completezza DEMONSTRATA solo se le condizioni
 *  (a)(b)(c) valgono, altrimenti RIALLINEAMENTO ESPPLICITO marcato); gli
 *  update a record già esistenti richiedono una SECONDA chiave di
 *  progresso (stato/supersededBy) — senza, il dominio è rinealiniato
 *  esplicitamente (N37: un update perso è un DEFECT). */
export function incrementalSyncFetch(
  snapshot: TimelineSnapshot,
  state: IncrementalSyncState,
): IncrementalSyncResult {
  const fold = foldSnapshot(snapshot);
  const byRef = new Map<string, TimelineItem>();
  for (const it of fold.items) byRef.set(it.sourceRef, it);
  const items: TimelineItem[] = [];
  let partial = false;
  const realigned: string[] = [];
  const pick = (ref: string): TimelineItem | undefined => byRef.get(ref);

  // Sessioni: high-water PER SESSIONE (seq locale alla sessione).
  const bySession = new Map<string, NonNullable<TimelineSnapshot["sessionEntries"]>>();
  for (const rec of snapshot.sessionEntries ?? []) {
    const list = bySession.get(rec.session.id) ?? [];
    list.push(rec);
    bySession.set(rec.session.id, list);
  }
  for (const [sessionId, recs] of bySession) {
    const water = state.getWater("session", sessionId);
    if (water === undefined || state.isFullRescanMarked("session", sessionId)) {
      for (const r of recs) { const it = pick("session:" + r.session.id + "#" + r.entry.seq); if (it) items.push(it); }
      realigned.push("session:" + sessionId);
      if (state.isFullRescanMarked("session", sessionId)) partial = true;
    } else {
      for (const r of recs) {
        if (r.entry.seq <= (water.seq ?? 0)) continue;
        const it = pick("session:" + r.session.id + "#" + r.entry.seq);
        if (it) items.push(it);
      }
    }
    const maxSeq = recs.reduce((m, r) => Math.max(m, r.entry.seq), water?.seq ?? 0);
    state.setWater({ domain: "session", domainId: sessionId, seq: maxSeq });
  }

  // Journal: high-water PER MISSIONE.
  const byMission = new Map<string, JournalLine[]>();
  for (const l of snapshot.journalLines ?? []) {
    const list = byMission.get(l.missionId) ?? [];
    list.push(l);
    byMission.set(l.missionId, list);
  }
  for (const [missionId, lines] of byMission) {
    const water = state.getWater("journal", missionId);
    if (water === undefined || state.isFullRescanMarked("journal", missionId)) {
      for (const l of lines) { const it = pick("journal:" + l.missionId + "#" + l.seq); if (it) items.push(it); }
      realigned.push("journal:" + missionId);
    } else {
      for (const l of lines) {
        if (l.seq <= (water.seq ?? 0)) continue;
        const it = pick("journal:" + l.missionId + "#" + l.seq);
        if (it) items.push(it);
      }
    }
    const maxSeq = lines.reduce((m, l) => Math.max(m, l.seq), water?.seq ?? 0);
    state.setWater({ domain: "journal", domainId: missionId, seq: maxSeq });
  }

  // Presence: high-water GLOBALE del log (dominio realmente globale).
  {
    const water = state.getWater("presence", "*");
    const events = snapshot.presenceEvents ?? [];
    if (water === undefined || state.isFullRescanMarked("presence", "*")) {
      for (const ev of events) { const it = pick("presence:" + ev.eventId); if (it) items.push(it); }
      realigned.push("presence:*");
    } else {
      for (const ev of events) {
        if (ev.seq <= (water.seq ?? 0)) continue;
        const it = pick("presence:" + ev.eventId);
        if (it) items.push(it);
      }
    }
    const maxSeq = events.reduce((m, ev) => Math.max(m, ev.seq), water?.seq ?? 0);
    state.setWater({ domain: "presence", domainId: "*", seq: maxSeq });
  }

  // Delivery + memoria: NESSUN contatore monotono. Progressione debole:
  // sovrapposizione (Δ) + deduplicazione per identità stabile; in assenza
  // di progressione dimostrabile => RIALLINEAMENTO ESPPLICITO marcato.
  // Gli UPDATE a record già esistenti (stato delivery / supersede memoria)
  // NON aumentano necessariamente seq/recordedAt: la seconda chiave di
  // progresso è lo STATO del record — un dominio con record mutabili viene
  // rinealiniato esplicitamente a ogni ciclo (mai dedurre completezza).
  for (const domain of ["delivery", "memory"] as const) {
    const recs: Array<{ id: string; at: number; stateKey: string }> = domain === "delivery"
      ? (snapshot.deliveries ?? []).map((d) => ({ id: d.deliveryId, at: deliveryRecordedAt(d), stateKey: d.state + ":" + String(d.updatedAt) }))
      : (snapshot.memories ?? []).map((m) => ({ id: m.id, at: memoryRecordedAt(m), stateKey: String((m as { supersededBy?: unknown }).supersededBy ?? "") + ":" + String((m as { validUntil?: unknown }).validUntil ?? "") }));
    const water = state.getWater(domain, "*");
    const fullRescan = water === undefined || state.isFullRescanMarked(domain, "*");
    if (fullRescan) {
      for (const r of recs) { const it = pick(domain + ":" + r.id); if (it) items.push(it); }
      realigned.push(domain + ":*");
      partial = true;
    } else {
      const overlapFrom = Math.max(0, (water.recordedAt ?? 0) - SYNC_OVERLAP_WINDOW_MS);
      const mutable = recs.some((r) => r.at >= overlapFrom);
      if (mutable) {
        // Record mutabili nel range: la sola progressione per recordedAt non
        // prova la completezza degli update => riallineamento esplicito del
        // dominio (seconda chiave: stato).
        for (const r of recs) { const it = pick(domain + ":" + r.id); if (it) items.push(it); }
        realigned.push(domain + ":*");
        partial = true;
      } else {
        for (const r of recs) {
          if (r.at < overlapFrom) continue;
          const it = pick(domain + ":" + r.id);
          if (it) items.push(it);
        }
      }
    }
    const maxAt = recs.reduce((m, r) => Math.max(m, r.at), water?.recordedAt ?? 0);
    state.setWater({ domain, domainId: "*", recordedAt: maxAt });
  }

  // Deduplicazione finale per identità stabile (idempotenza della
  // ri-scansione: una redelivery NON produce un secondo elemento).
  const dedup = applyNormativeDedup(items);
  return { items: dedup.items, partial, realignedDomains: realigned };
}

// ============================================================================
// 11. Ricostruzione dopo riavvio + sorgenti incomplete/corrotte (§3)
// ============================================================================

export interface RebuildResult {
  items: TimelineItem[];
  partial: boolean;
  corruptionMarkers: string[];
}

/** Ricostruzione da zero: fold dei sorgenti con la disciplina
 *  writer==fold==inspection (una sola regola di validazione:
 *  validateLine/validateEventLine). Un record corrotto TRONCA il fold ai
 *  record validi e marca l'inconsistenza ("inspection-stopped-at-corrupt-
 *  record", come MissionJournal.inspect) — finestra parziale con indicazione
 *  esplicita, MAI eventi fantasma. */
export function rebuildProjection(
  fold: { items: TimelineItem[]; conflicts: DedupResult["conflicts"] },
  corruption: ReadonlyArray<{ domain: string; reason: string }>,
): RebuildResult {
  const markers = corruption.map((c) => c.domain + ":" + c.reason);
  return { items: fold.items, partial: corruption.length > 0, corruptionMarkers: markers };
}

// ============================================================================
// 12. Indice derivato (opzionale, ricostruibile, INVALIDABILE)
// ============================================================================

/** Contenuto MINIMO (BC04): solo chiavi canoniche + sourceRef + visibilità
 *  (mai contenuti). Cancellabile; ricostruito al boot o on-demand; validato
 *  con hash di validità: mismatch => scarto e ricostruzione (mai merge). */
export interface DerivedIndexEntry {
  canonKey: string;
  sourceRef: string;
  visibility?: MemoryVisibility;
}

export interface DerivedIndexFile {
  schemaVersion: 1;
  validityHash: string;
  entries: DerivedIndexEntry[];
}

export function computeIndexValidityHash(entries: ReadonlyArray<DerivedIndexEntry>): string {
  return stableHashString(JSON.stringify(entries.map((e) => [e.canonKey, e.sourceRef, e.visibility ?? null])));
}

/** Scrittura atomica dell'indice derivato (atomicWrite 0o600 pattern:
 *  tmp + rename). */
export function writeDerivedIndex(dir: string, entries: ReadonlyArray<DerivedIndexEntry>): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file: DerivedIndexFile = { schemaVersion: 1, validityHash: computeIndexValidityHash(entries), entries: entries.map((e) => ({ ...e })) };
  const tmp = join(dir, "index.json.tmp");
  const final = join(dir, "index.json");
  writeFileSync(tmp, JSON.stringify(file), { mode: 0o600 });
  renameSync(tmp, final);
}

/** Lettura + validazione: mismatch dell'hash => scarto e ricostruzione
 *  (mai merge). File assente/corrotto => undefined (ricostruzione
 *  on-demand). */
export function readDerivedIndex(dir: string, expectedEntries: ReadonlyArray<DerivedIndexEntry>): DerivedIndexFile | undefined {
  const final = join(dir, "index.json");
  if (!existsSync(final)) return undefined;
  try {
    const file = JSON.parse(readFileSync(final, "utf8")) as DerivedIndexFile;
    if (file.schemaVersion !== 1 || !Array.isArray(file.entries)) return undefined;
    if (file.validityHash !== computeIndexValidityHash(expectedEntries)) {
      try { rmSync(final, { force: true }); } catch { /* best effort */ }
      return undefined;
    }
    return file;
  } catch {
    try { rmSync(final, { force: true }); } catch { /* best effort */ }
    return undefined;
  }
}

// ============================================================================
// 13. Superficie di consultazione governata (rivalutazione alla lettura)
// ============================================================================

export interface TimelineReaderContext {
  /** Principal RUNTIME-risolto (mai da parametri client). */
  principalId: string;
  /** coreContextSessionId del binding (MAI fallback a "main" — N16). */
  coreContextSessionId?: string;
}

export interface TimelineReadRequest {
  auth: { admin?: boolean; deviceId?: string; sessionKey?: string };
  cursor?: { afterCanonKey?: string; direction?: "forward" | "backward"; limit?: number; mode?: TimelineQueryMode; contextBinding?: string };
  filters?: TimelineFilters;
}

export interface TimelinePage {
  items: TimelineItem[];
  partial: boolean;
  corruptionMarkers: string[];
  nextCursor?: TimelineCursor;
  /** Il conteggio include SOLO record ammissibili (N25: nessun conteggio
   *  che riveli record esclusi). */
  admittedCount: number;
  /** M01-R01: stato TIPIZZATO delle sorgenti lette per questa pagina —
   *  vuota / indisponibile / corrotta sono DISTINTE. ASSENTE => nessuno
   *  stato asserito. I marcatori NON portano MAI contenuti, percorsi o
   *  identificatori interni (nessuna divulgazione riservata). */
  sourceStatus?: ReadonlyArray<TimelineSourceStatus>;
  /** M01-R04: dichiarazione ESPLICITA delle sorgenti coperte dalla
   *  proiezione (un dominio non elencato NON è letto). */
  coveredDomains?: ReadonlyArray<TimelineSourceDomain>;
  /** M01-R07: GUARDIA INTERNA — identificatori degli elementi NON
   *  ammessi per questo lettore; la proiezione pubblica la usa per
   *  escludere dai riferimenti pubblici (parentRef/originalMessageRef)
   *  quelli attribuibili a dati altrui. NON va MAI esposta pubblicamente. */
  foreignRefGuard?: ReadonlySet<string>;
  /** M01-R07: stato RELATIVO ALL'AMBITO autorizzato del lettore per ogni
   *  dominio coperto (calcolato dagli elementi ammessi, mai dallo stato
   *  globale delle sorgenti). */
  scopeStatus?: ReadonlyArray<{ domain: TimelineSourceDomain; status: "ok" | "empty" | "unavailable" }>;
}

export class TimelineQueryRefusal extends Error {
  constructor(message: string) { super(message); this.name = "TimelineQueryRefusal"; }
}

/** M01-R04: CONTRATTO PUBBLICO di risposta — campi ESPLICITAMENTE ammessi.
 *  Gli identificatori/hash interni inutili per il chiamante (canonKey,
 *  dedupKey, contentHash, sourceRank, riferimenti interni) sono ESCLUSI
 *  dalla proiezione pubblica; il cursore resta un token opaco (con la sua
 *  signature di integrità). */
export interface TimelinePublicItem {
  eventId: string;
  sourceDomain: TimelineSourceDomain;
  sourceRef: string;
  occurredAt: number;
  recordedAt: number;
  eventKind: string;
  effectState?: "applied" | "not_applied";
  effectClass?: "idempotent" | "non_idempotent" | "unknown";
  verification?: VerificationEvidence;
  visibility?: MemoryVisibility;
  originalMessageRef?: string;
  uncorrelated?: boolean;
  parentRef?: readonly string[];
}

/** M01-R05: il cursore PUBBLICO è SOLO il token opaco — afterCanonKey e
 *  gli altri riferimenti interni non compaiono MAI nella serializzazione
 *  pubblica. */
export interface TimelinePublicCursor {
  token: string;
}

/** M01-R07: CONTRATTO PUBBLICO — lo stato interno delle sorgenti è
 *  SEPARATO dallo stato pubblico della consultazione:
 *  - sorgente globalmente vuota => pubblica solo se equivalente
 *    all'ambito autorizzato (scopeStatus per-dominio, calcolato dagli
 *    elementi ammessi);
 *  - record di altri principal => NON pubblici (né stato, né contaggi,
 *    né riferimenti);
 *  - corruzione tecnica => indicazione GENERICA (partialWindow) quando
 *    pertinente, senza attribuzione di dominio/contenuto;
 *  - dominio supportato => pubblico (informazione di capacità);
 *  - numero elementi autorizzati restituiti => pubblico;
 *  - numero elementi NASCOSTI => MAI pubblico;
 *  - disponibilità parziale => pubblica quando pertinente. */
export interface TimelinePublicPage {
  items: TimelinePublicItem[];
  /** Indicazione GENERICA di finestra parziale (corruzione tecnica o
   *  disponibilità parziale) — mai attribuzioni di dominio/contenuto. */
  partialWindow: boolean;
  /** Stato RELATIVO all'ambito autorizzato del lettore per dominio
   *  coperto ("ok" / "empty" / "unavailable"). */
  scopeStatus?: ReadonlyArray<{ domain: TimelineSourceDomain; status: "ok" | "empty" | "unavailable" }>;
  nextCursor?: TimelinePublicCursor;
  admittedCount: number;
  coveredDomains?: ReadonlyArray<TimelineSourceDomain>;
}

/** M01-R04/R07: proiezione PUBBLICA di una pagina (confine RPC): solo i
 *  campi del contratto pubblico; i riferimenti (parentRef,
 *  originalMessageRef) sono verificati rispetto alla guardia interna e
 *  i campi interni (canonKey/dedupKey/contentHash/sourceRank) sono
 *  esclusi. FUNZIONE PURA — nessun secondo percorso di lettura. */
export function toPublicTimelinePage(page: TimelinePage): TimelinePublicPage {
  const guard = page.foreignRefGuard;
  const out: TimelinePublicPage = {
    items: page.items.map((it) => {
      const pub: TimelinePublicItem = {
        eventId: it.eventId,
        sourceDomain: it.sourceDomain,
        sourceRef: it.sourceRef,
        occurredAt: it.occurredAt,
        recordedAt: it.recordedAt,
        eventKind: it.eventKind,
      };
      if (it.effectState !== undefined) pub.effectState = it.effectState;
      if (it.effectClass !== undefined) pub.effectClass = it.effectClass;
      if (it.verification !== undefined) pub.verification = it.verification;
      if (it.visibility !== undefined) pub.visibility = it.visibility;
      // M01-R07: i riferimenti pubblici sono scope-checked — un
      // riferimento attribuibile a un elemento NON ammessi è ESCLUSO.
      if (it.originalMessageRef !== undefined && (guard === undefined || !guard.has(it.originalMessageRef))) {
        pub.originalMessageRef = it.originalMessageRef;
      }
      if (it.uncorrelated === true) pub.uncorrelated = true;
      if (it.parentRef !== undefined && it.parentRef.length > 0) {
        const kept = guard === undefined ? it.parentRef : it.parentRef.filter((r) => !guard.has(r));
        if (kept.length > 0) pub.parentRef = kept;
      }
      return pub;
    }),
    partialWindow: page.partial,
    admittedCount: page.admittedCount,
  };
  if (page.scopeStatus !== undefined) out.scopeStatus = page.scopeStatus;
  if (page.nextCursor !== undefined && page.nextCursor.token !== undefined) {
    out.nextCursor = { token: page.nextCursor.token };
  }
  if (page.coveredDomains !== undefined) out.coveredDomains = page.coveredDomains;
  return out;
}

/** Superficie di consultazione governata: la rivalutazione dell'autorità
 *  Avviene a OGNI lettura (nessuna cache di esiti oltre la finestra; revoca
 *  effettiva anche su connessione aperta — il read path non tiene stato di
 *  autorizzazione). La sessione principale è per identità autorizzata
 *  (coreContextSessionId del binding): NESSUN fallback alla sessione globale
 *  "main" (N16). Riconoscimento governato corrotto => rifiuto esplicito
 *  (fail closed, mai lista vuota ambigua — N2). */
export class GovernedTimelineProjection {
  #resolveReader: (auth: TimelineReadRequest["auth"]) => TimelineReaderContext | undefined;
  #recognitionState: () => { state: "ok" | "corrupt"; reason?: string };
  #snapshot: () => TimelineSnapshot;
  #indexDir?: string;
  #audit?: (op: string, detail: Record<string, unknown>) => void;
  /** M01-R02: segreto per-istanza per l'integrità server-side dei cursori
   *  (HMAC-SHA256) — usato SOLO quando nessun cursorKeyDir è configurato
   *  (composizioni di livello modulo). Con cursorKeyDir la chiave è la
   *  chiave persistente dell'installazione (M01-R05). */
  #cursorSecret = randomBytes(32);
  #cursorKeyDir?: string;
  #cursorKeyCache?: Buffer;
  readonly syncState = new IncrementalSyncState();

  /** M01-R05: chiave cursori (cache after the composition-cycle init —
   *  la scrittura del file chiave NON accade MAI durante una consultazione
   *  se la chiave esiste già; al primo avvio l'inizializzazione avviene
   *  nel ciclo di composizione del servizio abilitato). */
  #cursorKey(): Buffer {
    if (this.#cursorKeyCache !== undefined) return this.#cursorKeyCache;
    if (this.#cursorKeyDir !== undefined) {
      this.#cursorKeyCache = loadOrCreateCursorKey(this.#cursorKeyDir);
      return this.#cursorKeyCache;
    }
    return this.#cursorSecret;
  }

  constructor(opts: {
    resolveReader: (auth: TimelineReadRequest["auth"]) => TimelineReaderContext | undefined;
    recognitionState: () => { state: "ok" | "corrupt"; reason?: string };
    snapshot: () => TimelineSnapshot;
    indexDir?: string;
    audit?: (op: string, detail: Record<string, unknown>) => void;
    /** M01-R05: directory della chiave cursori PERSISTENTE (per
     *  installazione). PRESENTE => la chiave si inizializza nel ciclo di
     *  composizione (mai durante una consultazione) e i token sopravvivono
     *  ai riavvii sullo STESSO dataDir; un cursore di un'altra
     *  installazione (chiave diversa) è RIFIUTATO. ASSENTE => segreto
     *  per-istanza (baseline modulo: i cursori non sopravvivono al
     *  riavvio — invalidazione esplicita). */
    cursorKeyDir?: string;
  }) {
    this.#resolveReader = opts.resolveReader;
    this.#recognitionState = opts.recognitionState;
    this.#snapshot = opts.snapshot;
    this.#indexDir = opts.indexDir;
    this.#audit = opts.audit;
    this.#cursorKeyDir = opts.cursorKeyDir;
    // Al boot gli high-water sono SCARTATI (reg. 4).
    this.syncState.discardAllOnBoot();
  }

  /** HMAC-SHA256 sul corpo del cursore (M01-R02). */
  #hmacCursor(c: { afterCanonKey: string; direction: string; limit: number; mode: string; contextBinding: string }): string {
    return createHmac("sha256", this.#cursorSecret)
      .update(JSON.stringify({ k: c.afterCanonKey, d: c.direction, l: c.limit, m: c.mode, b: c.contextBinding }))
      .digest("hex");
  }

  #signCursor(c: TimelineCursor): TimelineCursor {
    return {
      afterCanonKey: c.afterCanonKey,
      direction: c.direction,
      limit: c.limit,
      mode: c.mode,
      contextBinding: c.contextBinding,
      signature: this.#hmacCursor(c),
    };
  }

  /** Consultazione READ-ONLY: nessuna scrittura negli store sorgente. */
  query(req: TimelineReadRequest): TimelinePage {
    // (0) M01-R02: validazione STRUTTURALE di cursore e filtri prima di
    //     ogni fold — parametri malformati => RIFIUTO esplicito.
    const cursorIn = validateTimelineCursorInput(req.cursor);
    const filters = validateTimelineFiltersInput(req.filters);
    // (1) riconoscimento governato: corrotto => FAIL CLOSED esplicito.
    const rec = this.#recognitionState();
    if (rec.state === "corrupt") {
      const reason = "governed recognition CORRUPT (" + String(rec.reason ?? "?") + ") — TimelineQuery FAILS CLOSED";
      try { this.#audit?.("timeline.governed_refusal", { op: "timeline.query", reason }); } catch { /* l'audit non rompe il rifiuto */ }
      throw new TimelineQueryRefusal(reason);
    }
    // (2) principal runtime-risolto + binding: non risolvibile => contesto
    //     INACCESSIBILE (fail closed, mai ri-bind silenzioso — N10); NESSUN
    //     fallback a "main" (N16). Un resolver che LANCI => l'autorità NON
    //     è verificabile => rifiuto prudenziale (M01-R01).
    let reader: TimelineReaderContext | undefined;
    try {
      reader = this.#resolveReader(req.auth);
    } catch {
      reader = undefined;
    }
    if (reader === undefined || typeof reader.principalId !== "string" || reader.principalId.trim().length === 0) {
      const reason = "NO runtime-resolved principal for the timeline query (fail closed; the principal comes ONLY from the verified binding / the real auth context — never from client params, never from the legacy 'main' session)";
      try { this.#audit?.("timeline.governed_refusal", { op: "timeline.query", reason }); } catch { /* */ }
      throw new TimelineQueryRefusal(reason);
    }
    // (3) fold fresco dei sorgenti (read-only; nessuna cache oltre la
    //     finestra). M01-R01: un supplier che LANCI => lo stato delle
    //     sorgenti NON è verificabile => RIFIUTO prudenziale (una timeline
    //     incompleta NON è MAI presentata come completa).
    let snapshot: TimelineSnapshot;
    try {
      snapshot = this.#snapshot();
    } catch {
      const reason = "timeline source snapshot UNAVAILABLE — prudent refusal (fail closed; an incomplete timeline is NEVER presented as complete)";
      try { this.#audit?.("timeline.governed_refusal", { op: "timeline.query", reason }); } catch { /* */ }
      throw new TimelineQueryRefusal(reason);
    }
    const fold = foldSnapshot(snapshot);
    // (3b) M01-R01: stato TIPIZZATO delle sorgenti (calcolato una volta —
    //     lo stato interno resta DISTINTO dallo stato pubblico R07).
    const statuses: readonly TimelineSourceStatus[] = Array.isArray(snapshot.sourceStatus) ? snapshot.sourceStatus : [];
    const corrupt = statuses.filter((st) => st.health === "corrupt");
    const unavailable = statuses.filter((st) => st.health === "unavailable");
    const partialWindow = corrupt.length > 0
      || unavailable.length > 0
      || statuses.some((st) => st.partialWindow === true);
    // M01-R06: segnalazione INTERNA delle esclusioni del journal (mai
    // pubblica: missionId/seq non viaggiano nella risposta).
    if (fold.journalExclusions.length > 0) {
      try {
        this.#audit?.("timeline.journal_exclusion", {
          op: "timeline.query",
          count: fold.journalExclusions.length,
          reasonCodes: [...new Set(fold.journalExclusions.map((e) => e.reasonCode))],
        });
      } catch { /* l'audit non rompe la lettura */ }
    }
    // (4) visibilità: decisione comune RIUSATA (4° punto di
    //     decideGovernedMemoryVisibility) + esclusione prudenziale.
    const decision = decideGovernedMemoryVisibility({
      scopingEnabled: true,
      principalId: reader.principalId,
      sessionId: reader.coreContextSessionId,
    });
    const allow = decision?.allow ?? [];
    const admitted = fold.items.filter((it) => {
      if (it.visibility === undefined) return false;
      if (it.visibility.kind === "indeterminate") return false; // ISO-BC04
      return allow.some((a) => {
        if (a.kind !== it.visibility!.kind) return false;
        if (a.id === undefined || it.visibility!.id === undefined) return false; // ISO-BC12: no wildcard
        return a.id === it.visibility!.id;
      });
    });
    // (5) filtri + cursore (lessicografico sulla chiave intera, confine
    //     strettamente esclusivo; cursore legato al contesto — N27).
    //     M01-R02: il binding copre ANCHE modalità + direzione; una
    //     CONTINUAZIONE deve portare il cursore COMPLETO con contextBinding
    //     e signature VALIDATI server-side (HMAC per-istanza).
    // (4b) M01-R07: stato pubblico RELATIVO ALL'AMBITO + guardia dei
    //      riferimenti interni. Lo stato per-dominio si calcola dagli
    //      elementi AMMESSI (mai dallo stato globale della sorgente: una
    //      transizione empty→ok causata da dati altrui NON è
    //      informationabile). La guardia raccoglie gli identificatori
    //      degli elementi NON ammessi per escluderli dai riferimenti
    //      pubblici.
    const perDomainAdmitted = new Map<TimelineSourceDomain, number>();
    for (const it of admitted) perDomainAdmitted.set(it.sourceDomain, (perDomainAdmitted.get(it.sourceDomain) ?? 0) + 1);
    const scopeStatus: Array<{ domain: TimelineSourceDomain; status: "ok" | "empty" | "unavailable" }> = [];
    for (const domain of snapshot.coveredDomains ?? []) {
      const st = statuses.find((x) => x.domain === domain);
      if (st !== undefined && st.health === "unavailable") {
        // Disponibilità parziale: pertinente (il lettore non può sapere
        // se i PROPRI record esistono) => indicata.
        scopeStatus.push({ domain, status: "unavailable" });
        continue;
      }
      scopeStatus.push({ domain, status: (perDomainAdmitted.get(domain) ?? 0) > 0 ? "ok" : "empty" });
    }
    const admittedSet = new Set<TimelineItem>(admitted);
    const foreignRefs = new Set<string>();
    const addRef = (v: unknown): void => { if (typeof v === "string" && v.length > 0) foreignRefs.add(v); };
    for (const it of fold.items) {
      if (admittedSet.has(it)) continue;
      addRef(it.sourceRef);
      addRef(it.eventId);
      addRef(it.correlationRef);
      addRef(it.principalRef);
      addRef(it.sessionRef);
      addRef(it.channelRef);
      addRef(it.originalMessageRef);
      for (const pr of it.parentRef) addRef(pr);
      const m = /^(?:journal|memory|collaborator|scheduler|delivery|presence|session):(.+)$/.exec(it.sourceRef);
      if (m !== null) {
        addRef(m[1]);
        if (it.sourceDomain === "journal") {
          const jm = /^(.+?)#[0-9]+$/.exec(m[1]);
          if (jm !== null) addRef(jm[1]);
        }
      }
    }
    let filtered = admitted;
    if (filters?.sessionRef !== undefined) filtered = filtered.filter((it) => it.sessionRef === filters.sessionRef);
    if (filters?.eventKind !== undefined) filtered = filtered.filter((it) => it.eventKind === filters.eventKind);
    if (filters?.from !== undefined) filtered = filtered.filter((it) => it.occurredAt >= filters.from!);
    if (filters?.to !== undefined) filtered = filtered.filter((it) => it.occurredAt <= filters.to!);
    const binding = computeCursorContextBinding({
      principalId: reader.principalId,
      sessionId: reader.coreContextSessionId,
      filters,
      mode: cursorIn.mode,
      direction: cursorIn.direction,
    });
    // M01-R05: continuazione in forma OPACA (token) oppure in forma a campi
    // (legacy, integrità HMAC). Il token viene decifrato con la chiave
    // dell'installazione: manomesso o di altra installazione => RIFIUTO.
    let continuation: { afterCanonKey: string; direction: "forward" | "backward"; limit: number; mode: TimelineQueryMode } | undefined;
    if (cursorIn.token !== undefined) {
      const body = openCursorToken(this.#cursorKey(), cursorIn.token);
      if (body === undefined) {
        throw new TimelineCursorError("cursore opaco NON verificabile (token manomatto o appartenente a un'altra installazione) — RIFIUTO");
      }
      const tokenBinding = computeCursorContextBinding({
        principalId: reader.principalId,
        sessionId: reader.coreContextSessionId,
        filters,
        mode: body.mode,
        direction: body.direction,
      });
      if (body.contextBinding !== tokenBinding) {
        throw new TimelineCursorError("cursore presentato con contesto/filtri/modalità DIVERSI da quelli associati — RIFIUTO (mai riinterpretazione, mai rigenerazione silenziosa)");
      }
      continuation = { afterCanonKey: body.afterCanonKey, direction: body.direction, limit: body.limit, mode: body.mode };
    } else if (cursorIn.afterCanonKey !== undefined) {
      if (cursorIn.contextBinding !== binding) {
        throw new TimelineCursorError("cursore presentato con contesto/filtri/modalità DIVERSI da quelli associati — RIFIUTO (mai riinterpretazione, mai rigenerazione silenziosa)");
      }
      const expected = this.#hmacCursor({
        afterCanonKey: cursorIn.afterCanonKey,
        direction: cursorIn.direction,
        limit: cursorIn.limit as number,
        mode: cursorIn.mode,
        contextBinding: cursorIn.contextBinding as string,
      });
      if (cursorIn.signature !== expected) {
        throw new TimelineCursorError("cursore di continuazione con integrità server-side NON verificata (signature assente o non valida) — RIFIUTO");
      }
      continuation = { afterCanonKey: cursorIn.afterCanonKey, direction: cursorIn.direction, limit: cursorIn.limit as number, mode: cursorIn.mode };
    }
    const { page, nextCursor, truncated } = paginateCanonically(filtered, continuation ?? {
      direction: cursorIn.direction,
      limit: cursorIn.limit,
      mode: cursorIn.mode,
    }, binding);
    // (6) indice derivato opzionale: contenuto minimo (chiavi+refs+
    //     visibilità; mai contenuti); mai autorevole.
    if (this.#indexDir !== undefined && !truncated) {
      try {
        writeDerivedIndex(this.#indexDir, page.map((it) => ({ canonKey: it.canonKey, sourceRef: it.sourceRef, visibility: it.visibility })));
      } catch { /* un fallimento dell'indice derivato non blocca la lettura */ }
    }
    // (7) M01-R01: PROPAGAZIONE TIPIZZATA dello stato delle sorgenti
    //     (stato INTERNO: vuota / indisponibile / corrotta restano
    //     DISTINTE; i marcatori non portano MAI informazioni riservate).
    //     M01-R07: lo stato PUBBLICO è separato (scopeStatus relativo
    //     all'ambito + partialWindow generico — vedi toPublicTimelinePage).
    const markers = [
      ...corrupt.map((st) => st.domain + ":" + (st.reasonCode ?? "corrupt_record")),
      ...unavailable.map((st) => st.domain + ":" + (st.reasonCode ?? "unavailable")),
    ];
    const issued = nextCursor === undefined ? undefined : this.#signCursor(nextCursor);
    return {
      items: page,
      partial: partialWindow,
      corruptionMarkers: markers,
      nextCursor: issued === undefined ? undefined : {
        ...issued,
        // M01-R05: token opaco pubblico — la forma pubblica del cursore è
        // SOLO il token (AES-256-GCM sulla chiave dell'installazione).
        token: sealCursorToken(this.#cursorKey(), {
          afterCanonKey: issued.afterCanonKey,
          direction: issued.direction,
          limit: issued.limit,
          mode: issued.mode,
          contextBinding: issued.contextBinding,
        }),
      },
      admittedCount: page.length,
      sourceStatus: statuses.length > 0 ? statuses : undefined,
      coveredDomains: snapshot.coveredDomains,
      foreignRefGuard: foreignRefs,
      scopeStatus,
    };
  }
}

// ============================================================================
// 14. Protocollo di misurazione (R07 — definition; harness offline)
// ============================================================================

/** Quattro profili dataset obbligatori (HISTORICAL-RETRIEVAL §6.1). */
export const TIMELINE_MEASUREMENT_PROFILES = Object.freeze([1_000, 10_000, 100_000, 1_000_000] as const);

/** Otto misure obbligatorie per ogni profilo. */
export const TIMELINE_MEASUREMENTS = Object.freeze([
  "apertura timeline (fold completo vs indice)",
  "recupero pagina successiva (cursori lessicografici)",
  "ricerca temporale (finestre su occurredAt/recordedAt)",
  "ricerca lessicale (BM25 esteso sugli store episodici)",
  "ricostruzione dell'indice (fold + rebuild da zero)",
  "RAM e occupazione disco (indice derivato)",
  "impatto sulla latenza delle conversazioni",
  "comportamento durante scritture concorrenti",
] as const);// ============================================================================
// 15. R06 — i SEI piani dello stato di lettura (AUTHORITY §6.4): separati e
//     tracciabili distintamente. «Mentre eri via» usa consegna /
//     visualizzazione / riconoscimento PER-DEVICE — MAI la sola ultima
//     connessione (DeviceProfiles.lastSeenAt/lastHost documentano la
//     PRESENZA, non la lettura — N34).
// ============================================================================

export interface TimelineReadStatePlanes {
  /** Piano 1: ultima connessione del device (lastSeenAt/lastHost — PRESENZA). */
  lastConnectionAt?: number;
  /** Piano 2: ultima sincronizzazione completata (high-water verificato). */
  lastSyncAt?: number;
  /** Piano 3: eventi CONSEGNATI al device (trasporto, CF-D04). */
  deliveredEventIds?: readonly string[];
  /** Piano 4: eventi VISUALIZZATI nell'interfaccia del device. */
  viewedEventIds?: readonly string[];
  /** Piano 5: eventi RICONOSCIUTI dall'utente. */
  acknowledgedEventIds?: readonly string[];
  /** Piano 6: stato LOCALE della schermata (isolato per-device). */
  localScreenState?: Record<string, unknown>;
}

/** «Mentre eri via»: dipende DIRETTAMENTE da consegna/visualizzazione/
 *  riconoscimento per-device — la sola ultima connessione NON è prova di
 *  lettura (un device con lastConnectionAt ma senza eventi consegnati non
 *  ha NULLA da reportare — N34). */
export function whileYouWereAway(
  planes: TimelineReadStatePlanes,
  since?: number,
): { delivered: readonly string[]; viewed: readonly string[]; acknowledged: readonly string[]; basedOnLastConnectionOnly: false } {
  const within = (ids: readonly string[] | undefined): readonly string[] => {
    void since; // i piani di consegna/visualizzazione/riconoscimento sono già per-evento; since filtra a valle
    return ids ?? [];
  };
  return {
    delivered: within(planes.deliveredEventIds),
    viewed: within(planes.viewedEventIds),
    acknowledged: within(planes.acknowledgedEventIds),
    basedOnLastConnectionOnly: false,
  };
}

/** Prova di lettura: la presenza del device (lastConnectionAt) NON dimostra
 *  la lettura di alcun evento. */
export function hasReadEvidence(planes: TimelineReadStatePlanes, eventId: string): boolean {
  return (planes.deliveredEventIds ?? []).includes(eventId)
    || (planes.viewedEventIds ?? []).includes(eventId)
    || (planes.acknowledgedEventIds ?? []).includes(eventId);
}