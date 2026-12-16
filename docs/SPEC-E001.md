# SPEC-E001 — Tranche E (Multichannel Integration) — REVISION 01

**Tranche:** E — Multichannel Integration. **Baseline:** commit `d80f0c8` (Tranche D
`ACCEPTED_FROZEN`). **Companion:** `docs/REUSE-AUDIT-E001.md` rev01 (the bounded reuse
contract; every reuse claim there cites its file). **Review gate:** the Tranche E
specification review.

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