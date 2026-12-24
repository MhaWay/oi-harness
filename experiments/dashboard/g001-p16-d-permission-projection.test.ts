/**
 * P16-D (REV-G-001-55) — OWNER PERMISSION DASHBOARD PROJECTION witnesses.
 *
 * Pure witnesses for the dashboard projection module
 * (packages/gateway/src/dashboard-permission-projection.ts): the SEVEN
 * category admit/deny matrices (EVERY denial states its FROZEN
 * ChannelDenial code), the FOUR configuration templates' explicit row sets,
 * and the fail-closed guarantees (absence NEVER degrades to allow).
 *
 * OFFLINE: no network, no WhatsApp client, no gateway startup. Synthetic
 * host-verified bindings only. The projection REUSES the frozen vocabulary
 * (evaluateChannelAction / derivePrincipal / conversationScope /
 * memoryScopeKey) — NO second IAM.
 *
 * Node --experimental-strip-types: NO enums, NO namespaces.
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  DASHBOARD_CATEGORIES,
  DASHBOARD_TEMPLATES,
  TEMPLATE_OWNER,
  TEMPLATE_COLLABORATOR,
  TEMPLATE_AUTHORIZED_CONTACT,
  TEMPLATE_UNKNOWN,
  projectConversationalAccess,
  projectMemoryRead,
  projectMemoryWrite,
  projectToolAccess,
  projectDeviceControl,
  projectCommunications,
  projectAdministration,
  projectDashboardMatrix,
  projectSyntheticProof,
  SYNTHETIC_PROOF_LABEL,
  SYNTHETIC_FIXTURE_BINDINGS,
  ADMINISTRATION_CAPABILITY,
  type DashboardRow,
} from "../../packages/gateway/src/dashboard-permission-projection.ts";
import {
  evaluateChannelAction,
  derivePrincipal,
  memoryScopeKey,
  type ChannelBinding,
  type ChannelPolicy,
} from "../../packages/gateway/src/core/channel-authority-p14.ts";

// The frozen refusal-code vocabulary (the ONLY codes a denial may carry).
const FROZEN_DENIALS = new Set([
  "policy_unavailable",
  "no_applicable_policy",
  "privileged_action_without_applicable_policy",
  "action_not_allowed",
  "group_not_authorized",
  "recipient_whitelist_missing",
  "recipient_not_authorized",
  "recipient_required_but_absent",
  "device_not_authorized",
  "memory_namespace_not_readable",
  "memory_namespace_not_writable",
]);

function assertDenial(row: DashboardRow, code: string): void {
  assert.equal(row.allowed, false, "row must be a DENIAL");
  assert.equal(row.denial, code, "denial must carry the frozen code " + code);
  assert.ok(FROZEN_DENIALS.has(String(row.denial)), "denial code must be a FROZEN ChannelDenial");
}
function assertAllow(row: DashboardRow): void {
  assert.equal(row.allowed, true, "row must be an ALLOW");
  assert.equal(row.denial, undefined, "an allow carries NO denial code");
}

// A host-verified DM binding (owner, device bound).
const OWNER_DM: ChannelBinding = {
  channel: "whatsapp",
  account: "w-dm-account@s.whatsapp.net",
  sender: "w-dm-sender@s.whatsapp.net",
  conversation: "w-dm-chat@s.whatsapp.net",
  isGroup: false,
  device: "w-device:1@s.whatsapp.net",
};
// A host-verified GROUP binding.
const GROUP: ChannelBinding = {
  channel: "whatsapp",
  account: "w-grp-account@s.whatsapp.net",
  sender: "w-grp-sender@s.whatsapp.net",
  conversation: "w-grp-room@g.us",
  isGroup: true,
  device: "w-device:1@s.whatsapp.net",
};
// A DIFFERENT sender on the SAME account shape => a DISTINCT principal.
const GUEST_DM: ChannelBinding = {
  channel: "whatsapp",
  account: "w-guest-account@s.whatsapp.net",
  sender: "w-guest-sender@s.whatsapp.net",
  conversation: "w-guest-dm@s.whatsapp.net",
  isGroup: false,
};

// A full host policy (owner-shaped): every action explicit, device bound.
const FULL_POLICY: ChannelPolicy = {
  actionWhitelist: ["chat", "reply", "memory.read", "memory.write", "device.status", "tool:fs.read"],
  privilegedActions: [],
  authorizedRecipients: ["w-dm-chat@s.whatsapp.net", "w-guest-dm@s.whatsapp.net", "w-grp-room@g.us"],
  authorizedGroups: ["w-grp-room@g.us"],
  authorizedDevices: ["w-device:1@s.whatsapp.net"],
  readableMemory: ["oi.w"],
  writableMemory: ["oi.w"],
};

// ============================================================================
// D-P0: the SEVEN categories exist in the frozen order.
// ============================================================================
test("D-P0: exactly SEVEN categories in the frozen contract order", () => {
  assert.deepEqual([...DASHBOARD_CATEGORIES], [
    "conversational_access",
    "memory_read",
    "memory_write",
    "tool_access",
    "device_control",
    "communications",
    "administration",
  ]);
  assert.equal(DASHBOARD_TEMPLATES.length, 4);
  assert.deepEqual(DASHBOARD_TEMPLATES.map((t) => t.id), ["owner", "collaborator", "authorized-contact", "unknown"]);
});

// ============================================================================
// D-P1: conversational access admit/deny matrix.
// ============================================================================
test("D-P1a: conversational access — admitted under an explicit policy", () => {
  assertAllow(projectConversationalAccess(OWNER_DM, FULL_POLICY, []));
});
test("D-P1b: conversational access — ABSENT policy => policy_unavailable (fail closed)", () => {
  assertDenial(projectConversationalAccess(OWNER_DM, undefined, []), "policy_unavailable");
});
test("D-P1c: conversational access — EMPTY whitelist => no_applicable_policy", () => {
  assertDenial(projectConversationalAccess(OWNER_DM, { actionWhitelist: [] }, []), "no_applicable_policy");
});
test("D-P1d: conversational access — action not whitelisted => action_not_allowed", () => {
  assertDenial(projectConversationalAccess(OWNER_DM, { actionWhitelist: ["reply"] }, []), "action_not_allowed");
});
test("D-P1e: conversational access — UNAUTHORIZED group => group_not_authorized", () => {
  const pol: ChannelPolicy = { actionWhitelist: ["chat"], authorizedGroups: [] };
  assertDenial(projectConversationalAccess(GROUP, pol, []), "group_not_authorized");
});
test("D-P1f: an AUTHORIZED group NEVER compensates for a missing sender permission", () => {
  // The group IS authorized, but the sender's OWN scope lacks the action.
  const pol: ChannelPolicy = { actionWhitelist: ["reply"], authorizedGroups: ["w-grp-room@g.us"] };
  // "chat" is NOT in the sender's whitelist => action_not_allowed even though the group is authorized.
  assertDenial(projectConversationalAccess(GROUP, pol, []), "action_not_allowed");
});
test("D-P1g: sender-distinctness — two senders on the same account are DISTINCT principals", () => {
  const a: ChannelBinding = { channel: "whatsapp", account: "acct@x", sender: "alice@x", conversation: "c@x", isGroup: false };
  const b: ChannelBinding = { channel: "whatsapp", account: "acct@x", sender: "bob@x", conversation: "c@x", isGroup: false };
  assert.notEqual(derivePrincipal(a), derivePrincipal(b));
});

// ============================================================================
// D-P2/D-P3: memory read/write admit/deny matrices.
// ============================================================================
test("D-P2a: memory read — ABSENT namespace => memory_namespace_not_readable", () => {
  assertDenial(projectMemoryRead(OWNER_DM, FULL_POLICY, undefined, []), "memory_namespace_not_readable");
});
test("D-P2b: memory read — namespace outside readableMemory => memory_namespace_not_readable", () => {
  assertDenial(projectMemoryRead(OWNER_DM, FULL_POLICY, "oi.foreign", []), "memory_namespace_not_readable");
});
test("D-P2c: memory read — inside readableMemory => ALLOW with the context-bound scope key", () => {
  const r = projectMemoryRead(OWNER_DM, FULL_POLICY, "oi.w", []);
  assertAllow(r);
  assert.equal(r.scopeKey, memoryScopeKey(OWNER_DM, "oi.w"));
});
test("D-P2d: private vs group memory keys are STRUCTURALLY distinct", () => {
  const priv = memoryScopeKey(OWNER_DM, "oi.w");
  const grp = memoryScopeKey(GROUP, "oi.w");
  assert.notEqual(priv, grp);
  assert.ok(priv.includes(":private:"));
  assert.ok(grp.includes(":group:"));
});
test("D-P3a: memory write — ABSENT namespace => memory_namespace_not_writable", () => {
  assertDenial(projectMemoryWrite(OWNER_DM, FULL_POLICY, undefined, []), "memory_namespace_not_writable");
});
test("D-P3b: memory write — namespace outside writableMemory => memory_namespace_not_writable", () => {
  assertDenial(projectMemoryWrite(OWNER_DM, FULL_POLICY, "oi.foreign", []), "memory_namespace_not_writable");
});
test("D-P3c: a READ grant NEVER implies write (writableMemory empty)", () => {
  const readOnly: ChannelPolicy = {
    actionWhitelist: ["memory.read", "memory.write"],
    readableMemory: ["oi.w"],
    writableMemory: [],
  };
  assertAllow(projectMemoryRead(OWNER_DM, readOnly, "oi.w", []));
  assertDenial(projectMemoryWrite(OWNER_DM, readOnly, "oi.w", []), "memory_namespace_not_writable");
});

// ============================================================================
// D-P4: tool access admit/deny matrix (AUTH-06 live recheck).
// ============================================================================
test("D-P4a: tool access — grant row + whitelist + live recheck => ALLOW", () => {
  const grants = [{ deviceId: "w-device:1@s.whatsapp.net", tool: "fs.read" }];
  const rows = projectToolAccess(OWNER_DM, FULL_POLICY, grants, (d, t) =>
    d === "w-device:1@s.whatsapp.net" && t === "fs.read" ? { authorized: true } : { authorized: false, reason: "revoked" });
  assert.equal(rows.length, 1);
  assertAllow(rows[0]);
});
test("D-P4b: tool access — AUTH-06 live recheck REFUSES a revoked grant", () => {
  const grants = [{ deviceId: "w-device:1@s.whatsapp.net", tool: "fs.read" }];
  const rows = projectToolAccess(OWNER_DM, FULL_POLICY, grants, () => ({ authorized: false, reason: "grant revoked at dispatch time" }));
  assertDenial(rows[0], "action_not_allowed");
});
test("D-P4c: tool access — NO recheck wired => explicit refusal (gate REQUIRED)", () => {
  const grants = [{ deviceId: "w-device:1@s.whatsapp.net", tool: "fs.read" }];
  const rows = projectToolAccess(OWNER_DM, FULL_POLICY, grants, undefined);
  assertDenial(rows[0], "action_not_allowed");
});
test("D-P4d: tool access — NO grant rows => ZERO allowed rows (deny-by-default)", () => {
  const rows = projectToolAccess(OWNER_DM, FULL_POLICY, [], undefined);
  assert.equal(rows.length, 0);
});
test("D-P4e: tool access — tool not whitelisted => action_not_allowed", () => {
  const grants = [{ deviceId: "w-device:1@s.whatsapp.net", tool: "exec" }];
  const rows = projectToolAccess(OWNER_DM, FULL_POLICY, grants, () => ({ authorized: true }));
  assertDenial(rows[0], "action_not_allowed");
});

// ============================================================================
// D-P5: device control admit/deny matrix.
// ============================================================================
test("D-P5a: device control — authorized device => ALLOW", () => {
  const rows = projectDeviceControl(OWNER_DM, FULL_POLICY, ["status"]);
  assert.equal(rows.length, 1);
  assertAllow(rows[0]);
});
test("D-P5b: device control — UNAUTHORIZED device => device_not_authorized", () => {
  const pol: ChannelPolicy = { actionWhitelist: ["device.status"], authorizedDevices: ["other-device"] };
  const rows = projectDeviceControl(OWNER_DM, pol, ["status"]);
  assertDenial(rows[0], "device_not_authorized");
});
test("D-P5c: device control — ABSENT device scope => device_not_authorized (fail closed)", () => {
  const pol: ChannelPolicy = { actionWhitelist: ["device.status"] }; // no authorizedDevices
  const rows = projectDeviceControl(OWNER_DM, pol, ["status"]);
  assertDenial(rows[0], "device_not_authorized");
});
test("D-P5d: device control — ABSENT policy => policy_unavailable", () => {
  const rows = projectDeviceControl(OWNER_DM, undefined, ["status"]);
  assertDenial(rows[0], "policy_unavailable");
});

// ============================================================================
// D-P6: communications admit/deny matrix.
// ============================================================================
test("D-P6a: communications — reply to the original chat (whitelisted) => ALLOW", () => {
  assertAllow(projectCommunications(OWNER_DM, FULL_POLICY, undefined, []));
});
test("D-P6b: communications — ABSENT recipient list => recipient_required_but_absent", () => {
  assertDenial(projectCommunications(OWNER_DM, FULL_POLICY, [], []), "recipient_required_but_absent");
});
test("D-P6c: communications — recipient outside the whitelist => recipient_not_authorized", () => {
  assertDenial(projectCommunications(OWNER_DM, FULL_POLICY, ["stranger@x"], []), "recipient_not_authorized");
});
test("D-P6d: communications — no recipient whitelist => recipient_whitelist_missing", () => {
  const pol: ChannelPolicy = { actionWhitelist: ["reply"] }; // no authorizedRecipients
  assertDenial(projectCommunications(OWNER_DM, pol, ["w-dm-chat@s.whatsapp.net"], []), "recipient_whitelist_missing");
});

// ============================================================================
// D-P7: administration admit/deny matrix (HOST-GATED).
// ============================================================================
test("D-P7a: administration — EMPTY host-authorized set => NO administration (fail closed)", () => {
  const rows = projectAdministration("admin", [], { actionWhitelist: ["administration"] });
  assert.equal(rows.length, 1);
  assertDenial(rows[0], "privileged_action_without_applicable_policy");
});
test("D-P7b: administration — operator NOT in the host set => refusal", () => {
  const rows = projectAdministration("intruder", ["admin"], { actionWhitelist: ["administration"] });
  const intruder = rows.find((r) => r.subject === "intruder");
  assert.ok(intruder);
  assertDenial(intruder!, "privileged_action_without_applicable_policy");
});
test("D-P7c: administration — operator IN the host set + explicit policy => ALLOW", () => {
  const rows = projectAdministration("admin", ["admin"], { actionWhitelist: ["administration"] });
  const op = rows.find((r) => r.subject === "admin" && r.target === "administration (session)");
  assert.ok(op);
  assertAllow(op!);
});
test("D-P7d: administration — ABSENT policy => privileged_action_without_applicable_policy", () => {
  const rows = projectAdministration("admin", ["admin"], undefined);
  assertDenial(rows.find((r) => r.target === "administration (session)")!, "privileged_action_without_applicable_policy");
});
test("D-P7e: administration — policy WITHOUT administration => action_not_allowed", () => {
  const rows = projectAdministration("admin", ["admin"], { actionWhitelist: ["chat"] });
  assertDenial(rows.find((r) => r.target === "administration (session)")!, "action_not_allowed");
});
test("D-P7f: administration — ABSENT operator principal fails closed (AUTH-F02)", () => {
  const rows = projectAdministration(undefined, ["admin"], { actionWhitelist: ["administration"] });
  const unauth = rows.find((r) => r.subject === "(unauthenticated)");
  assert.ok(unauth);
  assertDenial(unauth!, "privileged_action_without_applicable_policy");
});

// ============================================================================
// D-P8: the FOUR templates' explicit row sets.
// ============================================================================
test("D-P8a: owner template — full host-gated administration", () => {
  const adm = projectAdministration(TEMPLATE_OWNER.hostAuthorizedIdentities[0], TEMPLATE_OWNER.hostAuthorizedIdentities, TEMPLATE_OWNER.policy);
  assert.ok(adm.some((r) => r.allowed && r.target === "administration (session)"), "owner administration ALLOW via the host-authorized set");
});
test("D-P8b: collaborator template — scoped; read YES, write NO, no administration", () => {
  // read-only scoped memory: read ALLOW; write REFUSED at the whitelist level
  // (a read grant never implies write — "memory.write" is NOT assigned at all)
  assertAllow(projectMemoryRead(OWNER_DM, TEMPLATE_COLLABORATOR.policy, "oi.collab", []));
  assertDenial(projectMemoryWrite(OWNER_DM, TEMPLATE_COLLABORATOR.policy, "oi.collab", []), "action_not_allowed");
  // NO administration: the collaborator host set is EMPTY => explicit refusal
  const adm = projectAdministration("collab", TEMPLATE_COLLABORATOR.hostAuthorizedIdentities, TEMPLATE_COLLABORATOR.policy);
  assertDenial(adm[0], "privileged_action_without_applicable_policy");
});
test("D-P8c: authorized-contact template — conversation + reply only", () => {
  assert.equal(TEMPLATE_AUTHORIZED_CONTACT.policy.actionWhitelist!.includes("chat"), true);
  assert.equal(TEMPLATE_AUTHORIZED_CONTACT.policy.actionWhitelist!.includes("reply"), true);
  assert.equal(TEMPLATE_AUTHORIZED_CONTACT.policy.actionWhitelist!.includes("memory.write"), false);
  assert.equal(TEMPLATE_AUTHORIZED_CONTACT.policy.actionWhitelist!.includes("administration"), false);
});
test("D-P8d: unknown template — EMPTY policy => EVERYTHING refused", () => {
  assert.deepEqual(TEMPLATE_UNKNOWN.policy, {});
  assertDenial(projectConversationalAccess(OWNER_DM, TEMPLATE_UNKNOWN.policy, []), "no_applicable_policy");
});
test("D-P8e: NO template carries a wildcard entry", () => {
  for (const t of DASHBOARD_TEMPLATES) {
    const wl = t.policy.actionWhitelist ?? [];
    assert.equal(wl.includes("*"), false, "no wildcard in the action whitelist");
    assert.equal(wl.includes("**"), false);
    for (const r of t.grantRows) {
      assert.equal(r.tool.includes("*"), false, "no wildcard tool grant");
    }
  }
});

// ============================================================================
// D-P9: the matrix builder + fail-closed guarantees.
// ============================================================================
test("D-P9a: matrix — experimental + real_platform_validation NOT_PERFORMED", () => {
  const mx = projectDashboardMatrix({ bindings: [OWNER_DM], policyFor: () => FULL_POLICY });
  assert.equal(mx.experimental, true);
  assert.equal(mx.realPlatformValidation, "NOT_PERFORMED");
  assert.equal(mx.categories.length, 7);
});
test("D-P9b: matrix — EMPTY host-authorized set => administrationAvailable FALSE + explicit refusal row", () => {
  const mx = projectDashboardMatrix({ bindings: [OWNER_DM], policyFor: () => FULL_POLICY, hostAuthorizedIdentities: [] });
  assert.equal(mx.administrationAvailable, false);
  const adm = mx.categories.find((c) => c.id === "administration")!;
  assert.ok(adm.rows.length >= 1);
  assertDenial(adm.rows[0], "privileged_action_without_applicable_policy");
});
test("D-P9c: matrix — EVERY denial across EVERY category carries a frozen code", () => {
  const mx = projectDashboardMatrix({
    bindings: [OWNER_DM, GROUP, GUEST_DM],
    policyFor: () => FULL_POLICY,
    grants: [{ deviceId: "w-device:1@s.whatsapp.net", tool: "fs.read" }],
    revalidate: () => ({ authorized: true }),
    hostAuthorizedIdentities: ["admin"],
    administrationPolicy: { actionWhitelist: ["administration"] },
    operatorPrincipalId: "admin",
    memoryNamespaces: ["oi.w", "oi.foreign"],
  });
  let denials = 0;
  for (const c of mx.categories) {
    for (const r of c.rows) {
      if (!r.allowed) {
        denials++;
        assert.ok(r.denial, "every denial states a code");
        assert.ok(FROZEN_DENIALS.has(String(r.denial)), "denial code is FROZEN: " + String(r.denial));
      } else {
        assert.equal(r.denial, undefined);
      }
    }
  }
  assert.ok(denials > 0, "the matrix must exercise denials");
});
test("D-P9d: fail-closed — an absent policy NEVER yields an allow in ANY category", () => {
  const mx = projectDashboardMatrix({ bindings: [OWNER_DM], policyFor: () => undefined, hostAuthorizedIdentities: ["admin"], administrationPolicy: { actionWhitelist: ["administration"] }, operatorPrincipalId: "admin" });
  for (const c of mx.categories) {
    for (const r of c.rows) {
      // Administration rows are host-set-driven (not policy-driven) so they may
      // be ALLOW; every NON-administration row under an absent policy refuses.
      if (c.id !== "administration") assertDenial(r, String(r.denial));
    }
  }
});

// ============================================================================
// D-P10: the SYNTHETIC offline proof block.
// ============================================================================
test("D-P10: synthetic proof — labelled SYNTHETIC; real_platform_validation NOT_PERFORMED", () => {
  const sp = projectSyntheticProof();
  assert.ok(sp.label.includes("SYNTHETIC"));
  assert.equal(sp.realPlatformValidation, "NOT_PERFORMED");
  assert.equal(sp.bindings.length, 4);
  assert.equal(SYNTHETIC_FIXTURE_BINDINGS.length, 4);
  assert.ok(SYNTHETIC_PROOF_LABEL.includes("NOT_PERFORMED"));
});
test("D-P10b: the synthetic block projects the SEVEN categories", () => {
  const sp = projectSyntheticProof();
  assert.equal(sp.categories.length, 7);
});

// ============================================================================
// D-P11: the FIVE presentation states (REV-G-001-56 §5) — pure derivation.
// ============================================================================
import {
  PERMISSION_STATES,
  PERMISSION_STATE_LABELS,
  derivePermissionState,
  type DashboardRow as DPRow,
} from "../../packages/gateway/src/dashboard-permission-projection.ts";

function toolRow(allowed: boolean, grantRef: { deviceId: string; tool: string }, reason: string): DPRow {
  return {
    category: "tool_access",
    subject: "principal:whatsapp:acct:sender:x",
    account: "acct@x",
    sender: "sender@x",
    conversation: "c@x",
    isGroup: false,
    target: "tool:" + grantRef.tool,
    allowed,
    ...(allowed ? {} : { denial: "action_not_allowed" as const }),
    reason,
    grantRef,
  };
}

test("D-P11a: exactly FIVE states with the contract labels", () => {
  assert.deepEqual([...PERMISSION_STATES], [
    "assigned",
    "effectively_available",
    "subordinate_to_approval",
    "revoked",
    "capability_temporarily_unavailable",
  ]);
  assert.equal(PERMISSION_STATE_LABELS.assigned, "ASSEGNATI");
  assert.equal(PERMISSION_STATE_LABELS.effectively_available, "EFFETTIVAMENTE DISPONIBILI");
  assert.equal(PERMISSION_STATE_LABELS.subordinate_to_approval, "SUBORDINATI AD APPROVAZIONE");
  assert.equal(PERMISSION_STATE_LABELS.revoked, "REVOCATI");
  assert.equal(PERMISSION_STATE_LABELS.capability_temporarily_unavailable, "CAPABILITY TEMPORANEAMENTE INDISPONIBILI");
});

test("D-P11b: EFFETTIVAMENTE DISPONIBILI — granted AND the capability is present", () => {
  const row = toolRow(true, { deviceId: "d1", tool: "fs.read" }, "admitted");
  const state = derivePermissionState(row, {
    liveGrants: [{ deviceId: "d1", tool: "fs.read" }],
    offlineDevices: [],
    trustedDevices: ["d1"],
  });
  assert.equal(state, "effectively_available");
});

test("D-P11c: REVOCATI — the grant entry is absent from the LIVE host state", () => {
  const row = toolRow(true, { deviceId: "d2", tool: "fs.read" }, "admitted");
  const state = derivePermissionState(row, { liveGrants: [{ deviceId: "d1", tool: "fs.read" }] });
  assert.equal(state, "revoked");
});

test("D-P11d: REVOCATI — the AUTH-06 recheck refused a revoked grant", () => {
  const row = toolRow(false, { deviceId: "d2", tool: "fs.read" }, "AUTH-06 live recheck refused: grant revoked at dispatch time");
  assert.equal(derivePermissionState(row, {}), "revoked");
});

test("D-P11e: CAPABILITY TEMPORANEAMENTE INDISPONIBILI — the resource is OFFLINE", () => {
  const row = toolRow(true, { deviceId: "d4", tool: "fs.read" }, "admitted");
  const state = derivePermissionState(row, {
    liveGrants: [{ deviceId: "d4", tool: "fs.read" }],
    offlineDevices: ["d4"],
    trustedDevices: ["d4"],
  });
  assert.equal(state, "capability_temporarily_unavailable");
});

test("D-P11f: SUBORDINATI AD APPROVAZIONE — the tool row rides an UNTRUSTED device", () => {
  const row = toolRow(true, { deviceId: "d5", tool: "fs.read" }, "admitted");
  const state = derivePermissionState(row, {
    liveGrants: [{ deviceId: "d5", tool: "fs.read" }],
    trustedDevices: ["d1"],
  });
  assert.equal(state, "subordinate_to_approval");
});

test("D-P11g: ASSEGNATI — the pure offline projection claims NO availability", () => {
  // An ALLOWED row with NO wired signals => ASSEGNATI (never an availability claim).
  assert.equal(derivePermissionState(toolRow(true, { deviceId: "d1", tool: "fs.read" }, "admitted"), {}), "assigned");
  // A DENIED row (frozen code, not revocation) => ASSEGNATI (the configuration decision).
  const denied: DPRow = { ...toolRow(false, { deviceId: "d1", tool: "fs.read" }, "not in the action whitelist -> refusal"), denial: "action_not_allowed" };
  assert.equal(derivePermissionState(denied, { liveGrants: [{ deviceId: "d1", tool: "fs.read" }] }), "assigned");
});

test("D-P11h: the matrix carries the states ONLY when a state context is wired", () => {
  const noCtx = projectDashboardMatrix({ bindings: [OWNER_DM], policyFor: () => FULL_POLICY });
  for (const c of noCtx.categories) for (const r of c.rows) assert.equal(r.state, undefined, "no availability claim without wired signals");
  const withCtx = projectDashboardMatrix({
    bindings: [OWNER_DM],
    policyFor: () => FULL_POLICY,
    grants: [{ deviceId: "w-device:1@s.whatsapp.net", tool: "fs.read" }],
    revalidate: () => ({ authorized: true }),
    hostAuthorizedIdentities: ["admin"],
    administrationPolicy: { actionWhitelist: ["administration"] },
    operatorPrincipalId: "admin",
    memoryNamespaces: ["oi.w"],
    stateContext: { liveGrants: [{ deviceId: "w-device:1@s.whatsapp.net", tool: "fs.read" }], offlineDevices: [], trustedDevices: ["w-device:1@s.whatsapp.net"] },
  });
  const states = new Set<string>();
  for (const c of withCtx.categories) for (const r of c.rows) { assert.ok(r.state, "state present with wired signals"); states.add(String(r.state)); }
  assert.ok(states.has("effectively_available"));
});

test("D-P11i: the SYNTHETIC block demonstrates ALL FIVE states", () => {
  const sp = projectSyntheticProof();
  const states = new Set<string>();
  for (const c of sp.categories) for (const r of c.rows) states.add(String(r.state));
  for (const st of PERMISSION_STATES) assert.ok(states.has(st), "the synthetic proof must demonstrate " + st);
});

test("D-P11j: NO admin self-assignment through the channel — the operator row derives from the host set ONLY", () => {
  // A row claiming an administration identity through a CHANNEL binding is
  // never consulted: administration rows derive from the host-authorized set
  // + the runtime-authenticated operator ONLY.
  const rows = projectAdministration("admin", ["admin"], { actionWhitelist: ["administration"] });
  for (const r of rows) assert.equal(r.account, "host", "administration rows are host rows, never channel rows");
  // An operator claiming "admin" while the host set is EMPTY => refusal.
  assertDenial(projectAdministration("admin", [], { actionWhitelist: ["administration"] })[0], "privileged_action_without_applicable_policy");
});
