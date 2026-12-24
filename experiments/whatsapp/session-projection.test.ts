/**
 * P15-C (REV-G-001-53 §4) — EXPERIMENTAL witness for the session-key
 * projection (experiments/whatsapp/session-projection.ts). OFFLINE: no
 * network, no WhatsApp client library, no gateway startup. Synthetic JIDs
 * only. Asserts the reconciliation between the PR#5 bridge session key and
 * the FROZEN channel-authority vocabulary (read-only import):
 *   - byte-compatibility of the projected session key with the bridge key;
 *   - principal / conversation-scope / memory-scope reconciliation;
 *   - sender-distinctness and private/group structural separation (BC04);
 *   - fail-closed refusals (absent sender, absent isGroup, wrong channel,
 *     empty identifiers, canonical namespace separator).
 *
 * Node --experimental-strip-types: NO enums, NO namespaces.
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  BRIDGE_CHANNEL,
  BridgeProjectionError,
  NAMESPACED_KEY_SEPARATOR,
  bridgeSessionKey,
  projectBridgeSession,
} from "./session-projection.ts";
import {
  conversationScope,
  derivePrincipal,
  memoryScopeKey,
  type ChannelBinding,
} from "../../packages/gateway/src/core/channel-authority-p14.ts";

const ACCOUNT = "1@s.whatsapp.net";
const DEVICE = "1:8@s.whatsapp.net";
const ALICE = "2@lid";
const BOB = "3@lid";
const ROOM = "4@g.us";

function dmBinding(overrides: Partial<ChannelBinding> = {}): ChannelBinding {
  return {
    channel: "whatsapp",
    account: ACCOUNT,
    conversation: ALICE,
    sender: ALICE,
    isGroup: false,
    ...overrides,
  };
}

function groupBinding(sender: string, overrides: Partial<ChannelBinding> = {}): ChannelBinding {
  return {
    channel: "whatsapp",
    account: ACCOUNT,
    conversation: ROOM,
    sender,
    isGroup: true,
    ...overrides,
  };
}

test("W1 — DM projection is byte-compatible with the bridge key and equals the frozen scopes", () => {
  const p = projectBridgeSession(dmBinding({ device: DEVICE }));
  // Byte-compatibility with bridge.mjs: JSON.stringify(['whatsapp', account, chat, sender]).
  assert.equal(p.session, bridgeSessionKey(ACCOUNT, ALICE, ALICE));
  assert.equal(p.session, JSON.stringify([BRIDGE_CHANNEL, ACCOUNT, ALICE, ALICE]));
  // The frozen primitives over the SAME binding yield exactly the projected values.
  assert.equal(p.principalId, derivePrincipal(dmBinding()));
  assert.equal(p.conversationScope, conversationScope(dmBinding()));
  assert.equal(p.memoryScopeKeyFor("oi"), memoryScopeKey(dmBinding(), "oi"));
  assert.equal(p.conversationScope, "conv:whatsapp:" + ALICE + ":private");
  assert.equal(p.principalId, "principal:whatsapp:" + ACCOUNT + ":sender:" + ALICE);
  // Device is carried in the binding echo but does NOT alter the session key.
  assert.equal(p.binding.device, DEVICE);
  assert.equal(p.session, bridgeSessionKey(ACCOUNT, ALICE, ALICE));
});

test("W2 — group projection: per-sender distinctness (two senders => two principals, two scopes)", () => {
  const a = projectBridgeSession(groupBinding(ALICE));
  const b = projectBridgeSession(groupBinding(BOB));
  assert.notEqual(a.session, b.session);
  assert.notEqual(a.principalId, b.principalId);
  assert.notEqual(a.memoryScopeKeyFor("oi"), b.memoryScopeKeyFor("oi"));
  assert.equal(a.conversationScope, conversationScope(groupBinding(ALICE)));
  assert.equal(a.conversationScope, "conv:whatsapp:" + ROOM + ":group");
  assert.ok(a.memoryScopeKeyFor("oi").includes(":group:whatsapp:" + ROOM));
  assert.equal(a.session, bridgeSessionKey(ACCOUNT, ROOM, ALICE));
});

test("W3 — private and group memory scopes are STRUCTURALLY distinct (BC04)", () => {
  // Same conversation identifier used private vs group: the keys differ by
  // construction (the frozen memoryScopeKey embeds the isGroup dimension).
  const priv = projectBridgeSession(dmBinding({ conversation: "shared-id", sender: ALICE }));
  const grp = projectBridgeSession(groupBinding(ALICE, { conversation: "shared-id" }));
  assert.notEqual(priv.memoryScopeKeyFor("oi"), grp.memoryScopeKeyFor("oi"));
  assert.ok(priv.memoryScopeKeyFor("oi").includes(":private:"));
  assert.ok(grp.memoryScopeKeyFor("oi").includes(":group:"));
  // Namespaces are separate keys; an empty namespace is refused (fail-closed).
  assert.notEqual(priv.memoryScopeKeyFor("oi"), priv.memoryScopeKeyFor("jobs"));
  assert.throws(() => priv.memoryScopeKeyFor("  "), BridgeProjectionError);
});

test("W4 — projection is injective over the (account, chat, sender) tuple", () => {
  const keys = new Set<string>();
  for (const account of [ACCOUNT, "9@s.whatsapp.net"]) {
    for (const chat of [ALICE, BOB, ROOM]) {
      for (const sender of [ALICE, BOB]) {
        const p = projectBridgeSession({
          channel: "whatsapp",
          account,
          conversation: chat,
          sender,
          isGroup: chat === ROOM,
        });
        assert.equal(p.session, bridgeSessionKey(account, chat, sender));
        keys.add(p.session);
      }
    }
  }
  // 2 accounts x 3 chats x 2 senders = 12 distinct tuples => 12 distinct keys.
  assert.equal(keys.size, 12);
});

test("W5 — fail-closed refusals: incomplete or non-conforming bindings are REFUSED", () => {
  // Absent sender => refusal (full reconciliation requires the authenticated sender).
  assert.throws(() => projectBridgeSession(dmBinding({ sender: undefined })), BridgeProjectionError);
  // Absent isGroup => refusal (never defaulted, never inferred).
  assert.throws(
    () => projectBridgeSession({ ...dmBinding(), isGroup: undefined as unknown as boolean }),
    BridgeProjectionError,
  );
  // Wrong channel => refusal (the projection is channel-specific).
  assert.throws(
    () => projectBridgeSession({ ...dmBinding(), channel: "telegram" }),
    BridgeProjectionError,
  );
  // Empty identifiers => refusal.
  assert.throws(() => projectBridgeSession(dmBinding({ conversation: "  " })), BridgeProjectionError);
  assert.throws(() => projectBridgeSession(dmBinding({ account: "" })), BridgeProjectionError);
  // Canonical namespace separator (NUL) inside any identifier => refusal
  // (mirrors deriveBindingKey's collision-free discipline).
  assert.throws(
    () => projectBridgeSession(dmBinding({ sender: ALICE + NAMESPACED_KEY_SEPARATOR + "x" })),
    BridgeProjectionError,
  );
  assert.throws(
    () => projectBridgeSession(dmBinding({ device: DEVICE + NAMESPACED_KEY_SEPARATOR })),
    BridgeProjectionError,
  );
  // Non-object binding => refusal.
  assert.throws(() => projectBridgeSession(null as unknown as ChannelBinding), BridgeProjectionError);
});

test("W6 — sender-distinctness matches the frozen derivePrincipal R09 semantics", () => {
  // Two DIFFERENT senders on the SAME account yield DIFFERENT principals —
  // the same guarantee the bridge grants() exact-match rows enforce.
  const a = projectBridgeSession(groupBinding(ALICE));
  const b = projectBridgeSession(groupBinding(BOB));
  assert.equal(a.principalId, derivePrincipal(groupBinding(ALICE)));
  assert.equal(b.principalId, derivePrincipal(groupBinding(BOB)));
  assert.notEqual(a.principalId, b.principalId);
  // An account-level binding (no sender) is a DIFFERENT principal — the
  // projection refuses it instead of silently degrading.
  assert.throws(() => projectBridgeSession({ ...groupBinding(ALICE), sender: undefined }), BridgeProjectionError);
});
