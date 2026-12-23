// OI — P14-A: Governed Capability Availability & Recovery Integration —
// generalized availability filtering tests.
// Verifies the deterministic generalized selector
// (src/core/capability-selection-p14.ts): origin classification (local/remote),
// the availability taxonomy (authorized / approval_pending /
// temporarily_unavailable / revoked / not_visible), the EXPLICIT
// visibility-perimeter x revocation resolution (revocation wins), the F02
// visibility boundary (authority unavailable => perimeter-only / fail-closed,
// NEVER the full catalog), and determinism. Presentation-only: the dispatch
// gate (AUTH-06) is untouched.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GrantsStore } from "@o-harness/core";
import { acquireAuthority } from "../src/core/authority.ts";
import { selectCapabilitiesGeneralized } from "../src/core/capability-selection-p14.ts";
import type { WireToolDef } from "../src/core/capability-selection.ts";
import type { AuthoritySnapshot } from "../src/core/authority.ts";

function tool(name: string): WireToolDef {
  return {
    type: "function",
    function: { name, description: "desc", parameters: { type: "object", properties: {} } },
  };
}

function availableAuthority(dir: string, grantsList: Array<[string, string]> = []): AuthoritySnapshot {
  const grants = new GrantsStore(dir);
  for (const [d, t] of grantsList) grants.grant(d, t);
  const authority = acquireAuthority({ grants, principalId: "p14-test" });
  assert.equal(authority.status, "available");
  return authority;
}

const UNAVAILABLE: AuthoritySnapshot = { status: "unavailable", reason: "test: grants store not wired" };

function byTool(classification: Array<{ tool: string; availability: string; exposed: boolean; origin: string }>) {
  return Object.fromEntries(classification.map((c) => [c.tool, c]));
}

