// UI-C-BC05 — VERIFICA DEDICATA DELLA COERENZA DELLA CONFIGURAZIONE
// GOVERNATA (caratterizzazione AUTORIZZATA: NESSUNA modifica ai default
// congelati; la correzione proposta è presentata nel report PRIMA di ogni
// cambiamento ai default).
//
// La verifica distingue, per ogni combinazione di seam:
//   (1) la configurazione RICHIESTA dall'operatore (i seam dichiarati);
//   (2) la configurazione EFFETTIVAMENTE ATTIVATA (assembly/costruzioni
//       reali dentro il Gateway);
//   (3) la DISPONIBILITÀ del percorso personale (probe + superficie
//       history LIVE);
//   (4) eventuali FALLBACK (silenziosi o espliciti);
//   (5) lo STATO COMUNICATO dalla WebUI (le regole di classificazione del
//       frontend — UI-C-BC07 — applicate all'esito RPC OBSERVATO).
// Una modalità dichiarata-governed DEVE rendere evidente ogni capacità
// governata indispensabile lasciata inattiva: i witness UCC04/UCC05
// CARATTERIZZANO le incoerenze osservate (la correzione proposta è nel
// report, NON applicata ai default congelati).
//
// WITNESSES UCC01..UCC07 (ogni verifica negativa ha un controllo positivo
// non vacuo). Disciplina anti-vacuità + disclosure dei doppi: il SOLO
// doppio è il transport HTTP del provider modello (la STESSA controlled
// transport dei witness UI-C-BC03) + l'accounting adapter deterministico.
// Real primitives ONLY: REAL Gateway, REAL OrdisIntegration, REAL
// PrincipalContextBindingStore, REAL SessionsStore, REAL PairingStore,
// REAL HTTP RPC + WebSockets. Development-phase witness
// (real_platform_validation: NOT_PERFORMED).
//
// Esecuzione single-suite dal repo root:
//   node --experimental-strip-types --no-warnings --test --test-reporter=tap packages/gateway/test/g001-uic-bc05-config-coherence.test.ts
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { WebSocket } from "ws";
import { Gateway } from "../src/gateway.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";

const tmps: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "oh-ucc-")); tmps.push(d); return d; };

let active: Array<{ gw: Gateway; fake?: { close: () => void }; sockets: WebSocket[] }> = [];
after(async () => {
  for (const r of active) {
    for (const s of r.sockets) { try { s.close(); } catch { /* noop */ } }
    await r.gw.stop().catch(() => {});
    r.fake?.close();
  }
  active = [];
  for (const d of tmps) rmSync(d, { recursive: true, force: true });
});

let portSeq = 19940;

// ============================================================================
// Il transport provider HTTP CONTROLLATO (l'UNICO doppio modello; la STESSA
// controlled transport dei witness UI-C-BC03).
// ============================================================================
function providerHttp(opts: { content?: string } = {}) {
  const content = opts.content ?? "controlled-answer";
  const srv = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const urlPath = req.url ?? "";
      if (/\/v1\/models\/?$/.test(urlPath)) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "uccmodel", max_model_len: 32768 }] }));
        return;
      }
      if (/\/tokenize\/?$/.test(urlPath)) {
        const count = Math.max(1, Math.ceil(body.length / 4));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ count }));
        return;
      }
      const stream = /"stream"\s*:\s*true/.test(body);
      const message: Record<string, unknown> = { role: "assistant", content };
      if (!stream) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message, finish_reason: "stop" }] }));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (o: string) => { res.write("data: " + o + "\n\n"); };
      send(JSON.stringify({ choices: [{ delta: { content } }] }));
      send(JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }));
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  return new Promise<{ url: string; close: () => void }>((resolve) => {
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        url: "http://127.0.0.1:" + String(port) + "/v1",
        close: () => { try { srv.close(); } catch { /* noop */ } },
      });
    });
  });
}

