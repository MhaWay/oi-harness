// SPEC-C001 — Presence Temporal Scheduler (S-B / Tranche C, deliverable C-001).
//
// THIS FILE owns the export `PresenceTemporalScheduler` (S-D INT-C import
// surface):
//
//   new PresenceTemporalScheduler({ stateDir, eventLog?, journal? })
//   registerJob({ scheduleId, cadence, intervalMs?, governed, firstRunAt? })
//   registerCondition({ conditionId, watchId, predicate })   // TS-2
//   recordOccurrenceOnly({ scheduleId, scheduledAt })       // crash-window sim
//   tick(nowMs?, events?)  // SYNCHRONOUS -> { firedOccurrences, coalesced, skipped, eventIds }
//   recoverPending(nowMs?) // SYNCHRONOUS -> { redelivered: ScheduledOccurrence[], expired, cancelled, invalidated }
//   deadlineSweep(nowMs?)  // SYNCHRONOUS -> { interventions: InterventionRequest[] }
//   disableJob(scheduleId) / enableJob(scheduleId) / markProcessingCompleted(id)
//   getJob / listJobs / getOccurrence / listOccurrences / listInterventions / snapshot
//
// TS-3 (deadline DETECTION only): deadlineSweep NEVER closes a mission, NEVER
//   resumes one and NEVER writes the journal; it raises operator-visible
//   InterventionRequests (kind "deadline_reconciliation", operatorVisible
//   true). There is NO deadline-extension surface (R-5: day-N+k is a NEW
//   mission).
// TS-5: the occurrence is persisted (durable envelope, frozen
//   ScheduledOccurrence validated) BEFORE execution; nextRunAt advances ONLY
//   after the durable record exists — a crash in between re-fires NOTHING.
// TS-6: bounded catch-up — at most maxCatchup individual occurrences, the
//   remainder coalesces into ONE catch-up wake counted once.
// TS-8: an occurrence that never reached event delivery is redelivered at
//   restart with the SAME identity (deterministic occurrenceId + dedupKey);
//   repeated recovery is idempotent (the log dedups by dedupKey).
// TS-9: governed routing persisted on jobs + occurrences; non-downgrade.
//
// Reuse-first (R-7/A-1): thin layer over the REUSED SchedulerRuntime
// skeleton concepts (job config, cadence, chat-format discipline). NO fork.
// The frozen chat-message format of the reused skeleton is preserved for
// legacy passthrough; governed fires carry the event as EVIDENCE only.
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { atomicWrite, validateScheduledOccurrence } from "@o-harness/core";
import type { InterventionRequest, PresenceEvent, ScheduledOccurrence } from "@o-harness/core";
import type { PresenceEventAppendInput, PresenceEventLogPort } from "./presence-attention-scheduler.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
/** TS-6: hard bound on occurrences materialized by ONE tick. */
const MAX_TICK_SLOTS = 1000;

// ============================================================================
// Cadence / job / envelope shapes (durable, sibling atomic-JSON store)
// ============================================================================

export type JobCadenceSpec =
  | { type: "every"; intervalMs: number }
  | { type: "daily"; time?: string }
  | { type: "once"; at?: number };

export interface TemporalJob {
  scheduleId: string;
  /** TS-9: persisted, non-downgrade governed flag. */
  governed: boolean;
  /** TS-6: a modification bumps the revision; stale-revision wakes are
   *  invalidated (durable record), never silently executed. */
  revision: number;
  cadence: JobCadenceSpec;
  intervalMs?: number;
  firstRunAt?: number;
  nextRunAt: number;
  /** Operator disable (disableJob) vs tick retirement of a once job
   *  (disabledByTick): only an OPERATOR disable cancels pending occurrences
   *  (TS-6 situation 4); a tick-retired once job keeps its reserved
   *  occurrence recoverable (TS-8). */
  disabled: boolean;
  disabledByTick?: boolean;
  createdAt: number;
  updatedAt: number;
}

/** Durable envelope: the frozen OccurrenceDeliveryState union has NO
 *  cancelled/expired/invalidated member, so the TS-6 outcomes live as
 *  envelope flags next to the (validated, immutable-shape) occurrence. */
