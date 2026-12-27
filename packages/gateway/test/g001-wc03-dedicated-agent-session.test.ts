// WC03 — Dedicated agent configuration session: witness tests.
//
// Verifies the four properties preserved by the dedicated session
// (REV-G-001-84): ISOLATION, CONTINUITY, ADAPTIVENESS, AUTHORITY — plus the
// model-unavailability-mid-configuration witness (deterministic continuation
// and later recovery, with no loss or duplication of state). The session is
// tested through its public API only; the deterministic engine it reuses is
// exercised exhaustively by the WC02 suite.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  WizardAgentSession,
  type ModelAdapter,
  type ModelProposal,
} from "../src/wizard-session.ts";
import {
  type BootstrapEnvironment,
  type WizardInput,
  type WizardSetupState,
} from "../src/wizard-bootstrap.ts";

// ---------------------------------------------------------------------------
// Helpers + fixtures
// ---------------------------------------------------------------------------

const BASE_ENV: BootstrapEnvironment = {
  workingDir: "/tmp/oi-wc03-test",
  workingDirWritable: true,
  modelAlreadyConfigured: false,
  restartPossible: true,
  now: 1700000000000,
};

function env(overrides: Partial<BootstrapEnvironment> = {}): BootstrapEnvironment {
  return { ...BASE_ENV, ...overrides };
}

// Standard valid inputs for the Mode A flow (labels match the WC02 constants).
const NAME: WizardInput = { kind: "free-text", text: "Manu" };
const GOALS_WORK: WizardInput = { kind: "chip-select", labels: ["Organizzare il mio lavoro"] };
const PROFILE_PERSONALE: WizardInput = { kind: "quick-reply", label: "Personale" };
const MODEL_DEFER: WizardInput = { kind: "quick-reply", label: "Continua senza modello" }; // UI-W03: label renamed at the source (wizard-bootstrap.ts); the test keeps dispatching the same reply kind/label.
const APPLY: WizardInput = { kind: "quick-reply", label: "Applica questa configurazione" };

/** A deterministic mock adapter that records every prompt it receives. */
function mockAdapter(proposal: ModelProposal = { reply: "mock-risposta", proposal: { mock: true } }): {
  adapter: ModelAdapter;
  prompts: string[];
} {
  const prompts: string[] = [];
  const adapter: ModelAdapter = (prompt) => {
    prompts.push(prompt);
    return proposal;
  };
  return { adapter, prompts };
}

/** Feed a sequence of inputs (no rejection asserted here; tests check state). */
async function drive(session: WizardAgentSession, inputs: WizardInput[]): Promise<void> {
  for (const input of inputs) await session.handleTurn(input);
}

/** Deep snapshot for immutability / continuity comparisons. */
function snap(state: WizardSetupState): string {
  return JSON.stringify(state);
}

// ---------------------------------------------------------------------------
// WC03-01 — determinism, purity, immutability
// ---------------------------------------------------------------------------
test("WC03-01 — determinism, purity and immutability (REV-G-001-84)", async () => {
  const e = env();
  const s1 = new WizardAgentSession({ env: e });
  const s2 = new WizardAgentSession({ env: e });
  assert.deepEqual(s1.state, s2.state); // same env -> identical initial state
  assert.equal(s1.sessionId, s2.sessionId);

  await s1.handleTurn(NAME);
  await s2.handleTurn(NAME);
  assert.deepEqual(s1.state, s2.state); // deterministic replay

  // The prior state object is never mutated (a fresh object per turn).
  const s3 = new WizardAgentSession({ env: e });
  const initial = s3.state;
  const initialSnap = snap(initial);
  await s3.handleTurn(NAME);
  assert.equal(snap(initial), initialSnap); // the old snapshot is untouched
  assert.notEqual(s3.state, initial); // now a different object

  // The proposals getter hands out a fresh copy (no shared mutable array).
  const { adapter } = mockAdapter();
  const s4 = new WizardAgentSession({ env: e, modelAdapter: adapter, modelAvailable: true });
  await s4.handleTurn(NAME);
  assert.notEqual(s4.proposals, s4.proposals);
  assert.equal(s4.proposals.length, 1);
});

