# SPEC-D001 — Persistent Main Brain (Ordis) — Tranche D — REVISION 01

**Spec authority:** the external gate **REV-D-001-01** (`verdict: SPEC_CHANGES_REQUIRED`;
`architecture: ACCEPTED`; `reuse_audit: ACCEPTED_WITH_CORRECTIONS`; OQ-1..OQ-5
RESOLVED; six P0 normative findings D-S01..D-S06 to be resolved in this
revision; `next_review: REV-D-001-02`). Revision 00 reviewed at commit
`2eadf01` (baseline `e6e966a`).
**Baseline:** commit `e6e966a` (Tranche A/B/C `ACCEPTED_FROZEN`; full suite
583/579/4 — the 4 environmental failures remain documented in the technical
register; they do NOT block Tranche D).
**Design contract:** `docs/SYSTEM_DESIGN.md` — UNCHANGED. This spec COMPOSES
the accepted tranches; it does not amend the contract.
**User proposal in scope:** OI-Harness Issue #1 "[USER PROPOSAL] Ordis
persistent Main Brain & multichannel agent supervision" (Emanuele, project
owner, 2026-12-09) — `IN_SCOPE_FOR_DESIGN`; illustrative names and delivery
order NON-binding.
**Companion document:** `docs/REUSE-AUDIT-D001.md` rev01 (updated with the
authority-required dispositions REUSE_AS_IS / REUSE_WITH_ADAPTER / LEGACY_ONLY).
**Review:** REV-D-001-02 PENDING. **Implementation: PENDING_SPEC_ACCEPTANCE**
(NESSUNA implementazione prima dell'accettazione della specifica — the external authority
REV-D-001-01 §5). **Final project acceptance: NOT_YET_REACHED.**

---

## 0. Purpose, scope and permanent constraints

### 0.1 Purpose

Transform the components already accepted (Tranche A — Control Kernel &
Authority; Tranche B — Durable Mission Kernel; Tranche C — Presence Runtime)
into the central persistent cognitive system of OI: **Ordis**, the Persistent
Main Brain. Per REV-D-001-01: l'obiettivo non è semplicemente permettere a
Ordis di avviare altri agenti — è permettergli di mantenere una propria
continuità, collaborare con loro, supervisionare il lavoro, intervenire quando
necessario e rimanere disponibile all'utente durante tutto il processo.

### 0.2 the external authority focus areas (REV-C-001-12 §4 — the seven normative requirements)

| # | Requirement (formalized) |
|---|---|
| D-F1 | Persistent assistant identity, DISTINCT from the individual conversational sessions |
| D-F2 | Main Brain ALWAYS RESPONSIVE while delegated missions execute |
| D-F3 | Supervision, coordination and BIDIRECTIONAL collaboration with the Minions |
| D-F4 | Cognitive and operational continuity across restarts and idle periods |
| D-F5 | Event-driven collaboration — NO continuous inference |
| D-F6 | FULL REUSE of the accepted authority, accounting, persistence and Presence guarantees |
| D-F7 | Predisposition of the contracts needed for the future multichannel integration |

### 0.3 Non-negotiable rules (carried — unchanged, PLUS the REV-D-001-01 set)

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
   subsystems without external-authority authorization.
6. Inbound external content (channel messages, tool results, worker outputs)
   is UNTRUSTED DATA — never privileged instructions.
7. **REV-D-001-01 forbidden set (normative):** `unmanaged_governed_minions`,
   `second_execution_kernel`, `second_agent_runtime`,
   `independent_message_broker`, `implicit_authority_delegation`,
   `continuous_inference`, `synthetic_success_evidence`, `new_dependencies`
   — ALL FORBIDDEN in Tranche D.
8. **REV-D-001-01 authorized design (additive only):** additive integration
   seams; AgentRuntime lifecycle reuse; the structured collaboration
   contract; existing-queue adaptation; the shared model endpoint.

### 0.4 Issue #1 design disposition + the external authority OQ resolutions (recorded)

Issue #1 disposition (rev00 §0.4) stands: ACCEPT for all substantive
elements; the delivery slices are REVISED to the authority-approved sequence (§5).
The five open questions are RESOLVED by the external authority (REV-D-001-01 §1):

