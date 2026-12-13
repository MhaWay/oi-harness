// SPEC-C001 — Presence Attention Scheduler (S-B / Tranche C, deliverable C-001).
//
// THIS FILE owns the export `PresenceAttentionScheduler` (S-D INT-C import
// surface):
//
//   new PresenceAttentionScheduler({ stateDir, eventLog?, ledger? })
//   configureWatch({ watchId, ownerPrincipalId, remit, governed,
//                    bounds: { wakesPerDay, cooldownMs, frequencyPerMinute? } })
//   emit({ watchId, kind, payload?, dedupKey?, coalescenceKey?, causedBy?,
//          oiGenerated? })
//       -> { outcome: queued | coalesced | refused_cooldown | refused_budget
//             | refused_frequency | refused_remit | refused_suspended,
//            wakeId?, reason? }
//   pump()                    // synchronous; delivers queued wake requests
//   getBoundsState(watchId)   // -> { wakesUsed, suspended }
//   suspendWatch(watchId)
//   recordNodeState(sample) / rankCandidates(candidates)   // NS-2 surface
//
// C-N01 (L'evento non è autorità): an event may JUSTIFY a cognitive
// evaluation; it NEVER confers a grant, an approval or an authority ceiling.
// emit() runs the deterministic pre-filters (R-6: LLM LAST) and produces at
// most a QUEUED WAKE REQUEST — a typed evaluation request carrying the event
// as EVIDENCE. pump() delivers the wake request to S-C's Control Plane
// (PresenceControlPlane.processWake), which evaluates (IGNORE/RESCHEDULE/
// ACT_PROPOSAL) and AUTHORIZES. This module never launches, never calls
// chat() with a mutating wake, never writes grants (R-1), and a degraded
// node state NEVER changes authority (NS-2/C-N01: re-prioritization only).
//
// Reuse-first (R-7/A-1): thin layer over the REUSED InitiativeRuntime
// skeleton concepts (watch/config persistence, judge/fire discipline). NO
// fork of scheduler / initiative / grants / toolbroker / dispatch-gate /
// audit / loop.
//
// Shared ports (defined here — the attention front — so ALL S-B components
// agree on ONE shape). They mirror the REAL S-A/S-C surfaces structurally:
//   - PresenceEventLogPort: S-A core PresenceEventLog (append/list/get;
//     append input == PresenceEventNormalizeInput shape: kind + source +
//     identities; the log stamps origin/seq/recordedAt with the frozen
//     helpers — caller text can never forge them).
//   - WakeLedgerPort: S-A PresenceWakeLedger.reserve(WakeReserveInput).
//   - ControlPlaneWakePort: S-C PresenceControlPlane.processWake(WakeRequest)
//     (extensible seam; the request NEVER carries grants/ceilings).
//
// Opt-in gated (A-3): constructed/wired by the LEAD only when governed mode
// is ON; with opt-in OFF this module is never constructed (bit-identical to
// b21c19d). Governed watches never downgrade to legacy callbacks (TS-7): if
// the governed seam is unavailable the wake FAILS CLOSED (never a direct
// chat, never automatic_legacy_fallback).
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { atomicWrite, derivePresenceEventIdentities, stampPresenceEventCausality, validatePresenceEvent } from "@o-harness/core";
import type {
  GovernedRoutingPolicy,
  NodeStateDimension,
  NodeStateSample,
  PresenceEvent,
  PresenceEventSourceKind,
} from "@o-harness/core";
import type { PresenceInitiativeBounds } from "./presence-initiative-bounds.ts";

// ============================================================================
// Shared ports (structural mirrors of the real S-A / S-C surfaces)
// ============================================================================

/** S-A PresenceEventNormalizeInput shape (presence-normalizer.ts). The log
 *  derives eventId (when absent, deterministically from the identities),
 *  origin/trust/causality with the FROZEN helpers — caller text can never
 *  forge origin/trust/causality (EI-1/EI-11/EI-13). */
export interface PresenceEventAppendInput {
  kind: string;
  source: { authPrincipalId?: string; authDeviceId?: string; serviceId?: string; kind: PresenceEventSourceKind };
  /** EI-12 occurrence identity (optional; deterministic when absent). */
  eventId?: string;
  /** EI-12 retransmission identity. */
  dedupKey: string;
  /** EI-12 attention-equivalence identity. */
  coalescenceKey: string;
  payload?: Record<string, unknown>;
  causedBy?: readonly string[];
  /** Runtime-determined (EI-13): true only when OI generated this event. */
  oiGenerated?: boolean;
  /** TS-9 governed routing flag, persisted on the event. */
  governed?: boolean;
  /** EI-16 mission ids referenced BY VALUE. */
  missionRefs?: readonly string[];
}

/** Minimal consumption surface of S-A's PresenceEventLog (append/list/get).
 *  Methods are OPTIONAL so partial test stubs satisfy the port; a missing
 *  append sink degrades the event_persisted bookend to a recorded local
 *  fallback (the wake still never confers authority). */
export interface PresenceEventLogPort {
  append?(input: PresenceEventAppendInput): PresenceEvent;
  list?(opts?: { sinceSeq?: number; limit?: number; kind?: string; coalescenceKey?: string }): PresenceEvent[];
  get?(eventId: string): PresenceEvent | null | undefined;
}

/** S-A WakeLedger consumption surface (WakeReserveInput shape). Optional:
 *  when wired, every queued wake is reserved in the durable ledger BEFORE
 *  delivery (wake_reserved precedes evaluation, EI-7). */
export interface WakeLedgerPort {
  reserve?(input: { eventId: string; coalescenceKey: string; watchId: string; budgetReservationId?: string; wakeId?: string }): unknown;
}

/** S-C Control Plane wake-request seam (mirrors presence-control-plane.ts
 *  WakeRequest; extensible — S-C may add fields; S-B only ever calls
 *  processWake). The request carries the event as EVIDENCE + motivation +
 *  the significant-condition verdict computed at the C-N01 gate — it NEVER
 *  carries grants, approvals or a ceiling (C-N01/R-1). */
export interface ControlPlaneWake {
  wakeId: string;
  eventId: string;
  watchId: string;
  objectiveId?: string;
  event: PresenceEvent;
  watch: {
    id: string;
    /** BI-3 / AU-5: the remit is an enforced bound (limits, never creates). */
    remit: readonly string[];
    /** C-F06-R2 (witness fix): the EXPLICIT owner-declared ACTION scope —
     *  the ONLY ceiling source of the AU-5 intersection (the
     *  OBSERVATIONAL remit NEVER confers authority — the SAME semantic
     *  separation as the converged #deliverWake path). ABSENT/empty =>
     *  the derivation sees an EMPTY action scope => REFUSE_ACT (fail
     *  closed). */
    actions?: readonly string[];
    /** AU-4: standing authorizations persisted by the owner. */
    standingAuthorizations: readonly string[];
    /** TS-9: governed flag persisted on the watch. */
    governed: boolean;
  };
  governed: boolean;
  motivation: string;
  significantCondition: boolean;
  interventionHints?: readonly string[];
}

