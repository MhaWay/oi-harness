// ============================================================================
// ordis-a-agent-binding.test.ts — S-A, Tranche D D-001.
// Targeted tests for the GovernedAgentBindingStore
// (packages/gateway/src/ordis-identity.ts), per frozen contract 3 +
// SPEC D-01b/c + D-N07 (non-downgrade) + D-N12 + CF-D01 ceiling conservation.
//
// Evidence mapping:
//   - the binding records owner + policy { governed: true, nonDowngrade: true }
//     + the ORIGINAL AU-5 authority ceiling (auditable);
//   - state bound -> delegating -> terminal; terminal states are
//     EVIDENCE-DERIVED only (D-05a) and IRREVERSIBLE (D-N07);
//   - the authority ceiling NEVER grows (revalidation can only RESTRICT);
//   - D-01d: possession of an agentId authorizes NOTHING — owner-scope
//     verification against the host-derived caller principal;
//   - an UNBOUND agent in governed mode is REFUSED (no legacy fallback).
//
// The units under test are NEVER mocked (real SessionsStore + real jsonfile).
// ============================================================================

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionsStore } from "@o-harness/core";
import { GovernedAgentBindingStore } from "../src/ordis-identity.ts";

const tmps: string[] = [];
after(() => {
  for (const d of tmps) rmSync(d, { recursive: true, force: true });
});

function tmpDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmps.push(d);
  return d;
}

interface Harness {
  dir: string;
  sessions: SessionsStore;
  agents: GovernedAgentBindingStore;
  /** A Minion session (the AgentRuntime per-worker session is REUSED). */
  minionSessionId: string;
}

function harness(dir: string): Harness {
  const sessions = new SessionsStore(dir);
  // The AgentRuntime Minion session (REUSE_AS_IS): the store requires it to EXIST.
  const minion = sessions.create("minion-1 worker session");
  const agents = new GovernedAgentBindingStore({ dataDir: dir, sessions, now: () => 1_700_000_000_000 });
  return { dir, sessions, agents, minionSessionId: minion.id };
}

const CEILING = ["chat.send", "device.read", "tools.call"];

function bindInput(h: Harness, agentId: string, ownerPrincipalId = "pA") {
  return {
    agentId,
    ownerPrincipalId,
    sessionId: h.minionSessionId,
    authorityCeiling: CEILING,
  };
}

test("bind records owner + frozen policy + the ORIGINAL authority ceiling", () => {
  const dir = tmpDir("oh-ordis-ab-bind-");
  const h = harness(dir);
  const res = h.agents.bind(bindInput(h, "minion-1"));
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.value.schemaVersion, "governed-agent-binding-v1");
  assert.equal(res.value.agentId, "minion-1");
  assert.equal(res.value.ownerPrincipalId, "pA");
  assert.equal(res.value.sessionId, h.minionSessionId);
  // The policy is FROZEN (never degradable — D-N07).
  assert.equal(res.value.policy.governed, true);
  assert.equal(res.value.policy.nonDowngrade, true);
  // The ORIGINAL AU-5 intersection inputs are recorded (CF-D01/D-01c).
  assert.deepEqual(res.value.authorityCeiling, CEILING);
  assert.equal(res.value.state, "bound");
  assert.equal(res.value.terminalState, undefined);
  // One binding per agent.
  const dup = h.agents.bind(bindInput(h, "minion-1"));
  assert.equal(dup.ok, false);
  if (!dup.ok) assert.match(dup.reason, /already bound/);
});

test("bind refusals: missing session / owner / ids (fail closed)", () => {
  const dir = tmpDir("oh-ordis-ab-refuse-");
  const h = harness(dir);
  // The Minion session MUST exist (reused, never invented).
  const missing = h.agents.bind({ ...bindInput(h, "minion-x"), sessionId: "no-such-session" });
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.match(missing.reason, /exist/i);
  // Missing owner principal.
  assert.equal(h.agents.bind({ ...bindInput(h, "minion-x"), ownerPrincipalId: "" }).ok, false);
  // Missing agentId.
  assert.equal(h.agents.bind({ ...bindInput(h, ""), sessionId: h.minionSessionId, authorityCeiling: CEILING, ownerPrincipalId: "pA" }).ok, false);
  // The owner-binding check (wired from PrincipalContextBindingStore by the
  // lead) refuses an owner WITHOUT an active context binding.
  const guarded = new GovernedAgentBindingStore({
    dataDir: dir,
    sessions: h.sessions,
    ownerBindingCheck: (principalId) =>
      principalId === "pA" ? null : "principal '" + principalId + "' has NO context binding",
  });
  assert.equal(guarded.bind(bindInput(h, "minion-2", "pUnknown")).ok, false);
  assert.equal(guarded.bind(bindInput(h, "minion-3", "pA")).ok, true);
});

