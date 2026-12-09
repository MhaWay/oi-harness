// B-001 Durable Storage Foundation (Tranche B) — ISOLATED CORE ONLY.
//
// Work order B-001 (GPT REV-B-DMR-RFC-02): journal schema + validation,
// durable serialized writer, writer ownership/recovery, deterministic fold,
// versioned checkpoint contracts, mission/effect state machines.
// FORBIDDEN here: Control Kernel integration, automatic resume, production
// deployment, Tranche A RC1 modification, new dependencies.
//
// Binding implementation notes integrated: B-N01 (recoverable references +
// integrity + fail-closed), B-N02 (transport != effect settlement), B-N03
// (stable dispatchKey, ephemeral invocationId never persisted, no dedup
// solely from keys), B-N04 (exclusive writer, race-safe stale-lock recovery,
// fail-closed persistence, read-only secondary process), B-N05 (P0: budget
// never increased after restart; consumed budget persisted before
// execution), B-N06 (authorized explicit resume only).

import * as fs from "node:fs";
import * as path from "node:path";

export const JOURNAL_VERSION = 1;
export const CHECKPOINT_MAX_VERSION = 1;

export type JournalKind =
  | "opened"
  | "dispatch_intent"
  | "dispatch_settled"
  | "effect_settled"
  | "quarantined"
  | "checkpoint"
  | "resumed"
  | "closed";

export type EffectClass = "idempotent" | "non_idempotent" | "unknown";
export type TransportOutcome = "ok" | "error" | "timeout" | "unknown";
export type EffectState = "applied" | "not_applied";

export interface MissionBudgets {
  stepsConsumed: number;
  toolCallsConsumed: number;
  elapsedBudgetMs: number;
  stagnationEpisodes: number;
}

export interface CheckpointPayload {
  version: number;
  goalRef: { sessionId: string; turnCount: number };
  progress: { turnsCompleted: number; lastObservedAt: number };
  budgets: MissionBudgets;
  remainingWork: { pendingIntents: string[]; openDirectives: number };
  deadlineAt: number;
}

export interface JournalLine {
  v: number;
  seq: number;
  ts: number;
  kind: JournalKind;
  missionId: string;
  payload: Record<string, any>;
}

export class JournalError extends Error {}
export class JournalValidationError extends JournalError {}
export class JournalCorruptionError extends JournalError {}
export class JournalWriteError extends JournalError {}
export class LockHeldError extends JournalError {}
export class IllegalTransitionError extends JournalError {}
export class AuthorityDeniedError extends JournalError {}
export class CheckpointTooNewError extends JournalError {}

// ---------------------------------------------------------------------------
// Schema validation (B-N01: integrity validation, fail closed)
// ---------------------------------------------------------------------------

const KINDS: ReadonlySet<string> = new Set<JournalKind>([
  "opened", "dispatch_intent", "dispatch_settled", "effect_settled",
  "quarantined", "checkpoint", "resumed", "closed",
]);

function isObj(x: unknown): x is Record<string, any> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function need(cond: boolean, msg: string): void {
  if (!cond) throw new JournalValidationError(msg);
}

