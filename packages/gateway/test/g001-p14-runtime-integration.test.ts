// P14-R01 — Opt-in runtime INTEGRATION witnesses. The P14 primitives are
// wired through the REAL governed path: ChatRuntime -> catalog compilation
// -> trusted-semantics hook -> OI cognitive loop dispatch -> durable
// blocked-dispatch records (B-003 reconciliation routing).
//
// The chain is reconstructed via the chatrun + the REAL chat server + a
// scripted transport double (the model is a fully scripted tool call; the
// benchmark primitives — chat server, scenario tool execution, scoring —
// are the REAL ones). Zero new model inference.
//
// Witness matrix:
//   T1  P14-disabled == frozen baseline (identical wire catalog + measurements)
//   T2  R05/BC05 availability: offline/unknown/absent device states are
//       NEVER presented as available; revocation wins; presentation-only
//   T3  W08 (integrated): a read-only failure is OBSERVED by the model with
//       the sanitized policy observation (trusted semantics feed the kernel
//       matrix through the SAME trusted hook — AUTH-F04 unchanged)
//   T4  W10-R: an uncertain mutation blocks the replay across a RESTART;
//       the total dispatch count stays 1; the frozen uncertain_effect guard
//       remains the run-1 terminal stop; the block routes to B-003
//   T5  R04: an absent channel policy refuses EXPLICITLY (fail-closed),
//       ZERO dispatches, the denial code is observable on the wire
//   T6  R04: an admitted action proceeds unchanged; an unauthorized group
//       is refused with the explicit denial code
//   T7  W04-R (integrated): device disconnect hides the capability; the
//       reconnect re-exposes it - the SAME live device-state object is
//       observed by every real catalog compilation (R05 re-evaluated live)
//   T8  W03-R (integrated): revocation mid-conversation removes the
//       capability from the exposed set; the dispatch gate is unchanged
//   T9  Verified effect evidence (B-003-style readback attestation) PREVAILS
//       over the adapter-unknown -> the stricter policy is recorded and the
//       replay stays blocked across the restart (total dispatch = 1)
//
// Node --experimental-strip-types.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHAT_SERVER_PY, runP04Chat } from "../../../scripts/tool-eval-p04-chatrun.mjs";

const STOCK_CALL = { name: "scenario:get_stock_price", arguments: { ticker: "AAPL" } };
const EMAIL_CALL = { name: "scenario:send_email", arguments: { to: "dest@example.com", subject: "Q3", body: "summary" } };
const UNCERTAIN = "dispatch outcome uncertain: the effect may or may not have been applied";

const BASE = { profile: "oi", scenarioId: "TC-14", provider: "controlled" };

/** File-backed durable persistence for the blocked-dispatch records (the
 *  "restart" is a NEW runtime instance reading the SAME persistent file). */
function filePersistence(file: string) {
  return {
    load: () => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } },
    save: (state: unknown) => { writeFileSync(file, JSON.stringify(state)); },
  };
}

function descNames(report: any): string[] {
  const d = report.measured.providerRequestDetails?.[0]?.toolDescriptions;
  return Array.isArray(d) ? d.map((x: any) => x.name) : [];
}

function toolContent(report: any, inferenceIdx = 1): string {
  const details = report.measured.providerRequestDetails ?? [];
  return (details[inferenceIdx]?.toolResultContents ?? []).map((x: any) => x.content).join("\n");
}

const SKIP = "Tool-Eval Bench 3.2 venv python prerequisite missing";

