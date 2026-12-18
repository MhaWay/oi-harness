# REUSE AUDIT — Tranche F (Devices & Ambient Presence) — Version 02

**Companion of:** `docs/SPEC-F001.md` v02 — the Tranche F specification approval gate.
**Baseline:** commit `16ff532` (Tranche E `ACCEPTED_FROZEN`; Tranches A/B/C/D/E accepted
contracts frozen; the documented environmental failures + flaky-test history + the
excluded-test manifest are documented and **PRESERVED**, never deleted — their resolution
belongs to the production-readiness gate, Tranche G).
**Method:** static inventory of the repository at baseline; EVERY reuse claim cites its
file; this audit modifies NO code. Findings previously frozen (the Tranche A/B/C/D/E
accepted contracts, `SPEC-E001.md`, `CONTRACT-FREEZE-E001.md`) are NOT reopened.

**Version 02 (V02) — disposition corrections.** Per the verdict
`F001_TRANCHE_F_FORMALIZATION: SPEC_DIRECTION_ACCEPTED, CONTRACT_REFINEMENT_REQUIRED`,
the dispositions below are corrected where they attributed guarantees that are NOT yet
demonstrated to the baseline primitives: the gateway identity surfaces (F-S01), event
provenance (F-S03), `PairingStore` failure properties (F-S04), `OutboundCorrelationLedger`
delimitation (F-S05). The disposition taxonomy and the file-citation style are UNCHANGED.

**Disposition taxonomy (normative — inherited from the Tranche D/E audits):**
- **REUSE_AS_IS** — the existing component is reused unchanged.
- **REUSE_WITH_ADAPTER** — reused through an ADDITIVE adapter/seam (authorized:
  `additive_integration_seams: AUTHORIZED`).
- **LEGACY_ONLY** — usable solely on the legacy path (opt-in OFF); NEVER a governed
  execution path.
- **FORBIDDEN_IN_GOVERNED_MODE** — prohibited for governed entities; non-downgrade
  applies.

---

## 1. Accepted foundations (reuse targets)

### 1.1 Tranche C — Presence Plane (ACCEPTED FROZEN)

