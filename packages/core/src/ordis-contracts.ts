// D-001 shared contracts — FROZEN (GPT REV-D-001-03,
// verdict CONTRACT_FREEZE_ACCEPTED_WITH_BINDING_AMENDMENTS; contracts 12/12
// ACCEPTED; materialization REQUIRED; shared_contract_ownership: LEAD_ONLY).
// Single source of truth for the Tranche D (Persistent Main Brain "Ordis")
// shared interfaces. Spec: docs/SPEC-D001.md rev01; freeze:
// docs/CONTRACT-FREEZE-D001.md (+ addendum: the CF-D01..CF-D05 binding
// amendments are RECEIVED here, per REV-D-001-03 §2: "Il lead deve recepire
// questi punti nei tipi e nei validatori condivisi prima di distribuire i
// file ai subagent").
// Style mirrors b003-contracts.ts / presence-contracts.ts: pure types + pure
// validation helpers, NO side effects. Node --experimental-strip-types:
// NO enums, NO namespaces, NO constructor parameter properties.
// Validators return `string | null` (the refusal reason, or null when valid)
// — the presence-contracts convention. Fail-closed everywhere.
//
// BINDING AMENDMENTS RECEIVED (REV-D-001-03 §2):
//   CF-D01 IMMUTABLE_IDEMPOTENT_ADMISSION      -> DelegationAdmission
//   CF-D02 PRINCIPAL_CONTEXT_ISOLATION         -> AssistantIdentity /
//                                                 PrincipalContextBinding
//   CF-D03 DURABLE_COLLABORATION_CONSUMPTION   -> CollaborationBounds
//   CF-D04 REVOCATION_AND_DELIVERY_CORRELATION  -> MissionSubscription /
//                                                 NotificationDelivery
//   CF-D05 RESOURCE_AWARE_PRIORITY             -> OrdisBoundsConfig
//
// "Possession of an identifier authorizes NOTHING" (SPEC D-01d) applies to
// every contract here. New contracts NEVER authorize new subsystems.

import { stableHash } from "./mission-journal.ts";

// ============================================================================
// 1. AssistantIdentity — persistent identity of Ordis (SPEC D-01a; D-N12)
// ============================================================================

/** Logical singleton: ONE identity per gateway instance. CF-D02: the
 *  coreSessionId is the identity ANCHOR only — it is NEVER the shared
 *  cognitive session across principals; each principal's cognitive context
 *  lives in its own PrincipalContextBinding (§2). */
export interface AssistantIdentity {
  schemaVersion: "ordis-assistant-identity-v1";
  assistantId: string;
  coreSessionId: string;
  createdAt: number;
  updatedAt: number;
}

export function validateAssistantIdentity(a: AssistantIdentity): string | null {
  if (a.schemaVersion !== "ordis-assistant-identity-v1") return "identity: bad schemaVersion";
  if (!a.assistantId || typeof a.assistantId !== "string") return "identity: assistantId required";
  if (!a.coreSessionId || typeof a.coreSessionId !== "string") return "identity: coreSessionId required";
  if (!Number.isFinite(a.createdAt) || !Number.isFinite(a.updatedAt)) return "identity: timestamps must be finite";
  return null;
}

// ============================================================================
// 2. PrincipalContextBinding — conversational + operational isolation
//    (SPEC D-01b; D-N12; CF-D02)
// ============================================================================

export type PrincipalScopedSurface =
  | "conversation" | "memory" | "missions" | "events"
  | "results" | "broadcasts" | "cli" | "gui";

/** CF-D02: the binding durably represents the revocation (state + reference)
 *  — describing a bound -> revoked transition is NOT sufficient when the
 *  record carries no authoritative revocation state. */
export interface PrincipalContextBinding {
  schemaVersion: "principal-context-binding-v1";
  bindingId: string;
  assistantId: string;
  /** Host-derived from the runtime AuthCtx — NEVER a caller-supplied string. */
  principalId: string;
  /** CF-D02: the B-003 technical principal vs the logical owner distinction
   *  (C-001 discipline) is preserved here. */
  ownerRef: { technicalPrincipalId: string; logicalOwner: string };
  /** CF-D02: THIS principal's own core context (never shared). */
  coreContextSessionId: string;
  /** D-N12: isolation applies BEFORE model-context data acquisition on every
   *  listed surface (memory, events, results, broadcasts, CLI, GUI). */
  scopedSurfaces: readonly PrincipalScopedSurface[];
  revocation?: { revokedAt: number; revokedBy: string; authorityRef?: string };
  createdAt: number;
  updatedAt: number;
}

export function isPrincipalBindingRevoked(b: PrincipalContextBinding): boolean {
  return b.revocation !== undefined;
}

export function validatePrincipalContextBinding(b: PrincipalContextBinding): string | null {
  if (b.schemaVersion !== "principal-context-binding-v1") return "binding: bad schemaVersion";
  if (!b.bindingId) return "binding: bindingId required";
  if (!b.assistantId) return "binding: assistantId required";
  if (!b.principalId) return "binding: principalId required (host-derived)";
  if (!b.ownerRef || !b.ownerRef.technicalPrincipalId || !b.ownerRef.logicalOwner) return "binding: ownerRef required (technical principal + logical owner)";
  if (!b.coreContextSessionId) return "binding: coreContextSessionId required (CF-D02: per-principal, never shared)";
  if (!Array.isArray(b.scopedSurfaces) || b.scopedSurfaces.length === 0) return "binding: scopedSurfaces must be non-empty";
  if (b.revocation !== undefined) {
    if (!Number.isFinite(b.revocation.revokedAt)) return "binding: revocation must carry a durable revokedAt";
    if (!b.revocation.revokedBy) return "binding: revocation must carry the revokedBy identity";
  }
  if (!Number.isFinite(b.createdAt) || !Number.isFinite(b.updatedAt)) return "binding: timestamps must be finite";
  return null;
}

