// F-001 Tranche F — F-S04 durable pairing + revocation (F-CE-16).
//
// REAL primitives ONLY: the REAL PairingStore over the REAL atomicWrite
// persistence (jsonfile.ts — tmp + fsync + rename). The persistence
// failures below are REAL filesystem states — NO doubles are used: the
// target store file is replaced by a DIRECTORY so the atomic rename
// onto it GENUINELY fails (rename onto a directory is refused by the
// platform — EPERM on Windows, EISDIR/ENOTDIR on POSIX; atomicWrite
// propagates the failure after its bounded rename retries). This is a
// development-phase witness (real_platform_validation: NOT_PERFORMED).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, existsSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PairingStore } from "@o-harness/core";

const tmps: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "oh-f001-hardening-")); tmps.push(d); return d; };
after(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });

/** REAL persistence-failure injection (NO doubles — DISCLOSED): the
 *  devices.json store file is replaced by a DIRECTORY so the atomic
 *  rename onto it genuinely fails. The ORIGINAL content is kept so the
 *  natural post-failure state (a failed rename NEVER touched the target
 *  file) can be restored faithfully. */
function withBrokenDevicesWrite(dir: string, fn: () => void): void {
  const p = join(dir, "pairing", "devices.json");
  const hadFile = existsSync(p) && statSync(p).isFile();
  const backup = hadFile ? readFileSync(p, "utf-8") : undefined;
  rmSync(p, { recursive: true, force: true });
  mkdirSync(p);
  try {
    fn();
  } finally {
    rmSync(p, { recursive: true, force: true });
    if (backup !== undefined) writeFileSync(p, backup, "utf-8");
  }
}

const WRITE_FAILURE = /EPERM|EISDIR|ENOTDIR|EACCES/;

test("F-CE-16: a redemption persistence failure produces NO false attestation of pairing (F-S04)", () => {
  const dir = tmp();
  const store = new PairingStore(dir);
  const code = store.createCode({ kind: "remote", scopes: ["read", "write"] });
  withBrokenDevicesWrite(dir, () => {
    // The redemption GENUINELY fails (the persistence failure propagates).
    assert.throws(() => store.redeem(code.code, "phone-a"), WRITE_FAILURE);
    // NO device materialized in memory (the rollback left NO trace):
    assert.equal(store.list().length, 0);
  });
  // NO device on disk either: a fresh instance loads the SAME absence —
  // NO false pairing attestation survives a restart.
  const reopened = new PairingStore(dir);
  assert.equal(reopened.list().length, 0);
});

test("F-S04: an interrupted redemption produces NO double usable materialization (F-CE-16)", () => {
  const dir = tmp();
  const store = new PairingStore(dir);
  const code = store.createCode({ kind: "remote", scopes: ["read"] });
  withBrokenDevicesWrite(dir, () => {
    assert.throws(() => store.redeem(code.code, "d1"), WRITE_FAILURE);
    // The interrupted state on disk: the code consumption IS persisted
    // (codes-first ordering) while NO device record exists.
    const codesOnDisk = JSON.parse(readFileSync(join(dir, "pairing", "codes.json"), "utf-8")) as Array<{ code: string; usedBy?: string }>;
    assert.ok(codesOnDisk.some((c) => c.code === code.code && c.usedBy), "the interrupted redemption consumed the code durably");
  });
  // A restart (a fresh instance over the SAME dir) can NEVER re-redeem
  // the interrupted code: NO second usable materialization, ever.
  const reopened = new PairingStore(dir);
  assert.throws(() => reopened.redeem(code.code, "d2"), /already used/);
  assert.equal(reopened.list().length, 0);
  // A FRESH code re-issues the pairing (conservative loss, re-triable):
  // exactly ONE device materializes.
  const code2 = reopened.createCode({ kind: "remote", scopes: ["read"] });
  const r = reopened.redeem(code2.code, "d3");
  assert.ok(r.device.id && r.secret);
  assert.equal(reopened.list().length, 1);
});