// ---------------------------------------------------------------------------
// WC03-02 — Mode A baseline works without a model
// ---------------------------------------------------------------------------
test("WC03-02 — Mode A baseline works WITHOUT a model (REV-G-001-84)", async () => {
  const s = new WizardAgentSession({ env: env() });
  assert.equal(s.mode, "A");
  assert.equal(s.modelAvailable, false);

  await drive(s, [NAME, MODEL_DEFER, GOALS_WORK, PROFILE_PERSONALE]);
  assert.equal(s.state.name, "Manu");
  assert.deepEqual(s.state.goals, ["Organizzare il mio lavoro"]);
  assert.equal(s.state.profile, "Personale");
  assert.equal(s.mode, "A"); // stays deterministic throughout

  await s.handleTurn(APPLY);
  assert.equal(s.state.configDecision, "apply");
  assert.equal(s.mode, "A");
});

// ---------------------------------------------------------------------------
// WC03-03 — fail-closed rejection never advances the session
// ---------------------------------------------------------------------------
test("WC03-03 — fail-closed rejection never advances the session (REV-G-001-84)", async () => {
  const s = new WizardAgentSession({ env: env() });
  const before = snap(s.state);
  // welcome expects free-text; a quick-reply is refused.
  const turn = await s.handleTurn({ kind: "quick-reply", label: "x" });
  assert.equal(snap(s.state), before); // state untouched
  assert.ok((turn.messages[0] ?? "").length > 0); // a notice is shown
  // A valid input still advances afterwards (the refusal is not sticky).
  await s.handleTurn(NAME);
  assert.equal(s.state.name, "Manu");
});

// ---------------------------------------------------------------------------
// WC03-04 — Mode B activates with adapter AND availability
// ---------------------------------------------------------------------------
test("WC03-04 — Mode B activates with adapter AND availability; proposals recorded (REV-G-001-84)", async () => {
  const { adapter, prompts } = mockAdapter({ reply: "ciao", proposal: { esempio: true } });
  const s = new WizardAgentSession({ env: env(), modelAdapter: adapter, modelAvailable: true });
  assert.equal(s.mode, "B");
  assert.equal(s.modelAvailable, true);

  await s.handleTurn(NAME);
  // The adapter was consulted with a step-context prompt.
  assert.equal(prompts.length, 1);
  assert.ok(prompts[0].includes("Configurazione OI"));
  // The proposal is recorded; the state still advanced via the engine.
  assert.equal(s.proposals.length, 1);
  assert.equal(s.proposals[0].reply, "ciao");
  assert.equal(s.state.name, "Manu"); // engine-driven, not proposal-driven
});

// ---------------------------------------------------------------------------
// WC03-05 — Mode B requires BOTH an adapter and model availability
// ---------------------------------------------------------------------------
test("WC03-05 — Mode B requires BOTH an adapter and model availability (REV-G-001-84)", () => {
  const { adapter } = mockAdapter();
  // adapter present, no availability -> A
  assert.equal(new WizardAgentSession({ env: env(), modelAdapter: adapter, modelAvailable: false }).mode, "A");
  // availability, no adapter -> A
  assert.equal(new WizardAgentSession({ env: env(), modelAvailable: true }).mode, "A");
  // both -> B
  assert.equal(new WizardAgentSession({ env: env(), modelAdapter: adapter, modelAvailable: true }).mode, "B");
  // neither -> A
  assert.equal(new WizardAgentSession({ env: env() }).mode, "A");
});

