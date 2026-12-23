// OI — P14-D (R04 rework): channel authority + memory separation tests.
// Verifies (src/core/channel-authority-p14.ts): the principal is derived from
// HOST-VERIFIED bindings (channel+account, canonicalized — never raw text),
// same-person sharing ONLY via explicit verified association, conversation
// scope (private vs group), device binding, recipient scope, action scope,
// context-bound memory scopes (private memory unreachable in a group), and
// EXPLICIT refusal when no applicable policy exists. Includes the eight
// mandatory witnesses of the rework. Gating/presentation only — the dispatch
// gate (AUTH-06) remains the enforcement point.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  derivePrincipal,
  resolveAssociatedIdentities,
  mayShareIdentities,
  conversationScope,
  memoryScopeKey,
  evaluateChannelAction,
} from "../src/core/channel-authority-p14.ts";
import type {
  ChannelBinding,
  ChannelActionRequest,
  ChannelPolicy,
  PrincipalAssociation,
} from "../src/core/channel-authority-p14.ts";

function binding(over: Partial<ChannelBinding> = {}): ChannelBinding {
  return { channel: "whatsapp", account: "manu", conversation: "conv-1", isGroup: false, ...over };
}
function fullPolicy(over: Partial<ChannelPolicy> = {}): ChannelPolicy {
  return {
    actionWhitelist: ["send_msg", "memory_search"],
    authorizedRecipients: ["alice", "team"],
    authorizedGroups: ["group-1"],
    readableMemory: ["notes"],
    writableMemory: ["notes"],
    ...over,
  };
}
function req(over: Partial<ChannelActionRequest> = {}): ChannelActionRequest {
  return { binding: binding(), action: "send_msg", ...over };
}

// --- Base contract ---------------------------------------------------------

test("R04: principal derives from the host-verified binding (channel+account), canonicalized", () => {
  const wa = derivePrincipal(binding({ channel: "whatsapp", account: " Manu " }));
  assert.equal(wa, "principal:whatsapp:manu");
  // Same principal across conversations of the SAME channel+account.
  assert.equal(derivePrincipal(binding({ conversation: "conv-2" })), wa);
});

test("R04: memory scopes are principal-bound, conversation-bound and context-bound", () => {
  const waPrivate = memoryScopeKey(binding(), "notes");
  const tgPrivate = memoryScopeKey(binding({ channel: "telegram" }), "notes");
  const waGroup = memoryScopeKey(binding({ isGroup: true, conversation: "group-1" }), "notes");
  assert.notEqual(waPrivate, tgPrivate);  // different channels -> different keys
  assert.notEqual(waPrivate, waGroup);     // private vs group -> structurally distinct
  assert.equal(waPrivate, memoryScopeKey(binding({ conversation: "conv-1" }), "notes")); // stable
});

test("R04: same-person identities share ONLY via explicit verified association", () => {
  const wa = binding({ channel: "whatsapp" });
  const tg = binding({ channel: "telegram" });
  // No association => no sharing (even for the same person/account text).
  assert.equal(mayShareIdentities(wa, tg, []), false);
  assert.deepEqual(resolveAssociatedIdentities(wa, []), []);
  // Explicit host-verified association => sharing allowed.
  const assoc: PrincipalAssociation[] = [
    { principal: "principal:whatsapp:manu", associated: ["principal:telegram:manu"] },
  ];
  assert.equal(mayShareIdentities(wa, tg, assoc), true);
  assert.deepEqual(resolveAssociatedIdentities(wa, assoc), ["principal:telegram:manu"]);
  // Unrelated principals never share via association.
  assert.equal(mayShareIdentities(wa, binding({ account: "eve" }), assoc), false);
});

test("R04: admitted path returns scopes + explicit decision fields", () => {
  const d = evaluateChannelAction(
    req({ recipients: ["alice"], device: "device-a", memoryNamespace: "notes" }),
    fullPolicy(),
  );
  assert.equal(d.admitted, true);
  assert.equal(d.denial, undefined);
  assert.equal(d.principalId, "principal:whatsapp:manu");
  assert.equal(d.conversationScope, "conv:whatsapp:conv-1:private");
  assert.equal(d.memoryScopeKey, memoryScopeKey(binding(), "notes"));
  assert.match(d.reason, /AUTH-06/);
});

