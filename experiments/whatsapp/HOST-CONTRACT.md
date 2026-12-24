# Bridge Host Contract — WhatsApp QR bridge (PR#5 draft), formalized

**Tranche:** P15-C (REV-G-001-53 §4). **Status:** EXPERIMENTAL, OFFLINE — this contract
formalizes and extends the host contract in `experiments/whatsapp/README.md` (preserved
byte-identically; where the two differ, THIS contract is the precise normative text and
the README remains the draft's own prose). No production wiring; the bridge is never
merged into the gateway production path; E001 behavior is unchanged.

Normative keywords: MUST / MUST NOT / SHOULD as in standard contract usage. Every
requirement lists its verification status at the frozen P14 baseline `73cc390`.

---

## HC-01 — Transport, credentials and lifecycle (extends README §1)

1. `connect()` MUST remain import-checked only: the dynamic
   `import('@whiskeysockets/baileys')` inside `connect()` is the sole reference to the
   client library; it MUST NOT be added to any `package.json` / workspace dependency, and
   no test or CI run may execute it. **Status: VERIFIED** (no package.json references it;
   `bridge.test.mjs` passes with it uninstalled).
2. The host MUST supply `auth` from a protected per-account key store; `saveCreds()` MUST
   be serialized (one concurrent write at a time); the logger MUST be silent with respect
   to credentials and QR payloads. **Status: OPEN (host-side; PENDING REVIEW).**
3. `showQR(payloadOrNull)` MUST be synchronous, render the QR LOCALLY only, clear on
   `null`, and MUST NOT persist or log the QR. `onError(code)` MUST receive explicit
   stop codes (the bridge emits `whatsapp_bridge_stopped`); silent failure is forbidden.
   **Status: OPEN (host-side).**
4. The host MUST pin the expected linked account BEFORE pairing (`createBridge` throws on
   an invalid account JID; `attach().active()` refuses a mismatched linked account at
   `open` and detaches). The host MUST handle: connection close, restart after pairing,
   bounded reconnect, logout, key deletion and socket teardown. `detach()` removes
   listeners only — it is NOT a teardown. **Status: PARTIAL (bridge enforces pin +
   mismatch-detach; the reconnect/logout/teardown policy is host-side, OPEN).**
5. The bridge MUST NOT be wired into `gateway.ts` or any production startup path; it
   stays under `experiments/whatsapp/` (no auto-merge). **Status: VERIFIED** (this
   tranche adds no wiring; the frozen E001 official-API vertical is untouched).

## HC-02 — Identity, session projection and turn binding (extends README §2; RECONCILIATION.md §1)

1. `turn()` MUST be bound to a RESTRICTED OI principal. The host MUST construct a
   host-verified `ChannelBinding` per inbound event and project it through
   `experiments/whatsapp/session-projection.ts` (`projectBridgeSession`), which:
   - emits the byte-compatible bridge session key
     `JSON.stringify(['whatsapp', account, chat, sender])`;
   - REQUIRES an explicit host-verified `isGroup` boolean (never inferred from JID shape
     by the host layer), the AUTHENTICATED `sender`, and (when present) the authenticated
     `device`;
   - refuses fail-closed (wrong channel, absent/empty identifiers, separator-injecting
     fields, absent sender, non-boolean `isGroup`).
   **Status: VERIFIED at helper+witness level (6/6 offline); host wiring OPEN.**
2. All inbound text MUST be treated as UNTRUSTED data. The host MUST NOT pass owner
   credentials, the raw socket, or policy controls to the model. Identity MUST NEVER be
   derived from names, text, mentions or quoted messages (frozen D-06; the bridge already
   derives sender/chat only from transport metadata). **Status: bridge-side VERIFIED;
   host-side binding OPEN.**
3. Memory and pending jobs MUST be partitioned by the session projection: governed memory
   uses the frozen context-bound `memoryScopeKey(binding, ns)` (private/group structurally
   distinct; per-R23 conversation-scoped authority), NOT the raw session string.
   **Status: VERIFIED at frozen-primitive level (witness W1-W3); host wiring OPEN.**

## HC-03 — Dispatch: BOTH gates required (extends README §2; RECONCILIATION.md §3)

1. At dispatch the host MUST require BOTH:
   - `canUse(canonicalTool, canonicalResource)` — the bridge's live policy predicate
     (exact-match `tool:<name>` rows; necessary, NOT sufficient, NOT an execution adapter);
   - the existing gateway Authority check — the AUTH-06 dispatch gate
     (`revalidate(deviceId, tool)`: runtime-authenticated principal AUTH-F02, explicit
     local-op policy AUTH-F01, ceilings EXEC-F03/P0-3, LIVE grants-store recheck).
2. Tool names/resources MUST come from the trusted capability registry (AUTH-07);
   arguments, audience and device grants MUST be verified INDEPENDENTLY at dispatch.
3. Tools MUST be DENIED until this wiring is tested (fail-closed default: no `tool:` rows
   => every `canUse` refuses).
   **Status: contract FIXED; implementation DENY-BY-DEFAULT until the host wiring passes
   its own tests (OPEN).**

## HC-04 — Grants administration (extends README "Local policy")

1. `grants()` MUST be supplied synchronously from owner-controlled host state; rows are
   exact matches on `{account, sender, chat, action, target}`; NO wildcards; NO inherited
   DM privileges; group rows authorize exactly that sender in that room.
2. Revocation MUST take effect at the next check (the bridge re-reads `grants()` at every
   admission, every `canUse` and every reply send; verified by bridge.test.mjs).
3. The dashboard permission surface is governed by
   `experiments/whatsapp/DASHBOARD-PERMISSION-CONTRACT.md` (7 categories; administration
   host-gated). **Status: contract FIXED; dashboard implementation DEFERRED.**

## HC-05 — Durability, ordering and audit (extends README §3)

Before permitting ANY effects, the host MUST add:

1. durable replay protection (the current duplicate suppression is bounded and IN-MEMORY,
   cap 2048 with oldest-eviction — experimental only; a restart re-accepts previously seen
   ids);
2. per-session serialization (one governed turn per session key at a time);
3. quotas (per-session and per-account bounds on turns, replies and tool dispatches);
4. redacted audit (credential-free, QR-free logging of admissions, refusals with their
   explicit codes, dispatches and revocations).

Then, with a dedicated test account: test stale events, revocation, restart, group
changes, LID mapping and reply visibility. **Status: OPEN (all four gates are preconditions
for effects; effects stay denied until then).**

## HC-06 — E001 boundary and dependency discipline (extends README §4)

1. E001 (CONTRACT-FREEZE-E001 — official-API WhatsApp vertical, private-only ingress
   refusal) is FROZEN: this contract MUST NOT alter it, and the QR bridge MUST NOT be
   presented as E001 group support. Future QR-bridge group support is designed SEPARATELY
   from E001 and requires its own contract freeze before implementation.
2. Baileys stays import-check-only (HC-01.1); no new mandatory dependency is introduced by
   this tranche.
3. QR pairing, whitelist enforcement and outstanding gateway work MUST be reported
   SEPARATELY in the next OI review; production stays disabled pending review.

## HC-07 — Enablement gate (consolidated)

The bridge MAY be enabled for a real account only when ALL of the following hold:

| # | Gate                                                | Status at 73cc390          |
|---|-----------------------------------------------------|----------------------------|
| G1| HC-01 host lifecycle (key store, serialized creds, silent logger, bounded reconnect, teardown) | OPEN |
| G2| HC-02 host-verified bindings + session projection wired into the turn host | OPEN (helper+witness VERIFIED) |
| G3| HC-03 both dispatch gates tested end-to-end; tools otherwise denied | OPEN (deny-by-default) |
| G4| HC-05 durability/ordering/audit gates implemented and tested with a dedicated account | OPEN |
| G5| HC-06 separate report delivered; production-disabled decision re-confirmed | OPEN |
| G6| Contract review of this tranche's documents completed (lead-owned) | PENDING |

Until G1-G6 all hold: the bridge remains an offline, experimental, uncommitted draft on
`p15-whatsapp-qr`; `connect()` is never executed in CI; no production path references it.

## HC-08 — Offline test discipline

1. `node --test experiments/whatsapp/bridge.test.mjs` MUST pass with NO network and NO
   Baileys installed (synthetic socket events only). **Status: VERIFIED (5/5).**
2. `node scripts/test-runner.mjs --suite g001-p15-c-session-projection` MUST pass offline
   (manifest-classified witness). **Status: VERIFIED (6/6).**
3. Any future test that touches a real socket or account MUST be categorized `live` and
   stay behind explicit opt-in — never in the default CI categories. **Status: FIXED by
   contract.**
