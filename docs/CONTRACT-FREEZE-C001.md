# CONTRACT FREEZE — SPEC-C001 Presence Runtime (Tranche C / C-001)

**Freeze authority:** the external gate **REV-C-001-03** (`verdict: SPEC_ACCEPTED`,
`specification: FROZEN_WITH_NORMATIVE_CLARIFICATIONS`).
**Spec baseline:** commit `c69f914` (`SPEC-C001.md` Revision 02, `ACCEPTED_FROZEN`).
**Tranche B baseline:** `b21c19d` (`ACCEPTED_FROZEN`; regression **123/123 REQUIRED**).
**Role:** Host Agent = Technical Lead / `integration_owner` — contract freeze,
controlled integration, final responsibility. The external authority = `acceptance_authority`.

This document freezes the interfaces that connect the four work areas so the four
implementation subagents (S-A/S-B/S-C/S-D) can build **compatible** components
without interpreting the shared invariants on their own (the external authority REV-C-001-03 §2).

---

## 1. Frozen shared contracts

**Location:** `packages/core/src/presence-contracts.ts` — owned by the LEAD.
Subagents import from `@o-harness/core` and **NEVER modify** this file (changes go
through the lead). Style mirrors `b003-contracts.ts`: pure types + pure validation
helpers, no side effects. Node `--experimental-strip-types`: **NO enums, NO
namespaces, NO constructor parameter properties.**

| # | Contract | Responsibility | Spec / invariants | Primary area |
|---|----------|----------------|-------------------|--------------|
| 1 | `PresenceEvent` (+`PresenceEventOrigin`) | identity, provenance, causality | §2.1/§2.1.2, EI-1..EI-14 | S-A |
| 2 | `WakeRecord` (+`WakeState`) | durable lifecycle of the evaluation | §2.1.1, EI-7..EI-10/EI-15/EI-16 | S-A |
| 3 | `EvaluationResult` | structured model proposal (NOT authority) | §2.2.1 stage-1, R-2 | S-C |
| 4 | `AuthorizedDecision` | Control Decision Gate verdict | §2.1.1/§2.2.1, EI-7 | S-C |
| 5 | `MissionLaunchReservation` | stable wake → mission association | §2.1.1, B3-4, EI-8 | S-C |
| 6 | `ScheduledOccurrence` | occurrence identity + delivery | §2.3.1, TS-5/TS-6/TS-8/TS-9 | S-B |
| 7 | `PersistentObjective` (+`ObjectiveAggregateAccounting`) | lifecycle, ownership, revision | §2.4, PO-7..PO-11 | S-A |
| 8 | `ObjectiveContribution` (+`HandoffRef`) | results, effects, handoff | §2.4, PO-1/PO-3/PO-11 | S-A |
| 9 | `ResourceReservation` (+`ResourceReservationDimensions`) | aggregate accounting + limits | §2.5.1, BI-4..BI-10 | S-B |
| 10 | `PresenceAuthorityBinding` | principal, authorizations, ceiling | §2.6, AU-1..AU-6 | S-C |
| 11 | `GovernedRoutingPolicy` | persistent opt-in + non-downgrade | §2.3.1 TS-7/TS-9, §2.7 B3-6 | S-C |
| 12 | `InterventionRequest` | conditions requiring authorized intervention | §2.7 B3-2, §2.3 TS-3, EI-8(c) | S-C |

Supporting: `MotivatedDecisionRecord` (§2.9), `NodeStateSample` (§2.10).

**Pure helpers already frozen** (encode shared invariants; reuse, do not reimplement):
`trustForSourceKind`, `derivePresenceEventOrigin` (EI-1/EI-11), `derivePresenceEventIdentities`
(EI-12), `stampPresenceEventCausality` (EI-13/EI-14, over-depth fail-closed),
`validateWakeTransition` (EI-7), `intersectPresenceAuthority` (AU-5),
`validatePresenceEvent`, `validateScheduledOccurrence` (TS-8).

---

## 2. the external authority operational clarifications (applied in this freeze — NOT new findings)

