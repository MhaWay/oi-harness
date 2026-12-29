/* OI-UI-001-B3 — reference implementation: app shell + navigation + screens.
   B3 «Persistent Personal Experience» (spec REV-UI-001-06): the B2 design
   system is FROZEN and reused; the B2 multi-chat STRUCTURE is SUPERSEDED
   and reorganized per UI-ARCH-01 (OI [Oggi/Attività/Progetti] · Spazio
   personale [Memoria/Documenti/Collaboratori] · In corso [dynamic] · Area
   inferiore [Connessioni/Dispositivi/Impostazioni/Profilo e stato di OI];
   Conversazioni recenti REMOVED). 15 B3 reference screens + the 9 B2
   screens remain reachable from the toolbar. URL params: screen, theme,
   device, present, drawer, collapsed, panel. */

import { h, icon, button, menu, oiLogo } from "./uix-primitives.js";
import * as C from "./uix-chat.js";
import * as B3 from "./uix-b3.js";
import { FIXTURES, CAPABILITY_STATES } from "./uix-fixtures.js";
import {
  B3_DECLARATION, FIRST_USE, MORNING, TIMELINE_DAYS, MULTICHANNEL, VOICE,
  COLLABORATORS, WHILE_AWAY, RAG, TODAY, DELEGATION_IMPEDIMENT, TOPICS,
  MOBILE_NAV, MOBILE_ACTIVITIES,
} from "./uix-b3-fixtures.js";

/* ---------------- navigation model (spec UI-ARCH-01) ----------------
   Conversazioni→OI · Cerca kept and extended to authorized global search ·
   Progetti kept · Attività kept+valorized · Assistenti→Collaboratori ·
   Conversazioni recenti REMOVED · Dispositivi/Impostazioni kept.
   «In corso» is dynamic: real active activities, running delegations,
   operations awaiting authorization — it disappears when empty. */
const OI_GROUP = [
  { id: "oi", label: "OI", icon: "sparkle", screen: "b3-02" },
  { id: "oggi", label: "Oggi", icon: "calendar", screen: "b3-10" },
  { id: "attivita", label: "Attività", icon: "list", screen: "b3-06" },
  { id: "progetti", label: "Progetti", icon: "folder", screen: null },
];
const PERSONAL_GROUP = [
  { id: "memoria", label: "Memoria", icon: "brain", screen: null },
  { id: "documenti", label: "Documenti", icon: "doc", screen: null },
  { id: "collaboratori", label: "Collaboratori", icon: "users", screen: "b3-07" },
];
const IN_CORSO = [
  { id: "corso-1", label: "Analisi progetto Gelateria", meta: "In corso da 43 minuti", icon: "spin" },
  { id: "corso-2", label: "Aggiornamento preventivo", meta: "In attesa di autorizzazione", icon: "key" },
];
const BOTTOM_NAV = [
  { id: "connessioni", label: "Connessioni", icon: "plug" },
  { id: "dispositivi", label: "Dispositivi", icon: "phone" },
  { id: "impostazioni", label: "Impostazioni", icon: "settings" },
];

const SCREENS = [
  { id: "b3-01", label: "B3-01 · Primo utilizzo" },
  { id: "b3-02", label: "B3-02 · Mattina dopo settimane" },
  { id: "b3-03", label: "B3-03 · Timeline multi-giorno" },
  { id: "b3-04", label: "B3-04 · Computer→WhatsApp→Computer" },
  { id: "b3-05", label: "B3-05 · Vocale con trascrizione" },
  { id: "b3-06", label: "B3-06 · Due collaboratori" },
  { id: "b3-07", label: "B3-07 · Dettaglio collaboratore" },
  { id: "b3-08", label: "B3-08 · Mentre eri via" },
  { id: "b3-09", label: "B3-09 · Contesto RAG" },
  { id: "b3-10", label: "B3-10 · Pagina Oggi" },
  { id: "b3-11", label: "B3-11 · Risultato + impedimento" },
  { id: "b3-12", label: "B3-12 · Argomenti e ripresa" },
  { id: "b3-13", label: "B3-13 · Mobile quotidiano" },
  { id: "b3-14", label: "B3-14 · Mobile attività" },
  { id: "b3-15", label: "B3-15 · Mobile navigazione" },
  { id: "s1", label: "B2-1 · Nuova conversazione" },
  { id: "s2", label: "B2-2 · Conversazione lunga" },
  { id: "s3", label: "B2-3 · Operazioni e artefatto" },
  { id: "s4", label: "B2-4 · Codice completo" },
  { id: "s5", label: "B2-5 · Autorizzazione" },
  { id: "s6", label: "B2-6 · Operazione negata" },
  { id: "s7", label: "B2-7 · Effetto incerto" },
  { id: "s8", label: "B2-8 · Pensiero e timeline" },
  { id: "s9", label: "B2-9 · Diff del preventivo" },
];

/* screens that always render in the mobile layout */
const FORCE_MOBILE = new Set(["b3-13", "b3-14", "b3-15"]);

/* ---------------- URL params (presentation mode, UI-R11) ---------------- */
const params = new URLSearchParams(window.location.search);
const paramBool = (k) => params.get(k) === "1" || params.get(k) === "true";

/* ---------------- theme ---------------- */
const THEME_KEY = "uix-theme-pref";
function applyTheme(pref) {
  const mq = window.matchMedia("(prefers-color-scheme: light)");
  const resolve = () => {
    let t = pref;
    if (pref === "system") t = mq.matches ? "light" : "dark";
    document.documentElement.dataset.theme = t === "light" ? "light" : "dark";
  };
  resolve();
  mq.onchange = () => { if (pref === "system") resolve(); };
  try { localStorage.setItem(THEME_KEY, pref); } catch { /* offline ok */ }
}

/* ---------------- app state ---------------- */
const state = {
  screen: SCREENS.some((s) => s.id === params.get("screen")) ? params.get("screen") : "b3-02",
  nav: "oi",
  navPlaceholder: null,
  mobile: paramBool("device") === true ? true : params.get("device") === "mobile",
  theme: "dark",
  present: paramBool("present"),
  collapsed: paramBool("collapsed"),
  drawer: paramBool("drawer"),
  s1Started: false,
  query: "",
};

