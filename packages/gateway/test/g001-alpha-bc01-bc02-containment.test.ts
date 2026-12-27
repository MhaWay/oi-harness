// g001-alpha-bc01-bc02-containment — REV-G-001-90 P0 witnesses.
// ALPHA-BC01: the workspace-scope guard enforces REAL containment (symlinks,
//   Windows junctions, intermediate directories, resolved real path handed to
//   the operation) — not merely a lexical prefix check.
// ALPHA-BC02: losing or corrupting the configuration must NEVER widen
//   authority: only a legimately absent scope passes through; malformed /
//   unreadable / previously-active-but-unverifiable states are PRUDENT
//   REFUSALS; the SettingsStore never silently overwrites a corrupt file.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync,
  symlinkSync, lstatSync, realpathSync, chmodSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { makeFsScopeGuard, readScopeState } from "../src/gateway.ts";
import { SettingsStore } from "../src/models.ts";

function mkScope(): { scope: string; outside: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), "oi-bc01-"));
  const scope = join(root, "workspace");
  const outside = join(root, "outside");
  mkdirSync(scope, { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, "secret.txt"), "TOP-SECRET");
  return { scope, outside, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

// --- ALPHA-BC01: real containment -----------------------------------------

test("BC01-01 — in-scope write/read positive; deep missing intermediates allowed", () => {
  const { scope, cleanup } = mkScope();
  const guard = makeFsScopeGuard(() => ({ kind: "scope", dir: scope }));
  const w = guard("fs.write", { path: join(scope, "a/b/c/nota.md"), content: "ciao" });
  assert.equal(w.ok, true, "deep in-scope create allowed");
  // ALPHA-BC01 (REV-G-001-93): with an ACTIVE scope the guard performs the
  // operation through the verified fd; the deep intermediates are created
  // INSIDE the perimeter and the content lands on the real file.
  const perf = (w as { performed?: { kind: string } }).performed;
  assert.equal(perf?.kind, "write");
  const real = realpathSync(join(scope, "a/b/c/nota.md"));
  assert.ok(readFileSync(real, "utf-8").includes("ciao"), "content landed on the real file inside the perimeter");
  const r = guard("fs.read", { path: "a/b/c/nota.md" });
  assert.equal(r.ok, true, "relative read inside allowed");
  assert.equal((r as { performed?: { kind: string; content?: string } }).performed?.content, readFileSync(real, "utf-8"), "relative resolves to the same real file");
  cleanup();
});

test("BC01-02 — symlink to an outside file: read AND write refused (real containment)", () => {
  const { scope, outside, cleanup } = mkScope();
  symlinkSync(join(outside, "secret.txt"), join(scope, "lnk"));
  const guard = makeFsScopeGuard(() => ({ kind: "scope", dir: scope }));
  const rd = guard("fs.read", { path: join(scope, "lnk") });
  assert.equal(rd.ok, false, "read through outside symlink refused");
  assert.match((rd as { reason: string }).reason, /fuori dal perimetro autorizzato|collegamento/);
  const wr = guard("fs.write", { path: join(scope, "lnk"), content: "x" });
  assert.equal(wr.ok, false, "write to a final-component symlink refused");
  cleanup();
});

test("BC01-03 — directory symlink pointing outside: write through it refused", () => {
  const { scope, outside, cleanup } = mkScope();
  symlinkSync(outside, join(scope, "dirlink"));
  const guard = makeFsScopeGuard(() => ({ kind: "scope", dir: scope }));
  const wr = guard("fs.write", { path: join(scope, "dirlink/x.md"), content: "x" });
  assert.equal(wr.ok, false, "write through outside dir-symlink refused (ancestor realpath)");
  cleanup();
});

test("BC01-04 — dangling intermediate symlink: prudent refusal (unverifiable link)", () => {
  const { scope, root, cleanup } = (() => {
    const root = mkdtempSync(join(tmpdir(), "oi-bc04-"));
    const scope = join(root, "workspace");
    mkdirSync(scope, { recursive: true });
    return { scope, root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
  })();
  symlinkSync(join(root, "nowhere-target"), join(scope, "dang"));
  const guard = makeFsScopeGuard(() => ({ kind: "scope", dir: scope }));
  const wr = guard("fs.write", { path: join(scope, "dang/x.md"), content: "x" });
  assert.equal(wr.ok, false, "dangling intermediate symlink refused");
  assert.match((wr as { reason: string }).reason, /collegamento simbolico non verificabile|perimetro non verificabile/);
  cleanup();
});

test("BC01-05 — in-scope symlink READ allowed (target inside the perimeter)", () => {
  const { scope, cleanup } = mkScope();
  writeFileSync(join(scope, "inner.md"), "dentro");
  symlinkSync(join(scope, "inner.md"), join(scope, "inlink"));
  const guard = makeFsScopeGuard(() => ({ kind: "scope", dir: scope }));
  const rd = guard("fs.read", { path: join(scope, "inlink") });
  assert.equal(rd.ok, true, "read through in-scope symlink allowed");
  cleanup();
});

test("BC01-06 — deleted scope directory: prudent refusal (previously active, now unverifiable)", () => {
  const root = mkdtempSync(join(tmpdir(), "oi-bc06-"));
  const scope = join(root, "workspace");
  mkdirSync(scope, { recursive: true });
  const guard = makeFsScopeGuard(() => ({ kind: "scope", dir: scope }));
  assert.equal(guard("fs.write", { path: join(scope, "x.md"), content: "x" }).ok, true, "allowed while scope exists");
  rmSync(scope, { recursive: true, force: true });
  const denied = guard("fs.write", { path: join(scope, "y.md"), content: "x" });
  assert.equal(denied.ok, false, "refused once the scope directory is gone");
  assert.match((denied as { reason: string }).reason, /perimetro non verificabile/);
  rmSync(root, { recursive: true, force: true });
});

test("BC01-07 — lexical escape still refused (relative traversal)", () => {
  const { scope, cleanup } = mkScope();
  const guard = makeFsScopeGuard(() => ({ kind: "scope", dir: scope }));
  const denied = guard("fs.write", { path: join(scope, "..", "escaped.md"), content: "x" });
  assert.equal(denied.ok, false, "relative traversal outside refused");
  cleanup();
});

// --- ALPHA-BC02: five-state reader -----------------------------------------

test("BC02-01 — readScopeState: absent file => absent (ordinary policy)", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-bc02a-"));
  const st = readScopeState(join(dir, "settings.json"));
  assert.equal(st.kind, "absent");
  rmSync(dir, { recursive: true, force: true });
});

test("BC02-02 — readScopeState: valid scope => scope(dir)", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-bc02b-"));
  const wd = join(dir, "ws");
  mkdirSync(wd, { recursive: true });
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ providers: [], workspaceDir: wd }));
  const st = readScopeState(join(dir, "settings.json"));
  assert.equal(st.kind, "scope");
  assert.equal((st as { dir: string }).dir, wd);
  rmSync(dir, { recursive: true, force: true });
});

