/**
 * Dependency-free ZIP backup and conservative restore.
 *
 * Restore is fail-closed: the complete ZIP is authenticated before the first
 * mutation, dry-run only reads, real restores require an offline registry,
 * writes are transactional, and current security state wins over a snapshot.
 * Only Node built-ins and the existing ZIP primitives are used.
 */
import { deflateRawSync, inflateRawSync } from "node:zlib";
import {
  existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync,
  rmSync, renameSync, lstatSync, rmdirSync, openSync, closeSync,
} from "node:fs";
import { join, relative, sep, dirname, resolve } from "node:path";
import { acquireSharedRestoreLock, releaseSharedRestoreLock, restoreLockPath, touchSharedRestoreLock } from "./instances.ts";

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

const DEFAULT_MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;
const DEFAULT_MAX_ENTRY_BYTES = 128 * 1024 * 1024;
const DEFAULT_MAX_ENTRIES = 10_000;
const STALE_INSTANCE_MS = 90_000;
const RESERVED_RESTORE_PATHS = new Set(["backups", "instances", "restore-recovery.json"]);

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function zipError(message) { return new Error("not a valid ZIP archive: " + message); }
function unsafePath(name) { return new Error("unsafe path in archive: " + name); }
function isObject(value) { return typeof value === "object" && value !== null && !Array.isArray(value); }
function jsonBuffer(value) { return Buffer.from(JSON.stringify(value, null, 2) + "\n", "utf8"); }

/** Return a canonical relative ZIP name, or null for a directory entry. */
function archiveName(name, directory = false) {
  if (typeof name !== "string" || name.length === 0 || name.includes("\0") || name.includes("\\")) throw unsafePath(String(name));
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name)) throw unsafePath(name);
  const trimmed = name.endsWith("/") ? name.slice(0, -1) : name;
  if (!trimmed) {
    if (directory) return null;
    throw unsafePath(name);
  }
  const parts = trimmed.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) throw unsafePath(name);
  return parts.join("/");
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (err) { return (err as { code?: string }).code === "EPERM"; }
}

function restoreLockFile(dataDir) { return restoreLockPath(dataDir); }
function readRestoreLock(dataDir) {
  const file = restoreLockFile(dataDir);
  if (!existsSync(file)) return null;
  try {
    const record = JSON.parse(readFileSync(file, "utf8"));
    if (!isObject(record) || !Number.isInteger(record.pid) || record.pid <= 0 || !Number.isFinite(record.heartbeatAt)) {
      throw new Error("invalid restore lock shape");
    }
    return record;
  } catch (err) {
    throw new Error("restore requires readable restore.lock ownership: " + String((err as Error)?.message ?? err));
  }
}
function restoreLockState(record) {
  const alive = pidAlive(record.pid);
  const stale = Date.now() - record.heartbeatAt > STALE_INSTANCE_MS;
  return { alive, stale, potentiallyLive: alive || !stale };
}
/** Read-only live-instance inspection. Recent or alive ownership is not considered stale. */
function liveInstanceRecords(dataDir, opts = {}) {
  const dir = join(dataDir, "instances");
  const live = [];
  if (existsSync(dir)) {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".json")) continue;
      const file = join(dir, name);
      try {
        const st = lstatSync(file);
        if (!st.isFile()) throw new Error("instance record is not a regular file");
        const record = JSON.parse(readFileSync(file, "utf8"));
        if (!isObject(record) || !Number.isInteger(record.pid) || record.pid <= 0 || !Number.isFinite(record.heartbeatAt)) {
          throw new Error("instance record has an invalid shape");
        }
        const { potentiallyLive } = restoreLockState(record);
        if (potentiallyLive) live.push(record);
      } catch (err) {
        throw new Error("restore requires offline validation; instance registry is unreadable: " + file + ": " + String((err as Error)?.message ?? err));
      }
    }
  }
  const lock = readRestoreLock(dataDir);
  if (lock && lock.pid !== opts.ignoreRestorePid && restoreLockState(lock).potentiallyLive) {
    live.push({ ...lock, mode: "restore" });
  }
  return live;
}

/** Refuse a non-dry-run restore while any live or unverifiable owner exists. */
export function assertRestoreOffline(dataDir, opts = {}) {
  if (opts.requireOffline === false || opts.allowLive === true) {
    throw new Error("permissive restore overrides are forbidden");
  }
  const instances = liveInstanceRecords(dataDir, opts);
  if (instances.length) throw new Error("restore requires a single stopped gateway instance — stop the others first (live instance registry: " + instances.map((i) => i.pid).join(",") + ")");
  return { offline: true, instances: [] };
}

function acquireRestoreMutex(dataDir) {
  return acquireSharedRestoreLock(dataDir, "restore");
}

function touchRestoreMutex(file) {
  touchSharedRestoreLock(dirname(file));
}

function releaseRestoreMutex(file) {
  releaseSharedRestoreLock(dirname(file));
}

function assertRestoreOperationOffline(opts, dataDir) {
  const dirs = new Set([resolve(dataDir)]);
  if (opts.currentDataDir) dirs.add(resolve(opts.currentDataDir));
  for (const dir of dirs) assertRestoreOffline(dir, { ...opts, ignoreRestorePid: process.pid });
}

