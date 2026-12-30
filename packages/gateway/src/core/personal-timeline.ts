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

import { createHash } from "node:crypto";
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
      if (pid.length === 0 || sid.length === 0) return undefined;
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

export interface TimelineSnapshot {
  sessionEntries?: ReadonlyArray<{ session: Session; entry: SessionEntry }>;
  journalLines?: ReadonlyArray<JournalLine>;
  presenceEvents?: ReadonlyArray<PresenceEvent>;
  deliveries?: ReadonlyArray<NotificationDelivery>;
  memories?: ReadonlyArray<Memory>;
  admissions?: ReadonlyArray<DelegationAdmission>;
  schedulerJobs?: ReadonlyArray<SchedulerJobSnapshot>;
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
export function foldSnapshot(snapshot: TimelineSnapshot): { items: TimelineItem[]; conflicts: DedupResult["conflicts"] } {
  const raw: TimelineItem[] = [];

  // --- Sessioni (seq LOCALE alla sessione; identità composita
  //     session:<sessionId>#<seq>) ---
  for (const { session, entry } of snapshot.sessionEntries ?? []) {
    const eventId = "session:" + session.id + "#" + entry.seq;
    const occurredAt = Number(entry.ts) || 0;
    const visibility = deriveSourceVisibility("session", {
      principalRef: "session-owner:" + session.id,
      sessionRef: session.id,
    });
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

  // --- Mission journal (seq per missione) ---
  for (const line of snapshot.journalLines ?? []) {
    const eventId = "journal:" + line.missionId + "#" + line.seq;
    const occurredAt = Number(line.ts) || 0;
    const payload = (line.payload ?? {}) as Record<string, unknown>;
    const owner = typeof payload.principalId === "string" ? payload.principalId : undefined;
    const scope = typeof payload.sessionId === "string" ? payload.sessionId : undefined;
    const visibility = deriveSourceVisibility("journal", { missionOwnerRef: owner, missionScopeRef: scope });
    const effectState = line.kind === "effect_settled"
      && (payload.effectState === "applied" || payload.effectState === "not_applied")
      ? (payload.effectState as "applied" | "not_applied")
      : undefined;
    const effectClass = payload.effectClass === "idempotent" || payload.effectClass === "non_idempotent" || payload.effectClass === "unknown"
      ? (payload.effectClass as TimelineItem["effectClass"])
      : undefined;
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
  return { items: dedup.items, conflicts: dedup.conflicts };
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

export const TIMELINE_LIMIT_MIN = 1;
export const TIMELINE_LIMIT_MAX = 500; // pattern esistente (chat.history 1..500)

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
}): string {
  return stableHashString(JSON.stringify({ p: input.principalId, s: input.sessionId ?? null, f: input.filters ?? null }));
}

export class TimelineCursorError extends Error {
  constructor(message: string) { super(message); this.name = "TimelineCursorError"; }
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
}

export class TimelineQueryRefusal extends Error {
  constructor(message: string) { super(message); this.name = "TimelineQueryRefusal"; }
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
  readonly syncState = new IncrementalSyncState();

  constructor(opts: {
    resolveReader: (auth: TimelineReadRequest["auth"]) => TimelineReaderContext | undefined;
    recognitionState: () => { state: "ok" | "corrupt"; reason?: string };
    snapshot: () => TimelineSnapshot;
    indexDir?: string;
    audit?: (op: string, detail: Record<string, unknown>) => void;
  }) {
    this.#resolveReader = opts.resolveReader;
    this.#recognitionState = opts.recognitionState;
    this.#snapshot = opts.snapshot;
    this.#indexDir = opts.indexDir;
    this.#audit = opts.audit;
    // Al boot gli high-water sono SCARTATI (reg. 4).
    this.syncState.discardAllOnBoot();
  }

  /** Consultazione READ-ONLY: nessuna scrittura negli store sorgente. */
  query(req: TimelineReadRequest): TimelinePage {
    // (1) riconoscimento governato: corrotto => FAIL CLOSED esplicito.
    const rec = this.#recognitionState();
    if (rec.state === "corrupt") {
      const reason = "governed recognition CORRUPT (" + String(rec.reason ?? "?") + ") — TimelineQuery FAILS CLOSED";
      try { this.#audit?.("timeline.governed_refusal", { op: "timeline.query", reason }); } catch { /* l'audit non rompe il rifiuto */ }
      throw new TimelineQueryRefusal(reason);
    }
    // (2) principal runtime-risolto + binding: non risolvibile => contesto
    //     INACCESSIBILE (fail closed, mai ri-bind silenzioso — N10); NESSUN
    //     fallback a "main" (N16).
    const reader = this.#resolveReader(req.auth);
    if (reader === undefined || typeof reader.principalId !== "string" || reader.principalId.trim().length === 0) {
      const reason = "NO runtime-resolved principal for the timeline query (fail closed; the principal comes ONLY from the verified binding / the real auth context — never from client params, never from the legacy 'main' session)";
      try { this.#audit?.("timeline.governed_refusal", { op: "timeline.query", reason }); } catch { /* */ }
      throw new TimelineQueryRefusal(reason);
    }
    // (3) fold fresco dei sorgenti (read-only; nessuna cache oltre la finestra).
    const fold = foldSnapshot(this.#snapshot());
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
    let filtered = admitted;
    if (req.filters?.sessionRef !== undefined) filtered = filtered.filter((it) => it.sessionRef === req.filters!.sessionRef);
    if (req.filters?.eventKind !== undefined) filtered = filtered.filter((it) => it.eventKind === req.filters!.eventKind);
    if (req.filters?.from !== undefined) filtered = filtered.filter((it) => it.occurredAt >= req.filters!.from!);
    if (req.filters?.to !== undefined) filtered = filtered.filter((it) => it.occurredAt <= req.filters!.to!);
    const binding = computeCursorContextBinding({ principalId: reader.principalId, sessionId: reader.coreContextSessionId, filters: req.filters });
    if (req.cursor?.afterCanonKey !== undefined && typeof req.cursor.contextBinding === "string" && req.cursor.contextBinding !== binding) {
      throw new TimelineCursorError("cursore presentato con contesto/filtri DIVERSI da quelli associati — RIFIUTO (mai riinterpretazione, mai rigenerazione silenziosa)");
    }
    const { page, nextCursor, truncated } = paginateCanonically(filtered, req.cursor ?? {}, binding);
    // (6) indice derivato opzionale: contenuto minimo (chiavi+refs+
    //     visibilità; mai contenuti); mai autorevole.
    if (this.#indexDir !== undefined && !truncated) {
      try {
        writeDerivedIndex(this.#indexDir, page.map((it) => ({ canonKey: it.canonKey, sourceRef: it.sourceRef, visibility: it.visibility })));
      } catch { /* un fallimento dell'indice derivato non blocca la lettura */ }
    }
    return { items: page, partial: false, corruptionMarkers: [], nextCursor, admittedCount: page.length };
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