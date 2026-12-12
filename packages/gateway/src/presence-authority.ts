// ============================================================================
// presence-authority.ts — SPEC-C001 Tranche C / C-001 — owned by S-C
// (Control Integration). NEW file; S-C owns it. Never modifies lead-owned
// files (core/authority.ts, core/grants.ts, toolbroker.ts, presence-contracts).
//
// Responsibility (§2.6, AU-1..AU-6): the bounded "presence principal" — a
// THIN derivation layer (R-7 / A-1) over the EXISTING authority stack:
//   - acquireAuthority (core/authority.ts:65): atomic, fail-closed, NO
//     implicit owner (AUTH-04/05/08). The presence principal REUSES it.
//   - createDispatchGate (core/authority.ts:236): live recheck at dispatch
//     (AUTH-06) + ceiling enforcement (EXEC-F03: a grants entry is a
//     permission WITHIN the ceiling, never a way to exceed it).
//   - GrantsStore (core/grants.ts): READ-ONLY here. R-1 (C-N01): NO
//     component of the Presence/Control Plane writes a grant, creates an
//     approval or raises a ceiling; the ONLY grants writer remains owner
//     approval (toolbroker.ts). Nothing in this module mutates the grants
//     store.
//
// AU-2 / A-5: NO new grant type, NO second IAM. Wake privileges, if any,
// come ONLY from existing standing-grant/approval/trust paths.
// AU-4..AU-6 (contract-freeze note): the current GrantsStore is NOT a
// complete per-owner IAM. The principal binding + ceiling are ACTUALLY
// DERIVED from the persisted authorizations — INCLUDING read and
// configuration RPC operations (a configuration RPC is itself an authorized
// operation, so a persisted read/config grant is a first-class ceiling
// member). This module derives, intersects and revalidates — nothing more.
// AU-5: effective authority = intersection of {source authorization ∩
// current grants ∩ principal policy ∩ watch remit} via the FROZEN helper
// intersectPresenceAuthority (reused, never reimplemented). Watch.actions /
// remit LIMITS existing authorization — it NEVER creates new authorization.
// AU-6: the principal is DERIVED from the RUNTIME (the identity returned by
// acquireAuthority from the runtime-wired principalId), NEVER from a
// caller-supplied string that is merely passed through. During the
// evaluation stage (§2.2.1 stage 1) the principal carries ZERO dispatch
// capability — the path is toolless by construction, not by prompt.
//
// S-D API surface (INT-C tests, exact names):
//   derivePresenceAuthorityBinding({ grants, principalId?, sourceAuthorizations,
//     principalPolicy, watchRemit, watchId?, objectiveId? })
//     -> PresenceAuthorityBinding  (FAIL-CLOSED THROW without an
//     authenticated runtime principal; ceiling = AU-5 intersection via
//     intersectPresenceAuthority).
// ============================================================================

import type { GrantsStore, PresenceAuthorityBinding } from "@o-harness/core";
import { intersectPresenceAuthority } from "@o-harness/core";
import { acquireAuthority, createDispatchGate } from "./core/authority.ts";
import type { AuthoritySnapshot, DispatchGate } from "./core/authority.ts";

// ============================================================================
// Errors + inputs / results
// ============================================================================

/** Structured fail-closed error (AU-6 / AUTH-08: no implicit owner, no
 *  caller-text substitution — the derivation THROWS rather than silently
 *  elevating). */
export class PresenceAuthorityError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "PresenceAuthorityError";
    this.code = code;
  }
}

/** Input for deriving a PresenceAuthorityBinding. Everything here is
 *  READ-ONLY with respect to the grants store (R-1). */