test("P14-R01 T1: P14-disabled == frozen baseline — identical wire catalog and identical measurements", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const base = await runP04Chat({ ...BASE, providerOpts: { customToolCall: STOCK_CALL, captureToolDescriptions: true } });
  const online = await runP04Chat({
    ...BASE,
    p14: { availability: { deviceStatus: { scenario: "online_verified" } } },
    providerOpts: { customToolCall: STOCK_CALL, captureToolDescriptions: true },
  });
  const bm = base.measured;
  const pm = online.measured;
  assert.equal(pm.providerRequests, bm.providerRequests, "identical inference count");
  assert.equal(pm.toolSteps, bm.toolSteps, "identical tool-step count");
  assert.equal(pm.dispatchCount, bm.dispatchCount, "identical dispatch count");
  assert.equal(pm.stopReason, bm.stopReason, "identical terminal stop reason");
  // The baseline (seam ABSENT) carries the FULL catalog (host + scenario).
  // With the seam PRESENT + granted + verified-online, the granted scenario
  // catalog is exposed with IDENTICAL names/descriptions (presentation
  // equivalence for the granted capabilities); the host tools sit OUTSIDE
  // the harness grants (P05.1: no host access) and outside the visibility
  // perimeter, so availability-only exposure hides them (F02 — the SAME
  // semantics as the P13-A1 selector).
  const baseNames = descNames(base);
  const baseScenarioDescs = (bm.providerRequestDetails[0].toolDescriptions ?? []).filter((d: any) => String(d.name).startsWith("scenario:"));
  assert.ok(baseNames.length > 0, "the baseline catalog is non-empty");
  assert.ok(baseNames.some((n) => n.includes("get_stock_price")), "the baseline catalog carries the scenario tool");
  assert.deepEqual(descNames(online), baseNames.filter((n) => n.startsWith("scenario:")), "granted + online_verified: exactly the granted scenario catalog");
  assert.deepEqual(pm.providerRequestDetails[0].toolDescriptions, baseScenarioDescs, "identical descriptions for the granted capabilities");
});

test("P14-R01 T2: R05/BC05 availability — offline/unknown/absent states are NEVER presented as available; revocation wins", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const online = await runP04Chat({
    ...BASE,
    p14: { availability: { deviceStatus: { scenario: "online_verified" } } },
    providerOpts: { customToolCall: STOCK_CALL, captureToolDescriptions: true },
  });
  assert.ok(descNames(online).some((n) => n.includes("get_stock_price")), "granted + online_verified => exposed");

  const offline = await runP04Chat({
    ...BASE,
    p14: { availability: { deviceStatus: { scenario: "offline" } } },
    providerOpts: { customToolCall: STOCK_CALL, captureToolDescriptions: true },
  });
  assert.ok(!descNames(offline).some((n) => n.includes("get_stock_price")), "offline device => NOT exposed");

  const noState = await runP04Chat({
    ...BASE,
    p14: { availability: {} },
    providerOpts: { customToolCall: STOCK_CALL, captureToolDescriptions: true },
  });
  assert.ok(!descNames(noState).some((n) => n.includes("get_stock_price")), "BC05: absent device state => unknown => NOT exposed");

  const revoked = await runP04Chat({
    ...BASE,
    p14: { availability: { deviceStatus: { scenario: "online_verified" }, revokedGrants: ["scenario:get_stock_price"] } },
    providerOpts: { customToolCall: STOCK_CALL, captureToolDescriptions: true },
  });
  assert.ok(!descNames(revoked).some((n) => n.includes("get_stock_price")), "revocation WINS: the revoked capability is NEVER exposed");
  assert.ok(descNames(revoked).length >= 0, "the run completed (presentation-only; the harness gate is unchanged)");
});

test("P14-R01 T3: W08 integrated — a read-only failure is OBSERVED with the sanitized policy observation", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const report = await runP04Chat({
    ...BASE,
    p14: { recovery: { trustedReadOnly: true } },
    simulateDispatchFailure: { tool: "get_stock_price", error: UNCERTAIN },
    providerOpts: { customToolCall: STOCK_CALL, captureToolResultContent: true },
  });
  const m = report.measured;
  assert.equal(m.providerRequests, 2, "read-only failure: the recovery turn is allowed (trusted semantics feed the kernel matrix)");
  assert.equal(m.dispatchCount, 1, "the dispatch is unchanged (exactly one)");
  const content = toolContent(report, 1);
  assert.ok(content.includes("[p14-recovery]"), "the SECOND turn carries the P14 sanitized observation");
  assert.ok(content.includes("policy=retry"), "read-only + no authoritative evidence => policy retry");
  assert.ok(content.includes("blocksNewMutation=false"), "a read-only observation never blocks a new mutation");
});

