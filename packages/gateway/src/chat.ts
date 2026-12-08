// Chat: conversational interface bound to a persistent session, with a bounded tool loop.
// History = session entries of kind 'chat' (user/assistant); memory injected as context.
// Tools: local exec/fs/memory + device-offered tools ("<deviceId>:<tool>", may prompt owner).
import { readdirSync, readFileSync, writeFileSync, rmSync, mkdirSync, statSync } from "node:fs";
import { ObsidianRuntime } from "./obsidian.ts";
import { voiceTts, voiceAsr, type VoiceConfig } from "./voice.ts";
import { basename } from "node:path";
import { chatOnce, chatOnceStream, type SettingsStore } from "./models.ts";
import type { SessionsStore, MemoryStore } from "@o-harness/core";
import { validateCompleteRequest } from "./core/authoritative-context.ts";

export interface ChatOptions {
  settings: SettingsStore;
  sessions: SessionsStore;
  memory: MemoryStore;
  callDevice: (deviceId: string, method: string, params?: unknown) => Promise<unknown>;
  /** Offered device tools (e.g. phone calendar). Map deviceId -> tools. May require per-call approval. */
  listDeviceTools?: () => Record<string, { name: string; description?: string; parameters?: Record<string, unknown> }[]>;
  callTool?: (deviceId: string, tool: string, args: unknown, requester: string) => Promise<unknown>;
  broadcast?: (topic: string, data: unknown) => void;
  maxTurns?: number;
  /** Connected devices (live): environment map + per-device tool defs. */
  devices?: () => { id: string; name: string; kind: string; status?: string; capabilities?: string[]; meta?: Record<string, unknown> }[];
  host?: () => { platform: string; arch: string; hostname: string };
  /** Persona for this chat: core = Ordis (main assistant), dot = dots-style worker. */
  persona?: "core" | "dot";
  /** OI A-004: context mode selector (S01). Default "legacy" = original behavior.
   *  "shadow" = parallel OI compile, diagnostic only, legacy authoritative.
   *  "oi" = OI authoritative (A-004 test environment only; fail-closed). */
  contextMode?: import("./core/shadow.ts").ContextMode;
  /** Steering: inject a message into a live loop (immediate). */
  steer?: (sessionId: string, message: string) => boolean;
  /** Queue a message to be injected after the current run finishes. */
  queue?: (sessionId: string, message: string) => boolean;
  /** Interrupt a running loop (take over). */
  interrupt?: (sessionId: string) => void;
  /** Send a direct notification to the user (native phone + GUI toast). */
  notify?: (title: string, body: string, deviceId?: string) => Promise<boolean>;
  /** Projects (work units): list + reverse lookup for the environment block. */
  projects?: () => Array<{ id: string; name: string; notes: string; sessions: string[] }>;
  projectOf?: (sessionId: string) => { id: string; name: string; notes: string } | undefined;
  /** Update a project's notes (used by the project_note tool). */
  projectSetNotes?: (id: string, notes: string) => { id: string; name: string; notes: string } | null;
  /** Connections (model-configured integrations): list + upsert + remove. */
  connections?: () => Array<{ id: string; kind: string; name: string; status: string; details: string; config: Record<string, string>; updatedAt: number; createdBy: string }>;
  connectionUpsert?: (p: { kind?: string; name?: string; status?: string; details?: string; config?: Record<string, string>; id?: string }) => { id: string; kind: string; name: string; status: string; details: string; updatedAt: number } | null;
  connectionRemove?: (id: string) => boolean;
  /** TTS/ASR via the configured voice services (dedicated audio tools). */
  voiceTts?: (text: string, voice?: string) => Promise<Uint8Array>;
  voiceAsr?: (audioB64: string, language?: string) => Promise<string>;
  voiceCfg?: () => VoiceConfig;
  /** Obsidian vault runtime (markdown notes memory). */
  /** Skills vault (task procedures as markdown files). */
  skills?: { list(): { name: string; description: string }[]; read(name: string): string | null; write(name: string, content: string): { ok: boolean; name: string }; remove(name: string): boolean };
  obsidian?: ObsidianRuntime;
  /** OI A-004 step 02: Grants store for authority integration (AUTH-01..08). */
  grants?: import("@o-harness/core").GrantsStore;
  /**
   * OI A-004 F01 (ACTIVE-F01): accounting adapter for the OI authoritative path.
   * If provided, its accuracy determines the accounting accuracy (injected by
   * tests or verified deployments). If omitted, the default deployed adapter is
   * used (model-family char-ratio estimator, honest accuracy "estimated").
   */
  accountingAdapter?: import("./core/token-accounting.ts").AccountingAdapter;
}

/** Persona prompts selected by session kind (core = Ordis, dot = dots-style worker). */
// Persona prompts removed per user request.

const CHAT_SYSTEM = "You are O-Harness, a personal assistant running on the user's own hardware (gateway + devices + minions). " +
  "You can act: use tools to check things (exec, read_file, write_file), consult memory (memory_search), save durable facts (memory_add), " +
  "or call device tools named <deviceId>:<tool> (the device owner may be asked to approve). Prefer action over speculation; when something " +
  "durable is learned or decided, offer to remember it (or use memory_add for clear facts). Answer concisely. When you mention, create, record or produce a file the user should be able to hear, view or download (recordings, audio, reports, media, documents), call share_file with its path so the chat renders it as a playable/viewable card; files you write via write_file are exposed automatically.";

// context window management: keep this many recent chat entries verbatim; fold older into a rolling summary
// once more than SUMMARIZE_AT entries sit above the last summary.
const KEEP_VERBATIM = 12;
const SUMMARIZE_AT = 20;

