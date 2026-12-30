// UI-C-BC01-R1 + UI-C-BC03 — TESTIMONI della sessione personale governata:
// l'ingress WebUI invia governed:true (sessione RISOLTA DAL RUNTIME; il
// frontend NON seleziona Mai "main"/prima sessione core/identità dal nome
// sessione) + la superficie READ-ONLY di history personale autorizzata
// (chat.personal.history: risoluzione READ-ONLY — nessuna creazione di
// binding/sessione; autorità ri-valutata a OGNI lettura; cursori legati al
// contesto; forma pubblica con allow-list esplicita).
//
// WITNESSES UCG01..UCG18 (ogni verifica negativa ha un controllo positivo
// non vacuo). Disciplina anti-vacuità + disclosure dei doppi: il SOLO
// doppio è il transport HTTP del provider modello (la STESSA controlled
// transport dei witness Tranche D/E/F) + l'accounting adapter
// deterministico (inieziona designed). Real primitives ONLY: REAL Gateway,
// REAL OrdisIntegration, REAL PrincipalContextBindingStore, REAL
// SessionsStore, REAL PairingStore, REAL WebSockets (/api + /pair), REAL
// HTTP RPC. Development-phase witness (real_platform_validation:
// NOT_PERFORMED).
//
// Esecuzione single-suite dal repo root:
//   node --experimental-strip-types --no-warnings --test --test-force-exit --test-reporter=tap packages/gateway/test/g001-uic-bc03-personal-session.test.ts
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { WebSocket } from "ws";
import { Gateway } from "../src/gateway.ts";
import { createDeterministicAccountingAdapter } from "../src/core/token-accounting.ts";

const tmps: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "oh-ucg-")); tmps.push(d); return d; };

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

let portSeq = 19830;

// ============================================================================
// Il transport provider HTTP CONTROLLATO (l'UNICO doppio modello; la STESSA
// controlled transport dei witness Tranche D/E/F). `hold` GATES le risposte:
// una richiesta held è servita SOLO su release() — la finestra di
// generazione per il witness "revoca DURANTE la generazione" (UCG15).
// ============================================================================
function providerHttp(opts: { content?: string } = {}) {
  const content = opts.content ?? "controlled-answer";
  let hold = false;
  const held: Array<() => void> = [];
  const srv = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const urlPath = req.url ?? "";
      if (/\/v1\/models\/?$/.test(urlPath)) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "ucgmodel", max_model_len: 32768 }] }));
        return;
      }
      if (/\/tokenize\/?$/.test(urlPath)) {
        const count = Math.max(1, Math.ceil(body.length / 4));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ count }));
        return;
      }
      const stream = /"stream"\s*:\s*true/.test(body);
      const respond = () => {
        try {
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
        } catch { /* il client può essere andato -- mai throw nel responder */ }
      };
      if (hold) held.push(respond);
      else respond();
    });
  });
  return new Promise<{ url: string; close: () => void; setHold: (v: boolean) => void; release: () => void }>((resolvePromise) => {
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const url = "http://127.0.0.1:" + (typeof addr === "object" && addr ? addr.port : 0) + "/v1";
      resolvePromise({
        url,
        close: () => { try { srv.close(); } catch { /* noop */ } },
        setHold: (v) => { hold = v; },
        release: () => { hold = false; const list = held.splice(0); for (const fn of list) fn(); },
      });
    });
  });
}

/** Seed dei file persistiti del gateway (il pattern dei witness esistenti). */
function seedGatewayFiles(dir: string, providerUrl: string) {
  const settings = {
    providers: [{
      id: "ucgprov",
      name: "ucgprov",
      baseUrl: providerUrl,
      models: [{ id: "ucgmodel", reasoningEfforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] }],
      extra: { configuredContextWindow: 32768 },
    }],
    default: { providerId: "ucgprov", modelId: "ucgmodel", effort: "none" },
  };
  writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
  writeFileSync(join(dir, "pairing.json"), JSON.stringify({ devices: [] }));
}

/** Il rig governed REALE: presenceGoverned + ordisGoverned + deviceGoverned
 *  + il seam personalChatHistory ON (la composizione di produzione). Bootstrap
 *  + riavvio (la procedura documentata F-1). Ritorna anche config + restart
 *  per il witness "riavvio gateway" (UCG06). */
async function upGoverned(opts: { content?: string } = {}) {
  const dir = tmp();
  const fake = await providerHttp(opts);
  const port = ++portSeq;
  seedGatewayFiles(dir, fake.url);
  const config = {
    port,
    host: "127.0.0.1",
    plugins: [],
    tls: "off",
    overlay: "off",
    token: "ucg-token",
    presenceGoverned: true,
    presenceOwnerPrincipalId: "admin",
    presenceOwnerAuthorizations: ["fs.read", "fs.write"],
    presencePrincipalPolicy: ["fs.read", "fs.write"],
    presenceMissionEnvelope: { inferences: 8 },
    // DISCLOSED transport-level double (l'inieziona deterministic
    // accounting DESIGNED; le unità sotto test NON sono mockate):
    accountingAdapter: createDeterministicAccountingAdapter("exact", "ucg-deterministic-accounting"),
    ordisGoverned: true,
    ordisDelegationRemit: ["fs.read", "fs.write"],
    deviceGoverned: true,
    personalChatHistory: true,
  };
  const mk = () => new Gateway(config, dir);
  let gw = mk();
  await gw.start();
  await rpc(port, "ordis.bootstrap", {}, "ucg-token");
  await gw.stop();
  gw = mk();
  await gw.start();
  active.push({ gw, fake, sockets: [] });
  return { gw, fake, port, dir, config, mk, restart: async () => { await gw.stop(); gw = mk(); await gw.start(); return gw; } };
}

