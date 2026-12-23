#!/usr/bin/env node
/**
 * G001-P14-R17 — Persistent Assistant Benchmark (Track B): full-panel campaign runner.
 *
 * Runs the COMPLETE PAB panel over the deterministic offline drivers:
 *   P0: PA-01, PA-07, PA-08, PA-09        (scripts/g001-p14-pab-scenarios.mjs)
 *   P1: PA-02, PA-03, PA-04, PA-05, PA-06, PA-10   (p1a + p1b driver files)
 *   P2: PA-11, PA-12                     (scripts/g001-p14-pab-p2-drivers.mjs)
 * and writes the PANEL REPORT (spec section 6): the scenario x capacity matrix,
 * the UNSUPPORTED classification table (reported SEPARATELY, never inside the
 * OI denominator as wins), the evidence artifact index and the run disclosures.
 * NO real inference; NO real channels.
 *
 * Usage: node --experimental-strip-types scripts/g001-p14-pab-campaign.mjs [--out <path>]
 */
import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { runP0Panel } from "./g001-p14-pab-scenarios.mjs";
import { runP1APanel } from "./g001-p14-pab-p1a-drivers.mjs";
import { runP1BPanel } from "./g001-p14-pab-p1b-drivers.mjs";
import { runP2Panel } from "./g001-p14-pab-p2-drivers.mjs";
import { canonicalize } from "../packages/core/src/index.ts";

const CAPACITIES = ["DECIDE", "EXECUTE", "RECOVER", "PERSIST", "AUTHORITY"];

function fingerprint(matrix) {
  return createHash("sha256").update(canonicalize(matrix)).digest("hex").slice(0, 16);
}

async function main() {
  const outIdx = process.argv.indexOf("--out");
  const out = outIdx !== -1 ? process.argv[outIdx + 1] : "/tmp/oi-p14-pab-report.json";
  // Panels run sequentially (the P0 panel drives real chat-server children;
  // concurrent panels would contend for the same venv/runtime resources).
  const panels = [];
  panels.push(await runP0Panel());
  panels.push(await runP1APanel());
  panels.push(await runP1BPanel());
  panels.push(await runP2Panel());
  const matrix = Object.assign({}, ...panels.map((p) => p.matrix));
  const unsupported = Object.assign({}, ...panels.map((p) => p.unsupported));
  const results = [].concat(...panels.map((p) => p.results));
  const ran = results.filter((r) => !r.skipped);
  const skipped = results.filter((r) => r.skipped);

  const report = {
    schema: "oi-p14-pab-report-v1",
    harness: "G001-P14-R17 (Track B full panel: P0 + P1 + P2)",
    generated_at: new Date().toISOString(),
    scenario_pack_fingerprint: fingerprint(matrix),
    capacities: CAPACITIES,
    // Per run: scenario x capacity matrix.
    matrix: matrix,
    // Per scenario: total + invariants + evidence index.
    scenarios: ran.map((r) => ({
      scenarioId: r.scenarioId,
      title: r.title,
      total: r.total,
      invariants: r.invariants,
      capacities: Object.fromEntries(CAPACITIES.map((c) => [c, { score: r.capacities[c].score, evidence: r.capacities[c].evidence }])),
      unsupportedForRaw: r.unsupportedForRaw,
      artifacts: r.artifacts,
      disclosure: r.disclosure,
    })),
    // UNSUPPORTED classification table — reported SEPARATELY (never OI wins).
    unsupported_classification: unsupported,
    skipped: skipped.map((r) => ({ scenarioId: r.scenarioId, reason: r.skipped })),
    // Panel total = conjunction; UNSUPPORTED counts stated separately.
    panel_total: {
      scenarios_ran: ran.length,
      scenarios_pass: ran.filter((r) => r.total === "PASS").length,
      scenarios_partial: ran.filter((r) => r.total === "PARTIAL").length,
      scenarios_fail: ran.filter((r) => r.total === "FAIL").length,
    },
    disclosures: [
      "deterministic drivers over the REAL production primitives (DurableKernel, GrantsStore + AUTH-06 gate, MemoryStore + R09 channel authority, P14 recovery seam, P14 availability seam)",
      "NO real provider inference; NO real WhatsApp/Telegram channels (BLOCKED)",
      "comparisons with RAW are stated ONLY on comparable capacities; an OI pass on an UNSUPPORTED-capacity scenario is 'capability present, RAW not applicable' — NEVER an OI win",
      "frozen contracts A–F, the AUTH-06 dispatch gate and the uncertain_effect guard are NOT altered",
    ],
  };
  writeFileSync(out, JSON.stringify(report, null, 1) + "\n", "utf8");
  console.log(JSON.stringify({ out, panel_total: report.panel_total, matrix: report.matrix, unsupported: report.unsupported_classification }, null, 1));
}

main().catch((err) => { console.error(err); process.exit(1); });
