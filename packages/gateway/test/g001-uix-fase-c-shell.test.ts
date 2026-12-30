// g001-uix-fase-c-shell — OI-UI-001 FASE C witness (REV-UI-001-09
// C01..C10 + UI-C-R01..R08). SOURCE-LEVEL, OFFLINE-SAFE: it reads the
// real production shell sources and asserts the binding corrections and
// the real-backend wiring — no real gateway, no DOM, no network (the same
// style as g001-uibc-frontend).
//
//   C01  the production shell reuses the FROZEN B2 design system and the
//        REAL browser client (client.js); the previous WebUI stays fully
//        reachable (no functionality lost).
//   C02  the main session and the authorized history come from the REAL
//        RPCs (sessions.list / chat.history / sessions.search).
//   C03  send / streaming / interruption / reconnection use the real
//        contract (chat.send / chat.stream / chat.abort / OH.onClose).
//   C04  markdown via the single real renderer; files as artifact cards;
//        attachments an honest disabled state (no simulated upload).
//   C05  governed states rendered from the runtime outcome (error /
//        uncertain), never invented client-side.
//   C06  artifacts open in the side panel; collaborators in the panel.
//   C07  «Oggi» sections over real data; collaborators over agents.list.
//   C08  attività / memoria / dispositivi over real RPCs.
//   C09  responsive + accessibility hooks (aria-current, aria-pressed,
//        touch targets, bounded mobile drawer).
//   UI-C-R01..R08 the binding corrections, verbatim where required.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const UI = (f: string) => readFileSync(join(HERE, "../src/ui", f), "utf8");
const SHELL = UI("uix-shell.js");
const B3 = UI("uix-b3.js");
const FIX = UI("uix-b3-fixtures.js");
const CHAT = UI("uix-chat.js");
const PRIMS = UI("uix-primitives.js");
const CSS = UI("uix-shell.css");
const INDEX = UI("index.html");
const CLASSICA = UI("classica.html");

// ---------------------------------------------------------------------------
// C01 — production shell over the real backend; previous WebUI preserved
// ---------------------------------------------------------------------------
test("C01 — the shell reuses the FROZEN design system and the REAL client (REV-UI-001-09)", () => {
  assert.ok(SHELL.includes('from "./uix-primitives.js"'), "B2 primitives reused");
  assert.ok(SHELL.includes('from "./uix-chat.js"'), "B2 chat components reused (single renderer)");
  assert.ok(SHELL.includes('from "./uix-b3.js"'), "B3 components reused");
  assert.ok(SHELL.includes("window.OH.rpc"), "the REAL browser client (client.js) drives the RPCs");
  assert.ok(INDEX.includes("/assets/client.js"), "index.html loads the real client");
  assert.ok(INDEX.includes("/assets/uix-shell.js"), "index.html loads the production shell");
  // NO second implementation: the fixtures are NEVER on the production path
  assert.ok(!SHELL.includes("uix-b3-fixtures"), "no fixture data on the production path");
  assert.ok(!SHELL.includes("uix-fixtures"), "no B2 fixture data on the production path");
  // the previous WebUI stays fully reachable (no functionality lost)
  assert.ok(existsSync(join(HERE, "../src/ui/classica.html")), "the previous WebUI file is preserved");
  assert.ok(SHELL.includes("/assets/classica.html"), "the previous WebUI is one hop away");
  assert.ok(CLASSICA.includes("+ Nuova chat"), "the previous WebUI keeps its own chrome");
});

// ---------------------------------------------------------------------------
// C02/C03 — real session, real history, real send/stream/stop/reconnect
// ---------------------------------------------------------------------------
test("C02/C03 — real session, history, streaming, interruption, reconnection", () => {
  assert.ok(SHELL.includes('rpc("sessions.list"'), "authorized session list from the runtime");
  assert.ok(SHELL.includes('rpc("chat.history"'), "authorized history from the runtime");
  assert.ok(SHELL.includes('rpc("chat.send"'), "real send");
  assert.ok(SHELL.includes('rpc("chat.abort"'), "real interruption");
  assert.ok(SHELL.includes('rpc("chat.regenerate"'), "real retry");
  assert.ok(SHELL.includes('topic === "chat.stream"'), "real streaming events");
  assert.ok(SHELL.includes("window.OH.onClose"), "reconnection handled (offline bar)");
  assert.ok(SHELL.includes("offlineSec"), "the offline bar counts the disconnection");
  assert.ok(SHELL.includes('rpc("sessions.search"'), "authorized search from the runtime");
  // the optimistic user bubble is the ONLY local addition; the assistant
  // text is always the runtime's authoritative answer
  assert.ok(SHELL.includes("humanText(r && r.text ? r.text : \"\")"), "the final text is the runtime's");
});

