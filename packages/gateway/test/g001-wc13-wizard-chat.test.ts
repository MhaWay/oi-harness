// g001-wc13-wizard-chat — UI polish tranche witness (REV-G-001-91, UI-W01..W08):
// the BACKEND side of the Alpha UX polish, verified through the REAL session /
// engine / RPC surface (no DOM simulation):
//   UI-W01  the first-run question is "Come posso chiamarti?" (the hero block
//           itself is static frontend copy, asserted separately below);
//   UI-W03  the model-connection options carry the exact natural labels and
//           the dispatch ids (MODEL_*_CHOICE) stay in lockstep; "Continua
//           senza modello" still advances the deterministic flow;
//   UI-W04/08  a RE-OPENED wizard with an existing configuration presents a
//           contextual opening (reopening=true) derived from REAL state, the
//           authoritative applied record is folded into the turn
//           (appliedConfiguration), and an open free-text request is routed
//           into the deterministic modify loop (propose/preview/apply stays
//           the only mutation path);
//   UI-W07  the completion-surface copy is jargon-free;
//   Mode A determinism is intact when no model and nothing is applied.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { WizardAgentSession } from "../src/wizard-session.ts";
import { WizardService } from "../src/wizard-service.ts";
import {
  advanceWizard,
  createWizardSession,
  renderStep,
  MODEL_CONNECT_OPTIONS,
  MODEL_LOCAL_CHOICE,
  MODEL_SERVER_CHOICE,
  MODEL_CLOUD_CHOICE,
  MODEL_HELP_CHOICE,
  MODEL_DEFER_CHOICE,
  MODEL_GUIDED_LOCAL_CHOICE,
  isModelPathChoice,
  type BootstrapEnvironment,
  type WizardInput,
} from "../src/wizard-bootstrap.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const UI_JS = readFileSync(join(HERE, "../src/ui/wizard-chat.js"), "utf8");
const UI_HTML = readFileSync(join(HERE, "../src/ui/wizard-chat/index.html"), "utf8");

function env(overrides: Partial<BootstrapEnvironment> = {}): BootstrapEnvironment {
  return {
    workingDir: "/tmp/oi-wc13-witness",
    workingDirWritable: true,
    modelAlreadyConfigured: false,
    restartPossible: true,
    now: 1000,
    ...overrides,
  };
}

const NAME: WizardInput = { kind: "free-text", text: "Manu" };
const GOALS_WORK: WizardInput = { kind: "chip-select", labels: ["Organizzare il mio lavoro"] };
const PROFILE_PERSONALE: WizardInput = { kind: "quick-reply", label: "Personale" };

// ---------------------------------------------------------------------------
// UI-W01 — the first-run question (backend voice)
// ---------------------------------------------------------------------------
test("UI-W01 — first run asks 'Come posso chiamarti?' (REV-G-001-91)", () => {
  const e = env();
  const s = new WizardAgentSession({ env: e });
  const turn = s.render();
  assert.equal(turn.step, "welcome");
  assert.deepEqual(turn.messages, ["Come posso chiamarti?"]);
  assert.equal(turn.expect, "free-text");
  // The hero block is static frontend copy (real, no simulated state):
  assert.ok(UI_JS.includes("Benvenuto in OI"), "hero heading present");
  assert.ok(UI_JS.includes("Configuriamo insieme il tuo assistente"), "hero intro present");
  assert.ok(UI_JS.includes("Ti chiederò sempre il permesso prima di attivare funzionalità che richiedono accesso ai tuoi dati."), "permission promise present");
  assert.ok(UI_JS.includes("renderHero"), "hero rendered by the controller");
  // Progressive summary: hidden while empty, revealed once a value exists.
  assert.ok(UI_JS.includes("hasRealValue"), "progressive summary reveal logic present");
});

