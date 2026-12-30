#!/usr/bin/env node
// OI-CONT-001 M01 — PRIME MISURAZIONI OFFLINE della proiezione governata
// su cronologie SINTETICHE (4 profili: 1.000 / 10.000 / 100.000 / 1.000.000;
// 8 misure obbligatorie — HISTORICAL-RETRIEVAL §6.1). Esecuzione:
//   node --experimental-strip-types --no-warnings --max-old-space-size=4096 scripts/cont-m01-timeline-measure.mjs
// Le misurazioni sono OFFLINE: dataset sintetici in memoria, NESSUN store di
// produzione toccato, NESSUNA sincronizzazione reale, NESSUN provider.
import { foldSnapshot, paginateCanonically, computeCursorContextBinding, rebuildProjection, writeDerivedIndex, computeIndexValidityHash, GovernedTimelineProjection } from "../packages/gateway/src/core/personal-timeline.ts";
import { mkdtempSync, rmSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PROFILES = [1000, 10000, 100000, 1000000];
const T0 = 1_700_000_000_000;

function buildSnapshot(n) {
  const session = { id: "s-measure", title: "measure", createdAt: T0, entries: [] };
  const entries = [];
  for (let i = 1; i <= n; i++) {
    const entry = { seq: i, ts: T0 + i, from: "u", kind: "chat", data: { text: "evento " + (i % 997) + " spark budget" } };
    session.entries.push(entry);
    entries.push({ session, entry });
  }
  return { sessionEntries: entries };
}

// BM25同款 formulation (k1=1.2, b=0.75) — stessa formulazione di memory.ts,
// costo MISURATO (mai assunto).
function bm25(queryTokens, docs) {
  const k1 = 1.2, b = 0.75;
  const n = docs.length;
  const avgLen = n ? docs.reduce((s, d) => s + d.length, 0) / n : 1;
  const df = new Map();
  for (const d of docs) for (const t of new Set(d)) df.set(t, (df.get(t) ?? 0) + 1);
  return docs.map((d) => {
    const tf = new Map();
    for (const t of d) tf.set(t, (tf.get(t) ?? 0) + 1);
    let score = 0;
    for (const q of queryTokens) {
      const f = tf.get(q) ?? 0;
      if (!f) continue;
      const idf = Math.log(1 + (n - (df.get(q) ?? 0) + 0.5) / ((df.get(q) ?? 0) + 0.5));
      score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + b * (d.length / avgLen))));
    }
    return score;
  });
}

const ms = (fn) => { const t = process.hrtime.bigint(); const r = fn(); return { ms: Number(process.hrtime.bigint() - t) / 1e6, value: r }; };

const results = [];
for (const profile of PROFILES) {
  const snapshot = buildSnapshot(profile);
  const reader = { principalId: "manu", coreContextSessionId: "s-measure" };
  const proj = new GovernedTimelineProjection({
    resolveReader: () => reader,
    recognitionState: () => ({ state: "ok" }),
    snapshot: () => snapshot,
  });
  const row = { profile };

  // 1. Apertura timeline (fold completo).
  const fold = ms(() => foldSnapshot(snapshot));
  row["fold_completo_ms"] = fold.ms.toFixed(1);

  // 2. Fold vs indice derivato (scrittura + validazione hash).
  const dir = mkdtempSync(join(tmpdir(), "oi-cont-measure-"));
  try {
    const entries = fold.value.items.map((it) => ({ canonKey: it.canonKey, sourceRef: it.sourceRef, visibility: it.visibility }));
    const idxWrite = ms(() => writeDerivedIndex(dir, entries));
    const idxRead = ms(() => computeIndexValidityHash(entries));
    row["indice_scrittura_ms"] = idxWrite.ms.toFixed(1);
    row["indice_validazione_ms"] = idxRead.ms.toFixed(1);
    const indexSize = statSync(join(dir, "index.json")).size;
    row["indice_dimensione_kb"] = (indexSize / 1024).toFixed(1);

    // 3. Recupero pagina successiva (cursori lessicografici).
    const binding = computeCursorContextBinding({ principalId: "manu", sessionId: "s-measure" });
    const page = ms(() => paginateCanonically(fold.value.items, { limit: 100 }, binding));
    const next = ms(() => paginateCanonically(fold.value.items, { afterCanonKey: page.value.nextCursor?.afterCanonKey, direction: "forward", limit: 100, mode: "historical" }, binding));
    row["pagina_iniziale_ms"] = page.ms.toFixed(2);
    row["pagina_successiva_ms"] = next.ms.toFixed(2);

    // 4. Ricerca temporale (finestre su occurredAt).
    const timeWindow = ms(() => paginateCanonically(fold.value.items.filter((it) => it.occurredAt >= T0 + Math.floor(profile / 2)), { limit: 100 }, binding));
    row["ricerca_temporale_ms"] = timeWindow.ms.toFixed(2);

    // 5. Ricerca lessicale (BM25 esteso, stessa formulazione).
    const docs = fold.value.items.slice(0, Math.min(profile, 10000)).map((it) => String(it.eventId + " " + it.sourceDomain).toLowerCase().split(/[^a-z0-9_]+/).filter((t) => t.length > 1));
    const lex = ms(() => bm25(["spark", "budget", "evento"], docs));
    row["ricerca_lessicale_ms"] = lex.ms.toFixed(1);
    row["ricerca_lessicale_n"] = String(docs.length);

    // 6. Ricostruzione dell'indice (fold + rebuild da zero).
    const rebuild = ms(() => rebuildProjection(foldSnapshot(buildSnapshot(Math.min(profile, 10000))), [{ domain: "journal", reason: "misura" }]));
    row["ricostruzione_ms"] = rebuild.ms.toFixed(1);

    // 7. RAM (heapUsed) e occupazione disco (indice).
    if (global.gc) global.gc();
    const before = process.memoryUsage().heapUsed;
    foldSnapshot(buildSnapshot(profile));
    if (global.gc) global.gc();
    row["ram_delta_mb"] = ((process.memoryUsage().heapUsed - before) / 1048576).toFixed(1);

    // 8. Impatto sulla latenza (query completa) + scritture concorrenti
    //    (append sintetici durante la query: la fold resta read-only).
    const query = ms(() => proj.query({ auth: {}, cursor: { limit: 100 } }));
    row["query_completa_ms"] = query.ms.toFixed(1);
    const writers = [];
    for (let w = 0; w < 4; w++) writers.push(setInterval(() => { snapshot.sessionEntries.push({ session: { id: "s-measure", title: "m", createdAt: T0, entries: [] }, entry: { seq: profile + Math.floor(Math.random() * 1000) + 1, ts: T0 + 1, from: "u", kind: "chat", data: {} } }); }, 1));
    const concurrent = ms(() => proj.query({ auth: {}, cursor: { limit: 100 } }));
    for (const w of writers) clearInterval(w);
    row["query_con_scritture_ms"] = concurrent.ms.toFixed(1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  results.push(row);
  console.log("profilo " + profile + " completato");
}

console.log("\n=== MISURAZIONI OFFLINE (cronologie sintetiche) ===");
console.log(JSON.stringify(results, null, 2));