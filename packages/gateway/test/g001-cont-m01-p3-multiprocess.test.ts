/**
 * OI-CONT-001 M01 — P3: DIMOSTRAZIONE MULTIPROCESSO della proiezione
 * timeline governata — DUE PROCESSI GATEWAY DISTINTI (non in-process) sullo
 * STESSO dataDir. Testimoni:
 *   P3-W1: continuazione cursore dopo riavvio EFFETTIVO (processi
 *          distinti); rifiuto dopo rotazione della chiave; rifiuto con
 *          materiale chiave indisponibile (perso/corrotto); rivalutazione
 *          dell'autorità corrente (a ogni lettura — il token non porta
 *          autorità); nessuna esposizione di riferimenti interni
 *          (canonKey/dedupKey/afterCanonKey/contextBinding/signature/
 *          contentHash/sourceRank) nella serializzazione pubblica.
 *   P3-W2: confine FUTURO ripristino-stessa-installazione vs migrazione
 *          personale selettiva — documentato e dimostrato, NON
 *          implementato: il ripristino-legittimo è legato al materiale
 *          chiave protetto dell'installazione (che viaggia col dataDir);
 *          la migrazione selettiva (dati personali senza il materiale
 *          chiave) NON è sostenuta — i cursori dell'installazione
 *          d'origine sono RIFIUTATI (la destination crea una chiave
 *          propria; i token d'origine non si decifrano). Qualsiasi
 *          migrazione futura richiederebbe una RI-EMISSIONE autorevole
 *          esplicita e governata all'destination — fuori scope M01.
 *
 * Fixture RIUSATE: lo stesso pattern di store memoria su dataDir dei
 * testimoni R05 (file JSON in <dataDir>/memory/); il protocollo di
 * misurazione offline (scripts/cont-m01-timeline-measure.mjs) resta il
 * riferimento dimensionale del fold (invariato da M01-BC09).
 *
 * Trasporto: ogni child esegue il Gateway REALE (HTTP /rpc, bearer token
 * di test) — il parent non condivide ALCUNO stato in memoria con i child:
 * la continuazione del cursore attraversa la morte effettiva del processo.
 * Il resolver di autorità del seam è host-wired (come in produzione):
 * legge lo STATO AUTOREVOLDE corrente del record host a OGNI lettura
 * (mai cachato, mai da parametri client) — la revoca effettiva alla
 * lettura successiva, dentro lo stesso processo e tra processi.
 *
 * Esecuzione single-suite dal repo root:
 *   node --experimental-strip-types --no-warnings --test --test-reporter=tap packages/gateway/test/g001-cont-m01-p3-multiprocess.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import {
  existsSync, mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, cpSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomBytes } from "node:crypto";

const __dirname = dirname(fileURLToPath(import.meta.url));
const GATEWAY_URL = pathToFileURL(join(__dirname, "..", "src", "gateway.ts")).href;
const TOKEN = "***";
const KEY_DIR_REL = join("personal-timeline-cursor");
const KEY_FILE_REL = join(KEY_DIR_REL, "cursor-key.json");
const AUTH_FILE_REL = "p3-device-auth.json";
const READY_TIMEOUT_MS = 30_000;

type PortedChild = { pid: number; port: number; stop: () => Promise<void> };

async function freePort(): Promise<number> {
  const srv = createServer();
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const address = srv.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise<void>((resolve) => srv.close(() => resolve()));
  assert.ok(port > 0, "a loopback test port was allocated");
  return port;
}

/** Script del child: Gateway REALE sul dataDir, seam personalTimeline ON,
 *  resolver host-wired che legge lo stato di autorità a OGNI lettura. */