export function walkFiles(root) {
  const out = [];
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let names = [];
    try { names = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const d of names) {
      const p = join(dir, d.name);
      if (d.isDirectory()) stack.push(p);
      else if (d.isFile()) out.push(p);
    }
  }
  return out;
}

function walkFilesStrict(root) {
  if (!existsSync(root)) return [];
  const out = [];
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    const names = readdirSync(dir, { withFileTypes: true });
    for (const d of names) {
      const p = join(dir, d.name);
      if (d.isDirectory()) stack.push(p);
      else if (d.isFile()) out.push(p);
      else throw new Error("unreadable filesystem entry during restore: " + p);
    }
  }
  return out;
}

/** Pack [name, content] pairs into a deterministic, dependency-free ZIP. */
export function zip(entries) {
  const sorted = [...entries].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  if (sorted.length > 0xffff) throw new Error("ZIP64 is not supported");
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of sorted) {
    const raw = content instanceof Uint8Array ? Buffer.from(content) : Buffer.from(String(content));
    const comp = deflateRawSync(raw, { level: 9 });
    const crc = crc32(raw);
    const nameBuf = Buffer.from(String(name), "utf8");
    if (nameBuf.length > 0xffff || raw.length > 0xffffffff || comp.length > 0xffffffff) throw new Error("ZIP64 is not supported");
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    locals.push(lh, nameBuf, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([ch, nameBuf]));
    offset += 30 + nameBuf.length + comp.length;
  }
  const central = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(sorted.length, 8);
  end.writeUInt16LE(sorted.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, central, end]);
}

/** Parse and authenticate a ZIP buffer before any caller can write an entry. */
function parseZip(input, opts = {}) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const maxArchive = opts.maxArchiveBytes ?? DEFAULT_MAX_ARCHIVE_BYTES;
  const maxEntry = opts.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES;
  const maxEntries = opts.maxEntries ?? DEFAULT_MAX_ENTRIES;
  if (buf.length > maxArchive) throw zipError("archive exceeds the configured size limit");
  if (buf.length < 22) throw zipError("archive is too short");
  let eocd = -1;
  const first = Math.max(0, buf.length - 22 - 65_535);
  for (let i = buf.length - 22; i >= first; i--) {
    if (buf.readUInt32LE(i) !== 0x06054b50) continue;
    if (i + 22 + buf.readUInt16LE(i + 20) === buf.length) { eocd = i; break; }
  }
  if (eocd < 0) throw zipError("EOCD not found");
  const disk = buf.readUInt16LE(eocd + 4);
  const centralDisk = buf.readUInt16LE(eocd + 6);
  const diskEntries = buf.readUInt16LE(eocd + 8);
  const count = buf.readUInt16LE(eocd + 10);
  const centralSize = buf.readUInt32LE(eocd + 12);
  const centralOffset = buf.readUInt32LE(eocd + 16);
  if (disk !== 0 || centralDisk !== 0 || diskEntries !== count) throw zipError("multi-disk archives are unsupported");
  if (count === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) throw zipError("ZIP64 is unsupported");
  if (count > maxEntries) throw zipError("entry count exceeds the configured limit");
  const centralEnd = centralOffset + centralSize;
  if (centralEnd > eocd || centralOffset > buf.length) throw zipError("central directory is out of bounds");
  const records = [];
  let p = centralOffset;
  for (let n = 0; n < count; n++) {
    if (p + 46 > centralEnd || buf.readUInt32LE(p) !== 0x02014b50) throw zipError("invalid central directory entry");
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const compSize = buf.readUInt32LE(p + 20);
    const rawSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const diskStart = buf.readUInt16LE(p + 34);
    const externalAttrs = buf.readUInt32LE(p + 38);
    const localOffset = buf.readUInt32LE(p + 42);
    const next = p + 46 + nameLen + extraLen + commentLen;
    if (next > centralEnd) throw zipError("central entry is truncated");
    if (diskStart !== 0 || compSize === 0xffffffff || rawSize === 0xffffffff || localOffset === 0xffffffff) throw zipError("ZIP64 or multi-disk entry is unsupported");
    if ((flags & 0x1) || (flags & 0x40) || (flags & 0x20)) throw zipError("encrypted or patched entries are unsupported");
    if (method !== 0 && method !== 8) throw zipError("unsupported compression method " + method);
    if (((externalAttrs >>> 16) & 0xf000) === 0o120000) throw unsafePath("symlink entry");
    const nameBytes = buf.subarray(p + 46, p + 46 + nameLen);
    const name = nameBytes.toString("utf8");
    const directory = name.endsWith("/") || (externalAttrs & 0x10) !== 0;
    const canonical = archiveName(name, directory);
    records.push({ name, canonical, directory, flags, method, crc, compSize, rawSize, localOffset, nameBytes });
    p = next;
  }
  if (p !== centralEnd) throw zipError("unexpected data in central directory");
  const seen = new Set();
  const ranges = [];
  for (const r of records) {
    if (r.canonical !== null) {
      if (seen.has(r.canonical)) throw new Error("duplicate path in archive: " + r.canonical);
      seen.add(r.canonical);
    }
    if (r.localOffset + 30 > centralOffset || buf.readUInt32LE(r.localOffset) !== 0x04034b50) throw zipError("invalid local header");
    const localFlags = buf.readUInt16LE(r.localOffset + 6);
    const localMethod = buf.readUInt16LE(r.localOffset + 8);
    const localNameLen = buf.readUInt16LE(r.localOffset + 26);
    const localExtraLen = buf.readUInt16LE(r.localOffset + 28);
    const localNameStart = r.localOffset + 30;
    const dataStart = localNameStart + localNameLen + localExtraLen;
    const dataEnd = dataStart + r.compSize;
    if (dataStart > centralOffset || dataEnd > centralOffset || dataEnd > buf.length) throw zipError("entry data is out of bounds");
    if (localMethod !== r.method || (localFlags & ~0x8) !== (r.flags & ~0x8)) throw zipError("local/central header mismatch");
    if (!buf.subarray(localNameStart, localNameStart + localNameLen).equals(r.nameBytes)) throw zipError("local/central filename mismatch");
    if (!(r.flags & 0x8) && (buf.readUInt32LE(r.localOffset + 14) !== r.crc || buf.readUInt32LE(r.localOffset + 18) !== r.compSize || buf.readUInt32LE(r.localOffset + 22) !== r.rawSize)) throw zipError("local/central size or CRC mismatch");
    ranges.push({ start: r.localOffset, end: dataEnd });
    if (r.directory) continue;
    if (r.rawSize > maxEntry) throw zipError("entry exceeds the configured uncompressed size limit: " + r.name);
    const compressed = buf.subarray(dataStart, dataEnd);
    let content;
    try {
      if (r.method === 8) content = inflateRawSync(compressed, { maxOutputLength: r.rawSize + 1 });
      else {
        if (r.compSize !== r.rawSize) throw new Error("stored size mismatch");
        content = Buffer.from(compressed);
      }
    } catch (err) {
      if ((err as Error)?.message === "stored size mismatch") throw zipError("stored size mismatch");
      throw zipError("deflate validation failed for " + r.name + ": " + String((err as Error)?.message ?? err));
    }
    if (content.length !== r.rawSize) throw zipError("uncompressed size mismatch for " + r.name);
    if (crc32(content) !== r.crc) throw zipError("CRC mismatch for " + r.name);
    r.content = content;
  }
  ranges.sort((a, b) => a.start - b.start);
  for (let i = 1; i < ranges.length; i++) if (ranges[i].start < ranges[i - 1].end) throw zipError("overlapping entry data");
  return records.filter((r) => !r.directory).map((r) => [r.canonical, r.content]);
}

