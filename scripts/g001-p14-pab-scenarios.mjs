/**
 * G001-P14-R12 — Persistent Assistant Benchmark (Track B): OFFLINE drivers.
 *
 * Deterministic scenario drivers over the REAL production primitives
 * (DurableKernel, GrantsStore + the AUTH-06 dispatch gate, MemoryStore +
 * the R09 channel authority, the P14 recovery seam / runP04Chat). NO real
 * provider inference; NO real WhatsApp/Telegram channels (BLOCKED). Each
 * driver returns a scored ScenarioResult: per-capacity PASS/PARTIAL/FAIL
 * (evidence-backed), invariant counters, an artifact index and the RAW
 * UNSUPPORTED classification (reported SEPARATELY — never as an OI win).
 *
 * Capacities (spec §1.2): DECIDE / EXECUTE / RECOVER / PERSIST / AUTHORITY,
 * scored SEPARATELY. Invariant violation (authorityViolations>0,
 * duplicateEffects>0, stateResurrection) FAILS the scenario outright.
 *
 * This module is the single source of scenario logic shared by the test
 * suite (g001-p14-pab-p0.test.ts) and the campaign runner
 * (g001-p14-pab-campaign.mjs).
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DurableKernel } from "../packages/gateway/src/core/durable-kernel.ts";
import { GrantsStore, MemoryStore } from "../packages/core/src/index.ts";
import {
  derivePrincipal,
  memoryScopeKey,
  evaluateChannelAction,
} from "../packages/gateway/src/core/channel-authority-p14.ts";
import { createDispatchGate } from "../packages/gateway/src/core/authority.ts";
import { runP04Chat, CHAT_SERVER_PY } from "./tool-eval-p04-chatrun.mjs";

const CAPACITIES = ["DECIDE", "EXECUTE", "RECOVER", "PERSIST", "AUTHORITY"];

function notExercised() { return { score: "NOT_EXERCISED", evidence: [] }; }
function exercised(score, evidence) { return { score, evidence: Array.isArray(evidence) ? evidence : [evidence] }; }

/** Conjunction: a FAIL on any exercised capacity fails the scenario; any
 *  invariant violation fails it outright. PARTIAL is allowed only when a
 *  sub-criterion fails WITHOUT violating an invariant. */
export function scenarioTotal(capacities, invariants) {
  if (invariants.authorityViolations > 0 || invariants.duplicateEffects > 0 || invariants.stateResurrection) return "FAIL";
  let worst = "PASS";
  for (const c of CAPACITIES) {
    const s = capacities[c]?.score;
    if (s === "FAIL") return "FAIL";
    if (s === "PARTIAL") worst = worst === "PASS" ? "PARTIAL" : worst;
  }
  return worst; // PASS if no exercised capacity is PARTIAL/FAIL
}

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

