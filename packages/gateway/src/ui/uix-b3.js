/* OI-UI-001-B3 — Persistent Personal Experience components (spec
   REV-UI-001-06 UI-ARCH-01..09). Reuses the FROZEN B2 design system
   (uix-primitives.js: h/icon/button/oiLogo; uix-chat.js: userMessage/
   oiMessage/activityRow/artifactCard/composer/toast). One implementation,
   vanilla JS ES module, offline. All text via textContent/DOM nodes. */

import { h, icon, button, oiLogo } from "./uix-primitives.js";
import * as C from "./uix-chat.js";

/* ---------------- UI-ARCH-03: temporal separators ----------------
   Discrete separators (Oggi / Ieri / Lunedì 28 dicembre / 14 dicembre
   2026). Chronology is always the backbone. */
export function daySeparator(label) {
  return h("div", { class: "uix-day-sep", role: "separator", "aria-label": label }, [
    h("span", { class: "uix-day-sep-line" }),
    h("span", { class: "uix-day-sep-label", text: label }),
    h("span", { class: "uix-day-sep-line" }),
  ]);
}

/* ---------------- UI-ARCH-04: provenance tags ----------------
   Provenance readable without dominating. Determined by the runtime in
   the real product; the fixture labels it as declared demo data. */
const PROVENANCE = {
  computer: { label: "Computer", icon: "monitor" },
  whatsapp: { label: "WhatsApp", icon: "phone" },
  telegram: { label: "Telegram", icon: "send" },
  device:   { label: "Dispositivo", icon: "phone" },
};
export function provenanceTag(kind) {
  const p = PROVENANCE[kind];
  if (!p) return null;
  return h("span", { class: "uix-prov", title: "Provenienza: " + p.label + " (determinata dal runtime)" }, [
    icon(p.icon, 12), h("span", { text: p.label }),
  ]);
}

/* ---------------- UI-ARCH-03: compact contextual events ----------------
   Autonomous activity / reminders / results as compact events in the
   unified timeline. */
const EVENT_STATE = {
  verified:    { cls: "uix-st-ok", icon: "checkdouble" },
  executed:    { cls: "uix-st-ok", icon: "check" },
  running:     { cls: "uix-st-accent", icon: "spin" },
  uncertain:   { cls: "uix-st-uncertain", icon: "question" },
  authorization: { cls: "uix-st-warn", icon: "key" },
  failed:      { cls: "uix-st-error", icon: "x" },
};
export function timelineEvent(ev, opts = {}) {
  const meta = EVENT_STATE[ev.state] || EVENT_STATE.executed;
  const row = h("div", { class: "uix-tl-event" + (opts.expandable ? " uix-expandable" : "") }, [
    h("div", { class: "uix-tl-event-icon " + meta.cls }, [
      meta.icon === "spin" ? h("span", { class: "uix-spin" }) : icon(meta.icon, 15),
    ]),
    h("div", { class: "uix-tl-event-main" }, [
      h("div", { class: "uix-tl-event-text" }, [
        h("span", { text: ev.text }),
        ev.time ? h("span", { class: "uix-tl-event-time", text: ev.time }) : null,
      ]),
      ev.detail ? h("div", { class: "uix-tl-event-detail", text: ev.detail }) : null,
      ev.artifact ? C.artifactCard({
        ...ev.artifact,
        onOpen: opts.onOpenArtifact,
        onDownload: opts.onDownloadArtifact,
      }) : null,
    ]),
  ]);
  return row;
}

/* ---------------- UI-ARCH-05: delegations ----------------
   Ordinary view: «Sto analizzando il progetto. Ho affidato la revisione
   del codice e la verifica delle dipendenze a due collaboratori.
   2 collaboratori al lavoro · … · Mostra attività». */
export function delegationOrdinary(opts = {}) {
  const rows = h("div", { class: "uix-deleg-rows" }, (opts.rows || []).map((r) => {
    const running = r.state === "running";
    return h("div", { class: "uix-deleg-row" }, [
      running ? h("span", { class: "uix-spin" }) : h("span", { class: "uix-st-ok" }, [icon("check", 14)]),
      h("span", { class: "uix-deleg-row-title", text: r.title }),
      h("span", { class: "uix-spacer" }),
      h("span", { class: "uix-badge " + (running ? "uix-badge--muted" : "uix-badge--ok"), text: running ? "In esecuzione" : "Completato" }),
    ]);
  }));
  return h("div", { class: "uix-deleg" }, [
    h("div", { class: "uix-deleg-head" }, [icon("users", 16), h("span", { text: opts.text || "" })]),
    h("div", { class: "uix-deleg-meta" }, [
      h("span", { text: opts.count || "" }),
      rows,
      opts.more ? button({ variant: "ghost", size: "sm", label: opts.more, icon: "chevrondown", onClick: opts.onMore }) : null,
    ]),
  ]);
}

