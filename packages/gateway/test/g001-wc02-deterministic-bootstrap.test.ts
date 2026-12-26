// WC02 — DETERMINISTIC BOOTSTRAP ENGINE witnesses (ALPHA-WC02, REV-G-001-81).
// Verifies the Mode A (no-LLM) bootstrap: determinism/purity/immutability,
// first launch WITHOUT a model, fail-closed rejection at every step,
// resumability with fail-closed restore, the deterministic goal->feature
// mapping, model-path endpoint recording (never verified here), guided help,
// the modify loop, reserved-seam stops (no faked progress), the configuration
// authority ceiling (records intent, never applies), secret-freedom, and that
// a profile changes guidance only — never privileges (REV-G-001-81 §2/§3).
//
// Node --experimental-strip-types: NO enums / NO namespaces / NO constructor
// parameter properties.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createWizardSession,
  advanceWizard,
  renderStep,
  serializeWizard,
  restoreWizard,
  recommendedFeaturesFor,
  isValidEndpoint,
  isModelPathChoice,
  WIZARD_BOOTSTRAP_VERSION,
  GOAL_OPTIONS,
  PROFILE_OPTIONS,
  MODEL_CONNECT_OPTIONS,
  MODEL_DEFER_CHOICE,
  MODEL_HELP_CHOICE,
  MODEL_LOCAL_CHOICE,
  MODEL_CLOUD_CHOICE,
  MODEL_SERVER_CHOICE,
  MODEL_GUIDED_LOCAL_CHOICE,
} from "../src/wizard-bootstrap.ts";
import type {
  BootstrapEnvironment,
  WizardSetupState,
  WizardInput,
} from "../src/wizard-bootstrap.ts";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function env(overrides: Partial<BootstrapEnvironment> = {}): BootstrapEnvironment {
  return {
    workingDir: "/tmp/oi-wc02-witness",
    workingDirWritable: true,
    modelAlreadyConfigured: false,
    restartPossible: false,
    now: 1000,
    ...overrides,
  };
}

/** Advance through inputs; every step MUST be accepted (happy path). */
function drive(state: WizardSetupState, inputs: WizardInput[], e: BootstrapEnvironment): WizardSetupState {
  let s = state;
  for (const input of inputs) {
    const r = advanceWizard(s, input, e);
    assert.equal(r.rejected, false, `unexpected rejection at step ${s.step}: ${r.turn.messages[0]}`);
    s = r.state;
  }
  return s;
}

const NAME: WizardInput = { kind: "free-text", text: "Manu" };
const GOALS_WORK: WizardInput = { kind: "chip-select", labels: ["Organizzare il mio lavoro", "Ricordarmi attività e scadenze"] };
const PROFILE_PERSONALE: WizardInput = { kind: "quick-reply", label: "Personale" };
const DEFER: WizardInput = { kind: "quick-reply", label: MODEL_DEFER_CHOICE };
const APPLY: WizardInput = { kind: "quick-reply", label: "Applica questa configurazione" };

/** Drive welcome -> model-connect (the model is chosen right after the name). */
function toModelConnect(e: BootstrapEnvironment): WizardSetupState {
  return drive(createWizardSession(e), [NAME], e);
}

/** Drive the no-model (defer) path through goals+profile to recommended-setup. */
function toRecommendedSetup(e: BootstrapEnvironment): WizardSetupState {
  return drive(createWizardSession(e), [NAME, DEFER, GOALS_WORK, PROFILE_PERSONALE], e);
}

// ---------------------------------------------------------------------------
// WC02-01 — determinism, purity, immutability
// ---------------------------------------------------------------------------
test("WC02-01 — determinism, purity and immutability (REV-G-001-81 §2)", () => {
  const e = env();
  const a = createWizardSession(e);
  const b = createWizardSession(e);
  assert.deepEqual(a, b); // same env -> identical initial state

  const input: WizardInput = { kind: "free-text", text: "Manu" };
  const r1 = advanceWizard(a, input, e);
  const r2 = advanceWizard(b, input, e);
  assert.deepEqual(r1.state, r2.state); // same state+input -> identical result
  assert.deepEqual(r1.turn, r2.turn);
  assert.equal(r1.rejected, r2.rejected);

  // Immutability: the input state is never mutated.
  const snapshot = JSON.parse(JSON.stringify(a));
  advanceWizard(a, input, e);
  assert.deepEqual(a, snapshot);

  // A null input only (re)presents; the state is untouched.
  const rep = advanceWizard(a, null, e);
  assert.equal(rep.rejected, false);
  assert.deepEqual(rep.state, a);
  assert.equal(rep.turn.step, "welcome");
});