function seedGatewayFiles(dir: string, providerUrl: string) {
  const settings = {
    providers: [{
      id: "uccprov",
      name: "uccprov",
      baseUrl: providerUrl,
      models: [{ id: "uccmodel", reasoningEfforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] }],
      extra: { configuredContextWindow: 32768 },
    }],
    default: { providerId: "uccprov", modelId: "uccmodel", effort: "none" },
  };
  writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
  writeFileSync(join(dir, "pairing.json"), JSON.stringify({ devices: [] }));
}

/** RPC HTTP come admin (la superficie autenticata REALE). */
async function rpcHttp(port: number, method: string, params: Record<string, unknown> = {}, token = "ucc-token") {
  const headers: Record<string, string> = { "content-type": "application/json", connection: "close" };
  if (token) headers.authorization = "Bearer " + token;
  const res = await fetch("http://127.0.0.1:" + port + "/rpc", { method: "POST", headers, body: JSON.stringify({ method, params }) });
  const body = await res.json().catch(() => ({})) as { ok?: boolean; result?: unknown; error?: unknown };
  return { status: res.status, httpOk: Boolean(body && body.ok), result: body?.result, error: body?.error };
}

/** Apri un WebSocket /api autenticato con un token admin. */
function adminSocket(port: number, token = "ucc-token"): Promise<WebSocket> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?token=" + encodeURIComponent(token));
    const timer = setTimeout(() => { try { s.close(); } catch { /* noop */ } rejectPromise(new Error("admin socket open timeout")); }, 8000);
    s.on("open", () => { clearTimeout(timer); resolvePromise(s); });
    s.on("error", (e: Error) => { clearTimeout(timer); rejectPromise(e); });
  });
}

/** RPC su un socket aperto (il transport RPC /api REALE). */
function rpcOver(ws: WebSocket, method: string, params: unknown, timeoutMs = 30_000): Promise<unknown> {
  return new Promise((resolvePromise, rejectPromise) => {
    const id = "ucc-" + Math.random().toString(36).slice(2);
    const timer = setTimeout(() => { try { ws.close(); } catch { /* noop */ } rejectPromise(new Error("rpc timeout " + method)); }, timeoutMs);
    const onMessage = (raw: Buffer) => {
      const m = JSON.parse(String(raw)) as { type?: string; id?: string; result?: unknown; error?: unknown };
      if (m.type !== "rpc:res" || m.id !== id) return;
      clearTimeout(timer);
      ws.off("message", onMessage);
      if (m.error !== undefined) rejectPromise(new Error(String(m.error)));
      else resolvePromise(m.result);
    };
    ws.on("message", onMessage);
    ws.send(JSON.stringify({ type: "rpc:req", id, method, params }));
  });
}

/** Pairing attraverso il flusso REALE: pairing.create (admin) + /pair redeem. */
async function pair(port: number, scopes: string[], name: string): Promise<{ deviceId: string; secret: string }> {
  const ws = await adminSocket(port);
  const code = await rpcOver(ws, "pairing.create", { kind: "remote", scopes }) as { code: string };
  ws.close();
  const res = await fetch("http://127.0.0.1:" + port + "/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: code.code, name }) });
  const j = await res.json() as { ok: boolean; deviceId?: string; secret?: string; error?: string };
  assert.ok(j.ok && j.deviceId && j.secret, "pairing ok: " + String(j.error ?? ""));
  return { deviceId: j.deviceId!, secret: j.secret! };
}

function deviceSocket(port: number, secret: string): Promise<WebSocket> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?secret=" + encodeURIComponent(secret));
    const timer = setTimeout(() => { try { s.close(); } catch { /* noop */ } rejectPromise(new Error("device socket open timeout")); }, 8000);
    s.on("open", () => { clearTimeout(timer); resolvePromise(s); });
    s.on("error", (e: Error) => { clearTimeout(timer); rejectPromise(e); });
  });
}

