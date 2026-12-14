// ============================================================================
// ordis-supervision.ts — Tranche D (D-001) Persistent Main Brain "Ordis" —
// S-A (Identity & Supervision).
//
// The SupervisionResult READ-ONLY projection API (frozen contract 12 of
// packages/core/src/ordis-contracts.ts — imported, NEVER modified):
//   - subjects: agent / mission / objective;
//   - sources EXHAUSTIVE: journal | ledger | objectives | contributions |
//     admission — NEVER model memory (OQ-2: scoped AUTHORITATIVE reads);
//   - outcome vocabulary succeeded/failed/indeterminate/pending —
//     uncertainty is FIRST-CLASS and NEVER smoothed
//     (synthetic_success_evidence: FORBIDDEN);
//   - verifiedEffects = the canonical identities from the verified-effects
//     registry (FCL-03);
//   - EVERY call verifies the caller's effective scope against the owner
//     principal (the frozen validateSupervisionScope semantics — D-01d:
//     possession of an identifier authorizes NOTHING; D-CE-3/D-CE-4);
//   - an UNBOUND / revoked / orphaned caller principal is REFUSED (D-INT-2);
//   - CF-D05/D-04c: the deterministic status/cancellation reads are
//     SYNCHRONOUS over durable state — they NEVER require inference and
//     are NEVER subject to the delegation admission wait limit (waitLimitMs).
//
// Mutative commands (delegation / follow-up / reprioritization /
// cancellation) are the SEPARATE governed surface (S-B — ordis-delegation.ts);
// this file is READ-ONLY and carries NO mutation path.
//
// Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
// parameter properties. Pure projection; side effects confined to the
// optional audit sink.
// ============================================================================

import {
  deriveContributionOutcome,
  validateSupervisionResult,
  validateSupervisionScope,
} from "@o-harness/core";
import type {
  DelegationAdmissionState,
  GovernedAgentBinding,
  MissionReference,
  ObjectiveLifecycle,
  SupervisionResult,
  SupervisionSubjectKind,
} from "@o-harness/core";

// ============================================================================
// Durable-source ports (the LEAD wires the REAL adapters: the B-003 journal
// inspect view for the journal port, the S-B admission store for the
// admission port, the ObjectiveRuntime instance for the objectives port —
// ObjectiveRuntime satisfies SupervisionObjectivePort STRUCTURALLY).
// ============================================================================

/** The B-003 journal evidence BY VALUE (same shape as the frozen
 *  ObjectiveMissionEvidence of objective-runtime.ts — deriveContributionOutcome
 *  is REUSED, never reimplemented). */
export interface SupervisionJournalEvidence {
  /** The mission's journal status (the B-003 MissionStatus, by value). */
  status: string;
  terminalReason?: string;
  principalId?: string;
  effectState?: { dispatches: number; settled: number; uncertain: number; applied: number };
}

/** READ-ONLY BY VALUE view of the B-003 mission journal (the frozen journal
 *  is NEVER written from here — R-4). */
export interface SupervisionJournalPort {
  missionState(missionId: string): SupervisionJournalEvidence | undefined;
}

/** The S-B admission record projection (read-only). */
export interface SupervisionAdmissionRecord {
  admissionId: string;
  missionId: string;
  state: DelegationAdmissionState;
  /** The owner principal of the admission (host-derived at admission time). */
  ownerPrincipalId: string;
  objectiveId?: string;
  refusalReason?: string;
  createdAt: number;
  updatedAt: number;
}

export interface SupervisionAdmissionPort {
  admissionForMission(missionId: string): SupervisionAdmissionRecord | undefined;
}

export interface SupervisionContributionRecord {
  contributionId: string;
  missionId: string;
  outcome: "succeeded" | "failed" | "indeterminate" | "pending";
  verifiedEffects: readonly string[];
}