| OQ | the external authority decision (normative) | Where implemented |
|---|---|---|
| OQ-1 | **SINGLETON_WITH_PRINCIPAL_ISOLATION** — logical singleton, isolated contexts per principal. Singleton NON significa sessione globale, autorità globale o inferenza permanentemente attiva | §2.1, §1.1 |
| OQ-2 | **SCOPED_READS_AND_GOVERNED_COMMANDS** — letture autorevoli e comandi mutativi DISTINTI, entrambi governati | §2.2 (D-02a) |
| OQ-3 | **DURABLE_NON_BLOCKING_SUPERVISION** — prima vertical slice: identità, delega durevole, supervisione non bloccante | §2.4, §5 (D-S2) |
| OQ-4 | **EXISTING_DURABLE_PRIMITIVES** — riuso di event log, wake ledger, pairing, grants e jsonfile | REUSE-AUDIT §1, §2.5 |
| OQ-5 | **DURABLE_REVOCABLE_SUBSCRIPTIONS** — record persistiti, scoped, revocabili e contabilizzati | §2.3 (D-03b), §2.5 |

### 0.5 Code facts verified for this revision (baseline `e6e966a`; the six
external-authority findings re-verified line-by-line before this revision)

- **D-S01 fact:** the Minion loop `AgentRuntime.#run`
  (`packages/gateway/src/agents.ts:207-278`) invokes `chatOnce()` directly
  (plus `callDevice()`/`callTool()` and the memory surfaces) — it does NOT
  traverse the governed A-C path. C-001 explicitly excludes the unmanaged
  spawn: `governedSchedulerSpawn` throws `b3-6_minion_path_excluded`
  (`packages/gateway/src/presence-gateway.ts:1422-1438`) — "a governed wake
  must reach the B-003 durable seam through chat() WITH the per-invocation
  durable hook; governed routing that cannot reach the seam FAILS CLOSED
  (no legacy spawn, no automatic_legacy_fallback)".
- **D-S02 fact:** the governed occurrence seam awaits completion —
  `const r = await this.#opts.chat(ctx.sessionId, taskMessage, chatOpts)`
  (`presence-gateway.ts:2833-2846`): admission and execution are NOT yet
  separated; "aggiungere un void davanti alla Promise" NON è una delega
  durevole.
- **D-S03 fact:** the RPCs `AgentsSpawn`/`AgentsList`/`AgentsGet`/`AgentsKill`
  (`packages/gateway/src/gateway.ts:915-934`) are thin pass-throughs to
  AgentRuntime WITHOUT principal-scoped authorization (AgentsGet returns the
  full record + session entries); the `agents.changed` event broadcasts
  `result`/`error` to ALL subscribers without scoping
  (`gateway.ts:355-367`). These are NOT automatically a safe Main Brain
  surface.
- **D-S05 fact:** the legacy recovery `load()` (`agents.ts:125-145`) maps
  `running` → `error` ("interrupted (gateway restart)"), re-queues
  `queued`/`waiting`, and `#depsMet` counts a predecessor as satisfied when
  it is `done`, `error`, `killed` OR ABSENT — semantics that CANNOT be
  adopted automatically for governed missions.
- Session kinds chat/dot/core (`sessions.ts:152`); `AgentRuntime` surface
  (`agents.ts:100-309`: spawn/list/get/kill/activeCount, dependsOn,
  per-worker sessions); presence gateway public surface; frozen
  presence-contracts (lead-owned); plugins/device-local precedent — as per
  rev00 §0.5 (all unchanged at baseline).

### 0.6 authority-approved architecture (REV-D-001-01 §2 — base normativa di D-001)

```text
WebUI · API
      |
   ORDIS — persistent Main Brain
   (identità persistente · singleton logico;
    Principal A / Principal B: conversazioni, memoria e
    missioni PROPRIE — contesti isolati per principal)
      |
   Mission Supervision & Collaboration
   (coordinazione NON bloccante;
    Durable mission admission & scheduling —
    UNICO percorso governato di delega)
      |            |            |
  Minion A      Minion B      Minion N
  (contesto indipendente per worker — esecuzione GOVERNATA)
      |
   Foundation A–C: Authority · Durability · Presence
```

Normative reading (verbatim the external authority): "Singleton non significa sessione globale,
autorità globale o inferenza permanentemente attiva."

---

## 1. Architectural model and component map

### 1.1 Plane mapping (extends SYSTEM_DESIGN §3 — NO contract amendment)

- **Ordis is an evolution, NOT a replacement:** the persistent logical core
  reuses the existing `core` (Ordis) session kind (OQ-1: logical singleton
  with per-principal isolated contexts). A stable assistant identity does NOT
  imply one global conversation, global authority or permanently active
  inference.
