// SPEC-D001 — Persistent Main Brain (Tranche D / D-001) — S-C
// (Collaboration & Presence). NEW file; S-C owns it. Never modifies
// lead-owned files (ordis-contracts.ts, presence-contracts.ts,
// presence-event-log.ts, gateway.ts) and NEVER git commits.
//
// CONTENT (write scope: this file ONLY):
//   1. CollaborationMessageRuntime — CollaborationMessage on the EXISTING
//      event log (SPEC D-03a; the frozen CollaborationMessage contract in
//      ordis-contracts.ts §6). NO independent message broker
//      (independent_message_broker: FORBIDDEN): every message is an event
//      appended through the PresenceEventLog seam with the frozen
//      identity/causality discipline (derivePresenceEventIdentities
//      EI-12; stampPresenceEventCausality EI-13/EI-14 — depth cap
//      fail-closed). The 11-intent vocabulary is the frozen one
//      (PROPOSAL/COUNTERPROPOSAL/QUESTION/EVIDENCE/DIRECTIVE/REVIEW/
//      ACCEPTANCE/STATUS/BLOCKER/HANDOFF/CANCELLATION). Message CONTENT is
//      UNPRIVILEGED DATA even from an internal agent (D-N11/D-03a.1):
//      a DIRECTIVE is NOT a grant; a REVIEW never auto-authorizes a new
//      effect; an agent ACCEPTANCE never substitutes a B-003 verification
//      (FCL-03 canonical correlation preserved).
//   2. CF-D03 runtime resolution: sender/recipient/causality/evidenceRefs
//      are RESOLVED and VERIFIED by the runtime against the host-derived
//      identity stores — formal validity alone is NOT sufficient. An
//      unbound party or an out-of-scope missionRef REFUSES. Without the
//      identity port EVERY post refuses (fail closed).
//   3. CollaborationBoundsStore — CF-D03 persisted consumption counters
//      (iterations/messages/consecutiveStagnation) + state/terminationReason
//      via the FROZEN advanceCollaborationCounters (monotonic; a restart
//      NEVER resets; a NEW collaboration thread NEVER restores the
//      aggregate budget). Iteration/message/stagnation limits => bounded
//      termination; NO perpetual dialogue (D-N11).
//   4. MissionSubscriptionStore — CF-D04: states active/delivered/revoked
//      (revocation TERMINAL with a durable revocation record; uncertainty
//      of a send belongs to NotificationDelivery); triggerStates reuse the
//      wake/objective vocabulary; authorityCheckRequired frozen true;
//      current-authority re-verification before EVERY delivery (D-05c).
//   5. NotificationDeliveryStore — CF-D04: durable deliveryId correlated
//      with subscriptionId + sourceEventId + destinationRef, stable across
//      restarts AND retries; states event_received/delivery_reserved/sent/
//      acknowledged/delivery_uncertain; acknowledged REQUIRES
//      transport-correlated evidence (a string alone is NOT sufficient);
//      NO exactly-once claims without transport dedup/evidence (R-8);
//      delivery_uncertain => recovery/intervention, NEVER a blind resend.
//   6. Post-interruption rule (D-N11 frozen): after a runtime
//      interruption, RECEIVING a response NEVER becomes an automatic
//      resume of the interrupted mission (automatic_resume: FORBIDDEN).
//
// D-CE-9 (dependencies): predecessor INDETERMINATE => dependent work is
// REFUSED — the collaboration layer surfaces indeterminate states
// faithfully, never smoothing them (the legacy #depsMet leniency of
// D-S05 is NOT adopted).
//
// Opt-in gated (A-3 / D-N06): nothing here is wired unless the LEAD
// constructs these classes behind the Tranche D opt-in; with the opt-in
// OFF the behaviour is bit-identical to the baseline.
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.

import * as fs from "node:fs";
import * as path from "node:path";
import {
  atomicWrite,
  advanceCollaborationCounters,
  derivePresenceEventIdentities,
  stampPresenceEventCausality,
  validateCollaborationBounds,
  validateCollaborationMessage,
  validateMissionSubscription,
  validateNotificationDelivery,
  validateNotificationDeliveryTransition,
  validateSubscriptionTransition,
  ORDIS_BOUNDS_DEFAULTS,
} from "@o-harness/core";
import type {
  CollaborationBounds,
  CollaborationIntent,
  CollaborationMessage,
  CollaborationParty,
  MissionSubscription,
  NotificationDelivery,
  PresenceEvent,
  PresenceEventLog,
} from "@o-harness/core";

// ============================================================================
// Constants + errors
// ============================================================================

export const ORDIS_C_STORE_VERSION = 1;

/** The normalized event kind of a collaboration message on the event log. */
export const ORDIS_COLLABORATION_EVENT_KIND = "collaboration.message";

export class OrdisCollaborationError extends Error {}
export class OrdisCollaborationRefusalError extends OrdisCollaborationError {}
export class OrdisCollaborationStoreError extends OrdisCollaborationError {}
export class OrdisCollaborationCorruptionError extends OrdisCollaborationStoreError {}

function isObj(x: unknown): x is Record<string, any> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function nonEmpty(v: unknown, field: string): string {
  if (typeof v !== "string" || v.length === 0) {
    throw new OrdisCollaborationRefusalError(`${field} must be a non-empty string`);
  }
  return v;
}

