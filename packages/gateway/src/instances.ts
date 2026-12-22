// Live gateway-instance registry: each running gateway registers itself under
// dataDir/instances/<pid>.json and refreshes a heartbeat every 15s. Because the
// data dir is shared, any instance (or the CLI, offline) can discover sibling
// instances and detect stale ones — this exists to surface accidental duplicate
// gateways running against one data dir.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync } from "node:fs";
import { atomicWrite } from "@o-harness/core";
import { dirname, join } from "node:path";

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

export function assertNoRestoreLock(dataDir: string): void {
  if (existsSync(restoreLockPath(dataDir))) {
    throw new Error("restore.lock present; gateway start refused until explicit restore recovery");
  }
}

/** Explicit operator recovery for a stale restore lock after a crash. */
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
  if (pidAlive(record.pid) || !stale) {
    throw new Error("restore lock holder is live or unverifiable; recovery refused");
  }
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
    if (pidAlive(record.pid) || !stale) {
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

  constructor(dataDir: string, self: Omit<InstanceInfo, "startedAt" | "heartbeatAt">) {
    this.dir = instancesDir(dataDir);
    this.dataDir = dataDir;
    mkdirSync(this.dir, { recursive: true });
    this.#info = { ...self, startedAt: Date.now(), heartbeatAt: Date.now() };
  }

  #file(pid: number): string { return join(this.dir, pid + ".json"); }

  /** Register self + start heartbeat. Returns other live instances (siblings). */
  start(): InstanceInfo[] {
    assertNoRestoreLock(this.dataDir);
    this.#beat();
    this.#timer = setInterval(() => this.#beat(), HEARTBEAT_MS);
    if (this.#timer.unref) this.#timer.unref();
    return this.list().filter((i) => i.pid !== this.#info.pid);
  }

  #beat(): void {
    this.#info.heartbeatAt = Date.now();
    atomicWrite(this.#file(this.#info.pid), JSON.stringify(this.#info, null, 2), 0o600);
  }

  list(): InstanceInfo[] { return liveInstances(this.dir); }

  stop(): void {
    if (this.#timer) { clearInterval(this.#timer); this.#timer = null; }
    try { unlinkSync(this.#file(this.#info.pid)); } catch { /* already gone */ }
  }
}
