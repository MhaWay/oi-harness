// ============================================================================
// c-w01r-precision.test.ts — C-W01-R checkpoint-03 precision (GPT
// REV-C-001-06, checkpoint 03 "Precisazioni da preservare"):
//  1. configureWatch(): la convergenza NON deve sovrascrivere
//     configurazioni autorevoli, azzerare cooldown, rimuovere sospensioni
//     o ampliare il ceiling — la convergenza registra SOLO un watch
//     ASSENTE; un watch ESISTENTE mantiene la sua config autorevole.
//  2. Rifiuti del gate: distinguere DEFINITIVI da TEMPORANEI — un watch
//     SOSPESO (definitivo, operator-gated) NON deve generare tentativi di
//     recovery perpetui: sweep delle occorrenze + recovery re_evaluate
//     DIFFERiscono (audit); il resume riarma la STESSA identita.
//
// Node --experimental-strip-types: NO enums / NO namespaces / NO parameter
// properties. Additive file: frozen files are NEVER touched; existing
// assertions are NEVER modified. The ONLY fakes: the PROVIDER (model seam)
// and the chat seam — the units under test are NEVER mocked.
// ============================================================================

import test from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { GrantsStore } from "@o-harness/core";
import { PresenceGateway } from "../src/presence-gateway.ts";
import { requireFullDurableHook } from "../src/core/durable-kernel.ts";
import type { DurableBoundaryHook } from "../src/core/durable-kernel.ts";
import type { EvaluationProvider, EvaluationProviderInput, EvaluationProviderOutput } from "../src/presence-control-plane.ts";
import { tmpDir } from "./int-c-controlled-transport.ts";

/** The fixed clock: deterministic occurrence/wake identities. */
const T0 = 1_700_000_000_000;

/** R-5: the mission's OWN ABSOLUTE deadline must be in the REAL future. */
function realFutureDeadline(): number {
  return Math.max(3_600_000, Date.now() - T0 + 3_600_000);
}

/** Scripted tool-less evaluator at the PROVIDER boundary (the ONLY model
 *  fake — INT-C discipline): ACT_PROPOSAL with the authoritative
 *  proposedEffects binding (PO-11). */
function actProvider(task: string, objectiveId: string | undefined, effectsRef: string): EvaluationProvider & { calls: number } {
  const provider = {
    calls: 0,
    async evaluate(input: EvaluationProviderInput): Promise<EvaluationProviderOutput> {
      provider.calls += 1;
      return {
        schemaVersion: "evaluation-result-v1",
        kind: "ACT_PROPOSAL",
        reason: "the scheduled condition warrants the mission (precision script)",
        wakeId: input.wakeId,
        proposedMission: { task, ...(objectiveId !== undefined ? { objectiveId } : {}), effort: "low", proposedEffects: [effectsRef] },
        evaluatedAt: T0,
      };
    },
  };
  return provider;
}

/** The PROVIDER that is DOWN (the honest failure injection for the
 *  recovery-deferral test): every evaluation attempt THROWS. */
function downProvider(): EvaluationProvider & { calls: number } {
  const provider = {
    calls: 0,
    async evaluate(_input: EvaluationProviderInput): Promise<EvaluationProviderOutput> {
      provider.calls += 1;
      throw new Error("model down");
    },
  };
  return provider;
}

/** The witness chat seam (c-w08 shape): the REAL per-invocation durable
 *  hook lifecycle; the mission closes with "completed" (no dispatches —
 *  the close invariants hold trivially). */
function seam(calls: string[]) {
  return async (sessionId: string, message: string, hookOpts?: { principalId?: string; durableHook?: DurableBoundaryHook }): Promise<{ text: string }> => {
    const hook = hookOpts?.durableHook;
    calls.push(String(sessionId) + ":" + String(message));
    if (!hook) throw new Error("precision witness: the governed chat arrived WITHOUT the per-invocation durable hook (B3-1 violated)");
    requireFullDurableHook(hook);
    hook.openMission({ principalId: hookOpts?.principalId, sessionId });
    hook.commitPreActivityBudget("governed mission: irrigate zone A");
    hook.closeMission("completed");
    return { text: "valve opened" };
  };
}

// ============================================================================
// 1. Convergence non-destructiveness + suspended-watch sweep deferral
// ============================================================================