// ---------------------------------------------------------------------------
// WC02-02 — first launch WITHOUT a model (the headline Mode A witness)
// ---------------------------------------------------------------------------
test("WC02-02 — first launch WITHOUT a model reaches a governed end state (REV-G-001-81 §2 Mode A)", () => {
  const e = env({ modelAlreadyConfigured: false });
  let s = createWizardSession(e);
  assert.equal(s.mode, "A");
  assert.equal(s.step, "welcome");

  s = drive(s, [NAME], e);
  assert.equal(s.step, "model-connect");

  // The model is chosen RIGHT AFTER the name (REV-G-001-85). Defer: no model.
  // Mode stays A; a model is NEVER assumed verified.
  s = drive(s, [DEFER], e);
  assert.equal(s.step, "goals");
  assert.equal(s.mode, "A");
  assert.equal(s.modelVerified, false);
  assert.equal(s.modelChoice, MODEL_DEFER_CHOICE);

  s = drive(s, [GOALS_WORK], e);
  assert.equal(s.step, "profile");
  s = drive(s, [PROFILE_PERSONALE], e);
  assert.equal(s.step, "recommended-setup");
  assert.equal(s.mode, "A");
  assert.equal(s.modelVerified, false);
  assert.equal(s.modelChoice, MODEL_DEFER_CHOICE);

  const t = renderStep(s, e);
  assert.ok(t.suggestions.length > 0 && t.suggestions.length <= 4);
  assert.equal(t.expect, "quick-reply");
  assert.equal(t.quickReplies.length, 3);

  // Apply -> records intent + done. This module NEVER applies.
  const r = advanceWizard(s, APPLY, e);
  assert.equal(r.rejected, false);
  assert.equal(r.state.configDecision, "apply");
  assert.equal(r.state.complete, true);
  assert.equal(r.state.modelVerified, false);
  assert.equal(r.turn.done, true);
});

// ---------------------------------------------------------------------------
// WC02-03 — fail-closed rejection never advances the machine
// ---------------------------------------------------------------------------
test("WC02-03 — fail-closed rejection never advances the machine (REV-G-001-81 §2)", () => {
  const e = env();

  // welcome expects free-text; a quick-reply is refused.
  let s = createWizardSession(e);
  let snap = JSON.parse(JSON.stringify(s));
  let r = advanceWizard(s, { kind: "quick-reply", label: "x" }, e);
  assert.equal(r.rejected, true);
  assert.deepEqual(r.state, snap);
  assert.ok((r.turn.messages[0] ?? "").length > 0);

  // model-connect refuses an unknown option (right after the name).
  s = toModelConnect(e);
  snap = JSON.parse(JSON.stringify(s));
  r = advanceWizard(s, { kind: "quick-reply", label: "OpzioneInventata" }, e);
  assert.equal(r.rejected, true);
  assert.deepEqual(r.state, snap);

  // goals expects chips/free-text; a quick-reply is refused.
  s = drive(createWizardSession(e), [NAME, DEFER], e);
  snap = JSON.parse(JSON.stringify(s));
  r = advanceWizard(s, { kind: "quick-reply", label: "x" }, e);
  assert.equal(r.rejected, true);
  assert.deepEqual(r.state, snap);

  // profile refuses an unknown label.
  s = drive(createWizardSession(e), [NAME, DEFER, GOALS_WORK], e);
  snap = JSON.parse(JSON.stringify(s));
  r = advanceWizard(s, { kind: "quick-reply", label: "ProfiloInventato" }, e);
  assert.equal(r.rejected, true);
  assert.deepEqual(r.state, snap);

  // recommended-setup expects a quick-reply; stray free-text is refused.
  s = toRecommendedSetup(e);
  snap = JSON.parse(JSON.stringify(s));
  r = advanceWizard(s, { kind: "free-text", text: "ciao" }, e);
  assert.equal(r.rejected, true);
  assert.deepEqual(r.state, snap);
});

