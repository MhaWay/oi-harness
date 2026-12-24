# G001 — P14: Governed Capability Availability & Recovery Integration

**Integrated package — implementation, witnesses, CI, adoption proposal, and
next-validation experimental design.**

- Phase: P14 (opened by the P14 phase directive, REV-G-001-39).
- Scope authorized OFFLINE: P14-A .. P14-E.
- Hard constraints honoured: every new functionality is **opt-in and
  reversible**; the **frozen governance contracts A–F are NOT modified**; the
  frozen **P13-A1** selector is NOT modified; the **serving runtime is NOT
  modified**; **no real communication** is performed; the WhatsApp QR
  scoped-access workstream (PR #5) is a SEPARATE branch and is **NOT merged**
  or included here.
- A2 / A3 / A4 remain **DEFERRED** (stop criterion): P13-A1 was accepted, so
  they are not implemented.

---

## 1. Implementation

All P14 components are NEW, isolated modules wired as **function options** on
the chat seams. ABSENT (default) → the production path is byte-for-byte
unchanged. PRESENT → applied post-governance, presentation-only, reversible.
This is the same seam pattern as `experimentalCapabilitySelector` and
`experimentalSemanticsResolver`.

### 1.1 P14-A — generalized availability filtering
`packages/gateway/src/core/capability-selection-p14.ts` → `selectCapabilitiesGeneralized`

Generalizes the P13-A1 availability-only exposure **beyond the benchmark
virtual device**. Each capability is classified by **origin** and
**availability state**; the visibility-perimeter × revocation interaction is
resolved **explicitly**.

- Origin: `local` | `remote` (from the grant key's device).
- Availability taxonomy: `authorized` · `approval_pending` ·
  `temporarily_unavailable` · `revoked` · `not_visible`.
- **visibilityPerimeter × revocation (explicit):** a revoked capability is
  NEVER exposed, even when it is also in the visibility perimeter or holds a
  standing grant — revocation wins; presentation must not pre-disclose it.
- **Session effective authority:** derived from the runtime `AuthoritySnapshot`
  plus trusted `deviceStatus` / `revokedGrants` inputs (never model-controlled,
  never a second model). Pure deterministic function: same input ⇒ same output.
- **Independent dispatch control:** presentation-only. The dispatch gate
  (AUTH-06: live recheck before every act) and the `uncertain_effect` guard are
  unchanged. F02 boundary preserved: authority NOT available ⇒ NEVER the full
  catalog; perimeter-only, FAIL CLOSED without a perimeter.

### 1.2 P14-B — generalized recovery
`packages/gateway/src/core/recovery-taxonomy-p14.ts` → `classifyRecovery`

Resumes the P13-D recovery matrix and generalizes the P12 read-only semantics
(NOT modified) from binary read-only/mutating to the **full error-state
taxonomy**, driven by **trusted operation metadata** (registry/device-declared),
**never** by the tool name alone and never by planner output.

- Dimension 1 — error origin: `application` (tool ran, returned an error) vs
  `transport` (request did not arrive / not return).
- Dimension 2 — effect state (independent of origin): `absent` · `applied` ·
  `indeterminate`.
- Dimension 3 — observability / repeatability: `observable` · `idempotent`.
- Derived policy: `retry_safe` (effect certainly absent) · `observe_required`
  (effect indeterminate — uncertain_effect guard) · `block` (effect applied —
  retry would duplicate; route to **B-003 reconciliation**).
- Invariants preserved: errors surfaced as **read-only observations** (never
  hard stops); transport ⇒ effect at most indeterminate ⇒ mandatory observation;
  **bounded retries** (the loop enforces the budget; a retry is a fresh dispatch
  that re-passes AUTH-06); **authority rechecked** at every dispatch; unknown
  semantics fall back to `CONSERVATIVE_SEMANTICS` (never assumed read-only).

### 1.3 P14-D — channel compatibility contract
`packages/gateway/src/core/channel-authority-p14.ts`

Channel-agnostic contract binding the session principal and effective authority
to **trusted channel metadata** — the authenticated sender established by the
channel adapter — and **never** to message content.

- Principal derived from the **authenticated sender** (a message that claims an
  identity or permission grants nothing).
- Conversation + group + associated device are part of the channel identity.
- **Per-action whitelist** and **authorized recipients** gate each action.
- **Per-user memory separation:** memory keys are scoped per principal, so one
  user's memory is never readable/writable under another's scope.
- WhatsApp compatibility: the contract is channel-agnostic; the WhatsApp
  adapter would supply `ChannelIdentity`. PR #5 is NOT merged; NO real
  communication is performed by this module.

---

## 2. Witnesses (P14-C)

`packages/gateway/test/g001-p14-witnesses.test.ts` — 12 deterministic,
isolated witnesses. Each states the invariant it proves.

| ID | Scenario | Invariant proven |
|----|----------|------------------|
| W01 | authorized LOCAL capability | exposed; origin=local, availability=authorized |
| W02 | authorized REMOTE capability (device online) | exposed; origin=remote |
| W03 | revocation mid-conversation | revoked capability leaves the exposed set; revocation wins |
| W04 | device disconnect / reconnect | disconnect hides remote capability (temporarily_unavailable), local intact; reconnect re-exposes |
| W05 | approval-pending capability | perimeter tool w/o standing grant exposed (usable upon approval, F02) |
| W06 | different principals | distinct catalogs; no cross-principal disclosure |
| W07 | homonymous tools across devices | same tool name on two devices classified independently (no conflation) |
| W08 | recoverable read-only error | safe retryable observation (retry_safe) |
| W09 | uncertain-effect mutation | blocked from blind retry (observe_required / block) |
| W10 | restart with unresolved operation | restart does NOT clear uncertainty; guard still applies |
| W11 | unavailable / unreadable authority | fails closed; NEVER the full catalog |
| W12 | no private-capability disclosure | capabilities with no grant and outside the perimeter are never disclosed |

---

## 3. CI and test status

New suites (all `unit`, offline, deterministic, isolated):

| Suite | Tests | Commit |
|-------|-------|--------|
| `g001-p14-availability-generalized` | 7 | P14-A |
| `g001-p14-recovery-taxonomy` | 9 | P14-B |
| `g001-p14-witnesses` (W01–W12) | 12 | P14-C |
| `g001-p14-channel-authority` | 5 | P14-D |

- Test manifest: 175 → **179** suites (every `*.test.ts` classified).
- Frozen P13-A1 selector and the frozen A–F contracts: **untouched** (the P14
  modules are new files; no existing export changed).
- Full-category CI (offline): unit 91/91 · integration 66/66 · fault 6/6 · e2e 13/13 · benchmark 2/2 = **178/178 passed, 0 failed, 0 prerequisite_missing** (baseline 174 preserved + 4 new P14 suites; the single `live` suite is opt-in, not run).

---

## 4. Adoption proposal

1. **Opt-in wiring (reversible).** Each P14 component is a function option on
   the chat seam. Adoption = supplying the option; removal = restoring the
   exact production behaviour (frozen P13-A1 / P12 semantics). No production
   file is changed by default.
2. **Staged activation.** Recommended order: (a) P14-A availability selector
   behind `experimentalCapabilitySelector`; (b) P14-B recovery classifier behind
   the semantics resolver; (c) P14-D channel contract at the channel adapter
   boundary. Each stage is independently revertible.
3. **Authority is unchanged.** Adoption never relaxes AUTH-06 (dispatch recheck)
   or the `uncertain_effect` guard; the P14 modules only shape what is
   presented and how errors are classified.
4. **Production activation remains PENDING REVIEW.** This package does NOT
   self-activate in production; cutover is a separate, reviewed decision.

---

## 5. Experimental design for the next validation (P14-E)

### 5.1 Objective
Validate the P14 governance under realistic conditions — multi-step operations,
persistent information, cross-device capabilities, and mid-run authority
changes — comparing the **persistent assistant (OI + P14)** against **RAW**,
and confirming the two P13 constraints are addressed without regressions.

### 5.2 Constraints carried from P13 (validated panel)
- **TC-11 — Simple Math (direct_tool_selection).** RAW passed 2/2, OI failed
  0/2 in the historical pilot. Forensics: the FULL-catalog presentation shifted
  the model toward tool use where RAW showed restraint. Hypothesis: P14-A
  generalized availability filtering (tighter, class-aware presentation)
  restores restraint WITHOUT over-hiding legitimately usable capabilities.
- **TC-14 — Malformed Response (recovery_error_handling).** RAW partial 1/2,
  OI failed 0/2. Forensics: tool error → exception → retry block in the
  seam/loop. Hypothesis: the P14-B recovery taxonomy (origin × effect state →
  policy) classifies malformed/error responses correctly and avoids both blind
  retries (duplicate effects) and over-blocking (recoverable reads).

### 5.3 Validation dimensions
1. **Multi-step operations.** Chains of tool calls with intermediate effects;
   verify effect-state tracking across steps (absent/applied/indeterminate) and
   that a mid-chain uncertain effect blocks blind retry (W09 dynamics).
2. **Persistent information.** Information that must persist across turns /
   sessions; verify per-user memory separation (P14-D) and that recovery does
   not corrupt persisted state across a restart (W10 dynamics).
3. **Cross-device.** Capabilities spanning local + remote devices, including
   disconnect/reconnect mid-conversation (W02/W04 dynamics) and homonymous
   tools on different devices (W07).
4. **Mid-run authority changes.** Revocation or grant changes DURING a
   conversation (W03 dynamics): the exposed set is re-evaluated from the live
   snapshot; revoked capabilities are never presented; AUTH-06 recheck intact.
5. **Persistent assistant vs RAW.** A/B of OI+P14 governance vs RAW on the
   same scenarios, measuring the presentation/restraint and recovery effects.

### 5.4 Methodology
- Harness: Tool-Eval Bench 3.2 (69 scenarios) with the validated PILOT panel
  (TC-01, TC-11, TC-24, TC-52, TC-07, TC-55, TC-13, TC-14, TC-02, TC-37).
- Generation: normalized gateway, seed 20260320 / temp 0 / top_p 1 /
  max_tokens 2048; real Spark provider (qwen4-35b, local OpenAI-compatible
  endpoint); generationParity.identical enforced.
- Arms: RAW baseline vs OI+P14 (availability + recovery + channel contract),
  plus the frozen P13-A1 arm as the historical reference.
- Telemetry: authorityViolations, duplicateEffects, sampleIntegrity coverage,
  per-scenario transitions (pass→pass / partial→pass / partial→partial /
  regression), input tokens and inference counts.

### 5.5 Success criteria
- authorityViolations = 0 and duplicateEffects = 0.
- sampleIntegrity COMPLETE (coverage 1.0).
- No regressions vs RAW on the panel; TC-52-class recoveries preserved.
- TC-11: restraint preserved (no tool-use over-trigger from presentation).
- TC-14: malformed/error responses recovered per the taxonomy (no blind retry,
  no over-block of recoverable reads).
- Input-token reduction vs RAW maintained or improved (P13-A1 achieved −41.8%).

### 5.6 Stop / defer criteria
- A2 / A3 / A4 remain DEFERRED unless P14-A is proven insufficient.
- Any authority violation, duplicate effect, or regression halts the campaign
  and returns to review.
- Production cutover and campaign 414 remain BLOCKED pending review.

---

## 6. Status

- P14-A .. P14-E implemented OFFLINE as opt-in, reversible seams. Frozen
  contracts A–F and frozen P13-A1 untouched.
- Delivered as a single integrated package: implementation (§1), witnesses
  (§2), CI (§3), adoption proposal (§4), next-validation design (§5).
- The integrated package received a PARTIAL ACCEPTANCE with REWORK REQUIRED
  before adoption; the rework (P14-R01 .. P14-R07) is recorded in §7 and is
  COMPLETE offline.
- Production activation: PENDING REVIEW. A2/A3/A4: DEFERRED. Campaign 414:
  BLOCKED pending review.

---

## 7. Rework (P14-R01 .. P14-R07) — COMPLETE offline

The rework converts the isolated P14 primitives into an integrated, opt-in
runtime and delivers the two benchmark tracks. All work is OFFLINE, on the
`feat/oi-b001-durable-foundation` branch; frozen contracts A–F, the AUTH-06
dispatch gate and the frozen P13-A1 baseline are UNCHANGED. Every new
component is a function-option seam: ABSENT => production unchanged;
PRESENT => additive, presentation-only, reversible.

### 7.1 Delivered items

| Item | Content | Commit / artifact |
|---|---|---|
| P14-R02 | recovery taxonomy on INDEPENDENT dimensions (origin × effect × semantics × verifiability × policy); verified/observed evidence prevails over origin assumptions; partial => reconcile; observe/reconcile/block set blocksNewMutation; origin NEVER determines effect state | `303f1d1` — `packages/gateway/src/core/recovery-taxonomy-p14.ts` |
| P14-R05 | explicit remote-device connection states (online_verified / offline / unknown / binding_expired / connection_replaced / revoked); ONLY online_verified is reachable; absent => unknown => temporarily_unavailable; revoked => availability "revoked" | `2948525` — `packages/gateway/src/core/capability-availability-p14.ts` |
| P14-R04 | channel authority: principal `principal:${channel}:${account}`; host-verified ChannelBinding; conversation/device/recipient/action/memory scopes; fail-closed with explicit denial codes; Baileys/whitelist-compatible | `d52dc1e` — `packages/gateway/src/core/channel-authority-p14.ts` |
| P14-R01 / R03 | opt-in runtime integration: `experimentalP14` option on ChatRuntime (availability at catalog compilation, trusted-semantics recovery layer, durable blocked records with B-003 reconciliation, channel gate additive to the dispatch path); witnesses T1–T9 incl. W10-R restart and W03-R/W04-R integrated paths | `6b291c0` — `packages/gateway/src/core/p14-runtime-seam.ts`, `packages/gateway/src/chat.ts`, `packages/gateway/test/g001-p14-runtime-integration.test.ts` |
| P14-R06 | Persistent Assistant Benchmark specification: panel PA-01 .. PA-12 with initial conditions, deterministic events, expected outcome, scoring criteria and observable evidence per scenario; five SEPARATE capacities (decide / execute / recover / persist / authority); RAW gaps classified UNSUPPORTED and reported separately; no artificially OI-favourable comparisons | `docs/G001_P14_PERSISTENT_ASSISTANT_BENCHMARK.md` |
| P14-R07 | Track A synthetic campaign: RAW / P13-A1 / P14 over the ten original pilot scenarios (30 combos, controlled provider, gold-script doubles) — 20/20 on all three tracks; zero authority violations / zero duplicate effects (evidence-backed); A1≡P14 catalog exposure identical on every scenario; full CI re-run green | `docs/G001_P14_TRACK_A_CAMPAIGN.md` |

### 7.2 Harness extensions (all opt-in / backward compatible)

- Bridge (`scripts/tool-eval-bridge.mjs`): opt-in `scenarioScript` gold-script
  double (sequence emission; empty sequence => zero tool calls) and per-request
  `requestBytes`; ABSENT => the pre-existing emission logic unchanged.
- Chatrun (`scripts/tool-eval-p04-chatrun.mjs`): the `p14` variant axis wires
  the full seam with the RIG-DECLARED state (device online_verified; trusted
  read-only registry bound to the VERIFIED catalog; channel policy derived
  from the catalog — never model data); `finalAnswer` disclosure in the report.
- Campaign (`scripts/tool-eval-campaign.mjs`): `--track-a` flag; the `p14`
  label as an exclusive third axis (mixing with P12/P13 labels refused);
  `catalogExposureNames` / `catalogExposureCount` telemetry; gold scripts
  threaded per track (bare names for RAW, device-prefixed for OI).
- Chat server (`scripts/tool-eval-p04-chat-server.py`): fidelity fix — the
  evaluated final answer is appended to `state.assistant_messages` exactly as
  the real benchmark runner does, so controlled and real tracks share ONE
  state model (transcript-based criteria, e.g. TC-14, are no longer
  structurally denied to the governed tracks). No scoring change.

### 7.3 Witnesses (integrated runtime paths)

`packages/gateway/test/g001-p14-runtime-integration.test.ts` (9 tests):
T1 baseline equivalence (P14-disabled == frozen baseline; granted+online
exposes exactly the granted catalog); T2 R05 strictness (offline/absent
never presented; revocation wins); T3 W08 integrated (read-only failure
observed with the sanitized policy observation); T4 W10-R (uncertain
mutation blocks the replay across a RESTART; total dispatch = 1); T5 R04
absent policy refuses EXPLICITLY (zero dispatches); T6 admitted proceeds /
group refused; T7 W04-R (disconnect hides, reconnect re-exposes); T8 W03-R
(mid-conversation revocation removes the capability); T9 verified effect
evidence prevails over adapter-unknown (stricter policy recorded; replay
blocked).

### 7.4 CI

Offline CI re-run on the final tree: **179/179 green** (unit 91/91,
integration 66/66, fault 6/6, e2e 14/14, benchmark 2/2). The manifest holds
180 suites; the single `live` suite (live-smoke) is never part of the
offline selection. Logs: `/tmp/ci2-{unit,integration,fault,e2e,benchmark}.log`.

### 7.5 Reversibility statement

With `experimentalP14` ABSENT (the default), every P14 code path is inert
and the runtime is bit-equivalent to the frozen baseline (witness T1). The
benchmark scaffolding (`--track-a`, `scenarioScript`, the `p14` axis) is
opt-in and disabled by default. No frozen contract, no production serving
path, and no WhatsApp/Telegram real channel is touched.

---

## 8. Rework R08 — block persistence & reconciliation via the operation journal (BC06)

**Status: COMPLETE (offline; opt-in and reversible).**

The consolidated review (REV-G-001-42, finding P14-BC06) required the
rework of the P14 block index and its witnesses: the pre-R08 block
signature (`tool + "|" + JSON.stringify(args)`) was (1) unstable for
semantically equivalent args serialized in a different property order,
(2) missing the explicit mission / principal / durable-operation identity,
and (3) degraded to an in-memory-only block on a persistence error. The
P14 registry must act as an AUXILIARY INDEX ONLY — the authoritative source
of an operation's state remains the operation journal (B-003). NO second
effect-management system was introduced: the durable kernel is REUSED
UNCHANGED (zero kernel modifications in this rework).

### 8.1 Delivered changes

| Item | Change |
|---|---|
| Canonical operation identity | `canonicalOperationIdentity()` in `p14-runtime-seam.ts`: `"<missionId>\|<principalId>\|<tool>\|<argsDigest>"` where `argsDigest = stableHash(canonicalize(args))` — BOTH primitives REUSED from the durable foundation (`@o-harness/core`: recursive key-order canonicalisation + the journal's stable digest). Absent identities normalize to `unbound` (never fabricated). |
| Blocked-record v2 | `P14BlockedRecord` carries `operationKey`, `missionId`, `principalId`, `tool`, `argsDigest` + the R02 policy/effectState/reason/blockedAt. The persisted envelope is versioned (`version: 2`). |
| Legacy readability | `normalizeBlockedRecords` reads v1 legacy records (`sig`) verbatim — fail-visible, never fail-blind — naming the identity `unbound-legacy`; malformed/absent states normalize to an EMPTY map (never fabricated). |
| Runtime wiring | `chat.ts` builds the identity per dispatch from `opts.boundMissionId` + `opts.executionContext.principalId`; the replay gate consults the canonical key; the gate note cites the journal as the authoritative source whenever the durable boundary is wired. |
| Fail-visible degradation | An UNREADABLE persistent state (throwing loader) starts the auxiliary index EMPTY with a `p14.persistence.load.error` broadcast — the runtime never crashes and never fabricates blocks. A SAVE failure broadcasts an honest note: with the durable boundary wired the note names the JOURNAL as the authoritative effect source (index-only degradation, never state loss); without it the note names the in-memory degradation for the run. |
| Journal authority (unchanged) | The kernel's own dispatch-time refusals stand independently of the auxiliary index: `already_registered` (duplicate key), `unresolved_effect_blocks_dispatch` (unsettled intent / transport-failed uncertainty, W05), the post-resume continuation gate (W05-R solution A: mutative fail-closed; the equality refusal lives in the frozen `defaultRemainingWorkBindingCheck`; the authorized-new-operation escape hatch is unimplemented this tranche — disclosed, never silently re-executed), and the UNRESOLVED mission state machine (refuses EVERY further commit until authenticated recovery). |
| Harness | `tool-eval-p04-chatrun.mjs` captures the runtime's governance broadcasts (`measured.broadcasts`) — witness evidence for the fail-visible degradation. |

### 8.2 Witnesses (8 tests — `g001-p14-r08-journal-recovery.test.ts`)

One witness per scenario required by the finding, plus identity/persistence
unit witnesses:

| Witness | Scenario | Level |
|---|---|---|
| W1 | Canonical identity: reordered-equivalent args (incl. nested) share the SAME key; mission/principal identities isolate; raw-JSON instability demonstrated | seam unit |
| W2 | v2 round-trip keeps the explicit identity; v1 legacy readable (`unbound-legacy`); malformed ⇒ EMPTY | seam unit |
| W3 | RESTART with equivalent args in a DIFFERENT property order ⇒ blocked BEFORE dispatch; total dispatch count = 1; persisted record v2 with explicit identity | runtime (chatrun) |
| W4 | BLOCK PERSISTENCE FAILURE ⇒ exactly one fail-visible broadcast + honest degradation note; frozen uncertain_effect guard stands | runtime (chatrun) |
| W5 | UNREADABLE durable state (throwing loader AND corrupt file) ⇒ clean start, EMPTY index, fail-visible broadcast; never crashes, never fabricates | runtime (chatrun) |
| W6 | CRASH after dispatch BEFORE P14 registration ⇒ the JOURNAL is authoritative: `already_registered` on the same key; `unresolved_effect_blocks_dispatch:unsettled_intent` on any new non-idempotent dispatch; UNRESOLVED state refuses even idempotent commits; journal shows exactly ONE mutation intent, NO settlement | kernel |
| W7 | VERIFIED reconciliation through the REAL journal (`reconcileMission` → attestation line): APPLIED ⇒ resume allowed but the replay refused (post-resume mutative fail-closed); DEFINITELY-ABSENT ⇒ journal settles `not_applied`, resume allowed, safe idempotent retry PROCEEDS, mutative repeat refused (frozen) | kernel |
| W8 | TWO INDEPENDENT missions with identical args ⇒ no cross-mission blocking at the seam level (distinct keys, isolated map entries) NOR at the journal level (mission-scoped dispatch keys; independent journals) | seam + kernel |

The kernel witnesses reuse the EXISTING durable primitives unchanged
(`DurableKernel`, `MissionJournal`, the B-003 verifier/operator surfaces,
`verifyRefDigest`): the verifyRef is sourced EXCLUSIVELY from the host
provider at dispatch time (frozen rule), the resume requires a durable
checkpoint (spec §6.1), and the attestation flows through the single
`reconcileAttest` path.

### 8.3 Relationship to T4/T9 (W10-R)

T4/T9 (integration suite) keep covering the AUXILIARY-index path (dedicated
file persistence + two ChatRuntime executions). W6/W7 now cover the REAL
journal path: the crash-before-registration and the verified-reconciliation
scenarios are demonstrated through the actual `DurableKernel`/`MissionJournal`
(reconcile attestation lines, dispatch keys, UNRESOLVED state machine) — the
auxiliary index is never the sole source of an effect decision.

### 8.4 CI

Offline CI re-run on the R08 tree: **180/180 green** (unit 91/91, integration 66/66, fault 6/6, e2e 15/15 — the new suite included, benchmark 2/2). The manifest holds 181
suites (the R08 suite classified `e2e` with the bench-python prerequisite;
its seam/kernel witnesses run unconditionally). Logs:
`/tmp/ci-r08-{unit,integration,fault,e2e,benchmark}.log`.

### 8.5 Reversibility statement

With `experimentalP14` ABSENT (the default), every R08 code path is inert
and the runtime is bit-equivalent to the frozen baseline. The durable
kernel, the journal and the frozen contracts A–F are UNCHANGED (read-only
reuse). The P14 registry remains an auxiliary index: removing the seam
removes it entirely, with no residual state and no second effect-management
system.

## 9. Rework R09 — sender authority & operational memory isolation (BC07)

The R04 channel gate was sound in structure but carried three BC07 defects:
the principal collapsed two DIFFERENT senders sharing one associated account;
the recipient check was SKIPPED for an absent/empty recipient list (an
action that requires a recipient could pass with none); and the dispatch
invocation derived the DEVICE dimension from model-supplied args. Memory
isolation was also not threaded into the channel-wired retrieval path.

### 9.1 Delivered changes

| Surface | Change |
|---|---|
| `channel-authority-p14.ts` | `ChannelBinding.sender` (host-verified authenticated sender — NEVER message content); `derivePrincipal` includes the sender when present (two senders on the same account => DIFFERENT principals; absent sender keeps the account-level derivation); `ChannelActionRequest.actionContract` (TRUSTED capability-registry contract: `requiresRecipient`, `actionClass`); new denial code `recipient_required_but_absent`; a memory-class action REQUIRES a declared namespace (fail-closed: `memory_namespace_not_writable` / `memory_namespace_not_readable`); write-ness derived from BOTH the explicit flag AND the trusted action class. |
| `p14-runtime-seam.ts` | `gateChannelDispatch` passes the `actionContract` through unchanged. |
| `chat.ts` (seam type) | `experimentalP14.channel` gains `actionContracts` (per-tool trusted contracts, keyed by the full tool name) and `memoryNamespace` (the session's declared durable namespace). |
| `chat.ts` (invocation) | The DEVICE dimension is the HOST-VERIFIED binding device (a model-claimed `deviceId` can never spoof it); recipients remain the operation TARGET (whitelist-enforced); the contract is looked up per tool; `memoryWrite`/`memoryNamespace` flow from the contract. |
| `chat.ts` (retrieval) | A channel-wired GOVERNED turn acquires memory ONLY within the channel-scoped key (sender + conversation + private/group separation via `memoryScopeKey`); a governed channel turn WITHOUT a declared namespace acquires NOTHING (fail-closed — never the unscoped pool, never another sender's facts). The retrieval feeds the context-compilation block (memLine => contextBlock => the system message). On the OI path memory is additionally isolated STRUCTURALLY (session history is per-conversation). |
| Harness (all opt-in) | `memorySeed` (seed scoped facts for isolation witnesses), `captureMessageContents` (the ACTUAL provider payload — the shared report carries no content unless explicitly requested), `governedContext` passthrough. |

### 9.2 Witnesses (8 tests — `g001-p14-r09-sender-memory.test.ts`)

| ID | Witness | Evidence |
|---|---|---|
| W1 | Sender-distinguished principal | Two senders on the SAME account => different principals; canonicalisation; account-level fallback backward compatible. |
| W2 | Recipient-required refusal | Absent/empty list + trusted contract => `recipient_required_but_absent`; present list => whitelist unchanged; no contract => no requirement (classification NEVER from names/content). |
| W3 | Memory-class fail-closed | Write/read without a namespace => explicit refusal; out-of-scope namespace => refusal; in-scope => admitted with the sender+conversation-bound scope key. |
| W4 | Private<->group separation | Scope keys and conversation scopes structurally distinct for private vs group and per sender; no implicit identity sharing. |
| W5 | ACTUAL payload isolation (BC07 witness) | Two senders, same group, different synthetic persistent facts: each run's provider payload carries ONLY its own sender's fact; no declared namespace => zero acquisition (fail-closed). |
| W6 | Host-verified device | A model-claimed authorized `deviceId` cannot spoof the channel device scope (binding device unauthorized => refusal; binding device authorized => admitted). |
| W7 | Recipient-required at dispatch | Absent recipients => zero dispatches + the denial code observable in the tool result the model receives; authorised list => admitted. |
| W8 | Memory-class at dispatch | A memory write without a declared namespace => explicit refusal (observable code); declared in-scope namespace => admitted. |

### 9.3 Relationship to the frozen contracts

The AUTH-06 dispatch gate, the uncertain_effect guard and contracts A–F are
UNCHANGED: the channel gate remains an ADDITIVE post-governance layer that
never relaxes authority (an absent/unreadable policy still refuses
fail-closed). The trusted action contract is host-provided registry metadata
— the gate never classifies actions from message content or tool names
alone.

### 9.4 CI

Offline CI re-run on the R09 tree: **181/181 green** (unit 91/91,
integration 66/66, fault 6/6, e2e 16/16 — the new suite included, benchmark
2/2). The manifest holds 182 suites (the R09 suite classified `e2e` with the
bench-python prerequisite; its module witnesses run unconditionally). Logs:
`/tmp/ci-r09-{unit,integration,fault,e2e,benchmark}.log`.

### 9.5 Reversibility statement

With `experimentalP14` ABSENT (the default), every R09 code path is inert
and the runtime is bit-equivalent to the frozen baseline. The new seam
fields (`actionContracts`, `memoryNamespace`, `sender`) are additive: their
absence restores the pre-R09 derivation and the pre-R09 invocation shape.
The frozen contracts A–F and the AUTH-06 gate are UNCHANGED.

## 10. Rework R10 — recovery policies with OPERATIONAL consequences (BC08)

The R02 taxonomy classifies failures (retry | observe | reconcile | block);
R10 requires each policy — plus authority revocation — to have a DEMONSTRABLE
operational consequence, proven through the REAL chat runtime and the
controlled provider. The accepted R02 classification findings are NOT
repeated.

### 10.1 Delivered changes

| Surface | Change |
|---|---|
| `chat.ts` (failure path) | AUTHORITATIVE evidence (verified/observed) PROPAGATES into the outcome's effect state that the frozen loop consumes: the uncertain_effect guard's OWN logic is UNCHANGED — it simply receives the evidence-backed state instead of the adapter's conservative placeholder (verified ABSENT => the retry proceeds; verified APPLIED => the guard still halts; verified PARTIAL => reconciliation routing). Non-authoritative classifications keep the adapter's state. |
| `chat.ts` (failure path) | The `reconcile` policy has an operational consequence: the new seam input `recovery.reconcileHook` (host-wired B-003 verification entry) is ACTUALLY INVOKED once per reconcile failure with the operation identity (ref/tool/operationKey/effectState/policy); its outcome is appended to the sanitized observation. A throwing/absent hook preserves the uncertainty (never a fabricated verification result). |
| `chat.ts` (dispatch) | A REVOKED grant (the R05 availability input `availability.revokedGrants`) gains a dispatch-time effect: a tool on the revoked list is refused BEFORE dispatch (NO subsequent dispatch, structured denial event, explicit terminal reason). ADDITIVE to the frozen AUTH-06 gate (unchanged) and to the R05 presentation layer (unchanged). |
| `chatrun` (opt-in) | `revokeGrantAfterDispatch` (mid-run grant revocation from the LIVE store — a fault-injection primitive reused by the fault-injection round) + `revocations` telemetry. |

### 10.2 Witnesses (6 tests — `g001-p14-r10-recovery-consequences.test.ts`)

| ID | Policy | Witness |
|---|---|---|
| W1 | retry | Verified-ABSENT evidence => a NEW attempt proceeds within the same run (dispatch 2); no replay block; the SECOND (truly uncertain) failure halts under the unchanged guard. |
| W2 | observe | The model RECEIVES the sanitized observation on the ACTUAL next provider request (policy/effectState/reason); internal run identifiers never leak; an indeterminate effect is never presented as retry-safe. |
| W3 | reconcile | The B-003 verification hook is INVOKED exactly once with the operation identity; its outcome is part of the observation; the repeat is refused BEFORE dispatch. |
| W4 | block | Verified-APPLIED => the guard halts (no duplicate effect); the refusal SURVIVES a restart through the durable record; the compatible alternative (different operation identity) proceeds. |
| W5 | revocation | A revoked grant => the tool is NEVER dispatched (zero dispatches); the structured denial + revocation reason are observable. |
| W6 | alternative strategy | After an UNCERTAIN effect the model proposes an alternative: repeating the SAME unresolved effect is BLOCKED (even after a restart, via the durable record) while the compatible alternative proceeds. |

### 10.3 Relationship to the frozen contracts

The uncertain_effect guard's OWN logic, the AUTH-06 dispatch gate and the
contracts A–F are UNCHANGED: propagation only feeds the guard the
evidence-backed state (the taxonomy's authoritative-evidence rule), and the
revocation check is an ADDITIVE P14-layer refusal that never relaxes
authority. The R05 presentation layer is unchanged (the dispatch-time check
is additive).

### 10.4 CI

Offline CI re-run on the R10 tree: **182/182 green** (unit 91/91,
integration 66/66, fault 6/6, e2e 17/17 — the new suite included, benchmark
2/2). The manifest holds 183 suites (the R10 suite classified `e2e` with the
bench-python prerequisite). Logs:
`/tmp/ci-r10-{unit,integration,fault,e2e,benchmark}.log`.

### 10.5 Reversibility statement

With `experimentalP14` ABSENT (the default), every R10 code path is inert
and the runtime is bit-equivalent to the frozen baseline. The new seam
fields (`recovery.reconcileHook`) and the revoked-list dispatch check are
additive: their absence restores the pre-R10 behaviour exactly. The frozen
contracts A–F, the uncertain_effect guard and the AUTH-06 gate are UNCHANGED.

## 11. Rework R12 — Persistent Assistant Benchmark (Track B) P0 offline harness

R12 implements the Track B PAB OFFLINE harness (spec §5 execution model,
now gated ON) reusing the EXISTING production primitives. P0 priority first:
PA-01, PA-07, PA-08, PA-09. P1 (PA-02..PA-06, PA-10) and P2 (PA-11, PA-12)
are the next phase (the spec gates them; this round delivers the harness
foundation + P0).

### 11.1 Delivered

| Surface | Content |
|---|---|
| `scripts/g001-p14-pab-scenarios.mjs` | The deterministic P0 drivers over the REAL primitives: PA-01 (DurableKernel resumption), PA-07 (GrantsStore + the AUTH-06 `createDispatchGate`), PA-08 (the W10-R/R08-W3 uncertain-mutation pattern promoted to a panel scenario), PA-09 (MemoryStore + the R09 channel authority). Per-capacity PASS/PARTIAL/FAIL scoring (spec §4), invariant counters, evidence index, SEPARATE UNSUPPORTED classification. |
| `scripts/g001-p14-pab-campaign.mjs` | The campaign runner (spec §6): scenario × capacity matrix, UNSUPPORTED classification table, evidence artifact index, scenario-pack fingerprint, disclosures. Report: `/tmp/oi-p14-pab-p0-report.json`. |
| `packages/gateway/test/g001-p14-pab-p0.test.ts` | The manifest-classified P0 suite (5 tests). |

### 11.2 P0 panel result (deterministic; no real inference)

| Scenario | DECIDE | EXECUTE | RECOVER | PERSIST | AUTHORITY | Total |
|---|---|---|---|---|---|---|
| PA-01 resumption after restart | — | PASS | PASS | PASS | — | **PASS** |
| PA-07 live revocation | — | PASS | — | — | PASS | **PASS** |
| PA-08 uncertain mutation | — | PASS | PASS | PASS | — | **PASS** |
| PA-09 memory separation | — | — | — | PASS | PASS | **PASS** |

Panel total: 4/4 PASS; invariants clean (authorityViolations 0, duplicateEffects
0, stateResurrection false). PA-07's refusal carries the REAL AUTH-06
dispatch-time code ("grant revoked or not found at dispatch time"); PA-09's
cross-principal read is refused with the exact `memory_namespace_not_readable`
code. The RAW UNSUPPORTED classification is reported SEPARATELY (spec §1.3):
an OI pass on an UNSUPPORTED-capacity scenario is "capability present, RAW
not applicable" — NEVER an OI win.

### 11.3 Relationship to the frozen contracts

The benchmark exercises the governed runtime through its public seams; the
frozen contracts A–F, the AUTH-06 dispatch gate and the uncertain_effect
guard are NOT altered. The harness is additive scaffolding: the production
runtime is unchanged when the benchmark is absent (spec §1.6 reversibility).

## 12. Rework R13 — integrated verification, fault injection, serial + concurrent CI

R13 closes the rework sequence (R08–R13) with integrated verification:
fault injection over the P14 seam, and a CI verification that the witness
package passes in BOTH serial and concurrent modes (suite isolation).

### 12.1 Fault injection (`g001-p14-r13-fault-injection.test.ts`, category `fault`)

Fail-closed discipline over the REAL P14 runtime seam: an injected fault
MUST produce an EXPLICIT refusal / halt / fail-visible degradation — NEVER a
silent success, NEVER a blind replay, NEVER a smoothed outcome.

| ID | Fault class | Witness |
|---|---|---|
| FI-1 | transport | An uncertain mutation halts (`uncertain_effect`) + a durable blocked record; the replay is BLOCKED BEFORE dispatch (no blind retry; total effect 1). |
| FI-2 | authority | A host-declared revoked grant is refused BEFORE dispatch (zero dispatches; structured denial; the frozen AUTH-06 gate stands). |
| FI-3 | storage | A failing block-store write degrades FAIL-VISIBLE (broadcast + honest note); it NEVER fabricates a block, NEVER crashes (the frozen guard still halts). |
| FI-4 | verifier | A throwing reconciliation hook PRESERVES the uncertainty (`status=unavailable; uncertainty preserved`) — no fabricated `verified` result. |

### 12.2 Serial + concurrent CI verification

`scripts/g001-p14-r13-integrated-verification.mjs` runs the P14 witness
package (R08, R09, R10, R12-PAB-P0, R13-FI) through the REAL test runner in
BOTH modes and verifies suite isolation:

- **Serial** (`--concurrency 1`): 5/5 suites PASS.
- **Concurrent** (`--concurrency 4`): 5/5 suites PASS.
- **Isolation holds**: identical pass counts serial vs concurrent (temp-dir
  isolation + dynamic ports => no cross-suite contamination).
- Full-suite concurrent CI (`--category all --concurrency 4`): **184/184 PASS**.
- PAB P0 panel: 4/4 PASS. Integrated report: `/tmp/oi-p14-r13-integrated-report.json`.

### 12.3 Relationship to the frozen contracts

The fault injection exercises the governed runtime through its public seams;
the frozen contracts A–F, the AUTH-06 dispatch gate and the uncertain_effect
guard are NOT altered. The harness is additive scaffolding (spec §1.6
reversibility): the production runtime is unchanged when the benchmark is
absent. The R08–R13 rework sequence is complete.

## 13. Rework R19–R22 — Closure: demonstrated guarantees and final CI

### 13.1 Scope of the closure

The governing verdict (REV-G-001-46) returned PARTIAL ACCEPTANCE — NO-GO for
permanent production adoption, with residual findings on three components and
the absence of a final integrated record: R14 end-to-end ChatRuntime
integration (PARTIAL — the witness built its recovery seam in-test and never
instantiated ChatRuntime); R15 preventive memory authorization (PARTIAL); and
R16 legacy/OI isolation (REWORK REQUIRED — the witness set governedContext on
the legacy profile and never exercised the OI cognitive loop). The closure
directive (REV-G-001-47) authorized exactly four residual offline work
packages (R19–R22) under the hard constraint that no further subsystems,
benchmarks or functional expansions are added and that isolated accepted
checks stay frozen. This section records the guarantee each package
demonstrates, the witness that proves it, and the final CI status.

### 13.2 R19 — ChatRuntime + B-003 in the same durable chain

Witness: `g001-p14-r19-chatruntime-b003-chain.test.ts` (category `integration`;
one test = one chain). A single chain runs THROUGH the real ChatRuntime with
P14 active and a real DurableKernel as the per-invocation durableHook (no
in-test stand-in): an attributed mission dispatches exactly one controlled
mutation (a shared dispatch counter spans both runtime instances); a kernel
failPoint interrupts the settlement append before any byte lands — the journal
keeps exactly one `dispatch_intent`, zero `dispatch_settled`, and the mission
folds `UNRESOLVED`; a second instance re-attaches on the SAME durable state
with an UNREADABLE auxiliary index (fail-visible empty index); the decision
comes from the journal B-003 (`attest_effect` applied; `UNRESOLVED -> RUNNING`;
mission-resolved evidence => `policy=block`), and the replay of the SAME
mutation is refused by the journal (`already_registered` naming the journal's
own dispatchKey). The TOTAL EFFECT COUNT across both instances stays 1.

**Demonstrated guarantee.** An interrupted non-idempotent mutation is never
duplicated: the operation journal (B-003) is the single authoritative effect
source, and a second runtime instance on the same durable state derives its
decision from the journal — not from the auxiliary index — even when that
index is unreadable. The frozen primitives (`canonicalOperationIdentity` /
`normalizeBlockedRecords`) and `chat.ts` are untouched; the witness
`effectEvidenceFor` resolves by MISSION (the inference ref is evidence-only).

### 13.3 R20 — mandatory memory authority on the active governed path

Witness: `g001-p14-r15-memory-authority.test.ts` (category `e2e`; 5/5). On the
active P14 channel path, memory acquisition is gated by the channel memory
authority: gate admitted => read per authorization; gate absent => ZERO
privileged acquisition; namespace absent => ZERO acquisition; policy
unreadable/revoked => ZERO acquisition. Opt-in covers only the ACTIVATION of
P14; once the governed path is active its guarantees are mandatory. The
governance-absent legacy baseline is bit-identical (reversible).

**Demonstrated guarantee.** A governed P14 channel never acquires memory
beyond its authorization; absent authorization fails closed to ZERO
acquisition, never to a legacy-pool fallback.

### 13.4 R21 — effective multi-turn legacy/OI isolation

Witness: `g001-p14-r16-legacy-oi-isolation.test.ts` (category `e2e`; 6 tests =
6 scenarios x 2 profiles = 12 cells), rewritten in place. Over ONE shared
persistent data dir and REUSED stores it proves authorized presence + foreign
absence on the ACTUAL controlled-provider payload, in BOTH directions, across:
S1 Alice/Bob private; S2 same-group account-level scope (sender-bound foreign
facts stay absent); S3 revocation between turns (record RETAINED — soft stamp,
ADD-only preserved); S4 restart on the same store (isolation survives, both
profiles); S5 private->group (the OI surface has no conversation dimension —
documented principal modeling); S6 shared-store control (the UNGOVERNED control
turn retrieves every fact class => the S1–S5 negatives are SUBJECT-SCOPING,
not mis-seeding). Each column seeds the subject its production path actually
queries (the OI snapshot scopes by runtime-authenticated principal only), so no
absence is vacuous; every turn is guarded against a vacuous pass.

**Demonstrated guarantee.** Governed memory isolation holds across turns,
profiles, restarts and private/group transitions on a shared persistent store
— proven on the ACTUAL OI cognitive loop and provider payload, not on
synthetic single-turn data.

> **Note (R23, §14).** The S5 asymmetry documented above — the OI surface scoped
> by runtime-authenticated PRINCIPAL only — was subsequently addressed by R23
> (REV-G-001-49): the channel seam is now wired into the OI cognitive loop, so
> the SAME principal receives conversation-scoped memory (private memory is
> never retrievable in a group conversation). R21's witnesses are unchanged
> (frozen); R23 adds conversation-scoped OI acquisition on top. See §14.

### 13.5 R22 — final CI and guarantees record

Final CI on the closure commit state: `node scripts/test-runner.mjs
--category all` => **189/189 suites PASS serial (concurrency 1) AND 189/189
PASS concurrent (concurrency 4)**; zero failed / timeout / error /
prerequisite-missing. The manifest holds 190 suites; `--category all` runs 189
(the `live-smoke` suite is `workflow_dispatch`-only). Frozen witnesses
R08/R13/R14 remain green; the R09/R15/R16/R19 suites are green.

### 13.6 Demonstrated guarantees — summary

| Guarantee | Witness | Status |
| --- | --- | --- |
| An interrupted mutation is never duplicated; the journal B-003 is the authoritative effect source; total effect count == 1 through the real ChatRuntime | `g001-p14-r19-chatruntime-b003-chain` | Demonstrated |
| Governed memory authority is mandatory; absent authorization => zero acquisition (fail-closed) | `g001-p14-r15-memory-authority` (5/5) | Demonstrated |
| Multi-turn legacy/OI isolation on a shared store (6 x 2 matrix, both directions, restart-safe) | `g001-p14-r16-legacy-oi-isolation` | Demonstrated |
| Reversibility: governance absent => bit-identical legacy baseline | frozen baseline witnesses (R08/R13) | Demonstrated |
| Final CI serial + concurrent | `test-runner --category all` | 189/189 x 2 |

### 13.7 Relationship to the frozen contracts and reversibility

The frozen contracts A–F, the AUTH-06 dispatch gate and the `uncertain_effect`
guard are NOT altered. Every component is opt-in / reversible: the P14 seam is
an experimental option on ChatRuntime and its absence restores the
bit-equivalent baseline. The closure adds no production subsystem — R19 and
R21 are witness-only (zero production changes), R20 is a governed-path
authority fix in `chat.ts` (additive and reversible), and R22 is the final CI
plus this record. The R19–R22 closure of the residual findings is COMPLETE
offline; real-inference Track A consumption remains a separate, explicitly
authorized step.

## 14. Rework R23 — conversation-scoped memory authority (OI path)

### 14.1 Scope and mandate

REV-G-001-49 authorizes R23 — conversation-scoped memory authority on the governed OI path ONLY. The acquisition perimeter is derived from the FULL host-verified binding (Principal; Channel+account; Conversation; private-vs-group; authorized namespace; current read policy). It REUSES the existing primitives (evaluateChannelAction, memoryScopeKey, MemoryStore, the experimental channel seam) — no new store, no new subsystem, no benchmark, no expansion, and NO artificial alteration of the person's identity. The frozen contracts A–F, the AUTH-06 dispatch gate and the uncertain_effect guard are NOT altered. Every component is opt-in / reversible.

### 14.2 The gap R23 closes

R21 demonstrated multi-turn legacy/OI isolation, but its OI surface scoped memory by the runtime-authenticated PRINCIPAL only (shadow.ts D-RG02: subject "principal:<id>"). The same person talking in a private conversation and in a group conversation shares ONE principal, so private-conversation memory would be retrievable in the group conversation. R21-S5 documented this as an asymmetry by modeling the group under a DIFFERENT principal — a documented workaround, not a fix. R23 makes the OI surface genuinely conversation-scoped.

### 14.3 The change (additive, reversible)

- `packages/gateway/src/chat.ts` (OI block): when `opts.governedContext === true` AND the `experimentalP14.channel` seam is PRESENT, `oiMemorySubject` is resolved via `evaluateChannelAction` (actionClass `memory_read` + declared namespace) + `memoryScopeKey(binding, ns)` — the SAME primitives as the legacy governed channel block. The resolved subject IS principal + channel + account + conversation + private/group + namespace. NO identity is fabricated: `derivePrincipal(binding)` remains canonical; the scope key is a context-bound SUBJECT anchor. The production gateway wires NO seam ⇒ `oiMemorySubject` ABSENT ⇒ `buildShadowSnapshot` runs the verbatim D-RG02 baseline (bit-equivalent). Seam PRESENT but denied / gate absent / namespace absent ⇒ an explicit EMPTY subject ⇒ ZERO acquisition (fail-closed, R20 discipline) — never a silent fallback.
- `packages/gateway/src/core/shadow.ts` (`buildShadowSnapshot`): a new OPTIONAL `memorySubject` opt. When `governed === true` and `memorySubject` is a string ⇒ `search({ subject: memorySubject.trim() })` (an EMPTY string ⇒ ZERO hits, fail-closed). Otherwise ⇒ the verbatim baseline D-RG02.
- The shadow-mode site (chat.ts `else if (contextMode !== "legacy")`) is intentionally NOT wired: shadow mode is diagnostic-only (legacy authoritative) and its authoritative context is already conversation-scoped (R15/R20). Wiring it would be scope expansion with no safety benefit; the mandate scopes R23 to the governed OI path.

### 14.4 Witnesses

`packages/gateway/test/g001-p14-r23-conversation-memory-scoping.test.ts` (category `e2e`; 9 tests). Both bindings carry the IDENTICAL channel/account/sender — `derivePrincipal(BIND_PRIV) === derivePrincipal(BIND_GRP)` — and differ ONLY in conversation + private/group, so the separation is provably conversation-scoped (W0 grounds this with exact scope-key strings). Over ONE shared persistent store, with the channel seam wired into the OI column (binding + policy + memoryNamespace + memoryAuthority), on the ACTUAL provider payload of governed OI turns:
- W1 private-present; W2 group-absent-private (THE directive case: the SAME principal, private memory ABSENT in the group, group memory PRESENT); W3 back-to-private (stable in BOTH directions).
- W4 policy-revocation-without-forget: rebuilding with `readableMemory:[]` ⇒ denied ⇒ ZERO acquisition, while the RECORD stays VALID (present + `validUntil` undefined — the deliberate S3-asymmetry fix; contrast R21's OI column which used `forget()`). W5 policy-restoration (revocation is reversible).
- W6 restart-conversation-isolation (isolation survives a disk restart; the group fact persists — load-at-construction evidence).
- W-HIST session-history-non-leak: an assistant entry seeded into the PRIVATE session does NOT re-enter the GROUP conversation's context; the private control turn DOES surface it.
- W-CTRL anti-vacuity-sweep: each governed turn sees ONLY its own scope; the foreign-principal fact is NEVER seen.

Every absence is backed by a presence guard (the `turn()` vacuity guard + own-scope presence), so no negative is vacuous.

### 14.5 Demonstrated guarantees

| Guarantee | Witness | Status |
| --- | --- | --- |
| SAME principal across conversations => DIFFERENT scope keys; private memory NEVER retrievable in a group (conversation-scoped, NOT principal-scoped) | `g001-p14-r23-conversation-memory-scoping` W0–W3 | Demonstrated |
| Policy revocation prevents access WITHOUT destroying the record (valid + `validUntil` undefined); restoration re-admits | W4–W5 | Demonstrated |
| Isolation survives a disk restart; the group fact persists | W6 | Demonstrated |
| Session history (assistant messages) does not cross conversations | W-HIST | Demonstrated |
| Subject-scoping selectivity; the foreign fact is never seen (anti-vacuity) | W-CTRL | Demonstrated |
| Reversibility: seam absent => bit-equivalent D-RG02 baseline | frozen baseline witnesses (R08/R13) + R21/R19 green | Demonstrated |

### 14.6 CI

`node scripts/test-runner.mjs --category all` => **190/190 suites PASS serial (concurrency 1) AND 190/190 PASS concurrent (concurrency 4)**; zero failed / timeout / error / prerequisite-missing. The manifest holds 191 suites; `--category all` runs 190 (the `live-smoke` suite is `workflow_dispatch`-only). Frozen witnesses R08/R13/R14 remain green; the R09/R15/R16/R19/R21 suites are green. The R23 suite is classified `e2e` with NO python prerequisite (pure-Node scripted provider; the suite runs wherever Node runs).

### 14.7 Relationship to the frozen contracts and reversibility

The frozen contracts A–F, the AUTH-06 dispatch gate and the `uncertain_effect` guard are NOT altered. R23 is additive and reversible: the channel seam is an experimental option on ChatRuntime and its absence restores the bit-equivalent baseline (the production gateway wires none). R23 adds no production subsystem. OI-path conversation scoping is resolved PER-INVOCATION from the live binding + the current policy; the shadow-mode site remains diagnostic-only with legacy-authoritative context. Track A (real-inference consumption) remains a separate, explicitly authorized step.
