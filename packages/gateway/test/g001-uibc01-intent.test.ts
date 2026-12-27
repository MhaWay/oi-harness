// g001-uibc01-intent — UI-BC01 (REV-G-001-94 §2) witness: conversational
// intents are distinguished deterministically; an informational or
// clarification turn leaves the onboarding state UNCHANGED (free text never
// mutates state by itself); naming forms set the name explicitly; a
// change-of-choice request opens the model configuration contextually.
// UI-BC02 (§3): the completion rows derive from the capability registry and
// the consumed runtime state — never from restart acceptance alone.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  advanceWizard,
  createWizardSession,
  renderStep,
  classifyIntent,
  extractName,
  completionProjection,
  completionSummary,
  type BootstrapEnvironment,
  type WizardInput,
} from "../src/wizard-bootstrap.ts";

type StateShape = {
  version: number; step: string; mode: string; name: string; goals: string[]; profile: string;
  modelChoice: string; modelEndpoint: string; model: string; modelVerified: boolean;
  configDecision: "" | "apply" | "modify" | "later"; modificationNotes: string[];
  completedSteps: string[]; complete: boolean; startedAt: number; updatedAt: number;
};
function mkState(overrides: Partial<StateShape> = {}): StateShape {
  return {
    version: 1, step: "welcome", mode: "A", name: "", goals: [], profile: "",
    modelChoice: "", modelEndpoint: "", model: "", modelVerified: false,
    configDecision: "", modificationNotes: [], completedSteps: [], complete: false,
    startedAt: 1000, updatedAt: 1000, ...overrides,
  };
}

function env(overrides: Partial<BootstrapEnvironment> = {}): BootstrapEnvironment {
  return {
    workingDir: "/tmp/oi-uibc01-witness",
    workingDirWritable: true,
    modelAlreadyConfigured: false,
    restartPossible: true,
    now: 1000,
    ...overrides,
  };
}
const FREE = (text: string): WizardInput => ({ kind: "free-text", text });
const createWizardSessionForTest = (e: BootstrapEnvironment) => createWizardSession(e);
const renderStepForTest = (st: unknown, e: BootstrapEnvironment) => renderStep(st as never, e);

test("UI-BC01-W1 «Quali autorizzazioni ho concesso?» => name unchanged, state unchanged", () => {
  const st = mkState({ name: "Manu" });
  const r = advanceWizard(st as never, FREE("Quali autorizzazioni ho concesso?"), env());
  assert.equal(r.turn.intent, "informational");
  assert.equal(r.turn.stateUnchanged, true);
  assert.equal(r.turn.step, "welcome", "no automatic advance");
  assert.equal((r.state as { name: string }).name, "Manu", "name unchanged");
});

test("UI-BC01-W2 «Perché mi chiedi il nome?» => no automatic advance", () => {
  const r = advanceWizard(mkState() as never, FREE("Perché mi chiedi il nome?"), env());
  assert.equal(r.turn.intent, "informational");
  assert.equal(r.turn.stateUnchanged, true);
  assert.equal(r.turn.step, "welcome");
});

test("UI-BC01-W3 «Come funziona la memoria?» => no activation, state unchanged", () => {
  const r = advanceWizard(mkState() as never, FREE("Come funziona la memoria?"), env());
  assert.equal(r.turn.intent, "informational");
  assert.equal(r.turn.stateUnchanged, true);
  assert.equal(r.turn.step, "welcome");
});

test("UI-BC01-W4 «Mi chiamo Emanuele» => name Emanuele", () => {
  const r = advanceWizard(mkState() as never, FREE("Mi chiamo Emanuele"), env());
  assert.equal(r.turn.intent, "name-setup");
  assert.equal((r.state as { name: string }).name, "Emanuele");
});

test("UI-BC01-W5 «Preferisco che tu mi chiami Manu» => name Manu", () => {
  const r = advanceWizard(mkState() as never, FREE("Preferisco che tu mi chiami Manu"), env());
  assert.equal((r.state as { name: string }).name, "Manu");
});

test("UI-BC01-W6 «Vorrei cambiare modello» => contextual model configuration", () => {
  const r = advanceWizard(mkState({ name: "Manu", completedSteps: ["welcome"] }) as never, FREE("Vorrei cambiare modello"), env());
  assert.equal(r.turn.intent, "config-request");
  assert.equal(r.turn.step, "model-connect", "model configuration opened contextually");
});