| Component | File(s) | Accepted guarantee | Disposition | Tranche F reuse role |
|---|---|---|---|---|
| `PresenceEventSourceKind` / `PresenceEventTrust` | `packages/core/src/presence-contracts.ts` (§ "Shared primitive unions") | the frozen trust vocabulary ALREADY includes `"device"` (source kind) and `"paired_device"` (trust) — device ingress needs NO new semantics | REUSE_AS_IS | F-03: device events map through the EXISTING vocabulary |
| `trustForSourceKind` / `derivePresenceEventOrigin` / `PresenceEventOriginInput` | `packages/core/src/presence-contracts.ts` | `kind "device"` ⇒ trust `paired_device`; `origin.deviceId` derived from the authenticated context (`authDeviceId`) — NEVER caller text (EI-1/EI-11) | REUSE_AS_IS | F-03/F-05: the ONLY path by which a device event gets an origin |
| `PresenceEvent` + `derivePresenceEventIdentities` + `stampPresenceEventCausality` + `validatePresenceEvent` | `packages/core/src/presence-contracts.ts` | occurrence/retransmission/attention identities are DERIVED from the identifiers RECEIVED — `derivePresenceEventIdentities()` does NOT establish authenticity or device belonging; runtime-stamped causality; depth cap `PRESENCE_MAX_CAUSALITY_DEPTH = 8` fail-closed | REUSE_AS_IS | F-03: the device ambient event IS a `PresenceEvent` (no new event type); the provenance binding (`eventId`/`dedupKey` ↔ the authenticated device identity + the occurrence) is the Tranche F seam's obligation (F-S03) |
| `WakeState` + `validateWakeTransition` + `EvaluationProposalKind` / `AuthorizedDecisionKind` + `WakeRecord` | `packages/core/src/presence-contracts.ts` | the durable wake lifecycle; the model PROPOSAL is durably distinguished from the AUTHORIZED decision; only an authorized ACT reaches `launch_reserved` | REUSE_AS_IS | F-03/F-N02: ambient device events enter the EXISTING wake pipeline; proposal ≠ authority |
| `PresenceAuthorityBinding` + `intersectPresenceAuthority` | `packages/core/src/presence-contracts.ts` | AU-2/AU-4..AU-6: bounded principal + ceiling DERIVED from persisted authorizations; effective authority = intersection; NO second IAM | REUSE_AS_IS | F-02/F-05: the device effective-authority intersection discipline |
| `ResourceReservation` (+ `ResourceReservationDimensions`) | `packages/core/src/presence-contracts.ts` | BI-4..BI-10: conservative reservation protocol; all six dimensions accounted; crash ⇒ no auto-refund | REUSE_AS_IS | F-03: ambient wakes reserve budget through the EXISTING protocol |
| `NodeStateSample` / `NodeStateDimension` | `packages/core/src/presence-contracts.ts` | availability / reachability / freshness / capacity sampling | REUSE_AS_IS | F-03: device/node ambient state rides the EXISTING vocabulary |
| `InterventionRequest` / `InterventionKind` | `packages/core/src/presence-contracts.ts` | B3-2: interrupted / deadline / uncertain-launch conditions produce an operator-visible record; the plane NEVER auto-acts | REUSE_AS_IS | F-06: recovery raises interventions, never automatic resume |
| Event log | `packages/core/src/presence-event-log.ts` (`PresenceEventLog`, dedup index, compaction identity preservation EI-16) | durable event identities; `dedupKey` dedup (redelivery idempotent); identity collision fail-closed; compaction preserves `dedupKey`/`eventId`/`missionId` | REUSE_AS_IS | F-03: device-event ingestion + dedup + restart recovery |
| Wake ledger | `packages/core/src/presence-wake-ledger.ts` (`PresenceWakeLedger`: reserve / commitDecision / reserveLaunch / recordOutcome; recovery actions) | durable wake lifecycle with fsync-before-ack; unauthorized decision throws; launch only via authorized ACT | REUSE_AS_IS | F-03/F-06: the ambient wake lifecycle + conservative recovery |
| Objective runtime | `packages/core/src/objective-runtime.ts` (`ObjectiveRuntime`; contribution registry; replay refusal) | PO-7..PO-11: objective lifecycle, aggregate accounting, contribution registry, semantic replay refusal | REUSE_AS_IS | F-03/F-INT-W1: ambient-initiated work, when authorized, binds to the EXISTING objective/mission machinery |
| Mission journal | `packages/core/src/mission-journal.ts` | the authoritative mission record (JOURNAL_VERSION frozen); referenced by value | REUSE_AS_IS | F-06/F-INT-W1: supervision + recovery reconcile against the journal |

### 1.2 Tranche D/E — channel contracts + governed substrate (ACCEPTED FROZEN)

