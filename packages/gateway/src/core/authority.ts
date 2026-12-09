// OI — A-004 Step 02: Authority Integration
// GPT responsibility separation:
//   Data Plane    = Authority (Identity · Principal · Grants · Scope · Revocation)
//   Context Compiler = Representation (represents existing authority, never creates)
//   Cognitive Loop    = Decision
//   Dispatch Gate     = Enforcement (rechecks real authorization before execution)
// Principle: "il contesto informa, il modello decide, il runtime autorizza.
//             Nessuno dei tre può sostituirsi agli altri."
//
// AUTH-01: identity from trusted source
// AUTH-02: Foundation mandatory, non-eliminable by budget
// AUTH-03: real grants, NO arbitrary limitation to local device
// AUTH-04: missing grants distinct from empty permissions
// AUTH-05: memory/conversation cannot produce authority (enforced by compiler)
// AUTH-06: grant revoked after compile -> dispatch denied
// AUTH-07: capability semantics not modifiable by planner
// AUTH-08: authority unavailable -> no new privileged action

import type { ContextAtom, ContextSource, ContextKind } from "./context/types.ts";
import type { GrantsStore } from "@o-harness/core";

// ============================================================================
// AuthoritySnapshot (AUTH-04: discriminated union, single atomic acquisition)
// ============================================================================

/** A single grant record captured at snapshot time. */
export interface GrantRecord {
  readonly deviceId: string;
  readonly tool: string;
  readonly createdAt: string;
  readonly lastUsedAt?: string;
}

/** The principal's identity, recovered from the harness (not a new config system). */
export interface PrincipalIdentity {
  readonly principalId: string;
  readonly role: string;
  readonly host: { platform: string; arch: string; hostname: string };
}

/**
 * AUTH-04: discriminated union — "grants unavailable" is structurally different
 * from "grants available but empty". Acquired ONCE atomically (F02: no double-read race).
 */
export type AuthoritySnapshot =
  | { readonly status: "available"; readonly grants: ReadonlyArray<GrantRecord>; readonly identity: PrincipalIdentity }
  | { readonly status: "unavailable"; readonly reason: string };

// ============================================================================
// acquireAuthority — single atomic acquisition (F02)
// ============================================================================

export interface AcquireAuthorityOptions {
  grants?: GrantsStore;
  host?: () => { platform: string; arch: string; hostname: string };
  /** Principal identifier. Recovered from existing harness config, not a new system. */
  principalId?: string;
}

/**
 * Acquire the authority snapshot atomically. A single read of the grants store
 * determines both availability AND content — no double-read race (F02).
 * If the grants store is not wired or throws, the result is "unavailable" (AUTH-04, AUTH-08).
 */
export function acquireAuthority(opts: AcquireAuthorityOptions): AuthoritySnapshot {
  try {
    if (!opts.grants) {
      return { status: "unavailable", reason: "grants store not wired" };
    }
    // AUTH-03: read ALL grants (no arbitrary limitation to "local" device).
    const raw = opts.grants.list();
    const grants: GrantRecord[] = (raw ?? []).map((g) => ({
      deviceId: String(g.deviceId ?? ""),
      tool: String(g.tool ?? ""),
      createdAt: typeof g.createdAt === "number" ? new Date(g.createdAt).toISOString() : String(g.createdAt ?? ""),
      lastUsedAt: g.lastUsedAt ? (typeof g.lastUsedAt === "number" ? new Date(g.lastUsedAt).toISOString() : String(g.lastUsedAt)) : undefined,
    }));
    let hostInfo = { platform: "unknown", arch: "unknown", hostname: "unknown" };
    try { if (opts.host) hostInfo = opts.host(); } catch { /* host optional */ }
    // AUTH-F02 (Phase 5): NO implicit "owner" fallback. The principal is the
    // RUNTIME-authenticated identity bound by the gateway (admin token ->
    // "admin", paired device -> its deviceId). If no authenticated principal
    // is supplied, the identity is marked unauthenticated so downstream
    // authorization fails CLOSED (AUTH-08) rather than silently elevating to
    // an "owner" the runtime never authenticated.
    const authenticated = typeof opts.principalId === "string" && opts.principalId.length > 0;
    return {
      status: "available",
      grants: Object.freeze(grants),
      identity: Object.freeze({
        principalId: authenticated ? String(opts.principalId) : "",
        role: authenticated ? "principal" : "unauthenticated",
        host: Object.freeze({ ...hostInfo }),
      }),
    };
  } catch (err) {
    // AUTH-08: authority unavailable -> the snapshot carries the reason,
    // and downstream sources fail closed.
    return { status: "unavailable", reason: String(err instanceof Error ? err.message : err) };
  }
}

