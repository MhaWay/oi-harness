// WC07 — Governed restart and recovery: witness tests.
//
// Verifies the selective-restart classification, the pre-restart verification,
// the restart-loop protection and the recovery mode (REV-G-001-81 ALPHA-WC03).
// The module never restarts the process itself: the actual restart is delegated
// to an injected seam, and an absent seam fails closed (decision-only).

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  classifyRestart,
  preRestartCheck,
  GovernedRestarter,
  WC07_VERSION,
  type ConfigChangeKind,
  type PreRestartState,
  type RestartFn,
} from "../src/governed-restart.ts";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** A host state with every pre-restart condition satisfied. */
const CLEAR_STATE: PreRestartState = {
  inFlightEffectsIncompatible: false,
  journalConsistent: true,
  persistenceComplete: true,
  ownershipRestored: true,
  recoveryPossible: true,
  concurrentRestart: false,
};

function okSeam(): RestartFn {
  return () => ({ ok: true });
}

function failingSeam(reason = "il launcher ha rifiutato il riavvio"): RestartFn {
  return () => ({ ok: false, reason });
}

// ---------------------------------------------------------------------------
// WC07-01 — selective restart classification
// ---------------------------------------------------------------------------
test("WC07-01 — selective restart classification (REV-G-001-81)", async () => {
  assert.equal(WC07_VERSION, 1);
  assert.equal(classifyRestart("name_preferences"), "immediate");
  assert.equal(classifyRestart("model"), "provider_reload");
  assert.equal(classifyRestart("permissions"), "live_reeval");
  assert.equal(classifyRestart("constructor_config"), "gateway_restart");
  assert.equal(classifyRestart("runtime_update"), "launcher_restart");
  assert.equal(classifyRestart("operating_system"), "never_automatic");
  // Fail-closed: an unknown kind is never restarted automatically.
  assert.equal(classifyRestart("unknown_kind" as ConfigChangeKind), "never_automatic");
});

// ---------------------------------------------------------------------------
// WC07-02 — pre-restart check passes when every condition holds
// ---------------------------------------------------------------------------
test("WC07-02 — pre-restart check passes when every condition holds (REV-G-001-81)", async () => {
  const check = preRestartCheck(CLEAR_STATE);
  assert.equal(check.safe, true);
  assert.deepEqual(check.blockers, []);
});

// ---------------------------------------------------------------------------
// WC07-03 — every unmet condition becomes an explicit blocker
// ---------------------------------------------------------------------------
test("WC07-03 — every unmet condition becomes an explicit blocker (REV-G-001-81)", async () => {
  const cases: Array<[Partial<PreRestartState>, string]> = [
    [{ inFlightEffectsIncompatible: true }, "effetti in corso incompatibili"],
    [{ journalConsistent: false }, "stato journal/B-003 non consistente"],
    [{ persistenceComplete: false }, "persistenza non completata"],
    [{ ownershipRestored: false }, "ownership/restore lock non ripristinati"],
    [{ recoveryPossible: false }, "recovery non possibile"],
    [{ concurrentRestart: true }, "riavvio concorrente in corso"],
  ];
  for (const [patch, expected] of cases) {
    const check = preRestartCheck({ ...CLEAR_STATE, ...patch });
    assert.equal(check.safe, false);
    assert.ok(check.blockers.includes(expected), "missing blocker: " + expected);
  }
  // Every condition violated => every blocker, never safe.
  const all = preRestartCheck({
    inFlightEffectsIncompatible: true,
    journalConsistent: false,
    persistenceComplete: false,
    ownershipRestored: false,
    recoveryPossible: false,
    concurrentRestart: true,
  });
  assert.equal(all.safe, false);
  assert.equal(all.blockers.length, 6);
});

// ---------------------------------------------------------------------------
// WC07-04 — a restart with failed pre-checks is refused
// ---------------------------------------------------------------------------
test("WC07-04 — a restart with failed pre-checks is refused (REV-G-001-81)", async () => {
  const r = new GovernedRestarter({ now: () => 1000, seam: okSeam() });
  const bad: PreRestartState = { ...CLEAR_STATE, persistenceComplete: false, concurrentRestart: true };
  const result = await r.performRestart("model", bad);
  assert.equal(result.ok, false);
  assert.equal(result.code, "precondition_failed");
  assert.equal(result.strategy, "provider_reload");
});

// ---------------------------------------------------------------------------
// WC07-05 — the operating system is never restarted automatically
// ---------------------------------------------------------------------------
test("WC07-05 — the operating system is never restarted automatically (REV-G-001-81)", async () => {
  const r = new GovernedRestarter({ now: () => 1000, seam: okSeam() });
  const result = await r.performRestart("operating_system", CLEAR_STATE);
  assert.equal(result.ok, false);
  assert.equal(result.code, "never_automatic");
  assert.equal(result.strategy, "never_automatic");
});

