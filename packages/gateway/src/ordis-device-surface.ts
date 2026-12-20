// F-001 Tranche F — the governed device surface (GF-1 / GF-6).
//
// ADDITIVE seam over the EXISTING primitives (CONTRACT-FREEZE-F001 §1,
// §4): the device identity comes EXCLUSIVELY from the EXISTING
// PairingStore record (host-assigned id; the secret stored ONLY as a
// sha256 hash — F-N03) and the lifecycle is OBSERVED through the
// EXISTING device registry. NO second identity store, NO new trust
// semantics, NO re-shaped registerDevice seam, NO new subsystem.
//
// Opt-in discipline (A-3 / development_only_opt_in REQUIRED): the
// surface is composed ONLY behind the EXPLICIT deviceGoverned opt-in;
// with the opt-in OFF the Gateway NEVER consults it => the legacy
// device path stays bit-identical (an install NEVER governed keeps the
// baseline — legacy_default PRESERVE).
//
// Frozen properties honoured here (CONTRACT-FREEZE-F001 §4 / F-S04):
//  - the redemption/revocation persistence discipline lives in the
//    EXISTING PairingStore (localized hardening — a second store is
//    FORBIDDEN);
//  - revocation is TERMINAL and closes admission to future operations,
//    INCLUDING from already-open connections (use-time re-derivation);
//  - shutdown / disconnect are NOT terminal identity revocations;
//  - recovery is explicit: the surface re-derives from durable state
//    and NEVER blind-resends (F-06).

import type { PairingStore, Registry, DeviceRuntime, GrantsStore } from "@o-harness/core";
import { SCOPE_FOR_METHOD } from "@o-harness/core";

/** The FROZEN identity lifecycle states (CONTRACT-FREEZE-F001 §4).
 *  `pairing_code_issued` is represented by the durable one-time code
 *  record (codes store: TTL + bounded attempts) and PRECEDES any
 *  device id; the remaining states are bound to the EXISTING records:
 *  paired (the pairing record) / registered (the device registry —
 *  OBSERVABLE, NOT authority) / revoked (TERMINAL: revokedAt + secret
 *  deletion, durably represented). */
export type GovernedDeviceLifecycleState = "pairing_code_issued" | "paired" | "registered" | "revoked";

/** The observable state of a governed device surface: EXPLICIT (no
 *  silent failure). The device secret material is NEVER present. */
export interface DeviceHealth {
  readonly lifecycle: GovernedDeviceLifecycleState | null;
  readonly paired: boolean;
  readonly registered: boolean;
  readonly revoked: boolean;
  readonly detail: string;
}

/** The governed operational surface of ONE device (CONTRACT-FREEZE-
 *  F001 §1 — the frozen shape, honoured additively). */
export interface GovernedDeviceSurface {
  readonly deviceId: string; // host-assigned; NEVER device-chosen authority
  readonly pairingRef: string; // the PairingStore record id (scopes + secretHash)
  readonly declaredCapabilities: readonly string[]; // NAMED scopes — a SELECTOR, NEVER a grant
  health(): DeviceHealth; // observable state; explicit errors (no silent failure)
}

/** An identity resolution outcome: the bound id, or an explicit refusal. */
export interface GovernedIdentityResolution {
  ok: boolean;
  deviceId?: string;
  reason?: string;
}

/** An admission outcome: admitted, or an explicit refusal reason. */
export interface GovernedAdmission {
  ok: boolean;
  reason?: string;
}

/** The minimal auth-context shape the surface consults (the Gateway's
 *  own context is structurally compatible — NO import cycle). */
interface AuthCtxLike { admin?: boolean; deviceId?: string; sessionKey?: string }

/** The TYPED effective authority (F-S02): the typed resolution over the
 *  FOUR DISTINCT vocabularies — SCOPE_FOR_METHOD (RPC scopes) /
 *  PairedDevice.scopes / GrantsStore grants / the principal policy. NEVER a
 *  literal string intersection (the V02 interpretive clause: "intersection"
 *  ALWAYS denotes the AU-5 ceiling discipline over TYPED authorizations — a
 *  grants entry is a permission WITHIN the ceiling, never a way to exceed
 *  it). An empty effective => REFUSE (conservative refusal of an unfunded
 *  capability — the D-W01 discipline). */
