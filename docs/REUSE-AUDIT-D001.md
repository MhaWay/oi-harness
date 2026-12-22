# REUSE AUDIT — Tranche D (Persistent Main Brain "Ordis") — REVISION 01

**Companion of:** `docs/SPEC-D001.md` rev01 — the external gate REV-D-001-01
(`reuse_audit: ACCEPTED_WITH_CORRECTIONS`; required disposition taxonomy
REUSE_AS_IS / REUSE_WITH_ADAPTER / LEGACY_ONLY applied below; finding D-S01
corrections integrated).
**Baseline:** commit `e6e966a` (Tranche A/B/C `ACCEPTED_FROZEN`; full suite
583/579/4 — the 4 environmental failures are documented in the technical
register and are NOT deleted; their resolution belongs to the
production-readiness gate).
**Method:** static inventory of the repository at baseline; every reuse claim
cites its file; the six external-authority findings (D-S01..D-S06) were re-verified
line-by-line (§5). This audit modifies NO code.

**Disposition taxonomy (REV-D-001-01 D-S01 — normative):**
- **REUSE_AS_IS** — the existing component is reused unchanged.
- **REUSE_WITH_ADAPTER** — reused through an ADDITIVE adapter/seam (authorized:
  `additive_integration_seams: true`, `existing_queue_adaptation: true`).
- **LEGACY_ONLY** — usable solely on the legacy path (opt-in OFF); NEVER a
  governed execution path.
- **FORBIDDEN_IN_GOVERNED_MODE** — prohibited for governed entities;
  non-downgrade applies (D-N07).

---

## 1. Accepted foundations (reuse targets)

### 1.1 Tranche A — Control Kernel & Authority (ACCEPTED FROZEN)

| Component | File(s) | Accepted guarantee | Disposition | Tranche D reuse role |
|---|---|---|---|---|
| Authority boundary | `packages/gateway/src/core/authority.ts`; `core/execution-context.ts` | C-N01: validated authorization; fail closed | REUSE_AS_IS | D-07/D-10: EVERY effect (core-, minion-, channel-driven; delayed approvals; fallback transport) through the SAME validated boundary |
| OI cognitive loop | `packages/gateway/src/chat.ts`; `core/authoritative-context.ts`; `core/deployment.ts`; `core/provider-tokenizer.ts`; `core/token-accounting.ts`; `core/shadow.ts` | A-005: the SAME validated wire sent verbatim; FCL-01: authoritative token reservation + conservative deployment-window fallback | REUSE_AS_IS | D-02/D-04: core AND minion inference through the SAME loop + reservation (the ONLY governed execution path) |
| Audit | `packages/gateway/src/audit.ts` | structured audit chain | REUSE_AS_IS | D-09: every supervision action audited |

### 1.2 Tranche B — Durable Mission Kernel (ACCEPTED FROZEN)

| Component | File(s) | Accepted guarantee | Disposition | Tranche D reuse role |
|---|---|---|---|---|
| B-003 mission journal | `packages/core/src/mission-journal.ts` (format **FROZEN**); `core/b003-contracts.ts` | durable per-mission journal; fold-verified attestations | REUSE_AS_IS | D-02: supervision reads DURABLE state; D-05: continuity |
| Effect coordinator | `core/effect-coordinator.ts` | canonical per-operation identity (`dispatchKey`); canonical verified-effects registry | REUSE_AS_IS | D-08: dedup of side effects; PO-11 replay protection |
| Atomic durable writes | `core/jsonfile.ts` | tmp + fsync + rename | REUSE_AS_IS | D-01 identity record; D-03 subscriptions (new durable records, NO new subsystem) |

### 1.3 Tranche C — Presence Runtime (ACCEPTED FROZEN, REV-C-001-12)

