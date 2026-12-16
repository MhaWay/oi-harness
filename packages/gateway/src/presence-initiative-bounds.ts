// SPEC-C001 — Presence Initiative Bounds (S-B / Tranche C, deliverable C-001,
// rework C-W04: ACTUAL accounting of inferences / durable resource
// enforcement — GPT ruling REV-C-001-05, missing_durable_budget_reservation:
// REFUSE).
//
// Bounded-initiative enforcement: the durable reservation ledger behind
// BI-4..BI-10 (§2.5.1). THIS FILE owns the export `PresenceInitiativeBounds`
// (S-D INT-C import surface):
//
//   new PresenceInitiativeBounds({ stateDir, limits: Partial<ResourceReservationDimensions> })
//   reserve({ principalId, watchId?, objectiveId?, missionId?, upperBound, periodId? })
//       -> ResourceReservation   (atomic admission BI-5; THROWS when a limit
//                                 would be exceeded — fail-closed, durable
//                                 refusal record; a NON-DURABLE reservation
//                                 is NEVER admitted — DurableReservationError)
//   releaseSlots(reservationId)  (slotsReleased=true; consumed budget is
//                                 NEVER refunded — BI-10: slot release is
//                                 occupancy recovery, DISTINCT from budget
//                                 refund; a crash never auto-refunds, BI-9
//                                 step 5 / B-N05)
//   get(reservationId)            -> ResourceReservation | undefined
//
// C-W04 rework deltas (all ADDITIVE on signatures; enforcement STRICTER):
//  1. DURABILITY BEFORE INFERENCE: reserve() propagates a failed durable
//     write — if the reservation is not durable the call is REFUSED
//     (DurableReservationError); the in-memory mutation is rolled back.
//     #persist() no longer swallows failures silently.
//  2. FAIL-CLOSED RECOVERY: an UNREADABLE / CORRUPT store file makes load()
//     throw (BoundsRecoveryError) — the system NEVER starts from an empty
//     state over an existing-but-unreadable ledger. A MISSING store (fresh
//     install) still starts empty.
//  3. SCOPE LIMITS: per-principal / per-watch / per-objective caps are
//     enforced in addition to the global per-period caps (options.scopeLimits;
//     absent scope caps fall back to the global cap, which scope totals can
//     never exceed).
//  4. MISSION ENVELOPE: every reservation carrying a missionId accumulates
//     into a durable per-mission envelope (reserved dims + retries); when
//     options.missionEnvelope is configured the envelope is ENFORCED
//     (aggregate mission envelope covers authorized work — retries are not
//     unlimited, BI-10). Link the ChatRuntime's follow-up inference
//     reservations through reserve({missionId}) to bind them to the envelope.
//  5. TOKEN ENFORCEMENT: effectiveUpperBound() / assertProviderRequest()
//     give the provider seam a REAL remaining-bound check (clamp max_tokens
//     to the reservation instead of passing metadata).
//  6. SLOT LIFECYCLE: in_flight -> (crash) indeterminate (occupies, never
//     refunded) -> terminated via releaseSlots() or
//     confirmTermination(id, basis). recoverAfterCrash() marks unreleased
//     slots indeterminate WITHOUT refunding and WITHOUT uncontrolled
//     concurrency (BI-10: a gateway crash does NOT prove a remote inference
//     ended).
//  7. ACCOUNTING PERIODS: retention keeps the last 14 periods, but pruned
//     period ids are recorded durably and re-opening a pruned period is
//     REFUSED (no re-credit through period rotation / clock regression).
//  8. RETRY ACCOUNTING: recordRetry() records durable retry counts and
//     enforces optional retryLimits (perReservation / perMission).
//
// The five-step conservative protocol (BI-9): (1) the admissible UPPER BOUND
// is supplied/computed BEFORE the call; (2) reserve() writes it durably +
// atomically against ALL applicable limits (single-writer event loop +
// synchronous read-modify-write + atomicWrite = CAS-equivalent inside the
// gateway process); (3) the caller enforces the bound for real on the
// provider request / loop (assertProviderRequest is the enforcement hook);
// (4) recordConsumption() records OBSERVED consumption when available;
// (5) on crash / indeterminate consumption the reservation is NEVER
// auto-refunded.
//
// Reuse-first (R-7/A-1): thin sibling atomic-JSON store (the ProjectRuntime /
// MissionBudgets / budget_committed pre-commit discipline). NO fork of
// grants / toolbroker / dispatch-gate / audit / scheduler / loop. The frozen
// ResourceReservation contract is imported from "@o-harness/core" and never
// modified. Opt-in gated (A-3): constructed/wired by the LEAD only when
// governed mode is ON.
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { atomicWrite } from "@o-harness/core";
import type { PersistentObjective, ResourceReservation, ResourceReservationDimensions } from "@o-harness/core";

// ============================================================================
// Structural ports
// ============================================================================

/** S-A ObjectiveRuntime consumption surface (PO-7 lifecycle gate). Structural:
 *  S-A's ObjectiveRuntime.get(objectiveId) satisfies it. */
export interface ObjectiveAccountingPort {
  get(objectiveId: string): PersistentObjective | null | undefined;
}

// ============================================================================
// Limits (BI-6 bound levels expressed as per-period dimension caps, BI-8)
// ============================================================================

/** Per-scope admission caps (C-W04): caps keyed by scope type. A missing
 *  scope cap falls back to the GLOBAL per-period cap for that dimension —
 *  scope totals never exceed global totals, so the fallback can never cause
 *  a false refusal; it only becomes tighter when configured. */
export interface ScopeLimits {
  principal?: Partial<ResourceReservationDimensions>;
  watch?: Partial<ResourceReservationDimensions>;
  objective?: Partial<ResourceReservationDimensions>;
}

