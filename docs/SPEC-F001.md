# SPEC-F001 — Tranche F (Devices & Ambient Presence) — Version 02

**Tranche:** F — Devices & Ambient Presence. **Baseline:** commit `16ff532` (Tranche E
`ACCEPTED_FROZEN`; Tranches A/B/C/D/E frozen). **Companion:**
`docs/REUSE-AUDIT-F001.md` (the bounded reuse contract; every reuse claim there cites its
file). **Approval gate:** the Tranche F specification approval. **Status (V02):** the five
binding refinements F-S01..F-S05 of the verdict `F001_TRANCHE_F_FORMALIZATION:
SPEC_DIRECTION_ACCEPTED, CONTRACT_REFINEMENT_REQUIRED` are integrated (see the Integration
record at the end of this document); `implementation: BLOCKED_PENDING_CONTRACT_FREEZE` is
UNCHANGED.

**Objective.** Make devices — phones, laptops, servers — join the gateway as GOVERNED
SURFACES of perception, interaction and execution, while Ordis remains the SINGLE Main
Brain. Devices join through the EXISTING governed pairing/registration flows, declare
capabilities as NAMED SCOPES (the SYSTEM_DESIGN authorization map), and ambient presence
rides the ALREADY-ACCEPTED Presence Plane (Tranche C). Connecting NEVER confers authority:
identity, pairing, permissions, missions and context remain CENTRALIZED in the host.

---

## 0. Normative constraints (FROZEN — never reopened)

1. **Single Main Brain.** Ordis is the ONE cognitive runtime. A second cognitive runtime
   is FORBIDDEN (`second_cognitive_runtime: FORBIDDEN`). A device NEVER hosts cognitive
   context, missions, identity or decision authority; a device is a surface, not an agent.
2. **Centralized authority.** Identity, pairing, permissions, missions and context remain
   centralized in the host/Ordis (`central_authority: REQUIRED`). Nothing that authorizes
   ever lives on a device.
3. **Connection is NOT authority.** NO device acquires implicit authority through the act
   of connecting (`implicit_authority: FORBIDDEN`). Everything a device may do maps to a
   NAMED, EXPLICIT, SCOPED, REVOCABLE capability (SYSTEM_DESIGN §2 "Explicit authority":
   "Everything a device or model may do maps to a named scope; nothing is implicit";
   SYSTEM_DESIGN §5.5: one authorization map `SCOPE_FOR_METHOD` + per-device grants).
4. **Reuse, never rebuild.** The frozen Tranche C Presence Plane contracts
   (`packages/core/src/presence-contracts.ts`) and the frozen Tranche D channel foundation
   (`packages/core/src/ordis-contracts.ts` §10/§11; `packages/gateway/src/ordis-channels.ts`)
   are REUSED UNCHANGED (`existing_primitives_reuse: REQUIRED`;
   `frozen_invariants_preservation: REQUIRED`). Tranche F NEVER forks or re-shapes
   grants / toolbroker / dispatch-gate / audit / scheduler / the cognitive loop, and NEVER
   forks or rebuilds the Presence Plane — the Presence Plane is a THIN layer and stays thin.
5. **Trust vocabulary is frozen.** Device ingress maps through the frozen helpers
   `trustForSourceKind` / `derivePresenceEventOrigin` (`PresenceEventSourceKind` already
   includes `"device"`; `PresenceEventTrust` already includes `"paired_device"`;
   `PresenceEventOrigin.deviceId` exists). A device event whose kind cannot map onto the
   frozen vocabulary is REFUSED. NO new trust semantics.
6. **Device-supplied content is UNTRUSTED DATA.** Capability names, `meta`, payloads and
   method arguments supplied by a device are NEVER treated as privileged instructions.
   Authority is determined by the RUNTIME (host-derived identity, grants, ceilings), never
   by message content or by a device-supplied string (`PresenceEventOrigin` is
   runtime-stamped; a caller cannot forge `principalId` / `deviceId`).