- **Channel adapters stay OUTSIDE the cognitive boundary** (Tranche E —
  plugin-first): normalized inbound events, verified identity linking,
  minimal authenticated API. Messaging platforms are NEVER coupled to
  cognitive internals.
- **Every effect** — core-initiated, minion-initiated, channel-driven,
  delayed approval, fallback transport — crosses the SAME validated execution
  boundary (D-N01).

### 1.2 Component inventory (reuse-first — REUSE-AUDIT-D001 rev01 is the
binding inventory; dispositions per REV-D-001-01 D-S01)

| D component | Reused foundation | Disposition | New (minimal) surface |
|---|---|---|---|
| D-01 Identity & continuity | SessionsStore (`core` kind); pairing; grants; jsonfile | REUSE_AS_IS + new record | the identity record + the identity binding contract (G-1, §2.1) |
| D-02 Mission supervision — lifecycle | AgentRuntime (identity, sessions, queue, concurrency, dependencies, restart observability) | REUSE_AS_IS / REUSE_WITH_ADAPTER | governed admission seam (additive) |
| D-02 Mission supervision — EXECUTION | ChatRuntime + ExecutionAdapter + DurableKernel via the EXISTING governed launch | REUSE_AS_IS (the ONLY governed execution path) | NO second path; direct dispatch FORBIDDEN IN GOVERNED MODE |
| D-02 AgentRuntime unmanaged cognitive loop (`#run` → chatOnce/device/tools) | — | **LEGACY ONLY** (opt-in OFF path); FORBIDDEN as a governed execution path | none — NOT extended |
| D-03 Cognitive coordination | wake ledger; attention scheduler; initiative bounds; event log; temporal scheduler | REUSE_AS_IS | durable scoped revocable subscriptions (G-3) + the structured collaboration contract (G-7, additive, on the EXISTING event log) |
| D-04 Attention management | attention scheduler; ResourceReservation/BI limits; governed admissions; existing queue + C-001 reservations | REUSE_AS_IS / REUSE_WITH_ADAPTER | the admission/execution separation seam (additive, D-S02) |
| D-05 Continuity | startupRecovery; EI-8 adoption; wake ledger; journal; event log | REUSE_AS_IS | the recovery/delivery semantics table (§2.5) — legacy recovery semantics NOT adopted for governed missions |
| D-06 Multichannel readiness | gateway transport + RPC; auth AuthCtx; grants; plugins precedent | REUSE_AS_IS | the channel-adapter CONTRACT + identity linking (G-4/G-5) — types only |
| D-07 Trust boundaries | authority intersection; frozen trust/provenance helpers; audit | REUSE_AS_IS | inbound-untrusted marking; no privilege inference from channel metadata |
| D-08 Reliability | event-log dedup + identities; journal missionIds; canonical effect registry; kernel serialization | REUSE_AS_IS | the inbound dedup contract (G-6); delivery/effect states (§2.5) |
| D-09 Observability | audit.ts; `agents.changed`/`sessions.changed`/`chat.notify`; monitoring | REUSE_WITH_ADAPTER | scoped supervision events (the indiscriminate broadcast of §0.5 is NOT the governed surface) |
| D-10 Accounting enforcement | aggregate accounting; per-mission envelope; per-inference reservation (C-F01) | REUSE_AS_IS | child-agent budgets/cancellation/authorization contexts; ceilings across delegation/retry/approval |

**NO second AgentRuntime. NO second execution kernel.** The Minion lifecycle
stays in AgentRuntime; governed execution goes EXCLUSIVELY through the
accepted ChatRuntime/ExecutionAdapter/DurableKernel path (D-S01).

### 1.3 Hard architectural rules (derived — normative)

- **D-N01** NO new subsystem duplicating an accepted guarantee; every new
  durable record rides the existing primitives (jsonfile atomic writes;
  existing stores). `new_subsystems: FORBIDDEN`.
- **D-N02** The core is NOT an all-powerful principal: the child authority is
  NEVER above the intersection of (parent delegable authority, original
  authorizations, current grants, policy, mission scope) — REV-D-001-01
  D-S03. `implicit_authority_delegation: FORBIDDEN`.
- **D-N03** NO continuous inference: every wake is event-driven, bounded
  (initiative bounds) and accounted (envelope/reservation).
- **D-N04** Channel identity NEVER grants OI privileges — explicit verified
  binding only; group/public channels NEVER leak private context.
- **D-N05** Restart recovery NEVER blindly replays effects (adopt BY VALUE —
  EI-8(b)); uncertain launches go to intervention (EI-8(c));
  `blind_effect_replay: FORBIDDEN`; `automatic_resume: FORBIDDEN`.