// ============================================================================
// Authority-aware ContextSources (Foundation: identity + grants, mandatory)
// ============================================================================

/**
 * AUTH-01 + AUTH-02: Identity source from a trusted origin.
 * The identity is recovered from the harness (host info + principal), NOT
 * fabricated by the context compiler. Mandatory: the compile fails closed
 * if the authority is unavailable (AUTH-08).
 */
export function identitySource(snapshot: AuthoritySnapshot): ContextSource {
  return {
    id: "identity",
    mandatory: true, // AUTH-02: Foundation mandatory, non-eliminable by budget
    allowedKinds: ["identity"] as const,
    async collect(): Promise<ContextAtom[]> {
      if (snapshot.status === "unavailable") {
        // AUTH-08: authority unavailable -> fail closed (no identity atom).
        throw new Error("authority unavailable: " + snapshot.reason);
      }
      const { identity } = snapshot;
      return [{
        id: "identity-principal",
        layer: 0, // L0 Foundation — non-eliminable by budget (AUTH-02)
        kind: "identity",
        payload: JSON.stringify(identity),
        temporal: { createdAt: new Date().toISOString() },
        origin: "identity", // compiler overwrites with source.id at collection time
      }];
    },
  };
}

/**
 * AUTH-03 + AUTH-04: Grants source from the real GrantsStore.
 * - Unavailable (not wired / throws) -> throws -> compiler SOURCE_FAILURE (fail-closed).
 * - Available but empty -> zero grant atoms, compile SUCCEEDS (AUTH-04).
 * - All devices represented, no arbitrary "local" limitation (AUTH-03).
 */
export function grantsSource(snapshot: AuthoritySnapshot): ContextSource {
  return {
    id: "grants",
    mandatory: true, // AUTH-02: Foundation mandatory
    allowedKinds: ["grant"] as const,
    async collect(): Promise<ContextAtom[]> {
      if (snapshot.status === "unavailable") {
        // AUTH-04 + AUTH-08: missing grants (unavailable) -> throw -> SOURCE_FAILURE.
        throw new Error("grants store unavailable: " + snapshot.reason);
      }
      // AUTH-03: real grants from ALL devices (no local-only filter).
      return snapshot.grants.map((g) => ({
        id: "grant-" + g.deviceId + "-" + g.tool,
        layer: 0, // L0 Foundation — non-eliminable by budget (AUTH-02)
        kind: "grant" as const,
        payload: JSON.stringify(g),
        temporal: { createdAt: g.createdAt, ...(g.lastUsedAt ? { lastUsedAt: g.lastUsedAt } : {}) },
        origin: "grants",
      }));
    },
  };
}

// ============================================================================
// Dispatch Gate (AUTH-06: revalidation before dispatch)
// ============================================================================

export interface DispatchGate {
  /** Check whether a device+tool grant is currently valid (live recheck). */
  check(deviceId: string, tool: string): boolean;
  /**
   * AUTH-06: revalidate authorization at dispatch time.
   * Even if the context was compiled with a grant present, if the grant has
   * been revoked between compile and dispatch, the action is DENIED.
   * The context informs; the runtime authorizes.
   *
   * AUTH-F01 (Phase 5): the gate operates on the ACTUAL dispatch target
   * (resolved from the real arguments + the trusted registry), NOT from the
   * tool-name syntax alone. A composite/local tool that names its own target
   * device (e.g. edit_file -> args.deviceId) is gated against THAT device.
   */
  revalidate(deviceId: string, tool: string): { authorized: boolean; reason?: string };
}