7. **Verdict constraints (frozen).** `development_only_opt_in: REQUIRED`;
   `existing_primitives_reuse: REQUIRED`; `frozen_invariants_preservation: REQUIRED`;
   `central_authority: REQUIRED`; `implicit_authority: FORBIDDEN`;
   `second_cognitive_runtime: FORBIDDEN`; `real_platform_validation: NOT_PERFORMED`;
   `production_cutover: BLOCKED`. Tranche F is a DEVELOPMENT-phase specification +
   integration; it is NOT a production cutover and does NOT certify production readiness
   (Tranche G). Real-device production hardening is OUT OF SCOPE.
8. **Non-downgrade.** Device-driven effects traverse the SAME governed path (the unified
   governed ingress of Tranche E §7/E-N03 + the validated authority boundary
   (`packages/gateway/src/core/authority.ts`, `core/execution-context.ts`)); the unmanaged
   cognitive loop / direct dispatch remains FORBIDDEN IN GOVERNED MODE.
9. **Opt-in discipline.** With the development opt-in OFF, the behaviour is
   bit-identical to the baseline (the A-3 / INT-C-N6 discipline inherited from Tranche C;
   `legacy_default: PRESERVE`). Opt-in OFF is DISAMBIGUATED (F-S05) by the table below —
   non-downgrade prevails over legacy compatibility whenever governed state exists:

   | Condition | Behaviour |
   |---|---|
   | Legacy install never governed | Baseline preserved |
   | Governed entity already persisted + opt-in disabled | Governance preservation OR refusal |
   | Previous effect with uncertain outcome | Reconciliation or intervention |
   | Recovery attempt via legacy dispatch | FORBIDDEN |
10. **Environmental evidence PRESERVE.** The documented environmental failures + the
    flaky-test history + the excluded-test manifest are conserved for the
    production-readiness gate (Tranche G); they are NOT deleted by this specification.
11. **Fundamental principle (Tranche C §0.3, carried verbatim in spirit).** OI may take
    initiative WITHOUT becoming a system that self-authorizes, self-feeds, or repeats
    operations merely because it received a new event — "a persistently present assistant,
    not a persistently running one". A device ambient event is a trigger for evaluation,
    NEVER an authority: the wake pipeline distinguishes the model PROPOSAL
    (`evaluation_result`, `EvaluationProposalKind`) from the AUTHORIZED decision
    (`decision_committed`, `AuthorizedDecisionKind`), and only an authorized ACT reaches
    `launch_reserved` (`validateWakeTransition`).

---

## 1. Scope

**IN SCOPE (Tranche F):**

- **GF-1 Governed device identity & joining** (F-01): a device joins through the EXISTING
  pairing flow (`PairingStore` one-time code → device secret hashed at rest → scopes) and
  the EXISTING `registerDevice` seam (`packages/gateway/src/gateway.ts`; precedent
  `plugins/device-local/src/index.ts`); revocation is terminal and durable.
- **GF-2 Capability declaration as named scopes** (F-02): device capabilities map to the
  SYSTEM_DESIGN authorization map (`SCOPE_FOR_METHOD` in `packages/core/src/pairing.ts` +
  per-device grants `GrantsStore` in `packages/core/src/grants.ts`); a declared capability
  SELECTS, it NEVER authorizes; effective authority is the intersection of the existing
  ceilings (`intersectPresenceAuthority`, AU-5 discipline).
- **GF-3 Ambient presence over the Presence Plane** (F-03): device-originated events ride
  the EXISTING `PresenceEvent` + event-log dedup (`presence-event-log.ts`) + wake ledger
  (`presence-wake-ledger.ts`) pipeline; origin `kind: "device"` → trust `"paired_device"`
  through the FROZEN helpers; NO new event bus, NO new state machine.
- **GF-4 Governed device↔Ordis interaction** (F-04): a device request traverses the
  UNIFIED governed ingress (Tranche E E-N03); a device tool invocation traverses
  toolbroker + the validated authority boundary + audit (`packages/gateway/src/audit.ts`).
- **GF-5 Governed device↔device interaction** (F-05): a call between two devices traverses
  the host (the gateway `callDevice` seam), requires NAMED scopes + a non-empty grants
  intersection; devices NEVER derive authority from each other.
- **GF-6 Revocation & lifecycle** (F-06): terminal, durable revocation; authority
  re-validated at execution; conservative restart recovery (no automatic resume, no blind
  effect replay).
- **GF-7 Real validation witnesses** (F-07).