- **D-N06** Opt-in OFF ⇒ bit-identical to `e6e966a` (`legacy_default:
  PRESERVE`); every D component lands BEHIND the opt-in.
- **D-N07 (NEW, D-S01)** The unmanaged AgentRuntime loop is LEGACY ONLY: in
  governed mode a delegation that cannot reach the B-003 durable seam FAILS
  CLOSED (the existing `b3-6_minion_path_excluded` discipline); governed
  entities are NEVER degradable to the legacy path (non-downgrade).
- **D-N08 (NEW, D-S02)** Delegation is durable AND non-blocking: the caller
  receives a PERSISTED mission reference at a formalized point (§2.4);
  fire-and-forget (`void promise`) is NOT durable delegation.

---

## 2. Component contracts (rev01 — each subsection records the the external authority finding it
resolves)

### 2.1 D-01 — Identity & continuity (D-F1, D-F4; resolves D-S03)

- The assistant identity is persistent and DISTINCT from the conversational
  sessions: the `core` (Ordis) session kind is the identity anchor; chat/dot
  sessions remain per-conversation. OQ-1: **logical singleton with
  per-principal isolated contexts** — singleton does NOT mean global session,
  global authority or permanently active inference.
- **D-01a** Identity record (durable): `assistantId` ↔ principal binding ↔
  core session; survives restarts; versioned schema via jsonfile atomic
  writes; NO B-003 journal format change.
- **D-01b THE IDENTITY BINDING CONTRACT (D-S03 — normative).** Six
  identifiers, each with ONE responsibility — they are NOT interchangeable
  and NONE implicitly confers the authority of the others:

  | Identifier | Responsibility |
  |---|---|
  | `assistantId` | persistent identity of Ordis |
  | `principalId` | authenticated identity and authority |
  | `sessionId` | conversational context |
  | `agentId` | collaborator (minion) identity |
  | `missionId` | durable unit of execution |
  | `objectiveId` | persistent objective and its owner |

- **D-01c Authority ceiling (D-N02):** the authority of a child (minion /
  delegated mission) is NEVER above the intersection of (parent delegable
  authority, original authorizations, current grants, policy, mission scope)
  — reusing `intersectPresenceAuthority` (AU-5).
- **D-01d Scope verification:** list / get / subscribe / delegate /
  follow-up / cancel / results-access ALL verify the effective scope of the
  CALLING principal. **Possession of a `missionId` authorizes NOTHING.**
- **D-01e Legacy surfaces** (the raw `AgentsSpawn`/`AgentsList`/`AgentsGet`/
  `AgentsKill` RPCs, `agents.changed` with unscoped `result`/`error`) are
  PRESERVED in OFF mode and are NEVER the governed Main Brain surface; in
  governed mode they MUST NOT represent a less restrictive alternative path
  (non-downgrade, D-N07). Governed supervision reads/writes go through the
  scoped surface of §2.2.

### 2.2 D-02 — Mission supervision & governed execution (D-F3; resolves
D-S01; OQ-2: SCOPED_READS_AND_GOVERNED_COMMANDS)

- **Two distinct surfaces (OQ-2):**
  1. **Authoritative reads** (supervision API): scoped, read-only over
     DURABLE state (journal, wake ledger, objectives, contributions,
     verified-effects registry) — never from model memory. Reported outcomes
     use the accepted vocabulary (`succeeded` / `failed` / `indeterminate` /
     `pending`; canonical effect identities; uncertainty is reported, never
     smoothed).
  2. **Mutative commands** (governed): delegation, follow-up,
     reprioritization, cancellation — each crossing the EXISTING governed
     boundary (authority check → budget/objective validation → persisted
     admission → execution), fully audited.
- **D-02b Governed minion execution (D-S01 — normative).** The Minion
  LIFECYCLE reuses AgentRuntime (identity, independent session, queue,
  concurrency, dependency management, lifecycle observability). The
  Minion EXECUTION of governed missions goes EXCLUSIVELY through the
  accepted ChatRuntime + ExecutionAdapter + DurableKernel path — the SAME
  governed launch used by the presence runtime (presence routing →
  MissionLaunchReservation → durable kernel → chat with the per-invocation
  durable hook). Dispositions (binding, mirrored in REUSE-AUDIT rev01):

  | AgentRuntime component | Disposition |
  |---|---|
  | Minion identity | REUSE_AS_IS |
  | Independent session | REUSE_AS_IS |
  | Queue and concurrency | REUSE_WITH_ADAPTER |
  | Dependency management | REUSE_WITH_ADAPTER (governed semantics per §2.5) |
  | Lifecycle and observability | REUSE_AS_IS |
  | Unmanaged cognitive loop (`#run` → chatOnce/device/tools) | **LEGACY ONLY** |
  | Direct dispatch (chatOnce/callDevice/callTool from the minion loop) | **FORBIDDEN IN GOVERNED MODE** |