export interface EffectiveAuthority {
  readonly permitted: boolean;
  readonly reason: string;
  /** mappedScope === "*" — an UNMAPPED method fails closed (admin-only). */
  readonly unmapped: boolean;
  /** the mapped scope is satisfied by the device's paired scopes (the
   *  EXISTING scope hierarchy admin ⊇ write ⊇ read — REUSED discipline). */
  readonly scopeAuthorized: boolean;
  /** a CURRENT grant exists for the target + capability (vocabulary c). */
  readonly grantCurrent: boolean;
  /** vocabulary (d): the SOURCE principal's role policy — an INDEPENDENT
   *  typed derivation from the host-assigned pairing scopes through the
   *  EXISTING scope-policy hierarchy discipline (admin ⊇ write ⊇ read).
   *  NEVER the raw paired-scope array (the collapse is REFUSED — the four
   *  vocabularies stay DISTINCT) and NEVER influenced by the target's
   *  grants (a grants entry is a permission WITHIN the ceiling — the AU-5
   *  discipline; NO new policy store, NO new IAM). */
  readonly principalPolicy: readonly string[];
  /** the operation is within the principal policy ceiling. */
  readonly policyCovers: boolean;
}

/** The FROZEN CapabilityResolution shape (CONTRACT-FREEZE-F001 §2). The four
 *  vocabularies are DISTINCT fields — NEVER conflated, NEVER a literal
 *  string intersection. */
export interface CapabilityResolution {
  readonly method: string;
  readonly mappedScope: string;
  readonly deviceScopes: readonly string[];
  readonly deviceGrants: readonly string[];
  readonly effective: EffectiveAuthority;
}

/** The input of the typed authority resolution (F-S02). */
export interface TypedAuthorityInput {
  readonly method: string;
  /** the SOURCE device (the authenticated pairing id). */
  readonly callerDeviceId: string;
  /** the TARGET device (A→B); absent = the gateway/Ordis itself. */
  readonly targetDeviceId?: string;
  /** the exact capability required on the target. */
  readonly capability?: string;
  /** the EXISTING scope resolution for the method (the gateway feeds it to
   *  PRESERVE the Tranche D scoped-read exceptions); absent =>
   *  SCOPE_FOR_METHOD[method] (unmapped => "*" fail-closed). */
  readonly requiredScope?: string;
}

/** The ADDITIVE governed-origin marker threaded from a device-facing entry
 *  point into the host callDevice seam (F-S02): the authenticated device
 *  that ORIGINATED the operation. Its PRESENCE (governed mode only) subjects
 *  the call to the typed A→B resolution; its ABSENCE on a host/admin entry
 *  keeps the baseline (the device governance NEVER degrades the brain —
 *  central_authority + legacy_default PRESERVE). */
export interface GovernedCallOrigin {
  readonly callerDeviceId: string;
  /** the EXISTING scope resolution for the RPC method that initiated the
   *  device→device call (the gateway feeds it — PRESERVES the Tranche D
   *  scoped-read exceptions; an unmapped method => "*" fail-closed). The
   *  #callDevice-level method (e.g. "exec"/"fs.read") is NOT the
   *  SCOPE_FOR_METHOD key — the RPC method (e.g. "device.exec") is. */
  readonly requiredScope: string;
}

/** The A→B resolution outcome (the seven elements) + the pre-dispatch
 *  re-validation (element 7). */
export interface GovernedABResolution {
  readonly ok: boolean;
  readonly reason?: string;
  readonly resolution?: CapabilityResolution;
  /** element 7: RE-derive the authority from the LIVE state immediately
   *  BEFORE the ACTUAL dispatch. A state change between the resolution and
   *  the dispatch => the re-validation REFUSES (fail closed). */
  revalidate(): { ok: boolean; reason?: string };
}
export interface GovernedDeviceRegistryOptions {
  /** The EXISTING pairing primitive (REUSED — a second store is FORBIDDEN). */
  pairing: PairingStore;
  /** The EXISTING device registry (REUSED — observation ONLY). */
  registry: Registry;
  /** The EXISTING audit sink (the registrations + refusals are audited). */
  audit: (event: string, meta: Record<string, unknown>) => void;
  /** The bounded per-device in-flight admission window (backpressure
   *  bound; default 8 — NO unbounded buffer). */
  maxInFlightPerDevice?: number;
  /** F-S02 (additive): the EXISTING GrantsStore — the grant vocabulary (a grant
   *  tied to a specific device AND tool), REUSED UNCHANGED. ABSENT => the grant
   *  vocabulary resolves to EMPTY (any operation that REQUIRES a grant fails
   *  closed — NO silent permissive baseline). */
  grants?: GrantsStore;
}

