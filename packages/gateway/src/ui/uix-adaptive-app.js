/* OI-UI-002 — Adaptive Experience prototype (REV-CONT-M01-04).

   ONE progressive interface with THREE presentation presets (default
   depth), NOT walls; every authorized functionality stays reachable
   at any preset (the level is NOT an authorization). Reuses the
   FROZEN B2 design system (uix-primitives.js / uix-chat.js /
   uix-tokens.css / uix-base.css) and the B3 components
   (uix-b3.js / uix-b3.css). Vanilla JS ES module, offline.

   TWO compositional alternatives (design freedom authorized):
   - alt=a «Spazio di relazione» (default): navigation demoted to a
     narrow icon rail, ambient OI presence, adaptive home by time of
     day, advanced functions one palette/search away.
   - alt=b «Banco di lavoro»: slim sidebar (B2 lineage), preset-driven
     content area.
   Switch with ?alt=a|b. Screens UX01..UX15 via ?screen=uxNN.

   All screen content is DECLARED deterministic fixture data (see
   uix-adaptive-fixtures.js) with a discreet «Dati demo» chip.
   ?present=1 hides the dev toolbar (presentation mode, UI-R11). */

import { h, icon, button, oiLogo, input, menu } from "./uix-primitives.js";
import * as C from "./uix-chat.js";
import * as B3 from "./uix-b3.js";
import {
  PRESET_IDS, COMPONENT_IDS, LEVELS, PRESET_DESCRIPTIONS, COMPONENT_LABELS,
  LEVEL_LABELS, defaultPreferences, normalizePreferences, setPreset, setOverride,
  clearOverride, resolveLevel, resolveAll, isDefault, serializePreferences,
  parsePreferences, describePreferences,
} from "./uix-adaptive-prefs.js";
import {
  EVENT_CLASSES, EVENT_FLOORS, DECISION_CRITICAL, decideEventVisibility, strategyFor,
} from "./uix-adaptive-events.js";
import {
  createSetupSession, currentTurn, answer, skipToManual, manualConfiguration,
  DEFAULT_CAPABILITIES,
} from "./uix-adaptive-setup.js";
import {
  B3 as FIX3, UI002_DECLARATION, DEMO_CHIP_LABEL, SAME_OPERATION, EVENT_DEMO,
  ACCOUNT_LINKING, PERSONALIZATION, DIAGNOSTICS, ADAPTIVE_HOME, FIRST_USE_ADAPTIVE,
  UI002_CMP, UI002_C, QUIET_DAY, UI002_DOC_SOURCES, ACTIVITY_STATE, UI002_SHARED,
} from "./uix-adaptive-fixtures.js";

/* ---------------- URL params + persistence ---------------- */
const params = new URLSearchParams(window.location.search);
const paramBool = (k) => params.get(k) === "1" || params.get(k) === "true";
const PREFS_KEY = "uix-adaptive-prefs";

function loadPrefs() {
  try { return parsePreferences(window.localStorage.getItem(PREFS_KEY)); }
  catch { return defaultPreferences(); }
}
function savePrefs(p) {
  try { window.localStorage.setItem(PREFS_KEY, serializePreferences(p)); } catch { /* private mode */ }
}

const app = {
  alt: params.get("alt") === "b" ? "b" : "a",
  screen: params.get("screen") || "ux01",
  prefs: loadPrefs(),
  present: paramBool("present"),
  /* REV-UI-002-04: rendering PULITI per la revisione visiva — niente
     wrapper del prototipo (topbar/rail/dev toolbar), niente intestazioni
     comparative; resta il solo chip discreto «Dati demo» del chrome C/D. */
  clean: paramBool("clean"),
  setup: null, /* lazily created setup session (UX12) */
};

function setPrefs(p) {
  app.prefs = normalizePreferences(p);
  savePrefs(app.prefs);
  render();
}
function goto(screen) {
  app.screen = screen;
  /* UX07/08: il selettore di livello deve corrispondere all'esperienza
     mostrata (coerenza stato/etichetta). */
  if (screen === "ux07") app.prefs = setPreset(app.prefs, "avanzato");
  if (screen === "ux08") app.prefs = setPreset(app.prefs, "sviluppatore");
  render();
}
function toast(t, k) { C.toast(t, k || "info"); }

/* ---------------- nav model ---------------- */
const RAIL_A = [
  { id: "ux02", label: "Conversazione", icon: "sparkle" },
  { id: "ux05", label: "Oggi", icon: "calendar" },
  { id: "ux06", label: "Attività", icon: "list" },
  { id: "ux12", label: "Configurazione guidata", icon: "settings" },
  { id: "ux15", label: "Impostazioni", icon: "shield" },
];
const SIDEBAR_B = [
  { group: "OI", items: [
    { id: "ux02", label: "Conversazione", icon: "sparkle" },
    { id: "ux05", label: "Oggi", icon: "calendar" },
    { id: "ux06", label: "Attività", icon: "list" },
    { id: "ux03", label: "Documenti", icon: "doc" },
  ] },
  { group: "Configurazione", items: [
    { id: "ux12", label: "Guidata", icon: "settings" },
    { id: "ux15", label: "Manuale", icon: "shield" },
  ] },
];
const SCREEN_TITLES = {
  c01: "C01 — Apertura quotidiana",
  c02: "C02 — Documento e autorizzazione",
  c03: "C03 — Lavoro complesso",
  c04: "C04 — Mobile quotidiana",
  d01: "D01 — Apertura quotidiana",
  d02: "D02 — Documento e autorizzazione",
  d03: "D03 — Lavoro complesso",
  d04: "D04 — Mobile quotidiana",
  a01: "Confronto A01 — Apertura quotidiana desktop",
  a02: "Confronto A02 — Conversazione con attività e documento",
  a03: "Confronto A03 — Collaboratori e operazioni espandibili",
  a04: "Confronto A04 — Esperienza quotidiana mobile",
  b01: "Confronto B01 — Apertura quotidiana desktop",
  b02: "Confronto B02 — Conversazione con attività e documento",
  b03: "Confronto B03 — Collaboratori e operazioni espandibili",
  b04: "Confronto B04 — Esperienza quotidiana mobile",
  ux01: "Primo utilizzo — Essenziale",
  ux02: "Conversazione quotidiana — Essenziale",
  ux03: "Documento prodotto da OI",
  ux04: "Autorizzazione comprensibile",
  ux05: "Riepilogo della giornata",
  ux06: "Attività autonome in background",
  ux07: "Esperienza Avanzata",
  ux08: "Esperienza Sviluppatore",
  ux09: "Stessa operazione nei tre livelli",
  ux10: "Collegamento account personale",
  ux11: "Personalizzazione nome/voce/comportamento",
  ux12: "Configurazione assistita",
  ux13: "Essenziale mobile",
  ux14: "Avanzata mobile",
  ux15: "Impostazioni e cambio livello",
};

/* ---------------- shared fragments ---------------- */
function demoChip() {
  return h("span", {
    class: "uix-ad-demo-chip", title: UI002_DECLARATION,
  }, [icon("info", 12), h("span", { text: DEMO_CHIP_LABEL })]);
}

function presetPill() {
  const p = app.prefs.preset;
  return button({
    variant: "secondary", size: "sm",
    label: p.charAt(0).toUpperCase() + p.slice(1),
    icon: "eye",
    tooltip: "Livello di presentazione (non è un'autorizzazione) — apri la palette dei comandi",
    onClick: openPalette,
  });
}

function oiPresence() {
  return h("div", { class: "uix-ad-presence", title: "OI è presente: lo stato operativo è visibile in modo discreto." }, [
    oiLogo(26, { label: CMP.assistant.name }),
    h("span", { class: "uix-ad-presence-ring", "aria-hidden": "true" }),
  ]);
}

/* ---------------- command palette ---------------- */
let paletteEl = null;
function paletteItems() {
  const items = [];
  for (const [id, title] of Object.entries(SCREEN_TITLES)) {
    items.push({ label: title, icon: "chevronright", hint: id.toUpperCase(), onClick: () => { closePalette(); goto(id); } });
  }
  for (const pid of PRESET_IDS) {
    items.push({
      label: "Livello: " + pid, icon: "eye",
      onClick: () => { closePalette(); setPrefs(setPreset(app.prefs, pid)); toast("Livello «" + pid + "» applicato.", "ok"); },
    });
  }
  items.push({ label: "Alternativa compositiva: Spazio di relazione (A)", icon: "sidebar", onClick: () => { closePalette(); app.alt = "a"; render(); } });
  items.push({ label: "Alternativa compositiva: Banco di lavoro (B)", icon: "sidebar", onClick: () => { closePalette(); app.alt = "b"; render(); } });
  return items;
}
function openPalette() {
  if (paletteEl) { closePalette(); return; }
  const query = input({ placeholder: "Cerca schermate, livello, impostazioni…", "aria-label": "Ricerca comandi" });
  const list = h("div", { class: "uix-ad-palette-list", role: "listbox" });
  const draw = () => {
    const q = query.value.trim().toLowerCase();
    list.innerHTML = "";
    const items = paletteItems().filter((it) => !q || it.label.toLowerCase().includes(q) || (it.hint || "").toLowerCase().includes(q));
    if (!items.length) list.appendChild(h("div", { class: "uix-ad-palette-empty", text: "Nessun risultato." }));
    for (const it of items) {
      list.appendChild(h("button", {
        type: "button", class: "uix-ad-palette-item", role: "option",
        onclick: it.onClick,
      }, [icon(it.icon, 15), h("span", { text: it.label }), it.hint ? h("span", { class: "uix-ad-palette-hint", text: it.hint }) : null]));
    }
  };
  query.addEventListener("input", draw);
  query.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { list.querySelector(".uix-ad-palette-item")?.click(); }
    if (e.key === "Escape") { closePalette(); }
  });
  draw();
  paletteEl = h("div", { class: "uix-ad-palette-backdrop", role: "presentation" }, [
    h("div", { class: "uix-ad-palette", role: "dialog", "aria-modal": "true", "aria-label": "Palette dei comandi" }, [
      h("div", { class: "uix-ad-palette-head" }, [icon("search", 16), query]),
      list,
      h("div", { class: "uix-ad-palette-foot", text: "Ctrl/Cmd+K per aprire · Esc per chiudere · ogni funzionalità autorizzata resta raggiungibile da qui." }),
    ]),
  ]);
  paletteEl.addEventListener("click", (e) => { if (e.target === paletteEl) closePalette(); });
  document.body.appendChild(paletteEl);
  requestAnimationFrame(() => query.focus());
}
function closePalette() { paletteEl?.remove(); paletteEl = null; }
window.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); openPalette(); }
});

/* ---------------- chrome: alt A (Spazio di relazione) ---------------- */
function chromeA(content) {
  const rail = h("nav", { class: "uix-ad-rail", "aria-label": "Navigazione principale" }, [
    h("div", { class: "uix-ad-rail-top" }, [oiPresence(),
      button({ variant: "ghost", size: "sm", iconOnly: true, icon: "search", tooltip: "Cerca e comandi (Ctrl+K)", onClick: openPalette }),
    ]),
    h("div", { class: "uix-ad-rail-items" }, RAIL_A.map((it) => h("button", {
      type: "button", class: "uix-ad-rail-item" + (app.screen === it.id ? " uix-ad-active" : ""),
      "aria-current": app.screen === it.id ? "page" : null,
      title: it.label, "aria-label": it.label,
      onclick: () => goto(it.id),
    }, [icon(it.icon, 19)]))),
    h("div", { class: "uix-ad-rail-bottom" }, [button({
      variant: "secondary", size: "sm", iconOnly: true, icon: "eye",
      tooltip: "Livello: " + app.prefs.preset + " — apri la palette dei comandi",
      onClick: openPalette,
    })]),
  ]);
  const top = h("header", { class: "uix-ad-topbar" }, [
    h("div", { class: "uix-ad-topbar-title" }, [
      h("h1", { text: SCREEN_TITLES[app.screen] || "OI" }),
      demoChip(),
    ]),
    h("div", { class: "uix-ad-topbar-actions" }, [presetPill()]),
  ]);
  const mobileNav = h("nav", { class: "uix-ad-mobile-nav", "aria-label": "Navigazione" }, RAIL_A.slice(0, 4).map((it) => h("button", {
    type: "button", class: "uix-ad-mobile-item" + (app.screen === it.id ? " uix-ad-active" : ""),
    "aria-current": app.screen === it.id ? "page" : null,
    onclick: () => goto(it.id),
  }, [icon(it.icon, 20), h("span", { text: it.label.split(" ")[0] })])));
  return h("div", { class: "uix-ad-shell uix-ad-shell--a" }, [rail, h("div", { class: "uix-ad-main" }, [top, h("main", { class: "uix-ad-content" }, [content]), mobileNav])]);
}