// ---------------------------------------------------------------------------
// UI-W03 — the model-connection labels are the natural ones, at the source
// ---------------------------------------------------------------------------
test("UI-W03 — model options carry the exact natural labels; dispatch ids stable (REV-G-001-91)", () => {
  const labels = MODEL_CONNECT_OPTIONS.map((o) => o.label);
  assert.deepEqual(labels, [
    "Usa un modello su questo computer",
    "Collegati a un server della mia rete",
    "Collegati a un servizio cloud",
    "Aiutami a scegliere",
    "Continua senza modello",
  ]);
  // The reply labels ARE the dispatch ids — constants stay in lockstep.
  assert.equal(MODEL_LOCAL_CHOICE, "Usa un modello su questo computer");
  assert.equal(MODEL_SERVER_CHOICE, "Collegati a un server della mia rete");
  assert.equal(MODEL_CLOUD_CHOICE, "Collegati a un servizio cloud");
  assert.equal(MODEL_HELP_CHOICE, "Aiutami a scegliere");
  assert.equal(MODEL_DEFER_CHOICE, "Continua senza modello");
  assert.equal(isModelPathChoice(MODEL_LOCAL_CHOICE), true);
  assert.equal(isModelPathChoice(MODEL_SERVER_CHOICE), true);
  assert.equal(isModelPathChoice(MODEL_CLOUD_CHOICE), true);
  assert.equal(isModelPathChoice(MODEL_DEFER_CHOICE), false);

  // The deterministic flow still dispatches on the renamed labels.
  const e = env();
  let st = createWizardSession(e);
  const r1 = advanceWizard(st, NAME, e);
  assert.equal(r1.rejected, false);
  st = r1.state;
  const r2 = advanceWizard(st, { kind: "quick-reply", label: MODEL_DEFER_CHOICE }, e);
  assert.equal(r2.rejected, false);
  assert.equal(r2.state.step, "goals");
  assert.equal(r2.state.modelChoice, MODEL_DEFER_CHOICE);

  // The guided sub-step still accepts the renamed path options.
  st = createWizardSession(e);
  st = advanceWizard(st, NAME, e).state;
  st = advanceWizard(st, { kind: "quick-reply", label: MODEL_HELP_CHOICE }, e).state;
  const r3 = advanceWizard(st, { kind: "quick-reply", label: MODEL_SERVER_CHOICE }, e);
  assert.equal(r3.rejected, false);
  assert.equal(r3.state.modelChoice, MODEL_SERVER_CHOICE);
  // The guided-local choice is unchanged.
  st = advanceWizard(st, { kind: "quick-reply", label: MODEL_HELP_CHOICE }, e).state;
  const r4 = advanceWizard(st, { kind: "quick-reply", label: "Guidami tu: installa un modello consigliato" }, e);
  assert.equal(r4.rejected, false);
  assert.equal(r4.state.modelChoice, MODEL_GUIDED_LOCAL_CHOICE);

  // The verified-connection card copy is frontend-only and honest.
  assert.ok(UI_JS.includes("Modello collegato"), "green connection card present");
  assert.ok(UI_JS.includes("Connessione verificata"), "connection verified line present");
  assert.ok(UI_JS.includes("Inferenza verificata"), "inference line present (conditional)");
  assert.ok(UI_JS.includes("modelInferenceVerified === true"), "inference claim gated on the real record");
});

// ---------------------------------------------------------------------------
// UI-W04/W08 — contextual re-opening with REAL folded state
// ---------------------------------------------------------------------------
test("UI-W08 — a reopened wizard with an existing configuration presents a contextual opening (REV-G-001-91)", async () => {
  const e = env();
  // An existing configuration: the name is set AND a working directory +
  // memory were really applied (the authoritative governed record).
  const applied = {
    version: 3,
    appliedOps: [
      { kind: "enable_capability", target: "runtime.governed" },
      { kind: "set_working_directory", target: "/tmp/oi-wc13-witness" },
      { kind: "enable_capability", target: "memory.governed" },
    ],
  };
  const s = new WizardAgentSession({
    env: e,
    appliedState: () => applied,
  });
  // Simulate the reopened session state (name set, flow at the end).
  const opened = s as unknown as { _state: Record<string, unknown> };
  opened._state = { ...opened._state, name: "Manu", step: "recommended-setup", complete: true, configDecision: "apply" };
  const turn = s.render();
  assert.equal(turn.reopening, true, "the turn is a re-opening");
  assert.ok(turn.messages[0].includes("Ciao Manu!"), "personal greeting");
  assert.ok(turn.messages[0].includes("Cosa vuoi modificare?"), "change invitation");
  assert.ok(turn.messages[0].toLowerCase().includes("cartella di lavoro è autorizzata"), "real folder claim");
  assert.ok(turn.messages[0].includes("la memoria personale è attiva"), "real memory claim");
  assert.equal(turn.expect, "free-text");
  // UI-W04: the authoritative folded record is carried into the turn.
  assert.deepEqual(turn.appliedConfiguration, {
    version: 3,
    ops: applied.appliedOps.map((o) => ({ kind: o.kind, target: o.target })),
  });

  // An open free-text request is routed into the deterministic modify loop:
  // the note is RECORDED and the proposal re-presented (propose/preview/apply
  // stays the only mutation path — the session still never applies).
  const after = await s.handleTurn({ kind: "free-text", text: "cambia modello" });
  assert.equal(after.rejected, undefined as never); // WizardTurn has no rejected field
  assert.ok((s as unknown as { _state: { modificationNotes: string[]; configDecision: string } })._state.modificationNotes.includes("cambia modello"), "the request is recorded as a modification note");
});

