/**
 * G001-P19-R11 (finding BC14, P1): DATA-DIR OWNERSHIP IS EXCLUSIVE ACROSS
 * DISTINCT PROCESSES.
 *
 * WHAT BC14 ASKS FOR: the fresh-read + stale-version write protection is
 * accepted, BUT it must be DEMONSTRATED that the dataDir OWNER is exclusive
 * ACROSS DISTINCT PROCESSES — the synchronous read-verify-write sequence
 * protects a SINGLE process, NOT exclusivity between independent processes.
 * This witness proves the process-level ownership exclusivity by REUSING
 * the ownership guarantees ALREADY EXISTING in packages/gateway/src/
 * instances.ts (NO fork, NO modification):
 *   - acquireSharedRestoreLock(dataDir, mode): THROWS "restore.lock present;
 *     exclusive ownership required" when the lock is present;
 *   - assertNoRestoreLock(dataDir): THROWS "gateway start refused until
 *     explicit restore recovery" (the gateway start() gate);
 *   - touchSharedRestoreLock / releaseSharedRestoreLock: NEVER steal (nor
 *     refresh) another owner's lock — the record's pid must be process.pid;
 *   - recoverRestoreLock(dataDir): EXPLICIT operator recovery — quarantines
 *     the stale lock as "<lock>.reclaimed-<pid>-<rand>" (evidence PRESERVED,
 *     never a silent reclaim);
 *   - InstanceRegistry: per-instance registration + heartbeat over the SAME
 *     dataDir (the gateway start() composition: assertNoRestoreLock THEN
 *     new InstanceRegistry(...).start()).
 *
 * PROOFS (each mutation-sensitive — the witness fails if the corresponding
 * exclusivity discipline is removed):
 *   W1 — REAL SECOND OS PROCESS: a child `node` process spawned with
 *     child_process CANNOT acquire a dataDir already owned by the parent
 *     (all THREE ownership primitives refuse with the EXACT messages), and
 *     the lock record STILL names the parent's pid (the second process
 *     neither stole nor rewrote it). POSITIVE CONTROL (non-vacuity): after
 *     the owner releases, a NEW process CAN acquire (the gate is ownership-
 *     based, NOT a permanent ban) — and the new owner's lock names ITSELF.
 *   W2 — CRASH + NEVER-STEAL + EXPLICIT RECOVERY: a child process acquires
 *     the lock and is SIGKILLed (a REAL crash leaving the lock behind). The
 *     parent: assertNoRestoreLock REFUSES; acquireSharedRestoreLock REFUSES;
 *     releaseSharedRestoreLock does NOT remove the dead owner's lock (NEVER
 *     steal); touchSharedRestoreLock does NOT refresh it; recoverRestoreLock
 *     QUARANTINES it (".reclaimed-<parentPid>-<rand>", the original record
 *     evidence PRESERVED); afterwards ownership is acquirable again. A
 *     recovery with NO lock present is refused ("no restore lock present").
 *   W3 — P19 REGISTRY DATADIR TIE-IN: the P19 registry dataDir
 *     (registryDataDir) DEFAULTS to the Gateway dataDir (gateway.ts), and
 *     the P19 registry store file is <registryDataDir>/p19/persona-
 *     associations.json. The P19 store does NO ownership check of its own
 *     (HONEST documentation, verified here: a second process CAN read the
 *     store); what BLOCKS a second gateway over the SAME dataDir is the
 *     dataDir ownership gate (gateway start()). The witness shows: the
 *     refused second process NEVER touches the registry (the store file is
 *     BYTE-IDENTICAL before/after), and after the owner releases, a
 *     legitimate successor CAN acquire AND write (CAS version 1 -> 2).
 *   W4 — IN-PROCESS SIMULATION (documented honestly): separate
 *     InstanceRegistry instances with DISTINCT pids over the SAME dataDir —
 *     the second registry's start() THROWS "exclusive ownership required";
 *     after the owner's stop(), the second (distinct-pid) registry CAN
 *     start. This SIMULATES distinct processes (same lock mechanism, same
 *     dataDir); the REAL-process proofs are W1/W2.
 *
 * DETERMINISTIC + OFFLINE: temp dataDirs; NO network; NO real WhatsApp;
 * the ONLY external process is the locally spawned child `node` witness.
 * real_platform_validation: NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  RESTORE_LOCK_FILENAME,
  acquireSharedRestoreLock,
  assertNoRestoreLock,
  InstanceRegistry,
  listInstances,
  recoverRestoreLock,
  releaseSharedRestoreLock,
  restoreLockPath,
  touchSharedRestoreLock,
} from "../../packages/gateway/src/instances.ts";
import { P19PersonaAssociationStore } from "../../packages/gateway/src/p19-persona-registry.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const INSTANCES_TS = resolve(HERE, "../../packages/gateway/src/instances.ts");
const P19_REGISTRY_TS = resolve(HERE, "../../packages/gateway/src/p19-persona-registry.ts");

// The EXACT refusal messages of the EXISTING ownership primitives
// (packages/gateway/src/instances.ts — reused verbatim, never forked).
const ACQUIRE_REFUSAL = "restore.lock present; exclusive ownership required";
const ASSERT_REFUSAL = "restore.lock present; gateway start refused until explicit restore recovery";

/**
 * The child witness source (written to a temp script, spawned as a REAL
 * second OS process). Modes:
 *   refuse  <dataDir>              — attempt ALL THREE ownership primitives
 *                                   over the SAME dataDir; report each
 *                                   outcome + the lock record as seen by the
 *                                   child.
 *   crash   <dataDir> <pidFile>    — acquire the lock, record its own pid,
 *                                   then SIGKILL itself (a REAL crash: the
 *                                   lock is left behind).
 *   takeover <dataDir> <expected>  — acquire the lock (throws if still
 *                                   owned => reported as acquired:false);
 *                                   when <expected> is a number, ALSO write
 *                                   the P19 registry via the store CAS
 *                                   (applyIfVersion), then release ITS OWN
 *                                   lock.
 *   inspect <dataDir>              — construct the P19 store over the SAME
 *                                   dataDir and report its load state /
 *                                   version (HONEST documentation: the P19
 *                                   store itself carries NO ownership check;
 *                                   the exclusivity lives at the dataDir
 *                                   ownership gate).
 */
