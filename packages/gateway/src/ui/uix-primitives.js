/* OI-UI-001-B2 — primitive components (spec UI-19 / UI-R01 / UI-R09):
   Button, Input, Dialog, Menu, Tooltip, Tabs + inline SVG icon set.
   The OI logo symbol (UI-R01): open circle + central vertical element —
   O and I integrated, the on/off switch concept; clean geometry,
   recognizable at 16 and 24 px. Single implementation, vanilla JS ES
   module, offline. Icons are inline SVG (no emoji as primary icons).
   Button hierarchy (UI-R09): primary = full accent (accent-full),
   secondary = neutral surface + border, ghost = subdued. */

export function h(tag, attrs = {}, children = []) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = String(v);
    else if (k === "html") el.innerHTML = v; // internal, trusted strings only
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k === "dataset") Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  const flat = [];
  const walk = (v) => {
    if (v == null || v === false) return;
    if (Array.isArray(v)) { for (const x of v) walk(x); return; }
    flat.push(v);
  };
  walk(children);
  for (const c of flat) {
    el.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
  }
  return el;
}

const ICON_PATHS = {
  send: "M4 12l16-8-6 16-3-6-7-2z",
  stop: "M7 7h10v10H7z",
  /* Fase C (UI-C-R03): il pulsante «Scrivi a OI» porta un'icona di
     composizione, non «+» (il + richiama la creazione di una nuova
     conversazione). */
  compose: "M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z",
  copy: "M9 9h10v10H9zM5 15V5h10",
  check: "M4 12l5 5L20 6",
  checkdouble: "M2 12l4 4L14 8M9 15l2 2L22 6",
  x: "M6 6l12 12M18 6L6 18",
  question: "M9 9a3 3 0 1 1 4 2.8c-.8.4-1 1-1 1.7v.5M12 17.5v.5",
  chevrondown: "M6 9l6 6 6-6",
  chevronright: "M9 6l6 6-6 6",
  key: "M14 7a4 4 0 1 1-1.5 7.7L11 16l-2 2H7v2H4v-3l4.3-4.3A4 4 0 0 1 14 7z",
  doc: "M6 3h8l4 4v14H6zM14 3v4h4",
  image: "M4 5h16v14H4zM4 15l5-5 4 4 3-3 4 4",
  audio: "M4 10v4h4l5 5V5L8 10H14M17 8a6 6 0 0 1 0 8",
  code: "M8 7l-5 5 5 5M16 7l5 5-5 5M13 4l-2 16",
  archive: "M3 6h18v4H3zM5 10v10h14V10M10 14h4",
  menu: "M4 7h16M4 12h16M4 17h16",
  sun: "M12 5v2M12 17v2M5 12h2M17 12h2M7 7l1.5 1.5M15.5 15.5L17 17M7 17l1.5-1.5M15.5 8.5L17 7M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z",
  moon: "M20 13A8 8 0 1 1 11 4a6.5 6.5 0 0 0 9 9z",
  monitor: "M3 5h18v11H3zM9 20h6M12 16v4",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  paperclip: "M17 8l-7.5 7.5a2.5 2.5 0 0 0 3.5 3.5l8-8a4.5 4.5 0 0 0-6.5-6.5L6 12.5a6.5 6.5 0 0 0 9 9l6-6",
  mic: "M12 4a2.5 2.5 0 0 1 2.5 2.5v5a2.5 2.5 0 0 1-5 0v-5A2.5 2.5 0 0 1 12 4zM6.5 11a5.5 5.5 0 0 0 11 0M12 16.5V20M9 20h6",
  tool: "M14 6a4 4 0 0 0-5.6 4.9L4 15.3V19h3.7l4.4-4.4A4 4 0 0 0 17 9l-2.5 2.5-2-2L15 7z",
  sparkle: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 15l.9 2.6L22 18.5l-2.1.9L19 22l-.9-2.6L16 18.5l2.1-.9z",
  refresh: "M20 12a8 8 0 1 1-2.3-5.6M20 4v4h-4",
  external: "M14 4h6v6M20 4l-9 9M9 5H5v14h14v-4",
  download: "M12 4v11M7 11l5 5 5-5M5 20h14",
  eye: "M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z",
  shield: "M12 3l8 3v6c0 4.5-3.2 7.8-8 9-4.8-1.2-8-4.5-8-9V6z",
  clock: "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 8v4l3 2",
  calendar: "M4 6h16v15H4zM4 10h16M8 3v4M16 3v4",
  users: "M9 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 20v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2M17 4a3 3 0 0 1 0 6M21 20v-2a4 4 0 0 0-3-3.9",
  brain: "M9 4a3 3 0 0 0-3 3 3 3 0 0 0-1 5.8A3 3 0 0 0 8 18a3 3 0 0 0 4-1.5V5a3 3 0 0 0-3-1zM15 4a3 3 0 0 1 3 3 3 3 0 0 1 1 5.8A3 3 0 0 1 16 18a3 3 0 0 1-4-1.5",
  folder: "M3 6h6l2 2h10v12H3z",
  chart: "M4 20V10M10 20V4M16 20v-7M22 20H2",
  bell: "M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zM10 21h4",
  plug: "M9 3v5M15 3v5M7 8h10v4a5 5 0 0 1-10 0zM12 17v4",
  phone: "M7 3h10v18H7zM10 18h4",
  list: "M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01",
  settings: "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 2l1.5 3 3.3-.5 1 3.2 3 1.3-1.5 3 1.5 3-3 1.3-1 3.2-3.3-.5L12 22l-1.5-3-3.3.5-1-3.2-3-1.3 1.5-3-1.5-3 3-1.3 1-3.2 3.3.5z",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16 16l5 5",
  info: "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 8v.5M12 11v5",
  dot: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z",
  half: "M12 4a8 8 0 1 0 0 16zM12 4v16",
  dash: "M5 12h14",
  /* B2 additions */
  expand: "M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5",   /* fullscreen corners */
  compress: "M4 9h5V4M20 9h-5V4M4 15h5v5M20 15h-5v5",
  panel: "M3 5h18v14H3zM15 5v14",                     /* side panel */
  sidebar: "M3 5h18v14H3zM9 5v14",                    /* collapse sidebar */
  more: "M5 12h.01M12 12h.01M19 12h.01",
  arrowleft: "M19 12H5M11 6l-6 6 6 6",
  history: "M3 12a9 9 0 1 0 3-6.7M3 4v4h4M12 8v4l3 2",
  diamond: "M12 3.5L20.5 12L12 20.5L3.5 12z",
};

