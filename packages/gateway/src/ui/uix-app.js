/* OI-UI-001-B2 — reference implementation: app shell + navigation + screens.
   Sidebar hierarchy per spec UI-R03: top (logo+compress, new conversation,
   search), main nav (Conversazioni/Progetti/Attività/Assistenti), recent
   conversations (fixtures), bottom anchored (Dispositivi/Impostazioni/
   profile+connection). "AREA INFERIORE"/"gated" labels REMOVED; memory,
   tools, log, permissions and connections converge into settings/contextual
   menus. Presentation mode (UI-R11): hides the dev toolbar and keeps a
   discreet demo-data indicator — implemented in code (?present=1), no
   manual DOM manipulation. URL params: screen, theme, device, present,
   drawer, collapsed, panel. */

import { h, icon, button, menu, oiLogo } from "./uix-primitives.js";
import * as C from "./uix-chat.js";
import { FIXTURES, CAPABILITY_STATES } from "./uix-fixtures.js";

/* ---------------- navigation model (spec UI-R03) ---------------- */
const MAIN_NAV = [
  { id: "chat", label: "Conversazioni", icon: "sparkle" },
  { id: "projects", label: "Progetti", icon: "folder" },
  { id: "activities", label: "Attività", icon: "calendar" },
  { id: "assistants", label: "Assistenti", icon: "users" },
];
const BOTTOM_NAV = [
  { id: "devices", label: "Dispositivi", icon: "phone" },
  { id: "settings", label: "Impostazioni", icon: "settings" },
];

const SCREENS = [
  { id: "s1", label: "1 · Nuova conversazione" },
  { id: "s2", label: "2 · Conversazione lunga" },
  { id: "s3", label: "3 · Operazioni e artefatto" },
  { id: "s4", label: "4 · Codice completo" },
  { id: "s5", label: "5 · Autorizzazione" },
  { id: "s6", label: "6 · Operazione negata" },
  { id: "s7", label: "7 · Effetto incerto" },
  { id: "s8", label: "8 · Pensiero e timeline" },
  { id: "s9", label: "9 · Diff del preventivo" },
];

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
  screen: SCREENS.some((s) => s.id === params.get("screen")) ? params.get("screen") : "s1",
  nav: "chat",
  mobile: paramBool("device") === true ? true : params.get("device") === "mobile",
  theme: "dark",
  present: paramBool("present"),
  collapsed: paramBool("collapsed"),
  drawer: paramBool("drawer"),
  historyOpen: false,
  s1Started: false,
  query: "",
};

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
  const map = { "Tema": state.theme, "Dispositivo": state.mobile ? "mobile" : "desktop" };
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
  onchange: (e) => { state.screen = e.target.value; state.nav = "chat"; render(); },
}, SCREENS.map((s) => h("option", { value: s.id, text: s.label })));

const toolbar = h("div", { class: "uix-toolbar" }, [
  h("span", { class: "uix-toolbar-title", text: "OI-UI-001-B2 · reference implementation" }),
  screenSelect,
  h("span", { class: "uix-spacer" }),
  segGroup([{ id: "light", label: "Chiaro" }, { id: "dark", label: "Scuro" }, { id: "system", label: "Sistema" }], state.theme, (id) => { state.theme = id; applyTheme(id); render(); }, "Tema"),
  segGroup([{ id: "desktop", label: "Desktop" }, { id: "mobile", label: "Mobile" }], state.mobile ? "mobile" : "desktop", (id) => { state.mobile = id === "mobile"; render(); }, "Dispositivo"),
  button({ variant: "secondary", size: "sm", iconOnly: true, icon: "expand", tooltip: "Modalità presentazione (senza toolbar)", onClick: () => { state.present = !state.present; render(); } }),
]);
root.appendChild(toolbar);

/* ---------------- shell ---------------- */
const shell = h("div", { class: "uix-shell", style: "flex:1;min-height:0;" });
root.appendChild(shell);

const banner = h("div", { class: "uix-fixture-banner" }, [icon("info", 13), h("span", { text: FIXTURES.declaration })]);

/* discreet demo-data indicator for presentation mode (UI-R11) */
const demoChip = h("div", { class: "uix-demo-chip", title: "Contenuto deterministico dichiarato (spec UI-23)" }, [
  h("span", { class: "uix-demo-dot", "aria-hidden": "true" }),
  h("span", { text: "Dati demo" }),
]);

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

/* ---------------- sidebar (spec UI-R03) ---------------- */
function recentList(filtered) {
  const list = h("div", { class: "uix-recent" });
  const items = filtered || FIXTURES.recentConversations;
  if (!items.length) {
    list.appendChild(h("div", { class: "uix-recent-empty", text: "Nessuna conversazione trovata" }));
    return list;
  }
  for (const title of items) {
    list.appendChild(h("button", {
      class: "uix-recent-item", type: "button", title: title,
      onclick: () => { C.toast("Le conversazioni recenti si apriranno nella Fase D — fixture deterministica.", "info"); closeDrawer(); },
    }, [icon("doc", 14), h("span", { class: "uix-recent-title", text: title })]));
  }
  list.appendChild(h("button", {
    class: "uix-recent-item uix-recent-more", type: "button",
    onclick: () => { C.toast("L'elenco completo delle conversazioni è nelle Fase D.", "info"); closeDrawer(); },
  }, [icon("history", 14), h("span", { text: "Altre conversazioni…" })]));
  return list;
}

