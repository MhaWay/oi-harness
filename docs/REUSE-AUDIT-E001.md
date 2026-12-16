# REUSE AUDIT — Tranche E (Multichannel Integration) — REVISION 02

**Companion of:** `docs/SPEC-E001.md` rev02 — the Tranche E specification review gate.
**Rev02:** refines the REUSE_AS_IS classifications per the prior review
(`ACCEPTED_WITH_AMENDMENTS`): reusing a primitive is NOT the same as having an operational
adapter that actually applies its guarantees — see §5. The audit still modifies NO code.
**Baseline:** commit `d80f0c8` (Tranche D `ACCEPTED_FROZEN`; full suite 885 reported /
880 passed — the 4 environmental failures + 1 flaky test are documented and **PRESERVED**,
never deleted; their resolution belongs to the production-readiness gate, Tranche G).
**Method:** static inventory of the repository at baseline; EVERY reuse claim cites its
file; this audit modifies NO code. Findings previously frozen (D-RG03-R2, D-RG04-R,
D-RG05-R, the Tranche A/B/C/D accepted contracts) are NOT reopened.

**Disposition taxonomy (normative — inherited from the Tranche D review, finding D-S01):**
- **REUSE_AS_IS** — the existing component is reused unchanged.
- **REUSE_WITH_ADAPTER** — reused through an ADDITIVE adapter/seam (authorized:
  `additive_integration_seams: true`, `existing_queue_adaptation: true`).
- **LEGACY_ONLY** — usable solely on the legacy path (opt-in OFF); NEVER a governed
  execution path.
- **FORBIDDEN_IN_GOVERNED_MODE** — prohibited for governed entities; non-downgrade
  applies (D-N07).

---

## 1. Accepted foundations (reuse targets)

### 1.1 Tranche D — channel contracts + stores (ACCEPTED FROZEN, baseline `d80f0c8`)

| Component | File(s) | Accepted guarantee | Disposition | Tranche E reuse role |
|---|---|---|---|---|
| `ChannelIdentityBinding` contract | `packages/core/src/ordis-contracts.ts` §10 (:598-622) | verified channel identity ↔ OI principal; `verificationSource` frozen `pairing|grants|host` (host-side ONLY); FROZEN negative constraint: owner privileges NEVER inferred from a phone number, chat name or model output (D-06/D-N04) | REUSE_AS_IS | E-01: the binding record every adapter resolves; E-06: no privilege inference |
| `validateChannelIdentityBinding` | `packages/core/src/ordis-contracts.ts` (:612-622) | structural validator; `verified` REQUIRES `principalId` + finite `verifiedAt` | REUSE_AS_IS | E-01/E-07: binding validation at the adapter gate |
| `ChannelAdapterContract` | `packages/core/src/ordis-contracts.ts` §11 (:635-654) | plugin contract; `ownerOptIn` frozen `true`; outbound `{ scoped: true, auditable: true }`; `inboundNormalization` frozen `presence-event-compatible` | REUSE_AS_IS | E-03/E-04: EVERY real adapter (Telegram first) implements THIS contract |
| `validateChannelAdapterContract` | `packages/core/src/ordis-contracts.ts` (:645-654) | structural contract validator | REUSE_AS_IS | E-07: adapter-load validation |
| `ChannelIdentityBindingStore` | `packages/gateway/src/ordis-channels.ts` (:102-291) | durable store; `unverified→verified` (explicit host-side flow ONLY); `verified→revoked` (terminal, durably represented in the envelope `revokedAt`+`revokedBy`); `requireVerified` fail-closed gate; a revoked binding is NEVER re-verified | REUSE_AS_IS | E-01/E-02/E-06: the authoritative identity binding store adapters resolve through |
| `scopedSurfacesForBinding` + `isGroupOrPublicChannel` | `packages/gateway/src/ordis-channels.ts` (:299-314) | D-07 scoping: VERIFIED PRIVATE ⇒ `[conversation, missions]`; group/public ⇒ `[conversation]` ONLY; unverified/revoked ⇒ `[]` | REUSE_AS_IS | E-06: surface scoping per binding; any leak of private context is an acceptance failure |
| `mapAdapterSourceKind` + `FROZEN_SOURCE_KINDS` | `packages/gateway/src/ordis-channels.ts` (:323-332) | declared source kind → frozen `PresenceEventSourceKind` (null when unmappable) | REUSE_AS_IS | E-03: NO new trust semantics; an unmappable adapter REFUSES to load |
| `validateAdapterLoad` | `packages/gateway/src/ordis-channels.ts` (:350-358) | the adapter-load gate: contract validation THEN source-kind→trust mapping through `trustForSourceKind` | REUSE_AS_IS | E-03/E-07: the ONLY load path for a real adapter |
| `normalizeChannelInbound` + `ChannelInboundInput` | `packages/gateway/src/ordis-channels.ts` (:364-407) | inbound normalization: REQUIRES a verified binding (else refuse, fail closed); source `user`→trust `authenticated`; `principalId` from the VERIFIED binding, NEVER channel metadata; `payload.untrusted: true`; `governed: true` | REUSE_AS_IS | E-04/E-05/E-06: the inbound path; channel content is UNTRUSTED DATA, never privileged instructions (D-07/§2.7) |
| Trust / provenance helpers | `packages/core/src/presence-contracts.ts` (`trustForSourceKind`, `derivePresenceEventOrigin`, `PresenceEventSourceKind`, `PresenceEventNormalizeInput`) | the frozen trust vocabulary (EI-11) | REUSE_AS_IS | E-01/E-03/E-06: channel source-kind → trust mapping (no new semantics) |
| Frozen channel stores header | `packages/gateway/src/ordis-channels.ts` (:1-32) | TYPES + stores ONLY in Tranche D; real platform integration is Tranche E (D-06a frozen) | REUSE_AS_IS | the exact seam Tranche E extends |

