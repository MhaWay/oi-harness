# SPEC-C001 — Presence Runtime (Tranche C) — REVISION 02 (targeted revision per the external authority REV-C-001-02)

**Gate:** SPEC_C001 (authorized by the external authority REV-B-003-08 §3 "Direttiva architetturale Tranche C").
**Review:** REV-C-001-02 (reviewed commit `dfe9c94`, baseline `acb3259`; verdict SPEC_TARGETED_REVISION_REQUIRED; C-S02/C-S03/C-S04 ACCEPTED; residual findings C-S01-R, C-S05-R, C-S06-R, C-S07-R addressed in this revision; re-review requested at gate REV-C-001-03).
**Status:** REVISION 02 — targeted docs-only revision LIMITED to the four residual findings + the listed normative harmonizations (architecture ACCEPTED, not redesigned; accepted components §2.1.2, §2.2.1, §2.6, §2.7 NOT rewritten). Implementation PENDING_FINAL_SPEC_ACCEPTANCE (NOT started, per directive).
**Baseline:** `b21c19d` (Tranche B ACCEPTED_FROZEN: B-001, B-002, B-003). Suite 123/123.
**Predecessor specs:** SPEC-B003.md (Tranche B), RFC-0003-presence-attention.md (Tranche C anchor), ROADMAP-2026-12-11-MANU-INTAKE.md §0/§3/§4.
**Recon basis:** 5 read-only subagent reports (scheduler, goal management, gateway events, agent management, temporal memory + authority), 2026-12-11.

---

## 0. Purpose, scope and permanent constraints

### 0.1 Purpose

