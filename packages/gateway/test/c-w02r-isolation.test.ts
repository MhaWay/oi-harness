// ============================================================================
// c-w02r-isolation.test.ts — C-W02-R(b)/(c) (GPT REV-C-001-06 residuals):
//   - (b) il principal del servizio NON rappresenta l'identità operativa:
//     autorizzazioni PER-PRINCIPAL (ownerAuthorizationsByPrincipal:
//     isolamento STRICT — principal sconosciuto => [] => ceiling VUOTO =>
//     REFUSE_ACT); seam owner autenticato (ownerPrincipalId).
//   - (c) il remit RESTRINGE: #watchRemit è base-only; le capability
//     entrano nel remit SOLO via la registrazione owner-driven
//     (#registeredRemit — config persistita); la derivazione legge il
//     remit PERSISTITO e non lo riamplica MAI (la revalidazione può solo
//     RESTRINGERE: grant revocati => ceiling vuoto => rifiuto).
//   TEST GPT: due principal distinti + due watch con autorizzazioni
//   differenti (isolamento del ceiling dimostrato per watch).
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
function actProvider(task: string, objectiveId: string, effectsRef: string): EvaluationProvider & { calls: number } {
  const provider = {
    calls: 0,
    async evaluate(input: EvaluationProviderInput): Promise<EvaluationProviderOutput> {
      provider.calls += 1;
      return {
        schemaVersion: "evaluation-result-v1",
        kind: "ACT_PROPOSAL",
        reason: "the scheduled condition warrants the mission (isolation script)",
        wakeId: input.wakeId,
        // The effect reference is UNIQUE per fire (the PO-11 binding is
        // authoritative NEW work per invocation — no replay ambiguity).
        proposedMission: { task, objectiveId, effort: "low", proposedEffects: [effectsRef + "-" + provider.calls] },
        evaluatedAt: T0,
      };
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
    if (!hook) throw new Error("isolation witness: the governed chat arrived WITHOUT the per-invocation durable hook (B3-1 violated)");
    requireFullDurableHook(hook);
    hook.openMission({ principalId: hookOpts?.principalId, sessionId });
    hook.commitPreActivityBudget("governed mission: irrigate zone A");
    hook.closeMission("completed");
    return { text: "valve opened" };
  };
}

interface RigOpts {
  ownerAuthorizations?: readonly string[];
  ownerAuthorizationsByPrincipal?: Record<string, readonly string[]>;
  ownerPrincipalId?: string;
  /** C-F02 (REV-C-001-07): the EXPLICIT per-watch action scope (the
   *  owner-declared subset — the retired union is never re-added). */
  watchActionScopes?: Record<string, readonly string[]>;
  grants: Array<[string, string]>;
  principalPolicy: readonly string[];
  /** Pre-registered watches (owner-driven configuration). C-F02-R:
   *  the pre-registered watch MAY declare its explicit ACTION scope
   *  (the persisted remit is OBSERVATIONAL — it NEVER confers authority). */
  preWatch?: { watchId: string; ownerPrincipalId: string; remit: readonly string[]; actions?: readonly string[] };
}

function makeRig(t: { after(fn: () => void): void }, name: string, objectiveId: string, opts: RigOpts) {
  const dir = tmpDir("oi-cw02r-" + name + "-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const audits: Array<{ event: string; meta: Record<string, unknown> }> = [];
  const chatCalls: string[] = [];
  const grants = new GrantsStore(join(dir, "grants"));
  for (const [device, tool] of opts.grants) grants.grant(device, tool);
  const provider = actProvider("irrigate zone A", objectiveId, "effect:" + name + "-valve");
  const pg = new PresenceGateway({
    missionEnvelope: { inferences: 8 },
    dataDir: dir,
    grants,
    chat: seam(chatCalls),
    evaluationProvider: provider,
    audit: (event, meta) => { audits.push({ event: String(event), meta: (meta ?? {}) as Record<string, unknown> }); },
    ...(opts.ownerAuthorizations !== undefined ? { ownerAuthorizations: opts.ownerAuthorizations } : {}),
    ...(opts.ownerAuthorizationsByPrincipal !== undefined ? { ownerAuthorizationsByPrincipal: opts.ownerAuthorizationsByPrincipal } : {}),
    ...(opts.ownerPrincipalId !== undefined ? { ownerPrincipalId: opts.ownerPrincipalId } : {}),
    ...(opts.watchActionScopes !== undefined ? { watchActionScopes: opts.watchActionScopes } : {}),
    principalPolicy: opts.principalPolicy,
    missionDeadlineMs: realFutureDeadline(),
    developmentOnly: true,
    now: () => T0,
  });
  // C-F02-R: the objective belongs to the RUNTIME identity (the launch
  // ownership check + the frozen bookend owner-principal filter compare
  // it against the mission stamp — the same principal).
  pg.objectives.createObjective({ objectiveId, goal: "keep zone A watered", ownerPrincipalId: pg.principalId, governed: true });
  if (opts.preWatch) {
    pg.attention.configureWatch({
      watchId: opts.preWatch.watchId,
      ownerPrincipalId: opts.preWatch.ownerPrincipalId,
      remit: opts.preWatch.remit,
      // C-F02-R: the pre-registered watch's explicit ACTION scope (the
      // ceiling source — the remit stays observational).
      ...(opts.preWatch.actions !== undefined ? { actions: opts.preWatch.actions } : {}),
      governed: true,
      bounds: { wakesPerDay: 50, cooldownMs: 0 },
    });
  }
  return { dir, audits, chatCalls, grants, provider, pg };
}

// ============================================================================
// 1. Per-principal STRICT isolation (the map wired) + unknown => refuse
// ============================================================================

test("C-W02-R(b): per-principal STRICT isolation — the owner-a watch derives the owner-a ceiling (fs.write, NOT read); an UNKNOWN principal derives an EMPTY ceiling => REFUSE_ACT (no implicit owner, no cross-principal leakage)", async (t) => {
  // (a) The AUTHENTICATED owner-a: the ceiling is the owner-a resolution.
  const a = makeRig(t, "iso-a", "obj-iso-a", {
    ownerAuthorizationsByPrincipal: { "owner-a": ["fs.write"], "owner-b": ["read"] },
    ownerPrincipalId: "owner-a",
    // C-F02: the EXPLICIT action scope declared for this watch.
    watchActionScopes: { "sched:rpc-iso-a": ["fs.write"] },
    grants: [["local", "fs.write"], ["local", "read"]],
    principalPolicy: ["fs.write", "read"],
  });
  const r = await a.pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "iso-a" });
  assert.equal(r.text, "valve opened", "the owner-a fire is authorized within the owner-a ceiling");
  const derived = a.audits.find((x) => x.event === "presence.binding.derived");
  assert.ok(derived, "the derivation is audited (observability of the authoritative binding)");
  assert.equal(derived.meta.ownerPrincipalId, "owner-a");
  assert.deepEqual(derived.meta.ceiling, ["fs.write"], "the ceiling is the owner-a resolution — the owner-b authorizations NEVER leak");
  const contribs = a.pg.objectives.getContributions("obj-iso-a");
  assert.equal(contribs[0].outcome, "succeeded");

  // (b) An UNKNOWN principal: the per-principal resolution => [] => EMPTY
  // ceiling => REFUSE_ACT (fail closed — the map NEVER falls back to
  // another principal's authorizations).
  const b = makeRig(t, "iso-unknown", "obj-iso-unknown", {
    ownerAuthorizationsByPrincipal: { "owner-a": ["fs.write"], "owner-b": ["read"] },
    ownerPrincipalId: "owner-unknown",
    // C-F02: the scope IS declared — the refusal must come from the
    // UNKNOWN principal resolution ([] => EMPTY ceiling), never from a
    // missing scope.
    watchActionScopes: { "sched:rpc-iso-unknown": ["fs.write"] },
    grants: [["local", "fs.write"], ["local", "read"]],
    principalPolicy: ["fs.write", "read"],
  });
  const r2 = await b.pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "iso-unknown" });
  assert.match(String(r2.text), /refus/i, "an unknown principal REFUSES (empty ceiling — no implicit owner)");
  assert.equal(b.chatCalls.length, 0, "ZERO chat invocations");
  assert.equal(b.pg.objectives.getContributions("obj-iso-unknown").length, 0, "NO contribution without an authorized launch");
});