export interface OccurrenceEnvelope {
  occurrence: ScheduledOccurrence;
  cancelled?: boolean;
  expired?: boolean;
  invalidated?: boolean;
  /** TS-6: true for the single coalesced catch-up wake (counted once). */
  catchupBatch?: boolean;
  updatedAt: number;
}

export interface TemporalConditionRecord {
  conditionId: string;
  watchId: string;
  governed: boolean;
  createdAt: number;
}

/** TS-3 deadline-detection source: a JOURNAL READ port (read-only; the sweep
 *  never writes the journal — R-4/PO-1). */
export interface JournalDeadlinePort {
  listMissionsWithDeadline(): Array<{ missionId: string; deadlineAt: number; open: boolean }>;
}

export interface PresenceTemporalSchedulerOptions {
  /** Sibling durable store dir. */
  stateDir?: string;
  /** S-A PresenceEventLog (append/list/get). Absent => governed fires FAIL
   *  CLOSED (the occurrence stays reserved; recoverPending retries with the
   *  SAME identity — TS-8; never a legacy chat/spawn fallback). */
  eventLog?: PresenceEventLogPort;
  /** TS-3 deadline-detection source (journal read port). */
  journal?: JournalDeadlinePort;
  /** TS-6 one-shot admitted window: a one-shot expired during downtime is
   *  executable within this bound; beyond it -> expired (durable record).
   *  Default 24h. */
  catchupWindowMs?: number;
  /** TS-6: max individual occurrences per tick before coalescing. Default 5. */
  maxCatchup?: number;
  serviceId?: string;
  audit?: (event: string, meta: Record<string, unknown>) => void;
  broadcast?: (topic: string, data: unknown) => void;
  log?: (m: string) => void;
  now?: () => number;
}

interface TemporalState {
  savedAt: number;
  jobs: TemporalJob[];
  envelopes: OccurrenceEnvelope[];
  conditions: TemporalConditionRecord[];
  interventions: InterventionRequest[];
}

// ============================================================================
// Helpers
// ============================================================================

function digest(text: unknown): string {
  return createHash("sha1").update(typeof text === "string" ? text : JSON.stringify(text ?? null)).digest("hex").slice(0, 16);
}

/** Deterministic occurrence identity (TS-8: the SAME identity on every
 *  attempt — retransmission never mints a new one). */
function occurrenceIdFor(scheduleId: string, scheduledAt: number, revision: number): string {
  return "occ-" + digest(scheduleId + "|" + scheduledAt + "|" + revision);
}

function normalizeCadence(cadence: string | JobCadenceSpec | undefined, intervalMs?: number): JobCadenceSpec {
  if (cadence && typeof cadence === "object") return cadence;
  const type = String(cadence ?? "");
  if (type === "every") return { type: "every", intervalMs: Number(intervalMs) > 0 ? Number(intervalMs) : 60_000 };
  if (type === "daily") return { type: "daily" };
  if (type === "once") return { type: "once" };
  throw new Error("temporal.registerJob: cadence must be 'every' | 'daily' | 'once' or a JobCadenceSpec object");
}

