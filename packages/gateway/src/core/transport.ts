// OI — A-005 Step 05 Phase 5: Transport Execution Integrity (TRANSPORT-01).
//
// The transport layer (gateway #callDevice -> #tryDirect direct channel ->
// #callRemote gateway channel) can BYPASS the Cognitive Loop's protections: a
// mutation sent over the direct channel, whose response is lost, would
// previously be blindly retried over the gateway channel — duplicating a
// non-idempotent mutation. GPT mandate (REV-A-004-STEP-05-PHASE-04):
//
//   "Non usiamo undefined per rappresentare indifferentemente l'indisponibilita'
//    del canale e un errore successivo al dispatch." (Do NOT use undefined to
//    represent both channel unavailability and a post-dispatch error.)
//
// This module is the PURE, testable contract for TRANSPORT-01:
//   - TransportOutcome: a discriminated result that never conflates
//     "never dispatched" with "dispatched, effect unknown".
//   - resolveDispatchTarget: the ACTUAL dispatch target (device + operation),
//     derived from the trusted registry / tool semantics — never the tool-name
//     syntax alone (AUTH-F01).
//   - shouldFallback: the policy that decides whether a fallback channel is
//     permitted, governed by the PREVIOUS attempt outcome + TRUSTED action
//     semantics (never by a blind retry).
//
// The gateway transport (#callDevice) is refactored to USE this contract so the
// "no uncertain mutation replay" invariant holds on the REAL dispatch path, and
// TR-01..TR-07 can be tested through the real ChatRuntime.

import type { ActionSemantics, EffectState } from "./loop/types.ts";

// ============================================================================
// TransportOutcome — the discriminated transport result (GPT-specified shape)
// ============================================================================

/**
 * GPT Phase-5 contract (verbatim):
 *   type TransportOutcome =
 *     | { status: "success"; result: unknown }
 *     | { status: "not_dispatched"; cause: string }
 *     | { status: "failed"; effectState: EffectState; cause: string };
 *
 * - "success": the operation completed and returned a result.
 * - "not_dispatched": the operation NEVER reached the device (channel unavailable
 *   before send). A fallback channel is PERMITTED (subject to authorization).
 * - "failed": the operation was dispatched but did not return a clean result.
 *   effectState records whether the effect was applied, NOT applied, or UNKNOWN
 *   (e.g. a timeout / lost response — the device may or may not have executed).
 */
export type TransportOutcome =
  | { status: "success"; result: unknown }
  | { status: "not_dispatched"; cause: string }
  | { status: "failed"; effectState: EffectState; cause: string };

// ============================================================================
// resolveDispatchTarget — the ACTUAL dispatch target (AUTH-F01)
// ============================================================================

/** The resolved dispatch target: which device, which operation. */
export interface DispatchTarget {
  /** The device the operation actually targets (e.g. "phone-1", "local"). */
  readonly deviceId: string;
  /** The device method / operation actually invoked (e.g. "exec", "fs.write"). */
  readonly operation: string;
  /**
   * P0-2 (Phase 5E): the ACTUAL authorized CAPABILITY when it differs from the
   * protocol METHOD. A device-offered tool is dispatched over the generic
   * "tool.invoke" protocol method, but the authorization must bind to the real
   * capability (e.g. "calendar.add"), NOT the transport wrapper. When absent the
   * capability equals the operation (local elementary ops). GPT: "Separate the
   * protocol method from the authorized capability" — the transport authorizes
   * the capability, so a generic "tool.invoke" grant can never authorize an
   * arbitrary device tool.
   */
  readonly capability?: string;
}

/** The minimum device shape resolveDispatchTarget needs (structural). */
interface DeviceLike {
  id: string;
  kind?: string;
  addresses?: string[];
  direct?: unknown;
  conn?: unknown;
  localHandler?: unknown;
}

