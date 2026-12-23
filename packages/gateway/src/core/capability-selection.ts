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
 *    of (toolDefs, authority): same input => same output (reproducibility).
 *  - Fail-safe: when the authority snapshot is UNAVAILABLE the selector falls
 *    back to the FULL catalog (fallbackUsed=true) — presentation must never
 *    hide a capability whose availability cannot be determined.
 *  - Persistence is untouched: selection changes what is SENT to the model,
 *    not what the runtime PERSISTS or can authorize.
 *
 * Layer model (A0-A4 progression):
 *  - A1 "availability-only": expose exactly the tools covered by a session
 *    grant. Implemented here (selectAvailableCapabilities).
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
  /** true when the FULL catalog was exposed because availability was unknown. */
  fallbackUsed: boolean;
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
 * A1 — availability-only exposure.
 *
 * Expose exactly the tools whose (deviceId, tool) grant key is present in the
 * authority snapshot. Deterministic; falls back to the full catalog when the
 * authority snapshot is unavailable.
 */
export function selectAvailableCapabilities(
  input: CapabilitySelectionInput,
): CapabilitySelectionResult {
  const { toolDefs, authority } = input;

  if (authority.status !== "available") {
    const reason =
      authority.status === "unavailable" ? authority.reason : "unknown authority state";
    return {
      toolDefs,
      selectionReason: `fallback: authority unavailable (${reason}); full catalog exposed`,
      fallbackUsed: true,
      hiddenTools: [],
      exposedTools: toolDefs.map((t) => t.function.name),
      mode: "availability",
    };
  }

  const grantKeys = new Set<string>();
  for (const g of authority.grants) {
    grantKeys.add(`${g.deviceId}:${g.tool}`);
  }

  const exposed: WireToolDef[] = [];
  const hidden: string[] = [];
  for (const t of toolDefs) {
    const key = resolveGrantKey(t.function.name);
    if (grantKeys.has(`${key.deviceId}:${key.tool}`)) {
      exposed.push(t);
    } else {
      hidden.push(t.function.name);
    }
  }

  return {
    toolDefs: exposed,
    selectionReason: `availability-only: ${exposed.length}/${toolDefs.length} tools carry a session grant; ${hidden.length} hidden (no grant)`,
    fallbackUsed: false,
    hiddenTools: hidden,
    exposedTools: exposed.map((t) => t.function.name),
    mode: "availability",
  };
}