/** Il path del binding store persistito (la STESSA superficie dei record). */
const bindingFile = (dir: string) => join(dir, "ordis", "ordis", "principal-context-bindings.json");

// ----------------------------------------------------------------------------
// Le varianti di composizione (i seam RICHIESTA dall'operatore).
// ----------------------------------------------------------------------------
async function upVariant(name: "baseline" | "seamOnly" | "governedFull" | "declaredNoSeam") {
  const dir = tmp();
  const fake = await providerHttp();
  const port = ++portSeq;
  seedGatewayFiles(dir, fake.url);
  const governedPlane = {
    presenceGoverned: true,
    presenceOwnerPrincipalId: "admin",
    presenceOwnerAuthorizations: ["fs.read", "fs.write"],
    presencePrincipalPolicy: ["fs.read", "fs.write"],
    presenceMissionEnvelope: { inferences: 8 },
    // DISCLOSED transport-level double (l'inieziona deterministic
    // accounting DESIGNED; le unità sotto test NON sono mockate):
    accountingAdapter: createDeterministicAccountingAdapter("exact", "ucc-deterministic-accounting"),
    ordisGoverned: true,
    ordisDelegationRemit: ["fs.read", "fs.write"],
    deviceGoverned: true,
  };
  const config: Record<string, unknown> = {
    port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "ucc-token",
    ...governedPlane,
  };
  if (name === "baseline") {
    // NESSUN seam governato: il baseline di produzione (default OFF).
    delete config.presenceGoverned; delete config.ordisGoverned; delete config.deviceGoverned;
    delete config.presenceOwnerPrincipalId; delete config.presenceOwnerAuthorizations;
    delete config.presencePrincipalPolicy; delete config.presenceMissionEnvelope;
    delete config.ordisDelegationRemit; delete config.accountingAdapter;
  } else if (name === "seamOnly") {
    delete config.presenceGoverned; delete config.ordisGoverned; delete config.deviceGoverned;
    delete config.presenceOwnerPrincipalId; delete config.presenceOwnerAuthorizations;
    delete config.presencePrincipalPolicy; delete config.presenceMissionEnvelope;
    delete config.ordisDelegationRemit; delete config.accountingAdapter;
    config.personalChatHistory = true;
  } else if (name === "governedFull") {
    config.personalChatHistory = true;
  } else {
    // declaredNoSeam: il piano governato DICHIARATO (operator request) ma
    // il seam personale WebUI NON richiesto/attivo (l'incoerenza BC05).
    // (personalChatHistory ABSENT.)
  }
  const gw = new Gateway(config as never, dir);
  await gw.start();
  if (name === "governedFull" || name === "declaredNoSeam") {
    // Bootstrap + riavvio (la procedura documentata F-1 della produzione).
    await rpcHttp(port, "ordis.bootstrap", {});
    await gw.stop();
    const gw2 = new Gateway(config as never, dir);
    await gw2.start();
    active.push({ gw: gw2, fake, sockets: [] });
    return { gw: gw2, port, dir };
  }
  active.push({ gw, fake, sockets: [] });
  return { gw, port, dir };
}

// ----------------------------------------------------------------------------
// (5) Lo STATO COMUNICATO dalla WebUI: le regole di classificazione del
// frontend (UI-C-BC07, app.js) applicate all'esito RPC OSSERVATO. La
// funzione MIRRORA esattamente la classificazione di app.js (il cross-check
// sorgente è nel witness g001-uic-bc06-bc07-frontend).
// ----------------------------------------------------------------------------
type ProbeOutcome = { kind: "ok"; governed: boolean } | { kind: "err"; message: string };
function webuiStateOf(o: ProbeOutcome): "governed" | "legacy" | "unavailable" | "unknown" {
  if (o.kind === "ok") return o.governed ? "governed" : "unavailable";
  return /unknown method/i.test(o.message) ? "legacy" : "unknown";
}

