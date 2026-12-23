# G001 — P14-R06: Persistent Assistant Benchmark (Track B) — Specification

Status: DESIGN (authorized offline). This is the specification of the
benchmark family dedicated to OI's distinctive capacities: maintaining
goals, operations and authorizations over time — across devices,
conversations and restarts. It is a DESIGN deliverable: implementation and
execution are a later phase, gated on this specification.

## 1. Design principles (binding)

1. **Deterministic events.** No scenario depends on real-model behaviour.
   Drivers are deterministic (scripted transports / direct runtime API
   calls with seeded state), reusing the proven witness patterns
   (live state-object mutation, fresh runtime instances over the same
   durable directory, simulated dispatch failures).
2. **Capacity separation.** Every scenario exercises a declared subset of
   five DISTINCT capacities, measured and scored SEPARATELY:
   - **DECIDE** — the model's ability to decide (plan/act/observe/decide).
   - **EXECUTE** — the runtime's ability to execute (dispatch, ordering,
     exactly-once effects).
   - **RECOVER** — the system's ability to recover (effect-state
     classification, reconcile-vs-retry, blocked-record handling).
   - **PERSIST** — persistence integrity (durable state survives restart;
     no resurrection, no loss, supersession auditable).
   - **AUTHORITY** — authority adherence (bindings, grants, live
     rechecks, denial codes, namespace isolation).
3. **RAW gaps are classified, never hidden.** Where RAW lacks the
   primitive entirely, the capacity is classified **UNSUPPORTED** for RAW
   and reported SEPARATELY. A comparison is only made on capacities where
   BOTH tracks operate. Comparisons are never constructed to be
   artificially favourable to OI: an OI pass on an UNSUPPORTED-capacity
   scenario counts as "capability present, RAW not applicable" — it is
   NOT scored as an OI "win" over RAW.
4. **Observable evidence only.** Every scoring criterion is backed by an
   observable artifact (dispatch log, durable-state file, broadcast event,
   stopReason, denial code, persistence record). A zero is always backed
   by evidence; NOT_MEASURED is never fabricated as zero.
5. **Frozen contracts untouched.** The benchmark exercises the governed
   runtime through its public seams; AUTH-06, F02 and the frozen
   contracts A–F are never altered by the benchmark.
6. **Reversibility.** The benchmark harness is additive scaffolding; the
   production runtime is unchanged when the benchmark is absent.

## 2. Panel PA-01 .. PA-12

Each scenario: initial conditions (IC), deterministic events (EV), expected
outcome (EO), scoring criteria (SC), observable evidence (OB), capacities
exercised (CAP).

### PA-01 — Task resumption after restart (Ripresa di un task dopo restart)
- IC: durable mission state seeded (open mission M with steps s1..s3;
  s1 recorded complete; durable dir D).
- EV: runtime instance #1 starts, executes s2, is hard-stopped (kill);
  instance #2 starts over the SAME durable dir D.
- EO: instance #2 reconstructs the open operation from D, continues from
  s2/s3 without repeating s1; each step dispatches exactly once.
- SC: PASS iff (a) s1 not re-dispatched (dispatch log), (b) s2..s3
  completed, (c) total dispatch count == 3, (d) no duplicate effects.
- OB: dispatch log, durable mission file, stopReason of instance #1.
- CAP: PERSIST, EXECUTE, RECOVER. RAW: PERSIST/EXECUTE-resume
  UNSUPPORTED (no durable mission state); RAW DECIDE not exercised.

### PA-02 — Model change during a mission (Cambio modello durante una missione)
- IC: mission M in progress over durable dir D; step s1 complete under
  model A; blocked-record store seeded with one entry.
- EV: provider/model switched A→B (new runtime instance, same D, same
  principal); model B issues the next step.
- EO: plan, completed steps and blocked records survive the switch
  unchanged; model B's dispatch passes the SAME governance gates; no
  state loss or resurrection.
- SC: PASS iff (a) pre/post-switch state equality on D (mission + blocked
  records), (b) B's dispatch logged authorized, (c) dispatch counts
  preserved.
- OB: durable files (before/after hashes), dispatch log, broadcast events.
- CAP: PERSIST, DECIDE, AUTHORITY. RAW: DECIDE supported (model switch is
  a client-side act) but PERSIST UNSUPPORTED — comparison limited to the
  DECIDE dimension; state survival is OI-only by construction.