// ============================================================================
// 3. GovernedAgentBinding — agent ↔ owner ↔ session ↔ policy (SPEC D-01b/c;
//    D-N12; the AgentRuntime identity/session are REUSED, the binding adds
//    owner + policy + governed state)
// ============================================================================

export type GovernedAgentState = "bound" | "delegating" | "terminal";
export type GovernedAgentTerminal = "done" | "error" | "killed" | "cancelled_confirmed";

export interface GovernedAgentBinding {
  schemaVersion: "governed-agent-binding-v1";
  agentId: string;
  ownerPrincipalId: string;
  /** Reuses the AgentRuntime per-worker session (REUSE_AS_IS). */
  sessionId: string;
  policy: { objectiveId?: string; governed: true; nonDowngrade: true };
  missionRefs: readonly string[];
  /** The ORIGINAL authority ceiling at bind time (AU-5 intersection inputs
   *  recorded for audit + revalidation — the PresenceAuthorityBinding
   *  discipline extends here; a model-provided agentId may SELECT but
   *  NEVER authorizes access — D-N12). */
  authorityCeiling: readonly string[];
  /** Terminal states are derived from EVIDENCE (journal/contributions),
   *  never from a request alone (SPEC D-05a). */
  state: GovernedAgentState;
  terminalState?: GovernedAgentTerminal;
  createdAt: number;
  updatedAt: number;
}

export function validateGovernedAgentBinding(b: GovernedAgentBinding): string | null {
  if (b.schemaVersion !== "governed-agent-binding-v1") return "agent-binding: bad schemaVersion";
  if (!b.agentId) return "agent-binding: agentId required";
  if (!b.ownerPrincipalId) return "agent-binding: ownerPrincipalId required";
  if (!b.sessionId) return "agent-binding: sessionId required (reuses the AgentRuntime session)";
  if (!b.policy || b.policy.governed !== true || b.policy.nonDowngrade !== true) return "agent-binding: policy must be { governed: true, nonDowngrade: true }";
  if (b.state === "terminal" && !b.terminalState) return "agent-binding: terminal state requires an evidence-derived terminalState";
  if (b.state !== "terminal" && b.terminalState) return "agent-binding: terminalState only with state=terminal";
  if (!Number.isFinite(b.createdAt) || !Number.isFinite(b.updatedAt)) return "agent-binding: timestamps must be finite";
  return null;
}

// ============================================================================
// 4. DelegationAdmission — durable + idempotent admission; launch ownership
//    (SPEC D-04a/b; D-N09; CF-D01)
// ============================================================================

/** GPT D-N09 names are illustrative; the mapping onto the existing
 *  vocabulary: ACCEPTED_NOT_STARTED carries the persisted binding + budget +
 *  reference (ResourceReservation + MissionLaunchReservation); LAUNCH_CLAIMED
 *  = exclusive ownership persisted BEFORE start (the presence-gateway claim
 *  discipline); MISSION_OPENED = the B-003 journal record exists — THE
 *  journal is the authoritative source; UNRESOLVED = the WakeRecord.
 *  launchUncertain (EI-8(c)) pattern. */
export type DelegationAdmissionState =
  | "REQUESTED" | "ACCEPTED_NOT_STARTED" | "LAUNCH_CLAIMED"
  | "MISSION_OPENED" | "RESOLVED" | "UNRESOLVED";

/** CF-D01: the admission conserves — directly or through verifiable durable
 *  references — the original task, the owner, the agent binding, the
 *  ORIGINAL authority ceiling, the ABSOLUTE deadline and the reserved
 *  budget. The worker NEVER reconstructs these from a new model proposal at
 *  execution time. */
