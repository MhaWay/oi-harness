# P18 Rework Report — governed WhatsApp identity / authority / durability (REV-G-001-68)

**Tranche:** P18 rework R01–R07 (REV-G-001-68, P18-BC01..BC07).
**Branch:** `p16-governed-integration`. **Baseline:** `5cb080d` (P18-R01, the identity
layer wired into the Gateway ingress + the W21 golden-path integrated chain).
**Status:** EXPERIMENTAL, OFFLINE. The P18 artifacts live under `experiments/whatsapp/`
(the controlled transport double + the identity layer) and the ADDITIVE, GATED governed-stack
files (`gateway.ts`, `p18-ingress-seam.ts`). No production wiring; the bridge is never merged
into the gateway production path; E001 behavior is unchanged. `real_platform_validation:
NOT_PERFORMED` (WA-01).

Companions: `experiments/whatsapp/p18-transport.ts` (the controlled transport double),
`experiments/whatsapp/p18-identity.ts` (the identity layer),
`packages/gateway/src/p18-ingress-seam.ts` (the ingress seam), the witness suites below and
the manifest entries.

---

## 1. Tranche status

| Tranche | Requirement | Status |
|---------|-------------|--------|
| R01 (P18-BC01, P0) | the P18 identity layer wired into the Gateway ingress + the W21 golden-path integrated chain | **DONE** — baseline `5cb080d`; witness `g001-p18-w21-golden-chain` |
| R02 (P18-BC02, P0 BLOCKING) | administrative RPC authority: an authenticated device MUST NOT automatically acquire the right to administer Manu's WhatsApp connection (W22 matrix) | **CLOSED** — commit `0d5afbe`; witness `g001-p18-w22-admin-authority` |
| R03 (P18-BC03, P0 BLOCKING) | durable dedup E001: the E001 durable inbound lifecycle is the authoritative persistent dedup source; the in-process Set remains a local optimization (W23) | **CLOSED** — commit `e07e4e0`; witness `g001-p18-w23-durable-dedup` |
| R04 (P18-BC04, P0 BLOCKING) | outbox + recovery: UNREADABLE ≠ ABSENT; the E001 outbound ledger REUSED as the authoritative durable outbox (W24 fault injection) | **CLOSED** — commit `ca7cd0f`; witness `g001-p18-w24-outbox-recovery` |
| R05 (P18-BC05, P1) | owner binding + echo prevention: ownership scoped to account + trusted connection; fromMe ALONE is NEVER sufficient (W25) | **CLOSED** — commit `121fb80`; witness `g001-p18-w25-owner-binding-echo` |
| R06 (P18-BC06, P1) | interlocutor isolation: two simultaneous interlocutors; the content ACTUALLY sent to the provider is verified (W26) | **CLOSED** — commit `cdff3f1`; witness `g001-p18-w26-interlocutor-isolation` |
| R07 (GO) | full CI serial + concurrent; documentation; consolidated delivery | **CLOSED** — this report |

## 2. The seam pattern (mandatory discipline)

Every experimental component is a FUNCTION OPTION on the Gateway / transport / seam
configuration. The gate is resolved ONCE in the constructor into a private field and read at
exactly one place:

- **ABSENT** ⇒ the production baseline stands byte-identical (no seam composed, no event
  acquired, zero behaviour change).
- **PRESENT** ⇒ additive, reversible, fail-closed.

The governed-stack files (`gateway.ts`, `p18-ingress-seam.ts`) carry ADDITIVE + GATED changes
ONLY. The experimental modules (`p18-transport.ts`, `p18-identity.ts`) are the controlled
double + the identity layer; they are NEVER merged into the gateway production path.

## 3. Frozen contracts (UNCHANGED)

The following files are UNCHANGED since the R01 baseline `5cb080d` (verified by
`git diff 5cb080d..HEAD -- <frozen>` = empty):

- `packages/gateway/src/core/channel-authority-p14.ts`
- `packages/gateway/src/core/p14-runtime-seam.ts`
- `packages/core/src/ordis-contracts.ts`
- `packages/core/src/memory.ts`
- `docs/G001_CONTRACT_V02.md`
- `packages/gateway/src/dashboard-permission-projection.ts`
- `packages/gateway/src/core/authority.ts`
- `packages/gateway/src/p17-admin-store.ts`
- `packages/gateway/src/p17-runtime-seam.ts`
- `packages/gateway/src/p17-administration.ts`

NO second IAM / execution kernel / cognitive runtime / message broker was created. FORBIDDEN
behaviours were NOT introduced: `automatic_resume`, `blind_effect_replay`,
`automatic_legacy_fallback`, `policy_downgrade`, `synthetic_success_evidence`, `new_dependencies`.
The E001 durable lifecycle is REUSED (never a second one); group / public / unknown conversation
kinds remain REFUSED at ingress (E001 FROZEN).

## 4. Witness discipline