const DEFAULT_MAX_IN_FLIGHT_PER_DEVICE = 8;

/** The governed device surface registry: identity provenance (F-S01),
 *  use-time admission (F-CE-17 / F-S04), lifecycle observability (F-06)
 *  + bounded backpressure. EVERYTHING is derived from the EXISTING
 *  durable records — the class holds NO identity state of its own (the
 *  in-flight counters are operational state, never identity). */
export class GovernedDeviceRegistry {
  #pairing: PairingStore;
  #registry: Registry;
  #audit: (event: string, meta: Record<string, unknown>) => void;
  #maxInFlight: number;
  #grants: GrantsStore | undefined;
  #inFlight = new Map<string, number>();

  constructor(opts: GovernedDeviceRegistryOptions) {
    this.#pairing = opts.pairing;
    this.#registry = opts.registry;
    this.#audit = opts.audit;
    const bound = opts.maxInFlightPerDevice;
    this.#maxInFlight = typeof bound === "number" && Number.isInteger(bound) && bound > 0 ? bound : DEFAULT_MAX_IN_FLIGHT_PER_DEVICE;
    this.#grants = opts.grants;
  }

  /** F-S01 — the /node registration identity: in governed mode the
   *  identity comes EXCLUSIVELY from the authenticated pairing. A
   *  device-authenticated connection registers under ITS pairing id; a
   *  Hello claiming a DIFFERENT id is an identity substitution and is
   *  REFUSED. A host-driven registration (no device pairing on the
   *  connection) may name an id, but it can NEVER hijack an identity
   *  bound to another live connection. */
  resolveNodeIdentity(input: { authCtx?: AuthCtxLike; claimedId?: string; conn: unknown; currentId?: string }): GovernedIdentityResolution {
    const authDeviceId = this.#authenticatedDeviceId(input.authCtx);
    if (authDeviceId) {
      if (input.claimedId && input.claimedId !== authDeviceId) {
        return {
          ok: false,
          reason: "F-S01: the /node registration claims the identity '" + input.claimedId + "' but the authenticated pairing identity is '" + authDeviceId + "' — identity substitution REFUSED (the authenticated pairing is the ONLY identity source; NO Hello replaces another device's identity)",
        };
      }
      return { ok: true, deviceId: authDeviceId };
    }
    if (input.claimedId) {
      const existing = this.#registry.get(input.claimedId);
      if (existing && existing.conn !== undefined && existing.conn !== input.conn) {
        return {
          ok: false,
          reason: "F-S01: the /node registration claims the identity '" + input.claimedId + "' which is bound to another live connection — identity substitution REFUSED (fail closed)",
        };
      }
    }
    // Host-driven registration without a claimed id: the host assigns a
    // fresh id (the caller NEVER chooses it). `undefined` => the Gateway
    // generates the host-assigned id.
    return { ok: true, deviceId: input.claimedId ?? input.currentId };
  }

  /** F-S01 — the device.tools.offer identity: a device caller can NEVER
   *  offer tools under another device's identity; the host-driven offer
   *  path keeps the baseline resolution (the host passes the target). */
  resolveToolOfferIdentity(input: { authCtx?: AuthCtxLike; claimedId?: unknown }): GovernedIdentityResolution {
    const authDeviceId = this.#authenticatedDeviceId(input.authCtx);
    const claimed = typeof input.claimedId === "string" && input.claimedId ? input.claimedId : undefined;
    if (authDeviceId) {
      if (claimed && claimed !== authDeviceId) {
        return {
          ok: false,
          reason: "F-S01: device.tools.offer claims the identity '" + claimed + "' but the authenticated pairing identity is '" + authDeviceId + "' — a tool offer can NEVER substitute the identity of another device (REFUSED)",
        };
      }
      return { ok: true, deviceId: authDeviceId };
    }
    return { ok: true, deviceId: claimed ?? "local" };
  }