// ---------------------------------------------------------------------------
// WC02-04 — resumability round-trip; restore is fail-closed
// ---------------------------------------------------------------------------
test("WC02-04 — resumability round-trips; restore is fail-closed (REV-G-001-81 §2)", () => {
  const e = env();
  const s = toRecommendedSetup(e);
  const ser = serializeWizard(s);
  const restored = restoreWizard(ser);
  assert.ok(restored !== null);
  assert.deepEqual(restored, s);

  // Continue after restore: apply works on the restored state.
  const r = advanceWizard(restored as WizardSetupState, APPLY, e);
  assert.equal(r.rejected, false);
  assert.equal(r.state.complete, true);

  // Fail-closed restore: corrupt / empty / unknown version / non-object / missing field -> null.
  assert.equal(restoreWizard("{corrupt"), null);
  assert.equal(restoreWizard(""), null);
  assert.equal(restoreWizard(JSON.stringify({ ...s, version: WIZARD_BOOTSTRAP_VERSION + 1 })), null);
  assert.equal(restoreWizard("[]"), null);
  assert.equal(restoreWizard("123"), null);
  assert.equal(restoreWizard("null"), null);
  const broken = JSON.parse(JSON.stringify(s));
  delete broken.step;
  assert.equal(restoreWizard(JSON.stringify(broken)), null);
});

// ---------------------------------------------------------------------------
// WC02-05 — deterministic goal->feature mapping (never invented)
// ---------------------------------------------------------------------------
test("WC02-05 — deterministic goal->feature mapping (REV-G-001-81 §4)", () => {
  let f = recommendedFeaturesFor(["Organizzare il mio lavoro", "Ricordarmi attività e scadenze"]);
  let titles = f.map((x) => x.title);
  assert.ok(titles.includes("Progetti e attività"));
  assert.ok(titles.includes("Memoria"));

  f = recommendedFeaturesFor(["Aiutarmi a programmare"]);
  assert.ok(f.map((x) => x.title).includes("Supporto alla programmazione"));

  // Empty / unmatched -> safe baseline (never empty).
  assert.ok(recommendedFeaturesFor([]).length >= 1);
  assert.ok(recommendedFeaturesFor(["zzz nonsense qqq"]).length >= 1);

  // Bounded to 4 even with every goal selected.
  assert.ok(recommendedFeaturesFor(GOAL_OPTIONS).length <= 4);

  // Deterministic + unique ids.
  assert.deepEqual(
    recommendedFeaturesFor(["Collaborare con altre persone"]),
    recommendedFeaturesFor(["Collaborare con altre persone"]),
  );
  const ids = recommendedFeaturesFor(GOAL_OPTIONS).map((x) => x.id);
  assert.equal(new Set(ids).size, ids.length);
});

// ---------------------------------------------------------------------------
// WC02-06 — model path records the endpoint but NEVER verifies it here
// ---------------------------------------------------------------------------
test("WC02-06 — model path records the endpoint but NEVER verifies it here (REV-G-001-81 §2/§4)", () => {
  const e = env();
  let s = toModelConnect(e);

  // Concrete path -> endpoint sub-step (still model-connect).
  let r = advanceWizard(s, { kind: "quick-reply", label: MODEL_LOCAL_CHOICE }, e);
  assert.equal(r.rejected, false);
  assert.equal(r.state.modelChoice, MODEL_LOCAL_CHOICE);
  assert.equal(r.state.step, "model-connect");

  // Invalid endpoint refused (state untouched).
  let snap = JSON.parse(JSON.stringify(r.state));
  r = advanceWizard(r.state, { kind: "free-text", text: "not-a-url" }, e);
  assert.equal(r.rejected, true);
  assert.deepEqual(r.state, snap);

  // Valid endpoint -> recorded, advance, NEVER verified (verification is WC04).
  r = advanceWizard(r.state, { kind: "free-text", text: "http://127.0.0.1:11434" }, e);
  assert.equal(r.rejected, false);
  assert.equal(r.state.modelEndpoint, "http://127.0.0.1:11434");
  assert.equal(r.state.step, "recommended-setup");
  assert.equal(r.state.modelVerified, false);
  assert.equal(r.state.mode, "A");

  assert.equal(isValidEndpoint("http://127.0.0.1:11434"), true);
  assert.equal(isValidEndpoint("https://example.com/v1"), true);
  assert.equal(isValidEndpoint("ftp://x"), false);
  assert.equal(isValidEndpoint("not a url"), false);
  assert.equal(isValidEndpoint(""), false);

  assert.equal(isModelPathChoice(MODEL_LOCAL_CHOICE), true);
  assert.equal(isModelPathChoice(MODEL_SERVER_CHOICE), true);
  assert.equal(isModelPathChoice(MODEL_CLOUD_CHOICE), true);
  assert.equal(isModelPathChoice(MODEL_DEFER_CHOICE), false);
  assert.equal(isModelPathChoice(MODEL_HELP_CHOICE), false);
});