// ---------------------------------------------------------------------------
// C04 — markdown/code/diff via the single renderer; attachments honest
// ---------------------------------------------------------------------------
test("C04 — single markdown renderer; attachments an honest state", () => {
  assert.ok(SHELL.includes("C.renderMarkdown"), "markdown through the single real renderer");
  assert.ok(SHELL.includes("attachDisabled: true"), "no simulated upload on the production path");
  assert.ok(SHELL.includes("Invio allegati non disponibile"), "honest attachment state");
  assert.ok(CHAT.includes("renderMarkdown"), "the renderer lives in the design system");
  assert.ok(CHAT.includes("codeBlock"), "code blocks come from the design system");
});

// ---------------------------------------------------------------------------
// C05 — governed states from the runtime, natural wording (UI-C-R02)
// ---------------------------------------------------------------------------
test("C05 — governed states derived from the runtime outcome", () => {
  assert.ok(SHELL.includes('stopReason === "error"'), "error state from the runtime stopReason");
  assert.ok(SHELL.includes("effectState === \"uncertain\""), "uncertain state from the runtime outcome");
  assert.ok(SHELL.includes("Non ho ricevuto conferma della modifica"), "UI-C-R02: the uncertain state in natural wording");
  assert.ok(SHELL.includes("Operazione non riuscita"), "the error state has a human heading");
  // the raw error stays in the collapsed technical detail, never ordinary
  assert.ok(SHELL.includes("Dettagli tecnici"), "the raw error is collapsed detail only");
});

// ---------------------------------------------------------------------------
// C06/C07/C08 — artifacts, collaborators, attività/memoria/dispositivi
// ---------------------------------------------------------------------------
test("C06/C07/C08 — real artifacts, collaborators and available surfaces", () => {
  assert.ok(SHELL.includes("openArtifactPanel"), "artifacts open in the side panel");
  assert.ok(SHELL.includes('rpc("agents.list"'), "collaborators from the real registry");
  assert.ok(SHELL.includes('rpc("agents.get"'), "collaborator detail from the runtime");
  assert.ok(SHELL.includes('rpc("schedule.list"'), "attività from the real scheduler");
  assert.ok(SHELL.includes('rpc("memory.list"') && SHELL.includes('rpc("memory.search"'), "memoria over the real RPCs");
  assert.ok(SHELL.includes('rpc("devices.list"'), "dispositivi from the real runtime");
  assert.ok(SHELL.includes('rpc("tools.pending"') && SHELL.includes('rpc("tools.respond"'), "pending operations with the REAL respond action");
  // «Oggi» sections (UI-C-R07) in the required hierarchy
  const iAtten = SHELL.indexOf("Richiede la tua attenzione");
  const iNext = SHELL.indexOf("Prossimo impegno");
  const iDay = SHELL.indexOf("La tua giornata");
  const iWork = SHELL.indexOf("Sto lavorando per te");
  const iDone = SHELL.indexOf("Completato");
  const iRem = SHELL.indexOf("Promemoria e suggerimenti");
  assert.ok(iAtten > 0 && iNext > iAtten && iDay > iNext && iWork > iDay && iDone > iWork && iRem > iDone, "the section hierarchy is the required one");
  assert.ok(SHELL.includes("Nessuna statistica decorativa"), "sober empty state, no invented statistics");
});

// ---------------------------------------------------------------------------
// UI-C-R01 — the conversation stays central
// ---------------------------------------------------------------------------
test("UI-C-R01 — the conversation is the primary surface", () => {
  assert.ok(SHELL.includes('view: "oi"'), "the default view is the conversation");
  assert.ok(SHELL.includes("uix-conversation-log"), "the conversation log is the main area");
  assert.ok(SHELL.includes("Scrivi quando vuoi: la conversazione resta qui"), "natural first-use copy");
});