/* ---------------- chrome: alt B (Banco di lavoro) ---------------- */
function chromeB(content) {
  const sidebar = h("aside", { class: "uix-ad-sidebar", "aria-label": "Navigazione" }, [
    h("div", { class: "uix-ad-sidebar-head" }, [oiPresence(), h("span", { class: "uix-ad-sidebar-name", text: CMP.assistant.name })]),
    ...SIDEBAR_B.map((g) => h("div", { class: "uix-ad-side-group" }, [
      h("div", { class: "uix-ad-side-group-label", text: g.group }),
      ...g.items.map((it) => h("button", {
        type: "button", class: "uix-ad-side-item" + (app.screen === it.id ? " uix-ad-active" : ""),
        "aria-current": app.screen === it.id ? "page" : null,
        onclick: () => goto(it.id),
      }, [icon(it.icon, 17), h("span", { text: it.label })])),
    ])),
    h("div", { class: "uix-ad-sidebar-bottom" }, [presetPill(), demoChip()]),
  ]);
  const top = h("header", { class: "uix-ad-topbar" }, [
    h("div", { class: "uix-ad-topbar-title" }, [
      h("h1", { text: SCREEN_TITLES[app.screen] || "OI" }),
      button({ variant: "ghost", size: "sm", iconOnly: true, icon: "search", tooltip: "Cerca e comandi (Ctrl+K)", onClick: openPalette }),
      demoChip(),
    ]),
  ]);
  return h("div", { class: "uix-ad-shell uix-ad-shell--b" }, [sidebar, h("div", { class: "uix-ad-main" }, [top, h("main", { class: "uix-ad-content" }, [content])])]);
}

/* ---------------- screen helpers ---------------- */
function screenShell(title, note, bodyNodes) {
  const head = h("div", { class: "uix-ad-screen-head" }, [
    title ? h("h2", { text: title }) : null,
    note ? h("p", { class: "uix-ad-screen-note", text: note }) : null,
  ]);
  return h("div", { class: "uix-ad-screen" }, [head, ...bodyNodes]);
}

function levelChip(level) {
  return h("span", { class: "uix-ad-level-chip uix-ad-level-chip--" + level, text: LEVEL_LABELS[level] || level });
}

/* Compact event line used by UX02/UX09 (ordinary success, compact). */
function compactEventLine(text, onExpand) {
  return h("div", { class: "uix-ad-compact-event" }, [
    h("span", { class: "uix-st-ok" }, [icon("check", 14)]),
    h("span", { class: "uix-ad-compact-text", text }),
    h("span", { class: "uix-spacer" }),
    button({ variant: "ghost", size: "sm", label: "Mostra dettagli", onClick: onExpand }),
  ]);
}

/* ---------------- UX01 — first use, Essenziale ---------------- */
function screenUX01() {
  /* Onboarding: si inizia SUBITO a parlare con OI. La configurazione
     assistita resta facoltativa (un tap), senza testo esplicativo. */
  return screenShell("Ciao, sono OI.", null, [
    C.composer({
      placeholder: "Scrivi o parla…",
      onMic: () => toast("Voce: demo.", "info"),
      onSend: (v) => toast("Messaggio demo: «" + v.slice(0, 40) + "».", "info"),
      attachDisabled: true,
    }),
    h("div", { class: "uix-ad-actions-row" }, [
      button({ variant: "secondary", size: "sm", label: "Configurazione facoltativa", icon: "settings", onClick: () => goto("ux12") }),
      button({ variant: "ghost", size: "sm", label: "Impostazioni", icon: "shield", onClick: () => goto("ux15") }),
    ]),
  ]);
}

/* ---------------- UX02 — everyday conversation, Essenziale --------- */
function conversationBody(opts = {}) {
  const lvlOps = resolveLevel(app.prefs, "operations");
  const lvlSrc = resolveLevel(app.prefs, "sources");
  const today = FIX3.TIMELINE_DAYS.days[FIX3.TIMELINE_DAYS.days.length - 1];
  const items = [
    { kind: "sep", sep: "Oggi" },
    { kind: "event", text: "Analisi delle dipendenze completata durante la notte", time: "06:41", state: "verified", detail: "0 anomalie critiche · 2 avvisi minori" },
    { kind: "user", text: "Perfetto. Allora prepariamo la giornata." },
    { kind: "oi", text: "Certamente. Oggi hai tre impegni e il preventivo della Gelateria pronto: manca il tuo ok per l'invio." },
  ];
  const timeline = B3.unifiedTimeline(items, {});
  const steps = [
    { tool: "memory_search", label: "Consulto i ricordi autorizzati", state: "executed" },
    { tool: "read_file", label: "Leggo il documento", state: "executed" },
    { tool: "write_file", label: "Creo o aggiorno il documento", state: "verified" },
  ];
  const activity = C.activityRow({ steps, open: lvlOps === "expanded", headLabel: opts.headLabel });
  const artifact = C.artifactCard({
    name: "Preventivo cliente.md", kind: "markdown", type: "Documento Markdown", size: "2,4 kB",
    verified: "Verificato · riletto dopo la scrittura",
    onOpen: () => toast("Apertura nel pannello laterale: disponibile nel runtime connesso.", "info"),
    onDownload: () => toast("Download: disponibile nel runtime connesso.", "info"),
  });
  const sourcesChip = h("details", { class: "uix-ad-sources" + (lvlSrc !== "compact" ? " uix-open" : ""), open: lvlSrc !== "compact" || undefined }, [
    h("summary", {}, [icon("search", 13), h("span", { text: "Fonti (2)" }), h("span", { class: "uix-chev" }, [icon("chevrondown", 13)])]),
    h("div", { class: "uix-ad-sources-body" }, [
      h("div", { class: "uix-ad-source" }, [icon("doc", 14), h("span", { text: "Preventivo aggiornato il 18 dicembre" })]),
      h("div", { class: "uix-ad-source" }, [icon("folder", 14), h("span", { text: "Nota del progetto Gelateria" })]),
    ]),
  ]);
  const elaboration = lvlSrc === "expanded" || opts.elaboration
    ? C.elaborationSummary({
        duration: "8,4 s", steps,
        goal: "Preparare la giornata a partire dalle attività completate durante la notte.",
        plan: ["Recuperare gli esiti notturni", "Verificare il documento", "Riepilogare gli impegni"],
        results: "Giornata preparata: 3 impegni, 2 risultati verificati, 1 autorizzazione in attesa.",
        verifications: "Documento riletto dopo la scrittura: OK",
      })
    : null;
  return h("div", { class: "uix-ad-conv" }, [
    timeline,
    activity,
    artifact,
    sourcesChip,
    elaboration,
    C.composer({
      placeholder: "Scrivi a " + CMP.assistant.name + "…",
      onSend: (v) => toast("Messaggio demo ricevuto: «" + v.slice(0, 40) + "» — nessun modello è stato chiamato.", "info"),
      attachDisabled: true,
      attachTooltip: "Invio allegati non disponibile in questa anteprima",
    }),
  ]);
}

function screenUX02() {
  return screenShell(null, null, [bBase([conversationBody({})], {})]);
}

/* ---------------- UX03 — document produced by OI -------------------- */
function screenUX03() {
  const rag = FIX3.RAG;
  const lvlSrc = resolveLevel(app.prefs, "sources");
  return screenShell("Documento prodotto da OI", "Il documento è il risultato; le fonti si aprono con un tap e restano verificabili.", [
    bBase([
    C.oiMessage({
      text: "Ho aggiornato il preventivo della Gelateria con la versione insegna a LED: totale EUR 4.870,00. Il documento è verificato: l'ho riletto dopo la scrittura.",
      artifacts: [C.artifactCard({
        name: "Preventivo cliente.md", kind: "markdown", type: "Documento Markdown", size: "2,4 kB",
        verified: "Verificato · riletto dopo la scrittura",
        onOpen: () => toast("Pannello laterale: demo — nel runtime il documento si apre qui.", "info"),
        onDownload: () => toast("Download: disponibile nel runtime connesso.", "info"),
      })],
    }),
    h("details", { class: "uix-ad-preview", open: true }, [
      h("summary", {}, [icon("eye", 14), h("span", { text: "Anteprima del documento" }), h("span", { class: "uix-chev" }, [icon("chevrondown", 13)])]),
      h("div", { class: "uix-ad-preview-body" }, [C.renderMarkdown(
        "# Preventivo Gelateria\n\n- Versione: insegna a LED + bancone in marmo\n- Totale: **EUR 4.870,00**\n- Fatturazione: a milestone, 30% all'accettazione\n- Validità: 30 giorni"
      )]),
    ]),
    B3.ragSources({
      oi: rag.oi, sourcesTitle: rag.sourcesTitle, sources: rag.sources.slice(0, 2),
      actions: rag.actions, summary: null,
    }, { openSources: lvlSrc !== "compact" }),
    ], {}),
  ]);
}

/* ---------------- UX04 — comprehensible authorization --------------- */
function screenUX04() {
  const vis = decideEventVisibility("authorization-request", { level: "compact" });
  return screenShell("Autorizzazione comprensibile", null, [
    bBase([
    C.permissionCard({
      title: "Ordis ha bisogno della tua autorizzazione",
      facts: {
        "Chi": "Ordis — orchestratore governato; Veronica resta la tua assistente",
        "Cosa": "Aggiornare «Preventivo cliente.md»",
        "Perché": "Hai scelto la versione con insegna a LED",
        "Ambito": "Solo quel documento",
        "Durata": "Solo per questa operazione",
      },
      proposal: "Aggiornare il totale a EUR 4.870,00 e aggiungere la nota «versione insegna a LED».",
      proposalTitle: "Proposta",
      actions: [
        { variant: "primary", label: "Autorizza", onClick: () => toast("Autorizzazione concessa (demo).", "ok") },
        { variant: "secondary", label: "Visualizza modifiche", onClick: () => toast("Diff demo: nel runtime si apre il pannello.", "info") },
        { variant: "ghost", label: "Annulla", onClick: () => toast("Operazione annullata: nessun file è stato modificato.", "info") },
      ],
    }),
    h("p", { class: "uix-ad-fineprint", text: "Nessuna selezione automatica: la scelta resta tua. I pulsanti hanno area touch minima di 44 px." }),
    ], { demand: "authorization-request" }),
  ]);
}

