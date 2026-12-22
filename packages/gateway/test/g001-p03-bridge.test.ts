// G-R08-P03 — Tool-Eval execution bridge witness.
//
// Runs ONE ORIGINAL Tool-Eval Bench 3.2 scenario (TC-01) through RAW,
// LEGACY and OI with the benchmark's own CLI, orchestrator, tool execution
// and scoring. DISCLOSED DOUBLES: the upstream provider is a scripted
// transport double; token counts are deterministic estimates. The real
// units under test are the governed relay admission path (GrantsStore
// fail-closed check, governedAt/provenance, accounting), the real stores
// and the original benchmark scoring. No success evidence is manufactured.
// Node --experimental-strip-types: no enums/namespaces/parameter properties.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CLI, runBridge, startScriptedProvider } from "../../../scripts/tool-eval-bridge.mjs";
import { startModelServer } from "../../../scripts/oi-model-server.mjs";

test("P03-BR-01 original scenario completes through RAW, LEGACY and OI with original scoring", async (t) => {
  // P03-R3: the benchmark CLI is an external prerequisite; absence is
  // reported as a skip here and as prerequisite_missing by the runner.
  if (!existsSync(DEFAULT_CLI)) {
    t.skip("Tool-Eval Bench 3.2 CLI prerequisite missing");
    return;
  }
  const outDir = mkdtempSync(join(tmpdir(), "oi-p03-test-"));
  const report: any = await runBridge({ outDir });
  try {
    assert.equal(report.consistency.allCompleted, true);
    assert.equal(report.consistency.identicalAcrossModes, true);
    for (const mode of ["raw", "legacy", "oi"] as const) {
      const scoring = report.modes[mode].scoring;
      assert.equal(scoring.status, "pass", `${mode} scenario status`);
      assert.equal(scoring.points, 2, `${mode} original points`);
      assert.equal(scoring.summary, "Used get_weather with Berlin only.", `${mode} original summary`);
      // Tools executed exactly once, by the benchmark itself.
      assert.equal(scoring.toolCallsMade.length, 1, `${mode} single tool execution`);
      assert.match(String(scoring.toolCallsMade[0]), /get_weather\(location=Berlin\)/);
    }
    const oiTraces: any[] = report.modes.oi.trace;
    assert.ok(oiTraces.length >= 2, "oi trace has turns");
    assert.ok(oiTraces.every((t) => t.decision === "admitted"), "every oi turn admitted");
    assert.ok(oiTraces.every((t) => typeof t.governedAt === "number"), "governedAt recorded");
    assert.ok(oiTraces.every((t) => typeof t.estimatedInputTokens === "number" && t.estimatedInputTokens > 0), "accounting estimate recorded");
    // Sanitized traces: no message content ever leaves the relay.
    for (const t of oiTraces) {
      assert.equal(t.content, undefined);
      assert.equal(t.messages, undefined);
      assert.equal(t.rawBody, undefined);
    }
    // Identical generation limits between legacy and oi on the scenario turns.
    const oiLimits = oiTraces.filter((t) => t.toolCount === 12).map((t) => t.generationLimits);
    const legacyLimits: any[] = report.modes.legacy.trace.filter((t: any) => t.toolCount === 12).map((t: any) => t.generationLimits);
    assert.ok(oiLimits.length >= 1, "scenario turn present");
    assert.deepEqual(oiLimits, legacyLimits);
    assert.equal(report.modes.raw.harness, "none (direct provider)");
    assert.equal(report.modes.legacy.scoring.summary, report.modes.raw.scoring.summary);
    // P03-R2: the shareable report carries no original witness trace; the
    // protected local evidence keeps it with restricted permissions.
    const shared = JSON.parse(readFileSync(join(outDir, "report.json"), "utf-8"));
    assert.equal(shared.modes.raw.scoring.rawLog, undefined);
    assert.equal(shared.modes.oi.scoring.rawLog, undefined);
    const originalPath = join(outDir, "report-original.json");
    assert.ok(existsSync(originalPath), "protected original evidence exists");
    const original = JSON.parse(readFileSync(originalPath, "utf-8"));
    assert.ok(original.modes.oi.scoring.rawLog, "original evidence keeps the raw witness trace");
    // P03-R1: the generation limits ACTUALLY RECEIVED by the controlled
    // provider in RAW mode equal the legacy/OI scenario-turn limits.
    const rawLimits: any = report.modes.raw.measured.rawGenerationLimits;
    const parityLegacy: any[] = report.modes.legacy.trace.filter((t2: any) => t2.toolCount === 12).map((t2: any) => t2.generationLimits);
    assert.ok(Array.isArray(rawLimits) && rawLimits.length >= 1, "raw generation limits captured");
    assert.deepEqual(rawLimits, parityLegacy);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("P03-BR-02 OI admission is fail-closed without an explicit grant", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p03-deny-"));
  const provider = await startScriptedProvider();
  try {
    // No grant is created: the principal holds NO authority.
    const server: any = await startModelServer({ mode: "oi", providerUrl: provider.url, dataDir: dir, principal: "ungranted-principal" });
    try {
      const res = await fetch(server.url + "/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "qwen-test", messages: [{ role: "user", content: "hello" }] }),
      });
      assert.equal(res.status, 403);
      const body: any = await res.json();
      assert.equal(body.error.type, "admission_denied");
      assert.ok(server.traces.some((t: any) => t.decision === "denied"), "denial recorded in trace");
    } finally {
      server.stop();
    }
  } finally {
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P03-BR-03 legacy relay forwards without governance (disclosed baseline)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p03-legacy-"));
  const provider = await startScriptedProvider();
  try {
    const server: any = await startModelServer({ mode: "legacy", providerUrl: provider.url, dataDir: dir, principal: "baseline" });
    try {
      const res = await fetch(server.url + "/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "qwen-test", messages: [{ role: "user", content: "hello" }] }),
      });
      assert.equal(res.status, 200);
      const body: any = await res.json();
      assert.equal(body.choices[0].message.content, "ok");
      assert.ok(server.traces.every((t: any) => t.decision === "forwarded"), "legacy turns forwarded without admission");
      assert.ok(server.traces.every((t: any) => t.estimatedInputTokens === undefined), "legacy records no accounting");
    } finally {
      server.stop();
    }
  } finally {
    provider.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P03-BR-04 relay never fabricates success on provider transport failure", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-p03-fault-"));
  // Reserve a port then close it: the provider is unreachable by construction.
  const probe = await import("node:http");
  const tmp = probe.createServer(() => {});
  await new Promise((r) => tmp.listen(0, "127.0.0.1", r));
  const deadPort = (tmp.address() as any).port;
  tmp.close();
  const grants = new (await import("@o-harness/core")).GrantsStore(dir);
  grants.grant("local", "inference");
  const server: any = await startModelServer({
    mode: "oi",
    providerUrl: `http://127.0.0.1:${deadPort}/v1`,
    dataDir: dir,
    principal: "bridge-operator",
  });
  try {
    const res = await fetch(server.url + "/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "qwen-test", messages: [{ role: "user", content: "hello" }] }),
    });
    assert.equal(res.status, 502);
    const body: any = await res.json();
    assert.equal(body.error.type, "relay_error");
    const last = server.traces[server.traces.length - 1];
    assert.equal(last.outcome, "transport_error");
    assert.equal(last.decision, "admitted");
    assert.ok(!("content" in last) || last.responseContentChars === undefined || last.responseContentChars === 0);
  } finally {
    server.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P04-BR-01 OI exercises validation, correction and governed recovery with original scoring", async (t) => {
  if (!existsSync(DEFAULT_CLI)) {
    t.skip("Tool-Eval Bench 3.2 CLI prerequisite missing");
    return;
  }
  const outDir = mkdtempSync(join(tmpdir(), "oi-p04-test-"));
  const report: any = await runBridge({ profile: "full", modes: ["raw", "oi"], outDir });
  try {
    // Original scoring preserved for the RAW baseline.
    assert.equal(report.modes.raw.scoring.status, "pass");
    const oi = report.modes.oi;
    assert.equal(oi.scoring.status, "pass");
    assert.equal(oi.scoring.points, 2);
    assert.equal(oi.scoring.toolCallsMade.length, 1);
    const trace: any[] = oi.trace;
    const recovered = trace.find((x) => x.recovery);
    const corrected = trace.find((x) => x.correction);
    assert.ok(recovered, "governed bounded retry recorded");
    assert.equal(recovered.recovery.attempts, 2);
    assert.ok(corrected, "governed correction recorded");
    assert.equal(corrected.correction.tool, "get_weather");
    assert.equal(corrected.correction.to, "Berlin");
    assert.equal(corrected.validation.find((v: any) => v.tool === "get_weather").valid, false);
    // Sanitized shared report: decision path visible, raw trace absent.
    const shared = JSON.parse(readFileSync(join(outDir, "report.json"), "utf-8"));
    assert.equal(shared.modes.oi.scoring.rawLog, undefined);
    assert.ok(shared.modes.oi.trace.some((x: any) => x.correction), "decision path visible in shared report");
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});
