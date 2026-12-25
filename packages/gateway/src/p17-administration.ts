// ============================================================================
// p17-administration.ts — P17-R01 (REV-G-001-62) — the ADMINISTRATIVE
// SERVICE: proposal validation, preview identity (BC02), effective-authority
// classification (BC03), owner protections (BC04), expiry enforcement (BC05),
// persistence/audit/failure discipline (BC06) and the host-authenticated
// invalidation direction.
//
// BC01 ORDER (implemented in `apply`, in THIS exact sequence, inside ONE
// synchronous boundary):
//   1. operator auth (the runtime-authenticated operator; AUTH-F02 shape —
//      NO implicit owner fallback) ->
//   2. validate the proposal (BC04 owner protections) ->
//   3. acquire the current authoritative state (the store re-read) ->
//   4. verify the preview correspondence (the backend RECOMPUTES the
//      preview identity independently — stale / altered / superseded =>
//      refusal, a NEW evaluation is required) ->
//   5. RE-REVIEW the admin authority (the host-authorized identity set is
//      re-read at apply time — the re-review and the write share the SAME
//      concurrency boundary) ->
//   6. verify the invariants + the expected version (the store CAS) ->
//   7. atomic conditional apply ->
//   8. durable correlated audit (ONE event correlating proposal + preview +
//      version; an audit failure is a VISIBLE anomaly, BC06) ->
//   9. re-read the actual state ->
//   10. invalidate the projections (the host-authenticated invalidation
//       event — the WebUI epoch guard consumes it in R04).
// The operator admin-auth is DISTINCT from AUTH-06 (tool dispatch): the
// dispatch gate (createDispatchGate) is REUSED for the tool dimension of
// the effective-authority classification — it is NEVER replaced by a second
// gate, and the administration surface NEVER dispatches a tool.
//
// P17-R09 (REV-G-001-63, BC10 — P0 BLOCKING): the OPT-IN TOOL AUTHORITY
// COMPOSITION (toolAuthorityComposition). The baseline tool dimension was
// UNBOUND (no principal — AUTH-F02) and could NEVER produce a verified
// positive authorization when the principal was missing. The composition
// uses the authority construction path ALREADY AVAILABLE in the runtime
// (createDispatchGate over the SAME GrantsStore), bound to the
// HOST-VERIFIED identity of the evaluated subject (the interlocutor's
// derivePrincipal over the HOST-SIDE binding): the OPERATOR who administers
// is NEVER the gate principal (NO implicit authority transfer); the
// INTERLOCUTOR who receives the permission carries the host-verified
// identity; the TARGET DEVICE + the EFFECTIVE GRANT (LIVE GrantsStore
// entry, AUTH-06 rechecked at use time) + the CEILING + further governed
// restrictions (the record policy / the concession expiry / the device
// availability / the delegable scope) stay DISTINCT. ABSENT => the
// R01-R08 baseline stands byte-identically.
//
// BC04 (central): a "Proprietario" template can NEVER autonomously attribute
// the host-owner identity or admin privileges. The FIVE distinct entities:
//   - installation owner  = the VERIFIED HOST CONFIG (never assignable here);
//   - admin operator      = the CURRENT admin auth (the runtime ctx);
//   - authorization profile = the EXPLICIT policy record (P17_PROFILES);
//   - interlocutor        = the host-verified binding (derivePrincipal);
//   - alias               = presentation metadata.
// The editor surface (propose/apply) REFUSES: implicit ownership transfer,
// privilege self-elevation, removal of the last admin path, a
// WhatsApp-contact -> admin elevation via a template alone, and any
// capability exceeding the operator's delegable ones.
//
// NO second IAM / execution kernel / cognitive runtime / message broker /
// PairingStore: the service REUSES derivePrincipal + evaluateChannelAction
// (frozen), createDispatchGate (AUTH-06), the existing GrantsStore +
// registry + the P17AdminPolicyStore.
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.
// ============================================================================

import { derivePrincipal, evaluateChannelAction } from "./core/channel-authority-p14.ts";
import type { ChannelActionRequest, ChannelBinding, ChannelDecision, ChannelPolicy, PrincipalAssociation } from "./core/channel-authority-p14.ts";
import { createDispatchGate } from "./core/authority.ts";
import type { DispatchGate } from "./core/authority.ts";
import type { GrantsStore } from "@o-harness/core";
import {
  P17_RESERVED_OWNER_LABEL,
  P17_PROFILES,
  canonicalHash,
  canonicalize,
  P17AdminPolicyStore,
} from "./p17-admin-store.ts";
import type { P17PolicyEntry, P17PolicyDocument, P17Profile } from "./p17-admin-store.ts";

// ============================================================================
// P17-R15 (P17-BC15 — P0 BLOCKING): the DURABLE operator revocation. The
// revocation DECISION is persisted through the EXISTING authoritative
// primitive (the P17AdminPolicyStore CAS — the SAME versioned document the
// administration surface already owns; NO second IAM, NO independent
// parallel registry): a revocation lands as a RESERVED marker record inside
// the authoritative document, so a RESTART on the SAME dataDir re-derives
// the revocation from the DURABLE state — NEVER an implicit re-enablement
// from the base host configuration. The marker is recognized ONLY by the
// reserved id prefix AND the reserved note (a policy record can NEVER
// masquerade as a revocation and a revocation marker is NEVER treated as
// a policy record).
// ============================================================================

/** The reserved id prefix of a durable revocation marker record. */
export const P17_REVOCATION_ID_PREFIX = "p17-revocation:";
/** The reserved note of a durable revocation marker record. */
export const P17_REVOCATION_NOTE = "operator-revocation-durable";

/** Whether an authoritative-store entry is a DURABLE revocation marker
 *  (reserved id prefix AND reserved note — BOTH required; a policy record
 *  NEVER matches and the marker is NEVER a policy record). */
export function isP17RevocationMarker(entry: P17PolicyEntry): boolean {
  return typeof entry.id === "string"
    && entry.id.startsWith(P17_REVOCATION_ID_PREFIX)
    && entry.note === P17_REVOCATION_NOTE;
}

// ============================================================================
// P17-R07 (BC08): the HOST-VERIFIED binding resolution (the RPC
// consultation). The caller-provided binding is a SELECTION into the
// host-verified perimeter — NEVER an authority input.
// ============================================================================

/** The canonical binding key (the perimeter-matching unit): the host-verified
 *  identity fields (channel / account / sender / conversation / isGroup) +
 *  the optional device — the SAME host-verified dimensions the frozen
 *  derivePrincipal consumes. TWO bindings match ONLY when EVERY canonical
 *  field is EQUAL: extra caller fields are NEVER part of the key (they are
 *  NEVER evaluated — the HOST-SIDE object is), and a missing / altered
 *  field NEVER matches. */
function canonicalBindingKey(binding: ChannelBinding): string {
  return JSON.stringify([
    binding.channel,
    binding.account,
    typeof binding.sender === "string" ? binding.sender : "",
    binding.conversation,
    binding.isGroup === true,
    typeof binding.device === "string" ? binding.device : "",
  ]);
}

/** The UNIFORM binding refusal reason (BC08: NO oracle — the refusal is
 *  IDENTICAL for a malformed binding, an UNKNOWN binding and an
 *  OUTSIDE-PERIMETER binding; it NEVER echoes the requested binding and
 *  NEVER reveals whether a THIRD-PARTY policy record exists for it). */
const P17_BINDING_REFUSAL_REASON = "the requested binding is not part of the host-verified binding perimeter (unknown or outside the perimeter — uniform refusal; NO third-party policy information is revealed)";

// ============================================================================
// Refusal vocabulary (explicit — every refusal states WHY)
// ============================================================================

export const P17_REFUSAL_CODES = [
  "operator_unauthenticated",
  "administration_not_authorized",
  // P17-R07 (BC08): the requested binding is NOT part of the host-verified
  // binding perimeter (unknown OR outside the perimeter — ONE UNIFORM
  // refusal; NO oracle, NO third-party policy information revealed).
  "binding_not_host_verified",
  "proposal_invalid",
  "owner_profile_not_assignable",
  "privilege_self_elevation",
  "last_admin_path_removal",
  "contact_elevation_without_policy",
  "capability_exceeds_delegable_scope",
  "preview_stale",
  "preview_altered",
  // P17-R08 (BC09): the preview TEMPORAL VALIDITY — the MAXIMUM PREVIEW
  // DURATION verified by the BACKEND over the AUTHORITATIVE HOST CLOCK
  // (the client can NEVER extend it).
  "preview_expired",
  "preview_not_verifiable",
  "preview_validity_misconfigured",
  "version_conflict",
  "store_corrupt",
  "write_failed",
  "invalidation_reason_unknown",
  // P17-R10 (BC11): the DYNAMIC operator revocation — the revocation
  // target is NOT part of the CURRENT effective host-authorized identity
  // set (UNIFORM refusal for an unknown / foreign / already-revoked
  // target — NO oracle about the base configuration), and the revocation
  // would remove the LAST host-authorized administrative identity (the
  // last-admin protection — PRESERVED: the recovery path stands).
  "revocation_target_unknown",
  "last_admin_operator_removal",
  // P17-R10 (BC11): the dynamic-revocation seam is ABSENT (opt-in) =>
  // the revocation entry is INERT (the R01-R09 baseline stands: the
  // identity set resolves from the host configuration ONLY).
  "revocation_not_enabled",
  // P17-R15 (P17-BC15): the DURABLE revocation state is UNREADABLE /
  // CORRUPT => the service fails closed (NO administration is derived and
  // NO implicit re-enablement from the base host configuration happens).
  "revocation_state_unreadable",
  // P17-R15 (P17-BC15): the EXPLICIT restoration entry — the restoration
  // seam is ABSENT (opt-in) => INERT; and the restoration target is NOT
  // part of the CURRENT durable revocation set (ONE UNIFORM refusal — NO
  // oracle about the base configuration).
  "restoration_not_enabled",
  "restore_target_not_revoked",
] as const;
export type P17RefusalCode = (typeof P17_REFUSAL_CODES)[number];

// ============================================================================
// The proposal (the editor's unit of change)
// ============================================================================