/* ---------------- UX05 — day recap (adaptive home) ------------------ */
function momentOfDay() {
  const hNow = new Date().getHours();
  if (hNow < 13) return "morning";
  if (hNow < 18) return "afternoon";
  return "evening";
}
function screenUX05() {
  const moment = ADAPTIVE_HOME[momentOfDay()];
  /* BC01: tutte le rappresentazioni derivano da ACTIVITY_STATE/CMP */
  const byState = (st) => CMP.activities.filter((a) => a.state === st);
  const sections = [
    { id: "gestite", title: "Completate e verificate", items: byState("verified").map((a) => ({ title: a.title, meta: a.meta })) },
    { id: "in-corso", title: "In corso", items: byState("running").map((a) => ({ title: a.title, meta: a.meta })) },
    { id: "in-attesa", title: "In attesa di te", items: byState("authorization").map((a) => ({ title: a.title, meta: a.meta })) },
  ].filter((sec) => sec.items.length);
  const ordered = sections.sort((a, b) => {
    const ia = moment.order.indexOf(a.id), ib = moment.order.indexOf(b.id);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  return screenShell(null, null, [
    bBase([
    h("div", { class: "uix-ad-home-greeting" }, [
      oiLogo(34),
      h("div", {}, [
        h("h2", { class: "uix-ad-home-title", text: moment.greeting + ", Manu." }),
        h("p", { class: "uix-ad-home-lead", text: moment.lead }),
      ]),
    ]),
    B3.todayPage({ sections: ordered, quietNote: null }, { dateLabel: "oggi" }),
    h("p", { class: "uix-ad-fineprint", text: "La home si adatta al momento della giornata e alle attività reali; nessuna statistica decorativa." }),
    ], { quick: false }),
  ]);
}

/* ---------------- UX06 — autonomous background activity ------------- */
function screenUX06() {
  const collab = FIX3.COLLABORATORS;
  const exps = h("div", { class: "uix-ad-deleg-exps" }, collab.expanded.map((d) => B3.delegationExpanded(d)));
  let open = false;
  const toggle = () => {
    open = !open;
    exps.style.display = open ? "" : "none";
    moreBtn.querySelector("span").textContent = open ? "Nascondi attività" : "Mostra attività";
    moreBtn.setAttribute("aria-expanded", String(open));
  };
  const moreBtn = button({ variant: "ghost", size: "sm", label: "Mostra attività", icon: "chevrondown", "aria-expanded": "false", onClick: toggle });
  const deleg = B3.delegationOrdinary({
    text: collab.ordinary.text,
    rows: collab.ordinary.rows,
    count: collab.ordinary.count,
  });
  deleg.querySelector(".uix-deleg-meta").appendChild(moreBtn);
  exps.style.display = "none";
  return screenShell("Attività autonome in background", "Le attività continuative restano visibili in modo comprimibile; ogni elemento resta raggiungibile.", [
    bBase([
    B3.persistentActivity({
      title: "Analisi delle dipendenze — completata durante la notte",
      meta: "06:41 · 0 anomalie critiche · report verificato",
      more: "Apri il report",
      onMore: () => toast("Report: demo — nel runtime si apre il documento.", "info"),
    }),
    B3.whileYouWereAway({
      title: "Mentre eri via",
      items: CMP.activities.filter((a) => a.state === "verified").map((a) => ({ text: a.title, time: a.meta, state: a.state })),
      quietNote: null,
    }),
    deleg,
    exps,
    ], {}),
  ]);
}

/* ---------------- UX07 — advanced experience ------------------------ */
function screenUX07() {
  const rag = FIX3.RAG;
  return screenShell(null, null, [
    bBase([
    h("div", { class: "uix-ad-preset-banner" }, [
      icon("eye", 14),
      h("span", { text: "Livello Avanzato: risultato, fonti, operazioni e stati rilevanti visibili nel flusso." }),
    ]),
    C.userMessage(rag.user),
    C.oiMessage({
      text: rag.oi,
      elaboration: C.elaborationSummary({
        duration: "6,2 s",
        goal: "Recuperare il contesto del progetto Gelateria e rispondere con le fonti verificabili.",
        plan: ["Cercare nelle conversazioni precedenti", "Verificare il documento aggiornato", "Sintetizzare lo stato"],
        steps: [
          { tool: "memory_search", label: "Consulto i ricordi autorizzati", state: "executed" },
          { tool: "obsidian_search", label: "Cerco nelle note", state: "executed" },
          { tool: "read_file", label: "Leggo il documento", state: "verified" },
        ],
        results: "Contesto recuperato: quantità definitive confermate, totale EUR 4.870,00.",
        verifications: "Documento riletto dopo la scrittura: OK",
      }),
    }),
    B3.ragSources(rag, { openSources: true }),
    conversationBody({ elaboration: false }),
    ], {}),
  ]);
}

/* ---------------- UX08 — developer experience ----------------------- */
function screenUX08() {
  const d = DIAGNOSTICS;
  const facts = h("dl", { class: "uix-ad-dl" }, Object.entries(d.turn).flatMap(([k, v]) => [
    h("dt", { text: k }), h("dd", { text: String(v) }),
  ]));
  const perf = h("dl", { class: "uix-ad-dl" }, Object.entries(d.performance).flatMap(([k, v]) => [
    h("dt", { text: k }), h("dd", { text: String(v) }),
  ]));
  return screenShell(null, null, [
    h("div", { class: "uix-ad-preset-banner" }, [
      icon("shield", 14),
      h("span", { text: "Livello Sviluppatore: dettagli operativi e diagnostica autorizzata." }),
    ]),
    h("div", { class: "uix-ad-diag-grid" }, [
      h("section", { class: "uix-ad-diag-sec" }, [h("h3", { text: "Turno" }), facts]),
      h("section", { class: "uix-ad-diag-sec" }, [h("h3", { text: "Prestazioni" }), perf]),
      /* REV-OI-ID-001-03: Ordis appare QUI (superficie tecnica/diagnostica) */
      h("section", { class: "uix-ad-diag-sec" }, [
        h("h3", { text: "Orchestratore" }),
        h("dl", { class: "uix-ad-dl" }, [
          h("dt", { text: "Identificatore tecnico" }), h("dd", { text: DIAGNOSTICS.orchestrator.technicalId }),
          h("dt", { text: "Responsabilità" }), h("dd", { text: DIAGNOSTICS.orchestrator.role }),
          h("dt", { text: "Identità personale" }), h("dd", { text: CMP.assistant.name + " — relazione Principal–" + CMP.assistant.name }),
        ]),
      ]),
    ]),
    C.codeBlock({
      lang: "ts", filename: "execution-adapter.ts (estratto demo)",
      code: "const outcome = forcedOutcome ?? classifyOutcome(content);\n// effectState: \"verified\" | \"partial\" | \"uncertain\" | \"failed\"\nif (outcome.effectState === \"uncertain\") {\n  loop.markUncertain(outcome.executionId);\n}",
    }),
    C.activityRow({
      open: true,
      steps: [
        { tool: "memory_search", label: "Consulto i ricordi autorizzati", state: "executed", details: { l2: { latencyMs: "310", hit: "2" }, l3: "memory_search → 2 risultati autorizzati (fixture)" } },
        { tool: "write_file", label: "Creo o aggiorno il documento", state: "verified", details: { l2: { bytes: "2450", verified: "true" }, l3: "write_file → outcome=verified, riletto dopo la scrittura" } },
      ],
    }),
    h("ul", { class: "uix-ad-notes" }, d.notes.map((n) => h("li", { text: n }))),
  ]);
}

/* ---------------- UX09 — same operation at three levels -------------- */
function levelPanel(presetId, presetKey, node) {
  return h("section", { class: "uix-ad-level-panel" }, [
    h("div", { class: "uix-ad-level-panel-head" }, [
      h("h3", { text: presetId }),
      levelChip(resolveLevel({ preset: presetKey }, "operations")),
    ]),
    node,
  ]);
}
function screenUX09() {
  const so = SAME_OPERATION;
  /* BC01: la STESSA operazione (stessi conteggi) nei tre livelli */
  const ops = CMP.operations;
  const verifiedCount = ops.filter((o) => o.state === "verified").length;
  const ess = h("div", {}, [
    compactEventLine(ops.length + " operazioni completate · " + verifiedCount + " verificate", () => toast("Livello Essenziale: un tap apre i dettagli, senza perdere il risultato.", "info")),
  ]);
  const av = h("div", {}, [
    C.activityRow({ steps: ops, open: true }),
    h("div", { class: "uix-ad-sources-body uix-open" }, UI002_DOC_SOURCES.slice(0, 2).map((s) => h("div", { class: "uix-ad-source" }, [icon(s.icon, 14), h("span", { text: s.title })]))),
  ]);
  const dev = h("div", {}, [
    C.activityRow({ open: true, steps: ops }),
    h("p", { class: "uix-ad-fineprint uix-mono", text: ops.length + " operazioni · " + verifiedCount + " verificate · outcome=verified" }),
  ]);
  /* event-class matrix: floors are enforced, preferences cannot suppress */
  const matrix = h("div", { class: "uix-ad-matrix" }, EVENT_CLASSES.map((cls) => {
    const vis = decideEventVisibility(cls, { level: "compact" });
    const demo = EVENT_DEMO[cls];
    return h("div", { class: "uix-ad-matrix-row" + (DECISION_CRITICAL.includes(cls) ? " uix-ad-matrix-row--critical" : "") }, [
      h("div", { class: "uix-ad-matrix-cls", text: cls }),
      h("div", { class: "uix-ad-matrix-floor" }, [h("span", { class: "uix-ad-floor", text: vis.floor }), DECISION_CRITICAL.includes(cls) ? h("span", { class: "uix-ad-lock", title: "Le preferenze estetiche non possono sopprimere questa informazione." }, [icon("shield", 12), h("span", { text: "non sopprimibile" })]) : null]),
      h("div", { class: "uix-ad-matrix-sample", text: demo.sample + (demo.missing ? " · mancante: " + demo.missing : "") }),
      h("div", { class: "uix-ad-matrix-strategy uix-mono", text: strategyFor(cls) }),
    ]);
  }));
  return screenShell("Stessa operazione nei tre livelli", "L'operazione e il suo esito sono IDENTICI: cambia solo la profondità della presentazione. Il livello non è un'autorizzazione.", [
    h("div", { class: "uix-ad-level-grid" }, [
      levelPanel("Essenziale", "essenziale", ess),
      levelPanel("Avanzato", "avanzato", av),
      levelPanel("Sviluppatore", "sviluppatore", dev),
    ]),
    h("h3", { class: "uix-ad-matrix-title", text: "Espansione contestuale: le sette classi di evento" }),
    matrix,
    h("p", { class: "uix-ad-fineprint", text: "Le classi critiche (autorizzazione, effetto incerto, risultato parziale, errore recuperato, errore bloccante) mantengono il loro minimo a ogni preset: le preferenze estetiche possono solo aggiungere dettaglio." }),
  ]);
}

/* ---------------- UX10 — personal account linking ------------------- */
function screenUX10() {
  const a = ACCOUNT_LINKING;
  const stateLabel = { available: "Disponibile", configurable: "Da configurare", authorization: "Richiede autorizzazione", unavailable: "Temporaneamente indisponibile" };
  return screenShell(a.title, null, [
    h("p", { class: "uix-ad-lead", text: a.lead }),
    h("div", { class: "uix-ad-steps" }, a.steps.map((s, i) => h("div", { class: "uix-ad-step" }, [
      h("span", { class: "uix-ad-step-n", text: String(i + 1) }), h("span", { text: s }),
    ]))),
    h("div", { class: "uix-ad-cards" }, a.accounts.map((acc) => h("div", { class: "uix-ad-card uix-ad-card--static" }, [
      h("div", { class: "uix-ad-card-head" }, [
        h("span", { class: "uix-ad-card-title", text: acc.label }),
        h("span", { class: "uix-badge uix-badge--" + (acc.state === "available" ? "ok" : acc.state === "authorization" ? "warn" : "muted"), text: stateLabel[acc.state] }),
      ]),
      h("p", { class: "uix-ad-card-desc", text: acc.desc }),
      acc.state === "available"
        ? button({ variant: "secondary", size: "sm", label: "Collega", onClick: () => toast("Collegamento demo: nel runtime la verifica dell'identità è reale.", "info") })
        : button({ variant: "ghost", size: "sm", label: "Configura", disabled: acc.state === "unavailable", onClick: () => toast("Configurazione guidata: disponibile in UX12.", "info") }),
    ]))),
    h("p", { class: "uix-ad-fineprint", text: a.note }),
  ]);
}

/* ---------------- UX11 — name / voice / behavior -------------------- */
function screenUX11() {
  const p = PERSONALIZATION;
  const nameInput = input({ value: p.name.value, placeholder: "Come vuoi che Veronica ti chiami", "aria-label": "Il tuo nome" });
  const preview = h("p", { class: "uix-ad-preview-line" });
  const updatePreview = () => {
    const name = nameInput.value.trim() || "…";
    const chan = channelSel;
    const sty = styleSel;
    preview.textContent = "Anteprima: «Ciao " + name + ", " + (chan === "voice" ? "ti rispondo a voce" : "ti rispondo per testo") + " — stile " + sty + ".";
  };
  let channelSel = "text";
  let styleSel = "sintetico";
  const channelCards = h("div", { class: "uix-ad-option-row" }, p.channel.options.map((o) => h("button", {
    type: "button", class: "uix-ad-option" + (o.id === channelSel ? " uix-ad-option--on" : ""),
    onclick: () => {
      channelSel = o.id;
      channelCards.querySelectorAll(".uix-ad-option").forEach((n) => n.classList.remove("uix-ad-option--on"));
      /* mark by index */
      const idx = p.channel.options.indexOf(o);
      channelCards.children[idx].classList.add("uix-ad-option--on");
      if (o.state !== "available") toast(o.note || "Capacità da configurare: scelta onestamente segnalata.", "info");
      updatePreview();
    },
  }, [
    h("span", { class: "uix-ad-option-label", text: o.label }),
    h("span", { class: "uix-badge uix-badge--" + (o.state === "available" ? "ok" : "muted"), text: o.state === "available" ? "Disponibile" : "Da configurare" }),
  ])));
  const styleCards = h("div", { class: "uix-ad-option-row" }, p.behavior.options.map((o) => h("button", {
    type: "button", class: "uix-ad-option" + (o.id === styleSel ? " uix-ad-option--on" : ""),
    onclick: () => {
      styleSel = o.id;
      styleCards.querySelectorAll(".uix-ad-option").forEach((n) => n.classList.remove("uix-ad-option--on"));
      const idx = p.behavior.options.indexOf(o);
      styleCards.children[idx].classList.add("uix-ad-option--on");
      updatePreview();
    },
  }, [
    h("span", { class: "uix-ad-option-label", text: o.label }),
    h("span", { class: "uix-ad-option-desc", text: o.desc }),
  ])));
  updatePreview();
  return screenShell("Personalizzazione", "Nome, voce e comportamento: le stesse scelte della configurazione assistita, modificabili in ogni momento.", [
    h("div", { class: "uix-ad-field" }, [h("label", { text: "Nome" }), nameInput]),
    h("div", { class: "uix-ad-field" }, [h("div", { class: "uix-ad-field-label", text: "Canale di risposta" }), channelCards]),
    h("div", { class: "uix-ad-field" }, [h("div", { class: "uix-ad-field-label", text: "Comportamento" }), styleCards]),
    preview,
    h("div", { class: "uix-ad-actions-row" }, [
      button({ variant: "primary", label: "Salva preferenze", onClick: () => toast("Preferenze salvate (demo): nome, canale e comportamento aggiornati.", "ok") }),
    ]),
    h("p", { class: "uix-ad-fineprint", text: "Ogni scelta corrisponde a una capacità realmente disponibile: una capacità non disponibile viene segnalata onestamente, mai simulata." }),
  ]);
}

/* ---------------- UX12 — guided configuration -----------------------
   The deterministic state machine (uix-adaptive-setup.js) drives the
   conversation; every choice maps to a real capacity; the expert can
   skip at any step; the applied configuration is confirmed. */
function setupTurnView() {
  if (!app.setup) app.setup = createSetupSession({ capabilities: DEFAULT_CAPABILITIES });
  const st = app.setup;
  if (st.mode === "done") {
    return h("div", { class: "uix-ad-setup-done" }, [
      h("div", { class: "uix-st-okstrong" }, [icon("checkdouble", 22)]),
      h("h3", { text: "Configurazione applicata." }),
      h("ul", {}, st.applied.configuration.map((l) => h("li", { text: l }))),
      h("p", { text: "Ti chiamo «" + st.applied.name + "» · canale: " + (st.applied.channel === "voice" ? "voce" : "testo") + " · stile: " + st.applied.style + "." }),
      h("div", { class: "uix-ad-actions-row" }, [
        button({ variant: "primary", label: "Vai alla conversazione", onClick: () => goto("ux02") }),
        button({ variant: "ghost", label: "Rifai la configurazione", onClick: () => { app.setup = null; render(); } }),
      ]),
    ]);
  }
  if (st.mode === "manual") {
    const man = manualConfiguration();
    return h("div", { class: "uix-ad-setup-manual" }, [
      h("h3", { text: man.title }),
      h("p", { text: man.note }),
      h("div", { class: "uix-ad-cards" }, man.sections.map((sec) => h("div", { class: "uix-ad-card uix-ad-card--static" }, [
        h("div", { class: "uix-ad-card-title", text: sec.title }),
        h("div", { class: "uix-ad-fineprint", text: "Campi: " + sec.fields.join(", ") }),
      ]))),
      h("div", { class: "uix-ad-actions-row" }, [
        button({ variant: "primary", label: "Apri le impostazioni manuali", onClick: () => goto("ux15") }),
        button({ variant: "ghost", label: "Torna alla guidata", onClick: () => { app.setup = createSetupSession({ capabilities: DEFAULT_CAPABILITIES }); render(); } }),
      ]),
    ]);
  }
  const t = currentTurn(st, { capabilities: DEFAULT_CAPABILITIES });
  const choices = h("div", { class: "uix-ad-setup-choices" }, (t.choices || []).map((c) => button({
    variant: c.id === "confirm" ? "primary" : "secondary",
    label: c.label,
    onClick: () => { app.setup = answer(app.setup, { choice: c.id }); render(); },
  })));
  let freeInputEl = null;
  if (t.freeText) {
    freeInputEl = input({ placeholder: "Scrivi qui…", "aria-label": t.question });
    freeInputEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { app.setup = answer(app.setup, { text: freeInputEl.value }); render(); }
    });
  }
  return h("div", { class: "uix-ad-setup" }, [
    h("div", { class: "uix-ad-setup-progress", text: t.progress }),
    C.oiMessage({ text: t.question }),
    t.note ? h("p", { class: "uix-ad-fineprint", text: t.note }) : null,
    st.hint ? h("div", { class: "uix-ad-hint", role: "alert" }, [icon("info", 13), h("span", { text: st.hint })]) : null,
    choices,
    freeInputEl ? h("div", { class: "uix-ad-setup-free" }, [freeInputEl,
      button({ variant: "primary", label: "Conferma", onClick: () => { app.setup = answer(app.setup, { text: freeInputEl.value }); render(); } }),
    ]) : null,
    t.step !== "welcome" && t.step !== "confirm" ? h("div", { class: "uix-ad-setup-skip" }, [
      button({ variant: "ghost", size: "sm", label: "Salta — configurazione manuale", onClick: () => { app.setup = skipToManual(app.setup); render(); } }),
    ]) : null,
  ]);
}
function screenUX12() {
  return screenShell("Configurazione facoltativa", "Puoi rispondere in un minuto o saltare: la configurazione manuale resta completa. Funziona anche senza modello disponibile.", [
    setupTurnView(),
  ]);
}

