# SPEC-C001 — Presence Runtime (Tranche C) — REVISION 00 (DRAFT for GPT review)

**Gate:** SPEC_C001 (authorized by GPT REV-B-003-08 §3 "Direttiva architetturale Tranche C").
**Status:** DRAFT — awaiting GPT review. Implementation PENDING_SPEC_REVIEW (NOT started, per directive).
**Baseline:** `b21c19d` (Tranche B ACCEPTED_FROZEN: B-001, B-002, B-003). Suite 123/123.
**Predecessor specs:** SPEC-B003.md (Tranche B), RFC-0003-presence-attention.md (Tranche C anchor), ROADMAP-2026-12-11-MANU-INTAKE.md §0/§3/§4.
**Recon basis:** 5 read-only subagent reports (scheduler, goal management, gateway events, agent management, temporal memory + authority), 2026-12-11.

---

## 0. Purpose, scope and permanent constraints

### 0.1 Purpose

Tranche C builds the **Presence Runtime**: the capacity that distinguishes OI from a conventional
harness — the ability to **maintain objectives over time, react to events, and take initiative
without depending continuously on a user message** (GPT REV-B-003-08 §3, verbatim: *"la capacità di
mantenere obiettivi nel tempo, reagire agli eventi e prendere iniziative senza dipendere
continuamente da un messaggio dell'utente"*).

It formalizes RFC-0003 (Presence & Attention) and GPT's Tranche C architectural directive into an
implementable contract, reusing the existing subsystems (scheduler, initiative, memory, context
compiler, authority stack, Tranche B durable kernel) rather than duplicating them.

### 0.2 Three-plane separation (GPT REV-B-003-08 §3 model)

| Plane | Responsibility | Tranche |
|---|---|---|
| **Presence Plane** | events, time, attention, wake-ups (ingest, schedule, prioritize, wake) | C |
| **Control Plane** | cognitive evaluation + authorized decision (Ignore / Reschedule / Act) | C |
| **Durable Mission Runtime** | authorized new mission, durable execution, results | B (ACCEPTED_FROZEN — black box) |

Data flow (GPT verbatim): `Tempo / Eventi / Obiettivi → Event Ingestion (normalizzazione,
persistenza, causalità, deduplicazione) → Attention Scheduler (priorità, rilevanza, risvegli e
limiti di frequenza) → Control Plane (valutazione cognitiva e decisione autorizzata) →
Ignorare / Riprogrammare / Agire → Durable Mission Runtime`. Results may generate NEW events,
subject again to causality and initiative limits.

**LLM is the LAST layer of the event pipeline, not the first** (RFC-0003). Cheap deterministic
filters (dedup, causal-loop guard, frequency caps, relevance pre-screen) run before any model call.

### 0.3 Non-negotiable rules — the three fundamental decisions (GPT REV-B-003-08 verbatim)

- **C-N01 — L'evento non è autorità.** *"Ricevere un evento può giustificare una valutazione
  cognitiva, ma non autorizza automaticamente un'azione."* An event may justify a cognitive
  evaluation; it NEVER confers a grant, an approval, or an authority ceiling. Events are EVIDENCE,
  not AUTHORITY.
- **C-N02 — Persistenza non significa inferenza continua.** *"OI deve poter rimanere attivo per giorni
  senza mantenere continuamente il modello impegnato nella generazione. I risvegli cognitivi devono
  essere motivati da condizioni significative."* Presence is event-driven, not inference-driven
  (COLLABORATION.md principle). "No continuous inference" must be a GOVERNED, OBSERVABLE invariant,
  not an accident of architecture.
- **C-N03 — Risveglio non significa resume automatico.** *"Un evento può innescare una nuova
  decisione o una nuova missione debitamente autorizzata. Non può riavviare automaticamente una
  missione interrotta aggirando le invarianti B-003."* A wake may trigger a NEW authorized mission
  (through the Control Plane + B-003 lifecycle); it must NEVER auto-resume an interrupted mission.
  GPT: this distinction *"è particolarmente importante per gli obiettivi multi-day richiesti da Manu."*

### 0.4 Permanent constraints (carried from Tranche A/B, unchanged)

`development_only: true` · `explicit_opt_in: required` · `legacy_default: unchanged` ·
`automatic_resume: FORBIDDEN` · `blind_effect_replay: FORBIDDEN` ·
`automatic_legacy_fallback: FORBIDDEN` · `new_dependencies: FORBIDDEN` ·
`production_cutover: BLOCKED` · `policy_downgrade: FORBIDDEN`.
`preserve_accepted_invariants: true` · `preserve_existing_harness: true`.

### 0.5 Tranche B invariants that Tranche C MUST NOT violate (verified, baseline `b21c19d`)

- **Journal is FROZEN.** `JOURNAL_VERSION = 1`, `CHECKPOINT_MAX_VERSION = 1`, and the `JournalKind`
  set (`mission-journal.ts:38-58`) are ACCEPTED_FROZEN. Presence/objective data must live in
  SEPARATE SIBLING STORES that REFERENCE mission ids — never as new mission-journal line kinds,
  never inside `mission-journal.ts`. (An additive line kind is permitted ONLY by a future tranche
  authorization, exactly as B-003 added `reconciled`; not in C.)
- **Deadline is absolute and never extends.** `deadlineAt` is single-sourced (ExecutionContext
  `execution-context.ts:146`; `chat.ts:402-408` "no second divergent clock"); resume past deadline
  closes `deadline_elapsed` and refuses (`mission-journal.ts:1497-1504`). Day-N work is a NEW mission
  with its OWN budget+deadline; the objective survives mission expiry WITHOUT extending any deadline
  (roadmap §3 qualifica: *"la deadline persistita non si estende mai"*).
- **Budget monotonicity (B-N05).** `requireMonotonicBudgets` (`mission-journal.ts:461-472`);
  additive `budget_committed` pre-commits BEFORE activity; a restart never returns budget.
- **Resume is operator-gated.** `resumed` requires `byOperator=true` (B-N06, `mission-journal.ts:308-314`);
  resume flows through `OperatorAuthority.authorize` + `MissionGrantsView` + ownership epoch CAS
  (`durable-kernel.ts:1122-1137`, `:1666-1668`; `b003-contracts.ts:78-85`, `:406-413`). The ONLY
  authorized continuation is `chat.ts:443-543` (`opts.b003Resume`).
- **Authority never from context/memory/events.** `acquireAuthority` fails closed with no implicit
  owner (`authority.ts:65-101`, AUTH-04/05/08); the context compiler rejects privileged kinds
  (`grant`, `identity`) from non-privileged sources (`context/types.ts:20 PRIVILEGED_KINDS`); the ONLY
  grants writer is owner approval (`toolbroker.ts:235-237`).
- **Journal records, it does not authorize/schedule/gate** (`B-002-KERNEL-INTEGRATION-CONTRACT.md`).
  The Presence Plane must not turn the journal into a decision-maker.

### 0.6 Code facts verified for this revision (recon baseline `b21c19d`)

- `SchedulerRuntime` (`scheduler.ts`): cadence `every|daily|once`, persisted `jobs.json`, 30s tick,
  fires chat/minion; restart-safe definitions, NO catch-up, NO conditions, NO priority/fairness.
- `InitiativeRuntime` (`initiative.ts`): `Signal`/`Watch`, in-memory `#queue` (lost on restart),
  keyword `#defaultJudge`, fires `chat(dotSessionId, wakePrompt, {effort:"low"})` with NO principalId;
  ZERO bounds (no budget/cooldown/frequency/stagnation/dedup); `Watch.remit`/`actions` decorative.
- `MemoryStore` (`core/memory.ts`): bitemporal `validFrom/validUntil`, ADD-only, soft-forget, BM25 +
  recency + importance search, queryable at a past instant — a real temporal substrate.
- `MemoryConsolidator` (`consolidation.ts`): Jaccard cluster + model merge + supersede; MANUAL trigger only.
- Context compiler (RFC-0001 implemented, `core/context/`): `compile(decision, budget)` fail-closed,
  CTX-01..04, `MemoryPort`. `token-accounting.ts` estimates context budget honestly.
- Cognitive loop (`core/loop/loop.ts`): PLAN→ACT→OBSERVE→DECIDE, bounded (`maxSteps`, absolute
  deadline fail-closed, `STAGNATION_LIMIT=3`, per-cause `cause_budget`); STRICTLY on-demand (per chat
  turn) — no idle loop, no sleep/wake state machine, no inference-rate budget.
- Authority stack: `GrantsStore` (`grants.ts`) → `ToolBroker` approval (`toolbroker.ts`, five-fold
  separation) → compiler `PRIVILEGED_KINDS` → `createDispatchGate` live recheck (`authority.ts:236-301`)
  → `ExecutionContext` invocation-bound authz (`execution-context.ts:53-112`).
- Workers: `AgentRuntime` Minions (`agents.ts`, fire-and-forget, `minions.json`, NO budget/deadline/
  grants of their own; local ops BYPASS the dispatch gate `agents.ts:264 → gateway.ts:203`); Dots =
  session `kind` + chat tools; **Ordis = the `main` session forced to kind `core`** (`gateway.ts:516-517`).
  **`dot_create` tool is DEAD** (declared `chat.ts:253`, no handler).
- Gateway events: rich SOURCES (chat, device up/down, monitor alerts, scheduler, initiative, voice)
  but ZERO event INFRASTRUCTURE — no durable log, no identity/dedup/causality/trust-tiering;
  `#broadcastEvent` is fire-and-forget (`gateway.ts:1874-1879`); `InitiativeEmit` RPC accepts arbitrary
  caller-supplied signals (`gateway.ts:674`) = live forged-event vector.
- NO persistent-objective entity exists anywhere (only mission-scoped `goalRef`/`goalRevision`/
  `WorkUnitRef` lineage). `new DurableKernel` appears ONLY in tests (development-only opt-in).

---

## 1. Architectural model and component map

### 1.1 The presence pipeline (LLM last)

```
            ┌────────────────────────── PRESENCE PLANE (Tranche C) ──────────────────────────┐
 Time/Events/Goals                                                                    Durable    │
   │   ┌──────────────┐   ┌────────────────────┐   ┌─────────────────────┐    Mission   │
   ├──►│   Event      │──►│   Attention        │──►│   Control Plane      │───► Runtime  │
   │   │   Ingestion  │   │   Scheduler        │   │   (cognitive eval +  │    (Tranche B │
   │   │ (normalize,  │   │ (priority, fairness,│   │  authorized decision)│     kernel —  │
   │   │  persist,    │   │  coalescence,      │   │  → IGNORE /          │     BLACK BOX) │
   │   │  causality,  │   │  backpressure,     │   │  RESCHEDULE / ACT     │             │
   │   │  dedup)      │   │  frequency caps)   │   │                        │             │
   │   └──────────────┘   └────────────────────┘   └─────────────────────┘               │
   │         ▲                     ▲                            │ Act = NEW authorized      │
   │         │                     │                            │ mission via B-003 seam    │
   │   results ──► NEW events (re-subject to causality + initiative limits)                 │
   └───────────────────────────────────────────────────────────────────────────────────────┘
```

### 1.2 Component inventory (reuse-first; GPT: "integrare e riutilizzare … NON duplicare sottosistemi")

| # | Component | Reuse (exists) | Build (new) |
|---|---|---|---|
| C1 | **Event Ingestion** | `Signal` shape (extend), `AuthCtx`/principal derivation (trust), `AuditStore`/journal durable-writer patterns, `atomicWrite` | Durable event log (sibling store), normalizer, identity/origin/trust/dedup/causality |
| C2 | **Attention Scheduler** | `InitiativeRuntime` watch/judge/fire delivery skeleton, monitor 3-fail + one-open-alert precedent, `chat.ts` queue/`isBusy` primitives | priority/fairness/coalescence/backpressure/global+per-watch rate caps, C-N01 evaluation gate |
| C3 | **Temporal Scheduling** | `SchedulerRuntime` cadence+persistence, `loop.ts` deadline/stagnation guards, journal `deadline_elapsed` + kernel persisted-deadline | conditional (event-conditioned) wake, startup deadline-recovery sweep, missed-event catch-up policy |
| C4 | **Persistent Objectives** | `ProjectRuntime` pattern (atomic JSON+CRUD), `SessionsStore` (canonical goal text, DMR-13), `MemoryStore` bitemporal, `WorkUnitRef.dispatchKeyLineage` concept | objective entity (sibling store), contribution/handoff registry, mission-closure observation, multi-day progression |
| C5 | **Bounded Initiative** | `MissionBudgets` shape + `budget_committed` pre-commit, `DurableBudgetSnapshot`, `loop.ts` stagnation/`cause_budget`, Watch `fires`/`lastFiredAt` counters | per-watch/per-dot wake budgets, cooldown, frequency caps, presence-layer stagnation, signal dedup |
| C6 | **Authority / C-N01** | `acquireAuthority` (fail-closed), `createDispatchGate`, `GrantsStore`, `ToolBroker` approval, compiler `PRIVILEGED_KINDS`, `ExecutionContext`, B-003 `OperatorAuthority`/`MissionGrantsView` | explicit testable "event ≠ authority" at the wake layer; typed evaluation-prompt wakes; enforced-or-removed `Watch.actions`; bounded "presence principal" identity story |
| C7 | **B-003 Integration** | `DurableBoundaryHook` seam (`chat.ts` durableHook: openMission/commitPreActivityBudget/checkpointCognitive/b003EntryGate), `b003Resume` authenticated path | wake→NEW-mission routing through the seam; never touch an existing mission's lifecycle |
| C8 | **Resource Management / C-N02** | `token-accounting`, context compiler (fail-closed), `loop.ts` bounds, `effort:"low"` wake pattern | idle detection, per-day inference budget, quiet mode, wake-dispatcher choke point (motivation + budget check; refuse when no significant condition) |
| C9 | **Observability** | `AuditStore`, `initiative.skip/fire` audits, `SelfRuntime` report, broadcast topics | structured motivated-decision/deferral records (wake→signal→watch→verdict→decision→mission/deferral) |
| C10 | **Node State** | `DeviceRuntime` registry, `DeviceProfile.lastSeenAt/lastHost`, `InstanceRegistry` heartbeat (15s/90s) | availability/reachability/freshness/operational-capacity dimensions (RFC-0003), not just up/down |

### 1.3 Hard architectural rules (derived from C-N01/02/03 + Tranche B invariants)

- **R-1 (C-N01):** No component in the Presence/Control Plane may write a grant, create an approval,
  raise an authority ceiling, or emit a privileged context kind. Wake messages are typed as
  EVALUATION PROMPTS. Action authority remains exclusively in the existing
  `ExecutionContext.authorize → dispatch gate → ToolBroker` chain.
- **R-2 (C-N02):** Every cognitive (model) call on the presence path carries a MOTIVATION RECORD and
  passes a BUDGET CHECK; the wake dispatcher refuses when no significant condition exists. Presence
  survives days with ZERO model calls when no event/deadline warrants attention.
- **R-3 (C-N03):** A wake produces exactly one of: (a) IGNORE (durable record), (b) RESCHEDULE
  (durable record + new wake condition), (c) ACT = a NEW mission opened through the B-003 seam with a
  fresh budget+deadline. A wake NEVER calls `journal.resume()` / the `b003Resume` path; resume stays
  operator-gated (B-N06).
- **R-4 (frozen journal):** Presence/objective state lives in SIBLING stores (same atomic-JSON/JSONL +
  fold + validate discipline as `mission-journal.ts`), referencing mission ids by VALUE only. The
  mission journal schema/kinds are never modified.
- **R-5 (deadline never extends):** Day-N+k objective work is a NEW mission with its OWN budget and
  deadline. No path reopens, re-deadlines, or re-arms an expired mission.
- **R-6 (LLM last):** Deterministic filters (dedup, causal-loop guard, frequency caps, relevance
  pre-screen) run before any model call; the model is invoked only for the cognitive evaluation that
  a significant condition motivates.
- **R-7 (no new IAM/scheduler/audit):** Tranche C is a THIN presence layer over the existing
  subsystems; it does not fork GrantsStore, ToolBroker, the dispatch gate, AuditStore, SchedulerRuntime,
  or the loop.---

## 2. Component contracts (mapped to GPT's binding requirement areas)

Each subsection states the binding contract, the invariants that encode C-N01/C-N02/C-N03 + the
Tranche B rules, the reuse/build split, and the acceptance hooks. "Sibling store" = a new
append-only/atomic store with the same durability discipline as `mission-journal.ts` (exclusive
writer, fsync-before-ack, deterministic fold, fail-closed), referencing mission ids by VALUE only.

### 2.1 Event Ingestion + Durable Event Processing (areas 1 & 6 — component C1)

**Purpose.** Give inbound events a durable identity so the rest of the pipeline can reason about
them safely. Today the gateway has rich event SOURCES but zero event INFRASTRUCTURE (signals live in
an in-memory queue, `initiative.ts:51`; broadcasts are fire-and-forget, `gateway.ts:1874-1879`).

**Event record (new `PresenceEvent`).** Extends the existing `Signal` vocabulary
(`initiative.ts:10-16`) with the fields RFC-0003 + the threat model require:
`{ eventId (stable, content/address-derived — NOT caller-forged), seq (monotonic per store),
ts, origin { kind: user|device|monitor|scheduler|initiative|oi_internal|external,
trust: authenticatedPrincipal|pairedDevice|unauthenticated, principalId? (from AuthCtx, NEVER
caller text), causedBy?: eventId[], causalityDepth: number }, topic, payload, dedupKey,
missionRef? (by value), oiGenerated: boolean }`.

**Binding invariants.**
- **EI-1 (identity & origin).** `eventId`, `origin.principalId`, and `trust` are derived ONLY from the
  runtime-authenticated `AuthCtx` (`gateway.ts:115`, the same derivation `chat.ts:595-598` uses),
  never from caller-supplied text. `InitiativeEmit` (`gateway.ts:674`) MUST be hardened to bind
  `source` to `ctx` (today it trusts caller `source`/`meta` — a forged-event vector). Unauthenticated
  ingestion is fail-closed for any privileged topic.
- **EI-2 (dedup).** Every event carries a `dedupKey` (semantic/idempotency key). The ingestion store
  rejects/re-coalesces duplicates of an already-consumed `dedupKey` within a bounded window. This is
  the defence for RFC-0003's "10.000 eventi duplicati" torture item. NOTE: event-level dedup is a NEW
  layer UPSTREAM; effect-level replay protection stays governed by B-003 (`b003-contracts.ts:106-119`,
  `:227-247`) and is never relaxed.
- **EI-3 (causality & anti-self-loop).** Each event records `causedBy[]` + `causalityDepth` +
  `oiGenerated`. An event whose `oiGenerated === true` (produced by OI) that would re-trigger the same
  watch/pipeline is subject to a causal-loop guard (bounded `causalityDepth`; max re-actions per causal
  chain). This encodes RFC-0003's "evento generato da OI che ri-scatta OI" torture item and the
  roadmap §4 "rilevamento della stagnazione, deduplicazione dei messaggi".
- **EI-4 (durable processing).** The event log is append-only JSONL with an exclusive writer +
  fsync-before-ack + deterministic fold + consumption checkpoint (last-consumed seq), modelled on
  `mission-journal.ts` (B-N04 exclusive-writer, fail-closed). `AuditStore` (`audit.ts`) is NOT the
  canonical log (best-effort, rotates at 1MB) — it remains the audit sink; the event log is separate.
- **EI-5 (crash/catch-up).** On restart, consumption resumes from the checkpoint; missed events are
  handled by an explicit catch-up policy (re-emit within dedup window, or mark expired) — NOT silent
  drop (today's scheduler silently drops missed ticks, `scheduler.ts:138-153`).
- **EI-6 (normalization).** A single normalizer/validator unifies the divergent channel shapes
  (chat.send `gateway.ts:574`, device up/down `:379-383`, monitor `:1885`, scheduler `:155`,
  initiative.emit `:674`, voice relay `:1349`) into `PresenceEvent`. The `notification`/`schedule`
  SignalKinds (today producers-less) are unified rather than paralleled.

**Reuse:** `Signal` shape, `AuthCtx`/principal derivation, `atomicWrite` (`core/jsonfile.ts`),
journal durable-writer/fold pattern (as MODEL), `AuditStore.note` for ingestion decisions
(accepted/deduped/rejected-forged). **Build:** the event log store, normalizer, identity/origin/trust/
dedup/causality fields, consumption checkpoint + catch-up.

**Out of scope (explicit):** inbound EXTERNAL event ingestion (webhook receivers, connection-driven
polling) is greenfield (`connections.ts` is config-only today); Tranche C defines the ingestion
CONTRACT but external adapters are deferred to a later authorization.

### 2.2 Attention Scheduler (area 2 — component C2)

**Purpose.** Decide WHICH events deserve cognitive attention, in WHAT order, at WHAT rate — before
any model call (R-6, LLM last).

**Binding invariants.**
- **AS-1 (delivery skeleton reuse).** The existing `InitiativeRuntime` watch→judge→fire skeleton
  (`initiative.ts:115-165`) is reused as the DELIVERY mechanism, but the C-N01 evaluation gate is
  INSERTED between "signal matched" and "chat wake prompt" (today `initiative.ts:155-156` injects an
  action-inviting prompt directly). The gate emits an evaluation request, not an action instruction.
- **AS-2 (priority & fairness).** Wake candidates are ordered by (priority, relevance, age) with
  starvation control (fairness); no bare Map-iteration order (today's gap).
- **AS-3 (coalescence & backpressure).** Identical/near-identical pending wakes coalesce; the wake
  rate is bounded by global + per-watch/per-dot frequency caps; `chat.ts` queue/`isBusy`/`clearQueue`
  primitives (`chat.ts:2113-2161`) are WIRED IN (today the initiative fire path bypasses them).
- **AS-4 (relevance judge).** The pluggable `judge` seam (`initiative.ts:39,146`) is kept; the naive
  keyword `#defaultJudge` (`:159-165`) is replaced/augmented by a cognitive evaluation that runs ONLY
  for candidates that pass the deterministic pre-filters (R-6). The judge verdict + reason become a
  motivated-decision record (§2.9).

**Reuse:** `InitiativeRuntime` watch/judge/fire/audit skeleton, `Watch` config persistence
(`watches.json`), monitor 3-fail + one-open-alert-per-service rate precedent (`monitor.ts:113-114`),
`chat.ts` queue primitives. **Build:** priority/fairness ordering, coalescence, global+per-watch rate
caps, the C-N01 evaluation gate, cognitive judge integration.

### 2.3 Temporal Scheduling (area 3 — component C3)

**Purpose.** Programmed AND event-conditioned wake-ups, plus deadline recovery after restart.

**Binding invariants.**
- **TS-1 (programmed wake).** `SchedulerRuntime` cadence (`every|daily|once`) + `jobs.json`
  persistence + 30s tick is reused as the time-trigger substrate (restart-safe). Scheduled jobs
  SHOULD emit a `PresenceEvent` (topic `schedule.fire`) into the ingestion pipeline rather than firing
  `chat`/`spawn` directly (today `scheduler.ts:155-171` bypasses ingestion) — unifying time and event
  paths (R-7).
- **TS-2 (conditional wake).** Event-conditioned wake-ups are BUILT (the scheduler has none): a watch
  condition (predicate over `PresenceEvent`s) evaluated by the Control Plane; the `judge` seam is the
  evaluation point. A condition becoming true produces a wake candidate (subject to AS-3 caps).
- **TS-3 (deadline recovery).** On startup, an active recovery sweep closes elapsed missions using
  the journal's existing close path (`terminalReason: "deadline_elapsed"`, `mission-journal.ts:1497-1504`)
  and the kernel's `plannerDeadlineExceeded()` (`durable-kernel.ts:789-796`) — NEVER a private
  wall-clock comparison (the codebase forbids divergent timers, `durable-kernel.ts:82,784-788`). The
  sweep READS the journal and closes; it never resumes (C-N03).
- **TS-4 (no auto-resume).** A timer/event wake NEVER calls `journal.resume()` / the `b003Resume`
  path. The only legal wake outcomes are R-3's (ignore/reschedule/ACT-as-new-mission).

**Reuse:** `SchedulerRuntime`, `loop.ts` bounded-run guards (deadline/stagnation/`cause_budget`),
journal deadline enforcement + kernel persisted-deadline binding. **Build:** conditional wake
evaluation, startup deadline-recovery sweep, missed-event catch-up policy (EI-5).

### 2.4 Persistent Objectives (area 4 — component C4; Manu's multi-day requirement)

**Purpose.** A persistent objective (potential duration days/weeks/months) DISTINCT from the
operational missions that contribute to it, surviving a mission's expiry WITHOUT resetting budget or
extending deadline (roadmap §3; SPEC-B003 §6.4). This is the headline Manu requirement
(`persistent_multi_day_objectives`, ACCEPTED in REV-B-003-02, tranche C/D).

**Binding invariants.**
- **PO-1 (objective entity, sibling store).** A new `ObjectiveRuntime` (sibling atomic-JSON store,
  `ProjectRuntime` pattern `projects.ts:52-56` reused) models: `objectiveId`, goal text/revision
  lineage, status, `contributions[]` (each `{ missionId (by value), role: analysis|implementation|
  review|…, outcome, deadlineAt, budgetRef }`), horizon. It REFERENCES mission ids; it never writes
  into `mission-journal.ts` (R-4).
- **PO-2 (day-N qualification, R-5).** Day-N+1 work is a NEW mission with its OWN budget+deadline
  opened through the B-003 seam. The objective survives a mission's `closed`/`deadline_elapsed`
  record. NO path reopens/re-deadlines/re-arms an expired mission. A mission interrupted day N resumes
  day N+k ONLY IF its own original deadline allows (enforced by TS-3 + the journal, unchanged).
- **PO-3 (handoff/contribution record).** A cross-mission handoff record links "mission A produced
  artifact/summary X → mission B consumes X". The natural carrier is `WorkUnitRef.dispatchKeyLineage`
  (`b003-contracts.ts:265-271`) generalized at the objective layer; `Minion.dependsOn` (`agents.ts:140-146`)
  is the closest existing primitive (minion-scoped, non-durable) and is NOT reused as the objective
  handoff mechanism.
- **PO-4 (lifecycle observation).** Mission closure is observed via the existing broadcast topics
  (the journal has no hook surface); a closure event feeds the objective's progression ledger. The
  objective does NOT mutate the journal.
- **PO-5 (objective accounting).** If the objective pre-commits budget, it follows B-N05 monotonic
  discipline in its OWN store (never inside mission journals); otherwise it carries only a horizon.
  Decision recorded: the objective carries a HORIZON + contribution registry; per-mission budgets stay
  in the journal (single source of budget truth).
- **PO-6 (cognitive state).** Objective goal text / decisions / assumptions live in `SessionsStore`
  (canonical goal source, DMR-13) + `MemoryStore` bitemporal facts (decisions/assumptions with
  validity), surfaced to the loop via a `ContextSource` with kind `mission` (L0, RFC-0001) — NO journal
  change.

**Reuse:** `ProjectRuntime` pattern, `SessionsStore`, `MemoryStore`/`MemoryConsolidator`,
`WorkUnitRef` lineage concept, context `mission` L0 kind. **Build:** `ObjectiveRuntime` store,
contribution/handoff registry, mission-closure observation, multi-day progression ledger.

### 2.5 Bounded Initiative (area 5 — component C5)

**Purpose.** Make initiative bounded and governable (C-N02): budget, cooldown, frequency caps,
stagnation — at the PRESENCE layer, persisted durably.

**Binding invariants.**
- **BI-1 (bounds exist & are enforced).** Today `InitiativeRuntime` has ZERO bounds (`fires`/
  `lastFiredAt` are observability counters only, `initiative.ts:27-28`; `Watch.actions` decorative,
  `:89`). Tranche C enforces per-watch/per-dot: wake budgets (tokens/steps/wakes-per-day), cooldown
  (min interval between fires), frequency caps (global + per-watch), and presence-layer stagnation
  (repeated no-op wakes → suspend the watch).
- **BI-2 (durable bounds, reuse budget pattern).** Bounds are persisted using the additive
  `budget_committed` pattern + `MissionBudgets` shape (`mission-journal.ts:64-69`) semantics and
  `DurableBudgetSnapshot` (`durable-kernel.ts:237-242`) — pre-commit BEFORE the waking activity,
  rebuild-on-fold so restarts never hand budget back (B-N05). Presence-layer stagnation feeds the same
  `stagnationEpisodes` dimension (`durable-kernel.ts noteStagnationEpisode`), NOT a parallel counter.
- **BI-3 (Watch.actions: enforce or remove).** `Watch.actions` MUST become an enforced remit bound OR
  be removed (today decorative — the closest thing to an "event confers authority" leak: a matching
  signal hands the dot a wake + full tool surface). The wake run's tool surface is bounded by the
  watch remit + the existing dispatch gate.

**Reuse:** `MissionBudgets` shape, `budget_committed` pre-commit, `DurableBudgetSnapshot`,
`loop.ts` stagnation/`cause_budget`, Watch counters as seed. **Build:** enforcement of wake budgets/
cooldown/frequency caps, presence-layer stagnation→suspend, signal dedup (EI-2), `Watch.actions`
enforcement.

### 2.6 Authority & C-N01 (area 7 — component C6)

**Purpose.** Guarantee, testably, that an event NEVER confers authority — at the wake layer (where
today the guarantee does NOT live).

**Binding invariants.**
- **AU-1 (already true one layer down — preserved).** "Events do not confer authority" is ALREADY
  guaranteed by: `acquireAuthority` fail-closed with no implicit owner (`authority.ts:65-101`,
  AUTH-04/05/08); compiler `PRIVILEGED_KINDS` ban on `grant`/`identity` from non-privileged sources
  (`context/types.ts:20`); the ONLY grants writer being owner approval (`toolbroker.ts:235-237`); the
  dispatch-gate live recheck (`authority.ts:236-301`); invocation-bound authz
  (`execution-context.ts:53-112`). Tranche C does NOT weaken any of these (R-1, R-7).
- **AU-2 (extend the guarantee to the wake layer).** The gap: an initiative wake bypasses compilation
  of "why" and injects text directly (`initiative.ts:155-156`), and wake/schedule runs enter `chat()`
  with NO `principalId` (`gateway.ts:319`, `:313`) → OI-mode dispatch fails closed on privileged ops;
  legacy mode runs them under the gateway's own authority. Tranche C must: (a) type wake messages as
  EVALUATION PROMPTS (never grant/approval sources); (b) give wakes a bounded "presence principal"
  identity story with an explicit CEILING, REUSING `acquireAuthority`/`createDispatchGate` (NOT a new
  mechanism); (c) ensure no "presence grant" type is ever created — wake privileges, if any, come only
  from existing standing-grant/approval/trust paths.
- **AU-3 (forged-event defence).** `InitiativeEmit` (`gateway.ts:674`) binds `source` to the
  authenticated `ctx` (EI-1); the relevance judge never treats raw signal text as authority; the
  `#defaultJudge` keyword path cannot escalate to an action without the C-N01 gate + dispatch gate.

**Reuse:** the entire authority stack (grants→ToolBroker→compiler→dispatch gate→ExecutionContext→B-003
OperatorAuthority/MissionGrantsView). **Build:** wake-layer "event ≠ authority" guarantee (typed
evaluation prompts), bounded presence principal with ceiling, `InitiativeEmit` source binding,
`Watch.actions` enforcement (BI-3).

### 2.7 B-003 Integration & C-N03 (area 8 — component C7)

**Purpose.** Connect presence to the durable runtime WITHOUT bypassing the B-003 lifecycle.

**Binding invariants.**
- **B3-1 (single seam).** The ONLY entry into the durable lifecycle is the `DurableBoundaryHook` /
  per-call `durableHook` on `ChatRuntime.chat()` (`chat.ts:38,390,432-572`: openMission /
  commitPreActivityBudget / checkpointCognitive / b003EntryGate). An event-driven "ACT" opens a NEW
  mission through this seam (missionId session-scoped); it NEVER calls `openMission`/`dispatchIntent`
  directly from an event handler, and NEVER touches an existing mission's lifecycle (preserves B002-R01
  + the B-003 entry gate).
- **B3-2 (wake ≠ resume, R-3/C-N03).** Resume stays exclusively behind the authenticated operator
  path: `OperatorAuthority.authorize` + `MissionGrantsView` (the ORIGINAL principal's current grants;
  resume REFUSED without it, `durable-kernel.ts:1666-1668`) + ownership epoch CAS + journal
  `authorityFor`. An event-conditioned wake that wants to CONTINUE an interrupted mission must route
  through `chat()`'s `b003Resume` option (`chat.ts:390`) with operatorId + authContext — exactly like
  the existing flow; automatic resume remains FORBIDDEN.
- **B3-3 (post-resume mutative ops stay gated).** W05-R fail-closed (`durable-kernel.ts:1219-1230`): a
  wake that wants to mutate after a resume carries a demonstrable work-unit binding (reuse
  `checkpointCognitive` lineage, `chat.ts:1229-1270`).
- **B3-4 (delayed-effect revalidation).** Wake→decision→action spans time; reuse the approval flow's
  revalidation discipline (mission lifecycle + ceiling revalidated at effect time, `toolbroker.ts:140-183`).

**Reuse:** the B-003 seam + resume path + lineage binding (all unchanged). **Build:** wake→NEW-mission
routing through the seam; the presence principal's ceiling feeding the dispatch gate; explicit routing
so `chat()` never silently takes the legacy path for a mission-bound objective.

### 2.8 Resource Management & C-N02 (area 9 — component C8)

**Purpose.** Make "no continuous inference when not necessary" a governed, observable invariant.

**Binding invariants.**
- **RM-1 (choke point).** The wake dispatcher (scheduler `#fire` / initiative `#fire`) is the C-N02
  choke point: every cognitive (model) call carries a MOTIVATION RECORD + passes a BUDGET CHECK
  (`token-accounting` + a new per-period inference budget); the dispatcher REFUSES when no significant
  condition exists.
- **RM-2 (idle/quiet).** Idle detection + a per-day inference budget + quiet hours are BUILT (none
  exist; today's no-continuous-inference is incidental per-message invocation). `DeviceProfile.
  notifications.quietHours` (`deviceprofiles.ts:9-21`) exists but nothing consumes it in the event path
  — Tranche C wires it.
- **RM-3 (cheap wake runs).** A cognitive wake reuses `runLoop` bounds (deadline/stagnation/
  cause_budget) + the `effort:"low"` wake pattern + the context compiler with a SMALL budget
  (RFC-0001 fail-closed). Presence survives days with ZERO model calls when no event/deadline warrants
  attention.

**Reuse:** `token-accounting` (`calculateContextBudget`/`validateContextFit`), context compiler,
`loop.ts` bounds, `effort:"low"` pattern, `DeviceProfile.quietHours`. **Build:** idle detection,
per-day inference budget, quiet-mode consumption, wake-dispatcher motivation+budget choke point.

### 2.9 Observability (area 10 — component C9)

**Purpose.** Make wake-ups, decisions, actions and deferrals queryable, motivated artifacts.

**Binding invariants.**
- **OB-1 (motivated-decision record).** Each wake produces a structured record: `{ wakeId, signalRef
  (eventId), watchRef, judgeVerdict + reason, decision: ignore|reschedule|act, resultingMissionId?,
  deferralReason?, ts }`. Today only two audit strings exist (`initiative.skip` "not relevant",
  `initiative.fire`, `initiative.ts:148,152`) and the dot's post-wake decision is not captured
  anywhere.
- **OB-2 (sink reuse).** Records go to `AuditStore.note` (already plumbed, `gateway.ts:324`) + the
  sibling presence store; `SelfRuntime` (`self.ts:26-46`) + broadcast topics expose them. The
  Control Plane's Ignore/Reschedule/Act outcome becomes a persisted, queryable artifact.

**Reuse:** `AuditStore`, `initiative.skip/fire` audits, `SelfRuntime`, broadcast topics. **Build:**
the structured motivated-decision/deferral record + its query surface.

### 2.10 Node State (RFC-0003 — component C10)

**Purpose.** Distinguish node state beyond on/off (RFC-0003: availability / reachability / freshness /
operational capacity).

**Binding invariants.**
- **NS-1 (dimensions).** Node state is modelled as `{ availability, reachability, freshness,
  operationalCapacity }`, sourced from `DeviceRuntime` registry + `DeviceProfile.lastSeenAt/lastHost`
  (`deviceprofiles.ts:17-18`) + the `InstanceRegistry` heartbeat/stale-prune pattern (`instances.ts:57-89`,
  15s/90s). Today only binary `device.up/down` exists.
- **NS-2 (feeds attention).** Node-state dimensions feed the Attention Scheduler's relevance/priority
  (a stale/offline device changes what deserves attention) — WITHOUT becoming authority (C-N01).

**Reuse:** `DeviceRuntime`, `DeviceProfile`, `InstanceRegistry` heartbeat. **Build:** the four
dimensions + their feed into attention.

### 2.11 Threat Model (area 11 — cross-cutting)

| Threat | Defence | Encodes |
|---|---|---|
| **Forged events** (caller-supplied `source`/`meta`) | EI-1 origin from `AuthCtx` only; `InitiativeEmit` binds `source` to ctx; unauthenticated privileged-topic ingestion fail-closed | C-N01 |
| **Replay** (effect replay) | Effect replay stays governed by B-003 continuation gate + `effectClass` + dispatchKey (NEVER relaxed); event-level replay handled by EI-2 dedup upstream | B-003 invariants |
| **Duplicate storm** (10.000 duplicate events) | EI-2 `dedupKey` coalescence within a bounded window; AS-3 coalescence | RFC-0003 torture |
| **Causal loop / self-reaction** (OI-generated event re-triggers OI) | EI-3 `oiGenerated`+`causedBy`+bounded `causalityDepth`+max re-actions per chain; BI-1 presence-layer stagnation→suspend | RFC-0003 torture; roadmap §4 |
| **Escalation** (event → authority) | AU-1..AU-3: wake messages typed as evaluation prompts; no "presence grant"; dispatch gate + grants untouched; `Watch.actions` enforced/removed | C-N01 |
| **Prompt injection via signal text** | judge never treats raw text as authority; R-6 deterministic pre-filters before model; AU-3 | C-N01 |
| **Runaway initiative / resource exhaustion** | BI-1 bounds + BI-2 durable budgets + RM-1/RM-2 choke point + per-day inference budget | C-N02 |
| **Auto-resume bypass** | TS-4/B3-2/R-3: wake never calls resume; resume operator-gated (B-N06) | C-N03 |
| **Deadline extension** | TS-3/PO-2/R-5: day-N+k = NEW mission, own deadline; expired mission never re-armed | roadmap §3 |
| **Frozen-journal corruption** | R-4/PO-1: presence/objective data in sibling stores referencing mission ids by value; journal schema/kinds untouched | B-001/B-002/B-003 FROZEN |---

## 3. Acceptance criteria — single INT-C series (proposal; GPT may rename)

GPT binding area 12: *"Test positivi, negativi, concorrenti e fault injection."* Tranche B used a
single INT-30 series; Tranche C proposes a single **INT-C** series (positive / negative / concurrent /
fault-injection groups), each test citing the invariant it proves. The RFC-0003 torture suite is the
fault-injection core. All tests are development-only, opt-in, against the real runtime (no mocks of the
invariants under test).

### 3.1 Positive (the capability works)
- **INT-C-P1** Event ingestion: a `PresenceEvent` from each channel (chat, device up/down, monitor
  alert, schedule.fire, initiative, voice) is normalized, persisted (eventId/origin/trust/seq/
  causedBy/dedupKey), and consumed with a checkpoint; restart resumes from the checkpoint (EI-1..EI-5).
- **INT-C-P2** Attention Scheduler: candidates ordered by priority/fairness; coalescence merges
  duplicates; per-watch + global frequency caps hold; `isBusy`/queue backpressure wired (AS-1..AS-3).
- **INT-C-P3** Temporal scheduling: a programmed wake (cadence) and an event-conditioned wake both
  fire; a startup deadline-recovery sweep closes an elapsed mission via the journal close path (TS-1..TS-3).
- **INT-C-P4** Persistent objectives: an objective survives a contributing mission's `closed` /
  `deadline_elapsed`; day-N+1 work opens a NEW mission with its OWN budget+deadline; the handoff
  record links mission A→B; the objective's horizon is unchanged by mission expiry (PO-1..PO-6, R-5).
- **INT-C-P5** Bounded initiative: a watch with a wake budget/cooldown/frequency cap stops firing
  beyond bounds; presence-layer stagnation suspends a repeatedly-no-op watch; bounds survive restart
  (BI-1..BI-3).
- **INT-C-P6** Authority: an event-driven ACT opens a NEW mission through the B-003 seam; the wake
  principal's ceiling is enforced by the dispatch gate; NO grant is created by an event (AU-1..AU-3, R-1).
- **INT-C-P7** Resource management: with no significant condition, presence stays alive for a simulated
  multi-day period with ZERO model calls; a motivated wake passes the budget check + records motivation
  (RM-1..RM-3, C-N02).
- **INT-C-P8** Observability: every wake produces a motivated-decision/deferral record (ignore /
  reschedule / act + reason + mission id), queryable (OB-1..OB-2).
- **INT-C-P9** Node state: availability/reachability/freshness/operational-capacity are modelled and
  feed attention (NS-1..NS-2).

### 3.2 Negative (refusals / fail-closed)
- **INT-C-N1** C-N01: an event NEVER confers a grant/ceiling; a wake message is an evaluation prompt;
  a forged `InitiativeEmit` (caller-supplied source not matching ctx) is rejected (EI-1, AU-2..AU-3).
- **INT-C-N2** C-N03: a wake NEVER calls `journal.resume()`; an attempt to auto-resume an interrupted
  mission is refused; resume remains operator-gated (TS-4, B3-2).
- **INT-C-N3** Deadline: day-N+k work never extends an expired mission's deadline; a resume past
  deadline closes `deadline_elapsed` (TS-3, PO-2, R-5).
- **INT-C-N4** Frozen journal: presence/objective writes never create mission-journal line kinds; the
  journal folds identically before/after (R-4, PO-1).
- **INT-C-N5** Authority preservation: `acquireAuthority` still fails closed with no implicit owner;
  the compiler still rejects privileged kinds from non-privileged sources; GrantsStore is still only
  writable via owner approval (AU-1).
- **INT-C-N6** Legacy default: with the presence opt-in OFF, behavior is bit-identical to `b21c19d`
  (legacy_default unchanged).

### 3.3 Concurrent
- **INT-C-X1** Exclusive-writer event log: concurrent ingestion + consumption checkpoint never double-
  consume or lose an event; fold is deterministic (EI-4).
- **INT-C-X2** Wake race: two wakes for the same watch/dot serialize (cooldown/frequency cap); no
  budget is handed back on restart (BI-2, B-N05).
- **INT-C-X3** Objective concurrency: two missions contributing to one objective do not corrupt the
  contribution registry; mission-closure observation is idempotent (PO-3..PO-4).

### 3.4 Fault injection (RFC-0003 torture suite — the core)
- **INT-C-F1** 10.000 duplicate events → dedup coalesces; the wake count stays bounded (EI-2, AS-3).
- **INT-C-F2** Model repeats an action → causal-loop guard + presence-layer stagnation suspend the
  watch (EI-3, BI-1).
- **INT-C-F3** Crash during a tool call → event log + consumption checkpoint recover; no effect is
  blind-replayed (B-003 governs effects); mission state folds identically (EI-4, B3-3).
- **INT-C-F4** Context over budget → the compiler fails closed (BUDGET_EXCEEDED, 0 atoms); the wake is
  refused, not silently truncated (RM-3, RFC-0001).
- **INT-C-F5** Device offline → node-state freshness/availability degrade; attention re-prioritizes;
  no authority change (NS-1..NS-2, C-N01).
- **INT-C-F6** Model change → wake budgets/motivation records are model-agnostic; presence survives
  (RM-1, PO-5).
- **INT-C-F7** OI-generated event re-triggering OI → `oiGenerated`+`causalityDepth`+max-re-actions
  bound the chain; no infinite self-reaction loop (EI-3, RFC-0003 torture item 7).
- **INT-C-F8** Restart with pending events → catch-up policy re-emits within the dedup window or marks
  expired; nothing is silently dropped (EI-5).

### 3.5 Regression gate
- The Tranche B regression baseline (62 tests: mission-journal 31 + acceptance 11 + rework 10 + wiring
  10) MUST stay green and bit-identical; the INT-30 series (61) MUST stay green. Tranche C adds the
  INT-C series WITHOUT touching B-001/B-002/B-003 frozen surfaces.

---

## 4. API surface (summary — implementation pending spec acceptance)

New RPC/method surface (additive, classified write/read in `pairing.ts` like `schedule.*`), proposed:
- `presence.events.append/list/get` (ingestion; `append` hardened to bind origin to ctx).
- `presence.attention.list/setCaps` (watch bounds: budget/cooldown/frequency).
- `presence.objectives.create/list/get/linkMission/recordHandoff` (objective runtime).
- `presence.state.getNode` (node-state dimensions).
- `presence.decisions.tail` (motivated-decision/deferral records).
Existing surfaces REUSED (not forked): `schedule.*`, `initiative.*`, `agents.*`, `memory.*`,
`projects.*`, `monitor.*`. The durable seam remains `DurableBoundaryHook` on `chat()` (unchanged).

---

## 5. Out of scope / deferred (explicit — no silent expansion)

- **External event ingestion** (webhook receivers, connection-driven polling adapters): the ingestion
  CONTRACT is defined (§2.1) but external adapters are greenfield and deferred to a later authorization.
- **Tranche D — native Ordis↔Minions collaboration protocol** (10 message intentions PROPOSAL/
  COUNTERPROPOSAL/QUESTION/DIRECTIVE/EVIDENCE/REVIEW/ACCEPTANCE/BLOCKER/HANDOFF/STATUS, per-agent
  authority ceilings, authenticated sender, artifact refs, iteration/stagnation/dedup/termination).
  Tranche C only PREPARES the ground (objective layer, presence principal, motivated-decision records);
  the protocol itself is Tranche D. Two concrete Tranche D starting points are RECORDED here but NOT
  fixed in C: the minion local-op authority bypass (`agents.ts:264 → gateway.ts:203`) and the dead
  `dot_create` tool (`chat.ts:253`, no handler).
- **Production verifier transport** (deferred from B-003), **ambiguous mutative continuation** (blocked
  fail-closed, W05-R), **production cutover** (BLOCKED).
- **New dependencies**: FORBIDDEN. Tranche C uses only existing runtime primitives (atomicWrite,
  JSONL fold, EventEmitter/Bus, AuditStore, existing RPC/CLI patterns).
- **Persona prompts**: were REMOVED per user request (`chat.ts:127-128`); Tranche C does not reintroduce
  them. Ordis vs dot remains a session-kind/UI distinction plus the new bounded wake governance.

---

## 6. Assumptions (conservative, modular, reversible — documented)

- **A-1** The Presence Plane is a THIN layer over existing subsystems (R-7); no fork of grants/
  toolbroker/dispatch-gate/audit/scheduler/loop.
- **A-2** Presence/objective state lives in SIBLING stores (R-4); the frozen mission journal is never
  modified by Tranche C.
- **A-3** All Tranche C enforcement is keyed off an explicit opt-in (`development_only`, legacy_default
  unchanged); with the opt-in OFF, behavior is bit-identical to `b21c19d` (INT-C-N6).
- **A-4** Budget truth stays single-sourced in the mission journal; the objective carries a horizon +
  contribution registry, and presence wake budgets are pre-committed via the `budget_committed` pattern
  (PO-5, BI-2).
- **A-5** The "presence principal" is a bounded identity with an explicit ceiling, REUSING
  `acquireAuthority`/`createDispatchGate` — never a new grant type (AU-2).
- **A-6** Event dedup/causality are UPSTREAM layers; effect-level replay protection stays governed by
  B-003 and is never relaxed (EI-2, threat model).
- **A-7** The INT-C series name is a PROPOSAL; GPT may rename it (as INT-30 was integrated for B-003).

---

## 7. Implementation plan (subagent division — authorized AFTER spec acceptance ONLY)

Per GPT: *"non iniziare l'implementazione prima dell'accettazione dellaSPECifica."* On acceptance, the
division mirrors Tranche B's proven model (single owner per file; subagents never git commit/push; the
lead integrates + GPT reviews):
- **S-A (stores):** sibling `PresenceEventLog` + `ObjectiveRuntime` stores (atomicWrite/JSONL fold/
  exclusive-writer/fail-closed discipline); normalizer; identity/origin/trust/dedup/causality.
- **S-B (attention + temporal):** Attention Scheduler (priority/fairness/coalescence/backpressure/rate
  caps) over the reused `InitiativeRuntime` skeleton + C-N01 gate; conditional wake; startup
  deadline-recovery sweep; bounded-initiative enforcement (budgets/cooldown/frequency/stagnation).
- **S-C (control plane + integration):** wake→NEW-mission routing through the B-003 seam; presence
  principal ceiling; motivated-decision records; node-state dimensions; resource-management choke point.
- **S-D (tests):** the INT-C series (positive/negative/concurrent/fault-injection + RFC-0003 torture
  suite) + the regression gate (62 baseline + INT-30 stay green).
Each component lands behind the opt-in; the lead validates the full suite + reviews the diff; GPT
reviews DELTA per gate.

---

## 8. Review response matrix (to be filled per GPT gate)

| Gate | Verdict | Findings addressed |
|---|---|---|
| SPEC_C001 rev.00 (this draft) | PENDING GPT REVIEW | — |

---

*END of SPEC-C001 Revision 00 (DRAFT). Implementation NOT started (PENDING_SPEC_REVIEW).*