export function icon(name, size = 16) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
  p.setAttribute("d", ICON_PATHS[name] || ICON_PATHS.dot);
  svg.appendChild(p);
  return svg;
}

/* OI logo symbol (spec UI-R01): open circle + central vertical element.
   O and I integrated; evokes the on/off switch. Original geometry:
   - circle centred at (12,13) r=8.4 with a 64-degree opening at the top
   - vertical bar from y=2.6 through the circle centre to y=13.6
   Recognizable at 16 px and 24 px (stroke-width scales with size). */
export function oiLogo(size = 24, opts = {}) {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", opts.color || "currentColor");
  const sw = size >= 24 ? 2.1 : 2.3;
  svg.setAttribute("stroke-width", String(sw));
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("aria-hidden", opts.label ? "false" : "true");
  if (opts.label) svg.setAttribute("aria-label", opts.label);
  const arc = document.createElementNS(NS, "path");
  /* open circle: gap at the top between (7.55,5.88) and (16.45,5.88),
     long way around (large-arc=1), counter-clockwise on screen (sweep=0) */
  arc.setAttribute("d", "M7.55 5.88 A8.4 8.4 0 1 0 16.45 5.88");
  const bar = document.createElementNS(NS, "path");
  bar.setAttribute("d", "M12 2.6 V13.6");
  svg.appendChild(arc);
  svg.appendChild(bar);
  return svg;
}