| Component | File(s) | Accepted guarantee | Disposition | Tranche D reuse role |
|---|---|---|---|---|
| Presence gateway | `packages/gateway/src/presence-gateway.ts` | governed admissions; TERMINAL close (FCL-04); pending-work guard; per-inference reservation seam (C-F01); `b3-6_minion_path_excluded` fail-closed (:1422-1438) | REUSE_AS_IS / REUSE_WITH_ADAPTER (the additive admission/execution seam, D-S02) | D-02/D-04: the core admission surface; the ONLY governed delegation path |
| Objective runtime | `packages/core/src/objective-runtime.ts` | PersistentObjective lifecycle (PO-7); aggregate accounting (PO-5/PO-9, monotonic); contributions; verified-effects registry with canonical correlation (FCL-03); per-mission envelope (BI-10) | REUSE_AS_IS | D-02: supervision vocabulary (outcomes, verified effects); D-10: ceilings |
| Event log | `packages/core/src/presence-event-log.ts` | durable event identities; dedup gate; TERMINAL close (FCL-04); compaction cycle (EI-14b/c) | REUSE_AS_IS | D-08: inbound dedup; D-03: the structured collaboration contract rides the EXISTING event log (NO independent message broker) |
| Wake ledger | `packages/core/src/presence-wake-ledger.ts` | durable wake lifecycle (EI-7..EI-10) | REUSE_AS_IS | D-03: bounded wakes on terminal events; D-05 recovery |
| Frozen contracts | `packages/core/src/presence-contracts.ts` (LEAD-owned) | trust/provenance/identity helpers (`trustForSourceKind`, `derivePresenceEventOrigin`, `derivePresenceEventIdentities`, `stampPresenceEventCausality`, `intersectPresenceAuthority`, ...) | REUSE_AS_IS | D-01c: authority ceiling = AU-5 intersection; D-03a: causality stamping; D-06/D-07: channel source-kind → trust mapping |
| Attention + temporal | `packages/gateway/src/presence-attention-scheduler.ts`; `presence-temporal-scheduler.ts`; `scheduler.ts`; `initiative.ts`; `presence-initiative-bounds.ts` | bounded attention; occurrence identity + delivery states; initiative bounds | REUSE_AS_IS / REUSE_WITH_ADAPTER | D-03/D-04: event-driven wakes; bounded responsiveness under saturation |
| Routing + authority wiring | `packages/gateway/src/presence-routing.ts`; `presence-authority.ts`; `presence-control-plane.ts` | MissionLaunchReservation; AU intersections; dispatch boundary (PO-11) | REUSE_AS_IS | D-02: delegation through the EXISTING governed launch |

### 1.4 Shipped runtime (pre-A-005 — the Issue #1 "existing foundations")