function renderSidebar() {
  sidebar.innerHTML = "";
  sidebar.classList.toggle("uix-collapsed", state.collapsed && !state.mobile);

  /* top: logo + compress, new conversation, search */
  const top = h("div", { class: "uix-sidebar-top" });
  const brand = h("div", { class: "uix-brand" }, [
    h("span", { class: "uix-logo" }, [oiLogo(24, { label: "OI" })]),
    state.collapsed ? null : h("span", { class: "uix-brand-name", text: "OI" }),
    h("span", { class: "uix-spacer" }),
    button({
      variant: "ghost", size: "sm", iconOnly: true, icon: state.collapsed ? "chevronright" : "compress",
      tooltip: state.collapsed ? "Espandi barra laterale" : "Comprimi barra laterale",
      "aria-label": state.collapsed ? "Espandi barra laterale" : "Comprimi barra laterale",
      onClick: () => { state.collapsed = !state.collapsed; state.historyOpen = false; render(); },
    }),
  ]);
  top.appendChild(brand);
  if (!state.collapsed) {
    top.appendChild(withClass(button({
      variant: "primary", label: "Nuova conversazione", icon: "plus",
      onClick: () => { state.screen = "s1"; state.nav = "chat"; state.s1Started = false; closeDrawer(); render(); },
    }), "uix-newchat"));
    const searchWrap = h("div", { class: "uix-search" }, [
      icon("search", 14),
      h("input", {
        class: "uix-search-input", type: "search", placeholder: "Cerca",
        "aria-label": "Cerca nelle conversazioni",
        value: state.query,
        oninput: (e) => { state.query = e.target.value; renderRecentZone(); },
      }),
    ]);
    top.appendChild(searchWrap);
  } else {
    top.appendChild(withClass(button({
      variant: "ghost", size: "sm", iconOnly: true, icon: "plus", tooltip: "Nuova conversazione",
      onClick: () => { state.screen = "s1"; state.nav = "chat"; state.s1Started = false; render(); },
    }), "uix-rail-btn"));
    top.appendChild(withClass(button({
      variant: "ghost", size: "sm", iconOnly: true, icon: "search", tooltip: "Cerca",
      onClick: () => { state.collapsed = false; render(); setTimeout(() => sidebar.querySelector(".uix-search-input")?.focus(), 60); },
    }), "uix-rail-btn"));
  }
  sidebar.appendChild(top);

  /* main navigation */
  const nav = h("nav", { class: "uix-nav", "aria-label": "Sezioni" });
  const group = h("div", { class: "uix-nav-group" });
  for (const it of MAIN_NAV) {
    const active = state.nav === it.id;
    const item = h("button", {
      class: "uix-navitem", type: "button",
      "aria-current": active ? "page" : undefined,
      title: state.collapsed ? it.label : undefined,
      onclick: () => { state.nav = it.id; if (it.id === "chat") state.screen = state.screen || "s1"; closeDrawer(); render(); },
    }, [
      h("span", { class: "uix-navicon" }, [icon(it.icon, 19)]),
      state.collapsed ? null : h("span", { text: it.label }),
    ]);
    group.appendChild(item);
  }
  nav.appendChild(group);
  sidebar.appendChild(nav);

  /* recent conversations (independently scrollable) */
  const recentZone = h("div", { class: "uix-recent-zone" });
  if (!state.collapsed) {
    recentZone.appendChild(h("div", { class: "uix-nav-group-label", text: "Recenti" }));
    recentZone.appendChild(recentList());
  } else {
    recentZone.appendChild(withClass(button({
      variant: "ghost", size: "sm", iconOnly: true, icon: "history", tooltip: "Cronologia conversazioni",
      "aria-label": "Cronologia conversazioni",
      onClick: () => { state.historyOpen = !state.historyOpen; renderRecentZone(); },
    }), "uix-rail-btn"));
    if (state.historyOpen) {
      const pop = h("div", { class: "uix-history-pop", role: "dialog", "aria-label": "Cronologia conversazioni" }, [
        h("div", { class: "uix-history-pop-head", text: "Conversazioni recenti" }),
        recentList(),
      ]);
      recentZone.appendChild(pop);
    }
  }
  sidebar.appendChild(recentZone);

  /* bottom anchored: Dispositivi, Impostazioni, profile + connection */
  const foot = h("div", { class: "uix-sidebar-foot" });
  for (const it of BOTTOM_NAV) {
    foot.appendChild(h("button", {
      class: "uix-navitem", type: "button", title: state.collapsed ? it.label : undefined,
      onclick: () => { state.nav = it.id; closeDrawer(); render(); },
    }, [
      h("span", { class: "uix-navicon" }, [icon(it.icon, 19)]),
      state.collapsed ? null : h("span", { text: it.label }),
    ]));
  }
  const profile = h("div", { class: "uix-profile", title: "Manu · Gateway locale connesso" }, [
    h("span", { class: "uix-avatar", text: "M", "aria-hidden": "true" }),
    state.collapsed ? null : h("div", { class: "uix-profile-main" }, [
      h("div", { class: "uix-profile-name", text: "Manu" }),
      h("div", { class: "uix-profile-conn" }, [h("span", { class: "uix-conn-dot" }), h("span", { text: "Gateway locale · connesso" })]),
    ]),
  ]);
  foot.appendChild(profile);
  sidebar.appendChild(foot);
}

