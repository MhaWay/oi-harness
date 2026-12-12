// SPEC-C001 — Presence Runtime (Tranche C / C-001) — S-A (Durable Stores).
//
// PresenceWakeLedger: the sibling durable ledger of the wake lifecycle
// (§2.1.1; EI-7..EI-10). The state chain
//   event_persisted -> wake_reserved -> evaluation_result ->
//   decision_committed -> launch_reserved -> b003_execution ->
//   outcome_recorded
// is recorded IN ORDER, every transition fsync-before-ack (atomicWrite:
// temp + fsync + rename), and validated with the FROZEN helper
// validateWakeTransition (EI-7: only an authorized ACT reaches
// launch_reserved; decision_committed requires an authorized verdict).
//
// The record DURABLY DISTINGUISHES the model PROPOSAL (evaluation_result,
// `proposal`) from the AUTHORIZED decision (decision_committed, `decision`):
// an ACT_PROPOSAL without an authorized decision NEVER launches.
//
// Recovery classification (EI-8 a-e) implements the §2.1.1 recovery table:
//   (a) no decision committed        -> re_evaluate (within budget; a
//       previous PROPOSAL is never auto-converted into authority)
//   (b) mission ACTUALLY OPENED      -> adopt_never_relaunch (by value)
//   (c) launch UNCERTAIN             -> launch_uncertain (marked; NO
//       automatic substitution — the intervention event is raised by the
//       caller, S-C)
//   (d) mission terminated           -> record_outcome (idempotent)
//   (e) outcome still to record     -> observe_and_complete
// plus the resolution shortcuts: IGNORE committed -> complete_consumption;
// RESCHEDULE committed -> restore_reschedule (without duplicating it).
//
// Sibling store (R-4 / A-2): never writes into mission-journal.ts; mission
// ids are referenced by VALUE. Opt-in gated (A-3): constructed only behind
// the opt-in.
//
// API surface = the S-D INT-C contract (lead, 2026-12-11):
//   new PresenceWakeLedger({stateDir})
//   reserve({eventId, coalescenceKey, watchId, budgetReservationId?})
//   commitProposal(wakeId, EvaluationResult)
//   commitDecision(wakeId, AuthorizedDecision)   (throws if unauthorized)
//   reserveLaunch(wakeId, MissionLaunchReservation) (throws unless an
//       authorized ACT — EI-7)
//   markExecution(wakeId)
//   recordOutcome(wakeId, outcome?)
//   get(wakeId) / getUnfinished()
// The earlier S-A names (recordEvaluation/recordDecision/recordLaunch/
// recordExecution/unfinished) are kept as aliases for S-B/S-C compatibility.
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties.

import * as fs from "node:fs";
import * as path from "node:path";
import { atomicWrite } from "./jsonfile.ts";
import type {
  AuthorizedDecision,
  EvaluationResult,
  MissionLaunchReservation,
  WakeRecord,
  WakeState,
} from "./presence-contracts.ts";
import { validateWakeTransition } from "./presence-contracts.ts";

// ============================================================================
// Version + errors
// ============================================================================

export const WAKE_LEDGER_VERSION = 1;

export class WakeLedgerError extends Error {}
export class WakeLedgerCorruptionError extends WakeLedgerError {}
export class WakeLedgerWriteError extends WakeLedgerError {}
export class WakeTransitionError extends WakeLedgerError {}
export class WakeLedgerInputError extends WakeLedgerError {}

/** EI-8 recovery classification (binding operational form of the §2.1.1
 *  recovery table). */
export type WakeRecoveryAction =
  /** No decision committed: re-evaluation within budget (a fresh Evaluation
   *  result; a previous PROPOSAL is never auto-converted into authority). */
  | "re_evaluate"
  /** IGNORE committed: consumption completion. */
  | "complete_consumption"
  /** RESCHEDULE committed: restore the future condition WITHOUT duplicating it. */
  | "restore_reschedule"
  /** ACT authorized, no launch reservation: revalidation and possible reservation. */
  | "revalidate_and_reserve"
  /** Launch reserved, journal shows neither: mark launch_uncertain + raise an
   *  intervention event (caller, S-C). NO substitute mission is EVER created
   *  automatically. */
  | "launch_uncertain"
  /** Mission present (by value): observe the mission, NEVER re-launch. */
  | "adopt_never_relaunch"
  /** Mission terminated: idempotent outcome recovery. */
  | "record_outcome"
  /** Outcome still to record: observe the journal and complete the record. */
  | "observe_and_complete"
  /** Already terminal. */
  | "none";

