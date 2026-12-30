// UI-C-BC06 + UI-C-BC07 — TESTIMONI della WebUI (frontend).
// Stile misto (la disciplina dei witness frontend esistenti):
//  (a) le funzioni PURE della rappresentazione pubblica (publicTextOf /
//      personalPublicEntry) sono ESTRATTE dal sorgente REALE di app.js ed
//      ESEGUITE in un sandbox vm (non un mirror: il codice vivo);
//  (b) la classificazione a tre stati di probeGov() + la sospensione
//      d'invio + il reset alla riconnessione sono verificate SUL SORGENTE
//      REALE (offline-safe: nessun gateway, nessun DOM, nessuna rete).
//
// WITNESSES UCF01..UCF06 (ogni verifica negativa ha un controllo positivo
// non vacuo). Development-phase witness (real_platform_validation:
// NOT_PERFORMED).
//
// Esecuzione single-suite dal repo root:
//   node --experimental-strip-types --no-warnings --test --test-reporter=tap packages/gateway/test/g001-uic-bc06-bc07-frontend.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_JS = readFileSync(join(HERE, "../src/ui/app.js"), "utf8");
const STYLE_CSS = readFileSync(join(HERE, "../src/ui/style.css"), "utf8");

// ----------------------------------------------------------------------------
// Estrazione del slice REALE della rappresentazione pubblica da app.js (le
// funzioni vive, non un mirror) ed esecuzione in sandbox vm.
// ----------------------------------------------------------------------------
function loadPublicSlice() {
  const startMarker = "// UI-C-BC06 (P1): ONE public representation";
  const endMarker = "window.personalPublicEntry = personalPublicEntry;";
  const a = APP_JS.indexOf(startMarker);
  const b = APP_JS.indexOf(endMarker);
  assert.ok(a >= 0, "marker di inizio rappresentazione pubblica presente");
  assert.ok(b > a, "marker di fine rappresentazione pubblica presente");
  const slice = APP_JS.slice(a, b + endMarker.length);
  const sandbox: Record<string, unknown> = { window: {} as Record<string, unknown> };
  vm.createContext(sandbox);
  vm.runInContext(slice + "\n", sandbox);
  const w = sandbox.window as Record<string, Function>;
  assert.equal(typeof w.publicTextOf, "function", "publicTextOf esportata dal slice vivo");
  assert.equal(typeof w.personalPublicEntry, "function", "personalPublicEntry esportata dal slice vivo");
  return w;
}

// ============================================================================
// UCF01 — BC06: la "gabbia JSON" — l'envelope STRICT {"role":...,"text":...}
// viene aperto; QUALSIASI altro JSON resta VERBATIM (il contenuto non viene
// mai perso). Controllo positivo: l'envelope strict viene aperto.
// ============================================================================
test("UCF01 — BC06: gabbia JSON aperta solo per l'envelope strict; altro JSON verbatim", () => {
  const w = loadPublicSlice();
  const pt = w.publicTextOf as (e: { text?: string }) => string;
  // L'envelope strict (la gabbia) viene aperto.
  assert.equal(pt({ text: '{"role":"assistant","text":"ciao"}' }), "ciao");
  assert.equal(pt({ text: '{"role": "user", "text": "domanda"}' }), "domanda");
  // CONTROLLO POSITIVO NON VUO + nessun contenuto perso:
  // - envelope con CHIAVI EXTRA => verbatim (mai aprire altro);
  // - role system/altro => verbatim (il role non autorizza l'apertura);
  // - JSON malformato => verbatim;
  // - array JSON => verbatim;
  // - testo semplice => invariato.
  assert.equal(pt({ text: '{"role":"assistant","text":"ciao","reasoning":"x"}' }), '{"role":"assistant","text":"ciao","reasoning":"x"}');
  assert.equal(pt({ text: '{"role":"system","text":"istruzioni riservate"}' }), '{"role":"system","text":"istruzioni riservate"}');
  assert.equal(pt({ text: "{non è json" }), "{non è json");
  assert.equal(pt({ text: '[{"role":"assistant","text":"x"}]' }), '[{"role":"assistant","text":"x"}]');
  assert.equal(pt({ text: "risposta normale" }), "risposta normale");
  assert.equal(pt({ text: "" }), "");
  assert.equal(pt({}), "");
  assert.equal(pt(undefined as never), "");
});

