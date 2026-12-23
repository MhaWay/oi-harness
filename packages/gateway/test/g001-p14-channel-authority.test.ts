// OI — P14-D: channel compatibility contract tests.
// Verifies (src/core/channel-authority-p14.ts): the principal is derived from
// the AUTHENTICATED sender (never message content), per-user memory separation,
// the per-action whitelist, and authorized recipients. Gating/presentation
// only — the dispatch gate (AUTH-06) remains the enforcement point.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  derivePrincipal,
  isActionAdmissible,
  areRecipientsAuthorized,
  memoryScopeKey,
  evaluateChannelAction,
} from "../src/core/channel-authority-p14.ts";
import type { ChannelIdentity, ChannelActionRequest, ChannelPolicy } from "../src/core/channel-authority-p14.ts";

function identity(sender: string, conversation = "conv1", extra: Partial<ChannelIdentity> = {}): ChannelIdentity {
  return { authenticatedSender: sender, conversation, ...extra };
}

test("P14-D: principal derives from the AUTHENTICATED sender, not message content", () => {
  // The principal is a pure function of the authenticated sender; message body
  // is never an input, so a message cannot spoof authority.
  const a = derivePrincipal(identity("alice"));
  const b = derivePrincipal(identity("bob"));
  const a2 = derivePrincipal(identity("alice", "conv2"));
  assert.notEqual(a, b);            // different senders -> different principals
  assert.equal(a, a2);              // same sender (any conversation) -> same principal
  assert.equal(a, "principal:alice");
});

test("P14-D: per-user memory separation (no cross-user memory disclosure)", () => {
  const alice = derivePrincipal(identity("alice"));
  const bob = derivePrincipal(identity("bob"));
  const aliceNotes = memoryScopeKey(alice, "notes");
  const bobNotes = memoryScopeKey(bob, "notes");
  assert.notEqual(aliceNotes, bobNotes); // same namespace, different principals -> distinct keys
  assert.equal(memoryScopeKey(alice, "notes"), memoryScopeKey(alice, "notes")); // stable per user
  assert.ok(aliceNotes.startsWith("principal:alice::"));
});

test("P14-D: per-action whitelist admits only listed actions", () => {
  const req: ChannelActionRequest = { action: "read_file", principalId: "principal:alice" };
  const withList: ChannelPolicy = { actionWhitelist: ["read_file", "memory_search"] };
  const noList: ChannelPolicy = {};
  assert.equal(isActionAdmissible(req, withList), true);
  assert.equal(isActionAdmissible({ ...req, action: "exec" }, withList), false);
  assert.equal(isActionAdmissible(req, noList), true); // no whitelist = no constraint here
});

test("P14-D: authorized recipients gate the action (conservative)", () => {
  const policy: ChannelPolicy = { authorizedRecipients: ["alice", "team"] };
  assert.equal(areRecipientsAuthorized({ action: "x", principalId: "p", recipients: ["alice"] }, policy), true);
  assert.equal(areRecipientsAuthorized({ action: "x", principalId: "p", recipients: ["alice", "team"] }, policy), true);
  assert.equal(areRecipientsAuthorized({ action: "x", principalId: "p", recipients: ["eve"] }, policy), false);
  assert.equal(areRecipientsAuthorized({ action: "x", principalId: "p" }, policy), false); // restricted but none given
  assert.equal(areRecipientsAuthorized({ action: "x", principalId: "p", recipients: ["alice"] }, {}), true); // no restriction
});

test("P14-D: evaluateChannelAction combines whitelist AND recipients", () => {
  const policy: ChannelPolicy = { actionWhitelist: ["send_msg"], authorizedRecipients: ["alice"] };
  const ok = evaluateChannelAction({ action: "send_msg", principalId: "principal:alice", recipients: ["alice"] }, policy);
  assert.equal(ok.admissible, true);
  const badAction = evaluateChannelAction({ action: "exec", principalId: "principal:alice", recipients: ["alice"] }, policy);
  assert.equal(badAction.admissible, false);
  const badRecipient = evaluateChannelAction({ action: "send_msg", principalId: "principal:alice", recipients: ["eve"] }, policy);
  assert.equal(badRecipient.admissible, false);
  assert.match(badRecipient.reason, /not authorized/);
});