| Component | File(s) | Verified facts | Disposition | Tranche D reuse role |
|---|---|---|---|---|
| Sessions | `packages/core/src/sessions.ts` | `SessionEntry` / `Session` / `SessionsStore`; session kinds **chat/dot/core** stamped + persisted (:152) | REUSE_AS_IS | D-01: the `core` (Ordis) session kind is the identity anchor |
| **Minion runtime — LIFECYCLE** | `packages/gateway/src/agents.ts` | `AgentRuntime`: `spawn(task, {title, model, effort, maxTurns, dependsOn})`, `list()`, `get(id)`, `kill(id)`, `activeCount()`; per-worker sessions; dependencies; `agents.changed` events | **REUSE_AS_IS** (lifecycle/identity/sessions) + **REUSE_WITH_ADAPTER** (queue/concurrency/dependencies — governed semantics per SPEC §2.5) | D-02/D-03: supervised minions with their own sessions/budgets/cancellation |
| **Minion runtime — COGNITIVE LOOP** | `agents.ts:207-278` (`#run`) | the current loop invokes `chatOnce()` DIRECTLY (plus `callDevice()`/`callTool()`, memory surfaces) — it does NOT traverse the governed A-C path | **LEGACY ONLY**; direct dispatch **FORBIDDEN IN GOVERNED MODE** (D-S01; C-001 `b3-6_minion_path_excluded` at `presence-gateway.ts:1422-1438`) | NOTHING — NOT extended; governed execution = ChatRuntime + ExecutionAdapter + DurableKernel (the accepted path) |
| **Minion runtime — RECOVERY** | `agents.ts:125-145` (`load()` / `#depsMet`) | `running`→`error` ("interrupted (gateway restart)"); `queued`/`waiting` re-queued; `#depsMet` satisfied by `done`/`error`/`killed`/ABSENT predecessor | **LEGACY ONLY** semantics — NOT adopted for governed missions (D-S05; the governed table is SPEC §2.5a) | D-05: governed recovery/delivery semantics replace it for governed entities |
| Memory | `packages/core/src/memory.ts` | append-only chains; supersede (bi-temporal) | REUSE_AS_IS | D-01: scoped memory (per-principal isolation) |
| Grants / pairing | `packages/core/src/grants.ts`; `core/pairing.ts` | scoped authorizations; device pairing | REUSE_AS_IS | D-06: identity linking; D-10: permission resolution |
| Gateway transport | `packages/gateway/src/gateway.ts` | WebSocket JSON-RPC; events `agents.changed`, `sessions.changed`, `chat.stream`, `chat.notify`, `tools.ask`; RPC `agents.spawn`, `AgentsKill`, `chat.send`, `sessions.*` | REUSE_AS_IS (transport) / **REUSE_WITH_ADAPTER** (RPC surface: the governed scoped supervision API is ADDITIVE — the raw Agents* RPCs are legacy, §0.5/D-01e of the SPEC) | D-06: the minimal authenticated API; D-09: scoped supervision events |
| Channels today | `voice.ts`; `webui.ts`; `mobile.ts`; `connections.ts`; `overlay.ts`; `tls.ts` | voice in/out; browser GUI; /m page; direct + overlay transports | REUSE_AS_IS | D-06: adapter precedents |
| Plugin precedent | `plugins/device-local`; `apps/android` | plugin-first capabilities (SYSTEM_DESIGN §1.5) | REUSE_AS_IS | D-06: channel adapters arrive as PLUGINS |

**Binding dispositions (D-S01 table, mirrored in SPEC §2.2):** Minion identity
REUSE_AS_IS; independent session REUSE_AS_IS; queue and concurrency
REUSE_WITH_ADAPTER; dependency management REUSE_WITH_ADAPTER; lifecycle and
observability REUSE_AS_IS; unmanaged cognitive loop LEGACY ONLY; direct
dispatch FORBIDDEN IN GOVERNED MODE. **NO second AgentRuntime.**

---

## 2. Issue #1 mapping (user proposal — IN_SCOPE_FOR_DESIGN per REV-C-001-12)

Issue #1 "[USER PROPOSAL] Ordis persistent Main Brain & multichannel agent
supervision" (Emanuele, project owner, 2026-12-09; status PROPOSED /
non-blocking; names and delivery order explicitly NON-binding).