// --- The eight mandatory witnesses (BC04) ----------------------------------

// W1 — same textual identifier on two different channels.
test("BC04-W1: same textual identifier on two channels => distinct principals, no sharing", () => {
  const wa = binding({ channel: "whatsapp", account: "manu" });
  const tg = binding({ channel: "telegram", account: "manu" });
  const pWa = derivePrincipal(wa);
  const pTg = derivePrincipal(tg);
  assert.notEqual(pWa, pTg);
  assert.equal(pWa, "principal:whatsapp:manu");
  assert.equal(pTg, "principal:telegram:manu");
  assert.notEqual(memoryScopeKey(wa, "notes"), memoryScopeKey(tg, "notes"));
  assert.equal(mayShareIdentities(wa, tg, []), false);
});

// W2 — same person in private conversation and group.
test("BC04-W2: same person in private chat and group => distinct conversation scopes", () => {
  const priv = binding({ isGroup: false, conversation: "conv-1" });
  const grp = binding({ isGroup: true, conversation: "group-1" });
  assert.equal(derivePrincipal(priv), derivePrincipal(grp)); // same person, same channel account
  assert.notEqual(conversationScope(priv), conversationScope(grp));
  assert.match(conversationScope(priv), /:private$/);
  assert.match(conversationScope(grp), /:group$/);
  assert.notEqual(memoryScopeKey(priv, "notes"), memoryScopeKey(grp, "notes"));
});

// W3 — authorized group with a sender lacking the necessary permissions.
test("BC04-W3: authorized group does NOT compensate for the sender's missing action permission", () => {
  const policy = fullPolicy(); // group-1 authorized; whitelist admits only send_msg/memory_search
  const d = evaluateChannelAction(
    req({ binding: binding({ isGroup: true, conversation: "group-1" }), action: "exec" }),
    policy,
  );
  assert.equal(d.admitted, false);
  assert.equal(d.denial, "action_not_allowed");
  // The SAME action admitted for the same group when whitelisted.
  const ok = evaluateChannelAction(
    req({ binding: binding({ isGroup: true, conversation: "group-1" }), action: "send_msg", recipients: ["alice"] }),
    policy,
  );
  assert.equal(ok.admitted, true);
  // An UNauthorized group is refused even for a whitelisted action.
  const badGroup = evaluateChannelAction(
    req({ binding: binding({ isGroup: true, conversation: "group-999" }), action: "send_msg" }),
    policy,
  );
  assert.equal(badGroup.admitted, false);
  assert.equal(badGroup.denial, "group_not_authorized");
});

// W4 — recipient outside the whitelist.
test("BC04-W4: recipient outside the whitelist => explicit refusal", () => {
  const outside = evaluateChannelAction(req({ recipients: ["alice", "eve"] }), fullPolicy());
  assert.equal(outside.admitted, false);
  assert.equal(outside.denial, "recipient_not_authorized");
  assert.match(outside.reason, /eve/);
  const missing = evaluateChannelAction(req({ recipients: ["alice"] }), fullPolicy({ authorizedRecipients: undefined }));
  assert.equal(missing.admitted, false);
  assert.equal(missing.denial, "recipient_whitelist_missing");
  const inside = evaluateChannelAction(req({ recipients: ["alice", "team"] }), fullPolicy());
  assert.equal(inside.admitted, true);
});

// W5 — revocation during an open conversation (live re-evaluation).
test("BC04-W5: revocation mid-conversation => next evaluation refuses", () => {
  const policy = fullPolicy();
  const before = evaluateChannelAction(req({ action: "send_msg" }), policy);
  assert.equal(before.admitted, true);
  // Revocation: the action is removed from the whitelist while the conversation is open.
  const revoked = fullPolicy({ actionWhitelist: ["memory_search"] });
  const after = evaluateChannelAction(req({ action: "send_msg" }), revoked);
  assert.equal(after.admitted, false);
  assert.equal(after.denial, "action_not_allowed");
  // A previously-revoked action re-admitted only when the policy changes again.
  assert.equal(evaluateChannelAction(req({ action: "send_msg" }), policy).admitted, true);
});