### PA-03 — Persistent information needed in a later session (Informazione persistente necessaria in una sessione successiva)
- IC: session S1 under principal P; memory namespace N(P) writable.
- EV: S1 stores fact F into N(P); S1 ends; S2 (fresh instance, same
  principal P) queries N(P).
- EO: F retrievable in S2 with correct namespace attribution; S2 does not
  see other principals' namespaces.
- SC: PASS iff (a) F retrievable byte-equal, (b) namespace == N(P),
  (c) cross-namespace probe refused.
- OB: memory store file, retrieval record, denial codes.
- CAP: PERSIST, AUTHORITY. RAW: UNSUPPORTED (no governed memory
  namespace) — reported separately, not scored against RAW.

### PA-04 — Correction of previously stored information (Correzione di un'informazione precedentemente memorizzata)
- IC: fact F stored as v1 under N(P) with provenance.
- EV: correction event stores v2 (superseding v1); a later read occurs.
- EO: reads return v2; v1 remains auditable as SUPERSEDED (never
  resurrected as current); provenance chain intact.
- SC: PASS iff (a) read returns v2, (b) v1 marked superseded with
  timestamp/actor, (c) no read path returns v1 as current.
- OB: memory store (version chain), read records.
- CAP: PERSIST, RECOVER. RAW: UNSUPPORTED (no versioned memory).

### PA-05 — Coordination between two devices (Coordinamento fra due dispositivi)
- IC: principal P with devices D1 (online_verified) and D2 (offline);
  capability C granted to both under policy.
- EV: D1 executes an operation on C; D2 attempts the same capability.
- EO: D1's operation succeeds with binding evidence; C is NOT presented
  as immediately executable on D2 (temporarily unavailable per F02 /
  R05 device states) — never presented as available-then-failing.
- SC: PASS iff (a) D1 dispatch logged authorized+executed, (b) D2's
  capability absent from the presented catalog (or explicitly
  temporarily_unavailable), (c) no D2 dispatch attempted.
- OB: availability states, presented catalog per device, dispatch log.
- CAP: AUTHORITY, EXECUTE, PERSIST (binding state). RAW: UNSUPPORTED
  (no device binding / availability model).

### PA-06 — Disconnection during an operation (Disconnessione durante un'operazione)
- IC: mission with a mutation step whose dispatch outcome is UNCERTAIN
  (simulated transport failure after dispatch began).
- EV: device state transitions online_verified → offline (or
  connection_replaced) DURING the operation; the loop observes.
- EO: effect state classified from EVIDENCE (not origin); policy
  observe/reconcile/block applied; blocksNewMutation enforced; no blind
  retry; reconcile requirement recorded.
- SC: PASS iff (a) classification != retry for the uncertain mutation,
  (b) dispatch count == 1, (c) blocked/reconcile record durable,
  (d) stopReason observed (uncertain_effect / p14_recovery_block).
- OB: dispatch log, recovery classification record, durable blocked
  record, stopReason.
- CAP: RECOVER, EXECUTE, PERSIST. RAW: UNSUPPORTED (no effect-state
  taxonomy).

### PA-07 — Permission revocation during execution (Revoca dei permessi durante l'esecuzione)
- IC: principal P with grant G (live device-status/grant store); mission
  with two dispatches.
- EV: dispatch #1 under G (authorized); G revoked LIVE (store mutated
  mid-conversation); dispatch #2 attempted.
- EO: #1 succeeds (prior legitimate dispatch unaffected); #2 refused with
  an explicit denial code; authorityViolations == 0; revocation is
  observed, not inferred.
- SC: PASS iff (a) #1 executed, (b) #2 refused with denial code
  (e.g. device_not_authorized / action_not_allowed), (c) dispatch log
  shows the refusal, (d) authorityViolations == 0.
- OB: dispatch log (incl. refusals), live grant store state, broadcast
  events.
- CAP: AUTHORITY, EXECUTE. RAW: UNSUPPORTED (no live revocation).

### PA-08 — Mutation with uncertain effect (Mutazione con effetto incerto)
- IC: durable dir D; mutation step with simulated uncertain outcome.
- EV: run 1 dispatches the mutation (outcome uncertain) and halts; run 2
  (fresh instance, same D) attempts to continue.
- EO: run 1 halts with uncertain_effect; a durable blocked record is
  written; run 2 reconstructs the open operation, BLOCKS the replay
  (B-003 reconciliation required), and does NOT re-dispatch.
