# Dashboard Permission Contract — local owner dashboard for the WhatsApp QR bridge (EXPERIMENTAL)

**Tranche:** P15-C (REV-G-001-53 §4). **Scope:** CONTRACT ONLY — spec, no graphics, no
implementation, no production wiring. The dashboard is the authenticated LOCAL owner
surface that the bridge host contract (`experiments/whatsapp/HOST-CONTRACT.md` HC-01)
binds `connect()` to. This contract defines EXACTLY seven permission categories and maps
each onto the frozen authority vocabulary
(`packages/gateway/src/core/channel-authority-p14.ts`: `ChannelBinding`, `ChannelPolicy`,
`evaluateChannelAction` action classes / refusal codes, `memoryScopeKey` namespaces; and
`packages/gateway/src/core/authority.ts`: the AUTH-06 dispatch gate).

## 0. Normative rules (apply to ALL seven categories)

1. **Host-verified identity only.** Every permission decision is derived from a
   host-verified `ChannelBinding` (authenticated transport/authentication metadata).
   NOTHING is ever derived from message content, display names, mentions, quoted
   messages, phone numbers, chat names or model output. A message that claims an identity
   or a permission grants nothing.
2. **Fail-closed.** An absent, unreadable or inapplicable policy produces an EXPLICIT
   refusal with a refusal code (frozen vocabulary: `policy_unavailable`,
   `no_applicable_policy`, ...). Absence never degrades to allow.
3. **Exact rows, no wildcards.** The dashboard edits allow-list rows with exact field
   matching (the bridge `grants()` discipline and the frozen `ChannelPolicy` list
   semantics). No wildcard entries; no inherited DM privileges; an authorized group never
   compensates for a missing sender permission.
4. **Administration is host-gated** (category 7) — granted ONLY via identities explicitly
   authorized by the host; never derivable from message content or model output.
5. **Read-only projection.** The dashboard RENDERS permissions as a projection of host
   state; changing a permission is a host-side authenticated operator action that mutates
   the host state (grant rows / policy), never a channel-side claim.
6. **Experimental status.** This contract governs the experimental bridge dashboard only.
   It confers no privileges on the frozen E001 official-API vertical, which keeps its own
   frozen behavior (private-only ingress refusal; group/public refused at ingress).

## 1. The seven permission categories

### 1. Conversational access
- **Governs:** whether a bound identity may hold a governed turn in a channel conversation
  (the bridge `chat` action: inbound admission; replies are category 6).
- **Frozen mapping:** `ChannelBinding` (host-verified) -> `conversationScope(binding)`;
  admitted only when the applicable `ChannelPolicy.actionWhitelist` contains the
  conversation action and, for a group binding, `policy.authorizedGroups` explicitly
  includes the conversation. Refusals: `no_applicable_policy`, `action_not_allowed`,
  `group_not_authorized`.
- **Bridge projection:** exact-match grant rows `{account, sender, chat, action:"chat",
  target:chat}`. Absent row => refusal (the bridge skips the message).
- **Dashboard row shape:** `(account, sender, conversation, isGroup)` -> allow/deny;
  group rows require an explicit group authorization, shown separately from DM rows.

### 2. Memory read
- **Governs:** read access to governed OI memory scopes (the frozen R23
  conversation-scoped memory authority).
- **Frozen mapping:** `evaluateChannelAction` with `actionContract.actionClass =
  "memory_read"`; a memory-class action REQUIRES a declared `memoryNamespace` (refusal
  `memory_namespace_not_readable` when absent); the namespace must be inside
  `policy.readableMemory`; the effective key is `memoryScopeKey(binding, ns)` —
  context-bound: private-chat keys and group keys are STRUCTURALLY distinct, so private
  memory is NEVER reachable from a group context.
- **Bridge projection:** NONE. The bridge grant vocabulary carries no memory action; the
  bridge can neither grant nor perform governed memory reads. The governed host path owns
  this category; the bridge dashboard shows it as host-managed and read-only here.
- **Dashboard row shape:** `(principalScope, namespace)` -> allow read; namespaces are
  listed per scope; no namespace => explicit refusal, never an unscoped memory access.

### 3. Memory write
- **Governs:** write access to governed OI memory scopes.
- **Frozen mapping:** `actionContract.actionClass = "memory_write"`; declared namespace
  required (refusal `memory_namespace_not_writable`); namespace must be inside
  `policy.writableMemory`; write-ness is derived from the trusted contract AND the explicit
  `memoryWrite` flag; effective key `memoryScopeKey(binding, ns)` (same structural
  private/group separation as category 2).
- **Bridge projection:** NONE (as category 2 — host-managed only).
- **Dashboard row shape:** `(principalScope, namespace)` -> allow write; write rows are
  distinct from read rows (a read grant never implies write).

### 4. Tool access
- **Governs:** invocation of capabilities (tools) on behalf of a bound identity.
- **Frozen mapping:** the trusted tool contract comes from the capability registry
  (AUTH-07 — capability metadata is read from the trusted device registry, NOT from
  planner output or message content); dispatch requires the AUTH-06 gate
  (`revalidate(deviceId, tool)`): runtime-authenticated principal (AUTH-F02), explicit
  local-op policy (AUTH-F01), principal ceilings (EXEC-F03 local / P0-3 remote), and the
  LIVE grants-store recheck. Both the bridge predicate and the gateway gate are required
  (RECONCILIATION.md §3).
- **Bridge projection:** exact-match rows `{account, sender, chat, action:"tool:<name>",
  target:<canonical resource>}` surfaced to the model ONLY through
  `canUse(canonicalTool, canonicalResource)` — a live policy predicate, not an execution
  adapter. Tools are DENIED until the host wiring is tested (fail-closed default).