/* ---------------- phone frame (UX13/UX14 demonstration) ------------- */
function isPhoneViewport() {
  return typeof window.matchMedia === "function" && window.matchMedia("(max-width: 720px)").matches;
}
function phoneFrame(inner, caption) {
  /* on a real phone viewport the composition IS the screen: no frame,
     no duplicate navigation (the frame demonstrates the 390x844 layout
     on desktop). */
  if (isPhoneViewport()) return inner;
  return h("div", { class: "uix-ad-phone-wrap" }, [
    h("div", { class: "uix-ad-phone", role: "img", "aria-label": caption }, [inner]),
    h("p", { class: "uix-ad-fineprint", text: caption }),
  ]);
}

function mobileConversation(opts = {}) {
  const items = [
    { kind: "user", text: "Com'è proceduta l'analisi delle dipendenze?" },
    { kind: "event", text: "Analisi completata — 0 anomalie critiche", time: "06:41", state: "verified" },
    { kind: "oi", text: "Completata durante la notte: 0 anomalie critiche, 2 avvisi minori. Il report è pronto." },
  ];
  const timeline = B3.unifiedTimeline(items, {});
  const activity = C.activityRow({
    steps: [
      { tool: "memory_search", label: "Consulto i ricordi autorizzati", state: "executed" },
      { tool: "write_file", label: "Creo o aggiorno il documento", state: "verified" },
    ],
    open: opts.operationsOpen,
  });
  const sources = opts.sourcesOpen
    ? h("div", { class: "uix-ad-sources-body uix-open" }, [
        h("div", { class: "uix-ad-source" }, [icon("doc", 14), h("span", { text: "Report analisi dipendenze" })]),
        h("div", { class: "uix-ad-source" }, [icon("history", 14), h("span", { text: "Conversazione del 12 dicembre" })]),
      ])
    : null;
  return h("div", { class: "uix-ad-phone-body" }, [
    timeline, activity, sources,
    C.composer({ mobile: true, onSend: () => toast("Messaggio demo: nessun modello chiamato.", "info") }),
  ]);
}

function mobileNav(bottomActive) {
  return h("nav", { class: "uix-ad-phone-nav", "aria-label": "Navigazione mobile" }, [
    button({ variant: "ghost", size: "sm", iconOnly: true, icon: "menu", tooltip: "Menu", onClick: (e) => menu(e.currentTarget, FIX3.MOBILE_NAV.groups.flatMap((g) => g.items.map((it) => ({ label: it.label, icon: it.icon, onClick: () => toast("Sezione demo: " + it.label, "info") }))), { align: "right" }) }),
    h("span", { class: "uix-spacer" }),
    ...FIX3.MOBILE_NAV.bottom.map((b) => button({
      variant: "ghost", size: "sm", iconOnly: true, icon: b.icon,
      tooltip: b.label,
      onClick: () => toast("Sezione demo: " + b.label, "info"),
    })),
  ]);
}

/* ---------------- UX13 — mobile, Essenziale -------------------------- */
function screenUX13() {
  const body = h("div", {}, [
    h("div", { class: "uix-ad-phone-top" }, [oiPresence(), presetPill(), button({ variant: "ghost", size: "sm", iconOnly: true, icon: "search", tooltip: "Cerca e comandi", onClick: openPalette })]),
    mobileConversation({}),
    mobileNav(),
  ]);
  return screenShell("Essenziale mobile", null, [
    phoneFrame(body, "Composizione telefono (390×844) — Essenziale: risultato, messaggio naturale, azioni principali. Composer monoposto 56-72 px, invio 44 px, opzioni secondarie nel menu."),
  ]);
}

/* ---------------- UX14 — mobile, Avanzata ---------------------------- */
function screenUX14() {
  const body = h("div", {}, [
    h("div", { class: "uix-ad-phone-top" }, [oiPresence(), presetPill(), button({ variant: "ghost", size: "sm", iconOnly: true, icon: "search", tooltip: "Cerca e comandi", onClick: openPalette })]),
    mobileConversation({ operationsOpen: true, sourcesOpen: true }),
    mobileNav(),
  ]);
  return screenShell("Avanzata mobile", null, [
    phoneFrame(body, "Composizione telefono (390×844) — Avanzata: anche fonti e operazioni nel flusso; drawer con le sezioni raggruppate (OI / Spazio personale / In corso)."),
  ]);
}

/* ---------------- UX15 — settings and level switching ---------------- */
function screenUX15() {
  const presetCards = h("div", { class: "uix-ad-preset-cards" }, PRESET_IDS.map((pid) => h("button", {
    type: "button", class: "uix-ad-preset-card" + (app.prefs.preset === pid ? " uix-ad-preset-card--on" : ""),
    "aria-pressed": String(app.prefs.preset === pid),
    onclick: () => { setPrefs(setPreset(app.prefs, pid)); toast("Livello «" + pid + "» applicato.", "ok"); },
  }, [
    h("div", { class: "uix-ad-preset-card-title", text: pid }),
    h("p", { text: PRESET_DESCRIPTIONS[pid] }),
  ])));
  const overrideRowFor = (cid) => h("div", { class: "uix-ad-override-row" }, [
    h("div", { class: "uix-ad-override-name", text: COMPONENT_LABELS[cid] }),
    h("div", { class: "uix-ad-override-levels" }, LEVELS.map((lvl) => h("button", {
      type: "button",
      class: "uix-ad-override-btn" + (resolveLevel(app.prefs, cid) === lvl ? " uix-ad-override-btn--on" : ""),
      "aria-pressed": String(resolveLevel(app.prefs, cid) === lvl),
      text: LEVEL_LABELS[lvl],
      onclick: () => setPrefs(setOverride(app.prefs, cid, lvl)),
    }))),
    h("div", { class: "uix-ad-override-actions" }, [
      button({ variant: "ghost", size: "sm", label: "Predefinito del preset", disabled: !app.prefs.overrides[cid], onClick: () => setPrefs(clearOverride(app.prefs, cid)) }),
    ]),
  ]);
  /* granularità conservata, opzioni avanzate raggruppate */
  const overrideGrid = h("div", { class: "uix-ad-override-grid" }, [
    ...["operations", "sources"].map(overrideRowFor),
    h("details", { class: "uix-ad-override-advanced" }, [
      h("summary", {}, [h("span", { text: "Opzioni avanzate" })]),
      ...["code", "collaborators", "diagnostics", "performance"].map(overrideRowFor),
    ]),
  ]);
  const desc = h("ul", { class: "uix-ad-desc" }, describePreferences(app.prefs).map((l) => h("li", { text: l })));
  return screenShell("Impostazioni e cambio livello", null, [
    h("div", { class: "uix-ad-field" }, [h("div", { class: "uix-ad-field-label", text: "Livello di presentazione" }), presetCards]),
    h("div", { class: "uix-ad-field" }, [h("div", { class: "uix-ad-field-label", text: "Override granulari per componente" }), overrideGrid]),
    desc,
    h("div", { class: "uix-ad-actions-row" }, [
      button({ variant: "ghost", label: "Torna al default (Essenziale, senza override)", onClick: () => { setPrefs(defaultPreferences()); toast("Preferenze riportate al default.", "ok"); } }),
    ]),
    h("p", { class: "uix-ad-fineprint", text: "Il livello cambia la profondità dei dettagli, mai le autorizzazioni." }),
  ]);
}



/* =====================================================================
   REV-UI-001-12 — Alternative B «Spazio personale intelligente» come
   BASE delle 15 schermate definitive, con 3 refinement:
   R1 la conversazione resta l'elemento centrale (colonna con maggiore
      peso; area dinamica come pannello compatto companion, espandibile
      solo quando necessario — il concetto «eviene su richiesta di un
      evento» della terza soluzione vive qui come espansione);
   R2 Veronica resta visibilmente presente DURANTE la conversazione:
      indicatore piccolo e persistente vicino al composer, più prominente
      nell'area «Oggi» (testa del companion);
   R3 collaboratori e operazioni distinguibili SENZA conoscenze
      tecniche: riepilogo «2 collaboratori · 1 in esecuzione», dettagli
      accessibili solo quando necessario.
   ===================================================================== */

/* R2: persistent small presence indicator near the composer. */
function presenceStrip(opts = {}) {
  return h("div", { class: "uix-ad-presence-strip", role: "status", "aria-label": "Presenza di " + CMP.assistant.name }, [
    oiLogo(18),
    h("span", { class: "uix-ad-presence-strip-name", text: CMP.assistant.name }),
    h("span", { class: "uix-ad-presence-strip-dot", "aria-hidden": "true" }),
    h("span", { class: "uix-ad-presence-strip-state", text: opts.state || "presente" }),
  ]);
}

/* R3: collaborators as a plain-language summary; details on demand. */
function collabCompact(companionEl) {
  const rowsWrap = h("div", { class: "uix-ad-companion-rows" }, FIX3.COLLABORATORS.ordinary.rows.map((r) => h("div", { class: "uix-ad-companion-item" }, [
    r.state === "running" ? h("span", { class: "uix-spin" }) : h("span", { class: "uix-st-ok" }, [icon("check", 13)]),
    h("span", { text: r.title }),
  ])));
  const toggle = button({
    variant: "ghost", size: "sm", label: "Mostra attività", "aria-expanded": "false",
    onClick: () => {
      const open = companionEl.classList.toggle("uix-open");
      toggle.setAttribute("aria-expanded", String(open));
      toggle.querySelector("span").textContent = open ? "Nascondi attività" : "Mostra attività";
    },
  });
  return h("div", { class: "uix-ad-companion-collab" }, [
    h("div", { class: "uix-ad-companion-collab-sum" }, [
      h("span", { text: "2 collaboratori · 1 in esecuzione" }),
      toggle,
    ]),
    rowsWrap,
  ]);
}

