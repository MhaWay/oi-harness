// g001-uibc-frontend — frontend surfaces witness (REV-G-001-94,
// UI-BC03..UI-BC08). SOURCE-LEVEL, OFFLINE-SAFE: it reads the real UI
// assets and asserts the required Italian strings/structures exist and the
// forbidden English strings are gone — no real gateway, no DOM, no network
// (the same style as g001-wc13-wizard-chat's static-asset assertions).
//
//   UI-BC03  the first screen leads with the SIMPLE one-time-code method
//            ("Benvenuto in OI" + masked #bootInput + "Usa il codice"),
//            "Continua" + a collapsed "▸ Altri metodi di accesso"
//            disclosure holding the token/password ADVANCED section;
//            the English gate copy is gone; the doBoot()/doToken()/doPw()
//            protections (endpoints, masked inputs) are untouched.
//   UI-BC04  ONE coherent stateProjection(session) feeds the summary, the
//            verified-connection card and the completion card; five
//            distinct groups; the selected model is NEVER an authorization.
//   UI-BC05  consent-card permission lines state ALREADY-available vs
//            STILL-TO-BE-GRANTED; the folder preview renders the exact
//            copy with payload-driven faculties; previews become static
//            "ricevuta" cards after confirm/cancel.
//   UI-BC06  the governed re-opening presents a record-adapted "Bentornato!"
//            opening WITHOUT re-asking the name; `intent`/`stateUnchanged`
//            are consumed defensively.
//   UI-BC07  "OI" identity + Italian chrome; the obsolete "(no messages
//            yet)" state is removed when the conversation has messages;
//            technical results collapse under "▸ Dettagli tecnici" with a
//            human summary above; safe minimal markdown in the wizard chat;
//            attachment actions Ascolta/Copia/Rigenera.
//   UI-BC08  the provider-unavailable card (human heading + honest body +
//            [Riprova] [Cambia modello] [Continua senza modello] + collapsed
//            raw error); mobile caps (sticky bar max-height, quick-reply
//            cap, flat folder preview, deduplicated questions).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const UI_INDEX = readFileSync(join(HERE, "../src/ui/index.html"), "utf8");
// OI-UI-001 FASE C: the production chrome moved from index.html/app.js to
// the real SPA shell (uix-shell.js). The token gate (UI-BC03) stays in
// index.html with the SAME ids and protections; the navigation chrome is
// asserted on the shell source instead.
const UI_SHELL = readFileSync(join(HERE, "../src/ui/uix-shell.js"), "utf8");
const APP_JS = readFileSync(join(HERE, "../src/ui/app.js"), "utf8");
const WZ_JS = readFileSync(join(HERE, "../src/ui/wizard-chat.js"), "utf8");
const WZ_HTML = readFileSync(join(HERE, "../src/ui/wizard-chat/index.html"), "utf8");

