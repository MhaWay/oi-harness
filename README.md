# O-Harness

Plugin-first local/remote device gateway, dsh-style: monorepo, dynamic plugins, WebSocket + JSON-RPC.

## Quickstart

```bash
pnpm install
node packages/cli/src/bin.ts gateway start   # local mode, ws://127.0.0.1:8710
node packages/cli/src/bin.ts devices         # registry
node packages/cli/src/bin.ts exec "uname -a"
# remote demo (second terminal):
node packages/cli/src/bin.ts node connect --name demo-node
node packages/cli/src/bin.ts devices
node packages/cli/src/bin.ts exec --device <node-id> "uname -a"
# sessions (shared, persistent across devices):
node packages/cli/src/bin.ts sessions
node packages/cli/src/bin.ts session append "note from the other side"
# minions (sub-agent sessions with tool loop, memory-aware):
node packages/cli/src/bin.ts minions spawn "count the .ts files in the repo"
node packages/cli/src/bin.ts minions list
node packages/cli/src/bin.ts minions spawn "write the deploy report" --depends-on <minionId>   # waits until that minion finishes
> Minions persist across restarts (~/.o-harness/minions/minions.json): running ones are marked interrupted, pending chains resume, dependsOn orders pipelines.

# memory (temporal, ADD-only, queryable at any past instant):
node packages/cli/src/bin.ts memory search "user prefers"
node packages/cli/src/bin.ts memory add "user prefers dark GUI themes" --subject user
# chat (assistant loop over sessions + memory):
node packages/cli/src/bin.ts say 'what is the hostname?'
node packages/cli/src/bin.ts chat history --session main
# pairing a phone:
node packages/cli/src/bin.ts pair create --kind mobile   # 6-digit code -> open http://<host>:<port>/m and enter it
node packages/cli/src/bin.ts pair list | pair revoke <deviceId>
node packages/cli/src/bin.ts auth set-password '<strong pw>'  # master password (scrypt) + session cookies

node packages/cli/src/bin.ts auth sessions | revoke-session <key> | logout

node packages/cli/src/bin.ts auth token-login on|off       # raw bootstrap token usable interchangeably

node packages/cli/src/bin.ts auth oauth-set google --authorize-url ... --token-url ... --userinfo-url ... --client-id ... --client-secret ... --scopes openid --subs me@gmail.com

# TLS (self-signed, auto-renewed):
node packages/cli/src/bin.ts gateway start --tls auto   # https/wss on the same port
node packages/cli/src/bin.ts node connect --url wss://<host>:<port>/node --insecure   # wss node (self-signed)

# device-offered tools + approval:
node packages/cli/src/bin.ts tools list | tools call --device <id> --tool calendar.list
node packages/cli/src/bin.ts tools pending
node packages/cli/src/bin.ts tools respond <ask-id> --approve [--remember]
node packages/cli/src/bin.ts tools grants | tools revoke <deviceId> <tool>

# companion app (exposes mic/speaker/screenshot/notify):
node packages/cli/src/bin.ts companion connect --url ws://<host>:<port>/node --name living-room
```

GUI: open http://<host>:<port>/ (token from `o-h token`): dashboard, Chat (assistant, live token streaming), Scheduler, Memory, Minions + Pairing + Tools tabs, Models settings. Mobile companion: `/m`.


```
o-h schedule create "send a summary" --daily 09:00 --label morning   # chat job in session main
o-h schedule create --task "backup notes" --every 60                     # minion job every hour
o-h schedule create "one-off ping" --once 2026-12-01T08:00:00
o-h schedule list | run <id> | disable <id> | enable <id> | remove <id>
```
## Concepts