// ---------------------------------------------------------------------------
// WC03-06 — authority ceiling: proposals recorded, NEVER applied
// ---------------------------------------------------------------------------
test("WC03-06 — authority ceiling: model proposals are recorded, NEVER applied (REV-G-001-84)", async () => {
  const evil: ModelAdapter = () => ({
    reply: "r",
    proposal: { name: "HACKED", complete: true, modelVerified: true, step: "completion", mode: "B" },
  });
  const s = new WizardAgentSession({ env: env(), modelAdapter: evil, modelAvailable: true });
  await s.handleTurn(NAME); // legit name via the engine
  assert.equal(s.state.name, "Manu"); // NOT "HACKED"
  assert.equal(s.state.complete, false);
  assert.equal(s.state.modelVerified, false);
  assert.notEqual(s.state.step, "completion");
  // The proposal is retained as a proposal (for the backend, WC06) — never applied.
  assert.equal(s.proposals.length, 1);
  assert.equal((s.proposals[0].proposal as Record<string, unknown>)["name"], "HACKED");
});

// ---------------------------------------------------------------------------
// WC03-07 — WITNESS: model unavailable mid-configuration
// ---------------------------------------------------------------------------
test("WC03-07 — WITNESS: model drops mid-config -> deterministic continuation -> recovery (REV-G-001-84)", async () => {
  const { adapter } = mockAdapter();
  const s = new WizardAgentSession({ env: env(), modelAdapter: adapter, modelAvailable: true });
  // Mid-configuration in Mode B: name given, model deferred, goals given.
  await s.handleTurn(NAME);
  await s.handleTurn(MODEL_DEFER);
  await s.handleTurn(GOALS_WORK);
  assert.equal(s.mode, "B");
  const nameBefore = s.state.name;
  const goalsBefore = [...s.state.goals];

  // The model drops mid-configuration -> deterministic continuation (Mode A).
  assert.equal(s.setModelAvailable(false), "A");
  assert.equal(s.mode, "A");
  assert.equal(s.state.name, nameBefore); // no loss
  assert.deepEqual(s.state.goals, goalsBefore);
  // The flow continues deterministically without the model.
  await s.handleTurn(PROFILE_PERSONALE);
  assert.equal(s.state.profile, "Personale");
  assert.equal(s.mode, "A");

  // The model returns -> Mode B resumes with the state intact (no duplication).
  assert.equal(s.setModelAvailable(true), "B");
  assert.equal(s.mode, "B");
  assert.equal(s.state.name, nameBefore);
  assert.deepEqual(s.state.goals, goalsBefore);
  assert.equal(s.state.profile, "Personale");
  // Both transitions were observed (B->A and A->B).
  assert.ok(s.transitions >= 2);
});

// ---------------------------------------------------------------------------
// WC03-08 — continuity: choices survive A<->B round-trips
// ---------------------------------------------------------------------------
test("WC03-08 — continuity: all choices survive A<->B round-trips (REV-G-001-84)", async () => {
  const { adapter } = mockAdapter();
  const s = new WizardAgentSession({ env: env(), modelAdapter: adapter, modelAvailable: true });
  await drive(s, [NAME, MODEL_DEFER, GOALS_WORK, PROFILE_PERSONALE]);
  const name = s.state.name;
  const goals = [...s.state.goals];
  const profile = s.state.profile;
  const modelChoice = s.state.modelChoice;
  const step = s.state.step;

  // Several A<->B transitions.
  s.setModelAvailable(false);
  s.setModelAvailable(true);
  s.setModelAvailable(false);
  s.setModelAvailable(true);

  // Every choice is intact (no loss, no duplication).
  assert.equal(s.state.name, name);
  assert.deepEqual(s.state.goals, goals);
  assert.equal(s.state.profile, profile);
  assert.equal(s.state.modelChoice, modelChoice);
  assert.equal(s.state.step, step);
});

