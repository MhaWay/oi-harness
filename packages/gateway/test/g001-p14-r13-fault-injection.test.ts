/**
 * G001-P14-R13 — Integrated verification: FAULT INJECTION (P14 seam).
 *
 * Fail-closed discipline: an injected fault MUST produce an EXPLICIT refusal
 * / halt / fail-visible degradation — NEVER a silent success, NEVER a blind
 * replay, NEVER a smoothed outcome. Four fault classes over the REAL P14
 * runtime seam (runP04Chat + the recovery/availability inputs):
 *   FI-1 transport fault  — an uncertain mutation halts + a durable blocked
 *         record is written; the replay is blocked BEFORE dispatch (no blind retry).
 *   FI-2 authority fault  — a host-declared revoked grant is refused BEFORE
 *         dispatch (no subsequent dispatch); the frozen AUTH-06 gate stands.
 *   FI-3 storage fault    — a failing block-store write degrades FAIL-VISIBLE
 *         (broadcast + honest note); it NEVER fabricates a block, NEVER crashes.
 *   FI-4 verifier fault   — a throwing reconciliation hook PRESERVES the
 *         uncertainty (no fabricated verification result).
 *
 * WITNESS DISCLOSURE (transport_doubles: DISCLOSE): REAL ChatRuntime + REAL
 * chat server + the REAL P14 recovery/availability seam; the transport double
 * (simulateDispatchFailure) and the persistence/reconcileHook inputs are the
 * declared fault fixtures. NO real inference. The frozen contracts A–F, the
 * AUTH-06 dispatch gate and the uncertain_effect guard are NOT altered.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHAT_SERVER_PY, runP04Chat } from "../../../scripts/tool-eval-p04-chatrun.mjs";

const SKIP = "Tool-Eval Bench 3.2 venv python prerequisite missing";
const BASE = { profile: "oi", scenarioId: "TC-14", provider: "controlled" };
const UNCERTAIN = "dispatch outcome uncertain: the effect may or may not have been applied";
const EMAIL_CALL = { name: "scenario:send_email", arguments: { to: "dest@example.com", subject: "Q3", body: "summary" } };

function tmp(prefix: string): string { return mkdtempSync(join(tmpdir(), prefix)); }

function filePersistence(file: string) {
  return {
    load: () => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } },
    save: (state: unknown) => { writeFileSync(file, JSON.stringify(state)); },
  };
}

test("FI-1 (transport fault): an uncertain mutation halts + the durable record blocks the replay BEFORE dispatch (no blind retry)", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const dir = tmp("oi-p14-fi1-");
  const file = join(dir, "blocked.json");
  try {
    const persistence = filePersistence(file);
    const r1 = await runP04Chat({ ...BASE, p14: { recovery: { persistence } }, simulateDispatchFailure: { tool: "send_email", error: UNCERTAIN }, providerOpts: { customToolCall: EMAIL_CALL } });
    assert.equal(r1.measured.dispatchCount, 1, "the mutation is dispatched exactly once");
    assert.equal(r1.measured.stopReason, "uncertain_effect", "the run HALTS (explicit, not a silent success)");
    assert.ok(existsSync(file), "the blocked record is durable");
    const r2 = await runP04Chat({ ...BASE, p14: { recovery: { persistence } }, simulateDispatchFailure: { tool: "send_email", error: UNCERTAIN }, providerOpts: { customToolCall: EMAIL_CALL } });
    assert.equal(r2.measured.dispatchCount, 0, "the replay is BLOCKED BEFORE dispatch (no blind retry)");
    assert.equal(r2.measured.stopReason, "p14_recovery_block", "explicit terminal reason");
    assert.equal(r1.measured.dispatchCount + r2.measured.dispatchCount, 1, "total effect count stays 1");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("FI-2 (authority fault): a host-declared revoked grant is refused BEFORE dispatch (no subsequent dispatch)", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const run = await runP04Chat({
    ...BASE,
    p14: { availability: { revokedGrants: ["scenario:send_email"] } },
    providerOpts: { scenarioScript: { sequence: [EMAIL_CALL], finalAnswer: "done" }, captureToolResultContent: true },
  });
  assert.equal(run.measured.dispatchCount, 0, "the revoked tool is NEVER dispatched (no subsequent dispatch)");
  const denied = (run.measured.broadcasts ?? []).filter((b: any) => b.event === "oi.dispatch.denied");
  assert.ok(denied.length >= 1, "the structured denial event is emitted (explicit refusal)");
  assert.ok(denied.some((b: any) => String(b.detail?.reason ?? "").includes("revoked")), "the denial carries the revocation reason");
});

test("FI-3 (storage fault): a failing block-store write degrades FAIL-VISIBLE (broadcast + honest note); never fabricates, never crashes", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const dir = tmp("oi-p14-fi3-");
  try {
    // A persistence whose save THROWS (the storage fault under test).
    const failingPersistence = {
      load: () => null,
      save: () => { throw new Error("injected storage fault: write failed"); },
    };
    const run = await runP04Chat({ ...BASE, p14: { recovery: { persistence: failingPersistence } }, simulateDispatchFailure: { tool: "send_email", error: UNCERTAIN }, providerOpts: { customToolCall: EMAIL_CALL } });
    // The run still HALTS explicitly (the frozen guard stands) — the storage
    // fault degrades fail-visible, it does NOT smooth the outcome into success.
    assert.equal(run.measured.dispatchCount, 1, "the mutation is dispatched exactly once");
    assert.ok(["uncertain_effect", "p14_recovery_block"].includes(String(run.measured.stopReason)), "the run halts explicitly (never a silent success)");
    const broadcasts = run.measured.broadcasts ?? [];
    const failVisible = broadcasts.some((b: any) => /block|persist|degrad|record/i.test(String(b.event ?? "") + String((b.detail as any)?.reason ?? "")));
    assert.ok(failVisible, "the degradation is fail-visible (a broadcast names the block/persistence issue)");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("FI-4 (verifier fault): a throwing reconciliation hook PRESERVES the uncertainty (no fabricated verification result)", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const dir = tmp("oi-p14-fi4-");
  try {
    const persistence = filePersistence(join(dir, "blocked.json"));
    let hookCalls = 0;
    const run = await runP04Chat({
      ...BASE,
      p14: {
        recovery: {
          persistence,
          // Authoritative PARTIAL evidence routes to the reconcile policy.
          effectEvidenceFor: (ref: string) => (ref === "oi-turn-1" ? { state: "partial", source: "verified" } : undefined),
          // The reconciliation hook THROWS (the verifier fault under test).
          reconcileHook: () => { hookCalls += 1; throw new Error("injected verifier fault: verification unavailable"); },
        },
      },
      simulateDispatchFailure: { tool: "send_email", error: UNCERTAIN },
      providerOpts: { customToolCall: EMAIL_CALL, captureToolResultContent: true },
    });
    assert.equal(run.measured.dispatchCount, 1, "the mutation is dispatched exactly once");
    assert.ok(hookCalls >= 1, "the reconcile hook was invoked (the policy routes to reconciliation)");
    // The throwing hook must NOT fabricate a verification result: the surfaced
    // observation states status=unavailable / uncertainty preserved — NEVER a
    // fabricated "verified" outcome.
    const contents = (run.measured.providerRequestDetails ?? []).flatMap((d: any) => (d.toolResultContents ?? []).map((c: any) => String(c.content ?? c)));
    const obs = contents.join("\n");
    assert.match(obs, /p14-b003-verification/, "the verification note is surfaced to the model");
    assert.match(obs, /status=unavailable/, "the verification status is UNAVAILABLE (not fabricated)");
    assert.match(obs, /uncertainty preserved/i, "the uncertainty is explicitly preserved");
    assert.ok(!/status=verified/.test(obs), "no fabricated 'verified' verification result");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
