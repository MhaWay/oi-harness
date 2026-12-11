# SPEC-B003 — Effect Verification & Operational Resume (Tranche B) — REVISION 02

**Status:** SPECIFICATION REVISION 02 — pending GPT review (REV-B-003-01: `SPEC_CHANGES_REQUIRED`, findings S01–S06; `next_deliverable: B003_SPECIFICATION_REVISION_02`; `user_input_required: false`).
**Baseline:** `829e34d` (revision 01) → this revision. B-001/B-002 accepted surfaces remain FROZEN at `5f1ab41`.
**Review chain:** REV-B-003-01 (S01–S06, all P0) → Revision 02 addresses every finding (§13 response matrix).
**Directive:** docs-only; implementation NOT_YET_AUTHORIZED until the revised contract is accepted.

---

## 0. Purpose, scope and permanent constraints

B-003 delivers the two fundamental objectives fixed by REV-B-002-10:

1. **Capability-specific effect verification** — distinguish RELIABLY transport receipt
   from actual application of the operation, through evidence specific to each capability.
2. **Authenticated operational resume** — reconciliation and controlled resume of missions
   through an AUTHENTICATED operator, without duplicating effects, replenishing consumed
   budget or bypassing current authorizations.

### Non-negotiable rules (REV-B-002-10 verbatim)

- EXPLICITLY distinguish the reconciliation of an effect that may already have occurred
  from the authorization to execute a NEW operation.
- NEVER assume a timeout equals a not-applied operation; NEVER treat a positive transport
  response as a semantic verification of the effect.

### Final scope (REV-B-003-01 §4)

