# SPEC-E001 — Tranche E (Multichannel Integration) — REVISION 02

**Tranche:** E — Multichannel Integration. **Baseline:** commit `d80f0c8` (Tranche D
`ACCEPTED_FROZEN`). **Companion:** `docs/REUSE-AUDIT-E001.md` rev02 (the bounded reuse
contract; every reuse claim there cites its file). **Review gate:** the Tranche E
specification review. **Rev02:** integrates the six binding amendments (E-N01..E-N06, §7),
the channel strategy (§8), the implementation organization (§9) and the mandatory
acceptance criteria (E-CE01..E-CE14 + the central witness E-INT-W1, §10) required by the
prior review (`SPEC_ACCEPTED_WITH_BINDING_AMENDMENTS`). The approved architecture (§1-§6)
is UNCHANGED.

**Objective.** Make Ordis accessible through multiple channels while maintaining a SINGLE
persistent identity, isolated cognitive contexts, and operational continuity, independently
of the device used. Channels in scope: WebUI / API, Telegram, WhatsApp; the shared substrate
is `ChannelAdapterContract` + Authentication · Normalization · Deduplication · Routing.

---

## 0. Normative constraints (FROZEN — never reopened)

1. **Reuse, never re-shape.** The frozen Tranche D channel contracts
   (`ChannelIdentityBinding` §10, `ChannelAdapterContract` §11 in
   `packages/core/src/ordis-contracts.ts`) and the frozen stores
   (`packages/gateway/src/ordis-channels.ts`) are REUSED. Tranche E ADDS real adapter
   plugins; it NEVER changes a frozen contract shape, NEVER invents new trust semantics,
   NEVER introduces a second identity model or a new subsystem.
2. **Trust vocabulary is frozen.** Channel source kinds map through
   `trustForSourceKind` / `derivePresenceEventOrigin` (`PresenceEventSourceKind`). An
   adapter whose source kind cannot map onto the frozen vocabulary REFUSES to load
   (`validateAdapterLoad`).
3. **Inbound is UNTRUSTED DATA.** Channel content is normalized through
   `normalizeChannelInbound` with `payload.untrusted: true`; it is NEVER treated as a
   privileged instruction (D-07/§2.7).
4. **No privilege inference.** Owner/principal authority is NEVER inferred from a phone
   number, a username, a chat name, a chat id, or model output (D-06/D-N04). Identity is
   bound ONLY through the host-side `verificationSource` flow (pairing/grants/host).
5. **Verdict constraints (frozen).** `development_only_opt_in: REQUIRED`;
   `legacy_default: PRESERVE`; `automatic_resume: FORBIDDEN`; `blind_effect_replay:
   FORBIDDEN`; `production_cutover: BLOCKED`. Tranche E is a DEVELOPMENT-phase
   specification + integration; it is NOT a production cutover.
6. **Non-downgrade.** Channel-driven effects traverse the SAME governed path (the OI
   cognitive loop + the validated authority boundary); the unmanaged cognitive loop / direct
   dispatch remains FORBIDDEN IN GOVERNED MODE (D-N07).
7. **Environmental evidence PRESERVE.** The 4 environmental failures + the flaky-test
   history + the excluded-test manifest are conserved for the production-readiness gate
   (Tranche G); they are NOT deleted by this acceptance.

---

## 1. Scope

**IN SCOPE (Tranche E):**
- GE-1 channel identity binding through the real host-side verification flows (E-01).
- GE-2 cross-channel conversational continuity over the existing identity anchor (E-02).
- GE-3 real adapter plugins (Telegram FIRST; WhatsApp ONLY via officially supported
  integrations) implementing `ChannelAdapterContract` and loading through
  `validateAdapterLoad` (E-03).
- GE-4 bidirectional communication surfaces (inbound receipt, reply, supervision,
  cancellation, mission notifications) through the authorized surfaces ONLY (E-04).