// ============================================================================
// 2. The persisted remit RESTRICTS — the derivation NEVER re-expands
// ============================================================================

test("C-W02-R(c): the persisted remit RESTRICTS — a narrow owner-registered watch REFUSES (the derivation never re-expands it with the global owner list); the auto-registered watch (base + owner capabilities) succeeds — SAME owner, SAME grants, SAME policy", async (t) => {
  // (a) The narrow PRE-REGISTERED watch: the owner declared the scope
  // ["scheduled"] (NO capability) — the persisted remit restricts the
  // intersection to EMPTY => REFUSE_ACT. The old UNION would have
  // re-expanded it (the defect C-W02-R(c) retracts).
  const narrow = makeRig(t, "iso-narrow", "obj-iso-narrow", {
    ownerAuthorizations: ["fs.write"],
    grants: [["local", "fs.write"]],
    principalPolicy: ["fs.write"],
    preWatch: { watchId: "sched:rpc-iso-narrow", ownerPrincipalId: "owner-a", remit: ["scheduled"] },
  });
  const r = await narrow.pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "iso-narrow" });
  assert.match(String(r.text), /refus/i, "the narrow persisted remit RESTRICTS (the derivation never re-expands it)");
  assert.equal(narrow.chatCalls.length, 0, "ZERO chat invocations");
  assert.equal(narrow.provider.calls, 1, "the evaluation ran (the refusal is at the decision gate)");

  // (b) The AUTO-REGISTERED watch: the registration carries base + the
  // owner's capabilities (the ONLY legitimate entry) => the ceiling is
  // non-empty => the fire succeeds. SAME owner/grants/policy as (a).
  const auto = makeRig(t, "iso-auto", "obj-iso-auto", {
    ownerAuthorizations: ["fs.write"],
    // C-F02: the EXPLICIT action scope declared for this watch.
    watchActionScopes: { "sched:rpc-iso-auto": ["fs.write"] },
    grants: [["local", "fs.write"]],
    principalPolicy: ["fs.write"],
  });
  const r2 = await auto.pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "iso-auto" });
  assert.equal(r2.text, "valve opened");
  const derived = auto.audits.find((x) => x.event === "presence.binding.derived");
  assert.ok(derived);
  assert.deepEqual(derived.meta.ceiling, ["fs.write"]);
  assert.equal(derived.meta.persistedActions, true, "the derivation reads the PERSISTED ACTION scope (C-F02-R: the observation remit NEVER confers authority)");
  assert.equal(auto.pg.objectives.getContributions("obj-iso-auto")[0].outcome, "succeeded");
});