export interface P17Proposal {
  /** The stable record id (host-assigned; NEVER message-derived). */
  readonly target: string;
  /** The canonical principal id (derivePrincipal shape) the record binds. */
  readonly principalId?: string;
  /** The EXPLICIT authorization profile (BC04 vocabulary). */
  readonly profile?: P17Profile;
  /** The proposed explicit policy (absent => the record keeps no policy —
   *  the evaluation fails closed for that principal). */
  readonly policy?: ChannelPolicy;
  /** BC05: temporary-concession expiry (ms epoch). */
  readonly expiresAt?: number;
  /** BC05: subordinate to an approval step (presentation in R01). */
  readonly requiresApproval?: boolean;
  /** Explicit revocation of the record (BC04: revocation is EXPLICIT). */
  readonly revoke?: boolean;
  /** Presentation metadata (NEVER authority). */
  readonly note?: string;
}

// ============================================================================
// The preview identity (BC02)
// ============================================================================

/** The preview identity: a verifiable association of the proposal with the
 *  RELEVANT DEPENDENCIES. The backend RECOMPUTES it independently at apply
 *  time; a stale / altered / superseded preview => a NEW evaluation. */
export interface P17PreviewIdentity {
  /** sha256 over the canonicalized proposal content. */
  readonly proposalHash: string;
  /** sha256 over the operator authority snapshot (operator id + the
   *  host-authorized identity set AT PREVIEW TIME). */
  readonly operatorAuthorityHash: string;
  /** sha256 over the relevant-dependency snapshot: the policy-store
   *  version + content hash, the effective grants, the host-verified
   *  bindings, the principal associations, the device availability, and
   *  the expiration state (the ids of the entries EXPIRED at preview time). */
  readonly dependencyHash: string;
  /** The store version the preview was taken at (the CAS handle). */
  readonly expectedVersion: number;
  /** ms epoch of the preview issuance. */
  readonly issuedAt: number;
}

/** The opaque preview handle the client carries (the recomputation inputs
 *  are NEVER trusted from the client — BC02). */
export interface P17Preview {
  readonly previewId: string;
  readonly identity: P17PreviewIdentity;
}

// ============================================================================
// The effective-authority classification (BC03)
// ============================================================================

/** The FIVE states the preview must DISTINGUISH (NOT just
 *  evaluateChannelAction — that is ONE component):
 *   - granted                     = admitted + available + not expired;
 *   - denied                      = an explicit frozen refusal;
 *   - approval_necessary         = subordinate to an approval step;
 *   - authorized_but_unavailable  = the policy admits but the capability /
 *                                  resource is unavailable (expired
 *                                  concession, offline device);
 *   - not_verifiable               = the policy / binding is absent or the
 *                                  record cannot be verified (fail closed). */
export const P17_EFFECTIVE_STATES = [
  "granted",
  "denied",
  "approval_necessary",
  "authorized_but_unavailable",
  "not_verifiable",
] as const;
export type P17EffectiveState = (typeof P17_EFFECTIVE_STATES)[number];

export interface P17EffectiveAuthorityInput {
  readonly binding: ChannelBinding;
  readonly action: string;
  readonly recipients?: readonly string[];
  readonly device?: string;
  /** The tool dimension for the AUTH-06 live recheck (when the action maps
   *  to a device tool). ABSENT => the tool dimension is skipped (the
   *  channel decision still applies). */
  readonly toolDimension?: { readonly deviceId: string; readonly tool: string };
}

export interface P17EffectiveAuthority {
  readonly state: P17EffectiveState;
  readonly principalId: string;
  /** The frozen denial code (when state === "denied"). */
  readonly denial?: string;
  readonly reason: string;
  /** The frozen channel decision (when one was produced). */
  readonly channelDecision?: ChannelDecision;
  /** P17-R09 (BC10): the tool-authority composition evidence — PRESENT
   *  ONLY when the tool dimension was composed through the opt-in seam.
   *  It carries the DISTINCT entities the composition separates: the
   *  host-verified identity of the evaluated SUBJECT (the interlocutor —
   *  NEVER the operator's identity: the administrator does NOT implicitly
   *  transfer their own authority to the recipient), the target device,
   *  the tool, and whether the effective grant (the LIVE GrantsStore
   *  entry, AUTH-06 rechecked at use time) is present. */
  readonly toolComposition?: {
    readonly subjectPrincipalId: string;
    readonly targetDeviceId: string;
    readonly tool: string;
    readonly grantPresent: boolean;
  };
}

// ============================================================================
// The invalidation event (BC04 host-authenticated direction)
// ============================================================================

/** The host-authenticated invalidation event. It carries NO client-declared
 *  administrative state: the operator is the runtime-authenticated operator
 *  and the gate field is RE-RESOLVED host-side. The WebUI (R04) consumes it
 *  with the P16 epoch-guard discipline (a late response NEVER re-populates
 *  the screen). */
export interface P17InvalidationEvent {
  readonly at: number;
  readonly reason: string;
  readonly operator: string;
  /** The re-resolved host-authorized identity set SIZE (observational —
   *  the set itself is NEVER echoed to a client). */
  readonly gateIdentities: number;
}

export const P17_INVALIDATION_REASONS = [
  "policy_applied",
  "policy_revoked",
  "operator_privilege_loss",
  "host_maintenance",
] as const;
export type P17InvalidationReason = (typeof P17_INVALIDATION_REASONS)[number];

// ============================================================================
// The audit sink (the EXISTING AuditStore shape — REUSE)
// ============================================================================

export interface P17AuditSink {
  note(event: string, meta?: Record<string, unknown>): void;
}

// ============================================================================
// The service options
// ============================================================================

export interface P17AdministrationOptions {
  /** The versioned policy store (the authoritative state). */
  store: P17AdminPolicyStore;
  /** The host-authorized identity set — resolved as a GETTER so the
   *  invalidation path RE-RESOLVES the SAME gate field at every call
   *  (BC04 direction: the client can NEVER self-declare the new
   *  administrative state). */
  hostAuthorizedIdentities: () => readonly string[];
  /** The explicit host administration policy (the privileged-action
   *  policy; ABSENT => the privileged elevation refusals fail closed). */
  administrationPolicy?: ChannelPolicy;
  /** The host-verified bindings (the interlocutor perimeter). */
  bindings?: readonly ChannelBinding[];
  /** The applicable-policy resolver (host-side). */
  policyFor?: (binding: ChannelBinding) => ChannelPolicy | undefined;
  /** Explicit host-verified principal associations (frozen vocabulary). */
  associations?: readonly PrincipalAssociation[];
  /** The EXISTING grants store (AUTH-06 rides it — NO second gate). */
  grants: GrantsStore;
  /** The device registry view (availability dimension). */
  devices: { all(): Array<{ id: string; status: string }> };
  /** The structured audit sink (the existing AuditStore shape). */
  audit?: P17AuditSink;
  /** The projection-invalidation push (the gateway broadcasts it; R04's
   *  WebUI epoch guard consumes it). */
  pushInvalidation?: (event: P17InvalidationEvent) => void;
  /** Test seam: clock. */
  now?: () => number;
  /** P17-R08 (BC09): the MAXIMUM PREVIEW DURATION (ms) — the BACKEND-
   *  VERIFIED temporal validity of the preview identity. PRESENT (a
   *  positive integer) => EVERY preview issuance is recorded in the
   *  BACKEND issuance registry and verifyPreview verifies the temporal
   *  validity over the AUTHORITATIVE clock (this.#now — the host clock,
   *  NEVER a client-supplied value): an EXPIRED preview is REFUSED
   *  (preview_expired — a NEW preview is mandatory) and a preview the
   *  backend NEVER issued / a client-re-stamped identity is REFUSED
   *  (preview_not_verifiable / preview_altered). ABSENT => the R01-R07
   *  baseline stands (NO temporal check — the seam is opt-in, and the
   *  baseline is byte-identical). The concession expiry (BC05 — the
   *  record expiresAt) and the preview expiry are INDEPENDENT. A
   *  present-but-MALFORMED value FAILS CLOSED (preview_validity_
   *  misconfigured — it is NEVER silently dropped to "no validity"). */
  previewValidityMs?: number;
  /** P17-R09 (BC10): the OPT-IN TOOL AUTHORITY COMPOSITION. ABSENT => the
   *  R01-R08 baseline stands byte-identically: the tool dimension keeps
   *  the UNBOUND dispatch gate (no principal bound — AUTH-F02) and can
   *  NEVER produce a verified positive authorization when the principal is
   *  missing (the confirmed limitation; fail-closed stays correct as the
   *  temporary protection). PRESENT (strictly true) => the tool dimension
   *  is composed through the authority construction path ALREADY AVAILABLE
   *  in the runtime (createDispatchGate over the SAME GrantsStore — the
   *  SAME construction the governed runtime uses), bound to the
   *  HOST-VERIFIED identity of the evaluated subject (the interlocutor's
   *  canonical principal derived from the HOST-SIDE binding — NEVER a
   *  synthetic principal, NEVER the operator's identity). The FIVE
   *  DISTINCT entities the composition separates:
   *    - the OPERATOR who administers: the runtime-authenticated operator
   *      (authorizeOperator — the host-authorized identity set); the
   *      operator governs ONLY the administrative act and NEVER becomes
   *      the gate principal (NO implicit authority transfer to the
   *      recipient);
   *    - the INTERLOCUTOR who receives the permission: the host-verified
   *      binding -> derivePrincipal (FROZEN);
   *    - the TARGET DEVICE: the tool dimension's deviceId;
   *    - the EFFECTIVE GRANT: the GrantsStore entry, LIVE-rechecked at
   *      USE time (AUTH-06 — no cache; a revocation is honoured);
   *    - the CEILING + further governed restrictions: the record policy
   *      (the frozen evaluateChannelAction — a contrary policy refuses
   *      BEFORE the tool dimension), the concession expiry (BC05), the
   *      device availability and the operator's delegable scope (BC04).
   *  A binding OUTSIDE the host-verified perimeter => the principal is
   *  UNRESOLVABLE => an EXPLICIT fail-closed refusal (the tool authority
   *  is NEVER composed for an unverified subject). Reversible (removing
   *  the option restores the baseline); fail-closed (any value other
   *  than true leaves the seam INERT — the baseline behaviour). */
  toolAuthorityComposition?: boolean;
  /** P17-R10 (BC11): the OPT-IN DYNAMIC operator revocation (the runtime
   *  invalidation — NO restart required). ABSENT => the R01-R09 baseline
   *  stands byte-identically: the host-authorized identity set resolves
   *  from the constructor config surface ONLY and an operator revocation
   *  is observable at the RPC boundary only after a NEW host-config
   *  resolution (the restart on the SAME dataDir — the documented R01
   *  honest limit). PRESENT (strictly true) => the service maintains a
   *  HOST-SIDE runtime revocation overlay: the EFFECTIVE identity set is
   *  the base set (RE-READ through the getter at EVERY call — the R07
   *  discipline) MINUS the overlay, and revokeOperator lets a CURRENTLY
   *  authorized operator revoke an identity AT RUNTIME:
   *    - the revocation REUSES the EXISTING authority (authorizeOperator
   *      — the SAME host-authorized identity set, re-resolved host-side;
   *      NO second IAM, NO new effect kernel);
   *    - the LAST-ADMIN protection is PRESERVED (the effective set can
   *      NEVER become EMPTY — the recovery-path discipline, BC04/W15,
   *      extended to the runtime identity set);
   *    - the revocation audits through the EXISTING sink (a failure is a
   *      VISIBLE anomaly — BC06) and invalidates the projections through
   *      the EXISTING host-authenticated direction (the reason
   *      "operator_privilege_loss" — the EXISTING vocabulary; the event
   *      carries the re-resolved effective-set SIZE, NEVER the set).
   *  The overlay is HOST-SIDE RUNTIME state (the host process owns it);
   *  the DURABLE authoritative state remains the host configuration
   *  (re-resolved at the NEXT host-config resolution). Reversible
   *  (removing the option restores the baseline); fail-closed (any value
   *  other than true leaves the seam INERT — the baseline behaviour). */
  dynamicOperatorRevocation?: boolean;
  /** P17-R15 (P17-BC15 — P0 BLOCKING): the OPT-IN DURABLE operator
   *  revocation. ABSENT => the R10 dynamic-revocation baseline stands
   *  byte-identically: the revocation overlay is HOST-SIDE RUNTIME state
   *  and a RESTART re-derives the base set from the host configuration
   *  (the documented R10 honest limit — a revoked operator can be
   *  implicitly re-enabled by a restart). PRESENT (strictly true, AND the
   *  R10 `dynamicOperatorRevocation` seam is ALSO strictly true) => the
   *  revocation DECISION is persisted through the EXISTING authoritative
   *  primitive (the P17AdminPolicyStore CAS — the SAME versioned document
   *  the administration surface already owns):
   *    - revokeOperator lands the revocation BOTH on the runtime overlay
   *      AND as a RESERVED marker record inside the authoritative document
   *      (the EXISTING CAS — NO second IAM, NO independent parallel
   *      registry);
   *    - a RESTART on the SAME dataDir RE-DERIVES the revocation set from
   *      the DURABLE document (the constructor re-reads it) — NO implicit
   *      re-enablement from the base host configuration;
   *    - the restoration is EXCLUSIVE through an EXPLICIT, AUTHORIZED host
   *      decision (`restoreOperator` — the CURRENTLY authorized operator
   *      removes the durable revocation through the SAME CAS);
   *    - an UNREADABLE / CORRUPT durable revocation state FAILS CLOSED
   *      (NO administration is derived — the base set is NEVER consulted
   *      as an implicit re-enablement).
   *  A purely TEMPORARY suspension may eventually exist as a DISTINCT
   *  operation from this permanent revocation (recorded, never simulated
   *  here). Reversible (removing the option restores the R10 baseline);
   *  fail-closed (any value other than true leaves the seam INERT; the
   *  seam requires the R10 dynamic-revocation seam — durable WITHOUT
   *  dynamic is INERT). */
  durableOperatorRevocation?: boolean;
}