function isMobile() {
  return state.mobile || FORCE_MOBILE.has(state.screen);
}

const root = h("div", { class: "uix-root", id: "uix-ref-app", style: "height:100dvh;display:flex;flex-direction:column;overflow:hidden;" });
document.body.appendChild(root);

/* ---------------- dev toolbar ---------------- */
function segGroup(items, currentKey, onPick, ariaLabel) {
  const seg = h("div", { class: "uix-seg", role: "group", "aria-label": ariaLabel, "data-seg": currentKey });
  for (const it of items) {
    seg.appendChild(h("button", {
      type: "button", text: it.label, "data-seg-id": it.id,
      onclick: () => onPick(it.id),
    }));
  }
  return seg;
}
function syncToolbarPressed() {
  const map = { "Tema": state.theme, "Dispositivo": isMobile() ? "mobile" : "desktop" };
  toolbar.querySelectorAll(".uix-seg").forEach((seg) => {
    const label = seg.getAttribute("aria-label");
    seg.querySelectorAll("button").forEach((b) => {
      b.setAttribute("aria-pressed", String(b.dataset.segId === map[label]));
    });
  });
  if (screenSelect) screenSelect.value = state.screen;
}

const screenSelect = h("select", {
  class: "uix-select", "aria-label": "Schermata",
  onchange: (e) => { state.screen = e.target.value; state.nav = null; state.navPlaceholder = null; closeDrawer(); render(); },
}, SCREENS.map((s) => h("option", { value: s.id, text: s.label })));

const toolbar = h("div", { class: "uix-toolbar" }, [
  h("span", { class: "uix-toolbar-title", text: "OI-UI-001-B3 · Persistent Personal Experience" }),
  screenSelect,
  h("span", { class: "uix-spacer" }),
  segGroup([{ id: "light", label: "Chiaro" }, { id: "dark", label: "Scuro" }, { id: "system", label: "Sistema" }], state.theme, (id) => { state.theme = id; applyTheme(id); render(); }, "Tema"),
  segGroup([{ id: "desktop", label: "Desktop" }, { id: "mobile", label: "Mobile" }], isMobile() ? "mobile" : "desktop", (id) => { state.mobile = id === "mobile"; render(); }, "Dispositivo"),
  button({ variant: "secondary", size: "sm", iconOnly: true, icon: "expand", tooltip: "Modalità presentazione (senza toolbar)", onClick: () => { state.present = !state.present; render(); } }),
]);
root.appendChild(toolbar);

/* ---------------- shell ---------------- */
const shell = h("div", { class: "uix-shell", style: "flex:1;min-height:0;" });
root.appendChild(shell);

const banner = h("div", { class: "uix-fixture-banner" }, [icon("info", 13), h("span", { text: B3_DECLARATION })]);

/* discreet demo-data indicator for presentation mode (UI-R11) */
const demoChip = h("div", { class: "uix-demo-chip", title: "Contenuto deterministico dichiarato (REV-UI-001-06 §12)" }, [
  h("span", { class: "uix-demo-dot", "aria-hidden": "true" }),
  h("span", { text: "Dati demo" }),
]);
/* appended once; visibility toggled in render() (UI-R11). position:fixed
   keeps it out of the layout flow. */
root.appendChild(demoChip);

const sidebar = h("aside", { class: "uix-sidebar", "aria-label": "Navigazione" });
const drawerBackdrop = h("div", { class: "uix-drawer-backdrop", onclick: () => closeDrawer() });
const main = h("div", { class: "uix-main" });
const header = h("header", { class: "uix-header" });
const content = h("div", { class: "uix-content" });
const contextPanel = h("div", { class: "uix-context", "aria-label": "Pannello contestuale" });
main.appendChild(header);
main.appendChild(content);
shell.appendChild(sidebar);
shell.appendChild(drawerBackdrop);
shell.appendChild(main);
shell.appendChild(contextPanel);

function closeDrawer() {
  sidebar.classList.remove("uix-open");
  drawerBackdrop.classList.remove("uix-open");
  state.drawer = false;
}
function openDrawer() {
  sidebar.classList.add("uix-open");
  drawerBackdrop.classList.add("uix-open");
  state.drawer = true;
}

function withClass(el, cls) { el.classList.add(cls); return el; }

function goScreen(id) {
  state.screen = id;
  state.nav = null;
  state.navPlaceholder = null;
  closeDrawer();
  render();
}

/* ---------------- sidebar (spec UI-ARCH-01) ---------------- */
function navItemButton(it, opts = {}) {
  const active = !opts.meta && state.nav === it.id;
  const btn = h("button", {
    class: "uix-navitem", type: "button",
    "aria-current": active ? "page" : undefined,
    title: state.collapsed ? it.label : undefined,
    onclick: () => {
      if (it.screen) { state.nav = it.id; goScreen(it.screen); }
      else { state.navPlaceholder = it.id; state.nav = it.id; closeDrawer(); render(); }
    },
  }, [
    h("span", { class: "uix-navicon" }, [it.icon === "spin" ? h("span", { class: "uix-spin" }) : icon(it.icon, 19)]),
    state.collapsed ? null : h("span", { class: "uix-navitem-main" }, [
      h("span", { text: it.label }),
      opts.meta && it.meta ? h("span", { class: "uix-nav-item-meta", text: it.meta }) : null,
    ]),
  ]);
  return btn;
}

