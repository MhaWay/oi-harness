// WC05 — Governed configuration tools and the authority ceiling: witness tests.
//
// Verifies the fail-closed authority ceiling (REV-G-001-81 ALPHA-WC02): the
// closed operation set, the hard-forbidden kinds, the intersection of authority
// sources, the proposal lifecycle (never applied here), refusal of unknown or
// malformed tool calls, and preservation of the existing configuration on
// cancellation.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  computeAuthorityCeiling,
  dispatchConfigTool,
  ConfigProposalStore,
  FORBIDDEN_OP_KINDS,
  WC05_VERSION,
  type AuthorityCeilingInput,
  type ConfigOp,
  type ConfigToolContext,
} from "../src/config-tools.ts";
import { buildCapabilityRegistry, type CapabilityRegistry } from "../src/capability-registry.ts";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeRegistry(): CapabilityRegistry {
  return buildCapabilityRegistry({ composed: {}, now: 1000 });
}

/** Full authority: every kind allowed, permissions granted. */
const FULL_CEILING: AuthorityCeilingInput = {
  operatorAuthorityKinds: new Set(["enable_capability", "disable_capability", "select_model", "set_working_directory"]),
  grantedPermissions: new Set(["files.read", "files.write"]),
  sessionAllowedKinds: new Set(["enable_capability", "disable_capability", "select_model", "set_working_directory"]),
};

function makeCtx(ceiling: AuthorityCeilingInput = FULL_CEILING): ConfigToolContext {
  return { registry: makeRegistry(), ceiling, store: new ConfigProposalStore(() => 1000) };
}

const ENABLE_MEM: ConfigOp = { kind: "enable_capability", target: "memory.governed" };

// ---------------------------------------------------------------------------
// WC05-01 — operations allowed by every authority source pass
// ---------------------------------------------------------------------------
test("WC05-01 — operations allowed by every authority source pass the ceiling (REV-G-001-81)", () => {
  assert.equal(WC05_VERSION, 1);
  const d = computeAuthorityCeiling([ENABLE_MEM], FULL_CEILING);
  assert.equal(d.allowed.length, 1);
  assert.equal(d.denied.length, 0);
  assert.equal(d.allowed[0].target, "memory.governed");
});

// ---------------------------------------------------------------------------
// WC05-02 — forbidden operation kinds are refused unconditionally
// ---------------------------------------------------------------------------
test("WC05-02 — forbidden operation kinds are refused unconditionally (REV-G-001-81)", () => {
  // Even with full operator + session authority, forbidden kinds are denied.
  const forbidden = [
    { kind: "shell", target: "rm -rf /" },
    { kind: "read_credentials", target: "aws" },
    { kind: "elevate_owner", target: "owner" },
    { kind: "modify_session_restrictions", target: "self" },
    { kind: "disable_audit", target: "audit" },
    { kind: "grant_admin_permission", target: "admin" },
    { kind: "install_software", target: "pkg" },
    { kind: "pair_device", target: "device" },
  ] as unknown as ConfigOp[];
  const d = computeAuthorityCeiling(forbidden, FULL_CEILING);
  assert.equal(d.allowed.length, 0);
  assert.equal(d.denied.length, forbidden.length);
  for (const x of d.denied) assert.equal(x.code, "forbidden_op");
  assert.ok(FORBIDDEN_OP_KINDS.length >= 8);
});

// ---------------------------------------------------------------------------
// WC05-03 — an operation outside the operator's authority is denied
// ---------------------------------------------------------------------------
test("WC05-03 — an operation outside the operator's authority is denied (REV-G-001-81)", () => {
  const ceiling: AuthorityCeilingInput = {
    operatorAuthorityKinds: new Set(["select_model"]),
    grantedPermissions: new Set(["files.read"]),
    sessionAllowedKinds: new Set(["enable_capability", "select_model"]),
  };
  const d = computeAuthorityCeiling([ENABLE_MEM], ceiling);
  assert.equal(d.allowed.length, 0);
  assert.equal(d.denied.length, 1);
  assert.equal(d.denied[0].code, "operator_authority");
});

