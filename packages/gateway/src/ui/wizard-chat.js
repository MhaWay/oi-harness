/* OI — Wizard Chat · backend-driven controller (UI-W01..UI-W08, REV-G-001-91).
 * The backend (WizardService exposed over the wizard.* RPC methods) drives the
 * conversational flow; this controller renders the returned WizardTurn and sends
 * user input back. No simulated data: every message, choice, suggestion and
 * state comes from the backend (wizard.render / wizard.handleTurn turns /
 * wizard.discover results / the folded appliedConfiguration). Governed config
 * apply (propose -> preview -> apply -> verify) and the governed restart run
 * before the completion is declared.
 *
 * Safe rendering (WC-BC02): every dynamic value is rendered through textContent or
 * DOM construction. innerHTML is used only for a fixed, dynamic-free typing
 * indicator. No backend- or user-supplied string ever reaches innerHTML.
 */
"use strict";

const $ = (sel) => document.querySelector(sel);
const transcript = $("#transcript");
const qrWrap = $("#qrWrap");
const qrBox = $("#qr");
const qrLabel = $("#qrLabel");
const freeInput = $("#freeInput");
const sendBtn = $("#sendBtn");

/* WizardStep -> progress index (1..6) for the step indicator. */
const STEP_ORDER = ["welcome", "model-connect", "goals", "profile", "recommended-setup", "completion"];
const STEP_LABELS = ["Benvenuto", "Modello", "Obiettivi", "Profilo", "Personalizzazione", "Completamento"];
/* UI-W03: the defer label is the backend's dispatch id (wizard-bootstrap.ts);
   it is compared, never re-created. */
const MODEL_DEFER_LABEL = "Continua senza modello";

let busy = false;          // a turn is being rendered; input is locked
let currentTurn = null;    // last rendered WizardTurn
let freeHandler = null;    // callback while free text is expected
let lastSuggestedLabels = []; // suggestions seen this session (for config proposal)
let turnSeq = 0;           // UI-W02: per-renderTurn group id
let heroShown = false;     // UI-W01: the first-run hero is shown once
let registryCaps = null;   // UI-W06: the REAL capability registry (wizard.capabilities)

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const scrollBottom = () => { transcript.scrollTop = transcript.scrollHeight; };

/* ------------------------------------------------------------------ *
 * Safe transcript primitives (WC-BC02). Dynamic text -> textContent.  *
 * UI-W02: consecutive assistant messages produced by the SAME          *
 * renderTurn invocation share ONE bubble (single avatar + header).    *
 * ------------------------------------------------------------------ */
let lastGroup = null; // { gid, row, txt } of the last OI bubble

/* UI-BC07 (REV-G-001-94): minimal, SAFE markdown for the wizard chat —
   **bold** and `code` only, rendered through DOM nodes (never innerHTML);
   any other markdown punctuation is shown as plain text, never raw markup. */
