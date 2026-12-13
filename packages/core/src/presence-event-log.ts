// SPEC-C001 — Presence Runtime (Tranche C / C-001) — S-A (Durable Stores).
//
// PresenceEventLog: the append-only durable event log (EI-4), modelled on
// mission-journal.ts (exclusive writer, fsync-before-ack, deterministic fold,
// fail-closed). Responsibilities owned here:
//   - seq assignment + append order (EI-4)
//   - dedup by dedupKey: a redelivery is IDEMPOTENT — append returns the
//     SAME event and nothing is duplicated (EI-2 / EI-12 retransmission
//     identity; the RFC-0003 "10.000 eventi duplicati" defence)
//   - normalization through the FROZEN helpers only (presence-normalizer.ts:
//     derivePresenceEventOrigin / derivePresenceEventIdentities /
//     stampPresenceEventCausality / validatePresenceEvent); over-depth
//     causedBy THROWS fail-closed (EI-13/EI-14: dropped, never truncated)
//   - consumption checkpoint (EI-4/EI-5) + per-(eventId,watchId) fan-out
//     units (EI-9): markConsumed / consumedUnits
//   - fan-out membership CLOSED at dispatch (EI-15): dispatchFanOut snapshots
//     the recipient set durably; a watch created after a restart never
//     receives historical events
//   - compaction PRESERVES dedupKey/eventId/missionId identity (EI-16):
//     retired history becomes an identity tombstone line; the keys that make
//     replay detection and recovery possible are never dropped
//   - saturation (EI-14c): compact consumed history first; if an unconsumed
//     backlog still cannot fit, ingestion FAILS CLOSED (durable error +
//     audit record) — backpressure on producers, never silent loss
//
// Sibling store (R-4 / A-2): this file NEVER writes into mission-journal.ts;
// mission ids are referenced by VALUE only (identity tombstones may carry
// missionRefs supplied at append time). The frozen mission journal stays
// untouched. Opt-in gated (A-3): nothing here is wired unless the LEAD
// constructs it behind the opt-in.
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties. Relative .ts imports mirror the existing core
// pattern; the LEAD exposes these classes through index.ts.

import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { atomicWrite } from "./jsonfile.ts";
import type { PresenceEvent } from "./presence-contracts.ts";
import { validatePresenceEvent } from "./presence-contracts.ts";
import type { PresenceEventNormalizeInput } from "./presence-normalizer.ts";
import { normalizePresenceEventDraft } from "./presence-normalizer.ts";

// ============================================================================
// Version + limits
// ============================================================================

export const PRESENCE_LOG_VERSION = 1;

/** EI-14(c) default saturation bound (32 MiB) — a configured constant; on
 *  saturation the store first compacts consumed history, then fails closed. */
export const PRESENCE_LOG_DEFAULT_MAX_BYTES = 32 * 1024 * 1024;

// ============================================================================
// Errors (fail-closed family, mirrors the journal error family)
// ============================================================================

export class PresenceEventLogError extends Error {}
export class PresenceLogLockHeldError extends PresenceEventLogError {}
export class PresenceLogCorruptionError extends PresenceEventLogError {}
export class PresenceLogWriteError extends PresenceEventLogError {}
export class PresenceLogSaturatedError extends PresenceEventLogError {}
export class PresenceLogIdentityError extends PresenceEventLogError {}

// ============================================================================
// Public option / result shapes
// ============================================================================

export interface PresenceEventLogOptions {
  /** Store directory (created 0o700 if missing). */
  stateDir: string;
  /** Test seam: clock (recordedAt). */
  now?: () => number;
  /** Test seam: invoked before each durable write with an op name; throwing
   *  aborts the write (fail-closed), mirroring MissionJournalOptions. */
  failPoint?: (op: string) => void;
  /** Ingestion-decision audit sink (accepted / deduped / rejected /
   *  compacted / saturated). AuditStore.note is the intended sink; the log
   *  stays the canonical record and never depends on the sink. */
  audit?: (decision: { op: string; detail: string }) => void;
  /** EI-14(c) saturation bound in bytes (default
   *  PRESENCE_LOG_DEFAULT_MAX_BYTES; 0 disables the bound). */
  maxBytes?: number;
}

export interface PresenceEventListOptions {
  /** Events with seq strictly greater than this value (default 0). */
  sinceSeq?: number;
  /** Max events returned (default: all). */
  limit?: number;
  /** Exact kind filter. */
  kind?: string;
  /** Exact coalescenceKey filter (EI-12 attention-equivalence). */
  coalescenceKey?: string;
}

export interface PresenceEventLogFoldSummary {
  events: number;
  duplicateDedupKeys: number;
  identities: number;
  tornTailTruncated: boolean;
  maxSeq: number;
}

export interface CompactionReport {
  linesBefore: number;
  linesAfter: number;
  retiredToIdentity: number;
  retainedFull: number;
  identitiesRetained: number;
}

/** EI-9 fan-out unit states (per (eventId,watchId) completion records). */
export type FanoutUnitState = "pending" | "completed" | "skipped";

export interface FanoutUnit {
  unitId: string;
  eventId: string;
  watchId: string;
  state: FanoutUnitState;
  /** Durable record when explicitly skipped (EI-9: "or explicitly skipped
   *  with a durable record"). */
  skippedReason?: string;
  updatedAt: number;
}

// ============================================================================
// Durable line schema (own schema; the frozen PresenceEvent is the payload)
// ============================================================================

export interface EventLogLine {
  v: number;
  seq: number;
  ts: number;
  /** "event": a full normalized event. "identity": an EI-16 compaction
   *  tombstone preserving dedupKey/eventId/coalescenceKey (+ missionRefs). */
  record: "event" | "identity";
  event?: PresenceEvent;
  eventId?: string;
  dedupKey?: string;
  coalescenceKey?: string;
  missionRefs?: string[];
}

function isObj(x: unknown): x is Record<string, any> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

/** Structural validation of ONE serialized line. Throws
 *  PresenceLogCorruptionError on anything malformed — the SAME rule runs
 *  pre-append (writer), on strict open, and on every inspection (one rule,
 *  validate == writer == fold). */
