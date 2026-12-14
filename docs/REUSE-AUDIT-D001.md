# REUSE AUDIT — Tranche D (Persistent Main Brain "Ordis") — REVISION 00

**Companion of:** `docs/SPEC-D001.md` rev00 — GPT gate REV-C-001-12: "Prima di
implementare, produrre un audit di riuso delle componenti esistenti e la
specifica SPEC-D001 rev00."
**Baseline:** commit `e6e966a` (Tranche A/B/C `ACCEPTED_FROZEN`; full suite
583/579/4 — the 4 environmental failures are documented in the technical
register and are NOT deleted; their resolution belongs to the
production-readiness gate).
**Method:** static inventory of the repository at baseline. Every reuse claim
cites its file. This audit modifies NO code.

---

## 1. Accepted foundations (reuse targets)

### 1.1 Tranche A — Control Kernel & Authority (ACCEPTED FROZEN)

| Component | File(s) | Accepted guarantee | Tranche D reuse role |
|---|---|---|---|
| Authority boundary | `packages/gateway/src/core/authority.ts`; `core/execution-context.ts` | C-N01: validated authorization; fail closed | D-07/D-10: EVERY effect (core-, minion-, channel-driven; delayed approvals; fallback transport) through the SAME validated boundary |
| OI cognitive loop | `packages/gateway/src/chat.ts`; `core/authoritative-context.ts`; `core/deployment.ts`; `core/provider-tokenizer.ts`; `core/token-accounting.ts`; `core/shadow.ts` | A-005: the SAME validated wire sent verbatim; FCL-01: authoritative token reservation + conservative deployment-window fallback | D-02/D-04: core AND minion inference through the same loop + reservation |
| Audit | `packages/gateway/src/audit.ts` | structured audit chain | D-09: every supervision action audited |

### 1.2 Tranche B — Durable Mission Kernel (ACCEPTED FROZEN)

| Component | File(s) | Accepted guarantee | Tranche D reuse role |
|---|---|---|---|
| B-003 mission journal | `packages/core/src/mission-journal.ts` (format **FROZEN**); `core/b003-contracts.ts` | durable per-mission journal; fold-verified attestations | D-02: supervision reads DURABLE state; D-05: continuity |
| Effect coordinator | `core/effect-coordinator.ts` | canonical per-operation identity (`dispatchKey`); canonical verified-effects registry | D-08: dedup of side effects; PO-11 replay protection |
| Atomic durable writes | `core/jsonfile.ts` | tmp + fsync + rename | D-01 identity record; D-03 subscriptions (new durable records, NO new subsystem) |

### 1.3 Tranche C — Presence Runtime (ACCEPTED FROZEN, REV-C-001-12)

| Component | File(s) | Accepted guarantee | Tranche D reuse role |
|---|---|---|---|
| Presence gateway | `packages/gateway/src/presence-gateway.ts` | governed admissions (governedSchedulerChat / governedScheduleRunNow / governedInitiativeEmit / tickOnce / startupRecovery / stopQuiescent); TERMINAL close (FCL-04); pending-work guard; per-inference reservation seam (C-F01) | D-02/D-04: the core admission surface; responsiveness guarantees |
| Objective runtime | `packages/core/src/objective-runtime.ts` | PersistentObjective lifecycle (PO-7); aggregate accounting (PO-5/PO-9, monotonic); contributions; verified-effects registry with canonical correlation (FCL-03); per-mission envelope (BI-10) | D-02: supervision vocabulary (outcomes, verified effects); D-10: ceilings |
| Event log | `packages/core/src/presence-event-log.ts` | durable event identities; dedup gate; TERMINAL close (FCL-04); compaction cycle (EI-14b/c) | D-08: inbound dedup; D-03: durable event delivery |
| Wake ledger | `packages/core/src/presence-wake-ledger.ts` | durable wake lifecycle (EI-7..EI-10) | D-03: bounded wakes on terminal events |
| Frozen contracts | `packages/core/src/presence-contracts.ts` (LEAD-owned) | trust/provenance/identity helpers (`trustForSourceKind`, `derivePresenceEventOrigin`, `derivePresenceEventIdentities`, `intersectPresenceAuthority`, ...) | D-06/D-07: channel source-kind → trust mapping |
| Attention + temporal | `packages/gateway/src/presence-attention-scheduler.ts`; `presence-temporal-scheduler.ts`; `scheduler.ts`; `initiative.ts`; `presence-initiative-bounds.ts` | bounded attention; occurrence identity + delivery states; initiative bounds | D-03/D-04: event-driven wakes; no continuous inference |
| Routing + authority wiring | `packages/gateway/src/presence-routing.ts`; `presence-authority.ts`; `presence-control-plane.ts` | MissionLaunchReservation; AU intersections; dispatch boundary (PO-11) | D-02: delegation through the EXISTING governed launch |

