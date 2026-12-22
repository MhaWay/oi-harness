import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { restoreBackup, zip } from "../src/backup.ts";
import { InstanceRegistry, assertNoRestoreLock, recoverRestoreLock } from "../src/instances.ts";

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
function child(data: string, file: string): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolvePromise) => {
    const proc = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", childScript], {
      cwd: ROOT, env: { ...process.env, DATA_DIR: data, ARCHIVE: file }, stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    proc.stderr.on("data", (chunk) => { stderr += String(chunk); });
    proc.on("exit", (code) => resolvePromise({ code, stderr }));
  });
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
    assert.throws(() => restoreBackup(data, file), /stopped gateway|offline/);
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
