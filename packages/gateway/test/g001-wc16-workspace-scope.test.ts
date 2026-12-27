// g001-wc16-workspace-scope — WC16 (REV-G-001-89) witness: the WORKSPACE
// SCOPE application path. "Vorrei autorizzarti a lavorare soltanto in questa
// cartella" must become a CONSUMED, ENFORCED scope:
//   1. the governed set_working_directory op projects into the consumed
//      Settings.workspaceDir (buildWorkspaceSink — fail-closed validation);
//   2. the gateway's local-fs guard (makeFsScopeGuard) CONFINES fs.read /
//      fs.write to the scope (relative paths resolve inside; absolute
//      paths outside are refused);
//   3. the setup-status RECALL surface reports the applied governed record
//      ("quali autorizzazioni ti ho concesso?");
//   4. seam discipline: ABSENT scope / ABSENT sink => baseline behaviour
//      (byte-identical), never a fabricated enforcement.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeFsScopeGuard, type FsScopeFs } from "../src/gateway.ts";
import { buildWorkspaceSink } from "../src/wizard-rpc.ts";
import { SettingsStore } from "../src/models.ts";
import { WizardService } from "../src/wizard-service.ts";
import { dispatchConfigTool } from "../src/config-tools.ts";
import type { ConfigState, PersistFn } from "../src/config-apply.ts";
import type { BootstrapEnvironment } from "../src/wizard-bootstrap.ts";
import type { ConfigOp } from "../src/config-tools.ts";

const ENV: BootstrapEnvironment = {
  workingDir: "/tmp/oi-ws-test",
  workingDirWritable: true,
  modelAlreadyConfigured: false,
  restartPossible: true,
  now: 1000,
};
const ALL_KINDS = new Set(["enable_capability", "disable_capability", "select_model", "set_working_directory"]);
function ceiling() {
  return {
    operatorAuthorityKinds: new Set(ALL_KINDS),
    grantedPermissions: new Set<string>(),
    sessionAllowedKinds: new Set(ALL_KINDS),
  };
}
function mutableStore(initialVersion = 1) {
  let state: ConfigState = { version: initialVersion, appliedOps: [] };
  const persist: PersistFn = (ops, expectedVersion) => {
    if (expectedVersion !== state.version) return { ok: false, code: "version_conflict", reason: "stale preview" };
    state = { version: expectedVersion + 1, appliedOps: ops.map((o) => ({ ...o })) };
    return { ok: true, version: state.version };
  };
  return { read: () => state, persist, get current() { return state; } };
}

// --- 1. the pure scope guard ---------------------------------------------
test("WS-01 — makeFsScopeGuard: absent scope => pass-through (baseline)", () => {
  const guard = makeFsScopeGuard(() => ({ kind: "absent" }));
  const params = { path: "/anything/here.md" };
  const verdict = guard("fs.write", params);
  assert.equal(verdict.ok, true);
  assert.equal((verdict as { params: unknown }).params, params, "identical params (byte-identical baseline)");
});

test("WS-02 — makeFsScopeGuard: in-scope write/read allowed; relative resolves inside", () => {
  const scope = mkdtempSync(join(tmpdir(), "oi-ws02-"));
  const scopeReal = realpathSync(scope);
  const guard = makeFsScopeGuard(() => ({ kind: "scope", dir: scope }));
  const ok1 = guard("fs.write", { path: join(scope, "nota-domani.md"), content: "x" });
  assert.equal(ok1.ok, true);
  assert.equal(readFileSync(join(scopeReal, "nota-domani.md"), "utf-8"), "x", "write landed through the verified fd");
  const ok2 = guard("fs.read", { path: "nota-domani.md" });
  assert.equal(ok2.ok, true);
  const perf = (ok2 as { performed?: { kind: string; content?: string } }).performed;
  assert.equal(perf?.kind, "read");
  assert.equal(perf?.content, "x", "relative path resolved INSIDE scope");
  rmSync(scope, { recursive: true, force: true });
});