- GE-5 transport durability: inbound dedup, delivery correlation, recovery, explicit
  uncertainty over the EXISTING event log + wake ledger (E-05).
- GE-6 isolation & authority: per-binding surface scoping; no implicit grant expansion
  across a channel change; no private-context leak in shared/group conversations (E-06).
- GE-7 real end-to-end validation witnesses (E-07).

**OUT OF SCOPE (Tranche F / G):** device & ambient presence (F); production readiness,
production cutover, real-channel production hardening (G). Working Telegram/WhatsApp was
explicitly NOT required for D-001 acceptance (D-06a frozen); it is the Tranche E scope,
SUBORDINATE to the reuse audit.

---

## 2. Requirements (normative)

### E-01 — Multichannel identity
A channel identity is bound to an OI principal through `ChannelIdentityBindingStore`
(`packages/gateway/src/ordis-channels.ts`). The binding is created UNVERIFIED and becomes
`verified` ONLY through the host-side `verificationSource` flow (`pairing` | `grants` |
`host`); `verified` REQUIRES a durable `verifiedAt` + `principalId` (frozen validator).
**Refusal:** an unverified or revoked channel identity has NO principal binding ⇒ every
governed operation refuses (fail closed; `requireVerified` ⇒ null). **Prohibition:** NO
authority is derived implicitly from a username, a phone number, or a chat identifier
(frozen negative constraint). Revocation is terminal and durably represented in the store
envelope (`revokedAt` + `revokedBy`); a revoked binding is NEVER re-verified.

### E-02 — Conversational continuity
The SAME principal continues work from different channels WITHOUT recreating Ordis identity
or duplicating missions. Continuity anchors on the EXISTING `core` session identity
(`packages/core/src/sessions.ts`) + the mission journal + the objective runtime; channel
resolution is channel-agnostic (it resolves the verified binding's `principalId`, never a
per-channel identity). A mission opened from one channel is the SAME mission from another
(the durable mission reference is channel-independent). **Refusal:** a channel change NEVER
expands grants implicitly (see E-06).

### E-03 — Modular adapters
Every real adapter is a PLUGIN (precedent: `plugins/device-local`) that implements
`ChannelAdapterContract` (`ownerOptIn: true`; outbound `{ scoped: true, auditable: true }`;
`inboundNormalization: "presence-event-compatible"`; capability declaration) and loads ONLY
through `validateAdapterLoad`. **Telegram** is the first operational candidate, SUBORDINATE
to the reuse audit. **WhatsApp** is evaluated ONLY through officially supported integrations,
WITHOUT dependencies on unreliable workarounds. **Refusal:** an adapter that cannot map its
source kind onto the frozen trust vocabulary REFUSES to load; an adapter that treats inbound
content as privileged instructions is structurally impossible (frozen
`presence-event-compatible` + `payload.untrusted: true`).

### E-04 — Bidirectional communication
- **Inbound:** a channel event → `normalizeChannelInbound` (verified binding REQUIRED;
  source `user` → trust `authenticated`; `principalId` from the VERIFIED binding) → the
  EXISTING event-log dedup gate → governed ingestion. NO independent message broker.
- **Outbound:** replies / supervision / cancellation / mission notifications flow through
  `NotificationDelivery` (scoped + auditable; delivery states subscription / received /
  reserved / sent / acknowledged / uncertain) + `audit.ts`.
- **Refusal:** delivery without a current authority check ⇒ refuse; a duplicate delivery
  without dedup evidence ⇒ refuse; an unverified binding ⇒ refuse ingestion.

### E-05 — Transport durability
Inbound event dedup + delivery correlation + recovery + EXPLICIT uncertainty handling ride
the EXISTING event log (`presence-event-log.ts` dedup gate + durable identities) + the wake
ledger (`presence-wake-ledger.ts`) + `atomicWrite` (`jsonfile.ts`). **NO exactly-once
claim** without transport dedup or evidence; uncertainty is FIRST-CLASS and never smoothed
(synthetic_success_evidence: FORBIDDEN). `automatic_resume` is FORBIDDEN; `blind_effect_replay`
is FORBIDDEN (recovery NEVER replays effects blindly — it reconciles against durable state).