**OUT OF SCOPE (Tranche G and beyond):** production readiness; production cutover;
real-device production hardening; real-platform validation (`real_platform_validation:
NOT_PERFORMED` — this specification is validated with development doubles and DISCLOSES
them); fleet management; permission-matrix UI; new transport protocols; any change to the
frozen Tranche A/B/C/D/E contracts. SPEC-E001 §1 explicitly reserved "device & ambient
presence (F)" for THIS tranche; nothing else moves.

---

## 2. Requirements (normative)

### F-01 — Governed device identity & joining
A device identity is a `PairedDevice` in the EXISTING `PairingStore`
(`packages/core/src/pairing.ts`): a one-time CSPRNG pairing code (bounded attempts,
expiry) redeems into a device secret stored ONLY as a sha256 hash (`secretHash`); the
device's `scopes` are assigned AT PAIRING TIME by the host, never by the device. Runtime
registration goes through the EXISTING `registerDevice` seam (`gateway.ts`; precedent
`plugins/device-local`), which makes the device observable — observation is NOT authority.
A device that has not completed pairing has NO governed operations: it can at most be
listed as unpaired. **Refusal:** an unpaired, expired, or revoked device gets ZERO
governed operations (fail closed); a device-supplied identity claim (name, id, meta,
capability string) can NEVER create or upgrade a pairing; revocation is TERMINAL and
durably represented (`revokedAt` + secret deletion — the CF-D02 durable-revocation
pattern), and a revoked device is NEVER re-paired through the old secret.

**Identity provenance (F-S01 — binding).** In governed mode the identity comes EXCLUSIVELY
from the authenticated pairing. Two baseline surfaces must NOT substitute identity: the
`/node` registration path (`gateway.ts:4003–4031`, which may carry `msg.deviceId`) and
the `device.tools.offer` path (`gateway.ts:2728–2733`, which may carry a caller-provided
id) — in governed mode neither surface may replace another device's identity: NO Hello and
NO tool offer may substitute the identity of another device; the registration of a device
can NEVER transfer its principal; RPC responses are correlated to the request + the
intended device + the appropriate connection; an already-open connection keeps NO authority
after revocation. Distinct devices NEVER automatically become the same principal; context
continuity happens through the EXISTING associations and permissions, NEVER through a new
identity hierarchy.

### F-02 — Capability declaration as named scopes
Every device capability is a NAMED SCOPE that maps into the EXISTING authorization map:
method-level scope via `SCOPE_FOR_METHOD` (unmapped methods are `"*"` — fail-closed,
admin-only) and per-device authorization via `GrantsStore` (`Grant { deviceId, tool }`).
The capability list a device declares at registration is an ALLOWLIST SELECTOR, honoured
ONLY against the host-side grant set: the effective authority for any device action is
derived by TYPED resolution through the existing ceiling discipline (the AU-5 discipline:
`intersectPresenceAuthority` — source authorizations, current grants, principal policy and
remit are combined as TYPED authorizations; a grants entry is a permission WITHIN the
ceiling, never a way to exceed it). **Refusal:** a method UNMAPPED
in `SCOPE_FOR_METHOD` refuses (fail-closed `"*"`); a capability WITHOUT a matching grant
refuses invocation; a capability outside the device's paired scopes refuses; an empty
intersection refuses (conservative refusal of unfunded capability — the D-W01 discipline).

**Typed resolution (F-S02 — binding).** Four vocabularies are DISTINCT and must NEVER be
conflated: `SCOPE_FOR_METHOD` (RPC scopes: read/write/admin) ≠ `PairedDevice.scopes`
(scopes authorized to the device) ≠ `GrantsStore` (a grant tied to a specific device AND
tool) ≠ the authority boundary (principal, effective capability, policy, target). A
literal string intersection (e.g. `"write"` ∩ `"fs.write"`) does NOT express these
relations and is FORBIDDEN as a resolution semantics — the word "intersection" in this
specification ALWAYS denotes the AU-5 ceiling discipline over TYPED authorizations, never
a set intersection of scope strings. The existing RPC hierarchy and the Tranche D frozen
scoped-read exceptions are PRESERVED; NO new IAM system is created. **No-bypass:** the
`trusted_device` paths, ToolBroker interactive approval and no-`ExecutionContext` calls
NEVER bypass Tranche F's stricter conditions; every device-driven effect remains subject
to the typed resolution above.