// ============================================================================
// UCF02 — BC06: la proiezione ALLOW-LIST personale — solo id/seq/ts/role/
// text; eventuali campi interni che arrivassero su un item personale
// (reasoning, steps, tools, files, systemPrompt, payload) NON sono MAI
// renderizzati. Controllo positivo: text/role/ts sopravvivono.
// ============================================================================
test("UCF02 — BC06: allow-list personale — nessun campo interno renderizzato", () => {
  const w = loadPublicSlice();
  const proj = w.personalPublicEntry as (e: Record<string, unknown>) => Record<string, unknown>;
  const out = proj({
    id: "session:abc#1", seq: 7, ts: 123, role: "assistant",
    text: '{"role":"assistant","text":"risposta"}',
    reasoning: "RAGIONAMENTO PRIVATO", steps: [{ tool: "exec" }], tools: ["exec"],
    files: [{ path: "/x" }], systemPrompt: "ISTRUZIONI RISERVATE",
  });
  assert.deepEqual(Object.keys(out).sort(), ["role", "seq", "text", "ts"], "solo i campi della allow-list");
  assert.equal(out.text, "risposta", "la gabbia è aperta dalla STESSA funzione");
  assert.equal(out.role, "assistant");
  assert.equal(out.seq, 7);
  assert.equal(out.ts, 123);
  const all = JSON.stringify(out);
  for (const forbidden of ["RAGIONAMENTO PRIVATO", "ISTRUZIONI RISERVATE", "exec", "/x"]) {
    assert.ok(!all.includes(forbidden), "campo interno mai renderizzato: " + forbidden);
  }
  // Role non ammissibile => "assistant" di default (mai un role interno).
  assert.equal(proj({ role: "system", text: "x" }).role, "assistant");
  assert.equal(proj({}).role, "assistant");
});

// ============================================================================
// UCF03 — BC06: EQUIVALENZA prima/dopo refresh — il percorso live (chat.send) e
// il percorso storico (chat.personal.history) usano la STESSA rappresentazione
// (stessa funzione sul sorgente vivo): per ogni entry rappresentativa il testo
// live === il testo storico.
// ============================================================================
test("UCF03 — BC06: equivalenza live/storico (stessa rappresentazione pubblica)", () => {
  const w = loadPublicSlice();
  const pt = w.publicTextOf as (e: { text?: string }) => string;
  const proj = w.personalPublicEntry as (e: Record<string, unknown>) => { text: string };
  // Illive di app.js usa publicTextOf({ text: r.text }) (sorgente reale:
  // verificato in UCF05); il percorso storico usa personalPublicEntry(item).text.
  const liveTexts = [
    "messaggio utente semplice",
    '{"role":"assistant","text":"risposta con gabbia"}',
    "risposta con {parentesi}",
    '{"role":"assistant","text":"ciao","extra":1}',
  ];
  for (const t of liveTexts) {
    const live = pt({ text: t });
    const hist = proj({ seq: 1, ts: 1, role: "assistant", text: t }).text;
    assert.equal(live, hist, "equivalenza live/storico per: " + t);
  }
  // Il percorso storico NON introduce gabbie assenti nel live e viceversa.
  assert.equal(proj({ role: "user", text: '{"role":"user","text":"domanda"}' }).text, "domanda");
});

// ============================================================================
// UCF04 — BC07: i TRE stati espliciti + lo stato iniziale indeterminato nel
// sorgente REALE di app.js (niente stato booleano inferito da un probe
// fallito). Controllo positivo: gli stati sono realmente collegati al probe.
// ============================================================================
test("UCF04 — BC07: tre stati espliciti + indeterminato iniziale nel sorgente vivo", () => {
  // Lo stato iniziale è "unknown" (NON false => legacy involontario).
  assert.ok(APP_JS.includes('govState: "unknown"'), "stato iniziale esplicito: unknown");
  // I quattro stati espliciti sono presenti nel ciclo di vita del probe.
  for (const st of ['"governed"', '"legacy"', '"unavailable"', '"unknown"']) {
    assert.ok(APP_JS.includes(st), "stato esplicito presente: " + st);
  }
  // La classificazione del probe: SUCCESS governed:true => governed;
  // SUCCESS governed:false => unavailable (mai legacy silenzioso);
  // ERROR "unknown method" => legacy; ANY OTHER ERROR => unknown.
  assert.ok(APP_JS.includes('S.govState = (st && st.governed === true) ? "governed" : "unavailable";'), "classificazione SUCCESS a tre esiti");
  assert.ok(APP_JS.includes('/unknown method/i.test(s) ? "legacy" : "unknown"'), "classificazione ERROR: metodo assente vs indisponibilità temporanea");
  // Lo stato è RESETTATO a unknown PRIMA di ogni probe (niente stato stale
  // tra riconnessioni / cambi identità con pagina aperta).
  assert.ok(APP_JS.includes("S.govState = \"unknown\";\n      S.governed = false;"), "reset prima di ogni probe");
  // Il reset alla chiusura WS (riconnessione / cambio identità) only per
  // modalità governata (il baseline legacy resta byte-identico).
  assert.ok(APP_JS.includes('if (S.govState === "governed" || S.govState === "unavailable") {'), "reset alla chiusura WS per modalità governata");
  assert.ok(APP_JS.includes("var prevGovClose = window.OH.onClose;"), "wrapper onClose presente");
  // La riconnessione automatica con backoff crescente.
  assert.ok(APP_JS.includes("scheduleGovReprobe"), "re-probe automatico presente");
  assert.ok(APP_JS.includes("govReprobeDelay = Math.min(govReprobeDelay * 2, 30000)"), "backoff crescente");
  // Lo storico personale + l'invio personale sul percorso governato.
  assert.ok(APP_JS.includes('S.personalView = Boolean(S.governed) && String(sessionId) === "main";'), "personalView derivata dallo stato governato");
  // Lo stato comunicato: la barra onesta solo per indeterminato/
  // non disponibile (governed/legacy => nessun chrome aggiuntivo).
  assert.ok(APP_JS.includes('if (st === "governed" || st === "legacy") { if (bar) bar.remove(); return; }'), "niente chrome per governed/legacy");
  assert.ok(STYLE_CSS.includes(".govbar"), "stile della barra di stato presente");
});