// ---------------------------------------------------------------------------
// UI-BC03 — the token gate leads with the SIMPLE method
// ---------------------------------------------------------------------------
test("UI-BC03 — the first screen is the simple one-time-code method (REV-G-001-94)", () => {
  // Hero + the exact instruction line + the masked code input + button.
  assert.ok(UI_INDEX.includes("Benvenuto in OI"), "hero heading");
  assert.ok(
    UI_INDEX.includes("Inserisci il codice temporaneo mostrato nella finestra di avvio per collegarti al tuo assistente."),
    "the instruction line is the exact Italian copy"
  );
  assert.ok(UI_INDEX.includes("Usa il codice"), "boot button label");
  assert.ok(UI_INDEX.includes("Continua"), "secondary 'Continua'");
  assert.ok(UI_INDEX.includes("▸ Altri metodi di accesso"), "collapsed disclosure label");
  assert.ok(UI_INDEX.includes("Avanzate"), "ADVANCED section heading");
  // The existing ids/flows are PRESERVED (protections untouched).
  for (const id of ["bootRow", "bootInput", "bootBtn", "tokenInput", "tokenBtn", "pwRow", "pwInput", "pwBtn", "oauthRow", "tokenErr", "gateContinue", "advAccess"]) {
    assert.ok(UI_INDEX.includes('id="' + id + '"'), "gate element preserved: " + id);
  }
  // Masked inputs (one-time code + token + password stay type=password).
  for (const id of ["bootInput", "tokenInput", "pwInput"]) {
    const m = UI_INDEX.match(new RegExp('<input id="' + id + '"[^>]*>'));
    assert.ok(m, "input present: " + id);
    assert.ok(m![0].includes('type="password"'), id + " stays masked");
  }
  // The English gate strings are GONE.
  for (const bad of ["Connect to your gateway", "Paste the gateway token", ">Use code<", ">Sign in<", ">Connect<"]) {
    assert.ok(!UI_INDEX.includes(bad), "forbidden English string: " + bad);
  }
  // app.js: the doBoot flow still posts to the REAL endpoint; the gate
  // messages are Italian; "Continua" opens the advanced disclosure.
  assert.ok(APP_JS.includes('"/bootstrap/local"'), "one-time bootstrap endpoint untouched");
  assert.ok(APP_JS.includes("Inserisci il codice temporaneo mostrato nella finestra di avvio."), "Italian boot error");
  assert.ok(APP_JS.includes("Inserisci prima il token del gateway."), "Italian token error");
  assert.ok(APP_JS.includes("Inserisci la password."), "Italian password error");
  assert.ok(APP_JS.includes("#gateContinue"), "Continua handler wired");
  for (const bad of ["checking code...", "paste the token first", "not connected — check the token", "enter the password", "signed in but handshake failed"]) {
    assert.ok(!APP_JS.includes(bad), "forbidden English gate message: " + bad);
  }
});

// ---------------------------------------------------------------------------
// UI-BC04 — ONE coherent projection, five groups, model NOT an authorization
// ---------------------------------------------------------------------------
test("UI-BC04 — one stateProjection feeds every surface; five groups (REV-G-001-94)", () => {
  assert.ok(WZ_JS.includes("function stateProjection(session)"), "the single projection builder exists");
  assert.ok(WZ_JS.includes("stateProjection(sessionState)"), "surfaces read the SAME projection");
  for (const group of [
    "Identità e preferenze personali",
    "Modello",
    "Funzionalità",
    "Autorizzazioni",
    "Configurazioni rimandate",
  ]) {
    assert.ok(WZ_JS.includes(group), "projection group present: " + group);
  }
  // The S11-class contradiction: the "Autorizzazioni" group builder must NOT
  // mention select_model (the selected model is NOT an authorization) — only
  // the working-directory perimeter + capability grants.
  const authStart = WZ_JS.indexOf('label: "Autorizzazioni"');
  const authEnd = WZ_JS.indexOf('label: "Configurazioni rimandate"');
  assert.ok(authStart > 0 && authEnd > authStart, "group anchors present");
  const authBlock = WZ_JS.slice(authStart, authEnd);
  assert.ok(!authBlock.includes("select_model"), "the selected model is never an authorization");
  assert.ok(authBlock.includes("workingDirectory"), "working-directory perimeter is an authorization");
  assert.ok(authBlock.includes("capabilityGrants"), "capability grants are authorizations");
  // Funzionalità status comes from the registry + the applied record only.
  assert.ok(WZ_JS.includes("disponibile"), "available status");
  assert.ok(WZ_JS.includes("da configurare"), "to-configure status");
  assert.ok(WZ_JS.includes("registryCap(capId)"), "status read from the real capability registry");
  // The completion card reads the same projection.
  const ccStart = WZ_JS.indexOf("function checklistItems()");
  const ccEnd = WZ_JS.indexOf("async function declareCompletion");
  assert.ok(ccStart > 0 && ccEnd > ccStart);
  assert.ok(WZ_JS.slice(ccStart, ccEnd).includes("stateProjection(sessionState)"), "completion card projects the same state");
});

