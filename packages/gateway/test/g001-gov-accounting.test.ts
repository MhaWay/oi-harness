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
    assert.equal(result.request?.accountingAdapter.accuracy, "exact");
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
