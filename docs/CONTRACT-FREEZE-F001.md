# CONTRACT-FREEZE-F001 — Tranche F Operational Contract Freeze — Version 01

**Tranche:** F — Devices & Ambient Presence. **Baseline:** commit `16ff532` (Tranche E
`ACCEPTED_FROZEN`). **Companions:** `docs/SPEC-F001.md` v01, `docs/REUSE-AUDIT-F001.md`
v01. **Approval gate:** the Tranche F contract-freeze approval.

**Purpose.** The Tranche F architecture and specification are defined in
`docs/SPEC-F001.md`; the FROZEN Tranche C Presence Plane contracts
(`packages/core/src/presence-contracts.ts`) and the FROZEN Tranche D channel foundation
(`packages/core/src/ordis-contracts.ts` §10/§11; `packages/gateway/src/ordis-channels.ts`;
`packages/gateway/src/ordis-pairing.ts`; `packages/gateway/src/ordis-outbound.ts`) are
REUSED UNCHANGED. This freeze fixes the OPERATIONAL wiring that Tranche F ADDS
(additive seams), so the implementation has a single authoritative contract to honour.
`implementation: BLOCKED_PENDING_CONTRACT_FREEZE` — this document IS the freeze. It
modifies NO code and changes NO frozen contract shape.

**Global prohibitions (FROZEN).** `second_cognitive_runtime: FORBIDDEN`;
`implicit_authority: FORBIDDEN`; `second_identity_model: FORBIDDEN`;
`device_side_authority: FORBIDDEN`; `presence_plane_fork: FORBIDDEN`;
`grants_toolbroker_dispatchgate_audit_scheduler_loop_fork: FORBIDDEN`;
`automatic_resume: FORBIDDEN`; `blind_effect_replay: FORBIDDEN`;
`synthetic_success_evidence: FORBIDDEN`; `frozen_contract_shapes: PRESERVE`;
`additive_integration_seams: AUTHORIZED`; `existing_primitives_reuse: REQUIRED`;
`frozen_invariants_preservation: REQUIRED`; `central_authority: REQUIRED`;
`development_only_opt_in: REQUIRED`; `legacy_default: PRESERVE`;
`real_platform_validation: NOT_PERFORMED`; `production_cutover: BLOCKED`.

---

## 1. Device surface operational interface (F-01/F-02) — FROZEN

A device surface is a registration through the EXISTING `registerDevice` seam
(`packages/gateway/src/gateway.ts`; precedent `plugins/device-local/src/index.ts`) bound
to an EXISTING `PairedDevice` record (`packages/core/src/pairing.ts`). The registration
input shape is FROZEN (additive wiring ONLY; the frozen seam is NOT re-shaped):

```ts
// FROZEN operational surface of a Tranche F governed device (additive discipline;
// the existing registerDevice seam and PairingStore are NOT re-shaped).
interface GovernedDeviceSurface {
  readonly deviceId: string;            // host-assigned; NEVER device-chosen authority
  readonly pairingRef: string;          // the PairingStore record id (scopes + secretHash)
  readonly declaredCapabilities: readonly string[]; // NAMED scopes — a SELECTOR, NOT a grant
  readonly health(): DeviceHealth;      // observable state; explicit errors (no silent failure)
  // lifecycle: start/stop integrated into the Gateway; stop is terminal and conserves
  //   ownership (durable revocation pattern, CF-D02);
  // backpressure: bounded queues + bounded waits (NO unbounded buffer);
  // recovery: explicit uncertainty; NEVER a blind resend (F-06).
}
```

- **Identity** binds ONLY through the host-side flow: `PairingStore.createCode` →
  `redeem` (hashed-at-rest secret; bounded attempts; expiry) → `PairedDevice` with
  host-assigned `scopes`. A device-supplied name, id or meta string can NEVER produce or
  upgrade a pairing (F-N01; the E-N01 discipline applied to devices).
- **Activation** requires ALL of: a valid current pairing record AND a passing capability
  check against the host-side authorization map AND the development opt-in. The declared
  capability list confers NO privileges by itself (`declaredCapabilities` is an allowlist
  SELECTOR intersected with grants — F-02).
- **Credentials/secrets**: the device secret is shown once, stored ONLY as sha256
  (`secretHash`), NEVER present in logs, audit records or the cognitive context (F-N03;
  an absent/invalid secret ⇒ NO activation).

## 2. Capability-scope contract (F-02) — FROZEN

Every device capability maps onto the EXISTING authorization map; NO new scope vocabulary
is introduced by this tranche:

```ts
// FROZEN capability resolution for a device action (pure discipline; mirrors the
// existing SCOPE_FOR_METHOD + GrantsStore machinery — nothing is re-shaped).
type CapabilityResolution = {
  method: string;                       // the requested RPC/tool method
  mappedScope: string;                  // SCOPE_FOR_METHOD[method]; unmapped => "*" (fail closed)
  deviceScopes: readonly string[];      // the PairedDevice.scopes assigned at pairing time
  deviceGrants: readonly string[];      // GrantsStore grants for this deviceId
  effective: readonly string[];         // INTERSECTION (AU-5 discipline: mappedScope ∩
                                        //   deviceScopes ∩ deviceGrants ∩ principal policy ∩ remit)
};
// effective empty => REFUSE (conservative refusal of unfunded capability — D-W01 discipline).
```

- The intersection uses the EXISTING `intersectPresenceAuthority` discipline
  (`packages/core/src/presence-contracts.ts`): a grants entry is a permission WITHIN the
  ceiling, never a way to exceed it.