test("state bound -> delegating -> terminal; terminal REQUIRES evidence (D-05a)", () => {
  const dir = tmpDir("oh-ordis-ab-state-");
  const h = harness(dir);
  assert.equal(h.agents.bind(bindInput(h, "minion-1")).ok, true);
  // bound -> delegating.
  const delegating = h.agents.setState("minion-1", { to: "delegating" });
  assert.equal(delegating.ok, true);
  if (delegating.ok) assert.equal(delegating.value.state, "delegating");
  // delegating -> terminal WITHOUT evidence is REFUSED (D-05a).
  const noEvidence = h.agents.setState("minion-1", {
    to: "terminal",
    terminalState: "done",
    evidence: { source: "journal", ref: "", observedAt: 1_700_000_001_000 },
  });
  assert.equal(noEvidence.ok, false);
  if (!noEvidence.ok) assert.match(noEvidence.reason, /EVIDENCE|D-05a/i);
  // A terminal state NEVER comes from a request alone: a missing evidence
  // record is refused even with a valid terminalState.
  const missingEvidence = h.agents.setState("minion-1", {
    to: "terminal",
    terminalState: "done",
    // @ts-expect-error — deliberately malformed: the store must refuse.
    evidence: undefined,
  });
  assert.equal(missingEvidence.ok, false);
  // bound -> terminal DIRECTLY is refused (the frozen path is bound ->
  // delegating -> terminal).
  const dir2 = tmpDir("oh-ordis-ab-direct-");
  const h2 = harness(dir2);
  assert.equal(h2.agents.bind(bindInput(h2, "minion-1")).ok, true);
  const direct = h2.agents.setState("minion-1", {
    to: "terminal",
    terminalState: "done",
    evidence: { source: "journal", ref: "journal-line-1", observedAt: 1_700_000_001_000 },
  });
  assert.equal(direct.ok, false);
  if (!direct.ok) assert.match(direct.reason, /bound -> delegating -> terminal/);
  // delegating -> terminal WITH evidence + a frozen terminalState: accepted.
  const terminal = h.agents.setState("minion-1", {
    to: "terminal",
    terminalState: "done",
    evidence: { source: "journal", ref: "journal-line-1", observedAt: 1_700_000_001_000 },
  });
  assert.equal(terminal.ok, true);
  if (!terminal.ok) return;
  assert.equal(terminal.value.state, "terminal");
  assert.equal(terminal.value.terminalState, "done");
  // The terminal state is IRREVERSIBLE (non-downgrade, D-N07).
  const back = h.agents.setState("minion-1", { to: "delegating" });
  assert.equal(back.ok, false);
  if (!back.ok) assert.match(back.reason, /irreversible|non-downgrade/i);
  // An unknown terminalState is refused.
  const dir3 = tmpDir("oh-ordis-ab-badterm-");
  const h3 = harness(dir3);
  assert.equal(h3.agents.bind(bindInput(h3, "minion-1")).ok, true);
  assert.equal(h3.agents.setState("minion-1", { to: "delegating" }).ok, true);
  const bad = h3.agents.setState("minion-1", {
    to: "terminal",
    // @ts-expect-error — deliberately outside the frozen vocabulary.
    terminalState: "vanished",
    evidence: { source: "journal", ref: "r", observedAt: 1 },
  });
  assert.equal(bad.ok, false);
});

