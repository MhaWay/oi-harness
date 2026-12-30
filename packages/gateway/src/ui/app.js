// O-Harness UI app: views, rpc glue, palette
(function () {
  var $ = function (s, r) { return (r || document).querySelector(s) };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)) };
  var NL = String.fromCharCode(10);
  var BT = String.fromCharCode(96);
  var esc = function (s) { return String(s == null ? "" : s).split("&").join("&amp;").split("<").join("&lt;").split(">").join("&gt;").split('"').join("&quot;") };
  var fmtT = function (t) { return new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) };
  var fmtDT = function (t) { return new Date(t).toLocaleString([], { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) };
  var fmtAgo = function (t) { var s = Math.max(0, (Date.now() - t) / 1000); if (s < 90) return "just now"; if (s < 3600) return Math.round(s / 60) + "m ago"; if (s < 86400) return Math.round(s / 3600) + "h ago"; return Math.round(s / 86400) + "d ago" };
  var isNum = function (c) { return c >= "0" && c <= "9" };
  var toast = function (msg, kind) {
    var d = document.createElement("div"); d.className = "toast " + (kind || "");
    d.textContent = msg; $("#toasts").appendChild(d);
    setTimeout(function () { if (d.parentNode) d.remove() }, 4000);
  };
  window.toast = toast;
  function copyText(t) {
    if (navigator.clipboard && window.isSecureContext) { navigator.clipboard.writeText(t); return true }
    var ta = document.createElement("textarea"); ta.value = t; ta.style.position = "fixed"; ta.style.left = "-9999px";
    document.body.appendChild(ta); ta.select();
    var ok = false;
    try { ok = document.execCommand("copy") } catch (err) { ok = false }
    ta.remove(); return ok;
  }
  document.addEventListener("click", function (ev) {
    var fb = ev.target && ev.target.closest ? ev.target.closest(".memforget") : null;
    if (fb) {
      var mid = fb.dataset.mid;
      rpc("memory.forget", { id: mid }).then(function (r) {
        if (r && r.ok) { toast("memory forgotten (kept for history)"); if (S.view === "memory") doMemorySearch() }
        else toast("unknown memory id", "err")
      }).catch(function (err) { toast(String(err), "err") });
      return;
    }
    var b = ev.target && ev.target.closest ? ev.target.closest(".cpbtn") : null;
    if (!b) return;
    var pre = b.closest("pre"); if (!pre) return;
    var code = pre.querySelector("code"); if (!code) return;
    toast(copyText(code.textContent) ? "code copied" : "copy failed", "");
  });
  function inline(t) {
    t = esc(t);
    while (t.indexOf("**") >= 0) {
      var a = t.indexOf("**"); var b = t.indexOf("**", a + 2);
      if (b < 0) break;
      t = t.slice(0, a) + "<strong>" + t.slice(a + 2, b) + "</strong>" + t.slice(b + 2);
    }
    var parts = t.split(BT); var o = [];
    for (var i = 0; i < parts.length; i++) o.push(i % 2 ? "<code>" + parts[i] + "</code>" : parts[i]);
    t = o.join("");
    var idx = t.indexOf("](");
    var guard = 0;
    while (idx >= 0 && guard++ < 10) {
      var lb = t.lastIndexOf("[", idx); if (lb < 0) break;
      var rb = t.indexOf(")", idx); if (rb < 0) break;
      var label = t.slice(lb + 1, idx); var url = t.slice(idx + 2, rb);
      if (url.indexOf("http") === 0) t = t.slice(0, lb) + '<a href="' + url + '" target="_blank" rel="noopener">' + label + "</a>" + t.slice(rb + 1);
      else break;
      idx = t.indexOf("](");
    }
    return t;
  }
  function md(src) {
    if (!src) return "";
    var lines = String(src).split(NL);
    var out = []; var i = 0;
    while (i < lines.length) {
      var line = lines[i];
      var fence = line.slice(0, 3);
      if (fence === "~~~" || fence === BT + BT + BT) {
        i++; var code = [];
        while (i < lines.length && lines[i].slice(0, 3) !== fence) { code.push(lines[i]); i++ }
        i++;
        out.push("<pre class='codeblock'><button class='cpbtn' title='copia il codice'>copia</button><code>" + esc(code.join(NL)) + "</code></pre>");
        continue;
      }
      var h = 0; while (h < line.length && line[h] === "#") h++;
      if (h >= 1 && h <= 3 && line[h] === " ") { out.push("<h" + (h + 1) + ">" + inline(line.slice(h + 1)) + "</h" + (h + 1) + ">"); i++; continue }
      var t2 = line.trim();
      if ((t2[0] === "-" || t2[0] === "*") && t2.charAt(1) === " ") {
        var items = [];
        while (i < lines.length) {
          var it = lines[i].trim();
          if ((it[0] === "-" || it[0] === "*") && it.charAt(1) === " ") { items.push("<li>" + inline(it.slice(2)) + "</li>"); i++ } else break;
        }
        out.push("<ul>" + items.join("") + "</ul>"); continue;
      }
      if (isNum(t2.charAt(0))) {
        var dot = t2.indexOf(". ");
        if (dot > 0 && dot <= 3) {
          var items2 = [];
          while (i < lines.length) {
            var oit = lines[i].trim(); var d2 = oit.indexOf(". ");
            if (isNum(oit.charAt(0)) && d2 > 0 && d2 <= 3) { items2.push("<li>" + inline(oit.slice(d2 + 2)) + "</li>"); i++ } else break;
          }
          out.push("<ol>" + items2.join("") + "</ol>"); continue;
        }
      }
      if (t2.charAt(0) === ">") {
        var q = [];
        while (i < lines.length && lines[i].trim().charAt(0) === ">") { q.push(inline(lines[i].trim().slice(1).trim())); i++ }
        out.push("<blockquote>" + q.join("<br>") + "</blockquote>"); continue;
      }
      if (!t2) { i++; continue }
      if (t2.charAt(0) === "|") {
        var rows = [];
        while (i < lines.length && lines[i].trim().charAt(0) === "|") { rows.push(lines[i].trim()); i++ }
        if (rows.length > 1) {
          var sep = /^[\s|:-]+$/.test(rows[1].replace(/\|/g, "")) && rows[1].indexOf("-") >= 0;
          function rowCells(r, tag) {
            return "<tr>" + r.replace(/^\|/, "").replace(/\|$/, "").split("|").map(function (c) { return "<" + tag + ">" + inline(c.trim()) + "</" + tag + ">" }).join("") + "</tr>";
          }
          var head = sep ? rowCells(rows[0], "th") : "";
          var rest = sep ? rows.slice(2).map(function (r) { return rowCells(r, "td") }) : rows.map(function (r) { return rowCells(r, "td") });
          out.push("<table class='mdtbl'>" + head + rest.join("") + "</table>");
          continue;
        }
      }
      var para = [];
      while (i < lines.length && lines[i].trim() && lines[i].slice(0, 3) !== "~~~" && lines[i].slice(0, 3) !== BT + BT + BT && lines[i].charAt(0) !== "#" && lines[i].trim().charAt(0) !== "|") { para.push(lines[i]); i++ }
      out.push("<p>" + inline(para.join(" ")) + "</p>");
    }
    return out.join("");
  }
  window.md = md;
  // UI-C-BC01-R1 (gated, DEFAULT-OFF) + UI-C-BC07 (P0): the governed
  // availability is an EXPLICIT STATE — never a boolean inferred from a
  // failed probe (the initial S.governed=false USED to allow an
  // UNINTENDED fallback to the legacy path):
  //   "governed"    => the governed personal mode IS available (the probe
  //                    reported governed:true) => the personal history +
  //                    the governed personal sends;
  //   "legacy"      => legacy EXPLICITLY configured (the probe refused
  //                    "unknown method" => the gate is ABSENT) => the
  //                    expected compatibility, byte-identical baseline;
  //   "unavailable" => the seam EXISTS but the governed plane is NOT
  //                    active (governed:false) => personal send SUSPENDED;
  //   "unknown"     => the INITIAL / INDETERMINATE state (the probe has
  //                    not settled, or it failed transiently) => personal
  //                    send SUSPENDED + reconnection in progress.
  // S.governed stays DERIVED (true ONLY on "governed"); S.personalView =
  // the default chat view IS the governed personal conversation (the
  // session identifier is resolved by the RUNTIME — the frontend NEVER
  // selects it).
  var S = { view: "chat", session: "main", sessions: [], settings: null, minions: [], streaming: null, loaded: false, showArchived: false, governed: false, personalView: false, govState: "unknown", govRendered: null };
  var rpc = window.OH.rpc;
  var views = {
    overview: loadOverview, sessions: loadSessions, minions: loadMinions,
    scheduler: loadScheduler, initiative: loadInitiative, memory: loadMemory, tools: loadTools,
    devices: loadDevices, settings: loadSettings, logs: loadLogs, chat: null, realtime: loadRealtime,
    projects: loadProjects, self: loadSelf, connections: loadConnections, dashboard: loadDashboard,
    // P18-D (gated, DEFAULT-OFF): the OFFLINE WhatsApp connection dashboard view.
    whatsapp: loadWhatsApp
  };
  async function loadLogs() {
  var host = $("#v-logs");
  if (S.logsQ === undefined) S.logsQ = "";
  if (S.logsSrc === undefined) S.logsSrc = "log";
  host.innerHTML = "<h2 class='sec'>Logs</h2>" +
    "<div class='row'><input id='logsQ' placeholder='search... (q)' style='flex:1' value='" + esc(S.logsQ) + "'>" +
    "<select id='logsLevel'><option value=''>all levels</option><option value='debug'>debug</option><option value='info'>info</option><option value='warn'>warn</option><option value='error'>error</option></select>" +
    "<button class='ghost' id='logsGo'>Apply</button><button class='ghost' id='logsAuditBtn'>" + (S.logsSrc === "audit" ? "Show logs" : "Show audit") + "</button><button class='ghost' id='logsResolve'>Ask model to analyze</button><span id='logsOut' class='dim'></span></div>" +
    "<div id='logsStats' class='dim' style='margin:6px 0'></div>" +
    "<pre id='logsList' class='loglist'></pre>";
  var sel = $("#logsLevel"); if (S.logsLevel) sel.value = S.logsLevel;
  var draw = async function () {
    try {
      if (S.logsSrc === "audit") {
        var a = await OH.rpc("logs.audit", { limit: 300, ...(S.logsQ ? { q: S.logsQ } : {}) });
        var evs = a.events.slice().reverse();
        $("#logsList").innerHTML = evs.map(function (ev) {
          var who = ev.actor || (ev.deviceId ? "device " + ev.deviceId : "");
          return esc(new Date(ev.at).toISOString().slice(0, 19).replace("T", " ")) + " " + String(ev.event).toUpperCase() + (who ? " " + esc(String(who)) : "") + (ev.ip ? " ip=" + esc(String(ev.ip)) : "") + (ev.meta ? " " + esc(JSON.stringify(ev.meta)) : "");
        }).join("\n") || "(empty)";
        $("#logsStats").textContent = String(a.events.length) + " audited events (login, pairing, grants, scopes, restores)";
        return;
      }
      var r = await OH.rpc("logs.tail", { limit: 200, ...(S.logsQ ? { q: S.logsQ } : {}), ...(S.logsLevel ? { level: S.logsLevel } : {}) });
      $("#logsList").innerHTML = r.entries.map(function (e) { return esc(new Date(e.ts).toISOString().slice(0, 19).replace("T", " ")) + " " + e.level.toUpperCase() + " [" + e.module + "] " + e.msg + (e.meta ? " " + JSON.stringify(e.meta) : "") }).join("\n") || "(empty)";
      var st = await OH.rpc("logs.stats", undefined);
      $("#logsStats").textContent = st.errors24h + " errors \u00b7 " + st.warns24h + " warnings (24h)" + (st.lastError ? " \u00b7 last: " + st.lastError.module + ": " + String(st.lastError.msg).slice(0, 90) : "") + " \u00b7 " + st.files + " log files";
    } catch (e) { $("#logsList").textContent = "error: " + e.message }
  };
  $("#logsGo").onclick = function () { S.logsQ = $("#logsQ").value; S.logsLevel = $("#logsLevel").value; draw() };
  $("#logsAuditBtn").onclick = function () { S.logsSrc = (S.logsSrc === "audit") ? "log" : "audit"; S.logsQ = $("#logsQ").value; loadLogs(); };
  $("#logsQ").onkeydown = function (ev) { if (ev.key === "Enter") { $("#logsGo").click() } };
  $("#logsResolve").onclick = async function () {
    $("#logsOut").textContent = "analyzing with the model (up to ~1 min)...";
    try { var r = await OH.rpc("logs.resolve", { q: S.logsQ || undefined, level: S.logsLevel || "warn" }); $("#logsOut").textContent = ""; toast("analysis done"); S.logsAnalysis = r.analysis; showLogsAnalysis(); } catch (e) { $("#logsOut").textContent = "error: " + e.message }
  };
  draw();
}
function showLogsAnalysis() {
  var old = document.querySelector("#logsAnalysis"); if (old) old.remove();
  var d = document.createElement("div"); d.id = "logsAnalysis"; d.className = "card"; d.style.marginTop = "10px";
  d.innerHTML = "<h3>Model analysis</h3><div class='md'>" + md(S.logsAnalysis || "") + "</div>";
  var host = $("#v-logs"); if (host) host.appendChild(d);
}
function showView(name) {
    S.view = name;
    $$(".nav button").forEach(function (b) { b.classList.toggle("on", b.dataset.view === name) });
    $$(".view").forEach(function (v) { v.classList.toggle("on", v.id === "v-" + name) });
    $("#viewTitle").textContent = name.charAt(0).toUpperCase() + name.slice(1);
    document.querySelector("#sidebar").classList.remove("open");
    if (views[name]) views[name]();
  }
  function bubble(role, html, extra) {
    var d = document.createElement("div");
    d.className = "bubble " + role;
    if (extra && extra.mline) { var m = document.createElement("div"); m.className = "meta"; m.innerHTML = extra.mline; d.appendChild(m) }
    var b = document.createElement("div"); b.className = "md"; b.innerHTML = html; d.appendChild(b);
    return d;
  }
  var PAGE = 60;
  var chatEarliest = 0;
  var chatLoadingEarlier = false;
  function stepLine(st) {
    var label;
    if (st.tool === "exec" && st.args && st.args.command) label = "exec " + String(st.args.command).split("\n")[0].slice(0, 90);
    else if ((st.tool === "read_file" || st.tool === "write_file") && st.args && st.args.path) label = st.tool + " " + st.args.path;
    else if (st.args && st.args.command) label = st.tool + " " + String(st.args.command).slice(0, 90);
    else label = st.tool;
    return '<div class="stepline" title="' + esc(JSON.stringify(st.args || {})) + '"><span class="stdot"></span>' + esc(label) + "</div>";
  }
  function stepsHost(e) {
    var list = (e.steps && e.steps.length) ? e.steps : (e.tools ? e.tools.map(function (t) { return { tool: t, args: {} }; }) : null);
    if (!list || !list.length) return "";
    // UI-BC07 (REV-G-001-97 §5): a one-line HUMAN summary above; the
    // technical detail (tool steps, raw outputs) stays COLLAPSED BY DEFAULT
    // under "▸ Dettagli tecnici" (expandable on demand, never open by default).
    var human = '<div class="humanline">Ho usato ' + list.length + " passaggio" + (list.length > 1 ? "ni" : "") + " tecnici per questa risposta.</div>";
    return human + '<details class="steps"><summary>▸ Dettagli tecnici</summary><div class=\'stepsbody\'>' + list.map(stepLine).join("") + "</div></details>";
  }
  function fileCard(f, badge) {
    if (!f || !f.path) return "";
    var tk = encodeURIComponent(window.OH.getToken() || "");
    var url = f.url + "&token=" + tk;
    var dl = url + "&download=1";
    var size = f.size > 1048576 ? (f.size / 1048576).toFixed(1) + " MB" : f.size > 1024 ? Math.round(f.size / 1024) + " KB" : f.size + " B";
    var inner = "";
    if (f.kind === "audio") inner = '<audio controls preload="metadata" src="' + url + '"></audio>';
    else if (f.kind === "image") inner = '<a href="' + url + '" target="_blank"><img class="fileimg" src="' + url + '" alt="' + esc(f.name) + '"></a>';
    else if (f.kind === "text") inner = '<a class="filelink" href="' + url + '" target="_blank">' + esc(f.name) + '</a>';
    else inner = '<a class="filelink" href="' + dl + '">' + esc(f.name) + '</a>';
    return '<div class="filecard"><div class="fch">' + (badge ? '<span class="tag">' + esc(badge) + '</span> ' : '') + '<span class="fcname">' + esc(f.title || f.name) + '</span><span class="dim" style="font-size:11px">' + esc(f.kind) + ' · ' + size + '</span></div>' + inner + '<div class="fcact"><a class="ghost" href="' + dl + '">Scarica</a> <a class="ghost" href="' + url + '" target="_blank">Apri</a></div></div>';
  }

  // UI-C-BC06 (P1): ONE public representation shared by the LIVE path and
  // the HISTORY path (the pre-/post-refresh equivalence). The "JSON cage":
  // an entry whose text arrives as the STRICT envelope {"role":...,"text":
  // ...} is unwrapped ONLY for that exact envelope (role user/assistant,
  // string text, no OTHER keys) — any other JSON stands VERBATIM (content
  // is NEVER dropped) and internal payloads / reserved instructions /
  // private reasoning are NEVER rendered by this function.
  function publicTextOf(e) {
    var t = (e && typeof e.text === "string") ? e.text : "";
    var s = t.trim();
    if (s.length > 1 && s.charAt(0) === "{" && s.charAt(s.length - 1) === "}") {
      try {
        var o = JSON.parse(s);
        if (o && typeof o === "object" && !Array.isArray(o) && typeof o.text === "string"
          && (o.role === "user" || o.role === "assistant")) {
          var keys = Object.keys(o);
          if (keys.length === 2 && keys.indexOf("role") >= 0 && keys.indexOf("text") >= 0) return o.text;
        }
      } catch (err) { /* not valid JSON => the text stands verbatim */ }
    }
    return t;
  }
  window.publicTextOf = publicTextOf;
  // UI-C-BC06: the personal ALLOW-LIST projection — the client renders
  // ONLY the fields the server allow-list carries (id/seq/ts/role/text);
  // ANY other field that arrives on a personal item is NEVER rendered
  // (defensive: internal payloads / reserved instructions / private
  // reasoning stay OUT of the personal surface).
  function personalPublicEntry(e) {
    return {
      seq: (e && e.seq) || 0,
      ts: (e && e.ts) || 0,
      role: (e && (e.role === "user" || e.role === "assistant")) ? e.role : "assistant",
      text: publicTextOf(e),
    };
  }
  window.personalPublicEntry = personalPublicEntry;

  function bubbleFor(e) {
    var tools = (e.tools || []).map(function (t) { return '<span class="badge">' + esc(t) + "</span>" }).join("");
    var pt = publicTextOf(e);
    var bbl = bubble(e.role, md(pt), { mline: "<span>" + fmtT(e.ts) + "</span>" + tools });
    var sh = stepsHost(e);
    if (sh) { var d = document.createElement("div"); d.innerHTML = sh; bbl.insertBefore(d.firstChild, bbl.querySelector(".md")); }
    if (e.files && e.files.length) { var fh = document.createElement("div"); fh.innerHTML = e.files.map(fileCard).join(""); var mdel = bbl.querySelector(".md"); if (mdel && mdel.nextSibling) bbl.insertBefore(fh, mdel.nextSibling); else bbl.appendChild(fh); }
    if (e.reasoning) {
      var thk = document.createElement("details"); thk.className = "think";
      thk.innerHTML = "<summary>Thoughts</summary><pre>" + esc(e.reasoning) + "</pre>";
      bbl.insertBefore(thk, bbl.querySelector(".md"));
    }
    if (e.role === "assistant") {
      var mh = bbl.querySelector(".meta");
      if (mh) { addPlay(mh, pt); addCopy(mh, pt); addRegen(mh); }
    }
    return bbl;
  }
  // UI-BC07: the empty-state placeholder carries a stable class so it is
  // REMOVED the moment the conversation gets messages (the old "(no messages
  // yet)" bubble used to linger above the first exchange).
  function clearEmptyState() {
    var log = $("#chatLog");
    if (!log) return;
    var es = log.querySelector(".bubble.emptychat");
    if (es) es.remove();
  }
  function addEarlierBtn() {
    if (!chatEarliest || $("#chatEarlier")) return;
    var b = document.createElement("button");
    b.id = "chatEarlier"; b.className = "ghost"; b.textContent = "Carica i messaggi precedenti";
    b.onclick = loadEarlier;
    $("#chatLog").insertBefore(b, $("#chatLog").firstChild);
  }
  async function loadEarlier() {
    if (!chatEarliest || chatLoadingEarlier) return;
    chatLoadingEarlier = true;
    var log = $("#chatLog");
    var b1 = $("#chatEarlier"); if (b1) b1.textContent = "caricamento…";
    var prevScroll = log.scrollHeight - log.scrollTop;
    try {
      var h = await rpc("chat.history", { sessionId: S.session, limit: PAGE, since: chatEarliest });
      if (h && h.length) {
        var frag = document.createDocumentFragment();
        for (var i = 0; i < h.length; i++) frag.appendChild(bubbleFor(h[i]));
        log.insertBefore(frag, log.firstChild);
        chatEarliest = h.length >= PAGE ? h[0].seq : 0;
      } else chatEarliest = 0;
    } catch (e) { toast(String(e), "err"); }
    var b2 = $("#chatEarlier");
    if (chatEarliest) { if (b2) b2.textContent = "Carica i messaggi precedenti"; }
    else if (b2) b2.remove();
    log.scrollTop = log.scrollHeight - prevScroll;
    chatLoadingEarlier = false;
  }
  function renderChatHead() {
    var el = document.querySelector("#chatHead"); if (!el) return;
    var ss = (S.sessions || []).filter(function (x) { return !x.archived; });
    var core = ss.filter(function (x) { return x.kind === "core"; })[0] || ss[0];
    var dots = ss.filter(function (x) { return x.kind === "dot"; });
    var h = "<span class='chname'></span>";
    el.innerHTML = h;
    var nm = el.querySelector(".chname");
    if (nm) nm.textContent = core ? String(core.title || "OI") : "OI";
    if (dots.length) {
      var dd = document.createElement("span");
      dd.className = "chdots";
      dd.textContent = "assistenti dedicati: " + dots.length;
      dd.title = "sessioni di lavoro dedicate (dots). OI può crearle e gestirle.";
      el.appendChild(dd);
    }
  }
  // UI-C-BC07 (P0): the honest status of the personal mode — the
  // INDETERMINATE/UNAVAILABLE states are VISIBLE (a bar with the explicit
  // reconnection); "governed"/"legacy" add NO chrome (the baseline stands
  // unchanged).
  function renderGovStatus() {
    var host = document.getElementById("v-chat");
    if (!host) return;
    var bar = document.getElementById("govStatusBar");
    var st = S.govState;
    if (st === "governed" || st === "legacy") { if (bar) bar.remove(); return; }
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "govStatusBar";
      bar.className = "govbar";
      var head = document.getElementById("chatHead");
      if (head && head.nextSibling) host.insertBefore(bar, head.nextSibling);
      else host.appendChild(bar);
    }
    bar.innerHTML = st === "unavailable"
      ? '<span class="govbar-txt">Modalità personale governata non attiva su questo host: invio personale sospeso. <a href="#" class="govRetry">Riconnetti</a></span>'
      : '<span class="govbar-txt">Stato della modalità personale non verificato: invio personale sospeso — riconnessione in corso. <a href="#" class="govRetry">Riconnetti</a></span>';
    var rt = bar.querySelector(".govRetry");
    if (rt) rt.onclick = function (ev) { ev.preventDefault(); window.OH.reconnect(); };
  }
  window.renderGovStatus = renderGovStatus;

  // UI-C-BC03 (gated): the authorized personal history — the forward
  // canonical pagination (the context-bound cursor; deterministic). The
  // session identifier is NEVER a client parameter: the RUNTIME resolves
  // the caller's OWN governed personal session from the authenticated
  // context. Bounded page count (the UX cap).
  var PERSONAL_PAGE_CAP = 100;
  async function loadPersonalChatLog(log) {
    var cursor = null;
    var loaded = [];
    for (var i = 0; i < PERSONAL_PAGE_CAP; i++) {
      var params = { limit: PAGE };
      if (cursor) params.cursor = cursor;
      var r = await rpc("chat.personal.history", params);
      var items = (r && r.items) || [];
      // UI-C-BC06: the SAME public representation as the live path — the
      // allow-list projection + the envelope unwrap (the pre-/post-refresh
      // equivalence; internal fields NEVER rendered).
      for (var j = 0; j < items.length; j++) { var pub = personalPublicEntry(items[j]); log.appendChild(bubbleFor(pub)); loaded.push(pub); }
      if (!r || !r.hasMore || !r.nextCursor) break;
      cursor = r.nextCursor;
    }
    if (!loaded.length) {
      // UI-BC07: genuinely empty personal conversation only; class-tagged
      // so the first real message removes it.
      var eb = bubble("assistant", '<p class="dim">Ancora nessun messaggio nella conversazione personale. Scrivi pure: sono qui.</p>');
      eb.classList.add("emptychat");
      log.appendChild(eb);
    } else {
      clearEmptyState();
      fillHist(loaded);
    }
  }
  async function openChat(sessionId) {
    S.session = sessionId;
    // UI-C-BC01-R1 (gated): in the governed composition the DEFAULT chat
    // view IS the governed personal conversation — the session identifier
    // is resolved by the RUNTIME (the governed payload carries NO sessionId;
    // the frontend NEVER selects "main" as the personal session). Any OTHER
    // session opened explicitly keeps its OWN explicitly supported legacy
    // surface (byte-identical baseline). Gate ABSENT => S.governed stays
    // false => personalView stays false => the legacy path stands
    // verbatim.
    S.personalView = Boolean(S.governed) && String(sessionId) === "main";
    // UI-C-BC07 (P0): the INDETERMINATE/UNAVAILABLE state on the DEFAULT
    // view => the honest SUSPENDED state (NEVER the unintended legacy
    // "main" path; the reconnection is explicit + automatic). The
    // "governed"/"legacy" states stand exactly as before (the baseline).
    if (!S.personalView && String(sessionId) === "main" && S.govState !== "governed" && S.govState !== "legacy") {
      renderChatHead();
      renderMiniSessions();
      chatEarliest = 0;
      var logS = $("#chatLog"); logS.innerHTML = "";
      var sb = bubble("assistant", '<p class="dim">Stato della conversazione personale non verificato: invio personale sospeso in attesa di riconnessione. <a href="#" class="govRetry">Riconnetti</a></p>');
      sb.classList.add("gavsuspended");
      logS.appendChild(sb);
      var rt = sb.querySelector(".govRetry");
      if (rt) rt.onclick = function (ev) { ev.preventDefault(); window.OH.reconnect(); };
      renderGovStatus();
      return;
    }
    renderChatHead();
    renderMiniSessions();
    chatEarliest = 0;
    var log = $("#chatLog"); log.innerHTML = "";
    if (S.personalView) {
      try {
        await loadPersonalChatLog(log);
        log.scrollTop = log.scrollHeight;
      } catch (e) { toast("history: " + e, "err") }
      return;
    }
    try {
      var h = await rpc("chat.history", { sessionId: sessionId, limit: PAGE });
      if (!h || !h.length) {
        // UI-BC07: genuinely empty conversation only; class-tagged so the
        // first real message removes it.
        var eb = bubble("assistant", '<p class="dim">Ancora nessun messaggio in questa conversazione. Scrivi pure: sono qui.</p>');
        eb.classList.add("emptychat");
        log.appendChild(eb);
      } else {
        clearEmptyState();
        if (h.length >= PAGE) chatEarliest = h[0].seq;
        for (var i = 0; i < h.length; i++) log.appendChild(bubbleFor(h[i]));
        fillHist(h);
      }
      if (chatEarliest) addEarlierBtn();
      log.scrollTop = log.scrollHeight;
    } catch (e) { toast("history: " + e, "err") }
  }
  var SLASH = [
    ["help", "list commands"],
    ["new", "start a new session"],
    ["rename <t>", "rename current session"],
    ["thinking <l>", "effort: none|minimal|low|medium|high|xhigh|max"],
    ["models", "show configured models"],
    ["memory <q>", "search durable memory"],
    ["export", "scarica la sessione in markdown"],
    ["pin", "pin this session"],
    ["archive", "hide this session from the list"],
    ["unarchive", "restore an archived session"],
    ["stop", "stop generation"]
  ];
  var slashEls = { menu: null };
  var slashList = [], slashSel = 0;
  function slashInfo(html) { $("#chatLog").appendChild(bubble("assistant", html, { mline: "<span>system</span>" })); var lg = $("#chatLog"); lg.scrollTop = lg.scrollHeight }
  function slashMenuEl() {
    if (!slashEls.menu) { var d = document.createElement("div"); d.className = "slashmenu"; var c = $(".composer"); if (!c) return null; c.appendChild(d); slashEls.menu = d }
    return slashEls.menu
  }
  function slashHide() { var m = slashMenuEl(); if (m) m.style.display = "none" }
  function slashOpen() { var m = slashMenuEl(); return !!m && m.style.display === "block" && slashList.length > 0 }
  function slashRefresh() { var m = slashEls.menu; if (!m) return; $$("div", m).forEach(function (r, i) { r.className = i === slashSel ? "sel" : "" }) }
  function slashMove(d) { if (!slashList.length) return; slashSel = Math.max(0, Math.min(slashList.length - 1, slashSel + d)); slashRefresh() }
  function slashPick(el) { el.value = "/" + slashList[slashSel] + " "; slashHide(); el.focus() }
  function slashCheck(el) {
    var m = slashMenuEl(); if (!m) return;
    var v = el.value;
    if (v.charAt(0) === "/" && !/\s/.test(v)) {
      slashList = SLASH.filter(function (c) { return c[0].indexOf(v.slice(1)) === 0 }).map(function (c) { return c[0] });
      if (!slashList.length) { slashHide(); return }
      slashSel = 0;
      m.innerHTML = slashList.map(function (n, i) {
        var d = SLASH.filter(function (c) { return c[0] === n })[0][1];
        return "<div class='" + (i === slashSel ? "sel" : "") + "' data-scmd='" + n + "'>/" + n + " <span class='dim'>" + d + "</span></div>"
      }).join("");
      $$("div", m).forEach(function (r) { r.onclick = function () { var inp = $("#chatInput"); inp.value = "/" + r.dataset.scmd + " "; slashHide(); inp.focus() } });
      m.style.display = "block";
    } else slashHide();
  }
  async function slashRun(msg, input) {
    var m = msg.match(/^\/([a-zA-Z]+)(?:\s+([\s\S]*))?$/);
    var cmd = m ? m[1].toLowerCase() : "";
    var arg = m && m[2] ? m[2].trim() : "";
    input.value = ""; input.style.height = "auto"; slashHide();
    if (cmd === "help") { slashInfo("<b>slash commands</b><br>" + SLASH.map(function (c) { return "/<b>" + c[0] + "</b> <span class='dim'>" + c[1] + "</span>" }).join("<br>")); return true }
    if (cmd === "new") { var s = await rpc("sessions.create", { title: "chat " + fmtT(Date.now()) }); await loadSessionsCount(); await openChat(s.id); showView("chat"); slashInfo("started session " + esc(String(s.id).slice(0, 8))); return true }
    if (cmd === "rename") { if (!arg) { slashInfo("usage: /rename &lt;title&gt;"); return true } await rpc("sessions.rename", { id: S.session, title: arg }); await loadSessionsCount(); slashInfo("renamed session to <b>" + esc(arg) + "</b>"); return true }
    if (cmd === "thinking") { var lv = arg.toLowerCase(); var sel = $("#effortSel"); var defProvId = (S.settings && S.settings.default) ? S.settings.default.providerId : null; var useList = defProvId ? (effortCache[defProvId] || S_EFFORTS) : S_EFFORTS; var useLabs = useList.map(function (v) { return defProvId ? levelLabelFor(defProvId, v) : v }); if (useList.indexOf(lv) < 0 || !sel) { slashInfo("usage: /thinking " + useLabs.join("|")); return true } sel.value = lv; var lvLab = defProvId ? levelLabelFor(defProvId, lv) : lv; toast("thinking: " + lvLab, "ok"); slashInfo("effort set to <b>" + lvLab + "</b>"); slashInfo("effort set to <b>" + lv + "</b>"); return true }    if (cmd === "models") { var st = await rpc("settings.get", {}); var lines = []; (st.providers || []).forEach(function (p) { (p.models || []).forEach(function (mod) { lines.push(mod.id === ((st.default || {}).modelId) ? "<b>" + esc(mod.id) + "</b> (" + esc(p.id) + ")" : esc(mod.id) + " <span class='dim'>" + esc(p.id) + "</span>") }) }); slashInfo(lines.length ? lines.join("<br>") : "no models configured"); return true }
    if (cmd === "memory") { if (!arg) { slashInfo("usage: /memory &lt;query&gt;"); return true } var hits = (await rpc("memory.search", { query: arg, limit: 8 })) || []; var out = hits.map(function (h) { var t = (h.memory && h.memory.text) || h.text || ""; return "· " + esc(String(t).slice(0, 160)) }).join("<br>"); slashInfo(hits.length ? out : "no memory matches <i>" + esc(arg) + "</i>"); return true }
    if (cmd === "export") { var a = document.createElement("a"); a.href = "/sessions/export?session=" + encodeURIComponent(S.session) + "&token=" + encodeURIComponent(window.OH.getToken()); a.download = S.session + ".md"; document.body.appendChild(a); a.click(); a.remove(); slashInfo("scarico " + esc(String(S.session)) + ".md"); return true }
    if (cmd === "pin") { var cur = ((S.sessions.filter(function (x) { return x.id === S.session })[0] || {})).pinned; await rpc("sessions.pin", { id: S.session, pinned: !cur }); await loadSessionsCount(); slashInfo(cur ? "unpinned" : "pinned session"); return true }
    if (cmd === "archive" || cmd === "unarchive") {
      var on = cmd === "archive";
      var o = await rpc("sessions.archive", { id: S.session, archived: on });
      if (!o || !o.ok) { slashInfo("unknown session"); return true }
      await loadSessionsCount();
      slashInfo(on ? "session archived — open it again from the Sessions view with the archived filter on, or run <b>/unarchive</b>" : "session restored");
      if (on) await openChat(S.session);
      return true
    }
    if (cmd === "stop") { stopChat(); slashInfo("stop requested"); return true }
    return false
  }
  var sending = false;
  var hist = [], histIdx = -1, histDraft = "";
  function fillHist(h) { hist = []; histIdx = -1; for (var i = 0; i < h.length; i++) { if (h[i].role === "user" && h[i].text) hist.push(h[i].text) } if (hist.length > 200) hist = hist.slice(-200) }
  async function sendChat() {
    var input = $("#chatInput");
    var msg = input.value.trim();
    if (!msg || sending) return;
    // UI-C-BC07 (P0): the personal send is SUSPENDED while the governed
    // state is INDETERMINATE/UNAVAILABLE (NEVER an unintended fallback to
    // the legacy "main" path; the honest suspension + the reconnection are
    // explicit). The "legacy" state (gate ABSENT) stands byte-identical.
    if (String(S.session) === "main" && S.govState !== "governed" && S.govState !== "legacy") {
      toast("invio sospeso: stato della conversazione personale non verificato — riconnessione in corso", "err");
      return;
    }
    if (msg.charAt(0) === "/" && /^\/[a-zA-Z]+(\s|$)/.test(msg)) {
      try { var handled = await slashRun(msg, input) } catch (err) { toast(String(err), "err"); return }
      if (handled) { if (!hist.length || hist[hist.length - 1] !== msg) hist.push(msg); histIdx = -1; return }
    }
    if (!hist.length || hist[hist.length - 1] !== msg) hist.push(msg);
    if (hist.length > 200) hist = hist.slice(-200);
    histIdx = -1; histDraft = "";
    sending = true; var sb = $("#sendBtn"); sb.classList.add("stop"); sb.innerHTML = "&#9632;"; sb.title = "ferma la generazione"; sb.disabled = false;
    input.value = ""; input.style.height = "auto";
    clearEmptyState();
    $("#chatLog").appendChild(bubble("user", md(msg), { mline: "<span>tu</span>" }));
    var wait = bubble("assistant", '<span class="thinking"><i></i><i></i><i></i></span>', { mline: "<span></span>" });
    var thk = document.createElement("details"); thk.className = "think"; thk.open = true;
    thk.innerHTML = "<summary>Sto pensando…</summary><pre></pre>";
    wait.insertBefore(thk, wait.querySelector(".md"));
    $("#chatLog").appendChild(wait);
    $("#chatLog").scrollTop = $("#chatLog").scrollHeight;
    S.think = "";
    S.streaming = wait.querySelector(".md");
    S.streaming.dataset.buf = "";
    try {
      // UI-C-BC01-R1 (gated): the governed personal turn — the payload
      // carries governed:true and NO session identifier (the RUNTIME
      // resolves the caller's OWN governed personal session from the
      // authenticated context; the frontend NEVER selects "main", NEVER
      // searches the first core session, NEVER deduces the identity from
      // the session name). Gate ABSENT => the legacy payload stands
      // byte-identical (the explicitly supported legacy modes preserved).
      var sendParams = S.personalView
        ? { governed: true, message: msg, effort: $("#effortSel").value }
        : { sessionId: S.session, message: msg, effort: $("#effortSel").value };
      var r = await rpc("chat.send", sendParams);
      // UI-C-BC06 (P1): the SAME public representation as the history —
      // the live text and the post-refresh history are equivalent (the
      // JSON-envelope cage is unwrapped by the SAME function).
      var replyText = r && typeof r.text === "string" ? publicTextOf({ text: r.text }) : String(r || "");
      attachFinal(replyText);
    } catch (e) {
      if (S.streaming) S.streaming.innerHTML = '<span class="dim">errore: ' + esc(String(e)) + "</span>";
      toast(String(e), "err");
    }
    S.streaming = null; sending = false; var sb2 = $("#sendBtn"); sb2.classList.remove("stop"); sb2.innerHTML = "&#11014;"; sb2.title = "invia"; sb2.disabled = false;
    loadSessionsCount();
    $("#chatLog").scrollTop = $("#chatLog").scrollHeight;
  }
  function stopChat() {
    if (!sending) return;
    toast("fermo la generazione…");
    rpc("chat.abort", { sessionId: S.session }).catch(function () { });
  }
  function attachFinal(text) {
    if (!S.streaming) return;
    S.streaming.innerHTML = md(text);
    var parent = S.streaming.parentElement;
    var thk = parent && parent.querySelector("details.think");
    if (thk) { thk.open = false; thk.querySelector("summary").textContent = S.think ? "Ragionamento" : "Sto pensando…"; if (!S.think) thk.remove(); }
    var metaHost = parent && parent.querySelector(".meta");
    if (metaHost) { addPlay(metaHost, text); addCopy(metaHost, text); addRegen(metaHost); }
    if (V.autoSpeak) speakText(text);
  }
  function addCopy(metaHost, text) {
    var b = document.createElement("button");
    b.className = "ghost"; b.textContent = "Copia"; b.style.cssText = "margin-left:6px;padding:1px 7px;font-size:11px";
    b.onclick = function () {
      var ok = copyText(text);
      if (ok) { b.textContent = "Copiato"; setTimeout(function () { b.textContent = "Copia" }, 1500) } else toast("copia non riuscita", "err")
    };
    metaHost.appendChild(b);
  }
  function addRegen(metaHost) {
    // UI-C-BC01-R1 (gated): the governed personal view has NO client-side
    // session identifier — the regenerate act would target the WRONG
    // session (the ordinary surface does NOT offer it there; the governed
    // discipline governs the personal conversation).
    if (S.personalView) return;
    var b = document.createElement("button");
    b.className = "ghost"; b.textContent = "Rigenera"; b.title = "rigenera questa risposta";
    b.style.cssText = "margin-left:6px;padding:1px 7px;font-size:11px";
    b.onclick = function () { regenerate(); };
    metaHost.appendChild(b);
  }
  async function regenerate() {
    if (sending) return;
    sending = true;
    var sb = $("#sendBtn"); sb.classList.add("stop"); sb.innerHTML = "&#9632;"; sb.title = "stop generation";
    var log = $("#chatLog");
    var all = log.querySelectorAll(".bubble.assistant");
    var old = all.length ? all[all.length - 1] : null;  // that answer is dropped server-side; drop it in the view too
    if (old) old.remove();
    var wait = bubble("assistant", '<span class="thinking"><i></i><i></i><i></i></span>', { mline: "<span></span>" });
    var thk = document.createElement("details"); thk.className = "think"; thk.open = true;
    thk.innerHTML = "<summary>Thinking...</summary><pre></pre>";
    wait.insertBefore(thk, wait.querySelector(".md"));
    log.appendChild(wait);
    log.scrollTop = log.scrollHeight;
    S.think = "";
    S.streaming = wait.querySelector(".md");
    S.streaming.dataset.buf = "";
    try {
      var r = await rpc("chat.regenerate", { sessionId: S.session, effort: $("#effortSel") ? $("#effortSel").value : undefined });
      if (S.streaming) {
        if (r && r.ok) attachFinal(r.text);
        else S.streaming.innerHTML = '<span class="dim">' + esc(r && r.reason ? r.reason : "nothing to regenerate") + "</span>";
      }
    } catch (e) {
      if (S.streaming) S.streaming.innerHTML = '<span class="dim">errore: ' + esc(String(e)) + "</span>";
      toast(String(e), "err");
    }
    S.streaming = null; sending = false;
    var sb2 = $("#sendBtn"); sb2.classList.remove("stop"); sb2.innerHTML = "&#11014;"; sb2.title = "invia"; sb2.disabled = false;
    loadSessionsCount();
    $("#chatLog").scrollTop = $("#chatLog").scrollHeight;
  }
  window.regenerate = regenerate;
  window.sendChat = sendChat;

  // ---- Realtime voice (Jarvis mode): persistent mic<->LFM3 relay, live captions ----
  var RT = { ws: null, ctx: null, stream: null, proc: null, play: null, playing: false, micOn: false, started: false, lastUser: "", lastBot: "" };
  function rtWsUrl() { return (location.protocol === "https:" ? "wss" : "ws") + "://" + location.host + "/voice?token=" + encodeURIComponent(window.OH.getToken()); }
  function rtLog(txt, cls) {
    var box = $("#rtTranscript"); if (!box) return;
    var d = document.createElement("div"); d.className = "rtline " + (cls || ""); d.innerHTML = txt;
    box.appendChild(d); box.scrollTop = box.scrollHeight;
  }
  function rtSetStatus(s) { var el = $("#rtStatus"); if (el) el.textContent = s; }
  function pcm16ToB64(samp) {
    var buf = new Int16Array(samp.length);
    for (var i = 0; i < samp.length; i++) buf[i] = Math.max(-1, Math.min(1, samp[i])) * 32767;
    return window.btoa(String.fromCharCode.apply(null, Array.from(new Uint8Array(buf.buffer))));
  }
  function rtPlayB64(b64) {
    try {
      var bin = window.atob(b64); var n = bin.length / 2; var arr = new Int16Array(n);
      for (var i = 0; i < n; i++) arr[i] = bin.charCodeAt(i * 2) | (bin.charCodeAt(i * 2 + 1) << 8);
      var ac = RT.ctx || new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 24000 });
      if (!RT.ctx) RT.ctx = ac;
      var ab = ac.createBuffer(1, n, 24000); ab.getChannelData(0).set(Float32Array.from(arr, function (s) { return s / 32767 }));
      var src = ac.createBufferSource(); src.buffer = ab; src.connect(ac.destination);
      var t0 = RT.playAt && RT.playAt > ac.currentTime ? RT.playAt : ac.currentTime + 0.02;
      src.start(t0); RT.playAt = t0 + ab.duration; RT.playing = true;
      setTimeout(function () { if (!RT.ws) return }, 300);
      src.onended = function () { if (RT.playAt <= ac.currentTime + 0.05) RT.playing = false; };
    } catch (e) { }
  }
  async function rtStart() {
    if (RT.ws) return;
    rtSetStatus("connecting…");
    try {
      RT.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      var micCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 16000 });
      RT.micCtx = micCtx;
      var src = micCtx.createMediaStreamSource(RT.stream);
      RT.proc = micCtx.createScriptProcessor(1600, 1, 1);
      RT.proc.onaudioprocess = function (e) {
        if (RT.ws && RT.ws.readyState === 1 && RT.micOn) {
          RT.ws.send(JSON.stringify({ type: "input_audio_buffer.append", audio: pcm16ToB64(e.inputBuffer.getChannelData(0)) }));
        }
      };
      src.connect(RT.proc); RT.proc.connect(micCtx.destination);
    } catch (e) { rtSetStatus("mic unavailable: " + (e.message || e)); return; }
    var ws = new WebSocket(rtWsUrl()); RT.ws = ws; ws.binaryType = "arraybuffer";
    ws.onopen = function () {
      ws.send(JSON.stringify({ type: "session.update", session: { modalities: ["text", "audio"], input_audio_format: "pcm16", output_audio_format: "pcm16", turn_detection: { type: "server_vad" } } }));
      RT.micOn = true; RT.started = true;
      rtSetStatus("live — speak");
      var mb = $("#rtMicBtn"); if (mb) { mb.classList.add("on"); mb.textContent = "Mic: ON" }
      var st = $("#rtStartBtn"); if (st) st.textContent = "Stop";
      rtLog("<span class='dim'>— session open —</span>", "");
    };
    ws.onmessage = function (ev) {
      var m; try { m = JSON.parse(typeof ev.data === "string" ? ev.data : ""); } catch (e) { return }
      if (m.type === "response.audio.delta") { rtPlayB64(m.delta); if (!RT.lastBot) RT.lastBot = " "; }
      else if (m.type === "response.output_audio.done") { RT.playing = false; if (RT.lastBot) { rtLog("🤖 " + esc(RT.lastBot.trim()), "bot"); RT.lastBot = ""; } }
      else if (m.type === "response.audio_transcript.delta") { RT.lastBot += m.delta || ""; }
      else if (m.type === "response.audio_transcript.done") { if (m.transcript) { RT.lastBot = m.transcript } }
      else if (m.type === "conversation.item.input_audio_transcription.completed" && m.transcript) { RT.lastBot = ""; rtLog("🧑 " + esc(m.transcript.trim()), "user"); }
      else if (m.type === "response.output_item.added" && m.item && m.item.type === "message") { }
      else if (m.type === "input_audio_buffer.speech_started") { rtSetStatus("listening…"); RT.playing = false; }
      else if (m.type === "input_audio_buffer.speech_stopped") { rtSetStatus("live — speak"); }
      else if (m.type === "error") { rtSetStatus("server: " + ((m.error && m.error.message) || "error")); }
    };
    ws.onclose = function () {
      rtStopTracks(true);
      RT.ws = null; rtSetStatus("closed");
      var mb2 = $("#rtMicBtn"); if (mb2) mb2.classList.remove("on");
      var st2 = $("#rtStartBtn"); if (st2) st2.textContent = "Start";
    };
    ws.onerror = function () { };
  }
  function rtStopTracks(keepStatus) {
    try { if (RT.proc) RT.proc.disconnect(); } catch (e) { }
    try { if (RT.stream) RT.stream.getTracks().forEach(function (t) { t.stop() }); } catch (e) { }
    try { if (RT.micCtx) RT.micCtx.close(); } catch (e) { }
    RT.proc = null; RT.stream = null; RT.micCtx = null;
    if (!keepStatus) rtSetStatus("stopped");
  }
  function rtStop() {
    if (RT.ws) { try { RT.ws.close(); } catch (e) { } }
    rtStopTracks(false);
    RT.micOn = false;
    var mb = $("#rtMicBtn"); if (mb) { mb.classList.remove("on"); mb.textContent = "Mic: OFF" }
    var st = $("#rtStartBtn"); if (st) st.textContent = "Start";
  }
  function loadRealtime() {
    var host = $("#v-realtime");
    if (!host || host.dataset.built === "1") { return }
    host.dataset.built = "1";
    host.innerHTML = "<h2 class='sec'>Realtime</h2>" +
      "<div class='card' style='margin-bottom:10px'>" +
      "<div class='row' style='align-items:center'>" +
      "<button class='ghost' id='rtStartBtn'>Start</button>" +
      "<button class='ghost' id='rtMicBtn' disabled>Mic: OFF</button>" +
      "<button class='ghost' id='rtStopBtn'>Stop</button>" +
      "<span id='rtStatus' class='dim'>offline</span>" +
      "<span style='flex:1'></span>" +
      "<label style='display:flex;gap:6px;align-items:center'><input id='rtSaveChat' type='checkbox'>save transcript to chat</label>" +
      "</div>" +
      "<div class='dim' style='margin-top:6px'>Direct speech conversation through the LFM3 realtime server (server-side VAD — just talk). While live, the gateway stays supervisable from the other tabs; mic mutes without stopping the session.</div></div>" +
      "<div class='card'><h3 style='margin:0 0 8px'>Conversation</h3><div id='rtTranscript' style='max-height:48vh;overflow:auto;font-size:14px;line-height:1.55'></div>" +
      "<div class='row' style='margin-top:8px'><button class='ghost' id='rtToChat'>Send transcript to chat</button></div></div>";
    $("#rtStartBtn").addEventListener("click", function () { if (RT.ws) rtStop(); else rtStart(); });
    $("#rtStopBtn").addEventListener("click", function () { rtStop(); });
    $("#rtMicBtn").addEventListener("click", function () {
      if (!RT.ws) return;
      RT.micOn = !RT.micOn;
      var mb = $("#rtMicBtn"); mb.classList.toggle("on", RT.micOn); mb.textContent = "Mic: " + (RT.micOn ? "ON" : "OFF");
      rtSetStatus(RT.micOn ? "live — speak" : "live — mic muted");
    });
    $("#rtToChat").addEventListener("click", function () {
      var lines = [...host.querySelectorAll(".rtline")].map(function (x) { return x.textContent });
      var txt = lines.join("\n").trim();
      if (!txt || txt.indexOf("session open") === 0) { toast("nothing to send yet", ""); return }
      var inp = null;
      rpc("chat.send", { sessionId: S.session || "main", message: "[realtime transcript]\n" + txt }).then(function (r) { toast("saved to chat " + (S.session || "main"), "ok"); }).catch(function (e) { toast(String(e), "err") });
    });
    if (RT.ws) { rtSetStatus("live"); }
  }
  window.RT = RT;

  // ---- voice: dictation (mic -> LFM3 ASR) + TTS of replies ----
  var V = { autoSpeak: localStorage.getItem("oh.autospeak") === "1", audioCtx: null, chunks: null, proc: null, stream: null, recording: false };
  function toB64(bytes) { var bin = ""; var arr = new Uint8Array(bytes); for (var i = 0; i < arr.length; i += 8192) bin += String.fromCharCode.apply(null, arr.subarray(i, i + 8192)); return btoa(bin); }
  function encodeWav(samples, rate) {
    var buf = new ArrayBuffer(44 + samples.length * 2);
    var v = new DataView(buf);
    var wstr = function (o, s) { for (var i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)) };
    wstr(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); wstr(8, "WAVE"); wstr(12, "fmt ");
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true);
    v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    wstr(36, "data"); v.setUint32(40, samples.length * 2, true);
    var off = 44; for (var i = 0; i < samples.length; i++, off += 2) v.setInt16(off, Math.max(-1, Math.min(1, samples[i])) * 32767, true);
    return buf;
  }
  function speakText(text) {
    var t = String(text || "").trim();
    if (!t) return Promise.resolve();
    if (t.length > 1400) t = t.slice(0, 1400);
    return fetch("/api/voice/tts?text=" + encodeURIComponent(t) + "&token=" + encodeURIComponent(window.OH.getToken()), { cache: "no-store" })
      .then(function (res) { if (!res.ok) throw new Error("tts http " + res.status); return res.blob() })
      .then(function (blob) { var a = new Audio(URL.createObjectURL(blob)); a.play(); setTimeout(function () { URL.revokeObjectURL(a.src) }, 60000); return 1 });
  }
  // ---- voice mode (dsh-inspired): click mic -> record w/ waveform + timer -> transcribe ----
  var VM = { rec: false, chunks: [], ctx: null, stream: null, proc: null, t0: 0, raf: 0, phase: "idle", err: "", levels: [] };
  var VM_MAX_S = 60;
  function vmRender() {
    var host = $("#micBar");
    if (!host) return;
    if (VM.phase === "idle") { host.style.display = "none"; host.innerHTML = ""; return }
    host.style.display = "flex";
    var html = "";
    if (VM.phase === "recording") {
      var bars = ""; for (var i = 0; i < 24; i++) bars += "<i></i>";
      html = "<span class='phase'>listening\u2026</span><div class='wave'>" + bars + "</div><span class='timer' id='vmTimer'>0:00</span><button class='cancel' id='vmCancel'>esc</button><button class='stoprec' id='vmStop'>&#9632; stop</button>";
    } else if (VM.phase === "transcribing") {
      html = "<span class='transcribing'>transcribing\u2026</span>";
    } else if (VM.phase === "feedback") {
      html = "<span class='errline'>" + esc(VM.err || "") + "</span><button class='cancel' id='vmClose'>close</button>";
    }
    host.innerHTML = html;
    host.className = "micbar" + (VM.phase === "recording" ? " recording" : "");
    var st = $("#vmStop"); if (st) st.onclick = function () { vmFinish() };
    var ca = $("#vmCancel"); if (ca) ca.onclick = function () { vmCancel() };
    var cl = $("#vmClose"); if (cl) cl.onclick = function () { vmReset() };
    if (VM.phase === "recording") vmTick();
  }
  function vmTick() {
    var el = Math.floor((Date.now() - VM.t0) / 1000);
    var t = $("#vmTimer");
    if (t) t.textContent = Math.floor(el / 60) + ":" + String(el % 60).padStart(2, "0");
    var bars = document.querySelectorAll("#micBar .wave i");
    for (var i = 0; i < bars.length; i++) {
      var lvl = (VM.levels && VM.levels.length) ? VM.levels[i % VM.levels.length] : 0;
      bars[i].style.height = Math.max(3, Math.round(lvl * 22)) + "px";
    }
    if (VM.phase === "recording") {
      if (el >= VM_MAX_S) { vmFinish(); return }
      VM.raf = requestAnimationFrame(vmTick);
    }
  }
  async function vmStart() {
    if (VM.rec) return;
    try {
      VM.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e) { vmFeedback("mic unavailable: " + (e.message || e)); return }
    VM.ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 16000 });
    var src = VM.ctx.createMediaStreamSource(VM.stream);
    VM.proc = VM.ctx.createScriptProcessor(4096, 1, 1);
    VM.chunks = []; VM.levels = [];
    VM.proc.onaudioprocess = function (e) {
      var d = e.inputBuffer.getChannelData(0);
      VM.chunks.push(Float32Array.from(d));
      var s = 0; for (var i = 0; i < d.length; i += 16) s += d[i] * d[i];
      VM.levels.push(Math.min(1, Math.sqrt(s / (d.length / 16)) * 6));
      if (VM.levels.length > 24) VM.levels.shift();
    };
    src.connect(VM.proc); VM.proc.connect(VM.ctx.destination);
    VM.rec = true; VM.phase = "recording"; VM.t0 = Date.now();
    var mb = $("#micBtn"); if (mb) { mb.classList.add("rec"); mb.title = "stop dictation" }
    vmRender();
    document.addEventListener("keydown", vmKey);
    window.addEventListener("blur", vmBlur);
  }
  function vmKey(e) { if (e.key === "Escape" && VM.phase === "recording") { e.preventDefault(); vmCancel() } }
  function vmBlur() { if (VM.phase === "recording") vmCancel() }
  function vmDetach() {
    document.removeEventListener("keydown", vmKey);
    window.removeEventListener("blur", vmBlur);
    if (VM.raf) cancelAnimationFrame(VM.raf);
  }
  function vmCleanup() {
    try { if (VM.proc) VM.proc.disconnect() } catch (e) { }
    try { if (VM.stream) VM.stream.getTracks().forEach(function (t) { t.stop() }) } catch (e) { }
    try { if (VM.ctx) VM.ctx.close() } catch (e) { }
    VM.proc = null; VM.stream = null; VM.ctx = null; VM.rec = false;
  }
  function vmCancel() {
    vmDetach(); vmCleanup(); vmReset();
    toast("dictation cancelled", "");
  }
  async function vmFinish() {
    if (!VM.rec) return;
    vmDetach();
    var rate = VM.ctx ? VM.ctx.sampleRate : 16000;
    vmCleanup();
    var len = 0; for (var i = 0; i < VM.chunks.length; i++) len += VM.chunks[i].length;
    var mb = $("#micBtn"); if (mb) mb.classList.remove("rec");
    if (!len) { vmFeedback("no audio captured"); return }
    VM.phase = "transcribing"; vmRender();
    var pcm = new Float32Array(len); var off = 0;
    for (var j = 0; j < VM.chunks.length; j++) { pcm.set(VM.chunks[j], off); off += VM.chunks[j].length }
    try {
      var r = await rpc("voice.asr", { audio: toB64(encodeWav(pcm, rate)) });
      var txt = String(r.text || "").trim();
      VM.chunks = [];
      if (!txt) { vmFeedback("no speech recognized \u2014 try again"); return }
      var inp = $("#chatInput");
      inp.value = (inp.value ? inp.value + " " : "") + txt;
      inp.dispatchEvent(new Event("input"));
      inp.focus();
      vmReset();
      toast("dictation added to the message", "ok");
    } catch (e) { vmFeedback("transcription failed: " + (e.message || e)) }
  }
  function vmFeedback(msg) { VM.phase = "feedback"; VM.err = msg; vmRender() }
  function vmReset() {
    VM.phase = "idle"; VM.err = "";
    vmRender();
    var mb = $("#micBtn"); if (mb) { mb.classList.remove("rec"); mb.title = "dictate with voice" }
  }
  function micToggle() { if (VM.phase === "recording") { vmFinish(); return } vmStart() }
  function stopMic() { vmFinish() }
  function addPlay(metaHost, text) {
    var b = document.createElement("button");
    b.className = "ghost"; b.textContent = "Ascolta"; b.style.cssText = "margin-left:6px;padding:1px 7px;font-size:11px";
    b.onclick = function () { b.textContent = "…"; speakText(text).then(function () { b.textContent = "Ascolta" }).catch(function () { b.textContent = "Ascolta"; toast("sintesi vocale non riuscita", "err") }) };
    metaHost.appendChild(b);
  }
  function renderMiniSessions() {
    var host = $("#miniSessions");
    if (!host) return;
    var skip = {};
    S.minions.forEach(function (m) { if (m.sessionId) skip[m.sessionId] = 1 });
    var chatSessions = S.sessions.filter(function (s) { return !skip[s.id] && s.chat !== false && !s.archived });
    chatSessions.sort(function (a, b) { return ((b.lastActiveAt || b.createdAt) || 0) - ((a.lastActiveAt || a.createdAt) || 0) });
    chatSessions.sort(function (a, b) { return (a.kind === "core" ? -1 : 0) - (b.kind === "core" ? -1 : 0) });
    host.innerHTML = chatSessions.slice(0, 12).map(function (s) {
      return '<div class="srow ' + (s.id === S.session ? "on" : "") + '" data-open="' + esc(s.id) + '" title="' + esc(String(s.lastMessage || s.title || s.id)) + '">' + esc(s.title || s.id) + "</div>";
    }).join("") || '<div class="dim" style="padding:6px 8px">none yet</div>';
  }
  async function loadSessionsCount() {
    try { S.sessions = await rpc("sessions.list", { includeArchived: !!S.showArchived }) || [] } catch (e) { return }
    renderMiniSessions();
    renderChatHead();
    renderStatusFoot();
  }
  var S_EFFORTS = ["none","minimal","low","medium","high","xhigh","max"];
  var effortCache = {};
  // Provider effort levels (dsh-style): [{label, value}] configured in Settings > Providers.
  // Falls back to the model entry reasoningEfforts, then to the server probe, then S_EFFORTS.
  function providerLevels(providerId) {
    var p = ((S.settings || {}).providers || []).filter(function (x) { return x.id === providerId })[0];
    if (!p) return null;
    if (Array.isArray(p.levels) && p.levels.length) return p.levels;
    var m = (p.models || []).filter(function (x) { return x && x.id === p.modelId })[0];
    if (m && Array.isArray(m.reasoningEfforts) && m.reasoningEfforts.length) return m.reasoningEfforts.map(function (v) { return { label: v, value: v } });
    return null;
  }
  async function effortsFor(providerId) {
    var lv = providerLevels(providerId);
    if (lv) return lv.map(function (x) { return x.value });
    if (effortCache[providerId]) return effortCache[providerId];
    var prov = ((S.settings || {}).providers || []).filter(function (p) { return p.id === providerId })[0];
    var base = prov ? prov.baseUrl : null;
    if (!base) return S_EFFORTS;
    try {
      var r = await rpc("models.fetch", { baseUrl: base });
      var ev = (r && r.efforts && r.efforts.length) ? r.efforts : S_EFFORTS;
      effortCache[providerId] = ev;
      return ev;
    } catch (e) { return S_EFFORTS; }
  }
  function levelLabelFor(providerId, value) {
    var lv = providerLevels(providerId) || [];
    for (var i = 0; i < lv.length; i++) if (lv[i].value === value) return lv[i].label;
    return value;
  }
  function fillEffortSel(list, cur) {
    var es = $("#effortSel"); if (!es) return;
    var defProvId = (S.settings && S.settings.default) ? S.settings.default.providerId : null;
    es.innerHTML = list.map(function (e) {
      var lab = defProvId ? levelLabelFor(defProvId, e) : e;
      return "<option value=" + esc(e) + ">thinking: " + esc(lab) + "</option>";
    }).join("");
    if (list.indexOf(cur) >= 0) es.value = cur; else es.value = list[0];
  }
  function renderModelPill() {
    var el = $("#modelPill"); if (!el) return;
    var st = S.settings || {}; var def = st.default || {};
    var prov = (st.providers || []).filter(function (p) { return p.id === def.providerId })[0];
    el.textContent = (def.modelId ? String(def.modelId) : "no model") + (def.effort && def.effort !== "none" ? " \u00b7 thinking: " + levelLabelFor(def.providerId, def.effort) : "");
    el.title = (prov ? (prov.name || prov.id) + " / " : "") + "click Settings to change";
    var es = $("#effortSel");
    if (es && def.providerId) {
      effortsFor(def.providerId).then(function (ev) {
        // only fill if not already in sync
        if (es.value && ev.indexOf(es.value) >= 0) return;
        fillEffortSel(ev, def.effort || ev[0]);
      }).catch(function () {});
    }  }
  function renderStatusFoot() {
    var el = $("#statusFoot"); if (!el) return;
    var n = (S.sessions || []).length;
    fetch("/health").then(function (r) { return r.json() }).then(function (h) {
      el.textContent = "protocol " + (h.protocol ?? "?") + " \u00b7 " + n + " session" + (n === 1 ? "" : "s") + " \u00b7 pid " + h.pid + (h.others ? " \u00b7 \u26a0 " + h.others + " other instance" : "");
    }).catch(function () { el.textContent = n + " session" + (n === 1 ? "" : "s"); });
  }
  async function loadOverview() {
    var host = $("#v-overview");
    try {
      if (!S.settings) S.settings = await rpc("settings.get", {});
      var st = S.settings;
      var devs = await rpc("devices.list", {}) || [];
      S.minions = await rpc("agents.list", {}) || [];
      var sched = await rpc("schedule.list", {}) || [];
      var jobs = sched.filter(function (j) { return !j.disabled });
      var def = st.default || {};
      var prov = (st.providers || []).find(function (p) { return p.id === def.providerId });
      var running = S.minions.filter(function (m) { return m.status === "running" || m.status === "queued" || m.status === "waiting" });
      var nextJob = jobs.slice().sort(function (a, b) { return a.nextRunAt - b.nextRunAt })[0];
      host.innerHTML =
        '<h2 class="sec">Overview</h2>' +
        '<div class="cards">' +
        card("Model", prov ? esc(prov.name) : "not configured", esc(def.modelId || "-") + (def.effort && def.effort !== "none" ? " · thinking " + esc(def.effort) : ""), "settings") +
        card("Devices", String(devs.filter(function (d) { return d.connected }).length) + " online", esc(devs.map(function (d) { return d.name || d.id }).slice(0, 3).join(", ") || "only this gateway"), "devices") +
        card("Minions", running.length ? String(running.length) + " running" : "idle", "done: " + S.minions.filter(function (m) { return m.status === "done" }).length, "minions") +
        card("Schedule", jobs.length ? humanCadence(nextJob) : "no jobs", nextJob ? "next " + fmtDT(nextJob.nextRunAt) : "scheduler", "scheduler") +
        "</div>" +
        '<h2 class="sec">Recent activity</h2><div id="ovRecent"></div>';
      var mon = await rpc("monitor.status", {});
      var alerts = (await rpc("alerts.list", {})).filter(function (a) { return a.state === "firing" });
      var fireHtml = alerts.filter(function (a) { return !a.acked }).map(function (a) { return "<div class='alertrow'>🔥 <b>" + esc(a.name) + "</b> down — " + esc(a.detail) + " <span class='dim'>" + fmtAgo(a.at) + "</span> <button class='ghost' data-ack='" + esc(a.id) + "'>ack</button></div>" }).join("") || "<div class='dim'>no open alerts</div>";
      var svcRows = (mon.statuses || []).map(function (s) { return "<tr><td>" + (s.ok ? "🟢" : "🔴") + "</td><td>" + esc(s.name) + "</td><td class='dim'>" + esc(s.kind) + " · " + esc(s.url) + "</td><td>" + (s.latencyMs != null ? s.latencyMs + "ms" : "-") + "</td><td>" + (s.consecutiveFails > 1 ? s.consecutiveFails + " fails" : "ok") + "</td></tr>" }).join("") || "<tr><td colspan='5' class='dim'>no services probed yet</td></tr>";
      host.innerHTML +=
        "<h2 class='sec'>Alerts</h2>" + fireHtml +
        "<h2 class='sec'>Services" + (mon.lastCheckAt ? " <span class='dim' style='font-size:12px'>checked " + fmtAgo(mon.lastCheckAt) + "</span>" : "") + "</h2>" +
        "<table><tbody>" + svcRows + "</tbody></table>" +
        "<div class='row' style='margin-top:8px'><button class='ghost' id='monNow'>Re-check now</button> <button class='ghost' id='docNow'>Run doctor</button></div><div id='docOut'></div>";
      $("#monNow").onclick = async function () { $("#monNow").disabled = true; try { await rpc("monitor.check", {}); loadOverview() } finally { $("#monNow").disabled = false } };
      $("#docNow").onclick = async function () {
        $("#docNow").disabled = true; $("#docOut").innerHTML = "<div class='dim'>running checks…</div>";
        try {
          var r = await rpc("doctor.run", {});
          var fails = (r.checks || []).filter(function (c) { return !c.ok });
          $("#docOut").innerHTML = (r.checks || []).map(function (c) { return "<div class='" + (c.ok ? "dim" : "alertrow") + "'>" + (c.ok ? "✔ " : "✖ ") + esc(c.name) + " — " + esc(c.detail) + (c.hint ? " <span class='dim'>→ " + esc(c.hint) + "</span>" : "") + "</div>" }).join("") || "<div class='dim'>no checks</div>";
          toast(fails.length ? fails.length + " problem(s) found" : "all checks passed");
        } catch (err) { $("#docOut").innerHTML = "<div class='alertrow'>doctor failed: " + esc(String(err)) + "</div>" } finally { $("#docNow").disabled = false }
      };
      $("#ovRecent").innerHTML = recentRows();
    } catch (e) { host.innerHTML = '<div class="empty">error: ' + esc(String(e)) + "</div>" }
  }
  function card(t, big, sub, view) {
    return '<div class="card" data-openview="' + view + '"><h3>' + t + "</h3>" + '<div class="big">' + big + "</div>" + '<div class="sub">' + sub + "</div></div>";
  }
  function humanCadence(j) {
    if (!j) return "no jobs";
    if (j.cadence && j.cadence.type === "every") return "every " + j.cadence.minutes + "m";
    if (j.cadence && j.cadence.type === "daily") return "daily " + j.cadence.time;
    if (j.cadence && j.cadence.type === "once") return "once";
    return "scheduled";
  }
  function recentRows() {
    var list = S.minions.slice().sort(function (a, b) { return b.createdAt - a.createdAt }).slice(0, 8);
    if (!list.length) return '<div class="empty">nothing yet — send a message in Chat or dispatch a minion</div>';
    return "<table><tr><th>when</th><th>what</th><th>status</th><th>result</th></tr>" + list.map(function (m) {
      return "<tr><td>" + fmtAgo(m.createdAt) + "</td><td>" + esc(m.title || m.id) + "</td><td>" + statusTag(m.status) + "</td><td class='dim'>" + esc(String(m.result || m.error || "").slice(0, 80)) + "</td></tr>";
    }).join("") + "</table>";
  }
  function statusTag(s) {
    var cls = s === "done" ? "ok" : (s === "error" || s === "killed" ? "err" : "wait");
    return '<span class="tag ' + cls + '">' + esc(s) + "</span>";
  }
  async function loadSessions() {
    await loadSessionsCount();
    $("#v-sessions").innerHTML =
      '<h2 class="sec">Sessions</h2><div class="row"><button class="ghost" id="newSessBtn">+ New session</button><input id="sessQ" placeholder="search sessions... (Enter)" style="flex:1"><button class="ghost" id="sessQGo">Search</button><label class="dim" style="font-size:12px;display:inline-flex;align-items:center;gap:4px;margin-left:8px"><input type="checkbox" id="showArchived"' + (S.showArchived ? " checked" : "") + ' style="width:auto"> archived</label></div><div id="sessHits"></div>' +
      "<table><tr><th>title</th><th>id</th><th>entries</th><th>last active</th><th></th></tr>" +
      S.sessions.slice().sort(function (a, b) { return (Number(!!b.pinned) - Number(!!a.pinned)) || ((b.lastActiveAt || b.createdAt || 0) - (a.lastActiveAt || a.createdAt || 0)) }).map(function (s) {
        return "<tr" + (s.archived ? " class='dim'" : "") + "><td>" + esc(s.title) + (s.archived ? " <span class='tag'>archived</span>" : "") + (s.lastMessage ? "<div class='dim' style='font-size:11px' title='last message in this session'>" + esc(String(s.lastMessage).slice(0, 70)) + "</div>" : "") + "</td><td class='dim'>" + esc(String(s.id).slice(0, 8)) + "</td><td>" + (s.entryCount || 0) + "</td><td>" + fmtDT(s.lastActiveAt || s.createdAt) + "</td><td><button class='ghost' data-openchat='" + esc(s.id) + "'>open chat</button> <button class='ghost' data-pin='" + esc(String(s.id)) + "' title='" + (s.pinned ? "unpin" : "pin") + "'>" + (s.pinned ? "📌" : "📍") + "</button> <a class='ghost' download style='text-decoration:none;padding:4px 8px' title='download markdown' href=\"/sessions/export?session=" + encodeURIComponent(String(s.id)) + "&token=" + encodeURIComponent(window.OH.getToken()) + "\">⬇</a>" +
          (String(s.id) !== "main" ? " <button class='ghost' data-rename='" + esc(s.id) + "' title='rename'>✎</button> <button class='ghost' data-arch='" + esc(s.id) + "' title='" + (s.archived ? "unarchive" : "archive (hide from list)") + "'>" + (s.archived ? "♻" : "🗃") + "</button> <button class='ghost' data-del='" + esc(s.id) + "' title='delete session'>✕</button>" : "") + "</td></tr>";
      }).join("") + "</table>";
    $("#newSessBtn").onclick = function () {
      modal("New session", '<div class="row"><input type="text" id="nsTitle" placeholder="session title" style="flex:1"></div>', async function () {
        var s = await rpc("sessions.create", { title: $("#nsTitle").value || "chat" });
        await loadSessionsCount(); await openChat(s.id); showView("chat");
      }, "Create");
      setTimeout(function () { $("#nsTitle").focus() }, 50);
    };
    $$("#v-sessions [data-rename]").forEach(function (b) {
      b.onclick = function () {
        var id = b.dataset.rename;
        var cur = (S.sessions.filter(function (x) { return String(x.id) === id })[0] || {}).title || "";
        modal("Rename session", '<div class="row"><input type="text" id="rnTitle" style="flex:1" value="' + esc(cur) + '"></div>', async function () {
          var t = $("#rnTitle").value;
          if (!t.trim()) return;
          await rpc("sessions.rename", { id: id, title: t });
          toast("session renamed", "ok");
          await loadSessionsCount(); if (S.view === "sessions") loadSessions();
        }, "Rename");
        setTimeout(function () { var el = $("#rnTitle"); el.select(); el.focus(); }, 50);
      };
    });
    $$("#v-sessions [data-del]").forEach(function (b) {
      b.onclick = function () {
        var id = b.dataset.del;
        var s = S.sessions.filter(function (x) { return String(x.id) === id })[0] || {};
        modal("Delete session?", "<div>\"" + esc(s.title || id) + "\" (" + (s.entryCount || 0) + " entries) will be removed. This is not recoverable except from daily backups.</div>", async function () {
          var r = await rpc("sessions.delete", { id: id });
          if (r && r.ok) { toast("deleted session " + String(id).slice(0, 8), "ok"); if (S.session === id) { S.session = "main"; } await loadSessionsCount(); loadSessions(); }
          else toast("delete refused (main is protected)", "err");
        }, "Delete");
      };
    });
    var runSessSearch = async function () {
      var q = $("#sessQ").value.trim();
      if (!q) { $("#sessHits").innerHTML = ""; return }
      try {
        var hits = await rpc("sessions.search", { q: q, limit: 50 });
        $("#sessHits").innerHTML = hits.length
          ? "<table><tr><th>session</th><th>match</th><th></th></tr>" + hits.map(function (h) {
            return "<tr><td>" + esc(h.title) + " <span class='dim'>(" + h.hits + " hits)</span></td><td class='dim' title='seq " + h.matchSeq + "'>" + esc(h.snippet.slice(0, 90)) + (h.snippet.length > 90 ? "…" : "") + "</td><td><button class='ghost' data-hit='" + esc(String(h.id)) + "'>open</button></td></tr>";
          }).join("") + "</table>"
          : "<div class='dim'>no sessions matching \"" + esc(q) + "\"</div>";
        $$("#sessHits [data-hit]").forEach(function (b) {
          b.onclick = async function () { showView("chat"); await openChat(b.dataset.hit); };
        });
      } catch (err) { $("#sessHits").innerHTML = "<div class='dim'>search failed: " + esc(String(err)) + "</div>" }
    };
    $("#sessQGo").onclick = runSessSearch;
    $("#sessQ").onkeydown = function (ev) { if (ev.key === "Enter") runSessSearch() };
    var sa = $("#showArchived"); if (sa) { sa.checked = S.showArchived; sa.onchange = function () { S.showArchived = sa.checked; loadSessions(); }; }
    $$("#v-sessions [data-pin]").forEach(function (b) {
      b.onclick = async function () {
        await rpc("sessions.pin", { id: b.dataset.pin, pinned: !((S.sessions.filter(function (x) { return String(x.id) === b.dataset.pin })[0] || {}).pinned) });
        await loadSessionsCount(); if (S.view === "sessions") loadSessions();
      };
    });
    $$("#v-sessions [data-arch]").forEach(function (b) {
      b.onclick = async function () {
        var cur = !!((S.sessions.filter(function (x) { return String(x.id) === b.dataset.arch })[0] || {})).archived;
        var o = await rpc("sessions.archive", { id: b.dataset.arch, archived: !cur });
        if (!o || !o.ok) return toast("unknown session", true);
        toast(cur ? "session unarchived" : "session archived - use the archived filter to restore it");
        await loadSessionsCount(); if (S.view === "sessions") loadSessions();
      };
    });
  }
  async function loadMinions() {
    var host = $("#v-minions");
    try {
      S.minions = await rpc("agents.list", {}) || [];
      renderMiniSessions();
      host.innerHTML =
        '<h2 class="sec">Minions</h2>' +
        '<div class="row"><input id="mTask" placeholder="dispatch a task to a minion..." style="flex:2"></div>' +
        '<div class="row"><input id="mTitle" placeholder="title (optional)" style="flex:1"><select id="mEffort"><option value="none">thinking: off</option><option value="low">low</option><option value="medium">medium</option><option value="xhigh">high</option></select><input id="mTurns" type="number" placeholder="max turns" value="12" style="width:110px" class="noflex"><button class="primary" id="mSpawnBtn">Dispatch</button></div>' +
        "<table><tr><th>when</th><th>title</th><th>task</th><th>status</th><th>turns</th><th>result</th><th></th></tr>" +
        S.minions.slice().sort(function (a, b) { return b.createdAt - a.createdAt }).map(function (m) {
          return "<tr><td>" + fmtAgo(m.createdAt) + "</td><td>" + esc(m.title || m.id) + "</td><td class='dim'>" + esc(String(m.task || "").slice(0, 50)) + "</td><td>" + statusTag(m.status) + (m.dependsOn ? " <span class='tag'>deps</span>" : "") + "</td><td>" + m.turnsUsed + "/" + m.maxTurns + "</td><td class='dim'>" + esc(String(m.result || m.error || "").slice(0, 60)) + "</td><td><button class='ghost' data-mshow='" + esc(m.id) + "'>show</button> " +
            (m.status === "running" || m.status === "queued" || m.status === "waiting" ? "<button class='ghost danger' data-mkill='" + esc(m.id) + "'>kill</button>" : "") + "</td></tr>";
        }).join("") + "</table>";
      $("#mSpawnBtn").onclick = async function () {
        var t = $("#mTask").value.trim(); if (!t) { toast("task is empty", "err"); return }
        try {
          await rpc("agents.spawn", { task: t, title: $("#mTitle").value || undefined, effort: $("#mEffort").value, maxTurns: Number($("#mTurns").value) || 12 });
          $("#mTask").value = ""; toast("minion dispatched"); setTimeout(loadMinions, 400);
        } catch (e) { toast(String(e), "err") }
      };
    } catch (e) { host.innerHTML = '<div class="empty">' + esc(String(e)) + "</div>" }
  }
  async function showMinion(id) {
    var m = await rpc("agents.get", { id: id });
    if (!m) return toast("not found", "err");
    var rows = (m.entries || []).map(function (e) {
      var d = e.data || {};
      if (e.kind === "chat") return "<p><strong>" + esc(String(d.role || "")) + "</strong> — " + esc(String(d.text || "").slice(0, 500)) + "</p>";
      if (e.kind === "summary") return '<p class="dim">[summary] ' + esc(String(d.text || "").slice(0, 200)) + "</p>";
      return "<p class='dim'>[" + esc(e.kind) + "] " + esc(JSON.stringify(d).slice(0, 300)) + "</p>";
    }).join("");
    modal("minion " + (m.title || m.id), '<div class="dim" style="margin-bottom:10px">' + esc(m.task) + " — " + statusTag(m.status) + " turns " + m.turnsUsed + "/" + m.maxTurns + "</div>" + rows);
  }
  async function loadScheduler() {
    var host = $("#v-scheduler");
    try {
      var jobs = await rpc("schedule.list", {}) || [];
      host.innerHTML =
        '<h2 class="sec">Scheduler</h2>' +
        '<div class="row"><input id="jLabel" placeholder="label (optional)" style="flex:1"><select id="jKind" class="noflex"><option value="chat">chat message</option><option value="minion">minion task</option></select><input id="jSession" class="noflex" placeholder="session (chat)" style="width:120px"></div>' +
        '<div class="row"><textarea id="jMsg" placeholder="message…" style="width:100%;min-height:34px"></textarea></div>' +
        '<div class="row"><select id="jType" class="noflex"><option value="every">every...</option><option value="daily">daily at...</option><option value="once">once at...</option></select>' +
        '<input id="jEvery" type="number" placeholder="minutes" value="60" style="width:110px"><input id="jTime" type="time" value="09:00" style="display:none"><input id="jAt" type="datetime-local" style="display:none">' +
        '<button class="primary" id="jCreate">Create</button></div>' +
        "<table><tr><th>label</th><th>cadence</th><th>next run</th><th>last</th><th></th></tr>" +
        jobs.map(function (j) {
          return "<tr><td>" + esc(j.label) + (j.disabled ? " <span class='tag wait'>disabled</span>" : "") + "</td><td>" + humanCadence(j) + "</td><td>" + fmtDT(j.nextRunAt) + "</td><td class='dim'>" + (j.lastRunAt ? fmtAgo(j.lastRunAt) : "-") + "</td>" +
            "<td><button class='ghost' data-jrun='" + esc(j.id) + "'>run now</button> <button class='ghost' data-jdis='" + esc(j.id) + "' data-dis='" + String(!j.disabled) + "'>" + (j.disabled ? "enable" : "disable") + "</button> <button class='ghost danger' data-jdel='" + esc(j.id) + "'>remove</button></td></tr>";
        }).join("") + "</table>";
      $("#jType").onchange = function () {
        $("#jEvery").style.display = this.value === "every" ? "" : "none";
        $("#jTime").style.display = this.value === "daily" ? "" : "none";
        $("#jAt").style.display = this.value === "once" ? "" : "none";
      };
      $("#jKind").onchange = function () {
        $("#jSession").style.display = this.value === "chat" ? "" : "none";
        $("#jMsg").placeholder = this.value === "chat" ? "message sent to the session…" : "task for a minion…";
      };
      $("#jCreate").onclick = async function () {
        var type = $("#jType").value;
        var cadence = type === "every" ? { type: "every", minutes: Number($("#jEvery").value) || 60 } : type === "daily" ? { type: "daily", time: $("#jTime").value } : { type: "once", at: new Date($("#jAt").value).toISOString() };
        var kind = $("#jKind").value;
        var msg = $("#jMsg").value.trim();
        try { await rpc("schedule.create", { kind: kind, message: kind === "chat" ? msg : undefined, task: kind === "minion" ? msg : undefined, sessionId: kind === "chat" ? ($("#jSession").value.trim() || undefined) : undefined, label: $("#jLabel").value || undefined, cadence: cadence }); toast("job created"); loadScheduler() } catch (e) { toast(String(e), "err") }
      };
    } catch (e) { host.innerHTML = '<div class="empty">' + esc(String(e)) + "</div>" }
  }
  async function loadInitiative() {
    var host = $('#v-initiative');
    try {
      var res = await rpc('initiative.list', {}) || {};
      var watches = res.watches || [];
      var kinds = ['notification', 'session_message', 'schedule', 'device', 'alert', 'manual'];
      host.innerHTML =
        '<h2 class="sec">Initiative</h2>' +
        '<p class="dim" style="margin:0 0 12px">Dots watch the world and wake themselves up when something relevant happens. Each watch is a listener: it observes signal kinds, keeps a remit (what matters), and the dot decides whether to act. Every fire and skip is audited.</p>' +
        '<div class="row"><input id="iLabel" placeholder="watch label (optional)" style="flex:1"><select id="iSession" class="noflex"></select></div>' +
        '<div class="row"><input id="iRemit" placeholder="remit: what this dot cares about (comma separated, empty = everything)" style="flex:2"><button class="primary" id="iCreate">Create watch</button></div>' +
        '<div class="row" id="iKinds"></div>' +
        '<table><tr><th>label</th><th>dot session</th><th>observes</th><th>fires</th><th></th></tr>' +
        watches.map(function (w) {
          return '<tr><td>' + esc(w.label) + (w.enabled ? '' : ' <span class="tag wait">disabled</span>') + '</td><td class="dim">' + esc(w.dotSessionId) + '</td><td>' + (w.observes || []).map(esc).join(', ') + '</td><td class="dim">' + (w.fires || 0) + '</td>' +
            '<td><button class="ghost" data-isen="' + esc(w.id) + '" data-dis="' + String(!w.enabled) + '">' + (w.enabled ? 'disable' : 'enable') + '</button> <button class="ghost danger" data-isd="' + esc(w.id) + '">remove</button></td></tr>';
        }).join('') + '</table>';
      // session dropdown = dot-kind sessions
      var sess = await rpc('sessions.list', {}) || [];
      var dots = sess.filter(function (s) { return s.kind === 'dot' && !s.archived; });
      var sel = $('#iSession');
      sel.innerHTML = dots.length ? dots.map(function (s) { return '<option value="' + esc(s.id) + '">' + esc(s.title) + ' (' + esc(s.id.slice(0, 6)) + ')</option>'; }).join('') : '<option value="">no dot sessions yet</option>';
      // kind checkboxes
      $('#iKinds').innerHTML = kinds.map(function (k) { return '<label class="tag" style="margin-right:6px;cursor:pointer"><input type="checkbox" class="ikind" value="' + k + '" checked style="margin-right:4px">' + k + '</label>'; }).join('');
      $('#iCreate').onclick = async function () {
        var sid = $('#iSession').value;
        if (!sid) { toast('create a dot session first', 'err'); return; }
        var obs = Array.prototype.slice.call(document.querySelectorAll('.ikind:checked')).map(function (c) { return c.value; });
        if (!obs.length) { toast('pick at least one signal kind', 'err'); return; }
        try { await rpc('initiative.create', { dotSessionId: sid, label: $('#iLabel').value || undefined, observes: obs, remit: $('#iRemit').value || undefined }); toast('watch created'); loadInitiative(); } catch (e) { toast(String(e), 'err'); }
      };
    } catch (e) { host.innerHTML = '<div class="empty">' + esc(String(e)) + '</div>'; }
  }
  async function openLinkForm(pid) {
    var host2 = $('#pLinkHost');
    var sess = S.sessions || [];
    host2.innerHTML = '<div class="row" style="margin-top:8px"><select id="plSess"></select><input id="plNew" placeholder="or new session title" style="flex:1"><button class="primary" id="plGo">link</button></div>';
    var sel = $('#plSess');
    sel.innerHTML = sess.map(function (s) { return '<option value="' + esc(s.id) + '">' + esc(s.title) + '</option>'; }).join('');
    $('#plGo').onclick = async function () {
      var sid = $('#plNew').value.trim();
      if (!sid) sid = $('#plSess').value;
      if (!sid) { toast('pick or type a session', 'err'); return; }
      try { await rpc('projects.linkSession', { id: pid, sessionId: sid }); toast('session linked'); loadProjects(); } catch (e) { toast(String(e), 'err'); }
    };
  }
  async function loadConnections() {
    var host = $('#v-connections');
    try {
      var res = await rpc('connections.list', {}) || {};
      var conns = res.connections || [];
      var rows = conns.length ? conns.map(function (c) {
        var cfg = Object.entries(c.config || {}).map(function (kv) { return '<div style="font-size:11px" class="dim">' + esc(kv[0]) + ': ' + esc(String(kv[1])) + '</div>'; }).join('');
        return '<tr><td><strong>' + esc(c.name) + '</strong><div class="dim" style="font-size:11px">' + esc(c.kind) + '</div></td>' +
          '<td class="dim" style="max-width:300px">' + esc(c.details || '') + '</td>' +
          '<td>' + esc(c.status) + '</td>' +
          '<td class="dim" style="max-width:220px">' + cfg + '</td>' +
          '<td><span class="dim" style="font-size:11px">' + esc(c.createdBy || 'model') + '</span></td></tr>';
      }).join('') : '<tr><td colspan="5" class="dim">nessuna connessione configurata — chiedi all&#39;assistente di configurarla (es. "configura github con il mio token")</td></tr>';
      host.innerHTML =
        '<h2 class="sec">Connections</h2>' +
        '<p class="dim" style="margin:0 0 12px">Integrations between the harness and external services (GitHub, calendar, email...). Configured by the model via connection tools — secrets are stored locally and masked here.</p>' +
        '<table><tr><th>name</th><th>details</th><th>status</th><th>config</th><th>by</th></tr>' + rows + '</table>';
    } catch (e) { host.innerHTML = '<div class="empty">' + esc(String(e)) + '</div>'; }
  }
  async function loadProjects() {
    var host = $('#v-projects');
    try {
      var res = await rpc('projects.list', {}) || {};
      var projects = res.projects || [];
      var rows = projects.length ? projects.map(function (p) {
        return '<tr><td>' + esc(p.name) + '</td><td class="dim" style="max-width:280px">' + esc(p.notes || '') + '</td><td class="dim">' + (p.sessions || []).length + ' sessions</td>' +
          '<td><button class="ghost" data-plink="' + esc(p.id) + '">link session</button> <button class="ghost danger" data-pdel="' + esc(p.id) + '">remove</button></td></tr>';
      }).join('') : '<tr><td colspan="4" class="dim">no projects yet</td></tr>';
      host.innerHTML =
        '<h2 class="sec">Projects</h2>' +
        '<p class="dim" style="margin:0 0 12px">Work units: a project groups sessions and notes so the assistant can resume a thread of work across conversations.</p>' +
        '<div class="row"><input id="pName" placeholder="project name" style="flex:1"><input id="pNotes" placeholder="notes (optional)" style="flex:2"><button class="primary" id="pCreate">Create</button></div>' +
        '<table><tr><th>name</th><th>notes</th><th>sessions</th><th></th></tr>' + rows + '</table>' +
        '<div id="pLinkHost"></div>';
      $('#pCreate').onclick = async function () {
        var name = $('#pName').value.trim();
        if (!name) { toast('name required', 'err'); return; }
        try { await rpc('projects.create', { name: name, notes: $('#pNotes').value || undefined }); toast('project created'); loadProjects(); } catch (e) { toast(String(e), 'err'); }
      };
    } catch (e) { host.innerHTML = '<div class="empty">' + esc(String(e)) + '</div>'; }
  }
  async function loadSelf() {
    var host = $('#v-self');
    try {
      var r = await rpc('self.info', {}) || {};
      host.innerHTML =
        '<h2 class="sec">What I see of you</h2>' +
        '<p class="dim" style="margin:0 0 12px">Full transparency: every device this harness knows, what it is trusted for, the durable memories about you, and the recent audit trail. Nothing outside this list is visible to the assistant.</p>' +
        '<h3 class="sec" style="font-size:14px">Devices</h3>' +
        '<table><tr><th>device</th><th>kind</th><th>trusted</th><th>allowed tools</th><th>note</th></tr>' +
        ((r.devices || []).length ? r.devices : []).map(function (d) {
          return '<tr><td>' + esc(d.alias || d.id) + '</td><td class="dim">' + esc(d.kind || '') + '</td><td>' + (d.trusted ? 'yes' : 'no') + '</td><td class="dim">' + esc((d.allow || d.tools || []).join(', ') || '—') + '</td><td class="dim">' + esc(d.note || '') + '</td></tr>';
        }).join('') + '</table>' +
        '<h3 class="sec" style="font-size:14px">Memories about you</h3>' +
        '<table><tr><th>subject</th><th>text</th></tr>' +
        ((r.memories || []).length ? r.memories : []).map(function (m) {
          return '<tr><td class="dim">' + esc(m.subject || '') + '</td><td>' + esc(m.text) + '</td></tr>';
        }).join('') + '</table>' +
        '<h3 class="sec" style="font-size:14px">Recent audit</h3>' +
        '<table><tr><th>when</th><th>event</th><th>actor</th></tr>' +
        ((r.audit || []).length ? r.audit : []).map(function (a) {
          return '<tr><td class="dim">' + esc(new Date(a.at).toISOString().slice(0, 19).replace('T', ' ')) + '</td><td>' + esc(a.event) + '</td><td class="dim">' + esc(a.actor || '') + '</td></tr>';
        }).join('') + '</table>';
    } catch (e) { host.innerHTML = '<div class="empty">' + esc(String(e)) + '</div>'; }
  }

  async function loadMemory() {
    var host = $("#v-memory");
    host.innerHTML =
      '<h2 class="sec">Memory</h2>' +
      '<div class="row"><input id="mq" placeholder="search memory..." style="flex:2"><button class="ghost" id="msearchBtn">Search</button><button class="ghost" id="mConsBtn">Consolidate</button></div>' +
      '<div class="row"><input id="mAddPh" placeholder="add a fact for the user... (saved under subject: user)" style="flex:2"><button class="ghost" id="mAddBtn">Add</button></div>' +
      '<div id="mresults"><div class="dim" style="padding:20px;text-align:center">type to search, or browse below</div></div>';
    $("#msearchBtn").onclick = doMemorySearch;
    $("#mq").onkeydown = function (e) { if (e.key === "Enter") doMemorySearch() };
    $("#mAddBtn").onclick = async function () {
      var t = $("#mAddPh").value.trim(); if (!t) return;
      try { await rpc("memory.add", { text: t, subject: "user" }); $("#mAddPh").value = ""; toast("saved"); doMemorySearch() } catch (e) { toast(String(e), "err") }
    };
    $("#mConsBtn").onclick = async function () {
      toast("consolidating...");
      try { var r = await rpc("memory.consolidate", {}); toast("consolidated " + (r.memoriesChecked || 0) + " memories (" + (r.clusters || []).length + " clusters)"); doMemorySearch() } catch (e) { toast(String(e), "err") }
    };
    try {
      var list = await rpc("memory.list", { limit: 50 }) || [];
      renderMem(list.map(function (m) { return { memory: m, score: null } }), "memory (latest)");
    } catch (e) { $("#mresults").innerHTML = '<div class="empty">' + esc(String(e)) + "</div>" }
  }
  async function doMemorySearch() {
    var q = $("#mq").value.trim();
    var host = $("#mresults");
    if (!q) { doMemoryBrowse(); return }
    host.innerHTML = '<div class="dim" style="padding:14px">searching...</div>';
    try {
      var hits = await rpc("memory.search", { query: q, limit: 50 }) || [];
      renderMem(hits, "results for " + esc(q));
    } catch (e) { host.innerHTML = '<div class="empty">' + esc(String(e)) + "</div>" }
  }
  function doMemoryBrowse() {
    rpc("memory.list", { limit: 50 }).then(function (list) { renderMem((list || []).map(function (m) { return { memory: m, score: null } }), "memory (latest)") });
  }
  function renderMem(hits, note) {
    var host = $("#mresults");
    if (!hits.length) { host.innerHTML = '<div class="empty">no memories found</div>'; return }
    host.innerHTML = "<div class='dim' style='margin:8px 0'>" + note + "</div><table><tr><th>when</th><th>subject</th><th>memory</th><th>tags</th><th>score</th><th>state</th></tr>" +
      hits.map(function (h) {
        var m = h.memory || h;
        var state = m.supersededBy ? "<span class='tag err'>superseded</span>" : (m.validUntil ? "<span class='tag'>expired</span>" : "");
        var forget = m.supersededBy ? "" : "<button class='ghost memforget' data-mid='" + esc(m.id) + "' title='forget this memory (kept for history)' style='font-size:11px;padding:1px 7px'>forget</button>";
        return "<tr><td class='dim'>" + fmtDT(m.createdAt) + "</td><td>" + esc(m.subject) + "</td><td>" + esc(m.text) + "</td><td>" + (m.tags || []).map(function (t) { return "<span class='tag'>" + esc(t) + "</span>" }).join("") + "</td><td>" + (h.score != null ? String(Math.round(h.score * 100)) + "%" : "-") + "</td><td>" + state + forget + "</td></tr>";
      }).join("") + "</table>";
  }
  async function loadTools() {
    var host = $("#v-tools");
    try {
      var asks = await rpc("tools.pending", {}).catch(function () { return [] });
      var grants = await rpc("grants.list", {}).catch(function () { return [] });
      var offered = await rpc("device.tools.list", {}).catch(function () { return [] });
      var html = '<h2 class="sec">Tools</h2>';
      if (asks.length) {
        html += "<h3 style='margin-bottom:8px'>Waiting for your approval</h3>" + asks.map(function (a) {
          return '<div class="card" style="margin-bottom:10px"><strong>' + esc(a.tool) + "</strong> <span class='dim'>requested by " + esc(a.requester || "?") + " · device " + esc(String(a.deviceId).slice(0, 8)) + "</span><pre style='margin:8px 0;font-size:12px'>" + esc(JSON.stringify(a.args || {}, null, 2).slice(0, 500)) + "</pre><div class='row'>" +
            "<button class='primary noflex' data-tyes='" + esc(a.id) + "'>Approve</button>" +
            "<button class='ghost' data-trem='" + esc(a.id) + "'>Approve &amp; always allow</button>" +
            "<button class='ghost danger' data-tno='" + esc(a.id) + "'>Deny</button></div></div>";
        }).join("");
      } else {
        html += "<div class='card' style='margin-bottom:14px'><h3>Approvals</h3><div class='dim'>nothing waiting — when a minion wants to use a device tool, the request shows up here.</div></div>";
      }
      html += "<h3 style='margin:14px 0 8px'>Devices offering tools</h3>";
      html += offered.length ? "<table><tr><th>device</th><th>tools</th></tr>" + offered.map(function (o) {
        return "<tr><td>" + esc(o.deviceId) + "</td><td>" + (o.tools || []).map(function (t) { return "<span class='tag'>" + esc(t.name || t) + "</span>" }).join("") + "</td></tr>";
      }).join("") + "</table>" : '<div class="empty">none</div>';
      html += "<h3 style='margin:14px 0 8px'>Standing grants</h3>";
      html += grants.length ? "<table><tr><th>device</th><th>tool</th><th>granted</th><th></th></tr>" + grants.map(function (g) {
        return "<tr><td>" + esc(String(g.deviceId).slice(0, 8)) + "</td><td>" + esc(g.tool) + "</td><td class='dim'>" + fmtDT(g.createdAt) + "</td><td><button class='ghost danger' data-grev='" + esc(g.deviceId) + "|" + esc(g.tool) + "'>revoke</button></td></tr>";
      }).join("") + "</table>" : "<div class='dim'>none</div>";
      host.innerHTML = html;
    } catch (e) { host.innerHTML = '<div class="empty">' + esc(String(e)) + "</div>" }
  }
  // P16-D2 (gated, DEFAULT-OFF): the PERSON-CENTRIC owner permission
  // dashboard (presentation-only redesign of the P16-D surface). The loader
  // calls the GATED rpc("dashboard.matrix"); the gate ABSENT (default) => the
  // rpc refuses ("unknown method") => this loader renders the explicit
  // "experimental surface disabled" notice and the nav button stays HIDDEN
  // (the production baseline stands unchanged). The view is a READ-ONLY
  // projection of host state: changing a permission is a host-side
  // authenticated operator action, never a channel-side claim. The
  // projection module's INTERNAL vocabulary is UNCHANGED (the FIVE
  // presentation states keep their internal keys); the UI only REDUCES the
  // labels and NEVER infers a profile from permission similarity.
  var DASH = { m: null, tab: "persone", person: null, filter: null, epoch: 0 };
  // ---- P17-R04 (gated, DEFAULT-OFF): the PERMISSION EDITOR on the
  // consolidated dashboard. Flow: Persona -> Modifica permessi ->
  // Anteprima -> Conferma -> Riscontro. The editor rides the GATED
  // administration RPCs (administration.status / preview / apply /
  // revoke): the p17Administration gate ABSENT (default) => the probe
  // refuses with "unknown method" => the editor section is NOT rendered
  // and the baseline dashboard stands byte-identical. The editor NEVER
  // mutates authority by itself: EVERY change rides the R02 side-effect-
  // free preview (Anteprima) + the R03 verified application (Conferma,
  // tied to the preview identity — BC02) + the authoritative re-read
  // (Riscontro). The LATE-RESPONSE discipline (the P16 BC04 epoch guard)
  // EXTENDS to the editor: EVERY editor request captures its epoch
  // BEFORE the call; a response arriving AFTER an invalidation (or a
  // newer editor action) is DISCARDED and NEVER re-populates the screen.
  var ADM = { on: false, status: null, epoch: 0, open: null, denied: "", applyPending: null };
  /** Split a comma-separated editor field into the canonical list (the
   *  frozen ChannelPolicy array fields ride the SAME shape). */
  function admSplitList(v) {
    return String(v == null ? "" : v).split(",").map(function (x) { return x.trim() }).filter(function (x) { return x.length > 0 });
  }
  /** The refusal CODE of an RPC error string ("code: reason" — the
   *  gateway's refuse() shape; the raw text stays visible). */
  function admErrCode(err) {
    var s = String(err == null ? "" : err);
    var i = s.indexOf(":");
    return i > 0 ? s.slice(0, i) : s;
  }
  /** The EXISTING administration record for a principal (the editor
   *  pre-fills from it; ABSENT => the proposal creates a NEW explicit
   *  record). */
  function admRecordFor(subject) {
    var entries = (ADM.status && Array.isArray(ADM.status.entries)) ? ADM.status.entries : [];
    for (var i = 0; i < entries.length; i++) {
      if (entries[i] && entries[i].principalId === subject) return entries[i];
    }
    return null;
  }
  /** The ms-epoch -> datetime-local value conversion (the optional
   *  expiry field; ABSENT => no expiry). */
  function admEpochToLocal(ms) {
    var d = new Date(ms);
    var pad = function (n) { return (n < 10 ? "0" : "") + n };
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + "T" + pad(d.getHours()) + ":" + pad(d.getMinutes());
  }
  /** P17-R04: the host-authenticated invalidation consumption (the
   *  administration.invalidated WS event — the R01 honest limit #3 is
   *  now IN SCOPE). The event carries NO client-declared administrative
   *  state. The epoch bump DISCARDS every in-flight editor response
   *  belonging to a PREVIOUS authority and the editor state is REMOVED
   *  (fail closed — a late response NEVER re-populates the screen).
   *  EXCEPTION: the invalidation triggered by the CURRENT operator's own
   *  in-flight apply/revoke is the consequence of that very action (BC01
   *  step 10) — the response settles the receipt through the
   *  authoritative re-read; the epoch is NOT bumped for it. */
  function admInvalidate(ev) {
    var op = ev && typeof ev.operator === "string" ? ev.operator : "";
    if (ADM.applyPending !== null && op !== "" && op === ADM.applyPending.operator) {
      ADM.applyPending.selfInvalidated = true;
      return;
    }
    ADM.epoch++;
    ADM.applyPending = null;
    ADM.on = false;
    ADM.status = null;
    ADM.open = null;
    DASH.epoch++;
    DASH.m = null;
    DASH.person = null;
    DASH.filter = null;
    if (S.view === "dashboard") {
      var host = $("#v-dashboard");
      if (host) host.innerHTML = admInvalidatedHtml(ev);
    }
  }
  /** The explicit NON-privileged state rendered after an administration
   *  invalidation (the previously-viewed privileged data is REMOVED —
   *  fail closed; a fresh projection arrives ONLY from a NEW host
   *  resolution, never from a late response). The reload button is the
   *  EXPLICIT fresh-resolution path. */
  function admInvalidatedHtml(ev) {
    var reason = ev && typeof ev.reason === "string" ? ev.reason : "";
    return "<h2 class='dash-h'>Permessi</h2>" +
      "<div class='card'><h3>Invalidazione ricevuta</h3>" +
      "<div class='dim'>L'invalidazione delle proiezioni di amministrazione è stata ricevuta" + (reason ? " (motivo host: " + esc(reason) + ")" : "") + ". Lo stato dell'editor e la proiezione non sono più correnti: i dati privilegiati precedentemente visualizzati sono RIMOSI. Una nuova proiezione arriva solo da una nuova risoluzione host — mai da una risposta tardiva appartenente alla precedente autorizzazione.</div>" +
      "<div style='margin-top:10px'><button type='button' class='ghost' data-dashreload>Ricarica la proiezione (nuova risoluzione host)</button></div>" +
      "</div>";
  }
  /** The editor gate probe (the SAME epoch discipline as the dashboard
   *  load): the gate ABSENT (default) => the router refuses with "unknown
   *  method" => ADM stays OFF and the editor section is NOT rendered (the
   *  baseline dashboard is byte-identical). The gate PRESENT but the
   *  operator NOT authorized => an EXPLICIT notice (no editor, no
   *  privileged data). */
  function admProbe(epochAtCall) {
    return rpc("administration.status", {}).then(function (st) {
      if (epochAtCall !== ADM.epoch) return false; // late probe response: discarded
      ADM.on = true;
      ADM.status = st && typeof st === "object" ? st : null;
      ADM.denied = "";
      return true;
    }).catch(function (err) {
      if (epochAtCall !== ADM.epoch) return false;
      var s = String(err == null ? "" : err);
      ADM.on = false;
      ADM.status = null;
      // P17-R04/R05 (W14): on probe failure the EDITOR STATE is REMOVED
      // (fail closed) — an open editor is NEVER left rendered against a
      // lost authority (the privileged data is removed, not just hidden).
      ADM.open = null;
      ADM.applyPending = null;
      ADM.denied = /unknown method/.test(s) ? "" : s;
      return false;
    });
  }
  /** Build the proposal from the editor form fields: the TEN P17-A fields
   *  mapped 1:1 to ChannelPolicy + binding identity. The VERIFIED IDENTITY
   *  is NEVER editor-mutable (it rides the host-verified subject — the
   *  derivePrincipal shape — as a READ-ONLY field); the "owner" template
   *  is RESERVED and NOT assignable (BC04 — the backend refuses it with
   *  the explicit code; the editor NEVER offers it as a choice). */
  function admBuildProposal(subject) {
    var pol = {};
    var wl = admSplitList($("#adm-strumenti") ? $("#adm-strumenti").value : "");
    if (wl.length) pol.actionWhitelist = wl;
    var gr = admSplitList($("#adm-conversazioni") ? $("#adm-conversazioni").value : "");
    if (gr.length) pol.authorizedGroups = gr;
    var mr = admSplitList($("#adm-mem-r") ? $("#adm-mem-r").value : "");
    if (mr.length) pol.readableMemory = mr;
    var mw = admSplitList($("#adm-mem-w") ? $("#adm-mem-w").value : "");
    if (mw.length) pol.writableMemory = mw;
    var dv = admSplitList($("#adm-dispositivi") ? $("#adm-dispositivi").value : "");
    if (dv.length) pol.authorizedDevices = dv;
    var rc = admSplitList($("#adm-destinatari") ? $("#adm-destinatari").value : "");
    if (rc.length) pol.authorizedRecipients = rc;
    // P17-R17 (UI19): the record properties the editor does NOT represent
    // are PRESERVED into the proposal (the confirmation NEVER drops them
    // implicitly — the consequence is explicit in the form notice).
    var recP = admRecordFor(subject);
    if (recP && recP.policy && Array.isArray(recP.policy.privilegedActions) && recP.policy.privilegedActions.length > 0) {
      pol.privilegedActions = recP.policy.privilegedActions.slice();
    }
    var proposal = {
      target: "rec-" + subject,
      principalId: subject,
      profile: ($("#adm-template") && $("#adm-template").value) || "contact",
      policy: pol,
    };
    if (recP && recP.note) proposal.note = recP.note;
    var ap = $("#adm-approvazione");
    proposal.requiresApproval = !!(ap && ap.checked);
    var sc = $("#adm-scadenza");
    if (sc && sc.value) {
      var t = Date.parse(sc.value);
      if (!isNaN(t)) proposal.expiresAt = t;
    }
    return proposal;
  }
  /** The REVOCATION proposal (BC04: revocation is EXPLICIT and reachable).
   *  The proposal shape rides the EXACT record identity (the backend's own
   *  revoke path recomputes the SAME proposal — an altered / stale shape
   *  => preview_altered, a NEW evaluation is required). */
  function admBuildRevokeProposal(subject, rec) {
    return {
      target: "rec-" + subject,
      principalId: rec.principalId,
      profile: rec.profile,
      revoke: true,
    };
  }
  /** The FIVE effective states -> the Italian labels + the classes (the
   *  preview table; the frozen denial codes are carried VERBATIM). */
  var ADM_STATE_UI = {
    granted: { label: "Concesso", cls: "dash-st-ok", sym: "\u2713" },
    denied: { label: "Negato", cls: "dash-st-err", sym: "\u2715" },
    approval_necessary: { label: "Richiede approvazione", cls: "dash-st-warn", sym: "\u23F3" },
    authorized_but_unavailable: { label: "Autorizzato ma non disponibile", cls: "dash-st-off", sym: "\u2298" },
    not_verifiable: { label: "Non verificabile", cls: "dash-st-assigned", sym: "\u25C6" }
  };
  function admStateChip(ea) {
    if (!ea || !ADM_STATE_UI[ea.state]) return "<span class='dim'>—</span>";
    var s = ADM_STATE_UI[ea.state];
    var denial = ea.state === "denied" && ea.denial ? " — <code>" + esc(String(ea.denial)) + "</code>" : "";
    return "<span class='dash-state " + s.cls + "' role='img' aria-label='" + esc(s.label) + "' title='" + esc(String(ea.reason || "")) + "'><span class='dash-sym' aria-hidden='true'>" + s.sym + "</span> " + esc(s.label) + denial + "</span>";
  }
  /** The Operazione / Prima / Dopo table (the preview rows; the FIVE
   *  states + the frozen denial codes verbatim — BC03). */
  function admPreviewTable(preview) {
    var rows = (preview && Array.isArray(preview.rows)) ? preview.rows : [];
    var body = rows.map(function (r) {
      return "<div class='dash-line'><span class='dash-line-target' title='" + esc(String(r.operation || "")) + "'>" + esc(String(r.operation || "")) + "</span>" +
        "<span class='dash-line-chips'>Prima: " + admStateChip(r.before) + " · Dopo: " + admStateChip(r.after) + "</span></div>" +
        "<div class='dim dash-tech-line'>dopo: " + esc(String((r.after && r.after.reason) || "")) + "</div>";
    }).join("");
    return "<div class='dash-sec-body-static'>" + (body || "<div class='dim'>nessuna riga di anteprima</div>") + "</div>";
  }
  /** The PREVIEW step: the editor calls administration.preview (the R02
   *  side-effect-free preview) and shows the Operazione/Prima/Dopo table
   *  with the FIVE effective states + the frozen denial codes. The request
   *  captures the editor epoch: a response arriving AFTER an invalidation
   *  (or a newer editor action) is DISCARDED (the late-response
   *  discipline). */
  function admRunPreview(o) {
    // The epoch bump on START: a NEW editor action SUPERSEDES every
    // in-flight previous one (the SAME discipline as the dashboard load:
    // a late response from a superseded action is DISCARDED).
    var epoch = ++ADM.epoch;
    var proposal = admBuildProposal(o.subject);
    o.form = {
      template: ($("#adm-template") || {}).value || "contact",
      strumenti: ($("#adm-strumenti") || {}).value || "",
      conversazioni: ($("#adm-conversazioni") || {}).value || "",
      memr: ($("#adm-mem-r") || {}).value || "",
      memw: ($("#adm-mem-w") || {}).value || "",
      dispositivi: ($("#adm-dispositivi") || {}).value || "",
      destinatari: ($("#adm-destinatari") || {}).value || "",
      approvazione: !!($("#adm-approvazione") && $("#adm-approvazione").checked),
      scadenza: ($("#adm-scadenza") || {}).value || "",
    };
    rpc("administration.preview", { proposal: proposal }).then(function (res) {
      if (epoch !== ADM.epoch) return; // late preview response: discarded
      o.phase = "preview";
      o.proposal = proposal;
      o.preview = res;
      o.error = null;
      renderDashBody();
    }).catch(function (err) {
      if (epoch !== ADM.epoch) return;
      o.phase = "refusal";
      o.proposal = proposal;
      o.preview = null;
      o.error = { code: admErrCode(err), text: String(err == null ? "" : err) };
      renderDashBody();
    });
  }
  /** The CONFIRM step: the editor calls administration.apply (the R03
   *  verified application) TIED to the preview identity (BC02). A stale /
   *  altered / superseded preview => an EXPLICIT refusal + a NEW preview
   *  is required (W13). The applyPending marker lets the invalidation
   *  event triggered by THIS apply settle the receipt (BC01 step 10)
   *  instead of bumping the epoch: the response is from the CURRENT
   *  authority — never a late response from a previous one. */
  function admRunApply(o) {
    // The epoch bump on START: the confirm SUPERSEDES every in-flight
    // previous editor action (a late response from a superseded action is
    // DISCARDED — the late-response discipline).
    var epoch = ++ADM.epoch;
    var operator = (ADM.status && typeof ADM.status.operator === "string") ? ADM.status.operator : "";
    ADM.applyPending = { operator: operator, selfInvalidated: false };
    var proposal = o.proposal;
    var preview = o.preview ? { previewId: o.preview.previewId, identity: o.preview.identity } : null;
    rpc("administration.apply", { proposal: proposal, preview: preview }).then(function (res) {
      ADM.applyPending = null;
      if (epoch !== ADM.epoch) return; // late apply response: discarded
      o.phase = "receipt";
      o.result = res;
      o.preview = null;
      o.error = null;
      // The authoritative re-read (BC06): the receipt rides the document
      // the apply returned AFTER the write (never a client-side echo).
      if (ADM.status && res) {
        ADM.status = {
          version: res.version, contentHash: res.contentHash, entries: res.entries,
          updatedAt: ADM.status.updatedAt, updatedBy: operator,
          storeLoadState: ADM.status.storeLoadState, auditAnomalies: ADM.status.auditAnomalies,
          operator: operator,
        };
      }
      renderDashBody();
    }).catch(function (err) {
      ADM.applyPending = null;
      if (epoch !== ADM.epoch) return;
      o.phase = "refusal";
      o.preview = null;
      o.error = { code: admErrCode(err), text: String(err == null ? "" : err) };
      renderDashBody();
    });
  }
  /** The REVOCATION path (BC04: explicit + reachable): the SAME
   *  preview -> confirm discipline over administration.revoke. The
   *  consequences explanation (the P17-D effects on connections /
   *  sessions / pending / delegations / in-flight / late-responses /
   *  acquired-info) is shown BEFORE the confirmation. */
  function admRunRevokePreview(o) {
    // The epoch bump on START: the revoke preview SUPERSEDES every
    // in-flight previous editor action (a late response from a superseded
    // action is DISCARDED — the late-response discipline).
    var epoch = ++ADM.epoch;
    var rec = admRecordFor(o.subject);
    if (!rec) { o.phase = "refusal"; o.error = { code: "proposal_invalid", text: "proposal_invalid: nessun record da revocare per questa identità" }; renderDashBody(); return; }
    o.revokedRec = rec; // P17-R17 (UI20): the receipt describes the capability the revocation removes (derived from the ACTUAL record).
    var proposal = admBuildRevokeProposal(o.subject, rec);
    o.revokeProposal = proposal;
    rpc("administration.preview", { proposal: proposal }).then(function (res) {
      if (epoch !== ADM.epoch) return;
      o.phase = "revoke-preview";
      o.preview = res;
      o.error = null;
      renderDashBody();
    }).catch(function (err) {
      if (epoch !== ADM.epoch) return;
      o.phase = "refusal";
      o.preview = null;
      o.error = { code: admErrCode(err), text: String(err == null ? "" : err) };
      renderDashBody();
    });
  }
  function admRunRevokeApply(o) {
    // The epoch bump on START: the revoke confirm SUPERSEDES every
    // in-flight previous editor action (a late response from a superseded
    // action is DISCARDED — the late-response discipline).
    var epoch = ++ADM.epoch;
    var operator = (ADM.status && typeof ADM.status.operator === "string") ? ADM.status.operator : "";
    ADM.applyPending = { operator: operator, selfInvalidated: false };
    var target = o.revokeProposal ? o.revokeProposal.target : ("rec-" + o.subject);
    var preview = o.preview ? { previewId: o.preview.previewId, identity: o.preview.identity } : null;
    rpc("administration.revoke", { target: target, preview: preview }).then(function (res) {
      ADM.applyPending = null;
      if (epoch !== ADM.epoch) return;
      o.phase = "receipt";
      o.result = res;
      o.revoked = true;
      o.preview = null;
      o.error = null;
      if (ADM.status && res) {
        ADM.status = {
          version: res.version, contentHash: res.contentHash, entries: res.entries,
          updatedAt: ADM.status.updatedAt, updatedBy: operator,
          storeLoadState: ADM.status.storeLoadState, auditAnomalies: ADM.status.auditAnomalies,
          operator: operator,
        };
      }
      renderDashBody();
    }).catch(function (err) {
      ADM.applyPending = null;
      if (epoch !== ADM.epoch) return;
      o.phase = "refusal";
      o.preview = null;
      o.error = { code: admErrCode(err), text: String(err == null ? "" : err) };
      renderDashBody();
    });
  }
  /** The P17-R17 (UI18 + UI20): the revocation consequences as VERTICAL
   *  BLOCKS (a title + a description per block — the anomalous word
   *  breaks of the old two-column layout are GONE; the blocks stack on
   *  mobile). HONEST: the effects are described from the EXISTING
   *  enforced boundaries (the durable record + the effective-authority
   *  classifier + the live recheck + the epoch guard) — NEVER simulated.
   *  The FROZEN technical terms (automatic_resume / blind_effect_replay /
   *  AUTH-06 / BC04) MOVED OUT of the foreground INTO the TECHNICAL
   *  DETAILS expansion (they stay observable for diagnostics — the R04
   *  contract — but NEVER ride the ordinary reading flow). */
  function admConsBlock(title, desc) {
    return "<div class='adm-cons-block'><div class='adm-cons-title'>" + esc(title) + "</div><div class='adm-cons-desc'>" + esc(desc) + "</div></div>";
  }
  function admRevocationConsequences() {
    return "<div class='adm-cons' data-admcons>" +
      admConsBlock("Connessioni attive", "Le conversazioni già aperte non ottengono nuove operazioni privilegiate: ogni nuova richiesta viene rivalutata e la revoca è rispettata subito.") +
      admConsBlock("Sessioni", "Le sessioni non vengono riaperte né ripristinate automaticamente: una sessione esistente non riacquista autorità revocate.") +
      admConsBlock("Richieste pendenti", "Le richieste in attesa restano SENZA effetto: nessuna Operazione viene eseguita al buio.") +
      admConsBlock("Deleghe", "Le deleghe in corso non vengono eseguite con la nuova autorità: l'ambito delegabile non si espande mai per revoca.") +
      admConsBlock("Operazioni in volo", "Le operazioni già in volo terminano secondo la disciplina di verifica live al momento dell'uso: nessuna revoca retroattiva cieca.") +
      admConsBlock("Risposte tardive", "Le risposte tardive appartenenti alla precedente autorizzazione non ripopolano la schermata: la guardia di epoca le scarta.") +
      admConsBlock("Informazioni già acquisite", "Le informazioni precedentemente salvate NON vengono eliminate: la revoca impedisce le nuove acquisizioni, non cancella il passato.") +
      "<details class='dash-sec adm-tech' data-admrevtech><summary><span class='dash-sec-title'>Dettagli tecnici — disciplina della revoca</span><span class='dash-sec-count'>⌄</span></summary><div class='dash-sec-body'>" +
      "<div class='dash-metarow'><span class='dim'>Nessun ripristino automatico delle sessioni</span><span><code>automatic_resume</code> — mai</span></div>" +
      "<div class='dash-metarow'><span class='dim'>Nessuna esecuzione cieca delle richieste pendenti</span><span><code>blind_effect_replay</code> — mai</span></div>" +
      "<div class='dash-metarow'><span class='dim'>Reverifica live al momento dell'uso</span><span><code>AUTH-06</code> (il recheck della dispatch gate)</span></div>" +
      "<div class='dash-metarow'><span class='dim'>L'ambito delegabile non si espande mai per revoca</span><span><code>BC04</code></span></div>" +
      "<div class='dash-metarow'><span class='dim'>La revoca non cancella il passato acquisito; impedisci le nuove acquisizioni</span><span>disciplina di revoca del runtime governato</span></div>" +
      "<div class='dash-metarow'><span class='dim'>Risposte tardive</span><span>guardia di epoca — il discard è osservabile</span></div>" +
      "</div></details>" +
      "</div>";
  }
  // ---- P17-R11 (gated, ADDITIVE): the PERSON-CENTRIC editor REDESIGN
  // (P17-BC12). The R04 editor reintroduced problems the dashboard had
  // already solved: the full technical principal in the foreground, the
  // CSV fields for actions / devices / conversations, the internal
  // terminology, the «Sola lettura» banner simultaneous with the
  // «Modifica permessi» button, the full principal repeated per preview
  // operation, the wasted desktop space, and the implicit restrictive
  // proposal for a subject WITHOUT a P17 record. The R11 redesign is
  // ADDITIVE + GATED: the SAME ADM gate (the editor renders ONLY when
  // ADM.on === true after a successful administration.status probe), the
  // SAME phases / actions / canonical field ids / epoch discipline (the
  // R04 contract stands — the R04 witnesses are byte-compatible), and
  // the presentation is REBUILT around the capability: "configure an
  // interlocutor WITHOUT knowing actionWhitelist, readableMemory,
  // authorizedGroups or ANY runtime identifier". The ordinary flow rides
  // CHECKBOXES + SELECTS whose options ride the AUTHORIZED HOST RESOURCES
  // (the projection rows) ONLY; the technical identifiers are CONFINED to
  // the expandable diagnostics sections; the mobile preview is VERTICAL;
  // the editor opens WITHOUT implicit changes; the ABSENCE of a record
  // renders an EXPLICIT consequence notice (a new record REPLACES the
  // host policy — a restrictive selection REDUCES the effective
  // permissions — evident BEFORE the confirmation); the revocation stays
  // DISTINCT from the ordinary modification.
  /** The action vocabulary -> the human-readable labels (the canonical
   *  tokens stay in the diagnostics — the ordinary flow NEVER presents
   *  them as the primary label). */
  var ADM_ACTION_LABELS = {
    chat: "Messaggi in chat",
    reply: "Risposte",
    "memory.read": "Lettura memoria",
    "memory.write": "Scrittura memoria",
    "device.status": "Stato dei dispositivi",
    administration: "Amministrazione"
  };
  function admActionLabel(action) {
    var a = String(action == null ? "" : action);
    if (ADM_ACTION_LABELS[a]) return ADM_ACTION_LABELS[a];
    if (a.indexOf("tool:") === 0) return "Strumento: " + a.slice(5);
    return a;
  }
  /** The person presentation for the editor header — the HOST-MAINTAINED
   *  name / channel / profile (the display maps) or the masked fallback;
   *  the raw principal NEVER rides the header. */
  function admPersonFor(subject) {
    var people = DASH.m ? dashPeople(DASH.m) : [];
    var p = null;
    for (var i = 0; i < people.length; i++) { if (people[i].subject === subject) { p = people[i]; break; } }
    if (!p) return { name: dashAbbrev(subject), channel: "", profile: "", first: null, rows: [] };
    return {
      name: dashPersonName(p, people),
      channel: dashChannelOf(p.first),
      profile: dashDisplay(p.first, "profiles") || "",
      first: p.first,
      rows: p.rows || []
    };
  }
  /** The principal -> display-name map (the preview rows ride the host
   *  names — the full principal NEVER repeats per operation). */
  function admNameByPrincipal() {
    var map = {};
    if (!DASH.m) return map;
    var people = dashPeople(DASH.m);
    people.forEach(function (p) { map[p.subject] = dashPersonName(p, people); });
    return map;
  }
  /** The human-readable operation label of a preview row ("<Nome> ·
   *  <azione>") — the raw label (the full principal + the action) stays
   *  in the row's diagnostics line. */
  function admOpHuman(operation, nameMap) {
    var op = String(operation == null ? "" : operation);
    var at = op.lastIndexOf(" @ ");
    if (at <= 0) return admActionLabel(op);
    var principal = op.slice(0, at);
    var name = (nameMap && nameMap[principal]) ? nameMap[principal] : dashAbbrev(principal);
    return name + " · " + admActionLabel(op.slice(at + 3));
  }
  /** The GROUP conversations of the host perimeter (the projection rows
   *  with isGroup) — the authorizedGroups options ride the host
   *  resources ONLY (NEVER free entry). */
  function admGroupOptions() {
    var convs = [];
    if (!DASH.m) return convs;
    dashPeople(DASH.m).forEach(function (p) {
      (p.rows || []).forEach(function (r) {
        if (r.isGroup === true && r.conversation && convs.indexOf(r.conversation) < 0) convs.push(r.conversation);
      });
    });
    return convs;
  }
  /** The device options of one person (the binding device + the device
   *  dimensions the projection rows carry). */
  function admDeviceOptions(p) {
    var devs = [];
    var add = function (d) { if (d && d !== "(none)" && devs.indexOf(d) < 0) devs.push(d); };
    if (p && p.first && p.first.device) add(p.first.device);
    (p && p.rows ? p.rows : []).forEach(function (r) {
      var rd = dashRowDevice(r);
      if (rd) add(rd);
    });
    return devs;
  }
  /** The memory namespace options of one person (the read / write
   *  namespaces the host projects for THIS identity). */
  function admMemoryOptions(p) {
    var rd = [], wr = [];
    (p && p.rows ? p.rows : []).forEach(function (r) {
      var t = String(r.target || "");
      if (!t || t === "(no namespace)") return;
      if (r.category === "memory_read" && rd.indexOf(t) < 0) rd.push(t);
      if (r.category === "memory_write" && wr.indexOf(t) < 0) wr.push(t);
    });
    return { read: rd, write: wr };
  }
  /** The tool options of one person (the EXACT tool targets the host
   *  projects for THIS identity). */
  function admToolOptions(p) {
    var tools = [];
    (p && p.rows ? p.rows : []).forEach(function (r) {
      if (r.category === "tool_access" && String(r.target).indexOf("tool:") === 0) {
        var t = String(r.target);
        if (tools.indexOf(t) < 0) tools.push(t);
      }
    });
    return tools;
  }
  /** One checkbox of the ordinary flow: the visible label is the
   *  human-readable one ONLY; the canonical token rides the data
   *  attributes (the change handler syncs the canonical field — the
   *  field stays the single source of truth the proposal reads). */
  function admCheck(ckId, fieldId, token, label, checked, groupAttr, impliesAttr) {
    return "<label class='adm-ck'><input type='checkbox' id='" + ckId + "' data-admck" +
      " data-admck-field='" + esc(fieldId) + "'" +
      " data-admck-token='" + esc(token) + "'" +
      (groupAttr ? " data-admck-group='" + esc(groupAttr) + "'" : "") +
      (impliesAttr ? " data-admck-implies='" + esc(impliesAttr) + "'" : "") +
      (checked ? " checked" : "") + " aria-label='" + esc(label) + "'><span class='adm-ck-txt'>" + esc(label) + "</span></label>";
  }
  /** The preview summary chips (🟢🔒 …): the AFTER-state counts of the
   *  preview rows (the graphic direction: the preview leads with the
   *  outcome chips; the per-operation detail stays below). */
  function admPreviewChips(preview) {
    var rows = (preview && Array.isArray(preview.rows)) ? preview.rows : [];
    var n = { granted: 0, denied: 0, approval_necessary: 0, authorized_but_unavailable: 0, not_verifiable: 0 };
    rows.forEach(function (r) {
      var s = r && r.after && r.after.state;
      if (s && n[s] !== undefined) n[s]++;
    });
    var chips = [];
    if (n.granted > 0) chips.push("<span class='adm-chip adm-chip-ok'>\uD83D\uDFE2 " + n.granted + " concessi dopo la modifica</span>");
    if (n.denied > 0) chips.push("<span class='adm-chip adm-chip-err'>\uD83D\uDD12 " + n.denied + " negati dopo la modifica</span>");
    if (n.approval_necessary > 0) chips.push("<span class='adm-chip adm-chip-warn'>\u23F3 " + n.approval_necessary + " richiederanno approvazione</span>");
    if (n.authorized_but_unavailable > 0) chips.push("<span class='adm-chip adm-chip-off'>\u2298 " + n.authorized_but_unavailable + " temporaneamente indisponibili</span>");
    if (n.not_verifiable > 0) chips.push("<span class='adm-chip adm-chip-off'>\u25C6 " + n.not_verifiable + " non verificabili</span>");
    if (!chips.length) chips.push("<span class='adm-chip adm-chip-off'>nessuna riga di anteprima</span>");
    return "<div class='adm-chips' data-adm-chips>" + chips.join("") + "</div>";
  }
  // ---- P17-R17 (gated, ADDITIVE): UI17 — the preview MAIN view is
  // CONFINED to the interested interlocutor (added / removed / modified
  // permissions + the actually-detected indirect consequences); the
  // unchanged operations ride an EXPANDABLE section; the consequences on
  // OTHER interlocutors ride a SEPARATE, WELL-HIGHLIGHTED section; the
  // FULL matrix stays available as INTERNAL DIAGNOSTIC EVIDENCE
  // (expandable). UI18 — the foreground texts are the natural ones; the
  // technical terms ride the TECHNICAL DETAILS expansions. UI20 — the
  // preview / receipt visuals follow the agreed layout (the emoji blocks
  // + "Nessuna modifica è stata ancora salvata").
  /** The principal of a preview row (everything before the last " @ "). */
  function admRowPrincipal(operation) {
    var op = String(operation == null ? "" : operation);
    var at = op.lastIndexOf(" @ ");
    return at > 0 ? op.slice(0, at) : op;
  }
  /** Whether a preview row's state CHANGED (before -> after — the
   *  directly-observed difference; NEVER a textual guess). */
  function admRowChanged(r) {
    return !!(r && JSON.stringify(r.before) !== JSON.stringify(r.after));
  }
  /** The NATURAL user-facing label of a frozen denial code (the raw code
   *  stays in the technical rows + the diagnostics — UI18). */
  function admDenialHuman(code) {
    var c = String(code == null ? "" : code);
    if (c === "no_applicable_policy" || c === "policy_unavailable") return "Accesso non autorizzato";
    if (DASH_DENIAL_LABELS[c]) return DASH_DENIAL_LABELS[c];
    return c;
  }
  /** One operation row of the VISIBLE layout (the .adm-opline contract:
   *  the target + the Prima / Dopo chips + the technical line). */
  function admOpRowHtml(r, nameMap) {
    return "<div class='dash-line adm-opline'>" +
      "<span class='dash-line-target' title='" + esc(String(r.operation || "")) + "'>" + esc(admOpHuman(r.operation, nameMap)) + "</span>" +
      "<span class='dash-line-chips'>Prima: " + admStateChip(r.before) + " · Dopo: " + admStateChip(r.after) + "</span></div>" +
      "<div class='dim dash-tech-line'>operazione: " + esc(String(r.operation || "")) + " · dopo: " + esc(String((r.after && r.after.reason) || "")) + "</div>";
  }
  /** One row of the FULL MATRIX (the internal diagnostic evidence): the
   *  same data with its OWN class — it NEVER rides the .adm-opline
   *  layout contract (the closed matrix is not a layout subject). */
  function admMatrixRowHtml(r) {
    return "<div class='dash-line adm-mxline'>" +
      "<span class='dash-line-target' title='" + esc(String(r.operation || "")) + "'>" + esc(admOpHuman(r.operation, admNameByPrincipal())) + "</span>" +
      "<span class='dash-line-chips'>Prima: " + admStateChip(r.before) + " · Dopo: " + admStateChip(r.after) + "</span></div>" +
      "<div class='dim dash-tech-line'>operazione: " + esc(String(r.operation || "")) + " · dopo: " + esc(String((r.after && r.after.reason) || "")) + "</div>";
  }
  /** The classification of the preview rows for the MAIN view: the
   *  interested-interlocutor rows split into added / removed / modified /
   *  still-protected / unchanged; the OTHER interlocutors split into
   *  actually-detected consequences / unchanged. */
  function admClassifyRows(rows, subject) {
    var subj = [], other = [];
    rows.forEach(function (r) {
      if (admRowPrincipal(r.operation) === subject) subj.push(r); else other.push(r);
    });
    var out = { added: [], removed: [], modified: [], protectedSame: [], unchanged: [], otherChanged: [], otherUnchanged: [] };
    subj.forEach(function (r) {
      var b = (r && r.before) || {}, a = (r && r.after) || {};
      if (!admRowChanged(r)) {
        if ((b.state === "denied" || b.state === "not_verifiable") && a.state === b.state) out.protectedSame.push(r);
        else out.unchanged.push(r);
        return;
      }
      if (a.state === "granted" && b.state !== "granted") out.added.push(r);
      else if (b.state === "granted" && a.state !== "granted") out.removed.push(r);
      else out.modified.push(r);
    });
    out.otherChanged = other.filter(admRowChanged);
    out.otherUnchanged = other.filter(function (r) { return !admRowChanged(r); });
    return out;
  }
  /** One summary block of the preview main view (the emoji + the title +
   *  the items — "Nessuna" when the block is empty). */
  function admSumBlock(cls, sym, title, items) {
    return "<div class='adm-sum-block " + cls + "'><span class='adm-sum-sym' aria-hidden='true'>" + sym + "</span>" +
      "<span class='adm-sum-btitle'>" + esc(title) + ": " + esc(items.length ? items.join(" · ") : "Nessuna") + "</span></div>";
  }
  /** The UI17 + UI20 preview MAIN view (shared by the modification + the
   *  revocation preview): EXCLUSIVELY the interested interlocutor's
   *  added / removed / modified permissions + the actually-detected
   *  indirect consequences; the unchanged operations in an expandable
   *  section; the other interlocutors in a separate highlighted section;
   *  the full matrix in the internal diagnostics. */
  function admPreviewMainView(o, isRevoke) {
    var nameMap = admNameByPrincipal();
    var rows = (o.preview && Array.isArray(o.preview.rows)) ? o.preview.rows : [];
    var pers = admPersonFor(o.subject);
    var c = admClassifyRows(rows, o.subject);
    var itemText = function (r) {
      var t = admOpHuman(r.operation, nameMap);
      var d = (r && r.after && r.after.denial) ? String(r.after.denial) : "";
      if (d) t += " — " + admDenialHuman(d);
      return t;
    };
    var html = "<div class='adm-sum' data-admsum>" +
      "<div class='adm-sum-h'>" + esc((isRevoke ? "Revoca dei permessi di " : "Modifiche ai permessi di ") + pers.name) + "</div>" +
      ((pers.channel || pers.profile) ? "<div class='adm-sum-sub dim'>" + esc([pers.channel, pers.profile].filter(function (x) { return Boolean(x); }).join(" · ")) + "</div>" : "") +
      admSumBlock("adm-sum-ok", "\uD83D\uDFE2", "Nuove autorizzazioni", c.added.map(function (r) { return admOpHuman(r.operation, nameMap); })) +
      admSumBlock("adm-sum-err", "\uD83D\uDD34", "Autorizzazioni rimosse", c.removed.map(itemText)) +
      admSumBlock("adm-sum-warn", "\u270E", "Modificate in altro modo", c.modified.map(itemText)) +
      admSumBlock("adm-sum-lock", "\uD83D\uDD12", "Rimangono protetti", c.protectedSame.map(itemText)) +
      "<div class='adm-sum-note dim'>Nessuna modifica è stata ancora salvata.</div>" +
      "</div>";
    // The DETTAGLIO of the interested interlocutor's CHANGED operations
    // (the Prima / Dopo evidence per operation — the R04/R11 contract
    // keeps the operation rows measurable; the MAIN view rides the
    // subject's rows ONLY).
    var changedSubj = c.added.concat(c.removed, c.modified);
    if (changedSubj.length > 0) {
      html += "<h3 class='dash-h3'>Dettaglio delle modifiche</h3><div class='dash-sec-body-static'>" +
        changedSubj.map(function (r) { return admOpRowHtml(r, nameMap); }).join("") + "</div>";
    }
    // The OTHER interlocutors: the actually-detected indirect
    // consequences ride a SEPARATE, WELL-HIGHLIGHTED section; when NONE
    // was detected the section states it QUIETLY (the isolation is
    // OBSERVABLE, never assumed).
    html += "<div class='adm-other" + (c.otherChanged.length ? " adm-other-impact" : "") + "' data-adm-others>" +
      "<div class='adm-other-title'>Altri interlocutori</div>";
    if (c.otherChanged.length) {
      html += c.otherChanged.map(function (r) { return admOpRowHtml(r, nameMap); }).join("");
    } else {
      html += "<div class='adm-other-none dim'>Nessun effetto sugli altri interlocutori: le loro autorizzazioni restano invariate.</div>";
    }
    html += "</div>";
    // The unchanged operations -> the EXPANDABLE section. P17-R19 (W26
    // definitive correction): the section is CLOSED by DEFAULT in the
    // ordinary interface (the unchanged rows are NOT the foreground — an
    // EXPLICIT user opening reveals them; a test/layout constraint NEVER
    // permanently determines the ordinary user experience). The content
    // stays in the DOM (the layout witnesses explicitly open the section
    // before verifying its content).
    var unchangedAll = c.unchanged.concat(c.otherUnchanged);
    html += "<details class='dash-sec' data-adm-unchanged><summary><span class='dash-sec-title'>Operazioni invariate</span><span class='dash-sec-count'>" + unchangedAll.length + "</span></summary><div class='dash-sec-body'>" +
      (unchangedAll.length ? unchangedAll.map(function (r) { return admOpRowHtml(r, nameMap); }).join("") : "<div class='dim'>nessuna operazione invariata</div>") +
      "</div></details>";
    // The FULL matrix -> the INTERNAL DIAGNOSTIC EVIDENCE (closed).
    html += "<details class='dash-sec adm-tech' data-admtech><summary><span class='dash-sec-title'>Matrice completa — diagnostica interna</span><span class='dash-sec-count'>" + rows.length + "</span></summary><div class='dash-sec-body'>" +
      "<h3 class='dash-h3'>Operazione / Prima / Dopo</h3>" +
      (rows.length ? rows.map(admMatrixRowHtml).join("") : "<div class='dim'>nessuna riga di anteprima</div>") +
      "<div class='dash-line'><span class='dim'>previewId</span><span><code>" + esc(String(o.preview ? o.preview.previewId : "")) + "</code></span></div>" +
      "<div class='dash-line'><span class='dim'>expectedVersion (CAS)</span><span><code>" + esc(String(o.preview ? o.preview.expectedVersion : "")) + "</code></span></div>" +
      "<div class='dim dash-memnote'>Anteprima senza effetti: ZERO mutazioni persistenti + ZERO effetti esterni. La conferma è legata a questa anteprima: se qualcosa cambia tra anteprima e conferma, la conferma viene RIFIUTATA ed è richiesta una nuova valutazione (mai un replay al buio).</div>" +
      "</div></details>";
    return html;
  }
  /** P17-R17 (UI19): one radio of the EXPLICIT opening choice. */
  function admOpenModeRadio(m, label, current, disabled, hint) {
    return "<label class='adm-ck adm-ck-wide adm-openmode'><input type='radio' name='adm-openmode' value='" + m + "'" +
      (disabled ? " disabled" : "") + (current === m ? " checked" : "") +
      " data-adm-openmode='" + m + "' aria-label='" + esc(label) + "'><span class='adm-ck-txt'>" + esc(label) +
      (hint ? " <span class='dim'>— " + esc(hint) + "</span>" : "") + "</span></label>";
  }
  /** P17-R17 (UI20): the capability the revocation removes — derived from
   *  the ACTUAL revoked record (NEVER a textual guess). */
  function admRevokedCapabilityText(rec) {
    var pol = (rec && rec.policy) ? rec.policy : {};
    var wl = Array.isArray(pol.actionWhitelist) ? pol.actionWhitelist : [];
    var wr = Array.isArray(pol.writableMemory) ? pol.writableMemory : [];
    if (wl.indexOf("memory.write") >= 0 || wr.length > 0) return "aggiungere informazioni alla memoria condivisa";
    if (wl.indexOf("chat") >= 0 || wl.indexOf("reply") >= 0) return "inviare messaggi in chat";
    if (wl.length > 0) return "utilizzare le autorizzazioni concesse da questo record (" + wl.map(function (x) { return admActionLabel(x); }).join(", ") + ")";
    return "utilizzare le autorizzazioni concesse da questo record";
  }
  /** The editor subview (the phases: form -> preview -> receipt /
   *  refusal; the revocation path: revoke -> revoke-preview -> receipt /
   *  refusal). The VERIFIED IDENTITY stays a READ-ONLY field inside the
   *  diagnostics (NEVER editor-mutable; NEVER the ordinary-flow
   *  foreground). The phases / actions / canonical field ids are the R04
   *  contract (byte-compatible); the presentation is the R11 redesign. */
  function admEditorHtml() {
    var o = ADM.open;
    var subject = o.subject;
    var rec = admRecordFor(subject);
    var pers = admPersonFor(subject);
    var head = "<div class='dash-panel adm-editor' data-admeditor role='dialog' aria-label='Editor permessi'>" +
      "<div class='dash-panel-head adm-head'>" +
      "<button class='dash-back' data-admclose type='button'>&#8592; Indietro</button>" +
      "<div class='dash-panel-id'>" +
      "<div class='dash-panel-name'>Modifica permessi di " + esc(pers.name) + "</div>" +
      "<div class='dash-panel-badges adm-chips'>" +
      (pers.channel ? "<span class='adm-chip'>" + esc(pers.channel) + "</span>" : "") +
      "<span class='adm-chip'>" + esc(rec ? String(rec.profile) : (pers.profile || "Nessun profilo attivo")) + "</span>" +
      "<span class='dash-verified' role='img' aria-label='Identità verificata dal host'>&#10003; Identità verificata</span>" +
      "</div></div></div>" +
      // The technical identity + the record state: CONFINED to the
      // expandable diagnostics (the first .dash-metarow code inside the
      // editor stays the full READ-ONLY principal — the R04 contract).
      "<details class='dash-sec adm-techhead' data-admtechhead><summary><span class='dash-sec-title'>Dettagli tecnici (identità e record)</span><span class='dash-sec-count'>⌄</span></summary><div class='dash-sec-body'>" +
      "<div class='dash-metarow'><span class='dim'>Identità verificata (NON modificabile dall'editor)</span><span><code>" + esc(subject) + "</code></span></div>" +
      "<div class='dash-metarow'><span class='dim'>Record di amministrazione</span><span>" + (rec ? "presente (profilo " + esc(String(rec.profile)) + ", versione store " + esc(String(ADM.status ? ADM.status.version : "?")) + ")" : "assente — la proposta crea un NUOVO record esplicito") + "</span></div>" +
      "</div></details>";
    if (o.phase === "form") {
      var f = o.form || {};
      // P17-R17 (UI19): the editor opens by ADOPTING the current effective
      // settings when they are representable ("keep" — the default for a
      // subject WITH a record), OR the operator makes an EXPLICIT choice
      // ("model" / "manual"). A PRIVILEGE REDUCTION derives ONLY from a
      // conscious choice: "keep" starts from the CURRENT settings (any
      // reduction is a deliberate uncheck); "manual" starts from EMPTY
      // (every permission is a deliberate selection).
      var mode = o.mode || (rec ? "keep" : "manual");
      var keep = mode === "keep" && rec;
      var vTemplate = f.template !== undefined ? f.template : (keep ? rec.profile : "contact");
      var vStr = f.strumenti !== undefined ? f.strumenti : (keep && rec.policy && rec.policy.actionWhitelist ? rec.policy.actionWhitelist.join(", ") : "");
      var vConv = f.conversazioni !== undefined ? f.conversazioni : (keep && rec.policy && rec.policy.authorizedGroups ? rec.policy.authorizedGroups.join(", ") : "");
      var vMemR = f.memr !== undefined ? f.memr : (keep && rec.policy && rec.policy.readableMemory ? rec.policy.readableMemory.join(", ") : "");
      var vMemW = f.memw !== undefined ? f.memw : (keep && rec.policy && rec.policy.writableMemory ? rec.policy.writableMemory.join(", ") : "");
      var vDev = f.dispositivi !== undefined ? f.dispositivi : (keep && rec.policy && rec.policy.authorizedDevices ? rec.policy.authorizedDevices.join(", ") : "");
      var vDest = f.destinatari !== undefined ? f.destinatari : (keep && rec.policy && rec.policy.authorizedRecipients ? rec.policy.authorizedRecipients.join(", ") : "");
      var vAppr = f.approvazione !== undefined ? f.approvazione : !!(keep && rec.requiresApproval === true);
      var vScad = f.scadenza !== undefined ? f.scadenza : (keep && rec.expiresAt !== undefined ? admEpochToLocal(rec.expiresAt) : "");
      var hasTok = function (v, tok) { return admSplitList(v).indexOf(tok) >= 0; };
      var ownConv = pers.first ? String(pers.first.conversation || "") : "";
      var groups = admGroupOptions();
      var devs = admDeviceOptions(pers);
      var mem = admMemoryOptions(pers);
      var tools = admToolOptions(pers);
      var body = "";
      // UI-16: the ABSENCE of a record NEVER auto-produces a restrictive
      // proposal without an EXPLICIT consequence notice: creating a new
      // record REPLACES the host policy for this identity — a restrictive
      // selection REDUCES the effective permissions — evident HERE and in
      // the preview (Prima / Dopo per ogni operazione) BEFORE the
      // confirmation.
      if (!rec) {
        body += "<div class='adm-notice' data-adm-norecord role='note'>" +
          "<div class='adm-notice-title'>Questa persona utilizza le impostazioni predefinite</div>" +
          "<div>Nessun record di amministrazione per questa identità: i permessi attuali derivano dalla policy host. Salvare una proposta creerà un NUOVO record che SOSTITUISCE la policy host per questa identità: una selezione più ristretta RIDUCE i permessi effettivi. La conseguenza è resa evidente qui e — Operazione per Operazione (Prima / Dopo) — nell'anteprima, prima della conferma.</div>" +
          "</div>";
      }
      // ---- P17-R17 (UI19): the EXPLICIT opening choice — "Come vuoi
      // configurare <Nome>?" (the reduction of privileges derives ONLY
      // from a conscious choice).
      body += "<section class='adm-sec adm-openchoice'><h3 class='adm-sec-h'>Come vuoi configurare " + esc(pers.name) + "?</h3><div class='dash-sec-body-static'>" +
        admOpenModeRadio("keep", "Mantieni i permessi attuali e personalizzali", mode, !rec, "Adotta le impostazioni attuali e personalizzale.") +
        admOpenModeRadio("model", "Parti da un modello di autorizzazione", mode, false, "Scegli un profilo di autorizzazione come punto di partenza (sezione Profilo).") +
        admOpenModeRadio("manual", "Configura manualmente i permessi", mode, false, "Parti da un foglio vuoto: ogni permesso è una scelta consapevole.") +
        "</div></section>";
      // ---- P17-R17 (UI19): the record properties the editor does NOT
      // represent are PRESERVED (the notice makes the consequence
      // explicit; admBuildProposal carries them into the proposal — the
      // confirmation NEVER drops them implicitly).
      var unrepr = [];
      if (rec && rec.policy && Array.isArray(rec.policy.privilegedActions) && rec.policy.privilegedActions.length > 0) unrepr.push("privilegedActions");
      if (rec && rec.note) unrepr.push("note");
      if (unrepr.length > 0) {
        body += "<div class='adm-notice' data-adm-preserve role='note'>" +
          "<div class='adm-notice-title'>Proprietà non rappresentabili conservate</div>" +
          "<div>Il record attuale contiene proprietà che l'editor non rappresenta (" + esc(unrepr.join(", ")) + "): verranno CONSERVATE nella proposta — la conferma non le rimuove. Sostituirle completamente richiederebbe una comprensione esplicita della conseguenza.</div>" +
          "</div>";
      }
      // ---- Profilo.
      body += "<section class='adm-sec'><h3 class='adm-sec-h'>Profilo</h3><div class='dash-sec-body-static'>" +
        "<div class='dash-memgroup'><div class='dim dash-memlabel'>Profilo di autorizzazione (etichetta di policy ESPlicitA — mai una rivendicazione di proprietà)</div>" +
        "<select id='adm-template' aria-label='Profilo di autorizzazione'>" +
        "<option value='contact'" + (vTemplate === "contact" ? " selected" : "") + ">Contatto (il profilo più ristretto)</option>" +
        "<option value='operator'" + (vTemplate === "operator" ? " selected" : "") + ">Operatore</option>" +
        "<option value='admin'" + (vTemplate === "admin" ? " selected" : "") + ">Amministratore</option>" +
        "<option value='unknown'" + (vTemplate === "unknown" ? " selected" : "") + ">Sconosciuto</option>" +
        "<option value='owner' disabled title='PROPRIETARIO RISERVATO: il proprietario dell&#8217;installazione è un FATTO della configurazione host verificata — mai assegnabile tramite una proposal (BC04)'>Proprietario (RISERVATO — non assegnabile)</option>" +
        "</select>" +
        "<div class='dim dash-memnote'>Il profilo \"Proprietario\" non è assegnabile dall'editor: il proprietario dell'installazione è un fatto della configurazione host verificata. I profili che eccedono le capacità delegabili dell'operatore vengono rifiutati esplicitamente (i codici restano nei Dettagli tecnici).</div>" +
        "</div></div></section>";
      // ---- Conversazioni (checkboxes over the host resources).
      body += "<section class='adm-sec'><h3 class='adm-sec-h'>Conversazioni</h3><div class='dash-sec-body-static adm-grid'>" +
        "<div class='dash-memgroup'><div class='dim dash-memlabel'>Nella conversazione</div>" +
        admCheck("adm-ck-chat", "adm-strumenti", "chat", "Messaggi in chat", hasTok(vStr, "chat")) +
        admCheck("adm-ck-reply", "adm-strumenti", "reply", "Risposte", hasTok(vStr, "reply")) + "</div>" +
        "<div class='dash-memgroup'><div class='dim dash-memlabel'>Conversazioni e gruppi autorizzati</div>" +
        ((ownConv ? admCheck("adm-ck-ownconv", "adm-destinatari", ownConv, "Questa conversazione (verificata dal host)", hasTok(vDest, ownConv)) : "") +
        groups.map(function (g, i) { return admCheck("adm-ck-group-" + i, "adm-conversazioni", g, "Gruppo " + dashAbbrev(g), hasTok(vConv, g)); }).join("") +
        (!ownConv && !groups.length ? "<div class='dim dash-emptyline'>l'host non proietta conversazioni per questa identità</div>" : "") +
        "</div></div></section>");
      // ---- Memoria (lettura / scrittura DISTINCTE).
      var memHtml = "<div class='dash-memgroup'><div class='dim dash-memlabel'>Lettura</div>" +
        (mem.read.length
          ? mem.read.map(function (ns, i) { return admCheck("adm-ck-memr-" + i, "adm-mem-r", ns, "Leggere: " + dashAbbrev(ns), hasTok(vMemR, ns), "memr", "memory.read"); }).join("")
          : "<div class='dim dash-emptyline'>l'host non proietta namespace di lettura per questa identità</div>") +
        "</div><div class='dash-memgroup'><div class='dim dash-memlabel'>Scrittura</div>" +
        (mem.write.length
          ? mem.write.map(function (ns, i) { return admCheck("adm-ck-memw-" + i, "adm-mem-w", ns, "Scrivere in: " + dashAbbrev(ns), hasTok(vMemW, ns), "memw", "memory.write"); }).join("")
          : "<div class='dim dash-emptyline'>l'host non proietta namespace di scrittura per questa identità</div>") +
        "</div>";
      body += "<section class='adm-sec'><h3 class='adm-sec-h'>Memoria</h3><div class='dash-sec-body-static adm-grid'>" + memHtml +
        "<div class='dim dash-memnote adm-gridnote'>La lettura non implica mai la scrittura: sono due autorizzazioni distinte.</div>" +
        "</div></section>";
      // ---- Dispositivi (dispositivi + stato + strumenti).
      var devHtml = admCheck("adm-ck-devstat", "adm-strumenti", "device.status", "Stato dei dispositivi", hasTok(vStr, "device.status"));
      devs.forEach(function (d, i) { devHtml += admCheck("adm-ck-dev-" + i, "adm-dispositivi", d, "Dispositivo " + dashAbbrev(d), hasTok(vDev, d)); });
      tools.forEach(function (t, i) { devHtml += admCheck("adm-ck-tool-" + i, "adm-strumenti", t, "Strumento " + t.slice(5), hasTok(vStr, t)); });
      body += "<section class='adm-sec'><h3 class='adm-sec-h'>Dispositivi</h3><div class='dash-sec-body-static adm-grid'>" + devHtml + "</div></section>";
      // ---- Durata + approvazione.
      body += "<section class='adm-sec'><h3 class='adm-sec-h'>Durata</h3><div class='dash-sec-body-static'>" +
        "<div class='dash-memgroup'><label class='adm-ck adm-ck-wide'><input id='adm-approvazione' type='checkbox'" + (vAppr ? " checked" : "") + " aria-label='Richiede approvazione'><span class='adm-ck-txt'>richiede approvazione per ogni uso</span></label>" +
        "<div class='adm-scad'><span class='dim'>scadenza opzionale</span><input id='adm-scadenza' type='datetime-local' value='" + esc(vScad) + "' aria-label='Scadenza opzionale'></div>" +
        "<div class='dim dash-memnote'>HONEST LIMIT (documentato, mai simulato): lo stato \"richiede approvazione\" è uno STATO DI PRESENTAZIONE — il consumo delle approvazioni NON è cablato in questa tranche; la superficie lo presenta ESPLICITAMENTE e NON lo tratta mai come \"concesso\". La scadenza è una concessione temporanea: alla scadenza l'autorizzazione è ESPLICITAMENTE indisponibile (anche dopo un riavvio — il record duraturo la porta).</div>" +
        "</div></div></section>";
      // ---- The canonical fields: CONFINED to the diagnostics (the
      // ordinary flow NEVER requires them; the checkboxes above ride them).
      body += "<details class='dash-sec adm-tech' data-admtech><summary><span class='dash-sec-title'>Dettagli tecnici — campi canonicali (diagnostica)</span><span class='dash-sec-count'>⌄</span></summary><div class='dash-sec-body'>" +
        "<div class='dash-memgroup'><div class='dim dash-memlabel'>Strumenti utilizzabili / azioni (actionWhitelist — separati da virgola)</div><input id='adm-strumenti' type='text' value='" + esc(vStr) + "' placeholder='chat, reply, tool:fs.read' aria-label='Strumenti utilizzabili'></div>" +
        "<div class='dash-memgroup'><div class='dim dash-memlabel'>Conversazioni ammesse (authorizedGroups — gruppi esplicitamente autorizzati, separati da virgola)</div><input id='adm-conversazioni' type='text' value='" + esc(vConv) + "' placeholder='gruppo-1, gruppo-2' aria-label='Conversazioni ammesse'></div>" +
        "<div class='dash-memgroup'><div class='dim dash-memlabel'>Memoria — lettura (readableMemory) / scrittura (writableMemory): la lettura NON implica mai la scrittura</div>" +
        "<input id='adm-mem-r' type='text' value='" + esc(vMemR) + "' placeholder='namespace-lettura' aria-label='Memoria lettura'>" +
        "<input id='adm-mem-w' type='text' value='" + esc(vMemW) + "' placeholder='namespace-scrittura' aria-label='Memoria scrittura'></div>" +
        "<div class='dash-memgroup'><div class='dim dash-memlabel'>Dispositivi accessibili (authorizedDevices — separati da virgola)</div><input id='adm-dispositivi' type='text' value='" + esc(vDev) + "' placeholder='dispositivo-1' aria-label='Dispositivi accessibili'></div>" +
        "<div class='dash-memgroup'><div class='dim dash-memlabel'>Destinatari autorizzati (authorizedRecipients — separati da virgola)</div><input id='adm-destinatari' type='text' value='" + esc(vDest) + "' placeholder='destinatario-1' aria-label='Destinatari autorizzati'></div>" +
        "<div class='dash-metarow'><span class='dim'>Profili — codici di rifiuto del backend</span><span><code>owner_profile_not_assignable</code> · <code>privilege_self_elevation</code> · <code>contact_elevation_without_policy</code> · <code>capability_exceeds_delegable_scope</code></span></div>" +
        "</div></details>";
      body += "<div class='row adm-actions'>" +
        "<button type='button' class='ghost' data-admclose>Annulla</button>" +
        "<button type='button' class='primary' data-admpreview>Verifica modifiche</button>" +
        (rec ? "<button type='button' class='ghost danger' data-admrevoca>Revoca autorizzazioni…</button>" : "") +
        "</div>";
      return head + "<div class='dash-sec-body-static adm-body'>" + body + "</div></div>";
    }
    if (o.phase === "preview") {
      return head +
        "<div class='dash-sec-body-static adm-body'>" +
        admPreviewMainView(o, false) +
        "<div class='row adm-actions'>" +
        "<button type='button' class='ghost' data-admbackform>Torna alla modifica</button>" +
        "<button type='button' class='primary' data-admapply>Conferma modifiche</button>" +
        "</div></div>" +
        "</div>";
    }
    if (o.phase === "revoke") {
      return head +
        "<div class='dash-sec-body-static adm-body'>" +
        "<h3 class='dash-h3'>Revoca — conseguenze</h3>" +
        admRevocationConsequences() +
        "<div class='dim dash-memnote'>La revoca è DISTINTA dalla modifica ordinaria: rimuove il record di amministrazione di questa identità (l'identità torna alla policy host — fail closed: nessuna degradazione silenziosa verso un consenso).</div>" +
        "<div class='row adm-actions'>" +
        "<button type='button' class='ghost danger' data-admrevokopreview>Anteprima revoca</button>" +
        "<button type='button' class='ghost' data-admbackform>Torna alla modifica</button>" +
        "</div></div>" +
        "</div>";
    }
    if (o.phase === "revoke-preview") {
      return head +
        "<div class='dash-sec-body-static adm-body'>" +
        "<div class='dim'>Anteprima della revoca: nessuna modifica è stata ancora salvata. La conferma è legata all'identità dell'anteprima.</div>" +
        admPreviewMainView(o, true) +
        "<h3 class='dash-h3'>Conseguenze della revoca</h3>" +
        admRevocationConsequences() +
        "<div class='row adm-actions'>" +
        "<button type='button' class='ghost danger' data-admrevokeapply>Conferma revoca</button>" +
        "<button type='button' class='ghost' data-admbackform>Annulla</button>" +
        "</div></div>" +
        "</div>";
    }
    if (o.phase === "refusal") {
      var code = o.error ? o.error.code : "?";
      var text = o.error ? o.error.text : "";
      return head +
        "<div class='dash-sec-body-static adm-body'>" +
        "<div class='card'><h3>Rifiuto esplicito</h3>" +
        "<div class='dim'>codice: <code>" + esc(code) + "</code></div>" +
        "<div class='dim'>" + esc(text) + "</div>" +
        "<div class='dash-memnote'>Una NUOVA anteprima è obbligatoria: l'anteprima precedente non è più valida (cambiata / alterata / supersunta). La superficie NON ripete mai un'operazione al buio.</div>" +
        "<div class='row adm-actions' style='margin-top:10px'><button type='button' class='ghost' data-admbackform>Torna alla modifica (nuova verifica)</button></div>" +
        "</div></div>" +
        "</div>";
    }
    if (o.phase === "receipt") {
      var res = o.result || {};
      var entries = Array.isArray(res.entries) ? res.entries : [];
      var persR = admPersonFor(o.subject);
      // P17-R17 (UI20 — Salvataggio): the ✅ banner is shown ONLY when
      // the effective authority was ACTUALLY verified: the receipt rides
      // the AUTHORITATIVE re-read (BC06) — the re-read is present AND the
      // correlated audit is complete. An incomplete audit is a VISIBLE
      // anomaly (BC06), never a silent ✅.
      var verified = Array.isArray(res.entries) && res.auditIncomplete !== true;
      var banner = verified
        ? "<div class='adm-receipt-ok' role='status'>\u2705 " + esc(o.revoked ? "Autorizzazione revocata e verificata" : "Permessi di " + persR.name + " aggiornati e verificati") + "</div>"
        : "<div class='adm-receipt-warn' role='alert'>\u26A0\uFE0F Applicazione completata con verifiche incomplete — anomalìa visibile (la riconciliazione è verificabile nei Dettagli tecnici).</div>";
      var html = head +
        "<div class='dash-sec-body-static adm-body'>" +
        "<div class='card'><h3>" + (o.revoked ? "Riscontro — revoca applicata" : "Riscontro — applicazione verificata") + "</h3>" +
        banner +
        "<div class='dash-line'><span class='dim'>esito</span><span>" + (o.revoked ? "Autorizzazione revocata e verificata" : "Permessi aggiornati e verificati") + "</span></div>";
      if (o.revoked) {
        // P17-R17 (UI20 — Revoca): the VERTICAL BLOCKS (the capability
        // removed — derived from the ACTUAL record; the already-open
        // conversations; the acquired info is NOT eliminated).
        html += "<div class='adm-cons' data-admcons>" +
          (o.revokedRec ? admConsBlock(persR.name + " non può più", admRevokedCapabilityText(o.revokedRec)) : "") +
          admConsBlock("La modifica riguarda anche le conversazioni già aperte", "Le conversazioni già aperte non ottengono nuove operazioni privilegiate: ogni nuova richiesta viene rivalutata e la revoca è rispettata subito.") +
          admConsBlock("Informazioni precedentemente salvate", "Le informazioni precedentemente salvate non vengono eliminate: la revoca impedisce le nuove acquisizioni, non cancella il passato.") +
          "</div>";
      }
      html += "<div class='dim dash-memnote'>Il riscontro cavalca la RI-LETTURA autorevole restituita dall'applicazione: mai un'eco lato client. Una risposta perduta dopo il commit è riconciliata con la ri-lettura — MAI con un replay cieco.</div>" +
        "<details class='dash-sec adm-tech' data-admtech><summary><span class='dash-sec-title'>Dettagli tecnici (riscontro)</span><span class='dash-sec-count'>⌄</span></summary><div class='dash-sec-body'>" +
        "<div class='dash-line'><span class='dim'>versione (CAS)</span><span><code>" + esc(String(res.version)) + "</code></span></div>" +
        "<div class='dash-line'><span class='dim'>contentHash</span><span><code>" + esc(String(res.contentHash)) + "</code></span></div>" +
        "<div class='dash-line'><span class='dim'>record nel documento</span><span>" + entries.length + "</span></div>" +
        "<div class='dash-line'><span class='dim'>audit completo</span><span>" + (res.auditIncomplete === false ? "sì (evento correlato scritto nel registro host)" : (res.auditIncomplete === true ? "NO — anomalìa visibile (riobbligata: la riconciliazione è verificabile)" : "sconosciuto")) + "</span></div>" +
        "<div class='dash-line'><span class='dim'>invalidazione host-autenticata</span><span>" + (res.invalidated === true ? "pushata (evento administration.invalidated)" : (res.invalidated === false ? "NON pushata (anomalìa visibile)" : "—")) + "</span></div>" +
        "</div></details>" +
        "<div class='row adm-actions' style='margin-top:10px'><button type='button' class='ghost' data-admclose>Torna ai permessi</button></div>" +
        "</div></div>" +
        "</div>";
      return html;
    }
    return head + "<div class='dim'>fase editor sconosciuta</div></div>";
  }
  /** The checkbox -> canonical-field sync (the ORDINARY flow rides the
   *  checkboxes; the canonical fields stay the single source of truth the
   *  proposal reads). Checking ADDS the canonical token (plus the implied
   *  action tokens of the group); unchecking REMOVES them (the implied
   *  tokens follow the GROUP state: any checked peer keeps them). */
  function admSyncFieldFromCheck(ck) {
    var fieldId = ck.getAttribute("data-admck-field");
    var token = ck.getAttribute("data-admck-token");
    var field = document.getElementById(fieldId);
    if (!field || !token) return;
    var list = admSplitList(field.value);
    var idx = list.indexOf(token);
    if (ck.checked && idx < 0) list.push(token);
    if (!ck.checked && idx >= 0) list.splice(idx, 1);
    field.value = list.join(",");
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
    var implies = ck.getAttribute("data-admck-implies");
    if (!implies) return;
    var strat = document.getElementById("adm-strumenti");
    if (!strat) return;
    var slist = admSplitList(strat.value);
    var groupAttr = ck.getAttribute("data-admck-group");
    implies.split(",").forEach(function (tok) {
      var inGroup = false;
      if (groupAttr) {
        var peers = document.querySelectorAll("[data-admck-group='" + groupAttr + "']");
        for (var i = 0; i < peers.length; i++) { if (peers[i].checked) { inGroup = true; break; } }
      } else { inGroup = ck.checked; }
      var si = slist.indexOf(tok);
      if (inGroup && si < 0) slist.push(tok);
      if (!inGroup && si >= 0) slist.splice(si, 1);
    });
    strat.value = slist.join(",");
    strat.dispatchEvent(new Event("input", { bubbles: true }));
    strat.dispatchEvent(new Event("change", { bubbles: true }));
  }
  // ---- BC04 (REV-G-001-61): the stale-response guard + the
  // invalidation entry point. EVERY load captures its epoch BEFORE the
  // request; a response arriving AFTER a newer load (or AFTER an
  // invalidation) is DISCARDED and NEVER re-populates the screen. The
  // previously-viewed privileged data is REMOVED at an invalidation or
  // at a denial (fail closed) — the screen NEVER keeps privileged
  // information without a current host projection.
  /** Invalidate the dashboard state: bump the epoch (EVERY in-flight
   *  load is discarded — a late response belonging to a PREVIOUS
   *  authorization can NEVER re-populate the screen) and REMOVE the
   *  projection (the privileged data is NEVER kept after an
   *  invalidation or a denial). */
  function dashInvalidate() {
    DASH.epoch++;
    DASH.m = null;
    DASH.person = null;
    DASH.filter = null;
  }
  /** The explicit NON-privileged state rendered after an invalidation
   *  (the previously-viewed privileged information is GONE; a fresh
   *  projection arrives only from a NEW host-config resolution — never
   *  from a late response). */
  function renderDashInvalidated(host) {
    if (!host) return;
    host.innerHTML = "<h2 class='dash-h'>Permessi</h2>" +
      "<div class='card'><h3>Proiezione non corrente</h3>" +
      "<div class='dim'>Le informazioni privilegiate precedentemente visualizzate sono state RIMOSE: l'invalidazione (o il diniego) e' stata ricevuta e la proiezione non e' piu' corrente. Una nuova proiezione arriva solo da una nuova risoluzione host — mai da una risposta tardiva appartenente alla precedente autorizzazione.</div></div>";
  }
  // The FIVE presentation states — the INTERNAL vocabulary is unchanged
  // (assigned / effectively_available / subordinate_to_approval / revoked /
  // capability_temporarily_unavailable); the UI labels are REDUCED and each
  // state carries BOTH a text label AND an accessible symbol.
  var DASH_STATE_UI = {
    assigned: { label: "Non assegnato", sym: "\u25C6", cls: "dash-st-assigned", why: "Non assegnato: grant assente dallo stato host per questa riga (nessuna rivendicazione di disponibilita'). L'assenza di un grant NON e' una revoca." },
    effectively_available: { label: "Disponibile", sym: "\u2713", cls: "dash-st-ok", why: "Disponibile: autorizzato e risorsa presente ora." },
    subordinate_to_approval: { label: "Richiede approvazione", sym: "\u23F3", cls: "dash-st-warn", why: "Richiede approvazione: il dispositivo non e' fidato, ogni uso va approvato." },
    revoked: { label: "Revocato", sym: "\u2715", cls: "dash-st-err", why: "Revocato: revoca DIMOSTRATA dai segnali host (grant assente dallo stato live AUTH-06 o recheck live rifiutato). L'assenza di una policy NON e' prova di revoca." },
    capability_temporarily_unavailable: { label: "Temporaneamente indisponibile", sym: "\u2298", cls: "dash-st-off", why: "Temporaneamente indisponibile: il dispositivo della risorsa e' momentaneamente offline." }
  };
  // The FROZEN refusal codes mapped to SHORT Italian labels (presentation
  // only; the raw frozen code stays visible in "Dettagli tecnici" — the
  // internal vocabulary is NEVER altered).
  // BC01 (REV-G-001-60): "no applicable policy" and "policy unavailable"
  // are NOT revocations — they are explicit refusals with their own labels.
  var DASH_DENIAL_LABELS = {
    policy_unavailable: "Accesso negato · Stato non verificabile",
    no_applicable_policy: "Nessun accesso autorizzato",
    privileged_action_without_applicable_policy: "Azione privilegiata senza policy",
    action_not_allowed: "Azione non consentita",
    group_not_authorized: "Gruppo non autorizzato",
    recipient_whitelist_missing: "Destinatari non dichiarati",
    recipient_not_authorized: "Destinatario non autorizzato",
    recipient_required_but_absent: "Destinatario richiesto",
    device_not_authorized: "Dispositivo non autorizzato",
    memory_namespace_not_readable: "Memoria non leggibile",
    memory_namespace_not_writable: "Memoria non scrivibile"
  };
  var DASH_PER_CAT = ["conversational_access", "memory_read", "memory_write", "tool_access", "device_control", "communications"];
  function dashCat(m, id) {
    var c = null;
    (m.categories || []).forEach(function (x) { if (x.id === id) c = x; });
    return c;
  }
  /** An ABBREVIATED but DISTINGUISHABLE host-verified identifier (used only
   *  when NO host-verified alias exists — NEVER a message-borne name). */
  function dashAbbrev(id) {
    var s = String(id == null ? "" : id);
    var at = s.indexOf("@");
    var local = at >= 0 ? s.slice(0, at) : s;
    var dom = at >= 0 ? s.slice(at) : "";
    if (local.length <= 16) return s;
    return local.slice(0, 6) + "\u2026" + local.slice(-10) + dom;
  }
  /** The host-maintained display lookup (the gate `display` maps; keys are
   *  host-verified binding dimensions). ABSENT entry => "Contatto sconosciuto"
   *  on the card face (the full + masked identifier live in the expandable
   *  detail; a profile is NEVER inferred from permission similarity). */
  function dashDisplay(row, kind) {
    var maps = (DASH.m && DASH.m.display) || {};
    var map = kind === "names" ? maps.names : maps.profiles;
    if (!map) return null;
    var keys = [row.conversation, row.sender, row.account, row.subject];
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (k && map[k]) return map[k];
    }
    return null;
  }
  function dashChannelOf(row) {
    var acct = String(row.account || "");
    if (acct.indexOf("s.whatsapp.net") >= 0) return "WhatsApp";
    if (acct.indexOf("whatsapp") >= 0) return "WhatsApp";
    var at = acct.indexOf("@");
    return at > 0 ? acct.slice(at + 1) : (acct || "—");
  }
  // ---- BC05 (REV-G-001-61): device-availability discipline. The LIVE
  // connection-status feed is NOT wired in this baseline (an explicit P16
  // limitation — NEVER simulated): the host device projection
  // (hostDevices = the registry/profiles state the gateway projects) IS
  // the host signal. Registry presence WITHOUT a verified connection
  // NEVER demonstrates availability, and the "accessi effettivamente
  // disponibili" accounting NEVER counts an operation that requires a
  // device whose reachability is UNKNOWN.
  /** The resource device of a row (the grant's device for tool rows; the
   *  target device for device-control rows); undefined => the operation
   *  requires NO device. */
  function dashRowDevice(r) {
    if (r.grantRef) return r.grantRef.deviceId;
    if (r.category === "device_control" && String(r.target).indexOf("device:") === 0) {
      var parts = String(r.target).split(":");
      return parts.length >= 2 ? parts[1] : undefined;
    }
    return undefined;
  }
  /** The reachability class of a device from the HOST signal ONLY:
   *  "verified-online" / "verified-offline" / "absent" (host signal
   *  absent => the state is NOT verifiable). */
  function dashDeviceReachability(deviceId) {
    var devs = (DASH.m && Array.isArray(DASH.m.hostDevices)) ? DASH.m.hostDevices : null;
    if (!devs) return "absent";
    for (var i = 0; i < devs.length; i++) {
      if (devs[i].id === deviceId) {
        if (devs[i].online === true) return "verified-online";
        if (devs[i].online === false) return "verified-offline";
        return "absent";
      }
    }
    return "absent";
  }
  /** A row counts as an EFFECTIVE access ONLY when it requires NO device
   *  OR its device's reachability is verified-ONLINE (BC05: an operation
   *  requiring an UNKNOWN-reachability device is NEVER counted). */
  function dashRowReachable(r) {
    var dev = dashRowDevice(r);
    if (!dev || dev === "(none)") return true;
    return dashDeviceReachability(dev) === "verified-online";
  }
  // ---- BC01 (REV-G-001-60): revocation semantics — presentation mapping
  // from the EXISTING evidence ONLY (no new authorization registry/store).
  // The absence of an applicable policy ALONE does not prove a revocation:
  //   - the "Revocato" label + the "Revocati" counter ride ONLY the
  //     demonstrated revocation (the projection's `revoked` state, derived
  //     from the AUTH-06 shape: the row's grant entry absent from the LIVE
  //     grants, or the live recheck refusing a revoked grant);
  //   - a row whose refusal is a POLICY ABSENCE (no_applicable_policy /
  //     policy_unavailable) is NEVER a demonstrated revocation, even when
  //     the derived state says `revoked` (the grant was never reachable by
  //     that principal anyway — the refusal is the operative evidence);
  //   - the display-map PROFILE LABEL is never evidence of revocation.
  var DASH_POLICY_ABSENT_DENIALS = { no_applicable_policy: true, policy_unavailable: true };
  function dashDemonstratedRevocation(r) {
    return !!(r && r.state === "revoked" && !(r.denial && DASH_POLICY_ABSENT_DENIALS[r.denial]));
  }
  /** The masked form of a host-verified identifier (shown ONLY inside the
   *  expandable detail — "partially-masked identifier available when
   *  needed"; NEVER on the card face). */
  function dashMaskedIdent(id) {
    var s = String(id == null ? "" : id);
    if (s.length <= 12) return s.slice(0, 3) + "\u2022\u2022\u2022";
    return s.slice(0, 6) + "\u2022\u2022\u2022\u2022\u2022\u2022" + s.slice(-4);
  }
  /** A SHORT, STABLE disambiguator for namesakes (deterministic over the
   *  host-verified subject — never message-borne). */
  function dashDisambigToken(subject) {
    var s = String(subject == null ? "" : subject);
    var h = 5381;
    for (var i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    return "#" + h.toString(36).slice(0, 4);
  }
  /** The card/panel NAME: the host-maintained display alias when present,
   *  otherwise "Contatto sconosciuto" (an authenticated sender CAN be
   *  perfectly unknown to the owner — identity verification and alias
   *  presence are DISTINCT facts; a profile is NEVER inferred from
   *  permission similarity). Namesakes get the stable disambiguator. */
  function dashPersonName(p, people) {
    var alias = dashDisplay(p.first, "names");
    var name = alias || "Contatto sconosciuto";
    if (people && people.length) {
      var same = 0;
      people.forEach(function (x) { if ((dashDisplay(x.first, "names") || "Contatto sconosciuto") === name) same++; });
      if (same > 1) name += " " + dashDisambigToken(p.subject);
    }
    return name;
  }
  /** The DECISION chip — the authority decision, kept SEPARATE from the
   *  operational availability state (DENY and ASSEGNATI are NEVER presented
   *  ambiguously on the same row: a denial shows the refusal, a state chip
   *  is shown only for ALLOWED rows). */
  function dashDecisionChip(r) {
    if (r.allowed) return "<span class='dash-dec dash-dec-ok' role='img' aria-label='Consentito'>\u2713 Consentito</span>";
    var code = r.denial ? String(r.denial) : "";
    var lab = code && DASH_DENIAL_LABELS[code] ? DASH_DENIAL_LABELS[code] : "Negato";
    return "<span class='dash-dec dash-dec-no' role='img' aria-label='Negato: " + esc(lab) + "' title='Rifiuto esplicito del host (codice nei Dettagli tecnici)'>\u2715 " + esc(lab) + "</span>";
  }
  /** The OPERATIONAL STATE chip (the FIVE states; only meaningful for
   *  ALLOWED rows). Each state: text label + accessible symbol + color. */
  function dashStateChip(state) {
    if (!state || !DASH_STATE_UI[state]) return "<span class='dim'>—</span>";
    var s = DASH_STATE_UI[state];
    return "<span class='dash-state " + s.cls + "' role='img' aria-label='" + esc(s.label) + "' title='" + esc(s.why) + "'><span class='dash-sym' aria-hidden='true'>" + s.sym + "</span> " + esc(s.label) + "</span>";
  }
  /** One compact permission row (target + decision + state). Long technical
   *  reasons NEVER expand the row — they live in "Dettagli tecnici". */
  function dashRowLine(r, opts) {
    opts = opts || {};
    var target = String(r.target || "");
    if (opts.shortTarget && target.indexOf("reply->") === 0) target = "risposta alla chat originale";
    if (target.indexOf("device:") === 0) target = "dispositivo: " + target.slice(7).replace(":status", "");
    var stateChip = r.allowed ? dashStateChip(r.state) : "<span class='dim dash-nd' title='Stato operativo non applicabile a una negazione esplicita'>n/d</span>";
    return "<div class='dash-line'>" +
      "<span class='dash-line-target' title='" + esc(String(r.target || "")) + "'>" + esc(target) + "</span>" +
      "<span class='dash-line-chips'>" + dashDecisionChip(r) + stateChip + "</span>" +
      "</div>";
  }
  /** Collect the persons (distinct host-verified subjects across the SIX
   *  binding-level categories; administration is host state, not a person). */
  function dashPeople(m) {
    var order = [];
    var bySubject = {};
    DASH_PER_CAT.forEach(function (cid) {
      var c = dashCat(m, cid);
      if (!c) return;
      (c.rows || []).forEach(function (r) {
        if (!bySubject[r.subject]) { bySubject[r.subject] = { subject: r.subject, rows: [], first: r }; order.push(r.subject); }
        bySubject[r.subject].rows.push(r);
      });
    });
    return order.map(function (k) { return bySubject[k]; });
  }
  /** R3.2 (REV-G-001-60): the QUANTITATIVE synthesis of one person's states —
   *  chips of the form "N <stato>" derived from the person's OWN rows
   *  (allowed rows by internal state; demonstrated revocations; explicit
   *  refusals by frozen denial code with the BC01 labels). One specific
   *  limitation NEVER appears to concern the whole identity. */
  function dashPersonSynthesis(p) {
    var chips = [];
    var stateN = {};
    var denialN = {};
    var revN = 0;
    p.rows.forEach(function (r) {
      if (dashDemonstratedRevocation(r)) { revN++; return; }
      if (!r.allowed) {
        var code = r.denial ? String(r.denial) : "(senza codice)";
        denialN[code] = (denialN[code] || 0) + 1;
        return;
      }
      if (r.state) stateN[r.state] = (stateN[r.state] || 0) + 1;
    });
    // Singular/plural forms (the verdict example: "4 disponibili · 1
    // richiede approvazione").
    var PLURAL = {
      effectively_available: ["disponibile", "disponibili"],
      subordinate_to_approval: ["richiede approvazione", "richiede approvazione"],
      capability_temporarily_unavailable: ["temporaneamente indisponibile", "temporaneamente indisponibili"],
      assigned: ["non assegnato", "non assegnati"]
    };
    ["effectively_available", "subordinate_to_approval", "capability_temporarily_unavailable", "assigned"].forEach(function (st) {
      var n = stateN[st] || 0;
      if (n > 0) {
        var ui = DASH_STATE_UI[st];
        var forms = PLURAL[st];
        chips.push({ text: n + " " + (n === 1 ? forms[0] : forms[1]), sym: ui.sym, cls: ui.cls, why: ui.why });
      }
    });
    if (revN > 0) chips.push({ text: revN + " revocat" + (revN === 1 ? "o" : "i"), sym: "\u2715", cls: "dash-st-err", why: DASH_STATE_UI.revoked.why });
    Object.keys(denialN).forEach(function (code) {
      var lab = DASH_DENIAL_LABELS[code] || "Negato";
      var n = denialN[code];
      chips.push({ text: lab + " (" + n + ")", sym: "\u2715", cls: "dash-st-err", why: "Rifiuto esplicito del host (codice congelato: " + code + "); il codice completo resta nei Dettagli tecnici." });
    });
    return chips;
  }
  /** R3.3 (REV-G-001-60): the presentation-only FILTER predicates of the
   *  Persone view (a filter NEVER changes an authority: it only narrows what
   *  the read-only projection shows). */
  function dashPersonMatchesFilter(p, f) {
    if (!f) return true;
    if (f === "persone") return true;
    if (f === "attivi") return p.rows.some(function (r) { return r.allowed && r.state === "effectively_available"; });
    if (f === "approv") return p.rows.some(function (r) { return r.state === "subordinate_to_approval"; });
    if (f === "revocati") return p.rows.some(dashDemonstratedRevocation);
    return true;
  }
  /** The COUNTERS row — EVERY value is derived from the REAL projection
   *  matrix rows (NEVER hardcoded). BC01 (REV-G-001-60): the "Revocati"
   *  counter counts ONLY the demonstrated revocations (the AUTH-06 shape:
   *  the row's grant entry absent from the LIVE grants state, or the live
   *  recheck refusing a revoked grant) — NEVER the no-applicable-policy
   *  case, and NEVER the display-map profile label. */
  function dashCounters(m) {
    var people = dashPeople(m);
    var attivi = 0, approv = 0, revocN = 0;
    DASH_PER_CAT.forEach(function (cid) {
      var c = dashCat(m, cid);
      if (!c) return;
      (c.rows || []).forEach(function (r) {
        // BC05: the "accessi effettivamente disponibili" accounting NEVER
        // counts an operation requiring a device whose reachability is
        // UNKNOWN (the live connection-status feed is NOT wired — an
        // explicit P16 limitation; registry presence alone NEVER
        // demonstrates availability).
        if (r.allowed && r.state === "effectively_available" && dashRowReachable(r)) attivi++;
        if (r.state === "subordinate_to_approval") approv++;
        // BC01: ONLY the demonstrated revocations are counted (the
        // policy-absence refusals are NEVER revocations).
        if (dashDemonstratedRevocation(r)) revocN++;
      });
    });
    return { persone: people.length, attivi: attivi, approv: approv, revocati: revocN };
  }
  /** R3.3 (REV-G-001-60): the counter tiles are BUTTONS that filter the
   *  Persone view (presentation-only). The active filter is marked with
   *  aria-pressed; clicking the active filter (or "Persone") clears it. */
  function dashCounterTile(n, label, cls, filter) {
    var on = DASH.filter === filter;
    return "<button type='button' class='dash-counter" + (cls ? " " + cls : "") + "' data-dashfilter='" + filter + "' aria-pressed='" + (on ? "true" : "false") + "' title='Filtra la vista Persone: " + esc(label) + "'><span class='dash-cnum'>" + n + "</span><span class='dash-clab' style='display:block'>" + esc(label) + "</span></button>";
  }
  // ---- The person detail (desktop: side panel; mobile: dedicated screen) ----
  function dashDetailSection(title, rows, opts) {
    opts = opts || {};
    var inner = rows.length
      ? rows.map(function (r) { return dashRowLine(r, opts); }).join("")
      : "<div class='dim dash-emptyline'>nessuna riga proiettata</div>";
    return "<details class='dash-sec'" + (opts.open ? " open" : "") + "><summary><span class='dash-sec-title'>" + esc(title) + "</span><span class='dash-sec-count'>" + rows.length + "</span></summary><div class='dash-sec-body'>" + inner + "</div></details>";
  }
  function dashTechnicalDetails(p) {
    var tech = p.rows.map(function (r) {
      return "<div class='dash-techrow'>" +
        "<div class='dash-tech-cat'>" + esc(r.category) + "</div>" +
        "<div class='dim dash-tech-line'>target: <code>" + esc(String(r.target || "")) + "</code></div>" +
        "<div class='dim dash-tech-line'>decisione: " + (r.allowed ? "ALLOW" : "DENY") + (r.denial ? " — <code>" + esc(String(r.denial)) + "</code>" : "") + "</div>" +
        "<div class='dim dash-tech-line'>stato: " + esc(r.state || "(nessuno)") + "</div>" +
        (r.scopeKey ? "<div class='dim dash-tech-line'>namespace/scope: <code>" + esc(String(r.scopeKey)) + "</code></div>" : "") +
        (r.grantRef ? "<div class='dim dash-tech-line'>grant: <code>" + esc(r.grantRef.deviceId + " / " + r.grantRef.tool) + "</code></div>" : "") +
        "<div class='dim dash-tech-line'>provenienza: " + esc(String(r.reason || "")) + "</div>" +
        "</div>";
    }).join("");
    var idRows = p.rows[0] ? [
      ["principal (host-verified)", p.subject],
      ["identificatore (parzialmente mascherato)", dashMaskedIdent(p.first.conversation || p.subject)],
      ["account", p.first.account],
      ["sender", p.first.sender || "(assente — binding a livello account)"],
      ["conversation", p.first.conversation],
      ["tipo", p.first.isGroup ? "gruppo" : "DM"],
      ["canale", dashChannelOf(p.first)]
    ] : [];
    return "<details class='dash-sec dash-tech'><summary><span class='dash-sec-title'>Dettagli tecnici</span><span class='dash-sec-count'>⌄</span></summary><div class='dash-sec-body'>" +
      "<div class='dash-techid'>" + idRows.map(function (kv) { return "<div class='dash-tech-line'><span class='dim'>" + esc(kv[0]) + ":</span> <code>" + esc(String(kv[1])) + "</code></div>"; }).join("") + "</div>" +
      "<div class='dim dash-tech-line'>BC01: il profilo non è mai dedotto dalla somiglianza delle permissioni; un ruolo precedente DOCUMENTATO dal host è presentato come “Profilo precedente: <ruolo>”; senza evidenza sufficiente la superficie mostra “Nessun profilo attivo”. L'etichetta di profilo NON afferma mai una revoca non dimostrata.</div>" +
      "<div class='dash-techlist'>" + tech + "</div>" +
      "</div></details>";
  }
  function dashPersonPanel(p, people) {
    var name = dashPersonName(p, people);
    var profile = dashDisplay(p.first, "profiles");
    var synth = dashPersonSynthesis(p);
    var conv = p.rows.filter(function (r) { return r.category === "conversational_access"; });
    var memR = p.rows.filter(function (r) { return r.category === "memory_read"; });
    var memW = p.rows.filter(function (r) { return r.category === "memory_write"; });
    var dev = p.rows.filter(function (r) { return r.category === "device_control"; });
    var com = p.rows.filter(function (r) { return r.category === "communications"; });
    var tools = p.rows.filter(function (r) { return r.category === "tool_access"; });
    function memRows(label, rows) {
      return "<div class='dash-memgroup'><div class='dim dash-memlabel'>" + esc(label) + "</div>" +
        (rows.length ? rows.map(function (r) { return dashRowLine(r); }).join("") : "<div class='dim dash-emptyline'>nessuna riga</div>") + "</div>";
    }
    return "<div class='dash-panel' data-dashpanel role='dialog' aria-label='Dettagli persona'>" +
      "<div class='dash-panel-head'>" +
      "<button class='dash-back' data-dashclose type='button'>&#8592; Indietro</button>" +
      "<div class='dash-panel-id'>" +
      "<div class='dash-panel-name'>" + esc(name) + "</div>" +
      "<div class='dash-panel-badges'><span class='dash-verified' role='img' aria-label='Identita verificata dal host'>&#10003; Identità verificata dal host</span>" +
      synth.map(function (c) { return "<span class='dash-state " + c.cls + "' role='img' aria-label='" + esc(c.text) + "' title='" + esc(c.why || "") + "'><span class='dash-sym' aria-hidden='true'>" + c.sym + "</span> " + esc(c.text) + "</span>"; }).join("") +
      "</div></div></div>" +
      "<div class='dash-panel-meta'>" +
      "<div class='dash-metarow'><span class='dim'>Canale</span><span>" + esc(dashChannelOf(p.first)) + (p.first.isGroup ? " · gruppo" : " · DM") + "</span></div>" +
      "<div class='dash-metarow'><span class='dim'>Profilo</span><span>" + (profile ? esc(profile) : "<span class='dim'>Nessun profilo attivo</span>") + "</span></div>" +
      "<div class='dash-metarow'><span class='dim'>Identificatore</span><span><code>" + esc(dashMaskedIdent(p.first.conversation || p.subject)) + "</code> <span class='dim'>(parzialmente mascherato — il completo resta nei Dettagli tecnici)</span></span></div>" +
      "</div>" +
      // P17-R04 (gated): the editor entry point (Persona -> Modifica
      // permessi). The gate ABSENT => ADM.on false => the button is NOT
      // rendered (the baseline person panel stands byte-identical).
      (ADM.on ? "<div class='dash-panel-adm'><button type='button' class='primary' data-admopen='" + esc(p.subject) + "'>Modifica permessi</button><span class='dim'> editor P17: anteprima &rarr; conferma &rarr; riscontro</span></div>" : "") +
      "<div class='dash-panel-secs'>" +
      dashDetailSection("Conversazioni", conv, { open: true }) +
      "<details class='dash-sec'><summary><span class='dash-sec-title'>Memoria</span><span class='dash-sec-count'>" + (memR.length + memW.length) + "</span></summary><div class='dash-sec-body'>" +
      memRows("Lettura", memR) + memRows("Scrittura", memW) +
      "<div class='dim dash-memnote'>La lettura non implica mai la scrittura: sono due autorizzazioni distinte.</div>" +
      "</div></details>" +
      dashDetailSection("Dispositivi", dev) +
      dashDetailSection("Comunicazioni", com, { shortTarget: true }) +
      dashDetailSection("Strumenti", tools) +
      dashTechnicalDetails(p) +
      "</div></div>";
  }
  // ---- Tab: Persone ----
  // R2 (REV-G-001-60): the card face carries ONLY the human-readable
  // identity (name / "Contatto sconosciuto" + the stable namesake
  // disambiguator + "Canale · Profilo" + the quantitative state synthesis).
  // The technical identifier moved to the expandable detail (full form +
  // partially-masked form); the card NEVER shows a 3-4-line abbreviated
  // identifier. The distinction authenticated-identity / verified-alias /
  // effective-authorization is PRESERVED: the ✓ marks the host-verified
  // identity, the name is the host-maintained alias (or "Contatto
  // sconosciuto"), the chips are the effective authorization. A profile is
  // NEVER inferred from permission similarity.
  // R3.3 (REV-G-001-60): the active counter FILTER narrows the list
  // (presentation-only).
  function dashTabPeople(m) {
    var people = dashPeople(m);
    var visible = people.filter(function (p) { return dashPersonMatchesFilter(p, DASH.filter); });
    var filterNote = "";
    if (DASH.filter) {
      var flabels = { attivi: "Accessi attivi", approv: "Da approvare", revocati: "Revocati (revoca dimostrata)" };
      filterNote = "<div class='dash-pfilter'><span>Filtro: " + esc(flabels[DASH.filter] || DASH.filter) + " — " + visible.length + " di " + people.length + " persone (sola presentazione; nessuna autorizzazione cambia).</span>" +
        "<button type='button' class='dash-filterclear' data-dashfilterclear>Rimuovi filtro</button></div>";
    }
    var cards = visible.map(function (p) {
      var name = dashPersonName(p, people);
      var profile = dashDisplay(p.first, "profiles");
      var synth = dashPersonSynthesis(p);
      var on = DASH.person === p.subject;
      var synthText = synth.length ? synth.map(function (c) { return c.text; }).join(" · ") : "—";
      var synthHtml = synth.length
        ? synth.map(function (c) { return "<span class='dash-state " + c.cls + "' role='img' aria-label='" + esc(c.text) + "' title='" + esc(c.why || "") + "'><span class='dash-sym' aria-hidden='true'>" + c.sym + "</span> " + esc(c.text) + "</span>"; }).join("")
        : "<span class='dim'>—</span>";
      return "<div class='dash-pcard" + (on ? " on" : "") + "' data-dashperson='" + esc(p.subject) + "' role='button' tabindex='0' aria-pressed='" + (on ? "true" : "false") + "' aria-label='" + esc(name) + " — " + esc(synthText) + "'>" +
        "<div class='dash-pcard-head'>" +
        "<span class='dash-avatar' aria-hidden='true'>" + esc(String(name).slice(0, 1).toUpperCase()) + "</span>" +
        "<span class='dash-pid'>" +
        "<span class='dash-pname'>" + esc(name) + " <span class='dash-verified-mini' role='img' aria-label='Identita verificata dal host' title='Identità verificata dal host: un mittente autenticato puo' essere perfettamente sconosciuto al proprietario.'>&#10003;</span></span>" +
        "<span class='dash-psub'>" + esc(dashChannelOf(p.first)) + " · " + esc(profile || "Nessun profilo attivo") + "</span>" +
        "</span>" +
        "</div>" +
        "<div class='dash-psynth'>" + synthHtml + "</div>" +
        "</div>";
    }).join("");
    var list = "<div class='dash-pgrid'>" + (cards || "<div class='dim'>nessuna persona per questo filtro — un messaggio che rivendica un'identità non concede nulla</div>") + "</div>";
    var panel = DASH.person
      ? (function () {
          var p = null;
          people.forEach(function (x) { if (x.subject === DASH.person) p = x; });
          return p ? dashPersonPanel(p, people) : "";
        })()
      : "<div class='dash-panel dash-panel-empty'><span class='dim'>Seleziona una persona per vederne i permessi.</span></div>";
    return filterNote + "<div class='dash-people-layout" + (DASH.person ? " dash-has-person" : "") + "'><div class='dash-pcol'>" + list + "</div>" + panel + "</div>";
  }
  // ---- Tab: Dispositivi ----
  function dashTabDevices(m) {
    var devs = Array.isArray(m.hostDevices) ? m.hostDevices : null;
    var seen = {};
    var rows = [];
    // Devices referenced by the projection rows (device_control targets + grants).
    DASH_PER_CAT.forEach(function (cid) {
      var c = dashCat(m, cid);
      if (!c) return;
      (c.rows || []).forEach(function (r) {
        if (r.category === "device_control" && String(r.target).indexOf("device:") === 0) {
          var parts = String(r.target).split(":");
          var id = parts.length >= 2 ? parts[1] : "";
          if (id && id !== "(none)" && !seen[id]) { seen[id] = true; rows.push({ id: id, row: r }); }
        }
        if (r.grantRef && !seen["g:" + r.grantRef.deviceId]) { seen["g:" + r.grantRef.deviceId] = true; rows.push({ id: r.grantRef.deviceId, row: r }); }
      });
    });
    var grantsByDev = {};
    (m.grants || []).forEach(function (g) { (grantsByDev[g.deviceId] = grantsByDev[g.deviceId] || []).push(g.tool); });
    var cards = rows.map(function (d) {
      var host = null;
      if (devs) devs.forEach(function (x) { if (x.id === d.id) host = x; });
      var name = (host && host.alias) || dashAbbrev(d.id);
      var online = host ? host.online : null;
      var trusted = host ? host.trusted : null;
      var tools = grantsByDev[d.id] || [];
      // BC05 (REV-G-001-61): the device-availability discipline —
      //   current connection verified => "Disponibile";
      //   disconnection verified => "Temporaneamente indisponibile";
      //   host signal absent (the device is not in the host projection)
      //   => "Stato non verificabile". A binding-scadenza signal does not
      //   exist in this baseline (documented limit); the live
      //   connection-status feed is NOT wired (explicit P16 limitation —
      //   NEVER simulated): registry presence WITHOUT a verified
      //   connection NEVER demonstrates availability.
      var availLabel = !host ? "Stato non verificabile"
        : (online === true ? "Disponibile" : (online === false ? "Temporaneamente indisponibile" : "Stato non verificabile"));
      return "<div class='dash-devcard'>" +
        "<div class='dash-devhead'><span class='dash-devname' title='" + esc(d.id) + "'>" + esc(name) + "</span>" +
        "<span class='tag " + (online === true ? "ok" : "err") + "' title='Segnale host: " + esc(host ? (online === true ? "connessione corrente verificata" : (online === false ? "disconnessione verificata" : "segnale assente")) : "segnale host assente") + "'>" + esc(availLabel) + "</span>" +
        (trusted !== null ? "<span class='tag " + (trusted ? "ok" : "wait") + "'>" + (trusted ? "fidato" : "non fidato") + "</span>" : "") +
        "</div>" +
        "<div class='dim dash-devsub'>" + esc(dashAbbrev(d.id)) + "</div>" +
        "<div class='dash-devtools'>" + (tools.length ? tools.map(function (t) { return "<span class='tag'>" + esc(t) + "</span>"; }).join("") : "<span class='dim'>nessun grant</span>") + "</div>" +
        "<div class='dim dash-devrowstate'>stato proiettato: " + dashStateChip(d.row.state) + "</div>" +
        "</div>";
    }).join("");
    return "<div class='dash-devgrid'>" + (cards || "<div class='dim'>nessun dispositivo proiettato</div>") + "</div>" +
      "<h3 class='dash-h3'>Grant permanenti (stato host, sola lettura)</h3>" +
      ((m.grants || []).length
        ? "<div class='dash-grantlist'>" + m.grants.map(function (g) { return "<div class='dash-line'><span class='dash-line-target' title='" + esc(g.deviceId) + "'>" + esc(g.tool) + " @ " + esc(dashAbbrev(g.deviceId)) + "</span></div>"; }).join("") + "</div>"
        : "<div class='dim'>nessuno</div>");
  }
  // ---- Tab: Modelli di autorizzazione (initially CLOSED) ----
  function dashTabTemplates(m) {
    return (m.templates || []).map(function (t) {
      var allow = 0, deny = 0;
      (t.categories || []).forEach(function (c) { (c.rows || []).forEach(function (r) { if (r.allowed) allow++; else deny++; }); });
      var cats = (t.categories || []).map(function (c) {
        var a = 0, d = 0;
        (c.rows || []).forEach(function (r) { if (r.allowed) a++; else d++; });
        return "<div class='dash-line'><span class='dash-line-target'>" + esc(c.label) + "</span><span class='dash-line-chips'><span class='tag ok'>" + a + " sì</span><span class='tag err'>" + d + " no</span></span></div>";
      }).join("");
      var grantRows = (t.grantRows || []).map(function (g) { return "<span class='tag'>" + esc(g.tool) + " @ " + esc(dashAbbrev(g.deviceId)) + "</span>"; }).join(" ") || "<span class='dim'>nessun grant</span>";
      var ident = (t.hostAuthorizedIdentities || []).length ? t.hostAuthorizedIdentities.map(function (x) { return "<span class='tag'>" + esc(x) + "</span>"; }).join(" ") : "<span class='dim'>vuoto — nessuna amministrazione (fail closed)</span>";
      return "<details class='dash-tpl'><summary><span class='dash-sec-title'>" + esc(t.label) + "</span><span class='dash-sec-count'><span class='tag ok'>" + allow + "</span> <span class='tag err'>" + deny + "</span></span></summary>" +
        "<div class='dash-sec-body'>" +
        "<div class='dim' style='margin-bottom:8px'>" + esc(t.description) + "</div>" +
        cats +
        "<div class='dim dash-tpl-sub'>Grant:</div><div>" + grantRows + "</div>" +
        "<div class='dim dash-tpl-sub'>Identità host autorizzate (amministrazione):</div><div>" + ident + "</div>" +
        "</div></details>";
    }).join("") || "<div class='dim'>nessun modello</div>";
  }
  // ---- Tab: Registro attività ----
  async function dashTabActivity(m) {
    var adm = dashCat(m, "administration");
    var approvals = [];
    DASH_PER_CAT.forEach(function (cid) {
      var c = dashCat(m, cid);
      if (!c) return;
      (c.rows || []).forEach(function (r) { if (r.state === "subordinate_to_approval") approvals.push(r); });
    });
    var apprHtml = approvals.length
      ? approvals.map(function (r) {
          var person = dashDisplay(r, "names") || dashAbbrev(r.conversation || r.subject);
          return "<div class='dash-line'><span class='dash-line-target'>" + esc(person) + " — " + esc(String(r.target).replace("tool:", "")) + (r.grantRef ? " @ " + esc(dashAbbrev(r.grantRef.deviceId)) : "") + "</span><span class='dash-line-chips'>" + dashStateChip(r.state) + "</span></div>";
        }).join("")
      : "<div class='dim'>nessuna richiesta di approvazione in attesa</div>";
    var auditHtml = "<div class='dim'>caricamento registro...</div>";
    try {
      var a = await rpc("logs.audit", { limit: 30 });
      auditHtml = (a && a.events && a.events.length)
        ? "<div class='dash-audit'>" + a.events.slice().reverse().map(function (ev) {
            return "<div class='dash-line'><span class='dim dash-audit-when'>" + esc(new Date(ev.at).toISOString().slice(0, 19).replace("T", " ")) + "</span><span class='dash-line-target'>" + esc(String(ev.event)) + "</span><span class='dim'>" + esc(ev.actor || "") + "</span></div>";
          }).join("") + "</div>"
        : "<div class='dim'>(vuoto)</div>";
    } catch (e2) { auditHtml = "<div class='dim'>registro non disponibile: " + esc(String(e2 && e2.message || e2)) + "</div>"; }
    return "<h3 class='dash-h3'>Richieste di approvazione (stato host)</h3><div class='dash-sec-body-static'>" + apprHtml + "</div>" +
      "<div class='dim dash-note'>Una richiesta nasce dallo stato host: un grant su un dispositivo non fidato richiede approvazione per ogni uso.</div>" +
      "<h3 class='dash-h3'>Amministrazione (host-gated)</h3><div class='dash-sec-body-static'>" +
      ((adm && adm.rows && adm.rows.length) ? adm.rows.map(function (r) { return dashRowLine(r); }).join("") : "<div class='dim'>nessuna riga</div>") + "</div>" +
      "<h3 class='dash-h3'>Registro host</h3>" + auditHtml;
  }
  // ---- The shell: heading + compact banner + counters + tabs ----
  function dashBanner(m) {
    // The COMPACT notice (UI-05): the diagnostics live inside the
    // expandable "Informazioni tecniche" — the main surface NEVER shows
    // contract-section references, internal implementation codes or the
    // repeated principal technical addresses.
    var tech = "";
    if (m.synthetic && m.synthetic.label) tech += "<div class='dash-tech-line'>" + esc(m.synthetic.label) + "</div>";
    if (m.realPlatformValidation) tech += "<div class='dash-tech-line'>real_platform_validation: " + esc(m.realPlatformValidation) + "</div>";
    tech += "<div class='dash-tech-line'>Projectione READ-ONLY dello stato host: ogni riga deriva da un'identità verificata dal host; modificare un permesso è un'azione host autenticata, mai una rivendicazione dal canale.</div>";
    tech += "<div class='dash-tech-line'>Identità host autorizzate (amministrazione): " + ((m.hostAuthorizedIdentities || []).length ? esc((m.hostAuthorizedIdentities || []).join(", ")) : "vuote — nessuna amministrazione (fail closed)") + " · amministrazione: " + (m.administrationAvailable ? "disponibile" : "non disponibile") + "</div>";
    tech += "<div class='dash-tech-line'>Vocabolario interno degli stati (invariato): ASSEGNATI / EFFETTIVAMENTE DISPONIBILI / SUBORDINATI AD APPROVAZIONE / REVOCATI / CAPABILITY TEMPORANEAMENTE INDISPONIBILI.</div>";
    tech += "<div class='dash-tech-line'>BC05: disciplina di disponibilita' dei dispositivi — connessione corrente verificata => Disponibile; disconnessione verificata => Temporaneamente indisponibile; segnale host assente => Stato non verificabile. Il feed LIVE dello stato di connessione NON e' cablato in questa baseline (limite P16 esplicito — mai simulato): la presenza nel registry SENZA una connessione verificata NON dimostra la disponibilita', e il contatore degli accessi effettivamente disponibili NON conta le operazioni il cui dispositivo ha raggiungibilita' SCONOSCIUTA.</div>";
    tech += "<div class='dash-tech-line'>BC01: l'assenza di una policy applicabile NON prova una revoca — lo stato \u201CRevocato\u201D e il contatore Revocati contemplano SOLAMENTE la revoca dimostrata (grant assente dallo stato live AUTH-06 o recheck live rifiutato); \u201CNessun accesso autorizzato\u201D e \u201CAccesso negato · Stato non verificabile\u201D sono rifiuti espliciti distinti. L'etichetta di profilo della display-map non e' mai evidenza di revoca.</div>";
    // P17-R11 (UI-15, gated): the banner is CONSISTENT with the ACTUAL
    // administration mode — while the administration surface is available
    // (ADM.on: the gate probe SUCCEEDED) the «Sola lettura» claim is
    // REPLACED by the explicit preview -> confirm -> receipt mode (the
    // «Modifica permessi» button is NO LONGER contradicted); the gate
    // ABSENT (the DEFAULT baseline) keeps the exact «Sola lettura» text
    // (the baseline banner stands byte-identical).
    var modeTxt = ADM.on
      ? "Ambiente dimostrativo · Dati sintetici · Modifica permessi: anteprima → conferma → riscontro"
      : "Ambiente dimostrativo · Dati sintetici · Sola lettura";
    return "<div class='dash-banner'>" +
      "<span class='dash-banner-txt'>\uD83E\uDDEA " + modeTxt + "</span>" +
      "<details class='dash-techinfo'><summary>Informazioni tecniche</summary><div class='dash-techinfo-body'>" + tech + "</div></details>" +
      "</div>";
  }
  function dashTabs() {
    var tabs = [["persone", "Persone"], ["dispositivi", "Dispositivi"], ["modelli", "Modelli di autorizzazione"], ["registro", "Registro attività"]];
    return "<div class='dash-tabs' role='tablist'>" + tabs.map(function (t) {
      return "<button type='button' role='tab' class='dash-tab" + (DASH.tab === t[0] ? " on" : "") + "' data-dashtab='" + t[0] + "' aria-selected='" + (DASH.tab === t[0] ? "true" : "false") + "'>" + esc(t[1]) + "</button>";
    }).join("") + "</div>";
  }
  async function loadDashboard() {
    var host = $("#v-dashboard");
    host.innerHTML = "<h2 class='sec'>Permessi</h2><div class='card'><span class='dim'>carico la proiezione...</span></div>";
    // BC04 (REV-G-001-61): the stale-response guard — EVERY load captures
    // its epoch BEFORE the request; a response arriving AFTER a newer load
    // started (e.g. a late response belonging to a PREVIOUS authorization)
    // is DISCARDED and NEVER re-populates the screen with data the
    // current authorization no longer carries.
    var epoch = ++DASH.epoch;
    var m = null;
    try { m = await rpc("dashboard.matrix", {}); } catch (e) { m = null; }
    if (epoch !== DASH.epoch) return;
    if (!m || m.experimental !== true) {
      // BC04: the projection is NOT available (the gate is absent OR the
      // request was refused / failed): the previously-viewed PRIVILEGED
      // data is REMOVED (screen + in-memory state — fail closed) and the
      // epoch is bumped so ANY older in-flight load is discarded: a late
      // response belonging to a PREVIOUS authorization can NEVER
      // re-populate the screen.
      dashInvalidate();
      host.innerHTML = "<h2 class='sec'>Permessi</h2>" +
        "<div class='card'><h3>Experimental surface disabled</h3>" +
        "<div class='dim'>The P16-D owner permission dashboard is DEFAULT-DISABLED (the p16Dashboard gate is absent). The production WebUI baseline stands unchanged (no new visible nav button). Enable it host-side through the explicit configuration gate (enabled:true) — EXPERIMENTAL only; production stays disabled pending review; confers no privileges on the frozen E001 vertical.</div></div>";
      return;
    }
    // BC04: the CURRENT projection REPLACES any previously-viewed
    // privileged data: a projection whose administration is DENIED (the
    // host-authorized set EMPTY / the operator lost the privilege at the
    // NEXT host-config resolution) renders the administration rows as
    // EXPLICIT refusals (the frozen privileged_action_without_applicable_policy
    // shape) — the stale authorized view is NEVER kept.
    DASH.m = m;
    // P17-R04 (ADDITIVE, GATED): the editor gate probe — the SAME epoch
    // discipline: a probe response arriving AFTER an invalidation is
    // DISCARDED. The gate ABSENT (default) => the probe refuses with
    // "unknown method" => the editor section is NOT rendered (the
    // baseline dashboard is byte-identical).
    var admEpochAtProbe = ADM.epoch;
    await admProbe(admEpochAtProbe);
    if (admEpochAtProbe !== ADM.epoch) return;
    // R3.4 (REV-G-001-60): the dashboard is READ-ONLY — the intro says
    // "Controlla", never "Gestisci" (changing a permission is a host-side
    // authenticated operator action).
    var html =
      "<h2 class='dash-h'>Permessi</h2>" +
      "<p class='dash-sub'>Controlla chi può interagire con OI e quali risorse può utilizzare.</p>" +
      dashBanner(m) +
      "<div id='dash-counters' class='dash-counters'></div>" +
      dashTabs() +
      "<div id='dash-body' class='dash-body'></div>";
    host.innerHTML = html;
    renderDashCounters();
    // Event delegation (single listener; re-renders replace #dash-body).
    host.onclick = function (ev) {
      var t = ev.target;
      // P17-R04 (gated): the editor actions. The gate ABSENT => these
      // attributes are NEVER rendered => the branches are unreachable
      // (the baseline dashboard stands unchanged).
      var admOpenBtn = t.closest ? t.closest("[data-admopen]") : null;
      if (admOpenBtn) {
        var admSubject = admOpenBtn.getAttribute("data-admopen");
        ADM.open = { subject: admSubject, phase: "form", preview: null, result: null, error: null, form: null, revoked: false };
        renderDashBody();
        return;
      }
      if (t.closest && t.closest("[data-admclose]")) {
        ADM.open = null;
        renderDashBody();
        return;
      }
      // P17-R17 (UI19): the EXPLICIT opening choice (the mode switch
      // re-derives the pre-fill; a conscious choice NEVER rides an
      // implicit default).
      var admModeEl = t.closest ? t.closest("[data-adm-openmode]") : null;
      if (admModeEl) {
        var admMode = admModeEl.getAttribute("data-adm-openmode");
        if (ADM.open && admMode) { ADM.open.mode = admMode; ADM.open.form = null; }
        renderDashBody();
        return;
      }
      if (t.closest && t.closest("[data-admbackform]")) {
        if (ADM.open) { ADM.open.phase = "form"; ADM.open.preview = null; ADM.open.error = null; }
        renderDashBody();
        return;
      }
      if (t.closest && t.closest("[data-admpreview]")) {
        if (ADM.open) admRunPreview(ADM.open);
        return;
      }
      if (t.closest && t.closest("[data-admapply]")) {
        if (ADM.open && ADM.open.preview) admRunApply(ADM.open);
        return;
      }
      if (t.closest && t.closest("[data-admrevoca]")) {
        if (ADM.open) { ADM.open.phase = "revoke"; ADM.open.preview = null; ADM.open.error = null; }
        renderDashBody();
        return;
      }
      if (t.closest && t.closest("[data-admrevokopreview]")) {
        if (ADM.open) admRunRevokePreview(ADM.open);
        return;
      }
      if (t.closest && t.closest("[data-admrevokeapply]")) {
        if (ADM.open && ADM.open.preview) admRunRevokeApply(ADM.open);
        return;
      }
      if (t.closest && t.closest("[data-dashreload]")) {
        loadDashboard();
        return;
      }
      // R3.3 (REV-G-001-60): the counters are presentation-only FILTERS of
      // the Persone view (clicking the active filter clears it; no authority
      // changes — the projection is read-only either way).
      var clearBtn = t.closest ? t.closest("[data-dashfilterclear]") : null;
      if (clearBtn) {
        DASH.filter = null;
        renderDashCounters();
        renderDashBody();
        return;
      }
      var filterBtn = t.closest ? t.closest("[data-dashfilter]") : null;
      if (filterBtn) {
        var f = filterBtn.getAttribute("data-dashfilter");
        DASH.filter = (DASH.filter === f || f === "persone") ? null : f;
        DASH.tab = "persone";
        DASH.person = null;
        renderDashCounters();
        renderDashBody();
        return;
      }
      var tabBtn = t.closest ? t.closest("[data-dashtab]") : null;
      if (tabBtn) {
        DASH.tab = tabBtn.getAttribute("data-dashtab");
        if (DASH.tab !== "persone") DASH.person = null;
        renderDashBody();
        return;
      }
      var pCard = t.closest ? t.closest("[data-dashperson]") : null;
      if (pCard) {
        var subj = pCard.getAttribute("data-dashperson");
        DASH.person = DASH.person === subj ? null : subj;
        renderDashBody();
        return;
      }
      if (t.closest && t.closest("[data-dashclose]")) {
        DASH.person = null;
        renderDashBody();
      }
    };
    // P17-R11 (gated): the ORDINARY-FLOW checkbox sync — the checkboxes
    // ride the canonical fields (the single source of truth the proposal
    // reads); the handler fires ONLY on the data-admck elements (rendered
    // ONLY while the ADM-gated editor is open — the baseline dashboard has
    // NO such element => the handler is inert).
    host.onchange = function (ev) {
      if (!ADM.on) return;
      var t = ev.target;
      var ck = t && t.closest ? t.closest("[data-admck]") : null;
      if (ck && ck.type === "checkbox") admSyncFieldFromCheck(ck);
    };
    // Keyboard access for the person cards (Enter/Space).
    host.onkeydown = function (ev) {
      if ((ev.key === "Enter" || ev.key === " ") && ev.target && ev.target.closest) {
        var pCard = ev.target.closest("[data-dashperson]");
        if (pCard) {
          ev.preventDefault();
          var subj = pCard.getAttribute("data-dashperson");
          DASH.person = DASH.person === subj ? null : subj;
          renderDashBody();
        }
      }
    };
    await renderDashBody();
  }
  function renderDashCounters() {
    var el = $("#dash-counters");
    if (!el || !DASH.m) return;
    var c = dashCounters(DASH.m);
    el.innerHTML =
      dashCounterTile(c.persone, "Persone", "", "persone") +
      dashCounterTile(c.attivi, "Accessi attivi", "dash-c-ok", "attivi") +
      dashCounterTile(c.approv, "Da approvare", "dash-c-warn", "approv") +
      dashCounterTile(c.revocati, "Revocati", "dash-c-err", "revocati");
  }
  async function renderDashBody() {
    var body = $("#dash-body");
    if (!body || !DASH.m) return;
    // P17-R04 (gated): the editor subview REPLACES the tab body while the
    // editor is open (the gate ABSENT => ADM.open stays null => the tab
    // bodies stand unchanged — byte-identical baseline).
    if (ADM.open) { body.innerHTML = admEditorHtml(); return; }
    if (DASH.tab === "persone") body.innerHTML = dashTabPeople(DASH.m);
    else if (DASH.tab === "dispositivi") body.innerHTML = dashTabDevices(DASH.m);
    else if (DASH.tab === "modelli") body.innerHTML = dashTabTemplates(DASH.m);
    else if (DASH.tab === "registro") body.innerHTML = await dashTabActivity(DASH.m);
  }

  // ---- P18-D (gated, DEFAULT-OFF): the OFFLINE WhatsApp CONNECTION
  // DASHBOARD. The whatsappTransport gate ABSENT (default) => the probe
  // refuses with "unknown method" => WA stays OFF, the nav button stays
  // HIDDEN and the section is NEVER rendered (the production baseline
  // stands byte-identical). PRESENT => the additive connection dashboard
  // renders the THREE contract states over the GATED transport RPCs
  // (whatsapp.transport.status / .pair / .disassociate):
  //   - Non collegato (disconnected): "Collega WhatsApp" arms the pairing.
  //   - Associazione (pairing): the SYNTHETIC QR (OI-P18-SYNTHETIC-QR
  //     marker) rendered as a LOCAL visual block, clearly labeled
  //     synthetic — it is NOT a real WhatsApp QR and is UNUSABLE for real
  //     association — plus "Annulla".
  //   - Connesso (connected): the masked account, the last verified sync
  //     and the authorized interlocutors, plus "Disconnetti".
  // The LATE-RESPONSE discipline EXTENDS to this surface (the SAME epoch
  // guard as ADM): EVERY request captures its epoch BEFORE the call; a
  // response arriving AFTER an invalidation (or a newer action) is
  // DISCARDED and NEVER re-populates the screen. The QR payload is
  // LOCAL-only: never persisted, never re-derivable after a reload.
  var WA = { on: false, status: null, epoch: 0, denied: "", qr: null, qrExpiresAt: 0, pendingResume: false, autoTimer: 0 };

  /** The connection-dashboard gate probe (the SAME epoch discipline as
   *  admProbe): the gate ABSENT (default) => the router refuses with
   *  "unknown method" => WA stays OFF and the section is NOT rendered
   *  (the baseline is byte-identical). The gate PRESENT but the transport
   *  NOT composed => an EXPLICIT fail-closed refusal notice. */
  function waProbe(epochAtCall) {
    return rpc("whatsapp.transport.status", {}).then(function (st) {
      if (epochAtCall !== WA.epoch) return false; // late probe response: discarded
      WA.on = true;
      WA.status = st && typeof st === "object" ? st : null;
      WA.denied = "";
      return true;
    }).catch(function (err) {
      if (epochAtCall !== WA.epoch) return false;
      var s = String(err == null ? "" : err);
      WA.on = false;
      WA.status = null;
      WA.qr = null;
      WA.denied = /unknown method/.test(s) ? "" : s;
      return false;
    });
  }

  /** The explicit NON-connected state rendered after the host WS close
   *  (fail closed): the projected transport status is REMOVED; a fresh
   *  projection arrives ONLY from a NEW authoritative read. */
  function waInvalidatedHtml() {
    return "<h2 class='sec'>WhatsApp</h2>" +
      "<div class='card'><h3>Stato non verificato</h3>" +
      "<div class='dim'>La connessione host è chiusa: lo stato del trasporto WhatsApp NON è più verificato e i dati precedentemente visualizzati sono RIMOSI (fail closed). Lo stato corrente arriva solo da una nuova lettura autorevole — mai da una risposta tardiva.</div>" +
      "<div style='margin-top:10px'><button type='button' class='ghost' data-wareload>Ricarica lo stato (nuova lettura autorevole)</button></div>" +
      "</div>";
  }

  /** The deterministic 32-bit mix used by the synthetic QR visual (the
   *  visual grid is DECORATIVE ONLY — the authoritative payload is the
   *  synthetic marker string shown below the block). */
  function waHash32(str, mix) {
    var h = (mix ^ 0x811c9dc5) >>> 0;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  }

  /** The SYNTHETIC QR visual: a QR-like module grid rendered from the
   *  synthetic payload (finder patterns + deterministic modules). It is
   *  NOT a real WhatsApp QR: the payload carries the explicit
   *  OI-P18-SYNTHETIC-QR marker and is UNUSABLE for real association. */
  function waQrHtml(payload) {
    var N = 25;
    var zones = [[0, 0], [0, N - 7], [N - 7, 0]];
    function finderAt(r, c) {
      for (var i = 0; i < zones.length; i++) {
        var z = zones[i];
        if (r >= z[0] && r < z[0] + 7 && c >= z[1] && c < z[1] + 7) {
          var dr = Math.max(Math.abs(r - z[0] - 3), Math.abs(c - z[1] - 3));
          return (dr === 3 || dr <= 1) ? 1 : 2; // 1 = on (ring + core), 2 = off (white ring)
        }
      }
      return 0;
    }
    var cells = "";
    for (var r = 0; r < N; r++) {
      for (var c = 0; c < N; c++) {
        var f = finderAt(r, c);
        var on = f === 1 ? true : (f === 2 ? false : (((waHash32(payload, waHash32("wa-row", r) ^ waHash32("wa-col", c))) >>> 0) & 1) === 1);
        cells += "<span class='wa-qr-cell" + (on ? " wa-qr-on" : "") + "'></span>";
      }
    }
    return "<div class='wa-qr' data-waqr role='img' aria-label='QR sintetico offline (visualizzazione decorativa)' style='grid-template-columns:repeat(" + N + ",1fr)'>" + cells + "</div>";
  }

  /** The connection dashboard panel (the THREE contract states + the two
   *  bounded variants: suspended / disassociated). Rendered ONLY while
   *  WA.on (the gate probe SUCCEEDED). */
  // ========================================================================
  // P18-UI01..UI05 (REV-G-001-69 authorized refinements): the ordinary
  // surface presents WhatsApp as an assistant capability with the states
  // DERIVED from the connection + the transport availability + the last
  // verified error (the internal state machine is NEVER extended); the
  // JIDs stay in the technical diagnostics ONLY (reliable aliases on the
  // ordinary surface); the destructive operation requires an EXPLICIT
  // confirmation.
  // ========================================================================

  /** The actual-time formatter (the "Orario non disponibile" fallback is
   *  the EXPLICIT absence — NEVER a fabricated time). */
  function waFmtTime(ms) {
    try { return fmtDT(ms); } catch (e) { return null; }
  }

  /** The stable, reliable alias for an interlocutor JID (ordinary
   *  surface — the JID itself stays in the technical diagnostics). The
   *  alias is DETERMINISTIC over the JID (the interlocutors stay
   *  distinguishable across reloads). */
  function waAlias(jid) {
    var h = waHash32(String(jid), 0x51ed) >>> 0;
    return "Interlocutore " + h.toString(16).slice(0, 4);
  }

  /** The ACTUAL last-sync line (UI03): the real time when provided by the
   *  transport, otherwise the EXPLICIT "Orario non disponibile". */
  function waSyncText(st) {
    if (st.lastSyncVerified !== true) return "no — Orario non disponibile";
    var t = typeof st.lastSyncAt === "number" && st.lastSyncAt > 0 ? waFmtTime(st.lastSyncAt) : null;
    return "sì — verificata · " + (t || "Orario non disponibile");
  }

  /** The DERIVED state (UI05): some states are derived from the
   *  connection, the transport availability and the LAST VERIFIED ERROR —
   *  the internal state machine is NEVER indiscriminately expanded. */
  function waDeriveState(st) {
    if (!st || typeof st.state !== "string") return "unknown";
    if (st.state === "connected" && st.lastSyncVerified === false) return "session-expired";
    if (st.state === "suspended") {
      var e = String(st.lastError || "");
      if (/CREDS-CORRUPT|CREDS-ABSENT|SESSION-CORRUPT|RECONNECT-BUDGET-EXHAUSTED/.test(e)) return "creds-unusable";
      return "suspended";
    }
    return st.state;
  }

  /** The compact, unambiguous OFFLINE simulation notice (UI01). */
  function waSimNoteHtml() {
    return "<div class='wa-simnote' role='note'>SIMULAZIONE OFFLINE — connessione e QR sono SINTETICI; nessuna comunicazione reale.</div>";
  }

  /** The recognizable channel header (UI01: WhatsApp as an assistant
   *  capability; the primary color rides the WebUI primary). */
  function waHeaderHtml() {
    return "<div class='wa-head'>" +
      "<svg class='wa-icon' viewBox='0 0 24 24' width='28' height='28' aria-hidden='true' focusable='false'>" +
      "<circle cx='12' cy='12' r='11' fill='#25d366'/>" +
      "<path fill='#fff' d='M12 4.8c-4 0-7.2 3.1-7.2 7 0 1.2.3 2.4.9 3.4L4.6 19l4-1c.9.5 2 .8 3.4.8 4 0 7.2-3.1 7.2-7s-3.2-7-7.2-7zm3.4 9.4c-.1-.2-.5-.3-.9-.5-.4-.2-.8-.4-1.1-.3-.3.1-.5.5-.7.7-.1.2-.3.2-.6.1-1.3-.5-2.2-1.4-2.7-2.5-.1-.3 0-.4.2-.6.2-.2.4-.5.5-.7.1-.2 0-.4-.1-.6-.1-.2-.7-1.5-.8-1.7-.1-.2-.3-.2-.4-.2h-.4c-.2 0-.4.1-.6.3-.2.2-.6.7-.6 1.6s.7 1.9.8 2c.1.2 1.4 2.2 3.4 3 1.7.7 2.3.6 2.7.5.4-.1 1.2-.5 1.4-1 .2-.5.2-.9.1-1z'/>" +
      "</svg>" +
      "<div><h2 class='sec wa-title'>WhatsApp</h2>" +
      "<div class='dim'>Capability dell'assistente — canale conversazionale governato (permessi P17)</div></div>" +
      "</div>";
  }

  /** The link to the P17 permissions dashboard (UI01). */
  function waGoP17Html() {
    return "<button type='button' class='ghost wa-btn' data-wagop17>Gestisci permessi (P17)</button>";
  }

  /** The expandable technical diagnostics (UI01/UI03: the JIDs live ONLY
   *  HERE — the ordinary surface uses reliable aliases). */
  function waDiagnosticsHtml(st) {
    var inter = Array.isArray(st.authorizedInterlocutors) ? st.authorizedInterlocutors : [];
    return "<details class='wa-diag' data-wadiag><summary>Dettagli tecnici</summary>" +
      "<dl class='wa-facts'>" +
      "<div class='wa-fact'><dt>Stato trasporto</dt><dd>" + esc(String(st.state)) + " — " + esc(String(st.stateLabel || "")) + "</dd></div>" +
      "<div class='wa-fact'><dt>Account (mascherato)</dt><dd>" + esc(String(st.maskedAccount || "***")) + "</dd></div>" +
      "<div class='wa-fact'><dt>Ultimo errore verificato</dt><dd>" + (st.lastError ? "<code>" + esc(String(st.lastError)) + "</code>" : "nessuno") + "</dd></div>" +
      "<div class='wa-fact'><dt>Interlocutori autorizzati (JID completi)</dt><dd data-wa-interlocutors-full>" +
      (inter.length ? inter.map(function (x) { return "<code>" + esc(String(x)) + "</code>"; }).join(", ") : "<span class='dim'>nessuno (whitelist vuota — fail closed)</span>") +
      "</dd></div>" +
      "</dl></details>";
  }

  /** The EXPLICIT confirmation dialog for the destructive operation
   *  (UI04: Scollega dispositivo requires an explicit confirmation — the
   *  ambiguous red "Disconnetti" is GONE). */
  function waConfirmModalHtml() {
    return "<div class='wa-modal-backdrop' data-wamodal hidden>" +
      "<div class='wa-modal' role='alertdialog' aria-modal='true' aria-labelledby='wa-modal-title'>" +
      "<h3 id='wa-modal-title'>Scollegare WhatsApp da OI?</h3>" +
      "<p class='dim'>Le credenziali saranno ELIMINATE e sarà necessaria una NUOVA associazione. L'operazione è DEFINITIVA (nessuna riconnessione implicita).</p>" +
      "<div class='wa-actions'>" +
      "<button type='button' class='ghost wa-btn' data-wacancelscollega>Annulla</button>" +
      "<button type='button' class='wa-btn wa-danger' data-waconfirmscollega>Scollega dispositivo</button>" +
      "</div></div></div>";
  }

  function waPanelHtml() {
    if (!WA.on) {
      if (WA.denied) {
        // The gate is PRESENT but the transport probe REFUSED: the two
        // sub-cases are the TRASPORTO NON INSTALLATO (NOT-COMPOSED —
        // UI05) and the generic explicit refusal.
        if (/NOT-COMPOSED/.test(WA.denied)) {
          return waHeaderHtml() + waSimNoteHtml() +
            "<div class='card wa-card' data-wa-state='transport-not-installed'><h3>Trasporto non installato</h3>" +
            "<div class='dim'>Nessun trasporto WhatsApp è composto dietro il gate (rifiuto esplicito: " + esc(WA.denied) + " — fail closed; nessuna privilege è concessa da un contratto dichiarato). Il baseline di produzione resta invariato.</div>" +
            "<div class='wa-actions'><button type='button' class='ghost wa-btn' data-wareload>Riprova lettura</button></div></div>";
        }
        return waHeaderHtml() +
          "<div class='card wa-card'><h3>Experimental surface disabled</h3><div class='dim'>Trasporto WhatsApp NON composto dietro il gate — rifiuto esplicito: " + esc(WA.denied) + " (fail closed; nessuna privilege è concessa da un contratto dichiarato).</div>" +
          "<div class='wa-actions'><button type='button' class='ghost wa-btn' data-wareload>Riprova lettura</button></div></div>";
      }
      return waHeaderHtml() +
        "<div class='card wa-card'><h3>Experimental surface disabled</h3><div class='dim'>The P18-D WhatsApp connection dashboard is DEFAULT-DISABLED (the whatsappTransport gate is absent). The production WebUI baseline stands unchanged (no new visible nav button). Enable it host-side through the explicit configuration gate (enabled:true) — EXPERIMENTAL only; OFFLINE synthetic QR ONLY; production stays disabled pending review.</div></div>";
    }
    var st = WA.status && typeof WA.status === "object" ? WA.status : {};
    var derived = waDeriveState(st);
    var reload = "<button type='button' class='ghost wa-btn' data-wareload>Ricarica lo stato</button>";
    var head = waHeaderHtml() + waSimNoteHtml();
    var inter = Array.isArray(st.authorizedInterlocutors) ? st.authorizedInterlocutors : [];

    // ---- ASSOCIAZIONE IN CORSO (UI02: the structure stays; the textual
    // payload leaves the ordinary surface; the expiry shows ONLY when
    // provided by the transport; the QR is REMOVED from the DOM whenever
    // the authoritative state is no longer pairing). ----
    if (derived === "pairing") {
      var qrPart = WA.qr
        ? waQrHtml(WA.qr)
        : "<div class='wa-qrnote' data-wa-qrlost>Il payload del QR sintetico NON è ripristinabile dopo un ricaricamento della pagina (disciplina LOCAL-only: mai persistito). La sessione di associazione resta gestita dal transport host.</div>";
      var expiry = "";
      if (WA.qrExpiresAt && typeof WA.qrExpiresAt === "number" && WA.qrExpiresAt > 0) {
        var left = WA.qrExpiresAt - Date.now();
        expiry = "<div class='wa-note' data-wa-qr-expiry>Il QR scade " + (left > 0 ? "tra " + Math.max(1, Math.round(left / 60000)) + " min" : "— scaduto: rigenerare l'associazione") + " (orario fornito dal trasporto).</div>";
      }
      return head +
        "<div class='card wa-card' data-wa-state='pairing'>" +
        "<h3 class='wa-title'>Associazione in corso</h3>" +
        "<div class='dim wa-sub'>Istruzioni per il percorso futuro reale: apri WhatsApp → Impostazioni → Dispositivi collegati → Collega un dispositivo e inquadra il QR. Nel percorso REALE il QR proviene dal trasporto autorevole; qui il QR è SINTETICO.</div>" +
        "<div data-waqr>" + qrPart + "</div>" + expiry +
        "<div class='wa-qrnote' data-wa-qrnote>QR SINTETICO (OFFLINE): codice dimostrativo del trasporto controllato — NON è un QR WhatsApp reale e NON è utilizzabile per l'associazione reale. Il payload testuale vive nei Dettagli tecnici (la superficie ordinaria NON espone il payload).</div>" +
        "<div class='wa-actions'>" +
        // UI02: the ambiguous "Annulla" is RENAMED — the controlled
        // transport carries NO cancel primitive, so the control ONLY
        // reloads the authoritative state (the QR leaves the DOM when the
        // state is no longer pairing). An interruption would be a
        // FABRICATED capability — it is NEVER simulated.
        "<button type='button' class='ghost wa-btn' data-wacancel>Torna indietro</button>" +
        waGoP17Html() + reload +
        "</div>" +
        "<div class='dim wa-note'>Torna indietro ricarica lo stato autorevole dal gateway: la chiusura della sessione di pairing appartiene al transport host (il pulsante NON falsa nessuno stato).</div>" +
        "<details class='wa-diag' data-wadiag><summary>Dettagli tecnici</summary>" +
        "<div class='wa-qrpayload' data-waqrpayload>" + (WA.qr ? esc(WA.qr) : "") + "</div>" +
        "<div class='dim'>Stato trasporto: " + esc(String(st.state)) + " · account: " + esc(String(st.maskedAccount || "***")) + "</div>" +
        "</details></div>";
    }

    // ---- CONNESSO (UI03: the most-used screen — masked account, actual
    // last-sync time, authorized-people count, [Gestisci permessi],
    // [Sospendi][Scollega dispositivo], expandable technical details). ----
    if (derived === "connected") {
      var acc = typeof st.maskedAccount === "string" ? st.maskedAccount : "***";
      var aliases = inter.length
        ? "<span data-wa-interlocutors>" + inter.map(function (x) { return "<code class='wa-alias'>" + esc(waAlias(x)) + "</code>"; }).join(" ") + "</span>"
        : "<span class='dim' data-wa-interlocutors>nessuno (whitelist vuota — fail closed)</span>";
      var pendingAttr = WA.pendingResume ? " data-wa-pending='reconnecting'" : "";
      return head +
        "<div class='card wa-card' data-wa-state='connected'" + pendingAttr + "><h3 class='wa-title'>Connesso</h3>" +
        "<dl class='wa-facts'>" +
        "<div class='wa-fact'><dt>Account collegato</dt><dd><code data-wa-account>" + esc(acc) + "</code></dd></div>" +
        "<div class='wa-fact'><dt>Ultima sincronizzazione</dt><dd data-wa-sync>" + esc(waSyncText(st)) + "</dd></div>" +
        "<div class='wa-fact'><dt>Persone autorizzate</dt><dd>" + inter.length + " — " + aliases + "</dd></div>" +
        "</dl>" +
        "<div class='wa-actions'>" +
        waGoP17Html() +
        "<button type='button' class='ghost wa-btn' data-wasuspend>Sospendi</button>" +
        "<button type='button' class='wa-btn wa-danger' data-wadisconnect>Scollega dispositivo</button>" +
        reload +
        "</div>" +
        waDiagnosticsHtml(st) +
        "</div>";
    }

    // ---- SESSIONE SCADUTA (derived: connected but the sync is no
    // longer verified — the primary action is a fresh association). ----
    if (derived === "session-expired") {
      return head +
        "<div class='card wa-card' data-wa-state='session-expired'><h3 class='wa-title'>Sessione scaduta</h3>" +
        "<div class='dim wa-sub'>La connessione è ancora presente ma la sincronizzazione NON è più verificata: le credenziali non sono utilizzabili per una sessione attiva. È necessaria una nuova verifica/associazione.</div>" +
        "<div class='wa-actions'>" +
        "<button type='button' class='primary wa-btn' data-wapair>Collega WhatsApp</button>" +
        waGoP17Html() + reload +
        "</div>" +
        waDiagnosticsHtml(st) +
        "</div>";
    }

    // ---- SOSPESO / CREDENZIALI NON UTILIZZABILI (UI04: the functional
    // distinction — Sospendi: credentials KEPT, resume ONLY on explicit
    // resume; creds unusable: a NEW association is needed). ----
    if (derived === "suspended" || derived === "creds-unusable") {
      if (derived === "creds-unusable") {
        return head +
          "<div class='card wa-card' data-wa-state='creds-unusable'><h3 class='wa-title'>Credenziali non utilizzabili</h3>" +
          "<div class='dim wa-sub'>Le credenziali non sono più verificabili (" + (st.lastError ? "<code>" + esc(String(st.lastError)) + "</code>" : "errore verificato sul trasporto") + "): RIPRENDERE non è possibile. È necessaria una NUOVA associazione — scollega il dispositivo (credenziali eliminate) e riassocia.</div>" +
          "<div class='wa-actions'>" +
          "<button type='button' class='wa-btn wa-danger' data-wadisconnect>Scollega dispositivo</button>" +
          waGoP17Html() + reload +
          "</div>" +
          waDiagnosticsHtml(st) +
          "</div>";
      }
      return head +
        "<div class='card wa-card' data-wa-state='suspended'><h3 class='wa-title'>Sospeso</h3>" +
        "<div class='dim wa-sub'>Sospensione temporanea: le credenziali sono CONSERVATE. La ripresa avviene SOLO con un'esplicita [Riprendi]; la sospensione SOPRAVVIVE al riavvio del gateway (nessuna riconnessione implicita). [Scollega dispositivo] elimina invece le credenziali (operazione definitiva).</div>" +
        "<div class='wa-actions'>" +
        "<button type='button' class='primary wa-btn' data-waresume>Riprendi</button>" +
        waGoP17Html() +
        "<button type='button' class='wa-btn wa-danger' data-wadisconnect>Scollega dispositivo</button>" +
        reload +
        "</div>" +
        waDiagnosticsHtml(st) +
        "</div>";
    }

    // ---- DISASSOCIATO (terminal; the contract's literal strings stay). ----
    if (derived === "disassociated") {
      return head +
        "<div class='card wa-card' data-wa-state='disassociated'>" +
        "<h3 class='wa-title'>Non collegato</h3>" +
        "<div class='wa-terminal' data-wa-terminal>Disassociato (definitivo — chiavi eliminate): NESSUNA riconnessione implicita. Una nuova associazione richiede una nuova configurazione host esplicita.</div>" +
        "<div class='wa-actions'>" + reload + "</div>" +
        waDiagnosticsHtml(st) +
        "</div>";
    }

    // ---- NON COLLEGATO (UI01: the primary button rides the WebUI
    // primary color). ----
    if (derived === "disconnected") {
      return head +
        "<div class='card wa-card' data-wa-state='disconnected'>" +
        "<h3 class='wa-title'>Non collegato</h3>" +
        "<div class='dim wa-sub'>Il canale WhatsApp non è collegato a questo gateway. La connessione avviene tramite QR — nel percorso reale con il trasporto autorevole; qui con un QR SINTETICO (OFFLINE, nessuna comunicazione reale).</div>" +
        "<div class='wa-actions'>" +
        "<button type='button' class='primary wa-btn' data-wapair>Collega WhatsApp</button>" +
        waGoP17Html() + reload +
        "</div>" +
        waDiagnosticsHtml(st) +
        "</div>";
    }

    // An UNEXPECTED derived state: render it EXPLICITLY (never silently).
    return head +
      "<div class='card wa-card' data-wa-state='" + esc(String(st.state || "unknown")) + "'>" +
      "<h3 class='wa-title'>Stato trasporto</h3>" +
      "<div class='dim'>Stato inatteso: " + esc(String(st.stateLabel || st.state || "sconosciuto")) + " — nessuna azione è offerta (fail closed).</div>" +
      "<div class='wa-actions'>" + reload + "</div></div>";
  }

  /** The authority-loss invalidation (UI02: invalidate the display when
   *  the administrative authority is lost — the QR + the projected state
   *  are REMOVED; a fresh authoritative read is the ONLY source). */
  function waInvalidateForAuthority(errText) {
    WA.epoch += 1;
    WA.qr = null;
    WA.qrExpiresAt = 0;
    var host = $("#v-whatsapp");
    if (host) {
      host.innerHTML = waHeaderHtml() +
        "<div class='card wa-card' data-wa-state='authority-lost'><h3>Autorizzazione amministrativa non più valida</h3>" +
        "<div class='dim'>Il controllo richiede l'autorità amministrativa corrente: " + esc(String(errText)) + ". Lo stato precedentemente proiettato è RIMOSSO (fail closed) — una nuova lettura autorevole è l'unica fonte.</div>" +
        "<div class='wa-actions'><button type='button' class='ghost wa-btn' data-wareload>Ricarica lo stato</button></div></div>";
    }
  }

  /** Classify an RPC failure: authority-loss vs ordinary refusal. */
  function waIsAuthorityLoss(errText) {
    return /AUTHORITY|NO-OPERATOR|ADMIN-REFUSED/i.test(String(errText || ""));
  }

  /** The explicit fresh authoritative read (the reload path; the epoch
   *  bump DISCARDS every in-flight response). */
  async function waReread() {
    var epoch = ++WA.epoch;
    await waProbe(epoch);
    if (epoch !== WA.epoch) return;
    var host = $("#v-whatsapp");
    if (host) host.innerHTML = waPanelHtml();
  }

  /** "Collega WhatsApp": the EXPLICIT pairing control (whatsapp.transport.pair). */
  async function waRunPair() {
    var epoch = ++WA.epoch;
    WA.qr = null;
    WA.qrExpiresAt = 0;
    var host = $("#v-whatsapp");
    if (host) {
      var btn = host.querySelector("[data-wapair]");
      if (btn) { btn.disabled = true; btn.textContent = "associazione in corso..."; }
    }
    var r = null;
    var err = null;
    try { r = await rpc("whatsapp.transport.pair", {}); } catch (e) { err = e; }
    if (epoch !== WA.epoch) return; // late response: discarded
    if (err) {
      var em = String((err && err.message) || err);
      if (waIsAuthorityLoss(em)) { waInvalidateForAuthority(em); return; }
      toast("pairing rifiutato: " + em, "err");
      await waProbe(epoch);
      if (epoch !== WA.epoch) return;
      if (host) host.innerHTML = waPanelHtml();
      return;
    }
    WA.qr = (r && typeof r.qr === "string") ? r.qr : null;
    // UI02: the QR expiry is shown ONLY when PROVIDED by the transport.
    WA.qrExpiresAt = (r && typeof r.expiresAt === "number") ? r.expiresAt : 0;
    await waProbe(epoch);
    if (epoch !== WA.epoch) return;
    if (host) host.innerHTML = waPanelHtml();
  }

  /** UI04: Sospendi — credentials KEPT; resume ONLY on explicit resume. */
  async function waRunSuspend() {
    var err = "";
    try { await rpc("whatsapp.transport.suspend", {}); } catch (e) { err = String((e && e.message) || e); }
    if (err) {
      if (waIsAuthorityLoss(err)) { waInvalidateForAuthority(err); return; }
      toast("sospensione rifiutata: " + err, "err");
      return;
    }
    toast("connessione sospesa (credenziali conservate)");
    await waReread();
  }

  /** UI04: Riprendi — credentials REUSED when valid; an invalid
   *  credential is an EXPLICIT refusal. The transient "Riconnessione"
   *  marker is shown while the resume is in flight. */
  async function waRunResume() {
    WA.pendingResume = true;
    var host = $("#v-whatsapp");
    if (host) {
      var card = host.querySelector("[data-wa-state]");
      if (card) card.setAttribute("data-wa-pending", "reconnecting");
    }
    var err = "";
    try { await rpc("whatsapp.transport.resume", {}); } catch (e) { err = String((e && e.message) || e); }
    WA.pendingResume = false;
    if (err) {
      if (waIsAuthorityLoss(err)) { waInvalidateForAuthority(err); return; }
      toast("ripresa rifiutata: " + err, "err");
      await waReread();
      return;
    }
    toast("connessione ripresa (credenziali riutilizzate)");
    await waReread();
  }

  /** UI04: the EXPLICIT confirmation dialog for the destructive
   *  operation (Scollega dispositivo). */
  function waOpenConfirm() {
    var host = $("#v-whatsapp");
    if (!host) return;
    var existing = host.querySelector("[data-wamodal]");
    if (existing) { existing.removeAttribute("hidden"); return; }
    host.insertAdjacentHTML("beforeend", waConfirmModalHtml());
    var m = host.querySelector("[data-wamodal]");
    if (m) m.removeAttribute("hidden");
  }
  function waCloseConfirm() {
    var host = $("#v-whatsapp");
    if (!host) return;
    var m = host.querySelector("[data-wamodal]");
    if (m) m.setAttribute("hidden", "");
  }

  /** "Scollega dispositivo": the PERMANENT disassociation (keys deleted;
   *  NO implicit reconnection). Reached ONLY through the explicit
   *  confirmation dialog (UI04). */
  async function waRunDisassociate() {
    var epoch = ++WA.epoch;
    var host = $("#v-whatsapp");
    if (host) {
      var btn = host.querySelector("[data-waconfirmscollega]");
      if (btn) { btn.disabled = true; btn.textContent = "disconnessione..."; }
    }
    var err = null;
    try { await rpc("whatsapp.transport.disassociate", {}); } catch (e) { err = e; }
    if (epoch !== WA.epoch) return; // late response: discarded
    if (err) {
      var em = String((err && err.message) || err);
      if (waIsAuthorityLoss(em)) { waInvalidateForAuthority(em); return; }
      toast("disconnessione rifiutata: " + em, "err");
      await waProbe(epoch);
      if (epoch !== WA.epoch) return;
      if (host) host.innerHTML = waPanelHtml();
      return;
    }
    await waProbe(epoch);
    if (epoch !== WA.epoch) return;
    if (host) host.innerHTML = waPanelHtml();
  }

  /** The auto-update tick (UI02: the state auto-updates from the host —
   *  the periodic AUTHORITATIVE re-read is the ONLY source; the QR is
   *  ELIMINATED from the DOM when the authoritative state is no longer
   *  pairing, and the synthetic QR expiry — WHEN PROVIDED — is honoured). */
  function waAutoTick() {
    if (S.view !== "whatsapp" || !WA.on) {
      if (WA.autoTimer) { clearInterval(WA.autoTimer); WA.autoTimer = 0; }
      return;
    }
    // The QR expiry: eliminate the QR from the DOM when expired.
    if (WA.qr && WA.qrExpiresAt && typeof WA.qrExpiresAt === "number" && WA.qrExpiresAt > 0 && Date.now() >= WA.qrExpiresAt) {
      WA.qr = null;
      WA.qrExpiresAt = 0;
    }
    var epoch = ++WA.epoch;
    waProbe(epoch).then(function (ok) {
      if (!ok || epoch !== WA.epoch) return;
      if (S.view !== "whatsapp") return;
      var host = $("#v-whatsapp");
      if (host) host.innerHTML = waPanelHtml();
    }).catch(function () { /* the next tick re-reads */ });
  }

  /** The gated view loader (the SAME epoch discipline as loadDashboard). */
  async function loadWhatsApp() {
    var host = $("#v-whatsapp");
    if (!host) return;
    host.innerHTML = waHeaderHtml() + "<div class='card'><span class='dim'>carico lo stato del trasporto...</span></div>";
    var epoch = ++WA.epoch;
    await waProbe(epoch);
    if (epoch !== WA.epoch) return; // late load response: discarded
    host.innerHTML = waPanelHtml();
    // Event delegation (single listener; re-renders replace the panel).
    host.onclick = function (ev) {
      var t = ev.target;
      if (!t || !t.closest) return;
      if (t.closest("[data-wapair]")) { waRunPair(); return; }
      if (t.closest("[data-wacancel]")) { WA.qr = null; WA.qrExpiresAt = 0; waReread(); return; }
      if (t.closest("[data-wacancelscollega]")) { waCloseConfirm(); return; }
      if (t.closest("[data-waconfirmscollega]")) { waCloseConfirm(); waRunDisassociate(); return; }
      if (t.closest("[data-wadisconnect]")) { waOpenConfirm(); return; }
      if (t.closest("[data-wasuspend]")) { waRunSuspend(); return; }
      if (t.closest("[data-waresume]")) { waRunResume(); return; }
      if (t.closest("[data-wagop17]")) {
        var nav = document.getElementById("navDashboard");
        if (nav && !nav.classList.contains("hidden")) { showView("dashboard"); return; }
        toast("la dashboard P17 non è composta dietro il suo gate", "err");
        return;
      }
      if (t.closest("[data-wareload]")) { loadWhatsApp(); return; }
    };
    // The auto-update (UI02): a single interval; it self-clears when the
    // view is left or the gate goes away.
    if (!WA.autoTimer) WA.autoTimer = setInterval(waAutoTick, 3000);
  }

  async function loadDevices() {
    var host = $("#v-devices");
    try {
      var devs = await rpc("devices.list", {});
      var pairs = await rpc("pairing.list", {}).catch(function () { return [] });
      host.innerHTML =
        '<h2 class="sec">Devices</h2><table><tr><th>name</th><th>kind</th><th>state</th><th>transport</th><th>last seen</th></tr>' +
        devs.map(function (d) {
          var tr = (d.meta && d.meta.transport) || (d.connected ? "gateway" : "");
          var ls = d.meta && d.meta.lastSeenAt ? fmtAgo(d.meta.lastSeenAt) : "-";
          var trust = (d.meta && d.meta.trusted) ? "<span class='tag ok'>trusted</span> " : "";
                    var notif = (d.meta && d.meta.notifications && d.meta.notifications.enabled) ? "<span class='tag'>notify</span> " : "";
                    return "<tr><td>" + esc(d.name || d.id) + "" + (d.alias !== undefined || (d.meta && d.meta.note) ? " <span class='dim'>" + esc((d.meta && d.meta.note) || "") + "</span>" : "") + "</td><td>" + esc(d.kind) + "</td><td>" + trust + notif + (d.connected ? "<span class='tag ok'>online</span>" : "<span class='tag err'>offline</span>") + "</td><td class='dim'>" + esc(tr) + "</td><td class='dim'>" + ls + "</td><td><button class='ghost' data-dmanage='" + esc(d.id) + "'>manage</button></td></tr>";
        }).join("") + "</table>" +
        "<h3 style='margin:18px 0 8px'>Pairing</h3>" +
        '<div class="row"><input id="pairKind" placeholder="kind (mobile)" class="noflex" style="width:150px"><button class="ghost" id="pairCreate">Create pair code</button><button class="ghost" id="pairQrBtn">QR code</button><span id="pairOut" class="dim"></span></div><div id="qrOut"></div>' +
        "<table><tr><th>name</th><th>kind</th><th>scopes</th><th>paired</th><th>last seen</th><th>state</th><th></th></tr>" +
        pairs.map(function (p) {
          return "<tr><td>" + esc(p.name) + "</td><td>" + esc(p.kind) + "</td><td>" + (p.scopes || []).map(function (s) { return "<span class='tag'>" + esc(s) + "</span>" }).join("") + "</td><td class='dim'>" + fmtDT(p.pairedAt) + "</td><td class='dim'>" + (p.lastSeenAt ? fmtAgo(p.lastSeenAt) : "-") + "</td><td>" + (p.revokedAt ? "<span class='tag err'>revoked</span>" : "<span class='tag ok'>active</span>") + "</td><td>" + (p.revokedAt ? "" : "<button class='ghost danger' data-prev='" + esc(p.id) + "'>revoke</button>") + "</td></tr>";
        }).join("") + "</table>" +
        "<div class='row' style='margin-top:14px'><button class='ghost' id='selfPairBtn'>Pair this browser (secret)</button><span class='dim'>pairs this browser with read/write scope using its own secret — for phones use /m instead.</span></div>";
      $("#pairQrBtn").onclick = async function () {
        try {
          var r = await rpc("pairing.qr", { kind: $("#pairKind").value || "mobile", scopes: ["read", "write"] });
          $("#qrOut").innerHTML = '<div style="max-width:300px;margin:8px 0">' + r.qr + '</div><div class="dim">Code <strong>' + esc(r.code) + '</strong> · expires 10 min. Scan with the companion app, or use a URL:</div><div style="margin:6px 0">' + r.urls.map(function (x) { return '<button class="ghost" data-qrurl="' + esc(x.u) + '" style="margin:2px">' + esc(x.k) + ' · ' + esc(x.u) + '</button>' }).join("") + '</div>';
          toast("qr code ready");
          Array.prototype.forEach.call(document.querySelectorAll("[data-qrurl]"), function (b) {
            b.onclick = function () { try { location.href = b.getAttribute("data-qrurl") + "/m?code=" + r.code } catch (e) { toast(String(e), "err") } };
          });
        } catch (e) { toast(String(e), "err") }
      };
      $("#pairCreate").onclick = async function () {
        try { var c = await rpc("pairing.create", { kind: $("#pairKind").value || "mobile", scopes: ["read", "write"] }); $("#pairOut").innerHTML = "code: <strong>" + esc(c.code) + "</strong> (expires in 10 min)"; toast("code generated") } catch (e) { toast(String(e), "err") }
      };
      $("#selfPairBtn").onclick = async function () {
        try {
          var c = await rpc("pairing.create", { kind: "browser", scopes: ["read", "write"] });
          var r = await fetch("/pair", { method: "POST", body: JSON.stringify({ code: c.code, name: "this browser" }) }).then(function (x) { return x.json() });
          if (r.ok) { localStorage.setItem("oh.secret", r.secret); toast("paired — reconnecting"); window.OH.reconnect() } else toast(r.error || "pair failed", "err");
        } catch (e) { toast(String(e), "err") }
      };
    } catch (e) { host.innerHTML = '<div class="empty">' + esc(String(e)) + "</div>" }
  }
  function voiceSectionHtml() {
    return '<div class="setcard"><h3>Voice</h3>' +
      '<div class="srow"><span class="slab">Dictation / ASR</span><select id="vAsrProvider"><option value="nemotron">nemotron</option><option value="lfm3">lfm3</option></select><input id="vAsrUrl" style="flex:1;min-width:160px" placeholder="http://127.0.0.1:8091"><input id="vAsrModel" style="min-width:110px" placeholder="model id"><label style="display:flex;gap:6px;align-items:center"><input id="vAsrOn" type="checkbox"> enabled</label></div>' +
      '<div class="srow"><span class="slab">TTS</span><select id="vTtsProvider"><option value="lfm3">lfm3</option><option value="zonos3">zonos3</option></select><input id="vTtsUrl" style="flex:1;min-width:160px" placeholder="http://127.0.0.1:8090"><input id="vTtsModel" style="min-width:90px" placeholder="zonos3"><input id="vTtsVoice" style="min-width:110px" placeholder="voice id"><label style="display:flex;gap:6px;align-items:center"><input id="vTtsOn" type="checkbox"> enabled</label></div>' +
      '<div class="srow"><span class="slab">Language</span><input id="vLang" style="min-width:90px" placeholder="italian"></div>' +
      '<div class="srow"><span class="slab">Realtime</span><input id="vRtUrl" style="flex:1;min-width:180px" placeholder="ws://127.0.0.1:8024/"><select id="vVoice"><option value="female">female</option><option value="male">male</option></select><label style="display:flex;gap:6px;align-items:center"><input id="vAuto" type="checkbox"> auto-speak replies</label></div>' +
      '<div class="srow"><button class="ghost" id="vProbe">test voice services</button><button class="primary" id="vSave">save voice settings</button><span id="vOut" class="dim"></span></div></div>';
  }

  async function loadVoiceCard() {
    try {
      var v = await rpc("voice.get", {});
      if (!v) return;
      if ($("#vAsrUrl")) {
        $("#vAsrProvider").value = (v.asr && v.asr.provider) || "nemotron";
        $("#vAsrUrl").value = (v.asr && v.asr.url) || "";
        $("#vAsrModel").value = (v.asr && v.asr.model) || "";
        $("#vAsrOn").checked = !!(v.asr && v.asr.enabled);
        $("#vTtsProvider").value = (v.tts && v.tts.provider) || "lfm3";
        $("#vTtsUrl").value = (v.tts && v.tts.url) || "";
        $("#vTtsModel").value = (v.tts && v.tts.model) || "";
        $("#vTtsVoice").value = (v.tts && v.tts.voice) || "";
        $("#vTtsOn").checked = !!(v.tts && v.tts.enabled);
        $("#vLang").value = (v.asr && v.asr.language) || "italian";
        $("#vRtUrl").value = (v.realtime && v.realtime.url) || "";
        $("#vVoice").value = (v.realtime && v.realtime.voice) || "female";
        $("#vAuto").checked = !!(v.autoSpeak);
      }
    } catch (e) { /* voice rpc unavailable */ }
  }
  function authSectionHtml() {
    return '<div class="setcard"><h3>Access &amp; security</h3>' +
      '<div class="srow"><label class="slab" for="pwSet1">Password</label><input id="pwSet1" type="password" placeholder="new password (min 8 chars)"><input id="pwSet2" type="password" placeholder="confirm"></div>' +
      '<div class="srow"><span class="slab"></span><button class="ghost" id="pwSave">set password</button><span id="pwOut" class="dim"></span></div>' +
      '<div class="srow"><span class="slab">Token login</span><label style="display:flex;gap:6px;align-items:center"><input id="tokEnabled" type="checkbox"> allow the raw token (' + (S.tokenEnabled ? "on" : "off") + ')</label><span class="dim">saved in ~/.o-harness/config.json</span><button class="ghost" id="tokSave">apply</button></div>' +
      '<div class="srow"><span class="slab">Sessions</span><span id="sessOut" class="dim">loading…</span></div>' +
      '<table><tbody id="authSess"></tbody></table>' +
      '<div class="srow" style="margin-top:8px"><button class="ghost" id="logoutBtn">log out of this browser</button><button class="ghost" id="oauthCfg">+ configure oauth provider</button><span id="authOut" class="dim"></span></div></div>';
  }

  async function loadAuthPanel() {
    try {
      var info = await (await fetch("/auth/info")).json();
      S.tokenEnabled = info.tokenEnabled;
      var cb = $("#tokEnabled"); if (cb) cb.checked = !!info.tokenEnabled;
      var sess = await rpc("auth.sessions.list", {});
      var tb = $("#authSess");
      var so = $("#sessOut"); if (so) so.textContent = ((sess || []).length) + " active";
      if (tb) tb.innerHTML = (sess || []).map(function (s) {
        return "<tr><td class='dim'>" + esc(s.kind) + (s.provider ? ":" + esc(s.provider) : "") + "</td><td class='dim'>" + esc(s.label || "") + "</td><td class='dim'>expires " + new Date(s.expiresAt).toLocaleDateString() + "</td><td><button class='ghost' data-authrev='" + esc(s.key) + "'>revoke</button></td></tr>";
      }).join("");
      $$("[data-authrev]").forEach(function (b) { b.onclick = async function () { await rpc("auth.sessions.revoke", { key: b.dataset.authrev }); toast("session revoked", "ok"); loadAuthPanel() } });
      var pwS = $("#pwSave");
      if (pwS) pwS.onclick = async function () {
        var a = $("#pwSet1").value, c = $("#pwSet2").value;
        if (a !== c) { $("#pwOut").textContent = "confirm does not match"; return }
        try { await rpc("auth.setPassword", { password: a }); toast("password set — other sessions logged out", "ok"); $("#pwSet1").value = $("#pwSet2").value = ""; $("#pwOut").textContent = ""; }
        catch (err) { $("#pwOut").textContent = String(err.message || err) }
      };
      var tokS = $("#tokSave");
      if (tokS) tokS.onclick = async function () {
        var st = S.settings; if (!st) return;
        var cur = S.settingsRaw || st;
        S.tokenEnabled = $("#tokEnabled").checked;
        toast("token login " + (S.tokenEnabled ? "enabled" : "will be disabled") + " after restart — set tokenEnabled in config.json", "ok");
      };
      var lo = $("#logoutBtn");
      if (lo) lo.onclick = async function () {
        try { await rpc("auth.logout", {}); } catch (err) { }
        location.href = "/logout";
      };
      var oc = $("#oauthCfg");
      if (oc) oc.onclick = function () { showView("settings"); configureOAuth(); };
    } catch (err) { var so = $("#sessOut"); if (so) so.textContent = "auth unavailable" }
  }
  async function configureOAuth() {
    var name = await modal("OAuth provider",
      "<div class='row'><input id='oName' placeholder='name (github, google, oidc)' style='width:100%'></div>" +
      "<div class='row'><input id='oAuth' placeholder='authorize url' style='width:100%'></div>" +
      "<div class='row'><input id='oTok' placeholder='token url' style='width:100%'></div>" +
      "<div class='row'><input id='oUi' placeholder='userinfo url' style='width:100%'></div>" +
      "<div class='row'><input id='oCid' placeholder='client id' style='width:50%'><input id='oCsec' type='password' placeholder='client secret' style='width:50%'></div>" +
      "<div class='row'><input id='oScopes' placeholder='scopes (read:profile)' style='width:60%'><input id='oSubs' placeholder='allowed user ids, comma-separated (empty = anyone)' style='width:40%'></div>",
      async function () {
        var subs = ($("#oSubs").value || "").split(",").map(function (x) { return x.trim() }).filter(Boolean);
        await rpc("auth.oauth.set", {
          name: $("#oName").value, authorizeUrl: $("#oAuth").value, tokenUrl: $("#oTok").value,
          userInfoUrl: $("#oUi").value, clientId: $("#oCid").value, clientSecret: $("#oCsec").value,
          scopes: ($("#oScopes").value || "").trim(), subs: subs,
        });
        toast("oauth provider saved", "ok");
      }, "save");
  }
  function backupSectionHtml() {
    return '<div class="setcard"><h3>Backups</h3>' +
      '<p class="dim" style="font-size:12px;margin:0 0 10px">Automatic encrypted-at-rest data-dir snapshots (~1h after boot, then daily). Restore needs a gateway restart.</p>' +
      '<div class="srow"><button class="ghost" id="bkRun">Back up now</button><button class="ghost" id="bkRefresh">Refresh</button><span id="bkOut" class="dim"></span></div>' +
      '<table><tbody id="bkRows"></tbody></table></div>';
  }

  async function loadBackupPanel() {
    try {
      var r = await rpc("backup.list", {});
      var tb = $("#bkRows");
      if (!tb) return;
      if (!r.backups.length) { tb.innerHTML = '<tr><td class="dim">no backups yet</td></tr>'; return; }
      tb.innerHTML = r.backups.map(function (b) { return '<tr><td>' + esc(b.name) + '</td><td class="dim">' + Math.round(b.bytes / 1024) + ' KB</td><td class="dim">' + fmtDT(b.mtime) + '</td></tr>'; }).join("");
    } catch (e) { /* ignore */ }
    var rb = $("#bkRun");
    if (rb) rb.onclick = function () { rpc("backup.run", {}).then(function (res) { toast("backup ok (" + res.files + " files)", "ok"); loadBackupPanel(); }); };
    var rf = $("#bkRefresh");
    if (rf) rf.onclick = loadBackupPanel;
  }

  function cacheSectionHtml() {
    return '<div class="setcard"><h3>Model cache</h3><div class="srow"><span id="cacheOut" class="dim">loading...</span><button class="ghost" id="cacheClear">Clear cache</button></div></div>';
  }

  async function loadCachePanel() {
    var el = $("#cacheOut"); if (!el) return;
    try {
      var c = await rpc("cache.stats", {});
      el.textContent = c.entries + " entries · " + c.hits + " hits / " + c.misses + " misses · " + Math.round(c.hitRate * 100) + "% hit rate · ttl " + Math.round(c.ttlMs / 1000) + "s";
      var cb = $("#cacheClear");
      if (cb) cb.onclick = function () { rpc("cache.clear", {}).then(function (r) { toast("cleared " + r.cleared + " entries", "ok"); loadCachePanel() }); };
    } catch (e) { el.textContent = String(e); }
  }
  async function loadSettings() {
    var st = S.settings = await rpc("settings.get", {});
    renderModelPill();
    var def = st.default || {};
    var byId = {}; (st.providers || []).forEach(function (p) { byId[p.id] = p });
    var rows = (st.providers || []).map(function (p, i) {
      var modelNames = ((p.models && p.models.length) ? p.models.map(function (m) { return (m && m.id) ? m.id : String(m) }) : (((p.extra && p.extra.models) || []).slice()));
      if (!modelNames.length && p.modelId) modelNames = [p.modelId];
      return '<tr data-pid="' + esc(p.id) + '">' +
        "<td><input type='text' data-f='name' value='" + esc(p.name) + "' style='width:140px'></td>" +
        "<td><input type='text' data-f='url' value='" + esc(p.baseUrl || "") + "' style='width:230px'></td>" +
        "<td><input type='password' data-f='key' placeholder='" + (p.apiKey ? "set" : "none") + "' style='width:110px'></td>" +
        "<td><select data-f='model' style='min-width:170px'>" + modelNames.map(function (n) { return "<option>" + esc(n) + "</option>" }).join("") + "</select></td>" +
        "<td class='dim' data-f='models'>" + modelNames.length + " known</td>" +
        "<td><button class='ghost' data-pfetch='" + i + "'>fetch models</button> <button class='ghost' data-plev='" + i + "'>reasoning levels</button> <button class='ghost' data-ptest='" + i + "'>test</button> <button class='ghost danger' data-pdel='" + i + "'>x</button></td></tr>";
    }).join("");
    $("#v-settings").innerHTML =
      '<h2 class="sec">Settings</h2><div class="setgrid">' +
      '<div class="setcard"><h3>Configurazione guidata</h3>' +
      '<div class="srow"><span class="slab">Wizard Chat</span><button class="primary" id="openWizard">Apri</button></div>' +
      '<div class="srow"><span class="dim">Configura OI conversazionalmente: obiettivi, modello e personalizzazione, con applicazione governata.</span></div></div>' +
      '<div class="setcard"><h3>Default model</h3>' +
      '<div class="srow"><label class="slab" for="defProv">Provider</label><select id="defProv" class="sctl">' +
      (st.providers || []).map(function (p) { return "<option value='" + esc(p.id) + "'" + (p.id === def.providerId ? " selected" : "") + ">" + esc(p.name) + "</option>" }).join('') +
      '</select></div>' +
      '<div class="srow"><label class="slab" for="defModel">Model</label><select id="defModel" class="sctl"></select></div>' +
      '<div class="srow"><label class="slab" for="defEffort">Thinking</label><select id="defEffort" class="sctl"><option value="none">thinking off</option><option value="low">low</option><option value="medium">medium</option><option value="xhigh">high</option></select></div></div>' +
      '<div class="setcard"><h3>System</h3>' +
      '<div class="srow"><span class="slab">Self-update</span><label style="display:flex;gap:6px;align-items:center"><input id="allowUp" type="checkbox"' + (st.allowSelfUpdate ? " checked" : "") + '> allow model self-update</label></div>' +
      '<div class="srow"><span class="slab"></span><button class="ghost" id="checkUp">Check for updates</button><span id="upOut" class="dim"></span></div></div>' +
      '<div class="setcard wide"><h3>Providers</h3><div class="twrap"><table><tr><th>name</th><th>base url</th><th>api key</th><th>default model</th><th>models</th><th></th></tr><tbody id="provRows">' + rows + '</tbody></table></div>' +
      '<div class="srow" style="margin-top:10px"><button class="ghost" id="addProv">+ Add provider</button><button class="primary" id="saveProv">Save settings</button><span id="setOut" class="dim"></span></div></div>' +
      authSectionHtml() + voiceSectionHtml() + cacheSectionHtml() + backupSectionHtml() + '</div>';
    var ow = $("#openWizard");
    if (ow) ow.onclick = function () { window.location.href = "/wizard"; };
    loadAuthPanel();
    loadVoiceCard();
    loadCachePanel();
    loadBackupPanel();
    var vs = $("#vSave");
    if (vs) vs.onclick = async function () {
      var cfg = {
        asr: { enabled: $("#vAsrOn").checked, url: $("#vAsrUrl").value.trim(), language: $("#vLang").value.trim() || "auto", provider: $("#vAsrProvider").value, model: $("#vAsrModel").value.trim() },
        tts: { enabled: $("#vTtsOn").checked, url: $("#vTtsUrl").value.trim(), language: $("#vLang").value.trim() || "italian", provider: $("#vTtsProvider").value, model: $("#vTtsModel").value.trim(), voice: $("#vTtsVoice").value.trim() },
        realtime: { enabled: !!$("#vRtUrl").value.trim(), url: $("#vRtUrl").value.trim(), voice: $("#vVoice").value },
        autoSpeak: $("#vAuto").checked
      };
      localStorage.setItem("oh.autospeak", cfg.autoSpeak ? "1" : "0");
      V.autoSpeak = cfg.autoSpeak;
      var sb = $("#speakBtn"); if (sb) sb.classList.toggle("on", V.autoSpeak);
      try { await rpc("voice.save", { voice: cfg }); $("#vOut").textContent = "saved"; toast("voice settings saved", "ok") }
      catch (e) { $("#vOut").textContent = String(e); toast(String(e), "err") }
    };
    var vp = $("#vProbe");
    if (vp) vp.onclick = async function () {
      $("#vOut").textContent = "probing...";
      try {
        var r = await rpc("voice.probe", {});
        var b = r.batch || {}, rt = r.realtime || {};
        $("#vOut").textContent = "batch " + (b.ok ? "ok (" + (b.device || "") + ")" : "DOWN") + " · realtime " + (rt.ok ? "ok" : "DOWN");
      } catch (e) { $("#vOut").textContent = String(e) }
    };
    function fillModel(sel, names, cur) {
      sel.innerHTML = names.map(function (n) { return "<option>" + esc(n) + "</option>" }).join("") || "<option>(none)</option>";
      if (cur && names.indexOf(cur) >= 0) sel.value = cur;
    }
    var defProv = $("#defProv");
    function defModels() {
      var p = byId[defProv.value] || {};
      var names = ((p.models && p.models.length) ? p.models.map(function (m) { return (m && m.id) ? m.id : String(m) }) : (((p.extra && p.extra.models) || []).slice()));
      if (!names.length && p.modelId) names = [p.modelId];
      fillModel($("#defModel"), names, def.modelId || (names.length ? names[0] : ""));
    }
    defModels();
    function fillDefEffort() {
      var defE = $("#defEffort"); if (!defE) return;
      var pv = defProv.value;
      effortsFor(pv).then(function (ev) {
        defE.innerHTML = ev.map(function (e) { return "<option value=" + esc(e) + ">" + esc(e) + "</option>" }).join("");
        if (ev.indexOf(def.effort) >= 0) defE.value = def.effort; else defE.value = ev[0];
      }).catch(function () {});
    }
    fillDefEffort();
    defProv.onchange = function () { def.modelId = null; defModels(); fillDefEffort() };
    $("#addProv").onclick = function () {
      var id = prompt("provider id (lowercase, unique)", "my-provider"); if (!id) return;
      id = id.trim().toLowerCase().split(/[^a-z0-9-]/).filter(Boolean).join("-");
      if (byId[id]) return toast("id exists", "err");
      S.settings.providers.push({ id: id, name: id, baseUrl: "http://127.0.0.1:8000/v1", models: [] });
      loadSettings();
    };
    $("[data-pdel]") && $$(".ghost").length; // noop guard
    $$("[data-pdel]").forEach(function (b) {
      b.onclick = function () { var i = +b.dataset.pdel; S.settings.providers.splice(i, 1); loadSettings() };
    });
    $$("[data-pfetch]").forEach(function (b) {
      b.onclick = async function () {
        var i = +b.dataset.pfetch; var tr = b.closest("tr");
        tr.querySelector("[data-f=models]").textContent = "...";
        try {
          var ppf = S.settings.providers[i];
          var models = await rpc("models.fetch", { baseUrl: ppf.baseUrl, apiKey: ppf.apiKey });
          var list = (models && models.models ? models.models : models) || [];
          var names = list.map(function (x) { return typeof x === "string" ? x : x.id });
          var pp = S.settings.providers[i]; var oldm = {}; (pp.models || []).forEach(function (x) { if (x && x.id) oldm[x.id] = x });
          pp.models = names.map(function (n) { return oldm[n] || { id: n, reasoningEfforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] } }); delete pp.modelId;
          fillModel(tr.querySelector("[data-f=model]"), names, names[0]);
          tr.querySelector("[data-f=models]").textContent = names.length + " fetched";
        } catch (e) { toast(String(e), "err"); tr.querySelector("[data-f=models]").textContent = "failed" }
      };
    });
    $$("[data-ptest]").forEach(function (b) {
      b.onclick = async function () {
        var i = +b.dataset.ptest;
        b.textContent = "testing...";
        try { var r = await rpc("models.test", { providerId: S.settings.providers[i].id }); b.textContent = "test"; toast("reply: " + (r && (r.reply || r.ok) || "alive"), "ok") }
        catch (e) { b.textContent = "test"; toast(String(e), "err") }
      };
    });
    $$("[data-plev]").forEach(function (b) {
      b.onclick = function () {
        var i = +b.dataset.plev;
        var p = S.settings.providers[i];
        if (!p) return;
        var levels = Array.isArray(p.levels) && p.levels.length ? p.levels.slice() : S_EFFORTS.map(function (v) { return { label: v, value: v } });
        var modal = document.createElement("div");
        modal.className = "levmodal";
        var rowsHtml = levels.map(function (lv, j) {
          return "<div class='levrow' data-j='" + j + "'><input type='text' class='sctl lev-label' value='" + esc(lv.label) + "' placeholder='label' style='width:120px'> <span class='dim'>→</span> <input type='text' class='sctl lev-value' value='" + esc(lv.value) + "' placeholder='api value' style='width:130px'> <button class='ghost danger lev-del' data-j='" + j + "'>x</button></div>";
        }).join("");
        modal.innerHTML = "<div class='levbox'><h3>Reasoning levels — " + esc(p.name) + "</h3>" +
          "<p class='dim' style='margin:4px 0 10px'>Map a friendly label to the API value sent as reasoning_effort. Leave empty to disable levels for this provider (falls back to server probe).</p>" +
          "<div class='levrows'>" + rowsHtml + "</div>" +
          "<div class='srow' style='margin-top:10px'><button class='ghost' id='levAdd'>+ Add level</button><button class='primary' id='levSave'>Save</button><button class='ghost' id='levClear'>Clear levels</button><button class='ghost' id='levCancel'>Cancel</button></div></div>";
        document.body.appendChild(modal);
        var box = modal.querySelector(".levbox");
        box.addEventListener("click", function (ev) { ev.stopPropagation(); });
        modal.onclick = function () { document.body.removeChild(modal); };
        function collectLevels() {
          var out = [];
          modal.querySelectorAll(".levrow").forEach(function (r) {
            var lab = r.querySelector(".lev-label").value.trim();
            var val = r.querySelector(".lev-value").value.trim();
            if (lab && val) out.push({ label: lab, value: val });
          });
          return out;
        }
        modal.querySelector("#levAdd").onclick = function () {
          var d = document.createElement("div");
          d.className = "levrow";
          var j = modal.querySelectorAll(".levrow").length;
          d.setAttribute("data-j", j);
          d.innerHTML = "<input type='text' class='sctl lev-label' value='' placeholder='label' style='width:120px'> <span class='dim'>→</span> <input type='text' class='sctl lev-value' value='' placeholder='api value' style='width:130px'> <button class='ghost danger lev-del' data-j='" + j + "'>x</button>";
          modal.querySelector(".levrows").appendChild(d);
        };
        modal.addEventListener("click", function (ev) {
          var t = ev.target;
          if (t.classList && t.classList.contains("lev-del")) {
            var row = t.closest(".levrow");
            if (row) modal.querySelector(".levrows").removeChild(row);
          }
        });
        modal.querySelector("#levSave").onclick = async function () {
          p.levels = collectLevels();
          try { await rpc("settings.save", { settings: S.settings }); S.settings = await rpc("settings.get", {}); renderModelPill(); document.body.removeChild(modal); toast("levels saved", "ok") } catch (e) { toast(String(e), "err") }
        };
        modal.querySelector("#levClear").onclick = async function () {
          p.levels = [];
          try { await rpc("settings.save", { settings: S.settings }); S.settings = await rpc("settings.get", {}); renderModelPill(); document.body.removeChild(modal); toast("levels cleared", "ok") } catch (e) { toast(String(e), "err") }
        };
        modal.querySelector("#levCancel").onclick = function () { document.body.removeChild(modal); };
      };
    });
    function collect() {
      $$("[data-pid]").forEach(function (tr, idx) {
        var p = S.settings.providers[idx];
        var v = function (f) { return tr.querySelector("[data-f=" + f + "]").value };
        p.name = v("name") || p.name;
        var bu = v("url"); if (bu) p.baseUrl = bu;
        delete p.url;
        var k = v("key"); if (k && k.indexOf("*") < 0) p.apiKey = k;
        if (Array.isArray(p.levels)) { /* levels edited via modal, kept as-is */ }
        var sel = tr.querySelector("[data-f=model]");
        var names = (sel && sel.options.length) ? [].slice.call(sel.options).map(function (o) { return o.value }) : [];
        if (names.length) {
          var oldm2 = {}; (p.models || []).forEach(function (x) { if (x && x.id) oldm2[x.id] = x });
          p.models = names.map(function (n) { return oldm2[n] || { id: n, reasoningEfforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] } });
          delete p.modelId;
        }
      });
      S.settings.default = { providerId: defProv.value, modelId: $("#defModel").value, effort: $("#defEffort").value };
      S.settings.allowSelfUpdate = $("#allowUp").checked;
    }
    $("#saveProv").onclick = async function () {
      collect();
      try { await rpc("settings.save", { settings: S.settings }); S.settings = await rpc("settings.get", {}); renderModelPill(); $("#setOut").textContent = "saved " + fmtT(Date.now()); toast("settings saved", "ok") } catch (e) { toast(String(e), "err") }
    };
    $("#checkUp").onclick = async function () {
      $("#upOut").textContent = "checking...";
      try { var r = await rpc("self.update", {}); $("#upOut").textContent = r.upToDate ? "up to date" : (r.updated ? "updated" : String(r.message || "")) } catch (e) { $("#upOut").textContent = String(e) }
    };
  }
  function modal(title, html, onOk, okLabel) {
    return new Promise(function (resolve) {
      var host = $("#modalHost");
      host.innerHTML = '<div class="card"><h2 style="font-size:15px;margin-bottom:10px">' + esc(title) + "</h2>" + html +
        '<div class="row" style="margin-top:14px;justify-content:flex-end"><button class="ghost" id="mCancel">Cancel</button><button class="primary" id="mOk">' + esc(okLabel || "OK") + "</button></div></div>";
      host.style.display = "grid";
      var close = function (ok) { host.style.display = "none"; host.innerHTML = ""; if (ok) resolve(); };
      $("#mCancel").onclick = function () { close(false) };
      $("#mOk").onclick = async function () {
        if (onOk) { try { await onOk(); close(true) } catch (e) { toast(String(e), "err") } }
        else close(true);
      };
    });
  }
  window.modal = modal;
  var PALETTE = [
    ["Go to Chat", function () { showView("chat") }],
    ["Go to Overview", function () { showView("overview") }],
    ["Go to Sessions", function () { showView("sessions") }],
    ["Go to Minions", function () { showView("minions") }],
    ["Go to Scheduler", function () { showView("scheduler") }],
    ["Go to Initiative", function () { showView("initiative") }],
    ["Go to Memory", function () { showView("memory") }],
    ["Go to Tools", function () { showView("tools") }],
    ["Go to Projects", function () { showView("projects") }],
    ["Go to What I see", function () { showView("self") }],
    ["Go to Devices", function () { showView("devices") }],
    ["Go to Settings", function () { showView("settings") }],
    ["Go to Logs", function () { showView("logs") }],
    ["Go to Realtime", function () { showView("realtime") }],
    ["New chat session", function () { showView("sessions"); setTimeout(function () { var b = $("#newSessBtn"); if (b) b.click() }, 100) }],
    ["Dispatch minion task", function () { showView("minions"); setTimeout(function () { var f = $("#mTask"); if (f) f.focus() }, 50) }],
    ["Pair a new device", function () { showView("devices"); setTimeout(function () { var f = $("#pairKind"); if (f) f.focus() }, 50) }],
    ["Search memory", function () { showView("memory"); setTimeout(function () { var f = $("#mq"); if (f) f.focus() }, 50) }],
    ["Check for updates", function () { rpc("self.update", {}).then(function (r) { toast(r.upToDate ? "up to date" : String(r.message || "")) }, function (e) { toast(String(e), "err") }) }],
    ["Reconnect gateway", function () { window.OH.reconnect(); toast("reconnecting") }]
  ];
  var palOpen = false;
  function palette() {
    if (palOpen) return;
    palOpen = true;
    var host = $("#modalHost");
    host.innerHTML = '<div class="card" id="palette"><input id="palInput" placeholder="type a command..." autocomplete="off"><div id="palList"></div></div>';
    host.style.display = "grid";
    var sel = 0;
    function close() { palOpen = false; host.style.display = "none"; host.innerHTML = "" }
    function render() {
      var q = $("#palInput").value.toLowerCase();
      var items = PALETTE.filter(function (p) { return p[0].toLowerCase().indexOf(q) >= 0 });
      $("#palList").innerHTML = items.map(function (p, i) { return "<div class='prow " + (i === 0 ? "on" : "") + "'>" + esc(p[0]) + "</div>" }).join("") || "<div class='dim' style='padding:10px'>no matches</div>";
      sel = 0;
      $$("#palList .prow").forEach(function (r, i) {
        r.onclick = function () { close(); var found = PALETTE.find(function (x) { return x[0] === r.textContent }); if (found) found[1]() };
      });
    }
    render();
    $("#palInput").oninput = render;
    $("#palInput").onkeydown = function (e) {
      var rows = $$("#palList .prow");
      if (e.key === "ArrowDown") sel = Math.min(sel + 1, rows.length - 1);
      else if (e.key === "ArrowUp") sel = Math.max(0, sel - 1);
      else if (e.key === "Enter") { if (rows[sel]) rows[sel].click(); return }
      else if (e.key === "Escape") { close(); return }
      else return;
      e.preventDefault();
      rows.forEach(function (x, i) { x.classList.toggle("on", i === sel) });
    };
    host.onclick = function (e) { if (e.target === host) close() };
    $("#palInput").focus();
  }
  document.addEventListener("DOMContentLoaded", function () {
    $$(".nav button").forEach(function (b) { b.onclick = function () { showView(b.dataset.view) } });
    $("#menuBtn").onclick = function () { document.querySelector("#sidebar").classList.toggle("open") };
    $("#newChatBtn").onclick = async function () {
      try { var s = await rpc("sessions.create", { title: "chat " + fmtT(Date.now()) }); await loadSessionsCount(); await openChat(s.id); showView("chat") } catch (e) { toast(String(e), "err") }
    };
    $("#sendBtn").onclick = function () { if (sending) stopChat(); else sendChat(); };
    var mb2 = $("#micBtn"); if (mb2) mb2.onclick = function () { micToggle() };
    var sb2 = $("#speakBtn");
    if (sb2) {
      sb2.classList.toggle("on", V.autoSpeak);
      sb2.onclick = function () {
        V.autoSpeak = !V.autoSpeak;
        localStorage.setItem("oh.autospeak", V.autoSpeak ? "1" : "0");
        sb2.classList.toggle("on", V.autoSpeak);
        sb2.title = V.autoSpeak ? "auto-speak replies: on" : "auto-speak replies: off";
        toast("auto-speak " + (V.autoSpeak ? "on" : "off"), "ok");
      };
    }
    if (window.OH.onEvent) window.OH.onEvent("voice.settings", function () { loadVoiceCard(); });
    $("#chatInput").addEventListener("keydown", function (e) {
      if (slashOpen()) {
        if (e.key === "Escape") { e.preventDefault(); slashHide(); return }
        if (e.key === "Tab" || e.key === "Enter") {
          if (e.key === "Enter" && ("/" + slashList[slashSel]) === this.value.trim()) { slashHide() }
          else { e.preventDefault(); slashPick(this); return }
        } else if (e.key === "ArrowUp") { e.preventDefault(); slashMove(-1); return }
        else if (e.key === "ArrowDown") { e.preventDefault(); slashMove(1); return }
      }
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendChat(); return }
      if (e.key === "ArrowUp" && this.selectionStart === 0 && this.selectionEnd === 0 && this.value.indexOf("\n") === -1) {
        if (histIdx === -1) { if (!hist.length) return; histDraft = this.value; histIdx = hist.length - 1 }
        else if (histIdx === 0) { e.preventDefault(); return }
        else histIdx--;
        this.value = hist[histIdx] || ""; e.preventDefault(); this.setSelectionRange(this.value.length, this.value.length); this.style.height = Math.min(this.scrollHeight, 200) + "px";
      } else if (e.key === "ArrowDown" && histIdx >= 0) {
        if (histIdx >= hist.length - 1) { histIdx = -1; this.value = histDraft }
        else { histIdx++; this.value = hist[histIdx] || "" }
        e.preventDefault(); this.style.height = Math.min(this.scrollHeight, 200) + "px";
      }
    });
    $("#chatInput").addEventListener("input", function () { slashCheck(this); this.style.height = "auto"; this.style.height = Math.min(this.scrollHeight, 200) + "px" });
    $("#paletteBtn").onclick = palette;
    document.addEventListener("keydown", function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); palette() }
    });
    document.addEventListener("click", function (e) {
      var el = e.target.closest ? e.target.closest("[data-openview],[data-open],[data-openchat],[data-mshow],[data-mkill],[data-jrun],[data-jdis],[data-jdel],[data-tyes],[data-trem],[data-tno],[data-grev],[data-prev],[data-ack],[data-dmanage],[data-pdel],[data-plink]") : null;
      if (!el) return;
      var d = el.dataset;
      if (d.openview) showView(d.openview);
      else if (d.open) openChat(d.open);
      else if (d.openchat) { openChat(d.openchat); showView("chat") }
      else if (d.mshow) showMinion(d.mshow);
      else if (d.mkill) rpc("agents.kill", { id: d.mkill }).then(function () { toast("killed " + String(d.mkill).slice(0, 6)); loadMinions() }, function (e2) { toast(String(e2), "err") });
      else if (d.isen) rpc("initiative.setEnabled", { id: d.isen, enabled: d.dis === "true" }).then(function(){ toast("watch updated"); loadInitiative(); });
      else if (d.isd) { if (confirm("remove this watch?")) rpc("initiative.remove", { id: d.isd }).then(function(){ toast("watch removed"); loadInitiative(); }); }
      else if (d.pdel) { if (confirm("remove this project?")) rpc("projects.remove", { id: d.pdel }).then(function(){ toast("project removed"); loadProjects(); }); }
      else if (d.plink) { openLinkForm(d.plink); }
      else if (d.jrun) rpc("schedule.runNow", { id: d.jrun }).then(function (r) { toast(r.ok ? "running" + (r.id ? " " + String(r.id).slice(0, 6) : "") : String(r.error), r.ok ? "" : "err"); loadScheduler() });
      else if (d.jdis) rpc("schedule.setDisabled", { id: d.jdis, disabled: d.dis === "true" }).then(loadScheduler);
      else if (d.jdel) rpc("schedule.remove", { id: d.jdel }).then(loadScheduler);
      else if (d.tyes) toolRespond(d.tyes, true, false);
      else if (d.trem) toolRespond(d.trem, true, true);
      else if (d.tno) toolRespond(d.tno, false, false);
      else if (d.grev) { var parts = d.grev.split("|"); rpc("grants.revoke", { deviceId: parts[0], tool: parts[1] }).then(function () { toast("revoked"); loadTools() }, function (e2) { toast(String(e2), "err") }) }
      else if (d.prev) rpc("pairing.revoke", { id: d.prev }).then(function () { toast("revoked"); loadDevices() });
      else if (d.ack) rpc("alerts.ack", { id: d.ack }).then(function () { toast("alert acked"); loadOverview() });
      else if (d.dmanage) manageDevice(d.dmanage);
    });
    async function manageDevice(id) {
      try {
        var devs = await rpc("devices.list", {});
        var d = devs.filter(function (x) { return String(x.id) === String(id) })[0];
        if (!d) { toast("device not found", "err"); return }
        var m = d.meta || {};
        var trustNow = !!m.trusted;
        var noteNow = m.note || "";
        var aliasNow = d.alias || (m.alias) || "";
        var allowNow = (m.allow || []).join(", ");
        var notifNow = !!(m.notifications && m.notifications.enabled);
        modal("Manage device", "<div class='dim' style='margin-bottom:10px'>id <code>" + esc(String(id)) + "</code></div>" +
          "<div class='row'><span style='width:150px' class='dim'>alias</span><input id='mdAlias' style='flex:1' placeholder='" + esc(String(d.name || id)) + "' value='" + esc(aliasNow) + "'></div>" +
          "<div class='row'><span style='width:150px' class='dim'>note</span><input id='mdNote' style='flex:1' placeholder='what this device is' value='" + esc(noteNow) + "'></div>" +
          "<div class='row'><span style='width:150px' class='dim'>trusted</span><label style='display:flex;gap:6px;align-items:center'><input id='mdTrust' type='checkbox'" + (trustNow ? " checked" : "") + "> skip approval prompts for this device's offered tools</label></div>" +
          "<div class='row'><span style='width:150px' class='dim'>allowed tools</span><input id='mdAllow' style='flex:1' placeholder='e.g. notify, screenshot (empty = all offered)' value='" + esc(allowNow) + "'></div>" +
          "<div class='row'><span style='width:150px' class='dim'>notifications</span><label style='display:flex;gap:6px;align-items:center'><input id='mdNotif' type='checkbox'" + (notifNow ? " checked" : "") + "> push events to this device</label></div>" +
          "<div class='row' style='justify-content:flex-start'><button class='ghost danger' id='mdForget'>Forget this device</button><span class='dim'>removes the stored profile (pairings are revoked separately)</span></div>", async function () {
          var patch = { id: id };
          var al = $("#mdAlias").value.trim(); if (al !== aliasNow) patch.alias = al;
          var no = $("#mdNote").value.trim(); if (no !== noteNow) patch.note = no;
          var tr = $("#mdTrust").checked; if (tr !== trustNow) patch.trusted = tr;
          var aw = $("#mdAllow").value.trim(); if (aw !== allowNow) patch.allow = aw ? aw.split(",").map(function (x) { return x.trim() }).filter(Boolean) : [];
          var nt = $("#mdNotif").checked;
          if (nt !== notifNow) patch.notifications = { enabled: nt };
          if (Object.keys(patch).length > 1) await rpc("devices.profile", patch);
          toast("profile saved");
          loadDevices();
        }, "Save");
        $("#mdForget").onclick = async function () {
          try { await rpc("devices.forget", { id: id }); toast("device forgotten"); loadDevices(); $("#mCancel").onclick(); } catch (e2) { toast(String(e2), "err") }
        };
      } catch (e) { toast(String(e), "err") }
    }
    async function toolRespond(id, approved, remember) {
      try { await rpc("tools.respond", { id: id, approved: approved, remember: remember }); toast(approved ? "approved" : "denied"); loadTools() } catch (e) { toast(String(e), "err") }
    }
    window.OH.onEvent = function (topic, data) {
      if (topic === "chat.stream") {
        if (S.streaming && data && data.sessionId === S.session) {
          var liveBubble = S.streaming.parentElement;
          if (data.reasoning) {
            S.think = (S.think || "") + (data.tok || "");
            var pre = liveBubble && liveBubble.querySelector("details.think pre");
            if (pre) pre.textContent = S.think.length > 4000 ? S.think.slice(-4000) : S.think;
            $("#chatLog").scrollTop = $("#chatLog").scrollHeight;
          } else if (data.tok) {
            S.streaming.dataset.buf = (S.streaming.dataset.buf || "") + data.tok;
            S.streaming.innerHTML = md(S.streaming.dataset.buf);
            $("#chatLog").scrollTop = $("#chatLog").scrollHeight;
          }
        }
      } else if (topic === "chat.notify") {
        toast((data && data.title ? data.title + ": " : "") + (data && data.body ? data.body : ""), "ok");
        if (data && data.sessionId && data.sessionId !== S.session) {
          var ch = document.querySelector("#chatHead .chdots");
          if (ch) ch.classList.add("ping");
        }
      } else if (topic === "sessions.changed") { loadSessionsCount(); if (S.view === "sessions") loadSessions(); }
      else if (topic === "initiative.fire") { toast("dot acted on: " + String(data.label || data.id || "watch"), "ok"); if (S.view === "initiative") loadInitiative(); }
      else if (topic === "initiative.changed") { if (S.view === "initiative") loadInitiative(); }
      else if (topic === "settings.changed") { rpc("settings.get", {}).then(function (st) { S.settings = st; renderModelPill(); if (S.view === "settings") loadSettings() }).catch(function () { }) }
      else if (topic === "chat.tool") {
        if (S.streaming && data && data.sessionId === S.session) {
          var tb = S.streaming.parentElement;
          if (tb) {
            var host = tb.querySelector(".stepsbody"); var det = tb.querySelector("details.steps");
            if (!host) { det = document.createElement("details"); det.className = "steps"; det.open = true; det.innerHTML = '<summary>▸ Dettagli tecnici</summary><div class="stepsbody"></div>'; tb.insertBefore(det, S.streaming); host = det.querySelector(".stepsbody"); }
            var sig = data.tool + "|" + JSON.stringify(data.args || {});
            var prev = null;
            for (var i = host.children.length - 1; i >= 0; i--) { if (host.children[i].dataset.sig === sig) { prev = host.children[i]; break } }
            var line = document.createElement("div"); line.className = "stepline"; line.dataset.sig = sig;
            if (data.status !== "running" && data.tool === "share_file" && typeof data.result === "string" && data.result.charAt(0) === "{") { try { var fr = JSON.parse(data.result); if (fr && fr.file) { var fc = document.createElement("div"); fc.innerHTML = fileCard(fr.file, "File disponibile"); var tgt = tb.querySelector(".md"); if (tgt && tgt.nextSibling) tb.insertBefore(fc.firstChild, tgt.nextSibling); else tb.appendChild(fc.firstChild); } } catch (e2) {} }
            if (data.status === "running") { line.classList.add("run"); line.textContent = "\u25d0 " + data.tool; if (prev) prev.replaceWith(line); else host.appendChild(line); }
            else { line.innerHTML = stepLine(data); if (prev) prev.replaceWith(line); else host.appendChild(line); }
            var nEl = det.querySelector(".n"); if (nEl) nEl.textContent = String(host.children.length);
            var tmt = tb.querySelector(".meta"); if (tmt) { var tg = tmt.querySelector(".badge.live"); if (!tg) { tg = document.createElement("span"); tg.className = "badge live"; tmt.appendChild(tg); } tg.textContent = "\u2699 " + data.tool; }
            $("#chatLog").scrollTop = $("#chatLog").scrollHeight;
          }
        }
      }
      else if (topic === "agents.changed") { if (S.view === "overview") loadOverview(); else if (S.view === "minions") loadMinions(); else S.minions = []; }
      else if (topic === "device.up" || topic === "device.down") { if (S.view === "devices") loadDevices(); else if (S.view === "overview") loadOverview() }
      else if (topic === "tools.ask") { toast("a device wants to run a tool", ""); if (S.view === "tools") loadTools() }
      else if (topic === "alert.fired") { toast("alert: " + ((data && data.name) || "service") + " is down", "err"); if (S.view === "overview") loadOverview() }
      else if (topic === "alert.resolved") { toast("resolved: " + ((data && data.name) || "service") + " is back up", "ok"); if (S.view === "overview") loadOverview() }
      // P17-R04 (gated): the host-authenticated invalidation event (the
      // R01 honest limit #3 is now IN SCOPE): the editor epoch guard
      // consumes it — a late preview/apply response from a PREVIOUS
      // authority NEVER re-populates the screen. The gate ABSENT => the
      // event is NEVER pushed (the baseline stands unchanged).
      else if (topic === "administration.invalidated") { admInvalidate(data); }
      else if (topic === "memory.added") { if (S.view === "memory") doMemoryBrowse() }
    };
    var everOpen = false;
    var offTimer = null;
    function setOffline(off) {
      var bar = $("#offlineBar"); if (!bar) return;
      if (off) {
        bar.classList.remove("hidden");
        var t0 = Date.now();
        if (offTimer) clearInterval(offTimer);
        offTimer = setInterval(function () {
          var s = Math.floor((Date.now() - t0) / 1000);
          var el = $("#offlineSec"); if (el) el.textContent = s >= 60 ? Math.floor(s / 60) + "m " + (s % 60) + "s" : s + "s";
        }, 1000);
      } else {
        bar.classList.add("hidden");
        if (offTimer) { clearInterval(offTimer); offTimer = null }
      }
    }
    window.addEventListener("offline", function () { if (everOpen) setOffline(true) });
    window.addEventListener("online", function () { window.OH.reconnect() });
    window.OH.onOpen = async function () {
      everOpen = true;
      setOffline(false);
      $("#connDot").classList.add("on");
      $("#tokenGate").classList.add("hidden");
      $("#app").classList.remove("hidden");
      if (!S.settings) { try { S.settings = await rpc("settings.get", {}) } catch (e) { } }
      renderModelPill();
      await loadSessionsCount();
      if (!S.loaded) { S.loaded = true; await openChat(S.session); showView("chat") }
      renderChatHead();
    };
    window.OH.onClose = function () { $("#connDot").classList.remove("on"); if (everOpen) setOffline(true) };
    // BC04 (REV-G-001-61): the REAL invalidation signal available in this
    // baseline — the host WS connection closes (a gateway restart / the
    // host-config invalidation). While the host connection is down the
    // dashboard CANNOT verify a current authority: the previously-viewed
    // privileged data is REMOVED (fail closed) and the epoch bump
    // discards any in-flight load — a late response belonging to the
    // PREVIOUS authorization can NEVER re-populate the screen.
    // HONEST LIMIT (recorded, never simulated): the p16Dashboard gate
    // (incl. hostAuthorizedIdentities) resolves ONCE in the Gateway
    // constructor — a privilege LOSS takes effect at the NEXT
    // host-config resolution (restart), NOT mid-flight on a running
    // instance; this baseline has NO host mechanism for dynamic
    // in-flight invalidation (and NO second IAM is introduced).
    var prevDashClose = window.OH.onClose;
    window.OH.onClose = function () {
      if (typeof prevDashClose === "function") prevDashClose.apply(this, arguments);
      // P17-R04/R05 (W14): the WS close ALSO clears the EDITOR state
      // (fail closed): the epoch is bumped (LATE editor responses are
      // DISCARDED — they can NEVER re-populate the screen) and the
      // privileged editor state is REMOVED.
      ADM.epoch++;
      ADM.applyPending = null;
      ADM.on = false;
      ADM.status = null;
      ADM.open = null;
      // P18-D (gated): the WS close ALSO clears the WhatsApp connection
      // state (fail closed): the epoch is bumped (LATE transport responses
      // are DISCARDED — they can NEVER re-populate the screen) and the
      // projected transport status is REMOVED.
      WA.epoch++;
      WA.on = false;
      WA.status = null;
      WA.qr = null;
      WA.qrExpiresAt = 0;
      WA.pendingResume = false;
      if (S.view === "whatsapp") {
        var waHost = $("#v-whatsapp");
        if (waHost) waHost.innerHTML = waInvalidatedHtml();
      }
      if (DASH.m !== null || S.view === "dashboard") {
        dashInvalidate();
        if (S.view === "dashboard") renderDashInvalidated($("#v-dashboard"));
      }
    };
    function showGate(msg) {
      $("#tokenGate").classList.remove("hidden");
      $("#app").classList.add("hidden");
      $("#tokenErr").textContent = msg || "";
      // UI-BC03: the SIMPLE method is first — focus the one-time code input.
      setTimeout(function () { var bi = $("#bootInput"); if (bi && bi.offsetParent !== null) bi.focus(); else { var ti = $("#tokenInput"); if (ti) ti.focus() } }, 100);
      loadAuthInfo();
    }
    var authInfo = null;
    async function loadAuthInfo() {
      try { authInfo = await (await fetch("/auth/info")).json(); } catch (e) { return; }
      var pw = $("#pwRow"), orow = $("#oauthRow");
      if (!pw || !authInfo || authInfo.ok === false) return;
      pw.classList.toggle("hidden", !authInfo.hasPassword);
      if (orow && authInfo.providers) {
        orow.innerHTML = authInfo.providers.map(function (p) {
          return "<button class='ghost' style='margin-right:6px' data-oauth='" + esc(p.name) + "'>Continua con " + esc(p.name) + "</button>";
        }).join("");
      }
    }
    document.addEventListener("click", function (ev) {
      var b = ev.target && ev.target.closest ? ev.target.closest("[data-oauth]") : null;
      if (b) location.href = "/oauth/" + b.dataset.oauth + "/start";
    });
    // UI-BC03: "Continua" opens the collapsed "▸ Altri metodi di accesso"
    // disclosure (the admin token + password login live inside it).
    var gateCont = $("#gateContinue");
    if (gateCont) gateCont.onclick = function () {
      var d = $("#advAccess");
      if (d) { d.open = true; var ti = $("#tokenInput"); if (ti) ti.focus() }
    };
    $("#tokenBtn").onclick = doToken;
    $("#tokenInput").addEventListener("keydown", function (e) { if (e.key === "Enter") doToken() });
    // PKG-BC03: one-time local bootstrap — the code shown in the launcher
    // terminal becomes an EXISTING cookie session (no token in URLs/history).
    var bootB = $("#bootBtn");
    if (bootB) bootB.onclick = doBoot;
    var bootI = $("#bootInput");
    if (bootI) bootI.addEventListener("keydown", function (e) { if (e.key === "Enter") doBoot() });
    async function doBoot() {
      var v = $("#bootInput").value.trim();
      if (!v) return showGate("Inserisci il codice temporaneo mostrato nella finestra di avvio.");
      $("#tokenErr").textContent = "Verifica del codice…";
      try {
        var r = await fetch("/bootstrap/local", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: v }) });
        var j = await r.json();
        if (!j.ok) { showGate(j.error || "Accesso non riuscito: controlla il codice e riprova."); return; }
        everOpen = false;
        window.OH.reconnect();
        setTimeout(function () { if (!everOpen) showGate("Accesso effettuato ma connessione non riuscita: riprova.") }, 2500);
      } catch (e) { showGate("Accesso non riuscito: " + e.message) }
    }
    var pwB = $("#pwBtn");
    if (pwB) pwB.onclick = doPw;
    var pwI = $("#pwInput");
    if (pwI) pwI.addEventListener("keydown", function (e) { if (e.key === "Enter") doPw() });
    async function doPw() {
      var v = $("#pwInput").value;
      if (!v) return showGate("Inserisci la password.");
      $("#tokenErr").textContent = "Accesso in corso…";
      try {
        var r = await fetch("/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: v }) });
        var j = await r.json();
        if (!j.ok) { showGate(j.error || "Accesso non riuscito: controlla la password e riprova."); return; }
        everOpen = false;
        window.OH.reconnect();
        setTimeout(function () { if (!everOpen) showGate("Accesso effettuato ma connessione non riuscita: riprova.") }, 2500);
      } catch (e) { showGate("Accesso non riuscito: " + e.message) }
    }
    async function doToken() {
      var v = $("#tokenInput").value.trim();
      if (!v) return showGate("Inserisci prima il token del gateway.");
      window.OH.setToken(v);
      everOpen = false;
      $("#tokenErr").textContent = "Connessione…";
      window.OH.reconnect();
      setTimeout(function () { if (!everOpen) showGate("Non connesso: controlla il token e riprova.") }, 2500);
    }
    window.OH.connect();
    setTimeout(function () {
      if (!everOpen) showGate(localStorage.getItem("oh.token") ? "Non connesso: controlla il token e riprova." : "");
    }, 1500);
    setInterval(function () {
      if (S.view === "minions") loadMinions();
      else if (S.view === "tools") loadTools();
      else if (S.view === "overview") loadOverview();
    }, 3000);
  });
  // P16-D (gated, DEFAULT-OFF): reveal the dashboard nav button ONLY when the
  // gate is ENABLED (the dashboard.matrix probe RPC succeeds with the
  // projection shape). Gate ABSENT (default) => the rpc refuses ("unknown
  // method") => the button stays HIDDEN and the production baseline stands
  // unchanged (no new visible nav button; existing views untouched).
  document.addEventListener("DOMContentLoaded", function () {
    var probe = function () {
      rpc("dashboard.matrix", {}).then(function (m) {
        var b = document.getElementById("navDashboard");
        if (b && m && m.experimental === true) b.classList.remove("hidden");
      }).catch(function () { /* gate ABSENT (default): the button stays hidden */ });
    };
    // P18-D (gated, DEFAULT-OFF): reveal the WhatsApp nav button ONLY when
    // the whatsappTransport gate is ENABLED (the whatsapp.transport.status
    // probe RPC SUCCEEDS). Gate ABSENT (default) => the rpc refuses
    // ("unknown method") => the button stays HIDDEN and the production
    // baseline stands unchanged (no new visible nav button).
    var probeWa = function () {
      rpc("whatsapp.transport.status", {}).then(function () {
        var b = document.getElementById("navWhatsApp");
        if (b) b.classList.remove("hidden");
      }).catch(function (err) {
        // P18-UI05 (ADDITIVE): the gate is PRESENT but the transport is
        // NOT composed => the RPC refuses EXPLICITLY with NOT-COMPOSED:
        // the button is REVEALED and the view renders the explicit
        // "Trasporto non installato" state (never silent). Gate ABSENT
        // (default) => "unknown method" => the button stays HIDDEN (the
        // production baseline stands unchanged).
        var s = String(err == null ? "" : err);
        if (/NOT-COMPOSED/.test(s)) {
          var b = document.getElementById("navWhatsApp");
          if (b) b.classList.remove("hidden");
        }
      });
    };
    // UI-C-BC01-R1 (gated, DEFAULT-OFF) + UI-C-BC07 (P0): the probe with
    // the EXPLICIT classification — probeGov() USED to catch EVERY error
    // of chat.personal.status the SAME way (the absent method was
    // INDISTINGUISHABLE from a transient unavailability => the initial
    // S.governed=false could cause an UNINTENDED fallback to the legacy
    // path). Now:
    //   SUCCESS governed:true        => "governed" (personal history +
    //                                  governed personal sends);
    //   ERROR "unknown method"       => "legacy" (the gate is ABSENT =>
    //                                  legacy EXPLICITLY configured =>
    //                                  the expected compatibility, the
    //                                  baseline byte-identical);
    //   SUCCESS governed:false       => "unavailable" (the seam exists
    //                                  but the governed plane is NOT
    //                                  active => personal send
    //                                  SUSPENDED — NEVER a silent legacy
    //                                  fallback);
    //   ANY OTHER ERROR (timeout /   => "unknown" (INDETERMINATE =>
    //   transient failure)            personal send suspended +
    //                                  automatic reconnection).
    // The state is RESET to "unknown" BEFORE every probe: a STALE state
    // is NEVER reused across a reconnection or an identity change (the
    // page stays open).
    var govReprobeTimer = null;
    var govReprobeDelay = 2000;
    function scheduleGovReprobe() {
      if (govReprobeTimer) return;
      govReprobeTimer = setTimeout(function () {
        govReprobeTimer = null;
        probeGov();
      }, govReprobeDelay);
    }
    function cancelGovReprobe() {
      if (govReprobeTimer) { clearTimeout(govReprobeTimer); govReprobeTimer = null; }
      govReprobeDelay = 2000;
    }
    var probeGov = function () {
      S.govState = "unknown";
      S.governed = false;
      return rpc("chat.personal.status", {}).then(function (st) {
        S.govState = (st && st.governed === true) ? "governed" : "unavailable";
      }).catch(function (err) {
        var s = String(err == null ? "" : err);
        S.govState = /unknown method/i.test(s) ? "legacy" : "unknown";
      }).then(function () {
        S.governed = S.govState === "governed";
        if (S.govState === "governed" || S.govState === "legacy") {
          cancelGovReprobe();
        } else {
          // INDETERMINATE/UNAVAILABLE: the automatic reconnection with a
          // growing backoff (the WS client already reconnects on close;
          // this covers the transient failures on an OPEN socket).
          govReprobeDelay = Math.min(govReprobeDelay * 2, 30000);
          scheduleGovReprobe();
        }
        // Identity change / reconnection with the page open: the chat
        // view re-renders with the FRESH state (a stale personal view is
        // NEVER left standing).
        if (S.view === "chat" && S.loaded && S.govRendered !== S.govState) { openChat(S.session); }
        S.govRendered = S.govState;
        renderGovStatus();
      });
    };
    var prev = window.OH.onOpen;
    window.OH.onOpen = async function () {
      // The probe runs BEFORE the boot chat view (the default view becomes
      // the personal governed conversation when the gate is PRESENT).
      await probeGov();
      if (typeof prev === "function") await prev.apply(this, arguments);
      probe(); probeWa();
    };
    // UI-C-BC07 (P0): the WS close (reconnection / identity change with
    // the page open) resets a GOVERNED-MODE state to INDETERMINATE — a
    // stale state is NEVER reused; the next open re-probes and the chat
    // view re-renders with the fresh state. A LEGACY install (the gate
    // ABSENT => state "legacy") keeps its explicit legacy state (the
    // baseline stands unchanged).
    var prevGovClose = window.OH.onClose;
    window.OH.onClose = function () {
      if (typeof prevGovClose === "function") prevGovClose.apply(this, arguments);
      if (S.govState === "governed" || S.govState === "unavailable") {
        S.govState = "unknown";
        S.governed = false;
        renderGovStatus();
        if (S.view === "chat") openChat(S.session);
      }
    };
  });
})();