function childScriptSource(): string {
  return `// R11 (BC14) child witness — spawned as a REAL second OS process.
import { readFileSync, writeFileSync } from "node:fs";

const INSTANCES_TS = ${JSON.stringify(INSTANCES_TS)};
const P19_REGISTRY_TS = ${JSON.stringify(P19_REGISTRY_TS)};

const instances = await import(INSTANCES_TS);
const mode = process.argv[2];
const dataDir = process.argv[3];

function emit(obj) { process.stdout.write(JSON.stringify(obj)); }
function messageOf(err) { return String(err && err.message ? err.message : err); }

if (mode === "refuse") {
  const result = { childPid: process.pid, acquire: null, assertGate: null, registry: null, lockRecord: null };
  try { instances.acquireSharedRestoreLock(dataDir, "gateway"); result.acquire = "ACQUIRED"; }
  catch (err) { result.acquire = messageOf(err); }
  try { instances.assertNoRestoreLock(dataDir); result.assertGate = "PASSED"; }
  catch (err) { result.assertGate = messageOf(err); }
  try {
    const registry = new instances.InstanceRegistry(dataDir, { pid: process.pid + 424242, port: 0, host: "127.0.0.1", mode: "gateway" });
    registry.start();
    result.registry = "STARTED";
  } catch (err) { result.registry = messageOf(err); }
  try { result.lockRecord = JSON.parse(readFileSync(instances.restoreLockPath(dataDir), "utf8")); }
  catch { result.lockRecord = null; }
  emit(result);
} else if (mode === "crash") {
  const pidFile = process.argv[4];
  instances.acquireSharedRestoreLock(dataDir, "gateway");
  writeFileSync(pidFile, String(process.pid));
  process.kill(process.pid, "SIGKILL");
} else if (mode === "takeover") {
  const expectedVersionArg = process.argv[4];
  const result = { childPid: process.pid, acquired: false, recordPid: null, recordMode: null, p19: null, error: null };
  let lockFile;
  try { lockFile = instances.acquireSharedRestoreLock(dataDir, "gateway"); }
  catch (err) { result.error = messageOf(err); emit(result); process.exit(0); }
  result.acquired = true;
  const record = JSON.parse(readFileSync(lockFile, "utf8"));
  result.recordPid = record.pid;
  result.recordMode = record.mode;
  if (expectedVersionArg !== "-") {
    const p19 = await import(P19_REGISTRY_TS);
    const store = new p19.P19PersonaAssociationStore({ dataDir });
    const outcome = store.applyIfVersion(Number(expectedVersionArg), [], "r11-successor");
    result.p19 = { applied: outcome.applied, version: outcome.document ? outcome.document.version : null, code: outcome.code ?? null };
  }
  instances.releaseSharedRestoreLock(dataDir);
  emit(result);
} else if (mode === "inspect") {
  const p19 = await import(P19_REGISTRY_TS);
  const store = new p19.P19PersonaAssociationStore({ dataDir });
  const doc = store.read();
  emit({ childPid: process.pid, loadState: store.loadState(), version: doc.version, updatedBy: doc.updatedBy });
} else {
  emit({ error: "unknown mode" });
  process.exitCode = 2;
}
`;
}