These are implementative clarifications of already-approved invariants (the external authority REV-C-001-03 §2):

1. **PO-11 (cross-mission replay).** Different arguments do NOT prove a mutation is
   new. Absent an authoritative binding to new work, adopt the conservative behavior
   and **REFUSE**. → Encoded in `ObjectiveContribution.verifiedEffects` (registry by
   journal value) + the Control Decision Gate check (`AuthorizedDecision.checksPassed.objectiveReplay`),
   effective **also at the dispatch boundary** (S-C `presence-routing`).
2. **BI-10 (slot recovery).** A gateway crash does NOT prove a remote inference ended.
   Recover slots **without refunding budget** and **without uncontrolled concurrency**.
   → Encoded in `ResourceReservation.slotsReleased` (slot release ≠ budget refund);
   consumed budget is NEVER auto-refunded on crash (BI-9 step 5).
3. **EI-7 (transition branches).** Transitions must anticipate IGNORE / RESCHEDULE /
   ACT explicitly. **Only an authorized ACT reaches the launch reservation.** →
   Encoded in `WakeState` + `validateWakeTransition` (helper refuses launch for
   unauthorized/RESCHEDULE/IGNORE; ACT cannot skip to outcome_recorded).
4. **INT-C-W1 (central witness).** If the first mission's mutative effect requires
   B-003 reconciliation, use the already-accepted authenticated path. The witness
   must NOT simulate a nonexistent verification nor attribute operator authority to
   the Presence Plane. → S-D builds the witness with a controlled transport adapter;
   `InterventionRequest.operatorVisible` is always true (Presence Plane never auto-acts).

---

## 3. File ownership map (single owner per shared file — Tranche B model)

**Subagents NEVER git commit/push.** The lead integrates + reviews the diff; external reviews DELTA per gate.

### LEAD (Host Agent / integration_owner) — owns:
- `packages/core/src/presence-contracts.ts` (frozen contracts — subagents import, never modify)
- `packages/core/src/index.ts` (export line only)
- `docs/CONTRACT-FREEZE-C001.md` (this document)
- `docs/SPEC-C001.md` (FROZEN — never modify)
- Integration wiring in `packages/gateway/src/gateway.ts` (governed components behind opt-in; DurableKernel construction; opt-in OFF ⇒ bit-identical to `b21c19d`)
- Existing lead-owned files subagents REUSE but do NOT modify: `initiative.ts`, `scheduler.ts`, `chat.ts`, `core/durable-kernel.ts`, `core/authority.ts`, `core/loop/*`, `core/context/*`, `toolbroker.ts`

### S-A (Durable Stores) — owns (new files):
- `packages/core/src/presence-event-log.ts` — `PresenceEventLog`: append/list/get (JSONL + atomicWrite + exclusive writer + fsync-before-ack + deterministic fold); seq assignment; dedup (dedupKey); checkpoint per `(eventId,watchId)` (EI-9); **fan-out membership CLOSED at dispatch (EI-15)**; **compaction preserves dedupKey/eventId/missionId (EI-16)**; normalization hook (identity/origin/trust/dedup/causality via frozen helpers).
- `packages/core/src/presence-wake-ledger.ts` — `WakeRecord` store: lifecycle transitions (EI-7, fsync-before-ack, distinguishes PROPOSAL from AUTHORIZED decision); recovery classification (EI-8 a–e); launch_uncertain marker.
- `packages/core/src/objective-runtime.ts` — `ObjectiveRuntime`: `PersistentObjective` + `ObjectiveContribution` + `HandoffRef` stores (ProjectRuntime sibling-atomic pattern); lifecycle (PO-7); owner isolation (PO-8); goal revision (PO-8); **aggregate accounting MANDATORY (PO-5/PO-9)**; contribution registry with verified effects (PO-11).
- `packages/core/src/presence-normalizer.ts` — event normalization unifying channels (uses frozen helpers; no caller-text trust).