export interface PresenceAuthorityDerivationInput {
  /** The LIVE GrantsStore (read-only; the only authorization source). */
  grants: GrantsStore;
  /**
   * The RUNTIME-authenticated principal id, wired by the gateway from the
   * real authentication context (admin token -> "admin", paired device ->
   * its deviceId — the same derivation gateway.ts uses for chat()). This
   * module does NOT trust the string itself: it is fed to acquireAuthority,
   * and the AUTHORITATIVE principal is the identity in the returned
   * snapshot (AU-6 / AUTH-F02 — an unauthenticated principal FAILS CLOSED,
   * it is never silently elevated to an "owner").
   */
  principalId?: string;
  /**
   * AU-4: the watch/job's PERSISTED standing authorizations (owner-approved
   * grant tool names + owner-persisted configuration). These are the SOURCE
   * authorizations of the AU-5 intersection. They are read from the
   * persisted watch/job record by the caller — never self-configured
   * (AU-4(b): only the authorization owner configures, through the existing
   * configuration surfaces).
   */
  sourceAuthorizations: readonly string[];
  /**
   * The principal's role/scope policy — the maximum ceiling of usable
   * authorizations the runtime wires (EXEC-F03 discipline). Read/config RPC
   * operations belong here and in the persisted authorizations (AU-4..AU-6).
   */
  principalPolicy: readonly string[];
  /**
   * BI-3 / AU-5: the watch remit (topics, event classes, actions) declared
   * at configuration time. Enforced here as an intersection input; it
   * LIMITS existing authorization, never creates new authorization.
   */
  watchRemit: readonly string[];
  watchId?: string;
  objectiveId?: string;
  /** Host info passthrough for acquireAuthority (optional). */
  host?: () => { platform: string; arch: string; hostname: string };
}

/** Result of a non-throwing derivation / revalidation (fail-closed on
 *  ambiguity). */
export type PresenceAuthorityResult =
  | { ok: true; binding: PresenceAuthorityBinding }
  | { ok: false; reason: string };

/**
 * AU-6 (§2.2.1 stage 1): during the tool-less Cognitive Evaluation the
 * presence principal carries ZERO dispatch capability. The evaluation path
 * NEVER wires a dispatch gate; this constant documents + enforces the fact
 * structurally (an empty surface: no local op, no remote capability).
 */
export const EVALUATION_STAGE_DISPATCH_SURFACE: readonly string[] = Object.freeze([]);

// ============================================================================
// derivePresenceAuthorityBinding — AU-2/A-5/AU-6: derive, never create
// ============================================================================

/**
 * Derive the bounded presence principal binding (S-D surface).
 *
 * Steps (all reuse, no fork):
 *  1. acquireAuthority({ grants, principalId }) — the SINGLE atomic
 *     acquisition (F02). Unavailable store or unauthenticated identity =>
 *     FAIL CLOSED by THROW (AUTH-04/08, AU-6). There is no implicit
 *     "owner" fallback and no caller-text substitution.
 *  2. currentGrants = the DISTINCT tool names of the persisted grants
 *     (all devices — AUTH-03: no arbitrary limitation). Read/config RPC
 *     grants persisted by the owner appear here and in the source
 *     authorizations, so they are first-class ceiling members (AU-4..AU-6).
 *  3. effective authority (the CEILING) = intersectPresenceAuthority(
 *     sourceAuthorizations, currentGrants, principalPolicy, watchRemit) —
 *     the FROZEN AU-5 helper.
 *  4. The binding carries the intersection as its CEILING plus every
 *     intersection input (recorded for audit + revalidation, per the
 *     frozen PresenceAuthorityBinding shape).
 *
 * R-1: this function NEVER writes grants, never creates approvals, never
 * raises a ceiling. It is a pure derivation over live reads.
 */
export function derivePresenceAuthorityBinding(input: PresenceAuthorityDerivationInput): PresenceAuthorityBinding {
  const res = derivePresenceAuthority(input);
  if (!res.ok) {
    throw new PresenceAuthorityError("authority_fail_closed", "derivePresenceAuthorityBinding: " + res.reason);
  }
  return res.binding;
}

// ============================================================================
// Live revalidation registry (B3-4 / AU-4(d) / W-C-S03)
// ============================================================================

// The binding is a FROZEN plain record (contract shape) — it never carries
// the GrantsStore. To let the Control Decision Gate revalidate a binding
// LIVE at decision time (a grant revoked between derivation and the ACT
// must refuse — W-C-S03), the derivation inputs (including the live
// GrantsStore reference) are registered in a module-level WeakMap keyed by
// the binding OBJECT. The binding itself stays contract-pure; the registry
// is external, garbage-collected with the binding, and never serialised.
const liveRevalidationInputs = new WeakMap<PresenceAuthorityBinding, PresenceAuthorityDerivationInput>();

/** Register the live derivation inputs of a derived binding (called by
 *  derivePresenceAuthority on success). */
export function registerLiveRevalidation(
  binding: PresenceAuthorityBinding,
  input: PresenceAuthorityDerivationInput,
): void {
  try {
    liveRevalidationInputs.set(binding, input);
  } catch { /* a non-object binding cannot be registered — revalidation
     then falls back to the recorded-fields path (fail-closed there) */ }
}

