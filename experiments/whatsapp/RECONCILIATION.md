# P15-C Reconciliation Contract — WhatsApp QR bridge (PR#5 draft) x frozen governed contracts

**Tranche:** P15-C (REV-G-001-53 §4). **Baseline:** commit `73cc390` ("G001-P14 R23:
conversation-scoped OI memory authority"), branch `p15-whatsapp-qr`. **Status:**
EXPERIMENTAL, OFFLINE, UNCOMMITTED draft — no production wiring, no auto-merge.
**Companions:** `experiments/whatsapp/DASHBOARD-PERMISSION-CONTRACT.md` (the 7-category
dashboard permission contract), `experiments/whatsapp/HOST-CONTRACT.md` (the bridge host
contract), `experiments/whatsapp/session-projection.ts` (the executable projection helper),
`experiments/whatsapp/session-projection.test.ts` (its witness).

This document maps the PR#5 draft payload (`bridge.mjs`, `bridge.test.mjs`, `README.md`,
preserved byte-identically) onto the FROZEN governed contracts. The frozen primitives are
imported READ-ONLY; none of them is modified by this work.

---

## 0. Verified bridge facts (PR#5 draft, re-verified against the actual files)

From `bridge.mjs` (all verified against the file at `origin/feat/whatsapp-qr-scoped-access`):

- `createBridge({account, grants, turn, send, active, limit = 2048})` returns an async
  `receive(event)` inbound handler.
- **JID validation:** person `/^[0-9]+@(s\.whatsapp\.net|lid)$/`, group
  `/^[0-9]+(?:-[0-9]+)?@g\.us$/`. Any other `remoteJid` is skipped.
- **fromMe/participant rules:** `self = (chat === account)`; `key.fromMe` must equal
  `self`. In a non-group chat a present `key.participant` must equal the chat itself. In a
  group the sender is `key.participant` and must be a person JID distinct from the account.
- **Command prefix:** self-chat and groups require the literal `/oi ` prefix (an explicit
  command); plain DMs pass through. The prefix is never reflected as a command.
- **Dedup:** `Set` of `JSON.stringify([session, key.id])`, capped at `limit` (default
  2048), oldest insertion evicted — bounded and IN-MEMORY (see HOST-CONTRACT HC-05).
- **Grants:** exact-match rows on `{account, sender, chat, action, target}`; actions
  `chat` / `reply` / `tool:<name>`; NO wildcards; `grants()` is re-read at EVERY check
  (live revocation). `allows()` also requires `active()` (linked account + connection
  state) and closes the turn scope in a `finally` block (mid-turn revocation stops tools
  and the reply).
- **Turn context:** `turn(Object.freeze({session, account, chat, sender, input, canUse}))`;
  `canUse(tool, resource)` = `allows('chat', chat) && allows('tool:' + tool, resource)`.
- **Reply:** only a non-empty string reply, re-checked against `chat` + `reply` grants at
  send time, delivered via `send(chat, {text: 'OI · ' + reply})` — the ORIGINAL chat only;
  cross-chat forwarding is intentionally unavailable.
- **Session key (ad-hoc):** `session = JSON.stringify(['whatsapp', account, chat, sender])`.
- `attach(socket, {account, grants, turn, showQR, saveCreds, onError})`: registers
  `connection.update` / `creds.update` / `messages.upsert` handlers; `active()` requires
  `!stopped && ready && linkedAccount === account` where `linkedAccount` is
  `socket.user.id` with the `:N` device suffix stripped; `stop()` removes listeners only;
  a wrong linked account at `open` triggers `onError('whatsapp_bridge_stopped')`.
- `connect({auth, logger, ...options})` dynamically imports `@whiskeysockets/baileys`
  (import-checked only) and calls `makeSocket({auth, logger, syncFullHistory: false,
  markOnlineOnConnect: false})`. **Baileys is NOT a workspace dependency and is not
  installed for any test.**

## 1. Bridge session key <-> `derivePrincipal` / `conversationScope` / `memoryScopeKey`

### 1.1 The projection

The bridge key `['whatsapp', account, chat, sender]` is a **projection of the frozen
`ChannelBinding` perimeter**:

| Bridge slot        | Frozen `ChannelBinding` field | Notes                                                        |
|--------------------|-------------------------------|--------------------------------------------------------------|
| `'whatsapp'`        | `channel`                     | constant; the projection is channel-specific                 |
| `account`           | `account`                     | the linked (host-verified) account JID                       |
| `chat`              | `conversation`                 | `remoteJid` (private chat id or group id)                     |
| `sender`            | `sender`                       | group: `key.participant`; private/self: the chat id itself    |

`experiments/whatsapp/session-projection.ts` (`projectBridgeSession`) makes this
executable: it validates a host-verified `ChannelBinding` fail-closed and emits the
byte-identical bridge session key together with the frozen
`derivePrincipal(binding)`, `conversationScope(binding)` and
`memoryScopeKey(binding, ns)` values for the SAME binding. The witness
(`session-projection.test.ts`, 6 tests) asserts byte-compatibility, injectivity over the
`(account, chat, sender)` tuple, sender-distinctness and the structural private/group
separation (BC04).

### 1.2 What the bridge key must additionally carry for FULL reconciliation

The four-slot key is sufficient for the experimental turn scoping, but a FULL
reconciliation with the frozen authority model requires the binding to additionally carry:

1. **`isGroup` as an explicit, host-verified boolean.** The bridge infers group-ness from
   the JID shape (`@g.us` suffix). The frozen contract requires the binding to CARRY the
   dimension (host-verified, never defaulted, never inferred): `conversationScope` embeds
   `:group|:private` and `memoryScopeKey` embeds the same dimension, so a binding without
   an explicit `isGroup` cannot be projected at all (the helper refuses it).
2. **The authenticated `sender`.** `derivePrincipal` appends `:sender:<id>` ONLY when the
   binding carries a sender; an absent sender silently degrades to the account-level
   derivation (pre-R09 behaviour). The bridge derives `sender` from TRANSPORT metadata
   (`key.participant` / `key.remoteJid`), never from message content — that part is
   correct — but the binding must explicitly carry it, and the helper REFUSES a binding
   without one (fail-closed) so the degradation can never happen silently.
3. **The authenticated `device`.** `ChannelBinding.device` carries the authenticated
   device id when the channel has device bindings. For this bridge the device id is the
   full linked-device JID (`socket.user.id`, e.g. `1:8@s.whatsapp.net`) — note `attach()`
   normalizes it (strips `:N`) for the `active()` account check. The device is carried in
   the projection record (validated, separator-free) but deliberately does NOT enter the
   four-slot session key: the key must stay byte-compatible with `bridge.mjs`, and the
   device dimension is enforced by the frozen gates (device binding scope + dispatch
   gate), not by the turn key.
4. **Sender distinctness.** Two different senders on the same account yield DIFFERENT
   principals and therefore different conversation/memory scopes (frozen R09/BC07;
   witness W2/W6). This matches the bridge's exact-match grant rows: a grant for
   `(sender=alice, chat=room)` never authorizes `(sender=bob, chat=room)`.

### 1.3 Canonicalization regimes (do not conflate)

- The bridge key is a **JSON array encoding**: `JSON.stringify` escaping makes it
  injective over string tuples, so there is no separator-collision problem.
- The frozen `deriveBindingKey` (E-N02, `packages/gateway/src/ordis-pairing.ts`) uses a
  **NUL (`\u0000`) separator** and REFUSES any identifier containing it.
- The two regimes are independent. The projection helper re-asserts the NUL discipline
  anyway (refusal), so the regimes can never be conflated.
- **The bridge session key is a TURN-SCOPE projection, NOT an E-N02 binding key.** If the
  bridge is ever host-wired (PENDING REVIEW — it is not), the durable binding key must be
  derived by the RUNTIME via `deriveBindingKey(platform, adapterInstanceId, externalId)`;
  the channel NEVER chooses its own binding key. The four-slot session key partitions
  turns/memory/jobs inside the experimental host only.

### 1.4 Memory partitioning

The PR#5 README requires the host to "partition memory and pending jobs by the supplied
session key". For the GOVERNED path this must be implemented against the frozen
context-bound keys, not the raw session string:

