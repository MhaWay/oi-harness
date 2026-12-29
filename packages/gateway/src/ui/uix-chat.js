/* OI-UI-001 — conversation components (spec UI-04..UI-19): Markdown renderer,
   CodeBlock with offline syntax highlighting, ToolTimeline, ArtifactCard,
   PermissionRequest / EffectStatus / ErrorNotice (governance), Composer,
   Message renderer. ONE implementation for the reference surface; vanilla JS
   ES module, offline, no framework. All model text is rendered through
   textContent/DOM nodes — no arbitrary HTML execution (spec UI-20). */

import { h, icon, button, menu, copyText } from "./uix-primitives.js";

/* ---------------- toast ---------------- */
export function toast(text, kind = "info") {
  let host = document.getElementById("uix-toast-host");
  if (!host) {
    host = h("div", { id: "uix-toast-host", style: "position:fixed;bottom:20px;left:50%;transform:translateX(-50%);z-index:90;display:flex;flex-direction:column;gap:8px;align-items:center;" });
    document.body.appendChild(host);
  }
  const t = h("div", {
    class: "uix-badge uix-badge--" + (kind === "err" ? "error" : kind === "ok" ? "ok" : kind === "uncertain" ? "uncertain" : "muted"),
    style: "padding:8px 14px;font-size:13px;background:var(--oi-surface-raised);border:1px solid var(--oi-border);box-shadow:0 4px 16px rgba(0,0,0,.25);",
    role: "status",
  }, [icon(kind === "err" ? "info" : "check", 14), h("span", { text })]);
  host.appendChild(t);
  setTimeout(() => { t.style.opacity = "0"; setTimeout(() => t.remove(), 250); }, 2600);
}

/* ---------------- offline syntax highlighting ---------------- */
const LANGS = {
  js: {
    kw: /\b(?:const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|new|class|extends|import|export|from|async|await|try|catch|finally|throw|typeof|instanceof|in|of|this|super|yield|default|delete|void|static|get|set)\b/,
    comment: /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)/,
    string: /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)/,
    number: /\b\d+(?:\.\d+)?\b/,
    fn: /\b[A-Za-z_$][\w$]*(?=\s*\()/,
  },
  json: {
    comment: /(\/\/[^\n]*)/,
    string: /("(?:[^"\\]|\\.)*")/,
    number: /-?\b\d+(?:\.\d+)?\b/,
    kw: /\b(?:true|false|null)\b/,
  },
  py: {
    kw: /\b(?:def|class|return|if|elif|else|for|while|import|from|as|try|except|finally|with|lambda|yield|raise|pass|break|continue|in|is|not|and|or|None|True|False|self|async|await|global|nonlocal|assert|del)\b/,
    comment: /#[^\n]*/,
    string: /("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/,
    number: /\b\d+(?:\.\d+)?\b/,
    fn: /\b[A-Za-z_][\w]*(?=\s*\()/,
  },
  bash: {
    comment: /#[^\n]*/,
    string: /("(?:[^"\\]|\\.)*"|'[^']*')/,
    kw: /\b(?:if|then|else|elif|fi|for|do|done|while|case|esac|function|in|echo|cd|export|source|run|node|npm|git|curl)\b/,
    number: /\b\d+\b/,
  },
};
LANGS.ts = LANGS.js; LANGS.javascript = LANGS.js; LANGS.typescript = LANGS.js;
LANGS.python = LANGS.py; LANGS.sh = LANGS.bash; LANGS.shell = LANGS.bash; LANGS.zsh = LANGS.bash;

