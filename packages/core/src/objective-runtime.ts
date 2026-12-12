// SPEC-C001 — Presence Runtime (Tranche C / C-001) — S-A (Durable Stores).
//
// ObjectiveRuntime: sibling atomic-JSON stores (ProjectRuntime pattern,
// projects.ts) for the frozen §2.4 contracts:
//   - PersistentObjective  (lifecycle PO-7, owner isolation PO-8, goal
//     revision PO-8, MANDATORY aggregate accounting PO-5/PO-9)
//   - ObjectiveContribution (contribution registry with verified effects,
//     PO-11 cross-mission replay detection)
//   - HandoffRef           (verifiable cross-mission handoff, PO-3/PO-10)
//
// Three sibling store files under one directory (atomic writes, temp + fsync
// + rename via atomicWrite):
//   objectives.json      — objectives + lifecycle history + goal lineage
//   contributions.json   — contributions per objective (by value)
//   handoffs.json        — verifiable handoff references (PO-3)
//
// API surface = the S-D INT-C contract (lead, 2026-12-11):
//   new ObjectiveRuntime({stateDir})
//   createObjective({objectiveId, goal, ownerPrincipalId, horizon?, governed?})
//   getObjective(objectiveId)
//   setLifecycle(objectiveId, lifecycle, reason?)   (refuses FROM
//       completed/cancelled — PO-7)
//   recordContribution(objectiveId, contributionInput)
//   getContributions(objectiveId)
//   checkReplay(objectiveId, proposedEffects) -> {allowed, refusedEffects}
//       (PO-11: compares the proposal's authoritative mutation binding —
//       EvaluationResult.proposedMission.proposedEffects, contract f4f660e —
//       against the contribution registry, verifiedEffects by journal value)
//   consumeAggregate(objectiveId, dims)  (monotonic; never re-credit)
//
// Invariants enforced here:
//   - PO-5/PO-9: aggregate accounting is MANDATORY on every objective and
//     MONOTONIC (B-N05 discipline): counters never decrease; a new missionId
//     NEVER resets the accounting; periodStart is immutable (restart /
//     regression never re-credit).
//   - PO-7: explicit lifecycle active|suspended|blocked|completed|cancelled
//     with validated transitions; completed/cancelled are TERMINAL (they
//     authorize NO new missions); every transition is recorded with a
//     revision + audit trail.
//   - PO-8: owner isolation (list/queries filtered by ownerPrincipalId);
//     goal revision bumps invalidate stale decisions (the Control Decision
//     Gate — S-C — refuses stale-bound work; the runtime records the
//     lineage and exposes currentRevision for that check).
//   - PO-10: an indeterminate predecessor outcome BLOCKS dependent work
//     (objective -> blocked); unverifiable handoff refs block dependent work.
//   - PO-11: conservative replay control — when a proposed mutation cannot
//     be distinguished from an already-applied verified effect, REFUSE
//     (absent an authoritative binding to new work).
//   - R-4/A-2: the mission journal is NEVER written; missionIds are
//     referenced BY VALUE. TS-9/A-8: the governed flag is persisted on the
//     objective and is NON-DOWNGRADEABLE.
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.

import * as fs from "node:fs";
import * as path from "node:path";
import { atomicWrite } from "./jsonfile.ts";
import type {
  ContributionOutcome,
  ContributionRole,
  HandoffRef,
  ObjectiveAggregateAccounting,
  ObjectiveContribution,
  ObjectiveLifecycle,
  PersistentObjective,
} from "./presence-contracts.ts";

// ============================================================================
// Version + errors
// ============================================================================

export const OBJECTIVE_STORE_VERSION = 1;

export class ObjectiveRuntimeError extends Error {}
export class ObjectiveStoreCorruptionError extends ObjectiveRuntimeError {}
export class ObjectiveLifecycleError extends ObjectiveRuntimeError {}
export class ObjectiveRevisionError extends ObjectiveRuntimeError {}
export class ObjectiveInputError extends ObjectiveRuntimeError {}
export class ObjectiveReplayRefusalError extends ObjectiveRuntimeError {}

// ============================================================================
// Public shapes
// ============================================================================

export interface ObjectiveCreateInput {
  /** Caller-supplied stable id (S-D surface). When absent a deterministic
   *  "obj-<random>" id is generated. */
  objectiveId?: string;
  goal: string;
  /** Owner principal (PO-8): events/objectives/memory/contributions isolated. */
  ownerPrincipalId: string;
  horizon?: number;
  /** TS-9: governed routing persisted on the objective; non-downgrade. */
  governed?: boolean;
}

export interface ObjectiveListOptions {
  /** PO-8 owner isolation: only this owner's objectives. */
  ownerPrincipalId?: string;
  lifecycle?: ObjectiveLifecycle;
}

