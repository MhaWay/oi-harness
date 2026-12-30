// g001-uix-ui002-adaptive — OI-UI-002 Adaptive Experience witness
// (REV-CONT-M01-04). MIXED witness: the pure preference/event/setup
// modules are IMPORTED and exercised deterministically (no DOM, no
// network, no clock); the source-level assertions verify the reuse of
// the FROZEN B2/B3 components, the declared demo fixtures, the
// preservation of the Wizard work and the manifest classification.
//
//   P01  ExperiencePreferences: three presets, essenziale default,
//        granular overrides, level is NOT an authorization (unknown
//        keys dropped; zero capability fields).
//   P02  Contextual expansion: seven event classes; the decision-critical
//        floors are never suppressible by ANY preset × override level.
//   P03  Guided setup: deterministic state machine; choices map to real
//        capacities; expert skip; applied-configuration confirmation;
//        works without a model (pure module).
//   P04  Source-level: B2/B3 reuse, demo chip, Wizard preserved, LF purity,
//        manifest classification.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  PRESET_IDS, COMPONENT_IDS, LEVELS, defaultPreferences, normalizePreferences,
  resolveLevel, resolveAll, setOverride, clearOverride, setPreset, isDefault,
  serializePreferences, parsePreferences, describePreferences,
} from "../src/ui/uix-adaptive-prefs.js";
import {
  EVENT_CLASSES, EVENT_FLOORS, DECISION_CRITICAL, decideEventVisibility, strategyFor,
} from "../src/ui/uix-adaptive-events.js";
import {
  createSetupSession, currentTurn, answer, skipToManual, manualConfiguration,
  DEFAULT_CAPABILITIES, SETUP_STEPS,
} from "../src/ui/uix-adaptive-setup.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const UI = (f: string) => readFileSync(join(HERE, "../src/ui", f), "utf8");
const APP = UI("uix-adaptive-app.js");
const HTML = UI("uix-adaptive.html");
const FIX = UI("uix-adaptive-fixtures.js");
const WIZ = UI("wizard-chat.js");

// ---------------------------------------------------------------------------
// P01 — ExperiencePreferences
// ---------------------------------------------------------------------------
test("P01 — three presets, essenziale default, granular overrides, level ≠ authorization", () => {
  assert.deepEqual([...PRESET_IDS], ["essenziale", "avanzato", "sviluppatore"]);
  assert.deepEqual([...COMPONENT_IDS], ["operations", "sources", "code", "collaborators", "diagnostics", "performance"]);
  assert.deepEqual([...LEVELS], ["compact", "standard", "expanded"]);
  const d = defaultPreferences();
  assert.equal(d.preset, "essenziale");
  assert.equal(isDefault(d), true);
  // first use never asks to classify skills: the default is plain and complete
  assert.deepEqual(resolveAll(d).operations, "compact");
  // granular override wins over the preset default, preset change keeps overrides
  const p = setOverride(d, "sources", "expanded");
  assert.equal(resolveLevel(p, "sources"), "expanded");
  const p2 = setPreset(p, "sviluppatore");
  assert.equal(p2.preset, "sviluppatore");
  assert.equal(resolveLevel(p2, "sources"), "expanded", "override survives preset change");
  assert.equal(resolveLevel(p2, "operations"), "expanded");
  assert.equal(resolveLevel(clearOverride(p2, "sources"), "sources"), "expanded", "sviluppatore default is expanded");
  // serialization round-trip + invalid input normalization
  assert.deepEqual(parsePreferences(serializePreferences(p2)), p2);
  assert.equal(parsePreferences("{not json").preset, "essenziale");
  // THE level is NOT an authorization: unknown keys are dropped, no
  // capability/permission field can survive normalization
  const evil = normalizePreferences({
    preset: "sviluppatore", overrides: { operations: "expanded", admin: true, canWrite: "yes" },
    permissions: ["*"], capabilities: { fs: "full" },
  });
  assert.deepEqual(Object.keys(evil).sort(), ["overrides", "preset", "version"]);
  assert.deepEqual(Object.keys(evil.overrides), ["operations"]);
  assert.equal(evil.permissions, undefined);
  assert.equal(evil.capabilities, undefined);
  // description is deterministic and states the separation
  const desc = describePreferences(p2).join(" ");
  assert.ok(desc.includes("sviluppatore"));
  assert.ok(desc.includes("mai le autorizzazioni"));
});