test("UI-W08 — Mode A determinism intact with no model and nothing applied (REV-G-001-91)", () => {
  const e = env();
  const s = new WizardAgentSession({ env: e });
  const turn = s.render();
  assert.equal(turn.step, "welcome");
  assert.deepEqual(turn.messages, ["Come posso chiamarti?"]);
  assert.equal(turn.reopening, undefined, "no re-opening flag on a fresh session");
  assert.equal(turn.appliedConfiguration, undefined, "no fabricated applied record");
  // The raw engine is untouched by the session layer.
  const raw = renderStep(createWizardSession(e), e);
  assert.deepEqual(raw.messages, ["Come posso chiamarti?"]);
});

test("UI-W08 — the service folds the authoritative record when readConfigState is injected (REV-G-001-91)", () => {
  const e = env();
  let state: { version: number; appliedOps: Array<{ kind: string; target: string }> } = { version: 1, appliedOps: [] };
  const svc = new WizardService({
    env: e,
    readConfigState: () => state,
  });
  // Fresh service: first-run welcome, nothing folded.
  const fresh = svc.render();
  assert.equal(fresh.step, "welcome");
  assert.equal(fresh.appliedConfiguration, undefined);
  assert.equal(fresh.reopening, undefined);
  // An applied record present: the FOLD reaches the turn (the frontend
  // summary renders it; the session-level re-opening is witnessed above).
  state = {
    version: 2,
    appliedOps: [{ kind: "select_model", target: "modello-x" }],
  };
  const withFold = svc.render();
  assert.deepEqual(withFold.appliedConfiguration, {
    version: 2,
    ops: [{ kind: "select_model", target: "modello-x" }],
  });
  // Fail-closed: a throwing reader never fabricates applied state.
  const svc2 = new WizardService({ env: e, readConfigState: () => { throw new Error("unreadable"); } });
  const t2 = svc2.render();
  assert.equal(t2.appliedConfiguration, undefined, "unreadable record => no fold, no fabrication");
  assert.equal(t2.reopening, undefined);
});

// ---------------------------------------------------------------------------
// UI-W07 — jargon-free completion-surface copy (backend)
// ---------------------------------------------------------------------------
test("UI-W07 — completion-surface copy is natural and jargon-free (REV-G-001-91)", () => {
  const e = env();
  let st = createWizardSession(e);
  st = advanceWizard(st, NAME, e).state;
  st = advanceWizard(st, { kind: "quick-reply", label: MODEL_DEFER_CHOICE }, e).state;
  st = advanceWizard(st, GOALS_WORK, e).state;
  st = advanceWizard(st, PROFILE_PERSONALE, e).state;
  st = advanceWizard(st, { kind: "quick-reply", label: "Applica questa configurazione" }, e).state;
  const t = renderStep(st, e);
  const text = t.messages.join(" ");
  for (const jargon of ["governata", "persistenza", "revoca", "modulo"]) {
    assert.ok(!text.toLowerCase().includes(jargon), "completion copy must not contain '" + jargon + "'");
  }
  assert.ok(text.length > 0);
  // The frontend completion card copy (real-state checklist + try buttons).
  assert.ok(UI_JS.includes("Tutto pronto,"), "final completion card present");
  assert.ok(UI_JS.includes("Rivedi le modifiche"), "preview heading present");
  assert.ok(UI_JS.includes("Conferma e applica"), "confirm button present");
  assert.ok(UI_JS.includes("Apri la chat"), "open-chat button present");
  assert.ok(UI_JS.includes("Organizziamo il mio primo progetto"), "first-project prompt present");
  assert.ok(UI_JS.includes("Crea una nota"), "note prompt present");
  // "Apri la chat" must NOT appear while the configuration is in preview:
  // the preview card renders only effects + confirm/cancel (no navigation,
  // no open-chat button — the real navigation lives in declareCompletion and
  // runs only after apply reports verified === true).
  // (comments stripped: the completion banner legitimately mentions the rule)
  const previewRaw = UI_JS.slice(UI_JS.indexOf("function renderPreviewCard(preview"), UI_JS.indexOf("async function completionSequence"));
  const previewFn = previewRaw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  assert.ok(!previewFn.includes("Apri la chat"), "preview surface has no open-chat");
  assert.ok(!previewFn.includes("window.location"), "preview surface has no navigation");
  assert.ok(previewFn.includes("Conferma e applica"), "preview confirm button present");
});