  /** F-CE-17 / F-S04(c) — the use-time admission: the authority is
   *  RE-DERIVED from the durable pairing record at EVERY operation — a
   *  revoked device is refused EVEN over an already-open connection; a
   *  registration without a pairing record confers NOTHING. */
  admitOperation(deviceId: string, method: string): GovernedAdmission {
    const record = this.#pairing.get(deviceId);
    if (!record) {
      return { ok: false, reason: "F-N01/F-CE-01: device '" + deviceId + "' has NO pairing record — a registration alone confers ZERO governed operations (the method '" + method + "' is REFUSED; fail closed)" };
    }
    if (record.revokedAt) {
      return { ok: false, reason: "F-06/F-CE-17: device '" + deviceId + "' is REVOKED (terminal; durably represented) — admission to future operations is CLOSED at use time, INCLUDING from already-open connections (the method '" + method + "' is REFUSED)" };
    }
    if (!record.secretHash) {
      return { ok: false, reason: "F-N03: device '" + deviceId + "' carries NO device secret material — an absent/invalid secret confers NO activation (fail closed)" };
    }
    // F-R08 (R08.2): the ADMISSION INVARIANT -- NO governed operation
    // originating from a device is admitted WITHOUT durable governed
    // provenance. The marker (governedAt) is persisted at governed
    // registration (R08.1) / governed pairing. A device reaching an
    // admission path WITHOUT it (legacy-paired with governance activated
    // since, or an admission path INDEPENDENT of the /node registration)
    // gets PRIOR DURABLE MATERIALIZATION (B3.4): the marker is
    // materialized BEFORE admission and verified durable; a
    // materialization failure (persistence unavailable) is an explicit
    // REFUSAL (fail closed). Never-governed installs (the governed
    // surface is absent) and host/admin operations NEVER reach this gate.
    if (!record.governedAt) {
      try {
        this.#pairing.markGoverned(deviceId);
      } catch (err) {
        return { ok: false, reason: "F-R08/R08.2: device '" + deviceId + "' has NO durable governed provenance (governedAt) AND it could NOT be materialized (" + String(err instanceof Error ? err.message : err) + ") -- the governed operation (the method '" + method + "') is REFUSED (fail closed)" };
      }
      if (!this.#pairing.get(deviceId)?.governedAt) {
        return { ok: false, reason: "F-R08/R08.2: device '" + deviceId + "' governed-provenance materialization did NOT produce a durable marker -- the governed operation (the method '" + method + "') is REFUSED (fail closed)" };
      }
    }
    return { ok: true };
  }