### 1.2 Tranche C — Presence Runtime foundations (ACCEPTED FROZEN)

| Component | File(s) | Accepted guarantee | Disposition | Tranche E reuse role |
|---|---|---|---|---|
| Event log | `packages/core/src/presence-event-log.ts` | durable event identities; dedup gate; TERMINAL close (FCL-04) | REUSE_AS_IS | E-05: inbound dedup + delivery correlation ride the EXISTING event log (NO independent broker) |
| NotificationDelivery | `packages/gateway/src/ordis-collaboration.ts` (§2.9); `validateNotificationDeliveryTransition` | outbound scoped + auditable; delivery states (subscription/received/reserved/sent/acknowledged/uncertain); duplicate delivery without dedup evidence ⇒ refuse | REUSE_AS_IS | E-04/E-05: the outbound delivery path + states |
| Wake ledger | `packages/core/src/presence-wake-ledger.ts` | durable wake lifecycle (EI-7..EI-10) | REUSE_AS_IS | E-02/E-05: bounded wakes + recovery |
| Authority boundary | `packages/gateway/src/core/authority.ts`; `core/execution-context.ts` | validated authorization; fail closed | REUSE_AS_IS | E-06: every channel-driven effect through the SAME validated boundary |
| Audit | `packages/gateway/src/audit.ts` | structured audit chain | REUSE_AS_IS | E-04: outbound `auditable: true` |

### 1.3 Tranche B / shipped runtime foundations

| Component | File(s) | Accepted guarantee | Disposition | Tranche E reuse role |
|---|---|---|---|---|
| Atomic durable writes | `packages/core/src/jsonfile.ts` (`atomicWrite`) | tmp + fsync + rename | REUSE_AS_IS | E-01: binding store persistence (already used by `ordis-channels.ts`) |
| Grants / pairing | `packages/core/src/grants.ts`; `core/pairing.ts` | scoped authorizations; device pairing | REUSE_AS_IS | E-01: the host-side `verificationSource` flows (pairing/grants) |
| Sessions | `packages/core/src/sessions.ts` | `core` session kind = the identity anchor | REUSE_AS_IS | E-02: cross-channel continuity anchors the SAME principal/core session |
| Gateway transport | `packages/gateway/src/gateway.ts` | WebSocket JSON-RPC; events; RPC surface | REUSE_AS_IS (transport) / REUSE_WITH_ADAPTER (additive scoped channel API) | E-04: the WebUI/API channel + the additive channel surfaces |
| Plugin precedent | `plugins/device-local`; `apps/android` | plugin-first capabilities (SYSTEM_DESIGN §1.5) | REUSE_AS_IS | E-03: channel adapters arrive as PLUGINS implementing `ChannelAdapterContract` |
| Existing channel surfaces | `voice.ts`; `webui.ts`; `mobile.ts`; `connections.ts`; `overlay.ts`; `tls.ts` | voice in/out; browser GUI; /m page; transports | REUSE_AS_IS | adapter precedents (WebUI/API is already a channel surface) |

---

## 2. E-001 requirement mapping (requirement → existing primitive → gap Tranche E adds)

