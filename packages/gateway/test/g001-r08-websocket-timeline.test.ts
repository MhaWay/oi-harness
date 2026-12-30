// R08 — PROVA WEBSOCKET REALE SU timeline.query (contratto R08; base:
// M01 rework R05..R07 ced1f0b + SCOPE_FOR_METHOD timeline.query->read).
//
// Test di INTEGRAZIONE che esercita CONCRETAMENTE timeline.query via
// WebSocket (WS /api?token=) con:
//   - due credenziali distinte (device A e device B) dal pairing store
//     ESISTENTE (pairing.create + /pair redemption), due principal
//     REALMENTE risolti (host-derived dal record di pairing DURABLE,
//     mai da parametri client);
//   - eventi privati (session(sid) + voci di sessione) e autorizzati
//     (personal(pid)): B vede SOLO i propri;
//   - revoca di A DURANTE la connessione aperta (pairing.revoke via
//     canale amministrativo WS);
//   - rifiuto della query successiva di A dopo revoca (il read path
//     rivaluta l'autorità a OGNI lettura: il resolver host ri-legge il
//     record DURABLE a ogni chiamata — revoca effettiva anche su
//     connessione aperta);
//   - continuità del servizio per B (stessa connessione, paginazione);
//   - assenza di contaminazione indiretta (canary: A non vede dati di B
//     e viceversa; nessun campo interno nel contratto pubblico).
//
// Fixture RIUSATE (pattern AUTH-RPC-001 AR-02..AR-13, senza duplicare
// infrastruttura): adminCall (WS one-shot col token amministrativo),
// DeviceConn (connessione device persistente su /api?token=<secret>),
// pair() via il FLUSSO ESISTENTE (pairing.create + POST /pair), store
// esistenti (SessionsStore/MemoryStore/PairingStore del Gateway).
// NESSUN secondo store, NESSUNA nuova IAM.
//
// DISCIPLINA anti-vacuità: ogni verifica negativa ha un controllo
// positivo non vacuo (prima della revoca entrambi i device sono serviti;
// il device sopravvissuto B continua; la riconnessione di B funziona).
//
// Esecuzione single-suite dal repo root (SENZA --test-force-exit):
//   node --experimental-strip-types --no-warnings --test --test-reporter=tap packages/gateway/test/g001-r08-websocket-timeline.test.ts
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { Gateway } from "../src/gateway.ts";
import type { PairingStore } from "@o-harness/core";

const ADMIN_TOKEN = "r08-admin-token-00000000000000000000000000000";
const T0 = 1_700_000_000_000;

