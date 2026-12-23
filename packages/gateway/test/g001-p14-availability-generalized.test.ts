// OI — P14-A (R05 rework): Governed Capability Availability & Recovery
// Integration — generalized availability filtering tests.
// Verifies the deterministic generalized selector
// (src/core/capability-selection-p14.ts): origin classification (local/remote),
// the availability taxonomy (authorized / approval_pending /
// temporarily_unavailable / revoked / not_visible), the EXPLICIT device
// connection states (R05/BC05: only online_verified is reachable; an ABSENT
// or unknown status is NEVER interpreted as availability; a revoked device is
// never exposed), the EXPLICIT visibility-perimeter x revocation resolution
// (revocation wins), the F02 visibility boundary (authority unavailable =>
// perimeter-only / fail-closed, NEVER the full catalog), and determinism.
// Presentation-only: the dispatch gate (AUTH-06) is untouched.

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

function byTool(classification: Array<{ tool: string }>) {
  return Object.fromEntries(classification.map((c) => [c.tool, c]));
}

test("P14-A: authorized local + remote tools exposed; origin + deviceState classified correctly", () => {
  const dir = mkdtempSync(join(tmpdir(), "p14-avail-"));
  try {
    const authority = availableAuthority(dir, [["local", "read_file"], ["phone", "send_sms"]]);
    const toolDefs = [tool("read_file"), tool("phone:send_sms"), tool("exec")];
    const r = selectCapabilitiesGeneralized({
      toolDefs, authority,
      deviceStatus: { phone: "online_verified" },
    });
    assert.equal(r.exposureState, "granted");
    assert.equal(r.failClosed, false);
    assert.equal(r.mode, "availability-generalized");
    assert.deepEqual([...r.exposedTools].sort(), ["phone:send_sms", "read_file"]);
    const m = byTool(r.classification);
    assert.equal(m["read_file"].availability, "authorized");
    assert.equal(m["read_file"].origin, "local");
    assert.equal(m["read_file"].deviceState, "not_applicable"); // local: connectivity irrelevant
    assert.equal(m["read_file"].exposed, true);
    assert.equal(m["phone:send_sms"].availability, "authorized");
    assert.equal(m["phone:send_sms"].origin, "remote");
    assert.equal(m["phone:send_sms"].deviceState, "online_verified");
    assert.equal(m["phone:send_sms"].exposed, true);
    assert.equal(m["exec"].availability, "not_visible");
    assert.equal(m["exec"].exposed, false);
    assert.equal(r.classCounts.authorized, 2);
    assert.equal(r.classCounts.not_visible, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("R05/BC05: ABSENT device status is NEVER interpreted as availability", () => {
  const dir = mkdtempSync(join(tmpdir(), "p14-avail-"));
  try {
    const authority = availableAuthority(dir, [["phone", "send_sms"]]);
    const toolDefs = [tool("phone:send_sms")];
    // No deviceStatus map at all => state unknown => NOT exposed (the pre-
    // rework default treated an absent device as online — regression-locked).
    const r = selectCapabilitiesGeneralized({ toolDefs, authority });
    const m = byTool(r.classification);
    assert.equal(m["phone:send_sms"].deviceState, "unknown");
    assert.equal(m["phone:send_sms"].availability, "temporarily_unavailable");
    assert.equal(m["phone:send_sms"].exposed, false);
    assert.match(m["phone:send_sms"].reason, /NEVER interpreted as availability/);
    assert.deepEqual(r.exposedTools, []);
    // Explicit "unknown" behaves identically to an absent entry.
    const r2 = selectCapabilitiesGeneralized({ toolDefs, authority, deviceStatus: { phone: "unknown" } });
    assert.deepEqual(byTool(r2.classification)["phone:send_sms"], byTool(r.classification)["phone:send_sms"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("R05: only online_verified is reachable — offline/unknown/binding_expired/connection_replaced => temporarily_unavailable", () => {
  const dir = mkdtempSync(join(tmpdir(), "p14-avail-"));
  try {
    const authority = availableAuthority(dir, [["phone", "send_sms"], ["local", "read_file"]]);
    const toolDefs = [tool("phone:send_sms"), tool("read_file")];
    for (const state of ["offline", "unknown", "binding_expired", "connection_replaced"] as const) {
      const r = selectCapabilitiesGeneralized({
        toolDefs, authority,
        deviceStatus: { phone: state },
      });
      const m = byTool(r.classification);
      assert.equal(m["phone:send_sms"].deviceState, state);
      assert.equal(m["phone:send_sms"].availability, "temporarily_unavailable", state);
      assert.equal(m["phone:send_sms"].exposed, false, state);
      assert.match(m["phone:send_sms"].reason, /NOT exposed/, state);
      // LOCAL capability unaffected by any remote device state.
      assert.equal(m["read_file"].availability, "authorized");
      assert.equal(m["read_file"].exposed, true);
      assert.deepEqual(r.exposedTools, ["read_file"]);
    }
    // online_verified => exposed again (live re-evaluation).
    const r = selectCapabilitiesGeneralized({
      toolDefs, authority,
      deviceStatus: { phone: "online_verified" },
    });
    assert.equal(byTool(r.classification)["phone:send_sms"].availability, "authorized");
    assert.deepEqual([...r.exposedTools].sort(), ["phone:send_sms", "read_file"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("R05: revoked device => availability revoked, NEVER exposed (granted or perimeter)", () => {
  const dir = mkdtempSync(join(tmpdir(), "p14-avail-"));
  try {
    const authority = availableAuthority(dir, [["phone", "send_sms"]]);
    const toolDefs = [tool("phone:send_sms"), tool("phone:calendar")];
    const r = selectCapabilitiesGeneralized({
      toolDefs, authority,
      visibilityPerimeter: ["phone:calendar"],
      deviceStatus: { phone: "revoked" },
    });
    const m = byTool(r.classification);
    assert.equal(m["phone:send_sms"].availability, "revoked"); // granted BUT device revoked
    assert.equal(m["phone:send_sms"].exposed, false);
    assert.match(m["phone:send_sms"].reason, /device REVOKED/);
    assert.equal(m["phone:calendar"].availability, "revoked"); // perimeter BUT device revoked
    assert.equal(m["phone:calendar"].exposed, false);
    assert.deepEqual(r.exposedTools, []);
    assert.equal(r.classCounts.revoked, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("P14-A: approval_pending — perimeter tool WITHOUT standing grant exposed when device verified online (F02)", () => {
  const dir = mkdtempSync(join(tmpdir(), "p14-avail-"));
  try {
    const authority = availableAuthority(dir, []); // available but EMPTY grants
    const toolDefs = [tool("phone:calendar"), tool("exec")];
    const r = selectCapabilitiesGeneralized({
      toolDefs, authority,
      visibilityPerimeter: ["phone:calendar"], // device-offered, owner may approve
      deviceStatus: { phone: "online_verified" },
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

test("P14-A: temporarily_unavailable — device offline hides granted + perimeter tools; local unaffected; re-exposed on online_verified", () => {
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
    assert.equal(m["phone:send_sms"].availability, "temporarily_unavailable");
    assert.equal(m["phone:send_sms"].exposed, false);
    assert.equal(m["phone:calendar"].availability, "temporarily_unavailable");
    assert.equal(m["phone:calendar"].exposed, false);
    assert.equal(m["read_file"].availability, "authorized");
    assert.equal(m["read_file"].exposed, true);
    assert.deepEqual(r.exposedTools, ["read_file"]);
    // device verified online again -> re-exposed (live re-evaluation)
    const r2 = selectCapabilitiesGeneralized({
      toolDefs, authority,
      visibilityPerimeter: ["phone:calendar"],
      deviceStatus: { phone: "online_verified" },
    });
    const m2 = byTool(r2.classification);
    assert.equal(m2["phone:send_sms"].availability, "authorized");
    assert.equal(m2["phone:send_sms"].exposed, true);
    assert.equal(m2["phone:calendar"].availability, "approval_pending");
    assert.equal(m2["phone:calendar"].exposed, true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("P14-A: revoked grant NEVER exposed — wins over a standing grant AND over the perimeter", () => {
  const dir = mkdtempSync(join(tmpdir(), "p14-avail-"));
  try {
    const authority = availableAuthority(dir, [["phone", "send_sms"], ["local", "read_file"]]);
    const toolDefs = [tool("phone:send_sms"), tool("read_file"), tool("phone:calendar")];
    const r = selectCapabilitiesGeneralized({
      toolDefs, authority,
      visibilityPerimeter: ["phone:calendar"],
      revokedGrants: ["phone:send_sms"], // granted BUT revoked
      deviceStatus: { phone: "online_verified" },
    });
    const m = byTool(r.classification);
    assert.equal(m["phone:send_sms"].availability, "revoked");
    assert.equal(m["phone:send_sms"].exposed, false);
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
      deviceStatus: { phone: "online_verified" },
    });
    const m = byTool(r.classification);
    assert.equal(m["phone:calendar"].availability, "approval_pending");
    assert.equal(m["phone:calendar"].exposed, true);
    assert.equal(m["phone:call"].availability, "revoked");
    assert.equal(m["phone:call"].exposed, false);
    assert.deepEqual(r.exposedTools, ["phone:calendar"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("P14-A: F02 — authority unavailable => perimeter-only; no perimeter => FAIL CLOSED (never full catalog)", () => {
  const dir = mkdtempSync(join(tmpdir(), "p14-avail-"));
  try {
    const toolDefs = [tool("phone:calendar"), tool("exec"), tool("read_file")];
    // authority UNAVAILABLE WITH perimeter + verified device -> ONLY perimeter exposed
    const r1 = selectCapabilitiesGeneralized({
      toolDefs, authority: UNAVAILABLE,
      visibilityPerimeter: ["phone:calendar"],
      deviceStatus: { phone: "online_verified" },
    });
    assert.equal(r1.exposureState, "perimeter");
    assert.equal(r1.failClosed, false);
    assert.deepEqual(r1.exposedTools, ["phone:calendar"]);
    assert.equal(r1.classification.find((c) => c.tool === "exec")!.availability, "not_visible");
    // authority UNAVAILABLE, perimeter tool on an UNVERIFIED device -> hidden (R05)
    const r1b = selectCapabilitiesGeneralized({
      toolDefs, authority: UNAVAILABLE,
      visibilityPerimeter: ["phone:calendar"],
    });
    assert.deepEqual(r1b.exposedTools, []);
    assert.equal(r1b.classification.find((c) => c.tool === "phone:calendar")!.availability, "temporarily_unavailable");
    // authority UNAVAILABLE WITHOUT perimeter -> FAIL CLOSED (nothing privileged)
    const r2 = selectCapabilitiesGeneralized({ toolDefs, authority: UNAVAILABLE });
    assert.equal(r2.exposureState, "fail-closed");
    assert.equal(r2.failClosed, true);
    assert.deepEqual(r2.exposedTools, []);
    assert.equal(r2.classification.every((c) => c.availability === "not_visible"), true);
    // the FULL catalog is NEVER disclosed in any case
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
      deviceStatus: { phone: "online_verified" as const },
      revokedGrants: ["exec"] as string[],
    };
    const a = selectCapabilitiesGeneralized(input);
    const b = selectCapabilitiesGeneralized(input);
    assert.deepEqual(a, b);
    assert.equal(a.exposedTools.includes("exec"), false); // never exposed (revoked/local-ungranted)
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
