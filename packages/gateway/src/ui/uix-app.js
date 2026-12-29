/* OI-UI-001 — reference implementation (Fase B): 4 complete screens with
   desktop AND mobile variants, served from the working implementation.
   Navigation architecture per spec UI-01 (three-area layout; sidebar groups
   OI / Spazio di lavoro / Recenti / Area inferiore). All 15 current sections
   + 2 gated remain reachable (inventory: OI-UI-001-INVENTORY.md §2). */

import { h, icon, button, menu } from "./uix-primitives.js";
import * as C from "./uix-chat.js";
import { FIXTURES } from "./uix-fixtures.js";

/* ---------------- navigation model ---------------- */
const NAV = [
  { group: "OI", items: [
    { id: "chat", label: "Conversazione", icon: "sparkle" },
    { id: "realtime", label: "Tempo reale", icon: "mic" },
    { id: "initiative", label: "Iniziativa", icon: "bell" },
  ] },
  { group: "Spazio di lavoro", items: [
    { id: "projects", label: "Progetti", icon: "folder" },
    { id: "minions", label: "Assistenti", icon: "users" },
    { id: "scheduler", label: "Pianificazione", icon: "calendar" },
    { id: "memory", label: "Memoria", icon: "brain" },
    { id: "tools", label: "Strumenti", icon: "tool" },
  ] },
  { group: "Recenti", items: [
    { id: "overview", label: "Panoramica", icon: "chart" },
  ] },
  { group: "Area inferiore", items: [
    { id: "self", label: "Quello che vedo", icon: "eye" },
    { id: "connections", label: "Connessioni", icon: "plug" },
    { id: "devices", label: "Dispositivi", icon: "phone" },
    { id: "logs", label: "Registro", icon: "list" },
    { id: "settings", label: "Impostazioni", icon: "settings" },
    { id: "permissions", label: "Permessi", icon: "shield", note: "gated" },
    { id: "whatsapp", label: "WhatsApp", icon: "phone", note: "gated" },
  ] },
];

const SCREENS = [
  { id: "s1", label: "1 · Nuova conversazione" },
  { id: "s2", label: "2 · Testo, Markdown e codice" },
  { id: "s3", label: "3 · Operazioni e artefatto" },
  { id: "s4", label: "4 · Autorizzazione e recupero" },
];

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
const state = { screen: "s1", nav: "chat", mobile: false, theme: "dark" };

const root = h("div", { class: "uix-root", id: "uix-ref-app", style: "height:100dvh;display:flex;flex-direction:column;overflow:hidden;" });
document.body.appendChild(root);

/* ---------------- toolbar ---------------- */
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
  const current = { seg: { screens: state.screen, theme: state.theme, device: state.mobile ? "mobile" : "desktop" } };
  const map = { "Schermata": state.screen, "Tema": state.theme, "Dispositivo": state.mobile ? "mobile" : "desktop" };
  toolbar.querySelectorAll(".uix-seg").forEach((seg) => {
    const label = seg.getAttribute("aria-label");
    seg.querySelectorAll("button").forEach((b) => {
      b.setAttribute("aria-pressed", String(b.dataset.segId === map[label]));
    });
  });
}

const toolbar = h("div", { class: "uix-toolbar" }, [
  h("span", { class: "uix-toolbar-title", text: "OI-UI-001 · reference implementation" }),
  segGroup(SCREENS, state.screen, (id) => { state.screen = id; state.nav = "chat"; render(); }, "Schermata"),
  h("span", { class: "uix-spacer" }),
  segGroup([{ id: "light", label: "Chiaro" }, { id: "dark", label: "Scuro" }, { id: "system", label: "Sistema" }], state.theme, (id) => { state.theme = id; applyTheme(id); render(); }, "Tema"),
  segGroup([{ id: "desktop", label: "Desktop" }, { id: "mobile", label: "Mobile" }], state.mobile ? "mobile" : "desktop", (id) => { state.mobile = id === "mobile"; render(); }, "Dispositivo"),
]);
root.appendChild(toolbar);