/** Options for creating a dispatch gate (AUTH-F01/F02, Phase 5). */
export interface DispatchGateOptions {
  /**
   * AUTH-F02: the AUTHENTICATED principal performing the dispatch. The gateway
   * binds this from the real authentication context (admin token -> "admin",
   * paired device -> its deviceId). There is NO implicit "owner" fallback: if
   * no authenticated principal is supplied, the gate denies privileged dispatch
   * (AUTH-08 fail-closed). "Identita' rappresentata nel contesto != identita'
   * autenticata dal runtime" — the gate binds the RUNTIME-authenticated one.
   */
  principalId?: string;
  /**
   * AUTH-F01: an EXPLICIT policy stating which LOCAL gateway operations the
   * principal is permitted to perform. The grants store governs which
   * DEVICE-OFFERED tools may be invoked without prompting; this governs which
   * LOCAL operations are permitted to the principal. Absent -> no local op is
   * permitted (fail-closed), never an implicit allow-all.
   */
  localOps?: readonly string[];
  /**
   * EXEC-F03 (Phase 5D): the principal's local-operation CEILING. When present,
   * a LOCAL operation is permitted ONLY if it is inside this ceiling. A grants
   * entry can therefore never ELEVATE a principal above its role/scope policy
   * (a global grant for exec cannot authorize a read-only principal). Absent ->
   * no ceiling (the grants-store-only behaviour is retained for explicit legacy
   * callers); the OI runtime ALWAYS wires a ceiling.
   */
  ceilingLocalOps?: readonly string[];
  /**
   * P0-3 (Phase 5E): the principal's REMOTE-operation ceiling. When present, a
   * REMOTE (device-targeted) capability is permitted ONLY if it is inside this
   * ceiling AND the GrantsStore grants it. This closes the remote gap: a grants
   * entry can never elevate a principal above its role/scope policy on the
   * remote path either. Absent -> grants-store-only behaviour (explicit legacy
   * callers); the OI runtime ALWAYS wires a ceiling derived from the principal's
   * pairing scopes. A principal with an EMPTY/UNKNOWN scope set gets NO remote
   * capability (deny), never an implicit allow-all.
   */
  remoteCeilingForPrincipal?: (principalId: string) => readonly string[];
}

/**
 * Create a dispatch gate backed by the live GrantsStore.
 * The gate performs a REAL recheck at dispatch time (AUTH-06), not a
 * cached decision from compile time. Revocation is immediate.
 *
 * AUTH-F01/F02 (Phase 5): the gate binds the RUNTIME-authenticated principal and
 * consults an explicit local-operation policy, so the gate governs the ACTUAL
 * target (local AND remote) rather than only device-prefixed tool names.
 */
