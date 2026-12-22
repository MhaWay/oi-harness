// Live gateway-instance registry: each running gateway registers itself under
// dataDir/instances/<pid>.json and refreshes a heartbeat every 15s. Because the
// data dir is shared, any instance (or the CLI, offline) can discover sibling
// instances and detect stale ones — this exists to surface accidental duplicate
// gateways running against one data dir.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { atomicWrite } from "@o-harness/core";
import { dirname, join, relative, resolve, sep } from "node:path";

export interface InstanceInfo {
  pid: number;
  port: number;
  host: string;
  mode: string;
  startedAt: number;
  heartbeatAt: number;
}

const HEARTBEAT_MS = 15_000;
const STALE_MS = 90_000;
export const RESTORE_LOCK_FILENAME = "restore.lock";
export function restoreLockPath(dataDir: string): string { return join(dataDir, RESTORE_LOCK_FILENAME); }

export function acquireSharedRestoreLock(dataDir: string, mode = "gateway"): string {
  const file = restoreLockPath(dataDir);
  if (existsSync(file)) throw new Error("restore.lock present; exclusive ownership required");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const fd = openSync(file, "wx", 0o600);
  const record = { pid: process.pid, mode, startedAt: Date.now(), heartbeatAt: Date.now() };
  try { writeFileSync(fd, JSON.stringify(record)); } finally { closeSync(fd); }
  return file;
}
export function touchSharedRestoreLock(dataDir: string): void {
  const file = restoreLockPath(dataDir);
  if (!existsSync(file)) return;
  const record = JSON.parse(readFileSync(file, "utf8"));
  if (record.pid === process.pid) writeFileSync(file, JSON.stringify({ ...record, heartbeatAt: Date.now() }), { mode: 0o600 });
}
export function releaseSharedRestoreLock(dataDir: string): void {
  const file = restoreLockPath(dataDir);
  if (!existsSync(file)) return;
  try {
    const record = JSON.parse(readFileSync(file, "utf8"));
    if (record.pid === process.pid) unlinkSync(file);
  } catch { /* lock already removed or unreadable: do not steal another owner's lock */ }
}

export function assertNoRestoreLock(dataDir: string): void {
  if (existsSync(restoreLockPath(dataDir))) {
    throw new Error("restore.lock present; gateway start refused until explicit restore recovery");
  }
}

/** Explicit operator recovery for a stale restore lock after a crash. */
function recoverInterruptedRestore(dataDir: string): void {
  const file = join(dataDir, "restore-recovery.json");
  if (!existsSync(file)) return;
  let journal: any;
  try { journal = JSON.parse(readFileSync(file, "utf8")); } catch (err) {
    throw new Error("interrupted restore journal is unreadable; recovery refused: " + String((err as Error)?.message ?? err));
  }
  if (!journal || !Number.isInteger(journal.pid) || !Array.isArray(journal.targets)) {
    throw new Error("interrupted restore journal has an invalid shape; recovery refused");
  }
  const root = resolve(dataDir);
  for (const entry of [...journal.targets].reverse()) {
    if (!entry || typeof entry.path !== "string" || (entry.original !== null && typeof entry.original !== "string")) {
      throw new Error("interrupted restore journal contains an invalid target; recovery refused");
    }
    const target = resolve(root, entry.path);
    const rel = relative(root, target);
    if (!rel || rel === ".." || rel.startsWith(".." + sep) || rel.startsWith("../")) {
      throw new Error("interrupted restore journal contains an unsafe path; recovery refused");
    }
    if (entry.original === null) rmSync(target, { force: true });
    else {
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, Buffer.from(entry.original, "base64"), { mode: 0o600 });
    }
  }
  rmSync(file, { force: true });
}

export function recoverRestoreLock(dataDir: string): string {
  const file = restoreLockPath(dataDir);
  if (!existsSync(file)) throw new Error("no restore lock present");
  let record: any;
  try { record = JSON.parse(readFileSync(file, "utf8")); } catch (err) {
    throw new Error("restore lock is unreadable; recovery refused: " + String((err as Error)?.message ?? err));
  }
  if (!record || !Number.isInteger(record.pid) || record.pid <= 0 || !Number.isFinite(record.heartbeatAt)) {
    throw new Error("restore lock has an invalid shape; recovery refused");
  }
  const stale = Date.now() - record.heartbeatAt > STALE_MS;
  const hasRecoveryJournal = existsSync(join(dataDir, "restore-recovery.json"));
  const gatewayLock = record.mode === "gateway";
  if (pidAlive(record.pid) || (!stale && !gatewayLock && !hasRecoveryJournal)) {
    throw new Error("restore lock holder is live or unverifiable; recovery refused");
  }
  recoverInterruptedRestore(dataDir);
  const quarantine = `${file}.reclaimed-${process.pid}-${Math.random().toString(36).slice(2)}`;
  renameSync(file, quarantine);
  return quarantine;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: the process exists but belongs to another user (CI runs unprivileged) — alive.
    return (err as { code?: string }).code === "EPERM";
  }
}