| Req | Existing primitive(s) | Gap (Tranche E adds — minimal, NO new subsystem, NO new trust semantics) |
|---|---|---|
| **E-01** Multichannel identity | `ChannelIdentityBinding` + `ChannelIdentityBindingStore`; `trustForSourceKind`; pairing/grants | GE-1: bind a REAL channel identity (Telegram) to a principal through the host-side `verificationSource` flow; NEVER authority inferred from username / phone number / chat id |
| **E-02** Conversational continuity | SessionsStore `core` kind; mission journal; objective-runtime; event log | GE-2: the SAME principal continues work across channels WITHOUT recreating Ordis identity or duplicating missions (channel-agnostic principal resolution over the EXISTING identity anchor) |
| **E-03** Modular adapters | `ChannelAdapterContract` + `validateAdapterLoad`; `mapAdapterSourceKind`; `plugins/device-local` precedent | GE-3: REAL adapter implementations (Telegram first) that REUSE the frozen contract + load gate; an adapter whose source kind cannot map onto the frozen trust vocabulary REFUSES to load |
| **E-04** Bidirectional communication | `normalizeChannelInbound`; NotificationDelivery; event log; audit; authority boundary | GE-4: inbound receipt + reply + supervision + cancellation + mission notifications through the authorized surfaces ONLY (inbound untrusted; outbound scoped+auditable) |
| **E-05** Transport durability | event-log dedup gate; wake ledger; delivery states; `atomicWrite` | GE-5: event dedup + delivery correlation + recovery + EXPLICIT uncertainty handling; NO exactly-once claim without transport dedup or evidence |
| **E-06** Isolation & authority | `scopedSurfacesForBinding`; authority intersection; grants/AU ceilings | GE-6: NO implicit grant expansion across a channel change; NO private-context disclosure in shared/group conversations (group/public ⇒ conversation surface ONLY) |
| **E-07** Real validation | the witness/rig discipline (Tranche D witnesses); `validateAdapterLoad` | GE-7: end-to-end witnesses with an EFFECTIVE adapter, verifiable authentication, restart, cross-channel continuity, and refusal of unauthorized operations |

---

## 3. Verified gaps (what Tranche E adds — bounded list)

1. **GE-1 Channel identity binding (real flows)** — wire a real channel identity to a
   principal through `ChannelIdentityBindingStore` + the host-side `verificationSource`
   (pairing/grants/host). NO privilege inference from channel metadata (frozen negative
   constraint, D-06/D-N04).
2. **GE-2 Cross-channel continuity** — channel-agnostic principal resolution over the
   EXISTING `core` session identity anchor + mission journal; the SAME principal continues
   across channels without identity recreation or mission duplication.
3. **GE-3 Real adapters** — Telegram (first candidate) and WhatsApp (ONLY through
   officially supported integrations, NO unreliable-workaround dependencies) implemented as
   PLUGINS that implement `ChannelAdapterContract` and load through `validateAdapterLoad`.
   Each adapter's source kind MUST map onto the frozen trust vocabulary or the adapter
   REFUSES to load.
4. **GE-4 Bidirectional surfaces** — inbound through `normalizeChannelInbound` (untrusted
   data, verified binding required); outbound through NotificationDelivery (scoped +
   auditable); supervision + cancellation + mission notifications through the authorized
   surfaces ONLY.
5. **GE-5 Transport durability** — inbound dedup + delivery correlation + recovery +
   explicit uncertainty over the EXISTING event log + wake ledger; NO exactly-once claim
   without transport dedup or evidence.
6. **GE-6 Isolation & authority** — `scopedSurfacesForBinding` scoping enforced per channel
   (group/public ⇒ conversation surface ONLY); NO implicit grant expansion across a channel
   change; every channel-driven effect through the SAME validated authority boundary.
7. **GE-7 Real validation** — end-to-end witnesses (E-07): effective adapter, verifiable
   authentication, restart, cross-channel continuity, refusal of unauthorized operations.

**NO new subsystem. NO new trust semantics. NO second identity model. The frozen Tranche D
channel contracts (§10/§11) and stores are REUSED, NOT extended in shape.** Working
Telegram/WhatsApp was explicitly NOT required for D-001 acceptance (D-06a frozen); it IS the
Tranche E scope, subordinate to this reuse audit.

---

## 4. Binding dispositions (normative for Tranche E)

