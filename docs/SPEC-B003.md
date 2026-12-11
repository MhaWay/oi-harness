# SPEC-B003 — Effect Verification & Operational Resume (Tranche B)

**Status:** SPECIFICATION — pending GPT review (OI-CONTINUATION-001: `next_deliverable: B003_SPECIFICATION`, implementation `PENDING_SPEC_REVIEW`).
**Baseline:** `5f1ab41` (B-002 ACCEPTED / FROZEN, suite 62/62). B-001/B-002 accepted surfaces are NOT reopened.
**Directive:** present the complete architectural contract for review BEFORE any implementation.

---

## 0. Purpose and scope

B-003 delivers the two fundamental objectives fixed by REV-B-002-10:

1. **Capability-specific effect verification** — distinguish RELIABLY the receipt of the
   transport from the actual application of the operation, through evidence specific to
   each capability.
2. **Authenticated operational resume** — allow reconciliation and controlled resume of
   missions through an AUTHENTICATED operator, without duplicating effects, replenishing
   consumed budget or bypassing current authorizations.

### Two non-negotiable rules (verbatim from the reviewer)

- The specification must EXPLICITLY distinguish the reconciliation of an effect that may
  already have occurred from the authorization to execute a NEW operation.
- NEVER assume that a timeout equals a not-applied operation, nor that a positive transport
  response constitutes a semantic verification of the effect.

### Out of scope (explicitly)

- Tranche C (Presence Runtime), Tranche D (Persistent Main Brain / Ordis — GitHub issue #1
  is recorded as roadmap input, `immediate_implementation: false`), Tranches E/F/G.
- No new channel adapters, no Presence/Attention Scheduler, no proactive eventing.
- No new dependencies (`new_dependencies: FORBIDDEN`).
- No change to the B-002 dispatch hot path (frozen): verification/reconciliation are
  OFF-LOOP, operator-driven surfaces.

### Permanent constraints (unchanged)

`development_only: true`, `explicit_opt_in: required`, `legacy_default: unchanged`,
`automatic_resume: FORBIDDEN`, `automatic_legacy_fallback: FORBIDDEN`,
`production_cutover: BLOCKED`, `preserve_existing_harness: true`,
`preserve_accepted_invariants: true`.

---

## 1. Effect verification (capability-specific evidence)

### 1.1 Principle

B-002 settles an effect ONLY from trusted evidence and currently the sole trusted evidence
on the gateway path is: **idempotent-class dispatch + transport-acknowledged ok**
(`gateway-transport-ack-idempotent`). Everything else stays unsettled (UNRESOLVED).

B-003 adds a host-provided **EffectVerifier** seam so that MORE capabilities can reach a
trusted settlement — never fewer, never weaker:

```ts
interface EffectVerificationEvidence {
  state: "applied" | "not_applied";        // "unknown" is expressed by the ABSENCE of a record
  evidenceSource: string;                   // capability-specific kind, e.g. "b003-readback-fs.write"
  observedAt: number;                       // epoch ms — must be >= dispatch_intent ts
  verifierId: string;                       // host-registered verifier identity
  detail?: { cause?: string; detailHash?: string }; // sanitized, structured (W04 pattern)
}

interface EffectVerifier {
  capability: string;                       // e.g. "fs.write", "exec", "device:<id>:<op>"
  verify(input: {
    dispatchKey: string; missionId: string; toolName: string; argsHash: string;
    effectClass: EffectClass; intentTs: number;
  }): Promise<EffectVerificationEvidence | null>;  // null => still unknown (fail closed)
}
```

- Verifiers are registered at kernel construction (`verifiers?: EffectVerifier[]`,
  explicit opt-in). A kernel WITHOUT verifiers behaves EXACTLY as B-002 (conservative
  default unchanged; legacy path untouched).
- `verify` returns `null` or `{state:"unknown"}`-equivalent semantics => NO settlement
  record is written; the effect stays uncertain (fail closed).

### 1.2 Capability evidence catalogue (initial, conservative)

| Capability | Evidence | Settlement |
|---|---|---|
| `fs.write` (local/device) | READ-BACK: re-read the target, compare hash with the intended content hash recorded in the intent (`argsHash` + content digest) | `applied` iff read-back matches; `not_applied` iff read-back shows the target provably unchanged AND the device ledger shows no execution; else `null` |
| `exec` (local/device) | durable result record of the dispatch (exit surface + sanitized output digest, already persisted by B-002 settlement) cross-checked with the device-side execution ledger where the device protocol provides one | `applied` iff the ledger attests execution; `not_applied` iff the ledger provably shows non-execution; else `null` |
| idempotent reads (`fs.read`, `*_list`, `*_search`, `asr_transcribe`, ...) | UNCHANGED from B-002: transport ack IS the semantic evidence (`gateway-transport-ack-idempotent`) | no new verifier needed |
| device mutations with an operation-id protocol | device-side ack carrying the operation id issued at dispatch | `applied` iff the device attests the exact operation id; else `null` |
| everything else | no verifier registered | stays uncertain (B-002 semantics) |