export function validateLine(raw: string): JournalLine {
  let line: unknown;
  try {
    line = JSON.parse(raw);
  } catch {
    throw new JournalValidationError("line is not valid JSON");
  }
  need(isObj(line), "line is not an object");
  need(line.v === JOURNAL_VERSION, `unsupported journal version ${String(line.v)}`);
  need(Number.isInteger(line.seq) && (line.seq as number) >= 0, "seq must be a non-negative integer");
  need(Number.isFinite(line.ts), "ts must be finite");
  need(typeof line.missionId === "string" && (line.missionId as string).length > 0, "missionId required");
  need(typeof line.kind === "string" && KINDS.has(line.kind), `unknown kind ${String(line.kind)}`);
  need(isObj(line.payload), "payload must be an object");
  const p = line.payload;
  switch (line.kind) {
    case "opened":
      need(typeof p.sessionId === "string", "opened.sessionId");
      need(typeof p.principalId === "string", "opened.principalId");
      need(typeof p.runId === "string", "opened.runId");
      need(Number.isFinite(p.deadlineAt), "opened.deadlineAt");
      need(typeof p.contextHash === "string", "opened.contextHash");
      break;
    case "dispatch_intent":
      need(typeof p.dispatchKey === "string" && (p.dispatchKey as string).length > 0, "dispatch_intent.dispatchKey");
      need(Number.isInteger(p.turn), "dispatch_intent.turn");
      need(typeof p.toolName === "string", "dispatch_intent.toolName");
      need(typeof p.argsHash === "string", "dispatch_intent.argsHash");
      need(p.effectClass === "idempotent" || p.effectClass === "non_idempotent" || p.effectClass === "unknown", "dispatch_intent.effectClass");
      need(typeof p.verificationLevel === "string", "dispatch_intent.verificationLevel");
      break;
    case "dispatch_settled":
      need(typeof p.dispatchKey === "string", "dispatch_settled.dispatchKey");
      need(p.transportOutcome === "ok" || p.transportOutcome === "error" || p.transportOutcome === "timeout" || p.transportOutcome === "unknown", "dispatch_settled.transportOutcome");
      need(typeof p.verificationLevel === "string", "dispatch_settled.verificationLevel");
      break;
    case "effect_settled":
      need(typeof p.dispatchKey === "string", "effect_settled.dispatchKey");
      need(p.effectState === "applied" || p.effectState === "not_applied", "effect_settled.effectState");
      need(typeof p.verifiedBy === "string" && (p.verifiedBy as string).length > 0, "effect_settled.verifiedBy");
      break;
    case "quarantined":
      need(p.reason === "effect_unknown" || p.reason === "journal_inconsistent" || p.reason === "checkpoint_invalid", "quarantined.reason");
      break;
    case "checkpoint": {
      // B-N01/B-N05: versioned checkpoint contract.
      need(Number.isInteger(p.version), "checkpoint.version");
      need((p.version as number) >= 1, "checkpoint.version >= 1");
      if ((p.version as number) > CHECKPOINT_MAX_VERSION) throw new CheckpointTooNewError(`checkpoint version ${p.version} > supported ${CHECKPOINT_MAX_VERSION}`);
      need(isObj(p.goalRef) && typeof p.goalRef.sessionId === "string" && Number.isInteger(p.goalRef.turnCount), "checkpoint.goalRef");
      need(isObj(p.progress) && Number.isInteger(p.progress.turnsCompleted) && Number.isFinite(p.progress.lastObservedAt), "checkpoint.progress");
      need(isObj(p.budgets) && Number.isInteger(p.budgets.stepsConsumed) && Number.isInteger(p.budgets.toolCallsConsumed) && Number.isFinite(p.budgets.elapsedBudgetMs) && Number.isInteger(p.budgets.stagnationEpisodes), "checkpoint.budgets");
      need(isObj(p.remainingWork) && Array.isArray(p.remainingWork.pendingIntents) && Number.isInteger(p.remainingWork.openDirectives), "checkpoint.remainingWork");
      need(Number.isFinite(p.deadlineAt), "checkpoint.deadlineAt absolute");
      break;
    }
    case "resumed":
      need(Number.isInteger(p.resumeEpoch) && (p.resumeEpoch as number) >= 1, "resumed.resumeEpoch");
      need(p.byOperator === true, "resumed requires byOperator=true (B-N06: startup never resumes)");
      break;
    case "closed":
      need(typeof p.terminalReason === "string" && (p.terminalReason as string).length > 0, "closed.terminalReason");
      break;
  }
  return line as JournalLine;
}

// ---------------------------------------------------------------------------
// State machine (RFC-DMR-5) — mission + dispatch/effect lifecycles
// ---------------------------------------------------------------------------

export type MissionStatus =
  | "OPEN"                // opened, no dispatch intent yet
  | "RUNNING"             // at least one durable intent
  | "UNRESOLVED"          // intent without effect settlement (recovery view)
  | "QUARANTINED"
  | "CLOSED"
  | "JOURNAL_INCONSISTENT";

export interface DispatchState {
  dispatchKey: string;
  effectClass: EffectClass;
  transportSettled: boolean;
  transportOutcome?: TransportOutcome;
  effectSettled: boolean;
  effectState?: EffectState;
  verifiedBy?: string;
}

