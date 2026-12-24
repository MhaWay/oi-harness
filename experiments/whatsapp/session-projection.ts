/**
 * P15-C (REV-G-001-53 §4) — EXPERIMENTAL reconciliation helper (offline,
 * import-safe; NO runtime dependency on the WhatsApp client library, NO
 * network). Pure session-key projection over the FROZEN channel-authority
 * primitives (read-only import):
 *
 *   packages/gateway/src/core/channel-authority-p14.ts
 *     - derivePrincipal(binding)
 *     - conversationScope(binding)
 *     - memoryScopeKey(binding, namespace)
 *
 * Purpose: make the reconciliation between the PR#5 bridge session key and
 * the frozen authority vocabulary EXECUTABLE instead of prose-only.
 *
 * The PR#5 bridge derives, per inbound event:
 *
 *   session = JSON.stringify(['whatsapp', account, chat, sender])
 *
 * This helper proves that string is a PROJECTION of the frozen
 * ChannelBinding perimeter {channel, account, conversation, sender} — with
 * the additions a FULL reconciliation requires:
 *   - an explicit, host-verified `isGroup` (the bridge infers group-ness from
 *     the JID shape; the frozen contract requires the binding to CARRY it),
 *   - an AUTHENTICATED `sender` (required here; the frozen derivePrincipal
 *     only appends the sender when present — an absent sender keeps the
 *     account-level derivation, which is NOT full reconciliation),
 *   - the authenticated `device` id when the channel has device bindings
 *     (carried in the projection record; it does NOT enter the four-slot
 *     session key, which must stay byte-compatible with the bridge).
 *
 * Fail-closed discipline (mirrors the frozen gates):
 *   - every identifier must be a NON-EMPTY string;
 *   - no identifier may contain the canonical namespace separator (NUL),
 *     mirroring deriveBindingKey's separator discipline in
 *     packages/gateway/src/ordis-pairing.ts;
 *   - `isGroup` must be an explicit boolean (never defaulted);
 *   - `channel` must be exactly "whatsapp" (the projection is
 *     channel-specific by construction).
 *
 * The session key itself is a JSON array encoding: JSON escaping makes it
 * injective over string tuples, so the bridge key has no separator-collision
 * problem. This helper re-asserts the discipline anyway (NUL refusal) so the
 * two canonicalization regimes can never be conflated.
 *
 * Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
 * parameter properties. EXPERIMENTAL ONLY — this module is never imported by
 * the gateway production path.
 */

import {
  derivePrincipal,
  conversationScope,
  memoryScopeKey,
} from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelBinding } from "../../packages/gateway/src/core/channel-authority-p14.ts";

/** The canonical namespace separator (frozen: deriveBindingKey, E-N02).
 *  Identifiers containing it are REFUSED — collision-free canonical keys. */
export const NAMESPACED_KEY_SEPARATOR = "\u0000";

/** The only channel this projection reconciles (the PR#5 bridge channel). */
export const BRIDGE_CHANNEL = "whatsapp";

export class BridgeProjectionError extends Error {}

/** A projected bridge session, reconciled with the frozen vocabulary. */
export interface BridgeSessionProjection {
  /** Byte-compatible with the bridge key:
   *  JSON.stringify(['whatsapp', account, chat, sender]). */
  readonly session: string;
  /** Frozen: derivePrincipal(binding) — principal:<channel>:<account>:sender:<sender>. */
  readonly principalId: string;
  /** Frozen: conversationScope(binding) — conv:<channel>:<conversation>:group|private. */
  readonly conversationScope: string;
  /** Frozen: memoryScopeKey(binding, namespace) — context-bound memory key. */
  memoryScopeKeyFor(namespace: string): string;
  /** The normalized, validated binding echo (read-only fields preserved). */
  readonly binding: ChannelBinding;
}

function requireIdentifier(name: string, value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new BridgeProjectionError(`binding.${name} must be a non-empty string (fail-closed)`);
  }
  if (value.includes(NAMESPACED_KEY_SEPARATOR)) {
    throw new BridgeProjectionError(
      `binding.${name} must not contain the canonical namespace separator (collision-free key discipline)`,
    );
  }
  return value;
}

/**
 * Project a host-verified ChannelBinding onto the bridge session key and the
 * frozen authority vocabulary. PURE + deterministic. REFUSES (fail-closed)
 * any binding that is not fully reconcilable:
 *   - channel must be "whatsapp";
 *   - account, conversation and sender must be non-empty, separator-free;
 *   - isGroup must be an EXPLICIT boolean (host-verified; never inferred);
 *   - device (optional in the frozen type) must be separator-free when set.
 */
export function projectBridgeSession(binding: ChannelBinding): BridgeSessionProjection {
  if (!binding || typeof binding !== "object") {
    throw new BridgeProjectionError("binding must be an object (fail-closed)");
  }
  if (binding.channel !== BRIDGE_CHANNEL) {
    throw new BridgeProjectionError(
      `binding.channel must be "${BRIDGE_CHANNEL}" (the projection is channel-specific); got ${String(binding.channel)}`,
    );
  }
  const account = requireIdentifier("account", binding.account);
  const conversation = requireIdentifier("conversation", binding.conversation);
  // Full reconciliation REQUIRES the authenticated sender: derivePrincipal
  // only appends ":sender:<id>" when the binding carries one; an absent
  // sender would silently degrade to the account-level derivation.
  const sender = requireIdentifier("sender", binding.sender);
  if (typeof binding.isGroup !== "boolean") {
    throw new BridgeProjectionError(
      "binding.isGroup must be an EXPLICIT host-verified boolean (never defaulted, never inferred from the JID shape)",
    );
  }
  if (binding.device !== undefined) {
    requireIdentifier("device", binding.device);
  }

  // Byte-compatible with the bridge: JSON.stringify(['whatsapp', account, chat, sender]).
  const session = JSON.stringify([BRIDGE_CHANNEL, account, conversation, sender]);

  const normalized: ChannelBinding = Object.freeze({
    channel: BRIDGE_CHANNEL,
    account,
    conversation,
    sender,
    isGroup: binding.isGroup,
    ...(binding.device !== undefined ? { device: binding.device } : {}),
  });

  return {
    session,
    principalId: derivePrincipal(normalized),
    conversationScope: conversationScope(normalized),
    memoryScopeKeyFor: (namespace: string) =>
      memoryScopeKey(normalized, requireIdentifier("namespace", namespace)),
    binding: normalized,
  };
}

/**
 * The bridge-side key expression, mirrored here so the witness can assert
 * byte-compatibility between the bridge's ad-hoc key and the projection.
 * Mirrors bridge.mjs: JSON.stringify(['whatsapp', account, chat, sender]).
 */
export function bridgeSessionKey(account: string, chat: string, sender: string): string {
  return JSON.stringify([BRIDGE_CHANNEL, account, chat, sender]);
}
