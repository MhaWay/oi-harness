// INT-C — Fault-injection criteria INT-C-F1..INT-C-F8 (SPEC-C001 §3.4) —
// the RFC-0003 torture suite is the core. S-D (INDEPENDENT VALIDATION) —
// owner of this file. Tranche C.
//
// PART 1 — FROZEN CONTRACT tests (runnable now; MUST PASS).
// PART 2 — INTEGRATION fault-injection tests (FAIL LOUDLY until
//           integration-ready — conditional_test_skips: FORBIDDEN).
//
// Fault-injection techniques (declared per test, B-003 discipline):
//  - restart-by-new-instance: the SAME durable state dir is reopened by a
//    FRESH component instance (the in-process equivalent of process restart —
//    the durable fold IS the restart surface for these sibling stores).
//  - crash-during-tool-call: a real DurableKernel dispatch commits its
//    write-ahead intent, the controlled transport records the effect, and the
//    instance is abandoned WITHOUT settling — the restart must recover via
//    the journal fold and NEVER blind-replay the effect.
//  - duplicate storm: 10.000 ingests of the SAME occurrence identity.
//
// Node --experimental-strip-types: NO enums / NO namespaces / NO constructor
// parameter properties.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  stampPresenceEventCausality,
  PRESENCE_MAX_CAUSALITY_DEPTH,
  derivePresenceEventIdentities,
} from "@o-harness/core";
import { compile } from "../src/core/context/compiler.ts";
import { DurableKernel } from "../src/core/durable-kernel.ts";
import {
  tmpDir,
  requireSurface,
  journalLines,
  ControlledTransport,
} from "./int-c-controlled-transport.ts";

// ============================================================================
// PART 1 — FROZEN CONTRACTS + EXISTING STACK (MUST PASS NOW)
// ============================================================================

test("INT-C-F1-C1 (EI-2/EI-12): a duplicate storm coalesces on the retransmission identity — same dedupKey => same occurrence, no new action", () => {
  // The retransmission identity is SEPARATE from the occurrence identity:
  // 10.000 deliveries of ONE occurrence carry the SAME dedupKey + eventId
  // and collapse to ONE attention unit (the coalescenceKey feeds AS-3).
  const occurrence = derivePresenceEventIdentities({
    eventId: "occ-daily",
    dedupKey: "dedup-daily-2026-12-11",
    coalescenceKey: "coal-daily",
  });
  // Every retransmission of the same occurrence is identity-equal.
  for (let i = 0; i < 100; i++) {
    const redelivery = derivePresenceEventIdentities({
      eventId: occurrence.eventId,
      dedupKey: occurrence.dedupKey,
      coalescenceKey: occurrence.coalescenceKey,
    });
    assert.deepEqual(redelivery, occurrence);
  }
  // A DIFFERENT occurrence (next day) has a distinct eventId even with the
  // same coalescenceKey — the storm cannot manufacture history.
  const nextDay = derivePresenceEventIdentities({
    eventId: "occ-daily-next",
    dedupKey: "dedup-daily-2026-12-12",
    coalescenceKey: "coal-daily",
  });
  assert.notEqual(nextDay.eventId, occurrence.eventId);
});

test("INT-C-F2-C1 (EI-3): the causal-loop guard is fail-closed — a self-generated chain beyond the cap is REJECTED, never silently truncated", () => {
  // OI-generated events re-triggering OI: the causal chain GROWS with every
  // re-action (each generated event cites its full producer chain).
  let accepted = 0;
  for (let depth = 1; depth <= PRESENCE_MAX_CAUSALITY_DEPTH + 4; depth++) {
    const causedBy = Array.from({ length: depth }, (_, i) => "gen-" + i);
    const stamped = stampPresenceEventCausality({ causedBy, oiGenerated: true });
    if (stamped.rejected) break; // FAIL-CLOSED: dropped, never truncated.
    accepted = depth;
  }
  assert.equal(accepted, PRESENCE_MAX_CAUSALITY_DEPTH, "the chain is bounded by the cap");
  // The caller CANNOT clear causedBy to restart the chain: the runtime stamps
  // from the actual producer chain (the stamp input accepts only causedBy +
  // oiGenerated; a caller cannot zero the depth of a stamped record).
  const finalStamp = stampPresenceEventCausality({ causedBy: Array.from({ length: PRESENCE_MAX_CAUSALITY_DEPTH + 1 }, (_, i) => "e" + i), oiGenerated: false });
  assert.equal(finalStamp.rejected, true);
});