### F-03 — Ambient presence over the Presence Plane
Device-originated ambient events are `PresenceEvent`s with `origin.kind = "device"`,
mapped through the FROZEN `trustForSourceKind` to trust `"paired_device"`, with
`origin.deviceId` stamped BY THE RUNTIME from the authenticated pairing context — never
from caller text (`derivePresenceEventOrigin`; `PresenceEventOriginInput.authDeviceId`).
Events ride the EXISTING pipeline: event-log dedup by `dedupKey` (a redelivery is
idempotent — `presence-event-log.ts`), bounded causality
(`PRESENCE_MAX_CAUSALITY_DEPTH = 8`, over-depth is DROPPED fail-closed), and the wake
lifecycle `WakeState` (`event_persisted → wake_reserved → evaluation_result →
decision_committed → launch_reserved → b003_execution → outcome_recorded`) with the model
PROPOSAL durably distinguished from the AUTHORIZED decision (`presence-wake-ledger.ts`;
`validateWakeTransition`: only an authorized ACT reaches `launch_reserved`). Device state
samples use the EXISTING `NodeStateDimension` vocabulary (availability / reachability /
freshness / capacity). **Refusal:** an event whose source kind cannot map onto the frozen
vocabulary is REFUSED; an over-depth event chain is DROPPED (never silently truncated); a
proposal without an authorized decision NEVER launches; a device event NEVER self-creates
authority, budget or a mission — budget rides the EXISTING `ResourceReservation`
reservation protocol (BI-4..BI-10).

**Event provenance (F-S03 — binding).** The Presence Plane reuse is APPROVED, but
`derivePresenceEventIdentities()` only PRESERVES the identifiers it RECEIVES — it does NOT
establish their authenticity or their belonging to a device. This specification binds
`eventId` and `dedupKey` to the authenticated device identity AND to the occurrence: NO
collisions across events of different devices; a retransmission keeps its own identity;
two distinct occurrences with identical content are NEVER erroneously deduplicated.
Causality is derived by the RUNTIME through verifiable references, NEVER from an arbitrary
device-declared chain. The principal EMITTING an event is DISTINCT from the principal
OWNING an authorized watch: an event may trigger a host-configured evaluation but can
NEVER change the watch owner, extend its remit or acquire authority.

### F-04 — Governed device↔Ordis interaction
A request from a device to Ordis traverses the UNIFIED governed ingress established in
Tranche E (E-N03): authenticated principal + CURRENT pairing re-checked at execution;
scoped surface acquisition; scheduling + aggregate accounting (D-001); current authority +
effect durability; quiescence + non-downgrade. A device NEVER invokes `ChatRuntime.chat()`
directly. A tool invocation ON a device (the `device.exec` / `fs.read` / `fs.write` /
`device.tools.call` family) traverses the EXISTING toolbroker + the validated authority
boundary + `audit.ts`; every effect is scoped + auditable. **Refusal:** a device-driven
effect without a current authority check ⇒ REFUSE; an unmapped RPC method ⇒ REFUSE; an
effect attempted through a non-governed path in governed mode ⇒ structurally impossible
(non-downgrade).

**Effect durability (F-S05 — binding).** Device effects reuse the Tranche B Durable Kernel
dispatch/verification/reconciliation guarantees. The Tranche E `OutboundCorrelationLedger`
is DELIMITED to correlated responses and notifications that fall within its frozen
semantics; NO new `OutboundKind` is invented to generically represent a device effect. A
device that cannot provide the required guarantees for a non-idempotent effect receives a
conservative refusal.

### F-05 — Governed device↔device interaction
A call from device A to a tool living on device B traverses the HOST
(the gateway `callDevice` seam): the host resolves A's paired scopes and B's registered
capabilities, requires BOTH a named-scope match in `SCOPE_FOR_METHOD` AND a current grant
for the target + capability (TYPED resolution — F-S02; never a literal string
intersection), and audits the call. Device A NEVER acquires authority over
device B by proximity, by being on the same connection, or by B's self-declaration.
**Refusal:** unmapped method ⇒ refuse; no current grant for the target + capability ⇒ refuse; B revoked or
disconnected ⇒ refuse (an absent device is NEVER substituted by another device or by a
local fallback — the substitution prohibition of EI-8(c)); a device-to-device relay that
bypasses the host ⇒ structurally impossible (the host is the only routing point).