function writeChildScript(scratchDir: string): string {
  const scriptPath = join(scratchDir, "r11-child.mjs");
  writeFileSync(scriptPath, childScriptSource(), { mode: 0o600 });
  return scriptPath;
}

const CHILD_FLAGS = ["--experimental-strip-types", "--no-warnings"];

function runChild(scriptPath: string, args: readonly string[], timeoutMs = 90_000) {
  const res = spawnSync(process.execPath, [...CHILD_FLAGS, scriptPath, ...args], {
    encoding: "utf8",
    timeout: timeoutMs,
  });
  assert.equal(res.error, undefined, "child spawn failed: " + String(res.error));
  assert.equal(res.status, 0, `child exited status=${String(res.status)} signal=${String(res.signal)} stderr=${String(res.stderr)}`);
  return res;
}

function childJson(scriptPath: string, args: readonly string[]): Record<string, unknown> {
  const res = runChild(scriptPath, args);
  const parsed = JSON.parse(res.stdout);
  assert.ok(parsed && typeof parsed === "object", "child produced no JSON object: " + String(res.stdout));
  return parsed as Record<string, unknown>;
}

function freshDirs(prefix: string): { root: string; dataDir: string; scratch: string } {
  const root = mkdtempSync(join(tmpdir(), prefix + "-"));
  const dataDir = join(root, "data");
  const scratch = mkdtempSync(join(tmpdir(), prefix + "-scratch-"));
  return { root, dataDir, scratch };
}

function cleanupDirs(dirs: { root: string; scratch: string }): void {
  rmSync(dirs.root, { recursive: true, force: true });
  rmSync(dirs.scratch, { recursive: true, force: true });
}

// ============================================================================
// W1 — REAL second OS process: exclusivity + handover positive control
// ============================================================================