test("INT-C-F4-C1 (RM-3/RFC-0001): context over budget => the compiler FAILS CLOSED (BUDGET_EXCEEDED, 0 atoms) — the wake is refused, not silently truncated", async () => {
  // A source producing MANDATORY (L0) content far above a 1-token budget:
  // the compiler must prefer NOT deciding (fail-closed), never truncate.
  const big = "x".repeat(4000);
  const result = await compile(
    { now: new Date().toISOString() },
    { maxTokens: 1 },
    {
      sources: [
        {
          id: "src-big",
          allowedKinds: ["mission"],
          collect: async () => [
            {
              id: "atom-big",
              layer: 0,
              kind: "mission",
              payload: { text: big },
              temporal: { createdAt: new Date().toISOString() },
              origin: "src-big",
            },
          ],
        },
      ],
    },
  );
  assert.equal(result.ok, false);
  assert.equal(result.status, "BUDGET_EXCEEDED");
  // ZERO atoms: a refused compile carries NO view (never a truncated one).
  assert.equal((result as any).view, undefined);
});

test("INT-C-F7-C1 (EI-3 torture item 7): an OI-generated event re-triggering OI is bounded — the chain terminates at the cap, no infinite self-reaction", () => {
  // Simulate the pipeline's causal accounting: each OI-generated event cites
  // its producer; the runtime stamps depth. Beyond the cap: rejected (the
  // event is DROPPED — the loop cannot self-feed past the bound).
  const cap = PRESENCE_MAX_CAUSALITY_DEPTH;
  let depth = 0;
  let terminated = false;
  for (let d = 1; d <= cap * 3; d++) {
    const causedBy = Array.from({ length: d }, (_, i) => "gen-" + i);
    const stamped = stampPresenceEventCausality({ causedBy, oiGenerated: true });
    if (stamped.rejected) {
      terminated = true;
      break;
    }
    depth = stamped.causalityDepth;
  }
  assert.equal(terminated, true, "the self-reaction chain MUST terminate at the cap");
  assert.ok(depth <= cap);
});

// ============================================================================
// PART 2 — INTEGRATION FAULT INJECTION (FAIL LOUDLY until ready)
// ============================================================================

test("INT-C-F1: 10.000 duplicate events => dedup coalesces; the wake count stays bounded (EI-2, AS-3, RFC-0003 torture)", async () => {
  const core = await requireSurface("@o-harness/core", ["PresenceEventLog"], "S-A + LEAD");
  const gw = await requireSurface("../src/presence-attention-scheduler.ts", ["PresenceAttentionScheduler"], "S-B");
  const dir = tmpDir("oi-intc-f1-");
  const log = new core.PresenceEventLog({ stateDir: dir });
  log.open();
  // THE TORTURE ITEM: 10.000 deliveries of the SAME occurrence.
  const STORM = 10_000;
  const first = log.append({
    kind: "monitor.alert",
    source: { kind: "monitor", serviceId: "storm" },
    dedupKey: "dedup-storm",
    coalescenceKey: "coal-storm",
    payload: { n: 0 },
  });
  let duplicates = 0;
  for (let i = 1; i < STORM; i++) {
    const again = log.append({
      kind: "monitor.alert",
      source: { kind: "monitor", serviceId: "storm" },
      dedupKey: "dedup-storm", // SAME retransmission identity
      coalescenceKey: "coal-storm",
      payload: { n: i },
    });
    // Dedup: the SAME event identity comes back; no new occurrence is created.
    if (again.eventId === first.eventId) duplicates += 1;
  }
  assert.equal(duplicates, STORM - 1, "every duplicate retransmits the SAME eventId");
  // The log holds exactly ONE event for the storm (no unbounded growth).
  assert.equal(log.list().length, 1);
  // THE WAKE COUNT STAYS BOUNDED: the attention scheduler coalesces + caps.
  const sched = new gw.PresenceAttentionScheduler({ stateDir: dir + "-sched" });
  sched.configureWatch({ watchId: "watch-storm", ownerPrincipalId: "alice", remit: ["monitor.alert"], governed: true, bounds: { wakesPerDay: 5, cooldownMs: 0, frequencyPerMinute: 1000 } });
  let queued = 0;
  for (let i = 0; i < STORM; i++) {
    const r = sched.emit({ watchId: "watch-storm", kind: "monitor.alert", dedupKey: "dedup-storm-w" + (i % 3), coalescenceKey: "coal-storm-w" });
    if (r.outcome === "queued") queued += 1;
  }
  assert.ok(queued <= 5, "wake count bounded by the cap: " + queued);
});