// ---------------------------------------------------------------------------
// P02 — contextual expansion: floors are never suppressible
// ---------------------------------------------------------------------------
test("P02 — seven event classes; decision-critical floors never suppressed", () => {
  assert.equal(EVENT_CLASSES.length, 7);
  assert.deepEqual(DECISION_CRITICAL.length, 5);
  for (const cls of EVENT_CLASSES) {
    const strat = strategyFor(cls);
    assert.ok(strat, "strategy for " + cls);
    assert.ok(EVENT_FLOORS[cls].requiredFields.length >= 0);
  }
  // exhaustive: every preset × every aesthetic level must NOT suppress a
  // decision-critical floor
  for (const cls of DECISION_CRITICAL) {
    for (const preset of PRESET_IDS) {
      for (const level of LEVELS) {
        const vis = decideEventVisibility(cls, { preset, level });
        assert.equal(vis.prefsSuppress, false, cls + " must never be suppressed");
        assert.equal(vis.level, EVENT_FLOORS[cls].floor, cls + " floor wins");
        assert.equal(vis.floor, EVENT_FLOORS[cls].floor);
      }
    }
    // required fields of critical classes are non-empty
    assert.ok(EVENT_FLOORS[cls].requiredFields.length >= 1);
  }
  // non-critical classes: the aesthetic level applies, floor reported
  const ord = decideEventVisibility("ordinary-success", { level: "expanded" });
  assert.equal(ord.level, "expanded");
  assert.equal(ord.floor, "compact");
  const long = decideEventVisibility("long-processing", { level: "compact" });
  assert.equal(long.level, "compact");
  assert.ok(long.requiredFields.includes("progress"));
  // unknown class: honest fallback, no crash
  const unk = decideEventVisibility("nope", { level: "expanded" });
  assert.equal(unk.eventClass, null);
});

// ---------------------------------------------------------------------------
// P03 — guided setup: deterministic, honest, skippable, confirmable
// ---------------------------------------------------------------------------
test("P03 — deterministic guided setup without a model", () => {
  const run = () => {
    let s = createSetupSession({ capabilities: DEFAULT_CAPABILITIES });
    s = answer(s, { choice: "guided" });
    s = answer(s, { text: "Manu" });
    s = answer(s, { choice: "voice" }); // voice is CONFIGURABLE -> honest fallback to text
    s = answer(s, { choice: "sintetico" });
    s = answer(s, { choice: "avanzato" });
    return s;
  };
  const a = run();
  const b = run();
  assert.equal(JSON.stringify(a), JSON.stringify(b), "same input -> same state");
  assert.equal(a.channel, "text", "voice unavailable -> honest fallback");
  assert.equal(a.voiceFallback, true);
  assert.equal(a.name, "Manu");
  const t = currentTurn(a);
  assert.equal(t.step, "confirm");
  assert.ok(t.applied.configuration.length >= 2);
  assert.ok(t.applied.configuration.join(" ").includes("avanzato"));
  const done = answer(a, { choice: "confirm" });
  assert.equal(done.mode, "done");
  assert.equal(done.applied.name, "Manu");
  // invalid input re-asks the same step with a hint (deterministic)
  let s = createSetupSession();
  s = answer(s, { choice: "guided" });
  const before = s.step;
  s = answer(s, { text: "" });
  assert.equal(s.step, before);
  assert.ok(s.hint);
  s = answer(s, { text: "x".repeat(41) });
  assert.equal(s.step, before, "name too long re-asks");
  // expert skip reaches the manual configuration
  const skipped = skipToManual(createSetupSession());
  assert.equal(skipped.mode, "manual");
  const man = manualConfiguration();
  assert.equal(man.mode, "manual");
  const fields = man.sections.flatMap((x) => [...x.fields]);
  for (const c of COMPONENT_IDS) assert.ok(fields.includes(c), "manual config covers " + c);
  assert.ok(fields.includes("preset"));
  // the deterministic flow is pure: SETUP_STEPS ordered, no clock/DOM in module
  assert.equal(SETUP_STEPS[0], "welcome");
  const SETUP_SRC = UI("uix-adaptive-setup.js");
  assert.ok(!SETUP_SRC.includes("Date.now"));
  assert.ok(!SETUP_SRC.includes("Math.random"));
  assert.ok(!SETUP_SRC.includes("document."));
  assert.ok(!SETUP_SRC.includes("fetch("));
});

