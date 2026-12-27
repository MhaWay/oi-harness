/* OI — Wizard Chat · backend-driven controller.
 * The backend (WizardService exposed over the wizard.* RPC methods) drives the
 * conversational flow; this controller renders the returned WizardTurn and sends
 * user input back. No simulated data: every message, choice and suggestion comes
 * from the backend. Governed config apply (propose -> preview -> apply) and the
 * governed restart run before the completion is declared.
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

let busy = false;          // a turn is being rendered; input is locked
let currentTurn = null;    // last rendered WizardTurn
let freeHandler = null;    // callback while free text is expected
let lastSuggestedLabels = []; // suggestions seen this session (for config proposal)

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const scrollBottom = () => { transcript.scrollTop = transcript.scrollHeight; };

/* ------------------------------------------------------------------ *
 * Safe transcript primitives (WC-BC02). Dynamic text -> textContent.  *
 * ------------------------------------------------------------------ */
function addMsg(role, text) {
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
  txt.textContent = String(text == null ? "" : text); // SAFE: never innerHTML
  body.appendChild(txt);
  row.appendChild(body);
  transcript.appendChild(row);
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

async function say(text, delay) {
  busy = true;
  const t = showTyping();
  await wait(delay == null ? Math.min(900, 380 + String(text).length * 6) : delay);
  t.remove();
  addMsg("oi", text);
  busy = false;
}
function sysLine(text) { addMsg("sys", text); }
function userSay(text) { addMsg("user", text); }

/* ------------------------------------------------------------------ *
 * Input controls: quick replies, chips, free text. All labels are     *
 * rendered with textContent (WC-BC02).                               *
 * ------------------------------------------------------------------ */
function clearQR() {
  qrWrap.classList.add("hidden");
  qrBox.textContent = "";
  qrLabel.textContent = "";
}

function showQR(label, items, onPick) {
  qrLabel.textContent = label || "";
  qrBox.textContent = "";
  for (const it of items) {
    const b = document.createElement("button");
    b.className = "qr" + (it.primary ? " primary" : "");
    b.textContent = it.label; // SAFE
    b.addEventListener("click", () => {
      if (busy) return;
      userSay(it.label);
      clearQR();
      onPick(it);
    });
    qrBox.appendChild(b);
  }
  qrWrap.classList.remove("hidden");
  scrollBottom();
}

function chipSelect(label, options, onDone) {
  qrLabel.textContent = label || "";
  qrBox.textContent = "";
  const sel = new Set();
  for (const opt of options) {
    const b = document.createElement("button");
    b.className = "qr";
    b.textContent = opt; // SAFE
    b.addEventListener("click", () => {
      if (sel.has(opt)) { sel.delete(opt); b.classList.remove("sel"); }
      else { sel.add(opt); b.classList.add("sel"); }
    });
    qrBox.appendChild(b);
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
  qrWrap.classList.remove("hidden");
  scrollBottom();
}

function expectFree(placeholder, handler) {
  freeInput.placeholder = placeholder || "Scrivi qui…";
  freeHandler = handler;
  freeInput.focus();
}

function submitFree() {
  if (busy || !freeHandler) return;
  const v = freeInput.value.trim();
  if (!v) return;
  freeInput.value = "";
  freeInput.placeholder = "Scrivi qui…";
  const h = freeHandler;
  freeHandler = null;
  userSay(v);
  h(v);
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
  applied: false,
};

function renderSteps(step) {
  const nav = $("#steps");
  nav.textContent = "";
  const cur = STEP_ORDER.indexOf(step) >= 0 ? STEP_ORDER.indexOf(step) + 1 : 1;
  STEP_LABELS.forEach((label, i) => {
    const b = document.createElement("button");
    b.className = "step" + (i + 1 < cur ? " done" : "") + (i + 1 === cur ? " on" : "");
    b.type = "button";
    b.title = label;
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

function renderSummary() {
  const body = $("#sumBody");
  body.textContent = "";
  const items = [
    ["Nome", sessionState.name],
    ["Obiettivi", sessionState.goals.length ? sessionState.goals.join(" · ") : ""],
    ["Profilo", sessionState.profile],
    ["Endpoint", sessionState.modelEndpoint || ""],
    ["Modello", sessionState.model
      ? sessionState.model + (sessionState.modelVerified ? " — verificato" : "")
      : ""],
  ];
  for (const [k, v] of items) {
    const item = document.createElement("div");
    item.className = "sum-item";
    const kk = document.createElement("div");
    kk.className = "k";
    kk.textContent = k;
    const vv = document.createElement("div");
    vv.className = "v" + (v ? "" : " empty");
    vv.textContent = v || "non ancora indicato"; // SAFE
    item.appendChild(kk);
    item.appendChild(vv);
    body.appendChild(item);
  }
}

/* Create an empty OI message row and return its .txt container so callers can
   append safe DOM (cards) without touching innerHTML. */
function addOiContainer() {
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
  scrollBottom();
  return txt;
}

/* Render backend feature suggestions as a config card (safe DOM). */
function renderSuggestions(suggestions) {
  lastSuggestedLabels = suggestions.map((s) => s.title);
  const txt = addOiContainer();
  const card = document.createElement("div");
  card.className = "card";
  const h = document.createElement("h4");
  h.textContent = "Ecco come posso aiutarti";
  card.appendChild(h);
  const sub = document.createElement("div");
  sub.className = "sub";
  sub.textContent = "Puoi modificarla in ogni momento: nulla viene applicato senza tua conferma.";
  card.appendChild(sub);
  for (const s of suggestions) {
    const feat = document.createElement("div");
    feat.className = "feat";
    const ico = document.createElement("span");
    ico.className = "ico";
    ico.textContent = "✦";
    const wrap = document.createElement("div");
    const b = document.createElement("b");
    b.textContent = s.title; // SAFE
    const desc = document.createElement("span");
    desc.textContent = s.description; // SAFE
    wrap.appendChild(b);
    wrap.appendChild(desc);
    feat.appendChild(ico);
    feat.appendChild(wrap);
    card.appendChild(feat);
  }
  txt.appendChild(card);
  scrollBottom();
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

/* Render a governed preview card (safe DOM) with an explicit confirm/cancel. */
function renderPreviewCard(preview, onConfirm, onCancel) {
  const txt = addOiContainer();
  const card = document.createElement("div");
  card.className = "card";
  const h = document.createElement("h4");
  const pill = document.createElement("span");
  pill.className = "pill";
  pill.textContent = "anteprima";
  h.appendChild(pill);
  h.appendChild(document.createTextNode(" Rivedi le tue impostazioni"));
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
    k.textContent = eff; // SAFE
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
  const ok = document.createElement("button");
  ok.className = "cbtn primary";
  ok.textContent = "Conferma configurazione";
  ok.addEventListener("click", () => { ok.disabled = true; cancel.disabled = true; onConfirm(); });
  const cancel = document.createElement("button");
  cancel.className = "cbtn ghost";
  cancel.textContent = "Annulla";
  cancel.addEventListener("click", () => { ok.disabled = true; cancel.disabled = true; onCancel(); });
  btns.appendChild(ok);
  btns.appendChild(cancel);
  card.appendChild(btns);
  txt.appendChild(card);
  scrollBottom();
}

/* ------------------------------------------------------------------ *
 * Governed completion sequence (WC-BC03): propose -> preview ->      *
 * confirm -> apply -> restart, and only THEN declare completion.     *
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
    // Ask explicit confirmation before applying (governed consent).
    const confirmed = await new Promise((resolve) => {
      renderPreviewCard(preview, () => resolve(true), () => resolve(false));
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
    sessionState.applied = true;
    // WC-BC08: the client REQUESTS a restart; it never asserts the
    // pre-restart conditions (those belong to the backend/launcher). The
    // completion is declared ONLY when the backend confirms an operational
    // state — a refused or failed restart shows an explicit limitations
    // summary instead of falsely declaring completion.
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
    if (restartOk) {
      // Only now declare completion + demonstrate.
      await declareCompletion();
    } else {
      // Explicit limitations summary (WC-BC08): the configuration was applied
      // but the operational verification did not complete.
      sysLine("Configurazione salvata. " + restartLimitation + ". Alcune funzioni potrebbero richiedere un riavvio manuale.");
    }
  } finally {
    busy = false;
  }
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
  showQR("Che fare ora?", [
    { label: "Apri la chat", primary: true },
    { label: "Ricomincia la configurazione" },
  ], (it) => {
    if (it.label === "Ricomincia la configurazione") { restartAll(); return; }
    // WC-BC18: a REAL transition to the ordinary application. The wizard is a
    // dedicated setup screen; the ordinary chat IS the dashboard (its default
    // view). Navigate there — the token is shared via localStorage through
    // client.js, so the ordinary app reconnects seamlessly. No mere printed line.
    sysLine("Apro la chat di OI…");
    wait(500).then(() => { window.location.href = "/"; });
  });
}

/* ------------------------------------------------------------------ *
 * Turn rendering + input dispatch.                                    *
 * ------------------------------------------------------------------ */
function freePlaceholderFor(step) {
  if (step === "welcome") return "Il tuo nome…";
  if (step === "model-connect") return "es.: http://127.0.0.1:11434";
  return "Scrivi qui…";
}

async function renderTurn(turn) {
  currentTurn = turn;
  // Clear stale input controls BEFORE rendering the new turn so the previous
  // turn's quick replies / chips / free-text handler can never be triggered
  // while the new turn's messages are still being displayed (WC-BC04).
  clearQR();
  freeHandler = null;
  renderSteps(turn.step);
  renderSummary();
  // WC-BC09: in Mode B the model's conversational reply DRIVES the conversation
  // and is rendered FIRST (as untrusted text). The deterministic messages still
  // follow as the state backbone; in Mode A there is no modelReply and the
  // deterministic voice speaks alone.
  if (turn.mode === "B" && turn.modelReply) {
    await say(turn.modelReply);
  }
  for (const msg of turn.messages || []) {
    await say(msg);
  }
  if (turn.suggestions && turn.suggestions.length) {
    renderSuggestions(turn.suggestions);
  }
  if (turn.done) {
    await completionSequence();
    return;
  }
  if (turn.expect === "quick-reply" && turn.quickReplies && turn.quickReplies.length) {
    showQR("Risposta:", turn.quickReplies, (it) => submit({ kind: "quick-reply", label: it.label }));
  } else if (turn.expect === "chip-select" && turn.chipOptions && turn.chipOptions.length) {
    chipSelect("Scegli uno o più:", turn.chipOptions, (labels) => submit({ kind: "chip-select", labels }));
  } else if (turn.expect === "free-text") {
    expectFree(freePlaceholderFor(turn.step), (text) => submit({ kind: "free-text", text }));
  }
}

async function submit(input) {
  if (busy) return;
  busy = true;
  try {
    // Track session state from the step we are answering + the input given.
    const step = currentTurn ? currentTurn.step : "";
    if (step === "welcome" && input.kind === "free-text" && input.text) {
      sessionState.name = input.text.split(" ")[0];
    } else if (step === "goals" && input.kind === "chip-select" && input.labels) {
      sessionState.goals = input.labels.slice();
    } else if (step === "profile" && input.kind === "quick-reply" && input.label) {
      sessionState.profile = input.label;
    } else if (step === "model-connect" && input.kind === "free-text" && input.text) {
      // A new provider/endpoint invalidates any prior model verification (WC-BC04).
      sessionState.modelEndpoint = input.text;
      sessionState.modelVerified = false;
    }
    const turn = await rpc("wizard.handleTurn", { input });
    await renderTurn(turn);
  } catch (e) {
    sysLine("Connessione interrotta: " + (e && e.message ? e.message : e) + ". Riprova.");
  } finally {
    busy = false;
  }
}

/* ------------------------------------------------------------------ *
 * Model discovery (WC04), best-effort: verify the provider + candidate *
 * models after the user supplies an endpoint. Never blocks the flow.   *
 * ------------------------------------------------------------------ */
function inferProviderKind(endpoint) {
  const e = String(endpoint || "").toLowerCase();
  if (/localhost|127\.0\.0\.1|0\.0\.0\.0|::1|\.local/.test(e)) return "local";
  return "cloud";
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
  const h = document.createElement("h4");
  const pill = document.createElement("span");
  pill.className = "pill " + (probe.reachable ? "ok" : "warn");
  pill.textContent = probe.reachable ? "raggiungibile" : "non raggiungibile";
  h.appendChild(pill);
  // WC-BC12: show the endpoint (what was probed), not a fabricated provider name.
  h.appendChild(document.createTextNode(" " + (endpoint || kind)));
  card.appendChild(h);
  if (probe.error) {
    const kv = document.createElement("div");
    kv.className = "kv";
    const k = document.createElement("span");
    k.className = "k";
    k.textContent = String(probe.error); // SAFE (sanitized backend text)
    kv.appendChild(k);
    card.appendChild(kv);
  }
  if (models.length) {
    const kv = document.createElement("div");
    kv.className = "kv";
    const k = document.createElement("span");
    k.className = "k";
    k.textContent = "modelli rilevati: " + models.join(", "); // SAFE
    kv.appendChild(k);
    card.appendChild(kv);
    // WC-BC12: verify the SPECIFIC selected model, not "any model found".
    // The definitive verdict comes from selectedVerification when a model was
    // requested; otherwise the user must still pick one.
    const sel = result.selectedVerification;
    if (sel && sel.available === true) {
      sessionState.modelVerified = true;
      sessionState.model = sel.modelId;
    } else {
      sessionState.modelVerified = false;
    }
  } else {
    const kv = document.createElement("div");
    kv.className = "kv";
    const k = document.createElement("span");
    k.className = "k";
    k.textContent = "Nessun modello verificato in questa fase; la verifica definitiva arriva al collegamento.";
    kv.appendChild(k);
    card.appendChild(kv);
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
  sessionState.modelVerified = false;
  sessionState.applied = false;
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
 * Bootstrap: render the backend's first turn.                        *
 * ------------------------------------------------------------------ */
async function bootstrap() {
  busy = true;
  try {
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