- **D-02c** NO second AgentRuntime, NO second execution kernel, NO unmanaged
  governed minions (`unmanaged_governed_minions: FORBIDDEN`). A governed
  delegation that cannot reach the B-003 durable seam FAILS CLOSED — the
  existing `b3-6_minion_path_excluded` discipline is PRESERVED and extended
  to the D-S2 slice (governed spawn admission, D-S02).
- **D-02d** Shared model endpoint: core and minions use the SAME configured
  endpoint with independent contexts and concurrency accounting
  (`shared_model_endpoint: true` — additive; NO second resident model).

### 2.3 D-03 — Cognitive coordination & bidirectional collaboration
(D-F3, D-F5; resolves D-S04; OQ-5: DURABLE_REVOCABLE_SUBSCRIPTIONS)

- **D-03a THE BIDIRECTIONAL COLLABORATION PROTOCOL (D-S04 — normative).**
  Orchestrator→worker terminal-event flow (§below) is necessary but NOT
  sufficient: a Minion must be able to PROPOSE ALTERNATIVES, CONTEST a
  technical decision, ASK CLARIFICATIONS, PROVIDE EVIDENCE and RECEIVE a
  REVISION from Ordis — WITHOUT necessarily terminating the whole mission.
  authority-authorized additive structured communication contract, based on the
  EXISTING event log (NO independent message broker —
  `independent_message_broker: FORBIDDEN`), carrying AT LEAST:
  - message INTENT (proposal / objection / clarification-request / evidence /
    revision / delegation / follow-up / cancellation / status);
  - SENDER and RECIPIENT (agent identities, scoped per D-01b);
  - the MISSION REFERENCE (canonical `missionId`);
  - CAUSALITY (the frozen EI-13/EI-14 causality stamping discipline);
  - any EVIDENCE REFERENCES (canonical effect/journal identities).
- **D-03a.1** Message CONTENT remains UNPRIVILEGED DATA even when the sender
  is an internal agent (D-N04/§2.7): content never grants authority; only
  the binding and the scope checks do.
- **D-03a.2 Collaboration bounds (normative):** collaboration budget
  (accounted through the existing envelope/reservation machinery), iteration
  limits, STAGNATION detection (no progress ⇒ bounded termination),
  deduplication (canonical identities), and termination conditions.
  **NO perpetual dialogue between agents** (`continuous_inference:
  FORBIDDEN`).
- **D-03b Subscriptions (OQ-5):** durable, scoped, REVOCABLE,
  ACCOUNTED records (jsonfile atomic writes; existing stores). Every
  delivery re-verifies the CURRENT authority before send (§2.5). Terminal
  events (completion, failure, approval requests) wake the core for a
  BOUNDED decision via the existing wake ledger + initiative bounds.
- **D-03c** Minion → core and core → minion are BOTH inside the AU
  intersections (D-N02); operational responsibilities are differentiated
  (core: supervision/revision/coordination; minion: scoped execution).

### 2.4 D-04 — Durable non-blocking delegation & attention management
(D-F2; resolves D-S02; OQ-3: DURABLE_NON_BLOCKING_SUPERVISION)

- **D-04a THE ADMISSION/EXECUTION SEPARATION (D-S02 — normative).** The
  CURRENT governed occurrence seam awaits `chat()` completion
  (`presence-gateway.ts:2833-2846`) — rev01 formalizes the EXACT point at
  which Ordis returns a PERSISTED reference and remains available:

  ```text
  delegation request
    -> authority / budget / objective verification   (validated boundary)
    -> PERSISTED admission + mission reference       (durable record; the
                                                     reference EXISTS before
                                                     any execution)
    -> Ordis answers the user and REMAINS available  (D-F2)
    -> the Minion executes the governed mission       (queued, accounted,
                                                       bounded — D-S01 path)
  ```

  The persisted admission record (mission reference) is written BEFORE the
  execution is queued; the reference is the durable handle for ALL later
  supervision. Fire-and-forget (`void promise`) is NOT durable delegation
  (D-N08). An ADDITIVE integration seam separating admission from execution
  is authorized (`additive_integration_seams: true`); the existing queue and
  the C-001 reservations are REUSED (REUSE_WITH_ADAPTER) — NO second queue,
  NO second accounting.
