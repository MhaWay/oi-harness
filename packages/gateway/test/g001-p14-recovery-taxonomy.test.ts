// OI — P14-B (R02 rework): generalized recovery taxonomy tests.
// Verifies the INDEPENDENT-DIMENSION classifier (src/core/recovery-taxonomy-p14.ts):
// origin {application, transport, validation, authorization}; effect state
// {absent, applied, partial, indeterminate} determined ONLY by authoritative
// evidence or read-only semantics (NEVER by origin); semantics
// {read-only, mutating, unknown}; verifiability; recovery policy
// {retry, observe, reconcile, block}; concrete blocking of new mutations;
// sanitized error surfacing; conservative defaults; determinism.

import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyRecovery, CONSERVATIVE_SEMANTICS } from "../src/core/recovery-taxonomy-p14.ts";
import type { OperationSemantics } from "../src/core/recovery-taxonomy-p14.ts";

const ORIGINS = ["application", "transport", "validation", "authorization"] as const;
const READ_ONLY: OperationSemantics = { readOnly: true, idempotent: true, observable: true, known: true };
const MUTATION: OperationSemantics = { readOnly: false, idempotent: false, observable: true, known: true };
const MUT_IDEMPOTENT: OperationSemantics = { readOnly: false, idempotent: true, observable: true, known: true };
const MUT_UNOBSERVABLE: OperationSemantics = { readOnly: false, idempotent: false, observable: false, known: true };

test("R02: read-only => effect absent by semantics, retry, sanitized observation (any origin)", () => {
  for (const origin of ORIGINS) {
    const r = classifyRecovery({ semantics: READ_ONLY, origin });
    assert.equal(r.effectState, "absent");
    assert.equal(r.effectBasis, "semantics");
    assert.equal(r.policy, "retry");
    assert.equal(r.blocksNewMutation, false);
    assert.equal(r.surfaceAsObservation, true);
    assert.equal(r.sanitizeErrorForModel, true);
    assert.equal(r.origin, origin);
  }
});

test("R02/BC02: origin NEVER determines the effect — transport + verified ABSENT => retry", () => {
  // The pre-rework classifier forced transport => indeterminate. Verified
  // evidence (dispatch never started) now prevails over the origin assumption.
  const r = classifyRecovery({
    semantics: MUTATION,
    origin: "transport",
    effectEvidence: { state: "absent", source: "verified", detail: "dispatch never initiated (gateway log)" },
  });
  assert.equal(r.effectState, "absent");
  assert.equal(r.effectBasis, "verified");
  assert.equal(r.policy, "retry");
  assert.equal(r.blocksNewMutation, false);
});

test("R02/BC02: transport + observed APPLIED => block (no duplicate retry)", () => {
  const r = classifyRecovery({
    semantics: MUTATION,
    origin: "transport",
    effectEvidence: { state: "applied", source: "observed" },
  });
  assert.equal(r.effectState, "applied");
  assert.equal(r.effectBasis, "observed");
  assert.equal(r.policy, "block");
  assert.equal(r.blocksNewMutation, true);
  assert.match(r.reason, /B-003/);
});

test("R02/BC02: identical authoritative evidence under every origin => identical policy (independence)", () => {
  for (const origin of ORIGINS) {
    const r = classifyRecovery({
      semantics: MUTATION,
      origin,
      effectEvidence: { state: "partial", source: "verified" },
    });
    assert.equal(r.effectState, "partial", `origin ${origin}`);
    assert.equal(r.policy, "reconcile", `origin ${origin}`);
    assert.equal(r.blocksNewMutation, true);
    assert.match(r.reason, /MANDATORY/);
  }
});

test("R02: mutation without authoritative evidence (any origin) => indeterminate => observe + blocks new mutation", () => {
  for (const origin of ORIGINS) {
    const r = classifyRecovery({ semantics: MUTATION, origin });
    assert.equal(r.effectState, "indeterminate");
    assert.equal(r.effectBasis, "none");
    assert.equal(r.policy, "observe");
    assert.equal(r.blocksNewMutation, true);
    assert.equal(r.surfaceAsObservation, true);
    assert.equal(r.sanitizeErrorForModel, true);
  }
});