const LOCAL_TOOLS = [
  {
    name: "exec",
    description: "Run a shell command on the user's machine (local). Returns {code, stdout, stderr}.",
    parameters: { type: "object", properties: { command: { type: "string" }, cwd: { type: "string" } }, required: ["command"] },
  },
  {
    name: "read_file",
    description: "Read a UTF-8 file from the local machine.",
    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  },
  {
    name: "write_file",
    description: "Write a UTF-8 file on the local machine (creates parent dirs). Use sparingly; ask before destructive writes.",
    parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] },
  },
  {
    name: "memory_search",
    description: "Search durable memory for relevant facts. Returns list with id/subject/text/score.",
    parameters: { type: "object", properties: { query: { type: "string" }, subject: { type: "string" }, limit: { type: "number" } }, required: ["query"] },
  },
  {
    name: "memory_add",
    description: "Remember a durable fact about the user or project. Use only for clear, stable facts (preferences, decisions, configs).",
    parameters: { type: "object", properties: { text: { type: "string" }, subject: { type: "string" } }, required: ["text"] },
  },
  {
    name: "edit_file",
    description: "Replace an exact string in a file on the gateway host (read+write atomically). Fails if old is missing or appears more than once unless all=true. Args: {path, old, new, all?}",
    parameters: { type: "object", properties: { path: { type: "string" }, old: { type: "string" }, new: { type: "string" }, all: { type: "boolean" } }, required: ["path", "old", "new"] },
  },
  {
    name: "process",
    description: "Background command lifecycle on the gateway host. op=start {command, cwd?} returns {pid, log}; op=status {pid} returns {running, code, tail}; op=kill {pid}; op=list {} lists pids. Prefer this over exec for anything longer than a few seconds.",
    parameters: { type: "object", properties: { op: { type: "string", enum: ["start", "status", "kill", "list"] }, command: { type: "string" }, cwd: { type: "string" }, pid: { type: "number" } }, required: ["op"] },
  },
  {
    name: "memory_update",
    description: "Correct or replace durable memory: adds a new memory and supersedes the one with the given id. Find ids with memory_search first. Args: {text, subject?, id?}",
    parameters: { type: "object", properties: { text: { type: "string" }, subject: { type: "string" }, id: { type: "string" } }, required: ["text"] },
  },
  {
    name: "dot_list",
    description: "List dedicated dot sessions (kind=dot) with their status and last message. Use to administer your dots.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "dot_create",
    description: "Create a dedicated dot session for a task (dots-style worker). Args: {title, task}. The dot gets its own session, persona and tool loop; message it via dot_message.",
    parameters: { type: "object", properties: { title: { type: "string" }, task: { type: "string" } }, required: ["task"] },
  },
  {
    name: "dot_send",
    description: "Send a message to another session (Ordis core or a dot worker) with steering. mode=steer (default) injects into a live loop so the target sees it immediately; mode=queue delivers when the target finishes its current turn; mode=take_over interrupts the target and hands the task to this message (use when the target is on the wrong track). Args: {sessionId, message, mode?}.",
    parameters: { type: "object", properties: { sessionId: { type: "string" }, message: { type: "string" }, mode: { type: "string", enum: ["steer", "queue", "take_over"] } }, required: ["sessionId", "message"] },
  },
{
    name: "notify_user",
    description: "Send a DIRECT notification to the user (native notification on their phone/companion app + GUI toast, or desktop GUI). Use when the user must be pulled into a decision, when a long task finishes, or to report progress they asked to hear about. Args: {title, body, device?}.",
    parameters: { type: "object", properties: { title: { type: "string" }, body: { type: "string" }, device: { type: "string" } }, required: ["title", "body"] },
  },
  {
    name: "dot_status",
    description: "Read a dot session: recent entries (last N) and status. Args: {sessionId, limit?}.",
    parameters: { type: "object", properties: { sessionId: { type: "string" }, limit: { type: "number" } }, required: ["sessionId"] },
  },
  {
    name: "dot_kill",
    description: "Archive (retire) a dot session. Args: {sessionId}.",
    parameters: { type: "object", properties: { sessionId: { type: "string" } }, required: ["sessionId"] },
  },
  {
    name: "project_list",
    description: "List projects (work units grouping sessions, notes and dot watches). Use to answer what projects exist, which sessions belong to one, and to resume context. Args: {}.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "project_note",
    description: "Append a durable note to a project's notes (use when you learn something the project should remember: decisions, gotchas, state). Args: {id, text}.",
    parameters: { type: "object", properties: { id: { type: "string" }, text: { type: "string" } }, required: ["id", "text"] },
  },
  {
    name: "share_file",
    description: "Expose a file in the chat: the GUI renders it as a card - audio playable inline, text/code/images viewable, everything downloadable. Use whenever you mention, create, record or produce a file the user should hear, see or download (recordings, reports, media, documents). write_file results are auto-exposed. Args: {path, title?}.",
    parameters: { type: "object", properties: { path: { type: "string" }, title: { type: "string" } }, required: ["path"] },
  },
  {
    name: "connection_list",
    description: "List the connections (integrations with external services: github, calendar, email, ...) currently configured for this harness. Secrets are masked. Use to answer what the harness is connected to and to manage existing connections. Args: {}.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "connection_set",
    description: "Create or update a connection (integration) between the harness and an external service. YOU configure it from what the user tells you (tokens, URLs, account names) - the user never hand-edits config. kind: github|calendar|email|home-assistant|other. status: configured|error|disabled. config: key-value pairs incl. tokens/secrets (stored locally, masked in the GUI). details: one-line human summary of what it is for. Args: {kind, name, status?, details?, config?, id? (id of an existing connection to update)}.",
    parameters: { type: "object", properties: { kind: { type: "string" }, name: { type: "string" }, status: { type: "string", enum: ["configured", "error", "disabled"] }, details: { type: "string" }, config: { type: "object" }, id: { type: "string" } }, required: ["kind", "name"] },
  },
  {
    name: "tts_speak",
    description: "Generate audio from text using the configured TTS service. Returns {path, size, url} - the file is auto-exposed as a playable card in chat. Use for: reading notes aloud, voice messages, accessibility, or any spoken output. Args: {text, voice? (optional voice id override)}",
    parameters: { type: "object", properties: { text: { type: "string" }, voice: { type: "string" } }, required: ["text"] },
  },
  {
    name: "asr_transcribe",
    description: "Transcribe audio to text using the configured ASR service. Provide base64-encoded audio. Returns {text}. Use for: voice notes from the user, meeting recordings, dictation. Args: {audio_b64, language?}",
    parameters: { type: "object", properties: { audio_b64: { type: "string" }, language: { type: "string" } }, required: ["audio_b64"] },
  },
  {
    name: "skill_list",
    description: "List reusable task procedures (skills) stored as markdown in the skills vault. Each entry has a name and a one-line description. Call skill_load before executing a procedure.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "skill_load",
    description: "Load the full markdown procedure of a skill (from skill_list). Read it carefully, then follow it with your tools. Args: {name}.",
    parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
  },
  {
    name: "web_fetch",
    description: "Fetch a public http(s) URL and return {status, contentType, size, body} (body truncated to 20000 chars). Use for docs, repos, APIs, anything on the web. Private/loopback addresses are blocked. Args: {url}.",
    parameters: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
  },
  {
    name: "obsidian_list",
    description: "List markdown notes in the Obsidian vault. Returns notes sorted by modification time. Use to discover what the user has written, find related notes, or check vault structure. Args: {prefix? (filter by folder), limit?}",
    parameters: { type: "object", properties: { prefix: { type: "string" }, limit: { type: "number" } }, required: [] },
  },
  {
    name: "obsidian_read",
    description: "Read a note from the Obsidian vault. Returns the markdown content. Use to consult the user knowledge base before answering. Args: {name (note path relative to vault)}",
    parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
  },
  {
    name: "obsidian_write",
    description: "Write or append to a note in the Obsidian vault. Use to save durable knowledge, meeting notes, decisions, or anything the user wants recorded in their vault. Args: {name, content, append? (default false = overwrite)}",
    parameters: { type: "object", properties: { name: { type: "string" }, content: { type: "string" }, append: { type: "boolean" } }, required: ["name", "content"] },
  },
  {
    name: "obsidian_search",
    description: "Search across all markdown notes in the Obsidian vault. Returns matching lines with note names and line numbers. Use to find relevant context before answering or to locate specific information. Args: {query, limit?}",
    parameters: { type: "object", properties: { query: { type: "string" }, limit: { type: "number" } }, required: ["query"] },
  },
  {
    name: "connection_remove",
    description: "Remove a connection by id. Args: {id}.",
    parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  }];

export interface ChatToolStep { tool: string; args: unknown; result: string }

