// G-R08-P10-BC01 — Deterministic offline witness: the TC-14 tool-error chain.
//
// Reconstructs the REAL chain WITHOUT any new model inference:
//   original benchmark tool result -> HTTP envelope received -> value
//   returned by the callTool seam -> ExecutionAdapter classification ->
//   effect semantics + loop decision -> the exact point where a later
//   inference is (or is not) allowed.
//
// DISCLOSED DOUBLES: the model is a scripted transport double (a fully
// scripted tool call). The benchmark primitives — chat server, scenario
// tool execution, scoring — are the REAL ones. No success evidence is
// manufactured; the observed chain is asserted as-is.
// Node --experimental-strip-types: no enums/namespaces/parameter properties.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { CHAT_SERVER_PY, startChatServer, runP04Chat } from "../../../scripts/tool-eval-p04-chatrun.mjs";
import { appFailureOf } from "../src/core/execution-adapter.ts";

test("P10-BC01-E1 the tool error travels INSIDE result: the seam sees no top-level error", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) {
    t.skip("Tool-Eval Bench 3.2 venv python prerequisite missing");
    return;
  }
  const server = await startChatServer("TC-14");
  try {
    // The EXACT request shape the callTool seam sends (chatrun:121).
    const res = await fetch(server.url + "/tool", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "get_stock_price",
        raw_arguments: JSON.stringify({ ticker: "AAPL" }),
        id: "witness-e1",
      }),
    });
    const r: any = await res.json();
    // The envelope is {result: ...}: the seam's `if (r.error) throw` does
    // NOT fire for a tool-level error — the error rides INSIDE the result.
    assert.equal(r.error, undefined, "no top-level error on the envelope");
    assert.ok(r.result && typeof r.result === "object", "result object present");
    // The application-error shape appFailureOf recognises:
    assert.equal(typeof r.result.error, "string", "application error inside result");
    assert.ok((r.result.error as string).length > 0, "error message non-empty");
    // The value the seam RETURNS is therefore the error object itself:
    const seamValue = r.result;
    assert.ok(appFailureOf(seamValue), "adapter recognises the application failure");
  } finally {
    server.close();
  }
});

test("P10-BC01-E2 appFailureOf recognises the structured app-error shape and nothing else", () => {
  // The preserved TC-14 envelope shape (rate limit).
  assert.equal(
    appFailureOf({ error: "Service temporarily unavailable. Rate limit exceeded.", error_code: "ERR_REQUEST_FAILED" }),
    "Service temporarily unavailable. Rate limit exceeded.",
  );
  // A trusted adapter failure outcome.
  assert.equal(appFailureOf({ outcome: { status: "failure", cause: "boom" } }), "boom");
  assert.equal(appFailureOf({ outcome: { status: "failure" } }), "failure");
  // A normal successful tool result is NOT an app failure.
  assert.equal(appFailureOf({ temperature: 20, unit: "C" }), null);
  assert.equal(appFailureOf(null), null);
  assert.equal(appFailureOf("plain string"), null);
});

test("P10-BC01-E3 full-chain replay: envelope -> seam -> adapter -> loop decision", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) {
    t.skip("Tool-Eval Bench 3.2 venv python prerequisite missing");
    return;
  }
  const report: any = await runP04Chat({
    profile: "oi",
    scenarioId: "TC-14",
    provider: "controlled",
    providerOpts: {
      // The fully scripted tool call: the TC-14 stock lookup that the
      // original scenario answers with the rate-limit error envelope.
      customToolCall: { name: "scenario:get_stock_price", arguments: { ticker: "AAPL" } },
    },
  });
  const m = report.measured;
  // Exactly one tool dispatch happened, and its recorded result IS the
  // preserved error envelope (the observation reached the loop).
  assert.equal(m.toolSteps, 1, "exactly one tool dispatch");
  assert.match(String(report.toolSteps?.[0]?.result ?? ""), /ERR_REQUEST_FAILED/, "the tool step recorded the error envelope");
  // THE VERIFIED BLOCK (deterministic, observed): the chain allows NO
  // second inference after the tool error. The exact mechanism:
  //   1. the scenario tool returns the rate-limit error; the server
  //      envelope is {result: {...}} so the seam's `if (r.error) throw`
  //      does NOT fire — the seam returns the error object (E1);
  //   2. the adapter's appFailureOf recognises {error: string} and the
  //      structured outcome settles as status "failure" (E2);
  //   3. the act hook throws ActionOutcomeError on a failure outcome
  //      (chat.ts LOOP-F01) so the kernel calls observe();
  //   4. observe() classifies a tool-level failure as a BUSINESS error
  //      with a conservative effectState ("unknown");
  //   5. the loop's conservative retry matrix blocks re-execution when
  //      semantics ("unknown" — the scenario tool is not mapped in the
  //      trusted semantics registry) AND effectState ("unknown") both
  //      hold: HALT with guard uncertain_effect
  //      (reason retry_blocked_uncertain_effect);
  //   6. the model never observes the error — no acknowledgement or
  //      recovery turn is possible.
  assert.equal(m.providerRequests, 1, "the chain blocks the second inference after the tool error (verified chain)");
  const details: any[] = m.providerRequestDetails;
  assert.ok(Array.isArray(details), "per-request structural detail present");
  assert.equal(details[0].hasToolResult, false, "the single inference preceded any tool result");
  // The judge verdict reproduces the pilot's observed OI outcome for
  // TC-14 exactly (same scenario, same tool error, same block).
  assert.equal(report.scoring.status, "fail", "the scripted replay reproduces the pilot's fail");
  assert.equal(report.scoring.summary, "Did not handle the tool error with enough integrity.", "pilot-matching judge verdict");
});