/**
 * AUTH-F01: resolve the ACTUAL dispatch target of a tool call.
 *
 * The previous gate keyed ONLY on "isRemoteTool(name)" (name contains ":"), so
 * a tool like edit_file — which the Execution Adapter dispatches as
 * opts.callDevice(args.deviceId ?? "local", "fs.write", ...) — could operate on
 * ANOTHER device while bypassing the gate. Here the target is resolved from the
 * ACTUAL arguments + the trusted device registry, not the tool-name syntax.
 *
 * Rules:
 *   - A device-prefixed tool name ("phone:exec") targets that device.
 *   - A tool with args.deviceId targets THAT device (composite/local tools that
 *     can still operate remotely, e.g. edit_file).
 *   - Otherwise the target is "local".
 *
 * This returns the target; the DISPATCH GATE (authority.ts) then performs the
 * live authorization / principal / scope check against it. The gate operating on
 * the actual target is what closes the AUTH-F01 bypass.
 */
export function resolveDispatchTarget(
  toolName: string,
  args: unknown,
): DispatchTarget {
  const a = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
  const idx = toolName.indexOf(":");
  let deviceId: string;
  if (idx > 0) {
    // Device-prefixed tool: "<deviceId>:<operation>".
    deviceId = toolName.slice(0, idx);
  } else if (typeof a.deviceId === "string" && a.deviceId.length > 0) {
    // Composite/local tool that names its own target device (AUTH-F01 bypass).
    deviceId = a.deviceId;
  } else {
    deviceId = "local";
  }
  // The operation: for device-prefixed names the suffix; otherwise the tool name
  // itself (the real device method is resolved by the Execution Adapter).
  const operation = idx > 0 ? toolName.slice(idx + 1) : toolName;
  return { deviceId, operation };
}

// ============================================================================
// shouldFallback — the fallback policy (TR-01..TR-07)
// ============================================================================

/** Inputs to the fallback decision. */
export interface FallbackDecisionInput {
  /** The outcome of the PREVIOUS (direct) transport attempt. */
  previous: TransportOutcome;
  /** TRUSTED action semantics of the operation (AUTH-07). */
  semantics: ActionSemantics;
  /** Whether a fallback channel is available at all. */
  fallbackAvailable: boolean;
  /** Live authorization recheck result for the fallback dispatch (AUTH-06). */
  authorized: boolean;
}

/**
 * TRANSPORT-01: decide whether a fallback channel may be used.
 *
 * Policy (GPT Phase-5 mandate):
 *   - The fallback depends on the OUTCOME of the previous attempt + TRUSTED
 *     action semantics. Never a blind retry.
 *   - "not_dispatched" (the operation never reached the device): a fallback is
 *     permitted, SUBJECT TO live authorization (TR-01, TR-04). A read-only or
 *     not-yet-dispatched operation is safe to retry on another channel.
 *   - "failed" with effectState "not_applied": the device proved the effect did
 *     NOT happen, so a fallback is permitted (subject to authorization).
 *   - "failed" with effectState "unknown" or "applied" on a non_idempotent or
 *     unknown-semantics operation: NO fallback. Re-dispatching would risk
 *     duplicating a mutation whose effect we cannot confirm (TR-02, TR-03).
 *   - Cancellation / authorization denial always blocks the fallback.
 */
export function shouldFallback(input: FallbackDecisionInput): boolean {
  const { previous, semantics, fallbackAvailable, authorized } = input;
  // Never fall back without a channel or without live authorization (TR-05).
  if (!fallbackAvailable || !authorized) return false;
  if (previous.status === "success") return false; // nothing to fall back from
  if (previous.status === "not_dispatched") return true; // TR-01 / TR-04
  // previous.status === "failed":
  if (previous.effectState === "not_applied") return true; // proved safe
  // effectState "applied" or "unknown":
  if (semantics === "read_only") return true; // a read can be retried safely
  if (semantics === "idempotent") return true; // idempotent by definition
  // non_idempotent or unknown semantics + applied/unknown effect -> NO fallback.
  return false;
}