function renderSidebar() {
  sidebar.innerHTML = "";
  sidebar.classList.toggle("uix-collapsed", state.collapsed && !isMobile());

  /* top: logo + compress, «Scrivi a OI», authorized global search */
  const top = h("div", { class: "uix-sidebar-top" });
  const brand = h("div", { class: "uix-brand" }, [
    h("span", { class: "uix-logo" }, [oiLogo(24, { label: "OI" })]),
    state.collapsed ? null : h("span", { class: "uix-brand-name", text: "OI" }),
    h("span", { class: "uix-spacer" }),
    button({
      variant: "ghost", size: "sm", iconOnly: true, icon: state.collapsed ? "chevronright" : "compress",
      tooltip: state.collapsed ? "Espandi barra laterale" : "Comprimi barra laterale",
      "aria-label": state.collapsed ? "Espandi barra laterale" : "Comprimi barra laterale",
      onClick: () => { state.collapsed = !state.collapsed; render(); },
    }),
  ]);
  top.appendChild(brand);
  if (!state.collapsed) {
    top.appendChild(withClass(button({
      variant: "primary", label: "Scrivi a OI", icon: "plus",
      onClick: () => goScreen("b3-02"),
    }), "uix-newchat"));
    const searchWrap = h("div", { class: "uix-search" }, [
      icon("search", 14),
      h("input", {
        class: "uix-search-input", type: "search", placeholder: "Cerca in tutto",
        "aria-label": "Ricerca globale autorizzata (conversazioni, memoria, documenti)",
        value: state.query,
        oninput: (e) => { state.query = e.target.value; },
      }),
    ]);
    top.appendChild(searchWrap);
  } else {
    top.appendChild(withClass(button({
      variant: "ghost", size: "sm", iconOnly: true, icon: "plus", tooltip: "Scrivi a OI",
      onClick: () => goScreen("b3-02"),
    }), "uix-rail-btn"));
    top.appendChild(withClass(button({
      variant: "ghost", size: "sm", iconOnly: true, icon: "search", tooltip: "Cerca in tutto",
      onClick: () => { state.collapsed = false; render(); setTimeout(() => sidebar.querySelector(".uix-search-input")?.focus(), 60); },
    }), "uix-rail-btn"));
  }
  sidebar.appendChild(top);

  /* navigation groups (UI-ARCH-01) */
  const nav = h("nav", { class: "uix-nav", "aria-label": "Sezioni" });
  const addGroup = (label, items, opts = {}) => {
    if (!items.length && !opts.alwaysLabel) return;
    const group = h("div", { class: "uix-nav-group" });
    if (!state.collapsed) {
      group.appendChild(h("div", { class: "uix-nav-group-label" }, [
        h("span", { text: label }),
        opts.dynamic ? h("span", { class: "uix-nav-dynamic-dot", title: "Attività reali in corso: la sezione scompare quando è vuota" }) : null,
      ]));
    }
    for (const it of items) group.appendChild(navItemButton(it, { meta: !!opts.meta }));
    nav.appendChild(group);
    if (!state.collapsed) nav.appendChild(h("div", { style: "height:10px;" }));
  };
  addGroup("OI", OI_GROUP);
  addGroup("Spazio personale", PERSONAL_GROUP);
  addGroup("In corso", IN_CORSO, { dynamic: true, meta: true });
  sidebar.appendChild(nav);

  /* bottom anchored: Connessioni, Dispositivi, Impostazioni, Profilo e stato di OI */
  const foot = h("div", { class: "uix-sidebar-foot" });
  for (const it of BOTTOM_NAV) {
    foot.appendChild(navItemButton(it));
  }
  const profile = h("div", { class: "uix-profile", title: "Manu · OI attivo · Gateway locale connesso" }, [
    h("span", { class: "uix-avatar", text: "M", "aria-hidden": "true" }),
    state.collapsed ? null : h("div", { class: "uix-profile-main" }, [
      h("div", { class: "uix-profile-name", text: "Manu" }),
      h("div", { class: "uix-profile-conn" }, [h("span", { class: "uix-conn-dot" }), h("span", { text: "OI · attivo · Gateway locale" })]),
    ]),
  ]);
  foot.appendChild(profile);
  sidebar.appendChild(foot);
}

/* ---------------- header ---------------- */
function renderHeader() {
  header.innerHTML = "";
  if (isMobile()) {
    header.appendChild(button({ variant: "ghost", size: "sm", iconOnly: true, icon: "menu", tooltip: "Menu", onClick: openDrawer }));
  }
  const current = OI_GROUP.concat(PERSONAL_GROUP, BOTTOM_NAV).find((i) => i.id === state.nav);
  header.appendChild(h("div", { class: "uix-header-title", text: current ? current.label : "OI" }));
  header.appendChild(h("span", { class: "uix-spacer" }));
  header.appendChild(h("span", { class: "uix-badge uix-badge--muted", text: "modello locale" }));
}

/* ---------------- context panel (document panel, UI-R08) ---------------- */
function abbreviate(name, max = 22) {
  return name.length > max ? name.slice(0, max - 1).trimEnd() + "…" : name;
}
function openDocumentPanel(name, bodyNodes, opts = {}) {
  contextPanel.innerHTML = "";
  contextPanel.classList.add("uix-open");
  contextPanel.appendChild(h("div", { class: "uix-context-head" }, [
    h("div", { class: "uix-context-title", title: name, text: abbreviate(name) }),
    h("span", { class: "uix-spacer" }),
    opts.onExpand ? button({ variant: "ghost", size: "sm", iconOnly: true, icon: "expand", tooltip: "Ingrandisci il pannello", onClick: () => opts.onExpand(contextPanel) }) : null,
    opts.onDownload ? button({ variant: "ghost", size: "sm", iconOnly: true, icon: "download", tooltip: "Scarica", onClick: opts.onDownload }) : null,
    button({ variant: "ghost", size: "sm", iconOnly: true, icon: "x", tooltip: "Chiudi pannello", onClick: closeContext }),
  ]));
  contextPanel.appendChild(h("div", { class: "uix-context-body" }, bodyNodes));
}
function closeContext() {
  contextPanel.classList.remove("uix-open");
  contextPanel.innerHTML = "";
}

/* code blocks dispatched open-in-panel events */
document.addEventListener("uix:open-code", (e) => {
  const { lang, code, filename } = e.detail || {};
  openDocumentPanel(filename || "Blocco di codice", [C.codeBlock({ lang, code, expanded: true })]);
});