test("F-CE-16: a revocation persistence failure produces NO false attestation of durable revocation (F-S04)", () => {
  const dir = tmp();
  const store = new PairingStore(dir);
  const code = store.createCode({ kind: "remote", scopes: ["read", "write"] });
  const { device, secret } = store.redeem(code.code, "phone");
  withBrokenDevicesWrite(dir, () => {
    assert.throws(() => store.revoke(device.id), WRITE_FAILURE);
    // NO false attestation in memory: the mutation rolled back — the
    // device is honestly reported as NOT revoked (a revocation that
    // could NOT be persisted is NEVER presented as durable).
    assert.equal(store.get(device.id)?.revokedAt, undefined);
    assert.ok(store.get(device.id)?.secretHash, "the secret material survives the failed revocation (rollback)");
  });
  // A restart sees the SAME truth: NOT revoked (the durable record was
  // never changed — the failed rename NEVER touched the target file).
  const reopened = new PairingStore(dir);
  assert.equal(reopened.get(device.id)?.revokedAt, undefined);
  assert.ok(reopened.auth(secret), "the old secret still authenticates — NO false durable revocation");
  // The revocation RETRIED succeeds: terminal + durable.
  reopened.revoke(device.id);
  const reopened2 = new PairingStore(dir);
  const rec = reopened2.get(device.id);
  assert.ok(rec?.revokedAt, "revokedAt is durably represented");
  assert.equal(rec?.secretHash, undefined, "the secret material is deleted on revocation");
  assert.ok(!reopened2.auth(secret), "a revoked device is NEVER re-verified through the old secret");
});

test("F-06: the lifecycle states are durably represented (issued / paired / revoked — terminal)", () => {
  const dir = tmp();
  const store = new PairingStore(dir);
  // pairing_code_issued: the one-time code is durable (TTL + bounded
  // attempts ride the EXISTING record).
  const code = store.createCode({ kind: "remote", scopes: ["read"], ttlMinutes: 10 });
  const reopened1 = new PairingStore(dir);
  // the issued code SURVIVES the restart (durable issued state):
  const r1 = reopened1.redeem(code.code, "phone");
  assert.equal(r1.device.name, "phone");
  // paired: the device record is durable; the secret is ONLY a sha256
  // hash (F-N03 — the secret NEVER leaves the store).
  const raw = readFileSync(join(dir, "pairing", "devices.json"), "utf-8");
  assert.ok(raw.includes(r1.device.id));
  assert.ok(!raw.includes(r1.secret), "the secret must NEVER be stored (sha256 only — F-N03)");
  const reopened2 = new PairingStore(dir);
  assert.ok(reopened2.auth(r1.secret), "paired survives the restart");
  // revoked: TERMINAL + durable (revokedAt + secret deletion).
  reopened2.revoke(r1.device.id);
  const reopened3 = new PairingStore(dir);
  const rec = reopened3.get(r1.device.id);
  assert.ok(rec?.revokedAt, "revokedAt must be durably represented");
  assert.equal(rec?.secretHash, undefined, "the secret material must be deleted on revocation");
  assert.ok(!reopened3.auth(r1.secret), "a revoked device is NEVER re-verified through the old secret");
  // the revocation is TERMINAL: re-revoking stays consistent.
  reopened3.revoke(r1.device.id);
  const reopened4 = new PairingStore(dir);
  assert.ok(reopened4.get(r1.device.id)?.revokedAt);
  assert.equal(reopened4.list().length, 1);
});

test("F-01: the pairing code discipline is durable (one-time use survives a restart)", () => {
  const dir = tmp();
  const store = new PairingStore(dir);
  const code = store.createCode({ kind: "remote", scopes: ["read"], ttlMinutes: 10 });
  // the failed-redemption bookkeeping is durable:
  store.noteBadCode(code.code);
  const reopened = new PairingStore(dir);
  // the code is still usable (attempts below the bound) ...
  const r = reopened.redeem(code.code, "phone");
  assert.ok(r.device.id);
  // ...and ONE-TIME: the second redemption REFUSES (usedBy durable).
  assert.throws(() => reopened.redeem(code.code, "x"), /already used/);
});

test("F-S04: a store restart is NOT a terminal identity revocation (shutdown/disconnect ≠ revoke — distinct semantics)", () => {
  const dir = tmp();
  const store = new PairingStore(dir);
  const code = store.createCode({ kind: "remote", scopes: ["read", "write"] });
  const { device, secret } = store.redeem(code.code, "phone");
  // Closing the store (the persistence layer "disconnects") NEVER
  // revokes: a fresh instance over the SAME dir keeps the identity,
  // the secret AND the host-assigned scopes.
  const reopened = new PairingStore(dir);
  assert.equal(reopened.get(device.id)?.revokedAt, undefined);
  assert.ok(reopened.auth(secret));
  assert.deepEqual(reopened.get(device.id)?.scopes, ["read", "write"]);
});