**The A→B request contract (F-S02 — binding).** For a request from device A to target
device B the contract must SEPARATELY establish seven elements: (1) A's current identity +
pairing; (2) the RPC scope required for the request; (3) the exact capability required on
target B; (4) A's principal policy + ceiling; (5) the current grant for target +
capability; (6) B's verified registration/availability; (7) authority RE-validation before
actual dispatch. Flow: A (authenticated identity + RPC scope) → Gateway/Ordis (principal
policy · remit · target grant · capability · durability) → B (verified target, authorized
effect).

### F-06 — Revocation, lifecycle & recovery
Device revocation (`PairingStore.revoke`: `revokedAt` set, secret deleted) is TERMINAL
and durably represented; scope revocation (`grants.revoke`, admin scope) takes effect
BEFORE execution — a binding or grant revoked after receipt but before execution refuses.
Restart recovery is conservative: durable identities survive (`dedupKey` / `eventId` /
`missionId` preserved through compaction, EI-16); an interrupted wake produces an
`InterventionRequest` (operator-visible record + notification; the Presence Plane NEVER
auto-acts). **Refusal:** `automatic_resume: FORBIDDEN`; `blind_effect_replay: FORBIDDEN` —
recovery reconciles against durable state (journal / ledger / objectives / contributions /
admission — the exhaustive `SupervisionSource` enumeration) and NEVER replays effects
blindly; a revoked device with a pending wake ⇒ the wake refuses at its next authority
revalidation.

**Durable pairing + failure properties (F-S04 — binding).** Baseline facts
(`packages/core/src/pairing.ts`): the redeem persists devices and codes through TWO
separate writes, and revocation mutates in-memory state BEFORE saving. The failure
properties are frozen: an interrupted redemption produces NO double usable materialization;
a persistence failure produces NO false attestation of pairing or of durable revocation;
revocation closes admission to future operations INCLUDING from already-open sessions; an
already-admissibly-dispatched effect reaches settlement or explicit uncertainty —
revocation NEVER retroactively cancels it; shutdown and disconnect are NOT terminal
identity revocation. Localized hardening of the EXISTING `PairingStore` primitive is
AUTHORIZED if needed to obtain these guarantees; a SECOND `PairingStore` is FORBIDDEN.

### F-07 — Real validation
End-to-end witnesses (the Tranche D/E witness discipline) covering: a device joining under
governed authority (pairing → scopes → registration → invocation); ambient presence
reusing the Presence Plane (device event → trust mapping → dedup → wake → authorized
decision → governed execution); revocation taking effect before execution; device↔device
calls under named scopes; and refusal of every unauthorized operation (unpaired device,
unmapped method, unmapped source kind, revoked grant, empty intersection).

---

## 3. Architecture (bounded — reuse-first)

```
[Device (phone / laptop / server)]  --(pairing code redeem)-->  [PairingStore (F-01, EXISTING)]
        PairedDevice: id + name + kind + scopes + secretHash        revokedAt = TERMINAL
                 |
                 v  registerDevice (EXISTING seam; precedent plugins/device-local)
        [Device registry — observation ONLY; NOT authority]
                 |
                 v  every action re-checked
        [Authorization map (F-02, EXISTING)]
        SCOPE_FOR_METHOD (unmapped = "*" fail-closed)  ∩  GrantsStore (per-device)
                 |                                        ∩ principal policy ∩ remit
                 v  intersect (AU-5 discipline)
        [Governed effects]
          ├─ device → Ordis: unified governed ingress (E-N03) → OI cognitive loop (ONLY runtime)
          ├─ device → tool on device: host callDevice seam → toolbroker → authority boundary → audit
          └─ ambient event: PresenceEvent(kind "device" → trust "paired_device")
                 → event-log dedup → wake ledger (PROPOSAL ≠ AUTHORIZED decision)
                 → authorized ACT → governed execution (B-003)
```

- **Devices are surfaces** (GF-1/GF-2): they join, are observed, declare capabilities —
  and every capability is a named scope checked against the host-side authorization map.
