// WC06 — Governed configuration apply: witness tests.
//
// Verifies the P17 disciplines applied to the configuration domain (REV-G-001-81
// ALPHA-WC03): the side-effect-free preview, the CAS / preview-identity refusal
// of stale applies, the authority re-review, the fail-closed absence of a
// persistence seam, and the rule that a completed configuration is reported
// ONLY after the persisted state is verified.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  previewGovernedApply,
  confirmAndApply,
  WC06_VERSION,
  type ConfigState,
  type ConfigApplyContext,
  type PersistFn,
} from "../src/config-apply.ts";
import {
  ConfigProposalStore,
  computeAuthorityCeiling,
  type ConfigOp,
  type AuthorityCeilingInput,
  type ConfigProposal,
} from "../src/config-tools.ts";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const ENABLE_MEM: ConfigOp = { kind: "enable_capability", target: "memory.governed" };

function makeCeiling(): AuthorityCeilingInput {
  return {
    operatorAuthorityKinds: new Set(["enable_capability", "select_model"]),
    grantedPermissions: new Set(["files.read"]),
    sessionAllowedKinds: new Set(["enable_capability", "select_model"]),
  };
}

function makeProposal(ops: ConfigOp[], ceiling: AuthorityCeilingInput): ConfigProposal {
  const store = new ConfigProposalStore(() => 1000);
  return store.create(ops, computeAuthorityCeiling(ops, ceiling));
}

/** A mutable state holder so a test can move the version between preview and
 *  apply (simulating a concurrent writer). */
interface StateHolder {
  current: ConfigState;
}

function makeCtx(
  holder: StateHolder,
  ceiling: AuthorityCeilingInput,
  persist?: PersistFn,
): ConfigApplyContext {
  return {
    readState: () => holder.current,
    ceiling,
    ...(persist !== undefined ? { persist } : {}),
  };
}

/** A realistic CAS persistence seam: refuses a stale expectedVersion, else
 *  bumps the version and appends the operations. */
function makePersist(holder: StateHolder): PersistFn {
  return (ops, expectedVersion) => {
    if (expectedVersion !== holder.current.version) {
      return { ok: false, code: "version_conflict", reason: "expected version mismatch" };
    }
    holder.current = {
      version: holder.current.version + 1,
      appliedOps: [...holder.current.appliedOps, ...ops],
    };
    return { ok: true, version: holder.current.version };
  };
}

function previewOf(ctx: ConfigApplyContext, proposal: ConfigProposal) {
  const r = previewGovernedApply(ctx, proposal);
  assert.equal(r.ok, true);
  return r.ok ? r.preview : assert.fail("preview failed");
}

// ---------------------------------------------------------------------------
// WC06-01 — the governed preview is side-effect-free
// ---------------------------------------------------------------------------
test("WC06-01 — the governed preview is side-effect-free (REV-G-001-81)", () => {
  assert.equal(WC06_VERSION, 1);
  const holder: StateHolder = { current: { version: 5, appliedOps: [] } };
  const ceiling = makeCeiling();
  const proposal = makeProposal([ENABLE_MEM], ceiling);
  let persistCalled = false;
  const ctx = makeCtx(holder, ceiling, (ops, v) => {
    persistCalled = true;
    return { ok: true, version: v + 1 };
  });
  const before = JSON.stringify(holder.current);
  const preview = previewOf(ctx, proposal);
  // The state is untouched and the persistence seam is never called.
  assert.equal(JSON.stringify(holder.current), before);
  assert.equal(persistCalled, false);
  assert.equal(preview.expectedVersion, 5);
  assert.ok(preview.effects.length > 0);
  assert.equal(preview.wouldDeny.length, 0);
});

// ---------------------------------------------------------------------------
// WC06-02 — preview then confirm applies and verifies
// ---------------------------------------------------------------------------
test("WC06-02 — preview then confirm applies and verifies (REV-G-001-81)", () => {
  const holder: StateHolder = { current: { version: 5, appliedOps: [] } };
  const ceiling = makeCeiling();
  const proposal = makeProposal([ENABLE_MEM], ceiling);
  const ctx = makeCtx(holder, ceiling, makePersist(holder));
  const preview = previewOf(ctx, proposal);
  const result = confirmAndApply(ctx, proposal, preview);
  assert.equal(result.ok, true);
  assert.equal(result.ok && result.verified, true);
  assert.equal(result.ok && result.state.version, 6);
  assert.equal(result.ok && result.state.appliedOps.length, 1);
});