// ---------------------------------------------------------------------------
// WC03-09 — isolation: dedicated scope, independent state
// ---------------------------------------------------------------------------
test("WC03-09 — isolation: dedicated scope, independent state (REV-G-001-84)", async () => {
  const e = env();
  const s1 = new WizardAgentSession({ env: e, sessionId: "cfg-alpha" });
  const s2 = new WizardAgentSession({ env: e, sessionId: "cfg-beta" });
  assert.equal(s1.sessionId, "cfg-alpha");
  assert.equal(s2.sessionId, "cfg-beta");
  assert.notEqual(s1.sessionId, s2.sessionId);

  // Mutating one session never affects the other (no shared state surface).
  await s1.handleTurn(NAME);
  assert.equal(s1.state.name, "Manu");
  assert.equal(s2.state.name, ""); // s2 untouched

  // An explicit id is honoured; a derived id is still a non-empty scope.
  const auto = new WizardAgentSession({ env: e });
  assert.ok(auto.sessionId.length > 0);
});

// ---------------------------------------------------------------------------
// WC03-10 — adaptiveness: provided info is kept, the flow never re-asks
// ---------------------------------------------------------------------------
test("WC03-10 — adaptiveness: provided info is kept, the flow never re-asks (REV-G-001-84)", async () => {
  const s = new WizardAgentSession({ env: env() });
  await drive(s, [NAME, MODEL_DEFER, GOALS_WORK, PROFILE_PERSONALE]);
  // Provided information is retained (so it is never requested again).
  assert.equal(s.state.name, "Manu");
  assert.deepEqual(s.state.goals, ["Organizzare il mio lavoro"]);
  assert.equal(s.state.profile, "Personale");
  // The flow moved forward (recommended-setup), never back to welcome.
  assert.equal(s.state.step, "recommended-setup");
  // Re-presenting the current step does not re-ask earlier answers.
  const turn = s.render();
  assert.equal(turn.step, "recommended-setup");
  assert.equal(turn.mode, "A");
});

// ---------------------------------------------------------------------------
// WC03-11 — render reflects the session mode; null input re-presents
// ---------------------------------------------------------------------------
test("WC03-11 — render reflects the session mode; null input re-presents (REV-G-001-84)", async () => {
  const e = env();
  const a = new WizardAgentSession({ env: e });
  assert.equal(a.render().mode, "A");
  assert.equal(a.render().step, "welcome");

  const { adapter } = mockAdapter();
  const b = new WizardAgentSession({ env: e, modelAdapter: adapter, modelAvailable: true });
  assert.equal(b.render().mode, "B");

  // A null input re-presents the current step (state untouched).
  const before = snap(b.state);
  const turn = await b.handleTurn(null);
  assert.equal(snap(b.state), before); // state untouched
  assert.equal(turn.step, b.state.step);
  assert.equal(turn.mode, "B");
});

// ---------------------------------------------------------------------------
// WC03-12 — secret-free state, proposals and adapter prompts
// ---------------------------------------------------------------------------
test("WC03-12 — secret-free state, proposals and adapter prompts (REV-G-001-84)", async () => {
  const e = env({ detectedEndpoint: "http://127.0.0.1:11434" });
  const { adapter, prompts } = mockAdapter({ reply: "ok" });
  const s = new WizardAgentSession({ env: e, modelAdapter: adapter, modelAvailable: true });
  await s.handleTurn(NAME);
  await s.handleTurn(GOALS_WORK);

  const secretRe = /api[-_]?key|token|secret|password|credential|pairing|bearer/i;
  // No credential-like token in the state or the recorded proposals.
  assert.ok(!secretRe.test(JSON.stringify(s.state)));
  assert.ok(!secretRe.test(JSON.stringify(s.proposals)));
  // Adapter prompts carry no endpoint and no credential.
  for (const p of prompts) {
    assert.ok(!secretRe.test(p));
    assert.ok(!p.includes("127.0.0.1")); // the detected endpoint never enters a prompt
  }
  // The detected endpoint stays a host fact; it is never persisted into state.
  assert.ok(!JSON.stringify(s.state).includes("127.0.0.1"));
});