function childScript(dir: string, port: number): string {
  return `
import { Gateway } from ${JSON.stringify(GATEWAY_URL)};
import { readFileSync } from "node:fs";
import { join } from "node:path";
const dir = ${JSON.stringify(dir)};
const port = ${JSON.stringify(port)};
const token = ${JSON.stringify(TOKEN)};
const gw = new Gateway({
  port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token,
  personalTimeline: {
    enabled: true,
    // HOST-WIRED (come la composizione di produzione): l'autorità è
    // risolta DAL RECORD HOST PERSISTENTE a OGNI lettura — mai da
    // parametri client, mai cachata. Assente/revocato => INACCESSIBILE
    // (fail closed; nessun fallback).
    resolveContext: () => {
      try {
        const st = JSON.parse(readFileSync(join(dir, ${JSON.stringify(AUTH_FILE_REL)}), "utf8"));
        if (st.authorized === true && typeof st.principalId === "string" && st.principalId.trim().length > 0) {
          return {
            principalId: st.principalId.trim(),
            coreContextSessionId: typeof st.coreContextSessionId === "string" ? st.coreContextSessionId : undefined,
          };
        }
      } catch { /* record assente/corrotto => autorità non risolvibile */ }
      return undefined;
    },
  },
}, dir);
process.on("SIGTERM", async () => { try { await gw.stop(); } catch { /* */ } process.exit(0); });
await gw.start();
console.log("READY " + process.pid);
`;
}

/** Spawn di un child gateway sul dataDir `dir` (porta dinamica scelta dal
 *  parent PRIMA dello spawn). */
async function startChild(dir: string, scriptDir: string): Promise<PortedChild> {
  const port = await freePort();
  const scriptPath = join(scriptDir, "p3-child-" + port + ".mjs");
  writeFileSync(scriptPath, childScript(dir, port), { mode: 0o600 });
  const proc = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", scriptPath], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  proc.stderr.on("data", (c) => { stderr += String(c); });
  const pid = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("child gateway non pronto (timeout): " + stderr.slice(-400))), READY_TIMEOUT_MS);
    let buf = "";
    const onData = (c: Buffer) => {
      buf += String(c);
      const m = /READY (\d+)/.exec(buf);
      if (m !== null) { clearTimeout(timer); proc.stdout.off("data", onData); resolve(Number(m[1])); }
    };
    proc.stdout.on("data", onData);
    proc.on("exit", (code) => { clearTimeout(timer); reject(new Error("child exited prima del READY (code " + String(code) + "): " + stderr.slice(-400))); });
  });
  return {
    pid, port,
    stop: async () => {
      if (proc.exitCode === null && proc.signalCode === null) {
        proc.kill("SIGTERM");
        await new Promise((resolve) => proc.once("close", resolve));
      }
      try { rmSync(scriptPath, { force: true }); } catch { /* */ }
    },
  };
}

/** Fixture riusata (pattern R05): 5 memorie personali su dataDir. */
function seedMemories(dir: string): void {
  mkdirSync(join(dir, "memory"), { recursive: true });
  for (let i = 1; i <= 5; i++) {
    writeFileSync(join(dir, "memory", "mem-p" + i + ".json"), JSON.stringify({
      id: "mem-p" + i, subject: "spark", text: "fatto " + i, tags: [], entities: [],
      layer: "knowledge", importance: 0.5, validFrom: 1_700_000_000_000 + i, createdAt: 1_700_000_000_000 + i,
      provenance: "user", visibility: { kind: "personal", id: "manu" },
    }), { mode: 0o600 });
  }
}

function seedAuth(dir: string, authorized: boolean): void {
  writeFileSync(join(dir, AUTH_FILE_REL), JSON.stringify({
    authorized, principalId: "manu", coreContextSessionId: "s1",
  }), { mode: 0o600 });
}

async function rpc(port: number, params: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch("http://127.0.0.1:" + port + "/rpc", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + TOKEN, connection: "close" },
    body: JSON.stringify({ method: "timeline.query", params }),
  });
  const body = await res.json() as Record<string, unknown>;
  return { status: res.status, body };
}

const INTERNAL_FIELD_MARKERS = [
  "canonKey", "dedupKey", "afterCanonKey", "contextBinding", "signature",
  "contentHash", "sourceRank", "foreignRefGuard", "journalExclusions",
];

function assertNoInternalRefs(serialized: string, where: string): void {
  for (const marker of INTERNAL_FIELD_MARKERS) {
    assert.ok(!serialized.includes(marker), where + ": riferimento interno ESPOSTO (" + marker + "): " + serialized.slice(0, 200));
  }
  // La chiave canonica è una serializzazione a larghezza fissa con "|":
  // nessun campo pubblico la può contenere.
  assert.ok(!serialized.includes("|"), where + ": chiave canonica esposta nella serializzazione pubblica");
}