### E-06 — Isolation & authority
`scopedSurfacesForBinding` is enforced per channel: a VERIFIED PRIVATE binding gets the
conversation + mission surfaces; a GROUP/PUBLIC channel gets the conversation surface ONLY
(private context, memory scope and mission visibility are NEVER leaked — any leak is an
acceptance failure, D-07). A channel change NEVER expands grants implicitly (authority is
the intersection of the existing AU ceilings; `intersectPresenceAuthority`). Every
channel-driven effect (reply, supervision, cancellation, notification, delayed approval,
fallback transport) traverses the SAME validated authority boundary (`authority.ts` /
`execution-context.ts`) — fail closed.

### E-07 — Real validation
End-to-end witnesses (the Tranche D witness/rig discipline) covering: an EFFECTIVE adapter
( Telegram first); verifiable authentication (the E-01 binding flow); restart (durability +
recovery without blind replay); cross-channel continuity (E-02: the SAME principal + the
SAME missions across channels); and refusal of unauthorized operations (unverified/revoked
binding ⇒ refuse; group/public ⇒ scoped surfaces ONLY; unmappable source kind ⇒ refuse to
load; inbound privileged-instruction attempt ⇒ refused as untrusted data).

---

## 3. Architecture (bounded — reuse-first)

```
[Channel platform]  --(raw event)-->  [Adapter plugin (GE-3)]
        implements ChannelAdapterContract; loads via validateAdapterLoad
                 |
                 v  normalizeChannelInbound (verified binding required; untrusted payload)
        [Presence event (frozen source-kind trust mapping)]
                 |
                 v  event-log dedup gate (GE-5)
        [Governed ingestion]  -->  OI cognitive loop (the ONLY governed execution path)
                 |                          |
                 |                          v
                 |                  [Authority boundary (E-06)] --> effects (audited)
                 v
        [NotificationDelivery (outbound: scoped + auditable; states)]  -->  [Channel platform]
                 ^
        [ChannelIdentityBindingStore (E-01/E-02/E-06)]  resolves the verified principal
```

- **Adapters are plugins** (GE-3): Telegram (first), WhatsApp (official integrations ONLY).
  Each adapter declares a source kind that MUST map onto `FROZEN_SOURCE_KINDS` or it refuses
  to load.
- **Identity** (GE-1): `ChannelIdentityBindingStore` is the authoritative binding; the
  host-side verification flow (pairing/grants) is the ONLY source of `verified`.
- **Continuity** (GE-2): principal resolution is channel-agnostic over the existing `core`
  session anchor; missions are channel-independent durable references.
- **Inbound/outbound** (GE-4/GE-5): the EXISTING event log + NotificationDelivery + wake
  ledger + audit; NO new broker, NO new subsystem.

---

## 4. Refusal / failure table (fail-closed)

| Condition | Behaviour |
|---|---|
| Unverified / revoked / unknown channel binding | REFUSE governed ingestion + operations (fail closed) |
| Adapter source kind unmappable onto the frozen trust vocabulary | REFUSE to load |
| Adapter contract validation failure (`validateChannelAdapterContract`) | REFUSE to load |
| Inbound content presented as a privileged instruction | REFUSED (normalized as `untrusted: true` data) |
| Group / public channel | conversation surface ONLY (private context NEVER leaked) |
| Outbound delivery without a current authority check | REFUSE |
| Duplicate delivery without dedup evidence | REFUSE |
| Owner/principal authority inferred from phone/username/chat/model output | FORBIDDEN (frozen negative constraint) |
| Recovery after restart | reconcile against durable state; NEVER blind effect replay |
| Implicit grant expansion across a channel change | FORBIDDEN (authority = intersection of existing ceilings) |