export interface MissionState {
  missionId: string;
  status: MissionStatus;
  sessionId?: string;
  principalId?: string;
  runId?: string;
  deadlineAt?: number;
  contextHash?: string;
  resumeEpoch: number;
  lastCheckpoint?: CheckpointPayload;
  /** B-N05: consumed-budget deltas persisted with intents BEFORE execution. */
  consumedDelta: { steps: number; toolCalls: number };
  dispatches: Map<string, DispatchState>;
  terminalReason?: string;
}

function emptyMission(missionId: string): MissionState {
  return { missionId, status: "OPEN", resumeEpoch: 0, consumedDelta: { steps: 0, toolCalls: 0 }, dispatches: new Map() };
}

/**
 * Apply a single validated line to a mission state. Throws
 * IllegalTransitionError on illegal transitions; CheckpointTooNewError for
 * unsupported checkpoint versions (fail-closed, B-N01).
 */
export function applyLine(m: MissionState, line: JournalLine): void {
  const p = line.payload;
  switch (line.kind) {
    case "opened": {
      if (m.status !== "OPEN") throw new IllegalTransitionError("opened on non-OPEN mission");
      m.sessionId = p.sessionId;
      m.principalId = p.principalId;
      m.runId = p.runId;
      m.deadlineAt = p.deadlineAt;
      m.contextHash = p.contextHash;
      break;
    }
    case "dispatch_intent": {
      if (m.status !== "OPEN" && m.status !== "RUNNING") throw new IllegalTransitionError("dispatch_intent on non-live mission");
      const key = p.dispatchKey as string;
      if (m.dispatches.has(key)) throw new IllegalTransitionError(`duplicate dispatchKey ${key}`);
      m.dispatches.set(key, { dispatchKey: key, effectClass: p.effectClass as EffectClass, transportSettled: false, effectSettled: false });
      // B-N05: consumed-budget delta persisted BEFORE execution, with intent.
      const delta = p.consumedDelta;
      if (isObj(delta)) {
        if (Number.isInteger(delta.steps)) m.consumedDelta.steps += delta.steps;
        if (Number.isInteger(delta.toolCalls)) m.consumedDelta.toolCalls += delta.toolCalls;
      }
      m.status = "RUNNING";
      break;
    }
    case "dispatch_settled": {
      if (m.status !== "RUNNING") throw new IllegalTransitionError("dispatch_settled on non-RUNNING mission");
      const d = m.dispatches.get(p.dispatchKey as string);
      if (!d) throw new IllegalTransitionError("dispatch_settled without intent");
      if (d.transportSettled) throw new IllegalTransitionError("dispatch_settled twice");
      d.transportSettled = true;
      d.transportOutcome = p.transportOutcome as TransportOutcome;
      break;
    }
    case "effect_settled": {
      // B-N02: transport settlement does NOT establish effect settlement;
      // the effect record stands alone with explicit verification.
      if (m.status !== "RUNNING") throw new IllegalTransitionError("effect_settled on non-RUNNING mission");
      const d = m.dispatches.get(p.dispatchKey as string);
      if (!d) throw new IllegalTransitionError("effect_settled without intent");
      if (d.effectSettled) throw new IllegalTransitionError("effect_settled twice");
      d.effectSettled = true;
      d.effectState = p.effectState as EffectState;
      d.verifiedBy = p.verifiedBy;
      break;
    }
    case "quarantined": {
      if (m.status === "CLOSED" || m.status === "JOURNAL_INCONSISTENT") throw new IllegalTransitionError("quarantine on terminal mission");
      m.status = "QUARANTINED";
      break;
    }
    case "checkpoint": {
      if (m.status === "CLOSED" || m.status === "QUARANTINED" || m.status === "JOURNAL_INCONSISTENT") throw new IllegalTransitionError("checkpoint on terminal mission");
      m.lastCheckpoint = p as unknown as CheckpointPayload;
      break;
    }
    case "resumed": {
      if (m.status !== "OPEN" && m.status !== "RUNNING" && m.status !== "UNRESOLVED") throw new IllegalTransitionError("resume on non-resumable mission");
      m.resumeEpoch = Math.max(m.resumeEpoch, p.resumeEpoch as number);
      break;
    }
    case "closed": {
      if (m.status === "CLOSED" || m.status === "JOURNAL_INCONSISTENT") throw new IllegalTransitionError("double close");
      m.status = "CLOSED";
      m.terminalReason = p.terminalReason as string;
      break;
    }
  }
}