### 1.4 Shipped runtime (pre-A-005 — the Issue #1 "existing foundations")

| Component | File(s) | Verified facts | Tranche D reuse role |
|---|---|---|---|
| Sessions | `packages/core/src/sessions.ts` | `SessionEntry` / `Session` / `SessionsStore`; session kinds **chat/dot/core** stamped + persisted (:152) | D-01: the `core` (Ordis) session kind is the identity anchor |
| Minion runtime | `packages/gateway/src/agents.ts` | `AgentRuntime`: `spawn(task, {title, model, effort, maxTurns, dependsOn})`, `list()`, `get(id)`, `kill(id)`, `activeCount()`; per-worker sessions; dependencies; restart recovery (:100-309) | D-02/D-03: supervised minions with their own sessions/budgets/cancellation |
| Memory | `packages/core/src/memory.ts` | append-only chains; supersede (bi-temporal) | D-01: scoped memory |
| Grants / pairing | `packages/core/src/grants.ts`; `core/pairing.ts` | scoped authorizations; device pairing | D-06: identity linking; D-10: permission resolution |
| Gateway transport | `packages/gateway/src/gateway.ts` | WebSocket JSON-RPC; events `agents.changed`, `sessions.changed`, `chat.stream`, `chat.notify`, `tools.ask`; RPC `agents.spawn`, `AgentsKill`, `chat.send`, `sessions.*` | D-06: the minimal authenticated API; D-09: supervision events |
| Channels today | `voice.ts`; `webui.ts`; `mobile.ts`; `connections.ts`; `overlay.ts`; `tls.ts` | voice in/out; browser GUI; /m page; direct + overlay transports | D-06: adapter precedents |
| Plugin precedent | `plugins/device-local`; `apps/android` | plugin-first capabilities (SYSTEM_DESIGN §1.5) | D-06: channel adapters arrive as PLUGINS |

---

## 2. Issue #1 mapping (user proposal — IN_SCOPE_FOR_DESIGN per REV-C-001-12)

Issue #1 "[USER PROPOSAL] Ordis persistent Main Brain & multichannel agent
supervision" (Emanuele, project owner, 2026-12-09; status PROPOSED /
non-blocking; names and delivery order explicitly NON-binding).