| Concern | Disposition | Rationale |
|---|---|---|
| `ChannelIdentityBinding` / `ChannelAdapterContract` shapes | REUSE_AS_IS | frozen; Tranche E implements them, NEVER re-shapes them |
| `ChannelIdentityBindingStore` / `scopedSurfacesForBinding` / `normalizeChannelInbound` / `validateAdapterLoad` / `mapAdapterSourceKind` | REUSE_AS_IS | the exact frozen seam adapters extend |
| Trust helpers (`trustForSourceKind` / `derivePresenceEventOrigin`) | REUSE_AS_IS | NO new trust semantics (frozen vocabulary) |
| Event log / NotificationDelivery / wake ledger / audit / authority boundary | REUSE_AS_IS | inbound dedup + outbound scoped/auditable + recovery ride the EXISTING foundations |
| Real platform adapters (Telegram, WhatsApp) | REUSE_WITH_ADAPTER | NEW plugin implementations OF the frozen contract (additive; NO change to the contract) |
| Gateway RPC surface | REUSE_WITH_ADAPTER | the scoped channel API is ADDITIVE; raw legacy RPCs are NOT governed channel paths |
| Unmanaged cognitive loop / direct dispatch | FORBIDDEN_IN_GOVERNED_MODE | channel-driven effects traverse the SAME governed path (non-downgrade, D-N07) |
| Inbound channel content as privileged instructions | FORBIDDEN_IN_GOVERNED_MODE | `payload.untrusted: true` (frozen; D-07/§2.7) |

**This audit modifies NO code. It establishes the bounded reuse contract Tranche E must
honour: REUSE the frozen Tranche D channel foundation; ADD real adapters as plugins; invent
NO new trust semantics, NO new identity model, NO new subsystem.**

---

## 5. Classification refinement (rev02 — REUSE_AS_IS ≠ operational guarantee)

The prior review accepted the reuse targets but noted that some REUSE_AS_IS classifications
must DISTINGUISH reusing a primitive from needing an OPERATIONAL adapter that actually
applies its guarantees. A REUSE_AS_IS primitive delivers its guarantee ONLY when an
operational adapter wiring enforces it. The table refines the relevant classifications
(mirrors SPEC-E001 §7 E-N01..E-N06):

| Primitive (REUSE_AS_IS, shape FROZEN) | What reuse ALONE does NOT guarantee | Operational wiring Tranche E ADDS (additive REF_WITH_ADAPTER) |
|---|---|---|
| `ChannelIdentityBindingStore` | that the request truly comes from the platform identity; namespaced keys; proof of owner activation | effective host-side verification (one-time pairing bound to an authenticated principal); binding key namespaced per platform AND adapter instance; `ownerOptIn` is structural, NOT proof of activation (E-N01) |
| `scopedSurfacesForBinding` / `isGroupOrPublicChannel` | that an unknown channelKind is NOT treated as private; group/private context isolation | the adapter EXPLICITLY classifies supported kinds and REFUSES unknown ones; Telegram REFUSES groups/public channels until a truly isolated shared context exists (E-N02) |
| `normalizeChannelInbound` | that the adapter does NOT bypass the governed composition; runtime-determined authority | the adapter reuses the UNIFIED governed ingress (`chat.send governed:true`), NEVER `ChatRuntime.chat()` directly; authority is runtime-determined, not content-determined (E-N03) |
| event-log dedup gate | that cognitive processing COMPLETED; persisted-vs-indeterminate distinguishability | the DURABLE inbound lifecycle (authenticated → persisted/dedup → reserved → governed turn → correlated/persisted response → observed/indeterminate delivery); a retransmission never makes a second mission (E-N04) |
| `NotificationDelivery` | that an ordinary conversational reply has no mission/subscription; runtime-determined reply destination | the ADDITIVE outbound adapter distinguishes the authoritative correlation per outbound kind; NO synthetic missionId/subscriptionId; the destination is runtime-determined (E-N05) |
| `validateAdapterLoad` | that it is the ONLY activation condition; that a declared contract confers privileges | lifecycle integrated into the Gateway; host-side capability allowlist; health / backpressure / recovery / credentials wiring; `validateAdapterLoad` is a NECESSARY gate, NOT sufficient (E-N06) |

**Refinement rule:** a component marked REUSE_AS_IS in §1 REMAINS REUSE_AS_IS in SHAPE (the
frozen contract is unchanged); Tranche E ADDS the operational wiring in the rightmost column
(additive seams) so the primitive's guarantee is ACTUALLY enforced at the channel edge. NO
frozen contract shape changes; NO new trust semantics; NO second identity model; NO
independent broker; NO second cognitive runtime.