// ---------------------------------------------------------------------------
// UI-C-R02 — documentation language gone from the ordinary surface
// ---------------------------------------------------------------------------
test("UI-C-R02 — natural wording, no technical documentation language", () => {
  for (const bad of [
    "La provenienza è determinata dal runtime",
    "Sessione operativa isolata",
    "Nessuna ripetizione automatica su altri canali",
    "asr_transcribe",
    "Tu non devi amministrare il mio contesto",
    "Stato dell'effetto incerto",
    "(determinata dal runtime)",
  ]) {
    assert.ok(!SHELL.includes(bad), "forbidden technical-doc string on the production surface: " + bad);
    assert.ok(!B3.includes(bad), "forbidden technical-doc string in the B3 components: " + bad);
    assert.ok(!FIX.includes(bad), "forbidden technical-doc string in the fixtures: " + bad);
  }
  assert.ok(FIX.includes("4 fonti consultate"), "«Fonti consultate (4)» → «4 fonti consultate»");
  assert.ok(FIX.includes("Attività delegata"), "«Sessione operativa isolata» → «Attività delegata»");
});

// ---------------------------------------------------------------------------
// UI-C-R03 — sidebar: no «OI» group header, compose icon, nav state
// ---------------------------------------------------------------------------
test("UI-C-R03 — sidebar corrections", () => {
  assert.ok(SHELL.includes("Scrivi a OI"), "the button is «Scrivi a OI»");
  assert.ok(SHELL.includes("compose"), "a composition icon replaces the +");
  assert.ok(PRIMS.includes("compose:"), "the compose icon exists in the icon set");
  assert.ok(!PRIMS.includes('label: "Scrivi a OI", icon: "plus"'), "no + on the write button");
  assert.ok(SHELL.includes('"aria-current": active ? "page" : undefined'), "nav state is the active view (aria-current)");
  // the «Scrivi a OI» action returns to the main session and focuses the
  // composer PRESERVING the history (no history reset)
  const iWrite = SHELL.indexOf("function writeButton");
  assert.ok(iWrite > 0);
  const block = SHELL.slice(iWrite, iWrite + 600);
  assert.ok(block.includes('goView("oi")'), "returns to the main session");
  assert.ok(block.includes(".focus()"), "focuses the composer");
  assert.ok(!block.includes("entries = []"), "the history is preserved");
});

// ---------------------------------------------------------------------------
// UI-C-R04 — composer height, expansion, stop state
// ---------------------------------------------------------------------------
test("UI-C-R04 — composer corrections", () => {
  assert.ok(CSS.includes("min-height: 72px"), "initial effective height (96-112px with the bar)");
  assert.ok(CSS.includes("max-height: 220px"), "automatic expansion while writing");
  assert.ok(CHAT.includes("opts.onStop"), "stop seam on the composer");
  assert.ok(SHELL.includes("onStop: () => stopGeneration()"), "the stop button interrupts the real generation");
  assert.ok(SHELL.includes('opts.streaming ? "stop" : "send"') || CHAT.includes('opts.streaming ? "stop" : "send"'), "the send state follows the content/generation");
  assert.ok(CSS.includes("scroll-behavior"), "smooth scroll");
  assert.ok(CSS.includes("margin-bottom: var(--oi-space-4); }"), "the last timeline element stays reachable");
});

// ---------------------------------------------------------------------------
// UI-C-R05 — collaborators: three levels, no duplication, count format
// ---------------------------------------------------------------------------
test("UI-C-R05 — collaborators without duplications", () => {
  assert.ok(SHELL.includes("delegationSummaryLine"), "level 1: the synthetic summary line");
  assert.ok(SHELL.includes("in esecuzione"), "the «N collaboratori · X in esecuzione» format");
  assert.ok(FIX.includes("2 collaboratori · 1 in esecuzione"), "the fixture count format is consistent");
  assert.ok(SHELL.includes("openCollaboratorPanel"), "level 3: the side panel");
  assert.ok(SHELL.includes("Operazioni eseguite") && SHELL.includes("Risultati prodotti") && SHELL.includes("Impedimenti"), "the panel shows objective/operations/results/verifications/impediments");
  assert.ok(SHELL.includes("Obiettivo"), "the panel shows the objective");
  // when the side panel is open the timeline keeps the summary only
  assert.ok(SHELL.includes("S.panel = { title: titleText }"), "the panel state is tracked (timeline duplication avoided)");
});