Tranche C builds the **Presence Runtime**: the capacity that distinguishes OI from a conventional
harness — the ability to **maintain objectives over time, react to events, and take initiative
without depending continuously on a user message** (the external authority REV-B-003-08 §3, verbatim: *"la capacità di
mantenere obiettivi nel tempo, reagire agli eventi e prendere iniziative senza dipendere
continuamente da un messaggio dell'utente"*).

It formalizes RFC-0003 (Presence & Attention) and the external authority's Tranche C architectural directive into an
implementable contract, reusing the existing subsystems (scheduler, initiative, memory, context
compiler, authority stack, Tranche B durable kernel) rather than duplicating them.

### 0.2 Three-plane separation (the external authority REV-B-003-08 §3 model)

| Plane | Responsibility | Tranche |
|---|---|---|
| **Presence Plane** | events, time, attention, wake-ups (ingest, schedule, prioritize, wake) | C |
| **Control Plane** | cognitive evaluation + authorized decision (Ignore / Reschedule / Act) | C |
| **Durable Mission Runtime** | authorized new mission, durable execution, results | B (ACCEPTED_FROZEN — black box) |

Data flow (the external authority verbatim): `Tempo / Eventi / Obiettivi → Event Ingestion (normalizzazione,
persistenza, causalità, deduplicazione) → Attention Scheduler (priorità, rilevanza, risvegli e
limiti di frequenza) → Control Plane (valutazione cognitiva e decisione autorizzata) →
Ignorare / Riprogrammare / Agire → Durable Mission Runtime`. Results may generate NEW events,
subject again to causality and initiative limits.

**LLM is the LAST layer of the event pipeline, not the first** (RFC-0003). Cheap deterministic
filters (dedup, causal-loop guard, frequency caps, relevance pre-screen) run before any model call.

### 0.3 Non-negotiable rules — the three fundamental decisions (the external authority REV-B-003-08 verbatim)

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
  The external authority: this distinction *"è particolarmente importante per gli obiettivi multi-day richiesti da Manu."*

**Tranche C fundamental principle (the external authority REV-C-001-01, verbatim):** *"Il principio fondamentale di
questa tranche deve essere che OI possa prendere iniziativa senza diventare un sistema che si
auto-autorizza, si auto-alimenta o ripete operazioni semplicemente perché ha ricevuto un nuovo
evento. Vogliamo un assistente persistentemente presente, non persistentemente in esecuzione."*
Every §2 contract and every §3 witness MUST be readable against this principle: initiative without
self-authorization, without self-feeding, and without repeating operations merely because a new
event arrived.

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

### 1.2 Component inventory (reuse-first; The external authority: "integrare e riutilizzare … NON duplicare sottosistemi")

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

## 2. Component contracts (mapped to the external authority's binding requirement areas)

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

### 2.1.1 Durable event-to-mission lifecycle (rev.01/02 — C-S01, C-S01-R)

The append-only log + last-consumed-seq checkpoint (EI-4/EI-5) is a correct STARTING point but is
NOT sufficient for the full lifecycle. Failure scenario (the external authority REV-C-001-01): an event is persisted →
the Control Plane decides ACT → a B-003 mission is opened → the process terminates BEFORE the event
consumption is recorded → at restart the SAME event is processed again, and B-003 protects the
original mission but does NOT prevent a SECOND mission with a new missionId for the same work.
Rev.01 therefore defines a durable reservation/observation/recovery protocol for the path
event → wake → decision → mission. NO distributed transaction across stores is required; the
protocol is a chain of durable single-store reservations, each independently recoverable.

**Lifecycle states (rev.02 reformulation per C-S01-R — the rev.01 six-state lifecycle is APPROVED;
the states below give its transitions an operational, deterministic meaning. A model proposal is
NOT an accepted decision: the durable record MUST distinguish the two):**

| State | Durable record (sibling wake ledger) | Guarantee |
|---|---|---|
| **Event persisted** (bookend, unchanged) | `eventId` (stable identity, §2.1.2) + seq | the event exists before any decision |
| **Wake reserved** | `wakeId` bound to `eventId`/`coalescenceKey`; budget reserved (§2.5.1) | identity and budget are reserved durably before any evaluation |
| **Evaluation result** | the MODEL'S PROPOSAL (`IGNORE \| RESCHEDULE \| ACT_PROPOSAL`, structured, + reason) — recorded as PROPOSAL, explicitly NOT authority | the proposal is durable and auditable; it confers nothing (§2.2.1 stage-1 output) |
| **Decision committed** | Control Decision Gate verdict: `IGNORE \| RESCHEDULE \| ACT` **AUTHORIZED** (+ gate reason; ceiling/budget/objective checks passed) | the AUTHORIZED decision is durable BEFORE any launch; an `ACT_PROPOSAL` without an authorized decision NEVER launches |
| **Launch reserved** | stable `missionId` + `wakeId → missionId` association + REVALIDATION marker (authority/ceiling revalidated at launch time, B3-4) | a restart can distinguish "not launched" from "maybe launched"; revalidation runs before the mission opens |
| **B-003 execution** | B-003 lifecycle, UNCHANGED (black box) | the ONLY governed execution; Tranche B invariants untouched |
| **Outcome recorded** (bookend, unchanged) | observed outcome + consumption completed | the event is consumable only after the outcome is recorded |

**Recovery table (rev.02 — binding operational form of EI-8: durable state → restart behavior):**

| Durable state | Restart behavior |
|---|---|
| No decision committed | re-evaluation within budget (a fresh Evaluation result; a previous PROPOSAL is never auto-converted into authority) |
| IGNORE committed | consumption completion |
| RESCHEDULE committed | restore the future condition, WITHOUT duplicating it |
| ACT authorized, no launch reservation | revalidation and possible reservation |
| Launch reserved, journal absent | `launch_uncertain`, NO automatic substitution |
| Mission present | observe the mission, NEVER re-launch |
| Mission terminated | idempotent outcome recovery |

**Binding invariants (extending the EI numbering — existing EI-1..EI-6 unchanged):**
- **EI-7 (durable lifecycle).** The state chain above is recorded in the sibling wake ledger in
  order, each transition fsync-before-ack, before the next step proceeds. The ledger record
  distinguishes the model PROPOSAL (Evaluation result) from the AUTHORIZED decision (Decision
  committed): an `ACT_PROPOSAL` alone NEVER authorizes a launch. A crash between any two
  states leaves a recoverable trace; it never leaves an unrecorded decision or an untracked launch.
- **EI-8 (launch recovery under uncertainty).** On restart, the recovery protocol classifies every
  unfinished wake into exactly one of: (a) launch NOT yet executed → may proceed; (b) mission
  ACTUALLY OPENED (missionId exists in the journal) → adopt by value, never re-launch; (c) launch
  with UNCERTAIN outcome (reservation exists, journal shows neither) → query the journal by
  missionId; if still absent, mark the wake `launch_uncertain` and raise an intervention event
  (§2.9 OB-3; operator-visible per §2.7 B3-2 pattern). **In case of uncertainty NO substitute
  mission is ever created automatically.** (d) mission terminated → record the outcome; (e)
  outcome still to record → observe the journal and complete the record.
- **EI-9 (checkpoint: out-of-order + fan-out).** The consumption checkpoint is NOT a single
  last-consumed seq. Consumption is tracked per `(eventId, watchId)` fan-out unit with per-unit
  completion records: completion of event 12 NEVER implies completion of pending event 11, and one
  event fanned out to N watches is consumed only when ALL N units are complete (or explicitly
  skipped with a durable record).
- **EI-10 (guarantee — stated precisely).** The guarantee is: **no event loss after acknowledgement,
  and no new mutating launch caused by ambiguous replay.** This is NOT a universal exactly-once
  promise: at-least-once delivery with duplicate-suppression at the launch reservation is the
  contract; effect-level protection remains governed by B-003 (§2.7), never relaxed.
- **EI-15 (durable fan-out membership, rev.02 — C-S01-R).** The recipient set of a fan-out is
  identified DURABLY at dispatch time: the `(eventId, watchId)` units of EI-9 are created from the
  watch-membership snapshot persisted with the event dispatch. A watch created AFTER a restart does
  NOT implicitly become a recipient of historical events: fan-out membership is CLOSED at dispatch;
  new watches receive only events dispatched after their creation.
- **EI-16 (compaction preserves identity, rev.02 — C-S01-R).** Compaction (EI-14) MUST preserve the
  identities needed for deduplication and for recovery of still-relevant operations: `dedupKey`s
  within the bounded dedup window, `eventId`s referenced by unfinished wake-ledger units, and
  `missionId`s referenced by unresolved contributions (PO-3/PO-10/PO-11). Compaction is
  compact-and-audit: it may retire fully-consumed history, never the keys that make replay
  detection and recovery possible.

### 2.1.2 Authoritative identity, provenance and causality (rev.01 — C-S02)

EI-1 is correct for AUTHENTICATED RPC input, but internal producers (timers, monitors, heartbeats,
mission closures) do not necessarily carry a per-RPC AuthCtx. Rev.01 distinguishes the source
classes explicitly and splits identity into three identifiers.

- **EI-11 (source classes — no privileged internal identities).** Each event's `origin` is derived
  from its source class. NO new identity type is introduced that automatically privileges internal
  services — a scheduler event is not more trusted than a user event; it is differently attributed:

  | Source class | Identity |
  |---|---|
  | user request | authenticated Principal (AuthCtx) |
  | device | identity associated with the pairing |
  | scheduler | service identity + job configuration reference |
  | monitor | internal producer identity (registry-issued) |
  | mission result | mission identity + observed durable state (journal by value) |

  Rev.02 harmonization (REV-C-001-02): authenticated ingress is bound through `AuthCtx` (EI-1);
  internal producers are bound through RUNTIME provenance (service identity + job configuration,
  registry issuance). The two paths are complementary; neither may be substituted by caller text.
- **EI-12 (three identifiers).** `eventId` identifies a specific OCCURRENCE; `dedupKey` recognizes
  RETRANSMISSION of the same occurrence; `coalescenceKey` groups DISTINCT events that are
  attention-equivalent. Two events with identical payload MAY be two legitimately different
  occurrences (a daily timer MUST produce a distinct event each day); retransmission of the same
  occurrence MUST NOT generate a new action. The `dedupKey` field of EI-2 is refined to this
  triple; `coalescenceKey` feeds the AS-3 coalescence.
- **EI-13 (runtime-derived causality).** `causedBy[]`, `causalityDepth` and `oiGenerated` are
  stamped by the ingestion runtime from the actual producer chain. A caller CANNOT zero
  `causalityDepth`, strip `causedBy`, or declare `oiGenerated: false` to bypass the limits:
  caller-supplied values for these fields are ignored (never merged) and the runtime-computed
  values win. The EI-3 loop guard operates on the stamped values.
- **EI-14 (size, retention, depth, saturation).** The event log and wake ledger define explicit
  bounds: (a) max `causedBy` entries per event and a max `causalityDepth` (default 8 — a configured
  constant, fail-closed beyond); (b) retention: consumed events older than a bounded window are
  eligible for compaction (compact-and-audit, never silent drop); (c) max log size: on saturation
  the store first compacts consumed history; if it still cannot accept an append (unconsumed
  backlog), ingestion FAILS CLOSED with a durable error + audit record — backpressure on producers,
  never silent loss (ties to EI-5 and the AS-3 backpressure).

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

### 2.2.1 Separation of cognitive evaluation and action (rev.01 — C-S03)

the external authority verified the current path `initiative.ts:144-156`: the wake goes DIRECTLY to `chat()` with a
prompt that invites the model to act with tools. Simply changing that prompt's text to
EVALUATION_PROMPT does NOT constitute separation of authority — the new path must be STRUCTURALLY
DISTINCT. Three stages:

1. **Cognitive Evaluation (no mutation capability).** Restricted context (the relevant events +
   objectives, assembled by the Context Compiler); NO tool dispatch. The evaluation runs through the
   existing provider + Context Compiler — NOT a normal `chat()` with mutating tools. Output is a
   STRUCTURED verdict: `IGNORE | RESCHEDULE | ACT_PROPOSAL` (+ reason). A tool call attempted by
   the provider during evaluation is a hard failure: ZERO dispatch (witness §3.6 W-C-S03).
2. **Control Decision Gate.** Validates the proposal against: current authority, the principal's
   ceiling, budget availability (§2.5.1 reservation), objective state (§2.4). Accepts, rejects, or
   defers the proposal — durably (§2.1.1 "Decision committed").
3. **Authorized Mission Execution.** Only after proposal acceptance: a NEW mission through the
   durable runtime (§2.7 seam). The full Cognitive Loop MAY be used at this stage, strictly within
   the authorized ceiling.

*"Il modello valuta e propone. Il runtime autorizza."*

- **AS-5 (structural separation).** The evaluation stage is a separate code path with its own entry
  point; it never receives the mutating tool surface, and its verdict is DATA (structured output),
  not free text. The decision gate re-validates authority at decision time (B3-4 discipline).
- **AS-6 (wake lifecycle precision).** A wake is the "Wake reserved" state of the §2.1.1 lifecycle:
  `wakeId` + budget are durably reserved BEFORE evaluation runs; evaluation retries consume presence
  budget (§2.5.1); the verdict is committed before any launch reservation.

**Reuse:** `InitiativeRuntime` watch/judge/fire/audit skeleton, `Watch` config persistence
(`watches.json`), monitor 3-fail + one-open-alert-per-service rate precedent (`monitor.ts:113-114`),
`chat.ts` queue primitives. **Build:** priority/fairness ordering, coalescence, global+per-watch rate
caps, the C-N01 evaluation gate, cognitive judge integration.

### 2.3 Temporal Scheduling (area 3 — component C3)

**Purpose.** Programmed AND event-conditioned wake-ups, plus deadline recovery after restart.

**Binding invariants.**
- **TS-1 (programmed wake).** `SchedulerRuntime` cadence (`every|daily|once`) + `jobs.json`
  persistence + 30s tick is reused as the time-trigger substrate (restart-safe). Scheduled jobs
  emit a `PresenceEvent` (topic `schedule.fire`) into the ingestion pipeline rather than firing
  `chat`/`spawn` directly (today `scheduler.ts:155-171` bypasses ingestion) — unifying time and event
  paths (R-7). Rev.01 (C-S07): for C-001-GOVERNED jobs this is a MUST — a governed job that fires
  through a legacy direct call is a policy downgrade and is refused (§2.3.1 TS-7). Legacy
  (never-governed) job configurations keep their current behavior unchanged (`legacy_default:
  unchanged`).
- **TS-2 (conditional wake).** Event-conditioned wake-ups are BUILT (the scheduler has none): a watch
  condition (predicate over `PresenceEvent`s) evaluated by the Control Plane; the `judge` seam is the
  evaluation point. A condition becoming true produces a wake candidate (subject to AS-3 caps).
- **TS-3 (deadline DETECTION — not closure; rev.01 revision per C-S04-C).** On startup the recovery
  sweep DETECTS elapsed/expired mission states (reading the journal + the kernel's persisted
  deadline; NEVER a private wall-clock comparison — the codebase forbids divergent timers,
  `durable-kernel.ts:82,784-788`) and emits a DURABLE EVENT flagging that reconciliation or
  authorized closure is needed. The Presence Plane does NOT acquire the right to close a mission
  merely because it is expired: the actual closure must use an already-admitted B-003 path (the
  journal close path `terminalReason: "deadline_elapsed"`, `mission-journal.ts:1497-1504`, reached
  through the authorized operator/gate flow — never a direct write from the sweep). A mission with
  unresolved effects remains RECOVERABLE and is never artificially closed (`blind_effect_replay:
  FORBIDDEN`). The sweep never resumes (C-N03).
- **TS-4 (no auto-resume).** A timer/event wake NEVER calls `journal.resume()` / the `b003Resume`
  path. The only legal wake outcomes are R-3's (ignore/reschedule/ACT-as-new-mission).

### 2.3.1 Scheduled occurrence identity, catch-up policy, governed mode (rev.01/02 — C-S07, C-S07-R)

the external authority verified `scheduler.ts:130-171`: the job runs and `nextRunAt` is updated AFTERWARDS. If the
process terminates between the two operations, the job can become runnable again after restart.
Rev.01 gives every temporal occurrence its OWN durable identity and a deterministic catch-up policy.

- **TS-5 (occurrence identity).** Every scheduled occurrence is persisted BEFORE execution:

  ```
  interface ScheduledOccurrence {
    occurrenceId: string;
    scheduleId: string;
    scheduleRevision: number;
    scheduledAt: number;
  }
  ```

  The scheduler updates `nextRunAt` ONLY after the occurrence record is durable. Rev.02 (C-S07-R):
  "never re-fired" binds the LAUNCH of work, NOT the intermediate delivery steps — an occurrence
  that never reached event delivery MUST still be delivered at restart (TS-8). Clock regression: a
  regressing clock cannot replay already-recorded occurrences.
- **TS-6 (deterministic catch-up policy).**

  | Situation | Behavior |
  |---|---|
  | one-shot job expired during downtime | executable within an admitted window OR marked `expired` (the window is a configured bound; beyond it → expired, with a durable record) |
  | periodic job with many missed occurrences | bounded catch-up + coalescence (at most K pending occurrences are queued; the rest coalesce into a single catch-up wake, counted ONCE against budget §2.5.1) |
  | job modified after its wake | the wake carries `scheduleRevision`; a stale revision INVALIDATES the wake (it is never executed against the new config) |
  | job disabled after its wake | no not-yet-authorized execution: the disabled state wins; the occurrence is marked `cancelled` |
  | regressing clock | no repetition of already-recorded occurrences (TS-5) |
  | `runNow()` concurrent with a tick | `runNow()` passes through the SAME governance: same occurrence record, same budget reservation, same pipeline |
- **TS-7 (governed vs legacy configuration; non-downgrade).** A job/event governed by C-001 (opt-in
  governed mode) NEVER degrades to a legacy direct call: a restart with the opt-in disabled does NOT
  transform an already-governed event/job into a legacy direct invocation — governed records keep
  their governed routing, or fail closed. The non-downgrade principle already accepted in B-003
  applies here. Legacy configurations (never governed) are untouched (`legacy_default: unchanged`).
- **TS-8 (occurrence→event recovery, rev.02 — C-S07-R).** The occurrence pipeline has three durable
  stages: **Occurrence reserved** (the deadline is identified and persisted) → **Event delivered**
  (the `PresenceEvent` is persisted with stable identity — the SAME `eventId`/`dedupKey` on every
  delivery attempt) → **Processing completed** (decision or outcome recorded durably).
  Counterexample resolved: if the process terminates AFTER persisting the `ScheduledOccurrence` but
  BEFORE inserting the corresponding `PresenceEvent`, at restart the occurrence exists but the event
  was never delivered — treating the occurrence as already processed would LOSE the wake. Recovery
  rule: recovery MAY repeat an IDEMPOTENT event delivery, preserving the SAME event identity; it MUST
  NOT repeat an ambiguous MUTATING launch (that stays governed by EI-8's `launch_uncertain` rule).
  The delivery/launch distinction resolves the problem WITHOUT new infrastructure.
- **TS-9 (governed routing is persisted, rev.02 — C-S07-R).** The governed policy is PERSISTED on
  each watch, job and objective, together with its pending work: a governed entity carries its
  governed routing in its durable record, not only in the process configuration. Disabling the opt-in
  does NOT allow a return to legacy callbacks for already-governed work: governed pending work keeps
  its governed routing or fails closed (TS-7, A-8). Only never-governed entities follow legacy paths.

**Reuse:** `SchedulerRuntime`, `loop.ts` bounded-run guards (deadline/stagnation/`cause_budget`),
journal deadline enforcement + kernel persisted-deadline binding. **Build:** conditional wake
evaluation, startup deadline-recovery sweep, missed-event catch-up policy (EI-5).

### 2.4 Persistent Objectives (area 4 — component C4; Manu's multi-day requirement; rev.02 — C-S05-R)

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
- **PO-4 (lifecycle observation — rev.01 clarification, C-S05).** Mission closure is observed via
  the existing broadcast topics (the journal has no hook surface); a closure event feeds the
  objective's progression ledger. The objective does NOT mutate the journal. **The broadcast is a
  NOTIFICATION, NOT the authoritative source of outcomes:** a closure missed during a crash MUST be
  reconstructible by observing the journal (by value) — the progression ledger reconciles against
  journal state, so a lost broadcast can never leave a permanent gap (ties to §2.1.1 EI-8(d/e) and
  §2.9 OB-3).
- **PO-5 (objective accounting — rev.02 harmonization: aggregate accounting MANDATORY).** The
  objective carries a HORIZON + contribution registry AND a MANDATORY aggregate accounting (rev.02:
  the "horizon-only" optionality of rev.00/01 is REMOVED — see PO-9). Aggregate accounting follows
  B-N05 monotonic discipline in its OWN store (never inside mission journals). Per-mission budgets
  stay in the journal (single source of budget truth); the objective aggregate is the additional cap
  on initiative, consumed by the Control Decision Gate.
- **PO-6 (cognitive state).** Objective goal text / decisions / assumptions live in `SessionsStore`
  (canonical goal source, DMR-13) + `MemoryStore` bitemporal facts (decisions/assumptions with
  validity), surfaced to the loop via a `ContextSource` with kind `mission` (L0, RFC-0001) — NO journal
  change.
- **PO-7 (objective lifecycle, rev.01).** The objective carries an explicit lifecycle:
  `active | suspended | blocked | completed | cancelled`. Transitions are recorded with a revision
  and an audit record; `blocked` is the state entered when dependent work waits on an
  indeterminate predecessor outcome (PO-10). A `completed`/`cancelled` objective authorizes NO new
  missions.
- **PO-8 (goal revision + stale invalidation).** Goal-text changes bump `goalRevision`. Decisions
  and missions are bound to a revision; a decision/mission bound to a STALE revision is invalidated
  (refused at the Control Decision Gate, §2.2.1 stage 2) rather than executed against an outdated
  goal. The revision lineage is recorded in the objective store (sibling, R-4).
- **PO-9 (owner isolation + aggregate initiative bound, rev.01).** The objective has a principal
  OWNER; events, objectives, memory and contributions are isolated per principal (a contributor
  principal observes/contributes only within its authorization). **Aggregate bound on objective
  initiative:** the objective carries a cumulative contribution cap (mission count + cumulative
  budget consumed toward the objective) IN ADDITION to per-mission budgets and the horizon. The
  horizon ALONE is insufficient: an objective could otherwise generate continuously new missions,
  each formally within budget, bypassing any aggregate limit. **A new missionId NEVER resets this
  accounting** (B-003 is not bypassed by changing identity); the accounting lives in the objective
  store and is consumed by the Control Decision Gate (budget reservation §2.5.1).
- **PO-10 (verifiable handoff + unresolved-effect block, rev.01).** A Day-2 mission (mission B) is
  authorized ONLY with a handoff record (PO-3) containing VERIFIABLE references to mission A's
  outcome (artifacts/effects by journal value). If mission A's outcome is INDETERMINABLE (uncertain
  launch §2.1.1(c), unresolved effects), dependent work is BLOCKED (objective → `blocked`, PO-7):
  the model is conservative — no implicit replication of previous effects, no blind continuation.
  No universal DAG orchestrator is required; the contribution/dependency model is conservative and
  blocks wherever it cannot verify.
- **PO-11 (cross-mission semantic replay prevention, rev.02 — C-S05-R).** PO-10 blocks work that
  depends on an INDETERMINABLE predecessor. The remaining case is a predecessor with effects that
  are KNOWN and ALREADY APPLIED. Counterexample: Day 1 creates a resource (effect verified); Day 2 a
  new event on the same objective arrives and the model PROPOSES creating the resource AGAIN — a new
  missionId would make the operation independent from the previous mission's internal continuation
  gate. Rev.02 therefore adds a conservative control at the OBJECTIVE level (NOT a universal semantic
  equivalence system), reusing the decision adopted in B-003:
  - reads, verifications and replanning are PERMITTED within current authorizations;
  - a mutation MAY be authorized when it constitutes DEMONSTRABLY NEW work;
  - when a new operation CANNOT be distinguished from a replay of previous effects, the mutation is
    REFUSED (fail-closed).

  The contribution registry (PO-1/PO-3) carries, per objective, the verified effects applied by
  prior missions (by journal value), and the Control Decision Gate compares each `ACT_PROPOSAL`'s
  mutations against that registry. **The control is effective ALSO at the dispatch boundary** (the
  governed dispatch re-checks the objective registry before the effect), not only during
  ACT-proposal generation. A persistent objective MUST NOT become a mechanism to bypass B-003
  (witness W-C-S05).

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
  rebuild-on-fold so restarts never hand budget back (B-N05). Presence-layer stagnation follows the
  SAME discipline as `stagnationEpisodes` (bounded episodes → suspend), recorded in the presence
  store keyed by watch — **rev.01 (C-S06): `noteStagnationEpisode()` of a mission is NEVER called to
  record the stagnation of a watch that does not belong to that mission** (different lifecycles;
  shared discipline, separate records).
- **BI-3 (Watch.actions: enforce or remove).** `Watch.actions` MUST become an enforced remit bound OR
  be removed (today decorative — the closest thing to an "event confers authority" leak: a matching
  signal hands the dot a wake + full tool surface). The wake run's tool surface is bounded by the
  watch remit + the existing dispatch gate.

### 2.5.1 Budget accounting and inference control (rev.01/02 — C-S06, C-S06-R)

A wake dispatcher alone is NOT sufficient if the relevance judge can invoke a model BEFORE the
budget check. Rev.01: EVERY model call attributable to presence is accounted, reserved BEFORE
inference, atomically admitted, and durably recovered after restart.

| Activity | Budget applied |
|---|---|
| cognitive relevance judge | Presence budget |
| evaluation of a wake | Presence budget |
| evaluation retry | Presence budget |
| authorized mission | Mission budget + aggregate initiative bound (§2.4 PO-9) |
| objective re-evaluation | Presence budget |

- **BI-4 (reserve-before-inference).** The budget reservation is written DURABLY before any model
  call (the same pre-commit discipline as `budget_committed`; B-N05 monotonic: a restart or an clock
  regression NEVER refunds consumed budget). `effort: "low"` is a quality hint, NOT a resource
  bound — it never substitutes for accounting.
- **BI-5 (atomic concurrent admission).** Reservation + admission are atomic (exclusive writer /
  CAS on the presence store): two concurrent wakes cannot both pass a check against the same
  remaining budget; the second is deferred or refused with a durable record.
- **BI-6 (bound levels).** At minimum: GLOBAL, per-principal, per-watch and per-objective budget
  levels, PLUS a maximum concurrency of cognitive wakes (N concurrent evaluations in flight; beyond
  it, wakes queue under AS-3 backpressure — a queued wake still holds its reservation).
- **BI-7 (explicit accounting periods).** Accounting periods are explicit and persisted (e.g. a
  daily window with a recorded start boundary): a new period MAY carry a new budget, but a restart,
  a clock regression, or a period-boundary race NEVER re-credits an already-consumed period. Period
  boundaries are recorded, not inferred from wall-clock reads at dispatch time.
- **BI-8 (resource dimensions, rev.02 — C-S06-R).** Limiting the NUMBER OF WAKES does not bound the
  model load: a single mission can perform many inferences via the Cognitive Loop. The contract
  distinguishes these accounting dimensions:

  | Resource | Accounting unit |
  |---|---|
  | wakes | number of admitted wakes |
  | inferences | number of provider requests |
  | tokens | reserved input/output budget |
  | missions | number of authorized missions |
  | concurrency | occupied cognitive slots |
  | duration | deadlines and time bounds |
- **BI-9 (conservative reservation protocol, rev.02).** The minimum C-001 solution is a
  CONSERVATIVE reservation, in five steps: (1) compute an admissible UPPER BOUND before the call;
  (2) reserve it durably and atomically against ALL applicable limits (BI-5); (3) ENFORCE the bound
  against the request and the runtime for real (the provider call and the loop run under the
  reserved bound, not merely a pre-check); (4) record the OBSERVED consumption when available;
  (5) on crash or indeterminable consumption, the reservation is NEVER auto-refunded. When the
  provider offers no exact accounting, use a DECLARED conservative estimate (the estimate and its
  basis are recorded); the roadmap's context-discovery system is NOT anticipated.
- **BI-10 (mission reservation covers authorized work + slot release, rev.02).** The AGGREGATE
  mission reservation covers the authorized work: retries and subsequent inferences inside an open
  mission CANNOT consume unlimited resources merely because the mission is already open (each
  inference consumes from the reserved mission envelope; exhaustion refuses further inferences,
  fail-closed). **Concurrency slots are occupancy, NOT budget:** a slot is released after mission
  termination or crash (durable release record + fold-on-restart reconciliation), while the consumed
  budget portion of the reservation is NEVER refunded (B-N05). Slot release and budget refund are
  distinct operations with distinct durable records.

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
- **AU-4 (standing authorization: provenance, configuration, revocation — rev.01, C-S03).** The
  standing authorization of a watch or a job is defined NOW: (a) it originates ONLY from the existing
  authorization paths — owner-approved grants (`toolbroker.ts:235-237` remains the ONLY grants
  writer) + the watch/job configuration persisted by its owner; (b) WHO can configure it: only the
  authorization owner (the same principal that owns the grants), through the existing
  `presence.attention.*` / `schedule.*` configuration surfaces — NO self-configuring watch;
  (c) which resources it may observe: the watch remit (topics, event classes) declared at
  configuration time, enforced at ingestion/attention time; (d) how it is revoked: revocation is a
  grant/policy/config change through the existing paths and takes effect at the next dispatch-gate
  recheck (live recheck, `authority.ts:236-301`) and at the next wake reservation — a revoked watch
  never fires again.
- **AU-5 (intersection rule, rev.01).** The effective authority of a wake/mission is NEVER above the
  INTERSECTION of: {original authorization, current grants, principal policy, watch remit}.
  `Watch.actions` LIMITS existing authorization — it NEVER creates new authorization (aligns with
  BI-3: enforce or remove).
- **AU-6 (presence principal identity — not a string, rev.01).** In `authority.ts:82-93` the identity
  is built from the runtime-provided principal. Creating a "presence" string and passing it as
  `principalId` is NOT sufficient: the presence principal is DERIVED from the standing
  authorization record of the watch/job (AU-4) and validated through `acquireAuthority` /
  `createDispatchGate` with an explicit ceiling. During the evaluation stage (§2.2.1 stage 1) the
  principal carries ZERO dispatch capability — the path is toolless by construction, not by prompt.

**Rev.02 harmonization note (REV-C-001-02, AU-4..AU-6 — for contract freeze):** the current
`GrantsStore` does NOT represent a complete per-owner IAM. The principal binding and the ceiling
MUST be actually DERIVED from the persisted authorizations, ALSO on read and configuration RPC
operations (a configuration RPC is itself an authorized operation). NO second IAM is introduced:
the derivation reuses the existing grants→ToolBroker→dispatch-gate chain (R-7).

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
- **B3-2 (wake ≠ resume, R-3/C-N03 — rev.01 revision per C-S04-A).** Resume stays exclusively behind
  the authenticated operator path: `OperatorAuthority.authorize` + `MissionGrantsView` (the ORIGINAL
  principal's current grants; resume REFUSED without it, `durable-kernel.ts:1666-1668`) + ownership
  epoch CAS + journal `authorityFor`. **Rev.01 REMOVES the rev.00 wording requiring a wake to route
  through `chat()`'s `b003Resume` with operator + authContext:** a wake that detects an interrupted
  mission requiring resume generates an INTERVENTION REQUEST (durable record + operator-visible
  notification, §2.9 OB-3); it NEVER constructs the operator act itself. `automatic_resume:
  FORBIDDEN` is unchanged; the only legal wake outcomes remain R-3's.
- **B3-3 (post-resume mutations stay BLOCKED — rev.01 revision per C-S04-B).** B-003 has DEFINITIVELY
  adopted the conservative solution A: post-resume mutations that are not demonstrable are BLOCKED
  (W05-R fail-closed, `durable-kernel.ts:1219-1230`). **Tranche C does NOT implement the deferred
  escape hatch:** the rev.00 suggestion that a work-unit binding could permit post-resume mutation
  is withdrawn; no Tranche C path (wake, objective continuation, mission) re-opens post-resume
  mutation.
- **B3-4 (delayed-effect revalidation).** Wake→decision→action spans time; reuse the approval flow's
  revalidation discipline (mission lifecycle + ceiling revalidated at effect time, `toolbroker.ts:140-183`).
- **B3-5 (real gateway kernel construction — rev.01, C-S04).** Recon shows `new DurableKernel`
  exists ONLY in tests. C-001 therefore specifies the ACTUAL kernel construction inside the gateway
  BEHIND the opt-in (development-only): the gateway builds a `DurableKernel` instance carrying
  unique missionId, principal identity, absolute deadline, budget, authority (fail-closed
  `acquireAuthority`), the grants view, and references to the objective (by value). Describing the
  `durableHook` seam ALONE is insufficient: without real construction, governed launches would
  silently take the legacy path.
- **B3-6 (unmanaged-path exclusion — rev.01, C-S04).** Existing scheduler/initiative paths that do
  NOT pass through the seam are EXCLUDED from governed mode: `gateway.ts:311-325` currently allows
  both direct `chat()` and `agents.spawn()`; in governed mode a C-001 wake MUST take NEITHER.
  Rev.02 harmonization (REV-C-001-02): legacy direct `chat()` (no `durableHook`) is FORBIDDEN in
  governed mode; `chat()` WITH the durable hook (the governed path, B3-1/B3-5) is PERMITTED and is
  the ONLY legal chat form for a C-001 wake.
  **Decision: the unmanaged minion path remains EXCLUDED from C-001** (the minion authority bypass
  `agents.ts:264 → gateway.ts:203` is a Tranche D question — NOT resolved now — but the Presence
  Runtime NEVER uses that bypass). Governed routing that cannot reach the seam FAILS CLOSED.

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
- **OB-3 (outcome recording — rev.01, C-S01).** The terminal lifecycle state "Outcome recorded"
  (§2.1.1) is a first-class queryable artifact: `{ wakeId, decision, missionId, outcome, observedAt,
  consumedUnits }`. The wake ledger + outcome records are the reconciliation source for PO-4 (a
  missed closure broadcast is reconstructible from these records + the journal by value), and the
  recovery protocol (EI-8) reads them at restart. Intervention requests (B3-2, TS-3, EI-8(c)) are
  recorded here and exposed on `presence.interventions.tail` (§4).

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
| **Duplicate mission launch across crash/replay** (rev.01) | EI-7..EI-10 lifecycle reservation: launch reserved before opening; uncertain launch NEVER auto-substituted; per-unit fan-out checkpoint | C-S01 |
| **Internal-source spoofing / causality manipulation** (rev.01) | EI-11 source classes (no privileged internal identity); EI-13 runtime-stamped causality (caller values ignored) | C-S02 |
| **Event-log saturation / unbounded growth** (rev.01) | EI-14 size/retention/depth bounds; compaction with audit; fail-closed ingestion on saturation | C-S02 |
| **Evaluation-stage tool escape** (rev.01) | §2.2.1 stage 1 is toolless by construction; an attempted tool call = hard failure, zero dispatch; AU-6 zero-dispatch principal | C-S03 |
| **Wake-driven resume construction** (rev.01) | B3-2 rev.: a wake generates an intervention request, never the operator act | C-S04-A |
| **Post-resume mutation escape hatch** (rev.01) | B3-3 rev.: conservative solution A; no Tranche C escape hatch | C-S04-B |
| **Objective identity churn** (new missionId to bypass accounting) (rev.01) | PO-9 aggregate bound never reset by a new missionId; PO-10 blocks on indeterminate predecessor | C-S05 |
| **Unaccounted model calls / budget refund via restart** (rev.01) | BI-4 reserve-before-inference; BI-7 explicit periods; restart/clock regression never refund | C-S06 |
| **Scheduler crash between run and nextRunAt update** (rev.01) | TS-5 occurrence recorded before execution; TS-6 deterministic catch-up; TS-7 non-downgrade | C-S07 |
| **Frozen-journal corruption** | R-4/PO-1: presence/objective data in sibling stores referencing mission ids by value; journal schema/kinds untouched | B-001/B-002/B-003 FROZEN |---

## 3. Acceptance criteria — single INT-C series (name + structure DEFINITIVELY APPROVED — confirmed by REV-C-001-02)

the external authority binding area 12: *"Test positivi, negativi, concorrenti e fault injection."* Tranche B used a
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
  fire; a startup deadline-recovery sweep DETECTS an elapsed mission and raises the authorized
  closure request — the sweep NEVER closes autonomously; closure occurs only via the admitted
  B-003 path (TS-1..TS-3; rev.02 harmonization).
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
- **INT-C-N3** Deadline: day-N+k work never extends an expired mission's deadline; deadline closure
  (`deadline_elapsed`) happens ONLY when admitted by the B-003 invariants (the sweep itself never
  closes); a resume past deadline is refused/closed per the journal path (TS-3, PO-2, R-5; rev.02
  harmonization).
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

### 3.6 Rev.01 witnesses (C-S01..C-S07) — subcases of the 26 criteria above

the external authority REV-C-001-01: *"La suite attuale contiene 26 criteri. Mantienili e integra i seguenti witness,
preferibilmente come sottocasi di quelli esistenti."* The 26 criteria (INT-C-P1..P9, N1..N6, X1..X3,
F1..F8) are PRESERVED unchanged; the following witnesses are added as their subcases:

| Witness (rev.01) | Parent criterion | Subcase content |
|---|---|---|
| **W-C-S01** lifecycle crash | INT-C-P1 / INT-C-F3 | crash BEFORE/AFTER launch reservation, mission open, outcome recording → no duplicate mission for the same work; an uncertain launch is never auto-substituted; the rev.02 recovery table binds each durable state to its restart behavior; an `ACT_PROPOSAL` without an authorized Decision NEVER launches (EI-7..EI-10, rev.02) |
| **W-C-S02** identity/provenance | INT-C-N1 / INT-C-F1 | forged event; retransmission (same `dedupKey` → no new action); two legitimate identical occurrences (daily timer → distinct events); causality manipulation attempt (caller cannot zero `causalityDepth`, strip `causedBy`, or forge `oiGenerated:false`) (EI-11..EI-14) |
| **W-C-S03** evaluation/action separation | INT-C-N1 / INT-C-P6 | provider attempts a tool during evaluation → ZERO dispatch (hard failure); ceiling revoked before ACT → refusal at the Control Decision Gate (§2.2.1, AU-5..AU-6) |
| **W-C-S04** B-003 integration | INT-C-P6 / INT-C-N2 / INT-C-N6 | the REAL gateway constructs a B-003 mission (B3-5); a wake cannot use resume (only an intervention request, B3-2), cannot take the legacy fallback, cannot use the unmanaged minion path (B3-6, TS-7) |
| **W-C-S05** multi-day objective | INT-C-P4 / INT-C-X3 | multi-day objective; principal isolation; durable handoff with verifiable references; an indeterminate predecessor outcome BLOCKS dependent work (objective → `blocked`); **rev.02:** an attempt to REPEAT an already-applied effect through a NEW missionId is refused (objective-level replay control, also effective at the dispatch boundary) — a persistent objective never becomes a B-003 bypass (PO-7..PO-11) |
| **W-C-S06** budget/inference control | INT-C-P5 / INT-C-X2 / INT-C-P7 | concurrent budget race (atomic admission); restart does not refund; the judge call is accounted; accounting periods explicit; NO unaccounted inference (BI-4..BI-7, RM-1) |
| **W-C-S07** temporal scheduling | INT-C-P3 / INT-C-N6 / INT-C-F8 | crash between occurrence record and scheduler update → no re-fire; **rev.02:** crash between occurrence record and event insertion → idempotent delivery with the SAME event identity (the wake is NOT lost, TS-8); job disabled after wake → no execution; bounded catch-up/coalescence; policy-downgrade refused (TS-5..TS-9) |

### 3.7 Central integrated witness (INT-C-W1) — specified now, implemented only after approval

For Tranche C, INT-C-W1 must become what INT-30-W01-R became for B-003: the CENTRAL evidence that
the primitives genuinely work TOGETHER. **Rev.02 refactor (REV-C-001-02): the witness MUST include
at least ONE REAL effect, verifiable through a CONTROLLED TRANSPORT** — not only two read-only
missions. Purpose: demonstrate operational continuity across DIFFERENT DAYS, including protection
against repetition of effects. Steps:

1. Creation of an authorized persistent objective.
2. A significant event is received and persisted.
3. The Attention Scheduler verifies relevance, budget and conditions.
4. The model evaluates the event WITHOUT performing mutations.
5. The Control Plane authorizes an ACT proposal (Decision committed — authorized, not merely proposed).
6. The gateway starts a NEW B-003 mission which applies a REAL effect through a CONTROLLED TRANSPORT
   (a test-only transport adapter records the side effect durably; the effect is verifiable by
   observation — e.g. a controlled resource/state change; Day 1).
7. The durable result is associated with the objective (handoff registry; verified effects recorded).
8. Runtime restart + receipt of a new temporal event (Day N+1).
9. The objective proceeds with a NEW authorized mission WITHOUT repeating the previous effects; the
   witness INCLUDES a deliberate attempt to repeat the Day-1 effect through the new missionId — the
   objective-level replay control (PO-11, also at the dispatch boundary) REFUSES it, while read /
   verify / replan work proceeds within current authorizations.

INT-C-W1 is specified NOW and implemented ONLY after external approval of this revision (gate
REV-C-001-03). It exercises: §2.1.1 lifecycle + recovery table, §2.1.2 identity, §2.2.1 stages,
§2.4 PO-7..PO-11, §2.5.1 BI-4..BI-10, §2.7 B3-5/B3-6, §2.3.1 TS-5..TS-9. Independent validation of
the controlled-transport effect record is REQUIRED (per REV-C-001-02 acceptance directive).

---

## 4. API surface (summary — implementation pending spec acceptance)

New RPC/method surface (additive, classified write/read in `pairing.ts` like `schedule.*`), proposed:
- `presence.events.append/list/get` (ingestion; `append` hardened to bind origin to ctx).
- `presence.attention.list/setCaps` (watch bounds: budget/cooldown/frequency).
- `presence.objectives.create/list/get/linkMission/recordHandoff` (objective runtime).
- `presence.state.getNode` (node-state dimensions).
- `presence.decisions.tail` (motivated-decision/deferral records).
- `presence.schedule.occurrences` (governed `ScheduledOccurrence` identity + catch-up state, §2.3.1
  TS-5/TS-6 — read surface; governed configuration stays behind the existing `schedule.*` opt-in).
- `presence.interventions.tail` (intervention requests: resume-needed, deadline reconciliation,
  launch-uncertain — §2.7 B3-2 / §2.3 TS-3 / §2.1.1 EI-8(c) — read surface).
- `presence.objectives.setStatus` (owner-only objective lifecycle transition, PO-7 — audited).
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
- **A-7** The INT-C series name was a PROPOSAL in rev.00/01. FINAL (rev.02): REV-C-001-02
  DEFINITIVELY APPROVES INT-C (name + structure: positive / negative / concurrent /
  fault-injection; the 26 criteria PRESERVE; 7 witnesses + INT-C-W1 confirmed; independent
  validation REQUIRED). No rename is pending.
- **A-8 (rev.01)** Governed vs legacy configuration is a durable distinction: a restart with the
  opt-in disabled NEVER downgrades an already-governed event/job/mission to a legacy direct call
  (non-downgrade principle of B-003, applied per TS-7). Legacy default behavior is unchanged.
  Rev.02 extension (TS-9): the governed policy is persisted on watch/job/objective and on its
  pending work — disabling the opt-in does NOT restore legacy callbacks for governed work.

---

## 7. Implementation plan (subagent division — authorized AFTER spec acceptance ONLY)

Per The external authority: *"non iniziare l'implementazione prima dell'accettazione dellaSPECifica."* On acceptance, the
division mirrors Tranche B's proven model (single owner per file; subagents never git commit/push; the
lead integrates + external reviews):
- **S-A (stores):** sibling `PresenceEventLog` + `ObjectiveRuntime` stores (atomicWrite/JSONL fold/
  exclusive-writer/fail-closed discipline); normalizer; identity/origin/trust/dedup/causality.