/* ---------------- composer helper ---------------- */
function composerFor(onSend, extra = {}) {
  return C.composer({
    placeholder: "Scrivi a OI…",
    onSend,
    hint: "Invio per inviare · Maiusc+Invio per andare a capo",
    mobile: isMobile(),
    voiceStateLabel: CAPABILITY_STATES.unavailable.label,
    voiceNote: FIXTURES.voice.note,
    ...extra,
  });
}
function demoToast() {
  C.toast("Anteprima deterministica: l'invio reale richiede il runtime connesso.", "info");
}

/* ---------------- B2 screens (kept, reachable from the toolbar) ---------------- */
/* Screen 1 — new conversation (UI-R04): symbol, greeting, question,
   central composer, compact suggestions with capability states (UI-R12). */
function screenNewConversation() {
  if (state.s1Started) {
    /* at the first message the composer takes the lower conversation position */
    const conv = h("div", { class: "uix-conv" });
    const inner = h("div", { class: "uix-conv-inner" });
    inner.appendChild(C.userMessage(state.s1Text || "Buongiorno."));
    inner.appendChild(C.oiMessage({ text: FIXTURES.firstReply }));
    conv.appendChild(inner);
    return { body: conv, composer: composerFor(demoToast) };
  }
  const wrap = h("div", { class: "uix-newconv" });
  const inner = h("div", { class: "uix-newconv-inner" });
  inner.appendChild(h("div", { class: "uix-welcome-symbol" }, [oiLogo(40, { label: "OI" })]));
  inner.appendChild(h("div", { class: "uix-greeting", text: "Buongiorno, Manu." }));
  inner.appendChild(h("div", { class: "uix-greeting-sub", text: "Da cosa iniziamo oggi?" }));
  const centralComposer = h("div", { class: "uix-newconv-composer" }, [
    composerFor((v) => {
      state.s1Started = true; state.s1Text = v; render();
    }),
  ]);
  inner.appendChild(centralComposer);
  const sugg = h("div", { class: "uix-suggestions" });
  for (const s of FIXTURES.suggestions) {
    const cap = CAPABILITY_STATES[s.state];
    sugg.appendChild(h("button", {
      class: "uix-suggestion", type: "button",
      onclick: () => {
        const ta = content.querySelector("textarea");
        if (ta) { ta.value = s.prompt; ta.dispatchEvent(new Event("input")); ta.focus(); }
      },
    }, [
      h("span", { class: "uix-suggestion-icon" }, [icon(s.icon, 15)]),
      h("span", { class: "uix-suggestion-title", text: s.title }),
      h("span", { class: "uix-suggestion-desc", text: s.desc }),
      h("span", { class: "uix-spacer" }),
      h("span", { class: "uix-cap " + cap.cls }, [h("span", { class: "uix-cap-dot" }), h("span", { text: cap.label })]),
    ]));
  }
  inner.appendChild(sugg);
  wrap.appendChild(inner);
  return { body: wrap, composer: null };
}

/* Screen 2 — long conversation with Markdown (B2-03) */
function screenLongConversation() {
  const f = FIXTURES.screenLong;
  const conv = h("div", { class: "uix-conv" });
  const inner = h("div", { class: "uix-conv-inner" });
  inner.appendChild(C.userMessage(f.user));
  inner.appendChild(C.oiMessage({ text: f.oi.text }));
  conv.appendChild(inner);
  return { body: conv, composer: composerFor(demoToast) };
}

/* Screen 3 — operations and artifact (B2-06) */
function screenOperationsArtifact() {
  const f = FIXTURES.screen3;
  const conv = h("div", { class: "uix-conv" });
  const inner = h("div", { class: "uix-conv-inner" });
  inner.appendChild(C.userMessage(f.user));
  inner.appendChild(C.oiMessage({
    timeline: C.activityRow({ steps: f.oi.steps }),
    text: f.oi.text,
    artifacts: [C.artifactCard({
      ...f.oi.artifact,
      onOpen: () => openDocumentPanel(f.oi.artifact.name + ".md", [C.renderMarkdown(f.oi.artifactDoc)], {
        onDownload: () => downloadArtifact(f.oi.artifactDoc),
        onExpand: (panel) => panel.classList.toggle("uix-context-wide"),
      }),
      onDownload: () => downloadArtifact(f.oi.artifactDoc),
    })],
  }));
  conv.appendChild(inner);
  return {
    body: conv, composer: composerFor(demoToast),
    afterRender: () => { if (paramBool("panel")) content.querySelector(".uix-artifact-actions .uix-btn--primary")?.click(); },
  };
}
function downloadArtifact(doc) {
  const blob = new Blob([doc], { type: "text/markdown;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "activity-domani.md";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  C.toast("Download avviato (fixture deterministica)", "ok");
}

/* Screen 4 — complete code + syntax highlighting (B2-04, ≥30 lines) */
function screenFullCode() {
  const f = FIXTURES.screen2;
  const conv = h("div", { class: "uix-conv" });
  const inner = h("div", { class: "uix-conv-inner uix-conv-inner--wide" });
  inner.appendChild(C.userMessage("Mi serve un esempio completo di debounce in TypeScript, con tutte le opzioni."));
  inner.appendChild(C.oiMessage({
    text: "Ecco la versione completa, con gestione del primo impulso e di un tempo massimo di attesa:",
  }));
  inner.appendChild(C.codeBlock({ ...f.longCode, expanded: true }));
  conv.appendChild(inner);
  return { body: conv, composer: composerFor(demoToast) };
}

/* Screen 5 — authorization with definitive buttons (B2-07, UI-R09) */
function screenAuthorization() {
  const f = FIXTURES.screen4;
  const conv = h("div", { class: "uix-conv" });
  const inner = h("div", { class: "uix-conv-inner" });
  inner.appendChild(C.userMessage(f.user));
  inner.appendChild(C.oiMessage({
    cards: [C.permissionCard({
      title: f.permission.title,
      facts: f.permission.facts,
      proposalTitle: f.permission.proposalTitle,
      proposal: f.permission.proposal,
      viewChanges: () => openDocumentPanel("Preventivo cliente.md — modifiche proposte", [
        C.diffBlock({ diff: FIXTURES.screenDiff.diff }),
      ]),
      actions: [
        { label: "Annulla", variant: "secondary", onClick: () => C.toast("Richiesta annullata — nessuna modifica eseguita.", "info") },
        { label: "Autorizza modifica", variant: "primary", onClick: (e) => confirmAuthorization(e.currentTarget) },
        { label: "Gestisci autorizzazioni", variant: "ghost", onClick: () => C.toast("La gestione delle autorizzazioni è nelle Impostazioni (Fase D).", "info") },
      ],
    })],
  }));
  conv.appendChild(inner);
  return { body: conv, composer: composerFor(demoToast) };
}
/* explicit confirmation for a sensitive action (UI-R09) */
function confirmAuthorization(anchor) {
  const dlg = buildConfirmDialog(
    "Confermi l'autorizzazione?",
    "OI aggiornerà «Preventivo cliente.md» nel progetto Gelateria: quantità e ricalcolo del totale. Nessuna altra modifica verrà eseguita.",
    "Conferma e autorizza",
    () => C.toast("Autorizzazione concessa per questa modifica — in anteprima deterministica nessuna Operazione viene eseguita.", "ok"),
  );
  dlg.open();
}
function buildConfirmDialog(title, body, confirmLabel, onConfirm) {
  const backdrop = h("div", { class: "uix-dialog-backdrop uix-open", role: "presentation" });
  const box = h("div", { class: "uix-dialog", role: "dialog", "aria-modal": "true", "aria-label": title }, [
    h("h3", { text: title }),
    h("div", { class: "uix-dialog-body" }, [h("p", { text: body })]),
    h("div", { class: "uix-dialog-actions" }, [
      button({ variant: "ghost", label: "Annulla", onClick: () => backdrop.remove() }),
      button({ variant: "primary", label: confirmLabel, onClick: () => { backdrop.remove(); onConfirm(); } }),
    ]),
  ]);
  backdrop.appendChild(box);
  document.body.appendChild(backdrop);
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) backdrop.remove(); });
  return { open() { box.querySelector("button")?.focus(); } };
}