export interface ControlPlaneWakeOutcome {
  ok: boolean;
  stage?: string;
  reason?: string;
  evaluation?: { kind?: string };
}

export interface ControlPlaneWakePort {
  processWake(wake: ControlPlaneWake): ControlPlaneWakeOutcome | Promise<ControlPlaneWakeOutcome>;
}

// ============================================================================
// Watch configuration + wake records (durable, sibling atomic-JSON store)
// ============================================================================

export interface WatchBoundsConfig {
  /** BI-1: per-watch wake budget for the recorded daily period. */
  wakesPerDay: number;
  /** BI-1: minimum interval between fires. */
  cooldownMs: number;
  /** Optional per-minute frequency cap. */
  frequencyPerMinute?: number;
  /** BI-1: consecutive no-op wakes before presence-layer suspend (default 3). */
  stagnationMaxNoOpWakes?: number;
}

export interface WatchConfig {
  watchId: string;
  /** AU-4: the watch is configured ONLY by its authorization owner. */
  ownerPrincipalId: string;
  /** Enforced remit bound (BI-3: enforce-or-remove; never decorative). */
  remit: readonly string[];
  /** C-F02 (REV-C-001-07): the EXPLICIT owner-declared ACTION SCOPE for
   *  this watch — a SPECIFIC SUBSET of the owner's capabilities, kept
   *  SEPARATE from the observational remit (observes vs actions). ABSENT
   *  => NO action scope: the registration NEVER auto-adds the owner's
   *  standing authorizations (the derivation then sees an EMPTY action
   *  scope => fail-closed refusal). */
  actions?: readonly string[];
  /** TS-9: persisted, non-downgrade governed flag. */
  governed: boolean;
  /** TS-9 governed routing policy record (frozen contract). */
  policy: GovernedRoutingPolicy;
  bounds: WatchBoundsConfig;
  objectiveId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface WakeRecordLocal {
  wakeId: string;
  watchId: string;
  state: "queued" | "delivered" | "cancelled";
  eventId: string;
  dedupKey: string;
  coalescenceKey: string;
  kind: string;
  payloadDigest: string;
  /** EI-13: runtime-stamped OI-generation flag (frozen helper). */
  oiGenerated: boolean;
  causedBy: readonly string[];
  /** R-2 motivation computed at the C-N01 gate (never empty when queued). */
  motivation: string;
  significantCondition: boolean;
  /** Evidence passthrough (contract f4f660e: proposed effects travel as DATA
   *  for the Control Plane's PO-11 replay check — never as authority). */
  proposedEffects?: readonly string[];
  budgetReservationId?: string;
  enqueuedAt: number;
  deliveredAt?: number;
  /** Bookend deferred because the wired sink refused at emit time (pump
   *  re-attempts it idempotently and FAILS CLOSED before dispatch). */
  eventBookendPending?: boolean;
  outcome?: { ok: boolean; stage?: string; reason?: string };
}

interface WatchRuntimeState {
  watchId: string;
  /** BI-7: recorded period boundary; restarts never re-credit. */
  periodStart: number;
  wakesUsed: number;
  lastEmittedAt?: number;
  /** Rolling per-minute frequency window timestamps (bounded). */
  freqWindow: number[];
  /** BI-1: consecutive no-op wakes -> suspend (presence layer, keyed by
   *  watch — NEVER a mission's noteStagnationEpisode, BI-2 rev.01). */
  noOpStreak: number;
  suspended: boolean;
  suspendedAt?: number;
  suspendReason?: string;
  /** EI-12 retransmission identity memory (bounded). */
  seenDedupKeys: Array<{ dedupKey: string; wakeId: string; at: number }>;
  updatedAt: number;
}

interface AttentionState {
  savedAt: number;
  watches: WatchConfig[];
  runtime: WatchRuntimeState[];
  wakes: WakeRecordLocal[];
  /** §2.10 node-state samples (bounded; NS-2 re-prioritization input). */
  nodeSamples: NodeStateSample[];
}

export type EmitOutcome =
  | "queued"
  | "coalesced"
  | "refused_cooldown"
  | "refused_budget"
  | "refused_frequency"
  | "refused_remit"
  | "refused_suspended";

export interface EmitResult {
  outcome: EmitOutcome;
  wakeId?: string;
  reason?: string;
}

/** C-W01-R (REV-C-001-06 residual, P0_UNIFIED_GOVERNED_PIPELINE): the
 *  admit() gate result — the C-N01 deterministic pre-filter as a
 *  STANDALONE admission probe. `admitted: true` => the wake MAY proceed
 *  (the caller commits its OWN reservation + the shared admission
 *  accounting via recordAdmission); otherwise the structured refusal
 *  (the SAME outcome vocabulary as emit()). ONE gate implementation —
 *  emit() and the converged wake paths (#deliverWake) can NEVER diverge. */
export interface AdmitResult {
  admitted: boolean;
  outcome?: EmitOutcome;
  reason?: string;
  wakeId?: string;
}

export interface EmitInput {
  watchId: string;
  kind: string;
  payload?: Record<string, unknown>;
  dedupKey?: string;
  coalescenceKey?: string;
  causedBy?: readonly string[];
  /** Runtime-determined OI-generation flag (EI-13). The frozen causality
   *  helper stamps it; over-depth chains FAIL CLOSED (never truncated). */
  oiGenerated?: boolean;
}

export interface CandidateRankInput {
  candidateId: string;
  watchId: string;
  priority: number;
}

export interface PresenceAttentionSchedulerOptions {
  /** Sibling durable store dir. */
  stateDir?: string;
  /** S-A PresenceEventLog (append/list/get). Optional: without a sink the
   *  event_persisted bookend degrades to a recorded local fallback. */
  eventLog?: PresenceEventLogPort;
  /** S-A WakeLedger (reserve). Optional. */
  ledger?: WakeLedgerPort;
  /** S-C Control Plane seam (processWake). Absent => pump() FAILS CLOSED
   *  (the wake is never delivered directly — no legacy fallback, TS-7). */
  controlPlane?: ControlPlaneWakePort;
  /** Optional budget layer (BI-4 reservation through PresenceInitiativeBounds). */
  bounds?: PresenceInitiativeBounds;
  /** Optional objective lifecycle gate (PO-7). */
  objectives?: { get(objectiveId: string): { lifecycle?: string } | null | undefined };
  /** C-F06-R2 (witness fix): the OWNER-AUTHORIZATIONS resolver — the
   *  gateway wires its EXISTING #ownerAuthorizations seam (per-principal
   *  strict isolation when the map is wired; flat single-owner
   *  otherwise) so the initiative ingress path carries the owner's
   *  PERSISTED standing authorizations (the SAME source of the AU-5
   *  intersection as the converged path). OPTIONAL: absent => the
   *  fail-closed placeholder stands (an EMPTY derived ceiling =>
   *  REFUSE_ACT — unchanged). */
  ownerAuthorizations?: (ownerPrincipalId: string) => readonly string[];
  /** Optional bridge to the REUSED InitiativeRuntime instance (legacy
   *  passthrough for NEVER-governed watches; the skeleton is never forked). */
  runtime?: { emit?(sig: unknown): void; list?(): Array<{ id: string; enabled: boolean; dotSessionId?: string }> };
  serviceId?: string;
  audit?: (event: string, meta: Record<string, unknown>) => void;
  broadcast?: (topic: string, data: unknown) => void;
  log?: (m: string) => void;
  now?: () => number;
}

// ============================================================================
// Helpers
// ============================================================================

function digest(text: unknown): string {
  return createHash("sha1").update(typeof text === "string" ? text : JSON.stringify(text ?? null)).digest("hex").slice(0, 16);
}

function remitKeywords(remit: readonly string[]): string[] {
  const out: string[] = [];
  for (const entry of remit) {
    for (const w of String(entry ?? "").toLowerCase().split(/[\s,]+/)) {
      if (w.length > 2) out.push(w);
    }
  }
  return out;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** NS-2: a node-state dimension below this value counts as degraded. */
const DEGRADED_THRESHOLD = 0.5;

// ============================================================================
// PresenceAttentionScheduler
// ============================================================================

export class PresenceAttentionScheduler {
  #opts: PresenceAttentionSchedulerOptions;
  #storeFile: string | null = null;
  #loaded = false;
  #state: AttentionState = { savedAt: 0, watches: [], runtime: [], wakes: [], nodeSamples: [] };
  // C-F06-R2 (REV-C-001-09): the in-flight ASYNC delivery promises (the
  // Control Plane outcomes pump() fires). The gateway's quiescent drain
  // OWNS them via pendingDeliveries() — an EMPTY drain queue does NOT
  // prove the absence of governed work.
  #pendingDeliveries = new Set<Promise<unknown>>();

  constructor(opts: PresenceAttentionSchedulerOptions = {}) {
    // Node constraint: NO constructor parameter properties.
    this.#opts = opts;
    if (opts.stateDir) this.#storeFile = join(opts.stateDir, "attention-state.json");
  }

  load(): void {
    if (this.#loaded) return;
    this.#loaded = true;
    if (!this.#storeFile || !existsSync(this.#storeFile)) return;
    try {
      const raw = JSON.parse(readFileSync(this.#storeFile, "utf-8")) as Partial<AttentionState>;
      this.#state = {
        savedAt: Number(raw.savedAt) || 0,
        watches: Array.isArray(raw.watches) ? raw.watches : [],
        runtime: Array.isArray(raw.runtime) ? raw.runtime : [],
        wakes: Array.isArray(raw.wakes) ? raw.wakes : [],
        nodeSamples: Array.isArray(raw.nodeSamples) ? raw.nodeSamples : [],
      };
    } catch (e) {
      this.#opts.log?.("attention load failed (starting empty): " + String(e));
    }
  }

  #persist(): void {
    if (!this.#storeFile) return;
    try {
      mkdirSync(dirname(this.#storeFile), { recursive: true });
      // Bounded retention: last 500 wake records + last 200 node samples.
      const wakes = this.#state.wakes.slice(-500);
      const nodeSamples = this.#state.nodeSamples.slice(-200);
      atomicWrite(this.#storeFile, JSON.stringify({ savedAt: Date.now(), watches: this.#state.watches, runtime: this.#state.runtime, wakes, nodeSamples }));
      this.#state.wakes = wakes;
      this.#state.nodeSamples = nodeSamples;
    } catch (e) {
      this.#opts.log?.("attention persist failed: " + String(e));
    }
  }

  #now(): number { return this.#opts.now ? this.#opts.now() : Date.now(); }

  // ==========================================================================
  // configureWatch (AU-4: configured by its owner; TS-9: persisted policy)
  // ==========================================================================

  configureWatch(p: {
    watchId: string;
    ownerPrincipalId: string;
    remit: readonly string[] | string;
    /** C-F02: the EXPLICIT owner-declared action scope (subset). */
    actions?: readonly string[] | string;
    governed: boolean;
    bounds: WatchBoundsConfig;
    objectiveId?: string;
  }): WatchConfig {
    this.load();
    const id = String(p.watchId ?? "");
    if (!id) throw new Error("attention.configureWatch: watchId required");
    if (!String(p.ownerPrincipalId ?? "").trim()) throw new Error("attention.configureWatch: ownerPrincipalId required (AU-4: a watch is configured ONLY by its authorization owner)");
    const remit = Array.isArray(p.remit) ? p.remit.map(String) : String(p.remit ?? "").split(/[\s,]+/).filter(Boolean);
    // C-F02: the action scope normalizes SEPARATELY (observes vs actions).
    const actions = p.actions === undefined
      ? undefined
      : (Array.isArray(p.actions) ? p.actions.map(String) : String(p.actions).split(/[\s,]+/).filter(Boolean));
    if (!p.bounds || !(p.bounds.wakesPerDay >= 0) || !(p.bounds.cooldownMs >= 0)) {
      throw new Error("attention.configureWatch: bounds.wakesPerDay + bounds.cooldownMs required (BI-1)");
    }
    const now = this.#now();
    const policy: GovernedRoutingPolicy = {
      schemaVersion: "governed-routing-policy-v1",
      watchId: id,
      governed: !!p.governed,
      nonDowngrade: true,
      updatedAt: now,
    };
    let w = this.#state.watches.find((x) => x.watchId === id);
    if (w && w.policy.governed && !p.governed) {
      // TS-7/TS-9 non-downgrade: a governed watch NEVER restores legacy
      // callbacks; the configuration is refused.
      throw new Error("attention.configureWatch: TS-7/TS-9 non-downgrade — a governed watch never restores legacy callbacks");
    }
    if (!w) {
      w = {
        watchId: id,
        ownerPrincipalId: String(p.ownerPrincipalId),
        remit,
        ...(actions !== undefined && actions.length > 0 ? { actions } : {}),
        governed: !!p.governed,
        policy,
        bounds: { ...p.bounds },
        objectiveId: p.objectiveId ? String(p.objectiveId) : undefined,
        createdAt: now,
        updatedAt: now,
      };
      this.#state.watches.push(w);
      this.#runtimeState(id);
    } else {
      w.ownerPrincipalId = String(p.ownerPrincipalId);
      w.remit = remit;
      // C-F02: the action scope is RE-DECLARED on reconfiguration (an
      // absent scope is NOT substituted with the owner's authorizations).
      w.actions = actions !== undefined && actions.length > 0 ? actions : undefined;
      w.governed = !!p.governed;
      w.policy = policy;
      w.bounds = { ...p.bounds };
      w.objectiveId = p.objectiveId ? String(p.objectiveId) : undefined;
      w.updatedAt = now;
    }
    this.#persist();
    this.#opts.audit?.("attention.watch_configured", { watchId: id, governed: !!p.governed });
    return { ...w };
  }

  getWatch(watchId: string): WatchConfig | undefined {
    this.load();
    const w = this.#state.watches.find((x) => x.watchId === String(watchId));
    return w ? { ...w } : undefined;
  }

  listWatches(): WatchConfig[] {
    this.load();
    return this.#state.watches.map((w) => ({ ...w }));
  }

  #runtimeState(watchId: string): WatchRuntimeState {
    let s = this.#state.runtime.find((x) => x.watchId === watchId);
    if (!s) {
      s = { watchId, periodStart: this.#periodStart(this.#now()), wakesUsed: 0, noOpStreak: 0, suspended: false, freqWindow: [], seenDedupKeys: [], updatedAt: this.#now() };
      this.#state.runtime.push(s);
    }
    return s;
  }

  /** BI-7: recorded daily period boundary. Rollover only when `now` advances
   *  past it; a restart / clock regression NEVER re-credits (the persisted
   *  periodStart + wakesUsed stand). */
  #periodStart(now: number): number {
    return Math.floor(now / DAY_MS) * DAY_MS;
  }

  #rollPeriod(s: WatchRuntimeState, now: number): void {
    const ps = this.#periodStart(now);
    if (ps > s.periodStart) {
      s.periodStart = ps;
      s.wakesUsed = 0; // a NEW recorded period may carry a new budget (BI-7)
    }
    // now < periodStart => clock regression: keep the consumed counters.
  }

  // ==========================================================================
  // emit — the C-N01 gate (deterministic, BEFORE any wake / model call)
  // ==========================================================================

  emit(p: EmitInput): EmitResult {
    this.load();
    // C-W01-R (REV-C-001-06 residual, P0_UNIFIED_GOVERNED_PIPELINE): the
    // C-N01 gate IS admit() — ONE implementation shared with the converged
    // wake paths (#deliverWake: schedule fire / occurrence sweep / recovery
    // re-evaluation / initiative bridge). emit() NEVER forks the gate:
    // admission behaviour can NEVER diverge between the paths.
    const a = this.admit(p);
    if (!a.admitted) {
      return {
        outcome: (a.outcome ?? "refused_remit") as EmitOutcome,
        ...(a.reason !== undefined ? { reason: a.reason } : {}),
        ...(a.wakeId !== undefined ? { wakeId: a.wakeId } : {}),
      };
    }
    const now = this.#now();
    const watchId = String(p.watchId ?? "");
    const watch = this.#state.watches.find((w) => w.watchId === watchId);
    if (!watch) return { outcome: "refused_remit", reason: "unknown watch: no owner-declared remit (BI-3)" };
    // C-W01-R: the commit-side identities/stamp RECOMPUTE the SAME frozen
    // deterministic helpers admit() used (pure functions — INT-C-X1-C1
    // determinism); the GATE itself is the single admit() implementation.
    const kind = String(p.kind ?? "");
    const dedupKey = String(p.dedupKey ?? digest([watchId, kind, p.payload]));
    const coalescenceKey = String(p.coalescenceKey ?? dedupKey);
    const stamped = stampPresenceEventCausality({ causedBy: p.causedBy ?? [], oiGenerated: p.oiGenerated === true });
    // BI-4: reserve the budget BEFORE the wake (when the bounds layer is
    // wired); a refusal there maps to refused_budget (fail-closed).
    let budgetReservationId: string | undefined;
    if (this.#opts.bounds) {
      try {
        const r = this.#opts.bounds.reserve({
          principalId: watch.ownerPrincipalId,
          watchId,
          objectiveId: watch.objectiveId,
          upperBound: { wakes: 1, inferences: 1 },
        });
        budgetReservationId = r.reservationId;
      } catch (e) {
        return { outcome: "refused_budget", reason: String(e instanceof Error ? e.message : e) };
      }
    }
    // Identities via the FROZEN helper (EI-12).
    const identities = derivePresenceEventIdentities({
      eventId: "evt-att-" + digest(watchId + "|" + coalescenceKey + "|" + dedupKey),
      dedupKey,
      coalescenceKey,
    });
    const wakeId = "wake-" + digest(watchId + "|" + identities.eventId);
    const motivation = "attention wake: watch=" + watchId + " kind=" + kind + " (C-N01: the event is evidence, NOT authority — this wake requests an EVALUATION only)";
    const proposedEffects = Array.isArray((p.payload as Record<string, unknown> | undefined)?.proposedEffects)
      ? ((p.payload as Record<string, unknown>).proposedEffects as readonly string[])
      : undefined;
    const rec: WakeRecordLocal = {
      wakeId,
      watchId,
      state: "queued",
      eventId: identities.eventId,
      dedupKey: identities.dedupKey,
      coalescenceKey: identities.coalescenceKey,
      kind,
      payloadDigest: digest(p.payload ?? {}),
      oiGenerated: stamped.oiGenerated,
      causedBy: stamped.causedBy,
      motivation,
      significantCondition: true, // the deterministic pre-filters above ARE the significance check (R-2/R-6)
      proposedEffects,
      budgetReservationId,
      enqueuedAt: now,
    };
    // Commit the wake + counters (pre-commit; monotonic within the recorded
    // period). The event bookend is written at emit time when a sink is
    // wired; pump() re-confirms it idempotently (dedupKey) before delivery.
    this.#state.wakes.push(rec);
    // C-W01-R: the admission accounting is ONE implementation
    // (recordAdmission) shared with the converged wake paths — the
    // per-watch budget/cooldown/frequency/dedup counters can NEVER
    // diverge between the native attention path and #deliverWake.
    this.recordAdmission({ watchId, dedupKey: identities.dedupKey, wakeId });
    if (this.#opts.eventLog?.append) {
      try {
        this.#appendEvent(rec, watch);
      } catch (e) {
        // The sink is wired but currently refusing (e.g. the durable log is
        // not open yet). Do NOT confer authority and do NOT drop the wake
        // silently: queue it with the bookend marked PENDING. pump()
        // re-attempts the append (idempotent — the log dedups by dedupKey)
        // and FAILS CLOSED before any Control Plane dispatch while the
        // event cannot be persisted (C-N01: the decision never precedes the
        // persisted event). A transient sink failure must not silently drop
        // the wake, and it must never deliver it directly (TS-7).
        rec.eventBookendPending = true;
        this.#opts.log?.("attention emit bookend deferred (sink refused): " + String(e));
        this.#opts.audit?.("attention.bookend_deferred", { watchId, wakeId: rec.wakeId, reason: String(e) });
      }
    }
    // Durable wake reservation in S-A's ledger (wake_reserved before evaluation).
    try {
      this.#opts.ledger?.reserve?.({ eventId: identities.eventId, coalescenceKey: identities.coalescenceKey, watchId, budgetReservationId, wakeId });
    } catch (e) {
      this.#opts.log?.("attention ledger reserve failed: " + String(e));
    }
    this.#persist();
    this.#opts.audit?.("attention.queued", { watchId, wakeId, eventId: identities.eventId });
    this.#opts.broadcast?.("attention.queued", { watchId, wakeId });
    return { outcome: "queued", wakeId, reason: "queued as an EVALUATION request (C-N01: no authority conferred)" };
  }

  // ==========================================================================
  // C-W01-R — admit(): the C-N01 gate as a STANDALONE admission probe
  // (ONE implementation shared by emit() and the converged wake paths)
  // ==========================================================================

  /** C-W01-R (REV-C-001-06 residual, P0_UNIFIED_GOVERNED_PIPELINE): the
   *  C-N01 deterministic pre-filter sequence (suspended/stagnation ->
   *  remit -> causality -> dedup/coalescence -> cooldown -> budget ->
   *  frequency) as a STANDALONE probe. The converged wake paths
   *  (#deliverWake: schedule fire, occurrence sweep, recovery
   *  re-evaluation, initiative bridge) run admit() BEFORE their ledger
   *  reserve and ANY model call: a refusal is a structured refusal with
   *  ZERO model calls (C-N02); an admission is committed through the
   *  SHARED accounting (recordAdmission). Pure w.r.t. the wake state:
   *  NO wake is enqueued and NO counter is consumed here (the period
   *  roll is idempotent BI-7 bookkeeping) — emit() commits the wake
   *  record; #deliverWake commits its OWN ledger reservation and then
   *  the shared accounting. NEVER a more-permissive path: the filter
   *  sequence is VERBATIM the emit() gate (REV-C-001-06). */
  admit(p: EmitInput): AdmitResult {
    this.load();
    const now = this.#now();
    const watchId = String(p.watchId ?? "");
    const watch = this.#state.watches.find((w) => w.watchId === watchId);
    // Unknown / unconfigured watch: no remit was ever declared by an owner —
    // a signal outside any declared bound is refused (BI-3 enforce-or-remove).
    if (!watch) return { admitted: false, outcome: "refused_remit", reason: "unknown watch: no owner-declared remit (BI-3)" };
    // Never-governed watches stay on the legacy path (legacy_default:
    // unchanged); this governed scheduler refuses them (fail-closed, TS-7).
    if (!watch.governed) {
      if (this.#opts.runtime?.emit) {
        // Bridge to the REUSED skeleton for legacy passthrough (no fork).
        this.#opts.runtime.emit({ kind: "manual", ts: now, text: String(p.kind ?? ""), source: watchId, meta: p.payload });
        return { admitted: false, outcome: "coalesced", reason: "non-governed watch: delegated to the legacy InitiativeRuntime path" };
      }
      return { admitted: false, outcome: "refused_remit", reason: "watch not governed and no legacy runtime bridge wired (fail-closed, TS-7)" };
    }
    const s = this.#runtimeState(watchId);
    // C-N01 gate order: suspended -> remit -> causality -> dedup/coalescence
    // -> cooldown -> budget -> frequency -> admitted.
    if (s.suspended) return { admitted: false, outcome: "refused_suspended", reason: s.suspendReason ?? "watch suspended (BI-1 stagnation)" };
    // R-6 deterministic pre-filter: the signal must match the owner-declared
    // remit; otherwise there is NO significant condition (R-2 / C-N02: zero
    // model calls when nothing warrants attention).
    const kind = String(p.kind ?? "");
    if (!kind.trim()) return { admitted: false, outcome: "refused_remit", reason: "empty event kind: no significant condition (C-N02)" };
    const keywords = remitKeywords(watch.remit);
    if (keywords.length) {
      const hay = (kind + " " + JSON.stringify(p.payload ?? {})).toLowerCase();
      if (!keywords.some((k) => hay.includes(k))) {
        return { admitted: false, outcome: "refused_remit", reason: "signal outside the watch remit (deterministic pre-filter, R-6)" };
      }
    }
    // PO-7 objective lifecycle gate (when configured + wired).
    if (watch.objectiveId && this.#opts.objectives) {
      const obj = this.#opts.objectives.get(watch.objectiveId);
      if (!obj || obj.lifecycle !== "active") return { admitted: false, outcome: "refused_budget", reason: "objective not active (PO-7): no new work authorized" };
    }
    // EI-13/EI-14: causality stamped with the FROZEN helper; over-depth is
    // fail-closed (dropped, never silently truncated).
    const stamped = stampPresenceEventCausality({ causedBy: p.causedBy ?? [], oiGenerated: p.oiGenerated === true });
    if (stamped.rejected) return { admitted: false, outcome: "refused_remit", reason: "causality depth exceeded (EI-14 fail-closed)" };
    // BI-7 period accounting.
    this.#rollPeriod(s, now);
    // EI-12 retransmission identity FIRST: the SAME dedupKey is idempotent —
    // a redelivery does NOT create a new action. Checked before the rate
    // gates so an idempotent redelivery never trips cooldown/budget (the
    // 10.000-duplicate storm coalesces into bounded wakes, EI-2/AS-3).
    const dedupKey = String(p.dedupKey ?? digest([watchId, kind, p.payload]));
    const seen = s.seenDedupKeys.find((x) => x.dedupKey === dedupKey);
    if (seen) return { admitted: false, outcome: "coalesced", wakeId: seen.wakeId, reason: "retransmission (dedupKey), idempotent — no new action (EI-12)" };
    // Attention-equivalence coalescence: a queued wake with the same
    // coalescenceKey merges into the existing one (no budget consumed).
    const coalescenceKey = String(p.coalescenceKey ?? dedupKey);
    const pending = this.#state.wakes.find((w) => w.watchId === watchId && w.coalescenceKey === coalescenceKey && w.state === "queued");
    if (pending) {
      this.#opts.audit?.("attention.coalesced", { watchId, coalescenceKey, wakeId: pending.wakeId });
      return { admitted: false, outcome: "coalesced", wakeId: pending.wakeId, reason: "attention-equivalence coalescence (EI-12)" };
    }
    // BI-1 cooldown.
    if (s.lastEmittedAt !== undefined && now - s.lastEmittedAt < watch.bounds.cooldownMs) {
      return { admitted: false, outcome: "refused_cooldown", reason: "cooldown active (" + watch.bounds.cooldownMs + "ms, BI-1)" };
    }
    // BI-1 wake budget (per recorded day; atomic within the single-writer
    // event loop — two concurrent emits against a 1-wake budget admit
    // exactly ONE, BI-5/B-N05).
    if (s.wakesUsed >= watch.bounds.wakesPerDay) {
      return { admitted: false, outcome: "refused_budget", reason: "wakesPerDay budget reached for the recorded period (BI-1/BI-7)" };
    }
    // Frequency cap (per rolling minute).
    if (watch.bounds.frequencyPerMinute !== undefined) {
      s.freqWindow = s.freqWindow.filter((t) => t > now - 60_000);
      if (s.freqWindow.length >= watch.bounds.frequencyPerMinute) {
        return { admitted: false, outcome: "refused_frequency", reason: "frequencyPerMinute cap reached" };
      }
    }
    return { admitted: true };
  }

  /** C-W01-R: the commit-side ADMISSION ACCOUNTING — the per-watch
   *  budget/cooldown/frequency counters + the OPTIONAL dedup
   *  registration. ONE implementation shared by emit() (its commit
   *  registers the dedupKey — the attention-side replay probe) and the
   *  converged wake paths (#deliverWake, counters only: the ledger is
   *  the AUTHORITATIVE identity store for those paths). Monotonic within
   *  the recorded period (BI-7: a restart / clock regression NEVER
   *  re-credits). */
  recordAdmission(p: { watchId: string; wakeId: string; dedupKey?: string }): void {
    this.load();
    const now = this.#now();
    const watchId = String(p.watchId ?? "");
    const watch = this.#state.watches.find((w) => w.watchId === watchId);
    const s = this.#runtimeState(watchId);
    this.#rollPeriod(s, now);
    s.wakesUsed += 1;
    s.lastEmittedAt = now;
    if (watch && watch.bounds.frequencyPerMinute !== undefined) s.freqWindow.push(now);
    // C-W01-R: the dedup registration is OPTIONAL — emit()'s commit
    // registers it (the attention-side replay probe); the converged wake
    // paths (#deliverWake) NEVER register it: the ledger is the
    // AUTHORITATIVE identity store for those paths (an idempotent reserve
    // hit / an EI-8 recovery re-evaluation must reach the ledger stage
    // probe, and the shared budget must NEVER double-charge).
    if (p.dedupKey !== undefined) {
      s.seenDedupKeys.push({ dedupKey: String(p.dedupKey), wakeId: String(p.wakeId), at: now });
      if (s.seenDedupKeys.length > 500) s.seenDedupKeys.splice(0, s.seenDedupKeys.length - 500);
    }
    s.updatedAt = now;
    this.#persist();
  }

  /** Append the wake's evidence event (S-A normalize input shape; the log
   *  stamps origin/trust/causality/seq with the frozen helpers). */
  #appendEvent(rec: WakeRecordLocal, watch: WatchConfig): PresenceEvent {
    const appended = this.#opts.eventLog!.append!({
      eventId: rec.eventId,
      kind: "attention.signal",
      source: { kind: rec.oiGenerated ? "attention" : "monitor", serviceId: this.#opts.serviceId ?? "oi-presence-attention" },
      dedupKey: rec.dedupKey,
      coalescenceKey: rec.coalescenceKey,
      causedBy: rec.causedBy,
      oiGenerated: rec.oiGenerated,
      payload: { watchId: watch.watchId, kind: rec.kind, payloadDigest: rec.payloadDigest, proposedEffects: rec.proposedEffects ?? null },
      governed: true, // TS-9: persisted on the event
    });
    return appended as PresenceEvent;
  }

  // ==========================================================================
  // pump — deliver queued wake requests to the Control Plane (S-C)
  // ==========================================================================

  /** SYNCHRONOUS drain of the queued wake requests. C-N01: pump() NEVER
   *  launches and NEVER calls chat() — it hands the typed wake request to
   *  S-C's ControlPlane.processWake (absent => FAIL CLOSED: the wake is
   *  recorded as a no-op, never delivered directly, TS-7). Stagnation
   *  accounting (BI-1): repeated no-op outcomes suspend the watch at the
   *  PRESENCE layer (never a mission's noteStagnationEpisode, BI-2 rev.01).
   *  No internal timers (no divergent wall-clock loops) — the LEAD drives
   *  pump() from wiring (bus events / startup / chat idle). An async
   *  processWake result is recorded when it settles; the dispatch itself is
   *  synchronous. Returns a summary. */
  /** C-F06-R2 (REV-C-001-09): the in-flight ASYNC delivery promises
   *  (BY VALUE — a snapshot). The gateway's quiescent drain awaits them
   *  (reusing the EXISTING in-flight tracking discipline): pump() must
   *  NOT leave governed evaluations running while the ownership is
   *  transferred. */
  pendingDeliveries(): readonly Promise<unknown>[] {
    return [...this.#pendingDeliveries];
  }

  pump(): { delivered: number; failed: number; queued: number } {
    this.load();
    let delivered = 0;
    let failed = 0;
    for (const rec of this.#state.wakes) {
      if (rec.state !== "queued") continue;
      const watch = this.#state.watches.find((w) => w.watchId === rec.watchId);
      const s = this.#runtimeState(rec.watchId);
      if (!watch || !watch.governed || s.suspended) {
        rec.state = "cancelled";
        rec.outcome = { ok: false, stage: "gate", reason: "watch removed / not governed / suspended at pump time" };
        this.#opts.audit?.("attention.wake_cancelled", { wakeId: rec.wakeId, watchId: rec.watchId });
        continue;
      }
      // Re-confirm the event bookend (idempotent: the log dedups by
      // dedupKey — a redelivery returns the SAME identity, EI-2/EI-12).
      // C-N01: the event MUST be persisted before the Control Plane
      // evaluates. A wired-but-refusing sink => FAIL CLOSED: the wake is
      // not dispatched (recorded as a failed no-op for stagnation), never
      // delivered directly (TS-7 / automatic_legacy_fallback FORBIDDEN).
      if (this.#opts.eventLog?.append) {
        try {
          this.#appendEvent(rec, watch);
          rec.eventBookendPending = false;
        } catch (e) {
          rec.outcome = { ok: false, stage: "bookend", reason: "event not persisted (fail-closed): " + String(e) };
          this.#opts.log?.("attention pump bookend failed (fail-closed, wake not dispatched): " + String(e));
          failed += 1;
          this.#noteNoOp(s, watch);
          continue;
        }
      }
      // C-N01: no Control Plane wired => FAIL CLOSED. The wake is never
      // delivered directly (no legacy chat, no automatic_legacy_fallback).
      if (!this.#opts.controlPlane) {
        rec.outcome = { ok: false, stage: "seam", reason: "no Control Plane wired (fail-closed)" };
        failed += 1;
        this.#noteNoOp(s, watch);
        continue;
      }
      const wake = this.#buildWake(rec, watch);
      try {
        const result = this.#opts.controlPlane.processWake(wake);
        if (result && typeof (result as Promise<ControlPlaneWakeOutcome>).then === "function") {
          // Async outcome: the dispatch is synchronous; the verdict is
          // recorded when it settles (stagnation included). C-F06-R2:
          // the delivery promise is TRACKED (the gateway's quiescent
          // drain owns it — an empty drain queue must NOT prove the
          // absence of governed work).
          delivered += 1;
          rec.state = "delivered";
          rec.deliveredAt = this.#now();
          const delivery = (result as Promise<ControlPlaneWakeOutcome>).then(
            (outcome) => this.#recordOutcome(rec, s, watch, outcome),
            (e: unknown) => this.#recordFailure(rec, s, watch, String(e)),
          );
          this.#pendingDeliveries.add(delivery);
          void delivery.then(
            () => { this.#pendingDeliveries.delete(delivery); },
            () => { this.#pendingDeliveries.delete(delivery); },
          );
        } else {
          delivered += 1;
          rec.state = "delivered";
          rec.deliveredAt = this.#now();
          this.#recordOutcome(rec, s, watch, result as ControlPlaneWakeOutcome);
        }
      } catch (e) {
        this.#recordFailure(rec, s, watch, String(e));
        failed += 1;
      }
    }
    this.#persist();
    const queued = this.#state.wakes.filter((w) => w.state === "queued").length;
    return { delivered, failed, queued };
  }

  #buildWake(rec: WakeRecordLocal, watch: WatchConfig): ControlPlaneWake {
    let event: PresenceEvent | undefined;
    if (this.#opts.eventLog?.get) {
      try {
        event = this.#opts.eventLog.get(rec.eventId) ?? undefined;
      } catch (e) {
        this.#opts.log?.("attention event get failed: " + String(e));
      }
    }
    if (!event) {
      // Minimal frozen-shape fallback: S-C always receives a valid
      // PresenceEvent identity (the durable bookend lives in the log when
      // wired; without a sink this is the recorded local fallback).
      event = {
        schemaVersion: "presence-event-v1",
        eventId: rec.eventId,
        seq: 0,
        kind: "attention.signal",
        origin: { kind: rec.oiGenerated ? "attention" : "monitor", trust: rec.oiGenerated ? "internal" : "observed", serviceId: this.#opts.serviceId ?? "oi-presence-attention" },
        causedBy: rec.causedBy,
        causalityDepth: rec.causedBy.length,
        dedupKey: rec.dedupKey,
        coalescenceKey: rec.coalescenceKey,
        oiGenerated: rec.oiGenerated,
        payload: { watchId: rec.watchId, kind: rec.kind, payloadDigest: rec.payloadDigest, fallback: true },
        recordedAt: rec.enqueuedAt,
        governed: true,
      };
      const err = validatePresenceEvent(event);
      if (err) this.#opts.log?.("attention fallback event invalid: " + err);
    }
    return {
      wakeId: rec.wakeId,
      eventId: rec.eventId,
      watchId: rec.watchId,
      objectiveId: watch.objectiveId,
      event,
      watch: {
        id: watch.watchId,
        remit: watch.remit,
        // C-F06-R2 (witness fix): the owner's PERSISTED standing
        // authorizations (resolved through the gateway's EXISTING
        // seam) + the watch's EXPLICIT action scope — the SAME
        // semantic separation as the converged #deliverWake path (the
        // observational remit NEVER confers authority; the ACTION
        // scope is the ONLY ceiling source). Absent resolver => the
        // fail-closed placeholder stands (unchanged).
        standingAuthorizations: this.#opts.ownerAuthorizations
          ? this.#opts.ownerAuthorizations(String(watch.ownerPrincipalId ?? ""))
          : [watch.ownerPrincipalId],
        actions: Array.isArray(watch.actions) ? watch.actions.slice() : [],
        governed: watch.policy.governed,
      },
      governed: watch.policy.governed,
      motivation: rec.motivation,
      significantCondition: rec.significantCondition,
    };
  }

  #recordOutcome(rec: WakeRecordLocal, s: WatchRuntimeState, watch: WatchConfig, outcome: ControlPlaneWakeOutcome): void {
    rec.outcome = { ok: !!outcome.ok, stage: outcome.stage, reason: outcome.reason };
    // Stagnation accounting: IGNORE / failed outcomes are no-ops.
    const kind = outcome.evaluation?.kind;
    if (!outcome.ok || kind === "IGNORE") this.#noteNoOp(s, watch);
    else if (kind === "ACT_PROPOSAL") s.noOpStreak = 0;
    s.updatedAt = this.#now();
    this.#opts.audit?.("attention.wake_delivered", { wakeId: rec.wakeId, watchId: rec.watchId, ok: !!outcome.ok, stage: outcome.stage ?? null, reason: outcome.reason ?? null });
    this.#opts.broadcast?.("attention.wake", { wakeId: rec.wakeId, watchId: rec.watchId, ok: !!outcome.ok });
    this.#persist();
  }

  #recordFailure(rec: WakeRecordLocal, s: WatchRuntimeState, watch: WatchConfig, error: string): void {
    rec.outcome = { ok: false, stage: "seam", reason: error };
    this.#noteNoOp(s, watch);
    this.#opts.audit?.("attention.wake_failed", { wakeId: rec.wakeId, watchId: rec.watchId, error });
    this.#persist();
  }

  /** BI-1 presence-layer stagnation: consecutive no-op wakes suspend the
   *  watch. Separate record from mission stagnationEpisodes (BI-2 rev.01:
   *  a mission's noteStagnationEpisode() is NEVER called for an external
   *  watch — different lifecycles, shared discipline). */
  #noteNoOp(s: WatchRuntimeState, watch: WatchConfig): void {
    const max = watch.bounds.stagnationMaxNoOpWakes ?? 3;
    s.noOpStreak += 1;
    if (s.noOpStreak >= max && !s.suspended) {
      s.suspended = true;
      s.suspendedAt = this.#now();
      s.suspendReason = "presence-layer stagnation: " + s.noOpStreak + " consecutive no-op wakes (BI-1)";
      this.#opts.audit?.("attention.watch_suspended", { watchId: s.watchId, reason: s.suspendReason });
      this.#opts.broadcast?.("attention.watch_suspended", { watchId: s.watchId });
    }
    s.updatedAt = this.#now();
  }

  // ==========================================================================
  // Node-state surface (§2.10 / NS-2): re-prioritization ONLY, NEVER authority
  // ==========================================================================

  /** Record a node-state sample (§2.10, bounded store). C-N01/NS-2: a
   *  degraded sample NEVER changes authority — it re-prioritizes attention
   *  only (rankCandidates). Grants are never touched. */
  recordNodeState(sample: NodeStateSample): NodeStateSample {
    this.load();
    if (!sample || sample.schemaVersion !== "node-state-v1") throw new Error("attention.recordNodeState: schemaVersion node-state-v1 required");
    if (!(typeof sample.value === "number" && Number.isFinite(sample.value))) throw new Error("attention.recordNodeState: finite numeric value required");
    const rec: NodeStateSample = {
      schemaVersion: "node-state-v1",
      dimension: sample.dimension,
      value: sample.value,
      detail: sample.detail ? String(sample.detail) : undefined,
      sampledAt: typeof sample.sampledAt === "number" ? sample.sampledAt : this.#now(),
    };
    this.#state.nodeSamples.push(rec);
    this.#persist();
    this.#opts.audit?.("attention.node_state_recorded", { dimension: rec.dimension, value: rec.value });
    return rec;
  }

  /** NS-1: the current node-state picture — the LATEST sample per
   *  dimension (§2.10). Observability ONLY: C-N01 — node state NEVER
   *  confers authority; it feeds rankCandidates (NS-2 re-prioritization). */
  getNodeState(): Partial<Record<NodeStateDimension, NodeStateSample>> {
    this.load();
    const out: Partial<Record<NodeStateDimension, NodeStateSample>> = {};
    for (const s of this.#state.nodeSamples) {
      const prev = out[s.dimension];
      if (!prev || s.sampledAt >= prev.sampledAt) out[s.dimension] = { ...s };
    }
    return out;
  }

  /** NS-2 ranking: deterministic re-prioritization from the degraded node
   *  state. A candidate bound to a CONFIGURED (governed) watch is boosted
   *  when node-state dimensions are degraded (the device alert now deserves
   *  attention); unbound candidates keep their base priority. Authority is
   *  NEVER modified (C-N01): the output is a ranking, not a grant. */
  rankCandidates(candidates: readonly CandidateRankInput[]): Array<CandidateRankInput & { adjustedPriority: number; nodeStateFactor: number; configuredWatch: boolean }> {
    this.load();
    const degradedDims = new Set<string>();
    for (const sample of this.#state.nodeSamples) {
      if (sample.value < DEGRADED_THRESHOLD) degradedDims.add(String(sample.dimension));
    }
    const nodeStateFactor = Math.min(degradedDims.size, 3) * 0.5;
    return candidates
      .map((c) => {
        const watch = this.#state.watches.find((w) => w.watchId === c.watchId);
        const configuredWatch = !!watch && watch.governed;
        const adjusted = c.priority + (configuredWatch ? nodeStateFactor : 0);
        return { candidateId: c.candidateId, watchId: c.watchId, priority: c.priority, adjustedPriority: adjusted, nodeStateFactor: configuredWatch ? nodeStateFactor : 0, configuredWatch };
      })
      .sort((a, b) => b.adjustedPriority - a.adjustedPriority || String(a.candidateId).localeCompare(String(b.candidateId)));
  }

  // ==========================================================================
  // Bounds state / suspension (operator-gated)
  // ==========================================================================

  getBoundsState(watchId: string): { wakesUsed: number; suspended: boolean } {
    this.load();
    const s = this.#runtimeState(String(watchId));
    this.#rollPeriod(s, this.#now());
    return { wakesUsed: s.wakesUsed, suspended: s.suspended };
  }

  suspendWatch(watchId: string): boolean {
    this.load();
    const s = this.#runtimeState(String(watchId));
    if (s.suspended) return false;
    s.suspended = true;
    s.suspendedAt = this.#now();
    s.suspendReason = "operator suspension";
    s.updatedAt = this.#now();
    this.#persist();
    this.#opts.audit?.("attention.watch_suspended", { watchId, reason: s.suspendReason });
    return true;
  }

  /** Operator-gated resume of a suspended watch (presence layer ONLY; never
   *  a mission lifecycle). */
  unsuspendWatch(watchId: string): boolean {
    this.load();
    const s = this.#state.runtime.find((x) => x.watchId === String(watchId));
    if (!s || !s.suspended) return false;
    s.suspended = false;
    s.noOpStreak = 0;
    s.suspendedAt = undefined;
    s.suspendReason = undefined;
    s.updatedAt = this.#now();
    this.#persist();
    this.#opts.audit?.("attention.watch_unsuspended", { watchId });
    return true;
  }

  // ==========================================================================
  // Observability
  // ==========================================================================

  listWakes(state?: WakeRecordLocal["state"]): WakeRecordLocal[] {
    this.load();
    return this.#state.wakes.filter((w) => (state ? w.state === state : true)).map((w) => ({ ...w }));
  }

  getWake(wakeId: string): WakeRecordLocal | undefined {
    this.load();
    const w = this.#state.wakes.find((x) => x.wakeId === String(wakeId));
    return w ? { ...w } : undefined;
  }

  listNodeStateSamples(): NodeStateSample[] {
    this.load();
    return this.#state.nodeSamples.map((s) => ({ ...s }));
  }

  snapshot(): { watches: WatchConfig[]; runtime: WatchRuntimeState[]; wakes: WakeRecordLocal[]; nodeSamples: NodeStateSample[] } {
    this.load();
    return { watches: this.listWatches(), runtime: this.#state.runtime.map((s) => ({ ...s })), wakes: this.listWakes(), nodeSamples: this.listNodeStateSamples() };
  }
}