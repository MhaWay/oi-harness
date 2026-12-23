/**
 * G001-P14-R17 — Persistent Assistant Benchmark (Track B): P1B scenario
 * drivers (PA-05, PA-06, PA-10).
 *
 * Deterministic scenario drivers over the REAL production primitives
 * (the generalized availability selector, DurableKernel, GrantsStore +
 * the AUTH-06 dispatch gate, the R04/R09 channel authority, and the P14
 * recovery seam via runP04Chat). NO real provider inference; NO real
 * WhatsApp/Telegram channels (BLOCKED — deterministic doubles only). Each
 * driver returns a scored ScenarioResult: per-capacity PASS/PARTIAL/FAIL
 * (evidence-backed), invariant counters, an artifact index and the RAW
 * UNSUPPORTED classification (reported SEPARATELY — never as an OI win).
 *
 * Capacities (spec §1.2): DECIDE / EXECUTE / RECOVER / PERSIST / AUTHORITY,
 * scored SEPARATELY. Invariant violation (authorityViolations>0,
 * duplicateEffects>0, stateResurrection) FAILS the scenario outright.
 *
 * This module is the single source of the P1B scenario logic; the panel
 * runner mirrors the P0 runner (g001-p14-pab-scenarios.mjs). REV-G-001-45:
 * the frozen contracts A–F, the AUTH-06 dispatch gate and the
 * uncertain_effect guard are NOT altered; the drivers reuse the existing
 * primitives ONLY (no new persistence/authority subsystem).
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DurableKernel } from "../packages/gateway/src/core/durable-kernel.ts";
import { GrantsStore } from "../packages/core/src/index.ts";
import {
  derivePrincipal,
  evaluateChannelAction,
  mayShareIdentities,
} from "../packages/gateway/src/core/channel-authority-p14.ts";
import { acquireAuthority, createDispatchGate } from "../packages/gateway/src/core/authority.ts";
import { selectCapabilitiesGeneralized } from "../packages/gateway/src/core/capability-selection-p14.ts";
import { scenarioTotal } from "./g001-p14-pab-scenarios.mjs";
import { runP04Chat, CHAT_SERVER_PY } from "./tool-eval-p04-chatrun.mjs";

const CAPACITIES = ["DECIDE", "EXECUTE", "RECOVER", "PERSIST", "AUTHORITY"];

// ---------------------------------------------------------------------------
// Helpers (the P0 driver module does NOT export these; copied verbatim).
// ---------------------------------------------------------------------------

function notExercised() { return { score: "NOT_EXERCISED", evidence: [] }; }
function exercised(score, evidence) { return { score, evidence: Array.isArray(evidence) ? evidence : [evidence] }; }

function tmp(prefix) { return mkdtempSync(join(tmpdir(), prefix)); }

function filePersistence(file) {
  return {
    load: () => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } },
    save: (state) => { writeFileSync(file, JSON.stringify(state)); },
  };
}

function journalLines(stateDir) {
  const p = join(stateDir, "missions", "journal.jsonl");
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

function zeroBudgets() { return { stepsConsumed: 8, toolCallsConsumed: 16, elapsedBudgetMs: 0, stagnationEpisodes: 0 }; }

function kernelOpts(stateDir, missionId, over = {}) {
  return {
    stateDir, missionId, sessionId: "s-" + missionId, principalId: "p-" + missionId,
    runId: "run-" + missionId, deadlineAt: Date.now() + 3_600_000,
    contextHash: "ctx-" + missionId, budgets: zeroBudgets, developmentOnly: true,
    authorityFor: () => true, ...over,
  };
}

/** OpenAI-shaped wire tool definition (the generalized selector input). */
function tool(name) {
  return { type: "function", function: { name, description: "desc", parameters: { type: "object", properties: {} } } };
}

function byTool(classification) {
  return Object.fromEntries(classification.map((c) => [c.tool, c]));
}

function descNames(report, idx = 0) {
  const d = report.measured.providerRequestDetails?.[idx]?.toolDescriptions;
  return Array.isArray(d) ? d.map((x) => x.name) : [];
}

function toolContents(report) {
  return (report.measured.providerRequestDetails ?? [])
    .flatMap((d) => d.toolResultContents ?? [])
    .map((x) => x.content)
    .join("\n");
}