// ============================================================================
// UCF05 — BC07: l'invio personale è SOSPESO negli stati indeterminato/non
// disponibile (mai un ritorno involontario al percorso legacy); lo stato
// legacy resta byte-identico. La vecchia catch-all del probe (che NON
// distingueva metodo assente da indisponibilità temporanea) è RIMOSSA.
// ============================================================================
test("UCF05 — BC07: invio sospeso negli stati non verificati; vecchia catch-all rimossa", () => {
  // La sospensione d'invio nel percorso reale di sendChat.
  assert.ok(APP_JS.includes('if (String(S.session) === "main" && S.govState !== "governed" && S.govState !== "legacy") {'), "guardia di sospensione d'invio");
  assert.ok(APP_JS.includes("invio sospeso: stato della conversazione personale non verificato"), "messaggio onesto di sospensione");
  // La vista sospesa onesta sul percorso openChat (mai il percorso legacy "main").
  assert.ok(APP_JS.includes("invio personale sospeso in attesa di riconnessione"), "vista sospesa onesta");
  assert.ok(APP_JS.includes("class=\"govRetry\""), "azione esplicita di riconnessione");
  // La VECCHIA catch-all (probe che catturava ogni errore allo stesso modo)
  // è RIMOSSA dal sorgente.
  assert.ok(!APP_JS.includes("/* gate ABSENT (default): baseline unchanged */ }),"), "vecchia catch-all rimossa");
  // Illegacy (stato "legacy") resta invariato: il payload legacy di
  // chat.send porta ancora sessionId (byte-identico al baseline).
  assert.ok(APP_JS.includes(': { sessionId: S.session, message: msg, effort: $("#effortSel").value };'), "payload legacy invariato");
  // Ilgovernato porta governed:true SENZA sessionId.
  assert.ok(APP_JS.includes('? { governed: true, message: msg, effort: $("#effortSel").value }'), "payload governed invariato (senza sessionId)");
});

// ============================================================================
// UCF06 — BC06+BC07 CROSS-CHECK: la classificazione MIRROR del witness BC05
// (g001-uic-bc05-config-coherence.test.ts, witness UCC07) usa la STESSA
// regola del sorgente vivo (stesso regex "unknown method" => legacy; ogni
// altro errore => unknown). Il cross-check tiene allineati test e prodotto.
// ============================================================================
test("UCF06 — cross-check: la matrice BC05 usa la stessa regola del prodotto", () => {
  const BC05 = readFileSync(join(HERE, "g001-uic-bc05-config-coherence.test.ts"), "utf8");
  // La stessa regex di classificazione in entrambi i sorgenti.
  assert.ok(APP_JS.includes("/unknown method/i.test(s) ? \"legacy\" : \"unknown\""), "regola nel prodotto");
  assert.ok(BC05.includes("/unknown method/i.test(o.message) ? \"legacy\" : \"unknown\""), "stessa regola nel mirror di test");
  // Gli stessi stati espliciti in entrambi.
  for (const st of ["governed", "legacy", "unavailable", "unknown"]) {
    assert.ok(APP_JS.includes('"' + st + '"'), "stato nel prodotto: " + st);
    assert.ok(BC05.includes('"' + st + '"'), "stato nel witness BC05: " + st);
  }
});
