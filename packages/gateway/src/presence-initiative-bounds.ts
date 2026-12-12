// SPEC-C001 — Presence Initiative Bounds (S-B / Tranche C, deliverable C-001).
//
// Bounded-initiative enforcement: the durable reservation ledger behind
// BI-4..BI-10 (§2.5.1). THIS FILE owns the export `PresenceInitiativeBounds`
// (S-D INT-C import surface):
//
//   new PresenceInitiativeBounds({ stateDir, limits: Partial<ResourceReservationDimensions> })
//   reserve({ principalId, watchId?, objectiveId?, missionId?, upperBound, periodId? })
//       -> ResourceReservation   (atomic admission BI-5; THROWS when a limit
//                                 would be exceeded — fail-closed, durable
//                                 refusal record)
//   releaseSlots(reservationId)  (slotsReleased=true; consumed budget is
//                                 NEVER refunded — BI-10: slot release is
//                                 occupancy recovery, DISTINCT from budget
//                                 refund; a crash never auto-refunds, BI-9
//                                 step 5 / B-N05)
//   get(reservationId)            -> ResourceReservation | undefined
//
// The five-step conservative protocol (BI-9): (1) the admissible UPPER BOUND
// is supplied/computed BEFORE the call; (2) reserve() writes it durably +
// atomically against ALL applicable limits (single-writer event loop +
// synchronous read-modify-write + atomicWrite = CAS-equivalent inside the
// gateway process); (3) the caller enforces the bound for real on the
// provider request / loop; (4) recordConsumption() records OBSERVED
// consumption when available; (5) on crash / indeterminate consumption the
// reservation is NEVER auto-refunded.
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

export interface PresenceInitiativeBoundsOptions {
  /** Sibling durable store dir (atomicWrite). Omit => in-memory only. */
  stateDir?: string;
  /** Per-period caps, one per resource dimension (BI-8). Partial: missing
   *  dimensions fall back to conservative defaults. */
  limits?: Partial<ResourceReservationDimensions>;
  /** Optional objective lifecycle gate (fail-closed when wired). */
  objectives?: ObjectiveAccountingPort;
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

// ============================================================================
// Durable store shapes
// ============================================================================

interface PeriodTotals {
  periodId: string;
  reserved: ResourceReservationDimensions;
}

interface BoundsState {
  savedAt: number;
  /** Explicit accounting periods (BI-7): totals are keyed by periodId and
   *  NEVER re-credited — a restart / clock regression / period-boundary race
   *  only ever ADDS to a recorded period. */
  periods: PeriodTotals[];
  reservations: ResourceReservation[];
  refusals: Array<{ refusalId: string; reason: string; dimension: string; principalId?: string; watchId?: string; objectiveId?: string; missionId?: string; at: number }>;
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

let idSeq = 0;
function reservationId(): string {
  idSeq = (idSeq + 1) % 1_000_000;
  return "resv-" + Date.now().toString(36) + "-" + idSeq.toString(36) + "-" + Math.random().toString(36).slice(2, 8);
}

// ============================================================================
// PresenceInitiativeBounds
// ============================================================================

export class PresenceInitiativeBounds {
  #opts: PresenceInitiativeBoundsOptions;
  #limits: ResourceReservationDimensions;
  #storeFile: string | null = null;
  #loaded = false;
  #state: BoundsState = { savedAt: 0, periods: [], reservations: [], refusals: [] };

  constructor(opts: PresenceInitiativeBoundsOptions = {}) {
    // Node constraint: NO constructor parameter properties.
    this.#opts = opts;
    this.#limits = { ...DEFAULT_BOUNDS_LIMITS, ...(opts.limits ?? {}) };
    if (opts.stateDir) this.#storeFile = join(opts.stateDir, "initiative-bounds-state.json");
  }

