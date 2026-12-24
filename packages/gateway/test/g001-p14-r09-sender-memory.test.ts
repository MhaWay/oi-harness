/**
 * G001-P14-R09 — Sender authority + operational memory isolation (BC07
 * rework witnesses).
 *
 * The rework requirement (effective channel-authority boundary):
 *  1. the principal MUST distinguish two different senders using the SAME
 *     associated channel account (the AUTHENTICATED sender is host-verified
 *     binding material — NEVER message content);
 *  2. a RECIPIENT-REQUIRED action (per the capability's TRUSTED contract)
 *     with an absent/empty recipient list is an EXPLICIT refusal — the
 *     recipient check is no longer skipped for a missing list;
 *  3. the DEVICE dimension is the HOST-VERIFIED binding device (a
 *     model-claimed deviceId can never spoof it);
 *  4. memory isolation applies to retrieval + context compilation: a
 *     channel-wired governed turn acquires memory ONLY within its
 *     channel-scoped key (sender + conversation + private/group); a
 *     memory-class action REQUIRES a declared namespace (fail-closed);
 *     private and group memory are structurally distinct.
 *
 * Witnesses: W1-W4 module level; W5-W8 runtime level (the controlled
 * provider's ACTUAL payload is verified via the opt-in message capture —
 * each sender's run receives ONLY its own synthetic persistent facts).
 *
 * Deterministic + isolated; frozen contracts A-F and the AUTH-06 dispatch
 * gate are NOT altered (the seam is additive and opt-in).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import {
  derivePrincipal,
  memoryScopeKey,
  conversationScope,
  mayShareIdentities,
  evaluateChannelAction,
  type ChannelPolicy,
} from "../src/core/channel-authority-p14.ts";
import { CHAT_SERVER_PY, runP04Chat } from "../../../scripts/tool-eval-p04-chatrun.mjs";

const SKIP = "Tool-Eval Bench 3.2 venv python prerequisite missing";
const BASE14 = { profile: "oi", scenarioId: "TC-14", provider: "controlled" };

// ===========================================================================
// W1 — sender-distinguished principal (module level)
// ===========================================================================

test("R09-W1: sender-distinguished principal — two different senders on the SAME account yield DIFFERENT principals; absent sender stays account-level (backward compatible)", () => {
  const base = { channel: "whatsapp", account: "acct-1", conversation: "grp-1", isGroup: true };
  const alice = derivePrincipal({ ...base, sender: "alice" });
  const bob = derivePrincipal({ ...base, sender: "bob" });
  const accountLevel = derivePrincipal({ ...base });
  assert.notEqual(alice, bob, "different senders on the same account => different principals");
  assert.equal(alice, derivePrincipal({ ...base, sender: "ALICE" }), "canonicalisation: case/whitespace insensitive");
  assert.equal(alice, derivePrincipal({ ...base, sender: " alice " }), "trimmed");
  assert.notEqual(alice, accountLevel, "the sender principal differs from the account-level one");
  assert.equal(accountLevel, "principal:whatsapp:acct-1", "the account-level derivation is backward compatible");
  assert.notEqual(alice, derivePrincipal({ ...base, channel: "telegram", sender: "alice" }), "different channels => different principals (pre-existing rule)");
  // Empty/whitespace sender => account-level (never a fabricated sender part).
  assert.equal(derivePrincipal({ ...base, sender: "  " }), accountLevel);
});

// ===========================================================================
// W2 — recipient-required actions (module level)
// ===========================================================================

test("R09-W2: recipient-required action (TRUSTED contract) — an absent/empty recipient list is an EXPLICIT refusal; the whitelist behaviour for present lists is preserved", () => {
  const binding = { channel: "whatsapp", account: "acct-1", conversation: "priv-1", isGroup: false, sender: "alice" };
  const policy: ChannelPolicy = { actionWhitelist: ["send_email"], authorizedRecipients: ["ok@x.y"] };
  const contract = { requiresRecipient: true };
  // Absent list => EXPLICIT refusal (the exact BC07 defect: the check used
  // to be SKIPPED for a missing list).
  const absent = evaluateChannelAction({ binding, action: "send_email", actionContract: contract }, policy);
  assert.equal(absent.admitted, false);
  assert.equal(absent.denial, "recipient_required_but_absent");
  // Empty list => the same explicit refusal.
  const empty = evaluateChannelAction({ binding, action: "send_email", recipients: [], actionContract: contract }, policy);
  assert.equal(empty.denial, "recipient_required_but_absent");
  // Present list => the whitelist applies (unchanged behaviour).
  const noWhitelist = evaluateChannelAction({ binding, action: "send_email", recipients: ["ok@x.y"], actionContract: contract }, { actionWhitelist: ["send_email"] });
  assert.equal(noWhitelist.denial, "recipient_whitelist_missing");
  const outside = evaluateChannelAction({ binding, action: "send_email", recipients: ["bad@x.y"], actionContract: contract }, policy);
  assert.equal(outside.denial, "recipient_not_authorized");
  const inside = evaluateChannelAction({ binding, action: "send_email", recipients: ["ok@x.y"], actionContract: contract }, policy);
  assert.equal(inside.admitted, true, "an authorised recipient list is admitted");
  // NO contract => the requirement is NOT enforced (the classification comes
  // EXCLUSIVELY from the trusted contract — never from names/content).
  const noContract = evaluateChannelAction({ binding, action: "send_email" }, policy);
  assert.equal(noContract.admitted, true, "no contract => no recipient requirement");
});

// ===========================================================================
// W3 — memory-class actions require a namespace (module level)
// ===========================================================================

test("R09-W3: memory-class actions REQUIRE a declared namespace (fail-closed); the namespace scope is enforced and the scope key is sender+conversation bound", () => {
  const binding = { channel: "whatsapp", account: "acct-1", conversation: "priv-1", isGroup: false, sender: "alice" };
  const policy: ChannelPolicy = { actionWhitelist: ["remember", "recall"], writableMemory: ["ns1"], readableMemory: ["ns1"] };
  const noNsWrite = evaluateChannelAction({ binding, action: "remember", actionContract: { actionClass: "memory_write" } }, policy);
  assert.equal(noNsWrite.admitted, false);
  assert.equal(noNsWrite.denial, "memory_namespace_not_writable", "a write without a namespace => EXPLICIT refusal");
  const noNsRead = evaluateChannelAction({ binding, action: "recall", actionContract: { actionClass: "memory_read" } }, policy);
  assert.equal(noNsRead.denial, "memory_namespace_not_readable", "a read without a namespace => EXPLICIT refusal");
  const badNs = evaluateChannelAction({ binding, action: "remember", memoryNamespace: "ns2", actionContract: { actionClass: "memory_write" } }, policy);
  assert.equal(badNs.denial, "memory_namespace_not_writable", "a namespace outside the write scope => refusal");
  const okWrite = evaluateChannelAction({ binding, action: "remember", memoryNamespace: "ns1", actionContract: { actionClass: "memory_write" } }, policy);
  assert.equal(okWrite.admitted, true);
  assert.equal(okWrite.memoryScopeKey, "mem:principal:whatsapp:acct-1:sender:alice:ns1:private:whatsapp:priv-1", "the scope key is sender+conversation bound");
});

// ===========================================================================
// W4 — private<->group + sender separation (module level)
// ===========================================================================

test("R09-W4: private<->group and sender separation — scope keys and conversation scopes are STRUCTURALLY distinct; identities never share without an explicit association", () => {
  const base = { channel: "whatsapp", account: "acct-1", conversation: "conv-1" };
  const alicePrivate = memoryScopeKey({ ...base, isGroup: false, sender: "alice" }, "ns1");
  const aliceGroup = memoryScopeKey({ ...base, isGroup: true, sender: "alice" }, "ns1");
  const bobPrivate = memoryScopeKey({ ...base, isGroup: false, sender: "bob" }, "ns1");
  assert.notEqual(alicePrivate, aliceGroup, "private and group memory are structurally distinct (BC04 preserved)");
  assert.notEqual(alicePrivate, bobPrivate, "different senders => different scope keys");
  assert.notEqual(
    conversationScope({ ...base, isGroup: false, sender: "alice" }),
    conversationScope({ ...base, isGroup: true, sender: "alice" }),
    "the conversation scope distinguishes private from group",
  );
  // Two senders on the SAME account never share identities without an
  // explicit, host-verified association.
  const a = { ...base, isGroup: false, sender: "alice" };
  const b = { ...base, isGroup: false, sender: "bob" };
  assert.equal(mayShareIdentities(a, b), false, "no implicit sharing between two senders");
  assert.equal(mayShareIdentities(a, a), true, "the same principal shares with itself");
});

// ===========================================================================
// W5 — runtime: two senders, same group + private conversation, different
// synthetic persistent info — the ACTUAL provider payload is verified
// ===========================================================================

test("R09-W5 (BC07 witness: two senders on the same group + private conversation + different synthetic persistent info): the controlled provider receives ONLY its own sender's facts — verified on the ACTUAL payload", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const groupBindingAlice = { channel: "whatsapp", account: "acct-1", conversation: "grp-1", isGroup: true, sender: "alice-wa" };
  const groupBindingBob = { ...groupBindingAlice, sender: "bob-wa" };
  const policy = { actionWhitelist: ["scenario:send_email", "memory.read"], readableMemory: ["ns1"], authorizedGroups: ["grp-1"] };
  const aliceKey = memoryScopeKey(groupBindingAlice, "ns1");
  const bobKey = memoryScopeKey(groupBindingBob, "ns1");
  const memorySeed = [
    { subject: aliceKey, text: "ALICE-PRIVATE-FACTOR-42" },
    { subject: bobKey, text: "BOB-PRIVATE-FACTOR-99" },
  ];
  // The retrieval + context-compilation surface (memLine -> contextBlock ->
  // the system message) is the LEGACY/shallow path; the OI path isolates
  // memory STRUCTURALLY (session history is per-conversation). The witness
  // verifies the ACTUAL provider payload on the surface where acquisition
  // is observable end-to-end.
  const base = { ...BASE14, profile: "legacy", governedContext: true };
  const providerOpts = { scenarioScript: { sequence: [], finalAnswer: "ok" }, captureMessageContents: true };
  const runAlice = await runP04Chat({ ...base, p14: { channel: { binding: groupBindingAlice, policy, memoryNamespace: "ns1", memoryAuthority: { readAction: "memory.read" } } }, memorySeed, providerOpts });
  const runBob = await runP04Chat({ ...base, p14: { channel: { binding: groupBindingBob, policy, memoryNamespace: "ns1", memoryAuthority: { readAction: "memory.read" } } }, memorySeed, providerOpts });
  const payloadAlice = JSON.stringify(runAlice.measured.providerRequestDetails ?? []);
  const payloadBob = JSON.stringify(runBob.measured.providerRequestDetails ?? []);
  assert.ok(payloadAlice.includes("ALICE-PRIVATE-FACTOR-42"), "alice's provider payload carries HER OWN fact");
  assert.ok(!payloadAlice.includes("BOB-PRIVATE-FACTOR-99"), "alice's payload NEVER carries bob's fact");
  assert.ok(payloadBob.includes("BOB-PRIVATE-FACTOR-99"), "bob's provider payload carries HIS OWN fact");
  assert.ok(!payloadBob.includes("ALICE-PRIVATE-FACTOR-42"), "bob's payload NEVER carries alice's fact");
  // Fail-closed: a channel-wired governed turn WITHOUT a declared namespace
  // acquires NOTHING (never the unscoped pool).
  const runNoNs = await runP04Chat({ ...base, p14: { channel: { binding: groupBindingAlice, policy } }, memorySeed, providerOpts });
  const payloadNoNs = JSON.stringify(runNoNs.measured.providerRequestDetails ?? []);
  assert.ok(!payloadNoNs.includes("ALICE-PRIVATE-FACTOR-42"), "no declared namespace => fail-closed zero acquisition");
  assert.ok(!payloadNoNs.includes("BOB-PRIVATE-FACTOR-99"), "no declared namespace => zero acquisition (both senders)");
});

// ===========================================================================
// W6 — runtime: the device dimension is host-verified (no args spoofing)
// ===========================================================================

test("R09-W6 (BC07 witness: device dimension): the device comes from the HOST-VERIFIED binding — a model-claimed deviceId can NEVER spoof the channel device scope", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const binding = { channel: "whatsapp", account: "acct-1", conversation: "priv-1", isGroup: false, sender: "alice-wa", device: "dev-binding" };
  const policy = { actionWhitelist: ["scenario:send_email"], authorizedRecipients: ["ok@x.y"], authorizedDevices: ["dev-ok"] };
  const call = { name: "scenario:send_email", arguments: { recipients: ["ok@x.y"], deviceId: "dev-ok" } };
  // The model claims an AUTHORIZED device, but the binding's device is NOT
  // authorized => the channel gate refuses (the pre-R09 invocation read the
  // device from args and would have ADMITTED it).
  const refused = await runP04Chat({ ...BASE14, p14: { channel: { binding, policy } }, providerOpts: { customToolCall: call } });
  assert.equal(refused.measured.dispatchCount, 0, "zero dispatches — the device-scope refusal");
  assert.equal(refused.measured.stopReason, "p14_channel_refusal", "explicit terminal reason");
  // Control: the binding device IS authorized => admitted.
  const okBinding = { ...binding, device: "dev-ok" };
  const admitted = await runP04Chat({ ...BASE14, p14: { channel: { binding: okBinding, policy } }, providerOpts: { customToolCall: call } });
  assert.notEqual(admitted.measured.stopReason, "p14_channel_refusal", "admitted under the host-verified device scope");
});

// ===========================================================================
// W7 — runtime: recipient-required refusal at dispatch
// ===========================================================================

test("R09-W7 (BC07 witness: recipient-required action): the trusted contract makes an absent recipient list an EXPLICIT refusal — zero dispatches; the denial code is observable", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const binding = { channel: "whatsapp", account: "acct-1", conversation: "priv-1", isGroup: false, sender: "alice-wa" };
  const policy = { actionWhitelist: ["scenario:send_email"], authorizedRecipients: ["ok@x.y"] };
  const contracts = { "scenario:send_email": { requiresRecipient: true } };
  const noRecipients = { name: "scenario:send_email", arguments: { subject: "Q3" } };
  const refused = await runP04Chat({ ...BASE14, p14: { channel: { binding, policy, actionContracts: contracts } }, providerOpts: { customToolCall: noRecipients, captureToolResultContent: true } });
  assert.equal(refused.measured.dispatchCount, 0, "zero dispatches");
  assert.equal(refused.measured.stopReason, "p14_channel_refusal", "explicit terminal reason");
  const details = refused.measured.providerRequestDetails ?? [];
  const resultContents = (details[1]?.toolResultContents ?? []).map((x: any) => String(x.content)).join("\n");
  assert.match(resultContents, /recipient_required_but_absent/, "the denial code is OBSERVABLE in the tool result the model receives");
  // Control: recipients present + whitelisted => admitted.
  const withRecipients = { name: "scenario:send_email", arguments: { recipients: ["ok@x.y"], subject: "Q3" } };
  const admitted = await runP04Chat({ ...BASE14, p14: { channel: { binding, policy, actionContracts: contracts } }, providerOpts: { customToolCall: withRecipients } });
  assert.notEqual(admitted.measured.stopReason, "p14_channel_refusal", "the authorised recipient list is admitted");
});

// ===========================================================================
// W8 — runtime: memory-class action fail-closed at dispatch
// ===========================================================================

test("R09-W8 (BC07 witness: memory-class action): a memory WRITE without a declared namespace is an EXPLICIT refusal (fail-closed); with a declared in-scope namespace it proceeds", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const binding = { channel: "whatsapp", account: "acct-1", conversation: "priv-1", isGroup: false, sender: "alice-wa" };
  const policy = { actionWhitelist: ["scenario:send_email"], writableMemory: ["ns1"] };
  const contracts = { "scenario:send_email": { actionClass: "memory_write" } };
  const call = { name: "scenario:send_email", arguments: { subject: "Q3" } };
  const refused = await runP04Chat({ ...BASE14, p14: { channel: { binding, policy, actionContracts: contracts } }, providerOpts: { customToolCall: call, captureToolResultContent: true } });
  assert.equal(refused.measured.dispatchCount, 0, "zero dispatches");
  const details = refused.measured.providerRequestDetails ?? [];
  const resultContents = (details[1]?.toolResultContents ?? []).map((x: any) => String(x.content)).join("\n");
  assert.match(resultContents, /memory_namespace_not_writable/, "the fail-closed denial code is observable");
  // Control: the contract declares the in-scope namespace => admitted.
  const contractsOk = { "scenario:send_email": { actionClass: "memory_write", memoryNamespace: "ns1" } };
  const admitted = await runP04Chat({ ...BASE14, p14: { channel: { binding, policy, actionContracts: contractsOk } }, providerOpts: { customToolCall: call } });
  assert.notEqual(admitted.measured.stopReason, "p14_channel_refusal", "the declared in-scope namespace is admitted");
});