| Issue element | Existing primitive(s) | Gap (D adds — minimal, NO new subsystem) |
|---|---|---|
| Persistent logical core (evolve the `core` session kind; durable conversation state; active objectives; mission links) | SessionsStore kind `core`; objective-runtime; mission journal | G-1: the persistent identity record + the identity binding contract (SPEC §2.1 D-01a..D-01e) |
| Agent supervision (discover/list; inspect; delegate; follow-up/reprioritize/cancel within explicit permissions; report verified results + uncertainty) | AgentRuntime (lifecycle); presence-routing governed launch; contributions + verified-effects registry; grants/AU ceilings | G-2: the SUPERVISION API — scoped authoritative reads + governed mutative commands (OQ-2; SPEC §2.2); governed execution = the accepted path ONLY (D-S01) |
| Non-blocking orchestration (durable mission reference; core stays responsive; bounded wakes; persistent subscriptions; outbound delivery state) | MissionLaunchReservation; wake ledger; initiative bounds; event log; temporal scheduler; existing queue | G-3: durable scoped REVOCABLE ACCOUNTED subscriptions (OQ-5) + the ADDITIVE admission/execution seam (D-S02; SPEC §2.4) |
| Channel adapters (plugin-first; Telegram suggested first — NON-binding) | plugins/device-local precedent; gateway transport + RPC; auth AuthCtx; grants | G-4: the channel-adapter CONTRACT (types + plugin contract only — actual adapters are Tranche E) |
| Identity and isolation (channel identity ↔ OI principal; no privilege inference) | pairing; grants; `trustForSourceKind` / `derivePresenceEventOrigin`; authority intersection | G-5: the identity-linking record (explicit, verified, scoped; SPEC §2.1/§2.6) |
| Reliability (durable IDs; dedup; bounded queues; serialization; explicit terminal states; recovery without blind replay) | event log dedup gate + identities; journal missionIds; canonical effect registry (PO-11); kernel serialization; wake states; objective lifecycle | G-6: the inbound dedup contract + the RECOVERY/DELIVERY semantics table (D-S05; SPEC §2.5) |
| Bidirectional collaboration (NEW in rev01 — the external authority D-S04 authorization) | event log (+ frozen causality helpers) | G-7: the structured collaboration contract (additive, on the EXISTING event log; NO independent message broker; bounded: budget/iterations/stagnation/dedup/termination) |

---

## 3. Verified gaps (what Tranche D adds — bounded list)

1. **G-1 Core identity record + identity binding contract** — persistent
   assistantId ↔ principal ↔ core-session binding (jsonfile atomic writes;
   versioned schema; NO B-003 journal format change; the six identifiers are
   non-interchangeable, SPEC D-01b).
2. **G-2 Supervision API** — scoped authoritative READS over durable state +
   governed mutative COMMANDS (delegation/follow-up/reprioritize/cancellation)
   through the EXISTING governed launch; READS never fabricate; every
   mutation audited.
3. **G-3 Persistent subscriptions** — authorized, scoped, durable, REVOCABLE,
   ACCOUNTED records driving bounded wakes + outbound delivery state
   (event log + wake ledger reuse).
4. **G-4 Channel-adapter contract** — normalized inbound event shape (source
   kind → frozen trust mapping), outbound scoped/opt-in/auditable, plugin
   contract. TYPES + CONTRACT ONLY in Tranche D; adapters = Tranche E.
5. **G-5 Identity linking** — verified channel identity ↔ OI principal record
   (pairing/grants reuse); NEVER privilege inference from channel metadata.
6. **G-6 Inbound dedup + recovery/delivery semantics contracts** — retried
   channel events deduplicated via the event-log dedup gate; the governed
   recovery table (accepted-not-started / opened / uncertain launch /
   indeterminate predecessor / cancellation requested / confirmed) and the
   notification states (subscription / received / reserved / sent /
   acknowledged / uncertain); NO exactly-once claims without transport
   dedup or evidence.
7. **G-7 Structured collaboration contract** (NEW — D-S04) — additive
   message contract on the EXISTING event log (intent / sender / recipient /
   mission reference / causality / evidence refs); content unprivileged even
   from internal agents; collaboration budget, iteration limits, stagnation
   detection, dedup, termination conditions. NO perpetual dialogue; NO
   independent message broker.
8. **G-8 Admission/execution separation seam** (NEW — D-S02) — the ADDITIVE
   seam at which a persisted mission reference is returned BEFORE execution
   (D-04a/D-04b crash windows); reuses the existing queue + C-001
   reservations; fire-and-forget is NOT durable delegation.

**No gap requires a new subsystem, a new dependency, or any modification of
an accepted tranche.** (All authorized additions are additive seams/records
per REV-D-001-01 `authorized_design`.)

---

## 4. Reuse rules (binding for the D implementation — external-authority directives)

- **R-1** `existing_primitives_reuse: REQUIRED` (REV-C-001-12) — every D
  component cites its reused foundation + disposition (tables above).