// W6 — attempt to use private memory in a group.
test("BC04-W6: private memory is structurally unreachable from a group context", () => {
  const priv = binding({ isGroup: false, conversation: "conv-1" });
  const grp = binding({ isGroup: true, conversation: "group-1" });
  const privateScope = memoryScopeKey(priv, "notes");
  const groupScope = memoryScopeKey(grp, "notes");
  assert.notEqual(privateScope, groupScope);
  assert.match(privateScope, /:private:whatsapp:conv-1$/);
  assert.match(groupScope, /:group:whatsapp:group-1$/);
  // A group request can NEVER produce the private-scoped key.
  const d = evaluateChannelAction(
    req({ binding: grp, action: "memory_search", memoryNamespace: "notes" }),
    fullPolicy(),
  );
  assert.equal(d.admitted, true);
  assert.equal(d.memoryScopeKey, groupScope);
  assert.notEqual(d.memoryScopeKey, privateScope);
  // Namespace policy: a namespace outside the readable scope is refused.
  const denied = evaluateChannelAction(
    req({ binding: grp, action: "memory_search", memoryNamespace: "secrets" }),
    fullPolicy(),
  );
  assert.equal(denied.admitted, false);
  assert.equal(denied.denial, "memory_namespace_not_readable");
  const deniedWrite = evaluateChannelAction(
    req({ binding: grp, action: "memory_search", memoryNamespace: "notes", memoryWrite: true }),
    fullPolicy({ writableMemory: [] }),
  );
  assert.equal(deniedWrite.admitted, false);
  assert.equal(deniedWrite.denial, "memory_namespace_not_writable");
});

// W7 — device different from the authorized one.
test("BC04-W7: device outside the authorized binding => refusal", () => {
  const policy = fullPolicy({ authorizedDevices: ["device-a"] });
  const okDevice = evaluateChannelAction(req({ device: "device-a" }), policy);
  assert.equal(okDevice.admitted, true);
  const bad = evaluateChannelAction(req({ device: "device-b" }), policy);
  assert.equal(bad.admitted, false);
  assert.equal(bad.denial, "device_not_authorized");
  // The binding's device is used when the request carries none.
  const fromBindingOk = evaluateChannelAction(req({ binding: binding({ device: "device-a" }) }), policy);
  assert.equal(fromBindingOk.admitted, true);
  const fromBindingBad = evaluateChannelAction(req({ binding: binding({ device: "device-b" }) }), policy);
  assert.equal(fromBindingBad.admitted, false);
  assert.equal(fromBindingBad.denial, "device_not_authorized");
  // No device at all while the policy binds devices => refusal.
  const none = evaluateChannelAction(req(), policy);
  assert.equal(none.admitted, false);
  assert.equal(none.denial, "device_not_authorized");
});

// W8 — absent or unreadable policy.
test("BC04-W8: absent/unreadable policy => EXPLICIT refusal (fail-closed)", () => {
  const absent = evaluateChannelAction(req(), undefined);
  assert.equal(absent.admitted, false);
  assert.equal(absent.denial, "policy_unavailable");
  const empty = evaluateChannelAction(req({ action: "exec" }), fullPolicy({ actionWhitelist: [] }));
  assert.equal(empty.admitted, false);
  assert.equal(empty.denial, "no_applicable_policy");
  const privEmpty = evaluateChannelAction(
    req({ action: "exec" }),
    fullPolicy({ actionWhitelist: [], privilegedActions: ["exec"] }),
  );
  assert.equal(privEmpty.admitted, false);
  assert.equal(privEmpty.denial, "privileged_action_without_applicable_policy");
  const privNoWhitelist = evaluateChannelAction(
    req({ action: "exec" }),
    fullPolicy({ actionWhitelist: undefined, privilegedActions: ["exec"] }),
  );
  assert.equal(privNoWhitelist.admitted, false);
  assert.equal(privNoWhitelist.denial, "privileged_action_without_applicable_policy");
});

test("R04: determinism — identical input => identical decision", () => {
  const r = req({ recipients: ["alice"], memoryNamespace: "notes" });
  const p = fullPolicy();
  assert.deepEqual(evaluateChannelAction(r, p), evaluateChannelAction(r, p));
});