/**
 * Deterministic fold of journal lines (RC-1): a pure function of the prefix.
 * Per-line failures mark only the affected mission JOURNAL_INCONSISTENT
 * (fail-closed, RC-4); other missions keep folding. The RC-2 UNRESOLVED
 * classification is a recovery-VIEW only — the fold never writes.
 */
export function foldLines(lines: JournalLine[]): { missions: Map<string, MissionState>; inconsistent: string[] } {
  const missions = new Map<string, MissionState>();
  const inconsistent: string[] = [];
  for (const line of lines) {
    let m = missions.get(line.missionId);
    if (!m) { m = emptyMission(line.missionId); missions.set(line.missionId, m); }
    try {
      applyLine(m, line);
    } catch (err) {
      inconsistent.push(line.missionId);
      m.status = "JOURNAL_INCONSISTENT";
      if (err instanceof CheckpointTooNewError) m.terminalReason = "checkpoint_invalid";
    }
  }
  // RC-2: intent without effect settlement on a live mission -> UNRESOLVED.
  for (const m of missions.values()) {
    if (m.status === "RUNNING") {
      const unresolved = [...m.dispatches.values()].some((d) => !d.effectSettled);
      if (unresolved) m.status = "UNRESOLVED";
    }
  }
  return { missions, inconsistent };
}

// ---------------------------------------------------------------------------
// Writer (RFC-DMR-2 / B-N04) — exclusive ownership, serialized durable appends
// ---------------------------------------------------------------------------

export interface MissionJournalOptions {
  /** Test seam: invoked before each durable write with an op name; throwing
   *  aborts the write (fail-closed). */
  failPoint?: (op: string) => void;
  /** Test seam: clock. */
  now?: () => number;
  /** B-N06/B-N05 seam: live authority re-acquisition check performed at
   *  dispatchIntent and resume; false denies with `authority_lost`. */
  authorityFor?: (missionId: string) => boolean;
}

export interface FoldResult {
  missions: Map<string, MissionState>;
  tornTailTruncated: boolean;
  inconsistent: string[];
}

export class MissionJournal {
  #dir: string;
  #journalPath: string;
  #lockPath: string;
  #fd: number | null = null;
  #seq = 0;
  #opts: MissionJournalOptions;
  #missions = new Map<string, MissionState>();
  #opened = false;

  constructor(stateDir: string, opts: MissionJournalOptions = {}) {
    this.#dir = path.join(stateDir, "missions");
    this.#journalPath = path.join(this.#dir, "journal.jsonl");
    this.#lockPath = path.join(this.#dir, "journal.lock");
    this.#opts = opts;
  }