test("mission refs: recorded while governed; deduplicated; terminal refuses", () => {
  const dir = tmpDir("oh-ordis-ab-missions-");
  const h = harness(dir);
  assert.equal(h.agents.bind(bindInput(h, "minion-1")).ok, true);
  assert.equal(h.agents.addMissionRef("minion-1", "mission-1").ok, true);
  // Dedup by canonical identity.
  assert.equal(h.agents.addMissionRef("minion-1", "mission-1").ok, false);
  assert.equal(h.agents.addMissionRef("minion-1", "mission-2").ok, true);
  const b = h.agents.getBinding("minion-1");
  assert.ok(b);
  assert.deepEqual(b?.missionRefs, ["mission-1", "mission-2"]);
  // Terminal bindings NEVER accept new mission refs.
  assert.equal(h.agents.setState("minion-1", { to: "delegating" }).ok, true);
  assert.equal(
    h.agents.setState("minion-1", {
      to: "terminal",
      terminalState: "error",
      evidence: { source: "contributions", ref: "contribution-9", observedAt: 1_700_000_002_000 },
    }).ok,
    true,
  );
  assert.equal(h.agents.addMissionRef("minion-1", "mission-3").ok, false);
});

test("the ORIGINAL authority ceiling NEVER grows (D-N02 / CF-D01)", () => {
  const dir = tmpDir("oh-ordis-ab-ceiling-");
  const h = harness(dir);
  assert.equal(h.agents.bind(bindInput(h, "minion-1")).ok, true);
  // Current authority CONTAINS the original ceiling => holds.
  assert.equal(h.agents.verifyCeiling("minion-1", [...CEILING, "extra.cap"]), null);
  assert.equal(h.agents.verifyCeiling("minion-1", [...CEILING]), null);
  // A grant revoked => the ceiling is NOT contained => REFUSE (revalidation
  // can only RESTRICT; the child authority is NEVER above the original).
  const refusal = h.agents.verifyCeiling("minion-1", ["chat.send"]);
  assert.ok(refusal);
  assert.match(refusal, /NOT contained|no authority growth/i);
  // An unbound agent refuses (no legacy fallback).
  assert.ok(h.agents.verifyCeiling("minion-unknown", [...CEILING]));
});

test("D-01d: possession of an agentId authorizes NOTHING (owner scope)", () => {
  const dir = tmpDir("oh-ordis-ab-scope-");
  const h = harness(dir);
  assert.equal(h.agents.bind(bindInput(h, "minion-1", "pA")).ok, true);
  // The owner principal passes.
  assert.equal(h.agents.assertOwnerScope("minion-1", "pA"), null);
  // A DIFFERENT principal is refused (cross-principal access — D-CE-4).
  const cross = h.agents.assertOwnerScope("minion-1", "pB");
  assert.ok(cross);
  assert.match(cross, /NOT the owner principal|authorizes nothing/i);
  // An empty (unscoped) caller is refused.
  assert.ok(h.agents.assertOwnerScope("minion-1", ""));
  // An unknown agent refuses (fail closed).
  assert.ok(h.agents.assertOwnerScope("minion-unknown", "pA"));
});

test("unbound agent in governed mode => REFUSED (D-N07); bindings survive restart", () => {
  const dir = tmpDir("oh-ordis-ab-unbound-");
  const h = harness(dir);
  const unbound = h.agents.assertGoverned("minion-never-bound");
  assert.equal(unbound.ok, false);
  if (unbound.ok) return;
  assert.match(unbound.reason, /UNBOUND|D-N07/);
  assert.equal(h.agents.bind(bindInput(h, "minion-1")).ok, true);
  assert.equal(h.agents.setState("minion-1", { to: "delegating" }).ok, true);
  assert.equal(h.agents.addMissionRef("minion-1", "mission-1").ok, true);
  // RESTART: the governed binding survives WITH its state + ceiling.
  const restarted = new GovernedAgentBindingStore({ dataDir: dir, sessions: new SessionsStore(dir) });
  const governed = restarted.assertGoverned("minion-1");
  assert.equal(governed.ok, true);
  if (!governed.ok) return;
  assert.equal(governed.value.state, "delegating");
  assert.deepEqual(governed.value.authorityCeiling, CEILING);
  assert.deepEqual(governed.value.missionRefs, ["mission-1"]);
});