/* ---------------- shell ---------------- */
const shell = h("div", { class: "uix-shell", style: "flex:1;min-height:0;" });
root.appendChild(shell);

const banner = h("div", { class: "uix-fixture-banner" }, [icon("info", 13), h("span", { text: FIXTURES.declaration })]);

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
}
function openDrawer() {
  sidebar.classList.add("uix-open");
  drawerBackdrop.classList.add("uix-open");
}

/* ---------------- sidebar ---------------- */
function renderSidebar() {
  sidebar.innerHTML = "";
  sidebar.appendChild(h("div", { class: "uix-brand" }, [
    h("span", { class: "uix-logo", text: "O", "aria-hidden": "true" }),
    h("span", { class: "uix-brand-name", text: "OI" }),
  ]));
  sidebar.appendChild(button({
    variant: "primary", label: "Nuova conversazione", icon: "plus",
    onClick: () => { state.screen = "s1"; state.nav = "chat"; closeDrawer(); render(); },
  })).classList.add("uix-newchat");
  const nav = h("nav", { class: "uix-nav", "aria-label": "Sezioni" });
  for (const g of NAV) {
    const group = h("div", { class: "uix-nav-group" }, [h("div", { class: "uix-nav-group-label", text: g.group })]);
    for (const it of g.items) {
      const active = state.nav === it.id;
      group.appendChild(h("button", {
        class: "uix-navitem", type: "button",
        "aria-current": active ? "page" : undefined,
        onclick: () => { state.nav = it.id; if (it.id === "chat") state.screen = state.screen || "s1"; closeDrawer(); render(); },
      }, [
        h("span", { class: "uix-navicon" }, [icon(it.icon, 16)]),
        h("span", { text: it.label }),
        it.note ? h("span", { class: "uix-navnote", text: it.note }) : null,
      ]));
    }
    nav.appendChild(group);
  }
  sidebar.appendChild(nav);
  sidebar.appendChild(h("div", { class: "uix-sidebar-foot" }, [
    h("span", { class: "uix-conn-dot", title: "connessione" }),
    h("span", { text: "Gateway locale · connesso" }),
  ]));
}

/* ---------------- header ---------------- */
function renderHeader() {
  header.innerHTML = "";
  if (state.mobile) {
    header.appendChild(button({ variant: "ghost", size: "sm", iconOnly: true, icon: "menu", tooltip: "Menu", onClick: openDrawer }));
  }
  const current = NAV.flatMap((g) => g.items).find((i) => i.id === state.nav);
  header.appendChild(h("div", { class: "uix-header-title", text: current ? current.label : "OI" }));
  header.appendChild(h("span", { class: "uix-spacer" }));
  header.appendChild(h("span", { class: "uix-badge uix-badge--muted", text: "modello locale" }));
}