export interface SupervisionObjectivePort {
  getObjective(objectiveId: string): {
    objectiveId: string;
    ownerPrincipalId: string;
    lifecycle: ObjectiveLifecycle;
  } | null;
  getContributions(objectiveId: string): readonly SupervisionContributionRecord[];
  /** The canonical verified-effects registry (FCL-03). */
  verifiedEffectsFor(objectiveId: string): readonly string[];
}

/** The GovernedAgentBinding read port (the GovernedAgentBindingStore of
 *  ordis-identity.ts satisfies it structurally via getBinding). */
export interface SupervisionAgentPort {
  getAgentBinding(agentId: string): GovernedAgentBinding | null;
}

/** The caller's context gate (the LEAD wires it from
 *  PrincipalContextBindingStore.assertActive): returns the refusal reason
 *  (unbound / revoked / orphaned principal) or null when ACTIVE. */
export interface PrincipalAccessPort {
  checkActive(principalId: string): string | null;
}

export interface SupervisionProjectionOptions {
  /** REQUIRED — the caller principal gate (D-INT-2: an unbound principal
   *  cannot access or control). */
  principalAccess: PrincipalAccessPort;
  agents?: SupervisionAgentPort;
  journal?: SupervisionJournalPort;
  admissions?: SupervisionAdmissionPort;
  objectives?: SupervisionObjectivePort;
  /** Structured audit sink (D-09: every supervision action audited). */
  audit?: { note(event: string, meta?: Record<string, unknown>): void };
  /** Test seam: clock. */
  now?: () => number;
}

// ============================================================================
// Result shape
// ============================================================================

/** A supervision read either returns the validated SupervisionResult
 *  (scopeVerified: true — the scope check PASSED) or the refusal reason. */
export type SupervisionOutcomeRead =
  | { ok: true; result: SupervisionResult }
  | { ok: false; reason: string };

export interface SupervisionSubjectInput {
  kind: SupervisionSubjectKind;
  id: string;
}

/** The caller context: the principal is HOST-DERIVED from the runtime
 *  AuthCtx — NEVER a caller-supplied string (AU-4..AU-6 discipline). */
export interface SupervisionCaller {
  principalId: string;
}

// ============================================================================
// The projection
// ============================================================================

const SUBJECT_KINDS: readonly SupervisionSubjectKind[] = ["agent", "mission", "objective"];

/** The frozen scope semantics (validateSupervisionScope / D-01d) for the
 *  subjects whose durable record is NOT a MissionReference: the caller
 *  principal is required (host-derived) and MUST be the owner principal —
 *  possession of an identifier authorizes NOTHING. */
function ownerScopeRefusal(ownerPrincipalId: string | undefined, callerPrincipalId: string, subjectLabel: string): string | null {
  if (!callerPrincipalId) return "scope: the caller principal is required (host-derived)";
  if (!ownerPrincipalId) {
    return "scope: the durable record carries NO owner principal — ownership fails closed (possession authorizes nothing)";
  }
  if (ownerPrincipalId !== callerPrincipalId) {
    return "scope: the caller is NOT the owner principal of this " + subjectLabel + " — refuse (possession authorizes nothing; D-01d/D-CE-4)";
  }
  return null;
}

export class SupervisionProjection {
  #principalAccess: PrincipalAccessPort;
  #agents?: SupervisionAgentPort;
  #journal?: SupervisionJournalPort;
  #admissions?: SupervisionAdmissionPort;
  #objectives?: SupervisionObjectivePort;
  #audit?: { note(event: string, meta?: Record<string, unknown>): void };
  #now: () => number;

  constructor(opts: SupervisionProjectionOptions) {
    if (!opts?.principalAccess) {
      throw new Error("supervision: principalAccess is REQUIRED (an unscoped caller authorizes NOTHING)");
    }
    this.#principalAccess = opts.principalAccess;
    this.#agents = opts.agents;
    this.#journal = opts.journal;
    this.#admissions = opts.admissions;
    this.#objectives = opts.objectives;
    this.#audit = opts.audit;
    this.#now = opts.now ?? (() => Date.now());
  }

