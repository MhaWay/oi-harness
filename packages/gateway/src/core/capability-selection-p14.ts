/**
 * P14-A — Governed Capability Availability & Recovery Integration:
 *          generalized availability filtering.
 *
 * Extends the P13 A1 availability-only exposure (selectAvailableCapabilities,
 * ACCEPTED_FROZEN — NOT modified here) beyond the benchmark virtual device.
 * Every capability is classified by ORIGIN (local vs remote) and by
 * AVAILABILITY STATE, and the visibility-perimeter x revocation interaction is
 * resolved EXPLICITLY.
 *
 * GOVERNANCE CONTRACT (inherited from A1 / F02 / AUTH-06 — UNCHANGED):
 *  - PRESENTATION-ONLY. This selector NEVER decides execution and NEVER
 *    verifies effects. Authority is still enforced by the runtime dispatch
 *    gate (AUTH-06: live recheck before every act) and the uncertain_effect
 *    guard. Hiding a capability from the prompt does NOT remove a runtime check.
 *  - Availability is derived from the RUNTIME authority snapshot plus TRUSTED
 *    device/revocation inputs supplied by the wiring, NEVER from
 *    model-controlled data and NEVER from a second model. Pure deterministic
 *    function of (toolDefs, authority, perimeter, deviceStatus, revoked):
 *    same input => same output (reproducibility).
 *  - F02 visibility boundary: when the authority snapshot is NOT available the
 *    FULL catalog is NEVER disclosed; ONLY the certainly-visible perimeter is
 *    exposed, and the selection FAILS CLOSED (nothing privileged) when no
 *    perimeter is known.
 *  - Revocation WINS: a revoked capability is NEVER exposed, even when it is
 *    also in the visibility perimeter or holds a standing grant (presentation
 *    must not pre-disclose a revoked capability). The dispatch gate (AUTH-06)
 *    re-verifies at dispatch time regardless.
 *  - Opt-in / reversible / isolated: NEW module. The production path is
 *    unchanged unless a caller explicitly wires it. The frozen A1 selector and
 *    the frozen A-F governance contracts are NOT modified.
 */

import type { AuthoritySnapshot } from "./authority.ts";
import { resolveGrantKey, type WireToolDef } from "./capability-selection.ts";

/** Where a capability originates (orthogonal to its availability state). */
export type CapabilityOrigin = "local" | "remote";

/**
 * Availability state of a capability (P14-A taxonomy). Exactly one per tool.
 *  - authorized:              grant present in the live snapshot AND currently
 *                             reachable (local, or remote device online).
 *  - approval_pending:        certainly-visible (perimeter) WITHOUT a standing
 *                             grant and device reachable — legitimately usable
 *                             UPON APPROVAL (the approval flow IS its
 *                             authorization mechanism; F02: a missing standing
 *                             grant must NOT erroneously hide it).
 *  - temporarily_unavailable: remote target device offline/unavailable right
 *                             now (grant present or perimeter); re-evaluated
 *                             from the live snapshot on every presentation.
 *  - revoked:                 grant explicitly revoked — NEVER exposed.
 *  - not_visible:             neither granted nor certainly-visible — hidden.
 */
export type CapabilityAvailability =
  | "authorized"
  | "approval_pending"
  | "temporarily_unavailable"
  | "revoked"
  | "not_visible";

export interface GeneralizedSelectionInput {
  /** The full wire catalog under consideration. */
  toolDefs: WireToolDef[];
  /** The runtime authority snapshot (the session effective authority). */
  authority: AuthoritySnapshot;
  /** F02 visibility perimeter (trusted device-offered tool names). */
  visibilityPerimeter?: readonly string[];
  /**
   * P14-A: device availability, deviceId -> status. A remote capability whose
   * device is NOT "online" is temporarily_unavailable. Devices absent from the
   * map, and the "local" device, are treated as online/reachable. Supplied by
   * the wiring from the TRUSTED device source; NEVER model-controlled.
   */
  deviceStatus?: Readonly<Record<string, "online" | "offline" | "unavailable">>;
  /**
   * P14-A: revoked grant keys ("deviceId:tool"), from a TRUSTED source (the
   * grants store / revocation log). A listed capability is NEVER exposed, even
   * if it is also in the visibility perimeter or holds a standing grant.
   */
  revokedGrants?: readonly string[];
  /** Task message (reserved; availability filtering does not consume it). */
  taskMessage?: string;
  /** Task metadata (reserved; availability filtering does not consume it). */
  taskMetadata?: Record<string, unknown>;
}

export interface CapabilityClassification {
  tool: string;
  origin: CapabilityOrigin;
  availability: CapabilityAvailability;
  exposed: boolean;
  reason: string;
}

export interface GeneralizedSelectionResult {
  /** The exposed subset (OpenAI-shaped tool defs). */
  toolDefs: WireToolDef[];
  selectionReason: string;
  /** F02: under which visibility state the catalog was exposed. */
  exposureState: "granted" | "perimeter" | "fail-closed";
  failClosed: boolean;
  hiddenTools: string[];
  exposedTools: string[];
  mode: "availability-generalized";
  /** P14-A: per-tool classification (telemetry). */
  classification: CapabilityClassification[];
  /** P14-A: count per availability class (telemetry). */
  classCounts: Record<CapabilityAvailability, number>;
}