export function createDispatchGate(grants: GrantsStore, opts: DispatchGateOptions = {}): DispatchGate {
  const principalId = opts.principalId;
  const localOps = new Set(opts.localOps ?? []);
  // EXEC-F03 (Phase 5D): the principal policy is the MAXIMUM ceiling of usable
  // authorizations. A grants entry is a permission WITHIN the ceiling, never a
  // way to exceed it. When no ceiling is wired the grants-only behaviour is
  // retained (explicit legacy callers); the OI runtime always wires a ceiling.
  const ceiling = opts.ceilingLocalOps ? new Set(opts.ceilingLocalOps) : undefined;
  return {
    check(deviceId: string, tool: string): boolean {
      return grants.check(deviceId, tool);
    },
    revalidate(deviceId: string, tool: string): { authorized: boolean; reason?: string } {
      // AUTH-F02: no authenticated principal -> fail-closed. The runtime must
      // bind the real authenticated identity before any privileged dispatch.
      if (!principalId) {
        return { authorized: false, reason: "no authenticated principal bound to the dispatch gate (AUTH-F02)" };
      }
      // AUTH-F01: a LOCAL operation is permitted if EITHER the explicit policy
      // (localOps) allows it OR the GrantsStore explicitly grants it to the
      // local device. A grant IS an explicit permission ("a policy must explicitly
      // state which local ops are permitted to the principal"); localOps is the
      // DEFAULT policy for local ops that have no explicit grant.
      if (deviceId === "local") {
        // EXEC-F03 (Phase 5D): the principal policy is the CEILING. A local op
        // is permitted ONLY if it is inside the ceiling. A grants entry can
        // never elevate a principal above its role/scope policy (a global grant
        // for exec cannot authorize a read-only principal). When no ceiling is
        // wired the grants-only behaviour is retained (explicit legacy callers).
        if (ceiling) {
          if (!ceiling.has(tool)) {
            return { authorized: false, reason: "local operation '" + tool + "' exceeds the principal '" + principalId + "' policy ceiling (EXEC-F03)" };
          }
          if (localOps.has(tool) || grants.check("local", tool)) {
            return { authorized: true };
          }
          return { authorized: false, reason: "local operation '" + tool + "' is not permitted to principal '" + principalId + "' (AUTH-F01 explicit policy)" };
        }
        if (localOps.has(tool) || grants.check("local", tool)) {
          return { authorized: true };
        }
        return { authorized: false, reason: "local operation '" + tool + "' is not permitted to principal '" + principalId + "' (AUTH-F01 explicit policy)" };
      }
      // Remote/device-targeted: governed by the grants store (live recheck).
      // P0-3 (Phase 5E): the principal policy is ALSO the ceiling for REMOTE
      // capabilities. A grants entry can never elevate a principal above its
      // role/scope policy on the remote path. When a remote ceiling is wired and
      // the capability is outside it, deny EVEN IF the grants store grants it.
      if (opts.remoteCeilingForPrincipal) {
        const ceiling = opts.remoteCeilingForPrincipal(principalId);
        // A wildcard ceiling ("*") means the principal may use any remote
        // capability the grants store authorizes (admin / admin-scoped). An
        // EMPTY ceiling means the principal has NO remote capability at all
        // (unknown/empty scope set -> deny), even if the grants store grants it.
        const allowed = ceiling.includes("*") || ceiling.includes(tool);
        if (!allowed) {
          return { authorized: false, reason: "remote capability '" + tool + "' exceeds the principal '" + principalId + "' policy ceiling (P0-3)" };
        }
      }
      if (!grants.check(deviceId, tool)) {
        return { authorized: false, reason: "grant revoked or not found at dispatch time (AUTH-06)" };
      }
      return { authorized: true };
    },
  };
}

// ============================================================================
// Capability semantics (AUTH-07: not modifiable by planner)
// ============================================================================

/**
 * AUTH-07: Capability metadata is read from the trusted device registry,
 * NOT from the planner's output. The planner decides WHAT to do; it cannot
 * change WHAT IS POSSIBLE. This function extracts capabilities from a
 * trusted source (the devices callback) and returns them as read-only data.
 * The planner's tool_calls are validated against this list at dispatch time.
 */
export interface CapabilitySnapshot {
  readonly deviceId: string;
  readonly capabilities: ReadonlyArray<string>;
  readonly tools: ReadonlyArray<string>;
}

export function extractCapabilities(
  devices: () => Array<{ id: string; name: string; kind: string; status?: string; capabilities?: string[]; meta?: Record<string, unknown> }>,
  offeredTools: () => Record<string, Array<{ name: string }>>,
): CapabilitySnapshot[] {
  const deviceList = devices();
  const toolMap = offeredTools();
  return deviceList.map((d) => Object.freeze({
    deviceId: d.id,
    capabilities: Object.freeze(d.capabilities ?? []),
    tools: Object.freeze((toolMap[d.id] ?? []).map((t) => t.name)),
  }));
}
