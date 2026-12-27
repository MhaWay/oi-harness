// WC08 — Wizard Service: witness tests for the integration layer that wires
// the consolidated governance modules (WC01–WC07) behind a single backend
// surface (REV-G-001-83).
//
// The service is NOT a second implementation: every operation delegates to the
// consolidated module. These witnesses verify the composition, the seam
// discipline (an ABSENT dependency fails CLOSED) and the fail-closed denials.

import { test } from "node:test";
import assert from "node:assert/strict";

import { WizardService, WIZARD_SERVICE_VERSION } from "../src/wizard-service.ts";
import type { ConfigState, PersistFn } from "../src/config-apply.ts";
import type { PreRestartState } from "../src/governed-restart.ts";
import type { BootstrapEnvironment } from "../src/wizard-bootstrap.ts";
import type { ConfigOp } from "../src/config-tools.ts";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const ENV: BootstrapEnvironment = {
  workingDir: "/tmp/oi-wiz-test",
  workingDirWritable: true,
  modelAlreadyConfigured: false,
  restartPossible: true,
  now: 1000,
};

const ALL_KINDS = new Set([
  "enable_capability",
  "disable_capability",
  "select_model",
  "set_working_directory",
]);

/** A permissive ceiling: every known op kind is allowed by the operator and
 *  the session; no extra permissions are pre-granted. */
function ceiling() {
  return {
    operatorAuthorityKinds: new Set(ALL_KINDS),
    grantedPermissions: new Set<string>(),
    sessionAllowedKinds: new Set(ALL_KINDS),
  };
}

/** A mutable config state + a CAS persist seam that keeps the readback
 *  consistent (so WC06's post-apply verification can succeed). */
function mutableStore(initialVersion = 1) {
  let state: ConfigState = { version: initialVersion, appliedOps: [] };
  const persist: PersistFn = (ops, expectedVersion) => {
    if (expectedVersion !== state.version) {
      return { ok: false, code: "version_conflict", reason: "stale preview" };
    }
    state = { version: expectedVersion + 1, appliedOps: ops.map((o) => ({ ...o })) };
    return { ok: true, version: state.version };
  };
  return { read: () => state, persist, get current() { return state; } };
}

/** A host state with every pre-restart condition satisfied. */
const CLEAR_PRE: PreRestartState = {
  inFlightEffectsIncompatible: false,
  journalConsistent: true,
  persistenceComplete: true,
  ownershipRestored: true,
  recoveryPossible: true,
  concurrentRestart: false,
};

// ---------------------------------------------------------------------------
// WC08-01 — the session lifecycle is delegated to the WC03 session
// ---------------------------------------------------------------------------
test("WC08-01 — the service renders the welcome step and accepts a turn (REV-G-001-83)", async () => {
  const svc = new WizardService({ env: ENV });
  assert.equal(WIZARD_SERVICE_VERSION, 1);
  assert.equal(svc.mode, "A");
  assert.equal(svc.render().step, "welcome");
  // Feeding a turn is delegated to the session; it returns a turn (no throw).
  const turn = await svc.handleTurn({ kind: "free-text", text: "Manu" });
  assert.equal(typeof turn, "object");
  // The state continuity anchor is exposed and immutable from outside.
  assert.equal(typeof svc.state, "object");
});

// ---------------------------------------------------------------------------
// WC08-02 — mode derivation is fail-closed (B only with an available adapter)
// ---------------------------------------------------------------------------
test("WC08-02 — mode B is derived only with an available model AND an adapter (REV-G-001-83)", () => {
  // No adapter => Mode A even when a model is available.
  const noAdapter = new WizardService({ env: ENV, modelAvailable: true });
  assert.equal(noAdapter.mode, "A");
  // Adapter present but model NOT available => Mode A.
  const noModel = new WizardService({ env: ENV, modelAdapter: async () => ({ text: "x" }) });
  assert.equal(noModel.mode, "A");
  // Both present => Mode B.
  const both = new WizardService({
    env: ENV,
    modelAvailable: true,
    modelAdapter: async () => ({ text: "x" }),
  });
  assert.equal(both.mode, "B");
});

// ---------------------------------------------------------------------------
// WC08-03 — the capability registry is delegated to WC01 (empty => safe)
// ---------------------------------------------------------------------------
test("WC08-03 — capabilities delegate to WC01; an absent input yields a safe registry (REV-G-001-83)", () => {
  const svc = new WizardService({ env: ENV });
  const reg = svc.getCapabilities();
  // An empty (absent) input => nothing is reported operational (fail-closed).
  assert.ok(Array.isArray(reg.capabilities));
  const operational = reg.capabilities.filter((c) => c.state === "operational");
  assert.equal(operational.length, 0);
});

