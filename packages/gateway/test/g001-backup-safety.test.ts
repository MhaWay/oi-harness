import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import {
  restoreBackup, restoreBackupIsolated, validateBackupArchive, zip,
} from "../src/backup.ts";

function temp(t) {
  const root = mkdtempSync(join(tmpdir(), "g001-backup-safety-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
function put(root, name, value) {
  const file = join(root, ...name.split("/"));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value, null, 2));
  return file;
}
function archive(root, entries, name = "archive.zip") {
  const file = join(root, name);
  writeFileSync(file, zip(entries));
  return file;
}
function tree(root) {
  if (!existsSync(root)) return [];
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.isFile()) out.push([relative(root, p).split(sep).join("/"), readFileSync(p).toString("base64")]);
    }
  };
  walk(root);
  return out.sort((a, b) => a[0].localeCompare(b[0]));
}

describe("G-R07-B backup safety", () => {
  it("dry-run validates but performs no filesystem mutation", (t) => {
    const root = temp(t);
    const data = join(root, "data");
    put(data, "config.json", "original");
    const file = archive(root, [["config.json", "restored"], ["new.txt", "new"]]);
    const before = tree(data);
    const result = restoreBackup(data, file, { dryRun: true });
    assert.equal(result.dryRun, true);
    assert.equal(result.validated, true);
    assert.equal(result.restored, 2);
    assert.deepEqual(tree(data), before);
    assert.equal(existsSync(join(data, "new.txt")), false);
    assert.equal(validateBackupArchive(file).files, 2);
  });

  it("rejects traversal and CRC damage before replacing any file", (t) => {
    const root = temp(t);
    const data = join(root, "data");
    put(data, "x.txt", "original");
    const traversal = archive(root, [["x.txt", "changed"], ["../escape.txt", "bad"]], "traversal.zip");
    assert.throws(() => restoreBackup(data, traversal), /unsafe path/);
    assert.equal(readFileSync(join(data, "x.txt"), "utf8"), "original");
    assert.equal(existsSync(join(root, "escape.txt")), false);

    const damaged = zip([["x.txt", "changed"]]);
    const nameLength = damaged.readUInt16LE(26);
    damaged[30 + nameLength] ^= 0xff;
    const damagedFile = join(root, "damaged.zip");
    writeFileSync(damagedFile, damaged);
    assert.throws(() => restoreBackup(data, damagedFile), /valid ZIP|CRC|deflate/);
    assert.equal(readFileSync(join(data, "x.txt"), "utf8"), "original");
  });

  it("refuses a live instance for a real restore while dry-run stays read-only", (t) => {
    const root = temp(t);
    const data = join(root, "data");
    put(data, `instances/${process.pid}.json`, { pid: process.pid, port: 18711, heartbeatAt: Date.now() });
    put(data, "x.txt", "original");
    const file = archive(root, [["x.txt", "changed"]]);
    assert.throws(() => restoreBackup(data, file), /stopped gateway|offline/);
    assert.equal(readFileSync(join(data, "x.txt"), "utf8"), "original");
    assert.equal(restoreBackup(data, file, { dryRun: true }).dryRun, true);
    assert.equal(readFileSync(join(data, "x.txt"), "utf8"), "original");
  });

  it("does not resurrect a revoked pairing or its consumed code", (t) => {
    const root = temp(t);
    const data = join(root, "data");
    const old = { id: "dev1", name: "old", kind: "remote", scopes: ["read"], secretHash: "a".repeat(64), pairedAt: 1 };
    put(data, "pairing/devices.json", [{ ...old, revokedAt: 100 }]);
    const file = archive(root, [
      ["pairing/devices.json", JSON.stringify([old])],
      ["pairing/codes.json", JSON.stringify([{ code: "123456", usedBy: "dev1", attempts: 1 }])],
    ]);
    restoreBackup(data, file);
    const devices = JSON.parse(readFileSync(join(data, "pairing/devices.json"), "utf8"));
    assert.equal(devices[0].revokedAt >= 100, true);
    assert.equal(devices[0].secretHash, undefined);
    const codes = JSON.parse(readFileSync(join(data, "pairing/codes.json"), "utf8"));
    assert.deepEqual(codes, []);
  });

  it("keeps a revoked grant revoked across repeated restores", (t) => {
    const root = temp(t);
    const data = join(root, "data");
    put(data, "grants/grants.json", []);
    put(data, "audit/audit.jsonl", JSON.stringify({ at: 123, event: "grants.revoke", meta: { deviceId: "dev1", tool: "exec" } }) + "\n");
    const grant = [{ deviceId: "dev1", tool: "exec", createdAt: 1 }];
    const first = archive(root, [["grants/grants.json", JSON.stringify(grant)]], "first.zip");
    restoreBackup(data, first);
    assert.deepEqual(JSON.parse(readFileSync(join(data, "grants/grants.json"), "utf8")), []);
    assert.equal(existsSync(join(data, "grants/revocations.json")), true);
    const second = archive(root, [["grants/grants.json", JSON.stringify(grant)]], "second.zip");
    restoreBackup(data, second);
    assert.deepEqual(JSON.parse(readFileSync(join(data, "grants/grants.json"), "utf8")), []);
  });

  it("requires explicit reconciliation for post-snapshot external effects", (t) => {
    const root = temp(t);
    const data = join(root, "data");
    put(data, "device-effect-settlement.json", "current-effect-state");
    const file = archive(root, [["device-effect-settlement.json", "old-effect-state"]]);
    let calls = 0;
    const dry = restoreBackup(data, file, { dryRun: true, reconcileExternalEffects: () => { calls++; return { reconciled: true }; } });
    assert.equal(dry.externalEffects.status, "required");
    assert.equal(calls, 0, "dry-run must not invoke an external reconciliation callback");
    assert.equal(readFileSync(join(data, "device-effect-settlement.json"), "utf8"), "current-effect-state");
    assert.throws(() => restoreBackup(data, file), /external effects reconciliation required/);
    assert.throws(() => restoreBackup(data, file, { reconcileExternalEffects: () => true }), /external effects reconciliation required/);
    assert.equal(readFileSync(join(data, "device-effect-settlement.json"), "utf8"), "current-effect-state");
    const result = restoreBackup(data, file, { reconcileExternalEffects: () => ({ reconciled: true, evidence: "isolated drill" }) });
    assert.equal(result.externalEffects.status, "reconciled");
    assert.equal(readFileSync(join(data, "device-effect-settlement.json"), "utf8"), "old-effect-state");
  });

  it("restores into an isolated staging directory without touching the source", (t) => {
    const root = temp(t);
    const source = join(root, "source");
    const staging = join(root, "staging");
    put(source, "config.json", "current");
    const file = archive(root, [["config.json", "restored"], ["new.txt", "new"]]);
    mkdirSync(staging, { recursive: true });
    const result = restoreBackupIsolated(source, file, { stagingDir: staging });
    assert.equal(result.stagingDir, staging);
    assert.equal(readFileSync(join(source, "config.json"), "utf8"), "current");
    assert.equal(existsSync(join(source, "new.txt")), false);
    assert.equal(readFileSync(join(staging, "config.json"), "utf8"), "restored");
    assert.equal(readFileSync(join(staging, "new.txt"), "utf8"), "new");
  });

  it("classifies the external-effects presence matrix and refuses permissive overrides", (t) => {
    const root = temp(t);
    const data = join(root, "data");
    const empty = join(root, "empty");
    mkdirSync(data, { recursive: true });
    mkdirSync(empty, { recursive: true });
    const noEffects = archive(root, [["config.json", "x"]], "none.zip");
    const effects = archive(root, [["device-effect-settlement.json", "archived"]], "effects.zip");
    put(data, "device-effect-settlement.json", "current");

    assert.equal(restoreBackup(empty, noEffects, { dryRun: true }).externalEffects.status, "clear");
    assert.equal(restoreBackup(data, noEffects, { dryRun: true }).externalEffects.action, "preserve-and-reconcile");
    assert.equal(restoreBackup(empty, effects, { dryRun: true }).externalEffects.action, "quarantine-or-reconcile");
    assert.equal(restoreBackup(data, effects, { dryRun: true }).externalEffects.action, "reconcile");
    assert.throws(() => restoreBackup(data, noEffects, { allowLive: true }), /permissive restore overrides are forbidden/);

    const staging = join(root, "staging");
    mkdirSync(staging, { recursive: true });
    writeFileSync(join(staging, "occupied.txt"), "x");
    assert.throws(() => restoreBackupIsolated(data, noEffects, { stagingDir: staging }), /staging directory must be empty/);
  });

});