### S-B (Attention & Temporal) — owns (new files):
- `packages/gateway/src/presence-attention-scheduler.ts` — Attention Scheduler over the **reused** `InitiativeRuntime` skeleton + **C-N01 gate before wake**; priority/fairness/coalescence/backpressure/rate caps; connects chat.ts queue/isBusy (the legacy fire path bypasses it).
- `packages/gateway/src/presence-temporal-scheduler.ts` — `ScheduledOccurrence` identity + persistence (TS-5: persisted BEFORE execution; nextRunAt updated only after durable); deterministic catch-up (TS-6, all 6 situations); startup deadline-recovery sweep via journal close path (TS-3: DETECTS deadline, never closes autonomously); governed routing persisted (TS-9).
- `packages/gateway/src/presence-initiative-bounds.ts` — bounded-initiative enforcement: wake budgets/cooldown/frequency caps/stagnation→suspend (BI-1..BI-7); `ResourceReservation` dimensions + conservative reservation protocol (BI-8..BI-10); **never call a mission's `noteStagnationEpisode()` for an external watch (BI-2 rev.01)**.

### S-C (Control Integration) — owns (new files):
- `packages/gateway/src/presence-control-plane.ts` — tool-less Cognitive Evaluation (provider + Context Compiler, output `EvaluationResult` IGNORE/RESCHEDULE/ACT_PROPOSAL + reason) → Control Decision Gate (`AuthorizedDecision`, checks authority/budget/objectiveReplay/ceiling) → "model evaluates and proposes, runtime authorizes". **PO-11 replay check here AND at dispatch.**
- `packages/gateway/src/presence-authority.ts` — `PresenceAuthorityBinding` REUSING `acquireAuthority`/`createDispatchGate` (NO new grant type, AU-2/A-5); principal derived from runtime (not a caller string); ceiling DERIVED from persisted authorizations incl. read/config RPCs (AU-4..AU-6; **no second IAM**); effective authority = intersection (AU-5).
- `packages/gateway/src/presence-routing.ts` — wake→NEW-mission routing through the B-003 seam (`MissionLaunchReservation`, R-5 day-N+k = NEW mission); `GovernedRoutingPolicy` (TS-7/TS-9 non-downgrade; **B3-6 legacy `chat()` FORBIDDEN in governed mode; governed `chat()` with durable hook is the only legal form**); `InterventionRequest` (B3-2: record + operator-visible notification, NEVER constructs the operator act); node-state dimensions (§2.10); resource-management choke point; `MotivatedDecisionRecord` (§2.9). **B3-3: no post-resume escape hatch. B3-6: unmanaged/minion paths EXCLUDED from governed mode (fail-closed).**

### S-D (Independent Validation) — owns (new test files):
- `packages/gateway/test/int-c-*.test.ts` — INT-C series (positive/negative/concurrent/fault-injection; **26 criteria** P1-P9/N1-N6/X1-X3/F1-F8 preserved) + RFC-0003 torture suite.
- `packages/gateway/test/int-c-witness.test.ts` — **INT-C-W1** central witness (multi-day continuity; ≥1 REAL effect via controlled transport; deliberate repeat-attempt via new missionId REFUSED by PO-11).
- `packages/gateway/test/int-c-controlled-transport.ts` — test-only transport adapter recording the effect durably (verifiable by observation).
- Regression gate: **62 baseline + 61 INT-30 stay green (123/123)**; `conditional_test_skips: FORBIDDEN`.

**S-D may start test preparation IMMEDIATELY after this freeze** (interfaces are
frozen), without waiting for S-A/S-B/S-C completion (the external authority REV-C-001-03 §3).

---

## 4. Invariants each area MUST respect (non-negotiable)

- **S-A:** EI-1..EI-16 (event identity/origin/trust/dedup/causality/bounds; durable
  lifecycle; fan-out membership; compaction identity); PO-5/PO-7/PO-8/PO-9/PO-11
  (objective lifecycle/ownership/revision/aggregate accounting/replay registry);
  TS-5/TS-8 (occurrence persistence + idempotent delivery); R-4 (sibling stores;
  journal FROZEN — reference missionId by value, never modify).
