// Atomic JSON persistence: write temp + fsync + rename, so a crash mid-save
// can never leave a truncated/corrupt store file (rename is atomic on POSIX).
// On Windows the final rename can transiently fail with EPERM/EACCES/EBUSY when
// real-time protection or an indexer holds a momentary lock on the temp or
// destination file; retry the rename a bounded number of times so persistence
// stays reliable across those transient locks. Atomic-write semantics unchanged.
import { openSync, writeSync, fsyncSync, closeSync, renameSync } from "node:fs";

const RENAME_MAX_ATTEMPTS = 6;
const RENAME_BACKOFF_BASE_MS = 5;

function syncSleep(ms: number): void {
  // Synchronous sleep without a busy-loop: Atomics.wait on a shared buffer is
  // the standard sync primitive in Node (atomicWrite is synchronous).
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function isTransientRenameError(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return code === "EPERM" || code === "EACCES" || code === "EBUSY";
}

export function atomicWrite(file: string, data: string, mode?: number): void {
  const tmp = file + ".tmp";
  const fd = openSync(tmp, "w", mode ?? 0o644);
  try {
    writeSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(tmp, file);
      return;
    } catch (err) {
      if (isTransientRenameError(err) && attempt < RENAME_MAX_ATTEMPTS) {
        syncSleep(RENAME_BACKOFF_BASE_MS * (attempt + 1));
        continue;
      }
      throw err;
    }
  }
}