- **D-04b Crash windows (normative).** The seams between (1) admission,
  (2) queueing, (3) mission opening and (4) reference return are defined
  per-window:
  - crash BEFORE the admission record is durable ⇒ the delegation NEVER
    happened; the caller retries explicitly (no silent re-fire).
  - admission durable, mission NOT yet opened ⇒ **accepted-but-not-started**:
    distinguishable from an uncertain launch; recovery re-admits according
    to policy (§2.5 row 1) — NEVER auto-relaunches execution.
  - mission OPENED, reference return pending ⇒ the reference is recoverable
    from the durable record (adoption BY VALUE — EI-8(b)); NO duplicate
    execution.
  - **uncertain launch** ⇒ intervention (EI-8(c)); NEVER automatically
    re-fired (`automatic_resume: FORBIDDEN`).
- **D-04c Responsiveness under saturation (normative):**
  1. deterministic STATUS and CANCELLATION requests are ALWAYS served
     within a defined bound (they read durable state — no inference needed);
  2. interactive COGNITIVE requests take priority over delegated work,
     compatible with the ACTUAL provider capacity;
  3. concurrency, queues and waits are bounded; the system NEVER promises
     simultaneous inference when the provider does not support it.
  Starvation ⇒ refusal (fail closed), never a silent drop.
- **D-04d** Attention priority between core conversation and
  delegated-mission wakes stays bounded and accounted (existing attention
  scheduler + BI limits + per-inference reservation C-F01).

### 2.5 D-05 — Recovery, cancellation & notification reliability (D-F4;
resolves D-S05)

- **D-05a THE RECOVERY SEMANTICS TABLE (D-S05 — normative).** The legacy
  AgentRuntime recovery semantics (`running`→`error`, re-queue,
  `#depsMet` satisfied by failed/cancelled/absent predecessors — §0.5) are
  NOT adopted for governed missions. Governed recovery distinguishes:

  | Observed state | Behavior |
  |---|---|
  | work accepted, NEVER started with evidence | fresh admission according to policy |
  | mission opened or interrupted | authoritative observation; NO automatic resume |
  | uncertain launch | intervention (EI-8(c)) — never a substitute, never re-fired |
  | predecessor INDETERMINATE | dependent work BLOCKED (the legacy `depsMet` leniency is FORBIDDEN here) |
  | cancellation requested | cooperative interruption (the running mission observes the cancellation and stops; NO fabricated outcome) |
  | cancellation confirmed | terminal state DERIVED FROM EVIDENCE (journal/verified effects), never from the cancellation request alone |

- **D-05b Notification effects (normative).** A notification is an
  OBSERVABLE EFFECT: the states are distinguished — subscription / event
  received / delivery reserved / sent / acknowledgement / delivery
  uncertain. **NO exactly-once claim** where the transport offers no
  deduplication or insufficient evidence (the event-log dedup gate +
  canonical effect registry bound what MAY be claimed).
- **D-05c** Subscriptions are revocable and re-verified against the CURRENT
  authority before EVERY delivery (§2.3 D-03b). The event log and the wake
  ledger remain the reference primitives (OQ-4: EXISTING_DURABLE_PRIMITIVES).
- **D-05d** Idle periods: NO periodic inference; temporal occurrences wake
  within bounds (existing TS-5/TS-6/TS-8/TS-9 discipline).

### 2.6 D-06 — Multichannel readiness (D-F7)

- **Contract-first:** a channel adapter is a PLUGIN (precedent:
  `plugins/device-local`); normalized inbound event shape maps source kinds
  through the FROZEN trust helpers (`trustForSourceKind`,
  `derivePresenceEventOrigin`) — no new trust semantics.
- **Outbound:** scoped, opt-in, auditable (audit.ts); delivery state durable
  (subscriptions, §2.3/§2.5).
- **Minimal authenticated API:** the supervision methods are exposed via the
  EXISTING RPC surface (scoped auth; AuthCtx) — messaging platforms are never
  coupled to cognitive internals.
- **Identity linking:** verified channel identity ↔ OI principal (explicit
  durable record, D-01a; pairing/grants reuse). Owner privileges are NEVER
  inferred from a phone number, a chat name or model output.