test("BC02-03 — readScopeState: malformed JSON / wrong shape / relative => unverifiable", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-bc02c-"));
  const p = join(dir, "settings.json");
  writeFileSync(p, "{ not json !!");
  assert.equal(readScopeState(p).kind, "unverifiable", "malformed JSON");
  writeFileSync(p, JSON.stringify([1, 2, 3]));
  assert.equal(readScopeState(p).kind, "unverifiable", "array shape");
  writeFileSync(p, JSON.stringify({ providers: [], workspaceDir: "relativo" }));
  assert.equal(readScopeState(p).kind, "unverifiable", "relative workspaceDir");
  writeFileSync(p, JSON.stringify({ providers: [], workspaceDir: 42 }));
  assert.equal(readScopeState(p).kind, "unverifiable", "non-string workspaceDir");
  writeFileSync(p, JSON.stringify({ providers: [] }));
  assert.equal(readScopeState(p).kind, "absent", "no workspaceDir => legimately absent");
  rmSync(dir, { recursive: true, force: true });
});

test("BC02-04 — readScopeState: unreadable path (directory in place of file) => unverifiable", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-bc02d-"));
  mkdirSync(join(dir, "settings.json")); // a DIRECTORY where the file should be
  const st = readScopeState(join(dir, "settings.json"));
  assert.equal(st.kind, "unverifiable", "EISDIR => unreadable => prudent refusal");
  rmSync(dir, { recursive: true, force: true });
});

test("BC02-05 — guard integration: unverifiable => prudent refusal; absent => pass-through", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-bc02e-"));
  const p = join(dir, "settings.json");
  writeFileSync(p, "{ corrupted");
  const guard = makeFsScopeGuard(() => readScopeState(p));
  const denied = guard("fs.write", { path: join(dir, "x.md"), content: "x" });
  assert.equal(denied.ok, false);
  assert.match((denied as { reason: string }).reason, /rifiuto prudenziale/);
  const execDenied = guard("exec", { command: "ls" });
  assert.equal(execDenied.ok, false, "exec also prudentially refused while config unverifiable");
  rmSync(p); // now genuinely absent
  const params = { path: "/anything.md", content: "x" };
  const pass = guard("fs.write", params);
  assert.equal(pass.ok, true, "absent => byte-identical pass-through");
  assert.equal((pass as { params: unknown }).params, params);
  rmSync(dir, { recursive: true, force: true });
});

test("BC02-06 — SettingsStore never silently overwrites a corrupt settings file", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-bc02f-"));
  const p = join(dir, "settings.json");
  const corrupt = '{"providers": [], "workspaceDir": "/tmp/whatever", BROKEN';
  writeFileSync(p, corrupt);
  const store = new SettingsStore(dir);
  assert.equal(store.degraded(), "malformed", "store records the degraded reason");
  assert.equal(readFileSync(p, "utf-8"), corrupt, "corrupt content NOT overwritten by the seed");
  assert.ok(store.settingsFilePath().endsWith("settings.json"));
  // a genuine first run (no file) still seeds+pends normally
  const dir2 = mkdtempSync(join(tmpdir(), "oi-bc02g-"));
  const store2 = new SettingsStore(dir2);
  assert.equal(store2.degraded(), null, "fresh dir => not degraded");
  assert.ok(readFileSync(join(dir2, "settings.json"), "utf-8").length > 0, "fresh dir seeded");
  rmSync(dir, { recursive: true, force: true });
  rmSync(dir2, { recursive: true, force: true });
});