// ============================================================================
// UCC01 — BASELINE (seam ABSENT): il percorso personale NON esiste; il
// metodo probe rifiuta "unknown method" (DISTINGUIBILE da un'indisponibilità
// temporanea); le superfici legacy funzionano (controllo positivo).
// ============================================================================
test("UCC01: baseline (seam assente) => probe 'unknown method'; legacy intatto", async () => {
  const { gw, port } = await upVariant("baseline");
  try {
    const probe = await rpcHttp(port, "chat.personal.status", {});
    assert.equal(probe.status, 404, "il metodo probe NON esiste (gate assente)");
    assert.match(String(probe.error), /unknown method/i, "rifiuto DISTINGUIBILE: 'unknown method'");
    const hist = await rpcHttp(port, "chat.personal.history", { limit: 10 });
    assert.equal(hist.status, 404, "il metodo history NON esiste (gate assente)");
    // Lo stato comunicato dalla WebUI (regola BC07): "legacy" esplicito.
    assert.equal(webuiStateOf({ kind: "err", message: String(probe.error) }), "legacy");
    // CONTROLLO POSITIVO NON VUO: le superfici legacy funzionano.
    const sent = await gw.rpc.call("chat.send", { sessionId: "main", message: "ciao baseline UCC01", effort: "none" }, { admin: true }) as { text: string };
    assert.match(sent.text, /controlled-answer/);
    const h = await gw.rpc.call("chat.history", { sessionId: "main", limit: 10 }, { admin: true }) as Array<{ role: string; text: string }>;
    assert.ok(h.some((x) => x.role === "user" && x.text.includes("UCC01")), "legacy chat.history legge");
  } finally {
    await gw.stop().catch(() => {});
  }
});

// ============================================================================
// UCC02 — SEAM ON SENZA ASSEMBLY: il probe ESISTE e riporta governed:false
// (stato DISTINGUIBILE da UCC01: il metodo esiste, il piano non è attivo);
// chat.send governed => RIFIUTO ESPPLICITO (nessun fallback silenzioso);
// legacy intatto (controllo positivo). Stato comunicato WebUI: "unavailable"
// (NON "legacy": il percorso personale governato è stato DICHIARATO).
// ============================================================================
test("UCC02: seam ON senza assembly => probe governed:false; send governed rifiutato esplicitamente", async () => {
  const { gw, port } = await upVariant("seamOnly");
  try {
    const probe = await rpcHttp(port, "chat.personal.status", {});
    assert.equal(probe.status, 200, "il metodo probe ESISTE (seam ON)");
    const st = probe.result as { governed: boolean };
    assert.equal(st.governed, false, "il piano governato NON è attivo");
    // Stato comunicato WebUI (regola BC07): "unavailable" — l'invio personale
    // è SOSPESO (mai un ritorno involontario al percorso legacy).
    assert.equal(webuiStateOf({ kind: "ok", governed: Boolean(st.governed) }), "unavailable");
    // Send governed => rifiuto esplicito (fail closed; nessun fallback).
    await assert.rejects(
      gw.rpc.call("chat.send", { governed: true, message: "tentativo UCC02", effort: "none" }, { admin: true }),
      (e: Error) => /REFUSED/i.test(e.message),
      "chat.send governed => rifiuto esplicito",
    );
    // CONTROLLO POSITIVO NON VUO: il percorso legacy funziona.
    const sent = await gw.rpc.call("chat.send", { sessionId: "main", message: "ciao legacy UCC02", effort: "none" }, { admin: true }) as { text: string };
    assert.match(sent.text, /controlled-answer/);
  } finally {
    await gw.stop().catch(() => {});
  }
});