/* R1: compact companion panel («Oggi»), expandable on demand / on event. */
function companionPanel(opts = {}) {
  const demand = opts.demand || null;
  const stateBadge = { running: ["warn", "In esecuzione"], verified: ["ok", "Completata"], authorization: ["warn", "In attesa"] };
  const items = h("div", { class: "uix-ad-companion-sec" }, CMP.activities.map((a) => {
    const [cls, label] = stateBadge[a.state] || ["muted", a.state];
    return h("div", { class: "uix-ad-companion-item" }, [
      h("span", { class: "uix-ad-companion-item-title", text: a.title }),
      h("span", { class: "uix-spacer" }),
      h("span", { class: "uix-badge uix-badge--" + cls, text: label }),
    ]);
  }));
  const demandBlock = demand
    ? h("div", { class: "uix-ad-companion-demand", role: "alert" }, [
        icon(demand === "authorization-request" ? "key" : "question", 14),
        h("span", { text: demand === "authorization-request"
          ? "In attesa della tua autorizzazione: «Preventivo cliente.md». Richiesta da Ordis (orchestratore governato)."
          : "Effetto da verificare: nessuna ripetizione automatica." }),
      ])
    : null;
  const el = h("aside", { class: "uix-ad-companion" + (demand ? " uix-open" : ""), "aria-label": "Oggi" }, [
    /* R2: Veronica MORE prominent here (the «Oggi» area head) */
    h("div", { class: "uix-ad-companion-head" }, [
      oiLogo(24),
      h("div", {}, [
        h("div", { class: "uix-ad-companion-name", text: CMP.assistant.name }),
        h("div", { class: "uix-ad-companion-state", text: CMP.assistant.state }),
      ]),
    ]),
    h("div", { class: "uix-ad-companion-sec" }, [
      h("div", { class: "uix-ad-companion-sec-title", text: "Oggi · " + CMP.day }),
      items,
    ]),
    demandBlock,
    opts.quick !== false ? h("div", { class: "uix-ad-cmp-quick" }, CMP.quick.map((q) => button({
      variant: "ghost", size: "sm", label: q.label, icon: q.icon,
      onClick: () => toast("Accesso rapido demo: " + q.label + ".", "info"),
    }))) : null,
  ]);
  /* appended AFTER construction: collabCompact needs the final element */
  el.appendChild(collabCompact(el));
  return el;
}

/* B-base composition: conversation column heavier, companion compact. */
function bBase(convNodes, opts = {}) {
  const conv = h("div", { class: "uix-ad-bbase-conv" }, convNodes);
  if (opts.companion === false) return h("div", { class: "uix-ad-bbase uix-ad-bbase--solo" }, [conv]);
  return h("div", { class: "uix-ad-bbase" }, [conv, companionPanel(opts)]);
}

/* =====================================================================
   REV-CONT-M01-06 — PRIMO CONFRONTO: due alternative compositive
   realmente differenti, 4 schermate ciascuna, STESSO scenario e STESSI
   dati dimostrativi (UI002_CMP), condizioni equivalenti. Entrambe
   rispettano l'interfaccia unica e i preset di presentazione (il livello
   non è un'autorizzazione).
   ===================================================================== */
const CMP = UI002_CMP;

/* presence header shared by the comparison screens (Veronica identity) */
function cmpPresenceHead(compact) {
  return h("div", { class: "uix-ad-cmp-presence" + (compact ? " uix-ad-cmp-presence--compact" : "") }, [
    oiLogo(compact ? 30 : 40),
    h("div", { class: "uix-ad-cmp-presence-id" }, [
      h("div", { class: "uix-ad-cmp-presence-name", text: CMP.assistant.name }),
      h("div", { class: "uix-ad-cmp-presence-state", text: CMP.assistant.state }),
    ]),
    h("span", { class: "uix-spacer" }),
    presetPill(),
    button({ variant: "ghost", size: "sm", iconOnly: true, icon: "search", tooltip: "Cerca e comandi (Ctrl+K)", onClick: openPalette }),
  ]);
}

/* voice affordance: immediately reachable (A: conversazione dominante) */
function voiceRow() {
  return h("div", { class: "uix-ad-voice-row" }, [
    button({
      variant: "primary", iconOnly: true, icon: "mic",
      tooltip: "Parla con " + CMP.assistant.name + ": la voce è immediatamente raggiungibile",
      onClick: () => toast("Voce: nel runtime connesso la dettatura parte da qui.", "info"),
    }),
    h("span", { class: "uix-ad-voice-hint", text: "oppure dillo: il microfono è sempre qui." }),
  ]);
}

/* discrete contextual chips (A: informazioni contestuali discrete) */
function ctxChips() {
  return h("div", { class: "uix-ad-ctx-chips" }, CMP.chips.map((c) => h("span", { class: "uix-ad-ctx-chip" }, [
    icon(c.icon, 12), h("span", { text: c.label }),
  ])));
}

/* A01 — apertura quotidiana desktop: presenza dominante, conversazione
   dominante, navigazione minimale. */
function screenA01() {
  return h("div", { class: "uix-ad-cmp-a" }, [
    cmpPresenceHead(false),
    h("div", { class: "uix-ad-cmp-conv-dom" }, [
      C.oiMessage({ text: CMP.greeting }),
      ctxChips(),
      voiceRow(),
      C.composer({
        placeholder: "Scrivi a " + CMP.assistant.name + "…",
        onMic: () => toast("Voce: nel runtime connesso la dettatura parte da qui.", "info"),
        onSend: () => toast("Messaggio demo: nessun modello chiamato.", "info"),
        attachDisabled: true,
      }),
    ]),
    h("p", { class: "uix-ad-fineprint", text: CMP.assistant.note }),
  ]);
}

/* A02 — conversazione con attività e documento: risultato e documento
   integrati naturalmente nel dialogo. */
function screenA02() {
  return h("div", { class: "uix-ad-cmp-a" }, [
    cmpPresenceHead(true),
    h("div", { class: "uix-ad-cmp-conv-dom" }, [
      B3.unifiedTimeline([
        { kind: "user", text: "Com'è andata l'analisi? E il preventivo?" },
        { kind: "event", text: "Analisi delle dipendenze completata — 0 anomalie critiche", time: "06:41", state: "verified", detail: "Report riletto dopo la scrittura: OK" },
        { kind: "oi", text: "L'analisi è pulita: zero anomalie critiche. Il preventivo della Gelateria è aggiornato alla versione insegna a LED, totale EUR 4.870,00: è qui sotto, manca solo il tuo ok per l'invio." },
      ], {}),
      C.activityRow({ steps: CMP.operations, open: false }),
      C.artifactCard({
        name: CMP.document.name, kind: "markdown", type: "Documento Markdown", size: "2,4 kB",
        verified: CMP.document.verified,
        onOpen: () => toast("Apertura nel pannello: demo — nel runtime il documento si apre qui.", "info"),
        onDownload: () => toast("Download: disponibile nel runtime connesso.", "info"),
      }),
      cdComposer({ placeholder: "Scrivi a " + CMP.assistant.name + "…", onSend: () => toast("Messaggio demo.", "info"), attachDisabled: true }),
    ]),
  ]);
}

/* A03 — collaboratori e operazioni espandibili: il dialogo menziona i
   collaboratori in linguaggio naturale; i dettagli si aprono da qui. */
function screenA03() {
  const collab = FIX3.COLLABORATORS;
  const exps = h("div", { class: "uix-ad-deleg-exps" }, collab.expanded.map((d) => B3.delegationExpanded(d)));
  let open = false;
  const moreBtn = button({ variant: "ghost", size: "sm", label: "Mostra attività", icon: "chevrondown", "aria-expanded": "false", onClick: () => {
    open = !open;
    exps.style.display = open ? "" : "none";
    moreBtn.querySelector("span").textContent = open ? "Nascondi attività" : "Mostra attività";
    moreBtn.setAttribute("aria-expanded", String(open));
  } });
  const deleg = B3.delegationOrdinary({ text: "Ho affidato la revisione del codice e la verifica delle dipendenze a due collaboratori: la prima sta ancora lavorando, la seconda ha finito.", rows: collab.ordinary.rows, count: collab.ordinary.count });
  deleg.querySelector(".uix-deleg-meta").appendChild(moreBtn);
  exps.style.display = "none";
  return h("div", { class: "uix-ad-cmp-a" }, [
    cmpPresenceHead(true),
    h("div", { class: "uix-ad-cmp-conv-dom" }, [
      C.oiMessage({ text: "Buongiorno. La revisione del codice è in esecuzione da 43 minuti; l'analisi delle dipendenze è completata e verificata. Ti aggiorno quando la revisione finisce." }),
      deleg,
      exps,
      C.activityRow({ steps: CMP.operations, open: true, headLabel: "Operazioni del turno" }),
      cdComposer({ placeholder: "Scrivi a " + CMP.assistant.name + "…", onSend: () => toast("Messaggio demo.", "info"), attachDisabled: true }),
    ]),
  ]);
}

/* A04 — esperienza quotidiana mobile: conversazione dominante, voce
   immediata, navigazione minima. */
function screenA04() {
  return h("div", { class: "uix-ad-cmp-a uix-ad-cmp-a--mobile" }, [
    cmpPresenceHead(true),
    h("div", { class: "uix-ad-cmp-conv-dom" }, [
      C.oiMessage({ text: CMP.greeting }),
      ctxChips(),
      voiceRow(),
      presenceStrip({ state: "presente · 2 attività" }),
      C.composer({ mobile: true, placeholder: "Scrivi a " + CMP.assistant.name + "…", onMic: () => toast("Voce: demo.", "info"), onSend: () => toast("Messaggio demo.", "info") }),
    ]),
    h("nav", { class: "uix-ad-phone-nav", "aria-label": "Navigazione minima" }, [
      button({ variant: "ghost", size: "sm", iconOnly: true, icon: "search", tooltip: "Cerca e comandi", onClick: openPalette }),
      h("span", { class: "uix-spacer" }),
      button({ variant: "ghost", size: "sm", iconOnly: true, icon: "settings", tooltip: "Impostazioni", onClick: () => goto("ux15") }),
    ]),
  ]);
}

/* dynamic area (B: area dinamica per attività e risultati) */
function cmpDynamicArea(opts = {}) {
  const stateBadge = { running: ["warn", "In esecuzione"], verified: ["ok", "Completata"], authorization: ["warn", "In attesa"] };
  const items = h("div", { class: "uix-ad-cmp-dyn-items" }, CMP.activities.map((a) => {
    const [badgeCls, badgeLabel] = stateBadge[a.state] || ["muted", a.state];
    const row = h("button", {
      type: "button", class: "uix-ad-cmp-dyn-item",
      onclick: () => { panelBody.innerHTML = ""; panelBody.appendChild(cmpDetail(a)); },
    }, [
      h("div", { class: "uix-ad-cmp-dyn-item-head" }, [
        h("span", { class: "uix-ad-cmp-dyn-title", text: a.title }),
        h("span", { class: "uix-badge uix-badge--" + badgeCls, text: badgeLabel }),
      ]),
      h("div", { class: "uix-ad-cmp-dyn-meta", text: a.meta }),
    ]);
    return row;
  }));
  const quick = h("div", { class: "uix-ad-cmp-quick" }, CMP.quick.map((q) => button({
    variant: "secondary", size: "sm", label: q.label, icon: q.icon,
    onClick: () => toast("Accesso rapido demo: " + q.label + " — nel runtime apre la sezione.", "info"),
  })));
  const panelBody = h("div", { class: "uix-ad-cmp-panel-body" }, [h("p", { class: "uix-ad-fineprint", text: "Seleziona un'attività per aprirne i dettagli nel pannello contestuale." })]);
  const panel = h("aside", { class: "uix-ad-cmp-panel", "aria-label": "Pannello contestuale" }, [
    h("div", { class: "uix-ad-cmp-panel-title", text: "Pannello contestuale" }),
    panelBody,
  ]);
  return h("div", { class: "uix-ad-cmp-dyn" + (opts.wide ? " uix-ad-cmp-dyn--wide" : "") }, [
    h("div", { class: "uix-ad-cmp-dyn-head" }, [icon("calendar", 15), h("span", { text: "Oggi · " + CMP.day })]),
    quick,
    items,
    panel,
  ]);
}
function cmpDetail(a) {
  if (a.id === "quote") {
    return h("div", {}, [
      h("div", { class: "uix-ad-cmp-detail-title", text: a.title }),
      h("p", { text: a.detail }),
      C.renderMarkdown(CMP.document.body),
    ]);
  }
  return h("div", {}, [
    h("div", { class: "uix-ad-cmp-detail-title", text: a.title }),
    h("p", { text: a.detail }),
  ]);
}