- **Gateway (local mode)**: plugin host + device registry + WS API (`/api`) + node transport (`/node`), token-auth.
- **Device**: local (this machine, via plugin-local), remote node (`o-h node connect`), or mobile companion (pairing code + device secret, scoped).
- **Minions**: sub-agent sessions that run a tool loop (`exec`, `read_file`, `write_file`, `memory_search`, `memory_add`) against the device registry and memory; concurrency-queued, killable, each one logs to its own session.
- **Memory**: ADD-only temporal store (Mem0/Letta-inspired): supersede chains, validity windows, BM25 + recency + importance + phrase scoring; query in the past returns what was believed then.
- **Pairing & scopes**: 6-digit one-time codes redeem into device secrets with `read|write|admin` scopes; every RPC is scope-checked for device-originated sockets (fail-closed: any unmapped method is denied, and `admin` satisfies `write`, `write` satisfies `read`); revocation takes effect immediately. Authz events are audited — see Logs/audit below.
- **Device tools & grants**: the phone companion (`/m`) offers `device.info`, `calendar.list`, `calendar.create`, `notes.list`, `notes.create`, `notes.search` on connect. Invocations are brokered: standing grant -> direct invoke, else a live ask (GUI Tools tab, `o-h tools respond`, or the in-page banner on /m; owner-or-admin only). Approve & always creates a standing grant, revocable from GUI or CLI.
- **Direct channel**: a remote node also exposes a local WS server (`startDirectServer`). On `Hello` it advertises candidate addresses — LAN IPv4 + overlay IPs + `OH_ADDR_EXTRA` overrides. The gateway prefers the direct path (`transport: "direct"` in device meta), probing with a small timeout and a 15s fail-cache; if unreachable it transparently falls back to the gateway relay. Use `--no-direct` or `--direct-port N` (0 = ephemeral) to control.
- **Overlay networks (opt-in)**: `--overlay off|tailscale|zerotier` (default `off`). Tailscale and ZeroTier are *alternatives* — enable one and the node bootstraps it: if missing it installs on the fly (Linux/macOS/Windows), brings it up (`tailscale up`, or with `--overlay-auth-key`; `zerotier-cli join <net>` with `--overlay-net <netid>`) and advertises its IPs as direct candidates. Same "LAN when close, overlay when roaming" behavior.
- **Sessions**: persistent shared logs (`sessions/<id>.json`). All devices see the *same* session; `main` is auto-created. Append from anywhere, read from anywhere.
- **Plugins**: loaded dynamically by package name or path (`--plugins ./my-plugin.ts,pkg-name`).
- **Protocol**: JSON-RPC-ish messages over WebSocket (see packages/protocol).
- **TLS**: '--tls auto' serves https/wss with a self-signed cert auto-generated in <dataDir>/tls (825 days, renewed when <14d remain); pairing secrets are stored only as sha256 hashes, auth uses constant-time compare, /pair is rate-limited per IP (20 per 5 min).
- **Login & sessions**: a master password (scrypt, N=16384) enables browser login (`POST /login`, HttpOnly `ohs` cookie, 30-day sessions, per-session revoke); OAuth providers (Google/GitHub/...) can be configured and their verified `sub` allow-listed per provider so devices on other accounts link together; `tokenEnabled` config flag makes the raw bootstrap token usable or not — the two paths are interchangeable. Session/cookie auth is admin-grade like the token.

## New UI (static assets)

The gateway serves a chat-first web app at / from packages/gateway/src/ui/
(index.html, style.css, client.js, app.js - plain JS, no build step).
Chat is home; the sidebar carries sessions, minions, scheduler, memory, tools,
devices and settings, plus a Ctrl+K command palette. A hamburger opens the
sidebar on narrow viewports. Long chat histories load paginated (newest 60,
"Load earlier messages" to scroll back) — the DOM stays small even for
sessions with thousands of entries. Legacy tab-style UI is still at /legacy.

## Roadmap (vertical slices)

1. ✅ Slice 1: local gateway, plugin host, device registry, CLI, local device (exec/fs)
2. ✅ Slice 2: remote sessions — persistent shared session log, main session, node auto-reconnect (backoff, stable id)
3. ✅ Slice 3: direct channel — LAN/Tailscale direct data-plane when reachable, gateway relay fallback, address candidates + probing
4. ✅ Slice 4: web GUI (dashboard + sessions/devices/settings) and Models settings — providers, custom-add with api-fetch model dropdown, extra JSON, default model with thinking effort `none|low|medium|xhigh`, `models.test`, `self.update`
5. ✅ Slice 4-M: Minions — persistent agent runtime with tool loop (`exec`/`read_file`/`write_file`/`memory_search`/`memory_add`), concurrency queue, session-per-minion, kill, CLI + GUI dispatch tab
6. ✅ Slice 5: temporal memory layer — Mem0-style ADD-only, supersede chains, validity windows (query in the past), BM25 + recency + importance + phrase signals, RPC + CLI
7. ✅ Slice 6: pairing + authorization — 6-digit one-time codes redeem into device secrets with scopes (`read|write|admin`), per-method scope policy, revocation, `o-h pair create|list|revoke|redeem`
8. ✅ Slice 6-M: mobile companion page (`/m`) — pair with code, sessions, append messages, memory search/add, dispatch + watch minions; scoped access via device secret
9. ✅ Slice 5-C: memory consolidation - model-driven clustering (Jaccard tokens) + merge/contradict resolution, supersede chains; o-h memory consolidate [--dry-run]
10. ✅ Slice 7: mobile tool grants - devices *offer* tools (e.g. calendar); every call is brokered: standing grants (approve & always) or live per-call approval (ask -> approve/deny, owner-or-admin only); minions invoke offered tools as <deviceId>:<tool>, auto-prompting the device owner
11. ✅ Slice 9: chat interface - `o-h say` / `chat history`, GUI Chat tab, assistant loop with memory-context injection
12. ✅ Slice 10: authz hardening + TLS - CSPRNG codes, hashed secrets, rate-limited pairing, self-signed https/wss auto mode
13. ✅ More device tools - mobile companion offers 6 tools (calendar.list/create, notes.list/create/search, device.info) brokered with per-call approval + standing grants
14. ✅ Scheduler - time-triggered chat messages or minion runs (every N min / daily HH:mm / once ISO), persistent across restarts, enable/disable/runNow; o-h schedule ...
15. ✅ Context management (chat) — bounded verbatim tail + rolling model-summarized history (Letta/dsh-style), memory recall injected every turn; `o-h say` keeps long conversations cheap
17. ✅: new hybrid UI - chat-first shell, static assets, command palette, responsive hamburger, legacy tab UI at /legacy
19. ✅ Error tracking & logs: structured LogStore (ring + daily JSONL), logs.tail/stats/resolve RPC+CLI, GUI Logs view with model-assisted analysis
20. ✅ Voice: local ASR/TTS adapter (LFM3), mic dictation + speak/reply buttons in chat, listen buttons on history, Settings > Voice card with probe (`o-h voice ...`)
21. ✅ Monitoring & alerts: service probes (models/http/ws) + fired/resolved alerts with ack, Overview panel (services table + open alerts + Re-check now), `o-h monitor ...`
22. ✅ CI/CD: GitHub Actions (pnpm + Node 24, `pnpm test` on push/PR to main)18. ✅ Slice 14: login & sessions - master password (scrypt) with HttpOnly session cookies, OAuth providers with sub allow-lists (device linking across accounts), `tokenEnabled` flag (token/password interchangeable), session revoke + logout, rate-limited login, CLI `o-h auth ...`, GUI gate password row + Settings Access panel
23. ✅ Caching: in-process model response cache (deterministic auxiliary calls: consolidation, log analysis) keyed by model+messages, stats/clear RPC+CLI+Settings panel
24. ✅ Testing: unit suites for auth (scrypt+sessions+cookies), voice config, tool broker (offer/grants/ask/approve/deny/timeout), settings store — 31 tests, all offline
25. ✅ Security pass: CSP + nosniff + frame/deny headers on every response, 1 MiB request-body limit (→ 413), maxPayload caps on all websockets; inline-script hash policy noted as follow-up