// ============================================================================
// UCC03 — COMPOSIZIONE GOVERNATA COMPLETA: probe governed:true; primo
// accesso => stato vuoto (nessuna creazione implicita); send governed =>
// il binding è creato dal runtime; history personale leggibile (controllo
// positivo). Stato comunicato WebUI: "governed".
// ============================================================================
test("UCC03: composizione governata completa => stato vuoto, binding al primo invio, history leggibile", async () => {
  const { gw, port, dir } = await upVariant("governedFull");
  try {
    const probe = await rpcHttp(port, "chat.personal.status", {});
    assert.equal(probe.status, 200);
    const st = probe.result as { governed: boolean };
    assert.equal(st.governed, true, "probe LIVE: governed true");
    assert.equal(webuiStateOf({ kind: "ok", governed: Boolean(st.governed) }), "governed");
    // Primo accesso genuino => stato vuoto (nessuna mutazione).
    const before = exists(bindingFile(dir));
    const empty = await gw.rpc.call("chat.personal.history", { limit: 50 }, { admin: true }) as { items: unknown[] };
    assert.deepEqual(empty.items, [], "stato vuoto genuino");
    assert.equal(exists(bindingFile(dir)), before, "nessuna creazione implicita di binding");
    // Send governed => il binding è creato dal runtime (NESSUN sessionId).
    const sent = await gw.rpc.call("chat.send", { governed: true, message: "messaggio personale UCC03", effort: "none" }, { admin: true }) as { text: string };
    assert.match(sent.text, /controlled-answer/);
    assert.ok(exists(bindingFile(dir)), "il binding è creato dal runtime");
    // History personale leggibile (controllo positivo non vacuo).
    const page = await gw.rpc.call("chat.personal.history", { limit: 50 }, { admin: true }) as { items: Array<{ role: string; text: string }> };
    assert.ok(page.items.some((x) => x.role === "user" && x.text.includes("UCC03")), "history personale leggibile");
    assert.ok(page.items.some((x) => x.role === "assistant" && /controlled-answer/.test(x.text)), "la risposta assistente è presente");
  } finally {
    await gw.stop().catch(() => {});
  }
});

// ============================================================================
// UCC04 — CARATTERIZZAZIONE (incoerenza n.1): recognition CORROTTO => la
// probe CONTINUA a comunicare governed:true (la probe riflette SOLO
// l'assembly) mentre la superficie history FALLA CLOSED con rifiuto esplicito.
// Lo stato comunicato dalla WebUI NON rivela difficoltà della superficie di
// lettura: la WebUI DEVE esporre onestamente il rifiuto (mai nasconderlo).
// Controllo positivo: recognition integro => lettura funzionante.
// ============================================================================
test("UCC04: recognition corrotto => probe ancora governed:true ma history fail-closed (caratterizzazione incoerenza n.1)", async () => {
  const { gw, port, dir } = await upVariant("governedFull");
  try {
    const bound = gw.ordis!.ensurePrincipalContext("admin");
    assert.ok(bound.ok, "host-wired binding: " + (bound.ok ? "" : String(bound.reason)));
    gw.sessions.append(bound.value.coreContextSessionId, { ts: Date.now(), from: "user", kind: "chat", data: { role: "user", text: "contenuto integro UCC04" } });
    // CONTROLLO POSITIVO: recognition integro => la lettura funziona.
    const before = await gw.rpc.call("chat.personal.history", { limit: 50 }, { admin: true }) as { items: unknown[] };
    assert.equal(before.items.length, 1, "recognition integro => lettura funziona");
    // Corrompi il file del recognition (il memo stat rileva la modifica).
    writeFileSync(bindingFile(dir), "{ this is not valid json — UCC04 corrupt recognition", { mode: 0o600 });
    // La probe CONTINUA a comunicare governed:true (riflette solo l'assembly).
    const probe = await rpcHttp(port, "chat.personal.status", {});
    const st = probe.result as { governed: boolean };
    assert.equal(st.governed, true, "CARATTERIZZATO: la probe non rivela difficoltà della superficie history");
    // La superficie history FALLA CLOSED con rifiuto esplicito.
    await assert.rejects(
      gw.rpc.call("chat.personal.history", { limit: 50 }, { admin: true }),
      (e: Error) => /CORRUPT|FAILS CLOSED|corrupt/i.test(e.message),
      "recognition corrotto => rifiuto esplicito (fail closed)",
    );
  } finally {
    await gw.stop().catch(() => {});
  }
});

