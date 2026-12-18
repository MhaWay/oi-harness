// SPEC-D001 — Persistent Main Brain (Tranche D / D-001) — S-C
// (Collaboration & Presence). NEW file; S-C owns it. Never modifies
// lead-owned files (ordis-contracts.ts, presence-contracts.ts,
// presence-event-log.ts, gateway.ts, ordis-integration.ts) and NEVER
// git commits.
//
// REWORK (REV-D-001-04 = TARGETED_INTEGRATION_REWORK_REQUIRED; lead
// assignments D-W05 + D-W06, both P0):
//   D-W05 (message persistence is NOT cognitive coordination):
//     1. SENDER IDENTITY: the runtime REJECTS any sender whose claimed
//        (kind,id) does NOT ECHO the host-derived identity record
//        returned by the resolution port (fail closed). A payload
//        sender authorizes NOTHING.
//     2. ASSISTANT RESOLUTION: an assistant party is verified against
//        the PERSISTENT identity record (resolveAssistantIdentity —
//        assistantId match), not merely "identity status ok".
//     3. MISSION SCOPE: resolveMissionScope verifies the BOTH-PARTIES
//        relationship (the mission belongs to the sender's principal AND
//        is in the recipient's scope), not admission existence.
//     4. EVIDENCE REFS: verifyEvidenceRefInScope verifies
//        COLLABORATION-SCOPE OWNERSHIP (a ref "journal:<missionId>"
//        verifies the missionId is in scope for THIS collaboration),
//        not merely that a fold knows it.
//     5. BOUNDS: boundsId is MANDATORY for every posted message (the
//        LEAD RULING: no explicit non-budgeted class exists — every
//        collaboration message is collaboration-attributable cognitive
//        activity and is accounted per D-N13; an omission would reopen
//        the accounting hole). Omission REFUSES.
//     6. STAGNATION: progress is derived from DURABLE state through the
//        observeCollaborationProgress port; the caller flag is
//        STRUCTURALLY IGNORED — caller progress alone can NEVER
//        clear/extend bounds. A missing hook credits NO progress
//        (stagnation accumulates => bounded termination).
//     7. DELIVERY LINK: the CollaborationDeliveryPort hook exposes the
//        persisted message into the recipient's GOVERNED cognitive
//        context (the lead's gateway wiring integrates effective
//        delivery); the runtime records the observation faithfully —
//        a failed delivery is NEVER smoothed into success.
//   D-W06 (notifications lack authoritative integration):
//     1. TERMINAL-EVENT DERIVATION: MissionSubscriptionStore
//        .evaluateTrigger derives the trigger from the REAL journal
//        through the MissionJournalObserver port (caller assertion is
//        FORBIDDEN; absent/unobservable fails closed).
//     2. ACKNOWLEDGE PROVENANCE: NotificationDeliveryStore.acknowledge
//        requires the TransportObservationPort — an ACTUAL transport
//        observation whose evidence EXACTLY MATCHES the claimed
//        evidence. Internal coherence (a correlated string) is NOT
//        authoritative provenance: fabricated evidence lacking a real
//        transport observation REFUSES (same principle as the Tranche C
//        verified-effects registry).
//     3. SUBSCRIPTION PRINCIPAL: deliveryGate requires the
//        CurrentAuthorityVerifier port (host-derived, over the
//        subscription's bound principal + scope); a caller-supplied
//        authority boolean authorizes NOTHING.
//     4. OBSERVABLE ADAPTER: the TransportObservationPort is the hook
//        the lead wires over the EXISTING INTERNAL WebUI/API transport
//        (GPT: Telegram/WhatsApp/external adapters NOT required for
//        Tranche D; D-06a).
//
// PRIOR CONTENT (unchanged guarantees): CollaborationMessage on the
// EXISTING event log (NO independent broker; frozen identity/causality
// discipline; 11-intent vocabulary; content is UNPRIVILEGED DATA — a
// DIRECTIVE is NOT a grant, a REVIEW never auto-authorizes, an agent
// ACCEPTANCE never substitutes a B-003 verification); CollaborationBounds
// (CF-D03 persisted monotonic counters via the FROZEN
// advanceCollaborationCounters); MissionSubscription/NotificationDelivery
// (CF-D04); D-N11 post-interruption rule; D-CE-9 dependency guard.
//
// Opt-in gated (A-3 / D-N06): nothing here is wired unless the LEAD
// constructs these classes behind the Tranche D opt-in.
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO
// constructor parameter properties.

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
// 2. MissionSubscriptionStore — CF-D04 (revocation TERMINAL) + D-W06
// ============================================================================

/** triggerStates reuse the WAKE/OBJECTIVE vocabulary (EI-7 lifecycle
 *  states + PO-7 lifecycle states). An unknown trigger refuses. */
export const SUBSCRIPTION_TRIGGER_VOCABULARY: readonly string[] = [
  "event_persisted", "wake_reserved", "evaluation_result", "decision_committed",
  "launch_reserved", "b003_execution", "outcome_recorded",
  "active", "suspended", "blocked", "completed", "cancelled",
];

/** D-W06.1: the REAL journal observation port (the EXISTING Tranche B
 *  journal fold — wired by the lead; NEVER caller assertion). */
export interface MissionJournalObserver {
  /** The authoritative journal state of a mission, BY VALUE. null => NOT
   *  observed (absent/unreadable/unknown all fail closed the same way:
   *  no trigger). */
  missionState(missionId: string): string | null;
}

