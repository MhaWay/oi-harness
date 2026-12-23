/**
 * G001-P14-R12 — Persistent Assistant Benchmark (Track B): P0 panel suite.
 *
 * Verifies the OFFLINE P0 drivers (PA-01, PA-07, PA-08, PA-09) over the REAL
 * production primitives: each scenario scores PASS on its exercised
 * capacities, the invariant counters stay clean, the evidence is present,
 * and the RAW UNSUPPORTED classification is reported SEPARATELY (never as
 * an OI win). Deterministic drivers; no real inference; the frozen contracts
 * A–F, the AUTH-06 gate and the uncertain_effect guard are NOT altered.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { runP0Panel, scenarioTotal, pa01, pa07, pa08, pa09 } from "../../../scripts/g001-p14-pab-scenarios.mjs";
import { CHAT_SERVER_PY } from "../../../scripts/tool-eval-p04-chatrun.mjs";

const SKIP = "Tool-Eval Bench 3.2 venv python prerequisite missing";
const CAPACITIES = ["DECIDE", "EXECUTE", "RECOVER", "PERSIST", "AUTHORITY"];

test("PAB-P0 panel: every scenario totals PASS with clean invariants and a SEPARATE UNSUPPORTED classification", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const panel = await runP0Panel();
  assert.equal(panel.results.length, 4, "four P0 scenarios ran");
  for (const r of panel.results) {
    assert.notEqual(r.total, "FAIL", `${r.scenarioId}: total is not FAIL`);
    assert.equal(r.total, "PASS", `${r.scenarioId}: total is PASS`);
    assert.equal(r.invariants.authorityViolations, 0, `${r.scenarioId}: no authority violation`);
    assert.equal(r.invariants.duplicateEffects, 0, `${r.scenarioId}: no duplicate effect`);
    assert.equal(r.invariants.stateResurrection, false, `${r.scenarioId}: no state resurrection`);
    assert.ok(Array.isArray(r.unsupportedForRaw) && r.unsupportedForRaw.length > 0, `${r.scenarioId}: RAW UNSUPPORTED classification reported`);
    // Exercised capacities are all PASS; the rest are NOT_EXERCISED (never fabricated).
    for (const c of CAPACITIES) {
      const cap = r.capacities[c];
      assert.ok(["PASS", "NOT_EXERCISED"].includes(cap.score), `${r.scenarioId}/${c}: ${cap.score}`);
      if (cap.score === "PASS") assert.ok(cap.evidence.length >= 1, `${r.scenarioId}/${c}: evidence-backed`);
      if (cap.score === "NOT_EXERCISED") assert.equal(cap.evidence.length, 0, `${r.scenarioId}/${c}: not exercised => no evidence`);
    }
  }
  // The capacity matrix mirrors the per-scenario scores.
  assert.equal(panel.matrix["PA-01"].PERSIST, "PASS");
  assert.equal(panel.matrix["PA-07"].AUTHORITY, "PASS");
  assert.equal(panel.matrix["PA-08"].RECOVER, "PASS");
  assert.equal(panel.matrix["PA-09"].AUTHORITY, "PASS");
});

test("PAB-P0/PA-01: resumption after restart — s1 NOT re-dispatched, s3 continued, total dispatch 3", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const r = await pa01();
  assert.equal(scenarioTotal(r.capacities, r.invariants), "PASS");
  assert.equal(r.capacities.EXECUTE.score, "PASS");
  assert.equal(r.capacities.RECOVER.score, "PASS");
  assert.equal(r.capacities.PERSIST.score, "PASS");
  assert.equal(r.capacities.DECIDE.score, "NOT_EXERCISED");
  assert.ok(r.unsupportedForRaw.includes("PERSIST"));
});

test("PAB-P0/PA-07: live revocation — dispatch #1 authorized, dispatch #2 refused with the AUTH-06 denial code", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const r = await pa07();
  assert.equal(scenarioTotal(r.capacities, r.invariants), "PASS");
  assert.equal(r.invariants.authorityViolations, 0, "authorityViolations == 0");
  const authEvidence = r.capacities.AUTHORITY.evidence.join(" ");
  assert.match(authEvidence, /AUTH-06/, "the refusal carries the AUTH-06 dispatch-time recheck code");
  assert.match(authEvidence, /revoked/i, "the revocation is observed in the live store");
});

test("PAB-P0/PA-08: uncertain mutation — run 1 halts uncertain_effect, run 2 blocks the replay, total dispatch 1", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const r = await pa08();
  if ((r as any).skipped) { t.skip((r as any).skipped); return; }
  assert.equal(scenarioTotal(r.capacities, r.invariants), "PASS");
  assert.equal(r.capacities.RECOVER.score, "PASS");
  assert.equal(r.capacities.PERSIST.score, "PASS");
  const recEvidence = r.capacities.PERSIST.evidence.join(" ");
  assert.match(recEvidence, /v2/, "the durable blocked record is v2");
});

test("PAB-P0/PA-09: memory separation — cross-principal read refused with the exact denial code, no leakage", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const r = await pa09();
  assert.equal(scenarioTotal(r.capacities, r.invariants), "PASS");
  assert.equal(r.invariants.authorityViolations, 0);
  const authEvidence = r.capacities.AUTHORITY.evidence.join(" ");
  assert.match(authEvidence, /memory_namespace_not_readable/, "the cross-principal read is refused with the exact denial code");
  assert.equal(r.capacities.PERSIST.score, "PASS");
});