  load(): void {
    if (this.#loaded) return;
    this.#loaded = true;
    if (!this.#storeFile || !existsSync(this.#storeFile)) return;
    try {
      const raw = JSON.parse(readFileSync(this.#storeFile, "utf-8")) as Partial<BoundsState>;
      this.#state = {
        savedAt: Number(raw.savedAt) || 0,
        periods: Array.isArray(raw.periods) ? raw.periods : [],
        reservations: Array.isArray(raw.reservations) ? raw.reservations : [],
        refusals: Array.isArray(raw.refusals) ? raw.refusals : [],
      };
    } catch (e) {
      this.#opts.log?.("bounds load failed (starting empty): " + String(e));
    }
  }

  #persist(): void {
    if (!this.#storeFile) return;
    try {
      mkdirSync(dirname(this.#storeFile), { recursive: true });
      // Bounded retention: last 14 periods + last 5000 reservations + last 200 refusals.
      const periods = this.#state.periods.slice(-14);
      const reservations = this.#state.reservations.slice(-5000);
      atomicWrite(this.#storeFile, JSON.stringify({ savedAt: Date.now(), periods, reservations, refusals: this.#state.refusals.slice(-200) }));
      this.#state.periods = periods;
      this.#state.reservations = reservations;
    } catch (e) {
      this.#opts.log?.("bounds persist failed: " + String(e));
    }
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

  /** Open concurrency slots = reserved concurrencySlots MINUS released ones
   *  (BI-10: slots are occupancy; released slots free capacity but NEVER
   *  refund the consumed budget). */
  #openSlots(periodId: string): number {
    let open = 0;
    for (const r of this.#state.reservations) {
      if (r.periodId === periodId && !r.slotsReleased) open += r.reserved.concurrencySlots;
    }
    void open;
    return this.#periodTotals(periodId).reserved.concurrencySlots - this.#releasedSlots(periodId);
  }

  #releasedSlots(periodId: string): number {
    let rel = 0;
    for (const r of this.#state.reservations) {
      if (r.periodId === periodId && r.slotsReleased) rel += r.reserved.concurrencySlots;
    }
    return rel;
  }

  // ==========================================================================
  // reserve — the durable, atomic, pre-call admission (BI-4/BI-5/BI-9)
  // ==========================================================================

  /** Reserve an upper bound BEFORE the waking activity / model call (BI-4).
   *  Atomic admission (BI-5): the check + the durable write happen in one
   *  synchronous step; a second concurrent wake against the same remaining
   *  budget sees the committed totals (single-writer event loop) and is
   *  REFUSED — the refusal leaves a durable record, never a silent drop.
   *  THROWS BoundsLimitExceededError when a limit would be exceeded. */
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
    this.load();
    const now = this.#now();
    if (!String(input.principalId ?? "").trim()) {
      throw new BoundsLimitExceededError("principalId", "reserve refused: principalId required (bounded identity, never a caller-forged privilege)");
    }
    const periodId = String(input.periodId ?? this.defaultPeriodId(now));
    const bound = normalizeDims(input.upperBound);
    // PO-7 lifecycle gate (fail-closed when the objectives port is wired).
    if (input.objectiveId && this.#opts.objectives) {
      const obj = this.#opts.objectives.get(input.objectiveId);
      if (!obj) throw new BoundsLimitExceededError("objective", "reserve refused: objective not found (fail-closed, PO-7)");
      if (obj.lifecycle !== "active") throw new BoundsLimitExceededError("objective", "reserve refused: objective lifecycle=" + obj.lifecycle + " authorizes no new work (PO-7)");
    }
    const totals = this.#periodTotals(periodId);
    // BI-8: EVERY dimension is accounted against its cap.
    for (const k of Object.keys(bound) as Array<keyof ResourceReservationDimensions>) {
      const cap = this.#limits[k];
      const projected = totals.reserved[k] + bound[k];
      if (projected > cap) {
        const reason = "limit exceeded: " + k + " projected " + projected + " > cap " + cap + " (period " + periodId + ")";
        this.#state.refusals.push({
          refusalId: "ref-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8),
          reason, dimension: k, at: now,
          principalId: input.principalId, watchId: input.watchId, objectiveId: input.objectiveId, missionId: input.missionId,
        });
        this.#persist(); // BI-5: the refusal leaves a DURABLE record
        this.#opts.audit?.("bounds.refused", { dimension: k, reason, watchId: input.watchId, objectiveId: input.objectiveId });
        throw new BoundsLimitExceededError(k, reason);
      }
    }
    // Concurrency occupancy: released slots free capacity (BI-10).
    const openSlots = this.#openSlots(periodId);
    if (openSlots + bound.concurrencySlots > this.#limits.concurrencySlots) {
      const reason = "concurrency slots exhausted: open " + openSlots + " + requested " + bound.concurrencySlots + " > cap " + this.#limits.concurrencySlots;
      this.#state.refusals.push({ refusalId: "ref-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8), reason, dimension: "concurrencySlots", at: now, principalId: input.principalId, watchId: input.watchId, objectiveId: input.objectiveId, missionId: input.missionId });
      this.#persist();
      this.#opts.audit?.("bounds.refused", { dimension: "concurrencySlots", reason });
      throw new BoundsLimitExceededError("concurrencySlots", reason);
    }
    // Step 2 (BI-9): commit the reservation durably + atomically.
    const resv: ResourceReservation = {
      schemaVersion: "resource-reservation-v1",
      reservationId: reservationId(),
      principalId: String(input.principalId),
      watchId: input.watchId ? String(input.watchId) : undefined,
      objectiveId: input.objectiveId ? String(input.objectiveId) : undefined,
      missionId: input.missionId ? String(input.missionId) : undefined,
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
    totals.reserved = addDims(totals.reserved, bound);
    this.#state.reservations.push(resv);
    this.#persist();
    this.#opts.audit?.("bounds.reserved", { reservationId: resv.reservationId, dimension: String((bound as Record<string, number>)), periodId });
    return resv;
  }

  /** Step 4 (BI-9): record OBSERVED consumption when available. Recording is
   *  NOT a refund: the reserved amount stays accounted for the period
   *  (B-N05 monotonic). */
  recordConsumption(reservationId: string, consumed: Partial<ResourceReservationDimensions>): boolean {
    this.load();
    const r = this.#state.reservations.find((x) => x.reservationId === reservationId);
    if (!r) return false;
    const c = normalizeDims(consumed);
    r.consumed = addDims(r.consumed, c);
    this.#persist();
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
    r.slotsReleased = true;
    this.#persist(); // distinct durable record (BI-10)
    this.#opts.audit?.("bounds.slots_released", { reservationId, note: "slot release, NOT budget refund (BI-10)" });
    return true;
  }

  get(reservationId: string): ResourceReservation | undefined {
    this.load();
    const r = this.#state.reservations.find((x) => x.reservationId === reservationId);
    return r ? { ...r } : undefined;
  }

  // ==========================================================================
  // S-C adapter (presence-control-plane EvaluationBudgetPort shape)
  // ==========================================================================

  /** Adapter for S-C's EvaluationBudgetPort: S-C calls reserve({wakeId,
   *  watchId?, objectiveId?, upperBound:{inferences,tokensInput,tokensOutput}})
   *  -> {ok, reservationId?, reason?} (NEVER throws across the seam). */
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
      recordConsumption: (reservationId, consumed) => { this.recordConsumption(reservationId, consumed); },
      releaseSlots: (reservationId) => { this.releaseSlots(reservationId); },
    };
  }

  // ==========================================================================
  // Observability
  // ==========================================================================

  snapshot(): { limits: ResourceReservationDimensions; periods: PeriodTotals[]; reservations: ResourceReservation[]; refusals: BoundsState["refusals"] } {
    this.load();
    return { limits: { ...this.#limits }, periods: this.#state.periods.map((p) => ({ ...p, reserved: { ...p.reserved } })), reservations: this.#state.reservations.map((r) => ({ ...r })), refusals: this.#state.refusals.slice(-50) };
  }
}