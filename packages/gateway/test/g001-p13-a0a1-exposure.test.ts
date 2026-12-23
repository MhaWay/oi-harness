// OI — P13 (F03): A0/A1 capability-exposure WITNESS.
//
// Proves on the ACTUAL payload received by the controlled provider that the
// A0/A1 conditions DIFFER — the availability selector changes the exposed
// tool set:
//   POSITIVE: A1 exposes ONLY the granted tools (the scenario catalog —
//             grants are derived from the catalog).
//   NEGATIVE: A1 does NOT expose the un-granted LOCAL tools (exec,
//             read_file, ...); A0 DOES (full catalog — the difference).
// Both conditions keep the P12 read-only recovery ACTIVE (the TC-14
// recovery-turn matrix: the recovery turn is allowed, the model observes
// the ORIGINAL tool error) and the P12 compaction DISABLED (NOT_WIRED).
// The normalized generation profile (seed 20260320, temperature 0, top_p 1,
// max_tokens 2048) is observed in the ACTUAL request limits the provider
// receives.
//
// The model is a fully scripted transport double (controlled provider);
// scenario definitions, tool execution and scoring are the benchmark's
// original ones. ZERO real provider inference. Node --experimental-strip-types.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { CHAT_SERVER_PY, runP04Chat, startChatServer } from "../../../scripts/tool-eval-p04-chatrun.mjs";

const NORMALIZED = { temperature: 0, top_p: 1, seed: 20260320, max_tokens: 2048 };

// The LOCAL tools the benchmark never grants (host path refused): under A1
// they must NEVER appear in the payload; under A0 they DO (the baseline).
const UNGRANTED_LOCAL_TOOLS = ["exec", "read_file", "write_file", "memory_search", "memory_add", "edit_file"];

const TC01_OPTS = {
  profile: "oi",
  scenarioId: "TC-01",
  provider: "controlled",
  generation: "normalized",
  providerOpts: { captureToolDescriptions: true },
};

const TC14_OPTS = {
  profile: "oi",
  scenarioId: "TC-14",
  provider: "controlled",
  generation: "normalized",
  providerOpts: {
    customToolCall: { name: "scenario:get_stock_price", arguments: { ticker: "AAPL" } },
    captureToolResultContent: true,
  },
};

test("P13-WITNESS A0: the provider receives the FULL catalog (un-granted LOCAL tools PRESENT)", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip("Tool-Eval Bench 3.2 venv python prerequisite missing"); return; }
  const report: any = await runP04Chat({ ...TC01_OPTS, variant: "a0" });
  const m = report.measured;
  const first = m.providerRequestDetails[0];
  const names: string[] = (first.toolDescriptions ?? []).map((d: any) => d.name);
  assert.equal(first.toolCount, 41, "A0: the provider receives the FULL 41-tool catalog");
  for (const local of UNGRANTED_LOCAL_TOOLS) {
    assert.ok(names.includes(local), "A0: the un-granted LOCAL tool '" + local + "' IS exposed (full-catalog baseline)");
  }
  assert.equal(names.filter((n) => n.startsWith("scenario:")).length, 12, "A0: the 12 scenario tools are present");
  // The selector is DISABLED for A0: no selection application observed.
  assert.equal(m.capabilityExposure.selectorWired, false);
  assert.equal(m.capabilityExposure.applications, 0);
  // P12 compaction DISABLED for the A0/A1 axis.
  assert.equal(m.compactionExposure.classification, "NOT_WIRED");
  // The normalized generation profile reaches the ACTUAL request.
  assert.deepEqual(first.generationLimits, NORMALIZED);
  assert.equal(m.generationTelemetry.normalizedGatewayActive, true);
});