- **S-B:** C-N01 (event ≠ authority — gate before wake); C-N02 (persistence ≠
  continuous inference); BI-1..BI-10 (bounds; durable bounds; enforce-or-remove
  Watch.actions; reservation-before-inference; atomic admission; limits; periods;
  dimensions; slot release ≠ budget refund); TS-3/TS-5/TS-6/TS-9 (temporal);
  R-5 (day-N+k = NEW mission, own deadline, never extends).
- **S-C:** C-N03 (wake ≠ automatic resume); R-1 (no component writes grants/ceiling);
  R-2 (every model call carries motivation + budget check); R-6 (LLM LAST —
  deterministic filters before the model); AU-1..AU-6 (event≠authority at wake layer;
  bounded presence principal; intersection; NO presence-grant type); B3-2/B3-3/B3-5/B3-6;
  EI-7 (only authorized ACT launches); PO-11 (replay control at dispatch boundary).
- **S-D:** INT-C 26 criteria PRESERVE; 7 witnesses W-C-S01..W-C-S07; central witness
  INT-C-W1 (real effect via controlled transport; multi-day continuity; repeat-attempt
  refused); independent validation REQUIRED; conditional_test_skips FORBIDDEN.

---

## 5. Integration seams (reuse, never fork — R-7 / A-1)

- **Durable seam:** `DurableBoundaryHook` on `chat()` (from `core/durable-kernel.ts`;
  `requireFullDurableHook`). Governed missions cross the durable boundary here. UNCHANGED.
- **Authority:** `acquireAuthority(opts): AuthoritySnapshot` + `createDispatchGate(grants, opts)`
  with `ceilingLocalOps` / `remoteCeilingForPrincipal` (EXEC-F03: a grants entry is a
  permission WITHIN the ceiling). The presence principal REUSES these — no new grant type.
- **Attention skeleton:** `InitiativeRuntime` (Watch/Signal/emit/pump/fire). The legacy
  `#fire` calls `chat()` directly — governed mode inserts the C-N01 gate + routes via
  the Control Plane, NOT direct chat.