- governed memory read/write authority: `memoryScopeKey(binding, ns)` =
  `mem:<principal>:<ns>:group|private:whatsapp:<conversation>` (frozen R23
  conversation-scoped memory authority);
- pending jobs / turn state: may be keyed by the session projection label inside the
  experimental host, but any memory that crosses into the governed OI path uses the
  frozen scope keys above.

The witness asserts that private and group scopes for the SAME conversation identifier
are structurally distinct keys, and that distinct namespaces are distinct keys.

## 2. Bridge `grants()` rows <-> `evaluateChannelAction` action classes + ChannelPolicy

The bridge vocabulary is deliberately SMALLER than the frozen vocabulary; every bridge
row maps onto a frozen gate, and every absent row fails CLOSED (exactly as
`evaluateChannelAction` refuses when no applicable policy exists).

| Bridge row                        | Frozen mapping                                                                                   | ChannelPolicy fields involved                          | Refusal when absent                                  |
|-----------------------------------|--------------------------------------------------------------------------------------------------|--------------------------------------------------------|------------------------------------------------------|
| `{action:"chat", target:chat}`    | conversational access: action admitted in the scope; a GROUP binding additionally requires explicit group authorization | `actionWhitelist`, `authorizedGroups`                  | `no_applicable_policy` / `action_not_allowed` / `group_not_authorized` |
| `{action:"reply", target:chat}`   | communications: action class `"communication"` with `requiresRecipient: true`, `recipients = [chat]` (reply to the ORIGINAL chat only; no cross-chat forwarding) | `actionWhitelist`, `authorizedRecipients`              | `recipient_required_but_absent` / `recipient_whitelist_missing` / `recipient_not_authorized` |
| `{action:"tool:<name>", target:<canonical resource>}` | tool access: trusted tool contract from the capability registry (AUTH-07 — never from message content) + the gateway Authority check (AUTH-06 live revalidation, AUTH-F01/F02 principal + policy, EXEC-F03/P0-3 ceilings) + the grants store | governed by the grants store and dispatch gate, NOT by `ChannelPolicy` | dispatch refusal (`grant revoked or not found at dispatch time (AUTH-06)` etc.) |
| (no memory rows exist)            | memory read / memory write: action classes `"memory_read"` / `"memory_write"`; a memory-class action REQUIRES a declared namespace | `readableMemory`, `writableMemory`                    | `memory_namespace_not_readable` / `memory_namespace_not_writable` |

Properties of the mapping:

1. **Exact match, no wildcards => conservative allow-list.** A row matches only when all
   five fields are identical (`account`, `sender`, `chat`, `action`, `target`). Absence of
   a row is an explicit refusal — the same fail-closed posture as the frozen
   `evaluateChannelAction` (absent policy => explicit refusal for EVERY action;
   privileged actions require an explicit applicable policy).