### 1.3 Hard rules

- A timeout, a disconnect, a transport error or a missing response NEVER yields
  `not_applied`. Non-application requires POSITIVE evidence (e.g. read-back + ledger).
- A transport `ok` NEVER yields `applied` outside the frozen idempotent-read path.
- Evidence is DATA: content read back is hashed/sanitized, never interpreted as
  instructions (untrusted-input rule of the OI trust model).

---

## 2. Trust model (origin, reliability, temporal validity)

1. **Origin:** every settlement produced by B-003 carries `verifierId` from the
   construction-time registry; an unregistered verifier identity is refused by the
   writer schema gate (and by the fold).
2. **Reliability:** verifier results are trusted ONLY as much as their evidence source;
   the source string is persisted and auditable (`verifiedBy` vocabulary extension —
   see §5, no new line kind).
3. **Temporal validity:** `observedAt >= dispatch_intent.ts` is enforced by the writer
   pre-append check AND by the recovery fold (evidence of an effect cannot predate the
   intent that caused it). `observedAt <= reconciliation time` holds by construction
   (the verifier runs inside the reconcile call).
4. **Scope:** evidence is dispatchKey-scoped: it can never settle a DIFFERENT dispatch,
   in this or any other mission (cross-mission evidence refused by the fold).
5. **No cache across crashes:** a crashed reconciliation persists NOTHING until the
   settlement act; re-reconciliation re-runs the verifier (stale cached evidence is
   never trusted).

---

## 3. State transitions (allowed / forbidden)

Mission statuses and effect states remain EXACTLY the B-001 set:
`OPEN, RUNNING, UNRESOLVED, CLOSED, QUARANTINED, JOURNAL_INCONSISTENT` /
effect: `applied, not_applied, unknown(unsettled)`.

### Allowed (additive)

- `UNRESOLVED --(reconcileMission: authenticated operator + trusted evidence)-->`
  effect settlement records; when ALL dispatches of the mission are settled, the fold no
  longer marks RC-2 UNRESOLVED => the mission follows the NORMAL frozen path
  (RUNNING => CLOSED via the existing close rules).
- `resumed` record (B-001 kind, `byOperator: true`) written by `resumeMission` on an
  UNRESOLVED mission, with monotonic `resumeEpoch`.

### Forbidden (fail closed)

- Automatic UNRESOLVED => RUNNING at startup (B-N06 unchanged).
- Re-dispatch of an already-registered dispatchKey (B-002 guard unchanged).
- Deadline extension or replacement at reconcile/resume (persisted deadline is the
  BOUND one — R02/F01-R2 unchanged).
- Budget reset or replenishment at reconcile/resume (F02-R floors unchanged).
- Effect settlement WITHOUT a trusted evidence record.
- Mission status transitions outside the frozen set; no new mission statuses.

---

## 4. Reconciliation

`reconcileMission(missionId, { operatorId, operatorAuth }): ReconcileReport`

1. **Operator gate:** `operatorAuth` is the result of the HOST authentication surface
   (the kernel never implements IAM — same pattern as `authorityFor`). Absent/failed
   operator authentication => structured refusal, ZERO journal writes.
2. **Per unsettled dispatch** (writer order, one settlement act at a time):
   - select the verifier by capability; run `verify`;
   - `applied` => write `effect_settled(applied, verifiedBy="b003-<source>")`;
   - `not_applied` => write `effect_settled(not_applied, verifiedBy="b003-<source>")`;
   - `null`/unknown => NO record; the dispatch stays uncertain.
3. **Reconciliation NEVER re-executes an operation.** Settling `not_applied` does NOT
   authorize a new attempt: a new attempt is a NEW dispatch (new step/elemIndex => new
   dispatchKey) subject to the FULL B-002 boundary (budget pre-commit, live authority
   re-check, W01/W05, write-ahead intent).
4. **The explicit distinction (reviewer requirement):**
   - RECONCILIATION = resolving the state of an effect that MAY have occurred
     (settlement records only, no new effects, no new authorization);
   - NEW OPERATION = a fresh dispatch, authorized independently by the CURRENT grants
     and the B-002 boundary. The two acts produce different records and are never
     conflated by the runtime or the fold.
5. The report enumerates, per dispatchKey: settled state, evidence source, or
   `unknown_retained` — observable, structured, never silent.