/* Screen 6 — denied operation (B2-08) */
function screenDenied() {
  const f = FIXTURES.screenDenied;
  const conv = h("div", { class: "uix-conv" });
  const inner = h("div", { class: "uix-conv-inner" });
  inner.appendChild(C.userMessage(f.user));
  inner.appendChild(C.oiMessage({
    timeline: C.activityRow({ steps: f.steps, open: true }),
    text: f.text,
  }));
  conv.appendChild(inner);
  return { body: conv, composer: composerFor(demoToast) };
}

/* Screen 7 — uncertain effect, DEDICATED capture (B2-09) */
function screenUncertain() {
  const f = FIXTURES.screenUncertain;
  const conv = h("div", { class: "uix-conv" });
  const inner = h("div", { class: "uix-conv-inner" });
  inner.appendChild(C.userMessage(f.user));
  inner.appendChild(C.oiMessage({
    timeline: C.activityRow({ steps: f.steps }),
    text: f.text,
    cards: [C.effectUncertainCard({
      text: f.uncertainText,
      onVerify: () => C.toast("Verifica stato: richiesta al runtime — non disponibile in anteprima.", "info"),
      onDetails: () => openContext("Dettagli Operazione", [
        h("p", { text: "Anteprima di componente (fixture deterministica): il livello 3 — diagnostica avanzata — è visibile solo quando l'autorità del runtime lo permette." }),
        h("div", { style: "font-family:var(--oi-font-mono);font-size:12px;background:var(--oi-bg);border:1px solid var(--oi-border-subtle);border-radius:8px;padding:12px;margin-top:12px;" }, [
          h("div", { text: "correlationId: fx-s7-01" }),
          h("div", { text: "effectState: indeterminate" }),
          h("div", { text: "automaticRetry: false" }),
        ]),
      ]),
    })],
  }));
  conv.appendChild(inner);
  return { body: conv, composer: composerFor(demoToast) };
}

/* Screen 8 — thinking + expanded timeline (B2-05, UI-R06) */
function screenThinking() {
  const f = FIXTURES.screenThinking;
  const conv = h("div", { class: "uix-conv" });
  const inner = h("div", { class: "uix-conv-inner" });
  inner.appendChild(C.userMessage(f.user));
  inner.appendChild(C.oiMessage({
    elaboration: C.elaborationSummary({
      duration: f.elaboration.duration,
      goal: f.elaboration.goal,
      plan: f.elaboration.plan,
      steps: f.elaboration.steps,
      verifications: "lettura di controllo del documento: OK",
      limits: f.elaboration.limits,
      open: true,
    }),
    processing: f.processing[f.processing.length - 1],
  }));
  conv.appendChild(inner);
  return { body: conv, composer: composerFor(demoToast) };
}

/* Screen 9 — code diff (B2-15) */
function screenDiff() {
  const f = FIXTURES.screenDiff;
  const conv = h("div", { class: "uix-conv" });
  const inner = h("div", { class: "uix-conv-inner uix-conv-inner--wide" });
  inner.appendChild(C.userMessage(f.user));
  inner.appendChild(C.oiMessage({
    text: f.note,
    cards: [],
  }));
  /* diff attached as its own block after the explanation */
  const lastTurn = inner.querySelector(".uix-msg-oi");
  lastTurn.appendChild(C.diffBlock({
    diff: f.diff,
    onOpen: () => openDocumentPanel(f.diff.filename + " — modifiche proposte", [C.diffBlock({ diff: f.diff })]),
  }));
  conv.appendChild(inner);
  return { body: conv, composer: composerFor(demoToast) };
}

/* ---------------- B3 screens (REV-UI-001-06 §12) ---------------- */

/* B3-01 — OI al primo utilizzo (UI-ARCH-02 A): «Sono OI, il tuo
   assistente personale.» + central composer + initial suggestions +
   available-capability config. */
