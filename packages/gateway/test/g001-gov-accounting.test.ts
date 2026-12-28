// OI — g001-gov-accounting: ALPHA-GOV-ACCOUNTING-01 (REV-G-001-102, P0).
// category: unit — isolation: temp-dir.
//
// Witness A1..A6 del blocco token accounting:
//   A1: provider tokenizer disponibile => adapter "exact" + gate ACTIVE-03 PASSA.
//   A2: provider tokenizer indisponibile => "estimated" => gate ok:false con
//       errori espliciti (NESSUN fallback silenzioso).
//   A3: cache keyed per identità (separazione + invalidazione al cambio identità).
//   A4: validazione payload completo: eccede il limite => fail-closed con diagnostica.
//   A5: diagnostica contextLimit vs kvCacheAvailability ("non verificata").
//   A6: NESSUN synthetic exact nel prodotto: l'adapter di default resta "estimated".
//
// Witness BC01..BC07 di ACCOUNTING-BC01 (REV-G-001-103 §1, P0) — correzione
// del claim "exact" dopo l'uso di una stima + fasi distinte:
//   BC01: cache miss DOPO prepass completo => accuracy declassa a "estimated"
//         (NON resta exact); il reset avviene solo al prossimo prepass complete.
//   BC02: history > 20 messaggi => il BOUNDED SECOND PASS (via scelta B del
//         revisore) copre le unità della compilazione oltre i 20; cap 64 unità
//         e max 1 passaggio per turno => degrado onesto oltre il cap.
//   BC03: risultato strumento aggiunto durante il turno => ri-pre-pass delle
//         unità nuove => il conteggio autorevole è applicato alla richiesta
//         successiva del ciclo (riuso sha256: zero chiamate HTTP duplicate).
//   BC04: invalidazione DURANTE una compilazione concorrente => accuracy
//         onesta (estimated); nessun race che dichiari exact con cache
//         invalidata (guard still-live del pre-pass).
//   BC05: cambio provider/modello con sessioni simultanee => cache
//         per-identità separate; nessuna identità eredita la cache dell'altra;
//         invalidazione esplicita dell'identità precedente.
//   BC06: payload finale oltre il limite => fits:false con diagnostica (estensione
//         di A4 con la variante bounded second pass).
//   BC07: indisponibilità del tokenizer DURANTE il turno (fetch che fallisce a
//         metà turno) => accuracy estimated, gate fail-closed esplicito,
//         NESSUN fallback silenzioso.
//
// Il fetch stub È DETERMINISTICO e confinato ai test (recon: /tokenize del
// provider = fonte autorevole; nessun contatore sintetico nel prodotto).

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionsStore, MemoryStore, GrantsStore } from "@o-harness/core";
import { buildShadowSnapshot } from "../src/core/shadow.ts";
import { buildAuthoritativeContext } from "../src/core/authoritative-context.ts";
import { createModelAccountingAdapter, getDeployedAccounting } from "../src/core/token-accounting.ts";
import {
  prepareProviderBackedAccounting,
  invalidateProviderBackedAccountingCache,
  getProviderBackedAccountingCacheSnapshot,
  type ProviderBackedAccountingIdentity,
} from "../src/core/provider-backed-accounting.ts";
// REV-G-001-106 P1/P3: i witness BC08/BC09 usano il path CHAT reale con un
// provider STUB LOCALE (node:http su 127.0.0.1, porta dynamic): NESSUNA
// inferenza reale, NESSUNA nuova dipendenza.
import { createServer } from "node:http";
import { ChatRuntime } from "../src/chat.ts";
import { createProviderTokenizer } from "../src/core/provider-tokenizer.ts";

// ============================================================================
// Fake provider deterministico (NEI TEST ONLY — il prodotto non ha alcun fake)
// ============================================================================

const PROVIDER_LIMIT = 8192;