/* B01 — apertura quotidiana desktop: conversazione + area dinamica. */
function screenB01() {
  return h("div", { class: "uix-ad-cmp-b" }, [
    h("div", { class: "uix-ad-cmp-conv" }, [
      cmpPresenceHead(true),
      C.oiMessage({ text: CMP.greeting }),
      voiceRow(),
      cdComposer({ placeholder: "Scrivi a " + CMP.assistant.name + "…", onSend: () => toast("Messaggio demo.", "info"), attachDisabled: true }),
    ]),
    cmpDynamicArea({}),
  ]);
}

/* B02 — conversazione con attività e documento: il pannello contestuale
   porta il documento accanto al dialogo. */
function screenB02() {
  return h("div", { class: "uix-ad-cmp-b" }, [
    h("div", { class: "uix-ad-cmp-conv" }, [
      cmpPresenceHead(true),
      C.userMessage("Mostrami il preventivo e com'è l'analisi."),
      C.oiMessage({ text: "Il preventivo è pronto alla versione insegna a LED: EUR 4.870,00, verificato. L'analisi delle dipendenze è completata: zero anomalie critiche." }),
      cdComposer({ placeholder: "Scrivi a " + CMP.assistant.name + "…", onSend: () => toast("Messaggio demo.", "info"), attachDisabled: true }),
    ]),
    cmpDynamicArea({ wide: true }),
  ]);
}

/* B03 — collaboratori e operazioni espandibili: profondità operativa
   nell'area dinamica, dialogo a sinistra. */
function screenB03() {
  const collab = FIX3.COLLABORATORS;
  const rows = h("div", { class: "uix-ad-cmp-collab-rows" }, collab.ordinary.rows.map((r) => h("div", { class: "uix-ad-cmp-collab-row" }, [
    r.state === "running" ? h("span", { class: "uix-spin" }) : h("span", { class: "uix-st-ok" }, [icon("check", 14)]),
    h("span", { text: r.title }),
    h("span", { class: "uix-spacer" }),
    h("span", { class: "uix-badge uix-badge--" + (r.state === "running" ? "muted" : "ok"), text: r.state === "running" ? "In esecuzione" : "Completato" }),
  ])));
  const ops = h("div", {}, [
    C.activityRow({ steps: CMP.operations, open: true, headLabel: "Operazioni del turno" }),
    h("div", { class: "uix-ad-cmp-collab-detail" }, collab.expanded.map((d) => B3.delegationExpanded(d))),
  ]);
  return h("div", { class: "uix-ad-cmp-b" }, [
    h("div", { class: "uix-ad-cmp-conv" }, [
      cmpPresenceHead(true),
      C.oiMessage({ text: "La revisione del codice è in esecuzione; la verifica delle dipendenze è completata e verificata." }),
      cdComposer({ placeholder: "Scrivi a " + CMP.assistant.name + "…", onSend: () => toast("Messaggio demo.", "info"), attachDisabled: true }),
    ]),
    h("aside", { class: "uix-ad-cmp-dyn", "aria-label": "Area dinamica" }, [
      h("div", { class: "uix-ad-cmp-dyn-head" }, [icon("users", 15), h("span", { text: "Collaboratori" })]),
      rows,
      ops,
    ]),
  ]);
}

/* B04 — esperienza quotidiana mobile: conversazione + area dinamica in
   bottom sheet raggiungibile con un tap. */
function screenB04() {
  const sheet = h("div", { class: "uix-ad-cmp-sheet" }, [cmpDynamicArea({})]);
  const toggle = button({
    variant: "secondary", size: "sm", label: "Oggi e risultati", icon: "calendar",
    onClick: () => {
      const open = sheet.classList.toggle("uix-open");
      toggle.setAttribute("aria-expanded", String(open));
    },
  });
  return h("div", { class: "uix-ad-cmp-b uix-ad-cmp-b--mobile" }, [
    cmpPresenceHead(true),
    h("div", { class: "uix-ad-cmp-conv" }, [
      C.oiMessage({ text: CMP.greeting }),
      voiceRow(),
      presenceStrip({ state: "presente · 2 attività" }),
      C.composer({ mobile: true, placeholder: "Scrivi a " + CMP.assistant.name + "…", onSend: () => toast("Messaggio demo.", "info") }),
    ]),
    sheet,
    h("div", { class: "uix-ad-cmp-sheet-bar" }, [toggle]),
  ]);
}


/* =====================================================================
   REV-UI-002-01 — checkpoint C «Presenza adattiva» (corretto) + D
   (quarta esplorazione libera). Schermate pulite, senza intestazioni
   comparative, dati equivalenti (UI002_CMP + UI002_C).

   CORREZIONI A C:
   1. l'area contestuale compare ANCHE quando l'utente vuole
      approfondire, indipendentemente dai problemi: la tabella
      CONTEXT_BEHAVIOR mappa ogni scenario (conversazione ordinaria →
      dialogo dominante; apertura quotidiana → riepilogo personale e
      prossimi impegni; consultazione documento → pannello contestuale;
      collaboratori attivi → indicatore compatto espandibile; richiesta
      di autorizzazione → evidenza contestuale immediata; effetto
      incerto → stato persistente con azioni appropriate; lavoro
      complesso → pannello operativo mantenibile aperto; attività
      conclusa → risultato persistente e pannello richiudibile).
   2. pannello fissabile (Fixa), ridimensionabile (grip) e chiudibile
      (Chiudi): nessuna scomparsa automatica durante la consultazione,
      nessuno spostamento improvviso del contenuto; il preset influenza
      la profondità iniziale; l'utente mantiene il controllo dello
      spazio di lavoro.
   3. identità visiva UI002-R01: anello di presenza con animazioni
      discrete associate a stati reali (idle / working / authorization /
      uncertain), compatibili con prefers-reduced-motion.
   4. gerarchia UI002-R02: intestazione singola (niente doppia header
      né selettore ripetuto), microfono unico nel composer, navigazione
      etichettata, testi secondari di dimensione/contrasto corretti,
      controlli operazioni coerenti col tema scuro, composer
      proporzionato; nessuna spiegazione propria del prototipo.
   5. naturalezza UI002-R03: Veronica non si presenta ogni mattina;
      parla delle cose che interessano all'utente; l'interfaccia non
      viene mai descritta dentro il dialogo.
   ===================================================================== */

const CD = UI002_C;

/* Tabella comportamento (correzione 1). */
export const CONTEXT_BEHAVIOR = Object.freeze({
  "ordinary-conversation": "dialogue-dominant",
  "daily-opening": "personal-recap-and-schedule",
  "document-consultation": "context-panel",
  "active-collaborators": "compact-expandable-indicator",
  "authorization-request": "immediate-context-evidence",
  "uncertain-effect": "persistent-state-with-actions",
  "complex-work": "operational-panel-maintainable-open",
  "task-completed": "persistent-result-closable-panel",
});

const RING_TEXT = {
  idle: "presente",
  working: "al lavoro su 2 attività",
  authorization: "in attesa della tua autorizzazione",
  uncertain: "verifica in corso",
};

/* UI002-R01: anello di presenza con animazioni discrete su stati reali. */
function presenceRing(state, size) {
  return h("span", {
    class: "uix-ad-ring uix-ad-ring--" + state,
    role: "img",
    "aria-label": "Stato operativo: " + (RING_TEXT[state] || state),
    title: "Stato operativo: " + (RING_TEXT[state] || state),
  }, [
    oiLogo(size || 24),
    h("span", { class: "uix-ad-ring-anim", "aria-hidden": "true" }),
  ]);
}

/* Correzione 2: pannello pin/resize/close, nessuna scomparsa automatica. */
function contextPanel(opts = {}) {
  const width = app.panelWidth || 360;
  const panelTitle = opts.title || "Pannello contestuale";
  const isMobileNow = () => typeof window.matchMedia === "function" && window.matchMedia("(max-width: 720px)").matches;
  const el = h("aside", {
    class: "uix-ad-ctxpanel" + (opts.behavior ? " uix-ad-ctxpanel--" + opts.behavior : ""),
    "aria-label": panelTitle,
    style: "width:" + width + "px;",
  }, [
    h("div", { class: "uix-ad-ctxpanel-head" }, [
      h("span", { class: "uix-ad-ctxpanel-title" }, [icon(opts.icon || "eye", 14), h("span", { text: opts.title || "Oggi" })]),
      h("span", { class: "uix-spacer" }),
      button({
        variant: "ghost", size: "sm", label: app.panelPinned ? "Fixato" : "Fixa",
        "aria-pressed": String(!!app.panelPinned),
        tooltip: "Fissa il pannello: nessuna scomparsa automatica",
        onClick: (e) => {
          app.panelPinned = !app.panelPinned;
          try { window.localStorage.setItem("uix-adaptive-panel-pin", app.panelPinned ? "1" : "0"); } catch { /* private mode */ }
          e.currentTarget.querySelector("span").textContent = app.panelPinned ? "Fixato" : "Fixa";
          e.currentTarget.setAttribute("aria-pressed", String(app.panelPinned));
        },
      }),
      h("span", { class: "uix-ad-ctxpanel-grip", title: "Trascina per ridimensionare il pannello", "aria-hidden": "true" }),
      button({
        variant: "ghost", size: "sm", iconOnly: true, icon: "x",
        tooltip: "Chiudi il pannello (riapribile)",
        onClick: () => setOpen(false),
      }),
    ]),
    h("div", { class: "uix-ad-ctxpanel-body" }, opts.nodes || []),
  ]);
  /* il pulsante trigger è visibile SOLO quando il pannello è chiuso:
     desktop (aperto di default) => nascosto; mobile (foglio chiuso di
     default) => visibile. */
  const reopen = h("button", {
    type: "button", class: "uix-ad-ctxpanel-reopen", hidden: !isMobileNow(),
    text: "Apri il pannello: " + panelTitle,
    onclick: () => setOpen(true),
  });
  /* UI002-BC02: desktop => pannello laterale aperto di default; mobile =>
     FOGLIO SOVRAPPOSTO chiuso di default, aperto dal pulsante dedicato. */
  const wrap = h("div", { class: "uix-ad-ctxpanel-wrap" + (isMobileNow() ? "" : " uix-open") }, [el, reopen]);
  function setOpen(open) {
    wrap.classList.toggle("uix-open", open);
    reopen.hidden = open;
  }
  /* mobile: toccare il fondo (fuori dal foglio) chiude il foglio */
  wrap.addEventListener("click", (e) => { if (e.target === wrap && isMobileNow()) setOpen(false); });
  /* resize: grip drag, clamp 280..560 */
  const grip = el.querySelector(".uix-ad-ctxpanel-grip");
  grip.addEventListener("pointerdown", (ev) => {
    ev.preventDefault();
    const startX = ev.clientX;
    const startW = el.getBoundingClientRect().width;
    const move = (e2) => {
      const w = Math.min(560, Math.max(280, startW + (startX - e2.clientX)));
      el.style.width = w + "px";
      app.panelWidth = w;
      try { window.localStorage.setItem("uix-adaptive-panel-width", String(w)); } catch { /* private mode */ }
    };
    const up = () => { document.removeEventListener("pointermove", move); document.removeEventListener("pointerup", up); };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
  });
  return wrap;
}


/* REV-OI-ID-001-02 — Personal/Shared: chip discreto nello stesso chrome;
   lo spazio condiviso compare solo quando serve (assaggio), senza
   trasformare l'uso ordinario in amministrazione di spazi e permessi. */
function spaceChip() {
  const shared = app.space === "shared";
  return button({
    variant: "ghost", size: "sm",
    icon: shared ? "users" : "shield",
    label: shared ? UI002_SHARED.space : "Personale",
    tooltip: shared
      ? "Spazio «" + UI002_SHARED.space + "»: " + UI002_SHARED.participants.map((p2) => p2.name).join(", ") + " vedono i contenuti di questo spazio. Tocca per tornare alle conversazioni personali."
      : "Spazio personale: solo tu vedi ciò che scrivi qui. Tocca per aprire lo spazio «" + UI002_SHARED.space + "».",
    onClick: () => { app.space = shared ? "personal" : "shared"; render(); },
  });
}
/* UI002-BC03 — la vista condivisa contiene SOLO le informazioni ammesse
   in quello spazio: chi vede cosa, quali contenuti sono condivisi e a
   chi è destinata un'azione. */