function appendRichText(container, text) {
  const src = String(text == null ? "" : text);
  const re = /\*\*([^*]+)\*\*|`([^`]+)`/g;
  let last = 0;
  let m;
  while ((m = re.exec(src)) !== null) {
    if (m.index > last) container.appendChild(document.createTextNode(src.slice(last, m.index)));
    if (m[1] !== undefined) {
      const b = document.createElement("b");
      b.textContent = m[1];
      container.appendChild(b);
    } else {
      const c = document.createElement("code");
      c.textContent = m[2];
      container.appendChild(c);
    }
    last = re.lastIndex;
  }
  if (last < src.length) container.appendChild(document.createTextNode(src.slice(last)));
}

function addMsg(role, text, groupId) {
  // UI-W02: append into the previous bubble when it belongs to the same turn.
  if (role === "oi" && groupId && lastGroup && lastGroup.gid === groupId
      && transcript.contains(lastGroup.row)) {
    lastGroup.txt.appendChild(document.createTextNode("\n"));
    appendRichText(lastGroup.txt, text); // UI-BC07: safe minimal markdown
    scrollBottom();
    return lastGroup.row;
  }
  const row = document.createElement("div");
  row.className = "msg " + role;
  if (role === "oi") {
    const avatar = document.createElement("span");
    avatar.className = "avatar";
    avatar.textContent = "O";
    row.appendChild(avatar);
  }
  const body = document.createElement("div");
  body.className = "body";
  if (role === "oi") {
    const who = document.createElement("div");
    who.className = "who";
    who.textContent = "OI";
    body.appendChild(who);
  }
  const txt = document.createElement("div");
  txt.className = "txt";
  appendRichText(txt, text); // SAFE: DOM nodes only, never innerHTML
  body.appendChild(txt);
  row.appendChild(body);
  transcript.appendChild(row);
  if (role === "oi") lastGroup = { gid: groupId || null, row, txt };
  else lastGroup = null;
  scrollBottom();
  return row;
}

/* Typing indicator: fixed markup, no dynamic content — the only innerHTML here. */
function showTyping() {
  const row = document.createElement("div");
  row.className = "msg oi typing";
  row.setAttribute("aria-hidden", "true");
  row.innerHTML =
    '<span class="avatar">O</span>' +
    '<div class="body"><div class="txt">' +
    '<span class="tdot"></span><span class="tdot"></span><span class="tdot"></span>' +
    "</div></div>";
  transcript.appendChild(row);
  scrollBottom();
  return row;
}

async function say(text, delay, groupId) {
  busy = true;
  const t = showTyping();
  await wait(delay == null ? Math.min(900, 380 + String(text).length * 6) : delay);
  t.remove();
  addMsg("oi", text, groupId);
  busy = false;
}
function sysLine(text) { lastGroup = null; addMsg("sys", text); }
function userSay(text) { lastGroup = null; addMsg("user", text); }

/* ------------------------------------------------------------------ *
 * UI-BC06 (REV-G-001-94): the governed re-opening opening. The       *
 * sentence is adapted to what the AUTHORITATIVE record ACTUALLY     *
 * states (model / working directory) — never more; the name is NEVER *
 * re-asked when it was never persisted (session-scoped).            *
 * ------------------------------------------------------------------ */
function reopeningLine() {
  const p = stateProjection(sessionState);
  const parts = [];
  if (p.model.id) parts.push("il tuo modello è configurato");
  if (p.authorizations.workingDirectory) parts.push("hai già autorizzato una cartella di lavoro");
  if (parts.length > 0) {
    return "Bentornato! " + parts.join(" e ") + ". Cosa vuoi modificare?";
  }
  return "Bentornato! La tua configurazione è salvata. Cosa vuoi modificare?";
}

/* ------------------------------------------------------------------ *
 * UI-W01: first-run hero (real state only; shown once, on welcome).   *
 * ------------------------------------------------------------------ */
function renderHero() {
  if (heroShown) return;
  heroShown = true;
  const hero = document.createElement("div");
  hero.className = "hero";
  const logo = document.createElement("span");
  logo.className = "herologo";
  logo.textContent = "O";
  const h1 = document.createElement("h1");
  h1.textContent = "Benvenuto in OI";
  const intro = document.createElement("p");
  intro.className = "intro";
  intro.textContent = "Sono il tuo assistente personale. Posso aiutarti a organizzare il lavoro, gestire informazioni e svolgere attività sui tuoi dispositivi. Configuriamo insieme il tuo assistente.";
  const promise = document.createElement("p");
  promise.className = "promise";
  promise.textContent = "Ti chiederò sempre il permesso prima di attivare funzionalità che richiedono accesso ai tuoi dati.";
  hero.appendChild(logo);
  hero.appendChild(h1);
  hero.appendChild(intro);
  hero.appendChild(promise);
  transcript.appendChild(hero);
  scrollBottom();
}

/* ------------------------------------------------------------------ *
 * Input controls: quick replies, chips, free text. All labels are     *
 * rendered with textContent (WC-BC02).                                *
 * UI-W05: on narrow viewports at most 4 quick replies are visible,    *
 * with a "Mostra altre opzioni" expander. Quick replies and the       *
 * free-text input are ALWAYS available together.                      *
 * ------------------------------------------------------------------ */
function clearQR() {
  qrWrap.classList.add("hidden");
  qrBox.textContent = "";
  qrLabel.textContent = "";
}

function isNarrow() {
  return window.matchMedia("(max-width: 760px)").matches;
}

function showQR(label, items, onPick) {
  qrLabel.textContent = label || "";
  qrBox.textContent = "";
  const cap = isNarrow() && items.length > 4 ? 4 : items.length;
  const buttons = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const b = document.createElement("button");
    b.className = "qr" + (it.primary ? " primary" : "");
    b.textContent = it.label; // SAFE
    if (i >= cap) b.classList.add("hiddenitem");
    b.addEventListener("click", () => {
      if (busy) return;
      userSay(it.label);
      clearQR();
      onPick(it);
    });
    qrBox.appendChild(b);
    buttons.push(b);
  }
  if (cap < items.length) {
    const more = document.createElement("button");
    more.className = "qr-more";
    more.textContent = "Mostra altre opzioni (" + (items.length - cap) + ")";
    more.addEventListener("click", () => {
      for (let i = cap; i < buttons.length; i++) buttons[i].classList.remove("hiddenitem");
      more.remove();
      scrollBottom();
    });
    qrBox.appendChild(more);
  }
  qrWrap.classList.remove("hidden");
  scrollBottom();
}

function chipSelect(label, options, onDone) {
  qrLabel.textContent = label || "";
  qrBox.textContent = "";
  const sel = new Set();
  const cap = isNarrow() && options.length > 4 ? 4 : options.length;
  const buttons = [];
  for (let i = 0; i < options.length; i++) {
    const opt = options[i];
    const b = document.createElement("button");
    b.className = "qr";
    b.textContent = opt; // SAFE
    if (i >= cap) b.classList.add("hiddenitem");
    b.addEventListener("click", () => {
      if (sel.has(opt)) { sel.delete(opt); b.classList.remove("sel"); }
      else { sel.add(opt); b.classList.add("sel"); }
    });
    qrBox.appendChild(b);
    buttons.push(b);
  }
  const ok = document.createElement("button");
  ok.className = "qr primary";
  ok.textContent = "Conferma";
  ok.style.marginLeft = "4px";
  ok.addEventListener("click", () => {
    if (busy || sel.size === 0) return;
    const labels = [...sel];
    userSay("Scelgo: " + labels.join(", "));
    clearQR();
    onDone(labels);
  });
  qrBox.appendChild(ok);
  if (cap < options.length) {
    const more = document.createElement("button");
    more.className = "qr-more";
    more.textContent = "Mostra altre opzioni (" + (options.length - cap) + ")";
    more.addEventListener("click", () => {
      for (let i = cap; i < buttons.length; i++) buttons[i].classList.remove("hiddenitem");
      more.remove();
      scrollBottom();
    });
    qrBox.appendChild(more);
  }
  qrWrap.classList.remove("hidden");
  scrollBottom();
}

function expectFree(placeholder, handler) {
  freeInput.placeholder = placeholder || "Scrivi qui…";
  freeHandler = handler;
  freeInput.focus();
}

/* UI-W05: the free-text input is ALWAYS available together with the quick
   replies: with an active handler it feeds the handler; otherwise the text
   goes straight to the backend turn (which decides, fail-closed). */
function submitFree() {
  if (busy) return;
  const v = freeInput.value.trim();
  if (!v) return;
  freeInput.value = "";
  freeInput.placeholder = "Scrivi qui…";
  const h = freeHandler;
  freeHandler = null;
  userSay(v);
  if (h) { h(v); return; }
  submit({ kind: "free-text", text: v }).catch(() => { /* surfaced by submit */ });
}

sendBtn.addEventListener("click", submitFree);
freeInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submitFree(); }
});

/* ------------------------------------------------------------------ *
 * Local session state (for the side summary + config derivation).    *
 * Updated from the turns/inputs the controller observes; the backend *
 * remains the source of truth for the flow.                          *
 * ------------------------------------------------------------------ */
const sessionState = {
  name: "",
  goals: [],
  profile: "",
  // WC-BC12: distinguish the PROVIDER/ENDPOINT (baseUrl) from the MODEL
  // (modelId). Presence of an endpoint is NOT a selected model; presence of
  // models in the discovered list is NOT suitability verification.
  modelEndpoint: "",
  model: "",
  modelVerified: false,
  modelDeferred: false,
  applied: false,
  appliedVerified: false,
  // UI-W04/W08: the AUTHORITATIVE folded applied configuration, mirrored from
  // the turn payload (wizard.render appliedConfiguration). ABSENT => null.
  appliedConfiguration: null,
  // UI-BC04: the features the backend suggested this session + the features
  // the user explicitly left off (both feed the summary projection).
  suggested: [],
  leftOff: [],
};

/* ------------------------------------------------------------------ *
 * UI-W04: step bar — four distinct states derived from real data:    *
 * completed (green) / in progress (accent) / to-configure (gray) /   *
 * model deferred (orange).                                           *
 * ------------------------------------------------------------------ */
function renderSteps(step) {
  const nav = $("#steps");
  nav.textContent = "";
  const cur = STEP_ORDER.indexOf(step) >= 0 ? STEP_ORDER.indexOf(step) + 1 : 1;
  STEP_LABELS.forEach((label, i) => {
    const b = document.createElement("button");
    let cls = "step";
    if (i + 1 < cur) cls += " done";
    else if (i + 1 === cur) cls += " on";
    else cls += " todo";
    // The model step is DEFERRED (orange) when the user chose "Continua senza
    // modello" and the conversation already moved past it (real state).
    if (i === 1 && sessionState.modelDeferred && cur > 2) {
      cls = "step deferred";
    }
    b.className = cls;
    b.type = "button";
    b.title = label + (cls.includes("done") ? " — completato" : cls.includes("deferred") ? " — rimandato" : cls.includes("on") ? " — in corso" : " — da configurare");
    const dot = document.createElement("span");
    dot.className = "dot";
    const lbl = document.createElement("span");
    lbl.className = "lbl";
    lbl.textContent = (i + 1) + ". " + label; // SAFE (static label)
    b.appendChild(dot);
    b.appendChild(lbl);
    nav.appendChild(b);
  });
}

/* ------------------------------------------------------------------ *
 * UI-BC04 (REV-G-001-94): ONE coherent state projection — every      *
 * surface (the summary table "La tua configurazione", the verified-  *
 * connection card and the completion card) renders from THIS object, *
 * never from independent readings. FIVE distinct groups:             *
 *   Identità e preferenze personali / Modello / Funzionalità /       *
 *   Autorizzazioni / Configurazioni rimandate.                      *
 * The S11-class contradiction is gone: the selected model is NEVER  *
 * an authorization — it lives under "Modello" (with the connection/ *
 * inference verification AS THE SCOPED RECORD STATES);               *
 * "Autorizzazioni" carries ONLY the real authorizations (the         *
 * working-directory perimeter + the capability grants from the        *
 * authoritative applied record). Fail-closed: an absent field        *
 * projects nothing — no fabricated state.                            *
 * ------------------------------------------------------------------ */
function stateProjection(session) {
  const fold = session.appliedConfiguration;
  const ops = fold && Array.isArray(fold.ops) ? fold.ops : [];
  const hasOp = (kind, target) => ops.some((o) => o && o.kind === kind && (target === undefined || o.target === target));
  const wdOp = ops.find((o) => o && o.kind === "set_working_directory");
  const selOp = ops.find((o) => o && o.kind === "select_model");
  // Modello: the selected model id + verification AS THE SCOPED RECORD
  // STATES (the record never claims more than it holds).
  const model = {
    id: session.model || (selOp && selOp.target) || "",
    verified: session.modelVerified === true,
    inferenceVerified: Boolean(currentTurn && currentTurn.modelInferenceVerified === true),
    deferred: session.modelDeferred === true,
    endpoint: session.modelEndpoint || "",
    fromRecord: Boolean(selOp),
  };
  // Funzionalità: per-feature status from the REAL capability registry +
  // the authoritative applied record ("disponibile" ONLY when really on).
  const features = (session.suggested || []).map((s) => {
    const capId = FEATURE_CAP_IDS[s.id];
    if (capId && hasOp("enable_capability", capId)) return { title: s.title, status: "disponibile" };
    if (registryCaps && capId && !registryCap(capId)) return { title: s.title, status: "non disponibile in questa installazione" };
    return { title: s.title, status: "da configurare" };
  });
  // Autorizzazioni: ONLY real authorizations — the working-directory
  // perimeter and the capability grants. The selected model is NOT one.
  const authorizations = {
    workingDirectory: wdOp && wdOp.target ? String(wdOp.target) : "",
    capabilityGrants: ops.filter((o) => o && o.kind === "enable_capability").map((o) => String(o.target)),
  };
  // Configurazioni rimandate: what the user actually postponed.
  const deferred = [];
  if (model.deferred) deferred.push("Modello: lo colleghi quando vuoi");
  for (const t of session.leftOff || []) deferred.push(t + ": resta disattivata");
  return {
    identity: { name: session.name || "", goals: session.goals || [], profile: session.profile || "" },
    model,
    features,
    authorizations,
    deferred,
  };
}

/* Map a capability id to its natural registry name (real record only). */
function capLabel(id) {
  if (registryCaps && registryCaps.byId && registryCaps.byId[id]) return registryCaps.byId[id].name;
  return String(id);
}

/* The Modello summary line: id + verification exactly as the scoped record
   states it (never more). */
function modelSummaryText(p) {
  if (p.model.id) {
    return p.model.id + (p.model.verified || p.model.inferenceVerified ? " · verificato" : " · da verificare");
  }
  if (p.model.deferred) return "rimandato: lo colleghi quando vuoi";
  if (p.model.endpoint) return "indirizzo indicato, da verificare";
  return "";
}

/* UI-BC04: the five summary groups. A group with nothing real stays out;
   editable identity rows keep the real re-open behaviour. */
const SUM_GROUPS = [
  {
    label: "Identità e preferenze personali",
    rows: [
      { label: "Nome", value: (p) => p.identity.name, editable: true },
      { label: "Obiettivo", value: (p) => p.identity.goals.join(" · "), editable: true },
      { label: "Profilo", value: (p) => p.identity.profile, editable: true },
    ],
  },
  {
    label: "Modello",
    rows: [
      { label: "Modello", value: (p) => modelSummaryText(p), editable: true },
    ],
  },
  {
    label: "Funzionalità",
    dynamic: (p) => p.features.map((f) => ({ label: f.title, value: f.status })),
  },
  {
    label: "Autorizzazioni",
    dynamic: (p) => {
      const out = [];
      if (p.authorizations.workingDirectory) out.push({ label: "Cartella di lavoro", value: "perimetro: " + p.authorizations.workingDirectory });
      for (const grant of p.authorizations.capabilityGrants) out.push({ label: "Funzionalità concessa", value: capLabel(grant) });
      return out;
    },
  },
  {
    label: "Configurazioni rimandate",
    dynamic: (p) => p.deferred.map((d) => ({ label: "Rimandata", value: d })),
  },
];

function renderSummary() {
  const panel = $("#summary");
  const body = $("#sumBody");
  body.textContent = "";
  const p = stateProjection(sessionState); // UI-BC04: ONE projection everywhere
  let hasRealValue = false;
  for (const group of SUM_GROUPS) {
    const rows = group.dynamic ? group.dynamic(p) : group.rows.map((r) => ({ label: r.label, value: r.value(p), editable: r.editable }));
    const filled = rows.filter((r) => r.value);
    if (!filled.length) continue; // nothing real in this group => stays out
    hasRealValue = true;
    const g = document.createElement("div");
    g.className = "sum-group";
    const gh = document.createElement("div");
    gh.className = "sum-group-h";
    gh.textContent = group.label; // SAFE (static label)
    g.appendChild(gh);
    for (const row of rows) {
      const item = document.createElement("div");
      item.className = "sum-item" + (row.editable ? " editable" : "");
      const kk = document.createElement("div");
      kk.className = "k";
      kk.textContent = row.label;
      const vv = document.createElement("div");
      vv.className = "v" + (row.value ? "" : " empty");
      vv.textContent = row.value || "non ancora indicato"; // SAFE
      item.appendChild(kk);
      item.appendChild(vv);
      if (row.editable) {
        item.title = "Tocca per parlarne";
        item.setAttribute("role", "button");
        item.tabIndex = 0;
        const reopen = () => { if (!busy) reopenTopic(row.label.toLowerCase()); };
        item.addEventListener("click", reopen);
        item.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); reopen(); } });
      }
      g.appendChild(item);
    }
    body.appendChild(g);
  }
  // UI-W01: progressive reveal — hidden while it contains only empty values.
  if (hasRealValue) {
    if (panel.classList.contains("pre")) {
      panel.classList.remove("pre");
      panel.classList.add("reveal");
    }
  } else {
    panel.classList.add("pre");
  }
}

/* UI-W04: re-open a topic by submitting a real free-text handleTurn. */
async function reopenTopic(topicLabel) {
  const text = "Voglio modificare: " + topicLabel;
  userSay(text);
  const turn = await rpc("wizard.handleTurn", { input: { kind: "free-text", text } });
  await renderTurn(turn);
}

/* Create an empty OI message row and return its .txt container so callers can
   append safe DOM (cards) without touching innerHTML. */
function addOiContainer(gid) {
  const row = document.createElement("div");
  row.className = "msg oi";
  const avatar = document.createElement("span");
  avatar.className = "avatar";
  avatar.textContent = "O";
  const body = document.createElement("div");
  body.className = "body";
  const who = document.createElement("div");
  who.className = "who";
  who.textContent = "OI";
  const txt = document.createElement("div");
  txt.className = "txt";
  body.appendChild(who);
  body.appendChild(txt);
  row.appendChild(avatar);
  row.appendChild(body);
  transcript.appendChild(row);
  if (gid) lastGroup = { gid, row, txt };
  scrollBottom();
  return txt;
}

/* ------------------------------------------------------------------ *
 * UI-W06: per-feature consent cards.                                  *
 * Explanations come from the REAL capability registry when it lists   *
 * the capability; otherwise short honest frontend copy keyed by       *
 * feature id. Buttons: [Attiva] [Lascia disattivata] [Come funziona?].*
 * Attiva/Lascia disattivata go through the GOVERNED proposal flow     *
 * (propose -> preview -> confirm -> apply): the ONLY mutation path.   *
 * ------------------------------------------------------------------ */

/* Feature-id -> capability id, ONLY when the registry really lists it. */
const FEATURE_CAP_IDS = {
  memory: "memory.governed",
  "projects-tasks": "automation.scheduler",
  notes: "integration.obsidian",
  devices: "identity.device",
  sharing: "ordis.delegation",
  coding: "models.provider",
};

/* Honest per-feature copy (frontend) for the fields the registry does NOT
   provide (dati usati / come disattivarla / perché consigliata). */
const FEATURE_COPY = {
  memory: {
    perche: "mi hai raccontato di voler gestire informazioni e ricordi.",
    dati: "ciò che decidi di affidarmi: preferenze e contesto delle conversazioni.",
    disattiva: "scrivimi «disattiva la memoria»: da quel momento non ricorderò più nulla di nuovo.",
  },
  "projects-tasks": {
    perche: "mi hai raccontato di voler organizzare il lavoro.",
    dati: "le liste, le attività e le scadenze che crei.",
    disattiva: "scrivimi «disattiva progetti e attività»: le liste resteranno al loro posto.",
  },
  notes: {
    perche: "mi hai raccontato di voler prendere appunti.",
    dati: "le note che scrivi e organizzi.",
    disattiva: "scrivimi «disattiva le note»: non ne creerò più di nuove.",
  },
  devices: {
    perche: "mi hai raccontato di voler essere disponibile sui tuoi dispositivi.",
    dati: "lo stato delle tue attività, per condividerlo con i tuoi dispositivi.",
    disattiva: "scrivimi «disattiva i dispositivi»: OI resterà solo su questo computer.",
  },
  sharing: {
    perche: "mi hai raccontato di voler collaborare con altre persone.",
    dati: "le liste e i promemoria che scegli di condividere.",
    disattiva: "scrivimi «disattiva la condivisione»: niente verrà condiviso.",
  },
  coding: {
    perche: "mi hai raccontato di voler programmare.",
    dati: "il codice e le domande che mi fai.",
    disattiva: "scrivimi «disattiva il supporto alla programmazione»: resteranno le altre funzioni.",
  },
  "working-directory": {
    perche: "per lavorare in sicurezza ho bisogno di sapere su quali file posso agire.",
    dati: "i file dentro la cartella che scegli.",
    disattiva: "scrivimi «cambia cartella di lavoro»: potrai indicarne un'altra.",
  },
};

function registryCap(id) {
  if (registryCaps && registryCaps.byId && registryCaps.byId[id]) return registryCaps.byId[id];
  return null;
}

/* Build the explanation block lines for a feature card (real registry data
   first; honest frontend copy where the registry does not provide data). */
function featureExplLines(featId, title) {
  const capId = FEATURE_CAP_IDS[featId];
  const cap = capId ? registryCap(capId) : null;
  const copy = FEATURE_COPY[featId] || FEATURE_COPY.memory;
  const lines = [];
  lines.push(["Cosa permette di fare:", cap ? cap.description : copy.perche]);
  lines.push(["Perché ti viene consigliata:", copy.perche]);
  lines.push(["Quali dati usa:", copy.dati]);
  // Autorizzazioni (UI-BC05): ONLY from the registry (real
  // requiresPermissions list) + a PRECISE statement of whether the access is
  // ALREADY available (the working-directory perimeter already covers it) or
  // STILL TO BE granted — never the ambiguous "nessuna autorizzazione
  // aggiuntiva" alone.
  const perimeterActive = workingDirectoryPerimeterActive();
  if (cap) {
    const perms = Array.isArray(cap.requiresPermissions) ? cap.requiresPermissions : [];
    if (perms.length > 0) {
      lines.push(["Quali autorizzazioni richiede:", perms.join(", ") + " — da concedere: le chiederemo con la tua conferma."]);
    } else if (perimeterActive) {
      lines.push(["Quali autorizzazioni richiede:", "già disponibili: il perimetro della cartella di lavoro le copre; nessuna autorizzazione aggiuntiva richiesta."]);
    } else {
      lines.push(["Quali autorizzazioni richiede:", "ancora da concedere: resteranno dentro i limiti che confermi."]);
    }
  } else {
    lines.push(["Quali autorizzazioni richiede:", "nulla di particolare: resta dentro i limiti che confermi"]);
  }
  lines.push(["Come disattivarla:", copy.disattiva]);
  return lines;
}

function renderSuggestions(suggestions) {
  lastSuggestedLabels = suggestions.map((s) => s.title);
  // UI-BC04: remember the REAL backend suggestions for the summary projection
  // (feature status comes from the registry + the applied record only).
  sessionState.suggested = suggestions.map((s) => ({ id: String(s.id), title: String(s.title) }));
  const txt = addOiContainer();
  const card = document.createElement("div");
  card.className = "card";
  const h = document.createElement("h4");
  h.textContent = "Ecco come posso aiutarti";
  card.appendChild(h);
  const sub = document.createElement("div");
  sub.className = "sub";
  sub.textContent = "Ogni funzionalità si attiva solo con il tuo consenso. Puoi modificarla in ogni momento.";
  card.appendChild(sub);
  for (const s of suggestions) {
    const feat = document.createElement("div");
    feat.className = "feat";
    const ico = document.createElement("span");
    ico.className = "ico";
    ico.textContent = "✦";
    const wrap = document.createElement("div");
    wrap.className = "fwrap";
    const b = document.createElement("b");
    b.textContent = s.title; // SAFE
    const desc = document.createElement("span");
    desc.textContent = s.description; // SAFE
    wrap.appendChild(b);
    wrap.appendChild(desc);

    // UI-W06 buttons: [Attiva] [Lascia disattivata] [Come funziona?]
    const btns = document.createElement("div");
    btns.className = "featbtns";
    const on = document.createElement("button");
    on.className = "featbtn primary";
    on.textContent = "Attiva";
    on.addEventListener("click", () => {
      if (busy) return;
      userSay("Attiva: " + s.title);
      featureConsentFlow(s.id, s.title, true);
    });
    const off = document.createElement("button");
    off.className = "featbtn";
    off.textContent = "Lascia disattivata";
    off.addEventListener("click", () => {
      if (busy) return;
      userSay("Lascia disattivata: " + s.title);
      featureOff(s.title);
    });
    const how = document.createElement("button");
    how.className = "featbtn";
    how.textContent = "Come funziona?";
    how.setAttribute("aria-expanded", "false");
    const expl = document.createElement("div");
    expl.className = "featexpl";
    for (const [k, v] of featureExplLines(s.id, s.title)) {
      const line = document.createElement("div");
      line.className = "xline";
      const kb = document.createElement("b");
      kb.textContent = k + " ";
      const vt = document.createElement("span");
      vt.textContent = v; // SAFE
      line.appendChild(kb);
      line.appendChild(vt);
      expl.appendChild(line);
    }
    how.addEventListener("click", () => {
      const open = expl.classList.toggle("open");
      how.setAttribute("aria-expanded", open ? "true" : "false");
      scrollBottom();
    });
    btns.appendChild(on);
    btns.appendChild(off);
    btns.appendChild(how);
    wrap.appendChild(btns);
    wrap.appendChild(expl);
    feat.appendChild(ico);
    feat.appendChild(wrap);
    card.appendChild(feat);
  }

  // UI-W06: the filesystem/working-directory feature gets an explicit
  // representation of the perimeter (real folder path when applied).
  const wd = workingDirectoryInfo();
  if (wd) {
    const feat = document.createElement("div");
    feat.className = "feat";
    const ico = document.createElement("span");
    ico.className = "ico";
    ico.textContent = "🗀";
    const wrap = document.createElement("div");
    wrap.className = "fwrap";
    const b = document.createElement("b");
    b.textContent = "Cartella di lavoro";
    const desc = document.createElement("span");
    desc.textContent = "Il perimetro dentro cui posso leggere e scrivere i tuoi file.";
    wrap.appendChild(b);
    wrap.appendChild(desc);
    const scope = document.createElement("div");
    scope.className = "featexpl open";
    const addLine = (label, value) => {
      const line = document.createElement("div");
      line.className = "xline";
      const kb = document.createElement("b");
      kb.textContent = label + " ";
      const vt = document.createElement("span");
      vt.textContent = value; // SAFE
      line.appendChild(kb);
      line.appendChild(vt);
      scope.appendChild(line);
    };
    addLine("Cartella scelta:", wd.path);
    addLine("Lettura:", "consentita dentro la cartella");
    addLine("Scrittura:", "consentita dentro la cartella");
    addLine("Shell/exec:", "non consentita quando il perimetro è attivo");
    wrap.appendChild(scope);
    feat.appendChild(ico);
    feat.appendChild(wrap);
    card.appendChild(feat);
  }

  txt.appendChild(card);
  scrollBottom();
}

/* UI-BC05: TRUE only when the AUTHORITATIVE applied record really authorizes
   a working directory (a proposed folder is NOT yet an authorization). */
function workingDirectoryPerimeterActive() {
  const fold = sessionState.appliedConfiguration;
  return Boolean(fold && Array.isArray(fold.ops) && fold.ops.some((o) => o && o.kind === "set_working_directory"));
}

/* Real working-directory info: the applied record (authoritative) or the
   folder the backend proposes for this installation (turn.workingDir). */
function workingDirectoryInfo() {
  const fold = sessionState.appliedConfiguration;
  if (fold && Array.isArray(fold.ops)) {
    const op = fold.ops.find((o) => o.kind === "set_working_directory");
    if (op && op.target) return { path: op.target };
  }
  if (currentTurn && typeof currentTurn.workingDir === "string" && currentTurn.workingDir !== "") {
    return { path: currentTurn.workingDir };
  }
  return null;
}

/* UI-W06: [Lascia disattivata] records the choice in the conversation and
   leaves the feature off (the governed proposal flow only carries what the
   user activated). */
function featureOff(title) {
  // UI-BC04: an explicit "Lascia disattivata" choice is a REAL deferred item.
  if (!sessionState.leftOff.includes(title)) sessionState.leftOff.push(title);
  sysLine("Va bene: " + title + " resta disattivata. Puoi attivarla quando vuoi.");
  renderSummary();
}

/* UI-W06: [Attiva] runs the SINGLE-feature governed proposal flow:
   propose -> preview -> "Conferma e applica" -> apply. The feature is only
   recorded when the backend apply reports verified === true. This is the
   same propose/preview/apply path the completion uses — the only mutation
   path. Fail-closed: an unauthorized operator or a refused ceiling surfaces
   the backend's explicit refusal. */
async function featureConsentFlow(featId, title, enable) {
  const capId = FEATURE_CAP_IDS[featId];
  if (!capId || !registryCap(capId)) {
    sysLine("Questa funzionalità non è disponibile in questa installazione: non posso attivarla.");
    return;
  }
  busy = true;
  try {
    const ops = [{ kind: "enable_capability", target: capId }];
    let proposal;
    try {
      proposal = await rpc("wizard.propose", { ops });
    } catch (e) {
      sysLine("Proposta non disponibile: " + (e && e.message ? e.message : e));
      return;
    }
    if (!proposal || proposal.ok === false) {
      sysLine("La proposta è stata rifiutata: " + ((proposal && proposal.reason) || "operazione non consentita"));
      return;
    }
    let preview;
    try {
      preview = await rpc("wizard.preview", { proposal: proposal.proposal });
    } catch (e) {
      sysLine("Anteprima non disponibile: " + (e && e.message ? e.message : e));
      return;
    }
    if (!preview || preview.ok === false) {
      sysLine("Anteprima non valida: " + ((preview && preview.reason) || "errore"));
      return;
    }
    const confirmed = await new Promise((resolve) => {
      renderPreviewCard(preview, () => resolve(true), () => resolve(false), "Conferma e applica");
    });
    if (!confirmed) {
      sysLine(title + " non è stata attivata: puoi riprovare quando vuoi.");
      return;
    }
    let applied;
    try {
      applied = await rpc("wizard.apply", { proposal: proposal.proposal, preview: preview.preview });
    } catch (e) {
      sysLine("Attivazione non riuscita: " + (e && e.message ? e.message : e));
      return;
    }
    if (!applied || applied.ok === false || applied.verified !== true) {
      sysLine("Attivazione non riuscita: " + ((applied && applied.reason) || "la verifica sullo stato salvato non è riuscita"));
      return;
    }
    // Real state only: mirror the authoritative folded record + refresh.
    if (applied.state && Array.isArray(applied.state.appliedOps)) {
      sessionState.appliedConfiguration = {
        version: applied.state.version,
        ops: applied.state.appliedOps.map((o) => ({ kind: String(o.kind), target: String(o.target) })),
      };
    }
    sysLine(title + " è attiva. “" + title + "” compare adesso nella tua configurazione.");
    renderSummary();
    renderSteps(currentTurn ? currentTurn.step : "recommended-setup");
  } finally {
    busy = false;
  }
}

/* ------------------------------------------------------------------ *
 * RPC helpers. Every call goes to the real backend (wizard.* RPC).   *
 * ------------------------------------------------------------------ */
async function rpc(method, params) {
  if (!window.OH || typeof window.OH.rpc !== "function") {
    throw new Error("connessione al backend non disponibile");
  }
  return window.OH.rpc(method, params);
}

/* Derive a conservative config proposal from the conversation outcome.
   Goals map to capability ids; the connected model maps to select_model. */
function deriveConfigOps() {
  const ops = [];
  const seen = new Set();
  const add = (kind, target) => {
    const key = kind + ":" + target;
    if (seen.has(key)) return;
    seen.add(key);
    ops.push({ kind, target });
  };
  // Baseline governed runtime (idempotent, within the wizard authority ceiling).
  add("enable_capability", "runtime.governed");
  // Goal-driven capabilities (conservative, transparent in the preview).
  const g = sessionState.goals.join(" ").toLowerCase();
  if (/programm|codice|svilupp/.test(g)) add("enable_capability", "models.provider");
  if (/document|informazione|attività|scadenz|lavoro|quotidian/.test(g)) {
    add("enable_capability", "memory.governed");
    add("enable_capability", "automation.scheduler");
  }
  if (/dispositiv/.test(g)) {
    add("enable_capability", "identity.device");
    add("enable_capability", "continuity.p19b");
  }
  if (/collabor/.test(g)) add("enable_capability", "ordis.delegation");
  // WC-BC12: select_model targets the MODEL id (not the endpoint URL). The
  // endpoint alone is never a valid select_model target.
  if (sessionState.model) {
    add("select_model", sessionState.model);
  }
  return ops;
}

/* Render a governed preview card (safe DOM) with an explicit confirm/cancel.
   UI-W07: the heading is "Rivedi le modifiche" and the CONCRETE changes are
   itemized. "Apri la chat" is NEVER part of the preview surface. */
function renderPreviewCard(preview, onConfirm, onCancel, confirmLabel) {
  const txt = addOiContainer();
  const card = document.createElement("div");
  card.className = "card";
  const h = document.createElement("h4");
  const pill = document.createElement("span");
  pill.className = "pill";
  pill.textContent = "anteprima";
  h.appendChild(pill);
  h.appendChild(document.createTextNode(" Rivedi le modifiche"));
  card.appendChild(h);
  const sub = document.createElement("div");
  sub.className = "sub";
  sub.textContent = "Controlla cosa verrà modificato. Nulla cambia senza la tua conferma.";
  card.appendChild(sub);
  for (const eff of preview.effects || []) {
    const kv = document.createElement("div");
    kv.className = "kv";
    const k = document.createElement("span");
    k.className = "k";
    k.textContent = "• " + eff; // SAFE (itemized concrete change)
    kv.appendChild(k);
    card.appendChild(kv);
  }
  if (preview.wouldDeny && preview.wouldDeny.length) {
    const warn = document.createElement("div");
    warn.className = "kv";
    const wk = document.createElement("span");
    wk.className = "k";
    wk.textContent = "verrebbe negato: " + preview.wouldDeny.map((d) => d.reason || d.code).join(", ");
    warn.appendChild(wk);
    card.appendChild(warn);
  }
  const btns = document.createElement("div");
  btns.className = "cardbtns";
  // UI-BC05 (REV-G-001-94): after confirm or cancel the preview stays in
  // the conversation history as a NON-INTERACTIVE received card: the
  // buttons are replaced by a small "ricevuta" marker.
  const makeReceipt = (label) => {
    btns.remove();
    const r = document.createElement("div");
    r.className = "receipt";
    r.textContent = "ricevuta · " + label;
    card.appendChild(r);
    scrollBottom();
  };
  const ok = document.createElement("button");
  ok.className = "cbtn primary";
  ok.textContent = confirmLabel || "Conferma e applica";
  ok.addEventListener("click", () => { ok.disabled = true; cancel.disabled = true; makeReceipt("confermata"); onConfirm(); });
  const cancel = document.createElement("button");
  cancel.className = "cbtn ghost";
  cancel.textContent = "Annulla";
  cancel.addEventListener("click", () => { ok.disabled = true; cancel.disabled = true; makeReceipt("annullata"); onCancel(); });
  btns.appendChild(ok);
  btns.appendChild(cancel);
  card.appendChild(btns);
  txt.appendChild(card);
  scrollBottom();
}

/* ------------------------------------------------------------------ *
 * UI-BC05 (REV-G-001-94): the folder-authorization preview card.     *
 * Renders EXACTLY: the heading "Accesso alla cartella di lavoro",    *
 * the concrete path, ONLY the faculties the backend preview payload  *
 * actually lists (a faculty absent from the payload is never        *
 * rendered), the external-access lock line, the settings note and   *
 * the buttons "Conferma e applica · Annulla". A FLAT card (no       *
 * nested cards — S07-class mobile fix); after confirm/cancel it      *
 * becomes a static "ricevuta" card like every other preview.        *
 * ------------------------------------------------------------------ */
const FACULTY_TEXTS = {
  read: "✓ Lettura dei documenti",
  write: "✓ Creazione e modifica dei file",
};

/* Map ONE backend-listed faculty to its exact line. Defensive: an unknown
   id never gets a line; a faculty the payload marks unverified/un-
   supported is NOT rendered (show only what is really supported). */
function facultyLineFor(faculty) {
  const isObj = typeof faculty === "object" && faculty !== null;
  const id = String((isObj ? (faculty.id || faculty.kind || faculty.faculty) : faculty) || "");
  const verified = isObj ? (faculty.verified !== false && faculty.supported !== false) : true;
  if (!verified) return null;
  const low = id.toLowerCase();
  if (/read|lettura|document/.test(low)) return FACULTY_TEXTS.read;
  if (/write|creazione|modifica|file|scrittura/.test(low)) return FACULTY_TEXTS.write;
  return null;
}

function renderFolderPreviewCard(preview, folderPath, onConfirm, onCancel) {
  const txt = addOiContainer();
  const card = document.createElement("div");
  card.className = "card folder-preview";
  const h = document.createElement("h4");
  h.textContent = "Accesso alla cartella di lavoro";
  card.appendChild(h);
  const path = document.createElement("div");
  path.className = "fpath";
  path.textContent = String(folderPath || ""); // SAFE (concrete path)
  card.appendChild(path);
  // Faculties: ONLY what the backend preview payload really lists.
  const faculties = Array.isArray(preview.faculties) ? preview.faculties : [];
  for (const f of faculties) {
    const line = facultyLineFor(f);
    if (!line) continue;
    const d = document.createElement("div");
    d.className = "fline";
    d.textContent = line; // SAFE (fixed, exact copy)
    card.appendChild(d);
  }
  const lock = document.createElement("div");
  lock.className = "fline lock";
  lock.textContent = "🔒 Accesso esterno alla cartella non consentito per queste operazioni";
  card.appendChild(lock);
  const note = document.createElement("div");
  note.className = "sub";
  note.textContent = "Potrai modificare questa autorizzazione dalle Impostazioni.";
  card.appendChild(note);
  const btns = document.createElement("div");
  btns.className = "cardbtns";
  // UI-BC05: static "ricevuta" card after confirm/cancel (as every preview).
  const makeReceipt = (label) => {
    btns.remove();
    const r = document.createElement("div");
    r.className = "receipt";
    r.textContent = "ricevuta · " + label;
    card.appendChild(r);
    scrollBottom();
  };
  const ok = document.createElement("button");
  ok.className = "cbtn primary";
  ok.textContent = "Conferma e applica";
  ok.addEventListener("click", () => { ok.disabled = true; cancel.disabled = true; makeReceipt("confermata"); onConfirm(); });
  const cancel = document.createElement("button");
  cancel.className = "cbtn ghost";
  cancel.textContent = "Annulla";
  cancel.addEventListener("click", () => { ok.disabled = true; cancel.disabled = true; makeReceipt("annullata"); onCancel(); });
  btns.appendChild(ok);
  btns.appendChild(cancel);
  card.appendChild(btns);
  txt.appendChild(card);
  scrollBottom();
}

/* ------------------------------------------------------------------ *
 * UI-W07: governed completion sequence — proposed configuration ->   *
 * "Rivedi le modifiche" (itemized preview) -> "Conferma e applica"   *
 * -> verification -> completion. "Apri la chat" appears ONLY after   *
 * the apply reports verified === true and the operational restart is *
 * confirmed.                                                          *
 * ------------------------------------------------------------------ */
async function completionSequence() {
  if (sessionState.applied) return; // already applied this session
  busy = true;
  try {
    // WC-BC14: the configuration PLAN comes from the BACKEND. In Mode B it is
    // the MODEL's reasoning (registry + backend validation); in Mode A it falls
    // back to the deterministic ops. The browser never builds an authoritative
    // admin plan in Mode B.
    let plan;
    try {
      plan = await rpc("wizard.planConfig", { ops: deriveConfigOps() });
    } catch (e) {
      sysLine("Piano di configurazione non disponibile: " + (e && e.message ? e.message : e));
      return;
    }
    const ops = plan && plan.source === "model"
      ? (plan.plan && Array.isArray(plan.plan.ops) ? plan.plan.ops : [])
      : (plan && Array.isArray(plan.ops) ? plan.ops : []);
    let proposal;
    try {
      proposal = await rpc("wizard.propose", { ops });
    } catch (e) {
      sysLine("Proposta di configurazione non disponibile: " + (e && e.message ? e.message : e));
      return;
    }
    if (!proposal || proposal.ok === false) {
      sysLine("La configurazione proposta è stata rifiutata: " + ((proposal && proposal.reason) || "operazione non consentita"));
      return;
    }
    let preview;
    try {
      preview = await rpc("wizard.preview", { proposal: proposal.proposal });
    } catch (e) {
      sysLine("Anteprima non disponibile: " + (e && e.message ? e.message : e));
      return;
    }
    if (!preview || preview.ok === false) {
      sysLine("Anteprima non valida: " + ((preview && preview.reason) || " errore"));
      return;
    }
    // UI-W07: ask explicit confirmation BEFORE applying (governed consent).
    // The preview is the ONLY surface here; navigation appears only after
    // the apply reports verified === true.
    // UI-BC05: when the proposal REALLY authorizes a working directory, the
    // folder-authorization preview card is the confirmation surface.
    const wdOp = ops.find((o) => o && o.kind === "set_working_directory");
    const confirmed = await new Promise((resolve) => {
      if (wdOp && wdOp.target) {
        renderFolderPreviewCard(preview, String(wdOp.target), () => resolve(true), () => resolve(false));
      } else {
        renderPreviewCard(preview, () => resolve(true), () => resolve(false), "Conferma e applica");
      }
    });
    if (!confirmed) {
      sysLine("Configurazione non applicata: puoi riprovare quando vuoi.");
      return;
    }
    let applied;
    try {
      applied = await rpc("wizard.apply", { proposal: proposal.proposal, preview: preview.preview });
    } catch (e) {
      sysLine("Applicazione non riuscita: " + (e && e.message ? e.message : e));
      return;
    }
    if (!applied || applied.ok === false) {
      sysLine("Applicazione non riuscita: " + ((applied && applied.reason) || " errore"));
      return;
    }
    // UI-W07: completion is declared ONLY when the apply verified the saved
    // state (verified === true) AND the operational restart is confirmed.
    sessionState.applied = true;
    sessionState.appliedVerified = applied.verified === true;
    if (applied.state && Array.isArray(applied.state.appliedOps)) {
      sessionState.appliedConfiguration = {
        version: applied.state.version,
        ops: applied.state.appliedOps.map((o) => ({ kind: String(o.kind), target: String(o.target) })),
      };
    }
    let restartOk = false;
    let restartLimitation = "";
    try {
      const restart = await rpc("wizard.restart", { changeKind: "constructor_config" });
      if (restart && restart.ok === true) {
        restartOk = true;
        if (restart.strategy === "never_automatic") {
          sysLine("La configurazione è attiva. Il riavvio completo sarà gestito dal launcher.");
        }
      } else {
        restartLimitation = (restart && restart.reason) || "riavvio non eseguito";
      }
    } catch (e) {
      restartLimitation = (e && e.message) ? e.message : String(e);
    }
    if (restartOk && sessionState.appliedVerified) {
      // Only now declare completion + demonstrate.
      await declareCompletion();
    } else if (restartOk) {
      sysLine("Configurazione salvata, ma la verifica finale non è completa: " + (applied && applied.reason ? applied.reason : "stato non verificato") + ". Alcune funzioni potrebbero richiedere un riavvio manuale.");
    } else {
      // Explicit limitations summary (WC-BC08): the configuration was applied
      // but the operational verification did not complete.
      sysLine("Configurazione salvata. " + restartLimitation + ". Alcune funzioni potrebbero richiedere un riavvio manuale.");
    }
  } finally {
    busy = false;
  }
}

/* ------------------------------------------------------------------ *
 * UI-W07: final completion card — "Tutto pronto, <name>!" with a     *
 * checklist derived from REAL state, then "Vuoi provare subito       *
 * qualcosa insieme?". Partial completion when the model was deferred. *
 * ------------------------------------------------------------------ */
function checklistItems() {
  // UI-BC04 (REV-G-001-94): the completion card renders from the SAME
  // projection as the summary and the connection card — one coherent state.
  const p = stateProjection(sessionState);
  const fold = sessionState.appliedConfiguration;
  const hasOp = (kind, target) => Boolean(fold && Array.isArray(fold.ops) && fold.ops.some((o) => o.kind === kind && (target === undefined || o.target === target)));
  const items = [];
  // Modello collegato: real session verification or the applied record.
  const modelOk = p.model.verified || p.model.fromRecord || p.model.inferenceVerified;
  items.push({
    ok: modelOk,
    text: p.model.deferred && !modelOk
      ? "Modello: non collegato (lo colleghi quando vuoi)"
      : "Modello collegato",
  });
  items.push({
    ok: hasOp("enable_capability", "automation.scheduler") || lastSuggestedLabels.includes("Progetti e attività"),
    text: "Gestione progetti disponibile",
  });
  items.push({
    ok: Boolean(p.authorizations.workingDirectory),
    text: "Cartella di lavoro autorizzata",
  });
  if (hasOp("enable_capability", "memory.governed")) {
    items.push({ ok: true, text: "Memoria personale attiva" });
  } else if (hasOp("disable_capability", "memory.governed")) {
    items.push({ ok: false, text: "Memoria personale disattivata" });
  } else {
    items.push({ ok: false, text: "Memoria personale non attiva" });
  }
  return items;
}

async function declareCompletion() {
  const ov = $("#restartOverlay");
  $("#ovLogo").textContent = "✓";
  $("#ovLogo").style.background = "var(--ok)";
  $("#ovTitle").textContent = "Configurazione completata";
  $("#ovText").textContent = sessionState.name
    ? "Benvenuto, " + sessionState.name + "! OI è pronto: puoi scrivermi quando vuoi."
    : "OI è pronto: puoi scrivermi quando vuoi.";
  ov.classList.add("show");
  await wait(1600);
  ov.classList.remove("show");
  $("#ovLogo").textContent = "O";
  $("#ovLogo").style.background = "";
  renderSteps("completion");
  renderSummary();

  const txt = addOiContainer();
  const card = document.createElement("div");
  card.className = "card";
  const h = document.createElement("h4");
  h.textContent = sessionState.name ? "Tutto pronto, " + sessionState.name + "!" : "Tutto pronto!";
  card.appendChild(h);
  const list = document.createElement("div");
  list.className = "check-list";
  for (const it of checklistItems()) {
    const line = document.createElement("div");
    line.className = "cline" + (it.ok ? "" : " off");
    const mark = document.createElement("span");
    mark.className = "mark " + (it.ok ? "ok" : "no");
    mark.textContent = it.ok ? "✓" : "○";
    const t = document.createElement("span");
    t.textContent = it.text; // SAFE
    line.appendChild(mark);
    line.appendChild(t);
    list.appendChild(line);
  }
  card.appendChild(list);
  if (sessionState.modelDeferred) {
    const note = document.createElement("div");
    note.className = "sub";
    note.style.marginTop = "8px";
    note.textContent = "Il modello non è ancora collegato: tutto il resto è pronto e puoi usarlo subito. Quando vorrai, potremo collegarlo insieme.";
    card.appendChild(note);
  }
  const ask = document.createElement("div");
  ask.className = "sub";
  ask.style.marginTop = "10px";
  ask.textContent = "Vuoi provare subito qualcosa insieme?";
  card.appendChild(ask);
  const btns = document.createElement("div");
  btns.className = "cardbtns";
  const mk = (label, primary, fn) => {
    const b = document.createElement("button");
    b.className = "cbtn" + (primary ? " primary" : "");
    b.textContent = label;
    b.addEventListener("click", () => { if (!busy) fn(); });
    btns.appendChild(b);
  };
  // The first two submit REAL free-text handleTurn prompts.
  mk("Organizziamo il mio primo progetto", false, () => {
    submit({ kind: "free-text", text: "Aiutami a organizzare il mio primo progetto" }).catch(() => {});
  });
  mk("Crea una nota", false, () => {
    submit({ kind: "free-text", text: "Voglio creare una nota" }).catch(() => {});
  });
  // WC-BC18: a REAL transition to the ordinary application — available ONLY
  // after the apply reported verified === true (UI-W07).
  mk("Apri la chat", true, () => {
    sysLine("Apro la chat di OI…");
    wait(500).then(() => { window.location.href = "/"; });
  });
  card.appendChild(btns);
  txt.appendChild(card);
  scrollBottom();
}

/* ------------------------------------------------------------------ *
 * Turn rendering + input dispatch.                                    *
 * ------------------------------------------------------------------ */
function freePlaceholderFor(step, turn) {
  // UI-BC06: a re-opening invites the change request — it never re-asks
  // the name (a name never persisted stays session-scoped).
  if (turn && turn.reopening) return "Cosa vuoi modificare?";
  if (step === "welcome") return "Il tuo nome…";
  if (step === "model-connect") return "es.: http://127.0.0.1:11434";
  return "Scrivi qui…";
}

async function renderTurn(turn) {
  currentTurn = turn;
  const gid = "g" + (++turnSeq); // UI-W02: one group id per renderTurn call
  // Clear stale input controls BEFORE rendering the new turn so the previous
  // turn's quick replies / chips / free-text handler can never be triggered
  // while the new turn's messages are still being displayed (WC-BC04).
  clearQR();
  freeHandler = null;
  // UI-W04: mirror the authoritative folded applied configuration.
  if (turn.appliedConfiguration) sessionState.appliedConfiguration = turn.appliedConfiguration;
  // UI-W01: the first-run hero — welcome step, empty transcript, no name yet,
  // and NOT a contextual re-opening.
  if (turn.step === "welcome" && !sessionState.name && !turn.reopening && transcript.childElementCount === 0) {
    renderHero();
  }
  renderSteps(turn.step);
  renderSummary();
  // UI-BC04/BC06 (lead's additive backend fields — consumed DEFENSIVELY):
  // `intent` stays with the turn for the deterministic modify loop;
  // `stateUnchanged === true` (an informational/clarification turn that did
  // NOT consume the input as an answer) is honoured in submit() so the
  // controller never records it as a real state change. ABSENT => current
  // behaviour, unchanged.
  // UI-BC06: when the backend re-opening render carries the contextual
  // opening (messages/modelReply) it is presented as-is; ONLY when it
  // carries nothing does the record-driven fallback speak — never a name
  // re-ask, never a claim the record does not hold.
  if (turn.reopening && !(turn.messages && turn.messages.length) && !turn.modelReply) {
    await say(reopeningLine(), undefined, gid);
  }
  // WC-BC09: in Mode B the model's conversational reply DRIVES the conversation
  // and is rendered FIRST (as untrusted text). The deterministic messages still
  // follow as the state backbone; in Mode A there is no modelReply and the
  // deterministic voice speaks alone. UI-W02 groups them into ONE bubble.
  if (turn.mode === "B" && turn.modelReply) {
    await say(turn.modelReply, undefined, gid);
  }
  // UI-BC08 (S03-class): a turn NEVER shows the same question twice — an
  // identical message inside one render is dropped (the duplicated model-
  // step question on mobile came from this).
  const seenMsgs = new Set();
  for (const msg of turn.messages || []) {
    const key = String(msg).trim();
    if (key) {
      if (seenMsgs.has(key)) continue;
      seenMsgs.add(key);
    }
    await say(msg, undefined, gid);
  }
  if (turn.suggestions && turn.suggestions.length) {
    renderSuggestions(turn.suggestions);
  }
  // UI-W08: a re-opening turn never re-runs the completion sequence.
  if (turn.done && !turn.reopening) {
    await completionSequence();
    return;
  }
  if (turn.expect === "quick-reply" && turn.quickReplies && turn.quickReplies.length) {
    showQR("Risposta:", turn.quickReplies, (it) => submit({ kind: "quick-reply", label: it.label }));
  } else if (turn.expect === "chip-select" && turn.chipOptions && turn.chipOptions.length) {
    chipSelect("Scegli uno o più:", turn.chipOptions, (labels) => submit({ kind: "chip-select", labels }));
  } else if (turn.expect === "free-text") {
    expectFree(freePlaceholderFor(turn.step, turn), (text) => submit({ kind: "free-text", text }));
  }
}

async function submit(input) {
  if (busy) return;
  busy = true;
  try {
    // Track session state from the step the input ANSWERS + the input given.
    // UI-BC01/BC06 (REV-G-001-94/95): the decision is taken from the RESPONSE
    // turn, never from the previous turn alone: an informational/clarification
    // or change-of-choice turn leaves the onboarding state UNCHANGED, so the
    // controller must NOT record it as a real state change (e.g. the first
    // word of a question contaminating the local summary as a name).
    const stepAtInput = currentTurn ? currentTurn.step : "";
    const turn = await rpc("wizard.handleTurn", { input });
    const informational =
      turn.stateUnchanged === true ||
      turn.intent === "informational" ||
      turn.intent === "clarification" ||
      turn.intent === "config-request";
    if (!informational) {
      if (stepAtInput === "welcome" && input.kind === "free-text") {
        // UI-BC01/BC06 (REV-G-001-97 §5): record ONLY the name normalized and
        // ACCEPTED by the backend (turn.name) — never an independent second
        // interpretation of the raw text.
        if (turn.name) sessionState.name = turn.name;
      } else if (stepAtInput === "goals" && input.kind === "chip-select" && input.labels) {
        sessionState.goals = input.labels.slice();
      } else if (stepAtInput === "profile" && input.kind === "quick-reply" && input.label) {
        sessionState.profile = input.label;
      } else if (stepAtInput === "model-connect" && input.kind === "quick-reply" && input.label) {
        if (input.label === MODEL_DEFER_LABEL) sessionState.modelDeferred = true;
      } else if (stepAtInput === "model-connect" && input.kind === "free-text" && input.text) {
        // A new provider/endpoint invalidates any prior model verification (WC-BC04).
        sessionState.modelEndpoint = input.text;
        sessionState.modelVerified = false;
      }
    }
    await renderTurn(turn);
  } catch (e) {
    sysLine("Connessione interrotta: " + (e && e.message ? e.message : e) + ". Riprova.");
  } finally {
    busy = false;
  }
}

/* ------------------------------------------------------------------ *
 * UI-W03: model discovery (WC04), best-effort: verify the provider +  *
 * candidate models after the user supplies an endpoint. Never blocks  *
 * the flow. On success: a verified-connection card with the model id, *
 * the real host kind and "Inferenza verificata" ONLY when the          *
 * verification record says so.                                        *
 * ------------------------------------------------------------------ */
function inferProviderKind(endpoint) {
  const e = String(endpoint || "").toLowerCase();
  if (/localhost|127\.0\.0\.1|0\.0\.0\.0|::1|\.local/.test(e)) return "local";
  return "cloud";
}

/* The real host kind of the baseUrl (never a fabricated provider name). */
function hostKindLabel(endpoint) {
  const e = String(endpoint || "");
  if (/localhost|127\.0\.0\.1|0\.0\.0\.0|::1|\.local/i.test(e)) return "Server locale";
  try {
    const host = new URL(e).hostname;
    if (/^192\.168\.|^10\.|^172\.(1[6-9]|2\d|3[01])\.|^169\.254\./.test(host)) return "Server della mia rete";
    if (/\.local$/.test(host)) return "Server locale";
    return "Servizio esterno";
  } catch {
    return "Server";
  }
}

/* UI-BC08: re-open the model choice — a new endpoint invalidates the
   verification and the user can enter another address (real discovery
   again). Shared by the verified-connection and provider-unavailable cards. */
function changeModelFlow() {
  sessionState.modelVerified = false;
  sessionState.model = "";
  expectFree("Indirizzo del nuovo modello (es.: http://127.0.0.1:11434)", (text) => {
    const ep = String(text || "").trim();
    if (!/^https?:\/\/\S+$/i.test(ep)) {
      sysLine("Indirizzo non valido. Esempio: http://127.0.0.1:11434");
      return;
    }
    sessionState.modelEndpoint = ep;
    sessionState.modelVerified = false;
    runDiscovery(ep);
  });
  sysLine("Incolla l'indirizzo del modello che vuoi usare.");
}

async function runDiscovery(endpoint) {
  const kind = inferProviderKind(endpoint);
  let result;
  try {
    result = await rpc("wizard.discover", { kind, baseUrl: endpoint });
  } catch (e) {
    sysLine("Verifica del modello non disponibile: " + (e && e.message ? e.message : e));
    return;
  }
  if (!result || !result.probe) return;
  const probe = result.probe;
  // WC-BC12: use the REAL probe shape (reachable, not ok/providerName) and the
  // REAL verification shape (modelId, not model/id). Distinguish provider
  // (kind), endpoint (baseUrl) and model (modelId) — presence of models in the
  // list is NOT suitability verification.
  const models = (result.verifiedModels || []).map((m) => m.modelId).filter(Boolean);
  const txt = addOiContainer();
  const card = document.createElement("div");
  card.className = "card";

  if (probe.reachable === true) {
    // UI-W03: verified-connection card — only after a REAL reachable probe.
    const h = document.createElement("h4");
    h.textContent = "🟢 Modello collegato";
    card.appendChild(h);
    const sel = result.selectedVerification;
    const modelId = (sel && sel.available === true && sel.modelId) ? sel.modelId : (models[0] || "");
    // UI-BC04: the connection state is mirrored into the session state
    // FIRST, then the card renders the SAME projection the summary and
    // the completion card use — one coherent state everywhere.
    if (sel && sel.available === true) {
      sessionState.modelVerified = true;
      sessionState.model = sel.modelId;
      sessionState.modelEndpoint = endpoint;
    } else if (models.length > 0) {
      // Reachable but no SPECIFIC model verdict: do not claim a selection.
      sessionState.modelVerified = false;
      sessionState.modelEndpoint = endpoint;
    }
    const proj = stateProjection(sessionState);
    const l1 = document.createElement("div");
    l1.className = "verline";
    // UI-BC07 (REV-G-001-97 §5): ONE verified identity, never a contradictory
    // pair («Modello collegato» + «Nessun modello verificato» + «Inferenza
    // verificata»). The verified model id (when the record has one) is the
    // single headline; the "not verified yet" line appears ONLY while the
    // verification record does not say true.
    const verifiedNow = Boolean(currentTurn && currentTurn.modelInferenceVerified === true);
    l1.textContent = proj.model.id
      ? "Modello: " + proj.model.id + (proj.model.verified ? " · verificato" : " · da verificare") // SAFE
      : (verifiedNow
        ? "Modello collegato e verificato in questa fase."
        : "Nessun modello verificato in questa fase; la verifica definitiva arriva al collegamento.");
    card.appendChild(l1);
    const l2 = document.createElement("div");
    l2.className = "verline dim";
    l2.textContent = hostKindLabel(endpoint) + " · Connessione verificata"; // SAFE (real host kind)
    card.appendChild(l2);
    // "Inferenza verificata" ONLY when the verification record says true.
    if (currentTurn && currentTurn.modelInferenceVerified === true) {
      const l3 = document.createElement("div");
      l3.className = "verline";
      l3.textContent = "Inferenza verificata";
      card.appendChild(l3);
    }
    // Buttons: [Cambia modello] + [Dettagli tecnici].
    const btns = document.createElement("div");
    btns.className = "cardbtns";
    const change = document.createElement("button");
    change.className = "cbtn";
    change.textContent = "Cambia modello";
    change.addEventListener("click", () => { if (!busy) changeModelFlow(); });
    const details = document.createElement("button");
    details.className = "cbtn ghost";
    details.textContent = "Dettagli tecnici";
    const det = document.createElement("div");
    det.className = "details";
    const addDet = (k, v) => {
      const line = document.createElement("div");
      line.className = "verline dim";
      line.textContent = k + ": " + v; // SAFE (no secrets: baseUrl + model id only)
      det.appendChild(line);
    };
    addDet("Indirizzo (baseUrl)", endpoint);
    if (modelId) addDet("Modello (id)", modelId);
    details.addEventListener("click", () => {
      const open = det.classList.toggle("open");
      details.textContent = open ? "Nascondi dettagli" : "Dettagli tecnici";
      scrollBottom();
    });
    btns.appendChild(change);
    btns.appendChild(details);
    card.appendChild(btns);
    card.appendChild(det);
  } else {
    // UI-BC08 (REV-G-001-94): the provider-unavailable state — a human
    // heading, an honest body and three real ways forward. The RAW error
    // is NEVER the headline: it stays collapsed under "▸ Dettagli tecnici".
    const rawError = probe.error
      ? String(probe.error) // SAFE (backend text, rendered via textContent)
      : "il server non ha risposto alla verifica di connessione";
    const h = document.createElement("h4");
    h.textContent = "Non riesco a raggiungere il modello";
    card.appendChild(h);
    const body = document.createElement("div");
    body.className = "sub";
    body.textContent = "Controlla che il server sia avviato e che l'indirizzo sia corretto. Le impostazioni già salvate sono conservate.";
    card.appendChild(body);
    const btns = document.createElement("div");
    btns.className = "cardbtns";
    const retry = document.createElement("button");
    retry.className = "cbtn primary";
    retry.textContent = "Riprova";
    retry.addEventListener("click", () => { if (!busy) runDiscovery(endpoint); });
    const change = document.createElement("button");
    change.className = "cbtn";
    change.textContent = "Cambia modello";
    change.addEventListener("click", () => { if (!busy) changeModelFlow(); });
    const defer = document.createElement("button");
    defer.className = "cbtn ghost";
    defer.textContent = MODEL_DEFER_LABEL; // "Continua senza modello" (dispatch id)
    defer.addEventListener("click", () => {
      if (busy) return;
      userSay(MODEL_DEFER_LABEL);
      clearQR();
      submit({ kind: "quick-reply", label: MODEL_DEFER_LABEL }).catch(() => { /* surfaced by submit */ });
    });
    btns.appendChild(retry);
    btns.appendChild(change);
    btns.appendChild(defer);
    card.appendChild(btns);
    // The raw error + any detected models: collapsed technical detail.
    const details = document.createElement("button");
    details.className = "cbtn ghost";
    details.textContent = "▸ Dettagli tecnici";
    const det = document.createElement("div");
    det.className = "details";
    const addDet = (label, value) => {
      const line = document.createElement("div");
      line.className = "verline dim";
      line.textContent = label + ": " + value; // SAFE
      det.appendChild(line);
    };
    addDet("Errore", rawError);
    addDet("Indirizzo (baseUrl)", endpoint);
    if (models.length) addDet("Modelli rilevati", models.join(", "));
    details.addEventListener("click", () => {
      const open = det.classList.toggle("open");
      details.textContent = open ? "Nascondi dettagli" : "▸ Dettagli tecnici";
      scrollBottom();
    });
    card.appendChild(details);
    card.appendChild(det);
  }
  txt.appendChild(card);
  renderSummary();
  scrollBottom();
}

/* ------------------------------------------------------------------ *
 * Restart the configuration (WC-BC04: needs confirmation).           *
 * ------------------------------------------------------------------ */
async function restartAll() {
  if (!confirm("Ricominciare la configurazione dall'inizio?")) return;
  sessionState.name = "";
  sessionState.goals = [];
  sessionState.profile = "";
  sessionState.modelEndpoint = "";
  sessionState.model = "";
  sessionState.modelVerified = false;
  sessionState.modelDeferred = false;
  sessionState.applied = false;
  sessionState.appliedVerified = false;
  sessionState.appliedConfiguration = null;
  sessionState.suggested = [];
  sessionState.leftOff = [];
  heroShown = false;
  lastGroup = null;
  transcript.textContent = "";
  clearQR();
  freeHandler = null;
  renderSummary();
  busy = true;
  try {
    const turn = await rpc("wizard.reset", {});
    await renderTurn(turn);
  } catch (e) {
    sysLine("Impossibile ricominciare la configurazione: " + (e && e.message ? e.message : e));
  } finally {
    busy = false;
  }
}

$("#restartBtn").addEventListener("click", () => { restartAll(); });
$("#themeBtn").addEventListener("click", () => {
  const root = document.documentElement;
  const cur = root.getAttribute("data-theme");
  root.setAttribute("data-theme", cur === "dark" ? "light" : "dark");
});
$("#summaryToggle").addEventListener("click", () => { $("#summary").classList.toggle("open"); });

/* ------------------------------------------------------------------ *
 * Bootstrap: render the backend's first turn + load the REAL          *
 * capability registry (UI-W06 claims only from listed capabilities).  *
 * ------------------------------------------------------------------ */
async function bootstrap() {
  busy = true;
  try {
    // Best-effort registry load: fail-closed (absent => no capability claims).
    try {
      registryCaps = await rpc("wizard.capabilities", {});
    } catch {
      registryCaps = null;
    }
    const turn = await rpc("wizard.render", {});
    await renderTurn(turn);
  } catch (e) {
    sysLine("Impossibile connettersi al backend di configurazione: " + (e && e.message ? e.message : e));
    sysLine("Assicurati che OI sia in esecuzione e riprova.");
  } finally {
    busy = false;
  }
}

bootstrap();
