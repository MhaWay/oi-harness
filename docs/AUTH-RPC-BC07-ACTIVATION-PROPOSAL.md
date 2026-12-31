# AUTH-RPC-BC07 — Effective activation proposal (REV-AUTH-RPC-001-02)

STATUS: PROPOSAL ONLY. No production default was changed by this rework.
The decision belongs to the reviewer; nothing below is implemented unless
and until it is authorized.

## Current state (unchanged by this rework)

- The use-time device authorization seam (`GatewayConfig.deviceAuthzAtUse`)
  is OPT-IN: a FUNCTION option on the constructor configuration; ONLY the
  EXACT boolean `true` admits a request. Absent => the baseline admission
  stands byte-identical (no use-time check is performed at all).
- `createDefaultGateway` does NOT force the seam under any composition
  state — the production enablement decision currently belongs to the host
  that wires the option.
- The BC02 invalidation (connection close + queued-delivery drop + the
  BC05 complete client-socket sweep) runs ONLY while the seam is PRESENT.
- The BC04 centralization (`resolveEffectiveRpcScope`) is behavior-
  preserving: the standalone wiring (no host-wired scope resolution) keeps
  the EXACT baseline scope vocabulary; the conditional gates (Ordis read
  surface / whatsapp transport gate) are preserved; `SCOPE_FOR_METHOD` is
  NOT modified.

## The four composition tiers (the proposal)

### Tier 1 — Historical frozen baseline (reproducible)

- WHO: any isolated/historical composition — `new Gateway` constructed
  DIRECTLY (never through `createDefaultGateway`), replay rigs, frozen
  benchmark pins.
- BEHAVIOR: the seam ABSENT => byte-identical baseline: revocation is
  effective at the handshake and at the durable record; an already-open
  connection keeps being served until it closes (the documented defect is
  preserved ONLY in this tier).
- REPRODUCIBILITY GUARANTEE: this tier is anchored to the frozen commit
  (the base of the rework branch). No future change may alter its bytes;
  any regression in this tier is a BREAKING change and must be refused.

### Tier 2 — Distributed Alpha kit (unchanged)

- WHO: the packaged Alpha distribution (the kit built by
  `scripts/package-alpha.mjs` for the Alpha drill).
- BEHAVIOR: UNCHANGED by this proposal. The kit keeps whatever composition
  it already ships (the seam is wired by the kit's own composition only if
  the kit opts in; the rework does NOT force it). The kit is a DISTRIBUTION
  ARTIFACT: its content is invariant across test-only changes; an activation
  change would require an explicit kit rebuild + a new frozen digest — that
  is a separate authorization, not a side effect of this rework.

### Tier 3 — New personal composition (effective revocation OBLIGATORY)

- WHO: the NEW personal/governed composition — the production composition
  built through `createDefaultGateway` under the governed state (the SAME
  operational decision as the CLI `--governed` / the launcher
  `oi.sh --governed`).
- PROPOSED BEHAVIOR: the seam becomes OBLIGATORY — `createDefaultGateway`
  wires `pairingAuthzAtUseResolver` through the BC04 centralization
  (`effectiveRpcScopeForDevice`) and applies it AFTER the caller options
  (the ISO-BC08 / P1-BC01 pattern): a caller can NEVER disable it under
  the governed composition. The revocation is then EFFECTIVE on the live
  surface (the BC01 gate + the BC02/BC05 invalidation) by construction.
- WHY OBLIGATORY HERE: the personal composition is the surface where a
  device is paired to a real user; "revoked but still served on an open
  connection" is unacceptable there. The administrative credential NEVER
  rides the gate (the discipline is unchanged); the governed typed-
  authority layer (F-CE-17) stands as an ADDITIONAL defense, never a
  replacement.
- REVERSIBILITY: the wiring is a FUNCTION option — reversible by removing
  it; the tier boundary (Tier 1/2 untouched) bounds the blast radius.

### Tier 4 — Future ordinary distribution (active protection by default)

- WHO: the future ordinary (non-Alpha) distribution.
- PROPOSED BEHAVIOR: active protection BY DEFAULT — the seam is composed
  by default in every composition that reaches the production factory,
  with an EXPLICIT, audited opt-out recorded in the persisted configuration
  (the opt-out is itself an administrative act: audited, versioned, and
  displayed in the device/pairing view). The default flips ONLY after the
  reviewer revision + a migration note for installs that persist the
  opt-out.
- PRECONDITION (hard): Tier 1 reproducibility is preserved (historical
  compositions keep their bytes); the Alpha kit (Tier 2) is NOT re-cut by
  this default (separate authorization).

## Activation-policy clarification (REV-AUTH-RPC-001-04 §4)

The activation decision DISTINGUISHES DEPLOYMENT COMPATIBILITY from the
MANDATORY PERSONAL SECURITY GUARANTEE. This clarification REFINES the
activation CONTRACT (what a composition may CLAIM while effective
revocation is not active); the four tiers above are UNCHANGED and NO
production default changes (this document stays PROPOSAL ONLY):

- NON-ADVERTISING RULE: an installation with EFFECTIVE REVOCATION
  DISABLED (the use-time seam ABSENT, or the Tier-4 opt-out recorded)
  must NOT advertise itself as a fully governed personal installation.
  Any self-description or attestation that presents such an installation
  as fully governed is REFUSED: the claim is part of the activation
  contract, never a cosmetic detail.
- EXPLICIT DEGRADED CONFIGURATION STATE: an administrative opt-out, if
  retained for development or compatibility, must produce an EXPLICIT
  degraded state — the opt-out is recorded in the persisted configuration
  (an administrative act: audited + versioned) AND every governed surface
  that reports the installation's activation state displays the degraded
  state. The degraded state is NEVER smoothed into a fully-governed
  appearance; the degradation is visible to the operator at every reading
  of the activation state.
- The guarantee itself stays non-negotiable where it is mandatory
  (Tier 3): there, effective revocation is OBLIGATORY by construction —
  the clarification above governs ONLY compositions that do NOT carry it.

## What is NOT proposed (explicit negatives)

- NO change to `SCOPE_FOR_METHOD` (the fail-closed "*" for unmapped
  methods stands).
- NO change to the handler-level administrative controls
  (`#p18AdministrativeAuthority` stays the enforcement boundary).
- NO change to the governed typed-authority layer (`#governedRequiredScope`
  keeps its own resolution — a distinct layer).
- NO automatic re-enable of a revoked device under any tier.
- NO production default change before the reviewer revision (this document
  IS the proposal; the code stands as shipped by this rework: seam opt-in).

## BC06 coordination note (disclosed narrowing)

With the governed event router composed (EVENT-001 ON), the
`device.revoked` observation is classified ADMINISTRATIVE: it reaches the
administrative authority ONLY (the minimal `{ deviceId }` projection).
When the router is ABSENT (EVENT OFF) there is NO authorized distribution
mechanism: the external revocation notification is SUPPRESSED entirely
(AUTH-RPC-BC08, REV-AUTH-RPC-001-03 §4) — the revocation stays EFFECTIVE
over the internal surface (the revoked device's connections are closed +
the audit stands) with NO global disclosure of device identifiers; the
historical AR-10 global legacy loop is NOT a compatibility obligation for
an event introduced by the AUTH-RPC seam. This is witnessed in the matrix
(g001-auth-rpc-rework BC06-W1..W4). No new metadata disclosure is
introduced in any cell of the 2x2 (AUTH-RPC ON/OFF x EVENT ON/OFF).