export interface DelegationAdmission {
  schemaVersion: "delegation-admission-v1";
  admissionId: string;
  idempotencyKey: string;
  principalId: string;
  assistantId: string;
  /** CF-D01: hash of the NORMALIZED request content (same principal + same
   *  key + same content => same admission; different content => REFUSE
   *  idempotency conflict; different principal => no sharing). */
  contentHash: string;
  /** CF-D01: stable mission identity — a re-admission of ACCEPTED_NOT_STARTED
   *  work preserves the SAME mission identity. */
  missionId: string;
  wakeId?: string;
  state: DelegationAdmissionState;
  originalTask: string;
  ownerRef: { technicalPrincipalId: string; logicalOwner: string };
  agentBindingRef: string;
  authorityCeiling: readonly string[];
  /** CF-D01: absolute deadline + reserved budget — a re-admission NEVER
   *  implicitly renews them. */
  deadlineAt: number;
  reservedBudget: { reservationId: string; envelopeRef?: string };
  missionRef: MissionReference;
  launchClaimedAt?: number;
  journalObservedAt?: number;
  /** CF-D01: launch claimed + journal absent/unreadable => UNRESOLVED —
   *  no relaunch (EI-8(c): intervention, never a substitute). */
  refusalReason?: string;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

/** CF-D01: the idempotent identity of a delegation request = the normalized
 *  content hash bound to (principalId, idempotencyKey). Pure. */
export function delegationContentHash(input: {
  principalId: string; idempotencyKey: string; task: string; objectiveId?: string;
}): string {
  return stableHash({
    p: input.principalId, k: input.idempotencyKey,
    t: input.task, o: input.objectiveId ?? null,
  });
}

/** CF-D01 retransmission semantics (pure decision):
 *  - same principal + same key + same content  => "same" (return the SAME
 *    admission — NEVER a second Minion or a new mission);
 *  - same principal + same key + different content => "conflict" (REFUSE —
 *    idempotency conflict);
 *  - different principal (or key) => "different-principal" (no sharing). */
export function classifyAdmissionRetry(existing: DelegationAdmission, retry: {
  principalId: string; idempotencyKey: string; contentHash: string;
}): "same" | "conflict" | "different-principal" {
  if (existing.principalId !== retry.principalId) return "different-principal";
  if (existing.idempotencyKey !== retry.idempotencyKey) return "different-principal";
  return existing.contentHash === retry.contentHash ? "same" : "conflict";
}

/** Frozen allowed transitions (pure). Any transition outside this set is
 *  REFUSED — including backward transitions and anything out of RESOLVED.
 *  A re-admission of ACCEPTED_NOT_STARTED work is a NEW admission record
 *  carrying the SAME missionId (validateReAdmission below) — it is NOT a
 *  state transition. */
export function validateDelegationAdmissionTransition(p: {
  from: DelegationAdmissionState; to: DelegationAdmissionState;
}): string | null {
  const ok: Record<string, boolean> = {
    "REQUESTED>ACCEPTED_NOT_STARTED": true,
    "ACCEPTED_NOT_STARTED>LAUNCH_CLAIMED": true,
    "LAUNCH_CLAIMED>MISSION_OPENED": true,
    "MISSION_OPENED>RESOLVED": true,
    "REQUESTED>UNRESOLVED": true,
    "ACCEPTED_NOT_STARTED>UNRESOLVED": true,
    "LAUNCH_CLAIMED>UNRESOLVED": true,
    "MISSION_OPENED>UNRESOLVED": true,
  };
  const key = p.from + ">" + p.to;
  if (!ok[key]) return "admission: transition " + key + " is NOT allowed (fail closed)";
  return null;
}

/** CF-D01 re-admission rule (pure): for ACCEPTED_NOT_STARTED work the new
 *  operational admission MUST preserve the same mission identity, MUST
 *  revalidate the CURRENT authority, and MUST NOT implicitly renew the
 *  deadline or the budget. */
export function validateReAdmission(existing: DelegationAdmission, current: {
  missionId: string;
  currentAuthorityCeiling: readonly string[];
  deadlineAt: number;
  reservationId: string;
}): string | null {
  if (existing.missionId !== current.missionId) return "re-admission: the mission identity MUST be preserved (same missionId)";
  for (const c of existing.authorityCeiling) {
    if (!current.currentAuthorityCeiling.includes(c)) return "re-admission: the ORIGINAL authority ceiling is NOT contained in the current authority — refuse (no authority growth)";
  }
  if (current.deadlineAt > existing.deadlineAt) return "re-admission: the absolute deadline MUST NOT be renewed";
  if (current.reservationId !== existing.reservedBudget.reservationId && existing.reservedBudget.reservationId) {
    return "re-admission: a new reservation must not extend the reserved budget (envelope compatible with the residual aggregate — D-N13)";
  }
  return null;
}

export function validateDelegationAdmission(a: DelegationAdmission): string | null {
  if (a.schemaVersion !== "delegation-admission-v1") return "admission: bad schemaVersion";
  if (!a.admissionId) return "admission: admissionId required";
  if (!a.principalId) return "admission: principalId required (host-derived)";
  if (!a.idempotencyKey) return "admission: idempotencyKey required (CF-D01)";
  if (!a.contentHash) return "admission: contentHash required (CF-D01: normalized content)";
  if (!a.missionId) return "admission: stable missionId required";
  if (!a.originalTask) return "admission: the ORIGINAL task must be conserved (CF-D01)";
  if (!a.ownerRef || !a.ownerRef.technicalPrincipalId || !a.ownerRef.logicalOwner) return "admission: ownerRef required (CF-D01)";
  if (!a.agentBindingRef) return "admission: agentBindingRef required (CF-D01)";
  if (!Array.isArray(a.authorityCeiling)) return "admission: authorityCeiling required (CF-D01: original ceiling)";
  if (!Number.isFinite(a.deadlineAt)) return "admission: absolute deadline required (CF-D01)";
  if (!a.reservedBudget || !a.reservedBudget.reservationId) return "admission: reserved budget required (CF-D01)";
  if (!a.missionRef || a.missionRef.missionId !== a.missionId) return "admission: missionRef must reference the same missionId";
  if (a.state === "LAUNCH_CLAIMED" && !Number.isFinite(a.launchClaimedAt ?? NaN)) return "admission: LAUNCH_CLAIMED requires a durable launchClaimedAt (exclusive ownership persisted BEFORE start)";
  if (a.state === "MISSION_OPENED" && !Number.isFinite(a.journalObservedAt ?? NaN)) return "admission: MISSION_OPENED requires the OBSERVED journal (authoritative B-003 — never inferred from absence)";
  if (!Number.isFinite(a.revision) || a.revision < 0) return "admission: revision must be a non-negative monotonic number";
  return null;
}

// ============================================================================
// 5. MissionReference — authoritative reference to the mission (SPEC D-04a;
//    D-01d). Returned BEFORE execution; recoverable by value.
// ============================================================================

export interface MissionReference {
  schemaVersion: "mission-reference-v1";
  missionId: string;
  admissionId: string;
  ownerPrincipalId: string;
  objectiveId?: string;
  /** Mirrors the admission state (read-through, never divergent). */
  state: DelegationAdmissionState;
  journalRef?: string;
  createdAt: number;
  updatedAt: number;
}

/** SPEC D-01d (pure): possession of a missionId authorizes NOTHING — every
 *  read or mutation through a reference verifies the effective scope against
 *  the owner principal (D-CE-3/D-CE-4). */
export function validateSupervisionScope(ref: MissionReference, callerPrincipalId: string): string | null {
  if (!callerPrincipalId) return "scope: the caller principal is required (host-derived)";
  if (ref.ownerPrincipalId !== callerPrincipalId) return "scope: the caller is NOT the owner principal of this mission reference — refuse (possession authorizes nothing)";
  return null;
}

export function validateMissionReference(r: MissionReference): string | null {
  if (r.schemaVersion !== "mission-reference-v1") return "mission-ref: bad schemaVersion";
  if (!r.missionId) return "mission-ref: missionId required";
  if (!r.admissionId) return "mission-ref: admissionId required";
  if (!r.ownerPrincipalId) return "mission-ref: ownerPrincipalId required";
  if (!Number.isFinite(r.createdAt) || !Number.isFinite(r.updatedAt)) return "mission-ref: timestamps must be finite";
  return null;
}

// ============================================================================
// 6. CollaborationMessage — structured bidirectional communication on the
//    EXISTING event log (SPEC D-03a; D-N11; NO independent message broker)
// ============================================================================

/** GPT-authorized vocabulary (D-N11): cognitive = PROPOSAL/COUNTERPROPOSAL/
 *  QUESTION/EVIDENCE; coordination = DIRECTIVE/REVIEW/ACCEPTANCE/STATUS;
 *  operational continuity = BLOCKER/HANDOFF/CANCELLATION. */
export type CollaborationIntent =
  | "PROPOSAL" | "COUNTERPROPOSAL" | "QUESTION" | "EVIDENCE"
  | "DIRECTIVE" | "REVIEW" | "ACCEPTANCE" | "STATUS"
  | "BLOCKER" | "HANDOFF" | "CANCELLATION";

/** Host-derived identities ONLY (a model-provided identity selects, it
 *  never authorizes — D-N12). */
export interface CollaborationParty { kind: "assistant" | "agent"; id: string; }

/** The message rides the EXISTING event log with the frozen identity/
 *  causality discipline (derivePresenceEventIdentities /
 *  stampPresenceEventCausality; depth cap fail-closed). The content is
 *  UNPRIVILEGED DATA even from an internal agent: a DIRECTIVE is NOT a
 *  grant (this type carries NO authority field — structurally), a REVIEW
 *  never auto-authorizes a new effect, an agent ACCEPTANCE never
 *  substitutes a B-003 verification (FCL-03 canonical correlation
 *  preserved). CF-D03: sender/recipient/causality/evidenceRefs are RESOLVED
 *  and VERIFIED by the runtime — formal validity alone is NOT sufficient
 *  (the pure validator below checks structure; the runtime resolution hook
 *  is implemented in ordis-collaboration.ts). */
export interface CollaborationMessage {
  schemaVersion: "collaboration-message-v1";
  eventId: string;
  intent: CollaborationIntent;
  sender: CollaborationParty;
  recipient: CollaborationParty;
  missionRef: { missionId: string; admissionId?: string };
  evidenceRefs?: readonly string[];
  content: string;
  createdAt: number;
}

const COLLABORATION_INTENTS: readonly string[] = [
  "PROPOSAL", "COUNTERPROPOSAL", "QUESTION", "EVIDENCE",
  "DIRECTIVE", "REVIEW", "ACCEPTANCE", "STATUS",
  "BLOCKER", "HANDOFF", "CANCELLATION",
];

export function validateCollaborationMessage(m: CollaborationMessage): string | null {
  if (m.schemaVersion !== "collaboration-message-v1") return "collab: bad schemaVersion";
  if (!m.eventId) return "collab: eventId required (the event-log identity)";
  if (!COLLABORATION_INTENTS.includes(m.intent)) return "collab: intent outside the frozen vocabulary";
  if (!m.sender || !m.sender.id) return "collab: sender required (host-derived)";
  if (m.sender.kind !== "assistant" && m.sender.kind !== "agent") return "collab: sender kind must be assistant|agent";
  if (!m.recipient || !m.recipient.id) return "collab: recipient required (host-derived)";
  if (m.recipient.kind !== "assistant" && m.recipient.kind !== "agent") return "collab: recipient kind must be assistant|agent";
  if (!m.missionRef || !m.missionRef.missionId) return "collab: missionRef.missionId required (canonical mission identity)";
  if (typeof m.content !== "string") return "collab: content must be a string (UNPRIVILEGED data)";
  if (m.evidenceRefs !== undefined) {
    for (const r of m.evidenceRefs) if (!r) return "collab: evidenceRefs entries must be non-empty canonical identities";
  }
  if (!Number.isFinite(m.createdAt)) return "collab: createdAt must be finite";
  return null;
}

// ============================================================================
// 7. CollaborationBounds — budget, iterations, stagnation (SPEC D-03a.2;
//    D-N11/D-N13; CF-D03 persisted consumption)
// ============================================================================

/** CF-D03: the bounds contract represents ALSO the consumption and the
 *  operational state — persisted counters (or equivalent authoritative
 *  projections) for consumed iterations, consumed messages, consecutive
 *  stagnation and the termination state. A restart NEVER resets these
 *  values; creating a NEW collaboration thread NEVER restores the aggregate
 *  budget (the envelope stays compatible with the residual aggregate —
 *  D-N13). */
export interface CollaborationBounds {
  schemaVersion: "collaboration-bounds-v1";
  boundsId: string;
  objectiveId?: string;
  missionId?: string;
  budgetReservationId: string;
  maxIterations: number;
  maxMessages: number;
  stagnationThreshold: number;
  dedupKeys: readonly string[];
  terminationConditions: readonly string[];
  consumed: { iterations: number; messages: number; consecutiveStagnation: number };
  state: "open" | "terminated";
  terminationReason?: string;
  createdAt: number;
  updatedAt: number;
}

/** Pure projection of one collaboration step: returns the updated bounds
 *  and whether a bound was reached (terminated + reason). The caller
 *  persists the result atomically (jsonfile) — the counters are monotonic. */
export function advanceCollaborationCounters(b: CollaborationBounds, step: {
  iteration?: boolean; message?: boolean; progress?: boolean;
}): { bounds: CollaborationBounds; terminated: boolean; reason?: string } {
  const consumed = {
    iterations: b.consumed.iterations + (step.iteration ? 1 : 0),
    messages: b.consumed.messages + (step.message ? 1 : 0),
    consecutiveStagnation: step.progress === true ? 0 : b.consumed.consecutiveStagnation + 1,
  };
  let terminated = false;
  let reason: string | undefined;
  if (consumed.iterations >= b.maxIterations) { terminated = true; reason = "iteration limit reached"; }
  else if (consumed.messages >= b.maxMessages) { terminated = true; reason = "message limit reached"; }
  else if (consumed.consecutiveStagnation >= b.stagnationThreshold) { terminated = true; reason = "stagnation threshold reached"; }
  const bounds: CollaborationBounds = {
    ...b,
    consumed,
    state: terminated ? "terminated" : b.state,
    terminationReason: terminated ? reason : b.terminationReason,
    updatedAt: Date.now(),
  };
  return { bounds, terminated, reason };
}

export function validateCollaborationBounds(b: CollaborationBounds): string | null {
  if (b.schemaVersion !== "collaboration-bounds-v1") return "bounds: bad schemaVersion";
  if (!b.boundsId) return "bounds: boundsId required";
  if (!b.budgetReservationId) return "bounds: budgetReservationId required (the existing envelope/reservation machinery)";
  if (!Number.isInteger(b.maxIterations) || b.maxIterations <= 0) return "bounds: maxIterations must be a positive integer";
  if (!Number.isInteger(b.maxMessages) || b.maxMessages <= 0) return "bounds: maxMessages must be a positive integer";
  if (!Number.isInteger(b.stagnationThreshold) || b.stagnationThreshold <= 0) return "bounds: stagnationThreshold must be a positive integer";
  if (b.consumed.iterations < 0 || b.consumed.messages < 0 || b.consumed.consecutiveStagnation < 0) return "bounds: counters must be non-negative (CF-D03: persisted, never reset by a restart)";
  if (b.state === "terminated" && !b.terminationReason) return "bounds: a terminated state requires the terminationReason";
  if (!Number.isFinite(b.createdAt) || !Number.isFinite(b.updatedAt)) return "bounds: timestamps must be finite";
  return null;
}

// ============================================================================
// 8. MissionSubscription — scoped, revocable, durable, accounted (SPEC
//    D-03b; D-N09/D-N12; CF-D04 terminal revocation)
// ============================================================================

/** CF-D04: revocation of the authorization is TERMINAL for the
 *  subscription — the "uncertain" state is REMOVED from this contract;
 *  uncertainty about a previous send belongs to NotificationDelivery (§9). */
export type MissionSubscriptionState = "active" | "delivered" | "revoked";

export interface MissionSubscription {
  schemaVersion: "mission-subscription-v1";
  subscriptionId: string;
  principalId: string;
  scope: { objectiveId?: string; missionId?: string };
  triggerStates: readonly string[];
  state: MissionSubscriptionState;
  authorityCheckRequired: true;
  /** CF-D02 pattern: the revocation is durably represented (state +
   *  reference), never only a described transition. */
  revocation?: { revokedAt: number; revokedBy: string; authorityRef?: string };
  createdAt: number;
  updatedAt: number;
}

/** Frozen transitions (pure): active -> delivered; active -> revoked;
 *  delivered and revoked are TERMINAL. A revoked subscription NEVER
 *  delivers; uncertainty of a send lives in NotificationDelivery. */
export function validateSubscriptionTransition(p: {
  from: MissionSubscriptionState; to: MissionSubscriptionState;
}): string | null {
  const ok: Record<string, boolean> = {
    "active>delivered": true,
    "active>revoked": true,
  };
  const key = p.from + ">" + p.to;
  if (!ok[key]) return "subscription: transition " + key + " is NOT allowed (revocation is terminal — CF-D04)";
  return null;
}

export function validateMissionSubscription(s: MissionSubscription): string | null {
  if (s.schemaVersion !== "mission-subscription-v1") return "subscription: bad schemaVersion";
  if (!s.subscriptionId) return "subscription: subscriptionId required";
  if (!s.principalId) return "subscription: principalId required (host-derived)";
  if (!s.scope || (!s.scope.objectiveId && !s.scope.missionId)) return "subscription: scope requires objectiveId or missionId";
  if (!Array.isArray(s.triggerStates) || s.triggerStates.length === 0) return "subscription: triggerStates must be non-empty";
  if (s.authorityCheckRequired !== true) return "subscription: authorityCheckRequired must be frozen true (D-05c)";
  if (s.state === "revoked" && !s.revocation) return "subscription: a revoked state requires the durable revocation record (CF-D04)";
  if (s.state !== "revoked" && s.revocation) return "subscription: revocation only with state=revoked";
  if (!Number.isFinite(s.createdAt) || !Number.isFinite(s.updatedAt)) return "subscription: timestamps must be finite";
  return null;
}

// ============================================================================
// 9. NotificationDelivery — delivery evidence + states (SPEC D-05b/c;
//    CF-D04 durable correlated identity)
// ============================================================================

export type NotificationDeliveryState =
  | "event_received" | "delivery_reserved" | "sent"
  | "acknowledged" | "delivery_uncertain";

/** CF-D04: the delivery owns a durable identity correlated AT LEAST with
 *  the subscription, the source event and the authorized destination; the
 *  correlation stays stable across restarts AND retries. An
 *  acknowledgement MUST derive from transport-correlated evidence — the
 *  mere presence of an evidenceRef string is NOT sufficient. */
export interface NotificationDelivery {
  schemaVersion: "notification-delivery-v1";
  deliveryId: string;
  subscriptionId: string;
  sourceEventId: string;
  /** The authorized destination (scoped per principal — never a raw channel
   *  identity inferred from metadata). */
  destinationRef: string;
  missionId: string;
  state: NotificationDeliveryState;
  transportEvidence?: { kind: string; ref: string; correlatedTo: "sourceEventId" | "deliveryId" };
  reservedAt?: number;
  sentAt?: number;
  ackAt?: number;
  createdAt: number;
  updatedAt: number;
}

/** Frozen transitions (pure): event_received -> delivery_reserved -> sent
 *  -> acknowledged; any state -> delivery_uncertain (evidence incomplete);
 *  acknowledged REQUIRES transport-correlated evidence (CF-D04). NO
 *  exactly-once claim where the transport offers no deduplication or
 *  sufficient evidence (R-8). */
export function validateNotificationDeliveryTransition(p: {
  from: NotificationDeliveryState;
  to: NotificationDeliveryState;
  evidence?: NotificationDelivery["transportEvidence"];
}): string | null {
  const ok: Record<string, boolean> = {
    "event_received>delivery_reserved": true,
    "delivery_reserved>sent": true,
    "sent>acknowledged": true,
    "event_received>delivery_uncertain": true,
    "delivery_reserved>delivery_uncertain": true,
    "sent>delivery_uncertain": true,
    "acknowledged>delivery_uncertain": true,
  };
  const key = p.from + ">" + p.to;
  if (!ok[key]) return "delivery: transition " + key + " is NOT allowed (fail closed)";
  if (p.to === "acknowledged") {
    if (!p.evidence || !p.evidence.ref || !p.evidence.kind) return "delivery: acknowledged requires transport-correlated evidence (CF-D04: a string alone is NOT sufficient)";
    if (p.evidence.correlatedTo !== "sourceEventId" && p.evidence.correlatedTo !== "deliveryId") return "delivery: the evidence MUST be correlated to the sourceEventId or the deliveryId (CF-D04)";
  }
  return null;
}

export function validateNotificationDelivery(d: NotificationDelivery): string | null {
  if (d.schemaVersion !== "notification-delivery-v1") return "delivery: bad schemaVersion";
  if (!d.deliveryId) return "delivery: deliveryId required (durable correlated identity — CF-D04)";
  if (!d.subscriptionId) return "delivery: subscriptionId correlation required (CF-D04)";
  if (!d.sourceEventId) return "delivery: sourceEventId correlation required (CF-D04)";
  if (!d.destinationRef) return "delivery: authorized destinationRef required (CF-D04)";
  if (!d.missionId) return "delivery: missionId required";
  if (d.state === "acknowledged") {
    if (!d.transportEvidence || !d.transportEvidence.ref) return "delivery: acknowledged requires the transport evidence record (CF-D04)";
    if (!Number.isFinite(d.ackAt ?? NaN)) return "delivery: acknowledged requires a durable ackAt";
  }
  if (!Number.isFinite(d.createdAt) || !Number.isFinite(d.updatedAt)) return "delivery: timestamps must be finite";
  return null;
}

// ============================================================================
// 10. ChannelIdentityBinding — verified channel identity ↔ OI principal
//     (SPEC D-06; D-N04/D-N12; pairing/grants verification flow)
// ============================================================================

export type ChannelBindingState = "unverified" | "verified" | "revoked";

/** FROZEN negative constraint: owner privileges are NEVER inferred from a
 *  phone number, a chat name or model output (D-06/D-N04). channelKind maps
 *  through the FROZEN trust helpers (trustForSourceKind /
 *  derivePresenceEventOrigin) — no new trust semantics. */
export interface ChannelIdentityBinding {
  schemaVersion: "channel-identity-binding-v1";
  channelId: string;
  channelKind: string;
  principalId: string;
  state: ChannelBindingState;
  verifiedAt?: number;
  /** The host-side verification flow (pairing/grants) — NEVER a channel-
   *  supplied claim. */
  verificationSource: "pairing" | "grants" | "host";
  createdAt: number;
  updatedAt: number;
}

export function validateChannelIdentityBinding(b: ChannelIdentityBinding): string | null {
  if (b.schemaVersion !== "channel-identity-binding-v1") return "channel-binding: bad schemaVersion";
  if (!b.channelId) return "channel-binding: channelId required";
  if (!b.channelKind) return "channel-binding: channelKind required (must map through the frozen trust vocabulary)";
  if (b.state === "verified" && !b.principalId) return "channel-binding: verified requires the bound principalId";
  if (b.state === "verified" && !Number.isFinite(b.verifiedAt ?? NaN)) return "channel-binding: verified requires a durable verifiedAt";
  if (b.state === "verified" && b.verifiedAt !== undefined && !Number.isFinite(b.verifiedAt)) return "channel-binding: verifiedAt must be finite";
  if (!["pairing", "grants", "host"].includes(b.verificationSource)) return "channel-binding: verificationSource must be pairing|grants|host (host-side flow)";
  if (!Number.isFinite(b.createdAt) || !Number.isFinite(b.updatedAt)) return "channel-binding: timestamps must be finite";
  return null;
}

// ============================================================================
// 11. ChannelAdapterContract — multichannel predisposition (TYPES ONLY in
//     Tranche D; real platform integration is Tranche E — D-06a)
// ============================================================================

/** Plugin contract (precedent: plugins/device-local). Normalized inbound
 *  (event-log-compatible shape with the frozen source-kind trust mapping);
 *  outbound scoped/opt-in/auditable via NotificationDelivery + audit.ts;
 *  per-channel OWNER opt-in REQUIRED. An adapter that cannot map its source
 *  kind onto the frozen trust vocabulary REFUSES to load; an adapter
 *  treating inbound content as privileged instructions REFUSES (D-07). */
export interface ChannelAdapterContract {
  schemaVersion: "channel-adapter-contract-v1";
  adapterId: string;
  channelKind: string;
  optIn: { ownerOptIn: true };
  outbound: { scoped: true; auditable: true };
  inboundNormalization: "presence-event-compatible";
  capabilities: readonly string[];
}

export function validateChannelAdapterContract(c: ChannelAdapterContract): string | null {
  if (c.schemaVersion !== "channel-adapter-contract-v1") return "adapter-contract: bad schemaVersion";
  if (!c.adapterId) return "adapter-contract: adapterId required";
  if (!c.channelKind) return "adapter-contract: channelKind required";
  if (!c.optIn || c.optIn.ownerOptIn !== true) return "adapter-contract: the owner opt-in is REQUIRED (frozen true)";
  if (!c.outbound || c.outbound.scoped !== true || c.outbound.auditable !== true) return "adapter-contract: outbound must be { scoped: true, auditable: true }";
  if (c.inboundNormalization !== "presence-event-compatible") return "adapter-contract: inboundNormalization must be presence-event-compatible (frozen trust mapping)";
  if (!Array.isArray(c.capabilities)) return "adapter-contract: capabilities must be an array";
  return null;
}

// ============================================================================
// 12. SupervisionResult — state, result, uncertainty (SPEC D-02; OQ-2:
//     scoped authoritative READS; mutative commands are the separate
//     governed surface)
// ============================================================================

export type SupervisionSubjectKind = "agent" | "mission" | "objective";
/** The accepted contributions vocabulary — uncertainty is FIRST-CLASS and
 *  never smoothed (synthetic_success_evidence: FORBIDDEN). */
export type SupervisionOutcome = "succeeded" | "failed" | "indeterminate" | "pending";
/** The exhaustive enumeration of the durable authoritative sources. */
export type SupervisionSource = "journal" | "ledger" | "objectives" | "contributions" | "admission";

/** READ-ONLY projection over DURABLE state — NEVER from model memory. */
export interface SupervisionResult {
  schemaVersion: "supervision-result-v1";
  subject: { kind: SupervisionSubjectKind; id: string };
  state: string;
  outcome?: SupervisionOutcome;
  /** Canonical effect identities from the verified-effects registry (FCL-03). */
  verifiedEffects?: readonly string[];
  uncertainty?: string;
  source: SupervisionSource;
  observedAt: number;
  scopeVerified: true;
}

export function validateSupervisionResult(r: SupervisionResult): string | null {
  if (r.schemaVersion !== "supervision-result-v1") return "supervision: bad schemaVersion";
  if (!r.subject || !r.subject.id) return "supervision: subject.id required";
  if (!["agent", "mission", "objective"].includes(r.subject.kind)) return "supervision: subject kind must be agent|mission|objective";
  if (!r.state) return "supervision: state required";
  if (r.outcome !== undefined && !["succeeded", "failed", "indeterminate", "pending"].includes(r.outcome)) return "supervision: outcome outside the accepted vocabulary";
  if (!["journal", "ledger", "objectives", "contributions", "admission"].includes(r.source)) return "supervision: source must be one of the exhaustive durable enumeration";
  if (r.scopeVerified !== true) return "supervision: scopeVerified must be frozen true (D-01d)";
  if (!Number.isFinite(r.observedAt)) return "supervision: observedAt must be finite";
  return null;
}

// ============================================================================
// 13. OrdisBoundsConfig — the D-N10/CF-D05 configurable bounds (frozen
//     defaults per REV-D-001-03 §2 CF-D05; configurable overrides)
// ============================================================================

/** CF-D05: interactive priority must be ACTUALLY exercisable — when the
 *  provider supports concurrency, delegated work NEVER occupies the whole
 *  capacity indiscriminately: a configurable interactive slot reserve (or
 *  an equivalent discipline) is authorized. With a SERIAL provider, status,
 *  supervision and cancellation requests stay accessible WITHOUT inference.
 *  The 30s wait limit concerns the delegation ADMISSION — never an
 *  obligation to wait as long for a deterministic status request. */
export interface OrdisBoundsConfig {
  schemaVersion: "ordis-bounds-config-v1";
  /** Delegation admission wait (default 30000 ms). */
  waitLimitMs: number;
  /** Governed concurrent inferences (default 4 — the existing C-001 slots
   *  discipline; NEVER promises simultaneous inference under a serial
   *  provider). */
  concurrencyLimit: number;
  /** Pending governed delegations per principal (default 16). */
  admissionLimit: number;
  /** CF-D05: the configurable interactive slot reserve (default 1). */
  interactiveSlotReserve: number;
  collaboration: { maxIterations: number; maxMessages: number; stagnationThreshold: number };
}

export const ORDIS_BOUNDS_DEFAULTS: OrdisBoundsConfig = {
  schemaVersion: "ordis-bounds-config-v1",
  waitLimitMs: 30000,
  concurrencyLimit: 4,
  admissionLimit: 16,
  interactiveSlotReserve: 1,
  collaboration: { maxIterations: 8, maxMessages: 24, stagnationThreshold: 3 },
};

export function validateOrdisBoundsConfig(c: OrdisBoundsConfig): string | null {
  if (c.schemaVersion !== "ordis-bounds-config-v1") return "bounds-config: bad schemaVersion";
  if (!Number.isInteger(c.waitLimitMs) || c.waitLimitMs <= 0) return "bounds-config: waitLimitMs must be a positive integer";
  if (!Number.isInteger(c.concurrencyLimit) || c.concurrencyLimit <= 0) return "bounds-config: concurrencyLimit must be a positive integer";
  if (!Number.isInteger(c.admissionLimit) || c.admissionLimit <= 0) return "bounds-config: admissionLimit must be a positive integer";
  if (!Number.isInteger(c.interactiveSlotReserve) || c.interactiveSlotReserve <= 0) return "bounds-config: interactiveSlotReserve must be a positive integer";
  if (c.interactiveSlotReserve > c.concurrencyLimit) return "bounds-config: the interactive reserve cannot exceed the concurrency limit (CF-D05)";
  if (!Number.isInteger(c.collaboration.maxIterations) || c.collaboration.maxIterations <= 0) return "bounds-config: collaboration.maxIterations must be a positive integer";
  if (!Number.isInteger(c.collaboration.maxMessages) || c.collaboration.maxMessages <= 0) return "bounds-config: collaboration.maxMessages must be a positive integer";
  if (!Number.isInteger(c.collaboration.stagnationThreshold) || c.collaboration.stagnationThreshold <= 0) return "bounds-config: collaboration.stagnationThreshold must be a positive integer";
  return null;
}
// ============================================================================
// 13. AuthoritativeAccountingBinding — D-W01 AUTHORIZED ADDITIVE EXTENSION
//     (REV-D-001-04). The twelve frozen contracts above are UNTOUCHED; this
//     section is ADDITIVE ONLY (GPT authorization:
//     delegation_request_additive_extension — "an objective reference + an
//     authoritative accounting binding"). It reuses the EXISTING C-001
//     primitives (envelope + reservation + mutative claim + PO-10/PO-11 +
//     inference seam). NO new kernel, NO new dependencies.
// ============================================================================

/** D-W01: the AUTHORITATIVE accounting binding for an objective-bound
 *  delegation. The model's proposedEffects remain NON-AUTHORITATIVE (GPT:
 *  they cannot prove the novelty of a mutation); this binding is
 *  HOST-DERIVED at admission and references the EXISTING C-001 accounting
 *  primitives. ADDITIVE ONLY — the frozen contracts are untouched. */
export interface AuthoritativeAccountingBinding {
  schemaVersion: "ordis-accounting-binding-v1";
  /** The C-001 objective envelope reference (host-derived at admission;
   *  the DelegationAdmission already conserves it via reservedBudget). */
  envelopeRef: string;
  /** The C-001 budget reservation id — the mutative claim identity (the
   *  DelegationAdmission already conserves it via reservedBudget). */
  reservationId: string;
  /** The AUTHORITATIVE PO-11 effect binding — the host-authorized effect
   *  scope. NEVER the model's proposedEffects (non-authoritative, GPT). */
  effectsScope: readonly string[];
  /** Host-derived binding timestamp (ms epoch). */
  boundAt: number;
}

/** D-W01: pure validator for the authoritative accounting binding (the
 *  presence-contracts convention: the refusal reason, or null when valid).
 *  Fail closed: an absent/empty binding => the objective-bound delegation
 *  is UNFUNDED => conservative refusal (GPT: "keep the conservative refusal
 *  of unfundable missions until the wiring is complete"). ctx lets the seam
 *  assert the binding references VERIFIED C-001 primitives (envelope +
 *  reservation existence); anything not affirmatively verified refuses. */
export function validateAccountingBinding(
  binding: AuthoritativeAccountingBinding | undefined,
  ctx: { envelopeKnown: boolean; reservationKnown: boolean },
): string | null {
  if (!binding) return "no authoritative accounting binding — the objective-bound delegation is UNFUNDED (conservative refusal, D-W01)";
  if (binding.schemaVersion !== "ordis-accounting-binding-v1") return "accounting-binding: bad schemaVersion";
  if (typeof binding.envelopeRef !== "string" || binding.envelopeRef.length === 0) return "accounting-binding: envelopeRef missing/empty";
  if (typeof binding.reservationId !== "string" || binding.reservationId.length === 0) return "accounting-binding: reservationId missing/empty";
  if (!Array.isArray(binding.effectsScope) || binding.effectsScope.length === 0) return "accounting-binding: effectsScope missing/empty (the authoritative PO-11 effect binding is required)";
  if (!Number.isFinite(binding.boundAt) || binding.boundAt <= 0) return "accounting-binding: boundAt missing/invalid";
  if (ctx.envelopeKnown !== true) return "accounting-binding: the envelopeRef does not reference a verified C-001 envelope";
  if (ctx.reservationKnown !== true) return "accounting-binding: the reservationId does not reference a verified C-001 reservation";
  return null;
}