- **Ordis is the only brain** (constraint 1): no cognitive context, no mission, no identity
  and no decision lives on a device; the ambient pipeline PROPOSES, the Control Decision
  Gate AUTHORIZES, the B-003 runtime EXECUTES.
- **The Presence Plane is reused, not forked** (GF-3): `PresenceEvent` / event log /
  wake ledger / `NodeStateSample` are the EXISTING Tranche C contracts; Tranche F adds
  ONLY the device-surface wiring described in `docs/CONTRACT-FREEZE-F001.md`.

---

## 4. Refusal / failure table (fail-closed)

| Condition | Behaviour |
|---|---|
| Unpaired / expired / revoked device | REFUSE every governed operation (fail closed) |
| Device-supplied identity or capability claim | NEVER creates/upgrades a pairing or a grant (UNTRUSTED data) |
| Method unmapped in `SCOPE_FOR_METHOD` | REFUSE (`"*"` fail-closed, admin-only) |
| Capability without a matching grant / empty intersection | REFUSE invocation (conservative refusal) |
| Device event source kind unmappable onto the frozen trust vocabulary | REFUSE the event |
| Caller-forged `principalId` / `deviceId` | IGNORED — origin is runtime-stamped (EI-1/EI-11) |
| Causality depth above `PRESENCE_MAX_CAUSALITY_DEPTH` | Event DROPPED (fail-closed, never truncated) |
| Duplicate device event (same `dedupKey`) | Idempotent — no second wake, no second mission |
| Wake proposal without an authorized ACT decision | NO launch (`validateWakeTransition`) |
| Device→device call: unmapped method / no grant intersection / target absent | REFUSE (never substituted) |
| Pairing or grant revoked after receipt, before execution | REFUSE at execution (authority re-checked) |
| Restart with an interrupted wake | `InterventionRequest` (operator-visible); NEVER automatic resume, NEVER blind replay |
| Development opt-in OFF | never-governed install: bit-identical to baseline; governed entity already persisted: governance preservation or refusal (F-S05 non-downgrade) — no legacy fallback for governed work |

---

## 5. Validation plan (F-07)

1. **Joining witnesses:** a valid pairing code redeems into a hashed secret with host
   assigned scopes; an expired / over-attempt / unknown code refuses; a revoked device is
   terminal; registration alone (no pairing) confers ZERO governed operations.
2. **Scope witnesses:** a mapped method with a grant succeeds; an unmapped method refuses;
   a declared-but-ungranted capability refuses; the effective authority is the
   intersection (revoking a grant shrinks the effective set before execution).
3. **Ambient witnesses:** a device event lands in the event log with trust
   `paired_device` and a runtime-stamped `deviceId`; a forged origin claim is ignored; a
   redelivery is deduplicated; an over-depth chain is dropped; a proposal alone never
   launches; only an authorized ACT reserves a launch.
4. **Interaction witnesses:** a device-originated request traverses the unified governed
   ingress (never `ChatRuntime.chat()` directly); a device tool call is scoped + audited;
   a device↔device call requires both named scopes and a grant intersection; a target
   device's absence refuses instead of substituting.
5. **Lifecycle witnesses:** revocation before execution refuses; restart conserves
   identities and never blind-replays; an interrupted wake raises an operator-visible
   intervention; opt-in OFF is bit-identical to baseline.

---

## 6. Boundaries & prohibitions (normative)

- NO new subsystem; NO new trust semantics; NO second identity model; NO second cognitive
  runtime; NO device-side authority, identity, mission or context store; NO change to a
  frozen contract shape (Tranche A/B/C/D/E); NO fork of grants / toolbroker /
  dispatch-gate / audit / scheduler / the Presence Plane / the cognitive loop.
- `development_only_opt_in: REQUIRED`; `legacy_default: PRESERVE`; `automatic_resume:
  FORBIDDEN`; `blind_effect_replay: FORBIDDEN`; `synthetic_success_evidence: FORBIDDEN`;
  `production_cutover: BLOCKED`; `real_platform_validation: NOT_PERFORMED` — development
  doubles are DISCLOSED and NEVER presented as real-device or real-platform validation.
- Frozen findings and accepted contracts (Tranche A/B/C/D/E, incl. `SPEC-E001.md` and
  `CONTRACT-FREEZE-E001.md`) are NOT reopened.