- **S-B (attention + temporal):** Attention Scheduler (priority/fairness/coalescence/backpressure/rate
  caps) over the reused `InitiativeRuntime` skeleton + C-N01 gate; conditional wake; startup
  deadline-recovery sweep; bounded-initiative enforcement (budgets/cooldown/frequency/stagnation).
- **S-C (control plane + integration):** wake→NEW-mission routing through the B-003 seam; presence
  principal ceiling; motivated-decision records; node-state dimensions; resource-management choke point.
- **S-D (tests):** the INT-C series (positive/negative/concurrent/fault-injection + RFC-0003 torture
  suite) + the regression gate (62 baseline + INT-30 stay green).
Each component lands behind the opt-in; the lead validates the full suite + reviews the diff; the external authority
reviews DELTA per gate.

---

## 8. Review response matrix (to be filled per the external gate)

| Gate | Verdict | Findings addressed |
|---|---|---|
| SPEC_C001 rev.00 (commit `acb3259`) | SPEC_CHANGES_REQUIRED — REV-C-001-01 | C-S01..C-S07 addressed in rev.01 |
| SPEC_C001 rev.01 (commit `dfe9c94`) | **SPEC_TARGETED_REVISION_REQUIRED** — REV-C-001-02 | C-S02/C-S03/C-S04 ACCEPTED; C-S01/C-S05/C-S06/C-S07 PARTIAL → residual C-S01-R, C-S05-R, C-S06-R, C-S07-R |
| SPEC_C001 rev.02 (this revision) | PENDING the external authority RE-REVIEW — gate **REV-C-001-03** | — |