// ============================================================================
// The service
// ============================================================================

type Refusal = { readonly ok: false; readonly code: P17RefusalCode; readonly reason: string };
type Accept<T> = { readonly ok: true; readonly value: T };
type Result<T> = Accept<T> | Refusal;

export class P17AdministrationService {
  #opts: P17AdministrationOptions;
  #now: () => number;
  #gate: DispatchGate;
  // P17-R08 (BC09): the temporal validity (the MAXIMUM PREVIEW DURATION,
  // undefined => the opt-in seam is ABSENT => the baseline stands), the
  // fail-closed malformed-configuration diagnostic, and the BACKEND
  // issuance registry (previewId -> issuedAt: the authoritative record
  // of the previews THIS service issued — the temporal input is NEVER
  // the client-carried value, so the client can NEVER extend the
  // validity autonomously).
  #previewValidityMs: number | undefined;
  #validityConfigError: string | undefined;
  #issuedPreviews: Map<string, number> = new Map();
  // P17-R09 (BC10): the tool-authority composition (OPT-IN seam; only
  // the STRICT value true enables it — any other value leaves the seam
  // INERT => the tool dimension keeps the UNBOUND gate and the R01-R08
  // baseline stands byte-identically).
  #toolAuthorityComposition: boolean;
  // P17-R10 (BC11): the DYNAMIC operator revocation (OPT-IN seam; only
  // the STRICT value true enables it — any other value leaves the seam
  // INERT => the R01-R09 baseline stands byte-identically) and the
  // HOST-SIDE runtime revocation overlay (the effective set = the base
  // set re-read through the getter MINUS the overlay; the overlay is
  // EMPTY in the baseline => the getter value stands VERBATIM).
  #dynamicOperatorRevocation: boolean;
  #revokedOperators: Set<string> = new Set();
  // P17-R15 (P17-BC15): the DURABLE operator revocation (OPT-IN seam; only
  // the STRICT value true enables it — AND only on top of the R10
  // dynamic-revocation seam). #revocationLoadError carries the fail-closed
  // diagnostic when the DURABLE revocation state is UNREADABLE / CORRUPT
  // (the service then derives NO administration — the base set is NEVER
  // consulted as an implicit re-enablement).
  #durableOperatorRevocation: boolean;
  #revocationLoadError: string | undefined;

  constructor(opts: P17AdministrationOptions) {
    this.#opts = opts;
    this.#now = opts.now ?? (() => Date.now());
    // P17-R09 (BC10): the seam is enabled by the STRICT value true ONLY
    // (fail-closed: any other value leaves the baseline behaviour).
    this.#toolAuthorityComposition = opts.toolAuthorityComposition === true;
    // P17-R10 (BC11): the dynamic-revocation seam is enabled by the
    // STRICT value true ONLY (fail-closed: any other value leaves the
    // R01-R09 baseline behaviour).
    this.#dynamicOperatorRevocation = opts.dynamicOperatorRevocation === true;
    // P17-R15 (P17-BC15): the DURABLE revocation seam is enabled by the
    // STRICT value true ONLY (fail-closed: any other value leaves the R10
    // baseline behaviour) AND ONLY on top of the R10 dynamic-revocation
    // seam (durable WITHOUT dynamic is INERT — the revocation entry would
    // refuse anyway).
    this.#durableOperatorRevocation = opts.durableOperatorRevocation === true && this.#dynamicOperatorRevocation;
    // P17-R08 (BC09): the temporal-validity configuration. A present-but-
    // malformed previewValidityMs FAILS CLOSED (every preview issuance /
    // verification refuses with preview_validity_misconfigured — a
    // malformed security configuration is NEVER silently dropped to
    // "no validity"). ABSENT => the seam is opt-in OFF (baseline).
    if (opts.previewValidityMs !== undefined) {
      const v = opts.previewValidityMs;
      if (typeof v === "number" && Number.isInteger(v) && v > 0) {
        this.#previewValidityMs = v;
      } else {
        this.#validityConfigError = "previewValidityMs must be a positive integer number of milliseconds (got " + String(v) + ")";
      }
    }
    // AUTH-06 REUSE: the dispatch gate is constructed over the EXISTING
    // grants store (the SAME createDispatchGate the dashboard projection
    // reuses) — the administration surface NEVER constructs a SECOND gate
    // and NEVER dispatches a tool.
    this.#gate = createDispatchGate(opts.grants, {});
    // P17-R15 (P17-BC15): the DURABLE revocation state is re-derived from
    // the AUTHORITATIVE document AT CONSTRUCTION (a restart constructs a
    // FRESH service over the SAME dataDir — the revocation set is re-read
    // from the DURABLE document, NEVER implicitly re-enabled from the base
    // host configuration). An UNREADABLE / CORRUPT durable state FAILS
    // CLOSED (#revocationLoadError — the service derives NO administration).
    this.#loadDurableRevocations();
  }

  /** P17-R15 (P17-BC15): re-derive the DURABLE revocation set from the
   *  AUTHORITATIVE document (the EXISTING P17AdminPolicyStore — the full
   *  load discipline: the content hash is re-verified; a corrupt /
   *  unreadable document THROWS). The revoked identities are merged into
   *  the runtime overlay (#revokedOperators) so the EFFECTIVE identity set
   *  is the base set MINUS the runtime overlay MINUS the DURABLE revocation
   *  set. An UNREADABLE / CORRUPT durable state sets #revocationLoadError
   *  (FAIL CLOSED — the base set is NEVER consulted as an implicit
   *  re-enablement). The seam ABSENT (or the dynamic seam ABSENT) => this
   *  is a NO-OP and the R10 baseline stands byte-identically. */
  #loadDurableRevocations(): void {
    if (!this.#durableOperatorRevocation) return;
    let doc: P17PolicyDocument;
    try {
      doc = this.#opts.store.read();
    } catch (err) {
      // FAIL CLOSED: the durable revocation state is UNREADABLE / CORRUPT.
      // The service derives NO administration (the base set is NEVER an
      // implicit re-enablement). The diagnostic is OBSERVABLE.
      this.#revocationLoadError = String(err instanceof Error ? err.message : err);
      return;
    }
    for (const entry of doc.entries) {
      if (isP17RevocationMarker(entry)) this.#revokedOperators.add(entry.principalId);
    }
  }

  // ------------------------------------------------------------------
  // The authoritative-state acquisition (P17-R02: the preview acquires the
  // CURRENT state through THIS entry point — a corrupt store throws and the
  // caller fails closed; the preview NEVER substitutes state).
  // ------------------------------------------------------------------

  /** The CURRENT authoritative document (throws on a corrupt store). */
  currentDocument(): P17PolicyDocument {
    return this.#opts.store.read();
  }

  // ------------------------------------------------------------------
  // BC01 step 1: the operator auth (AUTH-F02 shape — runtime-authenticated,
  // NO implicit owner fallback; DISTINCT from AUTH-06 tool dispatch).
  // ------------------------------------------------------------------

  /** Resolve the operator principal from the runtime auth context. */
  static operatorFrom(ctx: { admin?: boolean; deviceId?: string } | undefined): string {
    if (ctx && ctx.admin === true) return "admin";
    if (ctx && typeof ctx.deviceId === "string" && ctx.deviceId) return ctx.deviceId;
    return "";
  }