/** Frozen pure derivation: is an observed journal state TERMINAL? (The
 *  journal's terminal vocabulary; anything else is NOT terminal.) */
export function isTerminalJournalState(state: string): boolean {
  return /closed|deadline_elapsed|cancelled|completed|error|failed/i.test(String(state));
}

/** Frozen pure derivation: the trigger states a TERMINAL journal
 *  observation satisfies. A cancelled mission satisfies the cancelled
 *  trigger too; any other terminal state satisfies outcome_recorded +
 *  completed. A NON-terminal state satisfies NOTHING (fail closed). */
export function journalTriggersForState(state: string): readonly string[] {
  if (!isTerminalJournalState(state)) return [];
  return /cancel/i.test(String(state))
    ? ["outcome_recorded", "completed", "cancelled"]
    : ["outcome_recorded", "completed"];
}

/** D-W06.3: the host-derived CURRENT-authority verifier (the lead wires
 *  it over the EXISTING authority stack; a caller-supplied boolean
 *  authorizes NOTHING). */
export interface CurrentAuthorityVerifier {
  verifyCurrentAuthority(principalId: string, scope: { objectiveId?: string; missionId?: string }): boolean;
}

interface SubscriptionStoreFile {
  version: number;
  savedAt: number;
  subscriptions: MissionSubscription[];
}

/** E-BC02: the ADDITIVE durable destination binding of ONE subscription
 *  (a SEPARATE store file — the FROZEN MissionSubscription contract
 *  shape is NEVER altered). The binding is IMMUTABLE: created ONCE
 *  (explicit destination verified at creation, or the UNAMBIGUOUS
 *  creation-time host resolution) and NEVER re-pointed afterwards. */
export interface MissionSubscriptionDestinationBinding {
  schemaVersion: "mission-subscription-destination-v1";
  subscriptionId: string;
  principalId: string;
  destinationRef: string;
  boundAt: number;
  /** "explicit" = the authenticated caller authorized this exact
   *  destination (host-verified at creation); "host-resolved-at-creation"
   *  = the host resolved the subscription's channel destination ONCE at
   *  creation (UNAMBIGUOUS candidates only). */
  source: "explicit" | "host-resolved-at-creation";
}

interface SubscriptionDestinationFile {
  version: number;
  savedAt: number;
  bindings: MissionSubscriptionDestinationBinding[];
}

function validateMissionSubscriptionDestinationBinding(b: MissionSubscriptionDestinationBinding): string | null {
  if (!b || typeof b !== "object") return "destination binding: record required";
  if (b.schemaVersion !== "mission-subscription-destination-v1") return "destination binding: bad schemaVersion";
  if (!b.subscriptionId) return "destination binding: subscriptionId required";
  if (!b.principalId) return "destination binding: principalId required";
  if (typeof b.destinationRef !== "string" || b.destinationRef.length === 0) return "destination binding: destinationRef required";
  if (!Number.isFinite(b.boundAt)) return "destination binding: boundAt must be finite";
  if (b.source !== "explicit" && b.source !== "host-resolved-at-creation") return "destination binding: bad source";
  return null;
}

export interface MissionSubscriptionStoreOptions {
  stateDir: string;
  now?: () => number;
  audit?: (decision: { op: string; detail: string }) => void;
  /** D-W06.1: the REAL journal observer (trigger derivation). */
  journalObserver?: MissionJournalObserver;
  /** D-W06.3: the host-derived current-authority verifier (delivery gate). */
  authorityVerifier?: CurrentAuthorityVerifier;
  /** E-BC02: the HOST destination verifier for an EXPLICIT subscription
   *  destination (the ADDITIVE durable binding): the host confirms the
   *  destination BELONGS to the subscribing principal (verified channel
   *  binding + registered conversation). An explicit destination with an
   *  ABSENT verifier REFUSES (fail closed — E-BC02). */
  destinationVerifier?: (input: { principalId: string; destinationRef: string }) => boolean;
}

export interface SubscribeInput {
  subscriptionId?: string;
  /** Host-derived (the AU-4..AU-6 discipline: NEVER a caller-supplied
   *  string at the gateway boundary — the LEAD wires it from AuthCtx). */
  principalId: string;
  scope: { objectiveId?: string; missionId?: string };
  triggerStates: readonly string[];
  /** E-BC02 (ADDITIVE): the EXPLICITLY AUTHORIZED destination of this
   *  subscription ("telegram:<adapterInstanceId>:<conversationId>").
   *  Verified at CREATION by the host destinationVerifier (the
   *  destination MUST belong to the subscribing principal) and persisted
   *  as an IMMUTABLE additive binding (the frozen MissionSubscription
   *  contract shape is PRESERVED — the binding is a SEPARATE durable
   *  record). E-BC02-R: this is the ONLY channel-destination
   *  authorization — the creation-time channel auto-binding is REMOVED
   *  (the absence of ambiguity is NOT an explicit authorization); a
   *  subscription WITHOUT an explicit destination is a GOVERNED SESSION
   *  and NEVER migrates to a channel connected later (E-N05). */
  destination?: string;
}

export interface TriggerEvaluation {
  triggered: boolean;
  /** The observed journal state (null when not observed). */
  observedState: string | null;
  /** D-FCL-04 (additive): the subscription trigger states satisfied by
   *  the observed terminal journal state (DERIVED from the REAL fold —
   *  the outcome-notification composition consults them for the
   *  delivery-gate vocabulary check; a caller-asserted state authorizes
   *  NOTHING). */
  satisfiedTriggers?: string[];
  reason?: string;
}

