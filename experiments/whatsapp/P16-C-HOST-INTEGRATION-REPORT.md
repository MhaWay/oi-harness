# P16-C Host Integration Report — WhatsApp QR bridge HOST integration (gates G1–G5)

**Tranche:** P16-C (closes the frozen P15-C host contract, HC-01..HC-06).
**Branch:** `p16-governed-integration`. **Baseline:** `caf538d` (the governed stack
P15-A/B + P16-A/B merged with the P15-C WhatsApp artifacts).
**Status:** EXPERIMENTAL, OFFLINE. The bridge remains an experimental draft under
`experiments/whatsapp/`; this tranche adds the HOST integration + witnesses ONLY.

Companions: `experiments/whatsapp/HOST-CONTRACT.md` (the contract being closed),
`experiments/whatsapp/RECONCILIATION.md` (the bridge↔frozen-vocabulary mapping),
`experiments/whatsapp/host-lifecycle.ts` (G1 host lifecycle),
`experiments/whatsapp/host-adapter.ts` (G2 turn binding),
`experiments/whatsapp/test-rig.ts` (the shared REAL-Gateway rig),
the three witness suites (G1 / G2+G3 / G4) and the manifest entries below.

---

## 1. Gate status

| Gate | Requirement | Status |
|------|-------------|--------|
| G1 (HC-01) | host lifecycle: protected key store, serialized creds, silent logger, LOCAL-only QR, explicit stop codes, bounded reconnect + logout + key deletion + socket teardown, account pinned BEFORE pairing | **CLOSED** — witness suite `g001-p16-c-host-lifecycle` (6/6, P16C-L0..L5) |
| G2 (HC-02) | host-verified bindings + session projection wired into the turn host (per-event `bindingFor` through the P16-A gate) | **CLOSED** — `experiments/whatsapp/host-adapter.ts` + witnesses P16C-G0..G1 |
| G3 (HC-03) | end-to-end deny-by-default witnesses on a REAL Gateway (dynamic port; scripted provider double) | **CLOSED** — witnesses P16C-G2..G8 (every refusal: ZERO session creation, ZERO store mutation, presence-guarded) |
| G4 (HC-05) | durability / ordering / audit witnesses, DEDICATED account | **CLOSED** — witness suite `g001-p16-c-durability` (4/4, P16C-D0..D3) |
| G5 (HC-06) | separate report delivered; production-disabled decision re-confirmed | **CLOSED** — this report |
| G6 | contract review of this tranche's documents | **PENDING — lead-owned** (not implemented here) |

## 2. Controlled-transport scope (HC-01.1 / HC-08)

- **`real_platform_validation: NOT_PERFORMED` (WA-01).** No test or CI run executes
  `connect()`; the dynamic `import('@whiskeysockets/baileys')` inside `connect()` is
  import-checked only. The client library is NOT a workspace dependency and is NOT
  installed. Every lifecycle witness runs against a CONTROLLED TRANSPORT DOUBLE
  (synthetic socket events via `node:events` EventEmitter; no network).
- **NO new dependencies** were introduced by this tranche.
- `bridge.mjs` and `bridge.test.mjs` are PRESERVED byte-identically (the contract
  requires it); `session-projection.ts` / `session-projection.test.ts` are used
  READ-ONLY. `bridge.test.mjs` still passes 5/5 and
  `--suite g001-p15-c-session-projection` still passes 6/6 (verified).

## 3. The turn-dispatch path (NO second cognitive runtime)

The host adapter dispatches a turn through the EXISTING governed composition —
REUSE, never fork:

1. `host-adapter.ts` builds the host-verified `ChannelBinding` per inbound event
   (identity from HOST-VERIFIED transport metadata ONLY; `isGroup` an EXPLICIT
   host-verified boolean, NEVER inferred from JID shape) and projects it through the
   FROZEN `projectBridgeSession` (fail-closed on any projection error).
2. Private-only host ingress (WA-07/E-N05; WA-02/E-CE06): group / public / unknown
   conversation kinds are REFUSED at the host ingress with explicit structured
   refusal codes (`P16C-HOST-KIND-*`).
3. The turn is dispatched through the REAL authenticated `chat.send` governed RPC
   (`gateway.ts` `Methods.ChatSend`, ~line 2691) on a REAL Gateway instance
   (dynamic port). The P16-A gate
   (`GatewayConfig.p16GovernedConversationScoping`) is ENABLED with `bindingFor`
   supplied by the host adapter as the per-event binding source.
4. The RPC rides `Gateway.#resolveGovernedPrincipalContext` (gateway.ts ~line 1950 —
   the ONE gated resolution point: mandatory reservation, conversation-kind
   consistency, revoked scope TERMINAL) and
   `Gateway.#runGovernedConversationalTurn` (gateway.ts ~line 2032 — the ONE shared
   governed composition the channel governedTurn hooks at ~line 3734 / ~line 3977
   ride): host-side principal session resolution through the REUSED P15-B scoped
   resolver, the EXISTING interactive slot scheduling, the SHARED aggregate
   accounting, per-session serialization, then the REAL `ChatRuntime.chat`.
