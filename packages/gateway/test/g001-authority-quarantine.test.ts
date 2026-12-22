import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { restoreBackup, zip } from "../src/backup.ts";

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), "g001-authority-quarantine-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("archived authorities are quarantined until explicit reconciliation", (t) => {
  const root = temp(t);
  const data = join(root, "data");
  const file = join(root, "authority.zip");
  const entries = [
    ["grants/grants.json", JSON.stringify([{ deviceId: "dev", tool: "exec", createdAt: 1 }, { deviceId: "dev2", tool: "write", createdAt: 1 }])],
    ["grants/revocations.json", JSON.stringify({ version: 1, revocations: [{ deviceId: "dev", tool: "exec", revokedAt: 2, revokedBy: "tester" }] })],
    ["pairing/devices.json", JSON.stringify([{ id: "dev", name: "dev", kind: "remote", scopes: ["read"], secretHash: "a".repeat(64), pairedAt: 1 }])],
    ["pairing/codes.json", JSON.stringify([{ code: "123456", usedBy: "dev", attempts: 1 }])],
    ["ordis-channel-identity-bindings.json", JSON.stringify({ version: 1, bindings: [{ channelId: "chan", state: "active" }], revocations: {} })],
    ["channel-pairings/ordis-pairings.json", JSON.stringify({ version: 1, pairings: [{ key: { canonical: "chan" } }] })],
    ["auth/auth.json", JSON.stringify({ token: "archived-secret" })],
    ["sessions/session.json", JSON.stringify({ id: "session-1" })],
    ["memory/memory.json", JSON.stringify([{ id: "memory-1" }])],
  ];
  writeFileSync(file, zip(entries));

  const dry = restoreBackup(data, file, { dryRun: true });
  assert.ok(dry.quarantinedAuthorities.length >= 5);
  assert.equal(existsSync(join(data, "grants/grants.json")), false, "dry-run must not write");
  assert.throws(() => restoreBackup(data, file), /authority reconciliation required/);

  const result = restoreBackup(data, file, {
    reconcileAuthorities: () => ({ reconciled: true, evidence: "isolated authority review" }),
  });
  assert.equal(result.authorityReconciliation.reconciled, true);
  assert.deepEqual(JSON.parse(readFileSync(join(data, "grants/grants.json"), "utf8")), []);
  assert.deepEqual(JSON.parse(readFileSync(join(data, "pairing/devices.json"), "utf8")), []);
  assert.deepEqual(JSON.parse(readFileSync(join(data, "pairing/codes.json"), "utf8")), []);
  assert.deepEqual(JSON.parse(readFileSync(join(data, "ordis-channel-identity-bindings.json"), "utf8")).bindings, []);
  assert.deepEqual(JSON.parse(readFileSync(join(data, "channel-pairings/ordis-pairings.json"), "utf8")).pairings, []);
  assert.equal(existsSync(join(data, "auth/auth.json")), false);
  assert.equal(existsSync(join(data, "restore-quarantine/grants.json")), true);
  assert.equal(existsSync(join(data, "restore-quarantine/pairing-devices.json")), true);
  assert.equal(existsSync(join(data, "restore-quarantine/channel-bindings.json")), true);
  assert.equal(existsSync(join(data, "grants/revocations.json")), true, "revocation markers are preserved");
  assert.equal(existsSync(join(data, "sessions/session.json")), true, "sessions restore independently");
  assert.equal(existsSync(join(data, "memory/memory.json")), true, "memory restores independently");
});

test("current but incomplete stores quarantine archived-only identities", (t) => {
  const root = temp(t);
  const data = join(root, "data");
  const device = (id) => ({ id, name: id, kind: "remote", scopes: ["read"], secretHash: "a".repeat(64), pairedAt: 1 });
  const put = (name, value) => {
    const file = join(data, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
  };
  put("pairing/devices.json", [device("dev-current")]);
  put("pairing/codes.json", []);
  put("grants/grants.json", []);
  put("ordis-channel-identity-bindings.json", { version: 1, bindings: [{ channelId: "chan-current", state: "active" }], revocations: {} });
  put("channel-pairings/ordis-pairings.json", { version: 1, pairings: [{ key: { canonical: "chan-current" } }] });
  const file = join(root, "incomplete.zip");
  writeFileSync(file, zip([
    ["grants/grants.json", JSON.stringify([{ deviceId: "dev-archived", tool: "exec", createdAt: 1 }])],
    ["pairing/devices.json", JSON.stringify([device("dev-archived"), device("dev-current")])],
    ["pairing/codes.json", JSON.stringify([{ code: "999999", usedBy: "dev-archived", attempts: 1 }])],
    ["ordis-channel-identity-bindings.json", JSON.stringify({ version: 1, bindings: [{ channelId: "chan-archived", state: "active" }, { channelId: "chan-current", state: "active" }], revocations: {} })],
    ["channel-pairings/ordis-pairings.json", JSON.stringify({ version: 1, pairings: [{ key: { canonical: "chan-archived" } }, { key: { canonical: "chan-current" } }] })],
  ]));
  const dry = restoreBackup(data, file, { dryRun: true });
  assert.ok(dry.quarantinedAuthorities.some((entry) => String(entry).includes("dev-archived")));
  assert.throws(() => restoreBackup(data, file), /authority reconciliation required/);
  restoreBackup(data, file, { reconcileAuthorities: () => ({ reconciled: true, evidence: "identity review" }) });
  assert.deepEqual(JSON.parse(readFileSync(join(data, "pairing/devices.json"), "utf8")).map((d) => d.id), ["dev-current"]);
  assert.deepEqual(JSON.parse(readFileSync(join(data, "ordis-channel-identity-bindings.json"), "utf8")).bindings.map((b) => b.channelId), ["chan-current"]);
  assert.deepEqual(JSON.parse(readFileSync(join(data, "channel-pairings/ordis-pairings.json"), "utf8")).pairings.map((p) => p.key.canonical), ["chan-current"]);
  assert.deepEqual(JSON.parse(readFileSync(join(data, "grants/grants.json"), "utf8")), []);
  for (const name of ["grants.json", "pairing-devices.json", "channel-bindings.json", "channel-pairings.json"]) {
    assert.equal(existsSync(join(data, "restore-quarantine", name)), true, name + " quarantine missing");
  }
});