export function unzip(buf) { return parseZip(buf); }

/** Validate an archive without changing the filesystem. */
export function validateBackupArchive(file, opts = {}) {
  const buf = Buffer.isBuffer(file) ? file : readFileSync(file);
  const entries = parseZip(buf, opts);
  return { valid: true, bytes: buf.length, files: entries.length, entries: entries.map(([name, content]) => ({ name, bytes: content.length, crc32: crc32(content) })) };
}

/** Create a ZIP of dataDir (excluding backups/) in destDir, keeping `keep` newest. */
export function runBackup(dataDir, opts = {}) {
  const destDir = opts.destDir || join(dataDir, "backups");
  const keep = opts.keep ?? 14;
  mkdirSync(destDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = join(destDir, "o-harness-backup-" + stamp + ".zip");
  const entries = [];
  for (const p of walkFiles(dataDir)) {
    const rel = relative(dataDir, p).split(sep).join("/");
    if (!rel || rel === "backups" || rel.startsWith("backups/") || rel === "instances" || rel.startsWith("instances/") || rel === "restore-recovery.json" || resolve(p) === resolve(file)) continue;
    try { entries.push([rel, readFileSync(p)]); } catch { /* vanished mid-walk */ }
  }
  const buf = zip(entries);
  writeFileSync(file, buf);
  const made = listBackups(dataDir, opts);
  for (const b of made.slice(keep)) { try { rmSync(b.path); } catch { /* ignore */ } }
  return { file, bytes: buf.length, files: entries.length, kept: Math.min(keep, made.length) };
}

export function listBackups(dataDir, opts = {}) {
  const destDir = opts.destDir || join(dataDir, "backups");
  if (!existsSync(destDir)) return [];
  const rows = [];
  for (const n of readdirSync(destDir)) {
    if (!n.endsWith(".zip")) continue;
    const p = join(destDir, n);
    try { const st = statSync(p); rows.push({ name: n, path: p, bytes: st.size, mtime: st.mtimeMs }); } catch { /* ignore */ }
  }
  return rows.sort((a, b) => b.mtime - a.mtime);
}

function parseJsonBuffer(buf, label) {
  try { return JSON.parse(buf.toString("utf8")); }
  catch (err) { throw new Error("invalid JSON store in archive/current state: " + label + ": " + String((err as Error)?.message ?? err)); }
}
function currentJson(dataDir, name) {
  const file = join(dataDir, ...name.split("/"));
  if (!existsSync(file)) return { exists: false, value: undefined };
  const st = lstatSync(file);
  if (!st.isFile()) throw new Error("security store is not a regular file: " + file);
  return { exists: true, value: parseJsonBuffer(readFileSync(file), file) };
}
function archivedJson(entries, name) {
  const buf = entries.get(name);
  return buf === undefined ? { exists: false, value: undefined } : { exists: true, value: parseJsonBuffer(buf, name) };
}
function parseJsonlBuffer(buf, label) {
  const out = [];
  for (const line of buf.toString("utf8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); }
    catch (err) { throw new Error("invalid JSONL audit store: " + label + ": " + String((err as Error)?.message ?? err)); }
  }
  return out;
}
function currentJsonl(dataDir, name) {
  const file = join(dataDir, ...name.split("/"));
  if (!existsSync(file)) return { exists: false, value: [] };
  const st = lstatSync(file);
  if (!st.isFile()) throw new Error("audit store is not a regular file: " + file);
  return { exists: true, value: parseJsonlBuffer(readFileSync(file), file) };
}
function grantKey(g) { return String(g.deviceId) + "\u0000" + String(g.tool); }
function validateGrant(g, label) {
  if (!isObject(g) || typeof g.deviceId !== "string" || !g.deviceId || typeof g.tool !== "string" || !g.tool) throw new Error("invalid grant record in " + label);
  if (g.createdAt !== undefined && !Number.isFinite(g.createdAt)) throw new Error("invalid grant createdAt in " + label);
}
function validateDevice(d, label) {
  if (!isObject(d) || typeof d.id !== "string" || !d.id) throw new Error("invalid pairing record in " + label);
  if (d.revokedAt !== undefined && !Number.isFinite(d.revokedAt)) throw new Error("invalid pairing revokedAt in " + label);
}
function revocationRecord(deviceId, tool, revokedAt, revokedBy, source) {
  return { deviceId: String(deviceId), tool: String(tool), revokedAt: Number.isFinite(revokedAt) ? revokedAt : Date.now(), revokedBy: String(revokedBy || "restore-reconciliation"), source };
}
function addGrantRevocation(map, deviceId, tool, at, by, source) {
  if (!deviceId || !tool) return;
  const key = grantKey({ deviceId, tool });
  const old = map.get(key);
  const rec = revocationRecord(deviceId, tool, at, by, source);
  if (!old || rec.revokedAt > old.revokedAt) map.set(key, rec);
}
function readRevocations(current, archived) {
  const grants = new Map();
  const pairings = new Map();
  const channels = new Map();
  const addAudit = (events, source) => {
    for (const event of events) {
      if (!isObject(event)) continue;
      const meta = isObject(event.meta) ? event.meta : {};
      if (event.event === "grants.revoke") addGrantRevocation(grants, meta.deviceId, meta.tool, event.at, meta.revokedBy || meta.actor, source);
      if (event.event === "device.revoke" && meta.id) {
        const old = pairings.get(String(meta.id));
        const rec = { id: String(meta.id), revokedAt: Number.isFinite(event.at) ? event.at : Date.now(), revokedBy: String(meta.revokedBy || meta.actor || "restore-reconciliation"), source };
        if (!old || rec.revokedAt > old.revokedAt) pairings.set(String(meta.id), rec);
      }
      if (typeof event.event === "string" && event.event.includes("channel") && String(meta.channelId || "").length) {
        const id = String(meta.channelId);
        const old = channels.get(id);
        const rec = { channelId: id, revokedAt: Number.isFinite(event.at) ? event.at : Date.now(), revokedBy: String(meta.revokedBy || meta.actor || "restore-reconciliation"), source };
        if (!old || rec.revokedAt > old.revokedAt) channels.set(id, rec);
      }
    }
  };
  const addTombstones = (json, source) => {
    if (!json?.exists) return;
    const value = json.value;
    const rows = Array.isArray(value) ? value : isObject(value) && Array.isArray(value.revocations) ? value.revocations : null;
    if (!rows) throw new Error("invalid grant revocation tombstone in " + source);
    for (const row of rows) {
      if (!isObject(row) || typeof row.deviceId !== "string" || typeof row.tool !== "string") throw new Error("invalid grant revocation tombstone in " + source);
      addGrantRevocation(grants, row.deviceId, row.tool, row.revokedAt, row.revokedBy, source);
    }
  };
  addTombstones(current.grantsTombstones, "current");
  addTombstones(archived.grantsTombstones, "archive");
  addAudit(current.audit.value, "current");
  addAudit(archived.audit.value, "archive");
  return { grants, pairings, channels };
}
function revokedDevice(record, id, revokedAt, revokedBy) {
  const out = { ...(isObject(record) ? record : { id }) };
  out.id = id;
  out.revokedAt = Math.max(Number.isFinite(revokedAt) ? revokedAt : Date.now(), Number.isFinite(out.revokedAt) ? out.revokedAt : 0);
  out.revokedBy = revokedBy || out.revokedBy || "restore-reconciliation";
  delete out.secretHash;
  delete out.secret;
  return out;
}
function isEffectPath(name) {
  const n = name.toLowerCase();
  return n === "device-effect-settlement.json" || n.startsWith("device-effect-journal/") || n === "ordis-outbound-deliveries.json" || n === "ordis-notification-deliveries.json" || n === "ordis-inbound-claims.json" || n.endsWith("ordis-transport-receipts.json") || n.includes("processing-claims") || n.includes("adapter-state") || n.includes("mission-journal") || n.endsWith("/journal.jsonl");
}

/** Report whether effect-bearing stores need explicit host reconciliation. */
export function reconcileExternalEffects(dataDir, entries, opts = {}) {
  const archived = entries.filter(([name]) => isEffectPath(name)).map(([name]) => name);
  const current = walkFilesStrict(dataDir).map((p) => relative(dataDir, p).split(sep).join("/")).filter(isEffectPath);
  const report = { status: "clear", action: "none", archivedEffects: archived, currentEffects: current, reconciliation: undefined };
  if (!archived.length && !current.length) return report;
  report.status = "required";
  if (!archived.length && current.length) report.action = "preserve-and-reconcile";
  else if (archived.length && !current.length) report.action = "quarantine-or-reconcile";
  else report.action = "reconcile";
  if (opts.dryRun || typeof opts.reconcileExternalEffects !== "function") return report;
  let result;
  try { result = opts.reconcileExternalEffects(report); }
  catch (err) { throw new Error("external effects reconciliation refused: " + String((err as Error)?.message ?? err)); }
  const evidence = isObject(result) && (typeof result.evidence === "string" || typeof result.evidenceRef === "string")
    ? String(result.evidence || result.evidenceRef).trim() : "";
  if (isObject(result) && result.reconciled === true && evidence.length > 0) {
    report.status = "reconciled";
    report.reconciliation = result;
  }
  return report;
}

function planRestore(stateDir, entries, opts) {
  const byName = new Map(entries);
  const output = new Map(byName);
  const report = { revokedGrants: [], revokedPairings: [], omittedGrants: [], preserved: [], quarantinedAuthorities: [], externalEffects: undefined };
  for (const name of byName.keys()) if (RESERVED_RESTORE_PATHS.has(name.split("/")[0])) throw new Error("unsafe path in archive: reserved runtime path " + name);
  const current = {
    grants: currentJson(stateDir, "grants/grants.json"), grantsTombstones: currentJson(stateDir, "grants/revocations.json"),
    devices: currentJson(stateDir, "pairing/devices.json"), codes: currentJson(stateDir, "pairing/codes.json"),
    audit: currentJsonl(stateDir, "audit/audit.jsonl"), bindings: currentJson(stateDir, "ordis-channel-identity-bindings.json"),
    channelPairings: currentJson(stateDir, "channel-pairings/ordis-pairings.json"), auth: currentJson(stateDir, "auth/auth.json"),
  };
  const archived = {
    grants: archivedJson(byName, "grants/grants.json"), grantsTombstones: archivedJson(byName, "grants/revocations.json"),
    devices: archivedJson(byName, "pairing/devices.json"), codes: archivedJson(byName, "pairing/codes.json"),
    audit: { exists: byName.has("audit/audit.jsonl"), value: byName.has("audit/audit.jsonl") ? parseJsonlBuffer(byName.get("audit/audit.jsonl"), "archive audit") : [] },
    bindings: archivedJson(byName, "ordis-channel-identity-bindings.json"), channelPairings: archivedJson(byName, "channel-pairings/ordis-pairings.json"), auth: archivedJson(byName, "auth/auth.json"),
  };
  const rev = readRevocations(current, archived);

  if (archived.grants.exists) {
    if (!Array.isArray(archived.grants.value)) throw new Error("invalid grants store in archive");
    if (current.grants.exists && !Array.isArray(current.grants.value)) throw new Error("invalid current grants store");
    if (current.grants.exists) for (const g of current.grants.value) validateGrant(g, "current grants");
    const currentGrants = current.grants.exists ? new Map(current.grants.value.map((g) => [grantKey(g), g])) : new Map();
    const rows = [];
    const quarantinedGrants = [];
    for (const g of archived.grants.value) {
      validateGrant(g, "archive grants");
      const key = grantKey(g);
      if (rev.grants.has(key)) { report.revokedGrants.push(key.replace("\u0000", "/")); continue; }
      if (current.grants.exists) {
        if (!currentGrants.has(key)) {
          report.omittedGrants.push(key.replace("\u0000", "/"));
          report.quarantinedAuthorities.push("grants/grants.json:" + key.replace("\u0000", "/"));
          quarantinedGrants.push(g);
          continue;
        }
        rows.push(currentGrants.get(key));
      } else {
        report.quarantinedAuthorities.push("grants/grants.json");
        rows.length = 0;
        output.set("restore-quarantine/grants.json", jsonBuffer(archived.grants.value));
      }
    }
    output.set("grants/grants.json", jsonBuffer(rows));
    if (quarantinedGrants.length) output.set("restore-quarantine/grants.json", jsonBuffer(quarantinedGrants));
  }
  if (rev.grants.size) {
    const rows = [...rev.grants.values()].sort((a, b) => grantKey(a).localeCompare(grantKey(b)));
    output.set("grants/revocations.json", jsonBuffer({ version: 1, revocations: rows }));
    report.preserved.push("grants/revocations.json");
  }

  const revokedPairings = new Map(rev.pairings);
  if (current.devices.exists) {
    if (!Array.isArray(current.devices.value)) throw new Error("invalid current pairing devices store");
    for (const d of current.devices.value) {
      validateDevice(d, "current pairing");
      if (Number.isFinite(d.revokedAt)) revokedPairings.set(String(d.id), { id: String(d.id), revokedAt: d.revokedAt, revokedBy: d.revokedBy || "current", source: "current" });
    }
  }
  if (archived.devices.exists) {
    if (!Array.isArray(archived.devices.value)) throw new Error("invalid archived pairing devices store");
    if (!current.devices.exists) {
      report.quarantinedAuthorities.push("pairing/devices.json", "pairing/codes.json");
      output.set("pairing/devices.json", jsonBuffer([]));
      output.set("pairing/codes.json", jsonBuffer([]));
      output.set("restore-quarantine/pairing-devices.json", jsonBuffer(archived.devices.value));
      if (archived.codes.exists) output.set("restore-quarantine/pairing-codes.json", jsonBuffer(archived.codes.value));
    } else {
      const archivedById = new Map();
      for (const d of archived.devices.value) {
        validateDevice(d, "archive pairing");
        archivedById.set(String(d.id), d);
        if (Number.isFinite(d.revokedAt)) revokedPairings.set(String(d.id), { id: String(d.id), revokedAt: d.revokedAt, revokedBy: d.revokedBy || "archive", source: "archive" });
      }
      const currentById = new Map(current.devices.value.map((d) => [String(d.id), d]));
      const rows = current.devices.value.map((d) => {
        const id = String(d.id);
        const rv = revokedPairings.get(id);
        if (!rv) return d;
        report.revokedPairings.push(id);
        return revokedDevice(d, id, rv.revokedAt, rv.revokedBy);
      });
      const quarantined = [];
      for (const [id, d] of archivedById) {
        if (currentById.has(id)) continue;
        if (revokedPairings.has(id)) {
          report.revokedPairings.push(id);
          continue;
        }
        report.quarantinedAuthorities.push("pairing/devices.json:" + id);
        quarantined.push(d);
      }
      output.set("pairing/devices.json", jsonBuffer(rows));
      if (quarantined.length) output.set("restore-quarantine/pairing-devices.json", jsonBuffer(quarantined));
    }
    if (revokedPairings.size) output.set("pairing/revocations.json", jsonBuffer({ version: 1, revocations: [...revokedPairings.values()] }));
  }
  if (archived.codes.exists) {
    if (!Array.isArray(archived.codes.value)) throw new Error("invalid archived pairing codes store");
    if (!current.codes.exists) {
      const unverified = archived.codes.value.filter((c) => !isObject(c) || !c.usedBy || !revokedPairings.has(String(c.usedBy)));
      output.set("pairing/codes.json", jsonBuffer([]));
      if (unverified.length) {
        report.quarantinedAuthorities.push("pairing/codes.json");
        output.set("restore-quarantine/pairing-codes.json", jsonBuffer(unverified));
      }
    } else {
      const sourceCodes = current.codes.value;
      if (!Array.isArray(sourceCodes)) throw new Error("invalid current pairing codes store");
      output.set("pairing/codes.json", jsonBuffer(sourceCodes.filter((c) => !isObject(c) || !c.usedBy || !revokedPairings.has(String(c.usedBy)))));
    }
  }

  const revokedChannels = new Map(rev.channels);
  const readBindingEnvelope = (json, label) => {
    if (!json.exists) return null;
    const value = json.value;
    if (!isObject(value) || !Array.isArray(value.bindings)) throw new Error("invalid channel binding store in " + label);
    if (value.revocations !== undefined && !isObject(value.revocations)) throw new Error("invalid channel revocations in " + label);
    for (const b of value.bindings) {
      if (!isObject(b) || typeof b.channelId !== "string") throw new Error("invalid channel binding in " + label);
      if (b.state === "revoked") revokedChannels.set(b.channelId, { channelId: b.channelId, revokedAt: Number.isFinite(b.updatedAt) ? b.updatedAt : Date.now(), revokedBy: "archive-or-current", source: label });
    }
    if (isObject(value.revocations)) for (const [id, r] of Object.entries(value.revocations)) {
      if (!isObject(r) || !Number.isFinite(r.revokedAt)) throw new Error("invalid channel revocation in " + label);
      const old = revokedChannels.get(id);
      if (!old || r.revokedAt > old.revokedAt) revokedChannels.set(id, { channelId: id, revokedAt: r.revokedAt, revokedBy: r.revokedBy || "restore-reconciliation", source: label });
    }
    return value;
  };
  const currentBindings = readBindingEnvelope(current.bindings, "current");
  const archivedBindings = readBindingEnvelope(archived.bindings, "archive");
  if (archivedBindings) {
    const revocations = Object.fromEntries([...revokedChannels.entries()].map(([id, r]) => [id, { revokedAt: r.revokedAt, revokedBy: r.revokedBy || "restore-reconciliation" }]));
    if (!currentBindings) {
      report.quarantinedAuthorities.push("ordis-channel-identity-bindings.json");
      output.set("ordis-channel-identity-bindings.json", jsonBuffer({ version: 1, savedAt: Date.now(), bindings: [], revocations }));
      output.set("restore-quarantine/channel-bindings.json", jsonBuffer(archivedBindings));
    } else {
      const currentById = new Map(currentBindings.bindings.map((b) => [String(b.channelId), b]));
      const bindings = currentBindings.bindings.map((b) => {
        const rv = revokedChannels.get(String(b.channelId));
        return rv ? { ...b, state: "revoked", updatedAt: Math.max(Number.isFinite(b.updatedAt) ? b.updatedAt : 0, rv.revokedAt) } : b;
      });
      const quarantined = archivedBindings.bindings.filter((b) => !currentById.has(String(b.channelId)) && !revokedChannels.has(String(b.channelId)));
      for (const b of quarantined) report.quarantinedAuthorities.push("ordis-channel-identity-bindings.json:" + b.channelId);
      output.set("ordis-channel-identity-bindings.json", jsonBuffer({ version: 1, savedAt: Date.now(), bindings, revocations }));
      if (quarantined.length) output.set("restore-quarantine/channel-bindings.json", jsonBuffer({ version: 1, bindings: quarantined, revocations: {} }));
    }
  }
  if (archived.channelPairings.exists) {
    const value = archived.channelPairings.value;
    if (!isObject(value) || !Array.isArray(value.pairings)) throw new Error("invalid channel pairing store in archive");
    if (!current.channelPairings.exists) {
      report.quarantinedAuthorities.push("channel-pairings/ordis-pairings.json");
      output.set("channel-pairings/ordis-pairings.json", jsonBuffer({ version: 1, pairings: [] }));
      output.set("restore-quarantine/channel-pairings.json", jsonBuffer(value));
    } else {
      const source = current.channelPairings.value;
      if (!isObject(source) || !Array.isArray(source.pairings)) throw new Error("invalid current channel pairing store");
      const pairings = source.pairings.filter((p) => !isObject(p?.key) || !p.key.canonical || !revokedChannels.has(p.key.canonical));
      output.set("channel-pairings/ordis-pairings.json", jsonBuffer({ ...source, pairings }));
      const currentKeys = new Set(source.pairings.map((p) => p?.key?.canonical).filter(Boolean));
      const quarantined = value.pairings.filter((p) => p?.key?.canonical && !currentKeys.has(p.key.canonical) && !revokedChannels.has(p.key.canonical));
      if (quarantined.length) {
        report.quarantinedAuthorities.push("channel-pairings/ordis-pairings.json");
        output.set("restore-quarantine/channel-pairings.json", jsonBuffer({ ...value, pairings: quarantined }));
      }
    }
  }

  if (archived.auth.exists) {
    if (!isObject(archived.auth.value)) throw new Error("invalid auth store in archive");
    output.delete("auth/auth.json");
    if (current.auth.exists) {
      if (!isObject(current.auth.value)) throw new Error("invalid current auth store");
      report.preserved.push("auth/auth.json (current store retained)");
    } else {
      report.quarantinedAuthorities.push("auth/auth.json");
      output.set("restore-quarantine/auth.json", jsonBuffer(archived.auth.value));
    }
  }
  if (archived.audit.exists && current.audit.exists) {
    output.delete("audit/audit.jsonl");
    report.preserved.push("audit/audit.jsonl (current append-only store retained)");
  }
  report.externalEffects = reconcileExternalEffects(stateDir, entries, opts);
  return { entries: [...output.entries()], report };
}

function assertRegularTargetPath(dataDir, name) {
  const root = resolve(dataDir);
  if (existsSync(root) && lstatSync(root).isSymbolicLink()) throw new Error("refusing to restore through a symlinked data dir: " + root);
  const target = resolve(root, ...name.split("/"));
  const rel = relative(root, target);
  if (!rel || rel === ".." || rel.startsWith(".." + sep)) throw unsafePath(name);
  let current = root;
  if (existsSync(current) && !lstatSync(current).isDirectory()) throw new Error("data dir is not a directory: " + root);
  const parts = name.split("/");
  for (let i = 0; i < parts.length; i++) {
    current = join(current, parts[i]);
    if (!existsSync(current)) continue;
    const st = lstatSync(current);
    if (st.isSymbolicLink()) throw new Error("refusing to restore through symlink: " + current);
    if (i < parts.length - 1 && !st.isDirectory()) throw new Error("restore parent is not a directory: " + current);
    if (i === parts.length - 1 && !st.isFile()) throw new Error("restore target is not a regular file: " + current);
  }
  return target;
}
function makeDirs(dir, created) {
  const missing = [];
  let p = dir;
  while (!existsSync(p)) { missing.push(p); const parent = dirname(p); if (parent === p) break; p = parent; }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  created.push(...missing);
}
function atomicWrite(target, content, created) {
  makeDirs(dirname(target), created);
  const tmp = target + ".restore-tmp-" + process.pid + "-" + Date.now() + "-" + Math.random().toString(16).slice(2);
  try { writeFileSync(tmp, content, { mode: 0o600 }); renameSync(tmp, target); }
  finally { if (existsSync(tmp)) { try { rmSync(tmp, { force: true }); } catch { /* best effort */ } } }
}
function applyRestore(dataDir, entries, opts = {}) {
  const targets = entries.map(([name, content]) => ({ name, content, target: assertRegularTargetPath(dataDir, name) }));
  const originals = new Map();
  const created = [];
  const touched = [];
  for (const item of targets) originals.set(item.target, existsSync(item.target) ? readFileSync(item.target) : null);
  const recoveryFile = join(dataDir, "restore-recovery.json");
  const recoveryEntries = targets.map((item) => ({
    path: relative(dataDir, item.target).split(sep).join("/"),
    original: originals.get(item.target) ? originals.get(item.target).toString("base64") : null,
  }));
  writeFileSync(recoveryFile, JSON.stringify({ pid: process.pid, targets: recoveryEntries }), { mode: 0o600 });
  try {
    assertRestoreOperationOffline(opts, dataDir);
    for (const item of targets) {
      assertRestoreOperationOffline(opts, dataDir);
      touchRestoreMutex(restoreLockFile(resolve(dataDir)));
      atomicWrite(item.target, item.content, created);
      touched.push(item.target);
    }
    assertRestoreOperationOffline(opts, dataDir);
  } catch (err) {
    const rollbackErrors = [];
    for (const target of [...touched].reverse()) {
      try {
        const old = originals.get(target);
        if (old === null || old === undefined) rmSync(target, { force: true });
        else writeFileSync(target, old, { mode: 0o600 });
      } catch (rollbackErr) { rollbackErrors.push(String((rollbackErr as Error)?.message ?? rollbackErr)); }
    }
    for (const dir of [...new Set(created)].sort((a, b) => b.length - a.length)) { try { if (existsSync(dir)) rmdirSync(dir); } catch { /* non-empty */ } }
    if (rollbackErrors.length) throw new Error("restore failed and rollback was incomplete: " + String((err as Error)?.message ?? err) + "; " + rollbackErrors.join("; "));
    rmSync(recoveryFile, { force: true });
    throw new Error("restore failed; original files restored: " + String((err as Error)?.message ?? err));
  }
  rmSync(recoveryFile, { force: true });
  return targets.length;
}

/** Restore a validated archive; dry-run never calls reconciliation callbacks. */
export function restoreBackup(dataDir, file, opts = {}) {
  if (!existsSync(file)) throw new Error("backup file not found: " + file);
  const entries = parseZip(readFileSync(file), opts);
  const stateDir = opts.currentDataDir ? resolve(opts.currentDataDir) : resolve(dataDir);
  if (opts.dryRun) {
    const plan = planRestore(stateDir, entries, opts);
    return { restored: plan.entries.length, dryRun: true, validated: true, ...plan.report };
  }
  const mutex = acquireRestoreMutex(resolve(dataDir));
  let preserveRecovery = false;
  try {
    assertRestoreOperationOffline(opts, dataDir);
    const plan = planRestore(stateDir, entries, opts);
    if (plan.report.quarantinedAuthorities?.length) {
      if (typeof opts.reconcileAuthorities !== "function") {
        throw new Error("authority reconciliation required before restore; archived authorities remain quarantined");
      }
      let reconciliation;
      try { reconciliation = opts.reconcileAuthorities(plan.report); }
      catch (err) { throw new Error("authority reconciliation refused: " + String((err as Error)?.message ?? err)); }
      const evidence = reconciliation && (typeof reconciliation.evidence === "string" || typeof reconciliation.evidenceRef === "string")
        ? String(reconciliation.evidence || reconciliation.evidenceRef).trim() : "";
      if (reconciliation?.reconciled !== true || !evidence) {
        throw new Error("authority reconciliation required before restore; explicit evidence is mandatory");
      }
      plan.report.authorityReconciliation = reconciliation;
    }
    if (plan.report.externalEffects?.status === "required") {
      throw new Error("external effects reconciliation required before restore; refusing blind replay (use an explicit host reconciliation callback)");
    }
    const restored = applyRestore(dataDir, plan.entries, { ...opts, ignoreRestorePid: process.pid });
    return { restored, dryRun: false, validated: true, ...plan.report };
  } catch (err) {
    if (existsSync(join(resolve(dataDir), "restore-recovery.json"))) preserveRecovery = true;
    throw err;
  } finally {
    if (!preserveRecovery) releaseRestoreMutex(mutex);
  }
}

/** Restore into a separate staging directory, reading security state from dataDir. */
export function restoreBackupIsolated(dataDir, file, opts = {}) {
  if (!opts.stagingDir) throw new Error("isolated restore requires { stagingDir }");
  const source = resolve(dataDir);
  const staging = resolve(opts.stagingDir);
  if (!existsSync(staging)) throw new Error("staging directory must already exist");
  if (readdirSync(staging).length > 0) throw new Error("staging directory must be empty");
  const sourceToStaging = relative(source, staging);
  const stagingToSource = relative(staging, source);
  const inside = (rel) => rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !rel.startsWith("../"));
  if (inside(sourceToStaging) || inside(stagingToSource)) throw new Error("staging directory must be separate from the source data dir");
  const result = restoreBackup(staging, file, { ...opts, currentDataDir: source, requireOffline: true });
  return { ...result, sourceDataDir: source, stagingDir: staging };
}
