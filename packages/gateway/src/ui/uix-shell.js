/* OI-UI-001 FASE C — real SPA integration (REV-UI-001-09, C01..C10 +
   UI-C-R01..R08). Production shell of the REAL WebUI: it reuses the FROZEN
   B2 design system (uix-primitives.js / uix-chat.js / uix-tokens.css /
   uix-base.css), the B3 components (uix-b3.js / uix-b3.css) and the REAL
   browser client (client.js: persistent ws + rpc + events).

   HARD CONSTRAINTS honoured here:
   - no arbitrary session aggregation in the browser; no isolated-session
     retrieval to assemble the timeline artificially; no authorization
     deduced from the frontend; no simulated functionality on the production
     path; no loss of the previous WebUI (it stays fully reachable from
     «WebUI classica»); no isolation-guarantee changes; no vLLM changes.
   - CONT-001 is NOT implemented (HOLD): every CONT-001-dependent surface
     is left to a later explicit contract; nothing here waits for it.
   - every RPC failure is caught and rendered as an honest state (never a
     console error, never a fake success). */

import { h, icon, button, oiLogo, menu, copyText } from "./uix-primitives.js";
import * as C from "./uix-chat.js";
import * as B3 from "./uix-b3.js";

/* ---------------- small helpers ---------------- */
const $ = (sel, el) => (el || document).querySelector(sel);
function rpc(method, params) { return window.OH.rpc(method, params); }
function fmtTime(ts) {
  try { return new Date(ts).toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" }); }
  catch { return ""; }
}
function fmtDate(ts) {
  try { return new Date(ts).toLocaleDateString("it-IT", { day: "numeric", month: "long", year: "numeric" }); }
  catch { return ""; }
}
function fmtAgo(ts) {
  if (!ts) return "—";
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (s < 60) return "poco fa";
  const m = Math.floor(s / 60);
  if (m < 60) return m + (m === 1 ? " minuto fa" : " minuti fa");
  const ho = Math.floor(m / 60);
  if (ho < 24) return ho + (ho === 1 ? " ora fa" : " ore fa");
  const g = Math.floor(ho / 24);
  return g + (g === 1 ? " giorno fa" : " giorni fa");
}
function fmtSize(n) {
  if (typeof n !== "number" || !isFinite(n) || n < 0) return "";
  if (n > 1048576) return (n / 1048576).toFixed(1).replace(".", ",") + " MB";
  if (n > 1024) return Math.round(n / 1024) + " KB";
  return n + " B";
}
function dayLabel(ts) {
  const d = new Date(ts);
  const now = new Date();
  const same = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (same(d, now)) return "Oggi";
  const y = new Date(now); y.setDate(y.getDate() - 1);
  if (same(d, y)) return "Ieri";
  const base = d.toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long" });
  return d.getFullYear() === now.getFullYear() ? base : base + " " + d.getFullYear();
}
function isToday(ts) { return dayLabel(ts) === "Oggi"; }

/* ---------------- state ---------------- */
const S = {
  view: "oi",
  sessionId: null,
  sessions: [],
  entries: [],
  earliest: 0,
  loadingHistory: false,
  streaming: false,
  streamBuf: "",
  reasonBuf: "",
  everOpen: false,
  offlineSince: 0,
  agents: [],
  schedules: [],
  devices: [],
  pendings: [],
  memories: [],
  settings: null,
  panel: null,
  collapsed: false,
  drawer: false,
  theme: "system",
  query: "",
  voiceState: "idle",
};
const PAGE = 50;

/* ---------------- theme ---------------- */
const THEME_KEY = "uix-theme-pref";
function applyTheme(pref) {
  S.theme = pref;
  const mq = window.matchMedia("(prefers-color-scheme: light)");
  const resolve = () => {
    let t = pref;
    if (pref === "system") t = mq.matches ? "light" : "dark";
    document.documentElement.dataset.theme = t === "light" ? "light" : "dark";
  };
  resolve();
  mq.onchange = () => { if (pref === "system") resolve(); };
  try { localStorage.setItem(THEME_KEY, pref); } catch { /* storage may be unavailable */ }
}
function isMobile() { return window.innerWidth < 768; }

/* ---------------- root shell DOM ---------------- */
const root = h("div", { class: "uix-root uix-fasec", style: "height:100dvh;display:flex;flex-direction:column;overflow:hidden;" });
const shellEl = h("div", { class: "uix-shell", style: "flex:1;min-height:0;" });
const sidebar = h("aside", { class: "uix-sidebar", "aria-label": "Navigazione" });
const drawerBackdrop = h("div", { class: "uix-drawer-backdrop", onclick: () => closeDrawer() });
const main = h("div", { class: "uix-main" });
const header = h("header", { class: "uix-header" });
const content = h("div", { class: "uix-content" });
const contextPanel = h("div", { class: "uix-context", "aria-label": "Pannello laterale" });
main.appendChild(header);
main.appendChild(content);
shellEl.appendChild(sidebar);
shellEl.appendChild(drawerBackdrop);
shellEl.appendChild(main);
shellEl.appendChild(contextPanel);
root.appendChild(shellEl);

function closeDrawer() {
  sidebar.classList.remove("uix-open");
  drawerBackdrop.classList.remove("uix-open");
  S.drawer = false;
}
function openDrawer() {
  sidebar.classList.add("uix-open");
  drawerBackdrop.classList.add("uix-open");
  S.drawer = true;
}

/* ---------------- navigation model (UI-ARCH-01, UI-C-R03) ----------------
   The «OI» entry carries NO group header above it (UI-C-R03). Nav state is
   the ACTIVE view and nothing else (UI-C-R03: in the B3 reference the
   sidebar highlighted «OI» while «Oggi» was the active page). */
const NAV = [
  { id: "oi", label: "OI", icon: "sparkle" },
  { id: "oggi", label: "Oggi", icon: "calendar" },
  { id: "attivita", label: "Attività", icon: "list" },
  { id: "collaboratori", label: "Collaboratori", icon: "users" },
  { id: "memoria", label: "Memoria", icon: "brain" },
  { id: "dispositivi", label: "Dispositivi", icon: "phone" },
  { id: "impostazioni", label: "Impostazioni", icon: "settings" },
];
/* Previous surfaces: fully preserved, reachable in ONE hop from the
   «WebUI classica» (no functionality is lost; the previous WebUI keeps its
   own complete implementation). */
const LEGACY_LINKS = [
  ["Panoramica", "overview"], ["Tempo reale", "realtime"], ["Sessioni", "sessions"],
  ["Assistenti", "minions"], ["Pianificazione", "scheduler"], ["Iniziativa", "initiative"],
  ["Strumenti", "tools"], ["Progetti", "projects"], ["Quello che vedo", "self"],
  ["Connessioni", "connections"], ["Registro", "logs"],
];

function navItemButton(it) {
  const active = S.view === it.id;
  return h("button", {
    class: "uix-navitem", type: "button",
    "aria-current": active ? "page" : undefined,
    title: S.collapsed ? it.label : undefined,
    onclick: () => { goView(it.id); },
  }, [
    h("span", { class: "uix-navicon" }, [icon(it.icon, 19)]),
    S.collapsed ? null : h("span", { class: "uix-navitem-main" }, [h("span", { text: it.label })]),
  ]);
}

/* «Scrivi a OI» (UI-C-R03): composition icon (NOT «+»), returns to the
   MAIN session and focuses the composer PRESERVING the history. */
function writeButton(opts = {}) {
  const go = () => {
    goView("oi");
    closeDrawer();
    setTimeout(() => {
      const ta = content.querySelector(".uix-composer textarea");
      if (ta) ta.focus();
    }, 60);
  };
  return button({
    variant: "primary", label: opts.iconOnly ? undefined : "Scrivi a OI", iconOnly: !!opts.iconOnly,
    icon: "compose", tooltip: "Scrivi a OI", "aria-label": "Scrivi a OI — torna alla conversazione principale",
    onClick: go,
  });
}

function renderSidebar() {
  sidebar.innerHTML = "";
  sidebar.classList.toggle("uix-collapsed", S.collapsed && !isMobile());

  const top = h("div", { class: "uix-sidebar-top" });
  top.appendChild(h("div", { class: "uix-brand" }, [
    h("span", { class: "uix-logo" }, [oiLogo(24, { label: "OI" })]),
    S.collapsed ? null : h("span", { class: "uix-brand-name", text: "OI" }),
    h("span", { class: "uix-spacer" }),
    button({
      variant: "ghost", size: "sm", iconOnly: true, icon: S.collapsed ? "chevronright" : "compress",
      tooltip: S.collapsed ? "Espandi barra laterale" : "Comprimi barra laterale",
      "aria-label": S.collapsed ? "Espandi barra laterale" : "Comprimi barra laterale",
      onClick: () => { S.collapsed = !S.collapsed; renderSidebar(); },
    }),
  ]));
  top.appendChild(writeButton({ iconOnly: S.collapsed }));
  if (!S.collapsed) {
    const searchWrap = h("div", { class: "uix-search" }, [
      icon("search", 14),
      h("input", {
        class: "uix-search-input", type: "search", placeholder: "Cerca nelle conversazioni",
        "aria-label": "Cerca nelle conversazioni (ricerca autorizzata)",
        value: S.query,
        oninput: (e) => { S.query = e.target.value; },
        onkeydown: (e) => { if (e.key === "Enter") runSearch(); },
      }),
    ]);
    top.appendChild(searchWrap);
    if (S.query.trim()) top.appendChild(searchResultsHost());
  }
  sidebar.appendChild(top);

  /* nav — NO «OI» group header (UI-C-R03) */
  const nav = h("nav", { class: "uix-nav", "aria-label": "Sezioni" });
  const group = h("div", { class: "uix-nav-group" });
  for (const it of NAV) group.appendChild(navItemButton(it));
  nav.appendChild(group);

  /* dynamic «In corso»: REAL running delegations only; disappears when
     empty (first use can NEVER show an activity in progress). */
  const running = S.agents.filter((a) => ["running", "queued", "waiting"].includes(a.status));
  if (running.length && !S.collapsed) {
    nav.appendChild(h("div", { class: "uix-nav-group-label" }, [h("span", { text: "In corso" })]));
    const g2 = h("div", { class: "uix-nav-group" });
    for (const a of running.slice(0, 4)) {
      g2.appendChild(h("button", {
        class: "uix-navitem", type: "button",
        onclick: () => { goView("collaboratori"); openCollaboratorPanel(a); },
      }, [
        h("span", { class: "uix-navicon" }, [h("span", { class: "uix-spin" })]),
        h("span", { class: "uix-navitem-main" }, [
          h("span", { text: a.title || a.task || "Attività" }),
          h("span", { class: "uix-nav-item-meta", text: "In esecuzione" }),
        ]),
      ]));
    }
    nav.appendChild(g2);
  }

  /* authorized recent conversations (sessions.list — runtime-provided) */
  if (!S.collapsed) {
    nav.appendChild(h("div", { class: "uix-nav-group-label" }, [h("span", { text: "Conversazioni" })]));
    const g3 = h("div", { class: "uix-nav-group" });
    const recent = recentSessions();
    if (!recent.length) {
      g3.appendChild(h("div", { class: "uix-nav-empty", text: "Ancora nessuna conversazione." }));
    }
    for (const s of recent) {
      g3.appendChild(h("button", {
        class: "uix-navitem" + (s.id === S.sessionId && S.view === "oi" ? " uix-navitem--on" : ""), type: "button",
        onclick: () => { openSession(s.id); goView("oi"); closeDrawer(); },
      }, [
        h("span", { class: "uix-navicon" }, [icon("doc", 16)]),
        h("span", { class: "uix-navitem-main" }, [h("span", { text: s.title || s.id })]),
      ]));
    }
    nav.appendChild(g3);
  }
  sidebar.appendChild(nav);

  /* bottom: legacy surfaces (preserved), connection, theme */
  const foot = h("div", { class: "uix-sidebar-foot" });
  if (!S.collapsed) {
    const legacy = h("details", { class: "uix-legacy" }, [
      h("summary", {}, [icon("panel", 14), h("span", { text: "Altro" }), h("span", { class: "uix-chev" }, [icon("chevrondown", 12)])]),
      h("div", { class: "uix-legacy-list" }, LEGACY_LINKS.map(([label]) =>
        h("div", { class: "uix-legacy-row" }, [h("span", { text: label })]))),
      h("a", { class: "uix-legacy-open", href: "/assets/classica.html", text: "Apri la WebUI classica" }),
    ]);
    foot.appendChild(legacy);
  }
  foot.appendChild(h("div", { class: "uix-profile" }, [
    h("span", { class: "uix-avatar", text: "O", "aria-hidden": "true" }),
    S.collapsed ? null : h("div", { class: "uix-profile-main" }, [
      h("div", { class: "uix-profile-name", text: "OI" }),
      h("div", { class: "uix-profile-conn" }, [
        h("span", { class: "uix-conn-dot" + (S.everOpen ? " uix-conn-dot--on" : "") }),
        h("span", { text: S.everOpen ? "Connesso" : "In connessione…" }),
      ]),
    ]),
  ]));
  foot.appendChild(h("div", { class: "uix-foot-actions" }, [
    button({
      variant: "ghost", size: "sm", iconOnly: true, icon: "sun", tooltip: "Cambia tema",
      onClick: (e) => menu(e.currentTarget, [
        { label: "Chiaro", icon: "sun", onClick: () => { applyTheme("light"); renderSidebar(); } },
        { label: "Scuro", icon: "moon", onClick: () => { applyTheme("dark"); renderSidebar(); } },
        { label: "Sistema", icon: "monitor", onClick: () => { applyTheme("system"); renderSidebar(); } },
      ], { align: "left" }),
    }),
  ]));
  sidebar.appendChild(foot);
}

function recentSessions() {
  return S.sessions
    .filter((s) => !s.archived && s.chat !== false)
    .sort((a, b) => ((b.lastActiveAt || b.createdAt) || 0) - ((a.lastActiveAt || a.createdAt) || 0))
    .slice(0, 8);
}

function searchResultsHost() {
  const host = h("div", { class: "uix-search-results", id: "uix-search-results" });
  /* results are filled by runSearch() (real sessions.search RPC) */
  return host;
}
let searchSeq = 0;
async function runSearch() {
  const q = S.query.trim();
  /* the results host is created on demand: the sidebar is re-rendered by
     the shell, but a typing burst must never lose the results container */
  let host = $("#uix-search-results");
  if (!host) {
    const top = $(".uix-sidebar-top");
    const searchWrap = top ? top.querySelector(".uix-search") : null;
    if (!top || !searchWrap) return;
    host = h("div", { class: "uix-search-results", id: "uix-search-results" });
    searchWrap.after(host);
  }
  host.innerHTML = "";
  if (!q) return;
  const mine = ++searchSeq;
  try {
    const hits = await rpc("sessions.search", { q, limit: 20 }) || [];
    if (mine !== searchSeq) return;
    host.innerHTML = "";
    if (!hits.length) {
      host.appendChild(h("div", { class: "uix-nav-empty", text: "Nessuna conversazione trovata." }));
      return;
    }
    for (const hit of hits) {
      host.appendChild(h("button", {
        class: "uix-search-hit", type: "button",
        onclick: () => { openSession(String(hit.id)); goView("oi"); closeDrawer(); },
      }, [
        h("div", { class: "uix-search-hit-title", text: hit.title || String(hit.id) }),
        hit.snippet ? h("div", { class: "uix-search-hit-snippet", text: String(hit.snippet).slice(0, 90) }) : null,
      ]));
    }
  } catch (e) {
    if (mine !== searchSeq) return;
    host.innerHTML = "";
    host.appendChild(h("div", { class: "uix-nav-empty", text: "Ricerca non riuscita. Riprova." }));
  }
}

/* ---------------- header ---------------- */
function renderHeader() {
  header.innerHTML = "";
  if (isMobile()) {
    header.appendChild(button({ variant: "ghost", size: "sm", iconOnly: true, icon: "menu", tooltip: "Menu", onClick: openDrawer }));
  }
  const current = NAV.find((i) => i.id === S.view);
  header.appendChild(h("div", { class: "uix-header-title", text: current ? current.label : "OI" }));
  header.appendChild(h("span", { class: "uix-spacer" }));
  header.appendChild(h("span", {
    class: "uix-badge " + (S.everOpen ? "uix-badge--ok" : "uix-badge--muted"),
    text: S.everOpen ? "connesso" : "non connesso",
  }));
}

/* ---------------- view routing ---------------- */
function goView(id) {
  S.view = id;
  closeDrawer();
  render();
  if (id === "oggi") loadOggi();
  if (id === "attivita") loadAttivita();
  if (id === "collaboratori") loadCollaboratori();
  if (id === "memoria") loadMemoria();
  if (id === "dispositivi") loadDispositivi();
}

function render() {
  renderSidebar();
  renderHeader();
  content.innerHTML = "";
  if (S.view === "oi") renderConversation();
  else if (S.view === "oggi") content.appendChild(h("div", { class: "uix-view-host", id: "uix-oggi-host" }));
  else if (S.view === "attivita") content.appendChild(h("div", { class: "uix-view-host", id: "uix-attivita-host" }));
  else if (id2view("collaboratori")) content.appendChild(h("div", { class: "uix-view-host", id: "uix-collaboratori-host" }));
  else if (S.view === "memoria") content.appendChild(h("div", { class: "uix-view-host", id: "uix-memoria-host" }));
  else if (S.view === "dispositivi") content.appendChild(h("div", { class: "uix-view-host", id: "uix-dispositivi-host" }));
  else if (S.view === "impostazioni") renderImpostazioni();
}
function id2view(x) { return S.view === x; }

/* ---------------- conversation (C02/C03) ----------------
   The conversation stays CENTRAL (UI-C-R01): the main screen privileges
   natural communication; the full detail lives in «Oggi». */
let logHost = null;
let composerHost = null;

function renderConversation() {
  const wrap = h("div", { class: "uix-conversation" }, []);
  logHost = h("div", { class: "uix-conversation-log", id: "uix-conversation-log", role: "log", "aria-label": "Conversazione" });
  composerHost = h("div", { class: "uix-conversation-composer", id: "uix-conversation-composer" });
  wrap.appendChild(logHost);
  wrap.appendChild(composerHost);
  content.appendChild(wrap);
  renderComposer();
  renderLog();
}

function renderComposer() {
  if (!composerHost) return;
  composerHost.innerHTML = "";
  composerHost.appendChild(C.composer({
    mobile: isMobile(),
    placeholder: "Scrivi a OI…",
    streaming: S.streaming,
    onSend: (v) => sendMessage(v),
    onStop: () => stopGeneration(),
    onMic: (e, btn) => micToggle(btn),
    voiceStateLabel: S.voiceState === "recording" ? "registrazione in corso — premi di nuovo per fermare" : "detta vocale",
    /* C04 allegati: no upload path exists in this runtime version — an
       honest disabled state, never a simulated affordance. */
    attachDisabled: true,
    attachTooltip: "Invio allegati non disponibile in questa versione: i file che preparo compaiono come schede nella conversazione.",
    hint: "Invio per inviare · Maiusc+Invio per andare a capo",
  }));
}

function emptyConversationNode() {
  return h("div", { class: "uix-empty-conv" }, [
    h("div", { class: "uix-empty-conv-title", text: "Sono OI, il tuo assistente personale." }),
    h("div", { class: "uix-empty-conv-sub", text: "Scrivi quando vuoi: la conversazione resta qui, con la sua cronologia." }),
  ]);
}

function renderLog() {
  if (!logHost) return;
  logHost.innerHTML = "";
  if (!S.sessionId) {
    logHost.appendChild(emptyConversationNode());
    return;
  }
  if (!S.entries.length) {
    logHost.appendChild(h("div", { class: "uix-empty-conv" }, [
      h("div", { class: "uix-empty-conv-sub", text: "Ancora nessun messaggio in questa conversazione. Scrivi pure: sono qui." }),
    ]));
    return;
  }
  /* chronology is the backbone: day separators (B3.daySeparator) */
  let lastDay = null;
  for (const e of S.entries) {
    const label = e.ts ? dayLabel(e.ts) : null;
    if (label && label !== lastDay) {
      logHost.appendChild(B3.daySeparator(label));
      lastDay = label;
    }
    for (const node of entryNodes(e)) logHost.appendChild(node);
  }
  if (S.earliest) {
    logHost.insertBefore(h("div", { class: "uix-load-earlier" }, [
      button({
        variant: "ghost", size: "sm", label: "Carica i messaggi precedenti", icon: "history",
        disabled: S.loadingHistory,
        onClick: () => loadEarlier(),
      }),
    ]), logHost.firstChild);
  }
  scrollLogToEnd();
}

function scrollLogToEnd() {
  if (logHost) requestAnimationFrame(() => { logHost.scrollTop = logHost.scrollHeight; });
}

/* ---------------- history rendering (C02/C04/C05) ---------------- */
/* Ordinary-surface exclusions (UI-16): the raw placeholders and stack
   traces NEVER appear on the ordinary surface. */
const PLACEHOLDERS = ["(empty reply)", "(stopped)"];
function humanText(t) {
  const s = String(t == null ? "" : t);
  if (PLACEHOLDERS.includes(s.trim())) return "";
  return s;
}

function entryNodes(e) {
  const nodes = [];
  const text = humanText(e.text);
  if (e.role === "user") {
    nodes.push(C.userMessage(text || "—"));
    return nodes;
  }
  /* assistant turn */
  const cards = [];
  const stopReason = String(e.stopReason || "");
  const outcome = e.outcome && typeof e.outcome === "object" ? e.outcome : null;
  const effectState = outcome ? String(outcome.effectState || outcome.state || "") : "";
  if (stopReason === "error" || /^tool error:/i.test(text)) {
    cards.push(C.errorNotice({
      title: "Operazione non riuscita",
      body: "Non sono riuscito a portare a termine l'operazione. La conversazione è conservata: puoi riprovare.",
      actions: [
        { variant: "primary", label: "Riprova", onClick: () => regenerateLast() },
        { variant: "ghost", label: "Dettagli", onClick: () => openDetailsPanel(e) },
      ],
    }));
  } else if (effectState === "uncertain" || effectState === "unknown") {
    /* UI-C-R02: the uncertain effect state gets a natural formulation */
    cards.push(C.effectUncertainCard({
      text: "Non ho ricevuto conferma della modifica. Per evitare duplicazioni non la ripeto automaticamente.",
      onVerify: () => regenerateLast(),
      onDetails: () => openDetailsPanel(e),
    }));
  }
  const steps = (e.steps || []).map((st) => ({
    tool: st.tool,
    label: C.toolTranslations[st.tool] || st.tool || "Operazione",
    state: stopReason === "error" ? "uncertain" : "executed",
    details: st.args && typeof st.args === "object" ? { l2: prettyArgs(st.args) } : null,
  }));
  if (steps.length) {
    nodes.push(C.activityRow({ steps }));
  }
  if (e.reasoning) {
    nodes.push(h("details", { class: "uix-reasoning" }, [
      h("summary", {}, [h("span", { text: "Sto pensando…" })]),
      h("div", { class: "uix-reasoning-body" }, [h("p", { text: String(e.reasoning).slice(0, 6000) })]),
    ]));
  }
  const artifacts = [];
  for (const f of e.files || []) {
    if (f && f.kind === "audio") artifacts.push(voicePlayer(f));
    else if (f && f.path) artifacts.push(fileArtifactCard(f));
  }
  nodes.push(C.oiMessage({
    text: text,
    cards: cards,
    artifacts: artifacts,
  }));
  return nodes;
}

function prettyArgs(args) {
  const out = {};
  for (const [k, v] of Object.entries(args)) {
    const s = typeof v === "string" ? v : JSON.stringify(v);
    out[k] = s.length > 160 ? s.slice(0, 159) + "…" : s;
  }
  return out;
}

function fileUrl(f) {
  const tok = encodeURIComponent(window.OH.getToken() || "");
  return f.url + "&token=" + tok;
}

function fileArtifactCard(f) {
  const kindMap = { image: "image", audio: "audio", video: "audio", markdown: "markdown", text: "text", pdf: "pdf", code: "code", table: "table", archive: "archive" };
  return C.artifactCard({
    name: f.title || f.name || "Documento",
    kind: kindMap[f.kind] || "generic",
    type: f.mime || f.kind || "File",
    size: fmtSize(f.size),
    verified: null,
    onOpen: () => openArtifactPanel(f),
    onDownload: () => {
      try { window.open(fileUrl(f) + "&download=1", "_blank"); } catch { C.toast("Download non disponibile.", "err"); }
    },
  });
}

/* ---------------- send / stream / stop (C03) ---------------- */
async function sendMessage(text) {
  if (!S.sessionId) {
    C.toast("Nessuna conversazione attiva: crea o apri una conversazione dalla barra laterale.", "info");
    return;
  }
  if (S.streaming) return;
  S.streaming = true;
  S.streamBuf = "";
  S.reasonBuf = "";
  /* optimistic user bubble (the runtime records the same message) */
  S.entries.push({ role: "user", text: text, ts: Date.now(), seq: -Date.now() });
  renderLog();
  renderComposer();
  try {
    const r = await rpc("chat.send", { sessionId: S.sessionId, message: text });
    const finalText = humanText(r && r.text ? r.text : "");
    if (finalText) {
      /* the authoritative final text replaces the streamed buffer */
      S.entries.push({ role: "assistant", text: finalText, ts: Date.now(), seq: -Date.now() - 1 });
    }
  } catch (err) {
    S.entries.push({
      role: "assistant", ts: Date.now(), seq: -Date.now() - 1, stopReason: "error",
      text: String((err && err.message) || err || "errore"),
    });
  }
  S.streaming = false;
  S.streamBuf = "";
  S.reasonBuf = "";
  renderLog();
  renderComposer();
  refreshSessions();
}

async function stopGeneration() {
  if (!S.streaming || !S.sessionId) return;
  try { await rpc("chat.abort", { sessionId: S.sessionId }); } catch { /* the runtime decides; the UI never fakes the outcome */ }
}

async function regenerateLast() {
  if (!S.sessionId) return;
  try {
    const r = await rpc("chat.regenerate", { sessionId: S.sessionId });
    const finalText = humanText(r && r.text ? r.text : "");
    if (finalText) S.entries.push({ role: "assistant", text: finalText, ts: Date.now(), seq: -Date.now() - 1 });
    renderLog();
  } catch (err) {
    C.toast("Riprova non riuscita: " + String((err && err.message) || err), "err");
  }
}

async function loadEarlier() {
  if (!S.earliest || S.loadingHistory || !S.sessionId) return;
  S.loadingHistory = true;
  renderLog();
  const prevHeight = logHost ? logHost.scrollHeight - logHost.scrollTop : 0;
  try {
    const older = await rpc("chat.history", { sessionId: S.sessionId, limit: PAGE, since: S.earliest });
    if (older && older.length) {
      S.entries = older.concat(S.entries);
      S.earliest = older.length >= PAGE ? older[0].seq : 0;
      renderLog();
      if (logHost) logHost.scrollTop = logHost.scrollHeight - prevHeight;
    } else {
      S.earliest = 0;
      renderLog();
    }
  } catch {
    renderLog();
  }
  S.loadingHistory = false;
}

/* ---------------- streaming events ----------------
   chat.stream carries {sessionId, tok, reasoning}: the buffer is rendered
   with the REAL markdown renderer (C04). */
function onStreamEvent(data) {
  if (!S.streaming || !data || data.sessionId !== S.sessionId) return;
  if (data.reasoning) {
    S.reasonBuf += String(data.reasoning || "");
  } else if (data.tok) {
    S.streamBuf += String(data.tok);
  }
  renderStreamingBubble();
}

function renderStreamingBubble() {
  if (!logHost) return;
  let host = $("#uix-stream-bubble", logHost);
  if (!host) {
    host = h("div", { class: "uix-msg-oi uix-stream", id: "uix-stream-bubble" });
    logHost.appendChild(host);
  }
  host.innerHTML = "";
  if (S.reasonBuf) {
    host.appendChild(h("details", { class: "uix-reasoning", open: true }, [
      h("summary", {}, [h("span", { text: "Sto pensando…" })]),
      h("div", { class: "uix-reasoning-body" }, [h("p", { text: S.reasonBuf.slice(-4000) })]),
    ]));
  }
  host.appendChild(C.processingStatus("Sto rispondendo…"));
  if (S.streamBuf) {
    host.appendChild(h("div", { class: "uix-msg-body" }, [C.renderMarkdown(S.streamBuf)]));
  }
  scrollLogToEnd();
}

/* ---------------- sessions (C02: authorized history) ---------------- */
async function refreshSessions() {
  try {
    S.sessions = await rpc("sessions.list", {}) || [];
  } catch { S.sessions = S.sessions || []; }
  /* the MAIN session: the runtime's core session, else the most recent */
  if (!S.sessionId) {
    const core = S.sessions.find((s) => s.kind === "core" && !s.archived);
    const recent = recentSessions()[0];
    const pick = core || recent;
    if (pick) S.sessionId = pick.id;
  }
  renderSidebar();
}

async function openSession(sessionId) {
  if (!sessionId || sessionId === S.sessionId) { render(); return; }
  S.sessionId = sessionId;
  S.entries = [];
  S.earliest = 0;
  render();
  try {
    const h = await rpc("chat.history", { sessionId: sessionId, limit: PAGE });
    /* the session may have been closed/renamed while loading */
    if (sessionId !== S.sessionId) return;
    S.entries = Array.isArray(h) ? h : [];
    if (S.entries.length >= PAGE) S.earliest = S.entries[0].seq;
    renderLog();
    renderSidebar();
  } catch (err) {
    if (logHost) {
      logHost.innerHTML = "";
      logHost.appendChild(h("div", { class: "uix-empty-conv" }, [
        h("div", { class: "uix-empty-conv-sub", text: "Non sono riuscito a caricare la cronologia di questa conversazione. Riprova o apri un'altra conversazione." }),
      ]));
    }
  }
}

/* ---------------- voice (R06): real dictation over voice.asr ----------------
   The recording pipeline is the REAL one (microphone → wav → voice.asr,
   the same endpoint the previous WebUI uses). A transcription correction
   NEVER becomes a permanent personal memory by itself: the shell only
   inserts the text into the composer — the user decides what to send, and
   nothing is written to memory from this surface. */
const VM = { recording: false, ctx: null, proc: null, stream: null, chunks: [], rate: 16000 };

async function micToggle(btn) {
  if (VM.recording) { vmFinish(btn); return; }
  await vmStart(btn);
}

async function vmStart(btn) {
  try {
    VM.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch {
    C.toast("Microfono non disponibile: la dettatura non è possibile in questo contesto.", "err");
    return;
  }
  VM.chunks = [];
  try {
    VM.ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: VM.rate });
    const src = VM.ctx.createMediaStreamSource(VM.stream);
    VM.proc = VM.ctx.createScriptProcessor(4096, 1, 1);
    VM.proc.onaudioprocess = (ev) => {
      if (!VM.recording) return;
      const data = ev.inputBuffer.getChannelData(0);
      VM.chunks.push(new Float32Array(data));
    };
    src.connect(VM.proc);
    VM.proc.connect(VM.ctx.destination);
    VM.recording = true;
    S.voiceState = "recording";
    if (btn) { btn.classList.add("uix-mic-recording"); btn.title = "Ferma la registrazione"; }
    C.toast("Registrazione in corso: premi di nuovo il microfono per terminare.", "info");
  } catch (e) {
    vmCleanup();
    C.toast("Registrazione non disponibile in questo-browser: " + String((e && e.message) || e), "err");
  }
}

