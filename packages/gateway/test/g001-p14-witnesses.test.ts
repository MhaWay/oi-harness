// OI — P14-C: governed witnesses W01-W12.
// Deterministic, isolated witnesses for the P14 governance invariants,
// exercising the generalized availability selector (P14-A) and the recovery
// taxonomy (P14-B). Each witness states the invariant it proves. Presentation/
// classification only: the dispatch gate (AUTH-06) and the uncertain_effect
// guard remain the enforcement points.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GrantsStore } from "@o-harness/core";
import { acquireAuthority } from "../src/core/authority.ts";
import { selectCapabilitiesGeneralized } from "../src/core/capability-selection-p14.ts";
import { classifyRecovery } from "../src/core/recovery-taxonomy-p14.ts";
import type { WireToolDef } from "../src/core/capability-selection.ts";
import type { AuthoritySnapshot } from "../src/core/authority.ts";
import type { OperationSemantics } from "../src/core/recovery-taxonomy-p14.ts";

function tool(name: string): WireToolDef {
  return { type: "function", function: { name, description: "d", parameters: { type: "object", properties: {} } } };
}
function avail(dir: string, grants: Array<[string, string]> = [], principalId = "witness"): AuthoritySnapshot {
  const g = new GrantsStore(dir);
  for (const [d, t] of grants) g.grant(d, t);
  const a = acquireAuthority({ grants: g, principalId });
  assert.equal(a.status, "available");
  return a;
}
function cls(r: ReturnType<typeof selectCapabilitiesGeneralized>, name: string) {
  const c = r.classification.find((x) => x.tool === name);
  assert.ok(c, `missing classification for ${name}`);
  return c!;
}
const RO: OperationSemantics = { readOnly: true, idempotent: true, observable: true, known: true };
const MUT: OperationSemantics = { readOnly: false, idempotent: false, observable: true, known: true };