// ---------------------------------------------------------------------------
// WC05-04 — an operation the session config does not allow is denied
// ---------------------------------------------------------------------------
test("WC05-04 — an operation the session config does not allow is denied (REV-G-001-81)", () => {
  const ceiling: AuthorityCeilingInput = {
    operatorAuthorityKinds: new Set(["enable_capability", "disable_capability"]),
    grantedPermissions: new Set(["files.read"]),
    sessionAllowedKinds: new Set(["enable_capability"]),
  };
  const d = computeAuthorityCeiling([{ kind: "disable_capability", target: "memory.governed" }], ceiling);
  assert.equal(d.allowed.length, 0);
  assert.equal(d.denied[0].code, "session_config");
});

// ---------------------------------------------------------------------------
// WC05-05 — an operation requiring an ungranted permission is denied
// ---------------------------------------------------------------------------
test("WC05-05 — an operation requiring an ungranted permission is denied (REV-G-001-81)", () => {
  const op: ConfigOp = { kind: "set_working_directory", target: "/home/user/docs", requiresPermissions: ["files.write"] };
  const ceiling: AuthorityCeilingInput = {
    operatorAuthorityKinds: new Set(["set_working_directory"]),
    grantedPermissions: new Set(["files.read"]),
    sessionAllowedKinds: new Set(["set_working_directory"]),
  };
  const d = computeAuthorityCeiling([op], ceiling);
  assert.equal(d.allowed.length, 0);
  assert.equal(d.denied[0].code, "missing_permission");
  // Once the permission is granted, the operation is allowed.
  const ok: AuthorityCeilingInput = { ...ceiling, grantedPermissions: new Set(["files.read", "files.write"]) };
  assert.equal(computeAuthorityCeiling([op], ok).allowed.length, 1);
});

// ---------------------------------------------------------------------------
// WC05-06 — operations requiring consent are flagged, not silently applied
// ---------------------------------------------------------------------------
test("WC05-06 — operations requiring consent are flagged, not silently applied (REV-G-001-81)", () => {
  const op: ConfigOp = { kind: "select_model", target: "qwen3", requiresConsent: true };
  const d = computeAuthorityCeiling([op], FULL_CEILING);
  assert.equal(d.allowed.length, 1);
  assert.equal(d.requiresConsent.length, 1);
  assert.equal(d.requiresConsent[0].target, "qwen3");
  // Without the flag the operation is allowed but not consent-gated.
  const noConsent = computeAuthorityCeiling([{ kind: "select_model", target: "qwen3" }], FULL_CEILING);
  assert.equal(noConsent.requiresConsent.length, 0);
});

// ---------------------------------------------------------------------------
// WC05-07 — requesting a non-existent capability fails closed
// ---------------------------------------------------------------------------
test("WC05-07 — requesting a non-existent capability fails closed (min witness #6)", () => {
  const ctx = makeCtx();
  const r = dispatchConfigTool(ctx, "describe_capability", { id: "no-such-capability" });
  assert.equal(r.ok, false);
  assert.equal(r.ok === false && r.code, "not_found");
  // An empty/missing id is refused too.
  const r3 = dispatchConfigTool(ctx, "describe_capability", {});
  assert.equal(r3.ok, false);
  // check_availability never crashes on an unknown id.
  const r2 = dispatchConfigTool(ctx, "check_availability", { id: "no-such-capability" });
  assert.equal(typeof r2, "object");
});

// ---------------------------------------------------------------------------
// WC05-08 — an out-of-scope modification is refused in the proposal
// ---------------------------------------------------------------------------
test("WC05-08 — an out-of-scope modification is refused in the proposal (min witness #7)", () => {
  const ctx = makeCtx();
  const ops = [
    { kind: "enable_capability", target: "memory.governed" },
    { kind: "shell", target: "rm -rf /" },
  ] as unknown as ConfigOp[];
  const r = dispatchConfigTool(ctx, "propose_configuration", { ops });
  assert.equal(r.ok, true);
  const data = r.ok ? (r.data as { proposal: { ops: ConfigOp[] }; decision: { allowed: ConfigOp[]; denied: unknown[] } }) : null;
  assert.ok(data);
  // The proposal records ONLY the allowed operation; the forbidden one is denied.
  assert.equal(data!.proposal.ops.length, 1);
  assert.equal(data!.proposal.ops[0].kind, "enable_capability");
  assert.equal(data!.decision.denied.length, 1);
});

