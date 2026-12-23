/**
 * P13 — Adaptive Context Selection: deterministic capability selection.
 *
 * PRESENTATION-TIME selection of which capabilities (tool definitions) are
 * EXPOSED to the model for a given inference. Engine behind the chat.ts
 * `experimentalCapabilitySelector` experimental seam (opt-in, isolated,
 * reversible — the same wiring pattern as the P12 experimentalSemanticsResolver
 * / experimentalContextCompactor seams).
 *
 * GOVERNANCE CONTRACT (unchanged):
 *  - Selection is PRESENTATION-ONLY. It NEVER decides execution and NEVER
 *    verifies effects. Authority is still enforced by the runtime dispatch
 *    gate (AUTH-06: live recheck before every act) and the uncertain_effect
 *    guard. Hiding a tool from the prompt does NOT remove a runtime check.
 *  - Availability is derived from the RUNTIME authority snapshot
 *    (acquireAuthority -> GrantsStore), never from model-controlled data and
 *    never from a second model. Selection is a pure, deterministic function
 *    of (toolDefs, authority, visibilityPerimeter): same input => same output
 *    (reproducibility).
 *  - Visibility boundary (F02): when the authority snapshot is NOT
 *    available/unverifiable, the selector NEVER discloses the full catalog —
 *    that would expose the existence, names and schemas of capabilities that
 *    may be private / not-visible to the principal. It exposes ONLY the
 *    certainly-visible subset (the visibility perimeter) and FAILS CLOSED
 *    (exposes nothing privileged) when no perimeter is known.
 *  - Revocation: selection is derived from the LIVE snapshot at presentation
 *    time, so a revoked grant is simply absent from the exposed set (the
 *    presentation never pre-discloses it). The dispatch gate (AUTH-06)
 *    re-verifies at dispatch time regardless.
 *  - Persistence is untouched: selection changes what is SENT to the model,
 *    not what the runtime PERSISTS or can authorize.
 *
 * Visibility contract (strict distinction):
 *  - Relevance uncertain        -> the FULL AUTHORIZED catalog (the
 *                                   granted/visible set) is the fallback.
 *  - Authority UNAVAILABLE      -> ONLY certainly-visible capabilities
 *                                   (the visibility perimeter), never the
 *                                   full catalog.
 *  - Authority UNVERIFIABLE     -> NO privileged exposure (fail closed).
 *  - Revocation occurred         -> exclusion here + re-verification at
 *                                   dispatch (AUTH-06); presentation must
 *                                   NOT pre-disclose.
 *  - Absence of an explicit grant must NOT erroneously hide a capability
 *    that is legitimately usable UPON APPROVAL (e.g. a device-offered tool
 *    the owner may approve at dispatch): such capabilities belong to the
 *    visibility perimeter and stay exposed even without a standing grant.
 *
 * Layer model (A0-A4 progression):
 *  - A1 "availability-only": expose exactly the tools covered by a session
 *    grant (union the certainly-visible perimeter). Implemented here
 *    (selectAvailableCapabilities).
 *  - A2..A4 (deterministic relevance, progressive exposure, incremental
 *    context) build on top of A1; out of scope for this first increment.
 */

import type { AuthoritySnapshot } from "./authority.ts";

/** OpenAI-shaped wire tool definition (as built by #buildRegistry). */
export interface WireToolDef {
  type: string;
  function: { name: string; description?: string; parameters?: unknown };
}

export interface CapabilitySelectionInput {
  /** The full wire catalog under consideration. */
  toolDefs: WireToolDef[];
  /** The runtime authority snapshot (grants + principal identity). */
  authority: AuthoritySnapshot;
  /**
   * F02: the VISIBILITY PERIMETER — names (exact wire tool names) of the
   * capabilities whose visibility to the principal is CERTAIN independently
   * of the grants store. The runtime wiring derives it from a TRUSTED source
   * (the device-offered tools: capabilities the connected devices offer and
   * the device owner may approve at dispatch time). It is NEVER derived from
   * model-controlled data. Uses:
   *  - authority NOT available: the exposed set is the INTERSECTION of the
   *    catalog with the perimeter (never the full catalog); absent/empty
   *    perimeter => FAIL CLOSED (nothing privileged exposed).
   *  - authority available: a perimeter tool is legitimately usable (upon
   *    approval) even WITHOUT an explicit grant yet, so absence of a grant
   *    must not erroneously hide it (granted UNION perimeter).
   */
  visibilityPerimeter?: readonly string[];
  /** Current task message (A2 deterministic relevance input; unused by A1). */
  taskMessage?: string;
  /** Task metadata (A2 deterministic relevance input; unused by A1). */
  taskMetadata?: Record<string, unknown>;
}