test("WS-03 — makeFsScopeGuard: out-of-scope absolute path refused (fail-closed)", () => {
  const scope = mkdtempSync(join(tmpdir(), "oi-ws03-"));
  const guard = makeFsScopeGuard(() => ({ kind: "scope", dir: scope }));
  const denied = guard("fs.write", { path: "/etc/passwd", content: "x" });
  assert.equal(denied.ok, false);
  assert.match((denied as { reason: string }).reason, /fuori dal perimetro autorizzato/);
  const deniedRead = guard("fs.read", { path: "/root/.ssh/id_rsa" });
  assert.equal(deniedRead.ok, false);
  const noPath = guard("fs.write", { content: "x" });
  assert.equal(noPath.ok, false, "missing path refused");
  rmSync(scope, { recursive: true, force: true });
});

test("WS-04 — makeFsScopeGuard: active scope REFUSES exec/process (shell would defeat the perimeter); absent scope => baseline", () => {
  const scope = mkdtempSync(join(tmpdir(), "oi-ws04-"));
  const guard = makeFsScopeGuard(() => ({ kind: "scope", dir: scope }));
  const execVerdict = guard("exec", { command: "ls", cwd: "/elsewhere" });
  assert.equal(execVerdict.ok, false, "exec refused while the scope stands");
  assert.match((execVerdict as { reason: string }).reason, /perimetro di lavoro attivo/);
  const procVerdict = guard("process", { op: "start", command: "x" });
  assert.equal(procVerdict.ok, false, "process refused while the scope stands");
  // ABSENT scope => byte-identical baseline (EXEC-F03 role policies govern).
  const noScope = makeFsScopeGuard(() => ({ kind: "absent" }));
  assert.equal(noScope("exec", { command: "ls" }).ok, true, "exec passes when no scope is set");
  assert.equal(noScope("process", { op: "list" }).ok, true, "process passes when no scope is set");
  rmSync(scope, { recursive: true, force: true });
});

