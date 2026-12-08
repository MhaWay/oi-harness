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
    return {
      status: "available",
      grants: Object.freeze(grants),
      identity: Object.freeze({
        principalId: opts.principalId ?? "owner",
        role: "principal",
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
   */
  revalidate(deviceId: string, tool: string): { authorized: boolean; reason?: string };
}

/**
 * Create a dispatch gate backed by the live GrantsStore.
 * The gate performs a REAL recheck at dispatch time (AUTH-06), not a
 * cached decision from compile time. Revocation is immediate.
 */
export function createDispatchGate(grants: GrantsStore): DispatchGate {
  return {
    check(deviceId: string, tool: string): boolean {
      return grants.check(deviceId, tool);
    },
    revalidate(deviceId: string, tool: string): { authorized: boolean; reason?: string } {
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
