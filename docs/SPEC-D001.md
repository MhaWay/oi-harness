# SPEC-D001 — Persistent Main Brain (Ordis) — Tranche D — REVISION 00

**Spec authority:** GPT gate **REV-C-001-12** (`verdict: ACCEPTED_FROZEN`;
`Tranche D: UNBLOCKED / specification: AUTHORIZED / implementation:
PENDING_SPEC_ACCEPTANCE`; `existing_primitives_reuse: REQUIRED`;
`user_proposal_issue_1: IN_SCOPE_FOR_DESIGN`).
**Baseline:** commit `e6e966a` (Tranche A/B/C `ACCEPTED_FROZEN`; full suite
583/579/4 — the 4 environmental failures remain documented in the technical
register; resolution + clean production-environment verification belong to
the production-readiness gate; they do NOT block Tranche D).
**Design contract:** `docs/SYSTEM_DESIGN.md` — UNCHANGED. This spec COMPOSES
the accepted tranches; it does not amend the contract.
**User proposal in scope:** OI-Harness Issue #1 "[USER PROPOSAL] Ordis
persistent Main Brain & multichannel agent supervision" (Emanuele, project
owner, 2026-12-09) — `IN_SCOPE_FOR_DESIGN`; its illustrative names and
delivery order are NON-binding (per the issue itself).
**Companion document:** `docs/REUSE-AUDIT-D001.md` rev00 (the REQUIRED reuse
audit — produced BEFORE any implementation).
**Review:** REV-D-001-01 PENDING. **Final project acceptance: NOT_YET_REACHED.**

---

## 0. Purpose, scope and permanent constraints

### 0.1 Purpose

Transform the components already accepted (Tranche A — Control Kernel &
Authority; Tranche B — Durable Mission Kernel; Tranche C — Presence Runtime)
into the central persistent cognitive system of OI: **Ordis**, the Persistent
Main Brain. From REV-C-001-12: "il lavoro non deve più concentrarsi sulla
costruzione delle fondamenta di Presence, ma sulla loro composizione nel
cervello persistente di OI."

### 0.2 GPT focus areas (REV-C-001-12 §4 — the seven normative requirements)

| # | Requirement (formalized) |
|---|---|
| D-F1 | Persistent assistant identity, DISTINCT from the individual conversational sessions |
| D-F2 | Main Brain ALWAYS RESPONSIVE while delegated missions execute |
| D-F3 | Supervision, coordination and BIDIRECTIONAL collaboration with the Minions |
| D-F4 | Cognitive and operational continuity across restarts and idle periods |
| D-F5 | Event-driven collaboration — NO continuous inference |
| D-F6 | FULL REUSE of the accepted authority, accounting, persistence and Presence guarantees |
| D-F7 | Predisposition of the contracts needed for the future multichannel integration |

### 0.3 Non-negotiable rules (carried — unchanged)

1. The A-005 three fundamental decisions hold: the SAME validated wire is
   sent verbatim; the validated authority boundary authorizes EVERY effect
   (including minion effects, channel-driven effects, delayed approvals and
   fallback transport); fail closed.
2. `automatic_resume: FORBIDDEN`; `blind_effect_replay: FORBIDDEN` (restart
   recovery adopts BY VALUE — EI-8 discipline).
3. `legacy_default: PRESERVE`: with the D opt-in OFF the behaviour is
   bit-identical to `e6e966a`. `development_only_opt_in: REQUIRED`.
4. `accepted_tranches_reopening without_demonstrated_regression: FORBIDDEN`.
5. `production_cutover: BLOCKED` (Tranche G). NO new dependencies and NO new
   subsystems without GPT authorization.
6. Inbound external content (channel messages, tool results, worker outputs)
   is UNTRUSTED DATA — never privileged instructions.

### 0.4 Issue #1 design disposition (recorded as the issue itself requests)