  /** Authorize the operator against the host-authorized identity set.
   *  The set is re-read through the GETTER (the SAME gate field — never a
   *  client-supplied set). EMPTY => NO administration, fail closed. */
  authorizeOperator(operator: string): Result<string> {
    if (!operator) return { ok: false, code: "operator_unauthenticated", reason: "no runtime-authenticated operator principal (AUTH-F02: NO implicit owner fallback)" };
    // P17-R15 (P17-BC15): the DURABLE revocation state is UNREADABLE /
    // CORRUPT => FAIL CLOSED. The service derives NO administration: the
    // base host-authorized set is NEVER consulted as an implicit
    // re-enablement (the revocation decision is authoritative and an
    // unreadable state can NEVER be assumed to be "no revocation").
    if (this.#revocationLoadError !== undefined) {
      return { ok: false, code: "revocation_state_unreadable", reason: "the durable operator-revocation state is UNREADABLE / CORRUPT (" + this.#revocationLoadError + ") — FAIL CLOSED: NO administration is derived and NO implicit re-enablement from the base host configuration happens" };
    }
    // P17-R10 (BC11): the effective set is re-resolved through the
    // getter AT EVERY call MINUS the runtime revocation overlay (the
    // seam ABSENT => the overlay is NEVER consulted and the base set
    // stands VERBATIM — the R01-R09 behaviour).
    const set = this.#effectiveIdentities();
    if (set.length === 0) return { ok: false, code: "administration_not_authorized", reason: "the host-authorized identity set is EMPTY => NO administration (fail closed)" };
    if (!set.includes(operator)) return { ok: false, code: "administration_not_authorized", reason: "operator '" + operator + "' is not in the host-authorized identity set" };
    return { ok: true, value: operator };
  }

  // ------------------------------------------------------------------
  // P17-R10 (BC11 — P1 BLOCKING): the DYNAMIC invalidation — the
  // host-side runtime operator revocation (the effective identity set,
  // the revocation entry and the last-admin protection).
  // ------------------------------------------------------------------

  /** P17-R10 (BC11): the EFFECTIVE host-authorized identity set — the
   *  base set RE-READ through the GETTER (the SAME gate field at EVERY
   *  call — the R07 discipline: NO cache, the client can NEVER
   *  self-declare the new administrative state) MINUS the host-side
   *  runtime revocation overlay. The seam ABSENT (or the overlay EMPTY)
   *  => the getter value stands VERBATIM (the R01-R09 baseline is
   *  byte-identical — the overlay is NEVER consulted). */
  #effectiveIdentities(): readonly string[] {
    // P17-R15 (P17-BC15): the DURABLE revocation state is UNREADABLE /
    // CORRUPT => FAIL CLOSED (the effective set is EMPTY — the base
    // host-authorized set is NEVER an implicit re-enablement). The seam
    // ABSENT => #revocationLoadError is NEVER set and the base set stands
    // VERBATIM (the R01-R10 baseline is byte-identical).
    if (this.#revocationLoadError !== undefined) return [];
    const base = this.#opts.hostAuthorizedIdentities();
    if (!this.#dynamicOperatorRevocation || this.#revokedOperators.size === 0) return base;
    return base.filter((id) => !this.#revokedOperators.has(id));
  }

  /** P17-R10 (BC11): the DYNAMIC operator revocation — the host-side
   *  runtime invalidation (NO restart as a necessary condition). The
   *  ORDER (the SAME authority REUSE as every other entry):
   *    1. authorizeOperator — the revoker MUST be a CURRENTLY authorized
   *       operator (the host-authorized identity set re-resolved through
   *       the getter: a revoked operator can NEVER revoke anyone else;
   *       the effective set can only SHRINK at runtime — NO second IAM);
   *    2. the target MUST be part of the CURRENT effective set (ONE
   *       UNIFORM refusal for an unknown / foreign / already-revoked
   *       target — NO oracle about the base configuration);
   *    3. the LAST-ADMIN protection (PRESERVED — the recovery-path
   *       discipline, BC04/W15, extended to the runtime identity set):
   *       the revocation can NEVER empty the effective set (at least ONE
   *       host-authorized administrative path MUST remain);
   *    4. the revocation lands on the host-side runtime overlay (the
   *       effective set SHRINKS at the NEXT re-resolution — the SAME
   *       getter re-read discipline; the RPC boundary observes it
   *       WITHOUT any restart);
   *    5. the durable correlated audit (the EXISTING sink; an audit
   *       failure is a VISIBLE anomaly — BC06);
   *    6. the invalidation REUSES the EXISTING host-authenticated
   *       direction (#pushInvalidation — the reason "operator_privilege_
   *       loss", the EXISTING vocabulary; the event carries the
   *       re-resolved effective-set SIZE, NEVER the set itself).
   *  HONEST LIMIT (documented): the overlay is HOST-SIDE RUNTIME state
   *  (the host process owns it) — the DURABLE authoritative state
   *  remains the host configuration (re-resolved at the NEXT
   *  host-config resolution). */
  revokeOperator(target: string, operator: string): Result<{ readonly effectiveIdentities: readonly string[]; readonly invalidated: boolean }> {
    // 0. The seam is OPT-IN: ABSENT (or any value other than the STRICT
    //    true) => the dynamic revocation entry is INERT — an EXPLICIT
    //    refusal (the R01-R09 baseline stands: the identity set resolves
    //    from the host configuration ONLY; a revocation requires a NEW
    //    host-config resolution).
    if (!this.#dynamicOperatorRevocation) {
      return { ok: false, code: "revocation_not_enabled", reason: "the dynamic operator revocation seam is ABSENT (opt-in — the R01-R09 baseline stands: the host-authorized identity set resolves from the host configuration ONLY; a revocation requires a NEW host-config resolution)" };
    }
    // 1. REUSE the EXISTING authority (the revoker must be CURRENTLY
    //    authorized — the SAME authorizeOperator every entry reuses).
    const auth = this.authorizeOperator(operator);
    if (!auth.ok) return auth;
    // 2. The target validation — ONE UNIFORM refusal (the R07
    //    discipline: an unknown / foreign / already-revoked / missing /
    //    malformed target is INDISTINGUISHABLE — the refusal NEVER
    //    echoes the target and NEVER reveals whether the target is part
    //    of the base configuration — NO oracle).
    const current = this.#effectiveIdentities();
    if (typeof target !== "string" || target.trim().length === 0 || !current.includes(target)) {
      return { ok: false, code: "revocation_target_unknown", reason: "the revocation target is not part of the CURRENT effective host-authorized identity set (UNIFORM refusal — an unknown / foreign / already-revoked / missing / malformed target is INDISTINGUISHABLE — NO oracle about the host configuration)" };
    }
    // 3. The LAST-ADMIN protection (PRESERVED — the effective set can
    //    NEVER become EMPTY: the recovery path stands).
    if (current.length <= 1) {
      return { ok: false, code: "last_admin_operator_removal", reason: "the revocation would remove the LAST host-authorized administrative identity (recovery-path protection, BC04/W15 — the dynamic revocation PRESERVES the last-admin protection): refusal" };
    }
    // 4. The revocation lands on the host-side runtime overlay (the
    //    effective set SHRINKS at the NEXT re-resolution — NO restart
    //    as a necessary condition). P17-R15 (P17-BC15): when the DURABLE
    //    seam is PRESENT, the revocation DECISION is ALSO persisted
    //    through the EXISTING authoritative primitive (the
    //    P17AdminPolicyStore CAS — the SAME versioned document; NO second
    //    IAM, NO independent parallel registry) as a RESERVED marker
    //    record, so a RESTART on the SAME dataDir re-derives the
    //    revocation from the DURABLE state (NO implicit re-enablement).
    //    The durable write is the AUTHORITATIVE act: a store failure /
    //    CAS conflict / corrupt state REFUSES the revocation (fail
    //    closed — a revocation that CANNOT be persisted is NEVER a valid
    //    permanent revocation, and the runtime overlay is LEFT UNCHANGED).
    if (this.#durableOperatorRevocation) {
      let doc: P17PolicyDocument;
      try {
        doc = this.#opts.store.read();
      } catch (err) {
        return { ok: false, code: "store_corrupt", reason: "the durable revocation state is UNREADABLE (" + String(err instanceof Error ? err.message : err) + ") — the revocation is REFUSED (fail closed; NO implicit re-enablement)" };
      }
      const alreadyMarked = doc.entries.some((e) => isP17RevocationMarker(e) && e.principalId === target);
      if (!alreadyMarked) {
        const marker: P17PolicyEntry = {
          id: P17_REVOCATION_ID_PREFIX + target,
          principalId: target,
          profile: "unknown",
          note: P17_REVOCATION_NOTE,
        };
        const outcome = this.#opts.store.applyIfVersion(doc.version, [...doc.entries, marker], operator);
        if (!outcome.applied) {
          return { ok: false, code: outcome.code === "version_conflict" ? "version_conflict" : outcome.code === "invalid_document" ? "proposal_invalid" : outcome.code === "store_corrupt" ? "store_corrupt" : "write_failed", reason: "the durable revocation write was REFUSED (" + outcome.reason + ") — fail closed (the runtime overlay is LEFT UNCHANGED)" };
        }
      }
    }
    this.#revokedOperators.add(target);
    // 5. The durable correlated audit (the EXISTING sink — BC06: a
    //    failure is a VISIBLE anomaly, NEVER silent).
    this.#noteAudit("p17.operator_revoked", { operator, target, remainingIdentities: this.#effectiveIdentities().length });
    // 6. The invalidation REUSES the EXISTING host-authenticated
    //    direction (the EXISTING vocabulary; the WebUI epoch guard —
    //    R04 — consumes the event: the privileged data is REMOVED, a
    //    late response NEVER re-populates the screen).
    const invalidated = this.#pushInvalidation("operator_privilege_loss", operator);
    return { ok: true, value: { effectiveIdentities: this.#effectiveIdentities(), invalidated } };
  }

  /** P17-R15 (P17-BC15): the EXPLICIT, AUTHORIZED restoration of a
   *  previously revoked operator — the INVERSE of revokeOperator and the
   *  ONLY path back (NO implicit re-enablement at restart, NO base-config
   *  fallback). The ORDER (the SAME authority REUSE as every other entry):
   *    1. the revocation seam must be PRESENT (restoration is the inverse
   *       of the revocation entry — ABSENT => INERT);
   *    2. the DURABLE revocation state must be READABLE (an UNREADABLE /
   *       CORRUPT state FAILS CLOSED — restoration is NEVER attempted on
   *       an unreadable state);
   *    3. REUSE the EXISTING authority (authorizeOperator — the restorer
   *       MUST be a CURRENTLY authorized operator; a revoked operator can
   *       NEVER restore anyone — the effective set can only be WIDENED by
   *       a CURRENTLY authorized decision; NO second IAM);
   *    4. the target MUST be part of the CURRENT revocation set (ONE
   *       UNIFORM refusal for an unknown / foreign / NOT-revoked target —
   *       NO oracle about the base configuration);
   *    5. when the DURABLE seam is PRESENT, the restoration removes the
   *       durable marker through the SAME CAS (the authoritative act — a
   *       store failure / CAS conflict REFUSES the restoration and the
   *       runtime overlay is LEFT UNCHANGED, fail closed);
   *    6. the runtime overlay drops the revocation (the effective set
   *       WIDENS at the NEXT re-resolution — the SAME getter re-read
   *       discipline);
   *    7. the durable correlated audit (the EXISTING sink — BC06) + the
   *       invalidation REUSES the EXISTING host-authenticated direction
   *       (the EXISTING reason vocabulary). */
  restoreOperator(target: string, operator: string): Result<{ readonly effectiveIdentities: readonly string[]; readonly invalidated: boolean }> {
    // 1. The revocation seam must be PRESENT (restoration is the inverse
    //    of the revocation entry — ABSENT => INERT).
    if (!this.#dynamicOperatorRevocation) {
      return { ok: false, code: "restoration_not_enabled", reason: "the operator revocation seam is ABSENT (opt-in — there is NO revocation to restore; the R01-R09 baseline stands: the identity set resolves from the host configuration ONLY)" };
    }
    // 2. The DURABLE revocation state must be READABLE (fail closed).
    if (this.#revocationLoadError !== undefined) {
      return { ok: false, code: "revocation_state_unreadable", reason: "the durable operator-revocation state is UNREADABLE / CORRUPT (" + this.#revocationLoadError + ") — the restoration is REFUSED (fail closed; restoration is NEVER attempted on an unreadable state)" };
    }
    // 3. REUSE the EXISTING authority (the restorer must be CURRENTLY
    //    authorized — the SAME authorizeOperator every entry reuses).
    const auth = this.authorizeOperator(operator);
    if (!auth.ok) return auth;
    // 4. The target validation — ONE UNIFORM refusal (the R07
    //    discipline: an unknown / foreign / NOT-revoked / missing /
    //    malformed target is INDISTINGUISHABLE — NO oracle).
    if (typeof target !== "string" || target.trim().length === 0 || !this.#revokedOperators.has(target)) {
      return { ok: false, code: "restore_target_not_revoked", reason: "the restoration target is not part of the CURRENT operator-revocation set (UNIFORM refusal — an unknown / foreign / NOT-revoked / missing / malformed target is INDISTINGUISHABLE — NO oracle about the host configuration)" };
    }
    // 5. When the DURABLE seam is PRESENT, remove the durable marker
    //    through the SAME CAS (the authoritative act — fail closed).
    if (this.#durableOperatorRevocation) {
      let doc: P17PolicyDocument;
      try {
        doc = this.#opts.store.read();
      } catch (err) {
        return { ok: false, code: "revocation_state_unreadable", reason: "the durable revocation state is UNREADABLE (" + String(err instanceof Error ? err.message : err) + ") — the restoration is REFUSED (fail closed; the runtime overlay is LEFT UNCHANGED)" };
      }
      const markerExists = doc.entries.some((e) => isP17RevocationMarker(e) && e.principalId === target);
      if (markerExists) {
        const nextEntries = doc.entries.filter((e) => !(isP17RevocationMarker(e) && e.principalId === target));
        const outcome = this.#opts.store.applyIfVersion(doc.version, nextEntries, operator);
        if (!outcome.applied) {
          return { ok: false, code: outcome.code === "version_conflict" ? "version_conflict" : outcome.code === "invalid_document" ? "proposal_invalid" : outcome.code === "store_corrupt" ? "store_corrupt" : "write_failed", reason: "the durable restoration write was REFUSED (" + outcome.reason + ") — fail closed (the runtime overlay is LEFT UNCHANGED)" };
        }
      }
    }
    // 6. The runtime overlay drops the revocation (the effective set
    //    WIDENS at the NEXT re-resolution — NO restart necessary).
    this.#revokedOperators.delete(target);
    // 7. The durable correlated audit (the EXISTING sink — BC06) + the
    //    invalidation REUSES the EXISTING host-authenticated direction
    //    (the EXISTING reason vocabulary; the event carries the
    //    re-resolved effective-set SIZE, NEVER the set itself).
    this.#noteAudit("p17.operator_restored", { operator, target, effectiveIdentities: this.#effectiveIdentities().length });
    const invalidated = this.#pushInvalidation("policy_applied", operator);
    return { ok: true, value: { effectiveIdentities: this.#effectiveIdentities(), invalidated } };
  }

  // ------------------------------------------------------------------
  // P17-R07 (BC08): the RPC consultation — CURRENT administrative
  // authority + HOST-VERIFIED binding resolution.
  // ------------------------------------------------------------------

  /** P17-R07 (BC08): resolve the requested binding through the
   *  HOST-VERIFIED perimeter. The caller-provided binding is a SELECTION
   *  into the host-verified binding set (the gate perimeter) — it is
   *  NEVER an authority input and the caller's copy is NEVER evaluated.
   *  A binding that does not match a host-verified binding on EVERY
   *  canonical field is REFUSED — with ONE UNIFORM refusal for a
   *  malformed, an UNKNOWN and an OUTSIDE-PERIMETER binding (NO oracle:
   *  a request NEVER reveals whether a THIRD-PARTY policy record exists
   *  for the binding). An EMPTY host perimeter => EVERY binding is
   *  refused (fail closed — absence NEVER degrades to allow). */
  resolveHostVerifiedBinding(requested: unknown): Result<ChannelBinding> {
    if (!requested || typeof requested !== "object" || Array.isArray(requested)) {
      return { ok: false, code: "binding_not_host_verified", reason: P17_BINDING_REFUSAL_REASON };
    }
    const b = requested as Record<string, unknown>;
    if (typeof b.channel !== "string" || b.channel.trim().length === 0
      || typeof b.account !== "string" || b.account.trim().length === 0
      || typeof b.conversation !== "string" || b.conversation.trim().length === 0
      || typeof b.isGroup !== "boolean"
      || (b.sender !== undefined && typeof b.sender !== "string")
      || (b.device !== undefined && typeof b.device !== "string")) {
      // Malformed shape => the SAME uniform refusal (fail closed; the
      // shape failure is NEVER a separate oracle).
      return { ok: false, code: "binding_not_host_verified", reason: P17_BINDING_REFUSAL_REASON };
    }
    const key = canonicalBindingKey(b as unknown as ChannelBinding);
    const host = (this.#opts.bindings ?? []).find((hb) => canonicalBindingKey(hb) === key);
    if (host === undefined) {
      return { ok: false, code: "binding_not_host_verified", reason: P17_BINDING_REFUSAL_REASON };
    }
    // The HOST-SIDE binding object is what the consultation evaluates
    // (the caller's copy — including any extra field — is NEVER trusted).
    return { ok: true, value: host };
  }

  /** P17-R07 (BC08): the RPC consultation entry. The ORDER is binding:
   *  1. the CURRENT administrative authority — authorizeOperator
   *     RE-RESOLVES the host-authorized identity set through the getter
   *     at EVERY call (AUTHENTICATION ALONE is NEVER sufficient: an
   *     authenticated principal WITHOUT privileges is refused BEFORE any
   *     binding information is touched — BC08 no-leak);
   *  2. the HOST-VERIFIED binding resolution (the perimeter — the
   *     caller-provided binding is a SELECTION, NEVER an authority);
   *  3. the BC03 effective-authority classification over the HOST-SIDE
   *     binding (the caller's copy is NEVER evaluated).
   *  NO second IAM: the SAME authorizeOperator + derivePrincipal-based
   *  classification + the frozen evaluateChannelAction (via
   *  effectiveAuthority) are REUSED. */
  consultEffectiveAuthority(
    operator: string,
    requestedBinding: unknown,
    action: string,
    extra?: {
      readonly recipients?: readonly string[];
      readonly device?: string;
      readonly toolDimension?: { readonly deviceId: string; readonly tool: string };
    },
  ): Result<P17EffectiveAuthority> {
    // 1. The CURRENT administrative authority (NOT just authentication).
    const auth = this.authorizeOperator(operator);
    if (!auth.ok) return auth;
    // 2. The HOST-VERIFIED binding resolution (NEVER caller-provided).
    const binding = this.resolveHostVerifiedBinding(requestedBinding);
    if (!binding.ok) return binding;
    // 3. The BC03 classification over the HOST-SIDE binding.
    return {
      ok: true,
      value: this.effectiveAuthority({
        binding: binding.value,
        action,
        ...(extra?.recipients !== undefined ? { recipients: extra.recipients } : {}),
        ...(extra?.device !== undefined ? { device: extra.device } : {}),
        ...(extra?.toolDimension !== undefined ? { toolDimension: extra.toolDimension } : {}),
      }),
    };
  }

  // ------------------------------------------------------------------
  // BC02: the preview identity (independent recomputation).
  // ------------------------------------------------------------------

  /** The proposal content hash (canonicalized — insertion-order stable). */
  proposalHash(proposal: P17Proposal): string {
    return canonicalHash(proposal);
  }

  /** The relevant-dependency snapshot hash (BC02): the policy-store
   *  version + content hash, the effective grants, the bindings, the
   *  associations, the device availability, the expiration state. */
  dependencyHash(doc: P17PolicyDocument): string {
    const now = this.#now();
    return canonicalHash({
      policyVersion: doc.version,
      policyContentHash: doc.contentHash,
      grants: this.#opts.grants.list().map((g) => ({ deviceId: g.deviceId, tool: g.tool })).sort((a, b) => (a.deviceId + a.tool < b.deviceId + b.tool ? -1 : 1)),
      bindings: (this.#opts.bindings ?? []).map((b) => ({ channel: b.channel, account: b.account, conversation: b.conversation, isGroup: b.isGroup, sender: b.sender ?? "", device: b.device ?? "" })),
      associations: (this.#opts.associations ?? []).map((a) => ({ principal: a.principal, associated: [...a.associated].sort() })),
      deviceAvailability: this.#opts.devices.all().map((d) => ({ id: d.id, status: d.status })).sort((a, b) => (a.id < b.id ? -1 : 1)),
      expiredEntryIds: doc.entries.filter((e) => e.expiresAt !== undefined && e.expiresAt <= now).map((e) => e.id).sort(),
    });
  }

  /** P17-R08 (BC09): the identity recomputation with NO issuance side
   *  effect — the verification path (verifyPreview) recomputes the
   *  identity WITHOUT registering a new preview (ONLY preview() ISSUES).
   *  The temporal-validity configuration fails closed (a malformed
   *  previewValidityMs refuses with preview_validity_misconfigured —
   *  it is NEVER silently dropped to "no validity"). */
  #recomputeIdentity(proposal: P17Proposal, operator: string): Result<P17PreviewIdentity> {
    const auth = this.authorizeOperator(operator);
    if (!auth.ok) return auth;
    if (this.#validityConfigError !== undefined) {
      return { ok: false, code: "preview_validity_misconfigured", reason: "the preview temporal validity is MISCONFIGURED: " + this.#validityConfigError + " (fail closed — a malformed configuration NEVER degrades to \"no validity\")" };
    }
    let doc: P17PolicyDocument;
    try {
      doc = this.#opts.store.read();
    } catch (err) {
      return { ok: false, code: "store_corrupt", reason: String(err instanceof Error ? err.message : err) };
    }
    return {
      ok: true,
      value: {
        proposalHash: this.proposalHash(proposal),
        // P17-R10 (BC11): the authority snapshot rides the EFFECTIVE
        // set (a runtime revocation between preview and apply => the
        // preview identity changes => preview_stale — the SAME
        // recomputation discipline).
        operatorAuthorityHash: canonicalHash({ operator, gateIdentities: [...this.#effectiveIdentities()].sort() }),
        dependencyHash: this.dependencyHash(doc),
        expectedVersion: doc.version,
        issuedAt: this.#now(),
      },
    };
  }

  /** Build the preview (the side-effect-free evaluation entry — R02 will
   *  extend this with the full simulated application; R01 lays the identity
   *  + CAS handles). The identity components are computed from the CURRENT
   *  authoritative state — the backend recomputes them independently at
   *  apply time (BC02). P17-R08 (BC09): when the temporal validity is
   *  CONFIGURED, the issuance is ALSO recorded in the BACKEND issuance
   *  registry (previewId -> issuedAt) — the authoritative record verifyPreview
   *  consults (the client can NEVER extend the validity by re-stamping
   *  issuedAt / recomputing the handle hash). */
  preview(proposal: P17Proposal, operator: string): Result<P17Preview> {
    const identity = this.#recomputeIdentity(proposal, operator);
    if (!identity.ok) return identity;
    const previewId = canonicalHash({ ...identity.value });
    if (this.#previewValidityMs !== undefined) {
      this.#issuedPreviews.set(previewId, identity.value.issuedAt);
    }
    return { ok: true, value: { previewId, identity: identity.value } };
  }

  /** BC02: verify the preview correspondence — the backend RECOMPUTES the
   *  identity from the CURRENT state and compares. A stale / altered /
   *  superseded preview => refusal (a NEW evaluation is required). */
  verifyPreview(preview: P17Preview, proposal: P17Proposal, operator: string): Result<P17PreviewIdentity> {
    // P17-R08 (BC09): the verification recomputes the identity WITHOUT
    // registering a new preview (the R01-R07 path used preview() — the
    // recomputation NEVER issues, so the registry stays the authoritative
    // record of the previews the CLIENT actually holds).
    const recomputed = this.#recomputeIdentity(proposal, operator);
    if (!recomputed.ok) return recomputed;
    // P17-R08: #recomputeIdentity returns the identity DIRECTLY (the
    // verification NEVER issues a preview — no registry side effect).
    const cur = recomputed.value;
    const given = preview.identity;
    if (preview.previewId !== canonicalHash({ ...given })) {
      return { ok: false, code: "preview_altered", reason: "the preview handle does not match its identity (altered preview) — a NEW evaluation is required" };
    }
    if (cur.proposalHash !== given.proposalHash) {
      return { ok: false, code: "preview_altered", reason: "the proposal content changed after the preview — a NEW evaluation is required (BC02)" };
    }
    if (cur.operatorAuthorityHash !== given.operatorAuthorityHash) {
      return { ok: false, code: "preview_stale", reason: "the operator authority changed between preview and apply — a NEW evaluation is required (BC02)" };
    }
    if (cur.dependencyHash !== given.dependencyHash) {
      return { ok: false, code: "preview_stale", reason: "a relevant dependency (grants / bindings / associations / device availability / expirations / policy version) changed between preview and apply — a NEW evaluation is required (BC02)" };
    }
    if (cur.expectedVersion !== given.expectedVersion) {
      return { ok: false, code: "preview_stale", reason: "the policy store version moved between preview and apply — a NEW evaluation is required (BC02)" };
    }
    // P17-R08 (BC09) — ADDITIVE, GATED (previewValidityMs ABSENT => the
    // block is SKIPPED and the R01-R07 baseline stands byte-identically):
    // the MAXIMUM PREVIEW DURATION is verified by the BACKEND over the
    // AUTHORITATIVE HOST CLOCK (this.#now — NEVER a client-supplied
    // value). The client can NEVER extend the validity autonomously:
    //   (i)   the handle must be one the BACKEND ISSUED (the issuance
    //          registry — a forged / recomputed handle is unregistered);
    //   (ii)  the client-carried issuedAt must EQUAL the backend record
    //          (a re-stamped / future-dated identity is refused);
    //   (iii) the elapsed time over the host clock must be within the
    //          configured window (an expired preview => a NEW evaluation
    //          is mandatory). The concession expiry (BC05 — the record
    //          expiresAt) is INDEPENDENT: it is enforced on the record
    //          (P17AdminPolicyStore.isActive), NEVER here.
    if (this.#previewValidityMs !== undefined) {
      const issuedAt = this.#issuedPreviews.get(preview.previewId);
      if (issuedAt === undefined) {
        return { ok: false, code: "preview_not_verifiable", reason: "the preview was NEVER issued by this backend (an unissued / forged handle — the identity is NOT verifiable): a NEW evaluation is required" };
      }
      if (given.issuedAt !== issuedAt) {
        return { ok: false, code: "preview_altered", reason: "the preview identity was re-stamped by the client (the issuedAt does not match the BACKEND issuance record — the validity can NEVER be extended autonomously): a NEW evaluation is required" };
      }
      const now = this.#now();
      if (issuedAt > now) {
        return { ok: false, code: "preview_not_verifiable", reason: "the preview issuance date is INCONSISTENT (the backend issuance record postdates the host clock now — a future-dated preview is NOT verifiable): a NEW evaluation is required" };
      }
      if (now - issuedAt > this.#previewValidityMs) {
        return { ok: false, code: "preview_expired", reason: "the MAXIMUM PREVIEW DURATION (" + this.#previewValidityMs + " ms) elapsed between the backend issuance (" + issuedAt + ") and the confirmation (" + now + ") over the AUTHORITATIVE host clock — the preview EXPIRED: a NEW evaluation is required (the concession expiry is INDEPENDENT — BC05)" };
      }
    }
    return { ok: true, value: cur };
  }

  // ------------------------------------------------------------------
  // BC04: the proposal validation (the owner protections).
  // ------------------------------------------------------------------

  /** The operator's delegable capability ceiling (BC04): the actions the
   *  operator may delegate are exactly the actions of the EXPLICIT host
   *  administration policy. An absent administration policy => an EMPTY
   *  delegable scope for privileged elevation (fail closed). */
  delegableActions(): readonly string[] {
    return this.#opts.administrationPolicy?.actionWhitelist ?? [];
  }

  /** Validate a proposal (BC01 step 2). Returns the proposal hash on
   *  acceptance. Every refusal is EXPLICIT (BC04). */
  validateProposal(proposal: P17Proposal, operator: string, doc: P17PolicyDocument): Result<string> {
    // Shape validation (fail closed on anything malformed).
    if (!proposal || typeof proposal !== "object") return { ok: false, code: "proposal_invalid", reason: "proposal malformed" };
    if (typeof proposal.target !== "string" || proposal.target.trim().length === 0) return { ok: false, code: "proposal_invalid", reason: "proposal target (record id) missing" };
    // P17-R15 (P17-BC15): the DURABLE operator-revocation marker is a
    // RESERVED record — the policy-proposal path (validate / apply /
    // revoke) can NEVER target it. The revocation is managed EXCLUSIVELY
    // through the operator-revocation mechanism (revokeOperator /
    // restoreOperator). Deleting / altering a marker through the policy
    // path is REFUSED — so DELETING a P17 record can NEVER accidentally
    // restore a previously revoked operator's privileges (the revocation
    // decision is authoritative and the marker is untouchable here).
    if (doc.entries.some((e) => isP17RevocationMarker(e) && e.id === proposal.target)) {
      return { ok: false, code: "proposal_invalid", reason: "the proposal targets a DURABLE operator-revocation marker — the revocation is managed EXCLUSIVELY through the operator-revocation mechanism (revokeOperator / restoreOperator); the policy-proposal path can NEVER touch it (deleting a P17 record can NEVER accidentally restore a revoked operator)" };
    }
    if (proposal.principalId !== undefined && (typeof proposal.principalId !== "string" || proposal.principalId.trim().length === 0)) return { ok: false, code: "proposal_invalid", reason: "proposal principalId malformed" };
    if (proposal.profile !== undefined) {
      if (proposal.profile === P17_RESERVED_OWNER_LABEL) {
        // BC04 CENTRAL: the installation owner is a VERIFIED HOST-CONFIG
        // fact — a template / profile can NEVER autonomously attribute it.
        return { ok: false, code: "owner_profile_not_assignable", reason: "the 'owner' profile is RESERVED: the installation owner comes ONLY from the verified host configuration — it is NEVER assignable through an administration proposal (BC04)" };
      }
      if (!P17_PROFILES.includes(proposal.profile)) return { ok: false, code: "proposal_invalid", reason: "profile '" + String(proposal.profile) + "' not in the authorization-profile vocabulary" };
    }
    if (proposal.expiresAt !== undefined && (typeof proposal.expiresAt !== "number" || !Number.isFinite(proposal.expiresAt))) return { ok: false, code: "proposal_invalid", reason: "proposal expiresAt malformed" };
    if (proposal.policy !== undefined) {
      const p = proposal.policy as Record<string, unknown>;
      if (!p || typeof p !== "object") return { ok: false, code: "proposal_invalid", reason: "proposal policy malformed" };
      for (const key of ["actionWhitelist", "privilegedActions", "authorizedRecipients", "authorizedGroups", "authorizedDevices", "readableMemory", "writableMemory"]) {
        const v = p[key];
        if (v !== undefined && (!Array.isArray(v) || v.some((x) => typeof x !== "string"))) return { ok: false, code: "proposal_invalid", reason: "proposal policy." + key + " malformed" };
      }
    }

    const authorized = this.authorizeOperator(operator);
    if (!authorized.ok) return authorized;

    // BC04: privilege self-elevation — granting the "admin" profile requires
    // an EXPLICITLY applicable administration policy (the privileged
    // administration action); an absent policy => refusal (fail closed).
    // The contact -> admin elevation via a template ALONE is refused with
    // the SPECIFIC code (the template path NEVER elevates on its own).
    if (proposal.profile === "admin" && !proposal.revoke && !this.delegableActions().includes("administration")) {
      const existing = P17AdminPolicyStore.findByPrincipal(doc, proposal.principalId ?? "");
      const contactPath = existing !== undefined && existing.profile === "contact";
      return {
        ok: false,
        code: contactPath ? "contact_elevation_without_policy" : "privilege_self_elevation",
        reason: contactPath
          ? "a contact -> admin elevation requires the explicit host administration policy — a template alone NEVER elevates (BC04)"
          : "granting the 'admin' profile requires an explicitly applicable host administration policy (privileged action 'administration'); none applies => refusal (BC04 fail closed)",
      };
    }

    // BC04: capabilities exceeding the operator's delegable ones — the
    // proposed policy's action whitelist must be a SUBSET of the operator's
    // delegable actions (the administration policy whitelist). A proposal
    // carrying actions outside the delegable scope is REFUSED.
    const wl = proposal.policy?.actionWhitelist;
    if (wl !== undefined && wl.length > 0) {
      const delegable = this.delegableActions();
      const outside = wl.filter((a) => !delegable.includes(a));
      if (outside.length > 0) {
        return { ok: false, code: "capability_exceeds_delegable_scope", reason: "the proposed policy carries actions outside the operator's delegable scope: " + outside.join(", ") + " (BC04)" };
      }
    }

    // BC04: removal of the LAST admin path — a revocation (or a profile
    // downgrade) that would leave NO host-authorized administrative path is
    // REFUSED. The host-authorized identity set is host-maintained; the
    // record-level protection: the LAST record carrying the "admin" profile
    // can NEVER be revoked / downgraded through this surface.
    if (proposal.revoke || (proposal.profile !== undefined && proposal.profile !== "admin")) {
      const targetPrincipal = proposal.principalId ?? "";
      const target = targetPrincipal.length > 0 ? P17AdminPolicyStore.findByPrincipal(doc, targetPrincipal) : doc.entries.find((e) => e.id === proposal.target);
      if (target && target.profile === "admin") {
        const adminRecords = doc.entries.filter((e) => e.profile === "admin");
        if (adminRecords.length <= 1) {
          return { ok: false, code: "last_admin_path_removal", reason: "the proposal would remove / downgrade the LAST administrative record (recovery-path protection, BC04/W15) — refusal" };
        }
      }
    }

    return { ok: true, value: this.proposalHash(proposal) };
  }

  // ------------------------------------------------------------------
  // BC03: the effective-authority classification.
  // ------------------------------------------------------------------

  /** Classify the effective authority for a binding + action over the FIVE
   *  states. REUSES the frozen evaluateChannelAction (ONE component) + the
   *  store expiry (BC05) + the device availability + the approval flag +
   *  the AUTH-06 live recheck for the tool dimension.
   *
   *  P17-R02 (ADDITIVE): the optional `sim` parameter carries an ISOLATED
   *  simulated document — the preview evaluates the AFTER state over the
   *  SIMULATED document, NEVER over the live store (zero persistent
   *  mutations by construction). ABSENT => the LIVE store (unchanged R01
   *  behaviour). The EXPLICIT per-principal record policy TAKES PRECEDENCE
   *  over the host resolver when present — the SAME rule in the live and
   *  the simulated evaluation (the preview's after-state and the
   *  post-application state CANNOT diverge on this dimension, BC03). */
  effectiveAuthority(input: P17EffectiveAuthorityInput, sim?: { readonly doc?: P17PolicyDocument }): P17EffectiveAuthority {
    const now = this.#now();
    const principalId = derivePrincipal(input.binding);

    // The record source: the ISOLATED simulated document (the preview path)
    // or the LIVE store (the default). A corrupt store fails closed.
    let doc: P17PolicyDocument;
    if (sim?.doc !== undefined) {
      doc = sim.doc;
    } else {
      try {
        doc = this.#opts.store.read();
      } catch {
        return { state: "not_verifiable", principalId, reason: "the administration-policy store is corrupt — the state is NOT verifiable (fail closed)" };
      }
    }
    const record = P17AdminPolicyStore.findByPrincipal(doc, principalId);

    // The channel policy: the EXPLICIT per-principal record policy TAKES
    // PRECEDENCE over the host resolver when present. NOT-VERIFIABLE: an
    // absent / unreadable policy fails closed — absence NEVER degrades to
    // allow.
    const policy = record?.policy ?? (this.#opts.policyFor ? this.#opts.policyFor(input.binding) : undefined);
    if (policy === undefined) {
      return { state: "not_verifiable", principalId, reason: "no applicable policy for the binding (fail closed — the state is NOT verifiable)" };
    }

    // The frozen channel decision (the channel-authority component).
    const req: ChannelActionRequest = {
      binding: input.binding,
      action: input.action,
      ...(input.recipients !== undefined ? { recipients: input.recipients } : {}),
      ...(input.device !== undefined ? { device: input.device } : {}),
    };
    const decision = evaluateChannelAction(req, policy, this.#opts.associations ?? []);

    // BC05: an EXPIRED temporary concession is NEVER active — refusal even
    // with the browser open (evaluated from the durable record; a restart
    // re-derives the SAME refusal).
    if (record !== undefined && !P17AdminPolicyStore.isActive(record, now)) {
      return {
        state: "authorized_but_unavailable",
        principalId,
        channelDecision: decision,
        reason: "the temporary concession expired at " + record.expiresAt + " — the capability is EXPLICITLY unavailable (BC05; refused even with the browser open + after a restart)",
      };
    }

    if (!decision.admitted) {
      // DENIED: the frozen explicit refusal code is carried verbatim.
      return { state: "denied", principalId, denial: decision.denial, channelDecision: decision, reason: decision.reason };
    }

    // APPROVAL-NECESSARY (BC03/BC05 presentation): the record is explicitly
    // subordinate to an approval step. HONEST LIMIT (R03 — documented,
    // NEVER simulated): the approval CONSUMPTION enforcement (requesting
    // principal / action+args / resource-recipient / temporal validity /
    // current approver authority / consumption) is NOT wired (BC05: without
    // enforcement => explicit unavailability + documentation; the W10
    // execution-side witness lands in R04/R05); this state is presented
    // EXPLICITLY and the surface NEVER treats it as granted.
    if (record?.requiresApproval === true) {
      return { state: "approval_necessary", principalId, channelDecision: decision, reason: "the record is subordinate to an approval step (PRESENTATION state; the execution-side consumption enforcement lands in R03 — recorded, never simulated)" };
    }

    // Device availability: a bound device that is OFFLINE => the capability
    // is authorized-but-unavailable.
    const devId = input.device ?? input.binding.device;
    if (devId !== undefined) {
      const dev = this.#opts.devices.all().find((d) => d.id === devId);
      if (dev !== undefined && dev.status !== "connected") {
        return { state: "authorized_but_unavailable", principalId, channelDecision: decision, reason: "the bound device '" + devId + "' is OFFLINE — the capability is authorized-but-unavailable" };
      }
    }

    // The AUTH-06 tool dimension (when the action maps to a device tool):
    // the EXISTING dispatch gate revalidates at USE time (no second gate).
    if (input.toolDimension !== undefined) {
      // P17-R09 (BC10) — TOOL AUTHORITY COMPOSITION (OPT-IN seam). ABSENT
      // => the R01-R08 baseline stands byte-identically: the UNBOUND gate
      // recheck fails closed (AUTH-F02 — no authenticated principal bound
      // to the dispatch gate) and the tool dimension can NEVER produce a
      // verified positive authorization when the principal is missing
      // (the confirmed limitation; the fail-closed behaviour is correct
      // as the temporary protection). PRESENT => the composition uses the
      // authority construction path ALREADY AVAILABLE in the runtime
      // (createDispatchGate over the SAME GrantsStore — the SAME
      // construction the governed runtime uses), bound to the
      // HOST-VERIFIED identity of the evaluated subject.
      if (this.#toolAuthorityComposition) {
        // 1. The evaluated subject is resolved through the HOST-VERIFIED
        //    perimeter (the SAME canonical-field matching as the RPC
        //    consultation): the caller-provided binding is a SELECTION —
        //    the HOST-SIDE binding object is what the composition
        //    evaluates. Out-of-perimeter => the principal is UNRESOLVABLE
        //    => an EXPLICIT fail-closed refusal (the tool authority is
        //    NEVER composed for an unverified subject).
        const hostBinding = (this.#opts.bindings ?? []).find(
          (hb) => canonicalBindingKey(hb) === canonicalBindingKey(input.binding),
        );
        if (hostBinding === undefined) {
          return {
            state: "not_verifiable",
            principalId,
            channelDecision: decision,
            reason: "the evaluated subject is NOT part of the host-verified binding perimeter — the principal is UNRESOLVABLE and the tool authority is NEVER composed (fail closed)",
          };
        }
        // 2. The HOST-VERIFIED identity of the evaluated SUBJECT (the
        //    interlocutor): derivePrincipal over the HOST-SIDE binding
        //    (FROZEN canonicalization — NEVER a synthetic principal). The
        //    ADMINISTRATOR does NOT implicitly transfer their own
        //    authority to the recipient: the operator governs ONLY the
        //    administrative act (authorizeOperator — BC01 step 1) and is
        //    NEVER the gate principal.
        const subjectPrincipal = derivePrincipal(hostBinding);
        // 3. The EXISTING authority-construction path, bound to the
        //    SUBJECT's host-verified identity. The EFFECTIVE GRANT is the
        //    GrantsStore entry, LIVE-rechecked at USE time (AUTH-06 — no
        //    cache; a revocation between preview and use is honoured).
        const subjectGate = createDispatchGate(this.#opts.grants, { principalId: subjectPrincipal });
        const reval = subjectGate.revalidate(input.toolDimension.deviceId, input.toolDimension.tool);
        if (!reval.authorized) {
          return {
            state: "denied",
            principalId,
            denial: "AUTH-06",
            channelDecision: decision,
            toolComposition: {
              subjectPrincipalId: subjectPrincipal,
              targetDeviceId: input.toolDimension.deviceId,
              tool: input.toolDimension.tool,
              grantPresent: false,
            },
            reason: "the tool-authority composition refused: AUTH-06 dispatch recheck denied — " + (reval.reason ?? "not authorized") + " (subject '" + subjectPrincipal + "'; device '" + input.toolDimension.deviceId + "'; tool '" + input.toolDimension.tool + "'; the effective grant is the LIVE GrantsStore entry, rechecked at use time)",
          };
        }
        // The VERIFIED POSITIVE authorization (impossible in the baseline
        // when the principal was missing): the subject's host-verified
        // identity + the favourable record policy + the active record +
        // the available device + the LIVE effective grant.
        return {
          state: "granted",
          principalId,
          channelDecision: decision,
          toolComposition: {
            subjectPrincipalId: subjectPrincipal,
            targetDeviceId: input.toolDimension.deviceId,
            tool: input.toolDimension.tool,
            grantPresent: true,
          },
          reason: "the tool-authority composition VERIFIED a positive authorization: the subject '" + subjectPrincipal + "' (the HOST-VERIFIED identity of the evaluated interlocutor — the operator's authority is NOT transferred) is granted the tool '" + input.toolDimension.tool + "' on device '" + input.toolDimension.deviceId + "' (the effective grant is the LIVE GrantsStore entry, AUTH-06 rechecked at use time; the ceiling + further governed restrictions stand: the record policy, the concession expiry, the device availability)",
        };
      }
      // The baseline (seam ABSENT): the UNBOUND gate recheck fails closed
      // (AUTH-F02) — the R01-R08 behaviour stands byte-identically.
      const reval = this.#gate.revalidate(input.toolDimension.deviceId, input.toolDimension.tool);
      if (!reval.authorized) {
        return { state: "denied", principalId, denial: "AUTH-06", channelDecision: decision, reason: "AUTH-06 dispatch recheck refused: " + (reval.reason ?? "not authorized") };
      }
    }

    return { state: "granted", principalId, channelDecision: decision, reason: "admitted under the explicit policy; the record is active; the capability is available; the AUTH-06 recheck passes" };
  }

  // ------------------------------------------------------------------
  // BC01: the verified application (the full ordered sequence).
  // ------------------------------------------------------------------

  /** Apply a confirmed proposal (BC01 steps 1-10 in ONE synchronous
   *  boundary). The preview handle is VERIFIED by independent recomputation
   *  (BC02); the version is checked by the store CAS (BC06). */
  apply(proposal: P17Proposal, preview: P17Preview, operator: string): Result<{ document: P17PolicyDocument; auditIncomplete: boolean; invalidated: boolean }> {
    // 1. Operator auth (re-reviewed HERE — the same boundary as the write).
    const auth = this.authorizeOperator(operator);
    if (!auth.ok) return auth;

    // 3. Acquire the current authoritative state.
    let doc: P17PolicyDocument;
    try {
      doc = this.#opts.store.read();
    } catch (err) {
      return { ok: false, code: "store_corrupt", reason: String(err instanceof Error ? err.message : err) };
    }

    // 2. Validate the proposal (BC04 owner protections).
    const validated = this.validateProposal(proposal, operator, doc);
    if (!validated.ok) return validated;

    // 4. Verify the preview correspondence (independent recomputation).
    const verified = this.verifyPreview(preview, proposal, operator);
    if (!verified.ok) return verified;

    // 5. RE-REVIEW the admin authority (BC01: the re-review and the write
    //    share the SAME concurrency boundary — the host-authorized set is
    //    re-read through the getter right before the CAS).
    const reauth = this.authorizeOperator(operator);
    if (!reauth.ok) return reauth;

    // 6. Invariants + expected version: the CAS (the version check + the
    //    write share the SAME synchronous boundary — BC01).
    const nextEntries = this.computeNextEntries(doc, proposal);
    const outcome = this.#opts.store.applyIfVersion(verified.value.expectedVersion, nextEntries, operator);
    if (!outcome.applied) {
      // BC06: CAS conflict => refusal + a NEW preview; a write failure
      // BEFORE the rename => the previous policy is PRESERVED.
      return { ok: false, code: outcome.code === "version_conflict" ? "version_conflict" : outcome.code === "invalid_document" ? "proposal_invalid" : outcome.code === "store_corrupt" ? "store_corrupt" : "write_failed", reason: outcome.reason };
    }

    // 8. Durable correlated audit (ONE event correlating proposal + preview
    //    + version; an audit failure is a VISIBLE anomaly — BC06).
    const auditIncomplete = !this.#noteAudit("p17.policy_applied", {
      operator,
      proposalHash: verified.value.proposalHash,
      previewId: preview.previewId,
      version: outcome.document.version,
      contentHash: outcome.document.contentHash,
    });

    // 9. Re-read the actual state (the authoritative re-read — a lost
    //    response is reconciled by re-reading, NEVER by replaying).
    const actual = this.#opts.store.read();

    // 10. Invalidate the projections (the host-authenticated direction).
    const invalidated = this.#pushInvalidation("policy_applied", operator);

    return { ok: true, value: { document: actual, auditIncomplete, invalidated } };
  }

  /** Explicit revocation (BC04: revocation is EXPLICIT and reachable — the
   *  SAME ordered apply path; the last-admin-path protection applies). */
  revoke(target: string, preview: P17Preview, operator: string): Result<{ document: P17PolicyDocument; auditIncomplete: boolean; invalidated: boolean }> {
    let doc: P17PolicyDocument;
    try {
      doc = this.#opts.store.read();
    } catch (err) {
      return { ok: false, code: "store_corrupt", reason: String(err instanceof Error ? err.message : err) };
    }
    const record = doc.entries.find((e) => e.id === target);
    if (!record) return { ok: false, code: "proposal_invalid", reason: "no record with id '" + target + "' — nothing to revoke" };
    return this.apply({ target, principalId: record.principalId, profile: record.profile, revoke: true }, preview, operator);
  }

  /** The deterministic next-entries computation for a proposal (the SAME
   *  function the apply CAS path uses). The R02 preview reuses it to build
   *  the ISOLATED simulated document — it NEVER writes anything. */
  computeNextEntries(doc: P17PolicyDocument, proposal: P17Proposal): P17PolicyEntry[] {
    if (proposal.revoke) {
      return doc.entries.filter((e) => e.id !== proposal.target && e.principalId !== (proposal.principalId ?? ""));
    }
    const entry: P17PolicyEntry = {
      id: proposal.target,
      principalId: proposal.principalId ?? proposal.target,
      profile: proposal.profile ?? "contact",
      ...(proposal.policy !== undefined ? { policy: proposal.policy } : {}),
      ...(proposal.expiresAt !== undefined ? { expiresAt: proposal.expiresAt } : {}),
      ...(proposal.requiresApproval !== undefined ? { requiresApproval: proposal.requiresApproval } : {}),
      ...(proposal.note !== undefined ? { note: proposal.note } : {}),
    };
    const others = doc.entries.filter((e) => e.id !== proposal.target && e.principalId !== entry.principalId);
    return [...others, entry];
  }

  // ------------------------------------------------------------------
  // BC06: the audit discipline (the visible anomaly + reconciliation).
  // ------------------------------------------------------------------

  #noteAudit(event: string, meta: Record<string, unknown>): boolean {
    if (!this.#opts.audit) return true;
    try {
      this.#opts.audit.note(event, meta);
      return true;
    } catch {
      // BC06: write ok but audit incomplete => a VISIBLE anomaly (the
      // reconciliation surface re-emits it; the anomaly is NEVER silent).
      this.#anomalies.push({ at: this.#now(), event, meta, reason: "audit sink threw" });
      return false;
    }
  }

  #anomalies: Array<{ at: number; event: string; meta: Record<string, unknown>; reason: string }> = [];

  /** BC06: the VISIBLE anomaly list (an operator-facing reconciliation
   *  surface: write ok but audit incomplete). */
  pendingAuditAnomalies(): readonly { at: number; event: string; meta: Record<string, unknown>; reason: string }[] {
    return [...this.#anomalies];
  }

  /** BC06: verifiable reconciliation — re-emit every pending anomaly; the
   *  outcome is OBSERVABLE (reconciled + remaining counts). */
  reconcileAuditAnomalies(): { reconciled: number; remaining: number } {
    const pending = this.#anomalies;
    this.#anomalies = [];
    let reconciled = 0;
    for (const a of pending) {
      try {
        this.#opts.audit?.note(a.event, a.meta);
        reconciled++;
      } catch {
        this.#anomalies.push(a);
      }
    }
    return { reconciled, remaining: this.#anomalies.length };
  }

  // ------------------------------------------------------------------
  // BC04: the host-authenticated invalidation direction.
  // ------------------------------------------------------------------

  /** Push an invalidation event. The operator is the runtime-authenticated
   *  operator; the gate field is RE-RESOLVED host-side (the getter). The
   *  event carries NO client-declared administrative state. */
  invalidate(reason: string, operator: string): Result<P17InvalidationEvent> {
    const auth = this.authorizeOperator(operator);
    if (!auth.ok) return auth;
    if (!P17_INVALIDATION_REASONS.includes(reason as P17InvalidationReason)) {
      return { ok: false, code: "invalidation_reason_unknown", reason: "invalidation reason '" + String(reason) + "' is not in the host vocabulary" };
    }
    const event: P17InvalidationEvent = {
      at: this.#now(),
      reason,
      operator,
      gateIdentities: this.#effectiveIdentities().length,
    };
    this.#noteAudit("p17.invalidation", { operator, reason, gateIdentities: event.gateIdentities });
    this.#opts.pushInvalidation?.(event);
    return { ok: true, value: event };
  }

  #pushInvalidation(reason: string, operator: string): boolean {
    const event: P17InvalidationEvent = {
      at: this.#now(),
      reason,
      operator,
      gateIdentities: this.#effectiveIdentities().length,
    };
    try {
      this.#opts.pushInvalidation?.(event);
      return true;
    } catch {
      return false;
    }
  }
}