function vmCleanup() {
  VM.recording = false;
  S.voiceState = "idle";
  try { if (VM.proc) { VM.proc.disconnect(); VM.proc.onaudioprocess = null; } } catch { /* already gone */ }
  try { if (VM.ctx) VM.ctx.close(); } catch { /* already closed */ }
  try { if (VM.stream) VM.stream.getTracks().forEach((t) => t.stop()); } catch { /* already stopped */ }
  VM.proc = null; VM.ctx = null; VM.stream = null;
  document.querySelectorAll(".uix-mic-recording").forEach((b) => { b.classList.remove("uix-mic-recording"); b.title = "Detta vocale"; });
}

function encodeWav(samples, rate) {
  let total = 0;
  for (const c of samples) total += c.length;
  const buf = new ArrayBuffer(44 + total * 2);
  const view = new DataView(buf);
  const wstr = (o, s) => { for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i)); };
  wstr(0, "RIFF"); view.setUint32(4, 36 + total * 2, true); wstr(8, "WAVE"); wstr(12, "fmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  wstr(36, "data"); view.setUint32(40, total * 2, true);
  let off = 44;
  for (const c of samples) {
    for (let i = 0; i < c.length; i++, off += 2) {
      const s = Math.max(-1, Math.min(1, c[i]));
      view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
  }
  return buf;
}

async function vmFinish(btn) {
  if (!VM.recording) return;
  const chunks = VM.chunks;
  const rate = VM.rate;
  vmCleanup();
  if (btn) { btn.title = "Detta vocale"; }
  renderComposer();
  if (!chunks.length) { C.toast("Nessun audio registrato.", "info"); return; }
  let buf;
  try { buf = encodeWav(chunks, rate); } catch { C.toast("Audio non interpretabile: riprova.", "err"); return; }
  let bin = "";
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  const b64 = btoa(bin);
  C.toast("Trascrizione in corso…", "info");
  try {
    const r = await rpc("voice.asr", { audio: b64 });
    const txt = String((r && r.text) || "").trim();
    if (!txt) { C.toast("Non ho riconosciuto nulla: riprova.", "info"); return; }
    const ta = content.querySelector(".uix-composer textarea");
    if (ta) {
      ta.value = (ta.value ? ta.value + " " : "") + txt;
      ta.dispatchEvent(new Event("input", { bubbles: true }));
      ta.focus();
    }
    C.toast("Detta aggiunta al messaggio: controlla e invia.", "ok");
  } catch (e) {
    /* honest failed/unavailable transcription state (R06) */
    C.toast("Trascrizione non riuscita: il servizio vocale non è disponibile al momento.", "err");
  }
}

/* voice player for a REAL audio artifact (R06): play/pause, proportional
   waveform, temporal advance, duration, speed 1×/1,5×/2×, compressible
   transcription, provenance; failed/unavailable transcription stated. */
function voicePlayer(f) {
  const audio = h("audio", { preload: "metadata", src: fileUrl(f) });
  audio.setAttribute("aria-label", "Messaggio vocale");
  const playBtn = button({ variant: "secondary", iconOnly: true, icon: "send", tooltip: "Riproduci il messaggio vocale", "aria-label": "Riproduci il messaggio vocale" });
  playBtn.innerHTML = "";
  playBtn.appendChild(icon("send", 15));
  const barsHost = h("div", { class: "uix-voice-bars", "aria-hidden": "true" });
  const timeEl = h("span", { class: "uix-voice-time", text: "0:00" });
  let barCount = 24;
  function buildBars(n) {
    barsHost.innerHTML = "";
    for (let i = 0; i < n; i++) {
      /* deterministic proportional shape (no invented loudness data) */
      barsHost.appendChild(h("span", { class: "uix-voice-bar", style: "height:" + (6 + Math.round(12 * Math.abs(Math.sin(i * 1.7 + 0.4)))) + "px" }));
    }
  }
  buildBars(barCount);
  const fmt = (sec) => {
    if (!isFinite(sec) || sec < 0) return "0:00";
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return m + ":" + String(s).padStart(2, "0");
  };
  audio.addEventListener("loadedmetadata", () => {
    timeEl.textContent = fmt(audio.duration);
    barCount = Math.max(12, Math.min(48, Math.round(audio.duration * 2)));
    buildBars(barCount);
  });
  audio.addEventListener("timeupdate", () => {
    const frac = audio.duration ? audio.currentTime / audio.duration : 0;
    const bars = barsHost.querySelectorAll(".uix-voice-bar");
    bars.forEach((b, i) => b.classList.toggle("uix-on", i / bars.length <= frac));
    timeEl.textContent = fmt(audio.currentTime) + " / " + fmt(audio.duration);
  });
  audio.addEventListener("play", () => { playBtn.innerHTML = ""; playBtn.appendChild(icon("stop", 15)); playBtn.title = "Pausa"; playBtn.setAttribute("aria-label", "Pausa"); });
  audio.addEventListener("pause", () => { playBtn.innerHTML = ""; playBtn.appendChild(icon("send", 15)); playBtn.title = "Riproduci il messaggio vocale"; playBtn.setAttribute("aria-label", "Riproduci il messaggio vocale"); });
  audio.addEventListener("ended", () => { playBtn.innerHTML = ""; playBtn.appendChild(icon("send", 15)); playBtn.title = "Riproduci il messaggio vocale"; playBtn.setAttribute("aria-label", "Riproduci il messaggio vocale"); });
  playBtn.addEventListener("click", () => {
    if (audio.paused) audio.play().catch(() => C.toast("Riproduzione non disponibile in questo contesto.", "info"));
    else audio.pause();
  });
  const speeds = [1, 1.5, 2];
  const speedHost = h("div", { class: "uix-voice-speeds", role: "group", "aria-label": "Velocità di riproduzione" },
    speeds.map((sp) => {
      const b = button({
        variant: "ghost", size: "sm", label: sp === 1 ? "1×" : sp === 1.5 ? "1,5×" : "2×",
        onClick: (e) => {
        audio.playbackRate = sp;
        speedHost.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", "false"));
        if (e && e.currentTarget) e.currentTarget.setAttribute("aria-pressed", "true");
        },
      });
      b.setAttribute("aria-pressed", String(sp === 1));
      return b;
    }));
  const player = h("div", { class: "uix-voice" }, [playBtn, barsHost, timeEl, speedHost, audio]);
  const transcript = h("details", { class: "uix-voice-transcript" }, [
    h("summary", {}, [icon("doc", 13), h("span", { text: "Trascrizione" }), h("span", { class: "uix-chev" }, [icon("chevrondown", 13)])]),
    h("div", { class: "uix-voice-transcript-body" }, [
      h("p", { text: "Trascrizione non disponibile per questo file." }),
      h("div", { class: "uix-voice-transcript-note", text: "La trascrizione di un vocale non diventa una memoria personale permanente: resta nella conversazione." }),
    ]),
  ]);
  return h("div", { class: "uix-voice-wrap" }, [
    h("div", { class: "uix-voice-prov" }, [B3.provenanceTag("computer") || h("span", { text: "Messaggio vocale" })]),
    player,
    transcript,
  ]);
}

/* ---------------- side panel (C06) ---------------- */
function openPanel(titleText, bodyNodes, opts = {}) {
  S.panel = { title: titleText };
  contextPanel.innerHTML = "";
  contextPanel.classList.add("uix-open");
  contextPanel.appendChild(h("div", { class: "uix-context-head" }, [
    h("div", { class: "uix-context-title", title: titleText, text: titleText }),
    h("span", { class: "uix-spacer" }),
    opts.onDownload ? button({ variant: "ghost", size: "sm", iconOnly: true, icon: "download", tooltip: "Scarica", onClick: opts.onDownload }) : null,
    button({ variant: "ghost", size: "sm", iconOnly: true, icon: "x", tooltip: "Chiudi pannello", onClick: closePanel }),
  ]));
  const body = h("div", { class: "uix-context-body" });
  for (const n of bodyNodes) if (n) body.appendChild(n);
  contextPanel.appendChild(body);
}
function closePanel() {
  S.panel = null;
  contextPanel.classList.remove("uix-open");
  contextPanel.innerHTML = "";
}

function openArtifactPanel(f) {
  const url = fileUrl(f);
  openPanel(f.title || f.name || "Documento", [
    h("div", { class: "uix-panel-facts" }, [
      h("div", {}, [h("span", { class: "uix-fact-k", text: "Nome" }), h("span", { text: f.name || "—" })]),
      h("div", {}, [h("span", { class: "uix-fact-k", text: "Tipo" }), h("span", { text: f.mime || f.kind || "—" })]),
      h("div", {}, [h("span", { class: "uix-fact-k", text: "Dimensione" }), h("span", { text: fmtSize(f.size) || "—" })]),
      f.path ? h("div", {}, [h("span", { class: "uix-fact-k", text: "Percorso" }), h("span", { class: "uix-fact-path", text: f.path })]) : null,
    ]),
    f.kind === "audio" ? voicePlayer(f) : null,
    h("div", { class: "uix-panel-actions" }, [
      button({ variant: "primary", label: "Apri", icon: "external", onClick: () => { try { window.open(url, "_blank"); } catch { C.toast("Apertura non disponibile.", "err"); } } }),
      button({ variant: "ghost", label: "Scarica", icon: "download", onClick: () => { try { window.open(url + "&download=1", "_blank"); } catch { C.toast("Download non disponibile.", "err"); } } }),
    ]),
  ], {
    onDownload: () => { try { window.open(url + "&download=1", "_blank"); } catch { C.toast("Download non disponibile.", "err"); } },
  });
}

function openDetailsPanel(e) {
  /* level-3 detail: technical arguments, collapsed by default; the raw
     error stays here, NEVER on the ordinary surface */
  const nodes = [];
  if (e.text) nodes.push(h("details", { class: "uix-panel-details" }, [
    h("summary", {}, [h("span", { text: "▸ Dettagli tecnici" })]),
    h("pre", { class: "uix-panel-pre", text: String(e.text).slice(0, 4000) }),
  ]));
  for (const st of e.steps || []) {
    nodes.push(h("div", { class: "uix-panel-step" }, [
      h("div", { class: "uix-panel-step-name", text: C.toolTranslations[st.tool] || st.tool || "Operazione" }),
      st.args ? h("pre", { class: "uix-panel-pre", text: JSON.stringify(st.args, null, 2).slice(0, 1200) }) : null,
    ]));
  }
  if (e.outcome) nodes.push(h("pre", { class: "uix-panel-pre", text: JSON.stringify(e.outcome, null, 2).slice(0, 1200) }));
  openPanel("Dettagli operazione", nodes);
}

/* ---------------- «Oggi» (C07/R07) ----------------
   Hierarchy: Richiede la tua attenzione / Prossimo impegno / La tua giornata
   / Sto lavorando per te / Completato / Promemoria e suggerimenti.
   ONLY real runtime data: empty sections disappear; the same result is
   NEVER repeated across sections (a running delegation appears in
   «Sto lavorando per te» and nowhere else; the next scheduled commitment
   appears only in «Prossimo impegno»). */
async function loadOggi() {
  const host = $("#uix-oggi-host");
  if (!host) return;
  host.innerHTML = "";
  host.appendChild(h("div", { class: "uix-today-head" }, [
    h("div", { class: "uix-today-title", text: "Oggi" }),
    h("div", { class: "uix-today-date", text: new Date().toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long" }) }),
  ]));
  const body = h("div", { class: "uix-today-body" });
  host.appendChild(body);

  const [pendings, schedules, agents] = await Promise.all([
    rpc("tools.pending", {}).catch(() => []),
    rpc("schedule.list", {}).catch(() => []),
    rpc("agents.list", {}).catch(() => []),
  ]);
  S.pendings = Array.isArray(pendings) ? pendings : [];
  S.schedules = Array.isArray(schedules) ? schedules : [];
  S.agents = Array.isArray(agents) ? agents : [];

  const sections = [];

  /* 1. Richiede la tua attenzione — REAL pending device-tool requests */
  if (S.pendings.length) {
    sections.push({
      title: "Richiede la tua attenzione", primary: true,
      items: S.pendings.map((a) => ({
        title: C.toolTranslations[a.tool] ? C.toolTranslations[a.tool] : "Un dispositivo chiede un'operazione",
        meta: [a.requester ? "Richiesta da " + a.requester : null, a.tool ? "operazione: " + a.tool : null].filter(Boolean).join(" · "),
        state: "authorization",
        actions: [
          { label: "Autorizza", primary: true, onClick: () => respondPending(a.id, true) },
          { label: "Rifiuta", onClick: () => respondPending(a.id, false) },
        ],
      })),
    });
  }

  /* 2. Prossimo impegno — earliest real upcoming schedule */
  const upcoming = S.schedules
    .filter((j) => !j.disabled && j.nextRunAt && j.nextRunAt > Date.now())
    .sort((a, b) => a.nextRunAt - b.nextRunAt)[0];
  if (upcoming) {
    sections.push({
      title: "Prossimo impegno", primary: true,
      items: [{
        title: upcoming.label || "Attività programmata",
        meta: "Tra " + humanDelta(upcoming.nextRunAt) + " · " + fmtDate(upcoming.nextRunAt) + " " + fmtTime(upcoming.nextRunAt),
        time: fmtTime(upcoming.nextRunAt),
      }],
    });
  }

  /* 3. La tua giornata — today's real conversation activity (main
     session only: NO arbitrary cross-session aggregation) */
  if (S.sessionId && S.entries.length) {
    const today = S.entries.filter((e) => e.ts && isToday(e.ts));
    const userCount = today.filter((e) => e.role === "user").length;
    const oiCount = today.filter((e) => e.role !== "user").length;
    if (userCount + oiCount > 0) {
      sections.push({
        title: "La tua giornata",
        items: [{
          title: userCount + (userCount === 1 ? " messaggio tuo" : " messaggi tuoi") + " · " + oiCount + (oiCount === 1 ? " risposta" : " risposte"),
          meta: "Questa conversazione",
        }],
      });
    }
  }

  /* 4. Sto lavorando per te — REAL running delegations */
  const running = S.agents.filter((a) => ["running", "queued", "waiting"].includes(a.status));
  if (running.length) {
    sections.push({
      title: "Sto lavorando per te", primary: true,
      items: running.map((a) => ({
        title: a.title || a.task || "Attività",
        meta: a.turnsUsed != null && a.maxTurns ? "Passo " + Math.min(a.turnsUsed + 1, a.maxTurns) + " di " + a.maxTurns : "In esecuzione",
        state: "running",
      })),
    });
  }

  /* 5. Completato — real agents completed today (NOT the same items as
     «Sto lavorando per te») */
  const doneToday = S.agents.filter((a) => a.status === "done" && a.createdAt && isToday(a.createdAt));
  if (doneToday.length) {
    sections.push({
      title: "Completato",
      items: doneToday.map((a) => ({
        title: a.title || a.task || "Attività",
        meta: a.result ? String(a.result).slice(0, 80) : "Completata",
        state: "verified",
      })),
    });
  }

  /* 6. Promemoria e suggerimenti — only what the runtime really exposes
     (scheduled reminders); no invented suggestions */
  const reminders = S.schedules.filter((j) => !j.disabled && /promemoria|ricord/i.test(String(j.label || "")));
  if (reminders.length) {
    sections.push({
      title: "Promemoria e suggerimenti",
      items: reminders.map((j) => ({
        title: j.label,
        meta: j.nextRunAt ? fmtDate(j.nextRunAt) + " " + fmtTime(j.nextRunAt) : "In programma",
      })),
    });
  }

  if (!sections.length) {
    body.appendChild(h("div", { class: "uix-today-quiet" }, [
      h("div", { class: "uix-today-quiet-title", text: "Niente di nuovo per oggi." }),
      h("div", { class: "uix-today-quiet-sub", text: "Quando ci saranno impegni, attività o risultati, li trovi qui. Nessuna statistica decorativa." }),
    ]));
    return;
  }
  for (const sec of sections) {
    const block = h("div", { class: "uix-today-sec" + (sec.primary ? " uix-today-sec--primary" : "") }, [
      h("div", { class: "uix-today-sec-title", text: sec.title }),
    ]);
    for (const it of sec.items) {
      block.appendChild(h("div", { class: "uix-today-item" + (it.state ? " uix-today-item--" + it.state : "") }, [
        it.time ? h("span", { class: "uix-today-time", text: it.time }) : null,
        h("div", { class: "uix-today-item-main" }, [
          h("div", { class: "uix-today-item-title", text: it.title }),
          it.meta ? h("div", { class: "uix-today-item-meta", text: it.meta }) : null,
        ]),
        it.state === "verified" ? h("span", { class: "uix-st-ok" }, [icon("checkdouble", 15)]) : null,
        it.state === "authorization" ? h("span", { class: "uix-st-warn" }, [icon("key", 15)]) : null,
        it.state === "running" ? h("span", { class: "uix-spin" }) : null,
        (it.actions || []).length
          ? h("span", { class: "uix-today-item-actions" }, it.actions.map((a) =>
            button({ variant: a.primary ? "primary" : "ghost", size: "sm", label: a.label, onClick: a.onClick })))
          : null,
      ]));
    }
    body.appendChild(block);
  }
}

function humanDelta(ts) {
  const ms = ts - Date.now();
  if (ms <= 0) return "poco";
  const min = Math.round(ms / 60000);
  if (min < 60) return min + (min === 1 ? " minuto" : " minuti");
  const ho = Math.round(min / 60);
  if (ho < 24) return ho + (ho === 1 ? " ora" : " ore");
  const g = Math.round(ho / 24);
  return g + (g === 1 ? " giorno" : " giorni");
}

async function respondPending(id, approved) {
  try {
    await rpc("tools.respond", { id, approved });
    C.toast(approved ? "Autorizzazione concessa." : "Richiesta rifiutata.", "ok");
  } catch (e) {
    C.toast("Risposta non riuscita: " + String((e && e.message) || e), "err");
  }
  if (S.view === "oggi") loadOggi();
}

/* ---------------- Attività (C08) ---------------- */
async function loadAttivita() {
  const host = $("#uix-attivita-host");
  if (!host) return;
  host.innerHTML = "";
  const [schedules, agents] = await Promise.all([
    rpc("schedule.list", {}).catch(() => []),
    rpc("agents.list", {}).catch(() => []),
  ]);
  S.schedules = Array.isArray(schedules) ? schedules : [];
  S.agents = Array.isArray(agents) ? agents : [];
  host.appendChild(h("div", { class: "uix-view-title", text: "Attività" }));

  /* scheduled activities — real list with real actions */
  const schedBlock = h("div", { class: "uix-view-sec" }, [h("div", { class: "uix-view-sec-title", text: "Attività programmate" })]);
  if (!S.schedules.length) {
    schedBlock.appendChild(h("div", { class: "uix-view-empty", text: "Nessuna attività programmata." }));
  }
  for (const j of S.schedules) {
    schedBlock.appendChild(h("div", { class: "uix-view-row" }, [
      h("div", { class: "uix-view-row-main" }, [
        h("div", { text: j.label || "Attività" }),
        h("div", { class: "uix-view-row-meta", text: [j.disabled ? "In pausa" : null, j.nextRunAt ? "prossima: " + fmtDate(j.nextRunAt) + " " + fmtTime(j.nextRunAt) : null, j.lastRunAt ? "ultima: " + fmtAgo(j.lastRunAt) : null].filter(Boolean).join(" · ") }),
      ]),
      button({
        variant: "ghost", size: "sm", label: j.disabled ? "Riprendi" : "Pausa",
        onClick: async () => {
          try { await rpc("schedule.setDisabled", { id: j.id, disabled: !j.disabled }); loadAttivita(); }
          catch (e) { C.toast("Operazione non riuscita: " + String((e && e.message) || e), "err"); }
        },
      }),
      button({
        variant: "ghost", size: "sm", label: "Esegui ora",
        onClick: async () => {
          try { await rpc("schedule.runNow", { id: j.id }); C.toast("Attività avviata.", "ok"); }
          catch (e) { C.toast("Avvio non riuscito: " + String((e && e.message) || e), "err"); }
        },
      }),
    ]));
  }
  host.appendChild(schedBlock);

  /* delegated activities */
  const delegBlock = h("div", { class: "uix-view-sec" }, [h("div", { class: "uix-view-sec-title", text: "Attività delegate" })]);
  if (!S.agents.length) {
    delegBlock.appendChild(h("div", { class: "uix-view-empty", text: "Nessuna attività delegata." }));
  }
  for (const a of S.agents.slice(0, 20)) {
    delegBlock.appendChild(h("div", { class: "uix-view-row" }, [
      h("div", { class: "uix-view-row-main" }, [
        h("div", { text: a.title || a.task || "Attività" }),
        h("div", { class: "uix-view-row-meta", text: AGENT_STATE[a.status] || a.status }),
      ]),
      button({ variant: "ghost", size: "sm", label: "Dettagli", onClick: () => openCollaboratorPanel(a) }),
    ]));
  }
  host.appendChild(delegBlock);
}

const AGENT_STATE = {
  running: "In esecuzione", queued: "In coda", waiting: "In attesa",
  done: "Completata", failed: "Non riuscita", killed: "Interrotta",
};

/* ---------------- Collaboratori (C07/R05) ----------------
   Three progressive levels:
   1) in conversation: a synthetic summary line («2 collaboratori ·
      1 in esecuzione») — NO duplicated detail when the side panel is
      open (R05);
   2) expansion: list/progress/state;
   3) side panel: objective/operations/results/verifications/impediments
      from the REAL agents.get data. */
async function loadCollaboratori() {
  const host = $("#uix-collaboratori-host");
  if (!host) return;
  host.innerHTML = "";
  try { S.agents = await rpc("agents.list", {}) || []; } catch { S.agents = []; }
  host.appendChild(h("div", { class: "uix-view-title", text: "Collaboratori" }));
  if (!S.agents.length) {
    host.appendChild(h("div", { class: "uix-view-empty", text: "Nessun collaboratore attivo. Quando affidi un'attività a un collaboratore, la trovi qui." }));
    return;
  }
  for (const a of S.agents.slice(0, 30)) {
    host.appendChild(h("div", { class: "uix-view-row" }, [
      h("div", { class: "uix-view-row-main" }, [
        h("div", { text: a.title || a.task || "Attività" }),
        h("div", { class: "uix-view-row-meta", text: [AGENT_STATE[a.status] || a.status, a.turnsUsed != null && a.maxTurns ? "passi " + a.turnsUsed + "/" + a.maxTurns : null, a.createdAt ? fmtAgo(a.createdAt) : null].filter(Boolean).join(" · ") }),
      ]),
      button({ variant: "secondary", size: "sm", label: "Apri", onClick: () => openCollaboratorPanel(a) }),
    ]));
  }
}

function delegationSummaryLine() {
  /* level 1: synthetic summary only; while the side panel is open the
     timeline keeps THIS line and nothing more (R05) */
  const active = S.agents.filter((a) => ["running", "queued", "waiting"].includes(a.status));
  const done = S.agents.filter((a) => a.status === "done");
  if (!active.length && !done.length) return null;
  const total = active.length + done.length;
  const countText = total === 1
    ? "1 collaboratore" + (active.length ? " · 1 in esecuzione" : "")
    : total + " collaboratori" + (active.length ? " · " + active.length + " in esecuzione" : "");
  return h("div", { class: "uix-deleg-summary" }, [
    icon("users", 15),
    h("span", { text: countText }),
    h("span", { class: "uix-spacer" }),
    button({ variant: "ghost", size: "sm", label: "Mostra", onClick: () => { goView("collaboratori"); } }),
  ]);
}

async function openCollaboratorPanel(a) {
  let detail = a;
  try { detail = await rpc("agents.get", { id: a.id }) || a; } catch { detail = a; }
  const nodes = [];
  nodes.push(h("div", { class: "uix-panel-state" }, [
    ["running", "queued", "waiting"].includes(detail.status) ? h("span", { class: "uix-spin" }) : h("span", { class: "uix-st-ok" }, [icon("check", 14)]),
    h("span", { text: AGENT_STATE[detail.status] || detail.status || "" }),
  ]));
  nodes.push(h("div", { class: "uix-deleg-sec" }, [
    h("div", { class: "uix-deleg-sec-title", text: "Obiettivo" }),
    h("p", { class: "uix-collab-p", text: String(detail.task || "—") }),
  ]));
  /* operations: real entries of the collaborator session */
  const entries = Array.isArray(detail.entries) ? detail.entries : [];
  const ops = entries.filter((e) => e.kind === "tool" || (e.data && e.data.tool)).slice(-12);
  if (ops.length) {
    nodes.push(h("div", { class: "uix-deleg-sec" }, [
      h("div", { class: "uix-deleg-sec-title", text: "Operazioni eseguite" }),
      ...ops.map((o) => h("div", { class: "uix-deleg-op" }, [
        h("span", { class: "uix-st-ok" }, [icon("check", 13)]),
        h("span", { text: C.toolTranslations[(o.data && o.data.tool) || ""] || (o.data && o.data.tool) || "Operazione" }),
      ])),
    ]));
  }
  const lastChat = entries.filter((e) => e.kind === "chat" && e.data && e.data.text).slice(-3);
  if (lastChat.length) {
    nodes.push(h("div", { class: "uix-deleg-sec" }, [
      h("div", { class: "uix-deleg-sec-title", text: "Risultati prodotti" }),
      ...lastChat.map((e) => h("div", { class: "uix-deleg-result" }, [icon("checkdouble", 13), h("span", { text: String(e.data.text).slice(0, 200) })])),
    ]));
  }
  if (detail.error) {
    nodes.push(h("div", { class: "uix-deleg-sec" }, [
      h("div", { class: "uix-deleg-sec-title", text: "Impedimenti" }),
      h("div", { class: "uix-deleg-impediment" }, [icon("question", 13), h("span", { text: String(detail.error).slice(0, 200) })]),
    ]));
  }
  nodes.push(h("p", { class: "uix-collab-note", text: "Attività delegata: il collaboratore lavora nel proprio contesto; il risultato torna nella conversazione principale." }));
  openPanel(detail.title || detail.task || "Collaboratore", nodes);
}

/* ---------------- Memoria (C08) ----------------
   Read-only over the REAL memory RPCs; the visibility rules stay exactly
   where they are (runtime side): the shell shows what the runtime returns
   and never reconstructs a scope on the client. */
async function loadMemoria(query) {
  const host = $("#uix-memoria-host");
  if (!host) return;
  host.innerHTML = "";
  host.appendChild(h("div", { class: "uix-view-title", text: "Memoria" }));
  const searchRow = h("div", { class: "uix-view-search" }, [
    h("input", {
      class: "uix-input", type: "search", placeholder: "Cerca nella memoria…",
      "aria-label": "Cerca nella memoria",
      value: query || "",
      onkeydown: (e) => { if (e.key === "Enter") loadMemoria(e.target.value.trim()); },
    }),
    button({ variant: "secondary", size: "sm", label: "Cerca", onClick: () => { const i = host.querySelector("input"); loadMemoria(i ? i.value.trim() : ""); } }),
  ]);
  host.appendChild(searchRow);
  const listHost = h("div", { class: "uix-view-list" });
  host.appendChild(listHost);
  listHost.appendChild(h("div", { class: "uix-view-empty", text: "Caricamento…" }));
  let items = [];
  try {
    if (query) {
      const hits = await rpc("memory.search", { query, limit: 50 });
      items = (hits || []).map((x) => x.memory || x);
    } else {
      const list = await rpc("memory.list", { limit: 50 });
      items = (list || []).map((x) => x.memory || x);
    }
  } catch (e) {
    listHost.innerHTML = "";
    listHost.appendChild(h("div", { class: "uix-view-empty", text: "Non sono riuscito a caricare la memoria. Riprova." }));
    return;
  }
  listHost.innerHTML = "";
  if (!items.length) {
    listHost.appendChild(h("div", { class: "uix-view-empty", text: query ? "Nessun ricordo che corrisponde alla ricerca." : "Nessun ricordo disponibile." }));
    return;
  }
  for (const m of items) {
    listHost.appendChild(h("div", { class: "uix-view-row" }, [
      h("div", { class: "uix-view-row-main" }, [
        h("div", { text: String(m.text || m.subject || "—").slice(0, 240) }),
        h("div", { class: "uix-view-row-meta", text: [m.subject || null, m.createdAt ? fmtDate(m.createdAt) : null, (m.tags || []).length ? m.tags.join(", ") : null].filter(Boolean).join(" · ") }),
      ]),
    ]));
  }
  host.appendChild(h("div", { class: "uix-view-note", text: "La gestione completa della memoria (aggiunta, aggiornamento, rimozione) resta nella WebUI classica: qui la memoria è consultata nei limiti autorizzati dal runtime." }));
}

/* ---------------- Dispositivi (C08) ---------------- */
async function loadDispositivi() {
  const host = $("#uix-dispositivi-host");
  if (!host) return;
  host.innerHTML = "";
  host.appendChild(h("div", { class: "uix-view-title", text: "Dispositivi" }));
  let devs = [];
  try { devs = await rpc("devices.list", {}) || []; } catch { devs = []; }
  S.devices = devs;
  if (!devs.length) {
    host.appendChild(h("div", { class: "uix-view-empty", text: "Nessun dispositivo collegato." }));
    host.appendChild(h("div", { class: "uix-view-note", text: "Il pairing e la gestione dei dispositivi restano nella WebUI classica." }));
    return;
  }
  for (const d of devs) {
    host.appendChild(h("div", { class: "uix-view-row" }, [
      h("div", { class: "uix-view-row-main" }, [
        h("div", { text: d.name || d.id || "Dispositivo" }),
        h("div", { class: "uix-view-row-meta", text: [d.kind || null, d.connected ? "online" : "offline", d.meta && d.meta.lastSeenAt ? "visto " + fmtAgo(d.meta.lastSeenAt) : null, d.meta && d.meta.trusted ? "attendibile" : null].filter(Boolean).join(" · ") }),
      ]),
      h("span", { class: "uix-badge " + (d.connected ? "uix-badge--ok" : "uix-badge--muted"), text: d.connected ? "online" : "offline" }),
    ]));
  }
  host.appendChild(h("div", { class: "uix-view-note", text: "Il pairing e la gestione dei dispositivi restano nella WebUI classica." }));
}

/* ---------------- Impostazioni ---------------- */
function renderImpostazioni() {
  const host = h("div", { class: "uix-view-host" });
  host.appendChild(h("div", { class: "uix-view-title", text: "Impostazioni" }));
  const themeSec = h("div", { class: "uix-view-sec" }, [h("div", { class: "uix-view-sec-title", text: "Aspetto" })]);
  const seg = h("div", { class: "uix-seg", role: "group", "aria-label": "Tema" });
  for (const [id, label, ic] of [["light", "Chiaro", "sun"], ["dark", "Scuro", "moon"], ["system", "Sistema", "monitor"]]) {
    const b = button({
      variant: "ghost", size: "sm", label, icon: ic,
      onClick: () => { applyTheme(id); render(); },
    });
    b.setAttribute("aria-pressed", String(S.theme === id));
    seg.appendChild(b);
  }
  themeSec.appendChild(seg);
  host.appendChild(themeSec);
  host.appendChild(h("div", { class: "uix-view-sec" }, [
    h("div", { class: "uix-view-sec-title", text: "Altro" }),
    h("div", { class: "uix-view-row" }, [
      h("div", { class: "uix-view-row-main" }, [
        h("div", { text: "Impostazioni complete" }),
        h("div", { class: "uix-view-row-meta", text: "Modello, provider, capacità e connessioni nella WebUI classica" }),
      ]),
      h("a", { class: "uix-btn uix-btn--secondary uix-btn--sm", href: "/assets/classica.html", text: "Apri" }),
    ]),
  ]));
  content.appendChild(host);
}

/* ---------------- events ---------------- */
function wireEvents() {
  window.OH.onEvent = function (topic, data) {
    if (topic === "chat.stream") {
      onStreamEvent(data);
    } else if (topic === "chat.notify") {
      C.toast((data && data.title ? data.title + ": " : "") + (data && data.body ? data.body : ""), "ok");
    } else if (topic === "sessions.changed") {
      refreshSessions();
    } else if (topic === "agents.changed") {
      refreshAgents();
    } else if (topic === "device.up" || topic === "device.down") {
      if (S.view === "dispositivi") loadDispositivi();
    } else if (topic === "tools.ask") {
      if (S.view === "oggi") loadOggi();
    } else if (topic === "memory.added") {
      if (S.view === "memoria") loadMemoria();
    }
  };
}

async function refreshAgents() {
  try { S.agents = await rpc("agents.list", {}) || []; } catch { /* keep last known */ }
  if (S.view === "collaboratori") loadCollaboratori();
  else if (S.view === "attivita") loadAttivita();
  else if (S.view === "oggi") loadOggi();
  else if (S.view === "oi") refreshDelegationSummary();
  else renderSidebar();
}

/* the level-1 summary inside the conversation is refreshed in place (the
   timeline is NOT re-rendered: no flicker, no duplicated detail) */
function refreshDelegationSummary() {
  const anchor = document.getElementById("uix-conversation-composer");
  if (!anchor || !anchor.parentElement) return;
  const oldSummary = anchor.parentElement.querySelector(".uix-deleg-summary");
  if (oldSummary) oldSummary.remove();
  const summary = delegationSummaryLine();
  if (summary) anchor.parentElement.insertBefore(summary, anchor);
}

/* ---------------- offline bar (C03: reconnection) ---------------- */
let offTimer = null;
function setOffline(on) {
  const bar = document.getElementById("offlineBar");
  const sec = document.getElementById("offlineSec");
  if (!bar) return;
  if (on) {
    bar.classList.remove("hidden");
    if (!S.offlineSince) {
      S.offlineSince = Date.now();
      offTimer = setInterval(() => {
        const s = Math.floor((Date.now() - S.offlineSince) / 1000);
        if (sec) sec.textContent = s >= 60 ? Math.floor(s / 60) + "m " + (s % 60) + "s" : s + "s";
      }, 1000);
    }
  } else {
    bar.classList.add("hidden");
    S.offlineSince = 0;
    if (offTimer) { clearInterval(offTimer); offTimer = null; }
  }
}

/* ---------------- access gate (same protections as the previous WebUI:
   one-time code first, collapsed advanced section for token/password) --- */
function wireGate() {
  const gate = document.getElementById("tokenGate");
  const err = document.getElementById("tokenErr");
  function showGate(msg) {
    if (gate) gate.classList.remove("hidden");
    const host = document.getElementById("uix-host");
    if (host) host.classList.add("hidden");
    if (err) err.textContent = msg || "";
    setTimeout(() => {
      const bi = document.getElementById("bootInput");
      if (bi && bi.offsetParent !== null) bi.focus();
      else { const ti = document.getElementById("tokenInput"); if (ti) ti.focus(); }
    }, 100);
    loadAuthInfo();
  }
  async function loadAuthInfo() {
    let info = null;
    try { info = await (await fetch("/auth/info")).json(); } catch { return; }
    const pw = document.getElementById("pwRow");
    const orow = document.getElementById("oauthRow");
    if (!pw || !info || info.ok === false) return;
    pw.classList.toggle("hidden", !info.hasPassword);
    if (orow && info.providers) {
      orow.innerHTML = "";
      for (const p of info.providers) {
        const b = h("button", {
          class: "uix-btn uix-btn--secondary uix-btn--sm", type: "button", text: "Continua con " + p.name,
          onclick: () => { location.href = "/oauth/" + encodeURIComponent(p.name) + "/start"; },
        });
        orow.appendChild(b);
      }
    }
  }
  const bootBtn = document.getElementById("bootBtn");
  const bootInput = document.getElementById("bootInput");
  async function doBoot() {
    const v = (bootInput && bootInput.value || "").trim();
    if (!v) return showGate("Inserisci il codice temporaneo mostrato nella finestra di avvio.");
    if (err) err.textContent = "Verifica del codice…";
    try {
      const r = await fetch("/bootstrap/local", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: v }) });
      const j = await r.json();
      if (!j.ok) { showGate(j.error || "Accesso non riuscito: controlla il codice e riprova."); return; }
      S.everOpen = false;
      window.OH.reconnect();
      setTimeout(() => { if (!S.everOpen) showGate("Accesso effettuato ma connessione non riuscita: riprova."); }, 2500);
    } catch (e) { showGate("Accesso non riuscito: " + ((e && e.message) || e)); }
  }
  if (bootBtn) bootBtn.onclick = doBoot;
  if (bootInput) bootInput.addEventListener("keydown", (e) => { if (e.key === "Enter") doBoot(); });
  const cont = document.getElementById("gateContinue");
  if (cont) cont.onclick = () => { const d = document.getElementById("advAccess"); if (d) d.open = true; };
  const tokenBtn = document.getElementById("tokenBtn");
  const tokenInput = document.getElementById("tokenInput");
  async function doToken() {
    const v = (tokenInput && tokenInput.value || "").trim();
    if (!v) return showGate("Inserisci prima il token del gateway.");
    window.OH.setToken(v);
    S.everOpen = false;
    if (err) err.textContent = "Connessione…";
    window.OH.reconnect();
    setTimeout(() => { if (!S.everOpen) showGate("Non connesso: controlla il token e riprova."); }, 2500);
  }
  if (tokenBtn) tokenBtn.onclick = doToken;
  if (tokenInput) tokenInput.addEventListener("keydown", (e) => { if (e.key === "Enter") doToken(); });
  const pwBtn = document.getElementById("pwBtn");
  const pwInput = document.getElementById("pwInput");
  async function doPw() {
    const v = (pwInput && pwInput.value) || "";
    if (!v) return showGate("Inserisci la password.");
    if (err) err.textContent = "Accesso in corso…";
    try {
      const r = await fetch("/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: v }) });
      const j = await r.json();
      if (!j.ok) { showGate(j.error || "Accesso non riuscito: controlla la password e riprova."); return; }
      S.everOpen = false;
      window.OH.reconnect();
      setTimeout(() => { if (!S.everOpen) showGate("Accesso effettuato ma connessione non riuscita: riprova."); }, 2500);
    } catch (e) { showGate("Accesso non riuscito: " + ((e && e.message) || e)); }
  }
  if (pwBtn) pwBtn.onclick = doPw;
  if (pwInput) pwInput.addEventListener("keydown", (e) => { if (e.key === "Enter") doPw(); });
}

/* ---------------- boot ---------------- */
async function initialLoad() {
  await refreshSessions();
  render();
  if (S.sessionId) {
    try {
      const h = await rpc("chat.history", { sessionId: S.sessionId, limit: PAGE });
      if (S.sessionId) {
        S.entries = Array.isArray(h) ? h : [];
        if (S.entries.length >= PAGE) S.earliest = S.entries[0].seq;
      }
    } catch { S.entries = []; }
    renderLog();
  }
  refreshAgents();
}

function boot() {
  const host = document.getElementById("uix-host");
  if (!host) return;
  host.appendChild(root);
  let saved = "system";
  try { saved = localStorage.getItem(THEME_KEY) || "system"; } catch { /* default */ }
  applyTheme(saved);
  wireGate();
  wireEvents();
  window.OH.onOpen = async function () {
    S.everOpen = true;
    setOffline(false);
    const gate = document.getElementById("tokenGate");
    if (gate) gate.classList.add("hidden");
    host.classList.remove("hidden");
    await initialLoad();
  };
  window.OH.onClose = function () {
    if (S.everOpen) setOffline(true);
  };
  window.addEventListener("offline", () => { if (S.everOpen) setOffline(true); });
  window.addEventListener("online", () => { window.OH.reconnect(); });
  let resizeT = 0;
  window.addEventListener("resize", () => {
    clearTimeout(resizeT);
    resizeT = setTimeout(() => { render(); }, 200);
  });
  /* periodic silent refresh of the real dynamic surfaces */
  setInterval(() => {
    if (!S.everOpen) return;
    if (S.view === "collaboratori" || S.view === "attivita" || S.view === "oggi") refreshAgents();
  }, 20000);
  window.OH.connect();
  setTimeout(() => {
    if (!S.everOpen) {
      let hasTok = false;
      try { hasTok = Boolean(localStorage.getItem("oh.token")); } catch { /* ignore */ }
      const gate = document.getElementById("tokenGate");
      const errEl = document.getElementById("tokenErr");
      if (gate) gate.classList.remove("hidden");
      if (errEl) errEl.textContent = hasTok ? "Non connesso: controlla il token e riprova." : "";
    }
  }, 1500);
}

/* delegation summary lives INSIDE the conversation (level 1, R05) */
const origRenderConversation = renderConversation;
renderConversation = function () {
  origRenderConversation();
  const summary = delegationSummaryLine();
  if (summary && logHost) {
    const anchor = $("#uix-conversation-composer");
    if (anchor) anchor.parentElement.insertBefore(summary, anchor);
  }
};

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot);
} else {
  boot();
}
