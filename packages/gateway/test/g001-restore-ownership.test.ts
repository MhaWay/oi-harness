import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { restoreBackup, zip } from "../src/backup.ts";
import { InstanceRegistry, assertNoRestoreLock, recoverRestoreLock } from "../src/instances.ts";
import { Gateway } from "../src/gateway.ts";
import { DeviceEffectDurabilitySeam } from "../src/ordis-device-effect-durability.ts";
import { MissionJournal } from "@o-harness/core";

const ROOT = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), "g001-restore-ownership-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function archive(root: string, data: string): string {
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, "device-effect-settlement.json"), "current");
  const file = join(root, "restore.zip");
  writeFileSync(file, zip([
    ["config.json", "restored"],
    ["device-effect-settlement.json", "archived"],
  ]));
  return file;
}
const childScript = `
import { restoreBackup } from "./packages/gateway/src/backup.ts";
restoreBackup(process.env.DATA_DIR, process.env.ARCHIVE, {
  reconcileExternalEffects: () => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    return { reconciled: true, evidence: "child reconciliation" };
  },
});`;
function spawnScript(data: string, file: string, script: string) {
  const proc = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", script], {
    cwd: ROOT, env: { ...process.env, DATA_DIR: data, ARCHIVE: file }, stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  proc.stderr.on("data", (chunk) => { stderr += String(chunk); });
  const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null; stderr: string }>((resolvePromise) => {
    proc.on("close", (code, signal) => resolvePromise({ code, signal, stderr }));
  });
  return { proc, done };
}
function child(data: string, file: string, script = childScript): Promise<{ code: number | null; stderr: string }> {
  return spawnScript(data, file, script).done;
}
async function waitForLock(data: string): Promise<void> {
  const lock = join(data, "restore.lock");
  for (let i = 0; i < 100; i++) {
    if (existsSync(lock)) return;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 20));
  }
  throw new Error("restore lock was not observed");
}

test("OW-01 gateway active refuses restore", (t) => {
  const root = temp(t);
  const data = join(root, "data");
  mkdirSync(data, { recursive: true });
  const registry = new InstanceRegistry(data, { pid: process.pid, port: 18711, host: "127.0.0.1", mode: "local" });
  registry.start();
  try {
    const file = archive(root, data);
    assert.throws(() => restoreBackup(data, file), /restore.lock present|stopped gateway|offline/);
  } finally { registry.stop(); }
});

test("OW-02 restore active refuses gateway in a second process", async (t) => {
  const root = temp(t);
  const data = join(root, "data");
  const file = archive(root, data);
  const running = child(data, file);
  await waitForLock(data);
  assert.throws(() => assertNoRestoreLock(data), /restore.lock present/);
  const registry = new InstanceRegistry(data, { pid: process.pid, port: 18712, host: "127.0.0.1", mode: "local" });
  assert.throws(() => registry.start(), /restore.lock present/);
  const result = await running;
  assert.equal(result.code, 0, result.stderr);
  assert.equal(existsSync(join(data, "restore.lock")), false);
});

test("OW-03 simultaneous restore has one owner", async (t) => {
  const root = temp(t);
  const data = join(root, "data");
  const file = archive(root, data);
  const results = await Promise.all([child(data, file), child(data, file)]);
  assert.equal(results.filter((result) => result.code === 0).length, 1, JSON.stringify(results));
  assert.equal(results.filter((result) => result.code !== 0).length, 1, JSON.stringify(results));
});

test("OW-04 crash during restore requires explicit stale-lock recovery", (t) => {
  const root = temp(t);
  const data = join(root, "data");
  mkdirSync(data, { recursive: true });
  const lock = join(data, "restore.lock");
  writeFileSync(lock, JSON.stringify({ pid: 2147483647, mode: "restore", heartbeatAt: Date.now() - 100_000 }));
  assert.throws(() => assertNoRestoreLock(data), /restore.lock present/);
  const quarantine = recoverRestoreLock(data);
  assert.equal(existsSync(quarantine), true);
  assert.equal(existsSync(lock), false);
  const registry = new InstanceRegistry(data, { pid: process.pid, port: 18713, host: "127.0.0.1", mode: "local" });
  registry.start();
  registry.stop();
});