| IN SCOPE | OUT OF SCOPE |
|---|---|
| Capability evidence (persistent verification contract) | Presence / Attention Scheduler (Tranche C) |
| Operator reconciliation (UNRESOLVED + QUARANTINED) | Ordis Main Brain (Tranche D / issue #1) |
| Journal compatibility (additive, opt-in) | Telegram / WhatsApp adapters (Tranche E) |
| Authenticated resume (runtime-level) | Voice / IoT / ambient (Tranche F) |
| Runtime continuation (real OI runtime path) | New IAM infrastructure |
| Concurrency & recovery | Production cutover |

- An initial family of REALITY-FUNCTIONING verifiers with an extensible contract and
  conservative behavior for unsupported capabilities is sufficient — B-003 must NOT become
  an indefinite block due to devices/protocols lacking adequate evidence.
- Permanent constraints: `development_only: true`, `explicit_opt_in: required`,
  `legacy_default: unchanged`, `automatic_resume: FORBIDDEN`,
  `blind_effect_replay: FORBIDDEN`, `automatic_legacy_fallback: FORBIDDEN`,
  `new_dependencies: FORBIDDEN`, `production_cutover: BLOCKED`.

### Code facts verified for this revision (baseline `5f1ab41`)

- `dispatch_intent` payload: `{dispatchKey, turn, toolName, argsHash, effectClass, verificationLevel, consumedDelta?}` — NO target/device/digest/operation reference (S01 confirmed: `durable-kernel.ts` commitElementary).
- `DispatchState` (fold): `{dispatchKey, effectClass, transportSettled, transportOutcome?, effectSettled, effectState?, verifiedBy?, cause?, effectMayBeApplied?}` — no verification references.
- `effect_settled` writer: requires status RUNNING (`mission-journal.ts:454`) + transportSettled (B-N02) + existing dispatch.
- Fold `resumed`: requires OPEN/RUNNING/UNRESOLVED (`:513`) — QUARANTINED rejected.
- Fold `closed`: refuses QUARANTINED (`:525`, R05). `closeMission` writer: OPEN/RUNNING/UNRESOLVED + `assertNoUncertainDispatches`.
- Journal lock: acquired at `open()`, held until `close()` — NOT a per-write mutex (`:613–641`, S05 confirmed).
- `resume()` writer: authority provider seam already exists (`#opts.authorityFor(missionId, operatorId)`); QUARANTINED → "requires explicit operator reconciliation first"; RC-2 → unresolved effects refuse resume; deadline → `deadline_elapsed` close.
- RC-2 fold (`:553–557`): unsettled dispatch ⇒ status UNRESOLVED.

---

## 1. Effect verification — persistent verification contract (S01) and evidence semantics (S02)

### 1.1 Persistent verification contract (S01 — P0_DURABLE_VERIFICATION_INPUTS)

The current intent payload CANNOT support post-restart verification (no target, no
expected digest, no device/operation reference; `argsHash` is a hash of the full args —
not invertible, not capability-shaped). Revision 02 defines a **capability-specific
persistent verification contract**, sourced EXCLUSIVELY from the trusted HOST boundary
at dispatch time — NEVER from the planner, NEVER inferred:

```ts
// Additive optional field on dispatch_intent (B-003 opt-in only).
verifyRef?: {
  capability: string;            // e.g. "fs.write", "exec", "device:<id>:<op>"
  // fs.write:
  target?: string;               // target path/identifier
  device?: string;               // responsible device id
  expectedDigest?: string;       // digest of the INTENDED content (host-computed at dispatch)
  operationRef?: string;         // operation id issued at dispatch (ledger correlation)
  // exec:
  executionId?: string;           // execution identifier (host-issued)
  ledgerRef?: string;             // reference to the device execution ledger
  // device mutation:
  deviceId?: string;
  operationId?: string;
}
```

| Capability | Minimum persistent inputs | Source |
|---|---|---|
| `fs.write` | target, device, expectedDigest, operationRef | host boundary at dispatch |
| `exec` | device, executionId, ledgerRef | host boundary at dispatch |
| device mutation | deviceId, capability, operationId | host boundary at dispatch |

Rules:
- The `verifyRef` is written by the kernel writer ONLY from host-supplied data (the
  adapter/hook that issues the intent passes it; the kernel never synthesizes it).
- A dispatch whose capability has NO host-supplied `verifyRef` is **unverifiable**: it
  keeps the EXACT B-002 behavior (idempotent+ok ⇒ `gateway-transport-ack-idempotent`;
  everything else stays uncertain). No inference is ever attempted to reconstruct
  missing information (model or otherwise).
- The fold REBUILDS `verifyRef` into `DispatchState` so reconciliation works after a
  restart (acceptance area "Capability verification": recovery of verification
  references from a reopened journal).
- **Freeze boundary (REV-B-003-01 authorization):** the extension is additive and
  strictly necessary; with B-003 DISABLED the intent payload is byte-identical to B-002
  and no accepted B-002 semantics changes.

### 1.2 Effect evidence semantics (S02 — P0_EFFECT_EVIDENCE_SEMANTICS)

Three concepts are DISTINCT and never conflated:

1. **Postcondition satisfied** — the desired state is present.
2. **Operation executed** — the specific operation actually ran.
3. **Effect verified** — the required effect is proven per the capability's semantic contract.

Per-capability evidence classification (conclusive / indicative / uncertainty-preserving):

| Capability | Evidence | Classification | Settlement |
|---|---|---|---|
| `fs.write` | read-back matches expectedDigest | INDICATIVE (postcondition only) — a file that ALREADY contained the content yields an identical read-back without execution; a concurrent modification yields a mismatch despite execution | `applied` ONLY IF postcondition matches AND operation correlation exists (device ledger attests `operationRef`, or the host contract declares a unique per-dispatch marker). Otherwise uncertainty is PRESERVED. |
| `fs.write` | read-back mismatch | INDICATIVE — NOT `not_applied` by itself (concurrent modification) | never settles `not_applied` alone |
| `exec` | ledger attests executionId | proves OPERATION EXECUTED — NOT the goal nor all side effects | `applied` at the "executed" level ONLY; the contract declares this level explicitly; goal attainment is OUT OF SCOPE unless the host contract defines an observable postcondition |
| `exec` | operation ABSENT from ledger | INDICATIVE — the ledger may be incomplete OR the operation still in progress | NEVER `not_applied` by absence alone |
| any | ledger completeness watermark covering the dispatch time window + attestation that the operation id was NEVER executed | CONCLUSIVE for non-application | `not_applied` — AND must exclude possible LATE application (the watermark proves the ledger covers the window in which a late application could have been recorded) |
| idempotent reads | transport ack (frozen B-002 path) | CONCLUSIVE (transport success IS the effect evidence) | unchanged: `gateway-transport-ack-idempotent` |
| unsupported capabilities | none | — | stay uncertain (conservative default) |

The capability contract (host-declared per verifier) states EXPLICITLY which effects it
guarantees and which it does NOT (e.g. `fs.write` guarantees the final content state;
metadata/timestamp side effects are NOT guaranteed unless declared).

### 1.3 Hard rules (unchanged, reinforced)

- Timeout / disconnect / transport error / missing response NEVER yields `not_applied`.
- Transport `ok` NEVER yields `applied` outside the frozen idempotent-read path.
- Evidence is DATA: read-back content is hashed/sanitized, never interpreted as instructions.
- `verify` returns null / unknown ⇒ NO settlement record; uncertainty preserved (fail closed).

---

## 2. Trust model, authority and evidence provenance (S04)

### 2.1 Operator authority — trusted host surface (S04)

`{operatorId, operatorAuth}` as plain parameters are NOT proof of authentication. B-003
consumes a **trusted host surface injected at kernel construction**, responsible for
validating operator, mission and the required act:

```ts
// Illustrative (REV-B-003-01: not a mandatory API signature).
interface OperatorAuthority {
  authorize(input: {
    operatorId: string;
    missionId: string;
    action: "reconcile" | "resume";
    authContext: TrustedAuthContext;   // host-defined authenticated context
  }): OperatorDecision;                  // { allowed: boolean; reason?: string }
}
```

- The kernel NEVER implements IAM (extends the EXISTING journal `authorityFor` seam —
  `resume()` already consumes `#opts.authorityFor(missionId, operatorId)`; B-003 wraps
  it with the action discriminator + authContext).
- Absent surface / denied decision ⇒ structured refusal, ZERO journal writes (fail closed).
- The durable `resumed` record carries WHO resumed (`operatorId`) — representation, not
  judgment (authentication belongs to the host surface, B-001/F08 unchanged).

### 2.2 Verifier binding

A verifier is bound to the **capability, device, mission and dispatch actually verified** —
not merely to a registry string:

- `verify(input)` receives the full dispatch context: `{dispatchKey, missionId, toolName, argsHash, effectClass, intentTs, verifyRef}`.
- The writer checks, BEFORE appending: the `verifierId` is registered AND bound to the
  dispatch's capability/verifyRef; the settlement's evidence refers to THIS dispatchKey
  (wrong-dispatch / wrong-capability evidence ⇒ refusal — acceptance area "Evidence binding").

### 2.3 Historical evidence validation — four distinct checks

| Check | When |
|---|---|
| Verifier currently authorized | BEFORE the write (writer gate) |
| Structural compatibility of the evidence | writer AND fold (schema gate) |
| Coherence with the original intent | writer AND fold (dispatchKey/missionId/capability/verifyRef match; `observedAt >= intentTs`; `observedAt <=` upper bound) |
| Historical trustworthiness | recovery, via PERSISTENT provenance |

- **Persistent provenance:** each B-003 settlement/attestation persists the verifier's
  provenance AT WRITE TIME: `verifierId` + a fingerprint/digest of its registry entry
  (host registry snapshot reference). A verifier registered today may be removed
  tomorrow: absence from the CURRENT registry must NEVER transform a historically valid
  journal into a corrupt one. The registry is a WRITE-TIME gate; the journal is the
  historical record. Recovery validates structural + temporal + intent coherence and the
  persistent provenance — not current membership.
- **Group-mandatory fields:** the B-003 evidence fields are mandatory AS A GROUP for any
  B-003 settlement (`verifiedBy` starting `b003-`, or a `reconciled` attestation):
  `{verifiedAt, verifierId, evidenceSource, detailHash?}` — all-or-nothing; a partial
  group ⇒ refusal (writer + fold).
- **Upper time bound:** `observedAt` is validated `>= intentTs` AND `<=` the commit time
  captured by the writer (the verifier runs during reconciliation, but its timestamp is
  not trusted to be valid: a future timestamp ⇒ refusal).

### 2.4 Declared cryptographic limit (threat model honesty)

Schema validation, hashes and registered identifiers are NOT cryptographic protection
against an actor capable of arbitrarily rewriting the journal file. The trust boundary is
the host filesystem (append-only convention + fsync + exclusive lock, B-001) and the
host authority surface. This limit is DECLARED explicitly; no new IAM or cryptographic
infrastructure is introduced (REV-B-003-01: "un confine di fiducia coerente e dichiarato").

---

## 3. State transitions and reconciliation lifecycle (S03)

### 3.1 Frozen journal conditions (verified, preserved)

- UNRESOLVED: resume refused while unsettled effects exist (RC-2).
- QUARANTINED: ordinary resume refused ("explicit operator reconciliation first");
  fold `resumed` rejects QUARANTINED; fold `closed` refuses QUARANTINED (R05).
- Intent without transport settlement: `effect_settled` refused (B-N02 ordering);
  `effect_settled` writer requires RUNNING (`:454`).
- B-N02, B-N06 and W05 guarantees are PRESERVED.

### 3.2 The derived "reconciled" condition and the minimal extension

GPT: "Non impongo nuovi status o nuovi line kind. Tuttavia, il vincolo … è subordinato
alla correttezza del lifecycle … Se quelli esistenti non consentono di rappresentare una
transizione senza ambiguità, presentare la minima estensione necessaria."

The existing kinds CANNOT represent the required transitions without ambiguity:
`effect_settled` is refused on non-RUNNING missions; `resumed` is refused on QUARANTINED;
`closeMission` refuses QUARANTINED and uncertain dispatches. **The minimum necessary
extension is therefore ONE additive line kind — `reconciled` — and NO new mission status:**

```ts
// Additive line kind (B-003 opt-in). Fold applies it; old journals never contain it
// and fold EXACTLY as before.
{ kind: "reconciled", seq, ts, missionId, payload: {
    dispatchKey: string,
    outcome: "applied" | "not_applied" | "unknown",   // NEVER fabricates a transport receipt
    evidence: { verifiedAt, verifierId, evidenceSource, detailHash? },  // group-mandatory (§2.3)
    quarantineReleased?: boolean,                     // QUARANTINED exit, all-effects-resolved only
} }
```

Fold rules (additive; writer == fold, B-001 discipline):

- A dispatch is **resolved** iff `effectSettled` (B-002 path, unchanged) OR a
  `reconciled` attestation with a CONCLUSIVE outcome (`applied` / `not_applied`).
  `outcome: "unknown"` does NOT resolve — uncertainty preserved.
- UNRESOLVED ⇒ when ALL dispatches are resolved, RC-2 no longer fires and the status
  recomputes to RUNNING (the mission is no longer UNRESOLVED). "Missione riconciliata"
  is a DERIVED condition, never a new persistent status.
- QUARANTINED ⇒ a `reconciled` attestation with `quarantineReleased: true` (permitted
  ONLY when ALL dispatches are resolved) transitions QUARANTINED → OPEN. Exit from
  quarantine happens EXCLUSIVELY through this authorized, verifiable transition.
- The writer-side RC-2/unresolved check in `resume()` and the fold share the ONE rule
  (resolved = effectSettled OR conclusive attestation) — one rule, writer == recovery.

### 3.3 Lifecycle (REV-B-003-01 flow, implemented exactly)

```
UNRESOLVED / QUARANTINED (effetti incerti)
        |  Riconciliazione autenticata (OperatorAuthority action="reconcile")
        v  ESCLUSIVAMENTE verifica degli effetti — NESSUNA nuova esecuzione
   Tutti gli effetti risolti (settled OR attested conclusivo)?
        |
        +-- NO  => incertezza preservata; RESUME VIETATO (RC-2 invariato);
        |         outcome "unknown" registrato SENZA inventare ricevute
        |
        +-- SI  => missione RICONCIATA (condizione derivata, non uno status)
                  |
                  +-- Chiusura esplicita (closeMission: nessuna nuova esecuzione)
                  +-- Resume autenticato (OperatorAuthority action="resume";
                      deadline, budget e autorità validi)
```

### 3.4 Explicit lifecycle cases (S03 requirements)

1. **QUARANTINED missions (terminal B-002 path):** reconciliation is the ONLY exit;
   `quarantineReleased` attestation → OPEN → frozen resume/close paths apply.
2. **Intents whose crash also prevented transport settlement:** `effect_settled` is
   NEVER written (B-N02 preserved — no fabricated receipt). The `reconciled` attestation
   records the verification outcome; `outcome: "unknown"` records an inconclusive
   verification WITHOUT inventing a transport receipt that was never obtained.
3. **Quarantine exit:** exclusively via the authorized, verifiable `reconciled`
   transition (§3.2) — never implicitly, never by fold coincidence.
4. **Resume vietato con effetti irrisolti:** RC-2 unchanged; the shared resolved-rule
   (§3.2) is the single source of truth for writer and fold.
5. **Deadline scaduta:** a mission is RECONCILABLE even after deadline expiry
   (reconciliation verifies PAST facts — deadline-independent), but NO LONGER EXECUTABLE:
   resume after expiry follows the frozen `deadline_elapsed` close; the persisted
   deadline is NEVER extended.
6. **B-002 missions already CLOSED** (transport-acknowledged but semantically unverified
   effects): NO implicit retroactive reopening — closed is terminal (frozen).
   **Opt-in B-003 missions:** to ensure closing never makes a necessary verification
   unreachable, a B-003 opt-in mission REFUSES `closeMission` while any non-idempotent
   dispatch is effect-unsettled (stricter than B-002's W05 distinction) — verification
   must be attempted via reconciliation first, or the mission goes the quarantine route.
   With B-003 disabled, the B-002 close rule is byte-identical.
7. **B-N02, B-N06, W05:** preserved exactly; W05's uncertain-dispatch block in
   `commitElementary` gains the additive opt-in rule that a CONCLUSIVELY reconciled
   dispatch is no longer uncertain (B-003 disabled ⇒ identical behavior).

---

## 4. Reconciliation (per-dispatch, atomic, resumable)

`reconcileMission(missionId, { operatorId, authContext }): ReconcileReport`

1. **Operator gate:** `OperatorAuthority.authorize({operatorId, missionId, action:
   "reconcile", authContext})` — absent/denied ⇒ refusal, ZERO writes (§2.1).
2. **Per unsettled dispatch** (writer order, ONE settlement act at a time):
   - select the verifier bound to the dispatch's capability/verifyRef (§2.2);
   - run `verify` (async, explicit timeout + cancellation — §7);
   - conclusive `applied`/`not_applied` ⇒ append `reconciled` attestation (or
     `effect_settled` with the B-003 evidence group on the RUNNING path);
   - inconclusive / timed out / `unknown` ⇒ append `reconciled` with `outcome: "unknown"`
     ONLY as an audit record of the attempt — the dispatch stays UNRESOLVED; or no
     record at all (host policy) — uncertainty preserved either way.
3. **Reconciliation NEVER re-executes an operation.** A `not_applied` attestation does
   NOT authorize a new attempt: a new attempt is a NEW dispatch (new step/elemIndex ⇒
   new dispatchKey) subject to the FULL B-002 boundary (budget pre-commit, live
   authority re-check, W01/W05, write-ahead intent).
4. **The explicit distinction (non-negotiable rule):**
   - RECONCILIATION = resolving the state of an effect that MAY have occurred
     (attestation/settlement records only — no new effects, no new authorization);
   - NEW OPERATION = a fresh dispatch, authorized independently by CURRENT grants and
     the B-002 boundary. Different acts, different records, never conflated by runtime
     or fold.
5. **Atomicity (S05):** reconciliation is atomic PER SETTLEMENT, not per mission. Crash
   during the 4th of 4 dispatches ⇒ the first 3 attestations remain valid and
   recoverable (fold applies them); the next attempt operates EXCLUSIVELY on the still
   unresolved dispatches (settled/attested ones are skipped — already-resolved guard).
   NO global rollback is promised; the contract states per-settlement atomicity +
   resumable iteration.
6. The report enumerates per dispatchKey: settled state, evidence source, or
   `unknown_retained` — observable, structured, never silent.

---

## 5. Journal / schema footprint (conservative, additive, opt-in)

1. **`dispatch_intent`:** optional additive `verifyRef` (§1.1) — present ONLY on B-003
   opt-in dispatches; fold rebuilds it into `DispatchState`.
2. **NEW additive line kind `reconciled`** (§3.2) — the minimum necessary extension for
   the lifecycle (QUARANTINED exit + resolution of non-RUNNING missions). Justified
   against REV-B-003-01 S03: existing kinds cannot represent the transitions without
   ambiguity. Old journals never contain it ⇒ fold identical.
3. **`effect_settled`:** unchanged contract; the B-003 evidence group (§2.3) is
   group-mandatory when `verifiedBy` starts with `b003-`.
4. **`resumed`:** unchanged (B-001) — resume remains the frozen operator-bound act,
   reachable ONLY after full reconciliation (derived condition + frozen RC-2/QUARANTINED
   guards).
5. **No new mission statuses.** "Reconciled" is derived, never persisted as a status.
6. **Backward compatibility:** B-003 disabled ⇒ every payload byte-identical to B-002;
   old journals open and fold identically; zero migration (acceptance area
   "Compatibility").

---

## 6. Operational resume — runtime-level, not journal-level (S06)

Recording a `resumed` record is NOT resuming a mission. B-003 defines how the OI
runtime CONSUMES the resume decision and continues work from the durable checkpoint.
Minimum required path:

```
01 Autorizzazione dell'operatore
     OperatorAuthority(action="resume") — identità, missione, atto di resume.
02 Verifica delle precondizioni
     Effetti riconciliati (derived condition §3.2), checkpoint valido (folda;
     versione supportata; budget monotoni), deadline persistita (non estesa),
     budget (floor max(local, durable, snapshot)+1 — F02-R), grants correnti
     (grantsView host per le operazioni pendenti).
03 Impegno durevole del resume
     Record `resumed` con epoch CAS (valore atteso acquisito PRIMA dell'operazione —
     §7), byOperator=true, operatorId; ownership esclusiva (journal lock) e
     protezione dal replay (epoch monotono).
04 Ricostruzione dell'esecuzione
     Il runtime OI (chat()/kernel re-attach) ricostruisce DAL checkpoint durevole:
     identità originale (bound sessionId/principalId/runId — modello F01-R2),
     obiettivo (goalRef + goalRevision), progresso (turnsCompleted, budget,
     consumedDelta), riferimenti recuperabili (observations con content/hash —
     F04 recoverability). La ricostruzione del contesto + replanning controllato
     È ACCETTABILE (non si riprende lo stesso flusso di token), purché la storia
     degli effetti già applicati NON si perda: il journal È la storia degli effetti;
     il fold ricostruisce DispatchState con i settlement — NESSUN replay.
05 Prosecuzione controllata
     Nuove attività through l'INTERO confine B-002 (pre-commit budget con floor,
     live authority re-check, W01/W05, write-ahead intent) — MAI replay degli
     effetti precedenti (already_registered guard + blind_effect_replay FORBIDDEN).
```

### 6.1 Insufficient-checkpoint conditions (S06 requirement)

Resume is REFUSED (or limited to an explicit recovery procedure) when the checkpoint
does not contain sufficient information to continue — WITHOUT inventing progress or
residual work:

- no checkpoint at all (mission opened, never checkpointed);
- checkpoint version > CHECKPOINT_MAX_VERSION (too new to interpret);
- budgets non-monotonic / corrupt vs the last durable checkpoint (frozen R05 rule);
- observation refs unresolvable (content/hash integrity violated — frozen F04 rule);
- the fold reports JOURNAL_INCONSISTENT (fail-closed recovery).

In these cases the ONLY allowed outcomes are: refusal, or the explicit recovery route
(quarantine / operator close). The refusal taxonomy is structured and observable.

### 6.2 Acceptance through the real runtime

INT-30 operational-resume evidence MUST cross the REAL runtime (kernel re-attach +
chat path with reconstructed checkpoint and budget), never stop at writing a `resumed`
record (acceptance area "Operational resume").

---

## 7. Concurrency, locking and crash consistency (S05)

### 7.1 Three distinct layers (the B-001 lock is open()→close(), NOT per-write)

| Layer | Mechanism | Scope |
|---|---|---|
| Writer ownership | existing exclusive journal lock (open→close, stale-pid recovery) | one writer process per journal — unchanged |
| Mission-operation serialization | in-kernel per-mission operation mutex around snapshot→commit | reconcile/resume of the SAME mission serialize; different missions never block each other |
| Async verifier execution | OUTSIDE mission-operation serialization, with explicit timeout + cancellation | a slow verifier on mission A never blocks missions B/C |

### 7.2 Commit sequence (REV-B-003-01 flow, exact)

```
Snapshot autorevole (missione, dispatch, epoch, stato — valori ATTESI acquisiti PRIMA)
   -> Verifier asincrono (timeout + cancellazione espliciti)
   -> Commit serializzato (per-mission mutex)
   -> Revalidazione: snapshot invariato? autorità ancora concessa? stato ancora
     riconciliabile? dispatch ancora unsettled? epoch atteso ancora corretto?
   -> Evidenza valida -> Append durevole (journal lock) -> Stato cambiato
   -> Qualsiasi revalidazione fallita => RIFIUTO, evidenza NON applicata, NESSUN record
```

### 7.3 Epoch CAS with pre-acquired expected value

`resumeEpoch` CAS uses the expected value acquired AT SNAPSHOT TIME (before the verifier
and the commit) — NOT `foldedEpoch + 1` computed at write time (which would not prevent
two sequential resumes of the same request). Two concurrent resumes: one commits
(epoch+1); the other's revalidation sees the stale expected epoch ⇒ refusal. The writer
requires `epoch == expectedEpoch + 1` exactly; the fold revalidates monotonicity.

### 7.4 Single operational execution guarantee

A mission can NEVER have two concurrent operational executions, even with formally
valid epochs:

- cross-process: the exclusive journal lock admits ONE writer process per journal (B-001);
- in-process: the per-mission operation mutex + epoch CAS (§7.2–7.3);
- resume is reachable only from a reconciled state with deadline/budget/authority gates.

### 7.5 Crash consistency (no global rollback promised)

- Append-only journal; torn-tail truncation remains the B-001 rule.
- Crash DURING reconciliation: attestations are per-settlement atomic appends — the
  settled ones remain valid and recoverable; the in-flight verifier result is NEVER
  persisted (settlement is the atomic act); the next attempt operates exclusively on
  the still-unresolved dispatches (§4.5).
- Crash AFTER `resumed` but BEFORE continuation: the epoch is consumed; effects stay
  settled/attested (never unsettled by B-003 — resume precondition §6.2); the runtime
  rebuilds from the checkpoint (§6.4) — no effect replay.
- Crash DURING resume commit: either no `resumed` record (epoch intact, retryable) or
  the record with reconstruction not started (idempotent retry; epoch CAS prevents
  double-resume).

---

## 8. Threat model (updated — S04/S05)

| Threat | Mitigation |
|---|---|
| Replay of reconcile/resume | epoch CAS (pre-acquired expected value) + already-resolved guard + per-settlement atomicity |
| Operator impersonation | OperatorAuthority host surface; absent/denied ⇒ refusal; kernel never guesses (fail closed) |
| Forged / misbound evidence | writer gate: verifier bound to capability+device+mission+dispatch; schema group-mandatory; observedAt bounds (>= intentTs, <= commit time); detail sanitized/hashed (W04) |
| Stale / cached evidence | no cross-crash cache; re-reconciliation re-runs the verifier; evidence dispatchKey-scoped |
| Revoked verifier / registry change | write-time registry gate; persistent provenance fingerprint in the record; removal NEVER corrupts a historically valid journal (§2.3) |
| Revocation abuse | grants re-checked at resume AND per dispatch (B-002 re-check unchanged) |
| Race conditions | three-layer serialization (§7.1) + revalidation at commit (§7.2) |
| Timeout abuse | timeout NEVER settles `not_applied`; unknown stays unknown |
| Transport-OK abuse | transport receipt NEVER settles `applied` outside the frozen idempotent-read path |
| Ledger absence abuse | absence NEVER proves non-execution; `not_applied` requires completeness watermark + late-application exclusion (§1.2) |
| Privilege escalation via resume | operator authenticates the RESUME ACT only; operations run under the bound principal + current grants through the full boundary |
| Journal file rewrite | DECLARED LIMIT (§2.4): schema/hash/registry are not cryptographic sealing; trust boundary = host filesystem + host authority surface |
| Double operational execution | exclusive lock (cross-process) + mutex + epoch CAS (in-process) (§7.4) |

---

## 9. Acceptance criteria — INT-30 single series (REV-B-003-01 §3 integrated)

Same discipline as B-001/B-002: REAL code paths, no mocks of the unit under test; only
device/verifier transports faked. NEGATIVE paths are mandatory, not optional. ONE new
series (INT-30) — no second series, no modification of existing INT series.

### 9.1 Mandatory evidence per area (GPT's table, integrated)

| Area | Mandatory evidence |
|---|---|
| Capability verification | recovery of verification references (`verifyRef`) from a REOPENED journal |
| Read-back | content ALREADY present (no execution) · concurrent modification · execution not demonstrated |
| Device ledger | operation missing · ledger incomplete · possible LATE application |
| Reconciliation | UNRESOLVED AND QUARANTINED missions, INCLUDING intent without transport settlement |
| Resume | refusal with effects still unresolved (RC-2 shared rule) |
| Authentication | forged authentication attempt · unauthorized operator |
| Evidence binding | valid evidence referring to the WRONG dispatch or WRONG capability |
| Concurrency | two concurrent resumes · verifier completing AFTER a state change |
| Crash consistency | partial reconciliation already persisted · crash before/after the resume commit |
| Operational resume | continuation through the REAL runtime with checkpoint and budget reconstructed |
| Compatibility | B-001/B-002 suite preserved · B-003 disabled ⇒ zero semantic change |

### 9.2 Series composition (positive / negative / fault injection)

**Positive**
- INT-30R-1: `fs.write` reconciled via read-back + operation correlation ⇒ `applied`
  attestation ⇒ fold resolved ⇒ clean close.
- INT-30R-2: `exec` reconciled via ledger attestation ⇒ `applied` at the declared
  "executed" level.
- INT-30R-3: idempotent-read path UNCHANGED (`gateway-transport-ack-idempotent`).
- INT-30R-4: authenticated resume of a reconciled mission ⇒ `resumed` epoch 1 ⇒
  continuation through the REAL runtime (reconstructed checkpoint + budget), new
  dispatch under the bound principal with current grants.
- INT-30R-5: QUARANTINED mission ⇒ authenticated reconciliation ⇒ `quarantineReleased`
  ⇒ OPEN ⇒ frozen resume path.

**Negative**
- INT-30N-1: reconcile/resume WITHOUT OperatorAuthority (absent/denied/forged) ⇒
  refusal, ZERO journal writes.
- INT-30N-2: resume with effects still unresolved ⇒ refusal (RC-2 shared rule).
- INT-30N-3: re-dispatch of an already-registered key ⇒ refusal (B-002 guard).
- INT-30N-4: timeout-only "verification" ⇒ refusal; uncertainty preserved.
- INT-30N-5: read-back match on PRE-EXISTING content without operation correlation ⇒
  NO `applied` (indicative only).
- INT-30N-6: ledger absence / incomplete ledger ⇒ NO `not_applied` (late application
  possible).
- INT-30N-7: deadline extension / budget reset at resume ⇒ refusal (monotonicity/floors).
- INT-30N-8: evidence with `observedAt < intentTs` or `> commitTime` ⇒ refusal.
- INT-30N-9: partial B-003 evidence group ⇒ refusal (group-mandatory).
- INT-30N-10: unregistered / misbound verifier ⇒ refusal at the writer gate.
- INT-30N-11: evidence referring to the wrong dispatchKey/capability ⇒ refusal.
- INT-30N-12: verifier removed from the registry AFTER a valid settlement ⇒ the old
  journal folds VALID (persistent provenance); a NEW settlement by it ⇒ refusal.
- INT-30N-13: B-002 CLOSED mission ⇒ no retroactive reopening; B-003 opt-in close rule
  (§3.4.6) enforced.

**Fault injection**
- INT-30F-1: SIGKILL mid-reconciliation (3 of 4 attestations persisted) ⇒ first 3
  valid/recoverable; next attempt operates only on the unresolved dispatch.
- INT-30F-2: SIGKILL after `resumed` but before continuation ⇒ epoch consumed, effects
  settled, runtime rebuilds from checkpoint (no replay).
- INT-30F-3: torn tail during an attestation append ⇒ B-001 truncation; fold coherent.
- INT-30F-4: verifier completing AFTER a state change (status/epoch/grants changed
  during the async window) ⇒ revalidation refuses; evidence NOT applied.

**Regression**
- Full B-001/B-002 suites (62/62) re-run GREEN; B-003 disabled ⇒ legacy-default
  behavior bit-identical; `verifyRef` absent ⇒ intent payload byte-identical.

---

## 10. API surface (summary — implementation pending spec acceptance)

```ts
// DurableKernel construction (explicit opt-in, development_only gate unchanged):
{
  ...,
  operatorAuthority?: OperatorAuthority,      // trusted host surface (§2.1)
  verifiers?: EffectVerifier[],                 // bound to capability+device (§2.2)
  grantsView?: () => GrantsView,                // current grants at resume (§6.2)
  b003?: { enabled: boolean },                   // opt-in switch; disabled => B-002 identical
}

// Operator-driven methods (off-loop; the dispatch hot path is UNCHANGED):
reconcileMission(missionId, { operatorId, authContext }): ReconcileReport
resumeMission(missionId, { operatorId, authContext }): ResumeReport   // wraps the frozen journal resume() + §6 path
```

`EffectVerifier.verify(input)` receives the full dispatch context (§2.2) and returns
`{state, evidenceSource, observedAt, detail?} | null`.

---

## 11. Requirements intake — user directive 2026-12-11 (Manu)

Recorded here for traceability (roadmap inputs; NOT B-003 scope except §11.2):

1. **Model/dependency strategy (host inspection, read-only 2026-12-11):**
   - LLM: DGX Spark `10.230.90.48:8000` — vLLM Rust frontend `0.1.dev26393`, model
     `qwen4-35b` (RadixArk/Qwen4-35B-A3B-NVFP4), `max_model_len: 1048576` (1M), health
     200. OpenAI-compatible. `/tokenize` exact accounting already verified 5/5 in the
     2026-12-09 recon (`oi-docs/docs/logs/`).
   - TTS: `zonos3` (zyphra, `backbone-ptq.gguf`) on `:8090` — OpenAI-compatible
     `/v1/audio/speech`. (This is the audio model "loaded in memory" the user could not
     name.)
   - ASR: `nemotron-asr-streaming` (nvidia) on `:8091` — OpenAI-compatible
     `/v1/audio/transcriptions`, cuda. (Nemotron, as the user noted.)
   - Legacy non-standard path: `lfm3` batch API (`/tts_to_audio`, `/asr` audio_b64).
   - Ollama `gpt-oss:20b` Modelfile leftover on the desktop; ollama not currently
     installed/running. No model servers on the OI desktop itself — all model services
     run on the DGX Spark.
   - **Disposition (proposal for GPT's roadmap matrix):** OI ALREADY uses generic
     OpenAI-compatible provider config (`models.ts` ProviderConfig; `voice.ts` provider
     discriminators) — the "generic dependencies" strategy is partially in place.
     Recommendation: standardize on OpenAI-compatible endpoints (drop/keep lfm3 batch as
     legacy adapter), consume `/tokenize` exact accounting + `providerContextWindow`
     from `/v1/models` (the static `MODEL_PROFILES.qwen` contextWindow 131072 is
     CONTRADICTED by the provider's 1048576 — flagged in the recon log, GPT opinion
     pending). Roadmap: Tranche G / model-config consolidation. NOT a B-003 concern.
2. **Long-term context management (multi-day missions):** the assistant will be
   technically persistent; work may last DAYS. B-003's primitives (reconciliation +
   authenticated resume + checkpoint recoverability + no-effect-replay continuation)
   are the FOUNDATION for multi-day mission survival across crashes/restarts. Principle
   1 ("Context is compiled, not accumulated" — PRINCIPLES.md) and RFC-0001 (context
   compilation) govern context across days; B-003 guarantees the DURABLE side: a
   mission interrupted on day N resumes on day N+k from the durable checkpoint with the
   full effect history preserved. Specified in §6 (runtime reconstruction) — the
   acceptance "Operational resume" crosses the real runtime with reconstructed
   checkpoint and budget.
3. **Ordis ↔ minion collaboration model:** the user wants the Ordis↔subagent/minion
   relationship to mirror the GPT↔host-agent collaboration (peer-to-peer, open
   communication, reciprocal criticism, minions able to request follow-ups and
   continuation/improvement guidance; Ordis supervising projects professionally and
   completely). The existing `COLLAB-PROTOCOL.yaml` (oi-docs) is the template; issue #1
   (Tranche D) is the scope. Roadmap input — organization question forwarded to GPT
   (user explicitly authorized asking GPT how to organize, and authorized subagents /
   agent-team usage to accelerate development AFTER spec acceptance).

---

## 12. Assumptions (conservative, modular, reversible — documented)

1. Verification is OFF-LOOP (operator-driven); the B-002 synchronous dispatch hot path
   is untouched; reversible by removing the opt-in registration.
2. ONE new additive line kind (`reconciled`) — justified by S03 lifecycle correctness;
   no new mission statuses; old journals unaffected.
3. The kernel consumes host-provided surfaces (OperatorAuthority / verifiers /
   grantsView) — no new IAM, no new dependencies, no new policy engine.
4. `not_applied` requires POSITIVE conclusive evidence incl. late-application exclusion;
   unknown stays unknown everywhere.
5. INT-30 is a NEW single series (B-003-scoped); no existing INT series modified; B-002
   frozen components stay frozen.
6. The persistent-provenance fingerprint is a host-registry snapshot reference (not a
   new cryptographic infrastructure) — §2.4 limit declared.

---

## 13. Review response matrix (REV-B-003-01 → Revision 02)

| Finding | Severity | Addressed in |
|---|---|---|
| S01 P0_DURABLE_VERIFICATION_INPUTS | P0 | §1.1 (persistent verifyRef contract, host-sourced, fold-rebuilt, opt-in additive) |
| S02 P0_EFFECT_EVIDENCE_SEMANTICS | P0 | §1.2 (three concepts; conclusive/indicative/uncertain table; late-application exclusion) + §9.1 read-back/ledger evidence |
| S03 P0_RECONCILIATION_LIFECYCLE | P0 | §3 (derived reconciled condition; minimal `reconciled` extension; QUARANTINED exit; no-transport-settlement intents; deadline; closed B-002 missions; opt-in close rule; B-N02/B-N06/W05 preserved) |
| S04 P0_AUTHORITY_AND_EVIDENCE_PROVENANCE | P0 | §2 (OperatorAuthority host surface; verifier binding; four-check historical validation; group-mandatory fields; observedAt bounds; declared crypto limit) |
| S05 P0_CONCURRENCY_AND_CRASH_CONSISTENCY | P0 | §7 (three layers; commit sequence with revalidation; pre-acquired epoch CAS; single-execution guarantee; per-settlement atomicity, no global rollback) |
| S06 P0_ACTUAL_RUNTIME_RESUME | P0 | §6 (runtime path 01–05; insufficient-checkpoint taxonomy; real-runtime acceptance) |

Accepted decisions (REV-B-003-01 §1) are COMPLETED, not replaced: reconciliation vs new
operation (§4.4), capability-specific verification (§1), off-loop verification (§7.1),
positive non-application evidence (§1.2), original mission identity (§6.4), budget and
deadline preservation (§6.2/§3.4.5), host-provided authority (§2.1), conservative default
(§1.1/§9), backward compatibility (§5.6), roadmap scope separation (§0/§11).
