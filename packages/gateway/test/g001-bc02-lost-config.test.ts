// g001-bc02-lost-config — ALPHA-BC02 residual (REV-G-001-93 §3): the loss of
// a PREVIOUSLY RESTRICTIVE configuration must never silently widen authority.
// "Configuration never existed" and "configuration previously active became
// absent" are distinguished through the DURABLE governed wizard history (the
// SAME store the wizard applies through — no second authorization system).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readScopeState, makeFsScopeGuard } from "../src/gateway.ts";

// The document SettingsStore ACTUALLY consumes (models.ts: settings.json).
function settingsPathOf(dataDir: string): string { return join(dataDir, "settings.json"); }
function wizardPathOf(dataDir: string): string { return join(dataDir, "wizard", "config.json"); }
function seedWizard(dataDir: string, wd: string): void {
  const op = { kind: "set_working_directory", target: wd };
  mkdirSync(join(dataDir, "wizard"), { recursive: true });
  writeFileSync(wizardPathOf(dataDir), JSON.stringify({ version: 1, appliedOps: [op], history: [[op]] }));
}

test("BC02-07 clean install => absent (never authorized)", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-bc02-07-"));
  const st = readScopeState(settingsPathOf(dir));
  assert.equal(st.kind, "absent");
  rmSync(dir, { recursive: true, force: true });
});

test("BC02-08 loss of settings with intact history => recovered restrictive scope", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-bc02-08-"));
  const wd = join(dir, "work");
  writeFileSync(settingsPathOf(dir), JSON.stringify({ workspaceDir: wd }));
  seedWizard(dir, wd);
  rmSync(settingsPathOf(dir));
  const st = readScopeState(settingsPathOf(dir));
  assert.equal(st.kind, "scope");
  assert.equal((st as { dir: string }).dir, wd);
  assert.equal((st as { recovered?: boolean }).recovered, true);
  const guard = makeFsScopeGuard(() => readScopeState(settingsPathOf(dir)));
  const v = guard("fs.write", { path: join(tmpdir(), "fuori-bc02-08.txt"), content: "z" });
  assert.equal(v.ok, false, "a lost settings file must NOT widen authority");
  rmSync(dir, { recursive: true, force: true });
});

test("BC02-09 corrupt history + missing settings => prudent refusal", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-bc02-09-"));
  mkdirSync(join(dir, "wizard"), { recursive: true });
  writeFileSync(wizardPathOf(dir), "{ not json at all");
  const st = readScopeState(settingsPathOf(dir));
  assert.equal(st.kind, "unverifiable");
  rmSync(dir, { recursive: true, force: true });
});

test("BC02-10 settings field removed but history records the folder => recovered", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-bc02-10-"));
  const wd = join(dir, "work");
  writeFileSync(settingsPathOf(dir), JSON.stringify({ other: 1 }));
  seedWizard(dir, wd);
  const st = readScopeState(settingsPathOf(dir));
  assert.equal(st.kind, "scope");
  assert.equal((st as { recovered?: boolean }).recovered, true);
  rmSync(dir, { recursive: true, force: true });
});

test("BC02-11 no settings AND no history => absent (genuine first run)", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-bc02-11-"));
  writeFileSync(settingsPathOf(dir), JSON.stringify({ other: 1 }));
  const st = readScopeState(settingsPathOf(dir));
  assert.equal(st.kind, "absent");
  rmSync(dir, { recursive: true, force: true });
});

test("BC02-12 explicit revocation (last governed op removed the folder) => baseline, never implicit re-enablement", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-bc02-12-"));
  mkdirSync(join(dir, "wizard"), { recursive: true });
  const revoke = { kind: "set_working_directory", target: "" };
  writeFileSync(join(dir, "wizard", "config.json"), JSON.stringify({ version: 2, appliedOps: [revoke], history: [[{ kind: "set_working_directory", target: "/somewhere" }], [revoke]] }));
  const st = readScopeState(join(dir, "settings.json"));
  assert.equal(st.kind, "revoked", "an explicit revocation is DISTINCT from a loss (REV-G-001-96 §2): revoked, fail-closed, never a recovered scope");
  rmSync(dir, { recursive: true, force: true });
});

test("BC02-13 explicit revocation via the REAL administrative path fails closed (no widening)", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-bc02-13-"));
  mkdirSync(join(dir, "wizard"), { recursive: true });
  const revoke = { kind: "set_working_directory", target: "" };
  writeFileSync(join(dir, "wizard", "config.json"), JSON.stringify({ version: 2, appliedOps: [revoke], history: [[{ kind: "set_working_directory", target: "/somewhere" }], [revoke]] }));
  const st = readScopeState(join(dir, "settings.json"));
  assert.equal(st.kind, "revoked", "an explicit revocation is DISTINCT from a loss: revoked, not absent, not recovered");
  const guard = makeFsScopeGuard(() => st);
  const v = guard("fs.write", { path: join(dir, "x.txt"), content: "z" });
  assert.equal(v.ok, false, "the guard FAILS CLOSED after a revocation");
  assert.match(String((v as { reason?: string }).reason), /revocata/);
  // A fresh install (never authorized) stays on the ordinary baseline.
  const dir2 = mkdtempSync(join(tmpdir(), "oi-bc02-13b-"));
  assert.equal(readScopeState(join(dir2, "settings.json")).kind, "absent");
  rmSync(dir, { recursive: true, force: true });
  rmSync(dir2, { recursive: true, force: true });
});