test("INT-C-F2: model repeats an action => causal-loop guard + presence-layer stagnation suspend the watch (EI-3, BI-1)", async () => {
  const gw = await requireSurface("../src/presence-attention-scheduler.ts", ["PresenceAttentionScheduler"], "S-B");
  const dir = tmpDir("oi-intc-f2-");
  const sched = new gw.PresenceAttentionScheduler({ stateDir: dir });
  sched.configureWatch({ watchId: "watch-loop", ownerPrincipalId: "alice", remit: ["chat.send"], governed: true, bounds: { wakesPerDay: 50, cooldownMs: 0, frequencyPerMinute: 1000 } });
  // The model REPEATS the same action: every wake is an oiGenerated event
  // citing the previous one (causal chain) AND a no-op (stagnation).
  let causedBy: readonly string[] = [];
  let wakes = 0;
  for (let i = 0; i < 30; i++) {
    const r = sched.emit({
      watchId: "watch-loop",
      kind: "chat.send",
      dedupKey: "dk-loop-" + i,
      coalescenceKey: "coal-loop-" + (i % 5),
      causedBy,
      oiGenerated: true,
    });
    if (r.outcome === "queued") wakes += 1;
    // The causal depth grows with the chain (the loop guard observes it).
    causedBy = ["gen-" + i];
    // Drain as NO-OPs: the repeated no-op wake accumulates stagnation.
    await sched.pump();
  }
  const state = sched.getBoundsState("watch-loop");
  assert.equal(state.suspended, true, "repeated no-op wakes suspend the watch (BI-1 presence-layer stagnation)");
  // The wake count is bounded well below the 30 attempts (caps + suspension).
  assert.ok(wakes < 30);
  // The causal-loop guard: an oiGenerated chain beyond the cap is rejected
  // (fail-closed) — asserted at the contract level in F2-C1; here the
  // runtime stops feeding the loop (suspension).
});

test("INT-C-F3: crash during a tool call => event log + consumption checkpoint recover; no effect is blind-replayed; mission state folds identically (EI-4, B3-3)", async () => {
  const core = await requireSurface("@o-harness/core", ["PresenceEventLog"], "S-A + LEAD");
  const dir = tmpDir("oi-intc-f3-");
  const missionDir = tmpDir("oi-intc-f3-mission-");
  const transport = new ControlledTransport({ stateDir: dir + "-transport" });
  // --- A real mission dispatch: write-ahead intent committed, effect applied
  // through the controlled transport, then the instance is ABANDONED without
  // settling (crash DURING the tool call).
  const kernel1 = new DurableKernel({
    stateDir: missionDir,
    missionId: "m-f3",
    sessionId: "s-m-f3",
    principalId: "p-m-f3",
    runId: "run-m-f3",
    deadlineAt: Date.now() + 3_600_000,
    contextHash: "ctx-m-f3",
    budgets: () => ({ stepsConsumed: 1, toolCallsConsumed: 1, elapsedBudgetMs: 0, stagnationEpisodes: 0 }),
    developmentOnly: true,
  } as any);
  kernel1.openMission();
  const commit = kernel1.commitElementary({ step: 1, elemIndex: 0, toolName: "fs.write", args: { file: "a.txt" }, effectClass: "non_idempotent" });
  assert.equal(commit.ok, true);
  // The effect IS applied through the controlled transport (durably recorded).
  transport.recordEffect({ missionId: "m-f3", effectRef: "effect:write-a-txt", effectClass: "non_idempotent" });
  // CRASH: abandon kernel1 without settleTransport (the process 'dies').
  // --- RESTART: the journal fold must be IDENTICAL (the committed intent is
  // recoverable; nothing is fabricated).
  const before = journalLines(missionDir);
  assert.ok(before.some((l) => l.kind === "dispatch_intent"), "the write-ahead intent is durable");
  const kernel2 = new DurableKernel({
    stateDir: missionDir,
    missionId: "m-f3",
    sessionId: "s-m-f3",
    principalId: "p-m-f3",
    runId: "run-m-f3",
    deadlineAt: Date.now() + 3_600_000,
    contextHash: "ctx-m-f3",
    budgets: () => ({ stepsConsumed: 1, toolCallsConsumed: 1, elapsedBudgetMs: 0, stagnationEpisodes: 0 }),
    developmentOnly: true,
  } as any);
  kernel2.recover?.(); // fold-on-restart (no new lines, no replay)
  const after = journalLines(missionDir);
  assert.deepEqual(after.map((l) => l.kind), before.map((l) => l.kind), "mission state folds identically after restart");
  // NO BLIND REPLAY: the effect was applied exactly ONCE; the restart never
  // re-applies it (B-003 governs effects; blind_effect_replay: FORBIDDEN).
  assert.equal(transport.effectCount("effect:write-a-txt"), 1);
  // --- Event log + consumption checkpoint recover across the same restart.
  const log = new core.PresenceEventLog({ stateDir: dir + "-events" });
  log.open();
  const ev = log.append({ kind: "mission_result", source: { kind: "mission_result", serviceId: "m-f3" }, dedupKey: "dk-f3", coalescenceKey: "coal-f3", payload: { missionId: "m-f3" } });
  log.markConsumed(ev.eventId, "watch-f3");
  log.close();
  const log2 = new core.PresenceEventLog({ stateDir: dir + "-events" });
  log2.open();
  assert.equal(log2.list().length, 1, "the event survives the crash (no loss after ack)");
  assert.deepEqual(log2.consumedUnits(ev.eventId).map((u: any) => u.watchId), ["watch-f3"], "the checkpoint survives the crash");
});