test("OW-05 live PID with stale heartbeat cannot be recovered concurrently", (t) => {
  const root = temp(t);
  const data = join(root, "data");
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, "restore.lock"), JSON.stringify({ pid: process.pid, mode: "restore", heartbeatAt: Date.now() - 100_000 }));
  assert.throws(() => recoverRestoreLock(data), /live or unverifiable/);
  assert.throws(() => assertNoRestoreLock(data), /restore.lock present/);
});

test("OW-06 simultaneous gateway and restore have one owner", async (t) => {
  const root = temp(t);
  const data = join(root, "data");
  const file = archive(root, data);
  const gatewayScript = `import { InstanceRegistry } from "./packages/gateway/src/instances.ts";
    const registry = new InstanceRegistry(process.env.DATA_DIR, { pid: process.pid, port: 18714, host: "127.0.0.1", mode: "local" });
    registry.start(); setTimeout(() => registry.stop(), 100);`;
  const restore = spawnScript(data, file, childScript);
  const gateway = spawnScript(data, file, gatewayScript);
  const results = await Promise.all([restore.done, gateway.done]);
  assert.equal(results.filter((result) => result.code === 0).length, 1, JSON.stringify(results));
  assert.equal(results.filter((result) => result.code !== 0).length, 1, JSON.stringify(results));
});

test("OW-07 real crash during restore application leaves recoverable state", async (t) => {
  const root = temp(t);
  const data = join(root, "data");
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, "config.json"), "original");
  const file = join(root, "crash-restore.zip");
  writeFileSync(file, zip([["config.json", "restored"], ["big.bin", Buffer.alloc(20 * 1024 * 1024, 1)]]));
  const crashScript = `import { restoreBackup } from "./packages/gateway/src/backup.ts";
    restoreBackup(process.env.DATA_DIR, process.env.ARCHIVE);`;
  const running = spawnScript(data, file, crashScript);
  let tempName = "";
  for (let i = 0; i < 500; i++) {
    tempName = readdirSync(data).find((name) => name.startsWith("big.bin.restore-tmp-")) ?? "";
    if (tempName) break;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 5));
  }
  assert.ok(tempName, "the restore write was observed before the crash");
  running.proc.kill("SIGKILL");
  const result = await running.done;
  assert.notEqual(result.code, 0, JSON.stringify(result));
  assert.equal(existsSync(join(data, "restore.lock")), true);
  assert.equal(existsSync(join(data, "restore-recovery.json")), true);
});

test("OW-08 second restore after crash is refused without implicit recovery", (t) => {
  const root = temp(t);
  const data = join(root, "data");
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, "restore.lock"), JSON.stringify({ pid: 2147483647, mode: "restore", heartbeatAt: Date.now() }));
  const file = archive(root, data);
  assert.throws(() => restoreBackup(data, file), /restore.lock present|exclusive ownership/);
});

test("OW-09 explicit recovery restores original state and verifies consistency", (t) => {
  const root = temp(t);
  const data = join(root, "data");
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, "config.json"), "original");
  const lock = join(data, "restore.lock");
  writeFileSync(lock, JSON.stringify({ pid: 2147483647, mode: "restore", heartbeatAt: Date.now() - 100_000 }));
  writeFileSync(join(data, "restore-recovery.json"), JSON.stringify({ pid: 2147483647, targets: [
    { path: "config.json", original: Buffer.from("original").toString("base64") },
    { path: "big.bin", original: null },
  ] }));
  writeFileSync(join(data, "config.json"), "partial");
  writeFileSync(join(data, "big.bin"), "partial");
  const quarantine = recoverRestoreLock(data);
  assert.equal(existsSync(quarantine), true);
  assert.equal(readFileSync(join(data, "config.json"), "utf8"), "original");
  assert.equal(existsSync(join(data, "big.bin")), false);
  assert.equal(existsSync(join(data, "restore-recovery.json")), false);
  assert.equal(existsSync(lock), false);
});

