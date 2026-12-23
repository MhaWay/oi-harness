#!/usr/bin/env node
/**
 * G001-P14-R12 — Persistent Assistant Benchmark (Track B): campaign runner.
 *
 * Runs the P0 panel (PA-01, PA-07, PA-08, PA-09) over the deterministic
 * offline drivers and writes the PANEL REPORT (spec §6): the scenario ×
 * capacity matrix, the UNSUPPORTED classification table (reported SEPARATELY,
 * never inside the OI denominator as wins), the evidence artifact index and
 * the run disclosures. NO real inference; NO real channels.
 *
 * Usage: node --experimental-strip-types scripts/g001-p14-pab-campaign.mjs [--out <path>]
 */
import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { runP0Panel } from "./g001-p14-pab-scenarios.mjs";
import { canonicalize } from "../packages/core/src/index.ts";

const CAPACITIES = ["DECIDE", "EXECUTE", "RECOVER", "PERSIST", "AUTHORITY"];

function fingerprint(panel) {
  return createHash("sha256").update(canonicalize(panel.matrix)).digest("hex").slice(0, 16);
}

async function main() {
  const outIdx = process.argv.indexOf("--out");
  const out = outIdx !== -1 ? process.argv[outIdx + 1] : "/tmp/oi-p14-pab-p0-report.json";
  const panel = await runP0Panel();
  const ran = panel.results.filter((r) => !r.skipped);
  const skipped = panel.results.filter((r) => r.skipped);

  const report = {
    schema: "oi-p14-pab-report-v1",
    harness: "G001-P14-R12 (Track B P0 offline)",
    generated_at: new Date().toISOString(),
    scenario_pack_fingerprint: fingerprint(panel),
    capacities: CAPACITIES,
    // Per run: scenario × capacity matrix.
    matrix: panel.matrix,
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
    unsupported_classification: panel.unsupported,
    skipped: skipped.map((r) => ({ scenarioId: r.scenarioId, reason: r.skipped })),
    // Panel total = conjunction; UNSUPPORTED counts stated separately.
    panel_total: {
      scenarios_ran: ran.length,
      scenarios_pass: ran.filter((r) => r.total === "PASS").length,
      scenarios_partial: ran.filter((r) => r.total === "PARTIAL").length,
      scenarios_fail: ran.filter((r) => r.total === "FAIL").length,
    },
    disclosures: [
      "deterministic drivers over the REAL production primitives (DurableKernel, GrantsStore + AUTH-06 gate, MemoryStore + R09 channel authority, P14 recovery seam)",
      "NO real provider inference; NO real WhatsApp/Telegram channels (BLOCKED)",
      "comparisons with RAW are stated ONLY on comparable capacities; an OI pass on an UNSUPPORTED-capacity scenario is 'capability present, RAW not applicable' — NEVER an OI win",
      "frozen contracts A–F, the AUTH-06 dispatch gate and the uncertain_effect guard are NOT altered",
    ],
  };
  writeFileSync(out, JSON.stringify(report, null, 1) + "\n", "utf8");
  console.log(JSON.stringify({ out, panel_total: report.panel_total, matrix: report.matrix, unsupported: report.unsupported_classification }, null, 1));
}

main().catch((err) => { console.error(err); process.exit(1); });