test("R11-W1: a REAL second OS process CANNOT acquire a dataDir already owned (acquireSharedRestoreLock / assertNoRestoreLock / InstanceRegistry.start ALL refuse with the EXACT messages; the lock record STILL names the owner's pid) — and after the owner releases, a NEW process CAN acquire (ownership-based gate, NOT a permanent ban)", () => {
  const dirs = freshDirs("oi-p19-r11-w1");
  try {
    const script = writeChildScript(dirs.scratch);

    // The FIRST process (this test process) acquires the dataDir ownership.
    const lockFile = acquireSharedRestoreLock(dirs.dataDir, "gateway");
    const record = JSON.parse(readFileSync(lockFile, "utf8"));
    assert.equal(record.pid, process.pid, "the owner lock must name the acquiring process");
    assert.equal(record.mode, "gateway");

    // The SECOND process (a REAL child node) is refused by ALL THREE
    // ownership primitives over the SAME dataDir.
    const refused = childJson(script, ["refuse", dirs.dataDir]);
    assert.equal(refused.acquire, ACQUIRE_REFUSAL, "acquireSharedRestoreLock in the second process must refuse");
    assert.equal(refused.assertGate, ASSERT_REFUSAL, "assertNoRestoreLock in the second process must refuse (the gateway start gate)");
    assert.equal(refused.registry, ACQUIRE_REFUSAL, "InstanceRegistry.start() in the second process must refuse (it acquires the SAME lock)");
    const seenRecord = refused.lockRecord as Record<string, unknown> | null;
    assert.ok(seenRecord, "the lock record must remain visible to the second process");
    assert.equal(seenRecord.pid, process.pid, "the second process must NOT steal or rewrite the owner's lock record");
    assert.equal(seenRecord.mode, "gateway");

    // POSITIVE CONTROL (non-vacuity): the owner releases => a NEW process
    // CAN acquire (the gate is ownership-based, NOT a permanent ban).
    releaseSharedRestoreLock(dirs.dataDir);
    assert.equal(existsSync(lockFile), false, "the owner's own release removes the lock");
    const takeover = childJson(script, ["takeover", dirs.dataDir, "-"]);
    assert.equal(takeover.acquired, true, "after the owner releases, a NEW process must be able to acquire: " + String(takeover.error));
    assert.equal(takeover.recordPid, takeover.childPid, "the new owner's lock record names the new process itself");
    assert.equal(takeover.recordMode, "gateway");
    assert.equal(existsSync(lockFile), false, "the second process released ITS OWN lock");
  } finally {
    cleanupDirs(dirs);
  }
});

// ============================================================================
// W2 — CRASH: never steal + explicit operator recovery quarantines
// ============================================================================

test("R11-W2: a REAL crashed process (SIGKILL after acquiring) leaves the lock behind — assertNoRestoreLock REFUSES, acquireSharedRestoreLock REFUSES, release/touch NEVER steal the dead owner's lock, recoverRestoreLock QUARANTINES it (evidence PRESERVED) and ownership becomes acquirable again; recovery with NO lock present is refused", () => {
  const dirs = freshDirs("oi-p19-r11-w2");
  try {
    const script = writeChildScript(dirs.scratch);
    const pidFile = join(dirs.scratch, "crashed-pid.txt");

    // A REAL second OS process acquires the lock, then SIGKILLs itself.
    const crashRes = spawnSync(process.execPath, [...CHILD_FLAGS, script, "crash", dirs.dataDir, pidFile], {
      encoding: "utf8",
      timeout: 90_000,
    });
    assert.equal(crashRes.error, undefined, "crash child spawn failed: " + String(crashRes.error));
    assert.equal(crashRes.signal, "SIGKILL", "the crash child must die by SIGKILL");
    assert.equal(crashRes.status, null);
    const crashedPid = Number(readFileSync(pidFile, "utf8"));
    assert.ok(Number.isInteger(crashedPid) && crashedPid > 0, "the crash child must record its own pid");

    // The lock is left behind by the REAL crash, naming the DEAD owner.
    const lockFile = restoreLockPath(dirs.dataDir);
    assert.ok(existsSync(lockFile), "a SIGKILLed owner leaves the restore lock behind");
    const record = JSON.parse(readFileSync(lockFile, "utf8"));
    assert.equal(record.pid, crashedPid);
    assert.equal(record.mode, "gateway");

    // This process (a DISTINCT owner) is refused by the start gate + acquire.
    assert.throws(() => assertNoRestoreLock(dirs.dataDir), /gateway start refused until explicit restore recovery/, "assertNoRestoreLock must refuse while the dead owner's lock is present");
    assert.throws(() => acquireSharedRestoreLock(dirs.dataDir, "gateway"), /exclusive ownership required/, "acquireSharedRestoreLock must refuse while the dead owner's lock is present");

    // NEVER STEAL: a non-owner release does NOT remove the lock (even of a
    // DEAD owner); a non-owner touch does NOT refresh it.
    const heartbeatBefore = record.heartbeatAt;
    releaseSharedRestoreLock(dirs.dataDir);
    assert.ok(existsSync(lockFile), "releaseSharedRestoreLock must NEVER remove another owner's lock");
    touchSharedRestoreLock(dirs.dataDir);
    const afterTouch = JSON.parse(readFileSync(lockFile, "utf8"));
    assert.equal(afterTouch.pid, crashedPid, "touchSharedRestoreLock must NEVER take over another owner's lock record");
    assert.equal(afterTouch.heartbeatAt, heartbeatBefore, "touchSharedRestoreLock must NEVER refresh another owner's heartbeat");

    // EXPLICIT operator recovery: the stale lock is QUARANTINED (never
    // silently reclaimed) — the evidence (the dead owner's record) is
    // PRESERVED inside the quarantine file.
    const quarantine = recoverRestoreLock(dirs.dataDir);
    assert.equal(existsSync(lockFile), false, "recoverRestoreLock must move the lock away");
    assert.ok(existsSync(quarantine), "the quarantine file must exist");
    assert.match(basename(quarantine), new RegExp("^" + RESTORE_LOCK_FILENAME + "\\.reclaimed-" + process.pid + "-[a-z0-9]+$"), "the quarantine name must follow .reclaimed-<pid>-<rand>");
    const quarantined = JSON.parse(readFileSync(quarantine, "utf8"));
    assert.equal(quarantined.pid, crashedPid, "the quarantined lock must PRESERVE the dead owner's record");

    // After explicit recovery, ownership is acquirable again by THIS process.
    const reacquired = acquireSharedRestoreLock(dirs.dataDir, "gateway");
    const rec2 = JSON.parse(readFileSync(reacquired, "utf8"));
    assert.equal(rec2.pid, process.pid);
    releaseSharedRestoreLock(dirs.dataDir);
    assert.equal(existsSync(lockFile), false);

    // CONTROL: recovery with NO lock present is refused.
    assert.throws(() => recoverRestoreLock(dirs.dataDir), /no restore lock present/);
  } finally {
    cleanupDirs(dirs);
  }
});