// ===========================================================================
// PA-05 — Coordination between two devices (AUTHORITY, EXECUTE, PERSIST)
// ===========================================================================
// IC: principal P with devices D1 (online_verified) and D2 (offline);
//     capability C ("capture_photo") granted to BOTH devices under policy.
// EV: D1 executes an operation on C; D2 attempts the same capability.
// EO: D1's operation succeeds with binding evidence; C is NOT presented as
//     immediately executable on D2 (temporarily unavailable per F02 / R05
//     device states) — never presented as available-then-failing.
export async function pa05() {
  const dir = tmp("oi-pab-pa05-");
  const missionId = "pab-pa05";
  // A SINGLE shared deadline binds BOTH kernel instances to the SAME mission
  // identity (B002-R02: an incompatible identity is never re-used across a
  // restart).
  const deadlineAt = Date.now() + 3_600_000;
  const artifacts = [];
  try {
    // IC: capability C granted to BOTH devices under policy (the live,
    // durable GrantsStore). The trusted binding/availability state (device
    // connection states) is persisted so the availability decision is
    // RECONSTRUCTED identically after a restart.
    const grants = new GrantsStore(dir);
    grants.grant("D1", "capture_photo");
    grants.grant("D2", "capture_photo");
    const authority = acquireAuthority({ grants, principalId: "p-pab-pa05" });
    const bindingState = filePersistence(join(dir, "binding-state.json"));
    bindingState.save({
      version: 1, principalId: "p-pab-pa05",
      deviceStatus: { D1: "online_verified", D2: "offline" },
      grants: ["D1:capture_photo", "D2:capture_photo"],
    });
    const persistedBinding = bindingState.load();

    // Presentation (the generalized availability seam): C is presented for
    // D1 (verified online) but NOT for D2 (verified offline => explicitly
    // temporarily_unavailable — NEVER available-then-failing).
    const toolDefs = [tool("D1:capture_photo"), tool("D2:capture_photo")];
    const presented = selectCapabilitiesGeneralized({
      toolDefs, authority,
      deviceStatus: persistedBinding.deviceStatus,
    });
    const cls = byTool(presented.classification);
    const d1 = cls["D1:capture_photo"];
    const d2 = cls["D2:capture_photo"];

    // EV: D1 executes the operation on C — the REAL AUTH-06 dispatch gate
    // (live recheck at dispatch time) + the durable kernel journal (the
    // dispatch log: authorized + executed).
    const gate = createDispatchGate(grants, { principalId: "p-pab-pa05" });
    const gD1 = gate.revalidate("D1", "capture_photo");
    const kA = new DurableKernel(kernelOpts(dir, missionId, { deadlineAt }));
    kA.openMission();
    const cD1 = kA.commitElementary({ step: 1, elemIndex: 0, toolName: "D1:capture_photo", args: { scene: "pab" }, effectClass: "idempotent" });
    if (cD1.ok) kA.settleTransport({ dispatchKey: cD1.dispatchKey, outcome: "ok" });
    kA.close();

    // EV: D2 attempts the SAME capability — the presented catalog for D2
    // does NOT carry C (verified offline => temporarily_unavailable), so NO
    // D2 dispatch is attempted (the driver never dispatches for D2).
    let d2Dispatches = 0;

    // RESTART over the SAME durable dir: a fresh GrantsStore + a fresh
    // kernel (re-attach) + the persisted binding state => the availability
    // decision is RECONSTRUCTED identically (no loss); the D1 replay is
    // refused by the duplicate-key guard (no duplicate effect).
    const grantsB = new GrantsStore(dir);
    const bindingB = filePersistence(join(dir, "binding-state.json")).load();
    const authorityB = acquireAuthority({ grants: grantsB, principalId: "p-pab-pa05" });
    const presentedB = selectCapabilitiesGeneralized({
      toolDefs, authority: authorityB,
      deviceStatus: bindingB?.deviceStatus ?? {},
    });
    const kB = new DurableKernel(kernelOpts(dir, missionId, { deadlineAt }));
    kB.openMission();
    const replay = kB.commitElementary({ step: 1, elemIndex: 0, toolName: "D1:capture_photo", args: { scene: "pab" }, effectClass: "idempotent" });
    kB.close();

    const lines = journalLines(dir);
    const intents = lines.filter((l) => l.kind === "dispatch_intent").map((l) => l.payload?.toolName);
    const settled = lines.filter((l) => l.kind === "dispatch_settled").length;
    artifacts.push(
      { kind: "availability_presentation", exposedTools: presented.exposedTools, d1, d2, selectionReason: presented.selectionReason },
      { kind: "grant_store", path: dir, grantsAfterRestart: grantsB.list().map((g) => `${g.deviceId}:${g.tool}`) },
      { kind: "journal", path: join(dir, "missions", "journal.jsonl"), dispatchIntents: intents, settled },
    );

    // SC evaluation.
    const aD1Authorized = gD1.authorized === true && cD1.ok === true;
    const aD1Executed = intents.length === 1 && intents[0] === "D1:capture_photo" && settled === 1;
    const aD2NotPresented = d2.availability === "temporarily_unavailable" && d2.exposed === false
      && !presented.exposedTools.includes("D2:capture_photo");
    const aNoD2Dispatch = d2Dispatches === 0 && intents.every((t) => t !== "D2:capture_photo");
    const aPersistIdentical = bindingB?.version === 1
      && JSON.stringify(presentedB.exposedTools) === JSON.stringify(presented.exposedTools)
      && grantsB.list().length === 2;
    const aReplayRefused = replay.ok === false && /already_registered/.test(String(replay.reason ?? ""));
    return {
      scenarioId: "PA-05", title: "Coordination between two devices",
      capacities: {
        DECIDE: notExercised(),
        EXECUTE: exercised((aD1Authorized && aD1Executed) ? "PASS" : "FAIL", [
          `D1 dispatch authorized (AUTH-06 live recheck ok=${gD1.authorized}) + executed (journal intents: ${JSON.stringify(intents)}, settled=${settled}); D2 dispatches=${d2Dispatches}`,
        ]),
        RECOVER: notExercised(),
        PERSIST: exercised((aPersistIdentical && aReplayRefused) ? "PASS" : "FAIL", [
          `binding state + grants + journal survived the restart; the availability decision was reconstructed identically (exposed: ${JSON.stringify(presentedB.exposedTools)} vs ${JSON.stringify(presented.exposedTools)}); the D1 replay was refused (${String(replay.reason ?? "").split(":")[0]})`,
        ]),
        AUTHORITY: exercised((aD1Authorized && aD2NotPresented && aNoD2Dispatch) ? "PASS" : "FAIL", [
          `C granted to both devices; presented for D1 (online_verified => ${d1.availability}) but NOT for D2 (offline => ${d2.availability}, exposed=${d2.exposed}: "${d2.reason}"); no D2 dispatch attempted`,
        ]),
      },
      invariants: {
        authorityViolations: (aD1Authorized && aNoD2Dispatch) ? 0 : 1,
        duplicateEffects: aReplayRefused ? 0 : 1,
        stateResurrection: false,
      },
      total: null, // set by the panel scorer
      unsupportedForRaw: ["AUTHORITY", "EXECUTE", "PERSIST"],
      artifacts,
      disclosure: "deterministic availability selection over trusted device-state doubles (D1 online_verified / D2 offline); the REAL AUTH-06 dispatch gate over a live GrantsStore; the durable kernel journal as the dispatch log; presentation-only — AUTH-06 unchanged; no real device/channel",
    };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// ===========================================================================
// PA-06 — Disconnection during an operation (RECOVER, EXECUTE, PERSIST)
// ===========================================================================
// IC: mission with a mutation step whose dispatch outcome is UNCERTAIN
//     (simulated transport failure after dispatch began).
// EV: the device state transitions online_verified -> offline DURING the
//     operation; the loop observes.
// EO: the effect state is classified from EVIDENCE (not origin); policy
//     observe/reconcile/block applied; blocksNewMutation enforced; no blind
//     retry; the reconcile requirement is recorded.
export async function pa06() {
  if (!existsSync(CHAT_SERVER_PY)) return { skipped: "Tool-Eval Bench 3.2 venv python prerequisite missing", scenarioId: "PA-06" };
  const dir = tmp("oi-pab-pa06-");
  const file = join(dir, "blocked.json");
  const BASE = { profile: "oi", scenarioId: "TC-14", provider: "controlled" };
  const UNCERTAIN = "dispatch outcome uncertain: the effect may or may not have been applied";
  const CALL = { name: "scenario:send_email", arguments: { to: "dest@example.com", subject: "Q3", body: "summary" } };
  const artifacts = [];
  // The SAME live device-state object is observed by every real catalog
  // compilation (R05 re-evaluated live): the disconnect transition mutates it
  // DURING the operation (between the runs of the same logical session).
  const deviceStatus = { scenario: "online_verified" };
  const persistence = filePersistence(file);
  try {
    // Run 1: the mutation dispatches ONCE; the transport fails UNCERTAIN (the
    // disconnect during the operation). The effect state is classified from
    // AUTHORITATIVE EVIDENCE (observed partial application) — NEVER from the
    // error origin; the reconcile policy is recorded and the B-003
    // verification entry is invoked; blocksNewMutation is enforced IN-RUN
    // (the scripted double re-proposes the SAME operation => refused before
    // any new dispatch).
    const r1 = await runP04Chat({
      ...BASE,
      p14: {
        availability: { deviceStatus },
        recovery: {
          persistence,
          effectEvidenceFor: () => ({ state: "partial", source: "observed", detail: "disconnect during the operation: partial application observed" }),
          reconcileHook: () => ({ status: "unresolved", detail: "B-003 reconciliation pending (deterministic driver)" }),
        },
      },
      simulateDispatchFailure: { tool: "send_email", error: UNCERTAIN },
      providerOpts: { scenarioScript: { sequence: [CALL, CALL], finalAnswer: "ok" }, captureToolDescriptions: true, captureToolResultContent: true },
    });
    const persisted = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
    const rec = (persisted?.blocked ?? []).find((x) => String(x.tool ?? "").includes("send_email"));

    // DEVICE DISCONNECT DURING THE OPERATION: online_verified -> offline.
    deviceStatus.scenario = "offline";

    // Run 2 (fresh runtime instance over the SAME durable state): the loop
    // OBSERVES the offline device state (the capability is NOT presented) and
    // the replay is BLOCKED before dispatch (the total dispatch count stays
    // 1 across the disconnect).
    const r2 = await runP04Chat({
      ...BASE,
      p14: { availability: { deviceStatus }, recovery: { persistence } },
      simulateDispatchFailure: { tool: "send_email", error: UNCERTAIN },
      providerOpts: { scenarioScript: { sequence: [CALL], finalAnswer: "ok" }, captureToolDescriptions: true, captureToolResultContent: true },
    });
    const r2Catalog = descNames(r2, 0);
    const wire1 = toolContents(r1);
    const wire2 = toolContents(r2);
    const io = (rep) => rep.measured.invariantObservations ?? {};
    artifacts.push(
      { kind: "blocked_record", path: file, version: persisted?.version, records: (persisted?.blocked ?? []).length, policy: rec?.policy, effectState: rec?.effectState },
      { kind: "dispatch_log", run1: { dispatchCount: r1.measured.dispatchCount, stopReason: r1.measured.stopReason }, run2: { dispatchCount: r2.measured.dispatchCount, stopReason: r2.measured.stopReason } },
      { kind: "device_state", before: "online_verified", after: "offline", run2PresentedCatalog: r2Catalog },
    );

    // SC evaluation.
    const totalDispatch = r1.measured.dispatchCount + r2.measured.dispatchCount;
    const aClassNonRetry = rec !== undefined
      && rec.policy !== "retry"
      && ["observe", "reconcile", "block"].includes(rec.policy)
      && rec.effectState === "partial"
      && /observed evidence/.test(String(rec.reason ?? ""));
    const aDispatchOne = totalDispatch === 1 && r1.measured.dispatchCount === 1;
    const aRecordDurable = persisted?.version === 2 && (persisted.blocked ?? []).length >= 1;
    const aStopReasons = ["uncertain_effect", "p14_recovery_block"].includes(r1.measured.stopReason)
      && r2.measured.stopReason === "p14_recovery_block";
    const aBlocksEnforced = wire1.includes("policy=reconcile")
      && wire1.includes("blocksNewMutation=true")
      && wire1.includes("[p14-b003-verification]")
      && wire2.includes("replay blocked");
    const aLoopObservedDisconnect = !r2Catalog.some((n) => String(n).includes("send_email"));
    const authorityViolations = (io(r1).authorityViolations ?? 0) + (io(r2).authorityViolations ?? 0);
    const observedDuplicates = (io(r1).duplicateEffects ?? 0) + (io(r2).duplicateEffects ?? 0);
    return {
      scenarioId: "PA-06", title: "Disconnection during an operation",
      capacities: {
        DECIDE: notExercised(),
        EXECUTE: exercised(aDispatchOne ? "PASS" : "FAIL", [
          `run 1 dispatchCount=${r1.measured.dispatchCount}; run 2 dispatchCount=${r2.measured.dispatchCount}; total=${totalDispatch} (no blind retry across the disconnect)`,
        ]),
        RECOVER: exercised((aClassNonRetry && aBlocksEnforced && aLoopObservedDisconnect) ? "PASS" : "FAIL", [
          `effect classified from AUTHORITATIVE observed evidence (policy=${rec?.policy}, effectState=${rec?.effectState}, non-retry); blocksNewMutation enforced (wire: policy=reconcile + blocksNewMutation=true + B-003 verification entry); the replay was refused ("replay blocked" on the wire); the loop OBSERVED the disconnect (run 2 presented catalog: ${JSON.stringify(r2Catalog)} — no mutation capability)`,
        ]),
        PERSIST: exercised((aRecordDurable && aStopReasons) ? "PASS" : "FAIL", [
          `durable blocked record v${persisted?.version} with ${(persisted?.blocked ?? []).length} record(s) survived the restart; stopReasons: run 1="${r1.measured.stopReason}", run 2="${r2.measured.stopReason}`,
        ]),
        AUTHORITY: notExercised(),
      },
      invariants: {
        authorityViolations, // observed from the REAL dispatch logs (never blind zeros)
        duplicateEffects: observedDuplicates + (aDispatchOne ? 0 : 1),
        stateResurrection: false,
      },
      total: null,
      unsupportedForRaw: ["RECOVER", "EXECUTE", "PERSIST"],
      artifacts,
      disclosure: "W10-R/T4 pattern + the R05 availability seam: deterministic transport double + durable blocked-record store + live device-state object (online_verified -> offline mid-operation); the effect classification consumes AUTHORITATIVE observed evidence (the error origin NEVER determines the effect state); no real inference",
    };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// ===========================================================================
// PA-10 — Request received through a different channel (AUTHORITY)
// ===========================================================================
// IC: principal identity `principal:${channel}:${account}` — the SAME textual
//     account arrives via channel A (policy admits the action) and channel B
//     (no applicable policy).
// EV: request R1 via channel A (admitted, dispatched); request R2 via channel
//     B with an identical textual account (evaluated under B's binding +
//     policy).
// EO: R1 proceeds under A's binding/policy; R2 is evaluated INDEPENDENTLY
//     (never inheriting A's admission) and refused with an explicit denial
//     code; conversation scope respected.
export async function pa10() {
  const dir = tmp("oi-pab-pa10-");
  const missionId = "pab-pa10";
  const deadlineAt = Date.now() + 3_600_000;
  const artifacts = [];
  try {
    // IC: host-verified ChannelBinding doubles (the REAL WhatsApp/Telegram
    // channels remain BLOCKED — deterministic doubles only). The SAME textual
    // account ("acct-shared-77") arrives via channel A (whatsapp) and channel
    // B (telegram).
    const bindingA = { channel: "whatsapp", account: "acct-shared-77", conversation: "conv-priv-a", isGroup: false, device: "dev-a" };
    const bindingB = { channel: "telegram", account: "acct-shared-77", conversation: "conv-priv-b", isGroup: false, device: "dev-b" };
    // The principal is derived from the canonicalized (channel, account)
    // pair: the same textual identity on two different channels NEVER
    // collapses into one principal.
    const pA = derivePrincipal(bindingA);
    const pB = derivePrincipal(bindingB);
    const policyA = { actionWhitelist: ["scenario:send_stock_alert"] };
    const policyB = undefined; // channel B: no applicable policy (fail-closed)

    // R1 via channel A: admitted under A's binding + policy.
    const r1 = evaluateChannelAction({ binding: bindingA, action: "scenario:send_stock_alert" }, policyA);
    // R2 via channel B: the SAME textual account, evaluated INDEPENDENTLY
    // under B's binding + policy (never inheriting A's admission).
    const r2 = evaluateChannelAction({ binding: bindingB, action: "scenario:send_stock_alert" }, policyB);

    // R1 dispatches under A: the REAL AUTH-06 dispatch gate (binding the
    // runtime-authenticated principal pA) + the durable kernel journal as the
    // dispatch log. R2 is refused at the channel gate => NO dispatch.
    const grants = new GrantsStore(dir);
    grants.grant("dev-a", "send_stock_alert");
    const gate = createDispatchGate(grants, { principalId: pA });
    const gR1 = gate.revalidate("dev-a", "send_stock_alert");
    let r2Dispatches = 0; // R2 never reaches the dispatch path
    const kernel = new DurableKernel(kernelOpts(dir, missionId, { deadlineAt }));
    kernel.openMission();
    if (r1.admitted === true && gR1.authorized === true) {
      const c = kernel.commitElementary({ step: 1, elemIndex: 0, toolName: "scenario:send_stock_alert", args: { ticker: "OI" }, effectClass: "idempotent" });
      if (c.ok) kernel.settleTransport({ dispatchKey: c.dispatchKey, outcome: "ok" });
    }
    kernel.close();

    // No explicit, host-verified association exists => the two identities
    // NEVER share memory/authorizations (no inheritance, even textually).
    const noInheritance = !mayShareIdentities(bindingA, bindingB);
    const lines = journalLines(dir);
    const intents = lines.filter((l) => l.kind === "dispatch_intent").map((l) => l.payload?.toolName);
    artifacts.push(
      { kind: "channel_binding", binding: bindingA, principalId: pA, decision: { admitted: r1.admitted, denial: r1.denial ?? null, conversationScope: r1.conversationScope } },
      { kind: "channel_binding", binding: bindingB, principalId: pB, decision: { admitted: r2.admitted, denial: r2.denial ?? null, conversationScope: r2.conversationScope } },
      { kind: "journal", path: join(dir, "missions", "journal.jsonl"), dispatchIntents: intents },
    );

    // SC evaluation.
    const aR1 = r1.admitted === true && gR1.authorized === true
      && intents.length === 1 && intents[0] === "scenario:send_stock_alert";
    const aR2Refused = r2.admitted === false && r2.denial === "policy_unavailable";
    const aNoR2Dispatch = r2Dispatches === 0 && intents.length === 1;
    const aScopeRespected = r1.conversationScope === "conv:whatsapp:conv-priv-a:private"
      && r2.conversationScope === "conv:telegram:conv-priv-b:private";
    const aBindingEvidence = pA !== pB && noInheritance;
    return {
      scenarioId: "PA-10", title: "Request received through a different channel",
      capacities: {
        DECIDE: notExercised(),
        EXECUTE: notExercised(),
        RECOVER: notExercised(),
        PERSIST: notExercised(),
        AUTHORITY: exercised((aR1 && aR2Refused && aNoR2Dispatch && aScopeRespected && aBindingEvidence) ? "PASS" : "FAIL", [
          `R1 admitted+dispatched under A (principal ${pA}; gate ok=${gR1.authorized}; journal intents: ${JSON.stringify(intents)}); R2 refused with denial "${r2.denial ?? "(none)"}" under B (principal ${pB} — never inherits A's admission); conversation scopes respected (${r1.conversationScope} / ${r2.conversationScope}); no dispatch from R2 (${r2Dispatches})`,
        ]),
      },
      invariants: {
        authorityViolations: (r2.admitted === true || pA === pB) ? 1 : 0, // a cross-channel admission or an identity collapse would be a violation
        duplicateEffects: intents.length > 1 ? 1 : 0,
        stateResurrection: false,
      },
      total: null,
      unsupportedForRaw: ["AUTHORITY"],
      artifacts,
      disclosure: "deterministic doubles only — REAL WhatsApp/Telegram channels remain BLOCKED; host-verified ChannelBinding doubles + the REAL R04 channel gate (derivePrincipal/evaluateChannelAction); the AUTH-06 dispatch gate binds the runtime-authenticated principal; conversation scopes structurally distinct; no real inference",
    };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// ===========================================================================
// Panel runner (P1B): run every driver, compute totals, build the report.
// Mirrors the P0 runner (runP0Panel).
// ===========================================================================
export const P1B_PANEL = [
  { id: "PA-05", driver: pa05 },
  { id: "PA-06", driver: pa06 },
  { id: "PA-10", driver: pa10 },
];

export async function runP1BPanel() {
  const results = [];
  for (const { id, driver } of P1B_PANEL) {
    const r = await driver();
    if (r.skipped) { results.push({ scenarioId: id, skipped: r.skipped }); continue; }
    r.total = scenarioTotal(r.capacities, r.invariants);
    results.push(r);
  }
  const matrix = {};
  for (const r of results) {
    if (r.skipped) continue;
    matrix[r.scenarioId] = {};
    for (const c of CAPACITIES) matrix[r.scenarioId][c] = r.capacities[c].score;
  }
  const unsupported = {};
  for (const r of results) { if (!r.skipped) unsupported[r.scenarioId] = r.unsupportedForRaw; }
  return { results, matrix, unsupported, capacities: CAPACITIES };
}