- **Temporal skeleton:** `SchedulerRuntime` (Job/JobCadence/tick/#fire). The legacy
  `#fire` calls `chat()`/`spawn()` directly + updates nextRunAt after fire — governed
  mode emits PresenceEvents, persists ScheduledOccurrence BEFORE execution.
- **Gateway wiring:** `gateway.ts` wires scheduler/initiative `chat`/`spawn`/`send`
  options. Governed components are wired BEHIND opt-in by the LEAD; legacy paths remain
  for opt-in OFF (bit-identical to `b21c19d`).

---

## 6. Reuse-first + permanent constraints

- **R-7 / A-1:** THIN presence layer over existing subsystems; NO fork of grants /
  toolbroker / dispatch-gate / audit / scheduler / loop.
- **R-4 / A-2:** sibling stores; the frozen mission journal (JOURNAL_VERSION=1) is
  NEVER modified by Tranche C.
- **A-3:** ALL enforcement keyed off explicit opt-in (`development_only`, `legacy_default`
  unchanged). **Opt-in OFF ⇒ behaviour bit-identical to `b21c19d` (INT-C-N6).**
- **A-4:** budget truth single-sourced in the mission journal; objective carries horizon +
  contribution registry; presence wake budgets pre-committed via `budget_committed`.
- **A-5:** presence principal = bounded identity with explicit ceiling, REUSING
  acquireAuthority/createDispatchGate — never a new grant type.
- **A-6:** event dedup/causality are UPSTREAM; effect-level replay protection stays
  governed by B-003, never relaxed.
- **A-8 / TS-7 / TS-9:** governed vs legacy is a DURABLE distinction; restart with opt-in
  disabled NEVER downgrades governed work; governed policy persisted on watch/job/objective
  + pending work.
- **Permanent (the external authority YAML):** `development_only: true`, `explicit_opt_in: required`,
  `legacy_default: unchanged`, `automatic_resume: FORBIDDEN`, `blind_effect_replay: FORBIDDEN`,
  `policy_downgrade: FORBIDDEN`, `automatic_legacy_fallback: FORBIDDEN`,
  `new_dependencies: FORBIDDEN` (only atomicWrite / JSONL fold / EventEmitter-Bus /
  AuditStore / existing RPC-CLI patterns), `production_cutover: BLOCKED`.

---

## 7. Acceptance gates (C-001)

| Gate | Requirement |
|------|-------------|
| Tranche B regression | **123/123** (62 baseline + 61 INT-30) stay green |
| INT-C criteria | **26** (positive / negative / concurrent / fault-injection) PRESERVE |
| Specific witnesses | **7** (W-C-S01…W-C-S07) |
| Central witness | **INT-C-W1** (multi-day operational continuity; real effect via controlled transport; repeat-attempt refused) |
| Test skips | `conditional_test_skips: FORBIDDEN` |
| Independent validation | REQUIRED (S-D) |
| Acceptance authority | the external authority |

Criterion counts are NOT necessarily the final test count (sub-cases may require more
distinct tests). Isolated functioning of stores/scheduler/kernel is NOT sufficient —
the central evidence must show OI maintaining an objective across a restart, receiving a
significant event, evaluating, authorizing work, executing a durable mission, and
continuing without replicating previous effects.

---

## 8. Deployment rules

1. Subagents implement ONLY their owned files (write scopes above); they NEVER modify
   lead-owned or other-area files, and NEVER git commit/push.
2. Subagents import the frozen contracts from `@o-harness/core`; any needed contract
   change is REQUESTED to the lead (who alone edits `presence-contracts.ts`).
3. Every component lands BEHIND the opt-in; with opt-in OFF the behaviour is
   bit-identical to `b21c19d`.
4. The lead integrates (gateway wiring + DurableKernel construction), validates the full
   suite (123/123 + INT-C), reviews the diff, and reports DELTA to the external authority per gate.
5. The external authority is the reference; the user (Manu) is not required for operational confirmations
   (`user_input_required: false`).

---

## 9. Final acceptance record — Tranche C CLOSED (the external authority REV-C-001-12)

**Gate:** REV-C-001-12 (verdict `ACCEPTED_FROZEN`; `remaining_blocking_findings: 0`).
**Commit reviewed:** `e6e966a41eeff97b54b67b46209cf06973ada518` (baseline `2cecb19`).
**Final invariants:** FCL-01 / FCL-02 / FCL-03 / FCL-04 all `ACCEPTED_FROZEN`.
The FCL-01 residual (NON_TOKENIZER_CONSERVATIVE_BOUND) was closed by
C001_FCL01_FALLBACK_CLOSURE: the Presence reservation WITHOUT the
authoritative tokenizer binds the DEPLOYMENT'S EFFECTIVE CONTEXT WINDOW
(the same resolved limit A-005 checks) as the conservative upper bound of
the entire governed inference; NO verifiable window => REFUSE; ordinary
chat keeps the A-005 behaviour unchanged; NO new tokenizer.
**Validation reported:** 583 tests / 579 pass / 4 known environmental
failures (atomicWrite rename semantics; process tool start pid+log;
instance registry; voice defaults — documented, NOT deleted from the
technical register; their resolution + clean production-environment
verification belong to the production-readiness gate) / 0 new regressions
/ 0 conditional skips / independent validation ACCEPT.
**Tranche status:** A / B / C `ACCEPTED_FROZEN` (3/7); **D `UNBLOCKED` —
specification `AUTHORIZED`, implementation `PENDING_SPEC_ACCEPTANCE`**
(`existing_primitives_reuse: REQUIRED`; `user_proposal_issue_1:
IN_SCOPE_FOR_DESIGN`); E / F / G `PLANNED`; `production_cutover: BLOCKED`;
`legacy_default: PRESERVE`; `development_only_opt_in: REQUIRED`;
`automatic_resume: FORBIDDEN`; `blind_effect_replay: FORBIDDEN`;
reopening accepted tranches without demonstrated regression FORBIDDEN.
**Next deliverable:** SPEC-D001 rev00 + REUSE-AUDIT-D001 (Tranche D —
Persistent Main Brain "Ordis") -> review REV-D-001-01.
**Final project acceptance:** NOT_YET_REACHED.