- This specification is a DEVELOPMENT-phase deliverable; it is NOT a production cutover
  and does NOT certify production readiness (Tranche G).

**Tranche F reuses the frozen Tranche C Presence Plane and the frozen Tranche D channel
foundation and adds governed device surfaces. It invents NO new trust semantics, NO new
identity model, NO new subsystem, NO second cognitive runtime.**

---

## 7. Normative clarifications (binding refinements)

### F-N01 — Connection is not authority (refines F-01)
The `registerDevice` seam makes a device OBSERVABLE (registry entry, `device.up` event,
initiative emission). Observation is NOT authorization: a registered-but-unpaired device
has zero governed operations, and a device that reconnects after a restart NEVER
recovers authority from its previous connection — authority comes ONLY from the pairing
record + current grants, re-derived at use time (the AU-4..AU-6 discipline: the binding +
ceiling are DERIVED from persisted authorizations; no second IAM).

### F-N02 — Ambient presence is not a runtime (refines F-03)
Device ambient events enter the EXISTING wake pipeline; they do NOT start a listener, a
watchdog, a second scheduler or any resident loop on the host. The Presence Plane stays a
THIN layer over the existing subsystems (reuse-first R-7/A-1): bounded wakes, bounded
budgets, bounded fan-out (EI-9/EI-15), and the fundamental principle of §0.11 — a
persistently present assistant, not a persistently running one.

### F-N03 — Secrets never leave the device (refines F-01)
The device secret is generated by `PairingStore.redeem`, shown ONCE, stored ONLY as a
sha256 hash (`secretHash`), and NEVER present in logs, audit records or the cognitive
context (the credentials discipline of `CONTRACT-FREEZE-E001.md` §1). An absent or
invalid secret ⇒ NO activation (no false activation — the E-CE14 pattern applied to
devices).

### F-N04 — No implicit scope expansion across surfaces (refines F-02/F-05)
Moving from a channel surface (Tranche E) to a device surface, or from device A to
device B, NEVER expands grants implicitly: authority is always the intersection of the
EXISTING ceilings (`intersectPresenceAuthority`), and a subscription, a grant or a scope
does NOT transfer implicitly between surfaces (the E-N05 discipline applied to devices).

---

## 8. Mandatory acceptance criteria (binding)

The implementation is ACCEPTED only against the mandatory counterexamples F-CE-01..F-CE-18
and the central witness F-INT-W1 below (F-CE-01..F-CE-12 + F-INT-W1 keep their approved
framing UNCHANGED; F-CE-13..F-CE-18 are added by the V02 refinement). Each MUST be a REAL witness (gateway, pairing
store, grants store, event log, wake ledger, objective runtime, OrdisIntegration and the
durable primitives are real). Deterministic model-provider and platform-API DOUBLES are
allowed, but a doubled surface MUST NOT be presented as real-device or real-platform
validation (`transport_doubles: DISCLOSE`; `synthetic_success_evidence: FORBIDDEN`).

| ID | Mandatory counterexample |
|---|---|
| F-CE-01 | a device registers and declares a capability it has NO grant for: invocation REFUSED (registration alone confers nothing) |
| F-CE-02 | a revoked device attempts a governed operation (including with a previously valid secret): REFUSED, terminal |
| F-CE-03 | a device event forges its origin (`principalId` / `deviceId` / trust in caller text): claims IGNORED — origin runtime-stamped, trust stays `paired_device` |
| F-CE-04 | an ambient wake emits a proposal without an authorized decision: NO launch (only an authorized ACT reaches `launch_reserved`) |
| F-CE-05 | a device event chain exceeds `PRESENCE_MAX_CAUSALITY_DEPTH`: event DROPPED fail-closed, never silently truncated |
| F-CE-06 | a retransmitted device event (same `dedupKey`): deduplicated — no second wake, no second mission |
| F-CE-07 | device A calls a tool on device B with NO grant intersection: REFUSED |
| F-CE-08 | a device calls a method UNMAPPED in `SCOPE_FOR_METHOD`: REFUSED (`"*"` fail-closed) |
| F-CE-09 | a pairing or grant is revoked after receipt but before execution: REFUSED at execution (no stale authority) |
| F-CE-10 | a crash between wake persistence and the governed turn: conservative recovery — operator-visible intervention, NEVER automatic resume, NEVER blind replay |
| F-CE-11 | the development opt-in is disabled after persistence: no downgrade; behaviour bit-identical to baseline |
| F-CE-12 | a second device/principal attempts to access the first device's context, grants or missions: REFUSED (isolation before data acquisition — the D-N12 discipline) |
| F-CE-13 | device A declares the identity or the tools of device B: REFUSED |
| F-CE-14 | a grant is present on the target but the source principal is unauthorized: ZERO dispatch |
| F-CE-15 | two devices emit events with the same event identifier: NO contamination |
| F-CE-16 | persistence failure during pairing or revocation: NO false authority |
| F-CE-17 | a revoked device with an OPEN WebSocket: NO new operation |
| F-CE-18 | a non-idempotent tool without durable guarantees: REFUSED, no legacy bypass |