5. BOTH dispatch gates remain required (HC-03, never relaxed): the bridge's `canUse`
   grants gate (deny-by-default: no `tool:` rows => every `canUse` refuses; the host
   adapter's `grantGate` re-checks it at dispatch) AND the gateway AUTH-06 live
   dispatch gate (the grants store + dispatch gate — untouched by this tranche).

The requested principal on this path is the runtime-authenticated host principal
("admin" — the admin token context); the frozen `PrincipalAssociation` vocabulary
explicitly associates it with the channel-derived principal (the P16-A reservation
pattern). A mismatch REFUSES (witness P16C-G6). NO second cognitive runtime,
execution kernel, message broker or second IAM was built.

## 4. Witness matrix

### Suite `g001-p16-c-host-lifecycle` (G1; category unit; 6 witnesses)
| ID | Proves |
|----|--------|
| P16C-L0 | account pinned BEFORE pairing; key store 0o700 dir / 0o600 file; corrupt keys REFUSE; logout deletes keys |
| P16C-L1 | `saveCreds` serialized (one concurrent write at a time; order preserved) — the bridge creds path rides the serialized host writer |
| P16C-L2 | logger SILENT w.r.t. credentials + QR payloads; `showQR` synchronous, LOCAL-only, cleared on null, never persisted/logged |
| P16C-L3 | `onError` explicit stop codes (`whatsapp_bridge_stopped`; silent failure forbidden); `detach()` removes listeners ONLY — NOT a teardown |
| P16C-L4 | bounded reconnect (budget exhaustion is an EXPLICIT terminal code); logout deletes keys AND ends the socket; a logged-out host never reconnects |
| P16C-L5 | seam-less control: with the host components UNUSED the bridge semantics are unchanged (additive layer inert) |

### Suite `g001-p16-c-turn-binding` (G2+G3; category e2e; 9 witnesses; REAL Gateway, dynamic port, named provider double)
| ID | Proves |
|----|--------|
| P16C-G0 | gate ABSENT => byte-identical per-principal baseline (host adapter UNUSED; NO scoped record); gate PRESENT + binding source ABSENT => REFUSES |
| P16C-G1 | the host-verified dispatch ADMITS: conversation-scoped session derived (frozen scope key); the ACTUAL provider payload carries the message; the scoped record exists |
| P16C-G2 | unknown sender REFUSED (host identity gate + frozen projection refusal incl. separator injection) — ZERO session creation, ZERO store mutation |
| P16C-G3 | group kind REFUSED at host ingress (private-only; WA-07/E-N05; WA-02/E-CE06) |
| P16C-G4 | public / unknown kind REFUSED; kind/isGroup inconsistency REFUSED; non-boolean `isGroup` REFUSED (never inferred from JID shape) |
| P16C-G5 | absent binding source REFUSED (unarmed per-event source => UNRESOLVABLE) |
| P16C-G6 | requested principal != derivePrincipal(binding) REFUSED (the P16-A mandatory reservation; no association) |
| P16C-G7 | revoked binding TERMINAL (never silently re-bound; the revoked record is RETAINED) |
| P16C-G8 | BOTH dispatch gates: deny-by-default (no rows => ZERO provider requests); with explicit rows the full bridge -> host -> gateway path dispatches; sanitized audit carries NO raw content; audit seq ordered |

### Suite `g001-p16-c-durability` (G4; category e2e; 4 witnesses; DEDICATED account)
| ID | Proves |
|----|--------|
| P16C-D0 | durable replay protection + ordering across a restart: retransmission is a dedup HIT (no second turn/notification); recovery rides the SAME idempotent ingest path; sweep in seq order |
| P16C-D1 | crash mid-turn stays `turn_started` (durable) => recovery `explicit_uncertainty_no_replay` (mayProcess false); the started claim is NEVER blind-replayed |
| P16C-D2 | clean restart re-processes ONLY through the caller's explicit decision + the SAME idempotent ingest path (auto-resume forbidden) |
| P16C-D3 | live grant revocation stops an in-flight turn's tools + reply (bridge finally-scope close; canUse flips LIVE mid-turn) and is reflected host-side (sanitized audit); the NEXT event is refused deny-by-default |

The lifecycle witnesses (D0-D2) ride the REAL exported `InboundLifecycle` +
`PresenceEventLog` (production modules, READ-ONLY use; the governed turn seam is a
DISCLOSED spy — the cognitive path itself is witnessed on the REAL Gateway in the
G2/G3 suite and D3). D3 rides the REAL bridge + REAL host adapter + REAL Gateway
(the ONLY double is the NAMED provider HTTP double with a response delay).

## 5. Production-disabled / no-auto-merge decision — RE-CONFIRMED

- The bridge is NEVER wired into `gateway.ts` or any production startup path; it
  stays under `experiments/whatsapp/` (no auto-merge). This tranche modifies NO
  production file: the new files are `experiments/whatsapp/host-lifecycle.ts`,
  `host-adapter.ts`, `test-rig.ts`, the three witness suites and this report, plus
  the `scripts/g001-test-manifest.json` entries (manifest classification only).
- E001 (CONTRACT-FREEZE-E001 official-API vertical) behavior is UNCHANGED; the QR
  bridge is NOT presented as E001 group support.
- The production baseline is byte-identical with this work UNUSED (the host adapter
  is purely additive under `experiments/`; witness P16C-G0 pins the gate-ABSENT
  baseline on the REAL Gateway).
- QR pairing, whitelist enforcement and outstanding gateway work remain reported
  SEPARATELY in the next OI review; **production stays disabled pending review.**

## 6. Test classification (manifest discipline)

| Suite id | Path | Category |
|----------|------|----------|
| `g001-p16-c-host-lifecycle` | `experiments/whatsapp/g001-p16-c-host-lifecycle.test.ts` | unit |
| `g001-p16-c-turn-binding` | `experiments/whatsapp/g001-p16-c-turn-binding.test.ts` | e2e |
| `g001-p16-c-durability` | `experiments/whatsapp/g001-p16-c-durability.test.ts` | e2e |

All three are classified in `scripts/g001-test-manifest.json` with `"path"` (not
`"file"`), `"isolation":"temp-dir"`, `"portPolicy":"dynamic"`, a category and a
timeout. The manifest round-trips byte-exact (Python `json.dumps(obj, indent=2,
ensure_ascii=False)`, NO trailing newline; `dumped == raw`; suite count 196 -> 199).