export function validateEventLine(raw: string): EventLogLine {
  let line: unknown;
  try {
    line = JSON.parse(raw);
  } catch {
    throw new PresenceLogCorruptionError("line is not valid JSON");
  }
  if (!isObj(line)) throw new PresenceLogCorruptionError("line is not an object");
  if (line.v !== PRESENCE_LOG_VERSION) {
    throw new PresenceLogCorruptionError(`unsupported log version ${String(line.v)}`);
  }
  if (!Number.isInteger(line.seq) || (line.seq as number) < 0) {
    throw new PresenceLogCorruptionError("seq must be a non-negative integer");
  }
  if (!Number.isFinite(line.ts)) throw new PresenceLogCorruptionError("ts must be finite");
  if (line.record === "event") {
    if (!isObj(line.event)) throw new PresenceLogCorruptionError("event record requires an event object");
    const err = validatePresenceEvent(line.event as unknown as PresenceEvent);
    if (err !== null) throw new PresenceLogCorruptionError("invalid event: " + err);
    if ((line.event as PresenceEvent).seq !== line.seq) {
      throw new PresenceLogCorruptionError("event.seq must equal the line seq");
    }
    return line as unknown as EventLogLine;
  }
  if (line.record === "identity") {
    // EI-16: the tombstone MUST preserve all three identity keys.
    if (typeof line.eventId !== "string" || line.eventId.length === 0) {
      throw new PresenceLogCorruptionError("identity record requires eventId");
    }
    if (typeof line.dedupKey !== "string" || line.dedupKey.length === 0) {
      throw new PresenceLogCorruptionError("identity record requires dedupKey");
    }
    if (typeof line.coalescenceKey !== "string" || line.coalescenceKey.length === 0) {
      throw new PresenceLogCorruptionError("identity record requires coalescenceKey");
    }
    if (line.missionRefs !== undefined) {
      if (!Array.isArray(line.missionRefs)) throw new PresenceLogCorruptionError("missionRefs must be an array");
      for (const r of line.missionRefs as unknown[]) {
        if (typeof r !== "string" || r.length === 0) throw new PresenceLogCorruptionError("missionRefs entries must be non-empty strings");
      }
    }
    return line as unknown as EventLogLine;
  }
  throw new PresenceLogCorruptionError(`unknown record kind ${String(line.record)}`);
}

// ============================================================================
// Deterministic fold (pure; same input => same output)
// ============================================================================

export interface EventLogFold {
  /** eventId -> full event (first durable occurrence wins). */
  events: Map<string, PresenceEvent>;
  /** dedupKey -> first event carrying it (EI-2 dedup index). */
  dedupIndex: Map<string, PresenceEvent>;
  /** dedupKey -> identity keys retained by compaction (EI-16). */
  identities: Map<string, { eventId: string; dedupKey: string; coalescenceKey: string; missionRefs: string[] }>;
  maxSeq: number;
  duplicateDedupKeys: string[];
}

/** Deterministic fold over validated lines. Duplicate dedupKeys collapse to
 *  the FIRST occurrence (redelivery suppression, EI-2); a duplicate eventId
 *  with a DIFFERENT dedupKey is an identity collision (fail closed). Order
 *  of the input defines the fold (append order). */
export function foldEventLines(lines: readonly EventLogLine[]): EventLogFold {
  const events = new Map<string, PresenceEvent>();
  const dedupIndex = new Map<string, PresenceEvent>();
  const identities = new Map<string, { eventId: string; dedupKey: string; coalescenceKey: string; missionRefs: string[] }>();
  const duplicateDedupKeys: string[] = [];
  let maxSeq = -1;
  for (const line of lines) {
    if (line.seq > maxSeq) maxSeq = line.seq;
    if (line.record === "identity") {
      if (!identities.has(line.dedupKey as string)) {
        identities.set(line.dedupKey as string, {
          eventId: line.eventId as string,
          dedupKey: line.dedupKey as string,
          coalescenceKey: line.coalescenceKey as string,
          missionRefs: Array.isArray(line.missionRefs) ? (line.missionRefs as string[]).slice() : [],
        });
      }
      continue;
    }
    const ev = line.event as PresenceEvent;
    if (dedupIndex.has(ev.dedupKey)) {
      // A redelivery of an already-durable dedupKey NEVER replaces the
      // record (EI-12: retransmission does not create a new action).
      duplicateDedupKeys.push(ev.dedupKey);
      continue;
    }
    if (events.has(ev.eventId)) {
      throw new PresenceLogCorruptionError(`duplicate eventId ${ev.eventId} with a DIFFERENT dedupKey — identity collision`);
    }
    dedupIndex.set(ev.dedupKey, ev);
    events.set(ev.eventId, ev);
  }
  return { events, dedupIndex, identities, maxSeq, duplicateDedupKeys };
}


// ============================================================================
// PresenceEventLog
// ============================================================================

export class PresenceEventLog {
  #storeDir: string;
  #logPath: string;
  #lockPath: string;
  #checkpointPath: string;
  #fanoutPath: string;
  #fd: number | null = null;
  #seq = 0;
  #sizeBytes = 0;
  #opts: PresenceEventLogOptions;
  #events = new Map<string, PresenceEvent>();
  #dedupIndex = new Map<string, PresenceEvent>();
  #identities = new Map<string, { eventId: string; dedupKey: string; coalescenceKey: string; missionRefs: string[] }>();
  #fanout = new Map<string, FanoutUnit>(); // unitId -> unit
  #opened = false;
  /** True once the in-memory fold is authoritative (writer-open fold OR a
   *  lock-free read-only fold). Reads never need the writer lock: a
   *  construction-only instance is USABLE (lead ruling: lazy-open; the
   *  exclusive writer is acquired on the first MUTATING operation). */
  #memoryValid = false;
  #lockToken: string | null = null;
  /** F06 discipline (mirrors mission-journal.ts): poisoned after an
   *  uncertain persistence failure — every further write is refused until
   *  the instance is reopened (fail closed). */
  #poisoned = false;
  /** FCL-04 (REV-C-001-10): TERMINAL when the host's close() path
   *  (closeTerminal()) cedes ownership — an instance that ceded
   *  ownership NEVER becomes operational again: NO implicit lazy
   *  writer-open on append, NO re-open, NO compaction rewrite / lock
   *  re-acquisition. (close() alone does NOT terminate: compact()'s
   *  internal close->rewrite->reopen cycle and the failed-open retry
   *  flow stay UNBLOCKED.) */
  #terminalClosed = false;