function screenB3FirstUse() {
  const wrap = h("div", { class: "uix-newconv" });
  const inner = h("div", { class: "uix-newconv-inner" });
  inner.appendChild(h("div", { class: "uix-welcome-symbol" }, [oiLogo(40, { label: "OI" })]));
  inner.appendChild(h("div", { class: "uix-greeting", text: FIRST_USE.greeting }));
  inner.appendChild(h("div", { class: "uix-greeting-sub", text: FIRST_USE.sub }));
  const centralComposer = h("div", { class: "uix-newconv-composer" }, [
    composerFor(demoToast),
  ]);
  inner.appendChild(centralComposer);
  const sugg = h("div", { class: "uix-suggestions" });
  for (const s of FIRST_USE.suggestions) {
    const cap = CAPABILITY_STATES[s.state];
    sugg.appendChild(h("button", {
      class: "uix-suggestion", type: "button",
      onclick: () => {
        const ta = content.querySelector("textarea");
        if (ta) { ta.value = s.prompt; ta.dispatchEvent(new Event("input")); ta.focus(); }
      },
    }, [
      h("span", { class: "uix-suggestion-icon" }, [icon(s.icon, 15)]),
      h("span", { class: "uix-suggestion-title", text: s.title }),
      h("span", { class: "uix-suggestion-desc", text: s.desc }),
      h("span", { class: "uix-spacer" }),
      h("span", { class: "uix-cap " + cap.cls }, [h("span", { class: "uix-cap-dot" }), h("span", { text: cap.label })]),
    ]));
  }
  inner.appendChild(sugg);
  inner.appendChild(h("div", { class: "uix-firstuse-note", text: FIRST_USE.capabilityNote }));
  wrap.appendChild(inner);
  return { body: wrap, composer: null };
}

/* shared morning/daily body (B3-02 desktop, B3-13 mobile) */
function morningBody() {
  const wrap = h("div", { class: "uix-morning" });
  const inner = h("div", { class: "uix-morning-inner" });
  inner.appendChild(h("div", { class: "uix-morning-greeting", text: MORNING.greeting }));
  inner.appendChild(h("div", { class: "uix-morning-lead", text: MORNING.lead }));
  const sec = (title, items, cls) => {
    if (!items.length) return;
    const block = h("div", { class: "uix-morning-sec" }, [
      h("div", { class: "uix-morning-sec-title", text: title }),
    ]);
    for (const it of items) {
      block.appendChild(h("div", { class: "uix-morning-item" + (cls ? " " + cls : "") }, [
        it.time ? h("span", { class: "uix-morning-time", text: it.time }) : null,
        h("div", { class: "uix-morning-item-main" }, [
          h("div", { class: "uix-morning-item-title", text: it.title }),
          it.meta ? h("div", { class: "uix-morning-item-meta", text: it.meta }) : null,
        ]),
        it.state === "verified" ? h("span", { class: "uix-st-ok" }, [icon("checkdouble", 15)]) : null,
        it.state === "authorization" ? h("span", { class: "uix-st-warn" }, [icon("key", 15)]) : null,
      ]));
    }
    inner.appendChild(block);
  };
  sec("I tuoi impegni di oggi", MORNING.commitments);
  sec("Ho terminato per te", MORNING.doneByMe.map((d) => ({ ...d, state: "verified" })));
  sec("Promemoria", MORNING.reminders);
  sec("In attesa di te", MORNING.awaiting.map((a) => ({ ...a, state: "authorization" })), "uix-morning-item--await");
  wrap.appendChild(inner);
  return wrap;
}

/* B3-02 — OI al mattino dopo settimane di utilizzo (UI-ARCH-02 B):
   not a new meeting each opening; items derived from real authorized
   updated data (declared fixture here). */
function screenB3Morning() {
  return { body: morningBody(), composer: composerFor(demoToast) };
}

/* B3-03 — unified timeline across days (UI-ARCH-03) */
function screenB3Timeline() {
  const items = [];
  for (const day of TIMELINE_DAYS.days) {
    items.push({ kind: "sep", sep: day.sep });
    items.push(...day.items);
  }
  const conv = B3.unifiedTimeline(items, { loadEarlier: TIMELINE_DAYS.loadEarlier });
  return { body: conv, composer: composerFor(demoToast) };
}

/* B3-04 — Computer → WhatsApp → Computer (UI-ARCH-04) */
function screenB3Multichannel() {
  const conv = B3.unifiedTimeline(MULTICHANNEL.items);
  conv.appendChild(h("div", { class: "uix-topics-note", text: MULTICHANNEL.note }));
  return { body: conv, composer: composerFor(demoToast) };
}

/* B3-05 — voice message with transcription */
function screenB3Voice() {
  const conv = h("div", { class: "uix-conv" });
  const inner = h("div", { class: "uix-conv-inner" });
  inner.appendChild(h("div", { class: "uix-msg-user" }, [
    h("div", { class: "uix-msg-user-col" }, [
      B3.voiceMessage(VOICE.user, { openTranscript: true }),
    ]),
  ]));
  inner.appendChild(C.oiMessage({ text: VOICE.oi }));
  inner.appendChild(h("div", { class: "uix-topics-note", text: VOICE.oiNote }));
  conv.appendChild(inner);
  return { body: conv, composer: composerFor(demoToast) };
}

/* B3-06 — two collaborators working simultaneously (UI-ARCH-05):
   ordinary view + expanded view per delegation. */
function collaboratorsBody() {
  const conv = h("div", { class: "uix-conv" });
  const inner = h("div", { class: "uix-conv-inner" });
  inner.appendChild(B3.delegationOrdinary({
    text: COLLABORATORS.ordinary.text,
    rows: COLLABORATORS.ordinary.rows,
    count: COLLABORATORS.ordinary.count,
    more: COLLABORATORS.ordinary.more,
    onMore: () => C.toast("Le attività dei collaboratori restano consultabili senza amministrarne le conversazioni.", "info"),
  }));
  for (const d of COLLABORATORS.expanded) {
    inner.appendChild(B3.delegationExpanded(d));
  }
  conv.appendChild(inner);
  return conv;
}
function screenB3Collaborators() {
  return { body: collaboratorsBody(), composer: composerFor(demoToast) };
}