Every witness reaches the ACTUAL enforcement boundary with directly-observed counters +
positive/negative controls capable of failing — NEVER vacuous, NEVER a textual reply as proof.
The INDEPENDENT evidence is the durable bytes on disk, the transport / ingress counters, the
EXPLICIT refusal codes, and the captured provider content (the real MemoryStore + SessionsStore +
the controlled provider's captured messageContents / toolResultContents).

## 5. Per-tranche detail

### R02 — Autorità delle RPC amministrative (P0 BLOCKING)

An authenticated device MUST NOT automatically acquire the right to administer Manu's WhatsApp
connection. The entire routing perimeter is verified; the current administrative authority is
explicitly integrated. The W22 matrix (5 identity classes through the ACTUAL HTTP RPCs):
Proprietario autorizzato (Pairing / Disassociazione / QR = Consentito); Dispositivo ordinario
(proiezione autorizzata / Negato / Negato); Interlocutore WhatsApp (Negato ×3); Operatore
revocato (Negato ×3); Non autenticato (Negato ×3). The refusal is verified through the actual
RPCs including the ABSENCE of session / credential changes (the file hashes are FROZEN across
refusals). The QR is exclusively to the authorized operator. Revocation is effective at the next
call. NEITHER authority ⇒ fail-closed.

### R03 — Deduplicazione durevole E001 (P0 BLOCKING)

The E001 durable inbound lifecycle (`InboundLifecycle` over `PresenceEventLog`) is REUSED as the
authoritative persistent dedup source; the in-process Set remains a local optimization. The event
key = transport namespace + account + stable message id + conversation dimensions (two distinct
events with the same local id under different accounts NEVER collide improperly). W23: receive ⇒
first effect ⇒ restart on the same dataDir ⇒ redelivery ⇒ the E001 lifecycle answers a DURABLE
dedup HIT (NO second mission / effect / blind delivery; the Phase-B counters stay FROZEN at
ZERO).

### R04 — Outbox e recovery (P0 BLOCKING)

UNREADABLE ≠ ABSENT. The EXISTING E001 outbound correlation ledger
(`OutboundCorrelationLedger`) is REUSED as the authoritative durable outbox (never a second
ledger). W24 fault-injection windows (each directly observed on the durable bytes + the explicit
refusal codes + the transport counters): absent state ⇒ authorised initialisation; intent
persisted BEFORE the send (the exclusive dispatch claim is durable before the send — E-W05);
send performed before the ack; ack received before persistence / NO delivery confirmation without
evidence; persisted state + restart; corrupt outbox (the affected new deliveries are REFUSED —
`P18-TRANSPORT-OUTBOX-LEDGER-UNREADABLE`; the corrupt bytes are NEVER overwritten — NO silent
zeroing); storage temporarily unavailable (the reservation write FAILS CLOSED — rolled back +
refused). NO duplication of effects.

### R05 — Binding proprietario e prevenzione echo (P1)

Ownership is scoped to the ACCOUNT and to the intended TRUSTED connection: the owner comparison
(`p18-identity.ts`) requires `binding.sender === ownerSender` AND `binding.account === opts.account`
(when PRESENT) + a VERIFIED (complete) binding + the trusted-connection probe (when PRESENT). An
event belonging to a PREVIOUS connection GENERATION is REFUSED (the persisted generation counter
survives disassociate / re-pair; `P18-TRANSPORT-STALE-GENERATION`). Echo prevention:
`classifyProvenance` (the ONE rule — history-sync > identity correlation > content correlation >
ambiguous fromMe > genuine human-written inbound); the fromMe attribute ALONE is NEVER sufficient;
the OI-originated deliveries are correlated and the ambiguous cases are conservatively refused
BEFORE cognitive acquisition.

### R06 — Isolamento interlocutori (P1)

Two simultaneous interlocutors (Manu: personal memory authorized; Luca: shared memory + tools
allowed; Sconosciuto: no privileged acquisition). The REAL MemoryStore + the REAL SessionsStore are
used; the content ACTUALLY sent to the controlled provider (captured messageContents +
toolResultContents — NOT just the admitted decision) is verified. The FROZEN isolation mechanism is
REUSED: the governed memory read is scoped by `memoryScopeKey(binding, namespace)`; a namespace not
authorized by the P17 policy (`readableMemory`) is refused (the second authorization layer). Luca's
message NEVER delivers Manu's personal info (memory / history / tool results / reply).

## 6. CI (R07)

Full CI (the default categories: unit / integration / fault / benchmark / e2e — 232 suites;
the single `live` suite is excluded by default):

- **Serial** (`--concurrency 1`): `{"suites":232,"passed":232,"failed":0,"timeout":0,"error":0}`
  — exit 0.
- **Concurrent** (`--concurrency 4`): `{"suites":232,"passed":232,"failed":0,"timeout":0,
  "error":0}` — exit 0. **The counts MATCH the serial run** (232 = 232; 0 failed = 0 failed).

The one failure observed on the FIRST serial run (W26, `Manu: the tool result REACHES the
provider`) was a WITNESS WAIT RACE — the wait keyed on the first provider request (the
tool-call request) instead of the turn-completion signal (the delivery); under full-CI load the
tool-result request arrived later. Fixed (commit `1f4e5ac`): the wait keys on the DELIVERY (the
ingress delivers AFTER `runGovernedTurn` => `rt.chat` completed => BOTH provider requests are
captured). The fix was stress-tested 5/5 and the full serial CI re-run is 232/232.

## 7. Consolidated delivery

- **Manifest:** `scripts/g001-test-manifest.json` — 233 suites (the P18 witnesses W22–W26
  registered; categories + portPolicy in the runner's valid vocabulary; round-trip BYTE-EXACT,
  no trailing newline, no dup ids).
- **Commits (each tranche, separate):** R01 `5cb080d` · R02 `0d5afbe` · R03 `e07e4e0` ·
  R04 `ca7cd0f` · R05 `121fb80` · R06 `cdff3f1` · R06 wait-race fix `1f4e5ac` · R07 (this
  report).
- **Forbidden-word scan:** 0 occurrences in the added lines of the P18 delta (the pre-existing
  historical occurrences in `gateway.ts` are unrelated code comments).
- **Frozen files:** UNCHANGED since R01 (verified).