// ---------------------------------------------------------------------------
// WC08-04 — provider discovery is delegated to WC04 (fail-closed, no seam)
// ---------------------------------------------------------------------------
test("WC08-04 — discovery delegates to WC04 and fails closed without a probe seam (REV-G-001-83)", () => {
  const svc = new WizardService({ env: ENV });
  // No probe seam => the result is produced but nothing is claimed reachable.
  const result = svc.discoverProviders({ kind: "local", endpoint: "http://127.0.0.1:11434" });
  assert.equal(typeof result, "object");
  // The composed capability input must NOT claim models.provider without a
  // verified model (fail-closed: the key stays absent or false).
  const composed = svc.getCapabilities();
  const provider = composed.capabilities.find((c) => c.id === "models.provider");
  if (provider) assert.notEqual(provider.state, "operational");
});

// ---------------------------------------------------------------------------
// WC08-05 — proposeConfig fails closed without a ceiling and applies the
// authority ceiling when present
// ---------------------------------------------------------------------------
test("WC08-05 — proposeConfig is fail-closed without a ceiling (REV-G-001-83)", () => {
  const svc = new WizardService({ env: ENV });
  const res = svc.proposeConfig([{ kind: "enable_capability", target: "runtime.governed" }]);
  assert.equal(res.ok, false);
  assert.equal(res.code, "no_ceiling");
});

test("WC08-05b — proposeConfig records only the operations that pass the ceiling", () => {
  const store = mutableStore();
  const svc = new WizardService({
    env: ENV,
    authorityCeiling: ceiling(),
    readConfigState: store.read,
    persistConfig: store.persist,
  });
  const ops: ConfigOp[] = [
    { kind: "enable_capability", target: "runtime.governed" },
    { kind: "shell", target: "anything" }, // forbidden
  ];
  const res = svc.proposeConfig(ops);
  assert.equal(res.ok, true);
  assert.ok(res.proposal);
  // Only the allowed op is recorded; the forbidden one stays denied.
  assert.equal(res.proposal!.ops.length, 1);
  assert.equal(res.proposal!.ops[0].kind, "enable_capability");
  assert.equal(res.decision!.denied.length, 1);
  assert.equal(res.decision!.denied[0].code, "forbidden_op");
});

// ---------------------------------------------------------------------------
// WC08-06 — previewConfig is side-effect-free and reports the CAS version
// ---------------------------------------------------------------------------
test("WC08-06 — previewConfig is side-effect-free and exposes the expected version (REV-G-001-83)", () => {
  const store = mutableStore(7);
  const svc = new WizardService({
    env: ENV,
    authorityCeiling: ceiling(),
    readConfigState: store.read,
    persistConfig: store.persist,
  });
  const res = svc.proposeConfig([{ kind: "enable_capability", target: "runtime.governed" }]);
  const before = store.current.version;
  const preview = svc.previewConfig(res.proposal!);
  assert.equal(preview.ok, true);
  assert.equal(preview.preview!.expectedVersion, 7);
  assert.ok(preview.preview!.effects.length > 0);
  // The preview mutated nothing.
  assert.equal(store.current.version, before);
});

// ---------------------------------------------------------------------------
// WC08-07 — applyConfig persists and verifies under the CAS
// ---------------------------------------------------------------------------
test("WC08-07 — applyConfig persists and verifies the new state (REV-G-001-83)", () => {
  const store = mutableStore(1);
  const svc = new WizardService({
    env: ENV,
    authorityCeiling: ceiling(),
    readConfigState: store.read,
    persistConfig: store.persist,
  });
  const res = svc.proposeConfig([{ kind: "enable_capability", target: "runtime.governed" }]);
  const preview = svc.previewConfig(res.proposal!);
  const applied = svc.applyConfig(res.proposal!, preview.preview!);
  assert.equal(applied.ok, true);
  assert.equal(applied.verified, true);
  assert.equal(applied.state!.version, 2);
  assert.equal(applied.state!.appliedOps.length, 1);
  // The persisted state is the verified one (readback consistent).
  assert.equal(store.current.version, 2);
});

