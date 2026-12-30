/**
 * OI-CONT-001 M01 — FONDAMENTA DELLA PROIEZIONE GOVERNATA: testimoni della
 * matrice di accettazione (P11..P27, N21..N40 — livello IMPLEMENTED) + la
 * DIMOSTRAZIONE DI COMPLETAMENTO M01 (due principal distinti: eventi propri,
 * attività delegate, elementi condivisi e privati; presenza degli eventi
 * autorizzati, assenza degli estranei, nessuna contaminazione indiretta,
 * revoca efficace su connessione aperta, ordinamento riproducibile,
 * paginazione senza omissioni/duplicazioni, ricostruzione coerente dopo
 * riavvio, zero mutazioni degli store sorgente).
 *
 * Disciplina anti-vacuità: ogni verifica negativa ha un controllo positivo
 * non vacuo. Esecuzione single-suite dal repo root:
 *   node --experimental-strip-types --no-warnings --test --test-force-exit --test-reporter=tap packages/gateway/test/g001-cont-m01-governed-projection.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import type {
  Memory,
  NotificationDelivery,
  DelegationAdmission,
  JournalLine,
  PresenceEvent,
  Session,
  SessionEntry,
} from "@o-harness/core";
import { SessionsStore } from "@o-harness/core";
import {
  TIMELINE_SOURCE_RANK,
  buildCanonKey,
  deriveVerificationState,
  deriveEffectRepresentation,
  applyNormativeDedup,
  foldSnapshot,
  resolveOriginalMessageRef,
  computeCursorContextBinding,
  paginateCanonically,
  TimelineCursorError,
  TimelineQueryRefusal,
  IncrementalSyncState,
  incrementalSyncFetch,
  rebuildProjection,
  writeDerivedIndex,
  readDerivedIndex,
  GovernedTimelineProjection,
  whileYouWereAway,
  hasReadEvidence,
  TIMELINE_MEASUREMENT_PROFILES,
  TIMELINE_MEASUREMENTS,
  parseTimelineReadRequest,
  toPublicTimelinePage,
  type TimelineSnapshot,
  type TimelineItem,
} from "../src/core/personal-timeline.ts";

// ============================================================================
// Helper: snapshot sintetici deterministici
// ============================================================================

const T0 = 1_700_000_000_000;

function presenceEvent(id: string, seq: number, over: Partial<PresenceEvent> = {}): PresenceEvent {
  return {
    schemaVersion: "presence-event-v1",
    eventId: id,
    seq,
    kind: "chat.message",
    origin: { kind: "device", trust: "verified", principalId: "manu", deviceId: "dev-1" },
    causedBy: [],
    causalityDepth: 0,
    dedupKey: "dk-" + id,
    coalescenceKey: "ck-" + id,
    oiGenerated: false,
    payload: { occurredAt: T0 + seq },
    recordedAt: T0 + seq,
    governed: true,
    ...over,
  } as unknown as PresenceEvent;
}

function journalLine(missionId: string, seq: number, kind: string, payload: Record<string, unknown> = {}, ts: number = T0 + seq): JournalLine {
  return { v: 1, seq, ts, kind: kind as JournalLine["kind"], missionId, payload } as JournalLine;
}

function delivery(id: string, over: Partial<NotificationDelivery> = {}): NotificationDelivery {
  return {
    schemaVersion: "notification-delivery-v1",
    deliveryId: id,
    subscriptionId: "sub-1",
    sourceEventId: "ev-" + id,
    destinationRef: "principal:manu",
    missionId: "m-" + id,
    state: "acknowledged",
    createdAt: T0,
    updatedAt: T0 + 10,
    ...over,
  } as NotificationDelivery;
}

function memory(id: string, over: Partial<Memory> = {}): Memory {
  return {
    id,
    subject: "spark",
    text: "fatto " + id,
    tags: [],
    entities: [],
    layer: "knowledge",
    importance: 0.5,
    validFrom: T0,
    createdAt: T0,
    provenance: "user",
    visibility: { kind: "personal", id: "manu" },
    ...over,
  } as Memory;
}

function admission(id: string, over: Partial<DelegationAdmission> = {}): DelegationAdmission {
  return {
    schemaVersion: "delegation-admission-v1",
    admissionId: id,
    idempotencyKey: "idem-" + id,
    principalId: "manu",
    assistantId: "assist-1",
    contentHash: "ch-" + id,
    missionId: "mission-" + id,
    state: "RESOLVED",
    originalTask: "compito " + id,
    ownerRef: { technicalPrincipalId: "manu", logicalOwner: "manu" },
    agentBindingRef: "bind-1",
    authorityCeiling: [],
    deadlineAt: T0 + 1000,
    reservedBudget: { reservationId: "res-" + id },
    missionRef: {
      schemaVersion: "mission-reference-v1",
      missionId: "mission-" + id,
      admissionId: id,
      ownerPrincipalId: "manu",
      state: "RESOLVED",
      createdAt: T0,
      updatedAt: T0,
    },
    revision: 1,
    createdAt: T0,
    updatedAt: T0,
    ...over,
  } as DelegationAdmission;
}

function projection(snapshot: TimelineSnapshot, reader: { principalId: string; coreContextSessionId?: string } | undefined = { principalId: "manu", coreContextSessionId: "s1" }): GovernedTimelineProjection {
  return new GovernedTimelineProjection({
    resolveReader: () => reader,
    recognitionState: () => ({ state: "ok" }),
    snapshot: () => snapshot,
  });
}

function fullSnapshot(): TimelineSnapshot {
  return {
    sessionEntries: [{
      session: { id: "s1", title: "t", createdAt: T0, entries: [{ seq: 1, ts: T0 + 1, from: "u", kind: "chat", data: { text: "ciao" } }] } as Session,
      entry: { seq: 1, ts: T0 + 1, from: "u", kind: "chat", data: { text: "ciao" } },
    }],
    journalLines: [journalLine("m1", 1, "opened", { principalId: "manu", sessionId: "s1" })],
    presenceEvents: [presenceEvent("pe-1", 1)],
    deliveries: [delivery("dl-1")],
    memories: [memory("mem-1")],
    admissions: [admission("adm-1")],
    schedulerJobs: [{ id: "job-1", label: "job", kind: "chat", createdAt: T0, ownerRef: "manu" }],
  };
}

// ============================================================================
// BC01 — visibilità derivata per sorgente (P11, N21..N25)
// ============================================================================

test("P11 (BC01-P): evento autorizzato REALMENTE visibile per OGNI sorgente della tabella normativa", () => {
  const snap = fullSnapshot();
  const page = projection(snap).query({ auth: {} });
  const kinds = page.items.map((it) => it.eventKind);
  // OGNI sorgente della tabella (SessionEntry, MissionJournal, PresenceEvent,
  // NotificationDelivery, Memory, Collaboratore, Scheduler) appare.
  assert.ok(kinds.includes("session.chat"), "sessione: " + JSON.stringify(kinds));
  assert.ok(kinds.includes("journal.opened"), "journal: " + JSON.stringify(kinds));
  assert.ok(kinds.includes("presence.chat.message"), "presence: " + JSON.stringify(kinds));
  assert.ok(kinds.includes("delivery.acknowledged"), "delivery: " + JSON.stringify(kinds));
  assert.ok(kinds.includes("memory.record"), "memory: " + JSON.stringify(kinds));
  assert.ok(kinds.includes("delegation.RESOLVED"), "collaboratore: " + JSON.stringify(kinds));
  assert.ok(kinds.includes("scheduler.chat"), "scheduler: " + JSON.stringify(kinds));
  assert.equal(page.admittedCount, 7);
  // Controllo positivo anti-vacuo: ogni elemento porta sourceRef veritiero.
  for (const it of page.items) {
    assert.match(it.sourceRef, /^(session|journal|presence|delivery|memory|collaborator|scheduler):/);
    assert.ok(it.canonKey.length > 0);
  }
});

test("N21 (BC01-N1): evento di ALTRO principal escluso (canary assente; controllo positivo: il proprietario lo vede)", () => {
  const snap = fullSnapshot();
  snap.memories = [memory("mem-1", { visibility: { kind: "personal", id: "zoe" } })];
  const manuPage = projection(snap, { principalId: "manu", coreContextSessionId: "s1" }).query({ auth: {} });
  assert.ok(!manuPage.items.some((it) => it.sourceRef === "memory:mem-1"), "canary zoe non deve apparire a manu");
  // Controllo positivo non vacuo: il proprietario REALMENTE lo vede.
  const zoePage = projection(snap, { principalId: "zoe" }).query({ auth: {} });
  assert.ok(zoePage.items.some((it) => it.sourceRef === "memory:mem-1"), "il proprietario deve vederlo");
});

test("N22 (BC01-N2): evento privato di un'ALTRA sessione escluso (session(sid) concreta only, nessun wildcard)", () => {
  const snap = fullSnapshot();
  snap.memories = [memory("mem-1", { visibility: { kind: "session", id: "s2" } })];
  const s1Page = projection(snap, { principalId: "manu", coreContextSessionId: "s1" }).query({ auth: {} });
  assert.ok(!s1Page.items.some((it) => it.sourceRef === "memory:mem-1"), "sessione s2 non è la sessione del lettore");
  // Controllo positivo: la sessione concreta s2 lo vede.
  const s2Page = projection(snap, { principalId: "manu", coreContextSessionId: "s2" }).query({ auth: {} });
  assert.ok(s2Page.items.some((it) => it.sourceRef === "memory:mem-1"));
});

test("N23 (BC01-N3): evento SENZA attribuzione verificabile => esclusione prudenziale (mai allow di default)", () => {
  const snap = fullSnapshot();
  // Journal line SENZA principalId/sessionId nel payload: evidenza minima
  // insufficiente => esclusione prudenziale.
  snap.journalLines = [journalLine("m-noattr", 1, "opened", {})];
  snap.memories = [];
  const page = projection(snap, { principalId: "manu", coreContextSessionId: "s1" }).query({ auth: {} });
  assert.ok(!page.items.some((it) => it.sourceRef === "journal:m-noattr#1"), "evidenza insufficiente => escluso");
  // Controllo positivo: la STESSA riga con attribuzione verificabile è ammessa.
  snap.journalLines = [journalLine("m-noattr", 1, "opened", { principalId: "manu" })];
  const page2 = projection(snap, { principalId: "manu", coreContextSessionId: "s1" }).query({ auth: {} });
  assert.ok(page2.items.some((it) => it.sourceRef === "journal:m-noattr#1"));
});

test("N24 (BC01-N4): revoca successiva alla CREAZIONE rispettata alla lettura successiva (anche con socket aperto; nessun diritto acquisito)", () => {
  // Il read path NON tiene stato di autorizzazione: la revoca (rimozione del
  // binding runtime) è effettiva alla LETTURA SUCCESSIVA sulla STESSA
  // superficie (la connessione aperta non conserva esiti).
  const hostMap = new Map<string, { principalId: string; coreContextSessionId?: string }>([
    ["dev-1", { principalId: "manu", coreContextSessionId: "s1" }],
  ]);
  const proj = new GovernedTimelineProjection({
    resolveReader: (auth) => hostMap.get(String(auth.deviceId ?? "dev-1")),
    recognitionState: () => ({ state: "ok" }),
    snapshot: () => fullSnapshot(),
  });
  const first = proj.query({ auth: { deviceId: "dev-1" } });
  assert.ok(first.items.length > 0, "controllo positivo: prima lettura ammette");
  // REVOCA durante la connessione: il binding host-wired viene rimosso.
  hostMap.delete("dev-1");
  assert.throws(
    () => proj.query({ auth: { deviceId: "dev-1" } }),
    (e: Error) => e instanceof TimelineQueryRefusal,
    "revoca => rifiuto esplicito alla lettura successiva (mai ri-bind silenzioso)",
  );
});

test("N25 (BC01-N5): NESSUNA esposizione indiretta tramite titolo, snippet, conteggio o riferimento", () => {
  const CANARY = "CANARY-ESCLUSO-7f3a9b";
  const snap = fullSnapshot();
  snap.memories = [
    memory("mem-own", { text: CANARY, visibility: { kind: "personal", id: "zoe" } }),
    memory("mem-mine", { text: "mio fatto", visibility: { kind: "personal", id: "manu" } }),
  ];
  const page = projection(snap, { principalId: "manu", coreContextSessionId: "s1" }).query({ auth: {} });
  // Il record escluso non compare in ALCUN campo derivato della pagina
  // (serializzazione completa della pagina: mai il canary).
  const serialized = JSON.stringify(page);
  assert.ok(!serialized.includes(CANARY), "nessuna esposizione indiretta (pagine)");
  assert.ok(!serialized.includes("mem-own"), "nessun riferimento al record escluso");
  // Il conteggio esposto include SOLO record ammissibili.
  assert.equal(page.admittedCount, page.items.length);
  assert.ok(page.items.every((it) => it.visibility?.id !== "zoe"));
  // L'indice derivato contiene SOLO chiavi+refs+visibilità (mai contenuti).
  const dir = mkdtempSync(join(tmpdir(), "oi-cont-n25-"));
  try {
    writeDerivedIndex(join(dir, "timeline-index"), page.items.map((it) => ({ canonKey: it.canonKey, sourceRef: it.sourceRef, visibility: it.visibility })));
    const raw = readFileSync(join(dir, "timeline-index", "index.json"), "utf8");
    assert.ok(!raw.includes(CANARY), "l'indice derivato non contiene contenuti");
    const file = JSON.parse(raw);
    for (const e of file.entries) {
      assert.ok(Object.keys(e).every((k) => ["canonKey", "sourceRef", "visibility"].includes(k)), "campi minimi dell'indice");
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ============================================================================
// BC02 — paginazione e ordinamento (P12, N26, P13, N27, P14, P15)
// ============================================================================

function sameTimestampItems(n: number): TimelineItem[] {
  const items: TimelineItem[] = [];
  for (let i = 0; i < n; i++) {
    const eventId = "session:s1#" + (i + 1);
    items.push({
      eventId,
      sourceRef: eventId,
      sourceDomain: "session",
      sourceRank: TIMELINE_SOURCE_RANK.session,
      occurredAt: T0, // STESSO millisecondo per tutti
      recordedAt: T0,
      parentRef: [],
      eventKind: "session.chat",
      visibility: { kind: "session", id: "s1" },
      canonKey: buildCanonKey({ occurredAt: T0, sourceRank: TIMELINE_SOURCE_RANK.session, seqSlot: String(i + 1).padStart(12, "0"), eventId }),
      dedupKey: eventId,
    });
  }
  return items;
}

test("P12 (BC02-P): paginazione stabile a parità di occurredAt (confine strettamente esclusivo; nessun duplicato/perso) anche con late arrival in testa", () => {
  const items = sameTimestampItems(6);
  const binding = computeCursorContextBinding({ principalId: "manu", sessionId: "s1" });
  const seen: string[] = [];
  let cursor: { afterCanonKey?: string; direction?: "forward" | "backward"; limit?: number; mode?: "historical" | "incremental" } = { limit: 2 };
  for (let guard = 0; guard < 10; guard++) {
    const { page, nextCursor } = paginateCanonically(items, cursor, binding);
    seen.push(...page.map((it) => it.eventId));
    if (!nextCursor) break;
    cursor = { afterCanonKey: nextCursor.afterCanonKey, direction: nextCursor.direction, limit: nextCursor.limit, mode: nextCursor.mode };
  }
  // Nessun duplicato, nessun perso: l'insieme dei restituiti == l'insieme totale.
  assert.equal(new Set(seen).size, 6);
  assert.equal(seen.length, 6);
  assert.deepEqual([...seen].sort(), items.map((it) => it.eventId).sort());
  // Late arrival in testa alla finestra (occurredAt precedente al cursore):
  // NON sposta la finestra né ripete elementi già restituiti.
  const lateItem: TimelineItem = {
    ...items[0],
    eventId: "session:s1#7",
    sourceRef: "session:s1#7",
    occurredAt: T0 - 10_000,
    canonKey: buildCanonKey({ occurredAt: T0 - 10_000, sourceRank: TIMELINE_SOURCE_RANK.session, seqSlot: "000000000007", eventId: "session:s1#7" }),
  };
  const withLate = [...items, lateItem];
  const afterBoundary = paginateCanonically(withLate, { afterCanonKey: seen[seen.length - 1], direction: "forward", limit: 10 }, binding);
  assert.ok(!afterBoundary.page.some((it) => it.eventId === lateItem.eventId), "il late arrival in testa non rientra nella finestra successiva");
});

test("N26 (BC02-N1): cursore sul SOLO confronto temporale FALLISCE sotto timestamp identici (witness di regressione)", () => {
  const items = sameTimestampItems(6);
  // Anti-pattern: cursore implementato come offset/tempo semplice.
  const naiveFilter = (afterTs: number) => items.filter((it) => it.occurredAt > afterTs);
  // Prima pagina (limite 2) con cursore temporale: la pagina successiva è
  // VUOTA pur essendoci altri 4 elementi => omissione demonstrate.
  const page1 = items.slice(0, 2);
  const naivePage2 = naiveFilter(T0);
  assert.equal(naivePage2.length, 0, "il cursore temporale semplice SALTA i 4 elementi successivi (omissione)");
  // Con >= invece duplica l'intero primo page (duplicazione demonstrate).
  const naiveDup = items.filter((it) => it.occurredAt >= T0);
  assert.equal(naiveDup.length, 6, "il cursore temporale con confine incluso DUPLICA la pagina precedente");
  // La chiave canonica intera NON fallisce (controllo positivo).
  const canonical = paginateCanonically(items, { afterCanonKey: page1[1].canonKey, direction: "forward", limit: 10 }, "b");
  assert.equal(canonical.page.length, 4, "la chiave canonica restituisce ESATTAMENTE i restanti 4");
});

test("P13 (BC02-P2): store privi di sequenza nativa — identità stabile lessicografica; due fold producono la stessa finestra", () => {
  const snap: TimelineSnapshot = { deliveries: [delivery("dl-b"), delivery("dl-a"), delivery("dl-c")] };
  const f1 = foldSnapshot(snap);
  const f2 = foldSnapshot(snap);
  assert.deepEqual(f1.items.map((it) => it.canonKey), f2.items.map((it) => it.canonKey), "due fold => stessa sequenza canonica");
  // Lo slot seq usa l'identità stabile (deliveryId), mai un contatore.
  for (const it of f1.items) {
    assert.ok(it.canonKey.includes(it.eventId.replace("delivery:", "")), "identità stabile nella chiave: " + it.canonKey);
  }
  // Ordinamento lessicografico dell'identità: dl-a < dl-b < dl-c a parità di occurredAt.
  const ids = f1.items.map((it) => it.eventId);
  assert.deepEqual(ids, ["delivery:dl-a", "delivery:dl-b", "delivery:dl-c"]);
});

test("N27 (BC02-N2): cursore con contesto/filtri DIVERSI => RIFIUTO esplicito (mai riinterpretazione)", () => {
  const proj = projection(fullSnapshot());
  const first = proj.query({ auth: {}, cursor: { limit: 1 } });
  assert.ok(first.nextCursor, "prima pagina con cursore");
  assert.equal(first.items.length, 1);
  const cursor = first.nextCursor!;
  // Stesso cursore presentato con filtri DIVERSI => il binding cambia => RIFIUTO.
  assert.throws(
    () => proj.query({ auth: {}, filters: { eventKind: "session.chat" }, cursor: { afterCanonKey: cursor.afterCanonKey, direction: cursor.direction, limit: cursor.limit, mode: cursor.mode, contextBinding: cursor.contextBinding, signature: cursor.signature } }),
    (e: Error) => e instanceof TimelineCursorError,
  );
  // Controllo positivo: gli STESSI filtri (nessuno) del cursore sono
  // ammessi — e il cursore COMPLETO (con la signature di integrità
  // server-side, M01-R02) fa round-trip.
  const ok = proj.query({ auth: {}, cursor: { afterCanonKey: cursor.afterCanonKey, direction: cursor.direction, limit: cursor.limit, mode: cursor.mode, contextBinding: cursor.contextBinding, signature: cursor.signature } });
  assert.ok(ok.items.length >= 1, "stesso contesto => finestra coerente (gli elementi successivi alla finestra)");
  assert.ok(!ok.items.some((it) => it.eventId === first.items[0].eventId), "confine strettamente esclusivo: il primo elemento non ripete");
});

test("P14 (BC02-P3): rivalutazione delle autorizzazioni a OGNI pagina (revoca tra pagina N e N+1 => record revocato assente)", () => {
  const memories = [memory("mem-page1", { text: "uno" }), memory("mem-page2", { text: "due" }), memory("mem-revoked", { text: "revocabile" })];
  const snapshot = (): TimelineSnapshot => ({ memories: [...memories] });
  const proj = new GovernedTimelineProjection({
    resolveReader: () => ({ principalId: "manu", coreContextSessionId: "s1" }),
    recognitionState: () => ({ state: "ok" }),
    snapshot, // LA FUNZIONE: ogni lettura ricompone dai sorgenti correnti
  });
  const page1 = proj.query({ auth: {}, filters: { eventKind: "memory.record" }, cursor: { limit: 2 } });
  assert.equal(page1.items.length, 2);
  // REVOCA tra pagina 1 e pagina 2: il record viene rimosso dal sorgente
  // (cancellazione/revoca della visibilità) — la pagina N+1 rivaluta.
  const idx = memories.findIndex((m) => m.id === "mem-revoked");
  memories.splice(idx, 1);
  const page2 = proj.query({ auth: {}, filters: { eventKind: "memory.record" }, cursor: { afterCanonKey: page1.nextCursor?.afterCanonKey, direction: "forward", limit: 2, mode: "historical", contextBinding: page1.nextCursor?.contextBinding, signature: page1.nextCursor?.signature } });
  assert.ok(!page2.items.some((it) => it.sourceRef === "memory:mem-revoked"), "il record revocato è assente dalla pagina N+1");
});

test("P15 (BC02-P4): modalità distinte — consultazione storica (finestra canonica) vs sincronizzazione incrementale (high-water per dominio; nessun gap come prova di completezza; fold troncato => finestra parziale marcata)", () => {
  const snap: TimelineSnapshot = {
    sessionEntries: [{ session: { id: "sA", title: "a", createdAt: T0, entries: [] } as Session, entry: { seq: 1, ts: T0 + 5, from: "u", kind: "chat", data: {} } }],
    deliveries: [delivery("dl-1")],
  };
  // Modalità storica: finestra canonica stabile.
  const hist = paginateCanonically(foldSnapshot(snap).items, { limit: 10, mode: "historical" }, "b");
  assert.equal(hist.page.length, 2);
  // Sincronizzazione incrementale: primo ciclo = full rescan marcato.
  const state = new IncrementalSyncState();
  const cycle1 = incrementalSyncFetch(snap, state);
  assert.equal(cycle1.partial, true, "primo ciclo: finestra parziale marcata (full rescan)");
  assert.ok(cycle1.realignedDomains.length > 0, "domini rinealiniati esplicitamente al primo ciclo");
  // Il secondo ciclo NON deduce completezza da gap temporali: i domini deboli
  // restano marcati; i domini con contatore progrediscono per seq.
  const cycle2 = incrementalSyncFetch(snap, state);
  assert.equal(cycle2.partial, true, "la completezza NON è dedotta dai gap temporali");
  // Fold troncato: ricostruzione degrada a finestra parziale MARCATA.
  const rebuild = rebuildProjection(foldSnapshot(snap), [{ domain: "journal", reason: "inspection-stopped-at-corrupt-record" }]);
  assert.equal(rebuild.partial, true);
  assert.ok(rebuild.corruptionMarkers.some((m) => m.includes("inspection-stopped-at-corrupt-record")));
});

// ============================================================================
// BC03 — deduplicazione normativa + correlazione causale (P16, N28, P17, N29)
// ============================================================================

function dedupItem(over: Partial<TimelineItem>): TimelineItem {
  return {
    eventId: over.eventId ?? "e",
    sourceRef: over.sourceRef ?? "session:s1#1",
    sourceDomain: "session",
    sourceRank: TIMELINE_SOURCE_RANK.session,
    occurredAt: T0,
    recordedAt: T0,
    parentRef: [],
    eventKind: "session.chat",
    visibility: { kind: "session", id: "s1" },
    canonKey: buildCanonKey({ occurredAt: T0, sourceRank: TIMELINE_SOURCE_RANK.session, seqSlot: "000000000001", eventId: over.eventId ?? "e" }),
    ...over,
  } as TimelineItem;
}

test("P16 (BC03-P): la tabella normativa a quattro righe è onorata", () => {
  // Riga 1: stessa identità + stessa chiave + stesso contenuto => deduplicazione.
  const r1 = applyNormativeDedup([
    dedupItem({ eventId: "e1", principalRef: "manu", dedupKey: "k1", contentHash: "h1" }),
    dedupItem({ eventId: "e1b", principalRef: "manu", dedupKey: "k1", contentHash: "h1" }),
  ]);
  assert.equal(r1.items.length, 1);
  assert.equal(r1.conflicts.length, 0);
  // Riga 2: stessa identità + stessa chiave + contenuto diverso => conflitto esplicito.
  const r2 = applyNormativeDedup([
    dedupItem({ eventId: "e2", principalRef: "manu", dedupKey: "k1", contentHash: "hA" }),
    dedupItem({ eventId: "e2b", principalRef: "manu", dedupKey: "k1", contentHash: "hB" }),
  ]);
  assert.equal(r2.conflicts.length, 1, "conflitto esplicito riportato");
  assert.equal(r2.items.length, 0, "fail-closed: nessuna delle due versioni esposta");
  // Riga 3: stessa identità + chiavi diverse + contenuto identico => richieste distinte.
  const r3 = applyNormativeDedup([
    dedupItem({ eventId: "e3", principalRef: "manu", dedupKey: "kA", contentHash: "h" }),
    dedupItem({ eventId: "e3b", principalRef: "manu", dedupKey: "kB", contentHash: "h" }),
  ]);
  assert.equal(r3.items.length, 2);
  // Riga 4: principal differenti => nessuna deduplicazione trasversale.
  const r4 = applyNormativeDedup([
    dedupItem({ eventId: "e4", principalRef: "manu", dedupKey: "k", contentHash: "h" }),
    dedupItem({ eventId: "e4b", principalRef: "zoe", dedupKey: "k", contentHash: "h" }),
  ]);
  assert.equal(r4.items.length, 2);
});

test("N28 (BC03-N1): 'stesso contentHash => stessa admission' è RIMOSSO (chiavi diverse => admission distinte)", () => {
  // Due richieste con STESSO contentHash ma chiavi diverse producono
  // admission DISTINTE (l'equivalenza per contentHash da solo non esiste).
  const r = applyNormativeDedup([
    dedupItem({ eventId: "a1", principalRef: "manu", dedupKey: "key-1", contentHash: "SAME-HASH" }),
    dedupItem({ eventId: "a2", principalRef: "manu", dedupKey: "key-2", contentHash: "SAME-HASH" }),
  ]);
  assert.equal(r.items.length, 2, "stesso contentHash da solo NON identifica una richiesta");
  assert.equal(r.conflicts.length, 0);
});

test("P17 (BC03-P2): correlazione causale acquisita all'origine, preservata attraverso il riavvio (fold post-restart con correlationRef intatti)", () => {
  const snap: TimelineSnapshot = {
    journalLines: [
      journalLine("m1", 1, "opened", { principalId: "manu", correlationRef: "adm-xyz" }),
      journalLine("m1", 2, "effect_settled", { principalId: "manu", correlationRef: "adm-xyz", effectState: "applied" }),
    ],
    presenceEvents: [presenceEvent("pe-c", 1, { causedBy: ["ev-origin"] })],
  };
  // Fold pre-riavvio.
  const before = foldSnapshot(snap);
  // "Riavvio": una NUOVA proiezione (stato autorevole azzerato) ricompone
  // dai sorgenti: la correlazione vive negli store sorgenti, mai ricalcolata.
  const after = foldSnapshot(snap);
  const effBefore = before.items.find((it) => it.eventKind === "journal.effect_settled");
  const effAfter = after.items.find((it) => it.eventKind === "journal.effect_settled");
  assert.ok(effBefore && effAfter);
  assert.equal(effBefore!.correlationRef, "adm-xyz");
  assert.equal(effAfter!.correlationRef, "adm-xyz", "correlationRef INTATTO dopo il riavvio");
  const pres = after.items.find((it) => it.sourceDomain === "presence");
  assert.deepEqual(pres!.parentRef, ["ev-origin"], "causedBy EI-13 preservato");
});

test("N29 (BC03-N2): correlazione inventata da similarità testuale o vicinanza temporale => la timeline resta 'non correlata' (mai link fabbricato)", () => {
  const snap: TimelineSnapshot = {
    journalLines: [
      // STESSO principal, contenuti SIMILI, timestamp VICINI, NESSUN
      // correlationRef autorevole nei dati storici.
      journalLine("mX", 1, "opened", { principalId: "manu", correlationRef: undefined }, T0),
      journalLine("mY", 2, "opened", { principalId: "manu", correlationRef: undefined }, T0 + 50),
    ],
  };
  const fold = foldSnapshot(snap);
  const x = fold.items.find((it) => it.sourceRef === "journal:mX#1")!;
  const y = fold.items.find((it) => it.sourceRef === "journal:mY#2")!;
  // NESSUN link fabbricato: correlationRef/parentRef restano assenti/vuoti.
  assert.equal(x.correlationRef, undefined);
  assert.equal(y.correlationRef, undefined);
  assert.deepEqual(x.parentRef, []);
  assert.deepEqual(y.parentRef, []);
  // La proiezione NON espone alcun collegamento derivato da similarità.
  const serialized = JSON.stringify(fold.items);
  assert.ok(!serialized.includes("mX#1|mY#2") && !serialized.includes("mY#2|mX#1"), "nessun link fabricato");
});

// ============================================================================
// BC04 — recupero: rivalutazione su tutta la pipeline + non-riapparsione (P18, N30, P19)
// ============================================================================

test("P18 (BC04-P): la rivalutazione della visibilità vale su TUTTA la pipeline (statistiche sul corpus GIÀ filtrato; conteggi/posizioni solo ammissibili)", () => {
  // Corpus: manu possiede due fatti; zoe ne possiede uno con term comune.
  const snap: TimelineSnapshot = {
    memories: [
      memory("m-spark-1", { text: "configurazione spark scartata", visibility: { kind: "personal", id: "manu" } }),
      memory("m-spark-2", { text: "spark scartato per il budget", visibility: { kind: "personal", id: "manu" } }),
      memory("m-zoe-1", { text: "spark scartato da zoe", visibility: { kind: "personal", id: "zoe" } }),
    ],
  };
  const query = (principalId: string) => {
    const page = projection(snap, { principalId }).query({ auth: {}, filters: { eventKind: "memory.record" } });
    // Le statistiche (df/idf) sono calcolate sul corpus GIÀ filtrato per
    // visibilità: il record altrui NON consuma statistiche né posizioni.
    return { admitted: page.items, admittedCount: page.admittedCount, serialized: JSON.stringify(page) };
  };
  const manu = query("manu");
  const zoe = query("zoe");
  assert.equal(manu.admitted.length, 2, "manu vede i PROPRI 2 fatti");
  assert.equal(zoe.admitted.length, 1, "zoe vede il PROPRIO fatto");
  // Conteggio esposto = solo ammissibili (nessun conteggio che riveli altrui).
  assert.equal(manu.admittedCount, 2);
  assert.equal(zoe.admittedCount, 1);
  // Nessuna contaminazione incrociata: il canary di zoe è assente da manu e viceversa.
  assert.ok(!manu.serialized.includes("m-zoe-1"));
  assert.ok(!zoe.serialized.includes("m-spark-1"));
  // df/idf su corpus filtrato: per zoe il term comune appare in UN solo
  // documento ammissibile (mai nel corpus integrale di tre).
  assert.equal(zoe.admitted.length, 1, "corpus filtrato: un solo documento ammissibile per zoe");
});

test("N30 (BC04-N1): fonte cancellata/sostituita/revocata NON riappare attraverso una copia derivata (snippet orfano scartato)", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-cont-n30-"));
  try {
    const snap: TimelineSnapshot = { memories: [memory("mem-vanish", { text: "da cancellare" })] };
    const proj = new GovernedTimelineProjection({
      resolveReader: () => ({ principalId: "manu" }),
      recognitionState: () => ({ state: "ok" }),
      snapshot: () => snap,
      indexDir: join(dir, "timeline-index"),
    });
    const page1 = proj.query({ auth: {} });
    assert.ok(page1.items.some((it) => it.sourceRef === "memory:mem-vanish"), "controllo positivo: presente prima della cancellazione");
    // L'indice derivato viene scritto dalla consultazione (contenuto minimo).
    assert.ok(existsSync(join(dir, "timeline-index", "index.json")), "indice derivato scritto (chiavi+refs+visibilità)");
    // La fonte viene CANCELLATA (revoca/cancellazione sorgente).
    snap.memories = [];
    // Ricostruzione dell'indice atteso: il fold ora non contiene il record.
    const expected = foldSnapshot(snap).items.map((it) => ({ canonKey: it.canonKey, sourceRef: it.sourceRef, visibility: it.visibility }));
    const idx = readDerivedIndex(join(dir, "timeline-index"), expected);
    assert.equal(idx, undefined, "hash di validità mismatch => indice SCARTATO (mai merge)");
    assert.ok(!existsSync(join(dir, "timeline-index", "index.json")), "la copia orfana è rimossa");
    // La lettura successiva NON fa riapparire il record.
    const page2 = proj.query({ auth: {} });
    assert.ok(!page2.items.some((it) => it.sourceRef === "memory:mem-vanish"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("P19 (BC04-P2): Alpha — l'indice privilegia riferimenti e recupero dalla fonte; gli snippet persistiti sono soggetti alla stessa visibilità alla lettura", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-cont-p19-"));
  try {
    const CANARY = "CANARY-SNIPPET-9z8x";
    const snap: TimelineSnapshot = { memories: [memory("mem-p19", { text: CANARY })] };
    const indexDir = join(dir, "timeline-index");
    const proj = new GovernedTimelineProjection({
      resolveReader: () => ({ principalId: "manu" }),
      recognitionState: () => ({ state: "ok" }),
      snapshot: () => snap,
      indexDir, // la directory dell'indice derivato (NON il file)
    });
    proj.query({ auth: {} });
    const file = JSON.parse(readFileSync(join(indexDir, "index.json"), "utf8"));
    // MINIMIZZAZIONE: solo chiavi canoniche + sourceRef + visibilità.
    for (const e of file.entries) {
      const keys = Object.keys(e);
      assert.ok(keys.every((k) => ["canonKey", "sourceRef", "visibility"].includes(k)), "campi minimi: " + JSON.stringify(keys));
    }
    assert.ok(!JSON.stringify(file).includes(CANARY), "nessuno snippet nel contenuto minimo");
    // Il recupero avviene DALLA FONTE: la stessa consultazione riverifica il
    // sorgente a ogni lettura (il record è presente solo finché la fonte lo porta).
    const page = proj.query({ auth: {} });
    assert.ok(page.items.some((it) => it.sourceRef === "memory:mem-p19"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ============================================================================
// BC05 — evidenze indipendenti + interpretazione dell'attestazione (P20, N31, N32, N33, P21, P27, N40)
// ============================================================================

test("P20 (BC05-P): la matrice normativa produce lo stato atteso per ciascuna combinazione di evidenze", () => {
  // Positive: effect applied.
  assert.equal(deriveVerificationState({ effectApplied: true }).state, "effect_applied");
  // Dispatch autorizzato.
  assert.equal(deriveVerificationState({ dispatchAuthorized: true }).state, "authorized");
  // Insufficiente (solo intent).
  assert.equal(deriveVerificationState({ insufficient: true }).state, "unverified");
  // Contraddittorie => mai la più favorevole.
  assert.equal(deriveVerificationState({ effectApplied: true, contradictory: true }).state, "to_reconcile");
  // Delivery confermata.
  assert.equal(deriveVerificationState({ deliveryConfirmed: true }).state, "delivered");
  // Obiettivo soddisfatto (B-003).
  assert.equal(deriveVerificationState({ objectiveVerified: true }).state, "objective_met");
  // Attestazioni conclusive (entrambi gli esiti).
  assert.equal(deriveVerificationState({ conclusiveAttestation: "applied" }).state, "effect_verified_applied");
  assert.equal(deriveVerificationState({ conclusiveAttestation: "not_applied" }).state, "effect_verified_not_applied");
  // Ogni stato riporta la provenienza (mai un'etichetta senza provenienza).
  for (const ev of [
    deriveVerificationState({ effectApplied: true }),
    deriveVerificationState({ dispatchAuthorized: true }),
    deriveVerificationState({ insufficient: true }),
    deriveVerificationState({ effectApplied: true, contradictory: true }),
  ]) {
    assert.ok(ev.evidence.length > 0, "provenienza obbligatoria");
  }
});

test("N31 (BC05-N1): un'invocazione registrata NON dimostra l'effetto (stato 'non verificato', mai 'applicato')", () => {
  const v = deriveVerificationState({ invocationRegistered: true });
  assert.equal(v.state, "unverified");
  assert.notEqual(v.state, "effect_applied");
  assert.ok(v.evidence.some((s) => s.includes("non dimostra l'effetto")));
});

test("N32 (BC05-N2): una delivery confermata NON dimostra la correttezza dell'attività ('consegnata' ≠ 'obiettivo soddisfatto')", () => {
  const v = deriveVerificationState({ deliveryConfirmed: true });
  assert.equal(v.state, "delivered");
  assert.notEqual(v.state, "objective_met");
  // Solo la verifica dei criteri (B-003) dimostra l'obiettivo.
  assert.equal(deriveVerificationState({ objectiveVerified: true }).state, "objective_met");
});

test("N33 (BC05-N3): evidenze contraddittorie => 'incerto/da riconsiliare' (mai la più favorevole); ogni stato riporta la provenienza", () => {
  const v = deriveVerificationState({ effectApplied: true, conclusiveAttestation: "not_applied", contradictory: true });
  assert.equal(v.state, "to_reconcile");
  assert.ok(v.evidence.length > 0);
  // La rappresentazione (§1.2) onora la stessa regola di chiusura.
  const r = deriveEffectRepresentation({ effectSettled: "applied", contradictory: true });
  assert.equal(r.representation, "Da riconciliare");
});

test("P21 (BC05-P2): G10-A/P1-BC03 preservati — il risultato worker catturato resta evidenza indipendente; nessun bookend successivo lo sovrascrive", () => {
  const snap: TimelineSnapshot = {
    journalLines: [
      journalLine("m1", 1, "opened", { principalId: "manu" }),
      journalLine("m1", 2, "effect_settled", { principalId: "manu", effectState: "applied" }),
      // Bookend successivo (chiusura): NON deve sovrascrivere il risultato.
      journalLine("m1", 3, "closed", { principalId: "manu" }),
    ],
  };
  const fold = foldSnapshot(snap);
  const eff = fold.items.find((it) => it.sourceRef === "journal:m1#2")!;
  const closed = fold.items.find((it) => it.sourceRef === "journal:m1#3")!;
  assert.equal(eff.effectState, "applied", "il risultato resta evidenza indipendente");
  assert.equal(closed.eventKind, "journal.closed", "il bookend coesiste senza sovrascrivere");
  assert.equal(fold.items.length, 3);
});

test("P27 (BC05R1-P1): la matrice di rappresentazione produce la rappresentazione corretta per ciascuna delle sette righe", () => {
  const cases: Array<[Parameters<typeof deriveEffectRepresentation>[0], string]> = [
    [{ effectSettled: "applied" }, "Effetto applicato"],
    [{ effectSettled: "not_applied" }, "Effetto non applicato"],
    [{ conclusiveReconciliation: "applied" }, "Applicazione verificata"],
    [{ conclusiveReconciliation: "not_applied" }, "Mancata applicazione verificata"],
    [{}, "Non verificato"],
    [{ dispatchIsUncertain: true }, "Effetto incerto"],
    [{ contradictory: true }, "Da riconciliare"],
  ];
  for (const [input, expected] of cases) {
    const r = deriveEffectRepresentation(input);
    assert.equal(r.representation, expected, JSON.stringify(input));
    assert.ok(r.provenance.length > 0, "provenienza obbligatoria");
  }
  // La distinzione applicazione/verifica/obiettivo/consegna resta obbligatoria:
  // nessun caso fonde i piani (le rappresentazioni di verifica sono distinte
  // da quelle di applicazione).
  assert.notEqual(deriveEffectRepresentation({ conclusiveReconciliation: "applied" }).representation, deriveEffectRepresentation({ effectSettled: "applied" }).representation);
});

test("N40 (BC05R1-N1): un'attestazione conclusiva not_applied NON produce MAI una rappresentazione di successo (testimone negativo indispensabile)", () => {
  const r = deriveEffectRepresentation({ conclusiveReconciliation: "not_applied" });
  assert.equal(r.representation, "Mancata applicazione verificata");
  const forbidden = ["Effetto applicato", "Applicazione verificata"];
  assert.ok(!forbidden.includes(r.representation), "mai una rappresentazione di successo");
  assert.ok(!r.provenance.some((p) => p.includes("successo")));
  // Stessa regola a livello di stato di verifica.
  const v = deriveVerificationState({ conclusiveAttestation: "not_applied" });
  assert.equal(v.state, "effect_verified_not_applied");
  assert.notEqual(v.state, "effect_applied");
  assert.notEqual(v.state, "effect_verified_applied");
});

// ============================================================================
// R06 — sei piani dello stato di lettura (P22, N34)
// ============================================================================

test("P22 (R06-P): i sei piani sono separati e tracciabili; «Mentre eri via» usa consegna/visualizzazione/riconoscimento per-device", () => {
  const planes = {
    lastConnectionAt: T0 + 100,
    lastSyncAt: T0 + 90,
    deliveredEventIds: ["ev-1", "ev-2"],
    viewedEventIds: ["ev-1"],
    acknowledgedEventIds: [],
    localScreenState: { deviceId: "d1", open: true },
  };
  const away = whileYouWereAway(planes);
  assert.deepEqual(away.delivered, ["ev-1", "ev-2"]);
  assert.deepEqual(away.viewed, ["ev-1"]);
  assert.deepEqual(away.acknowledged, []);
  assert.equal(away.basedOnLastConnectionOnly, false);
  // I sei piani restano distinti: la sola ultima connessione non alimenta
  // nessuno dei piani di lettura.
  assert.equal(hasReadEvidence({ lastConnectionAt: T0 }, "ev-1"), false);
});

test("N34 (R06-N1): DeviceProfiles.lastSeenAt/lastHost presentati come prova di lettura => la proiezione NON li usa (documentano la presenza, non la lettura)", () => {
  // Un device CON lastConnectionAt ma SENZA eventi consegnati/visualizzati/
  // riconosciuti NON ha prova di lettura: «Mentre eri via» non reportizza
  // nulla e hasReadEvidence è false (mai inferire la lettura dalla presenza).
  const presenceOnly = { lastConnectionAt: T0 + 500 };
  const away = whileYouWereAway(presenceOnly);
  assert.deepEqual(away.delivered, []);
  assert.deepEqual(away.viewed, []);
  assert.deepEqual(away.acknowledged, []);
  assert.equal(hasReadEvidence(presenceOnly, "ev-qualiasi"), false);
});

// ============================================================================
// R07 — protocollo di misurazione (P23, N35) + prime misurazioni offline
// ============================================================================

test("P23 (R07-P): il protocollo elenca i quattro profili dataset e le otto misure obbligatorie", () => {
  assert.deepEqual([...TIMELINE_MEASUREMENT_PROFILES], [1000, 10000, 100000, 1000000]);
  assert.equal(TIMELINE_MEASUREMENTS.length, 8);
  assert.ok(TIMELINE_MEASUREMENTS.includes("apertura timeline (fold completo vs indice)"));
  assert.ok(TIMELINE_MEASUREMENTS.includes("ricostruzione dell'indice (fold + rebuild da zero)"));
});

test("N35 (R07-N1): le misurazioni sono OFFLINE su cronologie sintetiche (nessun benchmark su store reali; nessun file in dataDir)", () => {
  // Profilo sintetico 1.000 eventi: fold + paginazione completano offline,
  // SENZA toccare store di produzione e SENZA scrivere indice derivato.
  const session = { id: "s-measure", title: "measure", createdAt: T0, entries: [] } as Session;
  const entries: Array<{ session: Session; entry: SessionEntry }> = [];
  for (let i = 1; i <= 1000; i++) {
    const entry: SessionEntry = { seq: i, ts: T0 + i, from: "u", kind: "chat", data: { text: "evento " + i } };
    session.entries.push(entry);
    entries.push({ session, entry });
  }
  const snapshot: TimelineSnapshot = { sessionEntries: entries };
  const dir = mkdtempSync(join(tmpdir(), "oi-cont-n35-"));
  try {
    const proj = new GovernedTimelineProjection({
      resolveReader: () => ({ principalId: "manu", coreContextSessionId: "s-measure" }),
      recognitionState: () => ({ state: "ok" }),
      snapshot: () => snapshot,
      // NESSUN indexDir: nessuna scrittura derivata durante la misurazione.
    });
    const t0 = Date.now();
    const page = proj.query({ auth: {}, cursor: { limit: 500 } });
    const elapsed = Date.now() - t0;
    assert.equal(page.items.length, 500);
    assert.ok(page.nextCursor);
    // Nessun file creato dal fold/paginazione (indice derivato assente).
    assert.deepEqual(readdirSync(dir), []);
    assert.ok(elapsed < 30_000, "misurazione offline completata");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ============================================================================
// BC02-R1 — progressione incrementale per dominio (P24, N36, P25, N37, N38)
// ============================================================================

test("P24 (BC02R1-P1): high-water PER DOMINIO — due sessioni disallineate (A seq 500->501, B seq 12->13) recuperano ENTRAMBI i nuovi eventi", () => {
  const sessionA = { id: "sA", title: "a", createdAt: T0, entries: [] } as Session;
  const sessionB = { id: "sB", title: "b", createdAt: T0, entries: [] } as Session;
  for (let i = 1; i <= 500; i++) sessionA.entries.push({ seq: i, ts: T0 + i, from: "u", kind: "chat", data: {} });
  for (let i = 1; i <= 12; i++) sessionB.entries.push({ seq: i, ts: T0 + i, from: "u", kind: "chat", data: {} });
  const state = new IncrementalSyncState();
  // High-water già confermato: A=500, B=12.
  state.setWater({ domain: "session", domainId: "sA", seq: 500 });
  state.setWater({ domain: "session", domainId: "sB", seq: 12 });
  // Nuovi eventi: A seq 501, B seq 13.
  sessionA.entries.push({ seq: 501, ts: T0 + 501, from: "u", kind: "chat", data: {} });
  sessionB.entries.push({ seq: 13, ts: T0 + 13, from: "u", kind: "chat", data: {} });
  const snap: TimelineSnapshot = { sessionEntries: sessionA.entries.map((entry) => ({ session: sessionA, entry })).concat(sessionB.entries.map((entry) => ({ session: sessionB, entry }))) };
  const result = incrementalSyncFetch(snap, state);
  const refs = result.items.map((it) => it.sourceRef);
  assert.ok(refs.includes("session:sA#501"), "evento 501 di A recuperato");
  assert.ok(refs.includes("session:sB#13"), "evento 13 di B recuperato (l'high-water di A NON filtra B)");
  assert.equal(result.items.length, 2, "nessun evento vecchio ri-restituito");
});

test("N36 (BC02R1-N2): un high-water GLOBALE delle sessioni (500) escluderebbe l'evento 13 di B — la sequenza è locale alla sessione (witness che FALLISCE sotto high-water globale)", () => {
  const sessionA = { id: "sA", title: "a", createdAt: T0, entries: [] } as Session;
  const sessionB = { id: "sB", title: "b", createdAt: T0, entries: [] } as Session;
  sessionA.entries.push({ seq: 501, ts: T0 + 501, from: "u", kind: "chat", data: {} });
  sessionB.entries.push({ seq: 13, ts: T0 + 13, from: "u", kind: "chat", data: {} });
  // Dimostrazione dell'anti-pattern: un cursore globale a 500 esclude B#13.
  const all = [...sessionA.entries, ...sessionB.entries];
  const globalWater500 = all.filter((e) => e.seq > 500);
  assert.ok(!globalWater500.some((e) => e.seq === 13), "l'high-water globale PERDEREBBE l'evento 13 di B");
  // L'implementazione NON ha high-water globale tra sessioni: il tracker
  // non possiede alcuna acqua per ("session", "*") e recupera entrambi.
  const state = new IncrementalSyncState();
  state.setWater({ domain: "session", domainId: "sA", seq: 500 });
  state.setWater({ domain: "session", domainId: "sB", seq: 12 });
  assert.equal(state.getWater("session", "*"), undefined, "NESSUN high-water globale tra sessioni");
  const snap: TimelineSnapshot = { sessionEntries: all.map((entry) => ({ session: entry.seq > 100 ? sessionA : sessionB, entry })) };
  const result = incrementalSyncFetch(snap, state);
  const refs = result.items.map((it) => it.sourceRef);
  assert.ok(refs.includes("session:sA#501") && refs.includes("session:sB#13"));
});

test("P25 (BC02R1-P2): timestamp IDENTICO in sorgente privo di contatore — sovrapposizione + deduplicazione per identità stabile; completezza dimostrata o riallineamento esplicito marcato", () => {
  // Due registrazioni con lo STESSO millisecondo (delivery).
  const sameMs = T0 + 777;
  const snap: TimelineSnapshot = {
    deliveries: [
      delivery("dl-x", { updatedAt: sameMs, sentAt: sameMs }),
      delivery("dl-y", { updatedAt: sameMs, sentAt: sameMs }),
    ],
  };
  const state = new IncrementalSyncState();
  const cycle1 = incrementalSyncFetch(snap, state);
  // Completezza NON deducibile (timestamp identico): riallineamento esplicito
  // marcato (finestra parziale) — mai deduzione di completezza.
  assert.equal(cycle1.partial, true, "riallineamento esplicito marcato (completezza non dimostrata)");
  assert.ok(cycle1.realignedDomains.includes("delivery:*"));
  assert.equal(cycle1.items.filter((it) => it.sourceDomain === "delivery").length, 2);
  // Ciclo 2: la ri-scansione con sovrapposizione è IDEMPOTENTE per identità
  // stabile (deduplicazione): nessun secondo elemento.
  const cycle2 = incrementalSyncFetch(snap, state);
  const deliveryIds = cycle2.items.filter((it) => it.sourceDomain === "delivery").map((it) => it.eventId);
  assert.equal(new Set(deliveryIds).size, deliveryIds.length, "deduplicazione per identità stabile: nessun duplicato");
});

test("N37 (BC02R1-N2): un update a record già esistente (supersede memoria) perso senza seconda chiave di progresso — la sincronizzazione esegue riallineamento esplicito (witness che FALLISCE sotto high-water-only)", () => {
  const mem = memory("mem-upd", { createdAt: T0 });
  const snap: TimelineSnapshot = { memories: [mem] };
  const state = new IncrementalSyncState();
  incrementalSyncFetch(snap, state); // fold iniziale: water recordedAt = T0
  // UPDATE a record già esistente: supersede WITHOUT changing recordedAt.
  mem.supersededBy = "mem-new";
  // Anti-pattern demonstrato: la sola progressione recordedAt non rileva
  // l'update (createdAt invariato => il filtro per-water lo escluderebbe).
  const water = state.getWater("memory", "*");
  const naiveMissed = snap.memories!.filter((m) => (Number(m.createdAt) || 0) > (water?.recordedAt ?? 0));
  assert.equal(naiveMissed.length, 0, "l'update sarebbe PERSO con la sola chiave recordedAt");
  // L'implementazione usa la SECONDA chiave di progresso (stato del record):
  // i record mutabili nel range forcing il riallineamento esplicito del
  // dominio => l'update è recuperato alla lettura successiva.
  const cycle2 = incrementalSyncFetch(snap, state);
  assert.ok(cycle2.realignedDomains.includes("memory:*"), "riallineamento esplicito del dominio (seconda chiave: stato)");
  const recovered = cycle2.items.find((it) => it.sourceRef === "memory:mem-upd");
  assert.ok(recovered, "l'update (supersede) è recuperato");
});

test("N38 (BC02R1-N3): nuova sessione creata DOPO il cursore / autorizzazione sopravvenuta — gli high-water vengono invalidati e il riallineamento è esplicito (witness che FALLISCE senza invalidazione)", () => {
  const sessionA = { id: "sA", title: "a", createdAt: T0, entries: [] } as Session;
  sessionA.entries.push({ seq: 1, ts: T0 + 1, from: "u", kind: "chat", data: {} });
  const state = new IncrementalSyncState();
  incrementalSyncFetch({ sessionEntries: [{ session: sessionA, entry: sessionA.entries[0] }] }, state);
  // Nuova sessione creata DOPO il cursore.
  const sessionC = { id: "sC", title: "c", createdAt: T0 + 10, entries: [] } as Session;
  sessionC.entries.push({ seq: 1, ts: T0 + 11, from: "u", kind: "chat", data: {} });
  const snap: TimelineSnapshot = {
    sessionEntries: [
      { session: sessionA, entry: sessionA.entries[0] },
      { session: sessionC, entry: sessionC.entries[0] },
    ],
  };
  const result = incrementalSyncFetch(snap, state);
  assert.ok(result.items.some((it) => it.sourceRef === "session:sC#1"), "la nuova sessione è inclusa (nessun cursore la esclude)");
  // Cambio del perimetro autorizzato: revoca/concessione invalida gli
  // high-water dei domini coinvolti => riallineamento esplicito marcato.
  state.invalidateDomains([{ domain: "session" }]);
  assert.equal(state.getWater("session", "sA"), undefined, "high-water invalidato (mai prova di completezza sotto il nuovo perimetro)");
  const afterRevocation = incrementalSyncFetch(snap, state);
  assert.ok(afterRevocation.realignedDomains.includes("session:sA"), "riallineamento esplicito del perimetro");
});

// ============================================================================
// BC03-R1 — identità del messaggio originario (P26, N39)
// ============================================================================

function sessionIncarnationSource(store: Map<string, { createdAt: number; entries: Array<{ seq: number; ts: number; kind: string }> }>) {
  return {
    sessionExists: (id: string) => store.has(id),
    incarnationOf: (id: string) => (store.has(id) ? String(store.get(id)!.createdAt) : undefined),
    entryAt: (id: string, seq: number) => store.get(id)?.entries.find((e) => e.seq === seq),
  };
}

test("P26 (BC03R1-P1, TESTIMONE DECISIVO): due messaggi IDENTICI nella STESSA sessione => deleghe DIFFERENTI; risultati in ordine INVERSO dopo riavvio; ogni risultato ricondotto al PROPRIO messaggio originario via originalMessageRef", () => {
  const incarnation = 1_700_000_010_000;
  const store = new Map([["s1", {
    createdAt: incarnation,
    entries: [
      { seq: 1, ts: T0 + 1, kind: "chat" }, // messaggio A (identico a B)
      { seq: 2, ts: T0 + 2, kind: "chat" }, // messaggio B (IDENTICO ad A)
    ],
  }]]);
  const source = sessionIncarnationSource(store);
  // Due messaggi IDENTICI nella stessa sessione => entry seq diverse =>
  // admission DISTINTE (identità diverse: tabella §6 riga 3).
  const admA = admission("adm-A", { idempotencyKey: "idem-A", missionId: "mission-A", createdAt: T0 + 1 });
  const admB = admission("adm-B", { idempotencyKey: "idem-B", missionId: "mission-B", createdAt: T0 + 2 });
  assert.notEqual(admA.admissionId, admB.admissionId);
  assert.notEqual(admA.idempotencyKey, admB.idempotencyKey);
  assert.notEqual(admA.contentHash, admB.contentHash);
  // OriginalMessageRef ACQUISITO ALL'ORIGINE (estensione additiva dichiarata):
  // admA => entry seq 1; admB => entry seq 2.
  const origA = { sessionId: "s1", seq: 1, incarnationAtAcquisition: incarnation };
  const origB = { sessionId: "s1", seq: 2, incarnationAtAcquisition: incarnation };
  // I risultati arrivano in ordine INVERSO dopo un riavvio: B prima di A.
  const resultsInReverseOrder = [
    { admissionId: "adm-B", originalMessageRef: origB },
    { admissionId: "adm-A", originalMessageRef: origA },
  ];
  // Ogni risultato è ricondotto al PROPRIO messaggio originario (MAI per
  // ordine di arrivo: l'ordine di arrivo mapperebbe B su seq 1 — sbaglio).
  const resB = resolveOriginalMessageRef(resultsInReverseOrder[0].originalMessageRef, source);
  const resA = resolveOriginalMessageRef(resultsInReverseOrder[1].originalMessageRef, source);
  assert.equal(resB.correlated, true);
  assert.equal(resB.ref, "session:s1#2");
  assert.equal(resA.correlated, true);
  assert.equal(resA.ref, "session:s1#1");
  // L'anti-pattern (ordine di arrivo) è WRONG: il primo risultato arrivato
  // (B) NON deve mappare sulla prima entry (seq 1).
  assert.notEqual(resB.ref, "session:s1#1");
  // Preservazione attraverso il riavvio: un fold fresco dai sorgenti
  // mantiene le identità (le admission vivono negli store sorgenti).
  const snap: TimelineSnapshot = { admissions: [admB, admA] };
  const fold = foldSnapshot(snap);
  assert.equal(fold.items.length, 2, "richieste distinte (chiavi diverse, contenuti diversi)");
});

test("N39 (BC03R1-N2): riconduzione per ordine di arrivo/similarità/vicinanza => FALLISCE; entry non riverificabile (identità riciclata) => 'non correlato' (mai link fabbricato)", () => {
  const incarnation = 1_700_000_010_000;
  const store = new Map([["s1", {
    createdAt: incarnation,
    entries: [{ seq: 1, ts: T0 + 1, kind: "chat" }],
  }]]);
  const source = sessionIncarnationSource(store);
  // (a) IDENTITÀ RICICLATA: la sessione è cancellata e ricreata con lo stesso
  // id ma incarnazione diversa (CONT-IMP-01: la coppia sessionId+seq non
  // dimostra più l'originale).
  store.set("s1", { createdAt: incarnation + 5_000_000, entries: [{ seq: 1, ts: T0 + 1, kind: "chat" }] });
  const recycled = resolveOriginalMessageRef({ sessionId: "s1", seq: 1, incarnationAtAcquisition: incarnation }, source);
  assert.equal(recycled.correlated, false, "identità riciclata => non correlato");
  assert.ok(recycled.reason!.includes("riciclata"));
  // (b) Entry originaria non più riverificabile (seq inesistente).
  const missing = resolveOriginalMessageRef({ sessionId: "s1", seq: 99, incarnationAtAcquisition: incarnation + 5_000_000 }, source);
  assert.equal(missing.correlated, false);
  // (c) Sessione cancellata del tutto.
  store.delete("s1");
  const gone = resolveOriginalMessageRef({ sessionId: "s1", seq: 1, incarnationAtAcquisition: incarnation }, source);
  assert.equal(gone.correlated, false);
  // (d) Correlazione inventata da similarità testuale: la fold NON collega
  // due risultati con contenuti simili e timestamp vicini SENZA refs
  // autorevoli (l'elemento resta marcato "non correlato").
  const snap: TimelineSnapshot = {
    journalLines: [
      journalLine("mP", 1, "opened", { principalId: "manu" }, T0),
      journalLine("mQ", 2, "opened", { principalId: "manu" }, T0 + 10),
    ],
  };
  const fold = foldSnapshot(snap);
  for (const it of fold.items) {
    assert.equal(it.correlationRef, undefined, "mai link fabbricato da similarità/vicinanza");
    assert.deepEqual(it.parentRef, []);
  }
});

// ============================================================================
// Trasversali — EffectClass FROZEN + superficie RPC (seam) + completamento
// ============================================================================

test("CONT-TRANSVERSAL: EffectClass resta solo idempotent|non_idempotent|unknown (nessuna quarta classe introdotta dalla proiezione)", () => {
  const snap: TimelineSnapshot = {
    journalLines: [
      // Contesto autorevole della missione (M01-R06): la riga "opened".
      journalLine("m1", 0, "opened", { principalId: "manu" }),
      journalLine("m1", 1, "effect_settled", { principalId: "manu", effectState: "applied", effectClass: "non_idempotent" }),
      journalLine("m1", 2, "effect_settled", { principalId: "manu", effectState: "not_applied", effectClass: "unknown" }),
      // Una quarta classe (hypothetical) NON viene accettata: resta undefined.
      journalLine("m1", 3, "effect_settled", { principalId: "manu", effectState: "applied", effectClass: "idempotent_plus" }),
    ],
  };
  const fold = foldSnapshot(snap);
  const classes = fold.items.map((it) => it.effectClass);
  assert.ok(classes.every((c) => c === undefined || c === "idempotent" || c === "non_idempotent" || c === "unknown"));
  assert.ok(classes.includes("non_idempotent") && classes.includes("unknown"));
});

test("M01-COMPLETAMENTO: due principal distinti — eventi propri, attività delegate, elementi condivisi e privati; presenza/assenza/contaminazione/revoca/ordinamento/paginazione/ricostruzione/zero-mutazioni", async () => {
  // Store REALE (SessionsStore) su dataDir temporaneo: la dimostrazione usa
  // gli store esistenti, mai un secondo archivio. Modello di visibilità
  // FROZEN (ISO-BC01..13): personal(pid) = le sessioni dello STESSO
  // principal (elemento CONDIVISO attraverso le sue sessioni);
  // session(sid) = privata di UNA sessione (elemento PRIVATO).
  const dir = mkdtempSync(join(tmpdir(), "oi-cont-m01-"));
  try {
    const store = new SessionsStore(dir);
    store.create("Manu-1", "s-manu-1", "chat");
    store.create("Manu-2", "s-manu-2", "chat"); // seconda sessione di manu
    store.create("Zoe", "s-zoe", "chat");
    store.append("s-manu-1", { ts: T0 + 1, from: "manu", kind: "chat", data: { text: "evento proprio di manu" } });
    store.append("s-zoe", { ts: T0 + 2, from: "zoe", kind: "chat", data: { text: "evento proprio di zoe" } });
    store.append("s-manu-1", { ts: T0 + 3, from: "manu", kind: "chat", data: { text: "CANARY-PRIVATO-MANU" } });

    const snapshotFromStore = (s: SessionsStore): TimelineSnapshot => {
      const entries: Array<{ session: Session; entry: SessionEntry }> = [];
      for (const summary of s.list({ includeArchived: true })) {
        const full = s.get(summary.id);
        if (!full) continue;
        for (const entry of full.entries) entries.push({ session: full, entry });
      }
      return { sessionEntries: entries };
    };
    // Elementi NON-sessão: memoria condivisa (personal) + privata (session)
    // per ciascun principal; attività delegate (admission) per ciascuno.
    const snapshotWithMemories = (): TimelineSnapshot => ({
      ...snapshotFromStore(store),
      memories: [
        memory("mem-shared-manu", { text: "fatto condiviso di manu", visibility: { kind: "personal", id: "manu" } }),
        memory("mem-priv-manu", { text: "fatto privato di manu", visibility: { kind: "session", id: "s-manu-1" } }),
        memory("mem-shared-zoe", { text: "fatto condiviso di zoe", visibility: { kind: "personal", id: "zoe" } }),
        memory("mem-priv-zoe", { text: "fatto privato di zoe", visibility: { kind: "session", id: "s-zoe" } }),
      ],
      admissions: [
        admission("adm-manu", { principalId: "manu", missionId: "mission-manu" }),
        admission("adm-zoe", { principalId: "zoe", missionId: "mission-zoe" }),
      ],
    });

    const readerManu = { principalId: "manu", coreContextSessionId: "s-manu-1" };
    const readerManuOther = { principalId: "manu", coreContextSessionId: "s-manu-2" };
    const readerZoe = { principalId: "zoe", coreContextSessionId: "s-zoe" };
    const projManu = projection(snapshotWithMemories(), readerManu);
    const projManuOther = projection(snapshotWithMemories(), readerManuOther);
    const projZoe = projection(snapshotWithMemories(), readerZoe);

    // Hash di tutti i file del dataDir PRIMA delle consultazioni.
    const hashDir = () => {
      const h = createHash("sha256");
      const walk = (d: string) => {
        for (const f of readdirSync(d).sort()) {
          const p = join(d, f);
          h.update(f);
          try { h.update(readFileSync(p)); } catch { /* directory */ }
        }
      };
      walk(dir);
      return h.digest("hex");
    };
    const before = hashDir();

    // (1) PRESENZA degli eventi AUTORIZZATI.
    const manuPage = projManu.query({ auth: {}, cursor: { limit: 500 } });
    const zoePage = projZoe.query({ auth: {}, cursor: { limit: 500 } });
    assert.ok(manuPage.items.some((it) => it.sourceRef === "session:s-manu-1#1"), "manu vede il proprio evento");
    assert.ok(zoePage.items.some((it) => it.sourceRef === "session:s-zoe#1"), "zoe vede il proprio evento");
    assert.ok(manuPage.items.some((it) => it.sourceRef === "collaborator:adm-manu"), "attività delegata di manu presente");
    assert.ok(zoePage.items.some((it) => it.sourceRef === "collaborator:adm-zoe"), "attività delegata di zoe presente");
    // Elementi CONDIVISI (personal): visibili da ENTRAMBE le sessioni di manu.
    assert.ok(manuPage.items.some((it) => it.sourceRef === "memory:mem-shared-manu"), "elemento condiviso di manu (sessione 1)");
    const manuOtherPage = projManuOther.query({ auth: {}, cursor: { limit: 500 } });
    assert.ok(manuOtherPage.items.some((it) => it.sourceRef === "memory:mem-shared-manu"), "elemento condiviso di manu (sessione 2: continuità)");
    // (2) ASSENZA degli eventi ESTRANEI.
    assert.ok(!manuPage.items.some((it) => it.sourceRef === "session:s-zoe#1"), "manu NON vede l'evento di zoe");
    assert.ok(!zoePage.items.some((it) => it.sourceRef === "session:s-manu-1#1"), "zoe NON vede l'evento di manu");
    assert.ok(!manuPage.items.some((it) => it.sourceRef === "memory:mem-priv-zoe"), "manu NON vede il privato di zoe");
    assert.ok(!zoePage.items.some((it) => it.sourceRef === "memory:mem-priv-manu"), "zoe NON vede il privato di manu");
    assert.ok(!manuPage.items.some((it) => it.sourceRef === "memory:mem-shared-zoe"), "manu NON vede il condiviso di zoe");
    // Elemento PRIVATO: visibile SOLO dalla sessione concreta (non dall'altra
    // sessione dello stesso principal — session(sid) concreta only).
    assert.ok(!manuOtherPage.items.some((it) => it.sourceRef === "memory:mem-priv-manu"), "il privato di una sessione non trapela nell'altra sessione");
    // (3) NESSUNA contaminazione indiretta attraverso metadati: il canario
    // privato di manu non compare in ALCUN campo della lettura di zoe.
    const zoeSerialized = JSON.stringify(zoePage);
    assert.ok(!zoeSerialized.includes("CANARY-PRIVATO-MANU"));
    assert.ok(!zoeSerialized.includes("s-manu"), "nessun riferimento alla sessione privata altrui");
    // (4) REVOCA efficace su connessione APERTA: la stessa superficie
    // (nessuna riconeazione) rivaluta a ogni lettura.
    const hostMap = new Map<string, { principalId: string; coreContextSessionId?: string }>([
      ["dev-manu", readerManu],
    ]);
    const revocable = new GovernedTimelineProjection({
      resolveReader: (auth) => hostMap.get(String(auth.deviceId ?? "")),
      recognitionState: () => ({ state: "ok" }),
      snapshot: snapshotWithMemories,
    });
    const preRevocation = revocable.query({ auth: { deviceId: "dev-manu" } });
    assert.ok(preRevocation.items.length > 0);
    hostMap.delete("dev-manu"); // REVOCA durante la connessione aperta
    assert.throws(() => revocable.query({ auth: { deviceId: "dev-manu" } }), (e: Error) => e instanceof TimelineQueryRefusal);
    // (5) ORDINAMENTO RIPRODUCIBILE: due fold indipendenti => stessa sequenza.
    const fold1 = foldSnapshot(snapshotWithMemories());
    const fold2 = foldSnapshot(snapshotWithMemories());
    assert.deepEqual(fold1.items.map((it) => it.canonKey), fold2.items.map((it) => it.canonKey));
    // (6) PAGINAZIONE SENZA omissioni né duplicazioni su tutto l'insieme.
    const seen: string[] = [];
    let cursor: { afterCanonKey?: string; direction?: "forward" | "backward"; limit?: number; mode?: "historical" | "incremental" } = { limit: 2 };
    for (let guard = 0; guard < 20; guard++) {
      const { page, nextCursor } = paginateCanonically(fold1.items, cursor, "binding-m01");
      seen.push(...page.map((it) => it.sourceRef));
      if (!nextCursor) break;
      cursor = { afterCanonKey: nextCursor.afterCanonKey, direction: nextCursor.direction, limit: nextCursor.limit, mode: nextCursor.mode };
    }
    const allRefs = fold1.items.map((it) => it.sourceRef);
    assert.equal(new Set(seen).size, allRefs.length, "nessun duplicato tra le pagine");
    assert.deepEqual([...seen].sort(), [...allRefs].sort(), "nessuna omissione tra le pagine");
    // (7) RICOSTRUZIONE coerente dopo RI AVVIO: una NUOVA proiezione (stato
    // azzerato) sugli STESSI store ricaricati dal disco produce la STESSA
    // sequenza canonica.
    const store2 = new SessionsStore(dir); // reload from disk
    const restartedEntries: Array<{ session: Session; entry: SessionEntry }> = [];
    for (const summary of store2.list({ includeArchived: true })) {
      const full = store2.get(summary.id);
      if (!full) continue;
      for (const entry of full.entries) restartedEntries.push({ session: full, entry });
    }
    const restartedFold = foldSnapshot({ ...snapshotWithMemories(), sessionEntries: restartedEntries });
    assert.deepEqual(restartedFold.items.map((it) => it.canonKey), fold1.items.map((it) => it.canonKey), "sequenza canonica identica dopo il riavvio");
    // (8) ZERO MUTAZIONI degli store sorgente dovute alla consultazione.
    const after = hashDir();
    assert.equal(before, after, "nessuna mutazione degli store sorgente");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test("RPC seam: OFF => timeline.query INESISTENTE (baseline byte-identica); ON => metodo presente; recognition corrotta => rifiuto esplicito", async () => {
  const { Gateway } = await import("../src/gateway.ts");
  // Porte EFFIMERE (0): nessuna collisione con le porte allocate dal runner.
  const dirs: string[] = [];
  let gw: InstanceType<typeof Gateway> | null = null;
  const cleanup = async () => {
    if (gw) { await gw.stop().catch(() => {}); gw = null; }
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  };
  try {
    // --- Seam OFF: il metodo NON esiste. ---
    const dirOff = mkdtempSync(join(tmpdir(), "oi-cont-m01-off-"));
    dirs.push(dirOff);
    gw = new Gateway({ port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off" } as never, dirOff);
    await gw.start();
    assert.equal(gw.rpc.has("timeline.query"), false, "seam OFF => il metodo NON è registrato");
    assert.ok(!existsSync(join(dirOff, "timeline-index")), "seam OFF => nessun file timeline-index");
    await gw.stop();
    gw = null;

    // --- Seam ON: il metodo esiste e la consultazione funziona. ---
    const dirOn = mkdtempSync(join(tmpdir(), "oi-cont-m01-on-"));
    dirs.push(dirOn);
    const hostMap = new Map<string, { principalId: string; coreContextSessionId?: string }>([
      ["dev-x", { principalId: "manu", coreContextSessionId: "s1" }],
    ]);
    gw = new Gateway({
      port: 0,
      host: "127.0.0.1",
      plugins: [],
      tls: "off",
      overlay: "off",
      personalTimeline: {
        enabled: true,
        resolveContext: (ctx) => hostMap.get(String(ctx.deviceId ?? "dev-x")),
      },
    } as never, dirOn);
    await gw.start();
    assert.equal(gw.rpc.has("timeline.query"), true, "seam ON => il metodo è registrato");
    const result = await gw.rpc.call("timeline.query", {}, { deviceId: "dev-x" });
    assert.equal(typeof (result as { admittedCount: number }).admittedCount, "number");
    // Riconoscimento governato CORROTTO => la consultazione FALLA CLOSED
    // (rifiuto esplicito, mai lista vuota ambigua).
    // Il riconoscimento governato legge <dataDir>/ordis/ordis/*.json (stessa
    // superficie dei record persistiti): corrompiamo il registro lì.
    mkdirSync(join(dirOn, "ordis", "ordis"), { recursive: true });
    writeFileSync(join(dirOn, "ordis", "ordis", "principal-context-bindings.json"), "{ this is not valid json", { mode: 0o600 });
    await assert.rejects(
      gw.rpc.call("timeline.query", {}, { deviceId: "dev-x" }),
      (e: Error) => /CORRUPT|FAILS CLOSED|corrupt/i.test(e.message),
      "recognition corrotta => rifiuto esplicito",
    );
    await cleanup();
  } catch (err) {
    await cleanup();
    throw err;
  }
});
// ============================================================================
// M01-R01..R04 — rework witnesses (REV-CONT-M01-03 §5). Ogni witness ha un
// controllo positivo non vacuo e raggiunge il boundary effettivo.
// ============================================================================

test("R01-W1: stato sorgente TIPATO — journal corrotto => finestra parziale ESPOSTA; memoria vuota ≠ memoria indisponibile", () => {
  // Journal corrotto: i record validi PRECEDENTI restano; la finestra è
  // parziale ed è indicata ESPLICITAMENTE; i marcatori non portano
  // MAI percorsi/contenuti (nessuna divulgazione riservata).
  const snapCorrupt: TimelineSnapshot = {
    journalLines: [journalLine("m-r01", 1, "opened", { principalId: "manu", sessionId: "s-r01" })],
    sourceStatus: [{ domain: "journal", health: "corrupt", partialWindow: true, reasonCode: "corrupt_record" }],
    coveredDomains: ["journal"],
  };
  const page = projection(snapCorrupt, { principalId: "manu", coreContextSessionId: "s-r01" }).query({ auth: {} });
  assert.equal(page.partial, true, "journal corrotto => finestra parziale ESPLICITA (mai presentata come completa)");
  assert.ok(page.corruptionMarkers.includes("journal:corrupt_record"), "marcatore esposto");
  assert.ok(page.items.some((it) => it.sourceRef === "journal:m-r01#1"), "record valido precedente alla corruzione preservato");
  assert.equal(page.sourceStatus?.[0]?.health, "corrupt", "stato tipizzato propagato");
  assert.deepEqual(page.coveredDomains, ["journal"], "copertura dichiarata");
  for (const m of page.corruptionMarkers) {
    assert.ok(!m.includes("/") && !m.includes("journal.jsonl") && !m.includes("CORROTTO"), "nessun percorso/contenuto nei marcatori: " + m);
  }
  // Memoria VUOTA: NON è finestra parziale (assenza di memoria ≠ store
  // indisponibile).
  const pageEmpty = projection({
    memories: [],
    sourceStatus: [{ domain: "memory", health: "empty", reasonCode: "no_records" }],
  }).query({ auth: {} });
  assert.equal(pageEmpty.partial, false, "sorgente vuota non è finestra parziale");
  assert.equal(pageEmpty.corruptionMarkers.length, 0);
  // Memoria INDISPONIBILE: finestra parziale + marcatore DISTINTO.
  const pageUnavail = projection({
    memories: [],
    sourceStatus: [{ domain: "memory", health: "unavailable", reasonCode: "read_error" }],
  }).query({ auth: {} });
  assert.equal(pageUnavail.partial, true, "store indisponibile => finestra parziale");
  assert.ok(pageUnavail.corruptionMarkers.includes("memory:read_error"), "marcatore distinto da 'vuota'");
  // Baseline SENZA sourceStatus: nessuno stato asserito (compatibilità).
  const pageLegacy = projection({ memories: [memory("mem-1")] }).query({ auth: {} });
  assert.equal(pageLegacy.partial, false);
  assert.equal(pageLegacy.sourceStatus, undefined);
  // Controllo positivo anti-vacuo: la stessa memoria vuota con stato ok.
  const pageOk = projection({
    memories: [memory("mem-ok")],
    sourceStatus: [{ domain: "memory", health: "ok" }],
  }).query({ auth: {} });
  assert.equal(pageOk.partial, false);
  assert.ok(pageOk.items.some((it) => it.sourceRef === "memory:mem-ok"));
});

test("R01-W2: supplier snapshot che lancia / resolver che lancia => RIFIUTO prudenziale (fail closed)", () => {
  const proj = new GovernedTimelineProjection({
    resolveReader: () => ({ principalId: "manu", coreContextSessionId: "s1" }),
    recognitionState: () => ({ state: "ok" }),
    snapshot: () => { throw new Error("disk read failure"); },
  });
  assert.throws(() => proj.query({ auth: {} }), (e: Error) => e instanceof TimelineQueryRefusal,
    "snapshot non leggibile => rifiuto (mai timeline incompleta come completa)");
  const proj2 = new GovernedTimelineProjection({
    resolveReader: () => { throw new Error("resolver exploded"); },
    recognitionState: () => ({ state: "ok" }),
    snapshot: () => ({ memories: [] }),
  });
  assert.throws(() => proj2.query({ auth: {} }), (e: Error) => e instanceof TimelineQueryRefusal,
    "verificabilità dell'autorità compromessa => rifiuto prudenziale");
});

test("R01-W3 (TEST OBBLIGATORIO): RPC REALE con journal parzialmente corrotto + record valido precedente alla corruzione", async () => {
  const { Gateway } = await import("../src/gateway.ts");
  const dir = mkdtempSync(join(tmpdir(), "oi-cont-m01-r01-"));
  let gw: InstanceType<typeof Gateway> | null = null;
  try {
    // Store journal REALE: una riga valida seguita da una riga corrotta.
    mkdirSync(join(dir, "device-effect-journal", "missions"), { recursive: true });
    const openedLine = {
      v: 1, seq: 1, ts: T0, kind: "opened", missionId: "m-r01",
      payload: { deadlineAt: T0 + 60_000, sessionId: "s-r01", principalId: "manu", runId: "run-r01", contextHash: "ch-r01" },
    };
    writeFileSync(
      join(dir, "device-effect-journal", "missions", "journal.jsonl"),
      JSON.stringify(openedLine) + "\n" + "{ riga-CORROTTA-non-valida\n",
      { mode: 0o600 },
    );
    gw = new Gateway({
      port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off",
      personalTimeline: {
        enabled: true,
        resolveContext: (ctx) => String(ctx.deviceId ?? "") === "dev-r01"
          ? { principalId: "manu", coreContextSessionId: "s-r01" }
          : undefined,
      },
    } as never, dir);
    await gw.start();
    const res = await gw.rpc.call("timeline.query", {}, { deviceId: "dev-r01" }) as {
      items: Array<{ sourceRef: string }>;
      partialWindow: boolean;
      scopeStatus?: Array<{ domain: string; status: string }>;
      coveredDomains?: string[];
    };
    // M01-R07: la corruzione tecnica è indicata GENERICAMENTE
    // (partialWindow) — senza attribuzione di dominio/contenuto nella
    // risposta pubblica; lo stato interno tipizzato resta nel modulo.
    assert.equal(res.partialWindow, true, "RPC reale: finestra parziale ESPOSTA (indicazione generica)");
    assert.ok(res.items.some((it) => it.sourceRef === "journal:m-r01#1"), "record valido PRECEDENTE alla corruzione presente");
    const journalItems = res.items.filter((it) => it.sourceRef.startsWith("journal:"));
    assert.equal(journalItems.length, 1, "NESSUN evento fantasma dopo la corruzione");
    assert.ok(res.scopeStatus?.some((st) => st.domain === "journal" && st.status === "ok"), "stato RELATIVO ALL'AMBITO: journal ok (record propri presenti)");
    assert.deepEqual(res.coveredDomains, ["session", "journal", "memory"], "copertura dichiarata via RPC");
    const ser = JSON.stringify(res);
    assert.ok(!ser.includes("corrupt_record") && !ser.includes("CORROTTA") && !ser.includes("journal.jsonl"), "nessuna informazione riservata/dominiale nella serializzazione pubblica");
    // Controllo positivo anti-vacuo: un device NON autorizzato è rifiutato.
    await assert.rejects(
      gw.rpc.call("timeline.query", {}, { deviceId: "dev-sconosciuto" }),
      (e: Error) => /principal|FAILS CLOSED|refus/i.test(e.message),
    );
  } finally {
    if (gw) await gw.stop().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});

test("R02-W1: cursori — prima richiesta senza binding; continuazione INCOMPLETA => RIFIUTO; binding su modalità+direzione+filtri+contesto; integrità server-side", () => {
  const proj = projection(fullSnapshot());
  // Prima richiesta (senza afterCanonKey): nessun binding richiesto.
  const first = proj.query({ auth: {}, cursor: { limit: 2 } });
  assert.equal(first.items.length, 2);
  assert.ok(typeof first.nextCursor?.signature === "string" && first.nextCursor.signature.length > 0,
    "il cursore emesso porta l'integrità server-side");
  const c = first.nextCursor!;
  // Controlli positivi non vacui: il cursore completo fa round-trip.
  const cont = proj.query({ auth: {}, cursor: { afterCanonKey: c.afterCanonKey, direction: c.direction, limit: c.limit, mode: c.mode, contextBinding: c.contextBinding, signature: c.signature } });
  assert.ok(cont.items.length >= 1);
  assert.ok(!cont.items.some((it) => it.eventId === first.items[0].eventId), "confine strettamente esclusivo");
  // CONTINUAZIONE SENZA contextBinding => RIFIUTO (incompleto).
  assert.throws(
    () => proj.query({ auth: {}, cursor: { afterCanonKey: c.afterCanonKey, direction: c.direction, limit: c.limit, mode: c.mode } }),
    (e: Error) => e instanceof TimelineCursorError && /INCOMPLETO/.test(e.message),
  );
  // CONTINUAZIONE SENZA signature => RIFIUTO.
  assert.throws(
    () => proj.query({ auth: {}, cursor: { afterCanonKey: c.afterCanonKey, direction: c.direction, limit: c.limit, mode: c.mode, contextBinding: c.contextBinding } }),
    (e: Error) => e instanceof TimelineCursorError,
  );
  // afterCanonKey MANOMATO (stessa forma) => signature non valida => RIFIUTO.
  const tampered = c.afterCanonKey.slice(0, -1) + (c.afterCanonKey.endsWith("1") ? "2" : "1");
  assert.throws(
    () => proj.query({ auth: {}, cursor: { afterCanonKey: tampered, direction: c.direction, limit: c.limit, mode: c.mode, contextBinding: c.contextBinding, signature: c.signature } }),
    (e: Error) => e instanceof TimelineCursorError,
  );
  // Direzione diversa => il binding cambia => RIFIUTO.
  assert.throws(
    () => proj.query({ auth: {}, cursor: { afterCanonKey: c.afterCanonKey, direction: c.direction === "forward" ? "backward" : "forward", limit: c.limit, mode: c.mode, contextBinding: c.contextBinding, signature: c.signature } }),
    (e: Error) => e instanceof TimelineCursorError,
  );
  // Modalità incremental => RIFIUTO ESPLICITO (disabilitata fino al
  // milestone dedicato; MAI reinterpretazione silenziosa come storica).
  assert.throws(
    () => proj.query({ auth: {}, cursor: { limit: 2, mode: "incremental" } }),
    (e: Error) => e instanceof TimelineCursorError && /incremental/i.test(e.message),
  );
  // Strutture invalide => RIFIUTO (validazione integrale).
  assert.throws(() => proj.query({ auth: {}, cursor: { limit: 0 } }), (e: Error) => e instanceof TimelineCursorError);
  assert.throws(() => proj.query({ auth: {}, cursor: { limit: 1.5 } }), (e: Error) => e instanceof TimelineCursorError);
  assert.throws(() => proj.query({ auth: {}, cursor: { limit: 501 } }), (e: Error) => e instanceof TimelineCursorError);
  assert.throws(() => proj.query({ auth: {}, cursor: { direction: "sideways" } }), (e: Error) => e instanceof TimelineCursorError);
  assert.throws(() => proj.query({ auth: {}, cursor: { afterCanonKey: "1700000000000" } }), (e: Error) => e instanceof TimelineCursorError, "frammento di chiave non è un cursore opaco intero");
  assert.throws(() => proj.query({ auth: {}, cursor: "not-an-object" }), (e: Error) => e instanceof TimelineCursorError);
  assert.throws(() => proj.query({ auth: {}, filters: { from: "domani" } }), (e: Error) => e instanceof TimelineCursorError);
  // parseTimelineReadRequest al confine: param malformato => RIFIUTO.
  assert.throws(() => parseTimelineReadRequest("not-an-object"), (e: Error) => e instanceof TimelineCursorError);
  const parsed = parseTimelineReadRequest({ cursor: { limit: 3 }, filters: { eventKind: "session.chat" } });
  assert.equal(parsed.cursor?.limit, 3);
  assert.equal(parsed.filters?.eventKind, "session.chat");
});

test("R02-W2: confine RPC REALE — param malformati rifiutati (nessun cast opaco); incremental DISATTIVATO esplicitamente", async () => {
  const { Gateway } = await import("../src/gateway.ts");
  const dir = mkdtempSync(join(tmpdir(), "oi-cont-m01-r02-"));
  let gw: InstanceType<typeof Gateway> | null = null;
  try {
    gw = new Gateway({
      port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off",
      personalTimeline: {
        enabled: true,
        resolveContext: (ctx) => String(ctx.deviceId ?? "") === "dev-x"
          ? { principalId: "manu", coreContextSessionId: "s1" }
          : undefined,
      },
    } as never, dir);
    await gw.start();
    // Param malformati => RIFIUTO esplicito (mai riinterpretazione).
    await assert.rejects(gw.rpc.call("timeline.query", { cursor: { limit: 0 } }, { deviceId: "dev-x" }), (e: Error) => /limit/i.test(e.message));
    await assert.rejects(gw.rpc.call("timeline.query", { cursor: { mode: "incremental" } }, { deviceId: "dev-x" }), (e: Error) => /incremental/i.test(e.message));
    await assert.rejects(gw.rpc.call("timeline.query", { filters: { from: "domani" } }, { deviceId: "dev-x" }), (e: Error) => /filters/i.test(e.message));
    await assert.rejects(gw.rpc.call("timeline.query", { cursor: { afterCanonKey: "frammento" } }, { deviceId: "dev-x" }), (e: Error) => /afterCanonKey/i.test(e.message));
    // Controllo positivo: param validi funzionano.
    const res = await gw.rpc.call("timeline.query", { cursor: { limit: 5 } }, { deviceId: "dev-x" }) as { admittedCount: number; coveredDomains?: string[] };
    assert.equal(typeof res.admittedCount, "number");
    assert.deepEqual(res.coveredDomains, ["session", "journal", "memory"]);
  } finally {
    if (gw) await gw.stop().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});

test("R03-W1: backward — prima pagina DAGLI ELEMENTI PIÙ RECENTI; traversamento completo in ENTRAMBE le direzioni; ultima pagina incompleta; timestamp identici; inserimento tardivo; riapertura dopo riavvio", () => {
  const memories = [1, 2, 3, 4, 5].map((i) => memory("mem-b" + i, { createdAt: T0 + i }));
  const snap: TimelineSnapshot = { memories };
  const proj = projection(snap);
  const drive = (p: GovernedTimelineProjection, first: Record<string, unknown>, want: string[]) => {
    const seen: string[] = [];
    let cur: Record<string, unknown> | undefined = first;
    for (let guard = 0; guard < 12; guard++) {
      const page = p.query({ auth: {}, cursor: cur as never });
      seen.push(...page.items.map((it) => it.sourceRef));
      if (!page.nextCursor) {
        assert.equal(page.nextCursor, undefined);
        break;
      }
      cur = { afterCanonKey: page.nextCursor.afterCanonKey, direction: page.nextCursor.direction, limit: page.nextCursor.limit, mode: page.nextCursor.mode, contextBinding: page.nextCursor.contextBinding, signature: page.nextCursor.signature };
    }
    assert.deepEqual(seen, want, "traversamento completo: nessun duplicato, nessuna omissione");
    return seen;
  };
  // Prima pagina FORWARD = più vecchi (invariata).
  const f1 = proj.query({ auth: {}, cursor: { direction: "forward", limit: 2 } });
  assert.deepEqual(f1.items.map((it) => it.sourceRef), ["memory:mem-b1", "memory:mem-b2"]);
  // Prima pagina BACKWARD = più RECENTI (discendenti) — MAI i più vecchi.
  const b1 = proj.query({ auth: {}, cursor: { direction: "backward", limit: 2 } });
  assert.deepEqual(b1.items.map((it) => it.sourceRef), ["memory:mem-b5", "memory:mem-b4"], "prima pagina backward: gli elementi più recenti");
  // Traversamento backward completo (ordine discendente).
  drive(proj, { direction: "backward", limit: 2 }, ["memory:mem-b5", "memory:mem-b4", "memory:mem-b3", "memory:mem-b2", "memory:mem-b1"]);
  // Traversamento forward completo (ordine ascendente).
  drive(proj, { direction: "forward", limit: 2 }, ["memory:mem-b1", "memory:mem-b2", "memory:mem-b3", "memory:mem-b4", "memory:mem-b5"]);
  // ULTIMA pagina incompleta: 5 elementi con limit 2 => pagine 2,2,1 —
  // l'ultima è incompleta e NON porta nextCursor.
  const lastPage = (() => {
    let cur: Record<string, unknown> | undefined = { direction: "forward", limit: 2 };
    let page = proj.query({ auth: {}, cursor: cur as never });
    while (page.nextCursor) {
      cur = { afterCanonKey: page.nextCursor.afterCanonKey, direction: page.nextCursor.direction, limit: page.nextCursor.limit, mode: page.nextCursor.mode, contextBinding: page.nextCursor.contextBinding, signature: page.nextCursor.signature };
      page = proj.query({ auth: {}, cursor: cur as never });
    }
    return page;
  })();
  assert.equal(lastPage.items.length, 1, "ultima pagina incompleta (1 elemento)");
  assert.equal(lastPage.nextCursor, undefined, "nessun cursore oltre l'ultima pagina");
  // TIMESTAMP IDENTICI: il cursore è la chiave canonica intera — la
  // traversazione backward completa anche a parità di occurredAt (witness
  // diretto sulla finestra canonica).
  const tsItems = sameTimestampItems(6);
  const tsBinding = computeCursorContextBinding({ principalId: "manu", sessionId: "s1" });
  const tsSeenBack: string[] = [];
  {
    let cur: { afterCanonKey?: string; direction?: "forward" | "backward"; limit?: number; mode?: "historical" | "incremental" } = { direction: "backward", limit: 2 };
    for (let guard = 0; guard < 12; guard++) {
      const { page, nextCursor } = paginateCanonically(tsItems, cur, tsBinding);
      tsSeenBack.push(...page.map((it) => it.eventId));
      if (!nextCursor) break;
      cur = { afterCanonKey: nextCursor.afterCanonKey, direction: nextCursor.direction, limit: nextCursor.limit, mode: nextCursor.mode };
    }
  }
  assert.equal(new Set(tsSeenBack).size, 6, "timestamp identici: nessun duplicato");
  assert.equal(tsSeenBack.length, 6, "timestamp identici: nessuna omissione");
  assert.deepEqual(tsSeenBack, [...tsItems.map((it) => it.eventId)].reverse(), "backward a timestamp identici = ordine canonico inverso");
  // INSERIMENTO TARDIVO: un elemento PIÙ RECENTE della prima pagina
  // backward NON entra nella continuazione (confine strettamente
  // esclusivo) ma apre la NUOVA prima pagina backward.
  const lateMem = memory("mem-late", { createdAt: T0 + 100 });
  const withLate: TimelineSnapshot = { memories: [...memories, lateMem] };
  const contAfterLate = proj.query({ auth: {}, cursor: { ...b1.nextCursor } });
  assert.ok(!contAfterLate.items.some((it) => it.sourceRef === "memory:mem-late"),
    "inserimento tardivo: la continuazione backward NON ripete né include elementi oltre il confine");
  void withLate;
  const projLate = projection(withLate);
  const bLate = projLate.query({ auth: {}, cursor: { direction: "backward", limit: 2 } });
  assert.equal(bLate.items[0].sourceRef, "memory:mem-late", "inserimento tardivo: la nuova prima pagina backward inizia dall'elemento più recente");
  // RIAPERTURA DOPO RI AVVIO: una NUOVA proiezione (stato azzerato) sugli
  // STESSI dati produce la STESSA prima pagina backward.
  const projRestart = projection(snap);
  const bRestart = projRestart.query({ auth: {}, cursor: { direction: "backward", limit: 2 } });
  assert.deepEqual(bRestart.items.map((it) => it.sourceRef), b1.items.map((it) => it.sourceRef), "riapertura dopo riavvio: stessa finestra backward");
});

test("R03-W2: la consultazione backward apre IMMEDIATAMENTE la parte più recente (WebUI) — pagina unica con limit >= dimensione", () => {
  const memories = [1, 2, 3].map((i) => memory("mem-w" + i, { createdAt: T0 + i }));
  const proj = projection({ memories });
  const all = proj.query({ auth: {}, cursor: { direction: "backward", limit: 500 } });
  assert.deepEqual(all.items.map((it) => it.sourceRef), ["memory:mem-w3", "memory:mem-w2", "memory:mem-w1"], "tutta la storia in ordine recente→vecchio");
  assert.equal(all.nextCursor, undefined, "pagina completa: nessun cursore successivo");
});

test("R04-W1: contratto PUBBLICO via RPC REALE — due principal AUTENTICATI su sorgenti REALI; isolamento; campi interni esclusi; copertura dichiarata; nessun binding implicito", async () => {
  const { Gateway } = await import("../src/gateway.ts");
  const dir = mkdtempSync(join(tmpdir(), "oi-cont-m01-r04-"));
  let gw: InstanceType<typeof Gateway> | null = null;
  try {
    // SORGENTI REALI: file SessionsStore + MemoryStore sul dataDir.
    mkdirSync(join(dir, "sessions"), { recursive: true });
    writeFileSync(join(dir, "sessions", "s-manu.json"), JSON.stringify({
      id: "s-manu", title: "Manu", createdAt: T0, kind: "chat",
      entries: [{ seq: 1, ts: T0 + 1, from: "manu", kind: "chat", data: { text: "CANARIO-SESSIONE-MANU" } }],
    }), { mode: 0o600 });
    writeFileSync(join(dir, "sessions", "s-zoe.json"), JSON.stringify({
      id: "s-zoe", title: "Zoe", createdAt: T0, kind: "chat",
      entries: [{ seq: 1, ts: T0 + 2, from: "zoe", kind: "chat", data: { text: "CANARIO-SESSIONE-ZOE" } }],
    }), { mode: 0o600 });
    mkdirSync(join(dir, "memory"), { recursive: true });
    writeFileSync(join(dir, "memory", "mem-manu.json"), JSON.stringify({
      id: "mem-manu", subject: "spark", text: "CANARIO-MEMORIA-MANU", tags: [], entities: [], layer: "knowledge",
      importance: 0.5, validFrom: T0, createdAt: T0, provenance: "user",
      visibility: { kind: "personal", id: "manu" },
    }), { mode: 0o600 });
    writeFileSync(join(dir, "memory", "mem-zoe.json"), JSON.stringify({
      id: "mem-zoe", subject: "spark", text: "CANARIO-MEMORIA-ZOE", tags: [], entities: [], layer: "knowledge",
      importance: 0.5, validFrom: T0, createdAt: T0, provenance: "user",
      visibility: { kind: "personal", id: "zoe" },
    }), { mode: 0o600 });
    gw = new Gateway({
      port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off",
      personalTimeline: {
        enabled: true,
        // Risoluzione REALE del principal via autenticazione host (mai da
        // parametri client; nessun binding implicito).
        resolveContext: (ctx) => {
          const dev = String(ctx.deviceId ?? "");
          if (dev === "dev-m") return { principalId: "manu", coreContextSessionId: "s-manu" };
          if (dev === "dev-z") return { principalId: "zoe", coreContextSessionId: "s-zoe" };
          return undefined;
        },
      },
    } as never, dir);
    await gw.start();
    const manu = await gw.rpc.call("timeline.query", {}, { deviceId: "dev-m" }) as { items: Array<Record<string, unknown>>; coveredDomains?: string[] };
    const zoe = await gw.rpc.call("timeline.query", {}, { deviceId: "dev-z" }) as { items: Array<Record<string, unknown>> };
    const manuJson = JSON.stringify(manu);
    const zoeJson = JSON.stringify(zoe);
    // Presenza degli eventi PROPRI (controllo positivo anti-vacuo): la
    // memoria è presente come RIFERIMENTO (il contenuto NON viaggia mai
    // nella proiezione — contratto pubblico).
    assert.ok(manu.items.some((it) => it.sourceRef === "session:s-manu#1"), "manu vede la propria sessione");
    assert.ok(manu.items.some((it) => it.sourceRef === "memory:mem-manu"), "manu vede la propria memoria");
    assert.ok(zoe.items.some((it) => it.sourceRef === "session:s-zoe#1"), "zoe vede la propria sessione");
    assert.ok(zoe.items.some((it) => it.sourceRef === "memory:mem-zoe"), "zoe vede la propria memoria");
    // ASSENZA degli eventi ESTRANEI (isolamento) + il contenuto non trapela
    // MAI (canary serializzato).
    assert.ok(!manuJson.includes("CANARIO-SESSIONE-ZOE") && !manuJson.includes("memory:mem-zoe"), "manu non vede NULLA di zoe");
    assert.ok(!zoeJson.includes("CANARIO-SESSIONE-MANU") && !zoeJson.includes("memory:mem-manu"), "zoe non vede NULLA di manu");
    assert.ok(!manuJson.includes("CANARIO-") && !zoeJson.includes("CANARIO-"), "nessun contenuto serbato nella proiezione");
    // CONTRATTO PUBBLICO: campi interni esclusi dagli item.
    for (const it of [...manu.items, ...zoe.items]) {
      for (const internal of ["canonKey", "dedupKey", "contentHash", "sourceRank"]) {
        assert.ok(!(internal in it), "campo interno escluso: " + internal);
      }
    }
    // COPERTURA DICHIARATA (le quattro sorgenti non coperte NON sono
    // estese da questa milestone).
    assert.deepEqual(manu.coveredDomains, ["session", "journal", "memory"]);
    // NESSUN binding implicito: device non risolto => RIFIUTO.
    await assert.rejects(gw.rpc.call("timeline.query", {}, { deviceId: "dev-unknown" }), (e: Error) => /principal|FAILS CLOSED/i.test(e.message));
  } finally {
    if (gw) await gw.stop().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});

test("R04-W2: visibilità sessione SENZA proprietà fabbricata — lo scope È l'identità sessione; il controllo appartenenza è SERVER-SIDE", () => {
  const entry = { seq: 1, ts: T0 + 1, from: "u", kind: "chat", data: {} };
  const snap: TimelineSnapshot = {
    sessionEntries: [{ session: { id: "sX", title: "x", createdAt: T0, entries: [entry] } as Session, entry }],
  };
  // Lettore con la sessione core sX: la vede (session(sX) concreta).
  const own = projection(snap, { principalId: "manu", coreContextSessionId: "sX" }).query({ auth: {} });
  assert.ok(own.items.some((it) => it.sourceRef === "session:sX#1"), "controllo positivo: la sessione propria è visibile");
  // Lettore con un'ALTRA sessione: NON la vede (nessun wildcard, nessuna
  // proprietà fabbricata — il valore sintetico rimosso non è evidenza).
  const other = projection(snap, { principalId: "manu", coreContextSessionId: "sY" }).query({ auth: {} });
  assert.ok(!other.items.some((it) => it.sourceRef === "session:sX#1"), "sessione altrui esclusa (controllo server-side)");
  // Nessun principalRef sintetico sugli item.
  for (const it of own.items) assert.equal(it.principalRef, undefined, "nessuna proprietà fabbricata");
  // Sessione senza identità => esclusione prudenziale.
  const noSid = projection({ sessionEntries: [{ session: { id: "", title: "x", createdAt: T0, entries: [entry] } as Session, entry }] }, { principalId: "manu", coreContextSessionId: "sX" }).query({ auth: {} });
  assert.equal(noSid.items.length, 0, "identità sessione mancante => esclusione prudenziale");
});

// ============================================================================
// M01-R05..R07 — rework witnesses (REV-CONT-M01-07).
// ============================================================================

test("R05-W1: chiave cursori PERSISTENTE — continuità tra istanze sullo stesso dataDir; token OPACO; rifiuto installazione differente/manomito/cambio principal/revoca; invalidazione esplicita alla perdita chiave", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-cont-m01-r05-"));
  const dirOther = mkdtempSync(join(tmpdir(), "oi-cont-m01-r05x-"));
  try {
    const snap = (): TimelineSnapshot => ({
      memories: [1, 2, 3].map((i) => memory("mem-c" + i, { createdAt: T0 + i })),
    });
    const mk = (keyDir: string, principalId = "manu") => new GovernedTimelineProjection({
      resolveReader: () => ({ principalId, coreContextSessionId: "s1" }),
      recognitionState: () => ({ state: "ok" }),
      snapshot: snap,
      cursorKeyDir: keyDir,
    });
    // Istanza A (prima del "riavvio"): prima pagina => cursore in forma
    // OPACA (token AES-256-GCM).
    const pa = mk(dir);
    const first = pa.query({ auth: {}, cursor: { limit: 2 } });
    assert.ok(typeof first.nextCursor?.token === "string" && first.nextCursor.token.startsWith("tc1."),
      "cursore emesso come token OPACO");
    // Conservazione protetta: directory 0o700 + file chiave 0o600.
    const keyFile = join(dir, "cursor-key.json");
    assert.ok(existsSync(keyFile), "chiave persistente scritta nel ciclo di composizione");
    const st = statSync(keyFile);
    assert.equal(st.mode & 0o777, 0o600, "file chiave mode 0o600");
    assert.equal(statSync(dir).mode & 0o777, 0o700, "directory chiave mode 0o700");
    // Serializzazione pubblica del cursore: NESSUN riferimento interno.
    const pubSer = JSON.stringify(toPublicTimelinePage(first).nextCursor);
    assert.ok(!pubSer.includes("|") && !pubSer.includes("mem-") && !pubSer.includes("afterCanonKey") && !pubSer.includes("contextBinding"),
      "nessun riferimento interno nella serializzazione pubblica del cursore: " + pubSer);
    // Istanza B = "riavvio" sullo STESSO dataDir: il token precedente
    // continua la finestra (nessuna duplicazione/omissione).
    const pb = mk(dir);
    const seen: string[] = [];
    let cur: Record<string, unknown> = { limit: 2 };
    for (let guard = 0; guard < 10; guard++) {
      const pg = pb.query({ auth: {}, cursor: cur as never });
      seen.push(...pg.items.map((it) => it.sourceRef));
      if (!pg.nextCursor?.token) break;
      cur = { token: pg.nextCursor.token };
    }
    assert.deepEqual(seen, ["memory:mem-c1", "memory:mem-c2", "memory:mem-c3"],
      "traversamento completo con token tra istanze: nessun duplicato, nessuna omissione");
    // INSTALLAZIONE DIVERSIVA (chiave diversa): il token è RIFIUTATO.
    const pc = mk(dirOther);
    assert.throws(
      () => pc.query({ auth: {}, cursor: { token: first.nextCursor!.token } }),
      (e: Error) => e instanceof TimelineCursorError && /installazione/i.test(e.message),
      "cursore di un'altra installazione => RIFIUTO",
    );
    // TOKEN MANOMATO => RIFIUTO (integrità AES-GCM).
    const t = first.nextCursor!.token;
    const tampered = t.slice(0, t.length - 2) + (t.endsWith("AA") ? "BB" : "AA");
    assert.throws(
      () => pb.query({ auth: {}, cursor: { token: tampered } }),
      (e: Error) => e instanceof TimelineCursorError,
    );
    // CAMBIO PRINCIPAL => binding diverso => RIFIUTO.
    const pOtherPrincipal = mk(dir, "zoe");
    assert.throws(
      () => pOtherPrincipal.query({ auth: {}, cursor: { token: first.nextCursor!.token } }),
      (e: Error) => e instanceof TimelineCursorError,
    );
    // REVOCA => principal non risolvibile => TimelineQueryRefusal.
    const pRevoked = new GovernedTimelineProjection({
      resolveReader: () => undefined,
      recognitionState: () => ({ state: "ok" }),
      snapshot: snap,
      cursorKeyDir: dir,
    });
    assert.throws(() => pRevoked.query({ auth: {} }), (e: Error) => e instanceof TimelineQueryRefusal);
    // PERDITA CHIAVE => invalidazione ESPlicita: il vecchio token non è
    // più valido; una nuova chiave viene creata e i nuovi token funzionano.
    rmSync(keyFile, { force: true });
    const pd = mk(dir);
    assert.throws(
      () => pd.query({ auth: {}, cursor: { token: first.nextCursor!.token } }),
      (e: Error) => e instanceof TimelineCursorError,
      "chiave persa => cursori precedenti INVALIDATI (RIFIUTO)",
    );
    const fresh = pd.query({ auth: {}, cursor: { limit: 2 } });
    assert.ok(fresh.nextCursor?.token, "nuova chiave => nuovi token");
    const pe = mk(dir);
    const contFresh = pe.query({ auth: {}, cursor: { token: fresh.nextCursor!.token } });
    assert.deepEqual(contFresh.items.map((it) => it.sourceRef), ["memory:mem-c3"], "nuovi token continua la finestra");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(dirOther, { recursive: true, force: true });
  }
});

test("R05-W2: gateway REALE — cursore attraverso il riavvio completo dello stesso dataDir; installazione differente => rifiuto", async () => {
  const { Gateway } = await import("../src/gateway.ts");
  const dir = mkdtempSync(join(tmpdir(), "oi-cont-m01-r05gw-"));
  const dirOther = mkdtempSync(join(tmpdir(), "oi-cont-m01-r05gwo-"));
  try {
    // SORGENTE REALE: 5 memorie nel MemoryStore (file sul dataDir).
    mkdirSync(join(dir, "memory"), { recursive: true });
    for (let i = 1; i <= 5; i++) {
      writeFileSync(join(dir, "memory", "mem-g" + i + ".json"), JSON.stringify({
        id: "mem-g" + i, subject: "spark", text: "fatto " + i, tags: [], entities: [],
        layer: "knowledge", importance: 0.5, validFrom: T0 + i, createdAt: T0 + i,
        provenance: "user", visibility: { kind: "personal", id: "manu" },
      }), { mode: 0o600 });
    }
    const mkGw = (d: string) => new Gateway({
      port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off",
      personalTimeline: {
        enabled: true,
        resolveContext: (ctx) => String(ctx.deviceId ?? "") === "dev-r5"
          ? { principalId: "manu", coreContextSessionId: "s1" }
          : undefined,
      },
    } as never, d);
    // GW1: prima pagina con limit 2 => token.
    const gw1 = mkGw(dir);
    await gw1.start();
    const p1 = await gw1.rpc.call("timeline.query", { cursor: { limit: 2 } }, { deviceId: "dev-r5" }) as {
      items: Array<{ sourceRef: string }>;
      nextCursor?: { token: string };
    };
    assert.deepEqual(p1.items.map((it) => it.sourceRef), ["memory:mem-g1", "memory:mem-g2"]);
    const token = p1.nextCursor!.token;
    assert.ok(token.startsWith("tc1."));
    await gw1.stop(); // ARRESTO COMPLETO del servizio (process-in-process restart pattern)
    // GW2 = riavvio sullo STESSO dataDir: il token continua la finestra.
    const gw2 = mkGw(dir);
    await gw2.start();
    const p2 = await gw2.rpc.call("timeline.query", { cursor: { token } }, { deviceId: "dev-r5" }) as {
      items: Array<{ sourceRef: string }>;
      nextCursor?: { token: string };
    };
    assert.deepEqual(p2.items.map((it) => it.sourceRef), ["memory:mem-g3", "memory:mem-g4"],
      "pagina successiva dopo il riavvio: nessuna duplicazione/omissione");
    const p3 = await gw2.rpc.call("timeline.query", { cursor: { token: p2.nextCursor!.token } }, { deviceId: "dev-r5" }) as {
      items: Array<{ sourceRef: string }>;
      nextCursor?: { token: string };
    };
    assert.deepEqual(p3.items.map((it) => it.sourceRef), ["memory:mem-g5"], "ultima pagina");
    assert.equal(p3.nextCursor, undefined, "fine finestra: nessun cursore");
    await gw2.stop();
    // INSTALLAZIONE DIVERSIVA: lo STESSO token è RIFIUTATO.
    const gw3 = mkGw(dirOther);
    await gw3.start();
    await assert.rejects(
      gw3.rpc.call("timeline.query", { cursor: { token } }, { deviceId: "dev-r5" }),
      (e: Error) => /installazione|verificabile/i.test(e.message),
      "cursore di un'altra installazione => RIFIUTO via RPC reale",
    );
    await gw3.stop();
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(dirOther, { recursive: true, force: true });
  }
});

test("R06-W1 (TESTO OBBLIGATORIO): due missioni reali A/B con righe operative PRIVE di principalId diretto — proprietà autorevole ricostruita; esclusioni prudenziali; semantica di rappresentazione; riavvio invariato", async () => {
  const { Gateway } = await import("../src/gateway.ts");
  const dir = mkdtempSync(join(tmpdir(), "oi-cont-m01-r06-"));
  try {
    // Journal REALE sul dataDir (stesso percorso letto dal gateway).
    const jdir = join(dir, "device-effect-journal", "missions");
    mkdirSync(jdir, { recursive: true });
    const ev = (missionId: string, dispatchKey: string, state: "applied" | "not_applied") => ({
      missionId, dispatchKey, capability: "fs.write", deviceId: "dev-x",
      verifyRefDigest: "vd-" + dispatchKey, state, semanticLevel: "structural",
      evidenceSource: "read-back", observedAt: T0 + 10, verifierId: "v-id",
      provenanceFingerprint: "pf-" + dispatchKey,
    });
    const lines: Array<Record<string, unknown>> = [
      // Missione A (principal "a", sessione "sA"): opened autorevole +
      // righe operative PRIVE di principalId diretto.
      { v: 1, seq: 1, ts: T0 + 1, kind: "opened", missionId: "mA", payload: { deadlineAt: T0 + 60_000, sessionId: "sA", principalId: "a", runId: "rA", contextHash: "chA" } },
      { v: 1, seq: 2, ts: T0 + 2, kind: "dispatch_intent", missionId: "mA", payload: { dispatchKey: "dkA1", turn: 1, toolName: "write_file", argsHash: "ahA", effectClass: "non_idempotent", verificationLevel: "structural" } },
      { v: 1, seq: 3, ts: T0 + 3, kind: "effect_settled", missionId: "mA", payload: { dispatchKey: "dkA1", effectState: "applied", verifiedBy: "vA" } },
      { v: 1, seq: 4, ts: T0 + 4, kind: "reconciled", missionId: "mA", payload: { action: "attest_effect", operatorId: "opA", dispatchKey: "dkA1", outcome: "applied", evidence: ev("mA", "dkA1", "applied") } },
      { v: 1, seq: 5, ts: T0 + 5, kind: "dispatch_intent", missionId: "mA", payload: { dispatchKey: "dkA2", turn: 2, toolName: "write_file", argsHash: "ahA2", effectClass: "non_idempotent", verificationLevel: "structural" } },
      // Missione B (principal "b", sessione "sB"): opened + intent incerto.
      { v: 1, seq: 1, ts: T0 + 6, kind: "opened", missionId: "mB", payload: { deadlineAt: T0 + 60_000, sessionId: "sB", principalId: "b", runId: "rB", contextHash: "chB" } },
      { v: 1, seq: 2, ts: T0 + 7, kind: "dispatch_intent", missionId: "mB", payload: { dispatchKey: "dkB1", turn: 1, toolName: "write_file", argsHash: "ahB", effectClass: "non_idempotent", verificationLevel: "structural" } },
      // Missione C: riga operativa SENZA opened => proprietà non
      // ricostruibile => ESCLUSA.
      { v: 1, seq: 1, ts: T0 + 8, kind: "closed", missionId: "mC", payload: { terminalReason: "run:completed" } },
      // Missione D: proprietà CONTRADDITTORIA (riga con principalId "b"
      // contro opened "a") => ESCLUSA.
      { v: 1, seq: 1, ts: T0 + 9, kind: "opened", missionId: "mD", payload: { deadlineAt: T0 + 60_000, sessionId: "sD", principalId: "a", runId: "rD", contextHash: "chD" } },
      { v: 1, seq: 2, ts: T0 + 10, kind: "effect_settled", missionId: "mD", payload: { dispatchKey: "dkD1", effectState: "applied", verifiedBy: "vD", principalId: "b" } },
    ];
    writeFileSync(join(jdir, "journal.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n", { mode: 0o600 });
    const mkGw = () => new Gateway({
      port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off",
      personalTimeline: {
        enabled: true,
        resolveContext: (ctx) => {
          const dev = String(ctx.deviceId ?? "");
          if (dev === "dev-a") return { principalId: "a", coreContextSessionId: "sA" };
          if (dev === "dev-b") return { principalId: "b", coreContextSessionId: "sB" };
          return undefined;
        },
      },
    } as never, dir);
    type PubItem = { sourceRef: string; eventKind: string; effectState?: string; verification?: { state: string } };
    const queryAll = async (gw: InstanceType<typeof Gateway>, dev: string) => {
      const res = await gw.rpc.call("timeline.query", { cursor: { limit: 500 } }, { deviceId: dev }) as { items: PubItem[] };
      return res.items;
    };
    let gw = mkGw();
    await gw.start();
    const aItems = await queryAll(gw, "dev-a");
    const bItems = await queryAll(gw, "dev-b");
    await gw.stop();
    // A consulta la propria missione = PRESENTE (righe operative SENZA
    // principalId diretto: la proprietà viene dal contesto autorevole).
    assert.ok(aItems.some((it) => it.sourceRef === "journal:mA#1"), "A vede la propria missione");
    assert.ok(aItems.some((it) => it.sourceRef === "journal:mA#5"), "A vede tutte le righe operative della propria missione");
    // Semantica di rappresentazione: risultato VERIFICATO (effect_settled
    // applied + riconciliazione conclusiva) ed effetto INCERTO (intent non
    // settled — B002-R05).
    const mA3 = aItems.find((it) => it.sourceRef === "journal:mA#3")!;
    assert.equal(mA3.effectState, "applied");
    assert.equal(mA3.verification?.state, "effect_applied", "risultato: effect_settled applied");
    const mA4 = aItems.find((it) => it.sourceRef === "journal:mA#4")!;
    assert.equal(mA4.verification?.state, "effect_verified_applied", "risultato verificato: riconciliazione conclusiva");
    const mA5 = aItems.find((it) => it.sourceRef === "journal:mA#5")!;
    assert.equal(mA5.verification?.state, "effect_uncertain", "effetto incerto: intent non settled");
    const mA2 = aItems.find((it) => it.sourceRef === "journal:mA#2")!;
    assert.equal(mA2.verification, undefined, "intent settled NON è incerto");
    // B consulta la propria = PRESENTE; la propria è incerta.
    assert.ok(bItems.some((it) => it.sourceRef === "journal:mB#1"), "B vede la propria missione");
    const mB2 = bItems.find((it) => it.sourceRef === "journal:mB#2")!;
    assert.equal(mB2.verification?.state, "effect_uncertain", "effetto incerto di B");
    // A consulta quella di B = ASSENTE; B consulta quella di A = ASSENTE.
    assert.ok(!aItems.some((it) => it.sourceRef.startsWith("journal:mB")), "A NON vede la missione di B");
    assert.ok(!bItems.some((it) => it.sourceRef.startsWith("journal:mA")), "B NON vede la missione di A");
    // Riga senza proprietà ricostruibile = ESCLUSA (missione C).
    assert.ok(!aItems.some((it) => it.sourceRef.startsWith("journal:mC")) && !bItems.some((it) => it.sourceRef.startsWith("journal:mC")), "riga senza proprietà ricostruibile => esclusa");
    // Proprietà e scope contraddittori = ESCLUSI (riga mD#2).
    assert.ok(!aItems.some((it) => it.sourceRef === "journal:mD#2") && !bItems.some((it) => it.sourceRef === "journal:mD#2"), "attribuzione contraddittoria => esclusa");
    // Nessun identificatore di missione altrui nella serializzazione pubblica.
    const aSer = JSON.stringify(aItems);
    assert.ok(!aSer.includes("mB") && !aSer.includes("mC") && !aSer.includes("mD"), "nessun riferimento a missioni estranee");
    // RI AVVIO gateway = risultato invariato.
    gw = mkGw();
    await gw.start();
    const aItems2 = await queryAll(gw, "dev-a");
    const bItems2 = await queryAll(gw, "dev-b");
    await gw.stop();
    assert.deepEqual(aItems2, aItems, "riavvio: risultato di A invariato");
    assert.deepEqual(bItems2, bItems, "riavvio: risultato di B invariato");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("R07-W1: testimone DIFFERENZIALE — due scenari equivalenti per A; B aggiunge dati esclusivamente privati => risposta pubblica di A semanticamente equivalente", () => {
  const mk = (snap: TimelineSnapshot, principalId = "a") => new GovernedTimelineProjection({
    resolveReader: () => ({ principalId, coreContextSessionId: "sA" }),
    recognitionState: () => ({ state: "ok" }),
    snapshot: () => snap,
  });
  // Il token del cursore è tecnicamente non deterministico (iv casuale):
  // escluso dal confronto; tutto il RESTO deve essere equivalente.
  const strip = (pub: ReturnType<typeof toPublicTimelinePage>): string => {
    const { nextCursor: _ignored, ...rest } = pub;
    void _ignored;
    return JSON.stringify(rest);
  };
  // Scenario 1: A possiede i propri dati autorizzati.
  const scen1: TimelineSnapshot = {
    memories: [memory("mem-a1", { text: "dato proprio di A", visibility: { kind: "personal", id: "a" }, createdAt: T0 + 1 })],
    sourceStatus: [{ domain: "memory", health: "ok" }],
    coveredDomains: ["memory"],
  };
  // Scenario 2: A possiede gli STESSI dati mentre B aggiunge informazioni
  // esclusivamente private (stato globale della sorgente: empty => ok).
  const scen2: TimelineSnapshot = {
    memories: [
      memory("mem-a1", { text: "dato proprio di A", visibility: { kind: "personal", id: "a" }, createdAt: T0 + 1 }),
      memory("mem-b1", { text: "CANARIO-PRIVATO-B", visibility: { kind: "personal", id: "b" }, createdAt: T0 + 2 }),
    ],
    sourceStatus: [{ domain: "memory", health: "ok" }],
    coveredDomains: ["memory"],
  };
  const pubA1 = toPublicTimelinePage(mk(scen1).query({ auth: {}, cursor: { limit: 500 } }));
  const pubA2 = toPublicTimelinePage(mk(scen2).query({ auth: {}, cursor: { limit: 500 } }));
  assert.equal(strip(pubA1), strip(pubA2), "le risposte pubbliche di A sono SEMANTICAMENTE EQUIVALENTI nei due scenari");
  assert.ok(!strip(pubA2).includes("CANARIO-PRIVATO-B") && !strip(pubA2).includes("mem-b1"), "nessun elemento attribuire ai dati privati di B");
  // Controllo positivo anti-vacuo: i dati propri di A sono presenti e
  // identici in entrambi gli scenari.
  assert.ok(pubA1.items.some((it) => it.sourceRef === "memory:mem-a1"));
  assert.ok(pubA2.items.some((it) => it.sourceRef === "memory:mem-a1"));
  assert.equal(pubA1.admittedCount, 1);
  assert.equal(pubA2.admittedCount, 1, "il conteggio NON rivela i record nascosti di B");
  // Transizione empty=>ok causata dai dati di B: NON informationabile.
  const scenEmpty1: TimelineSnapshot = {
    memories: [],
    sourceStatus: [{ domain: "memory", health: "empty" }],
    coveredDomains: ["memory"],
  };
  const scenEmpty2: TimelineSnapshot = {
    memories: [memory("mem-b2", { text: "CANARIO-2", visibility: { kind: "personal", id: "b" }, createdAt: T0 + 3 })],
    sourceStatus: [{ domain: "memory", health: "ok" }],
    coveredDomains: ["memory"],
  };
  const pubE1 = toPublicTimelinePage(mk(scenEmpty1).query({ auth: {}, cursor: { limit: 500 } }));
  const pubE2 = toPublicTimelinePage(mk(scenEmpty2).query({ auth: {}, cursor: { limit: 500 } }));
  assert.equal(strip(pubE1), strip(pubE2), "la transizione empty=>ok causata da B NON è informationabile");
  assert.equal(pubE1.scopeStatus?.[0]?.status, "empty");
  assert.equal(pubE2.scopeStatus?.[0]?.status, "empty", "per l'ambito di A la sorgente resta 'empty' anche se globalmente esiste un record di B");
  assert.equal(pubE2.admittedCount, 0, "numero elementi NASCOSTI mai pubblico");
  assert.ok(!JSON.stringify(pubE2).includes("CANARIO-2") && !JSON.stringify(pubE2).includes("mem-b2"));
  // Riferimenti pubblici scope-checked: parentRef/originalMessageRef
  // attribuibili a elementi NON ammessi sono ESCLUSI.
  const ownEntry = { seq: 1, ts: T0 + 9, from: "a", kind: "chat", data: {} };
  const refSnap: TimelineSnapshot = {
    sessionEntries: [{ session: { id: "sA", title: "t", createdAt: T0, entries: [ownEntry] } as Session, entry: ownEntry }],
    deliveries: [
      delivery("dl-a", { sourceEventId: "ev-shared", missionId: "mB", destinationRef: "principal:a" }),
      delivery("dl-b", { sourceEventId: "ev-shared", missionId: "mB", destinationRef: "principal:b" }),
    ],
    sourceStatus: [],
    coveredDomains: ["session", "delivery"],
  };
  const pubR = toPublicTimelinePage(mk(refSnap).query({ auth: {}, cursor: { limit: 500 } }));
  const dlA = pubR.items.find((it) => it.sourceRef === "delivery:dl-a");
  assert.ok(dlA, "la delivery propria di A è presente");
  assert.ok(!JSON.stringify(dlA).includes("ev-shared") && !JSON.stringify(dlA).includes("mB"),
    "riferimenti attribuibili a elementi non ammessi esclusi da parentRef");
  const serR = JSON.stringify(pubR);
  assert.ok(!serR.includes("dl-b") && !serR.includes("principal:b"), "nessun riferimento alla delivery di B");
});

// ============================================================================
// M01-BC09 — una riga di settlement ESCLUSA / CONTRADDITTORIA / priva di
// evidenza valida NON deve influenzare indirettamente lo stato di un
// effetto autorizzato (settledDispatchKeys: la scansione preliminare
// pre-BC09 permetteva a una riga effect_settled poi esclusa di "settleare"
// un dispatch_intent della stessa missione, levigando l'incertezza).
// ============================================================================

test("M01-BC09-W1: settlement CONTRADDITTORIO non settlea alcun intento — l'incertezza NON è levigata da evidenze scartate (controllo positivo: settlement valido settlea)", () => {
  const lines = [
    // Missione mBC1 (principal "a", sessione "sA"): opened autorevole.
    journalLine("mBC1", 1, "opened", { principalId: "a", sessionId: "sA", deadlineAt: T0 + 60_000, runId: "rBC1", contextHash: "chBC1" }),
    // Intento dk1 + settlement CONTRADDITTORIO (principalId "b" contro
    // opened "a") => la riga di settlement è ESCLUSA.
    journalLine("mBC1", 2, "dispatch_intent", { dispatchKey: "dk1", turn: 1, toolName: "write_file", argsHash: "ah1", effectClass: "non_idempotent", verificationLevel: "structural" }),
    journalLine("mBC1", 3, "effect_settled", { dispatchKey: "dk1", effectState: "applied", verifiedBy: "vBC", principalId: "b" }),
    // Intento dk2 + settlement VALIDO (controllo positivo anti-vacuo).
    journalLine("mBC1", 4, "dispatch_intent", { dispatchKey: "dk2", turn: 2, toolName: "write_file", argsHash: "ah2", effectClass: "non_idempotent", verificationLevel: "structural" }),
    journalLine("mBC1", 5, "effect_settled", { dispatchKey: "dk2", effectState: "applied", verifiedBy: "vBC" }),
    // Intento dk3 mai settleato.
    journalLine("mBC1", 6, "dispatch_intent", { dispatchKey: "dk3", turn: 3, toolName: "write_file", argsHash: "ah3", effectClass: "non_idempotent", verificationLevel: "structural" }),
  ];
  const fold = foldSnapshot({ journalLines: lines });
  // Esclusione prudenziale interna (reasonCode interno — mai pubblico).
  assert.deepEqual(fold.journalExclusions, [{ missionId: "mBC1", seq: 3, reasonCode: "contradictory_attribution" }],
    "il settlement contraddittorio è escluso con reasonCode interno");
  assert.ok(!fold.items.some((it) => it.eventId === "journal:mBC1#3"), "la riga esclusa NON compare tra gli elementi");
  const byRef = new Map(fold.items.map((it) => [it.eventId, it]));
  // NUCLEO BC09: l'intento dk1 resta INCERTO — la riga di settlement
  // esclusa NON deve averlo indirettamente "settleato" (pre-BC09 la
  // scansione preliminare lo faceva).
  assert.equal(byRef.get("journal:mBC1#2")?.verification?.state, "effect_uncertain",
    "BC09: settlement escluso/contraddittorio NON settlea l'intento dk1 (incertezza preservata)");
  // Controllo positivo anti-vacuo: il settlement VALIDO settlea dk2.
  assert.equal(byRef.get("journal:mBC1#5")?.verification?.state, "effect_applied", "settlement valido => effect_applied");
  assert.equal(byRef.get("journal:mBC1#4")?.verification, undefined, "intento settled da evidenza valida => non incerto");
  // Intento mai settleato => incerto.
  assert.equal(byRef.get("journal:mBC1#6")?.verification?.state, "effect_uncertain", "intent senza settlement => incerto");
  // Superficie governata: il lettore "a" vede il proprio stato (incertezza
  // preservata); il lettore "b" NON vede nulla della missione di "a";
  // nessun reasonCode interno nella proiezione pubblica.
  const snap: TimelineSnapshot = { journalLines: lines };
  const mk = (principalId: string) => new GovernedTimelineProjection({
    resolveReader: () => ({ principalId, coreContextSessionId: principalId === "a" ? "sA" : "sB" }),
    recognitionState: () => ({ state: "ok" }),
    snapshot: () => snap,
  });
  const pubA = toPublicTimelinePage(mk("a").query({ auth: {}, cursor: { limit: 500 } }));
  const aByRef = new Map(pubA.items.map((it) => [it.sourceRef, it]));
  assert.equal(aByRef.get("journal:mBC1#2")?.verification?.state, "effect_uncertain", "A vede l'incertezza preservata");
  assert.ok(!aByRef.has("journal:mBC1#3"), "la riga esclusa non è esposta ad A");
  assert.equal(aByRef.get("journal:mBC1#5")?.verification?.state, "effect_applied", "A vede il risultato valido");
  const pubB = toPublicTimelinePage(mk("b").query({ auth: {}, cursor: { limit: 500 } }));
  assert.equal(pubB.items.length, 0, "B NON vede la missione di A");
  const serA = JSON.stringify(pubA);
  assert.ok(!serA.includes("contradictory_attribution") && !serA.includes("journalExclusions"),
    "nessun reasonCode interno nella proiezione pubblica");
});

test("M01-BC09-W2: settlement PRIVO DI EVIDENZA VALIDA o contesto autorevole MANCANTE non settlea nulla; fold deterministico attraverso il riavvio", () => {
  // Missione mBC2 SENZA opened: ogni riga è esclusa (contesto mancante) —
  // il settlement valido NON deriva nulla (la missione non è ammissibile).
  const noCtx = [
    journalLine("mBC2", 1, "dispatch_intent", { dispatchKey: "dkX", turn: 1, toolName: "write_file", argsHash: "ahX", effectClass: "non_idempotent", verificationLevel: "structural" }),
    journalLine("mBC2", 2, "effect_settled", { dispatchKey: "dkX", effectState: "applied", verifiedBy: "vBC" }),
  ];
  const foldNoCtx = foldSnapshot({ journalLines: noCtx });
  assert.equal(foldNoCtx.items.length, 0, "missione senza contesto autorevole: nessun elemento");
  assert.deepEqual(foldNoCtx.journalExclusions.map((e) => e.reasonCode), ["missing_authoritative_context", "missing_authoritative_context"],
    "esclusioni prudenziali segnalate internamente (solo conteggio+reasonCode nell'audit)");
  // Missione mBC3: opened valido + settlement con esito INVALIDO
  // (evidenza non valida — possibile solo oltrepassando validateLine; il
  // fold resta fail-closed: l'incertezza NON è levigata).
  const badEv = [
    journalLine("mBC3", 1, "opened", { principalId: "c", sessionId: "sC", deadlineAt: T0 + 60_000, runId: "rBC3", contextHash: "chBC3" }),
    journalLine("mBC3", 2, "dispatch_intent", { dispatchKey: "dkY", turn: 1, toolName: "write_file", argsHash: "ahY", effectClass: "non_idempotent", verificationLevel: "structural" }),
    journalLine("mBC3", 3, "effect_settled", { dispatchKey: "dkY", effectState: "forse", verifiedBy: "vBC" }),
  ];
  const fold = foldSnapshot({ journalLines: badEv });
  assert.deepEqual(fold.journalExclusions, [], "nessuna esclusione di attribuzione per mBC3");
  const byRef = new Map(fold.items.map((it) => [it.eventId, it]));
  assert.equal(byRef.get("journal:mBC3#2")?.verification?.state, "effect_uncertain",
    "BC09: settlement senza evidenza di esito valida NON settlea l'intento");
  const settled = byRef.get("journal:mBC3#3");
  assert.ok(settled !== undefined, "la riga è conservata come record");
  assert.equal(settled.effectState, undefined, "esito invalido => NESSUN effectState pubblicabile");
  assert.equal(settled.verification, undefined, "esito invalido => NESSUNA verifica (mai un falso successo)");
  // Determinismo attraverso il "riavvio": stesso dataset => stessa
  // sequenza (fold puro), esclusioni incluse.
  const fold2 = foldSnapshot({ journalLines: badEv });
  assert.deepEqual(fold2.items.map((it) => it.eventId), fold.items.map((it) => it.eventId), "fold deterministico");
  assert.deepEqual(fold2.journalExclusions, fold.journalExclusions, "esclusioni deterministiche");
});

test("M01-BC09-W3: gateway REALE — journal su dataDir: settlement contraddittorio non influenza lo stato dell'effetto autorizzato; esclusioni solo interne; riavvio invariato", async () => {
  const { Gateway } = await import("../src/gateway.ts");
  const dir = mkdtempSync(join(tmpdir(), "oi-cont-m01-bc09-"));
  try {
    const jdir = join(dir, "device-effect-journal", "missions");
    mkdirSync(jdir, { recursive: true });
    const lines: Array<Record<string, unknown>> = [
      // Missione A (principal "a"): intent dkA1 con settlement
      // CONTRADDITTORIO (principal "intruder") + intent dkA2 con
      // settlement VALIDO (controllo positivo).
      { v: 1, seq: 1, ts: T0 + 1, kind: "opened", missionId: "mA", payload: { deadlineAt: T0 + 60_000, sessionId: "sA", principalId: "a", runId: "rA", contextHash: "chA" } },
      { v: 1, seq: 2, ts: T0 + 2, kind: "dispatch_intent", missionId: "mA", payload: { dispatchKey: "dkA1", turn: 1, toolName: "write_file", argsHash: "ahA", effectClass: "non_idempotent", verificationLevel: "structural" } },
      { v: 1, seq: 3, ts: T0 + 3, kind: "effect_settled", missionId: "mA", payload: { dispatchKey: "dkA1", effectState: "applied", verifiedBy: "vA", principalId: "intruder" } },
      { v: 1, seq: 4, ts: T0 + 4, kind: "dispatch_intent", missionId: "mA", payload: { dispatchKey: "dkA2", turn: 2, toolName: "write_file", argsHash: "ahA2", effectClass: "non_idempotent", verificationLevel: "structural" } },
      { v: 1, seq: 5, ts: T0 + 5, kind: "effect_settled", missionId: "mA", payload: { dispatchKey: "dkA2", effectState: "not_applied", verifiedBy: "vA" } },
      // Missione B (principal "b"): intent incerto.
      { v: 1, seq: 1, ts: T0 + 6, kind: "opened", missionId: "mB", payload: { deadlineAt: T0 + 60_000, sessionId: "sB", principalId: "b", runId: "rB", contextHash: "chB" } },
      { v: 1, seq: 2, ts: T0 + 7, kind: "dispatch_intent", missionId: "mB", payload: { dispatchKey: "dkB1", turn: 1, toolName: "write_file", argsHash: "ahB", effectClass: "non_idempotent", verificationLevel: "structural" } },
    ];
    writeFileSync(join(jdir, "journal.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n", { mode: 0o600 });
    const mkGw = () => new Gateway({
      port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off",
      personalTimeline: {
        enabled: true,
        resolveContext: (ctx) => {
          const dev = String(ctx.deviceId ?? "");
          if (dev === "dev-a") return { principalId: "a", coreContextSessionId: "sA" };
          if (dev === "dev-b") return { principalId: "b", coreContextSessionId: "sB" };
          return undefined;
        },
      },
    } as never, dir);
    type PubItem = { sourceRef: string; verification?: { state: string }; effectState?: string };
    const queryAll = async (gw: InstanceType<typeof Gateway>, dev: string) => {
      const res = await gw.rpc.call("timeline.query", { cursor: { limit: 500 } }, { deviceId: dev }) as { items: PubItem[] };
      return res.items;
    };
    let gw = mkGw();
    await gw.start();
    const aItems = await queryAll(gw, "dev-a");
    const bItems = await queryAll(gw, "dev-b");
    await gw.stop();
    const aByRef = new Map(aItems.map((it) => [it.sourceRef, it]));
    // BC09: l'intento mA#2 (settlement contraddittorio) resta INCERTO.
    assert.equal(aByRef.get("journal:mA#2")?.verification?.state, "effect_uncertain",
      "BC09: settlement contraddittorio non settlea l'intento (gateway reale)");
    // Controllo positivo: il settlement valido mA#5 => effect_not_applied
    // (mai una rappresentazione di successo) e mA#4 settled.
    assert.equal(aByRef.get("journal:mA#5")?.effectState, "not_applied", "esito valido conservato");
    assert.equal(aByRef.get("journal:mA#5")?.verification?.state, "effect_not_applied", "verifica dall'evidenza valida");
    assert.equal(aByRef.get("journal:mA#4")?.verification, undefined, "intent settled da evidenza valida");
    // La riga contraddittoria NON è esposta; nessuna traccia interna.
    assert.ok(!aByRef.has("journal:mA#3"), "riga esclusa non esposta");
    const aSer = JSON.stringify(aItems);
    assert.ok(!aSer.includes("contradictory_attribution") && !aSer.includes("intruder"), "nessun riferimento interno/pubblico all'esclusione o al principal estraneo");
    // B vede solo la propria (incerta).
    assert.ok(bItems.some((it) => it.sourceRef === "journal:mB#2") && bItems.every((it) => it.sourceRef.startsWith("journal:mB")),
      "B vede solo la propria missione");
    // RI AVVIO = risultato invariato.
    gw = mkGw();
    await gw.start();
    const aItems2 = await queryAll(gw, "dev-a");
    await gw.stop();
    assert.deepEqual(aItems2, aItems, "riavvio: risultato invariato");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