// ---------------------------------------------------------------------------
// WC02-07 — guided help; the install stays a proposal
// ---------------------------------------------------------------------------
test("WC02-07 — guided help offers concrete paths; install stays a proposal (REV-G-001-81 §2)", () => {
  const e = env();
  let s = toModelConnect(e);

  // "Non lo so, aiutami" -> guided sub-step (still model-connect).
  let r = advanceWizard(s, { kind: "quick-reply", label: MODEL_HELP_CHOICE }, e);
  assert.equal(r.rejected, false);
  assert.equal(r.state.modelChoice, MODEL_HELP_CHOICE);
  assert.equal(r.state.step, "model-connect");
  assert.equal(r.turn.quickReplies.length, 3);

  // Guided local install -> recorded as a proposal; NEVER verified here.
  r = advanceWizard(r.state, { kind: "quick-reply", label: "Guidami tu: installa un modello consigliato" }, e);
  assert.equal(r.rejected, false);
  assert.equal(r.state.modelChoice, MODEL_GUIDED_LOCAL_CHOICE);
  assert.equal(r.state.model, "modello-consigliato");
  assert.equal(r.state.step, "recommended-setup");
  assert.equal(r.state.modelVerified, false);
  assert.equal(r.state.mode, "A");

  // From guided help, choosing cloud -> endpoint sub-step.
  s = toModelConnect(e);
  s = advanceWizard(s, { kind: "quick-reply", label: MODEL_HELP_CHOICE }, e).state;
  r = advanceWizard(s, { kind: "quick-reply", label: MODEL_CLOUD_CHOICE }, e);
  assert.equal(r.rejected, false);
  assert.equal(r.state.modelChoice, MODEL_CLOUD_CHOICE);
  assert.equal(r.state.step, "model-connect");
});

// ---------------------------------------------------------------------------
// WC02-08 — the modify loop records a note and re-proposes
// ---------------------------------------------------------------------------
test("WC02-08 — the modify loop records a free-text note and re-proposes (REV-G-001-81 §2)", () => {
  const e = env();
  let s = toRecommendedSetup(e);

  // "Voglio modificarla" -> modify prompt (free-text expected).
  let r = advanceWizard(s, { kind: "quick-reply", label: "Voglio modificarla" }, e);
  assert.equal(r.rejected, false);
  assert.equal(r.state.configDecision, "modify");
  assert.equal(r.turn.expect, "free-text");

  // An empty note at the modify prompt is refused (state untouched).
  const snap = JSON.parse(JSON.stringify(r.state));
  r = advanceWizard(r.state, { kind: "free-text", text: "   " }, e);
  assert.equal(r.rejected, true);
  assert.deepEqual(r.state, snap);

  // A valid note -> recorded, decision reset, re-proposed with suggestions.
  r = advanceWizard(r.state, { kind: "free-text", text: "aggiungi anche la memoria" }, e);
  assert.equal(r.rejected, false);
  assert.deepEqual(r.state.modificationNotes, ["aggiungi anche la memoria"]);
  assert.equal(r.state.configDecision, "");
  assert.ok(r.turn.suggestions.length > 0);
});

// ---------------------------------------------------------------------------
// WC02-09 — reserved seams stop with a reason; no faked progress
// ---------------------------------------------------------------------------
test("WC02-09 — reserved seams stop with a reason; no faked progress (REV-G-001-81 §2)", () => {
  const e = env();

  // permissions-preview seam (completed by WC06).
  let seam: WizardSetupState = { ...createWizardSession(e), step: "permissions-preview" };
  let t = renderStep(seam, e);
  assert.equal(t.done, true);
  assert.ok((t.stopReason ?? "").length > 0);
  assert.equal(t.expect, "none");
  let r = advanceWizard(seam, { kind: "quick-reply", label: "x" }, e);
  assert.equal(r.state.step, "permissions-preview");
  assert.deepEqual(r.state, seam);

  // completion seam (completed by WC07).
  seam = { ...createWizardSession(e), step: "completion" };
  t = renderStep(seam, e);
  assert.equal(t.done, true);
  assert.ok((t.stopReason ?? "").length > 0);
  r = advanceWizard(seam, { kind: "free-text", text: "x" }, e);
  assert.equal(r.state.step, "completion");
  assert.deepEqual(r.state, seam);
});