/* ---------------- context panel ---------------- */
function openContext(title, bodyNodes) {
  contextPanel.innerHTML = "";
  contextPanel.classList.add("uix-open");
  contextPanel.appendChild(h("div", { class: "uix-context-head" }, [
    h("div", { class: "uix-context-title", text: title }),
    h("span", { class: "uix-spacer" }),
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
  openContext(filename || "Blocco di codice", [C.codeBlock({ lang, code })]);
});

/* ---------------- screens ---------------- */
function composerFor(onSend, extra = {}) {
  return C.composer({
    placeholder: "Scrivi a OI…",
    onSend,
    hint: "Invio per inviare · Maiusc+Invio per andare a capo",
    ...extra,
  });
}

function screenNewConversation() {
  const conv = h("div", { class: "uix-newconv" });
  const inner = h("div", { class: "uix-newconv-inner" }, [
    h("div", { class: "uix-greeting", text: "Ciao, sono OI." }),
    h("div", { class: "uix-greeting-sub", text: "Sono il tuo assistente personale. Scivami quello che ti serve in linguaggio naturale: preparo documenti, consulto le tue note e ricordo ciò che mi hai chiesto di ricordare." }),
    h("div", { class: "uix-suggestions" }, FIXTURES.suggestions.map((s) =>
      h("button", {
        class: "uix-suggestion", type: "button",
        onclick: () => {
          const ta = content.querySelector("textarea");
          if (ta) { ta.value = s.prompt; ta.dispatchEvent(new Event("input")); ta.focus(); }
        },
      }, [
        h("div", { class: "uix-suggestion-title" }, [icon("sparkle", 14), h("span", { text: s.title })]),
        h("div", { class: "uix-suggestion-desc", text: s.desc }),
        h("div", { class: "uix-suggestion-desc", style: "margin-top:6px;color:var(--oi-text-tertiary);", text: "Capacità: " + s.capabilities.join(", ") }),
      ]))),
  ]);
  conv.appendChild(inner);
  return { body: conv, composer: composerFor((v) => C.toast("Anteprima deterministica: l'invio reale richiede il runtime connesso.", "info")) };
}

function screenMarkdownCode() {
  const f = FIXTURES.screen2;
  const conv = h("div", { class: "uix-conv" });
  const inner = h("div", { class: "uix-conv-inner" });
  inner.appendChild(C.userMessage(f.user));
  inner.appendChild(C.oiMessage({
    reasoning: C.reasoningSummary(f.oi.reasoning),
    text: f.oi.text,
  }));
  inner.appendChild(C.oiMessage({
    text: "E una versione più completa, con gestione del primo impulso e di un tempo massimo di attesa:",
  }));
  inner.appendChild(C.codeBlock(f.oi.longCode));
  conv.appendChild(inner);
  return { body: conv, composer: composerFor(() => C.toast("Anteprima deterministica: l'invio reale richiede il runtime connesso.", "info")) };
}

function screenOperationsArtifact() {
  const f = FIXTURES.screen3;
  const conv = h("div", { class: "uix-conv" });
  const inner = h("div", { class: "uix-conv-inner" });
  inner.appendChild(C.userMessage(f.user));
  inner.appendChild(C.oiMessage({
    timeline: C.toolTimeline({ steps: f.oi.steps }),
    text: f.oi.text,
    artifacts: [C.artifactCard({
      ...f.oi.artifact,
      onOpen: () => openContext(f.oi.artifact.name, [C.renderMarkdown(f.oi.artifactDoc)]),
      onDownload: () => {
        const blob = new Blob([f.oi.artifactDoc], { type: "text/markdown;charset=utf-8" });
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = "activity-domani.md";
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        C.toast("Download avviato (fixture deterministica)", "ok");
      },
    })],
  }));
  conv.appendChild(inner);
  return { body: conv, composer: composerFor(() => C.toast("Anteprima deterministica: l'invio reale richiede il runtime connesso.", "info")) };
}

function screenGovernance() {
  const f = FIXTURES.screen4;
  const conv = h("div", { class: "uix-conv" });
  const inner = h("div", { class: "uix-conv-inner" });
  inner.appendChild(C.userMessage(f.user));
  inner.appendChild(C.oiMessage({
    cards: [C.permissionCard({
      title: f.permission.title,
      facts: f.permission.facts,
      proposal: f.permission.proposal,
      scopeNote: f.permission.scopeNote,
      actions: [
        { label: "Annulla", variant: "secondary", onClick: () => C.toast("Richiesta annullata — nessuna operazione eseguita.", "info") },
        { label: "Autorizza", variant: "primary", onClick: () => C.toast("Decisione comunicata al runtime — in anteprima deterministica nessuna Operazione viene eseguita.", "info") },
        { label: "Gestisci autorizzazioni", variant: "ghost", onClick: () => C.toast("La gestione delle autorizzazioni è nella sezione Permessi (Fase D).", "info") },
      ],
    })],
  }));
  inner.appendChild(C.oiMessage({
    timeline: C.toolTimeline({ steps: f.denied.steps, open: true }),
    text: f.denied.text,
  }));
  inner.appendChild(C.oiMessage({
    cards: [C.effectUncertainCard({
      onVerify: () => C.toast("Verifica stato: richiesta al runtime — non disponibile in anteprima.", "info"),
      onDetails: () => openContext("Dettagli operazione", [
        h("p", { text: "Anteprima di componente (fixture deterministica): il livello 3 — diagnostica avanzata — è visibile solo quando l'autorità del runtime lo permette." }),
        h("div", { style: "font-family:var(--oi-font-mono);font-size:12px;background:var(--oi-bg);border:1px solid var(--oi-border-subtle);border-radius:8px;padding:12px;margin-top:12px;" }, [
          h("div", { text: "correlationId: fx-s4-03" }),
          h("div", { text: "effectState: indeterminate" }),
          h("div", { text: "automaticRetry: false (B-003 / LOOP-F01)" }),
        ]),
      ]),
    })],
    text: f.uncertain.text,
  }));
  inner.appendChild(C.oiMessage({
    cards: [C.errorNotice({
      title: f.error.title,
      body: f.error.body,
      actions: [
        { label: "Riprova", variant: "primary", disabled: true, tooltip: "Disponibile solo quando il runtime conferma che la ripetizione è consentita — non disponibile in questa anteprima." },
        { label: "Cambia modello", variant: "secondary", onClick: () => C.toast("La selezione del modello è nelle Impostazioni (Fase D).", "info") },
        { label: "Dettagli tecnici", variant: "ghost", onClick: () => openContext("Dettagli tecnici", [
          h("p", { text: "Informazioni conservate nella diagnostica autorizzata (spec UI-16). La superficie ordinaria non le espone." }),
          h("div", { style: "font-family:var(--oi-font-mono);font-size:12px;background:var(--oi-bg);border:1px solid var(--oi-border-subtle);border-radius:8px;padding:12px;margin-top:12px;" }, [
            h("div", { text: "provider: unreachable (fixture deterministica)" }),
            h("div", { text: "conversation: preserved" }),
          ]),
        ]) },
      ],
    })],
  }));
  conv.appendChild(inner);
  return { body: conv, composer: composerFor(() => C.toast("Anteprima deterministica: l'invio reale richiede il runtime connesso.", "info")) };
}

const SCREEN_BUILDERS = {
  s1: screenNewConversation,
  s2: screenMarkdownCode,
  s3: screenOperationsArtifact,
  s4: screenGovernance,
};

/* non-reference surfaces: honest placeholder (Fase D migration) */
function surfacePlaceholder(label) {
  return h("div", { class: "uix-empty-surface" }, [
    h("div", { class: "uix-empty-title", text: label }),
    h("div", { class: "uix-empty-note", text: "Questa superficie sarà migrata nel nuovo design nelle fasi successive. La funzionalità attuale resta completa e raggiungibile dalla WebUI esistente (route /). Nessuna capacità viene rimossa da questa tranche." }),
  ]);
}

/* ---------------- render ---------------- */
function render() {
  syncToolbarPressed();
  renderSidebar();
  renderHeader();
  content.innerHTML = "";
  closeContext();
  shell.classList.toggle("uix-mobile", state.mobile);
  if (state.nav !== "chat") {
    const current = NAV.flatMap((g) => g.items).find((i) => i.id === state.nav);
    content.appendChild(surfacePlaceholder(current ? current.label : state.nav));
    return;
  }
  content.appendChild(banner);
  const built = (SCREEN_BUILDERS[state.screen] || screenNewConversation)();
  content.appendChild(built.body);
  content.appendChild(built.composer);
  if (state.mobile) content.querySelector(".uix-conv, .uix-newconv")?.scrollTo(0, 0);
}

/* ---------------- boot ---------------- */
(function boot() {
  let pref = "dark";
  try { pref = localStorage.getItem(THEME_KEY) || "dark"; } catch { /* ok */ }
  state.theme = pref;
  applyTheme(pref);
  render();
})();