// --- 2. the consumed-state sink -------------------------------------------
test("WS-05 — buildWorkspaceSink: validates + persists the consumed scope", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-ws-sink-"));
  try {
    const workspace = join(dir, "workspace");
    mkdirSync(workspace);
    const settings = new SettingsStore(dir);
    const sink = buildWorkspaceSink(settings);
    // invalid inputs fail closed
    assert.equal(sink({ dir: "relative/path" }).code, "relative_dir");
    assert.equal(sink({ dir: join(dir, "does-not-exist") }).code, "dir_missing");
    const filePath = join(dir, "a-file.txt");
    writeFileSync(filePath, "x");
    assert.equal(sink({ dir: filePath }).code, "not_a_dir");
    // valid directory => consumed + PERSISTED (read back by a FRESH store)
    assert.equal(sink({ dir: workspace }).ok, true);
    const fresh = new SettingsStore(dir);
    assert.equal(fresh.get().workspaceDir, workspace, "scope persisted to settings.json");
    // BC02 (REV-G-001-96 §2): an EMPTY target is an explicit REVOCATION
    // through the real administrative path: the consumed authorization is
    // REMOVED (loss of access, fail-closed downstream), never an error and
    // never a widening.
    assert.equal(sink({ dir: "" }).ok, true);
    const fresh2 = new SettingsStore(dir);
    assert.equal(fresh2.get().workspaceDir, undefined, "revocation removes the consumed working-directory authorization");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- 3. the governed projection (applyConfig) ------------------------------
test("WS-06 — applyConfig projects set_working_directory into the consumed state", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-ws-apply-"));
  try {
    const workspace = join(dir, "authorized");
    mkdirSync(workspace);
    const store = mutableStore(1);
    const settings = new SettingsStore(join(dir, "data"));
    const seen: string[] = [];
    const svc = new WizardService({
      env: ENV,
      authorityCeiling: ceiling(),
      readConfigState: store.read,
      persistConfig: store.persist,
      workspaceSink: (input) => { seen.push(input.dir); return buildWorkspaceSink(settings)(input); },
    });
    const res = svc.proposeConfig([{ kind: "set_working_directory", target: workspace } as ConfigOp]);
    assert.equal(res.ok, true);
    const preview = svc.previewConfig(res.proposal!);
    const applied = svc.applyConfig(res.proposal!, preview.preview!);
    assert.equal(applied.ok, true);
    assert.deepEqual(seen, [workspace], "sink received the applied directory");
    assert.equal(settings.get().workspaceDir, workspace, "consumed state updated");
    // reconcile re-derives from the authoritative record
    const rec = svc.reconcileConsumedState();
    assert.equal(rec.ok, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("WS-07 — a failing sink FAILS the apply and compensates the registry", () => {
  const store = mutableStore(1);
  const svc = new WizardService({
    env: ENV,
    authorityCeiling: ceiling(),
    readConfigState: store.read,
    persistConfig: store.persist,
    workspaceSink: () => ({ ok: false, code: "dir_missing", reason: "la cartella indicata non esiste" }),
  });
  const res = svc.proposeConfig([{ kind: "set_working_directory", target: "/nonexistent-dir-xyz" } as ConfigOp]);
  const preview = svc.previewConfig(res.proposal!);
  const applied = svc.applyConfig(res.proposal!, preview.preview!);
  assert.equal(applied.ok, false, "apply fails closed when the sink fails");
  assert.equal(applied.code, "dir_missing");
  // compensation: the registry no longer claims the applied change — the
  // corrective write is a CAS APPEND at the post-apply version (the registry's
  // own append-only persistence discipline), carrying the PRE-apply ops.
  assert.equal(store.current.appliedOps.length, 0, "registry rolled back: no phantom applied op");
  assert.equal(store.current.version, 3, "compensation = CAS append at the post-apply version");
});

test("WS-08 — ABSENT workspaceSink => backward-compatible (recorded, not projected)", () => {
  const store = mutableStore(1);
  const svc = new WizardService({
    env: ENV,
    authorityCeiling: ceiling(),
    readConfigState: store.read,
    persistConfig: store.persist,
  });
  const res = svc.proposeConfig([{ kind: "set_working_directory", target: "/tmp/whatever" } as ConfigOp]);
  const preview = svc.previewConfig(res.proposal!);
  const applied = svc.applyConfig(res.proposal!, preview.preview!);
  assert.equal(applied.ok, true, "apply still succeeds (baseline compatibility)");
  assert.equal(store.current.appliedOps[0].kind, "set_working_directory", "op recorded in the governed store");
});

// --- 4. the recall surface -------------------------------------------------
test("WS-09 — get_setup_status reports the applied governed record (recall)", () => {
  const state: ConfigState = { version: 3, appliedOps: [{ kind: "set_working_directory", target: "/tmp/authorized" } as ConfigOp] };
  const ctx = {
    registry: { capabilities: [] } as never,
    ceiling: ceiling(),
    store: { create: () => ({}) , get: () => undefined } as never,
    applied: () => state,
  };
  const out = dispatchConfigTool(ctx as never, "get_setup_status", {});
  assert.equal((out as { ok: boolean }).ok, true);
  const data = (out as { data: Record<string, unknown> }).data;
  const applied = data.appliedConfiguration as { version: number; ops: Array<{ kind: string; target: string }> };
  assert.equal(applied.version, 3);
  assert.equal(applied.ops[0].kind, "set_working_directory");
  assert.equal(applied.ops[0].target, "/tmp/authorized");
  // ABSENT applied reader => null (never a fabricated recall)
  const ctx2 = { ...ctx, applied: undefined };
  const out2 = dispatchConfigTool(ctx2 as never, "get_setup_status", {});
  assert.equal((out2 as { data: Record<string, unknown> }).data.appliedConfiguration, null);
});

// ALPHA-BC01 (REV-G-001-93): check-then-act protection. The scoped guard runs
// the operation through an fd opened AFTER containment and re-verified
// (fstat vs stat dev/ino + realpath equality). A destination change between
// the check and the effective operation must REFUSE, never redirect.
test("BC01-08 destination change between check and operation => refuse, no write", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-bc01-08-"));
  const inside = join(dir, "f.txt");
  writeFileSync(inside, "x");
  let wrote = false;
  // The containment walk resolves with the REAL realpath; the seam sees only
  // scopedFsOp's re-resolution. Flipping THAT call simulates a destination
  // change landing exactly between the containment check and the act.
  const fake: Partial<FsScopeFs> = {
    realpath: () => "/etc/passwd",
    write: () => { wrote = true; },
  };
  const guard = makeFsScopeGuard(() => ({ kind: "scope", dir }), fake);
  const v = guard("fs.write", { path: inside, content: "y" });
  assert.equal(v.ok, false);
  assert.match(String((v as { ok: false; reason: string }).reason), /destinazione cambiata tra controllo e operazione effettiva/);
  assert.equal(wrote, false, "the write must never reach the fs");
  rmSync(dir, { recursive: true, force: true });
});

test("BC01-09 inode mismatch between open and verify => refuse, no write", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-bc01-09-"));
  const inside = join(dir, "f.txt");
  writeFileSync(inside, "x");
  let wrote = false;
  const fake: Partial<FsScopeFs> = {
    fstat: () => ({ dev: 999, ino: 999 }),
    write: () => { wrote = true; },
  };
  const guard = makeFsScopeGuard(() => ({ kind: "scope", dir }), fake);
  const v = guard("fs.write", { path: inside, content: "y" });
  assert.equal(v.ok, false);
  assert.equal(wrote, false);
  rmSync(dir, { recursive: true, force: true });
});

test("BC01-10 effective read/write boundary with ACTIVE scope (default fs)", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-bc01-10-"));
  const inside = join(dir, "f.txt");
  writeFileSync(inside, "ciao");
  const guard = makeFsScopeGuard(() => ({ kind: "scope", dir }));
  const w = guard("fs.write", { path: inside, content: "nuovo" });
  assert.equal(w.ok, true);
  assert.equal(readFileSync(inside, "utf-8"), "nuovo", "write lands through the verified fd");
  const r = guard("fs.read", { path: inside });
  assert.equal((r as { ok: true; performed?: { kind: string; content?: string } }).performed?.content, "nuovo");
  const out = guard("fs.read", { path: join(tmpdir(), "fuori-perimetro-bc01-10.txt") });
  assert.equal(out.ok, false);
  const outw = guard("fs.write", { path: join(tmpdir(), "fuori-perimetro-bc01-10b.txt"), content: "z" });
  assert.equal(outw.ok, false);
  rmSync(dir, { recursive: true, force: true });
});

test("BC01-11 no destructive effect before destination verification (truncate spy)", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-bc01-11-"));
  const inside = join(dir, "f.txt");
  writeFileSync(inside, "x");
  let truncated = false;
  let wrote = false;
  const fake: Partial<FsScopeFs> = {
    realpath: () => "/etc/passwd",
    truncate: () => { truncated = true; },
    write: () => { wrote = true; },
  };
  const guard = makeFsScopeGuard(() => ({ kind: "scope", dir }), fake);
  const v = guard("fs.write", { path: inside, content: "y" });
  assert.equal(v.ok, false);
  assert.equal(truncated, false, "NO truncate before the destination verification");
  assert.equal(wrote, false);
  rmSync(dir, { recursive: true, force: true });
});

test("BC01-12 pre-existing file preserved byte-for-byte after a refusal", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-bc01-12-"));
  const inside = join(dir, "f.txt");
  const original = Buffer.from("contenuto originale\nriga due\n");
  writeFileSync(inside, original);
  // Destination flips between check and operation (fake seam): the guard must
  // refuse WITHOUT touching the pre-existing file — not one byte changed.
  const fake: Partial<FsScopeFs> = {
    realpath: () => "/etc/passwd",
  };
  const guard = makeFsScopeGuard(() => ({ kind: "scope", dir }), fake);
  const v = guard("fs.write", { path: inside, content: "NUOVO CONTENUTO" });
  assert.equal(v.ok, false);
  const after = readFileSync(inside);
  assert.deepEqual(after, original, "pre-existing file preserved BYTE-FOR-BYTE after the refusal");
  rmSync(dir, { recursive: true, force: true });
});