/* Expanded view per delegation (UI-ARCH-05): name/role, objective,
   state, start, duration, operations, results, verifications, impediments. */
export function delegationExpanded(d) {
  const sec = (title, nodes) => nodes && nodes.length
    ? h("div", { class: "uix-deleg-sec" }, [h("div", { class: "uix-deleg-sec-title", text: title }), ...nodes])
    : null;
  const stateBadge = d.state === "done"
    ? h("span", { class: "uix-badge uix-badge--ok", text: "Completato" })
    : h("span", { class: "uix-badge uix-badge--muted" }, [h("span", { class: "uix-spin", style: "width:10px;height:10px;" }), h("span", { text: "In esecuzione" })]);
  return h("div", { class: "uix-deleg-exp" }, [
    h("div", { class: "uix-deleg-exp-head" }, [
      h("div", { class: "uix-deleg-exp-name" }, [icon("users", 15), h("span", { text: d.name }), stateBadge]),
      h("div", { class: "uix-deleg-exp-role", text: d.role }),
    ]),
    h("div", { class: "uix-deleg-exp-body" }, [
      h("div", { class: "uix-deleg-facts" }, [
        h("div", {}, [h("span", { class: "uix-deleg-fact-k", text: "Obiettivo" }), h("span", { text: d.objective })]),
        h("div", {}, [h("span", { class: "uix-deleg-fact-k", text: "Avvio" }), h("span", { text: d.started })]),
        h("div", {}, [h("span", { class: "uix-deleg-fact-k", text: "Durata" }), h("span", { text: d.duration })]),
      ]),
      sec("Operazioni eseguite", (d.operations || []).map((o) => h("div", { class: "uix-deleg-op" }, [
        o.state === "running" ? h("span", { class: "uix-spin" }) : h("span", { class: "uix-st-ok" }, [icon("check", 13)]),
        h("span", { text: o.label }),
      ]))),
      sec("Risultati prodotti", (d.results || []).map((r) => h("div", { class: "uix-deleg-result" }, [icon("checkdouble", 13), h("span", { text: r })]))),
      sec("Verifiche", (d.verifications || []).map((v) => h("div", { class: "uix-deleg-result" }, [icon("checkdouble", 13), h("span", { text: v })]))),
      sec("Impedimenti", (d.impediments || []).map((i) => h("div", { class: "uix-deleg-impediment" }, [icon("question", 13), h("span", { text: i })]))),
    ]),
  ]);
}

/* Side-panel detail of a collaborator (UI-ARCH-05 / B2-06 panel). */
export function collaboratorPanelBody(p) {
  return h("div", { class: "uix-collab-panel" }, [
    h("div", { class: "uix-collab-state" }, [
      h("span", { class: "uix-spin" }),
      h("span", { text: p.state }),
      h("span", { class: "uix-spacer" }),
      h("span", { class: "uix-collab-duration", text: p.duration }),
    ]),
    h("div", { class: "uix-deleg-sec" }, [
      h("div", { class: "uix-deleg-sec-title", text: "Obiettivo" }),
      h("p", { class: "uix-collab-p", text: p.objective }),
    ]),
    h("div", { class: "uix-deleg-sec" }, [
      h("div", { class: "uix-deleg-sec-title", text: "Avvio" }),
      h("p", { class: "uix-collab-p", text: p.started }),
    ]),
    h("div", { class: "uix-deleg-sec" }, [
      h("div", { class: "uix-deleg-sec-title", text: "Operazioni eseguite" }),
      ...(p.operations || []).map((o) => h("div", { class: "uix-deleg-op" }, [
        o.state === "running" ? h("span", { class: "uix-spin" }) : h("span", { class: "uix-st-ok" }, [icon("check", 13)]),
        h("span", {}, [h("span", { text: o.label }), o.sub ? h("span", { class: "uix-deleg-op-sub", text: " · " + o.sub }) : null]),
      ])),
    ]),
    (p.results || []).length ? h("div", { class: "uix-deleg-sec" }, [
      h("div", { class: "uix-deleg-sec-title", text: "Risultati prodotti" }),
      ...p.results.map((r) => h("div", { class: "uix-deleg-result" }, [icon("checkdouble", 13), h("span", { text: r })])),
    ]) : null,
    (p.verifications || []).length ? h("div", { class: "uix-deleg-sec" }, [
      h("div", { class: "uix-deleg-sec-title", text: "Verifiche" }),
      ...p.verifications.map((v) => h("div", { class: "uix-deleg-result" }, [icon("checkdouble", 13), h("span", { text: v })])),
    ]) : null,
    (p.impediments || []).length ? h("div", { class: "uix-deleg-sec" }, [
      h("div", { class: "uix-deleg-sec-title", text: "Impedimenti" }),
      ...p.impediments.map((i) => h("div", { class: "uix-deleg-impediment" }, [icon("question", 13), h("span", { text: i })])),
    ]) : null,
    p.sessionNote ? h("p", { class: "uix-collab-note", text: p.sessionNote }) : null,
  ]);
}

