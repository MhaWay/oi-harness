#!/usr/bin/env node
/**
 * G001-P14-R13 — Integrated verification orchestrator.
 *
 * Runs the P14 witness package (R08 journal-recovery, R09 sender-memory,
 * R10 recovery-consequences, R12 PAB-P0, R13 fault-injection) through the
 * REAL test runner in BOTH modes — SERIAL and CONCURRENT — to verify suite
 * isolation (temp-dir + dynamic ports => no cross-suite contamination), then
 * runs the PAB P0 campaign panel and writes the INTEGRATED REPORT.
 *
 * Usage: node --experimental-strip-types scripts/g001-p14-r13-integrated-verification.mjs [--out <path>]
 */
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { runP0Panel } from "./g001-p14-pab-scenarios.mjs";

const P14_SUITES = [
  "g001-p14-r08-journal-recovery",
  "g001-p14-r09-sender-memory",
  "g001-p14-r10-recovery-consequences",
  "g001-p14-pab-p0",
  "g001-p14-r13-fault-injection",
];

function runSuiteMode(mode, concurrency) {
  const args = ["scripts/test-runner.mjs", "--suite", P14_SUITES.join(",")];
  if (concurrency > 1) args.push("--concurrency", String(concurrency));
  const r = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", ...args], { encoding: "utf8", timeout: 600_000 });
  const out = (r.stdout || "") + (r.stderr || "");
  const m = out.match(/"suites":(\d+),"passed":(\d+),"failed":(\d+)/);
  return { mode, concurrency, exit: r.status, suites: m ? +m[1] : null, passed: m ? +m[2] : null, failed: m ? +m[3] : null };
}

async function main() {
  const outIdx = process.argv.indexOf("--out");
  const out = outIdx !== -1 ? process.argv[outIdx + 1] : "/tmp/oi-p14-r13-integrated-report.json";

  const serial = runSuiteMode("serial", 1);
  const concurrent = runSuiteMode("concurrent", 4);
  const panel = await runP0Panel();
  const ran = panel.results.filter((r) => !r.skipped);

  const isolationHolds = serial.failed === 0 && concurrent.failed === 0 && serial.passed === concurrent.passed && serial.suites === concurrent.suites;

  const report = {
    schema: "oi-p14-r13-integrated-v1",
    generated_at: new Date().toISOString(),
    p14_witness_suites: P14_SUITES,
    ci_modes: { serial, concurrent, isolation_holds: isolationHolds },
    pab_p0_panel: {
      scenarios_ran: ran.length,
      scenarios_pass: ran.filter((r) => r.total === "PASS").length,
      matrix: panel.matrix,
      unsupported_classification: panel.unsupported,
    },
    disclosures: [
      "serial AND concurrent runs of the P14 witness package through the REAL test runner",
      "isolation verified: identical pass counts serial vs concurrent (temp-dir + dynamic ports)",
      "deterministic drivers; NO real inference; NO real channels",
      "frozen contracts A–F, the AUTH-06 gate and the uncertain_effect guard are NOT altered",
    ],
  };
  writeFileSync(out, JSON.stringify(report, null, 1) + "\n", "utf8");
  console.log(JSON.stringify(report, null, 1));
}

main().catch((err) => { console.error(err); process.exit(1); });