| Issue element | Existing primitive(s) | Gap (D adds — minimal, NO new subsystem) |
|---|---|---|
| Persistent logical core (evolve core/main session; durable conversation state; active objectives; mission links) | SessionsStore kind `core`; objective-runtime; mission journal | G-1: the persistent identity record (assistantId ↔ principal ↔ core session binding) |
| Agent supervision (discover/list; inspect status/progress/scoped results; delegate; follow-up/reprioritize/cancel within explicit permissions; report verified results + uncertainty) | AgentRuntime; presence-routing governed launch; contributions + verified-effects registry; grants/AU ceilings | G-2: the supervision read API (read-only over durable state; mutations ONLY through the governed boundary) |
| Non-blocking orchestration (delegation returns a durable mission reference; core stays responsive; bounded wakes on completion/failure/approvals/scheduled events; persistent subscriptions; outbound delivery state; NO continuous inference) | MissionLaunchReservation; wake ledger; initiative bounds; event log; temporal scheduler | G-3: durable scoped subscriptions (bounded wakes on terminal events) |
| Channel adapters (plugin-first; normalized inbound; outbound replies/notifications; channel capabilities; minimal authenticated API; Telegram suggested first — NON-binding) | plugins/device-local precedent; gateway transport + RPC; auth AuthCtx; grants | G-4: the channel-adapter CONTRACT (types + plugin contract only — actual adapters are Tranche E, PLANNED) |
| Identity and isolation (verified channel identity ↔ OI principals; NEVER infer owner privileges from phone number / chat name / model output; group/public channels must not leak private context; every effect through the same validated boundary) | pairing; grants; `trustForSourceKind` / `derivePresenceEventOrigin`; authority intersection | G-5: the identity-linking record (explicit, verified, scoped) |
| Reliability (durable event/mission IDs; dedup of retried inbound events + side effects where supported; bounded queues; serialized per-conversation mutations; explicit failure/cancellation/timeout states; restart recovery WITHOUT blind replay) | event log dedup gate + identities; journal missionIds; canonical effect registry (PO-11); kernel serialization; wake states; objective lifecycle | G-6: the inbound dedup CONTRACT for retried channel events (reuse the event-log dedup gate; contract-level only) |
| Local-first + model-agnostic (self-hosted; opt-in adapters; shared LLM endpoint with independent contexts/concurrency; no second resident model; no new dependencies before design review) | SYSTEM_DESIGN §1-2; deployment resolution; BI limits | none — constraint carried into D-N01..N06 |

---

## 3. Verified gaps (what Tranche D adds — bounded list)

1. **G-1 Core identity record** — persistent assistantId ↔ principal ↔ core-session binding (jsonfile atomic writes; versioned schema; NO B-003 journal format change).
2. **G-2 Supervision read API** — scoped status/progress/results over durable state (journal, ledger, objectives, contributions), exposed via the existing RPC surface; READ-ONLY; every mutation through the existing governed launch.
3. **G-3 Persistent subscriptions** — authorized, scoped, durable records driving bounded wakes + outbound delivery state on terminal events (event log + wake ledger reuse).
4. **G-4 Channel-adapter contract** — normalized inbound event shape (source kind → frozen trust mapping), outbound scoped/opt-in/auditable, plugin contract. TYPES + CONTRACT ONLY in Tranche D; adapters = Tranche E.
5. **G-5 Identity linking** — verified channel identity ↔ OI principal record (pairing/grants reuse); NEVER privilege inference from channel metadata.
6. **G-6 Inbound dedup contract** — retried channel events deduplicated via the event-log dedup gate (contract-level; reuse).

**No gap requires a new subsystem, a new dependency, or any modification of
an accepted tranche.**

---

## 4. Reuse rules (binding for the D implementation — GPT directives)

- **R-1** `existing_primitives_reuse: REQUIRED` (REV-C-001-12) — every D component cites its reused foundation (tables above).
- **R-2** NO B-003 journal format changes (FROZEN); `presence-contracts.ts` is lead-owned (changes only through the lead).
- **R-3** Opt-in OFF ⇒ behaviour bit-identical to `e6e966a` (`legacy_default: PRESERVE`; `development_only_opt_in: REQUIRED`).
- **R-4** Accepted tranches are NOT reopened without a demonstrated regression (`accepted_tranches_reopening: FORBIDDEN`).
- **R-5** `automatic_resume` and `blind_effect_replay` FORBIDDEN on every D surface; restart recovery adopts BY VALUE (EI-8 discipline).
- **R-6** Inbound external content (channels, tools, worker results) is UNTRUSTED DATA — never privileged instructions.