test("B5.2 incomplete rollback preserves lock and requires explicit recovery", async (t) => {
  const root = temp(t);
  const data = join(root, "data");
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, "a.txt"), "original-a");
  writeFileSync(join(data, "b.txt"), "original-b");
  const file = join(root, "incomplete-restore.zip");
  writeFileSync(file, zip([["a.txt", "new-a"], ["b.txt", "new-b"]]));
  const loader = join(root, "fail-fs.mjs");
  writeFileSync(loader, `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const original = fs.writeFileSync;
    fs.writeFileSync = (path, ...args) => {
      const name = String(path);
      if (name.includes("b.txt.restore-tmp")) throw new Error("injected main write failure");
      if (name === process.env.TARGET_A) throw new Error("injected rollback failure");
      return original(path, ...args);
    };
    syncBuiltinESMExports();
  `);
  const childScript = `import { restoreBackup } from "./packages/gateway/src/backup.ts";
    restoreBackup(process.env.DATA_DIR, process.env.ARCHIVE);`;
  const proc = spawn(process.execPath, ["--import", loader, "--input-type=module", "-e", childScript], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: data, ARCHIVE: file, TARGET_A: join(data, "a.txt") },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  proc.stderr.on("data", (chunk) => { stderr += String(chunk); });
  const code = await new Promise((resolvePromise) => proc.on("close", resolvePromise));
  assert.notEqual(code, 0, stderr);
  assert.equal(existsSync(join(data, "restore.lock")), true, "incomplete recovery must retain the mutex");
  assert.equal(existsSync(join(data, "restore-recovery.json")), true, "original evidence must be retained");
  assert.throws(() => restoreBackup(data, file), /restore.lock present|exclusive ownership/);
  const lock = join(data, "restore.lock");
  const record = JSON.parse(readFileSync(lock, "utf8"));
  record.pid = 2147483647;
  record.heartbeatAt = Date.now() - 100_000;
  writeFileSync(lock, JSON.stringify(record));
  const quarantine = recoverRestoreLock(data);
  assert.equal(existsSync(quarantine), true);
  assert.equal(readFileSync(join(data, "a.txt"), "utf8"), "original-a");
  assert.equal(readFileSync(join(data, "b.txt"), "utf8"), "original-b");
  assert.equal(existsSync(join(data, "restore-recovery.json")), false);
});

function fakeOrdis(quiescent: boolean) {
  return {
    beginShutdown: () => {},
    quiesceChannelNotifications: async () => ({ quiescent, inFlight: quiescent ? 0 : 1 }),
    completeShutdown: async () => ({ quiescent, pendingWork: quiescent ? 0 : 1, unresolved: [], state: quiescent ? "STOPPED" : "STOPPING" }),
    assertHandoverSafe: () => { if (!quiescent) throw new Error("not quiescent"); },
    pendingWorkCount: () => quiescent ? 0 : 1,
  };
}
async function startTestGateway(dir: string): Promise<Gateway> {
  const gw = new Gateway({ port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "test", ordisGoverned: false, presenceGoverned: false }, dir);
  await gw.start();
  return gw;
}

test("OW-10 non-quiescent shutdown retains ownership and refuses restore", async (t) => {
  const root = temp(t);
  const data = join(root, "data");
  const gw = await startTestGateway(data);
  t.after(() => { try { gw.instances?.stop(); } catch { /* cleanup */ } });
  gw.ordis = fakeOrdis(false) as any;
  await gw.stop();
  assert.equal(existsSync(join(data, "restore.lock")), true, "ownership must remain held after incomplete drain");
  const file = join(root, "restore.zip");
  writeFileSync(file, zip([["config.json", "restored"]]));
  assert.throws(() => restoreBackup(data, file), /restore.lock present|exclusive ownership/);
});

test("OW-11 teardown still active retains ownership until teardown completes", async (t) => {
  const root = temp(t);
  const data = join(root, "data");
  const gw = await startTestGateway(data);
  t.after(() => { try { gw.instances?.stop(); } catch { /* cleanup */ } });
  gw.ordis = fakeOrdis(true) as any;
  let release;
  let markStarted;
  const started = new Promise((resolve) => { markStarted = resolve; });
  gw.plugins.teardownAll = () => {
    markStarted();
    return new Promise((resolve) => { release = resolve; });
  };
  const stopping = gw.stop();
  await started;
  assert.equal(existsSync(join(data, "restore.lock")), true, "teardown must hold ownership");
  release();
  await stopping;
  assert.equal(existsSync(join(data, "restore.lock")), false, "quiescent teardown must release ownership");
});

test("OW-12 retry after quiescence releases ownership and allows restore", async (t) => {
  const root = temp(t);
  const data = join(root, "data");
  const gw = await startTestGateway(data);
  t.after(() => { try { gw.instances?.stop(); } catch { /* cleanup */ } });
  gw.ordis = fakeOrdis(false) as any;
  await gw.stop();
  assert.equal(existsSync(join(data, "restore.lock")), true);
  gw.ordis = fakeOrdis(true) as any;
  await gw.stop();
  assert.equal(existsSync(join(data, "restore.lock")), false, "quiescent retry must release ownership");
  const file = join(root, "restore.zip");
  writeFileSync(file, zip([["config.json", "restored"]]));
  restoreBackup(data, file);
  assert.equal(readFileSync(join(data, "config.json"), "utf8"), "restored");
});