/** The durable outcome bookend (observed outcome + consumption completed).
 *  Kept in the ledger envelope (the frozen WakeRecord shape is NOT extended). */
export interface WakeOutcomeRecord {
  schemaVersion: "wake-outcome-v1";
  wakeId: string;
  /** Observed outcome (journal by value; free-form descriptor). */
  observed: string;
  /** Consumption completed (EI-9 per-unit completion is tracked in the event
   *  log; this is the lifecycle bookend). */
  consumptionCompleted: boolean;
  detail?: string;
  recordedAt: number;
}

export interface WakeReserveInput {
  /** Stable occurrence identity (EI-12) of the triggering event. */
  eventId: string;
  coalescenceKey: string;
  watchId: string;
  /** §2.5.1 reservation id (BI-4: reserved BEFORE the inference). */
  budgetReservationId?: string;
  /** EI-9: per-(eventId,watchId) fan-out units of this dispatch. */
  fanoutUnits?: readonly string[];
  /** Optional stable wake id (idempotent reserve on crash retry). */
  wakeId?: string;
}

export interface WakeLedgerOptions {
  /** Store directory (created 0o700 if missing). */
  stateDir: string;
  /** Test seam: clock. */
  now?: () => number;
  /** Audit sink (transitions / recovery marks). */
  audit?: (decision: { op: string; detail: string }) => void;
}

/** EI-8 observer: the journal is consulted BY VALUE (never modified, R-4). */
export interface WakeRecoveryObserver {
  /** True when the missionId exists in the journal (opened). */
  missionExists(missionId: string): boolean;
  /** Optional: journal state descriptor for a present mission (e.g. CLOSED /
   *  deadline_elapsed). When omitted, a present mission is treated as
   *  open/running. */
  missionState?(missionId: string): string;
}

// ============================================================================
// Store shape
// ============================================================================

interface WakeLedgerFile {
  version: number;
  savedAt: number;
  records: WakeRecord[];
  outcomes: Record<string, WakeOutcomeRecord>;
}

function isObj(x: unknown): x is Record<string, any> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function need(cond: boolean, msg: string): void {
  if (!cond) throw new WakeLedgerInputError(msg);
}