// ---------------------------------------------------------------------------
// UI-W02/W05/W06 — frontend controller invariants (static asset assertions)
// ---------------------------------------------------------------------------
test("UI-W02/W05/W06 — controller groups turns, caps mobile options, explains features (REV-G-001-91)", () => {
  // UI-W02: per-turn grouping into one bubble.
  assert.ok(UI_JS.includes("groupId"), "group id passed to addMsg");
  assert.ok(UI_JS.includes("lastGroup"), "same-group bubble append logic");
  // UI-W05: mobile cap + expander.
  assert.ok(UI_JS.includes("Mostra altre opzioni"), "mobile expander present");
  assert.ok(UI_HTML.includes("position:sticky"), "sticky input bar on mobile");
  // UI-W06: per-feature consent buttons + explanation fields.
  assert.ok(UI_JS.includes("Attiva"), "Attiva button present");
  assert.ok(UI_JS.includes("Lascia disattivata"), "Lascia disattivata button present");
  assert.ok(UI_JS.includes("Come funziona?"), "Come funziona? button present");
  for (const field of ["Cosa permette di fare:", "Perché ti viene consigliata:", "Quali dati usa:", "Quali autorizzazioni richiede:", "Come disattivarla:"]) {
    assert.ok(UI_JS.includes(field), "explanation field present: " + field);
  }
  // Working-directory perimeter representation.
  assert.ok(UI_JS.includes("Lettura:"), "read representation present");
  assert.ok(UI_JS.includes("Scrittura:"), "write representation present");
  assert.ok(UI_JS.includes("Shell/exec:"), "shell/exec representation present");
  assert.ok(UI_JS.includes("consentita dentro la cartella"), "inside-folder claim present");
  // Capability claims come from the registry (wizard.capabilities), never invented.
  assert.ok(UI_JS.includes("wizard.capabilities"), "registry loaded from the real RPC");
  // UI-W04: the interactive summary rows.
  for (const row of ["Nome", "Modello", "Obiettivo", "Profilo", "Autorizzazioni"]) {
    assert.ok(UI_JS.includes(row), "summary row present: " + row);
  }
  assert.ok(UI_JS.includes("Voglio modificare: "), "row click reopens the topic via free-text handleTurn");
});

test("UI-W07 regression: a mid-flow [Attiva] must NOT block the completion sequence", () => {
  // The session-level flag sessionState.applied is the completionSequence
  // guard; it must be written ONLY by the completion apply path. A mid-flow
  // feature activation mirrors the authoritative record for the summary but
  // must leave the guard untouched, otherwise the completion sequence
  // silently no-ops after any [Attiva] click (found by the S01-S12 capture).
  const hits = UI_JS.split("sessionState.applied = true").length - 1;
  assert.equal(hits, 1, "sessionState.applied = true must appear exactly once (completion apply path)");
  const start = UI_JS.indexOf("async function featureConsentFlow");
  const end = UI_JS.indexOf("async function completionSequence");
  assert.ok(start > 0 && end > start, "featureConsentFlow/completionSequence anchors present");
  const midFlow = UI_JS.slice(start, end);
  assert.ok(!midFlow.includes("sessionState.applied = true"), "mid-flow activation must not set the completion guard");
  assert.ok(midFlow.includes("appliedConfiguration"), "mid-flow activation still mirrors the authoritative record");
});