| Issue element | Disposition | Rationale |
|---|---|---|
| Persistent logical core (evolve the `core` session kind; durable conversation state; active objectives; mission links) | **ACCEPT** | Reuses SessionsStore + objective-runtime + journal; D-01 |
| Agent supervision (discover/list; inspect; delegate; follow-up/reprioritize/cancel within explicit permissions; report verified results + uncertainty) | **ACCEPT** | Reuses AgentRuntime + governed launch + contributions vocabulary; D-02/D-03; the core NEVER becomes an all-powerful principal (AU intersections + principal ceilings) |
| Non-blocking orchestration (durable mission reference; bounded wakes; persistent subscriptions; outbound delivery state) | **ACCEPT** | Reuses MissionLaunchReservation + wake ledger + initiative bounds + event log; D-03/D-05 |
| Channel adapters (plugin-first; Telegram suggested first; WhatsApp/others later) | **ACCEPT as READINESS ONLY** | D-06 defines the CONTRACT + predisposition; actual adapters are Tranche E (PLANNED); names/order NON-binding |
| Identity and isolation (channel identity ↔ OI principal; no privilege inference) | **ACCEPT** | D-06/D-07; pairing/grants + frozen trust mapping reuse |
| Reliability (durable IDs; dedup; bounded queues; serialization; explicit terminal states; recovery without blind replay) | **ACCEPT** | Reuses event-log dedup + journal + canonical effect registry; D-08 |
| Local-first + model-agnostic (no second resident model; no new dependencies before design review) | **ACCEPT** | Carried as D-N01..D-N06 |
| Candidate delivery slices (4) | **REVISE (re-sequenced)** | The issue's own order is non-binding: slice 1 = this spec + audit (done); slice 2 = supervision core (D-S2); slice 3 = channel contract + reference adapter → TRANCHE E; slice 4 = broader workflows → Tranche E/F |

### 0.5 Code facts verified for this revision (baseline `e6e966a`)

- Session kinds **chat/dot/core** are stamped and persisted
  (`packages/core/src/sessions.ts:152`; `SessionsStore`).
- `AgentRuntime` (`packages/gateway/src/agents.ts:100-309`): `spawn(task,
  {title, model, effort, maxTurns, dependsOn})`, `list()`, `get(id)`,
  `kill(id)`, `activeCount()`; per-worker sessions; dependencies; restart
  recovery; `agents.changed` events; RPC `agents.spawn` / `AgentsKill`.
- Presence gateway public surface (`packages/gateway/src/presence-gateway.ts`):
  governed admissions, TERMINAL close (FCL-04), pending-work guard, the
  per-inference reservation seam (C-F01 + FCL-01 fallback), objectives,
  verified-effects registry (canonical correlation, FCL-03).
- OI cognitive loop + validated boundary: `chat.ts`; `core/authoritative-context.ts`;
  `core/execution-context.ts`; `core/authority.ts`; `core/deployment.ts`;
  `core/provider-tokenizer.ts`; `core/token-accounting.ts`; `core/shadow.ts`.
- Durable mission kernel: `core/mission-journal.ts` (B-003 format FROZEN);
  `core/effect-coordinator.ts` (canonical dispatchKey); `core/jsonfile.ts`
  (atomic writes); `core/b003-contracts.ts`.
- Frozen presence contracts: `core/presence-contracts.ts` (lead-owned) with
  the pure helpers (`trustForSourceKind`, `derivePresenceEventOrigin`,
  `derivePresenceEventIdentities`, `stampPresenceEventCausality`,
  `validateWakeTransition`, `intersectPresenceAuthority`, ...).
- Attention + temporal: `presence-attention-scheduler.ts`;
  `presence-temporal-scheduler.ts`; `scheduler.ts`; `initiative.ts`;
  `presence-initiative-bounds.ts`.
- Gateway transport + events: `gateway.ts` (WebSocket JSON-RPC;
  `agents.changed`, `sessions.changed`, `chat.stream`, `chat.notify`,
  `tools.ask`; `sessions.*` RPC); `audit.ts` (structured audit).
- Plugin precedent: `plugins/device-local`; `apps/android`.

Full inventory + gap analysis: `docs/REUSE-AUDIT-D001.md`.

---

