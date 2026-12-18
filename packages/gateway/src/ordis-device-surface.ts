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

import type { PairingStore, Registry, DeviceRuntime } from "@o-harness/core";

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
  #inFlight = new Map<string, number>();

  constructor(opts: GovernedDeviceRegistryOptions) {
    this.#pairing = opts.pairing;
    this.#registry = opts.registry;
    this.#audit = opts.audit;
    const bound = opts.maxInFlightPerDevice;
    this.#maxInFlight = typeof bound === "number" && Number.isInteger(bound) && bound > 0 ? bound : DEFAULT_MAX_IN_FLIGHT_PER_DEVICE;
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
