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
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBridge, startScriptedProvider } from "../../../scripts/tool-eval-bridge.mjs";
import { startModelServer } from "../../../scripts/oi-model-server.mjs";

test("P03-BR-01 original scenario completes through RAW, LEGACY and OI with original scoring", async () => {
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