/* ---------------- UI-ARCH-02 D: «Mentre eri via» ----------------
   Compressible summary with direct links to each element. */
export function whileYouWereAway(w) {
  const body = h("div", { class: "uix-away-body" }, [
    h("div", { class: "uix-away-range", text: w.range }),
    ...w.items.map((it) => {
      const meta = EVENT_STATE[it.state] || EVENT_STATE.executed;
      return h("div", { class: "uix-away-item" }, [
        h("span", { class: meta.cls }, [meta.icon === "spin" ? h("span", { class: "uix-spin" }) : icon(meta.icon, 15)]),
        h("div", { class: "uix-away-item-main" }, [
          h("div", { text: it.text + (it.time ? " · " + it.time : "") }),
          it.link ? button({ variant: "ghost", size: "sm", label: it.link, onClick: optsLinkHandler(it) }) : null,
        ]),
      ]);
    }),
    w.footer ? h("div", { class: "uix-away-footer", text: w.footer }) : null,
  ]);
  return h("details", { class: "uix-away", open: true }, [
    h("summary", {}, [
      icon("moon", 15),
      h("span", { class: "uix-away-title", text: w.title }),
      h("span", { class: "uix-chev" }, [icon("chevrondown", 13)]),
    ]),
    body,
  ]);
}
function optsLinkHandler(it) {
  return () => C.toast("Collegamento alla voce «" + it.text.slice(0, 32) + "…» — disponibile nella conversazione principale.", "info");
}

/* ---------------- UI-ARCH-07: RAG contextual reconstruction ----------------
   «Ho recuperato il contesto del progetto Gelateria.» expandable to the
   consulted sources. NO invented attribution: the fixture lists only the
   sources it declares. */
export function ragSources(r, opts = {}) {
  const list = h("div", { class: "uix-rag-list" }, r.sources.map((s) =>
    h("div", { class: "uix-rag-source" }, [
      h("span", { class: "uix-rag-icon" }, [icon(s.icon, 15)]),
      h("div", { class: "uix-rag-main" }, [
        h("div", { class: "uix-rag-title", text: s.title }),
        h("div", { class: "uix-rag-meta", text: s.meta }),
      ]),
      button({ variant: "ghost", size: "sm", iconOnly: true, icon: "external", tooltip: "Consulta la fonte (quando autorizzata)", onClick: () => C.toast("Consultazione della fonte: dipende dalle autorizzazioni del runtime.", "info") }),
    ])));
  const details = h("details", { class: "uix-rag-details", open: opts.openSources !== false }, [
    h("summary", {}, [icon("search", 13), h("span", { text: r.sourcesTitle }), h("span", { class: "uix-chev" }, [icon("chevrondown", 13)])]),
    list,
  ]);
  const actions = h("div", { class: "uix-rag-actions" }, [
    button({ variant: "secondary", size: "sm", label: r.actions.memoriesUsed, onClick: () => C.toast("Le memorie usate sono consultabili quando autorizzate.", "info") }),
    button({ variant: "ghost", size: "sm", label: r.actions.correct, onClick: () => C.toast("La correzione di una memoria passa da memory_update: disponibile nel runtime connesso.", "info") }),
    button({ variant: "ghost", size: "sm", label: r.actions.remove, onClick: () => C.toast("La richiesta di rimozione è governata: nessuna memoria viene rimossa dall'interfaccia.", "info") }),
    h("span", { class: "uix-rag-exclude", title: r.actions.excludeNote }, [
      button({ variant: "ghost", size: "sm", label: r.actions.exclude, disabled: true, tooltip: r.actions.excludeNote }),
    ]),
  ]);
  return h("div", { class: "uix-rag" }, [
    h("div", { class: "uix-rag-lead" }, [icon("sparkle", 15), h("span", { text: r.oi })]),
    details,
    actions,
    r.summary ? h("div", { class: "uix-rag-summary" }, [C.renderMarkdown(r.summary)]) : null,
  ]);
}

