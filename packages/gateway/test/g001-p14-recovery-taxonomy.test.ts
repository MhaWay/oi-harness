// OI — P14-B: generalized recovery taxonomy tests.
// Verifies the P13-D matrix classifier (src/core/recovery-taxonomy-p14.ts):
// error origin (application/transport), effect state (absent/applied/
// indeterminate) tracked independently of origin, the derived recovery policy,
// TRUSTED-metadata-driven classification (never the tool name), conservative
// defaults for unknown semantics, and determinism.

import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyRecovery, CONSERVATIVE_SEMANTICS } from "../src/core/recovery-taxonomy-p14.ts";
import type { OperationSemantics } from "../src/core/recovery-taxonomy-p14.ts";

const READ_ONLY: OperationSemantics = { readOnly: true, idempotent: true, observable: true };
const MUTATION: OperationSemantics = { readOnly: false, idempotent: false, observable: true };

test("P14-B: read-only operation => effect absent, retry_safe, surfaced as observation (any origin)", () => {
  for (const origin of ["application", "transport"] as const) {
    const r = classifyRecovery({ semantics: READ_ONLY, origin });
    assert.equal(r.effectState, "absent");
    assert.equal(r.policy, "retry_safe");
    assert.equal(r.surfaceAsObservation, true);
    assert.equal(r.origin, origin);
  }
});

test("P14-B: mutation + TRANSPORT error => effect indeterminate (conservative) => observe_required", () => {
  // Even if effectApplied=false is claimed, a transport error stays conservative.
  const r = classifyRecovery({ semantics: MUTATION, origin: "transport", effectApplied: false });
  assert.equal(r.effectState, "indeterminate");
  assert.equal(r.policy, "observe_required");
  assert.equal(r.surfaceAsObservation, true);
});

test("P14-B: mutation + APPLICATION + effect applied => block (B-003 reconciliation, no duplicate retry)", () => {
  const r = classifyRecovery({ semantics: MUTATION, origin: "application", effectApplied: true });
  assert.equal(r.effectState, "applied");
  assert.equal(r.policy, "block");
  assert.match(r.reason, /B-003/);
});

test("P14-B: mutation + APPLICATION + effect certainly absent => retry_safe", () => {
  const r = classifyRecovery({ semantics: MUTATION, origin: "application", effectApplied: false });
  assert.equal(r.effectState, "absent");
  assert.equal(r.policy, "retry_safe");
});

test("P14-B: mutation + APPLICATION + effect unknown (undefined) => indeterminate => observe_required", () => {
  const r = classifyRecovery({ semantics: MUTATION, origin: "application" });
  assert.equal(r.effectState, "indeterminate");
  assert.equal(r.policy, "observe_required");
});

test("P14-B: effect state is tracked independently of error origin (P13-D dimension 2 vs 1)", () => {
  // mutation: application honors the observed effect state; transport is conservative
  const appAbsent = classifyRecovery({ semantics: MUTATION, origin: "application", effectApplied: false });
  const transAbsent = classifyRecovery({ semantics: MUTATION, origin: "transport", effectApplied: false });
  assert.equal(appAbsent.effectState, "absent");
  assert.equal(transAbsent.effectState, "indeterminate");
  // read-only: origin does not change the (absent) effect state or the policy
  const roApp = classifyRecovery({ semantics: READ_ONLY, origin: "application" });
  const roTrans = classifyRecovery({ semantics: READ_ONLY, origin: "transport" });
  assert.equal(roApp.effectState, roTrans.effectState);
  assert.equal(roApp.policy, roTrans.policy);
});

test("P14-B: classification is driven by TRUSTED metadata, NOT by the tool name", () => {
  // The resolver never sees a tool name. Same call shape (application + effect
  // applied), different trusted semantics => different policy: a read-only
  // declaration stays retry_safe, a mutation declaration is blocked.
  const ro = classifyRecovery({ semantics: READ_ONLY, origin: "application", effectApplied: true });
  assert.equal(ro.effectState, "absent"); // read-only ignores effectApplied (no effect)
  assert.equal(ro.policy, "retry_safe");
  const mut = classifyRecovery({ semantics: MUTATION, origin: "application", effectApplied: true });
  assert.equal(mut.policy, "block");
});

test("P14-B: conservative default semantics => treated as mutation (never assumed read-only)", () => {
  const r = classifyRecovery({ semantics: CONSERVATIVE_SEMANTICS, origin: "application" });
  assert.equal(r.effectState, "indeterminate"); // unknown effect -> conservative
  assert.equal(r.policy, "observe_required");
  assert.equal(CONSERVATIVE_SEMANTICS.readOnly, false);
  assert.equal(CONSERVATIVE_SEMANTICS.idempotent, false);
  assert.equal(CONSERVATIVE_SEMANTICS.observable, false);
});

test("P14-B: determinism — identical input => identical output", () => {
  const ctx = { semantics: MUTATION, origin: "application" as const };
  const a = classifyRecovery(ctx);
  const b = classifyRecovery(ctx);
  assert.deepEqual(a, b);
});