test("R02: applied effect => block (B-003 reconciliation route, no duplicate retry)", () => {
  const r = classifyRecovery({
    semantics: MUTATION,
    origin: "application",
    effectEvidence: { state: "applied", source: "verified" },
  });
  assert.equal(r.policy, "block");
  assert.match(r.reason, /B-003/);
});

test("R02: idempotency NEVER authorizes a replay — idempotent mutation, unverified effect => observe", () => {
  const r = classifyRecovery({ semantics: MUT_IDEMPOTENT, origin: "transport" });
  assert.equal(r.policy, "observe");
  assert.equal(r.blocksNewMutation, true);
  assert.match(r.reason, /idempotency does NOT authorize a replay/);
});

test("R02: assumed (unverified) evidence is discounted => indeterminate => observe", () => {
  const r = classifyRecovery({
    semantics: MUTATION,
    origin: "application",
    effectEvidence: { state: "absent", source: "assumed" },
  });
  assert.equal(r.effectState, "indeterminate");
  assert.equal(r.effectBasis, "none");
  assert.equal(r.policy, "observe");
  assert.match(r.reason, /assumed \(unverified\) evidence discounted/);
});

test("R02: verifiability dimension — observable => verifiable; observe+verifiable => verificationRequired", () => {
  const obs = classifyRecovery({ semantics: MUTATION, origin: "transport" });
  assert.equal(obs.verifiability, "verifiable");
  assert.equal(obs.verificationRequired, true);
  const unobs = classifyRecovery({ semantics: MUT_UNOBSERVABLE, origin: "transport", effectVerifiable: false });
  assert.equal(unobs.verifiability, "not_verifiable");
  assert.equal(unobs.verificationRequired, false);
  const explicit = classifyRecovery({ semantics: MUT_UNOBSERVABLE, origin: "transport", effectVerifiable: true });
  assert.equal(explicit.verifiability, "verifiable");
  assert.equal(explicit.verificationRequired, true);
});

test("R02: verified evidence prevails even over a read-only declaration (conservative)", () => {
  const ro = classifyRecovery({
    semantics: READ_ONLY,
    origin: "application",
    effectEvidence: { state: "applied", source: "verified" },
  });
  assert.equal(ro.effectState, "applied");
  assert.equal(ro.policy, "block");
  assert.equal(ro.blocksNewMutation, true);
});

test("R02: classification is driven by TRUSTED metadata, NOT by the tool name", () => {
  // The resolver never sees a tool name. Same origin, no evidence: a
  // read-only declaration stays retryable, a mutation declaration is observed.
  const ro = classifyRecovery({ semantics: READ_ONLY, origin: "application" });
  assert.equal(ro.policy, "retry");
  const mut = classifyRecovery({ semantics: MUTATION, origin: "application" });
  assert.equal(mut.policy, "observe");
});

test("R02: conservative default (semantics omitted) => unknown mutation => observe", () => {
  const r = classifyRecovery({ origin: "authorization" });
  assert.equal(r.semantics.known, false);
  assert.equal(r.effectState, "indeterminate");
  assert.equal(r.policy, "observe");
  assert.equal(r.blocksNewMutation, true);
  assert.equal(CONSERVATIVE_SEMANTICS.readOnly, false);
  assert.equal(CONSERVATIVE_SEMANTICS.idempotent, false);
  assert.equal(CONSERVATIVE_SEMANTICS.observable, false);
  assert.equal(CONSERVATIVE_SEMANTICS.known, false);
});

test("R02: determinism — identical input => identical output", () => {
  const ctx = { semantics: MUTATION, origin: "transport" as const };
  assert.deepEqual(classifyRecovery(ctx), classifyRecovery(ctx));
  const ctx2 = {
    semantics: MUTATION,
    origin: "authorization" as const,
    effectEvidence: { state: "partial" as const, source: "observed" as const },
  };
  assert.deepEqual(classifyRecovery(ctx2), classifyRecovery(ctx2));
});