function randomId(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

// ============================================================================
// 1. CollaborationBoundsStore — CF-D03 persisted consumption
// ============================================================================

export interface CollaborationCounters {
  iterations: number;
  messages: number;
  consecutiveStagnation: number;
}

export interface CollaborationBoundsLimits {
  maxIterations: number;
  maxMessages: number;
  stagnationThreshold: number;
}

interface BoundsStoreFile {
  version: number;
  savedAt: number;
  /** CF-D03: per-reservation AGGREGATE consumption — monotonic; a restart
   *  never resets and a new thread never restores it. */
  aggregates: Record<string, CollaborationCounters>;
  threads: CollaborationBounds[];
}

export interface CollaborationBoundsStoreOptions {
  /** Store directory (created 0o700 if missing). */
  stateDir: string;
  /** Test seam: clock. */
  now?: () => number;
  /** Audit sink. */
  audit?: (decision: { op: string; detail: string }) => void;
}

export interface OpenBoundsInput {
  boundsId?: string;
  /** The EXISTING envelope/reservation machinery identity (D-N13). */
  budgetReservationId: string;
  objectiveId?: string;
  missionId?: string;
  /** Frozen defaults: ORDIS_BOUNDS_DEFAULTS.collaboration (8/24/3). */
  limits?: Partial<CollaborationBoundsLimits>;
  dedupKeys?: readonly string[];
  terminationConditions?: readonly string[];
}

export class CollaborationBoundsStore {
  #stateDir: string;
  #storeFile: string;
  #opts: CollaborationBoundsStoreOptions;
  #threads = new Map<string, CollaborationBounds>();
  #aggregates = new Map<string, CollaborationCounters>();
  #loaded = false;

  constructor(opts: CollaborationBoundsStoreOptions) {
    if (!opts || typeof opts.stateDir !== "string" || opts.stateDir.length === 0) {
      throw new OrdisCollaborationStoreError("CollaborationBoundsStore requires { stateDir }");
    }
    this.#stateDir = opts.stateDir;
    this.#storeFile = path.join(this.#stateDir, "ordis-collaboration-bounds.json");
    this.#opts = opts;
    fs.mkdirSync(this.#stateDir, { recursive: true, mode: 0o700 });
  }

  get storeFile(): string { return this.#storeFile; }

  load(): void {
    if (this.#loaded) return;
    this.#loaded = true;
    if (!fs.existsSync(this.#storeFile)) return;
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(this.#storeFile, "utf8"));
    } catch (err) {
      // Fail closed: an unreadable bounds store must NEVER silently restart
      // with fresh counters (CF-D03: a restart NEVER resets consumption).
      throw new OrdisCollaborationCorruptionError(`bounds store unreadable (fail closed): ${String(err)}`);
    }
    if (!isObj(raw) || raw.version !== ORDIS_C_STORE_VERSION || !Array.isArray(raw.threads)) {
      throw new OrdisCollaborationCorruptionError("bounds store has an unsupported shape (fail closed)");
    }
    for (const t of raw.threads as unknown[]) {
      const err = validateCollaborationBounds(t as CollaborationBounds);
      if (err) throw new OrdisCollaborationCorruptionError(`bounds store record invalid (fail closed): ${err}`);
      this.#threads.set((t as CollaborationBounds).boundsId, t as CollaborationBounds);
    }
    if (isObj(raw.aggregates)) {
      for (const [k, v] of Object.entries(raw.aggregates)) {
        if (isObj(v) && Number.isFinite(v.iterations) && Number.isFinite(v.messages) && Number.isFinite(v.consecutiveStagnation)) {
          this.#aggregates.set(k, {
            iterations: Math.max(0, v.iterations as number),
            messages: Math.max(0, v.messages as number),
            consecutiveStagnation: Math.max(0, v.consecutiveStagnation as number),
          });
        }
      }
    }
  }

  #persist(): void {
    const file: BoundsStoreFile = {
      version: ORDIS_C_STORE_VERSION,
      savedAt: this.#now(),
      aggregates: Object.fromEntries(this.#aggregates),
      threads: [...this.#threads.values()],
    };
    // atomicWrite = temp + fsync + rename: consumption is DURABLE BEFORE
    // the acknowledgement (CF-D03).
    atomicWrite(this.#storeFile, JSON.stringify(file, null, 2), 0o600);
  }

  #now(): number { return this.#opts.now ? this.#opts.now() : Date.now(); }

  #require(boundsId: string, op: string): CollaborationBounds {
    this.load();
    const b = this.#threads.get(String(boundsId));
    if (!b) throw new OrdisCollaborationStoreError(`${op}: unknown bounds ${boundsId}`);
    return b;
  }

  /** Open ONE collaboration thread. CF-D03: when the SAME
   *  budgetReservationId already carries aggregate consumption, the new
   *  thread INHERITS the aggregate counters — a new thread NEVER restores
   *  the aggregate budget (D-N13: budget is never obtainable by restarting
   *  or by opening a fresh thread). The frozen validator runs on the
   *  constructed record (one rule). */
  openThread(input: OpenBoundsInput): CollaborationBounds {
    this.load();
    if (!isObj(input)) throw new OrdisCollaborationRefusalError("openThread input must be an object");
    const reservationId = nonEmpty(input.budgetReservationId, "budgetReservationId");
    const boundsId = input.boundsId !== undefined ? nonEmpty(input.boundsId, "boundsId") : "collab-bounds-" + randomId();
    if (this.#threads.has(boundsId)) {
      throw new OrdisCollaborationRefusalError(`openThread: boundsId ${boundsId} already exists`);
    }
    const defaults = ORDIS_BOUNDS_DEFAULTS.collaboration;
    const maxIterations = input.limits?.maxIterations ?? defaults.maxIterations;
    const maxMessages = input.limits?.maxMessages ?? defaults.maxMessages;
    const stagnationThreshold = input.limits?.stagnationThreshold ?? defaults.stagnationThreshold;
    const now = this.#now();
    const aggregate = this.#aggregates.get(reservationId);
    const consumed: CollaborationCounters = aggregate
      ? { iterations: aggregate.iterations, messages: aggregate.messages, consecutiveStagnation: aggregate.consecutiveStagnation }
      : { iterations: 0, messages: 0, consecutiveStagnation: 0 };
    const bounds: CollaborationBounds = {
      schemaVersion: "collaboration-bounds-v1",
      boundsId,
      ...(input.objectiveId !== undefined ? { objectiveId: nonEmpty(input.objectiveId, "objectiveId") } : {}),
      ...(input.missionId !== undefined ? { missionId: nonEmpty(input.missionId, "missionId") } : {}),
      budgetReservationId: reservationId,
      maxIterations,
      maxMessages,
      stagnationThreshold,
      dedupKeys: Array.isArray(input.dedupKeys) ? input.dedupKeys.map((k) => nonEmpty(k, "dedupKeys[]")) : [],
      terminationConditions: Array.isArray(input.terminationConditions) ? input.terminationConditions.map((c) => nonEmpty(c, "terminationConditions[]")) : [],
      consumed,
      state: "open",
      createdAt: now,
      updatedAt: now,
    };
    const structural = validateCollaborationBounds(bounds);
    if (structural !== null) throw new OrdisCollaborationRefusalError("openThread: " + structural);
    // Bounded termination at open when the inherited aggregate already
    // reached a limit (the aggregate budget is NOT restored by a new thread).
    let terminated = false;
    let reason: string | undefined;
    if (consumed.iterations >= maxIterations) { terminated = true; reason = "iteration limit reached"; }
    else if (consumed.messages >= maxMessages) { terminated = true; reason = "message limit reached"; }
    else if (consumed.consecutiveStagnation >= stagnationThreshold) { terminated = true; reason = "stagnation threshold reached"; }
    if (terminated) {
      bounds.state = "terminated";
      bounds.terminationReason = reason;
    }
    this.#threads.set(boundsId, bounds);
    this.#persist();
    this.#opts.audit?.({ op: "collab-bounds", detail: `thread ${boundsId} opened on reservation ${reservationId}${aggregate ? " (aggregate INHERITED — CF-D03)" : ""}${terminated ? "; terminated at open: " + String(reason) : ""}` });
    return bounds;
  }

  /** Advance ONE collaboration step through the FROZEN pure projection
   *  (advanceCollaborationCounters — one rule, never reimplemented). A
   *  TERMINATED thread NEVER advances (bounded termination; NO perpetual
   *  dialogue — D-N11). The aggregate per reservation is monotonic (max —
   *  never re-credited, PO-5/PO-9). */
  advance(boundsId: string, step: { iteration?: boolean; message?: boolean; progress?: boolean } = {}): { bounds: CollaborationBounds; terminated: boolean; reason?: string } {
    const b = this.#require(boundsId, "advance");
    if (b.state === "terminated") {
      throw new OrdisCollaborationRefusalError(`advance: bounds ${boundsId} is TERMINATED (${String(b.terminationReason)}) — terminal states are NEVER re-opened; NO perpetual dialogue (D-N11)`);
    }
    const result = advanceCollaborationCounters(b, step);
    // Persist the ADVANCED record (the frozen projection returns a NEW
    // object — the store adopts it; the counters stay monotonic).
    this.#threads.set(result.bounds.boundsId, result.bounds);
    const prev = this.#aggregates.get(result.bounds.budgetReservationId) ?? { iterations: 0, messages: 0, consecutiveStagnation: 0 };
    this.#aggregates.set(result.bounds.budgetReservationId, {
      iterations: Math.max(prev.iterations, result.bounds.consumed.iterations),
      messages: Math.max(prev.messages, result.bounds.consumed.messages),
      consecutiveStagnation: Math.max(prev.consecutiveStagnation, result.bounds.consumed.consecutiveStagnation),
    });
    this.#persist();
    this.#opts.audit?.({ op: "collab-bounds", detail: `bounds ${boundsId} advanced -> consumed ${JSON.stringify(result.bounds.consumed)}${result.terminated ? "; TERMINATED: " + String(result.reason) : ""}` });
    return result;
  }

  /** Explicit bounded termination (terminal; recorded, never re-opened). */
  terminate(boundsId: string, reason: string): CollaborationBounds {
    const b = this.#require(boundsId, "terminate");
    const r = nonEmpty(reason, "reason");
    if (b.state === "terminated") {
      if (b.terminationReason === r) return b; // idempotent
      throw new OrdisCollaborationRefusalError(`terminate: bounds ${boundsId} is already terminated with reason "${String(b.terminationReason)}" — conflicting terminations fail closed`);
    }
    b.state = "terminated";
    b.terminationReason = r;
    b.updatedAt = this.#now();
    this.#persist();
    this.#opts.audit?.({ op: "collab-bounds", detail: `bounds ${boundsId} terminated: ${r}` });
    return b;
  }

  get(boundsId: string): CollaborationBounds | null {
    this.load();
    return this.#threads.get(String(boundsId)) ?? null;
  }

  /** All threads, deterministic order: boundsId. */
  list(): CollaborationBounds[] {
    this.load();
    return [...this.#threads.values()].sort((a, b) => (a.boundsId < b.boundsId ? -1 : 1));
  }

  /** CF-D03: the aggregate consumption of one reservation (monotonic). */
  aggregateFor(budgetReservationId: string): CollaborationCounters | null {
    this.load();
    const a = this.#aggregates.get(String(budgetReservationId));
    return a ? { ...a } : null;
  }
}

// ============================================================================
// 2. MissionSubscriptionStore — CF-D04 (revocation TERMINAL)
// ============================================================================

/** triggerStates reuse the WAKE/OBJECTIVE vocabulary (EI-7 lifecycle
 *  states + PO-7 lifecycle states). An unknown trigger refuses. */
export const SUBSCRIPTION_TRIGGER_VOCABULARY: readonly string[] = [
  "event_persisted", "wake_reserved", "evaluation_result", "decision_committed",
  "launch_reserved", "b003_execution", "outcome_recorded",
  "active", "suspended", "blocked", "completed", "cancelled",
];

interface SubscriptionStoreFile {
  version: number;
  savedAt: number;
  subscriptions: MissionSubscription[];
}

export interface MissionSubscriptionStoreOptions {
  stateDir: string;
  now?: () => number;
  audit?: (decision: { op: string; detail: string }) => void;
}

export interface SubscribeInput {
  subscriptionId?: string;
  /** Host-derived (the AU-4..AU-6 discipline: NEVER a caller-supplied
   *  string at the gateway boundary — the LEAD wires it from AuthCtx). */
  principalId: string;
  scope: { objectiveId?: string; missionId?: string };
  triggerStates: readonly string[];
}

export class MissionSubscriptionStore {
  #stateDir: string;
  #storeFile: string;
  #opts: MissionSubscriptionStoreOptions;
  #subscriptions = new Map<string, MissionSubscription>();
  #loaded = false;

  constructor(opts: MissionSubscriptionStoreOptions) {
    if (!opts || typeof opts.stateDir !== "string" || opts.stateDir.length === 0) {
      throw new OrdisCollaborationStoreError("MissionSubscriptionStore requires { stateDir }");
    }
    this.#stateDir = opts.stateDir;
    this.#storeFile = path.join(this.#stateDir, "ordis-mission-subscriptions.json");
    this.#opts = opts;
    fs.mkdirSync(this.#stateDir, { recursive: true, mode: 0o700 });
  }

  get storeFile(): string { return this.#storeFile; }

  load(): void {
    if (this.#loaded) return;
    this.#loaded = true;
    if (!fs.existsSync(this.#storeFile)) return;
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(this.#storeFile, "utf8"));
    } catch (err) {
      throw new OrdisCollaborationCorruptionError(`subscription store unreadable (fail closed): ${String(err)}`);
    }
    if (!isObj(raw) || raw.version !== ORDIS_C_STORE_VERSION || !Array.isArray(raw.subscriptions)) {
      throw new OrdisCollaborationCorruptionError("subscription store has an unsupported shape (fail closed)");
    }
    for (const s of raw.subscriptions as unknown[]) {
      const err = validateMissionSubscription(s as MissionSubscription);
      if (err) throw new OrdisCollaborationCorruptionError(`subscription store record invalid (fail closed): ${err}`);
      this.#subscriptions.set((s as MissionSubscription).subscriptionId, s as MissionSubscription);
    }
  }

  #persist(): void {
    const file: SubscriptionStoreFile = {
      version: ORDIS_C_STORE_VERSION,
      savedAt: this.#now(),
      subscriptions: [...this.#subscriptions.values()],
    };
    atomicWrite(this.#storeFile, JSON.stringify(file, null, 2), 0o600);
  }

  #now(): number { return this.#opts.now ? this.#opts.now() : Date.now(); }

  #require(subscriptionId: string, op: string): MissionSubscription {
    this.load();
    const s = this.#subscriptions.get(String(subscriptionId));
    if (!s) throw new OrdisCollaborationStoreError(`${op}: unknown subscription ${subscriptionId}`);
    return s;
  }

  /** Create a durable, scoped, revocable, ACCOUNTED subscription (D-03b;
   *  OQ-5: DURABLE_REVOCABLE_SUBSCRIPTIONS). The frozen validator runs
   *  (one rule); authorityCheckRequired is frozen true. */
  subscribe(input: SubscribeInput): MissionSubscription {
    this.load();
    if (!isObj(input)) throw new OrdisCollaborationRefusalError("subscribe input must be an object");
    const principalId = nonEmpty(input.principalId, "principalId (host-derived)");
    if (!isObj(input.scope) || (!input.scope.objectiveId && !input.scope.missionId)) {
      throw new OrdisCollaborationRefusalError("subscribe: scope requires objectiveId or missionId");
    }
    if (!Array.isArray(input.triggerStates) || input.triggerStates.length === 0) {
      throw new OrdisCollaborationRefusalError("subscribe: triggerStates must be non-empty");
    }
    for (const t of input.triggerStates) {
      if (!SUBSCRIPTION_TRIGGER_VOCABULARY.includes(String(t))) {
        throw new OrdisCollaborationRefusalError(`subscribe: triggerState "${String(t)}" is outside the wake/objective vocabulary`);
      }
    }
    const subscriptionId = input.subscriptionId !== undefined ? nonEmpty(input.subscriptionId, "subscriptionId") : "sub-" + randomId();
    if (this.#subscriptions.has(subscriptionId)) {
      throw new OrdisCollaborationRefusalError(`subscribe: subscriptionId ${subscriptionId} already exists`);
    }
    const now = this.#now();
    const sub: MissionSubscription = {
      schemaVersion: "mission-subscription-v1",
      subscriptionId,
      principalId,
      scope: {
        ...(input.scope.objectiveId !== undefined ? { objectiveId: nonEmpty(input.scope.objectiveId, "scope.objectiveId") } : {}),
        ...(input.scope.missionId !== undefined ? { missionId: nonEmpty(input.scope.missionId, "scope.missionId") } : {}),
      },
      triggerStates: [...input.triggerStates],
      state: "active",
      authorityCheckRequired: true,
      createdAt: now,
      updatedAt: now,
    };
    const structural = validateMissionSubscription(sub);
    if (structural !== null) throw new OrdisCollaborationRefusalError("subscribe: " + structural);
    this.#subscriptions.set(subscriptionId, sub);
    this.#persist();
    this.#opts.audit?.({ op: "subscription", detail: `created ${subscriptionId} for principal ${principalId} (scope ${JSON.stringify(sub.scope)})` });
    return sub;
  }

  /** CF-D04: revocation is TERMINAL and durably represented (state +
   *  revokedAt + revokedBy — a described transition is NOT sufficient).
   *  active -> revoked through the FROZEN transition helper. Idempotent on
   *  an identical re-revoke; a conflicting re-revoke or any post-revocation
   *  mutation fails closed. */
  revoke(subscriptionId: string, input: { revokedBy: string; authorityRef?: string }): MissionSubscription {
    const s = this.#require(subscriptionId, "revoke");
    const revokedBy = nonEmpty(input.revokedBy, "revokedBy");
    if (s.state === "revoked") {
      if (s.revocation?.revokedBy === revokedBy) return s; // idempotent
      throw new OrdisCollaborationRefusalError(`revoke: subscription ${subscriptionId} is already revoked by "${String(s.revocation?.revokedBy)}" — revocation is TERMINAL (CF-D04); conflicting revocations fail closed`);
    }
    const check = validateSubscriptionTransition({ from: s.state, to: "revoked" });
    if (check !== null) throw new OrdisCollaborationRefusalError(`revoke: ${check}`);
    s.state = "revoked";
    s.revocation = {
      revokedAt: this.#now(),
      revokedBy,
      ...(input.authorityRef !== undefined ? { authorityRef: nonEmpty(input.authorityRef, "authorityRef") } : {}),
    };
    s.updatedAt = this.#now();
    this.#persist();
    this.#opts.audit?.({ op: "subscription", detail: `revoked ${subscriptionId} by ${revokedBy} (TERMINAL — CF-D04)` });
    return s;
  }

  /** active -> delivered through the FROZEN transition helper (a verified
   *  terminal trigger + a successful delivery §2.9). `delivered` is
   *  TERMINAL — no duplicate notification where dedup is supported
   *  (D-INT-4). */
  markDelivered(subscriptionId: string): MissionSubscription {
    const s = this.#require(subscriptionId, "markDelivered");
    if (s.state === "delivered") return s; // idempotent
    const check = validateSubscriptionTransition({ from: s.state, to: "delivered" });
    if (check !== null) throw new OrdisCollaborationRefusalError(`markDelivered: ${check}`);
    s.state = "delivered";
    s.updatedAt = this.#now();
    this.#persist();
    this.#opts.audit?.({ op: "subscription", detail: `delivered ${subscriptionId} (terminal)` });
    return s;
  }

  /** The PRE-DELIVERY gate (D-05c: the CURRENT authority is re-verified
   *  before EVERY delivery). A revoked subscription NEVER delivers; a
   *  delivered subscription never re-delivers; without a verified CURRENT
   *  authority the delivery is refused (fail closed). */
  deliveryGate(subscriptionId: string, input: { triggerState: string; currentAuthorityVerified: boolean }): { ok: boolean; reason?: string } {
    const s = this.#require(subscriptionId, "deliveryGate");
    if (s.state === "revoked") {
      return { ok: false, reason: "revoked subscriptions NEVER deliver (CF-D04: revocation is TERMINAL)" };
    }
    if (s.state === "delivered") {
      return { ok: false, reason: "delivered is TERMINAL — no duplicate notification where dedup is supported (D-INT-4)" };
    }
    if (s.authorityCheckRequired !== true) {
      return { ok: false, reason: "authorityCheckRequired must be frozen true (D-05c)" };
    }
    if (input.currentAuthorityVerified !== true) {
      return { ok: false, reason: "CURRENT-authority re-verification failed — delivery refused (D-05c: re-verified before EVERY delivery)" };
    }
    if (!s.triggerStates.includes(String(input.triggerState))) {
      return { ok: false, reason: `triggerState "${String(input.triggerState)}" is outside this subscription's vocabulary` };
    }
    return { ok: true };
  }

  get(subscriptionId: string): MissionSubscription | null {
    this.load();
    return this.#subscriptions.get(String(subscriptionId)) ?? null;
  }

  /** All subscriptions, deterministic order: subscriptionId. */
  list(): MissionSubscription[] {
    this.load();
    return [...this.#subscriptions.values()].sort((a, b) => (a.subscriptionId < b.subscriptionId ? -1 : 1));
  }
}

// ============================================================================
// 3. NotificationDeliveryStore — CF-D04 (durable correlated identity)
// ============================================================================

interface DeliveryStoreFile {
  version: number;
  savedAt: number;
  deliveries: NotificationDelivery[];
}

export interface NotificationDeliveryStoreOptions {
  stateDir: string;
  now?: () => number;
  audit?: (decision: { op: string; detail: string }) => void;
}

export interface ReceiveEventInput {
  subscriptionId: string;
  sourceEventId: string;
  /** The authorized destination (scoped per principal — never a raw
   *  channel identity inferred from metadata). */
  destinationRef: string;
  missionId: string;
  /** Optional stable identity (idempotent re-receive after a crash). */
  deliveryId?: string;
}

export type TransportEvidenceInput = NonNullable<NotificationDelivery["transportEvidence"]>;

export class NotificationDeliveryStore {
  #stateDir: string;
  #storeFile: string;
  #opts: NotificationDeliveryStoreOptions;
  #deliveries = new Map<string, NotificationDelivery>();
  #loaded = false;

  constructor(opts: NotificationDeliveryStoreOptions) {
    if (!opts || typeof opts.stateDir !== "string" || opts.stateDir.length === 0) {
      throw new OrdisCollaborationStoreError("NotificationDeliveryStore requires { stateDir }");
    }
    this.#stateDir = opts.stateDir;
    this.#storeFile = path.join(this.#stateDir, "ordis-notification-deliveries.json");
    this.#opts = opts;
    fs.mkdirSync(this.#stateDir, { recursive: true, mode: 0o700 });
  }

  get storeFile(): string { return this.#storeFile; }

  load(): void {
    if (this.#loaded) return;
    this.#loaded = true;
    if (!fs.existsSync(this.#storeFile)) return;
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(this.#storeFile, "utf8"));
    } catch (err) {
      throw new OrdisCollaborationCorruptionError(`delivery store unreadable (fail closed): ${String(err)}`);
    }
    if (!isObj(raw) || raw.version !== ORDIS_C_STORE_VERSION || !Array.isArray(raw.deliveries)) {
      throw new OrdisCollaborationCorruptionError("delivery store has an unsupported shape (fail closed)");
    }
    for (const d of raw.deliveries as unknown[]) {
      const err = validateNotificationDelivery(d as NotificationDelivery);
      if (err) throw new OrdisCollaborationCorruptionError(`delivery store record invalid (fail closed): ${err}`);
      this.#deliveries.set((d as NotificationDelivery).deliveryId, d as NotificationDelivery);
    }
  }

  #persist(): void {
    const file: DeliveryStoreFile = {
      version: ORDIS_C_STORE_VERSION,
      savedAt: this.#now(),
      deliveries: [...this.#deliveries.values()],
    };
    atomicWrite(this.#storeFile, JSON.stringify(file, null, 2), 0o600);
  }

  #now(): number { return this.#opts.now ? this.#opts.now() : Date.now(); }

  #require(deliveryId: string, op: string): NotificationDelivery {
    this.load();
    const d = this.#deliveries.get(String(deliveryId));
    if (!d) throw new OrdisCollaborationStoreError(`${op}: unknown delivery ${deliveryId}`);
    return d;
  }

  /** The source event is RECEIVED (state event_received). CF-D04 dedup: a
   *  re-receive of the SAME (subscriptionId, sourceEventId) returns the
   *  SAME delivery record with the SAME deliveryId — the correlation is
   *  stable across retries AND restarts (no duplicate outbound without
   *  dedup evidence; R-8). */
  receiveEvent(input: ReceiveEventInput): NotificationDelivery {
    this.load();
    if (!isObj(input)) throw new OrdisCollaborationRefusalError("receiveEvent input must be an object");
    const subscriptionId = nonEmpty(input.subscriptionId, "subscriptionId");
    const sourceEventId = nonEmpty(input.sourceEventId, "sourceEventId");
    const destinationRef = nonEmpty(input.destinationRef, "destinationRef (authorized, scoped per principal)");
    const missionId = nonEmpty(input.missionId, "missionId");
    for (const existing of this.#deliveries.values()) {
      if (existing.subscriptionId === subscriptionId && existing.sourceEventId === sourceEventId) {
        this.#opts.audit?.({ op: "delivery", detail: `receiveEvent dedup hit: (${subscriptionId},${sourceEventId}) -> ${existing.deliveryId} (SAME identity; nothing duplicated)` });
        return existing;
      }
    }
    const now = this.#now();
    const rec: NotificationDelivery = {
      schemaVersion: "notification-delivery-v1",
      deliveryId: input.deliveryId !== undefined ? nonEmpty(input.deliveryId, "deliveryId") : "ordis-delivery-" + randomId(),
      subscriptionId,
      sourceEventId,
      destinationRef,
      missionId,
      state: "event_received",
      createdAt: now,
      updatedAt: now,
    };
    const structural = validateNotificationDelivery(rec);
    if (structural !== null) throw new OrdisCollaborationRefusalError("receiveEvent: " + structural);
    this.#deliveries.set(rec.deliveryId, rec);
    this.#persist();
    this.#opts.audit?.({ op: "delivery", detail: `received event ${sourceEventId} for subscription ${subscriptionId} -> delivery ${rec.deliveryId} (event_received)` });
    return rec;
  }

  /** event_received -> delivery_reserved (the FROZEN transition helper —
   *  one rule). Idempotent on an already-reserved delivery. */
  reserve(deliveryId: string): NotificationDelivery {
    const d = this.#require(deliveryId, "reserve");
    if (d.state === "delivery_reserved") return d; // idempotent
    const check = validateNotificationDeliveryTransition({ from: d.state, to: "delivery_reserved" });
    if (check !== null) throw new OrdisCollaborationRefusalError(`reserve: ${check}`);
    d.state = "delivery_reserved";
    d.reservedAt = this.#now();
    d.updatedAt = this.#now();
    this.#persist();
    this.#opts.audit?.({ op: "delivery", detail: `${deliveryId} -> delivery_reserved` });
    return d;
  }

  /** delivery_reserved -> sent (the FROZEN transition helper). */
  markSent(deliveryId: string): NotificationDelivery {
    const d = this.#require(deliveryId, "markSent");
    if (d.state === "sent" || d.state === "acknowledged") return d; // idempotent adoption
    const check = validateNotificationDeliveryTransition({ from: d.state, to: "sent" });
    if (check !== null) throw new OrdisCollaborationRefusalError(`markSent: ${check}`);
    d.state = "sent";
    d.sentAt = this.#now();
    d.updatedAt = this.#now();
    this.#persist();
    this.#opts.audit?.({ op: "delivery", detail: `${deliveryId} -> sent` });
    return d;
  }

  /** sent -> acknowledged. CF-D04: acknowledged REQUIRES
   *  transport-correlated evidence — the mere presence of an evidenceRef
   *  STRING is NOT sufficient: the evidence MUST be correlated to the
   *  sourceEventId or the deliveryId (frozen validator + the correlation
   *  match below). A string alone refuses. Idempotent on the SAME
   *  evidence; a conflicting evidence fails closed. */
  acknowledge(deliveryId: string, evidence: TransportEvidenceInput): NotificationDelivery {
    const d = this.#require(deliveryId, "acknowledge");
    if (!isObj(evidence) || !evidence.kind || !evidence.ref || !evidence.correlatedTo) {
      throw new OrdisCollaborationRefusalError(`acknowledge: ${deliveryId} requires transport evidence { kind, ref, correlatedTo } (a string alone is NOT sufficient — CF-D04)`);
    }
    if (d.state === "acknowledged") {
      const same = d.transportEvidence?.kind === evidence.kind
        && d.transportEvidence?.ref === evidence.ref
        && d.transportEvidence?.correlatedTo === evidence.correlatedTo;
      if (same) return d; // idempotent adoption
      throw new OrdisCollaborationRefusalError(`acknowledge: ${deliveryId} is already acknowledged with DIFFERENT evidence — conflicting acknowledgements fail closed`);
    }
    const check = validateNotificationDeliveryTransition({ from: d.state, to: "acknowledged", evidence });
    if (check !== null) throw new OrdisCollaborationRefusalError(`acknowledge: ${check}`);
    // CF-D04 correlation MATCH: the evidence ref MUST BE the correlated
    // identity itself (sourceEventId or deliveryId) — an uncorrelated
    // string refuses.
    if (evidence.correlatedTo === "sourceEventId" && evidence.ref !== d.sourceEventId) {
      throw new OrdisCollaborationRefusalError(`acknowledge: ${deliveryId} evidence ref "${evidence.ref}" is NOT correlated to sourceEventId "${d.sourceEventId}" (CF-D04)`);
    }
    if (evidence.correlatedTo === "deliveryId" && evidence.ref !== d.deliveryId) {
      throw new OrdisCollaborationRefusalError(`acknowledge: ${deliveryId} evidence ref "${evidence.ref}" is NOT correlated to deliveryId (CF-D04)`);
    }
    d.state = "acknowledged";
    d.transportEvidence = { kind: String(evidence.kind), ref: String(evidence.ref), correlatedTo: evidence.correlatedTo };
    d.ackAt = this.#now();
    d.updatedAt = this.#now();
    this.#persist();
    this.#opts.audit?.({ op: "delivery", detail: `${deliveryId} -> acknowledged (evidence ${evidence.kind}:${evidence.ref} correlated to ${evidence.correlatedTo})` });
    return d;
  }

  /** Any pre-terminal state -> delivery_uncertain (evidence incomplete —
   *  the FROZEN transition helper). delivery_uncertain =>
   *  recovery/intervention, NEVER a blind resend. Idempotent on an
   *  already-uncertain delivery. */
  markUncertain(deliveryId: string): NotificationDelivery {
    const d = this.#require(deliveryId, "markUncertain");
    if (d.state === "delivery_uncertain") return d; // idempotent
    const check = validateNotificationDeliveryTransition({ from: d.state, to: "delivery_uncertain" });
    if (check !== null) throw new OrdisCollaborationRefusalError(`markUncertain: ${check}`);
    d.state = "delivery_uncertain";
    d.updatedAt = this.#now();
    this.#persist();
    this.#opts.audit?.({ op: "delivery", detail: `${deliveryId} -> delivery_uncertain (recovery/intervention; NEVER a blind resend)` });
    return d;
  }

  /** The intervention requirement (EI-8(c) discipline): true exactly when
   *  the delivery is delivery_uncertain. */
  requiresIntervention(deliveryId: string): boolean {
    return this.#require(deliveryId, "requiresIntervention").state === "delivery_uncertain";
  }

  /** Re-send discipline (TS-8 pattern: recovery repeats an idempotent
   *  delivery with the SAME identity, never an ambiguous mutative act):
   *  ONLY a delivery_reserved delivery may (re-)send; event_received must
   *  reserve first; sent/acknowledged refuse (duplicate outbound without
   *  dedup evidence — R-8); delivery_uncertain refuses (blind resend
   *  FORBIDDEN — recovery/intervention instead). */
  canResend(deliveryId: string): { ok: boolean; reason?: string } {
    const d = this.#require(deliveryId, "canResend");
    switch (d.state) {
      case "delivery_reserved":
        return { ok: true };
      case "event_received":
        return { ok: false, reason: "reserve the delivery identity BEFORE any send (delivery_reserved)" };
      case "sent":
      case "acknowledged":
        return { ok: false, reason: "duplicate outbound without dedup evidence is REFUSED (R-8: NO exactly-once claims where the transport offers none)" };
      case "delivery_uncertain":
        return { ok: false, reason: "delivery_uncertain => recovery/intervention (EI-8(c) discipline); NEVER a blind resend" };
    }
  }

  get(deliveryId: string): NotificationDelivery | null {
    this.load();
    return this.#deliveries.get(String(deliveryId)) ?? null;
  }

  /** All deliveries of one subscription, deterministic order: deliveryId. */
  listForSubscription(subscriptionId: string): NotificationDelivery[] {
    this.load();
    const sid = String(subscriptionId);
    return [...this.#deliveries.values()].filter((d) => d.subscriptionId === sid).sort((a, b) => (a.deliveryId < b.deliveryId ? -1 : 1));
  }
}

// ============================================================================
// 4. CollaborationMessageRuntime — messages on the EXISTING event log
// ============================================================================

/** Host-derived party resolution (CF-D03: the runtime RESOLVES and
 *  VERIFIES — formal validity alone is NOT sufficient). */
export interface CollaborationPartyResolution {
  bound: boolean;
  principalId?: string;
}

/** Host-derived mission-scope resolution (CF-D03). */
export interface CollaborationMissionResolution {
  inScope: boolean;
  principalId?: string;
}

/** D-CE-9: the accepted contributions vocabulary (+ unknown). */
export type PredecessorOutcome = "succeeded" | "failed" | "indeterminate" | "pending" | "unknown";

/** The host-derived identity stores the runtime resolves against (S-A's
 *  GovernedAgentBinding / PrincipalContextBinding stores and the mission
 *  registry — wired by the LEAD). An ABSENT port refuses EVERY post
 *  (fail closed): without runtime resolution a collaboration message is
 *  a formally-valid string that authorizes NOTHING. */
export interface OrdisCollaborationIdentityPort {
  resolveParty(party: CollaborationParty): CollaborationPartyResolution | null;
  resolveMission(missionId: string): CollaborationMissionResolution | null;
  /** Canonical effect/journal identity verification (evidenceRefs). */
  verifyEvidenceRef?(ref: string): boolean;
  /** Predecessor outcome for dependency-guarded intents (HANDOFF). */
  predecessorOutcome?(missionId: string): PredecessorOutcome;
}

export interface OrdisCollaborationOptions {
  /** The EXISTING event log — the ONLY message transport (NO independent
   *  message broker; independent_message_broker: FORBIDDEN). */
  eventLog: PresenceEventLog;
  /** Store directory for the bounds store (jsonfile atomic writes). */
  stateDir: string;
  /** CF-D03 runtime resolution port. Absent => every post refuses. */
  identity?: OrdisCollaborationIdentityPort;
  /** Optional pre-built bounds store (shared with the runtime). */
  boundsStore?: CollaborationBoundsStore;
  now?: () => number;
  audit?: (decision: { op: string; detail: string }) => void;
}

export interface CollaborationPostInput {
  intent: CollaborationIntent;
  sender: CollaborationParty;
  recipient: CollaborationParty;
  missionRef: { missionId: string; admissionId?: string };
  /** UNPRIVILEGED DATA even from an internal agent (D-N11/D-03a.1). */
  content: string;
  evidenceRefs?: readonly string[];
  /** Causal ancestry (eventIds). Runtime-stamped depth; over-depth
   *  refuses fail-closed (EI-13/EI-14). */
  causedBy?: readonly string[];
  eventId?: string;
  dedupKey?: string;
  coalescenceKey?: string;
  /** Advance the named collaboration thread's message counter. */
  boundsId?: string;
  /** Canonical progress flag for stagnation detection. */
  progress?: boolean;
}

export interface CollaborationPostResult {
  message: CollaborationMessage;
  event: PresenceEvent;
  /** The event-log dedup gate hit (a redelivery appends NOTHING). */
  duplicate: boolean;
  /** Present when boundsId was given: the advance result. */
  bounds?: { terminated: boolean; reason?: string };
  /** FROZEN false (D-N11): a received response is NEVER an automatic
   *  resume of an interrupted mission. */
  resumed: false;
}

export class CollaborationMessageRuntime {
  #opts: OrdisCollaborationOptions;
  #boundsStore: CollaborationBoundsStore;

  constructor(opts: OrdisCollaborationOptions) {
    if (!opts || !opts.eventLog || typeof (opts.eventLog as any).appendChecked !== "function") {
      throw new OrdisCollaborationRefusalError("CollaborationMessageRuntime requires { eventLog } — the EXISTING event log seam (NO independent message broker)");
    }
    if (!opts || typeof opts.stateDir !== "string" || opts.stateDir.length === 0) {
      throw new OrdisCollaborationRefusalError("CollaborationMessageRuntime requires { stateDir }");
    }
    this.#opts = opts;
    this.#boundsStore = opts.boundsStore ?? new CollaborationBoundsStore({ stateDir: opts.stateDir, ...(opts.now ? { now: opts.now } : {}), ...(opts.audit ? { audit: opts.audit } : {}) });
  }

  get boundsStore(): CollaborationBoundsStore { return this.#boundsStore; }

  #now(): number { return this.#opts.now ? this.#opts.now() : Date.now(); }

  /** Post ONE collaboration message on the EXISTING event log with the
   *  frozen identity/causality discipline and CF-D03 runtime resolution.
   *  Refusals (all fail closed):
   *   - the identity port is absent (formal validity is NOT sufficient);
   *   - an UNBOUND sender/recipient;
   *   - an OUT-OF-SCOPE missionRef;
   *   - evidenceRefs without the verification hook / an unverified ref;
   *   - HANDOFF whose predecessor is indeterminate or unverifiable
   *     (D-CE-9: dependent work REFUSED; legacy leniency NOT adopted);
   *   - a terminated collaboration thread (bounded termination; NO
   *     perpetual dialogue — D-N11);
   *   - over-depth causality (EI-13/EI-14 fail-closed). */
  postMessage(input: CollaborationPostInput): CollaborationPostResult {
    return this.#post(input, false);
  }

  /** D-N11 (frozen): after a runtime interruption, RECEIVING a response
   *  NEVER becomes an automatic resume of the interrupted mission
   *  (automatic_resume: FORBIDDEN). The response is recorded as
   *  UNPRIVILEGED DATA on the event log (postInterruptionReceipt marker);
   *  the result carries resumed:false and the runtime NEVER triggers any
   *  resume — recovery follows the SPEC §2.5 table (S-B admission). */
  receiveAfterInterruption(input: CollaborationPostInput): CollaborationPostResult {
    return this.#post(input, true);
  }

  #post(input: CollaborationPostInput, postInterruptionReceipt: boolean): CollaborationPostResult {
    if (!isObj(input)) throw new OrdisCollaborationRefusalError("postMessage input must be an object");
    const identity = this.#opts.identity;
    if (!identity) {
      throw new OrdisCollaborationRefusalError("CF-D03: the runtime identity port is REQUIRED — sender/recipient/causality/evidenceRefs are RESOLVED and VERIFIED against the host-derived identity stores; formal validity alone is NOT sufficient (fail closed)");
    }
    // 1. Structural validation (the FROZEN pure validator — one rule).
    const message: CollaborationMessage = {
      schemaVersion: "collaboration-message-v1",
      eventId: input.eventId !== undefined ? nonEmpty(input.eventId, "eventId") : "collab-" + randomId(),
      intent: input.intent,
      sender: input.sender,
      recipient: input.recipient,
      missionRef: {
        missionId: nonEmpty(input.missionRef?.missionId, "missionRef.missionId"),
        ...(input.missionRef?.admissionId !== undefined ? { admissionId: nonEmpty(input.missionRef.admissionId, "missionRef.admissionId") } : {}),
      },
      ...(input.evidenceRefs !== undefined
        ? { evidenceRefs: input.evidenceRefs.map((r) => nonEmpty(r, "evidenceRefs[]")) }
        : {}),
      content: typeof input.content === "string" ? input.content : (() => { throw new OrdisCollaborationRefusalError("collab: content must be a string (UNPRIVILEGED data)"); })(),
      createdAt: this.#now(),
    };
    const structural = validateCollaborationMessage(message);
    if (structural !== null) throw new OrdisCollaborationRefusalError(structural);

    // 2. CF-D03 runtime RESOLUTION + VERIFICATION (host-derived stores).
    const senderRes = identity.resolveParty(message.sender);
    if (!senderRes || senderRes.bound !== true || !senderRes.principalId) {
      throw new OrdisCollaborationRefusalError(`CF-D03: sender ${JSON.stringify(message.sender)} is NOT bound in the host-derived identity store — refuse`);
    }
    const recipientRes = identity.resolveParty(message.recipient);
    if (!recipientRes || recipientRes.bound !== true || !recipientRes.principalId) {
      throw new OrdisCollaborationRefusalError(`CF-D03: recipient ${JSON.stringify(message.recipient)} is NOT bound in the host-derived identity store — refuse`);
    }
    const missionRes = identity.resolveMission(message.missionRef.missionId);
    if (!missionRes || missionRes.inScope !== true) {
      throw new OrdisCollaborationRefusalError(`CF-D03: missionRef ${message.missionRef.missionId} is OUT OF SCOPE for the bound parties — refuse`);
    }
    if (message.evidenceRefs !== undefined && message.evidenceRefs.length > 0) {
      if (typeof identity.verifyEvidenceRef !== "function") {
        throw new OrdisCollaborationRefusalError("CF-D03: evidenceRefs require the runtime verification hook — an unverified evidence reference refuses");
      }
      for (const ref of message.evidenceRefs) {
        if (identity.verifyEvidenceRef(ref) !== true) {
          throw new OrdisCollaborationRefusalError(`CF-D03: evidenceRef "${ref}" could NOT be verified against the canonical effect/journal identities — refuse`);
        }
      }
    }

    // 3. D-CE-9 dependency guard: a HANDOFF whose predecessor is
    //    INDETERMINATE (or unverifiable) REFUSES — the legacy #depsMet
    //    leniency (D-S05) is NOT adopted; the state is surfaced
    //    faithfully, never smoothed.
    if (message.intent === "HANDOFF") {
      if (typeof identity.predecessorOutcome !== "function") {
        throw new OrdisCollaborationRefusalError("D-CE-9: HANDOFF requires the predecessor-outcome port — an unverifiable predecessor REFUSES (fail closed)");
      }
      const outcome = identity.predecessorOutcome(message.missionRef.missionId);
      if (outcome === "indeterminate") {
        throw new OrdisCollaborationRefusalError(`D-CE-9: predecessor INDETERMINATE for mission ${message.missionRef.missionId} => dependent work REFUSED (legacy leniency NOT adopted)`);
      }
      if (outcome === "unknown") {
        throw new OrdisCollaborationRefusalError(`D-CE-9: predecessor outcome for mission ${message.missionRef.missionId} is unverifiable (unknown) => dependent work REFUSED (fail closed)`);
      }
      // succeeded / failed / pending are surfaced faithfully through the
      // payload (never smoothed; synthetic_success_evidence: FORBIDDEN).
    }

    // 4. Collaboration bounds (CF-D03): advance BEFORE appending — a
    //    terminated thread refuses (bounded termination; NO perpetual
    //    dialogue — D-N11).
    let boundsResult: { terminated: boolean; reason?: string } | undefined;
    if (input.boundsId !== undefined) {
      const bid = nonEmpty(input.boundsId, "boundsId");
      const advanced = this.#boundsStore.advance(bid, { message: true, progress: input.progress === true });
      boundsResult = { terminated: advanced.terminated, ...(advanced.reason !== undefined ? { reason: advanced.reason } : {}) };
    }

    // 5. Event-log append through the FROZEN identity/causality discipline
    //    (EI-12 identities; EI-13/EI-14 causality — depth cap fail-closed;
    //    the log's dedup gate makes a redelivery idempotent).
    const dedupKey = input.dedupKey !== undefined ? nonEmpty(input.dedupKey, "dedupKey") : "collab-msg:" + message.eventId;
    const coalescenceKey = input.coalescenceKey !== undefined
      ? nonEmpty(input.coalescenceKey, "coalescenceKey")
      : `collab:${message.missionRef.missionId}:${message.intent}:${message.sender.id}>${message.recipient.id}`;
    const identities = derivePresenceEventIdentities({ eventId: message.eventId, dedupKey, coalescenceKey });
    const causedBy = Array.isArray(input.causedBy) ? input.causedBy.map((c) => nonEmpty(c, "causedBy[]")) : [];
    const causality = stampPresenceEventCausality({ causedBy, oiGenerated: true });
    if (causality.rejected) {
      throw new OrdisCollaborationRefusalError(`causality depth ${causality.causedBy.length} exceeds the cap (fail closed — the event is dropped, never truncated; EI-13/EI-14)`);
    }
    const appended = this.#opts.eventLog.appendChecked({
      kind: ORDIS_COLLABORATION_EVENT_KIND,
      // Internal agent/assistant producers are INTERNAL (never privileged —
      // EI-11); the origin is derived by the frozen helper from the
      // runtime service identity, never from caller text.
      source: { kind: "attention", serviceId: message.sender.id },
      eventId: identities.eventId,
      dedupKey: identities.dedupKey,
      coalescenceKey: identities.coalescenceKey,
      payload: {
        collaboration: message,
        // D-N11/D-03a.1: the content is UNPRIVILEGED DATA — a DIRECTIVE is
        // NOT a grant; a REVIEW never auto-authorizes a new effect; an
        // agent ACCEPTANCE never substitutes a B-003 verification.
        untrusted: true,
        ...(postInterruptionReceipt ? { postInterruptionReceipt: true, automaticResume: false } : {}),
      },
      causedBy: causality.causedBy,
      oiGenerated: true,
      governed: true,
      missionRefs: [message.missionRef.missionId],
    });
    this.#opts.audit?.({ op: "collaboration", detail: `${appended.duplicate ? "deduped" : "posted"} ${message.intent} ${message.sender.id}>${message.recipient.id} on mission ${message.missionRef.missionId} as event ${appended.event.eventId}${boundsResult?.terminated ? " (bounds TERMINATED: " + String(boundsResult.reason) + ")" : ""}` });
    return {
      message,
      event: appended.event,
      duplicate: appended.duplicate,
      ...(boundsResult !== undefined ? { bounds: boundsResult } : {}),
      resumed: false, // D-N11 frozen
    };
  }

  /** The collaboration thread bounds store. */
  getBoundsStore(): CollaborationBoundsStore { return this.#boundsStore; }
}