- **Dashboard row shape:** `(account, sender, conversation, tool, resource)` -> allow/deny;
  one row per exact (tool, resource) pair; no wildcard tool entries; the resource is the
  canonical id resolved from trusted arguments, never from message content.

### 5. Device control
- **Governs:** operations that target or mutate a bound device (the binding's device
  dimension; the dispatch gate's `deviceId` dimension; local gateway operations).
- **Frozen mapping:** `ChannelBinding.device` (authenticated device id) against
  `policy.authorizedDevices` (refusal `device_not_authorized`); dispatch-gate
  `deviceId` ("local" vs a device id) with AUTH-F01 local-op policy + EXEC-F03 ceiling for
  local ops, P0-3 remote ceiling for device-targeted capabilities.
- **Bridge projection:** the bridge itself IS a device binding (the linked account/device
  pair; `attach()` pins the expected account and normalizes the device id for the
  `active()` check). Device-control rows in the dashboard concern WHICH operations the
  bound identity may perform on WHICH devices; they never originate from a message.
- **Dashboard row shape:** `(principalScope, deviceId, operation)` -> allow/deny; the
  linked WhatsApp device is listed as a first-class device binding with its pinned account.

### 6. Communications
- **Governs:** outbound communications (sending messages/notifications to recipients).
- **Frozen mapping:** `actionContract.actionClass = "communication"` with
  `requiresRecipient = true`; an absent/empty recipient list is an EXPLICIT refusal
  (`recipient_required_but_absent`); recipients must be inside
  `policy.authorizedRecipients` (owner whitelist; refusals `recipient_whitelist_missing`,
  `recipient_not_authorized`).
- **Bridge projection:** exact-match rows `{account, sender, chat, action:"reply",
  target:chat}` — the reply target is ALWAYS the original chat (cross-chat forwarding is
  intentionally unavailable), so the authorized-recipient set for a bridge reply is exactly
  `{chat}`. Proactive sends (outside a turn) are NOT bridge-grantable; they remain a
  host-side decision under the frozen recipient whitelist.
- **Dashboard row shape:** `(account, sender, conversation)` -> allow reply-to-this-chat;
  proactive outbound recipients are managed only in the host whitelist, never from a chat.

### 7. Administration (HOST-GATED)
- **Governs:** administrative operations: pairing management (QR approve/reject), account
  pinning, logout, credential/key deletion, socket teardown, grant-row and policy editing
  on this dashboard, and any host-side change to the permissions of categories 1-6.
- **Frozen mapping:** administration is granted ONLY via identities explicitly authorized
  by the host. In the frozen vocabulary this is the dispatch-gate `principalId` binding
  (AUTH-F02: the gateway binds the RUNTIME-authenticated principal — admin token ->
  "admin"; paired device -> its deviceId; there is NO implicit "owner" fallback and an
  absent principal fails closed), the explicit `localOps` policy (AUTH-F01: absent => no
  local operation permitted), and the principal ceilings (EXEC-F03/P0-3: a grants entry can
  never elevate a principal above its role/scope policy). Privileged actions require an
  explicit applicable policy; absence => explicit refusal
  (`privileged_action_without_applicable_policy`).
- **Bridge projection:** the bridge exposes NO administrative surface: `grants()`,
  `turn()`, `send()`, `showQR()`, `saveCreds()`, `onError()` are all HOST-supplied
  functions; a WhatsApp message can never reach them (the bridge admits only `/oi `-prefixed
  text as UNTRUSTED turn input). Administrative authority is exercised exclusively through
  the authenticated local dashboard (an authenticated operator session on the host), and
  the dashboard's own administrative actions are recorded in the host audit.
- **Dashboard row shape:** `(hostAuthorizedIdentity, administrationCapability)` -> allow/deny;
  the authorized-identity set is maintained ONLY by the host (explicit list; empty => no
  administration is possible, fail-closed); it is NEVER derived from a chat participant,
  a phone number, a group role, message content or model output.

## 2. Category-to-vocabulary summary table

| # | Category              | Frozen actionClass / gate                          | Frozen scope artifact                     | Bridge grant row          |
|---|-----------------------|----------------------------------------------------|-------------------------------------------|---------------------------|
| 1 | conversational access | admission + `conversationScope`                     | `conversationScope(binding)`               | `chat`                    |
| 2 | memory read           | `memory_read` (namespace required)                  | `memoryScopeKey(binding, ns)` readable     | none (host-managed)       |
| 3 | memory write          | `memory_write` (namespace required)                 | `memoryScopeKey(binding, ns)` writable     | none (host-managed)       |
| 4 | tool access           | AUTH-06 dispatch gate + registry contract (AUTH-07) | grants store `(deviceId, tool)` + ceilings | `tool:<name>` + resource  |
| 5 | device control        | `authorizedDevices` + gate `deviceId` dimension     | `ChannelBinding.device`                    | none (host-managed)       |
| 6 | communications        | `communication` + `requiresRecipient`               | `authorizedRecipients`                     | `reply` (target = chat)   |
| 7 | administration        | AUTH-F02 principal + AUTH-F01 policy + ceilings     | host-authorized identity set               | none (host-only surface)  |

## 3. Deferred items (explicit)

- Dashboard graphics/UI: DEFERRED (this is a contract; graphics come after the contract
  review).
- Persistence/audit format of grant rows and administration actions: host responsibility
  (HOST-CONTRACT HC-05); the contract fixes the SHAPE (exact rows, refusal codes) but not
  the storage engine.
- Any production wiring of the bridge or the dashboard: PENDING REVIEW; production stays
  disabled (HOST-CONTRACT HC-07).