| Component | File(s) | Accepted guarantee | Disposition | Tranche F reuse role |
|---|---|---|---|---|
| `ChannelIdentityBinding` + `validateChannelIdentityBinding` | `packages/core/src/ordis-contracts.ts` §10 | verified identity ↔ OI principal; `verificationSource` frozen `pairing|grants|host` (host-side ONLY); frozen negative constraint: privileges NEVER inferred from metadata | REUSE_AS_IS | F-01: the binding discipline device pairing mirrors (host-side verification ONLY) |
| `ChannelAdapterContract` + `validateChannelAdapterContract` | `packages/core/src/ordis-contracts.ts` §11 | plugin contract; `ownerOptIn: true`; outbound `{ scoped: true, auditable: true }`; inbound `presence-event-compatible` | REUSE_AS_IS | the plugin-first precedent device surfaces follow (F-01) |
| `PrincipalContextBinding` + `validatePrincipalContextBinding` | `packages/core/src/ordis-contracts.ts` §2 | CF-D02: host-derived principal; durable revocation (state + reference); isolation BEFORE data acquisition | REUSE_AS_IS | F-06/F-CE-12: the durable-revocation + isolation pattern for device records |
| `NotificationDelivery` + `validateNotificationDeliveryTransition` | `packages/core/src/ordis-contracts.ts` §9; `packages/gateway/src/ordis-outbound.ts` (`planOutboundCorrelation`, `materializeOutboundCorrelation`, `OutboundCorrelationLedger`) | scoped + auditable outbound; durable correlated identity; `acknowledged` requires transport-correlated evidence; uncertainty first-class | REUSE_AS_IS | F-04/F-05: device-facing delivery + correlation ride the EXISTING outbound ledger ONLY within its frozen Tranche E semantics (correlated responses/notifications); device EFFECTS reuse the Tranche B Durable Kernel dispatch/verification/reconciliation guarantees; NO new `OutboundKind` generically represents a device effect (F-S05) |
| `MissionSubscription` + transitions | `packages/core/src/ordis-contracts.ts` §8 | CF-D04: revocation TERMINAL; a revoked subscription NEVER delivers | REUSE_AS_IS | F-06: the terminal-revocation pattern for device subscriptions |
| `SupervisionResult` + `validateSupervisionResult` | `packages/core/src/ordis-contracts.ts` §12 | READ-ONLY projection over DURABLE state; exhaustive `SupervisionSource` enumeration; `scopeVerified: true` | REUSE_AS_IS | F-INT-W1: supervision from a second surface |
| Channel stores + gates | `packages/gateway/src/ordis-channels.ts` (`ChannelIdentityBindingStore`, `scopedSurfacesForBinding`, `normalizeChannelInbound`, `validateAdapterLoad`, `mapAdapterSourceKind`) | the frozen Tranche D seam: unverified→verified→(terminal) revoked; untrusted inbound normalization; load gate | REUSE_AS_IS | the exact seam Tranche F's device wiring extends alongside (no fork) |
| Tranche E pairing/namespacing | `packages/gateway/src/ordis-pairing.ts` (`deriveBindingKey`, `validateNamespacedBindingKey`, `SingleUsePairing`, `PairingStore`, `resolveScopedSurfaces`, `verifySenderAgainstBinding`, `principalFromVerifiedBinding`) | namespaced per-platform/per-instance binding keys; single-use pairing; scoped-surface resolution; sender-vs-binding verification | REUSE_AS_IS | F-01: the binding-key + single-use-pairing discipline device joining mirrors |

### 1.3 Shipped runtime foundations (baseline)