/** Instances dir for a data dir. */
export function instancesDir(dataDir: string): string { return join(dataDir, "instances"); }

/** Live instances found under an instances *dir* (not the data dir). Stale pruned. */
export function liveInstances(instancesPath: string): InstanceInfo[] {
  const out: InstanceInfo[] = [];
  const dataDir = dirname(instancesPath);
  const lockFile = restoreLockPath(dataDir);
  if (existsSync(lockFile)) {
    let record: any;
    try { record = JSON.parse(readFileSync(lockFile, "utf8")); } catch (err) {
      throw new Error("restore lock is unreadable: " + String((err as Error)?.message ?? err));
    }
    if (!record || !Number.isInteger(record.pid) || record.pid <= 0 || !Number.isFinite(record.heartbeatAt)) {
      throw new Error("restore lock has an invalid shape");
    }
    const stale = Date.now() - record.heartbeatAt > STALE_MS;
    if (record.mode === "restore" && (pidAlive(record.pid) || !stale)) {
      out.push({ pid: record.pid, port: 0, host: "restore", mode: "restore",
        startedAt: Number.isFinite(record.startedAt) ? record.startedAt : record.heartbeatAt,
        heartbeatAt: record.heartbeatAt });
    }
  }
  let names: string[] = [];
  try { names = readdirSync(instancesPath); } catch { return out; }
  for (const n of names) {
    if (!n.endsWith(".json")) continue;
    const p = join(instancesPath, n);
    try {
      const i = JSON.parse(readFileSync(p, "utf-8")) as InstanceInfo;
      if (typeof i.pid !== "number" || typeof i.port !== "number") continue;
      const dead = !pidAlive(i.pid) || Date.now() - i.heartbeatAt > STALE_MS;
      if (dead) { try { unlinkSync(p); } catch { /* raced */ } continue; }
      out.push(i);
    } catch { try { unlinkSync(p); } catch { /* raced */ } }
  }
  return out.sort((a, b) => a.startedAt - b.startedAt);
}

/** Live instances for a data dir (the CLI entry point). */
export function listInstances(dataDir: string): InstanceInfo[] { return liveInstances(instancesDir(dataDir)); }

export class InstanceRegistry {
  dir: string;
  dataDir: string;
  #info: InstanceInfo;
  #timer: ReturnType<typeof setInterval> | null = null;
  #lockAcquired = false;

  constructor(dataDir: string, self: Omit<InstanceInfo, "startedAt" | "heartbeatAt">) {
    this.dir = instancesDir(dataDir);
    this.dataDir = dataDir;
    mkdirSync(this.dir, { recursive: true });
    this.#info = { ...self, startedAt: Date.now(), heartbeatAt: Date.now() };
  }

  #file(pid: number): string { return join(this.dir, pid + ".json"); }

  /** Register self + start heartbeat. Returns other live instances (siblings). */
  start(): InstanceInfo[] {
    if (this.#lockAcquired) return this.list().filter((i) => i.pid !== this.#info.pid);
    acquireSharedRestoreLock(this.dataDir, "gateway");
    this.#lockAcquired = true;
    try {
      this.#beat();
      this.#timer = setInterval(() => this.#beat(), HEARTBEAT_MS);
      if (this.#timer.unref) this.#timer.unref();
      return this.list().filter((i) => i.pid !== this.#info.pid);
    } catch (err) {
      this.#lockAcquired = false;
      releaseSharedRestoreLock(this.dataDir);
      throw err;
    }
  }

  #beat(): void {
    this.#info.heartbeatAt = Date.now();
    atomicWrite(this.#file(this.#info.pid), JSON.stringify(this.#info, null, 2), 0o600);
  }

  list(): InstanceInfo[] { return liveInstances(this.dir); }

  stop(): void {
    if (this.#timer) { clearInterval(this.#timer); this.#timer = null; }
    try { unlinkSync(this.#file(this.#info.pid)); } catch { /* already gone */ }
    if (this.#lockAcquired) {
      this.#lockAcquired = false;
      releaseSharedRestoreLock(this.dataDir);
    }
  }
}