---

## 5. Validation plan (E-07)

1. **Adapter-load witnesses:** a Telegram-shaped adapter that maps its source kind loads;
   an adapter with an unmappable source kind REFUSES to load; a contract violation REFUSES.
2. **Identity-binding witnesses:** create → unverified (refuse); host-side verify → verified
   (bind principal); revoke → terminal (refuse future deliveries); a revoked binding is
   NEVER re-verified; a channel-supplied claim cannot create a `verified` binding.
3. **Continuity witnesses:** the SAME principal continues from channel A then channel B;
   the SAME missions are visible (no duplication); a channel change does NOT expand grants.
4. **Scoping witnesses:** a verified PRIVATE binding gets `[conversation, missions]`; a
   group/public binding gets `[conversation]` ONLY; unverified/revoked ⇒ `[]`.
5. **Durability witnesses:** inbound dedup (a retransmitted event is deduplicated);
   delivery states transition legally; restart recovers WITHOUT blind replay; uncertainty is
   reported explicitly (never smoothed).
6. **Authority witnesses:** every channel-driven effect traverses the validated boundary;
   an effect without a current authority check refuses; a privileged-instruction attempt is
   refused as untrusted data.

---

## 6. Boundaries & prohibitions (normative)

- NO new subsystem; NO new trust semantics; NO second identity model; NO independent message
  broker; NO change to a frozen contract shape.
- `development_only_opt_in: REQUIRED` (the channel surfaces are wired ONLY behind the
  development opt-in; with the opt-in OFF the behaviour is bit-identical to the baseline).
- `legacy_default: PRESERVE`; `automatic_resume: FORBIDDEN`; `blind_effect_replay:
  FORBIDDEN`; `production_cutover: BLOCKED`.
- Frozen findings (D-RG03-R2, D-RG04-R, D-RG05-R, the Tranche A/B/C/D accepted contracts)
  are NOT reopened.
- This specification is a DEVELOPMENT-phase deliverable; it is NOT a production cutover and
  does NOT certify production readiness (that is Tranche G).

**Tranche E reuses the frozen Tranche D channel foundation and adds real adapter plugins.
It invents NO new trust semantics, NO new identity model, NO new subsystem.**

---

## 7. Binding amendments (normative — rev02)

The six amendments below are BINDING normative refinements to E-01..E-07. They refine the
requirements above; they do NOT replace the approved architecture. ALL reuse the frozen
Tranche D contracts and primitives; NO new trust semantics, NO second identity model, NO
independent broker, NO second cognitive runtime.

### E-N01 — Verified transport and identity binding (refines E-01)

The existing primitives (`ChannelIdentityBindingStore` verify/revoke/requireVerified;
`validateChannelIdentityBinding`) verify the binding STRUCTURE and STATE, but do NOT
themselves prove that a request really comes from the identity the platform declares. The
FIVE identities MUST therefore be distinguished:

| Identity | Responsibility |
|---|---|
| Adapter instance | the identity of the authorized integration |
| External sender | the sender authenticated through the transport |
| Conversation | the private or shared destination |
| OI principal | the identity resolved through a verified binding |
| Assistant identity | the persistent Ordis singleton |

- A binding is authorized ONLY through an EFFECTIVE host-side verification (e.g. a
  one-time pairing bound to an already-authenticated principal). A channel-supplied claim
  can NEVER produce a `verified` binding (frozen `verificationSource` ∈ pairing|grants|host).
- The binding key is NAMESPACED per platform AND per adapter instance: the same external
  identifier on two platforms/integrations MUST NOT collide (E-CE02).
- `ownerOptIn: true` in the contract is a STRUCTURAL requirement, NOT proof that the owner
  actually authorized activation (E-CE13/E-CE14).
- Reuse the frozen contracts; add ONLY the wiring needed to guarantee these properties.

### E-N02 — Private context and shared-channel isolation (refines E-06)