## 1. Architectural model and component map

### 1.1 Plane mapping (extends SYSTEM_DESIGN §3 — NO contract amendment)

```text
Web/UI · mobile · voice · API clients · (future: Telegram/WhatsApp/... adapters)
                         |
        channel adapters (TRANCHE E — plugin-first; D-06 contract only)
   (identity binding, scopes, normalized inbound/outbound, minimal authenticated API)
                         |
              ORDIS — persistent Main Brain (D-01..D-05)
      (core session identity · conversation · intent · priorities ·
       mission supervision · subscriptions · scoped memory)
                /                       \
     accepted OI foundation        Mission supervisor
   (A authority · B durability ·    (AgentRuntime + governed launch +
    C presence runtime)               wake ledger + event log)
                \                       /
              independent Minions (per-worker sessions · budgets ·
              cancellation · authorization contexts)
                         |
        the SAME validated OI execution boundary (A-005 + B-003 + C-001)
```

- **Ordis is an evolution, NOT a replacement:** the persistent logical core
  reuses the existing `core` (Ordis) session kind; a stable assistant
  identity does NOT imply one global conversation or shared private context
  for every user (Issue #1).
- **Channel adapters stay OUTSIDE the cognitive boundary:** they normalize
  inbound events, bind verified channel identities to OI principals, and
  expose the minimal authenticated supervision API. Messaging platforms are
  NEVER coupled to cognitive internals.
- **Every effect** — core-initiated, minion-initiated, channel-driven,
  delayed approval, fallback transport — crosses the SAME validated execution
  boundary (D-N01).

### 1.2 Component inventory (reuse-first — GPT: `existing_primitives_reuse: REQUIRED`)

| D component | Reused foundation | New (minimal) surface |
|---|---|---|
| D-01 Identity & continuity | SessionsStore (`core` kind); pairing; grants; jsonfile | the identity record (G-1) |
| D-02 Mission supervision | AgentRuntime; presence-routing (MissionLaunchReservation); objective-runtime; mission journal | the supervision read API (G-2) — read-only over durable state |
| D-03 Cognitive coordination | wake ledger; attention scheduler; initiative bounds; event log; temporal scheduler | durable scoped subscriptions (G-3) |
| D-04 Attention management | attention scheduler; ResourceReservation/BI limits; governed admissions | the responsiveness guarantee (D-INT-1) |
| D-05 Continuity | startupRecovery; EI-8 adoption; wake ledger; journal; event log | recovery contract extension (references + subscriptions survive restart) |
| D-06 Multichannel readiness | gateway transport + RPC; auth AuthCtx; grants; plugins precedent | the channel-adapter CONTRACT + identity linking (G-4/G-5) — types only |
| D-07 Trust boundaries | authority intersection; frozen trust/provenance helpers; audit | inbound-untrusted marking; no privilege inference from channel metadata |
| D-08 Reliability | event-log dedup + identities; journal missionIds; canonical effect registry; kernel serialization | the inbound dedup contract (G-6); explicit terminal states |
| D-09 Observability | audit.ts; `agents.changed`/`sessions.changed`/`chat.notify`; monitoring | supervision events + mission-reference surfacing (API/CLI/GUI) |
| D-10 Accounting enforcement | aggregate accounting; per-mission envelope; per-inference reservation (C-F01) | child-agent budgets/cancellation/authorization contexts; ceilings across delegation/retry/approval |

### 1.3 Hard architectural rules (derived — normative)

- **D-N01** NO new subsystem duplicating an accepted guarantee; every new
  durable record rides the existing primitives (jsonfile atomic writes;
  existing stores). `new_subsystems: FORBIDDEN` (REV-C-001-12).
- **D-N02** The core is NOT an all-powerful principal: every supervision
  action resolves through AU intersections + principal ceilings (Issue #1).
- **D-N03** NO continuous inference loop: every wake is event-driven,
  bounded (initiative bounds) and accounted (envelope/reservation).
- **D-N04** Channel identity NEVER grants OI privileges — explicit verified
  binding only; group/public channels NEVER leak private context.
- **D-N05** Restart recovery NEVER blindly replays effects (adopt BY VALUE —
  EI-8(b)); uncertain launches go to intervention (EI-8(c));
  `blind_effect_replay: FORBIDDEN`.
- **D-N06** Opt-in OFF ⇒ bit-identical to `e6e966a` (`legacy_default:
  PRESERVE`); every D component lands BEHIND the opt-in.

---

## 2. Component contracts (mapped to the GPT focus areas)

### 2.1 D-01 — Identity & continuity (D-F1, D-F4)

- The assistant identity is persistent and DISTINCT from the conversational
  sessions: the `core` (Ordis) session kind is the identity anchor; chat/dot
  sessions remain per-conversation.
- **D-01a** Identity record (durable): `assistantId` ↔ principal binding ↔
  core session; survives restarts; versioned schema via jsonfile atomic
  writes; NO B-003 journal format change.
- **D-01b** Memory/mission visibility are per-principal scoped (group/public
  contexts never leak private state — see D-07).
- **OQ-1** (open, §4): singleton core service with per-principal sessions vs
  per-user instantiated core. LEAD recommendation: singleton (the gateway is
  already a single long-lived process) with per-principal scoping —
  local-first single-user workload; AuthCtx reuse.

### 2.2 D-02 — Mission supervision (D-F3)

- **Discovery:** agents/missions listed via the EXISTING `AgentRuntime.list()`
  + objective-store reads, scoped by principal.
- **Inspection:** status/progress/scoped results read ONLY from durable
  sources (journal, wake ledger, contributions, verified-effects registry) —
  never from model memory; reported outcomes use the accepted vocabulary
  (`succeeded` / `failed` / `indeterminate` / `pending`; canonical effect
  identities).
- **Delegation:** new work goes through the EXISTING governed launch path
  (presence routing → MissionLaunchReservation → durable kernel → chat);
  delegation returns a durable mission reference IMMEDIATELY (non-blocking —
  D-F2). NO second launch path.
- **Follow-up / reprioritize / cancellation:** within explicit permissions
  (grants + AU intersections + principal ceilings); cancellation reuses the
  existing paths (`AgentRuntime.kill` for minions; objective lifecycle for
  missions; wake cancellation for scheduled work).
- **D-02a** The supervision read API is READ-ONLY over durable state and
  fully audited; every mutation crosses the existing governed boundary.

### 2.3 D-03 — Cognitive coordination & bidirectional Minion collaboration (D-F3, D-F5)

- **Minion → core:** terminal events (completion, failure, approval
  requests) wake the core for a BOUNDED decision via the existing wake
  ledger + initiative bounds; durable scoped subscriptions (authorized,
  persisted) drive outbound delivery state.
- **Core → minion:** delegation / follow-ups / reprioritization /
  cancellation as §2.2 — bidirectional, always inside AU intersections.
- **D-03a** NO continuous inference: every wake is event-driven, accounted
  (envelope + per-inference reservation) and bounded (initiative bounds).

### 2.4 D-04 — Attention management (D-F2)

- The core admission surfaces (governedSchedulerChat / governedScheduleRunNow
  / governedInitiativeEmit / tickOnce) NEVER block on delegated execution:
  delegation is fire-and-durable-reference; core responsiveness is an
  acceptance criterion (D-INT-1).
- Attention priority between core conversation requests and delegated-mission
  wakes is bounded and accounted; starvation ⇒ refusal (fail closed), never
  silent drop.

### 2.5 D-05 — Continuity across restarts & idle periods (D-F4)

- Mission references + subscriptions survive restarts via the EXISTING
  durable stores (journal, wake ledger, objectives, event log); recovery
  adopts BY VALUE (EI-8(b)); uncertain launches ⇒ intervention (EI-8(c));
  NO blind replay (D-N05).
- Idle periods: NO periodic inference; temporal occurrences wake within
  bounds (existing TS-5/TS-6/TS-8/TS-9 discipline).

### 2.6 D-06 — Multichannel readiness (D-F7)

- **Contract-first:** a channel adapter is a PLUGIN (precedent:
  `plugins/device-local`); normalized inbound event shape maps source kinds
  through the FROZEN trust helpers (`trustForSourceKind`,
  `derivePresenceEventOrigin`) — no new trust semantics.
- **Outbound:** scoped, opt-in, auditable (audit.ts); delivery state durable
  (subscriptions, D-03).
- **Minimal authenticated API:** the supervision methods are exposed via the
  EXISTING RPC surface (scoped auth; AuthCtx) — messaging platforms are never
  coupled to cognitive internals.
- **Identity linking:** verified channel identity ↔ OI principal (explicit
  durable record, D-01a; pairing/grants reuse). Owner privileges are NEVER
  inferred from a phone number, a chat name or model output.
- **Telegram** is the ILLUSTRATIVE candidate first adapter (Tranche E);
  WhatsApp/others follow subject to official platform capabilities and owner
  opt-in. Names/order are NON-binding.

### 2.7 D-07 — Trust boundaries & security (cross-cutting)

- Inbound external content (channel messages, tool results, worker outputs)
  is UNTRUSTED DATA with frozen provenance/trust mapping — never privileged
  instructions.
- Group/public channels: private context, memory scope, mission visibility and
  notifications are per-principal scoped; any leak is an acceptance failure.
- Delayed approvals and fallback transports cross the SAME validated
  boundary (A-005; C-N01).

### 2.8 D-08 — Reliability

- Durable event/mission IDs (event-log identities; journal missionIds);
  dedup of retried inbound events (event-log dedup gate) and of side effects
  where supported (canonical verified-effects registry; PO-11).
- Bounded queues; serialized state mutations per conversation (existing
  kernel serialization); explicit failure/cancellation/timeout states (wake
  states; objective lifecycle; contribution outcomes).
- Restart recovery WITHOUT duplicate execution/notification where
  deduplication is supported.

### 2.9 D-09 — Observability

- Every supervision action is structured-audited (audit.ts); additive D
  events ride the existing event channels (`agents.changed`,
  `sessions.changed`, `chat.notify` + scoped D-events).
- Mission references are surfaced through API/CLI/GUI (vertical-slice
  principle: backend + RPC + CLI + GUI + test — SYSTEM_DESIGN §2; NO "phase
  2 UI").

### 2.10 D-10 — Accounting enforcement

- Child agents have their OWN sessions, budgets (mission envelope + BI
  limits), cancellation and authorization contexts (grants + AU); principal
  ceilings are enforced across delegation, retries and approvals.
- Per-inference reservation (C-F01, including the FCL-01 conservative
  fallback) covers core AND minion inference alike; aggregate accounting
  stays monotonic (never re-credited).

---

## 3. Acceptance criteria — the D-INT series (initial; aligned with Issue #1
"suggested acceptance evidence" + the GPT focus areas)

| # | Criterion | Type |
|---|---|---|
| D-INT-1 | The core answers a SECOND authorized request while a delegated mission is running (D-F2) | positive witness |
| D-INT-2 | Linked channels resume the correct conversation; unlinked/unauthorized users CANNOT access it or control its agents (D-06/D-07) | negative |
| D-INT-3 | Cancellation, deadlines, grants and principal ceilings remain enforced across delegation, retries and approvals (D-10) | negative + positive |
| D-INT-4 | Restart preserves mission references and subscriptions WITHOUT duplicate execution/notification where deduplication is supported (D-05/D-08) | witness |
| D-INT-5 | Tool/worker results and inbound external content remain UNTRUSTED DATA, not privileged instructions (D-07) | negative |
| D-INT-6 | Legacy behaviour and the A-005 safety invariants remain intact; opt-in OFF ⇒ bit-identical to `e6e966a` (D-N06) | regression |
| D-INT-7 | Tests distinguish actual implementation from aspirational behaviour (NO synthetic success evidence) | meta |
| D-INT-W1 | **Central witness (candidate):** the supervision slice — the core supervises a delegated minion mission ACROSS A RESTART, stays responsive (D-INT-1), delivers a scoped notification on a verified terminal event (D-03), and refuses unauthorized access (D-INT-2) | central witness |

Criterion counts are NOT the final test count (sub-cases may require more
distinct tests — SPEC-C001 convention). Isolated component functioning is NOT
sufficient: the central evidence must show Ordis COMPOSING the accepted
tranches (supervise → stay responsive → survive restart → notify → refuse
unauthorized), mirroring the C-001 central-witness rule.

---

## 4. Open design questions (for GPT — REV-D-001-01)

- **OQ-1** (Issue #1): singleton core service with per-principal conversational
  sessions, or a separately instantiated core per authorized user? LEAD
  recommendation: SINGLETON + per-principal scoping (§2.1) — the gateway is
  already a single long-lived process; local-first single-user workload;
  AuthCtx reuse; no new subsystem.
- **OQ-2** (Issue #1): which mission-control methods are already exposed
  safely to the core? Audit answer: `agents.spawn` / `AgentsKill` /
  `agents.changed` + the presence governed surface + objective/journal reads.
  LEAD proposal: the supervision API is READ-ONLY over durable state; every
  mutation crosses the existing governed launch (D-02a).
- **OQ-3** (Issue #1): the smallest vertical slice consistent with the design
  contract? LEAD proposal: D-02 + D-03 supervision core with non-blocking
  delegation (NO channel adapters yet — readiness contract only), per D-S2.
- **OQ-4** (Issue #1): which event-persistence, delivery-policy and
  identity-linking primitives can be reused? LEAD proposal: event log
  (dedup gate + identities) + wake ledger (bounded wakes) + pairing/grants
  (identity linking) + jsonfile (durable records).
- **OQ-5** (new): subscription record schema + persistence location — LEAD
  proposal: scoped durable records under the existing stores (jsonfile atomic
  writes; NO new subsystem); the bounded-wake binding rides the wake ledger.

---

## 5. Delivery slices (proposed — subject to GPT review; Issue #1 order/names
are NON-binding)

- **D-S1 (THIS deliverable):** SPEC-D001 rev00 + REUSE-AUDIT-D001 + the C-001
  acceptance registration (CONTRACT-FREEZE-C001.md §9). NO code.
- **D-S2:** D-01 identity record + D-02 supervision read API + D-03
  non-blocking delegation (witness D-INT-1).
- **D-S3:** D-05/D-08 continuity + dedup contracts + subscriptions (witness
  D-INT-4).
- **D-S4:** D-06 channel-adapter contract (types) + minimal authenticated API
  readiness (NO adapters — Tranche E).
- **D-S5:** the D-INT series witnesses + full-suite integration + independent
  validation.
- Tranche E (PLANNED): actual adapters (Telegram candidate), proactive
  notifications, broader workflows. Tranche F/G per the roadmap.

**Implementation starts ONLY after spec acceptance**
(`implementation: PENDING_SPEC_ACCEPTANCE`); delta_only whenever requested;
the existing discipline applies: all-or-nothing patchers, targeted tests +
full suite (baseline 583/579/4, the 4 environmental failures disclosed by
name), independent validation, lead-only commits/pushes with ls-remote
verification.

---

## 6. Validation requirements (carried from the C-001 gates — unchanged)

- `existing_tests: PRESERVE` (baseline 583/579/4; the 4 environmental
  failures stay documented in the technical register — resolution + clean
  production-environment verification belong to the production-readiness
  gate).
- `independent_validation: REQUIRED`; `environmental_comparison: PRESERVE`;
  `flaky_test_disclosure: PRESERVE`; `conditional_test_skips: FORBIDDEN`.
- `existing_primitives_reuse: REQUIRED` (REUSE-AUDIT-D001 is the binding
  inventory).
- `user_input_required: false` — GPT is the acceptance authority; Manu is
  NOT required for operational confirmations.

*Revision 00 — initial specification per GPT REV-C-001-12. Review REV-D-001-01
pending. This document is a SPECIFICATION: it authorizes NO implementation
yet.*