// ---------------------------------------------------------------------------
// WC08-08 — applyConfig refuses when the persistence seam is absent
// ---------------------------------------------------------------------------
test("WC08-08 — applyConfig refuses without a persistence seam (REV-G-001-83)", () => {
  const svc = new WizardService({
    env: ENV,
    authorityCeiling: ceiling(),
    readConfigState: () => ({ version: 1, appliedOps: [] }),
    // NO persistConfig seam
  });
  const res = svc.proposeConfig([{ kind: "enable_capability", target: "runtime.governed" }]);
  const preview = svc.previewConfig(res.proposal!);
  const applied = svc.applyConfig(res.proposal!, preview.preview!);
  assert.equal(applied.ok, false);
  assert.equal(applied.code, "no_persistence");
});

// ---------------------------------------------------------------------------
// WC08-09 — a stale preview is refused (the version moved under it)
// ---------------------------------------------------------------------------
test("WC08-09 — a stale preview is refused at apply time (REV-G-001-83)", () => {
  const store = mutableStore(1);
  const svc = new WizardService({
    env: ENV,
    authorityCeiling: ceiling(),
    readConfigState: store.read,
    persistConfig: store.persist,
  });
  // First proposal + preview (expectedVersion 1).
  const res = svc.proposeConfig([{ kind: "enable_capability", target: "runtime.governed" }]);
  const stalePreview = svc.previewConfig(res.proposal!);
  // A SECOND apply moves the version (1 -> 2) underneath the first preview.
  const res2 = svc.proposeConfig([{ kind: "select_model", target: "llama3" }]);
  const applied2 = svc.applyConfig(res2.proposal!, svc.previewConfig(res2.proposal!).preview!);
  assert.equal(applied2.ok, true);
  // Applying the FIRST (now stale) preview is refused.
  const stale = svc.applyConfig(res.proposal!, stalePreview.preview!);
  assert.equal(stale.ok, false);
  assert.equal(stale.code, "preview_stale");
});

// ---------------------------------------------------------------------------
// WC08-10 — restart is decision-only when the seam is absent
// ---------------------------------------------------------------------------
test("WC08-10 — restart fails closed without a backend precondition observer; decision-only without a seam (REV-G-001-85 WC-BC08)", () => {
  // WC-BC08: WITHOUT a backend-derived precondition observer the restart
  // refuses (precondition_unavailable) — it never trusts client input.
  const svcNoObserver = new WizardService({ env: ENV });
  const resNoObserver = svcNoObserver.restart("model");
  assert.equal(resNoObserver.ok, false);
  assert.equal(resNoObserver.code, "precondition_unavailable");
  assert.equal(resNoObserver.strategy, "provider_reload");
  // WITH an observer but NO seam => decision-only (no_seam).
  const svc = new WizardService({ env: ENV, restartPreState: () => CLEAR_PRE });
  const res = svc.restart("model");
  assert.equal(res.ok, false);
  assert.equal(res.code, "no_seam");
  assert.equal(res.strategy, "provider_reload");
});

// ---------------------------------------------------------------------------
// WC08-11 — restart delegates to the seam; the OS is never restarted
// ---------------------------------------------------------------------------
test("WC08-11 — restart delegates to the seam; the OS is never automatic (REV-G-001-85 WC-BC08)", () => {
  let lastStrategy = "";
  const svc = new WizardService({
    env: ENV,
    restartPreState: () => CLEAR_PRE,
    restartSeam: (strategy) => {
      lastStrategy = strategy;
      return { ok: true };
    },
  });
  const res = svc.restart("constructor_config");
  assert.equal(res.ok, true);
  assert.equal(res.strategy, "gateway_restart");
  assert.equal(lastStrategy, "gateway_restart");
  // The operating system is NEVER restarted automatically (even with a seam).
  const os = svc.restart("operating_system");
  assert.equal(os.ok, false);
  assert.equal(os.code, "never_automatic");
});

// ---------------------------------------------------------------------------
// WC08-12 — render and capabilities are deterministic (side-effect-free)
// ---------------------------------------------------------------------------
test("WC08-12 — render and capabilities are deterministic (REV-G-001-83)", () => {
  const svc = new WizardService({ env: ENV });
  assert.equal(svc.render().step, svc.render().step);
  const ids1 = svc.getCapabilities().capabilities.map((c) => c.id);
  const ids2 = svc.getCapabilities().capabilities.map((c) => c.id);
  assert.deepEqual(ids1, ids2);
});