---

## 5. Journal / schema footprint (conservative, additive)

- **NO new line kinds.** B-003 reuses the frozen `effect_settled` kind. The settlement
  gains OPTIONAL additive payload fields (W04 precedent: structured diagnostics already
  ride as extra payload fields):
  `{ verifiedAt?: number, verifierId?: string, evidenceSource?: string, detailHash?: string }`
  — validated WHEN PRESENT by the single schema gate (`validateLine`: writer pre-append
  == strict open == recovery fold). Old journals (without these fields) open and fold
  EXACTLY as before: full backward compatibility, zero migration.
- The `resumed` kind (B-001) is reused unchanged for operational resume
  (`byOperator: true`, `operatorId`, `resumeEpoch >= 1`).
- The `verifiedBy` vocabulary is EXTENDED with `b003-*` source strings (strings, not
  schema); the frozen `gateway-transport-ack-idempotent` and
  `pre-transport-authority-refusal` values keep their exact B-002 semantics.

---

## 6. Operational resume

`resumeMission(missionId, { operatorId, operatorAuth, grantsView }): ResumeReport`

1. **Explicit authenticated operator** — `automatic_resume: FORBIDDEN` holds: startup
   NEVER resumes (B-N06 unchanged); resume exists ONLY as this explicit, operator-bound
   entry point.
2. **Preconditions:** mission status UNRESOLVED (terminal missions are never resumed —
   R02 unchanged); operator authentication verified by the host surface (absent =>
   refusal, fail closed).
3. **Identity binding:** the ORIGINAL mission identity is preserved — sessionId,
   principalId, runId, contextHash, deadlineAt are NEVER rebound or extended (B-002
   F01-R2 model). The operator identity is recorded SEPARATELY (`resumed.operatorId`):
   the operator authorizes the RESUME ACT, not the mission's operations — every mission
   operation after resume still runs under the bound principal through the full B-002
   boundary with CURRENT grants.
4. **Authorization at resume time:** `grantsView` (host-supplied current grants view —
   same pattern as `budgets()`) is re-checked for every pending/potential operation:
   a grant revoked during the uncertain window BLOCKS the corresponding new attempt
   (revocation honored at resume, and per dispatch via the unchanged B-002 re-check).
5. **Budget continuity:** counters floor at `max(local, durable, snapshot) + 1`
   (F02-R model unchanged); the elapsed floor and the persisted deadline are unchanged;
   resume writes NO budget reset and NO deadline extension.
6. **Concurrency:** `resumeEpoch` is CAS-checked against the folded state; the journal
   exclusive lock serializes writers; two concurrent resumes => one proceeds, the other
   observes the stale epoch / lock and is refused (no duplicate resume records).
7. **Crash consistency:** append-only journal; a crash DURING resume leaves either
   (a) no `resumed` record (epoch intact, resume can be retried) or (b) the `resumed`
   record with effects still unsettled (epoch consumed; effects reconcilable afterwards;
   settlement is the atomic act — a crashed verifier never persists partial evidence).
   Torn-tail handling remains the B-001 rule.

---

## 7. Concurrency protection

- All journal mutations serialize on the exclusive lock (B-001) — reconcile and resume
  inherit this.
- Settlement acts are dispatchKey-scoped and idempotent: a second settlement of the
  same key is refused (already-settled guard, additive check in the writer + fold).
- `resumeEpoch` monotonicity is enforced by the writer (epoch must be exactly
  foldedEpoch + 1) and re-validated by the fold.
- Verifier execution happens OUTSIDE the lock (async, bounded by the reconcile call);
  only the settlement write takes the lock.

---

## 8. Threat model

| Threat | Mitigation |
|---|---|
| Replay of reconcile/resume | epoch CAS + already-settled guard + idempotent verifier semantics; duplicate settlement refused |
| Operator impersonation | operator authentication is host-surface; absent/failed => refusal; the kernel never guesses an identity (fail closed) |
| Forged evidence | schema gate (writer == open == fold); `verifierId` must be construction-registered; `observedAt >= intent ts` enforced; detail sanitized/hashed (W04) |
| Stale/cached evidence | no cross-crash cache; re-reconciliation re-runs the verifier; evidence dispatchKey-scoped |
| Revocation abuse | grants re-checked at resume AND per dispatch (B-002 re-check unchanged); revoked => new attempt blocked |
| Race conditions | lock serialization + epoch CAS + key-scoped settlements |
| Timeout abuse | timeout NEVER settles `not_applied`; unknown stays unknown |
| Transport-OK abuse | transport receipt NEVER settles `applied` outside the frozen idempotent-read path |
| Privilege escalation via resume | operator authenticates the RESUME ACT only; operations run under the bound principal + current grants through the full boundary |