2. **Live re-read.** `grants()` is invoked at every `allows()` check (ingress, each
   `canUse`, reply send), mirroring AUTH-06's revalidate-at-dispatch semantics; revocation
   takes effect mid-turn (witness: bridge.test.mjs "tool and target must match, revocation
   during turn stops tool and reply").
3. **`target` discipline.** For `reply`, `target` must equal `chat` (the original chat).
   For `tool:<name>`, `target` is the CANONICAL resource/device id — the host must resolve
   it from trusted arguments and the trusted registry (AUTH-F01: the gate operates on the
   ACTUAL dispatch target), never from message content, names, mentions or quoted messages.
4. **Memory is NOT bridge-grantable.** The bridge vocabulary carries no memory action;
   memory read/write authority stays with the governed path (frozen R23 + the channel
   memory-authority gate). The bridge must never pass owner credentials, raw socket or
   policy controls to the model, and must never surface memory across scopes.
5. **Group authorization is explicit.** A grant row for a group `(sender, chat=room)`
   authorizes exactly that sender in that room; it never inherits DM privileges and never
   compensates for the sender's own missing permissions (frozen: "an authorized group does
   NOT grant its sender anything the sender's own scope lacks").

## 3. `canUse` <-> AUTH-06 (BOTH gates required at dispatch)

- `canUse(canonicalTool, canonicalResource)` inside the experimental bridge is a **live
  policy predicate** — a necessary condition, NOT an execution adapter (PR#5 README §2).
- The **gateway Authority check** is the frozen dispatch gate
  (`packages/gateway/src/core/authority.ts`): `createDispatchGate(grants, opts)` ->
  `revalidate(deviceId, tool)`, which binds the RUNTIME-authenticated principal
  (AUTH-F02: no implicit owner fallback; absent principal => fail-closed), consults the
  explicit local-op policy (AUTH-F01), applies the principal ceilings (EXEC-F03 local,
  P0-3 remote) and performs the LIVE grants recheck (AUTH-06).
- **Both gates are required at dispatch.** The frozen channel-authority contract states
  its own posture: "gating/presentation only; the dispatch gate AUTH-06 and the grants
  store remain the enforcement points". A `canUse` admission NEVER substitutes for the
  dispatch gate; the dispatch gate NEVER substitutes for the bridge's per-row allow-list.
- **Device dimension.** `canUse`'s resource/canonical-resource reconciles with the gate's
  `deviceId`; the binding's `device` reconciles with `ChannelPolicy.authorizedDevices`
  (refusal `device_not_authorized`). Arguments, audience and device grants are verified
  INDEPENDENTLY at dispatch (HOST-CONTRACT HC-03).
- **Tools are denied until tested** (PR#5 README §2): until the wiring is verified, the
  `tool:<name>` rows are empty/absent => every `canUse` refuses => fail-closed.

## 4. E001 invariance (CONTRACT-FREEZE-E001 — FROZEN, unchanged)

- The frozen baseline's WhatsApp vertical (`packages/gateway/src/plugins/whatsapp/*`,
  composed in `gateway.ts` behind the explicit `config.whatsapp` opt-in) is the
  OFFICIAL-API channel: private conversations only; group/public/unknown kinds are refused
  at ingress BEFORE any authority mutation (E-CE06); owner privileges are never inferred
  from a phone number, chat name or model output (D-06). **This work does not modify,
  rewire or "fix" E001 in any way.**
- The PR#5 bridge is a SEPARATE experimental design (unofficial Baileys QR linked-device
  transport) that supports groups behind explicit per-sender grant rows. It stays under
  `experiments/whatsapp/`, is never merged into the gateway production path, and is never
  wired into `gateway.ts`. Future QR-bridge group support is designed SEPARATELY from E001
  and would require its own contract-freeze before any implementation; nothing in this
  reconciliation alters E001 behavior.
- The bridge and the frozen vertical share NO identity model: the bridge session projection
  is turn-scoped and experimental; durable bindings, if ever host-wired, go through the
  frozen pairing/binding layer (runtime-derived namespaced binding keys, E-N01/E-N02).

## 5. Dependency discipline (Baileys import-check-only)

- `connect()` is the ONLY site that references `@whiskeysockets/baileys`, via a dynamic
  `import()` — import-checked, never executed by any test.
- No `package.json` / workspace manifest is modified to add Baileys (verified: no
  `package.json` in the repository references it; it is not installed).
- `bridge.test.mjs` (5 tests) and `session-projection.test.ts` (6 tests) pass with NO
  network and NO Baileys installed.

## 6. Executable helper (code-level reconciliation)

- `experiments/whatsapp/session-projection.ts` — pure projection (no runtime Baileys, no
  network, no gateway startup). Imports the frozen `derivePrincipal` /
  `conversationScope` / `memoryScopeKey` READ-ONLY from
  `packages/gateway/src/core/channel-authority-p14.ts` (a dependency-free module).
- `experiments/whatsapp/session-projection.test.ts` — witness, classified in
  `scripts/g001-test-manifest.json` (category `unit`, isolation `temp-dir`, portPolicy
  `dynamic`). Run: `node scripts/test-runner.mjs --suite g001-p15-c-session-projection`.
- The helper REFUSES (fail-closed): wrong channel, absent/empty identifiers, absent
  sender, non-boolean `isGroup`, identifiers containing the canonical namespace
  separator, empty memory namespace.