test("C-W01-R precision: convergence NEVER overwrites authoritative watch config; a SUSPENDED watch defers (audited) instead of perpetual recovery attempts; the resume re-arms the SAME identity", async (t) => {
  const dir = tmpDir("oi-prec-a-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const audits: Array<{ event: string; meta: Record<string, unknown> }> = [];
  const chatCalls: string[] = [];
  const grants = new GrantsStore(join(dir, "grants"));
  grants.grant("local", "read");
  const provider = actProvider("irrigate zone A", "obj-prec-a", "effect:prec-a-valve");
  const pg = new PresenceGateway({
    missionEnvelope: { inferences: 8 },
    dataDir: dir,
    grants,
    chat: seam(chatCalls),
    evaluationProvider: provider,
    audit: (event, meta) => { audits.push({ event: String(event), meta: (meta ?? {}) as Record<string, unknown> }); },
    principalPolicy: ["read"],
    ownerAuthorizations: ["read"],
    // C-F02-R2 (REV-C-001-10, OPTION B — adaptation DOCUMENTED): the
    // AUTHENTICATED OWNER (host-wired identity) drives the launch
    // ownership axis — the service-titled objective WITHOUT a matching
    // logical binding is REFUSED (the hybrid exception is FORBIDDEN).
    ownerPrincipalId: "owner-prec",
    // C-F02-R: the EXPLICIT action scope for this watch (jobId "prec-a"
    // => scheduleId "rpc-prec-a") — the ceiling source (the observation
    // remit NEVER confers authority).
    watchActionScopes: { "sched:rpc-prec-a": ["read"] },
    missionDeadlineMs: realFutureDeadline(),
    developmentOnly: true,
    now: () => T0,
  });
  // C-F02-R2: the logical-owner binding (the technical ownerPrincipalId
  // — the B-003 stamp / the frozen bookend filter — stays UNCHANGED).
  pg.objectives.createObjective({ objectiveId: "obj-prec-a", goal: "keep zone A watered", ownerPrincipalId: pg.principalId, logicalOwnerPrincipalId: "owner-prec", governed: true });
  // The owner registers the watch with AUTHORITATIVE bounds + suspends it.
  // C-F02-R2 (DOCUMENTED): the watch's persisted owner is the
  // AUTHENTICATED OWNER (the TECHNICAL identity is EXECUTION-ONLY — it
  // can NEVER be an implicit objective owner); the resume re-arms the
  // SAME logical identity.
  pg.attention.configureWatch({ watchId: "sched:rpc-prec-a", ownerPrincipalId: "owner-prec", remit: ["scheduled", "read"], governed: true, bounds: { wakesPerDay: 2, cooldownMs: 60_000 } });
  assert.equal(pg.attention.suspendWatch("sched:rpc-prec-a"), true);

  // (1) The direct fire: the gate REFUSES (suspended) with ZERO model
  // calls and ZERO budget consumption (C-N02/C-W01-R).
  const r = await pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "prec-a" });
  assert.match(String(r.text), /refus/i);
  assert.equal(provider.calls, 0, "a gate refusal makes ZERO model calls");
  assert.equal(pg.attention.getBoundsState("sched:rpc-prec-a").wakesUsed, 0, "a gate refusal consumes NO budget");
  // The suspension + the authoritative bounds SURVIVE the convergence
  // (checkpoint-03: NO overwriting, NO cooldown zeroing, NO ceiling widening).
  assert.equal(pg.attention.getBoundsState("sched:rpc-prec-a").suspended, true, "the convergence NEVER removes the suspension");
  const wA = pg.attention.getWatch("sched:rpc-prec-a");
  assert.equal(wA.bounds.wakesPerDay, 2, "the convergence NEVER resets the ceiling");
  assert.equal(wA.bounds.cooldownMs, 60_000, "the convergence NEVER zeros the cooldown");

  // (2) The occurrence stays RECOVERABLE (event_delivered — honest) and
  // the sweep DEFERS (audited) instead of perpetual attempts.
  const occ0 = pg.temporal.listOccurrences()[0].occurrence;
  assert.equal(occ0.deliveryState, "event_delivered");
  const s1 = await pg.tickOnce();
  assert.deepEqual(s1.errors, []);
  assert.equal(provider.calls, 0, "the suspended watch generates NO recovery attempt (DEFINITIVE refusal => defer)");
  assert.ok(audits.some((x) => x.event === "presence.occurrence.deferred_suspended"), "the deferral is audited (explicit, durable)");
  assert.equal(pg.attention.getBoundsState("sched:rpc-prec-a").suspended, true, "the suspension survives the tick");

  // (3) The operator RESUME re-arms the SAME identity: the next sweep
  // fires it; the authoritative bounds survive the fire.
  assert.equal(pg.attention.unsuspendWatch("sched:rpc-prec-a"), true);
  const s2 = await pg.tickOnce();
  assert.deepEqual(s2.errors, []);
  assert.equal(provider.calls, 1, "the resumed watch fires the SAME occurrence");
  const occ = pg.temporal.listOccurrences()[0].occurrence;
  assert.equal(occ.deliveryState, "processing_completed");
  const wB = pg.attention.getWatch("sched:rpc-prec-a");
  assert.equal(wB.bounds.wakesPerDay, 2);
  assert.equal(wB.bounds.cooldownMs, 60_000, "the authoritative bounds survive the fire");
  const contribs = pg.objectives.getContributions("obj-prec-a");
  assert.equal(contribs.length, 1);
  assert.equal(contribs[0].outcome, "succeeded", "CLOSED(completed) + no unclear effects => derived 'succeeded'");
  assert.equal(chatCalls.length, 1, "the chat ran EXACTLY once (the refusals made ZERO calls)");
});