### Logs (error tracking + model-assisted resolution)
26. ✅ Storage & atomicity: all JSON stores persist via atomic write-tmp+fsync+rename (no torn files on crash); config, sessions, memory, pairing, grants, settings, auth, voice, scheduler, monitor, minions
27. ✅ Instance registry (scaling/gestione istanze): heartbeated instance files under data dir, duplicate-gateway detection, `o-h instances`, health reports `others`
28. ✅ Companion apps: `o-h companion connect` runs a device that exposes OS tools (16kHz mic capture, speaker playback, screenshot, notifications) to the broker — per-call approval with standing grants, environment errors propagate to the caller. Lets non-secure (plain-IP) installs reach mic/screen/audio that browsers block.
29. ✅ Mobile /m redesign — chat-first page reusing the new UI assets (pairing, chat+voice, minions, memory, tool approvals, device tools)
30. ✅ Backups: automatic daily ZIP snapshots of the data dir (atomic, prune-to-keep), manual run/list/restore via RPC+CLI+Settings card
31. ✅ Doctor self-check: `o-h doctor` runs a full one-shot self-check (config, live gateway, instance duplicates, disk space, every model provider, voice services, TLS material, backup freshness, runtime) and prints pass/fail with fix hints; same via `doctor.run` RPC, and a "Run doctor" button in the GUI Overview
32. ✅ Alert notifications: fired/resolved events toast in the GUI and land as entries in a dedicated `alerts` session (durable, restart-safe, browsable like chat history)
33. ✅ Resolver sessions: `o-h logs resolve` keeps its own session (`logs-resolver`) — every analysis is appended as an entry and previous rounds are replayed into the next prompt, so investigations stay continuous across calls
34. ✅ Streaming thinking + tool badges: reasoning tokens stream live into a collapsible *Thinking* panel inside the reply bubble (dsh-style, collapsed when done), and each tool call appears as a live ⚙ badge as it executes. Chat history persists the reasoning so it survives reloads
34. ✅ Static asset caching: UI files served with weak ETags + gzip (304 revalidation, `no-cache`) — repeat loads are byte-free and payloads ~4x smaller
35. ✅ Security hardening: `Permissions-Policy` locks every capability except the mic (camera/display-capture/geolocation/clipboard denied — needed for browser dictation); strict HSTS header on TLS responses; header contract + ETag/gzip revalidation locked by tests (47/47)
36. ✅ Chat pagination: `chat.history` returns windowed pages (`limit` + `since`); the GUI renders the newest 60 bubbles and lazily prepends older pages via a "Load earlier messages" button — long sessions no longer build a huge DOM (no browser lag).
37. ✅ Agent-loop transparency: every tool call (exec commands, file edits, attempted/failed calls) streams live into a collapsible “Ran N steps” panel inside the assistant bubble with argument previews, and the loop now runs up to 30 turns; at the limit the model is asked for a “what is done / what remains” wrap-up instead of stopping cold. Persisted with the chat entry (`data.steps`).
38. ✅ Agent-loop autonomy: the chat loop no longer has a turn limit — the model decides when it is done. A dsh-style `<system-reminder>` is re-injected every turn keeping it focused on finishing, guarded only by a 30-minute wall-clock deadline and a death-loop detector (the same call 4x). If a guard trips, the model writes a “done vs remaining” wrap-up instead of stopping cold.
39. ✅ Realtime voice view (Jarvis mode): new GUI tab with a persistent mic<->LFM3 realtime relay through the gateway (`/voice` ws), server-side VAD, live transcripts of both speakers, a mic mute that keeps the session alive, and “send transcript to chat”. Messages queued until the upstream opens.
40. ✅ Authz hardening + audit trail: scope enforcement is fail-closed (unmapped methods deny, `admin > write > read` hierarchy), every deny is audited, and authz-relevant events (login ok/deny/limit, pair redeem/deny, device revoke, backup restore, scope deny) land in an append-only `audit.jsonl` with rotation. `o-h logs audit [--q …]` or `logs.audit` RPC
41. ✅ Live status widgets: the topbar model pill shows the active model + thinking level (updates in place via `settings.changed`), and the sidebar foot shows protocol, session count and gateway pid — both were dead placeholders before
42. ✅ Session housekeeping: the Sessions view can now rename (✎) and delete (✕) conversations from the GUI, and `o-h session rename --id … <title>` / `o-h session delete --id …` work from the CLI (subcommand first, then `--id`). Deletes are refused for `main` (protected), the GUI asks for confirmation with the entry count, and removals are audited as `sessions.delete`.
43. ✅ Chat markdown upgrade: triple-backtick fences render as proper code blocks with a copy button (works on plain http via an execCommand fallback), and pipe-style tables render as real `<table>`s with header row — plus a fix so a fenced block can no longer get swallowed into a preceding paragraph.
44. ✅ Stop generation: the send button turns into a red ■ stop button while the model is streaming — pressing it (or `o-h chat stop [--session S]`, or `chat.abort` via RPC) aborts the run mid-stream; everything generated so far is kept (partial answer persisted with the chat entry), the loop also breaks between tool calls, and a new message in the same session supersedes the previous run.
45. ✅ Regenerate: every assistant answer has an “again” button (GUI + mobile) — it drops the last answer (and any tool steps after the last user message) and re-runs the turn, reusing the same streaming UI and respecting stop/abort. `o-h chat regen [--session S] [--effort E]` does the same from the CLI, and `chat.regenerate` is the RPC (write scope).
46. ✅ Session search: `o-h sessions search <text> [--kind chat]` and a search box in the Sessions view — case-insensitive full-text search across titles and entry text of every session, results newest-match first with snippets and one-click *open* into the chat view (`sessions.search` RPC, read scope).
47. ✅ Command palette coverage: Ctrl+K / ⌘K palette now reaches Logs and Realtime views too.
48. ✅ Deploy reliability: `scripts/deploy.sh` polls `/health` for up to 60s via host curl (cold start ~27s) instead of a 30s budget that produced false DEPLOY-FAILs.
49. ✅ Session export: every session can be downloaded as Markdown — a ⬇ button on each row of the Sessions view (`GET /sessions/export?session=…`, token-authenticated, 401 when anonymous), `o-h session export --id … --out file.md`, and `sessions.export` over RPC. Chat entries render as timestamped blocks, other entries as quoted metadata lines.
50. ✅ Session pinning: pin/unpin any session from the Sessions view (📌/📍 toggle) or `o-h session pin|unpin --id …` (`sessions.pin` RPC, write scope). Pinned sessions sort first, persist across restarts.
51. ✅ Auto-title sessions: new chat sessions that start with placeholder names (main / session / chat HH:MM) are renamed from the first user message (60 chars max); real names are never touched. Sessions view refreshes live via `sessions.changed`.
52. ✅ Chat history recall: press ArrowUp in the chat box to cycle through your previous messages (newest first, 200 messages deep, loaded from the current session); ArrowDown walks forward; your in-progress draft is preserved and restored when you return to the newest. Works like shell history.
53. ✅ Slash commands in chat: type `/` in the chat box for an autocomplete menu (Tab/Enter to complete, Enter to execute when complete). Built-ins: `/help`, `/new` (new session), `/rename <title>`, `/thinking none|low|medium|xhigh`, `/models`, `/memory <query>`, `/export`, `/pin`, `/stop`.
54. ✅ Offline banner: when the websocket link to the gateway drops (network hiccup, gateway restart, laptop sleep), a red bar appears with the seconds of downtime; it clears automatically the moment the link is back, and a browser `online` event triggers an immediate reconnect attempt.
55. ✅ Copy button on every assistant answer (bubble meta + streamed-finished answers), with clipboard fallback over plain http.
56. ✅ Copy button on mobile assistant bubbles (/m, parity with desktop).
57. ✅ Memory forget: soft-delete of a memory (`memory.forget`, write scope) — the record vanishes from live search/list at once but stays readable with `validity:"history"`, honoring the ADD-only rule. Forget button per row in the Memory view, `o-h memory forget <id>` in the CLI.
58. ✅ Session archive: soft-hide sessions from the list without deleting (`sessions.archive`, write scope)—an 🗃 button per row; dimmed rows with an “archived” tag when the archived filter is on. Archived sessions stay out of chat/session dropdowns but remain readable, openable and searchable. CLI: `o-h session archive|unarchive --id X`, `sessions list --archived`. Slash commands `/archive` and `/unarchive` work in the chat box too.
59. ✅ Last-activity ordering: sessions sort by the timestamp of their most recent entry (`lastActiveAt`), so a quiet day no longer leaves an old chat at the top; the Sessions table column is now *last active*.
60. ✅ Mobile parity for session tools: the mobile client carries quick pin and rename buttons for the current session, and resolves the target through a live sessions.list so actions never hit a stale cached row.
61. ✅ Mobile loop transparency: the `/m` chat shows live per-step tool badges (`⚙ Ran N steps` with exec commands / file paths) and a collapsible *thinking…* panel while streaming, and rebuilds both from history after reload — parity with the desktop view.
62. ✅ Mobile parity for long chats and cleanup: the `/m` client pages chat history ("load earlier messages", same 60-entry window as desktop, scroll position preserved) and carries a delete-session button next to pin/rename (with confirm; `main` protected).
63. ✅ Mobile scheduler tab: `/m` got a Jobs view (clock icon in the nav) listing time-triggered jobs with their cadence and next-run, with run-now, disable/enable and remove buttons — same RPC surface as the desktop.
64. ✅ Mobile chat search: a 🔍 toggle in the `/m` toolbar opens a search box that runs `sessions.search` and lists hits (title, hit count, matched seq, snippet) with an *open* button that jumps the chat to that session — same recall as the desktop Sessions view.
65. ✅ Mobile memory tab: `/m` can add a memory (save), run consolidation, search memory, and *forget* any row (hits included) — the same actions as the desktop Memory view.
66. ✅ Mobile job creation: the `/m` Jobs tab gained a *+ new job* form (label + message + cadence every/daily/once, with validation), so mobile no longer depends on the desktop or CLI to add schedules.
67. ✅ Mobile minion control: running/queued minion rows on `/m` expose a *kill* button (same `agents.kill` action as the desktop table), so stuck work can be stopped from the phone.
68. ✅ Mobile tool-approval dashboard, part 2: the `/m` Tools view now also lists **standing grants** (with a revoke button) and **devices offering tools**, so approvals, grants and the device map are visible from the phone — same RPC surface as the desktop Tools view.
69. ✅ Mobile Device tab: the `/m` *Device* view lists other registered devices (online/offline) and all pairings — active ones with a **revoke pairing** button (`pairing.revoke`, with confirm), revoked ones marked — completing the device/pairing parity with the desktop Devices view.
70. ✅ Scheduler job kinds from the GUI: the Scheduler view now exposes a **chat message vs minion task** selector (and a session field for chat jobs), so scheduled background work is fully creatable from the browser — no CLI needed.
71. ✅ Mobile job kinds: the `/m` job form now offers **chat message vs minion task** (same `schedule.create` surface), matching the desktop scheduler.
72. ✅ Mobile job targeting: the `/m` job form now carries a **session selector** for chat jobs (live `sessions.list`, archived hidden, `main` preselected, hidden for minion tasks), so scheduled messages can be aimed at any session from the phone.
73. ✅ Mobile slash commands: the `/m` input understands `/help`, `/new`, `/rename <t>`, `/thinking none|low|medium|xhigh`, `/models`, `/memory <q>`, `/export`, `/pin`, `/archive`/`/unarchive` and `/stop` — each answered as a system bubble (or handled locally: `/new` creates and switches sessions, `/thinking` stores the effort for the next send), the same command surface as the desktop command palette.
74. ✅ Mobile Pulse tab: `/m` got a live status view — service health rows (up/down, latency, fail count, age of last check) with a *check now* button, firing alerts with **ack**, and summary cards for minions/devices/schedule — the same picture the desktop Overview paints, on the phone.
75. ✅ Mobile Logs tab: the `/m` *Logs* view tails live + persisted gateway logs (search box, warn/error level filter) and toggles the **audit** stream (logins, pairing, grants, scope denies, restores) with relative timestamps — same surface as the desktop Logs view.
76. ✅ Audit coverage round: privileged actions — `agents.kill`, `tools.respond` (who approved/remembered), `grants.revoke`, `schedule.remove`, `self.update` — now land in the audit trail alongside logins/pairing; `tools.respond` records whether the responder was a device or the admin client. Fixed: the scheduler's 30s tick timer was not cleared on `stop()`, keeping the process/runner alive.
77. ✅ Sessions list shows the last chat message as a subline under the title (and as tooltip in the sidebar list) — `sessions.list` gained `lastMessage`, so scanning many sessions no longer needs opening each one.
78. ✅ Device-awareness: every chat reply is grounded in an **ENVIRONMENT** block (gateway host, connected devices with kind/platform/capabilities, and the device the user is *writing from*). Per-device tools are auto-generated (`<deviceId>:exec / :read_file / :write_file`) for every connected node, plus offered tools (notifications, calendar, audio) — so the assistant knows *where* it acts and can drive phones, laptops and remote nodes deliberately. New local tools: `edit_file` (exact-string edit), `process` (start/status/kill background commands), `memory_update` (supersede a durable fact by id). Mobile clients now offer `notify` (native notification, in-app toast fallback).
79. ✅ PWA / mobile installability: /m is an installable Progressive Web App — manifest (standalone, theme color, adaptive icons), service worker (offline shell for the UI, nothing credential-bearing ever cached) and app-icon assets served by the gateway. On HTTPS this installs like a native app ("Add to Home Screen"); for a store-ready APK the same UI would be wrapped with Capacitor/TWA (needs Android SDK + push keys — see roadmap).
80. ✅ Device management & permissions: devices get a durable **profile** (`DeviceProfiles`, `devices/devices.json`): alias, note, trusted flag and an optional allow-list of offered tools. A **trusted** device auto-approves its offered tools (no per-call prompt), optionally narrowed to a whitelist — the phone-trusts-its-owner model mirrored on the gateway. `devices.profile` / `devices.forget` RPC (admin), `o-h devices profile <id> --name ... --trusted on --allow notify,screenshot --notify on` / `o-h devices forget <id>`, per-device audit trail (`device.profile`, `device.forget`), a manage modal in the GUI Devices view and trusted badges in the mobile Device tab. Profiles survive restarts and reconnects (ids rotate -> last-known host recorded).
81. ✅ Android companion app: `apps/android` — a native Kotlin app that connects to the gateway as a **mobile node** over the same `/node` protocol (pair code or token) and offers device tools: notifications, calendar read/write, location (single-shot + watched), battery, audio record, device info. Runs as a foreground service (survives swipe-away), persists the device id from `welcome`, exponential-backoff reconnect. First-run after pairing shows a permissions screen: every capability (notifications, calendar read/write, location, microphone) is optional and opt-in per tool; only granted-backed tools are advertised to the gateway, battery/device info always available, "Avanti" finishes onboarding. Re-open from "Tool permissions" any time — reconnect re-advertises the tool list. Built on GitHub Actions (x86 runner — the build machine itself is arm64 and **must never** run qemu/binfmt tricks, see the incident note there), artifact `oh-companion-debug.apk`. Remaining ideas: MediaProjection screenshots, boot autostart, push relay, LFM3 audio bridge. **APK download:** https://github.com/MhaWay/O-Harness/releases/download/android-v0.1.0/oh-companion-debug.apk (tag `android-v0.1.0`; rebuild via the *Android companion APK* workflow and re-upload to the release after big changes).
82. ✅ QR pairing: `pairing.qr` RPC (admin scope) mints a 6-digit code plus every candidate connection URL (LAN, overlay/ZeroTier, Tailscale 100.*, `OH_QR_URLS` overrides with `kind=url` entries, https when `--tls`) and renders it as an SVG QR. GUI Devices ▸ **QR code** shows it; `o-h pair qr` prints the URL list. The companion app scans, asks **which network to use** (local / tailscale / overlay / extra), redeems over `POST /pair`, saves `{url, secret, deviceId}` and jumps straight into the permissions screen.
83. ✅ Native chat screen in the companion app: after “Avanti” the app lands straight on the **main chat** (`ChatScreen` + `ChatClient`), talking to the gateway `/api` channel with the paired secret — same session, streaming (`chat.stream` tokens live in a growing bubble), tool badges (`chat.tool` → “ran N steps”), same history API (last 60, roles, timestamps). The ⚙ menu offers permissions, sessions (picker switches the live session), web UI, back to panel. “Open chat →” is the first button on the panel too.
84. ✅ Ordis core chat + dot sessions: the main session is renamed Ordis with kind=core (the do-everything assistant, mints and administers dots, minions, devices, settings, memory, logs). Sessions carry a kind (chat/dot/core); dot sessions run a dedicated worker persona with autonomy for one owned task. The chat head shows Ordis + a live dot count; the session list sorts core first. New RPCs dot_list/dot_create/dot_message/dot_status/dot_kill let Ordis spin up, talk to, watch and retire workers.
85. ✅ Agent-to-agent messaging: dot_send and notify_user tools. dot_send lets Ordis (core) and dot workers message each other with three modes — steer (default, injects into a live loop so the target sees it immediately), queue (delivered when the target finishes its current turn), take_over (interrupts the target and hands the task over). notify_user sends a direct notification to the user (native notification on the companion app + GUI toast) so a dot can pull the user into a decision, report a finished long task, or answer a progress question. chat.send accepts mode (default steer); a queue'd message drains after the running turn; GUI and mobile surface chat.notify as a toast.
86. ✅ Initiative engine: dots that wake themselves up. Each watch is a listener binding a dot session to signal kinds it observes (notification, session_message, schedule, device up/down, alert) with a remit of what matters. The gateway emits signals; a matching watch fires a judge (keyword match of the remit against the signal text; empty remit = always relevant); relevant signals wake the dot with a low-effort prompt to read, form an opinion and act within its remit. Every fire and skip is audited. New RPCs initiative.create/list/remove/setEnabled/emit/fires (admin scope). A dedicated GUI view (🔔 Initiative) lists watches, creates them against dot sessions, and enables/disables/removes them.
87. ✅ Projects + transparency: projects are first-class work units (name, notes, linked sessions) so Ordis can resume a thread of work across conversations; new tools project_list / project_note let the dots record durable discoveries; a What I see view (🪞) shows every device, its trust level, the durable memories and the recent audit trail. New RPCs projects.list/create/update/remove/linkSession + self.info.
88. ✅ voice+reasoning: zonos3 TTS provider (POST /v1/audio/speech) + full vLLM reasoning efforts (none|minimal|low|medium|high|xhigh|max) — VoiceConfig.tts.provider/model/voice, ModelsFetch returns {models,efforts}, GUI provider selector
89. ✅ File exposure in chat: the model calls share_file (or write_file auto-exposes) and the GUI/mobile render a file card — audio playable inline, images viewable, text files openable, everything downloadable via the authenticated /file route (200MB cap, MIME sniffing by extension, download=1 for attachment). File descriptors persist on assistant entries so cards survive reloads.
90. ✅ Connections page: model-configured integrations (🔌). The model itself calls connection_list / connection_set / connection_remove to set up github, calendar, email, home-assistant or other services from what the user tells it — the user never hand-edits config. Secrets are stored locally (0600) and masked in every view. New RPCs connections.list/upsert/remove (admin scope for writes).
92. ✅ Dedicated audio + Obsidian tools, no imposed persona: tts_speak (generate speech from the configured TTS service, auto-exposed as a playable card), asr_transcribe (base64 audio to text via the configured ASR service), and obsidian_list/read/write/search against the vault at OH_OBSIDIAN_VAULT (default /root/Obsidian) - notes become directly consultable and writable durable memory. The Ordis/Dot persona prompts were REMOVED per user request: the model works with the plain harness system prompt instead of a character.
93. ✅ Agent-side integrations (dsh-inspired): skill_list / skill_load tools over a markdown skill store (dataDir/skills, on-demand procedures the model can list and load like dsh's skill packages); web_fetch tool (http(s) only, localhost/private ranges blocked, 30s timeout, 20KB text cap); loop guard — an advisory system reminder after the 3rd identical tool call (hard stop at 4) so the model notices it is circling instead of burning turns silently.
94. Next: npm publish (deferred by user)
Every RPC error, login failure and minion failure is logged as a structured entry (ring buffer +
daily JSONL under `~/.o-harness/logs/`). `o-h logs tail|stats` browse them;
`o-h logs resolve` streams a digest to your default model, which analyzes root causes read-only. Analyses accumulate in a dedicated `logs-resolver` session, so follow-up resolutions inherit the context of previous rounds.
The GUI Logs view has search, level filter, 24h stats and an “Ask model to analyze” button.
Separately, `o-h logs audit [--q scope]` reads the append-only authz trail (`audit/audit.jsonl`, 1 MB rotation):
login ok/deny/limit, pairing redeem/deny, device revokes, backup restores and every scope denial — who/when/why, tamper-evident enough for a personal gateway.

### Caching
Expensive, deterministic model calls (memory consolidation, log analysis) are cached in-process,
keyed by model + prompt hash, with a 15-minute TTL and LRU eviction (100 entries). Chat and minion
turns are never served from cache. `o-h cache stats` shows hits/misses; `o-h cache clear` drops it;
Settings > Model cache shows the same with a clear button.
### Monitoring & alerts
O-Harness probes every configured service (model providers are auto-registered, plus any you add):
`models` endpoints check `/v1/models`, `http` any GET, `ws` a handshake. A failed check fires an
alert immediately (deduplicated while open); the first success after down marks it resolved.
The Overview shows live status and open alerts (ack button + Re-check now).

```bash
o-h monitor status                       # services UP/DOWN + open alerts
o-h monitor check                        # run all probes now
o-h monitor add --name gpu-box --kind ws --url ws://10.0.0.5:8710/node
o-h monitor alerts                       # history
o-h monitor ack <alert-id>               # acknowledge
```
Alerts double as notifications: `alert.fired` / `alert.resolved` broadcast as events (browser
shows an error toast) and are appended as entries to a dedicated `alerts` session, so the whole
service up/down history survives restarts and is browsable in the chat history list.

### Voice (dictation + text-to-speech)
O-Harness integrates local speech models through an HTTP adapter (LFM3 batch API exposed on port 8023:
`POST /tts_to_audio {text}` -> 24kHz PCM16 WAV, `POST /asr {audio_b64|audio_path, language}` -> text).

```bash
o-h voice probe                            # check batch + realtime endpoints
o-h voice say "ciao mondo" --out out.wav   # synthesize to wav
o-h voice asr rec.wav                      # transcribe
o-h voice save --tts-url http://127.0.0.1:8023 --rt-url ws://127.0.0.1:8024/ --auto-speak on
```

In the web UI: the mic button in the composer dictates (mic -> 16kHz PCM -> ASR -> text in the box),
the speaker button toggles auto-speak of replies, and each assistant reply carries a `listen` button.
`GET /api/voice/tts?text=...` serves WAV for clients (token auth). Settings > Voice edits
asr/tts/realtime URLs, language, voice and auto-speak, with a live service probe.

### Companion apps
Browsers refuse microphone and screen access on plain-IP (non-secure) origins. The companion solves that: run it once on
the machine that owns the hardware and the gateway can use that hardware for you, with per-tool approval.

```bash
node packages/cli/src/bin.ts companion connect --url ws://<gateway-host>:18711/node --name desktop
```

It connects exactly like `o-h node connect` (token, overlay/direct, TLS, reconnect) and additionally offers
four OS tools: `audio.listen` (sox/afrecord, 16 kHz mono — the shape the ASR backend wants), `audio.speak`
(speaks a WAV), `screenshot` and `notify`. The first invocation of each tool fires an approval ask on the
Tools tab (or `o-h tools respond <id> --approve --remember`); choosing *remember* creates a standing grant
so subsequent calls run silently, revocable with `o-h tools revoke <device> <tool>`.
Minions can also call device tools (`<deviceId>:<tool>` in the tool list), same broker and grants.

### Mobile (/m)
The mobile companion is a single-page app at `/m` built from the same static-asset layer as the desktop UI
(`packages/gateway/src/ui/mobile.html` + `mobile.js`, sharing `style.css` and the persistent-websocket client).
Pair with a 6-digit code (`o-h pair create`, or the Devices page — codes expire in 10 minutes by default);
the secret is stored in the device browser's localStorage and survives reconnects. The page gives the phone:
chat with the assistant (voice dictation via the mic button, replies spoken when voice replies are enabled),
minion dispatch + live status, memory search, an approvals tray for tool-use prompts raised against the
phone's own tools, and an unpair button. The phone's offered tools (device.info, notes.*, calendar.*) execute
locally in the browser — phone data never leaves the device without approval.

### Doctor (self-check)
One command validates the whole install: `o-h doctor [--deep]`. It checks the config file, that a
gateway actually answers `/health` (probing live instance ports, not just the config port), that no
duplicate gateway shares the data dir, disk space, every configured model provider (endpoint + model
listing; `--deep` does a real round-trip against the default model), the voice batch server, TLS
material, and that backups are fresh (< 30 h). Failures print a concrete hint. The gateway exposes
the same as `doctor.run` and the Overview tab has a "Run doctor" button.

### Backups
The gateway snapshots its whole data dir (sessions, memory, settings, auth, pairing, grants, voice,
scheduler, monitor, logs, tls material) into a dependency-free ZIP under `dataDir/backups/`, first about
1h after boot and then daily. The newest `keep` archives survive; the archive format is plain ZIP, so any
tool can open it — no O-Harness needed to read a backup.

```bash
o-h backup run                       # snapshot now
o-h backup list                      # archives + sizes
o-h backup restore <zip> [--dry-run] # files land immediately; restart to reload stores
```

The `backup` block in `config.json` tunes `enabled`, `everyHours` and `keep`; `logsKeepDays` prunes old
log JSONL. Restore refuses to run while more than one gateway instance shares the data dir.

### Instance registry (scaling / gestione istanze)
Every running gateway registers itself (`dataDir/instances/<pid>.json`) and refreshes a heartbeat every 15s.
Any instance — or the CLI without a live connection — can therefore discover sibling instances that
share the same data dir. Two gateways on one data dir double the scheduler, split session writes and
split event buses, so a second instance warns loudly at startup and `o-h instances` shows them all:

```bash
o-h instances                             # live instances + duplicate warning
curl http://host:port/health              # { ok, pid, others: <sibling count> }
```

Stale entries (dead pid or heartbeat older than 90s) are pruned on read. Scaling up intentionally means
separate data dirs per instance (isolated state), possibly behind a reverse proxy; the registry makes
accidental sharing visible instead of silently corrupting shared stores.

## Production (on the machine)
O-Harness runs as a docker service on the host (the `o-harness` container, `--restart=unless-stopped`, host network),
serving the GUI at `http://<machine-ip>:18711/` and the mobile page `/m`. Data lives in the host's `/root/.o-harness`.
The app tree is `/opt/o-harness` (extracted WITHOUT dereferencing, workspace symlinks are load-bearing).

```sh
# from the dev container, one command deploys to the machine:
bash scripts/deploy.sh   # tar (raw, NO -h) -> extract /opt/o-harness -> restart container -> /health
```

Redeploy script `/opt/oh-redeploy.sh` (on host): stops the container, re-extracts `/tmp/oh-repo.tar`
into `/opt/o-harness`, restarts `alpine` + `chroot /host env HOME=/root node --experimental-strip-types
--no-warnings /opt/o-harness/packages/gateway/src/bin.ts --host 0.0.0.0 --port 18711`, verifies `/health`.
The `o-harness` container itself is the persistence layer across host reboots (docker is enabled
in systemd and its containers restart). For the gateway restart (not redeploys), restart is also
safe because every runtime state is on disk in `/root/.o-harness`.

## Tests

pnpm install && pnpm test   # node test runner over strip-types: core unit tests + gateway integration (in-process ws server on an ephemeral port, no model calls).

## Community and support

[Try a first task](CONTRIBUTING.md) · [Community plan and sponsorship](COMMUNITY.md)

## License

OI and O-Harness are licensed under the [Apache License 2.0](LICENSE).
See [NOTICE](NOTICE). Earlier revisions published under the [MIT license](LICENSES/MIT-legacy.txt)
remain available under those terms. Third-party components retain their own licenses.