export interface PresenceInitiativeBoundsOptions {
  /** Sibling durable store dir (atomicWrite). Omit => in-memory only. */
  stateDir?: string;
  /** Per-period caps, one per resource dimension (BI-8). Partial: missing
   *  dimensions fall back to conservative defaults. */
  limits?: Partial<ResourceReservationDimensions>;
  /** Optional objective lifecycle gate (fail-closed when wired). */
  objectives?: ObjectiveAccountingPort;
  /** C-W04: per-scope admission caps (principal / watch / objective),
   *  enforced IN ADDITION to the global per-period caps. */
  scopeLimits?: ScopeLimits;
  /** C-W04: per-mission aggregate envelope cap (BI-10: the envelope covers
   *  authorized work; retries are not unlimited). Enforced only when set;
   *  the envelope is ACCUMULATED for every missionId unconditionally. */
  missionEnvelope?: Partial<ResourceReservationDimensions>;
  /** C-W04: retry caps. Enforced only when set; retries are RECORDED
   *  unconditionally (durable). */
  retryLimits?: { perReservation?: number; perMission?: number };
  /** Test seam: clock. */
  now?: () => number;
  audit?: (event: string, meta: Record<string, unknown>) => void;
  log?: (m: string) => void;
}

/** Conservative default caps per accounting period (one day). */
export const DEFAULT_BOUNDS_LIMITS: ResourceReservationDimensions = {
  wakes: 100,
  inferences: 300,
  tokensInput: 1_000_000,
  tokensOutput: 300_000,
  missions: 20,
  concurrencySlots: 4,
  durationMs: 24 * 60 * 60 * 1000,
};

export class BoundsLimitExceededError extends Error {
  dimension: string;
  constructor(dimension: string, message: string) {
    super(message);
    this.name = "BoundsLimitExceededError";
    this.dimension = dimension;
  }
}

/** C-W04 (GPT binding ruling: missing_durable_budget_reservation => REFUSE):
 *  a reservation whose durable write FAILED is NEVER admitted — reserve()
 *  rolls the in-memory mutation back and throws this error. */
export class DurableReservationError extends Error {
  cause?: unknown;
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = "DurableReservationError";
    this.cause = cause;
  }
}

/** C-W04 fail-closed recovery: an existing-but-unreadable/corrupt store
 *  NEVER yields an empty state — load() throws this error. A MISSING store
 *  (fresh install) legitimately starts empty and does NOT throw. */
export class BoundsRecoveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BoundsRecoveryError";
  }
}

// ============================================================================
// Durable store shapes
// ============================================================================

interface PeriodTotals {
  periodId: string;
  reserved: ResourceReservationDimensions;
}

/** C-W04: per-scope per-period totals (principal / watch / objective). */
export interface ScopeTotal {
  scopeType: string; // "principal" | "watch" | "objective"
  scopeId: string;
  periodId: string;
  reserved: ResourceReservationDimensions;
}

/** C-W04: per-mission aggregate envelope (BI-10). Accumulates across
 *  periods; retries counted here. */
export interface MissionEnvelope {
  missionId: string;
  reserved: ResourceReservationDimensions;
  retries: number;
  reservationIds: string[];
}

/** C-W04 slot lifecycle (BI-10): in_flight -> indeterminate (crash:
 *  termination NOT proven; STILL OCCUPIES, never refunded) -> terminated. */
export interface SlotStateRec {
  reservationId: string;
  state: string; // "in_flight" | "indeterminate" | "terminated"
  updatedAt: number;
  basis?: string;
}

interface BoundsState {
  savedAt: number;
  /** Explicit accounting periods (BI-7): totals are keyed by periodId and
   *  NEVER re-credited — a restart / clock regression / period-boundary race
   *  only ever ADDS to a recorded period. */
  periods: PeriodTotals[];
  reservations: ResourceReservation[];
  refusals: Array<{ refusalId: string; reason: string; dimension: string; principalId?: string; watchId?: string; objectiveId?: string; missionId?: string; at: number }>;
  /** C-W04 additions (all optional on disk — backward-compatible load). */
  scopes: ScopeTotal[];
  envelopes: MissionEnvelope[];
  /** C-W04: period ids dropped by retention — re-opening one is REFUSED. */
  prunedPeriods: string[];
  slotStates: SlotStateRec[];
  retryCounts: Record<string, number>;
}

function zeroDims(): ResourceReservationDimensions {
  return { wakes: 0, inferences: 0, tokensInput: 0, tokensOutput: 0, missions: 0, concurrencySlots: 0, durationMs: 0 };
}

function normalizeDims(partial?: Partial<ResourceReservationDimensions>): ResourceReservationDimensions {
  const out = zeroDims();
  if (!partial) return out;
  for (const k of Object.keys(out) as Array<keyof ResourceReservationDimensions>) {
    const v = partial[k];
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) out[k] = v;
  }
  return out;
}