test("OW-13 startup failure releases ownership coherently", async (t) => {
  const root = temp(t);
  const data = join(root, "data");
  const gw = new Gateway({ port: 0, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "test", ordisGoverned: false, presenceGoverned: false }, data);
  gw.plugins.setupAll = async () => { throw new Error("startup boom"); };
  await assert.rejects(gw.start(), /startup boom/);
  assert.equal(existsSync(join(data, "restore.lock")), false, "startup failure must not leak ownership");
});

test("OW-14 presence ok:false retains the shared mutex", async (t) => {
  const root = temp(t);
  const data = join(root, "data");
  const gw = await startTestGateway(data);
  t.after(() => { try { gw.instances?.stop(); } catch { /* cleanup */ } });
  gw.ordis = fakeOrdis(true) as any;
  gw.presence = { stopQuiescent: async () => ({ ok: false, reason: "presence refused" }) } as any;
  await gw.stop();
  assert.equal(existsSync(join(data, "restore.lock")), true, "presence ok:false must retain ownership");
});

test("OW-15 presence exception retains the shared mutex", async (t) => {
  const root = temp(t);
  const data = join(root, "data");
  const gw = await startTestGateway(data);
  t.after(() => { try { gw.instances?.stop(); } catch { /* cleanup */ } });
  gw.ordis = fakeOrdis(true) as any;
  gw.presence = { stopQuiescent: async () => { throw new Error("presence boom"); } } as any;
  await gw.stop();
  assert.equal(existsSync(join(data, "restore.lock")), true, "presence exception must retain ownership");
});

test("OW-16 quiescent retry releases the shared mutex", async (t) => {
  const root = temp(t);
  const data = join(root, "data");
  const gw = await startTestGateway(data);
  t.after(() => { try { gw.instances?.stop(); } catch { /* cleanup */ } });
  gw.ordis = fakeOrdis(true) as any;
  gw.presence = { stopQuiescent: async () => ({ ok: false, reason: "first attempt failed" }) } as any;
  await gw.stop();
  assert.equal(existsSync(join(data, "restore.lock")), true);
  gw.presence = { stopQuiescent: async () => ({ ok: true }) } as any;
  await gw.stop();
  assert.equal(existsSync(join(data, "restore.lock")), false, "quiescent retry must release ownership");
});

test("OW-17 late server bind failure releases ownership", async (t) => {
  const root = temp(t);
  const data = join(root, "data");
  const blocker = createServer();
  await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
  const address = blocker.address();
  const port = typeof address === "object" && address ? address.port : 0;
  t.after(() => new Promise<void>((resolve) => blocker.close(() => resolve())));
  const gw = new Gateway({ port, host: "127.0.0.1", plugins: [], tls: "off", overlay: "off", token: "test", ordisGoverned: false, presenceGoverned: false }, data);
  const events: string[] = [];
  gw.plugins.register({ name: "late-probe", setup: () => { events.push("setup"); }, teardown: () => { events.push("teardown"); } });
  await assert.rejects(gw.start(), /EADDRINUSE|listen|address/i);
  assert.deepEqual(events, ["setup", "teardown"], "startup failure must tear down initialized components");
  assert.equal(existsSync(join(data, "restore.lock")), false, "late bind failure must release ownership");
});

test("B7.1 device journal close failure disables the writer", (t) => {
  const root = temp(t);
  const data = join(root, "data");
  mkdirSync(data, { recursive: true });
  const seam = new DeviceEffectDurabilitySeam({
    storeFile: join(data, "effects.json"), journalStateDir: join(data, "journal"),
    semanticsOf: () => "write", audit: () => {}, deliverIntervention: () => {},
  });
  const input = { callerDeviceId: "caller", targetDeviceId: "target", method: "exec", capability: "exec", paramsHash: "hash" };
  seam.gate(input);
  const original = MissionJournal.prototype.close;
  MissionJournal.prototype.close = () => { throw new Error("close boom"); };
  try {
    seam.close();
    assert.equal(seam.closeFailed, true, "close failure must be recorded");
    const result = seam.gate(input);
    assert.equal(result.ok, false, "a failed close must disable subsequent writes");
  } finally { MissionJournal.prototype.close = original; }
});