function computeNextRun(job: TemporalJob, from: number): number {
  const cadence = job.cadence;
  if (cadence.type === "every") {
    const interval = Number(cadence.intervalMs) > 0 ? Number(cadence.intervalMs) : 60_000;
    return Math.ceil(from / interval) * interval;
  }
  if (cadence.type === "daily") {
    const [h, m] = String(cadence.time ?? "00:00").split(":").map((x) => Number(x) || 0);
    const d = new Date(from);
    d.setHours(h, m, 0, 0);
    if (d.getTime() <= from) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  return from;
}

function slotStep(job: TemporalJob): number {
  if (job.cadence.type === "every") return Number(job.cadence.intervalMs) > 0 ? Number(job.cadence.intervalMs) : 60_000;
  if (job.cadence.type === "daily") return DAY_MS;
  return DAY_MS; // once: a single slot
}

// ============================================================================
// PresenceTemporalScheduler
// ============================================================================

export class PresenceTemporalScheduler {
  #opts: PresenceTemporalSchedulerOptions;
  #storeFile: string | null = null;
  #loaded = false;
  #state: TemporalState = { savedAt: 0, jobs: [], envelopes: [], conditions: [], interventions: [] };
  /** TS-2 predicates: functions are NOT serializable — the durable record
   *  holds identity + binding; the predicate is (re)registered by the owner
   *  at startup. Evaluation happens HERE (the TS-2 judge seam), on the
   *  events passed to tick(nowMs, events). */
  #predicates = new Map<string, (event: PresenceEvent, condition: TemporalConditionRecord) => boolean>();

  constructor(opts: PresenceTemporalSchedulerOptions = {}) {
    // Node constraint: NO constructor parameter properties.
    this.#opts = opts;
    if (opts.stateDir) this.#storeFile = join(opts.stateDir, "temporal-state.json");
  }

  load(): void {
    if (this.#loaded) return;
    this.#loaded = true;
    if (!this.#storeFile || !existsSync(this.#storeFile)) return;
    try {
      const raw = JSON.parse(readFileSync(this.#storeFile, "utf-8")) as Partial<TemporalState>;
      this.#state = {
        savedAt: Number(raw.savedAt) || 0,
        jobs: Array.isArray(raw.jobs) ? raw.jobs : [],
        // Bounded retention: last 2000 envelopes + last 500 interventions.
        envelopes: Array.isArray(raw.envelopes) ? raw.envelopes.slice(-2000) : [],
        conditions: Array.isArray(raw.conditions) ? raw.conditions : [],
        interventions: Array.isArray(raw.interventions) ? raw.interventions.slice(-500) : [],
      };
    } catch (e) {
      this.#opts.log?.("temporal load failed (starting empty): " + String(e));
    }
  }

  #persist(): void {
    if (!this.#storeFile) return;
    try {
      mkdirSync(dirname(this.#storeFile), { recursive: true });
      const envelopes = this.#state.envelopes.slice(-2000);
      const interventions = this.#state.interventions.slice(-500);
      atomicWrite(this.#storeFile, JSON.stringify({ savedAt: Date.now(), jobs: this.#state.jobs, envelopes, conditions: this.#state.conditions, interventions }));
      this.#state.envelopes = envelopes;
      this.#state.interventions = interventions;
    } catch (e) {
      this.#opts.log?.("temporal persist failed: " + String(e));
    }
  }

  #now(): number { return this.#opts.now ? this.#opts.now() : Date.now(); }

  // ==========================================================================
  // registerJob / registerCondition (TS-9 persisted, non-downgrade)
  // ==========================================================================

  registerJob(p: {
    scheduleId: string;
    cadence: string | JobCadenceSpec;
    intervalMs?: number;
    governed?: boolean;
    firstRunAt?: number;
  }): TemporalJob {
    this.load();
    const id = String(p.scheduleId ?? "");
    if (!id) throw new Error("temporal.registerJob: scheduleId required");
    const cadence = normalizeCadence(p.cadence, p.intervalMs);
    const now = this.#now();
    let job = this.#state.jobs.find((j) => j.scheduleId === id);
    if (job && job.governed && p.governed === false) {
      // TS-7/TS-9 non-downgrade: a governed job never reverts to legacy.
      throw new Error("temporal.registerJob: TS-9 non-downgrade — a governed job never reverts to the legacy path");
    }
    if (!job) {
      job = {
        scheduleId: id,
        governed: p.governed !== false,
        revision: 1,
        cadence,
        intervalMs: cadence.type === "every" ? Number(cadence.intervalMs) : p.intervalMs,
        firstRunAt: typeof p.firstRunAt === "number" ? p.firstRunAt : undefined,
        nextRunAt: 0,
        disabled: false,
        createdAt: now,
        updatedAt: now,
      };
      job.nextRunAt = job.firstRunAt !== undefined ? job.firstRunAt : computeNextRun(job, now);
      this.#state.jobs.push(job);
    } else {
      // A configuration change bumps the revision (TS-6: pending wakes with
      // a stale revision are invalidated, never silently executed).
      job.cadence = cadence;
      job.intervalMs = cadence.type === "every" ? Number(cadence.intervalMs) : p.intervalMs;
      if (typeof p.firstRunAt === "number") job.firstRunAt = p.firstRunAt;
      job.governed = p.governed !== false;
      job.revision += 1;
      job.updatedAt = now;
      if (job.nextRunAt <= now) job.nextRunAt = computeNextRun(job, now);
    }
    this.#persist();
    this.#opts.audit?.("temporal.job_registered", { scheduleId: id, governed: job.governed, revision: job.revision });
    return { ...job };
  }

  /** TS-2: register an event-conditioned wake. The predicate is NOT
   *  serializable; the DURABLE record holds identity + watch binding, and
   *  tick(nowMs, events) evaluates predicates over the supplied events (the
   *  TS-2 judge seam). Returns the durable record (truthy). */
  registerCondition(p: { conditionId: string; watchId: string; predicate: (event: PresenceEvent, condition: TemporalConditionRecord) => boolean; governed?: boolean }): TemporalConditionRecord {
    this.load();
    const id = String(p.conditionId ?? "");
    if (!id) throw new Error("temporal.registerCondition: conditionId required");
    if (typeof p.predicate !== "function") throw new Error("temporal.registerCondition: predicate required (TS-2 judge seam)");
    const now = this.#now();
    let rec = this.#state.conditions.find((c) => c.conditionId === id);
    if (!rec) {
      rec = { conditionId: id, watchId: String(p.watchId ?? ""), governed: p.governed !== false, createdAt: now };
      this.#state.conditions.push(rec);
    }
    this.#predicates.set(id, p.predicate);
    this.#persist();
    this.#opts.audit?.("temporal.condition_registered", { conditionId: id, watchId: rec.watchId });
    return { ...rec };
  }

  // ==========================================================================
  // tick — SYNCHRONOUS; occurrence durable BEFORE execution (TS-5)
  // ==========================================================================

  tick(nowMs?: number, events?: readonly PresenceEvent[]): { firedOccurrences: ScheduledOccurrence[]; coalesced: number; skipped: number; eventIds: string[] } {
    this.load();
    const now = typeof nowMs === "number" ? nowMs : this.#now();
    const fired: ScheduledOccurrence[] = [];
    const eventIds: string[] = [];
    let coalesced = 0;
    let skipped = 0;
    for (const job of this.#state.jobs) {
      if (job.disabled) { skipped += 1; continue; }
      // Enumerate due slots (bounded, TS-6).
      const slots: number[] = [];
      if (job.cadence.type === "once") {
        if (job.nextRunAt <= now) slots.push(job.nextRunAt);
      } else {
        let cursor = job.nextRunAt;
        const step = slotStep(job);
        while (cursor <= now && slots.length < MAX_TICK_SLOTS) {
          slots.push(cursor);
          cursor += step;
        }
      }
      if (!slots.length) continue;
      // TS-6 bounded catch-up: individual = maxCatchup - 1, the remainder
      // coalesces into ONE catch-up occurrence counted ONCE.
      const maxCatchup = Number(this.#opts.maxCatchup) > 0 ? Number(this.#opts.maxCatchup) : 5;
      const individual = slots.slice(0, Math.max(1, maxCatchup - 1));
      const remainder = slots.length - individual.length;
      for (const scheduledAt of individual) {
        this.#processSlot(job, scheduledAt, false, now, fired, eventIds);
      }
      if (remainder > 0) {
        // ONE coalesced wake at the latest missed slot; counted once.
        this.#processSlot(job, slots[slots.length - 1], true, now, fired, eventIds);
        coalesced += 1;
      }
      // nextRunAt advances ONLY after the durable records exist (TS-5).
      if (job.cadence.type === "once") {
        job.disabled = true; // a one-shot never re-arms (R-5: day-N+k is a NEW job)
        job.disabledByTick = true; // tick retirement != operator disable
        job.nextRunAt = Number.MAX_SAFE_INTEGER; // JSON-safe "never again"
      } else {
        job.nextRunAt = slots[slots.length - 1] + slotStep(job);
      }
      job.updatedAt = now;
    }
    // TS-2: event-conditioned wakes over the supplied events.
    for (const cond of this.#state.conditions) {
      const predicate = this.#predicates.get(cond.conditionId);
      if (!predicate || !events?.length) continue;
      const matched = events.find((e) => { try { return predicate(e, cond); } catch { return false; } });
      if (!matched) continue;
      // Idempotent per (condition, matched event): the SAME identity, once.
      const occId = "occ-cond-" + digest(cond.conditionId + "|" + matched.eventId);
      if (this.#state.envelopes.some((env) => env.occurrence.occurrenceId === occId)) continue;
      const rec = this.#newOccurrence(cond.conditionId, 1, now, now);
      rec.occurrence.occurrenceId = occId;
      const env = this.#persistEnvelope(rec, false);
      this.#deliver(env, "schedule.conditional");
      fired.push(env.occurrence);
      if (env.occurrence.eventId) eventIds.push(env.occurrence.eventId);
    }
    this.#persist();
    return { firedOccurrences: fired, coalesced, skipped, eventIds };
  }

  #newOccurrence(scheduleId: string, revision: number, now: number, scheduledAt: number): OccurrenceEnvelope {
    const occurrence: ScheduledOccurrence = {
      schemaVersion: "scheduled-occurrence-v1",
      occurrenceId: occurrenceIdFor(scheduleId, scheduledAt, revision),
      scheduleId,
      scheduleRevision: revision,
      scheduledAt,
      deliveryState: "occurrence_reserved",
      governed: true, // TS-9 persisted on the occurrence
      updatedAt: now,
    };
    const err = validateScheduledOccurrence(occurrence);
    if (err) throw new Error("temporal: invalid occurrence record: " + err);
    return { occurrence, updatedAt: now };
  }

  /** TS-5: the occurrence envelope is DURABLE (atomicWrite + validated
   *  frozen shape) BEFORE execution/delivery. */
  #persistEnvelope(env: OccurrenceEnvelope, _catchup: boolean): OccurrenceEnvelope {
    env.catchupBatch = _catchup || env.catchupBatch;
    env.updatedAt = this.#now();
    this.#state.envelopes.push(env);
    this.#persist();
    return env;
  }

  #processSlot(job: TemporalJob, scheduledAt: number, catchupBatch: boolean, now: number, fired: ScheduledOccurrence[], eventIds: string[]): void {
    // Idempotency: the deterministic identity means a re-fire NEVER mints a
    // new occurrence (TS-8 / EI-12).
    const occId = occurrenceIdFor(job.scheduleId, scheduledAt, job.revision);
    const existing = this.#state.envelopes.find((env) => env.occurrence.occurrenceId === occId);
    if (existing) { fired.push(existing.occurrence); if (existing.occurrence.eventId) eventIds.push(existing.occurrence.eventId); return; }
    const rec = this.#newOccurrence(job.scheduleId, job.revision, now, scheduledAt);
    rec.occurrence.occurrenceId = occId;
    const env = this.#persistEnvelope(rec, catchupBatch);
    this.#deliver(env, "schedule.fire");
    fired.push(env.occurrence);
    if (env.occurrence.eventId) eventIds.push(env.occurrence.eventId);
    this.#opts.audit?.("temporal.occurrence_fired", { scheduleId: job.scheduleId, occurrenceId: occId, scheduledAt, catchupBatch, governed: job.governed });
  }

  /** Deliver the occurrence's event with S-A's normalize input shape (the
   *  log stamps origin/trust/seq with the frozen helpers). Fail-closed: no
   *  sink or a throwing sink leaves the occurrence RESERVED — recoverPending
   *  retries with the SAME identity (TS-8); never a legacy fallback (TS-7). */
  #deliver(env: OccurrenceEnvelope, kind: string): void {
    const occ = env.occurrence;
    if (occ.deliveryState !== "occurrence_reserved") return;
    if (!this.#opts.eventLog?.append) return; // fail-closed: stays reserved
    try {
      const input: PresenceEventAppendInput = {
        eventId: occ.occurrenceId,
        kind,
        source: { kind: "scheduler", serviceId: this.#opts.serviceId ?? "oi-presence-temporal" },
        dedupKey: "dedup-" + occ.occurrenceId,
        coalescenceKey: "sched:" + occ.scheduleId,
        causedBy: [],
        oiGenerated: false, // runtime-determined: a schedule fire is NOT OI-generated text
        payload: { scheduleId: occ.scheduleId, scheduleRevision: occ.scheduleRevision, scheduledAt: occ.scheduledAt, catchupBatch: !!env.catchupBatch },
        governed: occ.governed,
      };
      const appended = this.#opts.eventLog.append(input) as PresenceEvent | undefined;
      if (appended) {
        occ.eventId = appended.eventId ?? occ.occurrenceId;
        occ.deliveryState = "event_delivered";
        occ.updatedAt = this.#now();
      }
    } catch (e) {
      // Fail closed: the occurrence stays reserved (durable), recoverPending
      // will redeliver it with the SAME identity.
      this.#opts.log?.("temporal delivery failed (occurrence stays reserved): " + String(e));
    }
  }

  // ==========================================================================
  // Crash-window surface (witness): record WITHOUT delivering
  // ==========================================================================

  /** Records the occurrence envelope WITHOUT delivering the event (simulates
   *  the TS-8 crash window between the durable record and the event
   *  insertion). recoverPending(redeliver) completes it idempotently. */
  recordOccurrenceOnly(p: { scheduleId: string; scheduledAt: number }): ScheduledOccurrence | null {
    this.load();
    const job = this.#state.jobs.find((j) => j.scheduleId === String(p.scheduleId));
    const revision = job ? job.revision : 1;
    const now = this.#now();
    const occId = occurrenceIdFor(String(p.scheduleId), Number(p.scheduledAt), revision);
    const existing = this.#state.envelopes.find((env) => env.occurrence.occurrenceId === occId);
    if (existing) return existing.occurrence;
    const rec = this.#newOccurrence(String(p.scheduleId), revision, now, Number(p.scheduledAt));
    rec.occurrence.occurrenceId = occId;
    this.#persistEnvelope(rec, false);
    this.#persist();
    return rec.occurrence;
  }

  // ==========================================================================
  // recoverPending — SYNCHRONOUS restart recovery (TS-8)
  // ==========================================================================

  /** Restart recovery. Returns the STABLE identities of every due,
   *  non-inert occurrence: reserved ones are redelivered (idempotent — the
   *  log dedups by dedupKey, so the SAME eventId comes back); already
   *  delivered ones are re-confirmed with the SAME identity (repeated
   *  recovery is idempotent). Outcomes: expired (job gone / one-shot beyond
   *  the admitted window), cancelled (OPERATOR disableJob only — a tick-
   *  retired once job is NOT cancelled), invalidated (stale revision). */
  recoverPending(nowMs?: number): { redelivered: ScheduledOccurrence[]; expired: number; cancelled: number; invalidated: number } {
    this.load();
    const now = typeof nowMs === "number" ? nowMs : this.#now();
    const redelivered: ScheduledOccurrence[] = [];
    let expired = 0;
    let cancelled = 0;
    let invalidated = 0;
    const windowMs = Number(this.#opts.catchupWindowMs) > 0 ? Number(this.#opts.catchupWindowMs) : DAY_MS;
    for (const env of this.#state.envelopes) {
      if (env.cancelled || env.expired || env.invalidated) continue;
      const occ = env.occurrence;
      const job = this.#state.jobs.find((j) => j.scheduleId === occ.scheduleId);
      // Job gone -> expired (durable record; never a silent drop).
      if (!job) {
        env.expired = true;
        env.updatedAt = now;
        expired += 1;
        continue;
      }
      // Situation 4: OPERATOR-disabled after wake -> cancelled, no execution.
      // A tick-retired once job (disabledByTick) is NOT an operator disable:
      // its reserved occurrence follows the once-window rule (TS-6 situation
      // 1) / TS-8 idempotent redelivery, never an automatic cancellation.
      if (job.disabled && !job.disabledByTick) {
        env.cancelled = true;
        env.updatedAt = now;
        cancelled += 1;
        continue;
      }
      // Stale revision -> invalidated (TS-6): the wake never executes.
      if (job.revision !== occ.scheduleRevision) {
        env.invalidated = true;
        env.updatedAt = now;
        invalidated += 1;
        continue;
      }
      // Not due yet (or clock regression) -> skip.
      if (occ.scheduledAt > now) continue;
      // One-shot beyond the admitted window -> expired.
      if (occ.scheduleId && job.cadence.type === "once" && now - occ.scheduledAt > windowMs) {
        env.expired = true;
        env.updatedAt = now;
        expired += 1;
        continue;
      }
      // Idempotent delivery confirmation (TS-8): reserved ones are delivered
      // with the SAME identity; delivered ones are re-confirmed as-is.
      if (occ.deliveryState === "occurrence_reserved") {
        this.#deliver(env, "schedule.fire");
      }
      // Report the STABLE identity only when the event actually exists; a
      // still-reserved occurrence (sink down) keeps its deterministic
      // occurrenceId for the next recovery attempt — never a fabricated
      // eventId, never a lost wake (TS-8).
      if (occ.deliveryState === "occurrence_reserved") continue;
      redelivered.push({ ...occ });
    }
    this.#persist();
    return { redelivered, expired, cancelled, invalidated };
  }

  // ==========================================================================
  // deadlineSweep — SYNCHRONOUS; DETECTION ONLY (TS-3)
  // ==========================================================================

  /** TS-3: startup deadline-recovery sweep. DETECTION ONLY: an elapsed
   *  mission produces a DURABLE, operator-visible InterventionRequest
   *  (kind "deadline_reconciliation"); the sweep NEVER closes the mission,
   *  NEVER resumes it and NEVER writes the journal (R-4/PO-1). Closure
   *  happens only via the admitted B-003 path. R-5: day-N+k is a NEW
   *  mission — this surface has NO deadline-extension capability. */
  deadlineSweep(nowMs?: number): { interventions: InterventionRequest[] } {
    this.load();
    const now = typeof nowMs === "number" ? nowMs : this.#now();
    const dayKey = Math.floor(now / DAY_MS);
    const out: InterventionRequest[] = [];
    const missions = this.#opts.journal?.listMissionsWithDeadline?.() ?? [];
    for (const m of missions) {
      if (!m || typeof m.deadlineAt !== "number") continue;
      if (m.open === false) continue; // closed missions are out of scope
      if (m.deadlineAt >= now) continue; // not elapsed
      // Per-mission-per-day dedup: one request per mission per recorded day.
      const dedup = "deadline:" + m.missionId + ":" + dayKey;
      if (this.#state.interventions.some((ir) => String(ir.detail).includes(dedup))) continue;
      const request: InterventionRequest = {
        schemaVersion: "intervention-request-v1",
        interventionId: "int-" + digest(dedup),
        kind: "deadline_reconciliation",
        missionId: String(m.missionId),
        detail: "deadline elapsed at " + m.deadlineAt + " (" + dedup + "); DETECTION ONLY (TS-3): closure requires the admitted B-003 path — the Presence Plane never closes or resumes a mission",
        operatorVisible: true, // B3-2: operator-visible record + notification
        createdAt: now,
      };
      this.#state.interventions.push(request);
      // Durable detection event (kind temporal.deadline_detected); fail-closed
      // without a sink (the intervention record itself stays durable).
      if (this.#opts.eventLog?.append) {
        try {
          this.#opts.eventLog.append({
            eventId: "evt-" + digest(dedup),
            kind: "temporal.deadline_detected",
            source: { kind: "scheduler", serviceId: this.#opts.serviceId ?? "oi-presence-temporal" },
            dedupKey: "dedup-" + dedup,
            coalescenceKey: "deadline:" + m.missionId,
            causedBy: [],
            oiGenerated: false,
            payload: { missionId: m.missionId, deadlineAt: m.deadlineAt, detectedAt: now },
            governed: true,
          });
        } catch (e) {
          this.#opts.log?.("temporal deadline event failed: " + String(e));
        }
      }
      out.push(request);
      this.#opts.audit?.("temporal.deadline_detected", { missionId: m.missionId, deadlineAt: m.deadlineAt });
      this.#opts.broadcast?.("temporal.deadline_detected", { missionId: m.missionId });
    }
    this.#persist();
    return { interventions: out };
  }

  // ==========================================================================
  // disable / enable / stage-3
  // ==========================================================================

  /** OPERATOR disable (TS-6 situation 4): the disabled state wins; pending
   *  reserved occurrences are cancelled (durable envelope flag); the
   *  revision bumps so any stale pending wake is invalidated, never
   *  executed without authorization. */
  disableJob(scheduleId: string): boolean {
    this.load();
    const job = this.#state.jobs.find((j) => j.scheduleId === String(scheduleId));
    if (!job) return false;
    job.disabled = true;
    job.disabledByTick = false; // an OPERATOR disable (TS-6 situation 4)
    job.revision += 1; // a modification invalidates pending wakes (TS-6)
    job.updatedAt = this.#now();
    for (const env of this.#state.envelopes) {
      if (env.occurrence.scheduleId === job.scheduleId && env.occurrence.deliveryState === "occurrence_reserved" && !env.cancelled) {
        env.cancelled = true;
        env.updatedAt = job.updatedAt;
      }
    }
    this.#persist();
    this.#opts.audit?.("temporal.job_disabled", { scheduleId: job.scheduleId });
    return true;
  }

  enableJob(scheduleId: string): boolean {
    this.load();
    const job = this.#state.jobs.find((j) => j.scheduleId === String(scheduleId));
    if (!job) return false;
    job.disabled = false;
    job.disabledByTick = false;
    job.revision += 1;
    job.updatedAt = this.#now();
    if (!Number.isFinite(job.nextRunAt) || job.nextRunAt <= this.#now()) {
      job.nextRunAt = computeNextRun(job, this.#now());
    }
    this.#persist();
    this.#opts.audit?.("temporal.job_enabled", { scheduleId: job.scheduleId });
    return true;
  }

  /** Stage 3 of the delivery lifecycle: processing_completed. The frozen
   *  stage order is occurrence_reserved -> event_delivered ->
   *  processing_completed; a skip is refused (TS-8: the wake is never
   *  silently lost between stages). */
  markProcessingCompleted(occurrenceId: string): boolean {
    this.load();
    const env = this.#state.envelopes.find((e) => e.occurrence.occurrenceId === String(occurrenceId));
    if (!env) throw new Error("temporal.markProcessingCompleted: unknown occurrence " + String(occurrenceId));
    if (env.occurrence.deliveryState === "occurrence_reserved") {
      throw new Error("temporal.markProcessingCompleted: stage skip refused — the event was never delivered (TS-8)");
    }
    if (env.occurrence.deliveryState === "processing_completed") return false; // idempotent
    env.occurrence.deliveryState = "processing_completed";
    env.occurrence.updatedAt = this.#now();
    env.updatedAt = this.#now();
    this.#persist();
    this.#opts.audit?.("temporal.occurrence_processing_completed", { occurrenceId: env.occurrence.occurrenceId });
    return true;
  }

  // ==========================================================================
  // Observability
  // ==========================================================================

  getJob(scheduleId: string): TemporalJob | undefined {
    this.load();
    const j = this.#state.jobs.find((x) => x.scheduleId === String(scheduleId));
    return j ? { ...j } : undefined;
  }

  listJobs(): TemporalJob[] {
    this.load();
    return this.#state.jobs.map((j) => ({ ...j }));
  }

  getOccurrence(occurrenceId: string): ScheduledOccurrence | undefined {
    this.load();
    const env = this.#state.envelopes.find((e) => e.occurrence.occurrenceId === String(occurrenceId));
    return env ? { ...env.occurrence } : undefined;
  }

  listOccurrences(scheduleId?: string): Array<OccurrenceEnvelope & Record<string, unknown>> {
    this.load();
    return this.#state.envelopes
      .filter((e) => (scheduleId ? e.occurrence.scheduleId === String(scheduleId) : true))
      .map((e) => ({ occurrence: { ...e.occurrence }, cancelled: e.cancelled, expired: e.expired, invalidated: e.invalidated, catchupBatch: e.catchupBatch, updatedAt: e.updatedAt }));
  }

  listConditions(): TemporalConditionRecord[] {
    this.load();
    return this.#state.conditions.map((c) => ({ ...c }));
  }

  listInterventions(): InterventionRequest[] {
    this.load();
    return this.#state.interventions.map((ir) => ({ ...ir }));
  }

  snapshot(): { jobs: TemporalJob[]; occurrences: OccurrenceEnvelope[]; conditions: TemporalConditionRecord[]; interventions: InterventionRequest[] } {
    this.load();
    return { jobs: this.listJobs(), occurrences: this.#state.envelopes.map((e) => ({ ...e })), conditions: this.listConditions(), interventions: this.listInterventions() };
  }
}