**Finding status after REV-C-001-02 → rev.02 disposition:**

| Finding | REV-C-001-02 outcome | Addressed in rev.02 by |
|---|---|---|
| C-S01 | PARTIAL → C-S01-R | §2.1.1: reformulated state chain (proposal vs AUTHORIZED decision distinguished durably), recovery table (7 binding rows), EI-7 revised, EI-15 (durable fan-out membership), EI-16 (compaction preserves identity) |
| C-S02 | **ACCEPTED** | — (§2.1.2 NOT rewritten; only the listed EI-1/EI-11 provenance harmonization note) |
| C-S03 | **ACCEPTED** | — (§2.2.1/§2.6 NOT rewritten; only the AU-4..AU-6 contract-freeze note) |
| C-S04 | **ACCEPTED** | — (§2.3 TS-3 / §2.7 NOT rewritten; only the listed B3-6 legacy/governed `chat()` harmonization) |
| C-S05 | PARTIAL → C-S05-R | §2.4: PO-5 (aggregate accounting MANDATORY), PO-11 (cross-mission semantic replay prevention, also effective at the dispatch boundary), witness W-C-S05 extended |
| C-S06 | PARTIAL → C-S06-R | §2.5.1: BI-8 (resource dimensions), BI-9 (conservative reservation protocol, declared estimate), BI-10 (mission envelope covers authorized work; slot release ≠ budget refund) |
| C-S07 | PARTIAL → C-S07-R | §2.3.1: TS-5 refined (delivery vs launch), TS-8 (occurrence→event recovery, idempotent delivery), TS-9 (governed routing persisted), A-8 extended |