const tmps: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "oi-r08-ws-")); tmps.push(d); return d; };
after(async () => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

type Rig = { gw: Gateway; port: number; dir: string };

/** Rig: Gateway con il seam personalTimeline ON + resolver host-wired.
 *  Il resolver ri-deriva il principal ESCLUSIVAMENTE dal contesto auth
 *  reale (deviceId) e RI-LEGGE il record di pairing DURABLE a OGNI
 *  chiamata (dispositivo revocato/non accoppiato => undefined => rifiuto
 *  fail-closed): la stessa disciplina UI-C-BC03/#resolvePersonalReader
 *  (la revoca è effettiva alla LETTURA SUCCESSIVA, anche su connessione
 *  aperta). */
async function up(): Promise<Rig & { hostBindings: Map<string, { principalId: string; coreContextSessionId: string }> }> {
  const dir = tmp();
  const holder: { pairing?: PairingStore } = {};
  const hostBindings = new Map<string, { principalId: string; coreContextSessionId: string }>();
  const gw = new Gateway({
    port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: ADMIN_TOKEN,
    personalTimeline: {
      enabled: true,
      resolveContext: (ctx) => {
        const deviceId = typeof ctx?.deviceId === "string" ? ctx.deviceId.trim() : "";
        // NESSUN principal da parametri client: solo il contesto auth reale.
        if (deviceId.length === 0) return undefined;
        // Ri-lettura del record DURABLE a OGNI chiamata (mai stato oltre
        // la finestra): dispositivo revocato/non accoppiato => contesto
        // INACCESSIBILE (rifiuto prudenziale, mai fallback).
        const rec = holder.pairing?.get(deviceId);
        if (!rec || rec.revokedAt !== undefined) return undefined;
        return hostBindings.get(deviceId);
      },
    },
  } as never, dir);
  holder.pairing = gw.pairing;
  await gw.start();
  return { gw, port: gw.boundPort, dir, hostBindings };
}

/** RPC amministrativo via WebSocket one-shot (WS /api?token=<admin>). */
function adminCall(r: Rig, method: string, params: unknown = {}): Promise<any> {
  return new Promise((resolve, reject) => {
    const s = new WebSocket("ws://127.0.0.1:" + r.port + "/api?token=" + ADMIN_TOKEN);
    const id = "a" + Math.random().toString(36).slice(2);
    const timer = setTimeout(() => { s.close(); reject(new Error("rpc timeout " + method)); }, 10_000);
    s.on("open", () => s.send(JSON.stringify({ type: "rpc:req", id, method, params })));
    s.on("message", (raw: Buffer) => {
      let m: { type?: string; id?: string; result?: unknown; error?: string };
      try { m = JSON.parse(String(raw)); } catch { return; }
      if (m.type === "rpc:res" && m.id === id) {
        clearTimeout(timer); s.close();
        if (m.error) reject(new Error(m.error)); else resolve(m.result);
      }
    });
    s.on("error", (e: Error) => { clearTimeout(timer); reject(e); });
  });
}

/** Connessione device PERSISTENTE (pattern AUTH-RPC-001 DeviceConn): il
 *  socket resta aperto oltre la revoca; ogni rpc viaggia sulla STESSA
 *  connessione autenticata all'handshake. WS /api?token=<device secret>
 *  (il handshake accetta il secret device anche nel param token). */
class DeviceConn {
  ws: WebSocket;
  r: Rig;
  private n = 0;
  private opened = false;
  private openPromise: Promise<void>;
  private pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  constructor(r: Rig, secret: string) {
    this.r = r;
    this.ws = new WebSocket("ws://127.0.0.1:" + r.port + "/api?token=" + secret);
    this.openPromise = new Promise<void>((resolve, reject) => {
      this.ws.on("open", () => { this.opened = true; resolve(); });
      this.ws.on("error", (e: Error) => { if (!this.opened) reject(new Error("handshake failed: " + e.message)); });
      this.ws.on("close", () => {
        for (const w of this.pending.values()) { clearTimeout(w.timer); w.reject(new Error("connection closed")); }
        this.pending.clear();
      });
      this.ws.on("message", (raw: Buffer) => {
        let m: { type?: string; id?: string; result?: unknown; error?: string };
        try { m = JSON.parse(String(raw)); } catch { return; }
        const w = this.pending.get(String(m.id));
        if (m.type === "rpc:res" && w) {
          this.pending.delete(String(m.id));
          if (m.error) w.reject(new Error(m.error)); else w.resolve(m.result);
        }
      });
    });
  }
  async ready(): Promise<void> { await this.openPromise; }
  rpc(method: string, params: unknown = {}, timeoutMs = 10_000): Promise<any> {
    if (this.ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error("connection closed"));
    const id = "d" + (++this.n) + Math.random().toString(36).slice(2);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error("rpc timeout " + method)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ type: "rpc:req", id, method, params }));
    });
  }
  async dispose(): Promise<void> {
    for (const w of this.pending.values()) { clearTimeout(w.timer); w.reject(new Error("disposed")); }
    this.pending.clear();
    try { this.ws.close(); } catch { /* noop */ }
    await this.openPromise.catch(() => {});
  }
}

/** Pairing attraverso il flusso ESISTENTE (codice amministrativo +
 *  redemption /pair) — lo STESSO pairing store, nessuna infrastruttura
 *  nuova. */
async function pair(r: Rig, scopes: string[], name: string): Promise<{ deviceId: string; secret: string }> {
  const code = await adminCall(r, "pairing.create", { kind: "test", scopes });
  const res = await fetch("http://127.0.0.1:" + r.port + "/pair", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: code.code, name }),
  });
  const j = (await res.json()) as { ok?: boolean; deviceId?: string; secret?: string; error?: string };
  assert.ok(j.ok && j.deviceId && j.secret, "pair redeem: " + JSON.stringify(j));
  return { deviceId: String(j.deviceId), secret: String(j.secret) };
}

const auditEvents = (r: Rig, event: string): Array<Record<string, any>> => {
  const raw = readFileSync(join(r.dir, "audit", "audit.jsonl"), "utf-8");
  return raw.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l)).filter((e) => e.event === event);
};

type PublicPage = {
  items: Array<{ sourceRef: string; sourceDomain: string; visibility?: { kind: string; id?: string } }>;
  partialWindow: boolean;
  admittedCount: number;
  nextCursor?: { token: string };
  scopeStatus?: Array<{ domain: string; status: string }>;
  coveredDomains?: string[];
};