| Component | File(s) | Accepted guarantee | Disposition | Tranche F reuse role |
|---|---|---|---|---|
| Device pairing store | `packages/core/src/pairing.ts` (`PairingStore`, `PairedDevice`, `SCOPE_FOR_METHOD`) | one-time CSPRNG codes (TTL + bounded attempts) → device secret hashed at rest (`secretHash`); host-assigned scopes; terminal `revoke` (secret deleted); method→scope map, unmapped ⇒ `"*"` fail-closed. NOT yet proven in the governed path: the redeem persists devices + codes through TWO separate writes; revocation mutates in-memory state BEFORE saving — the F-S04 failure properties must be FROZEN, not assumed | REUSE_AS_IS (shape frozen; localized hardening AUTHORIZED to obtain the F-S04 failure properties; a SECOND `PairingStore` is FORBIDDEN) | F-01/F-02/F-06: the EXACT device identity + authorization machinery; the failure properties are frozen in `docs/CONTRACT-FREEZE-F001.md` §4 |
| Grants store | `packages/core/src/grants.ts` (`GrantsStore`, `Grant { deviceId, tool }`) | per-device tool grants; `grants.revoke` is admin-scoped | REUSE_AS_IS | F-02: the per-device grant set intersected with the mapped scope |
| Device registration seam | `packages/gateway/src/gateway.ts` (`registerDevice` / `unregisterDevice` / `callDevice`; device registry; `device.up`/`device.down` events) | plugins register devices with explicit `capabilities` + `localHandler`; observation + routing ONLY. Baseline identity surfaces that must NOT substitute identity in governed mode: `gateway.ts:4003–4031` (`/node` registration may carry `msg.deviceId`) and `gateway.ts:2728–2733` (`device.tools.offer` may carry a caller-provided id) (F-S01) | REUSE_AS_IS | F-01/F-05: the seam every governed device surface joins through; the host `callDevice` path |
| Device plugin precedent | `plugins/device-local/src/index.ts` (`api.registerDevice({ id, name, kind, capabilities, meta, localHandler })`) | a device joins by declaring capabilities + a handler through the plugin system (SYSTEM_DESIGN §1.5 plugin-first) | REUSE_AS_IS | F-01: the pattern Tranche F generalizes into governed surfaces |
| Unified governed ingress | `packages/gateway/src/gateway.ts` (`chat.send governed:true` path) + Tranche E seam (`CONTRACT-FREEZE-E001.md` §3); `packages/gateway/src/ordis-inbound-lifecycle.ts`; `packages/gateway/src/ordis-integration.ts` | the ONE governed ingestion path: principal resolution → scoped acquisition → accounting → authority → quiescence | REUSE_AS_IS | F-04: device-driven work traverses the SAME ingress (never direct `ChatRuntime.chat()`) |
| Authority boundary | `packages/gateway/src/core/authority.ts`; `core/execution-context.ts` | validated authorization; fail closed; AU-5 intersection | REUSE_AS_IS | F-02/F-04/F-05: every device-driven effect through the SAME validated boundary |
| Toolbroker | `packages/gateway/src/toolbroker.ts` | governed tool invocation/dispatch | REUSE_AS_IS | F-04/F-05: device tool calls traverse the EXISTING broker (NOT forked) |
| Audit | `packages/gateway/src/audit.ts` | structured audit chain | REUSE_AS_IS | F-04/F-05: device-driven effects are audited |
| Atomic durable writes | `packages/core/src/jsonfile.ts` (`atomicWrite`) | tmp + fsync + rename | REUSE_AS_IS | F-01/F-06: durable persistence of pairing/grant/revocation records (already used by the stores above) |
| Sessions / identity anchor | `packages/core/src/sessions.ts`; `AssistantIdentity` (`packages/core/src/ordis-contracts.ts` §1) | the `core` session identity anchor; ONE assistant singleton | REUSE_AS_IS | F-04/F-INT-W1: device surfaces resolve the SAME principal/core anchor — no per-device identity |
| System design authorization map | `docs/SYSTEM_DESIGN.md` §2 ("Explicit authority … maps to a named scope; nothing is implicit") + §5.5 (one authorization map `SCOPE_FOR_METHOD` + per-device grants); multi-device goal §1.3 ("phones, laptops, servers all join through one gateway; tools living on any device are callable with explicit, revocable authorization") | the normative design contract Tranche F implements | REUSE_AS_IS | F-02: the named-scope requirement is the DESIGN CONTRACT, not a Tranche F invention |

---

## 2. F-001 requirement mapping (requirement → existing primitive → gap Tranche F adds)

| Req | Existing primitive(s) | Gap (Tranche F adds — minimal, NO new subsystem, NO new trust semantics) |
|---|---|---|
| **F-01** Governed device identity | `PairingStore` / `PairedDevice` (`pairing.ts`); `registerDevice` (`gateway.ts`); `deriveBindingKey` / `SingleUsePairing` (`ordis-pairing.ts`); `ChannelIdentityBinding` discipline (`ordis-contracts.ts` §10) | GF-1: wire a device joining through the EXISTING pairing flow + registration seam under the FROZEN binding discipline; registration alone confers ZERO authority (F-N01) |
| **F-02** Capability named scopes | `SCOPE_FOR_METHOD` (`pairing.ts`); `GrantsStore` (`grants.ts`); `intersectPresenceAuthority` (`presence-contracts.ts`); SYSTEM_DESIGN §5.5 | GF-2: bind declared capabilities to the EXISTING authorization map; effective authority = intersection; unmapped ⇒ `"*"` fail-closed; empty intersection ⇒ refusal |
| **F-03** Ambient presence | `PresenceEvent` + trust helpers + causality stamping (`presence-contracts.ts`); `PresenceEventLog` dedup (`presence-event-log.ts`); `PresenceWakeLedger` + `validateWakeTransition` (`presence-wake-ledger.ts`); `ResourceReservation`; `NodeStateSample`; `ObjectiveRuntime` (`objective-runtime.ts`) | GF-3: emit device ambient events INTO the EXISTING pipeline (kind `"device"` → `paired_device`); no new event bus, no new state machine, no resident loop (F-N02) |
| **F-04** Device↔Ordis interaction | unified governed ingress (`gateway.ts` `chat.send governed:true`; `ordis-inbound-lifecycle.ts`; `ordis-integration.ts`); toolbroker; authority boundary; `audit.ts` | GF-4: route device-driven requests + device tool calls through the EXISTING governed path; never direct `ChatRuntime.chat()`; every effect scoped + audited |
| **F-05** Device↔device interaction | `callDevice` (`gateway.ts`); `SCOPE_FOR_METHOD`; `GrantsStore`; `intersectPresenceAuthority`; EI-8(c) substitution prohibition | GF-5: host-mediated device↔device calls under named scopes + a current grant for the target + capability (TYPED resolution — F-S02); an absent target is NEVER substituted |
| **F-06** Revocation & lifecycle | `PairingStore.revoke` (terminal, secret deleted — failure properties NOT yet proven, see §1.3); `grants.revoke`; CF-D02 durable revocation pattern; `InterventionRequest`; event-log identity preservation (EI-16) | GF-6: terminal durable device revocation + authority revalidation before execution + conservative restart recovery (no automatic resume, no blind replay) + the frozen F-S04 failure properties |
| **F-07** Real validation | the Tranche D/E witness discipline; `SupervisionResult` + exhaustive `SupervisionSource` | GF-7: end-to-end witnesses: governed joining, ambient presence over the Presence Plane, revocation-before-execution, device↔device scoping, refusal of every unauthorized operation |