/** Aggregate delta consumed against the objective's MANDATORY accounting
 *  (PO-5/PO-9; BI-8 dimensions). Monotonic: negative deltas THROW. */
export interface AggregateDelta {
  wakes?: number;
  inferences?: number;
  tokensReserved?: number;
  missionsAuthorized?: number;
}

export interface ContributionInput {
  /** The contributing mission, referenced BY VALUE (R-4; journal frozen). */
  missionId: string;
  role: ContributionRole;
  /** Defaults to "pending"; the PO-11 registry grows with verified effects. */
  outcome?: ContributionOutcome;
  verifiedEffects?: readonly string[];
  handoffRefs?: readonly HandoffRef[];
  /** Optional explicit contributionId (S-D may address a contribution). */
  contributionId?: string;
}

export interface HandoffInput {
  /** Mission A produced the artifact/effect (by journal value). */
  fromMissionId: string;
  /** Mission B consumes it (optional at record time). */
  toMissionId?: string;
  /** Stable digest/reference of the verified effect or artifact. */
  effectRef: string;
  /** PO-8/PO-10: verified at handoff time; UNVERIFIED references BLOCK
   *  dependent work. */
  verified: boolean;
  /** Optional contribution this handoff attaches to (by contributionId). */
  contributionId?: string;
}

export interface ObjectiveRuntimeOptions {
  /** Store directory (created 0o700 if missing). */
  stateDir: string;
  /** Test seam: clock. */
  now?: () => number;
  /** Audit sink (lifecycle transitions / revisions / aggregate consumption /
   *  replay refusals). */
  audit?: (decision: { op: string; detail: string }) => void;
}

/** PO-11 checkReplay result. The S-D surface reads `.allowed` /
 *  `.refusedEffects`; the S-C gate ports (presence-control-plane /
 *  presence-routing) read `.ok` / `.reason`. BOTH shapes are carried
 *  additively — same verdict, no consumer changes needed. */
export interface ReplayCheckResult {
  /** TRUE when NO proposed effect collides with an already-applied verified
   *  effect (or when the proposal carries no authoritative binding). */
  allowed: boolean;
  /** The proposed effects that COLLIDE with the registry (by journal
   *  value) — the ones the Control Decision Gate must refuse. */
  refusedEffects: string[];
  /** S-C gate-port alias of `.allowed` (the control plane / routing read
   *  `.ok` when wiring ObjectiveRuntime as the PO-11 port). */
  ok: boolean;
  /** S-C gate-port refusal detail (present when the check REFUSED). */
  reason?: string;
}

/** PO-7 lifecycle transition table (terminal states authorize NO new work). */
const LIFECYCLE_TRANSITIONS: Readonly<Record<ObjectiveLifecycle, readonly ObjectiveLifecycle[]>> = {
  active: ["suspended", "blocked", "completed", "cancelled"],
  suspended: ["active", "blocked", "cancelled"],
  blocked: ["active", "suspended", "cancelled"],
  completed: [],
  cancelled: [],
};

interface ObjectiveHistoryEntry {
  objectiveId: string;
  from: ObjectiveLifecycle;
  to: ObjectiveLifecycle;
  reason?: string;
  revision: number;
  at: number;
}

interface GoalLineageEntry {
  revision: number;
  goal: string;
  at: number;
}

interface ObjectivesFile {
  version: number;
  savedAt: number;
  objectives: PersistentObjective[];
  history: ObjectiveHistoryEntry[];
  goalLineage: Record<string, GoalLineageEntry[]>;
}

interface ContributionsFile {
  version: number;
  savedAt: number;
  contributions: ObjectiveContribution[];
}

interface HandoffsFile {
  version: number;
  savedAt: number;
  handoffs: Array<{ handoffId: string; objectiveId: string; fromMissionId?: string; toMissionId?: string; ref: HandoffRef; recordedAt: number }>;
}

function isObj(x: unknown): x is Record<string, any> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function nonEmpty(v: unknown, field: string): string {
  if (typeof v !== "string" || v.length === 0) throw new ObjectiveInputError(`${field} must be a non-empty string`);
  return v;
}