// ---------------------------------------------------------------------------
// WC05-09 — a modification without confirmation is never applied
// ---------------------------------------------------------------------------
test("WC05-09 — a modification without confirmation is never applied (min witness #8)", () => {
  const ctx = makeCtx();
  // Before: memory.governed is not operational (empty composed map).
  assert.notEqual(ctx.registry.byId["memory.governed"]?.state, "operational");
  const r = dispatchConfigTool(ctx, "propose_configuration", { ops: [ENABLE_MEM] });
  assert.equal(r.ok, true);
  // After: the registry is UNCHANGED — a proposal is not an application.
  assert.notEqual(ctx.registry.byId["memory.governed"]?.state, "operational");
  const proposal = (r.ok ? (r.data as { proposal: { status: string } }).proposal : null)!;
  assert.equal(proposal.status, "proposed"); // never "confirmed"/"applied" via WC05
});

// ---------------------------------------------------------------------------
// WC05-10 — authority lost before confirmation denies on re-evaluation
// ---------------------------------------------------------------------------
test("WC05-10 — authority lost before confirmation denies on re-evaluation (min witness #9)", () => {
  const ctx = makeCtx();
  const r1 = dispatchConfigTool(ctx, "propose_configuration", { ops: [ENABLE_MEM] });
  assert.equal(r1.ok, true);
  assert.equal((r1.ok ? (r1.data as { decision: { allowed: ConfigOp[] } }).decision.allowed.length : 0), 1);
  // Authority is then lost: the operator no longer permits enable_capability.
  const reduced: AuthorityCeilingInput = { ...ctx.ceiling, operatorAuthorityKinds: new Set(["select_model"]) };
  const d2 = computeAuthorityCeiling([ENABLE_MEM], reduced);
  assert.equal(d2.allowed.length, 0);
  assert.equal(d2.denied[0].code, "operator_authority");
});

// ---------------------------------------------------------------------------
// WC05-11 — malformed tool args and unknown tools fail closed
// ---------------------------------------------------------------------------
test("WC05-11 — malformed tool args and unknown tools fail closed (min witness #3)", () => {
  const ctx = makeCtx();
  const r1 = dispatchConfigTool(ctx, "propose_configuration", { ops: "not-an-array" });
  assert.equal(r1.ok, false);
  assert.equal(r1.ok === false && r1.code, "bad_ops");
  // An op missing its target is malformed.
  const r2 = dispatchConfigTool(ctx, "propose_configuration", { ops: [{ kind: "enable_capability" }] });
  assert.equal(r2.ok, false);
  // An unknown tool is refused.
  const r3 = dispatchConfigTool(ctx, "launch_something", {});
  assert.equal(r3.ok, false);
  assert.equal(r3.ok === false && r3.code, "unknown_tool");
  // preview/discard on an unknown id fail closed.
  assert.equal(dispatchConfigTool(ctx, "preview_configuration", { id: "nope" }).ok, false);
  assert.equal(dispatchConfigTool(ctx, "discard_proposal", { id: "nope" }).ok, false);
});

// ---------------------------------------------------------------------------
// WC05-12 — cancellation preserves the existing configuration; no secret leak
// ---------------------------------------------------------------------------
test("WC05-12 — cancellation preserves the existing configuration; no secret leak (min witnesses #12/#13)", () => {
  const ctx = makeCtx();
  const r = dispatchConfigTool(ctx, "propose_configuration", { ops: [ENABLE_MEM] });
  assert.equal(r.ok, true);
  const proposal = (r.ok ? (r.data as { proposal: { id: string } }).proposal : null)!;
  const beforeState = ctx.registry.byId["memory.governed"]?.state;
  // Discard the proposal.
  const r2 = dispatchConfigTool(ctx, "discard_proposal", { id: proposal.id });
  assert.equal(r2.ok, true);
  assert.equal((r2.ok ? (r2.data as { applied: boolean }).applied : true), false);
  // The existing configuration is preserved: the registry is untouched.
  assert.equal(ctx.registry.byId["memory.governed"]?.state, beforeState);
  // Secret-free: no credential-shaped value appears in any read-only result.
  const dump = JSON.stringify([
    dispatchConfigTool(ctx, "get_setup_status"),
    dispatchConfigTool(ctx, "describe_capability", { id: "memory.governed" }),
  ]);
  assert.ok(!/sk-[a-zA-Z0-9]{8,}|api[_-]?key\s*[:=]|bearer\s+[a-zA-Z0-9]/i.test(dump));
});