// ---------------------------------------------------------------------------
// UI-BC05 — precise consent lines + the folder preview + receipts
// ---------------------------------------------------------------------------
test("UI-BC05 — consent lines are precise; the folder preview is exact (REV-G-001-94)", () => {
  // The ambiguous bare "nessuna autorizzazione aggiuntiva" is GONE as a
  // standalone value; the precise states are present instead.
  assert.ok(!WZ_JS.includes('"nessuna autorizzazione aggiuntiva"])'), "the ambiguous standalone line is gone");
  assert.ok(WZ_JS.includes("già disponibili: il perimetro della cartella di lavoro le copre"), "ALREADY-available state");
  assert.ok(WZ_JS.includes("da concedere"), "STILL-TO-BE-GRANTED state");
  // The folder-authorization preview card — exact copy.
  assert.ok(WZ_JS.includes("Accesso alla cartella di lavoro"), "folder preview heading");
  assert.ok(WZ_JS.includes("✓ Lettura dei documenti"), "read faculty line");
  assert.ok(WZ_JS.includes("✓ Creazione e modifica dei file"), "write faculty line");
  assert.ok(WZ_JS.includes("🔒 Accesso esterno alla cartella non consentito per queste operazioni"), "external-access lock line");
  assert.ok(WZ_JS.includes("Potrai modificare questa autorizzazione dalle Impostazioni."), "settings note");
  assert.ok(WZ_JS.includes("Conferma e applica"), "confirm button");
  assert.ok(WZ_JS.includes("Annulla"), "cancel button");
  // Faculties are PAYLOAD-driven: absent faculty => no line (fail-closed).
  assert.ok(WZ_JS.includes("preview.faculties"), "faculties read from the backend preview payload");
  assert.ok(WZ_JS.includes("function facultyLineFor"), "faculty mapper exists");
  const flStart = WZ_JS.indexOf("function facultyLineFor");
  const flBlock = WZ_JS.slice(flStart, WZ_JS.indexOf("function renderFolderPreviewCard"));
  assert.ok(flBlock.includes("return null"), "unknown/unverified faculty => no line");
  // Previous previews remain as NON-INTERACTIVE received cards.
  assert.ok(WZ_JS.includes("ricevuta · "), "ricevuta marker");
  assert.ok((WZ_JS.match(/makeReceipt/g) || []).length >= 2, "both preview cards become receipts");
});

// ---------------------------------------------------------------------------
// UI-BC06 — re-opening without the name re-ask
// ---------------------------------------------------------------------------
test("UI-BC06 — the re-opening is contextual and never re-asks the name (REV-G-001-94)", () => {
  assert.ok(WZ_JS.includes("Bentornato!"), "the re-opening opening");
  assert.ok(WZ_JS.includes("Cosa vuoi modificare?"), "the change invitation");
  // The sentence is adapted to the RECORD (model / folder clauses).
  const rlStart = WZ_JS.indexOf("function reopeningLine()");
  assert.ok(rlStart > 0);
  const rlBlock = WZ_JS.slice(rlStart, WZ_JS.indexOf("/* ------------------------------------------------------------------ *\n * UI-W01: first-run hero"));
  assert.ok(rlBlock.includes("il tuo modello è configurato"), "model clause adapted to the record");
  assert.ok(rlBlock.includes("hai già autorizzato una cartella di lavoro"), "folder clause adapted to the record");
  // The name is never re-asked at re-opening (placeholder + hero guard).
  assert.ok(WZ_JS.includes('if (turn && turn.reopening) return "Cosa vuoi modificare?";'), "no name re-ask at re-opening");
  assert.ok(WZ_JS.includes("!turn.reopening"), "the first-run hero stays out of a re-opening");
  // The lead's additive backend fields are consumed DEFENSIVELY.
  assert.ok(WZ_JS.includes("stateUnchanged"), "stateUnchanged consumed");
  assert.ok(WZ_JS.includes("intent"), "intent consumed");
  assert.ok(WZ_JS.includes("turn.reopening"), "reopening flag consumed");
});