test("P14-A: authorized local + remote tools exposed; origin classified correctly", () => {
  const dir = mkdtempSync(join(tmpdir(), "p14-avail-"));
  try {
    const authority = availableAuthority(dir, [["local", "read_file"], ["phone", "send_sms"]]);
    const toolDefs = [tool("read_file"), tool("phone:send_sms"), tool("exec")];
    const r = selectCapabilitiesGeneralized({ toolDefs, authority });
    assert.equal(r.exposureState, "granted");
    assert.equal(r.failClosed, false);
    assert.equal(r.mode, "availability-generalized");
    assert.deepEqual([...r.exposedTools].sort(), ["phone:send_sms", "read_file"]);
    const m = byTool(r.classification);
    assert.equal(m["read_file"].availability, "authorized");
    assert.equal(m["read_file"].origin, "local");
    assert.equal(m["read_file"].exposed, true);
    assert.equal(m["phone:send_sms"].availability, "authorized");
    assert.equal(m["phone:send_sms"].origin, "remote");
    assert.equal(m["phone:send_sms"].exposed, true);
    assert.equal(m["exec"].availability, "not_visible");
    assert.equal(m["exec"].exposed, false);
    assert.equal(r.classCounts.authorized, 2);
    assert.equal(r.classCounts.not_visible, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("P14-A: approval_pending — perimeter tool WITHOUT standing grant exposed (F02)", () => {
  const dir = mkdtempSync(join(tmpdir(), "p14-avail-"));
  try {
    const authority = availableAuthority(dir, []); // available but EMPTY grants
    const toolDefs = [tool("phone:calendar"), tool("exec")];
    const r = selectCapabilitiesGeneralized({
      toolDefs, authority,
      visibilityPerimeter: ["phone:calendar"], // device-offered, owner may approve
    });
    assert.equal(r.exposureState, "granted");
    assert.deepEqual(r.exposedTools, ["phone:calendar"]);
    const m = byTool(r.classification);
    assert.equal(m["phone:calendar"].availability, "approval_pending");
    assert.equal(m["phone:calendar"].exposed, true);
    assert.equal(m["exec"].availability, "not_visible");
    assert.equal(r.classCounts.approval_pending, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("P14-A: temporarily_unavailable — remote device offline hides tool (granted or perimeter); local unaffected", () => {
  const dir = mkdtempSync(join(tmpdir(), "p14-avail-"));
  try {
    const authority = availableAuthority(dir, [["phone", "send_sms"], ["local", "read_file"]]);
    const toolDefs = [tool("phone:send_sms"), tool("phone:calendar"), tool("read_file")];
    const r = selectCapabilitiesGeneralized({
      toolDefs, authority,
      visibilityPerimeter: ["phone:calendar"],
      deviceStatus: { phone: "offline" },
    });
    const m = byTool(r.classification);
    // granted but device down -> temporarily_unavailable, NOT exposed
    assert.equal(m["phone:send_sms"].availability, "temporarily_unavailable");
    assert.equal(m["phone:send_sms"].exposed, false);
    // perimeter but device down -> temporarily_unavailable, NOT exposed
    assert.equal(m["phone:calendar"].availability, "temporarily_unavailable");
    assert.equal(m["phone:calendar"].exposed, false);
    // LOCAL granted tool unaffected by a remote device being offline
    assert.equal(m["read_file"].availability, "authorized");
    assert.equal(m["read_file"].exposed, true);
    assert.deepEqual(r.exposedTools, ["read_file"]);
    // device back online -> granted remote tool re-exposed (live re-evaluation)
    const r2 = selectCapabilitiesGeneralized({
      toolDefs, authority,
      visibilityPerimeter: ["phone:calendar"],
      deviceStatus: { phone: "online" },
    });
    const m2 = byTool(r2.classification);
    assert.equal(m2["phone:send_sms"].availability, "authorized");
    assert.equal(m2["phone:send_sms"].exposed, true);
    assert.equal(m2["phone:calendar"].availability, "approval_pending");
    assert.equal(m2["phone:calendar"].exposed, true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("P14-A: revoked NEVER exposed — wins over a standing grant AND over the perimeter", () => {
  const dir = mkdtempSync(join(tmpdir(), "p14-avail-"));
  try {
    const authority = availableAuthority(dir, [["phone", "send_sms"], ["local", "read_file"]]);
    const toolDefs = [tool("phone:send_sms"), tool("read_file"), tool("phone:calendar")];
    const r = selectCapabilitiesGeneralized({
      toolDefs, authority,
      visibilityPerimeter: ["phone:calendar"],
      revokedGrants: ["phone:send_sms"], // granted BUT revoked
    });
    const m = byTool(r.classification);
    assert.equal(m["phone:send_sms"].availability, "revoked");
    assert.equal(m["phone:send_sms"].exposed, false); // revocation wins over grant
    assert.equal(m["read_file"].availability, "authorized");
    assert.equal(m["read_file"].exposed, true);
    assert.equal(m["phone:calendar"].availability, "approval_pending");
    assert.equal(m["phone:calendar"].exposed, true);
    assert.deepEqual([...r.exposedTools].sort(), ["phone:calendar", "read_file"]);
    assert.equal(r.classCounts.revoked, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("P14-A: visibilityPerimeter x revocation resolved — revoked perimeter tool hidden, sibling exposed", () => {
  const dir = mkdtempSync(join(tmpdir(), "p14-avail-"));
  try {
    const authority = availableAuthority(dir, []);
    const toolDefs = [tool("phone:calendar"), tool("phone:call")];
    const r = selectCapabilitiesGeneralized({
      toolDefs, authority,
      visibilityPerimeter: ["phone:calendar", "phone:call"],
      revokedGrants: ["phone:call"], // approval revoked for one perimeter tool
    });
    const m = byTool(r.classification);
    assert.equal(m["phone:calendar"].availability, "approval_pending");
    assert.equal(m["phone:calendar"].exposed, true);
    assert.equal(m["phone:call"].availability, "revoked");
    assert.equal(m["phone:call"].exposed, false); // revocation wins over perimeter visibility
    assert.deepEqual(r.exposedTools, ["phone:calendar"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("P14-A: F02 — authority unavailable => perimeter-only; no perimeter => FAIL CLOSED (never full catalog)", () => {
  const dir = mkdtempSync(join(tmpdir(), "p14-avail-"));
  try {
    const toolDefs = [tool("phone:calendar"), tool("exec"), tool("read_file")];
    // authority UNAVAILABLE WITH perimeter -> ONLY the perimeter exposed
    const r1 = selectCapabilitiesGeneralized({
      toolDefs, authority: UNAVAILABLE,
      visibilityPerimeter: ["phone:calendar"],
    });
    assert.equal(r1.exposureState, "perimeter");
    assert.equal(r1.failClosed, false);
    assert.deepEqual(r1.exposedTools, ["phone:calendar"]);
    assert.equal(r1.classification.find((c) => c.tool === "exec")!.availability, "not_visible");
    // authority UNAVAILABLE WITHOUT perimeter -> FAIL CLOSED (nothing privileged)
    const r2 = selectCapabilitiesGeneralized({ toolDefs, authority: UNAVAILABLE });
    assert.equal(r2.exposureState, "fail-closed");
    assert.equal(r2.failClosed, true);
    assert.deepEqual(r2.exposedTools, []);
    assert.equal(r2.classification.every((c) => c.availability === "not_visible"), true);
    // the FULL catalog is NEVER disclosed in either case
    assert.ok(r1.exposedTools.length < toolDefs.length);
    assert.equal(r2.toolDefs.length, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("P14-A: determinism — identical input => identical output (reproducibility)", () => {
  const dir = mkdtempSync(join(tmpdir(), "p14-avail-"));
  try {
    const authority = availableAuthority(dir, [["phone", "send_sms"]]);
    const input = {
      toolDefs: [tool("phone:send_sms"), tool("exec"), tool("phone:cal")],
      authority,
      visibilityPerimeter: ["phone:cal"],
      deviceStatus: { phone: "online" },
      revokedGrants: ["exec"] as string[],
    };
    const a = selectCapabilitiesGeneralized(input);
    const b = selectCapabilitiesGeneralized(input);
    assert.deepEqual(a, b);
    assert.equal(a.exposedTools.includes("exec"), false); // revoked even though local+ungranted
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