---

## 3. Verified gaps (what Tranche F adds — bounded list)

1. **GF-1 Governed device joining** — wire device registration to the EXISTING
   `PairingStore` + `registerDevice` seam under the FROZEN host-side verification
   discipline; a registered-but-unpaired device has ZERO governed operations; secrets
   hashed at rest, shown once, absent from logs and cognitive context (F-N03).
2. **GF-2 Named-scope capability binding** — declared capabilities resolve through
   `SCOPE_FOR_METHOD` ∩ `PairedDevice.scopes` ∩ `GrantsStore` grants (the AU-5
   intersection); unmapped methods fail closed (`"*"`); empty intersection refuses.
3. **GF-3 Ambient event emission** — device ambient events are emitted as
   `PresenceEvent`s (kind `"device"`) into the EXISTING event log + wake ledger; origin
   runtime-stamped; dedup + causality cap + proposal/decision separation inherited.
4. **GF-4 Governed ingress routing** — device-driven requests traverse the Tranche E
   unified governed ingress; device tool calls traverse toolbroker + authority boundary +
   audit.
5. **GF-5 Host-mediated device↔device calls** — through the `callDevice` seam under named
   scopes + grant intersection; no substitution; no proximity-derived authority.
6. **GF-6 Revocation + conservative lifecycle** — terminal durable revocation,
   before-execution authority revalidation, conservative restart recovery via
   interventions.
7. **GF-7 Witnesses** — the F-CE-01..F-CE-18 counterexamples (F-CE-13..F-CE-18 added by
   the V02 refinement) + the F-INT-W1 central witness against real primitives with
   DISCLOSED doubles.

**NO new subsystem. NO new trust semantics. NO second identity model. NO second cognitive
runtime. The frozen Tranche C Presence Plane and the frozen Tranche D/E channel foundation
are REUSED, NOT extended in shape.**

---

## 4. Binding dispositions (normative for Tranche F)