// ---------------------------------------------------------------------------
// UI-BC07 — ordinary chat unification
// ---------------------------------------------------------------------------
test("UI-BC07 — OI identity, Italian, technical detail collapsed, safe markdown (REV-G-001-94)", () => {
  // Attachment actions translated.
  assert.ok(APP_JS.includes('"Ascolta"'), "listen -> Ascolta");
  assert.ok(APP_JS.includes('"Copia"'), "copy -> Copia");
  assert.ok(APP_JS.includes('"Rigenera"'), "again -> Rigenera");
  assert.ok(!APP_JS.includes('textContent = "listen"'), "no English listen button");
  assert.ok(!APP_JS.includes('textContent = "again"'), "no English again button");
  // Technical results collapse under "▸ Dettagli tecnici" with a human
  // summary above; the old "Ran N steps" headline is gone.
  assert.ok(APP_JS.includes("▸ Dettagli tecnici"), "collapsed technical detail");
  assert.ok(APP_JS.includes("humanline"), "human summary above the detail");
  assert.ok(!APP_JS.includes("Ran "), "no 'Ran N steps' headline");
  // The obsolete empty state: removed when the conversation has messages.
  assert.ok(!APP_JS.includes("(no messages yet)"), "the obsolete empty state is gone");
  assert.ok(APP_JS.includes("clearEmptyState"), "empty state removed once messages exist");
  assert.ok(APP_JS.includes("emptychat"), "stable empty-state class");
  // Safe minimal markdown in the wizard chat (DOM nodes, never innerHTML).
  assert.ok(WZ_JS.includes("function appendRichText"), "minimal safe markdown renderer");
  assert.ok(WZ_JS.includes("appendRichText(txt, text)"), "transcript renders through it");
  // Main identity "OI" in the user-facing chrome (index.html).
  assert.ok(UI_INDEX.includes("<title>OI</title>"), "title is OI");
  assert.ok(UI_INDEX.includes('lang="it"'), "page language is Italian");
  assert.ok(!UI_INDEX.includes("Harness"), "no 'Harness' in user-facing chrome");
  // OI-UI-001 FASE C (UI-C-R03): the nav chrome lives in the real SPA
  // shell. «Scrivi a OI» replaces «Nuova chat» (the + evoked creating a
  // NEW conversation); the previous surfaces stay reachable in ONE hop
  // («WebUI classica») so NO functionality is lost.
  for (const it of ["Scrivi a OI", "Oggi", "Attività", "Collaboratori", "Memoria", "Dispositivi", "Impostazioni", "Conversazioni", "Panoramica", "Tempo reale", "Sessioni", "Assistenti", "Pianificazione", "Iniziativa", "Strumenti", "Progetti", "Quello che vedo", "Connessioni", "Registro", "WebUI classica"]) {
    assert.ok(UI_SHELL.includes(it), "Italian nav/chrome string: " + it);
  }
  assert.ok(!UI_INDEX.includes("+ New chat"), "no English new-chat button");
  // RPC method names and internal identifiers are NOT renamed.
  assert.ok(APP_JS.includes('rpc("chat.history"'), "RPC names untouched");
});