test("P3-W1: due PROCESSI gateway distinti sullo stesso dataDir — continuazione cursore dopo riavvio EFFETTIVO; rifiuto dopo rotazione chiave; rifiuto con materiale chiave indisponibile; rivalutazione dell'autorità corrente; nessuna esposizione di riferimenti interni", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-cont-m01-p3-"));
  const scriptDir = mkdtempSync(join(tmpdir(), "oi-cont-m01-p3s-"));
  const children: PortedChild[] = [];
  const spawn = (d: string) => startChild(d, scriptDir).then((c) => { children.push(c); return c; });
  try {
    seedMemories(dir);
    seedAuth(dir, true);

    // --- Fase 1: PROCESSO A — prima pagina (limit 2) => token. ---
    const a = await spawn(dir);
    const r1 = await rpc(a.port, { cursor: { limit: 2 } });
    assert.equal(r1.status, 200, JSON.stringify(r1.body));
    // Conservazione protetta della chiave (creata all'uso sull'installazione:
    // directory 0o700 + file 0o600).
    assert.ok(existsSync(join(dir, KEY_FILE_REL)), "chiave persistente creata dall'installazione");
    assert.equal(statSync(join(dir, KEY_FILE_REL)).mode & 0o777, 0o600, "file chiave mode 0o600");
    assert.equal(statSync(join(dir, KEY_DIR_REL)).mode & 0o777, 0o700, "directory chiave mode 0o700");
    const page1 = r1.body.result as { items: Array<{ sourceRef: string }>; nextCursor?: { token: string } };
    assert.deepEqual(page1.items.map((it) => it.sourceRef), ["memory:mem-p1", "memory:mem-p2"], "prima pagina");
    const token1 = page1.nextCursor?.token;
    assert.ok(typeof token1 === "string" && token1.startsWith("tc1."), "cursore opaco emesso");
    // NESSUNA esposizione di riferimenti interni (contratto pubblico R04
    // + cursore pubblico SOLO token).
    assertNoInternalRefs(JSON.stringify(r1.body), "P3-W1 pagina 1");
    assert.deepEqual(Object.keys(page1.nextCursor ?? {}), ["token"], "il cursore pubblico è SOLO il token");
    // Morte EFFETTIVA del processo A (SIGTERM => arresto pulito).
    await a.stop();

    // --- Fase 2: PROCESSO B (pid diverso) — continuazione DOPO il
    // riavvio effettivo: nessun stato in memoria condiviso. ---
    const b = await spawn(dir);
    assert.notEqual(b.pid, a.pid, "processi distinti (pid diversi)");
    const r2 = await rpc(b.port, { cursor: { token: token1 } });
    assert.equal(r2.status, 200, JSON.stringify(r2.body));
    const page2 = r2.body.result as { items: Array<{ sourceRef: string }>; nextCursor?: { token: string } };
    assert.deepEqual(page2.items.map((it) => it.sourceRef), ["memory:mem-p3", "memory:mem-p4"],
      "continuazione dopo riavvio EFFETTIVO (due processi): nessuna duplicazione/omissione");
    const token2 = page2.nextCursor?.token;
    assertNoInternalRefs(JSON.stringify(r2.body), "P3-W1 pagina 2");
    const r3 = await rpc(b.port, { cursor: { token: token2 } });
    const page3 = r3.body.result as { items: Array<{ sourceRef: string }>; nextCursor?: { token: string } };
    assert.deepEqual(page3.items.map((it) => it.sourceRef), ["memory:mem-p5"], "ultima pagina");
    assert.equal(page3.nextCursor, undefined, "fine finestra: nessun cursore");
    await b.stop();

    // --- Fase 3: ROTAZIONE della chiave => il token precedente è
    // RIFIUTATO; la nuova chiave produce nuovi token funzionanti. ---
    const keyFile = join(dir, KEY_FILE_REL);
    const tmp = keyFile + ".rot";
    writeFileSync(tmp, JSON.stringify({ schemaVersion: 1, key: randomBytes(32).toString("hex") }), { mode: 0o600 });
    renameSync(tmp, keyFile);
    const c = await spawn(dir);
    const rRot = await rpc(c.port, { cursor: { token: token2 } });
    assert.notEqual(rRot.status, 200, "token precedente alla rotazione: RIFIUTO atteso");
    assert.match(String(rRot.body.error ?? ""), /installazione|verificabile/i, "rifiuto esplicito (mai riinterpretazione)");
    assertNoInternalRefs(JSON.stringify(rRot.body), "P3-W1 rifiuto rotazione");
    const rFresh = await rpc(c.port, { cursor: { limit: 2 } });
    assert.equal(rFresh.status, 200, "nuova chiave => nuova finestra funzionante");
    const freshPage = rFresh.body.result as { nextCursor?: { token: string } };
    assert.ok(freshPage.nextCursor?.token?.startsWith("tc1."), "nuovi token con la chiave ruotata");
    await c.stop();

    // --- Fase 4: MATERIALE CHIAVE INDISPONIBILE. ---
    // (4a) chiave PERSA (file rimosso): il token della chiave persa è
    // RIFIUTATO (invalidazione esplicita).
    rmSync(keyFile, { force: true });
    const d1 = await spawn(dir);
    const rLost = await rpc(d1.port, { cursor: { token: freshPage.nextCursor!.token } });
    assert.notEqual(rLost.status, 200, "chiave persa => cursori precedenti INVALIDATI");
    assert.match(String(rLost.body.error ?? ""), /installazione|verificabile/i, "rifiuto esplicito");
    await d1.stop();
    // (4b) chiave CORROTTA (contenuto illeggibile): stessa disciplina.
    writeFileSync(keyFile, "<<<corruzione non JSON>>>", { mode: 0o600 });
    const d2 = await spawn(dir);
    const rCorrupt = await rpc(d2.port, { cursor: { token: freshPage.nextCursor!.token } });
    assert.notEqual(rCorrupt.status, 200, "chiave corrotta => RIFIUTO");
    assert.match(String(rCorrupt.body.error ?? ""), /installazione|verificabile/i, "rifiuto esplicito");
    await d2.stop();

    // --- Fase 5: RIVALUTAZIONE dell'autorità corrente. ---
    // Record host autorizzato ripristinato per la fase.
    rmSync(keyFile, { force: true });
    seedAuth(dir, true);
    const e1 = await spawn(dir);
    const rAuth1 = await rpc(e1.port, { cursor: { limit: 2 } });
    assert.equal(rAuth1.status, 200, "autorità corrente: lettura ammessa");
    // (5a) REVOCA mentre il processo è VIVO: la lettura successiva — con
    // un cursore appena emesso DALLA STESSA finestra — è RIFIUTATA
    // (l'autorità è rivalutata a OGNI lettura; nessuna cache di esiti;
    // il token non porta autorità).
    seedAuth(dir, false);
    const rRevoked = await rpc(e1.port, { cursor: { limit: 2 } });
    assert.notEqual(rRevoked.status, 200, "revoca => RIFIUTO alla lettura successiva (stesso processo)");
    assert.match(String(rRevoked.body.error ?? ""), /fail closed|NO runtime-resolved principal/i, "rifiuto fail-closed");
    assertNoInternalRefs(JSON.stringify(rRevoked.body), "P3-W1 rifiuto revoca");
    // (5b) RIPRISTINO dell'autorità => la lettura è di nuovo ammessa
    // (rivalutazione a ogni lettura, mai un veto permanente).
    seedAuth(dir, true);
    const rRestored = await rpc(e1.port, { cursor: { limit: 2 } });
    assert.equal(rRestored.status, 200, "ripristino autorità => lettura di nuovo ammessa");
    await e1.stop();
    // (5c) PROCESSO NUOVO con autorità corrente revocata => RIFIUTO anche
    // senza presentarsi con alcun token.
    seedAuth(dir, false);
    const f1 = await spawn(dir);
    const rNoAuth = await rpc(f1.port, { cursor: {} });
    assert.notEqual(rNoAuth.status, 200, "processo nuovo, autorità revocata => RIFIUTO");
    await f1.stop();
    seedAuth(dir, true);
  } finally {
    for (const ch of children) await ch.stop();
    rmSync(dir, { recursive: true, force: true });
    rmSync(scriptDir, { recursive: true, force: true });
  }
});