/** RPC come admin (superficie HTTP token — la superficie autenticata REALE). */
async function rpc(port: number, method: string, params: Record<string, unknown> = {}, token = "ucg-token") {
  const headers: Record<string, string> = { "content-type": "application/json", connection: "close" };
  if (token) headers.authorization = "Bearer " + token;
  const res = await fetch("http://127.0.0.1:" + port + "/rpc", { method: "POST", headers, body: JSON.stringify({ method, params }) });
  const body = await res.json().catch(() => ({})) as { ok?: boolean; result?: unknown; error?: unknown };
  return { status: res.status, httpOk: Boolean(body && body.ok), result: body?.result, error: body?.error };
}

/** Apri un WebSocket /api autenticato con un token admin. */
function adminSocket(port: number, token = "ucg-token"): Promise<WebSocket> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?token=" + encodeURIComponent(token));
    const timer = setTimeout(() => { try { s.close(); } catch { /* noop */ } rejectPromise(new Error("admin socket open timeout")); }, 8000);
    s.on("open", () => { clearTimeout(timer); resolvePromise(s); });
    s.on("error", (e: Error) => { clearTimeout(timer); rejectPromise(e); });
  });
}

/** Apri un /api WebSocket autenticato con un device secret. */
function deviceSocket(port: number, secret: string): Promise<WebSocket> {
  return new Promise((resolvePromise, rejectPromise) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/api?secret=" + encodeURIComponent(secret));
    const timer = setTimeout(() => { try { s.close(); } catch { /* noop */ } rejectPromise(new Error("device socket open timeout")); }, 8000);
    s.on("open", () => { clearTimeout(timer); resolvePromise(s); });
    s.on("error", (e: Error) => { clearTimeout(timer); rejectPromise(e); });
  });
}