function escHtml(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function highlightCode(code, lang) {
  const L = LANGS[String(lang || "").toLowerCase()];
  const esc = escHtml(code);
  if (!L) return esc;
  // tokenize on the RAW text, then escape each piece (never re-parse markup)
  const out = [];
  let rest = code;
  let guard = 0;
  const parts = [
    L.comment ? ["com", L.comment] : null,
    L.string ? ["str", L.string] : null,
    L.kw ? ["kw", L.kw] : null,
    L.number ? ["num", L.number] : null,
    L.fn ? ["fn", L.fn] : null,
  ].filter(Boolean);
  while (rest.length && guard++ < 5000) {
    let best = null;
    for (const [cls, re] of parts) {
      const m = rest.match(re);
      if (m && (!best || m.index < best.index)) best = { index: m.index, cls, text: m[0] };
    }
    if (!best) { out.push(escHtml(rest)); break; }
    if (best.index > 0) out.push(escHtml(rest.slice(0, best.index)));
    out.push('<span class="uix-tok-' + best.cls + '">' + escHtml(best.text) + "</span>");
    rest = rest.slice(best.index + best.text.length);
  }
  return out.join("");
}

/* ---------------- code block (spec UI-07) ---------------- */
const LONG_BLOCK_LINES = 24;

export function codeBlock(opts = {}) {
  const lang = String(opts.lang || "").toLowerCase();
  const code = String(opts.code ?? "");
  const lines = code.split("\n");
  const long = lines.length > LONG_BLOCK_LINES;
  const pre = h("pre");
  pre.innerHTML = highlightCode(code, lang); // tokens are escaped inside highlightCode
  const copyBtn = button({
    variant: "ghost", size: "sm", icon: "copy", label: "Copia", tooltip: "Copia il codice completo",
    onClick: async () => {
      const ok = await copyText(code);
      toast(ok ? "Codice copiato" : "Copia non riuscita", ok ? "ok" : "err");
    },
  });
  const openBtn = button({
    variant: "ghost", size: "sm", icon: "external", label: "Apri", tooltip: "Apri nel pannello laterale",
    onClick: () => document.dispatchEvent(new CustomEvent("uix:open-code", { detail: { lang, code, filename: opts.filename } })),
  });
  const block = h("div", { class: "uix-codeblock" + (long ? " uix-collapsed" : "") }, [
    h("div", { class: "uix-codeblock-head" }, [
      h("span", { class: "uix-codeblock-lang", text: lang || "testo" }),
      opts.filename ? h("span", { class: "uix-codeblock-lines", text: opts.filename }) : null,
      h("span", { class: "uix-codeblock-lines", text: lines.length + (lines.length === 1 ? " riga" : " righe") }),
      h("span", { class: "uix-spacer" }),
      copyBtn, openBtn,
    ]),
    pre,
    long ? h("div", { class: "uix-codeblock-foot" }, [
      button({
        variant: "ghost", size: "sm", label: "Mostra tutto (" + lines.length + " righe)",
        onClick: (e) => {
          block.classList.remove("uix-collapsed");
          e.currentTarget.closest(".uix-codeblock-foot")?.remove();
        },
      }),
    ]) : null,
  ]);
  return block;
}

/* ---------------- Markdown renderer (safe, DOM-based) ---------------- */
function safeUrl(u) {
  return /^(https?:\/\/|mailto:|\/)/i.test(u) ? u : null;
}

function inlineNodes(text) {
  const frag = document.createDocumentFragment();
  const re = /(\*\*[^*]+\*\*)|(\*[^*]+\*)|(`[^`]+`)|(~~[^~]+~~)|(\[[^\]]+\]\([^)\s]+\))/g;
  let last = 0, m;
  const push = (s) => { if (s) frag.appendChild(document.createTextNode(s)); };
  while ((m = re.exec(text)) !== null) {
    push(text.slice(last, m.index));
    const t = m[0];
    if (t.startsWith("**")) frag.appendChild(h("strong", { text: t.slice(2, -2) }));
    else if (t.startsWith("~~")) frag.appendChild(h("s", { text: t.slice(2, -2) }));
    else if (t.startsWith("`")) frag.appendChild(h("code", { class: "uix-code-inline", text: t.slice(1, -1) }));
    else if (t.startsWith("*")) frag.appendChild(h("em", { text: t.slice(1, -1) }));
    else {
      const lm = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(t);
      const url = lm ? safeUrl(lm[2]) : null;
      if (lm && url) frag.appendChild(h("a", { href: url, target: "_blank", rel: "noopener noreferrer", text: lm[1] }));
      else push(t);
    }
    last = re.lastIndex;
  }
  push(text.slice(last));
  return frag;
}

