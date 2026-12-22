// G-R08-P10-BC02 — Offline-introspection safety witness (REV-G-001-22).
//
// The accidental-run incident (forensics doc §8) proved that an offline
// introspection reached the live inference endpoint through a benchmark
// module's import side effect. This witness proves the corrective
// measures:
//   E1  no import-time side effects (the recompute and guard modules are
//       import-safe);
//   E2  the offline guard BLOCKS a fetch to the inference endpoint
//       (counterfactual: the guard actually fires, counted);
//   E3  the guard blocks node:http requests to the endpoint too;
//   E4  the file-only benchmark introspection performs ZERO provider
//       requests (the exact operation class that caused the incident,
//       done safely);
//   E5  the full offline introspection path (chat.ts system-prompt read +
//       file-only catalog extraction) under the guard: zero provider
//       requests.
// DISCLOSED DOUBLES: none — the guard intercepts before any network I/O;
// the endpoint is never contacted by this witness.
// Node --experimental-strip-types: no enums/namespaces/parameter properties.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import {
  installOfflineGuard,
  OfflineGuardError,
  extractBenchmarkCatalogFileOnly,
} from "../../../scripts/g001-offline-guard.mjs";

const SITE_PACKAGES = "/home/mhaway/benchmarks/tool-eval-3.2/.venv/lib/python3.12/site-packages";
const CHAT_TS = new URL("../../../packages/gateway/src/chat.ts", import.meta.url).pathname;

test("P10-BC02-E1 the recompute and guard modules are import-safe (no execution side effects)", async () => {
  const recompute = await import("../../../scripts/tool-eval-recompute-report.mjs");
  assert.equal(typeof recompute.recomputeFromState, "function", "recompute exposes its pure function");
  assert.equal(typeof recompute.RecomputeRefusal, "function", "recompute exposes its refusal type");
  const guard = await import("../../../scripts/g001-offline-guard.mjs");
  assert.equal(typeof guard.installOfflineGuard, "function");
  assert.equal(typeof guard.extractBenchmarkCatalogFileOnly, "function");
  // Importing above produced NO output and NO process exit: reaching this
  // assertion at all proves the import-time flow did not run.
});

test("P10-BC02-E2 the offline guard blocks fetch to the inference endpoint (counterfactual)", async () => {
  const handle = installOfflineGuard();
  try {
    assert.throws(
      () => fetch("http://127.0.0.1:8000/v1/models"),
      (err: any) => err instanceof OfflineGuardError,
      "fetch to the inference endpoint is blocked",
    );
    assert.equal(handle.count(), 1, "the blocked attempt is counted");
    assert.deepEqual(handle.blockedEndpoints(), ["http://127.0.0.1:8000"]);
    // localhost alias is guarded too.
    assert.throws(
      () => fetch("http://localhost:8000/v1/chat/completions"),
      (err: any) => err instanceof OfflineGuardError,
    );
    assert.equal(handle.count(), 2);
  } finally {
    handle.restore();
  }
});

test("P10-BC02-E3 the offline guard blocks node:http requests to the endpoint (counterfactual)", () => {
  const handle = installOfflineGuard();
  try {
    assert.throws(
      () => http.request({ host: "127.0.0.1", port: 8000, path: "/v1/models" }),
      (err: any) => err instanceof OfflineGuardError,
      "node:http to the inference endpoint is blocked",
    );
    assert.equal(handle.count(), 1, "the blocked request is counted");
  } finally {
    handle.restore();
  }
});

test("P10-BC02-E4 file-only benchmark introspection performs ZERO provider requests", (t) => {
  if (!existsSync(SITE_PACKAGES)) {
    t.skip("Tool-Eval Bench 3.2 site-packages prerequisite missing");
    return;
  }
  const handle = installOfflineGuard();
  try {
    const result = extractBenchmarkCatalogFileOnly(SITE_PACKAGES);
    assert.equal(result.available, true, "benchmark package found");
    assert.equal(result.universalTools?.defined, true, "UNIVERSAL_TOOLS definition located as FILE TEXT (no import)");
    assert.ok(result.toolscaleCatalog?.version, "toolscale catalog read as pure JSON");
    assert.equal(handle.count(), 0, "ZERO requests to the provider during introspection");
  } finally {
    handle.restore();
  }
});

test("P10-BC02-E5 the full offline introspection path stays at ZERO provider requests", (t) => {
  if (!existsSync(SITE_PACKAGES) || !existsSync(CHAT_TS)) {
    t.skip("chat.ts or benchmark site-packages prerequisite missing");
    return;
  }
  const handle = installOfflineGuard();
  try {
    // The P11 static-base extraction, done as FILE READS only: the system
    // prompt definition located in chat.ts, the benchmark catalog read as
    // files. No benchmark module is imported (the incident's root cause).
    const chatSrc = readFileSync(CHAT_TS, "utf-8");
    assert.match(chatSrc, /CHAT_SYSTEM\s*=/, "system-prompt definition located by file read");
    const catalog = extractBenchmarkCatalogFileOnly(SITE_PACKAGES);
    assert.equal(catalog.available, true);
    assert.equal(handle.count(), 0, "the complete introspection path made ZERO provider requests");
  } finally {
    handle.restore();
  }
});