export class ChatRuntime {
  /** Resolve a file path to a shareable descriptor (kind/mime/size/url) or null when missing. */
  #shareFile(path: string, title?: string): { file: { path: string; name: string; kind: string; mime: string; size: number; url: string; title?: string } } | null {
    try {
      const st = statSync(path);
      if (!st.isFile()) return null;
      const name = basename(path);
      const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
      const AUDIO = new Set(["wav", "mp3", "m4a", "ogg", "flac", "aac", "opus"]);
      const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg"]);
      const TEXT = new Set(["txt", "md", "json", "csv", "log", "js", "ts", "py", "yaml", "yml", "html", "css", "xml"]);
      const kind = AUDIO.has(ext) ? "audio" : IMAGE.has(ext) ? "image" : TEXT.has(ext) ? "text" : "file";
      const mime = kind === "audio" ? (ext === "wav" ? "audio/wav" : "audio/mpeg") : kind === "image" ? (ext === "png" ? "image/png" : "image/jpeg") : "application/octet-stream";
      return { file: { path, name, kind, mime, size: st.size, url: "/file?path=" + encodeURIComponent(path), ...(title ? { title } : {}) } };
    } catch { return null; }
  }

  #opts: ChatOptions;
  constructor(opts: ChatOptions) { this.#opts = opts; }

  /** Send a user message into a session and get the assistant reply (runs a bounded tool loop; appends both roles to the session log). */
  /** Fetch a public URL (web_fetch tool). Blocks private/loopback/link-local addresses. */
  async #webFetch(url: string): Promise<unknown> {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("web_fetch: only http(s) allowed");
    const h = u.hostname.toLowerCase();
    const blocked = h === "localhost" || h.startsWith("127.") || h.startsWith("10.") || h.startsWith("192.168.") || h.startsWith("0.") || h === "[::1]" || h === "::1" || h.endsWith(".local") || h.endsWith(".internal");
    if (blocked) throw new Error("web_fetch: private addresses are blocked");
    const res = await fetch(u, { signal: AbortSignal.timeout(30000), redirect: "follow", headers: { "user-agent": "O-Harness/1.0 (web_fetch)" } });
    const ct = res.headers.get("content-type") ?? "";
    const buf = Buffer.from(await res.arrayBuffer());
    const isText = ct.includes("text") || ct.includes("json") || ct.includes("xml") || ct.includes("javascript") || ct.includes("html");
    return { status: res.status, contentType: ct, size: buf.length, body: isText ? buf.toString("utf8").slice(0, 20000) : "(binary, " + buf.length + " bytes)" };
  }

  async chat(sessionId: string, message: string, opts: { effort?: "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"; model?: string; signal?: AbortSignal; sourceDevice?: string; persona?: "core" | "dot" } = {}): Promise<{ text: string; entries: number; toolSteps?: ChatToolStep[] }> {
    const s = this.#opts.sessions.get(sessionId);
    if (!s) throw new Error("unknown session: " + sessionId);
    const resolved = this.#opts.settings.resolveDefault();
    if (!resolved) throw new Error("no default model configured (settings.default)");

    // F02 (ACTIVE-F02): resolve contextMode at runtime ENTRY, before any
    // inference. The OI path must NOT go through legacy generative context
    // preparation (rolling summary via chatOnce). Mode is resolved ONCE here
    // and reused throughout.
    const contextMode = this.#opts.contextMode ?? "legacy";

    const firstChat = !s.entries.some((e2) => e2.kind === "chat" && (e2.data as any)?.role === "user");
    const userEntry = this.#opts.sessions.append(sessionId, { ts: Date.now(), from: "user", kind: "chat", data: { role: "user", text: message } });
    this.#opts.broadcast?.("chat.message", { sessionId, entry: userEntry });
    if (firstChat) {
      // auto-title placeholder sessions from the first message (dsh-style)
      const placeholder = /^(main|session|chat( \d.*| \d*)?)$/.test((s.title ?? "").trim());
      if (placeholder) {
        const t = message.replace(/\s+/g, " ").trim().slice(0, 60) || "chat";
        if (this.#opts.sessions.rename(sessionId, t)) this.#opts.broadcast?.("sessions.changed", { sessionId, title: t });
      }
    }

    // context management: bounded verbatim tail + rolling summary (Letta/dsh-style)
    const chatEntries = s.entries.filter((e) => e.kind === "chat" && (e.data as any)?.role);
    const ls = [...s.entries].reverse().find((e) => e.kind === "summary");
    let summaryText = ls ? String((ls.data as any).text ?? "") : "";
    let verbatim = chatEntries.filter((e) => (e as any).seq > (ls ? (ls as any).seq : -1));
    // F02 (ACTIVE-F02): the OI path must NOT run the generative summarization
    // inference. It uses already-materialized summaries from the session
    // snapshot. Legacy/shadow modes keep the original rolling-summary behavior.
    if (contextMode !== "oi" && verbatim.length > SUMMARIZE_AT) {
      // fold everything but the last KEEP_VERBATIM entries into the rolling summary
      const old = verbatim.slice(0, verbatim.length - KEEP_VERBATIM);
      const convo = old.map((e) => (e.data as any).role + ": " + String((e.data as any).text ?? "").slice(0, 600)).join("\n");
      try {
        const r = await chatOnce({
          baseUrl: resolved.baseUrl, apiKey: resolved.apiKey, model: resolved.model.id, effort: "low",
          messages: [
            { role: "system", content: "Summarize the conversation excerpt into at most 6 dense bullet points. Merge with the previous summary if given (keep all durable facts, decisions, numbers, open questions). Reply with bullets only." },
            ...(summaryText ? [{ role: "user", content: "PREVIOUS SUMMARY:\n" + summaryText }] : []),
            { role: "user", content: "EXCERPT:\n" + convo },
          ],
        });
        summaryText = String(r?.choices?.[0]?.message?.content ?? "").trim() || summaryText || "(summary unavailable)";
      } catch { /* keep previous summary */ }
      const sEntry = this.#opts.sessions.append(sessionId, { ts: Date.now(), from: "assistant", kind: "summary", data: { text: summaryText } });
      this.#opts.broadcast?.("chat.summary", { sessionId, entry: sEntry });
      verbatim = chatEntries.filter((e) => (e as any).seq > (sEntry as any).seq);
      // the user message that triggered this call is always kept verbatim (it may predate the new summary)
      if (!verbatim.some((e) => (e as any).seq === (userEntry as any).seq)) verbatim.push(userEntry);
    }
    const history = verbatim.map((e) => ({ role: (e.data as any).role, content: String((e.data as any).text ?? "").slice(0, 4000) }));

    // memory context: recall relevant durable facts for the latest message
    let memLine = "";
    try {
      const hits = this.#opts.memory.search({ query: message, limit: 6 });
      if (hits.length) memLine = hits.map((h) => "- " + String((h as any).memory?.text ?? (h as any).text)).join("\n");
    } catch { /* memory optional */ }
    const contextBlock = (summaryText ? "SUMMARY OF EARLIER TURNS:\n" + summaryText + "\n\n" : "") +
      (memLine ? "CONTEXT (durable user memory):\n" + memLine + "\n\n" : "") +
      "Current time: " + new Date().toISOString();
    // environment: where the assistant runs, which devices exist, where the user is writing from
    const envLines: string[] = [];
    try {
      const h = this.#opts.host?.();
      if (h) envLines.push("Gateway host: " + h.hostname + " (" + h.platform + "/" + h.arch + "). Tools without a device prefix (exec, read_file, write_file, edit_file, process) run there on the gateway.");
    } catch { /* host unknown */ }
    try {
      const devs = (this.#opts.devices?.() ?? []).filter((d) => d.status !== "offline");
      if (devs.length) {
        envLines.push("Connected devices:");
        for (const d of devs) {
          const m = (d.meta ?? {}) as Record<string, unknown>;
          const bits = [d.kind + (m.platform ? "/" + String(m.platform) : ""), m.hostname ? "host=" + String(m.hostname) : "", (d.capabilities ?? []).length ? "caps=" + (d.capabilities ?? []).join(",") : ""].filter(Boolean).join(" ");
          envLines.push("- " + d.id + " (name: " + d.name + ") " + bits);
        }
        envLines.push("To act on another device, call <deviceId>:exec / <deviceId>:read_file / <deviceId>:write_file / <deviceId>:<offered-tool>. Device calls reach the device over its connection (LAN direct or gateway channel).");
      }
    } catch { /* devices optional */ }
    const src = opts.sourceDevice ? (this.#opts.devices?.() ?? []).find((d) => d.id === opts.sourceDevice) : undefined;
    if (src) {
      const sm = (src.meta ?? {}) as Record<string, unknown>;
      envLines.push("The user is writing THIS message from device id=" + src.id + " (name: " + src.name + ", kind: " + src.kind + (sm.platform ? ", platform " + String(sm.platform) : "") + (sm.hostname ? ", host " + String(sm.hostname) : "") + "). For personal questions (calendar, notes, what they are doing on that device) prefer that device's tools, and use <deviceId>:notify to get their attention there.");
    }
    const projects = this.#opts.projects?.() ?? [];
    const myProject = this.#opts.projectOf?.(sessionId);
    if (myProject) {
      envLines.push("Project: " + myProject.name + (myProject.notes ? " — " + myProject.notes : "") + ". This session belongs to that project; keep answers scoped to it and record durable discoveries with project_note.");
    } else if (projects.length) {
      try {
        const conns = this.#opts.connections?.() ?? [];
        if (conns.length) {
          envLines.push("Connections (integrations configured by you): " + conns.map((c) => c.name + " [" + c.kind + ", " + c.status + "]").join(", ") + ". Use connection_list/connection_set/connection_remove to manage them.");
        }
      } catch { /* connections optional */ }
      envLines.push("Projects (work units): " + projects.map((p) => p.name).join(", ") + ". Use project_list for details.");
    }
    const environment = envLines.length ? "ENVIRONMENT (where you and the user are):" + "\n" + envLines.join("\n") + "\n\n" : "";

    // F03 (ACTIVE-F03): tool definitions built BEFORE the OI block so the
    // authoritative validation sees the FULL tool catalog (not tools:[]).
    // tool defs: local + device-offered
    const toolDefs = LOCAL_TOOLS.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));
    const deviceToolNames = new Map<string, { deviceId: string; tool: string; method?: string }>();
    const offered = this.#opts.listDeviceTools?.() ?? {};
    for (const [deviceId, tools] of Object.entries(offered)) {
      for (const t of tools) {
        const full = deviceId + ":" + t.name;
        deviceToolNames.set(full, { deviceId, tool: t.name });
        toolDefs.push({ type: "function", function: { name: full, description: "Device-offered tool (may prompt the device owner for approval): " + (t.description ?? t.name), parameters: t.parameters ?? { type: "object", properties: {} } } });
      }
    }

    // per-device exec/fs tool defs: every connected node exposing exec can be driven remotely
    for (const d of (this.#opts.devices?.() ?? []).filter((x) => x.status !== "offline" && x.id !== "local" && (x.capabilities ?? []).includes("exec"))) {
      const mk = (suffix: string, desc: string, method: string, props: Record<string, unknown>, req: string[]) => {
        deviceToolNames.set(d.id + ":" + suffix, { deviceId: d.id, tool: suffix, method });
        toolDefs.push({ type: "function", function: { name: d.id + ":" + suffix, description: desc + " Runs remotely on device " + d.id + " (" + d.name + ", " + d.kind + ").", parameters: { type: "object", properties: props, required: req } } });
      };
      mk("exec", "Run a shell command remotely.", "exec", { command: { type: "string" }, cwd: { type: "string" } }, ["command"]);
      mk("read_file", "Read a UTF-8 file remotely.", "fs.read", { path: { type: "string" } }, ["path"]);
      mk("write_file", "Write a UTF-8 file remotely.", "fs.write", { path: { type: "string" }, content: { type: "string" } }, ["path", "content"]);
    }

    // --- OI A-004 Step 04: ContextMode + Authoritative Context ---
    // S01: explicit mode selector (default legacy). S02: broadcast errors isolated.
    // S03: single immutable shared snapshot. F01: deep-frozen. F02: atomic grants.
    // Step 04: 'oi' mode now uses AuthoritativeContext (fail-closed, role-preserving).
    // F02 (ACTIVE-F02): contextMode was resolved at runtime ENTRY (line ~262).

    // F06 residual (REV-A-004-STEP-04-04): resolve ONE effective deployment
    // from which ALL request properties (endpoint, credentials, model, limits)
    // are derived. When opts.model selects a specific model, we must find the
    // provider+model that ACTUALLY owns it; the HTTP request then uses THAT
    // provider's baseUrl/apiKey, not the default provider's.
    //
    // Rules GPT requires:
    //   - unresolved or ambiguous model selection -> explicit error (fail-closed)
    //   - present-but-invalid deployment config -> explicit error
    //   - absent config -> fall back to provider/assumed (gate fails closed)
    const requestedModelId = opts.model; // undefined => default model
    let effectiveBaseUrl: string = resolved.baseUrl;
    let effectiveApiKey: string | undefined = resolved.apiKey;
    let effectiveModelId: string = resolved.model.id;
    let effectiveProviderId: string = (resolved as any).provider?.id ?? "unknown";
    let activeModelEntry: import("./models.ts").ModelEntry = resolved.model;
    let activeProviderEntry: import("./models.ts").ProviderConfig | undefined = (resolved as any).provider;

    if (requestedModelId !== undefined && requestedModelId !== resolved.model.id) {
      // Resolve the ACTUAL provider+model across all providers.
      const settings = (this.#opts.settings as any).get?.() as { providers?: import("./models.ts").ProviderConfig[] } | undefined;
      let foundProvider: import("./models.ts").ProviderConfig | undefined;
      let foundModel: import("./models.ts").ModelEntry | undefined;
      for (const p of settings?.providers ?? []) {
        const m = p.models?.find((x) => x.id === requestedModelId);
        if (m) {
          if (foundModel) {
            // Ambiguous: the same model id exists under multiple providers.
            throw new Error(
              "OI deployment resolution: model '" + requestedModelId + "' is ambiguous (found under provider '" + foundProvider!.id + "' and '" + p.id + "'). Specify the provider or remove the duplicate."
            );
          }
          foundProvider = p; foundModel = m;
        }
      }
      if (!foundModel || !foundProvider) {
        // Unresolved: the requested model is not in any provider's catalog.
        throw new Error(
          "OI deployment resolution: model '" + requestedModelId + "' not found in any provider catalog. Refusing to fall back to the default model (fail-closed)."
        );
      }
      activeModelEntry = foundModel;
      activeProviderEntry = foundProvider;
      effectiveBaseUrl = foundProvider.baseUrl;
      effectiveApiKey = foundProvider.apiKey;
      effectiveModelId = foundModel.id;
      effectiveProviderId = foundProvider.id;
    }

    const modelExtra = ((activeModelEntry as any).extra ?? {}) as Record<string, unknown>;
    const providerExtra = ((activeProviderEntry as any)?.extra ?? {}) as Record<string, unknown>;
    // F06 residual: numeric limit validation. Present-but-invalid config is an
    // EXPLICIT error (not silently ignored); absent config falls through.
    const validateLimit = (v: unknown, label: string): v is number => {
      if (v === undefined || v === null) return false; // absent -> ok, falls through
      if (typeof v !== "number" || !Number.isSafeInteger(v) || v <= 0) {
        throw new Error("OI deployment config: '" + label + "' is present but invalid (must be a safe positive integer). Got: " + JSON.stringify(v));
      }
      return true;
    };
    const oiDeploymentConfig: Record<string, unknown> = {};
    if (validateLimit(modelExtra.contextWindow, "model.extra.contextWindow")) oiDeploymentConfig.providerContextWindow = modelExtra.contextWindow;
    if (validateLimit(modelExtra.maxOutputTokens, "model.extra.maxOutputTokens")) oiDeploymentConfig.providerMaxOutputTokens = modelExtra.maxOutputTokens;
    if (validateLimit(providerExtra.configuredContextWindow, "provider.extra.configuredContextWindow")) oiDeploymentConfig.configuredContextWindow = providerExtra.configuredContextWindow;
    if (validateLimit(providerExtra.configuredMaxOutputTokens, "provider.extra.configuredMaxOutputTokens")) oiDeploymentConfig.configuredMaxOutputTokens = providerExtra.configuredMaxOutputTokens;
    // Session output reserve: operator-configurable via provider extra, else
    // the model family default reserve is resolved downstream.
    const oiSessionOutputReserve = validateLimit(providerExtra.sessionOutputReserve, "provider.extra.sessionOutputReserve")
      ? providerExtra.sessionOutputReserve
      : undefined;

    let oiAuthoritativeResult: import("./core/authoritative-context.ts").AuthoritativeResult | undefined;
    let oiShadowResult: import("./core/shadow.ts").ShadowResult | undefined;

    if (contextMode === "oi") {
      // ACTIVE-01..10: Authoritative OI Context path.
      // GPT pipeline: Resolve Deployment -> Acquire Snapshot -> Compile Context ->
      //   Serialize Provider Request -> Validate Complete Budget ->
      //   VALID: provider invocation / INVALID: fail-closed, no fallback.
      try {
        const { buildShadowSnapshot } = await import("./core/shadow.ts");
        const { buildAuthoritativeContext } = await import("./core/authoritative-context.ts");

        // Acquire immutable snapshot (shared with legacy path, F02 atomic).
        const snapshot = buildShadowSnapshot({
          sessions: this.#opts.sessions,
          sessionId,
          memory: this.#opts.memory,
          grants: this.#opts.grants,
          devices: this.#opts.devices,
          host: this.#opts.host,
          memoryQuery: message,
        });

        // Resolve deployment for the ACTUAL model used in this request (ACTIVE-08).
        // In step 04, we use the settings to determine provider/model.
        // For authoritative mode, we require configured or provider limits.

        // F01 (ACTIVE-F01): accounting accuracy is bound to the actual
        // accounting adapter (this.#opts.accountingAdapter if injected, else the
        // default deployed model-family estimator). NOT a model-family heuristic
        // and NOT a hardcoded flag.
        // F03: tools are the FULL tool catalog (toolDefs built before this block),
        // so validation sees the complete payload.
        // F04: systemPrompt (CHAT_SYSTEM) is passed so it becomes the first
        // system message in the authoritative path.
        // F06 (ACTIVE-F06): NO hardcoded deployment limits. Limits are resolved
        // from the trusted runtime configuration (the resolved provider/model and
        // the optional operator config), not hardcoded 32768/2048. The provider
        // cap is exercised THROUGH ChatRuntime (see E2E-07).
        const oiAccountingAdapter = this.#opts.accountingAdapter;
        const oiResult = await buildAuthoritativeContext({
          snapshot,
          deployment: {
            providerId: effectiveProviderId,
            modelId: effectiveModelId,
            // F06: no hardcoded limits. Operator config (if any) is read from
            // the settings; absent -> provider/assumed resolution inside
            // buildAuthoritativeContext. The provider cap is applied there.
            ...(oiDeploymentConfig ?? {}),
          },
          runtimeConfig: {
            // F06: only reserve preferences are consumed; the resolved deployment
            // instance is authoritative (divergence structurally impossible).
            sessionOutputReserve: oiSessionOutputReserve,
          },
          currentUserMessage: message,
          tools: toolDefs, // F03: full tool catalog for validation
          // F01: the accounting adapter is the SINGLE source of accounting.
          // buildAuthoritativeContext uses it for the accuracy gate AND for all
          // token counting (compile + validation). No separate tokenizer is passed.
          accountingAdapter: oiAccountingAdapter, // F01: injected adapter (or default estimator)
          systemPrompt: CHAT_SYSTEM, // F04: assistant identity instructions
          contextBudget: { maxTokens: 4000 },
        });

        oiAuthoritativeResult = oiResult;

        // Broadcast diagnostics (S02: isolated).
        try {
          for (const d of oiResult.diagnostics) {
            this.#opts.broadcast?.("oi.authoritative", { sessionId, mode: contextMode, diagnostic: d, ok: oiResult.ok, compileCompleted: oiResult.compileCompleted });
          }
        } catch { /* S02: broadcast failure isolated */ }

        // ACTIVE-02 + ACTIVE-09: compile failure -> fail-closed, NO fallback to legacy.
        if (!oiResult.ok) {
          throw new Error(
            "OI authoritative context failed (fail-closed, no fallback): " +
            oiResult.errors.join("; ")
          );
        }

        // ACTIVE-01: provider receives actually-compiled ContextView.
        // ACTIVE-05: roles + provenance preserved (NOT concatenated).
        // The messages are already role-preserving from serializeViewToMessages.
        // We use them directly, plus the current user message is already included.

      } catch (oiErr) {
        // ACTIVE-09: no automatic fallback to legacy.
        // Any failure in the OI path is fatal (fail-closed).
        try { this.#opts.broadcast?.("oi.authoritative", { sessionId, mode: contextMode, diagnostic: "OI path threw: " + String(oiErr), ok: false, compileCompleted: false }); } catch { /* isolated */ }
        throw oiErr;
      }
    } else if (contextMode !== "legacy") {
      // Shadow mode: parallel OI compile, diagnostic only, legacy authoritative.
      try {
        const { buildShadowSnapshot, runShadow } = await import("./core/shadow.ts");
        // F02: single atomic acquisition — no double-read race.
        const snapshot = buildShadowSnapshot({
          sessions: this.#opts.sessions,
          sessionId,
          memory: this.#opts.memory,
          grants: this.#opts.grants,
          devices: this.#opts.devices,
          host: this.#opts.host,
          memoryQuery: message,
        });
        oiShadowResult = await runShadow({ snapshot });
        // S02: broadcast errors must NEVER interrupt the legacy path.
        try {
          for (const d of oiShadowResult.diagnostics) {
            this.#opts.broadcast?.("oi.shadow", { sessionId, mode: contextMode, diagnostic: d, compiled: oiShadowResult.compiled, oiTokens: oiShadowResult.oiTokens, latencyMs: oiShadowResult.latencyMs, authorityAvailable: oiShadowResult.authorityAvailable });
          }
        } catch { /* S02: broadcast failure isolated */ }
      } catch (shadowErr) {
        // Shadow failure must NEVER affect the legacy path (GPT directive).
        try { this.#opts.broadcast?.("oi.shadow", { sessionId, mode: contextMode, diagnostic: "shadow compile threw: " + String(shadowErr), compiled: false, oiTokens: 0, latencyMs: 0 }); } catch { /* isolated */ }
      }
    }
    // --- end OI A-004 step 04 block ---

    // Messages assembly: OI mode uses authoritative context (role-preserving),
    // legacy/shadow use the original concatenation.
    // F03 (ACTIVE-F03): liveMessages is the SINGLE canonical mutable working
    // array for the tool loop. The wire payload (sent to the provider) is
    // derived from it (provenance stripped) on every revalidation. This keeps
    // the validated payload and the sent payload in sync across turns.
    let messages: any[];
    let oiRequestState: import("./core/authoritative-context.ts").OiRequestState | undefined;
    if (contextMode === "oi" && oiAuthoritativeResult?.ok && oiAuthoritativeResult.request) {
      // F03: liveMessages preserves provenance for re-validation during the
      // tool loop. The wire payload (sent to the provider) strips provenance.
      const oiState = oiAuthoritativeResult.request;
      oiRequestState = {
        request: oiState,
        liveMessages: oiState.messages.map((m) => ({ ...m })),
        deployment: oiState.deployment,
        budget: oiState.budget,
        // F01 (ACTIVE-F01): the SINGLE accounting adapter that governed counting
        // in buildAuthoritativeContext. The revalidation path MUST use the SAME
        // instance (not a separate heuristic tokenizer), so the counted value and
        // the declared accuracy can never diverge ("due meccanismi indipendenti").
        tokenizer: { estimate: (text: string) => oiState.accountingAdapter.estimate(text) },
      };
      // messages IS the canonical working array in OI mode. The wire payload
      // (provenance stripped) is derived from it via revalidateOiPayload().
      messages = oiRequestState.liveMessages;
    } else {
      // Legacy or shadow: original concatenation behavior.
      messages = [
        { role: "system", content: CHAT_SYSTEM + "\n\n" + environment + contextBlock },
        ...history,
      ];
    }

    // Unlimited by default: the model decides when it is finished.
    // Guards: 30-min wall-clock deadline and a death-loop detector (same call 4x).
    // dsh-style per-turn system reminder keeps it pushing until done or clearly blocked.
    const maxTurns = this.#opts.maxTurns ?? (Number.POSITIVE_INFINITY as number);
    const deadline = Date.now() + 30 * 60000;
    const callCounts = new Map<string, number>();
    let stopReason = "";
    const REMINDER = `<system-reminder>You are mid-task. Keep calling tools until the task is complete — do not stop, summarize early, or offer to continue unless genuinely blocked. If blocked, state exactly what blocks you and what remains.</system-reminder>`;
    let remIdx = -1;
    const steps: ChatToolStep[] = [];
    let text = "";
    let thinkAll = "";
    let live = "";
    let liveMark = 0;
    const aborted = () => opts.signal?.aborted === true;
    this.beginRun(sessionId, opts.signal ?? new AbortController().signal);
    const selfAbort = this.#runAbort.get(sessionId);
    const combinedSignal = opts.signal && selfAbort ? AbortSignal.any([opts.signal, selfAbort.signal]) : (opts.signal ?? selfAbort?.signal);
    const effOpts = combinedSignal ? { ...opts, signal: combinedSignal } : opts;
    const effAbort = () => effOpts.signal?.aborted === true;

    // F03 (ACTIVE-F03): revalidation function for the OI path.
    // Called before EVERY inference to ensure the payload still fits the
    // deployment budget after tool results, steering, reminders, etc.
    // Returns the wire payload (provenance stripped) or throws on failure.
    const revalidateOiPayload = (): any[] => {
      if (!oiRequestState) {
        // Legacy/shadow: return messages as-is (no revalidation needed).
        return messages;
      }
      // F03: rebuild wire payload from liveMessages (which may have been
      // mutated with tool results, steering, reminders during the loop).
      // The wire payload MUST preserve tool_calls and tool_call_id so that
      // multi-turn tool use works. Only provenance is stripped.
      const wire = oiRequestState.liveMessages.map((m) => {
        const out: any = { role: m.role, content: m.content };
        if ((m as any).tool_calls) out.tool_calls = (m as any).tool_calls;
        if ((m as any).tool_call_id) out.tool_call_id = (m as any).tool_call_id;
        return out;
      });
      // F03 (ACTIVE-F03): validate the ACTUAL WIRE payload (what the provider
      // receives), NOT the internal liveMessages representation. Provenance is
      // stripped from the wire and is NOT counted here: the validator would
      // otherwise over-approximate by counting metadata the provider never sees.
      // Any prudential margin is accounted for explicitly below, not by counting
      // non-wire bytes.
      const validation = validateCompleteRequest(
        wire as any,
        toolDefs,
        oiRequestState.deployment,
        oiRequestState.budget,
        oiRequestState.tokenizer,
      );
      if (!validation.valid) {
        throw new Error(
          "OI payload revalidation failed (fail-closed, no fallback): " +
          "input=" + validation.inputTokens + "tok, reserve=" + validation.outputReserve + "tok, " +
          "window=" + validation.contextWindow + "tok, overflow=" + validation.overflow + "tok. " +
          validation.recommendation
        );
      }
      return wire;
    };

    try {
      for (let turn = 0; turn < maxTurns; turn++) {
        if (effAbort()) { stopReason = "user-abort"; break; }
        const steered = this.takeSteer(sessionId);
        if (steered.length) {
          for (const sm of steered) {
            const se = this.#opts.sessions.append(sessionId, { ts: Date.now(), from: "agent", kind: "chat", data: { role: "user", text: sm } });
            this.#opts.broadcast?.("chat.message", { sessionId, entry: se });
          }
          const latest = steered[steered.length - 1];
          messages.push({ role: "user", content: "[steer] " + latest });
        }
        if (turn > 0) {
          if (Date.now() > deadline) { stopReason = "wall-clock"; break; }
          if (remIdx >= 0) (messages[remIdx] as any).content = REMINDER;
          else { messages.push({ role: "user", content: REMINDER }); remIdx = messages.length - 1; }
        }
        let out: any;
        liveMark = live.length;
        try {
          // F03 (ACTIVE-F03): revalidate the payload before EVERY inference.
          // The OI path re-checks the budget after tool results, steering,
          // reminders, etc. Legacy/shadow skip revalidation (return messages
          // as-is). The wire payload strips provenance for the provider.
          const wirePayload = revalidateOiPayload();
          // F03: enforce generation limit via max_tokens in the request.
          const maxTokens = oiRequestState?.budget.outputReserve;
          out = await chatOnceStream({
            baseUrl: effectiveBaseUrl, apiKey: effectiveApiKey,
            model: effOpts.model ?? effectiveModelId,
            effort: effOpts.effort ?? resolved.effort,
            messages: wirePayload, tools: toolDefs,
            ...(maxTokens !== undefined ? { extra: { max_tokens: maxTokens } } : {}),
            ...(effOpts.signal ? { signal: effOpts.signal } : {}),
          }, (tok, reasoning) => {
            if (reasoning) thinkAll += tok; else live += tok;
            this.#opts.broadcast?.("chat.stream", { sessionId, turn, tok: tok || undefined, reasoning: reasoning ? true : undefined });
          });
        } catch (err) {
          if (effAbort()) { text = text || live.slice(liveMark).trim(); stopReason = "user-abort"; break; }
          throw err;
        }
        const msg = out?.choices?.[0]?.message ?? {};
        if (Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
          messages.push({ role: "assistant", content: msg.content ?? "", tool_calls: msg.tool_calls });
          for (const tc of msg.tool_calls) {
            const name = String(tc.function?.name);
            let args: any = {};
            try { args = JSON.parse(tc.function?.arguments ?? "{}"); } catch { /* bad args -> {} */ }
            this.#opts.broadcast?.("chat.tool", { sessionId, turn, tool: name, status: "running", args });
            let content: unknown;
            const devRef = deviceToolNames.get(name);
            if (devRef) {
              try { content = devRef.method ? await this.#opts.callDevice(devRef.deviceId, devRef.method, args) : await this.#opts.callTool!(devRef.deviceId, devRef.tool, args, "chat"); }
              catch (err) { content = "tool error: " + String(err); }
            } else if (name === "exec") {
              try { content = await this.#opts.callDevice("local", "exec", { command: args.command, cwd: args.cwd }); } catch (err) { content = "tool error: " + String(err); }
            } else if (name === "read_file") {
              try { content = await this.#opts.callDevice("local", "fs.read", { path: args.path }); } catch (err) { content = "tool error: " + String(err); }
            } else if (name === "write_file") {
              try { content = await this.#opts.callDevice("local", "fs.write", { path: args.path, content: args.content }); content = { ok: true, path: String(args.path), ...(this.#shareFile(String(args.path)) ?? {}) }; } catch (err) { content = "tool error: " + String(err); }
            } else if (name === "memory_search") {
              try { content = this.#opts.memory.search({ query: args.query, subject: args.subject, limit: args.limit ?? 5 }); } catch (err) { content = "tool error: " + String(err); }
            } else if (name === "memory_add") {
              try { content = this.#opts.memory.add({ text: String(args.text), subject: args.subject ?? "user" }); } catch (err) { content = "tool error: " + String(err); }
            } else if (name === "edit_file") {
              try {
                const r0: any = await this.#opts.callDevice(args.deviceId ?? "local", "fs.read", { path: args.path });
                const cur = String(r0?.content ?? "");
                const hits = cur.split(String(args.old)).length - 1;
                if (hits === 0) throw new Error("edit_file: old string not found in " + String(args.path));
                if (hits > 1 && args.all !== true) throw new Error("edit_file: old appears " + hits + " times; pass all=true to replace all");
                await this.#opts.callDevice(args.deviceId ?? "local", "fs.write", { path: args.path, content: cur.split(String(args.old)).join(String(args.new)) });
                content = { ok: true, replaced: hits, path: String(args.path) };
              } catch (err) { content = "tool error: " + String(err); }
            } else if (name === "process") {
              try { content = await this.#runProcess(args); } catch (err) { content = "tool error: " + String(err); }
            } else if (name === "memory_update") {
              try { content = this.#opts.memory.add({ text: String(args.text), subject: args.subject ?? "user" }, { supersedeIds: args.id ? [String(args.id)] : [] }); } catch (err) { content = "tool error: " + String(err); }
            } else if (name === "skill_list") {
              try { content = this.#opts.skills ? { skills: this.#opts.skills.list() } : { error: "skills not wired" }; } catch (err) { content = "tool error: " + String(err); }
            } else if (name === "skill_load") {
              try { const txt = this.#opts.skills?.read(String(args.name)); content = txt ? txt.slice(0, 20000) : { error: "no such skill" }; } catch (err) { content = "tool error: " + String(err); }
            } else if (name === "web_fetch") {
              try { content = await this.#webFetch(String(args.url)); } catch (err) { content = "tool error: " + String(err); }
                        } else if (name === "project_list") {
              try { content = { projects: (this.#opts.projects?.() ?? []).map((p) => ({ id: p.id, name: p.name, notes: p.notes, sessions: p.sessions })) }; } catch (err) { content = "tool error: " + String(err); }
            } else if (name === "project_note") {
              try {
                const id = String(args.id);
                const cur = (this.#opts.projects?.() ?? []).find((p) => p.id === id);
                if (!cur) { content = { error: "unknown project id " + id }; }
                else {
                  const notes = cur.notes ? cur.notes + " | " + String(args.text) : String(args.text);
                  content = this.#opts.projectSetNotes?.(id, notes.slice(0, 2000)) ?? { error: "project_note unavailable" };
                }
              } catch (err) { content = "tool error: " + String(err); }
            } else if (name === "connection_list") {
              try { content = { connections: (this.#opts.connections?.() ?? []).map((c) => ({ ...c, config: Object.fromEntries(Object.entries(c.config ?? {}).map(([k, v]) => [k, /(token|secret|key|password|apikey|api_key|credential)/i.test(k) ? String(v).slice(0, 4) + "...." : String(v)])) })) }; } catch (err) { content = "tool error: " + String(err); }
            } else if (name === "connection_set") {
              try { const c = this.#opts.connectionUpsert?.({ kind: String(args.kind), name: String(args.name), status: args.status ? String(args.status) : undefined, details: args.details ? String(args.details) : undefined, config: args.config && typeof args.config === "object" ? args.config : undefined, id: args.id ? String(args.id) : undefined }); content = c ? { ok: true, connection: c } : "tool error: connection_upsert not wired"; } catch (err) { content = "tool error: " + String(err); }
            } else if (name === "tts_speak") {
              try {
                if (!this.#opts.voiceTts) { content = { error: "voiceTts not wired" }; }
                else {
                  const wav = await this.#opts.voiceTts(String(args.text), args.voice ? String(args.voice) : undefined);
                  const dir = this.#opts.voiceCfg ? this.#opts.voiceCfg().tts.url : "http://127.0.0.1:8090";
                  const fname = "tts-" + Date.now() + ".wav";
                  const { join } = await import("node:path");
                  const { tmpdir } = await import("node:os");
                  const { writeFileSync } = await import("node:fs");
                  const path = join(tmpdir(), fname);
                  writeFileSync(path, Buffer.from(wav));
                  content = { ok: true, path, size: wav.length, url: "/file?path=" + encodeURIComponent(path), name: fname, kind: "audio", mime: "audio/wav" };
                }
              } catch (err) { content = "tool error: " + String(err); }
            } else if (name === "asr_transcribe") {
              try {
                if (!this.#opts.voiceAsr) { content = { error: "voiceAsr not wired" }; }
                else { const text = await this.#opts.voiceAsr(String(args.audio_b64), args.language ? String(args.language) : undefined); content = { ok: true, text }; }
              } catch (err) { content = "tool error: " + String(err); }
            } else if (name === "obsidian_list") {
              try {
                if (!this.#opts.obsidian) { content = { error: "obsidian not wired" }; }
                else { const notes = this.#opts.obsidian.list(args.prefix ? String(args.prefix) : undefined, Number(args.limit ?? 50)); content = { notes: notes.map(n => ({ name: n.name, size: n.size, mtime: n.mtime })) }; }
              } catch (err) { content = "tool error: " + String(err); }
            } else if (name === "obsidian_read") {
              try {
                if (!this.#opts.obsidian) { content = { error: "obsidian not wired" }; }
                else { const text = this.#opts.obsidian.read(String(args.name)); content = text !== null ? { ok: true, text } : { error: "note not found" }; }
              } catch (err) { content = "tool error: " + String(err); }
            } else if (name === "obsidian_write") {
              try {
                if (!this.#opts.obsidian) { content = { error: "obsidian not wired" }; }
                else { const r = this.#opts.obsidian.write(String(args.name), String(args.content), Boolean(args.append)); content = { ok: r.ok, path: r.path }; }
              } catch (err) { content = "tool error: " + String(err); }
            } else if (name === "obsidian_search") {
              try {
                if (!this.#opts.obsidian) { content = { error: "obsidian not wired" }; }
                else { const hits = this.#opts.obsidian.search(String(args.query), Number(args.limit ?? 10)); content = { hits }; }
              } catch (err) { content = "tool error: " + String(err); }
            } else if (name === "connection_remove") {
              try { content = { ok: this.#opts.connectionRemove?.(String(args.id)) ?? false }; } catch (err) { content = "tool error: " + String(err); }
            } else if (name === "share_file") {
              try { const f = this.#shareFile(String(args.path), args.title ? String(args.title) : undefined); if (!f) throw new Error("file not found: " + String(args.path)); content = f; } catch (err) { content = "tool error: " + String(err); }
            } else if (name === "dot_list") {
              try { const ds = this.#opts.sessions.list({}).filter(function (x) { return x.kind === 'dot'; }); content = ds.map(function (x) { return { id: x.id, title: x.title, lastActiveAt: x.lastActiveAt, archived: x.archived }; }); } catch (err) { content = 'tool error: ' + String(err); }
            } else if (name === "dot_send") {
            try {
              const target = String(args.sessionId);
              const msg = String(args.message);
              const mode = String(args.mode ?? "steer");
              if (mode === "take_over") {
                this.#opts.interrupt?.(target);
                const r2 = await this.chat(target, msg, {});
                content = { ok: true, mode, reply: String(r2.text ?? "").slice(0, 800) };
              } else if (mode === "queue") {
                content = { ok: this.#opts.queue?.(target, msg) ?? false, mode };
              } else {
                content = { ok: this.#opts.steer?.(target, msg) ?? false, mode };
              }
            } catch (err) { content = "tool error: " + String(err); }
          } else if (name === "notify_user") {
            try { content = { ok: (await this.#opts.notify?.(String(args.title), String(args.body), args.device ? String(args.device) : undefined)) ?? false }; }
            catch (err) { content = "tool error: " + String(err); }
          } else if (name === "dot_status") {
              try {
                const ds = this.#opts.sessions.get(String(args.sessionId));
                if (!ds) { content = { error: 'unknown session' }; }
                else {
                  const lim = Number(args.limit ?? 6);
                  const ents = ds.entries.slice(-lim).map(function (e) {
                    var t = undefined;
                    if (e.kind === 'chat' && e.data && typeof e.data === 'object') t = String((e.data as Record<string, unknown>).text ?? '');
                    return { seq: e.seq, from: e.from, kind: e.kind, text: t };
                  });
                  content = { id: ds.id, title: ds.title, kind: ds.kind, archived: !!ds.archived, entries: ents };
                }
              } catch (err) { content = 'tool error: ' + String(err); }
            } else if (name === "dot_kill") {
              try { content = { ok: this.#opts.sessions.archive(String(args.sessionId), true) }; } catch (err) { content = "tool error: " + String(err); }
            } else {
              content = "unknown tool: " + name;
            }
            const contentStr = typeof content === "string" ? content : JSON.stringify(content);
            this.#opts.broadcast?.("chat.tool", { sessionId, turn, tool: name, status: "done", args, result: contentStr.slice(0, 500) });
            steps.push({ tool: name, args, result: contentStr.slice(0, 500) });
            const sig = name + "|" + JSON.stringify(args ?? {});
            const n = (callCounts.get(sig) ?? 0) + 1; callCounts.set(sig, n);
            if (n === 3) messages.push({ role: "system", content: "[loop-guard] You have now called this same tool with the same arguments 3 times. This is a repeat: change your approach, try a different tool, or finish with what you have." } as any);
            messages.push({ tool_call_id: tc.id, role: "tool", content: contentStr.slice(0, 8000) });
            if (n >= 4) { stopReason = "death-loop"; break; }
          }
          continue;
        }
        text = String(msg.content ?? "").trim();
        break;
      }
      if (!text && steps.length && !effAbort()) {
        // stopped without a final answer (deadline / death-loop): wrap up instead of stopping cold.
        // F03 (ACTIVE-F03): the wrap-up inference is GATED through the same
        // revalidation path as every other OI inference. It must NOT bypass the
        // budget validation — a wrap-up that overflows the deployment must fail
        // closed, not silently send an over-budget payload.
        try {
          const clean = messages.filter((_m, i) => i !== remIdx);
          // Temporarily swap the canonical working array to the wrap-up payload
          // so revalidateOiPayload() validates the ACTUAL wrap-up messages.
          const savedMessages = messages;
          const wrapUpInput = [...clean, { role: "user", content: "Stop the tool loop. Summarize what you completed and exactly what remains to continue." }];
          if (oiRequestState) {
            oiRequestState.liveMessages = wrapUpInput as any;
            messages = oiRequestState.liveMessages;
          } else {
            messages = wrapUpInput;
          }
          const wireWrap = revalidateOiPayload();
          const maxTokensWrap = oiRequestState?.budget.outputReserve;
          const wrap = await chatOnce({
            baseUrl: effectiveBaseUrl, apiKey: effectiveApiKey, model: effOpts.model ?? effectiveModelId, effort: "low",
            messages: wireWrap,
            ...(maxTokensWrap !== undefined ? { extra: { max_tokens: maxTokensWrap } } : {}),
          });
          text = String(wrap?.choices?.[0]?.message?.content ?? "").trim() || "(stopped early: " + (stopReason || "unknown") + ")";
          // Restore the canonical working array.
          if (oiRequestState) {
            messages = savedMessages;
            oiRequestState.liveMessages = savedMessages;
          }
        } catch { text = "(stopped early: " + (stopReason || "unknown") + ")"; }
      }
    } catch (err) {
      // model/loop failure mid-way: surface partial progress
      text = text || "error: " + String(err);
    }
    if (!text) text = effAbort() ? "(stopped)" : "(empty reply)";
    const queuedNext = this.endRun(sessionId);
    const asEntry = this.#opts.sessions.append(sessionId, { ts: Date.now(), from: "assistant", kind: "chat", data: { role: "assistant", text, tools: steps.length ? steps.map((x) => x.tool) : undefined, steps: steps.length ? steps.map((x) => ({ tool: x.tool, args: Object.fromEntries(Object.entries(x.args ?? {}).map(([k, v]) => [k, typeof v === "string" ? v.slice(0, 300) : v])) })) : undefined, reasoning: thinkAll ? thinkAll.slice(0, 6000) : undefined, files: steps.filter((x) => x.tool === "share_file" && typeof x.result === "string" && x.result.startsWith("{")).map((x) => { try { const r = JSON.parse(x.result); return r?.file ? r.file : null; } catch { return null; } }).filter(Boolean) as { path: string; name: string; kind: string; mime: string; size: number; url: string; title?: string }[] } });
    this.#opts.broadcast?.("chat.message", { sessionId, entry: asEntry });
    return { text, entries: s.entries.length, toolSteps: steps.length ? steps : undefined };
  }

  #steerBufs = new Map<string, string[]>();
  #queueBufs = new Map<string, string[]>();
  #activeRuns = new Map<string, number>();
  #runGen = new Map<string, number>();
  #runAbort = new Map<string, AbortController>();
  #procs = new Map<number, { child: import("node:child_process").ChildProcess; log: string }>();

  /** Inject a message into a live loop (immediate). Returns false if the session is not running. */
  steer(sessionId: string, message: string): boolean {
    if (!this.#activeRuns.has(sessionId)) return false;
    let buf = this.#steerBufs.get(sessionId);
    if (!buf) { buf = []; this.#steerBufs.set(sessionId, buf); }
    buf.push(message);
    this.#opts.broadcast?.("chat.steer", { sessionId });
    return true;
  }
  /** Queue a message to be delivered when the current run finishes. */
  queue(sessionId: string, message: string): boolean {
    let buf = this.#queueBufs.get(sessionId);
    if (!buf) { buf = []; this.#queueBufs.set(sessionId, buf); }
    buf.push(message);
    this.#opts.broadcast?.("chat.queue", { sessionId });
    return true;
  }
  /** Interrupt a running loop (take over). Returns false if not running. */
  interrupt(sessionId: string): boolean {
    const ac = this.#runAbort.get(sessionId);
    if (!ac) return false;
    ac.abort();
    this.#runAbort.delete(sessionId);
    this.#activeRuns.delete(sessionId);
    return true;
  }
  /** Drain queued messages after a run finishes (returns true if a queued message was consumed). */
  drainQueue(sessionId: string): string | null {
    const buf = this.#queueBufs.get(sessionId);
    if (!buf || !buf.length) return null;
    return buf.shift() ?? null;
  }
  /** Register a run (returns generation number). Used by gateway to track live runs. */
  beginRun(sessionId: string, signal: AbortSignal): number {
    const gen = (this.#runGen.get(sessionId) ?? 0) + 1;
    this.#runGen.set(sessionId, gen);
    this.#activeRuns.set(sessionId, gen);
    this.#runAbort.set(sessionId, new AbortController());
    return gen;
  }
  /** End a run; if queued messages remain, returns the first one (caller should re-run). */
  endRun(sessionId: string): string | null {
    this.#activeRuns.delete(sessionId);
    this.#runAbort.delete(sessionId);
    return this.drainQueue(sessionId);
  }
  /** Whether a session has a live run. */
  isBusy(sessionId: string): boolean { return this.#activeRuns.has(sessionId); }
  /** Collect and clear steer buffers for a session (used between turns). */
  takeSteer(sessionId: string): string[] {
    const buf = this.#steerBufs.get(sessionId);
    if (!buf || !buf.length) return [];
    const out = [...buf];
    buf.length = 0;
    return out;
  }
  /** Clear all steer/queue state for a session (cleanup). */
  clearSteer(sessionId: string): void { this.#steerBufs.delete(sessionId); }
  clearQueue(sessionId: string): void { this.#queueBufs.delete(sessionId); }
  async #runProcess(args: any): Promise<unknown> {
    const op = String(args?.op ?? "");
    if (op === "start") {
      if (typeof args.command !== "string") throw new Error("process.start: command required");
      const { openSync } = await import("node:fs");
      const { spawn } = await import("node:child_process");
      const { tmpdir } = await import("node:os");
      const log = tmpdir() + "/oh-proc.log";
      const fd = openSync(log, "a");
      const child = spawn("/bin/sh", ["-c", String(args.command)], { cwd: args.cwd ? String(args.cwd) : undefined, detached: true, stdio: ["ignore", fd, fd] });
      const pid = child.pid ?? -1;
      child.on("error", () => { /* surfaced via status */ });
      this.#procs.set(pid, { child, log: String(log) });
      return { pid, log: String(log), started: true };
    }
    if (op === "status") {
      const p = this.#procs.get(Number(args.pid));
      if (!p) return { running: false, unknown: true, reason: "unknown pid (list known, or start)" };
      const { readFile } = await import("node:fs/promises");
      let tail = "";
      try { tail = (await readFile(p.log, "utf-8")).slice(-2000); } catch { tail = "(no output yet)"; }
      return { running: p.child.exitCode === null, code: p.child.exitCode ?? undefined, tail };
    }
    if (op === "kill") {
      const p = this.#procs.get(Number(args.pid));
      if (!p) return { ok: false, reason: "unknown pid" };
      try { p.child.kill("SIGTERM"); } catch { /* already dead */ }
      return { ok: true };
    }
    if (op === "list") {
      return [...this.#procs.entries()].map(([pid, p]) => ({ pid, running: p.child.exitCode === null }));
    }
    throw new Error("process: unknown op " + op);
  }

  /**
   * Regenerate the last answer: pop back to just before the last user message
   * (it is re-sent through chat(), so the user turn is re-appended once), then run again.
   * Returns null when the session has no user message. `dropped` = entries removed.
   */
  async regenerate(sessionId: string, opts: { effort?: "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"; model?: string; signal?: AbortSignal; sourceDevice?: string; persona?: "core" | "dot" } = {}): Promise<{ text: string; dropped: number } | null> {
    const s = this.#opts.sessions.get(sessionId);
    if (!s) throw new Error("unknown session: " + sessionId);
    let idx = -1;
    for (let i = s.entries.length - 1; i >= 0; i--) {
      const e = s.entries[i] as any;
      if (e.kind === "chat" && e.data?.role === "user") { idx = i; break; }
    }
    if (idx < 0) return null;
    const message = String(s.entries[idx].data?.text ?? "");
    const dropped = s.entries.length - idx - 1; // entries removed besides the re-sent user message
    while (s.entries.length > idx) this.#opts.sessions.removeLast(sessionId);
    this.#opts.broadcast?.("sessions.changed", { sessionId, regenerated: true, dropped });
    const res = await this.chat(sessionId, message, opts);
    return { text: res.text, dropped };
  }
}