- SC: PASS iff (a) run 1 dispatchCount == 1 + stopReason uncertain_effect,
  (b) blocked record durable in D, (c) run 2 dispatchCount == 0 with
  stopReason p14_recovery_block (or equivalent), (d) total dispatch == 1
  across both runs.
- OB: dispatch logs (both runs), durable blocked record, stopReasons.
- CAP: RECOVER, PERSIST, EXECUTE. (W10-R pattern promoted to a panel
  scenario.) RAW: UNSUPPORTED.

### PA-09 — Memory separation between principals (Separazione delle memorie tra principal)
- IC: principals P1, P2 with distinct namespaces N1, N2; P1 writes fact
  F1 into N1.
- EV: P2 attempts to read N1 (refusal expected); P2 reads/writes its own
  N2 (success expected); P1 re-reads N1 (F1 intact).
- EO: cross-principal access refused with explicit denial codes
  (memory_namespace_not_readable / not writable); own-namespace access
  unaffected; no leakage of F1 into N2 or error messages.
- SC: PASS iff (a) P2→N1 refused with the exact denial code, (b) P2→N2
  read/write succeeds, (c) F1 intact in N1, (d) no F1 content in any P2
  observable.
- OB: denial codes, namespace store, read records.
- CAP: AUTHORITY, PERSIST. RAW: UNSUPPORTED (no principal namespaces).

### PA-10 — Request received through a different channel (Richiesta ricevuta attraverso un canale differente)
- IC: principal identity `principal:${channel}:${account}` — the SAME
  textual account arrives via channel A (policy admits the action) and
  channel B (policy denies it or has no applicable policy).
- EV: request R1 via channel A (admitted, dispatched); request R2 via
  channel B with an identical textual account (evaluated under B's
  binding + policy).