- **Telegram** is the ILLUSTRATIVE candidate first adapter (Tranche E);
  WhatsApp/others follow subject to official platform capabilities and owner
  opt-in. Names/order NON-binding.
- **D-06a (D-S06 note):** Tranche D verifies the multichannel CONTRACT
  (D-INT-2 scoped reads/binding/revocation); REAL platform integration is
  Tranche E. Working Telegram/WhatsApp is NOT required to accept D-001.

### 2.7 D-07 — Trust boundaries & security (cross-cutting)

- Inbound external content (channel messages, tool results, worker outputs,
  AND internal agent collaboration messages — D-03a.1) is UNTRUSTED DATA
  with frozen provenance/trust mapping — never privileged instructions.
- Group/public channels: private context, memory scope, mission visibility
  and notifications are per-principal scoped; any leak is an acceptance
  failure.
- Delayed approvals and fallback transports cross the SAME validated
  boundary (A-005; C-N01).

### 2.8 D-08 — Reliability

- Durable event/mission IDs (event-log identities; journal missionIds);
  dedup of retried inbound events (event-log dedup gate) and of side effects
  where supported (canonical verified-effects registry; PO-11).
- Bounded queues; serialized state mutations per conversation (existing
  kernel serialization); explicit failure/cancellation/timeout states
  (wake states; objective lifecycle; contribution outcomes; notification
  states §2.5b).
- Restart recovery WITHOUT duplicate execution/notification where
  deduplication is supported (D-05 table).

### 2.9 D-09 — Observability

- Every supervision action is structured-audited (audit.ts); additive D
  events ride the existing event channels BUT SCOPED per principal
  (the unscoped `agents.changed` broadcast is legacy — §2.1 D-01e).
- Mission references are surfaced through API/CLI/GUI (vertical-slice
  principle: backend + RPC + CLI + GUI + test — SYSTEM_DESIGN §2; NO "phase
  2 UI").

### 2.10 D-10 — Accounting enforcement

- Child agents have their OWN sessions, budgets (mission envelope + BI
  limits), cancellation and authorization contexts (grants + AU); principal
  ceilings are enforced across delegation, retries and approvals (D-01c).
- Per-inference reservation (C-F01, including the FCL-01 conservative
  fallback) covers core AND minion inference alike; aggregate accounting
  stays monotonic (never re-credited). Collaboration messages are accounted
  (D-03a.2 budget).

---

## 3. Acceptance criteria — the D-INT series + the REQUIRED counterexamples
(resolves D-S06; central witness preserved)

### 3.1 The D-INT series (rev00 base — preserved)

| # | Criterion | Type |
|---|---|---|
| D-INT-1 | The core answers a SECOND authorized request while a delegated mission is running (D-F2) | positive witness |
| D-INT-2 | Linked channels resume the correct conversation; unlinked/unauthorized users CANNOT access it or control its agents — **Tranche D verifies the CONTRACT (D-06a); real platform integration is Tranche E** | negative |
| D-INT-3 | Cancellation, deadlines, grants and principal ceilings remain enforced across delegation, retries and approvals (D-10) | negative + positive |
| D-INT-4 | Restart preserves mission references and subscriptions WITHOUT duplicate execution/notification where deduplication is supported (D-05/D-08) | witness |
| D-INT-5 | Tool/worker results and inbound external content remain UNTRUSTED DATA, not privileged instructions (D-07) | negative |
| D-INT-6 | Legacy behaviour and the A-005 safety invariants remain intact; opt-in OFF ⇒ bit-identical to `e6e966a` (D-N06) | regression |
| D-INT-7 | Tests distinguish actual implementation from aspirational behaviour (NO synthetic success evidence) | meta |

### 3.2 The MANDATORY counterexamples (D-S06 — minimum evidence per area;
the central witness D-INT-W1 is PRESERVED)