test("UI-BC01 classifier morphology is general (not witness sentences)", () => {
  assert.equal(classifyIntent("Qual è la differenza tra un modello locale e uno cloud?"), "informational");
  assert.equal(classifyIntent("Il mio computer è abbastanza potente?"), "informational");
  assert.equal(classifyIntent("Cosa puoi fare per me come sviluppatore?"), "informational");
  assert.equal(classifyIntent("Preferisco non utilizzare la memoria. Possiamo continuare?"), "informational");
  assert.equal(classifyIntent("Ciao Manu"), "answer");
  assert.equal(classifyIntent("Personale"), "answer");
  assert.equal(extractName("il mio nome è Giulia"), "Giulia");
});

test("UI-BC02 completion rows derive from real state, not restart acceptance", () => {
  const rows = completionProjection({
    modelSelected: true,
    serverReachable: true,
    inferenceVerified: null,
    capabilities: [{ id: "notes", suggested: true, verified: false }],
    workingDirAuthorized: true,
  });
  const byKey = Object.fromEntries(rows.map((r) => [r.key, r]));
  assert.equal(byKey.model?.userText, "Modello configurato");
  assert.equal(byKey.server?.userText, "Server raggiungibile");
  assert.equal(byKey.inference?.satisfied, false, "inference UNTESTED must not read as operational");
  assert.equal(byKey["cap:notes"]?.userText, "Consigliata, da configurare");
  assert.equal(byKey.workdir?.userText, "Cartella autorizzata");
  const sum = completionSummary(rows);
  assert.equal(sum.ready, false, "no «Tutto pronto!» while inference is untested");
  assert.match(sum.headline, /quasi completa/);
  const ready = completionProjection({
    modelSelected: true, serverReachable: true, inferenceVerified: true,
    capabilities: [{ id: "notes", suggested: true, verified: true }],
    workingDirAuthorized: true,
  });
  assert.equal(completionSummary(ready).ready, true);
  assert.equal(completionSummary(ready).headline, "Tutto pronto!");
});

test("UI-BC06 re-entry over governed state: Bentornato WITHOUT re-asking the name", () => {
  const envR = env({ modelAlreadyConfigured: true, reopening: { model: true, folder: true } });
  const st = createWizardSessionForTest(envR);
  const t = renderStepForTest(st, envR);
  assert.equal(t.messages[0], "Bentornato!");
  assert.match(t.messages[1], /il tuo modello è configurato/);
  assert.match(t.messages[1], /hai già autorizzato una cartella di lavoro/);
  assert.match(t.messages[1], /Cosa vuoi modificare\?/);
  assert.doesNotMatch(t.messages.join(" "), /Come posso chiamarti\?/, "the name is NOT re-asked on re-entry");
  // Folder-only clause: the model clause is absent when the record lacks it.
  const envF = env({ modelAlreadyConfigured: false, reopening: { model: false, folder: true } });
  const tF = renderStepForTest(createWizardSessionForTest(envF), envF);
  assert.match(tF.messages[1], /hai già autorizzato una cartella di lavoro/);
  assert.doesNotMatch(tF.messages[1], /modello è configurato/);
  // Fresh installation: the original question stands.
  const envN = env({});
  const tN = renderStepForTest(createWizardSessionForTest(envN), envN);
  assert.match(tN.messages.join(" "), /Come posso chiamarti\?/);
});

test("UI-BC01/BC06 the backend carries the ACCEPTED name; re-entry is conclusive over a complete record", () => {
  const e = env({});
  const st = createWizardSessionForTest(e);
  const r = advanceWizard(st, FREE("Mi chiamo Manu."), e);
  assert.equal(r.turn.name, "Manu", "the turn carries the normalized accepted name");
  assert.equal(r.state.name, "Manu");
  // Conclusive re-entry: model + folder both from the record.
  const eR = env({ modelAlreadyConfigured: true, reopening: { model: true, folder: true } });
  const tR = renderStepForTest(createWizardSessionForTest(eR), eR);
  assert.match(tR.messages.join(" "), /La configurazione è completata/, "the re-entry ANSWERS the setup question over a complete record");
  assert.doesNotMatch(tR.messages.join(" "), /Come posso chiamarti\?/);
  // Partial record: the open question stands.
  const eP = env({ modelAlreadyConfigured: true, reopening: { model: true, folder: false } });
  const tP = renderStepForTest(createWizardSessionForTest(eP), eP);
  assert.doesNotMatch(tP.messages.join(" "), /configurazione è completata/);
});