The conversation/missions distinction is necessary but NOT sufficient. A group with
conversation-only access MUST NOT automatically acquire the principal's private context
(otherwise it could obtain reserved information through a plain conversational request,
without invoking any supervision API).

| Channel | Private context | Authorized surfaces |
|---|---|---|
| Verified private chat | the principal's private context | conversation + missions |
| Group / public | isolated shared context | conversation ONLY (no private memory, no personal mission) |

- The current helper treats ANY `channelKind` not recognized as public as private; an
  adapter MUST therefore EXPLICITLY classify the supported kinds and REFUSE the unknown
  ones (E-CE06).
- AUTHORIZED decision: for the first operational adapter (Telegram) it is permitted to
  REFUSE groups and public channels INTEGRALLY until a truly isolated shared context is
  available (`shared_channels.private_context_access: FORBIDDEN`; `conservative_refusal:
  AUTHORIZED`).
- Do NOT introduce a second Ordis identity to solve this.

### E-N03 — Unified governed ingress (refines E-04)

Tranche D already implements the `chat.send governed:true` path with host-side principal
session resolution (`gateway.ts`). Adapters MUST NOT invoke `ChatRuntime.chat()` directly,
bypassing this composition. Reuse the governed path through a SHARED INTERNAL SEAM that
maintains: (1) authenticated principal + current binding; (2) context resolution + scoped
acquisition; (3) scheduling + aggregate accounting (D-001); (4) current authority + effect
durability; (5) quiescence + non-downgrade. Requests from different channels to the SAME
cognitive context respect a COMMON serialization discipline for conversation mutations.
`payload.untrusted: true` alone is NOT complete protection against malicious instructions:
authority is determined by the RUNTIME, not by message content.

### E-N04 — Durable inbound lifecycle (refines E-05)

Event-log dedup guarantees the identity of the received event, but does NOT prove its
cognitive processing completed. The spec defines the INTERRUPTION WINDOWS between
receipt, persistence, processing, mission admission (if any) and response. The lifecycle
REUSES the existing event log + wake ledger + admission (NO new autonomous runtime state
machine):

`authenticated event` → `persisted & deduplicated event` → `reserved processing` →
`governed cognitive turn` → `correlated & persisted response` → `observed or indeterminate
delivery`

- A retransmission of the same event MUST NOT generate a second mission (E-CE07).
- A persisted-but-unprocessed event MUST be distinguishable from an event whose processing
  is indeterminate (E-CE08).
- After an interruption: NO automatic mission resume (`automatic_resume: FORBIDDEN`), NO
  blind effect replay (`blind_effect_replay: FORBIDDEN`); recovery is conservative
  (E-CE08/E-CE09).

### E-N05 — Reply and notification delivery semantics (refines E-04/E-05)

The current `NotificationDelivery` is built for notifications associated to
subscriptions/missions. An ordinary conversational reply may have NO mission or
subscription. Do NOT use synthetic `missionId`/`subscriptionId` to artificially satisfy the
contract. An ADDITIVE adapter reusing the accepted persistence/correlation/delivery
primitives is authorized, WITHOUT altering the Tranche D subscription semantics.

| Outbound | Authoritative correlation |
|---|---|
| Conversational reply | the inbound event + the verified destination |
| Supervision result | the authenticated request + the scoped subject |
| Mission notification | subscription + mission + authoritative event |
| Cancellation | the authorized request + the effective outcome |
| Delivery retry | the original delivery identity + available evidence |

- The reply destination is determined by the RUNTIME, not freely chosen by the model
  (E-CE10).
- Moving to another channel does NOT implicitly transfer the previous subscriptions.

### E-N06 — Adapter lifecycle and capability boundaries (refines E-03)

The frozen contracts describe adapters but are NOT yet a complete operational interface.
Before implementation, freeze the minimal wiring (see `docs/CONTRACT-FREEZE-E001.md`):