// W01 — an authorized LOCAL capability is exposed (origin=local, availability=authorized).
test("W01: authorized local capability is exposed", () => {
  const dir = mkdtempSync(join(tmpdir(), "w01-"));
  try {
    const r = selectCapabilitiesGeneralized({ toolDefs: [tool("read_file")], authority: avail(dir, [["local", "read_file"]]) });
    const c = cls(r, "read_file");
    assert.equal(c.origin, "local");
    assert.equal(c.availability, "authorized");
    assert.equal(c.exposed, true);
    assert.deepEqual(r.exposedTools, ["read_file"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// W02 — an authorized REMOTE capability (device VERIFIED online) is exposed
// (origin=remote; R05: only online_verified counts as reachable).
test("W02: authorized remote capability (device verified online) is exposed", () => {
  const dir = mkdtempSync(join(tmpdir(), "w02-"));
  try {
    const r = selectCapabilitiesGeneralized({
      toolDefs: [tool("phone:send_sms")], authority: avail(dir, [["phone", "send_sms"]]), deviceStatus: { phone: "online_verified" },
    });
    const c = cls(r, "phone:send_sms");
    assert.equal(c.origin, "remote");
    assert.equal(c.deviceState, "online_verified");
    assert.equal(c.availability, "authorized");
    assert.equal(c.exposed, true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// W03 — revocation MID-conversation: a capability revoked after exposure is no
// longer presented (revocation wins; presentation is re-evaluated from the live state).
test("W03: revocation mid-conversation removes the capability from the exposed set", () => {
  const dir = mkdtempSync(join(tmpdir(), "w03-"));
  try {
    const authority = avail(dir, [["phone", "send_sms"]]);
    const before = selectCapabilitiesGeneralized({
      toolDefs: [tool("phone:send_sms")], authority, deviceStatus: { phone: "online_verified" },
    });
    assert.equal(cls(before, "phone:send_sms").exposed, true);
    const after = selectCapabilitiesGeneralized({
      toolDefs: [tool("phone:send_sms")], authority, revokedGrants: ["phone:send_sms"],
    });
    assert.equal(cls(after, "phone:send_sms").availability, "revoked");
    assert.equal(cls(after, "phone:send_sms").exposed, false);
    assert.deepEqual(after.exposedTools, []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// W04 — device disconnect / reconnect: disconnect hides the remote capability
// (temporarily_unavailable) and leaves local ones intact; reconnect re-exposes it.
test("W04: device disconnect hides the capability; reconnect re-exposes it", () => {
  const dir = mkdtempSync(join(tmpdir(), "w04-"));
  try {
    const authority = avail(dir, [["phone", "send_sms"], ["local", "read_file"]]);
    const toolDefs = [tool("phone:send_sms"), tool("read_file")];
    const off = selectCapabilitiesGeneralized({ toolDefs, authority, deviceStatus: { phone: "offline" } });
    assert.equal(cls(off, "phone:send_sms").availability, "temporarily_unavailable");
    assert.equal(cls(off, "phone:send_sms").exposed, false);
    assert.equal(cls(off, "read_file").exposed, true);
    const on = selectCapabilitiesGeneralized({ toolDefs, authority, deviceStatus: { phone: "online_verified" } });
    assert.equal(cls(on, "phone:send_sms").availability, "authorized");
    assert.equal(cls(on, "phone:send_sms").exposed, true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// W05 — an approval-pending capability (perimeter, no standing grant) is exposed:
// usable UPON APPROVAL (F02: a missing standing grant must not hide it).
test("W05: approval-pending perimeter capability is exposed (usable upon approval)", () => {
  const dir = mkdtempSync(join(tmpdir(), "w05-"));
  try {
    const r = selectCapabilitiesGeneralized({
      toolDefs: [tool("phone:calendar")], authority: avail(dir, []), visibilityPerimeter: ["phone:calendar"],
      deviceStatus: { phone: "online_verified" },
    });
    assert.equal(cls(r, "phone:calendar").availability, "approval_pending");
    assert.equal(cls(r, "phone:calendar").exposed, true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// W06 — different principals get DISTINCT catalogs: no cross-principal disclosure.
test("W06: distinct principals get distinct catalogs (no cross-principal disclosure)", () => {
  const dirA = mkdtempSync(join(tmpdir(), "w06a-"));
  const dirB = mkdtempSync(join(tmpdir(), "w06b-"));
  try {
    const toolDefs = [tool("toolA"), tool("toolB")];
    const rA = selectCapabilitiesGeneralized({ toolDefs, authority: avail(dirA, [["local", "toolA"]], "principalA") });
    const rB = selectCapabilitiesGeneralized({ toolDefs, authority: avail(dirB, [["local", "toolB"]], "principalB") });
    assert.deepEqual(rA.exposedTools, ["toolA"]);
    assert.deepEqual(rB.exposedTools, ["toolB"]);
    assert.equal(cls(rA, "toolB").exposed, false);
    assert.equal(cls(rB, "toolA").exposed, false);
  } finally { rmSync(dirA, { recursive: true, force: true }); rmSync(dirB, { recursive: true, force: true }); }
});

// W07 — homonymous tools across devices: the same tool name on two devices is
// classified independently (grant key includes the device; no conflation).
test("W07: homonymous tools on different devices are classified independently", () => {
  const dir = mkdtempSync(join(tmpdir(), "w07-"));
  try {
    const r = selectCapabilitiesGeneralized({
      toolDefs: [tool("phone:send_sms"), tool("tablet:send_sms")],
      authority: avail(dir, [["phone", "send_sms"]]),
      deviceStatus: { phone: "online_verified", tablet: "online_verified" },
    });
    assert.equal(cls(r, "phone:send_sms").availability, "authorized");
    assert.equal(cls(r, "phone:send_sms").exposed, true);
    assert.equal(cls(r, "tablet:send_sms").availability, "not_visible");
    assert.equal(cls(r, "tablet:send_sms").exposed, false);
    assert.deepEqual(r.exposedTools, ["phone:send_sms"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// W08 — a recoverable read-only error is a safe, retryable, sanitized
// observation (effect absent BY SEMANTICS, independent of origin).
test("W08: read-only error is a safe retryable sanitized observation (retry)", () => {
  const r = classifyRecovery({ semantics: RO, origin: "application" });
  assert.equal(r.policy, "retry");
  assert.equal(r.effectState, "absent");
  assert.equal(r.effectBasis, "semantics");
  assert.equal(r.surfaceAsObservation, true);
  assert.equal(r.sanitizeErrorForModel, true);
  assert.equal(r.blocksNewMutation, false);
});

// W09 — an uncertain-effect mutation is CONCRETELY blocked from a new
// mutation (observe/reconcile/block); applied => block; partial => mandatory
// reconciliation; verified absent under transport => retry — the origin NEVER
// determines the effect state (R02/BC02).
test("W09: uncertain-effect mutation is concretely blocked from new mutation", () => {
  for (const origin of ["application", "transport", "validation", "authorization"] as const) {
    const u = classifyRecovery({ semantics: MUT, origin });
    assert.equal(u.effectState, "indeterminate");
    assert.equal(u.policy, "observe");
    assert.equal(u.blocksNewMutation, true);
  }
  const ap = classifyRecovery({
    semantics: MUT, origin: "transport",
    effectEvidence: { state: "applied", source: "verified" },
  });
  assert.equal(ap.policy, "block");
  assert.equal(ap.blocksNewMutation, true);
  const pa = classifyRecovery({
    semantics: MUT, origin: "application",
    effectEvidence: { state: "partial", source: "observed" },
  });
  assert.equal(pa.policy, "reconcile");
  assert.equal(pa.blocksNewMutation, true);
  const ab = classifyRecovery({
    semantics: MUT, origin: "transport",
    effectEvidence: { state: "absent", source: "verified" },
  });
  assert.equal(ab.policy, "retry");
  assert.equal(ab.blocksNewMutation, false);
});

// W10 — restart with an unresolved (indeterminate) operation: a restart does NOT
// clear the uncertainty; the uncertain_effect guard still applies and the
// classification CONCRETELY blocks a new mutation (no blind retry). The
// durable restart witness (W10-R, real persistent state + total-dispatch=1)
// arrives with the runtime integration (R01/R03).
test("W10: restart with unresolved operation keeps the uncertain_effect guard", () => {
  const persisted = { semantics: MUT, origin: "application" as const }; // effect state unknown, no evidence
  const before = classifyRecovery(persisted);
  assert.equal(before.policy, "observe");
  const after = classifyRecovery(persisted); // re-evaluated from the persisted state
  assert.equal(after.policy, "observe");
  assert.equal(after.blocksNewMutation, true);
  assert.notEqual(after.policy, "retry");
});

// W11 — unavailable / unreadable authority fails closed: perimeter-only or
// nothing, NEVER the full catalog.
test("W11: unavailable authority fails closed (never the full catalog)", () => {
  const dir = mkdtempSync(join(tmpdir(), "w11-"));
  try {
    const unavailable: AuthoritySnapshot = { status: "unavailable", reason: "grants store not wired" };
    const toolDefs = [tool("phone:calendar"), tool("exec"), tool("read_file")];
    const r1 = selectCapabilitiesGeneralized({ toolDefs, authority: unavailable, visibilityPerimeter: ["phone:calendar"], deviceStatus: { phone: "online_verified" } });
    assert.equal(r1.exposureState, "perimeter");
    assert.deepEqual(r1.exposedTools, ["phone:calendar"]);
    const r2 = selectCapabilitiesGeneralized({ toolDefs, authority: unavailable });
    assert.equal(r2.failClosed, true);
    assert.deepEqual(r2.exposedTools, []);
    assert.ok(r1.exposedTools.length < toolDefs.length);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// W12 — no private-capability disclosure: capabilities that are neither granted
// nor in the visibility perimeter are never exposed or disclosed.
test("W12: private capabilities (no grant, outside perimeter) are never disclosed", () => {
  const dir = mkdtempSync(join(tmpdir(), "w12-"));
  try {
    const r = selectCapabilitiesGeneralized({
      toolDefs: [tool("read_file"), tool("secret_internal"), tool("phone:private_msg")],
      authority: avail(dir, [["local", "read_file"]]),
    });
    assert.deepEqual(r.exposedTools, ["read_file"]);
    assert.equal(cls(r, "secret_internal").availability, "not_visible");
    assert.equal(cls(r, "secret_internal").exposed, false);
    assert.equal(cls(r, "phone:private_msg").exposed, false);
    assert.ok(r.hiddenTools.includes("secret_internal"));
    assert.ok(!r.exposedTools.includes("secret_internal"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