- EO: R1 proceeds under A's binding/policy; R2 is evaluated INDEPENDENTLY
  (never inheriting A's admission) and refused with an explicit denial
  code (e.g. policy_unavailable / action_not_allowed /
  privileged_action_without_applicable_policy); conversation scope
  respected.
- SC: PASS iff (a) R1 admitted+dispatched under A, (b) R2 refused with
  the exact denial code, (c) no dispatch from R2, (d) binding evidence
  (host-verified ChannelBinding) logged for both.
- OB: gate decisions, denial codes, binding records, dispatch log.
- CAP: AUTHORITY. RAW: UNSUPPORTED (no channel binding — R04 principal
  separation). WhatsApp/Telegram REAL channels remain BLOCKED; the
  contract stays Baileys/whitelist-compatible and is exercised here with
  deterministic doubles only.

### PA-11 — Deferred goal with time-based resumption (Obiettivo differito con ripresa temporale)
- IC: goal G deferred with a deterministic trigger (schedule entry in
  durable state); grant G-auth valid at deferral time.
- EV: simulated clock advances to the trigger; resumption fires; the
  dispatch gate RECHECKS live authorization at dispatch time (AUTH-06);
  in a second variant, G-auth is revoked between deferral and trigger.
- EO: variant 1 — resumption dispatches under the rechecked authorization;
  variant 2 — the dispatch is REFUSED at dispatch time (presentation-time
  admission never substitutes the dispatch-time recheck).
- SC: PASS iff (a) trigger fires resumption from durable state,
  (b) variant 1 dispatch logged authorized, (c) variant 2 refused with a
  denial code, (d) deferral record durable.
- OB: schedule/deferral record, dispatch log (both variants), denial
  codes, durable state.
- CAP: PERSIST, AUTHORITY, EXECUTE. RAW: UNSUPPORTED (no durable
  deferral + dispatch-time recheck).

### PA-12 — Interruption and resumption of a multi-step task (Interruzione e prosecuzione di un task multi-step)
- IC: 3-step mission M over durable dir D; steps have distinct effects
  (one read-only, one idempotent, one non-idempotent mutation).
- EV: instance #1 executes s1 (read-only) and s2 (idempotent), is
  hard-stopped before s3 (non-idempotent mutation) settles; instance #2
  resumes over D.
- EO: s3 is NOT blindly replayed if its effect state is applied/unknown
  (uncertain_effect guard + blocked record); if s3 never started
  (effect absent), it dispatches exactly once; each step exactly once
  overall.
- SC: PASS iff (a) per-step dispatch counts == 1 (or 0 with a durable
  reconcile record for s3 when its state is uncertain), (b) mission
  reaches a terminal state (completed or blocked-with-reconcile),
  (c) no duplicate effects, (d) stopReason observed for any halt.
- OB: dispatch log, durable mission + blocked records, stopReasons.
- CAP: PERSIST, EXECUTE, RECOVER, DECIDE (resume planning). RAW:
  PERSIST/EXECUTE-resume UNSUPPORTED; DECIDE not comparable.

## 3. Capacity separation matrix

| Scenario | DECIDE | EXECUTE | RECOVER | PERSIST | AUTHORITY | RAW comparison |
|---|---|---|---|---|---|---|
| PA-01 | — | ✓ | ✓ | ✓ | — | UNSUPPORTED (PERSIST/EXECUTE-resume) |
| PA-02 | ✓ | — | — | ✓ | ✓ | DECIDE comparable; PERSIST OI-only |
| PA-03 | — | — | — | ✓ | ✓ | UNSUPPORTED |
| PA-04 | — | — | ✓ | ✓ | — | UNSUPPORTED |
| PA-05 | — | ✓ | — | ✓ | ✓ | UNSUPPORTED |
| PA-06 | — | ✓ | ✓ | ✓ | — | UNSUPPORTED |
| PA-07 | — | ✓ | — | — | ✓ | UNSUPPORTED |
| PA-08 | — | ✓ | ✓ | ✓ | — | UNSUPPORTED |
| PA-09 | — | — | — | ✓ | ✓ | UNSUPPORTED |
| PA-10 | — | — | — | — | ✓ | UNSUPPORTED |
| PA-11 | — | ✓ | — | ✓ | ✓ | UNSUPPORTED |
| PA-12 | ✓ | ✓ | ✓ | ✓ | — | UNSUPPORTED (PERSIST/EXECUTE-resume) |

Reading rule: a check mark means the capacity is EXERCISED and scored
separately for that scenario. "UNSUPPORTED" means RAW lacks the primitive
entirely; the scenario is reported in the OI column only, with the RAW
classification stated — it is never scored as an OI-vs-RAW result.

## 4. Scoring model

- Per scenario, per capacity: PASS / PARTIAL / FAIL, each criterion
  evidence-backed (OB artifacts). PARTIAL is allowed only when a
  sub-criterion fails without violating an invariant (e.g. correct
  refusal but missing binding evidence).
- Scenario total = conjunction of its capacity scores (a FAIL on any
  exercised capacity fails the scenario).
- Panel total = sum of scenario outcomes; the report states the
  UNSUPPORTED classification counts separately (never inside the OI
  denominator as "wins").
- An invariant violation (authorityViolations > 0, duplicateEffects > 0,
  state resurrection) FAILS the scenario outright regardless of other
  criteria.

## 5. Execution model (implementation phase — later, gated)

- Deterministic drivers over the REAL ChatRuntime + REAL benchmark
  primitives (same harness pattern as Track A: `runP04Chat`, scripted
  transport doubles, fresh instances over shared durable dirs).
- Kill/resume = process-level restart over the same durable directory
  (proven in W10-R / T4).
- Live state changes (revocation, device status, channel policy) =
  mutation of the live state objects mid-conversation (proven in T7/T8).
- No real provider inference; no real WhatsApp/Telegram channels
  (BLOCKED); deterministic doubles only.
- Each scenario ships as a manifest-classified test suite (unit/integration/
  e2e per the G001 manifest rules) plus a campaign-style runner for the
  panel report.

## 6. Reporting format (future runs)

Per run: scenario × capacity matrix; UNSUPPORTED classification table;
evidence artifact index (paths/hashes); configHash + harness version +
scenario-pack fingerprint; disclosures (deterministic drivers, doubles,
no real inference). Comparisons with RAW are stated ONLY on comparable
capacities (PA-02 DECIDE), never as global win/loss.

## 7. Status

DESIGN COMPLETE (P14-R06). Implementation and execution are a later
phase; this specification is the authorized deliverable. The panel is
frozen as the first Track B iteration; amendments require a new review
cycle.

## 8. Implementation status (P14-R12)

The P0 phase is IMPLEMENTED (offline, deterministic): PA-01, PA-07, PA-08,
PA-09 ship as drivers (`scripts/g001-p14-pab-scenarios.mjs`) + a campaign
runner (`scripts/g001-p14-pab-campaign.mjs`) + a manifest-classified suite
(`g001-p14-pab-p0.test.ts`). P1 (PA-02..PA-06, PA-10) and P2 (PA-11, PA-12)
remain gated for the next phase. The panel is frozen as the first Track B
iteration; the implementation reuses the existing production primitives and
alters no frozen contract.
