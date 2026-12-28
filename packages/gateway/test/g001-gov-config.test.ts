// GOV-CONFIG-01 (REV-G-001-102 §3, P0): loadConfig semantics — no silent
// overwrite, no accidental loss of governance flags.
//   first install            => initial generation
//   valid config             => load
//   corrupt config           => refuse + diagnostic (file preserved)
//   missing token in existing doc => explicit recovery (doc preserved + token restored)
//   unreadable doc           => preserve + refuse
//   incomplete governed      => no implicit downgrade
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, chmodSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/gateway.ts";

const withDir = (fn: (dir: string) => void) => {
  const dir = mkdtempSync(join(tmpdir(), "oi-govcfg-"));
  try { fn(dir); } finally { try { chmodSync(join(dir, "config.json"), 0o600); } catch {} rmSync(dir, { recursive: true, force: true }); }
};

test("GC01 first install authentic => initial generation", withDir((dir) => {
  const cfg = loadConfig(dir);
  assert.equal(typeof cfg.token, "string");
  assert.ok(cfg.token.length >= 16);
  assert.ok(existsSync(join(dir, "config.json")));
}));

test("GC02 valid config with governance flags => loaded, flags preserved", withDir((dir) => {
  writeFileSync(join(dir, "config.json"), JSON.stringify({ port: 9111, token: "t".repeat(24), plugins: ["@o-harness/plugin-local"], presenceGoverned: true }), { mode: 0o600 });
  const cfg = loadConfig(dir);
  assert.equal(cfg.port, 9111);
  assert.equal(cfg.presenceGoverned, true);
  const raw = JSON.parse(readFileSync(join(dir, "config.json"), "utf-8"));
  assert.equal(raw.presenceGoverned, true);
}));

test("GC03 corrupt config => REFUSE with diagnostic, file preserved untouched", withDir((dir) => {
  const corrupt = "{ this is not json ,,,";
  writeFileSync(join(dir, "config.json"), corrupt, { mode: 0o600 });
  assert.throws(() => loadConfig(dir), /config/i);
  assert.equal(readFileSync(join(dir, "config.json"), "utf-8"), corrupt);
}));

test("GC04 existing document missing token => EXPLICIT recovery: flags preserved, token restored", withDir((dir) => {
  const doc = { port: 9222, plugins: ["@o-harness/plugin-local"], presenceGoverned: true, ordisGoverned: true };
  writeFileSync(join(dir, "config.json"), JSON.stringify(doc), { mode: 0o600 });
  const cfg = loadConfig(dir);
  assert.equal(typeof cfg.token, "string");
  assert.ok(cfg.token.length >= 16);
  assert.equal(cfg.port, 9222);
  assert.equal(cfg.presenceGoverned, true);
  assert.equal(cfg.ordisGoverned, true);
  const raw = JSON.parse(readFileSync(join(dir, "config.json"), "utf-8"));
  assert.equal(raw.presenceGoverned, true);
  assert.equal(raw.ordisGoverned, true);
  assert.equal(typeof raw.token, "string");
}));

test("GC05 unreadable document => PRESERVE + refuse (no write, no seed)", withDir((dir) => {
  writeFileSync(join(dir, "config.json"), JSON.stringify({ port: 9333, token: "x".repeat(24), presenceGoverned: true }), { mode: 0o600 });
  chmodSync(join(dir, "config.json"), 0o000);
  assert.throws(() => loadConfig(dir), /config|EACCES|permission/i);
  chmodSync(join(dir, "config.json"), 0o600);
  const raw = JSON.parse(readFileSync(join(dir, "config.json"), "utf-8"));
  assert.equal(raw.presenceGoverned, true);
  assert.equal(raw.port, 9333);
}));

test("GC06 incomplete governed config => NO implicit downgrade (flags stay true; gate remains explicit)", withDir((dir) => {
  writeFileSync(join(dir, "config.json"), JSON.stringify({ port: 9444, token: "y".repeat(24), presenceGoverned: true }), { mode: 0o600 });
  const cfg = loadConfig(dir);
  assert.equal(cfg.presenceGoverned, true);
  // no accounting adapter => the OI gate must fail EXPLICITLY (never a silent downgrade)
  assert.equal(cfg.accountingAdapter, undefined);
}));