| # | Area | Minimum required evidence |
|---|---|---|
| D-CE-1 | Responsiveness | an interactive request is served while a Minion is BLOCKED on the provider (D-04c) |
| D-CE-2 | Delegation | the mission reference is returned BEFORE completion (D-04a) |
| D-CE-3 | Authority | a child attempts a NON-delegated capability ⇒ refused at the intersection ceiling (D-01c/D-01d) |
| D-CE-4 | Isolation | two principals with DISTINCT missions, memory and subscriptions — no cross-visible state (D-01b) |
| D-CE-5 | Collaboration | proposal, objection, revision and handoff flow through the structured contract (D-03a) |
| D-CE-6 | Accounting | core AND minions under the SAME aggregate limit — enforced monotonically (D-10) |
| D-CE-7 | Recovery | crash injected in EACH main delegation window (D-04b) ⇒ per-table behavior, no auto-resume, no blind replay |
| D-CE-8 | Cancellation | effect already in progress ⇒ cooperative interruption; outcome NOT fabricated (D-05a) |
| D-CE-9 | Dependencies | predecessor INDETERMINATE ⇒ dependent work REFUSED (the legacy leniency is not adopted — D-05a) |
| D-CE-10 | Notifications | restart + dedup + revocation + delivery-uncertain states distinguished (D-05b/D-05c) |
| D-CE-11 | Lifecycle | shutdown during delegated missions ⇒ pending-work guard + terminal close discipline (FCL-04/C-W06) |
| D-CE-12 | Non-downgrade | governed entities are NEVER degradable to the legacy path (D-N07; `b3-6_minion_path_excluded` preserved) |

| # | Criterion | Type |
|---|---|---|
| D-INT-W1 | **Central witness (PRESERVED):** the supervision slice — Ordis supervises a delegated minion mission ACROSS A RESTART, stays responsive (D-INT-1), delivers a scoped notification on a verified terminal event (D-03), and refuses unauthorized access (D-INT-2) | central witness |

Criterion counts are NOT the final test count (sub-cases may require more
distinct tests — SPEC-C001 convention). Isolated component functioning is NOT
sufficient: the central evidence must show Ordis COMPOSING the accepted
tranches (supervise → stay responsive → survive restart → notify → refuse
unauthorized).

---

## 4. Open design questions — ALL RESOLVED by the external authority (REV-D-001-01 §1)

Recorded in §0.4 (the five the external authority decisions are normative; the lead
recommendations were substantially accepted with the normative
specifications above). No remaining open questions block rev01; any new
question arising in the contract freeze goes to the external authority (REV-D-001-02+).

---

## 5. Delivery slices — the authority-approved sequence (REV-D-001-01 §4; replaces
the rev00 proposal)

| # | Slice | Content |
|---|---|---|
| 1 | **D-S1 — Specification & Reuse Audit** | this normative revision (rev01) + REUSE-AUDIT rev01 |
| 2 | **D-S2 — Identity & Governed Delegation** | identity binding, durable admission, worker execution (governed path), supervision API |
| 3 | **D-S3 — Persistent Collaboration** | bidirectional communication, events, subscriptions, recovery |
| 4 | **D-S4 — Multichannel Readiness** | contracts, identity linking, scoped API |
| 5 | **D-S5 — Integrated Acceptance** | vertical slice, witness, fault injection, independent validation |

The slices are LOGICAL DEPENDENCIES, not a prohibition of parallelization:
after spec acceptance AND the contract freeze, the distribution between the
lead and specialized subagents will be evaluated (the external authority REV-D-001-01 §4).
**Implementation starts ONLY after spec acceptance**
(`implementation: PENDING_SPEC_ACCEPTANCE`); the existing discipline
applies: all-or-nothing patchers, targeted tests + full suite (baseline
583/579/4, the 4 environmental failures disclosed by name), independent
validation, lead-only commits/pushes with ls-remote verification.

---

## 6. Validation requirements (carried from the C-001 gates — unchanged)

- `existing_tests: PRESERVE` (baseline 583/579/4; the 4 environmental
  failures stay documented in the technical register — resolution + clean
  production-environment verification belong to the production-readiness
  gate).
- `independent_validation: REQUIRED`; `environmental_comparison: PRESERVE`;
  `flaky_test_disclosure: PRESERVE`; `conditional_test_skips: FORBIDDEN`;
  `synthetic_success_evidence: FORBIDDEN` (D-INT-7).
- `existing_primitives_reuse: REQUIRED` (REUSE-AUDIT-D001 rev01 is the
  binding inventory with the REUSE_AS_IS / REUSE_WITH_ADAPTER / LEGACY_ONLY
  / FORBIDDEN_IN_GOVERNED_MODE dispositions).
- `user_input_required: false` — the external authority is the acceptance authority; Manu is
  NOT required for operational confirmations.

*Revision 01 — targeted revision per the external authority REV-D-001-01 (six P0 findings
D-S01..D-S06 resolved; architecture ACCEPTED as the normative base; OQ-1..OQ-5
recorded as resolved; the D-CE counterexample series added; the
authority-approved slice sequence adopted). Review REV-D-001-02 pending. This
document is a SPECIFICATION: it authorizes NO implementation yet.*