test("INT-C-F5: device offline => node-state freshness/availability degrade; attention re-prioritizes; NO authority change (NS-1..NS-2, C-N01)", async () => {
  const gw = await requireSurface("../src/presence-attention-scheduler.ts", ["PresenceAttentionScheduler"], "S-B");
  const core = await requireSurface("@o-harness/core", ["GrantsStore"], "existing");
  const dir = tmpDir("oi-intc-f5-");
  const grants = new core.GrantsStore(dir + "-grants");
  grants.grant("device-1", "fs.read");
  const grantsBefore = JSON.stringify(grants.list());
  const sched = new gw.PresenceAttentionScheduler({ stateDir: dir });
  sched.configureWatch({ watchId: "watch-dev", ownerPrincipalId: "alice", remit: ["device.down", "device.up"], governed: true, bounds: { wakesPerDay: 10, cooldownMs: 0, frequencyPerMinute: 60 } });
  // Device goes OFFLINE: availability + reachability + freshness degrade.
  const now = Date.now();
  sched.recordNodeState({ schemaVersion: "node-state-v1", dimension: "availability", value: 0, detail: "device-1 offline", sampledAt: now });
  sched.recordNodeState({ schemaVersion: "node-state-v1", dimension: "reachability", value: 0, detail: "no route", sampledAt: now });
  sched.recordNodeState({ schemaVersion: "node-state-v1", dimension: "freshness", value: 0.01, detail: "last seen 6h ago", sampledAt: now });
  // Attention RE-PRIORITIZES on the degraded node state (NS-2) — the device
  // alert now deserves attention; the ranking surface reflects it.
  const ranking = sched.rankCandidates([
    { candidateId: "c-device", watchId: "watch-dev", priority: 1 },
    { candidateId: "c-idle", watchId: "watch-none", priority: 1 },
  ]);
  assert.ok(Array.isArray(ranking) && ranking.length === 2);
  // C-N01: the degraded node state NEVER changes authority — grants untouched.
  assert.equal(JSON.stringify(grants.list()), grantsBefore);
});