  /** CF-D05/D-04c: the deterministic supervision/cancellation reads are
   *  SYNCHRONOUS over durable state — they NEVER require inference and are
   *  NEVER subject to the delegation admission wait limit (waitLimitMs
   *  concerns the ADMISSION only). The marker is structural: supervise()
   *  returns a plain result (never a Promise) and consults ONLY the durable
   *  ports — there is NO inference path in this API. */
  isDeterministicRead(): true {
    return true;
  }

  /** The scoped authoritative read. EVERY call:
   *  1. validates the subject shape;
   *  2. requires the HOST-DERIVED caller principal;
   *  3. verifies the caller's ACTIVE context binding (D-INT-2);
   *  4. verifies the effective scope against the owner principal
   *     (validateSupervisionScope semantics — D-01d);
   *  5. projects the durable state (exhaustive sources — never model
   *     memory) with the accepted outcome vocabulary; uncertainty is
   *     REPORTED, never smoothed.
   *  Returns the refusal reason on ANY failure (fail closed). */
  supervise(subject: SupervisionSubjectInput, caller: SupervisionCaller): SupervisionOutcomeRead {
    const kind = subject?.kind;
    const id = String(subject?.id ?? "").trim();
    if (!kind || !SUBJECT_KINDS.includes(kind)) {
      return this.#refuse(subject, caller, "supervision: subject kind must be agent|mission|objective");
    }
    if (!id) {
      return this.#refuse(subject, caller, "supervision: subject.id required");
    }
    const callerPrincipalId = String(caller?.principalId ?? "").trim();
    if (!callerPrincipalId) {
      return this.#refuse(subject, caller, "scope: the caller principal is required (host-derived) — an unscoped caller authorizes NOTHING");
    }
    // D-INT-2: unbound / revoked / orphaned principals cannot access.
    let accessRefusal: string | null = null;
    try {
      accessRefusal = this.#principalAccess.checkActive(callerPrincipalId);
    } catch (err) {
      accessRefusal = "the principal context gate is unreadable (" + String((err as Error)?.message ?? err) + ") — fail closed";
    }
    if (accessRefusal) {
      return this.#refuse(subject, caller, "principal context: " + accessRefusal);
    }
    // Dispatch by subject kind — each projection is READ-ONLY over durable
    // state and performs its OWN owner-scope verification.
    let read: SupervisionOutcomeRead;
    if (kind === "agent") read = this.#superviseAgent(id, callerPrincipalId);
    else if (kind === "mission") read = this.#superviseMission(id, callerPrincipalId);
    else read = this.#superviseObjective(id, callerPrincipalId);
    if (!read.ok) {
      return this.#refuse(subject, caller, read.reason);
    }
    const invalid = validateSupervisionResult(read.result);
    if (invalid) {
      // The projection itself failed its own validation — fail closed.
      return this.#refuse(subject, caller, "supervision: internal projection failed validation: " + invalid);
    }
    this.#audit?.note("ordis.supervision.read", {
      subjectKind: kind,
      subjectId: id,
      callerPrincipalId,
      outcome: read.result.outcome,
      source: read.result.source,
    });
    return read;
  }

  #refuse(subject: SupervisionSubjectInput | undefined, caller: SupervisionCaller | undefined, reason: string): SupervisionOutcomeRead {
    this.#audit?.note("ordis.supervision.refused", {
      subjectKind: subject?.kind,
      subjectId: subject?.id,
      callerPrincipalId: caller?.principalId,
      reason,
    });
    return { ok: false, reason };
  }

  // -- agent subject -------------------------------------------------------
  #superviseAgent(agentId: string, callerPrincipalId: string): SupervisionOutcomeRead {
    if (!this.#agents) {
      return { ok: false, reason: "supervision: no agent-binding port is wired — refuse (fail closed; no inference)" };
    }
    let binding: GovernedAgentBinding | null;
    try {
      binding = this.#agents.getAgentBinding(agentId);
    } catch (err) {
      return { ok: false, reason: "supervision: the agent-binding source is unreadable (" + String((err as Error)?.message ?? err) + ") — refuse (fail closed)" };
    }
    if (!binding) {
      return {
        ok: false,
        reason:
          "supervision: NO durable governed binding for agent '" + agentId + "' — refuse (an unbound agent is NEVER governed-operable; D-N07)",
      };
    }
    const scopeRefusal = ownerScopeRefusal(binding.ownerPrincipalId, callerPrincipalId, "agent");
    if (scopeRefusal) return { ok: false, reason: scopeRefusal };
    let state: string = binding.state;
    let outcome: SupervisionResult["outcome"];
    let uncertainty: string | undefined;
    if (binding.state === "terminal") {
      switch (binding.terminalState) {
        case "done":
          outcome = "succeeded";
          break;
        case "error":
          outcome = "failed";
          break;
        case "killed":
          outcome = "failed";
          uncertainty =
            "the agent was KILLED — the outcome reflects the confirmed lifecycle termination (evidence-derived, D-05a), NOT a semantic failure judgment";
          break;
        case "cancelled_confirmed":
          outcome = "failed";
          uncertainty =
            "cooperative cancellation CONFIRMED from evidence (D-05a: terminal states are evidence-derived, never from a cancellation request alone) — a non-success terminal, NOT a semantic failure judgment";
          break;
        default:
          // Fail closed: an unknown terminal value is never smoothed.
          state = "terminal";
          outcome = "indeterminate";
          uncertainty = "the terminalState value is outside the frozen vocabulary — reported indeterminate (fail closed)";
          break;
      }
    } else {
      outcome = "pending";
    }
    const verifiedEffects = this.#verifiedEffectsForObjective(binding.policy.objectiveId);
    return {
      ok: true,
      result: this.#build({
        kind: "agent",
        id: agentId,
        state,
        outcome,
        uncertainty,
        verifiedEffects,
        source: "ledger",
      }),
    };
  }

  // -- mission subject -----------------------------------------------------
  #superviseMission(missionId: string, callerPrincipalId: string): SupervisionOutcomeRead {
    let admission: SupervisionAdmissionRecord | undefined;
    let admissionUnreadable = false;
    if (this.#admissions) {
      try {
        admission = this.#admissions.admissionForMission(missionId);
      } catch {
        admission = undefined;
        admissionUnreadable = true;
      }
    }
    let journalEv: SupervisionJournalEvidence | undefined;
    let journalUnreadable = false;
    if (this.#journal) {
      try {
        journalEv = this.#journal.missionState(missionId);
      } catch {
        journalEv = undefined;
        journalUnreadable = true;
      }
    }
    // Ownership: the admission record is authoritative; the journal's own
    // principalId is the fallback. NO owner knowable => FAIL CLOSED.
    const owner = admission?.ownerPrincipalId || journalEv?.principalId || undefined;
    if (admission) {
      // The frozen validateSupervisionScope is exercised over a
      // MissionReference derived from the durable admission record.
      const ref: MissionReference = {
        schemaVersion: "mission-reference-v1",
        missionId,
        admissionId: admission.admissionId,
        ownerPrincipalId: admission.ownerPrincipalId,
        ...(admission.objectiveId ? { objectiveId: admission.objectiveId } : {}),
        state: admission.state,
        createdAt: admission.createdAt,
        updatedAt: admission.updatedAt,
      };
      const refusal = validateSupervisionScope(ref, callerPrincipalId);
      if (refusal) return { ok: false, reason: refusal };
    } else {
      const refusal = ownerScopeRefusal(owner, callerPrincipalId, "mission");
      if (refusal) {
        return {
          ok: false,
          reason:
            owner === undefined
              ? "supervision: NO durable source knows mission '" + missionId + "' — ownership fails closed (possession authorizes nothing; D-01d)"
              : refusal,
        };
      }
    }
    // State / outcome / source / uncertainty.
    let state: string;
    let outcome: SupervisionResult["outcome"];
    let source: SupervisionResult["source"];
    const notes: string[] = [];
    if (admissionUnreadable) notes.push("the admission source is UNREADABLE — treated as NO evidence (fail closed)");
    if (journalUnreadable) notes.push("the journal source is UNREADABLE — treated as NO evidence (fail closed)");
    if (journalEv && journalEv.status === "CLOSED") {
      // The journal is the authoritative source; the outcome derivation is
      // the FROZEN deriveContributionOutcome (REUSED, never reimplemented):
      // CLOSED is NOT automatically "succeeded".
      outcome = deriveContributionOutcome(journalEv);
      source = "journal";
      state = journalEv.status;
    } else if (admission) {
      state = admission.state;
      source = "admission";
      switch (admission.state) {
        case "REQUESTED":
        case "ACCEPTED_NOT_STARTED":
          outcome = "pending";
          notes.push("accepted-but-not-started work — the mission reference exists BEFORE execution (D-04a); the outcome is pending");
          break;
        case "LAUNCH_CLAIMED":
        case "MISSION_OPENED":
          outcome = "pending";
          break;
        case "RESOLVED":
          // RESOLVED asserts a verified outcome; WITHOUT observable journal
          // evidence the result is NOT demonstrable — never reported as
          // success (synthetic_success_evidence: FORBIDDEN).
          outcome = "indeterminate";
          notes.push(
            "the admission is RESOLVED but the journal evidence is NOT observable — an unverified outcome is NEVER reported as success (fail closed)",
          );
          break;
        case "UNRESOLVED":
          outcome = "indeterminate";
          notes.push("launch UNCERTAIN (EI-8(c)) — intervention required; the mission is NEVER automatically re-fired (automatic_resume: FORBIDDEN)");
          break;
        default:
          outcome = "indeterminate";
          notes.push("the admission state is outside the frozen vocabulary — reported indeterminate (fail closed)");
          break;
      }
      if (admission.refusalReason) notes.push("admission refusal recorded: " + admission.refusalReason);
    } else {
      state = journalEv ? journalEv.status : "absent";
      source = "journal";
      outcome = journalEv ? "indeterminate" : "indeterminate";
      notes.push(
        journalEv
          ? "the journal knows the mission but it is NOT CLOSED — no outcome yet (NO inference; NO smoothing)"
          : "NO durable source knows this mission — no evidence, no inference (fail closed)",
      );
    }
    // Mission-scoped verified effects: the contributions of the mission's
    // objective, filtered by THIS missionId (canonical identities — FCL-03).
    let verifiedEffects: readonly string[] | undefined;
    const objectiveId = admission?.objectiveId;
    if (objectiveId && this.#objectives) {
      try {
        const contributions = this.#objectives.getContributions(objectiveId);
        const effects: string[] = [];
        for (const c of contributions) {
          if (c.missionId === missionId) {
            for (const e of c.verifiedEffects) if (!effects.includes(e)) effects.push(e);
          }
        }
        if (effects.length > 0) verifiedEffects = effects;
      } catch {
        notes.push("the contributions source is UNREADABLE — verifiedEffects withheld (fail closed)");
      }
    }
    return {
      ok: true,
      result: this.#build({
        kind: "mission",
        id: missionId,
        state,
        outcome,
        uncertainty: notes.length ? notes.join("; ") : undefined,
        verifiedEffects,
        source,
      }),
    };
  }

  // -- objective subject ---------------------------------------------------
  #superviseObjective(objectiveId: string, callerPrincipalId: string): SupervisionOutcomeRead {
    if (!this.#objectives) {
      return { ok: false, reason: "supervision: no objectives port is wired — refuse (fail closed; no inference)" };
    }
    let objective: { objectiveId: string; ownerPrincipalId: string; lifecycle: ObjectiveLifecycle } | null;
    try {
      objective = this.#objectives.getObjective(objectiveId);
    } catch (err) {
      return { ok: false, reason: "supervision: the objectives source is unreadable (" + String((err as Error)?.message ?? err) + ") — refuse (fail closed)" };
    }
    if (!objective) {
      return {
        ok: false,
        reason: "supervision: NO durable objective record for '" + objectiveId + "' — refuse (fail closed; no inference)",
      };
    }
    // PO-8 owner isolation: the TECHNICAL ownerPrincipalId is the bookend
    // owner-principal filter (the logical-owner binding stays distinct —
    // C-001 discipline; it is never a supervision read shortcut).
    const scopeRefusal = ownerScopeRefusal(objective.ownerPrincipalId, callerPrincipalId, "objective");
    if (scopeRefusal) return { ok: false, reason: scopeRefusal };
    let outcome: SupervisionResult["outcome"];
    const notes: string[] = [];
    switch (objective.lifecycle) {
      case "completed": {
        outcome = "succeeded";
        // Honest projection: report whether the lifecycle record rests on
        // recorded contributions or on the lifecycle record alone.
        let contributionCount = -1;
        try {
          contributionCount = this.#objectives.getContributions(objectiveId).length;
        } catch {
          contributionCount = -1;
        }
        if (contributionCount === 0) {
          notes.push(
            "completed lifecycle with NO recorded contributions — the outcome rests on the lifecycle record alone (reported honestly; never smoothed)",
          );
        }
        break;
      }
      case "cancelled":
        outcome = "failed";
        notes.push("cancelled by host action — NO success evidence is attributed (the lifecycle record is authoritative)");
        break;
      case "blocked":
        outcome = "indeterminate";
        notes.push("blocked (PO-10: an indeterminate/unverified predecessor BLOCKS dependent work — the legacy leniency is NOT adopted)");
        break;
      case "active":
      case "suspended":
        outcome = "pending";
        break;
      default:
        outcome = "indeterminate";
        notes.push("the lifecycle value is outside the frozen vocabulary — reported indeterminate (fail closed)");
        break;
    }
    let verifiedEffects: readonly string[] | undefined;
    try {
      const registry = this.#objectives.verifiedEffectsFor(objectiveId);
      if (Array.isArray(registry) && registry.length > 0) verifiedEffects = registry;
    } catch {
      notes.push("the verified-effects registry is UNREADABLE — verifiedEffects withheld (fail closed)");
    }
    return {
      ok: true,
      result: this.#build({
        kind: "objective",
        id: objectiveId,
        state: objective.lifecycle,
        outcome,
        uncertainty: notes.length ? notes.join("; ") : undefined,
        verifiedEffects,
        source: "objectives",
      }),
    };
  }

  #verifiedEffectsForObjective(objectiveId: string | undefined): readonly string[] | undefined {
    if (!objectiveId || !this.#objectives) return undefined;
    try {
      const registry = this.#objectives.verifiedEffectsFor(objectiveId);
      return Array.isArray(registry) && registry.length > 0 ? registry : undefined;
    } catch {
      return undefined;
    }
  }

  #build(input: {
    kind: SupervisionSubjectKind;
    id: string;
    state: string;
    outcome?: SupervisionResult["outcome"];
    uncertainty?: string;
    verifiedEffects?: readonly string[];
    source: SupervisionResult["source"];
  }): SupervisionResult {
    return {
      schemaVersion: "supervision-result-v1",
      subject: { kind: input.kind, id: input.id },
      state: input.state,
      ...(input.outcome !== undefined ? { outcome: input.outcome } : {}),
      ...(input.verifiedEffects !== undefined ? { verifiedEffects: input.verifiedEffects } : {}),
      ...(input.uncertainty !== undefined ? { uncertainty: input.uncertainty } : {}),
      source: input.source,
      observedAt: this.#now(),
      // scopeVerified is FROZEN true: the projection returns this shape ONLY
      // after the scope check PASSED (fail closed otherwise).
      scopeVerified: true,
    };
  }
}