  /** Bounded backpressure: the per-device in-flight admission window —
   *  a bounded set of admitted operations (NO unbounded buffer). An
   *  acquisition beyond the bound REFUSES (fail closed). */
  tryAcquireAdmission(deviceId: string): boolean {
    const n = this.#inFlight.get(deviceId) ?? 0;
    if (n >= this.#maxInFlight) return false;
    this.#inFlight.set(deviceId, n + 1);
    return true;
  }

  releaseAdmission(deviceId: string): void {
    const n = this.#inFlight.get(deviceId) ?? 0;
    if (n <= 1) this.#inFlight.delete(deviceId);
    else this.#inFlight.set(deviceId, n - 1);
  }

  /** An in-flight count observation (the bounded window state). */
  inFlightCount(deviceId: string): number {
    return this.#inFlight.get(deviceId) ?? 0;
  }

  /** The lifecycle state of a device id, derived from the EXISTING
   *  durable records (NO new state machine). `null` => the identity
   *  does not exist in the governed lifecycle (no pairing record, no
   *  registration). */
  lifecycleOf(deviceId: string): GovernedDeviceLifecycleState | null {
    const record = this.#pairing.get(deviceId);
    if (record) {
      if (record.revokedAt) return "revoked"; // TERMINAL — overrides every earlier state
      if (this.#registry.get(deviceId)) return "registered"; // OBSERVABLE — NOT authority
      return "paired";
    }
    if (this.#registry.get(deviceId)) return "registered";
    return null;
  }

  /** The governed surface for a device: exists ONLY for a CURRENT,
   *  non-revoked pairing record (the host-assigned identity). An
   *  unpaired registration has NO governed surface (registration alone
   *  confers NOTHING); a revoked device has NO surface (terminal). */
  surfaceFor(deviceId: string): GovernedDeviceSurface | null {
    const record = this.#pairing.get(deviceId);
    if (!record || record.revokedAt) return null;
    const pairingRef = record.id;
    const reg = this.#registry.get(pairingRef);
    const declared = reg && Array.isArray(reg.capabilities) ? Object.freeze([...reg.capabilities]) : Object.freeze([]);
    return {
      deviceId: pairingRef,
      pairingRef,
      declaredCapabilities: declared,
      health: () => this.#healthFor(pairingRef),
    };
  }

  /** ADDITIVE governed observation over the EXISTING registration
   *  seams: the note records the registration WITH its pairing
   *  provenance (a registered-but-unpaired device is listed as
   *  unpaired). The registration confers observation ONLY — NO
   *  authority (F-N01). The secret material is NEVER present (F-N03). */
  noteRegistration(dev: DeviceRuntime): void {
    const record = this.#pairing.get(dev.id);
    try {
      this.#audit("device.governed_registration", {
        deviceId: dev.id,
        kind: dev.kind,
        paired: !!record && !record.revokedAt,
        revoked: !!record && !!record.revokedAt,
        lifecycle: this.lifecycleOf(dev.id),
      });
    } catch { /* the audit sink must never break the registration path */ }
  }

  // ========================================================================
  // F-S02 — TYPED AUTHORITY RESOLUTION + the A→B contract (additive). The
  // four vocabularies (SCOPE_FOR_METHOD / PairedDevice.scopes / GrantsStore
  // grants / the principal policy) are DISTINCT and NEVER conflated; the
  // effective authority is a TYPED resolution over them — NEVER a literal
  // string intersection (the V02 interpretive clause).
  // ========================================================================

  /** The EXISTING scope hierarchy (admin ⊇ write ⊇ read) — REUSED from the
   *  #checkScope discipline (NO new IAM). An unmapped "*" scope is NEVER
   *  satisfied (fail closed). */
  #scopeSatisfied(required: string, granted: readonly string[]): boolean {
    if (required === "*") return false;
    if (required === "admin") return granted.includes("admin");
    if (required === "write") return granted.includes("write") || granted.includes("admin");
    if (required === "read") return granted.includes("read") || granted.includes("write") || granted.includes("admin");
    return granted.includes(required);
  }