// ---------------------------------------------------------------------------
// WC06-03 — a stale preview (version moved on) is refused
// ---------------------------------------------------------------------------
test("WC06-03 — a stale preview (version moved on) is refused (REV-G-001-81)", () => {
  const holder: StateHolder = { current: { version: 5, appliedOps: [] } };
  const ceiling = makeCeiling();
  const proposal = makeProposal([ENABLE_MEM], ceiling);
  const ctx = makeCtx(holder, ceiling, makePersist(holder));
  const preview = previewOf(ctx, proposal);
  // A concurrent writer bumps the version after the preview was taken.
  holder.current = { version: 6, appliedOps: [] };
  const result = confirmAndApply(ctx, proposal, preview);
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.code, "preview_stale");
  // The state was NOT modified by the refused apply.
  assert.equal(holder.current.version, 6);
  assert.equal(holder.current.appliedOps.length, 0);
});

// ---------------------------------------------------------------------------
// WC06-04 — authority lost before confirmation is refused
// ---------------------------------------------------------------------------
test("WC06-04 — authority lost before confirmation is refused (min witness #9)", () => {
  const holder: StateHolder = { current: { version: 5, appliedOps: [] } };
  const ceiling = makeCeiling();
  const proposal = makeProposal([ENABLE_MEM], ceiling);
  const ctx = makeCtx(holder, ceiling, makePersist(holder));
  const preview = previewOf(ctx, proposal);
  // Authority is lost: the operator no longer permits enable_capability.
  const shrunk: AuthorityCeilingInput = { ...ceiling, operatorAuthorityKinds: new Set(["select_model"]) };
  const ctxShrunk = makeCtx(holder, shrunk, makePersist(holder));
  const result = confirmAndApply(ctxShrunk, proposal, preview);
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.code, "authority_lost");
  // Nothing was applied.
  assert.equal(holder.current.appliedOps.length, 0);
});

// ---------------------------------------------------------------------------
// WC06-05 — an absent persistence seam fails closed
// ---------------------------------------------------------------------------
test("WC06-05 — an absent persistence seam fails closed (min witness #8)", () => {
  const holder: StateHolder = { current: { version: 5, appliedOps: [] } };
  const ceiling = makeCeiling();
  const proposal = makeProposal([ENABLE_MEM], ceiling);
  const ctx = makeCtx(holder, ceiling); // NO persistence seam
  const preview = previewOf(ctx, proposal);
  const result = confirmAndApply(ctx, proposal, preview);
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.code, "no_persistence");
  // The state is untouched (nothing was persisted implicitly).
  assert.equal(holder.current.version, 5);
});

// ---------------------------------------------------------------------------
// WC06-06 — a persistence failure propagates its code
// ---------------------------------------------------------------------------
test("WC06-06 — a persistence failure propagates its code (REV-G-001-81)", () => {
  const holder: StateHolder = { current: { version: 5, appliedOps: [] } };
  const ceiling = makeCeiling();
  const proposal = makeProposal([ENABLE_MEM], ceiling);
  const failingPersist: PersistFn = () => ({ ok: false, code: "disk_full", reason: "no space" });
  const ctx = makeCtx(holder, ceiling, failingPersist);
  const preview = previewOf(ctx, proposal);
  const result = confirmAndApply(ctx, proposal, preview);
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.code, "disk_full");
  // The state is untouched.
  assert.equal(holder.current.version, 5);
});

// ---------------------------------------------------------------------------
// WC06-07 — a persisted state that does not read back fails verification
// ---------------------------------------------------------------------------
test("WC06-07 — a persisted state that does not read back fails verification (REV-G-001-81)", () => {
  const holder: StateHolder = { current: { version: 5, appliedOps: [] } };
  const ceiling = makeCeiling();
  const proposal = makeProposal([ENABLE_MEM], ceiling);
  // The seam claims a new version that readState never reflects.
  const lyingPersist: PersistFn = () => ({ ok: true, version: 99 });
  const ctx = makeCtx(holder, ceiling, lyingPersist);
  const preview = previewOf(ctx, proposal);
  const result = confirmAndApply(ctx, proposal, preview);
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.code, "verify_failed");
});