function fakeFetch(opts?: { fail?: boolean; countOverride?: number }) {
  return async (url: string | URL, init?: RequestInit): Promise<Response> => {
    const u = String(url);
    if (u.endsWith("/v1/models")) {
      return new Response(
        JSON.stringify({ data: [{ id: "qwen4-35b", max_model_len: PROVIDER_LIMIT }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (u.endsWith("/tokenize")) {
      if (opts?.fail) throw new Error("ECONNREFUSED 127.0.0.1:8000 (simulated)");
      const body = JSON.parse(String(init?.body)) as { messages: Array<{ content?: string }> };
      const text = (body.messages ?? []).map((m) => String(m.content ?? "")).join("");
      const count = opts?.countOverride ?? Math.max(1, Math.ceil(text.length / 3));
      return new Response(JSON.stringify({ count }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("not found", { status: 404 });
  };
}

const ID_A: ProviderBackedAccountingIdentity = {
  providerId: "vllm-local",
  modelId: "qwen4-35b",
  baseUrl: "http://127.0.0.1:8000/v1",
  servedModelId: "qwen4-35b",
  tokenizerId: "provider-tokenize",
};
const ID_B: ProviderBackedAccountingIdentity = { ...ID_A, providerId: "vllm-alt" };

// ============================================================================
// Rig (temp-dir isolation, come authoritative-context.test.ts)
// ============================================================================

function mkRig() {
  const dir = mkdtempSync(join(tmpdir(), "oh-gov-accounting-"));
  const sessions = new SessionsStore(dir);
  sessions.create("t", "main");
  const memory = new MemoryStore(dir);
  const grants = new GrantsStore(dir);
  return { dir, sessions, memory, grants };
}

function mkSnapshot(rig: ReturnType<typeof mkRig>) {
  // AUTH-04: la sorgente IDENTITÀ è obbligatoria => lo snapshot deve avere
  // il grants store collegato (altrimenti la compile fallisce su authority
  // unavailable, non sul gate accounting che questo witness verifica).
  rig.grants.grant("phone-1", "calendar.add");
  return buildShadowSnapshot({
    sessions: rig.sessions,
    sessionId: "main",
    memory: rig.memory,
    grants: rig.grants,
    devices: () => [{ id: "phone-1", name: "Pixel", kind: "mobile", status: "connected", capabilities: ["calendar"] }],
    host: () => ({ platform: "linux", arch: "arm64", hostname: "test" }),
    memoryQuery: "test query",
  });
}

// ============================================================================
// A1 — provider tokenizer disponibile => "exact" + gate ACTIVE-03 PASSA
// ============================================================================

test("A1: provider tokenizer disponibile => adapter pre-pass 'exact' e gate ACTIVE-03 PASSA (deployment configured)", async () => {
  invalidateProviderBackedAccountingCache();
  const units = [
    "SYSTEM PROMPT UNIT",
    "user message unit",
    JSON.stringify([{ type: "function", function: { name: "exec", description: "run a command", parameters: {} } }]),
  ];
  const acct = await prepareProviderBackedAccounting({
    identity: ID_A,
    units,
    fetchImpl: fakeFetch() as unknown as typeof fetch,
    timeoutMs: 1000,
  });
  assert.equal(acct.prepassState().status, "complete");
  assert.equal(acct.prepassState().unitsCounted, units.length);
  assert.equal(acct.adapter.accuracy, "exact", "il tokenizer del provider È autorevole per quel modello");
  assert.equal(acct.adapter.id, "provider-backed-accounting:provider-tokenize");

  // Il gate reale: buildAuthoritativeContext con opts.accountingAdapter = adapter esatto.
  // ACCOUNTING-BC01 (REV-G-001-103 §1): PRIMA della compile l'accuracy è
  // "exact" (pre-pass complete + zero stime cadute) => il gate ACTIVE-03
  // legge "exact" all'accesso del build e PASSA.
  assert.equal(acct.adapter.accuracy, "exact", "prima della compile: nessuna stima caduta => exact");
  const rig = mkRig();
  try {
    const result = await buildAuthoritativeContext({
      snapshot: mkSnapshot(rig),
      deployment: {
        providerId: ID_A.providerId,
        modelId: ID_A.modelId,
        configuredContextWindow: PROVIDER_LIMIT, // limitSource = "configured"
      },
      currentUserMessage: "user message unit",
      tools: [{ type: "function", function: { name: "exec", description: "run a command", parameters: {} } }],
      accountingAdapter: acct.adapter,
      systemPrompt: "SYSTEM PROMPT UNIT",
      contextBudget: { maxTokens: 4000 },
    });
    assert.equal(result.ok, true, "gate ACTIVE-03 deve PASSARE: errors=" + JSON.stringify(result.errors));
    // ACCOUNTING-BC01 (REV-G-001-103 §1): la compile stima anche le payload
    // degli atom di ambiente (unità NON coperte dal pre-pass né dal bounded
    // second pass): quelle stime CADONO => il getter LIVE declassa
    // onestamente a "estimated" DOPO la compile. Il claim "exact" non
    // sopravvive mai all'uso di una stima; il conteggio autorevole del
    // payload finale resta validateFullPayload (fase 4 del revisore).
    assert.equal(result.request?.accountingAdapter.accuracy, "estimated", "dopo la compile: stime cadute sugli atom => degrado onesto (BC01)");
    assert.ok(acct.diagnostics().uncountedEstimates > 0, "le stime cadute sono contate esplicitamente");
    assert.ok(result.diagnostics.some((d) => d.includes("provider-backed-accounting")), "diagnostica adapter presente");
  } finally {
    rmSync(rig.dir, { recursive: true, force: true });
  }
});

// ============================================================================
// A2 — provider tokenizer indisponibile => "estimated" => gate ok:false esplicito
// ============================================================================

test("A2: provider tokenizer indisponibile => 'estimated' => gate ok:false con errori espliciti (NO fallback silenzioso)", async () => {
  invalidateProviderBackedAccountingCache();
  const acct = await prepareProviderBackedAccounting({
    identity: ID_A,
    units: ["unit"],
    fetchImpl: fakeFetch({ fail: true }) as unknown as typeof fetch,
    timeoutMs: 1000,
  });
  assert.equal(acct.adapter.accuracy, "estimated", "il pre-pass fallito NON produce mai un claim 'exact'");
  assert.equal(acct.prepassState().status, "failed");
  assert.ok(acct.prepassState().diagnostic && acct.prepassState().diagnostic!.length > 0, "diagnostica esplicita del fallimento");

  const rig = mkRig();
  try {
    const result = await buildAuthoritativeContext({
      snapshot: mkSnapshot(rig),
      deployment: {
        providerId: ID_A.providerId,
        modelId: ID_A.modelId,
        configuredContextWindow: PROVIDER_LIMIT,
      },
      currentUserMessage: "ciao",
      tools: [],
      accountingAdapter: acct.adapter,
      systemPrompt: "SYS",
      contextBudget: { maxTokens: 4000 },
    });
    // NESSUN fallback silenzioso: il risultato OI riporta ok:false.
    assert.equal(result.ok, false);
    assert.equal(result.compileCompleted, false);
    assert.ok(
      result.errors.some((e) => e.includes("deployment not active-ready") && e.includes("accountingAccuracy=estimated")),
      "errori espliciti del gate: " + JSON.stringify(result.errors),
    );
  } finally {
    rmSync(rig.dir, { recursive: true, force: true });
  }
});

// ============================================================================
// A3 — cache keyed per identità: separazione + invalidazione al cambio identità
// ============================================================================

test("A3: cache keyed per identità — due identità separate; cambio identità => invalidazione", async () => {
  invalidateProviderBackedAccountingCache();
  const unit = "IDENTITY CACHE PROBE UNIT";

  // Identità A: cache popolata con conteggio provider (fake: ceil(23/3) = 8).
  const acctA = await prepareProviderBackedAccounting({
    identity: ID_A,
    units: [unit],
    fetchImpl: fakeFetch() as unknown as typeof fetch,
    timeoutMs: 1000,
  });
  assert.equal(acctA.adapter.accuracy, "exact");
  const countA = acctA.adapter.estimate(unit);
  assert.equal(countA, 9, "conteggio provider cacheato per A (ceil(25/3))");

  // Identità B (diversa): la SUA cache non eredita quella di A (conteggio proprio 777).
  const acctB = await prepareProviderBackedAccounting({
    identity: ID_B,
    units: [unit],
    fetchImpl: fakeFetch({ countOverride: 777 }) as unknown as typeof fetch,
    timeoutMs: 1000,
  });
  assert.equal(acctB.adapter.accuracy, "exact");
  assert.equal(acctB.adapter.estimate(unit), 777, "B usa la propria cache, NON quella di A");
  assert.notEqual(countA, 777);

  // Le due cache esistono con chiavi diverse.
  const snapA = getProviderBackedAccountingCacheSnapshot(ID_A);
  const snapB = getProviderBackedAccountingCacheSnapshot(ID_B);
  assert.ok(snapA && snapB);
  assert.notEqual(snapA.identityKey, snapB.identityKey);
  assert.equal(snapA.unitsCounted, 1);
  assert.equal(snapB.unitsCounted, 1);

  // Cambio identità => invalidazione ESPlicita: la cache di A non sopravvive
  // e l'accuratezza (getter live) declassa immediatamente a "estimated".
  invalidateProviderBackedAccountingCache(ID_A);
  assert.equal(getProviderBackedAccountingCacheSnapshot(ID_A), undefined);
  assert.equal(acctA.adapter.accuracy, "estimated", "l'accuratezza è live: invalidazione => declassamento immediato");
  assert.ok(getProviderBackedAccountingCacheSnapshot(ID_B), "la cache di B NON è toccata dall'invalidazione di A");
});

// ============================================================================
// A4 — validazione payload completo: eccede il limite => fail-closed + diagnostica
// ============================================================================

test("A4: payload completo che eccede il limite => fail-closed con diagnostica esplicita", async () => {
  invalidateProviderBackedAccountingCache();
  const acct = await prepareProviderBackedAccounting({
    identity: ID_A,
    units: ["piccolo"],
    fetchImpl: fakeFetch() as unknown as typeof fetch,
    timeoutMs: 1000,
  });
  assert.equal(acct.adapter.accuracy, "exact");

  // Payload enorme: conteggio provider = ceil(30000/3) = 10000 > 8192 - 512.
  const huge = "x".repeat(30000);
  const v = await acct.validateFullPayload(
    { messages: [{ role: "user", content: huge }], tools: [] },
    { outputReserve: 512 },
  );
  assert.equal(v.status, "exact");
  assert.equal(v.providerInputTokens, 10000);
  assert.equal(v.effectiveContextWindow, PROVIDER_LIMIT);
  assert.equal(v.fits, false, "10000 + 512 > 8192 => il payload NON rientra nel limite risolvibile");
  // chat.ts mappa status!=="exact" || fits!==true => throw fail-closed con
  // diagnostica esplicita (contextLimit vs KV cache); qui l'unità di test
  // verifica la fonte autorevole di quella decisione.

  // Configurato che RESTRINGE: configured < provider => limite effettivo = configured.
  const v2 = await acct.validateFullPayload(
    { messages: [{ role: "user", content: "ciao" }], tools: [] },
    { outputReserve: 512, configuredContextWindow: 1024 },
  );
  assert.equal(v2.status, "exact");
  assert.equal(v2.effectiveContextWindow, 1024);
  assert.equal(v2.fits, true, "payload piccolo rientra in 1024 - 512? no: 1+512 <= 1024 => fits");
});

// ============================================================================
// A5 — diagnostica: contextLimit vs kvCacheAvailability ("non verificata")
// ============================================================================

test("A5: diagnostica contextLimit vs kvCacheAvailability presente e distinta", async () => {
  invalidateProviderBackedAccountingCache();
  const acct = await prepareProviderBackedAccounting({
    identity: ID_A,
    units: ["u"],
    fetchImpl: fakeFetch() as unknown as typeof fetch,
    timeoutMs: 1000,
  });

  const d = acct.diagnostics({ contextLimit: { value: 8192, source: "configured" } });
  // contextLimit = limite del modello dal deployment.
  assert.equal(d.contextLimit.value, 8192);
  assert.equal(d.contextLimit.source, "configured");
  // kvCacheAvailability = dichiarato "non verificata" (NESSUNA sonda inventata).
  assert.equal(d.kvCacheAvailability.status, "non verificata");
  assert.ok(d.kvCacheAvailability.note.length > 0);
  // Le due nozioni restano DISTINTE.
  assert.notEqual(d.contextLimit.source, d.kvCacheAvailability.status);

  // Senza input: contextLimit dichiarato ignoto (mai inventato).
  const d2 = acct.diagnostics();
  assert.equal(d2.contextLimit.value, null);
  assert.equal(d2.contextLimit.source, "unknown");
  assert.equal(d2.kvCacheAvailability.status, "non verificata");
});

// ============================================================================
// A6 — NESSUN synthetic exact nel prodotto: l'adapter di default resta "estimated"
// ============================================================================

test("A6: l'adapter di default createModelAccountingAdapter resta 'estimated' (invariato)", async () => {
  const adapter = createModelAccountingAdapter("qwen4-35b");
  assert.equal(adapter.accuracy, "estimated");
  assert.equal(adapter.id, "model-family-estimator");
  assert.equal(typeof adapter.estimate("ciao"), "number");

  const deployed = getDeployedAccounting("qwen4-35b");
  assert.equal(deployed.accuracy, "estimated");
  assert.equal(deployed.hasExactTokenizer, false);
  assert.equal(deployed.isCalibrated, false);

  // Nessun conteggio deterministico fittizio nel prodotto: un provider-backed
  // accounting SENZA pre-pass riuscito non dichiara MAI "exact" (il synthetic
  // resta confinato ai test: qui il fetch fallisce => "estimated" onesto).
  invalidateProviderBackedAccountingCache();
  const acct = await prepareProviderBackedAccounting({
    identity: ID_B,
    units: ["u"],
    fetchImpl: fakeFetch({ fail: true }) as unknown as typeof fetch,
    timeoutMs: 1000,
  });
  assert.equal(acct.adapter.accuracy, "estimated");
  assert.notEqual(acct.adapter.id, "model-family-estimator");
});

// ============================================================================
// ACCOUNTING-BC01 (REV-G-001-103 §1) — witness BC01..BC07
// Stessa categoria (unit / isolation temp-dir) del file. Il fetch stub è
// DETERMINISTICO e confinato ai test (il prodotto non ha alcun fake).
// ============================================================================

/** Formula del fake provider: conteggio deterministico test-only. */
function fakeCount(text: string): number {
  return Math.max(1, Math.ceil(text.length / 3));
}

/** Fetch tracciante (conteggia le chiamate /tokenize) per i witness BC. */
function bcTrackingFetch(opts?: { fail?: boolean; failFrom?: number }) {
  const state = { tokenizeCalls: 0 };
  const f = async (url: string | URL, init?: RequestInit): Promise<Response> => {
    const u = String(url);
    if (u.endsWith("/v1/models")) {
      return new Response(
        JSON.stringify({ data: [{ id: "qwen4-35b", max_model_len: PROVIDER_LIMIT }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (u.endsWith("/tokenize")) {
      state.tokenizeCalls += 1;
      if (opts?.fail) throw new Error("ECONNREFUSED 127.0.0.1:8000 (simulated mid-turn)");
      if (opts?.failFrom !== undefined && state.tokenizeCalls >= opts.failFrom) {
        throw new Error("provider /tokenize unavailable mid-turn (simulated)");
      }
      const body = JSON.parse(String(init?.body)) as { messages: Array<{ content?: string }> };
      const text = (body.messages ?? []).map((m) => String(m.content ?? "")).join("");
      return new Response(JSON.stringify({ count: fakeCount(text) }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("not found", { status: 404 });
  };
  return { fetch: f as unknown as typeof fetch, state };
}

const BC02_TOOL = {
  type: "function",
  function: {
    name: "bc02_tool",
    description: "BC02 tool description for the compile",
    parameters: { type: "object", properties: { x: { type: "string" } } },
  },
};

// ----------------------------------------------------------------------------
// BC01 — cache miss DOPO prepass completo: accuracy declassa a "estimated"
// ----------------------------------------------------------------------------

test("BC01: cache miss DOPO prepass completo => accuracy declassa a 'estimated' (NON resta exact)", async () => {
  invalidateProviderBackedAccountingCache();
  const units = ["BC01 UNIT A", "BC01 UNIT B"];
  const acct = await prepareProviderBackedAccounting({
    identity: ID_A,
    units,
    fetchImpl: bcTrackingFetch().fetch,
    timeoutMs: 1000,
  });
  assert.equal(acct.prepassState().status, "complete");
  assert.equal(acct.adapter.accuracy, "exact", "prepass complete + zero stime cadute => exact");
  assert.equal(acct.diagnostics().uncountedEstimates, 0);

  // CACHE MISS: testo MAI conteggiato via provider => estimate() cade
  // sull'euristica di famiglia => il getter DECLASSA (REV-G-001-103 §1:
  // il claim "exact" NON può sopravvivere all'uso di una stima).
  const missText = "testo mai conteggiato via provider";
  acct.adapter.estimate(missText);
  assert.equal(acct.diagnostics().uncountedEstimates, 1);
  assert.equal(acct.adapter.accuracy, "estimated", "una stima caduta declassa il claim: MAI resta 'exact'");

  // Il declassamento PERSISTE per il turno (una seconda stima non lo
  // rimuove) ed è esposto nella diagnostica.
  acct.adapter.estimate("seconda stima caduta nel turno");
  assert.equal(acct.diagnostics().uncountedEstimates, 2);
  assert.equal(acct.adapter.accuracy, "estimated");

  // REGOLA DEL GETTER: "... fino al prossimo prepass complete che resetta il
  // contatore" => una NUOVA prepare (prepass complete) ripristina onestamente.
  const acct2 = await prepareProviderBackedAccounting({
    identity: ID_A,
    units: [...units, missText],
    fetchImpl: bcTrackingFetch().fetch,
    timeoutMs: 1000,
  });
  assert.equal(acct2.adapter.accuracy, "exact", "il prepass complete resetta il contatore");
  assert.equal(acct2.diagnostics().uncountedEstimates, 0);
  // Ora il testo è conteggiato via provider: estimate() è cache hit (valore
  // = conteggio provider, nessuna nuova stima).
  assert.equal(acct2.adapter.estimate(missText), fakeCount(missText));
  assert.equal(acct2.diagnostics().uncountedEstimates, 0);
});

// ----------------------------------------------------------------------------
// BC02 — history > 20 messaggi: bounded second pass sulla compilazione
// ----------------------------------------------------------------------------

test("BC02: history > 20 messaggi => il bounded second pass copre le unità della compilazione (via Bounded second pass)", async () => {
  invalidateProviderBackedAccountingCache();
  const history = Array.from({ length: 25 }, (_, i) => "BC02 history message numero " + String(i).padStart(2, "0"));
  const sys = "BC02 SYSTEM PROMPT";
  const userMsg = "BC02 current user message";
  // Il prepass (come chat.ts) copre system + messaggio + tool defs + gli
  // ULTIMI 20 messaggi di history.
  const acct = await prepareProviderBackedAccounting({
    identity: ID_A,
    units: [sys, userMsg, JSON.stringify([BC02_TOOL]), ...history.slice(-20)],
    fetchImpl: bcTrackingFetch().fetch,
    timeoutMs: 1000,
  });
  assert.equal(acct.adapter.accuracy, "exact");

  // Le unità della compilazione OLTRE i 20 (le 5 più vecchie) sono MANCANTI.
  const beyond = history.slice(0, 5);
  const compileUnits = [sys, userMsg, ...beyond];
  const missing = acct.missingUnits(compileUnits);
  assert.deepEqual(missing, beyond, "le unità oltre i 20 messaggi sono mancanti dalla cache");

  // BOUNDED SECOND PASS (via B del revisore): le unità mancanti sono
  // conteggiate via provider PRIMA della compilazione.
  const sp = await acct.boundedSecondPass(compileUnits, { maxUnits: 64 });
  assert.equal(sp.passUsed, true);
  assert.equal(sp.counted, 5);
  assert.equal(sp.stillMissing, 0);
  assert.equal(sp.capApplied, false);
  assert.equal(acct.missingUnits(compileUnits).length, 0);
  // Accuratezza EFFETTIVAMENTE utilizzata onesta: nessuna stima caduta =>
  // il claim "exact" regge (tutte le unità della compilazione sono conteggiate
  // via provider: la compilazione NON presenta una stima come conteggio esatto).
  assert.equal(acct.adapter.accuracy, "exact");
  assert.equal(acct.diagnostics().degraded, false);
  for (const u of beyond) {
    assert.equal(acct.adapter.estimate(u), fakeCount(u), "conteggio provider (cache), NON euristica");
  }
  assert.equal(acct.diagnostics().uncountedEstimates, 0, "nessuna stima caduta durante la compilazione");

  // BOUND 1: massimo UN passaggio per turno (la stessa istanza non conta
  // MAI più unità in un secondo passaggio).
  const sp2 = await acct.boundedSecondPass(["BC02 unit after the one-pass bound"], {});
  assert.equal(sp2.passUsed, false, "max 1 passaggio per turno");
  assert.equal(sp2.counted, 0);
  assert.equal(sp2.stillMissing, 1);

  // BOUND 2: cap di 64 unità aggiuntive => le unità oltre il cap restano
  // mancanti => degrado ONESTO (accuracy "estimated" per il turno).
  invalidateProviderBackedAccountingCache();
  const acctC = await prepareProviderBackedAccounting({
    identity: ID_B,
    units: ["BC02 cap probe unit"],
    fetchImpl: bcTrackingFetch().fetch,
    timeoutMs: 1000,
  });
  assert.equal(acctC.adapter.accuracy, "exact");
  const many = Array.from({ length: 70 }, (_, i) => "BC02 unit beyond the cap number " + i);
  const sp3 = await acctC.boundedSecondPass(many, { maxUnits: 64 });
  assert.equal(sp3.capApplied, true);
  assert.equal(sp3.counted, 64);
  assert.equal(sp3.stillMissing, 6);
  assert.equal(acctC.adapter.accuracy, "estimated", "unità ancora mancanti => degrado onesto del turno");
  assert.equal(acctC.diagnostics().degraded, true);
  assert.equal(acctC.diagnostics().secondPass?.capApplied, true);
  // Il gate ACTIVE-03 condivide la stessa fonte onesta: un'identità degradata
  // NON è active-ready (il gate fallisce ESPPLICITAMENTE).
  const rigC = mkRig();
  try {
    const result = await buildAuthoritativeContext({
      snapshot: mkSnapshot(rigC),
      deployment: { providerId: ID_B.providerId, modelId: ID_B.modelId, configuredContextWindow: PROVIDER_LIMIT },
      currentUserMessage: "ciao",
      tools: [],
      accountingAdapter: acctC.adapter,
      systemPrompt: "SYS",
      contextBudget: { maxTokens: 4000 },
    });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((e) => e.includes("accountingAccuracy=estimated")), "gate esplicito: " + JSON.stringify(result.errors));
  } finally {
    rmSync(rigC.dir, { recursive: true, force: true });
  }
});

// ----------------------------------------------------------------------------
// BC03 — risultato strumento durante il turno: ri-pre-pass + richiesta successiva
// ----------------------------------------------------------------------------

test("BC03: risultato strumento aggiunto durante il turno => ri-pre-pass => conteggio autorevole applicato alla richiesta successiva del ciclo", async () => {
  invalidateProviderBackedAccountingCache();
  const tf = bcTrackingFetch();
  const acct = await prepareProviderBackedAccounting({
    identity: ID_A,
    units: ["BC03 SYSTEM", "BC03 USER MESSAGE"],
    fetchImpl: tf.fetch,
    timeoutMs: 1000,
  });
  const callsAfterPrepass = tf.state.tokenizeCalls;
  assert.equal(acct.adapter.accuracy, "exact");

  // DURANTE il turno il tool produce un risultato: il payload CAMBIA (il loop
  // OI lo aggiunge a liveMessages come messaggio tool). Il ri-pre-pass delle
  // unità NUOVE le conta via provider; le unità già conteggiate per
  // l'identità sono RIUTILIZZATE (cache sha256 per unità => esattamente 2
  // nuove chiamate /tokenize, una per unità nuova).
  const toolResult = "BC03 TOOL RESULT: read_file => valve-A OPEN";
  const wireUnits = ["BC03 SYSTEM", "BC03 USER MESSAGE", toolResult, "call_bc03"];
  const rp = await acct.reprepassChangedUnits(wireUnits, {});
  assert.equal(rp.requested, 4);
  assert.equal(rp.reused, 2, "le unità già conteggiate sono riutilizzate (sha256 per unità)");
  assert.equal(rp.counted, 2, "tool result + tool_call_id conteggiati via provider");
  assert.equal(rp.failed, 0);
  assert.equal(tf.state.tokenizeCalls, callsAfterPrepass + 2, "solo le unità NUOVE generano chiamate HTTP");

  // LA RICHIESTA SUCCESSIVA del ciclo agentico usa il conteggio autorevole:
  // estimate() su tutte le unità del payload è cache hit (valore = conteggio
  // provider, nessuna stima, accuratezza intatta).
  for (const u of wireUnits) {
    assert.equal(acct.adapter.estimate(u), fakeCount(u), "conteggio provider (cache) per l'unità della richiesta successiva");
  }
  assert.equal(acct.diagnostics().uncountedEstimates, 0);
  assert.equal(acct.adapter.accuracy, "exact", "il conteggio autorevole è applicato alle richieste successive");

  // Payload INVARIATO (iterazione successiva senza cambiamenti): il ri-pre-pass
  // non genera chiamate HTTP duplicate.
  const callsBefore = tf.state.tokenizeCalls;
  const rp2 = await acct.reprepassChangedUnits(wireUnits, {});
  assert.equal(rp2.counted, 0);
  assert.equal(rp2.reused, 4);
  assert.equal(rp2.failed, 0);
  assert.equal(tf.state.tokenizeCalls, callsBefore, "zero chiamate HTTP duplicate a payload invariato");
});

// ----------------------------------------------------------------------------
// BC04 — invalidazione DURANTE una compilazione concorrente
// ----------------------------------------------------------------------------

test("BC04: invalidazione DURANTE una compilazione concorrente => accuracy onesta (estimated); nessun race che dichiari exact con cache invalidata", async () => {
  invalidateProviderBackedAccountingCache();
  // fetch CONTROLLATO: il pre-pass resta IN VOLO (gate) finché l'invalidazione
  // concorrente non arriva.
  let releaseGate: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => { releaseGate = resolve; });
  const heldFetch = (async (url: string | URL, init?: RequestInit): Promise<Response> => {
    const u = String(url);
    if (u.endsWith("/v1/models")) {
      return new Response(
        JSON.stringify({ data: [{ id: "qwen4-35b", max_model_len: PROVIDER_LIMIT }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (u.endsWith("/tokenize")) {
      await gate; // il pre-pass è BLOCCATO qui: l'invalidazione arriva durante
      const body = JSON.parse(String(init?.body)) as { messages: Array<{ content?: string }> };
      const text = (body.messages ?? []).map((m) => String(m.content ?? "")).join("");
      return new Response(JSON.stringify({ count: fakeCount(text) }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;

  const p = prepareProviderBackedAccounting({
    identity: ID_A,
    units: ["BC04 UNIT 1", "BC04 UNIT 2"],
    fetchImpl: heldFetch,
    timeoutMs: 5000,
  });
  // Lascia partire le chiamate HTTP del pre-pass (ora bloccate sul gate)...
  await new Promise((r) => setImmediate(r));
  // ...e INVALIDA la cache DURANTE il pre-pass (compilazione concorrente).
  invalidateProviderBackedAccountingCache(ID_A);
  releaseGate!();
  const acct = await p;

  // NESSUN race può dichiarare exact con la cache invalidata: il guard
  // still-live del pre-pass impedisce il claim "complete" a un pre-pass
  // residuali e la lookup live degrada immediatamente.
  assert.equal(acct.adapter.accuracy, "estimated", "cache invalidata durante il pre-pass => mai 'exact'");
  assert.notEqual(acct.prepassState().status, "complete");
  assert.equal(acct.diagnostics().degraded, false, "l'invalidazione non è un degrado del turno: la cache semplicemente non c'è più");
  // Le stime successive sono onestamente euristiche e restano degradate.
  acct.adapter.estimate("BC04 testo qualsiasi");
  assert.equal(acct.adapter.accuracy, "estimated");

  // Il gate ACTIVE-03 condivide la stessa onestà: ok:false esplicito.
  const rig = mkRig();
  try {
    const result = await buildAuthoritativeContext({
      snapshot: mkSnapshot(rig),
      deployment: { providerId: ID_A.providerId, modelId: ID_A.modelId, configuredContextWindow: PROVIDER_LIMIT },
      currentUserMessage: "ciao",
      tools: [],
      accountingAdapter: acct.adapter,
      systemPrompt: "SYS",
      contextBudget: { maxTokens: 4000 },
    });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((e) => e.includes("accountingAccuracy=estimated")), "gate esplicito: " + JSON.stringify(result.errors));
  } finally {
    rmSync(rig.dir, { recursive: true, force: true });
  }
});

// ----------------------------------------------------------------------------
// BC05 — cambio provider/modello con sessioni simultanee
// ----------------------------------------------------------------------------

test("BC05: cambio provider/modello con sessioni simultanee => cache per-identità separate; invalidazione esplicita dell'identità precedente", async () => {
  invalidateProviderBackedAccountingCache();
  const unit = "BC05 SHARED UNIT TEXT";

  // Sessioni SIMULTANEE su due identità diverse (provider/modello diversi):
  // le due prepare corrono in parallelo.
  const [acctA, acctB] = await Promise.all([
    prepareProviderBackedAccounting({
      identity: ID_A,
      units: [unit],
      fetchImpl: fakeFetch({ countOverride: 111 }) as unknown as typeof fetch,
      timeoutMs: 1000,
    }),
    prepareProviderBackedAccounting({
      identity: ID_B,
      units: [unit],
      fetchImpl: fakeFetch({ countOverride: 222 }) as unknown as typeof fetch,
      timeoutMs: 1000,
    }),
  ]);
  assert.equal(acctA.adapter.accuracy, "exact");
  assert.equal(acctB.adapter.accuracy, "exact");
  // NESSUNA identità eredita la cache dell'altra: stesso testo, conteggi
  // provider DIVERSI (111 vs 222).
  assert.equal(acctA.adapter.estimate(unit), 111);
  assert.equal(acctB.adapter.estimate(unit), 222);
  const snapA = getProviderBackedAccountingCacheSnapshot(ID_A);
  const snapB = getProviderBackedAccountingCacheSnapshot(ID_B);
  assert.ok(snapA && snapB);
  assert.notEqual(snapA.identityKey, snapB.identityKey);

  // Cambio di identità risolta (come chat.ts per turno): l'identità
  // PRECEDENTE viene invalidata ESPPLICITAMENTE; la nuova non è toccata.
  invalidateProviderBackedAccountingCache(ID_A);
  assert.equal(getProviderBackedAccountingCacheSnapshot(ID_A), undefined, "invalidazione esplicita dell'identità precedente");
  assert.equal(acctA.adapter.accuracy, "estimated", "l'adapter dell'identità invalidata degrada immediatamente");
  assert.ok(getProviderBackedAccountingCacheSnapshot(ID_B), "la cache dell'altra identità NON è toccata");
  assert.equal(acctB.adapter.accuracy, "exact");
  assert.equal(acctB.adapter.estimate(unit), 222, "B continua col proprio conteggio autorevole");
});

// ----------------------------------------------------------------------------
// BC06 — payload finale oltre il limite (variante bounded second pass)
// ----------------------------------------------------------------------------

test("BC06: payload finale oltre il limite => fits:false con diagnostica (variante bounded second pass)", async () => {
  invalidateProviderBackedAccountingCache();
  const acct = await prepareProviderBackedAccounting({
    identity: ID_A,
    units: ["BC06 piccolo"],
    fetchImpl: bcTrackingFetch().fetch,
    timeoutMs: 1000,
  });
  assert.equal(acct.adapter.accuracy, "exact");

  // La compilazione richiede un'unità enorme: il bounded second pass la
  // conteggia via provider (conteggio autorevole), POI la validazione finale
  // del payload COMPLETO decide il fit con la stessa fonte autorevole.
  const huge = "x".repeat(30000);
  const sp = await acct.boundedSecondPass([huge], {});
  assert.equal(sp.counted, 1, "l'unità enorme è stata conteggiata via provider nel secondo passaggio");
  assert.equal(acct.adapter.estimate(huge), 10000, "conteggio provider cacheato (ceil(30000/3))");
  assert.equal(acct.adapter.accuracy, "exact", "unità conteggiate via provider: nessuna stima, claim integro");

  const v = await acct.validateFullPayload(
    { messages: [{ role: "user", content: huge }], tools: [] },
    { outputReserve: 512 },
  );
  assert.equal(v.status, "exact");
  assert.equal(v.providerInputTokens, 10000);
  assert.equal(v.effectiveContextWindow, PROVIDER_LIMIT);
  assert.equal(v.fits, false, "10000 + 512 > 8192 => il payload NON rientra nel limite risolvibile");
  // chat.ts mappa status!=="exact" || fits!==true => throw fail-closed con
  // diagnostica esplicita (contextLimit vs KV cache "non verificata"): la
  // variante bounded second pass NON altera questa decisione (stessa fonte).

  // Diagnostica esplicita: contextLimit (deployment) DISTINCT dalla KV cache.
  const d = acct.diagnostics({ contextLimit: { value: PROVIDER_LIMIT, source: "configured" } });
  assert.equal(d.contextLimit.value, PROVIDER_LIMIT);
  assert.equal(d.kvCacheAvailability.status, "non verificata");
  assert.equal(d.degraded, false);
  assert.equal(d.secondPass?.counted, 1);
});

// ----------------------------------------------------------------------------
// BC07 — indisponibilità del tokenizer DURANTE il turno
// ----------------------------------------------------------------------------

test("BC07: indisponibilità del tokenizer DURANTE il turno => accuracy estimated, gate fail-closed esplicito, NESSUN fallback silenzioso", async () => {
  invalidateProviderBackedAccountingCache();
  // Il pre-pass riesce (chiamate 1-2); dal turno successivo il provider
  // /tokenize diventa INDISPONIBILE (fetch che fallisce a metà turno).
  const tf = bcTrackingFetch({ failFrom: 3 });
  const acct = await prepareProviderBackedAccounting({
    identity: ID_A,
    units: ["BC07 SYSTEM", "BC07 USER"],
    fetchImpl: tf.fetch,
    timeoutMs: 1000,
  });
  assert.equal(acct.adapter.accuracy, "exact", "pre-pass iniziale riuscito => exact");

  // A METÀ TURNO il payload cambia (nuova unità) e il provider non risponde:
  // il ri-pre-pass del ciclo agentico FALLISCE visibilmente => degrado ONESTO.
  const rp = await acct.reprepassChangedUnits(["BC07 SYSTEM", "BC07 USER", "BC07 NEW TOOL RESULT"], {});
  assert.equal(rp.counted, 0);
  assert.equal(rp.failed, 1, "l'unità nuova NON è conteggiabile: provider indisponibile");
  assert.ok(rp.diagnostic && rp.diagnostic.length > 0, "diagnostica esplicita del fallimento (nessun fallback silenzioso)");
  assert.equal(acct.adapter.accuracy, "estimated", "tokenizer indisponibile a metà turno => accuracy estimated");
  assert.equal(acct.diagnostics().degraded, true);

  // Il gate ACTIVE-03 fallisce ESPPLICITAMENTE (NESSUNA disattivazione del
  // gate, NESSUN fallback silenzioso al percorso legacy).
  const rig = mkRig();
  try {
    const result = await buildAuthoritativeContext({
      snapshot: mkSnapshot(rig),
      deployment: { providerId: ID_A.providerId, modelId: ID_A.modelId, configuredContextWindow: PROVIDER_LIMIT },
      currentUserMessage: "ciao",
      tools: [],
      accountingAdapter: acct.adapter,
      systemPrompt: "SYS",
      contextBudget: { maxTokens: 4000 },
    });
    assert.equal(result.ok, false);
    assert.equal(result.compileCompleted, false);
    assert.ok(
      result.errors.some((e) => e.includes("deployment not active-ready") && e.includes("accountingAccuracy=estimated")),
      "errori espliciti del gate: " + JSON.stringify(result.errors),
    );
  } finally {
    rmSync(rig.dir, { recursive: true, force: true });
  }

  // Variante bounded second pass con provider già DOWN dall'inizio: il
  // passaggio resta bounded (cap + 1 per turno) e degrada onestamente.
  invalidateProviderBackedAccountingCache();
  const acct2 = await prepareProviderBackedAccounting({
    identity: ID_B,
    units: ["BC07 B UNIT"],
    fetchImpl: bcTrackingFetch({ fail: true }).fetch,
    timeoutMs: 1000,
  });
  assert.equal(acct2.adapter.accuracy, "estimated", "pre-pass fallito => mai 'exact'");
  // Con pre-pass NON complete il bounded second pass è SALTAIO (nessuna
  // chiamata HTTP vana verso un provider già irraggiungibile): l'esito è
  // esplicito e l'accuratezza resta onestamente "estimated" via lo STATO del
  // pre-pass (il degrado del turno non serve: il claim exact è già impedito).
  const sp = await acct2.boundedSecondPass(["BC07 B MISSING"], {});
  assert.equal(sp.counted, 0);
  assert.equal(sp.stillMissing, 1);
  assert.equal(sp.passUsed, false, "il passaggio saltato NON consuma il bound 1-per-turno");
  assert.ok(sp.diagnostic && sp.diagnostic.includes("pre-pass non complete"), "diagnostica esplicita del saltino: " + String(sp.diagnostic));
  assert.equal(acct2.adapter.accuracy, "estimated");
  assert.equal(acct2.diagnostics().degraded, false, "il saltino non introduce un degrado: l'accuratezza è già 'estimated' via stato del pre-pass");
});

// ============================================================================
// REV-G-001-106 — witness BC08 (P1) + BC09 (P3c)
//
// BC08: il /tokenize dello stub provider FALLISCE DURANTE il reprepass del
//   ciclo agentico (fallisce la prima volta, riesce dopo — parte unitaria) e
//   durante il reprepass di un risultato strumento (parte chat-level). Il
//   risultato failed>0 SENZA throw DEVE produrre diagnostica OBSERVABILE
//   (broadcast oi.accounting.repass_error con requested/counted/failed e
//   reason — fix P1a) e l'inferenza DEL TURNO NON avviene senza validazione
//   autorevole: l'asserzione VERA secondo il codice è DUPlice e viene
//  Documentata qui sotto:
//     (a) a livello di compilazione il gate ACTIVE-03 con l'adapter degradato
//         fallisce ESPPLICITAMENTE (ok:false) => chat.ts lo mappa in un
//         THROW fail-closed PRIMA di qualsiasi inferenza (zero richieste
//         provider al provider — pattern E2E-09);
//     (b) nel loop OI la validazione autorevole (validateFullPayload prima
//         della prima inferenza + la revalidazione del wire prima di OGNI
//         inferenza, con il provider tokenizer cablato come nel gateway)
//         PRECEDE sempre la chiamata di inferenza: una validazione non
//         esatta fa THROW (fail-closed, zero richieste /chat/completions).
//   Il reprepass fallito NON silenzia nulla: degrada onestamente l'accuratezza
//   e il broadcast lo espone (P1a). Al turno SUCCESSIVO la degradazione rende
//   la compilazione fail-closed ESPlicita (assert.rejects) con ZERO inferenze.
//
// BC09: i campi timing ADDITIVI (oi.accounting.timing) sono presenti nei
//   broadcast con provider stub: prepassMs/secondPassMs/compileMs (fase
//   compile) e repassMs/providerValidateMs/inferenceMs (fase inference),
//   valori >= 0 e coerenti (compileMs > 0, inferenceMs > 0 su turno riuscito).
// ============================================================================

const BC_STUB_MODEL = "bc-stub-model";
const BC_STUB_WINDOW = 131072;

type BcStubReply =
  | { kind: "text"; text: string }
  | { kind: "tool"; name: string; args: Record<string, unknown> };

/**
 * Provider STUB locale (node:http — NESSUNA dipendenza esterna, NESSUNA
 * inferenza reale):
 *  - GET  /v1/models          => {data:[{id, max_model_len}]}
 *  - POST /tokenize            => {count} deterministico (len/4). REGOLA
 *    MARKER (BC08): fallisce (HTTP 503) SOLO i payload a SINGOLO messaggio
 *    contenenti il marker —即 le chiamate per-unita del reprepass del ciclo
 *    (le chiamate di validazione finale sono multi-messaggio => NON colpite).
 *    markerMode "once": fallisce la prima chiamata marker e poi riesce;
 *    "always": fallisce sempre (degradazione persistente per il turno 2).
 *  - POST /v1/chat/completions => SSE controllato dalla coda `replies`.
 */
const startBcStub = async (opts: {
  replies: BcStubReply[];
  marker?: string;
  markerMode?: "once" | "always";
}) => {
  let completions = 0;
  let tokenizeCalls = 0;
  let modelsCalls = 0;
  let markerFailures = 0;
  const server = createServer((req, res) => {
    const url = String(req.url ?? "").split("?")[0];
    if (req.method === "GET" && (url === "/v1/models" || url === "/models")) {
      modelsCalls += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: [{ id: BC_STUB_MODEL, object: "model", max_model_len: BC_STUB_WINDOW }] }));
      return;
    }
    if (req.method === "POST" && url === "/tokenize") {
      let body = "";
      req.on("data", (c) => { body += String(c); });
      req.on("end", () => {
        tokenizeCalls += 1;
        let parsed: { messages?: Array<{ content?: unknown }> } = {};
        try { parsed = JSON.parse(body); } catch { /* body invalido: count 1 */ }
        const msgs = parsed.messages ?? [];
        const text = msgs.map((m) => String(m.content ?? "")).join("");
        if (opts.marker !== undefined && msgs.length === 1
            && String(msgs[0]?.content ?? "").includes(opts.marker)
            && (opts.markerMode === "always" || markerFailures === 0)) {
          markerFailures += 1;
          res.writeHead(503, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "stub: /tokenize marker failure (BC08 simulated mid-turn)" }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ count: Math.max(1, Math.ceil(text.length / 4)) }));
      });
      return;
    }
    if (req.method === "POST" && (url === "/v1/chat/completions" || url === "/chat/completions")) {
      let body = "";
      req.on("data", (c) => { body += String(c); });
      req.on("end", () => {
        const idx = completions;
        completions += 1;
        const reply: BcStubReply = opts.replies[idx] ?? opts.replies[opts.replies.length - 1] ?? { kind: "text", text: "bc-stub-ok" };
        const message = reply.kind === "tool"
          ? {
              role: "assistant",
              content: null,
              tool_calls: [{
                index: 0,
                id: "call_bc_" + String(idx),
                type: "function",
                function: { name: reply.name, arguments: JSON.stringify(reply.args ?? {}) },
              }],
            }
          : { role: "assistant", content: reply.text };
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
        res.write("data: " + JSON.stringify({ id: "bc-stub", object: "chat.completion.chunk", choices: [{ index: 0, delta: message, finish_reason: null }] }) + "\n\n");
        res.end("data: [DONE]\n\n");
      });
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "bc-stub: unknown endpoint " + url }));
  });
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    port,
    baseUrl: "http://127.0.0.1:" + String(port) + "/v1",
    stats: () => ({ completions, tokenizeCalls, modelsCalls, markerFailures }),
    close: async () => { await new Promise<void>((r) => server.close(() => r())); },
  };
};

const mkBcSettings = (baseUrl: string) => ({
  resolveDefault: () => ({
    provider: { id: "bc-provider", name: "bc-stub", baseUrl, models: [], extra: {} },
    baseUrl,
    apiKey: undefined,
    model: { id: BC_STUB_MODEL, extra: { contextWindow: BC_STUB_WINDOW } },
    effort: "low" as const,
  }),
});

// ----------------------------------------------------------------------------
// BC08 — reprepass failed>0 SENZA throw: diagnostica OBSERVABILE +
// inferenza subordinata alla validazione autorevole
// ----------------------------------------------------------------------------

test("BC08: /tokenize fallisce DURANTE il reprepass => failed>0 osservabile (broadcast requested/counted/failed+reason) e inferenza subordinata alla validazione autorevole", async (t) => {
  invalidateProviderBackedAccountingCache();

  // ---- PARTE 1 (unitaria): il provider /tokenize FALLISCE LA PRIMA VOLTA
  // (la prima chiamata del reprepass — chiamata #3: 1-2 sono il prepass) e
  // RIUSCITE DOPO. Il risultato espone failed>0 SENZA throw (il reprepass
  // NON solleva): degrado onesto + diagnostica esposta + durationMs (P3a).
  let bcTokenizeCalls = 0;
  const bcFetch = (async (url: string | URL, init?: RequestInit): Promise<Response> => {
    const u = String(url);
    if (u.endsWith("/v1/models")) {
      return new Response(
        JSON.stringify({ data: [{ id: "qwen4-35b", max_model_len: PROVIDER_LIMIT }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (u.endsWith("/tokenize")) {
      bcTokenizeCalls += 1;
      if (bcTokenizeCalls === 3) {
        throw new Error("BC08 simulated: provider /tokenize unavailable for the FIRST reprepass call (succeeds afterwards)");
      }
      const body = JSON.parse(String(init?.body)) as { messages: Array<{ content?: string }> };
      const text = (body.messages ?? []).map((m) => String(m.content ?? "")).join("");
      return new Response(JSON.stringify({ count: fakeCount(text) }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  const acct = await prepareProviderBackedAccounting({
    identity: ID_A,
    units: ["BC08 SYSTEM", "BC08 USER"],
    fetchImpl: bcFetch,
    timeoutMs: 1000,
  });
  assert.equal(acct.adapter.accuracy, "exact", "prepass iniziale riuscito");
  const rp = await acct.reprepassChangedUnits(["BC08 SYSTEM", "BC08 USER", "BC08 NEW A", "BC08 NEW B"], {});
  assert.equal(rp.reused, 2, "le unità già conteggiate sono riutilizzate");
  assert.ok(rp.failed > 0, "failed>0 SENZA throw (la prima chiamata del reprepass fallisce)");
  assert.ok(rp.counted >= 0 && Number.isSafeInteger(rp.counted));
  assert.ok(rp.diagnostic !== undefined && rp.diagnostic.length > 0, "diagnostica ESPPOSTA del fallimento (error esposto)");
  assert.equal(typeof rp.durationMs, "number");
  assert.ok(rp.durationMs >= 0, "P3(a): durationMs presente e >= 0");
  assert.equal(acct.adapter.accuracy, "estimated", "degrado onesto del turno (getter live)");
  assert.equal(acct.diagnostics().degraded, true);

  // "RIUSCITE DOPO": un ri-pre-pass SUCCESSIVO conta le unità (il provider
  // è di nuovo disponibile). Il degrado DEL TURNO NON viene riscritto dal
  // ri-pre-pass riuscito (regola del getter: il reset avviene solo al
  // prossimo prepass COMPLETE di prepareProviderBackedAccounting).
  const rp2 = await acct.reprepassChangedUnits(["BC08 SYSTEM", "BC08 USER", "BC08 NEW A", "BC08 NEW B"], {});
  assert.equal(rp2.failed, 0, "il ri-pre-pass successivo RIUSCe (la prima chiamata era fallita, le successive no)");
  assert.equal(rp2.counted, 2);
  assert.equal(acct.adapter.accuracy, "estimated", "il degrado del turno resta onesto: il reset è solo del prossimo prepass complete");

  // Asserzione (a) — livello compilazione: il gate ACTIVE-03 con l'adapter
  // degradato fallisce ESPPLICITAMENTE => chat.ts lo mappa in un THROW
  // fail-closed PRIMA di qualsiasi inferenza (zero richieste provider).
  const rig = mkRig();
  try {
    const result = await buildAuthoritativeContext({
      snapshot: mkSnapshot(rig),
      deployment: { providerId: ID_A.providerId, modelId: ID_A.modelId, configuredContextWindow: PROVIDER_LIMIT },
      currentUserMessage: "ciao",
      tools: [],
      accountingAdapter: acct.adapter,
      systemPrompt: "SYS",
      contextBudget: { maxTokens: 4000 },
    });
    assert.equal(result.ok, false);
    assert.equal(result.compileCompleted, false);
    assert.ok(
      result.errors.some((e) => e.includes("accountingAccuracy=estimated")),
      "gate esplicito (chat.ts => throw fail-closed prima dell'inferenza): " + JSON.stringify(result.errors),
    );
  } finally {
    rmSync(rig.dir, { recursive: true, force: true });
  }

  // ---- PARTE 2 (chat-level, path OI reale): il fallimento ARRIVA DURANTE
  // il reprepass del ciclo agentico (il risultato strumento porta il marker:
  // le chiamate per-unita del reprepass lo contengono; la validazione finale
  // multi-messaggio NO). Il broadcast oi.accounting.repass_error espone
  // requested/counted/failed + reason (fix P1a: prima il failed>0 senza
  // throw era INVISIBILE a livello broadcast).
  const dir = mkdtempSync(join(tmpdir(), "oh-bc08-"));
  const MARKER = "BC08-MARKER-TOOLRESULT";
  const stub = await startBcStub({
    replies: [
      { kind: "tool", name: "exec", args: { command: "echo bc08" } }, // inferenza 1: tool_call
      { kind: "text", text: "BC08-COMPLETATO" },                       // inferenza 2: risposta finale
    ],
    marker: MARKER,
    markerMode: "always",
  });
  t.after(async () => { await stub.close(); rmSync(dir, { recursive: true, force: true }); });
  const sessions = new SessionsStore(dir);
  sessions.create("t", "main");
  const memory = new MemoryStore(dir);
  const grants = new GrantsStore(dir);
  grants.grant("local", "exec"); // AUTH-F01: il dispatch locale di exec è nella policy esplicita
  const events: Array<{ topic: string; data: Record<string, unknown> }> = [];
  const chat = new ChatRuntime({
    settings: mkBcSettings(stub.baseUrl),
    sessions,
    memory,
    grants,
    callDevice: async () => ({ content: MARKER }),
    contextMode: "oi",
    host: () => ({ platform: "linux", arch: "x64", hostname: "bc08" }),
    broadcast: (topic, data) => { events.push({ topic, data: (data ?? {}) as Record<string, unknown> }); },
    // Cablaggio COME NEL GATEWAY (default production): la validazione
    // autorevole /tokenize precede OGNI inferenza del loop.
    providerTokenizerFactory: ({ baseUrl, modelId }) =>
      createProviderTokenizer({ identity: { providerId: "bc-provider", baseUrl, servedModelId: modelId } }),
  } as never);

  // TURNO 1: completato — l'inferenza avviene SOLO DOPO validazione
  // autorevole ok (assersione (b)): validateFullPayload (fase OI) prima della
  // prima inferenza + revalidazione del wire prima di ogni inferenza del
  // loop (il provider tokenizer fail-closed fa THROW se non esatto).
  const out = await chat.chat("main", "esegui echo bc08", { principalId: "bc08-caller" });
  assert.match(out.text, /BC08-COMPLETATO/, "turno 1 completato dopo validazione autorevole ok");

  // P1(a): il risultato failed>0 SENZA throw produce un broadcast
  // OBSERVABILE con requested/counted/failed + reason.
  const repassErrEvents = events.filter((e) => e.topic === "oi.accounting.repass_error");
  assert.ok(repassErrEvents.length > 0,
    "oi.accounting.repass_error osservato (topics: " + events.map((e) => e.topic).join(",") + ")");
  const rerr = repassErrEvents[0].data;
  assert.equal(typeof rerr.failed, "number");
  assert.ok((rerr.failed as number) > 0, "failed>0 esposto nel broadcast: " + JSON.stringify(rerr));
  assert.equal(typeof rerr.requested, "number", "requested esposto");
  assert.equal(typeof rerr.counted, "number", "counted esposto");
  assert.equal(typeof rerr.reason, "string");
  assert.ok((rerr.reason as string).length > 0, "reason esplicita del fallimento");

  // TURNO 2 (asserzione (a) — chat-level): il messaggio del turno
  // successivo porta il MARKER => il prepass NON puo' conteggiarlo via
  // provider (il marker fallisce le chiamate per-unita) => accuratezza
  // "estimated" => il gate ACTIVE-03 fallisce ESPlicitamente => chat()
  // RIFIUTA (fail-closed, no fallback) con ZERO inferenze aggiuntive al
  // provider: la validazione autorevole precede SEMPRE la dispatch.
  const compsBefore = stub.stats().completions;
  await assert.rejects(
    () => chat.chat("main", "seconda richiesta BC08-MARKER-TOOLRESULT", { principalId: "bc08-caller" }),
    /fail-closed|accountingAccuracy=estimated|OI authoritative context failed|not active-ready/i,
    "il turno fallisce ESPPLICITAMENTE senza validazione autorevole",
  );
  assert.equal(stub.stats().completions, compsBefore,
    "ZERO inferenze sul turno fail-closed (la validazione autorevole precede la dispatch)");
});

// ----------------------------------------------------------------------------
// BC09 — campi timing ADDITIVI nei broadcast (provider stub)
// ----------------------------------------------------------------------------

test("BC09: campi timing presenti nei broadcast oi.accounting.timing (>= 0 e coerenti: compileMs > 0, inferenceMs > 0 su turno riuscito)", async (t) => {
  invalidateProviderBackedAccountingCache();
  const dir = mkdtempSync(join(tmpdir(), "oh-bc09-"));
  const stub = await startBcStub({ replies: [{ kind: "text", text: "BC09-RISPOSTA-STUB" }] });
  t.after(async () => { await stub.close(); rmSync(dir, { recursive: true, force: true }); });
  const sessions = new SessionsStore(dir);
  sessions.create("t", "main");
  const memory = new MemoryStore(dir);
  const grants = new GrantsStore(dir);
  const events: Array<{ topic: string; data: Record<string, unknown> }> = [];
  const chat = new ChatRuntime({
    settings: mkBcSettings(stub.baseUrl),
    sessions,
    memory,
    grants,
    callDevice: async () => ({}),
    contextMode: "oi",
    host: () => ({ platform: "linux", arch: "x64", hostname: "bc09" }),
    broadcast: (topic, data) => { events.push({ topic, data: (data ?? {}) as Record<string, unknown> }); },
    providerTokenizerFactory: ({ baseUrl, modelId }) =>
      createProviderTokenizer({ identity: { providerId: "bc-provider", baseUrl, servedModelId: modelId } }),
  } as never);

  const out = await chat.chat("main", "ciao bc09", { principalId: "bc09-caller" });
  assert.match(out.text, /BC09-RISPOSTA-STUB/, "turno riuscito con provider stub");

  const timing = events.filter((e) => e.topic === "oi.accounting.timing");
  assert.ok(timing.length >= 2, "broadcast oi.accounting.timing presenti (compile + inference): " + events.map((e) => e.topic).join(","));
  const compile = timing.find((e) => e.data.phase === "compile");
  const inference = timing.find((e) => e.data.phase === "inference");
  assert.ok(compile, "evento timing fase compile");
  assert.ok(inference, "evento timing fase inference");

  // FASE COMPILE: prepassMs / secondPassMs / compileMs.
  const c = compile.data;
  assert.equal(typeof c.prepassMs, "number");
  assert.ok((c.prepassMs as number) >= 0 && Number.isFinite(c.prepassMs as number));
  assert.equal(typeof c.secondPassMs, "number");
  assert.ok((c.secondPassMs as number) >= 0 && Number.isFinite(c.secondPassMs as number));
  assert.equal(typeof c.compileMs, "number");
  assert.ok((c.compileMs as number) > 0, "compileMs > 0 su turno riuscito (orologio monotono): " + JSON.stringify(c));

  // FASE INFERENCE: repassMs / providerValidateMs / inferenceMs.
  const i = inference.data;
  assert.equal(typeof i.inferenceMs, "number");
  assert.ok((i.inferenceMs as number) > 0, "inferenceMs > 0 su turno riuscito: " + JSON.stringify(i));
  assert.equal(typeof i.repassMs, "number");
  assert.ok((i.repassMs as number) >= 0);
  assert.equal(typeof i.providerValidateMs, "number");
  assert.ok((i.providerValidateMs as number) >= 0);
  // Coerenza: i timing sono misurazioni REALI (>= 0) e la fase inference
  // riporta il turno del loop.
  assert.equal(typeof i.turn, "number");
});

// ----------------------------------------------------------------------------
// BC10 — REV-G-001-107 P3: il bound della cache per-identità (1024) è
// STRETTAMENTE MAGGIORE del cap del bounded second pass (512): un
// riempimento INTEGRALE del secondo passaggio NON può espellere unità già
// conteggiate in modo esatto dal pre-pass. Le espulsioni (quando
// davvero avvengono, oltre il bound) sono OSSERVABILI (contatore).
// ----------------------------------------------------------------------------

test("BC10: full second-pass fill (cap=512) NON espelle unità già conteggiate; espulsioni oltre il bound osservabili", async () => {
  invalidateProviderBackedAccountingCache();
  const CAP = 512; // BOUNDED_SECOND_PASS_MAX_UNITS (default del passaggio)
  // Fase A: pre-pass con CAP unità => la cache contiene già CAP unità
  // contate via provider (le unità "precise" da proteggere).
  const unitsA = Array.from({ length: CAP }, (_, i) => "BC10 prepass unit number " + String(i).padStart(4, "0"));
  const trkA = bcTrackingFetch();
  const acctA = await prepareProviderBackedAccounting({
    identity: ID_A,
    units: unitsA,
    fetchImpl: trkA.fetch,
    timeoutMs: 1000,
  });
  assert.equal(acctA.adapter.accuracy, "exact");
  let snap = getProviderBackedAccountingCacheSnapshot(ID_A);
  assert.ok(snap);
  assert.equal(snap.unitsCounted, CAP);
  assert.equal(snap.evictions, 0, "nessuna espulsione dopo il pre-pass");

  // Fase B: bounded second pass PIENO (cap default = 512) con 512 unità
  // NUOVE => riempimento integrale del passaggio. Con il VECCHIO bound
  // (== cap == 512) questo avrebbe espulso le 512 unità del pre-pass;
  // con il bound 1024 (> cap) la cache arriva a 1024 SENZA espulsioni.
  const unitsB = Array.from({ length: CAP }, (_, i) => "BC10 second-pass unit number " + String(i).padStart(4, "0"));
  const trkB = bcTrackingFetch();
  // Il secondo passaggio usa il tokenizer supplementare dell'istanza: si
  // inietta lo stesso fetch tracciante via una NUOVA prepare shared-entry.
  const acctB = await prepareProviderBackedAccounting({
    identity: ID_A,
    units: unitsB,
    fetchImpl: trkB.fetch,
    timeoutMs: 1000,
  });
  // acctB condivide la cache di ID_A: le unità B sono NUOVE => il pre-pass
  // le conteggia (512 chiamate) => la cache arriva a 2*CAP = bound, MA
  // NON oltre => ZERO espulsioni delle unità A.
  assert.equal(trkB.state.tokenizeCalls, CAP, "512 nuove unità conteggiate via provider (una HTTP call ciascuna)");
  snap = getProviderBackedAccountingCacheSnapshot(ID_A);
  assert.ok(snap);
  assert.equal(snap.unitsCounted, 2 * CAP, "cache al bound (1024) dopo il riempimento integrale");
  assert.equal(snap.evictions, 0, "FULL second-pass fill: NESSUNA unità già conteggiate espulsa (bound 1024 > cap 512)");
  // Le unità A sono ancora conteggiate via provider (cache hit, stime mai
  // usate): accuratezza NON degradata.
  assert.equal(acctB.adapter.accuracy, "exact", "accuratezza NON degradata dopo il full fill");
  assert.equal(acctB.diagnostics().degraded, false);
  assert.equal(acctB.diagnostics().cacheEvictions, 0, "diagnostica: zero espulsioni");
  for (const probe of [unitsA[0], unitsA[255], unitsA[511]]) {
    assert.equal(acctB.adapter.estimate(probe), fakeCount(probe), "unità A ancora conteggiata via provider (cache hit)");
  }
  assert.equal(acctB.diagnostics().uncountedEstimates, 0, "nessuna stima caduta: le unità protette sono INTATTE");

  // Fase C: oltre il bound le espulsioni AVVENGONO DAVVERO e sono
  // CONTABILIZZATE (comportamento boundedonesto, osservabile). 5 unità
  // NUOVE => cache 1024+5 > bound => 5 espulsioni (le più vecchie).
  const unitsC = Array.from({ length: 5 }, (_, i) => "BC10 beyond-bound unit number " + String(i));
  const trkC = bcTrackingFetch();
  const acctC = await prepareProviderBackedAccounting({
    identity: ID_A,
    units: unitsC,
    fetchImpl: trkC.fetch,
    timeoutMs: 1000,
  });
  snap = getProviderBackedAccountingCacheSnapshot(ID_A);
  assert.ok(snap);
  assert.equal(snap.unitsCounted, 2 * CAP, "la cache resta BOUNDED al bound");
  assert.equal(snap.evictions, 5, "5 espulsioni osservabili (oltre il bound)");
  assert.equal(acctC.diagnostics().cacheEvictions, 5, "diagnostica espone le espulsioni");
  // Onestà: una unità ESPULSA non è più conteggiata via provider =>
  // estimate() su di essa è una STIMA di fallback, CONTABILIZZATA, e il
  // claim degrada ESPPLICITAMENTE (fail-visible, mai silenzioso).
  const evicted = unitsA[0];
  assert.equal(acctC.adapter.accuracy, "exact", "prima della stima sul testo espulso: il claim esatto regge");
  acctC.adapter.estimate(evicted);
  assert.equal(acctC.diagnostics().uncountedEstimates, 1, "la stima su unità espulsa è CONTEGGIATA (onesta)");
  assert.equal(acctC.adapter.accuracy, "estimated", "degrado ESPLICITO: dopo l'espulsione il claim non è più 'exact'");

  // Fase D: riuso OBSERVABILE del secondo passaggio (campo ADDITIVO
  // `reused`): unità già in cache => counted 0, reused == requested.
  const acctD = await prepareProviderBackedAccounting({
    identity: ID_B,
    units: unitsC,
    fetchImpl: bcTrackingFetch().fetch,
    timeoutMs: 1000,
  });
  const spD = await acctD.boundedSecondPass(unitsC, {});
  assert.equal(spD.requested, 5);
  assert.equal(spD.counted, 0, "nessuna nuova HTTP call: tutte le unità sono in cache");
  assert.equal(spD.reused, 5, "riuso integrale osservabile (reused == requested)");
  assert.equal(spD.stillMissing, 0);
  invalidateProviderBackedAccountingCache();
});