- **R-2** NO B-003 journal format changes (FROZEN); `presence-contracts.ts`
  is lead-owned (changes only through the lead).
- **R-3** Opt-in OFF ⇒ behaviour bit-identical to `e6e966a` (`legacy_default:
  PRESERVE`; `development_only_opt_in: REQUIRED`).
- **R-4** Accepted tranches are NOT reopened without a demonstrated
  regression (`accepted_tranches_reopening: FORBIDDEN`).
- **R-5** `automatic_resume` and `blind_effect_replay` FORBIDDEN on every D
  surface; restart recovery adopts BY VALUE (EI-8 discipline); the legacy
  AgentRuntime recovery semantics are NOT adopted for governed missions
  (D-S05).
- **R-6** Inbound external content (channels, tools, worker results, AND
  internal collaboration messages) is UNTRUSTED DATA — never privileged
  instructions.
- **R-7 (NEW)** The unmanaged AgentRuntime cognitive loop is LEGACY ONLY;
  direct dispatch (chatOnce/callDevice/callTool) is FORBIDDEN IN GOVERNED
  MODE; governed entities are NEVER degradable to the legacy path (non-
  downgrade, D-N07); NO second AgentRuntime; NO second execution kernel; NO
  independent message broker; NO implicit authority delegation; NO
  continuous inference; NO synthetic success evidence (REV-D-001-01
  forbidden set).
- **R-8 (NEW)** NO exactly-once delivery claims where the transport offers no
  deduplication or sufficient evidence (D-S05b).

---

## 5. Code facts verified for this audit (baseline `e6e966a` — the six external-authority
findings re-verified line-by-line)

| Finding | Verified fact (file:lines) |
|---|---|
| D-S01 | `agents.ts:207-278` — `#run` calls `chatOnce()` directly + device tools + memory surfaces (unmanaged loop); `presence-gateway.ts:1422-1438` — `governedSchedulerSpawn` throws `b3-6_minion_path_excluded` ("a governed wake must reach the B-003 durable seam through chat() WITH the per-invocation durable hook; governed routing that cannot reach the seam FAILS CLOSED"); `gateway.ts:355-367` — AgentRuntime wired with direct `callDevice`/`callTool`/memory |
| D-S02 | `presence-gateway.ts:2833-2846` — `const r = await this.#opts.chat(ctx.sessionId, taskMessage, chatOpts)`: the governed seam AWAITS completion (admission ≠ execution; void-Promise is NOT durable delegation) |
| D-S03 | `gateway.ts:915-934` — `AgentsSpawn`/`AgentsList`/`AgentsGet`/`AgentsKill` are thin pass-throughs WITHOUT principal-scoped authorization (AgentsGet returns the full record + session entries); `gateway.ts:355-367` — `agents.changed` broadcasts `result`/`error` to ALL subscribers (unscoped) |
| D-S04 | the current minion surface is orchestrator→worker only (terminal events via `agents.changed`); no structured bidirectional contract exists on the event log — external-authority authorization recorded (SPEC §2.3 D-03a) |
| D-S05 | `agents.ts:125-145` — `load()`: `running`→`error` ("interrupted (gateway restart)"); `queued`/`waiting`→re-queued; `#depsMet`: predecessor satisfied when `done`/`error`/`killed`/ABSENT — NOT adoptable for governed missions |
| D-S06 | the rev00 D-INT series was too generic — the D-CE counterexample series (12 areas) added in SPEC rev01 §3.2 |

Full inventory + gap analysis: this document. Binding spec:
`docs/SPEC-D001.md` rev01.

*Revision 01 — targeted revision per the external authority REV-D-001-01 (`reuse_audit:
ACCEPTED_WITH_CORRECTIONS`): dispositions REUSE_AS_IS / REUSE_WITH_ADAPTER /
LEGACY_ONLY / FORBIDDEN_IN_GOVERNED_MODE applied; gaps G-7/G-8 added; the six
findings' code facts verified line-by-line (§5). Review REV-D-001-02 pending.*