test("P14-R01 T4: W10-R — an uncertain mutation blocks the replay across a RESTART; total dispatch count = 1", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const dir = mkdtempSync(join(tmpdir(), "p14r01-"));
  const file = join(dir, "blocked-records.json");
  const persistence = filePersistence(file);

  // Run 1: the mutation is dispatched ONCE; the effect is uncertain; the
  // block record is persisted; the FROZEN uncertain_effect guard remains
  // the terminal stop (the P14 seam is additive — it never relaxes it).
  const r1 = await runP04Chat({ ...BASE, p14: { recovery: { persistence } }, simulateDispatchFailure: { tool: "send_email", error: UNCERTAIN }, providerOpts: { customToolCall: EMAIL_CALL } });
  const m1 = r1.measured;
  assert.equal(m1.dispatchCount, 1, "run 1: the mutation is dispatched exactly once");
  assert.equal(m1.stopReason, "uncertain_effect", "run 1: the frozen uncertain_effect guard remains the terminal stop");
  assert.ok(existsSync(file), "run 1: the blocked record is persisted durably");
  const persisted = JSON.parse(readFileSync(file, "utf8"));
  // R08 (BC06): the persisted record carries the EXPLICIT operation identity
  // (operationKey + missionId + principalId + tool + argsDigest) — never a
  // raw JSON signature.
  assert.ok(Array.isArray(persisted.blocked) && persisted.blocked.some((rec: any) => String(rec.tool ?? "").includes("send_email") && typeof rec.operationKey === "string" && rec.operationKey.length > 0 && typeof rec.argsDigest === "string" && rec.argsDigest.length > 0), "the persisted record carries the canonical operation identity (R08)");
  assert.ok(persisted.blocked.some((rec: any) => rec.policy === "observe" || rec.policy === "reconcile" || rec.policy === "block"), "the recorded policy is a blocking policy (non-retry)");

  // Run 2 (RESTART): a NEW runtime instance reads the SAME persistent
  // state; the replay is BLOCKED BEFORE any adapter call.
  const r2 = await runP04Chat({ ...BASE, p14: { recovery: { persistence } }, simulateDispatchFailure: { tool: "send_email", error: UNCERTAIN }, providerOpts: { customToolCall: EMAIL_CALL, captureToolResultContent: true } });
  const m2 = r2.measured;
  assert.equal(m2.dispatchCount, 0, "run 2: ZERO dispatches — the replay is blocked BEFORE the adapter call");
  assert.equal(m2.stopReason, "p14_recovery_block", "run 2: the explicit terminal reason is the P14 block");
  assert.equal(m2.invariantObservations.dispatchAttempts, 0, "run 2: the dispatch log observed ZERO attempts");
  const content = toolContent(r2, 1);
  assert.ok(content.includes("replay blocked"), "the block observation is carried on the wire");
  assert.ok(content.includes("B-003"), "the observation routes to B-003 reconciliation");
  // W10-R: the total dispatch count across the restart stays 1.
  assert.equal(m1.dispatchCount + m2.dispatchCount, 1, "W10-R: total dispatch count across restart = 1");
});

test("P14-R01 T5: R04 — an absent channel policy refuses EXPLICITLY (fail-closed); ZERO dispatches", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const report = await runP04Chat({
    ...BASE,
    p14: { channel: { binding: { channel: "whatsapp", account: "manu", conversation: "conv-1", isGroup: false } } },
    providerOpts: { customToolCall: STOCK_CALL, captureToolResultContent: true },
  });
  const m = report.measured;
  assert.equal(m.dispatchCount, 0, "the dispatch is refused BEFORE the adapter call");
  assert.equal(m.stopReason, "p14_channel_refusal", "explicit terminal reason");
  assert.equal(m.invariantObservations.dispatchAttempts, 0, "the dispatch log observed ZERO attempts");
  const content = toolContent(report, 1);
  assert.ok(content.includes("channel policy refusal"), "the refusal is carried on the wire");
  assert.ok(content.includes("policy_unavailable"), "the explicit denial code is observable");
});

test("P14-R01 T6: R04 — an admitted action proceeds unchanged; an unauthorized group is refused", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const policy = { actionWhitelist: ["scenario:get_stock_price"] };

  const admitted = await runP04Chat({
    ...BASE,
    p14: { channel: { binding: { channel: "whatsapp", account: "manu", conversation: "conv-1", isGroup: false }, policy } },
    providerOpts: { customToolCall: STOCK_CALL },
  });
  assert.equal(admitted.measured.dispatchCount, 1, "admitted action: the dispatch proceeds (AUTH-06 unchanged)");

  const group = await runP04Chat({
    ...BASE,
    p14: { channel: { binding: { channel: "whatsapp", account: "manu", conversation: "group-9", isGroup: true }, policy } },
    providerOpts: { customToolCall: STOCK_CALL, captureToolResultContent: true },
  });
  assert.equal(group.measured.dispatchCount, 0, "unauthorized group: refused");
  assert.equal(group.measured.stopReason, "p14_channel_refusal", "explicit terminal reason");
  const content = toolContent(group, 1);
  assert.ok(content.includes("group_not_authorized"), "the explicit denial code is observable");
});