function sharedSpaceView() {
  const sh = UI002_SHARED;
  /* UI002-BC07 — l'esperienza principale dello spazio familiare è
     l'ATTIVITÀ CONDIVISA; partecipanti e visibilità restano
     immediatamente consultabili in una riga, senza diventare un
     pannello di amministrazione dei permessi; nessun testo dimostrativo. */
  return h("div", { class: "uix-ad-cd-flow", role: "region", "aria-label": "Spazio " + sh.space }, [
    h("div", { class: "uix-ad-shared-strip" }, [
      icon("users", 14),
      h("span", { class: "uix-ad-shared-strip-title", text: "Spazio «" + sh.space + "»" }),
      h("span", { class: "uix-spacer" }),
      h("span", { class: "uix-ad-shared-strip-count", text: sh.participants.length + " persone" }),
    ]),
    h("div", { class: "uix-ad-ctxpanel-sec" }, [
      h("div", { class: "uix-ad-ctxpanel-sec-title", text: "Attività condivise" }),
      ...sh.sharedActivities.map((a) => h("div", { class: "uix-ad-ctxpanel-item" }, [
        a.state === "verified"
          ? h("span", { class: "uix-st-ok" }, [icon("check", 13)])
          : h("span", { class: "uix-spin" }),
        h("div", {}, [
          h("div", { class: "uix-ad-ctxpanel-item-title", text: a.title }),
          h("div", { class: "uix-ad-ctxpanel-item-meta", text: a.detail }),
        ]),
        h("span", { class: "uix-spacer" }),
        h("span", { class: "uix-badge uix-badge--" + (a.state === "verified" ? "ok" : "warn"), text: a.state === "verified" ? "Completata" : "In corso" }),
      ])),
    ]),
    h("div", { class: "uix-ad-ctx-chips uix-ad-shared-who" }, [
      ...sh.participants.map((p2) => h("span", { class: "uix-ad-ctx-chip", title: p2.name + " — " + p2.role }, [icon("users", 12), h("span", { text: p2.name })])),
      h("span", { class: "uix-ad-shared-who-note", text: sh.visibilityNote }),
    ]),
    cdComposer({
      placeholder: "Scrivi nello spazio " + sh.space + "…",
      onSend: () => toast("Messaggio demo: destinato allo spazio «" + sh.space + "».", "info"),
    }),
  ]);
}

/* UI002-BC03 — aggregazione con provenienza visibile: la conversazione
   personale (spazio personale) può mostrare le info ammesse di uno spazio
   autorizzato, dichiarando sempre da dove vengono. */
function sharedSpaceSection() {
  const sh = UI002_SHARED;
  return h("div", { class: "uix-ad-ctxpanel-sec" }, [
    h("div", { class: "uix-ad-ctxpanel-sec-title", text: "Da «" + sh.space + "» — spazio condiviso autorizzato" }),
    h("div", { class: "uix-ad-ctxpanel-item" }, [
      icon("info", 13),
      h("span", { text: "Questa conversazione è personale (solo tu la vedi). Sono riportate qui le sole informazioni ammesse dello spazio «" + sh.space + "», con la provenienza." }),
    ]),
    h("div", { class: "uix-ad-ctxpanel-item" }, [
      icon("doc", 13),
      h("span", { text: "Documento condiviso: " + sh.sharedDoc.title + " (visibile a: " + sh.sharedDoc.visibleTo + ")" }),
    ]),
    h("div", { class: "uix-ad-ctxpanel-item" }, [
      h("span", { class: "uix-st-ok" }, [icon("check", 13)]),
      h("span", { text: "Delega destinata a " + sh.delegation.to + ": " + sh.delegation.task + " — conclusa e verificata" }),
    ]),
  ]);
}

/* chrome minimale C/D: intestazione singola, un solo controllo preset. */
function chromeMinimal(content, ringState) {
  return h("div", { class: "uix-ad-shell uix-ad-shell--cd" }, [
    h("header", { class: "uix-ad-cd-top" }, [
      presenceRing(ringState, 26),
      h("div", { class: "uix-ad-cd-id" }, [
        h("div", { class: "uix-ad-cd-name", text: CMP.assistant.name }),
        h("div", { class: "uix-ad-cd-state", text: RING_TEXT[ringState] || "" }),
      ]),
      h("span", { class: "uix-spacer" }),
      /* UI002-BC05: i controlli restano un gruppo unico (niente icone
         isolate su seconda riga); su mobile la ricerca è icona-only e il
         pulsante livello è duplicato della palette (nascosto). */
      h("div", { class: "uix-ad-cd-actions" }, [
        spaceChip(),
        demoChip(),
        (() => { const b = button({ variant: "ghost", size: "sm", icon: "search", label: "Cerca e comandi", tooltip: "Cerca schermate, livello, impostazioni (Ctrl+K)", onClick: openPalette }); b.classList.add("uix-ad-cd-search"); return b; })(),
        (() => { const b = button({ variant: "ghost", size: "sm", iconOnly: true, icon: "eye", tooltip: "Livello di presentazione: " + app.prefs.preset + " — apri la palette dei comandi", onClick: openPalette }); b.classList.add("uix-ad-cd-preset"); return b; })(),
      ]),
    ]),
    h("main", { class: "uix-ad-cd-main" }, [app.space === "shared" ? sharedSpaceView() : content]),
    h("nav", { class: "uix-ad-cd-nav", "aria-label": "Navigazione" }, [
      button({ variant: "ghost", size: "sm", icon: "sparkle", label: "Conversazione", onClick: () => goto("c02") }),
      button({ variant: "ghost", size: "sm", icon: "calendar", label: "Oggi", onClick: () => goto("c01") }),
      button({ variant: "ghost", size: "sm", icon: "list", label: "Attività", onClick: () => goto("c03") }),
      button({ variant: "ghost", size: "sm", icon: "shield", label: "Impostazioni", onClick: () => goto("ux15") }),
    ]),
  ]);
}

/* UI002-BC05: nelle schermate C/D il composer usa la variante mobile
   quando il viewport è phone: più largo e compatto rispetto alla
   variante desktop (che su mobile risultava stretta e alta). */
function cdComposer(opts = {}) {
  return C.composer({ ...opts, mobile: isPhoneViewport() });
}

/* actions contestuali immediate sotto il saluto naturale (R03). */
function naturalActions(actions) {
  return h("div", { class: "uix-ad-actions-row" }, actions.map((a) => button({
    variant: a.variant || "secondary", size: "sm", label: a.label, icon: a.icon,
    onClick: () => toast("Azione demo: " + a.label + ".", "info"),
  })));
}


/* REV-UI-002-02 — scenario «giornata tranquilla»: stessa struttura,
   nessun contenuto artificiale. Lo stato di ogni attività deriva da
   ACTIVITY_STATE (BC01). */
function isQuiet() { return params.get("quiet") === "1"; }
function awayRecap() {
  /* riepilogo delle attività svolte durante l'assenza, derivato dalla
     fonte autorevole unica (BC01) */
  const done = CMP.activities.filter((a) => a.state === "verified");
  return B3.whileYouWereAway({
    title: "Mentre eri via",
    items: done.map((a) => ({ text: a.title, time: a.meta, state: a.state })),
    quietNote: null,
  });
}

/* UI002-BC04 — presenza riconoscibile dell'assistente nella giornata
   tranquilla: composizione equilibrata, niente vuoto decorativo. */
function quietPresence() {
  return h("div", { class: "uix-ad-quiet-presence" }, [
    oiLogo(44),
    h("div", {}, [
      h("div", { class: "uix-ad-quiet-name", text: CMP.assistant.name }),
      h("div", { class: "uix-ad-quiet-state", text: RING_TEXT.idle }),
    ]),
  ]);
}

/* wrapper: C01 con pannello riepilogo */
function screenC01Full() {
  if (isQuiet()) {
    return chromeMinimal(h("div", { class: "uix-ad-cd-flow" }, [
      quietPresence(),
      C.oiMessage({ text: QUIET_DAY.greeting }),
      naturalActions(QUIET_DAY.actions),
      cdComposer({ placeholder: "Scrivi a " + CMP.assistant.name + "…", onMic: () => toast("Voce: demo.", "info"), onSend: () => toast("Messaggio demo.", "info") }),
    ]), "idle");
  }
  return chromeMinimal(h("div", { class: "uix-ad-cd-split" }, [
    h("div", { class: "uix-ad-cd-flow" }, [
      C.oiMessage({ text: CD.greetingNatural }),
      naturalActions(CD.openingActions),
      cdComposer({ placeholder: "Scrivi a " + CMP.assistant.name + "…", onMic: () => toast("Voce: demo.", "info"), onSend: () => toast("Messaggio demo.", "info") }),
    ]),
    contextPanel({
      title: "Riepilogo personale",
      icon: "calendar",
      behavior: "personal-recap-and-schedule",
      nodes: [
        awayRecap(),
        h("div", { class: "uix-ad-ctxpanel-sec" }, [
          h("div", { class: "uix-ad-ctxpanel-sec-title", text: "Prossimi impegni" }),
          ...CD.schedule.map((sc) => h("div", { class: "uix-ad-ctxpanel-item" }, [icon("clock", 13), h("span", { text: sc.time + " — " + sc.label })])),
        ]),
      ],
    }),
  ]), "idle");
}

/* UI002-BC06 — sezione «Autorizzazione all'invio»: prima della conferma
   documento+versione, destinatario, canale, messaggio, allegati,
   Operazione autorizzata e validità; distingue documento aggiornato in
   turno precedente dalla modifica nel turno corrente. */
function sendAuthSection() {
  const sa = CD.sendAuthorization;
  const rows = [
    ["Documento e versione", sa.document + " — " + sa.version],
    ["Aggiornato nel", sa.updatedIn],
    ["Destinatario", sa.recipient],
    ["Canale", sa.channel],
    ["Messaggio di accompagnamento", sa.message],
    ["Allegati", sa.attachments.join(", ")],
    ["Operazione autorizzata", sa.operation],
    ["Validità della conferma", sa.validity],
  ];
  return h("div", { class: "uix-ad-ctxpanel-sec" }, [
    h("div", { class: "uix-ad-ctxpanel-sec-title", text: "Autorizzazione all'invio" }),
    ...rows.map(([k, v]) => h("div", { class: "uix-ad-ctxpanel-item" }, [
      h("div", {}, [
        h("div", { class: "uix-ad-ctxpanel-item-title", text: k }),
        h("div", { class: "uix-ad-ctxpanel-item-meta", text: v }),
      ]),
    ])),
    h("p", { class: "uix-ad-fineprint", text: sa.distinguishNote }),
  ]);
}

/* ---------- C02 — documento aperto + autorizzazione pendente ---------- */
function screenC02() {
  const flow = h("div", { class: "uix-ad-cd-flow" }, [
    C.oiMessage({ text: CD.docConversation }),
    C.permissionCard({
      title: "Ordis ha bisogno della tua autorizzazione",
      facts: { "Chi": "Ordis — orchestratore governato; Veronica resta la tua assistente", "Cosa": "Aggiornare «Preventivo cliente.md»", "Perché": "Hai scelto la versione con insegna a LED", "Ambito": "Solo quel documento", "Durata": "Solo per questa operazione" },
      proposal: "Aggiornare il totale a EUR 4.870,00 e aggiungere la nota «versione insegna a LED».",
      proposalTitle: "Proposta",
      viewChanges: () => toast("Diff demo.", "info"),
      actions: [
        { variant: "primary", label: "Autorizza", onClick: () => toast("Autorizzazione concessa (demo).", "ok") },
        { variant: "secondary", label: "Visualizza modifiche", onClick: () => toast("Diff demo.", "info") },
        { variant: "ghost", label: "Annulla", onClick: () => toast("Operazione annullata.", "info") },
      ],
    }),
    cdComposer({ placeholder: "Scrivi a " + CMP.assistant.name + "…", onMic: () => toast("Voce: demo.", "info"), onSend: () => toast("Messaggio demo.", "info") }),
  ]);
  const panel = contextPanel({
    title: "Documento e autorizzazione",
    icon: "doc",
    behavior: "immediate-context-evidence",
    nodes: [
      h("div", { class: "uix-ad-ctxpanel-sec" }, [
        h("div", { class: "uix-ad-ctxpanel-sec-title", text: "Evidenza contestuale" }),
        h("div", { class: "uix-ad-ctxpanel-demand", role: "alert" }, [icon("key", 14), h("span", { text: "In attesa della tua autorizzazione: «Preventivo cliente.md»." })]),
      ]),
      h("div", { class: "uix-ad-ctxpanel-sec" }, [
        h("div", { class: "uix-ad-ctxpanel-sec-title", text: "Anteprima documento" }),
        C.renderMarkdown(CD.docConversation + "\n\nTotale: **EUR 4.870,00**"),
      ]),
      h("div", { class: "uix-ad-ctxpanel-sec" }, [
        h("div", { class: "uix-ad-ctxpanel-sec-title", text: "Fonti consultabili" }),
        ...UI002_DOC_SOURCES.map((src) => h("div", { class: "uix-ad-ctxpanel-item" }, [icon(src.icon, 13), h("span", { text: src.title })])),
      ]),
      /* UI002-BC06 */
      sendAuthSection(),
      naturalActions(CD.docActions),
    ],
  });
  return chromeMinimal(h("div", { class: "uix-ad-cd-split" }, [flow, panel]), "authorization");
}