// ============================================================================
// W3 — P19 registry dataDir tie-in (registryDataDir defaults to the Gateway
// dataDir; the store file is <registryDataDir>/p19/persona-associations.json)
// ============================================================================

test("R11-W3: the P19 registry dataDir is protected by the SAME ownership gate — a REFUSED second process NEVER touches <registryDataDir>/p19/persona-associations.json (BYTE-IDENTICAL), the P19 store itself carries NO ownership check (honest documentation: it READS fine), and after the owner releases a legitimate successor CAN acquire AND write via the CAS (version 1 -> 2)", () => {
  const dirs = freshDirs("oi-p19-r11-w3");
  try {
    const script = writeChildScript(dirs.scratch);

    // The owner materializes the P19 registry document (the SAME dataDir the
    // gateway owns via the restore lock — registryDataDir DEFAULTS to it).
    const store = new P19PersonaAssociationStore({ dataDir: dirs.dataDir, now: () => 1_700_000_000_000 });
    const first = store.applyIfVersion(0, [], "r11-owner");
    assert.equal(first.applied, true);
    assert.equal(first.document?.version, 1);
    const storeFile = join(dirs.dataDir, "p19", "persona-associations.json");
    assert.ok(existsSync(storeFile), "the P19 store file must live under <registryDataDir>/p19/");
    const bytesBefore = readFileSync(storeFile);

    // The owner holds the dataDir via the gateway ownership gate.
    const lockFile = acquireSharedRestoreLock(dirs.dataDir, "gateway");

    // HONEST DOCUMENTATION: the P19 store does NO ownership check of its
    // own — a second process CAN construct it and READ the registry (the
    // exclusivity that matters is at the GATE: a second GATEWAY cannot
    // start over the same dataDir, hence cannot run the governed writer).
    const inspected = childJson(script, ["inspect", dirs.dataDir]);
    assert.equal(inspected.loadState, "ok");
    assert.equal(inspected.version, 1);

    // The SECOND process is refused at the ownership gate (the gateway
    // start() sequence: assertNoRestoreLock THEN InstanceRegistry.start()).
    const refused = childJson(script, ["refuse", dirs.dataDir]);
    assert.equal(refused.acquire, ACQUIRE_REFUSAL);
    assert.equal(refused.assertGate, ASSERT_REFUSAL);
    assert.equal(refused.registry, ACQUIRE_REFUSAL);

    // The refused second process NEVER touched the registry: BYTE-IDENTICAL.
    assert.deepEqual(readFileSync(storeFile), bytesBefore, "the refused second process must NEVER modify the P19 registry");

    // Owner releases => a legitimate successor CAN acquire AND write (CAS).
    releaseSharedRestoreLock(dirs.dataDir);
    const successor = childJson(script, ["takeover", dirs.dataDir, "1"]);
    assert.equal(successor.acquired, true, "the successor must be able to acquire after the owner released: " + String(successor.error));
    const p19 = successor.p19 as { applied: boolean; version: number | null; code: string | null } | null;
    assert.ok(p19, "the successor must report the P19 CAS outcome");
    assert.equal(p19.applied, true);
    assert.equal(p19.version, 2);
    const doc = JSON.parse(readFileSync(storeFile, "utf8"));
    assert.equal(doc.version, 2, "the persisted registry must reflect the successor's write");
    assert.equal(doc.updatedBy, "r11-successor");
    assert.equal(existsSync(lockFile), false, "the successor released its OWN lock");
  } finally {
    cleanupDirs(dirs);
  }
});