// ---------------------------------------------------------------------------
// WC06-08 — an unreadable state fails closed
// ---------------------------------------------------------------------------
test("WC06-08 — an unreadable state fails closed (min witness #11)", () => {
  const ceiling = makeCeiling();
  const proposal = makeProposal([ENABLE_MEM], ceiling);
  const throwingCtx: ConfigApplyContext = {
    readState: () => {
      throw new Error("corrupt config file");
    },
    ceiling,
    persist: makePersist({ current: { version: 5, appliedOps: [] } }),
  };
  const pv = previewGovernedApply(throwingCtx, proposal);
  assert.equal(pv.ok, false);
  assert.equal(pv.ok === false && pv.code, "state_unreadable");
  const ap = confirmAndApply(throwingCtx, proposal, {
    previewId: "x",
    identityHash: "y",
    expectedVersion: 5,
    effects: [],
    wouldDeny: [],
  });
  assert.equal(ap.ok, false);
  assert.equal(ap.ok === false && ap.code, "state_unreadable");
});

// ---------------------------------------------------------------------------
// WC06-09 — preview and identity are deterministic and pure
// ---------------------------------------------------------------------------
test("WC06-09 — preview and identity are deterministic and pure (REV-G-001-81)", () => {
  const holder: StateHolder = { current: { version: 5, appliedOps: [] } };
  const ceiling = makeCeiling();
  const proposal = makeProposal([ENABLE_MEM], ceiling);
  const ctx = makeCtx(holder, ceiling, makePersist(holder));
  const p1 = previewOf(ctx, proposal);
  const p2 = previewOf(ctx, proposal);
  assert.equal(p1.identityHash, p2.identityHash);
  assert.equal(p1.previewId, p2.previewId);
  // Repeated previews never mutate the state.
  assert.equal(holder.current.version, 5);
  // A changed ceiling changes the identity (the preview is dependency-bound).
  const changed: AuthorityCeilingInput = { ...ceiling, grantedPermissions: new Set(["files.read", "files.write"]) };
  const p3 = previewOf(makeCtx(holder, changed, makePersist(holder)), proposal);
  assert.notEqual(p3.identityHash, p1.identityHash);
});

// ---------------------------------------------------------------------------
// WC06-10 — the preview surfaces operations denied under the current ceiling
// ---------------------------------------------------------------------------
test("WC06-10 — the preview surfaces operations denied under the current ceiling (REV-G-001-81)", () => {
  const holder: StateHolder = { current: { version: 5, appliedOps: [] } };
  const fullCeiling = makeCeiling();
  const proposal = makeProposal([ENABLE_MEM], fullCeiling); // allowed at proposal time
  // The ceiling is now reduced: enable_capability is no longer permitted.
  const reduced: AuthorityCeilingInput = { ...fullCeiling, operatorAuthorityKinds: new Set(["select_model"]) };
  const ctx = makeCtx(holder, reduced, makePersist(holder));
  const preview = previewOf(ctx, proposal);
  assert.equal(preview.wouldDeny.length, 1);
  assert.equal(preview.wouldDeny[0].code, "operator_authority");
});

// ---------------------------------------------------------------------------
// WC06-11 — a successful apply preserves the prior configuration
// ---------------------------------------------------------------------------
test("WC06-11 — a successful apply preserves the prior configuration (min witness #13)", () => {
  const holder: StateHolder = {
    current: { version: 5, appliedOps: [{ kind: "select_model", target: "qwen3" }] },
  };
  const ceiling = makeCeiling();
  const proposal = makeProposal([ENABLE_MEM], ceiling);
  const ctx = makeCtx(holder, ceiling, makePersist(holder));
  const preview = previewOf(ctx, proposal);
  const result = confirmAndApply(ctx, proposal, preview);
  assert.equal(result.ok, true);
  const applied = result.ok ? result.state.appliedOps : [];
  assert.equal(applied.length, 2);
  assert.equal(applied[0].target, "qwen3"); // preserved
  assert.equal(applied[1].target, "memory.governed"); // appended
});

// ---------------------------------------------------------------------------
// WC06-12 — a consent-required operation applies once confirmed
// ---------------------------------------------------------------------------
test("WC06-12 — a consent-required operation applies once confirmed (REV-G-001-81)", () => {
  const holder: StateHolder = { current: { version: 5, appliedOps: [] } };
  const ceiling = makeCeiling();
  const op: ConfigOp = { kind: "select_model", target: "qwen3", requiresConsent: true };
  const proposal = makeProposal([op], ceiling);
  const ctx = makeCtx(holder, ceiling, makePersist(holder));
  const preview = previewOf(ctx, proposal);
  // The preview surfaces the consent requirement.
  assert.ok(preview.effects.some((e) => e.includes("conferma esplicita")));
  // Confirming (consent given) applies it and verifies.
  const result = confirmAndApply(ctx, proposal, preview);
  assert.equal(result.ok, true);
  assert.equal(result.ok && result.verified, true);
});