- Revoking a grant (`grants.revoke`, admin scope) shrinks the effective set BEFORE the
  next execution — authority is re-derived at use time, never cached from connection time.

## 3. Ambient-presence reuse contract (F-03) — FROZEN

Device ambient events ride the EXISTING Presence Plane; the contracts below are the
FROZEN Tranche C shapes and are NOT re-shaped:

- **Event**: `PresenceEvent` (`schemaVersion "presence-event-v1"`) with
  `origin.kind = "device"`; trust via the FROZEN `trustForSourceKind` ⇒ `"paired_device"`;
  `origin.deviceId` stamped BY THE RUNTIME from the authenticated pairing context
  (`derivePresenceEventOrigin` / `PresenceEventOriginInput.authDeviceId`) — caller text is
  ignored (EI-1/EI-11). Identities via `derivePresenceEventIdentities`
  (`eventId` / `dedupKey` / `coalescenceKey`); causality via
  `stampPresenceEventCausality` (depth cap `PRESENCE_MAX_CAUSALITY_DEPTH = 8`,
  over-depth DROPPED fail-closed).
- **Ingestion**: the EXISTING `PresenceEventLog` dedup gate (a redelivery with the same
  `dedupKey` is idempotent — no second wake, no second mission); compaction preserves
  `dedupKey` / `eventId` / `missionId` (EI-16).
- **Wake lifecycle**: the FROZEN `WakeState` chain
  (`event_persisted → wake_reserved → evaluation_result → decision_committed →
  launch_reserved → b003_execution → outcome_recorded`) enforced by
  `validateWakeTransition`; the model PROPOSAL (`EvaluationProposalKind`:
  IGNORE / RESCHEDULE / ACT_PROPOSAL) is durably distinguished from the AUTHORIZED
  decision (`AuthorizedDecisionKind`: IGNORE / RESCHEDULE / ACT); ONLY an authorized ACT
  reaches `launch_reserved`; budget rides the EXISTING `ResourceReservation` protocol
  (BI-4..BI-10); fan-out is closed at dispatch (EI-15).
- **Node state**: device/node samples use the EXISTING `NodeStateSample` /
  `NodeStateDimension` vocabulary (availability / reachability / freshness / capacity).
- **Intervention**: an interrupted or uncertain wake produces an EXISTING
  `InterventionRequest` (`InterventionKind`: resume_needed / deadline_reconciliation /
  launch_uncertain; `operatorVisible: true`) — the Presence Plane NEVER auto-acts.

## 4. Identity lifecycle + revocation (F-06) — FROZEN states

The device identity lifecycle REUSES the EXISTING pairing/grant primitives (NO new state
machine). FROZEN states (bound to the EXISTING records; names normative in spirit):

```
pairing_code_issued            (one-time, TTL, bounded attempts)
  -> paired                    (PairedDevice: id + name + kind + scopes + secretHash)
  -> registered                (registerDevice seam; OBSERVABLE — not authority)
  -> revoked                   (TERMINAL: revokedAt durably represented; secret deleted)
```

- `registered` confers NO authority; every governed operation re-derives authority from
  the pairing record + current grants at use time (AU-4..AU-6).
- Revocation is TERMINAL and durably represented (the CF-D02 pattern: state + reference,
  never only a described transition); a revoked device is NEVER re-verified through the
  old secret; a revocation after receipt but before execution refuses (F-CE-09).
- Restart recovery is conservative: reconcile against durable state (journal / ledger /
  objectives / contributions / admission); NEVER blind effect replay; NEVER automatic
  resume (F-CE-10).

## 5. Governed ingress for device-driven work (F-04/F-05) — FROZEN

Device-driven work traverses the UNIFIED governed ingress established in Tranche E
(`CONTRACT-FREEZE-E001.md` §3 — the five ordered steps), re-used AS IS:

1. authenticated principal + CURRENT pairing (re-checked at execution);
2. context resolution + scoped acquisition (device surfaces get ONLY their granted scopes);
3. scheduling + aggregate accounting (the D-001 token/mission/inference reservations);
4. current authority + effect durability (the validated authority boundary; audit);
5. quiescence + non-downgrade.

A device NEVER invokes `ChatRuntime.chat()` directly. A device↔device call traverses the
host `callDevice` seam: named-scope match + non-empty grant intersection + audit; an
absent target device is NEVER substituted (the EI-8(c) substitution prohibition).

## 6. Mandatory acceptance criteria (binding)

The implementation is ACCEPTED only against the mandatory counterexamples
F-CE-01..F-CE-12 and the central witness F-INT-W1 (specified in `docs/SPEC-F001.md` §8).
`real_runtime_witness: REQUIRED`; `independent_validation: REQUIRED`; `bypass_hunting:
REQUIRED`; `transport_doubles: DISCLOSE` (a doubled surface is NEVER presented as
real-device or real-platform validation); `environmental_comparison` /
`excluded_test_files_manifest` / `flaky_test_history`: PRESERVE.

## 7. What this freeze does NOT fix

- Real-device fleet hardening, production cutover and real-platform validation
  (Tranche G; `production_cutover: BLOCKED`).
- Internal implementation details of the additive seams (the seams honour THIS freeze;
  their internals are implementation freedom within the prohibitions above).
- Any frozen Tranche A/B/C/D/E contract shape (REUSED UNCHANGED) and any frozen finding
  (NOT reopened).

**This freeze is the authoritative operational contract for Tranche F. The implementation
proceeds ONLY within it: REUSE the frozen Presence Plane + channel foundation; ADD the
additive device-surface seams above; honour the global prohibitions; validate against
F-CE-01..F-CE-12 + F-INT-W1.**