// ============================================================================
// R08-W01..W08 — il scenario completo su WebSocket reale.
// ============================================================================
test("R08-W01..W08: timeline.query via WebSocket reale — due credenziali/principal distinti, eventi privati e autorizzati, revoca di A su connessione aperta, rifiuto successivo di A, continuità per B, nessuna contaminazione indiretta", async (t) => {
  const r = await up();
  t.after(async () => { await r.gw.stop().catch(() => {}); });

  // --- Setup: due device distinti via il flusso di pairing ESISTENTE. ---
  const devA = await pair(r, ["read"], "device-a");
  const devB = await pair(r, ["read"], "device-b");
  assert.notEqual(devA.deviceId, devB.deviceId, "due credenziali/device distinti");
  assert.notEqual(devA.secret, devB.secret, "due secret distinti");

  // --- Setup dati: store REALI del Gateway (SessionsStore + MemoryStore).
  //     Sessioni: una per device (evento proprio + canary privato per
  //     ciascuno). Memorie: elemento AUTORIZZATO/condiviso (personal(pid))
  //     + elemento PRIVATO (session(sid)) per ciascun principal. ---
  const sA = r.gw.sessions.create("r08-dev-a-session", undefined, "chat");
  const sB = r.gw.sessions.create("r08-dev-b-session", undefined, "chat");
  r.gw.sessions.append(sA.id, { ts: T0 + 1, from: "device-a", kind: "chat", data: { text: "evento-proprio-di-A-R08" } });
  r.gw.sessions.append(sA.id, { ts: T0 + 2, from: "device-a", kind: "chat", data: { text: "CANARY-PRIVATO-A-R08" } });
  r.gw.sessions.append(sB.id, { ts: T0 + 3, from: "device-b", kind: "chat", data: { text: "evento-proprio-di-B-R08" } });
  r.gw.sessions.append(sB.id, { ts: T0 + 4, from: "device-b", kind: "chat", data: { text: "CANARY-PRIVATO-B-R08" } });
  r.gw.memory.add({ id: "mem-a-shared", text: "elemento-autorizzato-di-A-R08", visibility: { kind: "personal", id: devA.deviceId } });
  r.gw.memory.add({ id: "mem-a-priv", text: "elemento-privato-di-A-R08", visibility: { kind: "session", id: sA.id } });
  r.gw.memory.add({ id: "mem-b-shared", text: "elemento-autorizzato-di-B-R08", visibility: { kind: "personal", id: devB.deviceId } });
  r.gw.memory.add({ id: "mem-b-priv", text: "elemento-privato-di-B-R08", visibility: { kind: "session", id: sB.id } });

  // Binding host (principal host-derived = deviceId del record DURABLE;
  // sessione core per device — mai fallback alla sessione "main").
  r.hostBindings.set(devA.deviceId, { principalId: devA.deviceId, coreContextSessionId: sA.id });
  r.hostBindings.set(devB.deviceId, { principalId: devB.deviceId, coreContextSessionId: sB.id });

  // --- W01: due credenziali distinte, query via WS /api?token=, due
  //     principal REALMENTE risolti (controllo positivo non vacuo). ---
  const connA = new DeviceConn(r, devA.secret);
  const connB = new DeviceConn(r, devB.secret);
  await connA.ready();
  await connB.ready();
  assert.equal(connA.ws.readyState, WebSocket.OPEN);
  assert.equal(connB.ws.readyState, WebSocket.OPEN);
  // controllo negativo: una credenziale sconosciuta è RIFIUTATA all'handshake.
  const rogue = new DeviceConn(r, "secret-inesistente-r08-0000000000000000");
  await assert.rejects(rogue.ready(), /handshake failed/);
  await rogue.dispose();

  const pageA = (await connA.rpc("timeline.query", {})) as PublicPage;
  const pageB = (await connB.rpc("timeline.query", {})) as PublicPage;
  // W02: eventi privati e autorizzati — B vede SOLO i propri.
  const refsA = pageA.items.map((it) => it.sourceRef).sort();
  const refsB = pageB.items.map((it) => it.sourceRef).sort();
  const expectedA = ["memory:mem-a-priv", "memory:mem-a-shared", "session:" + sA.id + "#1", "session:" + sA.id + "#2"].sort();
  const expectedB = ["memory:mem-b-priv", "memory:mem-b-shared", "session:" + sB.id + "#1", "session:" + sB.id + "#2"].sort();
  assert.deepEqual(refsA, expectedA, "A vede ESATTAMENTE i propri eventi (2 voci di sessione + 2 memorie)");
  assert.deepEqual(refsB, expectedB, "B vede ESATTAMENTE i propri eventi");
  assert.equal(pageA.admittedCount, 4, "conteggio pubblico = soli record ammessi");
  assert.equal(pageB.admittedCount, 4);
  // i principal sono REALMENTE risolti: le visibilità ammesse portano
  // ESCLUSIVAMENTE l'id del principal/contesto del chiamante.
  for (const it of pageA.items) {
    assert.ok(
      (it.visibility?.kind === "personal" && it.visibility?.id === devA.deviceId)
        || (it.visibility?.kind === "session" && it.visibility?.id === sA.id),
      "visibilità di A riconducibile al SOLO principal/contesto di A: " + JSON.stringify(it.visibility),
    );
  }
  for (const it of pageB.items) {
    assert.ok(
      (it.visibility?.kind === "personal" && it.visibility?.id === devB.deviceId)
        || (it.visibility?.kind === "session" && it.visibility?.id === sB.id),
      "visibilità di B riconducibile al SOLO principal/contesto di B: " + JSON.stringify(it.visibility),
    );
  }

  // --- W03: nessuna contaminazione indiretta (canary) + contratto pubblico.
  const serA = JSON.stringify(pageA);
  const serB = JSON.stringify(pageB);
  assert.ok(!serA.includes(sB.id) && !serA.includes(devB.deviceId), "A non vede riferimenti a B (sessione/principal)");
  assert.ok(!serA.includes("mem-b-shared") && !serA.includes("mem-b-priv"), "A non vede le memorie di B");
  assert.ok(!serA.includes("CANARY-PRIVATO-B-R08"), "canary di B assente dalla lettura di A");
  assert.ok(!serB.includes(sA.id) && !serB.includes(devA.deviceId), "B non vede riferimenti ad A");
  assert.ok(!serB.includes("mem-a-shared") && !serB.includes("mem-a-priv"), "B non vede le memorie di A");
  assert.ok(!serB.includes("CANARY-PRIVATO-A-R08"), "canary di A assente dalla lettura di B");
  // nessun campo interno nel contratto pubblico via WS (R04/R07).
  assert.ok(!serA.includes("canonKey") && !serA.includes("contentHash") && !serA.includes("foreignRefGuard"),
    "campi interni esclusi dalla serializzazione pubblica");

  // --- W04: paginazione via WS con cursore OPACO (token R05): la forma
  //     pubblica del cursore è SOLO il token; continuazione senza
  //     duplicazioni né omissioni. ---
  const seen: string[] = [];
  let cursor: Record<string, unknown> | undefined = { limit: 1 };
  let pages = 0;
  for (let guard = 0; guard < 10; guard++) {
    const page = (await connA.rpc("timeline.query", cursor === undefined ? {} : { cursor })) as PublicPage;
    pages += 1;
    seen.push(...page.items.map((it) => it.sourceRef));
    if (page.nextCursor === undefined) break;
    assert.deepEqual(Object.keys(page.nextCursor), ["token"], "il cursore pubblico è SOLO il token opaco");
    cursor = { token: page.nextCursor.token };
  }
  assert.equal(pages, 4, "4 pagine da 1 elemento (tutto l'insieme di A)");
  assert.equal(seen.length, 4);
  assert.equal(new Set(seen).size, 4, "nessun duplicato tra le pagine");
  assert.deepEqual([...seen].sort(), expectedA, "nessuna omissione tra le pagine");

  // --- W05: revoca di A DURANTE la connessione aperta (canale
  //     amministrativo WS; la connessione di A NON viene chiusa da questa
  //     base — limite dichiarato: l'invalidation delle connessioni è la
  //     disciplina AUTH-RPC-001, NON presente su questa base). ---
  const rev = await adminCall(r, "pairing.revoke", { id: devA.deviceId });
  assert.equal(rev.ok, true, "revoca eseguita via pairing.revoke");
  assert.equal(connA.ws.readyState, WebSocket.OPEN, "la connessione di A resta APERTA durante la revoca (nessuna chiusura in questa base — limite dichiarato)");
  const revokeNotes = auditEvents(r, "device.revoke");
  assert.ok(revokeNotes.length >= 1, "la revoca è tracciata nell'audit");

  // --- W06: la query successiva di A sulla STESSA connessione aperta è
  //     RIFIUTATA (il read path rivaluta a OGNI lettura: il resolver
  //     ri-legge il record DURABLE revocato => contesto inaccessibile).
  //     Il rifiuto è ripetuto (nessun diritto acquisito) e tracciato. ---
  const refusalPattern = /NO runtime-resolved principal/;
  await assert.rejects(connA.rpc("timeline.query", {}), (e: Error) => refusalPattern.test(e.message), "prima query post-revoca rifiutata");
  await assert.rejects(connA.rpc("timeline.query", {}), (e: Error) => refusalPattern.test(e.message), "query ripetuta post-revoca rifiutata");
  const refusalNotes = auditEvents(r, "timeline.governed_refusal");
  assert.ok(refusalNotes.length >= 2, "il rifiuto è tracciato nell'audit (timeline.governed_refusal)");
  assert.ok(refusalNotes.every((n) => n.meta?.op === "timeline.query"), "rifiuti attribuiti a timeline.query");

  // --- W07: continuità del servizio per B (stessa connessione aperta):
  //     B continua a interrogare la propria timeline (stesso insieme,
  //     paginazione funzionante). ---
  const pageB2 = (await connB.rpc("timeline.query", {})) as PublicPage;
  assert.equal(pageB2.admittedCount, 4, "B continua a vedere i propri 4 eventi dopo la revoca di A");
  assert.deepEqual(pageB2.items.map((it) => it.sourceRef).sort(), expectedB);
  const pageB2p = (await connB.rpc("timeline.query", { cursor: { limit: 2 } })) as PublicPage;
  assert.equal(pageB2p.items.length, 2);
  assert.ok(pageB2p.nextCursor?.token, "la paginazione di B continua a funzionare");
  const pageB3 = (await connB.rpc("timeline.query", { cursor: { token: pageB2p.nextCursor!.token } })) as PublicPage;
  assert.equal(pageB3.admittedCount + pageB2p.admittedCount, 4, "paginazione B completa senza duplicazioni");

  // --- W08: riconnessione — A con il secret REVOCATO è rifiutato
  //     all'handshake; B (sopravvissuto) si riconnette e mantiene il
  //     servizio completo. ---
  const reconA = new DeviceConn(r, devA.secret);
  await assert.rejects(reconA.ready(), /handshake failed/, "la riconnessione del device revocato è rifiutata all'handshake");
  await reconA.dispose();
  const reconB = new DeviceConn(r, devB.secret);
  await reconB.ready();
  const pageB3b = (await reconB.rpc("timeline.query", {})) as PublicPage;
  assert.equal(pageB3b.admittedCount, 4, "il device sopravvissuto mantiene il servizio completo");
  await reconB.dispose();

  await connA.dispose();
  await connB.dispose();
});