/* B3-07 — collaborator detail in the side panel (UI-ARCH-05) */
function screenB3CollabPanel() {
  return {
    body: collaboratorsBody(),
    composer: composerFor(demoToast),
    afterRender: () => {
      openDocumentPanel(COLLABORATORS.panelTitle, [B3.collaboratorPanelBody(COLLABORATORS.panel)], {
        onExpand: (panel) => panel.classList.toggle("uix-context-wide"),
      });
    },
  };
}

/* B3-08 — autonomous activity completed during absence (UI-ARCH-02 D) */
function screenB3WhileAway() {
  const conv = h("div", { class: "uix-conv" });
  const inner = h("div", { class: "uix-conv-inner" });
  inner.appendChild(B3.whileYouWereAway(WHILE_AWAY));
  inner.appendChild(C.oiMessage({ text: "Buongiorno. Ho lavorato mentre eri via: ecco il riepilogo, con i collegamenti a ogni elemento." }));
  conv.appendChild(inner);
  return { body: conv, composer: composerFor(demoToast) };
}

/* B3-09 — RAG contextual reconstruction with expandable sources (UI-ARCH-07) */
function screenB3Rag() {
  const conv = h("div", { class: "uix-conv" });
  const inner = h("div", { class: "uix-conv-inner" });
  inner.appendChild(C.userMessage(RAG.user));
  inner.appendChild(B3.ragSources(RAG));
  conv.appendChild(inner);
  return { body: conv, composer: composerFor(demoToast) };
}

/* B3-10 — «Oggi» page (UI-ARCH-08) */
function screenB3Today() {
  return { body: B3.todayPage(TODAY, { dateLabel: "martedì 29 dicembre" }), composer: null };
}

/* B3-11 — delegated result + subsequent impediment (UI-ARCH-05 fundamental
   rule: the result returns with provenance + verification state and an
   impediment does NOT make it invisible). */
function screenB3DelegationImpediment() {
  const f = DELEGATION_IMPEDIMENT;
  const conv = h("div", { class: "uix-conv" });
  const inner = h("div", { class: "uix-conv-inner" });
  inner.appendChild(C.userMessage(f.user));
  inner.appendChild(C.oiMessage({ text: f.delegation.text }));
  inner.appendChild(B3.timelineEvent({ icon: "users", text: "Collaboratore «Revisione codice» avviato", time: f.delegation.started, state: "executed" }));
  inner.appendChild(B3.timelineEvent({ ...f.result, detail: f.result.detail }));
  inner.appendChild(B3.timelineEvent({ ...f.impediment, detail: f.impediment.detail }));
  inner.appendChild(C.oiMessage({ text: f.oi }));
  conv.appendChild(inner);
  return { body: conv, composer: composerFor(demoToast) };
}

/* B3-12 — topics + resuming a previous topic (UI-ARCH-03 optional grouping) */
function screenB3Topics() {
  const conv = h("div", { class: "uix-conv" });
  const inner = h("div", { class: "uix-conv-inner" });
  const bar = h("div", { class: "uix-topics-bar" }, [
    button({
      variant: "secondary", size: "sm", icon: "list", label: TOPICS.groupToggle,
      onClick: (e) => {
        const on = wrap.classList.toggle("uix-grouped");
        e.currentTarget.setAttribute("aria-pressed", String(on));
      },
    }),
    h("span", { class: "uix-spacer" }),
    button({ variant: "ghost", size: "sm", icon: "history", label: TOPICS.chronologyLink, onClick: () => C.toast("La cronologia originale è sempre accessibile: il raggruppamento è solo un'opzione di vista.", "info") }),
  ]);
  const wrap = h("div", { class: "uix-topics-wrap uix-grouped" });
  for (const t of TOPICS.topics) {
    const block = h("div", { class: "uix-topic-block" }, [
      h("div", { class: "uix-topic-head" }, [
        icon("folder", 15),
        h("span", { text: t.title }),
        t.resumed ? h("span", { class: "uix-badge uix-badge--ok", text: "Ripreso" }) : null,
      ]),
    ]);
    for (const day of t.items) {
      block.appendChild(B3.daySeparator(day.sep));
      for (const item of day.items) {
        if (item.kind === "user") block.appendChild(C.userMessage(item.text));
        else if (item.kind === "oi") block.appendChild(C.oiMessage({ text: item.text }));
        else if (item.kind === "event") block.appendChild(B3.timelineEvent(item));
      }
    }
    wrap.appendChild(block);
  }
  inner.appendChild(bar);
  inner.appendChild(wrap);
  inner.appendChild(h("div", { class: "uix-topics-note", text: TOPICS.note }));
  conv.appendChild(inner);
  return { body: conv, composer: composerFor(demoToast) };
}

/* B3-13 — daily OI on mobile (390×844) */
function screenB3MobileDaily() {
  return { body: morningBody(), composer: composerFor(demoToast) };
}

/* B3-14 — activities + collaborators on mobile */
function screenB3MobileActivities() {
  const wrap = h("div", { class: "uix-today" });
  const inner = h("div", { class: "uix-morning-inner" });
  inner.appendChild(h("div", { class: "uix-morning-greeting", style: "font-size:var(--oi-text-title);", text: "Attività" }));
  const actSec = h("div", { class: "uix-morning-sec" }, [
    h("div", { class: "uix-morning-sec-title", text: "Attività" }),
  ]);
  for (const a of MOBILE_ACTIVITIES.activities) {
    actSec.appendChild(h("div", { class: "uix-morning-item" + (a.state === "authorization" ? " uix-morning-item--await" : "") }, [
      h("div", { class: "uix-morning-item-main" }, [
        h("div", { class: "uix-morning-item-title", text: a.title }),
        h("div", { class: "uix-morning-item-meta", text: a.meta }),
      ]),
      a.state === "verified" ? h("span", { class: "uix-st-ok" }, [icon("checkdouble", 15)]) : null,
      a.state === "running" ? h("span", { class: "uix-spin" }) : null,
      a.state === "authorization" ? h("span", { class: "uix-st-warn" }, [icon("key", 15)]) : null,
    ]));
  }
  inner.appendChild(actSec);
  const colSec = h("div", { class: "uix-morning-sec" }, [
    h("div", { class: "uix-morning-sec-title", text: "Collaboratori" }),
  ]);
  for (const c of MOBILE_ACTIVITIES.collaborators) {
    colSec.appendChild(h("div", { class: "uix-morning-item" }, [
      h("span", { class: "uix-navicon" }, [icon("users", 17)]),
      h("div", { class: "uix-morning-item-main" }, [
        h("div", { class: "uix-morning-item-title", text: c.name }),
        h("div", { class: "uix-morning-item-meta", text: c.role + " · " + c.meta }),
      ]),
      c.state === "running" ? h("span", { class: "uix-spin" }) : h("span", { class: "uix-st-ok" }, [icon("check", 15)]),
    ]));
  }
  inner.appendChild(colSec);
  wrap.appendChild(inner);
  return { body: wrap, composer: composerFor(demoToast) };
}