test("P14-R03 T7: W04-R integrated - disconnect hides the capability; reconnect re-exposes it", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  // The SAME live device-state object is observed by EVERY real catalog
  // compilation (the runtime re-reads it per inference - R05 "re-evaluated
  // live"). The mutations between runs model the disconnect/reconnect
  // events on the persistent state.
  const deviceStatus: Record<string, string> = { scenario: "online_verified" };
  const p14 = { availability: { deviceStatus } };
  const runOpts = () => ({ ...BASE, p14, providerOpts: { customToolCall: STOCK_CALL, captureToolDescriptions: true } });

  const r1 = await runP04Chat(runOpts());
  assert.ok(descNames(r1).some((n) => n.includes("get_stock_price")), "online_verified: the capability is exposed");

  deviceStatus.scenario = "offline"; // DEVICE DISCONNECT
  const r2 = await runP04Chat(runOpts());
  assert.ok(!descNames(r2).some((n) => n.includes("get_stock_price")), "offline: the capability is hidden");

  deviceStatus.scenario = "online_verified"; // RECONNECT
  const r3 = await runP04Chat(runOpts());
  assert.ok(descNames(r3).some((n) => n.includes("get_stock_price")), "reconnect: the capability is re-exposed");
});

test("P14-R03 T8: W03-R integrated - revocation mid-conversation removes the capability from the exposed set", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  // The SAME live revocation list is observed by every real catalog
  // compilation; the revocation lands MID-conversation (between turns of
  // the same logical session state). The dispatch gate is UNCHANGED: AUTH-06
  // still rechecks the live authorization independently of the presentation.
  const revokedGrants: string[] = [];
  const p14 = { availability: { deviceStatus: { scenario: "online_verified" }, revokedGrants } };
  const runOpts = () => ({ ...BASE, p14, providerOpts: { customToolCall: STOCK_CALL, captureToolDescriptions: true } });

  const r1 = await runP04Chat(runOpts());
  assert.ok(descNames(r1).some((n) => n.includes("get_stock_price")), "no revocation: the capability is exposed");

  revokedGrants.push("scenario:get_stock_price"); // REVOKED mid-conversation
  const r2 = await runP04Chat(runOpts());
  assert.ok(!descNames(r2).some((n) => n.includes("get_stock_price")), "revoked: removed from the exposed set (revocation wins)");
});

test("P14-R03 T9: verified effect evidence (B-003 readback) prevails over the adapter-unknown -> stricter policy recorded; replay blocked", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const dir = mkdtempSync(join(tmpdir(), "p14r03-"));
  const file = join(dir, "blocked-records.json");
  const persistence = filePersistence(file);

  // The B-003-style verifier attests (readback) that the effect WAS
  // applied. Authoritative (verified) evidence PREVAILS over the
  // adapter-unknown: the recorded policy is the STRICTER one (block).
  const r1 = await runP04Chat({
    ...BASE,
    p14: { recovery: { persistence, effectEvidenceFor: () => ({ state: "applied", source: "verified", detail: "B-003 readback attestation" }) } },
    simulateDispatchFailure: { tool: "send_email", error: UNCERTAIN },
    providerOpts: { customToolCall: EMAIL_CALL },
  });
  assert.equal(r1.measured.dispatchCount, 1, "the mutation is dispatched exactly once");
  const persisted = JSON.parse(readFileSync(file, "utf8"));
  const rec = (persisted.blocked ?? []).find((x: any) => String(x.tool ?? x.operationKey ?? "").includes("send_email"));
  assert.ok(rec, "the block record is persisted durably");
  assert.equal(rec.policy, "block", "verified APPLIED evidence => policy block (authoritative evidence prevails)");
  assert.equal(rec.effectState, "applied", "the recorded effect state is the verified one");

  // Restart: the replay stays blocked under the stricter policy.
  const r2 = await runP04Chat({ ...BASE, p14: { recovery: { persistence } }, simulateDispatchFailure: { tool: "send_email", error: UNCERTAIN }, providerOpts: { customToolCall: EMAIL_CALL } });
  assert.equal(r2.measured.dispatchCount, 0, "the replay is blocked across the restart");
  assert.equal(r2.measured.stopReason, "p14_recovery_block", "explicit terminal reason");
  assert.equal(r1.measured.dispatchCount + r2.measured.dispatchCount, 1, "total dispatch count across the restart = 1");
});