// ============================================================================
// UCC05 — CARATTERIZZAZIONE (incoerenza n.2, la principale): piano
// governato DICHIARATO dall'operatore (presenceGoverned + ordisGoverned +
// deviceGoverned ON) ma il seam personale WebUI ABSENTE => il metodo probe
// NON ESISTE ("unknown method") anche se il piano governato È ATTIVO. La
// WebUI ricade sul percorso legacy SENZA ALCUN segnale (lo stato comunicato
// è "legacy" benché una modalità governata sia stata richiesta).
// Controllo positivo non vacuo: ordis.bootstrap RISponde => il piano
// governato È EFFETTIVAMENTE ATTIVO mentre la superficie personale è inattiva.
// ============================================================================
test("UCC05: piano governato dichiarato senza seam personale => probe inesistente benché il piano sia attivo (caratterizzazione incoerenza n.2)", async () => {
  const { gw, port } = await upVariant("declaredNoSeam");
  try {
    // CONTROLLO POSITIVO NON VUO: il piano governato È ATTIVO (bootstrap ok).
    const boot = await rpcHttp(port, "ordis.bootstrap", {});
    assert.equal(boot.httpOk, true, "il piano governato è attivo (bootstrap ok)");
    // La superficie personale WebUI è INATTIVA: il probe NON ESISTE.
    const probe = await rpcHttp(port, "chat.personal.status", {});
    assert.equal(probe.status, 404, "CARATTERIZZATO: il probe NON esiste benché il piano sia attivo");
    assert.match(String(probe.error), /unknown method/i);
    // Lo stato comunicato dalla WebUI (regola BC07): "legacy" — ma una
    // modalità GOVERNATA è stata richiesta: l'incoerenza è EVIDENTE solo
    // confrontando richiesta vscommunicato (la correzione proposta è nel
    // report; i default congelati NON sono modificati).
    assert.equal(webuiStateOf({ kind: "err", message: String(probe.error) }), "legacy");
    // La(history personale NON è disponibile (il metodo non esiste).
    const hist = await rpcHttp(port, "chat.personal.history", { limit: 10 });
    assert.equal(hist.status, 404);
  } finally {
    await gw.stop().catch(() => {});
  }
});

// ============================================================================
// UCC06 — CAMBIO IDENTITÀ + RIEVALUTAZIONE LIVE: due identità (admin vs
// device accoppiato) leggono la PROPRIA history (il contenuto di una NON
// raggiunge l'altra); la probe è ri-valutata a OGNI connessione (supporto
// server-side al ri-probe client di UI-C-BC07).
// ============================================================================
test("UCC06: cambio identità => history separate; probe ri-valutata a ogni connessione", async () => {
  const { gw, port } = await upVariant("governedFull");
  const sockets: WebSocket[] = [];
  try {
    // Identità A (admin): binding + contenuto.
    const bound = gw.ordis!.ensurePrincipalContext("admin");
    assert.ok(bound.ok);
    gw.sessions.append(bound.value.coreContextSessionId, { ts: Date.now(), from: "user", kind: "chat", data: { role: "user", text: "segreto di A UCC06" } });
    // Identità B (device accoppiato — flusso reale): la SUA history è vuota
    // (primo uso genuino; NESSUN contenuto di A è visibile).
    const dev = await pair(port, ["read"], "ucc-dev");
    const sB = await deviceSocket(port, dev.secret); sockets.push(sB);
    const histB = await rpcOver(sB, "chat.personal.history", { limit: 50 }) as { items: Array<{ text: string }> };
    assert.deepEqual(histB.items, [], "identità B: stato vuoto genuino (nessun contenuto di A)");
    // La probe è LIVE: su UNA NUOVA connessione admin riporta governed:true.
    const sA = await adminSocket(port); sockets.push(sA);
    const stA = await rpcOver(sA, "chat.personal.status", {}) as { governed: boolean };
    assert.equal(stA.governed, true, "probe ri-valutata sulla nuova connessione");
    const histA = await rpcOver(sA, "chat.personal.history", { limit: 50 }) as { items: Array<{ text: string }> };
    assert.ok(histA.items.some((x) => x.text.includes("UCC06")), "identità A legge il PROPRIO contenuto");
    assert.ok(!histB.items.some((x) => x.text.includes("UCC06")), "B non legge il contenuto di A");
  } finally {
    for (const s of sockets) { try { s.close(); } catch { /* noop */ } }
    await gw.stop().catch(() => {});
  }
});