test("P3-W2: confine FUTURO — ripristino-stessa-installazione (materiale chiave con il dataDir) vs migrazione personale selettiva (dati senza chiave): documentato, NON implementato", async () => {
  const dirA = mkdtempSync(join(tmpdir(), "oi-cont-m01-p3a-"));
  const dirB = mkdtempSync(join(tmpdir(), "oi-cont-m01-p3b-"));
  const dirC = mkdtempSync(join(tmpdir(), "oi-cont-m01-p3c-"));
  const scriptDir = mkdtempSync(join(tmpdir(), "oi-cont-m01-p3cs-"));
  const children: PortedChild[] = [];
  const spawn = (d: string) => startChild(d, scriptDir).then((c) => { children.push(c); return c; });
  try {
    seedMemories(dirA);
    seedAuth(dirA, true);
    // PROCESSO A: prima pagina => token + chiave persistente creata.
    const a = await spawn(dirA);
    const r1 = await rpc(a.port, { cursor: { limit: 2 } });
    assert.equal(r1.status, 200, JSON.stringify(r1.body));
    const page1 = r1.body.result as { nextCursor?: { token: string } };
    const token = page1.nextCursor?.token;
    assert.ok(typeof token === "string" && token.length > 0);
    await a.stop();

    // RIPRISTINO STESSA-INSTALLAZIONE: il dataDir COMPLETO (incluso il
    // materiale chiave protetto <dataDir>/personal-timeline-cursor/) è
    // ripristinato in dirB — il cursore CONTINUA (la chiave dell'installazione
    // viaggia col ripristino: stessa installazione, stesso materiale).
    cpSync(dirA, dirB, { recursive: true });
    const b = await spawn(dirB);
    const rB = await rpc(b.port, { cursor: { token: token } });
    assert.equal(rB.status, 200, "ripristino stessa installazione: il cursore continua");
    const pageB = rB.body.result as { items: Array<{ sourceRef: string }> };
    assert.deepEqual(pageB.items.map((it) => it.sourceRef), ["memory:mem-p3", "memory:mem-p4"],
      "finestra continua dopo il ripristino");
    assertNoInternalRefs(JSON.stringify(rB.body), "P3-W2 ripristino");
    await b.stop();

    // MIGRAZIONE PERSONALE SELETTIVA (CONFINE — NON implementata): solo i
    // DATI personali (memory store) in una NUOVA installazione dirC, SENZA
    // il materiale chiave dell'installazione d'origine. Il cursore è
    // RIFIUTATO (dirC crea una chiave propria; il token d'origine non si
    // decifra). La proiezione NON porta MAI l'autorità del cursore oltre
    // l'installazione: una migrazione futura richiederebbe una ri-emissione
    // autorevole esplicita e governata all'destination (fuori scope M01 —
    // questo testimone DOCUMENTA il confine, non lo implementa).
    mkdirSync(join(dirC, "memory"), { recursive: true });
    for (let i = 1; i <= 5; i++) {
      writeFileSync(join(dirC, "memory", "mem-p" + i + ".json"), readFileSync(join(dirA, "memory", "mem-p" + i + ".json")), { mode: 0o600 });
    }
    seedAuth(dirC, true);
    const c = await spawn(dirC);
    assert.ok(!existsSync(join(dirC, KEY_FILE_REL)), "dirC NON ha il materiale chiave dell'installazione d'origine");
    const rC = await rpc(c.port, { cursor: { token: token } });
    assert.notEqual(rC.status, 200, "migrazione senza materiale chiave => cursore RIFIUTATO");
    assert.match(String(rC.body.error ?? ""), /installazione|verificabile/i, "rifiuto esplicito (mai riinterpretazione)");
    assertNoInternalRefs(JSON.stringify(rC.body), "P3-W2 migrazione rifiutata");
    // I dati personali migrati RESTANO consultabili dall'installazione di
    // destinazione con una NUOVA finestra (la migrazione dei dati non è
    // vietata: ciò che non attraversa il confine è l'AUTORITÀ del cursore).
    const rC2 = await rpc(c.port, { cursor: { limit: 500 } });
    assert.equal(rC2.status, 200, "nuova finestra alla destination ammessa");
    const pageC2 = rC2.body.result as { items: Array<{ sourceRef: string }> };
    assert.deepEqual(pageC2.items.map((it) => it.sourceRef), ["memory:mem-p1", "memory:mem-p2", "memory:mem-p3", "memory:mem-p4", "memory:mem-p5"],
      "i dati personali migrati sono visibili alla nuova installazione");
    await c.stop();
  } finally {
    for (const ch of children) await ch.stop();
    rmSync(dirA, { recursive: true, force: true });
    rmSync(dirB, { recursive: true, force: true });
    rmSync(dirC, { recursive: true, force: true });
    rmSync(scriptDir, { recursive: true, force: true });
  }
});