// ============================================================================
// W4 — InstanceRegistry exclusivity over the SAME dataDir with DISTINCT pids
// (documented IN-PROCESS SIMULATION of distinct processes; the REAL-process
// proofs are W1/W2 — same lock mechanism, same dataDir, distinct pids)
// ============================================================================

test("R11-W4: InstanceRegistry over the SAME dataDir — a SECOND registry with a DISTINCT pid is refused by start() ('exclusive ownership required'), the owner is the only listed instance, and after the owner's stop() the distinct-pid registry CAN start (simulated handover; documented as a simulation of distinct processes)", () => {
  const dirs = freshDirs("oi-p19-r11-w4");
  try {
    const registryA = new InstanceRegistry(dirs.dataDir, { pid: process.pid, port: 0, host: "127.0.0.1", mode: "gateway" });
    const siblingsA = registryA.start();
    assert.deepEqual(siblingsA, [], "no siblings on a fresh dataDir");
    const lockFile = restoreLockPath(dirs.dataDir);
    assert.ok(existsSync(lockFile), "InstanceRegistry.start() acquires the restore lock");
    const recordA = JSON.parse(readFileSync(lockFile, "utf8"));
    assert.equal(recordA.pid, process.pid);

    // A SECOND registry over the SAME dataDir with a DISTINCT pid is
    // REFUSED (this simulates a distinct process; W1/W2 prove the real one).
    const registryB = new InstanceRegistry(dirs.dataDir, { pid: process.pid + 999983, port: 0, host: "127.0.0.1", mode: "gateway" });
    assert.throws(() => registryB.start(), /exclusive ownership required/, "the second (distinct-pid) registry must be refused while the owner holds the dataDir");

    // The owner is the ONLY live instance over the dataDir.
    const live = listInstances(dirs.dataDir);
    assert.equal(live.length, 1);
    assert.equal(live[0].pid, process.pid);

    // Owner stops => the lock is released + the instance file removed.
    registryA.stop();
    assert.equal(existsSync(lockFile), false, "the owner's stop() releases the lock");
    assert.deepEqual(listInstances(dirs.dataDir), [], "the stopped owner is no longer listed");

    // Simulated handover: the distinct-pid registry CAN now start.
    registryB.start();
    const recordB = JSON.parse(readFileSync(lockFile, "utf8"));
    assert.equal(recordB.pid, process.pid, "the lock record names the owning PROCESS (the distinct-pid simulation lives in the instance identity)");
    registryB.stop();
    assert.equal(existsSync(lockFile), false);
  } finally {
    cleanupDirs(dirs);
  }
});
