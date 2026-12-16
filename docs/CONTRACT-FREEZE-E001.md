# CONTRACT-FREEZE-E001 — Tranche E Operational Contract Freeze — REVISION 01

**Tranche:** E — Multichannel Integration. **Baseline:** commit `d80f0c8` (Tranche D
`ACCEPTED_FROZEN`). **Companions:** `docs/SPEC-E001.md` rev02, `docs/REUSE-AUDIT-E001.md`
rev02. **Review gate:** the Tranche E contract-freeze review.

**Purpose.** The Tranche E architecture and specification are accepted; the FROZEN Tranche D
contracts (`ChannelIdentityBinding` §10, `ChannelAdapterContract` §11,
`ordis-channels.ts` stores/gates) are REUSED UNCHANGED. This freeze fixes the OPERATIONAL
wiring that Tranche E ADDS (additive seams), so the implementation has a single authoritative
contract to honour. `implementation: BLOCKED_PENDING_CONTRACT_FREEZE` — this document IS the
freeze. It modifies NO code and changes NO frozen contract shape.

**Global prohibitions (FROZEN).** `independent_message_broker: FORBIDDEN`;
`second_identity_model: FORBIDDEN`; `second_cognitive_runtime: FORBIDDEN`;
`implicit_authority_expansion: FORBIDDEN`; `automatic_resume: FORBIDDEN`;
`blind_effect_replay: FORBIDDEN`; `synthetic_success_evidence: FORBIDDEN`;
`frozen_contract_shapes: PRESERVE`; `additive_integration_seams: AUTHORIZED`;
`development_only_opt_in: REQUIRED`; `legacy_default: PRESERVE`; `production_cutover:
BLOCKED`.

---

## 1. Adapter operational interface (E-N06) — FROZEN

An adapter is a PLUGIN (precedent `plugins/device-local`) that implements the frozen
`ChannelAdapterContract` AND exposes the following operational surface. `validateAdapterLoad()`
is a NECESSARY gate, NOT the only activation condition; the declared contract confers NO
privileges by itself.

```ts
// FROZEN operational surface of a Tranche E channel adapter (additive; the frozen
// ChannelAdapterContract §11 is NOT re-shaped).
interface ChannelAdapterRuntime {
  readonly adapterId: string;            // namespaced per platform + instance (E-N01)
  readonly channelKind: string;          // EXPLICIT; must map onto FROZEN_SOURCE_KINDS
  readonly supportedChannelKinds: readonly string[]; // allowlist; UNKNOWN kinds REFUSED (E-N02)
  start(): Promise<void>;                // lifecycle integrated into the Gateway
  stop(): Promise<void>;                 // terminal; conserves ownership (E-CE12)
  receive(onInbound: (e: NormalizedChannelInbound) => void): void; // verifiable origin + dedup
  send(out: ChannelOutbound): Promise<DeliveryResult>;             // authorized destination + correlation
  capabilities(): readonly string[];     // host-side ALLOWLIST (not self-declared privilege)
  health(): AdapterHealth;               // observable state; explicit errors (no silent failure)
  // backpressure: bounded queue + bounded waits (NO unbounded buffer)
  // recovery: explicit uncertainty; NEVER a blind resend (E-N04/E-CE09)
}
```

- **Credentials** are protected configuration: NEVER present in logs and NEVER in the
  cognitive context (E-N06; E-CE14: an absent/invalid credential ⇒ NO false activation).
- **Activation** requires: a passing `validateAdapterLoad` AND the host-side capability
  allowlist AND a valid `ownerOptIn` proof (structural `ownerOptIn: true` is NOT by itself
  proof of owner activation — E-N01/E-CE13).

## 2. Identity binding verification + namespacing (E-N01) — FROZEN

The binding key is NAMESPACED per platform AND per adapter instance:

```ts
// FROZEN binding key shape (additive namespacing over the frozen channelId).
type BindingKey = {
  platform: string;        // e.g. "telegram" | "whatsapp" | "webui-api"
  adapterInstanceId: string;// the specific authorized integration instance
  externalId: string;       // the platform-supplied identifier (UNTRUSTED as identity)
};
// The five identities are DISTINCT and never conflated:
//   adapter instance | external sender | conversation | OI principal | assistant identity
```

- A binding reaches `verified` ONLY through an EFFECTIVE host-side verification (a one-time
  pairing bound to an already-authenticated principal). A channel-supplied claim can NEVER
  produce `verified` (frozen `verificationSource` ∈ `pairing|grants|host`).
- The same `externalId` on two platforms/adapter instances MUST NOT collide (E-CE02).
- Revocation is terminal and durably represented (`revokedAt` + `revokedBy`); a revoked
  binding is NEVER re-verified; a binding revoked after receipt but before execution refuses
  (E-CE03).