/** RPC su un socket aperto (il transport RPC /api REALE). */
function rpcOver(ws: WebSocket, method: string, params: unknown, timeoutMs = 30_000): Promise<unknown> {
  return new Promise((resolvePromise, rejectPromise) => {
    const id = "ucg-" + Math.random().toString(36).slice(2);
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

/** Hash ricorsivo deterministico della dataDir (il witness "zero mutazioni"). */
function hashDir(dir: string): string {
  const h = createHash("sha256");
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const st = statSync(p);
      if (st.isDirectory()) { h.update("D:" + name + "\n"); walk(p); }
      else { h.update("F:" + name + ":" + st.size + ":" + readFileSync(p)); }
    }
  };
  if (existsSync(dir)) walk(dir);
  return h.digest("hex");
}

/** Il path del binding store persistito (la STESSA superficie dei record). */
const bindingFile = (dir: string) => join(dir, "ordis", "ordis", "principal-context-bindings.json");

// ============================================================================
// UCG01 — PRIMO ACCESSO SENZA BINDING: lo stato VUOTO genuino (nessuna
// creazione di binding/sessione; la lettura NON muta). Controllo positivo
// non vacuo: dopo la creazione del binding (host-wired) la STESSA query
// legge il contenuto.
// ============================================================================
test("UCG01: primo accesso senza binding => stato vuoto (zero mutazioni; nessuna creazione implicita)", async () => {
  const { gw, dir } = await upGoverned();
  try {
    assert.equal(gw.ordis!.principalBindings.getBinding("admin"), null, "precondizione: nessun binding per admin");
    const sessionsBefore = gw.sessions.list({ includeArchived: true }).length;
    const bindingBefore = existsSync(bindingFile(dir)) ? readFileSync(bindingFile(dir)) : null;
    const res = await gw.rpc.call("chat.personal.history", { limit: 50 }, { admin: true });
    const page = res as { items: unknown[]; hasMore: boolean; nextCursor?: unknown };
    assert.deepEqual(page.items, [], "primo accesso => pagina vuota");
    assert.equal(page.hasMore, false, "primo accesso => hasMore false");
    assert.equal(page.nextCursor, undefined, "primo accesso => nessun cursore");
    // ZERO mutazioni: nessun binding creato, nessuna sessione creata, file
    // del binding store invariato/assente come prima.
    assert.equal(gw.ordis!.principalBindings.getBinding("admin"), null, "la lettura NON crea un binding");
    assert.equal(gw.sessions.list({ includeArchived: true }).length, sessionsBefore, "la lettura NON crea sessioni");
    const bindingAfter = existsSync(bindingFile(dir)) ? readFileSync(bindingFile(dir)) : null;
    assert.deepEqual(bindingAfter, bindingBefore, "il binding store resta invariato");
    // Controllo positivo non vacuo: dopo la creazione del binding (host-wired
    // — la STESSA API che il percorso governato usa) la query legge il
    // contenuto (lo stato vuoto era genuino, non un refuso mascherato).
    const bound = gw.ordis!.ensurePrincipalContext("admin");
    assert.ok(bound.ok, "host-wired binding: " + (bound.ok ? "" : String(bound.reason)));
    gw.sessions.append(bound.value.coreContextSessionId, { ts: Date.now(), from: "user", kind: "chat", data: { role: "user", text: "primo messaggio personale" } });
    const res2 = await gw.rpc.call("chat.personal.history", { limit: 50 }, { admin: true });
    const page2 = res2 as { items: Array<{ role: string; text: string }> };
    assert.equal(page2.items.length, 1, "dopo il binding la query legge il contenuto");
    assert.equal(page2.items[0].text, "primo messaggio personale");
  } finally {
    await gw.stop().catch(() => {});
  }
});

// ============================================================================
// UCG02 — INVIO GOVERNATO + CREAZIONE DEL BINDING: chat.send governed:true
// (payload WebUI — NESSUN sessionId) traversa il percorso governato: il
// binding viene creato dal RUNTIME e la history personale legge il turno.
// ============================================================================
test("UCG02: chat.send governed:true => binding creato dal runtime; history personale leggibile", async () => {
  const { gw } = await upGoverned();
  try {
    // La query PRIMA del turno: stato vuoto (controllo positivo del prima/dopo).
    const before = await gw.rpc.call("chat.personal.history", { limit: 50 }, { admin: true }) as { items: unknown[] };
    assert.deepEqual(before.items, [], "prima del turno: pagina vuota");
    // Il payload WebUI governed (UI-C-BC01-R1): NESSUN sessionId — il
    // RUNTIME risolve la sessione personale dal contesto autenticato.
    const res = await gw.rpc.call("chat.send", { governed: true, message: "messaggio personale UCG02", effort: "none" }, { admin: true });
    const turn = res as { text: string };
    assert.equal(turn.text, "controlled-answer", "il turno governato risponde");
    // Il binding esiste ORA (creato dal runtime, non dal frontend) e porta
    // la sessione risolta — DIVERSA da "main" (il frontend NON la sceglie).
    const binding = gw.ordis!.principalBindings.getBinding("admin");
    assert.ok(binding, "il binding è stato creato dal runtime");
    assert.notEqual(binding!.coreContextSessionId, "main", "la sessione risolta NON è 'main'");
    // La history personale legge il turno (controllo positivo non vacuo).
    const hist = await gw.rpc.call("chat.personal.history", { limit: 50 }, { admin: true }) as { items: Array<{ role: string; text: string }> };
    assert.ok(hist.items.some((it) => it.role === "user" && it.text === "messaggio personale UCG02"), "il messaggio utente è leggibile");
    assert.ok(hist.items.some((it) => it.role === "assistant" && it.text === "controlled-answer"), "la risposta dell'assistente è leggibile");
  } finally {
    await gw.stop().catch(() => {});
  }
});

// ============================================================================
// UCG03 — LA SESSIONE RISOLTA DIFFERISCE DA "main": il sessionId del
// chiamante NON autorizza nulla (un sessionId "main"-supplied è IGNORATO —
// il turno atterra nella sessione core personale, "main" resta intatto).
// ============================================================================
test("UCG03: sessionId del chiamante non autorizza nulla — la sessione è risolta dal runtime", async () => {
  const { gw } = await upGoverned();
  try {
    // "main" esiste già (il costruttore lo crea — kind core, titolo "Ordis"):
    // snapshot del numero di entry prima del turno.
    const mainBefore = gw.sessions.get("main")!.entries.length;
    // Il chiamante SUPPLY "main" — il percorso governato lo IGNORA (D-FCL-02:
    // il sessionId caller-supplied autorizza NULLA).
    await gw.rpc.call("chat.send", { governed: true, sessionId: "main", message: "messaggio UCG03", effort: "none" }, { admin: true });
    const resolved = gw.ordis!.principalBindings.getBinding("admin")!.coreContextSessionId;
    assert.notEqual(resolved, "main", "la sessione risolta NON è quella supplyata");
    assert.equal(gw.sessions.get("main")!.entries.length, mainBefore, "'main' resta INTATTO");
    const core = gw.sessions.get(resolved);
    assert.ok(core, "la sessione core esiste");
    assert.equal(core!.kind, "core", "la sessione risolta è una sessione core");
    assert.ok(core!.entries.some((e) => e.kind === "chat" && (e.data as { text?: string }).text === "messaggio UCG03"), "il turno atterra nella sessione core personale");
  } finally {
    await gw.stop().catch(() => {});
  }
});

// ============================================================================
// UCG04 — HISTORY PERSONALE LETTA: la forma pubblica è la ALLOW-LIST
// esplicita (id/seq/ts/role/text — NESSUN campo interno).
// ============================================================================
test("UCG04: chat.personal.history => forma pubblica con allow-list esplicita", async () => {
  const { gw } = await upGoverned();
  try {
    await gw.rpc.call("chat.send", { governed: true, message: "messaggio UCG04", effort: "none" }, { admin: true });
    const page = await gw.rpc.call("chat.personal.history", { limit: 50 }, { admin: true }) as { items: Array<Record<string, unknown>>; hasMore: boolean };
    assert.ok(page.items.length >= 2, "almeno il messaggio utente + la risposta");
    const roles = page.items.map((it) => it.role);
    assert.ok(roles.includes("user"), "il messaggio utente è presente");
    assert.ok(roles.includes("assistant"), "la risposta dell'assistente è presente");
    // La allow-list ESPILICITA: ogni item porta ESATTAMENTE i campi
    // consentiti (nessun campo interno: reasoning/steps/tools/system).
    for (const it of page.items) {
      assert.deepEqual(Object.keys(it).sort(), ["id", "role", "seq", "text", "ts"], "allow-list esplicita: soli campi consentiti");
      assert.ok(it.role === "user" || it.role === "assistant", "ruoli solo user/assistant");
      assert.equal(typeof it.text, "string");
      assert.equal(typeof it.seq, "number");
      assert.equal(typeof it.ts, "number");
      assert.equal(typeof it.id, "string");
    }
  } finally {
    await gw.stop().catch(() => {});
  }
});

// ============================================================================
// UCG05 — RELOAD WebUI: due connessioni REALI (WS) — probe + history
// identici dopo la riconessione (determinismo del reload).
// ============================================================================
test("UCG05: reload WebUI => probe + history deterministici su connessioni reali", async () => {
  const { gw, port } = await upGoverned();
  const sockets: WebSocket[] = [];
  try {
    await gw.rpc.call("chat.send", { governed: true, message: "messaggio UCG05", effort: "none" }, { admin: true });
    // PRIMA connessione (il "reload" iniziale).
    const s1 = await adminSocket(port); sockets.push(s1);
    const st1 = await rpcOver(s1, "chat.personal.status", {}) as { governed: boolean };
    assert.equal(st1.governed, true, "probe: governed LIVE true");
    const h1 = await rpcOver(s1, "chat.personal.history", { limit: 50 });
    s1.close();
    // SECONDA connessione (il reload della WebUI).
    const s2 = await adminSocket(port); sockets.push(s2);
    const st2 = await rpcOver(s2, "chat.personal.status", {}) as { governed: boolean };
    assert.equal(st2.governed, true, "probe dopo reload: governed LIVE true");
    const h2 = await rpcOver(s2, "chat.personal.history", { limit: 50 });
    s2.close();
    assert.deepEqual(h2, h1, "history identica dopo il reload (determinismo)");
    const items = (h1 as { items: Array<{ text: string }> }).items;
    assert.ok(items.some((it) => it.text === "messaggio UCG05"), "il contenuto è leggibile dopo il reload");
  } finally {
    for (const s of sockets) { try { s.close(); } catch { /* noop */ } }
    await gw.stop().catch(() => {});
  }
});

// ============================================================================
// UCG06 — RI AVVIO GATEWAY + history: la history personale è DURATURA
// (stessi items dopo il riavvio sulla STESSA dataDir).
// ============================================================================
test("UCG06: riavvio gateway => history personale duratura e identica", async () => {
  const rig = await upGoverned();
  const { gw, dir } = rig;
  try {
    await gw.rpc.call("chat.send", { governed: true, message: "messaggio UCG06", effort: "none" }, { admin: true });
    const before = await gw.rpc.call("chat.personal.history", { limit: 50 }, { admin: true });
    // Riavvio sulla STESSA dataDir (il binding store persistito è rlettto).
    const gw2 = await rig.restart();
    const after = await gw2.rpc.call("chat.personal.history", { limit: 50 }, { admin: true }) as { items: unknown[] };
    assert.deepEqual(after, before, "history identica dopo il riavvio");
    assert.ok((after.items as unknown[]).length >= 2, "il contenuto è duraturo");
    assert.ok(existsSync(bindingFile(dir)), "il binding store persistito esiste");
  } finally {
    await gw.stop().catch(() => {});
  }
});

// ============================================================================
// UCG07 — IL PRINCIPALE B NON LEGGE I DATI DEL PRINCIPALE A: due principal
// distinti (admin + device reale) — ognuno legge la PROPRIA history.
// ============================================================================
test("UCG07: principal B non legge i dati del principal A (ispezione per principal)", async () => {
  const { gw, port } = await upGoverned();
  const sockets: WebSocket[] = [];
  try {
    // Principal A: il turno governato admin.
    await gw.rpc.call("chat.send", { governed: true, message: "messaggio privato A", effort: "none" }, { admin: true });
    // Principal B: device reale — pairing + turno governato sul socket del
    // device (deviceGoverned: l'ingress governato è OBBLIGATORIO per il
    // device — il binding B è creato dal runtime).
    const dev = await pair(port, ["read", "write"], "ucg-dev-b");
    const sB = await deviceSocket(port, dev.secret); sockets.push(sB);
    await rpcOver(sB, "chat.send", { message: "messaggio privato B" });
    // B legge la PROPRIA history: contiene B, NON contiene A.
    const histB = await rpcOver(sB, "chat.personal.history", { limit: 50 }) as { items: Array<{ text: string }> };
    assert.ok(histB.items.some((it) => it.text === "messaggio privato B"), "B legge il PROPRIO messaggio");
    assert.ok(!histB.items.some((it) => it.text === "messaggio privato A"), "B NON legge il messaggio di A");
    // A legge la PROPRIA history: contiene A, NON contiene B.
    const histA = await gw.rpc.call("chat.personal.history", { limit: 50 }, { admin: true }) as { items: Array<{ text: string }> };
    assert.ok(histA.items.some((it) => it.text === "messaggio privato A"), "A legge il PROPRIO messaggio");
    assert.ok(!histA.items.some((it) => it.text === "messaggio privato B"), "A NON legge il messaggio di B");
  } finally {
    for (const s of sockets) { try { s.close(); } catch { /* noop */ } }
    await gw.stop().catch(() => {});
  }
});

// ============================================================================
// UCG08 — SESSIONE ESTERNA: il sessionId come parametro è INEFFICACE
// (nessun selettore arbitrario) + D-W04-R INTATTO (chat.history legacy
// continua a RIFIUTARE gli id di sessione governati).
// ============================================================================
test("UCG08: sessionId parametro inefficace + D-W04-R preservato su chat.history", async () => {
  const { gw } = await upGoverned();
  try {
    await gw.rpc.call("chat.send", { governed: true, message: "messaggio UCG08", effort: "none" }, { admin: true });
    const binding = gw.ordis!.principalBindings.getBinding("admin")!;
    const coreId = binding.coreContextSessionId;
    // Il parametro sessionId è IGNORATO: stesso risultato con e senza.
    const plain = await gw.rpc.call("chat.personal.history", { limit: 50 }, { admin: true });
    const withForeign = await gw.rpc.call("chat.personal.history", { limit: 50, sessionId: "main" }, { admin: true });
    assert.deepEqual(withForeign, plain, "sessionId parametro inefficace (nessun selettore arbitrario)");
    // Un principalId caller-supplied è IGNORATO (la principale viene dal
    // contesto autenticato REALE — mai da un parametro client).
    const withPrincipalParam = await gw.rpc.call("chat.personal.history", { limit: 50, principalId: "admin", sessionId: coreId }, { admin: true });
    assert.deepEqual(withPrincipalParam, plain, "principalId/sessionId caller-supplied inefficaci");
    // D-W04-R INTATTO: la superficie legacy chat.history RIFIUTA gli id di
    // sessione governati (la disciplina esistente non cambia).
    await assert.rejects(
      gw.rpc.call("chat.history", { sessionId: coreId, limit: 50 }, { admin: true }),
      (e: Error) => /governed/i.test(e.message),
      "D-W04-R: chat.history legacy rifiuta la sessione governata",
    );
  } finally {
    await gw.stop().catch(() => {});
  }
});

// ============================================================================
// UCG09 — REVOCA SU CONNESSIONE APERTA: la revoca del binding è EFFICACE
// alla PROSSIMA lettura sulla STESSA connessione WS aperta (il socket non
// "scade" l'autorità; l'autorità è ri-valutata a OGNI lettura).
// ============================================================================
test("UCG09: revoca efficace sulla connessione aperta (autorchità ri-valutata a ogni lettura)", async () => {
  const { gw, port } = await upGoverned();
  const sockets: WebSocket[] = [];
  try {
    const dev = await pair(port, ["read", "write"], "ucg-dev-revoke");
    const s = await deviceSocket(port, dev.secret); sockets.push(s);
    await rpcOver(s, "chat.send", { message: "messaggio pre-revoca" });
    // Controllo positivo non vacuo: PRIMA della revoca la lettura funziona.
    const before = await rpcOver(s, "chat.personal.history", { limit: 50 }) as { items: Array<{ text: string }> };
    assert.ok(before.items.some((it) => it.text === "messaggio pre-revoca"), "pre-revoca: la lettura funziona");
    // Revoca del binding (TERMINALE) — il socket resta APERTO.
    const rev = gw.ordis!.principalBindings.revoke(dev.deviceId, { revokedBy: "admin" });
    assert.ok(rev.ok, "revoca eseguita: " + (rev.ok ? "" : String(rev.reason)));
    // STESSA connessione aperta: la lettura ORA è RIFIUTATA (fail closed).
    await assert.rejects(
      rpcOver(s, "chat.personal.history", { limit: 50 }),
      (e: Error) => /REFUSED|revoked/i.test(e.message),
      "post-revoca sulla STESSA connessione: rifiuto esplicito",
    );
  } finally {
    for (const s of sockets) { try { s.close(); } catch { /* noop */ } }
    await gw.stop().catch(() => {});
  }
});

// ============================================================================
// UCG10 — BINDING NON VERIFICABILE: binding ATTIVO ma la sessione bound è
// MANCANTE => rifiuto PRUDENTE esplicito (mai una lista vuota ambigua).
// Controllo positivo: un principal con binding completo legge.
// ============================================================================
test("UCG10: binding attivo con sessione mancante => rifiuto prudente", async () => {
  const { gw, port } = await upGoverned();
  const sockets: WebSocket[] = [];
  try {
    // Principal con binding COMPLETO (controllo positivo non vacuo).
    const bound = gw.ordis!.ensurePrincipalContext("admin");
    assert.ok(bound.ok, "host-wired binding: " + (bound.ok ? "" : String(bound.reason)));
    gw.sessions.append(bound.value.coreContextSessionId, { ts: Date.now(), from: "user", kind: "chat", data: { role: "user", text: "leggibile" } });
    const okPage = await gw.rpc.call("chat.personal.history", { limit: 50 }, { admin: true }) as { items: unknown[] };
    assert.equal(okPage.items.length, 1, "controllo positivo: il binding completo legge");
    // Principal B con binding ATTIVO ma sessione bound MANCANTE: binding
    // reale (host-wired) + la sessione bound RIMOSSA dallo store (stato
    // inconsistente => rifiuto prudente).
    const dev = await pair(port, ["read"], "ucg-dev-orphan");
    const s = await deviceSocket(port, dev.secret); sockets.push(s);
    const boundB = gw.ordis!.ensurePrincipalContext(dev.deviceId);
    assert.ok(boundB.ok, "host-wired binding B: " + (boundB.ok ? "" : String(boundB.reason)));
    const removed = gw.sessions.remove(boundB.value.coreContextSessionId);
    assert.ok(removed, "la sessione bound è rimossa dallo store");
    await assert.rejects(
      rpcOver(s, "chat.personal.history", { limit: 50 }),
      (e: Error) => /MISSING|prudent refusal|REFUSED/i.test(e.message),
      "binding con sessione mancante => rifiuto prudente esplicito",
    );
  } finally {
    for (const s of sockets) { try { s.close(); } catch { /* noop */ } }
    await gw.stop().catch(() => {});
  }
});

// ============================================================================
// UCG11 — RICONOSCIMENTO GOVERNATO CORROTTO: la superficie FALLA CLOSED con
// rifiuto esplicito (mai una lista vuota ambigua). Controllo positivo: la
// STESSA query funziona con il recognition integro.
// ============================================================================
test("UCG11: recognition corrotta => rifiuto esplicito (fail closed)", async () => {
  const { gw, dir } = await upGoverned();
  const sockets: WebSocket[] = [];
  try {
    const bound = gw.ordis!.ensurePrincipalContext("admin");
    assert.ok(bound.ok);
    gw.sessions.append(bound.value.coreContextSessionId, { ts: Date.now(), from: "user", kind: "chat", data: { role: "user", text: "contenuto integro" } });
    // Controllo positivo: recognition integro => la lettura funziona.
    const before = await gw.rpc.call("chat.personal.history", { limit: 50 }, { admin: true }) as { items: unknown[] };
    assert.equal(before.items.length, 1, "recognition integro => lettura funziona");
    // Corrompi il file del recognition (lunghezza DIVERSA => il memo stat
    // rileva la modifica e rilette il file corrotto).
    writeFileSync(bindingFile(dir), "{ this is not valid json — UCG11 corrupt recognition", { mode: 0o600 });
    await assert.rejects(
      gw.rpc.call("chat.personal.history", { limit: 50 }, { admin: true }),
      (e: Error) => /CORRUPT|FAILS CLOSED|corrupt/i.test(e.message),
      "recognition corrotta => rifiuto esplicito (fail closed)",
    );
  } finally {
    for (const s of sockets) { try { s.close(); } catch { /* noop */ } }
    await gw.stop().catch(() => {});
  }
});

// ============================================================================
// UCG12 — ZERO MUTAZIONI DURANTE LA LETTURA: le letture (stato vuoto +
// stato pieno) NON mutano gli store (binding store, sessioni, file ordis).
// ============================================================================
test("UCG12: zero mutazioni degli store durante la lettura", async () => {
  const { gw, dir } = await upGoverned();
  try {
    // Snapshot degli invarianti: bytes del binding store + lista sessioni
    // (id + numero entry) + lista file della dir ordis.
    const snapshot = () => ({
      bindingBytes: existsSync(bindingFile(dir)) ? readFileSync(bindingFile(dir)) : null,
      sessions: gw.sessions.list({ includeArchived: true }).map((s) => ({ id: s.id, entries: gw.sessions.get(s.id)?.entries.length ?? 0 })).sort((a, b) => a.id.localeCompare(b.id)),
      ordisFiles: existsSync(join(dir, "ordis")) ? readdirSync(join(dir, "ordis"), { recursive: true }).sort().map(String) : [],
    });
    const before = snapshot();
    // (1) stato vuoto (primo accesso — nessuna creazione implicita).
    const empty = await gw.rpc.call("chat.personal.history", { limit: 50 }, { admin: true }) as { items: unknown[] };
    assert.deepEqual(empty.items, [], "stato vuoto");
    // Lo stato vuoto NON ha creato nulla (binding store + sessioni invariati).
    const snapEmpty = snapshot();
    assert.deepEqual(snapEmpty.bindingBytes, before.bindingBytes, "stato vuoto: nessuna creazione di binding");
    assert.deepEqual(snapEmpty.sessions, before.sessions, "stato vuoto: nessuna creazione di sessione");
    // (2) stato pieno (letture ripetute).
    const bound = gw.ordis!.ensurePrincipalContext("admin");
    assert.ok(bound.ok);
    gw.sessions.append(bound.value.coreContextSessionId, { ts: Date.now(), from: "user", kind: "chat", data: { role: "user", text: "mutazione zero" } });
    const fullBefore = snapshot();
    for (let i = 0; i < 3; i++) {
      const page = await gw.rpc.call("chat.personal.history", { limit: 50 }, { admin: true }) as { items: unknown[] };
      assert.equal(page.items.length, 1, "lettura ripetuta #" + (i + 1));
    }
    const fullAfter = snapshot();
    assert.deepEqual(fullAfter.bindingBytes, fullBefore.bindingBytes, "binding store invariato");
    assert.deepEqual(fullAfter.sessions, fullBefore.sessions, "sessioni invariate");
    assert.deepEqual(fullAfter.ordisFiles, fullBefore.ordisFiles, "file ordis invariati");
  } finally {
    await gw.stop().catch(() => {});
  }
});

// ============================================================================
// UCG13 — CURSORE DI UN PRINCIPALE PRESENTATO SOTTO UN'ALTRO CONTESTO =>
// rifiuto esplicito (il cursore è legato al contesto — mai rinterpretato).
// Controllo positivo: il cursore DELLO STESSO principal pagina.
// ============================================================================
test("UCG13: cursore di un principal sotto altro contesto => rifiuto; cursore propio => pagina", async () => {
  const { gw, port } = await upGoverned();
  const sockets: WebSocket[] = [];
  try {
    // Principal A (admin): binding + 3 entry => paginazione con cursore.
    const boundA = gw.ordis!.ensurePrincipalContext("admin");
    assert.ok(boundA.ok);
    for (let i = 0; i < 3; i++) {
      gw.sessions.append(boundA.value.coreContextSessionId, { ts: 1_700_000_000_000 + i, from: "user", kind: "chat", data: { role: "user", text: "entry A" + i } });
    }
    const p1 = await gw.rpc.call("chat.personal.history", { limit: 1 }, { admin: true }) as { items: Array<{ text: string }>; nextCursor?: unknown; hasMore: boolean };
    assert.equal(p1.items.length, 1, "pagina 1: un item");
    assert.equal(p1.hasMore, true, "pagina 1: hasMore true");
    assert.ok(p1.nextCursor, "pagina 1: cursore presente");
    // Controllo positivo: il cursore DELLO STESSO principal pagina.
    const p2 = await gw.rpc.call("chat.personal.history", { limit: 1, cursor: p1.nextCursor }, { admin: true }) as { items: Array<{ text: string }> };
    assert.equal(p2.items.length, 1, "pagina 2 con cursore propio: un item");
    assert.notEqual(p2.items[0].text, p1.items[0].text, "pagina 2 distinta (boundary strettamente esclusivo)");
    // Principal B (device): binding propio; il cursore di A sotto il
    // contesto di B => rifiuto esplicito.
    const dev = await pair(port, ["read"], "ucg-dev-cursor");
    const s = await deviceSocket(port, dev.secret); sockets.push(s);
    const boundB = gw.ordis!.ensurePrincipalContext(dev.deviceId);
    assert.ok(boundB.ok);
    gw.sessions.append(boundB.value.coreContextSessionId, { ts: 1_700_000_000_000, from: "user", kind: "chat", data: { role: "user", text: "entry B" } });
    // Controllo positivo: B legge la PROPRIA history (senza cursore).
    const histB = await rpcOver(s, "chat.personal.history", { limit: 50 }) as { items: Array<{ text: string }> };
    assert.equal(histB.items.length, 1, "B legge la propria history");
    // Il cursore di A presentato sotto il contesto di B => rifiuto.
    await assert.rejects(
      rpcOver(s, "chat.personal.history", { limit: 1, cursor: p1.nextCursor }),
      (e: Error) => /DIFFERENT context|cursor/i.test(e.message),
      "cursore di A sotto contesto B => rifiuto esplicito",
    );
  } finally {
    for (const s of sockets) { try { s.close(); } catch { /* noop */ } }
    await gw.stop().catch(() => {});
  }
});

// ============================================================================
// UCG14 — ISOLAMENTO TRA DUE CONNESSIONI CONCORRENTI: due device con
// turni governati Distinti; le letture concorrenti su due socket aperti
// restano ISOLATE (nessuna contaminazione incrociata).
// ============================================================================
test("UCG14: isolamento tra due connessioni concorrenti (nessuna contaminazione)", async () => {
  const { gw, port } = await upGoverned();
  const sockets: WebSocket[] = [];
  try {
    const devA = await pair(port, ["read", "write"], "ucg-dev-iso-a");
    const devB = await pair(port, ["read", "write"], "ucg-dev-iso-b");
    const sA = await deviceSocket(port, devA.secret); sockets.push(sA);
    const sB = await deviceSocket(port, devB.secret); sockets.push(sB);
    // Turni governati Distinti su due connessioni Distinte.
    await rpcOver(sA, "chat.send", { message: "segreto A" });
    await rpcOver(sB, "chat.send", { message: "segreto B" });
    // Letture CONCORRENTI su due socket aperti.
    const [rA, rB] = await Promise.all([
      rpcOver(sA, "chat.personal.history", { limit: 50 }),
      rpcOver(sB, "chat.personal.history", { limit: 50 }),
    ]) as [ { items: Array<{ text: string }> }, { items: Array<{ text: string }> } ];
    assert.ok(rA.items.some((it) => it.text === "segreto A"), "A legge il PROPRIO messaggio");
    assert.ok(!rA.items.some((it) => it.text === "segreto B"), "A NON legge il messaggio di B");
    assert.ok(rB.items.some((it) => it.text === "segreto B"), "B legge il PROPRIO messaggio");
    assert.ok(!rB.items.some((it) => it.text === "segreto A"), "B NON legge il messaggio di A");
  } finally {
    for (const s of sockets) { try { s.close(); } catch { /* noop */ } }
    await gw.stop().catch(() => {});
  }
});

// ============================================================================
// UCG15 — REVOCA DURANTE LA GENERAZIONE: la revoca eseguita mentre un turno
// governato è in generazione è EFFICACE alla lettura successiva (l'autorità
// è ri-valutata a OGNI lettura — mai uno stato stantio).
// ============================================================================
test("UCG15: revoca durante la generazione => lettura successiva rifiutata", async () => {
  const { gw, fake } = await upGoverned();
  try {
    // Controllo positivo: pre-generazione la lettura funziona (stato vuoto).
    const before = await gw.rpc.call("chat.personal.history", { limit: 50 }, { admin: true }) as { items: unknown[] };
    assert.deepEqual(before.items, [], "pre-generazione: stato vuoto");
    // Generazione in corso (provider held): il turno è in generazione.
    fake.setHold(true);
    const turnPromise = gw.rpc.call("chat.send", { governed: true, message: "messaggio UCG15", effort: "none" }, { admin: true });
    await new Promise((r) => setTimeout(r, 300)); // il turno è held in generazione
    // Revoca DURANTE la generazione (TERMINALE).
    const rev = gw.ordis!.principalBindings.revoke("admin", { revokedBy: "admin" });
    assert.ok(rev.ok, "revoca durante la generazione: " + (rev.ok ? "" : String(rev.reason)));
    fake.release();
    const turn = await turnPromise as { text: string };
    assert.equal(turn.text, "controlled-answer", "il turno in generazione completa (la revoca non interrompe il turno già autorizzato)");
    // La lettura successiva (post-revoca) è RIFIUTATA — fail closed.
    await assert.rejects(
      gw.rpc.call("chat.personal.history", { limit: 50 }, { admin: true }),
      (e: Error) => /REFUSED|revoked/i.test(e.message),
      "post-revoca: lettura rifiutata (autorità ri-valutata a ogni lettura)",
    );
  } finally {
    fake.setHold(false);
    await gw.stop().catch(() => {});
  }
});

// ============================================================================
// UCG16 — NESSUN CONTENUTO INTERNO nella risposta pubblica: reasoning,
// steps, tools, system prompt, entry non-chat sono ESCLUSI (allow-list
// esplicita — l'oggetto interno NON è esposto intero).
// ============================================================================
test("UCG16: nessun contenuto interno nella risposta pubblica (allow-list esplicita)", async () => {
  const { gw } = await upGoverned();
  try {
    const bound = gw.ordis!.ensurePrincipalContext("admin");
    assert.ok(bound.ok);
    const sid = bound.value.coreContextSessionId;
    // Entry con contenuti interni (canary): reasoning/steps/tools/files +
    // ruolo system + entry non-chat.
    gw.sessions.append(sid, { ts: 1_700_000_000_000, from: "assistant", kind: "chat", data: { role: "assistant", text: "risposta pulita", reasoning: "REASONING-CANARY", steps: [{ tool: "SECRET-TOOL-CANARY" }], tools: ["SECRET-TOOL-CANARY"], files: ["SECRET-FILE-CANARY"] } });
    gw.sessions.append(sid, { ts: 1_700_000_000_001, from: "system", kind: "chat", data: { role: "system", text: "SYSTEM-PROMPT-CANARY" } });
    gw.sessions.append(sid, { ts: 1_700_000_000_002, from: "user", kind: "note", data: { text: "NOTE-CANARY" } });
    const page = await gw.rpc.call("chat.personal.history", { limit: 50 }, { admin: true }) as { items: Array<{ text: string }> };
    // Solo la entry chat con ruolo assistant passa (system/note esclusi).
    assert.equal(page.items.length, 1, "solo la entry chat user/assistant è ammessa");
    assert.equal(page.items[0].text, "risposta pulita");
    // NESSUN canary interno da nessuna parte della risposta.
    const dumped = JSON.stringify(page);
    assert.ok(!dumped.includes("REASONING-CANARY"), "reasoning escluso");
    assert.ok(!dumped.includes("SECRET-TOOL-CANARY"), "steps/tools esclusi");
    assert.ok(!dumped.includes("SECRET-FILE-CANARY"), "files esclusi");
    assert.ok(!dumped.includes("SYSTEM-PROMPT-CANARY"), "system prompt escluso");
    assert.ok(!dumped.includes("NOTE-CANARY"), "entry non-chat esclusa");
  } finally {
    await gw.stop().catch(() => {});
  }
});

// ============================================================================
// UCG17 — CONTRATTI LEGACY + D-W04-R PRESERVATI: seam ABSENT => i metodi
// NON esistono ("unknown method" — baseline byte-identica); il chat.send
// legacy (senza governed) continua a funzionare; chat.history legacy
// continua a funzionare.
// ============================================================================
test("UCG17: seam ABSENT => metodi inesistenti; contratti legacy intatti", async () => {
  const dir = tmp();
  const fake = await providerHttp();
  const port = ++portSeq;
  seedGatewayFiles(dir, fake.url);
  const gw = new Gateway({ port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "ucg-token" }, dir);
  active.push({ gw, fake, sockets: [] });
  try {
    await gw.start();
    // Seam ABSENT => i metodi NON esistono (baseline byte-identica).
    assert.equal(gw.rpc.has("chat.personal.status"), false, "seam OFF => chat.personal.status inesistente");
    assert.equal(gw.rpc.has("chat.personal.history"), false, "seam OFF => chat.personal.history inesistente");
    await assert.rejects(gw.rpc.call("chat.personal.history", {}, { admin: true }), (e: Error) => /unknown method/i.test(e.message), "chiamata => unknown method");
    // Il contratto legacy chat.send (senza governed) è INTATTO: la forma
    // legacy {text, entries} (NESSUN sessionId — il percorso legacy non ne
    // porta uno) e il turno atterra in "main".
    const res = await gw.rpc.call("chat.send", { sessionId: "main", message: "legacy UCG17", effort: "none" }, { admin: true });
    const turn = res as { text: string; entries: number };
    assert.equal(turn.text, "controlled-answer", "legacy: risposta del provider");
    assert.ok(gw.sessions.get("main")!.entries.some((e) => e.kind === "chat" && (e.data as { text?: string }).text === "legacy UCG17"), "legacy: il turno atterra in main");
    // Il contratto legacy chat.history è INTATTO.
    const hist = await gw.rpc.call("chat.history", { sessionId: "main", limit: 50 }, { admin: true }) as Array<{ text: string }>;
    assert.ok(Array.isArray(hist) && hist.some((h) => h.text === "legacy UCG17"), "legacy: history leggibile");
  } finally {
    await gw.stop().catch(() => {});
  }
});

// ============================================================================
// UCG18 — NESSUN FALLBACK SILENZIOSO A LEGACY: seam PRESENT ma assembly
// D-001 ASSENTE => la probe riporta governed:false (la WebUI NON invia
// governed:true — il baseline legacy resta byte-identico); la history
// RIFIUTA esplicitamente; chat.send governed RIFIUTA esplicitamente (mai
// un downgrade silenzioso).
// ============================================================================
test("UCG18: seam ON senza assembly D-001 => probe governato:false;history/send governed rifiutano (nessun fallback silenzioso)", async () => {
  const dir = tmp();
  const fake = await providerHttp();
  const port = ++portSeq;
  seedGatewayFiles(dir, fake.url);
  // Seam ON ma NESSUN ordisGoverned (assembly D-001 assente).
  const gw = new Gateway({ port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "ucg-token", personalChatHistory: true }, dir);
  active.push({ gw, fake, sockets: [] });
  try {
    await gw.start();
    // La probe LIVE riporta governed:false (la WebUI resta sul baseline).
    const st = await gw.rpc.call("chat.personal.status", {}, { admin: true }) as { governed: boolean };
    assert.equal(st.governed, false, "assembly assente => governed:false (nessuna attivazione indiscriminata)");
    // La history RIFIUTA esplicitamente (mai un fallback a "main").
    await assert.rejects(
      gw.rpc.call("chat.personal.history", { limit: 50 }, { admin: true }),
      (e: Error) => /REFUSED|D-001|absent/i.test(e.message),
      "assembly assente => rifiuto esplicito (mai fallback a main)",
    );
    // chat.send governed RIFIUTA esplicitamente (mai un downgrade
    // silenzioso al legacy — F-BC03/D-FCL-02 intatti).
    await assert.rejects(
      gw.rpc.call("chat.send", { governed: true, message: "ucg18", effort: "none" }, { admin: true }),
      (e: Error) => /REFUSED/i.test(e.message),
      "governed senza assembly => rifiuto esplicito (mai downgrade silenzioso)",
    );
    // Il percorso legacy esplicito resta funzionante (modalità legacy
    // esplicitamente supportate): forma {text, entries} intatta.
    const res = await gw.rpc.call("chat.send", { sessionId: "main", message: "legacy UCG18", effort: "none" }, { admin: true });
    assert.equal((res as { text: string }).text, "controlled-answer", "legacy intatto");
  } finally {
    await gw.stop().catch(() => {});
  }
});