---

## 9. Acceptance criteria (INT-30 series — new, B-003-scoped)

Same discipline as B-001/B-002: REAL code paths, no mocks of the unit under test; only
the device/verifier transports are faked. Positive, negative and fault-injection cases:

### Positive
- INT-30R-1: `fs.write` uncertain dispatch reconciled via read-back => `effect_settled(applied)`
  with `b003-readback` evidence => fold no longer UNRESOLVED => clean close.
- INT-30R-2: `exec` uncertain dispatch reconciled via device ledger attestation => settled applied.
- INT-30R-3: idempotent-read path UNCHANGED (B-002 INT-15/INT-18 semantics preserved;
  `gateway-transport-ack-idempotent` still the evidence).
- INT-30R-4: authenticated resume of an UNRESOLVED mission => `resumed` record with
  epoch 1; post-resume dispatch runs under the bound principal with current grants.

### Negative
- INT-30N-1: reconcile/resume WITHOUT operator authentication => structured refusal,
  ZERO journal writes.
- INT-30N-2: resume with a grant revoked during the uncertain window => the pending
  operation is blocked (new attempt refused at the live re-check).
- INT-30N-3: re-dispatch of an already-registered key => refused (B-002 guard).
- INT-30N-4: "verification" based ONLY on a timeout => refused; the effect stays
  unknown (no settlement record).
- INT-30N-5: resume attempting a deadline extension or budget reset => refused
  (monotonicity/floors).
- INT-30N-6: unregistered `verifierId` in a smuggled journal => refused by the strict
  open / fold (JOURNAL_INCONSISTENT or corrupt record — fail closed).
- INT-30N-7: evidence with `observedAt < intent ts` => refused pre-append and at fold.

### Fault injection
- INT-30F-1: SIGKILL mid-reconciliation (verifier in flight) => journal consistent;
  re-reconciliation idempotent (no partial evidence persisted).
- INT-30F-2: SIGKILL after `resumed` but before settlement => epoch consumed, effects
  unsettled, subsequent reconcile settles normally.
- INT-30F-3: torn tail during a settlement append => B-001 truncation rule; fold coherent.

### Regression
- Full B-001/B-002 suites (62/62) re-run GREEN; legacy-default suites unchanged
  (no hook / no verifiers => pre-existing behaviour bit-identical).

---

## 10. API surface (summary — implementation pending spec review)

```ts
// DurableKernel construction (explicit opt-in, development_only gate unchanged):
{ ..., verifiers?: EffectVerifier[], grantsView?: () => GrantsView }

// New operator-driven methods (off-loop; the dispatch hot path is UNCHANGED):
reconcileMission(missionId: string, opts: { operatorId: string; operatorAuth: OperatorAuthResult }): ReconcileReport
resumeMission(missionId: string, opts: { operatorId: string; operatorAuth: OperatorAuthResult }): ResumeReport
```

`OperatorAuthResult` is the HOST authentication surface result consumed (never
implemented) by the kernel — the same trust pattern as `authorityFor`.

---

## 11. Requirements traceability (note for roadmap consolidation)

- DoD items served by B-003: "Durabilità, riconciliazione e ripresa controllata";
  "Sicurezza e gestione dei guasti verificate".
- GitHub issue #1 (Ordis persistent Main Brain, Tranche D): B-003's reconciliation and
  authenticated-resume primitives are the durability/reliability foundation the issue's
  "restart recovery without blind replay of effects" and "durable mission references"
  requirements will build on. Issue #1 remains `INCORPORATE_IN_ROADMAP`,
  `immediate_implementation: false` — NOT implemented here.
- Family voice-distinction requirement (timers for everyone vs identity-gated sensitive
  operations; voice recognition alone NEVER authorizes): belongs to Tranche F
  (Device & Ambient) identity binding — recorded as roadmap input, not a B-003 concern.

## 12. Assumptions (conservative, modular, reversible — documented per OI-CONTINUATION-001)

1. Verification is OFF-LOOP (operator-driven) — the B-002 synchronous dispatch hot path
   is untouched; reversible by removing the verifiers registration.
2. No new journal line kinds — additive optional fields only; old journals unaffected.
3. The kernel consumes host-provided authentication/grants/budget surfaces — no new IAM,
   no new dependencies, no new policy engine.
4. `not_applied` requires POSITIVE evidence — the conservative direction (unknown stays
   unknown) is preserved everywhere a verifier cannot prove non-application.
5. INT-30 series is NEW (B-003-scoped) — no existing INT series is modified; B-002
   frozen components stay frozen.