*Questi non sono nuovi sottosistemi: sono verifiche delle proprietà che Tranche F dichiara già di voler garantire.*

**F-INT-W1 — central witness.** A device joins under governed authority and exercises
ambient presence over the EXISTING Presence Plane: (1) the host issues a one-time pairing
code; the device redeems it and becomes a `PairedDevice` with host-assigned scopes
(secret hashed at rest); (2) the device registers through the existing `registerDevice`
seam and declares capabilities — each a NAMED scope checked against `SCOPE_FOR_METHOD`
and its grants; (3) the device emits an ambient event that lands in the event log with
`origin.kind = "device"`, trust `paired_device`, runtime-stamped `deviceId`, and a
`dedupKey`; a retransmission is deduplicated; (4) the event enters the wake ledger: the
evaluation emits a PROPOSAL, the Control Decision Gate commits an AUTHORIZED decision,
and only the authorized ACT reserves a launch into governed execution — the proposal
alone launches NOTHING; (5) the device invokes a tool on a SECOND device through the host
`callDevice` seam with a non-empty scope/grant intersection, audited; (6) from a second
surface the operator supervises the SAME mission state (the exhaustive `SupervisionSource`
enumeration) — no second context, no duplication; (7) the operator revokes the device:
every pending and subsequent operation REFUSES (terminal, durable); (8) a second device
without grants attempts the same operations and is REFUSED at every step. After a restart,
identities, dedup, scopes and revocations keep their guarantees.

---

## Integration record (Version 02)

This Version 02 integrates the five binding refinements of the verdict
`F001_TRANCHE_F_FORMALIZATION: SPEC_DIRECTION_ACCEPTED, CONTRACT_REFINEMENT_REQUIRED`
(delta DOCUMENTATION_ONLY; Tranche A–E remain ACCEPTED_FROZEN;
`implementation: BLOCKED_PENDING_CONTRACT_FREEZE` unchanged; next deliverable
`F001_CONTRACT_REFINEMENT_V02`). Mapping F-S0x → section:

| Refinement | Integrated in |
|---|---|
| F-S01_AUTHENTICATED_DEVICE_IDENTITY | §2 F-01 (identity from the authenticated pairing ONLY; blocked baseline surfaces `gateway.ts:4003–4031` + `gateway.ts:2728–2733`) |
| F-S02_TYPED_CAPABILITY_AND_TARGET_AUTHORITY | §2 F-02 (TYPED resolution; intersection-language correction; no-bypass clauses) + F-05 (seven-element A→B contract) |
| F-S03_AMBIENT_EVENT_PROVENANCE | §2 F-03 (`eventId`/`dedupKey` bound to the authenticated device identity + the occurrence; runtime causality; emitter ≠ watch owner) |
| F-S04_DURABLE_PAIRING_AND_REVOCATION | §2 F-06 (pairing.ts facts; frozen failure properties; localized hardening AUTHORIZED; a second `PairingStore` FORBIDDEN) |
| F-S05_EFFECT_DURABILITY_AND_NON_DOWNGRADE | §0.9 (opt-OFF table) + §2 F-04 (Tranche B Durable Kernel; ledger delimited; no new `OutboundKind`; conservative refusal) |
| F-CE-13..F-CE-18 | §8 (discriminant counterexamples; F-CE-01..F-CE-12 + F-INT-W1 framing UNCHANGED) |