function randomId(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

const LIFECYCLES: readonly ObjectiveLifecycle[] = ["active", "suspended", "blocked", "completed", "cancelled"];
const ROLES: readonly ContributionRole[] = ["primary", "supporting", "verification", "replan"];
const OUTCOMES: readonly ContributionOutcome[] = ["succeeded", "failed", "indeterminate", "pending"];

// ============================================================================
// ObjectiveRuntime
// ============================================================================

export class ObjectiveRuntime {
  #storeDir: string;
  #objectivesFile: string;
  #contributionsFile: string;
  #handoffsFile: string;
  #opts: ObjectiveRuntimeOptions;
  #objectives = new Map<string, PersistentObjective>();
  #contributions = new Map<string, ObjectiveContribution>(); // contributionId -> contribution
  #handoffs: Array<{ handoffId: string; objectiveId: string; fromMissionId?: string; toMissionId?: string; ref: HandoffRef; recordedAt: number }> = [];
  #history: ObjectiveHistoryEntry[] = [];
  #goalLineage = new Map<string, GoalLineageEntry[]>();
  #loaded = false;

  constructor(opts: ObjectiveRuntimeOptions) {
    if (!opts || typeof opts.stateDir !== "string" || opts.stateDir.length === 0) {
      throw new ObjectiveRuntimeError("ObjectiveRuntime requires { stateDir }");
    }
    this.#storeDir = opts.stateDir;
    this.#objectivesFile = path.join(this.#storeDir, "objectives.json");
    this.#contributionsFile = path.join(this.#storeDir, "contributions.json");
    this.#handoffsFile = path.join(this.#storeDir, "handoffs.json");
    this.#opts = opts;
    fs.mkdirSync(this.#storeDir, { recursive: true, mode: 0o700 });
  }

  // --------------------------------------------------------------------------
  // Load / persist (three sibling atomic stores; fail closed on corruption)
  // --------------------------------------------------------------------------

  load(): void {
    if (this.#loaded) return;
    this.#loaded = true;
    // Fail closed: an unreadable store must NEVER silently restart empty
    // (aggregate accounting / lineage would be lost — PO-9).
    if (fs.existsSync(this.#objectivesFile)) {
      let raw: unknown;
      try {
        raw = JSON.parse(fs.readFileSync(this.#objectivesFile, "utf8"));
      } catch (err) {
        throw new ObjectiveStoreCorruptionError(`objectives store unreadable (fail closed): ${String(err)}`);
      }
      if (!isObj(raw) || raw.version !== OBJECTIVE_STORE_VERSION || !Array.isArray(raw.objectives)) {
        throw new ObjectiveStoreCorruptionError("objectives store has an unsupported shape (fail closed)");
      }
      for (const o of raw.objectives as unknown[]) {
        if (!isObj(o) || typeof o.objectiveId !== "string" || !LIFECYCLES.includes(o.lifecycle as ObjectiveLifecycle)) {
          throw new ObjectiveStoreCorruptionError("objective record is malformed (fail closed)");
        }
        this.#objectives.set(o.objectiveId as string, o as unknown as PersistentObjective);
      }
      this.#history = Array.isArray(raw.history) ? (raw.history as ObjectiveHistoryEntry[]) : [];
      // goalLineage persists as a RECORD (JSON) but the live field is a Map:
      // convert on load (Object.fromEntries/.set/.get all require the Map).
      const lineageRaw = isObj(raw.goalLineage) ? (raw.goalLineage as Record<string, GoalLineageEntry[]>) : {};
      this.#goalLineage = new Map(Object.entries(lineageRaw));
    }
    if (fs.existsSync(this.#contributionsFile)) {
      let raw: unknown;
      try {
        raw = JSON.parse(fs.readFileSync(this.#contributionsFile, "utf8"));
      } catch (err) {
        throw new ObjectiveStoreCorruptionError(`contributions store unreadable (fail closed): ${String(err)}`);
      }
      if (!isObj(raw) || raw.version !== OBJECTIVE_STORE_VERSION || !Array.isArray(raw.contributions)) {
        throw new ObjectiveStoreCorruptionError("contributions store has an unsupported shape (fail closed)");
      }
      for (const c of raw.contributions as unknown[]) {
        if (!isObj(c) || typeof c.contributionId !== "string" || typeof c.objectiveId !== "string") {
          throw new ObjectiveStoreCorruptionError("contribution record is malformed (fail closed)");
        }
        this.#contributions.set(c.contributionId as string, c as unknown as ObjectiveContribution);
      }
    }
    if (fs.existsSync(this.#handoffsFile)) {
      let raw: unknown;
      try {
        raw = JSON.parse(fs.readFileSync(this.#handoffsFile, "utf8"));
      } catch (err) {
        throw new ObjectiveStoreCorruptionError(`handoffs store unreadable (fail closed): ${String(err)}`);
      }
      if (!isObj(raw) || raw.version !== OBJECTIVE_STORE_VERSION || !Array.isArray(raw.handoffs)) {
        throw new ObjectiveStoreCorruptionError("handoffs store has an unsupported shape (fail closed)");
      }
      this.#handoffs = raw.handoffs as Array<{ handoffId: string; objectiveId: string; fromMissionId?: string; toMissionId?: string; ref: HandoffRef; recordedAt: number }>;
    }
  }

  #persistObjectives(): void {
    const file: ObjectivesFile = {
      version: OBJECTIVE_STORE_VERSION,
      savedAt: this.#now(),
      objectives: [...this.#objectives.values()],
      history: this.#history,
      goalLineage: Object.fromEntries(this.#goalLineage),
    };
    atomicWrite(this.#objectivesFile, JSON.stringify(file, null, 2), 0o600);
  }

  #persistContributions(): void {
    const file: ContributionsFile = {
      version: OBJECTIVE_STORE_VERSION,
      savedAt: this.#now(),
      contributions: [...this.#contributions.values()],
    };
    atomicWrite(this.#contributionsFile, JSON.stringify(file, null, 2), 0o600);
  }

  #persistHandoffs(): void {
    const file: HandoffsFile = {
      version: OBJECTIVE_STORE_VERSION,
      savedAt: this.#now(),
      handoffs: this.#handoffs,
    };
    atomicWrite(this.#handoffsFile, JSON.stringify(file, null, 2), 0o600);
  }

  #now(): number { return this.#opts.now ? this.#opts.now() : Date.now(); }

  #require(objectiveId: string, op: string): PersistentObjective {
    this.load();
    const o = this.#objectives.get(String(objectiveId));
    if (!o) throw new ObjectiveInputError(`${op}: unknown objective ${objectiveId}`);
    return o;
  }

  // --------------------------------------------------------------------------
  // createObjective / getObjective / list (PO-8 owner isolation)
  // --------------------------------------------------------------------------

  /** Create an objective. Aggregate accounting (PO-5/PO-9) is MANDATORY: it
   *  is initialized here (zeros + explicit period start) and can never be
   *  absent. The governed flag is persisted (TS-9). */
  createObjective(input: ObjectiveCreateInput): PersistentObjective {
    this.load();
    const goal = nonEmpty(input?.goal, "goal");
    const ownerPrincipalId = nonEmpty(input?.ownerPrincipalId, "ownerPrincipalId");
    const objectiveId = input.objectiveId !== undefined ? nonEmpty(input.objectiveId, "objectiveId") : "obj-" + randomId();
    if (this.#objectives.has(objectiveId)) {
      throw new ObjectiveInputError(`createObjective: objectiveId ${objectiveId} already exists`);
    }
    const now = this.#now();
    const objective: PersistentObjective = {
      schemaVersion: "persistent-objective-v1",
      objectiveId,
      goal,
      ownerPrincipalId,
      lifecycle: "active",
      revision: 1,
      ...(input.horizon !== undefined ? { horizon: input.horizon } : {}),
      aggregateAccounting: {
        wakesUsed: 0,
        inferencesUsed: 0,
        tokensReserved: 0,
        missionsAuthorized: 0,
        periodStart: now,
      },
      contributions: [],
      governed: input.governed === true,
      createdAt: now,
      updatedAt: now,
    };
    this.#objectives.set(objectiveId, objective);
    this.#goalLineage.set(objectiveId, [{ revision: 1, goal, at: now }]);
    this.#persistObjectives();
    this.#opts.audit?.({ op: "objective", detail: `created ${objectiveId} (owner ${ownerPrincipalId})` });
    return objective;
  }

  getObjective(objectiveId: string): PersistentObjective | null {
    this.load();
    return this.#objectives.get(String(objectiveId)) ?? null;
  }

  /** PO-8 owner isolation: queries are filtered by owner principal. */
  list(opts: ObjectiveListOptions = {}): PersistentObjective[] {
    this.load();
    const out = [...this.#objectives.values()];
    const filtered = out.filter((o) => {
      if (opts.ownerPrincipalId !== undefined && o.ownerPrincipalId !== opts.ownerPrincipalId) return false;
      if (opts.lifecycle !== undefined && o.lifecycle !== opts.lifecycle) return false;
      return true;
    });
    filtered.sort((a, b) => b.updatedAt - a.updatedAt);
    return filtered;
  }


  // --------------------------------------------------------------------------
  // setLifecycle (PO-7) + reviseGoal (PO-8) + governed (TS-9)
  // --------------------------------------------------------------------------

  /** PO-7: explicit lifecycle transition, recorded with a revision bump +
   *  audit trail. completed/cancelled are TERMINAL: they authorize NO new
   *  missions and accept NO further transitions (THROWS from them). */
  setLifecycle(objectiveId: string, to: ObjectiveLifecycle, reason?: string): PersistentObjective {
    const o = this.#require(objectiveId, "setLifecycle");
    if (!LIFECYCLES.includes(to)) throw new ObjectiveInputError(`setLifecycle: unknown lifecycle ${String(to)}`);
    const from = o.lifecycle;
    if (from === to) return o; // idempotent
    const allowed = LIFECYCLE_TRANSITIONS[from];
    if (!allowed.includes(to)) {
      throw new ObjectiveLifecycleError(`setLifecycle: illegal lifecycle transition ${from} -> ${to}${allowed.length === 0 ? " (terminal state authorizes no further transitions — PO-7)" : ""}`);
    }
    o.lifecycle = to;
    o.revision += 1;
    o.updatedAt = this.#now();
    this.#history.push({ objectiveId: o.objectiveId, from, to, ...(reason !== undefined ? { reason } : {}), revision: o.revision, at: o.updatedAt });
    this.#persistObjectives();
    this.#opts.audit?.({ op: "objective", detail: `lifecycle ${o.objectiveId}: ${from} -> ${to} (revision ${o.revision})` });
    return o;
  }

  /** PO-8: goal-text revision. Bumping the revision INVALIDATES stale
   *  decisions/missions bound to an older revision (the Control Decision
   *  Gate — S-C — refuses them; currentRevision() exposes the check input).
   *  The lineage is recorded in the objective store (sibling, R-4). */
  reviseGoal(objectiveId: string, goal: string): PersistentObjective {
    const o = this.#require(objectiveId, "reviseGoal");
    const g = nonEmpty(goal, "goal");
    if (g === o.goal) return o; // idempotent
    if (o.lifecycle === "completed" || o.lifecycle === "cancelled") {
      throw new ObjectiveLifecycleError(`reviseGoal: a ${o.lifecycle} objective is terminal`);
    }
    o.goal = g;
    o.revision += 1;
    o.updatedAt = this.#now();
    const lineage = this.#goalLineage.get(objectiveId) ?? [];
    lineage.push({ revision: o.revision, goal: g, at: o.updatedAt });
    this.#goalLineage.set(objectiveId, lineage);
    this.#persistObjectives();
    this.#opts.audit?.({ op: "objective", detail: `goal revised for ${objectiveId} (revision ${o.revision}) — stale-bound decisions are invalidated (PO-8)` });
    return o;
  }

  /** PO-8 check input for the Control Decision Gate: the CURRENT revision. */
  currentRevision(objectiveId: string): number {
    return this.#require(objectiveId, "currentRevision").revision;
  }

  /** PO-8: TRUE when a decision/mission bound to `revision` is still current. */
  isRevisionCurrent(objectiveId: string, revision: number): boolean {
    return this.#require(objectiveId, "isRevisionCurrent").revision === revision;
  }

  goalLineage(objectiveId: string): readonly GoalLineageEntry[] {
    this.load();
    return (this.#goalLineage.get(String(objectiveId)) ?? []).slice();
  }

  lifecycleHistory(objectiveId: string): readonly ObjectiveHistoryEntry[] {
    this.load();
    return this.#history.filter((h) => h.objectiveId === String(objectiveId)).slice();
  }

  /** TS-9/A-8: the governed flag is persisted on the objective and is
   *  NON-DOWNGRADEABLE — disabling the opt-in never restores legacy routing
   *  for already-governed work (policy_downgrade: FORBIDDEN). */
  setGoverned(objectiveId: string, governed: boolean): PersistentObjective {
    const o = this.#require(objectiveId, "setGoverned");
    if (o.governed && governed === false) {
      throw new ObjectiveRuntimeError(`setGoverned: policy downgrade FORBIDDEN — ${objectiveId} is already governed (TS-9/A-8)`);
    }
    if (o.governed === (governed === true)) return o;
    o.governed = governed === true;
    o.updatedAt = this.#now();
    this.#persistObjectives();
    this.#opts.audit?.({ op: "objective", detail: `governed=${String(o.governed)} persisted on ${objectiveId}` });
    return o;
  }

  // --------------------------------------------------------------------------
  // Aggregate accounting (PO-5/PO-9 MANDATORY + monotonic; never re-credit)
  // --------------------------------------------------------------------------

  /** PO-5/PO-9: consume the objective's aggregate accounting. MONOTONIC
   *  (B-N05 discipline): deltas are non-negative integers only; counters
   *  never decrease; periodStart is IMMUTABLE (restart/regression never
   *  re-credit). A new missionId NEVER resets this accounting. Consumed by
   *  the Control Decision Gate as the additional cap on initiative. */
  consumeAggregate(objectiveId: string, delta: AggregateDelta): ObjectiveAggregateAccounting {
    const o = this.#require(objectiveId, "consumeAggregate");
    const acc = o.aggregateAccounting;
    if (!isObj(acc)) throw new ObjectiveStoreCorruptionError(`objective ${objectiveId} lacks aggregate accounting (PO-9 mandatory)`);
    const dWakes = nonNegInt(delta?.wakes, "wakes");
    const dInferences = nonNegInt(delta?.inferences, "inferences");
    const dTokens = nonNegInt(delta?.tokensReserved, "tokensReserved");
    const dMissions = nonNegInt(delta?.missionsAuthorized, "missionsAuthorized");
    const next: ObjectiveAggregateAccounting = {
      wakesUsed: acc.wakesUsed + dWakes,
      inferencesUsed: acc.inferencesUsed + dInferences,
      tokensReserved: acc.tokensReserved + dTokens,
      missionsAuthorized: acc.missionsAuthorized + dMissions,
      // periodStart immutable: never re-credited on restart.
      periodStart: acc.periodStart,
    };
    o.aggregateAccounting = next;
    o.updatedAt = this.#now();
    this.#persistObjectives();
    this.#opts.audit?.({ op: "aggregate", detail: `consumed on ${objectiveId}: wakes+${dWakes} inferences+${dInferences} tokens+${dTokens} missions+${dMissions}` });
    return next;
  }

  aggregateAccounting(objectiveId: string): ObjectiveAggregateAccounting {
    return this.#require(objectiveId, "aggregateAccounting").aggregateAccounting;
  }

  // --------------------------------------------------------------------------
  // Contributions (PO-1/PO-3/PO-10/PO-11)
  // --------------------------------------------------------------------------

  /** recordContribution — register a contribution: the contributing mission
   *  is referenced BY VALUE (R-4; the journal is never written). The
   *  contribution id is appended to the objective's contributions list (by
   *  value). PO-10: an indeterminate outcome BLOCKS dependent work
   *  (objective -> blocked). */
  recordContribution(objectiveId: string, input: ContributionInput): ObjectiveContribution {
    const o = this.#require(objectiveId, "recordContribution");
    // PO-7 (lead ruling, integration phase): a TERMINAL objective
    // (completed/cancelled) authorizes NO new work — the lifecycle table
    // authorizes no transition out of a terminal state, so recording a
    // contribution against it is REFUSED (fail closed).
    if (o.lifecycle === "completed" || o.lifecycle === "cancelled") {
      throw new ObjectiveLifecycleError(`recordContribution: objective ${o.objectiveId} is ${o.lifecycle} — terminal (PO-7 authorizes no new work against a terminal objective)`);
    }
    const missionId = nonEmpty(input?.missionId, "missionId");
    if (!ROLES.includes(input.role)) throw new ObjectiveInputError(`recordContribution: role must be one of ${ROLES.join("|")}`);
    const outcome: ContributionOutcome = input.outcome ?? "pending";
    if (!OUTCOMES.includes(outcome)) throw new ObjectiveInputError(`recordContribution: outcome must be one of ${OUTCOMES.join("|")}`);
    const contributionId = input.contributionId !== undefined ? nonEmpty(input.contributionId, "contributionId") : "contrib-" + randomId();
    if (this.#contributions.has(contributionId)) {
      throw new ObjectiveInputError(`recordContribution: contributionId ${contributionId} already exists`);
    }
    const contribution: ObjectiveContribution = {
      schemaVersion: "objective-contribution-v1",
      contributionId,
      objectiveId: o.objectiveId,
      missionId,
      role: input.role,
      outcome,
      verifiedEffects: Array.isArray(input.verifiedEffects) ? input.verifiedEffects.map((e) => nonEmpty(e, "verifiedEffects[]")) : [],
      ...(Array.isArray(input.handoffRefs) ? { handoffRefs: input.handoffRefs.map((h) => validateHandoffRef(h)) } : {}),
      recordedAt: this.#now(),
    };
    this.#contributions.set(contributionId, contribution);
    o.contributions = [...o.contributions, contributionId];
    o.updatedAt = this.#now();
    this.#persistContributions();
    this.#persistObjectives();
    this.#opts.audit?.({ op: "contribution", detail: `recorded ${contributionId} (mission ${missionId}, ${input.role}, ${outcome}) on ${objectiveId}` });
    // PO-10: an indeterminate predecessor outcome BLOCKS dependent work.
    if (outcome === "indeterminate") this.#blockForIndeterminate(objectiveId, contributionId);
    return contribution;
  }

  getContributions(objectiveId: string): ObjectiveContribution[] {
    this.load();
    const out = [...this.#contributions.values()].filter((c) => c.objectiveId === String(objectiveId));
    out.sort((a, b) => a.recordedAt - b.recordedAt || (a.contributionId < b.contributionId ? -1 : 1));
    return out;
  }

  getContribution(contributionId: string): ObjectiveContribution | null {
    this.load();
    return this.#contributions.get(String(contributionId)) ?? null;
  }

  /** Update a contribution's outcome/effects (mission closure observed via
   *  broadcasts is a NOTIFICATION, not the authoritative source — PO-4; the
   *  authoritative reconciliation observes the journal BY VALUE and feeds
   *  this method). */
  updateContribution(objectiveId: string, contributionId: string, patch: { outcome?: ContributionOutcome; verifiedEffects?: readonly string[] }): ObjectiveContribution {
    const o = this.#require(objectiveId, "updateContribution");
    const c = this.#contributions.get(String(contributionId));
    if (!c || c.objectiveId !== o.objectiveId) throw new ObjectiveInputError(`updateContribution: unknown contribution ${contributionId} on ${objectiveId}`);
    if (patch.outcome !== undefined) {
      if (!OUTCOMES.includes(patch.outcome)) throw new ObjectiveInputError(`updateContribution: outcome must be one of ${OUTCOMES.join("|")}`);
      c.outcome = patch.outcome;
    }
    if (patch.verifiedEffects !== undefined) {
      c.verifiedEffects = patch.verifiedEffects.map((e) => nonEmpty(e, "verifiedEffects[]"));
    }
    this.#persistContributions();
    this.#opts.audit?.({ op: "contribution", detail: `updated ${contributionId} (outcome ${c.outcome})` });
    if (c.outcome === "indeterminate") this.#blockForIndeterminate(objectiveId, contributionId);
    return c;
  }

  // --------------------------------------------------------------------------
  // PO-11 replay check (the S-C decide() boundary + dispatch boundary)
  // --------------------------------------------------------------------------

  /** PO-11 registry input: every verified effect applied by prior missions
   *  on this objective, by journal value (the contribution registry). */
  verifiedEffectsFor(objectiveId: string): readonly string[] {
    this.load();
    const out: string[] = [];
    for (const c of this.#contributions.values()) {
      if (c.objectiveId !== String(objectiveId)) continue;
      for (const e of c.verifiedEffects) {
        if (!out.includes(e)) out.push(e);
      }
    }
    return out;
  }

  /** PO-11 (contract f4f660e): compare a proposal's AUTHORITATIVE mutation
   *  binding (EvaluationResult.proposedMission.proposedEffects) against the
   *  contribution registry (verifiedEffects, by journal value). CONSERVATIVE
   *  rule: a proposed effect that COLLIDES with an already-applied verified
   *  effect is REFUSED — different arguments do NOT prove a mutation is
   *  new; absent an authoritative binding to new work, refuse (fail-closed).
   *  An EMPTY/absent proposedEffects list is NOT a refusal by itself: the
   *  gate's other checks (authority/budget/ceiling) still apply, and the
   *  dispatch boundary re-runs this check (effective ALSO there). */
  checkReplay(objectiveId: string, proposedEffects: readonly string[]): ReplayCheckResult {
    this.load();
    this.#require(objectiveId, "checkReplay");
    const registry = new Set(this.verifiedEffectsFor(objectiveId));
    const refusedEffects: string[] = [];
    if (Array.isArray(proposedEffects)) {
      for (const e of proposedEffects) {
        if (typeof e !== "string" || e.length === 0) {
          throw new ObjectiveInputError("checkReplay: proposedEffects entries must be non-empty strings");
        }
        if (registry.has(e) && !refusedEffects.includes(e)) refusedEffects.push(e);
      }
    }
    const allowed = refusedEffects.length === 0;
    this.#opts.audit?.({ op: "replay", detail: allowed ? `checkReplay allowed for ${objectiveId}` : `checkReplay REFUSED for ${objectiveId}: ${refusedEffects.join(", ")} (PO-11: indistinguishable from a replay of previous verified effects — fail closed)` });
    // Additive dual-shape result: `.allowed`/`.refusedEffects` (S-D surface)
    // + `.ok`/`.reason` (S-C gate ports). Same verdict, both consumers.
    return {
      allowed,
      refusedEffects,
      ok: allowed,
      ...(allowed
        ? {}
        : { reason: `PO-11: proposed effect(s) [${refusedEffects.join(", ")}] are indistinguishable from a replay of previously applied verified effects — REFUSED (fail closed)` }),
    };
  }

  /** PO-11 fail-closed helper for the gate: THROWS on a collision instead of
   *  returning the result (the gate may prefer the throwing form). */
  assertNoReplay(objectiveId: string, proposedEffects: readonly string[]): void {
    const result = this.checkReplay(objectiveId, proposedEffects);
    if (!result.allowed) {
      throw new ObjectiveReplayRefusalError(`PO-11 replay refusal on ${objectiveId}: effects [${result.refusedEffects.join(", ")}] match previously applied verified effects — REFUSED (absent an authoritative binding to new work)`);
    }
  }

  // --------------------------------------------------------------------------
  // Handoffs (PO-3 / PO-10 / PO-8)
  // --------------------------------------------------------------------------

  /** Record a verifiable handoff reference (mission A produced X -> mission B
   *  consumes X). UNVERIFIED references BLOCK dependent work (PO-10): the
   *  objective goes `blocked` and no implicit replication of previous
   *  effects happens (blind_effect_replay: FORBIDDEN). */
  recordHandoff(objectiveId: string, input: HandoffInput): HandoffRef {
    const o = this.#require(objectiveId, "recordHandoff");
    const ref = validateHandoffRef({
      missionId: nonEmpty(input?.fromMissionId, "fromMissionId"),
      effectRef: nonEmpty(input.effectRef, "effectRef"),
      verified: input.verified === true,
    });
    const handoffId = "handoff-" + randomId();
    this.#handoffs.push({
      handoffId,
      objectiveId: o.objectiveId,
      fromMissionId: ref.missionId,
      ...(input.toMissionId !== undefined ? { toMissionId: nonEmpty(input.toMissionId, "toMissionId") } : {}),
      ref,
      recordedAt: this.#now(),
    });
    // Attach to the contribution when addressed (PO-3 lineage carrier).
    if (input.contributionId !== undefined) {
      const c = this.#contributions.get(String(input.contributionId));
      if (c && c.objectiveId === o.objectiveId) {
        c.handoffRefs = [...(c.handoffRefs ?? []), ref];
        this.#persistContributions();
      }
    }
    this.#persistHandoffs();
    this.#opts.audit?.({ op: "handoff", detail: `recorded ${handoffId} on ${objectiveId} (verified=${String(ref.verified)})` });
    if (!ref.verified) this.#blockForUnverifiedHandoff(o.objectiveId, handoffId);
    return ref;
  }

  handoffsOf(objectiveId: string): ReadonlyArray<{ handoffId: string; ref: HandoffRef; recordedAt: number }> {
    this.load();
    return this.#handoffs
      .filter((h) => h.objectiveId === String(objectiveId))
      .map(({ handoffId, ref, recordedAt }) => ({ handoffId, ref, recordedAt }));
  }

  /** PO-10 conservative block: dependent work is allowed ONLY when every
   *  predecessor outcome is determinable and every handoff ref is verified. */
  dependentWorkAllowed(objectiveId: string): boolean {
    const o = this.#require(objectiveId, "dependentWorkAllowed");
    if (o.lifecycle !== "active") return false;
    for (const c of this.getContributions(objectiveId)) {
      if (c.outcome === "indeterminate") return false;
      for (const h of c.handoffRefs ?? []) {
        if (!h.verified) return false;
      }
    }
    return true;
  }

  #blockForIndeterminate(objectiveId: string, contributionId: string): void {
    const o = this.#objectives.get(objectiveId);
    if (!o || o.lifecycle === "blocked") return;
    if (o.lifecycle === "completed" || o.lifecycle === "cancelled") return;
    const from = o.lifecycle;
    o.lifecycle = "blocked";
    o.revision += 1;
    o.updatedAt = this.#now();
    this.#history.push({ objectiveId, from, to: "blocked", reason: `indeterminate contribution ${contributionId} (PO-10)`, revision: o.revision, at: o.updatedAt });
    this.#persistObjectives();
    this.#opts.audit?.({ op: "objective", detail: `${objectiveId} BLOCKED: indeterminate predecessor outcome (${contributionId}) — dependent work waits (PO-7/PO-10)` });
  }

  #blockForUnverifiedHandoff(objectiveId: string, handoffId: string): void {
    const o = this.#objectives.get(objectiveId);
    if (!o || o.lifecycle === "blocked" || o.lifecycle === "completed" || o.lifecycle === "cancelled") return;
    const from = o.lifecycle;
    o.lifecycle = "blocked";
    o.revision += 1;
    o.updatedAt = this.#now();
    this.#history.push({ objectiveId, from, to: "blocked", reason: `unverified handoff ${handoffId} (PO-10)`, revision: o.revision, at: o.updatedAt });
    this.#persistObjectives();
    this.#opts.audit?.({ op: "objective", detail: `${objectiveId} BLOCKED: unverifiable handoff (${handoffId}) — dependent work blocked, no blind continuation (PO-10)` });
  }
}

// ============================================================================
// Pure helpers
// ============================================================================

function validateHandoffRef(h: HandoffRef): HandoffRef {
  if (!isObj(h)) throw new ObjectiveInputError("handoffRef must be an object");
  return {
    missionId: nonEmpty(h.missionId, "handoffRef.missionId"),
    effectRef: nonEmpty(h.effectRef, "handoffRef.effectRef"),
    verified: h.verified === true,
  };
}

function nonNegInt(v: unknown, field: string): number {
  if (v === undefined) return 0;
  if (!Number.isSafeInteger(v) || (v as number) < 0) {
    throw new ObjectiveInputError(`${field} must be a non-negative safe integer (aggregate accounting is MONOTONIC — PO-5/PO-9)`);
  }
  return v as number;
}