// ============================================================================
// 2. Wake recovery deferral (re_evaluate) for a suspended watch
// ============================================================================

test("C-W01-R precision: the wake recovery DEFERS a suspended watch (audited; the wake stays UNFINISHED — honest); the resume re-arms the re-evaluation of the SAME wake", async (t) => {
  const dir = tmpDir("oi-prec-b-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const audits: Array<{ event: string; meta: Record<string, unknown> }> = [];
  const grants = new GrantsStore(join(dir, "grants"));
  grants.grant("local", "read");
  const provider = downProvider();
  const pg = new PresenceGateway({
    missionEnvelope: { inferences: 8 },
    dataDir: dir,
    grants,
    chat: async () => ({ text: "should never happen" }),
    evaluationProvider: provider,
    audit: (event, meta) => { audits.push({ event: String(event), meta: (meta ?? {}) as Record<string, unknown> }); },
    principalPolicy: ["read"],
    ownerAuthorizations: ["read"],
    developmentOnly: true,
    now: () => T0,
  });

  // The fire: the evaluation FAILS (the provider is down) => the wake is
  // durably RESERVED but UNRESOLVED; the occurrence bookend DELEGATES
  // (C-W06-R problem A: event_delivered, recoverable).
  const r = await pg.governedSchedulerChat("main", "daily zone check", { jobId: "prec-b" });
  assert.match(String(r.text), /refus/i);
  const callsBefore = provider.calls;
  assert.ok(callsBefore >= 1);
  assert.notEqual(pg.ledger.list()[0].state, "outcome_recorded", "the wake is UNRESOLVED");
  assert.equal(pg.temporal.listOccurrences()[0].occurrence.deliveryState, "event_delivered");

  // The operator SUSPENDS the watch (DEFINITIVE refusal).
  pg.attention.suspendWatch("sched:rpc-prec-b");
  const s1 = await pg.tickOnce();
  assert.deepEqual(s1.errors, []);
  // BOTH loops (the occurrence sweep + the wake recovery) DEFER: ZERO
  // attempts while suspended — NO perpetual recovery attempts.
  assert.equal(provider.calls, callsBefore, "the suspended watch generates NO recovery attempt (BOTH loops defer)");
  assert.ok(audits.some((x) => x.event === "presence.occurrence.deferred_suspended"), "the occurrence-sweep deferral is audited");
  assert.ok(audits.some((x) => x.event === "presence.recovery.deferred_suspended"), "the wake-recovery deferral is audited");
  assert.notEqual(pg.ledger.list()[0].state, "outcome_recorded", "the wake stays UNFINISHED (honest — never fabricated)");

  // The RESUME re-arms: the SAME wake is re-evaluated (the attempt fails
  // again — the provider is down — but the ATTEMPT resumes; NO
  // fabrication of an outcome).
  assert.equal(pg.attention.unsuspendWatch("sched:rpc-prec-b"), true);
  const s2 = await pg.tickOnce();
  assert.deepEqual(s2.errors, []);
  assert.ok(provider.calls > callsBefore, "the resumed watch re-arms the re-evaluation of the SAME wake");
  assert.notEqual(pg.ledger.list()[0].state, "outcome_recorded", "a failed re-evaluation NEVER fabricates an outcome");
});