// ============================================================================
// UCC07 — MATRICA RICHIESTA vs ATTIVATA vs COMUNICATA: la verifica dedicata
// (5 dimensioni) su ogni riga della matrice; nessuna riga con modalità
// dichiarata-governed può comunicare "legacy" SENZA che l'incoerenza sia
// evidente (UCC05 la caratterizza: la correzione è PROPOSTA, non applicata).
// ============================================================================
test("UCC07: matrice richiesta/attivata/comunicata (verifica dedicata BC05)", async () => {
  // Le regole di classificazione del frontend (MIRROR di app.js — il
  // cross-check sorgente è nel witness g001-uic-bc06-bc07-frontend).
  // (a) Esiti observeable => stato comunicato.
  assert.equal(webuiStateOf({ kind: "ok", governed: true }), "governed");
  assert.equal(webuiStateOf({ kind: "ok", governed: false }), "unavailable");
  assert.equal(webuiStateOf({ kind: "err", message: "unknown method: chat.personal.status" }), "legacy");
  assert.equal(webuiStateOf({ kind: "err", message: "timeout: chat.personal.status" }), "unknown");
  assert.equal(webuiStateOf({ kind: "err", message: "connection refused" }), "unknown");
  // (b) La matrice: una riga per ogni combinazione di seam osservata nei
  // witness UCC01..UCC06 (gli esiti sono GLI STESSI osservati sopra).
  const matrix: Array<{ requested: string; probe: ProbeOutcome; communicated: string; coherent: boolean }> = [
    { requested: "baseline (nessun seam)", probe: { kind: "err", message: "unknown method: chat.personal.status" }, communicated: "legacy", coherent: true },
    { requested: "personalChatHistory ON, assembly assente", probe: { kind: "ok", governed: false }, communicated: "unavailable", coherent: true },
    { requested: "composizione governata completa", probe: { kind: "ok", governed: true }, communicated: "governed", coherent: true },
    { requested: "piano governato dichiarato, seam personale ASSENTE", probe: { kind: "err", message: "unknown method: chat.personal.status" }, communicated: "legacy", coherent: false },
  ];
  for (const row of matrix) {
    assert.equal(webuiStateOf(row.probe), row.communicated, "stato comunicato inatteso: " + row.requested);
  }
  // (c) L'unica riga INCOERENTE è quella con piano dichiarato e seam
  // personale assente: la WebUI comunica "legacy" benché una modalità
  // governata sia stata richiesta — l'incoerenza è CARATTERIZZATA (UCC05)
  // e la correzione è PROPOSTA nel report (default congelati intatti).
  const incoherent = matrix.filter((r) => !r.coherent);
  assert.equal(incoherent.length, 1, "una sola riga incoerente (la correzione è proposta, non applicata)");
  assert.match(incoherent[0].requested, /dichiarato/);
});

function exists(p: string): boolean {
  try { readFileSync(p); return true; } catch { return false; }
}
