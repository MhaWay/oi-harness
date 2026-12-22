# CONTRACT FREEZE — SPEC-D001 Persistent Main Brain (Tranche D / D-001)

**Freeze authority:** the external gate **REV-D-001-02** (`verdict:
SPEC_ACCEPTED_FROZEN_WITH_NORMATIVE_CLARIFICATIONS`; `contract_freeze:
required: true`; `implementation: authorized: true, prerequisite:
CONTRACT_FREEZE`; `next_review: REV-D-001-03`).
**Spec baseline:** commit `59d1c28` (`SPEC-D001.md` rev01 +
`REUSE-AUDIT-D001.md` rev01, `ACCEPTED_FROZEN`; remaining_spec_blockers: 0;
additional_spec_revision_required: false).
**Tranche C baseline:** `e6e966a` (`ACCEPTED_FROZEN`; regression
**583/579/4 REQUIRED** — the 4 environmental failures stay documented by
name in the technical register; they are NOT deleted).
**Role:** Host Agent = Technical Lead / `integration_owner` — contract
freeze, ownership of the shared contracts file, controlled integration,
final responsibility. The external authority = `acceptance_authority`.
This document freezes the interfaces that connect the work areas so the
implementation subagents (S-A/S-B/S-C/S-D) can build **compatible**
components without interpreting the shared invariants on their own
(the external authority REV-D-001-02 §3: "Il freeze deve specificare schema, ownership, fonte
autorevole, transizioni consentite, persistenza, recovery e condizioni di
refusal. La creazione di nuovi contratti non autorizza la creazione di nuovi
sottosistemi.").

---

## 1. Frozen shared contracts

**Location:** `packages/core/src/ordis-contracts.ts` — owned by the LEAD.
Subagents import from `@o-harness/core` and **NEVER modify** this file
(changes go through the lead). Style mirrors `b003-contracts.ts` /
`presence-contracts.ts`: pure types + pure validation helpers, no side
effects. Node `--experimental-strip-types`: **NO enums, NO namespaces, NO
constructor parameter properties.**

| # | Contract | Responsibility | Spec / clarification ref | Primary area | Reuse mapping |
|---|----------|----------------|--------------------------|--------------|---------------|
| 1 | `AssistantIdentity` | persistent identity of Ordis | D-01a; D-N12 | S-A | SessionsStore kind `core` (sessions.ts:152) |
| 2 | `PrincipalContextBinding` | conversational + operational isolation per principal | D-01b; D-N12 | S-A | AuthCtx (host-derived); grants |
| 3 | `GovernedAgentBinding` | agent ↔ owner ↔ session ↔ policy | D-01b/c; D-N12 | S-A/S-B | AgentRuntime identity + Minion.sessionId (REUSE_AS_IS) |
| 4 | `DelegationAdmission` | durable + idempotent admission; launch ownership | D-04a/b; **D-N09** | S-B | MissionLaunchReservation.missionId; WakeState + launchUncertain (EI-8); B-003 journal = authoritative |
| 5 | `MissionReference` | authoritative reference to the mission | D-04a; D-01d | S-B | MissionLaunchReservation + journal missionId |
| 6 | `CollaborationMessage` | structured bidirectional communication | D-03a; **D-N11** | S-C | EXISTING event log + frozen causality helpers (NO broker) |
| 7 | `CollaborationBounds` | budget, iterations, stagnation | D-03a.2; D-N11/D-N13 | S-C | ResourceReservation + mission envelope (BI-9/10; PO-5/9) |
| 8 | `MissionSubscription` | scoped, revocable, durable, accounted | D-03b; **D-N09/D-N12** | S-C | ScheduledOccurrence delivery pattern (TS-8); jsonfile |
| 9 | `NotificationDelivery` | delivery evidence + states | D-05b/c; **D-N09** | S-C | OccurrenceDeliveryState precedent; event-log dedup gate |
| 10 | `ChannelIdentityBinding` | verified channel identity ↔ OI principal | D-06; D-N04/D-N12 | S-C | pairing/grants; frozen trust mapping |
| 11 | `ChannelAdapterContract` | multichannel predisposition (types only) | D-06; D-06a | S-C | plugins/device-local precedent; PresenceEventSourceKind |
| 12 | `SupervisionResult` | state, result, uncertainty (read-only) | D-02; OQ-2 | S-A | contributions vocabulary; verified-effects registry |

**Existing primitives REUSED (never replaced, never bypassed):**
`MissionLaunchReservation` (wake→mission association, stable missionId);
`WakeRecord`/`WakeState` (lifecycle + `launchUncertain` EI-8(c));
`ResourceReservation` + `ResourceReservationDimensions` (BI-9 conservative
protocol; BI-10 envelope, slots ≠ refund); `PresenceAuthorityBinding` +
`intersectPresenceAuthority` (AU-5 — the principal is derived from the
runtime, NEVER a caller-supplied string; NO second IAM);
`PersistentObjective`/`ObjectiveContribution` + the canonical
verified-effects registry (PO-7..PO-11; FCL-03); `ScheduledOccurrence` +
`OccurrenceDeliveryState` (TS-5/6/8/9 — three durable stages, idempotent
re-delivery with the SAME event identity); `PresenceEvent` + provenance/
causality helpers (EI-1..EI-14); `SessionsStore` (kinds chat/dot/**core**);
`AgentRuntime` (LIFECYCLE only — the unmanaged `#run` loop is LEGACY ONLY,
SPEC D-N07); the B-003 mission journal (format FROZEN); the event log
(dedup gate; TERMINAL close FCL-04); the wake ledger; `jsonfile` (atomic
writes); grants/pairing; `audit.ts`.

**Pure helpers already frozen (reuse, do not reimplement):**
`trustForSourceKind`, `derivePresenceEventOrigin` (EI-1/EI-11),
`derivePresenceEventIdentities` (EI-12), `stampPresenceEventCausality`
(EI-13/EI-14, over-depth fail-closed, cap `PRESENCE_MAX_CAUSALITY_DEPTH = 8`),
`validateWakeTransition` (EI-7), `intersectPresenceAuthority` (AU-5),
`validatePresenceEvent`, `validateScheduledOccurrence` (TS-8).

**Pure helpers NEW in `ordis-contracts.ts` (lead-owned; validators only):**
`validateDelegationAdmissionTransition`, `validateCollaborationMessage`,
`validateCollaborationBounds`, `validateSubscriptionTransition`,
`validateNotificationDeliveryTransition`, `validateChannelIdentityBinding`,
`validateSupervisionScope` — all pure, all fail-closed, no side effects.


---

## 2. Normative contract details

For each contract: **schema** (frozen field names; `schemaVersion`
discriminates), **authoritative source**, **allowed transitions**,
**persistence**, **recovery**, **refusal conditions**. the external authority §3: names are
indicative and may be adapted to repository conventions; the SEMANTICS
below are frozen. "Possession of an identifier authorizes NOTHING"
(SPEC D-01d) applies to every contract.

### 2.1 `AssistantIdentity` (S-A)

- **Schema:** `{ schemaVersion: "ordis-assistant-identity-v1"; assistantId: string; coreSessionId: string; createdAt: number; updatedAt: number }`.
- **Authoritative source:** the jsonfile store under the gateway data dir
  (host-derived). `coreSessionId` MUST reference an existing `SessionsStore`
  session of kind `core`.
- **Transitions:** immutable after creation (only `updatedAt` moves;
  retitling goes through the existing sessions surface).
- **Persistence:** jsonfile atomic write (tmp + fsync + rename).
- **Recovery:** loaded at gateway start. Absent ⇒ the governed delegation
  path FAILS CLOSED (never auto-created from a caller string). Corrupt ⇒
  refusal + audit.
- **Refusal:** any `assistantId` not matching the persisted record ⇒
  refuse. Logical singleton: ONE identity per gateway instance; per-
  principal isolation lives in `PrincipalContextBinding` (§2.2).

### 2.2 `PrincipalContextBinding` (S-A)

- **Schema:** `{ schemaVersion: "principal-context-binding-v1"; bindingId: string; assistantId: string; principalId: string; coreSessionId: string; scopedSurfaces: readonly string[]; createdAt: number; updatedAt: number }`.
  `principalId` is **host-derived from the runtime AuthCtx — NEVER a
  caller-supplied string** (the AU-4..AU-6 discipline of
  `PresenceAuthorityBinding` extends here). `scopedSurfaces` enumerates the
  isolated surfaces: `conversation | memory | missions | events | results |
  broadcasts | cli | gui` (D-N12: isolation applies BEFORE data acquisition
  for the model context — not only final-response filtering).
- **Authoritative source:** gateway AuthCtx resolution + jsonfile store.
- **Transitions:** bound → revoked (host action only; revocation is
  immediate for future deliveries — §2.9).
- **Persistence / recovery:** jsonfile atomic; survives restarts; an
  orphaned binding (principal no longer resolvable) ⇒ its context is
  INACCESSIBLE (fail closed), never silently re-bound.
- **Refusal:** a principal without a binding ⇒ refuse governed operations;
  cross-principal data acquisition ⇒ refuse (D-CE-4).

### 2.3 `GovernedAgentBinding` (S-A store; S-B lifecycle hooks)

- **Schema:** `{ schemaVersion: "governed-agent-binding-v1"; agentId: string; ownerPrincipalId: string; sessionId: string; policy: { objectiveId?: string; governed: true }; missionRefs: readonly string[]; state: "bound" | "delegating" | "terminal"; terminalState?: "done" | "error" | "killed" | "cancelled_confirmed"; createdAt: number; updatedAt: number }`.
- **Authoritative source:** jsonfile store; `agentId`/`sessionId` REUSE the
  AgentRuntime identity + Minion session (REUSE_AS_IS); the binding adds
  OWNER + POLICY + governed state.
- **Transitions:** `bound → delegating → terminal` (terminal states derived
  from EVIDENCE — journal/contributions — never from a request alone,
  D-05a).
- **Persistence / recovery:** governed agents recover per the
  `DelegationAdmission` state machine (§2.4) — the legacy `AgentRuntime
  load()` semantics (running→error; re-queue; lenient `#depsMet`) are NOT
  adopted for governed agents (SPEC D-S05 / audit R-5).
- **Refusal:** a model-provided `agentId` MAY SELECT an entity but NEVER
  authorizes access (D-N12); access requires owner-scope verification
  (D-01d). Unbound agent in governed mode ⇒ refuse.

### 2.4 `DelegationAdmission` (S-B) — the D-N09 core

- **Schema:** `{ schemaVersion: "delegation-admission-v1"; admissionId: string; idempotencyKey: string; principalId: string; assistantId: string; missionId: string; wakeId?: string; state: DelegationAdmissionState; budgetReservationId?: string; missionRef: MissionReference; launchClaimedAt?: number; journalObservedAt?: number; refusalReason?: string; createdAt: number; updatedAt: number; revision: number }` with
  `DelegationAdmissionState = "REQUESTED" | "ACCEPTED_NOT_STARTED" | "LAUNCH_CLAIMED" | "MISSION_OPENED" | "RESOLVED" | "UNRESOLVED"`
  (the external authority §2 D-N09 names are ILLUSTRATIVE; the mapping onto existing
  vocabulary: `ACCEPTED_NOT_STARTED` carries the persisted binding + budget
  + reference — reusing `ResourceReservation` + `MissionLaunchReservation`;
  `LAUNCH_CLAIMED` = exclusive ownership persisted BEFORE start — reusing
  the presence-gateway claim discipline; `MISSION_OPENED` = the B-003
  journal record exists — THE journal is the authoritative source;
  `UNRESOLVED` = the `WakeRecord.launchUncertain` (EI-8(c)) pattern).
- **Authoritative source:** the admission record (jsonfile) for
  REQUESTED/ACCEPTED_NOT_STARTED/LAUNCH_CLAIMED; **the B-003 journal for
  MISSION_OPENED/RESOLVED** — the accepted-vs-uncertain distinction is
  represented by PERSISTED EVIDENCE, NEVER deduced from the absence of a
  journal (D-N09).
- **Allowed transitions (frozen):** `REQUESTED → ACCEPTED_NOT_STARTED`
  (after authority/budget/objective verification + reference persistence);
  `ACCEPTED_NOT_STARTED → LAUNCH_CLAIMED` (exclusive ownership persisted
  BEFORE execution start); `LAUNCH_CLAIMED → MISSION_OPENED` (journal open
  OBSERVED); `MISSION_OPENED → RESOLVED` (verified outcome);
  any pre-`RESOLVED` → `UNRESOLVED` (crash / indeterminate ⇒ recovery /
  intervention). `revision` is monotonic (no re-credit, PO-9 discipline).
- **Idempotency (D-N09 frozen):** the admission carries an idempotent
  identity (`idempotencyKey`) **bound to the authenticated principal**. A
  retransmission after the reference was persisted (client never received
  the response) returns the SAME admission/mission — it NEVER generates a
  second Minion or a new mission.
- **Persistence:** jsonfile atomic; the mission reference exists BEFORE any
  execution (D-04a); fire-and-forget (`void promise`) is NOT admission
  (D-N08).
- **Recovery:** the SPEC §2.5a table applies — accepted-never-started with
  evidence ⇒ fresh admission according to policy; opened/interrupted ⇒
  authoritative observation, NO automatic resume; uncertain launch ⇒
  intervention (EI-8(c)), NEVER re-fired; indeterminate predecessor ⇒
  dependent work BLOCKED.
- **Refusal:** unauthenticated / unidentifiable request ⇒ no admission is
  persisted; budget refusal at admission ⇒ the admission records the
  refusal (fail closed; ZERO execution); crash BEFORE the admission record
  is durable ⇒ the delegation NEVER happened (explicit retry only).

### 2.5 `MissionReference` (S-B)

- **Schema:** `{ schemaVersion: "mission-reference-v1"; missionId: string; admissionId: string; ownerPrincipalId: string; objectiveId?: string; state: DelegationAdmissionState; journalRef?: string; createdAt: number; updatedAt: number }`.
- **Authoritative source:** the admission record + the journal; returned to
  the caller BEFORE execution completes (D-CE-2).
- **Transitions:** mirror the admission state (read-through, never
  divergent).
- **Persistence / recovery:** recoverable from the durable record after a
  crash before return (adoption BY VALUE — EI-8(b)); NO duplicate execution.
- **Refusal:** possession of a `missionId` authorizes NOTHING — every read
  or mutation through a reference verifies the effective scope against
  `ownerPrincipalId` (D-01d; D-CE-3/D-CE-4).

### 2.6 `CollaborationMessage` (S-C) — rides the EXISTING event log

- **Schema:** `{ schemaVersion: "collaboration-message-v1"; eventId: string; intent: CollaborationIntent; sender: CollaborationParty; recipient: CollaborationParty; missionRef: { missionId: string; admissionId?: string }; evidenceRefs?: readonly string[]; content: string; createdAt: number }` with
  `CollaborationIntent = "PROPOSAL" | "COUNTERPROPOSAL" | "QUESTION" | "EVIDENCE" | "DIRECTIVE" | "REVIEW" | "ACCEPTANCE" | "STATUS" | "BLOCKER" | "HANDOFF" | "CANCELLATION"`
  (the authority-authorized vocabulary, D-N11: cognitive = PROPOSAL/
  COUNTERPROPOSAL/QUESTION/EVIDENCE; coordination = DIRECTIVE/REVIEW/
  ACCEPTANCE/STATUS; operational continuity = BLOCKER/HANDOFF/CANCELLATION),
  `CollaborationParty = { kind: "assistant" | "agent"; id: string }`
  (host-derived identities only).
- **Authoritative source:** the EXISTING event log — the message is an
  event with the frozen identity/causality discipline
  (`derivePresenceEventIdentities`, `stampPresenceEventCausality`; depth
  cap fail-closed). **NO independent message broker** (FORBIDDEN).
- **Transitions:** intents flow bidirectionally within the mission scope;
  every message is deduplicated by canonical event identity (event-log
  dedup gate).
- **Persistence:** the event log (durable; TERMINAL-close discipline FCL-04).
- **Recovery:** after a runtime interruption, RECEIVING a response NEVER
  becomes an automatic resume of the interrupted mission (D-N11 frozen);
  recovery follows §2.4.
- **Refusal:** `content` is UNPRIVILEGED DATA even from an internal agent
  (D-N11): a DIRECTIVE is NOT a grant (authority = AU-5 intersection only);
  an agent ACCEPTANCE NEVER substitutes a B-003 verification (FCL-03
  canonical correlation preserved); a REVIEW never auto-authorizes a new
  effect; messages with unbound sender/recipient or an out-of-scope
  missionRef ⇒ refuse.

### 2.7 `CollaborationBounds` (S-C)

- **Schema:** `{ schemaVersion: "collaboration-bounds-v1"; boundsId: string; objectiveId?: string; missionId?: string; budgetReservationId: string; maxIterations: number; maxMessages: number; stagnationThreshold: number; dedupKeys: readonly string[]; terminationConditions: readonly string[]; createdAt: number; updatedAt: number }`.
- **Authoritative source:** the existing envelope/reservation machinery —
  collaboration activity is ACCOUNTED through `ResourceReservation` + the
  mission envelope (D-N13: re-evaluations, revisions, retries and new
  wakes are ALL included).
- **Transitions:** open → stagnation-terminated / limit-terminated /
  cancelled (terminal states recorded, never re-opened).
- **Persistence:** jsonfile; the bound envelope is compatible with the
  RESIDUAL aggregate budget — new budget is NEVER obtainable by creating a
  Minion, switching sessions or restarting Ordis (D-N13; aggregate
  accounting monotonic PO-5/PO-9).
- **Refusal:** iteration/message limit exceeded ⇒ termination;
  stagnation (no canonical progress within `stagnationThreshold`) ⇒
  bounded termination; accounting refusal ⇒ no further collaboration
  inference (fail closed). NO perpetual dialogue (D-N11).

### 2.8 `MissionSubscription` (S-C)

- **Schema:** `{ schemaVersion: "mission-subscription-v1"; subscriptionId: string; principalId: string; scope: { objectiveId?: string; missionId?: string }; triggerStates: readonly string[]; deliveryState: "active" | "delivered" | "revoked" | "uncertain"; authorityCheckRequired: true; revokedAt?: number; createdAt: number; updatedAt: number }`.
  (`triggerStates` reuse the wake/objective vocabulary;
  `deliveryState` mirrors the `OccurrenceDeliveryState` pattern.)
- **Authoritative source:** jsonfile store (existing stores; NO new
  subsystem); `principalId` host-derived.
- **Transitions:** `active → delivered` (on a verified terminal trigger +
  successful delivery §2.9); `active → revoked` (host action);
  `active/revoked → uncertain` (delivery evidence incomplete — §2.9).
- **Persistence / recovery:** subscriptions survive restarts (D-INT-W1
  step 6); recovery re-verifies the CURRENT authority before EVERY
  delivery (D-05c).
- **Refusal:** revoked ⇒ NEVER delivers; principal authority revoked ⇒
  the subscription suspends (fail closed); a subscription whose scope
  crosses principals ⇒ refuse.

### 2.9 `NotificationDelivery` (S-C)

- **Schema:** `{ schemaVersion: "notification-delivery-v1"; deliveryId: string; subscriptionId: string; missionId: string; state: NotificationDeliveryState; evidenceRefs?: readonly string[]; reservedAt?: number; sentAt?: number; ackAt?: number; createdAt: number; updatedAt: number }` with
  `NotificationDeliveryState = "event_received" | "delivery_reserved" | "sent" | "acknowledged" | "delivery_uncertain"`
  (the D-05b distinction frozen; `subscription` itself is §2.8).
- **Authoritative source:** the delivery record + transport evidence.
- **Transitions:** `event_received → delivery_reserved → sent →
  acknowledged`; any state → `delivery_uncertain` (evidence incomplete).
  **NO exactly-once claim** where the transport offers no deduplication or
  sufficient evidence (R-8 frozen): `acknowledged` REQUIRES an evidenceRef;
  `delivery_uncertain` ⇒ recovery/intervention, NEVER a blind resend.
- **Persistence / recovery:** jsonfile; the event-log dedup gate prevents
  duplicate outbound on restart where supported (D-CE-10).
- **Refusal:** delivery without a current authority check ⇒ refuse
  (D-05c); duplicate delivery without dedup evidence ⇒ refuse.

### 2.10 `ChannelIdentityBinding` (S-C — types + store; adapters = Tranche E)

- **Schema:** `{ schemaVersion: "channel-identity-binding-v1"; channelId: string; channelKind: string; principalId: string; bindingState: "verified" | "unverified" | "revoked"; verifiedAt?: number; createdAt: number; updatedAt: number }` with the FROZEN negative constraint: owner privileges are NEVER inferred from a phone number, a chat name or model output (D-06/D-N04). `channelKind` maps through the FROZEN trust helpers (`trustForSourceKind` / `derivePresenceEventOrigin`) — no new trust semantics.
- **Authoritative source:** pairing/grants verification flow (host-side);
  jsonfile store.
- **Transitions:** `unverified → verified` (explicit verification only);
  `verified → revoked` (host action; immediate for future deliveries).
- **Persistence / recovery:** survives restarts; revoked ⇒ context
  inaccessible (fail closed).
- **Refusal:** unverified channel identity ⇒ NO principal binding ⇒ refuse
  governed operations; group/public channels ⇒ scoped surfaces only
  (D-07: any leak of private context is an acceptance failure).

### 2.11 `ChannelAdapterContract` (S-C — TYPES ONLY in Tranche D)

- **Frozen shape (plugin contract):** normalized inbound (a channel event
  → an event-log-compatible shape with the frozen source-kind trust
  mapping); outbound (scoped replies/notifications via §2.9); capability
  declaration; per-channel owner opt-in REQUIRED; every action audited
  (audit.ts). Precedent: `plugins/device-local` (plugin-first).
- **Refusal:** an adapter that cannot map its source kind onto the frozen
  trust vocabulary ⇒ refuse to load; an adapter treating inbound content as
  privileged instructions ⇒ refuse (D-07).
- **NOTE (D-06a frozen):** Tranche D verifies the CONTRACT; REAL platform
  integration is Tranche E (`Tranche_E: BLOCKED_PENDING_D001_ACCEPTANCE`).
  Working Telegram/WhatsApp is NOT required for D-001 acceptance.

### 2.12 `SupervisionResult` (S-A)

- **Schema:** `{ schemaVersion: "supervision-result-v1"; subject: { kind: "agent" | "mission" | "objective"; id: string }; state: string; outcome?: "succeeded" | "failed" | "indeterminate" | "pending"; verifiedEffects?: readonly string[]; uncertainty?: string; source: "journal" | "ledger" | "objectives" | "contributions" | "admission"; observedAt: number; scopeVerified: true }`.
- **Authoritative source:** READ-ONLY projection over DURABLE state (the
  `source` enumeration is exhaustive) — NEVER from model memory (OQ-2:
  scoped authoritative reads; mutative commands are the separate governed
  surface §2.4/§2.5).
- **Transitions:** none (read-only; `scopeVerified` is a frozen `true`).
- **Refusal:** unscoped caller ⇒ refuse; possession of an identifier
  alone ⇒ refuse (D-01d); uncertainty is REPORTED, never smoothed
  (`indeterminate`/`uncertain` are first-class outcomes —
  `synthetic_success_evidence: FORBIDDEN`).

---

## 3. the external authority normative clarifications applied in this freeze (D-N09..D-N13 —
implementative recezioni of REV-D-001-02 §2; NOT new findings)

1. **D-N09 DURABLE_ADMISSION_AND_LAUNCH_OWNERSHIP:** accepted-but-not-
   started vs uncertain launch = PERSISTED EVIDENCE (§2.4); idempotent
   admission identity bound to the authenticated principal (§2.4); the
   mission reference is returned BEFORE execution (§2.4/§2.5).
2. **D-N10 RESOURCE_AWARE_RESPONSIVENESS:** resource isolation per the SPEC
   §2.4c table (sessions independent per core/Minion; shared provider
   endpoint; independent context per inference; concurrency limited +
   accounted; interactive requests prioritized; status/cancellation
   provider-independent; individual + aggregate budgets). The configurable
   limits are frozen in §8. The responsiveness witness distinguishes a
   CONCURRENT provider from a SERIAL one: under a serial provider Ordis
   stays accessible, shows state, receives commands — and NEVER promises
   impossible simultaneous cognitive responses. Concurrency management
   NEVER bypasses the mutative claim for an objective already frozen in
   C-001.
3. **D-N11 COLLABORATION_WITHOUT_AUTHORITY_EXPANSION:** the intent
   vocabulary (§2.6) distinguishes cognitive meaning from operational
   authority; a DIRECTIVE is NOT a grant; a REVIEW never auto-authorizes a
   new effect; an agent ACCEPTANCE never substitutes a B-003 verification;
   a Minion may await a response during an active mission WITHOUT
   continuous inference consumption; after a runtime interruption, receiving
   a response NEVER becomes an automatic resume (§2.6).
4. **D-N12 PERSISTED_ISOLATION_AND_NON_DOWNGRADE:** opt-in OFF preserves
   the previous behaviour for ACTUALLY legacy work — it NEVER authorizes
   degrading persisted governed entities (Minions, missions, subscriptions,
   conversations, Tranche D references). Per-principal isolation applies
   BEFORE model-context data acquisition (memory, events, results,
   broadcasts, CLI, GUI). Authority bindings are host-derived + persisted;
   a model-provided identifier may SELECT an entity but NEVER authorizes
   access (§2.1..§2.3).
5. **D-N13 SHARED_ACCOUNTING_AND_LIFECYCLE:** all collaboration-attributable
   cognitive activity is accounted (re-evaluations, revisions, retries,
   new wakes — §2.7); each child gets a limited envelope compatible with
   the residual aggregate budget; budget is NEVER obtainable by creating a
   Minion, switching sessions or restarting Ordis; the gateway lifecycle
   includes delegated work in its quiescence discipline (the existing
   pending-work guard + TERMINAL close FCL-04) — NO ownership handover
   while an old worker can still perform governed operations.

---

## 4. Work areas and write scopes (the external authority REV-D-001-02 §4 — the authorized
organization: lead + S-A/S-B/S-C/S-D)

| Area | Owns (write scopes) | Responsibilities | Acceptance evidence |
|---|---|---|---|
| **LEAD** | `packages/core/src/ordis-contracts.ts` (shared frozen contracts); gateway wiring/integration (additive blocks in `gateway.ts` / `presence-gateway.ts` seams); ALL git commits/pushes | contract freeze ownership, shared-file ownership, final integration | integrated diff review; full-suite validation |
| **S-A — Identity & Supervision** | NEW `packages/gateway/src/ordis-identity.ts` (AssistantIdentity + PrincipalContextBinding + GovernedAgentBinding stores); NEW `packages/gateway/src/ordis-supervision.ts` (SupervisionResult read API); NEW tests | bindings, isolation, supervision API, results access, CLI/GUI-facing API surface (wired by the lead) | D-CE-3, D-CE-4, D-INT-2 |
| **S-B — Governed Delegation** | NEW `packages/gateway/src/ordis-delegation.ts` (DelegationAdmission + MissionReference + the additive admission/execution seam + queue adaptation + worker execution via the governed launch + accounting integration + cancellation + lifecycle); NEW tests | durable non-blocking delegation; governed execution; D-N09 state machine; D-N10 saturation discipline | D-CE-1, D-CE-2, D-CE-6..D-CE-8, D-CE-11, D-INT-1 |
| **S-C — Collaboration & Presence** | NEW `packages/gateway/src/ordis-collaboration.ts` (CollaborationMessage on the event log + CollaborationBounds + MissionSubscription + NotificationDelivery); NEW `packages/gateway/src/ordis-channels.ts` (ChannelIdentityBinding + ChannelAdapterContract types); NEW tests | bidirectional protocol, subscriptions, notifications, recovery semantics, channel contracts (types only) | D-CE-5, D-CE-9, D-CE-10, D-INT-4 |
| **S-D — Independent Validation** | NEW test files ONLY (`packages/gateway/test/ordis-*.test.ts`, `packages/core/test/ordis-*.test.ts` as needed) | the D-CE-1..12 counterexamples, D-INT series, the D-INT-W1 real-runtime witness (§6), fault injection, bypass hunting | the independent validation report |

Rules: subagents implement ONLY their owned files; they NEVER modify
lead-owned or other-area files; they NEVER git commit/push; any needed
contract change is REQUESTED to the lead (who alone edits
`ordis-contracts.ts`). The slices are logical dependencies; parallelization
is authorized (the external authority §4) with the lead integrating.

---

## 5. Validation gates

| Gate | Requirement |
|------|-------------|
| Tranche C regression | **583/579/4** PRESERVE (the 4 environmental failures disclosed by name; documented in the register; NOT deleted) |
| D-INT series | REQUIRED (D-INT-1..7 per SPEC rev01 §3.1) |
| D-CE-1..12 | REQUIRED — all twelve mandatory counterexamples (SPEC rev01 §3.2) |
| D-INT-W1 | REQUIRED — the real-runtime central witness (§6 below) |
| Independent validation | REQUIRED (S-D) + **bypass hunting REQUIRED** |
| Test skips | `conditional_test_skips: FORBIDDEN`; `synthetic_success_evidence: FORBIDDEN` |
| Acceptance authority | the external authority (REV-D-001-03 on this freeze; implementation reviews per gate) |

---

## 6. The D-INT-W1 real-runtime witness flow (frozen — REV-D-001-02 §5)

The witness exercises the REAL runtime — NOT a manual composition of
primitives (provider and transport may be controlled for tests):

1. An authenticated principal interacts with Ordis.
2. Ordis delegates a governed mission and returns the durable reference
   BEFORE completion.
3. The Minion executes through ChatRuntime + ExecutionAdapter +
   DurableKernel.
4. Ordis continues answering user requests during the delegated work.
5. Ordis and the Minion exchange proposal, objection, revision and evidence
   through the REAL protocol.
6. A restart preserves identity, references, operational state and
   subscriptions — WITHOUT automatic resume.
7. An authoritative outcome produces a scoped notification WITHOUT
   unjustified duplications.
8. A second principal attempts to access or control the mission and is
   REFUSED.

---

## 7. Deployment rules

1. Subagents implement ONLY their owned files (write scopes above); they
   NEVER modify lead-owned or other-area files, and NEVER git
   commit/push.
2. Subagents import the frozen contracts from `@o-harness/core`; any needed
   contract change is REQUESTED to the lead (who alone edits
   `ordis-contracts.ts`).
3. Every component lands BEHIND the opt-in; with opt-in OFF the behaviour is
   bit-identical to `e6e966a` for actually legacy work — and persisted
   governed entities are NEVER degraded (D-N12).
4. The lead integrates (gateway wiring), validates the full suite (583
   baseline + D-INT + D-CE), reviews the diff, and reports DELTA to the external authority per
   gate.
5. The external authority is the reference; the user (Manu) is not required for operational
   confirmations (`user_input_required: false`).
6. New contracts NEVER authorize new subsystems; `new_subsystems:
   FORBIDDEN`; `new_dependencies: FORBIDDEN`; NO second AgentRuntime; NO
   second execution kernel; NO independent message broker; NO implicit
   authority delegation; NO continuous inference.

---

## 8. Configurable bounds (D-N10 — frozen defaults, configurable overrides)

Reusing the `DEFAULT_BOUNDS_LIMITS` pattern of C-001 (concurrencySlots
headroom per rig):

| Bound | Default | Discipline |
|---|---|---|
| `waitLimitMs` (delegated admission wait) | 30000 | bounded; saturation ⇒ refusal, never a silent drop |
| `concurrencyLimit` (governed concurrent inferences) | 4 | the existing C-001 slots discipline; NEVER promises simultaneous inference under a serial provider |
| `admissionLimit` (pending governed delegations per principal) | 16 | aggregate accounting monotonic; per-child envelope compatible with the residual budget |
| `collaboration.maxIterations` | 8 | per CollaborationBounds |
| `collaboration.maxMessages` | 24 | per CollaborationBounds |
| `collaboration.stagnationThreshold` | 3 | no canonical progress ⇒ bounded termination |

All bounds are configurable (deployment config) and ACCOUNTED; a bound
exceeded ⇒ refusal with an audited reason (fail closed). The values above
are the frozen defaults for the first implementation slice; the external authority may adjust
them at REV-D-001-03+ without reopening the spec.

*This document freezes the D-001 interfaces. Review: REV-D-001-03 (the external authority).
Implementation starts ONLY after the freeze acceptance
(`implementation: AUTHORIZED_AFTER_FREEZE`).*


---

## 9. Binding amendments acceptance record (the external authority REV-D-001-03 — RECEIVED by
the LEAD in the materialized contracts)

**Gate:** REV-D-001-03 (`verdict: CONTRACT_FREEZE_ACCEPTED_WITH_BINDING_
AMENDMENTS`; contract_freeze accepted: true; contracts_accepted: 12;
materialization: REQUIRED; implementation: AUTHORIZED; S-A/S-B/S-C/S-D
AUTHORIZED; lead_integration REQUIRED; shared_contract_ownership LEAD_ONLY;
additive_integration_seams AUTHORIZED; additional_design_review_required:
false; intermediate_review_required: false; next_deliverable:
D001_INTEGRATED_IMPLEMENTATION; next_review: REV-D-001-04).

The five binding amendments are RECEIVED in `packages/core/src/ordis-contracts.ts`
(LEAD-owned, exported from `@o-harness/core`), BEFORE any file distribution
to the subagents (REV-D-001-03 §2):

| Amendment | Where received |
|---|---|
| **CF-D01 IMMUTABLE_IDEMPOTENT_ADMISSION** | `DelegationAdmission`: `contentHash` of the NORMALIZED request content (`delegationContentHash`); `classifyAdmissionRetry` (same principal+key+content => same admission; different content => "conflict" REFUSE; different principal => "different-principal" no sharing); conserved originalTask/ownerRef/agentBindingRef/authorityCeiling/deadlineAt/reservedBudget; `validateReAdmission` (same missionId + current-authority revalidation + NO deadline/budget renewal); LAUNCH_CLAIMED requires durable `launchClaimedAt`; MISSION_OPENED requires the OBSERVED journal (`journalObservedAt`); claimed+absent journal => UNRESOLVED, no relaunch. |
| **CF-D02 PRINCIPAL_CONTEXT_ISOLATION** | `AssistantIdentity.coreSessionId` = identity ANCHOR only (NEVER the shared cognitive session); `PrincipalContextBinding`: per-principal `coreContextSessionId`, `ownerRef` (B-003 technical principal vs logical owner — C-001 distinction preserved), durable `revocation` record (state + revokedAt + revokedBy — a described transition is NOT sufficient). |
| **CF-D03 DURABLE_COLLABORATION_CONSUMPTION** | `CollaborationBounds`: persisted `consumed` counters (iterations/messages/consecutiveStagnation) + `state`/`terminationReason`; `advanceCollaborationCounters` (pure, monotonic — a restart NEVER resets; a new thread NEVER restores the aggregate budget); `CollaborationMessage`: runtime MUST resolve + verify sender/recipient/causality/evidenceRefs (formal validity alone NOT sufficient — the pure validator checks structure; the resolution hook lives in ordis-collaboration.ts, S-C). |
| **CF-D04 REVOCATION_AND_DELIVERY_CORRELATION** | `MissionSubscription`: state = active/delivered/revoked — the "uncertain" state REMOVED (revocation TERMINAL, `validateSubscriptionTransition`); durable `revocation` record required. `NotificationDelivery`: durable `deliveryId` correlated with subscriptionId + sourceEventId + destinationRef (stable across restarts AND retries); `acknowledged` REQUIRES `transportEvidence` correlated to sourceEventId/deliveryId (a string alone NOT sufficient — `validateNotificationDeliveryTransition`). |
| **CF-D05 RESOURCE_AWARE_PRIORITY** | `OrdisBoundsConfig` + `ORDIS_BOUNDS_DEFAULTS` (waitLimitMs 30000 — admission only, NEVER a deterministic status wait; concurrencyLimit 4; admissionLimit 16; interactiveSlotReserve 1 — the configurable interactive slot reserve, actually exercisable; collaboration 8/24/3); serial provider: status/supervision/cancellation stay accessible WITHOUT inference (runtime discipline, S-A/S-B). |

The twelve contracts are materialized with the pure validators
(`string | null` convention). the external authority REV-D-001-03 §3: the lead MAY modify
`agents.ts` and `chat.ts` through ADDITIVE seams when needed for the real
integration ("Non limitare il lavoro ai nuovi file ordis-* se ciò produce
componenti formalmente corrette ma scollegate dal runtime"). S-D starts
IMMEDIATELY after this materialization (§4 sequence step 1->2).

*Addendum received at the materialization commit (parent 9c0a558). This
addendum records the CF-D01..CF-D05 reception; the freeze itself remains
FROZEN (docs/CONTRACT-FREEZE-D001.md sections 1-8 unchanged).*


---

## 10. Addendum §10 — D001_INTEGRATED_IMPLEMENTATION (integration record)

**Date:** 2026-12-14 · **Gate:** REV-D-001-03 (CONTRACT_FREEZE_ACCEPTED_WITH_BINDING_AMENDMENTS) → D001_INTEGRATED_IMPLEMENTATION AUTHORIZED · **Lead:** lead (Ordis) · **production_cutover:** BLOCKED (dev-only opt-in; channel adapters outside the cognitive boundary = Tranche E)

### 10.1 Materialized artifacts (commit 8cfe974)
- `packages/core/src/ordis-contracts.ts` — the 12 frozen contracts + pure validators + `OrdisBoundsConfig` / `ORDIS_BOUNDS_DEFAULTS`; CF-D01..05 baked in (delegationContentHash via stableHash; classifyAdmissionRetry same/conflict/different-principal; validateDelegationAdmissionTransition with the 8 allowed edges; validateReAdmission; advanceCollaborationCounters; validateSubscriptionTransition with terminal revocation; validateNotificationDeliveryTransition with correlated transportEvidence; validateSupervisionScope). Exported from the core index.

### 10.2 Parallel implementation (subagents; lead-verified 166/166)
- **S-A** `ordis-identity.ts` (AssistantIdentityStore / PrincipalContextBindingStore / GovernedAgentBindingStore — sessions must pre-exist, ownerBindingCheck via assertActive, ceiling verification, mission refs) + `ordis-supervision.ts` (SupervisionProjection — SYNCHRONOUS scoped reads over durable state only, CF-D05; no inference path) — 32 tests.
- **S-B** `ordis-delegation.ts` (OrdisDelegation — frozen admission state machine, CF-D01 idempotency, re-admission mints successor admissionId with SAME missionId, bounded admission waits, shutdown discipline begin/complete/assertHandoverSafe, crash recovery with quarantine, refusal codes d001_*; admissionForMission resolves the CURRENT successor) — 31 tests.
- **S-C** `ordis-collaboration.ts` + `ordis-channels.ts` (CollaborationBoundsStore / MissionSubscriptionStore / NotificationDeliveryStore over the EXISTING PresenceEventLog — NO independent broker; CF-D03 identity port; absent identity ⇒ every post refuses; adapter load gate validateAdapterLoad + normalizeChannelInbound; ChannelIdentityBindingStore) — 30 tests.
- **S-D** `ordis-d-contracts.test.ts` (36, 100% real validators) + `ordis-d-counterexamples.test.ts` (28 — D-CE-1..12 REAL incl. the S-B sections RS-1..RS-5) + `ordis-d-witness.test.ts` (9 — D-INT-W1 frozen 8-step witness; steps 2/3/4 PENDING-INTEGRATION doubles at materialization) — 73 tests.

### 10.3 Vertical integration (LEAD-owned)
- **Additive seam in `presence-gateway.ts`** (FROZEN C-001 file — additive only, no frozen line touched): `runAdmissionLaunch` (derivePresenceAuthorityBinding → routeAct → MissionLaunchReservation → constructKernelForReservation → chat() WITH the per-invocation durableHook — the ONLY legal governed launch path, D-02b/D-02c; journalProbe UNKNOWN_NOT_ABSENT fails closed; MissionReservationRefusalError = definite reservation refusal, other chat failures = uncertain), `missionFoldProbe`, `missionEvidenceProbe` (read-only re-exports of the frozen #missionFold / #missionEvidence).
- **`ordis-integration.ts`** (assembly): host-driven identity bootstrap (creation ONLY while absent; corrupt/anchor-missing never auto-repaired); principal context (per-principal isolated kind-"core" session created host-side BEFORE bind; REVOKED terminal — never re-bound; orphaned = inaccessible); governed agent binding (independent worker session via the SessionsStore surface REUSE — the AgentRuntime spawn path is NOT used: its #run loop is LEGACY ONLY, D-02b/D-02c); OrdisDelegation wired to the REAL seam; CF-D03 identity port (resolveParty assistant/agent host-derived; resolveMission via admission registry; verifyEvidenceRef = "journal:<missionId>" with fold-known check; predecessorOutcome via the FROZEN deriveContributionOutcome — terminal ONLY when CLOSED + consistent); S-C stores + CollaborationMessageRuntime over the existing eventLog.
- **`gateway.ts` wiring (additive, A-3 discipline):** `ordisGoverned` opt-in (default OFF ⇒ nothing constructed ⇒ bit-identical); requires the governed presence plane; RPC surface `ordis.*` (bootstrap/delegate/status/list/getreference/cancel/confirmcancel/readmit/supervise/identity/subscribe/subscription.revoke/collab.post/notify.receive/notify.ack/lifecycle) UNMAPPED in SCOPE_FOR_METHOD ⇒ "*" fail-closed ⇒ ADMIN-ONLY (dev-only opt-in discipline; paired devices get NOTHING; no core change); host-derived principal (admin token → "admin"; paired device → deviceId — the AUTH-F02 derivation chat() uses; absent ⇒ refuse); delegation flow: ensurePrincipalContext → AU-5 ceiling (derivePresenceAuthority non-throwing; EMPTY ⇒ refuse) → agent binding → delegate → MissionReference BEFORE execution (D-04a).

### 10.4 Lead rulings (disclosed; NO contract changes)
1. **Wake ledger is WAKE-ONLY**: admission launches get NO ledger.markExecution — the LAUNCH_CLAIMED record (persisted BEFORE launch, S-B) carries the EI-7 durable-claim role; the B-003 journal (chat durableHook) is the AUTHORITATIVE execution record.
2. **Objective-bound admissions REFUSED at the seam** (PO-11 requires an authoritative proposedEffects binding which DelegationRequest does not carry — fail closed; the extension is a contract change via the external authority).
3. **C-F06 shutdown discipline stays with S-B** (beginShutdown blocks admissions; late writes after STOPPED skipped; the seam adds NO parallel shutdown state).
4. **No REJECTED state** (S-B deviation, accepted at integration): definite refusals from LAUNCH_CLAIMED ride UNRESOLVED + refusalReason.
5. **Re-admission** mints a successor admissionId with the SAME missionId (sidecars supersessions; superseded records do not count against admissionLimit).
6. **waitLimitMs** gates delegated-admission + interactive-cognitive waits only (CF-D05 bounds: 8/24/3 + 30000/4/16/1 defaults).
7. **aggregateCheck**: D-001 delegations are TASK-ONLY; an unbound launch has NO objective aggregate at admission (frozen wake-path discipline); the C-F01 per-inference accounting stays INSIDE the wired chat seam; the check confirms and never re-credits (monotonic).
8. **S-A judgment calls (a)-(d) accepted**: terminal done⇒succeeded on the ledger with evidence; killed/cancelled⇒failed with honest uncertainty; principal-context sessions kind "core" created host-side BEFORE bind; revoked not re-bindable.

### 10.5 Verification (full suite, foreground)
- **Baseline parity: 583 tests / 579 pass / 4 fail** — IDENTICAL to the pre-Tranche-D baseline; the 4 failures are env-only by name (atomicWrite rename semantics; process tool start pid+log; instance registry; voice defaults/persistence).
- **Ordis suite (12 files): 166/166 pass / 0 fail / 0 skipped** (S-A 32 + S-B 31 + S-C 30 + S-D 73).
- **Opt-OFF ⇒ bit-identical:** gateway constructs OrdisIntegration ONLY when `ordisGoverned === true` AND the governed presence plane is active; OFF ⇒ null ⇒ the legacy path is untouched.
- `.full.txt` updated to 92 files (80 baseline + 12 ordis); the 4 known hang files stay excluded.

### 10.6 Pending
- S-D follow-up: witness steps 2/3/4 + RS-1..RS-5 re-run against the REAL wiring (port doubles → real OrdisIntegration + real seam).
- REV-D-001-04 delivery request (next_review).


### 10.7 Addendum — S-D PHASE 2 (real-wiring re-validation) findings + lead dispositions

S-D re-ran D-INT-W1 steps 2/3/4 + RS-1..RS-5 against the REAL wiring (real OrdisIntegration + real PresenceGateway seam; chat bridge = controlled fake; the PATH real end-to-end: delegate → S-B admission → runAdmissionLaunch → routeAct → MissionLaunchReservation → real DurableKernel → chat WITH durableHook — requireFullDurableHook passes on the real kernel hook): **83/83 green** (36 contracts + 14 witness + 33 counterexamples). Three fail-closed findings reported (NOT papered over); lead dispositions:

- **F-1 (flow, fail-closed; DOCUMENTED — no code change):** on a fresh install the gateway constructs OrdisIntegration BEFORE the identity exists ⇒ the S-B seam is constructed WITHOUT assistantId ⇒ ordis.delegate on the SAME instance refuses d001_identity_absent; recovery = re-construction/restart (VERIFIED: the identity persists; delegate works after). Disposition: documented — lazy engine re-initialization was REJECTED because it risks resembling the FORBIDDEN "automatic_resume" pattern; the restart-recovery path is fail-closed and acceptable for the dev-only opt-in. Fresh-install operator procedure: ordis.bootstrap → restart → delegate.
- **F-2 (wrapper divergence; FIXED):** the auto-minted deterministic agentId (hash of principal+key+task) collided with the existing binding at bind() and refused BEFORE S-B's CF-D01 idempotency layer — a wrapper-layer divergence from the double-proved retransmission fidelity. Fix (lead, ordis-integration.ts): the wrapper now REUSES the existing binding when the auto-minted agentId is owned by the same principal and NON-terminal (same-key retransmission ⇒ SAME admission ⇒ NO second launch); otherwise it refuses with the SAME codes as the explicit-agentId path (d001_scope / d001_agent_terminal). CF-D01 fidelity is restored at the wrapper layer.
- **F-3 (minor leak; residual, DOCUMENTED):** delegate() creates the worker session BEFORE agentBindings.bind (the order S-A mandates — sessions must pre-exist); a bind-refusal path can leave an inert orphan "Ordis minion" session. The F-2 fix's reuse path removes the MAIN orphan source; the residual race (revocation between the context check and the bind) is documented — the orphan is inert (no binding references it). SessionsStore orphan cleanup is a host concern.

Post-fix verification: S-D updates the FINDING/collision tests to assert the FIXED behavior + re-runs its two files; the full suite + ordis suite are re-verified before the REV-D-001-04 delivery.