/* ---------- C03 — lavoro complesso ---------- */
function screenC03() {
  const flow = h("div", { class: "uix-ad-cd-flow" }, [
    C.oiMessage({ text: CD.complexConversation }),
    /* indicatore compatto espandibile (collaboratori attivi) */
    B3.delegationOrdinary({
      text: "Ho affidato la revisione del codice e la verifica delle dipendenze a due collaboratori.",
      rows: FIX3.COLLABORATORS.ordinary.rows,
      count: "2 collaboratori · 1 in esecuzione",
    }),
    cdComposer({ placeholder: "Scrivi a " + CMP.assistant.name + "…", onMic: () => toast("Voce: demo.", "info"), onSend: () => toast("Messaggio demo.", "info") }),
  ]);
  const panel = contextPanel({
    title: "Operazioni",
    icon: "tool",
    behavior: "operational-panel-maintainable-open",
    nodes: [
      h("div", { class: "uix-ad-ctxpanel-sec" }, CD.complexOperations.map((o) => h("div", { class: "uix-ad-ctxpanel-item" }, [
        o.state === "running" ? h("span", { class: "uix-spin" }) : h("span", { class: "uix-st-ok" }, [icon("check", 13)]),
        h("div", {}, [h("div", { class: "uix-ad-ctxpanel-item-title", text: o.label }), h("div", { class: "uix-ad-ctxpanel-item-meta", text: o.detail })]),
      ]))),
      h("details", { class: "uix-ad-ctxpanel-details" }, [
        h("summary", {}, [icon("tool", 13), h("span", { text: "Dettagli operativi" })]),
        C.activityRow({ steps: CMP.operations, open: false }),
      ]),
      /* UI002-BC03: aggregazione dello spazio autorizzato con provenienza */
      sharedSpaceSection(),
    ],
  });
  return chromeMinimal(h("div", { class: "uix-ad-cd-split" }, [flow, panel]), "working");
}

/* ---------- C04 — mobile quotidiana (pannello aperto) ---------- */
function screenC04() {
  const sheet = contextPanel({
    title: "Riepilogo personale",
    icon: "calendar",
    behavior: "personal-recap-and-schedule",
    nodes: [
      h("div", { class: "uix-ad-ctxpanel-sec" }, [
        h("div", { class: "uix-ad-ctxpanel-sec-title", text: "Prossimi impegni" }),
        ...CD.schedule.map((sc) => h("div", { class: "uix-ad-ctxpanel-item" }, [icon("clock", 13), h("span", { text: sc.time + " — " + sc.label })])),
      ]),
      h("div", { class: "uix-ad-ctxpanel-sec" }, [
        h("div", { class: "uix-ad-ctxpanel-sec-title", text: "Attività" }),
        ...CMP.activities.map((a) => h("div", { class: "uix-ad-ctxpanel-item" }, [h("span", { text: a.title }), h("span", { class: "uix-spacer" }), h("span", { class: "uix-badge uix-badge--" + (a.state === "verified" ? "ok" : "warn"), text: a.state === "verified" ? "Completata" : a.state === "running" ? "In esecuzione" : "In attesa" })])),
      ]),
      /* UI002-BC03: la stessa aggregazione con provenienza del desktop */
      sharedSpaceSection(),
    ],
  });
  return chromeMinimal(h("div", { class: "uix-ad-cd-flow uix-ad-cd-flow--mobile" }, [
    C.oiMessage({ text: CD.greetingNatural }),
    C.composer({ mobile: true, placeholder: "Scrivi a " + CMP.assistant.name + "…", onMic: () => toast("Voce: demo.", "info"), onSend: () => toast("Messaggio demo.", "info") }),
    sheet,
  ]), "idle");
}

/* ---------- D — quarta esplorazione: «Nastro continuo» ----------
   Proposta originale: una sola sessione principale come NASTRO
   cronologico continuo (la continuità tra dispositivi è il nastro
   stesso); presenza come BORDO AMBIENTE (striscia luminosa a sinistra
   che respira con lo stato reale); contesto come FOGLIO SOVRAPPOSTO
   (sheet) che eviene su richiesta o su evento e si fissala/ridimensiona/
   chiude come in C. Motivazione e critica nel documento di design §11. */
function ambientEdge(state) {
  return h("div", { class: "uix-ad-ambient uix-ad-ambient--" + state, "aria-hidden": "true" });
}
function tape(nodes) {
  return h("div", { class: "uix-ad-tape" }, nodes);
}
function screenD01() {
  if (isQuiet()) {
    return chromeMinimal(h("div", { class: "uix-ad-cd-flow" }, [
      ambientEdge("idle"),
      tape([
        quietPresence(),
        C.oiMessage({ text: QUIET_DAY.greeting }),
        naturalActions(QUIET_DAY.actions),
        cdComposer({ placeholder: "Scrivi a " + CMP.assistant.name + "…", onMic: () => toast("Voce: demo.", "info"), onSend: () => toast("Messaggio demo.", "info") }),
      ]),
    ]), "idle");
  }
  return chromeMinimal(h("div", { class: "uix-ad-cd-flow" }, [
    ambientEdge("idle"),
    tape([
      B3.daySeparator("Oggi"),
      B3.timelineEvent({ text: "Analisi delle dipendenze completata durante la notte", time: "06:41", state: ACTIVITY_STATE.analysis === "verified" ? "verified" : "executed", detail: "0 anomalie critiche · 2 avvisi minori" }),
      C.oiMessage({ text: CD.greetingNatural }),
      h("div", { class: "uix-ad-ctx-chips" }, CD.schedule.map((sc) => h("span", { class: "uix-ad-ctx-chip" }, [icon("clock", 12), h("span", { text: sc.time + " " + sc.label })]))),
      naturalActions(CD.openingActions),
      cdComposer({ placeholder: "Scrivi a " + CMP.assistant.name + "…", onMic: () => toast("Voce: demo.", "info"), onSend: () => toast("Messaggio demo.", "info") }),
    ]),
  ]), "idle");
}
function screenD02() {
  const sheet = contextPanel({
    title: "Documento e autorizzazione",
    icon: "doc",
    behavior: "immediate-context-evidence",
    nodes: [
      h("div", { class: "uix-ad-ctxpanel-demand", role: "alert" }, [icon("key", 14), h("span", { text: "In attesa della tua autorizzazione: «Preventivo cliente.md»." })]),
      C.renderMarkdown("Totale: **EUR 4.870,00** · versione insegna a LED"),
      h("div", { class: "uix-ad-ctxpanel-sec" }, [
        h("div", { class: "uix-ad-ctxpanel-sec-title", text: "Fonti consultabili" }),
        ...UI002_DOC_SOURCES.map((src) => h("div", { class: "uix-ad-ctxpanel-item" }, [icon(src.icon, 13), h("span", { text: src.title })])),
      ]),
      /* UI002-BC06 */
      sendAuthSection(),
      naturalActions(CD.docActions),
    ],
  });
  return chromeMinimal(h("div", { class: "uix-ad-cd-split" }, [
    tape([
      C.userMessage("Mostrami il preventivo e dimmi se posso inviarlo."),
      C.oiMessage({ text: CD.docConversation }),
      cdComposer({ placeholder: "Scrivi a " + CMP.assistant.name + "…", onMic: () => toast("Voce: demo.", "info"), onSend: () => toast("Messaggio demo.", "info") }),
    ]),
    sheet,
  ]), "authorization");
}
function screenD03() {
  const sheet = contextPanel({
    title: "Lavoro complesso",
    icon: "tool",
    behavior: "operational-panel-maintainable-open",
    nodes: [
      h("div", { class: "uix-ad-ctxpanel-sec" }, CD.complexOperations.map((o) => h("div", { class: "uix-ad-ctxpanel-item" }, [
        o.state === "running" ? h("span", { class: "uix-spin" }) : h("span", { class: "uix-st-ok" }, [icon("check", 13)]),
        h("div", {}, [h("div", { class: "uix-ad-ctxpanel-item-title", text: o.label }), h("div", { class: "uix-ad-ctxpanel-item-meta", text: o.detail })]),
      ]))),
      h("details", { class: "uix-ad-ctxpanel-details" }, [
        h("summary", {}, [icon("tool", 13), h("span", { text: "Dettagli operativi" })]),
        C.activityRow({ steps: CMP.operations, open: false }),
      ]),
      /* UI002-BC03: aggregazione dello spazio autorizzato con provenienza */
      sharedSpaceSection(),
    ],
  });
  return chromeMinimal(h("div", { class: "uix-ad-cd-split" }, [
    tape([
      C.oiMessage({ text: CD.complexConversation }),
      B3.delegationOrdinary({ text: "Due collaboratori al lavoro: la revisione del codice sta procedendo, la verifica delle dipendenze è conclusa.", rows: FIX3.COLLABORATORS.ordinary.rows, count: "2 collaboratori · 1 in esecuzione" }),
      cdComposer({ placeholder: "Scrivi a " + CMP.assistant.name + "…", onMic: () => toast("Voce: demo.", "info"), onSend: () => toast("Messaggio demo.", "info") }),
    ]),
    sheet,
  ]), "working");
}
function screenD04() {
  const sheet = contextPanel({
    title: "Riepilogo personale",
    icon: "calendar",
    behavior: "personal-recap-and-schedule",
    nodes: [
      h("div", { class: "uix-ad-ctxpanel-sec" }, CD.schedule.map((sc) => h("div", { class: "uix-ad-ctxpanel-item" }, [icon("clock", 13), h("span", { text: sc.time + " — " + sc.label })]))),
      /* UI002-BC03: la stessa aggregazione con provenienza del desktop */
      sharedSpaceSection(),
    ],
  });
  return chromeMinimal(h("div", { class: "uix-ad-cd-flow uix-ad-cd-flow--mobile" }, [
    ambientEdge("idle"),
    tape([
      B3.daySeparator("Oggi"),
      C.oiMessage({ text: CD.greetingNatural }),
      C.composer({ mobile: true, placeholder: "Scrivi a " + CMP.assistant.name + "…", onMic: () => toast("Voce: demo.", "info"), onSend: () => toast("Messaggio demo.", "info") }),
    ]),
    sheet,
  ]), "idle");
}

/* ---------------- screen registry ----------------------------------- */
const SCREENS = {
  c01: screenC01Full, c02: screenC02, c03: screenC03, c04: screenC04,
  d01: screenD01, d02: screenD02, d03: screenD03, d04: screenD04,
  a01: screenA01, a02: screenA02, a03: screenA03, a04: screenA04,
  b01: screenB01, b02: screenB02, b03: screenB03, b04: screenB04,
  ux01: screenUX01, ux02: screenUX02, ux03: screenUX03, ux04: screenUX04,
  ux05: screenUX05, ux06: screenUX06, ux07: screenUX07, ux08: screenUX08,
  ux09: screenUX09, ux10: screenUX10, ux11: screenUX11, ux12: screenUX12,
  ux13: screenUX13, ux14: screenUX14, ux15: screenUX15,
};

/* ---------------- dev toolbar (hidden in presentation mode) --------- */
function devToolbar() {
  if (app.present || app.clean) return null;
  const sel = h("select", { class: "uix-ad-dev-select", "aria-label": "Schermo" },
    Object.keys(SCREEN_TITLES).map((id) => {
      const o = h("option", { value: id, text: id.toUpperCase() + " · " + SCREEN_TITLES[id] });
      if (id === app.screen) o.selected = true;
      return o;
    }));
  sel.addEventListener("change", () => goto(sel.value));
  const altBtn = button({ variant: "ghost", size: "sm", label: "Alt: " + (app.alt === "a" ? "A — Spazio di relazione" : "B — Banco di lavoro"), onClick: () => { app.alt = app.alt === "a" ? "b" : "a"; render(); } });
  const presentBtn = button({ variant: "ghost", size: "sm", label: "Modalità presentazione", onClick: () => { app.present = true; render(); } });
  return h("div", { class: "uix-ad-devbar" }, [
    h("span", { class: "uix-ad-dev-label", text: "UI-002 prototype" }), sel, altBtn, presentBtn,
  ]);
}

/* ---------------- root render --------------------------------------- */
let rootEl = null;
function render() {
  if (!rootEl) {
    rootEl = h("div", { id: "uix-ad-root" });
    document.body.appendChild(rootEl);
  }
  rootEl.innerHTML = "";
  const content = (SCREENS[app.screen] || screenUX01)();
  if (app.clean) {
    /* rendering pulito: il contenuto (già chrome C/D) va a root senza
       wrapper né intestazioni comparative */
    rootEl.appendChild(content);
  } else {
    const chrome = app.alt === "b" ? chromeB : chromeA;
    rootEl.appendChild(chrome(content));
  }
  const dev = devToolbar();
  if (dev) rootEl.appendChild(dev);
  rootEl.classList.toggle("uix-ad-present", app.present);
}

/* ---------------- boot ---------------------------------------------- */
function boot() {
  document.documentElement.classList.add("uix-ad-doc");
  try {
    app.panelPinned = window.localStorage.getItem("uix-adaptive-panel-pin") === "1";
    const w = parseInt(window.localStorage.getItem("uix-adaptive-panel-width") || "", 10);
    if (isFinite(w)) app.panelWidth = Math.min(560, Math.max(280, w));
  } catch { /* private mode */ }
  render();
}
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
else boot();