| Concern | Disposition | Rationale |
|---|---|---|
| `PresenceEvent` / trust helpers / wake contracts / reservations / interventions | REUSE_AS_IS | frozen Tranche C shapes; device events ride them, NEVER fork them |
| Event log / wake ledger / objective runtime / mission journal | REUSE_AS_IS | dedup, wake lifecycle, accounting, recovery ride the EXISTING foundations |
| `PairingStore` / `PairedDevice` / `SCOPE_FOR_METHOD` / `GrantsStore` | REUSE_AS_IS (shape frozen; localized hardening AUTHORIZED for the F-S04 failure properties; a SECOND `PairingStore` FORBIDDEN) | the EXACT device identity + authorization machinery; scopes assigned by the host at pairing time; the failure guarantees are FROZEN in `docs/CONTRACT-FREEZE-F001.md` §4, NEVER assumed |
| `registerDevice` seam / device registry / `callDevice` | REUSE_AS_IS | observation + host-mediated routing ONLY; registration is NOT authority (F-N01) |
| `plugins/device-local` pattern | REUSE_AS_IS | the precedent Tranche F generalizes: capabilities + handler declared at registration, checked host-side at use |
| Channel stores / governed ingress / outbound ledger / supervision | REUSE_AS_IS (the outbound ledger is delimited to correlated responses/notifications — F-S05) | the Tranche D/E governed substrate device wiring extends ALONGSIDE (no fork); device effects ride the Tranche B Durable Kernel |
| Governed device surfaces (the new wiring) | REUSE_WITH_ADAPTER | ADDITIVE seams honouring `docs/CONTRACT-FREEZE-F001.md`; NO change to any frozen contract |
| Unmanaged cognitive loop / direct dispatch / direct `ChatRuntime.chat()` | FORBIDDEN_IN_GOVERNED_MODE | non-downgrade (D-N07 discipline); device work traverses the SAME governed path |
| Device-side authority / identity / mission / context stores | FORBIDDEN_IN_GOVERNED_MODE | `central_authority: REQUIRED`; `implicit_authority: FORBIDDEN` |
| Device-supplied content as privileged instructions | FORBIDDEN_IN_GOVERNED_MODE | UNTRUSTED data; authority is runtime-determined |

**Refinement rule (inherited from the Tranche E audit): a component marked REUSE_AS_IS
REMAINS REUSE_AS_IS in SHAPE; Tranche F ADDS the operational wiring below so the
primitive's guarantee is ACTUALLY enforced at the device edge.** A REUSE_AS_IS primitive
delivers its guarantee ONLY when an operational adapter wiring enforces it:

| Primitive (REUSE_AS_IS, shape FROZEN) | What reuse ALONE does NOT guarantee | Operational wiring Tranche F ADDS (additive) |
|---|---|---|
| `PairingStore` / `registerDevice` | that a registered device is distinguished from a PAIRED one; that reconnect never recovers authority; that redeem/revocation are failure-safe (two separate writes; in-memory mutation before saving — F-S04) | the joining discipline: registration confers observation ONLY; authority is re-derived from the pairing record + current grants at every use; the F-S04 failure properties are frozen (F-N01; F-CE-01/F-CE-02/F-CE-16) |
| `SCOPE_FOR_METHOD` / `GrantsStore` | that a declared capability list is NOT an allowlist of privileges; that the four vocabularies (RPC scopes / device scopes / grants / authority boundary) are resolved TYPED (F-S02) | declared capabilities resolve through TYPED resolution of the ceilings (mapped scope, paired scopes, grants, policy, remit — never a literal string intersection); unmapped ⇒ `"*"` fail-closed; empty ⇒ refusal; the A→B seven-element contract + pre-dispatch authority re-validation (F-02/F-05; F-CE-07/F-CE-08/F-CE-14) |
| `PresenceEvent` + trust helpers | that a device cannot forge its origin through caller text; that `derivePresenceEventIdentities()` establishes authenticity (it only preserves the received identifiers — F-S03) | origin derivation ONLY from the authenticated pairing context (`authDeviceId`); caller claims ignored; `eventId`/`dedupKey` bound to the authenticated device identity + the occurrence (F-03; F-CE-03/F-CE-15) |
| Event log + wake ledger | that an ambient proposal never launches by itself; that a redelivery makes no second mission | the wake pipeline enforces proposal ≠ authorized decision; `dedupKey` idempotence; over-depth drop (F-03; F-CE-04/F-CE-05/F-CE-06) |
| `callDevice` | that a device↔device call is scope-checked at BOTH ends and an absent target is not substituted | host-mediated resolution: named-scope match + a current grant for the target + capability (TYPED — F-S02) + audit; absence ⇒ refusal (F-05; F-CE-07/F-CE-14) |
| `PairingStore.revoke` / `grants.revoke` | that revocation takes effect BEFORE execution of in-flight work | authority revalidation at execution; terminal durable revocation (F-06; F-CE-09) |

---

**This audit modifies NO code. It establishes the bounded reuse contract Tranche F must
honour: REUSE the frozen Tranche C Presence Plane + the frozen Tranche D/E channel
foundation; ADD governed device surfaces as additive seams; invent NO new trust semantics,
NO new identity model, NO new subsystem, NO second cognitive runtime.**