/* B3-15 — updated mobile navigation (drawer with the UI-ARCH-01 hierarchy) */
function screenB3MobileNav() {
  return {
    body: morningBody(),
    composer: composerFor(demoToast),
    afterRender: () => { openDrawer(); },
  };
}

const SCREEN_BUILDERS = {
  "b3-01": screenB3FirstUse,
  "b3-02": screenB3Morning,
  "b3-03": screenB3Timeline,
  "b3-04": screenB3Multichannel,
  "b3-05": screenB3Voice,
  "b3-06": screenB3Collaborators,
  "b3-07": screenB3CollabPanel,
  "b3-08": screenB3WhileAway,
  "b3-09": screenB3Rag,
  "b3-10": screenB3Today,
  "b3-11": screenB3DelegationImpediment,
  "b3-12": screenB3Topics,
  "b3-13": screenB3MobileDaily,
  "b3-14": screenB3MobileActivities,
  "b3-15": screenB3MobileNav,
  s1: screenNewConversation,
  s2: screenLongConversation,
  s3: screenOperationsArtifact,
  s4: screenFullCode,
  s5: screenAuthorization,
  s6: screenDenied,
  s7: screenUncertain,
  s8: screenThinking,
  s9: screenDiff,
};

/* non-reference surfaces: honest placeholder (Fase D migration).
   Memoria, Documenti, Progetti, Connessioni, Dispositivi e Impostazioni
   rest complete in the existing WebUI (route /); no capacity is removed
   by this tranche. */
function surfacePlaceholder(label) {
  const notes = {
    Progetti: "I Progetti restano completi nella WebUI esistente (route /). In questa anteprima di riferimento la sezione è rappresentata dalla navigazione aggiornata (UI-ARCH-01); la migrazione completa avviene nelle fasi successive.",
    Memoria: "La Memoria (ricerca, aggiunte, correzioni, rimozioni governate) resta completa nella WebUI esistente. In B3 la memoria è rappresentata dalle fonti espanse della ricostruzione contestuale (B3-09).",
    Documenti: "I Documenti restano completi nella WebUI esistente. In B3 sono rappresentati dalle schede artefatto e dai risultati delegati nella timeline unificata.",
    Connessioni: "Le Connessioni (GitHub, calendario, email…) restano completi nella WebUI esistente e sono gestiti da OI conversazionalmente (connection_list/connection_set).",
    Dispositivi: "I Dispositivi collegati restano gestiti dalla WebUI esistente (route /). In B3 la provenienza dei messaggi è determinata dal runtime (UI-ARCH-04).",
    Impostazioni: "In questa anteprima di riferimento, Memoria, Strumenti, Registro, Permessi e Connessioni convergono nelle Impostazioni o nei menu contestuali: la migrazione completa avviene nella Fase D. Nessuna capacità viene rimossa.",
  };
  return h("div", { class: "uix-empty-surface" }, [
    h("div", { class: "uix-empty-title", text: label }),
    h("div", { class: "uix-empty-note", text: notes[label] || "Questa superficie sarà migrata nel nuovo design nelle fasi successive. La funzionalità attuale resta completa e raggiungibile dalla WebUI esistente (route /). Nessuna capacità viene rimossa da questa tranche." }),
  ]);
}

/* ---------------- render ---------------- */
function render() {
  syncToolbarPressed();
  toolbar.style.display = state.present ? "none" : "";
  banner.style.display = state.present ? "none" : "";
  demoChip.style.display = state.present ? "" : "none";
  renderSidebar();
  renderHeader();
  content.innerHTML = "";
  closeContext();
  const mobile = isMobile();
  shell.classList.toggle("uix-mobile", mobile);
  root.classList.toggle("uix-present", state.present);
  if (!state.drawer) {
    sidebar.classList.remove("uix-open");
    drawerBackdrop.classList.remove("uix-open");
  }
  content.appendChild(banner);
  if (state.navPlaceholder) {
    const label = OI_GROUP.concat(PERSONAL_GROUP, BOTTOM_NAV).find((i) => i.id === state.navPlaceholder);
    content.appendChild(surfacePlaceholder(label ? label.label : state.navPlaceholder));
    return;
  }
  const built = (SCREEN_BUILDERS[state.screen] || SCREEN_BUILDERS["b3-02"])();
  content.appendChild(built.body);
  if (built.composer) content.appendChild(built.composer);
  if (built.afterRender) built.afterRender();
  if (mobile) content.querySelector(".uix-conv, .uix-newconv, .uix-morning, .uix-today")?.scrollTo(0, 0);
  if (state.drawer && mobile) { sidebar.classList.add("uix-open"); drawerBackdrop.classList.add("uix-open"); }
}

/* ---------------- boot ---------------- */
(function boot() {
  let pref = "dark";
  try { pref = localStorage.getItem(THEME_KEY) || "dark"; } catch { /* ok */ }
  if (params.get("theme")) pref = params.get("theme");
  state.theme = pref;
  applyTheme(pref === "light" ? "light" : pref === "system" ? "system" : "dark");
  if (paramBool("present")) { state.present = true; }
  render();
})();