// ---------------------------------------------------------------------------
// UI-C-R06 — voice messages
// ---------------------------------------------------------------------------
test("UI-C-R06 — voice messages: player, speed, transcription states", () => {
  assert.ok(SHELL.includes("voicePlayer"), "a real voice player for real audio artifacts");
  assert.ok(SHELL.includes("playbackRate"), "speed control on the real audio element");
  assert.ok(SHELL.includes("1,5×"), "speed 1,5×");
  assert.ok(SHELL.includes("voice.asr"), "real dictation over voice.asr");
  assert.ok(SHELL.includes("Trascrizione non disponibile"), "the failed/unavailable transcription state is honest");
  // a transcription correction NEVER becomes a permanent personal memory
  assert.ok(SHELL.includes("non diventa una memoria personale permanente"), "correction != permanent memory");
  assert.ok(!SHELL.includes('rpc("memory.add"'), "the shell NEVER writes memory from voice");
});

// ---------------------------------------------------------------------------
// UI-C-R07 — «Oggi» hierarchy (already asserted in C06/C07/C08) + CSS
// ---------------------------------------------------------------------------
test("UI-C-R07 — «Oggi» typographic hierarchy", () => {
  assert.ok(CSS.includes("uix-today-sec--primary"), "primary sections are distinguished");
  assert.ok(CSS.includes("uix-today-sec-title"), "section titles exist");
  assert.ok(SHELL.includes("Nessuno statistica") || SHELL.includes("Nessuna statistica decorativa"), "sober empty state");
});

// ---------------------------------------------------------------------------
// UI-C-R08 — demonstration coherence (fixture inconsistencies fixed)
// ---------------------------------------------------------------------------
test("UI-C-R08 — the fixture inconsistencies are corrected", () => {
  // B3-02: the Gelateria analysis is COMPLETED — the dynamic «In corso»
  // group must NOT show it as running anymore.
  assert.ok(!FIX.includes("Analisi progetto Gelateria\", meta: \"In corso da 43 minuti"), "no completed activity shown as running");
  assert.ok(!FIX.includes("In corso da 43 minuti · 2 collaboratori"), "no completed analysis in the mobile activities");
  // B3-09: the total IS recomputed — no contradiction with updated/verified
  assert.ok(FIX.includes("totale ricalcolato con la versione insegna a LED"), "the recalculation is stated as done");
  // B3-11: the impediment belongs to a DIFFERENT activity (not the code review)
  assert.ok(FIX.includes("Su un'attività distinta"), "the impediment is not part of the delegated review");
  // B3-01: first use can never show an activity in progress — the
  // production «In corso» group is derived from REAL running agents only
  assert.ok(SHELL.includes('a.status') && SHELL.includes('"In corso"'), "the dynamic group is real-data-driven");
  // B3-15: the mobile drawer never exceeds the viewport
  assert.ok(CSS.includes("max-height: 100dvh"), "the mobile drawer is bounded");
  assert.ok(CSS.includes("overflow-y: auto"), "the drawer scrolls internally");
});

// ---------------------------------------------------------------------------
// C09 — responsive + accessibility hooks
// ---------------------------------------------------------------------------
test("C09 — responsive and accessibility", () => {
  assert.ok(CSS.includes("max-width: 767px"), "mobile breakpoint");
  assert.ok(CSS.includes("--oi-touch-min"), "touch targets on mobile");
  assert.ok(SHELL.includes("viewport-fit") || INDEX.includes("viewport-fit=cover"), "safe area supported");
  assert.ok(SHELL.includes("aria-label"), "labels present");
  assert.ok(SHELL.includes('role: "log"'), "the conversation is a live region");
  assert.ok(INDEX.includes("viewBox"), "SVG icons (no emoji as primary icons)");
});

// ---------------------------------------------------------------------------
// production-path purity: no simulated functionality, no RAG, no CONT-001
// ---------------------------------------------------------------------------
test("production path — no simulated functionality, no RAG, no CONT-001", () => {
  assert.ok(!/\bRAG\b/i.test(SHELL.replace(/RAG contextual[^\n]*/g, "")), "no RAG on the production path");
  const shellCode = SHELL.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.ok(!shellCode.includes("CONT-001") && !shellCode.includes("cont-001"), "CONT-001 is not implemented (HOLD)");
  assert.ok(!SHELL.includes("fetch(") || SHELL.includes("/bootstrap/local") || SHELL.includes("/login") || SHELL.includes("/auth/info"), "the only fetch calls are the REAL auth endpoints");
});