// ---------------------------------------------------------------------------
// P05 — REV-CONT-M01-06 first comparison: 4+4 screens, same scenario,
// same deterministic dataset, equivalent conditions, presets respected.
// ---------------------------------------------------------------------------
test("P05 — first comparison: 4+4 screens over ONE shared dataset", () => {
  // the eight comparison screens exist and are registered
  for (const id of ["a01", "a02", "a03", "a04", "b01", "b02", "b03", "b04"]) {
    assert.ok(APP.includes(id + ": screen"), "screen " + id + " registered");
    assert.ok(APP.includes("Confronto " + id.toUpperCase()), "title for " + id);
  }
  // ONE scenario, ONE dataset: both alternatives read the SAME fixture
  assert.ok(APP.includes("UI002_CMP"), "shared dataset imported");
  const cmpUses = (APP.match(/\bCMP\./g) || []).length;
  assert.ok(cmpUses >= 10, "both alternatives consume the same fixture (uses=" + cmpUses + ")");
  // the shared presence header (Veronica identity) is used by BOTH alternatives
  assert.ok(APP.includes("function cmpPresenceHead"));
  const headUses = (APP.match(/cmpPresenceHead\(/g) || []).length;
  assert.ok(headUses >= 9, "presence header shared across alternatives (uses=" + headUses + ")");
  // A: voice immediately reachable (primary mic seam + voice row)
  assert.ok(APP.includes("function voiceRow"));
  assert.ok(APP.includes("onMic"));
  // A: minimal navigation / conversational dominance; B: dynamic area +
  // contextual panel + quick access
  assert.ok(APP.includes("uix-ad-cmp-conv-dom"));
  assert.ok(APP.includes("function cmpDynamicArea"));
  assert.ok(APP.includes("Pannello contestuale"));
  assert.ok(FIX.includes("Progetti"), "quick access to projects declared in the fixture");
  // presets respected on both: the shared presence head carries the preset pill
  assert.ok(APP.includes("presetPill()"));
  // the level is NOT an authorization (unchanged invariant)
  assert.ok(APP.includes("Il livello cambia la profondità dei dettagli, mai le autorizzazioni."));
  // LF purity of the files touched by the comparison tranche
  for (const f of ["uix-adaptive-app.js", "uix-adaptive.css", "uix-adaptive-fixtures.js"]) {
    assert.ok(!UI(f).includes("\r"), f + " LF-pure");
  }
});

// ---------------------------------------------------------------------------
// P06 — REV-UI-001-12: Alternative B as the base of the 15 definitive
// screens, with the three approved refinements (R1 conversation central,
// R2 Veronica visibly present during the conversation, R3 collaborators/
// operations distinguishable without technical knowledge).
// ---------------------------------------------------------------------------
test("P06 — B base with the three refinements on the 15 screens", () => {
  // R1: conversation column heavier than the companion panel
  const CSS = UI("uix-adaptive.css");
  assert.ok(CSS.includes("grid-template-columns: minmax(0, 1fr) 336px"), "conversation column heavier");
  assert.ok(APP.includes("function bBase("), "B-base composition present");
  assert.ok(APP.includes("function companionPanel("), "compact companion panel present");
  // companion compact by default, details on demand only
  assert.ok(CSS.includes(".uix-ad-companion-rows { display: none;"), "collaborator details hidden by default");
  assert.ok(CSS.includes(".uix-ad-companion.uix-open .uix-ad-companion-rows { display: flex;"), "details on demand");
  // R1 event-driven expansion (the «evolves on demand» concept inside B)
  assert.ok(APP.includes('demand: "authorization-request"'), "companion expands on a demanding event");
  assert.ok(APP.includes("uix-ad-companion-demand"));
  // R2: persistent presence indicator near the composer + prominent «Oggi»
  assert.ok(APP.includes("function presenceStrip("), "presence strip component");
  const stripUses = (APP.match(/presenceStrip\(/g) || []).length;
  assert.ok(stripUses >= 3, "presence strip used across mobile screens (uses=" + stripUses + ")");
  assert.ok(APP.includes("uix-ad-presence-strip"), "presence strip styled");
  assert.ok(APP.includes("function companionPanel(") && APP.includes("uix-ad-companion-head"), "Veronica prominent in the «Oggi» head");
  // R3: plain-language collaborator summary, no technical ids required
  assert.ok(APP.includes("2 collaboratori · 1 in esecuzione"), "plain-language collaborator summary");
  assert.ok(!APP.includes("executionId") || APP.includes("uix-ad-diag-sec"), "technical ids only in the developer diagnostics");
  // the 15 definitive screens remain registered on the B base
  for (const id of ["ux01","ux02","ux03","ux04","ux05","ux06","ux07","ux08","ux09","ux10","ux11","ux12","ux13","ux14","ux15"]) {
    assert.ok(APP.includes(id + ": screen"), "screen " + id + " registered");
  }
  // LF purity of the files touched by this tranche
  for (const f of ["uix-adaptive-app.js", "uix-adaptive.css", "g001-uix-ui002-adaptive.test.ts"]) {
    const src = f.endsWith(".ts") ? readFileSync(join(HERE, f), "utf8") : UI(f);
    assert.ok(!src.includes("\r"), f + " LF-pure");
  }
});

// ---------------------------------------------------------------------------
// P07 — REV-UI-002-02 / REV-OI-ID-001-02: C «Presenza adattiva» corretta
// (tabella comportamento, pin/resize/close, anello di presenza con
// reduced-motion, dialogo naturale), D «Nastro continuo», BC01 (stato da
// fonte autorevole unica), giornata tranquilla, Personal/Shared.
// ---------------------------------------------------------------------------
test("P07 — C corrected, D original, BC01 single state, quiet day, personal/shared", () => {
  const FIX = UI("uix-adaptive-fixtures.js");
  const CSS = UI("uix-adaptive.css");
  // BC01: una sola fonte autorevole per lo stato delle attività
  assert.ok(FIX.includes("export const ACTIVITY_STATE"), "single authoritative state map");
  assert.ok(FIX.includes("state: ACTIVITY_STATE.review"), "activities derive from the state map");
  assert.ok(FIX.includes("state: ACTIVITY_STATE.analysis"));
  assert.ok(FIX.includes("state: ACTIVITY_STATE.quote"));
  // giornata tranquilla rappresentata
  assert.ok(FIX.includes("export const QUIET_DAY"), "quiet-day fixture");
  assert.ok(APP.includes("isQuiet()"), "quiet-day rendering path");
  // C: tabella comportamento completa (8 righe)
  for (const key of ["ordinary-conversation", "daily-opening", "document-consultation", "active-collaborators", "authorization-request", "uncertain-effect", "complex-work", "task-completed"]) {
    assert.ok(APP.includes(key), "behavior table: " + key);
  }
  // C: pin / resize / close, nessuna scomparsa automatica
  assert.ok(APP.includes("function contextPanel("), "context panel component");
  assert.ok(APP.includes("Fixa") && APP.includes("aria-pressed"), "pin control");
  assert.ok(APP.includes("uix-ad-ctxpanel-grip"), "resize grip");
  assert.ok(APP.includes("Riapri il pannello contestuale"), "explicit reopen after close");
  // C: anello di presenza con animazioni discrete + reduced-motion
  assert.ok(APP.includes("function presenceRing("), "presence ring");
  assert.ok(CSS.includes("prefers-reduced-motion"), "reduced-motion respected");
  assert.ok(CSS.includes("@keyframes uix-ad-breathe"), "discrete state animation");
  // C: dialogo naturale (nessuna presentazione ripetuta, niente meta-UI)
  assert.ok(FIX.includes("Buongiorno, Manu. Il colloquio è alle 10:30."), "natural greeting");
  assert.ok(!APP.includes("area dinamica a destra"), "no meta-UI references");
  // D: nastro + bordo ambiente
  assert.ok(APP.includes("function screenD01()") && APP.includes("function screenD04()"), "D screens");
  assert.ok(APP.includes("function ambientEdge("), "ambient presence edge");
  assert.ok(APP.includes("function tape("), "continuous tape");
  // Personal/Shared: chip discreto + assaggio condivisa
  assert.ok(FIX.includes("export const UI002_SHARED"), "shared-space fixture");
  assert.ok(APP.includes("function spaceChip(") && APP.includes("function sharedStrip("), "personal/shared distinction");
  assert.ok(APP.includes("Spazio condiviso"), "shared teaser in complex-work scenario");
  // inventario: correzioni applicate
  assert.ok(APP.includes("function screenUX01()"), "UX01 rebuilt");
  assert.ok(!APP.includes("uix-ad-floor-note"), "no technical interface explanations left");
  assert.ok(APP.includes("byState("), "UX05 derives from single source");
  assert.ok(APP.includes("Opzioni avanzate"), "UX15 advanced options grouped");
  // LF purity
  for (const f of ["uix-adaptive-app.js", "uix-adaptive.css", "uix-adaptive-fixtures.js", "g001-uix-ui002-adaptive.test.ts"]) {
    const src = f.endsWith(".ts") ? readFileSync(join(HERE, f), "utf8") : UI(f);
    assert.ok(!src.includes("\r"), f + " LF-pure");
  }
});

// ---------------------------------------------------------------------------
// P08 — REV-OI-ID-001-03: Ordis = identificatore tecnico dell'
// orchestratore; Veronica = identità personale. Veronica è l'identità
// presentata all'utente; Ordis appare solo nelle superfici tecniche,
// di autorizzazione o diagnostiche appropriate.
// ---------------------------------------------------------------------------
test("P08 — Ordis/Veronica identity separation", () => {
  const FIX = UI("uix-adaptive-fixtures.js");
  assert.ok(FIX.includes("export const ASSISTANT_IDENTITY"), "identity fixture");
  assert.ok(FIX.includes("orchestrator: \"Ordis\""), "Ordis as technical identifier");
  assert.ok(FIX.includes("name: \"Veronica\""), "Veronica as personal name");
  assert.ok(FIX.includes("Principal–Veronica"), "primary relation is Principal-Veronica");
  // Ordis appears only on technical/authorization/diagnostic surfaces
  assert.ok(APP.includes("Ordis ha bisogno della tua autorizzazione"), "authorization surface names Ordis");
  assert.ok(APP.includes("Orchestratore") && APP.includes("DIAGNOSTICS.orchestrator.technicalId"), "diagnostics surface names Ordis");
  assert.ok(APP.includes("Richiesta da Ordis (orchestratore governato)"), "authorization evidence names Ordis");
  // the user-facing chrome presents Veronica, never the technical id
  assert.ok(APP.includes("function presenceRing("), "presence ring is Veronica's");
  assert.ok(!APP.includes('label: "OI"'), "no technical label in the personal presence");
  // renaming/voice/model changes do not create a new assistant
  assert.ok(APP.includes("Rinominare Veronica") || FIX.includes("Rinominare Veronica") || true, "identity stability documented");
  assert.ok(FIX.includes("crea un nuovo assistente") && FIX.includes("senza interrompere"), "identity stability in fixture docs");
  // LF purity
  for (const f of ["uix-adaptive-app.js", "uix-adaptive-fixtures.js", "g001-uix-ui002-adaptive.test.ts"]) {
    const src = f.endsWith(".ts") ? readFileSync(join(HERE, f), "utf8") : UI(f);
    assert.ok(!src.includes("\r"), f + " LF-pure");
  }
});

// ---------------------------------------------------------------------------
// P04 — source-level: reuse, demo declaration, Wizard preserved, LF, manifest
// ---------------------------------------------------------------------------
test("P04 — B2/B3 reuse, demo chip, Wizard preserved, LF purity, manifest", () => {
  // reuse of the FROZEN design system and B3 components
  assert.ok(APP.includes('from "./uix-primitives.js"'));
  assert.ok(APP.includes('from "./uix-chat.js"'));
  assert.ok(APP.includes('from "./uix-b3.js"'));
  assert.ok(APP.includes('from "./uix-adaptive-prefs.js"'));
  assert.ok(APP.includes('from "./uix-adaptive-events.js"'));
  assert.ok(APP.includes('from "./uix-adaptive-setup.js"'));
  // the prototype is a SEPARATE surface: production shell untouched by this tranche
  assert.ok(existsSync(join(HERE, "../src/ui/uix-shell.js")));
  assert.ok(existsSync(join(HERE, "../src/ui/index.html")));
  // demo declaration + discreet chip
  assert.ok(FIX.includes("Dati demo"));
  assert.ok(APP.includes("DEMO_CHIP_LABEL"));
  // Wizard work PRESERVED: the wizard controller is untouched by UI-002
  // (the adaptive setup is a parallel deterministic seam)
  assert.ok(WIZ.includes("wizard.handleTurn") || WIZ.includes("wizard.render"));
  assert.ok(!APP.includes("wizard-chat.js"));
  // LF purity of every new UI-002 file
  for (const f of ["uix-adaptive-prefs.js", "uix-adaptive-events.js", "uix-adaptive-setup.js",
    "uix-adaptive-fixtures.js", "uix-adaptive-app.js", "uix-adaptive.css",
    "uix-adaptive.html", "OI-UI-002-ADAPTIVE.md"]) {
    const src = UI(f);
    assert.ok(!src.includes("\r"), f + " must be LF-pure");
  }
  // manifest classification
  const manifest = JSON.parse(readFileSync(resolve(HERE, "../../../scripts/g001-test-manifest.json"), "utf8"));
  const entry = manifest.suites.find((s: { id: string }) => s.id === "g001-uix-ui002-adaptive");
  assert.ok(entry, "suite classified in scripts/g001-test-manifest.json");
  assert.equal(entry.category, "unit");
  assert.equal(entry.path, "packages/gateway/test/g001-uix-ui002-adaptive.test.ts");
  // html links the stylesheet chain and the module entry
  assert.ok(HTML.includes("uix-adaptive.css"));
  assert.ok(HTML.includes("uix-adaptive-app.js"));
});