| Responsibility | Requirement |
|---|---|
| Start / stop | lifecycle integrated into the Gateway |
| Receive | verifiable origin + deduplication |
| Send | authorized destination + correlation |
| Capabilities | host-side allowlist |
| Health | observable state, explicit errors |
| Backpressure | bounded queue and waits |
| Recovery | explicit uncertainty, no blind resend |
| Credentials | protected configuration, absent from logs and cognitive context |

Reuse the existing plugin system. `validateAdapterLoad()` is a NECESSARY gate but NOT the
ONLY condition for activation. The contract declared by an adapter does NOT by itself
confer privileges.

## 8. Channel strategy (normative)

| Channel | Role |
|---|---|
| WebUI / API | REFERENCE CHANNEL — reuse the existing governed ingress as the reference for cross-channel continuity |
| Telegram | FIRST OPERATIONAL ADAPTER — start from verified private conversations with pairing, reply, supervision, cancellation, notifications |
| WhatsApp | OFFICIAL INTEGRATION REQUIRED — evaluate the official integration, prerequisites, credential availability; unsupported workarounds FORBIDDEN; distinguish adapter implementation / external configuration availability / real platform validation; unavailable prerequisites are DECLARED, never simulated |

Shared channels: `private_context_access: FORBIDDEN`; `conservative_refusal: AUTHORIZED`.

## 9. Implementation organization (after contract freeze)

| Owner | Scope |
|---|---|
| Lead | operational contracts, shared seams, integration |
| S-A | identity binding, pairing, isolation |
| S-B | inbound lifecycle, dedup, recovery |
| S-C | Telegram adapter, outbound, notification delivery |
| S-D | independent validation, witness, bypass hunting |

WhatsApp is integrated later through the SAME contract, avoiding Main Brain specializations
for a single platform. Priority: ONE truly working vertical integration before multiplying
adapters.

## 10. Mandatory acceptance criteria (rev02 — refines §5)

The §5 validation plan is made discriminant by the following MANDATORY counterexamples and
central witness. Each MUST be a REAL witness (Gateway, adapter, OrdisIntegration,
ChatRuntime and the durable primitives are real). Deterministic LLM-provider and platform-API
DOUBLES are allowed, but a controlled-transport test MUST NOT be presented as validation on
the real platform (`transport_doubles: DISCLOSE`; `synthetic_success_evidence: FORBIDDEN`).

| ID | Mandatory counterexample |
|---|---|
| E-CE01 | an external sender impersonates a verified identity: refusal |
| E-CE02 | the same identifier on different platforms/adapters: no collision |
| E-CE03 | a binding revoked after receipt, before execution: refusal |
| E-CE04 | the same principal moves WebUI → Telegram: the same private context and missions |
| E-CE05 | two principals use the same adapter: no mutual disclosure |
| E-CE06 | a group or unknown kind tries to acquire private memory: refusal |
| E-CE07 | a concurrent retransmission of the same event: no duplicated mission |
| E-CE08 | a crash between inbound persistence and the cognitive turn: conservative recovery |
| E-CE09 | a crash after send but before receipt: uncertainty, no blind resend |
| E-CE10 | an unauthorized destination change: no delivery |
| E-CE11 | provider saturation: D-001 accounting and scheduling preserved |
| E-CE12 | a shutdown during processing or delivery: ownership conserved |
| E-CE13 | opt-in disabled after persistence: no downgrade |
| E-CE14 | a credential absent or invalid: no false activation |

**E-INT-W1 — central witness:** an authenticated principal connects Telegram through the
verified binding; interacts with Ordis from Telegram and starts a governed mission; during
execution accesses from WebUI and supervises the SAME mission; continues the conversation
from Telegram without duplicating context or work; the authoritative mission lifecycle
produces the notification to the authorized destination; after restart identity, missions,
dedup and delivery keep their guarantees; a SECOND principal tries to access the mission and
is REFUSED.