export class MissionSubscriptionStore {
  #stateDir: string;
  #storeFile: string;
  #opts: MissionSubscriptionStoreOptions;
  #subscriptions = new Map<string, MissionSubscription>();
  /** E-BC02: the ADDITIVE destination bindings (a separate durable
   *  record — the frozen MissionSubscription contract shape is
   *  PRESERVED; the bindings live in a SIBLING store file). */
  #destinationBindings = new Map<string, MissionSubscriptionDestinationBinding>();
  #destinationFile = "";
  #loaded = false;

  constructor(opts: MissionSubscriptionStoreOptions) {
    if (!opts || typeof opts.stateDir !== "string" || opts.stateDir.length === 0) {
      throw new OrdisCollaborationStoreError("MissionSubscriptionStore requires { stateDir }");
    }
    this.#stateDir = opts.stateDir;
    this.#storeFile = path.join(this.#stateDir, "ordis-mission-subscriptions.json");
    this.#destinationFile = path.join(this.#stateDir, "ordis-mission-subscription-destinations.json");
    this.#opts = opts;
    fs.mkdirSync(this.#stateDir, { recursive: true, mode: 0o700 });
  }

  get storeFile(): string { return this.#storeFile; }

  /** E-BC02: the ADDITIVE destination-binding store file (a sibling of
   *  the subscription store — the frozen subscription record is NEVER
   *  altered). */
  get destinationStoreFile(): string { return this.#destinationFile; }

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
    // E-BC02: the ADDITIVE destination bindings load from the SIBLING
    // file (an ABSENT file => NO bindings => the subscriptions keep the
    // default governed-session destination; a CORRUPT file FAILS CLOSED).
    if (fs.existsSync(this.#destinationFile)) {
      let draw: unknown;
      try {
        draw = JSON.parse(fs.readFileSync(this.#destinationFile, "utf8"));
      } catch (err) {
        throw new OrdisCollaborationCorruptionError(`subscription destination bindings unreadable (fail closed): ${String(err)}`);
      }
      if (!isObj(draw) || draw.version !== ORDIS_C_STORE_VERSION || !Array.isArray(draw.bindings)) {
        throw new OrdisCollaborationCorruptionError("subscription destination bindings have an unsupported shape (fail closed)");
      }
      for (const b of draw.bindings as unknown[]) {
        const err = validateMissionSubscriptionDestinationBinding(b as MissionSubscriptionDestinationBinding);
        if (err) throw new OrdisCollaborationCorruptionError(`subscription destination binding invalid (fail closed): ${err}`);
        const rec = b as MissionSubscriptionDestinationBinding;
        this.#destinationBindings.set(rec.subscriptionId, rec);
      }
    }
  }

  #persist(): void {
    // E-BC02: the ADDITIVE destination bindings persist in the SIBLING
    // file FIRST (the frozen subscription record is UNCHANGED): an
    // interrupted window leaves a binding WITHOUT a subscription (SAFE
    // — NO delivery) rather than a subscription WITHOUT its authorized
    // destination (the channel path then REFUSES — fail closed).
    const destFile: SubscriptionDestinationFile = {
      version: ORDIS_C_STORE_VERSION,
      savedAt: this.#now(),
      bindings: [...this.#destinationBindings.values()],
    };
    atomicWrite(this.#destinationFile, JSON.stringify(destFile, null, 2), 0o600);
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
    // E-BC02: an EXPLICIT destination is verified at CREATION by the
    // HOST verifier (the destination MUST belong to the subscribing
    // principal — a cross-principal or unregistered destination REFUSES;
    // an ABSENT verifier with an explicit destination also REFUSES —
    // fail closed). The binding is ADDITIVE: the frozen
    // MissionSubscription contract shape is PRESERVED.
    let explicitDestination = "";
    if (input.destination !== undefined) {
      explicitDestination = nonEmpty(input.destination, "destination");
      const verifier = this.#opts.destinationVerifier;
      if (typeof verifier !== "function") {
        throw new OrdisCollaborationRefusalError("subscribe: an explicit destination REQUIRES the host destination verifier — REFUSED (fail closed; E-BC02)");
      }
      let verified = false;
      try { verified = verifier({ principalId, destinationRef: explicitDestination }) === true; } catch { verified = false; }
      if (!verified) {
        throw new OrdisCollaborationRefusalError(`subscribe: the destination "${explicitDestination}" is NOT verified for principal ${principalId} — REFUSED (fail closed; E-BC02: NO cross-principal/unregistered destination)`);
      }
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
    if (explicitDestination) {
      this.#destinationBindings.set(subscriptionId, {
        schemaVersion: "mission-subscription-destination-v1",
        subscriptionId,
        principalId,
        destinationRef: explicitDestination,
        boundAt: now,
        source: "explicit",
      });
    }
    this.#persist();
    this.#opts.audit?.({ op: "subscription", detail: `created ${subscriptionId} for principal ${principalId} (scope ${JSON.stringify(sub.scope)}${explicitDestination ? ` (AUTHORIZED destination ${explicitDestination} — E-BC02)` : ""})` });
    return sub;
  }

  /** E-BC02: the IMMUTABLE destination binding of a subscription. The
   *  binding is created ONCE (the explicit destination verified at
   *  creation — E-BC02-R: the ONLY authorization; the legacy component-
   *  surface fallback resolution keeps its shape) and is NEVER
   *  re-pointed: an identical re-bind is idempotent; a CONFLICTING
   *  re-bind FAILS CLOSED. The principal MUST match the subscription's
   *  principal (a cross-principal binding REFUSES). */
  bindDestination(subscriptionId: string, input: { principalId: string; destinationRef: string; source: "explicit" | "host-resolved-at-creation" }): MissionSubscriptionDestinationBinding {
    this.load();
    const s = this.#require(subscriptionId, "bindDestination");
    const principalId = nonEmpty(input.principalId, "principalId");
    if (principalId !== s.principalId) {
      throw new OrdisCollaborationRefusalError(`bindDestination: the binding principal "${principalId}" does NOT match the subscription principal — REFUSED (fail closed; E-BC02)`);
    }
    const destinationRef = nonEmpty(input.destinationRef, "destinationRef");
    if (input.source !== "explicit" && input.source !== "host-resolved-at-creation") {
      throw new OrdisCollaborationRefusalError(`bindDestination: bad source "${String(input.source)}" — REFUSED (fail closed)`);
    }
    const existing = this.#destinationBindings.get(subscriptionId);
    if (existing) {
      if (existing.destinationRef === destinationRef && existing.principalId === principalId) return existing; // idempotent
      throw new OrdisCollaborationRefusalError(`bindDestination: subscription ${subscriptionId} ALREADY carries the authorized destination "${existing.destinationRef}" — the binding is IMMUTABLE (E-BC02: NO destination migration); a conflicting re-bind REFUSES (fail closed)`);
    }
    const binding: MissionSubscriptionDestinationBinding = {
      schemaVersion: "mission-subscription-destination-v1",
      subscriptionId,
      principalId,
      destinationRef,
      boundAt: this.#now(),
      source: input.source,
    };
    this.#destinationBindings.set(subscriptionId, binding);
    this.#persist();
    this.#opts.audit?.({ op: "subscription", detail: `bound the AUTHORIZED destination ${destinationRef} for subscription ${subscriptionId} (source ${input.source} — E-BC02)` });
    return binding;
  }

  /** E-BC02: the subscription's OWN authorized destination (looked up by
   *  subscriptionId — the terminal-notification resolver NEVER falls
   *  back to "the first registered conversation of the principal"). */
  destinationFor(subscriptionId: string): MissionSubscriptionDestinationBinding | null {
    this.load();
    return this.#destinationBindings.get(String(subscriptionId)) ?? null;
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

  /** D-W06.1: the TERMINAL-EVENT DERIVATION connects to the REAL journal.
   *  The trigger is evaluated ONLY through the MissionJournalObserver port
   *  (the EXISTING Tranche B fold); a caller-asserted trigger state
   *  authorizes NOTHING. Fail closed: no observer / unobserved mission /
   *  non-terminal state / trigger outside the subscription vocabulary =>
   *  NOT triggered (never smoothed). */
  evaluateTrigger(subscriptionId: string, input: { missionId: string }): TriggerEvaluation {
    const s = this.#require(subscriptionId, "evaluateTrigger");
    const missionId = nonEmpty(input.missionId, "missionId");
    if (s.state !== "active") {
      return { triggered: false, observedState: null, reason: `subscription is ${s.state} — only an ACTIVE subscription evaluates triggers` };
    }
    if (s.scope.missionId !== undefined && s.scope.missionId !== missionId) {
      return { triggered: false, observedState: null, reason: "missionId does not match the subscription scope" };
    }
    if (!this.#opts.journalObserver || typeof this.#opts.journalObserver.missionState !== "function") {
      return { triggered: false, observedState: null, reason: "D-W06.1: the REAL journal observer is REQUIRED — trigger derivation from caller assertion is FORBIDDEN (fail closed)" };
    }
    let observed: string | null;
    try {
      observed = this.#opts.journalObserver.missionState(missionId);
    } catch (err) {
      return { triggered: false, observedState: null, reason: `journal observation failed (${String(err)}) — fail closed` };
    }
    if (observed === null || observed === undefined || observed === "") {
      return { triggered: false, observedState: null, reason: "mission NOT observed in the journal (UNKNOWN_NOT_ABSENT fails closed)" };
    }
    if (!isTerminalJournalState(observed)) {
      return { triggered: false, observedState: observed, reason: `the observed journal state "${observed}" is NOT terminal` };
    }
    const mapped = journalTriggersForState(observed);
    const satisfied = s.triggerStates.filter((t) => mapped.includes(t));
    if (satisfied.length === 0) {
      return { triggered: false, observedState: observed, reason: `the observed terminal state "${observed}" does not satisfy this subscription's triggerStates` };
    }
    this.#opts.audit?.({ op: "subscription", detail: `${subscriptionId} triggered by the REAL journal observation "${observed}" (satisfied: ${satisfied.join(",")})` });
    return { triggered: true, observedState: observed, satisfiedTriggers: satisfied };
  }

  /** The PRE-DELIVERY gate (D-05c: the CURRENT authority is re-verified
   *  before EVERY delivery; D-W06.3: the verification is HOST-DERIVED
   *  through the CurrentAuthorityVerifier port over the subscription's
   *  BOUND principal + scope — a caller-supplied boolean authorizes
   *  NOTHING). A revoked subscription NEVER delivers; a delivered
   *  subscription never re-delivers. */
  deliveryGate(subscriptionId: string, input: { triggerState: string }): { ok: boolean; reason?: string } {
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
    if (!this.#opts.authorityVerifier || typeof this.#opts.authorityVerifier.verifyCurrentAuthority !== "function") {
      return { ok: false, reason: "D-W06.3: the host-derived CURRENT-authority verifier is REQUIRED — a caller-supplied authority boolean authorizes NOTHING (fail closed)" };
    }
    let verified = false;
    try {
      verified = this.#opts.authorityVerifier.verifyCurrentAuthority(s.principalId, s.scope) === true;
    } catch (err) {
      return { ok: false, reason: `CURRENT-authority verification failed (${String(err)}) — delivery refused (fail closed)` };
    }
    if (!verified) {
      return { ok: false, reason: "CURRENT-authority re-verification FAILED — delivery refused (D-05c: re-verified before EVERY delivery)" };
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
// 3. NotificationDeliveryStore — CF-D04 correlation + D-W06 provenance
// ============================================================================

/** D-W06.2/D-W06.4: the ACTUAL transport observation. The lead wires the
 *  port over the EXISTING INTERNAL WebUI/API transport (GPT: external
 *  adapters are NOT required for Tranche D — D-06a). */
export interface TransportObservation {
  observed: boolean;
  evidence?: NonNullable<NotificationDelivery["transportEvidence"]>;
  reason?: string;
}

export interface TransportObservationPort {
  /** Observe the ACTUAL transport for the delivery. The runtime requires
   *  an observed:true transport whose evidence EXACTLY MATCHES the
   *  claimed evidence — internal coherence (a correlated string) is NOT
   *  authoritative provenance (the Tranche C verified-effects principle:
   *  the SAME record can be formally coherent and still lack
   *  provenance). */
  observe(delivery: NotificationDelivery): TransportObservation;
}

interface DeliveryStoreFile {
  version: number;
  savedAt: number;
  deliveries: NotificationDelivery[];
}

export interface NotificationDeliveryStoreOptions {
  stateDir: string;
  now?: () => number;
  audit?: (decision: { op: string; detail: string }) => void;
  /** D-W06.2: the authoritative transport observation port (the EXISTING
   *  internal WebUI/API transport, wired by the lead). */
  transportObserver?: TransportObservationPort;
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

  /** delivery_reserved -> sent (the FROZEN transition helper). The SEND
   *  itself is performed by the lead-wired observable transport; the
   *  OUTCOME (acknowledged) requires the transport observation below. */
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

  /** sent -> acknowledged. D-W06.2: acknowledged REQUIRES AUTHORITATIVE
   *  PROVENANCE — the TransportObservationPort must observe the ACTUAL
   *  transport (the existing internal WebUI/API transport), and the
   *  observed evidence must EXACTLY MATCH the claimed evidence. Internal
   *  coherence (a correlated string) is NOT sufficient: fabricated
   *  evidence lacking a real transport observation REFUSES (fail closed).
   *  The frozen validator correlation (sourceEventId|deliveryId) + the
   *  correlation MATCH still apply (one rule each). */
  acknowledge(deliveryId: string, claimedEvidence: TransportEvidenceInput): NotificationDelivery {
    const d = this.#require(deliveryId, "acknowledge");
    if (!isObj(claimedEvidence) || !claimedEvidence.kind || !claimedEvidence.ref || !claimedEvidence.correlatedTo) {
      throw new OrdisCollaborationRefusalError(`acknowledge: ${deliveryId} requires transport evidence { kind, ref, correlatedTo } (a string alone is NOT sufficient — CF-D04)`);
    }
    if (d.state === "acknowledged") {
      const same = d.transportEvidence?.kind === claimedEvidence.kind
        && d.transportEvidence?.ref === claimedEvidence.ref
        && d.transportEvidence?.correlatedTo === claimedEvidence.correlatedTo;
      if (same) return d; // idempotent adoption
      throw new OrdisCollaborationRefusalError(`acknowledge: ${deliveryId} is already acknowledged with DIFFERENT evidence — conflicting acknowledgements fail closed`);
    }
    const check = validateNotificationDeliveryTransition({ from: d.state, to: "acknowledged", evidence: claimedEvidence });
    if (check !== null) throw new OrdisCollaborationRefusalError(`acknowledge: ${check}`);
    // CF-D04 correlation MATCH: the evidence ref MUST BE the correlated
    // identity itself (sourceEventId or deliveryId) — an uncorrelated
    // string refuses.
    if (claimedEvidence.correlatedTo === "sourceEventId" && claimedEvidence.ref !== d.sourceEventId) {
      throw new OrdisCollaborationRefusalError(`acknowledge: ${deliveryId} evidence ref "${claimedEvidence.ref}" is NOT correlated to sourceEventId "${d.sourceEventId}" (CF-D04)`);
    }
    if (claimedEvidence.correlatedTo === "deliveryId" && claimedEvidence.ref !== d.deliveryId) {
      throw new OrdisCollaborationRefusalError(`acknowledge: ${deliveryId} evidence ref "${claimedEvidence.ref}" is NOT correlated to deliveryId (CF-D04)`);
    }
    // D-W06.2: AUTHORITATIVE PROVENANCE — the ACTUAL transport must be
    // observed (a caller-asserted evidence structure is NEVER sufficient).
    if (!this.#opts.transportObserver || typeof this.#opts.transportObserver.observe !== "function") {
      throw new OrdisCollaborationRefusalError(`acknowledge: ${deliveryId} requires the authoritative transport observation port (D-W06.2) — internal coherence alone is NOT authoritative provenance (fail closed)`);
    }
    let obs: TransportObservation;
    try {
      obs = this.#opts.transportObserver.observe(d);
    } catch (err) {
      throw new OrdisCollaborationRefusalError(`acknowledge: ${deliveryId} transport observation failed (${String(err)}) — fail closed`);
    }
    if (!isObj(obs) || obs.observed !== true) {
      throw new OrdisCollaborationRefusalError(`acknowledge: ${deliveryId} — the ACTUAL transport did NOT confirm the delivery${isObj(obs) && obs.reason ? ": " + String(obs.reason) : ""} (D-W06.2; fail closed)`);
    }
    if (!isObj(obs.evidence)
      || obs.evidence.kind !== claimedEvidence.kind
      || obs.evidence.ref !== claimedEvidence.ref
      || obs.evidence.correlatedTo !== claimedEvidence.correlatedTo) {
      throw new OrdisCollaborationRefusalError(`acknowledge: ${deliveryId} — the claimed evidence does NOT MATCH the observed transport evidence (D-W06.2: internal coherence alone is NOT authoritative provenance; fail closed)`);
    }
    d.state = "acknowledged";
    d.transportEvidence = { kind: String(obs.evidence.kind), ref: String(obs.evidence.ref), correlatedTo: obs.evidence.correlatedTo };
    d.ackAt = this.#now();
    d.updatedAt = this.#now();
    this.#persist();
    this.#opts.audit?.({ op: "delivery", detail: `${deliveryId} -> acknowledged (transport-observed evidence ${obs.evidence.kind}:${obs.evidence.ref} correlated to ${obs.evidence.correlatedTo})` });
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

  /** All deliveries, deterministic order: deliveryId (D-FCL-04: the
   *  startup crash-window recovery sweep needs the FULL view — additive,
   *  read-only; the store shape is UNCHANGED). */
  listAll(): NotificationDelivery[] {
    this.load();
    return [...this.#deliveries.values()].sort((a, b) => (a.deliveryId < b.deliveryId ? -1 : 1));
  }
}

// ============================================================================
// 4. CollaborationMessageRuntime — messages on the EXISTING event log
//    (D-W05 hardened identity/scope/progress/delivery)
// ============================================================================

/** D-W05.1/2: the FULL host-derived party record. The runtime requires
 *  the returned record to ECHO the claimed party (kind + id) and to
 *  carry a non-empty host-derived principalId. */
export interface ResolvedCollaborationParty {
  bound: boolean;
  kind?: "assistant" | "agent";
  id?: string;
  principalId?: string;
}

/** D-W05.3/4: the collaboration scope context (mission + BOTH resolved
 *  parties). */
export interface CollaborationScopeContext {
  missionId: string;
  sender: ResolvedCollaborationParty;
  recipient: ResolvedCollaborationParty;
}

/** D-W05.6: the DURABLE progress observation. */
export interface CollaborationProgressObservation {
  progress: boolean;
  evidence?: string;
}

/** D-W05.7: the delivery observation recorded for a persisted message. */
export interface CollaborationDeliveryObservation {
  delivered: boolean;
  evidenceRef?: string;
  reason?: string;
}

/** D-W05.7: the delivery hook the LEAD's gateway wiring integrates —
 *  effective delivery of the persisted message into the recipient's
 *  GOVERNED cognitive context (the relevant chat/session surface). */
export interface CollaborationDeliveryPort {
  deliver(req: {
    message: CollaborationMessage;
    event: PresenceEvent;
    recipient: ResolvedCollaborationParty;
    postInterruptionReceipt: boolean;
  }): CollaborationDeliveryObservation;
}

/** D-W05: the host-derived identity stores the runtime resolves against.
 *  EVERY method is required at its point of use; a missing method FAILS
 *  CLOSED (an old/v1 port object without the v2 methods refuses — never
 *  falls back to a lax path). */
export interface OrdisCollaborationIdentityPort {
  /** D-W05.1: the FULL host-derived party record (the runtime requires the
   *  kind+id ECHO + a non-empty principalId). */
  resolveParty(party: CollaborationParty): ResolvedCollaborationParty | null;
  /** D-W05.2: the assistant party is verified against the PERSISTENT
   *  identity record (assistantId match), not merely "identity status ok". */
  resolveAssistantIdentity(assistantId: string): { bound: boolean; assistantId: string } | null;
  /** D-W05.3: the BOTH-PARTIES mission-scope relationship (the mission
   *  belongs to the sender's principal AND is in the recipient's scope). */
  resolveMissionScope(ctx: CollaborationScopeContext): { inScope: boolean; reason?: string } | null;
  /** D-W05.4: evidence-ref verification with COLLABORATION-SCOPE
   *  OWNERSHIP (a "journal:<missionId>" ref verifies the missionId is in
   *  scope for THIS collaboration — both parties). */
  verifyEvidenceRefInScope(ref: string, ctx: CollaborationScopeContext): boolean;
  /** D-W05.6: DURABLE progress derivation (the caller flag alone can
   *  NEVER clear/extend bounds). */
  observeCollaborationProgress(ctx: { boundsId: string; missionId: string }): CollaborationProgressObservation | null;
  /** D-CE-9: the predecessor outcome for dependency-guarded intents. */
  predecessorOutcome?(missionId: string): PredecessorOutcome;
}

/** D-CE-9: the accepted contributions vocabulary (+ unknown). */
export type PredecessorOutcome = "succeeded" | "failed" | "indeterminate" | "pending" | "unknown";

/** @deprecated D-W05: superseded by ResolvedCollaborationParty (kept so
 *  existing type-level imports keep resolving; the runtime NEVER uses it). */
export interface CollaborationPartyResolution {
  bound: boolean;
  principalId?: string;
}

/** @deprecated D-W05: superseded by resolveMissionScope (kept for type
 *  compatibility; the runtime NEVER uses it). */
export interface CollaborationMissionResolution {
  inScope: boolean;
  principalId?: string;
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
  /** D-W05.7: the delivery hook (the lead's gateway wiring). */
  delivery?: CollaborationDeliveryPort;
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
  /** D-W05.5 (LEAD RULING): MANDATORY — correlation with the
   *  AUTHORITATIVE bounds. No non-budgeted class exists: every
   *  collaboration message is collaboration-attributable cognitive
   *  activity, accounted per D-N13. Omission REFUSES. */
  boundsId: string;
}

export interface CollaborationPostResult {
  message: CollaborationMessage;
  event: PresenceEvent;
  /** The event-log dedup gate hit (a redelivery appends NOTHING). */
  duplicate: boolean;
  /** The bounds advance result (boundsId is mandatory). */
  bounds: { terminated: boolean; reason?: string };
  /** D-W05.7: the delivery observation (present when the delivery port
   *  is wired and the append was NOT a dedup hit). */
  delivery?: CollaborationDeliveryObservation;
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
   *  frozen identity/causality discipline and the D-W05-hardened runtime
   *  resolution. Refusals (all fail closed):
   *   - the identity port is absent / a required v2 method is missing;
   *   - an UNBOUND sender/recipient or a sender/recipient whose record
   *     does NOT ECHO the claimed identity (D-W05.1);
   *   - an assistant party not matching the PERSISTENT identity record
   *     (D-W05.2);
   *   - a missionRef not in scope for BOTH parties (D-W05.3);
   *   - evidenceRefs without the in-scope verification hook / an
   *     unverified or out-of-scope ref (D-W05.4);
   *   - a missing boundsId (D-W05.5 ruling: mandatory correlation);
   *   - HANDOFF whose predecessor is indeterminate or unverifiable
   *     (D-CE-9);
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
    // D-W05.5 (LEAD RULING): boundsId is MANDATORY — no message escapes
    // collaboration accounting.
    const boundsId = nonEmpty(input.boundsId, "boundsId (D-W05.5: correlation with the AUTHORITATIVE bounds is MANDATORY for every collaboration message — no non-budgeted class exists; every message is accounted per D-N13)");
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

    // 2. CF-D03 + D-W05.1/2 runtime RESOLUTION + VERIFICATION
    //    (host-derived stores; the record must ECHO the claim).
    const resolvePartyVerified = (party: CollaborationParty, role: "sender" | "recipient"): ResolvedCollaborationParty => {
      const res = identity.resolveParty(party);
      if (!res || res.bound !== true) {
        throw new OrdisCollaborationRefusalError(`CF-D03/D-W05.1: ${role} ${JSON.stringify(party)} is NOT bound in the host-derived identity store — refuse`);
      }
      if (res.kind !== party.kind || res.id !== party.id) {
        throw new OrdisCollaborationRefusalError(`D-W05.1: ${role} MISMATCH — the host-derived identity record (${JSON.stringify({ kind: res.kind, id: res.id })}) does NOT match the claimed ${role} ${JSON.stringify({ kind: party.kind, id: party.id })}; a payload sender authorizes NOTHING (fail closed)`);
      }
      if (!res.principalId) {
        throw new OrdisCollaborationRefusalError(`D-W05.1: ${role} ${party.id} resolved WITHOUT a host-derived principalId — refuse (fail closed)`);
      }
      if (party.kind === "assistant") {
        // D-W05.2: the assistant party is verified against the PERSISTENT
        // identity record (assistantId match), NOT just "status ok".
        if (typeof identity.resolveAssistantIdentity !== "function") {
          throw new OrdisCollaborationRefusalError(`D-W05.2: assistant resolution requires the PERSISTENT identity record verification (resolveAssistantIdentity) — refuse (fail closed)`);
        }
        const ai = identity.resolveAssistantIdentity(party.id);
        if (!ai || ai.bound !== true || ai.assistantId !== party.id) {
          throw new OrdisCollaborationRefusalError(`D-W05.2: assistant "${party.id}" does NOT match the PERSISTENT identity record (assistantId) — refuse (fail closed)`);
        }
      }
      return res;
    };
    const senderRes = resolvePartyVerified(message.sender, "sender");
    const recipientRes = resolvePartyVerified(message.recipient, "recipient");

    // 3. D-W05.3: BOTH-PARTIES mission scope (the mission belongs to the
    //    sender's principal AND is in the recipient's scope).
    if (typeof identity.resolveMissionScope !== "function") {
      throw new OrdisCollaborationRefusalError("D-W05.3: resolveMissionScope is REQUIRED — admission EXISTENCE alone does not verify the BOTH-PARTIES relationship (fail closed)");
    }
    const scopeCtx: CollaborationScopeContext = { missionId: message.missionRef.missionId, sender: senderRes, recipient: recipientRes };
    const missionRes = identity.resolveMissionScope(scopeCtx);
    if (!missionRes || missionRes.inScope !== true) {
      throw new OrdisCollaborationRefusalError(`D-W05.3: missionRef ${message.missionRef.missionId} is OUT OF SCOPE for BOTH parties${missionRes?.reason ? ": " + missionRes.reason : ""} — refuse`);
    }

    // 4. D-W05.4: evidence refs with COLLABORATION-SCOPE OWNERSHIP.
    if (message.evidenceRefs !== undefined && message.evidenceRefs.length > 0) {
      if (typeof identity.verifyEvidenceRefInScope !== "function") {
        throw new OrdisCollaborationRefusalError("D-W05.4: evidenceRefs require the in-scope verification hook — a fold-known journal reference WITHOUT collaboration-scope ownership refuses");
      }
      for (const ref of message.evidenceRefs) {
        if (identity.verifyEvidenceRefInScope(ref, scopeCtx) !== true) {
          throw new OrdisCollaborationRefusalError(`D-W05.4: evidenceRef "${ref}" is NOT verified for collaboration-scope ownership (mission ${message.missionRef.missionId}, BOTH parties) — refuse`);
        }
      }
    }

    // 5. D-CE-9 dependency guard (unchanged): a HANDOFF whose predecessor
    //    is INDETERMINATE (or unverifiable) REFUSES — the legacy #depsMet
    //    leniency (D-S05) is NOT adopted.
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
      // succeeded / failed / pending are surfaced faithfully (never
      // smoothed; synthetic_success_evidence: FORBIDDEN).
    }

    // 6. D-W05.6: progress is derived from DURABLE state through the port.
    //    The caller flag is STRUCTURALLY IGNORED: caller progress alone
    //    can NEVER clear/extend bounds. A missing hook credits NO
    //    progress (stagnation accumulates => bounded termination).
    let progress = false;
    let progressEvidence: string | undefined;
    if (typeof identity.observeCollaborationProgress === "function") {
      let obs: CollaborationProgressObservation | null = null;
      try {
        obs = identity.observeCollaborationProgress({ boundsId, missionId: message.missionRef.missionId });
      } catch { obs = null; }
      if (obs && obs.progress === true) {
        progress = true;
        if (typeof obs.evidence === "string" && obs.evidence.length > 0) progressEvidence = obs.evidence;
      }
    }

    // 7. Collaboration bounds (CF-D03): advance BEFORE appending — a
    //    terminated thread refuses (bounded termination; NO perpetual
    //    dialogue — D-N11).
    const advanced = this.#boundsStore.advance(boundsId, { message: true, progress });
    const boundsResult = { terminated: advanced.terminated, ...(advanced.reason !== undefined ? { reason: advanced.reason } : {}) };

    // 8. Event-log append through the FROZEN identity/causality discipline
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
        ...(progressEvidence !== undefined ? { progressEvidence } : {}),
        ...(postInterruptionReceipt ? { postInterruptionReceipt: true, automaticResume: false } : {}),
      },
      causedBy: causality.causedBy,
      oiGenerated: true,
      governed: true,
      missionRefs: [message.missionRef.missionId],
    });

    // 9. D-W05.7: the delivery link — the persisted message is offered to
    //    the recipient's GOVERNED cognitive context through the lead-wired
    //    port. A dedup hit is NOT re-delivered. A failed/absent delivery
    //    is recorded faithfully — NEVER smoothed into success.
    let deliveryObservation: CollaborationDeliveryObservation | undefined;
    if (!appended.duplicate && this.#opts.delivery) {
      try {
        const obs = this.#opts.delivery.deliver({ message, event: appended.event, recipient: recipientRes, postInterruptionReceipt });
        if (isObj(obs)) {
          deliveryObservation = {
            delivered: obs.delivered === true,
            ...(typeof obs.evidenceRef === "string" && obs.evidenceRef.length > 0 ? { evidenceRef: obs.evidenceRef } : {}),
            ...(obs.delivered !== true && typeof obs.reason === "string" && obs.reason.length > 0 ? { reason: obs.reason } : {}),
          };
        } else {
          deliveryObservation = { delivered: false, reason: "the delivery port returned no observation (fail closed; never smoothed)" };
        }
      } catch (err) {
        deliveryObservation = { delivered: false, reason: `delivery port threw: ${String(err)} (the message IS persisted; delivery failed — never smoothed)` };
      }
    }

    this.#opts.audit?.({ op: "collaboration", detail: `${appended.duplicate ? "deduped" : "posted"} ${message.intent} ${message.sender.id}>${message.recipient.id} on mission ${message.missionRef.missionId} as event ${appended.event.eventId}${boundsResult.terminated ? " (bounds TERMINATED: " + String(boundsResult.reason) + ")" : ""}${deliveryObservation ? ` (delivery ${deliveryObservation.delivered ? "OK" : "FAILED: " + String(deliveryObservation.reason)})` : ""}` });
    return {
      message,
      event: appended.event,
      duplicate: appended.duplicate,
      bounds: boundsResult,
      ...(deliveryObservation !== undefined ? { delivery: deliveryObservation } : {}),
      resumed: false, // D-N11 frozen
    };
  }

  /** The collaboration thread bounds store. */
  getBoundsStore(): CollaborationBoundsStore { return this.#boundsStore; }
}