  constructor(opts: PresenceEventLogOptions) {
    if (!opts || typeof opts.stateDir !== "string" || opts.stateDir.length === 0) {
      throw new PresenceEventLogError("PresenceEventLog requires { stateDir }");
    }
    this.#storeDir = opts.stateDir;
    this.#logPath = path.join(this.#storeDir, "presence-events.jsonl");
    this.#lockPath = path.join(this.#storeDir, "presence-events.lock");
    this.#checkpointPath = path.join(this.#storeDir, "consumption-checkpoint.json");
    this.#fanoutPath = path.join(this.#storeDir, "fanout-units.json");
    this.#opts = opts;
    fs.mkdirSync(this.#storeDir, { recursive: true, mode: 0o700 });
  }

  get logPath(): string { return this.#logPath; }

  // --------------------------------------------------------------------------
  // Lifecycle: exclusive writer + fold + append fd
  // --------------------------------------------------------------------------

  /** Acquire the EXCLUSIVE writer lock (fail closed on ANY existing lock —
   *  B001-LOCK-01 discipline: no automatic stale-lock reclamation), fold the
   *  existing log (deterministic), truncate a torn tail, open the append fd. */
  open(): PresenceEventLogFoldSummary {
    // FCL-04: a TERMINALLY CLOSED instance NEVER becomes operational
    // again (the ownership was ceded — the NEW runtime instance owns
    // the store).
    if (this.#terminalClosed) throw new PresenceLogWriteError("event log TERMINALLY CLOSED (FCL-04; C-W06-R lifecycle): an instance that ceded ownership NEVER re-acquires the writer lock — a NEW instance owns the store");
    if (this.#opened) throw new PresenceLogWriteError("event log already open");
    this.#acquireLock();
    try {
      const { lines, tornTail } = this.#readAndTruncateTornTail();
      const folded = foldEventLines(lines);
      this.#events = folded.events;
      this.#dedupIndex = folded.dedupIndex;
      this.#identities = folded.identities;
      // seq is 1-based for appended events (the journal's -1 seed would make
      // the first append seq 0, which the default list(sinceSeq=0) would skip).
      this.#seq = Math.max(folded.maxSeq, 0);
      this.#loadFanout();
      this.#sizeBytes = fs.existsSync(this.#logPath) ? fs.statSync(this.#logPath).size : 0;
      this.#fd = fs.openSync(this.#logPath, "a");
      this.#opened = true;
      this.#poisoned = false;
      this.#memoryValid = true;
      return {
        events: this.#events.size,
        duplicateDedupKeys: folded.duplicateDedupKeys.length,
        identities: this.#identities.size,
        tornTailTruncated: tornTail,
        maxSeq: this.#seq,
      };
    } catch (err) {
      // Failed open (e.g. mid-file corruption, fail-closed): release the
      // lock we took so a retry/inspection path is not blocked.
      this.close();
      throw err;
    }
  }

  /** Release the fd + remove the lock ONLY when it still carries this
   *  instance's token (never another writer's lock). */
  close(): void {
    // FCL-04 (REV-C-001-10): close() cedes ownership (writer released,
    // lock released) but is NOT by itself TERMINAL — the internal
    // close->rewrite->reopen cycle of compact() (EI-14b/EI-14c) relies
    // on re-opening after close(), and the failed-open release path
    // keeps the retry/inspection flow UNBLOCKED. TERMINAL is set ONLY
    // by closeTerminal() — the host's (gateway) close() path.
    if (this.#fd !== null) { try { fs.closeSync(this.#fd); } catch { /* noop */ } this.#fd = null; }
    this.#opened = false;
    this.#releaseLock();
  }

  /** FCL-04 (REV-C-001-10): TERMINAL close — the host's (gateway)
   *  close() path: cedes ownership AND marks the instance TERMINAL
   *  (even when the writer was NEVER lazily opened) so that NO implicit
   *  writer-open / lock re-acquisition / compaction rewrite can EVER
   *  happen afterwards. (close() alone does NOT terminate: compact()'s
   *  internal close->rewrite->reopen cycle stays intact.) */
  closeTerminal(): void {
    this.close();
    this.#terminalClosed = true;
  }

  /** Release the lock file ONLY when it still carries this instance's token
   *  (never another writer's lock). */
  #releaseLock(): void {
    if (this.#lockToken !== null) {
      const token = this.#lockToken;
      this.#lockToken = null;
      try {
        const current = fs.readFileSync(this.#lockPath, "utf8");
        if (current === token) fs.rmSync(this.#lockPath, { force: true });
      } catch { /* lock gone or unreadable: nothing to release */ }
    }
  }

  #acquireLock(): void {
    const fd = (() => {
      try {
        return fs.openSync(this.#lockPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600);
      } catch (err: any) {
        if (err.code === "EEXIST") {
          throw new PresenceLogLockHeldError("presence event log lock held; open() fails closed (B001-LOCK-01 discipline: no automatic stale-lock reclamation)");
        }
        throw err;
      }
    })();
    try {
      let bootId = "unknown";
      try {
        const uptime = os.uptime();
        bootId = String(Math.floor(Date.now() / 1000) - Math.floor(uptime));
      } catch { /* fallback stays "unknown" */ }
      const token = JSON.stringify({ pid: process.pid, bootId, openedAt: Date.now(), rand: Math.random().toString(36).slice(2) });
      try { fs.writeSync(fd, token); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      this.#lockToken = token;
    } catch (err) {
      try { fs.closeSync(fd); } catch { /* noop */ }
      throw err;
    }
  }

  /** EXPLICIT stale-lock recovery (operator-driven act; open() never calls
   *  it). Removes the lock only when its holder pid is verified dead
   *  (ESRCH); live/unverifiable owners fail closed. Race-safe quarantine
   *  rename + content re-verification (same discipline as MissionJournal). */
  recoverStaleLock(): void {
    let before: string;
    try {
      before = fs.readFileSync(this.#lockPath, "utf8");
    } catch {
      throw new PresenceLogLockHeldError("no lock file present; nothing to recover");
    }
    const holder = parseDeadHolder(before);
    if (!holder) throw new PresenceLogLockHeldError("lock holder is live or unverifiable; recovery refused (fail closed)");
    const quarantine = `${this.#lockPath}.reclaimed-${process.pid}-${Math.random().toString(36).slice(2)}`;
    try {
      fs.renameSync(this.#lockPath, quarantine);
    } catch (renameErr: any) {
      if (renameErr.code === "ENOENT") throw new PresenceLogLockHeldError("lock vanished during recovery; nothing to remove");
      throw new PresenceLogLockHeldError(`explicit lock recovery failed closed: ${String(renameErr)}`);
    }
    let quarantined: string;
    try {
      quarantined = fs.readFileSync(quarantine, "utf8");
    } catch {
      throw new PresenceLogLockHeldError("quarantined lock unreadable after rename; failing closed");
    }
    if (quarantined !== before) {
      throw new PresenceLogLockHeldError("lock replaced during recovery; failing closed");
    }
    try { fs.rmSync(quarantine, { force: true }); } catch { /* quarantine left behind is harmless */ }
  }

  /** Read-only secondary access (B-N04 discipline: inspection-only, never
   *  takes the lock, NEVER mutates the file — a torn tail is not folded). */
  static inspect(storeDir: string): { events: Map<string, PresenceEvent>; dedupIndex: Map<string, PresenceEvent>; identities: EventLogFold["identities"]; maxSeq: number; corrupt: string[] } {
    const logPath = path.join(storeDir, "presence-events.jsonl");
    if (!fs.existsSync(logPath)) {
      return { events: new Map(), dedupIndex: new Map(), identities: new Map(), maxSeq: -1, corrupt: [] };
    }
    const raw = fs.readFileSync(logPath, "utf8");
    const valid: EventLogLine[] = [];
    const corrupt: string[] = [];
    for (const rawLine of raw.split("\n")) {
      const l = rawLine.trimEnd();
      if (!l) continue;
      try { valid.push(validateEventLine(l)); } catch (err) { corrupt.push(String(err)); break; }
    }
    try {
      const folded = foldEventLines(valid);
      return { events: folded.events, dedupIndex: folded.dedupIndex, identities: folded.identities, maxSeq: folded.maxSeq, corrupt };
    } catch (err) {
      corrupt.push(String(err));
      return { events: new Map(), dedupIndex: new Map(), identities: new Map(), maxSeq: -1, corrupt };
    }
  }

  #readAndTruncateTornTail(): { lines: EventLogLine[]; tornTail: boolean } {
    if (!fs.existsSync(this.#logPath)) return { lines: [], tornTail: false };
    const raw = fs.readFileSync(this.#logPath, "utf8");
    const rawLines = raw.split("\n");
    // A torn tail exists ONLY when the file does not end with "\n" (each
    // durable append writes JSON + "\n" under one fsync'd write). A
    // complete-but-INVALID record is NEVER a torn tail: the durable prefix
    // is preserved and open() fails closed (RC-4 discipline).
    const endsWithNewline = raw.endsWith("\n");
    const candidates = endsWithNewline
      ? rawLines.slice(0, -1)
      : rawLines.slice(0, -1).concat(rawLines[rawLines.length - 1]);
    const nonEmpty = candidates.filter((l) => l.trim().length > 0);
    const lines: EventLogLine[] = [];
    let tornTail = false;
    let validByteLen = 0;
    let sawIncompleteTorn = false;
    for (let i = 0; i < nonEmpty.length; i++) {
      const isLast = i === nonEmpty.length - 1;
      const rawLine = nonEmpty[i];
      try {
        lines.push(validateEventLine(rawLine));
        validByteLen += Buffer.byteLength(rawLine, "utf8") + 1; // + "\n"
      } catch (err) {
        if (isLast && !endsWithNewline) {
          let looksTorn = false;
          try { JSON.parse(rawLine); } catch { looksTorn = true; }
          if (looksTorn) {
            tornTail = true;
            sawIncompleteTorn = true;
            break;
          }
        }
        throw new PresenceLogCorruptionError(`corrupt record at line ${i + 1}: ${String(err)}`);
      }
    }
    if (tornTail) {
      // Truncate IN PLACE at the valid prefix offset (never rewrite via
      // openSync(path,"w")); fsync'd; repair failure PROPAGATES (writer
      // refused).
      try {
        this.#opts.failPoint?.("repair:truncate");
        const fd = fs.openSync(this.#logPath, fs.constants.O_RDWR);
        try {
          fs.ftruncateSync(fd, validByteLen);
          fs.fsyncSync(fd);
        } finally { fs.closeSync(fd); }
      } catch (err: any) {
        throw new PresenceLogCorruptionError(`torn-tail repair failed; writer refused: ${String(err)}`);
      }
    }
    return { lines, tornTail: sawIncompleteTorn };
  }

  // --------------------------------------------------------------------------
  // append (EI-4 seq + EI-2 dedup + EI-13 frozen-helper stamp + fsync-before-ack)
  // --------------------------------------------------------------------------

  /** Append ONE normalized event. The input shape is the S-D/S-B/S-C surface:
   *  { kind, source: PresenceEventOriginInput, payload?, dedupKey,
   *  coalescenceKey, causedBy?, oiGenerated?, governed? } (plus optional
   *  eventId / missionRefs). Normalization runs through the FROZEN helpers
   *  only (presence-normalizer.ts); caller causality claims are ignored and
   *  over-depth causedBy THROWS fail-closed (EI-13/EI-14).
   *
   *  DEDUP (EI-2/EI-12): a redelivery of an already-durable dedupKey returns
   *  the SAME PresenceEvent and appends NOTHING (idempotent; the
   *  "10.000 eventi duplicati" defence). The seq + recordedAt are assigned
   *  HERE (the log is the single seq authority), fsync BEFORE the ack. */
  append(input: PresenceEventNormalizeInput): PresenceEvent {
    return this.appendChecked(input).event;
  }

  /** Same as append, but also reports whether the append was a dedup hit. */
  appendChecked(input: PresenceEventNormalizeInput): { event: PresenceEvent; duplicate: boolean } {
    // ONE normalization rule: the frozen-helper pipeline (throws on
    // unknown source class, unauthenticated privileged ingress, empty
    // identity keys, over-depth causality — fail closed, never truncated).
    const draft = normalizePresenceEventDraft(input);

    // LAZY WRITER (lead ruling: construction produces a USABLE instance).
    // The exclusive writer lock is acquired on the first MUTATING operation.
    // A dedup HIT is answered from a lock-free read-only fold first — a
    // retransmission writes NOTHING, so it never needs the lock (a
    // redelivery is a read). A MISS acquires the exclusive writer (fail
    // closed while another writer holds the lock — B001-LOCK-01), re-folds
    // strictly under the lock and re-checks the gate there.
    if (!this.#opened) {
      // FCL-04: NO implicit lazy writer-open on a TERMINALLY CLOSED
      // instance — the store belongs to the NEW runtime instance.
      if (this.#terminalClosed) throw new PresenceLogWriteError("event log TERMINALLY CLOSED (FCL-04; C-W06-R lifecycle): a closed instance NEVER implicitly re-acquires the writer lock — a NEW instance owns the store");
      this.#ensureReadFold();
      const fastHit = this.#dedupGate(draft);
      if (fastHit) return fastHit;
      this.open(); // lazy writer-open: exclusive lock + strict fold + append fd
    } else if (this.#poisoned) {
      throw new PresenceLogWriteError("writer poisoned after uncertain persistence failure; refusing append — reopen required");
    }
    // EI-2/EI-12/EI-16 dedup gate (authoritative under the lock; on an
    // already-open writer this is the single check).
    const gate = this.#dedupGate(draft);
    if (gate) return gate;

    const seq = this.#seq + 1;
    const recordedAt = this.#opts.now ? this.#opts.now() : Date.now();
    const event: PresenceEvent = { ...draft, seq, recordedAt };
    const missionRefs = Array.isArray((input as any).missionRefs)
      ? ((input as any).missionRefs as unknown[]).map((m) => String(m)).filter((m) => m.length > 0)
      : [];

    // Pre-append validation of the SERIALIZED record (one rule: writer == fold).
    const line: EventLogLine = {
      v: PRESENCE_LOG_VERSION,
      seq,
      ts: recordedAt,
      record: "event",
      event,
      ...(missionRefs.length > 0 ? { missionRefs } : {}),
    };
    try {
      validateEventLine(JSON.stringify(line));
    } catch (err) {
      throw new PresenceEventLogError(`pre-append validation failed for ${draft.eventId}: ${String(err)}`);
    }

    // EI-14(c) saturation: compact consumed history first; else fail closed.
    const raw = JSON.stringify(line) + "\n";
    this.#ensureCapacity(Buffer.byteLength(raw, "utf8"), draft.eventId);

    // Serialized append + fsync BEFORE the acknowledgement (EI-4). Any
    // failure poisons the writer (uncertain on-disk state => no further
    // write on this instance).
    try {
      this.#opts.failPoint?.("append:fsync:event");
      if (this.#fd === null || !this.#opened) throw new PresenceLogWriteError("event log not open");
      fs.writeSync(this.#fd, raw);
      this.#opts.failPoint?.("append:postwrite:event");
      fs.fsyncSync(this.#fd);
    } catch (err) {
      this.#poison();
      if (err instanceof PresenceLogWriteError) throw err;
      throw new PresenceLogWriteError(`durable append failed for ${draft.eventId}: ${String(err)}`);
    }
    this.#seq = seq;
    this.#sizeBytes += Buffer.byteLength(raw, "utf8");
    // Mirror into the in-memory state (single serialized writer => the
    // append order IS the fold order).
    this.#events.set(event.eventId, event);
    this.#dedupIndex.set(event.dedupKey, event);
    this.#opts.audit?.({ op: "ingest", detail: `accepted seq=${seq} eventId=${event.eventId} dedupKey=${event.dedupKey}` });
    return { event, duplicate: false };
  }

  /** EI-2/EI-12/EI-16 dedup gate: a redelivery of a durable dedupKey returns
   *  the SAME event and appends NOTHING (idempotent — the "10.000 duplicate
   *  deliveries" defence); a dedupKey retired to an identity tombstone by
   *  compaction, or an eventId collision with a different dedupKey, THROWS
   *  fail-closed (no new action is ever created for a consumed occurrence;
   *  EI-10: no new mutating launch from ambiguous replay). Returns null on
   *  a miss (the append proceeds). */
  #dedupGate(draft: { eventId: string; dedupKey: string }): { event: PresenceEvent; duplicate: boolean } | null {
    const existingDedup = this.#dedupIndex.get(draft.dedupKey);
    if (existingDedup) {
      this.#opts.audit?.({ op: "ingest", detail: `deduped dedupKey=${draft.dedupKey} eventId=${existingDedup.eventId}` });
      return { event: existingDedup, duplicate: true };
    }
    if (this.#identities.has(draft.dedupKey)) {
      const tomb = this.#identities.get(draft.dedupKey)!;
      this.#opts.audit?.({ op: "ingest", detail: `deduped-against-tombstone dedupKey=${draft.dedupKey} eventId=${tomb.eventId}` });
      throw new PresenceLogIdentityError(`dedupKey ${draft.dedupKey} was consumed and retired by compaction (identity retained per EI-16); redelivery REJECTED — no new action for occurrence ${tomb.eventId}`);
    }
    if (this.#events.has(draft.eventId)) {
      throw new PresenceLogIdentityError(`eventId ${draft.eventId} already exists with a different dedupKey — identity collision (fail closed)`);
    }
    return null;
  }

  #ensureCapacity(rawBytes: number, eventId: string): void {
    const max = this.#opts.maxBytes ?? PRESENCE_LOG_DEFAULT_MAX_BYTES;
    if (max <= 0) return;
    if (this.#sizeBytes + rawBytes <= max) return;
    // EI-14(c): first compact consumed history, then re-check ONCE. An
    // unconsumed backlog that still cannot fit => FAIL CLOSED (backpressure
    // on producers, never silent loss).
    const consumed = this.#consumedSeq();
    this.#opts.audit?.({ op: "saturation", detail: `log at ${this.#sizeBytes} bytes (max ${max}); attempting compaction before appending ${eventId}` });
    if (consumed > 0) {
      try {
        // compact() closes the writer, rewrites atomically and re-opens it
        // (when it was open) — do NOT open() again here (double-open refused).
        this.compact({ beforeSeq: consumed });
      } catch (err) {
        throw new PresenceLogSaturatedError(`saturation compaction failed; ingestion fails closed for ${eventId}: ${String(err)}`);
      }
      if (this.#sizeBytes + rawBytes > max) {
        throw new PresenceLogSaturatedError(`event log saturated (unconsumed backlog >= ${max} bytes); append of ${eventId} FAILS CLOSED (EI-14c) — backpressure on producers, never silent loss`);
      }
      return;
    }
    throw new PresenceLogSaturatedError(`event log saturated (no consumed history to compact; max ${max} bytes); append of ${eventId} FAILS CLOSED (EI-14c)`);
  }

  // --------------------------------------------------------------------------
  // Read surface (S-B attention scheduler + S-C control plane consume these)
  // --------------------------------------------------------------------------

  /** Events in seq order, filtered by opts. sinceSeq is EXCLUSIVE (events
   *  with seq > sinceSeq). */
  list(opts: PresenceEventListOptions = {}): PresenceEvent[] {
    this.#ensureReadFold();
    const since = opts.sinceSeq ?? 0;
    const out: PresenceEvent[] = [];
    for (const ev of this.#events.values()) {
      if (ev.seq <= since) continue;
      if (opts.kind !== undefined && ev.kind !== opts.kind) continue;
      if (opts.coalescenceKey !== undefined && ev.coalescenceKey !== opts.coalescenceKey) continue;
      out.push(ev);
    }
    out.sort((a, b) => a.seq - b.seq);
    if (opts.limit !== undefined && opts.limit >= 0 && out.length > opts.limit) return out.slice(0, opts.limit);
    return out;
  }

  /** Exact occurrence lookup (EI-12 eventId identity). null when absent. */
  get(eventId: string): PresenceEvent | null {
    this.#ensureReadFold();
    return this.#events.get(String(eventId)) ?? null;
  }

  /** EI-16 visibility: identity keys retained by compaction (dedup window). */
  identityFor(dedupKey: string): { eventId: string; dedupKey: string; coalescenceKey: string; missionRefs: string[] } | null {
    this.#ensureReadFold();
    return this.#identities.get(String(dedupKey)) ?? null;
  }

  currentSeq(): number {
    this.#ensureReadFold();
    return this.#seq;
  }

  // --------------------------------------------------------------------------
  // Consumption (EI-4/EI-5 checkpoint + EI-9 per-(eventId,watchId) units)
  // --------------------------------------------------------------------------

  /** EI-9: mark ONE (eventId, watchId) fan-out unit consumed. Completion of
   *  event 12 NEVER implies completion of pending event 11; an event is
   *  consumed only when ALL its units are complete (or explicitly skipped
   *  with a durable record). Idempotent per unit. */
  markConsumed(eventId: string, watchId: string, skipped = false, skippedReason?: string): FanoutUnit {
    this.#ensureWriter("markConsumed");
    const eid = requireNonEmpty(eventId, "eventId");
    const wid = requireNonEmpty(watchId, "watchId");
    const unitId = eid + "|" + wid;
    const now = this.#now();
    let unit = this.#fanout.get(unitId);
    if (!unit) {
      // The unit is created at first consumption record (membership itself
      // is snapshotted at dispatch — see dispatchFanOut / EI-15).
      unit = { unitId, eventId: eid, watchId: wid, state: "pending", updatedAt: now };
      this.#fanout.set(unitId, unit);
    }
    if (unit.state !== "pending") {
      // Idempotent: re-marking a settled unit is a no-op returning the
      // durable record.
      this.#persistFanout();
      return unit;
    }
    if (skipped) {
      unit.state = "skipped";
      unit.skippedReason = requireNonEmpty(skippedReason, "skippedReason");
    } else {
      unit.state = "completed";
    }
    unit.updatedAt = now;
    this.#persistFanout();
    this.#opts.audit?.({ op: "consumption", detail: `unit ${unitId} -> ${unit.state}` });
    return unit;
  }

  /** EI-9: the consumption records of one event (deterministic order:
   *  unitId). Includes pending units — an event is fully consumed only when
   *  EVERY unit is completed/skipped (see isEventConsumed). Usable on a
   *  construction-only instance (lock-free read-only fold: reads never take
   *  the writer lock — B-N04 secondary-access discipline). */
  consumedUnits(eventId: string): FanoutUnit[] {
    this.#ensureReadFold();
    return this.#unitsFor(String(eventId));
  }

  /** ALL fan-out units of one event (deterministic order: unitId), pending
   *  units included. */
  #unitsFor(eventId: string): FanoutUnit[] {
    const eid = String(eventId);
    return [...this.#fanout.values()].filter((u) => u.eventId === eid).sort((a, b) => (a.unitId < b.unitId ? -1 : 1));
  }

  /** EI-9 consumption completion: TRUE only when the event has at least one
   *  unit and ALL units are completed/skipped. */
  isEventConsumed(eventId: string): boolean {
    this.#ensureReadFold();
    const units = this.#unitsFor(String(eventId));
    if (units.length === 0) return false;
    return units.every((u) => u.state === "completed" || u.state === "skipped");
  }

  /** EI-9/EI-15: create the (eventId,watchId) fan-out units from the CURRENT
   *  watch-membership snapshot. Membership is CLOSED at dispatch: units are
   *  persisted atomically; later calls with the same event NEVER add units
   *  to an existing dispatch, and a watch created after a restart is not a
   *  recipient of historical events (it can only appear in FUTURE
   *  dispatches). Returns the unit ids of this dispatch. */
  dispatchFanOut(input: { eventId: string; watchIds: readonly string[] }): readonly string[] {
    this.#ensureWriter("dispatchFanOut");
    const eventId = requireNonEmpty(input.eventId, "eventId");
    if (!this.#events.has(eventId)) {
      throw new PresenceEventLogError(`dispatchFanOut: unknown eventId ${eventId} (the event must be durable BEFORE fan-out)`);
    }
    if (!Array.isArray(input.watchIds) || input.watchIds.length === 0) {
      throw new PresenceEventLogError("dispatchFanOut requires at least one watchId");
    }
    const now = this.#now();
    const created: string[] = [];
    for (const watchId of input.watchIds) {
      const wid = requireNonEmpty(watchId, "watchId");
      const unitId = eventId + "|" + wid;
      if (this.#fanout.has(unitId)) {
        // Membership CLOSED: an existing unit keeps its identity + state.
        created.push(unitId);
        continue;
      }
      this.#fanout.set(unitId, { unitId, eventId, watchId: wid, state: "pending", updatedAt: now });
      created.push(unitId);
    }
    this.#persistFanout();
    this.#opts.audit?.({ op: "fanout", detail: `dispatched ${created.length} unit(s) for ${eventId} (membership CLOSED at dispatch, EI-15)` });
    return created;
  }

  #loadFanout(): void {
    this.#fanout = new Map();
    try {
      if (!fs.existsSync(this.#fanoutPath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.#fanoutPath, "utf8")) as { version?: number; units?: FanoutUnit[] };
      if (parsed.version !== PRESENCE_LOG_VERSION || !Array.isArray(parsed.units)) {
        throw new PresenceLogCorruptionError("fanout store has an unsupported shape");
      }
      for (const u of parsed.units) {
        if (!isObj(u) || typeof u.unitId !== "string" || typeof u.eventId !== "string" || typeof u.watchId !== "string") {
          throw new PresenceLogCorruptionError("fanout unit is malformed");
        }
        if (!["pending", "completed", "skipped"].includes(u.state as string)) {
          throw new PresenceLogCorruptionError("fanout unit state is invalid");
        }
        this.#fanout.set(u.unitId, u as FanoutUnit);
      }
    } catch (err) {
      if (err instanceof PresenceLogCorruptionError) throw err;
      throw new PresenceLogCorruptionError(`fanout store unreadable (fail closed): ${String(err)}`);
    }
  }

  #persistFanout(): void {
    atomicWrite(this.#fanoutPath, JSON.stringify({ version: PRESENCE_LOG_VERSION, units: [...this.#fanout.values()] }, null, 2), 0o600);
  }

  // --------------------------------------------------------------------------
  // Consumption checkpoint (seq-based catch-up start, EI-5)
  // --------------------------------------------------------------------------

  /** Record the last-consumed seq (atomic JSON; fsync-before-ack). The
   *  canonical catch-up start point (EI-5): consumers resume FROM here. */
  recordConsumed(seq: number): void {
    this.#ensureWriter("recordConsumed");
    if (!Number.isInteger(seq) || seq < 0) throw new PresenceEventLogError("consumed seq must be a non-negative integer");
    if (seq > this.#seq) throw new PresenceEventLogError(`consumed seq ${seq} exceeds the log seq ${this.#seq}`);
    atomicWrite(this.#checkpointPath, JSON.stringify({ version: PRESENCE_LOG_VERSION, lastConsumedSeq: seq, updatedAt: this.#now() }, null, 2), 0o600);
  }

  /** The persisted consumption checkpoint (0 when absent). */
  consumedSeq(): number {
    return this.#consumedSeq();
  }

  #consumedSeq(): number {
    try {
      if (!fs.existsSync(this.#checkpointPath)) return 0;
      const parsed = JSON.parse(fs.readFileSync(this.#checkpointPath, "utf8")) as { lastConsumedSeq?: unknown };
      if (Number.isInteger(parsed.lastConsumedSeq) && (parsed.lastConsumedSeq as number) >= 0) return parsed.lastConsumedSeq as number;
    } catch { /* unreadable checkpoint: treat as 0 (re-delivery is idempotent) */ }
    return 0;
  }


  // --------------------------------------------------------------------------
  // Compaction (EI-14b/EI-16): compact-and-audit, identity PRESERVED
  // --------------------------------------------------------------------------

  /** Retire fully-consumed history older than `beforeSeq` into IDENTITY
   *  tombstones (EI-16): dedupKey/eventId/coalescenceKey (+ missionRefs) of
   *  retired events are preserved, so replay detection and recovery keys
   *  survive. Events whose eventId is in `retainEventIds`, or whose
   *  missionRefs intersect `retainMissionRefs` (unresolved contributions,
   *  PO-3/PO-10/PO-11), are NEVER retired. Full events at seq > beforeSeq
   *  are kept as-is.
   *
   *  The writer is closed first (the file is rewritten atomically: temp +
   *  fsync + rename); when it was open it is re-opened automatically. */
  compact(opts: { beforeSeq?: number; retainEventIds?: readonly string[]; retainMissionRefs?: readonly string[] } = {}): CompactionReport {
    // FCL-04 (REV-C-001-10): a TERMINALLY CLOSED instance NEVER rewrites
    // and NEVER re-acquires the writer lock (the store belongs to the
    // NEW runtime instance).
    if (this.#terminalClosed) throw new PresenceLogWriteError("event log TERMINALLY CLOSED (FCL-04; C-W06-R lifecycle): compaction is REFUSED — the instance NEVER re-acquires the writer lock");
    const cutoff = opts.beforeSeq ?? 0;
    if (!Number.isInteger(cutoff) || cutoff < 0) throw new PresenceEventLogError("compact beforeSeq must be a non-negative integer");
    const retainEvents = new Set(opts.retainEventIds ?? []);
    const retainMissions = new Set(opts.retainMissionRefs ?? []);
    const wasOpened = this.#opened;
    if (wasOpened) this.close();
    else this.#acquireLock(); // writer discipline for the rewrite (fail closed while held)
    try {
      if (!fs.existsSync(this.#logPath)) {
        return { linesBefore: 0, linesAfter: 0, retiredToIdentity: 0, retainedFull: 0, identitiesRetained: 0 };
      }
      // Strict read: a corrupt log is NOT compacted (fail closed; the
      // durable prefix stays byte-for-byte preserved).
      const raw = fs.readFileSync(this.#logPath, "utf8");
      const lines: EventLogLine[] = [];
      for (const rawLine of raw.split("\n")) {
        const l = rawLine.trimEnd();
        if (!l) continue;
        lines.push(validateEventLine(l));
      }
      const out: EventLogLine[] = [];
      let retired = 0;
      let retainedFull = 0;
      for (const line of lines) {
        if (line.record === "identity" || line.seq > cutoff) {
          out.push(line);
          retainedFull++;
          continue;
        }
        const ev = line.event as PresenceEvent;
        const refs = Array.isArray(line.missionRefs) ? line.missionRefs : [];
        const missionKeep = refs.some((r) => retainMissions.has(r));
        if (retainEvents.has(ev.eventId) || missionKeep) {
          out.push(line);
          retainedFull++;
          continue;
        }
        // EI-16 identity tombstone: the keys that make replay detection and
        // recovery possible are NEVER dropped.
        out.push({
          v: PRESENCE_LOG_VERSION,
          seq: line.seq,
          ts: line.ts,
          record: "identity",
          eventId: ev.eventId,
          dedupKey: ev.dedupKey,
          coalescenceKey: ev.coalescenceKey,
          ...(refs.length > 0 ? { missionRefs: refs } : {}),
        });
        retired++;
      }
      const body = out.map((l) => JSON.stringify(l)).join("\n") + (out.length > 0 ? "\n" : "");
      atomicWrite(this.#logPath, body, 0o600);
      const identitiesRetained = out.filter((l) => l.record === "identity").length;
      this.#opts.audit?.({ op: "compaction", detail: `retired ${retired} consumed event(s) to identity tombstones; retained ${retainedFull} line(s); cutoff seq=${cutoff}` });
      return { linesBefore: lines.length, linesAfter: out.length, retiredToIdentity: retired, retainedFull, identitiesRetained };
    } catch (err) {
      throw new PresenceLogWriteError(`compaction failed (log untouched): ${String(err)}`);
    } finally {
      if (wasOpened) this.open();
      else this.#releaseLock();
    }
  }

  // --------------------------------------------------------------------------
  // Internals
  // --------------------------------------------------------------------------

  /** Writer gate (lazy-open, lead ruling): the exclusive writer is acquired
   *  on the first MUTATING operation; an already-open poisoned writer still
   *  fails closed (F06: reopen required). */
  #ensureWriter(op: string): void {
    if (this.#opened) {
      if (this.#poisoned) throw new PresenceLogWriteError(`writer poisoned after uncertain persistence failure; refusing ${op} — reopen required`);
      return;
    }
    this.open(); // lazy writer-open: exclusive lock + strict fold + append fd
  }

  /** Reader gate: reads NEVER take the writer lock (B-N04 read-only
   *  secondary discipline — the writer lock guards MUTATION only). The
   *  in-memory fold is authoritative once an open() or a read-only fold has
   *  run; a construction-only instance folds lock-free on first read. */
  #ensureReadFold(): void {
    if (this.#opened || this.#memoryValid) return;
    this.#readFoldReadOnly();
    this.#memoryValid = true;
  }

  /** Lock-free, NON-MUTATING fold (B-N04 inspection-grade access): a torn
   *  tail is SKIPPED (never truncated — truncation is a writer act under
   *  the lock); a complete but corrupt record still fails closed. */
  #readFoldReadOnly(): void {
    this.#events = new Map();
    this.#dedupIndex = new Map();
    this.#identities = new Map();
    this.#seq = 0;
    if (fs.existsSync(this.#logPath)) {
      const raw = fs.readFileSync(this.#logPath, "utf8");
      const endsWithNewline = raw.endsWith("\n");
      const rawLines = raw.split("\n");
      const candidates = endsWithNewline ? rawLines.slice(0, -1) : rawLines;
      const lines: EventLogLine[] = [];
      for (let i = 0; i < candidates.length; i++) {
        const l = candidates[i].trimEnd();
        if (!l) continue;
        try {
          lines.push(validateEventLine(l));
        } catch (err) {
          const isLastIncomplete = !endsWithNewline && i === candidates.length - 1;
          if (isLastIncomplete) {
            let looksTorn = false;
            try {
              JSON.parse(l);
            } catch {
              looksTorn = true;
            }
            if (looksTorn) break; // torn tail: skipped, NEVER truncated on a read
          }
          throw new PresenceLogCorruptionError(`corrupt record at line ${i + 1}: ${String(err)}`);
        }
      }
      const folded = foldEventLines(lines);
      this.#events = folded.events;
      this.#dedupIndex = folded.dedupIndex;
      this.#identities = folded.identities;
      this.#seq = Math.max(folded.maxSeq, 0);
    }
    this.#loadFanout();
  }

  /** F06 discipline (mirrors mission-journal.ts): an uncertain persistence
   *  failure poisons the writer — every further write is refused until the
   *  instance is reopened. */
  #poison(): void { this.#poisoned = true; }

  #now(): number { return this.#opts.now ? this.#opts.now() : Date.now(); }
}

// ============================================================================
// Small pure helpers
// ============================================================================

function requireNonEmpty(v: unknown, field: string): string {
  if (typeof v !== "string" || v.length === 0) throw new PresenceEventLogError(`${field} must be a non-empty string`);
  return v;
}

function parseDeadHolder(contents: string): string | null {
  try {
    const holder = JSON.parse(contents) as { pid?: number; bootId?: string };
    if (!Number.isInteger(holder.pid)) return null;
    try {
      process.kill(holder.pid as number, 0);
      return null; // alive: never steal
    } catch (e: any) {
      if (e && (e.code === "ESRCH" || e.code === "ESrch")) return contents; // verifiably dead
      return null; // EPERM etc: unverifiable -> fail closed
    }
  } catch { return null; }
}