function isDimsLike(v: unknown): boolean {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function addDims(a: ResourceReservationDimensions, b: ResourceReservationDimensions): ResourceReservationDimensions {
  return {
    wakes: a.wakes + b.wakes,
    inferences: a.inferences + b.inferences,
    tokensInput: a.tokensInput + b.tokensInput,
    tokensOutput: a.tokensOutput + b.tokensOutput,
    missions: a.missions + b.missions,
    concurrencySlots: a.concurrencySlots + b.concurrencySlots,
    durationMs: a.durationMs + b.durationMs,
  };
}

function subDimsClamped(a: ResourceReservationDimensions, b: ResourceReservationDimensions): ResourceReservationDimensions {
  const out = zeroDims();
  for (const k of Object.keys(out) as Array<keyof ResourceReservationDimensions>) {
    out[k] = Math.max(0, a[k] - b[k]);
  }
  return out;
}

let idSeq = 0;
function reservationId(): string {
  idSeq = (idSeq + 1) % 1_000_000;
  return "resv-" + Date.now().toString(36) + "-" + idSeq.toString(36) + "-" + Math.random().toString(36).slice(2, 8);
}

// ============================================================================
// C-W04: fail-closed store parsing (load NEVER starts empty over a corrupt
// existing ledger)
// ============================================================================

function parseBoundsState(raw: unknown): BoundsState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new BoundsRecoveryError("bounds store is not a JSON object — refusing to start from an empty state (fail-closed recovery, C-W04)");
  }
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.periods) || !Array.isArray(r.reservations) || !Array.isArray(r.refusals)) {
    throw new BoundsRecoveryError("bounds store is missing required arrays (periods/reservations/refusals) — refusing to start from an empty state (fail-closed recovery, C-W04)");
  }
  const periods: PeriodTotals[] = [];
  for (const p of r.periods as unknown[]) {
    if (!p || typeof p !== "object" || Array.isArray(p)) throw new BoundsRecoveryError("bounds store contains a malformed period record — fail-closed (C-W04)");
    const pr = p as Record<string, unknown>;
    if (typeof pr.periodId !== "string" || pr.periodId.length === 0 || !isDimsLike(pr.reserved)) {
      throw new BoundsRecoveryError("bounds store contains a malformed period record — fail-closed (C-W04)");
    }
    periods.push({ periodId: pr.periodId, reserved: normalizeDims(pr.reserved as Partial<ResourceReservationDimensions>) });
  }
  const reservations: ResourceReservation[] = [];
  for (const res of r.reservations as unknown[]) {
    if (!res || typeof res !== "object" || Array.isArray(res)) throw new BoundsRecoveryError("bounds store contains a malformed reservation record — fail-closed (C-W04)");
    const rr = res as Record<string, unknown>;
    if (typeof rr.reservationId !== "string" || rr.reservationId.length === 0 || typeof rr.periodId !== "string" || !isDimsLike(rr.upperBound) || !isDimsLike(rr.reserved) || !isDimsLike(rr.consumed)) {
      throw new BoundsRecoveryError("bounds store contains a malformed reservation record — fail-closed (C-W04)");
    }
    reservations.push({
      schemaVersion: "resource-reservation-v1",
      reservationId: rr.reservationId,
      principalId: typeof rr.principalId === "string" ? rr.principalId : "",
      ...(typeof rr.watchId === "string" ? { watchId: rr.watchId } : {}),
      ...(typeof rr.objectiveId === "string" ? { objectiveId: rr.objectiveId } : {}),
      ...(typeof rr.missionId === "string" ? { missionId: rr.missionId } : {}),
      upperBound: normalizeDims(rr.upperBound as Partial<ResourceReservationDimensions>),
      reserved: normalizeDims(rr.reserved as Partial<ResourceReservationDimensions>),
      consumed: normalizeDims(rr.consumed as Partial<ResourceReservationDimensions>),
      estimateDeclared: rr.estimateDeclared !== false,
      periodId: rr.periodId,
      reservedAt: Number(rr.reservedAt) || 0,
      slotsReleased: rr.slotsReleased === true,
    });
  }
  const scopes: ScopeTotal[] = [];
  if (Array.isArray(r.scopes)) {
    for (const s of r.scopes as unknown[]) {
      if (!s || typeof s !== "object" || Array.isArray(s)) continue; // best-effort: scope totals are derivable; a malformed scope record degrades to the global cap, never to a silent re-credit
      const sr = s as Record<string, unknown>;
      if (typeof sr.scopeType !== "string" || typeof sr.scopeId !== "string" || typeof sr.periodId !== "string" || !isDimsLike(sr.reserved)) continue;
      scopes.push({ scopeType: sr.scopeType, scopeId: sr.scopeId, periodId: sr.periodId, reserved: normalizeDims(sr.reserved as Partial<ResourceReservationDimensions>) });
    }
  }
  const envelopes: MissionEnvelope[] = [];
  if (Array.isArray(r.envelopes)) {
    for (const e of r.envelopes as unknown[]) {
      if (!e || typeof e !== "object" || Array.isArray(e)) continue;
      const er = e as Record<string, unknown>;
      if (typeof er.missionId !== "string" || !isDimsLike(er.reserved)) continue;
      envelopes.push({
        missionId: er.missionId,
        reserved: normalizeDims(er.reserved as Partial<ResourceReservationDimensions>),
        retries: Number(er.retries) || 0,
        reservationIds: Array.isArray(er.reservationIds) ? er.reservationIds.filter((x): x is string => typeof x === "string") : [],
      });
    }
  }
  const slotStates: SlotStateRec[] = [];
  if (Array.isArray(r.slotStates)) {
    for (const st of r.slotStates as unknown[]) {
      if (!st || typeof st !== "object" || Array.isArray(st)) continue;
      const stRec = st as Record<string, unknown>;
      if (typeof stRec.reservationId !== "string" || typeof stRec.state !== "string") continue;
      slotStates.push({ reservationId: stRec.reservationId, state: stRec.state, updatedAt: Number(stRec.updatedAt) || 0, ...(typeof stRec.basis === "string" ? { basis: stRec.basis } : {}) });
    }
  }
  return {
    savedAt: Number(r.savedAt) || 0,
    periods,
    reservations,
    refusals: Array.isArray(r.refusals) ? (r.refusals as BoundsState["refusals"]) : [],
    scopes,
    envelopes,
    prunedPeriods: Array.isArray(r.prunedPeriods) ? r.prunedPeriods.filter((x): x is string => typeof x === "string") : [],
    slotStates,
    retryCounts: r.retryCounts && typeof r.retryCounts === "object" && !Array.isArray(r.retryCounts) ? (r.retryCounts as Record<string, number>) : {},
  };
}

// ============================================================================
// PresenceInitiativeBounds
// ============================================================================

export class PresenceInitiativeBounds {
  #opts: PresenceInitiativeBoundsOptions;
  #limits: ResourceReservationDimensions;
  #storeFile: string | null = null;
  #loaded = false;
  #state: BoundsState = { savedAt: 0, periods: [], reservations: [], refusals: [], scopes: [], envelopes: [], prunedPeriods: [], slotStates: [], retryCounts: {} };

  constructor(opts: PresenceInitiativeBoundsOptions = {}) {
    // Node constraint: NO constructor parameter properties.
    this.#opts = opts;
    this.#limits = { ...DEFAULT_BOUNDS_LIMITS, ...(opts.limits ?? {}) };
    if (opts.stateDir) this.#storeFile = join(opts.stateDir, "initiative-bounds-state.json");
  }