// --- GOV-CONFIG-02 (REV-G-001-103 §2): structural validation of the document ---
import { lastConfigRecovery } from "../src/gateway.ts";

test("GC07 document null => refuse, file preserved", withDir((dir) => {
  writeFileSync(join(dir, "config.json"), "null", { mode: 0o600 });
  assert.throws(() => loadConfig(dir), /invalid|PRESERVED/i);
  assert.equal(readFileSync(join(dir, "config.json"), "utf-8"), "null");
}));

test("GC08 document array/primitive => refuse, file preserved", withDir((dir) => {
  writeFileSync(join(dir, "config.json"), "[1,2,3]", { mode: 0o600 });
  assert.throws(() => loadConfig(dir), /invalid|PRESERVED/i);
  writeFileSync(join(dir, "config.json"), "42", { mode: 0o600 });
  assert.throws(() => loadConfig(dir), /invalid|PRESERVED/i);
}));

test("GC09 token empty/whitespace => EXPLICIT observable recovery, settings preserved", withDir((dir) => {
  writeFileSync(join(dir, "config.json"), JSON.stringify({ port: 9555, token: "   ", plugins: ["@o-harness/plugin-local"], presenceGoverned: true }), { mode: 0o600 });
  const cfg = loadConfig(dir);
  assert.ok(typeof cfg.token === "string" && cfg.token.trim().length > 0);
  assert.equal(cfg.port, 9555);
  assert.equal(cfg.presenceGoverned, true);
  const rec = lastConfigRecovery();
  assert.ok(rec && rec.tokenRestored === true, "recovery observable");
  const raw = JSON.parse(readFileSync(join(dir, "config.json"), "utf-8"));
  assert.equal(raw.presenceGoverned, true);
  assert.equal(raw.port, 9555);
}));

test("GC10 token of wrong type => refuse, file preserved", withDir((dir) => {
  writeFileSync(join(dir, "config.json"), JSON.stringify({ port: 9666, token: 12345, presenceGoverned: true }), { mode: 0o600 });
  assert.throws(() => loadConfig(dir), /wrong type|invalid|PRESERVED/i);
  const raw = JSON.parse(readFileSync(join(dir, "config.json"), "utf-8"));
  assert.equal(raw.token, 12345);
}));

test("GC11 malformed governance flags/objects/lists => refuse, file preserved", withDir((dir) => {
  writeFileSync(join(dir, "config.json"), JSON.stringify({ port: 9777, token: "t".repeat(24), presenceGoverned: "yes" }), { mode: 0o600 });
  assert.throws(() => loadConfig(dir), /malformed|invalid|PRESERVED/i);
  writeFileSync(join(dir, "config.json"), JSON.stringify({ port: 9777, token: "t".repeat(24), presenceBoundsLimits: 5 }), { mode: 0o600 });
  assert.throws(() => loadConfig(dir), /malformed|invalid|PRESERVED/i);
  writeFileSync(join(dir, "config.json"), JSON.stringify({ port: 9777, token: "t".repeat(24), presenceOwnerAuthorizations: "x" }), { mode: 0o600 });
  assert.throws(() => loadConfig(dir), /malformed|invalid|PRESERVED/i);
  const raw = JSON.parse(readFileSync(join(dir, "config.json"), "utf-8"));
  assert.equal(raw.presenceOwnerAuthorizations, "x");
}));

test("GC12 valid doc with token truly absent => recovery observable, ALL other settings preserved", withDir((dir) => {
  writeFileSync(join(dir, "config.json"), JSON.stringify({ port: 9888, plugins: ["@o-harness/plugin-local"], presenceGoverned: true, ordisGoverned: true, telegram: { botToken: "abc" } }), { mode: 0o600 });
  const cfg = loadConfig(dir);
  assert.ok(typeof cfg.token === "string" && cfg.token.length >= 16);
  assert.equal(cfg.presenceGoverned, true);
  assert.equal(cfg.ordisGoverned, true);
  const rec = lastConfigRecovery();
  assert.ok(rec && rec.tokenRestored === true);
  const raw = JSON.parse(readFileSync(join(dir, "config.json"), "utf-8"));
  assert.equal(raw.telegram.botToken, "abc");
  assert.equal(raw.presenceGoverned, true);
}));