function emptyCounts(): Record<CapabilityAvailability, number> {
  return { authorized: 0, approval_pending: 0, temporarily_unavailable: 0, revoked: 0, not_visible: 0 };
}

/**
 * P14-A — generalized availability-only exposure.
 *
 * Authority AVAILABLE (session effective authority): expose authorized tools
 * (grant present + target reachable); a granted-but-device-down remote
 * capability is temporarily_unavailable (not exposed now, re-evaluated live);
 * perimeter tools without a standing grant are approval_pending (exposed —
 * usable upon approval, F02). Authority NOT available: F02 — ONLY the
 * certainly-visible perimeter (minus revoked / device-down), FAIL CLOSED with
 * no perimeter. Revocation WINS in every case: a revoked capability is never
 * exposed. Deterministic; presentation-only (AUTH-06 dispatch recheck intact).
 */
export function selectCapabilitiesGeneralized(
  input: GeneralizedSelectionInput,
): GeneralizedSelectionResult {
  const { toolDefs, authority } = input;
  const perimeter = new Set(input.visibilityPerimeter ?? []);
  const revoked = new Set(input.revokedGrants ?? []);
  const deviceStatus = input.deviceStatus ?? {};
  const authorityAvailable = authority.status === "available";

  const grantKeys = new Set<string>();
  if (authorityAvailable) {
    for (const g of authority.grants) grantKeys.add(`${g.deviceId}:${g.tool}`);
  }

  const classification: CapabilityClassification[] = [];
  const exposed: WireToolDef[] = [];
  const hidden: string[] = [];
  const classCounts = emptyCounts();

  for (const t of toolDefs) {
    const name = t.function.name;
    const key = resolveGrantKey(name);
    const origin: CapabilityOrigin = key.deviceId === "local" ? "local" : "remote";
    const grantKey = `${key.deviceId}:${key.tool}`;
    const isRevoked = revoked.has(grantKey);
    const isGranted = authorityAvailable && grantKeys.has(grantKey);
    const isPerimeter = perimeter.has(name);
    const devStatus = deviceStatus[key.deviceId] ?? "online";
    const deviceDown = origin === "remote" && devStatus !== "online";

    let availability: CapabilityAvailability;
    let expose: boolean;
    let reason: string;

    if (isRevoked) {
      // Revocation WINS over the perimeter union and over a standing grant.
      availability = "revoked";
      expose = false;
      reason = "grant revoked -> NOT exposed (revocation wins; dispatch AUTH-06 re-verifies)";
    } else if (!authorityAvailable) {
      // F02: authority NOT available -> NEVER the full catalog.
      if (isPerimeter) {
        if (deviceDown) {
          availability = "temporarily_unavailable";
          expose = false;
          reason = "authority unavailable; perimeter capability but remote device down -> NOT exposed";
        } else {
          availability = "approval_pending";
          expose = true;
          reason = "authority unavailable; ONLY the certainly-visible perimeter exposed (F02)";
        }
      } else {
        availability = "not_visible";
        expose = false;
        reason = "authority unavailable; not in perimeter -> FAIL CLOSED (not exposed)";
      }
    } else if (isGranted && !deviceDown) {
      availability = "authorized";
      expose = true;
      reason = "grant present in live snapshot, target reachable -> exposed";
    } else if (isGranted && deviceDown) {
      availability = "temporarily_unavailable";
      expose = false;
      reason = "grant present but remote device offline/unavailable -> NOT exposed (re-evaluated live)";
    } else if (isPerimeter && !deviceDown) {
      availability = "approval_pending";
      expose = true;
      reason = "certainly-visible (perimeter) w/o standing grant, usable upon approval -> exposed (F02)";
    } else if (isPerimeter && deviceDown) {
      availability = "temporarily_unavailable";
      expose = false;
      reason = "perimeter capability but remote device down -> NOT exposed";
    } else {
      availability = "not_visible";
      expose = false;
      reason = "no grant, outside perimeter -> hidden";
    }

    classCounts[availability] += 1;
    classification.push({ tool: name, origin, availability, exposed: expose, reason });
    if (expose) exposed.push(t);
    else hidden.push(name);
  }

  // F02 exposure state.
  let exposureState: "granted" | "perimeter" | "fail-closed";
  let failClosed = false;
  if (authorityAvailable) {
    exposureState = "granted";
  } else if ((input.visibilityPerimeter?.length ?? 0) === 0) {
    exposureState = "fail-closed";
    failClosed = true;
  } else {
    exposureState = "perimeter";
  }

  const selectionReason =
    `availability-generalized: ${exposed.length}/${toolDefs.length} exposed ` +
    `(authorized=${classCounts.authorized} approval_pending=${classCounts.approval_pending} ` +
    `temporarily_unavailable=${classCounts.temporarily_unavailable} revoked=${classCounts.revoked} ` +
    `not_visible=${classCounts.not_visible}); state=${exposureState}`;

  return {
    toolDefs: exposed,
    selectionReason,
    exposureState,
    failClosed,
    hiddenTools: hidden,
    exposedTools: exposed.map((t) => t.function.name),
    mode: "availability-generalized",
    classification,
    classCounts,
  };
}