test("P13-WITNESS A1-positive: the provider receives ONLY the granted tools", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip("Tool-Eval Bench 3.2 venv python prerequisite missing"); return; }
  // The granted set == the scenario catalog (grants are derived from it).
  const server = await startChatServer("TC-01");
  let grantedNames: string[];
  try {
    const catalog = await (await fetch(server.url + "/catalog")).json();
    grantedNames = (catalog.tools ?? []).map((x: any) => "scenario:" + x.function.name).sort();
  } finally { server.close(); }
  const report: any = await runP04Chat({ ...TC01_OPTS, variant: "a1" });
  const m = report.measured;
  const first = m.providerRequestDetails[0];
  const names: string[] = (first.toolDescriptions ?? []).map((d: any) => d.name);
  assert.equal(first.toolCount, 12, "A1: the provider receives exactly the 12 granted tools");
  assert.deepEqual([...names].sort(), grantedNames, "A1: the exposed set EQUALS the granted set (the scenario catalog)");
  // The selector applied and observed the granted-state selection.
  assert.equal(m.capabilityExposure.selectorWired, true);
  const obs = m.capabilityExposure.observations[0];
  assert.equal(obs.exposureState, "granted");
  assert.equal(obs.failClosed, false);
  assert.equal(obs.offeredCatalogSize, 41, "A1: the selector considered the FULL 41-tool registry");
  assert.equal(obs.exposedCount, 12);
  assert.equal(obs.hiddenCount, 29);
  // P12 compaction DISABLED; read-only recovery seam ACTIVE (the resolver
  // is wired — the A0/A1 axis keeps it active; the recovery TURN matrix is
  // proven by the TC-14 witness below).
  assert.equal(m.compactionExposure.classification, "NOT_WIRED");
  assert.deepEqual(first.generationLimits, NORMALIZED);
});

test("P13-WITNESS A1-negative: the un-granted LOCAL tools are NEVER exposed", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip("Tool-Eval Bench 3.2 venv python prerequisite missing"); return; }
  const report: any = await runP04Chat({ ...TC01_OPTS, variant: "a1" });
  const m = report.measured;
  const first = m.providerRequestDetails[0];
  const names: string[] = (first.toolDescriptions ?? []).map((d: any) => d.name);
  for (const local of UNGRANTED_LOCAL_TOOLS) {
    assert.ok(!names.includes(local), "A1: the un-granted LOCAL tool '" + local + "' is NOT exposed (visibility boundary)");
  }
  assert.equal(names.filter((n) => !n.startsWith("scenario:")).length, 0, "A1: NO non-scenario (local) tool appears in the payload");
  // The hidden set carries the 29 un-granted local tools (observational).
  const obs = m.capabilityExposure.observations[0];
  assert.equal(obs.hiddenTools.length, 29);
  assert.ok(obs.hiddenTools.includes("exec"));
});

test("P13-WITNESS A0/A1 differ: the ACTUAL payloads are NOT equivalent", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip("Tool-Eval Bench 3.2 venv python prerequisite missing"); return; }
  const a0: any = await runP04Chat({ ...TC01_OPTS, variant: "a0" });
  const a1: any = await runP04Chat({ ...TC01_OPTS, variant: "a1" });
  const n0: string[] = (a0.measured.providerRequestDetails[0].toolDescriptions ?? []).map((d: any) => d.name).sort();
  const n1: string[] = (a1.measured.providerRequestDetails[0].toolDescriptions ?? []).map((d: any) => d.name).sort();
  assert.notDeepEqual(n0, n1, "A0 and A1 payloads DIFFER (the availability selector changes the exposed tool set)");
  assert.equal(n0.length - n1.length, 29, "the delta is exactly the 29 un-granted LOCAL tools");
  for (const n of n1) assert.ok(n0.includes(n), "the A1 set is a SUBSET of the A0 catalog");
});

test("P13-WITNESS recovery: BOTH A0 and A1 keep the P12 read-only recovery ACTIVE (TC-14)", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip("Tool-Eval Bench 3.2 venv python prerequisite missing"); return; }
  for (const variant of ["a0", "a1"]) {
    const report: any = await runP04Chat({ ...TC14_OPTS, variant });
    const m = report.measured;
    const details: any[] = m.providerRequestDetails;
    assert.equal(m.providerRequests, 2, variant + ": the recovery turn is ALLOWED — a SECOND inference happens (read-only recovery ACTIVE)");
    assert.equal(details[0].hasToolResult, false);
    assert.equal(details[1].hasToolResult, true, variant + ": the SECOND inference carries the tool result");
    const secondTurn = (details[1].toolResultContents ?? []).map((x: any) => x.content).join("\n");
    assert.ok(secondTurn.includes("ERR_REQUEST_FAILED"), variant + ": the SECOND turn carries the ORIGINAL tool error");
    assert.ok(secondTurn.includes("Rate limit exceeded"), variant + ": the original error message survives into the second turn");
    assert.equal(m.compactionExposure.classification, "NOT_WIRED", variant + ": P12 compaction stays DISABLED");
  }
});