test("BC01-13 no unwanted creation persists after a refusal (created file removed)", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-bc01-13-"));
  const inside = join(dir, "nuovo.txt");
  assert.ok(!existsSync(inside), "precondition: the file does not exist");
  // Destination flips between check and operation (fake seam): the guard
  // refuses AND removes exactly what it created — no unwanted creation
  // persists after the refusal.
  const fake: Partial<FsScopeFs> = { realpath: () => "/etc/passwd" };
  const guard = makeFsScopeGuard(() => ({ kind: "scope", dir }), fake);
  const v = guard("fs.write", { path: inside, content: "x" });
  assert.equal(v.ok, false);
  assert.ok(!existsSync(inside), "the created file is removed again after the refusal");
  rmSync(dir, { recursive: true, force: true });
});

test("BC01-14 compensation protects FOREIGN objects (identity-proven unlink only)", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-bc01-14-"));
  const target = join(dir, "nuovo.txt");
  // REV-G-001-98 §2: on Linux the child open/unlink go THROUGH the verified
  // parent descriptor, so the fake keys the Fd-BOUND path, never the raw path.
  const fdBound = process.platform === "linux" ? "/proc/self/fd/42/nuovo.txt" : target;
  let unlinks: string[] = [];
  const openPaths: string[] = [];
  const mkFake = (postIno: number): Partial<FsScopeFs> => {
    let openCalls = 0;
    let targetStatCalls = 0;
    return {
    open: (pth: string) => { openCalls++; openPaths.push(String(pth)); return openCalls === 1 ? 42 : 43; },
    fstat: (fd: number) => (fd === 42 ? { dev: 1, ino: 7 } : { dev: 1, ino: 111 }) as never,
    stat: (pth: string) => {
      if (pth === fdBound) {
        targetStatCalls++;
        if (targetStatCalls === 1) throw Object.assign(new Error("x"), { code: "ENOENT" });
        return { dev: 1, ino: postIno } as never;
      }
      return { dev: 1, ino: 7 } as never; // parent
    },
    realpath: () => "/elsewhere", // mismatch => refusal path (as the original witness)
    unlink: (pth: string) => { unlinks.push(pth); },
    close: () => {},
    };
  };
  // Foreign object at the path at compensation time => NO unlink (protection).
  const g1 = makeFsScopeGuard(() => ({ kind: "scope", dir }), mkFake(999));
  const v1 = g1("fs.write", { path: target, content: "x" });
  assert.equal(v1.ok, false);
  assert.equal(unlinks.length, 0, "a foreign object is never unlinked");
  // Identity-proven creation => unlink called exactly once (our object),
  // THROUGH the verified parent descriptor (never the raw path).
  unlinks = [];
  const g2 = makeFsScopeGuard(() => ({ kind: "scope", dir }), mkFake(111));
  const v2 = g2("fs.write", { path: target, content: "x" });
  assert.equal(v2.ok, false);
  assert.deepEqual(unlinks, [fdBound], "exactly the provably-created object is removed, via the verified parent descriptor");
  // BC01-16 (REV-G-001-98 §2): the child open is BOUND to the parent fd —
  // the raw path is never used for the operation on Linux.
  if (process.platform === "linux") {
    assert.equal(openPaths[1], fdBound, "the child open goes through /proc/self/fd/<parentFd>/<name>");
  }
  rmSync(dir, { recursive: true, force: true });
});

test("BC01-15 unverifiable existence => prudent refusal, NO creation attempt", () => {
  const dir = mkdtempSync(join(tmpdir(), "oi-bc01-15-"));
  const target = join(dir, "nuovo.txt");
  let opens: number = 0;
  const fake: Partial<FsScopeFs> = {
    open: (_p: string) => { opens++; return 42; },
    fstat: () => ({ dev: 1, ino: 1 }) as never,
    stat: () => { throw Object.assign(new Error("denied"), { code: "EACCES" }); },
    realpath: (pth: string) => pth,
    unlink: () => {},
    close: () => {},
  };
  const g = makeFsScopeGuard(() => ({ kind: "scope", dir }), fake);
  const v = g("fs.write", { path: target, content: "x" });
  assert.equal(v.ok, false);
  assert.match(String((v as { reason?: string }).reason), /non verificabile/);
  assert.equal(opens, 0, "no open (hence no creation) when existence is unverifiable");
  assert.ok(!existsSync(target), "nothing created");
  rmSync(dir, { recursive: true, force: true });
});