// ---------------------------------------------------------------------------
// UI-BC08 — errors + mobile
// ---------------------------------------------------------------------------
test("UI-BC08 — provider-unavailable card + mobile caps (REV-G-001-94)", () => {
  // The provider-unavailable state: human heading (NEVER the raw error),
  // honest body, three real ways forward, collapsed technical detail.
  assert.ok(WZ_JS.includes("Non riesco a raggiungere il modello"), "human heading");
  assert.ok(
    WZ_JS.includes("Controlla che il server sia avviato e che l'indirizzo sia corretto. Le impostazioni già salvate sono conservate."),
    "the honest body"
  );
  assert.ok(WZ_JS.includes("Riprova"), "retry button");
  assert.ok(WZ_JS.includes("Cambia modello"), "change-model button");
  assert.ok(WZ_JS.includes("Continua senza modello"), "continue-without-model button");
  // The raw error lives in the collapsed detail, not as the headline.
  assert.ok(WZ_JS.includes("▸ Dettagli tecnici"), "technical detail collapsed");
  assert.ok(WZ_JS.includes('addDet("Errore", rawError)'), "raw error kept in the detail");
  const unreachStart = WZ_JS.indexOf("Non riesco a raggiungere il modello");
  assert.ok(unreachStart > 0);
  const unreachBlock = WZ_JS.slice(unreachStart, unreachStart + 2600);
  assert.ok(unreachBlock.includes("Riprova"), "retry inside the unavailable card");
  assert.ok(unreachBlock.includes("rawError"), "the heading block wires the raw error to the detail");
  // Mobile: duplicated question removed (S03-class), sticky bar capped,
  // quick replies capped, folder preview flat (S07-class).
  assert.ok(WZ_JS.includes("seenMsgs"), "a turn never shows the same question twice");
  assert.ok(WZ_HTML.includes("position:sticky"), "sticky input bar");
  assert.ok(WZ_HTML.includes("max-height:38vh"), "sticky bar max-height cap");
  assert.ok(WZ_HTML.includes("max-height:34vh"), "quick-reply area cap");
  assert.ok(WZ_HTML.includes("folder-preview"), "flat folder preview card on mobile");
  assert.ok(WZ_JS.includes("renderFolderPreviewCard(preview"), "folder preview is the completion confirmation surface");
});

test("UI-BC01 first-turn contamination fix: local recording gated on the RESPONSE turn", () => {
  const src = WZ_JS;
  // The submit() controller must decide from the RESPONSE turn (intent /
  // stateUnchanged), never from the previous turn alone: an informational
  // question on the VERY FIRST turn must not contaminate the local summary
  // (the "Nome: Come" class of defect).
  assert.match(src, /const informational =/);
  assert.match(src, /turn\.stateUnchanged === true/);
  assert.match(src, /turn\.intent === "informational"/);
  assert.match(src, /turn\.intent === "config-request"/);
  assert.match(src, /stepAtInput === "welcome"/);
  assert.doesNotMatch(src, /const unchanged = Boolean\(currentTurn/);
});

test("UI-BC07 (REV-G-001-97 §5): single verified identity, Italian file card, collapsed details, no internal names", () => {
  const wz = WZ_JS;
  // the frontend records ONLY the backend-accepted name
  assert.match(wz, /if \(turn\.name\) sessionState\.name = turn\.name;/);
  assert.doesNotMatch(wz, /sessionState\.name = input\.text\.split\(" "\)\[0\]/);
  // ONE verified identity on the provider card (no contradictory pair)
  assert.match(wz, /const verifiedNow = Boolean\(currentTurn && currentTurn\.modelInferenceVerified === true\);/);
  assert.match(wz, /Modello collegato e verificato in questa fase\./);
  const app = APP_JS;
  assert.match(app, />Scarica<\/a>/);
  assert.match(app, />Apri<\/a>/);
  assert.match(app, /fileCard\(fr\.file, "File disponibile"\)/);
  assert.doesNotMatch(app, /Ordis/);
  // technical details COLLAPSED BY DEFAULT (no open attribute ever emitted)
  assert.match(app, /'<details class="steps"><summary>▸ Dettagli tecnici<\/summary>/);
  assert.doesNotMatch(app, /details class="steps"' \+ \(open \? " open"/);
});