// ---------------------------------------------------------------------------
// WC07-06 — a restart loop is refused and enters recovery mode
// ---------------------------------------------------------------------------
test("WC07-06 — a restart loop is refused and enters recovery mode (min witness #10)", async () => {
  const r = new GovernedRestarter({ maxRestarts: 3, windowMs: 60000, now: () => 1000, seam: okSeam() });
  // Three restarts are permitted within the window.
  assert.equal((await r.performRestart("model", CLEAR_STATE)).ok, true);
  assert.equal((await r.performRestart("model", CLEAR_STATE)).ok, true);
  assert.equal((await r.performRestart("model", CLEAR_STATE)).ok, true);
  // The fourth is a loop => refused + recovery mode engaged.
  const loop = await r.performRestart("model", CLEAR_STATE);
  assert.equal(loop.ok, false);
  assert.equal(loop.code, "restart_loop");
  assert.equal(r.isRecoveryMode(), true);
});

// ---------------------------------------------------------------------------
// WC07-07 — recovery mode refuses restarts
// ---------------------------------------------------------------------------
test("WC07-07 — recovery mode refuses restarts (min witness #10)", async () => {
  const r = new GovernedRestarter({ now: () => 1000, seam: okSeam() });
  r.enterRecoveryMode();
  assert.equal(r.isRecoveryMode(), true);
  const result = await r.performRestart("model", CLEAR_STATE);
  assert.equal(result.ok, false);
  assert.equal(result.code, "recovery_mode");
});

// ---------------------------------------------------------------------------
// WC07-08 — leaving recovery mode clears the restart history
// ---------------------------------------------------------------------------
test("WC07-08 — leaving recovery mode clears the restart history (REV-G-001-81)", async () => {
  const r = new GovernedRestarter({ maxRestarts: 2, windowMs: 60000, now: () => 1000, seam: okSeam() });
  assert.equal((await r.performRestart("model", CLEAR_STATE)).ok, true);
  assert.equal((await r.performRestart("model", CLEAR_STATE)).ok, true);
  // The third is a loop => recovery mode.
  assert.equal((await r.performRestart("model", CLEAR_STATE)).code, "restart_loop");
  assert.equal(r.isRecoveryMode(), true);
  // Leaving recovery mode clears the history => restarts are possible again.
  r.exitRecoveryMode();
  assert.equal(r.isRecoveryMode(), false);
  assert.equal((await r.performRestart("model", CLEAR_STATE)).ok, true);
});

// ---------------------------------------------------------------------------
// WC07-09 — a permitted restart is delegated to the seam
// ---------------------------------------------------------------------------
test("WC07-09 — a permitted restart is delegated to the seam (REV-G-001-81)", async () => {
  const seen: string[] = [];
  const seam: RestartFn = (strategy) => {
    seen.push(strategy);
    return { ok: true };
  };
  const r = new GovernedRestarter({ now: () => 1000, seam });
  const result = await r.performRestart("constructor_config", CLEAR_STATE);
  assert.equal(result.ok, true);
  assert.equal(result.strategy, "gateway_restart");
  assert.deepEqual(seen, ["gateway_restart"]);
});

// ---------------------------------------------------------------------------
// WC07-10 — an absent seam fails closed (decision-only)
// ---------------------------------------------------------------------------
test("WC07-10 — an absent seam fails closed (decision-only) (REV-G-001-81)", async () => {
  const r = new GovernedRestarter({ now: () => 1000 }); // NO seam
  const result = await r.performRestart("model", CLEAR_STATE);
  assert.equal(result.ok, false);
  assert.equal(result.code, "no_seam");
  // The decision (strategy) is still made; only the execution is unavailable.
  assert.equal(result.strategy, "provider_reload");
});

// ---------------------------------------------------------------------------
// WC07-11 — a failed restart enters recovery mode
// ---------------------------------------------------------------------------
test("WC07-11 — a failed restart enters recovery mode (min witness #10)", async () => {
  const r = new GovernedRestarter({ now: () => 1000, seam: failingSeam() });
  const result = await r.performRestart("model", CLEAR_STATE);
  assert.equal(result.ok, false);
  assert.equal(result.code, "restart_failed");
  assert.equal(result.reason, "il launcher ha rifiutato il riavvio");
  assert.equal(r.isRecoveryMode(), true);
  // Subsequent restarts are refused (recovery mode).
  assert.equal((await r.performRestart("model", CLEAR_STATE)).code, "recovery_mode");
});

// ---------------------------------------------------------------------------
// WC07-12 — restarts outside the detection window do not count
// ---------------------------------------------------------------------------
test("WC07-12 — restarts outside the detection window do not count (REV-G-001-81)", async () => {
  let now = 0;
  const r = new GovernedRestarter({ maxRestarts: 2, windowMs: 1000, now: () => now, seam: okSeam() });
  assert.equal((await r.performRestart("model", CLEAR_STATE)).ok, true); // t=0 -> [0]
  now = 500;
  assert.equal((await r.performRestart("model", CLEAR_STATE)).ok, true); // t=500 -> [0,500] (at the limit)
  // At t=2000 both restarts fall outside the 1000ms window => the counter
  // resets and the restart is permitted (a within-window 3rd would loop).
  now = 2000;
  assert.equal((await r.performRestart("model", CLEAR_STATE)).ok, true);
  now = 2100;
  assert.equal((await r.performRestart("model", CLEAR_STATE)).ok, true); // [2000,2100]
  now = 2200;
  const loop = await r.performRestart("model", CLEAR_STATE); // 2 >= 2 => loop
  assert.equal(loop.ok, false);
  assert.equal(loop.code, "restart_loop");
});