// ---------------------------------------------------------------------------
// WC02-10 — configuration authority ceiling: records intent, never acts
// ---------------------------------------------------------------------------
test("WC02-10 — configuration authority ceiling: records intent, never applies or elevates (REV-G-001-81)", () => {
  const e = env();
  const s = toRecommendedSetup(e);
  const r = advanceWizard(s, APPLY, e);

  // "Apply" is recorded as a DECISION + a bootstrap-complete flag — NOT as an
  // applied change. The governed apply (consent/persistence/revocation) is WC06.
  assert.equal(r.state.configDecision, "apply");
  assert.equal(r.state.complete, true);

  // The state carries NO privileged side-effect surface (no applied/granted/
  // elevated/admin/owner/permission/role fields). The engine proposes, never acts.
  const keys = Object.keys(r.state);
  assert.ok(!keys.some((k) => /^(applied|granted|elevated|admin|owner|permissions?|roles?)$/i.test(k)));

  // The completion turn is an honest, non-empty note (not a fake "done").
  assert.ok(r.turn.messages.join(" ").length > 0);
  assert.equal(r.turn.done, true);
});

// ---------------------------------------------------------------------------
// WC02-11 — secret-free state and environment
// ---------------------------------------------------------------------------
test("WC02-11 — secret-free state and environment (REV-G-001-81 §2)", () => {
  const e = env({ detectedEndpoint: "http://127.0.0.1:11434" });
  // Drive the model path so an endpoint is recorded, then complete.
  let s = toModelConnect(e);
  s = advanceWizard(s, { kind: "quick-reply", label: MODEL_LOCAL_CHOICE }, e).state;
  s = advanceWizard(s, { kind: "free-text", text: "http://127.0.0.1:11434" }, e).state;
  s = advanceWizard(s, APPLY, e).state;

  // No credential-like token anywhere in the serialized state.
  const ser = serializeWizard(s);
  assert.ok(!/api[-_]?key|token|secret|password|credential|pairing|bearer/i.test(ser));

  // The environment carries capability facts only (no secret fields).
  const envKeys = Object.keys(e);
  assert.ok(!envKeys.some((k) => /key|token|secret|password|credential/i.test(k)));

  // The recorded endpoint is a URL stored as-is (never a credential).
  assert.equal(s.modelEndpoint, "http://127.0.0.1:11434");
});

// ---------------------------------------------------------------------------
// WC02-12 — a profile changes guidance only, NEVER privileges
// ---------------------------------------------------------------------------
test("WC02-12 — a profile changes guidance only, NEVER privileges (REV-G-001-81 §3)", () => {
  const e = env();
  const goals = ["Organizzare il mio lavoro"];
  function suggestionsFor(profile: string): string[] {
    const s = drive(createWizardSession(e), [
      NAME,
      DEFER,
      { kind: "chip-select", labels: goals },
      { kind: "quick-reply", label: profile },
    ], e);
    return renderStep(s, e).suggestions.map((x) => x.title);
  }
  // Same goals + different profiles -> identical deterministic suggestions.
  const personale = suggestionsFor("Personale");
  assert.deepEqual(personale, suggestionsFor("Professionale e aziendale"));
  assert.deepEqual(personale, suggestionsFor("Non sono sicuro"));
  assert.ok(personale.length > 0);

  // Every declared profile is accepted (never a dead end), incl. the unsure one.
  assert.equal(PROFILE_OPTIONS.length, 4);
  assert.ok(PROFILE_OPTIONS.includes("Non sono sicuro"));

  // The no-model escape hatches are always offered at model-connect.
  const labels = MODEL_CONNECT_OPTIONS.map((o) => o.label);
  assert.ok(labels.includes(MODEL_DEFER_CHOICE));
  assert.ok(labels.includes(MODEL_HELP_CHOICE));
});