// ============================================================================
// R08-W09 — LIMITE DICHIARATO (witness di confine onesto): su questa base
// (senza il seam AUTH-RPC-001) il CONFINE RPC non ri-controlla la revoca:
// sulla connessione aperta il device revocato resta servito per gli ALTRI
// metodi mappati (es. sessions.list, scope read). La garanzia di revoca
// R08 è SPECIFICA del read path timeline.query (rivalutazione a ogni
// lettura del record DURABLE). Il witness fissa onestamente questo
// confine: timeline.query RIFIUTA, sessions.list resta servito.
// ============================================================================
test("R08-W09 (limite dichiarato): confine RPC — su connessione aperta il device revocato è rifiutato su timeline.query ma resta servito su sessions.list (il confine RPC non ri-controlla la revoca in questa base)", async (t) => {
  const r = await up();
  t.after(async () => { await r.gw.stop().catch(() => {}); });
  const dev = await pair(r, ["read"], "device-boundary");
  // binding host con sessione core (il resolver risolve il principal).
  const s = r.gw.sessions.create("r08-boundary-session", undefined, "chat");
  r.hostBindings.set(dev.deviceId, { principalId: dev.deviceId, coreContextSessionId: s.id });
  const conn = new DeviceConn(r, dev.secret);
  await conn.ready();
  // controllo positivo non vacuo: prima della revoca entrambi funzionano.
  assert.ok(Array.isArray(await conn.rpc("sessions.list")));
  assert.equal((await conn.rpc("timeline.query", {})).admittedCount, 0, "timeline vuota (nessun dato seed) ma consultabile");
  await adminCall(r, "pairing.revoke", { id: dev.deviceId });
  // timeline.query: RIFIUTO (read path = rivalutazione a ogni lettura).
  await assert.rejects(conn.rpc("timeline.query", {}), (e: Error) => /NO runtime-resolved principal/.test(e.message));
  // sessions.list: ANCORA servito sulla stessa connessione aperta — il
  // confine RPC (#checkScope via scopesFor) NON ri-controlla revokedAt in
  // questa base (lacuna documentata; la sua chiusura è la disciplina
  // AUTH-RPC-001, fuori dallo scope R08). Dichiarato onestamente.
  assert.ok(Array.isArray(await conn.rpc("sessions.list")), "sessions.list resta servito (confine RPC — limite dichiarato)");
  await conn.dispose();
});