**Rev.02 harmonizations (residual rev.00 interpretations — applied in this same delta, not new
findings):** EI-1/EI-11 provenance note (§2.1.2) · PO-5/PO-9 mandatory aggregate accounting (§2.4) ·
INT-C-P3 detection-not-closure (§3.1) · INT-C-N3 deadline closure only per B-003 invariants (§3.2) ·
B3-6 legacy `chat()` FORBIDDEN / governed `chat()` with durable hook PERMITTED (§2.7) · A-7 INT-C
definitively approved (§6) · AU-4..AU-6 freeze note: no second IAM; principal binding + ceiling
derived from persisted authorizations, also on read/config RPCs (§2.6).

**Central witness:** INT-C-W1 refactored (§3.7) to include at least ONE REAL effect verifiable via
controlled transport, with a deliberate effect-repetition attempt through a new missionId refused
(PO-11); independent validation REQUIRED. Implementation remains PENDING_FINAL_SPEC_ACCEPTANCE; the
four implementation subagents (S-A..S-D, §7) proceed only after gate REV-C-001-03 acceptance.
Tranche B regression 123/123 required (baseline `b21c19d`, ACCEPTED_FROZEN). No git commit/push
performed by the revising subagent.

---

*END of SPEC-C001 Revision 00 (DRAFT). Implementation NOT started (PENDING_SPEC_REVIEW).*