  get journalPath(): string { return this.#journalPath; }

  /** Acquire the EXCLUSIVE writer lock (race-safe stale recovery: a lock is
   *  reclaimed only after the owning pid is verified dead), then fold the
   *  existing journal and open the append file descriptor. */
  open(): FoldResult {
    if (this.#opened) throw new JournalWriteError("journal already open");
    fs.mkdirSync(this.#dir, { recursive: true });
    this.#acquireLock();
    try {
      const { lines, tornTail } = this.#readAndTruncateTornTail();
      const folded = foldLines(lines);
      this.#missions = folded.missions;
      this.#seq = lines.reduce((mx, l) => Math.max(mx, l.seq), -1);
      this.#fd = fs.openSync(this.#journalPath, "a");
      this.#opened = true;
      return { missions: this.#missions, tornTailTruncated: tornTail, inconsistent: folded.inconsistent };
    } catch (err) {
      // Failed open (e.g. mid-file corruption, fail-closed): release the
      // lock we took so a retry/inspection path is not blocked.
      this.close();
      throw err;
    }
  }

  close(): void {
    if (this.#fd !== null) { try { fs.closeSync(this.#fd); } catch { /* noop */ } this.#fd = null; }
    this.#opened = false;
    try { fs.rmSync(this.#lockPath, { force: true }); } catch { /* noop */ }
  }

  #acquireLock(): void {
    const token = JSON.stringify({ pid: process.pid, bootId: Math.random().toString(36).slice(2), openedAt: Date.now() });
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fd = fs.openSync(this.#lockPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600);
        try { fs.writeSync(fd, token); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
        return;
      } catch (err: any) {
        if (err.code !== "EEXIST") throw err;
        // B-N04 race-safe stale-lock recovery: reclaim ONLY when the owning
        // pid is verifiably dead. A live (or unverifiable) owner is never
        // stolen -> LockHeldError; the caller degrades to read-only
        // inspection (MissionJournal.inspect).
        let holderDead = false;
        try {
          const holder = JSON.parse(fs.readFileSync(this.#lockPath, "utf8")) as { pid?: number };
          if (Number.isInteger(holder.pid)) {
            try { process.kill(holder.pid as number, 0); } catch (e: any) {
              if (e && e.code === "ESRCH") holderDead = true;
            }
          }
        } catch { /* unreadable lock: fail closed rather than steal */ }
        if (!holderDead) throw new LockHeldError("journal lock held by a live process");
        fs.rmSync(this.#lockPath, { force: true });
      }
    }
    throw new LockHeldError("journal lock could not be acquired");
  }

  /** Read-only secondary access (B-N04: the second process runs
   *  inspection-only). Never takes the lock; NEVER mutates the file (no
   *  truncation — a torn tail is simply not folded). */
  static inspect(stateDir: string): FoldResult {
    const journalPath = path.join(stateDir, "missions", "journal.jsonl");
    if (!fs.existsSync(journalPath)) return { missions: new Map(), tornTailTruncated: false, inconsistent: [] };
    const raw = fs.readFileSync(journalPath, "utf8");
    const valid: JournalLine[] = [];
    let corrupt = false;
    for (const rawLine of raw.split("\n")) {
      const l = rawLine.trimEnd();
      if (!l) continue;
      try { valid.push(validateLine(l)); } catch { corrupt = true; break; }
    }
    const folded = foldLines(valid);
    if (corrupt) {
      // Fail closed on inspection: everything from the first invalid record
      // on is unknown; report it rather than trusting a partial fold.
      return { missions: folded.missions, tornTailTruncated: false, inconsistent: ["<inspection-stopped-at-corrupt-record>"] };
    }
    return { missions: folded.missions, tornTailTruncated: false, inconsistent: folded.inconsistent };
  }

  #readAndTruncateTornTail(): { lines: JournalLine[]; tornTail: boolean } {
    if (!fs.existsSync(this.#journalPath)) return { lines: [], tornTail: false };
    const raw = fs.readFileSync(this.#journalPath, "utf8");
    const rawLines = raw.split("\n").filter((l) => l.trim().length > 0);
    const lines: JournalLine[] = [];
    let tornTail = false;
    for (let i = 0; i < rawLines.length; i++) {
      const isLast = i === rawLines.length - 1;
      try {
        lines.push(validateLine(rawLines[i]));
      } catch (err) {
        if (isLast && (err instanceof JournalValidationError) && !(err instanceof CheckpointTooNewError)) {
          // Torn tail (partial write from a crash mid-append): truncate at
          // the last complete, schema-valid line (RFC-DMR-2).
          tornTail = true;
          try {
            const keep = lines.map((l) => JSON.stringify(l) + "\n").join("");
            const fd = fs.openSync(this.#journalPath, "w");
            try { fs.writeSync(fd, keep); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
          } catch { /* truncation best-effort; fold uses the valid prefix */ }
          break;
        }
        // Mid-file corruption or unsupported version: fail closed for the
        // whole journal (RC-4) — the mission set cannot be trusted.
        throw new JournalCorruptionError(`corrupt record at line ${i + 1}: ${String(err)}`);
      }
    }
    return { lines, tornTail };
  }

  #append(kind: JournalKind, missionId: string, payload: Record<string, any>): void {
    // Fail-closed persistence (B-N04): any failure at or before the durable
    // write surfaces as JournalWriteError; the caller MUST abort the
    // operation it describes (never execute without a durable record).
    try {
      this.#opts.failPoint?.("append:before:" + kind);
      if (this.#fd === null || !this.#opened) throw new JournalWriteError("journal not open");
    } catch (err) {
      if (err instanceof JournalWriteError) throw err;
      throw new JournalWriteError(`persistence check failed before ${kind} for ${missionId}: ${String(err)}`);
    }
    const line: JournalLine = {
      v: JOURNAL_VERSION,
      seq: ++this.#seq,
      ts: this.#opts.now ? this.#opts.now() : Date.now(),
      kind, missionId, payload,
    };
    // Serialized append + durable fsync BEFORE the operation it describes.
    // Any failure at this boundary surfaces as JournalWriteError (B-N04
    // fail-closed): the caller aborts the operation it describes.
    try {
      this.#opts.failPoint?.("append:fsync:" + kind);
      fs.writeSync(this.#fd as number, JSON.stringify(line) + "\n");
      fs.fsyncSync(this.#fd as number);
    } catch (err) {
      if (err instanceof JournalWriteError) throw err;
      throw new JournalWriteError(`durable append failed for ${kind}: ${String(err)}`);
    }
    // Mirror into the in-memory state (single serialized writer -> the
    // append order IS the fold order).
    let m = this.#missions.get(missionId);
    if (!m) { m = emptyMission(missionId); this.#missions.set(missionId, m); }
    try {
      applyLine(m, line);
    } catch (err) {
      m.status = "JOURNAL_INCONSISTENT";
      if (err instanceof CheckpointTooNewError) m.terminalReason = "checkpoint_invalid";
      throw err;
    }
  }

  #require(statuses: MissionStatus[], missionId: string, op: string): MissionState {
    const m = this.#missions.get(missionId);
    if (!m) throw new IllegalTransitionError(`${op}: unknown mission ${missionId}`);
    if (!statuses.includes(m.status)) throw new IllegalTransitionError(`${op}: illegal transition from ${m.status}`);
    return m;
  }

  openMission(input: { missionId: string; sessionId: string; principalId: string; runId: string; deadlineAt: number; contextHash: string }): MissionState {
    if (this.#missions.has(input.missionId)) throw new IllegalTransitionError("openMission: mission already exists in journal");
    const m = emptyMission(input.missionId);
    this.#missions.set(input.missionId, m);
    this.#append("opened", input.missionId, {
      sessionId: input.sessionId, principalId: input.principalId, runId: input.runId,
      deadlineAt: input.deadlineAt, contextHash: input.contextHash,
    });
    return m;
  }

  /** Write-ahead intent. B-N05: the consumed-budget delta is persisted WITH
   *  the intent, BEFORE execution. B-N04: a write failure propagates — the
   *  caller MUST abort the dispatch (fail-closed): no dispatch without a
   *  durable intent. */
  dispatchIntent(input: { missionId: string; dispatchKey: string; turn: number; toolName: string; argsHash: string; effectClass: EffectClass; verificationLevel: string; consumedDelta?: { steps?: number; toolCalls?: number } }): void {
    this.#require(["OPEN", "RUNNING"], input.missionId, "dispatchIntent");
    if (this.#opts.authorityFor && !this.#opts.authorityFor(input.missionId)) {
      this.#append("closed", input.missionId, { terminalReason: "authority_lost" });
      throw new AuthorityDeniedError("authority re-acquisition failed at dispatch");
    }
    this.#append("dispatch_intent", input.missionId, { ...input });
  }

  /** Transport settlement only (Tranche A contract preserved). Does NOT
   *  establish effect state (B-N02). */
  dispatchSettled(input: { missionId: string; dispatchKey: string; transportOutcome: TransportOutcome; verificationLevel: string }): void {
    this.#require(["RUNNING"], input.missionId, "dispatchSettled");
    this.#append("dispatch_settled", input.missionId, {
      dispatchKey: input.dispatchKey, transportOutcome: input.transportOutcome, verificationLevel: input.verificationLevel,
    });
  }

  /** Effect settlement: written ONLY when the effect state is established
   *  (idempotent+ok, or explicit verification — verifiedBy names it).
   *  error/timeout transport outcomes never imply not_applied (B-N02). */
  effectSettled(input: { missionId: string; dispatchKey: string; effectState: EffectState; verifiedBy: string }): void {
    this.#require(["RUNNING"], input.missionId, "effectSettled");
    const m = this.#missions.get(input.missionId)!;
    const d = m.dispatches.get(input.dispatchKey);
    if (!d) throw new IllegalTransitionError("effectSettled without intent");
    if (!d.transportSettled) throw new IllegalTransitionError("effectSettled before transport settlement (B-N02 ordering)");
    this.#append("effect_settled", input.missionId, {
      dispatchKey: input.dispatchKey, effectState: input.effectState, verifiedBy: input.verifiedBy,
    });
  }

  /** Versioned checkpoint (B-N01 recoverable continuation). */
  checkpoint(input: { missionId: string; version?: number; goalRef: { sessionId: string; turnCount: number }; progress: { turnsCompleted: number; lastObservedAt: number }; budgets: MissionBudgets; remainingWork: { pendingIntents: string[]; openDirectives: number }; deadlineAt: number }): void {
    this.#require(["OPEN", "RUNNING"], input.missionId, "checkpoint");
    const version = input.version ?? 1;
    if (version > CHECKPOINT_MAX_VERSION) throw new CheckpointTooNewError(`checkpoint version ${version} > supported ${CHECKPOINT_MAX_VERSION}`);
    this.#append("checkpoint", input.missionId, {
      version, goalRef: input.goalRef, progress: input.progress, budgets: input.budgets,
      remainingWork: input.remainingWork, deadlineAt: input.deadlineAt,
    });
  }

  quarantine(input: { missionId: string; reason: "effect_unknown" | "journal_inconsistent" | "checkpoint_invalid"; dispatchKey?: string }): void {
    this.#require(["OPEN", "RUNNING", "UNRESOLVED", "QUARANTINED"], input.missionId, "quarantine");
    this.#append("quarantined", input.missionId, { reason: input.reason, dispatchKey: input.dispatchKey });
  }

  /** Explicit operator resume (B-N06). There is NO automatic resume path:
   *  boot/inspect never call this. Deadline re-compared ONCE (RC-3);
   *  elapsed deadline closes `deadline_elapsed` and refuses continuation.
   *  Live authority re-acquisition is mandatory (RFC-DMR-0). */
  resume(input: { missionId: string }): number {
    // RUNNING is resumable when every effect is settled (crash AFTER
    // settlement, B-001/DUR); UNRESOLVED is refused by the RC-2 check below.
    const m = this.#require(["OPEN", "RUNNING", "UNRESOLVED", "QUARANTINED"], input.missionId, "resume");
    if (m.status === "QUARANTINED") throw new IllegalTransitionError("resume of quarantined mission requires explicit operator reconciliation first");
    // RC-2: an intent without effect settlement (UNRESOLVED) can NEVER be
    // resumed — the effect state is unknown; only operator reconciliation
    // (close / hand re-run) may resolve it. Automatic re-execution forbidden.
    const unresolved = [...m.dispatches.values()].some((d) => !d.effectSettled);
    if (unresolved) throw new IllegalTransitionError("resume refused: unresolved effect (RC-2 reconciliation required)");
    const now = this.#opts.now ? this.#opts.now() : Date.now();
    if (m.deadlineAt !== undefined && now > m.deadlineAt) {
      this.#append("closed", input.missionId, { terminalReason: "deadline_elapsed" });
      throw new IllegalTransitionError("deadline elapsed: mission closed with deadline_elapsed, resume refused");
    }
    if (this.#opts.authorityFor && !this.#opts.authorityFor(input.missionId)) {
      this.#append("closed", input.missionId, { terminalReason: "authority_lost" });
      throw new AuthorityDeniedError("resume denied: authority re-acquisition failed");
    }
    const epoch = m.resumeEpoch + 1;
    this.#append("resumed", input.missionId, { resumeEpoch: epoch, byOperator: true });
    return epoch;
  }

  /** Mission-level terminal close (explicit operator close with terminal
   *  reason). Distinct from the writer's argumentless close() (fd/lock
   *  release) — B-001 fix: the two used to collide under the same name. */
  closeMission(input: { missionId: string; terminalReason: string }): void {
    this.#require(["OPEN", "RUNNING", "UNRESOLVED"], input.missionId, "closeMission");
    this.#append("closed", input.missionId, { terminalReason: input.terminalReason });
  }

  state(missionId: string): MissionState | undefined { return this.#missions.get(missionId); }
}

export function missionJournalDir(stateDir: string): string {
  return path.join(stateDir, "missions");
}