export function renderMarkdown(text) {
  const root = h("div", { class: "uix-md" });
  const lines = String(text).split("\n");
  let i = 0;
  let para = [];
  const flushPara = () => {
    if (para.length) { root.appendChild(h("p", {}, [inlineNodes(para.join(" "))])); para = []; }
  };
  while (i < lines.length) {
    const line = lines[i];
    const fence = /^```(\w*)\s*$/.exec(line);
    if (fence) {
      flushPara();
      const buf = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) { buf.push(lines[i]); i++; }
      i++; // closing fence
      root.appendChild(codeBlock({ lang: fence[1], code: buf.join("\n") }));
      continue;
    }
    const hM = /^(#{1,4})\s+(.*)$/.exec(line);
    if (hM) { flushPara(); root.appendChild(h("h" + hM[1].length, {}, [inlineNodes(hM[2])])); i++; continue; }
    if (/^\s*(---|\*\*\*)\s*$/.test(line)) { flushPara(); root.appendChild(h("hr")); i++; continue; }
    if (/^>\s?/.test(line)) {
      flushPara();
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) { buf.push(lines[i].replace(/^>\s?/, "")); i++; }
      root.appendChild(h("blockquote", {}, [inlineNodes(buf.join(" "))]));
      continue;
    }
    // table
    if (/^\s*\|/.test(line) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1]) && lines[i + 1].includes("-")) {
      flushPara();
      const cells = (r) => r.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) { rows.push(cells(lines[i])); i++; }
      const table = h("table");
      const thead = h("thead", {}, [h("tr", {}, head.map((c) => h("th", {}, [inlineNodes(c)])))]);
      const tbody = h("tbody", {}, rows.map((r) => h("tr", {}, r.map((c) => h("td", {}, [inlineNodes(c)])))));
      table.appendChild(thead); table.appendChild(tbody);
      root.appendChild(table);
      continue;
    }
    // lists (with task items)
    const liM = /^(\s*)([-*]|\d+[.)])\s+(.*)$/.exec(line);
    if (liM) {
      flushPara();
      const ordered = /\d/.test(liM[2]);
      const list = h(ordered ? "ol" : "ul");
      while (i < lines.length) {
        const m2 = /^(\s*)([-*]|\d+[.)])\s+(.*)$/.exec(lines[i]);
        if (!m2 || (/\d/.test(m2[2]) !== ordered)) break;
        const body = m2[3];
        const task = /^(\[([ xX])\])\s*(.*)$/.exec(body);
        if (task) {
          const done = task[2].toLowerCase() === "x";
          list.appendChild(h("li", { class: "uix-task" }, [
            h("span", { class: done ? "uix-st-ok" : "uix-st-muted", text: done ? "☑" : "☐", "aria-label": done ? "fatto" : "da fare" }),
            h("span", {}, [inlineNodes(task[3])]),
          ]));
        } else {
          list.appendChild(h("li", {}, [inlineNodes(body)]));
        }
        i++;
      }
      root.appendChild(list);
      continue;
    }
    if (!line.trim()) { flushPara(); i++; continue; }
    para.push(line.trim());
    i++;
  }
  flushPara();
  return root;
}

/* ---------------- operational states (spec UI-05 §6.3) ---------------- */
export const STATE_META = {
  planned:     { label: "In preparazione", icon: "dash", cls: "uix-st-muted" },
  waiting:     { label: "In attesa", icon: "dash", cls: "uix-st-muted" },
  running:     { label: "In esecuzione", icon: "spin", cls: "uix-st-accent" },
  authorization:{ label: "Autorizzazione richiesta", icon: "key", cls: "uix-st-warn" },
  executed:    { label: "Operazione eseguita", icon: "check", cls: "uix-st-ok" },
  verified:    { label: "Risultato verificato", icon: "checkdouble", cls: "uix-st-okstrong" },
  partial:     { label: "Completato in parte", icon: "half", cls: "uix-st-warn" },
  denied:      { label: "Operazione non consentita", icon: "x", cls: "uix-st-error" },
  failed:      { label: "Operazione non riuscita", icon: "x", cls: "uix-st-error" },
  uncertain:   { label: "Risultato da verificare", icon: "question", cls: "uix-st-uncertain" },
  cancelled:   { label: "Interrotto", icon: "dash", cls: "uix-st-muted" },
};

function stateIcon(state) {
  const meta = STATE_META[state] || STATE_META.planned;
  if (meta.icon === "spin") return h("span", { class: "uix-spin", role: "img", "aria-label": meta.label });
  return h("span", { class: meta.cls }, [icon(meta.icon, 15)]);
}

/* ---------------- tool timeline (spec UI-05) ---------------- */
export function toolTimeline(opts = {}) {
  const steps = opts.steps || [];
  const openByDefault = !!opts.open;
  const doneCount = steps.filter((s) => s.state === "executed" || s.state === "verified").length;
  const attention = steps.filter((s) => ["denied", "failed", "uncertain", "authorization", "partial"].includes(s.state));
  const headLabel = opts.headLabel || (
    attention.length
      ? steps.length + " operazioni · " + attention.length + " richiede attenzione"
      : "✓ " + doneCount + " operazioni completate"
  );
  const body = h("div", { class: "uix-timeline-body" }, steps.map((s) => toolStep(s)));
  const head = h("button", {
    class: "uix-timeline-head", type: "button", "aria-expanded": String(openByDefault),
    onclick: () => {
      const open = wrap.classList.toggle("uix-open");
      head.setAttribute("aria-expanded", String(open));
    },
  }, [
    h("span", { class: doneCount === steps.length && !attention.length ? "uix-st-ok" : "uix-st-muted" }, [icon(doneCount === steps.length && !attention.length ? "check" : "list", 15)]),
    h("span", { text: headLabel }),
    h("span", { class: "uix-spacer" }),
    h("span", { class: "uix-chev" }, [icon("chevrondown", 15)]),
  ]);
  const wrap = h("div", { class: "uix-timeline" + (openByDefault ? " uix-open" : ""), role: "group", "aria-label": "Operazioni" }, [head, body]);
  return wrap;
}

/* semantic translation of internal tool names — centralized metadata
   (spec UI-05 §6.2; names match the REAL registry LOCAL_TOOLS in chat.ts) */
export const toolTranslations = {
  memory_search: "Consulto i ricordi autorizzati",
  memory_add: "Salvo un'informazione",
  memory_update: "Aggiorno un'informazione",
  read_file: "Leggo il documento",
  write_file: "Creo o aggiorno il documento",
  edit_file: "Modifico il documento",
  share_file: "Preparo il file per te",
  exec: "Eseguo un comando",
  process: "Gestisco un processo",
  project_list: "Controllo i progetti",
  project_note: "Aggiorno una nota di progetto",
  obsidian_list: "Consulto le note",
  obsidian_read: "Leggo una nota",
  obsidian_write: "Aggiorno una nota",
  obsidian_search: "Cercare nelle note",
  dot_create: "Affido un'attività a un assistente",
  dot_list: "Controllo le attività",
  dot_status: "Controllo lo stato di un'attività",
  schedule_create: "Programmo un'attività",
  web_fetch: "Consulto una pagina web",
  notify_user: "Ti avviso",
  tts_speak: "Preparo un messaggio vocale",
};

function toolStep(s) {
  const meta = STATE_META[s.state] || STATE_META.planned;
  const label = s.label || toolTranslations[s.tool] || s.tool || "Operazione";
  const details = s.details;
  const row = h("div", { class: "uix-toolstep" }, [
    h("div", { class: "uix-toolstep-icon" }, [stateIcon(s.state)]),
    h("div", { class: "uix-toolstep-main" }, [
      h("div", { class: "uix-toolstep-label" }, [
        h("span", { text: label }),
        h("span", { class: "uix-badge uix-badge--muted", style: "margin-left:8px;", text: meta.label }),
      ]),
      s.sub ? h("div", { class: "uix-toolstep-sub", text: s.sub }) : null,
      details ? h("button", {
        class: "uix-detail-toggle", type: "button", text: "Dettagli",
        onclick: (e) => {
          const open = row.classList.toggle("uix-open");
          e.currentTarget.textContent = open ? "Nascondi dettagli" : "Dettagli";
        },
      }) : null,
      details ? h("div", { class: "uix-toolstep-details" }, [
        h("dl", {}, Object.entries(details.l2 || {}).flatMap(([k, v]) => [h("dt", { text: k }), h("dd", { text: String(v) })])),
        details.l3 ? h("div", { class: "uix-diag", text: details.l3 }) : null,
      ]) : null,
    ]),
  ]);
  return row;
}

/* ---------------- artifacts (spec UI-08) ---------------- */
const ARTIFACT_ICONS = { markdown: "doc", text: "doc", pdf: "doc", image: "image", audio: "audio", video: "audio", code: "code", table: "list", archive: "archive", generic: "doc" };

export function artifactCard(opts = {}) {
  const kind = opts.kind || "generic";
  const card = h("div", { class: "uix-artifact" }, [
    h("div", { class: "uix-artifact-icon" }, [icon(ARTIFACT_ICONS[kind] || "doc", 18)]),
    h("div", { class: "uix-artifact-main" }, [
      h("div", { class: "uix-artifact-name", text: opts.name || "Documento" }),
      h("div", { class: "uix-artifact-meta", text: [opts.type, opts.size].filter(Boolean).join(" · ") }),
      h("div", { class: "uix-artifact-actions" }, [
        opts.onOpen ? button({ variant: "ghost", size: "sm", label: "Apri", onClick: opts.onOpen }) : null,
        opts.onDownload ? button({ variant: "ghost", size: "sm", label: "Scarica", onClick: opts.onDownload }) : null,
      ]),
      opts.note ? h("div", { class: "uix-artifact-note" }, [icon("check", 13), h("span", { text: opts.note })]) : null,
    ]),
  ]);
  return card;
}

/* ---------------- processing / reasoning (spec UI-06) ---------------- */
export function processingStatus(text) {
  return h("div", { class: "uix-processing", role: "status" }, [
    h("span", { class: "uix-spin" }), h("span", { text }),
  ]);
}

export function reasoningSummary(opts = {}) {
  const body = h("div", { class: "uix-reasoning-body" }, [
    opts.goal ? h("p", {}, [h("strong", { text: "Obiettivo interpretato: " }), opts.goal]) : null,
    opts.plan ? h("ul", {}, opts.plan.map((p) => h("li", { text: p }))) : null,
    opts.limits ? h("p", { class: "uix-st-muted", text: opts.limits }) : null,
  ]);
  return h("details", { class: "uix-reasoning" }, [
    h("summary", {}, [
      icon("sparkle", 13),
      h("span", { text: "Elaborazione completata" + (opts.duration ? " · " + opts.duration : "") }),
      h("span", { class: "uix-chev" }, [icon("chevrondown", 13)]),
    ]),
    body,
  ]);
}

/* ---------------- governance cards (spec UI-11 / UI-16) ---------------- */
export function permissionCard(opts = {}) {
  return h("div", { class: "uix-gov uix-gov--warn", role: "group", "aria-label": "Richiesta di autorizzazione" }, [
    h("div", { class: "uix-gov-head" }, [icon("key", 16), h("span", { text: opts.title || "OI ha bisogno della tua autorizzazione" })]),
    h("div", { class: "uix-gov-body" }, [
      opts.facts ? h("dl", { class: "uix-gov-facts" }, Object.entries(opts.facts).flatMap(([k, v]) => [h("dt", { text: k }), h("dd", { text: String(v) })])) : null,
      opts.proposal ? h("p", {}, [h("strong", { text: "Modifica proposta" }), h("br"), h("span", { text: opts.proposal })]) : null,
      h("div", { class: "uix-gov-actions" }, (opts.actions || []).map((a) =>
        button({ variant: a.variant || "secondary", label: a.label, tooltip: a.tooltip, onClick: a.onClick }))),
      opts.scopeNote ? h("div", { class: "uix-gov-scope", text: opts.scopeNote }) : null,
    ]),
  ]);
}

export function effectUncertainCard(opts = {}) {
  return h("div", { class: "uix-gov uix-gov--uncertain", role: "group", "aria-label": "Effetto incerto" }, [
    h("div", { class: "uix-gov-head" }, [icon("question", 16), h("span", { text: "Non posso confermare il completamento" })]),
    h("div", { class: "uix-gov-body" }, [
      h("p", { text: "L'operazione potrebbe essere stata eseguita. Per evitare duplicazioni non la ripeterò automaticamente." }),
      h("div", { class: "uix-gov-actions" }, [
        button({ variant: "secondary", label: "Verifica stato", onClick: opts.onVerify }),
        button({ variant: "ghost", label: "Mostra dettagli", onClick: opts.onDetails }),
      ]),
    ]),
  ]);
}

export function errorNotice(opts = {}) {
  return h("div", { class: "uix-gov uix-gov--error", role: "alert" }, [
    h("div", { class: "uix-gov-head" }, [icon("info", 16), h("span", { text: opts.title || "Il modello non è disponibile" })]),
    h("div", { class: "uix-gov-body" }, [
      h("p", { text: opts.body || "Non riesco a ottenere una risposta dal modello. La conversazione è stata conservata." }),
      h("div", { class: "uix-gov-actions" }, (opts.actions || []).map((a) =>
        button({ variant: a.variant || "secondary", label: a.label, disabled: a.disabled, tooltip: a.tooltip, onClick: a.onClick }))),
    ]),
  ]);
}

/* ---------------- messages (spec UI-04) ---------------- */
export function userMessage(text, opts = {}) {
  const actions = h("div", { class: "uix-msg-tools" }, [
    button({ variant: "ghost", size: "sm", iconOnly: true, icon: "copy", tooltip: "Copia", onClick: async () => {
      const ok = await copyText(text); toast(ok ? "Messaggio copiato" : "Copia non riuscita", ok ? "ok" : "err");
    } }),
    button({ variant: "ghost", size: "sm", iconOnly: true, icon: "list", tooltip: "Altre azioni", onClick: (e) => {
      menu(e.currentTarget, [
        { label: "Modifica", icon: "doc", onClick: () => toast("Disponibile con una conversazione reale", "info") },
        { label: "Ripeti richiesta", icon: "refresh", onClick: () => toast("Disponibile con una conversazione reale", "info") },
        { label: "Crea diramazione", icon: "sparkle", onClick: () => toast("Disponibile con una conversazione reale", "info") },
        { label: "Elimina", icon: "x", onClick: () => toast("Disponibile con una conversazione reale", "info") },
      ], { align: "right" });
    } }),
  ]);
  return h("div", { class: "uix-msg-user" }, [
    h("div", {}, [
      h("div", { class: "uix-user-bubble", text }),
      actions,
    ]),
  ]);
}

export function oiMessage(opts = {}) {
  const sections = [];
  if (opts.processing) sections.push(processingStatus(opts.processing));
  if (opts.reasoning) sections.push(opts.reasoning);
  if (opts.timeline) sections.push(opts.timeline);
  if (opts.cards) sections.push(...opts.cards);
  if (opts.text) sections.push(h("div", { class: "uix-msg-body" }, [renderMarkdown(opts.text)]));
  if (opts.artifacts) sections.push(...opts.artifacts);
  const actions = h("div", { class: "uix-msg-actions" }, [
    button({ variant: "ghost", size: "sm", iconOnly: true, icon: "copy", tooltip: "Copia", onClick: async () => {
      const ok = await copyText(String(opts.text || "")); toast(ok ? "Risposta copiata" : "Copia non riuscita", ok ? "ok" : "err");
    } }),
    button({ variant: "ghost", size: "sm", iconOnly: true, icon: "eye", tooltip: "Apri dettagli", onClick: () => {
      menu(document.getElementById("uix-ref-app"), [
        { label: "Dettagli operazione", icon: "list", disabled: true },
        { label: "Diagnostica avanzata", icon: "shield", disabled: true },
      ], { align: "right" });
      toast("La diagnostica avanzata richiede l'autorizzazione del runtime", "info");
    } }),
  ]);
  return h("div", { class: "uix-turn uix-msg-oi" }, [...sections, actions]);
}

/* ---------------- composer (spec UI-09) ---------------- */
export function composer(opts = {}) {
  const ta = h("textarea", {
    rows: "1", placeholder: opts.placeholder || "Scrivi a OI…",
    "aria-label": "Campo di composizione",
    oninput: () => { ta.style.height = "auto"; ta.style.height = Math.min(ta.scrollHeight, 220) + "px"; updateSend(); },
    onkeydown: (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
    },
  });
  const sendBtn = button({ iconOnly: true, icon: "send", tooltip: "Invio", onClick: send });
  sendBtn.classList.add("uix-composer-send");
  function updateSend() { sendBtn.disabled = !ta.value.trim() && !opts.streaming; }
  function send() {
    const v = ta.value.trim();
    if (!v || opts.streaming) return;
    ta.value = ""; ta.style.height = "auto"; updateSend();
    opts.onSend && opts.onSend(v);
  }
  const contextRow = h("div", { class: "uix-composer-context" }, (opts.contextChips || []).map((c) =>
    h("span", { class: "uix-ctx-chip" }, [icon(c.icon || "doc", 12), h("span", { text: c.label }),
      h("button", { type: "button", "aria-label": "Rimuovi " + c.label, onclick: () => { c.el?.remove(); } }, [icon("x", 11)])])));
  return h("div", { class: "uix-composer-wrap" }, [
    h("div", { class: "uix-composer" }, [
      contextRow,
      ta,
      h("div", { class: "uix-composer-bar" }, [
        button({ variant: "ghost", size: "sm", iconOnly: true, icon: "paperclip", tooltip: "Allega", onClick: () => toast("Allegati: disponibili con il runtime connesso", "info") }),
        button({ variant: "ghost", size: "sm", iconOnly: true, icon: "tool", tooltip: "Strumenti disponibili", onClick: () => toast("Registro capacità: disponibile nella Fase D", "info") }),
        h("span", { class: "uix-spacer" }),
        sendBtn,
      ]),
    ]),
    opts.hint ? h("div", { class: "uix-composer-hint", text: opts.hint }) : null,
  ]);
}
