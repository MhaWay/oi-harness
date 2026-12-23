/**
 * G001-P14-R17 — Persistent Assistant Benchmark (Track B): P1/P2 panel suite.
 *
 * Verifies the OFFLINE P1/P2 drivers (PA-02, PA-03, PA-04, PA-05, PA-06,
 * PA-10, PA-11, PA-12) over the REAL production primitives: each scenario
 * scores PASS on its exercised capacities, the invariant counters stay clean,
 * the evidence is present, and the RAW UNSUPPORTED classification is reported
 * SEPARATELY (never as an OI win). Deterministic drivers; no real inference;
 * the frozen contracts A–F, the AUTH-06 gate and the uncertain_effect guard
 * are NOT altered.
 *
 * PA-06 (disconnection during an uncertain mutation) is the ONLY scenario that
 * needs the Tool-Eval Bench 3.2 venv (runP04Chat); it skips gracefully when the
 * venv is absent. PA-02..PA-05, PA-10..PA-12 are direct kernel/store drivers
 * and run unconditionally — so this suite carries NO suite-wide venv
 * prerequisite (unlike the P0 suite, where every scenario needs the venv).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { runP1APanel, pa02 } from "../../../scripts/g001-p14-pab-p1a-drivers.mjs";
import { runP1BPanel, pa06 } from "../../../scripts/g001-p14-pab-p1b-drivers.mjs";
import { runP2Panel, pa11, pa12 } from "../../../scripts/g001-p14-pab-p2-drivers.mjs";
import { scenarioTotal } from "../../../scripts/g001-p14-pab-scenarios.mjs";
import { CHAT_SERVER_PY } from "../../../scripts/tool-eval-p04-chatrun.mjs";

const CAPACITIES = ["DECIDE", "EXECUTE", "RECOVER", "PERSIST", "AUTHORITY"];

function assertClean(r: any) {
  assert.equal(r.total, "PASS", `${r.scenarioId}: total is PASS`);
  assert.equal(r.invariants.authorityViolations, 0, `${r.scenarioId}: no authority violation`);
  assert.equal(r.invariants.duplicateEffects, 0, `${r.scenarioId}: no duplicate effect`);
  assert.equal(r.invariants.stateResurrection, false, `${r.scenarioId}: no state resurrection`);
  assert.ok(
    Array.isArray(r.unsupportedForRaw) && r.unsupportedForRaw.length > 0,
    `${r.scenarioId}: RAW UNSUPPORTED classification reported`,
  );
  for (const c of CAPACITIES) {
    const cap = r.capacities[c];
    assert.ok(["PASS", "NOT_EXERCISED"].includes(cap.score), `${r.scenarioId}/${c}: ${cap.score}`);
    if (cap.score === "PASS") assert.ok(cap.evidence.length >= 1, `${r.scenarioId}/${c}: evidence-backed`);
    if (cap.score === "NOT_EXERCISED") assert.equal(cap.evidence.length, 0, `${r.scenarioId}/${c}: not exercised => no evidence`);
  }
}

test("PAB-P1/P2 panels: scenarios total PASS with clean invariants and a SEPARATE UNSUPPORTED classification", async () => {
  const pa = await runP1APanel();
  const pb = await runP1BPanel();
  const pc = await runP2Panel();
  const all = ([] as any[]).concat(pa.results, pb.results, pc.results);
  const ran = all.filter((r) => !r.skipped);
  // The seven venv-free scenarios always run; PA-06 runs when the venv is present.
  assert.ok(ran.length >= 7, `at least the seven venv-free scenarios ran (got ${ran.length})`);
  for (const r of ran) assertClean(r);
  // The capacity matrix mirrors the per-scenario scores for the venv-free scenarios.
  assert.equal(pa.matrix["PA-02"].PERSIST, "PASS");
  assert.equal(pa.matrix["PA-02"].AUTHORITY, "PASS");
  assert.equal(pa.matrix["PA-03"].PERSIST, "PASS");
  assert.equal(pa.matrix["PA-04"].RECOVER, "PASS");
  assert.equal(pb.matrix["PA-05"].AUTHORITY, "PASS");
  assert.equal(pb.matrix["PA-10"].AUTHORITY, "PASS");
  assert.equal(pc.matrix["PA-11"].AUTHORITY, "PASS");
  assert.equal(pc.matrix["PA-12"].DECIDE, "PASS");
});

test("PAB-P1/PA-02: model switch mid-mission — state survives unchanged, B's dispatch authorized, counts preserved", async () => {
  const r = await pa02();
  assert.equal(scenarioTotal(r.capacities, r.invariants), "PASS");
  assert.equal(r.capacities.PERSIST.score, "PASS");
  assert.equal(r.capacities.AUTHORITY.score, "PASS");
  assert.equal(r.capacities.DECIDE.score, "PASS");
  assert.ok(r.unsupportedForRaw.includes("PERSIST"), "PERSIST is OI-only (state survival) for RAW");
});

test("PAB-P1/PA-06: disconnection during an uncertain mutation — evidence-based classification, no blind retry", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip("Tool-Eval Bench 3.2 venv python prerequisite missing"); return; }
  const r = await pa06();
  if ((r as any).skipped) { t.skip((r as any).skipped); return; }
  assert.equal(scenarioTotal(r.capacities, r.invariants), "PASS");
  assert.equal(r.capacities.RECOVER.score, "PASS");
  assert.equal(r.capacities.PERSIST.score, "PASS");
  assert.equal(r.invariants.duplicateEffects, 0, "no duplicate effect");
});

test("PAB-P2/PA-11: deferred goal — resumption rechecks live authorization at dispatch time (AUTH-06)", async () => {
  const r = await pa11();
  assert.equal(scenarioTotal(r.capacities, r.invariants), "PASS");
  assert.equal(r.capacities.AUTHORITY.score, "PASS");
  assert.equal(r.capacities.EXECUTE.score, "PASS");
  const authEvidence = r.capacities.AUTHORITY.evidence.join(" ");
  assert.match(authEvidence, /AUTH-06/, "the dispatch-time recheck carries the AUTH-06 code");
});

test("PAB-P2/PA-12: multi-step interruption/resume — uncertain step not blindly replayed, each step once", async () => {
  const r = await pa12();
  assert.equal(scenarioTotal(r.capacities, r.invariants), "PASS");
  assert.equal(r.capacities.RECOVER.score, "PASS");
  assert.equal(r.capacities.DECIDE.score, "PASS");
  assert.equal(r.invariants.duplicateEffects, 0, "no duplicate effect");
  assert.equal(r.invariants.stateResurrection, false, "no state resurrection");
});