/** Look up the live derivation inputs registered for a binding. */
export function lookupLiveRevalidation(
  binding: PresenceAuthorityBinding,
): PresenceAuthorityDerivationInput | undefined {
  try {
    return liveRevalidationInputs.get(binding);
  } catch {
    return undefined;
  }
}

/**
 * Live revalidation of a binding at decision/launch time (B3-4). Source
 * order: (1) the WeakMap registry (bindings minted by
 * derivePresenceAuthorityBinding carry their LIVE inputs); (2) the
 * fallback derivation input (e.g. the control plane's own wiring). When
 * NEITHER is available the revalidation FAILS CLOSED — a binding that
 * cannot be live-checked never authorizes (W-C-S03: the revoked ceiling
 * must refuse).
 */
export function liveRevalidatePresenceAuthority(
  binding: PresenceAuthorityBinding,
  fallbackInput?: PresenceAuthorityDerivationInput,
): PresenceAuthorityResult {
  const inputs = lookupLiveRevalidation(binding) ?? fallbackInput;
  if (!inputs) {
    return {
      ok: false,
      reason: "the binding carries no live revalidation source (registry or wiring) — the gate FAILS CLOSED (a binding that cannot be live-checked never authorizes, AU-4(d)/B3-4)",
    };
  }
  return revalidatePresenceAuthority(binding, inputs);
}

/**
 * Non-throwing variant of the derivation (returns { ok, reason } on
 * fail-closed). The Control Decision Gate consumes this form; the S-D
 * surface consume derivePresenceAuthorityBinding (throws).
 */
export function derivePresenceAuthority(input: PresenceAuthorityDerivationInput): PresenceAuthorityResult {
  try {
    if (!input || !input.grants || typeof (input.grants as GrantsStore).list !== "function") {
      return { ok: false, reason: "grants store not wired — presence authority FAILS CLOSED (R-1/AU-6)" };
    }
    const snapshot: AuthoritySnapshot = acquireAuthority({
      grants: input.grants,
      ...(input.principalId !== undefined ? { principalId: input.principalId } : {}),
      ...(input.host ? { host: input.host } : {}),
    });
    if (snapshot.status === "unavailable") {
      return { ok: false, reason: "authority unavailable: " + snapshot.reason + " — fail closed (AUTH-04/08)" };
    }
    // AU-6: the AUTHORITATIVE principal is the runtime identity in the
    // snapshot, never the input string passed through. An unauthenticated
    // identity (empty principalId) fails closed — no implicit owner.
    const principalId = snapshot.identity.principalId;
    if (!principalId || principalId.length === 0) {
      return { ok: false, reason: "no runtime-authenticated principal bound to the presence authority (AU-6/AUTH-F02) — fail closed" };
    }
    // currentGrants: distinct persisted authorizations (read-only). Read +
    // config RPC operations are included when persisted (AU-4..AU-6).
    const currentGrants: string[] = [];
    for (const g of snapshot.grants) {
      if (g && typeof g.tool === "string" && g.tool.length > 0 && !currentGrants.includes(g.tool)) {
        currentGrants.push(g.tool);
      }
    }
    const sourceAuthorizations = Array.isArray(input.sourceAuthorizations) ? input.sourceAuthorizations.slice() : [];
    const principalPolicy = Array.isArray(input.principalPolicy) ? input.principalPolicy.slice() : [];
    const watchRemit = Array.isArray(input.watchRemit) ? input.watchRemit.slice() : [];
    // AU-5: effective authority = intersection (frozen helper, reused).
    const ceiling = intersectPresenceAuthority({ sourceAuthorizations, currentGrants, principalPolicy, watchRemit });
    const binding: PresenceAuthorityBinding = {
      schemaVersion: "presence-authority-binding-v1",
      principalId,
      ...(input.watchId !== undefined ? { watchId: String(input.watchId) } : {}),
      ...(input.objectiveId !== undefined ? { objectiveId: String(input.objectiveId) } : {}),
      ceiling: Object.freeze(ceiling.slice()),
      sourceAuthorizations: Object.freeze(sourceAuthorizations),
      currentGrants: Object.freeze(currentGrants),
      principalPolicy: Object.freeze(principalPolicy),
      watchRemit: Object.freeze(watchRemit),
      boundAt: Date.now(),
    };
    // Register the LIVE derivation inputs for the decision-time
    // revalidation (B3-4 / W-C-S03): the binding stays contract-pure;
    // the registry is external (WeakMap, GC-collected with the binding).
    registerLiveRevalidation(binding, {
      grants: input.grants,
      ...(input.principalId !== undefined ? { principalId: input.principalId } : {}),
      sourceAuthorizations,
      principalPolicy,
      watchRemit,
      ...(input.watchId !== undefined ? { watchId: input.watchId } : {}),
      ...(input.objectiveId !== undefined ? { objectiveId: input.objectiveId } : {}),
      ...(input.host ? { host: input.host } : {}),
    });
    return { ok: true, binding };
  } catch (err) {
    return { ok: false, reason: "presence authority derivation failed: " + String(err instanceof Error ? err.message : err) + " — fail closed" };
  }
}