  /** The principal-policy derivation (vocabulary d): the SOURCE principal's
   *  role policy, derived from the HOST-ASSIGNED pairing scopes through the
   *  EXISTING scope-policy hierarchy discipline (admin ⊇ write ⊇ read — the
   *  SAME derivation the gateway applies for the local-op ceilings). An
   *  EMPTY / unknown scope set derives an EMPTY policy (a deny-all ceiling —
   *  fail closed). Named (non-hierarchy) scopes ride the policy VERBATIM.
   *  NO new policy store, NO new IAM. */
  #principalPolicyFor(deviceScopes: readonly string[]): readonly string[] {
    const policy: string[] = [];
    if (deviceScopes.includes("admin")) policy.push("read", "write", "admin");
    else {
      if (deviceScopes.includes("write")) policy.push("read", "write");
      else if (deviceScopes.includes("read")) policy.push("read");
    }
    for (const s of deviceScopes) {
      if (s !== "admin" && s !== "write" && s !== "read") policy.push(s);
    }
    return Object.freeze([...new Set(policy)]);
  }

  /** The policy-ceiling coverage check (vocabulary d): the mapped scope is
   *  within the SOURCE principal's policy ceiling (hierarchy-aware; an
   *  unmapped "*" is NEVER covered — fail closed). DISTINCT from
   *  #scopeSatisfied (the paired-scope check): the two checks resolve the
   *  two DISTINCT vocabularies ((b) the raw paired scopes / (d) the derived
   *  principal policy) — NEVER the same computation over the same array. */
  #policyCovers(required: string, policy: readonly string[]): boolean {
    if (required === "*") return false;
    if (required === "admin") return policy.includes("admin");
    if (required === "write") return policy.includes("write") || policy.includes("admin");
    if (required === "read") return policy.includes("read") || policy.includes("write") || policy.includes("admin");
    return policy.includes(required);
  }

  /** The current grants for a target + capability (vocabulary c — the
   *  EXISTING GrantsStore, a grant tied to a specific device AND tool). */
  #grantsForTarget(targetDeviceId: string | undefined, capability: string | undefined): readonly string[] {
    if (!this.#grants || !targetDeviceId || !capability) return [];
    try {
      return this.#grants.list(targetDeviceId).filter((g) => g.tool === capability).map((g) => g.tool);
    } catch { return []; }
  }

  /** The TYPED authority resolution (F-S02) over the four DISTINCT
   *  vocabularies. `effective.permitted === false` => REFUSE (the effective
   *  is empty — a conservative refusal of an unfunded capability, the
   *  D-W01 discipline). The four vocabularies are resolved as DISTINCT typed
   *  inputs — NEVER a literal string intersection. */
  resolveAuthority(input: TypedAuthorityInput): CapabilityResolution {
    const record = this.#pairing.get(input.callerDeviceId);
    const pairingValid = !!record && !record.revokedAt && !!record.secretHash;
    const deviceScopes = record && !record.revokedAt ? [...record.scopes] : [];
    const mappedScope = input.requiredScope ?? SCOPE_FOR_METHOD[input.method] ?? "*";
    const unmapped = mappedScope === "*";
    const grantRequired = !!input.targetDeviceId && !!input.capability;
    const deviceGrants = this.#grantsForTarget(input.targetDeviceId, input.capability);
    const grantCurrent = grantRequired ? deviceGrants.length > 0 : true;
    // vocabulary (d): the SOURCE principal's role policy — an INDEPENDENT
    // typed derivation from the host-assigned pairing scopes (the collapse
    // "principalPolicy = deviceScopes" is REFUSED: the four vocabularies
    // stay DISTINCT). The policy is NEVER influenced by the target's grants
    // (a grants entry is a permission WITHIN the ceiling — AU-5; NO new IAM).
    const principalPolicy = this.#principalPolicyFor(deviceScopes);
    const policyCovers = this.#policyCovers(mappedScope, principalPolicy);
    const scopeAuthorized = this.#scopeSatisfied(mappedScope, deviceScopes);
    const permitted = pairingValid && !unmapped && scopeAuthorized && grantCurrent && policyCovers;
    let reason = "";
    if (!permitted) {
      if (!pairingValid) reason = "the source device '"+ input.callerDeviceId + "' has NO current valid pairing (F-N01/F-N03)";
      else if (unmapped) reason = "the method '"+ input.method + "' is UNMAPPED in SCOPE_FOR_METHOD ('*' fail-closed — admin-only)";
      else if (!scopeAuthorized) reason = "the source device lacks the scope '"+ mappedScope + "' required by '"+ input.method + "'";
      else if (!grantCurrent) reason = "NO current grant for the target '"+ String(input.targetDeviceId) + "' + capability '"+ String(input.capability) + "' (conservative refusal of an unfunded capability)";
      else reason = "the operation is outside the source principal's policy ceiling";
    }
    return {
      method: input.method,
      mappedScope,
      deviceScopes: Object.freeze(deviceScopes),
      deviceGrants: Object.freeze([...deviceGrants]),
      effective: { permitted, reason, unmapped, scopeAuthorized, grantCurrent, principalPolicy: Object.freeze([...principalPolicy]), policyCovers },
    };
  }

  /** The A→B request contract (F-S02 — the seven elements) for a
   *  device-originated call to a target device. Returns the resolution + a
   *  `revalidate()` for the pre-dispatch authority re-validation (element
   *  7). An absent target is NEVER substituted (EI-8(c)); a LOCAL handler is
   *  NEVER a device target for a device-originated operation (the host
   *  execution surface is NOT a governed device target). */
  resolveDeviceToDevice(input: {
    readonly callerDeviceId: string;
    readonly targetDeviceId: string;
    readonly method: string;
    readonly capability?: string;
    readonly requiredScope?: string;
  }): GovernedABResolution {
    const cap = input.capability ?? input.method;
    const derive = (): { ok: boolean; reason?: string } => {
      // element 1 — A's current identity + pairing.
      const recA = this.#pairing.get(input.callerDeviceId);
      if (!recA) return { ok: false, reason: "A→B element 1: the source device '"+ input.callerDeviceId + "' has NO pairing record (a registration alone confers NOTHING)" };
      if (recA.revokedAt) return { ok: false, reason: "A→B element 1: the source device is REVOKED (terminal)" };
      if (!recA.secretHash) return { ok: false, reason: "A→B element 1: the source device has NO secret material (F-N03)" };
      // F-BC02 — the INDEPENDENT source principal: the A→B contract requires
      // a source principal DISTINCT from the target principal (distinct
      // devices NEVER automatically share a principal; a device is NEVER
      // its own A→B target — the binding clarification).
      if (input.callerDeviceId === input.targetDeviceId) {
        return { ok: false, reason: "A→B: the source principal and the target principal are the SAME device — the A→B contract requires an INDEPENDENT source principal (distinct devices NEVER automatically share a principal; REFUSED)" };
      }
      // element 6 — B's verified registration/availability.
      const devB = this.#registry.get(input.targetDeviceId);
      if (!devB) return { ok: false, reason: "A→B element 6: the target device '"+ input.targetDeviceId + "' is NOT registered (an absent target is NEVER substituted — EI-8(c))" };
      const recB = this.#pairing.get(input.targetDeviceId);
      if (recB && recB.revokedAt) return { ok: false, reason: "A→B element 6: the target device is REVOKED" };
      // bypass (c): a device-originated operation NEVER dispatches through a
      // LOCAL handler (the host execution surface is NOT a device target).
      if (devB.localHandler) return { ok: false, reason: "a device-originated operation NEVER dispatches through a LOCAL handler (the host execution surface is NOT a governed device target)" };
      // F-BC02 (element 6, target side) — the target pairing EXISTENCE: the
      // target must be a CURRENT paired principal. A registration alone
      // confers ZERO governed authority (F-N01/F-CE-01 applied to the
      // target: an unpaired registration is NEVER a governed A→B target).
      if (!recB) {
        return { ok: false, reason: "A→B element 6: the target device '"+ input.targetDeviceId +"' has NO pairing record — registration alone confers ZERO governed authority (F-N01/F-CE-01: the target must be a CURRENT paired principal; REFUSED)" };
      }
      // elements 2-5 — the typed resolution (mapped scope / paired scopes / grant / policy).
      const res = this.resolveAuthority({ method: input.method, callerDeviceId: input.callerDeviceId, targetDeviceId: input.targetDeviceId, capability: cap, requiredScope: input.requiredScope });
      if (!res.effective.permitted) return { ok: false, reason: res.effective.reason };
      // F-BC02 (element 3) — the target's capability DECLARATION: the exact
      // capability required on target B must be declared on the target
      // through the EXISTING per-device capability vocabulary (Grant {
      // deviceId, tool }) — a capability WITHOUT a matching grant on the
      // target REFUSES invocation (F-02). The declaration is RE-DERIVED
      // from the LIVE GrantsStore (never cached from an earlier resolution).
      if (!res.deviceGrants.includes(cap)) {
        return { ok: false, reason: "A→B element 3: the target device '"+ input.targetDeviceId +"' declares NO capability '"+ cap +"' (a capability WITHOUT a matching grant on the target refuses invocation — F-02; REFUSED)" };
      }
      return { ok: true };
    };
    const first = derive();
    const resolution = this.resolveAuthority({ method: input.method, callerDeviceId: input.callerDeviceId, targetDeviceId: input.targetDeviceId, capability: cap, requiredScope: input.requiredScope });
    if (first.ok) return { ok: true, resolution, revalidate: () => derive() };
    return { ok: false, reason: first.reason ?? "governed A→B authority refused", resolution, revalidate: () => derive() };
  }
  #authenticatedDeviceId(authCtx?: AuthCtxLike): string | undefined {
    if (!authCtx || authCtx.admin) return undefined;
    return typeof authCtx.deviceId === "string" && authCtx.deviceId ? authCtx.deviceId : undefined;
  }

  #healthFor(deviceId: string): DeviceHealth {
    const record = this.#pairing.get(deviceId);
    const dev = this.#registry.get(deviceId);
    const lifecycle = this.lifecycleOf(deviceId);
    const revoked = !!record && !!record.revokedAt;
    const paired = !!record && !record.revokedAt;
    const registered = !!dev;
    let detail: string;
    if (revoked) {
      detail = "REVOKED (terminal; durably represented — revokedAt + secret deletion)";
    } else if (!record) {
      detail = registered
        ? "registered WITHOUT a pairing record — OBSERVABLE ONLY; ZERO governed operations (fail closed)"
        : "identity absent from the governed lifecycle";
    } else {
      detail = registered
        ? "paired + registered (registration is OBSERVABLE — NOT authority; every governed operation re-derives authority at use time)"
        : "paired (not registered yet)";
    }
    return { lifecycle, paired, registered, revoked, detail };
  }
}