## 3. Unified governed ingress seam (E-N03) — FROZEN

Adapters NEVER invoke `ChatRuntime.chat()` directly. They traverse the EXISTING governed
ingress (`chat.send governed:true`, host-side principal session resolution) through a SHARED
INTERNAL SEAM that maintains, in order:

1. authenticated principal + CURRENT binding (re-checked at execution — E-CE03);
2. context resolution + scoped acquisition (`scopedSurfacesForBinding`);
3. scheduling + aggregate accounting (the D-001 token/mission/inference reservations);
4. current authority + effect durability (the validated authority boundary; audit);
5. quiescence + non-downgrade.

Requests from different channels to the SAME cognitive context share ONE serialization
discipline for conversation mutations. Authority is determined by the RUNTIME, never by
message content; `payload.untrusted: true` is necessary but NOT sufficient.

## 4. Durable inbound lifecycle (E-N04) — FROZEN states

The inbound lifecycle REUSES the existing event log + wake ledger + admission (NO new
autonomous runtime state machine). FROZEN states (names are normative in spirit; the
implementation binds them to the EXISTING primitives):

```
authenticated event
  -> persisted & deduplicated event        (event-log dedup gate; retransmission => NO 2nd mission)
  -> reserved processing                    (an admission/reservation slot; bounded)
  -> governed cognitive turn                (the unified governed ingress, §3)
  -> correlated & persisted response        (NotificationDelivery, §5)
  -> observed delivery | indeterminate delivery   (explicit; NEVER a blind resend)
```

- A persisted-but-unprocessed event is DISTINGUISHABLE from an indeterminate-processing
  event (E-CE08).
- After an interruption: conservative recovery ONLY; NO automatic mission resume; NO blind
  effect replay (E-CE08/E-CE09/E-CE12).

## 5. Reply & notification delivery correlation (E-N05) — FROZEN

An ADDITIVE outbound adapter reuses the accepted persistence/correlation/delivery primitives
WITHOUT altering the Tranche D subscription semantics. NO synthetic `missionId` /
`subscriptionId`. FROZEN authoritative correlation per outbound kind:

| Outbound kind | Authoritative correlation |
|---|---|
| conversational reply | the inbound event + the runtime-verified destination |
| supervision result | the authenticated request + the scoped subject |
| mission notification | subscription + mission + authoritative event |
| cancellation | the authorized request + the effective outcome |
| delivery retry | the original delivery identity + available evidence |

- The reply destination is RUNTIME-determined (NEVER model-chosen); an unauthorized
  destination change ⇒ NO delivery (E-CE10).
- Moving to another channel does NOT implicitly transfer previous subscriptions.

## 6. Channel scoping + strategy (E-N02 / §8) — FROZEN

- **WebUI / API** = REFERENCE CHANNEL (the existing governed ingress; the cross-channel
  continuity reference).
- **Telegram** = FIRST OPERATIONAL ADAPTER: verified PRIVATE conversations first, with
  pairing, reply, supervision, cancellation, notifications. Groups / public channels are
  REFUSED INTEGRALLY until a truly isolated shared context exists (`conservative_refusal:
  AUTHORIZED`; `private_context_access: FORBIDDEN`).
- **WhatsApp** = OFFICIAL INTEGRATION ONLY: the official integration, prerequisites and
  credential availability are evaluated; unsupported workarounds FORBIDDEN; unavailable
  prerequisites are DECLARED, never simulated.
- `channelKind` is classified EXPLICITLY per adapter; UNKNOWN kinds are REFUSED (never
  defaulted to private — E-CE06). A group/public channel gets the conversation surface ONLY.

## 7. Mandatory acceptance criteria (binding)

The implementation is ACCEPTED only against the mandatory counterexamples E-CE01..E-CE14 and
the central witness E-INT-W1 (specified in `docs/SPEC-E001.md` §10). `real_runtime_witness:
REQUIRED`; `independent_validation: REQUIRED`; `bypass_hunting: REQUIRED`; `transport_doubles:
DISCLOSE` (a controlled-transport test is NEVER presented as real-platform validation);
`environmental_comparison` / `excluded_test_files_manifest` / `flaky_test_history`: PRESERVE.

## 8. What this freeze does NOT fix

- The WhatsApp concrete integration (deferred; SAME contract, no Main Brain specialization).
- Internal implementation details of the additive seams (the seams honour THIS freeze; their
  internals are implementation freedom within the prohibitions above).
- Any frozen Tranche D contract shape (REUSED UNCHANGED) and any frozen finding (NOT reopened).

**This freeze is the authoritative operational contract for Tranche E. The implementation
proceeds ONLY within it: REUSE the frozen foundation; ADD the additive seams above; honour
the global prohibitions; validate against E-CE01..E-CE14 + E-INT-W1.**