function withClass(el, cls) { el.classList.add(cls); return el; }

function renderRecentZone() {
  /* re-render only the recent zone to keep the search input focused */
  const zone = sidebar.querySelector(".uix-recent-zone");
  if (!zone) return;
  const fresh = renderSidebarRecentZone();
  zone.replaceWith(fresh);
}
function renderSidebarRecentZone() {
  const recentZone = h("div", { class: "uix-recent-zone" });
  if (!state.collapsed) {
    recentZone.appendChild(h("div", { class: "uix-nav-group-label", text: "Recenti" }));
    const q = state.query.trim().toLowerCase();
    const filtered = q ? FIXTURES.recentConversations.filter((t) => t.toLowerCase().includes(q)) : null;
    recentZone.appendChild(recentList(filtered));
  } else {
    recentZone.appendChild(withClass(button({
      variant: "ghost", size: "sm", iconOnly: true, icon: "history", tooltip: "Cronologia conversazioni",
      "aria-label": "Cronologia conversazioni",
      onClick: () => { state.historyOpen = !state.historyOpen; renderRecentZone(); },
    }), "uix-rail-btn"));
    if (state.historyOpen) {
      recentZone.appendChild(h("div", { class: "uix-history-pop", role: "dialog", "aria-label": "Cronologia conversazioni" }, [
        h("div", { class: "uix-history-pop-head", text: "Conversazioni recenti" }),
        recentList(),
      ]));
    }
  }
  return recentZone;
}

/* ---------------- header ---------------- */
function renderHeader() {
  header.innerHTML = "";
  if (state.mobile) {
    header.appendChild(button({ variant: "ghost", size: "sm", iconOnly: true, icon: "menu", tooltip: "Menu", onClick: openDrawer }));
  }
  const current = MAIN_NAV.concat(BOTTOM_NAV).find((i) => i.id === state.nav);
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
  openContext(filename || "Blocco di codice", [C.codeBlock({ lang, code, expanded: true })]);
});

/* ---------------- composer helper ---------------- */
function composerFor(onSend, extra = {}) {
  return C.composer({
    placeholder: "Scrivi a OI…",
    onSend,
    hint: "Invio per inviare · Maiusc+Invio per andare a capo",
    mobile: state.mobile,
    voiceStateLabel: CAPABILITY_STATES.unavailable.label,
    voiceNote: FIXTURES.voice.note,
    ...extra,
  });
}
function demoToast() {
  C.toast("Anteprima deterministica: l'invio reale richiede il runtime connesso.", "info");
}

/* ---------------- screens ---------------- */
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
      onDetails: () => openContext("Dettagli operazione", [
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

const SCREEN_BUILDERS = {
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
   Memory, tools, log, permissions and connections converge into settings
   or contextual menus (spec UI-R03). */
function surfacePlaceholder(label) {
  const notes = {
    settings: "In questa anteprima di riferimento, Memoria, Strumenti, Registro, Permessi e Connessioni convergono nelle Impostazioni o nei menu contestuali: la migrazione completa avviene nella Fase D. Nessuna capacità viene rimossa.",
    devices: "I Dispositivi collegati saranno gestiti da questa sezione nella Fase D. La funzionalità attuale resta completa e raggiungibile dalla WebUI esistente (route /).",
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
  shell.classList.toggle("uix-mobile", state.mobile);
  root.classList.toggle("uix-present", state.present);
  if (state.nav !== "chat") {
    const current = MAIN_NAV.concat(BOTTOM_NAV).find((i) => i.id === state.nav);
    content.appendChild(surfacePlaceholder(current ? current.label : state.nav));
    return;
  }
  content.appendChild(banner);
  const built = (SCREEN_BUILDERS[state.screen] || screenNewConversation)();
  content.appendChild(built.body);
  if (built.composer) content.appendChild(built.composer);
  if (built.afterRender) built.afterRender();
  if (state.mobile) content.querySelector(".uix-conv, .uix-newconv")?.scrollTo(0, 0);
  if (state.drawer && state.mobile) { sidebar.classList.add("uix-open"); drawerBackdrop.classList.add("uix-open"); }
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