  /** Fail-closed recovery (C-W04): a MISSING store starts empty (fresh
   *  install); an EXISTING-but-unreadable/corrupt store THROWS
   *  BoundsRecoveryError — the system NEVER silently starts from an empty
   *  state over a ledger it cannot read. */
  load(): void {
    if (this.#loaded) return;
    this.#loaded = true;
    if (!this.#storeFile) return;
    if (!existsSync(this.#storeFile)) return; // fresh install: empty is legitimate
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.#storeFile, "utf-8"));
    } catch (e) {
      throw new BoundsRecoveryError("bounds store unreadable (" + String(e) + ") — refusing to start from an empty state (fail-closed recovery, C-W04)");
    }
    this.#state = parseBoundsState(raw);
  }

  /** C-W04: durable write that PROPAGATES failure — callers treat a failed
   *  persist as a REFUSAL (never a seemingly-valid reservation). Retention
   *  trims are applied to memory ONLY after the atomic write succeeded, and
   *  pruned period ids are recorded durably so a pruned period can NEVER be
   *  re-opened (no re-credit through retention / clock regression). */
  #persist(): void {
    if (!this.#storeFile) return;
    const periods = this.#state.periods.slice(-14);
    const prunedNow = this.#state.periods.slice(0, Math.max(0, this.#state.periods.length - 14)).map((p) => p.periodId);
    const reservations = this.#state.reservations.slice(-5000);
    const refusals = this.#state.refusals.slice(-200);
    const prunedPeriods = [...this.#state.prunedPeriods, ...prunedNow].slice(-100);
    const payload = JSON.stringify({
      savedAt: Date.now(),
      periods,
      reservations,
      refusals,
      scopes: this.#state.scopes,
      envelopes: this.#state.envelopes,
      prunedPeriods,
      slotStates: this.#state.slotStates,
      retryCounts: this.#state.retryCounts,
    });
    try {
      mkdirSync(dirname(this.#storeFile), { recursive: true });
      atomicWrite(this.#storeFile, payload);
    } catch (e) {
      // C-W04: NEVER swallow — the caller rolls back and REFUSES.
      throw new DurableReservationError("durable persistence failed: " + String(e), e);
    }
    // Apply the retention trim + pruned-period recording ONLY after the
    // write succeeded (in-memory stays consistent with the durable file).
    this.#state.periods = periods;
    this.#state.reservations = reservations;
    this.#state.refusals = refusals;
    this.#state.prunedPeriods = prunedPeriods;
  }

  /** Best-effort persist for REFUSAL records: the refusal itself is the
   *  safe outcome (it throws either way); a failed refusal write is logged
   *  + audited, never mistaken for an admission. */
  #persistRefusalRecord(refusalId: string, e: unknown): void {
    this.#opts.log?.("bounds refusal record persist failed (" + refusalId + "): " + String(e));
    this.#opts.audit?.("bounds.refusal_persist_failed", { refusalId, error: String(e instanceof Error ? e.message : e) });
  }

  #now(): number { return this.#opts.now ? this.#opts.now() : Date.now(); }

  /** BI-7: the default period is an explicit, RECORDED daily window
   *  ("day-<YYYY-MM-DD>"). A caller may pass periodId explicitly; a new
   *  period may carry a new budget, but consumed periods are never re-credited. */
  defaultPeriodId(now?: number): string {
    const t = now ?? this.#now();
    return "day-" + new Date(t).toISOString().slice(0, 10);
  }

  #periodTotals(periodId: string): PeriodTotals {
    let p = this.#state.periods.find((x) => x.periodId === periodId);
    if (!p) {
      p = { periodId, reserved: zeroDims() };
      this.#state.periods.push(p);
    }
    return p;
  }

  #findScope(scopeType: string, scopeId: string, periodId: string): ScopeTotal | undefined {
    return this.#state.scopes.find((s) => s.scopeType === scopeType && s.scopeId === scopeId && s.periodId === periodId);
  }

  #findEnvelope(missionId: string): MissionEnvelope | undefined {
    return this.#state.envelopes.find((e) => e.missionId === missionId);
  }

  #findSlotState(reservationId: string): SlotStateRec | undefined {
    return this.#state.slotStates.find((s) => s.reservationId === reservationId);
  }

  /** Open concurrency slots = reserved concurrencySlots MINUS released ones
   *  (BI-10: slots are occupancy; released slots free capacity but NEVER
   *  refund the consumed budget). Unreleased slots from BEFORE a crash STILL
   *  occupy capacity (a crash does not prove termination). */
  #openSlots(periodId: string): number {
    return this.#periodTotals(periodId).reserved.concurrencySlots - this.#releasedSlots(periodId);
  }

  #releasedSlots(periodId: string): number {
    let rel = 0;
    for (const r of this.#state.reservations) {
      if (r.periodId === periodId && r.slotsReleased) rel += r.reserved.concurrencySlots;
    }
    return rel;
  }