export function button(opts = {}) {
  const cls = ["uix-btn"];
  if (opts.variant) cls.push("uix-btn--" + opts.variant);
  if (opts.size) cls.push("uix-btn--" + opts.size);
  if (opts.iconOnly) cls.push("uix-btn--icon");
  const kids = [];
  if (opts.icon) kids.push(icon(opts.icon, opts.iconSize || 15));
  if (opts.label) kids.push(h("span", { text: opts.label }));
  const el = h("button", {
    class: cls.join(" "),
    type: "button",
    disabled: opts.disabled || undefined,
    "aria-label": opts.iconOnly ? opts.tooltip || opts.label : undefined,
    onclick: opts.onClick,
  }, kids);
  if (opts.tooltip) { el.classList.add("uix-tip"); el.setAttribute("data-tip", opts.tooltip); }
  return el;
}

export function input(opts = {}) {
  return h("input", {
    class: "uix-input", type: opts.type || "text", placeholder: opts.placeholder,
    value: opts.value, "aria-label": opts["aria-label"] || opts.placeholder,
    oninput: opts.onInput, onkeydown: opts.onKeyDown,
  });
}

export function dialog(opts = {}) {
  const backdrop = h("div", { class: "uix-dialog-backdrop", role: "presentation" });
  const box = h("div", { class: "uix-dialog", role: "dialog", "aria-modal": "true", "aria-label": opts.title }, [
    h("h3", { text: opts.title || "" }),
    h("div", { class: "uix-dialog-body" }, opts.body ? [opts.body] : []),
    h("div", { class: "uix-dialog-actions" }, opts.actions || []),
  ]);
  backdrop.appendChild(box);
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) api.close(); });
  const api = {
    el: backdrop,
    open() { backdrop.classList.add("uix-open"); box.querySelector("button, input")?.focus(); },
    close() { backdrop.classList.remove("uix-open"); },
  };
  return api;
}

export function menu(anchor, items, opts = {}) {
  const el = h("div", { class: "uix-menu", role: "menu" },
    items.map((it) => {
      if (it === "-") return h("div", { class: "uix-menu-sep", role: "separator" });
      return h("button", {
        type: "button", role: "menuitem", disabled: it.disabled || undefined,
        onclick: () => { close(); it.onClick && it.onClick(); },
      }, [it.icon ? icon(it.icon, 14) : null, h("span", { text: it.label })]);
    }));
  function place() {
    const r = anchor.getBoundingClientRect();
    el.style.position = "fixed";
    el.style.top = Math.min(r.bottom + 6, window.innerHeight - 20) + "px";
    el.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 200)) + "px";
    if (opts.align === "right") el.style.left = Math.max(8, r.right - 190) + "px";
  }
  function close() {
    el.classList.remove("uix-open");
    document.removeEventListener("click", onDoc, true);
    window.removeEventListener("resize", place);
  }
  function onDoc(e) { if (!el.contains(e.target)) close(); }
  place();
  document.body.appendChild(el);
  requestAnimationFrame(() => el.classList.add("uix-open"));
  setTimeout(() => document.addEventListener("click", onDoc, true), 0);
  window.addEventListener("resize", place);
  return { close };
}

export function tabs(container, tabsList, onSelect) {
  container.classList.add("uix-tabs");
  container.setAttribute("role", "tablist");
  container.innerHTML = "";
  const btns = tabsList.map((t, i) => h("button", {
    type: "button", role: "tab", text: t.label,
    "aria-selected": String(!!t.selected), id: "uix-tab-" + i,
    onclick: () => {
      btns.forEach((b, j) => b.setAttribute("aria-selected", String(j === i)));
      onSelect && onSelect(t, i);
    },
  }));
  btns.forEach((b) => container.appendChild(b));
  return btns;
}

export async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* fall through */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch { return false; }
}