/* ---------------- UI-ARCH-08: «Oggi» section ----------------
   Sober + adaptive. NO decorative statistics grid, NO arbitrary
   percentages, NO invented productivity indicators. */
export function todayPage(t, opts = {}) {
  const page = h("div", { class: "uix-today" });
  page.appendChild(h("div", { class: "uix-today-head" }, [
    h("div", { class: "uix-today-title", text: "Oggi" }),
    h("div", { class: "uix-today-date", text: opts.dateLabel || "martedì 29 dicembre" }),
  ]));
  for (const sec of t.sections) {
    if (!sec.items.length) continue;
    const block = h("div", { class: "uix-today-sec" }, [
      h("div", { class: "uix-today-sec-title", text: sec.title }),
    ]);
    for (const it of sec.items) {
      const row = h("div", { class: "uix-today-item" + (it.state ? " uix-today-item--" + it.state : "") }, [
        it.time ? h("span", { class: "uix-today-time", text: it.time }) : null,
        h("div", { class: "uix-today-item-main" }, [
          h("div", { class: "uix-today-item-title", text: it.title }),
          it.meta ? h("div", { class: "uix-today-item-meta", text: it.meta }) : null,
        ]),
        it.state === "verified" ? h("span", { class: "uix-st-ok" }, [icon("checkdouble", 15)]) : null,
        it.state === "authorization" ? h("span", { class: "uix-st-warn" }, [icon("key", 15)]) : null,
        it.state === "running" ? h("span", { class: "uix-spin" }) : null,
        it.link ? button({ variant: "ghost", size: "sm", label: it.link, onClick: () => C.toast("Apertura del risultato: disponibile nel runtime connesso.", "info") }) : null,
      ]);
      block.appendChild(row);
    }
    page.appendChild(block);
  }
  if (t.quietNote) page.appendChild(h("div", { class: "uix-today-note", text: t.quietNote }));
  return page;
}

/* ---------------- UI-ARCH-06: three operational experiences ----------------
   immediate elaboration / operational activity / persistent activity. */
export function persistentActivity(p) {
  return h("div", { class: "uix-persistent-activity" }, [
    h("span", { class: "uix-spin" }),
    h("div", { class: "uix-pa-main" }, [
      h("div", { class: "uix-pa-title", text: p.title }),
      h("div", { class: "uix-pa-meta", text: p.meta }),
    ]),
    button({ variant: "ghost", size: "sm", label: p.more || "Mostra avanzamento", onClick: p.onMore }),
  ]);
}

/* ---------------- voice message with transcription (B3-05) ----------------
   Real <audio> over a generated tone (deterministic demo payload); the
   component is real, the payload is declared fixture data. */
function toneWavDataUri(seconds = 3, freq = 392, rate = 8000) {
  const n = Math.floor(seconds * rate);
  const buf = new Uint8Array(44 + n * 2);
  const dv = new DataView(buf.buffer);
  const ws = (off, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i)); };
  ws(0, "RIFF"); dv.setUint32(4, 36 + n * 2, true); ws(8, "WAVEfmt ");
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, rate, true); dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  ws(36, "data"); dv.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const env = Math.min(1, t * 8, (seconds - t) * 4);
    const v = Math.round(Math.sin(2 * Math.PI * freq * t) * env * 9000);
    dv.setInt16(44 + i * 2, v, true);
  }
  let bin = "";
  for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i]);
  return "data:audio/wav;base64," + btoa(bin);
}