  /** C-W04: the scopes a reservation is checked against. */
  #scopesOf(input: { principalId: string; watchId?: string; objectiveId?: string }): Array<{ scopeType: string; scopeId: string }> {
    const out: Array<{ scopeType: string; scopeId: string }> = [{ scopeType: "principal", scopeId: input.principalId }];
    if (input.watchId) out.push({ scopeType: "watch", scopeId: input.watchId });
    if (input.objectiveId) out.push({ scopeType: "objective", scopeId: input.objectiveId });
    return out;
  }

  // ==========================================================================
  // reserve — the durable, atomic, pre-call admission (BI-4/BI-5/BI-9)
  // ==========================================================================

  /** Reserve an upper bound BEFORE the waking activity / model call (BI-4).
   *  Atomic admission (BI-5): the check + the durable write happen in one
   *  synchronous step; a second concurrent wake against the same remaining
   *  budget sees the committed totals (single-writer event loop) and is
   *  REFUSED — the refusal leaves a durable record, never a silent drop.
   *  THROWS BoundsLimitExceededError when a limit would be exceeded;
   *  THROWS DurableReservationError when the reservation could NOT be made
   *  durable (C-W04: a non-durable reservation is NEVER admitted — the
   *  in-memory mutation is rolled back); THROWS BoundsRecoveryError when an
   *  existing store is unreadable (fail-closed recovery). */
  reserve(input: {
    principalId: string;
    watchId?: string;
    objectiveId?: string;
    missionId?: string;
    /** Step 1 (BI-9): the admissible upper bound, computed BEFORE the call. */
    upperBound: Partial<ResourceReservationDimensions>;
    /** Explicit accounting period (BI-7); default: the recorded daily window. */
    periodId?: string;
  }): ResourceReservation {
    this.load(); // may THROW BoundsRecoveryError (fail-closed, C-W04)
    const now = this.#now();
    const principalId = String(input.principalId ?? "").trim();
    if (!principalId) {
      throw new BoundsLimitExceededError("principalId", "reserve refused: principalId required (bounded identity, never a caller-forged privilege)");
    }
    const periodId = String(input.periodId ?? this.defaultPeriodId(now));
    // C-W04: a period pruned by retention can NEVER be re-opened (no
    // re-credit through period rotation / clock regression).
    if (this.#state.prunedPeriods.includes(periodId)) {
      this.#refuse(input, "period", "reserve refused: accounting period " + periodId + " was pruned by retention — re-opening a deleted period is REFUSED (no re-credit, C-W04)");
    }
    const bound = normalizeDims(input.upperBound);
    // PO-7 lifecycle gate (fail-closed when the objectives port is wired).
    if (input.objectiveId && this.#opts.objectives) {
      const obj = this.#opts.objectives.get(input.objectiveId);
      if (!obj) throw new BoundsLimitExceededError("objective", "reserve refused: objective not found (fail-closed, PO-7)");
      if (obj.lifecycle !== "active") throw new BoundsLimitExceededError("objective", "reserve refused: objective lifecycle=" + obj.lifecycle + " authorizes no new work (PO-7)");
    }
    const periodExisted = this.#state.periods.some((x) => x.periodId === periodId);
    const totals = this.#periodTotals(periodId);
    // BI-8: EVERY dimension is accounted against its GLOBAL per-period cap.
    for (const k of Object.keys(bound) as Array<keyof ResourceReservationDimensions>) {
      const cap = this.#limits[k];
      const projected = totals.reserved[k] + bound[k];
      if (projected > cap) {
        this.#refuse(input, k, "limit exceeded: " + k + " projected " + projected + " > cap " + cap + " (period " + periodId + ")");
      }
    }
    // C-W04: SCOPE limits (principal / watch / objective) — enforced in
    // addition to the global caps. A missing scope cap falls back to the
    // global cap (scope totals never exceed global totals => the fallback
    // can never false-refuse).
    for (const sc of this.#scopesOf({ principalId, watchId: input.watchId, objectiveId: input.objectiveId })) {
      const existing = this.#findScope(sc.scopeType, sc.scopeId, periodId);
      const scopeCapBase = this.#opts.scopeLimits?.[sc.scopeType as "principal" | "watch" | "objective"];
      for (const k of Object.keys(bound) as Array<keyof ResourceReservationDimensions>) {
        const cap = scopeCapBase?.[k] ?? this.#limits[k];
        const projected = (existing?.reserved[k] ?? 0) + bound[k];
        if (projected > cap) {
          this.#refuse(input, k, "scope limit exceeded: " + sc.scopeType + ":" + sc.scopeId + " " + k + " projected " + projected + " > scope cap " + cap + " (period " + periodId + ")");
        }
      }
    }
    // C-W04: MISSION ENVELOPE (BI-10 aggregate envelope; enforced when
    // configured — the envelope itself accumulates unconditionally).
    const missionId = input.missionId ? String(input.missionId) : undefined;
    if (missionId && this.#opts.missionEnvelope) {
      const env = this.#findEnvelope(missionId);
      for (const k of Object.keys(bound) as Array<keyof ResourceReservationDimensions>) {
        const cap = this.#opts.missionEnvelope[k];
        if (cap === undefined) continue;
        const projected = (env?.reserved[k] ?? 0) + bound[k];
        if (projected > cap) {
          this.#refuse(input, k, "mission envelope exceeded: mission " + missionId + " " + k + " projected " + projected + " > envelope cap " + cap + " (BI-10: retries are not unlimited)");
        }
      }
    }
    // Concurrency occupancy: released slots free capacity (BI-10); slots of
    // reservations that were NEVER released (e.g. across a crash) STILL
    // occupy.
    const openSlots = this.#openSlots(periodId);
    if (openSlots + bound.concurrencySlots > this.#limits.concurrencySlots) {
      this.#refuse(input, "concurrencySlots", "concurrency slots exhausted: open " + openSlots + " + requested " + bound.concurrencySlots + " > cap " + this.#limits.concurrencySlots);
    }
    // Step 2 (BI-9): commit the reservation durably + atomically. C-W04:
    // the commit is ROLLED BACK when the durable write fails — a
    // non-durable reservation is NEVER admitted.
    const resv: ResourceReservation = {
      schemaVersion: "resource-reservation-v1",
      reservationId: reservationId(),
      principalId,
      watchId: input.watchId ? String(input.watchId) : undefined,
      objectiveId: input.objectiveId ? String(input.objectiveId) : undefined,
      missionId,
      upperBound: bound,
      reserved: bound,
      consumed: zeroDims(),
      // BI-9: when the provider lacks exact accounting a DECLARED conservative
      // estimate stands in; the estimate + basis are recorded here.
      estimateDeclared: true,
      periodId,
      reservedAt: now,
      slotsReleased: false,
    };
    const undo: Array<() => void> = [];
    try {
      // period totals
      const prevPeriodReserved = { ...totals.reserved };
      totals.reserved = addDims(prevPeriodReserved, bound);
      undo.push(() => {
        totals.reserved = prevPeriodReserved;
        if (!periodExisted) {
          const idx = this.#state.periods.indexOf(totals);
          if (idx >= 0) this.#state.periods.splice(idx, 1);
        }
      });
      // scope totals
      for (const sc of this.#scopesOf({ principalId, watchId: input.watchId, objectiveId: input.objectiveId })) {
        let st = this.#findScope(sc.scopeType, sc.scopeId, periodId);
        const created = !st;
        if (!st) {
          st = { scopeType: sc.scopeType, scopeId: sc.scopeId, periodId, reserved: zeroDims() };
          this.#state.scopes.push(st);
        }
        const prev = { ...st.reserved };
        st.reserved = addDims(prev, bound);
        undo.push(() => {
          st!.reserved = prev;
          if (created) {
            const idx = this.#state.scopes.indexOf(st!);
            if (idx >= 0) this.#state.scopes.splice(idx, 1);
          }
        });
      }
      // mission envelope
      if (missionId) {
        let env = this.#findEnvelope(missionId);
        const created = !env;
        if (!env) {
          env = { missionId, reserved: zeroDims(), retries: 0, reservationIds: [] };
          this.#state.envelopes.push(env);
        }
        const prev = { ...env.reserved };
        env.reserved = addDims(prev, bound);
        env.reservationIds.push(resv.reservationId);
        undo.push(() => {
          env!.reserved = prev;
          const at = env!.reservationIds.indexOf(resv.reservationId);
          if (at >= 0) env!.reservationIds.splice(at, 1);
          if (created) {
            const idx = this.#state.envelopes.indexOf(env!);
            if (idx >= 0) this.#state.envelopes.splice(idx, 1);
          }
        });
      }
      // reservation + slot lifecycle
      this.#state.reservations.push(resv);
      undo.push(() => {
        const idx = this.#state.reservations.indexOf(resv);
        if (idx >= 0) this.#state.reservations.splice(idx, 1);
      });
      this.#state.slotStates.push({ reservationId: resv.reservationId, state: "in_flight", updatedAt: now });
      undo.push(() => {
        const idx = this.#state.slotStates.findIndex((s) => s.reservationId === resv.reservationId);
        if (idx >= 0) this.#state.slotStates.splice(idx, 1);
      });
      this.#persist(); // THROWS DurableReservationError on failure
    } catch (e) {
      for (let i = undo.length - 1; i >= 0; i--) {
        try { undo[i](); } catch { /* rollback best-effort */ }
      }
      if (e instanceof BoundsLimitExceededError) throw e; // refusal path (already durable-or-logged)
      throw new DurableReservationError(
        "reserve REFUSED: the reservation is NOT durable — a non-durable reservation NEVER admits the provider call (missing_durable_budget_reservation: REFUSE, C-W04)",
        e,
      );
    }
    this.#opts.audit?.("bounds.reserved", { reservationId: resv.reservationId, dimension: String((bound as Record<string, number>)), periodId, missionId: missionId ?? null });
    return resv;
  }

  /** Durable refusal record + throw. The refusal is the safe outcome: if
   *  the refusal record itself cannot be persisted the error still stands
   *  (logged + audited, never silently dropped). */
  #refuse(input: { principalId: string; watchId?: string; objectiveId?: string; missionId?: string }, dimension: string, reason: string): never {
    const refusalId = "ref-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
    this.#state.refusals.push({
      refusalId, reason, dimension,
      at: this.#now(),
      principalId: input.principalId, watchId: input.watchId, objectiveId: input.objectiveId, missionId: input.missionId,
    });
    try {
      this.#persist(); // BI-5: the refusal leaves a DURABLE record
    } catch (e) {
      this.#persistRefusalRecord(refusalId, e);
    }
    this.#opts.audit?.("bounds.refused", { dimension, reason, watchId: input.watchId, objectiveId: input.objectiveId, missionId: input.missionId ?? null });
    throw new BoundsLimitExceededError(dimension, reason);
  }

  /** Step 4 (BI-9): record OBSERVED consumption when available. Recording is
   *  NOT a refund: the reserved amount stays accounted for the period
   *  (B-N05 monotonic). C-W04: a failed durable write is PROPAGATED and the
   *  in-memory consumption is rolled back (never a seemingly-recorded
   *  consumption). */
  recordConsumption(reservationId: string, consumed: Partial<ResourceReservationDimensions>): boolean {
    this.load();
    const r = this.#state.reservations.find((x) => x.reservationId === reservationId);
    if (!r) return false;
    const c = normalizeDims(consumed);
    const prev = { ...r.consumed };
    r.consumed = addDims(prev, c);
    try {
      this.#persist();
    } catch (e) {
      r.consumed = prev; // rollback: an UNPERSISTED consumption is NOT recorded
      throw e;
    }
    this.#opts.audit?.("bounds.consumption_recorded", { reservationId, consumed: c });
    return true;
  }

  /** BI-10: release the CONCURRENCY SLOTS of a reservation (termination or
   *  crash). Slot release is occupancy recovery with a durable record — it is
   *  DISTINCT from budget refund and NEVER refunds consumed/reserved budget.
   *  A gateway crash does not prove a remote inference ended: slots are
   *  recovered WITHOUT refunding and WITHOUT uncontrolled concurrency. */
  releaseSlots(reservationId: string): boolean {
    this.load();
    const r = this.#state.reservations.find((x) => x.reservationId === reservationId);
    if (!r || r.slotsReleased) return false;
    const prevReleased = r.slotsReleased;
    r.slotsReleased = true;
    const st = this.#findSlotState(reservationId);
    const prevSlot = st ? { ...st } : undefined;
    if (st) {
      st.state = "terminated";
      st.updatedAt = this.#now();
      st.basis = st.basis ?? "releaseSlots (termination asserted by caller, BI-10)";
    }
    try {
      this.#persist(); // distinct durable record (BI-10)
    } catch (e) {
      r.slotsReleased = prevReleased; // rollback — an UNPERSISTED release is NOT a release
      if (st && prevSlot) { st.state = prevSlot.state; st.updatedAt = prevSlot.updatedAt; st.basis = prevSlot.basis; }
      throw e;
    }
    this.#opts.audit?.("bounds.slots_released", { reservationId, note: "slot release, NOT budget refund (BI-10)" });
    return true;
  }

  // ==========================================================================
  // C-W04: slot lifecycle + provider-bound enforcement (ADDITIVE)
  // ==========================================================================

  /** C-W04: the operational slot lifecycle state of a reservation
   *  ("in_flight" | "indeterminate" | "terminated"), or undefined. */
  getSlotState(reservationId: string): SlotStateRec | undefined {
    this.load();
    const st = this.#findSlotState(reservationId);
    return st ? { ...st } : undefined;
  }

  /** C-W04 / BI-10: crash recovery. A gateway crash does NOT prove a remote
   *  inference ended: unreleased slots older than `graceMs` are marked
   *  "indeterminate" — they KEEP occupying capacity (no refund, no
   *  uncontrolled concurrency). The budget is NEVER refunded. */
  recoverAfterCrash(opts?: { graceMs?: number; now?: number }): { indeterminate: string[]; stillOccupyingSlots: number; budgetRefunded: 0 } {
    this.load();
    const now = opts?.now ?? this.#now();
    const graceMs = opts?.graceMs ?? 0;
    const indeterminate: string[] = [];
    for (const r of this.#state.reservations) {
      if (r.slotsReleased) continue; // already released — nothing to recover
      const st = this.#findSlotState(r.reservationId);
      if (st && st.state === "indeterminate") { indeterminate.push(r.reservationId); continue; }
      if (now - r.reservedAt >= graceMs) {
        if (st) {
          st.state = "indeterminate";
          st.updatedAt = now;
          st.basis = "crash recovery: remote termination NOT proven (BI-10) — slot keeps occupying";
        } else {
          this.#state.slotStates.push({ reservationId: r.reservationId, state: "indeterminate", updatedAt: now, basis: "crash recovery: remote termination NOT proven (BI-10) — slot keeps occupying" });
        }
        indeterminate.push(r.reservationId);
      }
    }
    this.#persist();
    let stillOccupying = 0;
    for (const r of this.#state.reservations) {
      if (!r.slotsReleased) stillOccupying += r.reserved.concurrencySlots;
    }
    this.#opts.audit?.("bounds.crash_recovery", { indeterminate: indeterminate.length, stillOccupyingSlots: stillOccupying, budgetRefunded: 0 });
    return { indeterminate, stillOccupyingSlots: stillOccupying, budgetRefunded: 0 };
  }

  /** C-W04: confirm termination with an explicit basis and release the slot
   *  (lifecycle completion: in_flight/indeterminate -> terminated). Slot
   *  release only — the budget is NEVER refunded (BI-10). */
  confirmTermination(reservationId: string, basis: string): boolean {
    const trimmed = String(basis ?? "").trim();
    if (!trimmed) {
      throw new BoundsLimitExceededError("basis", "confirmTermination refused: an explicit termination basis is required (a crash is NOT proof of termination, BI-10)");
    }
    this.load();
    const r = this.#state.reservations.find((x) => x.reservationId === reservationId);
    if (!r || r.slotsReleased) return false;
    // Record the explicit basis on the slot lifecycle BEFORE the release so
    // the durable record carries WHY termination was accepted.
    const st = this.#findSlotState(reservationId);
    if (st) {
      st.basis = trimmed;
      st.updatedAt = this.#now();
    }
    return this.releaseSlots(reservationId);
  }

  /** C-W04 token enforcement (BI-9 step 3): the REMAINING admissible bound
   *  of a reservation (upperBound MINUS consumed, clamped at 0). The
   *  provider seam MUST clamp the request to this bound (e.g. max_tokens)
   *  instead of transmitting the limit as mere metadata. */
  effectiveUpperBound(reservationId: string): ResourceReservationDimensions | undefined {
    this.load();
    const r = this.#state.reservations.find((x) => x.reservationId === reservationId);
    if (!r) return undefined;
    return subDimsClamped(r.upperBound, r.consumed);
  }

  /** C-W04 token enforcement: assert a provider request against the
   *  reservation's REMAINING bound — THROWS BoundsLimitExceededError when
   *  the request exceeds what the reservation still admits. Returns the
   *  remaining bound so the caller can clamp the request. */
  assertProviderRequest(reservationId: string, requested: Partial<ResourceReservationDimensions>): ResourceReservationDimensions {
    this.load();
    const r = this.#state.reservations.find((x) => x.reservationId === reservationId);
    if (!r) {
      throw new BoundsLimitExceededError("reservationId", "provider request refused: unknown reservation " + reservationId + " (no reservation, no inference)");
    }
    if (r.slotsReleased) {
      throw new BoundsLimitExceededError("reservationId", "provider request refused: reservation " + reservationId + " slots are released — the activity is over (BI-10)");
    }
    const remaining = subDimsClamped(r.upperBound, r.consumed);
    const req = normalizeDims(requested);
    for (const k of Object.keys(req) as Array<keyof ResourceReservationDimensions>) {
      if (req[k] > remaining[k]) {
        throw new BoundsLimitExceededError(k, "provider request refused: requested " + k + " " + req[k] + " > remaining reserved bound " + remaining[k] + " (reservation " + reservationId + "; clamp the request — BI-9 step 3)");
      }
    }
    return remaining;
  }

  /** C-W04: record a durable retry against a reservation. Retries are
   *  counted per reservation AND per mission envelope (BI-10: retries are
   *  not unlimited); optional caps via options.retryLimits. THROWS
   *  BoundsLimitExceededError when a configured retry cap is exceeded. */
  recordRetry(reservationId: string): number {
    this.load();
    const r = this.#state.reservations.find((x) => x.reservationId === reservationId);
    if (!r) return 0;
    const perRes = (this.#state.retryCounts[reservationId] ?? 0) + 1;
    let env = r.missionId ? this.#findEnvelope(r.missionId) : undefined;
    const missionRetries = env ? env.retries + 1 : 0;
    const perResCap = this.#opts.retryLimits?.perReservation;
    const perMissionCap = this.#opts.retryLimits?.perMission;
    if (perResCap !== undefined && perRes > perResCap) {
      this.#refuse({ principalId: r.principalId, watchId: r.watchId, objectiveId: r.objectiveId, missionId: r.missionId }, "retry", "retry cap exceeded: reservation " + reservationId + " retries " + perRes + " > cap " + perResCap + " (BI-10: retries are not unlimited)");
    }
    if (perMissionCap !== undefined && missionRetries > perMissionCap) {
      this.#refuse({ principalId: r.principalId, watchId: r.watchId, objectiveId: r.objectiveId, missionId: r.missionId }, "retry", "mission retry cap exceeded: mission " + (r.missionId ?? "?") + " retries " + missionRetries + " > cap " + perMissionCap + " (BI-10)");
    }
    this.#state.retryCounts[reservationId] = perRes;
    if (env) {
      env.retries = missionRetries;
    } else if (r.missionId) {
      this.#state.envelopes.push({ missionId: r.missionId, reserved: zeroDims(), retries: 1, reservationIds: [reservationId] });
    }
    try {
      this.#persist();
    } catch (e) {
      this.#state.retryCounts[reservationId] = perRes - 1; // rollback
      throw e;
    }
    this.#opts.audit?.("bounds.retry_recorded", { reservationId, missionId: r.missionId ?? null, retries: perRes });
    return perRes;
  }

  /** C-W04: the durable per-mission aggregate envelope (BI-10): reserved
   *  dims + retries + reservation ids, accumulated across periods. */
  getMissionEnvelope(missionId: string): { missionId: string; reserved: ResourceReservationDimensions; retries: number; reservationIds: string[] } | undefined {
    this.load();
    const env = this.#findEnvelope(missionId);
    return env ? { missionId: env.missionId, reserved: { ...env.reserved }, retries: env.retries, reservationIds: [...env.reservationIds] } : undefined;
  }

  get(reservationId: string): ResourceReservation | undefined {
    this.load();
    const r = this.#state.reservations.find((x) => x.reservationId === reservationId);
    return r ? { ...r } : undefined;
  }

  /** D-RG01-R3 (persisted_reservation_coverage: REQUIRED): VERIFICATION of
   *  the mission's AUTHORITATIVE AGGREGATE token reservation. ONLY the
   *  mission's OWN aggregate reservation -- reserved AT LAUNCH with the
   *  mission dimension AND the envelope token dimension (missions>0 AND
   *  tokensInput>0 in the SAME reservation) -- can authoritatively cover
   *  the per-inference TOKEN reservation of the wake/review seams. A
   *  CONFIGURED envelope is NEVER coverage (configuration is NOT a
   *  persisted reservation); a PER-INFERENCE reservation NEVER carries
   *  the mission dimension and NEVER satisfies this check. */
  hasVerifiedAggregateTokenReservation(missionId: string): boolean {
    this.load();
    const mid = String(missionId ?? "").trim();
    if (!mid) return false;
    const env = this.#findEnvelope(mid);
    if (!env) return false;
    for (const rid of env.reservationIds) {
      const r = this.#state.reservations.find((x) => x.reservationId === rid);
      if (!r || r.missionId !== mid) continue;
      const m = r.upperBound.missions;
      const t = r.upperBound.tokensInput;
      if (Number.isSafeInteger(m) && m > 0 && Number.isSafeInteger(t) && t > 0) return true;
    }
    return false;
  }

  // ==========================================================================
  // S-C adapter (presence-control-plane EvaluationBudgetPort shape)
  // ==========================================================================

  /** Adapter for S-C's EvaluationBudgetPort: S-C calls reserve({wakeId,
   *  watchId?, objectiveId?, upperBound:{inferences,tokensInput,tokensOutput}})
   *  -> {ok, reservationId?, reason?} (NEVER throws across the seam —
   *  including the C-W04 DurableReservationError / BoundsRecoveryError
   *  paths, which surface as ok:false). */
  evaluationBudgetPort(): {
    reserve(input: { wakeId: string; watchId?: string; objectiveId?: string; upperBound: { inferences: number; tokensInput: number; tokensOutput: number } }): { ok: boolean; reservationId?: string; reason?: string };
    recordConsumption?(reservationId: string, consumed: { inferences: number; tokensInput: number; tokensOutput: number }): void;
    releaseSlots?(reservationId: string): void;
  } {
    return {
      reserve: (input) => {
        try {
          const r = this.reserve({
            principalId: "runtime:presence-evaluation",
            watchId: input.watchId,
            objectiveId: input.objectiveId,
            missionId: input.wakeId,
            upperBound: { wakes: 1, inferences: input.upperBound.inferences, tokensInput: input.upperBound.tokensInput, tokensOutput: input.upperBound.tokensOutput, concurrencySlots: 1 },
          });
          return { ok: true, reservationId: r.reservationId };
        } catch (e) {
          return { ok: false, reason: String(e instanceof Error ? e.message : e) };
        }
      },
      recordConsumption: (reservationId, consumed) => {
        try {
          this.recordConsumption(reservationId, consumed);
        } catch (e) {
          // C-W04: the consumption is NOT recorded when the write failed —
          // audited, never silently swallowed.
          this.#opts.audit?.("bounds.port_consumption_failed", { reservationId, error: String(e instanceof Error ? e.message : e) });
        }
      },
      releaseSlots: (reservationId) => {
        try {
          this.releaseSlots(reservationId);
        } catch (e) {
          this.#opts.audit?.("bounds.port_release_failed", { reservationId, error: String(e instanceof Error ? e.message : e) });
        }
      },
    };
  }

  // ==========================================================================
  // Observability
  // ==========================================================================

  snapshot(): { limits: ResourceReservationDimensions; periods: PeriodTotals[]; reservations: ResourceReservation[]; refusals: BoundsState["refusals"]; scopes: ScopeTotal[]; envelopes: MissionEnvelope[]; prunedPeriods: string[] } {
    this.load();
    return {
      limits: { ...this.#limits },
      periods: this.#state.periods.map((p) => ({ ...p, reserved: { ...p.reserved } })),
      reservations: this.#state.reservations.map((r) => ({ ...r })),
      refusals: this.#state.refusals.slice(-50),
      scopes: this.#state.scopes.map((s) => ({ ...s, reserved: { ...s.reserved } })),
      envelopes: this.#state.envelopes.map((e) => ({ ...e, reserved: { ...e.reserved }, reservationIds: [...e.reservationIds] })),
      prunedPeriods: [...this.#state.prunedPeriods],
    };
  }
}