// ============================================================================
// 3. Two watches, DIFFERENT authorizations (the GPT test requirement)
// ============================================================================

test("C-W02-R(b)/(c): two watches with DIFFERENT authorizations — the owner-b watch derives ['read'] (NOT fs.write); the owner-a watch derives ['fs.write'] (NOT read); the persisted owner of each watch drives its resolution", async (t) => {
  const rig = makeRig(t, "iso-two", "obj-iso-two", {
    ownerAuthorizationsByPrincipal: { "owner-a": ["fs.write"], "owner-b": ["read"] },
    ownerPrincipalId: "owner-a",
    // C-F02: the owner-a auto-registered watch declares its subset.
    // C-F02-R: the owner-b watch is PRE-REGISTERED and declares its
    // explicit ACTION scope ["read"] — its persisted remit
    // ["scheduled","read"] is OBSERVATIONAL (NEVER authority).
    watchActionScopes: { "sched:rpc-iso-a2": ["fs.write"] },
    grants: [["local", "fs.write"], ["local", "read"]],
    principalPolicy: ["fs.write", "read"],
    // The owner-b watch: PRE-REGISTERED under owner-b with the read scope.
    preWatch: { watchId: "sched:rpc-iso-b2", ownerPrincipalId: "owner-b", remit: ["scheduled", "read"], actions: ["read"] },
  });
  // Fire 1: the PRE-REGISTERED owner-b watch (the persisted owner drives
  // the resolution: the authorizations are owner-b's, NEVER the
  // gateway's authenticated owner-a).
  const r1 = await rig.pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "iso-b2" });
  assert.equal(r1.text, "valve opened", "the owner-b watch is authorized within the owner-b ceiling");
  const d1 = rig.audits.filter((x) => x.event === "presence.binding.derived").at(-1);
  assert.ok(d1);
  assert.equal(d1.meta.ownerPrincipalId, "owner-b", "the watch's PERSISTED owner drives the resolution");
  assert.deepEqual(d1.meta.ceiling, ["read"], "the owner-b ceiling NEVER carries owner-a's fs.write");

  // Fire 2: the AUTO-REGISTERED owner-a watch (the authenticated owner).
  const r2 = await rig.pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "iso-a2" });
  assert.equal(r2.text, "valve opened");
  const d2 = rig.audits.filter((x) => x.event === "presence.binding.derived").at(-1);
  assert.ok(d2);
  assert.equal(d2.meta.ownerPrincipalId, "owner-a");
  assert.deepEqual(d2.meta.ceiling, ["fs.write"], "the owner-a ceiling NEVER carries owner-b's read");

  const contribs = rig.pg.objectives.getContributions("obj-iso-two");
  assert.equal(contribs.length, 2, "both fires recorded their contribution (idempotent per mission)");
  assert.equal(contribs.every((c) => c.outcome === "succeeded"), true);
});