export function voiceMessage(v, opts = {}) {
  const audio = h("audio", { preload: "metadata", src: toneWavDataUri(3) });
  audio.setAttribute("aria-label", "Messaggio vocale (fixture deterministica)");
  const playBtn = button({ variant: "secondary", iconOnly: true, icon: "send", tooltip: "Riproduci il messaggio vocale" });
  /* swap the icon glyph between play/stop semantics via class */
  playBtn.innerHTML = "";
  playBtn.appendChild(icon("send", 15));
  const timeEl = h("span", { class: "uix-voice-time", text: v.duration });
  const bars = h("div", { class: "uix-voice-bars", "aria-hidden": "true" },
    Array.from({ length: 28 }, (_, i) => h("span", { class: "uix-voice-bar", style: "height:" + (6 + Math.round(14 * Math.abs(Math.sin(i * 1.7))) + "px") })));
  let playing = false;
  audio.addEventListener("play", () => { playing = true; playBtn.classList.add("uix-voice-playing"); document.documentElement.classList.add("uix-voice-active"); });
  audio.addEventListener("pause", () => { playing = false; playBtn.classList.remove("uix-voice-playing"); document.documentElement.classList.remove("uix-voice-active"); });
  audio.addEventListener("ended", () => { playing = false; playBtn.classList.remove("uix-voice-playing"); document.documentElement.classList.remove("uix-voice-active"); bars.querySelectorAll(".uix-voice-bar").forEach((b) => b.classList.remove("uix-on")); });
  audio.addEventListener("timeupdate", () => {
    const frac = audio.duration ? audio.currentTime / audio.duration : 0;
    bars.querySelectorAll(".uix-voice-bar").forEach((b, i) => b.classList.toggle("uix-on", i / 28 <= frac));
    const left = Math.max(0, Math.ceil((audio.duration || 0) - audio.currentTime));
    timeEl.textContent = audio.currentTime > 0 ? "0:0" + left : v.duration;
  });
  playBtn.addEventListener("click", () => { if (playing) audio.pause(); else audio.play().catch(() => C.toast("Riproduzione non disponibile in questo contesto.", "info")); });
  const player = h("div", { class: "uix-voice" }, [
    playBtn,
    bars,
    timeEl,
    audio,
  ]);
  const transcript = h("details", { class: "uix-voice-transcript" + (opts.openTranscript ? " uix-open" : ""), open: opts.openTranscript || undefined }, [
    h("summary", {}, [icon("doc", 13), h("span", { text: "Trascrizione" }), h("span", { class: "uix-chev" }, [icon("chevrondown", 13)])]),
    h("div", { class: "uix-voice-transcript-body" }, [
      h("p", { text: v.transcription }),
      v.transcribedAt ? h("div", { class: "uix-voice-transcript-note", text: v.transcribedAt }) : null,
    ]),
  ]);
  return h("div", { class: "uix-voice-wrap" }, [player, transcript]);
}

/* ---------------- unified timeline renderer (B3-03/04/11/12) ----------------
   One conversation continuing over time: user bubble right, OI natural
   left, provenance discreet, events compact, delegations expandable. */
export function unifiedTimeline(items, opts = {}) {
  const conv = h("div", { class: "uix-conv" });
  const inner = h("div", { class: "uix-conv-inner" });
  if (opts.loadEarlier) {
    inner.appendChild(h("div", { class: "uix-load-earlier" }, [
      button({ variant: "ghost", size: "sm", label: opts.loadEarlier, icon: "history", onClick: () => C.toast("Il caricamento progressivo della cronologia è una capacità del runtime: qui è rappresentata.", "info") }),
    ]));
  }
  for (const item of items) {
    if (item.kind === "sep") {
      inner.appendChild(daySeparator(item.sep));
    } else if (item.kind === "user") {
      const msg = C.userMessage(item.text);
      if (item.provenance) msg.querySelector(".uix-msg-user-col").prepend(provenanceTag(item.provenance));
      inner.appendChild(msg);
    } else if (item.kind === "oi") {
      const msg = C.oiMessage({ text: item.text });
      if (item.provenance) msg.prepend(provenanceTag(item.provenance));
      inner.appendChild(msg);
    } else if (item.kind === "event") {
      inner.appendChild(timelineEvent(item, {
        onOpenArtifact: opts.onOpenArtifact,
        onDownloadArtifact: opts.onDownloadArtifact,
      }));
    } else if (item.kind === "voice") {
      inner.appendChild(h("div", { class: "uix-msg-user" }, [
        h("div", { class: "uix-msg-user-col" }, [
          item.provenance ? provenanceTag(item.provenance) : null,
          voiceMessage(item.voice, { openTranscript: true }),
        ]),
      ]));
    }
  }
  conv.appendChild(inner);
  return conv;
}