function randomId(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

const WAKE_STATES: readonly WakeState[] = [
  "event_persisted",
  "wake_reserved",
  "evaluation_result",
  "decision_committed",
  "launch_reserved",
  "b003_execution",
  "outcome_recorded",
];

// ============================================================================
// PresenceWakeLedger
// ============================================================================

export class PresenceWakeLedger {
  #storeDir: string;
  #storeFile: string;
  #opts: WakeLedgerOptions;
  #records = new Map<string, WakeRecord>();
  #outcomes = new Map<string, WakeOutcomeRecord>();
  #loaded = false;

  constructor(opts: WakeLedgerOptions) {
    if (!opts || typeof opts.stateDir !== "string" || opts.stateDir.length === 0) {
      throw new WakeLedgerError("PresenceWakeLedger requires { stateDir }");
    }
    this.#storeDir = opts.stateDir;
    this.#storeFile = path.join(this.#storeDir, "wake-ledger.json");
    this.#opts = opts;
    fs.mkdirSync(this.#storeDir, { recursive: true, mode: 0o700 });
  }

  get storeFile(): string { return this.#storeFile; }

  // --------------------------------------------------------------------------
  // Load / persist (atomic JSON; fsync-before-ack on EVERY transition)
  // --------------------------------------------------------------------------

  load(): void {
    if (this.#loaded) return;
    this.#loaded = true;
    if (!fs.existsSync(this.#storeFile)) return;
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(this.#storeFile, "utf8"));
    } catch (err) {
      // Fail closed: an unreadable ledger must NEVER silently restart empty
      // (that would lose durable reservations / launch markers).
      throw new WakeLedgerCorruptionError(`wake ledger unreadable (fail closed): ${String(err)}`);
    }
    if (!isObj(raw) || raw.version !== WAKE_LEDGER_VERSION || !Array.isArray(raw.records)) {
      throw new WakeLedgerCorruptionError("wake ledger has an unsupported shape (fail closed)");
    }
    for (const r of raw.records as unknown[]) {
      if (!isObj(r) || typeof r.wakeId !== "string" || !WAKE_STATES.includes(r.state as WakeState)) {
        throw new WakeLedgerCorruptionError("wake ledger record is malformed (fail closed)");
      }
      this.#records.set(r.wakeId as string, r as unknown as WakeRecord);
    }
    if (isObj(raw.outcomes)) {
      for (const [k, v] of Object.entries(raw.outcomes)) {
        if (isObj(v) && typeof v.observed === "string") this.#outcomes.set(k, v as unknown as WakeOutcomeRecord);
      }
    }
  }

  #persist(): void {
    // atomicWrite = temp + fsync + rename: the transition is DURABLE BEFORE
    // the acknowledgement (EI-7: each transition fsync-before-ack).
    const file: WakeLedgerFile = {
      version: WAKE_LEDGER_VERSION,
      savedAt: this.#now(),
      records: [...this.#records.values()],
      outcomes: Object.fromEntries(this.#outcomes),
    };
    atomicWrite(this.#storeFile, JSON.stringify(file, null, 2), 0o600);
  }

  #now(): number { return this.#opts.now ? this.#opts.now() : Date.now(); }

  #require(wakeId: string, op: string): WakeRecord {
    this.load();
    const rec = this.#records.get(String(wakeId));
    if (!rec) throw new WakeTransitionError(`${op}: unknown wake ${wakeId}`);
    return rec;
  }

  /** Validate + apply a transition through the FROZEN helper (EI-7 — one
   *  rule, never reimplemented), then persist (fsync-before-ack). */
  #transition(wakeId: string, to: WakeState, decision?: { kind: AuthorizedDecision["kind"]; authorized: boolean }, mutator?: (rec: WakeRecord) => void): WakeRecord {
    const rec = this.#require(wakeId, "transition");
    const check = validateWakeTransition({ from: rec.state, to, ...(decision !== undefined ? { decision } : {}) });
    if (!check.ok) throw new WakeTransitionError(`wake ${wakeId}: ${check.reason} (from ${rec.state} to ${to})`);
    rec.state = to;
    rec.updatedAt = this.#now();
    if (mutator) mutator(rec);
    this.#persist();
    this.#opts.audit?.({ op: "wake", detail: `transition ${wakeId} -> ${to}` });
    return rec;
  }

  // --------------------------------------------------------------------------
  // reserve: event_persisted (bookend, in the event log) -> wake_reserved
  // --------------------------------------------------------------------------

  /** Reserve a wake for an event. Idempotent on (eventId, watchId): a crash
   *  retry of reserve returns the EXISTING record (no duplicate
   *  reservation). Identity + budget are reserved durably BEFORE any
   *  evaluation (§2.1.1). */
  reserve(input: WakeReserveInput): WakeRecord {
    this.load();
    need(isObj(input), "reserve input must be an object");
    const eventId = nonEmpty(input.eventId, "eventId");
    const watchId = nonEmpty(input.watchId, "watchId");
    const coalescenceKey = nonEmpty(input.coalescenceKey, "coalescenceKey");
    // Idempotent reserve: the SAME (eventId, watchId) never reserves twice.
    for (const existing of this.#records.values()) {
      if (existing.eventId === eventId && existing.watchId === watchId) {
        this.#opts.audit?.({ op: "wake", detail: `reserve idempotent hit for (${eventId},${watchId}) -> ${existing.wakeId}` });
        return existing;
      }
    }
    const wakeId = input.wakeId !== undefined ? nonEmpty(input.wakeId, "wakeId") : "wake-" + randomId();
    if (this.#records.has(wakeId)) throw new WakeLedgerInputError(`reserve: wakeId ${wakeId} already exists`);
    const now = this.#now();
    const rec: WakeRecord = {
      schemaVersion: "wake-record-v1",
      wakeId,
      eventId,
      coalescenceKey,
      watchId,
      state: "wake_reserved",
      ...(input.budgetReservationId !== undefined ? { budgetReservationId: nonEmpty(input.budgetReservationId, "budgetReservationId") } : {}),
      ...(Array.isArray(input.fanoutUnits) ? { fanoutUnits: input.fanoutUnits.map((u) => nonEmpty(u, "fanoutUnits[]")) } : {}),
      updatedAt: now,
    };
    // The event_persisted -> wake_reserved step is validated through the
    // frozen helper too (single rule).
    const check = validateWakeTransition({ from: "event_persisted", to: "wake_reserved" });
    if (!check.ok) throw new WakeTransitionError("wake: " + check.reason);
    this.#records.set(wakeId, rec);
    this.#persist();
    this.#opts.audit?.({ op: "wake", detail: `reserved ${wakeId} for event ${eventId} watch ${watchId}` });
    return rec;
  }

  // --------------------------------------------------------------------------
  // evaluation_result: the model PROPOSAL (explicitly NOT authority)
  // --------------------------------------------------------------------------

  /** commitProposal — record the Cognitive Evaluation output as a PROPOSAL
   *  (S-D surface name). R-2: every model call carries a motivation
   *  (reason). The proposal confers NOTHING (EI-7). */
  commitProposal(wakeId: string, proposal: EvaluationResult): WakeRecord {
    const rec = this.#require(wakeId, "commitProposal");
    if (rec.state !== "wake_reserved") {
      throw new WakeTransitionError(`commitProposal: wake ${wakeId} is ${rec.state}, expected wake_reserved`);
    }
    need(isObj(proposal), "proposal must be an object");
    if (proposal.schemaVersion !== "evaluation-result-v1") throw new WakeLedgerInputError("proposal.schemaVersion must be 'evaluation-result-v1'");
    if (proposal.wakeId !== wakeId) throw new WakeLedgerInputError(`proposal.wakeId (${String(proposal.wakeId)}) != ${wakeId}`);
    if (!["IGNORE", "RESCHEDULE", "ACT_PROPOSAL"].includes(proposal.kind)) {
      throw new WakeLedgerInputError("proposal.kind must be IGNORE|RESCHEDULE|ACT_PROPOSAL");
    }
    need(typeof proposal.reason === "string" && proposal.reason.length > 0, "proposal.reason required (R-2 motivation)");
    if (proposal.kind === "RESCHEDULE") {
      need(Number.isFinite(proposal.rescheduleTo), "RESCHEDULE proposal requires a finite rescheduleTo (absolute epoch ms)");
    }
    if (proposal.kind === "ACT_PROPOSAL") {
      need(isObj(proposal.proposedMission) && typeof proposal.proposedMission.task === "string" && proposal.proposedMission.task.length > 0, "ACT_PROPOSAL requires proposedMission.task (R-5: a NEW mission)");
      // Contract update f4f660e: the ADDITIVE authoritative mutation binding
      // (PO-11). Validated structurally here; the replay CHECK itself is
      // ObjectiveRuntime.checkReplay (S-C decide() feeds it proposedEffects).
      const effects = proposal.proposedMission.proposedEffects;
      if (effects !== undefined) {
        if (!Array.isArray(effects)) throw new WakeLedgerInputError("proposedMission.proposedEffects must be an array of strings");
        for (const e of effects) {
          if (typeof e !== "string" || e.length === 0) throw new WakeLedgerInputError("proposedMission.proposedEffects entries must be non-empty strings");
        }
      }
    }
    return this.#transition(wakeId, "evaluation_result", undefined, (r) => {
      r.proposal = proposal;
    });
  }

  // --------------------------------------------------------------------------
  // decision_committed: the AUTHORIZED verdict (Control Decision Gate)
  // --------------------------------------------------------------------------

  /** commitDecision — commit the Control Decision Gate verdict (S-D surface
   *  name). EI-7: an UNAUTHORIZED verdict NEVER commits (THROWS) — the wake
   *  stays at evaluation_result (the recovery table re-evaluates within
   *  budget). Only the authorized verdict is durable. */
  commitDecision(wakeId: string, decision: AuthorizedDecision): WakeRecord {
    const rec = this.#require(wakeId, "commitDecision");
    need(isObj(decision), "decision must be an object");
    if (decision.schemaVersion !== "authorized-decision-v1") throw new WakeLedgerInputError("decision.schemaVersion must be 'authorized-decision-v1'");
    if (decision.wakeId !== wakeId) throw new WakeLedgerInputError(`decision.wakeId (${String(decision.wakeId)}) != ${wakeId}`);
    if (!["IGNORE", "RESCHEDULE", "ACT"].includes(decision.kind)) {
      throw new WakeLedgerInputError("decision.kind must be IGNORE|RESCHEDULE|ACT");
    }
    if (decision.authorized !== true) {
      throw new WakeTransitionError(`commitDecision: an UNAUTHORIZED verdict never commits (wake ${wakeId} stays at evaluation_result; recovery re-evaluates within budget)`);
    }
    if (typeof decision.gateReason !== "string" || decision.gateReason.length === 0) {
      throw new WakeLedgerInputError("decision.gateReason required");
    }
    if (!isObj(decision.checksPassed)) throw new WakeLedgerInputError("decision.checksPassed required");
    if (decision.kind === "ACT") {
      need(isObj(decision.launchBinding), "authorized ACT requires a launchBinding (stable missionId)");
    }
    if (rec.state === "event_persisted" || rec.state === "wake_reserved") {
      throw new WakeTransitionError(`commitDecision: wake ${wakeId} is ${rec.state}, expected evaluation_result (a PROPOSAL is recorded first)`);
    }
    // Idempotent adoption (durable-commit discipline — mirrors reserve /
    // recordOutcome / markConsumed): the SAME authorized decision
    // re-committed (the Control Decision Gate already recorded it durably
    // inside decide(), or a restart re-submits the persisted verdict) is a
    // NO-OP returning the durable record. A CONFLICTING verdict on a wake
    // that already carries one fails closed.
    if (rec.state !== "evaluation_result") {
      const prior = rec.decision;
      const sameVerdict =
        prior !== undefined &&
        prior.wakeId === decision.wakeId &&
        prior.kind === decision.kind &&
        prior.authorized === decision.authorized &&
        (decision.kind !== "ACT" ||
          (prior.launchBinding?.missionId === decision.launchBinding?.missionId &&
            prior.launchBinding?.revalidationMarker === decision.launchBinding?.revalidationMarker));
      if (sameVerdict) {
        this.#opts.audit?.({ op: "decision", detail: `commitDecision idempotent adoption on ${wakeId} (state ${rec.state}; same authorized ${decision.kind} verdict)` });
        return rec;
      }
      throw new WakeTransitionError(`commitDecision: wake ${wakeId} is ${rec.state} with a DIFFERENT decision already committed — conflicting verdicts fail closed`);
    }
    return this.#transition(wakeId, "decision_committed", { kind: decision.kind, authorized: decision.authorized }, (r) => {
      r.decision = decision;
    });
  }

  // --------------------------------------------------------------------------
  // launch_reserved: stable missionId + revalidation marker
  // --------------------------------------------------------------------------

  /** reserveLaunch — reserve the launch (S-D surface name). EI-7 (frozen
   *  helper): ONLY an authorized ACT — and only from decision_committed —
   *  reaches launch_reserved (THROWS otherwise). The stable missionId +
   *  revalidation marker let a restart distinguish "not launched" from
   *  "maybe launched" (EI-8). */
  reserveLaunch(wakeId: string, reservation: MissionLaunchReservation): WakeRecord {
    const rec = this.#require(wakeId, "reserveLaunch");
    if (rec.state !== "decision_committed") {
      throw new WakeTransitionError(`reserveLaunch: wake ${wakeId} is ${rec.state}, expected decision_committed`);
    }
    const decision = rec.decision;
    if (!decision || !decision.authorized || decision.kind !== "ACT") {
      throw new WakeTransitionError(`reserveLaunch: only an authorized ACT reaches launch_reserved (wake ${wakeId} decision: ${decision ? decision.kind + "/" + String(decision.authorized) : "none"})`);
    }
    need(isObj(reservation), "reservation must be an object");
    if (reservation.schemaVersion !== "mission-launch-reservation-v1") throw new WakeLedgerInputError("reservation.schemaVersion must be 'mission-launch-reservation-v1'");
    if (reservation.wakeId !== wakeId) throw new WakeLedgerInputError(`reservation.wakeId (${String(reservation.wakeId)}) != ${wakeId}`);
    const missionId = nonEmpty(reservation.missionId, "reservation.missionId");
    if (decision.launchBinding && decision.launchBinding.missionId !== missionId) {
      throw new WakeLedgerInputError(`reservation.missionId (${missionId}) != decision.launchBinding.missionId (${decision.launchBinding.missionId}) — the launch binding is stable`);
    }
    need(typeof reservation.revalidationMarker === "string" && reservation.revalidationMarker.length > 0, "reservation.revalidationMarker required (B3-4: authority/ceiling revalidated at launch time)");
    return this.#transition(wakeId, "launch_reserved", { kind: decision.kind, authorized: decision.authorized }, (r) => {
      r.launch = { ...reservation, missionId };
    });
  }

  // --------------------------------------------------------------------------
  // b003_execution: the ONLY governed execution (Tranche B black box)
  // --------------------------------------------------------------------------

  /** markExecution — mark the governed B-003 execution as started (S-D
   *  surface name). The mission lifecycle itself stays a Tranche B black box
   *  (never forked, R-7/A-1). */
  markExecution(wakeId: string): WakeRecord {
    return this.#transition(wakeId, "b003_execution");
  }

  // --------------------------------------------------------------------------
  // outcome_recorded: bookend (observed outcome + consumption completed)
  // --------------------------------------------------------------------------

  /** recordOutcome — record the observed outcome + consumption completion
   *  (S-D surface name; the outcome payload is OPTIONAL for S-D's minimal
   *  surface). From b003_execution (ACT path) or from decision_committed
   *  via the frozen resolution shortcut (IGNORE/RESCHEDULE never launch).
   *  Idempotent on a wake already at outcome_recorded (EI-8(d)). */
  recordOutcome(wakeId: string, outcome?: { observed?: string; consumptionCompleted?: boolean; detail?: string }): WakeRecord {
    const rec = this.#require(wakeId, "recordOutcome");
    if (rec.state === "outcome_recorded") {
      // Idempotent outcome recovery (EI-8(d)): re-recording returns the
      // durable record unchanged.
      return rec;
    }
    if (rec.state !== "b003_execution" && rec.state !== "decision_committed") {
      throw new WakeTransitionError(`recordOutcome: wake ${wakeId} is ${rec.state}; only b003_execution or a committed IGNORE/RESCHEDULE decision can record an outcome`);
    }
    if (rec.state === "decision_committed" && (!rec.decision || rec.decision.kind === "ACT")) {
      throw new WakeTransitionError(`recordOutcome: an ACT wake cannot skip launch/execution (EI-7)`);
    }
    const observed = outcome?.observed !== undefined ? nonEmpty(outcome.observed, "outcome.observed") : "recorded";
    const record = this.#transition(
      wakeId,
      "outcome_recorded",
      rec.decision ? { kind: rec.decision.kind, authorized: rec.decision.authorized } : undefined,
      undefined,
    );
    this.#outcomes.set(wakeId, {
      schemaVersion: "wake-outcome-v1",
      wakeId,
      observed,
      consumptionCompleted: outcome?.consumptionCompleted === true,
      ...(outcome?.detail !== undefined ? { detail: String(outcome.detail) } : {}),
      recordedAt: this.#now(),
    });
    this.#persist();
    return record;
  }

  // --------------------------------------------------------------------------
  // Read surface
  // --------------------------------------------------------------------------

  get(wakeId: string): WakeRecord | null {
    this.load();
    return this.#records.get(String(wakeId)) ?? null;
  }

  getOutcome(wakeId: string): WakeOutcomeRecord | null {
    this.load();
    return this.#outcomes.get(String(wakeId)) ?? null;
  }

  /** Every wake that is NOT terminal (S-D surface name; EI-8 recovery
   *  input). Deterministic order: wakeId. */
  getUnfinished(): WakeRecord[] {
    return this.list().filter((r) => r.state !== "outcome_recorded");
  }

  /** All records, optionally filtered by state. Deterministic order: wakeId. */
  list(states?: readonly WakeState[]): WakeRecord[] {
    this.load();
    const out = [...this.#records.values()];
    const filtered = states !== undefined ? out.filter((r) => states.includes(r.state)) : out;
    filtered.sort((a, b) => (a.wakeId < b.wakeId ? -1 : 1));
    return filtered;
  }

  // --------------------------------------------------------------------------
  // EI-8(c): launch_uncertain marker
  // --------------------------------------------------------------------------

  /** Mark a wake launch_uncertain (reservation exists, journal shows
   *  neither). NO automatic substitution: the caller raises the
   *  intervention event (§2.9 OB-3 / §2.7 B3-2 pattern, operator-visible).
   *  Durable (atomic). */
  markLaunchUncertain(wakeId: string, detail?: string): WakeRecord {
    const rec = this.#require(wakeId, "markLaunchUncertain");
    if (rec.state !== "launch_reserved") {
      throw new WakeTransitionError(`markLaunchUncertain: wake ${wakeId} is ${rec.state}, expected launch_reserved`);
    }
    rec.launchUncertain = true;
    rec.updatedAt = this.#now();
    this.#persist();
    this.#opts.audit?.({ op: "recovery", detail: `launch_uncertain marked on ${wakeId}${detail ? ": " + detail : ""} (EI-8c: NO automatic substitution)` });
    return rec;
  }

  // --------------------------------------------------------------------------
  // EI-8 recovery classification (§2.1.1 recovery table)
  // --------------------------------------------------------------------------

  /** Classify ONE unfinished wake into exactly one recovery action. The
   *  journal is consulted BY VALUE through the observer (never modified,
   *  R-4). For launch_uncertain the wake is MARKED durably (EI-8c) before
   *  returning the classification. */
  classifyRecovery(wakeId: string, observer: WakeRecoveryObserver): WakeRecoveryAction {
    const rec = this.#require(wakeId, "classifyRecovery");
    return this.#classify(rec, observer);
  }

  /** Classify every unfinished wake (startup recovery sweep input). */
  recoverAll(observer: WakeRecoveryObserver): Array<{ wakeId: string; action: WakeRecoveryAction }> {
    this.load();
    return this.getUnfinished().map((rec) => ({ wakeId: rec.wakeId, action: this.#classify(rec, observer) }));
  }

  #classify(rec: WakeRecord, observer: WakeRecoveryObserver): WakeRecoveryAction {
    switch (rec.state) {
      case "event_persisted":
      case "wake_reserved":
      case "evaluation_result":
        // "No decision committed -> re-evaluation within budget (a fresh
        // Evaluation result; a previous PROPOSAL is never auto-converted
        // into authority)."
        return "re_evaluate";
      case "decision_committed": {
        const kind = rec.decision?.kind;
        if (kind === "IGNORE") return "complete_consumption";
        if (kind === "RESCHEDULE") return "restore_reschedule";
        if (kind === "ACT" && rec.decision?.authorized === true) return "revalidate_and_reserve";
        // Unreachable via the public API (unauthorized verdicts never
        // commit); fail closed as a re-evaluation, never as a launch.
        return "re_evaluate";
      }
      case "launch_reserved": {
        const missionId = rec.launch?.missionId;
        if (!missionId) return "revalidate_and_reserve";
        if (observer.missionExists(missionId)) {
          // (b) mission ACTUALLY OPENED -> adopt by value, never re-launch.
          const state = observer.missionState ? observer.missionState(missionId) : "OPEN";
          return /closed|deadline_elapsed|cancelled/i.test(state) ? "record_outcome" : "adopt_never_relaunch";
        }
        // (c) launch with UNCERTAIN outcome -> mark + intervention (caller);
        // NO substitute mission is ever created automatically.
        this.markLaunchUncertain(rec.wakeId, "recovery: journal shows neither an opened nor a terminated mission");
        return "launch_uncertain";
      }
      case "b003_execution": {
        // (e) outcome still to record -> observe the journal and complete;
        // (d) mission terminated -> record the outcome.
        const missionId = rec.launch?.missionId;
        if (missionId && observer.missionState) {
          const state = observer.missionState(missionId);
          if (/closed|deadline_elapsed|cancelled/i.test(state)) return "record_outcome";
        }
        return "observe_and_complete";
      }
      case "outcome_recorded":
        return "none";
    }
  }

  // --------------------------------------------------------------------------
  // Compatibility aliases (earlier S-A names; S-B/S-C may use either)
  // --------------------------------------------------------------------------

  /** @deprecated alias of commitProposal. */
  recordEvaluation(wakeId: string, proposal: EvaluationResult): WakeRecord { return this.commitProposal(wakeId, proposal); }
  /** @deprecated alias of commitDecision. */
  recordDecision(wakeId: string, decision: AuthorizedDecision): WakeRecord { return this.commitDecision(wakeId, decision); }
  /** @deprecated alias of reserveLaunch. */
  recordLaunch(wakeId: string, reservation: MissionLaunchReservation): WakeRecord { return this.reserveLaunch(wakeId, reservation); }
  /** @deprecated alias of markExecution. */
  recordExecution(wakeId: string): WakeRecord { return this.markExecution(wakeId); }
  /** @deprecated alias of getUnfinished. */
  unfinished(): WakeRecord[] { return this.getUnfinished(); }
}

/** Compatibility class alias (the earlier S-A name WakeLedger). */
export const WakeLedger = PresenceWakeLedger;

function nonEmpty(v: unknown, field: string): string {
  if (typeof v !== "string" || v.length === 0) throw new WakeLedgerInputError(`${field} must be a non-empty string`);
  return v;
}