// ============================================================================
// 4. Revalidation can only RESTRICT — a revoked grant empties the ceiling
// ============================================================================

test("C-W02-R(c): the CURRENT grants intersect the ceiling — revoking the grant REFUSES the next fire (revalidation NEVER expands; the intersection is over the LIVE grants)", async (t) => {
  const rig = makeRig(t, "iso-revoke", "obj-iso-revoke", {
    ownerAuthorizationsByPrincipal: { "owner-a": ["fs.write"] },
    ownerPrincipalId: "owner-a",
    // C-F02: both fires declare the explicit action scope.
    watchActionScopes: { "sched:rpc-iso-revoke-1": ["fs.write"], "sched:rpc-iso-revoke-2": ["fs.write"] },
    grants: [["local", "fs.write"]],
    principalPolicy: ["fs.write"],
  });
  const r1 = await rig.pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "iso-revoke-1" });
  assert.equal(r1.text, "valve opened", "the fire succeeds WITH the grant");
  // The owner REVOKES the grant (the live grants shrink — the
  // revalidation can only RESTRICT).
  assert.equal(rig.grants.revoke("local", "fs.write"), true);
  const r2 = await rig.pg.governedSchedulerChat("main", "irrigate zone A", { jobId: "iso-revoke-2" });
  assert.match(String(r2.text), /refus/i, "the revoked grant empties the ceiling => REFUSE_ACT");
  assert.equal(rig.chatCalls.length, 1, "the second fire made ZERO chat invocations");
  assert.equal(
    rig.audits.filter((x) => x.event === "presence.binding.derived").length,
    1,
    "the revoked fire NEVER reached the launch derivation (refused at the decision gate over the LIVE grants)",
  );
});