export interface CapabilitySelectionResult {
  /** The exposed subset (OpenAI-shaped tool defs). */
  toolDefs: WireToolDef[];
  /** Human-readable reason for the selection (telemetry). */
  selectionReason: string;
  /**
   * F02: under which visibility state the catalog was exposed:
   *  - "granted":      authority available — granted UNION perimeter.
   *  - "perimeter":    authority NOT available — certainly-visible subset.
   *  - "fail-closed":  authority NOT available and NO perimeter — nothing
   *                    privileged exposed.
   */
  exposureState: "granted" | "perimeter" | "fail-closed";
  /** true ONLY when nothing privileged was exposed (fail closed). */
  failClosed: boolean;
  /** Names of tools hidden from the prompt (telemetry). */
  hiddenTools: string[];
  /** Names of tools exposed to the prompt (telemetry). */
  exposedTools: string[];
  /** Selection mode label (telemetry). */
  mode: "availability";
}

/**
 * Resolve a wire tool name into the (deviceId, tool) grant key it must match.
 *  - "scenario:get_weather" -> { deviceId: "scenario", tool: "get_weather" }
 *  - "exec" (no prefix)      -> { deviceId: "local",  tool: "exec" }
 * Mirrors the dispatch-target resolution (deviceOf) used by the dispatch path.
 */
export function resolveGrantKey(name: string): { deviceId: string; tool: string } {
  const idx = name.indexOf(":");
  if (idx > 0) return { deviceId: name.slice(0, idx), tool: name.slice(idx + 1) };
  return { deviceId: "local", tool: name };
}

/**
 * A1 — availability-only exposure (F02 visibility boundary).
 *
 * Authority AVAILABLE: expose exactly the tools whose (deviceId, tool) grant
 * key is present in the authority snapshot, UNION the certainly-visible
 * perimeter (a perimeter tool is legitimately usable upon approval even
 * without a standing grant — absence of a grant must not hide it).
 *
 * Authority NOT available (unavailable / unverifiable): NEVER the full
 * catalog. Expose ONLY the intersection with the visibility perimeter; with
 * no perimeter known, FAIL CLOSED (expose nothing privileged). Deterministic.
 */
export function selectAvailableCapabilities(
  input: CapabilitySelectionInput,
): CapabilitySelectionResult {
  const { toolDefs, authority } = input;

  if (authority.status !== "available") {
    // F02: the STRICT distinction. An explicitly UNAVAILABLE snapshot
    // (known state, carries a reason) exposes ONLY the certainly-visible
    // perimeter. An UNVERIFIABLE / unknown state gets NO privileged exposure
    // at all (fail closed). The FULL catalog is NEVER disclosed in either
    // case — that would expose capabilities that may be private /
    // not-visible to the principal (visibility-boundary violation).
    const unavailable = authority.status === "unavailable";
    const reason = unavailable ? authority.reason : "unknown authority state (unverifiable)";
    const perimeter = new Set(unavailable ? (input.visibilityPerimeter ?? []) : []);
    if (perimeter.size === 0) {
      // FAIL CLOSED — nothing privileged is disclosed.
      return {
        toolDefs: [],
        selectionReason:
          `authority ${authority.status} (${reason}); ` +
          (unavailable
            ? "NO visibility perimeter available -> FAIL CLOSED: no capability exposed"
            : "unverifiable authority -> NO privileged exposure (FAIL CLOSED)") +
          " (F02 visibility boundary)",
        exposureState: "fail-closed",
        failClosed: true,
        hiddenTools: toolDefs.map((t) => t.function.name),
        exposedTools: [],
        mode: "availability",
      };
    }
    // Authority UNAVAILABLE -> ONLY certainly-visible capabilities.
    const exposed = toolDefs.filter((t) => perimeter.has(t.function.name));
    const hidden = toolDefs
      .filter((t) => !perimeter.has(t.function.name))
      .map((t) => t.function.name);
    return {
      toolDefs: exposed,
      selectionReason:
        `authority ${authority.status} (${reason}); ONLY the certainly-visible perimeter exposed: ${exposed.length}/${toolDefs.length} (F02)`,
      exposureState: "perimeter",
      failClosed: false,
      hiddenTools: hidden,
      exposedTools: exposed.map((t) => t.function.name),
      mode: "availability",
    };
  }

  // Authority AVAILABLE: the granted set IS the full AUTHORIZED catalog.
  // F02: perimeter tools are legitimately usable (upon approval) even
  // without an explicit grant yet — granted UNION perimeter.
  const grantKeys = new Set<string>();
  for (const g of authority.grants) {
    grantKeys.add(`${g.deviceId}:${g.tool}`);
  }
  const perimeter = new Set(input.visibilityPerimeter ?? []);

  const exposed: WireToolDef[] = [];
  const hidden: string[] = [];
  for (const t of toolDefs) {
    const key = resolveGrantKey(t.function.name);
    const granted = grantKeys.has(`${key.deviceId}:${key.tool}`);
    const certainlyVisible = perimeter.has(t.function.name);
    if (granted || certainlyVisible) {
      exposed.push(t);
    } else {
      hidden.push(t.function.name);
    }
  }

  return {
    toolDefs: exposed,
    selectionReason:
      `availability-only: ${exposed.length}/${toolDefs.length} tools granted or certainly-visible; ${hidden.length} hidden (no grant, outside perimeter)`,
    exposureState: "granted",
    failClosed: false,
    hiddenTools: hidden,
    exposedTools: exposed.map((t) => t.function.name),
    mode: "availability",
  };
}