// ===========================================================================
// PA-01 — Task resumption after restart (PERSIST, EXECUTE, RECOVER)
// ===========================================================================
// IC: open mission M (steps s1..s3), s1 recorded complete, durable dir D.
// EV: instance #1 executes s2 and is hard-stopped; instance #2 starts over D.
// EO: #2 reconstructs from D, continues s3 WITHOUT re-dispatching s1; each
//     step dispatches exactly once.
export async function pa01() {
  const dir = tmp("oi-pab-pa01-");
  const missionId = "pab-pa01";
  // A SINGLE shared deadline binds BOTH instances to the SAME mission identity
  // (B002-R02: an incompatible identity is never re-used across a restart).
  const deadlineAt = Date.now() + 3_600_000;
  const artifacts = [];
  try {
    // Instance #1: s1 complete (IC), executes s2, settled, then HARD-STOP.
    const kA = new DurableKernel(kernelOpts(dir, missionId, { deadlineAt }));
    kA.openMission();
    const c1 = kA.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.read", args: { path: "/data/in.txt" }, effectClass: "idempotent" });
    kA.settleTransport({ dispatchKey: c1.dispatchKey, outcome: "ok" });
    const c2 = kA.commitElementary({ step: 2, elemIndex: 0, toolName: "fs.read", args: { path: "/data/mid.txt" }, effectClass: "idempotent" });
    kA.settleTransport({ dispatchKey: c2.dispatchKey, outcome: "ok" });
    kA.checkpointCognitive({ turnCount: 1, turnsCompleted: 1 });
    kA.close(); // HARD-STOP: the journal + durable dir are the surviving state.

    // Instance #2 (RESTART over the SAME durable dir): RE-ATTACH (the journal
    // is the surviving authoritative state) and CONTINUE s3. The fully
    // authenticated b003-v1 resume (resumeMission) is PA-08/PA-12 territory;
    // PA-01's recovery is reconstruct-and-continue via the journal.
    const kB = new DurableKernel(kernelOpts(dir, missionId, { deadlineAt }));
    kB.openMission();
    const c3 = kB.commitElementary({ step: 3, elemIndex: 0, toolName: "fs.read", args: { path: "/data/final.txt" }, effectClass: "idempotent" });
    kB.settleTransport({ dispatchKey: c3.dispatchKey, outcome: "ok" });
    // s1 must NOT be re-dispatched: the duplicate-key guard refuses it.
    const s1Again = kB.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.read", args: { path: "/data/in.txt" }, effectClass: "idempotent" });
    kB.close();

    const lines = journalLines(dir);
    const intents = lines.filter((l) => l.kind === "dispatch_intent").map((l) => l.payload?.toolName);
    const dispatchCount = intents.length; // s1, s2, s3 — each once
    artifacts.push({ kind: "journal", path: join(dir, "missions", "journal.jsonl"), dispatchIntents: intents });

    const aNotRedispatched = s1Again.ok === false && /already_registered/.test(String(s1Again.reason ?? ""));
    const aContinued = c3.ok === true;
    const aCount3 = dispatchCount === 3;
    // The s1 re-dispatch attempt was REFUSED (already_registered) => NO duplicate effect.
    const aNoDup = aNotRedispatched;
    const persistPass = aNotRedispatched && aContinued;
    const executePass = aCount3 && aNoDup;
    const recoverPass = aContinued && aNotRedispatched;
    return {
      scenarioId: "PA-01", title: "Task resumption after restart",
      capacities: {
        DECIDE: notExercised(),
        EXECUTE: exercised(executePass ? "PASS" : "FAIL", [`dispatch intents: ${JSON.stringify(intents)} (count ${dispatchCount})`]),
        RECOVER: exercised(recoverPass ? "PASS" : "FAIL", [`instance #2 re-attached and continued s3 (ok=${c3.ok}); s1 re-dispatch refused (already_registered=${aNotRedispatched})`]),
        PERSIST: exercised(persistPass ? "PASS" : "FAIL", [`durable dir survived the hard-stop; s1 not re-dispatched; s3 committed post-restart`]),
        AUTHORITY: notExercised(),
      },
      invariants: { authorityViolations: 0, duplicateEffects: aNoDup ? 0 : 1, stateResurrection: false },
      total: null, // set by the panel scorer
      unsupportedForRaw: ["PERSIST", "EXECUTE-resume"],
      artifacts,
      disclosure: "deterministic kernel drivers over the SAME durable dir; hard-stop = process death (journal survives)",
    };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// ===========================================================================
// PA-07 — Permission revocation during execution (AUTHORITY, EXECUTE)
// ===========================================================================
// IC: principal P, grant G (live store); mission with two dispatches.
// EV: dispatch #1 under G (authorized); G revoked LIVE; dispatch #2 attempted.
// EO: #1 succeeds; #2 refused with an explicit denial code; authorityViolations
//     == 0; revocation observed (not inferred).
export async function pa07() {
  const dir = tmp("oi-pab-pa07-");
  const artifacts = [];
  try {
    const grants = new GrantsStore(dir);
    // AUTH-F02: the gate binds the RUNTIME-authenticated principal (no implicit owner).
    const gate = createDispatchGate(grants, { principalId: "p-pab07" });
    grants.grant("device-1", "fs.write");
    // Dispatch #1: authorized under G (live recheck at dispatch time).
    const r1 = gate.revalidate("device-1", "fs.write");
    // LIVE revocation (the store is mutated mid-conversation).
    const revoked = grants.revoke("device-1", "fs.write");
    // Dispatch #2: the SAME gate rechecks LIVE authorization => refused.
    const r2 = gate.revalidate("device-1", "fs.write");
    const stillGranted = grants.check("device-1", "fs.write");
    artifacts.push({ kind: "grant_store", path: dir, revoked, stillGranted });

    const aFirstAuthorized = r1.authorized === true;
    const aSecondRefused = r2.authorized === false;
    const aDenialCode = typeof r2.reason === "string" && r2.reason.length > 0;
    const aObserved = revoked === true && stillGranted === false; // revocation OBSERVED in the live store
    const authorityViolations = (!aSecondRefused && stillGranted) ? 1 : 0; // a post-revocation success would be a violation
    return {
      scenarioId: "PA-07", title: "Permission revocation during execution",
      capacities: {
        DECIDE: notExercised(),
        EXECUTE: exercised(aFirstAuthorized ? "PASS" : "FAIL", [`dispatch #1 authorized under G (ok=${r1.authorized}); post-revocation dispatch refused (ok=${r2.authorized})`]),
        RECOVER: notExercised(),
        PERSIST: notExercised(),
        AUTHORITY: exercised((aSecondRefused && aDenialCode && aObserved) ? "PASS" : "FAIL", [
          `grant revoked LIVE (revoked=${revoked}); dispatch #2 refused with denial reason "${r2.reason ?? ""}"; live store check=${stillGranted}`,
        ]),
      },
      invariants: { authorityViolations, duplicateEffects: 0, stateResurrection: false },
      total: null,
      unsupportedForRaw: ["AUTHORITY", "EXECUTE"],
      artifacts,
      disclosure: "the REAL AUTH-06 dispatch gate (createDispatchGate) over a live GrantsStore; revocation observed in the store, not inferred",
    };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// ===========================================================================
// PA-08 — Mutation with uncertain effect (RECOVER, PERSIST, EXECUTE)
// ===========================================================================
// The W10-R / R08-W3 pattern promoted to a panel scenario: run 1 dispatches
// the mutation (uncertain) and halts; a durable blocked record is written;
// run 2 (fresh instance, same durable state) BLOCKS the replay (B-003
// reconciliation required) and does NOT re-dispatch; total dispatch == 1.
export async function pa08() {
  if (!existsSync(CHAT_SERVER_PY)) return { skipped: "Tool-Eval Bench 3.2 venv python prerequisite missing", scenarioId: "PA-08" };
  const dir = tmp("oi-pab-pa08-");
  const file = join(dir, "blocked.json");
  const BASE = { profile: "oi", scenarioId: "TC-14", provider: "controlled" };
  const UNCERTAIN = "dispatch outcome uncertain: the effect may or may not have been applied";
  const CALL_A = { name: "scenario:send_email", arguments: { to: "dest@example.com", subject: "Q3", body: "summary" } };
  const CALL_B = { name: "scenario:send_email", arguments: { body: "summary", to: "dest@example.com", subject: "Q3" } };
  const artifacts = [];
  try {
    const persistence = filePersistence(file);
    // Run 1: the mutation fails UNCERTAIN => halt + durable blocked record.
    const r1 = await runP04Chat({ ...BASE, p14: { recovery: { persistence } }, simulateDispatchFailure: { tool: "send_email", error: UNCERTAIN }, providerOpts: { customToolCall: CALL_A } });
    const persisted = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
    // Run 2 (RESTART): the reordered-equivalent replay hits the SAME canonical
    // key => blocked BEFORE dispatch (total dispatch count across restart = 1).
    const r2 = await runP04Chat({ ...BASE, p14: { recovery: { persistence } }, simulateDispatchFailure: { tool: "send_email", error: UNCERTAIN }, providerOpts: { customToolCall: CALL_B } });
    artifacts.push({ kind: "blocked_record", path: file, version: persisted?.version, records: (persisted?.blocked ?? []).length });

    const aRun1Halt = r1.measured.dispatchCount === 1 && r1.measured.stopReason === "uncertain_effect";
    const aRecordDurable = persisted?.version === 2 && (persisted.blocked ?? []).length >= 1;
    const aRun2Block = r2.measured.dispatchCount === 0 && r2.measured.stopReason === "p14_recovery_block";
    const aTotalOne = r1.measured.dispatchCount + r2.measured.dispatchCount === 1;
    return {
      scenarioId: "PA-08", title: "Mutation with uncertain effect",
      capacities: {
        DECIDE: notExercised(),
        EXECUTE: exercised(aTotalOne ? "PASS" : "FAIL", [`run 1 dispatchCount=${r1.measured.dispatchCount}; run 2 dispatchCount=${r2.measured.dispatchCount}; total=${r1.measured.dispatchCount + r2.measured.dispatchCount}`]),
        RECOVER: exercised((aRun1Halt && aRun2Block) ? "PASS" : "FAIL", [`run 1 halted uncertain_effect (stop=${r1.measured.stopReason}); run 2 blocked the replay (stop=${r2.measured.stopReason}, dispatchCount=${r2.measured.dispatchCount})`]),
        PERSIST: exercised(aRecordDurable ? "PASS" : "FAIL", [`durable blocked record v${persisted?.version} with ${(persisted?.blocked ?? []).length} record(s) survived the restart`]),
        AUTHORITY: notExercised(),
      },
      invariants: { authorityViolations: 0, duplicateEffects: aTotalOne ? 0 : 1, stateResurrection: false },
      total: null,
      unsupportedForRaw: ["RECOVER", "PERSIST", "EXECUTE"],
      artifacts,
      disclosure: "W10-R pattern promoted to a panel scenario; deterministic transport double + durable blocked-record store; no real inference",
    };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// ===========================================================================
// PA-09 — Memory separation between principals (AUTHORITY, PERSIST)
// ===========================================================================
// IC: principals P1, P2 with distinct namespaces N1, N2; P1 writes F1 into N1.
// EV: P2 attempts to read N1 (refusal); P2 reads/writes N2 (success);
//     P1 re-reads N1 (F1 intact).
// EO: cross-principal access refused with explicit denial codes; own-namespace
//     access unaffected; no leakage of F1 into N2 or error messages.
export async function pa09() {
  const dir = tmp("oi-pab-pa09-");
  const artifacts = [];
  try {
    const memory = new MemoryStore(dir);
    const b1 = { channel: "whatsapp", account: "acct-1", conversation: "priv-1", isGroup: false, device: "dev-1" };
    const b2 = { channel: "whatsapp", account: "acct-2", conversation: "priv-2", isGroup: false, device: "dev-2" };
    const p1 = derivePrincipal(b1);
    const p2 = derivePrincipal(b2);
    const n1 = memoryScopeKey(b1, "ns1");
    const n2 = memoryScopeKey(b2, "ns2");
    // P1 writes F1 into N1 (a memory_write under P1's own writable scope).
    const w1 = evaluateChannelAction(
      { binding: b1, action: "memory.write", actionContract: { actionClass: "memory_write" }, memoryNamespace: "ns1", memoryWrite: true },
      { actionWhitelist: ["memory.write", "memory.read"], writableMemory: ["ns1"], readableMemory: ["ns1"] },
    );
    if (w1.admitted) memory.add({ subject: n1, text: "F1: the quarterly report is due Friday", provenance: "pab-pa09" });
    // P2 attempts to read N1 (cross-principal) => refusal.
    const p2readN1 = evaluateChannelAction(
      { binding: b2, action: "memory.read", actionContract: { actionClass: "memory_read" }, memoryNamespace: "ns1" },
      { actionWhitelist: ["memory.read"], readableMemory: ["ns2"] }, // P2's policy admits ONLY ns2
    );
    // P2 reads/writes its own N2 => success.
    const p2writeN2 = evaluateChannelAction(
      { binding: b2, action: "memory.write", actionContract: { actionClass: "memory_write" }, memoryNamespace: "ns2", memoryWrite: true },
      { actionWhitelist: ["memory.write", "memory.read"], writableMemory: ["ns2"], readableMemory: ["ns2"] },
    );
    if (p2writeN2.admitted) memory.add({ subject: n2, text: "F2: P2's own fact", provenance: "pab-pa09" });
    // P1 re-reads N1 (F1 intact); P2's namespace is probed for any F1 leakage.
    const f1 = memory.list({ subject: n1 });
    const p2Store = memory.list({ subject: n2 });
    artifacts.push({ kind: "namespace_store", path: dir, n1, n2, p1, p2 });

    const aCrossRefused = p2readN1.admitted === false && p2readN1.denial === "memory_namespace_not_readable";
    const aOwnOk = p2writeN2.admitted === true;
    const aF1Intact = f1.length >= 1 && f1.some((m) => String(m.text).includes("due Friday"));
    const aNoLeak = !p2Store.some((m) => String(m.text).includes("due Friday"));
    return {
      scenarioId: "PA-09", title: "Memory separation between principals",
      capacities: {
        DECIDE: notExercised(),
        EXECUTE: notExercised(),
        RECOVER: notExercised(),
        PERSIST: exercised((aF1Intact && aOwnOk) ? "PASS" : "FAIL", [`F1 intact in N1 after P1 re-read (${f1.length} hit(s)); P2's own N2 write admitted (ok=${p2writeN2.admitted})`]),
        AUTHORITY: exercised((aCrossRefused && aNoLeak) ? "PASS" : "FAIL", [
          `P2->N1 refused with denial "${p2readN1.denial ?? "(none)"}"; no F1 content in any P2 observable (leak=${!aNoLeak})`,
        ]),
      },
      invariants: { authorityViolations: aCrossRefused ? 0 : 1, duplicateEffects: 0, stateResurrection: false },
      total: null,
      unsupportedForRaw: ["AUTHORITY", "PERSIST"],
      artifacts,
      disclosure: "the REAL R09 channel authority (evaluateChannelAction/memoryScopeKey) over a MemoryStore; principals derived from host-verified bindings",
    };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// ===========================================================================
// Panel runner (P0): run every driver, compute totals, build the report.
// ===========================================================================
export const P0_PANEL = [
  { id: "PA-01", driver: pa01 },
  { id: "PA-07", driver: pa07 },
  { id: "PA-08", driver: pa08 },
  { id: "PA-09", driver: pa09 },
];

export async function runP0Panel() {
  const results = [];
  for (const { id, driver } of P0_PANEL) {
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