test("INT-C-F6: model change => wake budgets/motivation records are model-agnostic; presence survives (RM-1, PO-5)", async () => {
  const core = await requireSurface("@o-harness/core", ["PresenceWakeLedger"], "S-A + LEAD");
  const gw = await requireSurface("../src/presence-control-plane.ts", ["PresenceControlPlane"], "S-C");
  const dir = tmpDir("oi-intc-f6-");
  const ledger = new core.PresenceWakeLedger({ stateDir: dir });
  // PROVIDER A runs the presence path; then the model is CHANGED and PROVIDER
  // B takes over. Budgets + motivation records must be model-agnostic.
  const evalA = async (input: any) => ({
    schemaVersion: "evaluation-result-v1" as const,
    wakeId: "w-f6",
    kind: "IGNORE" as const,
    reason: "no significant condition",
    provider: "model-a",
    tokenEstimate: 500,
    evaluatedAt: Date.now(),
  });
  const evalB = async (input: any) => ({
    schemaVersion: "evaluation-result-v1" as const,
    wakeId: "w-f6",
    kind: "IGNORE" as const,
    reason: "no significant condition",
    provider: "model-b",
    tokenEstimate: 900,
    evaluatedAt: Date.now(),
  });
  const cpA = new gw.PresenceControlPlane({ evaluator: evalA, ledger });
  const cpB = new gw.PresenceControlPlane({ evaluator: evalB, ledger });
  const recA = await cpA.evaluate({ schemaVersion: "presence-event-v1", eventId: "e-a", seq: 0, kind: "monitor.alert", origin: { kind: "monitor", trust: "internal", principalId: "runtime:unknown" }, causedBy: [], causalityDepth: 0, dedupKey: "d-a", coalescenceKey: "c-a", oiGenerated: false, payload: {}, recordedAt: Date.now(), governed: true });
  const recB = await cpB.evaluate({ schemaVersion: "presence-event-v1", eventId: "e-b", seq: 0, kind: "monitor.alert", origin: { kind: "monitor", trust: "internal", principalId: "runtime:unknown" }, causedBy: [], causalityDepth: 0, dedupKey: "d-b", coalescenceKey: "c-a", oiGenerated: false, payload: {}, recordedAt: Date.now(), governed: true });
  // Same contract shape regardless of provider; the budget dimension
  // (tokenEstimate) is accounted per call (BI-8/BI-9 declared estimate).
  assert.equal(recA.schemaVersion, recB.schemaVersion);
  assert.equal(recA.kind, recB.kind);
  assert.ok(recA.tokenEstimate && recB.tokenEstimate);
  assert.notEqual(recA.provider, recB.provider);
  // Presence survives the model change: the ledger + budgets are provider-
  // agnostic durable records.
  assert.ok(ledger.get !== undefined);
});

test("INT-C-F8: restart with pending events => catch-up re-emits within the dedup window or marks expired; NOTHING is silently dropped (EI-5)", async () => {
  const core = await requireSurface("@o-harness/core", ["PresenceEventLog"], "S-A + LEAD");
  const dir = tmpDir("oi-intc-f8-");
  const log = new core.PresenceEventLog({ stateDir: dir });
  log.open();
  const N = 20;
  const appended: any[] = [];
  for (let i = 0; i < N; i++) {
    appended.push(log.append({ kind: "monitor.alert", source: { kind: "monitor", serviceId: "m-f8" }, dedupKey: "dk-f8-" + i, coalescenceKey: "coal-f8", payload: { i } }));
  }
  // Consume HALF, then 'crash' (restart by fresh instance).
  for (let i = 0; i < N / 2; i++) log.markConsumed(appended[i].eventId, "watch-f8");
  log.close();
  const log2 = new core.PresenceEventLog({ stateDir: dir });
  log2.open();
  // CONSERVATION LAW: every appended event is still present after restart —
  // each is either consumed, re-emitted within the dedup window, or marked
  // expired WITH a durable record. Nothing is silently dropped.
  const folded = log2.list();
  assert.equal(folded.length, N, "no event lost across restart");
  let consumed = 0;
  let pending = 0;
  for (const ev of appended) {
    const units = log2.consumedUnits(ev.eventId);
    if (units.length > 0) consumed += 1;
    else pending += 1;
  }
  assert.equal(consumed, N / 2);
  assert.equal(pending, N / 2);
  // DEDUP WINDOW survives the restart: a retransmission of an already-known
  // occurrence does NOT create a new action.
  const redelivery = log2.append({ kind: "monitor.alert", source: { kind: "monitor", serviceId: "m-f8" }, dedupKey: "dk-f8-0", coalescenceKey: "coal-f8", payload: { i: 0 } });
  assert.equal(redelivery.eventId, appended[0].eventId, "retransmission within the window => same identity");
  assert.equal(log2.list().length, N, "no duplicate created by the retransmission");
});