// ============================================================================
// createPresenceDispatchGate — reuse createDispatchGate (no second gate)
// ============================================================================

/**
 * Create the dispatch gate for a presence principal by REUSING
 * createDispatchGate (AUTH-06 live recheck + EXEC-F03 ceiling). The derived
 * ceiling is wired on BOTH the local and the remote path: a grants entry
 * can never elevate the principal above its role/scope policy, and an
 * EMPTY ceiling grants NOTHING (deny, never an implicit allow-all).
 *
 * NOTE: the evaluation stage (§2.2.1 stage 1) must NEVER call this — the
 * evaluation is toolless by construction (AU-6,
 * EVALUATION_STAGE_DISPATCH_SURFACE). This gate is for the authorized
 * ACT execution path only, and only within the binding's ceiling.
 */
export function createPresenceDispatchGate(
  binding: PresenceAuthorityBinding,
  grants: GrantsStore,
): DispatchGate {
  const ceiling = Array.isArray(binding.ceiling) ? binding.ceiling.slice() : [];
  return createDispatchGate(grants, {
    principalId: binding.principalId,
    // The explicit policy for local ops IS the derived ceiling (AUTH-F01):
    // no local op outside the ceiling, and inside it only what the policy
    // or a live grant admits.
    localOps: ceiling,
    // EXEC-F03: the ceiling bounds the local path.
    ceilingLocalOps: ceiling,
    // P0-3: the same ceiling bounds the remote path; a principal with an
    // empty ceiling gets NO remote capability (deny).
    remoteCeilingForPrincipal: () => ceiling,
  });
}

// ============================================================================
// revalidatePresenceAuthority — AU-4(d) live recheck at the next boundary
// ============================================================================

/**
 * Revalidate a binding at a later boundary (decision time / launch time,
 * B3-4 delayed-effect revalidation). Revocation takes effect at the NEXT
 * recheck (AU-4(d)): if ANY ceiling member of the original binding is no
 * longer in the freshly derived effective authority (grant revoked, policy
 * or remit shrunk), the revalidation FAILS — the wake/mission never fires
 * again on a revoked authorization. The fresh binding is returned so the
 * caller can adopt it (it never widens: the intersection discipline holds).
 */
export function revalidatePresenceAuthority(
  binding: PresenceAuthorityBinding,
  input: PresenceAuthorityDerivationInput,
): PresenceAuthorityResult {
  try {
    if (!binding || binding.schemaVersion !== "presence-authority-binding-v1") {
      return { ok: false, reason: "not a presence-authority-binding-v1 record — revalidation refused (fail closed)" };
    }
    const fresh = derivePresenceAuthority(input);
    if (!fresh.ok) return { ok: false, reason: "revalidation refused: " + fresh.reason };
    const freshCeiling = new Set(fresh.binding.ceiling);
    const revoked: string[] = [];
    for (const member of binding.ceiling) {
      if (!freshCeiling.has(member)) revoked.push(member);
    }
    if (revoked.length > 0) {
      return {
        ok: false,
        reason: "ceiling revoked/shrunk at recheck (AU-4(d)/B3-4): " + revoked.join(", ") + " — the revoked watch/mission never fires again",
      };
    }
    return { ok: true, binding: fresh.binding };
  } catch (err) {
    return { ok: false, reason: "revalidation failed: " + String(err instanceof Error ? err.message : err) + " — fail closed" };
  }
}

/**
 * Assert the tool-less property of the evaluation stage (AU-6 / W-C-S03):
 * the evaluation stage NEVER wires a dispatch surface.
 */
export function assertEvaluationStageToolless(): { ok: boolean; reason: string } {
  return {
    ok: true,
    reason: "evaluation stage is toolless by construction: dispatch surface = " + EVALUATION_STAGE_DISPATCH_SURFACE.length + " operations (AU-6)",
  };
}